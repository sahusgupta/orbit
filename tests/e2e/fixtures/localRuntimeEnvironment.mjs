const runtimeKeys = ['PATH', 'Path', 'SystemRoot', 'ComSpec', 'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA',
  'HOMEDRIVE', 'HOMEPATH', 'SYSTEMDRIVE', 'WINDIR', 'DISPLAY', 'XAUTHORITY', 'CI'];

/** Retain OS runtime paths only; service credentials and process-injection flags never cross the fixture boundary. */
export const localRuntimeEnvironment = (source = process.env) => Object.fromEntries(
  runtimeKeys.filter((key) => source[key] !== undefined).map((key) => [key, source[key]])
);
