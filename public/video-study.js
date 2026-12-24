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

const cleanText = (v, max) => String(v ?? '').trim().replace(/\s+/g, ' ').slice(0, max);

/** 清洗区域标签：丢弃无效区间、去重 id、限制数量（最多 40 个）；不修改原数组 */
export function normalizeVideoRegions(raw) {
  if (!Array.isArray(raw)) return [];
  const seenIds = new Set();
  const out = [];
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
      id = 'r' + Math.random().toString(36).slice(2, 8) + out.length.toString(36);
    }
    seenIds.add(id);
    out.push({ id, label, start, end });
    if (out.length >= 40) break;
  }
  return out;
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
