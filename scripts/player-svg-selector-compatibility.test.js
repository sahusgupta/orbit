import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

const native = createRequire(path.resolve('player-app/package.json'));
const svgRoot = path.dirname(native.resolve('react-native-svg/package.json'));
const svg = createRequire(path.join(svgRoot, 'package.json'));
const selectorEntry = svg.resolve('css-select');
const selector = createRequire(selectorEntry)('css-select');
const selectorRoot = path.dirname(selectorEntry).replace(/[\\/](?:lib|dist)$/, '');
const selectorManifest = JSON.parse(fs.readFileSync(path.join(selectorRoot, 'package.json'), 'utf8'));
const selectorEsm = await import(pathToFileURL(path.join(selectorRoot, selectorManifest.module || selectorManifest.main)).href);
const { Document, Element, Text } = native('domhandler');

function documentFixture() {
  const first = new Element('rect', { id: 'first', class: 'seat active', 'data-label': 'Seat & 1' });
  const second = new Element('circle', { id: 'second', class: 'seat' });
  const third = new Element('rect', { id: 'third', class: 'seat disabled' });
  const label = new Element('text', { id: 'label' }, [new Text('Synthetic Orbit')]);
  const group = new Element('g', { id: 'layer' }, [first, second, third, label]);
  const root = new Element('svg', {}, [group]);
  const document = new Document([root]);
  const connect = node => {
    for (let index = 0; index < (node.children?.length || 0); index += 1) {
      const child = node.children[index];
      child.parent = node;
      child.prev = node.children[index - 1] || null;
      child.next = node.children[index + 1] || null;
      connect(child);
    }
  };
  connect(document);
  return { root, group, first, second, third, label };
}

function commonJsModule(filename, replacements) {
  const require = createRequire(filename);
  const module = { exports: {} };
  vm.compileFunction(fs.readFileSync(filename, 'utf8'), ['exports', 'require', 'module'], { filename })(
    module.exports, name => Object.hasOwn(replacements, name) ? replacements[name] : require(name), module
  );
  return module.exports;
}

// Exercise the published XML/CSS implementations. Only native host-view tags
// and the unused remote-fetch boundary are substituted for this Node fixture.
function svgXmlAndCss() {
  const tags = Object.fromEntries(['svg', 'g', 'style', 'rect', 'circle', 'text', 'defs', 'path', 'linearGradient', 'stop'].map(name => [name, name]));
  const xml = commonJsModule(path.join(svgRoot, 'lib/commonjs/xml.js'), {
    './xmlTags': { tags }, './utils/fetchData': { fetchText() { throw new Error('SVG fixture forbids remote requests.'); } }
  });
  const css = commonJsModule(path.join(svgRoot, 'lib/commonjs/css/css.js'), { 'react-native-svg': xml, 'css-select': selector });
  return { xml, css };
}

function queryAssertions(api) {
  const { root, group, first, second, third, label } = documentFixture();
  const options = { xmlMode: true };
  expect(api.selectAll('g > .seat:not(.disabled)', root, options)).toEqual([first, second]);
  expect(api.selectAll('#second + rect', root, options)).toEqual([third]);
  expect(api.selectAll('[data-label="Seat & 1"]', root, options)).toEqual([first]);
  expect(api.selectAll('g:has(circle)', root, options)).toEqual([group]);
  expect(api.selectAll('rect:nth-of-type(2)', root, options)).toEqual([third]);
  expect(api.selectAll('text:contains("Orbit")', root, options)).toEqual([label]);
  expect(api.selectOne('#second', [group, first, group], options)).toBe(second);
  expect(api.is(second, '.seat', options)).toBe(true);
  expect(api.is(second, '.active', options)).toBe(false);
  expect(api.compile('rect.active', options)(first)).toBe(true);
  expect(api.compile('rect.active', options)(third)).toBe(false);
  expect(api.selectAll('.missing', root, options)).toEqual([]);
}

// Resolve the published parser libraries before timing the behavioral cases.
const svgSubjects = svgXmlAndCss();

describe('native SVG selector dependency compatibility', () => {
  it('preserves the actual CommonJS CSS selector default adapter on native Domhandler nodes', () => queryAssertions(selector));

  it('preserves the actual ESM CSS selector entry and callable default export', () => {
    expect(typeof selectorEsm.default).toBe('function');
    queryAssertions(selectorEsm);
    const { root, first } = documentFixture();
    expect(selectorEsm.default('#first', root, { xmlMode: true })).toEqual([first]);
  });

  it('preserves the unchanged SVG CSS consumer default import and custom-adapter style cascade', () => {
    const { xml, css } = svgSubjects;
    let properties;
    const source = '<svg><style>.seat{fill:red;stroke-width:2}#special{fill:purple!important}'
      + '@media print{.seat{stroke:pink}}@media screen{circle{stroke:black}}</style><g id="layer">'
      + '<rect id="first" class="seat"/><circle id="second" class="seat" style="fill:green"/>'
      + '<rect id="special" class="seat" style="fill:blue"/></g></svg>';
    const result = xml.parse(source, ast => {
      const styled = css.inlineStyles(ast);
      properties = styled.children.find(child => typeof child === 'object' && child.tag === 'g').children
        .map(child => ({ id: child.props.id, style: { ...child.props.style } }));
      return styled;
    });
    expect(properties).toEqual([
      { id: 'first', style: { fill: 'red', strokeWidth: '2' } },
      { id: 'second', style: { fill: 'green', stroke: 'black', strokeWidth: '2' } },
      { id: 'special', style: { fill: 'purple', strokeWidth: '2' } }
    ]);
    expect(result.tag).toBe('svg');
    expect(result.children[1].type).toBe('g');
  });

  it('preserves normal SVG XML parsing and the no-styles middleware path', () => {
    const { xml, css } = svgSubjects;
    const result = xml.parse('<svg viewBox="0 0 24 24"><path d="M0 0h24v24H0z" fill="#fff"/></svg>', css.inlineStyles);
    expect(result.props.viewBox).toBe('0 0 24 24');
    expect(result.children[0].type).toBe('path');
    expect(result.children[0].props).toMatchObject({ d: 'M0 0h24v24H0z', fill: '#fff' });
    expect(() => xml.parse('<svg><rect></svg>', css.inlineStyles)).toThrow();
  });
});
