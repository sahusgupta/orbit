const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { createRequire } = require('node:module');

const defaultRoot = path.resolve(__dirname, '..');
const defaultConfig = path.join(defaultRoot, 'config/tooling-compatibility-patches.json');
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const fail = message => { throw new Error(`Tooling compatibility patches: ${message}`); };

function exactKeys(value, keys, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).length !== keys.length || keys.some(key => !Object.hasOwn(value, key))) {
    fail(`invalid ${label}.`);
  }
}

function validateConfig(config) {
  exactKeys(config, ['schemaVersion', 'packageName', 'version', 'dependencies', 'patches'], 'configuration');
  if (config.schemaVersion !== 1 || config.packageName !== 'eas-cli'
    || typeof config.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(config.version)
    || !Array.isArray(config.patches) || config.patches.length === 0) {
    fail('unsupported package, version or schema.');
  }
  exactKeys(config.dependencies, ['tar', 'ts-deepmerge'], 'dependency pins');
  if (Object.values(config.dependencies).some(value => typeof value !== 'string' || !/^\d+\.\d+\.\d+$/.test(value))) fail('invalid dependency pins.');
  const ids = new Set();
  const paths = new Set();
  for (const patch of config.patches) {
    exactKeys(patch, ['id', 'relativePath', 'inputSha256', 'outputSha256', 'replacements'], 'patch');
    if (typeof patch.id !== 'string' || !/^[a-z0-9-]+$/.test(patch.id) || ids.has(patch.id)) fail('invalid or duplicate patch ID.');
    ids.add(patch.id);
    if (typeof patch.relativePath !== 'string' || !/^build\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.js$/.test(patch.relativePath)
      || paths.has(patch.relativePath)) fail('unsafe or duplicate build path.');
    paths.add(patch.relativePath);
    if (![patch.inputSha256, patch.outputSha256].every(value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value))
      || patch.inputSha256 === patch.outputSha256) fail(`invalid hashes for ${patch.id}.`);
    if (!Array.isArray(patch.replacements) || patch.replacements.length === 0) fail(`missing edits for ${patch.id}.`);
    const edits = new Set();
    for (const replacement of patch.replacements) {
      exactKeys(replacement, ['from', 'to'], 'literal replacement');
      if (typeof replacement.from !== 'string' || !replacement.from || typeof replacement.to !== 'string'
        || replacement.from === replacement.to || edits.has(replacement.from)) fail(`invalid edits for ${patch.id}.`);
      edits.add(replacement.from);
    }
  }
}

function checkedPath(root, relative, expected, allowMissing = false) {
  const parts = relative ? relative.split('/') : [];
  let target = root;
  for (let index = -1; index < parts.length; index += 1) {
    if (index >= 0) target = path.join(target, parts[index]);
    let stat;
    try { stat = fs.lstatSync(target); }
    catch (error) {
      if (allowMissing && error.code === 'ENOENT') return null;
      throw error;
    }
    if (stat.isSymbolicLink()) fail(`linked path refused: ${relative || '.'}.`);
    const last = index === parts.length - 1;
    if (!(last && expected === 'file' ? stat.isFile() : stat.isDirectory())) fail(`unexpected path type: ${relative || '.'}.`);
  }
  return target;
}

function validateDependencies(root, manifestPath, dependencies) {
  const easRequire = createRequire(manifestPath);
  for (const [name, version] of Object.entries(dependencies)) {
    const resolved = easRequire.resolve(name);
    const relative = path.relative(root, resolved);
    const parts = relative.split(path.sep);
    const packageIndex = parts.lastIndexOf('node_modules');
    if (path.isAbsolute(relative) || relative.startsWith('..') || parts[0] !== 'node_modules'
      || packageIndex < 0 || parts[packageIndex + 1] !== name) fail(`resolved ${name} is outside the physical repository dependency boundary.`);
    const resolvedRoot = path.join(root, ...parts.slice(0, packageIndex + 2));
    const candidate = easRequire.resolve.paths(name).map(directory => path.join(directory, name))
      .find(directory => fs.existsSync(directory) && path.relative(fs.realpathSync(directory), resolvedRoot) === '');
    if (!candidate) fail(`cannot identify the reviewed ${name} package root.`);
    const candidateRelative = path.relative(root, candidate);
    if (path.isAbsolute(candidateRelative) || candidateRelative.startsWith('..')) fail(`resolved ${name} package is outside the repository.`);
    checkedPath(root, candidateRelative.split(path.sep).join('/'), 'directory');
    checkedPath(root, relative.split(path.sep).join('/'), 'file');
    const dependencyManifestPath = checkedPath(root, `${parts.slice(0, packageIndex + 2).join('/')}/package.json`, 'file');
    const manifest = JSON.parse(fs.readFileSync(dependencyManifestPath, 'utf8'));
    if (manifest.name !== name || manifest.version !== version) fail(`EAS-resolved ${name} identity/version differs from the reviewed dependency pin.`);
  }
}

function inspect(options) {
  const root = path.resolve(options.rootDirectory || defaultRoot);
  const config = options.patchConfig || JSON.parse(fs.readFileSync(defaultConfig, 'utf8'));
  validateConfig(config);
  checkedPath(root, '', 'directory');
  if (path.relative(root, fs.realpathSync(root)) !== '') fail('a physical repository root without linked ancestors is required.');
  const packageRelative = `node_modules/${config.packageName}`;
  const packageRoot = checkedPath(root, packageRelative, 'directory', true);
  const environment = options.environment || process.env;
  const explicitlyOmittedDev = [environment.npm_config_omit, environment.NPM_CONFIG_OMIT]
    .some(value => typeof value === 'string' && value.split(/[\s,]+/).includes('dev'));
  if (!packageRoot) {
    if (!explicitlyOmittedDev) fail('eas-cli is absent; install development dependencies or explicitly omit dev.');
    return { config, root, entries: [], skipped: true };
  }
  const manifestPath = checkedPath(root, `${packageRelative}/package.json`, 'file');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (manifest.name !== config.packageName || manifest.version !== config.version) fail('installed EAS package identity/version differs from the reviewed configuration.');
  validateDependencies(root, manifestPath, config.dependencies);
  const entries = config.patches.map(patch => {
    const relative = `${packageRelative}/${patch.relativePath}`;
    const filename = checkedPath(root, relative, 'file');
    const bytes = fs.readFileSync(filename);
    const hash = digest(bytes);
    if (hash === patch.outputSha256) return { relative, filename, hash, pending: false };
    if (hash !== patch.inputSha256) fail(`unreviewed file bytes for ${patch.id}.`);
    const source = bytes.toString('utf8');
    if (!Buffer.from(source, 'utf8').equals(bytes)) fail(`invalid UTF-8 for ${patch.id}.`);
    let output = source;
    for (const replacement of patch.replacements) {
      if (output.split(replacement.from).length - 1 !== 1) fail(`literal edit count differs for ${patch.id}.`);
      output = output.replace(replacement.from, () => replacement.to);
    }
    if (digest(output) !== patch.outputSha256) fail(`edited bytes differ from the reviewed output for ${patch.id}.`);
    return { relative, filename, hash, output, pending: true, mode: fs.statSync(filename).mode & 0o7777 };
  });
  return { config, root, entries, skipped: false };
}

function receipt(plan, changedFiles) {
  return { packageName: plan.config.packageName, version: plan.config.version,
    checkedFiles: plan.entries.length, changedFiles, skipped: plan.skipped };
}

function checkToolingCompatibilityPatches(options = {}) {
  const plan = inspect(options);
  if (plan.entries.some(entry => entry.pending)) fail('reviewed edits are pending; run the tooling compatibility patch installer.');
  return receipt(plan, 0);
}

function applyToolingCompatibilityPatches(options = {}) {
  // Inspect every source and computed result before creating even a temporary file.
  const plan = inspect(options);
  let changedFiles = 0;
  for (const entry of plan.entries.filter(value => value.pending)) {
    checkedPath(plan.root, entry.relative, 'file');
    if (digest(fs.readFileSync(entry.filename)) !== entry.hash) fail('a reviewed source changed during installation.');
    const temporary = `${entry.filename}.orbit-compat-${process.pid}-${randomUUID()}.tmp`;
    let descriptor;
    try {
      descriptor = fs.openSync(temporary, 'wx', entry.mode);
      fs.writeFileSync(descriptor, entry.output, 'utf8');
      fs.fchmodSync(descriptor, entry.mode);
      fs.fsyncSync(descriptor);
      fs.closeSync(descriptor);
      descriptor = undefined;
      checkedPath(plan.root, entry.relative, 'file');
      if (digest(fs.readFileSync(entry.filename)) !== entry.hash) fail('a reviewed source changed before atomic replacement.');
      fs.renameSync(temporary, entry.filename);
      changedFiles += 1;
    } finally {
      if (descriptor !== undefined) fs.closeSync(descriptor);
      if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
    }
  }
  checkToolingCompatibilityPatches(options);
  return receipt(plan, changedFiles);
}

module.exports = { applyToolingCompatibilityPatches, checkToolingCompatibilityPatches };
