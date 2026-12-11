export interface SeatNormalizationSession { tableId: string; seatNumber?: number; leftAt?: string }
export function normalizeTableCap(value?: number): 6 | 8 | 10;
export function normalizePlayerSessionSeats<T extends SeatNormalizationSession>(sessions: T[], getMaxSeats: (session: T) => number): Array<T & { seatNumber: number }>;
