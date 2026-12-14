'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const XLSX = require('xlsx');
const { parseDataFile } = require('../src/lib/parse');
const { profileDataset } = require('../src/lib/profile');
const { contractFromDescription, validateContract } = require('../src/lib/contract');
const { buildReportAdf } = require('../src/lib/adf');

const csvBuf = fs.readFileSync(path.join(__dirname, '../sample-data/orders_nov_2026.csv'));
const contract = validateContract(JSON.parse(fs.readFileSync(path.join(__dirname, '../sample-data/data-contract.json'), 'utf8')));
const find = (r, rule, column) => r.findings.find((f) => f.rule === rule && (column === undefined || f.column === column));

test('parses the sample CSV', () => {
  const t = parseDataFile(csvBuf, 'orders.csv');
  assert.strictEqual(t.rows.length, 183);
  assert.strictEqual(t.headers.length, 9);
  assert.strictEqual(t.meta.encoding, 'utf-8');
});

test('decodes GBK CSV exported by Chinese Excel', () => {
  const gbk = Buffer.from([0xb3, 0xc7, 0xca, 0xd0, 0x2c, 0x6e, 0x0a, 0xb9, 0xe3, 0xd6, 0xdd, 0x2c, 0x31, 0x0a]); // "城市,n\n广州,1\n"
  const t = parseDataFile(gbk, 'cities.csv');
  assert.strictEqual(t.meta.encoding, 'gb18030');
  assert.deepStrictEqual(t.headers, ['城市', 'n']);
  assert.strictEqual(t.rows[0][0], '广州');
});

test('parses xlsx with the same result as csv', () => {
  const csv = parseDataFile(csvBuf, 'orders.csv');
  const ws = XLSX.utils.aoa_to_sheet([csv.headers, ...csv.rows]);
  const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'Orders');
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  const x = parseDataFile(buf, 'orders.xlsx');
  assert.strictEqual(x.rows.length, 183);
  assert.strictEqual(x.meta.sheetName, 'Orders');
});

test('automatic rules find the planted problems', () => {
  const r = profileDataset(parseDataFile(csvBuf, 'orders.csv'), null);
  assert.strictEqual(find(r, 'missing_values', 'customer_email').count, 6);
  assert.strictEqual(find(r, 'duplicate_rows').count, 3);
  assert.strictEqual(find(r, 'type_mismatch', 'quantity').count, 1);
  assert.deepStrictEqual(find(r, 'type_mismatch', 'quantity').sampleRows, [103]); // spreadsheet row number
  assert.strictEqual(find(r, 'mixed_date_formats', 'order_date').count, 6);
  assert.ok(find(r, 'outlier', 'unit_price'));
  assert.ok(find(r, 'inconsistent_spelling', 'city').count >= 2);
  assert.ok(find(r, 'inconsistent_spelling', 'status'));
  assert.ok(r.score < 90 && r.score >= 0);
});

test('contract rules are stricter', () => {
  const r = profileDataset(parseDataFile(csvBuf, 'orders.csv'), contract);
  assert.ok(find(r, 'missing_column', 'channel'));
  assert.strictEqual(find(r, 'missing_values', 'customer_email').severity, 'high');
  assert.strictEqual(find(r, 'type_mismatch', 'customer_email').count, 2);
  assert.strictEqual(find(r, 'out_of_range', 'quantity').count, 2);
  assert.strictEqual(find(r, 'out_of_range', 'unit_price').count, 1);
  assert.strictEqual(find(r, 'not_allowed', 'status').count, 2);
  assert.strictEqual(find(r, 'not_allowed', 'city').count, 2); // ' Shenzhen' is valid once trimmed; spacing is a separate finding
  assert.strictEqual(find(r, 'duplicate_key', 'order_id').count, 4); // 1 reused id + 3 copied rows
  assert.strictEqual(r.findings[0].severity, 'high');
  assert.strictEqual(r.contractUsed, true);
});

test('clean data scores 100', () => {
  const r = profileDataset({ headers: ['id', 'amount'], rows: [['1', '10'], ['2', '12'], ['3', '11']] }, null);
  assert.strictEqual(r.score, 100);
  assert.strictEqual(r.findings.length, 0);
});

test('finds contract in ADF description code block', () => {
  const adf = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'hi' }] },
    { type: 'codeBlock', attrs: { language: 'json' }, content: [{ type: 'text', text: JSON.stringify({ columns: { a: { required: true } } }) }] }] };
  assert.strictEqual(contractFromDescription(adf).columns.a.required, true);
  assert.strictEqual(contractFromDescription({ type: 'doc', content: [] }), null);
});

test('report ADF is valid-looking and small', () => {
  const r = profileDataset(parseDataFile(csvBuf, 'orders.csv'), contract);
  const adf = buildReportAdf({ fileName: 'orders.csv', report: r, summary: 'Test', contractSource: { type: 'description', title: contract.name } });
  assert.strictEqual(adf.type, 'doc');
  assert.ok(JSON.stringify(adf).length < 30000);
  assert.ok(JSON.stringify(r).length < 100000, 'action output stays small');
});
