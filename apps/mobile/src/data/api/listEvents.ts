import { fetch } from 'expo/fetch';
import { DEV_USER } from '../../config';
import { authPort } from './authProvider';

export function openListEvents(listId: string): (signal: AbortSignal) => Promise<Response> {
  const send = (token: string | null, signal: AbortSignal) => {
    const headers: Record<string, string> = { Accept: 'text/event-stream' };
    if (authPort().getAuthMode() === 'dev') headers['X-Dev-User'] = DEV_USER;
    else if (token) headers.Authorization = `Bearer ${token}`;
    return fetch(`${authPort().getApiUrl().replace(/\/$/, '')}/api/lists/${listId}/events`, { headers, signal });
  };

  return async signal => {
    const token = await authPort().refresh(false);
    const res = await send(token, signal);
    if (res.status !== 401 || !token) return res;
    const fresh = await authPort().refresh(true, token);
    if (!fresh || fresh === token) return res;
    await res.body?.cancel().catch(() => {});
    return send(fresh, signal);
  };
}
