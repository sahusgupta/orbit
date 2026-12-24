const { applyToolingCompatibilityPatches, checkToolingCompatibilityPatches } = require('./tooling-compatibility-patches.cjs');

if (process.argv.slice(2).some(value => value !== '--check') || process.argv.length > 3) {
  throw new Error('Usage: node scripts/apply-tooling-compatibility-patches.cjs [--check]');
}

const result = process.argv.includes('--check') ? checkToolingCompatibilityPatches() : applyToolingCompatibilityPatches();
console.log(result.skipped
  ? 'Tooling compatibility patches skipped: development dependencies explicitly omitted and EAS absent.'
  : `Tooling compatibility patches verified: ${result.checkedFiles} files; ${result.changedFiles} files updated.`);
