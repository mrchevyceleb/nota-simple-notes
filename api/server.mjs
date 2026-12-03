import http from 'node:http';
import { ApiError } from './errors.mjs';
import { authenticateRequest, sha256Hex } from './auth.mjs';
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

const MAX_BODY_BYTES = 2 * 1024 * 1024; // 2 MiB

function loadConfig() {
  const required = ['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_JWT_SECRET'];
  const missing = required.filter(name => !process.env[name] || !process.env[name].trim());
  if (missing.length > 0) {
    throw new Error(`Missing required environment variables: ${missing.join(', ')}`);
  }
  const ownerApiKey = (process.env.NOTA_API_KEY || '').trim();
  const ownerEmail = (process.env.NOTA_API_OWNER_EMAIL || '').trim();
  const ownerUserId = (process.env.NOTA_API_OWNER_USER_ID || '').trim();
  return {
    host: (process.env.NOTA_API_HOST || '127.0.0.1').trim(),
    port: Number(process.env.NOTA_API_PORT || 8802),
    supabaseUrl: process.env.SUPABASE_URL.trim(),
    anonKey: process.env.SUPABASE_ANON_KEY.trim(),
    serviceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY.trim(),
    jwtSecret: process.env.SUPABASE_JWT_SECRET.trim(),
    ownerApiKeyHash: ownerApiKey ? sha256Hex(ownerApiKey) : null,
    ownerEmail: ownerEmail || null,
    ownerUserId: ownerUserId || null,
  };
}

async function readJsonBody(req) {
  const contentLength = Number(req.headers['content-length']);
  if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
    req.pause();
    throw new ApiError(
      413,
      'payload_too_large',
      `Request body exceeds maximum size of ${MAX_BODY_BYTES} bytes.`,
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
      if (total > MAX_BODY_BYTES) {
        settled = true;
        chunks.length = 0;
        req.removeListener('data', onData);
        req.removeListener('end', onEnd);
        req.removeListener('error', onError);
        req.pause();
        reject(new ApiError(
          413,
          'payload_too_large',
          `Request body exceeds maximum size of ${MAX_BODY_BYTES} bytes.`,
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
      if (total === 0) {
        resolve({});
        return;
      }
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new ApiError(400, 'invalid_json', 'Request body must be valid JSON.'));
      }
    };

    req.on('data', onData);
    req.on('error', onError);
    req.on('end', onEnd);
  });
}

function sendJson(res, status, body, extraHeaders = {}, headOnly = false, closeSocketAfter = null) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    ...extraHeaders,
  });
  if (closeSocketAfter) {
    res.once('finish', () => {
      if (!closeSocketAfter.destroyed) closeSocketAfter.destroy();
    });
  }
  res.end(headOnly ? undefined : payload);
}

async function dispatch(req, res, config) {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const pathname = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, '') : url.pathname;
  const method = (req.method || 'GET').toUpperCase();

  // Public unauthenticated endpoints (no user data)
  if (pathname === '/' && (method === 'GET' || method === 'HEAD')) {
    const result = handleIndex();
    return sendJson(res, result.status, result.body, {}, method === 'HEAD');
  }
  if (pathname === '/health' && (method === 'GET' || method === 'HEAD')) {
    const result = handleHealth();
    return sendJson(res, result.status, result.body, {}, method === 'HEAD');
  }

  // All /v1/* endpoints require a valid bearer credential
  if (!pathname.startsWith('/v1/')) {
    throw new ApiError(404, 'not_found', `No route matches ${method} ${pathname}.`);
  }

  const auth = await authenticateRequest(req, url, config);

  // /v1/me
  if (pathname === '/v1/me') {
    if (method !== 'GET') throw new ApiError(405, 'method_not_allowed', 'Method not allowed.', { Allow: 'GET' });
    const result = await handleMe(config, auth);
    return sendJson(res, result.status, result.body);
  }

  // /v1/folders
  if (pathname === '/v1/folders') {
    if (method === 'GET') {
      const result = await handleListFolders(config, auth, url);
      return sendJson(res, result.status, result.body);
    }
    if (method === 'POST') {
      const body = await readJsonBody(req);
      const result = await handleCreateFolder(config, auth, body);
      return sendJson(res, result.status, result.body);
    }
    throw new ApiError(405, 'method_not_allowed', 'Method not allowed.', { Allow: 'GET, POST' });
  }

  // /v1/folders/:id
  const folderMatch = pathname.match(/^\/v1\/folders\/([^/]+)$/);
  if (folderMatch) {
    const folderId = decodeURIComponent(folderMatch[1]);
    if (method === 'GET') {
      const result = await handleGetFolder(config, auth, folderId);
      return sendJson(res, result.status, result.body);
    }
    if (method === 'PATCH') {
      const body = await readJsonBody(req);
      const result = await handleUpdateFolder(config, auth, folderId, body);
      return sendJson(res, result.status, result.body);
    }
    if (method === 'DELETE') {
      const result = await handleDeleteFolder(config, auth, folderId);
      return sendJson(res, result.status, result.body);
    }
    throw new ApiError(405, 'method_not_allowed', 'Method not allowed.', { Allow: 'GET, PATCH, DELETE' });
  }

  // /v1/notes
  if (pathname === '/v1/notes') {
    if (method === 'GET') {
      const result = await handleListNotes(config, auth, url);
      return sendJson(res, result.status, result.body);
    }
    if (method === 'POST') {
      const body = await readJsonBody(req);
      const result = await handleCreateNote(config, auth, body);
      return sendJson(res, result.status, result.body);
    }
    throw new ApiError(405, 'method_not_allowed', 'Method not allowed.', { Allow: 'GET, POST' });
  }

  // /v1/notes/:id/move
  const noteMoveMatch = pathname.match(/^\/v1\/notes\/([^/]+)\/move$/);
  if (noteMoveMatch) {
    if (method !== 'POST') throw new ApiError(405, 'method_not_allowed', 'Method not allowed.', { Allow: 'POST' });
    const noteId = decodeURIComponent(noteMoveMatch[1]);
    const body = await readJsonBody(req);
    const result = await handleMoveNote(config, auth, noteId, body);
    return sendJson(res, result.status, result.body);
  }

  // /v1/notes/:id
  const noteMatch = pathname.match(/^\/v1\/notes\/([^/]+)$/);
  if (noteMatch) {
    const noteId = decodeURIComponent(noteMatch[1]);
    if (method === 'GET') {
      const result = await handleGetNote(config, auth, noteId);
      return sendJson(res, result.status, result.body);
    }
    if (method === 'PATCH') {
      const body = await readJsonBody(req);
      const result = await handleUpdateNote(config, auth, noteId, body);
      return sendJson(res, result.status, result.body);
    }
    if (method === 'DELETE') {
      const result = await handleDeleteNote(config, auth, noteId);
      return sendJson(res, result.status, result.body);
    }
    throw new ApiError(405, 'method_not_allowed', 'Method not allowed.', { Allow: 'GET, PATCH, DELETE' });
  }

  throw new ApiError(404, 'not_found', `No route matches ${method} ${pathname}.`);
}

const config = loadConfig();

const server = http.createServer(async (req, res) => {
  try {
    await dispatch(req, res, config);
  } catch (err) {
    if (err instanceof ApiError) {
      sendJson(
        res,
        err.status,
        { error: err.code, message: err.message },
        err.headers,
        false,
        err.status === 413 ? req : null
      );
      return;
    }
    if (err instanceof URIError) {
      sendJson(res, 400, { error: 'invalid_url', message: 'Malformed URL encoding.' });
      return;
    }
    console.error('[nota-api] unexpected error:', err?.message || err);
    sendJson(res, 500, { error: 'internal_error', message: 'Internal server error.' });
  }
});

server.requestTimeout = 30_000;
server.headersTimeout = 15_000;
server.keepAliveTimeout = 65_000;

server.listen(config.port, config.host, () => {
  console.log(`[nota-api] listening on http://${config.host}:${config.port}`);
});

function shutdown(signal) {
  console.log(`[nota-api] received ${signal}, shutting down`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 5_000).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
