import crypto from 'node:crypto';
import { ApiError, assertUuid } from './errors.mjs';
import { restRequest } from './supabase.mjs';
import { sha256Hex, timingSafeHexEqual } from './auth.mjs';

// Unambiguous 32-character Crockford-style alphabet (excludes 0/O, 1/I/L).
// 12 characters = 60 bits of entropy per single-use recovery code.
const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const RECOVERY_CODE_COUNT = 8;
const SCRYPT_OPTIONS = { N: 16384, r: 8, p: 1 };
const AUTH_ADMIN_TIMEOUT_MS = 10_000;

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

function hashRecoveryCode(normalizedCode, saltHex) {
  return crypto
    .scryptSync(normalizedCode, Buffer.from(saltHex, 'hex'), 32, SCRYPT_OPTIONS)
    .toString('hex');
}

async function adminDeleteUserFactor(config, userId, factorId) {
  const url = `${config.supabaseUrl.replace(/\/$/, '')}/auth/v1/admin/users/${encodeURIComponent(userId)}/factors/${encodeURIComponent(factorId)}`;
  let res;
  try {
    res = await fetch(url, {
      method: 'DELETE',
      headers: {
        apikey: config.serviceRoleKey,
        Authorization: `Bearer ${config.serviceRoleKey}`,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(AUTH_ADMIN_TIMEOUT_MS),
    });
  } catch (err) {
    console.error('[nota-api] GoTrue admin factor delete error:', err?.message || 'network failure');
    throw new ApiError(502, 'upstream_unavailable', 'Could not reach authentication service to reset 2FA.');
  }

  if (!res.ok && res.status !== 404) {
    console.error('[nota-api] GoTrue admin factor delete status:', res.status);
    throw new ApiError(502, 'auth_admin_error', 'Failed to remove existing 2FA factor during recovery.');
  }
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
  if (!userAuth.hasVerifiedMfa || userAuth.aal !== 'aal2') {
    throw new ApiError(
      400,
      'mfa_not_enabled',
      'Enable and verify two-factor authentication before generating recovery codes.'
    );
  }

  const existing = await restRequest(config, {
    method: 'GET',
    path: `mfa_recovery_codes?select=id&user_id=eq.${encodeURIComponent(userAuth.userId)}`,
    bearer: config.serviceRoleKey,
  });
  const oldIds = Array.isArray(existing) ? existing.map(r => r.id) : [];

  const plainCodes = [];
  const rowsToInsert = [];
  for (let i = 0; i < RECOVERY_CODE_COUNT; i++) {
    const formatted = generateRecoveryCode();
    const normalized = normalizeRecoveryCode(formatted);
    const saltHex = crypto.randomBytes(16).toString('hex');
    const hashHex = hashRecoveryCode(normalized, saltHex);
    plainCodes.push(formatted);
    rowsToInsert.push({
      user_id: userAuth.userId,
      code_salt: saltHex,
      code_hash: hashHex,
    });
  }

  // Insert the replacement batch FIRST so an upstream error can never leave the user with zero codes.
  await restRequest(config, {
    method: 'POST',
    path: 'mfa_recovery_codes',
    bearer: config.serviceRoleKey,
    prefer: 'return=minimal',
    body: rowsToInsert,
  });

  if (oldIds.length > 0) {
    const inClause = oldIds.map(id => encodeURIComponent(id)).join(',');
    await restRequest(config, {
      method: 'DELETE',
      path: `mfa_recovery_codes?user_id=eq.${encodeURIComponent(userAuth.userId)}&id=in.(${inClause})`,
      bearer: config.serviceRoleKey,
      prefer: 'return=minimal',
    }).catch(err => {
      console.error('[nota-api] failed cleaning old recovery codes:', err?.message || err);
    });
  }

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
    const candidateHash = hashRecoveryCode(normalized, row.code_salt);
    if (timingSafeHexEqual(candidateHash, row.code_hash)) {
      matchedRow = row;
      break;
    }
  }

  if (!matchedRow) {
    throw new ApiError(401, 'invalid_recovery_code', 'Invalid or already-used recovery code.');
  }

  // Atomic single-use claim: only proceeds if `used_at IS NULL` at commit time.
  const claimed = await restRequest(config, {
    method: 'PATCH',
    path: `mfa_recovery_codes?id=eq.${encodeURIComponent(matchedRow.id)}&used_at=is.null&select=id`,
    bearer: config.serviceRoleKey,
    prefer: 'return=representation',
    body: { used_at: new Date().toISOString() },
  });

  if (!Array.isArray(claimed) || claimed.length !== 1) {
    throw new ApiError(401, 'invalid_recovery_code', 'This recovery code has already been used.');
  }

  // Remove all MFA factors on this account so the user regains immediate access and can re-enroll.
  for (const factor of userAuth.factors) {
    if (factor && factor.id) {
      await adminDeleteUserFactor(config, userAuth.userId, factor.id);
    }
  }

  const remainingCodes = Math.max(0, unused.length - 1);
  return {
    status: 200,
    body: {
      recovered: true,
      remaining_codes: remainingCodes,
      message: 'Recovery code accepted and old authenticator removed. Please set up a new authenticator app in Security settings.',
    },
  };
}

/**
 * Claim any pre-provisioned hash-only owner keys matching this signed-in user's email
 * so the owner immediately sees and can revoke their self-hosted secret-store key in the UI.
 */
async function claimPreProvisionedOwnerKeys(config, userAuth) {
  if (!userAuth.email) return;
  const emailLower = userAuth.email.trim().toLowerCase();

  const pending = await restRequest(config, {
    method: 'GET',
    path: 'api_keys?select=id,owner_email&user_id=is.null&owner_email=not.is.null',
    bearer: config.serviceRoleKey,
  });

  if (!Array.isArray(pending) || pending.length === 0) return;

  for (const row of pending) {
    if (typeof row.owner_email === 'string' && row.owner_email.trim().toLowerCase() === emailLower) {
      await restRequest(config, {
        method: 'PATCH',
        path: `api_keys?id=eq.${encodeURIComponent(row.id)}&user_id=is.null`,
        bearer: config.serviceRoleKey,
        prefer: 'return=minimal',
        body: { user_id: userAuth.userId, owner_email: null },
      }).catch(() => {});
    }
  }
}

export async function handleListApiKeys(config, userAuth) {
  await claimPreProvisionedOwnerKeys(config, userAuth);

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
