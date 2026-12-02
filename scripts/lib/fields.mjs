// 以飞书表里的真实字段为准。写库前把选项字段对一遍——
// 表是他自己改过的（内容线那 7 个选项就是），硬编码一套必然 800030005 not_found。
import fs from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';
import { CONFIG_DIR, readConfig } from '../paths.mjs';

const CACHE = path.join(CONFIG_DIR, 'fields-cache.json');
const TTL = 7 * 86400_000;

export function fetchFieldOptions({ refresh = false } = {}) {
  if (!refresh) {
    try {
      const c = JSON.parse(fs.readFileSync(CACHE, 'utf8'));
      if (Date.now() - (c.at || 0) < TTL && c.fields) return c;
    } catch {}
  }
  const cfg = readConfig();
  if (!cfg.baseToken || !cfg.tableId) throw new Error('还没配飞书表格（~/.media-harvest/config.json）');
  const out = execFileSync('lark-cli', ['base', '+field-list',
    '--base-token', cfg.baseToken, '--table-id', cfg.tableId, '--as', 'user'], { encoding: 'utf8' });
  const j = JSON.parse(out);
  const fields = {};
  for (const f of j?.data?.fields || []) {
    fields[f.name] = {
      type: f.type,
      multiple: !!f.multiple,
      options: (f.options || []).map(o => o.name),
    };
  }
  const snap = { at: Date.now(), fields };
  fs.mkdirSync(CONFIG_DIR, { recursive: true });
  fs.writeFileSync(CACHE, JSON.stringify(snap, null, 1));
  return snap;
}

export function selectOptions(name, opts = null) {
  const f = (opts || fetchFieldOptions()).fields?.[name];
  return f?.options || [];
}

// 把记录里所有选项字段的值对齐到表里的真实选项；对不上的丢掉并报出来
export function sanitizeRecord(record, opts = null) {
  const fields = (opts || fetchFieldOptions()).fields || {};
  const dropped = [];

  // 表里没有的字段名直接去掉（表是他自己删过字段的，硬塞会 800030005）
  for (const name of Object.keys(record)) {
    if (name === 'create_records') continue;
    if (!fields[name]) { dropped.push({ field: name, value: record[name], reason: '表里没有这个字段' }); delete record[name]; }
  }
  for (const [name, def] of Object.entries(fields)) {
    if (def.type !== 'select') continue;
    const v = record[name];
    if (v == null) continue;
    const arr = Array.isArray(v) ? v : [v];
    const keep = arr.filter(x => def.options.includes(String(x)));
    for (const x of arr) if (!keep.includes(x)) dropped.push({ field: name, value: x, reason: '选项不在表里' });
    if (!keep.length) delete record[name];
    else record[name] = def.multiple === false ? keep[0] : keep;
  }
  return { record, dropped };
}
