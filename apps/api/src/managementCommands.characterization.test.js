import { createRequire } from 'node:module';
import { beforeEach, describe, expect, it } from 'vitest';

const require = createRequire(__filename);
const store = require('./db/state');
const connection = require('./db/connection');
beforeEach(async () => connection.resetDatabaseForTests());

describe('existing authoritative arrival save characterization', () => {
  it('preserves operational history, server revisions, receipt identity and publication when arrival is represented as state', async () => {
    const timestamp = '2026-11-04T04:00:00.000Z';
    const original = {
      games: [], sessions: [], playerSessions: [], profiles: [],
      interests: [{ id: 'interest-1', gameId: 'holdem', profileId: 'profile-1', playerName: 'Synthetic Player', status: 'Confirmed Coming', timestamp: '2026-11-04T03:00:00.000Z', manualEdits: { notes: '2026-11-04T02:00:00.000Z' } }],
      playerLedger: [{ id: 'retained-ledger', amount: 75, note: 'x'.repeat(2_000_001) }],
      settings: { pilotAccess: { licenseId: 'arrival-characterization' } }
    };
    const saved = await store.saveState(original, { expectedRevision: 0, mutationId: 'before-arrival' });
    const arrived = {
      ...original,
      interests: [{ ...original.interests[0], status: 'Arrived', arrivedAt: timestamp, timestamp, manualEdits: { ...original.interests[0].manualEdits, status: timestamp } }]
    };
    const result = await store.saveState(arrived, { expectedRevision: saved.revision, mutationId: 'arrival' });
    expect(result).toMatchObject({ revision: 2, duplicate: false, publication: { status: 'pending' } });
    await expect(store.saveState(arrived, { expectedRevision: saved.revision, mutationId: 'arrival' })).resolves.toMatchObject({ revision: 2, duplicate: true });
    const canonical = await store.loadState('arrival-characterization');
    expect(canonical.state).toEqual(arrived);
    expect(canonical.state.playerLedger).toEqual(original.playerLedger);
    expect(canonical.state.interests[0].manualEdits).toEqual({ notes: '2026-11-04T02:00:00.000Z', status: timestamp });
  });
});
