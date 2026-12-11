import type { BuyInState, RecordingSession, RecordingState, SeatClock, TimePurchaseState } from './managementRecordingTypes.mjs';
export function findCurrentPlayerSession(state: { playerSessions: RecordingSession[] }, playerSessionId: string):
  { ok: true; playerSession: RecordingSession } | { ok: false; error: string };
export function getCurrentRemainingMinutes(playerSession: RecordingSession, nowMs: number): number;
export function addPlayerTime<T extends RecordingState>(state: T, selectedPlayerSession: RecordingSession, minutes: number,
  dependencies: SeatClock & { nowMs: () => number }): { ok: true; state: TimePurchaseState<T> } | { ok: false; error?: string };
export function addPlayerBuyIn<T extends RecordingState>(state: T, playerSession: RecordingSession, amount: number, note: string,
  dependencies: SeatClock): { ok: true; state: BuyInState<T> } | { ok: false; error?: string };
