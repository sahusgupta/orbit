import { afterEach, describe, expect, it, vi } from 'vitest';
import alerts from './operationalAlerts.js';

const { buildOperationalAlert, configuredDestination, sendOperationalAlert } = alerts;

function deferredResponse() {
  /** @type {((value: { ok: boolean, status: number }) => void) | undefined} */
  let release;
  /** @type {Promise<{ ok: boolean, status: number }>} */
  const promise = new Promise(resolve => { release = resolve; });
  return { promise,
    /** @param {{ ok: boolean, status: number }} response */
    resolve(response) {
      if (!release) throw new Error('Deferred response was not initialized.');
      release(response);
    }
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('operational alerts', () => {
  it('redacts details and does not require an external destination in development', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const result = await sendOperationalAlert('api-error', 'critical', {
      email: 'person@example.com',
      requestId: 'request-1'
    }, { destination: null });
    expect(result).toMatchObject({ delivered: false, reason: 'not-configured' });
    expect(result.alert.details).not.toMatchObject({ email: 'person@example.com' });
    expect(JSON.stringify(result.alert)).not.toContain('person@example.com');
  });

  it('requires an allowlisted credential-free HTTPS destination', () => {
    vi.stubEnv('ORBIT_ALERT_WEBHOOK_URL', 'https://alerts.example.test/orbit');
    vi.stubEnv('ORBIT_ALERT_WEBHOOK_ALLOWED_HOSTS', 'alerts.example.test');
    expect(configuredDestination()).toBe('https://alerts.example.test/orbit');

    vi.stubEnv('ORBIT_ALERT_WEBHOOK_URL', 'http://alerts.example.test/orbit');
    expect(configuredDestination).toThrow('must be HTTPS');
  });

  it('delivers only the structured redacted event to the configured adapter', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: true, status: 202 });
    const result = await sendOperationalAlert('authentication-abuse', 'warning', {
      identityRef: 'hashed-identity',
      credential: 'must-not-leak'
    }, {
      destination: 'https://alerts.example.test/orbit',
      fetchImpl
    });
    expect(result.delivered).toBe(true);
    const sent = JSON.parse(fetchImpl.mock.calls[0][1].body);
    expect(sent).toMatchObject({
      schemaVersion: 1,
      service: 'orbit-api',
      event: 'authentication-abuse',
      severity: 'warning',
      details: { identityRef: 'hashed-identity', credential: '[redacted]' }
    });
    expect(JSON.stringify(sent)).not.toContain('must-not-leak');
  });

  it('keeps one deferred delivery pending and returns its original redacted result', async () => {
    const response = deferredResponse();
    const fetchImpl = vi.fn((/** @type {string} */ _destination, /** @type {{ signal: AbortSignal }} */ _options) => response.promise);
    const pending = sendOperationalAlert('api-error', 'critical', { credential: 'synthetic-private-value' }, {
      destination: 'https://alerts.example.test/orbit', fetchImpl
    });
    let settled = false;
    void pending.then(() => { settled = true; });
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0][1].signal.aborted).toBe(false);
    response.resolve({ ok: true, status: 202 });
    await expect(pending).resolves.toMatchObject({ delivered: true, alert: {
      event: 'api-error', severity: 'critical', details: { credential: '[redacted]' }
    } });
  });

  it.each([
    ['', 'not-configured'],
    ['http://alerts.example.test/orbit', 'invalid-configuration'],
    ['https://user:synthetic-password@alerts.example.test/orbit', 'invalid-configuration'],
    ['https://unapproved.example.test/orbit', 'invalid-configuration']
  ])('never attempts delivery for absent or invalid configuration: %s', async (destination, reason) => {
    vi.stubEnv('ORBIT_ALERT_WEBHOOK_URL', destination);
    vi.stubEnv('ORBIT_ALERT_WEBHOOK_ALLOWED_HOSTS', 'alerts.example.test');
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const fetchImpl = vi.fn();
    const waitUntil = vi.fn();
    await expect(sendOperationalAlert('api-error', 'critical', {}, { fetchImpl, waitUntil }))
      .resolves.toMatchObject({ delivered: false, reason });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(waitUntil).not.toHaveBeenCalled();
  });

  it('retains a failed HTTP result without exposing transport diagnostics', async () => {
    const errorOutput = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const fetchImpl = vi.fn().mockRejectedValue(new Error('synthetic-transport-private-value'));
    await expect(sendOperationalAlert('api-error', 'critical', {}, {
      destination: 'https://alerts.example.test/orbit', fetchImpl
    })).resolves.toMatchObject({ delivered: false, reason: 'delivery-failed' });
    expect(errorOutput).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(errorOutput.mock.calls)).not.toContain('synthetic-transport-private-value');
  });

  it('aborts a delivery at the existing three-second deadline', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const fetchImpl = vi.fn((_destination, /** @type {{ signal: AbortSignal }} */ options) => {
      return new Promise((_resolve, reject) => options.signal.addEventListener('abort', () => reject(new Error('synthetic-abort'))));
    });
    const waitUntil = vi.fn();
    const pending = sendOperationalAlert('api-error', 'critical', {}, {
      destination: 'https://alerts.example.test/orbit', fetchImpl, waitUntil
    });
    expect(waitUntil).toHaveBeenCalledTimes(1);
    const signal = fetchImpl.mock.calls[0]?.[1].signal;
    if (!signal) throw new Error('Expected the delivery abort signal.');
    await vi.advanceTimersByTimeAsync(2999);
    expect(signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await expect(pending).resolves.toMatchObject({ delivered: false, reason: 'delivery-failed' });
    await expect(waitUntil.mock.calls[0][0]).resolves.toEqual(await pending);
    expect(signal.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps hosted fire-and-forget delivery in the actual Vercel request continuation', async () => {
    vi.stubEnv('VERCEL', '1');
    vi.stubEnv('ORBIT_LOG_HASH_SECRET', 'monitoring-test-hash-secret-at-least-32-characters');
    vi.stubEnv('ORBIT_ALERT_WEBHOOK_URL', 'https://alerts.example.test/orbit');
    vi.stubEnv('ORBIT_ALERT_WEBHOOK_ALLOWED_HOSTS', 'alerts.example.test');
    const context = Symbol.for('@vercel/request-context');
    const previous = globalThis[context];
    const waitUntil = vi.fn();
    globalThis[context] = { get: () => ({ waitUntil }) };
    const response = deferredResponse();
    const fetchImpl = vi.fn(() => response.promise);
    try {
      const pending = sendOperationalAlert('api-error', 'critical', {}, { fetchImpl });
      expect(waitUntil).toHaveBeenCalledTimes(1);
      const heldDelivery = waitUntil.mock.calls[0][0];
      expect(heldDelivery).toBeInstanceOf(Promise);
      response.resolve({ ok: true, status: 202 });
      await expect(pending).resolves.toMatchObject({ delivered: true });
      await expect(heldDelivery).resolves.toEqual(await pending);
    } finally {
      if (previous === undefined) delete globalThis[context];
      else globalThis[context] = previous;
      response.resolve({ ok: true, status: 202 });
    }
  });

  it('keeps the delivery result and redacts a failed continuation registration', async () => {
    const errorOutput = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const waitUntil = vi.fn(() => { throw new Error('synthetic-continuation-private-value'); });
    await expect(sendOperationalAlert('api-error', 'critical', {}, {
      destination: 'https://alerts.example.test/orbit', fetchImpl: vi.fn().mockResolvedValue({ ok: true }), waitUntil
    })).resolves.toMatchObject({ delivered: true });
    expect(waitUntil).toHaveBeenCalledTimes(1);
    expect(errorOutput).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(errorOutput.mock.calls)).not.toContain('synthetic-continuation-private-value');
  });

  it('does not follow a webhook redirect outside the reviewed destination', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: true });
    await sendOperationalAlert('api-error', 'critical', {}, {
      destination: 'https://alerts.example.test/orbit', fetchImpl
    });
    expect(fetchImpl.mock.calls[0][1]).toHaveProperty('redirect', 'error');
  });

  it('finishes a held failed redirect response without another delivery attempt', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const fetchImpl = vi.fn().mockResolvedValue({ ok: false, status: 302 });
    const waitUntil = vi.fn();
    const result = await sendOperationalAlert('api-error', 'critical', {}, {
      destination: 'https://alerts.example.test/orbit', fetchImpl, waitUntil
    });
    expect(result).toMatchObject({ delivered: false, reason: 'delivery-failed' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(waitUntil).toHaveBeenCalledTimes(1);
    await expect(waitUntil.mock.calls[0][0]).resolves.toEqual(result);
  });
});
