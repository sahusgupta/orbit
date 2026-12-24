import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import Module, { createRequire } from 'node:module';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { finished } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';
import zlib from 'node:zlib';
import { describe, expect, it } from 'vitest';

const eas = createRequire(path.resolve('node_modules/eas-cli/package.json'));
const builder = createRequire(path.resolve('node_modules/app-builder-lib/package.json'));
const firebase = createRequire(path.resolve('node_modules/firebase-tools/package.json'));
const native = createRequire(path.resolve('node_modules/node-gyp/package.json'));
const tar = eas('tar');
const tarMajor = Number(eas('tar/package.json').version.split('.')[0]);
const JSZip = eas('jszip');
const builderUtilities = builder('builder-util');
const nativeInstall = native('./lib/install.js');
const easDependencies = {
  tslib: eas('tslib'), chalk: eas('chalk'), 'fs-extra': eas('fs-extra'), path,
  tar, uuid: eas('uuid'), 'stream/promises': eas('stream/promises'), 'fast-glob': eas('fast-glob')
};
const firebaseDependencies = {
  archiver: firebase('archiver'), '../../error': firebase('./lib/error.js'),
  '../../fsAsync': firebase('./lib/fsAsync.js'), '../../apphosting/constants': firebase('./lib/apphosting/constants.js')
};

function ownedFixture() {
  const output = path.resolve('out');
  fs.mkdirSync(output, { recursive: true });
  if (fs.lstatSync(output).isSymbolicLink()) throw Error('Archive characterization requires physical output.');
  const directory = fs.mkdtempSync(path.join(output, 'tooling-archive-'));
  return { directory, cleanup() {
    const physical = fs.realpathSync(directory);
    const relative = path.relative(fs.realpathSync(output), physical);
    if (path.isAbsolute(relative) || relative.startsWith('..') || !relative.startsWith('tooling-archive-')) {
      throw Error('Refusing to remove an archive fixture outside its owned output directory.');
    }
    fs.rmSync(physical, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  } };
}

function loadActual(filename, replacements, strict = false) {
  const loaded = new Module(filename);
  loaded.filename = filename;
  loaded.paths = Module._nodeModulePaths(path.dirname(filename));
  const original = createRequire(filename);
  loaded.require = specifier => {
    if (Object.hasOwn(replacements, specifier)) return replacements[specifier];
    if (strict) throw Error(`Unexpected dependency in isolated archive caller: ${specifier}`);
    return original(specifier);
  };
  // Execute the installed caller unchanged. Only external effects are replaced.
  loaded._compile(fs.readFileSync(filename, 'utf8'), filename);
  return loaded.exports;
}

function loadEas(relative, temporaryDirectory, overrides = {}) {
  const spinner = { start() { return this; }, succeed() {}, fail() {}, isSpinning: false };
  return loadActual(eas.resolve(`./${relative}`), {
    ...easDependencies,
    '../../log': { __esModule: true, default: { addNewLineIfNone() {}, warn() {}, log() {} }, isDebug: false },
    '../../ora': { ora: () => spinner }, '../../prompts': {},
    '../../utils/files': { formatBytes: String },
    '../../utils/paths': { getTmpDirectory: () => temporaryDirectory },
    '../../utils/timer': { startTimer() {}, endTimer: () => 0, formatMilliseconds: String },
    './utils': { printDirectory: String },
    '../../fetch': { __esModule: true, default: eas('node-fetch') },
    '../../onboarding/installDependencies': {}, '../../onboarding/runCommand': {}, '../../utils/expoCli': {},
    ...overrides
  }, true);
}

function writeProject(directory) {
  fs.mkdirSync(path.join(directory, 'nested'), { recursive: true });
  fs.writeFileSync(path.join(directory, 'keep.txt'), 'complete synthetic content');
  fs.writeFileSync(path.join(directory, 'nested/deep.txt'), 'complete nested content');
  fs.writeFileSync(path.join(directory, 'skip.txt'), 'excluded from glob only');
}

function loadFirebase(temporaryDirectory, warnings = []) {
  let next = 0;
  return loadActual(firebase.resolve('./lib/deploy/apphosting/util.js'), {
    ...firebaseDependencies,
    tmp: { fileSync({ postfix }) {
      const name = path.join(temporaryDirectory, `firebase-${next++}${postfix}`);
      fs.writeFileSync(name, '');
      return { name };
    } },
    '../../logger': { logger: { warn: message => warnings.push(message) } },
    '../../gcp/storage': { uploadObject() { throw Error('Hosted uploads are forbidden in archive characterization.'); } },
    '../../utils': { logLabeledWarning: (_label, message) => warnings.push(message) }
  });
}

describe('actual EAS archive callers', () => {
  it('preserves complete nested archives, metadata, Windows directory modes and clone cleanup', async () => {
    const fixture = ownedFixture();
    try {
      let directoryHooks = 0;
      const observedTar = { ...tar, async create(options, files) {
        // Exercise the actual installed permission callback against a read-only directory.
        const probe = { type: 'Directory', mode: 0o555, stat: { mode: 0o555 } };
        options.onWriteEntry(probe);
        expect(tarMajor >= 8 ? probe.mode : probe.stat.mode).toBe(0o755);
        return tar.create({ ...options, onWriteEntry(entry) {
          options.onWriteEntry(entry);
          if (entry.type === 'Directory') {
            directoryHooks += 1;
            expect((tarMajor >= 8 ? entry.mode : entry.stat.mode) & 0o200).toBe(0o200);
          }
        } }, files);
      } };
      const caller = loadEas('build/build/utils/repository.js', fixture.directory, { tar: observedTar });
      const archive = await caller.makeProjectTarballAsync({ async makeShallowCopyAsync(destination) {
        writeProject(destination);
        fs.mkdirSync(path.join(destination, '.git'));
        fs.writeFileSync(path.join(destination, '.git/config'), 'synthetic git metadata');
      } });
      expect(directoryHooks).toBeGreaterThan(1);
      expect(archive.size).toBeGreaterThan(100);
      const extracted = path.join(fixture.directory, 'extracted');
      fs.mkdirSync(extracted);
      await tar.extract({ file: archive.path, cwd: extracted, strip: 1 });
      expect(fs.readFileSync(path.join(extracted, 'keep.txt'), 'utf8')).toBe('complete synthetic content');
      expect(fs.readFileSync(path.join(extracted, 'nested/deep.txt'), 'utf8')).toBe('complete nested content');
      expect(fs.readFileSync(path.join(extracted, '.git/config'), 'utf8')).toBe('synthetic git metadata');
      const metadata = await caller.makeProjectMetadataFileAsync(archive.path);
      expect(JSON.parse(fs.readFileSync(metadata.path, 'utf8')).archiveContent.sort()).toEqual([
        'project/keep.txt', 'project/nested/deep.txt', 'project/skip.txt'
      ]);
      expect(fs.readdirSync(fixture.directory).some(name => name.endsWith('-shallow-clone'))).toBe(false);
    } finally { fixture.cleanup(); }
  });

  it('downloads complete templates with dotfiles and retains cleanup and nonempty-directory guards', async () => {
    const fixture = ownedFixture();
    const requests = [];
    let server;
    try {
      const input = path.join(fixture.directory, 'template');
      fs.mkdirSync(path.join(input, '_vscode'), { recursive: true });
      fs.writeFileSync(path.join(input, 'package.json'), '{"synthetic":true}');
      fs.writeFileSync(path.join(input, 'gitignore'), 'node_modules');
      fs.writeFileSync(path.join(input, '_vscode/settings.json'), '{}');
      const archive = path.join(fixture.directory, 'template.tgz');
      await tar.create({ cwd: input, file: archive, prefix: 'package', gzip: true }, ['.']);
      server = http.createServer((request, response) => {
        requests.push(request.url);
        if (request.url === '/template') response.end(fs.readFileSync(archive));
        else if (request.url === '/invalid') response.end('invalid archive');
        else { response.statusCode = 404; response.end(); }
      });
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const url = `http://127.0.0.1:${server.address().port}`;
      const caller = loadEas('build/commandUtils/new/commands.js', fixture.directory);
      const target = path.join(fixture.directory, 'new-project');
      await caller.downloadTemplateAsync(target, { tarballUrl: `${url}/template`, version: '0.0.0-test' });
      expect(fs.readFileSync(path.join(target, 'package.json'), 'utf8')).toBe('{"synthetic":true}');
      expect(fs.readFileSync(path.join(target, '.gitignore'), 'utf8')).toBe('node_modules');
      expect(fs.readFileSync(path.join(target, '.vscode/settings.json'), 'utf8')).toBe('{}');
      const invalid = path.join(fixture.directory, 'invalid-project');
      await expect(caller.downloadTemplateAsync(invalid, { tarballUrl: `${url}/invalid`, version: '0.0.0-test' }))
        .rejects.toThrow();
      expect(fs.existsSync(invalid)).toBe(false);
      const existing = path.join(fixture.directory, 'existing-project');
      fs.mkdirSync(existing);
      fs.writeFileSync(path.join(existing, 'keep.txt'), 'existing project content');
      await expect(caller.downloadTemplateAsync(existing, { tarballUrl: `${url}/template`, version: '0.0.0-test' }))
        .rejects.toThrow(/not empty/);
      expect(fs.readFileSync(path.join(existing, 'keep.txt'), 'utf8')).toBe('existing project content');
      expect(requests).toEqual(['/template', '/invalid']);
    } finally {
      if (server) await new Promise(resolve => server.close(resolve));
      fixture.cleanup();
    }
  });
});

describe('actual desktop packaging archive callers', () => {
  it.each([false, true])('preserves complete tar creation before compression (mac app: %s)', async isMacApp => {
    const fixture = ownedFixture();
    try {
      const input = path.join(fixture.directory, 'input');
      writeProject(input);
      const commands = [];
      const caller = loadActual(builder.resolve('./out/targets/archive.js'), {
        'builder-util': { ...builderUtilities, async exec(command, args) {
          expect(command).toBe('synthetic-compressor');
          commands.push(args);
          fs.writeFileSync(args.at(-2), zlib.gzipSync(fs.readFileSync(args.at(-1))));
        } },
        '../toolsets/7zip': { getPath7za: async () => 'synthetic-compressor' },
        '../toolsets/linux': { getLinuxToolsMacToolset() { throw Error('No downloaded toolsets permitted.'); } }
      });
      const archive = path.join(fixture.directory, 'artifact.tar.gz');
      await caller.tar({ compression: 'normal', format: 'tar.gz', outFile: archive, dirToArchive: input,
        isMacApp, tempDirManager: { getTempFile: async () => path.join(fixture.directory, 'temporary.tar') } });
      expect(commands).toHaveLength(1);
      const entries = [];
      await tar.list({ file: archive, onentry: entry => entries.push(entry.path) });
      const prefix = isMacApp ? 'input' : 'artifact';
      expect(entries).toEqual(expect.arrayContaining([`${prefix}/keep.txt`, `${prefix}/nested/deep.txt`, `${prefix}/skip.txt`]));
      const output = path.join(fixture.directory, 'output');
      fs.mkdirSync(output);
      await tar.extract({ file: archive, cwd: output, strip: 1 });
      expect(fs.readFileSync(path.join(output, 'nested/deep.txt'), 'utf8')).toBe('complete nested content');
    } finally { fixture.cleanup(); }
  });

  it('extracts complete artifacts atomically and releases locks while preserving previous artifacts on failure', async () => {
    const fixture = ownedFixture();
    try {
      const input = path.join(fixture.directory, 'input');
      writeProject(input);
      const archive = path.join(fixture.directory, 'artifact.tgz');
      await tar.create({ cwd: input, file: archive, prefix: 'artifact', gzip: true }, ['.']);
      const caller = loadActual(builder.resolve('./out/util/electronGet.js'), {
        'builder-util': builderUtilities,
        '../toolsets/7zip': { getPath7za() { throw Error('No external extraction process permitted.'); } },
        '@electron/get': { ElectronDownloadCacheMode: { ReadWrite: 0 },
          downloadArtifact() { throw Error('Hosted downloads are forbidden in archive characterization.'); } }
      });
      const target = path.join(fixture.directory, 'extracted');
      await caller.extractArchive(archive, target);
      expect(fs.readFileSync(path.join(target, 'nested/deep.txt'), 'utf8')).toBe('complete nested content');
      expect(fs.existsSync(`${target}.tmp`)).toBe(false);
      expect(fs.existsSync(`${target}.tmp.lock`)).toBe(false);
      const invalid = path.join(fixture.directory, 'invalid.tgz');
      fs.writeFileSync(invalid, 'invalid archive');
      await expect(caller.extractArchive(invalid, target)).rejects.toThrow();
      expect(fs.readFileSync(path.join(target, 'nested/deep.txt'), 'utf8')).toBe('complete nested content');
      expect(fs.existsSync(`${target}.tmp.lock`)).toBe(false);
    } finally { fixture.cleanup(); }
  });
});

describe('actual Firebase tooling archive callers', () => {
  it('preserves Archiver helper expansion, exclusions, deduplication, filters and output mappings', () => {
    const fixture = ownedFixture();
    try {
      const input = path.join(fixture.directory, 'input');
      writeProject(input);
      const archiver = createRequire(firebase.resolve('archiver/package.json'));
      const file = archiver('archiver-utils').file;
      const patterns = ['**/*.txt', 'keep.txt', '!skip.txt'];
      expect(file.expand({ cwd: input, nodir: true }, patterns).sort())
        .toEqual(['keep.txt', path.join('nested', 'deep.txt')].sort());
      expect(file.expand({ cwd: input, filter: 'isDirectory' }, ['**/*'])).toEqual(['nested']);
      expect(file.expand({ cwd: input, filter: filename => path.basename(filename) === 'keep.txt' }, ['**/*.txt']))
        .toEqual(['keep.txt']);
      const normalized = filename => filename.replace(/\\/g, '/');
      expect(file.expandMapping(patterns, 'mapped', { cwd: input, flatten: true, ext: '.csv' })
        .sort((left, right) => left.dest.localeCompare(right.dest))).toEqual([
        { src: [normalized(path.join(input, 'nested/deep.txt'))], dest: 'mapped/deep.csv' },
        { src: [normalized(path.join(input, 'keep.txt'))], dest: 'mapped/keep.csv' }
      ]);
      expect(file.expand()).toEqual([]);
    } finally { fixture.cleanup(); }
  });

  it('retains complete selected Tar content, size/missing-file warnings and zero-file rejection', async () => {
    const fixture = ownedFixture();
    try {
      const input = path.join(fixture.directory, 'input');
      writeProject(input);
      const warnings = [];
      const caller = loadFirebase(fixture.directory, warnings);
      const archive = await caller.createLocalBuildTarArchive({ backendId: 'synthetic', localBuild: true },
        input, ['keep.txt', 'nested', 'missing.txt'], 1);
      expect(warnings.some(warning => warning.includes('not found'))).toBe(true);
      expect(warnings.some(warning => warning.includes('larger'))).toBe(true);
      const output = path.join(fixture.directory, 'output');
      fs.mkdirSync(output);
      await tar.extract({ file: archive, cwd: output });
      expect(fs.readFileSync(path.join(output, 'keep.txt'), 'utf8')).toBe('complete synthetic content');
      expect(fs.readFileSync(path.join(output, 'nested/deep.txt'), 'utf8')).toBe('complete nested content');
      expect(fs.existsSync(path.join(output, 'skip.txt'))).toBe(false);
      await expect(caller.createLocalBuildTarArchive({ backendId: 'synthetic' }, input, ['missing.txt']))
        .rejects.toThrow(/0 files/);
    } finally { fixture.cleanup(); }
  });

  it('preserves Firebase ZIP exclusions and Archiver directory, glob and streamed file contents', async () => {
    const fixture = ownedFixture();
    try {
      const input = path.join(fixture.directory, 'input');
      writeProject(input);
      fs.writeFileSync(path.join(input, 'firebase-debug.log'), 'excluded debug log');
      const caller = loadFirebase(fixture.directory);
      const archive = await caller.createSourceDeployArchive({ backendId: 'synthetic' }, input);
      const decoded = await JSZip.loadAsync(fs.readFileSync(archive));
      expect(Object.keys(decoded.files).filter(name => !decoded.files[name].dir).sort())
        .toEqual(['keep.txt', 'nested/deep.txt', 'skip.txt']);
      expect(await decoded.file('nested/deep.txt').async('string')).toBe('complete nested content');
      const stream = new PassThrough();
      const chunks = [];
      stream.on('data', chunk => chunks.push(chunk));
      const done = finished(stream);
      const zip = firebase('archiver')('zip');
      zip.on('error', error => stream.destroy(error));
      zip.pipe(stream);
      zip.directory(input, 'directory');
      zip.glob('**/*.txt', { cwd: input, ignore: ['skip.txt'] }, { prefix: 'glob' });
      zip.append(Buffer.from('complete streamed content'), { name: 'stream.txt' });
      await Promise.all([zip.finalize(), done]);
      const files = await JSZip.loadAsync(Buffer.concat(chunks));
      expect(Object.keys(files.files).filter(name => !files.files[name].dir).sort()).toEqual([
        'directory/firebase-debug.log', 'directory/keep.txt', 'directory/nested/deep.txt', 'directory/skip.txt',
        'glob/keep.txt', 'glob/nested/deep.txt', 'stream.txt'
      ]);
      expect(await files.file('stream.txt').async('string')).toBe('complete streamed content');
    } finally { fixture.cleanup(); }
  });
});

describe.each(['file', 'download'])('actual desktop node-gyp %s header installation', mode => {
  it('retains header bytes, filtering, strip, library checksums and install-version checks', async () => {
    const fixture = ownedFixture();
    let server;
    try {
      const input = path.join(fixture.directory, 'headers');
      fs.mkdirSync(input);
      fs.writeFileSync(path.join(input, 'node.h'), 'complete synthetic native header');
      fs.writeFileSync(path.join(input, 'common.gypi'), 'complete synthetic build config');
      fs.writeFileSync(path.join(input, 'skip.txt'), 'not a native header');
      const archive = path.join(fixture.directory, 'node-v22.24.0-headers.tar.gz');
      await tar.create({ cwd: input, file: archive, prefix: 'node-v22.24.0', gzip: true },
        ['node.h', 'common.gypi', 'skip.txt']);
      const bytes = fs.readFileSync(archive);
      const library = Buffer.from('complete synthetic node.lib');
      const sha = value => crypto.createHash('sha256').update(value).digest('hex');
      const requests = [];
      server = http.createServer((request, response) => {
        requests.push(request.url);
        if (request.url === '/v22.24.0/node-v22.24.0-headers.tar.gz') response.end(bytes);
        else if (request.url === '/v22.24.0/win-x64/node.lib') response.end(library);
        else if (request.url === '/v22.24.0/SHASUMS256.txt') {
          response.end(`${sha(bytes)}  node-v22.24.0-headers.tar.gz\n${sha(library)}  win-x64/node.lib\n`);
        } else { response.statusCode = 404; response.end(); }
      });
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const gyp = { devDir: path.join(fixture.directory, 'dev'), package: native('./package.json'), opts: {
        'dist-url': `http://127.0.0.1:${server.address().port}`, target: '22.24.0', arch: 'x64',
        ...(mode === 'file' ? { tarball: archive } : {})
      }, commands: { remove: async () => {} } };
      await nativeInstall(gyp, ['22.24.0']);
      const target = path.join(gyp.devDir, '22.24.0');
      expect(fs.readFileSync(path.join(target, 'node.h'), 'utf8')).toBe('complete synthetic native header');
      expect(fs.readFileSync(path.join(target, 'common.gypi'), 'utf8')).toBe('complete synthetic build config');
      expect(fs.existsSync(path.join(target, 'skip.txt'))).toBe(false);
      expect(fs.readFileSync(path.join(target, 'installVersion'), 'utf8')).toBe(`${gyp.package.installVersion}\n`);
      if (process.platform === 'win32') expect(fs.readFileSync(path.join(target, 'x64/node.lib'))).toEqual(library);
      if (process.platform === 'win32' || mode === 'download') {
        expect(requests).toContain('/v22.24.0/SHASUMS256.txt');
      } else { expect(requests).toEqual([]); }
      expect(requests.some(request => request.endsWith('headers.tar.gz'))).toBe(mode === 'download');
      assert(requests.every(request => request.startsWith('/v22.24.0/')));
    } finally {
      if (server) await new Promise(resolve => server.close(resolve));
      fixture.cleanup();
    }
  });
});

describe('actual Electron rebuild worker with the selected node-gyp factory', () => {
  async function runWorker(platform, failConfigure = false) {
    const factory = (await import(pathToFileURL(native.resolve('./lib/node-gyp.js')).href)).default;
    expect(typeof factory).toBe('function');
    const filename = path.join(path.dirname(builder.resolve('@electron/rebuild')),
      'module-type/node-gyp/worker.js');
    const source = fs.readFileSync(filename, 'utf8');
    const importLine = "import NodeGypRunner from 'node-gyp';";
    expect(source.startsWith(importLine)).toBe(true);
    const calls = [];
    const exits = [];
    const errors = [];
    let callback;
    let selected;
    vm.runInNewContext(source.slice(importLine.length), {
      // Supply the real default import while keeping the installed worker body unchanged.
      NodeGypRunner() {
        selected = factory();
        selected.commands.clean = async args => calls.push({ name: 'clean', args: [...args] });
        selected.commands.configure = async args => {
          calls.push({ name: 'configure', args: [...args] });
          if (failConfigure) throw Error('synthetic configure failure');
        };
        selected.commands.build = async args => {
          calls.push({ name: 'build', args: [...args] });
          args.push('normal-value', '/p:Configuration=Release');
          expect(args.map(value => `mapped:${value}`)).toEqual(platform === 'win32'
            ? ['mapped:normal-value', '/p:Configuration=Release']
            : ['mapped:normal-value', 'mapped:/p:Configuration=Release']);
        };
        return selected;
      },
      process: { platform, on(event, handler) { expect(event).toBe('message'); callback = handler; },
        exit: code => exits.push(code) },
      console: { error: error => errors.push(error.message) }
    }, { filename });
    await callback({ nodeGypArgs: ['node', 'node-gyp', 'rebuild', '--target=42.11.18', '--arch=x64',
      '--dist-url=http://127.0.0.1:9', '--build-from-source', '--silent', '--', 'synthetic-extra', 'retained'],
    devDir: path.resolve('out/synthetic-native-headers'), extraNodeGypArgs: ['synthetic-extra'] });
    expect(selected.opts.target).toBe('42.11.18');
    expect(selected.opts.arch).toBe('x64');
    expect(selected.opts['dist-url']).toBe('http://127.0.0.1:9');
    expect(selected.devDir).toBe(path.resolve('out/synthetic-native-headers'));
    return { calls, exits, errors };
  }

  it.each(['linux', 'win32'])('preserves parsing, rebuild order and compiler-argument handling on %s', async platform => {
    expect(await runWorker(platform)).toEqual({ calls: [
      { name: 'clean', args: [] }, { name: 'configure', args: ['retained'] }, { name: 'build', args: [] }
    ], exits: [0], errors: [] });
  });

  it('stops the worker and returns failure when configuration rejects', async () => {
    expect(await runWorker('win32', true)).toEqual({ calls: [
      { name: 'clean', args: [] }, { name: 'configure', args: ['retained'] }
    ], exits: [1], errors: ['synthetic configure failure'] });
  });
});
