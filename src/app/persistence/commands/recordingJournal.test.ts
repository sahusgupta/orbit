import { describe, expect, it } from 'vitest';
import { managementCommandProtocol, type ProfileCheckInCommand, type WaitlistArrivalCommand } from '../../../domain/managementCommands';
import { createManagementCommandJournal } from './journal';
import { commandRecord, managementEventFromDelta } from './protocol';
import { recordingCommands, recordingContext, recordingDelta, recordingStore } from './recordingTestSupport';
const originalFiveTypes = ['waitlist.arrive', 'profile.checkIn', 'player.seat', 'session.time.purchase', 'session.buyIn'];

const originalCommands = () => {
  const arrival: WaitlistArrivalCommand = { protocol: managementCommandProtocol, type: 'waitlist.arrive', accountKey: recordingContext().accountKey,
    operationId: 'old-arrival', interestId: 'old-interest', precondition: { status: 'Interested', gameId: 'game-one', timestamp: '2026-11-04T12:00:00Z' } };
  const checkIn: ProfileCheckInCommand = { protocol: managementCommandProtocol, type: 'profile.checkIn', accountKey: arrival.accountKey,
    operationId: 'old-profile', profileId: 'profile-c', precondition: { activeSessionId: null, activeInterest: null } };
  return { arrival, checkIn };
};
async function originalJournal() {
  const store = recordingStore(); const journal = await createManagementCommandJournal({ context: recordingContext(), backend: store.backend });
  const { arrival, checkIn } = originalCommands();
  await journal.enqueue(arrival, { operationId: arrival.operationId, interestId: arrival.interestId, before: { status: arrival.precondition.status, timestamp: arrival.precondition.timestamp },
    delta: { type: 'waitlist.arrive', interestId: arrival.interestId, gameId: arrival.precondition.gameId, status: 'Arrived',
      timestamp: arrival.precondition.timestamp, arrivedAt: arrival.precondition.timestamp, manualEdits: { status: arrival.precondition.timestamp } } });
  await journal.enqueue(checkIn, { operationId: checkIn.operationId, type: 'profile.checkIn', profileId: checkIn.profileId });
  return { journal, store, arrival, checkIn };
}

describe('five-type encrypted journal backward compatibility and recovery', () => {
  it.each(['original-arrival-schema', 'profile-schema'])('restores real AES-GCM %s without changing either original immutable payload', async (schema) => {
    const test = await originalJournal(); const [scope, head] = [...test.store.heads][0]; const key = await test.store.backend.getKey();
    if (!key) throw new Error('Expected the synthetic nonextractable key.'); const encoder = new TextEncoder();
    const metadata = JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: head.metadata.iv,
      additionalData: encoder.encode(`${scope}:metadata`) }, key, head.metadata.ciphertext))) as unknown;
    if (!commandRecord(metadata)) throw new Error('Expected bounded encrypted metadata.');
    if (schema === 'original-arrival-schema') { delete metadata.knownCommandTypes; delete metadata.canonicalFloor; }
    else metadata.knownCommandTypes = ['waitlist.arrive', 'profile.checkIn'];
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(`${scope}:metadata`) }, key, encoder.encode(JSON.stringify(metadata)));
    test.store.heads.set(scope, { ...head, metadata: { iv: iv.buffer, ciphertext }, byteCount: head.byteCount - head.metadata.ciphertext.byteLength + ciphertext.byteLength });
    const restored = await createManagementCommandJournal({ context: recordingContext(), backend: test.store.backend });
    expect((await restored.get(test.arrival.operationId))?.command).toEqual(test.arrival);
    expect((await restored.get(test.checkIn.operationId))?.command).toEqual(test.checkIn);
    expect((await restored.state()).knownCommandTypes).toEqual(schema === 'original-arrival-schema' ? [] : ['waitlist.arrive', 'profile.checkIn']);
    expect((await restored.operations()).map((row) => row.dependencies)).toEqual([[], []]);
  });

  it('exports and atomically imports all five original IDs without trusting imported receipts or exposing credentials', async () => {
    const test = await originalJournal(); const recordings = recordingCommands();
    for (const command of recordings) await test.journal.enqueue(command, command.type === 'player.seat'
      ? { operationId: command.operationId, type: command.type, profileId: command.profileId, tableId: command.tableId }
      : { operationId: command.operationId, type: command.type, playerSessionId: command.playerSessionId });
    const before = await test.journal.operations(); const bundle = await test.journal.exportProtected('synthetic protected recovery phrase');
    for (const value of ['SYNTHETIC-ONLY', 'synthetic-hash', 'synthetic-salt', 'Synthetic raw note', 'recording-fixture', 'session-a']) expect(bundle).not.toContain(value);
    for (const rows of test.store.rows.values()) for (const cipher of rows.values()) {
      expect(new TextDecoder().decode(cipher.ciphertext)).not.toContain('session-a');
    }
    const target = recordingStore(); const restored = await createManagementCommandJournal({ context: recordingContext(), backend: target.backend });
    expect(await restored.importProtected(bundle, 'synthetic protected recovery phrase')).toEqual({ imported: 5, alreadyPresent: 0 });
    expect((await restored.operations()).map((row) => row.command)).toEqual(before.map((row) => row.command));
    expect((await restored.operations()).every((row) => row.state === 'verify-import' && row.needsReceiptVerification && !row.acknowledgement)).toBe(true);
    expect(new Set((await restored.state()).knownCommandTypes)).toEqual(new Set(originalFiveTypes));
    const saved = [...target.heads].map(([scope, head]) => [scope, head.version]); target.quota(true);
    await expect(restored.importProtected(bundle, 'synthetic protected recovery phrase')).rejects.toThrow(); target.quota(false);
    expect([...target.heads].map(([scope, head]) => [scope, head.version])).toEqual(saved);
    const foreign = await createManagementCommandJournal({ context: { ...recordingContext(), accountKey: 'another-venue' }, backend: recordingStore().backend });
    await expect(foreign.importProtected(bundle, 'synthetic protected recovery phrase')).rejects.toMatchObject({ code: 'COMMAND_RECOVERY_IDENTITY' });
    await expect(restored.importProtected(bundle, 'wrong synthetic protected phrase')).rejects.toThrow();
    expect((await restored.state()).pendingCount).toBe(5);
  });

  it('retains five-type routing knowledge after all receipts and proofs are compacted and the process restarts', async () => {
    const test = await originalJournal();
    await test.journal.settle(test.arrival.operationId, 'cancelled'); await test.journal.settle(test.checkIn.operationId, 'cancelled');
    const commands = recordingCommands(); let revision = 1;
    for (const command of commands) {
      await test.journal.enqueue(command, command.type === 'player.seat'
        ? { operationId: command.operationId, type: command.type, profileId: command.profileId, tableId: command.tableId }
        : { operationId: command.operationId, type: command.type, playerSessionId: command.playerSessionId });
      revision += 1; await test.journal.applyEvents([managementEventFromDelta(revision, command.operationId, recordingDelta(command))], revision);
    }
    await test.journal.checkpoint(revision); await test.journal.compactCompletedReceipts();
    const restored = await createManagementCommandJournal({ context: recordingContext(), backend: test.store.backend });
    expect((await restored.state()).pendingCount).toBe(0);
    expect(new Set((await restored.state()).knownCommandTypes)).toEqual(new Set(originalFiveTypes));
    expect(await restored.canonicalChangesSince(1)).toBeNull();
  });
});
