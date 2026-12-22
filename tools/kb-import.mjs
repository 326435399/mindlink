// 把整个 XMind 目录导入 Neuron 库（按原目录层级建分类文件夹），可续跑：已成功的记录在 kb/imported.jsonl
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.MINDLINK_BASE || 'http://127.0.0.1:5178';
const SRC_ROOT = process.env.XMIND_ROOT || 'C:/BaiduSyncdisk/思维导图';
const KB_DIR = process.env.MINDLINK_KB || 'E:/学习的思考/mindlink/kb';
const ROOT_FOLDER = process.env.KB_ROOT_FOLDER || '思维导图';
fs.mkdirSync(KB_DIR, { recursive: true });

const importedFile = path.join(KB_DIR, 'imported.jsonl');
const errorsFile = path.join(KB_DIR, 'import-errors.jsonl');

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.xmind$/i.test(entry.name)) out.push(full);
  }
  return out;
}

const files = walk(SRC_ROOT).sort((a, b) => a.localeCompare(b, 'zh-CN', { numeric: true }));
const done = new Set();
if (fs.existsSync(importedFile)) {
  for (const line of fs.readFileSync(importedFile, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const rec = JSON.parse(line);
      if (rec.rel && rec.status === 'ok') done.add(rec.rel);
    } catch { /* ignore */ }
  }
}
console.log(`[import] 源文件 ${files.length} 个，已成功 ${done.size} 个，待导入 ${files.length - done.size} 个`);

let ok = 0;
let fail = 0;
let doneCount = done.size;
const tStart = Date.now();
for (const full of files) {
  const rel = path.relative(SRC_ROOT, full).replace(/\\/g, '/');
  if (done.has(rel)) continue;
  const dir = path.posix.dirname(rel);
  const folder = dir && dir !== '.' ? `${ROOT_FOLDER}/${dir}` : ROOT_FOLDER;
  const t0 = Date.now();
  let lastErr = '';
  let success = false;
  for (let attempt = 0; attempt < 2 && !success; attempt++) {
    try {
      const res = await fetch(BASE + '/api/import/xmind', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: full, folder }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      const created = data.created || [];
      ok++;
      doneCount++;
      const rec = { rel, folder, ms: Date.now() - t0, created: created.map((m) => ({ id: m.id, title: m.title, nodeCount: m.nodeCount, fileName: m.fileName })), status: 'ok' };
      fs.appendFileSync(importedFile, JSON.stringify(rec) + '\n');
      const totalNodes = created.reduce((s, m) => s + (m.nodeCount || 0), 0);
      console.log(`[${doneCount}/${files.length}] OK ${Date.now() - t0}ms ${totalNodes}n ${created.map((m) => m.title).join(' | ')} ← ${rel}`);
      success = true;
    } catch (err) {
      lastErr = err.message || String(err);
      if (attempt === 0) await new Promise((r) => setTimeout(r, 500));
    }
  }
  if (!success) {
    fail++;
    doneCount++;
    const rec = { rel, folder, status: 'error', error: lastErr };
    fs.appendFileSync(errorsFile, JSON.stringify(rec) + '\n');
    console.log(`[${doneCount}/${files.length}] FAIL ${rel}: ${lastErr}`);
  }
  if (doneCount % 10 === 0 || doneCount === files.length) {
    fs.writeFileSync(path.join(KB_DIR, 'import-progress.json'), JSON.stringify({
      total: files.length, processed: doneCount, ok, fail, elapsedSec: Math.round((Date.now() - tStart) / 1000), updatedAt: new Date().toISOString(),
    }, null, 2));
  }
}
console.log(`[import] 完成：成功 ${ok}，失败 ${fail}，用时 ${Math.round((Date.now() - tStart) / 1000)}s`);
