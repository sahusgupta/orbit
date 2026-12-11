import { describe, expect, it } from 'vitest';
import { managementChangesProtocol, managementCommandProtocol, type ProfileCheckInCommand, type ProfileCheckInDelta } from '../../../domain/managementCommands';
import { decodeChangesPage, decodeCommandAcknowledgement, decodeProfileCheckInDelta, validateProfileCheckInCommand } from './protocol';

const at = '2026-11-04T12:00:00.000Z';
const command: ProfileCheckInCommand = { protocol: managementCommandProtocol, accountKey: 'profile-fixture', operationId: 'checkin-one',
  type: 'profile.checkIn', profileId: 'profile-one', precondition: { activeSessionId: null, activeInterest: null } };
const delta: ProfileCheckInDelta = { type: 'profile.checkIn', profileId: command.profileId,
  interest: { mode: 'created', record: { id: 'new-interest', profileId: command.profileId, playerName: 'Synthetic', gameId: 'game-one',
    status: 'Arrived', timestamp: at, interestedAt: at, arrivedAt: at, notes: 'Checked in at club entry' } },
  ledgerEntry: { id: 'new-ledger', type: 'Check-In', profileId: command.profileId, playerName: 'Synthetic', gameId: 'game-one', timestamp: at, note: 'Checked in at club entry' } };
const ack = { ok: true, protocol: managementCommandProtocol, accountKey: command.accountKey, operationId: command.operationId,
  status: 'committed', revision: 2, duplicate: false, delta };

describe('exact online profile check-in protocol', () => {
  it('accepts only the bounded identity/precondition command and rejects authority, clock or credential-bearing patches', () => {
    expect(validateProfileCheckInCommand(command)).toBe(true);
    for (const invalid of [
      { ...command, authorizationCode: 'SYNTHETIC-RESTRICTED' }, { ...command, clientTimestamp: at },
      { ...command, staffAuthority: true }, { ...command, gameId: 'game-choice' },
      { ...command, precondition: { ...command.precondition, activeSessionId: 'active-session' } },
      { ...command, precondition: { ...command.precondition, profileUpdatedAt: at } },
      { ...command, precondition: { activeSessionId: null, activeInterest: { id: 'interest', gameId: 'game', status: 'Removed', timestamp: at } } }
    ]) expect(validateProfileCheckInCommand(invalid)).toBe(false);
  });

  it('binds strict committed deltas to venue, operation, profile and the selected canonical relationship', () => {
    expect(decodeCommandAcknowledgement(ack, command)?.delta).toEqual(delta);
    expect(decodeCommandAcknowledgement({ ...ack, accountKey: 'other-venue' }, command)).toBeNull();
    expect(decodeCommandAcknowledgement({ ...ack, operationId: 'other-operation' }, command)).toBeNull();
    expect(decodeCommandAcknowledgement({ ...ack, delta: { ...delta, profileId: 'other-profile' } }, command)).toBeNull();
    const updated: ProfileCheckInDelta = { ...delta, interest: { mode: 'updated', record: {
      id: 'existing-interest', profileId: command.profileId, gameId: 'game-one', status: 'Arrived', timestamp: at, arrivedAt: at } } };
    expect(decodeCommandAcknowledgement({ ...ack, delta: updated }, command)).toBeNull();
    const expected: ProfileCheckInCommand = { ...command, precondition: { activeSessionId: null,
      activeInterest: { id: 'existing-interest', gameId: 'game-one', status: 'Interested', timestamp: at } } };
    expect(decodeCommandAcknowledgement({ ...ack, delta: updated }, expected)?.delta).toEqual(updated);
    expect(decodeCommandAcknowledgement(ack, expected)).toBeNull();
  });

  it('rejects financial effects, old unchanged notes/manual edits, unknown fields and inconsistent generated identities', () => {
    const updated = { ...delta, interest: { mode: 'updated', record: { id: 'existing-interest', profileId: command.profileId,
      gameId: 'game-one', status: 'Arrived', timestamp: at } } };
    for (const invalid of [
      { ...delta, ledgerEntry: { ...delta.ledgerEntry, amount: 100 } },
      { ...delta, ledgerEntry: { ...delta.ledgerEntry, type: 'Buy-In' } },
      { ...delta, ledgerEntry: { ...delta.ledgerEntry, gameId: 'other-game' } },
      { ...delta, ledgerEntry: { ...delta.ledgerEntry, timestamp: '2026-11-04T13:00:00.000Z' } },
      { ...updated, interest: { mode: 'updated', record: { ...updated.interest.record, notes: 'Preserved unchanged historical note' } } },
      { ...updated, interest: { mode: 'updated', record: { ...updated.interest.record, manualEdits: { notes: at } } } },
      { ...updated, interest: { mode: 'updated', record: { ...updated.interest.record, playerName: 'Existing name' } } }
    ]) expect(decodeProfileCheckInDelta(invalid)).toBeNull();
  });

  it('recognizes a semantic noop without a business delta and validates typed feed events within the same page budget', () => {
    expect(decodeCommandAcknowledgement({ ...ack, delta: undefined, noop: true }, command)).toMatchObject({ noop: true });
    expect(decodeCommandAcknowledgement({ ...ack, delta: undefined }, command)).toBeNull();
    const page = { ok: true, protocol: managementChangesProtocol, accountKey: command.accountKey, afterRevision: 1,
      currentRevision: 2, nextRevision: 2, hasMore: false, events: [{ revision: 2, kind: 'profile.checkIn', operationId: command.operationId, delta }] };
    expect(decodeChangesPage(page, command.accountKey)?.events).toEqual(page.events);
    expect(decodeChangesPage({ ...page, events: [{ ...page.events[0], kind: 'waitlist.arrive' }] }, command.accountKey)).toBeNull();
  });
});
