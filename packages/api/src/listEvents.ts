import { readSse } from '@danbro96/lupira-http/sse';
import type { ListStreamEvent } from './generated/models';

export type ListStreamStatus = 'live' | 'down';

export interface ListStreamHandlers {
  changed(): void;
  ended(): void;
  status(s: ListStreamStatus): void;
}

type Outcome = 'ended' | 'reconnect' | 'failed';

const BACKOFF_MS = [1_000, 2_000, 5_000, 10_000, 30_000];
const SILENCE_MS = 60_000;

export function watchList(open: (signal: AbortSignal) => Promise<Response>, on: ListStreamHandlers, signal: AbortSignal): void {
  void follow(open, on, signal);
}

async function follow(open: (signal: AbortSignal) => Promise<Response>, on: ListStreamHandlers, signal: AbortSignal): Promise<void> {
  let current: ListStreamStatus | undefined;
  const report = (status: ListStreamStatus) => {
    if (status === current) return;
    current = status;
    on.status(status);
  };
  let failures = 0;
  while (!signal.aborted) {
    const outcome = await connect(open, on, report, signal);
    if (signal.aborted) return;
    if (outcome === 'ended') {
      report('down');
      on.ended();
      return;
    }
    if (outcome === 'reconnect') {
      failures = 0;
      continue;
    }
    report('down');
    await sleep(BACKOFF_MS[Math.min(failures++, BACKOFF_MS.length - 1)], signal);
  }
}

async function connect(
  open: (signal: AbortSignal) => Promise<Response>,
  on: ListStreamHandlers,
  report: (status: ListStreamStatus) => void,
  signal: AbortSignal,
): Promise<Outcome> {
  const attempt = new AbortController();
  const abort = () => attempt.abort();
  signal.addEventListener('abort', abort, { once: true });
  let silence = setTimeout(abort, SILENCE_MS);
  let live = false;
  try {
    const res = await open(attempt.signal);
    if (!res.ok || !res.body) {
      await res.body?.cancel().catch(() => {});
      return res.status === 404 ? 'ended' : 'failed';
    }
    for await (const frame of readSse(res.body, attempt.signal)) {
      if (attempt.signal.aborted) break;
      clearTimeout(silence);
      silence = setTimeout(abort, SILENCE_MS);
      const event = JSON.parse(frame.data) as ListStreamEvent;
      switch (event.type) {
        case 'accessEnded':
          return 'ended';
        case 'changed':
          if (live) on.changed();
          break;
        case 'heartbeat':
          break;
        default:
          event satisfies never;
      }
      if (!live) {
        live = true;
        report('live');
        on.changed();
      }
    }
    return live ? 'reconnect' : 'failed';
  } catch {
    return live ? 'reconnect' : 'failed';
  } finally {
    clearTimeout(silence);
    signal.removeEventListener('abort', abort);
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
  });
}
