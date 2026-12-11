import { ManagementCommandError, commandRecord } from './protocol';
import { maximumCommandQueueBytes } from './storage';

export const maximumCommandRecoveryFileBytes = 24 * 1024 * 1024;
const format = 'orbit-command-recovery-v1';
const iterations = 600_000;
const encoder = new TextEncoder();
const base64 = (bytes: Uint8Array) => {
  let source = '';
  for (let offset = 0; offset < bytes.length; offset += 8192) source += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  return btoa(source);
};
const decode = (value: unknown, maximum: number) => {
  if (typeof value !== 'string' || value.length > Math.ceil(maximum / 3) * 4 || value.length % 4 !== 0 || /[^A-Za-z0-9+/=]/.test(value)) {
    throw new ManagementCommandError('COMMAND_RECOVERY_INVALID', 'The protected recovery file is invalid or too large.');
  }
  const padding = value.indexOf('=');
  if (padding >= 0 && (padding < value.length - 2 || !/^={1,2}$/.test(value.slice(padding)))) throw new ManagementCommandError('COMMAND_RECOVERY_INVALID', 'The recovery encoding is invalid.');
  let source: string;
  try { source = atob(value); } catch { throw new ManagementCommandError('COMMAND_RECOVERY_INVALID', 'The recovery encoding is invalid.'); }
  if (source.length > maximum) throw new ManagementCommandError('COMMAND_RECOVERY_INVALID', 'The protected recovery file exceeds its byte budget.');
  const bytes = Uint8Array.from(source, (character) => character.charCodeAt(0));
  if (base64(bytes) !== value) throw new ManagementCommandError('COMMAND_RECOVERY_INVALID', 'The recovery encoding is invalid.');
  return bytes;
};
const recoveryKey = async (passphrase: string, salt: Uint8Array, webCrypto: Crypto) => {
  if (passphrase.length < 12 || passphrase.length > 1024) throw new ManagementCommandError('COMMAND_RECOVERY_PASSPHRASE', 'Use a recovery passphrase containing at least 12 characters.');
  const material = await webCrypto.subtle.importKey('raw', encoder.encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  return webCrypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: Uint8Array.from(salt).buffer, iterations }, material,
    { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
};

export async function encryptCommandRecovery(value: unknown, passphrase: string, webCrypto: Crypto = crypto): Promise<string> {
  const source = encoder.encode(JSON.stringify(value));
  if (source.length > maximumCommandQueueBytes) throw new ManagementCommandError('COMMAND_RECOVERY_CAPACITY', 'The protected recovery bundle exceeds 16 MiB. Existing pending work has not been changed.');
  const salt = webCrypto.getRandomValues(new Uint8Array(16));
  const iv = webCrypto.getRandomValues(new Uint8Array(12));
  const key = await recoveryKey(passphrase, salt, webCrypto);
  const encrypted = await webCrypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(format) }, key, source);
  return JSON.stringify({ format, kdf: 'PBKDF2-SHA256', iterations, salt: base64(salt), iv: base64(iv), ciphertext: base64(new Uint8Array(encrypted)) });
}

export async function decryptCommandRecovery(value: string, passphrase: string, webCrypto: Crypto = crypto): Promise<unknown> {
  if (value.length > maximumCommandRecoveryFileBytes || encoder.encode(value).length > maximumCommandRecoveryFileBytes) throw new ManagementCommandError('COMMAND_RECOVERY_CAPACITY', 'This recovery file exceeds the 24 MiB file budget.');
  let packet: unknown;
  try { packet = JSON.parse(value) as unknown; } catch { throw new ManagementCommandError('COMMAND_RECOVERY_INVALID', 'The protected recovery file is not valid JSON.'); }
  if (!commandRecord(packet) || packet.format !== format || packet.kdf !== 'PBKDF2-SHA256' || packet.iterations !== iterations
    || Object.keys(packet).some((key) => !['format', 'kdf', 'iterations', 'salt', 'iv', 'ciphertext'].includes(key))) {
    throw new ManagementCommandError('COMMAND_RECOVERY_INVALID', 'This recovery format is unsupported.');
  }
  const salt = decode(packet.salt, 16); const iv = decode(packet.iv, 12); const ciphertext = decode(packet.ciphertext, maximumCommandQueueBytes + 16);
  if (salt.length !== 16 || iv.length !== 12 || ciphertext.length < 16) throw new ManagementCommandError('COMMAND_RECOVERY_INVALID', 'The protected recovery parameters are invalid.');
  const key = await recoveryKey(passphrase, salt, webCrypto);
  try {
    const source = await webCrypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(format) }, key, ciphertext);
    if (source.byteLength > maximumCommandQueueBytes) throw new Error('Recovery limit exceeded.');
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(source)) as unknown;
  } catch { throw new ManagementCommandError('COMMAND_RECOVERY_UNVERIFIED', 'The recovery file or passphrase could not be verified. Existing pending work has not been changed.'); }
}
