import { ApiError } from './errors.mjs';

const REQUEST_TIMEOUT_MS = 15_000;

/**
 * Execute a PostgREST request against local self-hosted Supabase (`notadb`).
 * Data routes MUST pass a minted per-user `authenticated` JWT so Postgres RLS
 * enforces single-user ownership on every query.
 */
export async function restRequest(config, {
  method = 'GET',
  path,
  bearer,
  body,
  prefer,
}) {
  const url = `${config.supabaseUrl.replace(/\/$/, '')}/rest/v1/${path.replace(/^\//, '')}`;
  const headers = {
    apikey: config.anonKey,
    Authorization: `Bearer ${bearer}`,
    Accept: 'application/json',
  };
  if (prefer) {
    headers.Prefer = prefer;
  }
  let payload;
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }

  let res;
  try {
    res = await fetch(url, {
      method,
      headers,
      body: payload,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    console.error('[nota-api] upstream PostgREST error:', err?.message || 'network failure');
    throw new ApiError(502, 'upstream_unavailable', 'Nota database service is temporarily unavailable.');
  }

  const text = await res.text();
  let json = null;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
  }

  if (!res.ok) {
    const pgCode = json?.code;
    if (pgCode === '23505') {
      throw new ApiError(409, 'conflict', json?.details || json?.message || 'A resource with that value already exists.');
    }
    if (pgCode === '23503' || pgCode === '42501') {
      throw new ApiError(404, 'not_found', 'Target resource was not found.');
    }
    if (pgCode === '22P02') {
      throw new ApiError(400, 'invalid_input', 'Invalid identifier or field syntax.');
    }
    console.error('[nota-api] PostgREST returned status', res.status, 'code', pgCode || 'unknown');
    throw new ApiError(502, 'database_error', 'Database request failed.');
  }

  return json;
}
