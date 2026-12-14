'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { parseDataFile } = require('../src/lib/parse');
const { profileDataset } = require('../src/lib/profile');
const { validateContract } = require('../src/lib/contract');
const { cleanDataset, toCsv, cleanedFileName, normaliseDate } = require('../src/lib/clean');
const { buildCleanAdf } = require('../src/lib/adf');

const table = parseDataFile(fs.readFileSync(path.join(__dirname, '../sample-data/orders_nov_2026.csv')), 'orders.csv');
const contract = validateContract(JSON.parse(fs.readFileSync(path.join(__dirname, '../sample-data/data-contract.json'), 'utf8')));

test('date normalisation is safe', () => {
  assert.strictEqual(normaliseDate('2026/11/03').value, '2026-11-03');
  assert.strictEqual(normaliseDate('2026年11月3日').value, '2026-11-03');
  assert.strictEqual(normaliseDate('25/11/2026').value, '2026-11-25');
  assert.strictEqual(normaliseDate('11/25/2026').value, '2026-11-25');
  assert.strictEqual(normaliseDate('03/04/2026').ambiguous, true);
  assert.strictEqual(normaliseDate('2026-02-30').value, null);
});

test('automatic cleaning raises the score and keeps the original', () => {
  const before = profileDataset(table, null);
  const originalFirst = table.rows[5].slice();
  const c = cleanDataset(table, before, null);
  const after = profileDataset(c.table, null);
  assert.deepStrictEqual(table.rows[5], originalFirst, 'input table not mutated');
  assert.strictEqual(c.rowsBefore - c.rowsAfter, 3);
  assert.ok(after.score > before.score, `${before.score} -> ${after.score}`);
  assert.ok(!after.findings.some((f) => f.rule === 'duplicate_rows' || f.rule === 'inconsistent_spelling'));
  // numbers and emails untouched
  const qi = table.headers.indexOf('quantity');
  assert.ok(c.table.rows.some((r) => r[qi] === '3 pcs'));
});

test('contract cleaning maps to allowed spelling and lists manual work', () => {
  const before = profileDataset(table, contract);
  const c = cleanDataset(table, before, contract);
  const si = table.headers.indexOf('status');
  assert.ok(!c.table.rows.some((r) => r[si] === 'Paid'), 'Paid -> paid');
  assert.ok(c.table.rows.some((r) => r[si] === 'cancelled'), 'not in allowed list -> left for a human');
  assert.ok(c.manual.some((m) => m.column === 'channel'));
  const after = profileDataset(c.table, contract);
  assert.ok(after.score > before.score);
  const adf = buildCleanAdf({ source: 'orders.csv', cleanedName: 'x', before, after, cleaned: c });
  assert.strictEqual(adf.type, 'doc');
  console.log('auto', profileDataset(table, null).score, '->', profileDataset(cleanDataset(table, profileDataset(table, null), null).table, null).score, '| contract', before.score, '->', after.score);
});

test('csv output opens in Excel and names are sensible', () => {
  const csv = toCsv({ headers: ['a', 'b'], rows: [['x,y', 'say "hi"'], ['广州', '']] });
  assert.ok(csv.startsWith('﻿'));
  assert.ok(csv.includes('"x,y","say ""hi"""'));
  assert.strictEqual(cleanedFileName('orders.xlsx'), 'orders.cleaned.csv');
  assert.deepStrictEqual(parseDataFile(Buffer.from(csv, 'utf8'), 'r.csv').rows[1], ['广州', '']);
});
