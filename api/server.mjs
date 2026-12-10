import http from 'node:http';
import { ApiError } from './errors.mjs';
import { authenticateRequest, authenticateUserJwt } from './auth.mjs';
import { createRateLimiter, getClientIp } from './rate-limit.mjs';
import {
  handleIndex,
  handleHealth,
  handleMe,
  handleListFolders,
  handleCreateFolder,
  handleGetFolder,
  handleUpdateFolder,
  handleDeleteFolder,
  handleListNotes,
  handleCreateNote,
  handleGetNote,
  handleUpdateNote,
  handleMoveNote,
  handleDeleteNote,
} from './routes.mjs';
import {
  handleRecoveryCodesStatus,
  handleGenerateRecoveryCodes,
  handleRecoverWithCode,
  handleListApiKeys,
  handleCreateApiKey,
  handleRevokeApiKey,
} from './mfa-routes.mjs';
import { handleDictationStatus, handleDictationChunk } from './dictation.mjs';

const MAX_BODY_BYTES = 2 * 1024 * 1024; // 2 MiB
const MAX_AUDIO_BYTES = 12 * 1024 * 1024; // 12 MiB (~6 min of 16kHz mono WAV)
const ONE_MINUTE_MS = 60_000;
const FIVE_MINUTES_MS = 5 * 60_000;
const FIFTEEN_MINUTES_MS = 15 * 60_000;

// Isolated limiters so an IP flood or agent auth failure can NEVER evict or block
// browser 2FA recovery, dictation, or authenticated API key counters.
const ipFloodLimiter = createRateLimiter({ maxBuckets: 10_000 });
const agentAuthFailLimiter = createRateLimiter({ maxBuckets: 5_000 });
const userAuthFailLimiter = createRateLimiter({ maxBuckets: 5_000 });
const agentKeyLimiter = createRateLimiter({ maxBuckets: 2_000 });
const recoverUserLimiter = createRateLimiter({ maxBuckets: 2_000 });
const recoverIpLimiter = createRateLimiter({ maxBuckets: 5_000 });
const authMgmtLimiter = createRateLimiter({ maxBuckets: 2_000 });
const dictationLimiter = createRateLimiter({ maxBuckets: 2_000 });

function loadConfig() {
  const required = ['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_JWT_SECRET'];
  const missing = required.filter(name => !process.env[name] || !process.env[name].trim());
  if (missing.length > 0) {
    throw new Error(`Missing required environment variables: ${missing.join(', ')}`);
  }

  const parsedLimit = Number(process.env.NOTA_API_RATE_LIMIT_PER_MIN || 60);
  const rateLimitPerMin = Number.isInteger(parsedLimit) && parsedLimit >= 5 && parsedLimit <= 10_000
    ? parsedLimit
    : 60;

  const allowedOrigins = (process.env.NOTA_API_ALLOWED_ORIGINS || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);

  return {
    host: (process.env.NOTA_API_HOST || '127.0.0.1').trim(),
    port: Number(process.env.NOTA_API_PORT || 3000),
    supabaseUrl: process.env.SUPABASE_URL.trim(),
    anonKey: process.env.SUPABASE_ANON_KEY.trim(),
    serviceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY.trim(),
    jwtSecret: process.env.SUPABASE_JWT_SECRET.trim(),
    groqApiKey: (process.env.GROQ_API_KEY || '').trim(),
    dictationSttModel: (process.env.NOTA_DICTATION_STT_MODEL || 'whisper-large-v3-turbo').trim(),
    dictationCleanupModel: (process.env.NOTA_DICTATION_CLEANUP_MODEL || 'openai/gpt-oss-120b').trim(),
    rateLimitPerMin,
    allowedOrigins: new Set(allowedOrigins),
  };
}

function isLoopbackRemote(req) {
  const addr = req.socket?.remoteAddress || '';
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

function isLoopbackHost(hostHeader) {
  if (!hostHeader || typeof hostHeader !== 'string') return false;
  const hostOnly = hostHeader.trim().toLowerCase().replace(/:\d+$/, '');
  return hostOnly === '127.0.0.1' || hostOnly === 'localhost' || hostOnly === '[::1]';
}

function hasProxyHeaders(req) {
  return Boolean(
    req.headers['cf-visitor']
    || req.headers['cf-connecting-ip']
    || req.headers['cf-ray']
    || req.headers['x-forwarded-proto']
    || req.headers['x-forwarded-host']
    || req.headers['x-forwarded-for']
  );
}

/**
 * Defense-in-depth origin HTTPS enforcement (behind Cloudflare WAF plain-HTTP refusal).
 * - Direct local loopback health/verification calls (loopback socket + loopback Host + zero proxy headers) pass.
 * - Any proxied request or public-host request MUST prove HTTPS via CF-Visitor / X-Forwarded-Proto;
 *   plain HTTP is refused outright with 426 Upgrade Required.
 */
function enforceHttps(req) {
  if (!isLoopbackRemote(req)) {
    throw new ApiError(426, 'https_required', 'HTTPS is required. Plain HTTP requests are refused.');
  }

  const cfVisitor = typeof req.headers['cf-visitor'] === 'string' ? req.headers['cf-visitor'] : '';
  const xfp = typeof req.headers['x-forwarded-proto'] === 'string'
    ? req.headers['x-forwarded-proto'].split(',')[0].trim().toLowerCase()
    : '';

  if (cfVisitor.includes('"scheme":"http"')) {
    throw new ApiError(426, 'https_required', 'HTTPS is required. Plain HTTP requests are refused.');
  }
  if (xfp && xfp !== 'https') {
    throw new ApiError(426, 'https_required', 'HTTPS is required. Plain HTTP requests are refused.');
  }

  // Only allow unproxied direct loopback traffic when socket is loopback, Host is loopback,
  // AND zero Cloudflare/reverse-proxy headers are present.
  const isDirectLoopback = isLoopbackHost(req.headers.host) && !hasProxyHeaders(req);
  if (!isDirectLoopback) {
    const provenHttps = cfVisitor.includes('"scheme":"https"') || xfp === 'https';
    if (!provenHttps) {
      throw new ApiError(426, 'https_required', 'HTTPS is required. Plain HTTP requests are refused.');
    }
  }
}

function isBrowserRoute(pathname) {
  return pathname.startsWith('/v1/auth/') || pathname === '/v1/dictation' || pathname.startsWith('/v1/dictation/');
}

function getCorsHeaders(req, pathname, config) {
  if (!isBrowserRoute(pathname)) return {};
  const origin = req.headers.origin;
  if (typeof origin !== 'string' || !config.allowedOrigins.has(origin)) {
    return {};
  }
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Dictation-Chunk',
    'Access-Control-Expose-Headers': 'Retry-After, X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Reset',
    'Access-Control-Max-Age': '600',
    Vary: 'Origin',
  };
}

async function readRawBody(req, maxBytes = MAX_AUDIO_BYTES) {
  const contentLength = Number(req.headers['content-length']);
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    req.pause();
    throw new ApiError(
      413,
      'payload_too_large',
      `Request body exceeds maximum size of ${maxBytes} bytes.`,
      { Connection: 'close' }
    );
  }

  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;

    const onData = chunk => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        settled = true;
        chunks.length = 0;
        req.removeListener('data', onData);
        req.removeListener('end', onEnd);
        req.removeListener('error', onError);
        req.pause();
        reject(new ApiError(
          413,
          'payload_too_large',
          `Request body exceeds maximum size of ${maxBytes} bytes.`,
          { Connection: 'close' }
        ));
        return;
      }
      chunks.push(chunk);
    };

    const onError = err => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    const onEnd = () => {
      if (settled) return;
      settled = true;
      resolve(total === 0 ? Buffer.alloc(0) : Buffer.concat(chunks, total));
    };

    req.on('data', onData);
    req.on('error', onError);
    req.on('end', onEnd);
  });
}

async function readJsonBody(req) {
  const buf = await readRawBody(req, MAX_BODY_BYTES);
  if (buf.length === 0) return {};
  const raw = buf.toString('utf8').trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new ApiError(400, 'invalid_json', 'Request body must be valid JSON.');
  }
}

async function authenticateBrowserUser(req, url, config, clientIp, { requireMfa = true } = {}) {
  const failedUserCheck = userAuthFailLimiter.isLimited(`user_auth_fail:${clientIp}`, { limit: 20 });
  if (failedUserCheck.limited) {
    throw new ApiError(
      429,
      'rate_limited',
      'Too many failed authentication attempts. Please wait before retrying.',
      failedUserCheck.headers
    );
  }
  try {
    return await authenticateUserJwt(req, url, config, { requireMfa });
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) {
      userAuthFailLimiter.consume(`user_auth_fail:${clientIp}`, { limit: 20, windowMs: FIVE_MINUTES_MS });
    }
    throw err;
  }
}

function sendJson(res, status, body, extraHeaders = {}, headOnly = false, closeSocketAfter = null) {
  const payload = body === null ? '' : JSON.stringify(body);
  const headers = {
    'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    ...extraHeaders,
  };
  if (body !== null) {
    headers['Content-Type'] = 'application/json; charset=utf-8';
    headers['Content-Length'] = Buffer.byteLength(payload);
  }
  res.writeHead(status, headers);
  if (closeSocketAfter) {
    res.once('finish', () => {
      if (!closeSocketAfter.destroyed) closeSocketAfter.destroy();
    });
  }
  res.end(headOnly || body === null ? undefined : payload);
}

async function dispatch(req, res, config, url, pathname, corsHeaders) {
  const method = (req.method || 'GET').toUpperCase();

  enforceHttps(req);

  // CORS preflight for browser endpoints (`/v1/auth/*` and `/v1/dictation*`)
  if (method === 'OPTIONS' && isBrowserRoute(pathname)) {
    return sendJson(res, 204, null, corsHeaders);
  }

  // Public unauthenticated endpoints (no user data)
  if (pathname === '/' && (method === 'GET' || method === 'HEAD')) {
    const result = handleIndex();
    return sendJson(res, result.status, result.body, {}, method === 'HEAD');
  }
  if (pathname === '/health' && (method === 'GET' || method === 'HEAD')) {
    const result = handleHealth();
    return sendJson(res, result.status, result.body, {}, method === 'HEAD');
  }

  if (!pathname.startsWith('/v1/')) {
    throw new ApiError(404, 'not_found', `No route matches ${method} ${pathname}.`);
  }

  const clientIp = getClientIp(req);

  // Pre-auth IP flood protection on all /v1/* traffic
  const ipFlood = ipFloodLimiter.consume(`ip_v1:${clientIp}`, { limit: 300, windowMs: ONE_MINUTE_MS });
  if (!ipFlood.allowed) {
    throw new ApiError(
      429,
      'rate_limited',
      'Too many requests from this IP address. Please wait before retrying.',
      ipFlood.headers
    );
  }

  // ---------------------------------------------------------------------------
  // User-authenticated security endpoints (/v1/auth/*) — require live Supabase user JWT
  // ---------------------------------------------------------------------------
  if (pathname.startsWith('/v1/auth/')) {
    const isRecoverRoute = pathname === '/v1/auth/mfa/recover';
    const userAuth = await authenticateBrowserUser(req, url, config, clientIp, { requireMfa: !isRecoverRoute });

    if (isRecoverRoute) {
      if (method !== 'POST') {
        throw new ApiError(405, 'method_not_allowed', 'Method not allowed.', { Allow: 'POST' });
      }
      const userRl = recoverUserLimiter.consume(`mfa_recover_user:${userAuth.userId}`, { limit: 5, windowMs: FIFTEEN_MINUTES_MS });
      const ipRl = recoverIpLimiter.consume(`mfa_recover_ip:${clientIp}`, { limit: 10, windowMs: FIFTEEN_MINUTES_MS });
      if (!userRl.allowed || !ipRl.allowed) {
        const rlHeaders = !userRl.allowed ? userRl.headers : ipRl.headers;
        throw new ApiError(
          429,
          'rate_limited',
          'Too many recovery code attempts. Please wait 15 minutes before trying again.',
          rlHeaders
        );
      }
      const body = await readJsonBody(req);
      const result = await handleRecoverWithCode(config, userAuth, body);
      return sendJson(res, result.status, result.body, { ...corsHeaders, ...userRl.headers });
    }

    const mgmtRl = authMgmtLimiter.consume(`auth_mgmt:${userAuth.userId}`, { limit: 30, windowMs: FIVE_MINUTES_MS });
    if (!mgmtRl.allowed) {
      throw new ApiError(
        429,
        'rate_limited',
        'Too many security settings requests. Please wait before retrying.',
        mgmtRl.headers
      );
    }
    const authHeaders = { ...corsHeaders, ...mgmtRl.headers };

    if (pathname === '/v1/auth/mfa/recovery-codes/status') {
      if (method !== 'GET') throw new ApiError(405, 'method_not_allowed', 'Method not allowed.', { Allow: 'GET' });
      const result = await handleRecoveryCodesStatus(config, userAuth);
      return sendJson(res, result.status, result.body, authHeaders);
    }

    if (pathname === '/v1/auth/mfa/recovery-codes') {
      if (method !== 'POST') throw new ApiError(405, 'method_not_allowed', 'Method not allowed.', { Allow: 'POST' });
      const result = await handleGenerateRecoveryCodes(config, userAuth);
      return sendJson(res, result.status, result.body, authHeaders);
    }

    if (pathname === '/v1/auth/keys') {
      if (method === 'GET') {
        const result = await handleListApiKeys(config, userAuth);
        return sendJson(res, result.status, result.body, authHeaders);
      }
      if (method === 'POST') {
        const body = await readJsonBody(req);
        const result = await handleCreateApiKey(config, userAuth, body);
        return sendJson(res, result.status, result.body, authHeaders);
      }
      throw new ApiError(405, 'method_not_allowed', 'Method not allowed.', { Allow: 'GET, POST' });
    }

    const keyMatch = pathname.match(/^\/v1\/auth\/keys\/([^/]+)$/);
    if (keyMatch) {
      if (method !== 'DELETE') throw new ApiError(405, 'method_not_allowed', 'Method not allowed.', { Allow: 'DELETE' });
      const keyId = decodeURIComponent(keyMatch[1]);
      const result = await handleRevokeApiKey(config, userAuth, keyId);
      return sendJson(res, result.status, result.body, authHeaders);
    }

    throw new ApiError(404, 'not_found', `No route matches ${method} ${pathname}.`);
  }

  // ---------------------------------------------------------------------------
  // User-authenticated voice dictation endpoints (/v1/dictation*) — live Supabase JWT
  // ---------------------------------------------------------------------------
  if (pathname === '/v1/dictation' || pathname.startsWith('/v1/dictation/')) {
    const userAuth = await authenticateBrowserUser(req, url, config, clientIp, { requireMfa: true });

    if (pathname === '/v1/dictation') {
      if (method !== 'GET') throw new ApiError(405, 'method_not_allowed', 'Method not allowed.', { Allow: 'GET' });
      const result = handleDictationStatus(config);
      return sendJson(res, result.status, result.body, corsHeaders);
    }

    if (pathname === '/v1/dictation/chunks') {
      if (method !== 'POST') throw new ApiError(405, 'method_not_allowed', 'Method not allowed.', { Allow: 'POST' });
      const dictRl = dictationLimiter.consume(`dictation:${userAuth.userId}`, { limit: 60, windowMs: FIVE_MINUTES_MS });
      if (!dictRl.allowed) {
        throw new ApiError(
          429,
          'rate_limited',
          'Too many dictation requests. Wait a moment and tap retry.',
          dictRl.headers
        );
      }
      const contentType = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
      if (contentType !== 'application/octet-stream' && contentType !== 'audio/wav') {
        throw new ApiError(415, 'unsupported_media_type', 'Send WAV audio with Content-Type: application/octet-stream.');
      }
      const wavBytes = await readRawBody(req, MAX_AUDIO_BYTES);
      const result = await handleDictationChunk(config, userAuth, req, wavBytes);
      return sendJson(res, result.status, result.body, { ...corsHeaders, ...dictRl.headers });
    }

    throw new ApiError(404, 'not_found', `No route matches ${method} ${pathname}.`);
  }

  // ---------------------------------------------------------------------------
  // Agent API endpoints (/v1/me, /v1/folders, /v1/notes) — hashed DB API key ONLY
  // ---------------------------------------------------------------------------
  const failedAgentCheck = agentAuthFailLimiter.isLimited(`agent_auth_fail:${clientIp}`, { limit: 20 });
  if (failedAgentCheck.limited) {
    throw new ApiError(
      429,
      'rate_limited',
      'Too many failed API authentication attempts. Please wait before retrying.',
      failedAgentCheck.headers
    );
  }

  let auth;
  try {
    auth = await authenticateRequest(req, url, config);
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) {
      agentAuthFailLimiter.consume(`agent_auth_fail:${clientIp}`, { limit: 20, windowMs: FIVE_MINUTES_MS });
    }
    throw err;
  }

  const keyRl = agentKeyLimiter.consume(`agent_key:${auth.keyId}`, {
    limit: config.rateLimitPerMin,
    windowMs: ONE_MINUTE_MS,
  });
  if (!keyRl.allowed) {
    throw new ApiError(
      429,
      'rate_limited',
      `Rate limit of ${config.rateLimitPerMin} requests/minute exceeded for this API key.`,
      keyRl.headers
    );
  }

  // /v1/me
  if (pathname === '/v1/me') {
    if (method !== 'GET') throw new ApiError(405, 'method_not_allowed', 'Method not allowed.', { ...keyRl.headers, Allow: 'GET' });
    const result = await handleMe(config, auth);
    return sendJson(res, result.status, result.body, keyRl.headers);
  }

  // /v1/folders
  if (pathname === '/v1/folders') {
    if (method === 'GET') {
      const result = await handleListFolders(config, auth, url);
      return sendJson(res, result.status, result.body, keyRl.headers);
    }
    if (method === 'POST') {
      const body = await readJsonBody(req);
      const result = await handleCreateFolder(config, auth, body);
      return sendJson(res, result.status, result.body, keyRl.headers);
    }
    throw new ApiError(405, 'method_not_allowed', 'Method not allowed.', { ...keyRl.headers, Allow: 'GET, POST' });
  }

  // /v1/folders/:id
  const folderMatch = pathname.match(/^\/v1\/folders\/([^/]+)$/);
  if (folderMatch) {
    const folderId = decodeURIComponent(folderMatch[1]);
    if (method === 'GET') {
      const result = await handleGetFolder(config, auth, folderId);
      return sendJson(res, result.status, result.body, keyRl.headers);
    }
    if (method === 'PATCH') {
      const body = await readJsonBody(req);
      const result = await handleUpdateFolder(config, auth, folderId, body);
      return sendJson(res, result.status, result.body, keyRl.headers);
    }
    if (method === 'DELETE') {
      const result = await handleDeleteFolder(config, auth, folderId);
      return sendJson(res, result.status, result.body, keyRl.headers);
    }
    throw new ApiError(405, 'method_not_allowed', 'Method not allowed.', { ...keyRl.headers, Allow: 'GET, PATCH, DELETE' });
  }

  // /v1/notes
  if (pathname === '/v1/notes') {
    if (method === 'GET') {
      const result = await handleListNotes(config, auth, url);
      return sendJson(res, result.status, result.body, keyRl.headers);
    }
    if (method === 'POST') {
      const body = await readJsonBody(req);
      const result = await handleCreateNote(config, auth, body);
      return sendJson(res, result.status, result.body, keyRl.headers);
    }
    throw new ApiError(405, 'method_not_allowed', 'Method not allowed.', { ...keyRl.headers, Allow: 'GET, POST' });
  }

  // /v1/notes/:id/move
  const noteMoveMatch = pathname.match(/^\/v1\/notes\/([^/]+)\/move$/);
  if (noteMoveMatch) {
    if (method !== 'POST') throw new ApiError(405, 'method_not_allowed', 'Method not allowed.', { ...keyRl.headers, Allow: 'POST' });
    const noteId = decodeURIComponent(noteMoveMatch[1]);
    const body = await readJsonBody(req);
    const result = await handleMoveNote(config, auth, noteId, body);
    return sendJson(res, result.status, result.body, keyRl.headers);
  }

  // /v1/notes/:id
  const noteMatch = pathname.match(/^\/v1\/notes\/([^/]+)$/);
  if (noteMatch) {
    const noteId = decodeURIComponent(noteMatch[1]);
    if (method === 'GET') {
      const result = await handleGetNote(config, auth, noteId);
      return sendJson(res, result.status, result.body, keyRl.headers);
    }
    if (method === 'PATCH') {
      const body = await readJsonBody(req);
      const result = await handleUpdateNote(config, auth, noteId, body);
      return sendJson(res, result.status, result.body, keyRl.headers);
    }
    if (method === 'DELETE') {
      const result = await handleDeleteNote(config, auth, noteId);
      return sendJson(res, result.status, result.body, keyRl.headers);
    }
    throw new ApiError(405, 'method_not_allowed', 'Method not allowed.', { ...keyRl.headers, Allow: 'GET, PATCH, DELETE' });
  }

  throw new ApiError(404, 'not_found', `No route matches ${method} ${pathname}.`, keyRl.headers);
}

const config = loadConfig();

const server = http.createServer(async (req, res) => {
  let url;
  let pathname = '/';
  let corsHeaders = {};
  try {
    url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    pathname = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, '') : url.pathname;
    corsHeaders = getCorsHeaders(req, pathname, config);
    await dispatch(req, res, config, url, pathname, corsHeaders);
  } catch (err) {
    // Centrally attach CORS headers to EVERY `/v1/auth/*` error response so browsers always see
    // the real status, error message, and `Retry-After` header.
    if (err instanceof ApiError) {
      sendJson(
        res,
        err.status,
        { error: err.code, message: err.message },
        { ...corsHeaders, ...err.headers },
        false,
        err.status === 413 ? req : null
      );
      return;
    }
    if (err instanceof URIError) {
      sendJson(res, 400, { error: 'invalid_url', message: 'Malformed URL encoding.' }, corsHeaders);
      return;
    }
    console.error('[nota-api] unexpected error:', err?.message || err);
    sendJson(res, 500, { error: 'internal_error', message: 'Internal server error.' }, corsHeaders);
  }
});

server.requestTimeout = 45_000;
server.headersTimeout = 15_000;
server.keepAliveTimeout = 65_000;

server.listen(config.port, config.host, () => {
  console.log(`[nota-api] listening on http://${config.host}:${config.port} (rate_limit=${config.rateLimitPerMin}/min)`);
});

function shutdown(signal) {
  console.log(`[nota-api] received ${signal}, shutting down`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 5_000).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
