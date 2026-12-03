import crypto from 'node:crypto';
import { ApiError, UUID_RE } from './errors.mjs';
import { restRequest } from './supabase.mjs';

const UNAUTHORIZED_HEADERS = { 'WWW-Authenticate': 'Bearer realm="nota-api"' };

export function sha256Hex(value) {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function timingSafeHexEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) {
    return false;
  }
  return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

function base64UrlEncode(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input, 'utf8');
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

/**
 * Mint a short-lived HS256 Supabase `authenticated` JWT for one exact user_id.
 * PostgREST validates this JWT and applies `auth.uid() = user_id` RLS policies.
 */
export function mintUserJwt(userId, jwtSecret, ttlSeconds = 60) {
  const now = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = base64UrlEncode(JSON.stringify({
    role: 'authenticated',
    aud: 'authenticated',
    sub: userId,
    iss: 'nota-api',
    iat: now,
    exp: now + ttlSeconds,
  }));
  const signingInput = `${header}.${payload}`;
  const sig = crypto.createHmac('sha256', jwtSecret).update(signingInput).digest();
  return `${signingInput}.${base64UrlEncode(sig)}`;
}

/**
 * Authenticate an incoming request and return `{ userId, userJwt, authSource }`.
 * Never accepts credentials in URL query parameters.
 */
export async function authenticateRequest(req, url, config) {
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

  const token = match[1];
  if (token.length < 16 || token.length > 512) {
    throw new ApiError(401, 'unauthorized', 'Invalid API credential.', UNAUTHORIZED_HEADERS);
  }

  const presentedHash = sha256Hex(token);

  // 1. Check per-user database API keys (`public.api_keys`, service_role auth lookup only).
  const rows = await restRequest(config, {
    method: 'GET',
    path: `api_keys?select=id,user_id,key_hash&key_hash=eq.${encodeURIComponent(presentedHash)}&revoked_at=is.null&limit=1`,
    bearer: config.serviceRoleKey,
  });

  if (Array.isArray(rows) && rows.length === 1 && timingSafeHexEqual(rows[0].key_hash, presentedHash)) {
    const row = rows[0];
    restRequest(config, {
      method: 'PATCH',
      path: `api_keys?id=eq.${encodeURIComponent(row.id)}`,
      bearer: config.serviceRoleKey,
      body: { last_used_at: new Date().toISOString() },
      prefer: 'return=minimal',
    }).catch(() => {});

    return {
      userId: row.user_id,
      userJwt: mintUserJwt(row.user_id, config.jwtSecret),
      authSource: 'api_key',
    };
  }

  // 2. Check secret-store owner API key (`NOTA_API_KEY`).
  // Prefer immutable pinned `NOTA_API_OWNER_USER_ID` when configured; otherwise resolve `NOTA_API_OWNER_EMAIL`.
  if (config.ownerApiKeyHash && timingSafeHexEqual(config.ownerApiKeyHash, presentedHash)) {
    if (config.ownerUserId) {
      if (!UUID_RE.test(config.ownerUserId)) {
        throw new ApiError(503, 'owner_not_configured', 'NOTA_API_OWNER_USER_ID is invalid.');
      }
      return {
        userId: config.ownerUserId.toLowerCase(),
        userJwt: mintUserJwt(config.ownerUserId.toLowerCase(), config.jwtSecret),
        authSource: 'owner_key',
      };
    }

    if (!config.ownerEmail) {
      throw new ApiError(
        503,
        'owner_not_configured',
        'NOTA_API_OWNER_EMAIL is not configured on this server.'
      );
    }

    const userId = await restRequest(config, {
      method: 'POST',
      path: 'rpc/resolve_user_id_by_email',
      bearer: config.serviceRoleKey,
      body: { target_email: config.ownerEmail },
    });

    if (!userId || typeof userId !== 'string') {
      throw new ApiError(
        503,
        'owner_not_found',
        'The configured Nota owner account has not signed up yet. Sign up at https://notes.example.com or run deploy/self-hosted/nota-api/bind-owner.sh <email>.'
      );
    }

    return {
      userId,
      userJwt: mintUserJwt(userId, config.jwtSecret),
      authSource: 'owner_key',
    };
  }

  throw new ApiError(401, 'unauthorized', 'Invalid API credential.', UNAUTHORIZED_HEADERS);
}
