import { useEffect, useRef, useState } from 'react';
import { getAccountKeyFromState, safeAccountKeyPart } from '../../../domain/licensing';
import type { AppState } from '../../../domain/types';
import type { CommandSessionOptions, ManagementCommandSession, ManagementCommandSessionStatus } from '../../../app/persistence/commands/session';

const disabled = (): ManagementCommandSessionStatus => ({ mode: 'disabled', pendingInterestIds: new Set(), pendingProfileIds: new Set(), profileCheckInEnabled: false, profileCheckInRouted: false, retainedCount: 0 });

/** Keep the encrypted journal and replay engine outside the initial renderer bundle. */
export function useManagementCommands(options: Omit<CommandSessionOptions, 'isLive' | 'onStatus'> & { state: AppState; hasAuthenticated: boolean }) {
  const current = useRef(options); current.current = options;
  const session = useRef<ManagementCommandSession | undefined>(undefined);
  const generation = useRef(0);
  const access = options.state.settings.pilotAccess;
  const username = options.state.settings.accountLogin?.username.trim().toLowerCase() || '';
  const supported = typeof indexedDB !== 'undefined' && Boolean(globalThis.crypto?.subtle)
    && (!window.tableManagerDesktop || Boolean(window.tableManagerDesktop.executeManagementCommand));
  const eligible = supported && options.hasAuthenticated && Boolean(access?.licenseId && username)
    && getAccountKeyFromState(options.state) !== safeAccountKeyPart(access?.authorizationCode || '');
  const binding = `${getAccountKeyFromState(options.state)}\u0000${access?.licenseId}\u0000${username}`;
  const currentBinding = useRef(binding); currentBinding.current = binding;
  const viewBinding = `${binding}\u0000${eligible}`;
  const fallback = (): ManagementCommandSessionStatus => eligible ? { ...disabled(), mode: 'loading', profileCheckInRouted: true } : disabled();
  const [bound, setBound] = useState(() => ({ binding: viewBinding, view: fallback() }));
  const view = bound.binding === viewBinding ? bound.view : fallback();
  const setView = (next: ManagementCommandSessionStatus) => setBound({ binding: viewBinding, view: next });
  useEffect(() => {
    const run = ++generation.current;
    session.current?.dispose(); session.current = undefined;
    if (!eligible) {
      setBound((previous) => ({ binding: viewBinding, view: { ...disabled(), retainedCount: previous.binding === viewBinding ? previous.view.retainedCount : 0 } }));
      if (supported) {
        void import('../../../app/persistence/commands/storage').then((module) => module.createIndexedDbCommandBackend().heads())
          .then((heads) => { if (generation.current === run) setView({ ...disabled(), retainedCount: heads.reduce((count, row) => count + row.head.pendingCount, 0) }); })
          .catch(() => undefined);
      }
      return;
    }
    setView({ ...disabled(), mode: 'loading', profileCheckInRouted: true });
    const isLive = () => generation.current === run && current.current.hasAuthenticated && currentBinding.current === binding;
    void import('../../../app/persistence/commands/session').then(async (module) => {
      if (!isLive()) return;
      const created = await module.createManagementCommandSession({
        getState: () => current.current.getState(), authenticated: () => current.current.authenticated(), isLive,
        snapshotPending: () => current.current.snapshotPending(), onState: (state) => { if (isLive()) current.current.onState(state); },
        onArrivalConfirmed: (interestId) => { if (isLive()) return current.current.onArrivalConfirmed?.(interestId); },
        onStatus: (status) => { if (isLive()) setView(status); }
      });
      if (isLive()) session.current = created; else created.dispose();
    }).catch((error) => { if (isLive()) setView({ ...disabled(), mode: 'unavailable', profileCheckInRouted: true, error: error instanceof Error ? error.message : 'Protected pending work is unavailable. Retain this app data for recovery.' }); });
    return () => { generation.current += 1; session.current?.dispose(); session.current = undefined; };
  }, [binding, eligible]);
  const isCurrentBinding = () => currentBinding.current === binding && current.current.authenticated();
  const getSession = () => eligible && isCurrentBinding() && session.current?.isCurrent() ? session.current : undefined;
  return {
    ...view,
    enabled: eligible && view.mode !== 'disabled',
    isCurrentBinding,
    getSession,
    getSnapshotContext: () => {
      if (currentBinding.current !== binding) throw new Error('The original venue or account is no longer active.');
      if (!eligible) return undefined;
      const active = getSession();
      if (!active) throw new Error('Preparing protected pending work. Wait for room recovery before accepting this action.');
      return active.getSnapshotContext();
    }
  };
}
