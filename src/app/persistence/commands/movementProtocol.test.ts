import { describe, expect, it, vi } from 'vitest';
import { managementCommandProtocol, managementCommandTypes, type ManagementCommandAcknowledgement } from '../../../domain/managementCommands';
import { decodeChangesPage, decodeCommandAcknowledgement, decodeManagementCommandDelta, projectionMatchesCommand, validateManagementCommand } from './protocol';
import { movementCommands, movementState, movementTransition } from './movementTestSupport';
import { buildMovePlayerSessionIntent, createMovementCanonicalBasis } from '../../../application/management/movementIntents';

vi.hoisted(() => { process.env.NODE_ENV = 'test'; process.env.ORBIT_FIRESTORE_MEMORY = 'true'; process.env.VITE_ENABLE_FIREBASE_SYNC = 'false'; });

describe('bounded movement wire schema and original authoritative producer binding', () => {
  it.each(movementCommands())('accepts the actual $type producer without collapsing its separate clocks or cached event count', command => {
    const result = movementTransition(movementState(), command);
    expect(result.ok).toBe(true);
    if (!result.ok || 'noop' in result) throw new Error('Synthetic movement must have a canonical effect.');
    expect(validateManagementCommand(command)).toBe(true);
    expect(decodeManagementCommandDelta(result.delta)).toEqual(result.delta);
    const receipt: ManagementCommandAcknowledgement = { ok: true, protocol: managementCommandProtocol, accountKey: command.accountKey,
      operationId: command.operationId, status: 'committed', revision: 2, duplicate: false, delta: result.delta };
    expect(decodeCommandAcknowledgement(receipt, command)).toEqual(receipt);
    expect(decodeCommandAcknowledgement({ ...receipt, accountKey: 'foreign' }, command)).toBeNull();
    expect(decodeCommandAcknowledgement({ ...receipt, operationId: 'other-operation' }, command)).toBeNull();
    expect(decodeCommandAcknowledgement({ ...receipt, delta: { ...result.delta, session: { ...result.delta.session, id: 'other-session' } } }, command)).toBeNull();
    expect(projectionMatchesCommand(command, { operationId: command.operationId, type: command.type, playerSessionId: command.playerSessionId })).toBe(true);
    if (result.delta.type === 'session.move') {
      expect(result.delta.tableEvent.playerCount).toBe(100);
      expect(result.delta.tables.find(table => table.id === 'table-two')?.seatsFilled).toBe(1);
      expect(result.delta.session.manualEdits.tableId).not.toBe(result.delta.session.manualEdits.seatNumber);
      expect(result.delta.tableEvent.timestamp).not.toBe(result.delta.session.manualEdits.seatNumber);
    }
  });

  it('requires a positive safe-integer source hint while independently preserving raw optional seat observations', () => {
    const original = movementCommands()[0];
    if (original.type !== 'session.move') throw new Error('Fixture must begin with move.');
    for (const seatNumber of [undefined, -2, 0, 1.5, 1]) {
      const { seatNumber: _previous, ...binding } = original.precondition.session;
      const command = { ...original, preferredSourceSeat: Number.MAX_SAFE_INTEGER,
        precondition: { ...original.precondition, session: { ...binding, ...(seatNumber === undefined ? {} : { seatNumber }) } } };
      expect(validateManagementCommand(command)).toBe(true);
    }
    for (const preferredSourceSeat of [undefined, 0, -1, 1.5, '1', [1], Number.MAX_SAFE_INTEGER + 1, Infinity, NaN]) {
      expect(validateManagementCommand({ ...original, preferredSourceSeat })).toBe(false);
    }
    expect(validateManagementCommand({ ...original, precondition: { ...original.precondition, session: { ...original.precondition.session, seatNumber: null } } })).toBe(false);
    expect(validateManagementCommand({ ...original, precondition: { ...original.precondition, session: { ...original.precondition.session, seatNumber: Infinity } } })).toBe(false);
  });

  it('rejects unexpected state, nested metadata and coercible status fields while accepting finite legacy table capacities', () => {
    for (const command of movementCommands()) {
      expect(validateManagementCommand({ ...command, state: movementState() })).toBe(false);
      expect(validateManagementCommand({ ...command, precondition: { ...command.precondition, authorizationCode: 'SYNTHETIC' } })).toBe(false);
    }
    const command = movementCommands()[0];
    if (command.type !== 'session.move') throw new Error('Fixture must begin with move.');
    for (const status of [['Running'], {}, 'unsupported', 1]) expect(validateManagementCommand({ ...command,
      precondition: { ...command.precondition, targetTable: { ...command.precondition.targetTable, status } } })).toBe(false);
    for (const maxSeats of [-2, 0, 7.5]) expect(validateManagementCommand({ ...command,
      precondition: { ...command.precondition, targetTable: { ...command.precondition.targetTable, maxSeats } } })).toBe(true);
  });

  it('requires the exact derived capacity class alongside every raw table maximum without coercing or inventing a capacity', () => {
    const invalid: unknown[] = [undefined, null, '8', [8], 0, 7, 7.5, Infinity, NaN];
    for (const command of movementCommands()) {
      for (const allocationCapacity of invalid) {
        if (command.type === 'session.move') {
          expect(validateManagementCommand({ ...command, precondition: { ...command.precondition,
            targetTable: { ...command.precondition.targetTable, allocationCapacity } } })).toBe(false);
          expect(validateManagementCommand({ ...command, precondition: { ...command.precondition,
            sourceTable: { ...command.precondition.sourceTable, allocationCapacity } } })).toBe(false);
        } else expect(validateManagementCommand({ ...command, precondition: { ...command.precondition,
          table: { ...command.precondition.table, allocationCapacity } } })).toBe(false);
      }
    }
  });

  it('only accepts same-table move no-ops without an effect delta, never a correction no-op', () => {
    const state = movementState();
    const { seatNumber: _seat, ...unassigned } = state.playerSessions[1];
    state.playerSessions.push({ ...unassigned, id: 'noop-unassigned', tableId: 'table-one' });
    const command = buildMovePlayerSessionIntent(createMovementCanonicalBasis(state), { playerSessionId: 'session-a',
      targetTableId: 'table-one', preferredSourceSeat: 1 }, 'recording-fixture', 'same-table');
    expect(movementTransition(state, command)).toEqual({ ok: true, noop: true });
    expect(Object.hasOwn(state.playerSessions[2], 'seatNumber')).toBe(false);
    const receipt = { ok: true, protocol: managementCommandProtocol, accountKey: command.accountKey, operationId: command.operationId,
      status: 'committed', revision: 1, duplicate: false, noop: true };
    expect(decodeCommandAcknowledgement(receipt, command)).toEqual(receipt);
    const different = { ...command, targetTableId: 'table-two' };
    expect(decodeCommandAcknowledgement(receipt, different)).toBeNull();
    const correction = movementCommands()[1];
    expect(decodeCommandAcknowledgement({ ...receipt, operationId: correction.operationId }, correction)).toBeNull();
  });

  it.each(movementCommands())('accepts only the exact versioned normalization scope for $type and rejects unknown, reordered or extra table IDs', original => {
    const state = movementState(); const { seatNumber: _seat, ...unassigned } = state.playerSessions[1];
    state.playerSessions.push({ ...unassigned, id: 'source-unassigned', profileId: 'unassigned-profile', tableId: 'table-one' });
    const result = movementTransition(state, original);
    if (!result.ok || 'noop' in result || !result.delta.normalization) throw new Error('Fixture must require active-seat initialization.');
    expect(decodeManagementCommandDelta(result.delta)).toEqual(result.delta);
    const expected = result.delta.type === 'session.move' ? ['table-one', 'table-two'] : ['table-one'];
    expect(result.delta.normalization).toEqual({ protocol: 'management-seat-slots-v1', tableIds: expected });
    for (const tableIds of [[], ['foreign'], [...expected, 'foreign'], [...expected, expected[0]], [...expected].reverse().concat('foreign')]) {
      expect(decodeManagementCommandDelta({ ...result.delta, normalization: { protocol: 'management-seat-slots-v1', tableIds } })).toBeNull();
    }
    if (expected.length === 2) expect(decodeManagementCommandDelta({ ...result.delta,
      normalization: { protocol: 'management-seat-slots-v1', tableIds: [...expected].reverse() } })).toBeNull();
    expect(decodeManagementCommandDelta({ ...result.delta, normalization: { protocol: 'unknown-seat-version', tableIds: expected } })).toBeNull();
    expect(decodeManagementCommandDelta({ ...result.delta, normalization: { protocol: 'management-seat-slots-v1', tableIds: expected, unrelated: true } })).toBeNull();
    expect(decodeManagementCommandDelta({ ...result.delta, normalization: undefined })).toBeNull();
  });

  it.each(movementCommands())('enforces exact $type effect fields, lifecycle binding and byte budgets', command => {
    const result = movementTransition(movementState(), command);
    if (!result.ok || 'noop' in result) throw new Error('Fixture must produce an effect.');
    expect(decodeManagementCommandDelta({ ...result.delta, unknown: true })).toBeNull();
    expect(decodeManagementCommandDelta({ ...result.delta, session: { ...result.delta.session, timePurchasedMinutes: 900 } })).toBeNull();
    const receipt = { ok: true, protocol: managementCommandProtocol, accountKey: command.accountKey, operationId: command.operationId,
      status: 'committed', revision: 2, duplicate: false, delta: result.delta };
    expect(decodeCommandAcknowledgement({ ...receipt, delta: { ...result.delta, session: { ...result.delta.session, leftAt: '2026-11-04T13:00:00Z' } } }, command)).toBeNull();
    expect(decodeCommandAcknowledgement({ ...receipt, noop: true }, command)).toBeNull();
    if (result.delta.type === 'session.move') {
      expect(decodeManagementCommandDelta({ ...result.delta, tables: [result.delta.tables[0], result.delta.tables[0]] })).toBeNull();
      expect(decodeManagementCommandDelta({ ...result.delta, tableEvent: { ...result.delta.tableEvent, note: '保留♠'.repeat(3000) } })).toBeNull();
    } else expect(decodeManagementCommandDelta({ ...result.delta, correction: { ...result.delta.correction, note: 'Other correction' } })).toBeNull();
    const page = { ok: true, protocol: 'management-changes-v1', accountKey: command.accountKey, afterRevision: 1,
      currentRevision: 2, nextRevision: 2, hasMore: false, events: [{ revision: 2, operationId: command.operationId, kind: result.delta.type, delta: result.delta }] };
    expect(decodeChangesPage(page, command.accountKey, managementCommandTypes)?.events).toEqual(page.events);
    expect(decodeChangesPage(page, command.accountKey, ['waitlist.arrive', 'profile.checkIn'])).toBeNull();
  });
});
