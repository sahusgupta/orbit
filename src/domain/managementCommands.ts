import type { InterestStatus } from './types';
import type { SeatCommand, TimeCommand, BuyInCommand, SeatDelta, TimeDelta, BuyInDelta } from '../../apps/api/src/shared/managementRecordingCommandTypes.d.mts';
import type { MoveCommand, SeatCorrectionCommand, MoveDelta, SeatCorrectionDelta } from '../../apps/api/src/shared/managementSessionMovementCommands.d.mts';

export const managementCommandProtocol = 'management-commands-v1' as const;
export const managementChangesProtocol = 'management-changes-v1' as const;
export const maximumManagementCommandBytes = 16 * 1024;
export const managementCommandTypes = ['waitlist.arrive', 'profile.checkIn', 'player.seat', 'session.time.purchase', 'session.buyIn', 'session.move', 'session.seat.correct'] as const;
export type RecordingCommandType = 'player.seat' | 'session.time.purchase' | 'session.buyIn';
export const isRecordingCommandType = (value: unknown): value is RecordingCommandType =>
  value === 'player.seat' || value === 'session.time.purchase' || value === 'session.buyIn';
export type PlayerSeatCommand = SeatCommand;
export type SessionTimePurchaseCommand = TimeCommand;
export type SessionBuyInCommand = BuyInCommand;
export type PlayerSeatDelta = SeatDelta;
export type SessionTimePurchaseDelta = TimeDelta;
export type SessionBuyInDelta = BuyInDelta;
export type RecordingCommand = PlayerSeatCommand | SessionTimePurchaseCommand | SessionBuyInCommand;
export type RecordingDelta = PlayerSeatDelta | SessionTimePurchaseDelta | SessionBuyInDelta;
export type SessionMoveCommand = MoveCommand;
export type SessionSeatCorrectionCommand = SeatCorrectionCommand;
export type SessionMoveDelta = MoveDelta;
export type SessionSeatCorrectionDelta = SeatCorrectionDelta;
export type MovementCommandType = 'session.move' | 'session.seat.correct';
export type MovementCommand = SessionMoveCommand | SessionSeatCorrectionCommand;
export type MovementDelta = SessionMoveDelta | SessionSeatCorrectionDelta;
export const isMovementCommandType = (value: unknown): value is MovementCommandType => value === 'session.move' || value === 'session.seat.correct';
export type CanonicalCommand = RecordingCommand | MovementCommand;
export type CanonicalCommandType = RecordingCommandType | MovementCommandType;
export const isCanonicalCommandType = (value: unknown): value is CanonicalCommandType => isRecordingCommandType(value) || isMovementCommandType(value);
export type RecordingCommandResult = { queued: true; provisional: false; operationId: string; confirmed: boolean; serverCommitted: boolean; noop: boolean; conflict?: true };
export type RecordingConfirmation = { operationId: string; type: CanonicalCommandType };
export type ManagementPublicationObservation = { status: 'failed' | 'pending' | 'published' | 'unknown'; observedRevision: number };

export type ArrivalPrecondition = {
  status: Extract<InterestStatus, 'Interested' | 'Confirmed Coming' | 'Arrived'>;
  gameId: string;
  profileId?: string;
  timestamp: string;
};

export type WaitlistArrivalCommand = {
  protocol: typeof managementCommandProtocol;
  accountKey: string;
  operationId: string;
  type: 'waitlist.arrive';
  interestId: string;
  precondition: ArrivalPrecondition;
};

export type WaitlistArrivalDelta = {
  type: 'waitlist.arrive';
  interestId: string;
  gameId: string;
  profileId?: string;
  status: 'Arrived';
  arrivedAt: string;
  timestamp: string;
  manualEdits: { status: string };
};

export type ProfileCheckInCommand = {
  protocol: typeof managementCommandProtocol;
  accountKey: string;
  operationId: string;
  type: 'profile.checkIn';
  profileId: string;
  precondition: {
    activeSessionId: null;
    activeInterest: null | { id: string; gameId: string; status: 'Interested' | 'Confirmed Coming' | 'Arrived' | 'Seated'; timestamp: string };
  };
};

export type ProfileCheckInCreatedInterest = {
  id: string; profileId: string; playerName: string; gameId: string; status: 'Arrived'; timestamp: string;
  interestedAt: string; arrivedAt: string; notes: 'Checked in at club entry';
};
export type ProfileCheckInUpdatedInterest = {
  id: string; profileId: string; gameId: string; status: 'Arrived'; timestamp: string;
  interestedAt?: string; arrivedAt?: string; notes?: 'Checked in at club entry';
};
export type ProfileCheckInDelta = {
  type: 'profile.checkIn';
  profileId: string;
  interest: { mode: 'created'; record: ProfileCheckInCreatedInterest } | { mode: 'updated'; record: ProfileCheckInUpdatedInterest };
  ledgerEntry: { id: string; type: 'Check-In'; profileId: string; playerName: string; gameId: string; timestamp: string; note: 'Checked in at club entry' };
};
export type ManagementCommand = WaitlistArrivalCommand | ProfileCheckInCommand | CanonicalCommand;
export type ManagementCommandDelta = WaitlistArrivalDelta | ProfileCheckInDelta | RecordingDelta | MovementDelta;

export type ManagementCommandAcknowledgement = {
  ok: true;
  protocol: typeof managementCommandProtocol;
  accountKey: string;
  operationId: string;
  status: 'committed' | 'conflict' | 'cancelled';
  revision: number;
  duplicate: boolean;
  noop?: boolean;
  code?: string;
  delta?: ManagementCommandDelta;
  publication?: { status?: string };
};

export type ManagementCommandFailure = {
  ok: false;
  httpStatus?: number;
  retryAfterMs?: number;
  code?: string;
  error?: string;
  checkpointRequired?: boolean;
  operationStatus?: 'committed';
  operationId?: string;
  revision?: number;
};

export type ManagementChangeEvent = { revision: number; kind: 'waitlist.arrive'; operationId: string; delta: WaitlistArrivalDelta }
  | { revision: number; kind: 'profile.checkIn'; operationId: string; delta: ProfileCheckInDelta }
  | { revision: number; kind: 'player.seat'; operationId: string; delta: PlayerSeatDelta }
  | { revision: number; kind: 'session.time.purchase'; operationId: string; delta: SessionTimePurchaseDelta }
  | { revision: number; kind: 'session.buyIn'; operationId: string; delta: SessionBuyInDelta }
  | { revision: number; kind: 'session.move'; operationId: string; delta: SessionMoveDelta }
  | { revision: number; kind: 'session.seat.correct'; operationId: string; delta: SessionSeatCorrectionDelta }
  | { revision: number; kind: 'checkpoint-required'; operationId?: never; delta?: never };

export type ManagementChangesPage = {
  ok: true;
  protocol: typeof managementChangesProtocol;
  accountKey: string;
  afterRevision: number;
  currentRevision: number;
  nextRevision: number;
  hasMore: boolean;
  events: ManagementChangeEvent[];
  publication?: ManagementPublicationObservation;
};

export type ManagementCommandContext = {
  accountKey: string;
  principalId: string;
  authenticated: boolean;
  baselineRevision: number;
  stableIdentity: boolean;
};

export type ArrivalBeforeProjection = {
  status: ArrivalPrecondition['status'];
  timestamp: string;
  arrivedAt?: string;
  manualStatus?: string;
};

export type ArrivalCommandProjection = {
  operationId: string;
  interestId: string;
  before: ArrivalBeforeProjection;
  delta: WaitlistArrivalDelta;
  order: number;
};
export type ProfileCheckInPendingProjection = { operationId: string; type: 'profile.checkIn'; profileId: string; order: number };
export type RecordingPendingProjection = { operationId: string; type: 'player.seat'; profileId: string; tableId: string; order: number }
  | { operationId: string; type: 'session.time.purchase' | 'session.buyIn'; playerSessionId: string; order: number };
export type RecordingProjectionInput = Omit<Extract<RecordingPendingProjection, { type: 'player.seat' }>, 'order'>
  | Omit<Extract<RecordingPendingProjection, { type: 'session.time.purchase' | 'session.buyIn' }>, 'order'>;
export type MovementPendingProjection = { operationId: string; type: MovementCommandType; playerSessionId: string; order: number };
export type MovementProjectionInput = Omit<MovementPendingProjection, 'order'>;
export type ManagementCommandProjection = ArrivalCommandProjection | ProfileCheckInPendingProjection | RecordingPendingProjection | MovementPendingProjection;

export type ManagementProjectionUpdate = {
  kind: 'recompute';
  cursor: number;
  canonical: Array<{ revision: number; operationId?: string; delta: ManagementCommandDelta }>;
  overlays: ManagementCommandProjection[];
  resets: Array<Pick<ArrivalCommandProjection, 'operationId' | 'interestId' | 'before'>>;
};

export type ManagementCommandTransport = {
  execute: (command: ManagementCommand) => Promise<unknown>;
  changes: (afterRevision: number, limit: number) => Promise<unknown>;
  lookup: (operationId: string) => Promise<unknown>;
  cancel: (command: ManagementCommand) => Promise<unknown>;
};
