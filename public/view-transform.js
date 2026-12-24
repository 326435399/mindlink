// 画布视图 transform 的解析与格式化（纯函数，供 app.js 与单元测试共用）
//
// 背景：MindElixir 的 .map-canvas transform 形如 translate3d(xpx, ypx, 0) scale(s)。
// 浏览器会把极小的浮点数序列化成科学计数法（例如 2.84217e-14px）。旧实现用 [\d.]+
// 抓数字，碰到科学计数法整段匹配失败，平移被误读成 (0, 0)；下一次缩放 / 聚焦 / 居中
// 按错误坐标重新计算，画布会被甩出视野（看起来一片空白，重新点开才恢复）。
const NUM = '(-?(?:\\d+\\.?\\d*|\\.\\d+)(?:e[+-]?\\d+)?)';
const TRANSLATE_RE = new RegExp(`translate(?:3d)?\\(\\s*${NUM}px[,\\s]+${NUM}px`, 'i');
const SCALE_RE = new RegExp(`scale\\(\\s*${NUM}`, 'i');
const MATRIX_RE = /matrix\(([^)]+)\)/i;
const MATRIX3D_RE = /matrix3d\(([^)]+)\)/i;

function safeScale(value, fallback = 1) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/**
 * 解析 transform 字符串（兼容 translate3d / translate 内联写法，以及 matrix / matrix3d 计算值）。
 * 返回 { x, y, scale }；无法解析的字段回退为 0 / fallbackScale。
 */
export function parseCanvasTransform(raw, fallbackScale = 1) {
  const text = String(raw || '').trim();
  const base = safeScale(fallbackScale, 1);
  if (!text || text === 'none') return { x: 0, y: 0, scale: base };

  const m3 = MATRIX3D_RE.exec(text);
  if (m3) {
    const v = m3[1].split(',').map((s) => Number(s.trim()));
    if (v.length === 16 && v.every((n) => Number.isFinite(n))) {
      return { x: v[12], y: v[13], scale: safeScale(Math.hypot(v[0], v[1]), base) };
    }
  }
  const m = MATRIX_RE.exec(text);
  if (m) {
    const v = m[1].split(',').map((s) => Number(s.trim()));
    if (v.length === 6 && v.every((n) => Number.isFinite(n))) {
      return { x: v[4], y: v[5], scale: safeScale(Math.hypot(v[0], v[1]), base) };
    }
  }
  const t = TRANSLATE_RE.exec(text);
  const sm = SCALE_RE.exec(text);
  const scale = sm ? safeScale(Number(sm[1]), base) : base;
  return {
    x: t ? Number(t[1]) : 0,
    y: t ? Number(t[2]) : 0,
    scale,
  };
}

function formatNumber(value, digits) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '0';
  const r = Number(n.toFixed(digits));
  return r === 0 ? '0' : String(r); // 归零 -0 与极小值，避免出现科学计数法
}

/** 生成归一化的 transform 字符串：坐标保留 2 位小数、缩放保留 5 位小数，极小值归零 */
export function formatCanvasTransform(x, y, scale) {
  const s = fmtScale(scale);
  return `translate3d(${formatNumber(x, 2)}px, ${formatNumber(y, 2)}px, 0px) scale(${formatNumber(s, 5)})`;
}

function fmtScale(scale) {
  const n = Number(scale);
  if (!Number.isFinite(n) || n <= 0) return 1;
  return Math.min(100, Math.max(0.01, n));
}
