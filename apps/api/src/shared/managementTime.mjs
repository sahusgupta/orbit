/** @param {import('./managementTime.mjs').TimeSession} session @param {number} nowMs */
const getTimeRemainingMilliseconds = (session, nowMs) => {
  if (!session.timeFeeEnabled) return 0;
  const lastTick = new Date(session.lastTimeTickAt ?? session.seatedAt).getTime();
  // A rendered clock may precede the action timestamp; retain exact fractions.
  const elapsed = Math.max(0, nowMs - lastTick);
  return Math.max(0, Math.round((session.timeRemainingMinutes ?? 0) * 60_000) - elapsed);
};
/** @param {import('./managementTime.mjs').TimeSession} session @param {number} [nowMs] */
export const getExactTimeRemainingMinutes = (session, nowMs = Date.now()) => getTimeRemainingMilliseconds(session, nowMs) / 60_000;
/** @param {import('./managementTime.mjs').TimeSession} session @param {number} [nowMs] */
export const getTimeRemainingSeconds = (session, nowMs = Date.now()) => Math.ceil(getTimeRemainingMilliseconds(session, nowMs) / 1000);
