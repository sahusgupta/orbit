import { describe, expect, it } from 'vitest';
import { managementCommandProtocol, managementCommandTypes } from '../../../domain/managementCommands';
import { recognizedCommandTypes, commandTypeEnabled } from './commandCapabilities';
import { createBrowserCommandTransport } from './browserCommandTransport';

const response = (types: Record<string, unknown>) => ({ ok: true, commands: { enabled: true, protocol: managementCommandProtocol,
  maximumCommandBytes: 16_384, types } });
describe('recognized type negotiation without inventing support', () => {
  it('recognizes disabled types for canonical feed recovery but grants no new execution permission', () => {
    const value = response(Object.fromEntries(managementCommandTypes.map((type) => [type, { enabled: false, onlineOnly: type !== 'waitlist.arrive' }])));
    expect(recognizedCommandTypes(value)).toEqual(managementCommandTypes);
    for (const type of managementCommandTypes) expect(commandTypeEnabled(value, type)).toBe(false);
    expect(recognizedCommandTypes(response({ 'waitlist.arrive': { enabled: true, onlineOnly: false }, 'profile.checkIn': { enabled: true, onlineOnly: true } })))
      .toEqual(['waitlist.arrive', 'profile.checkIn']);
  });
  it('distinguishes confirmed legacy absence from unknown or malformed capability data', () => {
    expect(recognizedCommandTypes({ ok: true, commands: null })).toEqual([]);
    expect(recognizedCommandTypes({ ok: true, commands: { enabled: false, protocol: managementCommandProtocol, maximumCommandBytes: 16_384 } })).toEqual(['waitlist.arrive']);
    for (const value of [undefined, { ok: false }, response({ 'session.unknown': { enabled: true, onlineOnly: true } }),
      response({ 'session.buyIn': { enabled: true, onlineOnly: false } }), response({ 'player.seat': { enabled: true, onlineOnly: true, extra: true } })]) {
      expect(recognizedCommandTypes(value)).toBeNull(); expect(commandTypeEnabled(value, 'session.buyIn')).toBe(false);
    }
  });
  it('requests five capabilities but feeds only the last confirmed recognized subset, including disabled kinds', async () => {
    const requests: string[] = []; let supported: readonly (typeof managementCommandTypes)[number][] = ['waitlist.arrive', 'profile.checkIn'];
    const browser = createBrowserCommandTransport({ baseUrl: 'http://127.0.0.1:9', getAccess: () => ({ authorized: true, authorizationCode: 'SYNTHETIC',
      licenseId: 'recording-fixture', activatedAt: '', expiresAt: '' }), getSupportedTypes: () => supported,
    fetch: async (input) => { requests.push(String(input)); return new Response('{"ok":true}', { headers: { 'content-type': 'application/json' } }); } });
    await browser.capabilities(managementCommandTypes); await browser.transport.changes(1, 50);
    expect(new URL(requests[0]).searchParams.get('supportedTypes')).toBe(managementCommandTypes.join(','));
    expect(new URL(requests[1]).searchParams.get('supportedTypes')).toBe('waitlist.arrive,profile.checkIn');
    supported = managementCommandTypes; await browser.transport.changes(2, 50);
    expect(new URL(requests[2]).searchParams.get('supportedTypes')).toBe(managementCommandTypes.join(','));
  });
});
