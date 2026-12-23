// 读取 XMind 复制分支时写在本机 IndexedDB 里的剪贴板缓存。
//
// XMind 放到系统剪贴板的标准格式只有 text/plain + text/html；其中 HTML 只有层级文字，
// 不带图片。图片和每个主题的对应关系保存在 XMind 自己的 IndexedDB「xmind_clipboard」
// 记录里（V8 序列化的 {doc, resources}）。不同 XMind 版本存放位置不同：
//   · 旧版：IndexedDB/file__0.indexeddb.blob/... 的 blob 文件（15 字节头 + V8 序列化）；
//   · 新版：IndexedDB/file__0.indexeddb.leveldb/000123.log 的 LevelDB WriteBatch（值就是 V8 序列化）。
// 这里按 HTML 片段里的 xmind-vk-document-fragment-id 找到同一次复制的缓存，
// 还原带图片（以及备注 / 链接）的主题树；找不到就返回 ok:false，由前端降级为 HTML / 纯文字大纲粘贴。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import v8 from 'node:v8';

const MAX_BLOB_FILES = 80;
const MAX_BLOB_BYTES = 80 * 1024 * 1024;

function profileRoots() {
  const out = [];
  const override = process.env.MINDLINK_XMIND_PROFILE;
  if (override) {
    if (fs.existsSync(override)) out.push(override);
    return out;
  }
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  let entries = [];
  try { entries = fs.readdirSync(appData, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (!e.isDirectory() || !/^xmind/i.test(e.name)) continue;
    const root = path.join(appData, e.name);
    out.push(root);
    // 常见结构：Xmind/Electron v3/IndexedDB/file__0.indexeddb.blob
    try {
      for (const sub of fs.readdirSync(root, { withFileTypes: true })) {
        if (sub.isDirectory() && /^(electron|profile|default)/i.test(sub.name)) out.push(path.join(root, sub.name));
      }
    } catch { /* ignore */ }
  }
  return out;
}

function collectBlobFiles(root) {
  const files = [];
  const walk = (dir, depth, insideBlob) => {
    if (depth > 8 || files.length >= MAX_BLOB_FILES * 2) return;
    let list;
    try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of list) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        const isBlobDir = /\.indexeddb\.blob$/i.test(e.name);
        if (insideBlob || isBlobDir || depth < 3) walk(full, depth + 1, insideBlob || isBlobDir);
      } else if (e.isFile() && insideBlob) {
        try {
          const st = fs.statSync(full);
          files.push({ path: full, size: st.size, mtimeMs: st.mtimeMs, kind: 'blob' });
        } catch { /* ignore */ }
      }
    }
  };
  walk(root, 0, false);
  return files;
}

// 新版 XMind 的剪贴板缓存在 IndexedDB LevelDB 里：扫描 *.indexeddb.leveldb 下的 数字.log / 数字.ldb
function collectLeveldbFiles(root) {
  const files = [];
  const walk = (dir, depth) => {
    if (depth > 7 || files.length >= MAX_BLOB_FILES * 2) return;
    let list;
    try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of list) {
      if (!e.isDirectory()) continue;
      const full = path.join(dir, e.name);
      if (/\.leveldb$/i.test(e.name)) {
        let inner = [];
        try { inner = fs.readdirSync(full, { withFileTypes: true }); } catch { /* ignore */ }
        for (const f of inner) {
          if (!f.isFile() || !/^\d+\.(?:log|ldb)$/i.test(f.name)) continue;
          const fp = path.join(full, f.name);
          try {
            const st = fs.statSync(fp);
            files.push({ path: fp, size: st.size, mtimeMs: st.mtimeMs, kind: /\.log$/i.test(f.name) ? 'leveldb-log' : 'leveldb-ldb' });
          } catch { /* ignore */ }
        }
      }
      walk(full, depth + 1);
    }
  };
  walk(root, 0);
  return files;
}

// 所有剪贴板缓存来源，按修改时间从新到旧（新复制的记录优先命中）
function findCacheSources() {
  const seen = new Set();
  const files = [];
  for (const root of profileRoots()) {
    for (const f of [...collectBlobFiles(root), ...collectLeveldbFiles(root)]) {
      if (seen.has(f.path)) continue;
      seen.add(f.path);
      files.push(f);
    }
  }
  files.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return files.slice(0, MAX_BLOB_FILES);
}

// ---------- LevelDB 日志解析（Chromium IndexedDB 的 IndexedDB/file__0.indexeddb.leveldb/*.log） ----------
const LEVELDB_BLOCK = 32768;
const LEVELDB_HEADER = 7; // crc32(4) + length(2) + type(1)
const V8_HEADER = Buffer.from([0xff, 0x0f]);
const XMIND_KEY_BYTES = Buffer.from('xmind_clipboard', 'latin1');
const MAX_LEVELDB_BYTES = 64 * 1024 * 1024;

// LevelDB log：32KB 一块，每条记录 7 字节头（type 1=FULL / 2=FIRST / 3=MIDDLE / 4=LAST），大记录可跨块
function readLeveldbLogRecords(buf) {
  const records = [];
  let fragments = null;
  for (let blockStart = 0; blockStart < buf.length; blockStart += LEVELDB_BLOCK) {
    let pos = blockStart;
    const blockEnd = Math.min(buf.length, blockStart + LEVELDB_BLOCK);
    while (pos + LEVELDB_HEADER <= blockEnd) {
      const len = buf.readUInt16LE(pos + 4);
      const type = buf[pos + 6];
      if (type === 0 && len === 0) break; // 块尾零填充
      const dataStart = pos + LEVELDB_HEADER;
      if (dataStart + len > blockEnd) break; // 截断的尾巴（XMind 正在写入）
      const data = buf.subarray(dataStart, dataStart + len);
      pos = dataStart + len;
      if (type === 1) { records.push(data); fragments = null; }
      else if (type === 2) fragments = [data];
      else if (type === 3) { if (fragments) fragments.push(data); }
      else if (type === 4) {
        if (fragments) { fragments.push(data); records.push(Buffer.concat(fragments)); }
        fragments = null;
      } else fragments = null;
    }
  }
  return records;
}

function readVarint32(buf, pos) {
  let result = 0, shift = 0;
  while (pos < buf.length && shift <= 28) {
    const b = buf[pos++];
    result |= (b & 0x7f) << shift;
    if (!(b & 0x80)) return { value: result >>> 0, next: pos };
    shift += 7;
  }
  return null;
}

// WriteBatch：sequence(8) + count(4)，之后每条：tag(1=put) + varint keyLen + key + varint valLen + val
function writeBatchValues(record) {
  if (!record || record.length < 12) return [];
  const count = record.readUInt32LE(8);
  if (!count || count > 2000) return [];
  let pos = 12;
  const values = [];
  for (let i = 0; i < count && pos < record.length; i++) {
    const tag = record[pos++];
    const kl = readVarint32(record, pos);
    if (!kl) break;
    pos = kl.next;
    if (pos + kl.value > record.length) break;
    pos += kl.value;
    if (tag === 1) {
      const vl = readVarint32(record, pos);
      if (!vl) break;
      pos = vl.next;
      if (pos + vl.value > record.length) break;
      values.push(record.subarray(pos, pos + vl.value));
      pos += vl.value;
    }
  }
  return values;
}

function isClipboardCache(obj) {
  return Boolean(obj && typeof obj === 'object' && obj.doc && obj.resources && typeof obj.resources === 'object');
}

// 从 .log 的 WriteBatch 里取出 xmind_clipboard 记录并按出现顺序反序列化（同一次复制的多个版本都保留）
function cachesFromLeveldbLog(buf) {
  const out = [];
  for (const record of readLeveldbLogRecords(buf)) {
    if (!record.includes(XMIND_KEY_BYTES)) continue;
    for (const value of writeBatchValues(record)) {
      const obj = tryDeserialize(value);
      if (isClipboardCache(obj)) out.push(obj);
    }
  }
  return out;
}

// .ldb（SSTable）可能被压缩，作为兜底尽力扫描未压缩块里的 V8 序列化对象（上限防慢）
function cachesFromLeveldbRaw(buf) {
  const out = [];
  let pos = 0, tries = 0;
  while (pos < buf.length && tries < 4000) {
    const i = buf.indexOf(V8_HEADER, pos);
    if (i < 0) break;
    pos = i + 1;
    tries++;
    try {
      const obj = v8.deserialize(buf.subarray(i));
      if (isClipboardCache(obj)) out.push(obj);
    } catch { /* 非 V8 数据 */ }
  }
  return out;
}

function cachesFromSource(src, buf) {
  if (src.kind === 'blob') {
    const obj = tryDeserialize(buf);
    return isClipboardCache(obj) ? [obj] : [];
  }
  if (src.kind === 'leveldb-log') return cachesFromLeveldbLog(buf);
  return cachesFromLeveldbRaw(buf);
}

function tryDeserialize(buf) {
  if (!buf || buf.length < 8) return null;
  const limit = Math.min(64, buf.length - 2);
  for (let off = 0; off <= limit; off++) {
    if (buf[off] !== 0xff || buf[off + 1] !== 0x0f) continue;
    try {
      const obj = v8.deserialize(buf.subarray(off));
      if (obj && typeof obj === 'object' && obj.doc && obj.resources && typeof obj.resources === 'object') return obj;
    } catch { /* try next offset */ }
  }
  return null;
}

function toBuffer(v) {
  if (!v) return null;
  if (Buffer.isBuffer(v)) return v;
  if (v instanceof Uint8Array) return Buffer.from(v.buffer, v.byteOffset, v.byteLength);
  if (ArrayBuffer.isView(v)) return Buffer.from(v.buffer, v.byteOffset, v.byteLength);
  if (v instanceof ArrayBuffer) return Buffer.from(v);
  return null;
}

function fragmentIdFromHtml(html) {
  const s = String(html || '');
  const m = s.match(/xmind-vk-document-fragment-id\s*=\s*["']([^"']+)["']/i)
    || s.match(/xmind-vk-document-fragment-id[^0-9a-z]*([0-9]{8,}-[0-9]+)/i);
  return m ? m[1] : '';
}

function parseCache(obj) {
  const doc = obj.doc || {};
  const meta = doc.metadata || {};
  const content = doc.content;
  const sheets = Array.isArray(content) ? content : (content && Array.isArray(content.sheets) ? content.sheets : (content && content.rootTopic ? [content] : []));
  const resources = obj.resources || {};
  const imageCountRef = { count: 0 };
  const cleanTitle = (t) => String(t ?? '').replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  const convertImage = (t) => {
    const im = t?.image;
    if (!im || typeof im !== 'object') return null;
    const src = typeof im.src === 'string' ? im.src : '';
    if (!/^xap:/i.test(src)) return null;
    const key = src.replace(/^xap:/i, '');
    const raw = resources[key] || resources[`resources/${path.basename(key)}`] || resources[src];
    const buffer = toBuffer(raw);
    if (!buffer || !buffer.length) return null;
    imageCountRef.count++;
    const w = Number(im.width);
    const h = Number(im.height);
    return {
      buffer,
      filename: path.basename(key) || 'xmind.png',
      sourceWidth: Number.isFinite(w) && w > 0 ? w : 0,
      sourceHeight: Number.isFinite(h) && h > 0 ? h : 0,
    };
  };
  const convert = (t) => {
    if (!t || typeof t !== 'object') return null;
    const title = cleanTitle(t.title);
    const image = convertImage(t);
    const rawChildren = t.children && Array.isArray(t.children.attached) ? t.children.attached : [];
    const children = [];
    for (const c of rawChildren) {
      const n = convert(c);
      if (n) children.push(n);
    }
    const note = (t.notes && (t.notes.plain && t.notes.plain.content || t.notes.content)) || '';
    const href = typeof t.href === 'string' && /^https?:\/\//i.test(t.href) ? t.href : '';
    if (!title && !image && !children.length) return null;
    const node = { title: title || (image ? '图片' : ''), children };
    if (image) node.image = image;
    if (note) node.note = String(note).trim();
    if (href) node.href = href;
    return node;
  };
  const roots = [];
  for (const sheet of sheets) {
    const rt = sheet && (sheet.rootTopic || sheet);
    if (!rt || typeof rt !== 'object') continue;
    const attached = rt.children && Array.isArray(rt.children.attached) ? rt.children.attached : [];
    if (attached.length) {
      for (const t of attached) {
        const n = convert(t);
        if (n) roots.push(n);
      }
    } else if (rt.title || rt.image) {
      const n = convert(rt);
      if (n) roots.push(n);
    }
  }
  return { fragmentId: meta._VKPortableDocumentFragmentId || '', roots, imageCount: imageCountRef.count };
}

/**
 * 查找与当前剪贴板 HTML 片段匹配的 XMind 剪贴板缓存。
 * @param {{fragmentId?: string, html?: string}} options
 * @returns {{ok: boolean, reason?: string, fragmentId?: string, roots?: Array, imageCount?: number}}
 */
export function readXmindClipboard({ fragmentId = '', html = '' } = {}) {
  const want = String(fragmentId || fragmentIdFromHtml(html) || '').trim();
  if (!want) return { ok: false, reason: 'no-fragment-id' };
  const sources = findCacheSources();
  if (!sources.length) return { ok: false, reason: 'no-xmind-cache' };
  let sawAny = false;
  const seenFids = new Set();
  for (const src of sources) {
    if (src.size > MAX_BLOB_BYTES) continue;
    if (src.kind !== 'blob' && src.size > MAX_LEVELDB_BYTES) continue;
    let buf;
    try { buf = fs.readFileSync(src.path); } catch { continue; }
    for (const obj of cachesFromSource(src, buf)) {
      sawAny = true;
      const fid = obj?.doc?.metadata?._VKPortableDocumentFragmentId || '';
      if (fid && fid !== want) continue;
      if (!fid && sources.length > 1) continue;
      const dedupeKey = fid || '(no-fid)';
      if (seenFids.has(dedupeKey)) continue;
      seenFids.add(dedupeKey);
      const parsed = parseCache(obj);
      if (parsed.fragmentId && parsed.fragmentId !== want) continue;
      if (!parsed.roots.length) continue;
      return { ok: true, fragmentId: parsed.fragmentId || want, roots: parsed.roots, imageCount: parsed.imageCount };
    }
  }
  return { ok: false, reason: sawAny ? 'stale-xmind-cache' : 'unreadable-xmind-cache' };
}

export function extractXmindFragmentId(html) {
  return fragmentIdFromHtml(html);
}
