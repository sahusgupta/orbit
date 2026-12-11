import type { AppState } from '../../../domain/types';
import { managementCommandProtocol, type ManagementChangeEvent, type ManagementCommandAcknowledgement,
  type ManagementCommandTransport, type MovementCommand } from '../../../domain/managementCommands';
import { moveSession, correctSessionSeat } from '../../../../apps/api/src/shared/managementSessionMovementCommands.mjs';
import { createMovementCanonicalBasis, buildMovePlayerSessionIntent, buildCorrectPlayerSeatIntent } from '../../../application/management/movementIntents';
import { recordingAt, recordingContext, recordingState, recordingStore } from './recordingTestSupport';
import { managementEventFromDelta } from './protocol';

export { recordingAt as movementAt, recordingContext as movementContext, recordingStore as movementStore };
export const movementState = (): AppState => {
  const state = recordingState();
  return { ...state, sessions: [state.sessions[0],
    ...['table-two', 'table-three', 'table-four'].map(id => ({ ...state.sessions[0], id, label: id, seatsFilled: id === 'table-two' ? 99 : 0 }))],
    playerSessions: [state.playerSessions[0], { ...state.playerSessions[0], id: 'session-b', profileId: 'profile-b',
      playerName: 'Synthetic profile-b', tableId: 'table-three', seatNumber: 2 }],
    playerLedger: [{ id: 'retained-ledger', type: 'Check-In', playerName: 'Retained Synthetic', timestamp: new Date(recordingAt).toISOString(),
      note: '保留♠'.repeat(300_000) }] };
};
export function movementCommands(state = movementState()): MovementCommand[] {
  const basis = createMovementCanonicalBasis(state); const account = recordingContext().accountKey;
  return [buildMovePlayerSessionIntent(basis, { playerSessionId: 'session-a', targetTableId: 'table-two', preferredSourceSeat: 1 }, account, 'move-a'),
    buildCorrectPlayerSeatIntent(basis, { playerSessionId: 'session-a', seatNumber: 3 }, account, 'correct-a')];
}
export function movementTransition(state: AppState, command: MovementCommand, milliseconds = recordingAt + 60_000) {
  let ordinal = 0; let clockStep = 0;
  const clock = { createId: () => `${command.operationId}:${++ordinal}`, nowIso: () => new Date(milliseconds + clockStep++).toISOString() };
  const result = command.type === 'session.move' ? moveSession(state, command, clock) : correctSessionSeat(state, command, clock);
  if (!result.ok || 'noop' in result) return result;
  const next: AppState = { ...state, sessions: result.state.sessions, playerSessions: result.state.playerSessions,
    tableEvents: result.state.tableEvents, correctionLog: result.state.correctionLog };
  return { ...result, state: next };
}
export function movementApi(initial = movementState()) {
  let state = initial; let revision = 1; let offline = false; let loseAck = false; let wrongTenant = false; let privacy = false;
  let effects = 0; const sent: MovementCommand[] = []; const cancelled: MovementCommand[] = [];
  const receipts = new Map<string, ManagementCommandAcknowledgement>(); const fingerprints = new Map<string, string>();
  const events: ManagementChangeEvent[] = [];
  const terminal = (command: MovementCommand): ManagementCommandAcknowledgement => {
    const prior = receipts.get(command.operationId);
    if (prior) return { ...prior, duplicate: true };
    const result = movementTransition(state, command);
    let receipt: ManagementCommandAcknowledgement;
    if (!result.ok) receipt = { ok: true, protocol: managementCommandProtocol, accountKey: command.accountKey, operationId: command.operationId,
      status: 'conflict', code: result.code === 'COMMAND_CHECKPOINT_REQUIRED' ? 'COMMAND_ENTITY_CONFLICT' : result.code, revision, duplicate: false };
    else if ('noop' in result) receipt = { ok: true, protocol: managementCommandProtocol, accountKey: command.accountKey,
      operationId: command.operationId, status: 'committed', revision, duplicate: false, noop: true };
    else {
      state = result.state; revision += 1; effects += 1;
      events.push(managementEventFromDelta(revision, command.operationId, result.delta));
      receipt = { ok: true, protocol: managementCommandProtocol, accountKey: command.accountKey,
        operationId: command.operationId, status: 'committed', revision, duplicate: false, delta: result.delta };
    }
    receipts.set(command.operationId, receipt); fingerprints.set(command.operationId, JSON.stringify(command)); return receipt;
  };
  const transport: ManagementCommandTransport = {
    async execute(command) {
      if (command.type !== 'session.move' && command.type !== 'session.seat.correct') throw new Error('Movement fixture accepts only its exact two command types.');
      sent.push(structuredClone(command));
      if (offline) return { ok: false, httpStatus: 0 };
      const prior = fingerprints.get(command.operationId);
      if (prior && prior !== JSON.stringify(command)) return { ok: false, httpStatus: 409, code: 'IDEMPOTENCY_CONFLICT' };
      const receipt = terminal(command);
      if (loseAck) { loseAck = false; return { ok: false, httpStatus: 0 }; }
      if (wrongTenant) { wrongTenant = false; return { ...receipt, accountKey: 'foreign-tenant' }; }
      return receipt;
    },
    async changes(afterRevision) {
      if (offline) return { ok: false, httpStatus: 0 };
      return { ok: true, protocol: 'management-changes-v1', accountKey: recordingContext().accountKey,
        afterRevision, currentRevision: revision, nextRevision: revision, hasMore: false, events: events.filter(event => event.revision > afterRevision) };
    },
    async lookup(operationId) {
      if (offline) return { ok: false, httpStatus: 0 };
      const receipt = receipts.get(operationId);
      if (privacy && receipt?.status === 'committed') return { ok: false, httpStatus: 409, code: 'COMMAND_CHECKPOINT_REQUIRED',
        checkpointRequired: true, operationStatus: 'committed', operationId, revision: receipt.revision };
      return receipt ?? { ok: false, httpStatus: 404 };
    },
    async cancel(command) {
      if (command.type !== 'session.move' && command.type !== 'session.seat.correct') throw new Error('Movement cancellation requires its original envelope.');
      cancelled.push(structuredClone(command)); if (offline) return { ok: false, httpStatus: 0 };
      const prior = receipts.get(command.operationId); if (prior) return { ...prior, duplicate: true };
      const receipt: ManagementCommandAcknowledgement = { ok: true, protocol: managementCommandProtocol, accountKey: command.accountKey,
        operationId: command.operationId, status: 'cancelled', code: 'COMMAND_CANCELLED', revision, duplicate: false };
      receipts.set(command.operationId, receipt); fingerprints.set(command.operationId, JSON.stringify(command)); return receipt;
    }
  };
  return { transport, state: () => state, revision: () => revision, effects: () => effects, sent, cancelled,
    offline: (value: boolean) => { offline = value; }, loseNextAck: () => { loseAck = true; }, wrongNextTenant: () => { wrongTenant = true; },
    privacyReceipts: () => { privacy = true; }, replaceState: (value: AppState) => { state = value; } };
}
