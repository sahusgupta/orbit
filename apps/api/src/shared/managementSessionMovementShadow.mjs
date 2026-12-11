import { createLogicalSeatAllocationState } from './managementSeatAllocation.mjs';
import { resolveGameId } from './managementGameLookup.mjs';
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);

/** @param {readonly {id:string,name:string}[]} games @param {string} sessionGameId @param {readonly string[]} tableGameIds @returns {boolean} */
export function movementGameIdsSupported(games, sessionGameId, tableGameIds) {
  const candidates = [...games];
  return resolveGameId(candidates, sessionGameId, candidates[0]?.id ?? 'nlh-1-2') === sessionGameId
    && tableGameIds.every(gameId => resolveGameId(candidates, gameId, gameId) === gameId);
}

/** @param {import('./managementSessionMovementShadow.mjs').MovementShadowState} state @param {readonly string[]} affectedTableIds @returns {boolean} */
export function hasMovementAllocationContext(state, affectedTableIds) {
  if (!Array.isArray(state.games) || state.games.some(row => !record(row) || typeof row.id !== 'string' || typeof row.name !== 'string')
    || !Array.isArray(state.sessions) || state.sessions.some(row => !record(row))
    || !Array.isArray(state.playerSessions) || state.playerSessions.some(row => !record(row))
    || (state.physicalTables != null && (!Array.isArray(state.physicalTables) || state.physicalTables.some(row => !record(row) || typeof row.id !== 'string')))) return false;
  const affected = new Set(affectedTableIds);
  if (state.sessions.some(row => affected.has(row.id) && typeof row.gameId !== 'string')
    || state.playerSessions.some(row => affected.has(row.tableId) && !row.leftAt && row.gameId !== undefined && typeof row.gameId !== 'string')) return false;
  return true;
}

/** @template {import('./managementSessionMovementShadow.mjs').MovementShadowState} TState @param {TState} state @param {readonly string[]} affectedTableIds @returns {TState|undefined} */
export function createMovementAllocationShadow(state, affectedTableIds) {
  return hasMovementAllocationContext(state, affectedTableIds) ? createLogicalSeatAllocationState(state, affectedTableIds) : undefined;
}

const sameOccurrences = (before, after) => before.length === after.length && before.every((row, index) => row.id === after[index]?.id);
/** @param {import('./managementSessionMovementShadow.mjs').MovementShadowState} state @param {import('./managementSessionMovementShadow.mjs').MovementEffects} effects @param {string} playerSessionId */
function selectedIndex(state, effects, playerSessionId) {
  if (!sameOccurrences(state.playerSessions, effects.playerSessions) || !sameOccurrences(state.sessions, effects.sessions)) return -1;
  const index = state.playerSessions.findIndex(row => row.id === playerSessionId);
  return index < 0 || state.playerSessions.some((row, position) => position !== index && row.id === playerSessionId) ? -1 : index;
}

/** @template {import('./managementSessionMovementShadow.mjs').MovementShadowState} TState @param {TState} state @param {import('./managementSessionMovementShadow.mjs').MovementEffects} effects @param {string} playerSessionId @param {string} sourceTableId @param {string} targetTableId @returns {TState|undefined} */
export function restoreMoveAllocationEffects(state, effects, playerSessionId, sourceTableId, targetTableId) {
  const index = selectedIndex(state, effects, playerSessionId); if (index < 0) return undefined;
  const changed = effects.playerSessions[index], original = state.playerSessions[index];
  const playerSessions = state.playerSessions.map((row, position) => position === index ? { ...original, tableId: changed.tableId, seatNumber: changed.seatNumber,
    manualEdits: { ...(original.manualEdits ?? {}), tableId: changed.manualEdits?.tableId, seatNumber: changed.manualEdits?.seatNumber } } : row);
  const sessions = state.sessions.map((row, position) => row.id === sourceTableId || row.id === targetTableId ? { ...row, seatsFilled: effects.sessions[position].seatsFilled } : row);
  return { ...state, playerSessions, sessions, tableEvents: effects.tableEvents };
}

/** @template {import('./managementSessionMovementShadow.mjs').MovementShadowState} TState @param {TState} state @param {import('./managementSessionMovementShadow.mjs').MovementEffects} effects @param {string} playerSessionId @returns {TState|undefined} */
export function restoreSeatCorrectionAllocationEffects(state, effects, playerSessionId) {
  const index = selectedIndex(state, effects, playerSessionId); if (index < 0) return undefined;
  const changed = effects.playerSessions[index], original = state.playerSessions[index];
  const playerSessions = state.playerSessions.map((row, position) => position === index ? { ...original, seatNumber: changed.seatNumber,
    manualEdits: { ...(original.manualEdits ?? {}), seatNumber: changed.manualEdits?.seatNumber } } : row);
  return { ...state, playerSessions, correctionLog: effects.correctionLog };
}
