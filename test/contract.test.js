'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { confluencePageFromDescription, contractFromStorage, validateContract } = require('../src/lib/contract');
const { profileDataset } = require('../src/lib/profile');
const { parseDataFile } = require('../src/lib/parse');

// Confluence storage format wraps cell text in <p> and may add attributes and colgroups.
function toStorage(html) {
  const table = html.match(/<table[\s\S]*<\/table>/)[0]
    .replace(/<th>/g, '<th data-highlight-colour="#f4f5f7"><p><strong>').replace(/<\/th>/g, '</strong></p></th>')
    .replace(/<td>/g, '<td><p>').replace(/<\/td>/g, '</p></td>');
  return `<p>Owner: Operations.</p><table data-table-width="760" data-layout="default"><colgroup><col /></colgroup>${table.replace(/^<table>|<\/table>$/g, '')}</table>`;
}

test('finds a Confluence page link in the description (inlineCard, link mark, plain text)', () => {
  const url = 'https://one-atlas-teyw.atlassian.net/wiki/spaces/OPS/pages/98305/Online+orders+export+v1';
  assert.strictEqual(confluencePageFromDescription({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'inlineCard', attrs: { url } }] }] }).pageId, '98305');
  assert.strictEqual(confluencePageFromDescription({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'contract', marks: [{ type: 'link', attrs: { href: url } }] }] }] }).pageId, '98305');
  assert.strictEqual(confluencePageFromDescription({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: `see ${url} please` }] }] }).pageId, '98305');
  assert.strictEqual(confluencePageFromDescription({ type: 'doc', content: [] }), null);
});

test('Confluence table contract equals the JSON contract', () => {
  const html = fs.readFileSync(path.join(__dirname, '../sample-data/confluence-contract-page.html'), 'utf8');
  const fromPage = contractFromStorage(toStorage(html), 'Online orders export v1 - data contract');
  const fromJson = validateContract(JSON.parse(fs.readFileSync(path.join(__dirname, '../sample-data/data-contract.json'), 'utf8')));
  const norm = (cols) => JSON.parse(JSON.stringify(cols, (k, v) => (k === 'type' && v === 'string' ? undefined : v)));
  assert.deepStrictEqual(norm(fromPage.columns), norm(fromJson.columns));
  assert.deepStrictEqual(fromPage.primaryKey, ['order_id']);
  const table = parseDataFile(fs.readFileSync(path.join(__dirname, '../sample-data/orders_nov_2026.csv')), 'o.csv');
  assert.strictEqual(profileDataset(table, fromPage).score, profileDataset(table, fromJson).score);
});

test('Chinese headers work too', () => {
  const storage = '<table><tbody><tr><th><p>字段</p></th><th><p>必填</p></th><th><p>类型</p></th><th><p>允许值</p></th></tr>'
    + '<tr><td><p>城市</p></td><td><p>是</p></td><td><p>文本</p></td><td><p>广州、深圳、佛山</p></td></tr>'
    + '<tr><td><p>数量</p></td><td><p>是</p></td><td><p>整数</p></td><td><p></p></td></tr></tbody></table>';
  const c = contractFromStorage(storage, '订单契约');
  assert.deepStrictEqual(c.columns['城市'].allowed, ['广州', '深圳', '佛山']);
  assert.strictEqual(c.columns['数量'].type, 'integer');
  assert.strictEqual(c.columns['数量'].required, true);
});

test('JSON in a Confluence code macro works, unrelated tables are ignored', () => {
  const storage = '<table><tr><th>Owner</th><th>Team</th></tr><tr><td>A</td><td>B</td></tr></table>'
    + '<ac:structured-macro ac:name="code"><ac:parameter ac:name="language">json</ac:parameter><ac:plain-text-body><![CDATA[{"columns":{"id":{"required":true,"unique":true}}}]]></ac:plain-text-body></ac:structured-macro>';
  assert.strictEqual(contractFromStorage(storage, 'P').columns.id.unique, true);
  assert.strictEqual(contractFromStorage('<p>nothing here</p>', 'P'), null);
});
