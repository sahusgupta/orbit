import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';
import { afterEach, describe, expect, it } from 'vitest';

const owner = name => createRequire(path.resolve(`node_modules/${name}/package.json`));
const directories = [];

function fixture() {
  const output = path.resolve('out');
  fs.mkdirSync(output, { recursive: true });
  if (fs.lstatSync(output).isSymbolicLink()) throw new Error('Discovery fixtures require an unlinked output directory.');
  const directory = fs.mkdtempSync(path.join(output, 'tooling-discovery-compat-'));
  directories.push(directory);
  const files = {
    'root.js': '// synthetic root', 'nested/child.js': '// synthetic child', 'nested/index.js': '// synthetic index',
    'directory.js/ignored.txt': 'synthetic directory', 'ios/Orbit/AppDelegate.swift': '// synthetic Swift',
    'ios/Podfile': '# synthetic Podfile', 'ios/Orbit.xcodeproj/project.pbxproj': '// synthetic project',
    'ios/nested/Other.xcodeproj/project.pbxproj': '// synthetic nested project',
    'ios/Pods/Ignore.xcodeproj/project.pbxproj': '// excluded dependency',
    'ios/test/Bad.xcodeproj/project.pbxproj': '// excluded test project'
  };
  for (const [name, content] of Object.entries(files)) {
    const filename = path.join(directory, name);
    fs.mkdirSync(path.dirname(filename), { recursive: true });
    fs.writeFileSync(filename, content);
  }
  return directory;
}

afterEach(() => {
  for (const directory of directories.splice(0)) {
    const output = fs.realpathSync(path.resolve('out'));
    const target = fs.realpathSync(directory);
    const relative = path.relative(output, target);
    if (path.isAbsolute(relative) || relative.startsWith('..') || !relative.startsWith('tooling-discovery-compat-')) {
      throw new Error('Refusing to remove a discovery fixture outside its owned output directory.');
    }
    fs.rmSync(target, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});

// Evaluate only the actual pure declaration, without initializing CLI/auth modules.
function declaration(filename, name, bindings) {
  const source = ts.createSourceFile(filename, fs.readFileSync(filename, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const node = source.statements.find(statement => ts.isFunctionDeclaration(statement) && statement.name?.text === name);
  if (!node) throw new Error(`The characterized tooling function ${name} is unavailable.`);
  return vm.compileFunction(`return (${node.getText(source)});`, Object.keys(bindings), { filename })(...Object.values(bindings));
}

describe('actual tooling discovery dependency compatibility', () => {
  it('preserves Exegesis controller keys, index aliases, directory exclusion and loader failures', () => {
    const directory = fixture();
    const { loadControllersSync } = owner('exegesis')('./lib/controllers/loadControllers.js');
    const controllers = loadControllersSync(directory, '**/*.js', filename => path.relative(directory, filename).replaceAll('\\', '/'));
    expect(controllers).toEqual({
      'root.js': 'root.js', root: 'root.js',
      [path.join('nested', 'child.js')]: 'nested/child.js', [path.join('nested', 'child')]: 'nested/child.js',
      [path.join('nested', 'index.js')]: 'nested/index.js', [path.join('nested', 'index')]: 'nested/index.js',
      nested: 'nested/index.js'
    });
    expect(() => loadControllersSync(directory, 'root.js', () => { throw new Error('synthetic loader failure'); }))
      .toThrow(`Could not load controller '${path.join(directory, 'root.js')}': Error: synthetic loader failure`);
  });

  it.each(['@expo/config-plugins', '@expo/prebuild-config/node_modules/@expo/config-plugins'])
  ('preserves %s actual iOS discovery, native paths and dependency/test exclusions', name => {
    const directory = fixture();
    const paths = owner(name)('./build/ios/Paths.js');
    expect(paths.getAppDelegateFilePath(directory)).toBe(path.join(directory, 'ios/Orbit/AppDelegate.swift'));
    expect(paths.getPodfilePath(directory)).toBe(path.join(directory, 'ios/Podfile'));
    expect(paths.getAllXcodeProjectPaths(directory)).toEqual([
      path.join(directory, 'ios/Orbit.xcodeproj'), path.join(directory, 'ios/nested/Other.xcodeproj')
    ]);
  });

  it.each([
    { patterns: ['dist/**/*', 'electron/**/*', 'package.json', '!out/**', '!release/**', '!node_modules/tesseract.js/**/*'],
      accepted: ['dist/app.js', 'electron/main.cjs', 'package.json'],
      refused: ['out/proof.json', 'release/app.zip', 'node_modules/tesseract.js/index.js', '.hidden', 'unrelated.txt'] },
    { patterns: ['**/*', '!**/*.map', '!**/secret*'], accepted: ['dist/app.js', '.hidden', 'assets/file.png'],
      refused: ['dist/app.js.map', 'nested/secret.json', 'node_modules'] },
    { patterns: ['assets'], accepted: ['assets', 'assets/nested/file.png'], refused: ['unrelated/file.png'] },
    { patterns: ['**/*.@(node|dll)'], accepted: ['lib/addon.node', 'lib/library.dll'], refused: ['lib/file.js'] },
    { patterns: ['src/**/{one,two}.js'], accepted: ['src/nested/one.js', 'src/nested/two.js'], refused: ['src/nested/three.js'] }
  ])('preserves actual builder file selection for $patterns', ({ patterns, accepted, refused }) => {
    const directory = fixture();
    const { FileMatcher } = owner('app-builder-lib')('./out/fileMatcher.js');
    const filter = new FileMatcher(directory, directory, value => value, patterns).createFilter();
    const stat = name => ({ isDirectory: () => ['assets', 'node_modules'].includes(name) });
    for (const name of accepted) expect(filter(path.join(directory, name), stat(name)), name).toBe(true);
    for (const name of refused) expect(filter(path.join(directory, name), stat(name)), name).toBe(false);
    expect(filter(directory, { isDirectory: () => true })).toBe(true);
  });

  it('preserves actual Oclif scoped plugin selection using its named Minimatch API', () => {
    const require = owner('@oclif/core');
    const matching = declaration(require.resolve('./lib/config/plugin-loader.js'), 'findMatchingDependencies', { minimatch_1: require('minimatch') });
    expect(matching({ '@expo/plugin-help': '1', '@expo/plugin-warn': '1', '@oclif/core': '1', other: '1' }, ['@expo/plugin-*', '@oclif/*']))
      .toEqual(['@expo/plugin-help', '@expo/plugin-warn', '@oclif/core']);
    expect(matching({ other: '1' }, ['@expo/plugin-*'])).toEqual([]);
  });

  it('preserves Universal single-architecture allowlist acceptance and rejection', () => {
    const require = owner('@electron/universal');
    const check = declaration(require.resolve('./dist/cjs/asar-utils.js'), 'checkSingleArch', { minimatch_1: require('minimatch') });
    expect(() => check('synthetic.asar', 'nested/addon.node', '*.node')).not.toThrow();
    expect(() => check('synthetic.asar', 'nested/library.dll', '*.@(node|dll)')).not.toThrow();
    expect(() => check('synthetic.asar', 'nested/private.txt', '*.node')).toThrow('not covered by allowList rule');
    expect(() => check('synthetic.asar', 'nested/addon.node', undefined)).toThrow('not covered by allowList rule');
  });

  it('preserves actual Google Gax Rimraf sync/async glob deletion within an owned fixture', async () => {
    const directory = fixture();
    for (const variant of ['async', 'sync']) {
      fs.mkdirSync(path.join(directory, variant));
      fs.writeFileSync(path.join(directory, variant, 'drop.tmp'), 'synthetic removal');
      fs.writeFileSync(path.join(directory, variant, 'keep.txt'), 'synthetic retained');
    }
    const rimraf = owner('google-gax')('rimraf');
    expect(await rimraf.rimraf('async/*.tmp', { glob: { cwd: directory } })).toBe(true);
    expect(rimraf.rimrafSync('sync/*.tmp', { glob: { cwd: directory } })).toBe(true);
    for (const variant of ['async', 'sync']) {
      expect(fs.existsSync(path.join(directory, variant, 'drop.tmp'))).toBe(false);
      expect(fs.readFileSync(path.join(directory, variant, 'keep.txt'), 'utf8')).toBe('synthetic retained');
    }
    expect(fs.existsSync(path.join(directory, 'root.js'))).toBe(true);
  });
});
