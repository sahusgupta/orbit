import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const eas = createRequire(path.resolve('node_modules/eas-cli/package.json'));

describe('actual EAS project configuration merge compatibility', () => {
  it('preserves generated identifiers, nested source settings and output shape without loading account helpers', async () => {
    const filename = eas.resolve('./build/commandUtils/new/projectFiles.js');
    const source = ts.createSourceFile(filename, fs.readFileSync(filename, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    const declared = name => {
      const node = source.statements.find(statement => ts.isFunctionDeclaration(statement) && statement.name?.text === name);
      if (!node) throw new Error(`The characterized EAS function ${name} is unavailable.`);
      return node.getText(source);
    };
    // The real declarations run in Node's normal realm so ts-deepmerge sees
    // ordinary objects. A separate VM realm would change its plain-object test.
    const generate = vm.compileFunction(`const cleanAndPrefix = (${declared('cleanAndPrefix')}); return (${declared('generateAppConfigAsync')});`,
      ['fs_extra_1', 'path_1', 'ts_deepmerge_1', 'api_1'], { filename })(
      { default: eas('fs-extra') }, { default: path }, eas('ts-deepmerge'),
      { getEASUpdateURL: id => `https://example.invalid/synthetic-updates/${id}` }
    );
    const output = path.resolve('out');
    fs.mkdirSync(output, { recursive: true });
    if (fs.lstatSync(output).isSymbolicLink()) throw new Error('EAS fixtures require an unlinked output directory.');
    const directory = fs.mkdtempSync(path.join(output, 'tooling-eas-config-compat-'));
    const appJson = path.join(directory, 'app.json');
    const initial = { expo: { name: 'Old name', version: '1.0.0', plugins: ['synthetic-plugin'],
      ios: { supportsTablet: true }, android: { permissions: [] }, extra: { synthetic: { enabled: true } } } };
    fs.writeFileSync(appJson, JSON.stringify(initial));
    try {
      await generate(directory, { id: 'synthetic-id', slug: 'test-project', name: 'Synthetic Orbit', ownerAccount: { name: 'Synthetic User' } });
      expect(JSON.parse(fs.readFileSync(appJson, 'utf8'))).toEqual({ expo: {
        name: 'Synthetic Orbit', version: '1.0.0', plugins: ['synthetic-plugin'],
        ios: { supportsTablet: true, bundleIdentifier: 'com.userSyntheticUser.testproject' },
        android: { permissions: [], package: 'com.userSyntheticUser.testproject' },
        extra: { synthetic: { enabled: true }, eas: { projectId: 'synthetic-id' } },
        slug: 'test-project', scheme: 'syntheticorbit', owner: 'Synthetic User',
        updates: { url: 'https://example.invalid/synthetic-updates/synthetic-id' }, runtimeVersion: { policy: 'appVersion' }
      } });
      expect(initial.expo.name).toBe('Old name');
      expect(initial.expo.ios).toEqual({ supportsTablet: true });
    } finally {
      const target = fs.realpathSync(directory);
      const relative = path.relative(fs.realpathSync(output), target);
      if (path.isAbsolute(relative) || relative.startsWith('..') || !relative.startsWith('tooling-eas-config-compat-')) {
        throw new Error('Refusing to remove an EAS fixture outside its owned output directory.');
      }
      fs.rmSync(target, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    }
  });
});
