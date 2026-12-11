/** @returns {import('./managementRecordingCommandTypes.mjs').Failure} */
export const conflict = () => ({ ok: false, code: 'COMMAND_ENTITY_CONFLICT' });
/** @returns {import('./managementRecordingCommandTypes.mjs').Failure} */
export const recovery = () => ({ ok: false, code: 'COMMAND_CHECKPOINT_REQUIRED' });
export const id = (value) => typeof value === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(value);
export const date = (value) => typeof value === 'string' && value.length >= 10 && value.length <= 40 && Number.isFinite(Date.parse(value));
export const finite = (value) => typeof value === 'number' && Number.isFinite(value);
export const bindingKeys = ['profileId', 'tableId', 'gameId', 'seatedAt', 'leftAt'];
export const timerKeys = ['timePurchasedMinutes', 'timeRemainingMinutes', 'lastTimeTickAt', 'timeFeeEnabled', 'timeCreditAppliedMinutes'];
export const matches = (canonical, expected, keys) => keys.every((key) => Object.hasOwn(canonical, key) === Object.hasOwn(expected, key) && canonical[key] === expected[key]);
export const unique = (rows, key) => rows.filter((row) => row?.id === key);
export const validSession = (row) => id(row.id) && id(row.tableId) && id(row.gameId) && typeof row.playerName === 'string' && date(row.seatedAt)
  && (!Object.hasOwn(row, 'profileId') || id(row.profileId)) && (!Object.hasOwn(row, 'leftAt') || date(row.leftAt));
export function newIds(before, after, arrays) {
  for (const name of arrays) {
    const prior = new Set(before[name].map((row) => row.id));
    const added = after[name].filter((row) => !prior.has(row.id));
    if (after[name].length - before[name].length !== added.length || added.some((row) => !id(row.id)) || new Set(added.map((row) => row.id)).size !== added.length) return false;
  }
  return true;
}
/** @param {import('./managementRecordingTypes.mjs').RecordingBuyIn} row @returns {import('./managementRecordingCommandTypes.mjs').NewBuyIn} */
export function buyInDto(row) {
  return { id: row.id, ...(row.profileId === undefined ? {} : { profileId: row.profileId }), playerName: row.playerName,
    tableId: row.tableId, gameId: row.gameId, amount: row.amount, timestamp: row.timestamp, note: row.note ?? '' };
}
/** @param {import('./managementClubEntry.mjs').ClubLedgerEntry} row @returns {import('./managementRecordingCommandTypes.mjs').NewBuyInLedger} */
export function buyInLedgerDto(row) {
  return { id: row.id, type: 'Buy-In', ...(row.profileId === undefined ? {} : { profileId: row.profileId }), playerName: row.playerName,
    tableId: row.tableId, gameId: row.gameId, amount: row.amount, timestamp: row.timestamp, note: row.note ?? '' };
}
