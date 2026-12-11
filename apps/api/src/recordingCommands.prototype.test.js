import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// Pin before CommonJS service imports, independently of NODE_ENV admission tests.
vi.hoisted(() => { process.env.ORBIT_FIRESTORE_MEMORY = 'true'; });
const require = createRequire(__filename);
const seat = require('./playerSeatCommandService');
const time = require('./sessionTimePurchaseCommandService');
const buy = require('./sessionBuyInCommandService');
const runtime = require('./managementCommandRuntime');
const store = require('./db/state');
const connection = require('./db/connection');
const changes = require('./db/managementChanges');
const protocol = require('./db/managementProtocol');
const { playerDeletionMarkerPath } = require('./playerDeletionGuard');
const { withBoundedStateAllocation } = require('./db/stateResourceBudget');
const accountKey = 'recording-prototype-club';
const old = '2026-11-04T15:00:00.000Z', now = '2026-11-04T15:00:45.000Z', later = '2026-11-04T15:00:46.000Z';
const options = { enableUnregisteredPrototype: true, nowMs: () => Date.parse(now) };
const binding = (session) => Object.fromEntries(['profileId', 'tableId', 'gameId', 'seatedAt', 'leftAt'].filter((key) => Object.hasOwn(session, key)).map((key) => [key, session[key]]));
const timer = (session) => Object.fromEntries(['timePurchasedMinutes', 'timeRemainingMinutes', 'lastTimeTickAt', 'timeFeeEnabled', 'timeCreditAppliedMinutes'].filter((key) => Object.hasOwn(session, key)).map((key) => [key, session[key]]));
const profile = (id) => ({ id, name: `Synthetic ${id}`, preferredGameIds: ['game', 'game'], gamePlayCounts: { game: 3 }, mostPlayedGameId: 'game', notes: '' });
const source = () => ({ games: [{ id: 'game', name: 'Game' }], profiles: [profile('profile-seat'), profile('profile-existing'), profile('profile-other')],
  interests: [{ id: 'interest', profileId: 'profile-seat', playerName: 'Old display name', gameId: 'game', status: 'Arrived',
    timestamp: old, interestedAt: old, arrivedAt: old, notes: 'Retained notes', manualEdits: { notes: old } }],
  sessions: [{ id: 'table', gameId: 'game', label: 'Table', status: 'Forming', seatsFilled: 1, maxSeats: 8, collectionMode: 'Time', timeFeeBased: true, startedAt: '', tags: [] }],
  playerSessions: [{ id: 'existing', profileId: 'profile-existing', playerName: 'Canonical Existing', gameId: 'game', tableId: 'table', seatNumber: 1, seatedAt: old,
    timePurchasedMinutes: 30, timeRemainingMinutes: 30, lastTimeTickAt: old, timeFeeEnabled: true, manualEdits: { notes: old } }],
  buyIns: [], playerLedger: [], timeFeeLogs: [], tableEvents: [], selfCheckIn: { retain: true }, membershipQrTokens: { retain: true },
  settings: { pilotAccess: { licenseId: accountKey }, defaultHourlyFee: 12, defaultCollectionMode: 'Time', defaultEstimatedDropPerSeatHour: 0,
    collectionProfiles: [{ gameId: 'game', collectionMode: 'Time', hourlyFee: 99, estimatedDropPerSeatHour: 0 }] } });
const base = (type, operationId) => ({ protocol: 'management-commands-v1', accountKey, operationId, type });
const seatCommand = (operationId = 'seat') => ({ ...base('player.seat', operationId), source: 'profile-seat-picker', tableId: 'table', profileId: 'profile-seat', requestedSeatNumber: 2,
  initialTimeMinutes: 30.5, initialBuyIn: 75.25, precondition: { tableGameId: 'game', hadActiveInterest: true,
    interest: { id: 'interest', profileId: 'profile-seat', gameId: 'game', status: 'Arrived', timestamp: old }, initialTimePrice: { timeCollection: true, hourlyFee: 12 } } });
const timeCommand = (operationId = 'time', session = source().playerSessions[0]) => ({ ...base('session.time.purchase', operationId), playerSessionId: session.id, minutes: 0.5,
  precondition: { session: binding(session), timer: timer(session), price: { hourlyFee: 12, timeCollection: true } } });
const buyCommand = (operationId = 'buy', session = source().playerSessions[0]) => ({ ...base('session.buyIn', operationId), playerSessionId: session.id, amount: 0.005, note: ' explicit override ', precondition: { session: binding(session) } });
/** @param {unknown} [input] */
const executeSeat = (input = seatCommand(), extra = {}) => seat.executePlayerSeat(input, accountKey, { ...options, ...extra });
/** @param {unknown} [input] */
const executeTime = (input = timeCommand(), extra = {}) => time.executeSessionTimePurchase(input, accountKey, { ...options, ...extra });
/** @param {unknown} [input] */
const executeBuy = (input = buyCommand(), extra = {}) => buy.executeSessionBuyIn(input, accountKey, { ...options, ...extra });
async function replace(state) { const current = await store.loadState(accountKey); return store.saveState(state, { expectedRevision: current.revision, mutationId: `setup-${current.revision}` }); }
beforeEach(async () => { vi.stubEnv('ORBIT_FIRESTORE_MEMORY', 'true'); expect(connection.getDatabaseStatus().mode).toBe('memory-test'); await connection.resetDatabaseForTests(); await store.saveState(source(), { expectedRevision: 0, mutationId: 'seed' }); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe('strict unregistered recording prototypes', () => {
  it('retains the two-type capability shape and has no production admission or client authority override', async () => {
    const caps = protocol.commandCapabilities(accountKey);
    expect(Object.keys(caps.types).sort()).toEqual(['profile.checkIn', 'waitlist.arrive']);
    for (const { service, command, cancel } of [{ service: seat.executePlayerSeat, command: seatCommand(), cancel: seat.cancelPlayerSeat }, { service: time.executeSessionTimePurchase, command: timeCommand(), cancel: time.cancelSessionTimePurchase }, { service: buy.executeSessionBuyIn, command: buyCommand(), cancel: buy.cancelSessionBuyIn }]) {
      await expect(service(command, accountKey)).rejects.toMatchObject({ code: 'MANAGEMENT_COMMAND_TYPE_DISABLED' });
      await expect(service({ ...command, enableUnregisteredPrototype: true }, accountKey, options)).rejects.toMatchObject({ code: 'MANAGEMENT_COMMAND_INVALID' });
      vi.stubEnv('NODE_ENV', 'production');
      const sentinel = vi.spyOn(store, 'loadGlobalMutationReceipt').mockImplementation(() => { throw Error('production receipt lookup must never run'); });
      await expect(service(command, accountKey, options)).rejects.toMatchObject({ code: 'MANAGEMENT_COMMAND_TYPE_DISABLED' });
      await expect(cancel(command, accountKey, command.operationId)).rejects.toMatchObject({ code: 'MANAGEMENT_COMMAND_TYPE_DISABLED' });
      expect(sentinel).not.toHaveBeenCalled(); sentinel.mockRestore();
      vi.stubEnv('NODE_ENV', 'test');
    }
  });
  it('seats from the profile picker with original clocks, ID/ledger order, Forming promotion and bounded typed effects', async () => {
    const calls = []; let next = 0, clock = 0;
    const original = source(); original.playerLedger = [{ id: 'history', type: 'Buy-In', playerName: 'History', timestamp: old, note: '♠'.repeat(700_000) }];
    original.interests[0].notes = '♠'.repeat(10_000); original.interests[0].manualEdits.notes = 'x'.repeat(20_000);
    await replace(original);
    const result = await executeSeat(seatCommand(), { createId: () => { calls.push('id'); return `seat-generated-${++next}`; }, nowIso: () => { calls.push('iso'); return clock++ === 0 ? now : later; } });
    expect(calls).toEqual(['iso', 'iso', 'id', 'id', 'id', 'id', 'id']);
    expect(result).toMatchObject({ status: 'committed', delta: { type: 'player.seat', playerSession: { id: 'seat-generated-1', seatNumber: 2, seatedAt: later, timePurchasedMinutes: 30.5 },
      buyIn: { id: 'seat-generated-2', amount: 75.25 }, ledger: [{ id: 'seat-generated-3', type: 'Buy-In' }, { id: 'seat-generated-4', type: 'Check-In', note: 'Seated: seat 2' }],
      timeFee: { id: 'seat-generated-5', amount: 6.1 }, table: { status: 'Running', seatsFilled: 2, startedAt: later },
      profile: { gamePlayCount: 4, preferredGames: { ensureGameId: 'game', deduplicate: true } }, interest: { mode: 'updated', record: { id: 'interest', gameId: 'game', status: 'Seated', timestamp: later, seatedAt: later } } } });
    expect(result.delta.interest.record).not.toHaveProperty('notes'); expect(result.delta.interest.record).not.toHaveProperty('manualEdits');
    const canonical = (await store.loadState(accountKey)).state;
    expect(canonical.playerLedger.slice(2)).toEqual(original.playerLedger); expect(canonical.interests[0]).toEqual({ ...original.interests[0], status: 'Seated', timestamp: later, seatedAt: later });
    expect(canonical.profiles[0].preferredGameIds).toEqual(['game']); expect(canonical.tableEvents).toEqual([]);
    expect(canonical.selfCheckIn).toEqual(original.selfCheckIn); expect(canonical.membershipQrTokens).toEqual(original.membershipQrTokens);
    expect(Buffer.byteLength(JSON.stringify(result.delta))).toBeLessThan(8192);
  });
  it('prepares a missing interest before session IDs, and preserves the orphan Seated preparation behavior', async () => {
    const original = source(); original.interests = []; await replace(original);
    const command = seatCommand('new-interest'); command.precondition.hadActiveInterest = false; command.precondition.interest = null;
    let next = 0;
    const result = await executeSeat(command, { createId: () => `prepared-${++next}` });
    expect(result.delta).toMatchObject({ playerSession: { id: 'prepared-2' }, interest: { mode: 'created', record: { id: 'prepared-1', status: 'Seated', arrivedAt: now, seatedAt: now, notes: 'Checked in from table seat picker' } } });
    const orphan = source(); orphan.interests[0] = { ...orphan.interests[0], status: 'Seated', notes: '' }; await replace(orphan);
    const orphanCommand = seatCommand('orphan'); orphanCommand.precondition.hadActiveInterest = false; orphanCommand.precondition.interest.status = 'Seated';
    const orphanResult = await executeSeat(orphanCommand);
    expect(orphanResult.delta.interest.record).toMatchObject({ id: 'interest', timestamp: now, notes: 'Checked in from table seat picker' });
    expect(orphanResult.delta.interest.record).not.toHaveProperty('seatedAt');
  });
  it('allows independent requested seats/profile bindings across Forming promotion, but rejects occupied slots and duplicate active profiles', async () => {
    expect(await executeSeat()).toMatchObject({ status: 'committed' });
    const second = seatCommand('other-seat'); second.profileId = 'profile-other'; second.requestedSeatNumber = 3;
    second.precondition.hadActiveInterest = false; second.precondition.interest = null;
    expect(await executeSeat(second)).toMatchObject({ status: 'committed', delta: { playerSession: { seatNumber: 3 }, table: { seatsFilled: 3 } } });
    const occupied = seatCommand('same-slot'); occupied.profileId = 'profile-new';
    let current = (await store.loadState(accountKey)).state; current.profiles.push(profile('profile-new')); await replace(current);
    occupied.precondition.hadActiveInterest = false; occupied.precondition.interest = null;
    expect(await executeSeat(occupied)).toMatchObject({ status: 'conflict', code: 'COMMAND_ENTITY_CONFLICT' });
    const sameProfile = seatCommand('same-profile'); sameProfile.requestedSeatNumber = 4;
    expect(await executeSeat(sameProfile)).toMatchObject({ status: 'conflict', code: 'COMMAND_ENTITY_CONFLICT' });
    current = (await store.loadState(accountKey)).state; expect(current.playerSessions).toHaveLength(3);
  });
  it('allocates the first free slot, preserves Paused eligibility and omits configuration/huge profile maps from the delta', async () => {
    const original = source(); original.sessions[0].status = 'Paused'; original.profiles[0].gamePlayCounts.retained = 100;
    original.profiles[0].notes = 'x'.repeat(20_000); await replace(original);
    const command = seatCommand(); delete command.requestedSeatNumber;
    const result = await executeSeat(command);
    expect(result.delta.playerSession.seatNumber).toBe(2); expect(result.delta.table).not.toHaveProperty('status');
    expect(result.delta.profile.mostPlayedGameId).toBe('retained'); expect(result.delta.profile).not.toHaveProperty('gamePlayCounts');
  });
  it('rejects another active session for the selected profile across tables and detects related-interest ambiguity without rewriting records', async () => {
    const original = source(); original.playerSessions.push({ ...original.playerSessions[0], id: 'already-seated', profileId: 'profile-seat', tableId: 'other-table' }); await replace(original);
    expect(await executeSeat()).toMatchObject({ status: 'conflict', code: 'COMMAND_ENTITY_CONFLICT' });
    expect((await store.loadState(accountKey)).state).toEqual(original);
    const ambiguous = source(); ambiguous.interests.push({ ...ambiguous.interests[0], playerName: 'Distinct duplicate row', notes: 'Retain both' }); await replace(ambiguous);
    expect(await executeSeat(seatCommand('duplicate-interest'))).toMatchObject({ status: 'conflict', code: 'COMMAND_ENTITY_CONFLICT' });
    expect((await store.loadState(accountKey)).state.interests).toEqual(ambiguous.interests);
  });
  it('fails the explicit1000-seat allocation budget and malformed occupied slots with checkpoint recovery before any writes', async () => {
    for (const mode of ['allocation', 'missing-slot', 'duplicate-slot']) {
      const original = source();
      if (mode === 'allocation') original.sessions[0].maxSeats = 1001;
      if (mode === 'missing-slot') delete original.playerSessions[0].seatNumber;
      if (mode === 'duplicate-slot') original.playerSessions.push({ ...original.playerSessions[0], id: 'other-session', profileId: 'profile-other' });
      await replace(original); const before = await store.loadState(accountKey);
      await expect(executeSeat(seatCommand(mode))).rejects.toMatchObject({ status: 409, code: 'COMMAND_CHECKPOINT_REQUIRED', checkpointRequired: true });
      expect(await store.loadState(accountKey)).toEqual(before);
      await expect(runtime.lookupCommandReceipt(accountKey, mode)).rejects.toMatchObject({ status: 404 });
    }
  });
  it('does not silently reprice initial seat time or admit a closed table', async () => {
    const original = source(); original.settings.defaultHourlyFee = 13; await replace(original);
    expect(await executeSeat()).toMatchObject({ status: 'conflict', code: 'COMMAND_ENTITY_CONFLICT' });
    original.settings.defaultHourlyFee = 12; original.sessions[0].status = 'Closed'; await replace(original);
    expect(await executeSeat(seatCommand('closed-table'))).toMatchObject({ status: 'conflict', code: 'COMMAND_ENTITY_CONFLICT' });
    expect((await store.loadState(accountKey)).state.playerSessions).toEqual(original.playerSessions);
  });
  it('calculates elapsed time exactly from persisted observations with global fee, original clock/ID order and no ledger effect', async () => {
    const calls = []; let next = 0;
    const result = await executeTime(timeCommand(), { nowMs: () => { calls.push('milliseconds'); return Date.parse(now); }, nowIso: () => { calls.push('iso'); return later; }, createId: () => { calls.push('id'); return `time-${++next}`; } });
    expect(calls).toEqual(['milliseconds', 'iso', 'id', 'id']);
    expect(result.delta).toMatchObject({ type: 'session.time.purchase', session: { timePurchasedMinutes: 30.5, timeRemainingMinutes: 29.75, lastTimeTickAt: later, timeFeeEnabled: true },
      timeFee: { id: 'time-1', amount: 0.1, minutes: 0.5, timestamp: later }, tableEvent: { id: 'time-2', type: 'Merged', reason: 'time added', playerCount: 1, note: '0.5 minutes added for Canonical Existing', timestamp: later } });
    expect((await store.loadState(accountKey)).state.playerLedger).toEqual([]);
  });
  it('allows wall-clock-only passage and independent sessions, but conflicts on altered persisted timer/rate/mode without repricing', async () => {
    const original = source(); original.playerSessions.push({ ...original.playerSessions[0], id: 'other-session', profileId: 'profile-other', seatNumber: 3 }); await replace(original);
    const otherCommand = timeCommand('independent', original.playerSessions[1]);
    expect(await executeTime()).toMatchObject({ status: 'committed' });
    expect(await executeTime(otherCommand, { nowMs: () => Date.parse(now) + 60_000 })).toMatchObject({ status: 'committed' });
    expect(await executeTime(timeCommand('same-timer'))).toMatchObject({ status: 'conflict' });
    for (const mode of ['rate', 'mode', 'credit', 'pause']) {
      const state = source();
      if (mode === 'rate') state.settings.defaultHourlyFee = 13;
      if (mode === 'mode') state.sessions[0] = { ...state.sessions[0], timeFeeBased: false, collectionMode: 'Drop' };
      if (mode === 'credit') state.playerSessions[0].timeCreditAppliedMinutes = 0;
      if (mode === 'pause') state.playerSessions[0].timeFeeEnabled = false;
      await replace(state); expect(await executeTime(timeCommand(mode))).toMatchObject({ status: 'conflict', code: 'COMMAND_ENTITY_CONFLICT' });
      expect((await store.loadState(accountKey)).state.timeFeeLogs).toEqual([]);
    }
  });
  it('preserves Closed/Drop active time purchase and paused timer semantics without a new policy', async () => {
    const original = source(); original.sessions[0] = { ...original.sessions[0], status: 'Closed', collectionMode: 'Drop', timeFeeBased: false };
    original.playerSessions[0].timeFeeEnabled = false; await replace(original);
    const command = timeCommand('closed-drop', original.playerSessions[0]); command.precondition.price.timeCollection = false;
    expect(await executeTime(command)).toMatchObject({ status: 'committed', delta: { session: { timeRemainingMinutes: 30.5, timeFeeEnabled: true } } });
  });
  it('appends independent fractional buy-ins using canonical names and exact ID/ISO order without totals or timer conflicts', async () => {
    const calls = []; let next = 0, clock = 0;
    const result = await executeBuy(buyCommand(), { createId: () => { calls.push('id'); return `buy-${++next}`; }, nowIso: () => { calls.push('iso'); return clock++ === 0 ? now : later; } });
    expect(calls).toEqual(['id', 'iso', 'id', 'iso']);
    expect(result.delta).toEqual({ type: 'session.buyIn', buyIn: { id: 'buy-1', profileId: 'profile-existing', playerName: 'Canonical Existing', tableId: 'table', gameId: 'game', amount: 0.005, timestamp: now, note: ' explicit override ' },
      ledger: { id: 'buy-2', type: 'Buy-In', profileId: 'profile-existing', playerName: 'Canonical Existing', tableId: 'table', gameId: 'game', amount: 0.005, timestamp: later, note: ' explicit override ' } });
    expect(await executeBuy(buyCommand('independent'))).toMatchObject({ status: 'committed' });
    const state = (await store.loadState(accountKey)).state; expect(state.buyIns).toHaveLength(2); expect(state.playerLedger).toHaveLength(2);
    expect(state.playerSessions).toEqual(source().playerSessions); expect(state.timeFeeLogs).toEqual([]);
  });
  it('does not compare an unrelated timer change or accumulated totals when appending a buy-in', async () => {
    const original = source(); original.playerSessions[0].timeRemainingMinutes = 1; original.playerSessions[0].timeFeeEnabled = false;
    original.buyIns = [{ id: 'prior-buy', profileId: 'profile-existing', playerName: 'Canonical Existing', tableId: 'table', gameId: 'game', amount: 10, timestamp: old, note: 'prior' }]; await replace(original);
    expect(await executeBuy(buyCommand())).toMatchObject({ status: 'committed' });
    const canonical = (await store.loadState(accountKey)).state; expect(canonical.buyIns).toHaveLength(2); expect(canonical.playerSessions).toEqual(original.playerSessions);
  });
  it('conflicts on a late close/move, while retaining explicitly observed closed-session buy-in behavior', async () => {
    for (const field of ['leftAt', 'tableId', 'gameId', 'profileId', 'seatedAt']) {
      const original = source(); original.playerSessions[0][field] = field.endsWith('At') ? now : `other-${field}`; await replace(original);
      expect(await executeBuy(buyCommand(`altered-${field}`))).toMatchObject({ status: 'conflict' });
    }
    const closed = source(); closed.playerSessions[0].leftAt = now; await replace(closed);
    expect(await executeBuy(buyCommand('observed-closed', closed.playerSessions[0]))).toMatchObject({ status: 'committed' });
    expect(await executeTime(timeCommand('observed-closed-time', closed.playerSessions[0]))).toMatchObject({ status: 'conflict' });
  });
  it('rejects new notes above2048 UTF-8 bytes and validates presence, finite numbers, dates and field allowlists without truncation', async () => {
    const command = buyCommand(); command.note = '♠'.repeat(683);
    await expect(executeBuy(command)).rejects.toMatchObject({ status: 413, code: 'MANAGEMENT_NOTE_LIMIT' });
    command.note = '♠'.repeat(682); expect(await executeBuy(command)).toMatchObject({ status: 'committed' });
    const badInputs = [
      { execute: executeBuy, input: { ...buyCommand('forged'), actor: { role: 'Owner' } } }, { execute: executeBuy, input: { ...buyCommand('nan'), amount: NaN } },
      { execute: executeTime, input: { ...timeCommand('null-timer'), precondition: { ...timeCommand().precondition, timer: { timeRemainingMinutes: null } } } },
      { execute: executeTime, input: { ...timeCommand('extra-timer'), precondition: { ...timeCommand().precondition, timer: { ...timer(source().playerSessions[0]), displayRemaining: 29 } } } },
      { execute: executeBuy, input: { ...buyCommand('date'), precondition: { session: { ...buyCommand().precondition.session, seatedAt: 'not-a-date' } } } },
      { execute: executeSeat, input: { ...seatCommand('null-price'), precondition: { ...seatCommand().precondition, initialTimePrice: null } } }
    ];
    for (const { execute, input } of badInputs) await expect(execute(input)).rejects.toMatchObject({ code: 'MANAGEMENT_COMMAND_INVALID' });
  });
  it('exposes only checkpoint markers to old feed readers, while local negotiated prototype readers get bounded exact events', async () => {
    const first = await executeBuy();
    const legacy = await changes.listManagementChanges(accountKey, 1); expect(legacy.events[0]).toMatchObject({ revision: 2, kind: 'checkpoint-required' }); expect(legacy.events[0]).not.toHaveProperty('delta');
    const page = await changes.listManagementChanges(accountKey, 1, 50, Date.now(), undefined, ['session.buyIn']);
    expect(page.events[0]).toMatchObject({ revision: 2, kind: 'session.buyIn', delta: first.delta });
    expect(Buffer.byteLength(JSON.stringify(page.events[0]))).toBeLessThanOrEqual(8192);
    const database = await connection.getDatabase(); await database.updateDocument(changes.changePath(accountKey, 2), { expiresAt: new Date(0) });
    await expect(changes.listManagementChanges(accountKey, 1, 50, Date.now(), undefined, ['session.buyIn'])).rejects.toMatchObject({ code: 'COMMAND_CHECKPOINT_REQUIRED' });
  });
  it('rejects complete oversized events without a write or a terminal receipt, retaining the original new input', async () => {
    const original = source(); original.playerSessions[0].playerName = 'x'.repeat(3000); await replace(original);
    const command = buyCommand('event-limit'); command.note = 'n'.repeat(2048);
    const before = await store.loadState(accountKey);
    await expect(executeBuy(command)).rejects.toMatchObject({ status: 413, code: 'MANAGEMENT_EVENT_LIMIT' });
    expect(await store.loadState(accountKey)).toEqual(before);
    await expect(runtime.lookupCommandReceipt(accountKey, command.operationId)).rejects.toMatchObject({ code: 'COMMAND_RECEIPT_NOT_FOUND' });
    expect(command.note).toHaveLength(2048);
  });
  it('enforces the final expanded authoritative source budget rather than acknowledging an unrecoverable financial write', async () => {
    const original = { ...source(), retainedPadding: '' };
    original.retainedPadding = 'x'.repeat(33_554_432 - Buffer.byteLength(JSON.stringify(original)) - 32);
    await replace(original); const revision = (await store.loadState(accountKey)).revision;
    await expect(executeBuy(buyCommand('source-limit'))).rejects.toMatchObject({ status: 413, code: 'MANAGEMENT_STORAGE_LIMIT' });
    const after = await store.loadState(accountKey); expect(after.revision).toBe(revision); expect(after.state.buyIns).toEqual([]);
    await expect(runtime.lookupCommandReceipt(accountKey, 'source-limit')).rejects.toMatchObject({ status: 404 });
  });
});

describe.each([
  ['seat', seatCommand, executeSeat, seat.cancelPlayerSeat], ['time', timeCommand, executeTime, time.cancelSessionTimePurchase], ['buy', buyCommand, executeBuy, buy.cancelSessionBuyIn]
])('%s receipt/cancellation/authority/resource boundaries', (_name, make, execute, cancel) => {
  it('replays lost ACK across recreated execution, disabled admission and publication delay; same ID with changed content/type fails', async () => {
    const original = source(); original.playerLedger.push({ id: 'retained-history', type: 'Buy-In', timestamp: old, playerName: 'Historical', note: '♠'.repeat(700_000) });
    original.playerSessions[0].manualEdits.notes = 'x'.repeat(20_000); await replace(original);
    const command = make(); const first = await execute(command);
    const database = await connection.getDatabase(); await database.updateDocument(store.publicationPath(accountKey, first.revision), { status: 'failed' });
    expect(await execute(command, { enableUnregisteredPrototype: false, createId: () => { throw Error('must not allocate'); } })).toMatchObject({ status: 'committed', revision: first.revision, delta: first.delta, duplicate: true, publication: { status: 'failed' } });
    expect(await runtime.lookupCommandReceipt(accountKey, command.operationId)).toMatchObject({ delta: first.delta });
    const different = _name === 'seat' ? { ...command, requestedSeatNumber: 7 } : _name === 'time' ? { ...command, minutes: 1 } : { ...command, amount: 1 };
    await expect(execute(different)).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    const crossType = buyCommand(command.operationId);
    if (_name === 'buy') await expect(executeSeat(seatCommand(command.operationId))).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    else await expect(executeBuy(crossType)).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    const after = (await store.loadState(accountKey)).state;
    expect(after.playerLedger.at(-1)).toEqual(original.playerLedger[0]); expect(after.playerSessions[0].manualEdits).toEqual(original.playerSessions[0].manualEdits);
    expect(Buffer.byteLength(JSON.stringify(first))).toBeLessThan(8192);
  });
  it('cancels atomically before a late in-flight commit; committed cancellation returns its immutable original result', async () => {
    const command = make(); const save = store.saveState;
    vi.spyOn(store, 'saveState').mockImplementationOnce(async (state, settings) => { expect(await cancel(command, accountKey, command.operationId)).toMatchObject({ status: 'cancelled' }); return save(state, settings); });
    expect(await execute(command)).toMatchObject({ status: 'cancelled', duplicate: true });
    expect((await store.loadState(accountKey)).revision).toBe(1);
    const committedCommand = make('committed-before-cancel'), committed = await execute(committedCommand);
    expect(await cancel(committedCommand, accountKey, committedCommand.operationId)).toMatchObject({ status: 'committed', delta: committed.delta });
    await expect(cancel(committedCommand, accountKey, 'wrong-path')).rejects.toMatchObject({ code: 'MANAGEMENT_OPERATION_INVALID' });
  });
  it('rejects wrong-tenant/corrupt-state binding, privacy tombstones and ambiguous canonical IDs without effects', async () => {
    const command = make(); await expect(execute({ ...command, accountKey: 'other-tenant' })).rejects.toMatchObject({ status: 403 });
    const database = await connection.getDatabase();
    const profileId = _name === 'seat' ? 'profile-seat' : 'profile-existing'; await database.setDocument(playerDeletionMarkerPath(profileId), { status: 'blocked' });
    expect(await execute(command)).toMatchObject({ status: 'conflict', code: 'COMMAND_PRIVACY_BLOCKED' });
    expect((await store.loadState(accountKey)).revision).toBe(1);
    await database.deleteDocument(playerDeletionMarkerPath(profileId));
    const ambiguous = source();
    if (_name === 'seat') ambiguous.profiles.push({ ...ambiguous.profiles[0], notes: 'Distinct record must survive' });
    else ambiguous.playerSessions.push({ ...ambiguous.playerSessions[0], playerName: 'Distinct record must survive' });
    await replace(ambiguous);
    expect(await execute(make('ambiguous'))).toMatchObject({ status: 'conflict', code: 'COMMAND_ENTITY_CONFLICT' });
    expect((await store.loadState(accountKey)).state).toEqual(ambiguous);
    const save = store.saveState;
    vi.spyOn(store, 'saveState').mockImplementationOnce((state, settings) => save(state, { ...settings, transactionPrecondition: (context) => settings.transactionPrecondition({ ...context,
      currentState: { ...context.currentState, settings: { ...context.currentState.settings, pilotAccess: { licenseId: 'wrong-tenant' } } } }) }));
    await expect(execute(make('corrupt-tenant'))).rejects.toMatchObject({ status: 403, code: 'MANAGEMENT_COMMAND_TENANT' });
  });
  it('redacts receipts beneath a later privacy floor and does not replay private deltas', async () => {
    const command = make(), first = await execute(command); const database = await connection.getDatabase();
    await database.updateDocument(store.accountPath(accountKey), { minimumPublishableRevision: first.revision + 1 });
    await expect(execute(command)).rejects.toMatchObject({ code: 'COMMAND_CHECKPOINT_REQUIRED', operationStatus: 'committed', checkpointRequired: true });
    await expect(runtime.lookupCommandReceipt(accountKey, command.operationId)).rejects.toMatchObject({ code: 'COMMAND_CHECKPOINT_REQUIRED' });
  });
  it('retains an entity conflict as the original result after later repairs and does not commit delayed financial effects', async () => {
    const stale = make('retained-conflict');
    const original = source();
    if (_name === 'seat') original.sessions[0].gameId = 'other-game'; else original.playerSessions[0].tableId = 'moved';
    await replace(original);
    const first = await execute(stale); expect(first).toMatchObject({ status: 'conflict', code: 'COMMAND_ENTITY_CONFLICT' });
    await replace(source());
    expect(await execute(stale)).toEqual({ ...first, duplicate: true });
    expect((await store.loadState(accountKey)).state.buyIns).toEqual([]);
    expect((await store.loadState(accountKey)).state.playerLedger).toEqual([]);
  });
  it('retries unrelated CAS but preserves original entity conflicts and reports allocation/storage failures without a business receipt', async () => {
    const save = store.saveState;
    vi.spyOn(store, 'saveState').mockImplementationOnce(async (state, settings) => { const current = await store.loadState(accountKey); await save({ ...current.state, unrelated: 'retained' }, { expectedRevision: current.revision, mutationId: 'concurrent' }); return save(state, settings); });
    expect(await execute(make())).toMatchObject({ status: 'committed', revision: 3 });
    expect((await store.loadState(accountKey)).state.unrelated).toBe('retained');
    await replace(source());
    for (const code of ['STATE_SOURCE_LIMIT', 'STATE_COMPRESSED_LIMIT']) {
      vi.spyOn(store, 'saveState').mockRejectedValueOnce(Object.assign(new Error('synthetic budget'), { code }));
      await expect(execute(make(code))).rejects.toMatchObject({ status: 413, code: 'MANAGEMENT_STORAGE_LIMIT' });
      await expect(runtime.lookupCommandReceipt(accountKey, code)).rejects.toMatchObject({ status: 404 });
    }
    await withBoundedStateAllocation(async () => { await expect(execute(make('busy'))).rejects.toMatchObject({ status: 429, code: 'MANAGEMENT_COMMAND_BUSY' }); });
    vi.spyOn(store, 'saveState').mockRejectedValueOnce(new Error('synthetic datastore unavailable'));
    await expect(execute(make('datastore'))).rejects.toThrow('synthetic datastore unavailable');
    await expect(runtime.lookupCommandReceipt(accountKey, 'datastore')).rejects.toMatchObject({ status: 404 });
  });
});
