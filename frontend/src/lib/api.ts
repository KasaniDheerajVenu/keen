let accessToken: string | null = null;
const sessionKey = 'keen-tab-session';
const sessionSelector = () => sessionStorage.getItem(sessionKey);
let refreshRequest: { selector: string; promise: Promise<boolean> } | undefined;
const apiValue = import.meta.env.VITE_API_BASE_URL?.trim();
const apiUrl = apiValue ? new URL(apiValue) : null;
if (apiUrl && (apiUrl.pathname !== '/' || apiUrl.search || apiUrl.hash || apiUrl.username || apiUrl.password || !['http:', 'https:'].includes(apiUrl.protocol))) {
  throw new Error('VITE_API_BASE_URL must be an HTTP(S) origin without credentials or a path');
}
const base = `${apiUrl?.origin ?? ''}/api/v1`;
const credentials: RequestCredentials = apiUrl && apiUrl.origin !== window.location.origin ? 'include' : 'same-origin';
export class RequestError extends Error {
  constructor(public status: number, message: string, public code?: string, public requestId?: string,
    public retryable?: boolean, public details?: { field: string; message: string }[]) { super(message); }
}
export type AuthResult = { accessToken: string; sessionId: string };
export function hasSession() { return !!accessToken || !!sessionSelector(); }
export function setSession(result: AuthResult | null) {
  accessToken = result?.accessToken ?? null;
  if (result) sessionStorage.setItem(sessionKey, result.sessionId);
  else sessionStorage.removeItem(sessionKey);
}

async function fetchResponse(url: string, init: RequestInit) {
  try { return await fetch(url, init); }
  catch { throw new RequestError(0, 'Could not reach KEEN. Check your connection and try again.', 'NETWORK_ERROR', undefined, true); }
}

async function responseError(response: Response) {
  const result = await response.json().catch(() => null);
  const error = result?.error;
  return new RequestError(response.status, typeof error?.message === 'string' ? error.message : 'The request could not be completed. Try again.',
    error?.code, error?.requestId ?? response.headers.get('X-Request-Id') ?? undefined, error?.retryable,
    Array.isArray(error?.details) ? error.details : undefined);
}

async function refresh() {
  const selector = sessionSelector();
  if (!selector) return false;
  if (refreshRequest?.selector !== selector) {
    const promise = fetchResponse(base + '/auth/refresh', { method: 'POST', credentials, headers: { 'X-Keen-Session': selector } })
      .then(async response => {
        if (sessionSelector() !== selector) return false;
        if (response.status === 401) { setSession(null); return false; }
        if (!response.ok) throw await responseError(response);
        const result: AuthResult = await response.json();
        if (sessionSelector() !== selector || result.sessionId !== selector) return false;
        setSession(result);
        return true;
      }).finally(() => { if (refreshRequest?.promise === promise) refreshRequest = undefined; });
    refreshRequest = { selector, promise };
  }
  return refreshRequest.promise;
}
export async function api<T>(path: string, options: { method?: string; body?: unknown; auth?: boolean } = {}): Promise<T> {
  const { method = 'GET', body, auth = true } = options;
  const send = () => fetchResponse(base + path, {
    method, credentials,
    headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(auth && accessToken ? { Authorization: 'Bearer ' + accessToken } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  if (auth && !accessToken && !await refresh()) throw new RequestError(401, 'Sign in to continue.');
  const submittedToken = accessToken;
  const submittedSession = sessionSelector();
  let response = await send();
  if (auth && response.status === 401 && submittedSession === sessionSelector() && accessToken) {
    if (submittedToken !== accessToken || await refresh()) {
      if (submittedSession === sessionSelector()) response = await send();
    }
  }
  if (!response.ok) throw await responseError(response);
  if (auth && submittedSession !== sessionSelector()) throw new RequestError(401, 'The workspace session changed. Try the action again.');
  return response.status === 204 ? undefined as T : response.json();
}
export const params = (filters: Record<string, string | number | undefined>) => new URLSearchParams(
  Object.entries(filters).filter((pair): pair is [string, string | number] => pair[1] !== undefined && pair[1] !== '')
    .map(([k, v]) => [k, String(v)]),
).toString();

