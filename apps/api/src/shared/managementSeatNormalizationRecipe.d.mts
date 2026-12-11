import type { SeatAllocationState } from './managementSeatAllocation.mjs';
export type SeatNormalizationRecipe = {
  protocol: 'management-seat-slots-v1';
  tableIds: [string] | [string, string];
};
export type SeatAssignmentCanonicalization<TState extends SeatAllocationState> = {
  state: TState;
  allocationState: TState;
  normalization?: SeatNormalizationRecipe;
};
export function canonicalizeSeatAssignments<TState extends SeatAllocationState>(raw: TState, tableIds: readonly string[]): SeatAssignmentCanonicalization<TState>;
