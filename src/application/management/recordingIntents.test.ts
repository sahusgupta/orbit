import { describe, expect, it } from 'vitest';
import { normalizeState } from '../../domain/state';
import { createRecordingCanonicalBasis, advanceRecordingCanonicalBasis, buildTimePurchaseIntent, buildBuyInIntent, buildSeatProfileIntent } from './recordingIntents';
import { recordingCommands, recordingContext, recordingState, recordingTransition } from '../../app/persistence/commands/recordingTestSupport';

describe('raw canonical recording observations', () => {
  it('retains raw absent fields through a seat delta and a checkpoint instead of using renderer-added timer defaults', () => {
    const initial = recordingState(); const seat = recordingCommands(initial)[0]; const result = recordingTransition(initial, seat);
    if (!result.ok || result.delta.type !== 'player.seat') throw new Error('Expected a synthetic seat transition.');
    const id = result.delta.playerSession.id;
    expect(Object.hasOwn(result.delta.playerSession, 'timeCreditAppliedMinutes')).toBe(false);
    const raw = createRecordingCanonicalBasis(result.state); const normalized = normalizeState(result.state);
    expect(normalized.playerSessions.find((row) => row.id === id)?.timeCreditAppliedMinutes).toBe(0);
    const command = buildTimePurchaseIntent(raw, { playerSessionId: id, minutes: 5.5 }, recordingContext().accountKey, 'time-after-checkpoint');
    expect(Object.hasOwn(command.precondition.timer, 'timeCreditAppliedMinutes')).toBe(false);
    expect(recordingTransition(result.state, command)).toMatchObject({ ok: true });
    const advanced = advanceRecordingCanonicalBasis(createRecordingCanonicalBasis(initial), result.delta);
    expect(buildTimePurchaseIntent(advanced, { playerSessionId: id, minutes: 5.5 }, command.accountKey, command.operationId)).toEqual(command);
  });

  it('captures an immutable original timer/rate and conflicts if either changes during later online admission', () => {
    const state = recordingState(); const basis = createRecordingCanonicalBasis(state);
    const command = buildTimePurchaseIntent(basis, { playerSessionId: 'session-a', minutes: 30 }, recordingContext().accountKey, 'original-quote');
    expect(recordingTransition({ ...state, settings: { ...state.settings, defaultHourlyFee: 24 } }, command)).toMatchObject({ ok: false, code: 'COMMAND_ENTITY_CONFLICT' });
    const movedTimer = { ...state, playerSessions: state.playerSessions.map((row) => ({ ...row, timeRemainingMinutes: 45 })) };
    expect(recordingTransition(movedTimer, command)).toMatchObject({ ok: false, code: 'COMMAND_ENTITY_CONFLICT' });
    expect(command.precondition.price.hourlyFee).toBe(12); expect(command.precondition.timer.timeRemainingMinutes).toBe(60);
  });

  it('keeps already-observed closed-session buy-ins compatible but does not follow a later lifecycle change', () => {
    const state = recordingState(); const ended = '2026-11-04T13:00:00.000Z'; state.playerSessions[0].leftAt = ended;
    const observed = buildBuyInIntent(createRecordingCanonicalBasis(state), { playerSessionId: 'session-a', amount: 25.5, note: 'Raw note ' }, recordingContext().accountKey, 'closed-observation');
    expect(observed.precondition.session.leftAt).toBe(ended); expect(recordingTransition(state, observed)).toMatchObject({ ok: true });
    const active = recordingState(); const original = buildBuyInIntent(createRecordingCanonicalBasis(active), { playerSessionId: 'session-a', amount: 25.5, note: 'Raw note ' }, observed.accountKey, 'later-close');
    expect(recordingTransition(state, original)).toMatchObject({ ok: false, code: 'COMMAND_ENTITY_CONFLICT' });
  });

  it('observes an orphan Seated relationship and preserves cross-game identity without creating local business effects', () => {
    const state = recordingState(); state.interests = [{ id: 'orphan-seated', profileId: 'profile-b', playerName: 'Synthetic profile-b', gameId: 'game-one',
      status: 'Seated', timestamp: '2026-11-04T11:00:00.000Z', interestedAt: '2026-11-04T10:00:00.000Z', notes: 'Retained legacy note' }];
    const snapshot = structuredClone(state);
    const command = buildSeatProfileIntent(createRecordingCanonicalBasis(state), { profileId: 'profile-b', tableId: 'table-one' }, recordingContext().accountKey, 'orphan-seat');
    expect(command.precondition.hadActiveInterest).toBe(false); expect(command.precondition.interest).toMatchObject({ id: 'orphan-seated', status: 'Seated' });
    expect(recordingTransition(state, command)).toMatchObject({ ok: true }); expect(state).toEqual(snapshot);
  });
});
