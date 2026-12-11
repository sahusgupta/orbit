import { getExactTimeRemainingMinutes } from './managementTime.mjs';
import { getCollectionProfile } from './managementCollection.mjs';
/** @param {{playerSessions:import('./managementRecordingTypes.mjs').RecordingSession[]}} state @param {string} playerSessionId @returns {{ok:true,playerSession:import('./managementRecordingTypes.mjs').RecordingSession}|{ok:false,error:string}} */
export const findCurrentPlayerSession = (state, playerSessionId) => {
    const playerSession = state.playerSessions.find((session) => session.id === playerSessionId);
    if (!playerSession)
        return { ok: false, error: 'This player session no longer exists.' };
    if (playerSession.leftAt)
        return { ok: false, error: 'This player session is already closed.' };
    return { ok: true, playerSession };
};
/** @param {import('./managementRecordingTypes.mjs').RecordingSession} playerSession @param {number} nowMs */
export const getCurrentRemainingMinutes = (playerSession, nowMs) => playerSession.timeFeeEnabled
    ? getExactTimeRemainingMinutes(playerSession, nowMs)
    : Math.max(0, Number(playerSession.timeRemainingMinutes) || 0);
/** @template {import('./managementRecordingTypes.mjs').RecordingState} TState @param {TState} state @param {import('./managementRecordingTypes.mjs').RecordingSession} selectedPlayerSession @param {number} minutes @param {import('./managementRecordingTypes.mjs').SeatClock & {nowMs:()=>number}} dependencies */
export function addPlayerTime(state, selectedPlayerSession, minutes, dependencies) {
    if (!Number.isFinite(minutes) || minutes <= 0)
        return { ok: false };
    const currentResult = findCurrentPlayerSession(state, selectedPlayerSession.id);
    if (!currentResult.ok)
        return currentResult;
    const playerSession = currentResult.playerSession;
    const remaining = getCurrentRemainingMinutes(playerSession, dependencies.nowMs());
    const timestamp = dependencies.nowIso();
    const amount = (minutes / 60) * getCollectionProfile(state, playerSession.gameId).hourlyFee;
    return {
        ok: true,
        state: {
            ...state,
            playerSessions: state.playerSessions.map((session) => session.id === playerSession.id
                ? {
                    ...session,
                    timePurchasedMinutes: (session.timePurchasedMinutes ?? 0) + minutes,
                    timeRemainingMinutes: remaining + minutes,
                    lastTimeTickAt: timestamp,
                    timeFeeEnabled: true
                }
                : session),
            timeFeeLogs: [
                ...state.timeFeeLogs,
                {
                    id: dependencies.createId(),
                    playerSessionId: playerSession.id,
                    tableId: playerSession.tableId,
                    gameId: playerSession.gameId,
                    playerName: playerSession.playerName,
                    minutes,
                    amount,
                    timestamp
                }
            ],
            tableEvents: [
                ...state.tableEvents,
                {
                    id: dependencies.createId(),
                    type: 'Merged',
                    gameId: playerSession.gameId,
                    tableId: playerSession.tableId,
                    timestamp,
                    playerCount: state.sessions.find((session) => session.id === playerSession.tableId)?.seatsFilled ?? 0,
                    reason: 'time added',
                    ...(playerSession.profileId ? { profileId: playerSession.profileId } : {}),
                    note: playerSession.profileId
                        ? `${minutes} minutes added for ${playerSession.playerName}`
                        : `${minutes} minutes added for player`
                }
            ]
        }
    };
}
/** @template {import('./managementRecordingTypes.mjs').RecordingState} TState @param {TState} state @param {import('./managementRecordingTypes.mjs').RecordingSession} playerSession @param {number} amount @param {string} note @param {import('./managementRecordingTypes.mjs').SeatClock} dependencies */
export function addPlayerBuyIn(state, playerSession, amount, note, dependencies) {
    if (!Number.isFinite(amount) || amount <= 0)
        return { ok: false, error: 'Enter a buy-in amount.' };
    return {
        ok: true,
        state: {
            ...state,
            buyIns: [
                {
                    id: dependencies.createId(),
                    profileId: playerSession.profileId,
                    playerName: playerSession.playerName,
                    tableId: playerSession.tableId,
                    gameId: playerSession.gameId,
                    amount,
                    timestamp: dependencies.nowIso(),
                    note
                },
                ...state.buyIns
            ],
            playerLedger: [
                {
                    id: dependencies.createId(),
                    type: 'Buy-In',
                    profileId: playerSession.profileId,
                    playerName: playerSession.playerName,
                    tableId: playerSession.tableId,
                    gameId: playerSession.gameId,
                    amount,
                    timestamp: dependencies.nowIso(),
                    note
                },
                ...state.playerLedger
            ]
        }
    };
}
