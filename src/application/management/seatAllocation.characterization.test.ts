import { describe, expect, it, vi } from 'vitest';
import { normalizeState, normalizeTableCap, parsePersistedAppState, seedState } from '../../domain/state';
import type { AppState, PlayerSession } from '../../domain/types';
import { movePlayerToTable } from '../../../apps/api/src/shared/managementSessionMovement.mjs';
import { seatProfile } from '../../../apps/api/src/shared/managementPlayerSeatTransition.mjs';
import { buildPlayerProfile } from './profileCommands';
import { buildSeatProfileIntent, createRecordingCanonicalBasis } from './recordingIntents';
import { createLogicalSeatAllocationState } from '../../../apps/api/src/shared/managementSeatAllocation.mjs';

vi.hoisted(() => {
  process.env.NODE_ENV = 'test'; process.env.ORBIT_FIRESTORE_MEMORY = 'true';
  process.env.ORBIT_API_URL = 'http://127.0.0.1:9'; process.env.VITE_ENABLE_FIREBASE_SYNC = 'false';
});
const at = '2026-11-04T11:00:00.000Z';
const clock = () => ({ nowIso: vi.fn(() => at), nowMs: vi.fn(() => Date.parse(at)), createId: vi.fn(() => 'allocation-effect') });
const row = (id: string, tableId: string, patch: Partial<PlayerSession> = {}): PlayerSession => ({
  id, playerName: id, gameId: 'game-one', tableId, seatedAt: at, ...patch
});
const source = (): AppState => ({ ...structuredClone(seedState),
  games: [{ id: 'game-one', name: '1/2 No Limit Holdem', maxSeats: 8, minInRoomForLikely: 2, minFlexibleForLikely: 2, minTotalForViable: 4 }],
  sessions: ['source', 'target'].map(id => ({ id, gameId: 'game-one', label: id, status: 'Running', seatsFilled: id === 'source' ? 1 : 0,
    maxSeats: 8, tags: [], startedAt: at })),
  playerSessions: [row('moving', 'source', { seatNumber: 1 })] });
const painted = (raw: unknown): AppState => {
  const parsed = parsePersistedAppState(JSON.stringify(raw));
  if (!parsed) throw new Error('Synthetic allocation fixture must decode.');
  return normalizeState(parsed);
};

describe('original logical seat allocation before pure normalizer extraction', () => {
  it.each([
    { value: undefined, capacity: 6 }, { value: -5, capacity: 6 }, { value: 0, capacity: 6 },
    { value: 6, capacity: 6 }, { value: 6.5, capacity: 8 }, { value: 8, capacity: 8 },
    { value: 8.5, capacity: 10 }, { value: 10, capacity: 10 }, { value: 1000, capacity: 10 }
  ])('preserves the existing cap classification for $value', ({ value, capacity }) => {
    expect(normalizeTableCap(value)).toBe(capacity);
  });

  it.each([
    { label: 'game overrides table', gameCap: 8, tableCap: 6, physicalCap: undefined, expected: 8 },
    { label: 'physical minimum', gameCap: 10, tableCap: 10, physicalCap: 6, expected: 6 },
    { label: 'game minimum', gameCap: 6, tableCap: 10, physicalCap: 10, expected: 6 },
    { label: 'fractional game cap', gameCap: 7.5, tableCap: 6, physicalCap: undefined, expected: 8 },
    { label: 'fractional physical cap', gameCap: 10, tableCap: 10, physicalCap: 7, expected: 8 },
    { label: 'small physical cap', gameCap: 10, tableCap: 10, physicalCap: 3, expected: 6 },
    { label: 'missing game cap uses room default', gameCap: undefined, tableCap: 6, physicalCap: undefined, expected: 10 }
  ])('pins the complete capacity pipeline: $label', ({ gameCap, tableCap, physicalCap, expected }) => {
    const raw = source();
    const configured = { ...raw, settings: { ...raw.settings, defaultTableCap: 10 },
      games: raw.games.map(game => ({ ...game, maxSeats: gameCap })),
      sessions: raw.sessions.map(table => ({ ...table, maxSeats: tableCap, ...(physicalCap === undefined ? {} : { physicalTableId: 'physical' }) })),
      physicalTables: physicalCap === undefined ? [] : [{ id: 'physical', label: 'Physical', maxSeats: physicalCap, createdAt: at }] };
    const view = painted(configured);
    expect(view.sessions.map(table => table.maxSeats)).toEqual([expected, expected]);
    expect(createLogicalSeatAllocationState(configured, ['source', 'target']).sessions.map(table => table.maxSeats))
      .toEqual(view.sessions.map(table => table.maxSeats));
    expect(raw.sessions[0].maxSeats).toBe(8);
  });

  it('uses exact legacy game lookup for capacity, including aliases, and defaults an unspecified physical cap to six', () => {
    const raw = source();
    const alias = painted({ ...raw, games: [{ ...raw.games[0], id: '1-2-nlh', maxSeats: 10 }],
      sessions: raw.sessions.map(table => ({ ...table, gameId: 'NLH 1/2', maxSeats: 6 })) });
    expect(alias.sessions.map(table => [table.gameId, table.maxSeats])).toEqual([['1-2-nlh', 10], ['1-2-nlh', 10]]);
    const physical = painted({ ...raw, games: [{ ...raw.games[0], maxSeats: 10 }],
      sessions: raw.sessions.map(table => ({ ...table, physicalTableId: 'physical' })),
      physicalTables: [{ id: 'physical', label: 'Physical', createdAt: at }] });
    expect(physical.sessions[1].maxSeats).toBe(6);
    const noGame = painted({ ...raw, games: [], sessions: raw.sessions.map(table => ({ ...table, maxSeats: 7 })) });
    expect(noGame.sessions[1].maxSeats).toBe(8);
  });

  it.each([undefined, 1.5, 1])('allocates around a raw target seat of %s using stable source order and completed-history exclusion', seatNumber => {
    const raw = source();
    raw.playerSessions.push(row('completed', 'target', { seatNumber: 1, leftAt: at }),
      row('first-target', 'target', { seatNumber: 1 }), row('ambiguous-target', 'target', seatNumber === undefined ? {} : { seatNumber }));
    const view = normalizeState(raw);
    expect(view.playerSessions.map(player => player.seatNumber)).toEqual([1, 1, 1, 2]);
    const result = movePlayerToTable(view, view.playerSessions[0], 'target', clock());
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('Synthetic target must have a free seat.');
    expect(result.seatNumber).toBe(3);
    expect(raw.playerSessions[3].seatNumber).toBe(seatNumber);
    expect(raw.playerSessions[1].leftAt).toBe(at);
    expect(raw.playerSessions[1].seatNumber).toBe(1);
  });

  it('recomputes fallback from current logical target occupancy after another player arrives during admission', () => {
    const raw = source(); raw.playerSessions.push(row('target-unassigned', 'target'));
    const initial = normalizeState(raw);
    const first = movePlayerToTable(initial, initial.playerSessions[0], 'target', clock());
    expect(first.ok).toBe(true);
    if (!first.ok) throw new Error('Initial target choice must exist.');
    expect(first.seatNumber).toBe(2);
    raw.playerSessions.push(row('new-target', 'target', { seatNumber: 2 }));
    const current = normalizeState(raw);
    const result = movePlayerToTable(current, current.playerSessions[0], 'target', clock());
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('Current target fallback must exist.');
    expect(result.seatNumber).toBe(3);
    expect(Object.hasOwn(raw.playerSessions[1], 'seatNumber')).toBe(false);
  });

  it('preserves a completed selected source lifecycle and never lets its historical seat reserve target occupancy', () => {
    const raw = source(); raw.playerSessions[0] = { ...raw.playerSessions[0], seatNumber: 4, leftAt: at };
    raw.playerSessions.push(row('active-target', 'target', { seatNumber: 4 }));
    const before = structuredClone(raw);
    const view = normalizeState(raw);
    const result = movePlayerToTable(view, view.playerSessions[0], 'target', clock());
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('Existing closed-source behavior must remain representable.');
    expect(result.seatNumber).toBe(1);
    expect(result.state.playerSessions[0]).toMatchObject({ id: 'moving', tableId: 'target', leftAt: at });
    expect(result.state.sessions[1].seatsFilled).toBe(1);
    expect(result.state.playerLedger).toBe(view.playerLedger);
    expect(raw).toEqual(before);
  });

  it.each([undefined, 1.5, 1])('logical shadow matches current renderer allocation for ambiguous target seat %s while retaining every raw occurrence', seatNumber => {
    const raw = source();
    raw.sessions.push({ ...raw.sessions[0], id: 'unaffected', maxSeats: 6 });
    const completed = row('closed-history', 'target', { seatNumber: 1, leftAt: at });
    const unrelated = row('unrelated-active', 'unaffected');
    raw.playerSessions.push(completed, row('same-target-id', 'target', { seatNumber: 1 }),
      row('same-target-id', 'target', seatNumber === undefined ? {} : { seatNumber }), unrelated);
    const originalRows = [...raw.playerSessions]; const tables = [...raw.sessions];
    const retainedLedger = new Proxy(raw.playerLedger, { get() { throw new Error('Allocation must not traverse retained ledger history.'); } });
    raw.playerLedger = retainedLedger;
    const view = normalizeState(raw);
    const logical = createLogicalSeatAllocationState(raw, ['source', 'target']);
    expect(logical.playerSessions).toHaveLength(raw.playerSessions.length);
    expect(logical.playerSessions.map(player => player.id)).toEqual(raw.playerSessions.map(player => player.id));
    expect(logical.playerSessions.filter(player => !player.leftAt && player.tableId === 'target').map(player => player.seatNumber))
      .toEqual(view.playerSessions.filter(player => !player.leftAt && player.tableId === 'target').map(player => player.seatNumber));
    expect(logical.playerSessions[1]).toBe(completed);
    expect(logical.playerSessions[4]).toBe(unrelated);
    expect(logical.sessions[2]).toBe(tables[2]);
    expect(logical.games).toBe(raw.games); expect(logical.settings).toBe(raw.settings);
    expect(logical.playerLedger).toBe(retainedLedger); expect(logical.buyIns).toBe(raw.buyIns);
    expect(Object.hasOwn(logical.playerSessions[0], 'timeCreditAppliedMinutes')).toBe(false);
    const expected = movePlayerToTable(view, view.playerSessions[0], 'target', clock());
    const result = movePlayerToTable(logical, { ...raw.playerSessions[0], seatNumber: view.playerSessions[0].seatNumber }, 'target', clock());
    expect(expected.ok).toBe(true); expect(result.ok).toBe(true);
    if (!expected.ok || !result.ok) throw new Error('Logical allocation must preserve the legacy target choice.');
    expect(result.seatNumber).toBe(expected.seatNumber);
    expect(result.state.sessions.map(table => table.seatsFilled)).toEqual(expected.state.sessions.map(table => table.seatsFilled));
    for (let index = 0; index < originalRows.length; index += 1) expect(raw.playerSessions[index]).toBe(originalRows[index]);
    expect(raw.sessions).toEqual(tables);
  });

  it('recomputes shadow fallback after a concurrent target arrival without using a stale scalar target choice', () => {
    const raw = source(); raw.playerSessions.push(row('target-unassigned', 'target'));
    const initial = normalizeState(raw);
    raw.playerSessions.push(row('new-target', 'target', { seatNumber: 2 }));
    const logical = createLogicalSeatAllocationState(raw, ['source', 'target']);
    const result = movePlayerToTable(logical, { ...raw.playerSessions[0], seatNumber: initial.playerSessions[0].seatNumber }, 'target', clock());
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('Logical fallback must remain available.');
    expect(result.seatNumber).toBe(3);
    expect(Object.hasOwn(raw.playerSessions[1], 'seatNumber')).toBe(false);
    expect(raw.playerSessions[2].seatNumber).toBe(2);
  });

  it('keeps closed selected and unrelated historical rows by reference and never rewrites canonical game IDs in the shadow', () => {
    const raw = source();
    raw.playerSessions[0] = { ...raw.playerSessions[0], seatNumber: 4, leftAt: at };
    raw.playerSessions.push(row('closed-other', 'target', { leftAt: at }), row('target-active', 'target', { seatNumber: 4 }));
    const logical = createLogicalSeatAllocationState(raw, ['source', 'target']);
    expect(logical.playerSessions[0]).toBe(raw.playerSessions[0]);
    expect(logical.playerSessions[1]).toBe(raw.playerSessions[1]);
    expect(Object.hasOwn(logical.playerSessions[1], 'seatNumber')).toBe(false);
    const result = movePlayerToTable(logical, { ...raw.playerSessions[0], seatNumber: 4 }, 'target', clock());
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error('Closed source must preserve original helper behavior.');
    expect(result.seatNumber).toBe(1); expect(result.state.playerSessions[0].leftAt).toBe(at);
    expect(raw.playerSessions[0].tableId).toBe('source');
    const alias = { ...raw, sessions: raw.sessions.map(table => ({ ...table, gameId: 'NLH 1/2' })) };
    expect(createLogicalSeatAllocationState(alias, ['target']).sessions[1].gameId).toBe('NLH 1/2');
  });

  it.each(['missing', 'fractional', 'duplicate'] as const)('M4 player.seat already recovers safely for a late %s target occupant before any clock or ID', kind => {
    const raw = source();
    const targetProfile = buildPlayerProfile(raw, 'Seat Candidate', 'game-one', { id: 'seat-candidate' },
      { createProfileId: () => 'seat-candidate', todayDate: () => '2026-11-04', nextYearDate: () => '2027-11-04' });
    raw.profiles = [targetProfile];
    const command = buildSeatProfileIntent(createRecordingCanonicalBasis(raw), { profileId: targetProfile.id, tableId: 'target' }, 'allocation-fixture', 'new-seat');
    raw.playerSessions.push(row('late-target', 'target', kind === 'missing' ? {} : { seatNumber: kind === 'fractional' ? 1.5 : 1 }));
    if (kind === 'duplicate') raw.playerSessions.push(row('duplicate-target', 'target', { seatNumber: 1 }));
    const deps = clock(); const retainedLedger = raw.playerLedger; const retainedSessions = raw.playerSessions;
    expect(seatProfile(raw, command, deps)).toEqual({ ok: false, code: 'COMMAND_CHECKPOINT_REQUIRED' });
    expect(deps.nowIso).not.toHaveBeenCalled(); expect(deps.createId).not.toHaveBeenCalled();
    expect(deps.nowMs).not.toHaveBeenCalled();
    expect(raw.playerLedger).toBe(retainedLedger); expect(raw.playerSessions).toBe(retainedSessions);
    expect(raw.playerLedger).toEqual([]);
  });
});
