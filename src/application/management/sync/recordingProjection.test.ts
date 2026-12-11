import { describe, expect, it } from 'vitest';
import type { ManagementCommandProjection, RecordingCommand } from '../../../domain/managementCommands';
import { projectManagementCommands } from './commandProjection';
import { recordingCommands, recordingState, recordingTransition } from '../../../app/persistence/commands/recordingTestSupport';
import { buildSeatProfileIntent, createRecordingCanonicalBasis } from '../recordingIntents';
import { decodeRecordingDelta } from '../../../app/persistence/commands/recordingProtocol';
import { seatProfile } from '../../../../apps/api/src/shared/managementPlayerSeatTransition.mjs';
import { purchaseBuyIn } from '../../../../apps/api/src/shared/managementRecordingCommandTransitions.mjs';

const marker = (command: RecordingCommand): ManagementCommandProjection => command.type === 'player.seat'
  ? { operationId: command.operationId, type: command.type, profileId: command.profileId, tableId: command.tableId, order: 1 }
  : { operationId: command.operationId, type: command.type, playerSessionId: command.playerSessionId, order: 1 };

describe('canonical recording projections', () => {
  it.each(['decoder', 'projection'] as const)('preserves legacy outer spaces in profile/interest names while the actual server trims the seated player name (%s)', (boundary) => {
    const state = recordingState(); state.profiles[1].name = '  Synthetic profile-b  ';
    const command = recordingCommands(state)[0]; const server = recordingTransition(state, command);
    if (!server.ok || server.delta.type !== 'player.seat' || server.delta.interest?.mode !== 'created') throw new Error('Expected the actual new-interest seating transition.');
    expect(server.delta.interest.record.playerName).toBe('  Synthetic profile-b  '); expect(server.delta.playerSession.playerName).toBe('Synthetic profile-b');
    expect(state.profiles[1].name).toBe('  Synthetic profile-b  ');
    if (boundary === 'decoder') expect(decodeRecordingDelta(server.delta)).toEqual(server.delta);
    else expect(projectManagementCommands({ state, revision: 1 }, { kind: 'recompute', cursor: 2,
      canonical: [{ revision: 2, operationId: command.operationId, delta: server.delta }], overlays: [], resets: [] }).canonical).toEqual(server.state);
  });

  it.each(recordingCommands())('keeps $type as intent only, without optimistic occupancy, time, money or receipts', (command) => {
    const state = recordingState();
    state.playerLedger = new Proxy(state.playerLedger, { get(target, key, receiver) {
      if (key === Symbol.iterator || key === 'map' || key === 'some') throw new Error('A pending marker cannot traverse retained ledger history.');
      return Reflect.get(target, key, receiver);
    } });
    const result = projectManagementCommands({ state, revision: 1 }, { kind: 'recompute', cursor: 1, canonical: [], overlays: [marker(command)], resets: [] });
    expect(result.visible).toBe(state); expect(result.canonical).toBe(state);
    expect(result.visible.playerSessions).toBe(state.playerSessions); expect(result.visible.sessions).toBe(state.sessions);
    expect(result.visible.playerLedger).toBe(state.playerLedger); expect(result.visible.timeFeeLogs).toBe(state.timeFeeLogs);
    expect(result.visible.buyIns).toBe(state.buyIns);
    if (command.type === 'player.seat') expect(result.pendingProfileIds.has(command.profileId)).toBe(true);
  });

  it.each(recordingCommands())('applies the exact $type server delta while preserving retained and unknown canonical data', (command) => {
    const state = recordingState();
    const retained = { id: 'historical', type: 'Buy-In' as const, playerName: 'Synthetic history', amount: 45,
      timestamp: '2026-11-03T12:00:00.000Z', note: '♠'.repeat(700_000) };
    state.playerLedger = [retained];
    Object.assign(state.profiles[1], { futureProfileField: { retained: true } });
    Object.assign(state.playerSessions[0], { futureSessionField: { retained: true }, manualEdits: { seatedAt: 'retained-edit' } });
    const server = recordingTransition(state, command); if (!server.ok) throw new Error('Expected the frozen server transition.');
    const projected = projectManagementCommands({ state, revision: 1 }, { kind: 'recompute', cursor: 2,
      canonical: [{ revision: 2, operationId: command.operationId, delta: server.delta }], overlays: [], resets: [] });
    expect(projected.canonical).toEqual(server.state); expect(projected.visible).toBe(projected.canonical);
    expect(projected.canonical.playerLedger.at(-1)).toBe(retained);
    expect(Reflect.get(projected.canonical.profiles[1], 'futureProfileField')).toBe(Reflect.get(state.profiles[1], 'futureProfileField'));
    if (command.type === 'session.time.purchase') {
      expect(projected.canonical.playerSessions[0].manualEdits).toBe(state.playerSessions[0].manualEdits);
      expect(Reflect.get(projected.canonical.playerSessions[0], 'futureSessionField')).toBe(Reflect.get(state.playerSessions[0], 'futureSessionField'));
    }
  });

  it('does not inspect retained money history for a canonical time-only change', () => {
    const state = recordingState(); const command = recordingCommands(state)[1]; const server = recordingTransition(state, command);
    if (!server.ok) throw new Error('Expected a time transition.');
    state.playerLedger = new Proxy(state.playerLedger, { get(target, key, receiver) {
      if (key === Symbol.iterator || key === 'some' || key === 'map') throw new Error('Time changes do not create ledger entries.');
      return Reflect.get(target, key, receiver);
    } });
    const result = projectManagementCommands({ state, revision: 1 }, { kind: 'recompute', cursor: 2,
      canonical: [{ revision: 2, delta: server.delta, operationId: command.operationId }], overlays: [], resets: [] });
    expect(result.canonical.playerLedger).toBe(state.playerLedger); expect(result.canonical.buyIns).toBe(state.buyIns);
    expect(result.canonical.timeFeeLogs).toHaveLength(1);
  });

  it('merges a bounded cross-game seat update without replacing large retained notes, manual edits or future fields', () => {
    const state = recordingState(); const original = { id: 'old-cross-game', profileId: 'profile-b', playerName: 'Synthetic profile-b', gameId: 'other-game',
      status: 'Confirmed Coming' as const, timestamp: '2026-11-04T11:00:00Z', interestedAt: '2026-11-04T10:00:00Z',
      arrivedAt: '2026-11-04T11:30:00Z', notes: '♠'.repeat(700_000), manualEdits: { status: '♠'.repeat(9000) }, futureInterestField: { retained: true } };
    state.interests = [original];
    const command = buildSeatProfileIntent(createRecordingCanonicalBasis(state), { profileId: 'profile-b', tableId: 'table-one' }, 'recording-fixture', 'cross-game-seat');
    const server = recordingTransition(state, command); if (!server.ok || server.delta.type !== 'player.seat') throw new Error('Expected cross-game seating.');
    expect(new TextEncoder().encode(JSON.stringify(server.delta)).byteLength).toBeLessThan(8192); expect(decodeRecordingDelta(server.delta)).toEqual(server.delta);
    const projected = projectManagementCommands({ state, revision: 1 }, { kind: 'recompute', cursor: 2,
      canonical: [{ revision: 2, operationId: command.operationId, delta: server.delta }], overlays: [], resets: [] }).canonical;
    expect(projected).toEqual(server.state); expect(projected.interests[0].gameId).toBe('other-game');
    expect(projected.interests[0].notes).toBe(original.notes); expect(projected.interests[0].manualEdits).toBe(original.manualEdits);
    expect(Reflect.get(projected.interests[0], 'futureInterestField')).toBe(original.futureInterestField);
  });

  it('preserves separate preparation/seating clocks and buy-in/ledger clocks from actual server primitives', () => {
    const state = recordingState(); const commands = recordingCommands(state); const seat = commands[0]; const buyIn = commands[2];
    if (seat.type !== 'player.seat' || buyIn.type !== 'session.buyIn') throw new Error('Expected seat and buy-in fixtures.');
    let ordinal = 0; let tick = 0; const clock = { createId: () => `separate-clock:${++ordinal}`, nowMs: () => Date.parse('2026-11-04T12:00:00Z') + tick,
      nowIso: () => new Date(Date.parse('2026-11-04T12:00:00Z') + ++tick).toISOString() };
    const seated = seatProfile(state, seat, clock); if (!seated.ok || seated.delta.interest?.mode !== 'created') throw new Error('Expected new seat interest.');
    expect(seated.delta.interest.record.arrivedAt).not.toBe(seated.delta.playerSession.seatedAt);
    expect(decodeRecordingDelta(seated.delta)).toEqual(seated.delta);
    const projected = projectManagementCommands({ state, revision: 1 }, { kind: 'recompute', cursor: 2,
      canonical: [{ revision: 2, operationId: seat.operationId, delta: seated.delta }], overlays: [], resets: [] }).canonical;
    expect(projected).toEqual(seated.state);
    const purchased = purchaseBuyIn(state, buyIn, clock); if (!purchased.ok) throw new Error('Expected buy-in.');
    expect(purchased.delta.buyIn.timestamp).not.toBe(purchased.delta.ledger.timestamp); expect(decodeRecordingDelta(purchased.delta)).toEqual(purchased.delta);
  });

  it('orders independent canonical financial effects, skips duplicate delivered revisions, and refuses a gap', () => {
    const state = recordingState(); const commands = recordingCommands(state); const time = recordingTransition(state, commands[1]);
    if (!time.ok) throw new Error('Expected time success.'); const buyIn = recordingTransition(time.state, commands[2]);
    if (!buyIn.ok) throw new Error('Expected buy-in success.');
    const canonical = [{ revision: 2, operationId: commands[1].operationId, delta: time.delta },
      { revision: 3, operationId: commands[2].operationId, delta: buyIn.delta }];
    const result = projectManagementCommands({ state, revision: 1 }, { kind: 'recompute', cursor: 3, canonical, overlays: [], resets: [] });
    expect(result.canonical).toEqual(buyIn.state);
    expect(projectManagementCommands({ state: result.canonical, revision: 3 }, { kind: 'recompute', cursor: 3, canonical, overlays: [], resets: [] }).canonical).toBe(result.canonical);
    expect(() => projectManagementCommands({ state, revision: 1 }, { kind: 'recompute', cursor: 3, canonical: [canonical[1]], overlays: [], resets: [] }))
      .toThrow('Room updates are incomplete');
  });

  it('refuses an authoritative new receipt colliding with retained ledger identity without altering original records', () => {
    const state = recordingState(); const command = recordingCommands(state)[2]; const server = recordingTransition(state, command);
    if (!server.ok || server.delta.type !== 'session.buyIn') throw new Error('Expected a buy-in.');
    const original = { ...server.delta.ledger, amount: 999, note: 'Retained original record' }; state.playerLedger = [original];
    expect(() => projectManagementCommands({ state, revision: 1 }, { kind: 'recompute', cursor: 2,
      canonical: [{ revision: 2, operationId: command.operationId, delta: server.delta }], overlays: [], resets: [] }))
      .toThrow('Recover the current room');
    expect(state.playerLedger).toEqual([original]);
  });
});
