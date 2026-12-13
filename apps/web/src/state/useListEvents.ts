import { useEffect, useEffectEvent, useState, useSyncExternalStore } from 'react';
import { watchList, type ListStreamStatus } from '@lupira/tasks-api/listEvents';
import { API_BASE_URL } from '../config';

function subscribeVisibility(onChange: () => void): () => void {
  document.addEventListener('visibilitychange', onChange);
  return () => document.removeEventListener('visibilitychange', onChange);
}

export function useListEvents(path: string | null, onChanged: () => void, onEnded: () => void): ListStreamStatus {
  const [status, setStatus] = useState<ListStreamStatus>('down');
  const visible = useSyncExternalStore(subscribeVisibility, () => !document.hidden, () => false);
  const changed = useEffectEvent(onChanged);
  const ended = useEffectEvent(onEnded);

  useEffect(() => {
    if (!path || !visible) return;
    const controller = new AbortController();
    watchList(
      signal => fetch(`${API_BASE_URL}${path}`, { credentials: 'include', signal, headers: { Accept: 'text/event-stream' } }),
      { changed: () => changed(), ended: () => ended(), status: setStatus },
      controller.signal,
    );
    return () => {
      controller.abort();
      setStatus('down');
    };
  }, [path, visible]);

  return status;
}
