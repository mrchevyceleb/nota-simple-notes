import crypto from 'node:crypto';
import { ApiError, assertUuid } from './errors.mjs';
import { restRequest } from './supabase.mjs';
import { sha256Hex, timingSafeHexEqual } from './auth.mjs';

// Unambiguous 32-character Crockford-style alphabet (excludes 0/O, 1/I/L).
// 12 characters = 60 bits of entropy per single-use recovery code.
const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const RECOVERY_CODE_COUNT = 8;
const SCRYPT_OPTIONS = { N: 16384, r: 8, p: 1 };
const MAX_CONCURRENT_SCRYPT = 4;

let activeScryptOps = 0;
const scryptWaiters = [];

function acquireScryptSlot() {
  if (activeScryptOps < MAX_CONCURRENT_SCRYPT) {
    activeScryptOps += 1;
    return Promise.resolve();
  }
  return new Promise(resolve => {
    scryptWaiters.push(resolve);
  });
}

function releaseScryptSlot() {
  const next = scryptWaiters.shift();
  if (next) {
    next();
  } else {
    activeScryptOps = Math.max(0, activeScryptOps - 1);
  }
}

async function hashRecoveryCodeAsync(normalizedCode, saltHex) {
  await acquireScryptSlot();
  try {
    const derived = await new Promise((resolve, reject) => {
      crypto.scrypt(
        normalizedCode,
        Buffer.from(saltHex, 'hex'),
        32,
        SCRYPT_OPTIONS,
        (err, buf) => (err ? reject(err) : resolve(buf))
      );
    });
    return derived.toString('hex');
  } finally {
    releaseScryptSlot();
  }
}

function generateRecoveryCode() {
  const bytes = crypto.randomBytes(12);
  let chars = '';
  for (let i = 0; i < 12; i++) {
    chars += RECOVERY_ALPHABET[bytes[i] & 31];
  }
  return `${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;
}

function normalizeRecoveryCode(raw) {
  if (typeof raw !== 'string') return '';
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export async function handleRecoveryCodesStatus(config, userAuth) {
  const rows = await restRequest(config, {
    method: 'GET',
    path: `mfa_recovery_codes?select=id,used_at&user_id=eq.${encodeURIComponent(userAuth.userId)}`,
    bearer: config.serviceRoleKey,
  });

  const list = Array.isArray(rows) ? rows : [];
  const remaining = list.filter(r => r.used_at === null).length;

  return {
    status: 200,
    body: {
      has_verified_mfa: userAuth.hasVerifiedMfa,
      total_count: list.length,
      remaining_count: remaining,
    },
  };
}

export async function handleGenerateRecoveryCodes(config, userAuth) {
  if (!userAuth.hasVerifiedMfa || userAuth.aal !== 'aal2' || userAuth.verifiedFactorIds.length === 0) {
    throw new ApiError(
      400,
      'mfa_not_enabled',
      'Enable and verify two-factor authentication before generating recovery codes.'
    );
  }

  const boundFactorId = userAuth.verifiedFactorIds[0];
  const plainCodes = Array.from({ length: RECOVERY_CODE_COUNT }, () => generateRecoveryCode());

  // Hash all 8 codes asynchronously without blocking the event loop.
  const rowsToInsert = await Promise.all(
    plainCodes.map(async formatted => {
      const normalized = normalizeRecoveryCode(formatted);
      const saltHex = crypto.randomBytes(16).toString('hex');
      const hashHex = await hashRecoveryCodeAsync(normalized, saltHex);
      return { code_salt: saltHex, code_hash: hashHex };
    })
  );

  // Single advisory-locked Postgres transaction verifies the live aal2 session and replaces the entire batch bound to the active factor.
  await restRequest(config, {
    method: 'POST',
    path: 'rpc/replace_mfa_recovery_codes',
    bearer: config.serviceRoleKey,
    body: {
      p_user_id: userAuth.userId,
      p_session_id: userAuth.sessionId,
      p_factor_id: boundFactorId,
      p_codes: rowsToInsert,
    },
  });

  return {
    status: 201,
    body: {
      recovery_codes: plainCodes,
      total_count: plainCodes.length,
      remaining_count: plainCodes.length,
    },
  };
}

export async function handleRecoverWithCode(config, userAuth, body) {
  if (!userAuth.hasVerifiedMfa) {
    throw new ApiError(400, 'mfa_not_enabled', 'Two-factor authentication is not active on this account.');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new ApiError(400, 'invalid_body', 'Request body must be a JSON object with recovery_code.');
  }

  const normalized = normalizeRecoveryCode(body.recovery_code);
  if (normalized.length < 8 || normalized.length > 32) {
    throw new ApiError(401, 'invalid_recovery_code', 'Invalid recovery code.');
  }

  const candidates = await restRequest(config, {
    method: 'GET',
    path: `mfa_recovery_codes?select=id,code_salt,code_hash&user_id=eq.${encodeURIComponent(userAuth.userId)}&used_at=is.null`,
    bearer: config.serviceRoleKey,
  });

  const unused = Array.isArray(candidates) ? candidates : [];
  let matchedRow = null;
  for (const row of unused) {
    const candidateHash = await hashRecoveryCodeAsync(normalized, row.code_salt);
    if (timingSafeHexEqual(candidateHash, row.code_hash)) {
      matchedRow = row;
      break;
    }
  }

  if (!matchedRow) {
    throw new ApiError(401, 'invalid_recovery_code', 'Invalid or already-used recovery code.');
  }

  // Single atomic Postgres transaction: claims the single-use code, revokes ALL OTHER sessions for
  // this account, deletes MFA factors, and retires the old recovery batch so partial failure can
  // never lock out the user or expose other password-only sessions.
  const result = await restRequest(config, {
    method: 'POST',
    path: 'rpc/complete_mfa_recovery',
    bearer: config.serviceRoleKey,
    body: {
      p_user_id: userAuth.userId,
      p_session_id: userAuth.sessionId,
      p_code_id: matchedRow.id,
    },
  });

  if (!result || result.recovered !== true) {
    if (result?.reason === 'invalid_session') {
      throw new ApiError(401, 'unauthorized', 'Session is no longer valid. Please sign in again.');
    }
    throw new ApiError(401, 'invalid_recovery_code', 'This recovery code has already been used.');
  }

  return {
    status: 200,
    body: {
      recovered: true,
      sessions_revoked: Number(result.sessions_revoked || 0),
      factors_removed: Number(result.factors_removed || 0),
      remaining_codes: 0,
      message: 'Recovery code accepted. Other sessions were signed out and your previous authenticator was removed. Set up a new authenticator app in Security & 2FA.',
    },
  };
}

export async function handleListApiKeys(config, userAuth) {
  // Query via user's own JWT so Postgres RLS (`user_id = auth.uid() AND public.mfa_satisfied()`) is enforced too.
  const rows = await restRequest(config, {
    method: 'GET',
    path: 'api_keys?select=id,name,key_prefix,created_at,last_used_at,revoked_at&order=created_at.desc',
    bearer: userAuth.rawJwt,
  });

  return {
    status: 200,
    body: {
      keys: Array.isArray(rows) ? rows : [],
    },
  };
}

export async function handleCreateApiKey(config, userAuth, body) {
  if (body !== undefined && (typeof body !== 'object' || body === null || Array.isArray(body))) {
    throw new ApiError(400, 'invalid_body', 'Request body must be a JSON object.');
  }

  const rawName = body?.name === undefined ? 'Agent API Key' : body.name;
  if (typeof rawName !== 'string') {
    throw new ApiError(400, 'invalid_name', 'Key name must be a string.');
  }
  const name = rawName.trim();
  if (!name || name.length > 80) {
    throw new ApiError(400, 'invalid_name', 'Key name must be between 1 and 80 characters.');
  }

  const plaintext = `nota_${crypto.randomBytes(32).toString('hex')}`;
  const keyPrefix = plaintext.slice(0, 13);
  const keyHash = sha256Hex(plaintext);

  const created = await restRequest(config, {
    method: 'POST',
    path: 'api_keys?select=id,name,key_prefix,created_at,last_used_at,revoked_at',
    bearer: userAuth.rawJwt,
    prefer: 'return=representation',
    body: {
      name,
      key_prefix: keyPrefix,
      key_hash: keyHash,
    },
  });

  const row = Array.isArray(created) ? created[0] : created;
  return {
    status: 201,
    body: {
      key: row,
      secret: plaintext,
    },
  };
}

export async function handleRevokeApiKey(config, userAuth, keyId) {
  const id = assertUuid(keyId, 'key_id');

  const updated = await restRequest(config, {
    method: 'PATCH',
    path: `api_keys?id=eq.${encodeURIComponent(id)}&revoked_at=is.null&select=id,name,key_prefix,created_at,last_used_at,revoked_at`,
    bearer: userAuth.rawJwt,
    prefer: 'return=representation',
    body: { revoked_at: new Date().toISOString() },
  });

  if (!Array.isArray(updated) || updated.length === 0) {
    throw new ApiError(404, 'key_not_found', `Active API key ${id} was not found.`);
  }

  return {
    status: 200,
    body: {
      revoked: true,
      key: updated[0],
    },
  };
}
