import { getTimeRemainingSeconds } from './domain/operations';
import { decodeVenueCoordinate } from './domain/venueCoordinate';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  BadgeCheck,
  Bell,
  ChevronRight,
  Download,
  KeyRound,
  LockKeyhole,
  Plus,
  Users,
  X
} from 'lucide-react';
import branding from '../branding.config.json';
import type {
  Player as PokerTablePlayer,
  PokerTableDealerControl,
  PokerTableRevenueEstimate
} from './components/PokerTable';
import AppShell, { type PrimaryDestination, type ShellCommand } from './components/AppShell';
import FloorView from './components/FloorView';
import StaffPinDialog from './components/StaffPinDialog';
import {
  createBackupEnvelope,
  getGameFrequencyRank,
  getTimerStatusFromSeconds,
  readBackupEnvelope,
  resolveGameId
} from './lib/appCore';
import { createRoomDataExport, downloadTextFile } from './lib/dataExport';
import { buildFloorActivityItems } from './features/floor/floorActivity';
import { AccountRecoveryValidationError, recoverAccountLogin } from './lib/accountRecovery';
import { resolveOwnerRecoveryState, type OwnerRecoveryResult } from './application/management/ownerRecoveryState';
import { getActivePlayerSessionForProfile as getActiveProfileSession, isProfileCheckedIntoClub } from '../apps/api/src/shared/managementClubEntry.mjs';
import {
  findUniqueProfileReference,
  hasProfileReference
} from './lib/profileRelationships';
import { sendFirebasePasswordResetEmail, signInOrCreateFirebaseEmailAccount, signInToFirebaseWithEmail, signOutOfFirebase } from './lib/firebaseAuthFacade';
import { RecoveryBoundary } from './components/RecoveryBoundary';
import { getBalancePlans, parseGroupMeMessages, type BalancePlanResult } from './lib/resultBuilders';
import { validateLocalImport } from './lib/fileImportValidation';
import {
  nextYearDate,
  normalizeState,
  nowIso,
  seedState,
  todayDate,
  uid
} from './domain/state';
import type { ProfileImportContext } from './domain/profileImport';
import { loadProfileImport } from './lib/profileImportLoader';
import {
  correctWaitlistInterestTimestamp,
  ensureWaitlistInterest,
  getWaitlistDemandPrompt,
  patchWaitlistInterest,
  removeWaitlistInterest,
  upsertWaitlistInterest,
  type WaitlistDemandPrompt
} from './application/management/waitlistCommands';
import {
  getActivePlayerSessionsForTable,
  getAvailableSeatNumber as getAvailableSeatNumberFromState,
  movePlayerToTable as movePlayerToTableInState,
  seatPlayerInState as seatPlayerWithCommand,
  type SeatPlayerPayload,
  type SeatPlayerResult
} from './application/management/seatingCommands';
import {
  addPlayerBuyIn,
  addPlayerTime as addPlayerTimeInState,
  applySavedPlayerTimeCredit,
  assignTableDealer,
  correctPlayerSession,
  deductUnconsumedPlayerTime,
  endTableDealerAssignment,
  getPlayerSeatChangeError,
  markInterestPlayerLeft,
  markPlayerSessionLeft as markPlayerSessionLeftInState,
  pauseAndStorePlayerTimeCredit,
  recordTableDrop,
  recordTableHands,
  setTableCollectionMode as setTableCollectionModeInState
} from './application/management/playerSessionCommands';
import {
  applyDefaultTableCap,
  createBalancedTable as createBalancedTableInState,
  createDemandFormingTable,
  createFormingTable,
  createPhysicalTable as createPhysicalTableInState,
  createPlannedTable,
  startTableWithPlayers,
  switchRunningTableGame
} from './application/management/tableCommands';
import {
  correctTableTimestamp,
  recordTableLifecycleEvent,
  updateTableSession
} from './application/management/tableLifecycleCommands';
import {
  clearTableInState,
  deleteTableInState,
  mergeTableInState
} from './application/management/tableOperationsCommands';
import {
  buildPlayerProfile as buildPlayerProfileInState,
  archiveProfile as archivePlayerProfileInState,
  checkProfileIntoClub,
  createActiveMemberProfile,
  mergeDuplicateProfiles as mergeDuplicateProfilesInState,
  removeProfileFromClub as removeProfileFromClubInState,
  restoreProfile as restorePlayerProfileInState,
  saveEditedProfile
} from './application/management/profileCommands';
import {
  approveMembershipRequest as approveMembershipRequestInState,
  approvePlayerIdentity as approvePlayerIdentityInState,
  markMembershipPaidInPerson as markMembershipPaidInPersonInState
} from './application/management/membershipCommands';
import {
  getNightCloseLockError,
  getNightCloseReopenError,
  lockNightClose,
  reopenNightClose as reopenNightCloseInState,
  saveNightClose as saveNightCloseInState,
  signNightClose as signNightCloseInState
} from './application/management/closeoutCommands';
import {
  activateStaffSelection,
  hasActiveStaffAdministrator,
  isStaffAdministratorRole,
  isValidStaffPin,
  type StaffSession
} from './application/management/staffSelection';
import {
  useStaffRequestNotifications,
  type StaffRequestNotice
} from './application/management/sync/staffRequestNotifications';
import { useManagementStartupSync } from './application/management/sync/useManagementStartupSync';
import { useManagementCommands } from './application/management/sync/useManagementCommands';
import type { ManagementCommand, RecordingCommandType, MovementCommandType, RecordingCommandResult } from './domain/managementCommands';
import type { ManagementCommandSession } from './app/persistence/commands/session';
import type { RecordingActionObservation } from './application/management/sync/recordingAction';
import type { ManagementSnapshotContext } from './app/persistence/managementPersistenceContracts';
import {
  useManagementStorageSync,
  useManagementUpdatePreservation
} from './application/management/sync/useManagementPersistenceEvents';
import { commitAuthoritativeTransition } from './application/management/sync/authoritativeTransition';
import { useManagementPlayerUpdateSync } from './application/management/sync/useManagementPlayerUpdateSync';
import { useManagementPilotAccessRefresh } from './application/management/sync/useManagementPilotAccessRefresh';
import { resolvePilotKeyImport } from './application/management/pilotKeyImport';
import {
  createManagementUndoEntry,
  restoreManagementUndoEntry,
  type ManagementUndoEntry
} from './application/management/managementUndo';
import {
  createTournamentActions,
  formatTournamentTime,
  getNextTournamentLevel,
  getTournamentActivePlayers,
  getTournamentAverageStack,
  getTournamentEntries,
  getTournamentLevel,
  getTournamentLevelRemainingSeconds,
  getTournamentPrizePool,
  useSelectedTournament,
  useTournamentSelectionRepair,
  useTournamentWorkspaceState
} from './features/tournaments/tournamentWorkspace';
import {
  createMembershipQrDialogActions,
  createNewProfileDraft,
  useMembershipQrScanner,
  usePlayerDialogState,
  useProfileFormState,
  useProfileWorkspaceSelectors
} from './features/profiles/profileWorkspace';
import {
  useSettingsWorkspaceState,
  useSettingsWorkspaceSync,
  type BackendStatus
} from './features/settings/settingsWorkspace';
import {
  getNightCloseWorkspace,
  toLocalDateValue,
  useReportingWorkspaceSelectors,
  useReportingWorkspaceState
} from './features/reporting/reportingWorkspace';
import { useFloorWorkspaceState } from './features/floor/floorWorkspace';
import {
  useGamesWorkspaceState,
  type GroupMeCandidate
} from './features/games/gamesWorkspace';
import {
  canUseRendererFirebaseAuth,
  getManagementPilotAccessValidator,
  loadDesktopManagementStateForAccount,
  loadExistingManagementStateForAccount,
  loadManagementState,
  loadManagementStateFromLocalBridge,
  saveManagementState,
  getManagementSaveAdmissionBytes,
  getManagementDurablePendingAdmission
} from './app/persistence/managementPersistence';
import { saveBrowserManagementState } from './app/persistence/browserStateRepository';
import { compactManagementUsageTelemetry, getManagementStatePayloadBytes, getManagementStatePayloadContributions, getManagementStatePayloadError } from './app/persistence/managementStatePayload';
import { checkpointSha256 } from './app/persistence/checkpointProtocol';
import { managementSaveOutcome, type ManagementMutationResult } from './application/management/mutationResult';
import {
  getCollectionProfile,
  getTableFinancialOverview
} from './domain/reporting';
import {
  getAccountKeyFromAccess,
  getAccountKeyFromState,
  hasPersistedSignIn,
  isPilotAccessActive,
  managementStorageKey as storageKey,
  persistSignIn,
  restorePersistedSignIn,
  type ManagementSessionBinding,
  touchPersistedSignIn,
  safeAccountKeyPart
} from './domain/licensing';
import { hashStaffPin, verifyStaffSecret } from './domain/staffAuth';
import {
  buildAnalyticalReportPayload,
  getAnalytics,
  type AnalyticalReportPayload
} from './domain/analytics';
import {
  getAverageStackForTable,
  getDemand,
  getPlayerLoggedHours,
  getRunningSessions,
  getSessionBuyIns,
  getStaffScripts,
  getViabilityState
} from './domain/operations';
import {
  activeInterestStatuses,
  getInClubInterests,
  getLikelyParticipants,
  getParticipantPool,
  getProfileForInterest,
  inactiveInterestStatuses
} from './domain/participants';
import type {
  AppRoute,
  AppState,
  CollectionProfile,
  GameConfig,
  GameSession,
  Interest,
  InterestStatus,
  PersistedAppState,
  PersistedStateRecord,
  PilotAccess,
  PlayerProfile,
  PlayerSession,
  StaffAccount,
  TableCap,
  TableEvent,
  TableEventType,
  TableTag,
  UsageEvent
} from './domain/types';
import './styles.css';

const BuilderView = React.lazy(() => import('./components/BuilderView'));
const KpisView = React.lazy(() => import('./components/KpisView'));
const ProfilesView = React.lazy(() => import('./components/ProfilesView'));
const SettingsView = React.lazy(() => import('./components/SettingsView'));
const SignalsView = React.lazy(() => import('./components/SignalsView'));
const SummaryView = React.lazy(() => import('./components/SummaryView'));
const TableView = React.lazy(() => import('./components/TableView'));
const TournamentsView = React.lazy(() => import('./components/TournamentsView'));
const TournamentTvView = React.lazy(() => import('./components/TournamentTvView'));
const TableLedgerDialog = React.lazy(() => import('./components/TableLedgerDialog'));
const ManagementPendingWork = React.lazy(() => import('./components/ManagementPendingWork'));
const SeatPickerDialog = React.lazy(() => import('./components/SeatPickerDialog'));
const CashOutDialog = React.lazy(() => import('./components/CashOutDialog'));

const withRouteLoadingBoundary = (
  content: React.ReactNode,
  loadingVariant: 'default' | 'table-view' | 'tournament-tv' = 'default'
) => (
  <RecoveryBoundary label="This workspace">
    <React.Suspense fallback={(
      <main
        className={loadingVariant === 'default' ? 'route-skeleton' : `route-skeleton route-skeleton-${loadingVariant}`}
        aria-busy="true"
        aria-label="Loading view"
      >
        <span className="route-skeleton-title" />
        <span className="route-skeleton-toolbar" />
        <span className="route-skeleton-panel" />
      </main>
    )}>
      {content}
    </React.Suspense>
  </RecoveryBoundary>
);

declare global {
  interface Window {
    tableManagerDesktop?: {
      platform: string;
      isDesktop: boolean;
      openWindow: (route: AppRoute, context?: { sessionId?: string; tournamentId?: string }) => Promise<void>;
      loadState: () => Promise<PersistedStateRecord | null>;
      loadStateForAccount: (access: PilotAccess) => Promise<PersistedStateRecord | null>;
      subscribeToManagementState?: (access: PilotAccess, onEvent: (event: { type: 'change'; revision: number } | { type: 'status'; connected: boolean }) => void) => () => void;
      getPersistenceCapabilities?: (access?: PilotAccess, options?: { supportedTypes?: readonly ManagementCommand['type'][] }) => Promise<unknown>;
      onManagementSaveStatus?: (callback: (status: { accountKey: string; sourceHash: string; ok: boolean; pending: boolean; revision: number; publication: { status: string } }) => void) => () => void;
      executeManagementCommand?: (payload: { access: PilotAccess; command: ManagementCommand }) => Promise<unknown>;
      loadManagementChanges?: (payload: { access: PilotAccess; afterRevision: number; limit?: number; supportedTypes?: readonly ManagementCommand['type'][] }) => Promise<unknown>;
      lookupManagementCommand?: (payload: { access: PilotAccess; operationId: string }) => Promise<unknown>;
      cancelManagementCommand?: (payload: { access: PilotAccess; command: ManagementCommand }) => Promise<unknown>;
      saveState: (state: AppState, context?: ManagementSnapshotContext) => Promise<{ ok: boolean; path: string; accountKey?: string }>;
      preserveStateForUpdate: (requestId: string, state: AppState, context?: ManagementSnapshotContext) => Promise<{ ok: boolean }>;
      onPrepareForUpdate: (callback: (requestId: string) => void) => () => void;
      getUpdateStatus: () => Promise<{ state: string; version?: string; message?: string; updateReady?: boolean }>;
      installDownloadedUpdate: () => Promise<{ ok: boolean; error?: string }>;
      onUpdateStatus: (callback: (status: { state: string; version?: string; message?: string; updateReady?: boolean }) => void) => () => void;
      getBackendStatus: () => Promise<BackendStatus>;
      validatePilotAccess: (access: PilotAccess) => Promise<{
        ok: boolean;
        managed: boolean;
        active: boolean;
        license?: { licenseId?: string; accountKey?: string; issuedTo?: string; expiresAt?: string; status?: string } | null;
        error?: string;
      }>;
      resumePendingManagementState?: (access: PilotAccess) => Promise<{ ok: boolean; pending: boolean; error?: string; code?: string }>;
      getManagementRecoveryStatus: (access: PilotAccess) => Promise<{
        ok: boolean;
        active: boolean;
        expiresAt?: string | null;
        username?: string;
        error?: string;
      }>;
      completeManagementRecovery: (payload: { access: PilotAccess; password: string }) => Promise<OwnerRecoveryResult>;
      generateSelfCheckInKit: (payload: { access: PilotAccess; staffToken: string }) => Promise<{
        ok: boolean;
        canceled?: boolean;
        filePath?: string;
        rotatedPreviousCode?: boolean;
        selfCheckIn?: AppState['selfCheckIn'];
        error?: string;
      }>;
      redeemMembershipQr: (payload: { access: PilotAccess; staffToken: string; token: string }) => Promise<{
        ok: boolean;
        status?: 'checked-in' | 'already-checked-in';
        playerName?: string;
        duplicate?: boolean;
        state?: AppState;
        error?: string;
        reauthenticate?: boolean;
      }>;
      persistManagementSession: (binding: ManagementSessionBinding) => Promise<{ ok: boolean; active: boolean; expiresAt?: string }>;
      restoreManagementSession: (binding: ManagementSessionBinding) => Promise<{ ok: boolean; active: boolean; expiresAt?: string }>;
      clearManagementSession: (accountKey: string) => Promise<{ ok: boolean; active: boolean }>;
      verifyStaffPin: (payload: { staffId: string; pin: string; access: PilotAccess }) => Promise<{
        ok: boolean;
        token?: string;
        staffId?: string;
        role?: StaffAccount['role'];
        accountKey?: string;
        expiresAt?: string;
        error?: string;
      }>;
      authorizeStaffAction: (payload: { token: string; action: 'staff-sign' | 'manager-lock' | 'manager-reopen' | 'staff-admin' }) => Promise<{
        ok: boolean;
        error?: string;
        reauthenticate?: boolean;
      }>;
      submitAnalyticalReport: (report: AnalyticalReportPayload) => Promise<ReportSubmissionResult>;
      recordClientEvent: (
        event: string,
        category: string,
        details?: Record<string, string | number | boolean | null>,
        route?: AppRoute | 'access'
      ) => Promise<{ ok: boolean }>;
      sendTextMessages: (payload: TextMessageBatch, staffToken?: string) => Promise<TextMessageBatchResult>;
      recordClientError: (payload: {
        message: string;
        source?: string;
        route?: AppRoute | 'access';
        stack?: string;
        filename?: string;
        line?: number;
        column?: number;
        details?: Record<string, string | number | boolean | null>;
      }) => Promise<{ ok: boolean }>;
    };
  }
}

type UsageDescriptor = {
  feature: string;
  action: string;
  metadata?: Record<string, string | number | boolean>;
  route?: AppRoute | 'access';
};

type BrandTheme = typeof branding.theme.default;

type ReportSubmissionResult = {
  ok: boolean;
  id: string;
  accountKey: string;
  createdAt: string;
  deliveryStatus: 'stored' | 'queued' | 'delivered';
  backend: BackendStatus;
};

type TextMessagePayload = {
  to: string;
  body: string;
  profileId?: string;
  playerName?: string;
  gameId?: string;
  reason?: 'game-forming' | 'seat-opened';
};

type TextMessageBatch = {
  messages: TextMessagePayload[];
};

type TextMessageBatchResult = {
  ok: boolean;
  sent: number;
  skipped?: number;
  error?: string;
};

type BalancePlan = BalancePlanResult<
  GameConfig,
  ReturnType<typeof getDemand>,
  GameSession,
  Interest,
  PlayerProfile
>;

const statuses: InterestStatus[] = [
  'Interested',
  'Confirmed Coming',
  'Arrived',
  'Seated',
  'Declined',
  'No-Show',
  'Left Before Seated',
  'Removed'
];
const closedInterestStatuses: InterestStatus[] = ['Seated', 'Declined', 'No-Show', 'Left Before Seated', 'Removed'];
const gameQualityTags: TableTag[] = [
  'Social',
  'Action',
  'Relaxed',
  'Competitive',
  'Deep-Stacked',
  'Beginner-Friendly',
  'Short-handed',
  'Full-ring',
  'Fast-moving',
  'Slow-moving'
];
const failedStartReasons = ['not enough arrivals', 'players declined', 'wait too long', 'table fit concern', 'staff decision', 'other'];
const tableBreakReasons = ['too few players', 'players moved', 'players left', 'game merged', 'room closing', 'other'];
const memberId = () => `mem_${crypto.getRandomValues(new Uint32Array(2))[0].toString(16)}${crypto.getRandomValues(new Uint32Array(2))[1].toString(16)}`;
const randomToken = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');
const formatClock = (iso?: string) => (iso ? new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '-');
const minutesSince = (iso?: string) => (iso ? Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000)) : 0);
const formatHours = (hours: number) => `${hours.toFixed(1)}h`;
const formatTimeLeft = (seconds: number) => {
  if (seconds <= 0) return '0:00';
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainingSeconds = seconds % 60;
  const clock = `${minutes}:${String(remainingSeconds).padStart(2, '0')}`;
  return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${String(remainingSeconds).padStart(2, '0')}` : clock;
};
const toDateTimeInput = (iso?: string) => (iso ? new Date(new Date(iso).getTime() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16) : '');
const fromDateTimeInput = (value: string) => (value ? new Date(value).toISOString() : undefined);
const cssBrandVariableMap: Record<keyof BrandTheme, string> = {
  ink: '--ink',
  muted: '--muted',
  canvas: '--canvas',
  panel: '--panel',
  panelSolid: '--panel-solid',
  line: '--line',
  lineStrong: '--line-strong',
  primary: '--primary',
  primaryDark: '--primary-dark',
  primarySoft: '--primary-soft',
  teal: '--teal',
  tealSoft: '--teal-soft',
  amber: '--amber',
  amberSoft: '--amber-soft',
  rose: '--rose',
  roseSoft: '--rose-soft',
  backgroundStart: '--background-start',
  backgroundAccentPrimary: '--background-accent-primary',
  backgroundAccentSecondary: '--background-accent-secondary'
};
const applyBrandTheme = (theme: BrandTheme) => {
  Object.entries(cssBrandVariableMap).forEach(([key, variable]) => {
    document.body.style.setProperty(variable, theme[key as keyof BrandTheme]);
  });
  document.body.style.setProperty('--brand-font-family', branding.theme.fontFamily);
};
const clearActiveStaffSelection = (current: AppState): AppState => current.settings.activeStaffId
  ? {
      ...current,
      settings: { ...current.settings, activeStaffId: undefined }
    }
  : current;
const projectTrustedStaffSelection = (current: AppState, session: StaffSession): AppState | null => {
  if (session.accountKey !== getAccountKeyFromState(current)) return null;
  const trustedStaff = current.settings.staffAccounts.find(
    (staff) => staff.id === session.staffId && staff.active
  );
  if (!trustedStaff) return null;
  if (current.settings.activeStaffId === session.staffId) return current;
  return {
    ...current,
    settings: { ...current.settings, activeStaffId: session.staffId }
  };
};
function App() {
  const [state, setState] = useState<AppState>(() => loadManagementState());
  const [staffSession, setStaffSession] = useState<StaffSession | null>(null);
  const getRouteFromHash = (): AppRoute =>
    window.location.hash.includes('tournament-tv')
      ? 'tournament-tv'
      : window.location.hash.includes('tournaments')
      ? 'tournaments'
      : window.location.hash.includes('table')
      ? 'table'
      : window.location.hash.includes('profiles')
      ? 'profiles'
      : window.location.hash.includes('summary')
        ? 'summary'
        : window.location.hash.includes('kpis')
          ? 'kpis'
        : window.location.hash.includes('customization') || window.location.hash.includes('settings')
          ? 'customization'
          : window.location.hash.includes('signals') || window.location.hash.includes('outreach')
            ? 'signals'
            : window.location.hash.includes('builder')
              ? 'builder'
              : 'floor';
  const [route, setRoute] = useState<AppRoute>(() => getRouteFromHash());
  const cashOutFallbackFocusRef = useRef<HTMLElement | null>(null);
  const quickAddFallbackFocusRef = useRef<HTMLElement | null>(null);
  const floorWorkspace = useFloorWorkspaceState(state);
  const {
    buyInDrafts,
    cashOutDraft,
    collapsedTables,
    dealerDrafts,
    dropDrafts,
    eventDrafts,
    financialOverviewTableId,
    form,
    formingGameId,
    handCountDrafts,
    openPanels,
    seatPicker,
    startPlayerDrafts,
    tableEventLogSessionId,
    tableLedgerSessionId,
    waitlistPopupOpen,
    setBuyInDrafts,
    setCashOutDraft,
    setCollapsedTables,
    setCustomTimeDrafts,
    setDealerDrafts,
    setDropDrafts,
    setEventDrafts,
    setFinancialOverviewTableId,
    setForm,
    setFormingGameId,
    setHandCountDrafts,
    setOpenPanels,
    setSeatPicker,
    setStartPlayerDrafts,
    setTableEventLogSessionId,
    setTableLedgerSessionId,
    setWaitlistPopupOpen
  } = floorWorkspace;
  const {
    checkInSearch,
    editingProfileId,
    importText,
    newProfile,
    profileEditDraft,
    profileFormMessage,
    profileSearch,
    setCheckInSearch,
    setEditingProfileId,
    setImportText,
    setNewProfile,
    setProfileEditDraft,
    setProfileFormMessage,
    setProfileSearch
  } = useProfileFormState();
  const [profileImportMessage, setProfileImportMessage] = useState('');
  const reportingWorkspace = useReportingWorkspaceState();
  const {
    kpiCategory,
    nightCloseActuals,
    nightCloseNotes,
    reportAnchorDate,
    reportMode,
    reportPeriod,
    summaryNotes,
    setKpiCategory,
    setNightCloseActuals,
    setNightCloseNotes,
    setReportAnchorDate,
    setReportMode,
    setReportPeriod,
    setSummaryNotes
  } = reportingWorkspace;
  const {
    announceIncomingPlayerRequest,
    markStaffNotificationRead,
    replaceStaffNotifications,
    setStaffRequestNotice,
    syncSelfCheckInStaffRequests,
    staffNotifications,
    staffRequestNotice
  } = useStaffRequestNotifications();
  const [notificationCenterOpen, setNotificationCenterOpen] = useState(false);
  const [pendingWorkOpen, setPendingWorkOpen] = useState(false);
  const {
    coordinationConfig,
    gameFormatFilter,
    gameStakesFilter,
    gameStatusFilter,
    groupMeCandidates,
    groupMeText,
    setCoordinationConfig,
    setGameFormatFilter,
    setGameStakesFilter,
    setGameStatusFilter,
    setGroupMeCandidates,
    setGroupMeText
  } = useGamesWorkspaceState();
  const settingsWorkspace = useSettingsWorkspaceState(state);
  const {
    backendStatus,
    backupMessage,
    clubDraft,
    hasAuthenticated,
    loginDraft,
    passwordRecoveryNotice,
    passwordRecoveryStage,
    pendingPilotAccess,
    pilotKeyError,
    reportMessage,
    saveStatus,
    selfCheckInKitMessage,
    staffAccountNotice,
    settingsSection,
    setupDraft,
    staffDraft,
    setBackendStatus,
    setBackupMessage,
    setClubDraft,
    setHasAuthenticated,
    setLoginDraft,
    setPasswordRecoveryNotice,
    setPasswordRecoveryStage,
    setPendingPilotAccess,
    setPilotKeyError,
    setReportMessage,
    setSaveStatus,
    setSelfCheckInKitMessage,
    setStaffAccountNotice,
    setSettingsSection,
    setSetupDraft,
    setStaffDraft
  } = settingsWorkspace;
  const [accessFieldError, setAccessFieldError] = useState('');
  const [expiredDataExportMessage, setExpiredDataExportMessage] = useState('');
  const validateAccessField = (event: React.FocusEvent<HTMLInputElement>, matchesValue?: string) => {
    const input = event.currentTarget;
    const mismatch = matchesValue !== undefined && input.value !== matchesValue;
    setAccessFieldError(mismatch ? 'Password and confirmation do not match.' : input.validationMessage);
  };
  const [undoAction, setUndoAction] = useState<{ entry: ManagementUndoEntry; label: string } | null>(null);
  const tournamentWorkspace = useTournamentWorkspaceState();
  const {
    selectedTournamentId,
    setSelectedTournamentId,
    setTournamentDraft,
    setTournamentPayoutDrafts,
    setTournamentPlayerDraft,
    setTournamentSection,
    setTournamentView,
    tournamentDraft,
    tournamentPayoutDrafts,
    tournamentPlayerDraft,
    tournamentSection,
    tournamentView
  } = tournamentWorkspace;
  const stateRef = useRef(state);
  const staffSessionRef = useRef<StaffSession | null>(null);
  const staffSelectionAttemptRef = useRef(0);
  const staffPinRequestSequenceRef = useRef(0);
  const staffPinResolverRef = useRef<((pin: string | null) => void) | null>(null);
  const [staffPinRequest, setStaffPinRequest] = useState<{
    id: number;
    staffId: string;
    staffName: string;
  } | null>(null);
  const tableMutationPendingRef = useRef(false);
  const [tableMutationPending, setTableMutationPending] = useState(false);
  const seatRecordingPendingRef = useRef<typeof seatPicker>(null);
  const [seatRecordingPending, setSeatRecordingPending] = useState<typeof seatPicker>(null);
  const saveSequenceRef = useRef(0);
  const startupCacheNoticeRef = useRef<{ status: typeof saveStatus; accountKey: string; username?: string; licenseId?: string; saveSequence: number } | null>(null);
  const pendingManagementSaveCountsRef = useRef(new Map<string, number>());
  const durablePendingStatesRef = useRef(new Map<string, AppState>());
  const commandProjectionRef = useRef<AppState | null>(null);
  const authResumeCanonicalRequiredAccountsRef = useRef(new Set<string>());
  const pendingManagementSaveRef = useRef<Promise<{ ok: boolean; error?: string }>>(
    Promise.resolve({ ok: true })
  );
  const setTrustedStaffSession = (session: StaffSession | null) => {
    staffSessionRef.current = session;
    setStaffSession(session);
  };
  const resolveStaffPinRequest = (pin: string | null) => {
    const resolve = staffPinResolverRef.current;
    staffPinResolverRef.current = null;
    setStaffPinRequest(null);
    resolve?.(pin);
  };
  const requestStaffPin = (staffId: string) => {
    const previousResolve = staffPinResolverRef.current;
    staffPinResolverRef.current = null;
    previousResolve?.(null);
    const staffName = stateRef.current.settings.staffAccounts.find((staff) => staff.id === staffId)?.name
      || 'staff member';
    const id = staffPinRequestSequenceRef.current + 1;
    staffPinRequestSequenceRef.current = id;
    return new Promise<string | null>((resolve) => {
      staffPinResolverRef.current = resolve;
      setStaffPinRequest({ id, staffId, staffName });
    });
  };
  const applyTrustedStaffProjection = (
    session: StaffSession,
    current = stateRef.current
  ): AppState | null => {
    const next = projectTrustedStaffSelection(current, session);
    if (!next) return null;
    if (next !== current) {
      stateRef.current = next;
      setState(next);
    }
    return next;
  };
  const clearTrustedStaffSelection = () => {
    staffSelectionAttemptRef.current += 1;
    resolveStaffPinRequest(null);
    setTrustedStaffSession(null);
    setState((current) => {
      const next = clearActiveStaffSelection(current);
      stateRef.current = next;
      return next;
    });
  };
  const {
    playerPopup,
    playerSection,
    qrManualValue,
    qrScanAttempt,
    qrScanMessage,
    qrScannerControlsRef,
    qrVideoRef,
    setPlayerPopup,
    setPlayerSection,
    setQrManualValue,
    setQrScanAttempt,
    setQrScanMessage
  } = usePlayerDialogState();
  const [clockNow, setClockNow] = useState(() => Date.now());
  const {
    analytics,
    nightCloseFinancials,
    nightCloseTotalProfit,
    reportAnalytics,
    reportDealerBreakdown,
    reportFinancials,
    reportHourlyBreakdown,
    reportIsCurrentPeriod,
    reportOpportunities,
    reportState,
    reportWindow,
    usageAnalytics
  } = useReportingWorkspaceSelectors({ clockNow, reportAnchorDate, reportPeriod, state });
  const participantPool = useMemo(
    () => getParticipantPool(state, coordinationConfig.gameId, coordinationConfig.seats),
    [state, coordinationConfig]
  );
  const likelyParticipants = useMemo(() => getLikelyParticipants(state), [state]);
  const staffScripts = useMemo(() => getStaffScripts(state), [state]);
  const inClubInterests = useMemo(() => getInClubInterests(state), [state]);
  const balancePlans = useMemo(
    () => getBalancePlans(state, { getDemand, getRunningSessions, getProfileForInterest }),
    [state]
  );
  const activeAccountKey = getAccountKeyFromState(state);
  const profileImportBinding = `${activeAccountKey}\u0000${state.settings.pilotAccess?.licenseId}\u0000${state.settings.accountLogin?.username.trim().toLowerCase()}\u0000${hasAuthenticated}`;
  const profileImportScopeRef = useRef({ binding: profileImportBinding, generation: 0 });
  if (profileImportScopeRef.current.binding !== profileImportBinding) {
    profileImportScopeRef.current = { binding: profileImportBinding, generation: profileImportScopeRef.current.generation + 1 };
  }
  const commandSync = useManagementCommands({ state, hasAuthenticated, getState: () => stateRef.current,
    authenticated: () => hasAuthenticated,
    snapshotPending: () => (pendingManagementSaveCountsRef.current.get(getAccountKeyFromState(stateRef.current)) ?? 0) > 0
      || durablePendingStatesRef.current.has(getAccountKeyFromState(stateRef.current)),
    onState: (next) => { commandProjectionRef.current = next; stateRef.current = next; setState(next); setUndoAction(null); },
    onArrivalConfirmed: (id) => {
      const current = stateRef.current;
      const interest = current.interests.find((row) => row.id === id);
      if (!interest) return;
      const next = applyWaitlistDemandPrompt(current, getWaitlistDemandPrompt(current, interest.gameId));
      if (next !== current) void persist(next, true, { feature: 'Waitlist', action: 'Accepted table prompt' });
    }
  });
  const selectedTournament = useSelectedTournament(state.tournaments, selectedTournamentId);

  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  useEffect(() => () => {
    const resolve = staffPinResolverRef.current;
    staffPinResolverRef.current = null;
    resolve?.(null);
  }, []);

  useEffect(() => {
    const session = staffSessionRef.current;
    const activeStaffId = state.settings.activeStaffId;
    if (!session) {
      if (activeStaffId) clearTrustedStaffSelection();
      return;
    }
    if (!applyTrustedStaffProjection(session)) {
      clearTrustedStaffSelection();
    }
  }, [
    activeAccountKey,
    state.settings.activeStaffId,
    state.settings.staffAccounts,
    staffSession?.accountKey,
    staffSession?.staffId,
    staffSession?.token
  ]);

  useEffect(() => {
    if (!staffSession) return undefined;
    const expiresIn = Date.parse(staffSession.expiresAt) - Date.now();
    const timer = window.setTimeout(() => {
      clearTrustedStaffSelection();
    }, Number.isFinite(expiresIn) ? Math.max(0, expiresIn) : 0);
    return () => window.clearTimeout(timer);
  }, [staffSession?.expiresAt, staffSession?.token]);

  useTournamentSelectionRepair(state.tournaments, selectedTournamentId, setSelectedTournamentId);

  useEffect(() => {
    const firstGameId = state.games[0]?.id;
    if (!firstGameId) return;
    const validGameIds = new Set(state.games.map((game) => game.id));

    if (!validGameIds.has(form.gameId)) {
      setForm((current) => ({ ...current, gameId: firstGameId }));
    }
    if (!validGameIds.has(newProfile.preferredGameId)) {
      setNewProfile((current) => ({
        ...current,
        preferredGameId: firstGameId,
        preferredGameIds: [firstGameId]
      }));
    }
    if (!validGameIds.has(coordinationConfig.gameId)) {
      setCoordinationConfig((current) => ({ ...current, gameId: firstGameId }));
    }
  }, [state.games, form.gameId, newProfile.preferredGameId, coordinationConfig.gameId]);

  const {
    activeMemberProfiles,
    approvedMembershipProfiles,
    archivedProfiles,
    checkInMatches,
    duplicateProfiles,
    membershipDirectoryProfiles,
    pendingMembershipProfiles,
    todayPlayerActivity
  } = useProfileWorkspaceSelectors({ checkInSearch, profileSearch, state, toLocalDateValue });

  useEffect(() => {
    if (commandSync.pendingInterestIds.size) return;
    const seenPlayers = new Set<string>();
    const inClubPlayers = inClubInterests
      .slice()
      .sort((left, right) => left.timestamp.localeCompare(right.timestamp))
      .filter((interest) => {
        const key = interest.profileId || interest.playerName.toLowerCase();
        if (seenPlayers.has(key)) return false;
        seenPlayers.add(key);
        return true;
      });
    if (inClubPlayers.length < 14) return;

    const accountKey = getAccountKeyFromState(state);
    const promptKey = `${storageKey}:two-table-prompt:${accountKey}:${inClubPlayers.length}`;
    if (localStorage.getItem(promptKey)) return;

    const gameCounts = new Map<string, number>();
    inClubPlayers.forEach((interest) => gameCounts.set(interest.gameId, (gameCounts.get(interest.gameId) ?? 0) + 1));
    const primaryGameId = [...gameCounts.entries()].sort((left, right) => right[1] - left[1])[0]?.[0] ?? state.games[0]?.id;
    const primaryGameName = state.games.find((game) => game.id === primaryGameId)?.name ?? 'the main game';
    const preferredFirst = inClubPlayers
      .slice()
      .sort((left, right) => (right.gameId === primaryGameId ? 1 : 0) - (left.gameId === primaryGameId ? 1 : 0))
      .slice(0, 14);
    const tableOne = preferredFirst.filter((_, index) => index % 2 === 0).slice(0, 7);
    const tableTwo = preferredFirst.filter((_, index) => index % 2 === 1).slice(0, 7);

    localStorage.setItem(promptKey, nowIso());
    window.alert(
      `14 players are in the club. Consider forming two ${primaryGameName} tables.\n\n` +
        `Table 1: ${tableOne.map((interest) => interest.playerName).join(', ')}\n\n` +
        `Table 2: ${tableTwo.map((interest) => interest.playerName).join(', ')}`
    );
  }, [inClubInterests, state, commandSync.pendingInterestIds.size]);

  useManagementStartupSync({
    getCurrentState: () => stateRef.current,
    onPendingState: (pending) => { durablePendingStatesRef.current.set(getAccountKeyFromState(pending), pending); },
    onOfflineCacheLoaded: (next, status) => { startupCacheNoticeRef.current = { status, accountKey: getAccountKeyFromState(next),
      username: next.settings.accountLogin?.username, licenseId: next.settings.pilotAccess?.licenseId, saveSequence: saveSequenceRef.current }; },
    hasAuthenticated,
    setHasAuthenticated,
    setSaveStatus,
    setState,
    clearUndo: () => setUndoAction(null)
  });

  useEffect(() => {
    const notice = startupCacheNoticeRef.current;
    if (!notice) return;
    if (notice.status !== saveStatus || notice.accountKey !== activeAccountKey || notice.username !== state.settings.accountLogin?.username
      || notice.licenseId !== state.settings.pilotAccess?.licenseId || notice.saveSequence !== saveSequenceRef.current || !hasAuthenticated) {
      startupCacheNoticeRef.current = null;
      return;
    }
    if (commandSync.status?.ready && commandSync.getSession()?.canConfirmStartupState()) {
      startupCacheNoticeRef.current = null;
      setSaveStatus({ state: 'saved', message: 'Server state confirmed' });
    }
  }, [saveStatus, activeAccountKey, state.settings.accountLogin?.username, state.settings.pilotAccess?.licenseId, hasAuthenticated, commandSync.status]);

  useEffect(() => {
    document.body.classList.toggle('low-light', state.settings.lowLight);
    applyBrandTheme(state.settings.lowLight ? branding.theme.lowLight : branding.theme.default);
    document.title = branding.product.name;
  }, [state.settings.lowLight]);

  useEffect(() => {
    if (!hasAuthenticated) return;
    let idleTimer = 0;
    const expireSession = async () => {
      await persistSignIn(state, false);
      await signOutOfFirebase().catch(() => undefined);
      clearTrustedStaffSelection();
      setHasAuthenticated(false);
    };
    const refreshIdleSession = () => {
      const staysSignedIn = touchPersistedSignIn(state);
      window.clearTimeout(idleTimer);
      if (!staysSignedIn) idleTimer = window.setTimeout(() => void expireSession(), 30 * 60 * 1000);
    };
    refreshIdleSession();
    window.addEventListener('keydown', refreshIdleSession);
    window.addEventListener('pointerdown', refreshIdleSession);
    return () => {
      window.clearTimeout(idleTimer);
      window.removeEventListener('keydown', refreshIdleSession);
      window.removeEventListener('pointerdown', refreshIdleSession);
    };
  }, [hasAuthenticated, state.settings.pilotAccess?.licenseId]);

  useEffect(() => {
    const timer = window.setInterval(() => setClockNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  useManagementUpdatePreservation(state, {
    getState: () => commandSync.getSession()?.getCanonicalState() ?? stateRef.current,
    getContext: () => commandSync.getSession()?.getPreservationContext(),
    beforePreserve: async () => {
      if (commandSync.enabled && !commandSync.getSession()) throw new Error('Pending-work recovery must complete before restarting.');
      await commandSync.getSession()?.beforePreserve();
    }
  });
  useEffect(() => window.tableManagerDesktop?.onManagementSaveStatus?.((status) => {
    if (status.accountKey !== getAccountKeyFromState(stateRef.current)
      || (pendingManagementSaveCountsRef.current.get(status.accountKey) ?? 0) > 0) return;
    const retained = durablePendingStatesRef.current.get(status.accountKey);
    if (!retained || !status.ok) return;
    const visible = stateRef.current;
    const generation = saveSequenceRef.current;
    void checkpointSha256(new TextEncoder().encode(JSON.stringify(visible))).then((sourceHash) => {
      if (sourceHash !== status.sourceHash || stateRef.current !== visible || saveSequenceRef.current !== generation
        || durablePendingStatesRef.current.get(status.accountKey) !== retained
        || authResumeCanonicalRequiredAccountsRef.current.has(status.accountKey)) return;
      const session = commandSync.getSession();
      if (session && session.getView().mode !== 'disabled') {
        setSaveStatus({ state: 'saving', message: 'Server saved; recovering room state' });
        return;
      }
      durablePendingStatesRef.current.delete(status.accountKey);
      setSaveStatus({ state: status.publication.status === 'failed' ? 'error' : 'saved', message: status.publication.status === 'published'
        ? 'Server saved; player projection published'
        : status.publication.status === 'failed' ? 'Server saved; player projection failed and will retry' : 'Server saved; player projection pending' });
    }).catch(() => undefined);
  }), []);

  useEffect(() => {
    // Backend status is advisory; the shell retains its initial disconnected status if unavailable.
    window.tableManagerDesktop?.getBackendStatus()
      .then((status) => setBackendStatus(status))
      .catch(() => undefined);
  }, []);

  useManagementPilotAccessRefresh({ getCurrentState: () => stateRef.current, setState, state, canMirrorState: () => !commandSync.enabled });

  useSettingsWorkspaceSync({ setClubDraft, setHasAuthenticated, state });

  useManagementStorageSync(setState, () => setUndoAction(null), !commandSync.enabled);

  useEffect(() => {
    const syncRoute = () => {
      setRoute(getRouteFromHash());
    };

    window.addEventListener('hashchange', syncRoute);
    return () => window.removeEventListener('hashchange', syncRoute);
  }, []);

  useManagementPlayerUpdateSync({
    pollEnabled: !commandSync.enabled || durablePendingStatesRef.current.has(activeAccountKey)
      || authResumeCanonicalRequiredAccountsRef.current.has(activeAccountKey)
      || (pendingManagementSaveCountsRef.current.get(activeAccountKey) ?? 0) > 0,
    isManagementSavePending: (accountKey) => (pendingManagementSaveCountsRef.current.get(accountKey) ?? 0) > 0,
    onAuthoritativeState: async (canonical, revision, readContext) => {
      const accountKey = getAccountKeyFromState(canonical);
      const generation = saveSequenceRef.current;
      const source = stateRef.current;
      const session = commandSync.getSession();
      const current = () => generation === saveSequenceRef.current && getAccountKeyFromState(stateRef.current) === accountKey
        && (!readContext || readContext.isReadRevisionCurrent());
      if (!current()) return { accepted: false };
      await session?.acceptCheckpoint(canonical, revision);
      if (!current() || (session && commandSync.getSession() !== session)) return { accepted: false };
      const projection = stateRef.current;
      if (projection !== source && (!session || commandProjectionRef.current !== projection)) return { accepted: false };
      return {
        accepted: true,
        ...(projection !== source ? { projectedState: projection } : {}),
        finalize: () => {
          if (!current() || stateRef.current !== projection) return false;
          authResumeCanonicalRequiredAccountsRef.current.delete(accountKey);
          if (durablePendingStatesRef.current.delete(accountKey)) setSaveStatus({ state: 'saved', message: 'Server state confirmed' });
          return true;
        }
      };
    },
    activeAccountKey,
    announceIncomingPlayerRequest,
    hasAuthenticated,
    setSaveStatus,
    setState,
    clearUndo: () => setUndoAction(null),
    state,
    stateRef
  });

  useEffect(() => {
    syncSelfCheckInStaffRequests(state.staffRequests);
  }, [state.staffRequests, syncSelfCheckInStaffRequests]);

  useEffect(() => {
    const reportError = (payload: {
      message: string;
      source?: string;
      stack?: string;
      filename?: string;
      line?: number;
      column?: number;
    }) => {
      // Error telemetry must never recurse into a renderer failure.
      window.tableManagerDesktop?.recordClientError({ ...payload, route }).catch(() => undefined);
    };
    const onError = (event: ErrorEvent) => {
      reportError({
        message: event.message || 'Renderer error',
        source: 'renderer-window-error',
        stack: event.error?.stack || '',
        filename: event.filename,
        line: event.lineno,
        column: event.colno
      });
    };
    const onUnhandledRejection = (event: PromiseRejectionEvent) => {
      const reason = event.reason;
      reportError({
        message: reason instanceof Error ? reason.message : String(reason || 'Unhandled promise rejection'),
        source: 'renderer-unhandled-rejection',
        stack: reason instanceof Error ? reason.stack || '' : ''
      });
    };
    window.addEventListener('error', onError);
    window.addEventListener('unhandledrejection', onUnhandledRejection);
    return () => {
      window.removeEventListener('error', onError);
      window.removeEventListener('unhandledrejection', onUnhandledRejection);
    };
  }, [route]);

  const withUsageEvent = (next: AppState, usage?: UsageDescriptor): AppState => {
    if (!usage) return next;
    const trustedSession = staffSessionRef.current;
    const activeStaff = trustedSession?.accountKey === getAccountKeyFromState(next)
      ? next.settings.staffAccounts.find((staff) =>
          staff.id === next.settings.activeStaffId && staff.id === trustedSession.staffId
        )
      : undefined;
    const event: UsageEvent = {
      id: uid(),
      feature: usage.feature,
      action: usage.action,
      route: usage.route ?? route,
      timestamp: nowIso(),
      staffId: activeStaff?.id,
      staffName: activeStaff?.name,
      staffRole: activeStaff?.role,
      accountKey: getAccountKeyFromState(next),
      metadata: usage.metadata
    };
    // Usage telemetry is best-effort and never changes the state mutation result.
    window.tableManagerDesktop?.recordClientEvent(
      usage.action.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'usage-event',
      'usage',
      {
        feature: usage.feature,
        action: usage.action,
        accountKey: event.accountKey,
        staffRole: activeStaff?.role ?? '',
        staffName: activeStaff?.name ?? '',
        ...(usage.metadata ?? {})
      },
      event.route
    ).catch(() => undefined);
    return {
      ...next,
      usageEvents: [
        event,
        ...(next.usageEvents ?? [])
      ].slice(0, 5000)
    };
  };

  const mutationDiagnostic = (action: string, stage: string, details: Record<string, number | string> = {}) => {
    const fields = { action, stage, ...details };
    console.info('[orbit-mutation]', fields);
    try {
      void window.tableManagerDesktop?.recordClientEvent?.('management-mutation', 'mutation', fields, route).catch(() => undefined);
    } catch { /* Diagnostics must never change a mutation result. */ }
  };

  const persist = (nextState: AppState, trackUndo = true, usage?: UsageDescriptor): Promise<ManagementMutationResult> => {
    const candidateAccount = getAccountKeyFromState(nextState);
    const checkpointClient = !window.tableManagerDesktop || Boolean(window.tableManagerDesktop.getPersistenceCapabilities);
    if (durablePendingStatesRef.current.has(candidateAccount) || authResumeCanonicalRequiredAccountsRef.current.has(candidateAccount)
      || getManagementDurablePendingAdmission(candidateAccount).pending
      || (checkpointClient && (pendingManagementSaveCountsRef.current.get(candidateAccount) ?? 0) > 0)) {
      const error = 'A change is still saving or retained locally. Wait for confirmation, or reconnect and resolve the pending change before accepting another.';
      setSaveStatus({ state: 'error', message: error });
      return Promise.resolve({ ok: false, status: 'busy', error });
    }
    const withUsage = withUsageEvent(nextState, usage);
    const maximumBytes = getManagementSaveAdmissionBytes();
    const next = compactManagementUsageTelemetry(withUsage, maximumBytes);
    const payloadBytes = getManagementStatePayloadBytes(next);
    const action = usage?.action ?? 'Management save';
    mutationDiagnostic(action, 'preflight', { payloadBytes, telemetryPruned: withUsage.usageEvents.length - next.usageEvents.length });
    const payloadError = getManagementStatePayloadError(next, maximumBytes);
    if (payloadError) {
      setSaveStatus({ state: 'error', message: payloadError });
      mutationDiagnostic(action, 'preflight-rejected', { payloadBytes, contributions: JSON.stringify(getManagementStatePayloadContributions(next)) });
      return Promise.resolve({ ok: false, status: 'preflight-rejected', error: payloadError });
    }
    let snapshotContext: ManagementSnapshotContext | undefined;
    const changesAccount = candidateAccount !== getAccountKeyFromState(stateRef.current);
    const commandSession = changesAccount ? undefined : commandSync.getSession();
    try { snapshotContext = changesAccount && commandSync.getSession() ? { expectedRevision: 0 } : commandSync.getSnapshotContext(); }
    catch (error) {
      const message = error instanceof Error ? error.message : 'Recover pending work before accepting this action.';
      setSaveStatus({ state: 'error', message });
      return Promise.resolve({ ok: false, status: 'busy', error: message });
    }
    let snapshotRetained = false;
    mutationDiagnostic(action, 'preflight-accepted', { payloadBytes });
    const previousState = stateRef.current;
    const previousAccountKey = getAccountKeyFromState(previousState);
    const nextAccountKey = getAccountKeyFromState(next);
    if (trackUndo) {
      const entry = createManagementUndoEntry(previousState, next);
      if (entry) setUndoAction({ entry, label: usage?.action ?? 'last action' });
    }
    if (previousAccountKey !== nextAccountKey) {
      staffSelectionAttemptRef.current += 1;
      setTrustedStaffSession(null);
      setUndoAction(null);
    }
    stateRef.current = next;
    setState(next);
    setSaveStatus({ state: 'saving', message: 'Saving...' });
    mutationDiagnostic(action, 'local-pending', { payloadBytes });
    const saveSequence = saveSequenceRef.current + 1;
    saveSequenceRef.current = saveSequence;
    pendingManagementSaveCountsRef.current.set(nextAccountKey,
      (pendingManagementSaveCountsRef.current.get(nextAccountKey) ?? 0) + 1);
    const pendingSave = pendingManagementSaveRef.current
      .catch(() => ({ ok: false }))
      .then(() => {
        mutationDiagnostic(action, 'persistence-invoked', { payloadBytes });
        return saveManagementState(next, snapshotContext);
      })
      .then((result) => {
        snapshotRetained = Boolean(result.pending);
        if (result.pending) durablePendingStatesRef.current.set(nextAccountKey, next);
        else if (result.ok) durablePendingStatesRef.current.delete(nextAccountKey);
        if (saveSequence === saveSequenceRef.current && getAccountKeyFromState(stateRef.current) === nextAccountKey) {
          if (!result.ok) {
            setSaveStatus({ state: 'error', message: result.pending
              ? `Pending locally; server confirmation required. ${result.error || ''}`.trim()
              : result.error || 'Saved to cache only; server reconciliation required' });
          } else {
            setSaveStatus({
              state: result.cloud === 'failed' ? 'error' : 'saved',
              message: result.cloud === 'published'
                ? `Published ${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
                : result.cloud === 'failed'
                  ? 'Server saved; player projection failed and will retry'
                  : 'Server saved; player projection pending'
            });
          }
        }
        const outcome = managementSaveOutcome(result);
        mutationDiagnostic(action, outcome.status, { payloadBytes, revision: result.revision ?? -1, cloud: result.cloud });
        return outcome;
      })
      .catch((error) => {
        const message = error instanceof Error ? `Save failed: ${error.message}` : 'Save failed';
        if (saveSequence === saveSequenceRef.current && getAccountKeyFromState(stateRef.current) === nextAccountKey) {
          setSaveStatus({ state: 'error', message });
        }
        return { ok: false, status: 'save-failed', error: message } as const;
      })
      .finally(async () => {
        const remainingSaves = (pendingManagementSaveCountsRef.current.get(nextAccountKey) ?? 1) - 1;
        if (remainingSaves > 0) pendingManagementSaveCountsRef.current.set(nextAccountKey, remainingSaves);
        else pendingManagementSaveCountsRef.current.delete(nextAccountKey);
        await commandSession?.snapshotFinished(snapshotRetained);
      });
    pendingManagementSaveRef.current = pendingSave;
    return pendingSave;
  };

  const loadAuthoritativeStateForTransition = async (sourceState: AppState) => {
    const access = sourceState.settings.pilotAccess;
    if (!access) throw new Error('The active club license is unavailable.');

    let desktopLoadError: unknown;
    try {
      const record = await loadDesktopManagementStateForAccount(access);
      if (record?.state && record.authoritative !== false) {
        return normalizeState({
          ...record.state,
          settings: { ...record.state.settings, pilotAccess: access }
        });
      }
      if (record?.authoritative === false) {
        desktopLoadError = new Error('The desktop returned an offline cache instead of authoritative club state.');
      }
    } catch (error) {
      desktopLoadError = error;
    }

    try {
      const record = await loadManagementStateFromLocalBridge(getAccountKeyFromState(sourceState), undefined, { access });
      if (record.status === 'available' && record.state) {
        return normalizeState({
          ...record.state,
          settings: { ...record.state.settings, pilotAccess: access }
        });
      }
    } catch (error) {
      desktopLoadError ??= error;
    }

    throw desktopLoadError instanceof Error
      ? desktopLoadError
      : new Error('The latest club state could not be loaded after a save conflict.');
  };

  const reconcileFailedStaffTransition = async (
    sourceState: AppState,
    transition: (sourceState: AppState) => AppState,
    saveError?: string
  ) => {
    const sourceAccountKey = getAccountKeyFromState(sourceState);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      let pendingSave = pendingManagementSaveRef.current;
      await pendingSave;
      while (pendingSave !== pendingManagementSaveRef.current) {
        pendingSave = pendingManagementSaveRef.current;
        await pendingSave;
      }

      const expectedSaveSequence = saveSequenceRef.current;
      const expectedState = stateRef.current;
      if (getAccountKeyFromState(expectedState) !== sourceAccountKey) return false;
      let authoritativeState: AppState;
      try {
        authoritativeState = await loadAuthoritativeStateForTransition(sourceState);
      } catch (error) {
        if (
          expectedSaveSequence !== saveSequenceRef.current ||
          !Object.is(expectedState, stateRef.current)
        ) continue;
        setSaveStatus({
          state: 'error',
          message: error instanceof Error
            ? error.message
              : saveError || 'The failed change could not be reconciled with the server.'
        });
        return false;
      }

      if (
        expectedSaveSequence !== saveSequenceRef.current ||
        !Object.is(expectedState, stateRef.current)
      ) continue;

      saveBrowserManagementState(authoritativeState);
      stateRef.current = authoritativeState;
      setState(authoritativeState);
      const authoritativeIncludesTransition = Object.is(
        transition(authoritativeState),
        authoritativeState
      );
      setSaveStatus(authoritativeIncludesTransition
        ? { state: 'saved', message: 'Saved by a newer queued update' }
        : {
            state: 'error',
            message: saveError || 'The change was not saved. The latest server state has been restored.'
          });
      return authoritativeIncludesTransition;
    }
    return false;
  };

  const commitStaffTransition = async (
    transition: (sourceState: AppState) => AppState,
    usage?: UsageDescriptor
  ) => {
    const initialState = stateRef.current;
    let replayUsageEvent: UsageEvent | undefined;
    let ownedState = initialState;
    let ownedSaveSequence = saveSequenceRef.current;
    const transitionWithUsage = (sourceState: AppState) => {
      const nextState = transition(sourceState);
      if (Object.is(nextState, sourceState) || !usage) return nextState;
      if (!replayUsageEvent) {
        const stateWithUsage = withUsageEvent(nextState, usage);
        replayUsageEvent = stateWithUsage.usageEvents[0];
        return stateWithUsage;
      }
      return {
        ...nextState,
        usageEvents: [
          replayUsageEvent,
          ...(nextState.usageEvents ?? []).filter((event) => event.id !== replayUsageEvent?.id)
        ].slice(0, 5000)
      };
    };
    let firstSave = true;
    const result = await commitAuthoritativeTransition({
      initialState,
      transition: transitionWithUsage,
      save: (nextState) => {
        if (
          !firstSave &&
          (
            saveSequenceRef.current !== ownedSaveSequence ||
            !Object.is(stateRef.current, ownedState)
          )
        ) {
          return Promise.resolve({
            ok: false,
            conflict: true,
            error: 'A newer local change was made while the server state was being reconciled.'
          });
        }
        const trackUndo = firstSave;
        firstSave = false;
        const pendingSave = persist(nextState, trackUndo);
        ownedState = stateRef.current;
        ownedSaveSequence = saveSequenceRef.current;
        return pendingSave;
      },
      loadAuthoritative: () => loadAuthoritativeStateForTransition(initialState)
    });

    const stillOwnsRenderedState =
      saveSequenceRef.current === ownedSaveSequence &&
      Object.is(stateRef.current, ownedState);
    if (stillOwnsRenderedState) {
      // A rejected optimistic save must never remain as either the rendered state
      // or local recovery cache. Never replace a newer, separately queued change.
      saveBrowserManagementState(result.state);
      if (!Object.is(stateRef.current, result.state)) {
        stateRef.current = result.state;
        setState(result.state);
      }
      if (!result.ok) {
        setSaveStatus({
          state: 'error',
          message: result.error || 'The change was not saved. The latest server state has been restored.'
        });
      } else if (result.adoptedAuthoritative) {
        setSaveStatus({ state: 'saved', message: 'Already updated from the latest server state' });
      }
    } else if (!result.ok && !result.pending) {
      return reconcileFailedStaffTransition(initialState, transition, result.error);
    }
    return result.ok;
  };

  const waitForPendingManagementSaves = async () => {
    let pendingSave = pendingManagementSaveRef.current;
    let result = await pendingSave;
    while (pendingSave !== pendingManagementSaveRef.current) {
      pendingSave = pendingManagementSaveRef.current;
      result = await pendingSave;
    }
    return result;
  };

  const commitTableMutation = async (
    transition: { ok: true; state: AppState } | { ok: false; error?: string },
    usage: UsageDescriptor
  ): Promise<ManagementMutationResult> => {
    const started = Date.now();
    if (!transition.ok) return { ok: false, status: 'invalid-transition', error: transition.error || 'This action is no longer valid.' };
    if (tableMutationPendingRef.current) return { ok: false, status: 'busy', error: 'A table action is still saving. Wait for it to finish, then retry.' };
    mutationDiagnostic(usage.action, 'domain-accepted');
    const initialState = stateRef.current;
    tableMutationPendingRef.current = true;
    setTableMutationPending(true);
    try {
      const pending = persist(transition.state, true, usage);
      const attemptedState = stateRef.current;
      const result = await pending;
      if (!result.ok && !result.pending && result.status !== 'preflight-rejected' && result.status !== 'busy') {
        // Financial/table actions are never replayed automatically after conflicts.
        // Wait out queued saves and reject a reload overtaken by a newer local edit.
        for (let attempt = 0; attempt < 3; attempt += 1) {
          await waitForPendingManagementSaves();
          const expectedState = stateRef.current;
          const sequence = saveSequenceRef.current;
          if (getAccountKeyFromState(expectedState) !== getAccountKeyFromState(initialState)) break;
          let restored = initialState;
          try {
            restored = await loadAuthoritativeStateForTransition(initialState);
          } catch {
            if (!Object.is(expectedState, attemptedState)) break;
          }
          if (sequence !== saveSequenceRef.current || !Object.is(expectedState, stateRef.current)) continue;
          saveBrowserManagementState(restored);
          stateRef.current = restored;
          setState(restored);
          setUndoAction(null);
          mutationDiagnostic(usage.action, 'state-reconciled', { elapsedMs: Date.now() - started });
          break;
        }
      }
      if (!result.ok && getAccountKeyFromState(stateRef.current) === getAccountKeyFromState(initialState)) {
        setSaveStatus({ state: 'error', message: result.error });
      }
      return result;
    } finally {
      tableMutationPendingRef.current = false;
      setTableMutationPending(false);
    }
  };

  const addInterest = async (event: React.FormEvent) => {
    event.preventDefault();
    const currentState = stateRef.current;
    const playerName = form.playerName.trim();
    if (!playerName) return;
    const existingProfile = currentState.profiles.find(
      (profile: { name: string; }) => profile.name.trim().toLowerCase() === playerName.toLowerCase()
    );
    if (form.status === 'Seated') {
      const openSessions = getOpenSeatSessions(form.gameId, currentState);
      const selectedOpenSession = form.tableId ? openSessions.find((session) => session.id === form.tableId) : undefined;
      if (form.tableId && !selectedOpenSession) {
        window.alert('Choose an open table for this game.');
        return;
      }
      const openSession = selectedOpenSession ?? (
        openSessions.length === 1
          ? openSessions[0]
          : undefined
      );
      if (!openSession && openSessions.length > 1) {
        window.alert('Choose which table to seat this player at.');
        return;
      }
      if (openSession) {
        const requestedSeatNumber = form.seatNumber.trim() ? Number(form.seatNumber) : undefined;
        const initialBuyIn = form.initialBuyIn.trim() ? Number(form.initialBuyIn) : undefined;
        if (requestedSeatNumber !== undefined && (!Number.isInteger(requestedSeatNumber) || requestedSeatNumber <= 0)) {
          window.alert('Enter a valid seat number.');
          return;
        }
        if (initialBuyIn !== undefined && (!Number.isFinite(initialBuyIn) || initialBuyIn <= 0)) {
          window.alert('Enter a valid initial buy-in amount.');
          return;
        }
        const targetProfile = existingProfile ?? buildPlayerProfileInState(currentState, playerName, openSession.gameId, {
          notes: 'Created from Quick Add seating'
        }, { createProfileId: memberId, todayDate, nextYearDate });
        const seatingState = existingProfile ? currentState : { ...currentState, profiles: [...currentState.profiles, targetProfile] };
        const result = seatPlayerInState(seatingState, openSession.id, {
          playerName,
          profileId: targetProfile.id,
          requestedSeatNumber,
          initialBuyIn,
          note: form.notes.trim() || 'Seated from Quick Add'
        });
        if (!result.ok) {
          window.alert(result.error);
          return;
        }
        const saved = await commitTableMutation(result, {
          feature: 'Seating',
          action: existingProfile ? 'Quick seated player' : 'Quick seated new profile',
          metadata: { gameId: openSession.gameId, tableId: openSession.id, seatNumber: result.seatNumber }
        });
        if (!saved.ok) { window.alert(saved.error); return; }
        setForm({ ...form, playerName: '', notes: '', tableId: '', seatNumber: '', initialBuyIn: '' });
        return;
      }
      window.alert('No open seats are available for that game.');
      return;
    }
    const targetProfile = existingProfile ?? buildPlayerProfileInState(currentState, playerName, form.gameId, {
      notes: 'Created from Quick Add'
    }, { createProfileId: memberId, todayDate, nextYearDate });
    const profileState = existingProfile ? currentState : { ...currentState, profiles: [...currentState.profiles, targetProfile] };
    const result = upsertWaitlistInterest(profileState, {
      playerName,
      gameId: form.gameId,
      status: form.status,
      notes: form.notes
    }, { createId: uid, nowIso });
    const nextState = applyWaitlistDemandPrompt(result.state, result.demandPrompt);
    persist(nextState, true, {
      feature: 'Waitlist',
      action: result.updatedExisting
        ? 'Updated active player status'
        : existingProfile
          ? 'Added interest'
          : 'Created profile and added interest',
      metadata: { status: form.status, gameId: form.gameId }
    });
    setForm({ ...form, playerName: '', notes: '', tableId: '', seatNumber: '', initialBuyIn: '' });
  };

  const checkInProfileFromSearch = (profile: PlayerProfile) => {
    const existingInterest = findUniqueProfileReference(
      state.interests,
      state.profiles,
      profile,
      (interest) => !inactiveInterestStatuses.includes(interest.status)
    );
    setForm({
      playerName: profile.name,
      gameId: existingInterest?.gameId ?? profile.preferredGameIds[0] ?? form.gameId,
      status: existingInterest?.status ?? 'Confirmed Coming',
      notes: existingInterest?.notes ?? (profile.notes ? `Profile note: ${profile.notes}` : ''),
      tableId: '',
      seatNumber: '',
      initialBuyIn: ''
    });
    setCheckInSearch('');
    window.requestAnimationFrame(() => document.getElementById('quick-add-status')?.focus());
  };

  const updateInterest = (id: string, patch: Partial<Interest>) => {
    if (commandSync.enabled && patch.status === 'Arrived' && Object.keys(patch).length === 1) {
      const session = commandSync.getSession();
      if (!session) { setSaveStatus({ state: 'error', message: 'Recovering protected pending work. Wait before accepting another arrival.' }); return; }
      void session.enqueueArrival(id).then(() => {
        if (session.isCurrent()) setSaveStatus({ state: 'saving', message: 'Pending server confirmation' });
      }).catch((error) => {
        if (session.isCurrent()) setSaveStatus({ state: 'error', message: error instanceof Error ? error.message : 'This arrival could not be safely queued. Existing work is retained.' });
      });
      return;
    }
    const result = patchWaitlistInterest(state, id, patch, { nowIso });
    persist(
      applyWaitlistDemandPrompt(result.state, result.demandPrompt),
      true,
      { feature: 'Waitlist', action: patch.status ? 'Updated status' : 'Edited interest', metadata: { status: patch.status ?? '', interestId: id } }
    );
  };

  // Kept as a named application boundary for the characterized correction workflow.
  const updateInterestTimestamp = (id: string, key: 'interestedAt' | 'confirmedAt' | 'arrivedAt' | 'seatedAt' | 'closedAt', value: string) => {
    const nextValue = fromDateTimeInput(value);
    persist(correctWaitlistInterestTimestamp(state, id, key, nextValue, { createId: uid, nowIso }));
  };

  const recordSeatCorrection = (playerSession: PlayerSession | undefined, sessionId: string, seatNumber: number | undefined) => {
    const table = playerSession ? state.sessions.find((row) => row.id === playerSession.tableId) : undefined;
    return runRecording('session.seat.correct', (session) => {
      if (!playerSession || !table) return Promise.reject(new Error('Review the current player, table and seat before trying again.'));
      return session.correctPlayerSeat({ playerSessionId: sessionId, seatNumber: seatNumber ?? 0 });
    }, playerSession && table ? { type: 'session.seat.correct', playerSession, table } : undefined);
  };

  const updatePlayerSession = (sessionId: string, patch: Partial<PlayerSession>, editKey: string) => {
    if (editKey === 'seatNumber' && Object.hasOwn(patch, 'seatNumber') && Object.keys(patch).length === 1) {
      const recorded = recordSeatCorrection(state.playerSessions.find((row) => row.id === sessionId), sessionId, patch.seatNumber);
      if (recorded) return recorded;
    }
    persist(correctPlayerSession(state, sessionId, patch, editKey, { createId: uid, nowIso }));
  };

  const changePlayerSeat = (playerSession: PlayerSession, seatNumber: number) => {
    const recorded = recordSeatCorrection(playerSession, playerSession.id, seatNumber);
    if (recorded) return recorded;
    const error = getPlayerSeatChangeError(state, playerSession, seatNumber);
    if (error) {
      window.alert(error);
      return;
    }
    updatePlayerSession(playerSession.id, { seatNumber }, 'seatNumber');
  };

  const setTableCollectionMode = (sessionId: string, collectionMode: 'Time' | 'Drop') => {
    persist(setTableCollectionModeInState(state, sessionId, collectionMode, { nowIso }));
  };

  const runRecording = (type: RecordingCommandType | MovementCommandType, submit: (session: ManagementCommandSession) => Promise<RecordingCommandResult>, observation?: RecordingActionObservation) => {
    if (!commandSync.isCurrentBinding()) return Promise.resolve<ManagementMutationResult>({ ok: false, status: 'preflight-rejected', error: 'The original account is no longer active. Its pending work remains protected.' });
    const session = commandSync.getSession();
    const support = type === 'session.move' || type === 'session.seat.correct'
      ? (session?.getView().movementTypes ?? commandSync.movementTypes)?.[type]
      : (session?.getView().recordingTypes ?? commandSync.recordingTypes)?.[type];
    if (!support?.routed && !(commandSync.enabled && !session)) return undefined;
    const previousStatus = saveStatus;
    const completion = session ? session.requestRecordingAction(() => submit(session), observation)
      : Promise.resolve<ManagementMutationResult>({ ok: false, status: 'preflight-rejected', error: 'Preparing protected pending work. Wait for current room confirmation before submitting.' });
    return completion.then((result) => {
      if (session && !session.isCurrent()) return { ok: false, status: 'save-failed', error: 'The original account is no longer active. Its pending work remains protected.' } as const;
      setSaveStatus((current) => current !== previousStatus || (session && !session.isCurrent()) ? current : result.ok
        ? { state: 'saved', message: 'Server state confirmed' } : { state: 'error', message: result.error });
      return result.ok && session ? { ...result, isCurrent: () => session.isCurrent() } : result;
    });
  };

  const addPlayerTime = async (playerSession: PlayerSession, minutes: number) => {
    mutationDiagnostic('addPlayerTime', 'handler-entered');
    const renderedTable = state.sessions.find((candidate) => candidate.id === playerSession.tableId);
    const recorded = runRecording('session.time.purchase', (session) => session.purchaseTime({ playerSessionId: playerSession.id, minutes }), {
      type: 'session.time.purchase', playerSession, hourlyFee: state.settings.defaultHourlyFee,
      timeCollection: Boolean(renderedTable?.collectionMode === 'Time' || renderedTable?.timeFeeBased)
    });
    if (recorded) {
      const draft = floorWorkspace.customTimeDrafts[playerSession.id];
      const saved = await recorded;
      if (saved.ok) setCustomTimeDrafts((drafts) => saved.isCurrent?.() !== false && drafts[playerSession.id] === draft ? { ...drafts, [playerSession.id]: '' } : drafts);
      return saved;
    }
    const result = addPlayerTimeInState(stateRef.current, playerSession, minutes, { createId: uid, nowIso, nowMs: Date.now });
    if (!result.ok) {
      if (result.error) window.alert(result.error);
      return { ok: false, status: 'invalid-transition', error: result.error || 'This action is no longer valid.' } as const;
    }
    const saved = await commitTableMutation(result, { feature: 'Table time', action: 'Added player time', metadata: { minutes, gameId: playerSession.gameId } });
    if (!saved.ok) return saved;
    setCustomTimeDrafts((drafts) => ({ ...drafts, [playerSession.id]: '' }));
    return saved;
  };

  const deductPlayerTime = async (playerSession: PlayerSession, minutes: number, reasonOverride?: string) => {
    mutationDiagnostic('deductPlayerTime', 'handler-entered');
    const reason = reasonOverride?.trim() ?? window.prompt('Why are you deducting this time?', 'Time added by mistake')?.trim();
    if (!reason) return { ok: false, status: 'invalid-transition', error: 'A correction reason is required.' } as const;
    const result = deductUnconsumedPlayerTime(
      stateRef.current,
      playerSession.id,
      minutes,
      reason,
      { createId: uid, nowIso, nowMs: Date.now }
    );
    if (!result.ok) {
      if (result.error) window.alert(result.error);
      return { ok: false, status: 'invalid-transition', error: result.error || 'This action is no longer valid.' } as const;
    }
    const saved = await commitTableMutation(result, {
      feature: 'Table time',
      action: 'Deducted player time',
      metadata: { minutes, reason, gameId: playerSession.gameId }
    });
    return saved;
  };

  const pauseAndSavePlayerTime = async (playerSession: PlayerSession) => {
    mutationDiagnostic('pauseAndSavePlayerTime', 'handler-entered');
    const result = pauseAndStorePlayerTimeCredit(
      stateRef.current,
      playerSession.id,
      { nowIso, nowMs: Date.now }
    );
    if (!result.ok) {
      if (result.error) window.alert(result.error);
      return { ok: false, status: 'invalid-transition', error: result.error || 'This action is no longer valid.' } as const;
    }
    const saved = await commitTableMutation(result, {
      feature: 'Table time',
      action: 'Paused and saved player time',
      metadata: { profileId: playerSession.profileId ?? '', gameId: playerSession.gameId }
    });
    return saved;
  };

  const useSavedPlayerTime = async (playerSession: PlayerSession, minutes: number) => {
    mutationDiagnostic('useSavedPlayerTime', 'handler-entered');
    const result = applySavedPlayerTimeCredit(
      stateRef.current,
      playerSession.id,
      minutes,
      { nowIso, nowMs: Date.now }
    );
    if (!result.ok) {
      if (result.error) window.alert(result.error);
      return { ok: false, status: 'invalid-transition', error: result.error || 'This action is no longer valid.' } as const;
    }
    const saved = await commitTableMutation(result, {
      feature: 'Table time',
      action: 'Applied saved player time',
      metadata: { minutes, profileId: playerSession.profileId ?? '', gameId: playerSession.gameId }
    });
    return saved;
  };

  const addBuyIn = async (playerSession: PlayerSession, amountOverride?: number, noteOverride?: string) => {
    mutationDiagnostic('addBuyIn', 'handler-entered');
    const draft = buyInDrafts[playerSession.id] ?? { amount: '', note: '' };
    const amount = amountOverride ?? Number(draft.amount);
    const note = noteOverride ?? draft.note.trim();
    const recorded = runRecording('session.buyIn', (session) => session.recordBuyIn({ playerSessionId: playerSession.id, amount, note }), { type: 'session.buyIn', playerSession });
    if (recorded) {
      const saved = await recorded;
      if (saved.ok) setBuyInDrafts((drafts) => saved.isCurrent?.() !== false && drafts[playerSession.id] === draft ? { ...drafts, [playerSession.id]: { amount: '', note: '' } } : drafts);
      return saved;
    }
    const result = addPlayerBuyIn(stateRef.current, playerSession, amount, note, { createId: uid, nowIso });
    if (!result.ok) {
      if (result.error) window.alert(result.error);
      return { ok: false, status: 'invalid-transition', error: result.error || 'Enter a valid buy-in amount.' } as const;
    }
    const saved = await commitTableMutation(result, { feature: 'Buy-ins', action: 'Added buy-in', metadata: { amount, gameId: playerSession.gameId } });
    if (!saved.ok) { window.alert(saved.error); return saved; }
    setBuyInDrafts((drafts) => ({ ...drafts, [playerSession.id]: { amount: '', note: '' } }));
    return saved;
  };

  const addTableDrop = (session: GameSession) => {
    const draft = dropDrafts[session.id] ?? { amount: '', note: '' };
    const amount = Number(draft.amount);
    const result = recordTableDrop(state, session, amount, draft.note, { createId: uid, nowIso });
    if (!result.ok) {
      if (result.error) window.alert(result.error);
      return;
    }
    persist(result.state, true, { feature: 'Drop tracking', action: 'Recorded table drop', metadata: { amount, gameId: session.gameId } });
    setDropDrafts((drafts) => ({ ...drafts, [session.id]: { amount: '', note: '' } }));
  };

  const assignDealer = (session: GameSession, dealerNameOverride?: string) => {
    const dealerName = dealerNameOverride ?? dealerDrafts[session.id] ?? '';
    const result = assignTableDealer(state, session, dealerName, { createId: uid, nowIso });
    if (!result.ok) {
      if (result.error) window.alert(result.error);
      return;
    }
    persist(result.state, true, { feature: 'Dealer tracking', action: 'Assigned dealer', metadata: { dealerName: dealerName.trim(), tableId: session.id } });
  };

  const endDealerAssignment = (session: GameSession) => {
    persist(endTableDealerAssignment(state, session, { nowIso }), true, {
      feature: 'Dealer tracking',
      action: 'Ended dealer assignment',
      metadata: { tableId: session.id }
    });
  };

  const recordHands = (session: GameSession) => {
    const hands = Number(handCountDrafts[session.id]);
    const result = recordTableHands(state, session, hands, { createId: uid, nowIso });
    if (!result.ok) {
      if (result.error) window.alert(result.error);
      return;
    }
    persist(result.state, true, { feature: 'Hand tracking', action: 'Recorded hands', metadata: { hands, tableId: session.id } });
    setHandCountDrafts((drafts) => ({ ...drafts, [session.id]: '' }));
  };

  const getSeatOptions = (gameId: string) =>
    state.interests.filter(
      (interest) =>
        interest.gameId === gameId &&
        !closedInterestStatuses.includes(interest.status)
    );

  const getAvailableSeatNumber = (session: GameSession, requestedSeat?: number) =>
    getAvailableSeatNumberFromState(state, session, requestedSeat);

  const getOpenSeatSessions = (gameId?: string, sourceState = state) =>
    sourceState.sessions
      .filter((session) => session.status !== 'Closed' && session.status !== 'Failed to Start')
      .filter((session) => !gameId || session.gameId === gameId)
      .filter((session) => Boolean(getAvailableSeatNumberFromState(sourceState, session)))
      .sort((a, b) => {
        const aRunning = a.status === 'Running' ? 0 : 1;
        const bRunning = b.status === 'Running' ? 0 : 1;
        return aRunning - bRunning || a.startedAt.localeCompare(b.startedAt);
      });

  const getGameName = (gameId?: string) => state.games.find((game) => game.id === gameId)?.name ?? gameId ?? 'Unknown game';

  const getGamePlayEntries = (profile: PlayerProfile) =>
    Object.entries(profile.gamePlayCounts ?? {})
      .filter(([, count]) => count > 0)
      .sort((left, right) => right[1] - left[1] || getGameName(left[0]).localeCompare(getGameName(right[0])));

  const getMostPlayedGameId = (profile: PlayerProfile) => getGamePlayEntries(profile)[0]?.[0] ?? profile.mostPlayedGameId ?? profile.preferredGameId;

  const getMostPlayedGameName = (profile: PlayerProfile) => getGameName(getMostPlayedGameId(profile));

  const getClubDisplayName = (sourceState = state) =>
    sourceState.settings.clubAccount?.clubName?.trim() ||
    sourceState.settings.clubAccount?.accountName?.trim() ||
    branding.product.name;

  const buildPlayerProfile = (
    name: string,
    gameId: string,
    patch: Partial<PlayerProfile> = {}
  ): PlayerProfile => buildPlayerProfileInState(
    state,
    name,
    gameId,
    patch,
    { createProfileId: memberId, todayDate, nextYearDate }
  );

  const getInAppNotificationRecipients = (sourceState: AppState, gameId: string) => {
    const activeProfileIds = new Set(
      sourceState.playerSessions
        .filter((playerSession) => !playerSession.leftAt)
        .map((playerSession) => playerSession.profileId)
        .filter(Boolean)
    );
    const activePlayerNames = new Set(
      sourceState.playerSessions
        .filter((playerSession) => !playerSession.leftAt)
        .map((playerSession) => playerSession.playerName.trim().toLowerCase())
    );

    return sourceState.profiles.filter(
      (profile) =>
        (getGameFrequencyRank(profile.gamePlayCounts, gameId) === 1 || getGameFrequencyRank(profile.gamePlayCounts, gameId) === 2) &&
        !activeProfileIds.has(profile.id) &&
        !activePlayerNames.has(profile.name.trim().toLowerCase())
    );
  };

  const withGameFrequencyInAppNotifications = (
    sourceState: AppState,
    gameId: string,
    reason: 'game-forming' | 'seat-opened'
  ) => {
    const game = sourceState.games.find((item) => item.id === gameId);
    if (!game) return sourceState;

    const recipients = getInAppNotificationRecipients(sourceState, gameId);
    if (!recipients.length) return sourceState;

    const cardHouse = getClubDisplayName(sourceState);
    const createdAt = nowIso();
    const expiresAt = new Date(Date.now() + 4 * 60 * 60 * 1000).toISOString();
    const body =
      reason === 'game-forming'
        ? `${game.name} is forming now at ${cardHouse}. Open or refresh Orbit Player to view current availability and request a seat.`
        : `A seat has opened for ${game.name} at ${cardHouse}. Open or refresh Orbit Player to view current availability and request a seat.`;
    return {
      ...sourceState,
      inAppNotifications: [
        ...recipients.map((profile) => ({
          id: uid(),
          clubId: getAccountKeyFromState(sourceState),
          gameId,
          title: game.name,
          body,
          reason,
          createdAt,
          expiresAt,
          targetPlayerIds: [profile.id],
          targetPlayerNames: [profile.name]
        })),
        ...sourceState.inAppNotifications.filter((notification) => !notification.expiresAt || notification.expiresAt > createdAt).slice(0, 200)
      ]
    };
  };

  const seatPlayerInState = (
    sourceState: AppState,
    tableId: string,
    payload: SeatPlayerPayload
  ): SeatPlayerResult => seatPlayerWithCommand(sourceState, tableId, payload, { createId: uid, nowIso });

  const addSessionToState = (sourceState: AppState, gameId: string, note = 'Table forming') => {
    return createDemandFormingTable(sourceState, gameId, note, { createId: uid, nowIso })?.state ?? sourceState;
  };

  const switchOpenTableToGame = (sourceState: AppState, targetGameId: string) => {
    return switchRunningTableGame(sourceState, targetGameId, { createId: uid, nowIso }).state;
  };

  const applyWaitlistDemandPrompt = (sourceState: AppState, prompt: WaitlistDemandPrompt | null) => {
    if (!prompt) return sourceState;
    const choice = window.prompt(prompt.message, prompt.defaultChoice);
    if (!choice) return sourceState;
    if (choice.trim().toLowerCase().startsWith('switch')) return switchOpenTableToGame(sourceState, prompt.gameId);
    if (choice.trim().toLowerCase().startsWith('start')) {
      return addSessionToState(sourceState, prompt.gameId, `Prompted by ${prompt.activeCount} interested players`);
    }
    return sourceState;
  };

  const setSeatPickerError = (error: string) => {
    setSeatPicker((current) => (current ? { ...current, error } : current));
  };

  const openSeatPicker = (session: GameSession, requestedSeatNumber?: number) => {
    const seatNumber = getAvailableSeatNumber(session, requestedSeatNumber);
    setSeatPicker({
      sessionId: session.id,
      seatNumber: seatNumber ?? 0,
      search: '',
      timeMinutes: '',
      initialBuyIn: '',
      error: seatNumber ? undefined : 'Table full. No open seats remain.'
    });
  };

  const seatProfileAtTable = async (
    session: GameSession,
    seatNumber: number,
    profile: PlayerProfile,
    initialTimeMinutes?: number,
    initialBuyIn?: number
  ) => {
    mutationDiagnostic('seatProfileAtTable', 'handler-entered');
    if (!commandSync.isCurrentBinding()) return { ok: false, status: 'preflight-rejected', error: 'The original account is no longer active. Its pending work remains protected.' } as const;
    const renderedTable = session;
    const currentState = stateRef.current;
    const currentSession = currentState.sessions.find((candidate) => candidate.id === session.id);
    const currentProfile = currentState.profiles.find((candidate) => candidate.id === profile.id);
    if (!currentSession || !currentProfile) {
      const error = 'This table or player profile is no longer available. Reload the picker and choose again.';
      setSeatPickerError(error);
      return { ok: false, status: 'invalid-transition', error } as const;
    }
    session = currentSession;
    profile = currentProfile;
    if (!seatNumber) {
      setSeatPickerError('Table full. No open seats remain.');
      return;
    }
    const isTimeCollection = session.collectionMode === 'Time' || session.timeFeeBased;
    const timeMinutes = isTimeCollection ? Math.max(0, Number(initialTimeMinutes ?? 0)) : undefined;
    if (isTimeCollection && !Number.isFinite(timeMinutes)) {
      setSeatPickerError('Enter a valid amount of purchased time.');
      return;
    }
    if (initialBuyIn !== undefined && (!Number.isFinite(initialBuyIn) || initialBuyIn <= 0)) {
      setSeatPickerError('Enter a valid initial buy-in amount.');
      return;
    }
    const submittedPicker = seatPicker;
    if (submittedPicker && seatRecordingPendingRef.current === submittedPicker) return;
    const recorded = runRecording('player.seat', (commands) => commands.seatProfile({ profileId: profile.id, tableId: session.id,
      requestedSeatNumber: seatNumber, ...(timeMinutes ? { initialTimeMinutes: timeMinutes } : {}), ...(initialBuyIn !== undefined ? { initialBuyIn } : {}) }), {
      type: 'player.seat', tableId: renderedTable.id, gameId: renderedTable.gameId,
      timeCollection: Boolean(renderedTable.collectionMode === 'Time' || renderedTable.timeFeeBased),
      ...(timeMinutes ? { hourlyFee: state.settings.defaultHourlyFee } : {})
    });
    if (recorded) {
      seatRecordingPendingRef.current = submittedPicker; setSeatRecordingPending(submittedPicker);
      try {
        const saved = await recorded;
        setSeatPicker((current) => current !== submittedPicker || (saved.ok && saved.isCurrent?.() === false) ? current : saved.ok ? null : current ? { ...current, error: saved.error } : current);
        return saved;
      } finally {
        if (seatRecordingPendingRef.current === submittedPicker) { seatRecordingPendingRef.current = null; setSeatRecordingPending(null); }
      }
    }
    const timestamp = nowIso();
    const alreadyInClub = hasProfileReference(
      currentState.interests,
      currentState.profiles,
      profile,
      (interest) => activeInterestStatuses.includes(interest.status)
    );
    const checkedInState: AppState = alreadyInClub
      ? currentState
      : {
          ...currentState,
          interests: ensureWaitlistInterest(
            currentState,
            profile,
            session.gameId,
            'Arrived',
            'Checked in from table seat picker',
            timestamp,
            uid
          )
        };
    const interest = findUniqueProfileReference(
      checkedInState.interests,
      checkedInState.profiles,
      profile,
      (item) => item.gameId === session.gameId && activeInterestStatuses.includes(item.status)
    ) ?? findUniqueProfileReference(
      checkedInState.interests,
      checkedInState.profiles,
      profile,
      (item) => activeInterestStatuses.includes(item.status)
    );
    const result = seatPlayerInState(checkedInState, session.id, {
      playerName: profile.name,
      profileId: profile.id,
      interestId: interest?.id,
      requestedSeatNumber: seatNumber,
      initialTimeMinutes: timeMinutes,
      initialBuyIn,
      note: alreadyInClub ? 'Seated' : 'Checked in and seated'
    });
    if (!result.ok) {
      setSeatPickerError(result.error);
      return;
    }
    const saved = await commitTableMutation(result, {
      feature: 'Seating',
      action: alreadyInClub ? 'Seated player' : 'Checked in and seated player',
      metadata: { gameId: session.gameId, tableId: session.id, seatNumber: result.seatNumber, timeMinutes: timeMinutes ?? 0 }
    });
    if (!saved.ok) { setSeatPickerError(saved.error); return saved; }
    setSeatPicker(null);
    return saved;
  };

  const seatTypedNameAtTable = async (
    session: GameSession,
    seatNumber: number,
    playerName: string,
    initialTimeMinutes?: number,
    initialBuyIn?: number
  ) => {
    mutationDiagnostic('seatTypedNameAtTable', 'handler-entered');
    const currentState = stateRef.current;
    session = currentState.sessions.find((candidate) => candidate.id === session.id) ?? session;
    const trimmedName = playerName.trim();
    if (!trimmedName) {
      setSeatPickerError('Search or enter a player name before seating.');
      return;
    }
    if (!seatNumber) {
      setSeatPickerError('Table full. No open seats remain.');
      return;
    }
    const isTimeCollection = session.collectionMode === 'Time' || session.timeFeeBased;
    const timeMinutes = isTimeCollection ? Math.max(0, Number(initialTimeMinutes ?? 0)) : undefined;
    if (isTimeCollection && !Number.isFinite(timeMinutes)) {
      setSeatPickerError('Enter a valid amount of purchased time.');
      return;
    }
    if (initialBuyIn !== undefined && (!Number.isFinite(initialBuyIn) || initialBuyIn <= 0)) {
      setSeatPickerError('Enter a valid initial buy-in amount.');
      return;
    }
    const existingProfile = currentState.profiles.find((profile) => profile.name.trim().toLowerCase() === trimmedName.toLowerCase());
    const targetProfile = existingProfile ?? buildPlayerProfileInState(currentState, trimmedName, session.gameId, {
      notes: 'Created from table seating'
    }, { createProfileId: memberId, todayDate, nextYearDate });
    const seatingState = existingProfile ? currentState : { ...currentState, profiles: [...currentState.profiles, targetProfile] };
    const result = seatPlayerInState(seatingState, session.id, {
      playerName: trimmedName,
      profileId: targetProfile.id,
      requestedSeatNumber: seatNumber,
      initialTimeMinutes: timeMinutes,
      initialBuyIn,
      note: existingProfile ? 'Seated from table picker' : 'Created profile and seated'
    });
    if (!result.ok) {
      setSeatPickerError(result.error);
      return;
    }
    const saved = await commitTableMutation(result, {
      feature: 'Seating',
      action: existingProfile ? 'Seated player' : 'Created profile and seated player',
      metadata: { gameId: session.gameId, tableId: session.id, seatNumber: result.seatNumber, timeMinutes: timeMinutes ?? 0 }
    });
    if (!saved.ok) { setSeatPickerError(saved.error); return saved; }
    setSeatPicker(null);
    return saved;
  };

  const seatInterestAtTable = async (interest: Interest, tableId?: string, seatNumber?: number) => {
    mutationDiagnostic('seatInterestAtTable', 'handler-entered');
    const currentState = stateRef.current;
    const latestInterest = currentState.interests.find((candidate) => candidate.id === interest.id);
    if (!latestInterest) {
      const error = 'This waitlist entry no longer exists.';
      window.alert(error);
      return { ok: false, status: 'invalid-transition', error } as const;
    }
    interest = latestInterest;
    const existingProfile = interest.profileId
      ? currentState.profiles.find((profile) => profile.id === interest.profileId)
      : currentState.profiles.find(
          (profile) => profile.name.trim().toLowerCase() === interest.playerName.trim().toLowerCase()
        );
    const targetProfile = existingProfile ?? buildPlayerProfileInState(currentState, interest.playerName, interest.gameId, {
      notes: 'Created from waitlist seating'
    }, { createProfileId: memberId, todayDate, nextYearDate });
    const seatingState: AppState = {
      ...currentState,
      profiles: existingProfile ? currentState.profiles : [...currentState.profiles, targetProfile],
      interests: currentState.interests.map((candidate) =>
        candidate.id === interest.id ? { ...candidate, profileId: targetProfile.id } : candidate
      )
    };
    const linkedInterest = { ...interest, profileId: targetProfile.id };
    const table = tableId
      ? seatingState.sessions.find((session: { id: string; status: string; }) => session.id === tableId && session.status !== 'Closed' && session.status !== 'Failed to Start')
      : seatingState.sessions.find((session: { gameId: string; status: string; }) => session.gameId === interest.gameId && session.status !== 'Closed' && session.status !== 'Failed to Start');
    if (!table) {
      const result = patchWaitlistInterest(seatingState, linkedInterest.id, { status: 'Seated' }, { nowIso });
      const saved = await commitTableMutation({ ok: true, state: result.state }, {
        feature: 'Profiles',
        action: existingProfile ? 'Updated player status' : 'Created profile and updated player status',
        metadata: { profileId: targetProfile.id, status: 'Seated' }
      });
      if (!saved.ok) window.alert(saved.error);
      return saved;
    }
    const result = seatPlayerInState(seatingState, table.id, {
      playerName: linkedInterest.playerName,
      profileId: linkedInterest.profileId,
      interestId: linkedInterest.id,
      requestedSeatNumber: seatNumber,
      note: 'Seated from waitlist'
    });
    if (!result.ok) {
      window.alert(result.error);
      return { ok: false, status: 'invalid-transition', error: result.error } as const;
    }
    const saved = await commitTableMutation(result, { feature: 'Seating', action: 'Seated player', metadata: { gameId: interest.gameId, tableId: table.id, seatNumber: result.seatNumber } });
    if (!saved.ok) window.alert(saved.error);
    return saved;
  };

  const toggleStartPlayer = (sessionId: string, interestId: string) => {
    setStartPlayerDrafts((drafts) => {
      const current = drafts[sessionId] ?? [];
      return {
        ...drafts,
        [sessionId]: current.includes(interestId)
          ? current.filter((id) => id !== interestId)
          : [...current, interestId]
      };
    });
  };

  const startSessionWithPlayers = (session: GameSession) => {
    const selectedIds = startPlayerDrafts[session.id] ?? [];
    const triggeringCardHouse = getClubDisplayName(state);
    let preparedState = state;
    selectedIds.forEach((interestId) => {
      const interest = preparedState.interests.find((candidate) => candidate.id === interestId);
      if (!interest) return;
      const existingProfile = interest.profileId
        ? preparedState.profiles.find((profile) => profile.id === interest.profileId)
        : preparedState.profiles.find(
            (profile) => profile.name.trim().toLowerCase() === interest.playerName.trim().toLowerCase()
          );
      const targetProfile = existingProfile ?? buildPlayerProfileInState(
        preparedState,
        interest.playerName,
        interest.gameId,
        { notes: 'Created when table started' },
        { createProfileId: memberId, todayDate, nextYearDate }
      );
      preparedState = {
        ...preparedState,
        profiles: existingProfile ? preparedState.profiles : [...preparedState.profiles, targetProfile],
        interests: preparedState.interests.map((candidate) =>
          candidate.id === interest.id ? { ...candidate, profileId: targetProfile.id } : candidate
        )
      };
    });
    const result = startTableWithPlayers(
      preparedState,
      session,
      selectedIds,
      triggeringCardHouse,
      { createId: uid, nowIso }
    );
    persist(result.state, true, {
      feature: 'Tables',
      action: 'Started table',
      metadata: { gameId: session.gameId, players: result.selectedPlayerCount + result.alreadySeatedCount }
    });
    // Operational telemetry is best-effort; the completed table transition remains authoritative.
    window.tableManagerDesktop?.recordClientEvent('table-started', 'tables', {
      gameId: session.gameId,
      tableId: session.id,
      tableLabel: result.table?.label ?? session.label,
      playerCount: result.playerCount,
      selectedPlayers: result.selectedPlayerCount,
      alreadySeated: result.alreadySeatedCount
    }, route).catch(() => undefined);
    if (result.skippedErrors.length) {
      setSaveStatus({ state: 'error', message: result.skippedErrors[0] });
    }
    setStartPlayerDrafts((drafts) => ({ ...drafts, [session.id]: [] }));
  };

  const movePlayerToTable = (playerSession: PlayerSession, targetTableId: string) => {
    const sourceTable = state.sessions.find((row) => row.id === playerSession.tableId) ?? null;
    const targetTable = state.sessions.find((row) => row.id === targetTableId);
    const recorded = runRecording('session.move', (session) => {
      if (!targetTable) return Promise.reject(new Error('Review the current target table before trying again.'));
      return session.movePlayerSession({ playerSessionId: playerSession.id, targetTableId, preferredSourceSeat: playerSession.seatNumber ?? 0 });
    }, targetTable ? { type: 'session.move', playerSession, sourceTable, targetTable } : undefined);
    if (recorded) return recorded;
    const result = movePlayerToTableInState(state, playerSession, targetTableId, { createId: uid, nowIso });
    if (!result.ok) {
      if (result.error) window.alert(result.error);
      return;
    }
    persist(result.state, true, {
      feature: 'Tables',
      action: 'Moved player',
      metadata: { fromTableId: playerSession.tableId, toTableId: targetTableId }
    });
  };

  const getMoveTargets = (sourceTableId: string) =>
    state.sessions
      .filter((session) => session.id !== sourceTableId && session.status !== 'Closed' && session.status !== 'Failed to Start')
      .map((session) => ({
        id: session.id,
        label: `${session.label} - ${state.games.find((game) => game.id === session.gameId)?.name ?? 'Table'}`,
        openSeats: Math.max(0, session.maxSeats - getActivePlayerSessionsForTable(state, session.id).length)
      }))
      .filter((target) => target.openSeats > 0);

  // Kept as a named application boundary: characterization coverage invokes this
  // transition directly even though the current view does not render its control.
  const markPlayerLeft = (interest: Interest) => {
    const timestamp = nowIso();
    return commitStaffTransition((sourceState) => {
      const currentInterest = sourceState.interests.find((item) => item.id === interest.id);
      if (!currentInterest || currentInterest.status === 'Removed') return sourceState;
      const result = markInterestPlayerLeft(sourceState, currentInterest, { nowIso: () => timestamp });
      return result.notification
        ? withGameFrequencyInAppNotifications(result.state, result.notification.gameId, result.notification.reason)
        : result.state;
    });
  };

  const getActivePlayerSessionForProfile = (sourceState: AppState, profile: PlayerProfile) =>
    getActiveProfileSession(sourceState, profile);

  const getActivePlayerSessionForInterest = (sourceState: AppState, interest: Interest) => {
    if (interest.profileId) {
      return sourceState.playerSessions.find(
        (session) =>
          session.profileId === interest.profileId &&
          session.gameId === interest.gameId &&
          !session.leftAt
      );
    }
    const normalizedName = interest.playerName.trim().toLowerCase();
    const matches = sourceState.playerSessions.filter(
      (session) =>
        session.playerName.trim().toLowerCase() === normalizedName &&
        session.gameId === interest.gameId &&
        !session.leftAt
    );
    return matches.length === 1 ? matches[0] : undefined;
  };

  const markPlayerSessionLeft = (
    playerSession: PlayerSession,
    cashOutAmount: number | undefined,
    cashOutNote = ''
  ) => {
    const timestamp = nowIso();
    return commitStaffTransition((sourceState) => {
      const currentSession = sourceState.playerSessions.find(
        (session) => session.id === playerSession.id && !session.leftAt
      );
      if (!currentSession) return sourceState;
      const result = markPlayerSessionLeftInState(
        sourceState,
        currentSession,
        cashOutAmount,
        cashOutNote,
        { createId: uid, nowIso: () => timestamp }
      );
      return withGameFrequencyInAppNotifications(
        result.state,
        result.notification.gameId,
        result.notification.reason
      );
    }, {
      feature: 'Seating',
      action: 'Marked player left',
      metadata: { gameId: playerSession.gameId, tableId: playerSession.tableId }
    });
  };

  const deleteInterest = async (id: string) => {
    const selectedInterest = stateRef.current.interests.find((interest) => interest.id === id);
    if (!selectedInterest) return false;
    const isInClub = selectedInterest.status === 'Arrived' || selectedInterest.status === 'Seated';
    if (!isInClub) {
      if (!window.confirm('Remove this interest entry?')) return false;
      return commitStaffTransition((sourceState) => {
        const currentInterest = sourceState.interests.find((interest) => interest.id === id);
        if (
          !currentInterest ||
          currentInterest.status === 'Arrived' ||
          currentInterest.status === 'Seated' ||
          currentInterest.status === 'Removed'
        ) return sourceState;
        return removeWaitlistInterest(sourceState, id);
      }, {
        feature: 'Waitlist',
        action: 'Removed interest'
      });
    }
    if (!window.confirm(`Check out ${selectedInterest.playerName}?`)) return false;
    const timestamp = nowIso();
    return commitStaffTransition((sourceState) => {
      const currentInterest = sourceState.interests.find(
        (interest) => interest.id === id && (interest.status === 'Arrived' || interest.status === 'Seated')
      );
      if (!currentInterest) return sourceState;
      const currentSession = getActivePlayerSessionForInterest(sourceState, currentInterest);
      if (!currentSession) {
        const result = markInterestPlayerLeft(sourceState, currentInterest, { nowIso: () => timestamp });
        return result.notification
          ? withGameFrequencyInAppNotifications(result.state, result.notification.gameId, result.notification.reason)
          : result.state;
      }
      const sessionResult = markPlayerSessionLeftInState(
        sourceState,
        currentSession,
        undefined,
        'Checked out from the In Club list',
        { createId: uid, nowIso: () => timestamp }
      );
      const interestResult = markInterestPlayerLeft(
        sessionResult.state,
        currentInterest,
        { nowIso: () => timestamp }
      );
      return withGameFrequencyInAppNotifications(
        interestResult.state,
        sessionResult.notification.gameId,
        sessionResult.notification.reason
      );
    }, {
      feature: 'Profiles',
      action: 'Checked player out from club',
      metadata: { gameId: selectedInterest.gameId }
    });
  };

  const requestPlayerCashOut = (playerSession: PlayerSession) => {
    // The keyed seat marker survives removal of the player card after a successful save.
    const renderedSeat = document.activeElement?.closest('.poker-seat-card')?.querySelector('.poker-seat-number')?.textContent;
    const seatNumber = playerSession.seatNumber ?? Number(renderedSeat);
    cashOutFallbackFocusRef.current = document.activeElement?.closest('.poker-table-shell')
      ?.querySelector<HTMLButtonElement>(`.poker-position-marker[aria-label="Seat ${seatNumber} occupied"]`) ?? null;
    setCashOutDraft({ playerSessionId: playerSession.id, amount: '', note: '' });
  };

  const addPhysicalTable = (labelInput: string, maxSeats: TableCap) => {
    const label = labelInput.trim();
    if (!label) return;
    const result = createPhysicalTableInState(state, label, maxSeats, { createId: uid, nowIso });
    if (!result) {
      window.alert('A permanent table with this name already exists.');
      return;
    }
    persist(result.state, true, {
      feature: 'Tables',
      action: 'Added permanent table',
      metadata: { label, maxSeats }
    });
  };

  const addSession = (gameId: string, physicalTableId?: string) => {
    const result = createFormingTable(state, gameId, { createId: uid, nowIso }, physicalTableId);
    if (!result) {
      if (physicalTableId) window.alert('That physical table is no longer available.');
      else if ((state.physicalTables ?? []).length) window.alert('No permanent tables are currently available.');
      return;
    }
    const createdSession = result.state.sessions.find((session) => session.id === result.sessionId);
    const notifiedState = withGameFrequencyInAppNotifications(result.state, gameId, 'game-forming');
    persist(notifiedState, true, {
      feature: 'Tables',
      action: 'Created forming table',
      metadata: {
        gameId,
        ...(createdSession?.physicalTableId ? { physicalTableId: createdSession.physicalTableId } : {})
      }
    });
    if (result.defaultStartPlayerIds.length) {
      setStartPlayerDrafts((drafts) => ({ ...drafts, [result.sessionId]: result.defaultStartPlayerIds }));
    }
  };

  const addPlannedSession = () => {
    const result = createPlannedTable(
      state,
      coordinationConfig.gameId,
      participantPool,
      { createId: uid, nowIso }
    );
    if (!result) {
      if ((state.physicalTables ?? []).length) window.alert('No permanent tables are currently available.');
      return;
    }
    persist(result.state, true, {
      feature: 'Table builder',
      action: 'Created planned table',
      metadata: { gameId: coordinationConfig.gameId, players: result.playerCount }
    });
  };

  const createBalancedTable = (plan: BalancePlan) => {
    const nextState = createBalancedTableInState(state, plan, { createId: uid, nowIso });
    if (!nextState) {
      if ((state.physicalTables ?? []).length) window.alert('No permanent table has enough open seats for this balance.');
      return;
    }
    persist(nextState, true, {
      feature: 'Table builder',
      action: 'Created balanced table',
      metadata: { gameId: plan.game.id, players: plan.tableBProjectedSeats }
    });
  };

  const updateSession = (id: string, patch: Partial<GameSession>) => {
    persist(updateTableSession(state, id, patch, { createId: uid, nowIso }));
  };

  const updateSessionTimestamp = (id: string, key: 'startedAt' | 'endedAt', value: string) => {
    const nextValue = fromDateTimeInput(value);
    persist(correctTableTimestamp(state, id, key, nextValue, { createId: uid, nowIso }));
  };

  const recordTableEvent = (session: GameSession, type: TableEventType, reason: string, note = '') => {
    const usage = { feature: 'Tables', action: type, metadata: { gameId: session.gameId, tableId: session.id, reason } };
    if (type !== 'Closed' && type !== 'Broke') {
      persist(
        recordTableLifecycleEvent(state, session, type, reason, note, { createId: uid, nowIso }),
        true,
        usage
      );
      return;
    }
    const timestamp = nowIso();
    return commitStaffTransition((sourceState) => {
      const currentSession = sourceState.sessions.find(
        (candidate) =>
          candidate.id === session.id &&
          candidate.status !== 'Closed' &&
          candidate.status !== 'Failed to Start'
      );
      return currentSession
        ? recordTableLifecycleEvent(
            sourceState,
            currentSession,
            type,
            reason,
            note,
            { createId: uid, nowIso: () => timestamp }
          )
        : sourceState;
    }, usage);
  };

  const failFormingGame = (session: GameSession) => {
    const draft = eventDrafts[session.id];
    recordTableEvent(session, 'Failed to Start', draft?.failReason || failedStartReasons[0], draft?.failNote ?? '');
  };

  const beginEditProfile = (profile: PlayerProfile) => {
    setEditingProfileId(profile.id);
    setProfileEditDraft({ ...profile });
    setProfileFormMessage('');
  };

  const cancelEditProfile = () => {
    setEditingProfileId(null);
    setProfileEditDraft(null);
  };

  const saveProfileEdit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!profileEditDraft) return;
    const result = saveEditedProfile(state, profileEditDraft);
    if (!result.ok) {
      setProfileFormMessage(result.message);
      return;
    }
    persist(result.state, true, {
      feature: 'Profiles',
      action: 'Updated profile',
      metadata: { profileId: result.profile.id }
    });
    setProfileFormMessage(result.message);
    cancelEditProfile();
  };

  const approvePlayerIdentity = (profile: PlayerProfile) => {
    const result = approvePlayerIdentityInState(
      state,
      profile,
      {
        accountKey: getAccountKeyFromState(state),
        clubDisplayName: getClubDisplayName(state),
        staffId: state.settings.activeStaffId
      },
      { createId: uid, nowDate: () => new Date() }
    );
    if (!result.ok) {
      if (result.message) setProfileFormMessage(result.message);
      return;
    }
    persist(result.state, true, {
      feature: 'Profiles',
      action: 'Approved player ID',
      metadata: { profileId: profile.id, captureMethod: profile.identityCaptureMethod ?? 'unknown' }
    });
    setProfileFormMessage(result.message);
  };

  const markMembershipPaidInPerson = (profile: PlayerProfile) => {
    const result = markMembershipPaidInPersonInState(
      state,
      profile,
      {
        accountKey: getAccountKeyFromState(state),
        clubDisplayName: getClubDisplayName(state),
        staffId: state.settings.activeStaffId
      },
      { createId: uid, nowDate: () => new Date() }
    );
    if (!result.ok) {
      if (result.message) setProfileFormMessage(result.message);
      return;
    }
    persist(result.state, true, {
      feature: 'Profiles',
      action: 'Recorded in-person membership payment',
      metadata: { profileId: profile.id, transactionId: result.state.profiles.find((candidate) => candidate.id === profile.id)?.membershipPaymentTransactionId ?? 'not-required' }
    });
    setProfileFormMessage(result.message);
  };

  const approveMembershipRequest = (profile: PlayerProfile) => {
    const result = approveMembershipRequestInState(
      state,
      profile,
      { accountKey: getAccountKeyFromState(state), clubDisplayName: getClubDisplayName(state) },
      { createId: uid, nowIso, nowMs: Date.now }
    );
    if (!result.ok) return;
    persist(result.state, true, {
      feature: 'Profiles',
      action: 'Approved membership application',
      metadata: { profileId: profile.id, plan: profile.membershipPlan || 'monthly' }
    });
    setProfileFormMessage(result.message);
  };

  const addProfile = (event: React.FormEvent) => {
    event.preventDefault();
    const result = createActiveMemberProfile(
      state,
      newProfile,
      { createProfileId: memberId, createId: uid, nowDate: () => new Date(), nowIso }
    );
    if (!result.ok) {
      if (result.code === 'duplicate-name') setProfileSearch(result.profileName);
      setProfileFormMessage(result.message);
      return;
    }
    persist(result.state, true, {
      feature: 'Profiles',
      action: 'Added profile',
      metadata: { preferredGameId: newProfile.preferredGameId }
    });
    setProfileFormMessage(result.message);
    setNewProfile(createNewProfileDraft());
  };

  const archivePlayerProfile = (profile: PlayerProfile) => {
    if (!window.confirm(`Move ${profile.name} to Past players? Their history and saved time will be kept.`)) return;
    persist(
      archivePlayerProfileInState(state, profile.id, nowIso(), 'Archived by staff'),
      true,
      { feature: 'Profiles', action: 'Archived player profile', metadata: { profileId: profile.id } }
    );
  };

  const restorePlayerProfile = (profile: PlayerProfile) => {
    persist(
      restorePlayerProfileInState(state, profile.id),
      true,
      { feature: 'Profiles', action: 'Restored player profile', metadata: { profileId: profile.id } }
    );
  };

  const updateScriptTemplate = (index: number, value: string) => {
    persist({
      ...state,
      scriptTemplates: state.scriptTemplates.map((template, templateIndex) => (templateIndex === index ? value : template))
    });
  };

  const exportPilotReport = () => {
    const report = buildAnalyticalReportPayload(state, analytics, usageAnalytics);
    const rows = [
      [branding.product.pilotReportName, new Date().toISOString()],
      ['Club', report.account.clubName],
      ['Account', report.account.accountName],
      ['Contact', report.account.contactName],
      ['Email', report.account.email],
      ['License', report.account.license],
      ['Occupied seat-hours', String(report.operational.occupiedSeatHours)],
      ['Average wait', `${report.operational.averageWaitMinutes}m`],
      ['Waitlist conversion', `${report.operational.waitlistConversionRate}%`],
      ['Games started', String(report.operational.gamesStarted)],
      ['Table breaks', String(report.operational.tableBreaks)],
      ['Failed starts', String(report.operational.failedStarts)],
      ['Estimated time-fee revenue', `$${report.operational.estimatedTimeFeeRevenue}`],
      ['Expired time seats', String(report.operational.expiredTimeFeeSeats)],
      ['Recorded table drop', `$${report.operational.recordedDropTotal}`],
      ['Estimated drop revenue', `$${report.operational.estimatedDropRevenue}`],
      [''],
      ['Collection by game', 'Time fees est.', 'Recorded drop', 'Estimated drop'],
      ...report.collectionByGame.map((entry) => [entry.game, `$${entry.timeRevenue.toFixed(2)}`, `$${entry.recordedDrop.toFixed(2)}`, `$${entry.estimatedDrop.toFixed(2)}`]),
      ['Usage events', report.usage.totalEvents.toString()],
      ['Usage events last 24h', report.usage.eventsLast24Hours.toString()],
      ['Usage events last 7d', report.usage.eventsLast7Days.toString()],
      [''],
      ['Feature usage', 'Count', 'Last used'],
      ...report.usage.features.map((entry) => [entry.feature, entry.count.toString(), entry.lastUsedAt]),
      [''],
      ['Action usage', 'Feature', 'Count', 'Last used'],
      ...report.usage.actions.map((entry) => [entry.action, entry.feature, entry.count.toString(), entry.lastUsedAt]),
      [''],
      ['Staff usage', 'Role', 'Count', 'Last used'],
      ...report.usage.staff.map((entry) => [entry.staffName, entry.staffRole, entry.count.toString(), entry.lastUsedAt]),
      [''],
      ['Recent usage events', 'Feature', 'Action', 'Staff', 'Route'],
      ...report.usage.recentEvents.map((entry) => [entry.timestamp, entry.feature, entry.action, entry.staffName ?? '', entry.route]),
      [''],
      ['Feedback count', state.feedback.length.toString()],
      ...report.feedback.map((entry) => [`${entry.role} feedback`, entry.text])
    ];
    const csv = rows.map((row) => row.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(',')).join('\n');
    const result = downloadTextFile({
      content: csv,
      fileName: `table-manager-pilot-${new Date().toISOString().slice(0, 10)}.csv`,
      mimeType: 'text/csv'
    });
    setReportMessage(result.ok ? 'Pilot report exported.' : `Pilot report export failed: ${result.error}`);
  };

  const submitAnalyticalReport = async () => {
    setReportMessage('Submitting report...');
    try {
      const result = await window.tableManagerDesktop?.submitAnalyticalReport(buildAnalyticalReportPayload(state, analytics, usageAnalytics));
      if (!result) {
        setReportMessage('Embedded backend is only available in the desktop app.');
        return;
      }
      setBackendStatus(result.backend);
      const deliveryLabel = result.deliveryStatus === 'delivered' ? 'delivered' : result.deliveryStatus === 'queued' ? 'queued for retry' : 'stored locally';
      setReportMessage(`Report ${deliveryLabel} at ${formatClock(result.createdAt)}.`);
      persist(state, false, { feature: 'Reporting backend', action: 'Submitted analytical report' });
    } catch (error) {
      setReportMessage(error instanceof Error ? `Report failed: ${error.message}` : 'Report failed.');
    }
  };

  const mergeDuplicateProfiles = (profilesToMerge: PlayerProfile[]) => {
    if (!profilesToMerge.length) return;
    persist(mergeDuplicateProfilesInState(state, profilesToMerge));
  };

  const addProfileToClub = (profile: PlayerProfile) => {
    const commandSession = commandSync.getSession();
    if (commandSync.profileCheckInRouted || commandSession?.getView().profileCheckInRouted) {
      const session = commandSession;
      if (!session) return Promise.resolve(false);
      return session.requestProfileCheckIn(profile.id, { setStatus: setSaveStatus, onConfirmed: (preferredGameId) => {
          const current = stateRef.current;
          const next = applyWaitlistDemandPrompt(current, getWaitlistDemandPrompt(current, preferredGameId));
          if (next !== current) void persist(next, true, { feature: 'Profiles', action: 'Accepted table prompt' });
      } });
    }
    const timestamp = nowIso();
    let demandChoice: string | null | undefined;
    const preferredGameId = profile.preferredGameIds?.[0] || profile.preferredGameId;
    return commitStaffTransition((sourceState) => {
      const currentProfile = sourceState.profiles.find((candidate) => candidate.id === profile.id);
      if (!currentProfile) return sourceState;
      const alreadyCheckedIn = isProfileCheckedIntoClub(sourceState, currentProfile);
      if (alreadyCheckedIn) return sourceState;

      const result = checkProfileIntoClub(
        sourceState,
        currentProfile,
        { createId: uid, nowIso: () => timestamp }
      );
      const demandPrompt = getWaitlistDemandPrompt(result.state, result.preferredGameId);
      if (!demandPrompt) return result.state;
      if (demandChoice === undefined) {
        demandChoice = window.prompt(demandPrompt.message, demandPrompt.defaultChoice);
      }
      const normalizedChoice = demandChoice?.trim().toLowerCase() ?? '';
      if (normalizedChoice.startsWith('switch')) return switchOpenTableToGame(result.state, demandPrompt.gameId);
      if (normalizedChoice.startsWith('start')) {
        return addSessionToState(
          result.state,
          demandPrompt.gameId,
          `Prompted by ${demandPrompt.activeCount} interested players`
        );
      }
      return result.state;
    }, {
      feature: 'Profiles',
      action: 'Checked player into club',
      metadata: { preferredGameId, seated: false }
    });
  };

  const handleMembershipQrCheckIn = async (rawValue: string) => {
    const { runMembershipQrCheckIn } = await import('./lib/membershipQr');
    await runMembershipQrCheckIn(rawValue, {
      authorize: () => authorizeStaffAction('staff-sign', setQrScanMessage),
      readCurrentContext: () => ({ access: stateRef.current.settings.pilotAccess ?? null, session: staffSessionRef.current }),
      redeem: window.tableManagerDesktop?.redeemMembershipQr,
      clearCurrentSession: clearTrustedStaffSelection,
      applyState: (nextState) => setState(normalizeState(nextState)),
      clearInput: () => setQrManualValue(''),
      setMessage: setQrScanMessage
    });
  };

  useMembershipQrScanner({
    onCode: handleMembershipQrCheckIn,
    playerPopup,
    qrScanAttempt,
    qrScannerControlsRef,
    qrVideoRef,
    setQrScanMessage
  });

  const {
    openQrScanner,
    restartQrScanner,
    submitQrManual
  } = createMembershipQrDialogActions({
    onCode: handleMembershipQrCheckIn,
    qrManualValue,
    qrScannerControlsRef,
    setPlayerPopup,
    setQrManualValue,
    setQrScanAttempt,
    setQrScanMessage
  });

  const removeProfileFromClub = (profile: PlayerProfile) => {
    const selectedSession = getActivePlayerSessionForProfile(stateRef.current, profile);
    const timestamp = nowIso();
    return commitStaffTransition((sourceState) => {
      const currentProfile = sourceState.profiles.find((candidate) => candidate.id === profile.id);
      if (!currentProfile) return sourceState;
      const currentSession = getActivePlayerSessionForProfile(sourceState, currentProfile);
      const sessionResult = currentSession
        ? markPlayerSessionLeftInState(
            sourceState,
            currentSession,
            undefined,
            'Checked out from the player directory',
            { createId: uid, nowIso: () => timestamp }
          )
        : null;
      const nextState = removeProfileFromClubInState(
        sessionResult?.state ?? sourceState,
        currentProfile,
        { nowIso: () => timestamp }
      );
      return sessionResult
        ? withGameFrequencyInAppNotifications(
            nextState,
            sessionResult.notification.gameId,
            sessionResult.notification.reason
          )
        : nextState;
    }, {
      feature: 'Profiles',
      action: 'Checked player out from club',
      metadata: {
        gameId: selectedSession?.gameId || profile.preferredGameIds?.[0] || profile.preferredGameId,
        seated: Boolean(selectedSession)
      }
    });
  };

  const profileImportContext: ProfileImportContext = {
    games: state.games,
    createProfileId: memberId,
    todayDate,
    nextYearDate,
    resolveGameId,
    validTableTags: gameQualityTags
  };

  const commitImportedProfiles = async (imported: PlayerProfile[],
    mergeImportedProfiles: typeof import('./domain/profileImport').mergeImportedProfiles, isCurrent: () => boolean) => {
    if (!isCurrent() || !imported.length) return 0;
    const currentState = stateRef.current;
    const result = mergeImportedProfiles(currentState.profiles, imported);
    if (!result.importedProfiles.length) return 0;
    const saveResult = await persist({ ...currentState, profiles: result.profiles }, true, {
      feature: 'Profiles',
      action: 'Imported profiles',
      metadata: { count: result.importedProfiles.length }
    });
    if (!saveResult.ok) {
      throw new Error(saveResult.error || 'The player import could not be saved to the authoritative club state.');
    }
    return result.importedProfiles.length;
  };

  const importProfileFile = async (file?: File) => {
    if (!file) return;
    const generation = profileImportScopeRef.current.generation;
    const isCurrent = () => profileImportScopeRef.current.generation === generation && commandSync.isCurrentBinding();
    const draftAtStart = importText;
    if (!isCurrent()) return;
    try {
      if (file.name.toLowerCase().endsWith('.csv')) {
        await validateLocalImport(file, 'profile-csv');
        const [importer, text] = await Promise.all([loadProfileImport(), file.text()]);
        if (!isCurrent()) return;
        const rows = importer.parseCsvRows(text);
        const importedCount = await commitImportedProfiles(importer.profilesFromImportedRecords(rows, profileImportContext), importer.mergeImportedProfiles, isCurrent);
        if (!isCurrent()) return;
        setProfileImportMessage(importedCount ? `Imported ${importedCount} player${importedCount === 1 ? '' : 's'} into this club.` : 'No new player records were found in this file.');
        setImportText(current => current === draftAtStart ? '' : current);
        return;
      }
      await validateLocalImport(file, 'profile-xlsx');
      const [importer, { parseProfileWorkbookRecords }] = await Promise.all([loadProfileImport(), import('./lib/profileWorkbookImport')]);
      const rows = await parseProfileWorkbookRecords(await file.arrayBuffer());
      if (!isCurrent()) return;
      const importedCount = await commitImportedProfiles(importer.profilesFromImportedRecords(rows, profileImportContext), importer.mergeImportedProfiles, isCurrent);
      if (!isCurrent()) return;
      setProfileImportMessage(importedCount ? `Imported ${importedCount} player${importedCount === 1 ? '' : 's'} into this club.` : 'No new player records were found in this file.');
      setImportText(current => current === draftAtStart ? '' : current);
    } catch (error) {
      if (isCurrent()) setProfileImportMessage(error instanceof Error ? error.message : 'Unable to import that player file.');
    }
  };

  const importProfiles = async () => {
    const text = importText;
    const generation = profileImportScopeRef.current.generation;
    const isCurrent = () => profileImportScopeRef.current.generation === generation && commandSync.isCurrentBinding();
    if (!text.trim() || !isCurrent()) return;
    try {
      const importer = await loadProfileImport();
      if (!isCurrent()) return;
      const importedCount = await commitImportedProfiles(importer.parsePastedProfiles(text, profileImportContext), importer.mergeImportedProfiles, isCurrent);
      if (!isCurrent()) return;
      setProfileImportMessage(importedCount ? `Imported ${importedCount} player${importedCount === 1 ? '' : 's'} into this club.` : 'No new player records were found in this text.');
      setImportText(current => current === text ? '' : current);
    } catch (error) {
      if (isCurrent()) setProfileImportMessage(error instanceof Error ? error.message : 'Unable to import those player records.');
    }
  };

  const {
    currentNightClose,
    effectiveNightCloseActuals,
    nightCloseHasMissingActual,
    nightCloseTables,
    nightCloseTotals,
    nightCloseWarnings
  } = getNightCloseWorkspace(state, nightCloseActuals);

  const saveNightClose = () => {
    const result = saveNightCloseInState(
      state,
      { current: currentNightClose, tables: nightCloseTables, warnings: nightCloseWarnings, notes: nightCloseNotes },
      currentNightClose?.status ?? 'Draft',
      { createId: uid, nowIso, todayDate }
    );
    if (!result.ok) return currentNightClose;
    persist(result.state, true, { feature: 'Night close', action: 'Saved reconciliation draft', route: 'summary' });
    return result.record;
  };

  const authorizeStaffAction = async (
    action: 'staff-sign' | 'manager-lock' | 'manager-reopen' | 'staff-admin',
    presentFailure: (message: string) => void = (message) => window.alert(message)
  ) => {
    const staffRequirement = action === 'staff-sign' ? 'an active staff account' : 'an Owner or Manager';
    const trustedSession = staffSessionRef.current;
    const authorize = window.tableManagerDesktop?.authorizeStaffAction;
    const current = trustedSession ? applyTrustedStaffProjection(trustedSession) : null;
    if (!trustedSession || !current || !authorize) {
      clearTrustedStaffSelection();
      presentFailure(`Select and verify ${staffRequirement} before this action.`);
      return null;
    }
    let result: { ok: boolean; error?: string; reauthenticate?: boolean };
    try {
      result = await authorize({ token: trustedSession.token, action });
    } catch {
      if (staffSessionRef.current?.token === trustedSession.token) {
        clearTrustedStaffSelection();
      }
      presentFailure('Staff authorization is temporarily unavailable. Select the staff account again.');
      return null;
    }
    const latestSession = staffSessionRef.current;
    if (
      latestSession?.token !== trustedSession.token ||
      !applyTrustedStaffProjection(latestSession)
    ) {
      presentFailure('The active staff selection changed before authorization completed. Try again.');
      return null;
    }
    if (!result.ok) {
      if (result.reauthenticate !== false) clearTrustedStaffSelection();
      presentFailure(result.error || 'Staff reauthentication is required.');
      return null;
    }
    return latestSession;
  };

  const signNightClose = async () => {
    if (!await authorizeStaffAction('staff-sign')) return;
    const currentState = stateRef.current;
    const workspace = getNightCloseWorkspace(currentState, nightCloseActuals);
    const result = signNightCloseInState(
      currentState,
      {
        current: workspace.currentNightClose,
        tables: workspace.nightCloseTables,
        warnings: workspace.nightCloseWarnings,
        notes: nightCloseNotes
      },
      workspace.nightCloseTotals,
      { createId: uid, nowIso, todayDate }
    );
    if (!result.ok) {
      if (result.message) window.alert(result.message);
      return;
    }
    persist(result.state, true,
      { feature: 'Night close', action: 'Staff signed reconciliation', route: 'summary', metadata: { discrepancy: Number(workspace.nightCloseTotals.discrepancy.toFixed(2)) } });
  };

  const approveAndLockNightClose = async () => {
    const validationError = getNightCloseLockError(state, currentNightClose);
    if (validationError) {
      window.alert(validationError);
      return;
    }
    if (!await authorizeStaffAction('manager-lock')) return;
    const currentState = stateRef.current;
    const workspace = getNightCloseWorkspace(currentState, nightCloseActuals);
    const latestValidationError = getNightCloseLockError(currentState, workspace.currentNightClose);
    if (latestValidationError) {
      window.alert(latestValidationError);
      return;
    }
    if (!window.confirm(
      `Lock tonight's reconciliation with a ${workspace.nightCloseTotals.discrepancy < 0 ? '-' : '+'}$${Math.abs(workspace.nightCloseTotals.discrepancy).toFixed(2)} discrepancy?\n\nThis will close every current table, remove all seated players, and reset Recent Activity.`
    )) return;
    if (!workspace.currentNightClose) return;
    const result = lockNightClose(
      currentState,
      {
        current: workspace.currentNightClose,
        tables: workspace.nightCloseTables,
        warnings: workspace.nightCloseWarnings,
        notes: nightCloseNotes
      },
      workspace.nightCloseTotals,
      getAnalytics(currentState).currentNight,
      { createId: uid, nowIso, todayDate }
    );
    if (!result.ok) {
      if (result.message) window.alert(result.message);
      return;
    }
    persist(result.state, true, {
      feature: 'Night close',
      action: 'Manager approved and locked night',
      route: 'summary',
      metadata: { discrepancy: Number(workspace.nightCloseTotals.discrepancy.toFixed(2)) }
    });
  };

  const reopenNightClose = async () => {
    const validationError = getNightCloseReopenError(state, currentNightClose);
    if (validationError) {
      window.alert(validationError);
      return;
    }
    if (!await authorizeStaffAction('manager-reopen')) return;
    const currentState = stateRef.current;
    const workspace = getNightCloseWorkspace(currentState, nightCloseActuals);
    const latestValidationError = getNightCloseReopenError(currentState, workspace.currentNightClose);
    if (latestValidationError) {
      window.alert(latestValidationError);
      return;
    }
    const reason = window.prompt('Reason for reopening this locked reconciliation:')?.trim();
    if (!reason || !workspace.currentNightClose) return;
    const result = reopenNightCloseInState(
      currentState,
      workspace.currentNightClose,
      reason,
      { createId: uid, nowIso, todayDate }
    );
    if (!result.ok) {
      if (result.message) window.alert(result.message);
      return;
    }
    persist(result.state, true,
      { feature: 'Night close', action: 'Reopened locked reconciliation', route: 'summary' });
  };

  const exportJson = () => {
    const backup = createBackupEnvelope(state);
    const result = downloadTextFile({
      content: JSON.stringify(backup, null, 2),
      fileName: `table-manager-backup-${backup.exportedAt.slice(0, 10)}.json`,
      mimeType: 'application/json'
    });
    setBackupMessage(result.ok ? 'Restorable backup exported.' : `Backup export failed: ${result.error}`);
  };

  const downloadRoomDataExport = () => {
    const roomData = createRoomDataExport(state);
    return downloadTextFile({
      content: JSON.stringify(roomData, null, 2),
      fileName: `orbit-room-data-${roomData.exportedAt.slice(0, 10)}.json`,
      mimeType: 'application/json;charset=utf-8'
    });
  };

  const exportRoomData = () => {
    const result = downloadRoomDataExport();
    setBackupMessage(result.ok ? 'Room data exported.' : `Room data export failed: ${result.error}`);
  };

  const importBackupFile = async (file?: File) => {
    setBackupMessage('');
    if (!file) return;
    try {
      await validateLocalImport(file, 'backup-json');
      const parsed = JSON.parse(await file.text());
      const backup = readBackupEnvelope<PersistedAppState>(parsed);
      const restored = normalizeState(backup.state);
      if (!window.confirm(`Restore backup from ${backup.exportedAt || 'unknown date'}? This replaces the current local app state.`)) return;
      const result = await persist(restored, true, { feature: 'Data safety', action: 'Restored backup' });
      setBackupMessage(result.ok ? 'Backup committed to the server.' : result.error);
    } catch (error) {
      setBackupMessage(error instanceof Error ? error.message : 'Unable to restore backup.');
    }
  };

  const exportCsv = () => {
    const rows = [
      ['Metric', 'Value'],
      ['Report period', reportWindow.label],
      ['Total profit (gross)', `$${reportFinancials.totalProfit.toFixed(2)}`],
      ['Time-fee payments', `$${reportFinancials.timeFees.toFixed(2)}`],
      ['Recorded table drop', `$${reportFinancials.recordedDrop.toFixed(2)}`],
      ['Membership revenue', `$${reportFinancials.membershipRevenue.toFixed(2)}`],
      ['Tournament revenue', `$${reportFinancials.tournamentRevenue.toFixed(2)}`],
      ['Hands logged', reportState.handCountLogs.reduce((sum, entry) => sum + entry.hands, 0).toString()],
      ['Occupied seat-hours', reportAnalytics.currentNight.occupiedSeatHours.toFixed(2)],
      ['Average seat-hours/player', reportAnalytics.averageSeatHoursPerPlayer.toFixed(2)],
      ['Average wait minutes', reportAnalytics.averageWaitMinutes.toFixed(0)],
      ['Waitlist conversion', `${(reportAnalytics.conversionRate * 100).toFixed(0)}%`],
      ['Games started', reportState.sessions.filter((session) => session.status !== 'Failed to Start').length.toString()],
      ['Failed starts', reportAnalytics.failedStarts.toString()],
      ['Table breaks', reportAnalytics.tableBreaks.toString()],
      ['Peak active tables', reportAnalytics.peakActiveTables.toString()],
      ['Median wait minutes', reportAnalytics.medianWaitMinutes.toFixed(0)],
      ['Confirmed to arrived', `${(reportAnalytics.confirmedArrivalRate * 100).toFixed(0)}%`],
      ['Waitlist abandonment', reportAnalytics.waitlistAbandonmentCount.toString()],
      ['Lost seat-hour estimate', reportAnalytics.lostSeatHourEstimate.toFixed(1)],
      ['Expired time-fee seats', reportAnalytics.expiredTimeFeeSeats.toString()],
      ['Estimated drop revenue', `$${reportAnalytics.estimatedDropRevenue.toFixed(2)}`],
      ...reportFinancials.collectionByGame.flatMap((item) => [
        [`Time fees revenue - ${item.game}`, `$${item.timeFees.toFixed(2)}`],
        [`Recorded drop - ${item.game}`, `$${item.recordedDrop.toFixed(2)}`],
        [`Estimated drop - ${item.game}`, `$${(reportAnalytics.collectionValueByGame.find((estimate) => estimate.game === item.game)?.estimatedDrop ?? 0).toFixed(2)}`]
      ]),
      ...reportHourlyBreakdown.flatMap((item) => {
        const start = new Date(item.startMs);
        const end = new Date(item.startMs + 36e5);
        const label = `${start.toLocaleDateString()} ${start.toLocaleTimeString([], { hour: 'numeric' })}-${end.toLocaleTimeString([], { hour: 'numeric' })}`;
        return [
          [`Hourly total - ${label}`, `$${item.total.toFixed(2)}`],
          [`Hourly drop - ${label}`, `$${item.drop.toFixed(2)}`],
          [`Hourly time fees - ${label}`, `$${item.timeFees.toFixed(2)}`],
          [`Hourly memberships/tournaments - ${label}`, `$${item.otherRevenue.toFixed(2)}`]
        ];
      }),
      ...reportDealerBreakdown.flatMap((dealer) => [
        [`Dealer hours - ${dealer.dealerName}`, dealer.hours.toFixed(2)],
        [`Dealer hands - ${dealer.dealerName}`, dealer.hands.toString()],
        [`Dealer hands/hour - ${dealer.dealerName}`, dealer.handsPerHour.toFixed(2)]
      ]),
      ...reportAnalytics.waitByGame.map((item) => [`Wait by game - ${item.game}`, item.count ? `${item.averageMinutes.toFixed(0)} minutes` : 'No seated waits']),
      ...reportState.tableEvents
        .filter((event: { type: string; }) => event.type === 'Failed to Start' || event.type === 'Broke')
        .map((event: TableEvent) => [`${event.type} reason`, `${event.reason || 'Unspecified'}${event.note ? ` - ${event.note}` : ''}`])
    ];
    const csv = rows.map((row) => row.map((cell: string) => `"${cell.replace(/"/g, '""')}"`).join(',')).join('\n');
    const result = downloadTextFile({
      content: csv,
      fileName: `table-manager-${reportPeriod}-report-${reportAnchorDate}.csv`,
      mimeType: 'text/csv'
    });
    if (!result.ok) window.alert(`Report export failed: ${result.error}`);
  };

  const scanGroupMeText = () => {
    setGroupMeCandidates(parseGroupMeMessages(groupMeText, state.games, { createId: uid, getTimestamp: nowIso }));
    persist(state, false, { feature: 'Signals', action: 'Scanned pasted messages' });
  };

  const acceptGroupMeCandidate = (candidate: GroupMeCandidate) => {
    const existingProfile = state.profiles.find((profile: { name: string; }) => profile.name.toLowerCase() === candidate.playerName.toLowerCase());
    persist({
      ...state,
      interests: [
        {
          id: uid(),
          profileId: existingProfile?.id,
          playerName: candidate.playerName,
          gameId: candidate.gameId,
          status: candidate.status,
          timestamp: candidate.timestamp,
          interestedAt: candidate.timestamp,
          confirmedAt: candidate.status === 'Confirmed Coming' ? candidate.timestamp : undefined,
          arrivedAt: candidate.status === 'Arrived' ? candidate.timestamp : undefined,
          notes: `GroupMe/pasted: ${candidate.sourceText}`
        },
        ...state.interests
      ]
    }, true, { feature: 'Signals', action: 'Accepted message candidate', metadata: { gameId: candidate.gameId, confidence: candidate.confidence } });
    setGroupMeCandidates((candidates) => candidates.filter((item) => item.id !== candidate.id));
  };

  const rejectGroupMeCandidate = (id: string) => {
    setGroupMeCandidates((candidates) => candidates.filter((item) => item.id !== id));
  };

  const copyMessage = (message: string) => {
    // Clipboard access is optional; analytics preserves the existing attempted-copy policy.
    navigator.clipboard?.writeText(message).catch(() => undefined);
    persist(state, false, { feature: 'Staff scripts', action: 'Copied script' });
  };

  const openRoute = (target: Exclude<AppRoute, 'floor'>) => {
    window.location.hash = `/${target}`;
  };

  const openTableView = (sessionId: string) => {
    localStorage.setItem(`${storageKey}:table-view-session`, sessionId);
    window.location.hash = `/table?sessionId=${encodeURIComponent(sessionId)}`;
  };

  const openTournamentTv = (tournamentId: string) => {
    localStorage.setItem(`${storageKey}:tournament-tv-id`, tournamentId);
    const tvRoute = `/tournament-tv?tournamentId=${encodeURIComponent(tournamentId)}`;
    if (window.tableManagerDesktop) {
      window.tableManagerDesktop.openWindow('tournament-tv', { tournamentId }).catch(() => {
        window.alert('TV View could not open. Try again or restart Orbit.');
      });
      return;
    }
    const tvUrl = new URL(window.location.href);
    tvUrl.hash = tvRoute;
    const tvWindow = window.open(
      tvUrl.toString(),
      `orbit-tournament-tv-${tournamentId}`,
      'popup,width=1280,height=720'
    );
    if (tvWindow) {
      tvWindow.opener = null;
    } else {
      window.alert('TV View could not open. Allow pop-ups for Orbit and try again.');
    }
  };

  const closeRoute = () => {
    window.location.hash = '/floor';
  };

  const persistTournamentState = (nextState: AppState, usageAction: string) => {
    persist(nextState, true, { feature: 'Tournament manager', action: usageAction, route: 'tournaments' });
  };

  const {
    addTournamentEntry,
    advanceTournamentLevel,
    beginTournamentEdit,
    checkInTournamentPlayer,
    createTournament,
    drawTournamentTables,
    eliminateTournamentPlayer,
    pauseTournament,
    registerTournamentPlayer,
    resumeTournament,
    runTournamentAgain,
    saveTournamentSettings,
    startTournament,
    updateTournamentPayout
  } = createTournamentActions({
    ...tournamentWorkspace,
    clockNow,
    onPersist: persistTournamentState,
    selectedTournament,
    state
  });

  const updateSettings = (patch: Partial<AppState['settings']>) => {
    persist({ ...state, settings: { ...state.settings, ...patch } }, true, {
      feature: 'Settings',
      action: 'Updated settings',
      metadata: { keys: Object.keys(patch).join(',') }
    });
  };

  const updateDefaultTableCap = (cap: TableCap) => {
    persist(applyDefaultTableCap(state, cap), true, {
      feature: 'Settings',
      action: 'Updated table cap',
      metadata: { cap }
    });
  };

  const parseInitialGames = (input: string) =>
    input
      .split(/\r?\n|,/)
      .map((name) => name.trim())
      .filter(Boolean)
      .map((name) => ({
        id: safeAccountKeyPart(name) || uid(),
        name,
        maxSeats: 10,
        minInRoomForLikely: 3,
        minFlexibleForLikely: 2,
        minTotalForViable: 6
      }));

  const createAccountLogin = async () => {
    const username = (setupDraft.username || clubDraft.email).trim().toLowerCase();
    const password = setupDraft.password;
    if (!/^\S+@\S+\.\S+$/.test(username) || password.length < 12) {
      setPilotKeyError('Enter a valid login email and a password or passphrase with at least 12 characters.');
      return null;
    }
    if (password !== setupDraft.confirmPassword) {
      setPilotKeyError('Password and confirmation do not match.');
      return null;
    }
    const salt = randomToken();
    return {
      username,
      passwordSalt: salt,
      passwordHash: await hashStaffPin(password, salt),
      createdAt: nowIso()
    };
  };

  const resumePendingAfterExplicitAuthentication = async (access: PilotAccess, expectedState: AppState, expectedSequence: number) => {
    if (stateRef.current !== expectedState || saveSequenceRef.current !== expectedSequence
      || getAccountKeyFromAccess(access) !== getAccountKeyFromState(expectedState)) return;
    try {
      const result = await window.tableManagerDesktop?.resumePendingManagementState?.({ ...access });
      if (result?.pending === true && stateRef.current === expectedState && saveSequenceRef.current === expectedSequence) {
        durablePendingStatesRef.current.set(getAccountKeyFromAccess(access), expectedState);
        authResumeCanonicalRequiredAccountsRef.current.add(getAccountKeyFromAccess(access));
      }
    } catch { /* A recovery request never changes successful authentication. */ }
  };

  const persistRequestedSignIn = async (next: AppState, staySignedIn: boolean) => {
    const expectedState = stateRef.current;
    const expectedSequence = saveSequenceRef.current;
    const access = next.settings.pilotAccess ? { ...next.settings.pilotAccess } : undefined;
    const persisted = await persistSignIn(next, staySignedIn);
    if (persisted) {
      if (access) await resumePendingAfterExplicitAuthentication(access, expectedState, expectedSequence);
      return true;
    }
    await signOutOfFirebase().catch(() => undefined);
    setPilotKeyError('Orbit could not securely save this sign-in choice. Check local app storage access and try again.');
    return false;
  };

  const signInToAccount = async (event: React.FormEvent) => {
    event.preventDefault();
    const accountLogin = state.settings.accountLogin;
    if (!accountLogin) return;
    if (!isPilotAccessActive(state.settings.pilotAccess)) {
      setPilotKeyError('This pilot key has expired. Load a current key to continue.');
      return;
    }
    const passwordMatches = await verifyStaffSecret(loginDraft.password, accountLogin.passwordSalt, accountLogin.passwordHash);
    if (loginDraft.username.trim().toLowerCase() !== accountLogin.username.toLowerCase() || !passwordMatches) {
      setPilotKeyError('Email or password is incorrect.');
      return;
    }
    if (canUseRendererFirebaseAuth()) {
      try {
        await signInOrCreateFirebaseEmailAccount(loginDraft.username, loginDraft.password);
      } catch {
        setPilotKeyError('Firebase could not authenticate or migrate this account. Confirm Email/Password sign-in is enabled and try again.');
        return;
      }
    }
    const next = {
      ...state,
      settings: {
        ...state.settings,
        accountLogin: {
          ...accountLogin,
          passwordHash: accountLogin.passwordHash.startsWith('pbkdf2-sha256$')
            ? accountLogin.passwordHash
            : await hashStaffPin(loginDraft.password, accountLogin.passwordSalt),
          lastLoginAt: nowIso()
        }
      }
    };
    if (!await persistRequestedSignIn(next, loginDraft.staySignedIn)) return;
    setHasAuthenticated(true);
    setPilotKeyError('');
    persist(next, false, { feature: 'Account', action: 'Signed in', route: 'access' });
  };

  const exportRoomDataFromExpiredAccess = async (event: React.FormEvent) => {
    event.preventDefault();
    setExpiredDataExportMessage('');
    const accountLogin = state.settings.accountLogin;
    if (!accountLogin?.passwordSalt || !accountLogin.passwordHash) {
      setExpiredDataExportMessage('This installation does not have a local account that can authorize an export.');
      return;
    }

    let passwordMatches = false;
    try {
      passwordMatches = await verifyStaffSecret(
        loginDraft.password,
        accountLogin.passwordSalt,
        accountLogin.passwordHash
      );
    } catch {
      passwordMatches = false;
    }

    if (
      loginDraft.username.trim().toLowerCase() !== accountLogin.username.trim().toLowerCase() ||
      !passwordMatches
    ) {
      setLoginDraft((current) => ({ ...current, password: '' }));
      setExpiredDataExportMessage('Email or password is incorrect. Room data was not exported.');
      return;
    }

    const result = downloadRoomDataExport();
    setLoginDraft((current) => ({ ...current, password: '' }));
    setExpiredDataExportMessage(
      result.ok ? 'Room data exported.' : `Room data export failed: ${result.error}`
    );
  };

  const clearTable = (sessionId: string) => {
    const session = state.sessions.find((item) => item.id === sessionId);
    if (!session) return;
    const seatedCount = getActivePlayerSessionsForTable(state, session.id).length;
    if (!window.confirm(
      `Clear ${session.label}? This closes the live session and removes ${seatedCount} seated player${seatedCount === 1 ? '' : 's'} without entering cash-out amounts.`
    )) return;
    const result = clearTableInState(state, session.id, { createId: uid, nowIso });
    if (!result.ok) {
      window.alert(result.error);
      return;
    }
    persist(result.state, true, {
      feature: 'Tables',
      action: 'Cleared table',
      metadata: { gameId: session.gameId, tableId: session.id, players: seatedCount }
    });
  };

  const deleteTable = (tableId: string) => {
    const physicalTable = (state.physicalTables ?? []).find((table) => table.id === tableId);
    const session = state.sessions.find((item) =>
      item.id === tableId || item.physicalTableId === tableId
    );
    const label = physicalTable?.label ?? session?.label ?? 'this table';
    if (!window.confirm(
      `Delete ${label}? The table will be removed from the floor. Any live session will be closed, while financial and audit history remains available.`
    )) return;
    const result = deleteTableInState(state, { id: tableId }, { createId: uid, nowIso });
    if (!result.ok) {
      window.alert(result.error);
      return;
    }
    persist(result.state, true, {
      feature: 'Tables',
      action: 'Deleted table',
      metadata: { tableId, label }
    });
  };

  const mergeTable = (sourceSessionId: string, targetSessionId: string) => {
    const source = state.sessions.find((session) => session.id === sourceSessionId);
    const target = state.sessions.find((session) => session.id === targetSessionId);
    const result = mergeTableInState(state, sourceSessionId, targetSessionId, { createId: uid, nowIso });
    if (!result.ok) {
      window.alert(result.error);
      return;
    }
    persist(result.state, true, {
      feature: 'Tables',
      action: 'Merged tables',
      metadata: {
        fromTableId: sourceSessionId,
        toTableId: targetSessionId,
        players: result.movedPlayerCount ?? 0,
        fromLabel: source?.label ?? sourceSessionId,
        toLabel: target?.label ?? targetSessionId
      }
    });
  };

  const exportLegacyRoomDataFromExpiredAccess = () => {
    setExpiredDataExportMessage('');
    const result = downloadRoomDataExport();
    setExpiredDataExportMessage(
      result.ok ? 'Room data exported.' : `Room data export failed: ${result.error}`
    );
  };

  const resetPasswordRecovery = () => {
    setPasswordRecoveryStage('idle');
    setPasswordRecoveryNotice('');
    setPilotKeyError('');
    setLoginDraft((current) => ({ ...current, password: '' }));
  };

  const requestAccountPasswordReset = async () => {
    const accountLogin = state.settings.accountLogin;
    if (!accountLogin) return;
    if (!canUseRendererFirebaseAuth()) {
      setPilotKeyError('Password recovery requires Firebase connectivity. Contact Orbit support if this installation is offline.');
      return;
    }

    setPasswordRecoveryStage('sending');
    setPasswordRecoveryNotice('');
    setPilotKeyError('');
    setLoginDraft((current) => ({ ...current, username: accountLogin.username, password: '' }));
    try {
      await sendFirebasePasswordResetEmail(accountLogin.username);
      setPasswordRecoveryStage('sent');
      setPasswordRecoveryNotice('A password reset link was sent to the card house login email. Choose a new password there, then return here to finish recovery.');
    } catch {
      setPasswordRecoveryStage('idle');
      setPilotKeyError('Orbit could not send the password reset email. Confirm the internet connection and contact Orbit support if the problem continues.');
    }
  };

  const requestOwnerAssistedRecovery = async () => {
    const accountLogin = state.settings.accountLogin;
    const access = state.settings.pilotAccess;
    const desktop = window.tableManagerDesktop;
    if (!accountLogin || !access || !isPilotAccessActive(access)) {
      setPilotKeyError('Load a current pilot key before using owner-assisted recovery.');
      return;
    }
    if (!desktop?.getManagementRecoveryStatus) {
      setPilotKeyError('Owner-assisted recovery requires the Orbit desktop app and server connectivity.');
      return;
    }

    setPasswordRecoveryStage('owner-checking');
    setPasswordRecoveryNotice('');
    setPilotKeyError('');
    try {
      const result = await desktop.getManagementRecoveryStatus(access);
      if (!result.ok || !result.active) {
        setPasswordRecoveryStage('idle');
        setPilotKeyError(result.error || 'No active owner recovery override was found. Ask Orbit support to start one, then try again.');
        return;
      }
      const username = String(result.username || accountLogin.username).trim().toLowerCase();
      if (username !== accountLogin.username.trim().toLowerCase()) {
        setPasswordRecoveryStage('idle');
        setPilotKeyError('The recovery override does not match this card-house login. Contact Orbit support.');
        return;
      }
      setLoginDraft((current) => ({ ...current, username, password: '' }));
      setPasswordRecoveryStage('owner-ready');
      setPasswordRecoveryNotice(`Owner-assisted recovery is active${result.expiresAt ? ` until ${new Date(result.expiresAt).toLocaleString()}` : ''}. Choose one new password now; this override can be used only once.`);
    } catch {
      setPasswordRecoveryStage('idle');
      setPilotKeyError('Orbit could not check the recovery override. Confirm the internet connection and try again.');
    }
  };

  const completeOwnerAssistedRecovery = async (event: React.FormEvent) => {
    event.preventDefault();
    const accountLogin = state.settings.accountLogin;
    const access = state.settings.pilotAccess;
    const desktop = window.tableManagerDesktop;
    if (!accountLogin || !access || passwordRecoveryStage !== 'owner-ready') return;
    if (!isPilotAccessActive(access)) {
      setPilotKeyError('This pilot key has expired. Load a current key to continue.');
      return;
    }
    if (!desktop?.completeManagementRecovery) {
      setPilotKeyError('Owner-assisted recovery requires the Orbit desktop app and server connectivity.');
      return;
    }

    setPasswordRecoveryStage('owner-completing');
    setPilotKeyError('');
    try {
      const recoveryBaseState = stateRef.current;
      const result = await desktop.completeManagementRecovery({ access, password: loginDraft.password });
      if (stateRef.current !== recoveryBaseState) {
        throw new AccountRecoveryValidationError('The active account data changed during recovery. Reload the account and sign in with the new password.');
      }
      let next = resolveOwnerRecoveryState(stateRef.current, access, result);
      if (canUseRendererFirebaseAuth()) {
        void signInToFirebaseWithEmail(next.settings.accountLogin.username, loginDraft.password).catch(() => undefined);
      }
      if (!await persistRequestedSignIn(next, loginDraft.staySignedIn)) {
        setPasswordRecoveryStage('owner-ready');
        return;
      }
      if (stateRef.current !== recoveryBaseState) {
        throw new AccountRecoveryValidationError('The active account data changed during recovery. Reload the account and sign in with the new password.');
      }
      next = resolveOwnerRecoveryState(stateRef.current, access, result);
      // Recovery already committed on the server. Adopt its complete state without
      // issuing a second write from the pre-recovery renderer snapshot.
      saveBrowserManagementState(next);
      stateRef.current = next;
      setState(next);
      setSaveStatus({ state: 'saved', message: 'Account recovered; club data restored' });
      setHasAuthenticated(true);
      setPasswordRecoveryStage('idle');
      setPasswordRecoveryNotice('');
      setPilotKeyError('');
      void desktop.recordClientEvent('completed-owner-assisted-recovery', 'usage', {
        feature: 'Account',
        action: 'Completed owner-assisted recovery',
        accountKey: getAccountKeyFromState(next)
      }, 'access').catch(() => undefined);
    } catch (error) {
      setPasswordRecoveryStage('owner-ready');
      setPilotKeyError(error instanceof Error ? error.message : 'Owner-assisted recovery could not be completed.');
    }
  };

  const completeAccountPasswordRecovery = async (event: React.FormEvent) => {
    event.preventDefault();
    const accountLogin = state.settings.accountLogin;
    if (!accountLogin || passwordRecoveryStage !== 'sent') return;
    if (!isPilotAccessActive(state.settings.pilotAccess)) {
      setPilotKeyError('This pilot key has expired. Load a current key to continue.');
      return;
    }

    setPasswordRecoveryStage('verifying');
    setPilotKeyError('');
    try {
      const recoveredLogin = await recoverAccountLogin({
        accountLogin,
        username: loginDraft.username,
        password: loginDraft.password,
        authenticate: signInToFirebaseWithEmail,
        createSalt: randomToken,
        hashPassword: hashStaffPin,
        now: nowIso
      });
      const next = {
        ...state,
        settings: {
          ...state.settings,
          accountLogin: recoveredLogin
        }
      };
      if (!await persistRequestedSignIn(next, loginDraft.staySignedIn)) {
        setPasswordRecoveryStage('sent');
        return;
      }
      setHasAuthenticated(true);
      setPasswordRecoveryStage('idle');
      setPasswordRecoveryNotice('');
      setPilotKeyError('');
      persist(next, false, { feature: 'Account', action: 'Recovered login', route: 'access' });
    } catch (error) {
      setPasswordRecoveryStage('sent');
      setPilotKeyError(
        error instanceof AccountRecoveryValidationError
          ? error.message
          : 'Firebase could not verify the new password. Complete the reset email first, then try again.'
      );
    }
  };

  const createLoginForExistingAccount = async (event: React.FormEvent) => {
    event.preventDefault();
    const accountLogin = await createAccountLogin();
    if (!accountLogin) return;
    if (canUseRendererFirebaseAuth()) {
      try { await signInOrCreateFirebaseEmailAccount(accountLogin.username, setupDraft.password); }
      catch { setPilotKeyError('Unable to authenticate or create the Firebase email/password account.'); return; }
    }
    const next = {
      ...state,
      settings: {
        ...state.settings,
        accountLogin
      }
    };
    if (!await persistRequestedSignIn(next, setupDraft.staySignedIn)) return;
    setHasAuthenticated(true);
    setPilotKeyError('');
    persist(next, true, { feature: 'Account', action: 'Created login', route: 'access' });
  };

  const updateCollectionProfile = (gameId: string, patch: Partial<CollectionProfile>) => {
    const current = getCollectionProfile(state, gameId);
    const nextProfile = { ...current, ...patch, gameId };
    const collectionProfiles = [
      ...state.settings.collectionProfiles.filter((profile) => profile.gameId !== gameId),
      nextProfile
    ];
    const collectionMode = nextProfile.collectionMode;
    const timeFeeBased = collectionMode === 'Time';
    persist({
      ...state,
      settings: { ...state.settings, collectionProfiles },
      sessions: state.sessions.map((session) =>
        session.gameId === gameId && session.status !== 'Closed' && session.status !== 'Failed to Start'
          ? { ...session, collectionMode, timeFeeBased }
          : session
      ),
      playerSessions: state.playerSessions.map((playerSession) =>
        playerSession.gameId === gameId && !playerSession.leftAt
          ? { ...playerSession, timeFeeEnabled: timeFeeBased, lastTimeTickAt: playerSession.lastTimeTickAt ?? nowIso() }
          : playerSession
      )
    }, true, { feature: 'Settings', action: 'Updated collection profile', metadata: { gameId, collectionMode } });
  };

  const loadExistingAccountState = async (
    access: PilotAccess,
    options: { preserveCurrentAccount?: boolean } = {}
  ) => {
    const expectedState = stateRef.current;
    const expectedSequence = saveSequenceRef.current;
    const authenticatedAccess = { ...access };
    if (
      options.preserveCurrentAccount &&
      getAccountKeyFromAccess(access) === getAccountKeyFromState(stateRef.current)
    ) {
      await waitForPendingManagementSaves();
      const current = stateRef.current;
      if (getAccountKeyFromAccess(access) === getAccountKeyFromState(current)) {
        const canResume = current === expectedState && saveSequenceRef.current === expectedSequence;
        const next = {
          ...current,
          settings: {
            ...current.settings,
            pilotAccess: access
          }
        };
        staffSelectionAttemptRef.current += 1;
        setTrustedStaffSession(null);
        setUndoAction(null);
        stateRef.current = next;
        setState(next);
        saveBrowserManagementState(next);
        const authenticated = await restorePersistedSignIn(next);
        setHasAuthenticated(authenticated);
        setPendingPilotAccess(null);
        setPilotKeyError('');
        window.location.hash = '/floor';
        if (canResume && authenticated) await resumePendingAfterExplicitAuthentication(authenticatedAccess, next, expectedSequence);
        return true;
      }
    }
    let next: AppState | null;
    try { next = await loadExistingManagementStateForAccount(access); }
    catch (error) {
      setPilotKeyError(error instanceof Error ? error.message : 'The existing account could not be recovered. Keep pending work and reconnect.');
      return true; // Handled recovery failure must not enter new-venue setup.
    }
    if (!next) return false;
    const canResume = stateRef.current === expectedState && saveSequenceRef.current === expectedSequence;
    staffSelectionAttemptRef.current += 1;
    setTrustedStaffSession(null);
    setUndoAction(null);
    const authenticated = await restorePersistedSignIn(next);
    const contextUnchanged = canResume && stateRef.current === expectedState && saveSequenceRef.current === expectedSequence;
    setHasAuthenticated(authenticated);
    // Loading an authoritative/pending account is hydration, never a new save
    // with a fresh usage event that could replace an ambiguous pending intent.
    stateRef.current = next;
    setState(next);
    saveBrowserManagementState(next);
    const admission = getManagementDurablePendingAdmission(getAccountKeyFromState(next));
    if (admission.pending) durablePendingStatesRef.current.set(getAccountKeyFromState(next), next);
    setSaveStatus(admission.pending
      ? { state: 'error', message: admission.error || 'Pending locally; server confirmation required' }
      : { state: 'idle', message: 'Existing account loaded' });
    setPendingPilotAccess(null);
    setPilotKeyError('');
    window.location.hash = '/floor';
    if (contextUnchanged && authenticated) await resumePendingAfterExplicitAuthentication(authenticatedAccess, next, expectedSequence);
    return true;
  };

  const loadPilotKeyFile = async (file?: File) => {
    setPilotKeyError('');
    setPendingPilotAccess(null);
    if (!file) return;
    let parsed: unknown;
    try {
      await validateLocalImport(file, 'pilot-key-json');
      const text = await file.text();
      parsed = JSON.parse(text);
    } catch {
      setPilotKeyError('Key file must be valid JSON.');
      return;
    }

    const result = await resolvePilotKeyImport(parsed, file.name, {
      getPilotAccessValidator: getManagementPilotAccessValidator
    });
    if (result.error || !result.access) {
      setPilotKeyError(result.error ?? 'Unable to validate this key file.');
      return;
    }
    if (await loadExistingAccountState(result.access, {
      preserveCurrentAccount: result.renewedFromServer
    })) return;
    if (result.renewedFromServer) {
      setPilotKeyError(
        'Orbit confirmed this renewal but could not load the existing card-house account. '
        + 'Check the internet connection and try again. No account data was changed.'
      );
      return;
    }
    setPendingPilotAccess(result.access);
  };

  const activatePilotAccess = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!pendingPilotAccess) {
      setPilotKeyError('Load a valid key file first.');
      return;
    }
    if (!clubDraft.clubName.trim() || !clubDraft.accountName.trim() || !clubDraft.contactName.trim() || !clubDraft.email.trim()) {
      setPilotKeyError('Club name, account name, contact name, and email are required.');
      return;
    }
    const accountLogin = await createAccountLogin();
    if (!accountLogin) return;
    if (canUseRendererFirebaseAuth()) {
      try { await signInOrCreateFirebaseEmailAccount(accountLogin.username, setupDraft.password); }
      catch { setPilotKeyError('Unable to authenticate or create the Firebase email/password account.'); return; }
    }
    const games = parseInitialGames(setupDraft.initialGames);
    if (!games.length) {
      setPilotKeyError('Add at least one game offered by this card house.');
      return;
    }
    const next = normalizeState({
      ...seedState,
      games,
      settings: {
        ...seedState.settings,
        pilotAccess: pendingPilotAccess,
        clubAccount: {
          ...clubDraft,
          clubName: clubDraft.clubName.trim(),
          accountName: clubDraft.accountName.trim(),
          contactName: clubDraft.contactName.trim(),
          email: clubDraft.email.trim().toLowerCase(),
          phone: clubDraft.phone.trim(),
          address: clubDraft.address.trim(),
          minimumPlayerAge: clubDraft.minimumPlayerAge === 18 ? 18 : 21
        },
        accountLogin,
        defaultCollectionMode: setupDraft.defaultCollectionMode,
        defaultHourlyFee: setupDraft.defaultHourlyFee,
        defaultEstimatedDropPerSeatHour: setupDraft.defaultEstimatedDropPerSeatHour,
        collectionProfiles: games.map((game) => ({
          gameId: game.id,
          collectionMode: setupDraft.defaultCollectionMode,
          hourlyFee: setupDraft.defaultHourlyFee,
          estimatedDropPerSeatHour: setupDraft.defaultEstimatedDropPerSeatHour
        }))
      }
    });
    if (!await persistRequestedSignIn(next, setupDraft.staySignedIn)) return;
    setHasAuthenticated(true);
    persist(next, true, { feature: 'Account', action: 'Activated pilot key', route: 'access' });
    window.location.hash = '/floor';
  };

  const applyReplacementPilotKey = async (file?: File) => {
    setPilotKeyError('');
    if (!file) return;
    try {
      await validateLocalImport(file, 'pilot-key-json');
      const text = await file.text();
      const parsed = JSON.parse(text);
      const result = await resolvePilotKeyImport(parsed, file.name, {
        getPilotAccessValidator: getManagementPilotAccessValidator
      });
      if (result.error || !result.access) {
        setPilotKeyError(result.error ?? 'Unable to validate this key file.');
        return;
      }
      const loadedExistingAccount = await loadExistingAccountState(result.access, {
        preserveCurrentAccount: result.renewedFromServer
      });
      if (!loadedExistingAccount) {
        setPilotKeyError(
          result.renewedFromServer
            ? 'Orbit confirmed this renewal but could not load the existing card-house account. Check the internet connection and try again. No account data was changed.'
            : 'No separate card house account exists for that key on this installation. Current logs were left under this account.'
        );
      }
    } catch {
      setPilotKeyError('Key file must be valid JSON.');
    }
  };

  const saveClubAccount = (event: React.FormEvent) => {
    event.preventDefault();
    if (!clubDraft.clubName.trim() || !clubDraft.accountName.trim() || !clubDraft.contactName.trim() || !clubDraft.email.trim()) {
      setPilotKeyError('Club name, account name, contact name, and email are required.');
      return;
    }
    const coordinate = decodeVenueCoordinate(clubDraft.coordinate);
    if (clubDraft.coordinate !== undefined && !coordinate) {
      setPilotKeyError('Enter both venue coordinates: latitude from -90 to 90 and longitude from -180 to 180, or clear the map pin.');
      return;
    }
    setPilotKeyError('');
    updateSettings({
      clubAccount: {
        ...clubDraft,
        clubName: clubDraft.clubName.trim(),
        accountName: clubDraft.accountName.trim(),
        contactName: clubDraft.contactName.trim(),
        email: clubDraft.email.trim().toLowerCase(),
        phone: clubDraft.phone.trim(),
        address: clubDraft.address.trim(),
        coordinate,
        minimumPlayerAge: clubDraft.minimumPlayerAge === 18 ? 18 : 21
      }
    });
  };

  const addStaffAccount = async (event: React.FormEvent) => {
    event.preventDefault();
    const name = staffDraft.name.trim();
    const pin = staffDraft.pin.trim();
    const role = staffDraft.role;
    if (!name || !isValidStaffPin(pin)) {
      setStaffAccountNotice({ kind: 'error', text: 'Staff name and a PIN with 4 to 12 digits are required.' });
      return;
    }
    const accountKey = getAccountKeyFromState(stateRef.current);
    const salt = randomToken();
    const pinHash = await hashStaffPin(pin, salt);
    if (accountKey !== getAccountKeyFromState(stateRef.current)) {
      setStaffAccountNotice({ kind: 'error', text: 'The active account changed. Add the staff account again.' });
      return;
    }
    const hasActiveAdministrator = hasActiveStaffAdministrator(stateRef.current.settings.staffAccounts);
    if (!hasActiveAdministrator && !isStaffAdministratorRole(role)) {
      setStaffAccountNotice({
        kind: 'error',
        text: 'Add an Owner or Manager before adding Floor staff accounts.'
      });
      return;
    }
    if (
      hasActiveAdministrator &&
      !await authorizeStaffAction('staff-admin', (message) => {
        setStaffAccountNotice({ kind: 'error', text: message });
      })
    ) return;
    const current = stateRef.current;
    if (accountKey !== getAccountKeyFromState(current)) {
      setStaffAccountNotice({ kind: 'error', text: 'The active account changed. Add the staff account again.' });
      return;
    }
    const account: StaffAccount = {
      id: uid(),
      name,
      role,
      pinSalt: salt,
      pinHash,
      active: true,
      createdAt: nowIso(),
      lastSelectedAt: nowIso()
    };
    const saved = await commitStaffTransition((sourceState) => {
      if (getAccountKeyFromState(sourceState) !== accountKey) return sourceState;
      if (sourceState.settings.staffAccounts.some((staff) => staff.id === account.id)) return sourceState;
      if (
        !hasActiveStaffAdministrator(sourceState.settings.staffAccounts) &&
        !isStaffAdministratorRole(account.role)
      ) return sourceState;
      return {
        ...sourceState,
        settings: {
          ...sourceState.settings,
          staffAccounts: [...sourceState.settings.staffAccounts, account],
          activeStaffId: sourceState.settings.activeStaffId
        }
      };
    }, {
      feature: 'Staff accounts',
      action: 'Added staff account',
      metadata: { role: account.role }
    });
    const accountWasAdded = stateRef.current.settings.staffAccounts.some((staff) => staff.id === account.id);
    if (!saved || !accountWasAdded) {
      setStaffAccountNotice({
        kind: 'error',
        text: 'The staff account was not added. Refresh the active operator and try again.'
      });
      return;
    }
    setStaffDraft({ name: '', role: 'Floor', pin: '' });
    setStaffAccountNotice({ kind: 'success', text: 'Staff account added.' });
  };

  const selectActiveStaff = async (staffId: string) => {
    const selectionAttempt = staffSelectionAttemptRef.current + 1;
    staffSelectionAttemptRef.current = selectionAttempt;
    if (!staffId) {
      setStaffAccountNotice(null);
      setTrustedStaffSession(null);
      await commitStaffTransition(clearActiveStaffSelection, {
        feature: 'Staff accounts',
        action: 'Cleared active staff'
      });
      return;
    }

    const selectionState = stateRef.current;
    const accountKey = getAccountKeyFromState(selectionState);
    const result = await activateStaffSelection({
      access: selectionState.settings.pilotAccess,
      accountKey,
      pendingSave: waitForPendingManagementSaves(),
      requestPin: () => requestStaffPin(staffId),
      staffId,
      verifyStaffPin: window.tableManagerDesktop?.verifyStaffPin
    });
    if (
      selectionAttempt !== staffSelectionAttemptRef.current ||
      accountKey !== getAccountKeyFromState(stateRef.current)
    ) {
      return;
    }
    if (!result.ok) {
      if ('canceled' in result) return;
      clearTrustedStaffSelection();
      setStaffAccountNotice({ kind: 'error', text: result.error });
      return;
    }
    const current = stateRef.current;
    const selectedStaff = current.settings.staffAccounts.find((staff) => staff.id === staffId && staff.active);
    if (!selectedStaff) {
      clearTrustedStaffSelection();
      setStaffAccountNotice({ kind: 'error', text: 'This staff account is no longer active.' });
      return;
    }
    const selectedAt = nowIso();
    // Keep the verified projection active while the authoritative selection is
    // persisted; otherwise the selection-repair effect correctly clears an
    // untrusted activeStaffId before the save can finish.
    setTrustedStaffSession(result.session);
    const saved = await commitStaffTransition((sourceState) => {
      if (
        selectionAttempt !== staffSelectionAttemptRef.current ||
        accountKey !== getAccountKeyFromState(sourceState)
      ) return sourceState;
      const currentStaff = sourceState.settings.staffAccounts.find(
        (staff) => staff.id === staffId && staff.active
      );
      if (!currentStaff) return sourceState;
      if (sourceState.settings.activeStaffId === staffId) return sourceState;
      return {
        ...sourceState,
        settings: {
          ...sourceState.settings,
          activeStaffId: staffId,
          staffAccounts: sourceState.settings.staffAccounts.map((staff) =>
            staff.id === staffId ? { ...staff, lastSelectedAt: selectedAt } : staff
          )
        }
      };
    }, { feature: 'Staff accounts', action: 'Selected active staff' });
    const committedStaff = stateRef.current.settings.staffAccounts.find(
      (staff) => staff.id === staffId && staff.active
    );
    if (
      !saved ||
      !committedStaff ||
      stateRef.current.settings.activeStaffId !== staffId ||
      selectionAttempt !== staffSelectionAttemptRef.current
    ) {
      clearTrustedStaffSelection();
      setStaffAccountNotice({
        kind: 'error',
        text: committedStaff
          ? 'The active operator was not saved. Select the staff account again.'
          : 'This staff account is no longer active.'
      });
      return;
    }
    setStaffAccountNotice({ kind: 'success', text: `${committedStaff.name} is now the active operator.` });
  };

  const deactivateStaffAccount = async (staffId: string) => {
    if (!await authorizeStaffAction('staff-admin', (message) => {
      setStaffAccountNotice({ kind: 'error', text: message });
    })) return;
    const current = stateRef.current;
    const deactivatedStaff = current.settings.staffAccounts.find((staff) => staff.id === staffId);
    if (staffSessionRef.current?.staffId === staffId) {
      staffSelectionAttemptRef.current += 1;
      setTrustedStaffSession(null);
    }
    const saved = await commitStaffTransition((sourceState) => {
      const currentStaff = sourceState.settings.staffAccounts.find((staff) => staff.id === staffId);
      if (!currentStaff || !currentStaff.active) return sourceState;
      return {
        ...sourceState,
        settings: {
          ...sourceState.settings,
          activeStaffId: sourceState.settings.activeStaffId === staffId
            ? undefined
            : sourceState.settings.activeStaffId,
          staffAccounts: sourceState.settings.staffAccounts.map((staff) =>
            staff.id === staffId ? { ...staff, active: false } : staff
          )
        }
      };
    }, { feature: 'Staff accounts', action: 'Deactivated staff account' });
    if (!saved || stateRef.current.settings.staffAccounts.find((staff) => staff.id === staffId)?.active) {
      setStaffAccountNotice({ kind: 'error', text: 'The staff account was not deactivated. Try again.' });
      return;
    }
    setStaffAccountNotice({
      kind: 'success',
      text: `${deactivatedStaff?.name || 'Staff account'} deactivated.`
    });
  };

  const togglePanel = (panelId: string) => {
    setOpenPanels((panels) => ({ ...panels, [panelId]: !panels[panelId] }));
  };

  const applyDefaultCollectionToActiveTables = () => {
    const collectionMode = state.settings.defaultCollectionMode;
    const timeFeeBased = collectionMode === 'Time';
    persist({
      ...state,
      sessions: state.sessions.map((session) =>
        session.status !== 'Closed' && session.status !== 'Failed to Start'
          ? { ...session, collectionMode, timeFeeBased }
          : session
      ),
      playerSessions: state.playerSessions.map((playerSession) =>
        !playerSession.leftAt
          ? { ...playerSession, timeFeeEnabled: timeFeeBased, lastTimeTickAt: playerSession.lastTimeTickAt ?? nowIso() }
          : playerSession
      )
    });
  };

  const navigatePrimary = (destination: PrimaryDestination) => {
    const routes: Record<PrimaryDestination, AppRoute> = {
      floor: 'floor', players: 'profiles', games: 'builder', tournaments: 'tournaments', reports: 'summary', settings: 'customization'
    };
    window.location.hash = `/${routes[destination]}`;
  };
  const activeStaffAccount = staffSession?.accountKey === activeAccountKey
    ? state.settings.staffAccounts.find((staff) =>
        staff.id === staffSession.staffId && staff.active
      )
    : undefined;
  const activeStaffSelectionId = staffPinRequest?.staffId ?? activeStaffAccount?.id ?? '';
  const shellCommands: ShellCommand[] = [
    ...state.profiles.slice(0, 30).map((profile) => ({ id: `player-${profile.id}`, label: `Player: ${profile.name}`, group: 'Players', keywords: `${profile.phone} ${profile.preferredStakes}`, action: () => { setProfileSearch(profile.name); openRoute('profiles'); } })),
    ...state.sessions.filter((session) => session.status !== 'Closed' && session.status !== 'Failed to Start').map((session) => ({ id: `table-${session.id}`, label: `Open ${session.label}`, group: 'Tables', action: () => openTableView(session.id) })),
    { id: 'add-interest', label: 'Add player interest', group: 'Actions', action: () => {
      if (!openPanels.quickAdd) {
        quickAddFallbackFocusRef.current = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"][data-state="open"]'))
          .filter((dialog) => !dialog.classList.contains('command-dialog')).at(-1) ?? null;
      }
      closeRoute();
      setOpenPanels((panels) => ({ ...panels, quickAdd: true }));
    } },
    { id: 'open-reports', label: 'Open night report', group: 'Actions', action: () => openRoute('summary') }
  ];
  const openStaffNotification = (notification: StaffRequestNotice) => {
    markStaffNotificationRead(notification);
    setNotificationCenterOpen(false);
    if (notification.kind === 'membership') {
      setPlayerSection('requests');
      navigatePrimary('players');
    } else if (notification.kind === 'walk-in') {
      setProfileSearch(notification.playerName ?? '');
      navigatePrimary('players');
      setStaffRequestNotice(notification);
    } else {
      navigatePrimary('floor');
    }
  };

  const generateSelfCheckInKit = async () => {
    const { runSelfCheckInKitWorkflow } = await import('./features/settings/selfCheckInKitWorkflow');
    await runSelfCheckInKitWorkflow({
      access: state.settings.pilotAccess,
      bridge: window.tableManagerDesktop,
      authorize: async () => Boolean(await authorizeStaffAction('staff-admin', (message) => setSelfCheckInKitMessage(message))),
      getStaffToken: () => staffSessionRef.current?.token,
      hasExistingCode: Boolean(state.selfCheckIn?.capabilityGeneration),
      confirmReplacement: () => window.confirm(
        'Generating a new QR code will immediately deactivate every previously printed self-check-in code for this club. Continue?'
      ),
      setMessage: setSelfCheckInKitMessage,
      applyConfiguration: (selfCheckIn) => setState((current) => ({ ...current, selfCheckIn }))
    });
  };
  const markSelfCheckInRequestHandled = (notification: StaffRequestNotice) => {
    if (!notification.staffRequestId) return;
    const handledAt = nowIso();
    persist({
      ...state,
      staffRequests: state.staffRequests.map((request) =>
        request.id === notification.staffRequestId
          ? {
              ...request,
              status: 'handled',
              handledAt,
              handledByStaffId: state.settings.activeStaffId
            }
          : request
      )
    }, false, { feature: 'Self check-in', action: 'Handled walk-in assistance request', route: 'profiles' });
    markStaffNotificationRead(notification);
    setStaffRequestNotice(null);
  };
  const unreadStaffNotificationCount = staffNotifications.filter((notification) => !notification.read).length;
  const undoLastAction = () => {
    if (!undoAction) return;
    const restored = restoreManagementUndoEntry(stateRef.current, undoAction.entry);
    setUndoAction(null);
    if (!restored) {
      setSaveStatus({
        state: 'error',
        message: 'Undo was cleared because newer synced data changed the workspace.'
      });
      return;
    }
    void persist(restored, false, {
      feature: 'Undo',
      action: `Undid ${undoAction.label}`,
      metadata: { originalAction: undoAction.label }
    });
  };
  const syncStatus = {
    saveState: saveStatus.state,
    syncLabel: commandSync.enabled && saveStatus.state !== 'error' ? commandSync.label || 'Recovering room updates' : undefined,
    syncWarning: commandSync.enabled && commandSync.warning,
    onReviewSync: commandSync.enabled || commandSync.retainedCount ? () => setPendingWorkOpen(true) : undefined
  };
  const pendingWorkDialog = pendingWorkOpen && <React.Suspense fallback={<p role="status">Opening protected pending work…</p>}><ManagementPendingWork
    key={`${getAccountKeyFromState(state)}\u0000${state.settings.pilotAccess?.licenseId}\u0000${state.settings.accountLogin?.username.trim().toLowerCase()}`}
    getSession={commandSync.getSession} state={state} status={commandSync.status} onClose={() => setPendingWorkOpen(false)} /></React.Suspense>;
  const withShell = (active: PrimaryDestination, content: React.ReactNode) => (
    <AppShell
      active={active}
      clubName={state.settings.clubAccount?.clubName || 'Orbit Club'}
      operator={activeStaffAccount?.name}
      {...syncStatus}
      canUndo={Boolean(undoAction)}
      undoLabel={undoAction?.label}
      onUndo={undoLastAction}
      onNavigate={navigatePrimary}
      onSignOut={async () => {
        await persistSignIn(state, false);
        // Local sign-out must complete even if the optional Firebase session cannot be cleared.
        await signOutOfFirebase().catch(() => undefined);
        clearTrustedStaffSelection();
        setHasAuthenticated(false);
      }}
      commands={shellCommands}
    >
      {pendingWorkDialog}
      {staffRequestNotice ? (
        <section className="staff-request-notice" role="status" aria-live="polite">
          <div className="staff-request-notice-copy">
            <span className="staff-request-notice-icon"><Bell size={18} /></span>
            <div>
              <strong>{staffRequestNotice.title}</strong>
              <span>{staffRequestNotice.body}</span>
            </div>
          </div>
          <div className="staff-request-notice-actions">
            <button
              className="primary-button"
              onClick={() => openStaffNotification(staffRequestNotice)}
            >
              Review
            </button>
            {staffRequestNotice.kind === 'walk-in' ? (
              <button
                className="secondary-button"
                onClick={() => markSelfCheckInRequestHandled(staffRequestNotice)}
              >
                Mark handled
              </button>
            ) : null}
            <button className="icon-button" onClick={() => setStaffRequestNotice(null)} aria-label="Dismiss notification">
              <X size={17} />
            </button>
          </div>
        </section>
      ) : null}
      <div className="staff-notification-center">
        <button
          className="staff-notification-trigger"
          type="button"
          aria-label={`Notifications${unreadStaffNotificationCount ? `, ${unreadStaffNotificationCount} unread` : ''}`}
          onClick={() => setNotificationCenterOpen((open) => !open)}
        >
          <Bell size={19} />
          {unreadStaffNotificationCount ? <span>{unreadStaffNotificationCount > 99 ? '99+' : unreadStaffNotificationCount}</span> : null}
        </button>
        {notificationCenterOpen ? (
          <section className="staff-notification-panel" aria-label="Notifications">
            <header>
              <div><strong>Notifications</strong><span>{unreadStaffNotificationCount} unread</span></div>
              <div>
                {unreadStaffNotificationCount ? (
                  <button
                    type="button"
                    onClick={() => {
                      const next = staffNotifications.map((notification) => ({ ...notification, read: true }));
                      replaceStaffNotifications(next);
                    }}
                  >
                    Mark all read
                  </button>
                ) : null}
                <button type="button" onClick={() => setNotificationCenterOpen(false)} aria-label="Close notifications"><X size={16} /></button>
              </div>
            </header>
            <div className="staff-notification-list">
              {staffNotifications.map((notification) => (
                <button
                  className={notification.read ? '' : 'unread'}
                  type="button"
                  key={notification.id}
                  onClick={() => openStaffNotification(notification)}
                >
                  <span className="staff-notification-item-icon">{notification.kind === 'membership' ? <BadgeCheck size={17} /> : <Users size={17} />}</span>
                  <span><strong>{notification.title}</strong><small>{notification.body}</small><time>{formatClock(notification.createdAt)}</time></span>
                  <ChevronRight size={16} />
                </button>
              ))}
              {!staffNotifications.length ? <div className="staff-notification-empty">No notifications yet.</div> : null}
            </div>
          </section>
        ) : null}
      </div>
      {staffPinRequest ? (
        <StaffPinDialog
          key={staffPinRequest.id}
          staffName={staffPinRequest.staffName}
          onCancel={() => resolveStaffPinRequest(null)}
          onSubmit={(pin) => resolveStaffPinRequest(pin)}
        />
      ) : null}
      {saveStatus.state === 'error' && (route === 'floor' || route === 'table' || route === 'profiles') ? <div className="seat-picker-error" role="alert">{saveStatus.message}</div> : null}
      {withRouteLoadingBoundary(content)}
    </AppShell>
  );

  if (isPilotAccessActive(state.settings.pilotAccess) && !state.settings.accountLogin) {
    return (
      <main className="access-shell">
        <section className="access-card">
          {commandSync.retainedCount > 0 && <p role="status">{commandSync.retainedCount} pending updates remain protected on this device. Sign in to their original venue and account to recover them.</p>}
          <div className="access-brand">
            <div className="access-icon">
              <LockKeyhole size={28} />
            </div>
            <div>
              <div className="eyebrow">Create login</div>
              {state.settings.clubAccount?.clubName ? (
                <h1>{state.settings.clubAccount.clubName}</h1>
              ) : (
                <img className="brand-logo access-brand-logo" src="./orbit-logo.svg" alt={branding.product.name} />
              )}
              <p>Create the login used for this card house on this installation.</p>
            </div>
          </div>
          <form className="access-step account-form" onSubmit={createLoginForExistingAccount}>
            <label className="access-field">Login email
              <input required value={setupDraft.username} onChange={(event) => setSetupDraft({ ...setupDraft, username: event.target.value })} onBlur={validateAccessField} placeholder="name@example.com" type="email" aria-describedby="access-field-error" />
            </label>
            <label className="access-field">Password or passphrase
              <input required value={setupDraft.password} onChange={(event) => setSetupDraft({ ...setupDraft, password: event.target.value })} onBlur={validateAccessField} placeholder="12 or more characters" type="password" minLength={12} aria-describedby="access-field-error" />
            </label>
            <label className="access-field">Confirm password
              <input required value={setupDraft.confirmPassword} onChange={(event) => setSetupDraft({ ...setupDraft, confirmPassword: event.target.value })} onBlur={(event) => validateAccessField(event, setupDraft.password)} placeholder="Repeat password" type="password" minLength={12} aria-describedby="access-field-error" />
            </label>
            <label className="switch-control">
              <input type="checkbox" checked={setupDraft.staySignedIn} onChange={(event) => setSetupDraft({ ...setupDraft, staySignedIn: event.target.checked })} />
              <span>Stay signed in until key expiration</span>
            </label>
            <button className="primary-button" type="submit">Create Login</button>
            {pilotKeyError || accessFieldError ? <p id="access-field-error" className="access-error" role="alert">{pilotKeyError || accessFieldError}</p> : null}
          </form>
        </section>
      </main>
    );
  }

  if (isPilotAccessActive(state.settings.pilotAccess) && !hasAuthenticated) {
    const ownerRecovery = passwordRecoveryStage === 'owner-ready' || passwordRecoveryStage === 'owner-completing';
    const choosingNewPassword = passwordRecoveryStage === 'sent' || passwordRecoveryStage === 'verifying' || ownerRecovery;
    const recoveryBusy = passwordRecoveryStage === 'sending' || passwordRecoveryStage === 'verifying' || passwordRecoveryStage === 'owner-checking' || passwordRecoveryStage === 'owner-completing';
    return (
      <main className="access-shell">
        <section className="access-card">
          {commandSync.retainedCount > 0 && <p role="status">{commandSync.retainedCount} pending updates remain protected on this device. Sign in to their original venue and account to recover them.</p>}
          <div className="access-brand">
            <div className="access-icon">
              <LockKeyhole size={28} />
            </div>
            <div>
              <div className="eyebrow">Sign in</div>
              {state.settings.clubAccount?.clubName ? (
                <h1>{state.settings.clubAccount.clubName}</h1>
              ) : (
                <img className="brand-logo access-brand-logo" src="./orbit-logo.svg" alt={branding.product.name} />
              )}
              <p>Use the login created for this card house. Access remains limited by the pilot key expiration.</p>
            </div>
          </div>
          <form className="access-step account-form" onSubmit={passwordRecoveryStage === 'idle' ? signInToAccount : ownerRecovery ? completeOwnerAssistedRecovery : completeAccountPasswordRecovery}>
            <label className="access-field">Email
              <input required value={loginDraft.username} onChange={(event) => setLoginDraft({ ...loginDraft, username: event.target.value })} onBlur={validateAccessField} placeholder="name@example.com" type="email" autoComplete="email" readOnly={passwordRecoveryStage !== 'idle'} aria-describedby="access-field-error" />
            </label>
            <label className="access-field">{choosingNewPassword ? 'New password or passphrase' : 'Password'}
              <input required value={loginDraft.password} onChange={(event) => setLoginDraft({ ...loginDraft, password: event.target.value })} onBlur={validateAccessField} placeholder={choosingNewPassword ? '12 or more characters' : 'Password'} type="password" minLength={choosingNewPassword ? 12 : undefined} maxLength={choosingNewPassword ? 128 : undefined} autoComplete={choosingNewPassword ? 'new-password' : 'current-password'} aria-describedby="access-field-error" />
            </label>
            <label className="switch-control">
              <input type="checkbox" checked={loginDraft.staySignedIn} onChange={(event) => setLoginDraft({ ...loginDraft, staySignedIn: event.target.checked })} />
              <span>Stay signed in until key expiration</span>
            </label>
            {passwordRecoveryNotice ? <p className="success-copy" role="status">{passwordRecoveryNotice}</p> : null}
            <button className="primary-button" type="submit" disabled={recoveryBusy}>
              {ownerRecovery
                ? passwordRecoveryStage === 'owner-completing' ? 'Saving...' : 'Set New Password'
                : passwordRecoveryStage === 'sent' || passwordRecoveryStage === 'verifying'
                ? passwordRecoveryStage === 'verifying' ? 'Verifying...' : 'Finish Password Reset'
                : 'Sign In'}
            </button>
            {passwordRecoveryStage === 'idle' ? (
              <>
                <button className="ghost-button" type="button" onClick={requestAccountPasswordReset}>Forgot password?</button>
                <button className="ghost-button" type="button" onClick={requestOwnerAssistedRecovery}>Use owner-assisted recovery</button>
              </>
            ) : (
              <button className="ghost-button" type="button" onClick={resetPasswordRecovery} disabled={recoveryBusy}>Back to sign in</button>
            )}
            <button className="ghost-button" type="button" onClick={() => { resetPasswordRecovery(); setState(seedState); }}>Use a different key</button>
            {pilotKeyError || accessFieldError ? <p id="access-field-error" className="access-error" role="alert">{pilotKeyError || accessFieldError}</p> : null}
          </form>
        </section>
      </main>
    );
  }

  if (!isPilotAccessActive(state.settings.pilotAccess)) {
    return (
      <main className="access-shell">
        <section className="access-card">
          {commandSync.retainedCount > 0 && <p role="status">{commandSync.retainedCount} pending updates remain protected on this device. Sign in to their original venue and account to recover them.</p>}
          <div className="access-brand">
            <div className="access-icon">
              <LockKeyhole size={28} />
            </div>
            <div>
              <div className="eyebrow">Pilot access</div>
              <img className="brand-logo access-brand-logo" src="./orbit-logo.svg" alt={branding.product.name} />
              <p>Load your pilot key file, then register the club account that will use this installation.</p>
            </div>
          </div>

          <div className="access-grid">
            <section className="access-step">
              <div className="access-step-title">
                <KeyRound size={20} />
                <h2>Key File</h2>
              </div>
              <label className="key-file-drop">
                <input
                  type="file"
                  accept="application/json,.json,.key"
                  onChange={(event) => loadPilotKeyFile(event.target.files?.[0])}
                />
                <span>{pendingPilotAccess?.keyFileName ?? 'Choose key file'}</span>
                <small>Expected JSON fields: authorizationCode and expiresAt.</small>
              </label>
              {pendingPilotAccess ? (
                <div className="access-valid">
                  <strong>Valid through {pendingPilotAccess.expiresAt}</strong>
                  <span>{pendingPilotAccess.authorizationCode}</span>
                </div>
              ) : null}
              {pilotKeyError ? <p className="access-error">{pilotKeyError}</p> : null}
            </section>

            {pendingPilotAccess ? (
            <form className="access-step account-form" onSubmit={activatePilotAccess}>
              <div className="access-step-title">
                <Users size={20} />
                <h2>Club Account</h2>
              </div>
              <label className="access-field">Club name
                <input required value={clubDraft.clubName} onChange={(event) => setClubDraft({ ...clubDraft, clubName: event.target.value })} onBlur={validateAccessField} aria-describedby="access-field-error" />
              </label>
              <label className="access-field">Account name
                <input required value={clubDraft.accountName} onChange={(event) => setClubDraft({ ...clubDraft, accountName: event.target.value })} onBlur={validateAccessField} aria-describedby="access-field-error" />
              </label>
              <label className="access-field">Primary contact
                <input required value={clubDraft.contactName} onChange={(event) => setClubDraft({ ...clubDraft, contactName: event.target.value })} onBlur={validateAccessField} aria-describedby="access-field-error" />
              </label>
              <label className="access-field">Club email
                <input required type="email" value={clubDraft.email} onChange={(event) => setClubDraft({ ...clubDraft, email: event.target.value })} onBlur={validateAccessField} placeholder="name@example.com" aria-describedby="access-field-error" />
              </label>
              <label className="access-field">Phone
                <input value={clubDraft.phone} onChange={(event) => setClubDraft({ ...clubDraft, phone: event.target.value })} placeholder="Optional" />
              </label>
              <label className="access-field">Club address
                <input value={clubDraft.address} onChange={(event) => setClubDraft({ ...clubDraft, address: event.target.value })} placeholder="Street address" />
              </label>
              <label className="access-field">Minimum player age
                <select
                  value={clubDraft.minimumPlayerAge}
                  onChange={(event) => setClubDraft({ ...clubDraft, minimumPlayerAge: event.target.value === '18' ? 18 : 21 })}
                >
                  <option value={21}>21+</option>
                  <option value={18}>18+</option>
                </select>
              </label>
              <label className="access-field">Login email
                <input value={setupDraft.username} onChange={(event) => setSetupDraft({ ...setupDraft, username: event.target.value })} onBlur={validateAccessField} placeholder="Defaults to club email" type="email" aria-describedby="access-field-error" />
              </label>
              <label className="access-field">Create password or passphrase
                <input required value={setupDraft.password} onChange={(event) => setSetupDraft({ ...setupDraft, password: event.target.value })} onBlur={validateAccessField} placeholder="12 or more characters" type="password" minLength={12} aria-describedby="access-field-error" />
              </label>
              <label className="access-field">Confirm password
                <input required value={setupDraft.confirmPassword} onChange={(event) => setSetupDraft({ ...setupDraft, confirmPassword: event.target.value })} onBlur={(event) => validateAccessField(event, setupDraft.password)} placeholder="Repeat password" type="password" minLength={12} aria-describedby="access-field-error" />
              </label>
              <label className="access-field access-field-wide">Games offered
                <textarea required value={setupDraft.initialGames} onChange={(event) => setSetupDraft({ ...setupDraft, initialGames: event.target.value })} placeholder="One game per line" />
              </label>
              <div className="segmented-control">
                <button
                  type="button"
                  className={setupDraft.defaultCollectionMode === 'Drop' ? 'secondary-button active' : 'ghost-button'}
                  onClick={() => setSetupDraft({ ...setupDraft, defaultCollectionMode: 'Drop' })}
                >
                  Drop
                </button>
                <button
                  type="button"
                  className={setupDraft.defaultCollectionMode === 'Time' ? 'secondary-button active' : 'ghost-button'}
                  onClick={() => setSetupDraft({ ...setupDraft, defaultCollectionMode: 'Time' })}
                >
                  Time fees
                </button>
              </div>
              <label className="access-field">Hourly fee
                <input type="number" min="0" value={setupDraft.defaultHourlyFee} onChange={(event) => setSetupDraft({ ...setupDraft, defaultHourlyFee: Number(event.target.value) })} onBlur={validateAccessField} aria-describedby="access-field-error" />
              </label>
              <label className="access-field">Drop estimate per occupied seat-hour
                <input type="number" min="0" value={setupDraft.defaultEstimatedDropPerSeatHour} onChange={(event) => setSetupDraft({ ...setupDraft, defaultEstimatedDropPerSeatHour: Number(event.target.value) })} onBlur={validateAccessField} aria-describedby="access-field-error" />
              </label>
              <label className="switch-control">
                <input
                  type="checkbox"
                  checked={setupDraft.staySignedIn}
                  onChange={(event) => setSetupDraft({ ...setupDraft, staySignedIn: event.target.checked })}
                />
                <span>Stay signed in until key expiration</span>
              </label>
              <button className="primary-button" type="submit">
                Unlock Dashboard
              </button>
              {pilotKeyError || accessFieldError ? <p id="access-field-error" className="access-error" role="alert">{pilotKeyError || accessFieldError}</p> : null}
            </form>
            ) : (
              <section className="access-step">
                <div className="access-step-title">
                  <Users size={20} />
                  <h2>Club Account</h2>
                </div>
                <p className="muted-copy">Choose a valid pilot key first. Club details and login setup will appear here after the key is verified.</p>
              </section>
            )}
            {state.settings.accountLogin ? (
              <form className="access-step account-form" onSubmit={exportRoomDataFromExpiredAccess}>
                <div className="access-step-title">
                  <Download size={20} />
                  <h2>Export room data</h2>
                </div>
                <p className="muted-copy">
                  Verify the existing local account to download room data without renewing or unlocking operations.
                </p>
                <label className="access-field">Account email
                  <input
                    required
                    type="email"
                    autoComplete="email"
                    value={loginDraft.username}
                    onChange={(event) => setLoginDraft({ ...loginDraft, username: event.target.value })}
                    aria-describedby="expired-data-export-message"
                  />
                </label>
                <label className="access-field">Password or passphrase
                  <input
                    required
                    type="password"
                    autoComplete="current-password"
                    value={loginDraft.password}
                    onChange={(event) => setLoginDraft({ ...loginDraft, password: event.target.value })}
                    aria-describedby="expired-data-export-message"
                  />
                </label>
                <button className="secondary-button" type="submit">
                  <Download size={16} />
                  Verify &amp; Export
                </button>
                {expiredDataExportMessage ? (
                  <p
                    id="expired-data-export-message"
                    className={expiredDataExportMessage === 'Room data exported.' ? 'success-copy' : 'access-error'}
                    role={expiredDataExportMessage === 'Room data exported.' ? 'status' : 'alert'}
                  >
                    {expiredDataExportMessage}
                  </p>
                ) : null}
              </form>
            ) : (
              <section className="access-step account-form">
                <div className="access-step-title">
                  <Download size={20} />
                  <h2>Export room data</h2>
                </div>
                <p className="muted-copy">
                  This legacy room has no local sign-in to verify. Download a sanitized export without unlocking operations.
                </p>
                <button className="secondary-button" type="button" onClick={exportLegacyRoomDataFromExpiredAccess}>
                  <Download size={16} />
                  Export Room Data
                </button>
                {expiredDataExportMessage ? (
                  <p
                    id="expired-data-export-message"
                    className={expiredDataExportMessage === 'Room data exported.' ? 'success-copy' : 'access-error'}
                    role={expiredDataExportMessage === 'Room data exported.' ? 'status' : 'alert'}
                  >
                    {expiredDataExportMessage}
                  </p>
                ) : null}
              </section>
            )}
          </div>
        </section>
      </main>
    );
  }

  if (route === 'tournament-tv') {
    const routeTournamentId = new URLSearchParams(window.location.hash.split('?')[1] ?? '').get('tournamentId') ?? '';
    const tournamentId = routeTournamentId || localStorage.getItem(`${storageKey}:tournament-tv-id`) || '';
    const tournament = state.tournaments.find((item) => item.id === tournamentId) ?? selectedTournament;
    const prizePool = getTournamentPrizePool(tournament);
    const remaining = getTournamentLevelRemainingSeconds(tournament, clockNow);
    return (
      tournament ? (
        withRouteLoadingBoundary(
          <TournamentTvView tournament={tournament} nowMs={clockNow} remainingSeconds={remaining} prizePool={prizePool} />,
          'tournament-tv'
        )
      ) : (
        <main className="orbit-tournament-display">
          <section className="tournament-tv-empty">
            <h1>No tournament selected</h1>
          </section>
        </main>
      )
    );
  }

  if (route === 'tournaments') {
    const tournament = selectedTournament;
    const currentLevel = getTournamentLevel(tournament);
    const nextLevel = getNextTournamentLevel(tournament);
    const prizePool = getTournamentPrizePool(tournament);
    const remaining = getTournamentLevelRemainingSeconds(tournament, clockNow);
    return withShell('tournaments', (
      <TournamentsView
        state={state}
        tournament={tournament}
        currentLevel={currentLevel}
        nextLevel={nextLevel}
        prizePool={prizePool}
        remaining={remaining}
        tournamentDraft={tournamentDraft}
        tournamentPayoutDrafts={tournamentPayoutDrafts}
        tournamentPlayerDraft={tournamentPlayerDraft}
        tournamentSection={tournamentSection}
        tournamentView={tournamentView}
        addTournamentEntry={addTournamentEntry}
        advanceTournamentLevel={advanceTournamentLevel}
        beginTournamentEdit={beginTournamentEdit}
        checkInTournamentPlayer={checkInTournamentPlayer}
        createTournament={createTournament}
        drawTournamentTables={drawTournamentTables}
        eliminateTournamentPlayer={eliminateTournamentPlayer}
        formatTournamentTime={formatTournamentTime}
        getTournamentActivePlayers={getTournamentActivePlayers}
        getTournamentAverageStack={getTournamentAverageStack}
        getTournamentEntries={getTournamentEntries}
        onBeginCreate={() => {
          setTournamentDraft({
            name: `Tournament ${todayDate()}`,
            buyIn: '',
            startingStack: '20000',
            levelMinutes: '20',
            rebuyPrizePercent: '100',
            tableSize: '9',
            scheduledAt: '',
            registrationOpensAt: '',
            registrationClosesAt: '',
            registrationStatus: 'closed',
            unregisterAllowed: false
          });
          setTournamentView('create');
        }}
        openTournamentTv={openTournamentTv}
        pauseTournament={pauseTournament}
        registerTournamentPlayer={registerTournamentPlayer}
        resumeTournament={resumeTournament}
        runTournamentAgain={runTournamentAgain}
        saveTournamentSettings={saveTournamentSettings}
        setSelectedTournamentId={setSelectedTournamentId}
        setTournamentDraft={setTournamentDraft}
        setTournamentPayoutDrafts={setTournamentPayoutDrafts}
        setTournamentPlayerDraft={setTournamentPlayerDraft}
        setTournamentSection={setTournamentSection}
        setTournamentView={setTournamentView}
        startTournament={startTournament}
        updateTournamentPayout={updateTournamentPayout}
      />
    ));
  }

  if (route === 'customization') {
    return withShell('settings', (
      <SettingsView
        state={state}
        activeStaffSelectionId={activeStaffSelectionId}
        settingsSection={settingsSection}
        clubDraft={clubDraft}
        staffDraft={staffDraft}
        pilotKeyError={pilotKeyError}
        backendStatus={backendStatus}
        saveStatus={saveStatus}
        backupMessage={backupMessage}
        reportMessage={reportMessage}
        selfCheckInKitMessage={selfCheckInKitMessage}
        staffAccountNotice={staffAccountNotice}
        closeRoute={closeRoute}
        applyReplacementPilotKey={applyReplacementPilotKey}
        saveClubAccount={saveClubAccount}
        generateSelfCheckInKit={generateSelfCheckInKit}
        updateSettings={updateSettings}
        selectActiveStaff={selectActiveStaff}
        addStaffAccount={addStaffAccount}
        formatClock={formatClock}
        deactivateStaffAccount={deactivateStaffAccount}
        exportRoomData={exportRoomData}
        exportJson={exportJson}
        importBackupFile={importBackupFile}
        importProfileFile={importProfileFile}
        profileImportMessage={profileImportMessage}
        importProfiles={importProfiles}
        importText={importText}
        submitAnalyticalReport={submitAnalyticalReport}
        exportPilotReport={exportPilotReport}
        applyDefaultCollectionToActiveTables={applyDefaultCollectionToActiveTables}
        updateDefaultTableCap={updateDefaultTableCap}
        updateCollectionProfile={updateCollectionProfile}
        setBackendStatus={setBackendStatus}
        setClubDraft={setClubDraft}
        setImportText={setImportText}
        setSettingsSection={setSettingsSection}
        setStaffDraft={setStaffDraft}
      />
    ));
  }

  if (route === 'builder') {
    return withShell('games', (
      <BuilderView
        games={state.games}
        sessions={state.sessions}
        coordinationConfig={coordinationConfig}
        gameFormatFilter={gameFormatFilter}
        gameStakesFilter={gameStakesFilter}
        gameStatusFilter={gameStatusFilter}
        participantPool={participantPool}
        balancePlans={balancePlans}
        getGameDemand={(game) => getDemand(game, state.interests)}
        getGameViability={(game) => getViabilityState(state, game)}
        onAddPlannedSession={addPlannedSession}
        onBuildGame={addSession}
        onClose={closeRoute}
        onCoordinationConfigChange={setCoordinationConfig}
        onCreateBalancedTable={createBalancedTable}
        onExportPilotReport={exportPilotReport}
        onGameFormatFilterChange={setGameFormatFilter}
        onGameStakesFilterChange={setGameStakesFilter}
        onGameStatusFilterChange={setGameStatusFilter}
        onOpenOutreach={() => openRoute('signals')}
        onOpenConfiguration={() => openRoute('customization')}
      />
    ));
  }

  if (route === 'profiles') {
    return withShell('players', (
      <ProfilesView
        state={state}
        pendingProfileIds={commandSync.pendingProfileIds}
        activeMemberProfiles={activeMemberProfiles}
        approvedMembershipProfiles={approvedMembershipProfiles}
        archivedProfiles={archivedProfiles}
        duplicateProfiles={duplicateProfiles}
        editingProfileId={editingProfileId}
        formatClock={formatClock}
        formatHours={formatHours}
        getGameName={getGameName}
        getGamePlayEntries={getGamePlayEntries}
        getMostPlayedGameName={getMostPlayedGameName}
        inClubInterests={inClubInterests}
        membershipDirectoryProfiles={membershipDirectoryProfiles}
        newProfile={newProfile}
        pendingMembershipProfiles={pendingMembershipProfiles}
        playerPopup={playerPopup}
        playerSection={playerSection}
        profileEditDraft={profileEditDraft}
        profileFormMessage={profileFormMessage}
        profileSearch={profileSearch}
        qrManualValue={qrManualValue}
        qrScanMessage={qrScanMessage}
        qrVideoRef={qrVideoRef}
        todayPlayerActivity={todayPlayerActivity}
        approvePlayerIdentity={approvePlayerIdentity}
        addProfile={addProfile}
        addProfileToClub={addProfileToClub}
        approveMembershipRequest={approveMembershipRequest}
        markMembershipPaidInPerson={markMembershipPaidInPerson}
        beginEditProfile={beginEditProfile}
        cancelEditProfile={cancelEditProfile}
        deleteInterest={deleteInterest}
        archiveProfile={archivePlayerProfile}
        mergeDuplicateProfiles={mergeDuplicateProfiles}
        onOpenQrScanner={openQrScanner}
        onRestartQrScanner={restartQrScanner}
        onSubmitQrManual={submitQrManual}
        removeProfileFromClub={removeProfileFromClub}
        restoreProfile={restorePlayerProfile}
        saveProfileEdit={saveProfileEdit}
        setNewProfile={setNewProfile}
        setPlayerPopup={setPlayerPopup}
        setPlayerSection={setPlayerSection}
        setProfileEditDraft={setProfileEditDraft}
        setProfileSearch={setProfileSearch}
        setQrManualValue={setQrManualValue}
        toLocalDateValue={toLocalDateValue}
      />
    ));
  }

  if (route === 'signals') {
    return withShell('games', (
      <SignalsView
        games={state.games}
        groupMeCandidates={groupMeCandidates}
        groupMeText={groupMeText}
        likelyParticipants={likelyParticipants}
        scriptTemplates={state.scriptTemplates}
        staffScripts={staffScripts}
        statuses={statuses}
        onAcceptCandidate={acceptGroupMeCandidate}
        onClose={closeRoute}
        onCopyMessage={copyMessage}
        onGroupMeTextChange={setGroupMeText}
        onOpenRoute={openRoute}
        onRejectCandidate={rejectGroupMeCandidate}
        onScanMessages={scanGroupMeText}
        onSetCandidates={setGroupMeCandidates}
        onUpdateScriptTemplate={updateScriptTemplate}
      />
    ));
  }

  if (route === 'summary') {
    return withShell('reports', (
      <SummaryView
        state={state}
        reportAnalytics={reportAnalytics}
        reportState={reportState}
        reportFinancials={reportFinancials}
        reportHourlyBreakdown={reportHourlyBreakdown}
        reportDealerBreakdown={reportDealerBreakdown}
        reportOpportunities={reportOpportunities}
        reportWindow={reportWindow}
        usageAnalytics={usageAnalytics}
        reportMode={reportMode}
        reportPeriod={reportPeriod}
        reportIsCurrentPeriod={reportIsCurrentPeriod}
        kpiCategory={kpiCategory}
        currentNightClose={currentNightClose}
        effectiveNightCloseActuals={effectiveNightCloseActuals}
        nightCloseTables={nightCloseTables}
        nightCloseWarnings={nightCloseWarnings}
        nightCloseTotals={nightCloseTotals}
        nightCloseHasMissingActual={nightCloseHasMissingActual}
        nightCloseTotalProfit={nightCloseTotalProfit}
        nightCloseFinancials={nightCloseFinancials}
        nightCloseNotes={nightCloseNotes}
        summaryNotes={summaryNotes}
        exportCsv={exportCsv}
        closeRoute={closeRoute}
        formatClock={formatClock}
        onOpenStaffSettings={() => {
          setSettingsSection('staff');
          openRoute('customization');
        }}
        onToggleLowLight={() => persist({
          ...state,
          settings: { ...state.settings, lowLight: !state.settings.lowLight }
        })}
        reopenNightClose={reopenNightClose}
        saveNightClose={saveNightClose}
        signNightClose={signNightClose}
        approveAndLockNightClose={approveAndLockNightClose}
        selectActiveStaff={selectActiveStaff}
        setKpiCategory={setKpiCategory}
        setNightCloseActuals={setNightCloseActuals}
        setNightCloseNotes={setNightCloseNotes}
        setReportAnchorDate={setReportAnchorDate}
        setReportMode={setReportMode}
        setReportPeriod={setReportPeriod}
        setSummaryNotes={setSummaryNotes}
        toLocalDateValue={toLocalDateValue}
      />
    ));
  }

  if (route === 'kpis') {
    return withShell('reports', (
      <KpisView analytics={analytics} onClose={closeRoute} onExportCsv={exportCsv} />
    ));
  }

  const floorActivityItems = buildFloorActivityItems(state);

  const quickAddOpenSeatSessions = form.status === 'Seated' ? getOpenSeatSessions(form.gameId) : [];

  const seatPickerModal = seatPicker ? (
    <RecoveryBoundary label="Seat picker"><React.Suspense fallback={<p role="status">Opening player picker…</p>}>
      <SeatPickerDialog seatPicker={seatPicker} tables={state.sessions}
        state={{ profiles: state.profiles, interests: state.interests, playerSessions: state.playerSessions, games: state.games }}
        seatPickerRecordingPending={seatPicker === seatRecordingPending}
        tableMutationPending={tableMutationPending} pendingProfileIds={commandSync.pendingProfileIds} setSeatPicker={setSeatPicker}
        seatTypedNameAtTable={seatTypedNameAtTable} seatProfileAtTable={seatProfileAtTable} formatHours={formatHours} />
    </React.Suspense></RecoveryBoundary>
  ) : null;

  const cashOutPlayerSession = cashOutDraft
    ? state.playerSessions.find((playerSession) => playerSession.id === cashOutDraft.playerSessionId)
    : undefined;
  const cashOutModal = cashOutDraft && cashOutPlayerSession ? (
    <RecoveryBoundary label="Cash out"><React.Suspense fallback={<p role="status">Opening cash out…</p>}>
      <CashOutDialog cashOutDraft={cashOutDraft} cashOutPlayerSession={cashOutPlayerSession} setCashOutDraft={setCashOutDraft}
        cashOutFallbackFocusRef={cashOutFallbackFocusRef} markPlayerSessionLeft={markPlayerSessionLeft} />
    </React.Suspense></RecoveryBoundary>
  ) : null;

  const ledgerSession = tableLedgerSessionId ? state.sessions.find((session) => session.id === tableLedgerSessionId) : undefined;
  const tableLedgerModal = ledgerSession ? (
    <RecoveryBoundary label="Buy-in ledger"><React.Suspense fallback={<p role="status">Opening buy-in ledger…</p>}>
      <TableLedgerDialog state={state} ledgerSession={ledgerSession} setTableLedgerSessionId={setTableLedgerSessionId} formatClock={formatClock} />
    </React.Suspense></RecoveryBoundary>
  ) : null;

  if (route === 'table') {
    const hashQuery = window.location.hash.split('?')[1] ?? '';
    const routeSessionId = new URLSearchParams(hashQuery).get('sessionId') ?? '';
    const storedSessionId = routeSessionId || localStorage.getItem(`${storageKey}:table-view-session`) || '';
    const visibleSessions = state.sessions.filter((session) => session.status !== 'Closed' && session.status !== 'Failed to Start');
    const tableSession = visibleSessions.find((session) => session.id === storedSessionId) ?? visibleSessions[0];
    const tableGame = tableSession ? state.games.find((game) => game.id === tableSession.gameId) : undefined;
    const seatedPlayers = tableSession
      ? state.playerSessions.filter((playerSession) => playerSession.tableId === tableSession.id && !playerSession.leftAt)
      : [];
    const isTimeCollection = Boolean(tableSession && (tableSession.collectionMode === 'Time' || tableSession.timeFeeBased));
    const tableAverageStack = tableSession ? getAverageStackForTable(state, tableSession.id) : 0;
    const pokerTablePlayers: PokerTablePlayer[] = seatedPlayers.map((playerSession, index) => {
      const hours = getPlayerLoggedHours(state, playerSession);
      const buyIns = getSessionBuyIns(state, playerSession);
      const buyInTotal = buyIns.reduce((sum, buyIn) => sum + buyIn.amount, 0);
      const playerProfile = state.profiles.find((profile) =>
        playerSession.profileId
          ? profile.id === playerSession.profileId
          : profile.name.trim().toLowerCase() === playerSession.playerName.trim().toLowerCase()
      );
      return {
        id: playerSession.id,
        recordingPending: commandSync.pendingPlayerSessionIds?.has(playerSession.id),
        seatNumber: playerSession.seatNumber ?? index + 1,
        name: playerSession.playerName,
        membershipId: playerSession.profileId ?? playerSession.id.slice(0, 8),
        joinedAt: new Date(playerSession.seatedAt).getTime(),
        hourlyTimeLimit: isTimeCollection ? Math.max(1, playerSession.timePurchasedMinutes ?? 60) : undefined,
        timeRemainingSeconds: isTimeCollection ? getTimeRemainingSeconds(playerSession, clockNow) : undefined,
        savedTimeCreditMinutes: playerProfile?.savedTimeCreditMinutes ?? 0,
        tonightHours: formatHours(hours.tonight),
        totalHours: formatHours(hours.total),
        buyInTotal,
        recentBuyIns: buyIns.slice(0, 4).map((buyIn) => ({
          id: buyIn.id,
          label: `$${buyIn.amount.toLocaleString()} at ${formatClock(buyIn.timestamp)}${buyIn.note ? ` - ${buyIn.note}` : ''}`
        }))
      };
    });
    const tableActivity = tableSession ? [
      ...state.buyIns.filter((entry) => entry.tableId === tableSession.id).map((entry) => ({ id: `buyin-${entry.id}`, timestamp: entry.timestamp, type: 'Buy-in', text: `${entry.playerName} bought in for $${entry.amount.toLocaleString()}` })),
      ...state.playerLedger.filter((entry) => entry.tableId === tableSession.id && entry.type === 'Cash-Out').map((entry) => ({ id: `cashout-${entry.id}`, timestamp: entry.timestamp, type: 'Cash-out', text: `${entry.playerName} cashed out${entry.amount !== undefined ? ` for $${entry.amount.toLocaleString()}` : ''}` })),
      ...state.dropLogs.filter((entry) => entry.tableId === tableSession.id).map((entry) => ({ id: `drop-${entry.id}`, timestamp: entry.timestamp, type: 'Drop', text: `$${entry.amount.toLocaleString()} removed from the table${entry.note ? ` · ${entry.note}` : ''}` })),
      ...state.tableEvents.filter((entry) => entry.tableId === tableSession.id).map((entry) => ({ id: `event-${entry.id}`, timestamp: entry.timestamp, type: entry.type, text: entry.note || entry.reason || entry.type }))
    ].sort((left, right) => right.timestamp.localeCompare(left.timestamp)) : [];
    const tableBuyInRows = tableSession ? state.buyIns
      .filter((entry) => entry.tableId === tableSession.id)
      .map((entry) => {
        const playerSession = state.playerSessions.find((session) =>
          session.tableId === tableSession.id && (
            entry.profileId ? session.profileId === entry.profileId : session.playerName.toLowerCase() === entry.playerName.toLowerCase()
          )
        );
        return { entry, seatNumber: playerSession?.seatNumber };
      })
      .sort((left, right) => right.entry.timestamp.localeCompare(left.entry.timestamp)) : [];
    const tableTimePlayers = seatedPlayers
      .map((playerSession) => {
        const seatedAtMs = new Date(playerSession.seatedAt).getTime();
        return {
          playerSession,
          remainingSeconds: getTimeRemainingSeconds(playerSession, clockNow),
          elapsedSeconds: Number.isFinite(seatedAtMs)
            ? Math.max(0, Math.floor((clockNow - seatedAtMs) / 1000))
            : 0,
          hasTimer: Boolean(isTimeCollection || playerSession.timeFeeEnabled)
        };
      })
      .sort((left, right) => {
        if (left.hasTimer !== right.hasTimer) return left.hasTimer ? -1 : 1;
        if (left.hasTimer && right.hasTimer) return left.remainingSeconds - right.remainingSeconds;
        return (left.playerSession.seatNumber ?? 99) - (right.playerSession.seatNumber ?? 99);
      });
    const tableFinancialOverview = tableSession
      ? getTableFinancialOverview(state, tableSession)
      : null;
    const tableSeatHours = tableSession
      ? state.playerSessions
          .filter((playerSession) => playerSession.tableId === tableSession.id)
          .reduce((sum, playerSession) => {
            const startedAt = new Date(playerSession.seatedAt).getTime();
            const endedAt = playerSession.leftAt ? new Date(playerSession.leftAt).getTime() : clockNow;
            if (!Number.isFinite(startedAt) || !Number.isFinite(endedAt)) return sum;
            return sum + Math.max(0, endedAt - startedAt) / 36e5;
          }, 0)
      : 0;
    const tableRevenueEstimate: PokerTableRevenueEstimate | undefined = tableSession && tableFinancialOverview
      ? isTimeCollection
        ? {
            label: 'Time revenue',
            value: `$${tableFinancialOverview.totalTimeFees.toFixed(2)}`
          }
        : {
            label: 'Est. drop revenue',
            value: `$${(tableSeatHours * getCollectionProfile(state, tableSession.gameId).estimatedDropPerSeatHour).toFixed(2)}`
          }
      : undefined;
    const currentTableDealer = tableSession
      ? state.dealerAssignments
          .filter((assignment) => assignment.tableId === tableSession.id && !assignment.endedAt)
          .sort((left, right) => right.startedAt.localeCompare(left.startedAt))[0]
      : undefined;
    const tableDealerOptions = Array.from(new Set([
      ...state.settings.staffAccounts.filter((staff) => staff.active).map((staff) => staff.name.trim()),
      ...state.dealerAssignments.map((assignment) => assignment.dealerName.trim())
    ].filter(Boolean))).sort((left, right) => left.localeCompare(right));
    const tableDealerControl: PokerTableDealerControl | undefined = tableSession
      ? {
          currentDealer: currentTableDealer?.dealerName,
          value: dealerDrafts[tableSession.id] ?? currentTableDealer?.dealerName ?? '',
          options: tableDealerOptions,
          onChange: (dealerName) => setDealerDrafts((drafts) => ({ ...drafts, [tableSession.id]: dealerName })),
          onAssign: () => assignDealer(
            tableSession,
            dealerDrafts[tableSession.id] ?? currentTableDealer?.dealerName ?? ''
          ),
          onEnd: currentTableDealer ? () => endDealerAssignment(tableSession) : undefined
        }
      : undefined;

    return withRouteLoadingBoundary(
      <TableView
        syncStatus={syncStatus}
        pendingWorkDialog={pendingWorkDialog}
        tableGame={tableGame}
        tableSession={tableSession}
        seatedPlayers={seatedPlayers}
        tableAverageStack={tableAverageStack}
        isTimeCollection={isTimeCollection}
        seatPickerModal={seatPickerModal}
        cashOutModal={cashOutModal}
        tableLedgerModal={tableLedgerModal}
        tableActivity={tableActivity}
        tableBuyInRows={tableBuyInRows}
        tableTimePlayers={tableTimePlayers}
        pendingPlayerSessionIds={commandSync.pendingPlayerSessionIds}
        pokerTablePlayers={pokerTablePlayers}
        tableRevenueEstimate={tableRevenueEstimate}
        tableDealerControl={tableDealerControl}
        tableEventLogSessionId={tableEventLogSessionId}
        seatPicker={seatPicker}
        closeRoute={closeRoute}
        canUndo={Boolean(undoAction)}
        undoLabel={undoAction?.label}
        undoLastAction={undoLastAction}
        formatClock={formatClock}
        formatTimeLeft={formatTimeLeft}
        getTimerStatusFromSeconds={getTimerStatusFromSeconds}
        getMoveTargets={getMoveTargets}
        openSeatPicker={openSeatPicker}
        addPlayerTime={addPlayerTime}
        deductPlayerTime={deductPlayerTime}
        pauseAndSavePlayerTime={pauseAndSavePlayerTime}
        useSavedPlayerTime={useSavedPlayerTime}
        addBuyIn={addBuyIn}
        requestPlayerCashOut={requestPlayerCashOut}
        changePlayerSeat={changePlayerSeat}
        movePlayerToTable={movePlayerToTable}
        setTableEventLogSessionId={setTableEventLogSessionId}
        setTableLedgerSessionId={setTableLedgerSessionId}
      />,
      'table-view'
    );
  }

  return withShell('floor', (
    <FloorView
      state={state}
      clockNow={clockNow}
      openPanels={openPanels}
      collapsedTables={collapsedTables}
      startPlayerDrafts={startPlayerDrafts}
      eventDrafts={eventDrafts}
      dropDrafts={dropDrafts}
      dealerDrafts={dealerDrafts}
      handCountDrafts={handCountDrafts}
      formingGameId={formingGameId}
      financialOverviewTableId={financialOverviewTableId}
      waitlistPopupOpen={waitlistPopupOpen}
      seatPickerModal={seatPickerModal}
      cashOutModal={cashOutModal}
      tableLedgerModal={tableLedgerModal}
      quickAddFallbackFocusRef={quickAddFallbackFocusRef}
      seatPicker={seatPicker}
      activityItems={floorActivityItems}
      quickAddOpenSeatSessions={quickAddOpenSeatSessions}
      form={form}
      statuses={statuses}
      checkInSearch={checkInSearch}
      checkInMatches={checkInMatches}
      inClubInterests={inClubInterests}
      failedStartReasons={failedStartReasons}
      tableBreakReasons={tableBreakReasons}
      setWaitlistPopupOpen={setWaitlistPopupOpen}
      setOpenPanels={setOpenPanels}
      setCollapsedTables={setCollapsedTables}
      setStartPlayerDrafts={setStartPlayerDrafts}
      setEventDrafts={setEventDrafts}
      setDropDrafts={setDropDrafts}
      setDealerDrafts={setDealerDrafts}
      setHandCountDrafts={setHandCountDrafts}
      setFormingGameId={setFormingGameId}
      setFinancialOverviewTableId={setFinancialOverviewTableId}
      setTableLedgerSessionId={setTableLedgerSessionId}
      setForm={setForm}
      setCheckInSearch={setCheckInSearch}
      minutesSince={minutesSince}
      getAvailableSeatNumber={getAvailableSeatNumber}
      getActivePlayerSessionsForTable={getActivePlayerSessionsForTable}
      getSeatOptions={getSeatOptions}
      getTimeRemainingSeconds={getTimeRemainingSeconds}
      getMoveTargets={getMoveTargets}
      formatHours={formatHours}
      formatClock={formatClock}
      formatTimeLeft={formatTimeLeft}
      toDateTimeInput={toDateTimeInput}
      togglePanel={togglePanel}
      seatInterestAtTable={seatInterestAtTable}
      updateInterest={updateInterest}
      pendingInterestIds={commandSync.pendingInterestIds}
      pendingPlayerSessionIds={commandSync.pendingPlayerSessionIds}
      deleteInterest={deleteInterest}
      openTableView={openTableView}
      openSeatPicker={openSeatPicker}
      startSessionWithPlayers={startSessionWithPlayers}
      updateSession={updateSession}
      recordTableEvent={recordTableEvent}
      toggleStartPlayer={toggleStartPlayer}
      addPlayerTime={addPlayerTime}
      deductPlayerTime={deductPlayerTime}
      pauseAndSavePlayerTime={pauseAndSavePlayerTime}
      useSavedPlayerTime={useSavedPlayerTime}
      addBuyIn={addBuyIn}
      requestPlayerCashOut={requestPlayerCashOut}
      changePlayerSeat={changePlayerSeat}
      movePlayerToTable={movePlayerToTable}
      setTableCollectionMode={setTableCollectionMode}
      updateSessionTimestamp={updateSessionTimestamp}
      assignDealer={assignDealer}
      endDealerAssignment={endDealerAssignment}
      recordHands={recordHands}
      addTableDrop={addTableDrop}
      failFormingGame={failFormingGame}
      addPhysicalTable={addPhysicalTable}
      addSession={addSession}
      setFloorViewMode={(mode) => updateSettings({ showPlayerGrid: mode === 'graphic' })}
      clearTable={clearTable}
      deleteTable={deleteTable}
      mergeTable={mergeTable}
      addInterest={addInterest}
      checkInProfileFromSearch={checkInProfileFromSearch}
    />
  ));
}

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <RecoveryBoundary label="Orbit">
      <App />
    </RecoveryBoundary>
  </React.StrictMode>
);
