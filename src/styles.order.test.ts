import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const stylesheetEntry = fileURLToPath(new URL('./styles.css', import.meta.url));
// Characterize player-detail layering and compact recovery access without changing earlier cascades.
const openedPlayerDetailsCascadeSha256 = 'ad380f2eda1fa74bd05c26780ac9cf7aa8cc9ccfca894514970166b2f0543a57';
const compactNavigationCascadeSha256 = '3412700d7476417d95925704095a5b7eb34cd5ddb230db380c63bef577b57ed4';
const normalizedCascadeSha256 = '0da391eae01e32ad66128370e2de0a7f3f8dd316e21a84bc9d1957b2242d1d5c';
const priorPendingCascadeSha256 = '94a5e4d6b2d388fead9387a6863ecdfd37d4d12680f6c09e213d3057b474a9d8';
const previousCascadeSha256 = 'e498dd332a0e9a201f7d27efefae03445b8d5d52f49dc09bae5c46db712d9c6d';
const openedPlayerDetailsControls = '/* Only opened player details cross the table header; higher-priority dialogs keep their layers. */\n'
  + '.table-view-shell .table-view-poker-table { z-index: auto; }\n'
  + '.table-view-shell .poker-seat-card.open { z-index: 46; }\n\n';
const compactNavigationControls = '\n/* Pending work remains reviewable when desktop navigation becomes a narrow rail. */\n'
  + '@media (min-width: 901px) {\n'
  + '  .sidebar-collapsed .orbit-sidebar-footer { gap: 6px; padding-inline: 0; }\n'
  + '  .sidebar-collapsed .orbit-sidebar-footer > :not(.orbit-sync-state) { display: none; }\n'
  + '  .sidebar-collapsed .orbit-sidebar-footer .orbit-sync-state { align-items: center; flex-direction: column; min-width: 0; text-align: center; }\n'
  + '  .sidebar-collapsed .orbit-sidebar-footer .orbit-sync-state span { max-width: 100%; overflow-wrap: anywhere; }\n'
  + '  .sidebar-collapsed .orbit-sidebar-footer .orbit-sync-state button { max-width: 100%; padding-inline: 0; }\n'
  + '}\n\n'
  + '@media (min-width: 901px) and (max-width: 1120px) {\n'
  + '  .orbit-sidebar-footer { gap: 6px; padding-inline: 0; }\n'
  + '  .orbit-sidebar-footer > :not(.orbit-sync-state) { display: none; }\n'
  + '  .orbit-sidebar-footer .orbit-sync-state { align-items: center; flex-direction: column; min-width: 0; text-align: center; }\n'
  + '  .orbit-sidebar-footer .orbit-sync-state span { max-width: 100%; overflow-wrap: anywhere; }\n'
  + '  .orbit-sidebar-footer .orbit-sync-state button { max-width: 100%; padding-inline: 0; }\n'
  + '}\n';
const collapsedNavigationSelectors = '.sidebar-collapsed .orbit-sidebar-brand span, .sidebar-collapsed .orbit-command-trigger span, .sidebar-collapsed .orbit-command-trigger kbd, .sidebar-collapsed .orbit-sidebar-nav span';
const denseNavigationSelectors = '  .orbit-sidebar-brand span,\n  .orbit-command-trigger span,\n  .orbit-command-trigger kbd,\n  .orbit-sidebar-nav span';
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

    expect(digest).toBe(openedPlayerDetailsCascadeSha256);
    expect(flattened.split(openedPlayerDetailsControls)).toHaveLength(2);
    const compactNavigationCascade = flattened.replace(openedPlayerDetailsControls, '');
    expect(createHash('sha256').update(compactNavigationCascade).digest('hex')).toBe(compactNavigationCascadeSha256);
    expect(flattened).toContain(immersiveTableControls);
    expect(flattened.indexOf(immersiveTableControls)).toBe(flattened.lastIndexOf(immersiveTableControls));
    expect(flattened.split(compactNavigationControls)).toHaveLength(2);
    const collapsedHiddenSelectors = `${collapsedNavigationSelectors} { display: none; }\n`;
    const denseHiddenSelectors = `${denseNavigationSelectors} { display: none; }\n`;
    expect(flattened.split(collapsedHiddenSelectors)).toHaveLength(2);
    expect(flattened.split(denseHiddenSelectors)).toHaveLength(2);
    const characterized = compactNavigationCascade.replace(compactNavigationControls, '')
      .replace(collapsedHiddenSelectors, `${collapsedNavigationSelectors}, .sidebar-collapsed .orbit-sidebar-footer { display: none; }\n`)
      .replace(denseHiddenSelectors, `${denseNavigationSelectors},\n  .orbit-sidebar-footer { display: none; }\n`);
    expect(createHash('sha256').update(characterized).digest('hex')).toBe(normalizedCascadeSha256);
    expect(createHash('sha256').update(characterized.replace(immersiveTableControls, '')).digest('hex')).toBe(priorPendingCascadeSha256);
    const currentPendingControls = flattenLocalImports(resolve(dirname(stylesheetEntry), 'styles/300-management-sync.css'));
    expect(flattened.endsWith(currentPendingControls)).toBe(true);
    expect(currentPendingControls.split(compactNavigationControls)).toHaveLength(2);
    const pendingControls = currentPendingControls.replace(compactNavigationControls, '');
    expect(characterized.endsWith(pendingControls)).toBe(true);
    expect(createHash('sha256').update(characterized.slice(0, -pendingControls.length)).digest('hex')).toBe(previousCascadeSha256);
  });
});
