// 仓库层：脑图文件的读写、链接裁剪、反向链接、全局搜索、XMind 导入
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { unzipSync, strFromU8 } from 'fflate';

export const MAP_EXT = '.mind.json';
const NODE_FIELDS = [
  'style',
  'tags',
  'icons',
  'hyperLink',
  'expanded',
  'image',
  'branchColor',
  'dangerouslySetInnerHTML',
  'note',
  'metadata',
  'direction',
];

export function randomHex(bytes) {
  return crypto.randomBytes(bytes).toString('hex');
}

export function walkNodes(node, fn) {
  if (!node || typeof node !== 'object') return;
  fn(node);
  if (Array.isArray(node.children)) {
    for (const child of node.children) walkNodes(child, fn);
  }
}

export function findNode(root, id) {
  let found = null;
  walkNodes(root, (n) => {
    if (!found && n.id === id) found = n;
  });
  return found;
}

export function countNodes(root) {
  let count = 0;
  walkNodes(root, () => count++);
  return count;
}

function sanitizeNode(raw) {
  if (!raw || typeof raw !== 'object') return { id: randomHex(8), topic: '未命名' };
  const out = {
    id: String(raw.id ?? randomHex(8)),
    topic: String(raw.topic ?? ''),
  };
  for (const field of NODE_FIELDS) {
    if (raw[field] !== undefined) out[field] = raw[field];
  }
  if (Array.isArray(raw.children) && raw.children.length) {
    out.children = raw.children.map(sanitizeNode);
  }
  return out;
}

function sanitizeData(data) {
  if (!data || typeof data !== 'object' || !data.nodeData) {
    throw new Error('data.nodeData 缺失');
  }
  const out = { nodeData: sanitizeNode(data.nodeData) };
  if (data.direction !== undefined) out.direction = data.direction;
  if (Array.isArray(data.arrows) && data.arrows.length) out.arrows = data.arrows;
  if (Array.isArray(data.summaries) && data.summaries.length) out.summaries = data.summaries;
  return out;
}

function slugify(title) {
  const base = String(title || '未命名')
    .normalize('NFKC')
    .trim()
    .replace(/[\\/:*?"<>|]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40);
  return base || 'map';
}

function noteSnippet(text, terms, max = 72) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  const lower = clean.toLowerCase();
  let idx = -1;
  for (const term of terms) {
    const i = lower.indexOf(term);
    if (i >= 0 && (idx < 0 || i < idx)) idx = i;
  }
  if (idx < 0) return clean.slice(0, max);
  const start = Math.max(0, idx - 20);
  const end = Math.min(clean.length, start + max);
  return (start > 0 ? '…' : '') + clean.slice(start, end) + (end < clean.length ? '…' : '');
}

function extractXmindNote(t) {
  const n = t?.notes;
  if (!n) return '';
  if (typeof n === 'string') return n;
  if (typeof n.plain?.content === 'string') return n.plain.content;
  if (typeof n.realHTML?.content === 'string') {
    return n.realHTML.content.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  }
  return '';
}

function convertXmindTopic(t) {
  const node = {
    id: String(t?.id || randomHex(8)),
    topic: String(t?.title || '未命名'),
  };
  const note = extractXmindNote(t);
  if (note) node.note = note;
  if (typeof t?.href === 'string' && t.href) node.hyperLink = t.href;
  if (Array.isArray(t?.labels) && t.labels.length) {
    node.tags = t.labels.map((l) => (typeof l === 'string' ? l : String(l?.text || '') )).filter(Boolean);
  }
  const kids = Array.isArray(t?.children?.attached) ? t.children.attached.map(convertXmindTopic) : [];
  if (kids.length) node.children = kids;
  return node;
}

/**
 * 解析 .xmind（新版 zip + content.json）。返回 [{title, rootNode}]
 */
export function parseXmindBuffer(buffer) {
  let zip;
  try {
    zip = unzipSync(new Uint8Array(buffer));
  } catch {
    throw new Error('不是有效的 .xmind 文件（无法解压）');
  }
  const entry = zip['content.json'];
  if (!entry) {
    if (zip['content.xml']) {
      throw new Error('这是旧版 XMind 8 格式（content.xml），请先用 XMind 另存为新版 .xmind 再导入');
    }
    throw new Error('xmind 文件里找不到 content.json');
  }
  let json;
  try {
    json = JSON.parse(strFromU8(entry));
  } catch {
    throw new Error('content.json 解析失败');
  }
  const sheets = Array.isArray(json) ? json : Array.isArray(json?.sheets) ? json.sheets : [];
  const out = [];
  for (const sheet of sheets) {
    const rootTopic = sheet?.rootTopic;
    if (!rootTopic) continue;
    const rootNode = convertXmindTopic(rootTopic);
    const title = String(sheet.title || rootNode.topic || '导入的脑图').trim() || '导入的脑图';
    out.push({ title, rootNode });
  }
  if (!out.length) throw new Error('xmind 文件里没有可导入的画布');
  return out;
}

export class Vault {
  constructor(dir) {
    this.dir = path.resolve(dir);
    fs.mkdirSync(this.dir, { recursive: true });
    this.maps = new Map(); // id -> record (含内存字段 fileName)
    this.loadAll();
  }

  loadAll() {
    this.maps.clear();
    for (const name of fs.readdirSync(this.dir)) {
      if (!name.endsWith(MAP_EXT)) continue;
      const full = path.join(this.dir, name);
      try {
        const rec = JSON.parse(fs.readFileSync(full, 'utf8'));
        if (!rec?.id || !rec?.data?.nodeData) continue;
        rec.links = rec.links && typeof rec.links === 'object' ? rec.links : {};
        rec.title = String(rec.title || '未命名');
        rec.createdAt = rec.createdAt || new Date().toISOString();
        rec.updatedAt = rec.updatedAt || rec.createdAt;
        rec.fileName = name;
        this.maps.set(rec.id, rec);
      } catch (err) {
        console.warn(`[vault] 跳过损坏的文件 ${name}: ${err.message}`);
      }
    }
  }

  summary(rec) {
    return {
      id: rec.id,
      title: rec.title,
      fileName: rec.fileName,
      createdAt: rec.createdAt,
      updatedAt: rec.updatedAt,
      nodeCount: countNodes(rec.data?.nodeData),
    };
  }

  list() {
    return [...this.maps.values()]
      .map((m) => this.summary(m))
      .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  }

  serialize(rec) {
    return (
      JSON.stringify(
        {
          version: 1,
          id: rec.id,
          title: rec.title,
          createdAt: rec.createdAt,
          updatedAt: rec.updatedAt,
          data: rec.data,
          links: rec.links,
        },
        null,
        2
      ) + '\n'
    );
  }

  write(rec) {
    const full = path.join(this.dir, rec.fileName);
    const tmp = `${full}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmp, this.serialize(rec), 'utf8');
    fs.renameSync(tmp, full);
  }

  uniqueFileName(title, id) {
    const slug = slugify(title);
    let candidate = `${slug}-${id.slice(-4)}${MAP_EXT}`;
    let i = 1;
    while (fs.existsSync(path.join(this.dir, candidate))) {
      candidate = `${slug}-${id.slice(-4)}-${i++}${MAP_EXT}`;
    }
    return candidate;
  }

  createRecord(title, rootNode) {
    const cleanTitle = String(title || '未命名脑图').trim() || '未命名脑图';
    const id = 'm_' + randomHex(4);
    const now = new Date().toISOString();
    const rec = {
      id,
      title: cleanTitle,
      fileName: this.uniqueFileName(cleanTitle, id),
      createdAt: now,
      updatedAt: now,
      data: { nodeData: rootNode ?? { id: randomHex(8), topic: cleanTitle }, direction: 1 },
      links: {},
    };
    this.maps.set(id, rec);
    this.write(rec);
    return rec;
  }

  create(title) {
    return this.summary(this.createRecord(title));
  }

  get(id) {
    const rec = this.maps.get(id);
    if (!rec) return null;
    return {
      ...this.summary(rec),
      data: structuredClone(rec.data),
      links: structuredClone(rec.links),
      resolvedLinks: this.resolveLinks(rec),
    };
  }

  save(id, patch = {}) {
    const rec = this.maps.get(id);
    if (!rec) return null;
    if (typeof patch.title === 'string' && patch.title.trim()) rec.title = patch.title.trim();
    if (patch.data) rec.data = sanitizeData(patch.data);
    rec.links = this.pruneLinks(id, rec.data, patch.links ?? rec.links);
    rec.updatedAt = new Date().toISOString();
    this.write(rec);
    this.pruneIncoming(rec);
    return this.get(id);
  }

  delete(id) {
    const rec = this.maps.get(id);
    if (!rec) return false;
    fs.rmSync(path.join(this.dir, rec.fileName), { force: true });
    this.maps.delete(id);
    // 清掉其他图里指向它的链接
    for (const m of this.maps.values()) {
      if (this.removeLinksByPrefix(m, `${id}:`)) {
        m.updatedAt = new Date().toISOString();
        this.write(m);
      }
    }
    return true;
  }

  removeLinksByPrefix(rec, prefix) {
    let changed = false;
    for (const [nodeId, arr] of Object.entries(rec.links || {})) {
      const kept = arr.filter((l) => !(typeof l?.to === 'string' && l.to.startsWith(prefix)));
      if (kept.length !== arr.length) {
        changed = true;
        if (kept.length) rec.links[nodeId] = kept;
        else delete rec.links[nodeId];
      }
    }
    return changed;
  }

  pruneLinks(mapId, data, rawLinks) {
    const ownIds = new Set();
    walkNodes(data.nodeData, (n) => ownIds.add(n.id));
    const out = {};
    if (!rawLinks || typeof rawLinks !== 'object') return out;
    for (const [sourceId, arr] of Object.entries(rawLinks)) {
      if (!ownIds.has(sourceId) || !Array.isArray(arr)) continue;
      const kept = [];
      for (const l of arr) {
        if (!l || typeof l !== 'object') continue;
        if (typeof l.url === 'string' && l.url) {
          const item = { url: l.url };
          if (l.label) item.label = String(l.label);
          kept.push(item);
          continue;
        }
        if (typeof l.to !== 'string') continue;
        const sep = l.to.indexOf(':');
        if (sep <= 0) continue;
        const targetMapId = l.to.slice(0, sep);
        const targetNodeId = l.to.slice(sep + 1);
        if (!targetMapId || !targetNodeId) continue;
        if (targetMapId === mapId) {
          if (!ownIds.has(targetNodeId)) continue;
        } else {
          const targetMap = this.maps.get(targetMapId);
          if (!targetMap || !findNode(targetMap.data?.nodeData, targetNodeId)) continue;
        }
        const item = { to: l.to };
        if (l.label) item.label = String(l.label);
        kept.push(item);
      }
      if (kept.length) out[sourceId] = kept;
    }
    return out;
  }

  /** 目标图保存后，清掉其他图里指向“已不存在的节点”的链接 */
  pruneIncoming(targetRec) {
    const valid = new Set();
    walkNodes(targetRec.data.nodeData, (n) => valid.add(n.id));
    for (const m of this.maps.values()) {
      if (m.id === targetRec.id) continue;
      let changed = false;
      for (const [sourceId, arr] of Object.entries(m.links || {})) {
        const kept = arr.filter((l) => {
          if (typeof l?.to !== 'string' || !l.to.startsWith(targetRec.id + ':')) return true;
          return valid.has(l.to.slice(targetRec.id.length + 1));
        });
        if (kept.length !== arr.length) {
          changed = true;
          if (kept.length) m.links[sourceId] = kept;
          else delete m.links[sourceId];
        }
      }
      if (changed) {
        m.updatedAt = new Date().toISOString();
        this.write(m);
      }
    }
  }

  resolveLinks(rec) {
    const out = {};
    for (const [sourceId, arr] of Object.entries(rec.links || {})) {
      out[sourceId] = arr.map((l) => {
        if (l.url) return { type: 'url', url: l.url, label: l.label || l.url, exists: true };
        const sep = l.to.indexOf(':');
        const targetMapId = l.to.slice(0, sep);
        const targetNodeId = l.to.slice(sep + 1);
        const targetMap = this.maps.get(targetMapId);
        const targetNode = targetMap ? findNode(targetMap.data?.nodeData, targetNodeId) : null;
        return {
          type: 'node',
          to: l.to,
          mapId: targetMapId,
          nodeId: targetNodeId,
          mapTitle: targetMap?.title || '',
          label: l.label || (targetNode ? targetNode.topic || '（空主题）' : '（已失效）'),
          exists: Boolean(targetNode),
        };
      });
    }
    return out;
  }

  backlinks(mapId, nodeId) {
    const target = `${mapId}:${nodeId}`;
    const out = [];
    for (const m of this.maps.values()) {
      for (const [sourceId, arr] of Object.entries(m.links || {})) {
        if (!arr.some((l) => l?.to === target)) continue;
        const sourceNode = findNode(m.data?.nodeData, sourceId);
        if (!sourceNode) continue;
        out.push({
          mapId: m.id,
          mapTitle: m.title,
          nodeId: sourceId,
          topic: sourceNode.topic || '（空主题）',
        });
      }
    }
    return out;
  }

  search(query) {
    const raw = String(query ?? '').trim().toLowerCase();
    if (!raw) return [];
    const terms = raw.split(/\s+/).filter(Boolean);
    const results = [];
    for (const m of this.maps.values()) {
      walkNodes(m.data?.nodeData, (n) => {
        const tags = Array.isArray(n.tags) ? n.tags.map((t) => (typeof t === 'string' ? t : t?.text || '')) : [];
        const haystack = [n.topic || '', n.note || '', tags.join(' ')].join('\n').toLowerCase();
        if (!terms.every((t) => haystack.includes(t))) return;
        const topicLower = String(n.topic || '').toLowerCase();
        const topicHit = terms.some((t) => topicLower.includes(t));
        const snippet = n.note ? noteSnippet(n.note, terms) : '';
        results.push({
          mapId: m.id,
          mapTitle: m.title,
          nodeId: n.id,
          topic: n.topic || '（空主题）',
          field: topicHit ? 'topic' : 'note',
          snippet,
        });
      });
    }
    results.sort((a, b) => {
      if (a.field !== b.field) return a.field === 'topic' ? -1 : 1;
      if (a.topic.length !== b.topic.length) return a.topic.length - b.topic.length;
      return a.mapTitle.localeCompare(b.mapTitle, 'zh-CN');
    });
    return results.slice(0, 100);
  }

  importXmindBuffer(buffer) {
    const sheets = parseXmindBuffer(buffer);
    const created = [];
    for (const sheet of sheets) {
      const rec = this.createRecord(sheet.title, sheet.rootNode);
      created.push(this.summary(rec));
    }
    return created;
  }

  importXmindPath(filePath) {
    const full = path.resolve(String(filePath || ''));
    if (!fs.existsSync(full)) throw new Error(`文件不存在：${full}`);
    return this.importXmindBuffer(fs.readFileSync(full));
  }
}
