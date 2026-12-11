import { createLogicalSeatAllocationState } from './managementSeatAllocation.mjs';

/**
 * Anchors only active affected seat slots before a bounded management effect.
 * Temporary capacities stay in allocationState and are never committed.
 * @template {import('./managementSeatAllocation.mjs').SeatAllocationState} TState
 * @param {TState} raw
 * @param {readonly string[]} tableIds
 * @returns {import('./managementSeatNormalizationRecipe.mjs').SeatAssignmentCanonicalization<TState>}
 */
export function canonicalizeSeatAssignments(raw, tableIds) {
  const first = tableIds[0], second = tableIds.find(id => id !== first);
  if (typeof first !== 'string' || !first || tableIds.some(id => typeof id !== 'string' || !id || (id !== first && id !== second))) {
    throw new TypeError('Seat normalization requires one or two table IDs.');
  }
  /** @type {import('./managementSeatNormalizationRecipe.mjs').SeatNormalizationRecipe['tableIds']} */
  const scoped = second === undefined ? [first] : [first, second];
  const affected = new Set(scoped);
  const allocationState = createLogicalSeatAllocationState(raw, scoped);
  let changed = false;
  const playerSessions = raw.playerSessions.map((row, index) => {
    const seatNumber = allocationState.playerSessions[index].seatNumber;
    if (!row.leftAt && affected.has(row.tableId) && (!Object.hasOwn(row, 'seatNumber') || row.seatNumber !== seatNumber)) {
      changed = true;
      return { ...row, seatNumber };
    }
    return row;
  });
  return changed ? { state: { ...raw, playerSessions }, allocationState,
    normalization: { protocol: 'management-seat-slots-v1', tableIds: scoped } } : { state: raw, allocationState };
}
