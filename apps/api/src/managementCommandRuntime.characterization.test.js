import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const require = createRequire(__filename);
const arrival = require('./managementCommandsService');
const profile = require('./profileCheckInCommandService');
const state = require('./db/state');
const connection = require('./db/connection');
const accountKey = 'runtime-characterization';
const oldTime = '2026-11-04T16:00:00.000Z';
const nowTime = '2026-11-04T17:00:00.000Z';
const interestObservation = { id: 'interest', gameId: 'game', status: 'Interested', timestamp: oldTime };
const fixtures = [
  { name: 'arrival', parse: arrival.parseCommand, execute: arrival.executeManagementCommand, cancel: arrival.cancelManagementCommand,
    command: (operationId) => ({ protocol: 'management-commands-v1', accountKey, operationId, type: 'waitlist.arrive', interestId: 'interest',
      precondition: { gameId: 'game', profileId: 'profile', status: 'Interested', timestamp: oldTime } }) },
  { name: 'profile', parse: profile.parseProfileCheckIn, execute: profile.executeProfileCheckIn, cancel: profile.cancelProfileCheckIn,
    command: (operationId) => ({ protocol: 'management-commands-v1', accountKey, operationId, type: 'profile.checkIn', profileId: 'profile',
      precondition: { activeSessionId: null, activeInterest: interestObservation } }) }
];
beforeEach(async () => {
  await connection.resetDatabaseForTests();
  vi.stubEnv('ORBIT_MANAGEMENT_COMMANDS_ACCOUNTS', accountKey);
  vi.stubEnv('ORBIT_MANAGEMENT_PROFILE_CHECK_IN_ACCOUNTS', accountKey);
  await state.saveState({ games: [{ id: 'game' }], sessions: [], playerSessions: [],
    profiles: [{ id: 'profile', name: 'Synthetic Player', preferredGameIds: ['game'] }],
    interests: [{ ...interestObservation, profileId: 'profile', playerName: 'Synthetic Player', interestedAt: oldTime, notes: 'Retained note' }],
    playerLedger: [{ id: 'retained', type: 'Buy-In', amount: 75, note: 'x'.repeat(2_000_001) }],
    settings: { pilotAccess: { licenseId: accountKey } } }, { expectedRevision: 0, mutationId: 'seed' });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe.each(fixtures)('$name command authority characterization before runtime sharing', (fixture) => {
  const execute = (command) => fixture.execute(command, accountKey, { nowMs: () => Date.parse(nowTime) });

  it('keeps the exact original bounded business receipt/fingerprint after lost acknowledgement, flag disablement and publication status change', async () => {
    const command = fixture.command('lost-reply');
    const first = await execute(command);
    expect(first).toMatchObject({ ok: true, status: 'committed', revision: 2, duplicate: false });
    const receipt = await state.loadGlobalMutationReceipt(arrival.commandScope(accountKey, command.operationId));
    const { publication: _publication, duplicate: _duplicate, ...business } = first;
    expect(receipt.result).toEqual(business);
    expect(receipt.fingerprintRef).toBe(state.opaqueReference(JSON.stringify(fixture.parse(command, accountKey))));
    expect(receipt.commandProtocol).toBe('management-commands-v1');
    vi.stubEnv('ORBIT_MANAGEMENT_COMMANDS_ACCOUNTS', '');
    vi.stubEnv('ORBIT_MANAGEMENT_PROFILE_CHECK_IN_ACCOUNTS', '');
    const database = await connection.getDatabase();
    await database.updateDocument(state.publicationPath(accountKey, first.revision), { status: 'failed', error: 'Synthetic publication delay' });
    const replay = await execute(command);
    expect(replay).toMatchObject({ ...business, duplicate: true, publication: { status: 'failed' } });
    expect((await state.loadState(accountKey)).revision).toBe(2);
    expect(Buffer.byteLength(JSON.stringify(receipt.result))).toBeLessThan(8_192);
  });

  it('lets cancellation win the shared receipt atomically before an in-flight save reaches authority', async () => {
    const command = fixture.command('cancel-in-flight');
    const realSave = state.saveState;
    vi.spyOn(state, 'saveState').mockImplementationOnce(async (incoming, options) => {
      expect(await fixture.cancel(command, accountKey, command.operationId)).toMatchObject({ status: 'cancelled', duplicate: false, revision: 1 });
      return realSave(incoming, options);
    });
    expect(await execute(command)).toMatchObject({ status: 'cancelled', duplicate: true, revision: 1, code: 'COMMAND_CANCELLED' });
    const record = await state.loadState(accountKey);
    expect(record.revision).toBe(1);
    expect(record.state.interests[0].status).toBe('Interested');
    expect(record.state.playerLedger).toHaveLength(1);
    const receipt = await state.loadGlobalMutationReceipt(arrival.commandScope(accountKey, command.operationId));
    expect(receipt.result.status).toBe('cancelled');
  });

  it('retries unrelated CAS without losing the other writer or changing domain effect identity', async () => {
    const command = fixture.command('unrelated-cas');
    const realSave = state.saveState;
    vi.spyOn(state, 'saveState').mockImplementationOnce(async (incoming, options) => {
      const current = await state.loadState(accountKey);
      await realSave({ ...current.state, unrelated: fixture.name }, { expectedRevision: current.revision, mutationId: 'other-writer' });
      return realSave(incoming, options);
    });
    const result = await execute(command);
    expect(result).toMatchObject({ status: 'committed', revision: 3, duplicate: false });
    const record = await state.loadState(accountKey);
    expect(record.state.unrelated).toBe(fixture.name);
    expect(record.state.interests[0]).toMatchObject({ status: 'Arrived', timestamp: nowTime });
    expect(await execute(command)).toEqual({ ...result, duplicate: true });
  });

  it('performs its final privacy-floor read after asynchronous publication lookup before returning a historical delta', async () => {
    const command = fixture.command('privacy-race');
    const committed = await execute(command);
    const database = await connection.getDatabase();
    const realStatus = state.getPublicationStatus;
    vi.spyOn(state, 'getPublicationStatus').mockImplementationOnce(async (...args) => {
      const publication = await realStatus(...args);
      await database.updateDocument(state.accountPath(accountKey), { minimumPublishableRevision: committed.revision + 1 });
      return publication;
    });
    await expect(arrival.lookupCommandReceipt(accountKey, command.operationId)).rejects.toMatchObject({ status: 409,
      code: 'COMMAND_CHECKPOINT_REQUIRED', checkpointRequired: true, operationStatus: 'committed', operationId: command.operationId,
      revision: committed.revision });
  });
});
