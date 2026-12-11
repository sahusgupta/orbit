import { describe, expect, it } from 'vitest';
import { managementChangesProtocol, managementCommandProtocol, type WaitlistArrivalCommand, type WaitlistArrivalDelta } from '../../../domain/managementCommands';
import { decodeChangesPage, decodeCommandAcknowledgement, validateArrivalCommand } from './protocol';

const at = '2026-11-03T12:00:00.000Z';
const command: WaitlistArrivalCommand = { protocol: managementCommandProtocol, accountKey: 'command-fixture', operationId: 'arrival:one',
  type: 'waitlist.arrive', interestId: 'interest-one', precondition: { status: 'Interested', gameId: 'game-one', profileId: 'profile-one', timestamp: at } };
const delta: WaitlistArrivalDelta = { type: 'waitlist.arrive', interestId: command.interestId, gameId: command.precondition.gameId,
  profileId: command.precondition.profileId, status: 'Arrived', arrivedAt: at, timestamp: at, manualEdits: { status: at } };
const acknowledgement = { ok: true, protocol: managementCommandProtocol, accountKey: command.accountKey, operationId: command.operationId,
  status: 'committed', revision: 2, duplicate: false, delta, publication: { status: 'published' } };
const page = { ok: true, protocol: managementChangesProtocol, accountKey: command.accountKey, afterRevision: 1, currentRevision: 2,
  nextRevision: 2, hasMore: false, events: [{ revision: 2, kind: 'waitlist.arrive', operationId: command.operationId, delta }] };

describe('bounded command protocol validation', () => {
  it.each([
    { ...acknowledgement, unrelated: 'Synthetic forbidden extra field' },
    { ...acknowledgement, noop: 'true' },
    { ...acknowledgement, code: 'UNSUPPORTED_COMMITTED_CODE' },
    { ...acknowledgement, publication: { status: 'invented-status' } },
    { ...acknowledgement, status: 'conflict', code: 'COMMAND_ENTITY_CONFLICT' },
    { ...acknowledgement, status: 'cancelled', code: 'COMMAND_CANCELLED' },
    { ...acknowledgement, status: 'conflict', delta: undefined, code: 'unsupported-conflict' },
    { ...acknowledgement, status: 'cancelled', delta: undefined }
  ])('retains intent rather than accepting an unsupported terminal acknowledgement shape %#', (invalid) => {
    expect(decodeCommandAcknowledgement(invalid, command)).toBeNull();
  });

  it.each(['contains whitespace', 'Unicode-♠', 'x'.repeat(129)])('rejects unsupported identifiers before durable enqueue: %s', (id) => {
    expect(validateArrivalCommand({ ...command, interestId: id })).toBe(false);
  });

  it('rejects arbitrary credential-bearing patches from the bounded command schema', () => {
    expect(validateArrivalCommand({ ...command, settings: { authorizationCode: 'SYNTHETIC-RESTRICTED' } })).toBe(false);
    expect(validateArrivalCommand({ ...command, precondition: { ...command.precondition, passwordHash: 'synthetic' } })).toBe(false);
  });

  it('preserves valid feed events while downgrading an older publication observation to unknown', () => {
    const decoded = decodeChangesPage({ ...page, publication: { status: 'published', observedRevision: 1 } }, command.accountKey);
    expect(decoded?.events).toEqual(page.events);
    expect(decoded?.publication).toEqual({ status: 'unknown', observedRevision: 1 });
    expect(decodeChangesPage({ ...page, publication: { status: 'published', observedRevision: -1 } }, command.accountKey)).toBeNull();
    expect(decodeChangesPage({ ...page, publication: { status: 'published', observedRevision: 2, extra: true } }, command.accountKey)).toBeNull();
  });
});
