import { normalizePlayerSessionSeats, normalizeTableCap } from './managementSeatNormalization.mjs';
import { resolveGameId } from './managementGameLookup.mjs';

/**
 * Allocation-only presentation view. Never persist this view as canonical state.
 * It retains every raw occurrence, closed row and non-allocation reference.
 * @template {import('./managementSeatAllocation.mjs').SeatAllocationState} TState
 * @param {TState} state
 * @param {readonly string[]} affectedTableIds
 * @returns {TState}
 */
export function createLogicalSeatAllocationState(state, affectedTableIds) {
  const affected = new Set(affectedTableIds);
  const defaultTableCap = normalizeTableCap(state.settings?.defaultTableCap);
  const games = state.games.map(game => ({ ...game, maxSeats: normalizeTableCap(game.maxSeats ?? defaultTableCap) }));
  /** @param {import('./managementSeatAllocation.mjs').SeatAllocationState['sessions'][number]} table */
  const tableCapacity = (table) => {
    const gameId = resolveGameId(games, table.gameId, table.gameId);
    const game = games.find(item => item.id === gameId);
    const gameSessionCap = normalizeTableCap(game?.maxSeats ?? table.maxSeats ?? defaultTableCap);
    const physical = state.physicalTables?.find(item => item.id === table.physicalTableId);
    return normalizeTableCap(Math.min(gameSessionCap, physical ? normalizeTableCap(physical.maxSeats) : gameSessionCap));
  };
  const sessions = state.sessions.map(table => affected.has(table.id) ? { ...table, maxSeats: tableCapacity(table) } : table);
  const activeAffected = state.playerSessions.filter(row => !row.leftAt && affected.has(row.tableId));
  const allocated = normalizePlayerSessionSeats(activeAffected, row => {
    const gameId = resolveGameId(games, row.gameId, games[0]?.id ?? 'nlh-1-2');
    const table = sessions.find(item => item.id === row.tableId);
    return normalizeTableCap(table?.maxSeats ?? games.find(game => game.id === gameId)?.maxSeats ?? defaultTableCap);
  });
  let activeIndex = 0;
  const playerSessions = state.playerSessions.map(row => !row.leftAt && affected.has(row.tableId)
    ? { ...row, seatNumber: allocated[activeIndex++].seatNumber } : row);
  return { ...state, sessions, playerSessions };
}
