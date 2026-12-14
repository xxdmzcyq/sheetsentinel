'use strict';
// Data contracts can come from:
//  1. a Confluence page linked in the work item description (a table, or a JSON code block on the page)
//  2. a JSON code block in the work item description

const TYPES = ['string', 'integer', 'number', 'date', 'email', 'boolean'];

function collectCodeBlocks(node, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (node.type === 'codeBlock') out.push((node.content || []).map((t) => t.text || '').join(''));
  (node.content || []).forEach((child) => collectCodeBlocks(child, out));
  return out;
}

function collectUrls(node, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (node.attrs && typeof node.attrs.url === 'string') out.push(node.attrs.url); // inlineCard / blockCard / embedCard
  (node.marks || []).forEach((m) => { if (m.type === 'link' && m.attrs && m.attrs.href) out.push(m.attrs.href); });
  if (node.type === 'text' && node.text) (node.text.match(/https?:\/\/\S+/g) || []).forEach((u) => out.push(u));
  (node.content || []).forEach((child) => collectUrls(child, out));
  return out;
}

function confluencePageFromDescription(adf) {
  for (const url of collectUrls(adf)) {
    const m = url.match(/\/wiki\/.*?\/pages\/(\d+)/) || url.match(/[?&]pageId=(\d+)/);
    if (m) return { pageId: m[1], url };
  }
  return null;
}

function validateContract(obj) {
  if (!obj || typeof obj !== 'object' || !obj.columns || typeof obj.columns !== 'object') return null;
  const columns = {};
  for (const [name, r] of Object.entries(obj.columns)) {
    if (!r || typeof r !== 'object') continue;
    columns[name] = {
      required: !!r.required,
      unique: !!r.unique,
      type: TYPES.includes(r.type) ? r.type : undefined,
      min: typeof r.min === 'number' ? r.min : undefined,
      max: typeof r.max === 'number' ? r.max : undefined,
      allowed: Array.isArray(r.allowed) && r.allowed.length ? r.allowed.map(String) : undefined,
      pattern: typeof r.pattern === 'string' && r.pattern ? r.pattern : undefined,
    };
  }
  if (!Object.keys(columns).length) return null;
  return { name: typeof obj.name === 'string' ? obj.name : 'Data contract', primaryKey: Array.isArray(obj.primaryKey) ? obj.primaryKey.map(String) : [], columns };
}

function contractFromDescription(adf) {
  for (const block of collectCodeBlocks(adf)) {
    try {
      const c = validateContract(JSON.parse(block));
      if (c) return c;
    } catch (e) { /* not JSON */ }
  }
  return null;
}

// ---------- Confluence storage format ----------

function decodeEntities(s) {
  return String(s)
    .replace(/<br\s*\/?>/gi, ', ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|&#160;/g, ' ')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n))
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseTables(html) {
  const tables = [];
  const tableRe = /<table[\s\S]*?<\/table>/gi;
  let t;
  while ((t = tableRe.exec(html))) {
    const rows = [];
    const rowRe = /<tr[\s\S]*?<\/tr>/gi;
    let r;
    while ((r = rowRe.exec(t[0]))) {
      const cells = [];
      const cellRe = /<t([hd])[^>]*>([\s\S]*?)<\/t\1>/gi;
      let c;
      while ((c = cellRe.exec(r[0]))) cells.push(decodeEntities(c[2]));
      if (cells.length) rows.push(cells);
    }
    if (rows.length) tables.push(rows);
  }
  return tables;
}

// header synonyms (English and Chinese) -> field
const HEADER_MAP = [
  ['column', /^(column|field|name|列|列名|字段|字段名)$/i],
  ['required', /^(required|mandatory|必填|是否必填)$/i],
  ['type', /^(type|data type|类型|数据类型)$/i],
  ['unique', /^(unique|唯一|是否唯一)$/i],
  ['min', /^(min|minimum|最小|最小值)$/i],
  ['max', /^(max|maximum|最大|最大值)$/i],
  ['allowed', /^(allowed|allowed values|values|允许值|可选值)$/i],
  ['pattern', /^(pattern|format|regex|格式|正则)$/i],
  ['key', /^(primary key|key|pk|主键)$/i],
];
const YES = /^(yes|y|true|✓|✔|x|是|必填|唯一|1)$/i;
const TYPE_MAP = { text: 'string', string: 'string', 文本: 'string', integer: 'integer', int: 'integer', 整数: 'integer', number: 'number', decimal: 'number', 数字: 'number', 小数: 'number', date: 'date', 日期: 'date', email: 'email', 邮箱: 'email', boolean: 'boolean', bool: 'boolean', 布尔: 'boolean' };

function contractFromTable(rows, name) {
  const header = rows[0].map((h) => { const hit = HEADER_MAP.find(([, re]) => re.test(h.trim())); return hit ? hit[0] : null; });
  if (!header.includes('column') || header.filter(Boolean).length < 2) return null;
  const obj = { name, primaryKey: [], columns: {} };
  rows.slice(1).forEach((cells) => {
    const get = (f) => { const i = header.indexOf(f); return i >= 0 && cells[i] !== undefined ? cells[i].trim() : ''; };
    const col = get('column');
    if (!col) return;
    const num = (v) => (v === '' || Number.isNaN(Number(v)) ? undefined : Number(v));
    const allowed = get('allowed');
    obj.columns[col] = {
      required: YES.test(get('required')),
      unique: YES.test(get('unique')),
      type: TYPE_MAP[get('type').toLowerCase()] || undefined,
      min: num(get('min')),
      max: num(get('max')),
      allowed: allowed ? allowed.split(/\s*[,，、;；|]\s*/).filter(Boolean) : undefined,
      pattern: get('pattern') || undefined,
    };
    if (YES.test(get('key'))) obj.primaryKey.push(col);
  });
  return validateContract(obj);
}

function contractFromStorage(html, title) {
  const name = title || 'Confluence data contract';
  for (const rows of parseTables(html || '')) {
    const c = contractFromTable(rows, name);
    if (c) return c;
  }
  const cdata = /<ac:plain-text-body><!\[CDATA\[([\s\S]*?)\]\]><\/ac:plain-text-body>/g;
  let m;
  while ((m = cdata.exec(html || ''))) {
    try { const c = validateContract({ name, ...JSON.parse(m[1]) }); if (c) return c; } catch (e) { /* not JSON */ }
  }
  return null;
}

module.exports = { contractFromDescription, validateContract, confluencePageFromDescription, contractFromStorage, parseTables };
