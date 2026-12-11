import { seedState } from '../../../domain/state';
import type { AppState, PlayerProfile } from '../../../domain/types';
import { managementCommandProtocol, type ManagementCommandAcknowledgement, type ManagementCommandContext,
  type ManagementCommandTransport, type ManagementChangeEvent, type RecordingCommand, type RecordingDelta } from '../../../domain/managementCommands';
import { seatProfile } from '../../../../apps/api/src/shared/managementPlayerSeatTransition.mjs';
import { purchaseTime, purchaseBuyIn } from '../../../../apps/api/src/shared/managementRecordingCommandTransitions.mjs';
import { buildSeatProfileIntent, buildTimePurchaseIntent, buildBuyInIntent, createRecordingCanonicalBasis } from '../../../application/management/recordingIntents';
import { getCommandStorageTotals, maximumCommandQueueBytes, maximumPendingCommands, type CommandCipher, type CommandScopeHead, type ManagementCommandBackend } from './storage';
import { managementEventFromDelta } from './protocol';

export const recordingAt = Date.parse('2026-11-04T12:00:00.000Z');
export const recordingContext = (): ManagementCommandContext => ({ accountKey: 'recording-fixture', principalId: 'recording-license\u0000staff@example.test',
  authenticated: true, stableIdentity: true, baselineRevision: 1 });
const profile = (id: string): PlayerProfile => ({ id, name: `Synthetic ${id}`, phone: '', birthday: '', membershipStartDate: '', membershipExpirationDate: '',
  totalTimePlayedHours: 0, lastSessionTimePlayedHours: 0, commonlyPlaysWithProfileIds: [], preferredGameId: 'game-one', preferredGameIds: ['game-one'],
  gamePlayCounts: {}, mostPlayedGameId: '', preferredStakes: '', typicalBuyInMin: 0, typicalBuyInMax: 0, willingnessToMove: false,
  typicalAvailability: '', usualCompanions: [], preferredTags: [], notes: '' });
export const recordingState = (): AppState => ({ ...structuredClone(seedState),
  games: [{ id: 'game-one', name: 'Synthetic game', maxSeats: 8, minInRoomForLikely: 1, minFlexibleForLikely: 2, minTotalForViable: 6 }],
  profiles: [profile('profile-a'), profile('profile-b'), profile('profile-c')], interests: [],
  sessions: [{ id: 'table-one', gameId: 'game-one', label: 'Synthetic table', status: 'Running', seatsFilled: 1, maxSeats: 8,
    timeFeeBased: true, collectionMode: 'Time', tags: [], startedAt: new Date(recordingAt).toISOString() }],
  playerSessions: [{ id: 'session-a', profileId: 'profile-a', playerName: 'Synthetic profile-a', tableId: 'table-one', gameId: 'game-one',
    seatNumber: 1, seatedAt: new Date(recordingAt).toISOString(), timePurchasedMinutes: 60, timeRemainingMinutes: 60,
    lastTimeTickAt: new Date(recordingAt).toISOString(), timeFeeEnabled: true }],
  settings: { ...structuredClone(seedState.settings), defaultHourlyFee: 12,
    pilotAccess: { authorized: true, authorizationCode: 'SYNTHETIC-ONLY', licenseId: 'recording-fixture', activatedAt: '', expiresAt: '2099-12-31' },
    accountLogin: { username: 'staff@example.test', passwordHash: 'synthetic-hash', passwordSalt: 'synthetic-salt', createdAt: '' } } });
export function recordingCommands(state = recordingState()): RecordingCommand[] {
  const basis = createRecordingCanonicalBasis(state); const account = recordingContext().accountKey;
  return [buildSeatProfileIntent(basis, { profileId: 'profile-b', tableId: 'table-one', requestedSeatNumber: 2, initialTimeMinutes: 30, initialBuyIn: 75.25 }, account, 'seat-one'),
    buildTimePurchaseIntent(basis, { playerSessionId: 'session-a', minutes: 30.5 }, account, 'time-one'),
    buildBuyInIntent(basis, { playerSessionId: 'session-a', amount: 50.25, note: 'Synthetic raw note ' }, account, 'buyin-one')];
}
export function recordingTransition(state: AppState, command: RecordingCommand, milliseconds = recordingAt + 60_000) {
  let ordinal = 0;
  const clock = { createId: () => `${command.operationId}:${++ordinal}`, nowMs: () => milliseconds, nowIso: () => new Date(milliseconds).toISOString() };
  const result = command.type === 'player.seat' ? seatProfile(state, command, clock)
    : command.type === 'session.time.purchase' ? purchaseTime(state, command, clock) : purchaseBuyIn(state, command, clock);
  if (!result.ok) return result;
  const next: AppState = { ...state, profiles: result.state.profiles, interests: result.state.interests, sessions: result.state.sessions,
    playerSessions: result.state.playerSessions, buyIns: result.state.buyIns, playerLedger: result.state.playerLedger,
    timeFeeLogs: result.state.timeFeeLogs, tableEvents: result.state.tableEvents };
  return { ok: true as const, state: next, delta: result.delta };
}
export function recordingDelta(command: RecordingCommand, state = recordingState()): RecordingDelta {
  const result = recordingTransition(state, command); if (!result.ok) throw new Error(`Synthetic transition conflict: ${result.code}`); return result.delta;
}
export function recordingStore() {
  const heads = new Map<string, CommandScopeHead>(); const rows = new Map<string, Map<string, CommandCipher>>(); let key: CryptoKey | undefined;
  let quota = false;
  const backend: ManagementCommandBackend = {
    getKey: async () => key, ensureKey: async (candidate) => key ??= candidate,
    head: async (scope) => structuredClone(heads.get(scope)), heads: async () => [...heads].map(([scope, head]) => ({ scope, head: structuredClone(head) })),
    get: async (scope, id) => structuredClone(rows.get(scope)?.get(id)),
    list: async (scope, prefix) => [...rows.get(scope) ?? []].filter(([id]) => !prefix || id.startsWith(prefix)).map(([key, value]) => ({ key, value: structuredClone(value) })),
    commit: async (scope, expected, head, puts, deletes) => {
      if (quota) throw new DOMException('Synthetic command quota.', 'QuotaExceededError');
      const old = heads.get(scope); if ((old?.version ?? null) !== expected) return false;
      const total = getCommandStorageTotals([...heads.values()]);
      if (total.pendingCount - (old?.pendingCount ?? 0) + head.pendingCount > maximumPendingCommands
        || total.byteCount - (old?.byteCount ?? 0) + head.byteCount > maximumCommandQueueBytes) throw new Error('Synthetic queue capacity.');
      const scoped = rows.get(scope) ?? new Map<string, CommandCipher>();
      for (const row of puts) scoped.set(row.key, structuredClone(row.value)); for (const id of deletes) scoped.delete(id);
      rows.set(scope, scoped); heads.set(scope, structuredClone(head)); return true;
    }
  };
  return { backend, rows, heads, quota: (value: boolean) => { quota = value; } };
}
export function recordingApi(initial = recordingState()) {
  let state = initial; let revision = 1; let lostAck = false; let offline = false;
  const receipts = new Map<string, ManagementCommandAcknowledgement>(); const events: ManagementChangeEvent[] = []; const sent: RecordingCommand[] = [];
  const fingerprints = new Map<string, string>(); let effects = 0;
  const transport: ManagementCommandTransport = {
    execute: async (command) => {
      if (command.type === 'waitlist.arrive' || command.type === 'profile.checkIn' || command.type === 'session.move'
        || command.type === 'session.seat.correct') throw new Error('This fixture accepts the original three recording commands only.');
      sent.push(structuredClone(command)); if (offline) return { ok: false, httpStatus: 0 };
      const prior = receipts.get(command.operationId);
      if (prior) return fingerprints.get(command.operationId) === JSON.stringify(command) ? { ...prior, duplicate: true } : { ok: false, httpStatus: 409, code: 'IDEMPOTENCY_CONFLICT' };
      const result = recordingTransition(state, command);
      let receipt: ManagementCommandAcknowledgement;
      if (!result.ok) receipt = { ok: true, protocol: managementCommandProtocol, accountKey: command.accountKey, operationId: command.operationId,
        status: 'conflict', code: result.code === 'COMMAND_CHECKPOINT_REQUIRED' ? 'COMMAND_ENTITY_CONFLICT' : result.code, revision, duplicate: false };
      else {
        state = result.state; revision += 1; effects += 1;
        receipt = { ok: true, protocol: managementCommandProtocol, accountKey: command.accountKey, operationId: command.operationId,
          status: 'committed', revision, duplicate: false, delta: result.delta, publication: { status: 'failed' } };
        events.push(managementEventFromDelta(revision, command.operationId, result.delta));
      }
      receipts.set(command.operationId, receipt); fingerprints.set(command.operationId, JSON.stringify(command));
      if (lostAck) { lostAck = false; return { ok: false, httpStatus: 0 }; } return receipt;
    },
    changes: async (afterRevision, limit) => offline ? { ok: false, httpStatus: 0 } : { ok: true, protocol: 'management-changes-v1', accountKey: recordingContext().accountKey,
      afterRevision, currentRevision: revision, nextRevision: Math.min(revision, afterRevision + limit), hasMore: revision > afterRevision + limit,
      events: events.filter((event) => event.revision > afterRevision).slice(0, limit) },
    lookup: async (operationId) => offline ? { ok: false, httpStatus: 0 } : receipts.get(operationId) ?? { ok: false, httpStatus: 404 },
    cancel: async (command) => {
      const previous = receipts.get(command.operationId); if (previous) return { ...previous, duplicate: true };
      const receipt: ManagementCommandAcknowledgement = { ok: true, protocol: managementCommandProtocol, accountKey: command.accountKey,
        operationId: command.operationId, status: 'cancelled', revision, duplicate: false, code: 'COMMAND_CANCELLED' };
      receipts.set(command.operationId, receipt); fingerprints.set(command.operationId, JSON.stringify(command)); return receipt;
    }
  };
  return { transport, sent, receipts, events, state: () => state, revision: () => revision, effects: () => effects,
    loseAck: () => { lostAck = true; }, offline: (value: boolean) => { offline = value; }, change: (change: (state: AppState) => AppState) => { state = change(state); } };
}
