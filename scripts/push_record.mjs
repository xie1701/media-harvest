// 把一份记录 JSON 写进飞书表（字段名必须与 schema/fields.json 一致）
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { readConfig } from './paths.mjs';

const file = process.argv[2];
if (!file) { console.error('用法: node scripts/push_record.mjs <record.json>'); process.exit(1); }
const cfg = readConfig();
if (!cfg.baseToken || !cfg.tableId) {
  console.error('还没配飞书表格，先跑：node scripts/create_base.mjs');
  process.exit(1);
}
const rec = JSON.parse(fs.readFileSync(file, 'utf8'));
const payload = rec.create_records ? rec : { create_records: [rec] };
// macOS 的 TMPDIR 在 /var/folders/… 下，lark-cli 只允许 cwd、/tmp、~/files，所以写死 /tmp
const tmp = path.join(fs.existsSync('/tmp') ? '/tmp' : (process.env.TMPDIR || '.'), `rec-${Date.now()}.json`);
fs.writeFileSync(tmp, JSON.stringify(payload, null, 1));
const out = execFileSync('lark-cli', ['base', '+record-batch-create',
  '--base-token', cfg.baseToken, '--table-id', cfg.tableId, '--json', `@${tmp}`, '--as', 'user'], { encoding: 'utf8' });
console.log(out.trim());
