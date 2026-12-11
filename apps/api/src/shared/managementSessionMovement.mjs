import { getAvailableSeatNumber, syncSessionSeatCount } from './managementSeating.mjs';
/** @param {Record<string,string>|undefined} edits @param {string} key @param {()=>string} nowIso */
const markManualEdit = (edits, key, nowIso) => ({ ...(edits ?? {}), [key]: nowIso() });
/** @template {{correctionLog:import("./managementSessionMovement.mjs").MovementCorrection[]}} TState @param {TState} state @param {string} entity @param {string} field @param {string} note @param {import("./managementRecordingTypes.mjs").SeatClock} dependencies */
const withCorrectionLog = (state, entity, field, note, dependencies) => ({
    ...state,
    correctionLog: [
        {
            id: dependencies.createId(),
            entity,
            field,
            note,
            timestamp: dependencies.nowIso()
        },
        ...state.correctionLog
    ].slice(0, 50)
});
/** @template {import("./managementSessionMovement.mjs").MovementState} TState @param {TState} state @param {import("./managementRecordingTypes.mjs").RecordingSession} playerSession @param {string} targetTableId @param {import("./managementRecordingTypes.mjs").SeatClock} dependencies @returns {import("./managementSessionMovement.mjs").MovementResult<TState>} */
export function movePlayerToTable(state, playerSession, targetTableId, dependencies) {
    if (playerSession.tableId === targetTableId)
        return { ok: false, reason: 'same-table' };
    const sourceTable = state.sessions.find((session) => session.id === playerSession.tableId);
    const targetTable = state.sessions.find((session) => session.id === targetTableId);
    if (!targetTable)
        return { ok: false, reason: 'missing-target' };
    const targetSeatNumber = getAvailableSeatNumber(state, targetTable, playerSession.seatNumber) ??
        getAvailableSeatNumber(state, targetTable);
    if (!targetSeatNumber) {
        return { ok: false, reason: 'full-target', error: 'No open seats on the target table.' };
    }
    /** @type {import("./managementSessionMovement.mjs").MovedState<TState>} */
    const movedState = {
        ...state,
        playerSessions: state.playerSessions.map((session) => session.id === playerSession.id
            ? {
                ...session,
                tableId: targetTableId,
                seatNumber: targetSeatNumber,
                manualEdits: markManualEdit(markManualEdit(session.manualEdits, 'tableId', dependencies.nowIso), 'seatNumber', dependencies.nowIso)
            }
            : session),
        tableEvents: [
            ...state.tableEvents,
            {
                id: dependencies.createId(),
                type: 'Merged',
                gameId: targetTable.gameId,
                tableId: targetTable.id,
                timestamp: dependencies.nowIso(),
                playerCount: targetTable.seatsFilled + 1,
                reason: 'player moved',
                ...(playerSession.profileId ? { profileId: playerSession.profileId } : {}),
                note: `${playerSession.profileId ? playerSession.playerName : 'Player'} moved from ${sourceTable?.label ?? 'unknown table'} to ${targetTable.label}`
            }
        ]
    };
    return {
        ok: true,
        state: syncSessionSeatCount(syncSessionSeatCount(movedState, playerSession.tableId), targetTableId),
        sourceTableId: playerSession.tableId,
        targetTableId,
        seatNumber: targetSeatNumber
    };
}
/** @template {import("./managementSessionMovement.mjs").SessionCorrectionState} TState @param {TState} state @param {string} sessionId @param {Partial<import("./managementRecordingTypes.mjs").RecordingSession>} patch @param {string} editKey @param {import("./managementRecordingTypes.mjs").SeatClock} dependencies @returns {import("./managementSessionMovement.mjs").CorrectedState<TState>} */
export function correctPlayerSession(state, sessionId, patch, editKey, dependencies) {
    return withCorrectionLog({
        ...state,
        playerSessions: state.playerSessions.map((session) => session.id === sessionId
            ? { ...session, ...patch, manualEdits: markManualEdit(session.manualEdits, editKey, dependencies.nowIso) }
            : session)
    }, sessionId, editKey, 'Player session corrected', dependencies);
}
/** @param {Pick<import("./managementSessionMovement.mjs").MovementState,"sessions"|"playerSessions">} state @param {import("./managementRecordingTypes.mjs").RecordingSession} playerSession @param {number} seatNumber @returns {string|null} */
export function getPlayerSeatChangeError(state, playerSession, seatNumber) {
    const table = state.sessions.find((session) => session.id === playerSession.tableId);
    if (!table || !Number.isInteger(seatNumber) || seatNumber < 1 || seatNumber > table.maxSeats) {
        return 'Choose a valid seat number.';
    }
    const occupied = state.playerSessions.some((session) => session.id !== playerSession.id &&
        session.tableId === playerSession.tableId &&
        !session.leftAt &&
        session.seatNumber === seatNumber);
    return occupied ? `Seat ${seatNumber} is already occupied.` : null;
}
/** @template {import("./managementSessionMovement.mjs").SessionCorrectionState & Pick<import("./managementSessionMovement.mjs").MovementState,"sessions">} TState @param {TState} state @param {import("./managementRecordingTypes.mjs").RecordingSession} playerSession @param {number} seatNumber @param {import("./managementRecordingTypes.mjs").SeatClock} dependencies @returns {{ok:true,state:import("./managementSessionMovement.mjs").CorrectedState<TState>}|{ok:false,error?:string}} */
export function changePlayerSeat(state, playerSession, seatNumber, dependencies) {
    const error = getPlayerSeatChangeError(state, playerSession, seatNumber);
    if (error)
        return { ok: false, error };
    return {
        ok: true,
        state: correctPlayerSession(state, playerSession.id, { seatNumber }, 'seatNumber', dependencies)
    };
}
