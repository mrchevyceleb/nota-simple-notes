import crypto from 'node:crypto';
import { ApiError, UUID_RE } from './errors.mjs';
import { restRequest } from './supabase.mjs';

const UNAUTHORIZED_HEADERS = { 'WWW-Authenticate': 'Bearer realm="nota-api"' };
const AUTH_TIMEOUT_MS = 10_000;

export function sha256Hex(value) {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export function timingSafeHexEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) {
    return false;
  }
  return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

function base64UrlEncode(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input, 'utf8');
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlDecode(str) {
  if (typeof str !== 'string' || !/^[A-Za-z0-9_-]+$/.test(str)) {
    return null;
  }
  const padded = str + '='.repeat((4 - (str.length % 4)) % 4);
  try {
    return Buffer.from(padded.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  } catch {
    return null;
  }
}

/**
 * Verify an HS256 JWT signed by local self-hosted Supabase (`notadb`).
 * Returns the parsed payload or null if signature/format/expiry fails.
 */
function verifySupabaseHs256Jwt(token, jwtSecret) {
  const parts = token.split('.');
  if (parts.length !== 3) return null;

  const [headerB64, payloadB64, sigB64] = parts;
  const headerBuf = base64UrlDecode(headerB64);
  const payloadBuf = base64UrlDecode(payloadB64);
  const sigBuf = base64UrlDecode(sigB64);
  if (!headerBuf || !payloadBuf || !sigBuf) return null;

  let header;
  let payload;
  try {
    header = JSON.parse(headerBuf.toString('utf8'));
    payload = JSON.parse(payloadBuf.toString('utf8'));
  } catch {
    return null;
  }

  if (!header || header.alg !== 'HS256') return null;
  if (!payload || typeof payload !== 'object') return null;

  const expectedSig = crypto
    .createHmac('sha256', jwtSecret)
    .update(`${headerB64}.${payloadB64}`)
    .digest();

  if (expectedSig.length !== sigBuf.length || !crypto.timingSafeEqual(expectedSig, sigBuf)) {
    return null;
  }

  const now = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== 'number' || payload.exp <= now) {
    return null;
  }
  if (typeof payload.nbf === 'number' && payload.nbf > now + 30) {
    return null;
  }

  return payload;
}

/**
 * Mint a short-lived HS256 Supabase `authenticated` JWT for one exact user_id and active api_keys.id.
 * Postgres RLS (`public.mfa_satisfied()`) verifies BOTH `user_id = auth.uid()` AND that `key_id` is
 * still unrevoked in `public.api_keys` at query execution time, while blocking `iss = 'nota-api'`
 * from reading or modifying `public.api_keys`.
 */
export function mintUserJwt(userId, keyId, jwtSecret, ttlSeconds = 60) {
  const now = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = base64UrlEncode(JSON.stringify({
    role: 'authenticated',
    aud: 'authenticated',
    sub: userId,
    iss: 'nota-api',
    key_id: keyId,
    aal: 'aal2',
    iat: now,
    exp: now + ttlSeconds,
  }));
  const signingInput = `${header}.${payload}`;
  const sig = crypto.createHmac('sha256', jwtSecret).update(signingInput).digest();
  return `${signingInput}.${base64UrlEncode(sig)}`;
}

function extractBearerToken(req, url) {
  for (const forbidden of ['api_key', 'apikey', 'token', 'key', 'access_token']) {
    if (url.searchParams.has(forbidden)) {
      throw new ApiError(
        401,
        'query_token_rejected',
        'Pass your credential in the Authorization: Bearer <token> header, never in the URL query string.',
        UNAUTHORIZED_HEADERS
      );
    }
  }

  const authHeader = req.headers.authorization;
  if (typeof authHeader !== 'string') {
    throw new ApiError(
      401,
      'unauthorized',
      'Missing Authorization header. Use Authorization: Bearer <token>.',
      UNAUTHORIZED_HEADERS
    );
  }

  const match = authHeader.match(/^Bearer\s+(\S+)$/i);
  if (!match) {
    throw new ApiError(
      401,
      'unauthorized',
      'Invalid Authorization header format. Use Authorization: Bearer <token>.',
      UNAUTHORIZED_HEADERS
    );
  }

  return match[1];
}

/**
 * Authenticate an incoming agent API request strictly against SHA-256 hashes in `public.api_keys`.
 * Plaintext agent keys are NEVER stored in the API server's env, memory, or database.
 * Keys MUST have an explicitly pinned `user_id` (never lazily bound by unverified email).
 */
export async function authenticateRequest(req, url, config) {
  const token = extractBearerToken(req, url);
  if (token.length < 16 || token.length > 256 || token.includes('.')) {
    throw new ApiError(401, 'unauthorized', 'Invalid API credential.', UNAUTHORIZED_HEADERS);
  }

  const presentedHash = sha256Hex(token);

  const rows = await restRequest(config, {
    method: 'GET',
    path: `api_keys?select=id,user_id,key_hash,name&key_hash=eq.${encodeURIComponent(presentedHash)}&revoked_at=is.null&limit=1`,
    bearer: config.serviceRoleKey,
  });

  if (!Array.isArray(rows) || rows.length !== 1 || !timingSafeHexEqual(rows[0].key_hash, presentedHash)) {
    throw new ApiError(401, 'unauthorized', 'Invalid or revoked API credential.', UNAUTHORIZED_HEADERS);
  }

  const row = rows[0];
  if (!row.user_id || !UUID_RE.test(row.user_id)) {
    throw new ApiError(
      503,
      'owner_not_bound',
      'This API key is not bound to a Nota user ID yet. Sign up at https://notes.example.com, then run deploy/self-hosted/nota-api/bind-owner.sh <user-id-or-email> on self-hosted.'
    );
  }

  restRequest(config, {
    method: 'PATCH',
    path: `api_keys?id=eq.${encodeURIComponent(row.id)}`,
    bearer: config.serviceRoleKey,
    body: { last_used_at: new Date().toISOString() },
    prefer: 'return=minimal',
  }).catch(() => {});

  return {
    keyId: row.id,
    keyName: row.name,
    userId: row.user_id,
    userJwt: mintUserJwt(row.user_id, row.id, config.jwtSecret),
    authSource: 'api_key',
  };
}

/**
 * Authenticate a signed-in Nota user via their live Supabase GoTrue access JWT.
 * Verifies HS256 signature, expected issuer (`/auth/v1`), audience (`authenticated`),
 * valid `session_id`, live GoTrue `/auth/v1/user`, AND live `auth.sessions` state + live `aal`
 * in Postgres (so revoked or downgraded sessions are refused immediately before JWT expiry).
 */
export async function authenticateUserJwt(req, url, config, { requireMfa = true } = {}) {
  const token = extractBearerToken(req, url);
  if (token.length < 32 || token.length > 4096) {
    throw new ApiError(401, 'unauthorized', 'Invalid user session token.', UNAUTHORIZED_HEADERS);
  }

  const payload = verifySupabaseHs256Jwt(token, config.jwtSecret);
  if (
    !payload
    || payload.role !== 'authenticated'
    || payload.aud !== 'authenticated'
    || typeof payload.iss !== 'string'
    || !payload.iss.endsWith('/auth/v1')
    || typeof payload.sub !== 'string'
    || !UUID_RE.test(payload.sub)
    || typeof payload.session_id !== 'string'
    || !UUID_RE.test(payload.session_id)
  ) {
    throw new ApiError(401, 'unauthorized', 'Invalid or expired user session token.', UNAUTHORIZED_HEADERS);
  }

  let res;
  try {
    res = await fetch(`${config.supabaseUrl.replace(/\/$/, '')}/auth/v1/user`, {
      method: 'GET',
      headers: {
        apikey: config.anonKey,
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(AUTH_TIMEOUT_MS),
    });
  } catch (err) {
    console.error('[nota-api] GoTrue /auth/v1/user error:', err?.message || 'network failure');
    throw new ApiError(502, 'upstream_unavailable', 'Authentication service is temporarily unavailable.');
  }

  if (!res.ok) {
    throw new ApiError(401, 'unauthorized', 'Session is no longer valid. Please sign in again.', UNAUTHORIZED_HEADERS);
  }

  let user;
  try {
    user = await res.json();
  } catch {
    throw new ApiError(502, 'upstream_unavailable', 'Invalid response from authentication service.');
  }

  if (!user || user.id !== payload.sub) {
    throw new ApiError(401, 'unauthorized', 'Session identity mismatch.', UNAUTHORIZED_HEADERS);
  }

  // Verify live session validity and live AAL directly against auth.sessions + auth.mfa_factors
  const liveState = await restRequest(config, {
    method: 'POST',
    path: 'rpc/get_live_session_state',
    bearer: config.serviceRoleKey,
    body: {
      p_session_id: payload.session_id,
      p_user_id: user.id,
    },
  });

  if (!liveState || liveState.session_valid !== true) {
    throw new ApiError(401, 'unauthorized', 'Session has expired or been signed out. Please sign in again.', UNAUTHORIZED_HEADERS);
  }

  const verifiedFactorIds = Array.isArray(liveState.verified_factor_ids) ? liveState.verified_factor_ids : [];
  const hasVerifiedMfa = verifiedFactorIds.length > 0;
  const liveAal = typeof liveState.live_aal === 'string' ? liveState.live_aal : 'aal1';
  const tokenAal = typeof payload.aal === 'string' ? payload.aal : 'aal1';
  const effectiveAal = (tokenAal === 'aal2' && liveAal === 'aal2') ? 'aal2' : 'aal1';

  if (requireMfa && hasVerifiedMfa && effectiveAal !== 'aal2') {
    throw new ApiError(
      403,
      'mfa_required',
      'Two-factor authentication verification is required before accessing security settings.'
    );
  }

  const factors = Array.isArray(user.factors) ? user.factors : [];
  const verifiedFactors = factors.filter(f => f && f.status === 'verified');

  return {
    userId: user.id,
    sessionId: payload.session_id,
    email: typeof user.email === 'string' ? user.email : null,
    aal: effectiveAal,
    hasVerifiedMfa,
    verifiedFactorIds,
    factors,
    verifiedFactors,
    rawJwt: token,
  };
}
