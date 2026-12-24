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

// 在原始字节里找 V8 序列化对象（不依赖 Key 的编码形式 / WriteBatch 结构；
// Chromium IndexedDB 的字符串键是 UTF-16 编码，真实 XMind 里其实靠这个兜底才读得到）
function scanV8Caches(buf, out, maxTries = 4000) {
  let pos = 0, tries = 0;
  while (pos < buf.length && tries < maxTries) {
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

// 从 .log 里取出剪贴板缓存（同一次复制的多个版本都保留，按出现顺序）：
// ① 先按 WriteBatch 解（不校验 key 文本，IndexedDB 的键常是 UTF-16）；
// ② 解不出来再对整条记录暴力扫 V8 序列化头。
function cachesFromLeveldbLog(buf) {
  const out = [];
  for (const record of readLeveldbLogRecords(buf)) {
    if (record.length < 12) continue;
    let got = 0;
    for (const value of writeBatchValues(record)) {
      let obj = tryDeserialize(value);
      if (!obj && value.includes(V8_HEADER)) {
        try { obj = v8.deserialize(value); } catch { /* ignore */ }
      }
      if (isClipboardCache(obj)) { out.push(obj); got++; }
    }
    if (!got) scanV8Caches(record, out, 200);
  }
  return out;
}

// .ldb（SSTable）可能被压缩，作为兜底尽力扫描未压缩块里的 V8 序列化对象（上限防慢）
function cachesFromLeveldbRaw(buf) {
  return scanV8Caches(buf, []);
}

function cacheSig(obj) {
  const fid = obj?.doc?.metadata?._VKPortableDocumentFragmentId || '';
  const rt = obj?.doc?.content?.[0]?.rootTopic;
  const first = (rt?.children?.attached?.[0]?.title || rt?.title || '').slice(0, 24);
  const n = Array.isArray(obj?.doc?.content?.[0]?.rootTopic?.children?.attached)
    ? obj.doc.content[0].rootTopic.children.attached.length : 0;
  return `${fid}|${first}|${n}`;
}

function cachesFromSource(src, buf) {
  if (src.kind === 'blob') {
    const obj = tryDeserialize(buf);
    return isClipboardCache(obj) ? [obj] : [];
  }
  let list;
  if (src.kind === 'leveldb-log') {
    list = cachesFromLeveldbLog(buf);
    // structured 解析若没拿到（或拿少了），再对整文件兜底扫一遍 V8 头
    if (!list.length) list = cachesFromLeveldbRaw(buf);
  } else {
    list = cachesFromLeveldbRaw(buf);
  }
  const seen = new Set();
  const out = [];
  for (const o of list) {
    const sig = cacheSig(o);
    if (seen.has(sig)) continue;
    seen.add(sig);
    out.push(o);
  }
  return out;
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
    || s.match(/xmind-vk-document-fragment-id\s*=\s*["']?([^"'\s>]+)/i)
    || s.match(/xmind-vk-document-fragment-id[^0-9a-z]*([0-9]{8,}-[0-9]+)/i);
  return m ? m[1] : '';
}

// 从剪贴板 HTML 里取第一个主题的纯文字（用来在片段 id 对不上 / 缺失时校验缓存内容，避免张冠李戴）
function htmlFirstTopic(html) {
  const s = String(html || '');
  if (!s) return '';
  const li = s.match(/<li\b[^>]*>([\s\S]*?)(?:<ul\b|<ol\b|<\/li>)/i);
  const chunk = li ? li[1] : s;
  return chunk
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
}

function normTitle(s) {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

function cacheMatchesHtmlTitle(parsed, htmlTitle) {
  const want = normTitle(htmlTitle);
  if (!want) return false;
  for (const r of parsed.roots || []) {
    const t = normTitle(r.title);
    if (!t) continue;
    if (t === want) return true;
    if (t.length >= 2 && want.length >= 2 && (t.startsWith(want) || want.startsWith(t))) return true;
    if (t.length >= 6 && want.length >= 6 && (t.includes(want) || want.includes(t))) return true;
  }
  return false;
}

function parseCache(obj) {
  const doc = obj.doc || {};
  const meta = doc.metadata || {};
  const content = doc.content;
  const sheets = Array.isArray(content) ? content : (content && Array.isArray(content.sheets) ? content.sheets : (content && content.rootTopic ? [content] : []));
  const resources = obj.resources || {};
  const imageCountRef = { count: 0 };
  const cleanTitle = (t) => String(t ?? '').replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  const findResource = (key, src) => {
    const base = path.basename(key || '');
    const tries = [key, `resources/${base}`, base, src, src.replace(/^xap:/i, '')];
    for (const k of tries) {
      if (!k) continue;
      if (Object.prototype.hasOwnProperty.call(resources, k)) return resources[k];
    }
    // 大小写 / 路径前缀 / URL 编码差异兜底：按文件名后缀匹配
    if (base) {
      for (const k of Object.keys(resources)) {
        const kb = path.basename(k);
        if (kb === base || decodeURIComponent(kb) === base) return resources[k];
      }
    }
    return null;
  };
  const imageBufferFrom = (raw) => {
    let buffer = toBuffer(raw);
    if (buffer) return buffer;
    // 少数 XMind 版本把资源写成 dataURL / base64 字符串
    if (typeof raw === 'string') {
      const s = raw.trim();
      if (/^data:image\//i.test(s)) {
        const comma = s.indexOf(',');
        if (comma > 0 && /;base64/i.test(s.slice(0, comma))) {
          try { return Buffer.from(s.slice(comma + 1), 'base64'); } catch { /* ignore */ }
        }
      } else if (/^[A-Za-z0-9+/=\s]{64,}$/.test(s)) {
        try { return Buffer.from(s.replace(/\s+/g, ''), 'base64'); } catch { /* ignore */ }
      }
    }
    if (raw && typeof raw === 'object' && raw.buffer) return imageBufferFrom(raw.buffer);
    if (raw && typeof raw === 'object' && raw.data) return imageBufferFrom(raw.data);
    if (Array.isArray(raw)) return Buffer.from(raw);
    return null;
  };
  const decodeDataImage = (src) => {
    if (!/^data:image\//i.test(src)) return null;
    const comma = src.indexOf(',');
    if (comma < 0) return null;
    try {
      const head = src.slice(0, comma);
      const body = src.slice(comma + 1);
      return /;base64/i.test(head) ? Buffer.from(body, 'base64') : Buffer.from(decodeURIComponent(body), 'latin1');
    } catch { return null; }
  };
  const convertImage = (t) => {
    const im = t?.image;
    if (!im || typeof im !== 'object') return null;
    const src = typeof im.src === 'string' ? im.src : '';
    if (!src) return null;
    let buffer = null;
    let filename = 'xmind.png';
    if (/^data:image\//i.test(src)) {
      buffer = decodeDataImage(src);
      const mime = /^data:image\/([a-z0-9.+-]+)/i.exec(src)?.[1] || 'png';
      filename = `xmind.${mime.replace('jpeg', 'jpg')}`;
    } else {
      const key = src.replace(/^xap:/i, '');
      if (!key || /^https?:\/\//i.test(key)) return null; // 外链图片不带资源体，不处理
      const raw = findResource(key, src);
      buffer = imageBufferFrom(raw);
      if (key) filename = path.basename(key) || 'xmind.png';
    }
    if (!buffer || !buffer.length) return null;
    imageCountRef.count++;
    const w = Number(im.width);
    const h = Number(im.height);
    return {
      buffer,
      filename,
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
// 已解析文件的缓存（path → {mtimeMs,size,caches}）：同一份 .log 连续粘贴时不重复扫描
const fileCache = new Map();
function cachesFromFile(src) {
  let st;
  try { st = fs.statSync(src.path); } catch { return []; }
  const hit = fileCache.get(src.path);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.caches;
  let buf;
  try { buf = fs.readFileSync(src.path); } catch { return []; }
  const caches = cachesFromSource(src, buf);
  if (fileCache.size > 200) fileCache.clear();
  fileCache.set(src.path, { mtimeMs: st.mtimeMs, size: st.size, caches });
  return caches;
}

/**
 * 查找与当前剪贴板内容匹配的 XMind 剪贴板缓存。
 * 匹配顺序：① 片段 id 精确命中（同文件里后写入的更新，倒序找）；② 片段 id 对不上/缺失时，按剪贴板 HTML 第一个主题与缓存根主题比对（防止旧缓存误用）。
 * @param {{fragmentId?: string, html?: string}} options
 * @returns {{ok: boolean, reason?: string, fragmentId?: string, roots?: Array, imageCount?: number, matchedBy?: string}}
 */
export function readXmindClipboard({ fragmentId = '', html = '' } = {}) {
  const want = String(fragmentId || fragmentIdFromHtml(html) || '').trim();
  const htmlTitle = htmlFirstTopic(html);
  if (!want && !htmlTitle) return { ok: false, reason: 'no-fragment-id' };
  const sources = findCacheSources();
  if (!sources.length) return { ok: false, reason: want ? 'no-xmind-cache' : 'no-fragment-id' };
  let sawCache = false;
  for (const src of sources) {
    if (src.size > MAX_BLOB_BYTES) continue;
    if (src.kind !== 'blob' && src.size > MAX_LEVELDB_BYTES) continue;
    const caches = cachesFromFile(src);
    if (!caches.length) continue;
    sawCache = true;
    // 同一文件里后面的记录更新：倒序找
    for (let i = caches.length - 1; i >= 0; i--) {
      const obj = caches[i];
      const fid = obj?.doc?.metadata?._VKPortableDocumentFragmentId || '';
      const matchedFid = Boolean(want && fid && fid === want);
      let parsed = null;
      if (matchedFid) {
        parsed = parseCache(obj);
        if (!parsed.roots.length) continue;
        return { ok: true, fragmentId: parsed.fragmentId || want, roots: parsed.roots, imageCount: parsed.imageCount, matchedBy: 'fragment' };
      }
      // 片段 id 缺失 / 对不上：按根主题内容校验，只有主题一致才采用，避免把上一次复制的内容粘进来
      if (htmlTitle && (!fid || !want || fid !== want)) {
        parsed = parsed || parseCache(obj);
        if (cacheMatchesHtmlTitle(parsed, htmlTitle) && parsed.roots.length) {
          return { ok: true, fragmentId: parsed.fragmentId || want || '', roots: parsed.roots, imageCount: parsed.imageCount, matchedBy: 'title' };
        }
      }
    }
  }
  if (!want) return { ok: false, reason: 'no-fragment-id' };
  return { ok: false, reason: sawCache ? 'stale-xmind-cache' : 'unreadable-xmind-cache' };
}

export function extractXmindFragmentId(html) {
  return fragmentIdFromHtml(html);
}
