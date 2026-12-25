'use strict';

// Just enough of the .xlsx format to read one sheet's text and the links on
// its cells, which a CSV export loses. Google Sheets → File → Download →
// Microsoft Excel keeps them as cell hyperlinks (or HYPERLINK formulas).

const { unzipSync, strFromU8 } = require('fflate');

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unxml = (s) => String(s || '').replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => {
  if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
  return ENT[e] != null ? ENT[e] : m;
});
const attr = (tag, name) => { const m = new RegExp('\\s' + name + '="([^"]*)"').exec(tag); return m ? unxml(m[1]) : null; };
const texts = (xml) => { let out = ''; xml.replace(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g, (m, t) => { out += unxml(t); return m; }); return out; };

// "C7" → [row 6, col 2]
function ref(r) {
  const m = /^([A-Z]+)(\d+)$/.exec(r || '');
  if (!m) return null;
  let c = 0;
  for (const ch of m[1]) c = c * 26 + (ch.charCodeAt(0) - 64);
  return [Number(m[2]) - 1, c - 1];
}

function rels(files, path) {
  const f = files[path];
  const map = {};
  if (!f) return map;
  strFromU8(f).replace(/<Relationship\b[^>]*>/g, (tag) => { map[attr(tag, 'Id')] = attr(tag, 'Target'); return tag; });
  return map;
}

// → { name, rows: [[text]], links: [[url|null]] } for the sheet called
// `prefer` (any case), else the first sheet.
function readSheet(buf, prefer) {
  const files = unzipSync(new Uint8Array(buf));
  const wb = files['xl/workbook.xml'];
  if (!wb) throw new Error('Not an Excel file.');
  const wbRels = rels(files, 'xl/_rels/workbook.xml.rels');
  const sheets = [];
  strFromU8(wb).replace(/<sheet\b[^>]*>/g, (tag) => { sheets.push({ name: attr(tag, 'name'), rid: attr(tag, 'r:id') }); return tag; });
  if (!sheets.length) throw new Error('That file has no sheets.');
  const pick = sheets.find((s) => prefer && s.name.toLowerCase() === prefer.toLowerCase()) || sheets[0];
  let target = (wbRels[pick.rid] || '').replace(/^\/?xl\//, '').replace(/^\//, '');
  const path = 'xl/' + target;
  const xml = files[path] ? strFromU8(files[path]) : '';
  const shared = [];
  if (files['xl/sharedStrings.xml']) strFromU8(files['xl/sharedStrings.xml']).replace(/<si>([\s\S]*?)<\/si>/g, (m, si) => { shared.push(texts(si)); return m; });

  const rows = [], links = [];
  const put = (grid, r, c, v) => { while (grid.length <= r) grid.push([]); grid[r][c] = v; };
  xml.replace(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g, (m, a, inner) => {
    const at = ref(attr(a, 'r')); if (!at) return m;
    const t = attr(a, 't');
    inner = inner || '';
    const v = /<v>([\s\S]*?)<\/v>/.exec(inner);
    let text = '';
    if (t === 's') text = v ? shared[Number(v[1])] || '' : '';
    else if (t === 'inlineStr') text = texts(inner);
    else text = v ? unxml(v[1]) : '';
    put(rows, at[0], at[1], text);
    const f = /<f>([\s\S]*?)<\/f>/.exec(inner);
    const h = f && /^HYPERLINK\(\s*"([^"]+)"/i.exec(unxml(f[1]));
    if (h) put(links, at[0], at[1], h[1]);
    return m;
  });
  const sheetRels = rels(files, path.replace(/([^/]+)$/, '_rels/$1.rels'));
  xml.replace(/<hyperlink\b[^>]*>/g, (tag) => {
    const url = sheetRels[attr(tag, 'r:id')];
    if (!url || !/^https?:\/\//i.test(url)) return tag;
    const [a, b] = (attr(tag, 'ref') || '').split(':');
    const s = ref(a), e = ref(b || a);
    if (!s || !e) return tag;
    for (let r = s[0]; r <= e[0]; r++) for (let c = s[1]; c <= e[1]; c++) put(links, r, c, url);
    return tag;
  });
  const width = rows.reduce((w, r) => Math.max(w, r.length), 0);
  const fill = (grid, n) => { while (grid.length < n) grid.push([]); return grid.map((r) => Array.from({ length: width }, (_, i) => (r[i] == null ? '' : r[i]))); };
  return { name: pick.name, rows: fill(rows, rows.length), links: fill(links, rows.length).map((r) => r.map((x) => x || null)) };
}

module.exports = { readSheet };
