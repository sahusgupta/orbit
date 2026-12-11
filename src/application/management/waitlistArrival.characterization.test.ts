import { describe, expect, it } from 'vitest';
import { seedState } from '../../domain/state';
import type { AppState, Interest } from '../../domain/types';
import { patchWaitlistInterest } from './waitlistCommands';

const original: Interest = {
  id: 'arrival-target', profileId: 'synthetic-profile', playerName: 'Synthetic Player', gameId: 'synthetic-game',
  status: 'Confirmed Coming', timestamp: '2026-11-03T12:00:00.000Z', interestedAt: '2026-11-03T11:00:00.000Z',
  expectedArrivalTime: '14:00', notes: 'Preserved original note', manualEdits: { interestedAt: '2026-11-03T11:05:00.000Z' }
};
const sourceState = (): AppState => ({ ...structuredClone(seedState),
  interests: [{ ...original }, { ...original, id: 'other-interest' }],
  playerLedger: [{ id: 'retained-history', type: 'Buy-In', playerName: 'Synthetic History', amount: 10,
    timestamp: original.timestamp, note: '♠'.repeat(700000) }]
});

describe('waitlist arrival record characterization before sharing runtime logic', () => {
  it('preserves exact clock order, identity, sibling order, manual edit merge and retained history above 2MB', () => {
    const source = sourceState();
    const values = Array.from({ length: 4 }, (_, index) => `2026-11-03T13:00:0${index}.000Z`);
    let calls = 0;
    const result = patchWaitlistInterest(source, original.id, { status: 'Arrived', notes: 'Reviewed note' }, {
      nowIso: () => {
        const value = values[calls++];
        if (!value) throw new Error('Unexpected clock call');
        return value;
      }
    });
    expect(result.changedInterest).toEqual({ ...original, status: 'Arrived', notes: 'Reviewed note',
      arrivedAt: values[0], timestamp: values[1], manualEdits: { ...original.manualEdits, status: values[2], notes: values[3] } });
    expect(calls).toBe(4);
    expect(result.state.interests.map((interest) => interest.id)).toEqual([original.id, 'other-interest']);
    expect(result.state.interests[1]).toBe(source.interests[1]);
    expect(result.state.playerLedger).toBe(source.playerLedger);
    expect(new TextEncoder().encode(source.playerLedger[0].note).byteLength).toBeGreaterThan(2000000);
    expect(source.interests[0]).toEqual(original);
  });

  it('evaluates the status timestamp even for a missing target without mutating any record', () => {
    const source = sourceState();
    let calls = 0;
    const result = patchWaitlistInterest(source, 'missing', { status: 'Arrived' }, { nowIso: () => { calls += 1; return original.timestamp; } });
    expect(calls).toBe(1);
    expect(result.changedInterest).toBeUndefined();
    expect(result.demandPrompt).toBeNull();
    expect(result.state.interests).toEqual(source.interests);
    expect(result.state.interests[0]).toBe(source.interests[0]);
    expect(result.state.playerLedger).toBe(source.playerLedger);
  });
});
