'use strict';
// Turns an attachment (Buffer) into { headers, rows, meta }. Pure code, no Forge APIs.
const Papa = require('papaparse');
const XLSX = require('xlsx');

const MAX_ROWS = 50000;

function decodeText(buf) {
  // UTF-8 first; fall back to GB18030 (Excel on Chinese Windows saves CSV as GBK).
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(buf), encoding: 'utf-8' };
  } catch (e) {
    return { text: new TextDecoder('gb18030').decode(buf), encoding: 'gb18030' };
  }
}

function fileKind(fileName) {
  const n = String(fileName || '').toLowerCase();
  if (n.endsWith('.csv')) return 'csv';
  if (n.endsWith('.tsv') || n.endsWith('.tab')) return 'tsv';
  if (n.endsWith('.xlsx') || n.endsWith('.xlsm') || n.endsWith('.xls')) return 'excel';
  return null;
}

function normaliseTable(matrix) {
  const nonEmpty = matrix.filter((r) => Array.isArray(r) && r.some((c) => String(c ?? '').trim() !== ''));
  if (nonEmpty.length === 0) return { headers: [], rows: [] };
  const rawHeaders = nonEmpty[0].map((h, i) => {
    const s = String(h ?? '').replace(/^﻿/, '').trim();
    return s || `column_${i + 1}`;
  });
  // make header names unique
  const seen = {};
  const headers = rawHeaders.map((h) => {
    seen[h] = (seen[h] || 0) + 1;
    return seen[h] === 1 ? h : `${h}_${seen[h]}`;
  });
  const width = Math.max(headers.length, ...nonEmpty.map((r) => r.length));
  while (headers.length < width) headers.push(`column_${headers.length + 1}`);
  const rows = nonEmpty.slice(1, MAX_ROWS + 1).map((r) => headers.map((_, i) => (r[i] === undefined || r[i] === null ? '' : String(r[i]))));
  return { headers, rows, truncated: nonEmpty.length - 1 > MAX_ROWS };
}

function parseDataFile(buf, fileName) {
  const kind = fileKind(fileName);
  if (!kind) throw new Error(`Unsupported file type: ${fileName}. Use .csv, .tsv, .xlsx or .xls.`);
  if (kind === 'excel') {
    const wb = XLSX.read(buf, { type: 'buffer', cellDates: false });
    const sheetName = wb.SheetNames[0];
    if (!sheetName) throw new Error('The workbook has no sheets.');
    const matrix = XLSX.utils.sheet_to_json(wb.Sheets[sheetName], { header: 1, raw: false, defval: '', blankrows: false });
    const t = normaliseTable(matrix);
    return { ...t, meta: { kind, sheetName, sheetCount: wb.SheetNames.length, encoding: null } };
  }
  const { text, encoding } = decodeText(buf);
  const res = Papa.parse(text, { delimiter: kind === 'tsv' ? '\t' : '', skipEmptyLines: 'greedy' });
  const t = normaliseTable(res.data);
  return { ...t, meta: { kind, sheetName: null, sheetCount: 1, encoding, delimiter: res.meta && res.meta.delimiter } };
}

module.exports = { parseDataFile, fileKind, decodeText };
