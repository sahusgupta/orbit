const { sanitizeAccountKey } = require('../orbitCore');

const managementProtocol = 'management-commands-v1';
const knownManagementCommandTypes = Object.freeze(['waitlist.arrive', 'profile.checkIn', 'player.seat', 'session.time.purchase', 'session.buyIn', 'session.move', 'session.seat.correct']);
const recordingCommandFlags = Object.freeze({
  'player.seat': 'ORBIT_MANAGEMENT_PLAYER_SEAT_ACCOUNTS',
  'session.time.purchase': 'ORBIT_MANAGEMENT_TIME_PURCHASE_ACCOUNTS',
  'session.buyIn': 'ORBIT_MANAGEMENT_BUY_IN_ACCOUNTS',
  'session.move': 'ORBIT_MANAGEMENT_SESSION_MOVE_ACCOUNTS',
  'session.seat.correct': 'ORBIT_MANAGEMENT_SEAT_CORRECTION_ACCOUNTS'
});
const managementLimits = Object.freeze({
  protocol: managementProtocol, maximumCommandBytes: 16_384, maximumEventBytes: 8_192,
  maximumPageBytes: 262_144, maximumPageEvents: 50, maximumCursorLag: 500,
  changeRetentionMs: 30 * 24 * 60 * 60 * 1000
});
function commandsEnabled(accountKey, environment = process.env) {
  return Boolean(accountKey) && String(environment.ORBIT_MANAGEMENT_COMMANDS_ACCOUNTS || '').split(',')
    .map((value) => value.trim()).filter((value) => value && value === sanitizeAccountKey(value)).includes(accountKey);
}
function profileCheckInEnabled(accountKey, environment = process.env) {
  return commandsEnabled(accountKey, environment) && String(environment.ORBIT_MANAGEMENT_PROFILE_CHECK_IN_ACCOUNTS || '').split(',')
    .map((value) => value.trim()).filter((value) => value && value === sanitizeAccountKey(value)).includes(accountKey);
}
function recordingCommandEnabled(accountKey, type, environment = process.env) {
  const flag = Object.hasOwn(recordingCommandFlags, type) ? recordingCommandFlags[type] : undefined;
  return Boolean(flag) && commandsEnabled(accountKey, environment) && String(environment[flag] || '').split(',')
    .map((value) => value.trim()).filter((value) => value && value === sanitizeAccountKey(value)).includes(accountKey);
}
function parseSupportedCommandTypes(value, defaults) {
  if (value === undefined) return [...defaults];
  if (typeof value !== 'string' || Buffer.byteLength(value, 'utf8') > 128 || !value.length) {
    throw Object.assign(new Error('A bounded list of supported command types is required.'), {
      name: 'ManagementCommandError', status: 400, code: 'MANAGEMENT_COMMAND_TYPES_INVALID'
    });
  }
  const types = [...new Set(value.split(','))];
  if (types.some((type) => !knownManagementCommandTypes.includes(type))) {
    throw Object.assign(new Error('An unsupported command type was requested.'), {
      name: 'ManagementCommandError', status: 400, code: 'MANAGEMENT_COMMAND_TYPES_INVALID'
    });
  }
  return types;
}
/** @param {readonly string[]} [supportedTypes] */
function commandCapabilities(accountKey, environment = process.env, supportedTypes = ['waitlist.arrive', 'profile.checkIn']) {
  const enabled = commandsEnabled(accountKey, environment);
  const descriptors = {
    'waitlist.arrive': { enabled, onlineOnly: false },
    'profile.checkIn': { enabled: profileCheckInEnabled(accountKey, environment), onlineOnly: true },
    ...Object.fromEntries(Object.keys(recordingCommandFlags).map((type) => [type, { enabled: recordingCommandEnabled(accountKey, type, environment), onlineOnly: true }]))
  };
  return { enabled, ...managementLimits, types: Object.fromEntries(supportedTypes.map((type) => [type, descriptors[type]])) };
}
function assertManagementProtocol(header, options) {
  if (options.externalManagementWrite && header?.managementWriteProtocol
    && options.managementProtocol !== header.managementWriteProtocol) {
    throw Object.assign(new Error('This venue requires a compatible management command client.'), { code: 'MANAGEMENT_PROTOCOL_REQUIRED' });
  }
}
module.exports = { managementProtocol, managementLimits, commandsEnabled, profileCheckInEnabled, recordingCommandEnabled,
  commandCapabilities, knownManagementCommandTypes, parseSupportedCommandTypes, assertManagementProtocol };
