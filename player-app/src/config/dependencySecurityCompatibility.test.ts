import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, join, relative, resolve, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

const playerRequire = createRequire(new URL('../../package.json', import.meta.url));
const cssSelect = playerRequire('css-select') as typeof import('css-select');
const cssWhat = playerRequire('css-what') as typeof import('css-what');
const { Element } = playerRequire('domhandler') as typeof import('domhandler');
const { appendChild } = playerRequire('domutils') as typeof import('domutils');
const nativeFileGlob = playerRequire('tinyglobby') as typeof import('tinyglobby');
const fingerprintPath = playerRequire('@expo/fingerprint/build/utils/Path.js') as typeof import('@expo/fingerprint/build/utils/Path');

function svgFixture() {
  const document = new Element('svg', { viewBox: '0 0 100 100' });
  const group = new Element('g', { class: 'room:main' });
  const seated = new Element('path', { id: 'seated', class: 'active', fill: '#ffffff', 'data-state': 'open' });
  const waiting = new Element('path', { id: 'waiting', class: 'waiting', fill: '#000000' });
  appendChild(document, group);
  appendChild(group, seated);
  appendChild(group, waiting);
  return { document, group, seated, waiting };
}

describe('Player dependency security compatibility', () => {
  it('preserves css-select SVG selector results through the patched parser', () => {
    const { document, group, seated, waiting } = svgFixture();
    const cases = [
      { selector: '#seated', expected: [seated] },
      { selector: 'g.room\\:main > path.active[data-state="open"]', expected: [seated] },
      { selector: 'path.active + path.waiting', expected: [waiting] },
      { selector: 'path:nth-child(2)', expected: [waiting] },
      { selector: 'path:is(.active, .waiting):not([fill="#000000"])', expected: [seated] },
      { selector: 'g:has(path.active)', expected: [group] },
      { selector: 'path.missing', expected: [] }
    ];
    for (const { selector, expected } of cases) {
      expect(cssSelect.default(selector, document, { xmlMode: true }), selector).toEqual(expected);
      const parsed = cssWhat.parse(selector);
      // css-select compiles parsed selectors in place; serialize the public parser result first.
      const serialized = cssWhat.stringify(parsed);
      expect(cssSelect.default(parsed, document, { xmlMode: true }), selector).toEqual(expected);
      expect(cssSelect.default(serialized, document, { xmlMode: true }), selector).toEqual(expected);
    }
  });

  it('retains selector failure behavior for malformed input and unsupported pseudo-classes', () => {
    const { document } = svgFixture();
    expect(() => cssWhat.parse('path[')).toThrow();
    expect(() => cssSelect.default('path[', document, { xmlMode: true })).toThrow();
    expect(() => cssSelect.default('path:orbit-unsupported', document, { xmlMode: true })).toThrow(/Unknown pseudo-class/);
  });

  it('preserves Expo fingerprint ignore ordering, parent paths and directory pruning', () => {
    const matchers = fingerprintPath.buildPathMatchObjects(['**/node_modules/**', 'build/**', '!build/keep/**']);
    expect(fingerprintPath.isIgnoredPathWithMatchObjects('node_modules/expo/AppEntry.js', matchers)).toBe(true);
    expect(fingerprintPath.isIgnoredPathWithMatchObjects('../node_modules/expo/AppEntry.js', matchers)).toBe(true);
    expect(fingerprintPath.isIgnoredPathWithMatchObjects('build/remove/file.js', matchers)).toBe(true);
    expect(fingerprintPath.isIgnoredPathWithMatchObjects('build/keep/file.js', matchers)).toBe(false);
    expect(fingerprintPath.isIgnoredPathWithMatchObjects('src/PlayerApp.tsx', matchers)).toBe(false);
    fingerprintPath.appendIgnorePath(matchers, 'generated/**');
    expect(fingerprintPath.isIgnoredPathWithMatchObjects('generated/model.ts', matchers)).toBe(true);
    const directories = fingerprintPath.buildDirMatchObjects(matchers);
    expect(fingerprintPath.isIgnoredPathWithMatchObjects('node_modules', directories)).toBe(true);
    expect(fingerprintPath.isIgnoredPathWithMatchObjects('build', directories)).toBe(false);
  });

  it('preserves Expo native file discovery, brace patterns and no-match behavior', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'orbit-player-dependencies-'));
    try {
      for (const name of ['ios/App', 'src', 'build', 'node_modules/package']) mkdirSync(join(directory, name), { recursive: true });
      for (const name of ['.gitignore', 'ios/App/.gitignore', 'build/.gitignore', 'node_modules/package/.gitignore', 'src/App.tsx', 'src/model.ts']) {
        writeFileSync(join(directory, name), 'synthetic dependency compatibility fixture');
      }
      const options = { cwd: directory, absolute: true, dot: true, onlyFiles: true, ignore: ['node_modules/**', 'build/**'] };
      const normalize = (files: string[]) => files.map((file) => relative(directory, file).split(sep).join('/')).sort();
      expect(normalize(await nativeFileGlob.glob('**/.gitignore', options))).toEqual(['.gitignore', 'ios/App/.gitignore']);
      expect(normalize(nativeFileGlob.globSync('src/*.{ts,tsx}', options))).toEqual(['src/App.tsx', 'src/model.ts']);
      expect(await nativeFileGlob.glob('missing/**/*.ts', options)).toEqual([]);
    } finally {
      const target = resolve(directory);
      if (!target.startsWith(resolve(tmpdir()) + sep) || !basename(target).startsWith('orbit-player-dependencies-')) throw new Error('Unexpected dependency fixture cleanup target.');
      rmSync(target, { recursive: true, force: true });
    }
  });
});
