let unauthorizedHandler: (() => void) | null = null;
let sessionContext: (()=>unknown)|null=null;

export function setUnauthorizedHandler(fn: (() => void) | null,context?:()=>unknown): void {
  unauthorizedHandler = fn;
  sessionContext=fn&&context?context:null;
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  // A response belongs to the browser auth generation at dispatch, not
  // whichever account happens to be active when fetch/JSON parsing finishes.
  // This is a client fence, never a substitute for server authorization.
  const capture=sessionContext,epoch=capture?.();
  const current=()=>{
    init.signal?.throwIfAborted();
    if(capture&&(!sessionContext||sessionContext()!==epoch))throw Error('account_changed');
  };
  current();
  const res = await fetch(path, {
    ...init,
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      // CSRF: the server requires this on every state-changing request. Sending
      // it on GETs too is harmless and keeps the helper uniform.
      'X-Requested-With': 'patzer',
      ...(init.headers || {}),
    },
  });
  current();
  if (!res.ok) {
    let err: unknown;
    try { err = await res.json(); } catch { err = null; }
    current();
    if (res.status === 401 && !path.startsWith('/api/auth/')) {
      unauthorizedHandler?.();
    }
    const e = new Error((err as { error?: string })?.error ?? `HTTP ${res.status}`) as Error & { status?: number; data?: unknown };
    e.status = res.status;
    e.data = err;
    throw e;
  }
  const data=await res.json() as T;
  current();
  return data;
}

export const api = {
  // Optional fetch options support cancellable requests without changing
  // existing callers or the authentication/CSRF header contract.
  get: <T>(path: string, init: RequestInit = {}) => request<T>(path, init),
  post: <T>(path: string, body?: unknown, init: RequestInit = {}) =>
    request<T>(path, { ...init, method: 'POST', body: body !== undefined ? JSON.stringify(body) : undefined }),
  patch: <T>(path: string, body?: unknown, init: RequestInit = {}) =>
    request<T>(path, { ...init, method: 'PATCH', body: body !== undefined ? JSON.stringify(body) : undefined }),
  del: <T>(path: string, init: RequestInit = {}) => request<T>(path, { ...init, method: 'DELETE' }),
};
