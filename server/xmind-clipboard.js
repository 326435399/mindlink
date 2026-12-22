// 读取 XMind 复制分支时写在本机 IndexedDB 里的剪贴板缓存。
//
// XMind 放到系统剪贴板的标准格式只有 text/plain + text/html；其中 HTML 只有层级文字，
// 不带图片。图片和每个主题的对应关系保存在 XMind 自己的 IndexedDB「xmind_clipboard」
// 记录里（Chromium blob 文件：15 字节头 + V8 序列化的 {doc, resources}）。
// 这里按 HTML 片段里的 xmind-vk-document-fragment-id 找到同一次复制的缓存，
// 还原带图片（以及备注 / 链接）的主题树；找不到就返回 ok:false，由前端降级为纯文字粘贴。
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
          files.push({ path: full, size: st.size, mtimeMs: st.mtimeMs });
        } catch { /* ignore */ }
      }
    }
  };
  walk(root, 0, false);
  return files;
}

function findBlobFiles() {
  const seen = new Set();
  const files = [];
  for (const root of profileRoots()) {
    for (const f of collectBlobFiles(root)) {
      if (seen.has(f.path)) continue;
      seen.add(f.path);
      files.push(f);
    }
  }
  files.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return files.slice(0, MAX_BLOB_FILES);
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
  const files = findBlobFiles();
  if (!files.length) return { ok: false, reason: 'no-xmind-cache' };
  let sawAny = false;
  for (const f of files) {
    if (f.size > MAX_BLOB_BYTES) continue;
    let buf;
    try { buf = fs.readFileSync(f.path); } catch { continue; }
    const obj = tryDeserialize(buf);
    if (!obj) continue;
    sawAny = true;
    const parsed = parseCache(obj);
    if (parsed.fragmentId && parsed.fragmentId !== want) continue;
    if (!parsed.fragmentId && files.length > 1) continue;
    if (!parsed.roots.length) continue;
    return { ok: true, fragmentId: parsed.fragmentId || want, roots: parsed.roots, imageCount: parsed.imageCount };
  }
  return { ok: false, reason: sawAny ? 'stale-xmind-cache' : 'unreadable-xmind-cache' };
}

export function extractXmindFragmentId(html) {
  return fragmentIdFromHtml(html);
}
