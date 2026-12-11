import { describe, expect, it, vi } from 'vitest';
import { normalizeState, seedState } from '../../domain/state';
import type { AppState, PlayerSession } from '../../domain/types';
import { movePlayerToTable } from '../../../apps/api/src/shared/managementSessionMovement.mjs';
import { moveSession } from '../../../apps/api/src/shared/managementSessionMovementCommands.mjs';
import { buildMovePlayerSessionIntent, createMovementCanonicalBasis } from './movementIntents';

vi.hoisted(() => {
  process.env.NODE_ENV = 'test';
  process.env.ORBIT_FIRESTORE_MEMORY = 'true';
  process.env.ORBIT_API_URL = 'http://127.0.0.1:9';
  process.env.VITE_ENABLE_FIREBASE_SYNC = 'false';
});

const at = '2026-11-04T11:00:00.000Z';
const clock = () => ({ nowIso: () => at, createId: () => 'synthetic-move-event' });
const original = (seatNumber: number | undefined): AppState => ({
  ...structuredClone(seedState),
  games: [{ id: 'game-one', name: 'Synthetic Holdem', maxSeats: 8, minInRoomForLikely: 2, minFlexibleForLikely: 2, minTotalForViable: 4 }],
  sessions: ['source', 'target'].map(id => ({ id, gameId: 'game-one', label: id, status: 'Running', seatsFilled: id === 'source' ? 2 : 0,
    maxSeats: 8, tags: [], startedAt: at })),
  playerSessions: [
    { id: 'source-occupant', playerName: 'Source Occupant', tableId: 'source', gameId: 'game-one', seatedAt: at, seatNumber: 1 },
    { id: 'moving', playerName: 'Moving Synthetic', profileId: 'moving-profile', tableId: 'source', gameId: 'game-one', seatedAt: at,
      ...(seatNumber === undefined ? {} : { seatNumber }) }
  ]
});
const moving = (source: AppState): PlayerSession => source.playerSessions[1];

describe('raw source seat versus painted move preference before M5 command admission', () => {
  it('anchors legacy active slots through a versioned recipe so two successive commands match persisted legacy normalization', () => {
    const raw = original(1);
    const first = { ...raw.playerSessions[1], id: 'first-moving', profileId: 'first-profile', seatNumber: 1 };
    const next = { ...first, id: 'next-moving', profileId: 'next-profile', tableId: 'third', seatNumber: 2 };
    const { seatNumber: _seat, ...unassigned } = { ...first, id: 'source-unassigned', profileId: 'unassigned-profile' };
    raw.playerSessions = [first, next, unassigned];
    raw.sessions.push({ ...raw.sessions[0], id: 'third', label: 'Third', seatsFilled: 1 });
    const stepClock = (id: string) => ({ nowIso: () => at, createId: () => id });
    const painted = normalizeState(raw);
    expect(painted.playerSessions[2].seatNumber).toBe(2);
    const legacyFirst = movePlayerToTable(painted, painted.playerSessions[0], 'target', stepClock('legacy-first'));
    if (!legacyFirst.ok) throw new Error('Legacy first move must succeed.');
    // This is the complete normalized result passed to the legacy whole-state save.
    expect(legacyFirst.state.playerSessions[2].seatNumber).toBe(2);
    expect(Object.hasOwn(legacyFirst.state.playerSessions[2], 'seatNumber')).toBe(true);
    const firstCommand = buildMovePlayerSessionIntent(createMovementCanonicalBasis(raw), { playerSessionId: first.id,
      targetTableId: 'target', preferredSourceSeat: 1 }, 'counterexample', 'typed-first');
    const typedFirst = moveSession(raw, firstCommand, stepClock('typed-first-event'));
    if (!typedFirst.ok || 'noop' in typedFirst) throw new Error('Typed first move must succeed.');
    expect(typedFirst.state.playerSessions[2]).toEqual({ ...unassigned, seatNumber: 2 });
    expect(typedFirst.delta.normalization).toEqual({ protocol: 'management-seat-slots-v1', tableIds: ['source', 'target'] });
    const typedAfterFirst: AppState = { ...raw, sessions: typedFirst.state.sessions, playerSessions: typedFirst.state.playerSessions,
      tableEvents: typedFirst.state.tableEvents, correctionLog: typedFirst.state.correctionLog };
    const legacyNext = movePlayerToTable(legacyFirst.state, legacyFirst.state.playerSessions[1], 'source', stepClock('legacy-next'));
    if (!legacyNext.ok) throw new Error('Legacy second move must succeed.');
    expect(legacyNext.seatNumber).toBe(1);
    expect(legacyNext.state.playerSessions[2].seatNumber).toBe(2);
    const nextCommand = buildMovePlayerSessionIntent(createMovementCanonicalBasis(typedAfterFirst), { playerSessionId: next.id,
      targetTableId: 'source', preferredSourceSeat: 2 }, 'counterexample', 'typed-next');
    const typedNext = moveSession(typedAfterFirst, nextCommand, stepClock('typed-next-event'));
    if (!typedNext.ok || 'noop' in typedNext) throw new Error('Typed second move must succeed.');
    expect(typedNext.delta.session.seatNumber).toBe(1);
    expect(typedNext.delta.normalization).toBeUndefined();
    expect(typedNext.state.playerSessions[2]).toBe(typedFirst.state.playerSessions[2]);
    const typedAfterNext: AppState = { ...typedAfterFirst, sessions: typedNext.state.sessions, playerSessions: typedNext.state.playerSessions,
      tableEvents: typedNext.state.tableEvents, correctionLog: typedNext.state.correctionLog };
    expect(normalizeState(typedAfterNext).playerSessions[2].seatNumber).toBe(2);
    expect(legacyNext.state.playerSessions[2].seatNumber).toBe(2);
    expect(typedAfterNext.playerSessions.map(row => [row.id, row.tableId, row.seatNumber]))
      .toEqual(legacyNext.state.playerSessions.map(row => [row.id, row.tableId, row.seatNumber]));
    expect(raw.playerSessions[2]).toBe(unassigned);
    expect(Object.hasOwn(raw.playerSessions[2], 'seatNumber')).toBe(false);
    expect(Reflect.get(typedNext.state, 'playerLedger')).toBe(raw.playerLedger);
  });

  it.each([undefined, 1.5, 1])('preserves the painted preference separately from a raw source seat of %s', seatNumber => {
    const raw = original(seatNumber);
    const painted = normalizeState(raw);
    expect(moving(painted).seatNumber).toBe(2);
    const rawResult = movePlayerToTable(raw, moving(raw), 'target', clock());
    const legacyResult = movePlayerToTable(painted, moving(painted), 'target', clock());
    expect(rawResult.ok).toBe(true);
    expect(legacyResult.ok).toBe(true);
    if (!rawResult.ok || !legacyResult.ok) throw new Error('Synthetic target must be selectable.');
    expect(rawResult.seatNumber).toBe(1);
    expect(legacyResult.seatNumber).toBe(2);

    // Only the allocation DTO receives the painted preference. Canonical state and
    // the eventual command precondition retain raw optional-field presence.
    const hinted = movePlayerToTable(raw, { ...moving(raw), seatNumber: moving(painted).seatNumber }, 'target', clock());
    expect(hinted.ok).toBe(true);
    if (!hinted.ok) throw new Error('Painted preference must remain selectable.');
    expect(hinted.seatNumber).toBe(legacyResult.seatNumber);
    const moved = hinted.state.playerSessions.find(row => row.id === 'moving');
    expect(moved).toMatchObject({ tableId: 'target', seatNumber: 2, profileId: 'moving-profile', gameId: 'game-one', seatedAt: at });
    if (!moved) throw new Error('The moved synthetic row must be present.');
    expect(Object.hasOwn(moved, 'timeCreditAppliedMinutes')).toBe(false);
    expect(Object.hasOwn(moving(raw), 'seatNumber')).toBe(seatNumber !== undefined);
    expect(moving(raw).seatNumber).toBe(seatNumber);
    expect(hinted.state.playerLedger).toBe(raw.playerLedger);
  });

  it('retains the existing first-free fallback when the independently changing target occupies the painted preference', () => {
    const raw = original(undefined);
    raw.playerSessions.push({ id: 'target-occupant', playerName: 'Target Occupant', tableId: 'target', gameId: 'game-one', seatedAt: at, seatNumber: 2 });
    const painted = normalizeState(raw);
    const legacy = movePlayerToTable(painted, moving(painted), 'target', clock());
    const hinted = movePlayerToTable(raw, { ...moving(raw), seatNumber: moving(painted).seatNumber }, 'target', clock());
    expect(legacy.ok).toBe(true);
    expect(hinted.ok).toBe(true);
    if (!legacy.ok || !hinted.ok) throw new Error('First-free fallback must remain available.');
    expect(hinted.seatNumber).toBe(1);
    expect(hinted.seatNumber).toBe(legacy.seatNumber);
    expect(raw.playerSessions[2].seatNumber).toBe(2);
  });

  it('a raw missing target seat also changes allocation even with an explicit painted source preference', () => {
    const raw = original(1);
    raw.playerSessions[0].seatNumber = 4;
    raw.playerSessions.push({ id: 'target-unassigned', playerName: 'Unassigned Target', tableId: 'target', gameId: 'game-one', seatedAt: at });
    const painted = normalizeState(raw);
    expect(moving(painted).seatNumber).toBe(1);
    expect(painted.playerSessions[2].seatNumber).toBe(1);
    const server = movePlayerToTable(raw, { ...moving(raw), seatNumber: moving(painted).seatNumber }, 'target', clock());
    const legacy = movePlayerToTable(painted, moving(painted), 'target', clock());
    expect(server.ok).toBe(true); expect(legacy.ok).toBe(true);
    if (!server.ok || !legacy.ok) throw new Error('Synthetic allocation must succeed.');
    expect(server.seatNumber).toBe(1);
    expect(legacy.seatNumber).toBe(2);
    const staticTargetHint = movePlayerToTable(raw, { ...moving(raw), seatNumber: 2 }, 'target', clock());
    expect(staticTargetHint.ok).toBe(true);
    if (!staticTargetHint.ok) throw new Error('Static painted target hint must remain available.');
    expect(staticTargetHint.seatNumber).toBe(legacy.seatNumber);
    expect(Object.hasOwn(raw.playerSessions[2], 'seatNumber')).toBe(false);
  });

  it('a scalar target hint alone cannot preserve normalized fallback when another target occupant arrives during admission', () => {
    const raw = original(1);
    raw.playerSessions[0].seatNumber = 4;
    raw.playerSessions.push({ id: 'target-unassigned', playerName: 'Unassigned Target', tableId: 'target', gameId: 'game-one', seatedAt: at });
    const initiallyPainted = normalizeState(raw);
    const originalChoice = movePlayerToTable(initiallyPainted, moving(initiallyPainted), 'target', clock());
    expect(originalChoice.ok).toBe(true);
    if (!originalChoice.ok) throw new Error('Initial painted choice must exist.');
    expect(originalChoice.seatNumber).toBe(2);
    raw.playerSessions.push({ id: 'new-target', playerName: 'New Target', tableId: 'target', gameId: 'game-one', seatedAt: at, seatNumber: 2 });
    const server = movePlayerToTable(raw, { ...moving(raw), seatNumber: originalChoice.seatNumber }, 'target', clock());
    const paintedNow = normalizeState(raw);
    const legacy = movePlayerToTable(paintedNow, moving(paintedNow), 'target', clock());
    expect(server.ok).toBe(true); expect(legacy.ok).toBe(true);
    if (!server.ok || !legacy.ok) throw new Error('Fallback allocations must exist.');
    expect(server.seatNumber).toBe(1);
    expect(legacy.seatNumber).toBe(3);
    expect(Object.hasOwn(raw.playerSessions[2], 'seatNumber')).toBe(false);
    expect(raw.playerSessions[3].seatNumber).toBe(2);
  });
});
