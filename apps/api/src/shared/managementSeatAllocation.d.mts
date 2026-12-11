import type { SeatNormalizationSession } from './managementSeatNormalization.mjs';
export type SeatAllocationState = {
  games: Array<{ id: string; name: string; maxSeats?: number }>;
  physicalTables?: Array<{ id: string; maxSeats?: number }>;
  sessions: Array<{ id: string; gameId: string; physicalTableId?: string; maxSeats?: number }>;
  playerSessions: Array<SeatNormalizationSession & { gameId: string }>;
  settings?: { defaultTableCap?: number };
};
/** All raw rows remain present; only affected table caps and active affected seat slots are temporary copies. */
export function createLogicalSeatAllocationState<TState extends SeatAllocationState>(state: TState, affectedTableIds: readonly string[]): TState;
