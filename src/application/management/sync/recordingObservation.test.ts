import { describe, expect, it } from 'vitest';
import { normalizeState } from '../../../domain/state';
import { recordingState } from '../../../app/persistence/commands/recordingTestSupport';
import { recordingObservationMatches, type RecordingActionObservation } from './recordingObservation';

const buy = (state = recordingState()): RecordingActionObservation => ({ type: 'session.buyIn', playerSession: { ...state.playerSessions[0] } });
const time = (state = recordingState()): RecordingActionObservation => ({ type: 'session.time.purchase', playerSession: { ...state.playerSessions[0] },
  hourlyFee: state.settings.defaultHourlyFee, timeCollection: true });
const seat = (hourlyFee?: number): RecordingActionObservation => ({ type: 'player.seat', tableId: 'table-one', gameId: 'game-one', timeCollection: true,
  ...(hourlyFee === undefined ? {} : { hourlyFee }) });
const movementState = () => { const state = recordingState(); state.sessions.push({ ...state.sessions[0], id: 'target-table', gameId: 'target-game', label: 'Target', status: 'Forming' }); return state; };
const move = (state = movementState()): Extract<RecordingActionObservation, { type: 'session.move' }> => ({ type: 'session.move',
  playerSession: { ...state.playerSessions[0] }, sourceTable: { ...state.sessions[0] }, targetTable: { ...state.sessions[1] } });
const correction = (state = movementState()): Extract<RecordingActionObservation, { type: 'session.seat.correct' }> => ({ type: 'session.seat.correct',
  playerSession: { ...state.playerSessions[0] }, table: { ...state.sessions[0] } });

describe('small UI observation guard against current canonical values', () => {
  it.each(['tableId', 'gameId', 'profileId', 'seatedAt', 'leftAt'] as const)('rejects changed buy-in lifecycle binding %s', (field) => {
    const before = recordingState(), after = structuredClone(before); after.playerSessions[0][field] = field.endsWith('At') ? '2026-11-04T13:00:00.000Z' : 'different-id';
    expect(recordingObservationMatches(after, buy(before))).toBe(false);
  });
  it('preserves an explicitly observed closed binding and independent buy-ins despite changed totals, timers and unrelated occupancy', () => {
    const before = recordingState(); before.playerSessions[0].leftAt = '2026-11-04T13:00:00.000Z';
    const after = structuredClone(before); after.buyIns.push({ id: 'independent-buy-in', playerName: 'Synthetic profile-a', tableId: 'table-one', gameId: 'game-one', amount: 25, timestamp: '2026-11-04T13:01:00.000Z' });
    after.playerSessions[0].timeRemainingMinutes = 3; after.playerSessions.push({ ...after.playerSessions[0], id: 'unrelated', profileId: 'profile-b', seatNumber: 2 });
    after.settings.defaultHourlyFee = 99; after.sessions[0].seatsFilled = 90;
    expect(recordingObservationMatches(after, buy(before))).toBe(true);
  });
  it('rejects missing or ambiguous canonical sessions without guessing identity', () => {
    const before = recordingState(), after = structuredClone(before); after.playerSessions = [];
    expect(recordingObservationMatches(after, buy(before))).toBe(false);
    after.playerSessions = [before.playerSessions[0], { ...before.playerSessions[0] }];
    expect(recordingObservationMatches(after, buy(before))).toBe(false);
  });
  it.each(['timePurchasedMinutes', 'timeRemainingMinutes', 'timeCreditAppliedMinutes'] as const)('rejects changed persisted %s for a time purchase', (key) => {
    const before = recordingState(), after = structuredClone(before); after.playerSessions[0][key] = 17;
    expect(recordingObservationMatches(after, time(before))).toBe(false);
  });
  it.each(['clock', 'enabled', 'fee', 'mode', 'binding'] as const)('rejects changed time observation %s', (field) => {
    const before = recordingState(), after = structuredClone(before);
    if (field === 'clock') after.playerSessions[0].lastTimeTickAt = '2026-11-04T12:01:00.000Z';
    if (field === 'enabled') after.playerSessions[0].timeFeeEnabled = false;
    if (field === 'fee') after.settings.defaultHourlyFee = 24;
    if (field === 'mode') { after.sessions[0].timeFeeBased = false; after.sessions[0].collectionMode = 'Drop'; }
    if (field === 'binding') after.playerSessions[0].leftAt = '2026-11-04T13:00:00.000Z';
    expect(recordingObservationMatches(after, time(before))).toBe(false);
  });
  it('uses renderer timer meanings while retaining the raw object and optional field absence', () => {
    const raw = recordingState(), row = raw.playerSessions[0];
    delete row.timePurchasedMinutes; delete row.timeRemainingMinutes; delete row.lastTimeTickAt; delete row.timeFeeEnabled; delete row.timeCreditAppliedMinutes;
    const snapshot = structuredClone(raw), painted = normalizeState(raw);
    expect(recordingObservationMatches(raw, time(painted))).toBe(true); expect(raw).toEqual(snapshot);
    expect(Object.hasOwn(row, 'timeCreditAppliedMinutes')).toBe(false);
    const legacy = { ...raw, playerSessions: [{ ...row, timeRakeEnabled: true, timeCreditAppliedMinutes: -3 }] };
    expect(recordingObservationMatches(legacy, time(normalizeState(legacy)))).toBe(true);
  });
  it('does not derive a wall clock or compare unrelated balances/counts for time admission', () => {
    const before = recordingState(), after = structuredClone(before); after.sessions[0].seatsFilled = 7;
    after.playerLedger.push({ id: 'unrelated-ledger', type: 'Buy-In', playerName: 'Synthetic other', timestamp: '2099-01-01T00:00:00.000Z', amount: 100 });
    after.playerSessions.push({ ...after.playerSessions[0], id: 'unrelated', profileId: 'profile-b', seatNumber: 3 });
    expect(recordingObservationMatches(after, time(before))).toBe(true);
  });
  it('allows independent seats and Forming-to-Running promotion without binding lifecycle, occupancy or fee when no initial time is bought', () => {
    const canonical = recordingState(); canonical.sessions[0].status = 'Forming'; const observed = seat();
    canonical.sessions[0].status = 'Running'; canonical.sessions[0].seatsFilled = 7; canonical.settings.defaultHourlyFee = 24;
    canonical.playerSessions.push({ ...canonical.playerSessions[0], id: 'independent-seat', profileId: 'profile-c', seatNumber: 2 });
    expect(recordingObservationMatches(canonical, observed)).toBe(true);
  });
  it.each(['game', 'mode', 'priced-time', 'missing', 'duplicate'] as const)('rejects changed seating context %s', (field) => {
    const canonical = recordingState();
    if (field === 'game') canonical.sessions[0].gameId = 'different-game';
    if (field === 'mode') { canonical.sessions[0].collectionMode = 'Drop'; canonical.sessions[0].timeFeeBased = false; }
    if (field === 'priced-time') canonical.settings.defaultHourlyFee = 24;
    if (field === 'missing') canonical.sessions = [];
    if (field === 'duplicate') canonical.sessions.push({ ...canonical.sessions[0] });
    expect(recordingObservationMatches(canonical, seat(field === 'priced-time' ? 12 : undefined))).toBe(false);
  });
});

describe('movement observations retain the painted source and target before admission', () => {
  it.each(['tableId', 'gameId', 'profileId', 'seatedAt', 'leftAt', 'seatNumber'] as const)('rejects changed source %s for both movement controls', (field) => {
    const before = movementState(), after = structuredClone(before);
    if (field === 'seatNumber') after.playerSessions[0].seatNumber = 2;
    else after.playerSessions[0][field] = field.endsWith('At') ? '2026-11-04T13:00:00.000Z' : 'different-id';
    expect(recordingObservationMatches(after, move(before))).toBe(false); expect(recordingObservationMatches(after, correction(before))).toBe(false);
  });

  it.each(['game', 'capacity', 'closed', 'missing', 'duplicate'] as const)('rejects a changed or ambiguous target %s', (kind) => {
    const before = movementState(), after = structuredClone(before);
    if (kind === 'game') after.sessions[1].gameId = 'different-game';
    if (kind === 'capacity') after.sessions[1].maxSeats = 10;
    if (kind === 'closed') after.sessions[1].status = 'Closed';
    if (kind === 'missing') after.sessions.pop();
    if (kind === 'duplicate') after.sessions.push({ ...after.sessions[1] });
    expect(recordingObservationMatches(after, move(before))).toBe(false);
  });

  it('allows current target occupancy and selectable status promotion without binding money, prices or timers', () => {
    const before = movementState(), after = structuredClone(before);
    after.sessions[1].status = 'Running'; after.sessions[1].seatsFilled = 6; after.settings.defaultHourlyFee = 99;
    after.playerSessions[0].timePurchasedMinutes = 80; after.playerSessions[0].timeRemainingMinutes = 2;
    after.playerSessions.push({ ...after.playerSessions[0], id: 'independent-target-player', profileId: 'different-profile', tableId: 'target-table', seatNumber: 3 });
    expect(recordingObservationMatches(after, move(before))).toBe(true);
    expect(recordingObservationMatches(after, correction(before))).toBe(true);
  });

  it('retains an explicitly observed absent source table, but rejects its appearance before submission', () => {
    const before = movementState(), observed = move(before); observed.sourceTable = null;
    const after = structuredClone(before); after.sessions.shift();
    expect(recordingObservationMatches(after, observed)).toBe(true);
    after.sessions.unshift(before.sessions[0]); expect(recordingObservationMatches(after, observed)).toBe(false);
  });

  it('requires the same source table identity and eligibility class for a correction', () => {
    const before = movementState(), after = structuredClone(before);
    after.sessions[0].gameId = 'different-game'; expect(recordingObservationMatches(after, correction(before))).toBe(false);
    after.sessions[0] = { ...before.sessions[0], status: 'Closed' }; expect(recordingObservationMatches(after, correction(before))).toBe(false);
    after.sessions[0] = { ...before.sessions[0], maxSeats: 10 }; expect(recordingObservationMatches(after, correction(before))).toBe(false);
  });

  it('allows explicitly observed closed lifecycles and terminal tables without changing stored values', () => {
    const state = movementState(); state.playerSessions[0].leftAt = '2026-11-04T13:00:00.000Z';
    state.sessions[0].status = 'Closed'; state.sessions[1].status = 'Closed'; const snapshot = structuredClone(state);
    expect(recordingObservationMatches(state, move(state))).toBe(true); expect(recordingObservationMatches(state, correction(state))).toBe(true);
    expect(state).toEqual(snapshot);
    state.sessions[1].status = 'Failed to Start'; expect(recordingObservationMatches(state, move(snapshot))).toBe(false);
  });

  it('does not accept an unrecognized status even when both observations carry it', () => {
    const state = movementState(); Reflect.set(state.sessions[1], 'status', 'Unrecognized');
    expect(recordingObservationMatches(state, move(state))).toBe(false);
  });
});
