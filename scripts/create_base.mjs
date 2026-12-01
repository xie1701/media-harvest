// 建飞书多维表格并写好字段，把 base_token / table_id 存到本地 config
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { writeConfig, readConfig } from './paths.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const fieldsFile = path.join(here, '..', 'schema', 'fields.json');
const name = process.argv[2] || '爆款素材采集库';
const tableName = process.argv[3] || '素材台账';

const lark = (args) => {
  const out = execFileSync('lark-cli', args, { encoding: 'utf8' });
  const j = JSON.parse(out);
  if (!j.ok) throw new Error(JSON.stringify(j.error));
  return j.data;
};

console.log('建立多维表格：', name);
const base = lark(['base', '+base-create', '--name', name, '--table-name', tableName, '--as', 'user']);
const baseToken = base.base.base_token;
const tableId = base.table?.id || base.renamed_default_table_id;
console.log('base_token =', baseToken, '\ntable_id   =', tableId, '\nurl =', base.base.url);

console.log('写入字段…');
const fields = fs.readFileSync(fieldsFile, 'utf8');
const tmp = path.join(process.env.TMPDIR || '/tmp', `fields-${Date.now()}.json`);
fs.writeFileSync(tmp, fields);
lark(['base', '+field-create', '--base-token', baseToken, '--table-id', tableId, '--json', `@${tmp}`, '--as', 'user']);

const cfg = writeConfig({ baseToken, tableId, baseUrl: base.base.url });
console.log('已保存配置：', JSON.stringify(cfg, null, 2));
