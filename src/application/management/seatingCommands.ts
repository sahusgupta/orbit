import { movePlayerToTable as sharedMovePlayerToTable } from '../../../apps/api/src/shared/managementSessionMovement.mjs';
import {
  getActivePlayerSessionsForTable,
  getAvailableSeatNumber,
  syncSessionSeatCount,
  seatPlayerInState as sharedSeatPlayerInState
} from '../../../apps/api/src/shared/managementSeating.mjs';
export { getActivePlayerSessionsForTable, getAvailableSeatNumber, syncSessionSeatCount };
import type {
  AppState,
  GameSession,
  PlayerSession
} from '../../domain/types';

export type SeatingCommandDependencies = {
  createId: () => string;
  nowIso: () => string;
};

export type SeatPlayerPayload = {
  playerName?: string;
  profileId?: string;
  interestId?: string;
  requestedSeatNumber?: number;
  initialTimeMinutes?: number;
  initialBuyIn?: number;
  note?: string;
};

export type SeatPlayerResult =
  | {
      ok: true;
      state: AppState;
      seatNumber: number;
      playerName: string;
      profileId?: string;
      tableId: string;
      gameId: string;
    }
  | { ok: false; error: string };

export type MovePlayerResult =
  | { ok: true; state: AppState; sourceTableId: string; targetTableId: string; seatNumber: number }
  | { ok: false; reason: 'same-table' | 'missing-target' | 'full-target'; error?: string };

export function seatPlayerInState(
  state: AppState,
  tableId: string,
  payload: SeatPlayerPayload,
  dependencies: SeatingCommandDependencies
): SeatPlayerResult {
  return sharedSeatPlayerInState(state, tableId, payload, dependencies);
}

export function movePlayerToTable(
  state: AppState,
  playerSession: PlayerSession,
  targetTableId: string,
  dependencies: SeatingCommandDependencies
): MovePlayerResult {
  return sharedMovePlayerToTable(state, playerSession, targetTableId, dependencies);
}
