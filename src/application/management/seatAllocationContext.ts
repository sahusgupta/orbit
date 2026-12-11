import type { PersistedAppState } from '../../domain/types';
import type { SeatAllocationState } from '../../../apps/api/src/shared/managementSeatAllocation.mjs';

export type SeatAllocationContext = Pick<SeatAllocationState, 'games' | 'physicalTables' | 'settings'>;
/** Keep only verified raw allocation inputs. No credentials, financial rows or history enter this context. */
export function captureSeatAllocationContext(raw: PersistedAppState): SeatAllocationContext | undefined {
  if (!Array.isArray(raw.games) || raw.games.some(game => !game || typeof game.id !== 'string' || typeof game.name !== 'string'
    || (game.maxSeats !== undefined && (typeof game.maxSeats !== 'number' || !Number.isFinite(game.maxSeats))))) return undefined;
  if (raw.physicalTables !== undefined && (!Array.isArray(raw.physicalTables) || raw.physicalTables.some(table => !table || typeof table.id !== 'string'
    || (table.maxSeats !== undefined && (typeof table.maxSeats !== 'number' || !Number.isFinite(table.maxSeats)))))) return undefined;
  const cap = raw.settings?.defaultTableCap;
  if (cap !== undefined && (typeof cap !== 'number' || !Number.isFinite(cap))) return undefined;
  return { games: raw.games, ...(raw.physicalTables === undefined ? {} : { physicalTables: raw.physicalTables }),
    ...(raw.settings === undefined ? {} : { settings: { ...(cap === undefined ? {} : { defaultTableCap: cap }) } }) };
}
