import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const easRequire = createRequire(path.resolve('node_modules/eas-cli/package.json'));

describe('EAS validation dependency compatibility', () => {
  it('preserves the actual pure credentials schema for synthetic input and missing fields', () => {
    // This module only constructs Joi schemas; no credential file is opened.
    const { CredentialsJsonSchema } = easRequire('./build/credentials/credentialsJson/types.js');
    const synthetic = {
      android: { keystore: { keystorePath: 'synthetic.jks', keystorePassword: '', keyAlias: 'synthetic' } },
      ios: { app: { provisioningProfilePath: 'synthetic.profile', distributionCertificate: {
        path: 'synthetic.p12', password: ''
      } } }
    };
    const accepted = CredentialsJsonSchema.validate(synthetic);
    expect(accepted.error).toBeUndefined();
    expect(accepted.value).toEqual(synthetic);

    const invalid = structuredClone(synthetic);
    delete invalid.android.keystore.keystorePath;
    const rejected = CredentialsJsonSchema.validate(invalid);
    expect(rejected.error.details[0].path).toEqual(['android', 'keystore', 'keystorePath']);
    expect(rejected.error.details[0].type).toBe('any.required');
    expect(CredentialsJsonSchema.validate({ unknown: true }).error.details[0].type).toBe('object.unknown');
  });

  it('preserves the actual provisioning-profile bundle matcher without loading Apple helpers', () => {
    const filename = easRequire.resolve('./build/credentials/ios/validators/validateProvisioningProfile.js');
    const source = ts.createSourceFile(filename, fs.readFileSync(filename, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    const declaration = source.statements.find(statement => ts.isFunctionDeclaration(statement)
      && statement.name?.text === 'validateBundleIdentifier');
    if (!declaration) throw new Error('The characterized EAS bundle matcher is unavailable.');
    const validate = vm.runInNewContext(`(${declaration.getText(source)})`, {
      minimatch_1: { default: easRequire('minimatch') },
      log_1: { default: { warn() {} } }
    });
    const profile = { Entitlements: { 'application-identifier': 'SYNTHETIC.com.orbit.*' } };
    expect(validate(profile, 'com.orbit.player')).toBe(true);
    expect(validate(profile, 'org.other.player')).toBe(false);
    expect(validate({}, 'com.orbit.player')).toBe(false);
    expect(validate({ Entitlements: { 'application-identifier': 'malformed' } }, 'com.orbit.player')).toBe(false);
  });
});
