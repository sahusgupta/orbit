import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const require = createRequire(__filename);
const { commandCapabilities, profileCheckInEnabled, recordingCommandEnabled, knownManagementCommandTypes, parseSupportedCommandTypes } = require('./managementProtocol');
const accountKey = 'typed-command-club';

describe('per-command admission capabilities', () => {
  it('defaults both types off, preserves arrival enabled semantics, and never grants profile permission from the global flag alone', () => {
    const defaults = commandCapabilities(accountKey, {});
    expect(defaults.enabled).toBe(false);
    expect(defaults.types).toEqual({ 'waitlist.arrive': { enabled: false, onlineOnly: false }, 'profile.checkIn': { enabled: false, onlineOnly: true } });
    const arrival = commandCapabilities(accountKey, { ORBIT_MANAGEMENT_COMMANDS_ACCOUNTS: accountKey });
    expect(arrival.enabled).toBe(true);
    expect(arrival.types).toEqual({ 'waitlist.arrive': { enabled: true, onlineOnly: false }, 'profile.checkIn': { enabled: false, onlineOnly: true } });
  });

  it('requires both normalized tenant allowlists and keeps the profile type online-only', () => {
    const profileOnly = { ORBIT_MANAGEMENT_PROFILE_CHECK_IN_ACCOUNTS: accountKey };
    expect(profileCheckInEnabled(accountKey, profileOnly)).toBe(false);
    const both = { ...profileOnly, ORBIT_MANAGEMENT_COMMANDS_ACCOUNTS: `other-club, ${accountKey} ` };
    expect(profileCheckInEnabled(accountKey, both)).toBe(true);
    expect(commandCapabilities(accountKey, both).types['profile.checkIn']).toEqual({ enabled: true, onlineOnly: true });
    expect(commandCapabilities('foreign-club', both).types['profile.checkIn'].enabled).toBe(false);
  });

  it('rejects nonnormalized entries and absent authenticated tenant instead of widening an allowlist', () => {
    const environment = { ORBIT_MANAGEMENT_COMMANDS_ACCOUNTS: accountKey, ORBIT_MANAGEMENT_PROFILE_CHECK_IN_ACCOUNTS: 'TYPED-COMMAND-CLUB' };
    expect(profileCheckInEnabled(accountKey, environment)).toBe(false);
    expect(commandCapabilities(undefined, environment).enabled).toBe(false);
    expect(commandCapabilities(undefined, environment).types['profile.checkIn'].enabled).toBe(false);
  });
  it.each([
    ['player.seat', 'ORBIT_MANAGEMENT_PLAYER_SEAT_ACCOUNTS'],
    ['session.time.purchase', 'ORBIT_MANAGEMENT_TIME_PURCHASE_ACCOUNTS'],
    ['session.buyIn', 'ORBIT_MANAGEMENT_BUY_IN_ACCOUNTS'],
    ['session.move', 'ORBIT_MANAGEMENT_SESSION_MOVE_ACCOUNTS'],
    ['session.seat.correct', 'ORBIT_MANAGEMENT_SEAT_CORRECTION_ACCOUNTS']
  ])('keeps %s off until both global and the separately normalized tenant flag are enabled', (type, flag) => {
    expect(recordingCommandEnabled(accountKey, type, {})).toBe(false);
    expect(recordingCommandEnabled(accountKey, type, { [flag]: accountKey })).toBe(false);
    expect(recordingCommandEnabled(accountKey, type, { ORBIT_MANAGEMENT_COMMANDS_ACCOUNTS: accountKey })).toBe(false);
    const enabled = { ORBIT_MANAGEMENT_COMMANDS_ACCOUNTS: accountKey, [flag]: `foreign, ${accountKey} ` };
    expect(recordingCommandEnabled(accountKey, type, enabled)).toBe(true);
    expect(recordingCommandEnabled('foreign', type, enabled)).toBe(false);
    expect(recordingCommandEnabled(accountKey, type, { ...enabled, [flag]: accountKey.toUpperCase() })).toBe(false);
    expect(commandCapabilities(accountKey, enabled, [type]).types).toEqual({ [type]: { enabled: true, onlineOnly: true } });
  });
  it('negotiates exactly the requested recognized descriptors even when all flags are off, preserving the old default shape', () => {
    expect(Object.keys(commandCapabilities(accountKey, {}).types)).toEqual(['waitlist.arrive', 'profile.checkIn']);
    const negotiated = commandCapabilities(accountKey, {}, knownManagementCommandTypes);
    expect(Object.keys(negotiated.types)).toEqual(knownManagementCommandTypes);
    for (const type of knownManagementCommandTypes) expect(negotiated.types[type]).toEqual({ enabled: false, onlineOnly: type !== 'waitlist.arrive' });
    expect(parseSupportedCommandTypes(undefined, ['waitlist.arrive'])).toEqual(['waitlist.arrive']);
    expect(parseSupportedCommandTypes('session.buyIn,session.buyIn,player.seat', [])).toEqual(['session.buyIn', 'player.seat']);
    for (const input of ['', 'unknown.type', ['player.seat'], 'player.seat,,session.buyIn', 'x'.repeat(129)]) {
      expect(() => parseSupportedCommandTypes(input, [])).toThrow(expect.objectContaining({ status: 400, code: 'MANAGEMENT_COMMAND_TYPES_INVALID' }));
    }
    expect(recordingCommandEnabled(accountKey, '__proto__', { ORBIT_MANAGEMENT_COMMANDS_ACCOUNTS: accountKey })).toBe(false);
  });
  it('fits the canonical seven-type list within the unchanged128-byte UTF-8 envelope', () => {
    const csv = knownManagementCommandTypes.join(',');
    expect(Buffer.byteLength(csv, 'utf8')).toBe(113); expect(Buffer.byteLength(csv, 'utf8')).toBeLessThanOrEqual(128);
    expect(parseSupportedCommandTypes(csv, [])).toEqual(knownManagementCommandTypes);
    expect(() => parseSupportedCommandTypes('♠'.repeat(43), [])).toThrow(expect.objectContaining({ code: 'MANAGEMENT_COMMAND_TYPES_INVALID' }));
  });
});
