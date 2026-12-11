import { describe, expect, it } from 'vitest';
import { seedState } from '../../../domain/state';
import type { AppState, Interest, PlayerProfile } from '../../../domain/types';
import type { ManagementProjectionUpdate, ProfileCheckInDelta } from '../../../domain/managementCommands';
import { projectManagementCommands } from './commandProjection';

const before = '2026-11-04T11:00:00.000Z'; const at = '2026-11-04T12:00:00.000Z';
const profile: PlayerProfile = { id: 'profile-one', name: 'Synthetic Profile', phone: '', birthday: '', membershipStartDate: '', membershipExpirationDate: '',
  totalTimePlayedHours: 0, lastSessionTimePlayedHours: 0, commonlyPlaysWithProfileIds: [], preferredGameId: 'game-one', preferredGameIds: ['game-one'],
  gamePlayCounts: {}, mostPlayedGameId: '', preferredStakes: '', typicalBuyInMin: 0, typicalBuyInMax: 0, willingnessToMove: false,
  typicalAvailability: '', usualCompanions: [], preferredTags: [], notes: '' };
const interest: Interest & { futureCanonicalField: { preserved: boolean } } = { id: 'existing-interest', gameId: 'game-one', profileId: profile.id,
  playerName: 'Preserved former spelling', status: 'Interested', timestamp: before, interestedAt: before,
  notes: '♠'.repeat(30_000), manualEdits: { notes: before, futureManualKey: 'retained'.repeat(20_000) }, futureCanonicalField: { preserved: true } };
const state = (): AppState => ({ ...structuredClone(seedState), profiles: [profile], interests: [interest],
  playerLedger: [{ id: 'retained-history', type: 'Buy-In', playerName: 'Synthetic History', timestamp: before, amount: 250, note: '♠'.repeat(700_000) }] });
const updated = (): ProfileCheckInDelta => ({ type: 'profile.checkIn', profileId: profile.id,
  interest: { mode: 'updated', record: { id: interest.id, profileId: profile.id, gameId: interest.gameId, status: 'Arrived', timestamp: at, arrivedAt: at } },
  ledgerEntry: { id: 'server-ledger', type: 'Check-In', profileId: profile.id, playerName: profile.name, gameId: interest.gameId, timestamp: at, note: 'Checked in at club entry' } });
const update = (patch: Partial<ManagementProjectionUpdate> = {}): ManagementProjectionUpdate => ({ kind: 'recompute', cursor: 1, canonical: [], overlays: [], resets: [], ...patch });

describe('canonical-only profile club entry projection', () => {
  it.each(['canonical arrival', 'provisional arrival', 'profile marker'] as const)('does not traverse retained ledger history for a %s update', (mode) => {
    const original = state();
    const ledger = new Proxy(original.playerLedger, { get(target, property, receiver) {
      if (property === Symbol.iterator || ['length', 'map', 'forEach', 'find', 'filter', 'some'].includes(String(property))) throw new Error('Retained historical ledger traversal is forbidden for this update.');
      return Reflect.get(target, property, receiver);
    } });
    original.playerLedger = ledger;
    const delta = { type: 'waitlist.arrive' as const, interestId: interest.id, profileId: profile.id, gameId: interest.gameId,
      status: 'Arrived' as const, timestamp: at, arrivedAt: at, manualEdits: { status: at } };
    const change: ManagementProjectionUpdate = mode === 'canonical arrival' ? update({ cursor: 2, canonical: [{ revision: 2, delta }] })
      : mode === 'provisional arrival' ? update({ overlays: [{ operationId: 'arrival-one', interestId: interest.id, order: 0,
        before: { status: 'Interested', timestamp: before }, delta }] })
      : update({ overlays: [{ operationId: 'profile-one', type: 'profile.checkIn', profileId: profile.id, order: 0 }] });
    const result = projectManagementCommands({ state: original, revision: 1 }, change);
    expect(result.canonical.playerLedger).toBe(ledger); expect(result.visible.playerLedger).toBe(ledger);
  });

  it('shows only a pending profile marker before confirmation and never fabricates an arrival, ledger entry or club presence', () => {
    const original = state(); const result = projectManagementCommands({ state: original, revision: 1 }, update({ overlays: [
      { operationId: 'pending-checkin', type: 'profile.checkIn', profileId: profile.id, order: 0 }
    ] }));
    expect(result.canonical).toBe(original); expect(result.visible).toBe(original);
    expect(result.pendingProfileIds).toEqual(new Set([profile.id])); expect(result.pendingInterestIds.size).toBe(0);
    expect(result.visible.interests[0].status).toBe('Interested'); expect(result.visible.playerLedger).toBe(original.playerLedger);
  });

  it('merges only changed typed fields while retaining huge notes/manual edits, unknown canonical fields and history references', () => {
    const original = state(); const delta = updated();
    const result = projectManagementCommands({ state: original, revision: 1 }, update({ cursor: 2, canonical: [{ revision: 2, operationId: 'checkin-one', delta }] }));
    expect(new TextEncoder().encode(JSON.stringify(delta)).length).toBeLessThan(8192);
    expect(result.canonical.interests[0]).toEqual({ ...interest, status: 'Arrived', timestamp: at, arrivedAt: at });
    expect(result.canonical.interests[0].manualEdits).toBe(interest.manualEdits);
    expect(Reflect.get(result.canonical.interests[0], 'futureCanonicalField')).toBe(interest.futureCanonicalField);
    expect(result.canonical.playerLedger[0]).toEqual(delta.ledgerEntry); expect(result.canonical.playerLedger[1]).toBe(original.playerLedger[0]);
    expect(result.canonical.profiles).toBe(original.profiles); expect(result.canonical.playerSessions).toBe(original.playerSessions);
    expect(interest.status).toBe('Interested'); expect(interest.arrivedAt).toBeUndefined();
  });

  it('applies created server IDs before subsequent arrival events and preserves stable-ledger deduplication', () => {
    const original = { ...state(), interests: [] }; const delta = updated();
    delta.interest = { mode: 'created', record: { id: 'created-interest', profileId: profile.id, playerName: profile.name, gameId: 'game-one',
      status: 'Arrived', timestamp: at, interestedAt: at, arrivedAt: at, notes: 'Checked in at club entry' } };
    const result = projectManagementCommands({ state: original, revision: 1 }, update({ cursor: 3, canonical: [
      { revision: 2, delta }, { revision: 3, delta: { type: 'waitlist.arrive', interestId: 'created-interest', profileId: profile.id,
        gameId: 'game-one', status: 'Arrived', timestamp: at, arrivedAt: at, manualEdits: { status: at } } }
    ] }));
    expect(result.canonical.interests.map((row) => row.id)).toEqual(['created-interest']);
    expect(result.canonical.playerLedger.map((row) => row.id)).toEqual(['server-ledger', 'retained-history']);
    const duplicate = projectManagementCommands({ state: result.canonical, revision: 3 }, update({ cursor: 3, canonical: [{ revision: 2, delta }] }));
    expect(duplicate.canonical).toBe(result.canonical); expect(duplicate.canonical.playerLedger).toHaveLength(2);
  });

  it.each(['ledger-identity', 'profile-identity', 'game-identity', 'retained-note', 'retained-date'] as const)('rejects %s contradictions without partial effects', (mode) => {
    const original = state(); const delta = updated();
    if (mode === 'ledger-identity') original.playerLedger = [{ ...delta.ledgerEntry, type: 'Buy-In', amount: 100 }, ...original.playerLedger];
    if (mode === 'profile-identity') delta.profileId = 'another-profile';
    if (mode === 'game-identity') delta.interest.record.gameId = 'another-game';
    if (mode === 'retained-note') delta.interest = { mode: 'updated', record: { ...delta.interest.record, notes: 'Checked in at club entry' } };
    if (mode === 'retained-date') delta.interest = { mode: 'updated', record: { ...delta.interest.record, interestedAt: at } };
    const ledger = original.playerLedger; const originalInterest = original.interests[0];
    expect(() => projectManagementCommands({ state: original, revision: 1 }, update({ cursor: 2, canonical: [{ revision: 2, delta }] }))).toThrow();
    expect(original.playerLedger).toBe(ledger); expect(original.interests[0]).toBe(originalInterest); expect(originalInterest.status).toBe('Interested');
  });
});
