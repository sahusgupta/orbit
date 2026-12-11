import { createRecordingState, recordingTimestamp } from './recording-command-state.mjs';
import { createLogicalSeatAllocationState } from '../../../apps/api/src/shared/managementSeatAllocation.mjs';

export { recordingAccess, recordingAccount, recordingKey, recordingOtherKey, recordingExpiredKey, recordingProfileName } from './recording-command-state.mjs';
export const movementTypes = ['waitlist.arrive', 'profile.checkIn', 'player.seat', 'session.time.purchase', 'session.buyIn', 'session.move', 'session.seat.correct'];
export function createMovementState() {
  const state = createRecordingState(), source = state.sessions[0], row = state.playerSessions[0];
  state.sessions = [
    { ...source, label: 'Movement source', maxSeats: 8, seatsFilled: 2 },
    { ...source, id: 'movement-target', label: 'Movement target', physicalTableId: 'movement-physical-target', maxSeats: 8, seatsFilled: 1 },
    { ...source, id: 'movement-third', label: 'Movement third', physicalTableId: 'movement-physical-third', maxSeats: 8, seatsFilled: 0 }
  ];
  state.physicalTables = state.sessions.map(table => ({ id: table.physicalTableId, label: table.label, maxSeats: 8, createdAt: recordingTimestamp }));
  state.playerSessions = [
    { ...row, id: 'movement-peer', profileId: 'recording-profile-11', playerName: 'Synthetic Recording 11', seatNumber: 1 },
    { ...row, id: 'movement-selected' },
    { ...row, id: 'movement-occupant', profileId: 'recording-profile-10', playerName: 'Synthetic Recording 10', tableId: 'movement-target', seatNumber: 2 }
  ];
  delete state.playerSessions[1].seatNumber;
  state.correctionLog = [];
  // Synthetic working-room load is independent from the retained accounting history.
  for (let table = 0; table < 36; table += 1) {
    const tableId = `busy-table-${table}`, physicalTableId = `busy-physical-${table}`;
    state.sessions.push({ ...source, id: tableId, physicalTableId, label: `Synthetic busy table ${table}`, maxSeats: 8, seatsFilled: 6 });
    state.physicalTables.push({ id: physicalTableId, label: `Synthetic busy table ${table}`, maxSeats: 8, createdAt: recordingTimestamp });
    for (let seat = 1; seat <= 6; seat += 1) {
      const profileId = `busy-profile-${table}-${seat}`, playerName = `Synthetic Busy ${table} ${seat}`;
      state.profiles.push({ ...state.profiles[0], id: profileId, name: playerName });
      state.playerSessions.push({ ...row, id: `busy-session-${table}-${seat}`, tableId, profileId, playerName, seatNumber: seat });
    }
  }
  return state;
}
const own = (row, keys) => Object.fromEntries(keys.filter(key => Object.hasOwn(row, key)).map(key => [key, row[key]]));
export const movementSession = row => own(row, ['profileId', 'tableId', 'gameId', 'seatedAt', 'leftAt', 'seatNumber']);
const tableObservation = (state, id) => {
  const raw = state.sessions.find(row => row.id === id);
  if (!raw) return null;
  const allocated = createLogicalSeatAllocationState(state, [id]).sessions.find(row => row.id === id);
  return { ...own(raw, ['gameId', 'status', 'maxSeats']), allocationCapacity: allocated.maxSeats };
};
const base = (state, row, type, operationId) => ({ protocol: 'management-commands-v1', accountKey: state.settings.pilotAccess.licenseId,
  operationId, type, playerSessionId: row.id });
export function movementMove(state, id, targetTableId, operationId) {
  const row = state.playerSessions.find(value => value.id === id);
  const painted = createLogicalSeatAllocationState(state, [row.tableId]).playerSessions.find(value => value.id === id);
  return { ...base(state, row, 'session.move', operationId), targetTableId, preferredSourceSeat: painted.seatNumber,
    precondition: { session: movementSession(row), sourceTable: tableObservation(state, row.tableId), targetTable: tableObservation(state, targetTableId) } };
}
export function movementCorrect(state, id, seatNumber, operationId) {
  const row = state.playerSessions.find(value => value.id === id);
  return { ...base(state, row, 'session.seat.correct', operationId), seatNumber,
    precondition: { session: movementSession(row), table: tableObservation(state, row.tableId) } };
}
