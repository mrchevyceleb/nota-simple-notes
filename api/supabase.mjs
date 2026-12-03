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
 * Fetch all matching rows across PostgREST page boundaries (`PGRST_DB_MAX_ROWS=1000`)
 * with stable deduplication by `id` and explicit failure if the safety cap is exceeded
 * (so large notebooks never silently truncate).
 */
export async function restSelectAll(config, { path, bearer, pageSize = 1000 }) {
  const all = [];
  const seenIds = new Set();
  let start = 0;

  while (start < MAX_PAGINATED_ROWS) {
    const end = start + pageSize - 1;
    const { data, contentRange } = await restRequest(config, {
      method: 'GET',
      path,
      bearer,
      prefer: 'count=exact',
      extraHeaders: {
        'Range-Unit': 'items',
        Range: `${start}-${end}`,
      },
      returnMeta: true,
    });
    const rows = Array.isArray(data) ? data : [];
    for (const row of rows) {
      if (row && typeof row.id === 'string') {
        if (seenIds.has(row.id)) continue;
        seenIds.add(row.id);
      }
      all.push(row);
    }

    const totalMatch = contentRange ? contentRange.match(/\/(\d+)$/) : null;
    const reportedTotal = totalMatch ? Number(totalMatch[1]) : null;
    if (rows.length < pageSize) {
      return all;
    }
    if (reportedTotal !== null && start + rows.length >= reportedTotal) {
      return all;
    }
    start += rows.length;
  }

  throw new ApiError(
    503,
    'result_set_too_large',
    `Account exceeds the ${MAX_PAGINATED_ROWS}-row scan limit; narrow your request with folder_id or pagination.`
  );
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
