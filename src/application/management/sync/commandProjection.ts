import type { AppState, Interest, PlayerLedgerEntry } from '../../../domain/types';
import type { ManagementProjectionUpdate, ProfileCheckInDelta, WaitlistArrivalDelta } from '../../../domain/managementCommands';
import { applyRecordingDelta, RecordingProjectionError } from './recordingProjection';
import { applyMovementDelta, MovementProjectionError } from './movementProjection';

export class ManagementProjectionError extends Error {
  constructor(public readonly code: 'COMMAND_FEED_GAP' | 'COMMAND_ENTITY_CHANGED', message: string, public readonly operationId?: string) {
    super(message); this.name = 'ManagementProjectionError';
  }
}
const entityChanged = (): never => {
  throw new ManagementProjectionError('COMMAND_ENTITY_CHANGED', 'The canonical entity changed. Recover the current room before reconciling this retained operation.');
};
function applyArrivalDelta(interest: Interest, delta: WaitlistArrivalDelta, provisional: boolean): Interest {
  if (interest.gameId !== delta.gameId || interest.profileId !== delta.profileId) return entityChanged();
  if (provisional && interest.status === 'Arrived') return interest;
  if (provisional && interest.status !== 'Interested' && interest.status !== 'Confirmed Coming') return entityChanged();
  return { ...interest, status: 'Arrived', arrivedAt: delta.arrivedAt, timestamp: delta.timestamp,
    manualEdits: { ...interest.manualEdits, ...delta.manualEdits } };
}
function applyProfileInterest(interest: Interest, delta: ProfileCheckInDelta): Interest {
  const patch = delta.interest.record;
  if (delta.interest.mode !== 'updated' || interest.id !== patch.id || interest.gameId !== patch.gameId
    || (interest.profileId !== undefined && interest.profileId !== delta.profileId)
    || (interest.status !== 'Interested' && interest.status !== 'Confirmed Coming')) return entityChanged();
  if ((patch.interestedAt !== undefined && interest.interestedAt != null && interest.interestedAt !== patch.interestedAt)
    || (patch.arrivedAt !== undefined && interest.arrivedAt != null && interest.arrivedAt !== patch.arrivedAt)
    || (patch.notes !== undefined && interest.notes && interest.notes !== patch.notes)) return entityChanged();
  return { ...interest, ...patch };
}
const sameLedgerEntry = (existing: PlayerLedgerEntry, incoming: ProfileCheckInDelta['ledgerEntry']) => existing.id === incoming.id
  && existing.type === incoming.type && existing.profileId === incoming.profileId && existing.playerName === incoming.playerName
  && existing.gameId === incoming.gameId && existing.timestamp === incoming.timestamp && existing.note === incoming.note
  && existing.amount === undefined && existing.tableId === undefined;

/** Canonical effects are ordered; profile markers never create business data. */
export function projectManagementCommands(
  baseline: { state: AppState; revision: number }, update: ManagementProjectionUpdate
): { canonical: AppState; visible: AppState; revision: number; pendingInterestIds: Set<string>; pendingProfileIds: Set<string> } {
  let revision = baseline.revision;
  let working = baseline.state;
  let interests = new Map<string, Interest | null>();
  const indexInterests = () => {
    interests = new Map();
    for (const interest of working.interests) interests.set(interest.id, interests.has(interest.id) ? null : interest);
  };
  indexInterests();
  let profiles: Map<string, AppState['profiles'][number] | null> | undefined;
  const profileFor = (id: string) => {
    if (!profiles) {
      profiles = new Map();
      for (const profile of working.profiles) profiles.set(profile.id, profiles.has(profile.id) ? null : profile);
    }
    return profiles.get(id);
  };
  let ledgers: Map<string, PlayerLedgerEntry | null> | undefined;
  const ledgerIndex = () => {
    if (!ledgers) {
      ledgers = new Map();
      for (const entry of working.playerLedger) ledgers.set(entry.id, ledgers.has(entry.id) ? null : entry);
    }
    return ledgers;
  };
  const changes = new Map<string, Interest>(); const created: string[] = []; const newLedger: PlayerLedgerEntry[] = [];
  const interestFor = (id: string) => { const row = interests.get(id); return row ?? entityChanged(); };
  const applyAccumulated = () => {
    if (changes.size || newLedger.length) working = { ...working,
      interests: changes.size ? [...created.map(interestFor), ...working.interests.map((row) => changes.get(row.id) ?? row)] : working.interests,
      playerLedger: newLedger.length ? [...newLedger, ...working.playerLedger] : working.playerLedger };
    changes.clear(); created.length = 0; newLedger.length = 0;
  };
  for (const event of update.canonical) {
    if (event.revision <= revision) continue;
    if (event.revision !== revision + 1) throw new ManagementProjectionError('COMMAND_FEED_GAP', 'Room updates are incomplete. Recover the current checkpoint before continuing.');
    const delta = event.delta;
    if (delta.type === 'waitlist.arrive') {
      const next = applyArrivalDelta(interestFor(delta.interestId), delta, false);
      interests.set(next.id, next); changes.set(next.id, next);
    } else if (delta.type === 'profile.checkIn') {
      const profile = profileFor(delta.profileId);
      if (!profile || delta.ledgerEntry.playerName !== profile.name || delta.interest.record.profileId !== delta.profileId
        || delta.ledgerEntry.profileId !== delta.profileId || delta.ledgerEntry.gameId !== delta.interest.record.gameId
        || delta.ledgerEntry.timestamp !== delta.interest.record.timestamp) return entityChanged();
      const record = delta.interest.record;
      if (delta.interest.mode === 'created') {
        if (interests.has(record.id)) return entityChanged();
        interests.set(record.id, delta.interest.record); changes.set(record.id, delta.interest.record); created.unshift(record.id);
      } else {
        const next = applyProfileInterest(interestFor(record.id), delta);
        interests.set(record.id, next); changes.set(record.id, next);
      }
      const ledgerRecords = ledgerIndex();
      if (ledgerRecords.has(delta.ledgerEntry.id)) {
        const previous = ledgerRecords.get(delta.ledgerEntry.id);
        if (!previous || !sameLedgerEntry(previous, delta.ledgerEntry)) return entityChanged();
      } else {
        ledgerRecords.set(delta.ledgerEntry.id, delta.ledgerEntry); newLedger.unshift(delta.ledgerEntry);
      }
    } else {
      applyAccumulated();
      try { working = delta.type === 'session.move' || delta.type === 'session.seat.correct'
        ? applyMovementDelta(working, delta) : applyRecordingDelta(working, delta); }
      catch (error) { if (error instanceof RecordingProjectionError || error instanceof MovementProjectionError) return entityChanged(); throw error; }
      indexInterests(); profiles = undefined; ledgers = undefined;
    }
    revision = event.revision;
  }
  if (update.cursor !== revision) throw new ManagementProjectionError('COMMAND_FEED_GAP', 'The room cursor does not match the applied updates. Recover its checkpoint.');
  applyAccumulated();
  const canonical = working;
  const overlays = new Map<string, Interest>();
  const pendingInterestIds = new Set<string>(); const pendingProfileIds = new Set<string>();
  const seen = new Map<string, ManagementProjectionUpdate['overlays'][number]>();
  for (const overlay of update.overlays) {
    const previous = seen.get(overlay.operationId);
    if (previous) {
      if (JSON.stringify(previous) !== JSON.stringify(overlay)) throw new ManagementProjectionError('COMMAND_ENTITY_CHANGED', 'A retained operation has inconsistent projections.', overlay.operationId);
      continue;
    }
    seen.set(overlay.operationId, overlay);
    try {
      if ('delta' in overlay) {
        const previous = overlays.get(overlay.interestId) ?? interestFor(overlay.interestId);
        const next = applyArrivalDelta(previous, overlay.delta, true);
        if (next !== previous) overlays.set(overlay.interestId, next);
        pendingInterestIds.add(overlay.interestId);
      } else if (overlay.type === 'profile.checkIn' || overlay.type === 'player.seat') {
        if (!profileFor(overlay.profileId)) return entityChanged();
        pendingProfileIds.add(overlay.profileId);
      } else {
        const matches = canonical.playerSessions.filter((row) => row.id === overlay.playerSessionId);
        if (matches.length !== 1) return entityChanged();
      }
    } catch (error) {
      if (error instanceof ManagementProjectionError) throw new ManagementProjectionError(error.code, error.message, overlay.operationId);
      throw error;
    }
  }
  const visible = overlays.size ? { ...canonical, interests: canonical.interests.map((row) => overlays.get(row.id) ?? row) } : canonical;
  return { canonical, visible, revision, pendingInterestIds, pendingProfileIds };
}
