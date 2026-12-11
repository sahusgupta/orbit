import { describe, expect, it, vi } from 'vitest';
import { normalizeState } from '../../../domain/state';
import { projectManagementCommands } from './commandProjection';
import { applyMovementDelta } from './movementProjection';
import { movementCommands, movementState, movementTransition } from '../../../app/persistence/commands/movementTestSupport';
import { buildMovePlayerSessionIntent, createMovementCanonicalBasis } from '../movementIntents';

vi.hoisted(() => { process.env.NODE_ENV = 'test'; process.env.ORBIT_FIRESTORE_MEMORY = 'true'; process.env.VITE_ENABLE_FIREBASE_SYNC = 'false'; });
describe('canonical movement projection without optimistic occupancy or timer changes', () => {
  it.each(movementCommands())('keeps $type provisional markers separate until the exact ordered canonical delta', command => {
    const raw = movementState(); const canonical = normalizeState(raw);
    const pending = projectManagementCommands({ state: canonical, revision: 1 }, { kind: 'recompute', cursor: 1, canonical: [], resets: [],
      overlays: [{ operationId: command.operationId, type: command.type, playerSessionId: command.playerSessionId, order: 0 }] });
    expect(pending.visible).toBe(canonical); expect(pending.canonical).toBe(canonical);
    const result = movementTransition(raw, command);
    if (!result.ok || 'noop' in result) throw new Error('Synthetic movement must produce an effect.');
    const confirmed = projectManagementCommands({ state: canonical, revision: 1 }, { kind: 'recompute', cursor: 2,
      canonical: [{ revision: 2, operationId: command.operationId, delta: result.delta }], overlays: [], resets: [] });
    expect(confirmed.visible.playerSessions[0]).toMatchObject({ tableId: result.delta.session.tableId, seatNumber: result.delta.session.seatNumber });
    expect(confirmed.canonical.playerLedger).toBe(canonical.playerLedger);
    expect(confirmed.canonical.buyIns).toBe(canonical.buyIns);
    expect(confirmed.canonical.timeFeeLogs).toBe(canonical.timeFeeLogs);
    expect(confirmed.canonical.playerSessions[1]).toBe(canonical.playerSessions[1]);
    expect(confirmed.revision).toBe(2);
  });

  it('adopts the valid raw source effect when normalization assigned a different source slot, preserving other manual edits', () => {
    const raw = movementState(); const { seatNumber: _seat, ...missing } = raw.playerSessions[0];
    raw.playerSessions[0] = { ...missing, manualEdits: { notes: '2026-11-04T10:00:00Z' } };
    raw.playerSessions.unshift({ ...raw.playerSessions[1], id: 'preceding-source', tableId: 'table-one', seatNumber: 1 });
    const view = normalizeState(raw); const painted = view.playerSessions.find(row => row.id === 'session-a');
    if (!painted?.seatNumber) throw new Error('Painted synthetic slot must exist.');
    expect(painted.seatNumber).toBe(2);
    const command = buildMovePlayerSessionIntent(createMovementCanonicalBasis(raw), { playerSessionId: 'session-a', targetTableId: 'table-two',
      preferredSourceSeat: painted.seatNumber }, 'recording-fixture', 'normalized-source');
    const result = movementTransition(raw, command);
    if (!result.ok || 'noop' in result) throw new Error('Original raw command must commit.');
    const projected = applyMovementDelta(view, result.delta);
    const moved = projected.playerSessions.find(row => row.id === 'session-a');
    expect(moved?.tableId).toBe('table-two');
    expect(moved?.manualEdits?.notes).toBe('2026-11-04T10:00:00Z');
    expect(moved?.manualEdits?.seatNumber).toBe(result.delta.session.manualEdits.seatNumber);
    expect(projected.playerLedger).toBe(view.playerLedger);
  });

  it('rejects missing or changed canonical identity and revision gaps without applying an old movement over another table', () => {
    const raw = movementState(); const command = movementCommands()[0]; const result = movementTransition(raw, command);
    if (!result.ok || 'noop' in result) throw new Error('Synthetic movement must produce an effect.');
    const changed = { ...raw, playerSessions: raw.playerSessions.map(row => row.id === 'session-a' ? { ...row, tableId: 'table-four' } : row) };
    expect(() => applyMovementDelta(changed, result.delta)).toThrow();
    expect(() => applyMovementDelta({ ...raw, playerSessions: [] }, result.delta)).toThrow();
    expect(() => projectManagementCommands({ state: raw, revision: 1 }, { kind: 'recompute', cursor: 3,
      canonical: [{ revision: 3, operationId: command.operationId, delta: result.delta }], overlays: [], resets: [] })).toThrow();
    expect(raw.playerSessions[0].tableId).toBe('table-one');
  });

  it('preserves the original correction audit bound and rejects event ID collisions instead of replacing retained history', () => {
    const raw = movementState(); raw.correctionLog = Array.from({ length: 50 }, (_, index) => ({ id: `old-${index}`, entity: 'old', field: 'notes',
      note: 'Retained audit', timestamp: '2026-11-04T10:00:00Z' }));
    const command = movementCommands()[1]; const result = movementTransition(raw, command);
    if (!result.ok || 'noop' in result) throw new Error('Correction must produce an effect.');
    const projected = applyMovementDelta(raw, result.delta);
    expect(projected.correctionLog).toEqual(result.state.correctionLog);
    expect(projected.correctionLog).toHaveLength(50);
    expect(raw.correctionLog).toHaveLength(50);
    if (result.delta.type !== 'session.seat.correct') throw new Error('Expected correction.');
    const delta = result.delta;
    expect(() => applyMovementDelta({ ...raw, correctionLog: [delta.correction, ...raw.correctionLog] }, delta)).toThrow();
  });
});
