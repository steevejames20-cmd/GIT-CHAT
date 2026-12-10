'use strict';

function createRateLimiter(limit, windowMs) {
  const hits = new Map();

  function allow(key) {
    const now = Date.now();
    const recent = (hits.get(key) || []).filter((time) => now - time < windowMs);
    if (recent.length >= limit) {
      hits.set(key, recent);
      return false;
    }
    recent.push(now);
    hits.set(key, recent);
    return true;
  }

  const cleaner = setInterval(() => {
    const now = Date.now();
    for (const [key, times] of hits) {
      if (times.every((time) => now - time >= windowMs)) {
        hits.delete(key);
      }
    }
  }, windowMs);
  cleaner.unref();

  return { allow };
}

module.exports = { createRateLimiter };
