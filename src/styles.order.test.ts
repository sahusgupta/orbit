import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const stylesheetEntry = fileURLToPath(new URL('./styles.css', import.meta.url));
// Add the three Table-view rules while retaining both earlier characterized cascades.
const normalizedCascadeSha256 = '0da391eae01e32ad66128370e2de0a7f3f8dd316e21a84bc9d1957b2242d1d5c';
const priorPendingCascadeSha256 = '94a5e4d6b2d388fead9387a6863ecdfd37d4d12680f6c09e213d3057b474a9d8';
const previousCascadeSha256 = 'e498dd332a0e9a201f7d27efefae03445b8d5d52f49dc09bae5c46db712d9c6d';
const immersiveTableControls = '.table-view-shell .table-view-identity > .orbit-sync-state { grid-column: 1 / -1; gap: 6px; min-width: 0; }\n'
  + '.table-view-shell .orbit-sync-state span { color: #cbd5e1; font-family: inherit; font-size: .7rem; font-weight: 500; overflow: hidden; text-overflow: ellipsis; text-transform: none; white-space: nowrap; }\n'
  + '.table-view-shell .orbit-sync-state i, .table-view-shell .orbit-sync-state button { flex-shrink: 0; }\n';
const localImportPattern = /^@import ['"](.+\.css)['"];\r?\n/gm;

function flattenLocalImports(path: string, ancestors: string[] = []): string {
  if (ancestors.includes(path)) {
    throw new Error(`Circular stylesheet import: ${[...ancestors, path].join(' -> ')}`);
  }

  const source = readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
  return source.replace(localImportPattern, (_statement, relativePath: string) =>
    flattenLocalImports(resolve(dirname(path), relativePath), [...ancestors, path])
  );
}

describe('management stylesheet cascade', () => {
  it('preserves the characterized ordered source cascade byte-for-byte', () => {
    const flattened = flattenLocalImports(stylesheetEntry);
    const digest = createHash('sha256').update(flattened).digest('hex');

    expect(digest).toBe(normalizedCascadeSha256);
    expect(flattened).toContain(immersiveTableControls);
    expect(flattened.indexOf(immersiveTableControls)).toBe(flattened.lastIndexOf(immersiveTableControls));
    expect(createHash('sha256').update(flattened.replace(immersiveTableControls, '')).digest('hex')).toBe(priorPendingCascadeSha256);
    const pendingControls = flattenLocalImports(resolve(dirname(stylesheetEntry), 'styles/300-management-sync.css'));
    expect(flattened.endsWith(pendingControls)).toBe(true);
    expect(createHash('sha256').update(flattened.slice(0, -pendingControls.length)).digest('hex')).toBe(previousCascadeSha256);
  });
});
