export type TimeSession = { seatedAt: string; timeFeeEnabled?: boolean; timeRemainingMinutes?: number; lastTimeTickAt?: string };
export function getExactTimeRemainingMinutes(session: TimeSession, nowMs?: number): number;
export function getTimeRemainingSeconds(session: TimeSession, nowMs?: number): number;
