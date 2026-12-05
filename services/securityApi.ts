import { supabase } from '../supabaseClient';

export function getNotaApiBaseUrl(): string {
  const configured = import.meta.env.VITE_NOTA_API_URL;
  if (typeof configured === 'string' && configured.trim()) {
    return configured.trim().replace(/\/+$/, '');
  }
  throw new Error('Nota security service is not configured. Set VITE_NOTA_API_URL and rebuild the app.');
}

export interface RecoveryCodesStatus {
  has_verified_mfa: boolean;
  total_count: number;
  remaining_count: number;
}

export interface GeneratedRecoveryCodes {
  recovery_codes: string[];
  total_count: number;
  remaining_count: number;
}

export interface RecoveryUnlockResult {
  recovered: boolean;
  sessions_revoked: number;
  factors_removed: number;
  remaining_codes: number;
  message: string;
}

export interface ApiKeyRecord {
  id: string;
  name: string;
  key_prefix: string;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
}

export interface CreatedApiKeyResult {
  key: ApiKeyRecord;
  secret: string;
}

async function securityFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const { data: { session } } = await supabase.auth.getSession();
  const accessToken = session?.access_token;
  if (!accessToken) {
    throw new Error('Your session has expired. Please sign in again.');
  }

  const headers: Record<string, string> = {
    Authorization: `Bearer ${accessToken}`,
    Accept: 'application/json',
  };
  if (init.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  const baseUrl = getNotaApiBaseUrl();
  let res: Response;
  try {
    res = await fetch(`${baseUrl}${path}`, {
      ...init,
      headers: {
        ...headers,
        ...(init.headers as Record<string, string> | undefined),
      },
    });
  } catch {
    throw new Error('Could not reach Nota security service. Please check your connection and try again.');
  }

  const text = await res.text();
  let json: Record<string, unknown> | null = null;
  if (text) {
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      json = null;
    }
  }

  if (!res.ok) {
    if (res.status === 429) {
      const retryAfter = res.headers.get('Retry-After');
      const seconds = retryAfter ? Number(retryAfter) : NaN;
      if (Number.isFinite(seconds) && seconds > 0) {
        const waitText = seconds >= 60
          ? `${Math.ceil(seconds / 60)} minute${Math.ceil(seconds / 60) === 1 ? '' : 's'}`
          : `${Math.ceil(seconds)} seconds`;
        throw new Error(`Too many attempts. Please wait about ${waitText} and try again.`);
      }
    }
    const message = typeof json?.message === 'string'
      ? json.message
      : `Security request failed (${res.status}).`;
    throw new Error(message);
  }

  return json as T;
}

export async function getRecoveryCodesStatus(): Promise<RecoveryCodesStatus> {
  return securityFetch<RecoveryCodesStatus>('/v1/auth/mfa/recovery-codes/status', {
    method: 'GET',
  });
}

export async function generateRecoveryCodes(): Promise<GeneratedRecoveryCodes> {
  return securityFetch<GeneratedRecoveryCodes>('/v1/auth/mfa/recovery-codes', {
    method: 'POST',
  });
}

export async function recoverWithCode(recoveryCode: string): Promise<RecoveryUnlockResult> {
  return securityFetch<RecoveryUnlockResult>('/v1/auth/mfa/recover', {
    method: 'POST',
    body: JSON.stringify({ recovery_code: recoveryCode }),
  });
}

export async function listApiKeys(): Promise<ApiKeyRecord[]> {
  const data = await securityFetch<{ keys: ApiKeyRecord[] }>('/v1/auth/keys', {
    method: 'GET',
  });
  return Array.isArray(data?.keys) ? data.keys : [];
}

export async function createApiKey(name: string): Promise<CreatedApiKeyResult> {
  return securityFetch<CreatedApiKeyResult>('/v1/auth/keys', {
    method: 'POST',
    body: JSON.stringify({ name }),
  });
}

export async function revokeApiKey(keyId: string): Promise<{ revoked: boolean; key: ApiKeyRecord }> {
  return securityFetch<{ revoked: boolean; key: ApiKeyRecord }>(
    `/v1/auth/keys/${encodeURIComponent(keyId)}`,
    { method: 'DELETE' }
  );
}
