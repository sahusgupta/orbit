import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { afterEach, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const { applyToolingCompatibilityPatches: apply, checkToolingCompatibilityPatches: check } = require('./tooling-compatibility-patches.cjs');
const hash = value => createHash('sha256').update(value).digest('hex');
const fixtures = [];

function write(root, relative, value) {
  const filename = path.join(root, relative);
  fs.mkdirSync(path.dirname(filename), { recursive: true });
  fs.writeFileSync(filename, value);
  return filename;
}

function fixture(nested = false) {
  const output = path.resolve('out');
  fs.mkdirSync(output, { recursive: true });
  if (fs.lstatSync(output).isSymbolicLink()) throw new Error('Patch fixtures require an unlinked output directory.');
  const root = fs.mkdtempSync(path.join(output, 'tooling-patch-installer-'));
  fixtures.push(root);
  write(root, 'node_modules/eas-cli/package.json', JSON.stringify({ name: 'eas-cli', version: '23.2.0' }));
  for (const [name, version] of [['tar', '8.1.12'], ['ts-deepmerge', '8.0.0']]) {
    const directory = `${nested ? 'node_modules/eas-cli/' : ''}node_modules/${name}`;
    write(root, `${directory}/package.json`, JSON.stringify({ name, version, main: 'index.js' }));
    write(root, `${directory}/index.js`, 'throw new Error("Dependency source must never execute during patch installation.");\n');
  }
  const patchConfig = { schemaVersion: 1, packageName: 'eas-cli', version: '23.2.0',
    dependencies: { tar: '8.1.12', 'ts-deepmerge': '8.0.0' }, patches: [] };
  for (const name of ['first', 'second']) {
    const input = `const ${name} = oldApi();\n`;
    const outputText = `const ${name} = newApi();\n`;
    write(root, `node_modules/eas-cli/build/${name}.js`, input);
    patchConfig.patches.push({ id: `${name}-migration`, relativePath: `build/${name}.js`,
      inputSha256: hash(input), outputSha256: hash(outputText), replacements: [{ from: 'oldApi()', to: 'newApi()' }] });
  }
  return { root, patchConfig, options: { rootDirectory: root, patchConfig, environment: {} },
    read: name => fs.readFileSync(path.join(root, `node_modules/eas-cli/build/${name}.js`), 'utf8') };
}

afterEach(() => {
  for (const directory of fixtures.splice(0)) {
    const relative = path.relative(fs.realpathSync(path.resolve('out')), fs.realpathSync(directory));
    if (path.isAbsolute(relative) || relative.startsWith('..') || !relative.startsWith('tooling-patch-installer-')) {
      throw new Error('Refusing to remove a patch fixture outside its owned output directory.');
    }
    fs.rmSync(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});

describe('reviewed tooling compatibility patch installer', () => {
  it.each([false, true])('applies exact bytes with %s nested dependency resolution, preserves mode, and is idempotent', nested => {
    const owned = fixture(nested);
    const first = path.join(owned.root, 'node_modules/eas-cli/build/first.js');
    fs.chmodSync(first, 0o640);
    const mode = fs.statSync(first).mode & 0o7777;
    expect(() => check(owned.options)).toThrow('reviewed edits are pending');
    expect(apply(owned.options)).toEqual({ packageName: 'eas-cli', version: '23.2.0', checkedFiles: 2, changedFiles: 2, skipped: false });
    expect(owned.read('first')).toBe('const first = newApi();\n');
    expect(owned.read('second')).toBe('const second = newApi();\n');
    expect(fs.statSync(first).mode & 0o7777).toBe(mode);
    expect(check(owned.options).changedFiles).toBe(0);
    expect(apply(owned.options).changedFiles).toBe(0);
    expect(fs.readdirSync(path.dirname(first)).sort()).toEqual(['first.js', 'second.js']);
  });

  it('validates every file before writing any source or temporary file', () => {
    const owned = fixture();
    write(owned.root, 'node_modules/eas-cli/build/second.js', 'unreviewed bytes\n');
    expect(() => apply(owned.options)).toThrow('unreviewed file bytes');
    expect(owned.read('first')).toBe('const first = oldApi();\n');
    expect(fs.readdirSync(path.join(owned.root, 'node_modules/eas-cli/build')).sort()).toEqual(['first.js', 'second.js']);
  });

  it('accepts only exact reviewed output in a partially applied installation', () => {
    const owned = fixture();
    write(owned.root, 'node_modules/eas-cli/build/first.js', 'const first = newApi();\n');
    expect(() => check(owned.options)).toThrow('reviewed edits are pending');
    expect(apply(owned.options).changedFiles).toBe(1);
    expect(check(owned.options).changedFiles).toBe(0);
    write(owned.root, 'node_modules/eas-cli/build/first.js', 'const first = differentApi();\n');
    expect(() => check(owned.options)).toThrow('unreviewed file bytes');
  });

  it.each(['inputSha256', 'outputSha256', 'literal-count'])('rejects a mismatched %s without partial changes', condition => {
    const owned = fixture();
    const patch = owned.patchConfig.patches[1];
    if (condition === 'literal-count') patch.replacements[0].from = 'notPresent()';
    else patch[condition] = '0'.repeat(64);
    expect(() => apply(owned.options)).toThrow(/unreviewed file bytes|edited bytes differ|literal edit count differs/);
    expect(owned.read('first')).toContain('oldApi()');
    expect(owned.read('second')).toContain('oldApi()');
  });

  it('requires each literal exactly once and treats replacement dollar syntax literally', () => {
    const owned = fixture();
    const patch = owned.patchConfig.patches[1];
    patch.replacements[0].to = 'newApi("$&")';
    patch.outputSha256 = hash('const second = newApi("$&");\n');
    expect(apply(owned.options).changedFiles).toBe(2);
    expect(owned.read('second')).toBe('const second = newApi("$&");\n');
    const duplicate = fixture();
    const text = 'oldApi(); oldApi();\n';
    write(duplicate.root, 'node_modules/eas-cli/build/second.js', text);
    duplicate.patchConfig.patches[1].inputSha256 = hash(text);
    expect(() => apply(duplicate.options)).toThrow('literal edit count differs');
    expect(duplicate.read('first')).toContain('oldApi()');
  });

  it.each(['package-version', 'package-name', 'tar-version', 'merge-name'])('rejects %s before any writes even when dev is omitted', condition => {
    const owned = fixture();
    const relative = condition.startsWith('package') ? 'node_modules/eas-cli/package.json'
      : condition === 'tar-version' ? 'node_modules/tar/package.json' : 'node_modules/ts-deepmerge/package.json';
    const filename = path.join(owned.root, relative);
    const manifest = JSON.parse(fs.readFileSync(filename, 'utf8'));
    if (condition.endsWith('name')) manifest.name = 'unreviewed';
    else manifest.version = '0.0.0';
    fs.writeFileSync(filename, JSON.stringify(manifest));
    expect(() => apply({ ...owned.options, environment: { npm_config_omit: 'dev' } })).toThrow('identity/version differs');
    expect(owned.read('first')).toContain('oldApi()');
  });

  it.each(['../escape.js', 'build/../escape.js', 'build\\first.js', 'C:/escape.js', '/escape.js', 'build/first.json'])
  ('refuses unsafe patch path %s before writes', relativePath => {
    const owned = fixture();
    owned.patchConfig.patches[1].relativePath = relativePath;
    expect(() => apply(owned.options)).toThrow('unsafe or duplicate build path');
    expect(owned.read('first')).toContain('oldApi()');
  });

  it('refuses linked build directories and linked resolved dependency roots', () => {
    for (const kind of ['build', 'dependency']) {
      const owned = fixture();
      const target = path.join(owned.root, 'owned-link-target');
      fs.mkdirSync(target);
      const link = path.join(owned.root, kind === 'build' ? 'node_modules/eas-cli/build/linked' : 'node_modules/eas-cli/node_modules/tar');
      if (kind === 'build') {
        write(target, 'second.js', owned.read('second'));
        owned.patchConfig.patches[1].relativePath = 'build/linked/second.js';
      } else {
        write(target, 'package.json', JSON.stringify({ name: 'tar', version: '8.1.12', main: 'index.js' }));
        write(target, 'index.js', '// synthetic dependency');
        fs.mkdirSync(path.dirname(link), { recursive: true });
      }
      fs.symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');
      try {
        expect(() => apply(owned.options)).toThrow(/linked path refused|outside the physical repository dependency boundary/);
        expect(owned.read('first')).toContain('oldApi()');
      } finally { fs.unlinkSync(link); }
    }
  });

  it('skips only absent EAS with an explicit npm dev omission, never NODE_ENV alone', () => {
    const owned = fixture();
    const absentRoot = path.join(owned.root, 'absent-install');
    fs.mkdirSync(absentRoot);
    const options = { ...owned.options, rootDirectory: absentRoot };
    expect(() => apply(options)).toThrow('eas-cli is absent');
    expect(() => apply({ ...options, environment: { NODE_ENV: 'production' } })).toThrow('eas-cli is absent');
    expect(() => check({ ...options, environment: { npm_config_omit: 'optional' } })).toThrow('eas-cli is absent');
    for (const environment of [{ npm_config_omit: 'dev optional' }, { NPM_CONFIG_OMIT: 'dev' }]) {
      expect(apply({ ...options, environment })).toEqual({ packageName: 'eas-cli', version: '23.2.0', checkedFiles: 0, changedFiles: 0, skipped: true });
      expect(check({ ...options, environment }).skipped).toBe(true);
    }
  });

  it('refuses duplicated descriptors and unknown configuration fields', () => {
    const owned = fixture();
    owned.patchConfig.patches.push(structuredClone(owned.patchConfig.patches[0]));
    expect(() => apply(owned.options)).toThrow('duplicate patch ID');
    owned.patchConfig.patches.pop();
    owned.patchConfig.unreviewed = true;
    expect(() => apply(owned.options)).toThrow('invalid configuration');
    expect(owned.read('first')).toContain('oldApi()');
  });
});
