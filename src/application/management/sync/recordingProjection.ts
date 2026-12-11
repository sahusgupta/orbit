import type { AppState, PlayerLedgerEntry } from '../../../domain/types';
import type { RecordingDelta } from '../../../domain/managementCommands';

export type RecordingEntityState = Pick<AppState, 'profiles' | 'interests' | 'sessions' | 'playerSessions'>;
export class RecordingProjectionError extends Error {}
const changed = (): never => { throw new RecordingProjectionError('The canonical recording target requires checkpoint recovery.'); };
const unique = <T extends { id: string }>(rows: readonly T[], id: string): T => {
  const matches = rows.filter((row) => row.id === id); return matches.length === 1 ? matches[0] : changed();
};
const absent = <T extends { id: string }>(rows: readonly T[], id: string) => { if (rows.some((row) => row.id === id)) changed(); };

/** Only canonical entities are changed; optional wire fields merge without UI defaults. */
export function applyRecordingEntities<T extends RecordingEntityState>(state: T, delta: RecordingDelta): T {
  if (delta.type === 'session.buyIn') return state;
  if (delta.type === 'session.time.purchase') {
    const previous = unique(state.playerSessions, delta.session.id);
    if (previous.tableId !== delta.session.tableId || previous.gameId !== delta.session.gameId || previous.profileId !== delta.session.profileId
      || previous.leftAt || delta.timeFee.playerName !== previous.playerName) return changed();
    return { ...state, playerSessions: state.playerSessions.map((row) => row === previous ? { ...row, ...delta.session } : row) };
  }
  const profile = unique(state.profiles, delta.profile.id); const table = unique(state.sessions, delta.table.id);
  const session = delta.playerSession;
  if (profile.id !== session.profileId || profile.name.trim() !== session.playerName || table.id !== session.tableId || table.gameId !== session.gameId
    || delta.profile.gameId !== session.gameId || delta.table.gameId !== session.gameId || session.seatNumber > table.maxSeats
    || state.playerSessions.some((row) => !row.leftAt && (row.profileId === profile.id || (row.tableId === table.id && row.seatNumber === session.seatNumber)))) return changed();
  absent(state.playerSessions, session.id);
  const count = state.playerSessions.filter((row) => row.tableId === table.id && !row.leftAt).length + 1;
  if (delta.table.seatsFilled !== Math.min(table.maxSeats, count)
    || (delta.table.status !== undefined && (table.status !== 'Forming' || delta.table.status !== 'Running'))
    || (delta.table.startedAt !== undefined && Boolean(table.startedAt))) return changed();
  let interests = state.interests;
  const interest = delta.interest;
  if (interest?.mode === 'created') {
    absent(interests, interest.record.id); interests = [interest.record, ...interests];
  } else if (interest?.mode === 'updated') {
    const original = unique(interests, interest.record.id);
    if (original.gameId !== interest.record.gameId || (original.profileId !== undefined && original.profileId !== profile.id)) return changed();
    interests = interests.map((row) => row === original ? { ...row, ...interest.record } : row);
  }
  return { ...state, interests, playerSessions: [...state.playerSessions, session],
    sessions: state.sessions.map((row) => row === table ? { ...row, ...delta.table } : row),
    profiles: state.profiles.map((row) => row === profile ? { ...row,
      gamePlayCounts: { ...row.gamePlayCounts, [delta.profile.gameId]: delta.profile.gamePlayCount }, mostPlayedGameId: delta.profile.mostPlayedGameId,
      preferredGameIds: Array.from(new Set([...row.preferredGameIds, delta.profile.preferredGames.ensureGameId])) } : row) };
}

/** Historical rows are inspected only when their canonical delta actually adds a row. */
export function applyRecordingDelta(state: AppState, delta: RecordingDelta): AppState {
  const entities = applyRecordingEntities(state, delta);
  if (delta.type === 'session.time.purchase') {
    absent(state.timeFeeLogs, delta.timeFee.id); absent(state.tableEvents, delta.tableEvent.id);
    return { ...entities, timeFeeLogs: [...state.timeFeeLogs, delta.timeFee], tableEvents: [...state.tableEvents, delta.tableEvent] };
  }
  const ledger: PlayerLedgerEntry[] = delta.type === 'player.seat' ? delta.ledger : [delta.ledger];
  for (const row of ledger) absent(state.playerLedger, row.id);
  if (delta.type === 'session.buyIn') {
    absent(state.buyIns, delta.buyIn.id);
    return { ...entities, buyIns: [delta.buyIn, ...state.buyIns], playerLedger: [...ledger, ...state.playerLedger] };
  }
  if (delta.buyIn) absent(state.buyIns, delta.buyIn.id);
  if (delta.timeFee) absent(state.timeFeeLogs, delta.timeFee.id);
  return { ...entities, buyIns: delta.buyIn ? [delta.buyIn, ...state.buyIns] : state.buyIns,
    playerLedger: [...ledger, ...state.playerLedger], timeFeeLogs: delta.timeFee ? [...state.timeFeeLogs, delta.timeFee] : state.timeFeeLogs };
}
