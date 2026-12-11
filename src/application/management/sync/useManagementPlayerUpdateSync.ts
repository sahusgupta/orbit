import { useEffect, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import type { AppState, PersistedAppState } from '../../../domain/types';
import { normalizeState } from '../../../domain/state';
import { getAccountKeyFromState } from '../../../domain/licensing';
import {
  hasManagementDesktopPersistence,
  loadDesktopManagementStateForAccount,
  loadManagementStateFromLocalBridge,
  publishStateToLocalOrbitBridge
} from '../../../app/persistence/managementPersistence';
import { saveBrowserManagementState } from '../../../app/persistence/browserStateRepository';

type ManagementSaveStatus =
  | { state: 'idle'; message: string }
  | { state: 'saving'; message: string }
  | { state: 'saved'; message: string }
  | { state: 'error'; message: string };

type ManagementPlayerUpdateSyncOptions = {
  activeAccountKey: string;
  announceIncomingPlayerRequest: (previousState: AppState, nextState: AppState) => void;
  hasAuthenticated: boolean;
  isManagementSavePending: (accountKey: string) => boolean;
  setSaveStatus: (status: ManagementSaveStatus) => void;
  setState: Dispatch<SetStateAction<AppState>>;
  clearUndo: () => void;
  state: AppState;
  stateRef: MutableRefObject<AppState>;
  onAuthoritativeState?: (state: AppState, revision?: number) => void | Promise<void>;
  pollEnabled?: boolean;
};

const incomingPlayerOperationKeys = [
  'physicalTables',
  'buyIns',
  'timeFeeLogs',
  'dropLogs',
  'dealerAssignments',
  'handCountLogs',
  'tableEvents',
  'correctionLog',
  'profiles',
  'interests',
  'sessions',
  'playerSessions',
  'playerLedger',
  'staffRequests',
  'selfCheckIn'
] as const satisfies ReadonlyArray<keyof AppState>;

const hasSameIncomingPlayerOperations = (latestState: AppState, remoteState: AppState) =>
  incomingPlayerOperationKeys.every((key) =>
    JSON.stringify(latestState[key]) === JSON.stringify(remoteState[key])
  );

// A full-state writer may advance its revision only with the corresponding
// complete canonical projection. Retain only the current authenticated context
// and a still-valid, locally verified staff selection.
export const adoptCanonicalManagementState = (latest: AppState, remote: PersistedAppState): AppState => {
  const normalized = normalizeState(remote);
  if (getAccountKeyFromState(latest) !== getAccountKeyFromState(normalized)) throw new Error('The canonical state belongs to another venue.');
  const selected = latest.settings.staffAccounts.find((staff) => staff.id === latest.settings.activeStaffId);
  const canonicalStaff = normalized.settings.staffAccounts.find((staff) => staff.id === selected?.id);
  const selectionValid = selected && canonicalStaff?.active && canonicalStaff.role === selected.role
    && canonicalStaff.pinHash === selected.pinHash && canonicalStaff.pinSalt === selected.pinSalt;
  return { ...normalized, settings: { ...normalized.settings, pilotAccess: latest.settings.pilotAccess,
    activeStaffId: selectionValid ? selected.id : undefined } };
};

export const mergeIncomingPlayerOperations = (latestState: AppState, remoteState: AppState): AppState => ({
  ...latestState,
  // Keep balances, receipts, and activity from the same authoritative snapshot.
  physicalTables: remoteState.physicalTables,
  buyIns: remoteState.buyIns,
  timeFeeLogs: remoteState.timeFeeLogs,
  dropLogs: remoteState.dropLogs,
  dealerAssignments: remoteState.dealerAssignments,
  handCountLogs: remoteState.handCountLogs,
  tableEvents: remoteState.tableEvents,
  correctionLog: remoteState.correctionLog,
  profiles: remoteState.profiles,
  interests: remoteState.interests,
  sessions: remoteState.sessions,
  playerSessions: remoteState.playerSessions,
  playerLedger: remoteState.playerLedger,
  staffRequests: remoteState.staffRequests,
  selfCheckIn: remoteState.selfCheckIn
});

export const useManagementPlayerUpdateSync = ({
  activeAccountKey,
  announceIncomingPlayerRequest,
  hasAuthenticated,
  isManagementSavePending,
  setSaveStatus,
  setState,
  clearUndo,
  state,
  stateRef,
  onAuthoritativeState,
  pollEnabled = true
}: ManagementPlayerUpdateSyncOptions) => {
  useEffect(() => {
    if (!pollEnabled || !hasAuthenticated || !activeAccountKey || hasManagementDesktopPersistence()) return;
    let cancelled = false;
    let bridgeInitialized = false;
    let syncInFlight = false;

    const syncLocalPlayerUpdates = async () => {
      if (cancelled || syncInFlight || isManagementSavePending(activeAccountKey)) return;
      syncInFlight = true;
      const stateWhenLoadStarted = stateRef.current;
      try {
        const record = await loadManagementStateFromLocalBridge(activeAccountKey);
        if (cancelled || isManagementSavePending(activeAccountKey) || stateRef.current !== stateWhenLoadStarted) return;
        if (record.status === 'missing') {
          if (!bridgeInitialized) {
            const published = await publishStateToLocalOrbitBridge(stateRef.current);
            bridgeInitialized = Boolean(published?.ok);
          }
          return;
        }
        if (record.status === 'unavailable') return;
        bridgeInitialized = true;
        if (cancelled || !record.state) return;
        const latestState = stateRef.current;
        const remoteState = adoptCanonicalManagementState(latestState, record.state);
        await onAuthoritativeState?.(remoteState, record.revision);
        if (cancelled || isManagementSavePending(activeAccountKey) || stateRef.current !== stateWhenLoadStarted) return;
        if (JSON.stringify(latestState) === JSON.stringify(remoteState)) return;
        announceIncomingPlayerRequest(latestState, remoteState);
        const mergedState = remoteState;
        clearUndo();
        stateRef.current = mergedState;
        setState(mergedState);
        saveBrowserManagementState(mergedState);
        setSaveStatus({ state: 'saved', message: 'Player operations synced' });
      } catch {
        // The local bridge is optional when Core is running without the linked dev command.
      } finally {
        syncInFlight = false;
      }
    };

    void syncLocalPlayerUpdates();
    const timer = window.setInterval(() => void syncLocalPlayerUpdates(), 1500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [activeAccountKey, hasAuthenticated, pollEnabled]);

  useEffect(() => {
    if (!pollEnabled || !hasAuthenticated || !activeAccountKey || !hasManagementDesktopPersistence() || !state.settings.pilotAccess) return;
    let cancelled = false;
    let syncInFlight = false;

    const syncDesktopApiUpdates = async () => {
      if (cancelled || syncInFlight || isManagementSavePending(activeAccountKey)) return;
      syncInFlight = true;
      const stateWhenLoadStarted = stateRef.current;
      try {
        const record = await loadDesktopManagementStateForAccount(state.settings.pilotAccess!);
        if (cancelled || !record?.state || record.authoritative === false ||
          isManagementSavePending(activeAccountKey) || stateRef.current !== stateWhenLoadStarted) return;
        const latestState = stateRef.current;
        const remoteState = adoptCanonicalManagementState(latestState, record.state);
        await onAuthoritativeState?.(remoteState, record.revision);
        if (cancelled || isManagementSavePending(activeAccountKey) || stateRef.current !== stateWhenLoadStarted) return;
        if (JSON.stringify(latestState) === JSON.stringify(remoteState)) return;

        announceIncomingPlayerRequest(latestState, remoteState);
        const mergedState = remoteState;
        clearUndo();
        stateRef.current = mergedState;
        setState(mergedState);
        saveBrowserManagementState(mergedState);
        setSaveStatus({ state: 'saved', message: 'Player operations synced' });
      } catch {
        // The next authoritative API poll retries without accepting cache data as a commit.
      } finally {
        syncInFlight = false;
      }
    };

    void syncDesktopApiUpdates();
    const timer = window.setInterval(() => void syncDesktopApiUpdates(), 3_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [activeAccountKey, hasAuthenticated, state.settings.pilotAccess?.licenseId, pollEnabled]);
};
