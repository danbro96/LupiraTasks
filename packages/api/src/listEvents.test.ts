import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { watchList, type ListStreamStatus } from './listEvents';

type Stream = { response: Response; send(type: string): void; close(): void; cancelled: () => boolean };

function stream(): Stream {
  const encoder = new TextEncoder();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    start: (c) => { controller = c; },
    cancel: () => { cancelled = true; },
  });
  return {
    response: new Response(body, { headers: { 'Content-Type': 'text/event-stream' } }),
    send: (type) => controller.enqueue(encoder.encode(`event: ${type}\ndata: ${JSON.stringify({ type, listId: 'l1' })}\n\n`)),
    close: () => controller.close(),
    cancelled: () => cancelled,
  };
}

function watch(responses: (() => Response | Promise<Response>)[]) {
  const log: string[] = [];
  const statuses: ListStreamStatus[] = [];
  const controller = new AbortController();
  const signals: AbortSignal[] = [];
  const open = vi.fn((signal: AbortSignal) => {
    signals.push(signal);
    const next = responses.shift();
    return next ? Promise.resolve(next()) : new Promise<Response>(() => {});
  });
  watchList(open, {
    changed: () => log.push('changed'),
    ended: () => log.push('ended'),
    status: (s) => { log.push(s); statuses.push(s); },
  }, controller.signal);
  return { log, statuses, open, signals, stop: () => controller.abort() };
}

const settle = () => vi.advanceTimersByTimeAsync(0);
const status = (code: number) => () => new Response(null, { status: code });

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('watchList', () => {
  it('goes live on the first frame and catches up once', async () => {
    const s = stream();
    const w = watch([() => s.response]);
    await settle();
    expect(w.log).toEqual([]);

    s.send('heartbeat');
    await settle();
    expect(w.log).toEqual(['live', 'changed']);
  });

  it('reports each change and ignores heartbeats', async () => {
    const s = stream();
    const w = watch([() => s.response]);
    s.send('heartbeat');
    s.send('changed');
    s.send('heartbeat');
    s.send('changed');
    await settle();

    expect(w.log).toEqual(['live', 'changed', 'changed', 'changed']);
  });

  it('reconnects at once after a normal end and catches up again', async () => {
    const first = stream();
    const second = stream();
    const w = watch([() => first.response, () => second.response]);
    first.send('heartbeat');
    first.close();
    await settle();
    expect(w.open).toHaveBeenCalledTimes(2);

    second.send('heartbeat');
    await settle();
    expect(w.log).toEqual(['live', 'changed', 'changed']);
  });

  it('ends and stops when access ends', async () => {
    const s = stream();
    const w = watch([() => s.response, () => stream().response]);
    s.send('heartbeat');
    s.send('accessEnded');
    await settle();
    await vi.advanceTimersByTimeAsync(60_000);

    expect(w.log).toEqual(['live', 'changed', 'down', 'ended']);
    expect(w.open).toHaveBeenCalledTimes(1);
    expect(s.cancelled()).toBe(true);
  });

  it('ends without going live on 404', async () => {
    const w = watch([status(404)]);
    await vi.advanceTimersByTimeAsync(60_000);

    expect(w.log).toEqual(['down', 'ended']);
    expect(w.open).toHaveBeenCalledTimes(1);
  });

  it('is down on 401 and retries with growing backoff', async () => {
    const s = stream();
    const w = watch([status(401), () => Promise.reject(new TypeError('offline')), status(503), () => s.response]);
    await settle();
    expect(w.statuses).toEqual(['down']);
    expect(w.open).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(999);
    expect(w.open).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(w.open).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(w.open).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(w.open).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(w.open).toHaveBeenCalledTimes(4);

    s.send('heartbeat');
    await settle();
    expect(w.statuses).toEqual(['down', 'live']);
  });

  it('resets the backoff once a connection went live', async () => {
    const s = stream();
    const w = watch([status(500), () => s.response, status(500)]);
    await vi.advanceTimersByTimeAsync(1_000);
    s.send('heartbeat');
    s.close();
    await settle();
    expect(w.open).toHaveBeenCalledTimes(3);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(w.open).toHaveBeenCalledTimes(4);
  });

  it('reopens a stream that falls silent', async () => {
    const s = stream();
    const w = watch([() => s.response]);
    s.send('heartbeat');
    await vi.advanceTimersByTimeAsync(59_999);
    expect(w.open).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    expect(w.open).toHaveBeenCalledTimes(2);
    expect(w.signals[0].aborted).toBe(true);
  });

  it('stops quietly when the caller aborts', async () => {
    const s = stream();
    const w = watch([() => s.response, () => stream().response]);
    s.send('heartbeat');
    await settle();

    s.send('changed');
    w.stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(w.log).toEqual(['live', 'changed']);
    expect(w.open).toHaveBeenCalledTimes(1);
    expect(s.cancelled()).toBe(true);
  });
});
