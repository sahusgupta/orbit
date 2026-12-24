import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const owner = name => createRequire(path.resolve(`node_modules/${name}/package.json`));
const nativeXcode = createRequire(path.resolve('player-app/node_modules/xcode/package.json'));
const web = createRequire(path.resolve('player-web/package.json'));
// Loading two independent DOM libraries is fixture initialization; each test's
// unchanged deadline measures its actual parsing and serialization behavior.
const domSubjects = [['root', owner('jsdom')('jsdom').JSDOM], ['Player Web', web('jsdom').JSDOM]];
const directories = [];

function fixture() {
  const output = path.resolve('out');
  fs.mkdirSync(output, { recursive: true });
  if (fs.lstatSync(output).isSymbolicLink()) throw new Error('Structured-data fixtures require an unlinked output directory.');
  const directory = fs.mkdtempSync(path.join(output, 'tooling-structured-compat-'));
  directories.push(directory);
  return directory;
}

afterEach(() => {
  for (const directory of directories.splice(0)) {
    const target = fs.realpathSync(directory);
    const relative = path.relative(fs.realpathSync(path.resolve('out')), target);
    if (path.isAbsolute(relative) || relative.startsWith('..') || !relative.startsWith('tooling-structured-compat-')) {
      throw new Error('Refusing to remove a structured-data fixture outside its owned output directory.');
    }
    fs.rmSync(target, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});

const sample = {
  CFBundleIdentifier: 'com.orbit.synthetic', CFBundleName: 'Synthetic & Orbit',
  Enabled: true, Count: 3, Ratio: 1.25, Values: ['one', 'two'], Nested: { Synthetic: 'yes' }
};

describe('actual tooling structured-data dependency compatibility', () => {
  it('preserves named Plist XML APIs used by Electron and native build consumers', () => {
    const consumers = ['app-builder-lib', '@electron/universal', '@electron/osx-sign'].map(owner);
    for (const require of [...consumers, nativeXcode]) {
      const plist = require('plist');
      const value = { ...sample, Date: new Date('2026-01-01T00:00:00.000Z') };
      expect(plist.parse(plist.build(value))).toEqual(value);
      expect(() => plist.parse('<not-a-property-list/>')).toThrow();
    }
  });

  it('preserves actual builder sorted XML save/load without signing or subprocesses', async () => {
    const directory = fixture();
    const filename = path.join(directory, 'Info.plist');
    const { savePlistFile, parsePlistFile } = owner('app-builder-lib')('./out/util/plist.js');
    const input = { Zebra: 'last', Alpha: 'first', Nested: { Zebra: false, Alpha: ['one', 'two'] }, Number: 7 };
    await savePlistFile(filename, input);
    expect(await parsePlistFile(filename)).toEqual(input);
    const xml = fs.readFileSync(filename, 'utf8');
    expect(xml.indexOf('<key>Alpha</key>')).toBeLessThan(xml.indexOf('<key>Nested</key>'));
    expect(xml.indexOf('<key>Nested</key>')).toBeLessThan(xml.indexOf('<key>Number</key>'));
    expect(xml.indexOf('<key>Number</key>')).toBeLessThan(xml.lastIndexOf('<key>Zebra</key>'));
    expect(input.Nested).toEqual({ Zebra: false, Alpha: ['one', 'two'] });
  });

  it.each([['root', owner('xcode')], ['native Player', nativeXcode]])
  ('preserves %s actual SimplePlist sync/callback XML and binary file paths consumed by Xcode', async (_scope, require) => {
    const simple = require('simple-plist');
    const directory = fixture();
    const syncXml = path.join(directory, 'sync.plist');
    const asyncXml = path.join(directory, 'async.plist');
    const binary = path.join(directory, 'binary.plist');
    simple.writeFileSync(syncXml, sample);
    expect(simple.readFileSync(syncXml)).toEqual(sample);
    expect(simple.parse(simple.stringify(sample))).toEqual(sample);
    await new Promise((resolve, reject) => simple.writeFile(asyncXml, sample, error => error ? reject(error) : resolve()));
    const asynchronous = await new Promise((resolve, reject) => simple.readFile(asyncXml, (error, value) => error ? reject(error) : resolve(value)));
    expect(asynchronous).toEqual(sample);
    simple.writeBinaryFileSync(binary, sample);
    expect(fs.readFileSync(binary).subarray(0, 8).toString()).toBe('bplist00');
    expect(simple.readFileSync(binary)).toEqual(sample);
    expect(() => simple.parse('unrecognized synthetic format')).toThrow('Unable to determine format');
  });

  it.each([['root', owner('xcode')], ['native Player', nativeXcode]])
  ('preserves %s actual Xcode current data-model selection through SimplePlist', (_scope, require) => {
    const directory = fixture();
    const model = path.join(directory, 'Synthetic.xcdatamodeld');
    fs.mkdirSync(model);
    for (const name of ['Version1.xcdatamodel', 'Version2.xcdatamodel']) fs.mkdirSync(path.join(model, name));
    require('simple-plist').writeFileSync(path.join(model, '.xccurrentversion'), { _XCCurrentVersionName: 'Version2.xcdatamodel' });
    let sequence = 0;
    let versionGroup;
    const project = { getPBXGroupByKey: () => true, hasFile: () => false, generateUuid: () => `SYNTHETIC${++sequence}`,
      addToPbxGroup() {}, addToPbxBuildFileSection() {}, addToPbxSourcesBuildPhase() {}, addToPbxFileReferenceSection() {},
      addToXcVersionGroupSection: value => { versionGroup = value; } };
    const Project = require('./lib/pbxProject.js');
    const result = Project.prototype.addDataModelDocument.call(project, model, 'Resources');
    expect(result.models.map(value => value.basename)).toEqual(['Version1.xcdatamodel', 'Version2.xcdatamodel']);
    expect(result.currentModel.basename).toBe('Version2.xcdatamodel');
    expect(versionGroup).toBe(result);
  });

  it.each(domSubjects)
  ('preserves %s jsdom document/fragment parsing, namespaces, templates, entities and serialization through Parse5', (_scope, JSDOM) => {
    // Default jsdom settings execute no scripts and load no external resources.
    const dom = new JSDOM('<!doctype html><html><body><table><tr><td>Synthetic &amp; Orbit 😀</td></tr></table>'
      + '<template><span data-value="&quot;">nested</span></template><svg><circle r="2"></circle></svg></body></html>');
    try {
      const document = dom.window.document;
      expect(document.querySelector('table').outerHTML).toBe('<table><tbody><tr><td>Synthetic &amp; Orbit 😀</td></tr></tbody></table>');
      expect(document.querySelector('td').textContent).toBe('Synthetic & Orbit 😀');
      expect(document.querySelector('template').content.firstChild.outerHTML).toBe('<span data-value="&quot;">nested</span>');
      expect(document.querySelector('circle').namespaceURI).toBe('http://www.w3.org/2000/svg');
      document.querySelector('tbody').innerHTML = '<tr><td>fragment &lt;value&gt;</td></tr>';
      expect(document.querySelector('td').textContent).toBe('fragment <value>');
      expect(document.querySelector('tbody').innerHTML).toBe('<tr><td>fragment &lt;value&gt;</td></tr>');
      const fragment = JSDOM.fragment('<p>one<p>two');
      expect([...fragment.childNodes].map(node => node.outerHTML)).toEqual(['<p>one</p>', '<p>two</p>']);
    } finally { dom.window.close(); }
  });
});
