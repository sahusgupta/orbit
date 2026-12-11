import { describe, expect, it } from 'vitest';
import { managementCommandProtocol, managementCommandTypes, type ManagementCommandAcknowledgement, type RecordingCommand, type RecordingDelta, type WaitlistArrivalCommand, type WaitlistArrivalDelta } from '../../../domain/managementCommands';
import { decodeCommandAcknowledgement, decodeChangesPage, deltaMatchesCommand, managementEventFromDelta, validateManagementCommand, validManagementCommandProjection } from './protocol';
import { decodeRecordingDelta } from './recordingProtocol';
import { recordingCommands, recordingContext, recordingDelta, recordingState } from './recordingTestSupport';

const acknowledgement = (command: RecordingCommand, delta: RecordingDelta): ManagementCommandAcknowledgement => ({ ok: true,
  protocol: managementCommandProtocol, accountKey: command.accountKey, operationId: command.operationId, revision: 2, duplicate: false,
  status: 'committed', delta });

describe('bounded recording command protocol', () => {
  it('rejects a contradictory legacy noop plus delta while preserving both valid original committed shapes', () => {
    const at = '2026-11-04T12:00:00Z';
    const command: WaitlistArrivalCommand = { protocol: managementCommandProtocol, accountKey: 'recording-fixture', operationId: 'legacy-noop', type: 'waitlist.arrive',
      interestId: 'old-interest', precondition: { status: 'Interested', gameId: 'game-one', timestamp: at } };
    const delta: WaitlistArrivalDelta = { type: 'waitlist.arrive', interestId: command.interestId, gameId: command.precondition.gameId, status: 'Arrived',
      timestamp: at, arrivedAt: at, manualEdits: { status: at } };
    const receipt: ManagementCommandAcknowledgement = { ok: true, protocol: managementCommandProtocol, accountKey: command.accountKey,
      operationId: command.operationId, status: 'committed', revision: 2, duplicate: false, delta };
    expect(decodeCommandAcknowledgement(receipt, command)).toEqual(receipt);
    const noop = decodeCommandAcknowledgement({ ...receipt, delta: undefined, noop: true }, command);
    expect(noop).toMatchObject({ noop: true, status: 'committed', revision: 2 }); expect(noop).not.toHaveProperty('delta');
    expect(decodeCommandAcknowledgement({ ...receipt, noop: true }, command)).toBeNull();
  });

  it('requires a primitive arrival precondition enum while preserving the original serialized arrival command', () => {
    const command = { protocol: managementCommandProtocol, accountKey: 'recording-fixture', operationId: 'old-arrival', type: 'waitlist.arrive',
      interestId: 'old-interest', precondition: { status: 'Interested', gameId: 'game-one', timestamp: '2026-11-04T12:00:00Z' } };
    const serialized = JSON.stringify(command); expect(validateManagementCommand(command)).toBe(true);
    expect(validateManagementCommand({ ...command, precondition: { ...command.precondition, status: ['Interested'] } })).toBe(false);
    expect(JSON.stringify(command)).toBe(serialized);
  });
  it('requires a primitive profile interest enum while preserving the original serialized profile command', () => {
    const command = { protocol: managementCommandProtocol, accountKey: 'recording-fixture', operationId: 'old-profile', type: 'profile.checkIn',
      profileId: 'profile-b', precondition: { activeSessionId: null, activeInterest: { id: 'old-interest', gameId: 'game-one', status: 'Arrived', timestamp: '2026-11-04T12:00:00Z' } } };
    const serialized = JSON.stringify(command); expect(validateManagementCommand(command)).toBe(true);
    expect(validateManagementCommand({ ...command, precondition: { ...command.precondition, activeInterest: { ...command.precondition.activeInterest, status: ['Arrived'] } } })).toBe(false);
    expect(JSON.stringify(command)).toBe(serialized);
  });
  it('requires a primitive before-projection enum without changing the old arrival projection format', () => {
    const at = '2026-11-04T12:00:00Z';
    const projection = { operationId: 'old-arrival', interestId: 'old-interest', before: { status: 'Interested', timestamp: at },
      delta: { type: 'waitlist.arrive', interestId: 'old-interest', gameId: 'game-one', status: 'Arrived', timestamp: at, arrivedAt: at, manualEdits: { status: at } } };
    const serialized = JSON.stringify(projection); expect(validManagementCommandProjection(projection)).toBe(true);
    expect(validManagementCommandProjection({ ...projection, before: { ...projection.before, status: ['Interested'] } })).toBe(false);
    expect(JSON.stringify(projection)).toBe(serialized);
  });
  it('rejects an array-coerced terminal conflict code instead of treating it as a verified server receipt', () => {
    const command = recordingCommands()[2]; const delta = recordingDelta(command);
    const receipt = { ...acknowledgement(command, delta), status: 'conflict', delta: undefined, code: 'COMMAND_ENTITY_CONFLICT' };
    expect(decodeCommandAcknowledgement(receipt, command)).toMatchObject({ status: 'conflict', code: 'COMMAND_ENTITY_CONFLICT' });
    expect(decodeCommandAcknowledgement({ ...receipt, code: ['COMMAND_ENTITY_CONFLICT'] }, command)).toBeNull();
  });
  it('rejects an array-coerced publication enum rather than silently dropping malformed publication evidence', () => {
    const command = recordingCommands()[2]; const receipt = { ...acknowledgement(command, recordingDelta(command)), publication: { status: 'published' } };
    expect(decodeCommandAcknowledgement(receipt, command)).toMatchObject({ publication: { status: 'published' } });
    expect(decodeCommandAcknowledgement({ ...receipt, publication: { status: ['published'] } }, command)).toBeNull();
  });

  it.each(recordingCommands().map((command) => [command.type, command] as const))('accepts the actual frozen %s server transition and its exact bound receipt', (_type, command) => {
    const delta = recordingDelta(command);
    expect(validateManagementCommand(command)).toBe(true); expect(decodeRecordingDelta(delta)).toEqual(delta);
    expect(deltaMatchesCommand(delta, command)).toBe(true);
    expect(decodeCommandAcknowledgement(acknowledgement(command, delta), command)).toEqual(acknowledgement(command, delta));
    expect(new TextEncoder().encode(JSON.stringify(command)).byteLength).toBeLessThan(2048);
    expect(decodeRecordingDelta({ ...delta, retainedState: recordingState() })).toBeNull();
  });

  it.each(recordingCommands())('rejects forged authority, wrong tenant/op ACKs and semantic-noop receipts for $type', (command) => {
    const delta = recordingDelta(command); const receipt = acknowledgement(command, delta);
    expect(validateManagementCommand({ ...command, staffRole: 'Owner' })).toBe(false);
    expect(validateManagementCommand({ ...command, clientTimestamp: '2026-11-04T12:00:00Z' })).toBe(false);
    expect(decodeCommandAcknowledgement({ ...receipt, accountKey: 'another-room' }, command)).toBeNull();
    expect(decodeCommandAcknowledgement({ ...receipt, operationId: 'another-operation' }, command)).toBeNull();
    expect(decodeCommandAcknowledgement({ ...receipt, delta: undefined, noop: true }, command)).toBeNull();
    expect(decodeCommandAcknowledgement({ ...receipt, noop: false }, command)).toBeNull();
    expect(decodeCommandAcknowledgement({ ...receipt, status: 'cancelled', delta: undefined, code: 'COMMAND_CANCELLED' }, command))
      .toMatchObject({ status: 'cancelled' });
  });

  it('preserves exact optional timer presence, finite fractions and raw UTF-8 notes without coercing price', () => {
    for (const command of recordingCommands()) {
      if (command.type === 'session.time.purchase') {
        expect(Object.hasOwn(command.precondition.timer, 'timeCreditAppliedMinutes')).toBe(false);
        expect(command.minutes).toBe(30.5);
        expect(validateManagementCommand({ ...command, precondition: { ...command.precondition, timer: { ...command.precondition.timer, timeCreditAppliedMinutes: undefined } } })).toBe(false);
        expect(validateManagementCommand({ ...command, precondition: { ...command.precondition, timer: { ...command.precondition.timer, timeCreditAppliedMinutes: null } } })).toBe(false);
        const delta = recordingDelta(command);
        if (delta.type !== 'session.time.purchase') throw new Error('Expected the matching time delta.');
        const wrongPrice = { ...delta, timeFee: { ...delta.timeFee, amount: delta.timeFee.amount + 1 } };
        expect(decodeRecordingDelta(wrongPrice)).not.toBeNull();
        expect(decodeCommandAcknowledgement(acknowledgement(command, wrongPrice), command)).toBeNull();
      }
      if (command.type === 'session.buyIn') {
        expect(command.amount).toBe(50.25); expect(command.note).toBe('Synthetic raw note ');
        expect(validateManagementCommand({ ...command, note: '♠'.repeat(682) })).toBe(true);
        expect(validateManagementCommand({ ...command, note: '♠'.repeat(683) })).toBe(false);
        expect(validateManagementCommand({ ...command, amount: Infinity })).toBe(false);
      }
    }
  });

  it('bounds complete deltas/events and accepts only the server-recognized requested feed types', () => {
    const command = recordingCommands()[1]; const delta = recordingDelta(command);
    const event = managementEventFromDelta(2, command.operationId, delta);
    const page = { ok: true, protocol: 'management-changes-v1', accountKey: recordingContext().accountKey,
      afterRevision: 1, nextRevision: 2, currentRevision: 2, hasMore: false, events: [event] };
    expect(decodeChangesPage(page, command.accountKey, managementCommandTypes)).not.toBeNull();
    expect(decodeChangesPage(page, command.accountKey, ['waitlist.arrive', 'profile.checkIn'])).toBeNull();
    expect(decodeChangesPage({ ...page, events: [{ ...event, kind: 'session.arbitrary.patch' }] }, command.accountKey)).toBeNull();
    if (delta.type !== 'session.time.purchase') throw new Error('Expected a time delta.');
    const largeName = '♠'.repeat(2000);
    expect(decodeRecordingDelta({ ...delta, timeFee: { ...delta.timeFee, playerName: largeName },
      tableEvent: { ...delta.tableEvent, note: `${delta.timeFee.minutes} minutes added for ${largeName}` } })).toBeNull();
    expect(decodeRecordingDelta({ ...delta, tableEvent: { ...delta.tableEvent, clientStaffName: 'forged' } })).toBeNull();
  });

  it('rejects contradictory seat timer flags and newly-created interest bindings without conflating preparation clocks', () => {
    const command = recordingCommands()[0]; const delta = recordingDelta(command);
    if (delta.type !== 'player.seat' || delta.interest?.mode !== 'created') throw new Error('Expected the created seat fixture.');
    expect(decodeRecordingDelta({ ...delta, playerSession: { ...delta.playerSession, timeFeeEnabled: false } })).toBeNull();
    expect(decodeRecordingDelta({ ...delta, interest: { ...delta.interest, record: { ...delta.interest.record, gameId: 'wrong-game' } } })).toBeNull();
    expect(decodeRecordingDelta({ ...delta, interest: { ...delta.interest, record: { ...delta.interest.record, seatedAt: '2026-11-04T11:00:00Z' } } })).toBeNull();
  });

  it('rejects an array-coerced seat interest status before durable admission, matching the API string enum', () => {
    const command = recordingCommands()[0];
    if (command.type !== 'player.seat') throw new Error('Expected seat.');
    expect(validateManagementCommand({ ...command, precondition: { ...command.precondition, interest: {
      id: 'observed-interest', gameId: command.precondition.tableGameId, status: ['Arrived'], timestamp: '2026-11-04T12:00:00Z'
    } } })).toBe(false);
  });

  it('rejects an array-coerced table status in an otherwise valid actual server seat delta', () => {
    const delta = recordingDelta(recordingCommands()[0]); if (delta.type !== 'player.seat') throw new Error('Expected seat delta.');
    expect(decodeRecordingDelta(delta)).toEqual(delta);
    expect(decodeRecordingDelta({ ...delta, table: { ...delta.table, status: ['Running'] } })).toBeNull();
  });

  it('does not confirm a receipt that drops the original non-null interest target', () => {
    const state = recordingState(); state.interests = [{ id: 'retained-interest', gameId: 'game-one', profileId: 'profile-b', playerName: 'Synthetic profile-b',
      status: 'Interested', timestamp: '2026-11-04T12:00:00Z', interestedAt: '2026-11-04T12:00:00Z', notes: 'Retained operational data' }];
    const command = recordingCommands(state)[0]; const delta = recordingDelta(command, state);
    if (command.type !== 'player.seat' || delta.type !== 'player.seat') throw new Error('Expected seat transition.');
    expect(command.precondition.interest?.id).toBe('retained-interest'); expect(delta.interest?.mode).toBe('updated');
    expect(decodeCommandAcknowledgement(acknowledgement(command, delta), command)).not.toBeNull();
    expect(decodeCommandAcknowledgement(acknowledgement(command, { ...delta, interest: null }), command)).toBeNull();
  });

  it('keeps new intent cost independent of retained ledger/notes and never traverses that history', () => {
    const state = recordingState(); state.profiles[0].notes = '♠'.repeat(700_000);
    state.playerLedger = new Proxy(state.playerLedger, { get(target, key, receiver) {
      if (key === Symbol.iterator || key === 'map' || key === 'some' || key === 'toJSON') throw new Error('Retained ledger traversal is forbidden during intent creation.');
      return Reflect.get(target, key, receiver);
    } });
    const commands = recordingCommands(state);
    expect(commands.every(validateManagementCommand)).toBe(true);
    expect(new TextEncoder().encode(JSON.stringify(commands)).byteLength).toBeLessThan(4096);
  });
});
