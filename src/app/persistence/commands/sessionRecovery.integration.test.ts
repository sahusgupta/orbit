import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppState } from '../../../domain/types';
import type { ManagementCommandBackend } from './storage';

const boundary = vi.hoisted(() => ({ backend: undefined as ManagementCommandBackend | undefined,
  load: vi.fn(), revision: 1 }));
vi.mock('./storage', async (original) => {
  const actual = await original<typeof import('./storage')>();
  return { ...actual, createIndexedDbCommandBackend: () => {
    if (!boundary.backend) throw new Error('Expected the synthetic command backend.');
    return boundary.backend;
  } };
});
vi.mock('../managementPersistence', () => ({ loadDesktopManagementStateForAccount: () => boundary.load(),
  getManagementDurablePendingAdmission: () => ({ pending: false }) }));

import { recordingState, recordingStore } from './recordingTestSupport';
import { createManagementCommandSession } from './session';

describe('canonical recovery with the real command controller and journal', () => {
  beforeEach(() => {
    boundary.backend = recordingStore().backend; boundary.revision = 1;
    boundary.load.mockReset();
    boundary.load.mockImplementation(async () => ({ accountKey: 'recording-fixture', revision: boundary.revision,
      state: recordingState(), authoritative: true }));
    vi.stubGlobal('window', { tableManagerDesktop: {
      getPersistenceCapabilities: async () => ({ ok: true, commands: { enabled: true,
        protocol: 'management-commands-v1', maximumCommandBytes: 16384 } }),
      executeManagementCommand: async () => ({ ok: false, httpStatus: 503 }),
      loadManagementChanges: async ({ afterRevision }: { afterRevision: number }) => ({ ok: true,
        protocol: 'management-changes-v1', accountKey: 'recording-fixture', afterRevision,
        currentRevision: boundary.revision, nextRevision: boundary.revision, hasMore: false, events: [] }),
      lookupManagementCommand: async () => ({ ok: false, httpStatus: 404 }),
      cancelManagementCommand: async () => ({ ok: false, httpStatus: 503 }),
      recordClientEvent: async () => ({ ok: true })
    } });
  });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it.each(['snapshot recovery', 'canonical adoption'] as const)(
    'retains a newer controller pause after an older %s finishes accepting its checkpoint', async (kind) => {
      let current: AppState = recordingState();
      const session = await createManagementCommandSession({ getState: () => current, authenticated: () => true,
        isLive: () => true, snapshotPending: () => false, onState: next => { current = next; }, onStatus: () => undefined });
      let release: (() => void) | undefined;
      try {
        await vi.waitFor(() => expect(session.getView().mode).toBe('active'));
        const controller = session.getController();
        if (!controller) throw new Error('Expected the real canonical controller.');
        const accept = controller.acceptCheckpoint.bind(controller);
        let accepted = false;
        vi.spyOn(controller, 'acceptCheckpoint').mockImplementationOnce(async revision => {
          await accept(revision);
          accepted = true;
          await new Promise<void>(resolve => { release = resolve; });
        });
        boundary.revision = 3;
        if (kind === 'snapshot recovery') session.getSnapshotContext();
        const older = kind === 'snapshot recovery' ? session.snapshotFinished(false)
          : session.acceptCheckpoint(recordingState(), 3);
        await vi.waitFor(() => expect(accepted).toBe(true));
        boundary.revision = 4;
        const newer = { ...recordingState(), scriptTemplates: ['Verified newer room'] };
        await session.acceptCheckpoint(newer, 4);
        expect(session.getSnapshotContext()).toEqual({ expectedRevision: 4 });
        expect(controller.getSnapshotAdmission().ready).toBe(false);
        if (!release) throw new Error('Expected the paused old checkpoint acceptance.');
        release(); await older;
        expect(session.getView().mode).toBe('loading');
        expect(controller.getSnapshotAdmission().ready).toBe(false);
        expect(session.getCanonicalState().scriptTemplates).toEqual(newer.scriptTemplates);
        expect((await controller.journal.state()).cursor).toBe(4);
        expect(() => session.getSnapshotContext()).toThrow();
      } finally { release?.(); session.dispose(); }
    }
  );
});
