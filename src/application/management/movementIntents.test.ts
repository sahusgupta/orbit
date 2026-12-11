import { describe, expect, it, vi } from 'vitest';
import { normalizeState } from '../../domain/state';
import { advanceRecordingCanonicalBasis, createRecordingCanonicalBasis } from './recordingIntents';
import { advanceMovementCanonicalBasis, buildCorrectPlayerSeatIntent, buildMovePlayerSessionIntent, createMovementCanonicalBasis } from './movementIntents';
import { movementCommands, movementState, movementTransition } from '../../app/persistence/commands/movementTestSupport';
import { validateManagementCommand } from '../../app/persistence/commands/protocol';

vi.hoisted(() => { process.env.NODE_ENV = 'test'; process.env.ORBIT_FIRESTORE_MEMORY = 'true'; process.env.VITE_ENABLE_FIREBASE_SYNC = 'false'; });
describe('immutable bounded movement observations', () => {
  it('preserves raw optional seat and closed lifecycle independently from the painted positive source preference', () => {
    const raw = movementState();
    const { seatNumber: _seat, ...withoutSeat } = raw.playerSessions[0]; raw.playerSessions[0] = withoutSeat;
    raw.playerSessions.unshift({ ...raw.playerSessions[1], id: 'preceding-source', tableId: 'table-one', seatNumber: 1 });
    const painted = normalizeState(raw); const moving = painted.playerSessions.find(row => row.id === 'session-a');
    if (!moving?.seatNumber) throw new Error('Synthetic painted source seat must exist.');
    expect(moving.seatNumber).toBe(2);
    const command = buildMovePlayerSessionIntent(createMovementCanonicalBasis(raw), { playerSessionId: moving.id,
      targetTableId: 'table-two', preferredSourceSeat: moving.seatNumber }, 'recording-fixture', 'raw-move');
    expect(validateManagementCommand(command)).toBe(true);
    expect(Object.hasOwn(command.precondition.session, 'seatNumber')).toBe(false);
    expect(command.preferredSourceSeat).toBe(2);
    expect(Object.hasOwn(command.precondition.session, 'leftAt')).toBe(false);
    expect(JSON.stringify(command)).not.toContain('保留');
    expect(JSON.stringify(command)).not.toContain('SYNTHETIC-ONLY');
    expect(new TextEncoder().encode(JSON.stringify(command)).byteLength).toBeLessThan(1024);
  });

  it('does not require a financial rate for movement or weaken the existing raw financial basis', () => {
    const raw = movementState(); const { defaultHourlyFee: _fee, ...settings } = raw.settings;
    const withoutRate = { ...raw, settings };
    expect(() => createRecordingCanonicalBasis(withoutRate)).toThrow();
    const basis = createMovementCanonicalBasis(withoutRate);
    const command = buildCorrectPlayerSeatIntent(basis, { playerSessionId: 'session-a', seatNumber: 3 }, 'recording-fixture', 'rate-independent');
    expect(validateManagementCommand(command)).toBe(true);
    expect(basis.entities.playerSessions).toBe(raw.playerSessions);
    expect(basis.entities.sessions).toBe(raw.sessions);
    expect(basis.allocation?.settings).toEqual({ defaultTableCap: raw.settings.defaultTableCap });
    expect(basis.allocation?.games).toBe(raw.games);
    expect(Object.keys(basis.allocation?.settings ?? {})).toEqual(['defaultTableCap']);
  });

  it('captures original table/seat/lifecycle values synchronously and never silently rebuilds them after a later room change', () => {
    const raw = movementState(); const basis = createMovementCanonicalBasis(raw);
    const command = buildMovePlayerSessionIntent(basis, { playerSessionId: 'session-a', targetTableId: 'table-two', preferredSourceSeat: 1 },
      'recording-fixture', 'captured-original');
    const original = JSON.stringify(command);
    const changed = { ...raw, playerSessions: raw.playerSessions.map(row => row.id === 'session-a' ? { ...row, tableId: 'table-three', seatNumber: 7 } : row) };
    expect(movementTransition(changed, command)).toEqual({ ok: false, code: 'COMMAND_ENTITY_CONFLICT' });
    expect(JSON.stringify(command)).toBe(original);
    expect(command.precondition.session.tableId).toBe('table-one');
    expect(command.precondition.session.seatNumber).toBe(1);
  });

  it('retains a missing source table as null and rejects ambiguous identities instead of choosing a duplicate row', () => {
    const raw = movementState();
    const orphan = { ...raw, sessions: raw.sessions.filter(row => row.id !== 'table-one') };
    const command = buildMovePlayerSessionIntent(createMovementCanonicalBasis(orphan), { playerSessionId: 'session-a',
      targetTableId: 'table-two', preferredSourceSeat: 1 }, 'recording-fixture', 'orphan-source');
    expect(command.precondition.sourceTable).toBeNull();
    expect(validateManagementCommand(command)).toBe(true);
    expect(() => buildMovePlayerSessionIntent(createMovementCanonicalBasis({ ...raw, playerSessions: [raw.playerSessions[0], ...raw.playerSessions] }),
      { playerSessionId: 'session-a', targetTableId: 'table-two', preferredSourceSeat: 1 }, 'recording-fixture', 'ambiguous')).toThrow();
    expect(() => buildCorrectPlayerSeatIntent(createMovementCanonicalBasis(orphan), { playerSessionId: 'session-a', seatNumber: 2 }, 'recording-fixture', 'orphan-correct')).toThrow();
  });

  it.each(movementCommands())('advances only raw movement entities after an ordered $type effect without introducing timer defaults', command => {
    const raw = movementState(); const result = movementTransition(raw, command);
    if (!result.ok || 'noop' in result) throw new Error('Synthetic movement must produce an effect.');
    const basis = advanceMovementCanonicalBasis(createMovementCanonicalBasis(raw), result.delta);
    const session = basis.entities.playerSessions.find(row => row.id === 'session-a');
    expect(session?.seatNumber).toBe(result.delta.session.seatNumber);
    expect(session?.tableId).toBe(result.delta.session.tableId);
    if (!session) throw new Error('Moved synthetic row must remain.');
    expect(Object.hasOwn(session, 'timeCreditAppliedMinutes')).toBe(false);
    expect(basis.entities.playerSessions[1]).toBe(raw.playerSessions[1]);
    expect(Object.hasOwn(basis.entities, 'playerLedger')).toBe(false);
  });

  it('applies the exact migration recipe to both raw movement and recording bases before the business effect', () => {
    const raw = movementState(); const { seatNumber: _seat, ...withoutSeat } = raw.playerSessions[1];
    raw.playerSessions.push({ ...withoutSeat, id: 'source-unassigned', profileId: 'profile-c', tableId: 'table-one',
      manualEdits: { notes: '2026-11-04T10:00:00Z' } });
    const result = movementTransition(raw, movementCommands(raw)[0]);
    if (!result.ok || 'noop' in result || !result.delta.normalization) throw new Error('Fixture must initialize active seat slots.');
    const movement = advanceMovementCanonicalBasis(createMovementCanonicalBasis(raw), result.delta);
    const financial = advanceRecordingCanonicalBasis(createRecordingCanonicalBasis(raw), result.delta);
    expect(movement.entities.playerSessions[2].seatNumber).toBe(2);
    expect(financial.entities.playerSessions[2].seatNumber).toBe(2);
    expect(movement.entities.playerSessions[2].manualEdits).toBe(raw.playerSessions[2].manualEdits);
    expect(Object.hasOwn(movement.entities.playerSessions[2], 'timeCreditAppliedMinutes')).toBe(false);
    expect(financial.entities.profiles).toBe(raw.profiles);
    expect(Object.hasOwn(raw.playerSessions[2], 'seatNumber')).toBe(false);
    expect(() => advanceMovementCanonicalBasis({ ...createMovementCanonicalBasis(raw), allocation: undefined }, result.delta)).toThrow();
  });
});
