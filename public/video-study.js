// 视频学习辅助（纯函数，供 app.js 与单元测试共用）：
// - 视频区域标签（片段）：{ id, label, start, end }（秒）
// - 本地字幕：SRT → WebVTT 转换、编码兜底（UTF-8 / GB18030）

export function formatVideoTime(value) {
  const n = Math.max(0, Number(value) || 0);
  const total = Math.floor(n + 1e-6);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = h ? String(m).padStart(2, '0') : String(m);
  return `${h ? h + ':' : ''}${mm}:${String(s).padStart(2, '0')}`;
}

/** 片段起止时间显示：和 formatVideoTime 一样，但带小数秒时保留 1 位小数（如 0:01.4），避免短片段四舍五入后看不出差别 */
export function formatClipTime(value) {
  const n = Math.max(0, Number(value) || 0);
  const base = formatVideoTime(n);
  const frac = Math.round((n - Math.floor(n + 1e-6)) * 10);
  if (frac <= 0) return base;
  if (frac >= 10) return formatVideoTime(n + 0.1);
  return `${base}.${frac}`;
}

/** 解析时间输入：纯秒数（12.5）或 mm:ss / hh:mm:ss；无效返回 NaN */
export function parseVideoTimeInput(input) {
  const raw = String(input ?? '').trim().replace(/，/g, '.').replace(/：/g, ':');
  if (!raw) return NaN;
  if (/^\d+(?:\.\d+)?$/.test(raw)) return Number(raw);
  const parts = raw.split(':');
  if (parts.length < 2 || parts.length > 3) return NaN;
  let sec = 0;
  for (const p of parts) {
    if (!/^\d+(?:\.\d+)?$/.test(p)) return NaN;
    sec = sec * 60 + Number(p);
  }
  return sec;
}

/**
 * 视频附件上的片段区间：{ start, end }（秒，原视频时间轴上的绝对时间）
 * 用于「片段子节点」：子节点的视频附件与父节点共用同一份原视频，只播放 [start, end] 这一段。
 * 无效（缺字段 / 非数字 / end <= start）返回 null。
 */
export function normalizeVideoClip(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const toSec = (v) => (typeof v === 'string' ? parseVideoTimeInput(v) : Number(v));
  const sRaw = toSec(raw.start);
  const eRaw = toSec(raw.end);
  if (!Number.isFinite(sRaw) || !Number.isFinite(eRaw)) return null;
  const start = Math.min(24 * 3600, Math.round(Math.max(0, sRaw) * 100) / 100);
  const end = Math.min(24 * 3600, Math.round(Math.max(0, eRaw) * 100) / 100);
  if (!(end > start + 0.01)) return null;
  return { start, end };
}

/** 片段区间夹进视频时长内（duration 无效按不限）；无效片段返回 null */
export function videoClipBounds(clip, duration = Infinity) {
  const c = normalizeVideoClip(clip);
  if (!c) return null;
  const max = Number.isFinite(Number(duration)) && Number(duration) > 0 ? Number(duration) : Infinity;
  const start = Math.min(c.start, max);
  const end = Math.min(c.end, max);
  if (!(end > start + 0.01)) return null;
  return { start, end };
}

export const VIDEO_BOOKMARK_LIMIT = 200; // 单个视频附件最多保存的书签 / 范围段书签数

/**
 * 清洗视频书签：{ id, label, at, end? }（秒，原视频时间轴绝对时间）
 * - at = 书签要跳转到的播放位置（时间点书签）；end 存在且 > at 时表示范围段书签（单击从 at 播到 end）
 * - 无效条目丢弃、id 安全化去重、label 截断、最多 200 个；不修改原数组
 */
export function normalizeVideoBookmarks(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const b of raw) {
    if (!b || typeof b !== 'object') continue;
    const atRaw = typeof b.at === 'string' ? parseVideoTimeInput(b.at) : Number(b.at);
    if (!Number.isFinite(atRaw)) continue;
    const at = Math.min(24 * 3600, Math.round(Math.max(0, atRaw) * 100) / 100);
    let end;
    if (b.end !== undefined && b.end !== null && b.end !== '') {
      const endRaw = typeof b.end === 'string' ? parseVideoTimeInput(b.end) : Number(b.end);
      if (Number.isFinite(endRaw)) {
        const e = Math.min(24 * 3600, Math.round(Math.max(0, endRaw) * 100) / 100);
        if (e > at + 0.05) end = e;
      }
    }
    let id = String(b.id ?? '').trim();
    if (!/^[a-z0-9_-]{1,32}$/i.test(id) || seen.has(id)) {
      id = 'vb' + Math.random().toString(36).slice(2, 8) + out.length.toString(36);
    }
    seen.add(id);
    const item = { id, label: cleanText(b.label ?? b.name, 80) || '书签', at };
    if (end !== undefined) item.end = end;
    out.push(item);
    if (out.length >= VIDEO_BOOKMARK_LIMIT) break;
  }
  return out;
}

export const VIDEO_REGION_LIMIT = 2000; // 单个视频最多保存的区域标签数（每个片段只是一段引用，不复制视频）
export const VIDEO_REGION_MAX_DEPTH = 8; // 片段最多嵌套 8 层（父片段里继续切子片段）
export const DEFAULT_FPS = 30;

const cleanText = (v, max) => String(v ?? '').trim().replace(/\s+/g, ' ').slice(0, max);
const THUMB_RE = /^\/assets\/[A-Za-z0-9._-]{1,160}$/;

/**
 * 清洗区域标签（片段）：{ id, label, start, end, parent?, thumb? }
 * - 片段只是原视频上的时间区间引用，不复制视频文件；子片段通过 parent 指向父片段（id），时间范围必须落在父片段内
 * - 无效区间丢弃、id 安全化、最多 2000 个、嵌套最多 8 层；不修改原数组
 * - 父片段不存在 / 越界 / 成环时只丢弃 parent 关系（片段本身保留为顶层片段）
 */
export function normalizeVideoRegions(raw) {
  if (!Array.isArray(raw)) return [];
  const seenIds = new Set();
  const parsed = [];
  for (const r of raw) {
    if (!r || typeof r !== 'object') continue;
    const sRaw = typeof r.start === 'string' ? parseVideoTimeInput(r.start) : Number(r.start);
    const eRaw = typeof r.end === 'string' ? parseVideoTimeInput(r.end) : Number(r.end);
    if (!Number.isFinite(sRaw) || !Number.isFinite(eRaw)) continue;
    const start = Math.round(Math.max(0, sRaw) * 100) / 100;
    const end = Math.round(Math.max(0, eRaw) * 100) / 100;
    if (!(end > start)) continue;
    const label = cleanText(r.label ?? r.name, 60) || '视频区域';
    let id = String(r.id ?? '').trim();
    if (!/^[a-z0-9_-]{1,32}$/i.test(id) || seenIds.has(id)) {
      id = 'r' + Math.random().toString(36).slice(2, 8) + parsed.length.toString(36);
    }
    seenIds.add(id);
    const item = { id, label, start, end };
    const thumb = typeof r.thumb === 'string' ? r.thumb.trim() : '';
    if (THUMB_RE.test(thumb)) item.thumb = thumb;
    const parent = typeof r.parent === 'string' ? r.parent.trim() : '';
    parsed.push({ item, parent: parent && parent !== id ? parent : '' });
    if (parsed.length >= VIDEO_REGION_LIMIT) break;
  }
  const byId = new Map(parsed.map((p) => [p.item.id, p.item]));
  const parentOf = new Map(parsed.map((p) => [p.item.id, p.parent]));
  for (const p of parsed) {
    const pid = p.parent;
    if (!pid || !byId.has(pid)) continue;
    const parent = byId.get(pid);
    // 子片段必须完全落在父片段的时间范围内
    if (p.item.start < parent.start - 0.005 || p.item.end > parent.end + 0.005) continue;
    // 沿父链检查环与深度上限
    let cur = parent;
    let depth = 0;
    let ok = true;
    const visited = new Set([p.item.id]);
    while (cur) {
      if (visited.has(cur.id)) { ok = false; break; }
      visited.add(cur.id);
      depth++;
      if (depth > VIDEO_REGION_MAX_DEPTH) { ok = false; break; }
      const nextId = parentOf.get(cur.id);
      cur = nextId && nextId !== cur.id ? byId.get(nextId) : null;
    }
    if (!ok) continue;
    p.item.parent = pid;
  }
  return parsed.map((p) => p.item);
}

/** 把区域标签按父子关系排成深度优先顺序（父片段后面紧跟它的子片段）；每项带深度与完整路径名 */
export function flattenVideoRegions(regions) {
  const list = Array.isArray(regions) ? regions : [];
  const byId = new Map();
  for (const r of list) if (r?.id) byId.set(r.id, r);
  const orderIndex = new Map(list.map((r, i) => [r, i]));
  const children = new Map();
  const roots = [];
  for (const r of list) {
    if (!r) continue;
    const pid = r.parent && r.parent !== r.id && byId.has(r.parent) ? r.parent : '';
    if (pid) {
      if (!children.has(pid)) children.set(pid, []);
      children.get(pid).push(r);
    } else {
      roots.push(r);
    }
  }
  const out = [];
  const visited = new Set();
  const walk = (r, depth, prefix) => {
    if (!r || visited.has(r)) return;
    visited.add(r);
    const path = [...prefix, r.label || '片段'];
    out.push({ region: r, depth, path });
    const kids = (children.get(r.id) || []).slice().sort((a, b) => (orderIndex.get(a) ?? 0) - (orderIndex.get(b) ?? 0));
    for (const k of kids) walk(k, depth + 1, path);
  };
  roots.slice().sort((a, b) => (orderIndex.get(a) ?? 0) - (orderIndex.get(b) ?? 0)).forEach((r) => walk(r, 0, []));
  // 兜底：理论上 normalize 后不会有游离在环里的片段，仍按原顺序补出来，避免丢失显示
  for (const r of list) if (r && !visited.has(r)) walk(r, 0, []);
  return out;
}

/** 某个片段的所有祖先（从顶层到直接父级） */
export function ancestorVideoRegions(regions, id) {
  const byId = new Map((Array.isArray(regions) ? regions : []).map((r) => [r?.id, r]));
  const chain = [];
  let cur = byId.get(id);
  const seen = new Set();
  while (cur?.parent && byId.has(cur.parent) && !seen.has(cur.id)) {
    seen.add(cur.id);
    cur = byId.get(cur.parent);
    chain.unshift(cur);
  }
  return chain;
}

/** 把时间夹进 [0, duration]（duration 无效按不限） */
export function clampVideoTime(value, duration = Infinity) {
  const n = Number(value);
  const t = Number.isFinite(n) ? n : 0;
  const max = Number.isFinite(Number(duration)) && Number(duration) > 0 ? Number(duration) : Infinity;
  return Math.round(Math.min(Math.max(0, t), max) * 1000) / 1000;
}

/** 一帧的时长（秒）：默认 30fps，fps 异常时回退 30 */
export function frameStepSeconds(fps = DEFAULT_FPS) {
  const f = Number(fps);
  return 1 / (Number.isFinite(f) && f >= 5 && f <= 240 ? f : DEFAULT_FPS);
}

/** 逐帧前进 / 后退：direction=+1 下一帧、-1 上一帧；夹在视频时长内，避免浮点尾巴 */
export function stepVideoTime(current, direction, fps = DEFAULT_FPS, duration = Infinity) {
  const dir = direction < 0 ? -1 : 1;
  const raw = (Number(current) || 0) + dir * frameStepSeconds(fps);
  return clampVideoTime(raw, duration);
}

/** 把片段夹进视频时长内；返回可播放的 { start, end } */
export function regionBounds(region, duration = Infinity) {
  const max = Number.isFinite(Number(duration)) && Number(duration) > 0 ? Number(duration) : Infinity;
  const start = Math.min(Math.max(0, Number(region?.start) || 0), max);
  const end = Math.min(Math.max(start, Number(region?.end) || start), max);
  return { start, end };
}

const hasReplacement = (text) => (text.match(/\uFFFD/g) || []).length > Math.max(2, text.length * 0.01);

/** 字幕字节解码：优先 UTF-8；乱码（常见 GBK 字幕）时回退 GB18030 */
export function decodeSubtitleBytes(bytes) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let text = new TextDecoder('utf-8').decode(data);
  if (hasReplacement(text)) {
    try {
      const alt = new TextDecoder('gb18030').decode(data);
      if (!hasReplacement(alt)) text = alt;
    } catch { /* ignore */ }
  }
  return text;
}

/** 把 SRT / VTT 文本归一成浏览器 <track> 可用的 WebVTT；无法识别返回空串 */
export function normalizeSubtitleText(input) {
  let text = String(input ?? '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const trimmed = text.trimStart();
  if (!trimmed) return '';
  const isVtt = /^WEBVTT(?:\s|$)/i.test(trimmed);
  if (isVtt) {
    text = text.replace(/(\d{1,2}:\d{2}:\d{2}),(\d{1,3})/g, '$1.$2');
  } else {
    // SRT：cue 序号行后面紧跟时间轴 → 去掉序号行；时间戳逗号改点；补 WEBVTT 头
    if (!/-->/.test(text)) return '';
    text = text.replace(/(^|\n)[ \t]*\d+[ \t]*\n(?=[ \t]*\d{1,2}:\d{2}:\d{2}[,.]\d{1,3}[ \t]*-->)/g, '$1');
    text = text.replace(/(\d{1,2}:\d{2}:\d{2}),(\d{1,3})/g, '$1.$2');
    text = 'WEBVTT\n\n' + text.replace(/^\n+/, '');
  }
  text = text.trim();
  if (!/-->/.test(text)) return '';
  return text + '\n';
}
