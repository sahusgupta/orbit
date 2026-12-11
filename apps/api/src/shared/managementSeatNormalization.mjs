/** @param {number} [value] @returns {6|8|10} */
export const normalizeTableCap = (value) => {
  if (value === 6 || value === 8 || value === 10) return value;
  if (!value || value <= 6) return 6;
  if (value <= 8) return 8;
  return 10;
};

/**
 * @template {import('./managementSeatNormalization.mjs').SeatNormalizationSession} T
 * @param {T[]} sessions
 * @param {(session:T)=>number} getMaxSeats
 * @returns {Array<T & {seatNumber:number}>}
 */
export function normalizePlayerSessionSeats(sessions, getMaxSeats) {
  const occupiedActiveSeatsByTable = new Map();

  return sessions.map((session) => {
    const maxSeats = Math.max(1, Math.floor(getMaxSeats(session)));
    const requestedSeat = Number(session.seatNumber);
    const hasValidSeat =
      Number.isInteger(requestedSeat) &&
      requestedSeat >= 1 &&
      requestedSeat <= maxSeats;

    // Completed sessions are historical records, not current seat reservations.
    // Preserve their valid seat so reopening or upgrading the app cannot displace
    // players who are currently seated at the same table.
    if (session.leftAt) {
      return {
        ...session,
        seatNumber: hasValidSeat ? requestedSeat : Math.min(maxSeats, Math.max(1, requestedSeat || 1))
      };
    }

    const occupiedSeats = occupiedActiveSeatsByTable.get(session.tableId) ?? new Set();
    const seatNumber =
      hasValidSeat && !occupiedSeats.has(requestedSeat)
        ? requestedSeat
        : Array.from({ length: maxSeats }, (_, index) => index + 1).find((seat) => !occupiedSeats.has(seat)) ?? maxSeats;

    occupiedSeats.add(seatNumber);
    occupiedActiveSeatsByTable.set(session.tableId, occupiedSeats);

    return { ...session, seatNumber };
  });
}
