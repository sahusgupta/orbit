import { describe, expect, it } from 'vitest';
import { seedState } from '../../../domain/state';
import { managementChangesProtocol, managementCommandProtocol, type ManagementChangeEvent, type ManagementCommand,
  type ManagementCommandAcknowledgement, type ManagementCommandContext, type ManagementCommandTransport, type ProfileCheckInCommand,
  type ProfileCheckInDelta, type WaitlistArrivalCommand, type ArrivalCommandProjection } from '../../../domain/managementCommands';
import type { AppState, Interest, PlayerProfile } from '../../../domain/types';
import { projectManagementCommands } from '../../../application/management/sync/commandProjection';
import { createManagementCommandController, type ManagementCommandStatus } from './controller';
import { createManagementCommandJournal } from './journal';
import { commandRecord, decodeCommandAcknowledgement } from './protocol';
import { getCommandStorageTotals, maximumCommandQueueBytes, maximumPendingCommands, type CommandCipher, type CommandScopeHead, type ManagementCommandBackend } from './storage';

const at = Date.parse('2026-11-04T12:00:00.000Z');
const ctx = (): ManagementCommandContext => ({ accountKey: 'profile-fixture', principalId: 'stable-license\u0000staff@example.test', authenticated: true, stableIdentity: true, baselineRevision: 1 });
const input = (profileId = 'profile-a', operationId = `checkin:${profileId}`): { profileId: string; operationId: string; precondition: ProfileCheckInCommand['precondition'] } =>
  ({ profileId, operationId, precondition: { activeSessionId: null, activeInterest: null } });
const profile = (id: string): PlayerProfile => ({ id, name: `Synthetic ${id}`, phone: '', birthday: '', membershipStartDate: '', membershipExpirationDate: '',
  totalTimePlayedHours: 0, lastSessionTimePlayedHours: 0, commonlyPlaysWithProfileIds: [], preferredGameId: 'game-one', preferredGameIds: ['game-one'],
  gamePlayCounts: {}, mostPlayedGameId: '', preferredStakes: '', typicalBuyInMin: 0, typicalBuyInMax: 0, willingnessToMove: false,
  typicalAvailability: '', usualCompanions: [], preferredTags: [], notes: '' });
const initialState = (): AppState => ({ ...structuredClone(seedState), profiles: [profile('profile-a'), profile('profile-b')], interests: [],
  playerLedger: [{ id: 'retained-history', type: 'Buy-In', playerName: 'Synthetic History', timestamp: new Date(at).toISOString(), note: '♠'.repeat(700_000) }] });

function storeFixture() {
  const heads = new Map<string, CommandScopeHead>(); const records = new Map<string, Map<string, CommandCipher>>(); let key: CryptoKey | undefined;
  let quota = false; let commandQuota = false;
  const backend: ManagementCommandBackend = {
    getKey: async () => key, ensureKey: async (candidate) => key ??= candidate,
    head: async (scope) => structuredClone(heads.get(scope)), heads: async () => [...heads].map(([scope, head]) => ({ scope, head: structuredClone(head) })),
    get: async (scope, id) => structuredClone(records.get(scope)?.get(id)),
    list: async (scope, prefix) => [...records.get(scope) ?? []].filter(([id]) => !prefix || id.startsWith(prefix)).map(([key, value]) => ({ key, value: structuredClone(value) })),
    commit: async (scope, expected, head, puts, deletes) => {
      if (quota || (commandQuota && puts.some((row) => row.key.startsWith('command:')))) throw new DOMException('Synthetic protected disk quota.', 'QuotaExceededError');
      const current = heads.get(scope); if ((current?.version ?? null) !== expected) return false;
      const total = getCommandStorageTotals([...heads.values()]);
      if (total.pendingCount - (current?.pendingCount ?? 0) + head.pendingCount > maximumPendingCommands
        || total.byteCount - (current?.byteCount ?? 0) + head.byteCount > maximumCommandQueueBytes) throw new Error('Synthetic command capacity.');
      const scoped = records.get(scope) ?? new Map<string, CommandCipher>();
      for (const row of puts) scoped.set(row.key, structuredClone(row.value)); for (const id of deletes) scoped.delete(id);
      records.set(scope, scoped); heads.set(scope, structuredClone(head)); return true;
    }
  };
  return { backend, heads, records, quota: (value: boolean) => { quota = value; }, quotaCommands: (value: boolean) => { commandQuota = value; } };
}

function apiFixture(source = initialState()) {
  let state = source; let revision = 1; let offline = false; let feedOffline = false; let loseAck = false; let executeFailure = 0;
  const conflicts = new Set<string>(); const receipts = new Map<string, ManagementCommandAcknowledgement>(); const events: ManagementChangeEvent[] = [];
  const sent: ManagementCommand[] = []; let profileEffects = 0;
  const terminal = (command: ManagementCommand, status: 'conflict' | 'cancelled', code: string): ManagementCommandAcknowledgement => {
    const receipt: ManagementCommandAcknowledgement = { ok: true, protocol: managementCommandProtocol, accountKey: command.accountKey,
      operationId: command.operationId, status, revision, duplicate: false, code }; receipts.set(command.operationId, receipt); return receipt;
  };
  const transport: ManagementCommandTransport = {
    execute: async (command) => {
      sent.push(structuredClone(command)); if (offline || executeFailure) return { ok: false, httpStatus: executeFailure || 0 };
      const old = receipts.get(command.operationId); if (old) return { ...old, duplicate: true };
      if (command.type === 'waitlist.arrive') {
        if (conflicts.has(command.interestId)) return terminal(command, 'conflict', 'COMMAND_ENTITY_CONFLICT');
        const existing = state.interests.find((row) => row.id === command.interestId);
        if (!existing) return terminal(command, 'conflict', 'COMMAND_ENTITY_MISSING');
        if (existing.status === 'Arrived') {
          const receipt: ManagementCommandAcknowledgement = { ok: true, protocol: managementCommandProtocol, accountKey: command.accountKey,
            operationId: command.operationId, status: 'committed', revision, duplicate: false, noop: true }; receipts.set(command.operationId, receipt); return receipt;
        }
        revision += 1; const timestamp = new Date(at + revision * 1000).toISOString();
        const delta = { type: 'waitlist.arrive' as const, interestId: existing.id, profileId: existing.profileId, gameId: existing.gameId,
          status: 'Arrived' as const, timestamp, arrivedAt: timestamp, manualEdits: { status: timestamp } };
        state = { ...state, interests: state.interests.map((row) => row.id === existing.id ? { ...row, status: 'Arrived', timestamp,
          arrivedAt: timestamp, manualEdits: { ...row.manualEdits, status: timestamp } } : row) };
        const receipt: ManagementCommandAcknowledgement = { ok: true, protocol: managementCommandProtocol, accountKey: command.accountKey,
          operationId: command.operationId, status: 'committed', revision, duplicate: false, delta };
        receipts.set(command.operationId, receipt); events.push({ revision, kind: 'waitlist.arrive', operationId: command.operationId, delta }); return receipt;
      }
      if (command.type !== 'profile.checkIn') throw new Error('This characterization fixture accepts only the original arrival/profile commands.');
      if (conflicts.has(command.profileId)) return terminal(command, 'conflict', 'COMMAND_ENTITY_CONFLICT');
      const target = state.profiles.find((row) => row.id === command.profileId);
      if (!target) return terminal(command, 'conflict', 'COMMAND_ENTITY_MISSING');
      const existing = state.interests.find((row) => row.profileId === target.id && !['Declined', 'No-Show', 'Removed', 'Left Before Seated'].includes(row.status));
      if (existing?.status === 'Arrived' || existing?.status === 'Seated') {
        const receipt: ManagementCommandAcknowledgement = { ok: true, protocol: managementCommandProtocol, accountKey: command.accountKey,
          operationId: command.operationId, status: 'committed', revision, duplicate: false, noop: true }; receipts.set(command.operationId, receipt); return receipt;
      }
      const expected = command.precondition.activeInterest;
      if (expected === null ? Boolean(existing) : !existing || existing.id !== expected.id || existing.gameId !== expected.gameId
        || existing.status !== expected.status || existing.timestamp !== expected.timestamp) return terminal(command, 'conflict', 'COMMAND_ENTITY_CONFLICT');
      revision += 1; profileEffects += 1; const timestamp = new Date(at + revision * 1000).toISOString(); const gameId = existing?.gameId ?? target.preferredGameIds[0];
      const record = { id: `interest:${command.operationId}`, profileId: target.id, playerName: target.name, gameId, status: 'Arrived' as const,
        timestamp, interestedAt: timestamp, arrivedAt: timestamp, notes: 'Checked in at club entry' as const };
      const ledgerEntry: ProfileCheckInDelta['ledgerEntry'] = { id: `ledger:${command.operationId}`, type: 'Check-In', profileId: target.id,
        playerName: target.name, gameId, timestamp, note: 'Checked in at club entry' };
      const delta: ProfileCheckInDelta = { type: 'profile.checkIn', profileId: target.id, interest: existing ? { mode: 'updated', record: {
        id: existing.id, profileId: target.id, gameId, status: 'Arrived', timestamp, ...(existing.arrivedAt === undefined ? { arrivedAt: timestamp } : {})
      } } : { mode: 'created', record }, ledgerEntry };
      state = { ...state, interests: existing ? state.interests.map((row) => row.id === existing.id ? { ...row, ...delta.interest.record } : row) : [record, ...state.interests],
        playerLedger: [ledgerEntry, ...state.playerLedger] };
      const receipt: ManagementCommandAcknowledgement = { ok: true, protocol: managementCommandProtocol, accountKey: command.accountKey,
        operationId: command.operationId, status: 'committed', revision, duplicate: false, delta, publication: { status: 'failed' } };
      receipts.set(command.operationId, receipt); events.push({ revision, kind: 'profile.checkIn', operationId: command.operationId, delta });
      if (loseAck) { loseAck = false; feedOffline = true; throw new Error('Synthetic commit acknowledgement loss.'); } return receipt;
    },
    changes: async (afterRevision, limit) => {
      if (offline || feedOffline) return { ok: false, httpStatus: 0 };
      const page = events.filter((event) => event.revision > afterRevision).slice(0, limit); const nextRevision = page.at(-1)?.revision ?? afterRevision;
      return { ok: true, protocol: managementChangesProtocol, accountKey: ctx().accountKey, afterRevision, currentRevision: revision,
        nextRevision, hasMore: nextRevision < revision, events: page };
    },
    lookup: async (id) => offline ? { ok: false, httpStatus: 0 } : receipts.get(id) ?? { ok: false, httpStatus: 404 },
    cancel: async (command) => offline ? { ok: false, httpStatus: 0 } : receipts.get(command.operationId) ?? terminal(command, 'cancelled', 'COMMAND_CANCELLED')
  };
  return { transport, receipts, sent, events, conflicts, get state() { return state; }, get revision() { return revision; }, get profileEffects() { return profileEffects; },
    setOffline: (value: boolean) => { offline = value; }, setFeedOffline: (value: boolean) => { feedOffline = value; }, loseAck: () => { loseAck = true; },
    failExecute: (status: number) => { executeFailure = status; } };
}

async function fixture(options: { store?: ReturnType<typeof storeFixture>; api?: ReturnType<typeof apiFixture>; baseline?: AppState;
  admit?: () => Promise<boolean | { allowed: boolean; retryAfterMs?: number }>; failProjectionOnce?: boolean; baselineRevision?: number } = {}) {
  const store = options.store ?? storeFixture(); const api = options.api ?? apiFixture(); let canonical = options.baseline ?? api.state; let visible = canonical;
  let revision = options.baselineRevision ?? 1; let now = at; let recoveries = 0; let failProjection = options.failProjectionOnce; const statuses: ManagementCommandStatus[] = [];
  const controller = await createManagementCommandController({ backend: store.backend, transport: api.transport,
    getContext: () => ({ ...ctx(), baselineRevision: revision }), now: () => now, random: () => 0.5, autoReplay: false,
    ...(options.admit ? { admitProfileCheckIn: options.admit } : {}),
    onProjection: (update) => {
      if (failProjection && update.canonical.some((event) => event.delta.type === 'profile.checkIn')) { failProjection = false; throw new Error('Synthetic canonical projection interruption.'); }
      const result = projectManagementCommands({ state: canonical, revision }, update); canonical = result.canonical; visible = result.visible; revision = result.revision;
    },
    onStatus: (status) => { statuses.push(status); }, recoverCheckpoint: async () => { recoveries += 1; canonical = api.state; visible = canonical; revision = api.revision; return { revision }; } });
  await controller.initialize();
  return { controller, api, store, statuses, advance: (milliseconds: number) => { now += milliseconds; }, get canonical() { return canonical; },
    get visible() { return visible; }, get recoveries() { return recoveries; } };
}

describe('durable online-only profile check-in workflow', () => {
  it('denies offline or missing online admission before writing any intent or business state', async () => {
    const denied = await fixture(); const state = await denied.controller.journal.state();
    await expect(denied.controller.submitProfileCheckIn(input())).rejects.toMatchObject({ code: 'COMMAND_ONLINE_REQUIRED' });
    expect(await denied.controller.journal.operations()).toEqual([]); expect((await denied.controller.journal.state()).scopeVersion).toBe(state.scopeVersion);
    expect(denied.api.sent).toEqual([]); expect(denied.visible.interests).toEqual([]); expect(denied.visible.playerLedger).toHaveLength(1);
  });

  it('requires an actual current authenticated feed even when capability admission says enabled', async () => {
    const test = await fixture({ admit: async () => true }); test.api.setFeedOffline(true);
    await expect(test.controller.submitProfileCheckIn(input())).rejects.toMatchObject({ code: 'COMMAND_NOT_READY' });
    expect(await test.controller.journal.operations()).toEqual([]); expect(test.api.sent).toEqual([]);
    test.api.setFeedOffline(false); test.advance(1000);
    expect(await test.controller.submitProfileCheckIn(input())).toMatchObject({ confirmed: true });
  });

  it('atomically records only a pending marker before the authoritative response and never fabricates an offline ledger or club entry', async () => {
    const test = await fixture({ admit: async () => true }); const original = test.canonical; const execute = test.api.transport.execute;
    let started!: () => void; const sending = new Promise<void>((resolve) => { started = resolve; }); let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; }); test.api.transport.execute = async (command) => { started(); await held; return execute(command); };
    const submitted = test.controller.submitProfileCheckIn(input()); await sending;
    expect((await test.controller.journal.operations())[0].projection).toEqual({ operationId: 'checkin:profile-a', type: 'profile.checkIn', profileId: 'profile-a', order: 0 });
    expect(test.visible).toBe(original); expect(test.visible.interests).toEqual([]); expect(test.visible.playerLedger).toBe(original.playerLedger);
    release(); expect(await submitted).toMatchObject({ confirmed: true, serverCommitted: true, provisional: false, noop: false });
    expect(test.visible.interests[0].status).toBe('Arrived'); expect(test.visible.playerLedger[0].type).toBe('Check-In');
    expect(test.visible.playerLedger[1]).toBe(original.playerLedger[0]); expect(test.api.profileEffects).toBe(1); expect(test.recoveries).toBe(0);
    expect(JSON.stringify(test.api.sent[0]).length).toBeLessThan(16384); expect(test.statuses.at(-1)?.publicationDelayed).toBe(true);
  });

  it('retains uncertainty across restart and retries the exact ID after lost ACK without duplicate ledger effects', async () => {
    const store = storeFixture(); const api = apiFixture(); const baseline = api.state;
    const first = await fixture({ store, api, admit: async () => true }); api.loseAck();
    expect(await first.controller.submitProfileCheckIn(input())).toMatchObject({ queued: true, confirmed: false, serverCommitted: false });
    expect(first.visible.playerLedger).toBe(baseline.playerLedger); expect(api.profileEffects).toBe(1); first.controller.dispose();
    const restarted = await fixture({ store, api, baseline, admit: async () => true });
    expect(restarted.visible.playerLedger).toHaveLength(1); api.setFeedOffline(false); restarted.advance(1000); await restarted.controller.replay();
    expect(api.sent.map((row) => row.operationId)).toEqual(['checkin:profile-a', 'checkin:profile-a']);
    expect(api.profileEffects).toBe(1); expect(restarted.visible.playerLedger.filter((row) => row.type === 'Check-In')).toHaveLength(1);
    expect((await restarted.controller.journal.get('checkin:profile-a'))?.state).toBe('applied');
  });

  it('allows independent profiles past conflicts while rejecting same-profile or associated-interest overlap narrowly', async () => {
    const test = await fixture({ admit: async () => true }); test.api.conflicts.add('profile-a');
    expect(await test.controller.submitProfileCheckIn(input('profile-a'))).toMatchObject({ confirmed: false, conflict: true });
    expect(await test.controller.submitProfileCheckIn(input('profile-b'))).toMatchObject({ confirmed: true });
    await expect(test.controller.submitProfileCheckIn(input('profile-a', 'another-a'))).rejects.toMatchObject({ code: 'COMMAND_ENTITY_PENDING' });
    expect(test.api.profileEffects).toBe(1); expect(test.controller.getSnapshotAdmission().pending).toBe(true);
    const related = await fixture({ admit: async () => true });
    await related.controller.enqueueArrival({ interestId: 'legacy-interest', precondition: { status: 'Interested', gameId: 'game-one', profileId: 'profile-a', timestamp: new Date(at).toISOString() } });
    expect((await related.controller.journal.operations())[0].state).toBe('conflict');
    await expect(related.controller.submitProfileCheckIn(input('profile-a'))).rejects.toMatchObject({ code: 'COMMAND_ENTITY_PENDING' });
    expect(await related.controller.journal.operations()).toHaveLength(1);
  });

  it('confirms a second independent profile while an earlier request remains in flight, with at most two sends', async () => {
    const test = await fixture({ admit: async () => true }); const execute = test.api.transport.execute;
    let release!: () => void; const held = new Promise<void>((resolve) => { release = resolve; });
    let started!: () => void; const firstStarted = new Promise<void>((resolve) => { started = resolve; });
    let active = 0; let maximum = 0;
    test.api.transport.execute = async (command) => {
      active += 1; maximum = Math.max(maximum, active);
      try {
        if (command.type === 'profile.checkIn' && command.profileId === 'profile-a') { started(); await held; return { ok: false, httpStatus: 503 }; }
        return await execute(command);
      } finally { active -= 1; }
    };
    const first = test.controller.submitProfileCheckIn(input('profile-a')); await firstStarted;
    expect(await test.controller.submitProfileCheckIn(input('profile-b'))).toMatchObject({ confirmed: true });
    expect(active).toBe(1); expect(maximum).toBe(2); expect(test.api.profileEffects).toBe(1);
    await expect(test.controller.submitProfileCheckIn(input('profile-a', 'overlap-a'))).rejects.toMatchObject({ code: 'COMMAND_ENTITY_PENDING' });
    expect(await test.controller.journal.operations()).toHaveLength(2); expect(test.controller.getSnapshotAdmission().pending).toBe(true);
    release(); expect(await first).toMatchObject({ confirmed: false });
    expect((await test.controller.journal.get('checkin:profile-a'))?.state).toBe('retry');
  });

  it('persists exponential admission retries with Retry-After and avoids repeated probes during reconnect storms', async () => {
    let online = true; let probes = 0;
    const test = await fixture({ admit: async () => { probes += 1; return online ? true : { allowed: false, retryAfterMs: 10_000 }; } });
    test.api.failExecute(503); expect(await test.controller.submitProfileCheckIn(input())).toMatchObject({ confirmed: false });
    expect(probes).toBe(1); online = false; test.advance(1000); await test.controller.replay();
    expect(probes).toBe(2); const retained = await test.controller.journal.get('checkin:profile-a');
    expect(retained).toMatchObject({ state: 'retry', attempts: 2, error: 'COMMAND_ONLINE_REQUIRED', nextAttemptAt: at + 11_000 });
    for (let index = 0; index < 20; index += 1) await test.controller.replay();
    expect(probes).toBe(2); expect(test.api.sent).toHaveLength(1);
    test.advance(10_000); online = true; test.api.failExecute(0); await test.controller.replay();
    expect(probes).toBe(3); expect(test.api.profileEffects).toBe(1);
  });

  it('retains the original profile intent through quota failure, cancellation, semantic noop and protected import verification', async () => {
    const test = await fixture({ admit: async () => true }); test.store.quota(true);
    await expect(test.controller.submitProfileCheckIn(input())).rejects.toMatchObject({ code: 'COMMAND_NOT_READY' });
    test.store.quota(false); test.advance(1000); expect(await test.controller.journal.operations()).toEqual([]);
    test.api.failExecute(503); await test.controller.submitProfileCheckIn(input()); await test.controller.cancel('checkin:profile-a');
    expect((await test.controller.journal.get('checkin:profile-a'))?.state).toBe('cancelled'); expect(test.api.profileEffects).toBe(0);
    test.api.failExecute(0); expect(await test.controller.submitProfileCheckIn(input('profile-a', 'real-checkin'))).toMatchObject({ confirmed: true });
    const length = test.visible.playerLedger.length;
    expect(await test.controller.submitProfileCheckIn(input('profile-a', 'already-here'))).toMatchObject({ confirmed: true, noop: true });
    expect(test.visible.playerLedger).toHaveLength(length); expect(test.api.profileEffects).toBe(1);
    const source = await fixture({ admit: async () => true }); source.api.loseAck();
    await source.controller.submitProfileCheckIn(input()); const bundle = await source.controller.exportProtected('synthetic protected recovery passphrase');
    const target = await fixture({ api: source.api, baseline: initialState() });
    await target.controller.importProtected(bundle, 'synthetic protected recovery passphrase'); source.api.setFeedOffline(false); await target.controller.replay();
    expect(source.api.sent).toHaveLength(1); expect(source.api.profileEffects).toBe(1);
    expect((await target.controller.journal.get('checkin:profile-a'))?.state).toBe('applied');
  }, 15000);

  it('retains a mismatched profile acknowledgement without promoting pending markers into club presence', async () => {
    const test = await fixture({ admit: async () => true }); const execute = test.api.transport.execute;
    test.api.transport.execute = async (command) => {
      const result = await execute(command); test.api.setFeedOffline(true);
      if (typeof result !== 'object' || result === null) throw new Error('Fixture acknowledgement missing.');
      return { ...result, operationId: 'wrong-operation' };
    };
    expect(await test.controller.submitProfileCheckIn(input())).toMatchObject({ confirmed: false, conflict: true });
    expect((await test.controller.journal.get('checkin:profile-a'))).toMatchObject({ state: 'conflict', error: 'COMMAND_ACK_MISMATCH' });
    expect(test.visible.interests).toEqual([]); expect(test.visible.playerLedger).toHaveLength(1); expect(test.api.profileEffects).toBe(1);
    test.api.setFeedOffline(false); test.advance(1000); await test.controller.lookup('checkin:profile-a');
    expect(test.visible.playerLedger.filter((row) => row.type === 'Check-In')).toHaveLength(1); expect(test.api.sent).toHaveLength(1);
  });

  it('withholds business confirmation when an acknowledged durable feed cursor has not reached the room projection', async () => {
    const test = await fixture({ admit: async () => true, failProjectionOnce: true });
    expect(await test.controller.submitProfileCheckIn(input())).toMatchObject({ confirmed: false, serverCommitted: true });
    expect(test.visible.interests).toEqual([]); expect(test.visible.playerLedger).toHaveLength(1);
    expect((await test.controller.journal.state()).cursor).toBe(2); expect(test.controller.getSnapshotAdmission().ready).toBe(false);
    test.advance(10_000); await test.controller.replay();
    expect(test.recoveries).toBe(1); expect(test.visible.playerLedger.filter((row) => row.type === 'Check-In')).toHaveLength(1);
    expect(test.api.profileEffects).toBe(1); expect(test.api.sent).toHaveLength(1);
  });

  it('recovers the exact pre-union encrypted arrival shape and protected import, then commits an unrelated profile without a competing snapshot', async () => {
    const store = storeFixture(); const binding = ctx(); const encoder = new TextEncoder();
    const digest = async (value: string) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value))), (byte) => byte.toString(16).padStart(2, '0')).join('');
    const scope = await digest(`${binding.accountKey}\u0000${binding.principalId}`); const accountRef = await digest(binding.accountKey);
    const key = await store.backend.ensureKey(await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']));
    const encrypt = async (id: string, value: unknown): Promise<CommandCipher> => {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      return { iv: iv.buffer, ciphertext: await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(`${scope}:${id}`) }, key, encoder.encode(JSON.stringify(value))) };
    };
    const timestamp = new Date(at).toISOString();
    const command: WaitlistArrivalCommand = { protocol: managementCommandProtocol, accountKey: binding.accountKey, operationId: 'legacy-arrival',
      type: 'waitlist.arrive', interestId: 'legacy-interest', precondition: { status: 'Interested', gameId: 'game-one', profileId: 'profile-a', timestamp } };
    const projection: ArrivalCommandProjection = { operationId: command.operationId, interestId: command.interestId, before: { status: 'Interested', timestamp }, order: 0,
      delta: { type: 'waitlist.arrive', interestId: command.interestId, gameId: 'game-one', profileId: 'profile-a', status: 'Arrived', timestamp, arrivedAt: timestamp, manualEdits: { status: timestamp } } };
    const metadata = await encrypt('metadata', { schemaVersion: 1, accountKey: binding.accountKey, principalId: binding.principalId,
      cursor: 1, checkpointRevision: 1, canonicalFloor: 2, nextOrder: 1 });
    const record = { schemaVersion: 1, command, projection, dependencies: [], state: 'pending', createdAt: timestamp, attempts: 0, nextAttemptAt: 0 };
    const commandKey = `command:${command.operationId}`; const projectionKey = `projection:${await digest(command.interestId)}`;
    const puts = [{ key: commandKey, value: await encrypt(commandKey, record) },
      { key: projectionKey, value: await encrypt(projectionKey, { schemaVersion: 1, projection, provisional: true, revision: 0 }) }];
    const cipherBytes = (cipher: CommandCipher) => cipher.iv.byteLength + cipher.ciphertext.byteLength + 256;
    await store.backend.commit(scope, null, { version: 2, accountRef, pendingCount: 1,
      byteCount: cipherBytes(metadata) + 256 + puts.reduce((sum, row) => sum + cipherBytes(row.value), 0), metadata }, puts, []);
    const source = initialState(); source.interests = [{ id: 'legacy-interest', profileId: 'profile-a', playerName: source.profiles[0].name,
      gameId: 'game-one', status: 'Interested', timestamp, interestedAt: timestamp, notes: 'Preserved legacy operational note' }];
    const api = apiFixture(source); const test = await fixture({ store, api, baseline: source, admit: async () => true });
    expect((await test.controller.journal.get(command.operationId))).toEqual(record);
    expect((await test.controller.journal.state()).knownCommandTypes).toEqual([]);
    expect(test.canonical.interests[0].status).toBe('Interested'); expect(test.visible.interests[0].status).toBe('Arrived');
    const password = 'synthetic legacy recovery passphrase'; const exported = await test.controller.exportProtected(password);
    const imported = await fixture({ api, baseline: source }); await imported.controller.importProtected(exported, password);
    expect((await imported.controller.journal.get(command.operationId))).toMatchObject({ command, projection, needsReceiptVerification: true });
    await imported.controller.replay(); expect(api.sent).toEqual([]); expect((await imported.controller.journal.get(command.operationId))?.state).toBe('conflict');
    expect(await test.controller.submitProfileCheckIn(input('profile-b'))).toMatchObject({ confirmed: true });
    expect(api.sent.find((row) => row.operationId === command.operationId)).toEqual(command); expect(api.profileEffects).toBe(1);
    expect(test.visible.playerLedger.filter((row) => row.type === 'Check-In')).toHaveLength(1); expect(test.recoveries).toBe(0);
    const foreign = await createManagementCommandJournal({ backend: storeFixture().backend, context: { ...ctx(), accountKey: 'different-venue' } });
    await expect(foreign.importProtected(exported, password)).rejects.toMatchObject({ code: 'COMMAND_RECOVERY_IDENTITY' });
  }, 15000);

  it('keeps a profile review intent across denied replacement admission, atomic quota failure and restart, then replaces with one new committed ID', async () => {
    let allowed = true; const test = await fixture({ admit: async () => allowed }); test.api.conflicts.add('profile-a');
    await test.controller.submitProfileCheckIn(input()); const original = await test.controller.journal.get('checkin:profile-a');
    expect(original?.state).toBe('conflict'); const cancel = test.api.transport.cancel; let cancellationCalls = 0;
    test.api.transport.cancel = async (command) => { cancellationCalls += 1; return cancel(command); };
    allowed = false;
    await expect(test.controller.retryProfileCheckIn('checkin:profile-a', input().precondition)).rejects.toMatchObject({ code: 'COMMAND_ONLINE_REQUIRED' });
    expect(cancellationCalls).toBe(0); expect(await test.controller.journal.get('checkin:profile-a')).toEqual(original);
    allowed = true; test.store.quotaCommands(true);
    await expect(test.controller.retryProfileCheckIn('checkin:profile-a', input().precondition)).rejects.toMatchObject({ name: 'QuotaExceededError' });
    expect(cancellationCalls).toBe(1); expect(await test.controller.journal.get('checkin:profile-a')).toEqual(original);
    expect(await test.controller.journal.operations()).toHaveLength(1); expect(test.api.profileEffects).toBe(0); test.controller.dispose();
    test.store.quotaCommands(false); const restarted = await fixture({ store: test.store, api: test.api, admit: async () => true });
    expect(restarted.statuses.at(-1)?.conflicts).toMatchObject([{ operationId: 'checkin:profile-a', profileId: 'profile-a' }]);
    test.api.conflicts.delete('profile-a'); const result = await restarted.controller.retryProfileCheckIn('checkin:profile-a', input().precondition);
    expect(result).toMatchObject({ queued: true, confirmed: true }); expect(result.operationId).not.toBe('checkin:profile-a');
    expect((await restarted.controller.journal.get(result.operationId))).toMatchObject({ replacementOf: 'checkin:profile-a', state: 'applied' });
    expect((await restarted.controller.journal.get('checkin:profile-a'))).toMatchObject({ state: 'cancelled', acknowledgement: { status: 'conflict' } });
    expect(test.api.profileEffects).toBe(1); expect(restarted.visible.playerLedger.filter((row) => row.type === 'Check-In')).toHaveLength(1);
    expect((await restarted.controller.journal.state()).pendingCount).toBe(0);
  });

  it('atomically replaces arrival review intent only after a matching fence and preserves it on offline or quota failure across restart', async () => {
    const source = initialState(); const timestamp = new Date(at).toISOString();
    source.interests = [{ id: 'arrival-interest', profileId: 'profile-a', playerName: source.profiles[0].name, gameId: 'game-one',
      status: 'Interested', timestamp, interestedAt: timestamp, notes: 'Preserved note' }];
    const api = apiFixture(source); const test = await fixture({ api, baseline: source }); api.conflicts.add('arrival-interest');
    const precondition: WaitlistArrivalCommand['precondition'] = { status: 'Interested', profileId: 'profile-a', gameId: 'game-one', timestamp };
    await test.controller.enqueueArrival({ interestId: 'arrival-interest', operationId: 'arrival-original', precondition }); await test.controller.replay();
    const original = await test.controller.journal.get('arrival-original'); expect(original?.state).toBe('conflict');
    api.setOffline(true);
    await expect(test.controller.retryConflict('arrival-original', { precondition })).rejects.toMatchObject({ code: 'COMMAND_RESOLUTION_UNCONFIRMED' });
    expect(await test.controller.journal.get('arrival-original')).toEqual(original); api.setOffline(false); test.store.quotaCommands(true);
    await expect(test.controller.retryConflict('arrival-original', { precondition })).rejects.toMatchObject({ name: 'QuotaExceededError' });
    expect(await test.controller.journal.get('arrival-original')).toEqual(original); expect(await test.controller.journal.operations()).toHaveLength(1);
    test.controller.dispose(); test.store.quotaCommands(false);
    const restarted = await fixture({ store: test.store, api, baseline: source });
    expect(restarted.statuses.at(-1)?.conflicts).toMatchObject([{ operationId: 'arrival-original', interestId: 'arrival-interest' }]);
    api.conflicts.delete('arrival-interest'); const replacement = await restarted.controller.retryConflict('arrival-original', { precondition });
    expect(replacement.operationId).not.toBe('arrival-original');
    expect((await restarted.controller.journal.state()).pendingCount).toBe(1);
    expect((await restarted.controller.journal.get('arrival-original'))).toMatchObject({ state: 'cancelled' });
    expect((await restarted.controller.journal.get(replacement.operationId))).toMatchObject({ state: 'pending', replacementOf: 'arrival-original' });
    await restarted.controller.replay(); expect(restarted.canonical.interests[0].status).toBe('Arrived');
    expect(api.sent).toHaveLength(2); expect(restarted.visible.playerLedger).toHaveLength(1); expect((await restarted.controller.journal.state()).pendingCount).toBe(0);
  });

  it('retains encrypted profile protocol knowledge after receipt/proof compaction and restart with capability admission unknown', async () => {
    const test = await fixture({ admit: async () => true }); await test.controller.submitProfileCheckIn(input());
    await test.controller.journal.checkpoint(test.api.revision);
    const interest = test.canonical.interests[0];
    for (let index = 0; index < 129; index += 1) {
      const command: WaitlistArrivalCommand = { protocol: managementCommandProtocol, accountKey: ctx().accountKey, operationId: `after-profile:${index}`,
        type: 'waitlist.arrive', interestId: interest.id, precondition: { status: 'Arrived', profileId: interest.profileId, gameId: interest.gameId, timestamp: interest.timestamp } };
      await test.controller.journal.enqueue(command, { operationId: command.operationId, interestId: interest.id, before: { status: 'Arrived', timestamp: interest.timestamp },
        delta: { type: 'waitlist.arrive', interestId: interest.id, profileId: interest.profileId, gameId: interest.gameId, status: 'Arrived',
          timestamp: interest.timestamp, arrivedAt: interest.arrivedAt ?? interest.timestamp, manualEdits: { status: interest.timestamp } } });
      const raw = await test.api.transport.execute(command);
      const receipt = decodeCommandAcknowledgement(raw, command); if (!receipt) throw new Error('Fixture noop receipt was invalid.');
      await test.controller.journal.update(command.operationId, (row) => ({ ...row, state: 'applied', acknowledgement: receipt }));
    }
    await test.controller.journal.compactCompletedReceipts();
    expect(await test.controller.journal.get('checkin:profile-a')).toBeUndefined();
    expect((await test.controller.journal.operations()).every((row) => row.command.type === 'waitlist.arrive')).toBe(true);
    expect([...test.store.records.values()].flatMap((rows) => [...rows.keys()]).filter((key) => key.startsWith('canonical:'))).toEqual([]);
    test.controller.dispose(); test.api.setFeedOffline(true);
    const restarted = await fixture({ store: test.store, api: test.api, baseline: test.canonical, baselineRevision: 2 });
    expect((await restarted.controller.journal.state()).knownCommandTypes).toContain('profile.checkIn');
    expect(restarted.statuses.at(-1)?.knownCommandTypes).toContain('profile.checkIn');
    await expect(restarted.controller.submitProfileCheckIn(input('profile-b'))).rejects.toMatchObject({ code: 'COMMAND_ONLINE_REQUIRED' });
    expect(test.api.profileEffects).toBe(1);
  }, 15000);

  it('learns profile protocol use atomically from another device typed canonical event without a local intent', async () => {
    const baseline = initialState(); const api = apiFixture(baseline);
    await api.transport.execute({ protocol: managementCommandProtocol, accountKey: ctx().accountKey, type: 'profile.checkIn', ...input() });
    const test = await fixture({ api, baseline });
    expect(await test.controller.journal.operations()).toEqual([]);
    expect((await test.controller.journal.state()).knownCommandTypes).toEqual(['profile.checkIn']);
    expect(test.visible.playerLedger.filter((row) => row.type === 'Check-In')).toHaveLength(1);
  });

  it.each([
    ['unknown type', ['future.unknown']], ['duplicate type', ['profile.checkIn', 'profile.checkIn']],
    ['too many types', ['waitlist.arrive', 'profile.checkIn', 'profile.checkIn']], ['null field', null], ['non-array field', 'profile.checkIn']
  ] as const)('fails closed on encrypted command-type knowledge with %s', async (_label, invalid) => {
    const store = storeFixture(); await createManagementCommandJournal({ backend: store.backend, context: ctx() });
    const [entry] = [...store.heads]; const key = await store.backend.getKey(); if (!entry || !key) throw new Error('Protected fixture header is missing.');
    const [scope, previous] = entry; const encoder = new TextEncoder();
    const raw: unknown = JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: previous.metadata.iv,
      additionalData: encoder.encode(`${scope}:metadata`) }, key, previous.metadata.ciphertext)));
    if (!commandRecord(raw)) throw new Error('Fixture metadata is invalid.'); raw.knownCommandTypes = invalid;
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(`${scope}:metadata`) }, key, encoder.encode(JSON.stringify(raw)));
    const corrupted = { ...previous, byteCount: previous.byteCount + ciphertext.byteLength - previous.metadata.ciphertext.byteLength,
      metadata: { iv: iv.buffer, ciphertext } };
    store.heads.set(scope, corrupted);
    await expect(createManagementCommandJournal({ backend: store.backend, context: ctx() })).rejects.toMatchObject({ code: 'COMMAND_STORAGE_INVALID' });
    expect(store.heads.get(scope)).toEqual(corrupted); expect([...store.records.values()].flatMap((rows) => [...rows.keys()])).toEqual([]);
  });
});
