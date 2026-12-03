import { ApiError } from './errors.mjs';

const REQUEST_TIMEOUT_MS = 15_000;
const MAX_PAGINATED_ROWS = 20_000;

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
  extraHeaders,
  returnMeta = false,
}) {
  const url = `${config.supabaseUrl.replace(/\/$/, '')}/rest/v1/${path.replace(/^\//, '')}`;
  const headers = {
    apikey: config.anonKey,
    Authorization: `Bearer ${bearer}`,
    Accept: 'application/json',
    ...extraHeaders,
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
      throw new ApiError(409, 'conflict', 'A resource with that value already exists.');
    }
    if (pgCode === '23503' || pgCode === '42501') {
      throw new ApiError(404, 'not_found', 'Target resource was not found.');
    }
    if (pgCode === '22P02') {
      throw new ApiError(400, 'invalid_input', 'Invalid identifier or field syntax.');
    }
    if (res.status === 416) {
      return returnMeta ? { data: [], contentRange: res.headers.get('content-range') } : [];
    }
    console.error('[nota-api] PostgREST returned status', res.status, 'code', pgCode || 'unknown');
    throw new ApiError(502, 'database_error', 'Database request failed.');
  }

  if (returnMeta) {
    return { data: json, contentRange: res.headers.get('content-range') };
  }
  return json;
}

/**
 * Fetch all matching rows using stable keyset pagination (`order=id.asc` + `id=gt.<lastId>`)
 * so concurrent writes or pin-status changes never shift rows across page boundaries.
 * Fails loudly with 503 if the safety cap is exceeded rather than silently truncating.
 */
export async function restSelectAll(config, { path, bearer, pageSize = 1000 }) {
  const all = [];
  let lastId = null;

  while (all.length < MAX_PAGINATED_ROWS) {
    const sep = path.includes('?') ? '&' : '?';
    const cursor = lastId ? `&id=gt.${encodeURIComponent(lastId)}` : '';
    const pagedPath = `${path}${sep}order=id.asc&limit=${pageSize}${cursor}`;
    const rows = await restRequest(config, {
      method: 'GET',
      path: pagedPath,
      bearer,
    });
    const list = Array.isArray(rows) ? rows : [];
    all.push(...list);

    if (list.length < pageSize) {
      return all;
    }
    const nextCursor = list[list.length - 1]?.id;
    if (!nextCursor || nextCursor === lastId) {
      return all;
    }
    lastId = nextCursor;
  }

  // Probe for one more row beyond the cap so we never silently truncate.
  const sep = path.includes('?') ? '&' : '?';
  const probe = await restRequest(config, {
    method: 'GET',
    path: `${path}${sep}order=id.asc&limit=1&id=gt.${encodeURIComponent(lastId)}`,
    bearer,
  });
  if (Array.isArray(probe) && probe.length > 0) {
    throw new ApiError(
      503,
      'result_set_too_large',
      `Account exceeds the ${MAX_PAGINATED_ROWS}-row scan limit; narrow your request with folder_id or pagination.`
    );
  }
  return all;
}

/**
 * Exact O(1) PostgREST row count via `Prefer: count=exact` without transferring rows.
 */
export async function restCount(config, { path, bearer }) {
  const { contentRange } = await restRequest(config, {
    method: 'HEAD',
    path,
    bearer,
    prefer: 'count=exact',
    returnMeta: true,
  });
  if (!contentRange) return 0;
  const m = contentRange.match(/\/(\d+)$/);
  return m ? Number(m[1]) : 0;
}
