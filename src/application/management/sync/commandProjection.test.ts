import { describe, expect, it } from 'vitest';
import { seedState } from '../../../domain/state';
import type { AppState, Interest } from '../../../domain/types';
import type { ArrivalCommandProjection, ManagementProjectionUpdate, WaitlistArrivalDelta } from '../../../domain/managementCommands';
import { projectManagementCommands } from './commandProjection';

const before: Interest = { id: 'interest-a', gameId: 'game', profileId: 'profile', playerName: 'Synthetic', status: 'Interested',
  timestamp: '2026-11-03T12:00:00.000Z', interestedAt: '2026-11-03T12:00:00.000Z', notes: 'Preserved note', manualEdits: { notes: '2026-11-03T11:00:00.000Z' } };
const at = '2026-11-03T13:00:00.000Z';
const delta = (id = before.id): WaitlistArrivalDelta => ({ type: 'waitlist.arrive', interestId: id, gameId: before.gameId,
  profileId: before.profileId, status: 'Arrived', arrivedAt: at, timestamp: at, manualEdits: { status: at } });
const state = (): AppState => ({ ...structuredClone(seedState), interests: [structuredClone(before), { ...before, id: 'interest-b' }],
  playerLedger: [{ id: 'history', type: 'Buy-In', playerName: 'Synthetic History', timestamp: at, note: '♠'.repeat(700000) }] });
const overlay = (id = before.id): ArrivalCommandProjection => ({ operationId: `operation-${id}`, interestId: id,
  before: { status: 'Interested', timestamp: before.timestamp }, delta: delta(id), order: 1 });
const update = (patch: Partial<ManagementProjectionUpdate> = {}): ManagementProjectionUpdate =>
  ({ kind: 'recompute', cursor: 10, canonical: [], overlays: [], resets: [], ...patch });

describe('bounded management command projection', () => {
  it('applies ordered canonical changes and provisional overlays without replacing retained history or unrelated fields', () => {
    const source = state();
    const result = projectManagementCommands({ state: source, revision: 10 }, update({ cursor: 11,
      canonical: [{ revision: 11, operationId: 'committed-a', delta: delta() }], overlays: [overlay('interest-b')] }));
    expect(result.canonical.interests[0]).toEqual({ ...before, status: 'Arrived', arrivedAt: at, timestamp: at,
      manualEdits: { ...before.manualEdits, status: at } });
    expect(result.canonical.interests[1].status).toBe('Interested');
    expect(result.visible.interests.map((interest) => interest.status)).toEqual(['Arrived', 'Arrived']);
    expect(result.pendingInterestIds).toEqual(new Set(['interest-b']));
    expect(result.visible.playerLedger).toBe(source.playerLedger);
    expect(result.visible.profiles).toBe(source.profiles);
    expect(source.interests[0]).toEqual(before);
  });

  it('removes a resolved overlay by restoring the clean canonical record, including absent timestamps and existing manual edits', () => {
    const source = state();
    const first = projectManagementCommands({ state: source, revision: 10 }, update({ overlays: [overlay()] }));
    expect(first.visible.interests[0].status).toBe('Arrived');
    expect(first.canonical).toBe(source);
    const resolved = projectManagementCommands({ state: first.canonical, revision: first.revision }, update({ resets: [overlay()] }));
    expect(resolved.visible).toBe(source);
    expect(resolved.visible.interests[0]).not.toHaveProperty('arrivedAt');
    expect(resolved.visible.interests[0].manualEdits).toEqual(before.manualEdits);
    expect(resolved.pendingInterestIds.size).toBe(0);
  });

  it('deduplicates delivered revisions and retains a known canonical arrival time for a provisional duplicate', () => {
    const source = state();
    const first = projectManagementCommands({ state: source, revision: 10 }, update({ cursor: 11, canonical: [{ revision: 11, delta: delta() }] }));
    const queued = overlay();
    queued.delta = { ...queued.delta, arrivedAt: '2026-11-03T14:00:00.000Z' };
    const second = projectManagementCommands({ state: first.canonical, revision: 11 }, update({ cursor: 11,
      canonical: [{ revision: 11, delta: delta() }], overlays: [queued, queued] }));
    expect(second.visible.interests[0].arrivedAt).toBe(at);
    expect(second.pendingInterestIds.size).toBe(1);
    expect(second.revision).toBe(11);
  });

  it.each(['gap', 'cursor', 'identity', 'scarce-resource'] as const)('rejects %s without altering the canonical or historical data', (mode) => {
    const source = state();
    const change = delta();
    let input = update({ cursor: 11, canonical: [{ revision: 11, delta: change }] });
    if (mode === 'gap') input = update({ cursor: 12, canonical: [{ revision: 12, delta: change }] });
    if (mode === 'cursor') input.cursor = 12;
    if (mode === 'identity') change.profileId = 'another-profile';
    if (mode === 'scarce-resource') { source.interests[0].status = 'Seated'; input = update({ overlays: [overlay()] }); }
    const retained = source.playerLedger;
    expect(() => projectManagementCommands({ state: source, revision: 10 }, input)).toThrow();
    expect(source.playerLedger).toBe(retained);
    expect(source.interests[0].arrivedAt).toBeUndefined();
  });
  it('identifies the retained operation requiring reconciliation and rejects duplicate entity IDs', () => {
    const source = state();
    source.interests.push({ ...source.interests[0], notes: 'A distinct duplicate record must survive' });
    try {
      projectManagementCommands({ state: source, revision: 10 }, update({ overlays: [overlay()] }));
      throw new Error('Ambiguous identity should fail');
    } catch (error) {
      expect(error).toMatchObject({ code: 'COMMAND_ENTITY_CHANGED', operationId: overlay().operationId });
    }
    expect(source.interests).toHaveLength(3);
    expect(source.interests[2].notes).toBe('A distinct duplicate record must survive');
  });
  it('projects a full pending queue over a busy venue while preserving every history and sibling record', () => {
    const source = state();
    source.interests = Array.from({ length: 5000 }, (_, index) => ({ ...before, id: `interest-${index}` }));
    const overlays = Array.from({ length: 1000 }, (_, index) => overlay(`interest-${index}`));
    const result = projectManagementCommands({ state: source, revision: 10 }, update({ overlays }));
    expect(result.pendingInterestIds.size).toBe(1000);
    expect(result.visible.interests.filter((interest) => interest.status === 'Arrived')).toHaveLength(1000);
    expect(result.visible.interests).toHaveLength(5000);
    expect(result.visible.interests[1000]).toBe(source.interests[1000]);
    expect(result.visible.playerLedger).toBe(source.playerLedger);
    expect(source.interests.every((interest) => interest.status === 'Interested')).toBe(true);
  });
});
