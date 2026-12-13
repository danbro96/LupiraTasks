import { AppState } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { onlineManager } from '@tanstack/react-query';
import { watchList, type ListStreamStatus } from '@lupira/tasks-api/listEvents';
import { detach, logDebug } from '@danbro96/lupira-expo-diagnostics/log';
import { LIST_POLL_MS, LIST_SYNC_SETTLE_MS } from '../../config';
import { openListEvents } from '../../data/api/listEvents';
import { syncNow } from '../../state/syncStatus';

/**
 * Keep an open list fresh: while its screen is focused and the app is foregrounded, follow the list
 * stream and sync LIST_SYNC_SETTLE_MS after a change; while the stream is down, sync every
 * LIST_POLL_MS. A sync pushes, then pulls only what changed since the last cursor.
 */
export function useListLive(listId: string): void {
  useFocusEffect(() => {
    let stopped = false;
    let live = false;
    let poll: ReturnType<typeof setTimeout> | undefined;
    let settle: ReturnType<typeof setTimeout> | undefined;
    let stream: AbortController | null = null;

    // Self-scheduling timeout, not setInterval: at most one pull in flight, and a slow tick
    // stretches the cadence instead of stacking requests.
    const schedule = () => {
      clearTimeout(poll);
      if (LIST_POLL_MS > 0) poll = setTimeout(() => detach(tick(), 'poll'), LIST_POLL_MS);
    };

    const tick = async () => {
      const online = onlineManager.isOnline();
      const state = AppState.currentState;
      // Skip the request while offline or backgrounded, but keep the chain alive — a regained
      // connection or a foreground already triggers a full sync of its own. Logged because both
      // gates are otherwise invisible: a wrongly-stuck one looks exactly like "polling is broken".
      if (!online || state !== 'active') {
        logDebug('poll:skip', online ? `appState=${state}` : 'offline');
      } else {
        // Failures are surfaced by the sync banner, never thrown, so the loop survives them.
        await syncNow();
        logDebug('poll', listId);
      }
      if (!stopped && !live) schedule();
    };

    const changed = () => {
      clearTimeout(settle);
      settle = setTimeout(() => detach(syncNow(), 'list:changed'), LIST_SYNC_SETTLE_MS);
    };

    const status = (s: ListStreamStatus) => {
      logDebug('list:stream', s);
      live = s === 'live';
      if (live) clearTimeout(poll);
      else schedule();
    };

    const open = () => {
      if (stream) return;
      stream = new AbortController();
      watchList(openListEvents(listId), { changed, ended: changed, status }, stream.signal);
    };

    const close = () => {
      stream?.abort();
      stream = null;
      if (live) status('down');
    };

    const appState = AppState.addEventListener('change', s => (s === 'active' ? open() : close()));
    schedule();
    if (AppState.currentState === 'active') open();

    return () => {
      stopped = true;
      stream?.abort();
      clearTimeout(poll);
      clearTimeout(settle);
      appState.remove();
    };
  });
}
