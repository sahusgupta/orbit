import type { MovementState, SessionCorrectionState } from './managementSessionMovement.mjs';
import type { SeatAllocationState } from './managementSeatAllocation.mjs';
export type MovementShadowState = MovementState & SessionCorrectionState & SeatAllocationState;
export type MovementEffects = MovementState & SessionCorrectionState;
export function movementGameIdsSupported(games: readonly { id: string; name: string }[], sessionGameId: string, tableGameIds: readonly string[]): boolean;
export function hasMovementAllocationContext(state: MovementShadowState, affectedTableIds: readonly string[]): boolean;
export function createMovementAllocationShadow<T extends MovementShadowState>(state: T, affectedTableIds: readonly string[]): T | undefined;
export function restoreMoveAllocationEffects<T extends MovementShadowState>(state: T, effects: MovementEffects, playerSessionId: string, sourceTableId: string, targetTableId: string): T | undefined;
export function restoreSeatCorrectionAllocationEffects<T extends MovementShadowState>(state: T, effects: MovementEffects, playerSessionId: string): T | undefined;
