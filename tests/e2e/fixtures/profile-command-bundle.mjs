import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { gzipSync } from 'node:zlib';

export const profileBuildReceiptName = '.orbit-profile-ui-isolated-build.json';

export async function measureProfileBundle(directory, chunkNames) {
  if (!Array.isArray(chunkNames) || chunkNames.length === 0 || chunkNames.length > 100
    || new Set(chunkNames).size !== chunkNames.length) throw new Error('Invalid initial chunk manifest.');
  const root = path.resolve(directory);
  const chunks = [];
  for (const name of chunkNames) {
    const target = typeof name === 'string' ? path.resolve(root, name) : '';
    if (!target.startsWith(root + path.sep) || !name.endsWith('.js')) throw new Error('Invalid initial chunk path.');
    const body = await readFile(target);
    chunks.push({ name, bytes: body.length, gzipBytes: gzipSync(body).length, sha256: createHash('sha256').update(body).digest('hex') });
  }
  const bytes = chunks.reduce((sum, chunk) => sum + chunk.bytes, 0);
  const gzipBytes = chunks.reduce((sum, chunk) => sum + chunk.gzipBytes, 0);
  if (bytes > 620_000 || gzipBytes > 190_000) throw new Error(`Initial bundle budget exceeded: ${bytes}/620000 bytes, ${gzipBytes}/190000 gzip bytes.`);
  return { bytes, gzipBytes, chunks };
}

export async function verifyProfileBuild(directory) {
  const receipt = JSON.parse(await readFile(path.join(directory, profileBuildReceiptName), 'utf8'));
  if (receipt.fixtureMode !== 'true' || receipt.firebaseSync !== 'false'
    || receipt.apiUrl !== 'http://127.0.0.1:4185' || receipt.envDir !== false
    || !Array.isArray(receipt.initialJavaScript?.chunks)) throw new Error('Refusing an unverified profile fixture bundle.');
  const measurement = await measureProfileBundle(directory, receipt.initialJavaScript.chunks.map(chunk => chunk.name));
  if (JSON.stringify(measurement) !== JSON.stringify(receipt.initialJavaScript)) throw new Error('Profile fixture bundle changed after verification.');
  return measurement;
}
