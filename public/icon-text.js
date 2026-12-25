// Weave 统一图标文案映射：界面文案里遗留的旧 emoji / 符号 → 自绘 soft-clay 图标（public/icons/ui-*.png，CSS 类 .wi-*）
// 主窗口（app.js）、星空图谱（graph.js）与测试共用这一份表；新增图标时只改这里与 style.css / build_icons.py。
export const EMOJI_TO_WI = {
  // 文件 / 文件夹 / 保存 / 历史
  '🆕': 'folder-plus', '📂': 'folder', '📁': 'folder', '🗂': 'folder', '🏠': 'home',
  '📥': 'download', '⬇': 'download', '⤓': 'download', '⤒': 'download', '💾': 'save',
  '🕘': 'clock', '🗑': 'trash', '♻': 'refresh', '↺': 'refresh', '↻': 'refresh', '🔁': 'refresh',
  '🔖': 'bookmark', '⭐': 'sparkle', '🌟': 'sparkle', '🏝': 'network', '🔹': 'pin', '🧹': 'list',
  '✈️': 'globe', '✈': 'globe', '⚖️': 'swap', '⚖': 'swap', '🗣': 'book', '📈': 'arrow-up', '📉': 'arrow-down', '📢': 'volume',
  // 文档 / 笔记 / 书
  '📄': 'doc', '📝': 'md', '📕': 'pdf', '📘': 'word', '📎': 'doc', '🗒': 'doc', '💬': 'doc',
  '📚': 'book', '📖': 'book', '🎓': 'book', '📋': 'list', '📦': 'package', '🥡': 'package',
  // 媒体
  '🖼': 'image', '📷': 'camera', '🎬': 'video', '🎵': 'audio', '▶': 'play', '⏸': 'pause',
  '🔊': 'volume', '🔇': 'mute', '⛶': 'expand', '⤢': 'expand',
  // 链接 / 窗口 / 导航
  '🔗': 'link', '🪟': 'window', '🌐': 'globe', '↗': 'external', '⧉': 'copy',
  '🔍': 'search', '👁': 'eye', '🏷': 'tag', '📌': 'pin', '📍': 'pin',
  '✏️': 'pencil', '✏': 'pencil', '✎': 'pencil',
  '✅': 'check', '✔': 'check', '✓': 'check',
  '✕': 'close', '✖': 'close', '×': 'close', '＋': 'plus', '+': 'plus',
  '⇄': 'swap', '🧩': 'sparkle', '✦': 'sparkle', '🚀': 'sparkle',
  '🎯': 'target', '🧭': 'target', '🧠': 'target', '🕸': 'network', '🌌': 'network',
  '⚠': 'warn',
  '◀': 'back', '↩': 'back', '↖': 'back', '⇤': 'back', '←': 'back', '→': 'forward',
  '⇥': 'forward', '↑': 'arrow-up', '↓': 'arrow-down',
};

/** 按长度倒序（避免 ⤓/↗ 等前缀先匹配到短键） */
export const ICON_KEYS = Object.keys(EMOJI_TO_WI).sort((a, b) => b.length - a.length);

/** 文本开头若是已知图标符号 → 返回对应 clay 图标名与剩余文字；否则 name 为空 */
export function splitLeadingIcon(text) {
  const raw = String(text ?? '');
  for (const key of ICON_KEYS) {
    if (!raw.startsWith(key)) continue;
    const next = raw.charAt(key.length);
    // 只在符号后面是结尾 / 空白 / 汉字 / 字母 / 常见开括号时当图标，避免把「×」等符号从公式或正文里误吞
    if (!next || /[\sA-Za-z\u4e00-\u9fff「（(]/.test(next)) {
      return { name: EMOJI_TO_WI[key], rest: raw.slice(key.length).replace(/^\s+/, '') };
    }
  }
  return { name: '', rest: raw };
}

/** 去掉文案里的图形 emoji（toast / 纯文本提示用：toast 不能渲染图片，只保留干净文字；方向箭头 ↑↓→ 等排版符号保留） */
const STRIP_KEYS = ICON_KEYS.filter((k) => k.codePointAt(0) >= 0x2300);
export function stripIconGlyphs(text) {
  let s = String(text ?? '');
  for (const key of STRIP_KEYS) {
    if (!s.includes(key)) continue;
    const out = [];
    let i = 0;
    while (i < s.length) {
      if (s.startsWith(key, i)) {
        const next = s.charAt(i + key.length);
        if (!next || /[\sA-Za-z\u4e00-\u9fff「（(]/.test(next)) {
          i += key.length;
          while (s.charAt(i) === ' ') i += 1;
          continue;
        }
      }
      out.push(s[i]);
      i += 1;
    }
    s = out.join('');
  }
  return s.replace(/ {2,}/g, ' ').trim();
}

/** 由图标名生成 span.wi.wi-<name>（供非 DOM 工厂环境复用） */
export function makeWiEl(doc, name, extra = '') {
  const s = doc.createElement('span');
  s.className = 'wi wi-' + name + (extra ? ' ' + extra : '');
  s.setAttribute('aria-hidden', 'true');
  return s;
}

/** 把「图标 + 文字」写入元素：文案开头有已映射符号就换成 clay 图标（否则按 fallbackIcon / 纯文字） */
export function setIconText(el, text, fallbackIcon = '') {
  if (!el) return el;
  const doc = el.ownerDocument;
  const { name, rest } = splitLeadingIcon(text);
  const icon = name || fallbackIcon;
  el.textContent = '';
  if (icon) el.appendChild(makeWiEl(doc, icon));
  if (rest) el.appendChild(doc.createTextNode(rest));
  return el;
}
