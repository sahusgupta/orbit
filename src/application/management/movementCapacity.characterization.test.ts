import { describe, expect, it, vi } from 'vitest';
import { normalizeState, parsePersistedAppState } from '../../domain/state';
import type { AppState, PhysicalTable } from '../../domain/types';
import { moveSession, correctSessionSeat } from '../../../apps/api/src/shared/managementSessionMovementCommands.mjs';
import { createLogicalSeatAllocationState } from '../../../apps/api/src/shared/managementSeatAllocation.mjs';
import { buildCorrectPlayerSeatIntent, buildMovePlayerSessionIntent, createMovementCanonicalBasis } from './movementIntents';
import { validateManagementCommand } from '../../app/persistence/commands/protocol';
import { movementState } from '../../app/persistence/commands/movementTestSupport';

vi.hoisted(() => {
  process.env.NODE_ENV = 'test'; process.env.ORBIT_FIRESTORE_MEMORY = 'true';
  process.env.ORBIT_API_URL = 'http://127.0.0.1:9'; process.env.VITE_ENABLE_FIREBASE_SYNC = 'false';
});
const at = '2026-11-04T12:10:00.000Z';
const clock = () => ({ nowIso: vi.fn(() => at), createId: vi.fn(() => 'capacity-effect') });
const initial = (): AppState & { physicalTables: PhysicalTable[] } => {
  const state = movementState();
  return { ...state, games: [...state.games, { ...state.games[0], id: 'target-game', name: 'Target Synthetic Game', maxSeats: 8 }],
    sessions: state.sessions.map(table => table.id === 'table-two' ? { ...table, gameId: 'target-game', maxSeats: 8, physicalTableId: 'target-physical' } : table),
    physicalTables: [{ id: 'target-physical', label: 'Target Physical', maxSeats: 8, createdAt: at }],
    playerSessions: state.playerSessions.map(row => row.id === 'session-a' ? { ...row, seatNumber: 8 } : row) };
};
const commandFor = (state: AppState) => buildMovePlayerSessionIntent(createMovementCanonicalBasis(state), {
  playerSessionId: 'session-a', targetTableId: 'table-two', preferredSourceSeat: 8
}, 'recording-fixture', 'capacity-move');
const rawTable = (state: AppState, id = 'table-two') => {
  const table = state.sessions.find(row => row.id === id);
  if (!table) throw new Error('Synthetic table must exist.');
  return { gameId: table.gameId, status: table.status, maxSeats: table.maxSeats };
};

describe('derived allocation capacity observations and unsupported game bindings', () => {
  it.each(['game', 'physical'] as const)('rejects a changed target %s capacity before falling back from the observed slot or creating any effect', kind => {
    const before = initial(); const command = commandFor(before); const original = JSON.stringify(command);
    expect(createLogicalSeatAllocationState(before, ['table-two']).sessions[1].maxSeats).toBe(8);
    const current: AppState = kind === 'game' ? { ...before, games: before.games.map((game): AppState['games'][number] =>
      game.id === 'target-game' ? { ...game, maxSeats: 6 } : game) } : { ...before,
      physicalTables: before.physicalTables.map((table): PhysicalTable => ({ ...table, maxSeats: 6 })) };
    expect(rawTable(current)).toEqual(rawTable(before));
    expect(command.precondition.targetTable).toEqual({ ...rawTable(before), allocationCapacity: 8 });
    expect(createLogicalSeatAllocationState(current, ['table-two']).sessions[1].maxSeats).toBe(6);
    const deps = clock(); const result = moveSession(current, command, deps);
    expect(result).toEqual({ ok: false, code: 'COMMAND_ENTITY_CONFLICT' });
    expect(current.playerSessions[0].tableId).toBe('table-one');
    expect(deps.nowIso).not.toHaveBeenCalled(); expect(deps.createId).not.toHaveBeenCalled();
    expect(JSON.stringify(command)).toBe(original); expect(before.playerSessions[0].seatNumber).toBe(8);
  });

  it('rejects a changed default-derived target capacity while its raw table observation remains identical', () => {
    const before = initial(); const { maxSeats: _cap, ...withoutCap } = before.games[1];
    const raw = { ...before, games: [before.games[0], withoutCap], settings: { ...before.settings, defaultTableCap: 8 } };
    const parsed = parsePersistedAppState(JSON.stringify(raw));
    if (!parsed) throw new Error('Synthetic legacy missing-game-cap state must decode.');
    const command = buildMovePlayerSessionIntent(createMovementCanonicalBasis(parsed), { playerSessionId: 'session-a',
      targetTableId: 'table-two', preferredSourceSeat: 8 }, 'recording-fixture', 'default-capacity');
    const current = { ...raw, settings: { ...raw.settings, defaultTableCap: 6 } };
    expect(createLogicalSeatAllocationState(raw, ['table-two']).sessions[1].maxSeats).toBe(8);
    expect(createLogicalSeatAllocationState(current, ['table-two']).sessions[1].maxSeats).toBe(6);
    expect(current.sessions[1]).toBe(raw.sessions[1]);
    expect(command.precondition.targetTable.allocationCapacity).toBe(8);
    const deps = clock(); expect(moveSession(current, command, deps)).toEqual({ ok: false, code: 'COMMAND_ENTITY_CONFLICT' });
    expect(deps.nowIso).not.toHaveBeenCalled(); expect(deps.createId).not.toHaveBeenCalled();
  });

  it('rejects a source capacity change even though the raw observed source table is unchanged', () => {
    const before = initial(); const command = commandFor(before);
    const current: AppState = { ...before, games: before.games.map((game): AppState['games'][number] => game.id === 'game-one' ? { ...game, maxSeats: 6 } : game) };
    expect(rawTable(current, 'table-one')).toEqual(rawTable(before, 'table-one'));
    expect(createLogicalSeatAllocationState(current, ['table-one']).sessions[0].maxSeats).toBe(6);
    expect(command.precondition.sourceTable?.allocationCapacity).toBe(8);
    const deps = clock(); expect(moveSession(current, command, deps)).toEqual({ ok: false, code: 'COMMAND_ENTITY_CONFLICT' });
    expect(current.playerSessions[0].seatNumber).toBe(8);
    expect(deps.nowIso).not.toHaveBeenCalled(); expect(deps.createId).not.toHaveBeenCalled();
  });

  it('rejects a seat correction inside the new capacity when its observed allocation capacity changed', () => {
    const before = initial();
    const command = buildCorrectPlayerSeatIntent(createMovementCanonicalBasis(before), { playerSessionId: 'session-a', seatNumber: 4 }, 'recording-fixture', 'capacity-correction');
    const current: AppState = { ...before, games: before.games.map((game): AppState['games'][number] => game.id === 'game-one' ? { ...game, maxSeats: 6 } : game) };
    expect(rawTable(current, 'table-one')).toEqual(rawTable(before, 'table-one'));
    expect(command.precondition.table.allocationCapacity).toBe(8);
    const deps = clock(); expect(correctSessionSeat(current, command, deps)).toEqual({ ok: false, code: 'COMMAND_ENTITY_CONFLICT' });
    expect(current.playerSessions[0].seatNumber).toBe(8);
    expect(deps.nowIso).not.toHaveBeenCalled(); expect(deps.createId).not.toHaveBeenCalled();
  });

  it('keeps irrelevant metadata changes and the same derived capacity harmless to allocation', () => {
    const before = initial(); const command = commandFor(before);
    const current: AppState = { ...before, games: before.games.map(game => game.id === 'target-game' ? { ...game, name: 'Renamed Synthetic Game' } : game),
      physicalTables: before.physicalTables.map(table => ({ ...table, label: 'Renamed Physical' })),
      sessions: before.sessions.map(table => table.id === 'table-two' ? { ...table, label: 'Renamed Target' } : table),
      settings: { ...before.settings, lowLight: !before.settings.lowLight, defaultHourlyFee: 99 } };
    expect(createLogicalSeatAllocationState(current, ['table-two']).sessions[1].maxSeats).toBe(8);
    const result = moveSession(current, command, clock());
    expect(result.ok).toBe(true);
    if (!result.ok || 'noop' in result) throw new Error('Irrelevant metadata must not block the current move.');
    expect(result.delta.session.seatNumber).toBe(8); expect(result.delta.tableEvent.note).toContain('Renamed Target');
  });

  it('rejects an unsupported space-bearing raw game ID before execution rather than inventing an ID remap', () => {
    const before = initial();
    before.games[0] = { ...before.games[0], name: '1/2 NLH' };
    before.sessions[1] = { ...before.sessions[1], gameId: 'NLH 1/2' };
    const safe = commandFor(initial()); const command = { ...safe, precondition: { ...safe.precondition,
      targetTable: { ...safe.precondition.targetTable, gameId: before.sessions[1].gameId } } }; const deps = clock();
    expect(normalizeState(before).sessions[1].gameId).toBe('game-one');
    expect(() => commandFor(before)).toThrow();
    expect(validateManagementCommand(command)).toBe(false);
    expect(moveSession(before, command, deps)).toEqual({ ok: false, code: 'COMMAND_CHECKPOINT_REQUIRED' });
    expect(deps.nowIso).not.toHaveBeenCalled(); expect(deps.createId).not.toHaveBeenCalled();
  });

  it('rejects a schema-valid ASCII raw game alias in the factory and producer before any candidate effect or ID remap', () => {
    const before = initial(); before.games[0] = { ...before.games[0], name: '1/2 NLH' };
    before.sessions[1] = { ...before.sessions[1], gameId: '1-2-nlh' };
    const safe = commandFor(initial()); const command = { ...safe, precondition: { ...safe.precondition,
      targetTable: { ...safe.precondition.targetTable, gameId: before.sessions[1].gameId } } }; const view = normalizeState(before);
    expect(view.sessions[1].gameId).toBe('game-one'); expect(validateManagementCommand(command)).toBe(true);
    expect(() => commandFor(before)).toThrow();
    const deps = clock(); expect(moveSession(before, command, deps)).toEqual({ ok: false, code: 'COMMAND_ENTITY_CONFLICT' });
    expect(deps.nowIso).not.toHaveBeenCalled(); expect(deps.createId).not.toHaveBeenCalled();
    expect(view.playerSessions[0].tableId).toBe('table-one'); expect(before.sessions[1].gameId).toBe('1-2-nlh');
  });
});
