/**
 * Isolated, memory-bounded fixed-window rate limiters.
 * Separate instances keep high-volume IP flood traffic from ever evicting
 * active API-key or MFA-recovery counters.
 */
export function createRateLimiter({ maxBuckets = 5_000 } = {}) {
  const buckets = new Map();
  let lastSweepAt = 0;

  function sweepExpired(now) {
    if (now - lastSweepAt < 30_000 && buckets.size < maxBuckets) return;
    lastSweepAt = now;
    for (const [key, entry] of buckets) {
      if (entry.resetAt <= now) {
        buckets.delete(key);
      }
    }
    while (buckets.size >= maxBuckets) {
      const oldestKey = buckets.keys().next().value;
      if (oldestKey === undefined) break;
      buckets.delete(oldestKey);
    }
  }

  function consume(key, { limit, windowMs }) {
    const now = Date.now();
    sweepExpired(now);

    let entry = buckets.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      buckets.set(key, entry);
    }

    entry.count += 1;
    const remaining = Math.max(0, limit - entry.count);
    const resetSeconds = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
    const allowed = entry.count <= limit;

    const headers = {
      'X-RateLimit-Limit': String(limit),
      'X-RateLimit-Remaining': String(remaining),
      'X-RateLimit-Reset': String(Math.ceil(entry.resetAt / 1000)),
    };
    if (!allowed) {
      headers['Retry-After'] = String(resetSeconds);
    }

    return { allowed, limit, remaining, resetSeconds, headers };
  }

  function isLimited(key, { limit }) {
    const now = Date.now();
    const entry = buckets.get(key);
    if (!entry || entry.resetAt <= now) {
      if (entry) buckets.delete(key);
      return { limited: false, headers: {} };
    }
    if (entry.count < limit) {
      return { limited: false, headers: {} };
    }
    const resetSeconds = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
    return {
      limited: true,
      resetSeconds,
      headers: {
        'Retry-After': String(resetSeconds),
        'X-RateLimit-Limit': String(limit),
        'X-RateLimit-Remaining': '0',
        'X-RateLimit-Reset': String(Math.ceil(entry.resetAt / 1000)),
      },
    };
  }

  return { consume, isLimited };
}

/**
 * Extract the authoritative client IP.
 * Prefer Cloudflare's `CF-Connecting-IP` (set by Cloudflare edge on tunnel traffic);
 * never trust arbitrary `X-Forwarded-For` headers from untrusted clients.
 */
export function getClientIp(req) {
  const cfIp = req.headers['cf-connecting-ip'];
  if (typeof cfIp === 'string' && cfIp.trim()) {
    return cfIp.trim().slice(0, 128);
  }
  return (req.socket?.remoteAddress || 'unknown').slice(0, 128);
}
