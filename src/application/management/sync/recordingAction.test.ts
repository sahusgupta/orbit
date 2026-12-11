import { describe, expect, it, vi } from 'vitest';
import { runRecordingAction } from './recordingAction';
import { recordingContext, recordingState, recordingTransition } from '../../../app/persistence/commands/recordingTestSupport';
import { buildBuyInIntent, buildTimePurchaseIntent, createRecordingCanonicalBasis } from '../recordingIntents';
import { normalizeState } from '../../../domain/state';
import { recordingObservationChangedMessage, movementObservationChangedMessage, type RecordingActionObservation } from './recordingObservation';

const outcome = { confirmed: true, serverCommitted: true, cancelled: false, conflict: false };
const setup = (publicationStatus: 'published' | 'pending' | 'failed' | 'unknown' = 'pending') => ({
  isCurrent: vi.fn(() => true), getView: () => ({ status: { publicationStatus } }), waitForRecordingOutcome: vi.fn(async () => outcome)
});

describe('movement factories use the painted context before durable admission', () => {
  const state = () => { const value = recordingState(); value.sessions.push({ ...value.sessions[0], id: 'target-table', gameId: 'target-game', status: 'Forming' }); return value; };
  const move = (value: ReturnType<typeof state>): RecordingActionObservation => ({ type: 'session.move', playerSession: { ...value.playerSessions[0] },
    sourceTable: { ...value.sessions[0] }, targetTable: { ...value.sessions[1] } });

  it.each(['source-seat', 'source-table', 'closed-player', 'target-game', 'target-capacity', 'target-closed'] as const)('rejects a stale %s before factory or receipt observation', async (kind) => {
    const painted = state(), canonical = structuredClone(painted);
    if (kind === 'source-seat') canonical.playerSessions[0].seatNumber = 2;
    if (kind === 'source-table') canonical.playerSessions[0].tableId = 'other-table';
    if (kind === 'closed-player') canonical.playerSessions[0].leftAt = '2026-11-04T13:00:00.000Z';
    if (kind === 'target-game') canonical.sessions[1].gameId = 'other-game';
    if (kind === 'target-capacity') canonical.sessions[1].maxSeats = 10;
    if (kind === 'target-closed') canonical.sessions[1].status = 'Closed';
    const session = { ...setup(), getCanonicalState: () => canonical }, submit = vi.fn(async () => accepted), snapshot = structuredClone(canonical);
    expect(await runRecordingAction(session, submit, move(painted))).toEqual({ ok: false, status: 'preflight-rejected', error: movementObservationChangedMessage });
    expect(submit).not.toHaveBeenCalled(); expect(session.waitForRecordingOutcome).not.toHaveBeenCalled(); expect(canonical).toEqual(snapshot);
  });

  it('checks current table selection and invokes the move factory in the same turn', async () => {
    const painted = state(), order: string[] = [], canonical = structuredClone(painted); canonical.sessions[1].status = 'Running';
    const session = { ...setup(), getCanonicalState: () => { order.push('observation'); return canonical; } };
    const submit = vi.fn(() => { order.push('factory'); return Promise.resolve({ ...accepted, confirmed: true }); });
    const result = runRecordingAction(session, submit, move(painted)); expect(order).toEqual(['observation', 'factory']);
    expect(await result).toEqual({ ok: true, status: 'authoritative-saved', cloud: 'server-pending' }); expect(submit).toHaveBeenCalledOnce();
  });
});

describe('pre-guard characterization of an ID-only recording factory', () => {
  it.each(['moved', 'closed'] as const)('binds the current %s row when an old UI row contributes only its ID', async (change) => {
    const painted = recordingState(), canonical = structuredClone(painted), observed = painted.playerSessions[0];
    if (change === 'moved') canonical.playerSessions[0].tableId = 'new-table';
    else canonical.playerSessions[0].leftAt = '2026-11-04T13:00:00.000Z';
    const session = setup();
    const command = buildBuyInIntent(createRecordingCanonicalBasis(canonical), { playerSessionId: observed.id, amount: 25.5, note: '' }, recordingContext().accountKey, 'id-only-buy-in');
    const submit = vi.fn(async () => {
      const result = recordingTransition(canonical, command); expect(result).toMatchObject({ ok: true });
      return { ...accepted, confirmed: true };
    });
    expect(await runRecordingAction(session, submit)).toMatchObject({ ok: true }); expect(submit).toHaveBeenCalledOnce();
    expect(command.precondition.session).toMatchObject(change === 'moved' ? { tableId: 'new-table' } : { leftAt: '2026-11-04T13:00:00.000Z' });
    expect(observed.tableId).toBe('table-one'); expect(observed.leftAt).toBeUndefined();
  });
  it('captures a new fee before asynchronous admission even when the UI quote came from the earlier state', async () => {
    const painted = recordingState(), canonical = structuredClone(painted); canonical.settings.defaultHourlyFee = 24;
    const command = buildTimePurchaseIntent(createRecordingCanonicalBasis(canonical), { playerSessionId: painted.playerSessions[0].id, minutes: 30 }, recordingContext().accountKey, 'id-only-time');
    const result = recordingTransition(canonical, command); if (!result.ok || result.delta.type !== 'session.time.purchase') throw Error('Expected the existing time transition.');
    expect(painted.settings.defaultHourlyFee).toBe(12); expect(command.precondition.price.hourlyFee).toBe(24); expect(result.delta.timeFee.amount).toBe(12);
    expect(await runRecordingAction(setup(), async () => ({ ...accepted, confirmed: true }))).toMatchObject({ ok: true });
  });
});

describe('UI observation before lazy recording admission', () => {
  it('rejects an already-stale account before reading canonical values or invoking submission', async () => {
    const session = { ...setup(), getCanonicalState: vi.fn(() => recordingState()) }; session.isCurrent.mockReturnValue(false);
    const submit = vi.fn(async () => accepted);
    expect(await runRecordingAction(session, submit, { type: 'session.buyIn', playerSession: recordingState().playerSessions[0] })).toEqual({ ok: false,
      status: 'save-failed', error: 'The original account is no longer active. Its pending work remains protected.' });
    expect(session.getCanonicalState).not.toHaveBeenCalled(); expect(submit).not.toHaveBeenCalled(); expect(session.waitForRecordingOutcome).not.toHaveBeenCalled();
  });
  it.each(['moved', 'closed', 'fee', 'seat-game'] as const)('rejects %s context changed before builder entry without calling submission or observing a receipt', async (change) => {
    const painted = recordingState(), canonical = structuredClone(painted);
    let observation: RecordingActionObservation = { type: 'session.buyIn', playerSession: painted.playerSessions[0] };
    if (change === 'moved') canonical.playerSessions[0].tableId = 'different-table';
    if (change === 'closed') canonical.playerSessions[0].leftAt = '2026-11-04T13:00:00.000Z';
    if (change === 'fee') { canonical.settings.defaultHourlyFee = 24; observation = { type: 'session.time.purchase', playerSession: painted.playerSessions[0], hourlyFee: 12, timeCollection: true }; }
    if (change === 'seat-game') { canonical.sessions[0].gameId = 'different-game'; observation = { type: 'player.seat', tableId: 'table-one', gameId: 'game-one', timeCollection: true }; }
    const session = { ...setup(), getCanonicalState: () => canonical }, submit = vi.fn(async () => accepted), snapshot = structuredClone(canonical);
    expect(await runRecordingAction(session, submit, observation)).toEqual({ ok: false, status: 'preflight-rejected', error: recordingObservationChangedMessage });
    expect(submit).not.toHaveBeenCalled(); expect(session.waitForRecordingOutcome).not.toHaveBeenCalled(); expect(canonical).toEqual(snapshot);
  });
  it('checks the observation and invokes the actual raw factory in the same synchronous turn, preserving omitted credit', async () => {
    const raw = recordingState(), painted = normalizeState(raw), order: string[] = [];
    const session = { ...setup(), getCanonicalState: () => { order.push('observation'); return raw; } };
    const submit = vi.fn(() => {
      order.push('factory'); const command = buildTimePurchaseIntent(createRecordingCanonicalBasis(raw), { playerSessionId: painted.playerSessions[0].id, minutes: 30 }, recordingContext().accountKey, 'guarded-time');
      expect(Object.hasOwn(command.precondition.timer, 'timeCreditAppliedMinutes')).toBe(false);
      expect(recordingTransition(raw, command)).toMatchObject({ ok: true });
      return Promise.resolve({ ...accepted, confirmed: true });
    });
    const result = runRecordingAction(session, submit, { type: 'session.time.purchase', playerSession: painted.playerSessions[0], hourlyFee: 12, timeCollection: true });
    expect(order).toEqual(['observation', 'factory']); expect(await result).toMatchObject({ ok: true });
  });
  it('allows an explicitly observed closed session and the actual independent buy-in transition', async () => {
    const state = recordingState(); state.playerSessions[0].leftAt = '2026-11-04T13:00:00.000Z';
    const session = { ...setup(), getCanonicalState: () => state }, submit = vi.fn(async () => {
      const command = buildBuyInIntent(createRecordingCanonicalBasis(state), { playerSessionId: state.playerSessions[0].id, amount: 25, note: '' }, recordingContext().accountKey, 'observed-closed');
      expect(recordingTransition(state, command)).toMatchObject({ ok: true }); return { ...accepted, confirmed: true };
    });
    expect(await runRecordingAction(session, submit, { type: 'session.buyIn', playerSession: { ...state.playerSessions[0] } })).toMatchObject({ ok: true });
    expect(submit).toHaveBeenCalledOnce();
  });
  it.each(['missing-getter', 'missing-state'] as const)('fails closed when supplied an observation with %s', async (kind) => {
    const submit = vi.fn(async () => accepted);
    const session = kind === 'missing-getter' ? setup() : { ...setup(), getCanonicalState: () => undefined };
    expect(await runRecordingAction(session, submit, { type: 'session.buyIn', playerSession: recordingState().playerSessions[0] })).toEqual({ ok: false, status: 'preflight-rejected', error: recordingObservationChangedMessage });
    expect(submit).not.toHaveBeenCalled();
  });
});
const accepted = { operationId: 'original-id', confirmed: false, serverCommitted: true };

describe('recording form confirmation boundary', () => {
  it('retains the form promise after an ACK until the original operation is canonically applied', async () => {
    const session = setup(); let finish: ((value: typeof outcome) => void) | undefined;
    session.waitForRecordingOutcome.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    let completed = false;
    const result = runRecordingAction(session, async () => accepted).then((value) => { completed = true; return value; });
    await Promise.resolve(); await Promise.resolve();
    expect(completed).toBe(false); expect(session.waitForRecordingOutcome).toHaveBeenCalledExactlyOnceWith('original-id');
    if (!finish) throw new Error('Expected pending canonical confirmation.');
    finish(outcome);
    expect(await result).toEqual({ ok: true, status: 'authoritative-saved', cloud: 'server-pending' });
  });
  it.each(['published', 'pending', 'failed', 'unknown'] as const)('reports durable confirmation separately from %s publication', async (publication) => {
    const session = setup(publication);
    expect(await runRecordingAction(session, async () => ({ ...accepted, confirmed: true }))).toEqual({ ok: true, status: 'authoritative-saved',
      cloud: publication === 'published' ? 'published' : publication === 'failed' ? 'failed' : 'server-pending' });
    expect(session.waitForRecordingOutcome).not.toHaveBeenCalled();
  });
  it('retains cancellation input and never submits a replacement', async () => {
    const session = setup(); session.waitForRecordingOutcome.mockResolvedValue({ ...outcome, confirmed: false, serverCommitted: false, cancelled: true });
    const submit = vi.fn(async () => accepted);
    expect(await runRecordingAction(session, submit)).toMatchObject({ ok: false, error: 'The pending operation was cancelled. Your input has been retained.' });
    expect(submit).toHaveBeenCalledOnce();
  });
  it('requires explicit review for a financial conflict instead of repricing or retrying', async () => {
    const session = setup(); session.waitForRecordingOutcome.mockResolvedValue({ ...outcome, confirmed: false, serverCommitted: false, conflict: true });
    const submit = vi.fn(async () => accepted);
    expect(await runRecordingAction(session, submit)).toMatchObject({ ok: false, status: 'revision-conflict', conflict: true });
    expect(submit).toHaveBeenCalledOnce();
  });
  it('does not complete a previous account form after a late confirmed result', async () => {
    const session = setup(); const submit = vi.fn(async () => { session.isCurrent.mockReturnValue(false); return { ...accepted, confirmed: true }; });
    expect(await runRecordingAction(session, submit)).toMatchObject({ ok: false, status: 'save-failed' }); expect(submit).toHaveBeenCalledOnce();
  });
  it('returns admission failures without claiming a queued or saved operation', async () => {
    const session = setup();
    expect(await runRecordingAction(session, async () => { throw new Error('Online confirmation required.'); })).toEqual({ ok: false,
      status: 'preflight-rejected', error: 'Online confirmation required.' });
    expect(session.waitForRecordingOutcome).not.toHaveBeenCalled();
  });
  it('reports retained pending work if confirmation observation fails after durable admission', async () => {
    const session = setup(); session.waitForRecordingOutcome.mockRejectedValue(new Error('Confirmation observer unavailable.'));
    expect(await runRecordingAction(session, async () => accepted)).toMatchObject({ ok: false, status: 'save-pending', pending: true });
  });
});
