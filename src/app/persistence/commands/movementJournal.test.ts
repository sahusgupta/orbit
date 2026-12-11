import { describe, expect, it, vi } from 'vitest';
import { managementCommandProtocol, managementCommandTypes, type ManagementCommand, type ProfileCheckInCommand, type WaitlistArrivalCommand } from '../../../domain/managementCommands';
import { buildCorrectPlayerSeatIntent, buildMovePlayerSessionIntent, createMovementCanonicalBasis } from '../../../application/management/movementIntents';
import { createManagementCommandJournal } from './journal';
import { commandRecord, type ManagementCommandProjectionInput } from './protocol';
import { recordingCommands } from './recordingTestSupport';
import { movementCommands, movementContext, movementState, movementStore } from './movementTestSupport';

vi.hoisted(() => { process.env.NODE_ENV = 'test'; process.env.ORBIT_FIRESTORE_MEMORY = 'true'; process.env.VITE_ENABLE_FIREBASE_SYNC = 'false'; });
const marker = (command: ManagementCommand): ManagementCommandProjectionInput => {
  if (command.type === 'waitlist.arrive') return { operationId: command.operationId, interestId: command.interestId,
    before: { status: command.precondition.status, timestamp: command.precondition.timestamp },
    delta: { type: 'waitlist.arrive', interestId: command.interestId, gameId: command.precondition.gameId, profileId: command.precondition.profileId,
      status: 'Arrived', arrivedAt: command.precondition.timestamp, timestamp: command.precondition.timestamp, manualEdits: { status: command.precondition.timestamp } } };
  if (command.type === 'profile.checkIn') return { operationId: command.operationId, type: command.type, profileId: command.profileId };
  return command.type === 'player.seat' ? { operationId: command.operationId, type: command.type, profileId: command.profileId, tableId: command.tableId }
    : { operationId: command.operationId, type: command.type, playerSessionId: command.playerSessionId };
};
const originalFive = (): ManagementCommand[] => {
  const arrival: WaitlistArrivalCommand = { protocol: managementCommandProtocol, type: 'waitlist.arrive', accountKey: movementContext().accountKey,
    operationId: 'old-arrival', interestId: 'old-interest', precondition: { status: 'Interested', gameId: 'game-one', timestamp: '2026-11-04T12:00:00Z' } };
  const profile: ProfileCheckInCommand = { protocol: managementCommandProtocol, type: 'profile.checkIn', accountKey: arrival.accountKey,
    operationId: 'old-profile', profileId: 'profile-c', precondition: { activeSessionId: null, activeInterest: null } };
  return [arrival, profile, ...recordingCommands()];
};
const allSeven = (): ManagementCommand[] => {
  const raw = movementState();
  raw.playerSessions.push({ ...raw.playerSessions[1], id: 'session-c', profileId: 'moving-independent', tableId: 'table-three' },
    { ...raw.playerSessions[1], id: 'session-d', profileId: 'correct-independent', tableId: 'table-four' });
  const basis = createMovementCanonicalBasis(raw); const account = movementContext().accountKey;
  return [...originalFive(), buildMovePlayerSessionIntent(basis, { playerSessionId: 'session-c', targetTableId: 'table-two', preferredSourceSeat: 2 }, account, 'move-independent'),
    buildCorrectPlayerSeatIntent(basis, { playerSessionId: 'session-d', seatNumber: 3 }, account, 'correct-independent')];
};

describe('seven-type protected journal continuity and atomic intent markers', () => {
  it('reopens the encrypted original five-type metadata and immutable payloads without learning unsupported movement use', async () => {
    const store = movementStore(); const journal = await createManagementCommandJournal({ context: movementContext(), backend: store.backend });
    const commands = originalFive(); for (const command of commands) await journal.enqueue(command, marker(command));
    const [scope, head] = [...store.heads][0]; const key = await store.backend.getKey();
    if (!key) throw new Error('Expected nonextractable synthetic key.');
    const encoder = new TextEncoder(); const metadata: unknown = JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM',
      iv: head.metadata.iv, additionalData: encoder.encode(`${scope}:metadata`) }, key, head.metadata.ciphertext)));
    if (!commandRecord(metadata)) throw new Error('Expected bounded encrypted metadata.');
    metadata.knownCommandTypes = commands.map(command => command.type);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(`${scope}:metadata`) }, key, encoder.encode(JSON.stringify(metadata)));
    store.heads.set(scope, { ...head, metadata: { iv: iv.buffer, ciphertext }, byteCount: head.byteCount - head.metadata.ciphertext.byteLength + ciphertext.byteLength });
    const restored = await createManagementCommandJournal({ context: movementContext(), backend: store.backend });
    expect((await restored.operations()).map(row => row.command)).toEqual(commands);
    expect((await restored.state()).knownCommandTypes).toEqual(commands.map(command => command.type));
    expect((await restored.state()).knownCommandTypes).not.toContain('session.move');
  });

  it('atomically encrypts seven exact intents and exports/imports them without credentials, history or trusted imported receipts', async () => {
    const store = movementStore(); const journal = await createManagementCommandJournal({ context: movementContext(), backend: store.backend });
    const commands = allSeven(); for (const command of commands) await journal.enqueue(command, marker(command));
    expect(new Set((await journal.state()).knownCommandTypes)).toEqual(new Set(managementCommandTypes));
    const bundle = await journal.exportProtected('synthetic movement recovery phrase');
    for (const raw of ['SYNTHETIC-ONLY', 'synthetic-hash', 'synthetic-salt', '保留', 'session-a', 'move-independent']) expect(bundle).not.toContain(raw);
    const target = movementStore(); const restored = await createManagementCommandJournal({ context: movementContext(), backend: target.backend });
    expect(await restored.importProtected(bundle, 'synthetic movement recovery phrase')).toEqual({ imported: 7, alreadyPresent: 0 });
    const recovered = await restored.operations(); expect(recovered.map(row => row.command)).toEqual(commands);
    expect(recovered.every(row => row.needsReceiptVerification && row.state === 'verify-import' && !row.acknowledgement)).toBe(true);
    expect((await restored.state()).pendingCount).toBe(7);
    const foreign = await createManagementCommandJournal({ context: { ...movementContext(), principalId: 'other-original-account' }, backend: movementStore().backend });
    await expect(foreign.importProtected(bundle, 'synthetic movement recovery phrase')).rejects.toMatchObject({ code: 'COMMAND_RECOVERY_IDENTITY' });
    expect((await foreign.state()).pendingCount).toBe(0);
  });

  it('retains exact pending movement IDs/projections across restart and fails quota before any queued claim', async () => {
    const store = movementStore(); const journal = await createManagementCommandJournal({ context: movementContext(), backend: store.backend });
    const command = movementCommands()[0]; store.quota(true);
    await expect(journal.enqueue(command, marker(command))).rejects.toThrow(); store.quota(false);
    expect(await journal.operations()).toEqual([]); expect((await journal.state()).pendingCount).toBe(0);
    await journal.enqueue(command, marker(command));
    const restored = await createManagementCommandJournal({ context: movementContext(), backend: store.backend });
    expect((await restored.get(command.operationId))?.command).toEqual(command);
    expect((await restored.get(command.operationId))?.projection).toEqual({ ...marker(command), order: 0 });
    expect((await restored.state()).pendingCount).toBe(1);
  });

  it('orders shared table allocation dependencies and rejects a second immutable action for the same retained session', async () => {
    const store = movementStore(); const journal = await createManagementCommandJournal({ context: movementContext(), backend: store.backend });
    const state = movementState(); const basis = createMovementCanonicalBasis(state);
    const first = buildMovePlayerSessionIntent(basis, { playerSessionId: 'session-a', targetTableId: 'table-two', preferredSourceSeat: 1 }, movementContext().accountKey, 'first-move');
    const second = buildMovePlayerSessionIntent(basis, { playerSessionId: 'session-b', targetTableId: 'table-two', preferredSourceSeat: 2 }, movementContext().accountKey, 'second-move');
    await journal.enqueue(first, marker(first)); const retained = await journal.enqueue(second, marker(second));
    expect(retained.dependencies).toEqual([first.operationId]);
    const correction = buildCorrectPlayerSeatIntent(basis, { playerSessionId: 'session-a', seatNumber: 4 }, movementContext().accountKey, 'overlapping-correction');
    await expect(journal.enqueue(correction, marker(correction))).rejects.toMatchObject({ code: 'COMMAND_ENTITY_PENDING' });
    expect((await journal.state()).pendingCount).toBe(2);
    expect((await journal.get(first.operationId))?.command).toEqual(first);
  });
});
