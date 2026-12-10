import { auth } from './firebase';

const VAULT_STORAGE_KEY = 'qb_serverless_vault';

function readVaultString(): string | null {
  try {
    if (typeof window === 'undefined') return null;
    return window.localStorage.getItem(VAULT_STORAGE_KEY);
  } catch {
    return null;
  }
}

function writeVaultString(value: string | null): void {
  try {
    if (typeof window === 'undefined') return;
    if (value) {
      window.localStorage.setItem(VAULT_STORAGE_KEY, value);
    } else {
      window.localStorage.removeItem(VAULT_STORAGE_KEY);
    }
  } catch {
    // ignore storage quota / privacy mode failures
  }
}

let inMemoryToken: string | null = null;
let inMemoryVault: string | null = readVaultString();

export class ApiError extends Error {
  public readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

export function isNotFoundApiError(err: unknown): boolean {
  return err instanceof ApiError && err.status === 404;
}

export function getApiBaseUrl(): string {
  const configured = (import.meta.env.VITE_API_BASE_URL as string | undefined) || '';
  return configured.trim().replace(/\/+$/, '');
}

export function getWsBaseUrl(): string {
  const apiBase = getApiBaseUrl();
  if (apiBase) {
    return apiBase.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:');
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}`;
}

export function setAuthToken(token: string | null): void {
  inMemoryToken = token;
  if (!token) {
    inMemoryVault = null;
    writeVaultString(null);
  }
}

export function getAuthToken(): string | null {
  return inMemoryToken;
}

export async function apiFetch<T>(url: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers || {});
  if (!headers.has('Content-Type') && options.body) {
    headers.set('Content-Type', 'application/json');
  }
  if (inMemoryToken) {
    headers.set('Authorization', `Bearer ${inMemoryToken}`);
  }
  if (inMemoryVault && !headers.has('X-QB-Vault')) {
    headers.set('X-QB-Vault', inMemoryVault);
  }
  if (auth.currentUser && !headers.has('X-Firebase-Token')) {
    try {
      const fbToken = await auth.currentUser.getIdToken();
      if (fbToken) {
        headers.set('X-Firebase-Token', fbToken);
      }
    } catch {
      // proceed without Firebase header if token refresh fails
    }
  }
  headers.set('X-Requested-With', 'QuantBridgeSPA');

  const targetUrl = /^https?:\/\//i.test(url) ? url : `${getApiBaseUrl()}${url}`;
  const response = await fetch(targetUrl, {
    ...options,
    headers,
    credentials: 'include',
  });

  const nextVault = response.headers.get('X-QB-Vault');
  if (nextVault) {
    inMemoryVault = nextVault;
    writeVaultString(nextVault);
  }

  const text = await response.text();
  let data: unknown = {};
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: text };
    }
  }

  if (!response.ok) {
    const errObj = data as { error?: string; message?: string };
    const msg = errObj.error || errObj.message || `Request failed (${response.status})`;
    throw new ApiError(msg, response.status);
  }

  return data as T;
}
