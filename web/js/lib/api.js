// Thin JSON client for the C++ backend (or its in-browser stand-in in the static build).

import { STATIC } from '../env.js';

let onUnauthorized = () => {};
export const setUnauthorizedHandler = (fn) => (onUnauthorized = fn);

export class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

export async function api(path, opts = {}) {
  if (STATIC) {
    const { localApi } = await import('./local-api.js');
    try {
      return await localApi(path, opts);
    } catch (e) {
      if (e.status === 401 && !path.startsWith('/api/auth')) onUnauthorized();
      throw e;
    }
  }
  const { method = 'GET', body } = opts;
  let res;
  try {
    res = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError('Cannot reach the SchedLab server. Is it still running?', 0);
  }
  let data = null;
  try { data = await res.json(); } catch { /* empty body */ }
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith('/api/auth') && path !== '/api/me') onUnauthorized();
    throw new ApiError(data?.error || `Request failed (${res.status})`, res.status);
  }
  return data;
}
