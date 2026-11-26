import { describe, expect, it } from 'vitest';

import {
  DEFAULT_MAX_POOL_KEYS,
  DEFAULT_QUOTA_TIME_ZONE,
  KeyPool,
  NETWORK_BACKOFF_SCHEDULE_MS,
  classifyProviderError,
  createKeyPool,
  createMemoryKeyUsageStore,
  describeApiError,
  getNetworkBackoffMs,
  getNextQuotaResetDate,
  getQuotaDateStr,
  hashKeyFingerprint,
  isNonRetryableError,
  maskApiKey,
  redactSecrets,
  resolveKeysFromEnv,
  type KeyUsageState,
} from '@alice/ai';

const KEYS = ['alpha-key-0001', 'bravo-key-0002', 'charlie-key-0003'];
const MODEL = 'gemini-test-model';

/** 2026-01-15T07:30Z == 2026-01-14 23:30 US Pacific (PST, UTC-8). */
const WINTER_BEFORE_RESET_MS = Date.parse('2026-01-15T07:30:00.000Z');
/** 2026-01-15T09:00Z == 2026-01-15 01:00 US Pacific -> new quota day. */
const WINTER_AFTER_RESET_MS = Date.parse('2026-01-15T09:00:00.000Z');
const WINTER_RESET_ISO = '2026-01-15T08:00:00.000Z';

/** 2026-07-15T06:30Z == 2026-07-14 23:30 US Pacific (PDT, UTC-7). */
const SUMMER_BEFORE_RESET_MS = Date.parse('2026-07-15T06:30:00.000Z');
const SUMMER_RESET_ISO = '2026-07-15T07:00:00.000Z';

function makeClock(startMs: number): { now: () => number; set: (ms: number) => void; advance: (ms: number) => void } {
  let current = startMs;
  return {
    now: () => current,
    set: (ms: number) => {
      current = ms;
    },
    advance: (ms: number) => {
      current += ms;
    },
  };
}

function makePool(overrides: ConstructorParameters<typeof KeyPool>[0] = {}) {
  const clock = makeClock(WINTER_BEFORE_RESET_MS);
  const pool = new KeyPool({ keys: KEYS, now: clock.now, ...overrides });
  return { pool, clock };
}

const BURMESE_REGEX = /[\u1000-\u109F]/;

describe('key loading and pool limits', () => {
  it('caps the pool at 5 keys by default and dedupes', () => {
    const pool = new KeyPool({
      keys: ['a', 'a', 'b', 'c', 'd', 'e', 'f', 'g'],
    });
    expect(DEFAULT_MAX_POOL_KEYS).toBe(5);
    expect(pool.size).toBe(5);
    expect(pool.getKeys().map((k) => k.rawKey)).toEqual(['a', 'b', 'c', 'd', 'e']);
  });

  it('honours a custom maxKeys', () => {
    expect(new KeyPool({ keys: ['a', 'b', 'c'], maxKeys: 2 }).size).toBe(2);
  });

  it('assigns 1-based ids, indices, masks and fingerprints', () => {
    const pool = new KeyPool({ keys: ['secret-key-9999'] });
    const [key] = pool.getKeys();
    expect(key).toMatchObject({ id: 'key_1', index: 1, masked: '****9999' });
    expect(key?.fingerprint).toBe(hashKeyFingerprint('secret-key-9999'));
    expect(key?.fingerprint).toHaveLength(16);
  });

  it('never exposes rawKey through getKeys copies used for logging', () => {
    const pool = new KeyPool({ keys: KEYS });
    const snapshotJson = JSON.stringify(pool.getSnapshot());
    for (const k of KEYS) {
      expect(snapshotJson).not.toContain(k);
    }
  });

  it('resolves keys from an injected env record without touching process.env', () => {
    expect(resolveKeysFromEnv({ GEMINI_API_KEYS: 'k1, k2 ,k3' }).map((k) => k.rawKey)).toEqual([
      'k1',
      'k2',
      'k3',
    ]);
    expect(resolveKeysFromEnv({ GEMINI_API_KEYS: 'k1,k2' })[0]?.source).toBe('GEMINI_API_KEYS[1]');
    expect(resolveKeysFromEnv({ GEMINI_API_KEY_1: 'a', GEMINI_API_KEY_2: 'b' }).map((k) => k.source)).toEqual([
      'GEMINI_API_KEY_1',
      'GEMINI_API_KEY_2',
    ]);
    expect(resolveKeysFromEnv({ GEMINI_API_KEY: 'solo' }).map((k) => k.rawKey)).toEqual(['solo']);
    // The comma list takes precedence over the single-key fallback.
    expect(resolveKeysFromEnv({ GEMINI_API_KEYS: 'a,b', GEMINI_API_KEY: 'ignored' }).map((k) => k.rawKey)).toEqual([
      'a',
      'b',
    ]);
    expect(resolveKeysFromEnv({})).toEqual([]);
  });

  it('createKeyPool is equivalent to new KeyPool', () => {
    expect(createKeyPool({ keys: KEYS }).size).toBe(3);
  });
});

describe('round-robin rotation', () => {
  it('cycles through every key in order and wraps around', () => {
    const { pool } = makePool();
    const picks = Array.from({ length: 7 }, () => pool.pickKeyForModel(MODEL)?.id);
    expect(picks).toEqual([
      'key_1',
      'key_2',
      'key_3',
      'key_1',
      'key_2',
      'key_3',
      'key_1',
    ]);
  });

  it('returns null for an empty pool', () => {
    expect(new KeyPool({ keys: [] }).pickKeyForModel(MODEL)).toBeNull();
    expect(new KeyPool({ keys: [] }).areAllKeysInvalid()).toBe(false);
  });

  it('returns copies, not internal references', () => {
    const { pool } = makePool();
    const picked = pool.pickKeyForModel(MODEL);
    expect(picked).not.toBe(pool.getKeys()[0]);
  });

  it('pickFirstValidKey skips keys marked invalid', () => {
    const { pool } = makePool();
    pool.markKeyInvalid('key_1', 'rejected');
    expect(pool.pickFirstValidKey()?.id).toBe('key_2');
  });
});

describe('cooldown skipping', () => {
  it('skips a key that is cooling down for the requested model', () => {
    const { pool, clock } = makePool();
    expect(pool.pickKeyForModel(MODEL)?.id).toBe('key_1');
    pool.markKeyCooldown('key_1', MODEL, 60_000);
    expect(pool.pickKeyForModel(MODEL)?.id).toBe('key_2');
    expect(pool.pickKeyForModel(MODEL)?.id).toBe('key_3');
    // Wrapped around: key_1 is still cooling, so key_2 is returned again.
    expect(pool.pickKeyForModel(MODEL)?.id).toBe('key_2');
  });

  it('cooldown is per key AND per model', () => {
    const { pool } = makePool();
    pool.markKeyCooldown('key_1', MODEL, 60_000);
    expect(pool.pickKeyForModel('other-model')?.id).toBe('key_1');
  });

  it('returns null once every key is cooling down', () => {
    const { pool } = makePool();
    for (const id of ['key_1', 'key_2', 'key_3']) {
      pool.markKeyCooldown(id, MODEL, 60_000);
    }
    expect(pool.pickKeyForModel(MODEL)).toBeNull();
    expect(pool.areAllKeysInvalid()).toBe(false);
  });

  it('enforces a minimum cooldown duration', () => {
    const { pool, clock } = makePool();
    const untilIso = pool.markKeyCooldown('key_1', MODEL, 10);
    expect(Date.parse(untilIso) - clock.now()).toBe(5_000);
  });

  it('expires cooldowns automatically once time passes', () => {
    const { pool, clock } = makePool();
    pool.markKeyCooldown('key_1', MODEL, 10_000);
    expect(pool.pickKeyForModel(MODEL)?.id).toBe('key_2');
    clock.advance(11_000);
    // key_1 is usable again; the cursor happens to be on key_3, then wraps to key_1.
    expect(pool.pickKeyForModel(MODEL)?.id).toBe('key_3');
    expect(pool.pickKeyForModel(MODEL)?.id).toBe('key_1');
  });

  it('clearCooldownsForRetryNow drops short cooldowns but keeps daily exhaustion', () => {
    const { pool } = makePool();
    pool.markKeyCooldown('key_1', MODEL, 60_000);
    pool.markKeyExhaustedDaily('key_2', MODEL);
    pool.clearCooldownsForRetryNow();
    const models = pool.getSnapshot().keys;
    expect(models.find((k) => k.id === 'key_1')?.models[MODEL]?.cooldown_until).toBeUndefined();
    expect(models.find((k) => k.id === 'key_2')?.models[MODEL]?.exhausted_until).toBeDefined();
  });

  it('getEarliestWakeTimeMs reports the soonest usable moment', () => {
    const { pool, clock } = makePool();
    expect(pool.getEarliestWakeTimeMs([MODEL])).toBe(clock.now());
    pool.markKeyCooldown('key_1', MODEL, 30_000);
    pool.markKeyCooldown('key_2', MODEL, 60_000);
    pool.markKeyCooldown('key_3', MODEL, 45_000);
    expect(pool.getEarliestWakeTimeMs([MODEL])).toBe(clock.now() + 30_000);
  });

  it('getEarliestWakeTimeMs falls back to the next quota reset when a key is unknown to a model', () => {
    const { pool, clock } = makePool();
    pool.markKeyExhaustedDaily('key_1', MODEL);
    pool.markKeyExhaustedDaily('key_2', MODEL);
    pool.markKeyExhaustedDaily('key_3', MODEL);
    expect(pool.getEarliestWakeTimeMs([MODEL])).toBe(Date.parse(WINTER_RESET_ISO));
    expect(pool.getEarliestWakeTimeMs([MODEL])).toBeGreaterThan(clock.now());
  });
});

describe('retryDelay parsing', () => {
  it('reads the JSON retryDelay field and clamps it to 60..600 seconds', () => {
    expect(
      classifyProviderError(new Error('429 RESOURCE_EXHAUSTED {"retryDelay": "45s"}')).retryDelaySec,
    ).toBe(60);
    expect(
      classifyProviderError(new Error('429 RESOURCE_EXHAUSTED {"retryDelay": "120s"}')).retryDelaySec,
    ).toBe(120);
    expect(
      classifyProviderError(new Error('429 RESOURCE_EXHAUSTED {"retryDelay": "9999s"}')).retryDelaySec,
    ).toBe(600);
    expect(
      classifyProviderError(new Error('429 RESOURCE_EXHAUSTED {"retryDelay":"7.2s"}')).retryDelaySec,
    ).toBe(60);
  });

  it('reads the prose "retry after N s" form', () => {
    const c = classifyProviderError(new Error('Too Many Requests, please retry after 75 s'));
    expect(c.category).toBe('rate_limit_minute');
    expect(c.retryDelaySec).toBe(75);
  });

  it('defaults to 60 seconds when the provider says nothing', () => {
    const c = classifyProviderError(new Error('429 quota exceeded'));
    expect(c.category).toBe('rate_limit_minute');
    expect(c.retryDelaySec).toBe(60);
  });

  it('applies the parsed delay as the cooldown and reports it in the decision', () => {
    const { pool, clock } = makePool();
    const decision = pool.decide(new Error('429 RESOURCE_EXHAUSTED {"retryDelay": "120s"}'), {
      keyId: 'key_1',
      modelId: MODEL,
    });
    expect(decision.code).toBe('ERR_RATE_LIMIT_MINUTE');
    expect(decision.cooldownMs).toBe(120_000);
    expect(decision.action).toBe('rotate_key');
    const usage = pool.getSnapshot().keys.find((k) => k.id === 'key_1')?.models[MODEL];
    expect(Date.parse(usage?.cooldown_until ?? '')).toBe(clock.now() + 120_000);
  });
});

describe('error classification', () => {
  const cases: Array<[string, unknown, string, string]> = [
    ['401 status', Object.assign(new Error('Unauthorized'), { status: 401 }), 'invalid_key', 'ERR_KEY_INVALID'],
    ['403 status', Object.assign(new Error('Forbidden'), { status: 403 }), 'invalid_key', 'ERR_KEY_INVALID'],
    ['API_KEY_INVALID text', new Error('API_KEY_INVALID: key expired'), 'invalid_key', 'ERR_KEY_INVALID'],
    ['429 minute quota', new Error('429 RESOURCE_EXHAUSTED'), 'rate_limit_minute', 'ERR_RATE_LIMIT_MINUTE'],
    ['429 daily quota', new Error('429 Quota exceeded for quota metric GenerateRequestsPerDay'), 'rate_limit_daily', 'ERR_RATE_LIMIT_DAILY'],
    ['503 overloaded', new Error('503 Service Unavailable due to high demand'), 'rate_limit_minute', 'ERR_RATE_LIMIT_MINUTE'],
    ['404 model', new Error('404 NOT_FOUND: model is not found for API version v1'), 'model_error', 'ERR_MODEL_NOT_FOUND'],
    ['timeout message', new Error('Gemini request timeout after 120s'), 'timeout', 'ERR_REQUEST_TIMEOUT'],
    ['ETIMEDOUT code', Object.assign(new Error('aborted'), { code: 'ETIMEDOUT' }), 'timeout', 'ERR_REQUEST_TIMEOUT'],
    ['ECONNRESET', Object.assign(new Error('fetch failed'), { code: 'ECONNRESET' }), 'network', 'ERR_NETWORK'],
    ['ENETUNREACH', Object.assign(new Error('network is unreachable'), { code: 'ENETUNREACH' }), 'network', 'ERR_NETWORK'],
    ['UND_ERR_SOCKET', Object.assign(new Error('other side closed'), { code: 'UND_ERR_SOCKET' }), 'network', 'ERR_NETWORK'],
    ['500', new Error('500 Internal error'), 'network', 'ERR_NETWORK'],
    ['502 bad gateway', Object.assign(new Error('BAD GATEWAY'), { status: 502 }), 'network', 'ERR_NETWORK'],
    ['socket hang up', new Error('socket hang up'), 'network', 'ERR_NETWORK'],
    ['connection timed out text', new Error('connection timed out'), 'timeout', 'ERR_REQUEST_TIMEOUT'],
    ['504 gateway timeout', Object.assign(new Error('gateway timeout'), { status: 504 }), 'timeout', 'ERR_REQUEST_TIMEOUT'],
    ['AbortError by name', Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }), 'timeout', 'ERR_REQUEST_TIMEOUT'],
    ['ABORT_ERR code', Object.assign(new Error('aborted'), { code: 'ABORT_ERR' }), 'timeout', 'ERR_REQUEST_TIMEOUT'],
    ['bad request payload', new Error('Invalid JSON payload received. Unknown name.'), 'fatal', 'ERR_PROVIDER_FATAL'],
  ];

  for (const [label, err, category, code] of cases) {
    it(`classifies ${label}`, () => {
      const c = classifyProviderError(err);
      expect(c.category).toBe(category);
      expect(c.code).toBe(code);
      expect(typeof c.message).toBe('string');
      expect(c.message.length).toBeGreaterThan(0);
    });
  }

  it('detects TimeoutError by name', () => {
    const err = new Error('signal timed out');
    err.name = 'TimeoutError';
    expect(classifyProviderError(err).code).toBe('ERR_REQUEST_TIMEOUT');
  });

  it('folds the source caller message-based timeout re-detection into the category', () => {
    // The donor module classified these as `network` and the caller then
    // re-tested the message with /timed out|timeout|ETIMEDOUT/i to decide it was
    // really an attempt timeout. Here that lives in the category itself, so a
    // caller can branch on `category` alone.
    for (const message of ['connect ETIMEDOUT 142.250.66.78:443', 'upstream timed out', 'read timeout']) {
      expect(classifyProviderError(new Error(message)).category, message).toBe('timeout');
    }
    // ...while genuine transport failures stay `network` and keep the backoff path.
    for (const message of ['fetch failed', 'socket hang up', 'getaddrinfo ENOTFOUND example.com']) {
      expect(classifyProviderError(new Error(message)).category, message).toBe('network');
    }
  });

  it('keeps an aborted request out of the fatal bucket', () => {
    // An AbortError matched no transport pattern in the donor module and fell
    // through to `fatal`, failing the whole job. It is a timeout here.
    const abort = new Error('This operation was aborted');
    abort.name = 'AbortError';
    const classified = classifyProviderError(abort);
    expect(classified.category).toBe('timeout');
    expect(isNonRetryableError(abort)).toBe(false);
  });

  it('never lets a secret survive in the classified message', () => {
    const key = 'AIzaSyD-abcdef1234567890';
    const c = classifyProviderError(new Error(`request failed for ${key}: Invalid JSON payload`));
    expect(c.category).toBe('fatal');
    expect(c.message).not.toContain(key);
    expect(c.message).not.toMatch(/AIza[0-9A-Za-z_-]{15,}/);
  });

  it('reads a status code embedded in the message when no status property exists', () => {
    expect(classifyProviderError(new Error('HTTP 429: slow down')).httpStatus).toBe(429);
    expect(classifyProviderError(new Error('returned 403 for request')).category).toBe('invalid_key');
  });

  it('classifies non-Error values', () => {
    expect(classifyProviderError('429 too many requests').category).toBe('rate_limit_minute');
    expect(classifyProviderError(undefined).category).toBe('fatal');
  });

  it('isNonRetryableError only flags auth and model errors', () => {
    expect(isNonRetryableError(new Error('API_KEY_INVALID'))).toBe(true);
    expect(isNonRetryableError(new Error('404 NOT_FOUND'))).toBe(true);
    expect(isNonRetryableError(new Error('429 RESOURCE_EXHAUSTED'))).toBe(false);
    expect(isNonRetryableError(new Error('fetch failed'))).toBe(false);
  });

  it('describeApiError returns a structured code plus an English message', () => {
    const d = describeApiError(new Error('429 RESOURCE_EXHAUSTED'));
    expect(d.code).toBe('ERR_RATE_LIMIT_MINUTE');
    expect(BURMESE_REGEX.test(d.message)).toBe(false);
  });
});

describe('Pacific-timezone daily reset', () => {
  it('computes the quota date in US Pacific, not UTC', () => {
    expect(DEFAULT_QUOTA_TIME_ZONE).toBe('America/Los_Angeles');
    expect(getQuotaDateStr(new Date(WINTER_BEFORE_RESET_MS))).toBe('2026-01-14');
    expect(getQuotaDateStr(new Date(WINTER_AFTER_RESET_MS))).toBe('2026-01-15');
    expect(getQuotaDateStr(new Date(SUMMER_BEFORE_RESET_MS))).toBe('2026-07-14');
  });

  it('supports a custom time zone', () => {
    expect(getQuotaDateStr(new Date(WINTER_BEFORE_RESET_MS), 'UTC')).toBe('2026-01-15');
    expect(getQuotaDateStr(new Date(WINTER_BEFORE_RESET_MS), 'Asia/Yangon')).toBe('2026-01-15');
  });

  it('degrades to UTC instead of throwing when the runtime lacks the zone (small-ICU builds)', () => {
    // `Intl.DateTimeFormat` throws a RangeError for an unknown zone, which is
    // also what a small-ICU Node build does for every non-UTC zone.
    const bogus = 'Mars/Olympus_Mons';
    expect(() => getQuotaDateStr(new Date(WINTER_BEFORE_RESET_MS), bogus)).not.toThrow();
    expect(getQuotaDateStr(new Date(WINTER_BEFORE_RESET_MS), bogus)).toBe(
      getQuotaDateStr(new Date(WINTER_BEFORE_RESET_MS), 'UTC'),
    );
    const reset = getNextQuotaResetDate(new Date(WINTER_BEFORE_RESET_MS), bogus);
    expect(reset.getTime()).toBeGreaterThan(WINTER_BEFORE_RESET_MS);
    expect(reset.getTime()).toBe(
      getNextQuotaResetDate(new Date(WINTER_BEFORE_RESET_MS), 'UTC').getTime(),
    );
    // The valid zone still resolves normally afterwards.
    expect(getQuotaDateStr(new Date(WINTER_BEFORE_RESET_MS))).toBe('2026-01-14');
  });

  it('finds the next midnight across the PST (winter) boundary', () => {
    expect(getNextQuotaResetDate(new Date(WINTER_BEFORE_RESET_MS)).toISOString()).toBe(WINTER_RESET_ISO);
  });

  it('finds the next midnight across the PDT (summer/DST) boundary', () => {
    expect(getNextQuotaResetDate(new Date(SUMMER_BEFORE_RESET_MS)).toISOString()).toBe(SUMMER_RESET_ISO);
  });

  it('markKeyExhaustedDaily blocks the key until the next Pacific midnight', () => {
    const { pool } = makePool();
    const untilIso = pool.markKeyExhaustedDaily('key_1', MODEL);
    expect(untilIso).toBe(WINTER_RESET_ISO);
    expect(pool.pickKeyForModel(MODEL)?.id).toBe('key_2');
    const usage = pool.getSnapshot().keys.find((k) => k.id === 'key_1')?.models[MODEL];
    expect(usage?.state).toBe('exhausted');
    expect(usage?.cooldown_until).toBeUndefined();
  });

  it('resets daily counters and clears exhaustion when the quota day rolls over', () => {
    const { pool, clock } = makePool();

    pool.recordKeyModelRequest('key_1', MODEL);
    pool.recordKeyModelRequest('key_1', MODEL);
    pool.markKeyExhaustedDaily('key_1', MODEL);

    expect(pool.getSnapshot().quotaDate).toBe('2026-01-14');
    expect(pool.getSnapshot().keys.find((k) => k.id === 'key_1')?.total_requests_today).toBe(2);
    expect(pool.pickKeyForModel(MODEL)?.id).not.toBe('key_1');

    clock.set(WINTER_AFTER_RESET_MS);

    const snapshot = pool.getSnapshot();
    expect(snapshot.quotaDate).toBe('2026-01-15');
    expect(snapshot.keys.find((k) => k.id === 'key_1')?.total_requests_today).toBe(0);
    expect(snapshot.keys.find((k) => k.id === 'key_1')?.models[MODEL]?.exhausted_until).toBeUndefined();
    expect(pool.pickKeyForModel(MODEL)?.id).toBeDefined();
  });

  it('does not roll over before the Pacific midnight', () => {
    const { pool, clock } = makePool();
    pool.recordKeyModelRequest('key_1', MODEL);
    clock.set(Date.parse('2026-01-15T07:59:59.000Z'));
    expect(pool.getSnapshot().quotaDate).toBe('2026-01-14');
    expect(pool.getSnapshot().keys.find((k) => k.id === 'key_1')?.total_requests_today).toBe(1);
    clock.set(Date.parse('2026-01-15T08:00:00.000Z'));
    expect(pool.getSnapshot().quotaDate).toBe('2026-01-15');
  });

  it('reports nextResetAt in the snapshot', () => {
    const { pool } = makePool();
    expect(pool.getSnapshot().nextResetAt).toBe(WINTER_RESET_ISO);
  });
});

describe('retry decisions (resilientClient policy)', () => {
  it('invalid key -> marks invalid, rotates to the next key', () => {
    const { pool } = makePool();
    const decision = pool.decide(new Error('API_KEY_INVALID'), { keyId: 'key_1', modelId: MODEL });
    expect(decision.action).toBe('rotate_key');
    expect(decision.code).toBe('ERR_KEY_INVALID');
    expect(pool.getKeyById('key_1')).toBeDefined();
    expect(pool.getSnapshot().keys.find((k) => k.id === 'key_1')?.state).toBe('invalid');
    expect(pool.pickKeyForModel(MODEL)?.id).not.toBe('key_1');
  });

  it('all keys invalid -> asks the caller to wait, and describes it in English', () => {
    const { pool } = makePool();
    for (const id of ['key_1', 'key_2', 'key_3']) {
      pool.decide(new Error('API_KEY_INVALID'), { keyId: id, modelId: MODEL });
    }
    expect(pool.areAllKeysInvalid()).toBe(true);
    const last = pool.decide(new Error('API_KEY_INVALID'), { keyId: 'key_3', modelId: MODEL });
    expect(last.action).toBe('wait_for_quota_reset');
    const described = pool.describeAllKeysInvalid();
    expect(described.code).toBe('ERR_ALL_KEYS_INVALID');
    expect(BURMESE_REGEX.test(described.message)).toBe(false);
    expect(described.message).toContain('All configured API keys');
  });

  it('daily exhaustion -> waits for the quota reset when no key is left', () => {
    const { pool, clock } = makePool();
    for (const id of ['key_1', 'key_2']) {
      pool.decide(new Error('429 GenerateRequestsPerDay exceeded'), { keyId: id, modelId: MODEL });
    }
    const decision = pool.decide(new Error('429 GenerateRequestsPerDay exceeded'), {
      keyId: 'key_3',
      modelId: MODEL,
    });
    expect(decision.action).toBe('wait_for_quota_reset');
    expect(decision.code).toBe('ERR_RATE_LIMIT_DAILY');
    expect(decision.wakeAtMs).toBe(Date.parse(WINTER_RESET_ISO));
    expect(decision.retryAfterMs).toBe(Date.parse(WINTER_RESET_ISO) - clock.now());
  });

  it('model error -> blacklists the model for the session', () => {
    const { pool } = makePool();
    const decision = pool.decide(new Error('404 NOT_FOUND'), { keyId: 'key_1', modelId: MODEL });
    expect(decision.action).toBe('blacklist_model');
    expect(pool.isModelBlacklistedForSession(MODEL)).toBe(true);
    expect(pool.pickKeyForModel(MODEL)).toBeNull();
    // Other models keep working with the same keys.
    expect(pool.pickKeyForModel('another-model')?.id).toBe('key_1');
  });

  it('timeout -> short cooldown and rotate', () => {
    const { pool } = makePool();
    const decision = pool.decide(new Error('Gemini request timeout after 120s'), {
      keyId: 'key_1',
      modelId: MODEL,
    });
    expect(decision.action).toBe('rotate_key');
    expect(decision.code).toBe('ERR_REQUEST_TIMEOUT');
    expect(decision.cooldownMs).toBe(20_000);
  });

  it('network -> backoff schedule 5s / 15s / 30s / 60s, clamped', () => {
    const { pool } = makePool();
    expect(NETWORK_BACKOFF_SCHEDULE_MS).toEqual([5_000, 15_000, 30_000, 60_000]);
    const attempt = (n: number) =>
      pool.decide(Object.assign(new Error('fetch failed'), { code: 'ECONNRESET' }), {
        keyId: 'key_1',
        modelId: MODEL,
        networkAttempt: n,
      });
    expect(attempt(0)).toMatchObject({ action: 'backoff_network', retryAfterMs: 5_000 });
    expect(attempt(1)).toMatchObject({ action: 'backoff_network', retryAfterMs: 15_000 });
    expect(attempt(2)).toMatchObject({ action: 'backoff_network', retryAfterMs: 30_000 });
    expect(attempt(3)).toMatchObject({ action: 'backoff_network', retryAfterMs: 60_000 });
    expect(attempt(99)).toMatchObject({ action: 'backoff_network', retryAfterMs: 60_000 });
    expect(getNetworkBackoffMs(-5)).toBe(5_000);
  });

  it('fatal error -> abort without retry', () => {
    const { pool } = makePool();
    const decision = pool.decide(new Error('Invalid JSON payload received.'), {
      keyId: 'key_1',
      modelId: MODEL,
    });
    expect(decision.action).toBe('abort_fatal');
    expect(decision.code).toBe('ERR_PROVIDER_FATAL');
    expect(pool.getSnapshot().keys.find((k) => k.id === 'key_1')?.invalid).toBe(false);
  });

  it('accepts an already-classified error object', () => {
    const { pool } = makePool();
    const classified = pool.classify(new Error('429 RESOURCE_EXHAUSTED'));
    expect(pool.decide(classified, { keyId: 'key_1', modelId: MODEL }).code).toBe(
      'ERR_RATE_LIMIT_MINUTE',
    );
  });

  it('emits no Burmese text in any decision or snapshot', () => {
    const { pool } = makePool();
    const messages: string[] = [];
    for (const err of [
      new Error('API_KEY_INVALID'),
      new Error('429 RESOURCE_EXHAUSTED {"retryDelay": "90s"}'),
      new Error('429 GenerateRequestsPerDay exceeded'),
      new Error('404 NOT_FOUND'),
      new Error('Gemini request timeout after 30s'),
      Object.assign(new Error('fetch failed'), { code: 'ECONNRESET' }),
      new Error('Invalid JSON payload received.'),
    ]) {
      messages.push(pool.decide(err, { keyId: 'key_1', modelId: MODEL }).message);
    }
    messages.push(JSON.stringify(pool.getSnapshot()));
    for (const m of messages) {
      expect(BURMESE_REGEX.test(m)).toBe(false);
    }
  });
});

describe('secret redaction', () => {
  it('masks keys, keeping only the last four characters', () => {
    expect(maskApiKey('AIzaSyD-abcdefghijklmnop1234')).toBe('****1234');
    expect(maskApiKey('abcd')).toBe('****');
    expect(maskApiKey('ab')).toBe('****');
    expect(maskApiKey('')).toBe('****');
  });

  it('redacts known pool keys from arbitrary text', () => {
    const pool = new KeyPool({ keys: ['super-secret-key-value'] });
    const out = pool.redact('call failed with key=super-secret-key-value at 12:00');
    expect(out).not.toContain('super-secret-key-value');
    expect(out).toContain('****alue');
  });

  it('redacts URL-encoded occurrences of a known key', () => {
    const raw = 'key/with+special=chars';
    const pool = new KeyPool({ keys: [raw] });
    const out = pool.redact(`url was https://x.test/?key=${encodeURIComponent(raw)}`);
    expect(out).not.toContain(encodeURIComponent(raw));
  });

  it('redacts provider key shapes even when the key is unknown to the pool', () => {
    const google = 'AIzaSyD-abcdefghijklmnop1234';
    const groq = `gsk_${'A'.repeat(40)}`;
    const openai = `sk-${'B'.repeat(32)}`;
    const out = redactSecrets(`keys ${google} ${groq} ${openai} leaked`);
    expect(out).not.toContain(google);
    expect(out).not.toContain(groq);
    expect(out).not.toContain(openai);
    expect(out).toContain('****[REDACTED]');
  });

  it('redacts the invalid_reason it persists', () => {
    const pool = new KeyPool({ keys: ['known-secret-key-abc'] });
    pool.markKeyInvalid('key_1', 'provider rejected known-secret-key-abc (401)');
    const summary = pool.getSnapshot().keys.find((k) => k.id === 'key_1');
    expect(summary?.invalid_reason).not.toContain('known-secret-key-abc');
    expect(summary?.invalid_reason).toContain('(401)');
  });

  it('supports caller-supplied extra secret patterns', () => {
    const pool = new KeyPool({ keys: ['k'], extraSecretPatterns: [/TOKEN-[A-Z0-9]+/] });
    expect(pool.redact('auth TOKEN-ABC123 failed')).not.toContain('TOKEN-ABC123');
  });

  it('is a no-op for empty input', () => {
    expect(redactSecrets('')).toBe('');
  });
});

describe('injected persistence store (no DATA_DIR, no fs)', () => {
  it('uses an in-memory store by default', async () => {
    const { pool } = makePool();
    await pool.hydrate();
    pool.recordKeyModelRequest('key_1', MODEL);
    await pool.flush();
    expect(pool.getSnapshot().keys.find((k) => k.id === 'key_1')?.total_requests_today).toBe(1);
  });

  it('saves state through a custom store', async () => {
    const saved: KeyUsageState[] = [];
    const store = {
      load: () => null,
      save: (state: KeyUsageState) => {
        saved.push(state);
      },
    };
    const pool = new KeyPool({ keys: KEYS, store, now: () => WINTER_BEFORE_RESET_MS });
    await pool.hydrate();
    pool.recordKeyModelRequest('key_2', MODEL);
    pool.markKeyCooldown('key_1', MODEL, 30_000);
    await pool.flush();

    expect(saved.length).toBeGreaterThan(0);
    const last = saved[saved.length - 1];
    expect(last?.quotaDate).toBe('2026-01-14');
    const fp = hashKeyFingerprint(KEYS[1] ?? '');
    expect(last?.keys[fp]?.models[MODEL]?.requests_today).toBe(1);
  });

  it('restores state on hydrate, keyed by fingerprint', async () => {
    const fp = hashKeyFingerprint(KEYS[0] ?? '');
    const store = createMemoryKeyUsageStore({
      version: 1,
      quotaDate: getQuotaDateStr(new Date(WINTER_BEFORE_RESET_MS)),
      keys: {
        [fp]: {
          invalid: true,
          invalid_reason: 'previously rejected',
          models: { [MODEL]: { requests_today: 7 } },
        },
      },
    });
    const pool = new KeyPool({ keys: KEYS, store, now: () => WINTER_BEFORE_RESET_MS });
    await pool.hydrate();

    const summary = pool.getSnapshot().keys.find((k) => k.id === 'key_1');
    // Counters survive a restart...
    expect(summary?.total_requests_today).toBe(7);
    // ...but a stale `invalid` flag is cleared so replaced keys get re-tested.
    expect(summary?.invalid).toBe(false);
  });

  it('accepts the legacy ptDate field name on load', async () => {
    const legacy = {
      version: 1,
      ptDate: getQuotaDateStr(new Date(WINTER_BEFORE_RESET_MS)),
      keys: {},
    } as unknown as KeyUsageState;
    const pool = new KeyPool({
      keys: KEYS,
      store: createMemoryKeyUsageStore(legacy),
      now: () => WINTER_BEFORE_RESET_MS,
    });
    await pool.hydrate();
    expect(pool.getSnapshot().quotaDate).toBe('2026-01-14');
  });

  it('survives a store that throws', async () => {
    const pool = new KeyPool({
      keys: KEYS,
      now: () => WINTER_BEFORE_RESET_MS,
      store: {
        load: () => {
          throw new Error('disk unavailable');
        },
        save: () => {
          throw new Error('disk unavailable');
        },
      },
    });
    await expect(pool.hydrate()).resolves.toHaveLength(3);
    pool.recordKeyModelRequest('key_1', MODEL);
    await expect(pool.flush()).resolves.toBeUndefined();
    expect(pool.pickKeyForModel(MODEL)).not.toBeNull();
  });

  it('notifies the change listener on mutation', async () => {
    let calls = 0;
    const pool = new KeyPool({
      keys: KEYS,
      now: () => WINTER_BEFORE_RESET_MS,
      onChange: () => {
        calls += 1;
      },
    });
    await pool.hydrate();
    pool.recordKeyModelRequest('key_1', MODEL);
    pool.markKeyCooldown('key_1', MODEL, 10_000);
    expect(calls).toBeGreaterThanOrEqual(2);
  });

  it('a throwing change listener does not break bookkeeping', () => {
    const pool = new KeyPool({
      keys: KEYS,
      now: () => WINTER_BEFORE_RESET_MS,
      onChange: () => {
        throw new Error('listener blew up');
      },
    });
    pool.recordKeyModelRequest('key_1', MODEL);
    expect(pool.pickKeyForModel(MODEL)).not.toBeNull();
  });

  it('keeps two pools in the same process fully independent', () => {
    const now = () => WINTER_BEFORE_RESET_MS;
    const a = new KeyPool({ keys: ['only-a'], now });
    const b = new KeyPool({ keys: ['only-b'], now });
    a.markKeyInvalid('key_1', 'bad');
    expect(a.areAllKeysInvalid()).toBe(true);
    expect(b.areAllKeysInvalid()).toBe(false);
    expect(b.pickKeyForModel(MODEL)?.rawKey).toBe('only-b');
  });
});
