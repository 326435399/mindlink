// Weave 星空图谱 · 星系视图：逐级钻取（全部星系 → 领域星系 → 文件夹星系 → 文件星系 → 文件双链图谱）
// - 知识图谱（主视图）侧重整理（父子层级）；星空图谱侧重关联：只画跳转双链（显式节点链接 + 行内 mindlink://），父子关系不是链接、不进入星空图谱
// - 每一层只画当前星系及它的下一层，点天体 / 顶部层级路径前进（更小星系）或后退（更大星系），转场方向不同
// - 文件内部（scope=outline）= 双链图谱：参与双链的本文件节点 + 被链接到的其他文件节点，按所属分支 / 外部文件分簇，只画双链边
// - 旧版能力保留：悬停节点内容预览卡（图片/富文本/附件）、右侧节点内容预览、聚焦 N 层链条、与主窗口跳转联动
import { openWithSystemApp } from '/static/open-utils.js';
import { initHoverTips } from '/static/hover-tip.js';
import { EMOJI_TO_WI, splitLeadingIcon, stripIconGlyphs } from '/static/icon-text.js';

const PAGE = new URLSearchParams(location.search);
const INIT_MAP_ID = PAGE.get('mapId') || '';
const INIT_FROM_ID = (() => { const f = PAGE.get('from') || ''; return INIT_MAP_ID && f && f !== INIT_MAP_ID ? f : ''; })(); // 跳转来源文件：在文件星系里用橙色描边 +「来自」标出
const INIT_NODE_ID = PAGE.get('node') || PAGE.get('nodeId') || ''; // 右键「在星空图谱中显示」直达节点
const EMBED = PAGE.has('embed');
const INIT_SCOPE = (() => {
  const s = PAGE.get('scope');
  if (s === 'outline' && INIT_MAP_ID) return 'outline';
  if (s === 'domains' || s === 'maps') return 'domains';
  if (s === 'file' || s === 'map' || s === 'outline') return INIT_MAP_ID ? 'file' : 'domains';
  return INIT_MAP_ID ? 'file' : 'domains';
})();

// 17 个领域用固定色板（按领域顺序：文件数从多到少）；同一领域的文件夹 / 文件继承同一种颜色（深空底上更亮的星云色）
const DOMAIN_COLORS = [
  '#4a8f68', '#d08a3e', '#4a7fb8', '#b4657a', '#7a68b8', '#2f8f95', '#c7a03c', '#c06c9e',
  '#6fa04a', '#6b7f9e', '#3d99ad', '#9a6fbd', '#3f9b7a', '#cc7a4a', '#4f8fc4', '#b8638f',
  '#7f8a56',
];
const MARK_COLOR = '#d98a1f';
// 当前文件用橙色大星（不再区分父/子/孙）：星系图只表达链接关系；来源文件用橙色描边 +「来自」标出
const CURRENT_COLOR = '#e8792b';
const RELATION_LEGEND = '橙色大星 = 当前文件 · 橙边 = 来源文件（刚从它跳来）· 星越大链接越多';
const DOMAIN_LEGEND = '星越大 = 链接越多 · 连线越粗 = 链接越多';
const REVEAL_MS = 460;        // 进入星系时新天体淡入 / 星门光环时长
const ANIM_MS = 620;          // 镜头拉近 / 拉远时长
const REDUCED_MOTION = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)').matches : false;
const TAU = Math.PI * 2;
const RELATED_DIRECT_MAX = 20; // 关联文件超过 20 个才按文件夹归组（真实库里只有 17 个枢纽文件会触发）
const DOMAIN_DIRECT_MAX = 12;  // 领域内文件 ≤ 12 个时展开直接显示文件，否则按一级文件夹归组
const SEARCH_LIMIT = 30;
const SEARCH_FILE_LIMIT = 12; // 文件命中最多列出的条数（全库文件可能很多）
const FONT = '"Microsoft YaHei", "PingFang SC", "Noto Sans SC", system-ui, sans-serif';

const $ = (id) => document.getElementById(id);
const els = {
  app: $('graphApp'),
  canvas: $('gCanvas'),
  crumb: $('gCrumb'),
  modeBar: $('gModeBar'),
  linkBar: $('gLinkBar'),
  tip: $('gTip'),
  hover: $('gHover'),
  empty: $('gEmpty'),
  side: $('gSide'),
  detail: $('gDetail'),
  preview: $('gPreview'),
  sideToggle: $('gSideToggle'),
  dock: $('gDock'),
  search: $('gSearch'),
  scope: $('gScope'),
  expandMarks: $('gExpandMarks'),
  depth: $('gDepth'),
  focusBtn: $('gFocus'),
  back: $('gBack'),
  fit: $('gFit'),
  refresh: $('gRefresh'),
  stats: $('gStats'),
  nodeMenu: $('gNodeMenu'),
  assetMenu: $('gAssetMenu'),
  lightbox: $('gLightbox'),
  lbClose: $('gLbClose'),
  lbImg: $('gLbImg'),
  lbCaption: $('gLbCaption'),
  lbOpen: $('gLbOpen'),
  mediaModal: $('gMediaModal'),
  mediaModalTitle: $('gMediaTitle'),
  mediaModalBody: $('gMediaBody'),
  mediaModalExternal: $('gMediaExternal'),
  mediaModalClose: $('gMediaClose'),
  toast: $('gToast'),
};

const state = {
  scope: INIT_SCOPE, // 'file' | 'outline'（当前文件的跳转双链图谱） | 'domains'
  mapId: INIT_MAP_ID || null, // 当前文件（关联网络 / 双链图谱）的中心文件
  fromMapId: INIT_FROM_ID || null, // 跳转来源文件：文件星系里给它加橙色描边 +「来自」（不改变层级）
  lastFileMapId: INIT_MAP_ID || null,
  data: null,
  mapsById: new Map(),
  domainsByKey: new Map(),
  domainGroups: new Map(), // domainKey -> [{key,label,full,files,fileCount,nodeCount}]
  relIndex: new Map(), // mapId -> Map(otherId -> {mapId,out,in,strength})
  linkNodes: [], // 双链图谱节点（本文件参与双链的节点 + 被链接到的其他文件节点）
  linkByKey: new Map(), // lkey -> 双链节点
  // 视图
  nodes: [],
  byKey: new Map(),
  edges: [], // 聚合后的可见连线 {source,target,weight,out,back}
  membership: [], // 星系核 → 子天体（包含关系，虚线 / 星轨）
  orbits: [], // 星轨圆 {x,y,r,color}
  containerOf: new Map(), // mapId -> 当前可见的容器节点 id
  expandedDomains: new Set(), // 已进入的领域（一次一个）
  focusGroupKey: null, // 领域内已进入的文件夹星系 key
  fileCrumbCtx: null, // 当前文件所属领域 / 文件夹层级（由文件元信息推导）
  fileFocusGroup: null, // 文件关联网络里已进入的「关联文件夹星系」group key
  pos: new Map(), // 手动拖动过的节点位置 key -> {x,y}
  // 交互
  selectedKey: null,
  hoverKey: null,
  search: '',
  searchHits: null, // 全库搜索结果（文件命中 + 节点命中）
  searchFiles: null, // 全库文件命中（标题 / 文件夹 / 领域）
  searchNodeHits: null, // /api/search 节点命中（标题 / 备注 / 标签）
  searchLoading: false,
  searchError: '',
  matches: null, // Set(节点 id)
  matchContainers: null, // Set(可见容器节点 id)
  orphanPanel: false, // 右侧「孤岛文件」列表
  globalMaps: null, // 全库文件列表（搜索 / 孤岛 / 按链接量定大小用）
  globalLinkWeight: null, // Map(mapId -> 跨文件链接总量)
  _globalIndexPromise: null,
  trail: [], // 面包屑（buildCrumbs 结果）
  tr: { x: 0, y: 0, k: 1 },
  anim: null, // 镜头补间 {from,to,start,dur,dir}
  revealAt: 0, // 新一层天体的淡入起点（0 = 未在转场）
  revealFocus: null,
  revealDir: 'in', // 转场方向：'in' = 进入更小星系（镜头拉近），'out' = 回到更大星系（镜头拉远）
  lastTransition: null, // 最近一次转场 {dir, at}（供提示与测试）
  rafId: 0,
  cssW: 0,
  cssH: 0,
  drag: null,
  hoverSx: 0,
  hoverSy: 0,
  navBack: [],
  pairToken: 0,
  pairCache: new Map(),
  menuKey: null,
  // 旧版恢复：节点内容预览 / 悬停卡 / 聚焦 N 层
  mapCache: new Map(), // mapId -> 完整记录（节点内容预览按需读取，最多缓存 8 份）
  previewToken: 0,
  hoverToken: 0,
  lightboxSrc: '',
  mediaModalItem: null,
  focusMode: null, // null | 'hops'（沿双链跳 N 层，只看这条链条网络）
  expandMarks: false, // 标记节点默认作为最终节点不展开子树；勾选「展开标记节点」后恢复完整双链
  focusRoot: null, // 聚焦根节点 id
  focusSet: null, // Set(nodeId)：聚焦模式下允许显示的节点
  rerootOnClick: false, // 聚焦模式下点其它节点是否换根（默认关：只查看详情）
  linkFrom: null, // 建链模式：已选中的源节点 id（再点另一个双链节点即建立双向双链）
  linkBusy: false,
};

// ---------------- 小工具 ----------------
// 这些类里放的是文件 / 节点自身的内容文字（可能是用户写的 emoji），不做自动图标替换
const RAW_TEXT_CLS = /(^|\s)(gd-topic|gd-pair-btn|gd-hit-title|gd-hit-path|gh-map|gh-file-title|gp-file-title|np-text|outline-root|txt)(\s|$)/;
function make(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) {
    if (typeof text === 'string' && !(className && RAW_TEXT_CLS.test(className))) gIconLabel(el, text);
    else el.textContent = text;
  }
  return el;
}
// 与主界面一致的 soft-clay 图标（/static/icons/ui-*.png，映射表在 /static/icon-text.js；class 在 style.css 的 .wi 系列）
function gwi(name, extra = '') {
  const s = make('span', 'wi wi-' + name + (extra ? ' ' + extra : ''));
  s.setAttribute('aria-hidden', 'true');
  return s;
}
/** 文本开头的旧 emoji → clay 图标 + 文字（未知符号保持原样） */
function gIconLabel(el, text, fallbackIcon) {
  const raw = String(text ?? '');
  const { name, rest } = splitLeadingIcon(raw);
  el.textContent = '';
  const icon = name || fallbackIcon;
  if (icon) el.appendChild(gwi(icon));
  if (rest) el.appendChild(document.createTextNode(rest));
  return el;
}
function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }
function truncate(text, max) {
  const s = String(text ?? '');
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}
function fmt(n) { return Number(n || 0).toLocaleString('en-US'); }

// 标签最多折两行：优先在「（」「·」「-」或空格处断开（如 Maya · 界面与基础操作（1/2）→ 两行），否则硬截断
function wrap2(text, maxChars) {
  const s = String(text ?? '');
  if (s.length <= maxChars) return [s];
  const win = s.slice(0, maxChars + 5);
  let cut = -1;
  for (const ch of ['（', '(', ' · ', '·', ' - ', '-', ' ', '：', ':']) {
    const i = win.lastIndexOf(ch);
    if (i >= Math.max(4, Math.floor(maxChars * 0.45)) && i > cut) cut = i;
  }
  if (cut < 3) cut = maxChars;
  let first = s.slice(0, cut).trim();
  let rest = s.slice(cut).trim();
  if (rest.startsWith('·')) rest = rest.replace(/^·\s*/, '');
  if (!rest) return [truncate(first, maxChars)];
  if (first.length > maxChars + 3) first = truncate(first, maxChars + 2);
  return [first, truncate(rest, maxChars)];
}
function colorOfIndex(i) {
  const n = DOMAIN_COLORS.length;
  const k = ((Math.trunc(Number(i) || 0) % n) + n) % n;
  return DOMAIN_COLORS[k];
}
function hexAlpha(hex, a) {
  const m = /^#([0-9a-f]{6})$/i.exec(String(hex || ''));
  if (!m) return `rgba(100,116,139,${a})`;
  const v = parseInt(m[1], 16);
  return `rgba(${(v >> 16) & 255},${(v >> 8) & 255},${v & 255},${a})`;
}
function mixHex(a, b, t) {
  const pa = /^#([0-9a-f]{6})$/i.exec(String(a || ''));
  const pb = /^#([0-9a-f]{6})$/i.exec(String(b || ''));
  if (!pa || !pb) return a;
  const va = parseInt(pa[1], 16);
  const vb = parseInt(pb[1], 16);
  const mix = (sa, sb) => Math.round(sa + (sb - sa) * t);
  const r = mix((va >> 16) & 255, (vb >> 16) & 255);
  const g = mix((va >> 8) & 255, (vb >> 8) & 255);
  const bl = mix(va & 255, vb & 255);
  return '#' + [r, g, bl].map((v) => clamp(v, 0, 255).toString(16).padStart(2, '0')).join('');
}
function hash01(str) {
  let h = 2166136261;
  const s = String(str || '');
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 100003) / 100003;
}
function easeOutCubic(t) { return 1 - Math.pow(1 - clamp(t, 0, 1), 3); }
function easeInOutCubic(t) {
  const x = clamp(t, 0, 1);
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

let toastTimer = null;
function toast(message, ms = 2600) {
  if (!els.toast) return;
  els.toast.textContent = stripIconGlyphs(message);
  els.toast.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.add('hidden'), ms);
}

// ---------------- 旧版保留能力：节点内容预览（悬停卡 + 右侧预览）、内置查看器、聚焦 N 层 ----------------
// 统一打开约定：单击 = 内置查看；Shift+单击 = 用系统默认程序打开（本地附件）/ 浏览器打开（网页）；右键 = 资源菜单
async function openExternally(url, title = '') {
  if (!url) return;
  try {
    const r = await openWithSystemApp(url, { title });
    if (r.kind === 'asset') toast(`已用系统默认程序打开${title ? '「' + title + '」' : '附件'}`, 2600);
  } catch (err) {
    toast('用系统默认程序打开失败：' + (err?.message || err));
  }
}

function openGraphLightbox(src, caption = '') {
  if (!src || !els.lightbox) return;
  state.lightboxSrc = src;
  els.lbImg.src = src;
  els.lbCaption.textContent = caption || '';
  els.lightbox.classList.remove('hidden');
  hideHoverCard();
}

function closeGraphLightbox() {
  if (!els.lightbox) return;
  els.lightbox.classList.add('hidden');
  els.lbImg?.removeAttribute('src');
  state.lightboxSrc = '';
}

async function copyTextValue(text) {
  const value = String(text ?? '');
  if (!value) return false;
  try {
    if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(value); return true; }
  } catch { /* 回退 */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = value;
    ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
    return true;
  } catch { return false; }
}

function isLocalAsset(item) {
  return item && item.kind !== 'url' && /^\/assets\//i.test(String(item.url || ''));
}

async function copyGraphAssetPath(item) {
  try {
    const res = await fetch('/api/asset-path?url=' + encodeURIComponent(String(item.url || '')));
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    const ok = await copyTextValue(data.path);
    toast(ok ? `已复制文件路径：${data.path}` : `文件路径：${data.path}`, ok ? 3600 : 6000);
  } catch (err) {
    toast('获取文件路径失败：' + (err?.message || err));
  }
}

async function revealGraphAsset(item) {
  try {
    const res = await fetch('/api/reveal', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: String(item.url || '') }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    if (data.opened) {
      toast('已在文件管理器中定位这个文件：' + (data.file || ''), 3400);
      return;
    }
    const path = data.file || data.dir || '';
    const ok = await copyTextValue(path);
    toast(ok ? `系统没有打开文件管理器，已复制完整路径：${path}` : `文件位置：${path}`, ok ? 5600 : 7000);
  } catch (err) {
    toast('打开文件所在位置失败：' + (err?.message || err));
  }
}

function closeGraphAssetMenu() {
  els.assetMenu?.classList.add('hidden');
  if (els.assetMenu) els.assetMenu.innerHTML = '';
}

function openGraphAssetMenu(item, x, y) {
  if (!els.assetMenu || !item) return;
  hideTip();
  closeNodeMenu();
  els.assetMenu.innerHTML = '';
  const isUrl = item.kind === 'url' || /^https?:\/\//i.test(String(item.url || ''));
  const local = isLocalAsset(item);
  const add = (label, onClick, title = '') => {
    const btn = make('button', 'gn-item');
    gIconLabel(btn, label, 'sparkle');
    btn.type = 'button';
    if (title) btn.title = title;
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      closeGraphAssetMenu();
      onClick();
    });
    els.assetMenu.appendChild(btn);
  };
  const openInner = () => {
    if (item.kind === 'image') openGraphLightbox(item.url, item.name || '');
    else if (item.kind === 'video' || isUrl) openGraphMedia(item);
    else openGraphDoc(item);
  };
  add(item.kind === 'image' ? '🔍 内置查看大图' : item.kind === 'video' ? '👁 内置播放视频' : isUrl ? '▶ 用内置播放器播放' : '👁 内置阅读文档',
    openInner, '单击预览卡片里的同类元素也是内置打开');
  add(isUrl ? '🌐 用浏览器打开网页' : '↗ 用系统默认程序打开',
    () => (isUrl ? window.open(item.url, '_blank', 'noopener') : openExternally(item.url, item.name || item.title || '附件')),
    'Shift+单击也是用外部程序打开');
  if (local) {
    els.assetMenu.appendChild(make('div', 'gn-sep'));
    add('📂 打开文件所在位置', () => revealGraphAsset(item), '在文件管理器中选中这个文件；系统打不开文件管理器时自动复制完整路径');
    add('📋 复制文件路径', () => copyGraphAssetPath(item), '复制这个文件在本机的完整路径');
  } else if (isUrl) {
    els.assetMenu.appendChild(make('div', 'gn-sep'));
    add('📋 复制链接', async () => {
      const ok = await copyTextValue(item.url);
      toast(ok ? '已复制链接' : '复制链接失败', 2200);
    });
  }
  els.assetMenu.classList.remove('hidden');
  const rect = els.assetMenu.getBoundingClientRect();
  els.assetMenu.style.left = Math.round(Math.max(8, Math.min(x, window.innerWidth - rect.width - 8))) + 'px';
  els.assetMenu.style.top = Math.round(Math.max(8, Math.min(y, window.innerHeight - rect.height - 8))) + 'px';
}

function embedForUrl(item) {
  const url = item?.url || '';
  const prov = item?.provider || '';
  if (prov === 'bilibili' || /bilibili\.com/i.test(url)) {
    const bv = url.match(/\b(BV[0-9A-Za-z]{10})\b/);
    if (bv) return { type: 'iframe', src: `https://player.bilibili.com/player.html?bvid=${bv[1]}&autoplay=1&high_quality=1` };
  }
  if (prov === 'youtube' || /youtube\.com|youtu\.be/i.test(url)) {
    const m = url.match(/(?:[?&]v=|youtu\.be\/|shorts\/)([A-Za-z0-9_-]{6,})/);
    if (m) return { type: 'iframe', src: `https://www.youtube.com/embed/${m[1]}?autoplay=1` };
  }
  if (/\.(mp4|webm|ogv|m4v)([?#]|$)/i.test(url)) return { type: 'video', src: url };
  return null;
}

function openGraphModal(title, item) {
  state.mediaModalItem = item;
  els.mediaModalTitle.textContent = title || '预览';
  els.mediaModalBody.innerHTML = '';
  if (els.mediaModalExternal) {
    els.mediaModalExternal.classList.toggle('hidden', !item);
    gIconLabel(els.mediaModalExternal, item?.kind === 'url' ? '🌐 用浏览器打开' : '↗ 用系统默认程序打开');
    els.mediaModalExternal.title = item?.kind === 'url'
      ? '在浏览器打开这个视频网页（等同 Shift+单击）'
      : '用系统默认程序打开原文件（等同 Shift+单击）';
  }
  els.mediaModal.classList.remove('hidden');
}

function closeGraphModal() {
  if (!els.mediaModal) return;
  els.mediaModal.classList.add('hidden');
  els.mediaModalBody?.querySelectorAll('video').forEach((v) => { try { v.pause(); } catch { /* ignore */ } });
  if (els.mediaModalBody) els.mediaModalBody.innerHTML = '';
  state.mediaModalItem = null;
}

// 视频 / 视频链接：单击内置播放器播放，Shift+单击在浏览器打开网页
function openGraphMedia(item) {
  if (!item) return;
  if (item.kind === 'video') {
    openGraphModal(item.name || '视频', item);
    const video = document.createElement('video');
    video.className = 'g-mv-video';
    video.controls = true;
    video.autoplay = true;
    video.playsInline = true;
    video.src = item.url;
    els.mediaModalBody.appendChild(video);
    return;
  }
  if (item.kind === 'url' || /^https?:\/\//i.test(item.url)) {
    const embed = embedForUrl(item);
    if (!embed) { window.open(item.url, '_blank', 'noopener'); return; }
    openGraphModal(item.title || '视频链接', item);
    if (embed.type === 'iframe') {
      const frame = document.createElement('iframe');
      frame.className = 'g-frame';
      frame.src = embed.src;
      frame.setAttribute('allow', 'autoplay; fullscreen; encrypted-media; picture-in-picture');
      frame.setAttribute('allowfullscreen', '');
      frame.referrerPolicy = 'no-referrer';
      els.mediaModalBody.appendChild(frame);
    } else {
      const video = document.createElement('video');
      video.className = 'g-mv-video';
      video.controls = true;
      video.autoplay = true;
      video.playsInline = true;
      video.src = embed.src;
      els.mediaModalBody.appendChild(video);
    }
    return;
  }
  openGraphDoc(item);
}

// 文档：单击内置阅读器（Markdown / Word 渲染成 HTML、TXT、PDF），Shift+单击用系统默认程序打开
async function openGraphDoc(item) {
  const fileName = String(item.url || '').split('/').pop();
  const title = item.name || (() => { try { return decodeURIComponent(fileName); } catch { return fileName; } })() || '文档';
  openGraphModal(title, item);
  els.mediaModalBody.appendChild(make('div', 'g-modal-loading', '正在打开文档…'));
  try {
    const res = await fetch('/api/asset-preview?file=' + encodeURIComponent(fileName));
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error || `打开失败 (${res.status})`);
    if (state.mediaModalItem !== item || els.mediaModal.classList.contains('hidden')) return;
    els.mediaModalBody.innerHTML = '';
    if (data.kind === 'html') {
      const frame = document.createElement('iframe');
      frame.className = 'g-frame';
      frame.setAttribute('sandbox', '');
      frame.srcdoc = data.html || '';
      els.mediaModalBody.appendChild(frame);
    } else if (data.kind === 'text') {
      els.mediaModalBody.appendChild(make('pre', 'g-doc-text', data.text || ''));
    } else if (data.kind === 'pdf') {
      const frame = document.createElement('iframe');
      frame.className = 'g-frame';
      frame.src = data.url || item.url;
      els.mediaModalBody.appendChild(frame);
    } else {
      const msg = make('div', 'g-modal-msg');
      msg.appendChild(make('div', '', data.message || '该类型不支持在线预览'));
      const link = make('a', '', '下载 / 用系统默认程序打开原文件');
      link.href = item.url;
      link.target = '_blank';
      link.rel = 'noopener';
      msg.appendChild(link);
      els.mediaModalBody.appendChild(msg);
    }
  } catch (err) {
    if (state.mediaModalItem !== item) return;
    els.mediaModalBody.innerHTML = '';
    els.mediaModalBody.appendChild(make('div', 'g-modal-msg', err.message || '打开失败'));
  }
}

// ---------------- 节点内容预览：富文本 / 图片 / 视频 / 文档附件 / 备注 / 标签 ----------------
function findNodeDeep(root, id) {
  if (!root || typeof root !== 'object') return null;
  if (root.id === id) return root;
  for (const c of root.children || []) {
    const hit = findNodeDeep(c, id);
    if (hit) return hit;
  }
  return null;
}

async function fetchFullMap(mapId) {
  if (state.mapCache.has(mapId)) return state.mapCache.get(mapId);
  const res = await fetch('/api/maps/' + encodeURIComponent(mapId));
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const rec = await res.json();
  state.mapCache.set(mapId, rec);
  if (state.mapCache.size > 8) state.mapCache.delete(state.mapCache.keys().next().value);
  return rec;
}

// 富文本 runs：只有拼接后与 topic 完全一致才使用（与主视图 rich 校验口径一致）
function richRunsForNode(node) {
  const topic = String(node?.topic ?? '');
  const rich = Array.isArray(node?.rich) ? node.rich : null;
  if (!rich || !rich.length) return null;
  const runs = [];
  for (const r of rich) {
    if (!r || typeof r.t !== 'string') continue;
    runs.push(r);
  }
  if (!runs.length || runs.map((r) => r.t).join('') !== topic) return null;
  return runs;
}

/** 复刻画布节点（.me-tpc）：图片在上文字在下、换行保留、富文本加粗 / 颜色、附件；interactive=true 时可点击内置打开 */
function buildNodeCard(full, { interactive = false } = {}) {
  const card = make('div', 'np-node');
  const image = full.image;
  const mediaList = Array.isArray(full.media) ? full.media : [];
  if (image?.url) card.classList.add('has-image');
  if (mediaList.length) card.classList.add('has-media');
  if (String(full.topic ?? '').trim()) card.classList.add('has-text');
  if (image?.url) {
    const img = document.createElement('img');
    img.className = 'np-img';
    img.src = image.url;
    img.alt = '';
    img.loading = 'lazy';
    const w = Number(image.width);
    if (w > 0) img.style.width = w + 'px';
    if (interactive) {
      img.title = '单击：内置放大查看 · Shift+单击：用系统默认程序打开 · 右键：所在位置 / 复制路径';
      img.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (e.shiftKey) openExternally(image.url, full.topic || '图片');
        else openGraphLightbox(image.url, full.topic || '');
      });
      img.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        openGraphAssetMenu({ kind: 'image', url: image.url, name: full.topic || '图片' }, e.clientX, e.clientY);
      });
    }
    card.appendChild(img);
  }
  const text = make('div', 'np-text');
  const runs = richRunsForNode(full);
  if (runs) {
    for (const r of runs) {
      const span = document.createElement('span');
      span.textContent = r.t;
      if (r.b) span.style.fontWeight = '700';
      if (r.c) span.style.color = r.c;
      if (typeof r.l === 'string' && r.l) {
        span.style.color = '#9fc3ff';
        span.style.textDecoration = 'underline';
      }
      text.appendChild(span);
    }
  } else {
    text.textContent = String(full.topic ?? '');
  }
  card.appendChild(text);

  if (mediaList.length) {
    const box = make('div', 'np-media');
    for (const item of mediaList) {
      if (!item || typeof item.url !== 'string' || !item.url) continue;
      if (item.kind === 'video') {
        const wrap = make('div', 'np-video-wrap');
        if (interactive) wrap.title = '单击视频播放 / 暂停 · Shift+单击：用系统默认播放器打开';
        const video = document.createElement('video');
        video.src = item.url;
        video.controls = interactive;
        video.preload = 'metadata';
        video.playsInline = true;
        video.title = item.name || '视频';
        const fb = make('div', 'np-video-fallback hidden');
        fb.appendChild(document.createTextNode(`浏览器无法直接播放 ${item.name || '这个视频'}。`));
        const a = document.createElement('a');
        a.href = item.url;
        a.target = '_blank';
        a.rel = 'noopener';
        a.textContent = '下载 / 用本地播放器打开';
        fb.appendChild(a);
        video.addEventListener('error', () => {
          video.style.display = 'none';
          fb.classList.remove('hidden');
        });
        if (interactive) {
          wrap.addEventListener('click', (e) => {
            if (!e.shiftKey) return;
            e.preventDefault();
            e.stopPropagation();
            openExternally(item.url, item.name || '视频');
          }, true);
          wrap.addEventListener('contextmenu', (e) => {
            e.preventDefault();
            e.stopPropagation();
            openGraphAssetMenu(item, e.clientX, e.clientY);
          });
        }
        wrap.appendChild(video);
        wrap.appendChild(fb);
        box.appendChild(wrap);
      } else if (item.kind === 'url' || /^https?:\/\//i.test(item.url)) {
        const a = make('a', 'np-chip np-link');
        a.appendChild(gwi('play', 'no-mr'));
        a.appendChild(document.createTextNode(' ' + (item.title || item.url)));
        a.href = item.url;
        a.rel = 'noopener';
        if (interactive) {
          a.title = '单击：用内置播放器播放 · Shift+单击：用浏览器打开网页';
          a.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (e.shiftKey) window.open(item.url, '_blank', 'noopener');
            else openGraphMedia(item);
          });
          a.addEventListener('contextmenu', (e) => {
            e.preventDefault();
            e.stopPropagation();
            openGraphAssetMenu(item, e.clientX, e.clientY);
          });
        } else {
          a.target = '_blank';
          a.title = '在新标签页打开链接';
        }
        box.appendChild(a);
      } else if (item.kind === 'image' || /\.(png|jpe?g|gif|webp|svg|bmp)$/i.test(item.url)) {
        const img = document.createElement('img');
        img.className = 'np-img';
        img.src = item.url;
        img.alt = item.name || '';
        img.loading = 'lazy';
        if (interactive) {
          img.title = '单击：内置放大查看 · Shift+单击：用系统默认程序打开 · 右键：所在位置 / 复制路径';
          img.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (e.shiftKey) openExternally(item.url, item.name || '图片');
            else openGraphLightbox(item.url, item.name || full.topic || '');
          });
          img.addEventListener('contextmenu', (e) => {
            e.preventDefault();
            e.stopPropagation();
            openGraphAssetMenu({ ...item, kind: 'image', name: item.name || '图片' }, e.clientX, e.clientY);
          });
        }
        box.appendChild(img);
      } else {
        const fn = String(item.url).split('/').pop() || '';
        const name = item.name || (fn ? decodeURIComponent(fn) : '') || '文档';
        const icoName = item.kind === 'pdf' ? 'pdf' : (item.kind === 'markdown' || item.kind === 'txt' ? 'md' : 'doc');
        const a = make('a', 'np-chip');
        a.appendChild(gwi(icoName, 'no-mr'));
        a.appendChild(document.createTextNode(' ' + name));
        a.href = '/api/asset-preview?file=' + encodeURIComponent(fn);
        a.rel = 'noopener';
        if (interactive) {
          a.title = '单击：内置阅读 · Shift+单击：用系统默认程序打开';
          a.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (e.shiftKey) openExternally(item.url, item.name || name);
            else openGraphDoc(item);
          });
          a.addEventListener('contextmenu', (e) => {
            e.preventDefault();
            e.stopPropagation();
            openGraphAssetMenu(item, e.clientX, e.clientY);
          });
        } else {
          a.target = '_blank';
          a.title = '新标签页打开文档预览';
        }
        box.appendChild(a);
      }
    }
    if (box.childNodes.length) card.appendChild(box);
  }
  return card;
}

function hidePreview() {
  if (!els.preview) return;
  els.preview.classList.add('hidden');
  els.preview.innerHTML = '';
}

/** 右侧下方「节点内容预览」：始终显示当前选中节点的真实内容（图片 / 富文本 / 附件 / 备注 / 标签） */
function refreshPreview() {
  if (!els.preview) return;
  const key = state.selectedKey;
  if (!key || !state.byKey.has(key)) { hidePreview(); return; }
  renderPreview(key);
}

async function renderPreview(key) {
  if (!els.preview) return;
  const token = ++state.previewToken;
  const node = state.byKey.get(key);
  if (!node || key !== state.selectedKey) { hidePreview(); return; }
  // 星系（领域 / 文件夹 / 文件 / 更多）：右侧显示「星系预览」——它是什么 + 包含的文件 / 文件节点大纲
  if (node.kind !== 'lnode') { await renderStarPreview(node, key, token); return; }
  // 双链节点（含外部节点）：真实的神经元内容预览（图片 / 富文本 / 附件 / 备注 / 标签）
  if (!node.nodeId || !node.mapId) { hidePreview(); return; }
  els.preview.classList.remove('hidden');
  els.preview.innerHTML = '';
  const head = make('div', 'gp-head');
  head.appendChild(make('span', '', '节点内容预览'));
  head.appendChild(make('em', '', `${node.external ? '↗ ' : ''}${node.mapTitle || state.data?.map?.title || ''}`));
  els.preview.appendChild(head);
  const card = make('div', 'gp-card');
  els.preview.appendChild(card);
  card.appendChild(make('div', 'gp-empty', '读取节点内容…'));
  try {
    const rec = await fetchFullMap(node.mapId);
    if (token !== state.previewToken || key !== state.selectedKey) return;
    const full = findNodeDeep(rec?.data?.nodeData, node.nodeId);
    card.innerHTML = '';
    if (!full) {
      card.appendChild(make('div', 'gp-empty', '节点内容已变化，请点顶栏「刷新」后重试'));
      return;
    }
    card.appendChild(buildNodeCard(full, { interactive: true }));
    const note = String(full.note || '').trim();
    if (note) {
      const box = make('div', 'gp-extra');
      box.appendChild(make('div', 'gp-sub', '备注'));
      box.appendChild(make('div', 'gp-note', note));
      card.appendChild(box);
    }
    const tags = Array.isArray(full.tags) ? full.tags.map((t) => (typeof t === 'string' ? t : t?.text || '')).filter(Boolean) : [];
    if (tags.length) {
      const row = make('div', 'gp-tags');
      for (const t of tags) row.appendChild(make('span', 'gp-tag', '#' + t));
      card.appendChild(row);
    }
    if (!note && !tags.length && !full.image?.url && !(Array.isArray(full.media) && full.media.length) && !String(full.topic || '').trim()) {
      card.appendChild(make('div', 'gp-empty', '这个节点是空的；可以在主视图里继续编辑它。'));
    }
    const open = make('button', 'gp-open', '🪟 在新窗口打开完整内容');
    open.type = 'button';
    open.addEventListener('click', () => openRefForMap(node.mapId, node.nodeId));
    els.preview.appendChild(open);
  } catch (err) {
    if (token !== state.previewToken) return;
    card.innerHTML = '';
    card.appendChild(make('div', 'gp-empty', '预览加载失败：' + (err?.message || err)));
  }
}

// ---------------- 星系预览：这个星系是什么（类型 / 文件数 / 节点数 / 链接数 / 包含文件 / 文件根节点预览） ----------------
/** 预览卡 / 右栏标题：用户内容文字（可能带 emoji），但选填 forceIcon 时把开头的 ↗ 换成 clay 图标 */
function starTitleEl(cls, text, forceIcon = false) {
  const el = make('span', cls);
  const raw = String(text ?? '');
  if (forceIcon) {
    const { name, rest } = splitLeadingIcon(raw);
    if (name) { el.appendChild(gwi(name)); el.appendChild(document.createTextNode(rest)); return el; }
  }
  el.textContent = raw;
  return el;
}
function starKindLabel(node) {
  if (node.kind === 'domain') return node.expanded ? '当前领域星系' : '领域星系';
  if (node.kind === 'group') return state.scope === 'file' ? '关联文件夹星系' : (node.isCore ? '当前文件夹星系' : '文件夹星系');
  if (node.kind === 'map') return node.isCenter ? '当前文件' : (node.isOrigin ? '来源文件' : '关联文件');
  if (node.kind === 'more') return node.moreKind === 'groups' ? '更多文件夹' : '更多文件';
  return '星系';
}

function starOverviewText(node) {
  const bits = [];
  if (node.kind === 'domain' || node.kind === 'group') {
    bits.push(`${node.fileCount || 0} 个文件`);
    bits.push(`${fmt(node.nodeCount || 0)} 个节点`);
    if (node.kind === 'group' && node.weight) bits.push(`${node.weight} 条链接`);
  } else if (node.kind === 'map') {
    bits.push(`${fmt(node.nodeCount || 0)} 个节点`);
    if (node.isCenter) bits.push('橙色大星 · 当前文件');
    else {
      const st = relStrength(state.mapId, node.mapId);
      if (st) bits.push(`与当前文件 ${st} 条链接`);
      if (node.isOrigin) bits.push('橙色描边 · 来源文件');
    }
  } else if (node.kind === 'more') {
    bits.push(node.moreKind === 'groups' ? `${node.groups?.length || 0} 个文件夹` : `${node.files?.length || 0} 个文件`);
  }
  return bits.join(' · ');
}

/** 星系下的文件列表（预览用）：按链接量 / 节点数排序，取前 limit 个 */
function starPreviewFiles(node, limit = 8) {
  let files = [];
  if (node.kind === 'domain') files = (state.data?.maps || []).filter((m) => m.domain === node.key);
  else if (node.kind === 'group') {
    if (state.scope === 'file') files = relatedGroupMeta(node.key)?.files || [];
    else files = (state.domainGroups.get(node.domainKey) || []).find((g) => g.key === node.key)?.files || [];
  } else if (node.kind === 'more' && node.moreKind === 'files') files = node.files || [];
  const sortW = (m) => (state.scope === 'file' ? relStrength(state.mapId, m.id) : globalLinkWeightOf(m.id));
  const sorted = files.slice().sort((a, b) => (sortW(b) - sortW(a)) || ((b.nodeCount || 0) - (a.nodeCount || 0)) || String(a.title || '').localeCompare(String(b.title || ''), 'zh'));
  return { files: sorted.slice(0, limit), total: sorted.length, weightOf: sortW };
}

/** 文件根节点（父节点）预览：只渲染根节点自身的内容卡（图片 / 富文本 / 附件 / 备注 / 标签），不渲染子节点 */
function fillRootPreview(box, root) {
  if (!root) { box.appendChild(make('div', 'outline-more', '（空文件）')); return; }
  const wrap = make('div', 'root-preview');
  wrap.appendChild(buildNodeCard(root));
  const note = String(root.note || '').trim();
  if (note) wrap.appendChild(make('div', 'gh-note', note));
  const tags = Array.isArray(root.tags) ? root.tags.map((t) => (typeof t === 'string' ? t : t?.text || '')).filter(Boolean) : [];
  if (tags.length) {
    const row = make('div', 'gh-tags');
    for (const t of tags) row.appendChild(make('span', 'np-tag', '#' + t));
    wrap.appendChild(row);
  }
  box.appendChild(wrap);
}

/** 右侧下方「星系预览」：选中星系 / 文件夹 / 文件 / 更多时显示它是什么 + 内部文件 / 节点大纲 */
async function renderStarPreview(node, key, token) {
  els.preview.classList.remove('hidden');
  els.preview.innerHTML = '';
  const head = make('div', 'gp-head');
  head.appendChild(make('span', '', '星系预览'));
  head.appendChild(make('em', '', starKindLabel(node)));
  els.preview.appendChild(head);
  const card = make('div', 'gp-card gp-star');
  els.preview.appendChild(card);
  const ov = starOverviewText(node);
  if (ov) card.appendChild(make('div', 'gp-star-meta', ov));
  if (node.kind === 'map') {
    card.appendChild(make('div', 'gp-sub', '根节点预览'));
    const box = make('div', 'gp-outline');
    card.appendChild(box);
    box.appendChild(make('div', 'gp-empty', '读取根节点…'));
    try {
      const rec = await fetchFullMap(node.mapId);
      if (token !== state.previewToken || key !== state.selectedKey) return;
      box.innerHTML = '';
      fillRootPreview(box, rec?.data?.nodeData);
    } catch (err) {
      if (token !== state.previewToken) return;
      box.innerHTML = '';
      box.appendChild(make('div', 'gp-empty', '预览加载失败：' + (err?.message || err)));
    }
  } else if (node.kind === 'domain' || node.kind === 'group' || (node.kind === 'more' && node.moreKind === 'files')) {
    const { files, total, weightOf } = starPreviewFiles(node, 24);
    card.appendChild(make('div', 'gp-sub', `包含文件（${files.length < total ? `前 ${files.length} / 共 ${total}` : total} 个）`));
    if (!files.length) {
      card.appendChild(make('div', 'gp-empty', node.kind === 'group' ? '这个文件夹星系里还没有文件。' : '这个星系里还没有文件。'));
    } else {
      const list = make('div', 'gp-file-list');
      for (const m of files) {
        const row = make('button', 'gp-file-row');
        row.type = 'button';
        row.title = '进入这个文件的星系网络';
        row.appendChild(make('span', 'gp-file-title', m.title || '（未命名文件）'));
        row.appendChild(make('span', 'gp-file-sub', `${fmt(m.nodeCount || 0)} 节点 · ${weightOf(m)} 条链接`));
        row.addEventListener('click', () => { if (token === state.previewToken) enterFileNetwork(m.id, { push: true }); });
        list.appendChild(row);
      }
      card.appendChild(list);
      if (total > files.length) card.appendChild(make('div', 'gp-empty', `…还有 ${total - files.length} 个文件（可用搜索查找，或点上面的文件夹 / 领域查看）`));
    }
  } else if (node.kind === 'more' && node.moreKind === 'groups') {
    const groups = (node.groups || []).slice(0, 24);
    card.appendChild(make('div', 'gp-sub', `其余文件夹（${groups.length} / ${node.groups?.length || 0} 个）`));
    if (!groups.length) card.appendChild(make('div', 'gp-empty', '没有更多文件夹。'));
    const list = make('div', 'gp-file-list');
    for (const g of groups) {
      const row = make('button', 'gp-file-row');
      row.type = 'button';
      row.title = '进入这个文件夹星系';
      row.appendChild(make('span', 'gp-file-title', g.label || g.key));
      row.appendChild(make('span', 'gp-file-sub', `${g.fileCount || 0} 个文件`));
      row.addEventListener('click', () => { if (token === state.previewToken) enterGroup(g.key, { domainKey: node.domainKey }); });
      list.appendChild(row);
    }
    card.appendChild(list);
  }
  if (node.kind === 'map') {
    const openRef = make('button', 'gp-open', '🪟 在新窗口打开参考窗');
    openRef.type = 'button';
    openRef.addEventListener('click', () => openRefForMap(node.mapId));
    els.preview.appendChild(openRef);
  }
}

// ---------------- 鼠标跟随预览卡：悬停天体（星系 / 文件 / 双链节点）显示预览卡 ----------------
function hideHoverCard() {
  if (!els.hover) return;
  state.hoverToken++;
  els.hover.classList.add('hidden');
  els.hover.innerHTML = '';
}

function positionHoverCard(sx, sy) {
  const el = els.hover;
  if (!el || el.classList.contains('hidden')) return;
  const w = el.offsetWidth || 360;
  const h = el.offsetHeight || 200;
  const gap = 16;
  const maxX = Math.max(6, state.cssW - w - 8);
  const maxY = Math.max(6, state.cssH - h - 8);
  let x = sx + gap;
  let y = sy + gap + 4;
  if (x > maxX) {
    const left = sx - w - gap;
    x = left >= 6 ? left : maxX;
  }
  if (y > maxY) {
    const up = sy - h - gap;
    y = up >= 6 ? up : maxY;
  }
  el.style.left = Math.round(clamp(x, 6, Math.max(6, state.cssW - w - 6))) + 'px';
  el.style.top = Math.round(clamp(y, 6, Math.max(6, state.cssH - h - 6))) + 'px';
}

async function showHoverCard(nodeId) {
  if (!els.hover) return;
  if (state.linkFrom) { hideHoverCard(); return; }
  const node = state.byKey.get(nodeId);
  if (!node) { hideHoverCard(); return; }
  if (node.kind !== 'lnode') { await showStarHoverCard(node); return; }
  if (!node.nodeId || !node.mapId) { hideHoverCard(); return; }
  const token = ++state.hoverToken;
  els.hover.classList.remove('hidden');
  els.hover.innerHTML = '';
  const head = make('div', 'gh-head');
  head.appendChild(starTitleEl('gh-map', `${node.external ? '↗ ' : ''}${node.external ? (node.mapTitle || '其他文件') : (state.data?.map?.title || '本文件')}`, true));
  head.appendChild(make('em', 'gh-hint', '节点预览'));
  els.hover.appendChild(head);
  const body = make('div', 'gh-body');
  els.hover.appendChild(body);
  const quick = make('div', 'np-node');
  quick.appendChild(make('div', 'np-text', node.mark ? `标记 · ${node.mark}` : (node.topic || '（空主题）')));
  body.appendChild(quick);
  els.hover.appendChild(make('div', 'gh-links', `双链：出 ${node.out} · 入 ${node.in}${node.path ? ' · ' + node.path : ''}`));
  positionHoverCard(state.hoverSx, state.hoverSy);
  try {
    const rec = await fetchFullMap(node.mapId);
    if (token !== state.hoverToken || state.hoverKey !== nodeId) return;
    const full = findNodeDeep(rec?.data?.nodeData, node.nodeId);
    if (!full) return;
    body.innerHTML = '';
    body.appendChild(buildNodeCard(full));
    const note = String(full.note || '').trim();
    if (note) body.appendChild(make('div', 'gh-note', note));
    const tags = Array.isArray(full.tags) ? full.tags.map((t) => (typeof t === 'string' ? t : t?.text || '')).filter(Boolean) : [];
    if (tags.length) {
      const row = make('div', 'gh-tags');
      for (const t of tags) row.appendChild(make('span', 'np-tag', '#' + t));
      body.appendChild(row);
    }
    positionHoverCard(state.hoverSx, state.hoverSy);
  } catch { /* 保留占位摘要 */ }
}

/** 悬停星系（领域 / 文件夹 / 文件 / 更多）时，鼠标旁显示预览卡：它是什么 + 包含哪些文件 / 节点大纲 */
async function showStarHoverCard(node) {
  const token = ++state.hoverToken;
  els.hover.classList.remove('hidden');
  els.hover.innerHTML = '';
  const head = make('div', 'gh-head');
  head.appendChild(starTitleEl('gh-map', node.topic || '（未命名）'));
  head.appendChild(make('em', 'gh-hint', starKindLabel(node)));
  els.hover.appendChild(head);
  const body = make('div', 'gh-body');
  els.hover.appendChild(body);
  const ov = starOverviewText(node);
  if (ov) body.appendChild(make('div', 'gh-links', ov));
  if (node.kind === 'map') {
    const box = make('div', 'gh-outline');
    body.appendChild(box);
    box.appendChild(make('div', 'gh-note', '读取根节点…'));
    positionHoverCard(state.hoverSx, state.hoverSy);
    try {
      const rec = await fetchFullMap(node.mapId);
      if (token !== state.hoverToken || state.hoverKey !== node.id) return;
      box.innerHTML = '';
      fillRootPreview(box, rec?.data?.nodeData);
      positionHoverCard(state.hoverSx, state.hoverSy);
    } catch { if (token === state.hoverToken) box.innerHTML = ''; }
    return;
  }
  if (node.kind === 'domain' || node.kind === 'group' || (node.kind === 'more' && node.moreKind === 'files')) {
    const { files, total, weightOf } = starPreviewFiles(node, 7);
    if (files.length) {
      const list = make('div', 'gh-files');
      for (const m of files) {
        const row = make('div', 'gh-file-row');
        row.appendChild(make('span', 'gh-file-title', m.title || '（未命名文件）'));
        row.appendChild(make('span', 'gh-file-sub', `${fmt(m.nodeCount || 0)} 节点 · ${weightOf(m)} 条链接`));
        list.appendChild(row);
      }
      body.appendChild(list);
      if (total > files.length) body.appendChild(make('div', 'gh-note', `…还有 ${total - files.length} 个文件`));
    } else {
      body.appendChild(make('div', 'gh-note', '这个星系里还没有文件'));
    }
  } else if (node.kind === 'more' && node.moreKind === 'groups') {
    const groups = (node.groups || []).slice(0, 7);
    const list = make('div', 'gh-files');
    for (const g of groups) {
      const row = make('div', 'gh-file-row');
      row.appendChild(make('span', 'gh-file-title', g.label || g.key));
      row.appendChild(make('span', 'gh-file-sub', `${g.fileCount || 0} 个文件`));
      list.appendChild(row);
    }
    body.appendChild(list);
    if ((node.groups?.length || 0) > groups.length) body.appendChild(make('div', 'gh-note', `…还有 ${(node.groups?.length || 0) - groups.length} 个文件夹`));
  }
  positionHoverCard(state.hoverSx, state.hoverSy);
}

let shiftHeld = false;
function setShiftHeld(on) {
  if (shiftHeld === on) return;
  shiftHeld = on;
  document.body.classList.toggle('shift-held', on);
}

// ---------------- 建链模式：从星空图谱直接在两个双链节点之间建立双向双链 ----------------
function renderLinkBar() {
  const bar = els.linkBar;
  if (!bar) return;
  const from = state.linkFrom ? state.byKey.get(state.linkFrom) : null;
  if (!from) { bar.classList.add('hidden'); bar.innerHTML = ''; return; }
  bar.classList.remove('hidden');
  bar.textContent = '';
  const lbTitle = make('b');
  lbTitle.appendChild(gwi('link', 'no-mr'));
  lbTitle.appendChild(document.createTextNode(' 建立双向双链'));
  bar.appendChild(lbTitle);
  bar.appendChild(make('span', '', `源：${from.mark ? '标记「' + from.mark + '」' : from.topic}${from.external ? '（' + (from.mapTitle || '外部文件') + '）' : ''} · 请点击另一个双链节点作为目标（Esc 取消）`));
  const cancel = make('button', 'btn mode-exit', '取消 (Esc)');
  cancel.type = 'button';
  cancel.addEventListener('click', (e) => { e.stopPropagation(); cancelLinkMode(true); });
  bar.appendChild(cancel);
}

function cancelLinkMode(showToast = false) {
  if (!state.linkFrom) return;
  state.linkFrom = null;
  renderLinkBar();
  draw();
  if (showToast) toast('已取消建立链接');
}

function startLinkMode(key) {
  const node = state.byKey.get(key);
  if (!node) return;
  if (state.linkFrom === key) { cancelLinkMode(true); return; }
  if (node.kind !== 'lnode') {
    toast('建链在两个双链节点之间进行：请先在「双链图谱」里选一个节点');
    return;
  }
  if (state.focusMode) exitFocus(false);
  state.linkFrom = key;
  hideTip();
  setSelected(key);
  renderLinkBar();
  draw();
  toast('已进入建链模式：点击另一个双链节点，直接建立双向双链（两边都能互相跳转；Esc 取消）');
}

async function createLinkBetween(fromKey, toKey) {
  if (state.linkBusy) return;
  const from = state.byKey.get(fromKey);
  const to = state.byKey.get(toKey);
  if (!from || !to || fromKey === toKey) { cancelLinkMode(); return; }
  state.linkBusy = true;
  try {
    const res = await fetch('/api/links', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: { mapId: from.mapId, nodeId: from.nodeId },
        to: { mapId: to.mapId, nodeId: to.nodeId },
      }),
    });
    let data = null;
    try { data = await res.json(); } catch { /* ignore */ }
    if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
    const existed = data?.created === false;
    state.linkFrom = null;
    renderLinkBar();
    const pair = `${truncate(from.mark || from.topic, 12)} → ${truncate(to.mark || to.topic, 12)}`;
    toast(existed ? `这两个节点之间已经有双向双链了：${pair}` : `已建立双向双链（两边都能互相跳转）：${pair}`, 3200);
    await loadGraph({ preserve: true, silent: true });
  } catch (err) {
    toast('建立链接失败：' + (err?.message || err));
  } finally {
    state.linkBusy = false;
    renderLinkBar();
  }
}

// ---------------- 聚焦 N 层：从选中节点沿双链 BFS N 层，只显示这条链条网络 ----------------
function readFocusDepth() {
  const rawText = String(els.depth?.value ?? '').trim();
  const raw = Number(rawText);
  const n = rawText !== '' && Number.isFinite(raw) ? Math.round(raw) : 2;
  return clamp(n, 1, 6);
}

function focusNeighbors(key) {
  const out = new Set();
  for (const e of state.edges) {
    if (!e.link && state.scope === 'outline') continue;
    if (e.source === key) out.add(e.target);
    else if (e.target === key) out.add(e.source);
  }
  return [...out];
}

function computeFocusSet() {
  if (!state.focusMode || !state.focusRoot || !state.byKey.has(state.focusRoot)) return null;
  const depth = readFocusDepth();
  const set = new Set([state.focusRoot]);
  let frontier = new Set([state.focusRoot]);
  for (let d = 0; d < depth; d++) {
    const next = new Set();
    for (const k of frontier) {
      for (const x of focusNeighbors(k)) {
        if (!x || set.has(x) || !state.byKey.has(x)) continue;
        set.add(x);
        next.add(x);
      }
    }
    if (!next.size) break;
    frontier = next;
  }
  return set;
}

function updateFocusButtons() {
  const on = Boolean(state.focusMode);
  if (!els.focusBtn) return;
  els.focusBtn.classList.toggle('active', on);
  els.focusBtn.textContent = '';
  els.focusBtn.appendChild(gwi('target', 'no-mr'));
  els.focusBtn.appendChild(document.createTextNode(on ? ' 退出聚焦' : ' 聚焦'));
}

function renderModeBar() {
  const bar = els.modeBar;
  if (!bar) return;
  const root = state.focusMode && state.focusRoot ? state.byKey.get(state.focusRoot) : null;
  if (!root) {
    bar.classList.add('hidden');
    bar.innerHTML = '';
    return;
  }
  bar.textContent = '';
  bar.classList.remove('hidden');
  const fb = make('b');
  fb.appendChild(gwi('target', 'no-mr'));
  fb.appendChild(document.createTextNode(` 聚焦 ${readFocusDepth()} 层`));
  bar.appendChild(fb);
  bar.appendChild(make('span', '', `根：${truncate(root.mark || root.topic, 20)} · 显示 ${state.focusSet?.size || 0} 个节点 · ${state.rerootOnClick ? '点其它节点会换根' : '点其它节点只看详情'}`));
  const reroot = make('label', 'g-check mode-reroot');
  reroot.title = '默认关闭：点其它节点只查看详情、焦点不跳；勾选后点其它节点会以它为新根重新展开链条（右键菜单「聚焦此节点」始终可以显式换根）';
  const cb = document.createElement('input');
  cb.type = 'checkbox';
  cb.id = 'gReroot';
  cb.checked = Boolean(state.rerootOnClick);
  cb.addEventListener('change', () => {
    state.rerootOnClick = cb.checked;
    try { localStorage.setItem('mindlink.graphReroot', cb.checked ? '1' : '0'); } catch { /* ignore */ }
    renderModeBar();
    toast(cb.checked ? '已开启：聚焦时点其它节点会以它为新根' : '已关闭：聚焦时点其它节点只看详情，不换根');
  });
  reroot.appendChild(cb);
  reroot.appendChild(document.createTextNode('允许点选换根'));
  bar.appendChild(reroot);
  const exit = make('button', 'btn mode-exit', '退出 (Esc)');
  exit.type = 'button';
  exit.addEventListener('click', (e) => { e.stopPropagation(); exitFocus(true); });
  bar.appendChild(exit);
}

function applyFocusFilter({ fit = false } = {}) {
  if (!state.focusMode || !state.focusRoot || !state.byKey.has(state.focusRoot)) {
    state.focusMode = null;
    state.focusRoot = null;
  }
  state.focusSet = state.focusMode ? computeFocusSet() : null;
  updateFocusButtons();
  renderModeBar();
  renderStats();
  draw();
  if (fit) {
    if (state.focusSet && state.focusSet.size) focusNodes([...state.focusSet], { pad: 100, maxK: 1.05, minK: 0.32 });
    else fitView();
  }
}

function enterFocus(rootKey = null) {
  const key = rootKey || state.selectedKey;
  const node = key ? state.byKey.get(key) : null;
  if (!node) {
    toast('先在画布上选中一个节点 / 文件，再点「🎯 聚焦」');
    return;
  }
  if (state.selectedKey !== key) setSelected(key);
  state.focusMode = 'hops';
  state.focusRoot = key;
  applyFocusFilter({ fit: true });
  const count = state.focusSet?.size || 0;
  const rel = state.scope === 'outline' ? '双链' : (state.scope === 'file' ? '跨文件双链' : '跨领域双链');
  toast(`🎯 已聚焦：${truncate(node.mark || node.topic, 14)} 沿${rel} ${readFocusDepth()} 层 · 显示 ${count} 个节点（Esc 退出；点其它节点只看详情，勾选「允许点选换根」才会换根）`, 4200);
}

function exitFocus(showToast = false) {
  if (!state.focusMode) return;
  state.focusMode = null;
  state.focusRoot = null;
  state.focusSet = null;
  updateFocusButtons();
  renderModeBar();
  renderStats();
  draw();
  fitView();
  if (showToast) toast('已退出聚焦，显示全部');
}

/** 切换视图 / 重新加载前清掉聚焦状态（不弹提示、不动镜头） */
function resetFocus() {
  if (!state.focusMode && !state.focusSet) return;
  state.focusMode = null;
  state.focusRoot = null;
  state.focusSet = null;
  updateFocusButtons();
  renderModeBar();
}

// ---------------- 与主窗口衔接：打开文件 / 在主视图定位节点 ----------------
function getHost() {
  try {
    if (window.parent !== window && window.parent.MindLinkHost) return window.parent.MindLinkHost;
  } catch { /* ignore */ }
  try {
    if (window.opener && window.opener.MindLinkHost) return window.opener.MindLinkHost;
  } catch { /* ignore */ }
  return null;
}

function openRefForMap(mapId, nodeId = '') {
  if (!mapId) return;
  const p = new URLSearchParams({ ref: '1', mapId });
  if (nodeId) p.set('nodeId', nodeId);
  try {
    const win = window.open(
      '/?' + p.toString(),
      '_blank',
      'width=1080,height=880,menubar=no,toolbar=no,location=no,status=no,resizable=yes,scrollbars=yes'
    );
    if (!win) { toast('新窗口被浏览器拦截了：请允许本站弹出窗口'); return; }
    try { win.focus(); } catch { /* ignore */ }
  } catch { toast('新窗口被浏览器拦截了'); }
}

// 没有宿主窗口（星空图谱是独立打开的）时：新开一个主视图窗口并直达这个文件 / 节点
function openMainForNode(node) {
  if (!node?.mapId) return null;
  const p = new URLSearchParams({ mapId: node.mapId });
  if (node.nodeId) p.set('nodeId', node.nodeId);
  try {
    const win = window.open(
      '/?' + p.toString(),
      '_blank',
      'width=1280,height=880,menubar=no,toolbar=no,location=no,status=no,resizable=yes,scrollbars=yes'
    );
    if (!win) { toast('新窗口被浏览器拦截了：请允许本站弹出窗口'); return null; }
    try { win.focus(); } catch { /* ignore */ }
    return win;
  } catch {
    toast('新窗口被浏览器拦截了');
    return null;
  }
}

// 跨窗口：让已经打开的主视图窗口跳到节点并聚焦（即使星空图谱没有 window.opener 也能找到）
const graphChannel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('mindlink-windows') : null;
function requestOpenExistingMain(node) {
  return new Promise((resolve) => {
    if (!graphChannel) { resolve(false); return; }
    const reqId = 'g_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
    const acks = [];
    const onMsg = (ev) => {
      const m = ev.data;
      if (m && m.type === 'open-node-ack' && m.reqId === reqId) acks.push(m);
    };
    graphChannel.addEventListener('message', onMsg);
    try { graphChannel.postMessage({ type: 'open-node-request', reqId, mapId: node.mapId, nodeId: node.nodeId }); } catch { /* ignore */ }
    setTimeout(() => {
      graphChannel.removeEventListener('message', onMsg);
      if (!acks.length) { resolve(false); return; }
      acks.sort((a, b) => (Number(b.lastFocusAt) || 0) - (Number(a.lastFocusAt) || 0));
      try {
        graphChannel.postMessage({ type: 'open-node-command', target: acks[0].clientId, reqId, mapId: node.mapId, nodeId: node.nodeId });
      } catch { /* ignore */ }
      resolve(true);
    }, 170);
  });
}

// 跨窗口：让已经打开的主视图窗口打开某个文件（即使星空图谱没有 window.opener 也能找到）
function requestOpenExistingMainMap(mapId) {
  return new Promise((resolve) => {
    if (!graphChannel || !mapId) { resolve(false); return; }
    const reqId = 'gm_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
    const acks = [];
    const onMsg = (ev) => {
      const m = ev.data;
      if (m && m.type === 'open-map-ack' && m.reqId === reqId) acks.push(m);
    };
    graphChannel.addEventListener('message', onMsg);
    try { graphChannel.postMessage({ type: 'open-map-request', reqId, mapId }); } catch { /* ignore */ }
    setTimeout(() => {
      graphChannel.removeEventListener('message', onMsg);
      if (!acks.length) { resolve(false); return; }
      acks.sort((a, b) => (Number(b.lastFocusAt) || 0) - (Number(a.lastFocusAt) || 0));
      try {
        graphChannel.postMessage({ type: 'open-map-command', target: acks[0].clientId, reqId, mapId });
      } catch { /* ignore */ }
      resolve(true);
    }, 170);
  });
}

// 在主视图打开某个文件（已有主视图窗口就让它切换，没有才新开）
async function openMapInMain(node) {
  if (!node?.mapId) return false;
  const host = getHost();
  if (host?.openMap) {
    try {
      const res = await host.openMap(node.mapId);
      if (res && res.ok === false) { toast(res.error || '打开文件失败'); return false; }
      try { host.focus?.(); } catch { /* ignore */ }
      toast(`主视图已打开「${truncate(node.topic || node.title, 18)}」`);
      return true;
    } catch (err) {
      toast('打开文件失败：' + (err.message || err));
      return false;
    }
  }
  // 独立打开的星空图谱没有 opener 时，也用 BroadcastChannel 找到已打开的主视图窗口联动
  const found = await requestOpenExistingMainMap(node.mapId);
  if (found) { toast(`主视图已打开「${truncate(node.topic || node.title, 18)}」`); return true; }
  const win = openMainForNode(node);
  if (win) toast('已在新窗口打开这个文件');
  return Boolean(win);
}

// 在主视图显示并聚焦某个神经元：优先已有主视图（宿主 / 同浏览器的其它 MindLink 窗口），都没有才新开
async function showNodeInMainView(node) {
  if (!node?.mapId || !node?.nodeId) return false;
  const host = getHost();
  if (host?.openNode) {
    try {
      const res = await host.openNode({ mapId: node.mapId, nodeId: node.nodeId });
      if (res && res.ok === false) { toast(res.error || '主视图打开失败'); return false; }
      try { host.focus?.(); } catch { /* ignore */ }
      toast('主视图已跳到并聚焦这个神经元');
      return true;
    } catch (err) {
      toast('主视图打开失败：' + (err.message || err));
      return false;
    }
  }
  const found = await requestOpenExistingMain(node);
  if (found) { toast('主视图已跳到并聚焦这个神经元'); return true; }
  const win = openMainForNode(node);
  if (win) toast('没有找到已打开的主视图窗口，已新开一个并聚焦这个神经元');
  return Boolean(win);
}

// ---------------- 全库索引（搜索 / 孤岛 / 按链接量定大小共用） ----------------
/** 用全库 maps + links 建立索引：每个文件的跨文件链接总量 = 与其它文件的链接条数之和（每对按较强方向计一次） */
function buildGlobalIndex(maps, links) {
  const weight = new Map();
  for (const l of links || []) {
    const v = Math.max(l.ab || 0, l.ba || 0);
    if (!v) continue;
    weight.set(l.source, (weight.get(l.source) || 0) + v);
    weight.set(l.target, (weight.get(l.target) || 0) + v);
  }
  state.globalMaps = maps || [];
  state.globalLinkWeight = weight;
}

/** 确保全库索引已就绪：当前 data 是 domains 时 indexData 已同步建好；否则（直接打开文件星系 / 双链图谱）异步补拉一次 domains */
function refreshGlobalIndex() {
  if (state.globalMaps && state.globalLinkWeight) return Promise.resolve();
  if (state._globalIndexPromise) return state._globalIndexPromise;
  state._globalIndexPromise = fetch('/api/graph?scope=domains')
    .then((r) => (r.ok ? r.json() : null))
    .then((d) => { if (d && d.scope === 'domains') buildGlobalIndex(d.maps || [], d.links || []); })
    .catch(() => {})
    .finally(() => { state._globalIndexPromise = null; });
  return state._globalIndexPromise;
}

function globalLinkWeightOf(mapId) {
  if (state.globalLinkWeight && state.globalLinkWeight.has(mapId)) return state.globalLinkWeight.get(mapId) || 0;
  return totalLinkStrength(mapId);
}

/** 孤岛文件：全库中没有任何跨文件知识链接的文件（只在 domains 全库数据下可算） */
function orphanFiles() {
  if (state.data?.scope !== 'domains') return [];
  return (state.data?.maps || []).filter((m) => globalLinkWeightOf(m.id) === 0);
}

// ---------------- 数据索引 ----------------
function indexData(data) {
  state.mapsById = new Map();
  state.domainsByKey = new Map();
  state.domainGroups = new Map();
  state.relIndex = new Map();
  state.linkNodes = [];
  state.linkByKey = new Map();
  if (!data) return;
  if (data.scope === 'file' || data.scope === 'outline') {
    // 面包屑始终显示完整路径：全部星系 › 领域 › 文件夹 › 文件（直接打开 / 刷新后也一样）
    state.fileCrumbCtx = crumbCtxFromMeta(data.map);
  }
  if (data.scope === 'domains') {
    for (const d of data.domains || []) state.domainsByKey.set(d.key, d);
  }
  const maps = data.scope === 'outline' ? [data.map] : (data.scope === 'file' ? [data.map, ...(data.maps || [])] : (data.maps || []));
  for (const m of maps) {
    if (!m) continue;
    if (data.scope === 'domains' && !state.domainsByKey.has(m.domain)) {
      state.domainsByKey.set(m.domain, { key: m.domain, label: m.domainLabel, title: m.domain, fileCount: 1, nodeCount: m.nodeCount || 0, index: m.domainIndex || 0 });
    }
    if (m.domainIndex == null) {
      const d = state.domainsByKey.get(m.domain);
      if (d && d.index != null) m.domainIndex = d.index;
    }
    state.mapsById.set(m.id, m);
  }
  const addRel = (from, to, out, inc) => {
    if (!from || !to || from === to) return;
    if (!state.mapsById.has(from) || !state.mapsById.has(to)) return;
    let m = state.relIndex.get(from);
    if (!m) { m = new Map(); state.relIndex.set(from, m); }
    m.set(to, { mapId: to, out: out || 0, in: inc || 0, strength: Math.max(out || 0, inc || 0) });
  };
  for (const l of data.links || []) {
    addRel(l.source, l.target, l.ab || 0, l.ba || 0);
    addRel(l.target, l.source, l.ba || 0, l.ab || 0);
  }
  if (data.scope === 'domains') {
    // 领域内的一级文件夹分组（领域总览展开后使用）
    for (const m of data.maps || []) {
      let gm = state.domainGroups.get(m.domain);
      if (!gm) { gm = new Map(); state.domainGroups.set(m.domain, gm); }
      let g = gm.get(m.group);
      if (!g) {
        g = {
          key: m.group,
          label: m.direct ? '（直属文件）' : (m.groupLabel || m.domainLabel || m.group),
          full: m.direct ? m.domain : m.group,
          files: [], fileCount: 0, nodeCount: 0,
        };
        gm.set(m.group, g);
      }
      g.files.push(m);
      g.fileCount++;
      g.nodeCount += m.nodeCount || 0;
    }
    for (const [dk, gm] of state.domainGroups) {
      const arr = [...gm.values()].sort((a, b) => (b.fileCount - a.fileCount) || a.label.localeCompare(b.label, 'zh'));
      for (const g of arr) g.files.sort((a, b) => String(a.title || '').localeCompare(String(b.title || ''), 'zh'));
      state.domainGroups.set(dk, arr);
    }
  } else if (data.scope === 'outline') {
    state.linkNodes = data.nodes || [];
    state.linkByKey = new Map(state.linkNodes.map((n) => [n.key, n]));
    apiIndexDomains(data);
  }
  if (data.scope === 'domains') buildGlobalIndex(data.maps || [], data.links || []);
}

/** 从文件元信息推导面包屑上级：领域 / 文件夹（直属文件没有单独文件夹层） */
function crumbCtxFromMeta(m) {
  if (!m) return null;
  const direct = Boolean(m.direct);
  return {
    domainKey: m.domain || '（根目录）',
    domainLabel: m.domainLabel || m.domain || '（根目录）',
    groupKey: direct ? null : (m.group || null),
    groupLabel: direct ? null : (m.groupLabel || m.group || null),
  };
}

// 双链图谱接口本身不带领域列表；用已知领域表给文件着色的兜底（无则用 0 号星云色）
function apiIndexDomains(data) {
  if (!data?.map) return;
  if (data.map.domainIndex == null) data.map.domainIndex = 0;
}

function relStrength(a, b) {
  if (!a || !b) return 0;
  return state.relIndex.get(a)?.get(b)?.strength || 0;
}
function totalLinkStrength(mapId) {
  const m = state.relIndex.get(mapId);
  if (!m) return 0;
  let s = 0;
  for (const r of m.values()) s += r.strength;
  return s;
}
/** 当前文件（橙色大星）：只作为「当前所在文件」的标记，不代表父级 */
function isCurrentStar(n) {
  return Boolean(n && n.kind === 'map' && n.isCenter);
}

// ---------------- 构建当前可见的图（节点 + 聚合边） ----------------
function mapNodeFrom(m, { isCenter = false, strength = 0, r = 10 } = {}) {
  const title = m.title || m.topic || '（未命名文件）';
  const di = m.domainIndex ?? state.domainsByKey.get(m.domain)?.index ?? 0;
  return {
    id: 'map:' + m.id,
    kind: 'map',
    mapId: m.id,
    topic: title,
    folder: m.folder || '',
    domain: m.domain,
    domainLabel: m.domainLabel || m.domain,
    group: m.group,
    groupLabel: m.groupLabel || m.domainLabel || m.domain,
    direct: Boolean(m.direct),
    nodeCount: m.nodeCount || 0,
    domainIndex: di,
    color: colorOfIndex(di),
    strength,
    r,
    isCenter,
  };
}

/** 双链图谱配色：本文件节点按「所属一级分支」着色（同一分支同色系，只用于分组识别，不代表层级边） */
function linkSectionColor(section) {
  return colorOfIndex(Math.floor(hash01('sec:' + (section || '∅')) * DOMAIN_COLORS.length) % DOMAIN_COLORS.length);
}
/** 外部节点按所属文件着色（看得出它来自哪个文件） */
function linkExternalColor(mapId) {
  return colorOfIndex(Math.floor(hash01('map:' + mapId) * DOMAIN_COLORS.length) % DOMAIN_COLORS.length);
}

/** 文件关联网络里按文件夹归组的「关联文件夹」信息（用于进入组内看文件） */
function relatedGroupMeta(groupKey) {
  const related = state.data?.scope === 'file' ? (state.data.maps || []) : [];
  const files = related.filter((m) => m.group === groupKey);
  if (!files.length) return null;
  const first = files[0];
  return {
    key: groupKey,
    label: first.direct ? (first.domainLabel || first.domain || '（直属文件）') : (first.groupLabel || first.group || first.domainLabel || first.domain || '文件夹'),
    full: first.direct ? first.domain : first.group,
    domainKey: first.domain || '',
    domainIndex: first.domainIndex || 0,
    files,
  };
}

/** 跳转来源文件（有效时返回 { id, title, meta }）：只用于给来源文件加橙色描边 /「来自」标记，不改变层级 */
function activeOrigin() {
  if (state.scope !== 'file' || !state.fromMapId || state.fromMapId === state.mapId) return null;
  const meta = (state.data?.maps || []).find((m) => m.id === state.fromMapId);
  if (!meta) return null;
  return { id: meta.id, title: meta.title || '（未命名文件）', meta };
}

function buildView() {
  const data = state.data;
  const nodes = [];
  const byKey = new Map();
  const membership = [];
  state.containerOf = new Map();
  state.orbits = [];
  state._fileFocusEdges = null;
  if (!data) { state.nodes = []; state.byKey = byKey; state.edges = []; state.membership = []; return; }
  const addNode = (n) => { nodes.push(n); byKey.set(n.id, n); return n; };

  if (data.scope === 'file') {
    // 当前文件 · 链接网络：中心是当前文件（橙色大星），周围是与它有跨文件知识链接的文件（星越大链接越多）
    // 不再按父/子/孙分层；从别的文件跳来时给来源文件加橙色描边（isOrigin）作特殊标记
    const c = data.map;
    const related = data.maps || [];
    const originId = state.fromMapId && state.fromMapId !== c.id ? state.fromMapId : null;
    const fg = state.fileFocusGroup ? relatedGroupMeta(state.fileFocusGroup) : null;
    if (fg) {
      // 已进入某个「关联文件夹星系」：中心文件夹星系 + 组内文件恒星，点文件进入单个文件的网络
      const core = addNode({
        id: 'group:' + fg.key, kind: 'group', key: fg.key, domainKey: fg.domainKey, domainIndex: fg.domainIndex,
        topic: fg.label, full: fg.full, color: colorOfIndex(fg.domainIndex || 0),
        fileCount: fg.files.length,
        nodeCount: fg.files.reduce((s, m) => s + (m.nodeCount || 0), 0),
        weight: fg.files.reduce((s, m) => s + relStrength(c.id, m.id), 0),
        r: clamp(24 + Math.sqrt(fg.files.length) * 1.2, 28, 40), isCore: true, isRelatedGroup: true,
      });
      const sorted = [...fg.files].sort((a, b) => (relStrength(c.id, b.id) - relStrength(c.id, a.id)) || String(a.title || '').localeCompare(String(b.title || ''), 'zh'));
      const edges = [];
      for (const m of sorted) {
        const st = relStrength(c.id, m.id);
        const n = mapNodeFrom(m, { strength: st, r: clamp(7.5 + Math.log2(st + 1) * 1.25, 8, 12) });
        if (m.id === originId) n.isOrigin = true;
        n.parentId = core.id;
        addNode(n);
        state.containerOf.set(m.id, n.id);
        membership.push({ source: core.id, target: n.id, orbit: true });
        edges.push({ source: core.id, target: n.id, weight: Math.max(1, st), neuron: true });
      }
      state._fileFocusEdges = edges;
    } else {
      const centerNode = mapNodeFrom(c, { isCenter: true, strength: totalLinkStrength(c.id), r: 30 });
      centerNode.color = CURRENT_COLOR; // 当前文件（橙色大星）
      centerNode.isCurrent = true;
      addNode(centerNode);
      state.containerOf.set(c.id, centerNode.id);
      if (related.length <= RELATED_DIRECT_MAX) {
        for (const m of related) {
          const st = relStrength(c.id, m.id);
          const n = mapNodeFrom(m, { strength: st, r: clamp(7.5 + Math.log2(st + 1) * 1.25, 8, 12) });
          if (m.id === originId) n.isOrigin = true;
          addNode(n);
          state.containerOf.set(m.id, n.id);
          membership.push({ source: centerNode.id, target: n.id, orbit: true });
        }
      } else {
        // 枢纽文件：关联文件按文件夹归组成文件夹星系（点击可以拉近进入看组内文件，直到单个文件）
        const groups = new Map();
        for (const m of related) {
          let g = groups.get(m.group);
          if (!g) {
            g = {
              id: 'group:' + m.group, kind: 'group', key: m.group,
              domainKey: m.domain, domainIndex: m.domainIndex || 0,
              topic: m.direct ? m.domainLabel : (m.groupLabel || m.domainLabel),
              full: m.direct ? m.domain : m.group,
              color: colorOfIndex(m.domainIndex || 0),
              fileCount: 0, nodeCount: 0, weight: 0,
            };
            groups.set(m.group, g);
          }
          g.fileCount++;
          g.nodeCount += m.nodeCount || 0;
          g.weight += relStrength(c.id, m.id);
          if (m.id === originId) g.hasOrigin = true;
          state.containerOf.set(m.id, 'group:' + m.group);
        }
        for (const g of groups.values()) {
          g.r = clamp(11 + Math.sqrt(g.fileCount) * 1.8, 13, 20);
          if (g.hasOrigin) g.isOrigin = true;
          addNode(g);
          membership.push({ source: centerNode.id, target: g.id, orbit: true });
        }
      }
    }
  } else if (data.scope === 'outline') {
    // 当前文件 · 双链图谱：只画参与跳转双链的节点（本文件 + 被链接的其他文件节点）；父子层级不参与连边
    for (const ln of data.nodes || []) {
      const ext = Boolean(ln.external);
      const deg = ln.degree || 0;
      addNode({
        id: 'ln:' + ln.key, kind: 'lnode',
        lkey: ln.key, nodeId: ln.nodeId, mapId: ln.mapId, mapTitle: ln.mapTitle || '',
        external: ext, topic: ln.topic || '（空主题）', mark: ln.mark || '', terminal: Boolean(ln.terminal),
        section: ln.section || '', path: ln.path || '',
        out: ln.out || 0, in: ln.in || 0, degree: deg,
        color: ext ? linkExternalColor(ln.mapId) : linkSectionColor(ln.section),
        r: clamp(5.2 + Math.sqrt(deg + 1) * 2.1, 6, 15),
        groupKey: ext ? ('x:' + ln.mapId) : ('m:' + (ln.section || '∅')),
        groupKind: ext ? 'external' : 'local',
        groupLabel: ext ? (ln.mapTitle || '其他文件') : (ln.section || '本文件 · 顶层 / 根'),
      });
    }
  } else {
    const doms = data.domains || [];
    const activeDomain = [...state.expandedDomains][0] || null;
    if (!activeDomain) {
      // 全部星系总览：领域星系围成一圈，星越大 = 这个领域内文件的跨文件链接越多（不再是文件数）
      for (const m of data.maps || []) state.containerOf.set(m.id, 'domain:' + m.domain);
      for (const d of doms) {
        const w = (data.maps || []).reduce((sum, m) => (m.domain === d.key ? sum + globalLinkWeightOf(m.id) : sum), 0);
        addNode({
          id: 'domain:' + d.key, kind: 'domain', key: d.key,
          topic: d.label, full: d.title || d.key,
          fileCount: d.fileCount || 0, nodeCount: d.nodeCount || 0,
          domainIndex: d.index || 0, color: colorOfIndex(d.index || 0),
          weight: w,
          r: clamp(22 + Math.log2(1 + w) * 1.6, 23, 46),
          expanded: false, isHub: false,
        });
      }
    } else if (!state.focusGroupKey) {
      // 领域星系内部：中心领域核 + 文件夹小星系（或直属文件恒星）
      const d = doms.find((x) => x.key === activeDomain) || { key: activeDomain, label: activeDomain, title: activeDomain, fileCount: 0, nodeCount: 0, index: 0 };
      const core = addNode({
        id: 'domain:' + d.key, kind: 'domain', key: d.key, topic: d.label, full: d.title || d.key,
        fileCount: d.fileCount || 0, nodeCount: d.nodeCount || 0,
        domainIndex: d.index || 0, color: colorOfIndex(d.index || 0),
        r: clamp(30 + Math.sqrt(d.fileCount || 1) * 1.1, 32, 46),
        expanded: true, isHub: true, isCore: true,
      });
      const direct = (d.fileCount || 0) <= DOMAIN_DIRECT_MAX;
      if (direct) {
        for (const m of data.maps || []) {
          if (m.domain !== d.key) continue;
          const st = totalLinkStrength(m.id);
          const n = addNode(mapNodeFrom(m, { strength: st, r: clamp(7.5 + Math.log2(st + 1) * 1.0, 8, 12) }));
          n.parentId = core.id;
          state.containerOf.set(m.id, n.id);
          membership.push({ source: core.id, target: n.id, orbit: true });
        }
      } else {
        const groups = state.domainGroups.get(d.key) || [];
        const shown = groups.slice(0, 44);
        for (const g of shown) {
          const gw = g.files.reduce((sum, f) => sum + globalLinkWeightOf(f.id), 0);
          const node = addNode({
            id: 'group:' + g.key, kind: 'group', key: g.key, domainKey: d.key, domainIndex: d.index || 0,
            topic: g.label, full: g.full, color: colorOfIndex(d.index || 0),
            fileCount: g.fileCount, nodeCount: g.nodeCount, weight: gw,
            r: clamp(13 + Math.log2(1 + gw) * 1.35, 15, 24), parentId: core.id,
          });
          membership.push({ source: core.id, target: node.id, orbit: true });
          for (const m of g.files) state.containerOf.set(m.id, node.id);
        }
        const rest = groups.slice(44);
        if (rest.length) {
          const restNode = addNode({
            id: 'group-more:' + d.key, kind: 'more', moreKind: 'groups', domainKey: d.key,
            topic: `还有 ${rest.length} 个文件夹…`, label: `还有 ${rest.length} 个文件夹`, groups: rest,
            color: colorOfIndex(d.index || 0), r: 13, parentId: core.id,
          });
          membership.push({ source: core.id, target: restNode.id, orbit: true });
          for (const g of rest) for (const m of g.files) state.containerOf.set(m.id, restNode.id);
        }
      }
    } else {
      // 文件夹星系内部：中心文件夹核 + 组内文件恒星
      const d = doms.find((x) => x.key === activeDomain);
      const g = (state.domainGroups.get(activeDomain) || []).find((x) => x.key === state.focusGroupKey);
      if (!g) { state.focusGroupKey = null; buildView(); return; }
      const core = addNode({
        id: 'group:' + g.key, kind: 'group', key: g.key, domainKey: activeDomain,
        domainIndex: d?.index || 0, topic: g.label, full: g.full,
        color: colorOfIndex(d?.index || 0), fileCount: g.fileCount, nodeCount: g.nodeCount, weight: 0,
        r: clamp(26 + Math.sqrt(g.fileCount) * 1.2, 28, 40), isCore: true,
      });
      const files = [...g.files].sort((a, b) => (globalLinkWeightOf(b.id) - globalLinkWeightOf(a.id)) || ((b.nodeCount || 0) - (a.nodeCount || 0)) || String(a.title || '').localeCompare(String(b.title || ''), 'zh'));
      const shown = files.slice(0, 80);
      for (const m of shown) {
        const st = totalLinkStrength(m.id) || globalLinkWeightOf(m.id);
        const n = addNode(mapNodeFrom(m, { strength: st, r: clamp(7.5 + Math.log2(st + 1) * 0.9, 8, 12) }));
        n.parentId = core.id;
        state.containerOf.set(m.id, n.id);
        membership.push({ source: core.id, target: n.id, orbit: true });
      }
      const restFiles = files.slice(shown.length);
      if (restFiles.length) {
        const more = addNode({
          id: 'file-more:' + g.key, kind: 'more', moreKind: 'files', files: restFiles,
          topic: `还有 ${restFiles.length} 个文件…`, label: `还有 ${restFiles.length} 个文件`,
          color: colorOfIndex(d?.index || 0), r: 13, parentId: core.id,
        });
        membership.push({ source: core.id, target: more.id, orbit: true });
        for (const m of restFiles) state.containerOf.set(m.id, more.id);
      }
    }
  }

  state.nodes = nodes;
  state.byKey = byKey;
  state.membership = membership;

  // 聚合连线：按范围生成可见边
  const edges = [];
  if (data.scope === 'outline') {
    // 文件双链图谱：只画双链（跨文件 / 文件内 / 行内），单向带箭头、双向带双箭头
    for (const l of data.links || []) {
      const s = 'ln:' + l.source;
      const t = 'ln:' + l.target;
      if (!byKey.has(s) || !byKey.has(t)) continue;
      edges.push({
        source: s, target: t, weight: l.count || 1, link: true,
        bidirectional: Boolean(l.bidirectional), inline: Boolean(l.inline), cross: Boolean(l.cross),
      });
    }
  } else if (state._fileFocusEdges) {
    edges.push(...state._fileFocusEdges);
  } else {
    const pairMap = new Map();
    for (const p of data.links || []) {
      const ca = state.containerOf.get(p.source);
      const cb = state.containerOf.get(p.target);
      if (!ca || !cb || ca === cb) continue;
      const s = ca < cb ? ca : cb;
      const t = ca < cb ? cb : ca;
      const forward = ca < cb ? (p.ab || 0) : (p.ba || 0);
      const backward = ca < cb ? (p.ba || 0) : (p.ab || 0);
      const key = s + '\u0000' + t;
      let e = pairMap.get(key);
      if (!e) { e = { source: s, target: t, out: 0, back: 0 }; pairMap.set(key, e); }
      e.out += forward;
      e.back += backward;
    }
    for (const e of pairMap.values()) {
      // 双向知识链接两边各存一条（镜像），按较强方向计，避免重复计数
      e.weight = Math.max(e.out, e.back);
      if (e.weight > 0) edges.push(e);
    }
  }
  state.edges = edges;

  if (state.selectedKey && !byKey.has(state.selectedKey)) state.selectedKey = null;
  if (state.hoverKey && !byKey.has(state.hoverKey)) state.hoverKey = null;
  els.app.classList.toggle('has-sel', Boolean(state.selectedKey));

  layoutView();
  computeOrbits();
  if (state.search) applySearchMatches();
  renderCrumbs();
  renderStats();
  renderDetail();
  updateNavUI();
  els.empty.classList.toggle('hidden', nodes.length > 0);
  draw();
}

// ---------------- 布局：确定性径向布局（无实时物理模拟；星系核居中，子星系 / 恒星围成星轨） ----------------
function ringPack(items, { startR = 230, minArc = 96, gap = 84, cx = 0, cy = 0, startAngle = -Math.PI / 2 } = {}) {
  const total = items.length;
  if (!total) return;
  const rings = [];
  let capSum = 0;
  let r = startR;
  while (capSum < total) {
    const cap = Math.max(1, Math.floor((2 * Math.PI * r) / minArc));
    rings.push({ r, cap });
    capSum += cap;
    r += gap;
  }
  let idx = 0;
  for (const ring of rings) {
    const k = Math.min(total - idx, ring.cap);
    if (k <= 0) break;
    for (let j = 0; j < k; j++) {
      const a = startAngle + (j * 2 * Math.PI) / k;
      const node = items[idx++];
      node.x = cx + Math.cos(a) * ring.r;
      node.y = cy + Math.sin(a) * ring.r;
      node.angle = a;
      node.ringR = ring.r;
    }
  }
}

/** 文件双链图谱布局：按「所属分支 / 外部文件」分簇（簇只用于摆位分组，不画任何父子 / 包含连线） */
function layoutLinkGraph(nodes) {
  const groupMap = new Map();
  for (const n of nodes) {
    let g = groupMap.get(n.groupKey);
    if (!g) { g = { key: n.groupKey, kind: n.groupKind, label: n.groupLabel, items: [] }; groupMap.set(n.groupKey, g); }
    g.items.push(n);
  }
  const locals = [...groupMap.values()].filter((g) => g.kind === 'local')
    .sort((a, b) => (b.items.length - a.items.length) || a.label.localeCompare(b.label, 'zh'));
  const exts = [...groupMap.values()].filter((g) => g.kind === 'external')
    .sort((a, b) => (b.items.length - a.items.length) || a.label.localeCompare(b.label, 'zh'));

  const firstRing = (count) => Math.max(38, 34 + Math.sqrt(count) * 17);
  const clusterRadius = (count) => {
    if (count <= 1) return 42;
    let rest = count - 1;
    let r = firstRing(count);
    let far = r;
    while (rest > 0) {
      const cap = Math.max(1, Math.floor((TAU * r) / 58));
      rest -= cap;
      far = r;
      r += 44;
    }
    return Math.max(66, far + 34);
  };
  const packCluster = (g, cx, cy) => {
    const items = [...g.items].sort((a, b) => (b.degree - a.degree) || a.topic.localeCompare(b.topic, 'zh') || a.id.localeCompare(b.id));
    g.items = items;
    if (items.length === 1) {
      items[0].x = cx; items[0].y = cy;
      return;
    }
    items[0].x = cx; items[0].y = cy;
    ringPack(items.slice(1), { startR: firstRing(items.length), minArc: 58, gap: 44, cx, cy });
  };
  /** 把簇摆到一圈或多圈上（簇之间的位置只是排版，不是关系）；startR<=0 且只有 1 簇时放中心 */
  const placeClusters = (list, startR) => {
    if (!list.length) return 0;
    if (list.length === 1 && startR <= 0) {
      packCluster(list[0], 0, 0);
      return clusterRadius(list[0].items.length);
    }
    const radii = list.map((g) => clusterRadius(g.items.length));
    const maxR = Math.max(...radii);
    let idx = 0;
    let ringR = Math.max(startR, maxR + 100);
    let far = 0;
    while (idx < list.length) {
      let ang = -Math.PI / 2;
      let placed = 0;
      while (idx < list.length) {
        const g = list[idx];
        const gr = radii[idx];
        const need = (gr * 2 + 56) / ringR;
        if (placed > 0 && ang + need > -Math.PI / 2 + TAU) break;
        const mid = ang + need / 2;
        packCluster(g, Math.cos(mid) * ringR, Math.sin(mid) * ringR);
        ang += need;
        placed++;
        idx++;
        far = Math.max(far, ringR + gr + 26);
      }
      ringR = Math.max(far + 170, maxR + 110);
    }
    return far;
  };

  let localFar = 0;
  if (locals.length) localFar = placeClusters(locals, 0);
  if (exts.length) placeClusters(exts, Math.max(300, localFar + 150));
}

function layoutView() {
  const nodes = state.nodes;
  const data = state.data;
  if (!data || !nodes.length) return;
  for (const n of nodes) n.ringR = 0;
  if (data.scope === 'outline') {
    layoutLinkGraph(nodes);
  } else if (data.scope === 'file') {
    if (state.fileFocusGroup) {
      // 关联文件夹星系内部：文件夹核居中，组内关联文件恒星围成一圈
      const core = nodes.find((n) => n.isCore) || nodes[0];
      core.x = 0; core.y = 0; core.angle = -Math.PI / 2;
      const others = nodes.filter((n) => n !== core).sort((a, b) => ((b.strength || 0) - (a.strength || 0)) || String(a.topic || '').localeCompare(String(b.topic || ''), 'zh'));
      if (others.length) ringPack(others, { startR: others.length <= 4 ? 200 : others.length <= 8 ? 235 : 260, minArc: 102, gap: 92 });
    } else {
      // 当前文件居中（橙色大星），其余关联文件（含来源文件）对等围成一圈；来源文件只靠描边/徽标区分
      const center = nodes.find((n) => n.isCenter) || nodes[0];
      center.x = 0; center.y = 0; center.angle = -Math.PI / 2;
      const others = nodes.filter((n) => n !== center);
      if (others.length) {
        if (others[0].kind === 'group') {
          const sorted = [...others].sort((a, b) => ((b.weight || 0) - (a.weight || 0)) || ((b.fileCount || 0) - (a.fileCount || 0)) || a.topic.localeCompare(b.topic, 'zh'));
          ringPack(sorted, { startR: 250, minArc: 112, gap: 96 });
        } else {
          const sorted = [...others].sort((a, b) => (b.strength - a.strength) || a.topic.localeCompare(b.topic, 'zh'));
          const n = sorted.length;
          const R = n <= 4 ? 210 : n <= 6 ? 240 : n <= 10 ? 275 : n <= 15 ? 320 : 370;
          sorted.forEach((node, i) => {
            const a = -Math.PI / 2 + (i * 2 * Math.PI) / n;
            node.x = Math.cos(a) * R;
            node.y = Math.sin(a) * R;
            node.angle = a;
            node.ringR = R;
          });
        }
      }
    }
  } else {
    const core = nodes.find((n) => n.isCore);
    if (!core) {
      // 全部星系总览：领域星系均匀环形
      const doms = nodes.filter((n) => n.kind === 'domain');
      const n = doms.length;
      const RD = n <= 1 ? 0 : clamp(170 + n * 11, 240, 360);
      doms.forEach((d, i) => {
        const a = -Math.PI / 2 + (i * 2 * Math.PI) / Math.max(1, n);
        d.x = Math.cos(a) * RD;
        d.y = Math.sin(a) * RD;
        d.angle = a;
      });
    } else {
      core.x = 0; core.y = 0; core.angle = -Math.PI / 2;
      const kids = nodes.filter((n) => n.parentId === core.id);
      if (kids.length) {
        const groupMode = core.kind === 'group';
        ringPack(kids, groupMode
          ? { startR: 205, minArc: 84, gap: 78 }
          : { startR: 255, minArc: 106, gap: 92 });
      }
    }
  }
  for (const n of nodes) {
    const p = state.pos.get(n.id);
    if (p) { n.x = p.x; n.y = p.y; }
  }
}

function computeOrbits() {
  const bySource = new Map();
  for (const m of state.membership) {
    if (!m.orbit) continue;
    const s = state.byKey.get(m.source);
    const t = state.byKey.get(m.target);
    if (!s || !t) continue;
    let arr = bySource.get(m.source);
    if (!arr) { arr = new Set(); bySource.set(m.source, arr); }
    const rr = t.ringR || Math.hypot(t.x - s.x, t.y - s.y);
    arr.add(Math.round(rr / 6) * 6);
  }
  const orbits = [];
  for (const [sid, radii] of bySource) {
    const s = state.byKey.get(sid);
    if (!s) continue;
    for (const r of radii) if (r > 24) orbits.push({ x: s.x, y: s.y, r, color: s.color });
  }
  state.orbits = orbits;
}

// ---------------- 视口 / 镜头拉近转场 ----------------
function worldToScreen(x, y) {
  return { x: x * state.tr.k + state.tr.x, y: y * state.tr.k + state.tr.y };
}
function screenToWorld(x, y) {
  return { x: (x - state.tr.x) / state.tr.k, y: (y - state.tr.y) / state.tr.k };
}

function resizeCanvas() {
  const rect = els.canvas.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const w = Math.max(1, Math.round(rect.width));
  const h = Math.max(1, Math.round(rect.height));
  state.cssW = w;
  state.cssH = h;
  const pw = Math.round(w * dpr);
  const ph = Math.round(h * dpr);
  if (els.canvas.width !== pw || els.canvas.height !== ph) {
    els.canvas.width = pw;
    els.canvas.height = ph;
  }
}

function boundsOf(nodes) {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const n of nodes) {
    const ex = n.r + 74;
    const ey = n.r + 56;
    minX = Math.min(minX, n.x - ex);
    maxX = Math.max(maxX, n.x + ex);
    minY = Math.min(minY, n.y - ey);
    maxY = Math.max(maxY, n.y + ey + 58);
  }
  return { minX, maxX, minY, maxY };
}

/** 计算把 nodes 适配进画布（顶部留出层级路径条）的目标镜头；不直接改状态，供动画复用 */
function computeFit(nodes, { pad = 24, maxK = 1.45, minK = 0.25, top = 58, bottom = 34 } = {}) {
  const w = state.cssW;
  const h = state.cssH;
  if (!nodes.length) return { x: w / 2, y: (h + top) / 2, k: 1 };
  const b = boundsOf(nodes);
  const usableH = Math.max(140, h - top - bottom);
  const k = clamp(Math.min((w - pad * 2) / Math.max(90, b.maxX - b.minX), usableH / Math.max(90, b.maxY - b.minY)), minK, maxK);
  const cx = (b.minX + b.maxX) / 2;
  const cy = (b.minY + b.maxY) / 2;
  return { k, x: w / 2 - cx * k, y: top + usableH / 2 - cy * k };
}

function cancelAnim() {
  state.anim = null;
  state.revealAt = 0;
  state.revealFocus = null;
}

function ensureTick() {
  if (state.rafId) return;
  state.rafId = requestAnimationFrame(tickFrame);
}

function tickFrame(now) {
  state.rafId = 0;
  let active = false;
  const a = state.anim;
  if (a) {
    const t = clamp((now - a.start) / a.dur, 0, 1);
    const e = a.dir === 'out' ? easeInOutCubic(t) : easeOutCubic(t);
    state.tr = {
      k: a.from.k + (a.to.k - a.from.k) * e,
      x: a.from.x + (a.to.x - a.from.x) * e,
      y: a.from.y + (a.to.y - a.from.y) * e,
    };
    if (t >= 1) { state.anim = null; state.tr = { ...a.to }; }
    else active = true;
  }
  if (state.revealAt) {
    if (now - state.revealAt >= REVEAL_MS + 620) { state.revealAt = 0; state.revealFocus = null; }
    else active = true;
  }
  draw(now);
  if (active) ensureTick();
}

/**
 * 方向化镜头转场：
 * - 'in'（进入更小星系）：新视图从「已穿过星门」的放大镜头回落适配（镜头向前推进），光环向内收拢；
 * - 'out'（回到更大星系）：新视图先以远景（缩小）出现再推近适配（镜头向后拉远），光环向外扩散。
 */
function startTransitionAnim(target, { dir = 'in', focus = null } = {}) {
  const transDir = dir === 'out' ? 'out' : 'in';
  state.revealDir = transDir;
  state.lastTransition = { dir: transDir, at: Date.now() };
  if (REDUCED_MOTION) {
    state.tr = { ...target };
    state.anim = null;
    state.revealAt = 0;
    draw();
    return;
  }
  const fx = focus ? focus.x : state.cssW / 2;
  const fy = focus ? focus.y : (state.cssH - 24) / 2;
  const k0 = transDir === 'out'
    ? clamp(target.k * 0.46, 0.14, 4)
    : clamp(target.k * 1.8, 0.24, 5.2);
  const start = { k: k0, x: fx, y: fy };
  state.tr = { ...start };
  state.anim = { from: { ...start }, to: { ...target }, start: performance.now(), dur: transDir === 'out' ? 540 : 640, dir: transDir };
  state.revealAt = performance.now();
  state.revealFocus = { x: fx, y: fy };
  ensureTick();
}

function fitView({ animate = false, fromTr = null, focus = null, dir = 'in' } = {}) {
  resizeCanvas();
  const target = computeFit(state.nodes);
  if (animate) startTransitionAnim(target, { dir, focus });
  else { state.tr = target; draw(); }
}

function focusNodes(ids, { pad = 86, maxK = 1.08, minK = 0.5, animate = false, fromTr = null, focus = null, dir = 'in' } = {}) {
  resizeCanvas();
  const nodes = ids.map((id) => state.byKey.get(id)).filter(Boolean);
  const target = nodes.length
    ? computeFit(nodes, { pad, maxK, minK, top: 58, bottom: 34 })
    : computeFit(state.nodes);
  if (animate) startTransitionAnim(target, { dir, focus });
  else { state.tr = target; draw(); }
}

function centerOn(key, zoom = null) {
  const n = state.byKey.get(key);
  if (!n) return;
  if (zoom) state.tr.k = clamp(zoom, 0.3, 2.5);
  else if (state.tr.k < 0.8) state.tr.k = 0.95;
  state.tr.x = state.cssW / 2 - n.x * state.tr.k;
  state.tr.y = (state.cssH - 24) / 2 - n.y * state.tr.k;
  draw();
}

function focusPointOf(key) {
  const n = state.byKey.get(key);
  if (n) return worldToScreen(n.x, n.y);
  return { x: state.cssW / 2, y: (state.cssH - 24) / 2 };
}

/** 改状态 + 重建视图 + 按方向做镜头转场（dir: 'in' 进入更小星系 / 'out' 回到更大星系） */
function transitionInto(mutate, { focus = null, focusKey = null, fitOpts = null, dir = 'in' } = {}) {
  cancelAnim();
  mutate();
  let target;
  if (focusKey && state.byKey.has(focusKey)) {
    target = computeFit([state.byKey.get(focusKey)], { pad: 92, maxK: 1.02, minK: 0.55, top: 58, bottom: 34 });
  } else {
    target = fitOpts ? computeFit(state.nodes, fitOpts) : computeFit(state.nodes);
  }
  startTransitionAnim(target, { dir, focus });
}

function isOverlaySide() {
  return document.body.classList.contains('narrow');
}
function fitSideIfOverlay() {
  if (!isOverlaySide()) return;
  const node = state.byKey.get(state.selectedKey);
  if (!node) return;
  const sideW = Math.min(290, state.cssW * 0.86);
  const cx = state.tr.x + node.x * state.tr.k;
  const targetCx = (state.cssW - sideW) / 2;
  state.tr.x += targetCx - cx;
}

// ---------------- 绘制：深空星野 + 发光星系 + 星轨连线 ----------------
function drawHaloText(ctx, text, x, y, { size = 11.5, weight = '', color = '#33473b', align = 'center', baseline = 'top', halo = 'rgba(247,251,248,0.92)' } = {}) {
  if (!text) return;
  ctx.font = `${weight ? weight + ' ' : ''}${size}px ${FONT}`;
  ctx.textAlign = align;
  ctx.textBaseline = baseline;
  ctx.lineJoin = 'round';
  ctx.lineWidth = Math.max(3.2, size * 0.36);
  ctx.strokeStyle = halo;
  ctx.strokeText(text, x, y);
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
}

function roundRectPath(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  ctx.lineTo(x + rr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
  ctx.closePath();
}

function activeAround() {
  const active = state.hoverKey && state.byKey.has(state.hoverKey) ? state.byKey.get(state.hoverKey)
    : (state.selectedKey && state.byKey.has(state.selectedKey) ? state.byKey.get(state.selectedKey) : null);
  if (!active) return null;
  const around = new Set([active.id]);
  for (const e of state.edges) {
    if (e.source === active.id) around.add(e.target);
    else if (e.target === active.id) around.add(e.source);
  }
  for (const m of state.membership) {
    if (m.source === active.id) around.add(m.target);
    else if (m.target === active.id) around.add(m.source);
  }
  return { active, around };
}

// 背景星尘（确定性伪随机；随镜头平移 / 缩放产生视差，转场时轻微闪烁）
const STAR_DUST = (() => {
  let seed = 20261223;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  const stars = [];
  for (let i = 0; i < 300; i++) {
    const depth = 0.18 + rnd() * 0.82;
    stars.push({
      nx: rnd(), ny: rnd(), depth,
      r: rnd() < 0.86 ? (0.4 + rnd() * 0.6) : (1.0 + rnd() * 0.9),
      a: 0.14 + rnd() * 0.36,
      phase: rnd() * TAU,
      warm: rnd() < 0.16,
    });
  }
  return stars;
})();

function drawStarfield(ctx, w, h, now) {
  const k = clamp(state.tr.k, 0.2, 4);
  const zoomF = 1 + (k - 1) * 0.05;
  const twinkling = Boolean(state.anim || state.revealAt);
  const t = now * 0.001;
  for (const s of STAR_DUST) {
    const par = 0.12 + s.depth * 0.38;
    let x = w / 2 + (s.nx - 0.5) * w * zoomF * (0.94 + s.depth * 0.08) + state.tr.x * par * 0.24;
    let y = h / 2 + (s.ny - 0.5) * h * zoomF * (0.94 + s.depth * 0.08) + state.tr.y * par * 0.24;
    if (s.depth < 0.55) {
      x = ((x % w) + w) % w;
      y = ((y % h) + h) % h;
    }
    if (x < -4 || x > w + 4 || y < -4 || y > h + 4) continue;
    const tw = twinkling ? 0.78 + 0.22 * Math.sin(t * 1.8 + s.phase) : 1;
    ctx.globalAlpha = s.a * (0.5 + s.depth * 0.45) * tw;
    ctx.fillStyle = s.warm ? '#dfc59c' : (s.depth > 0.78 ? '#a8c2b0' : '#c4d7ca');
    ctx.beginPath();
    ctx.arc(x, y, s.r * (0.8 + s.depth * 0.45), 0, TAU);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

// 星系节点：柔光晕 + 倾斜盘环 + 两条旋臂星尘 + 明亮核球
function drawGalaxy(ctx, x, y, r, color, { phase = 0 } = {}) {
  const R = Math.max(3, r);
  const baseAlpha = ctx.globalAlpha;
  let g = ctx.createRadialGradient(x, y, R * 0.12, x, y, R * 3.2);
  g.addColorStop(0, hexAlpha(color, 0.26));
  g.addColorStop(0.34, hexAlpha(color, 0.11));
  g.addColorStop(0.68, hexAlpha(color, 0.04));
  g.addColorStop(1, hexAlpha(color, 0));
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(x, y, R * 3.2, 0, TAU);
  ctx.fill();
  for (const [rk, alpha, lw] of [[1.72, 0.40, 1.15], [2.24, 0.22, 0.9]]) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(phase * 0.3 - 0.38);
    ctx.scale(1, 0.56);
    ctx.beginPath();
    ctx.arc(0, 0, R * rk, 0, TAU);
    ctx.strokeStyle = hexAlpha(color, alpha);
    ctx.lineWidth = lw;
    ctx.stroke();
    ctx.restore();
  }
  const dust = mixHex(color, '#ffffff', 0.30);
  ctx.fillStyle = dust;
  for (let arm = 0; arm < 2; arm++) {
    for (let i = 1; i <= 11; i++) {
      const t = i / 11;
      const rr = R * (0.42 + t * 1.38);
      const ang = phase * 2 + arm * Math.PI + t * 2.5;
      const px = x + Math.cos(ang) * rr;
      const py = y + Math.sin(ang) * rr * 0.84;
      ctx.globalAlpha = baseAlpha * (0.78 - t * 0.52) * (arm ? 0.72 : 1);
      ctx.beginPath();
      ctx.arc(px, py, Math.max(0.55, R * 0.075 * (1.15 - t * 0.6)), 0, TAU);
      ctx.fill();
    }
  }
  ctx.globalAlpha = baseAlpha;
  const bg = ctx.createRadialGradient(x - R * 0.3, y - R * 0.32, R * 0.06, x, y, R);
  bg.addColorStop(0, '#ffffff');
  bg.addColorStop(0.26, mixHex(color, '#ffffff', 0.48));
  bg.addColorStop(0.72, color);
  bg.addColorStop(1, mixHex(color, '#2b4536', 0.42));
  ctx.fillStyle = bg;
  ctx.beginPath();
  ctx.arc(x, y, R, 0, TAU);
  ctx.fill();
  const cg = ctx.createRadialGradient(x, y, 0, x, y, R * 0.44);
  cg.addColorStop(0, 'rgba(255,255,255,0.96)');
  cg.addColorStop(0.5, hexAlpha(mixHex(color, '#ffffff', 0.72), 0.5));
  cg.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = cg;
  ctx.beginPath();
  ctx.arc(x, y, R * 0.44, 0, TAU);
  ctx.fill();
}

// 恒星节点（文件 / 神经元叶子）
function drawStar(ctx, x, y, r, color, { glint = false } = {}) {
  const R = Math.max(2.4, r);
  let g = ctx.createRadialGradient(x, y, R * 0.1, x, y, R * 3.4);
  g.addColorStop(0, hexAlpha(color, 0.32));
  g.addColorStop(0.4, hexAlpha(color, 0.10));
  g.addColorStop(1, hexAlpha(color, 0));
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(x, y, R * 3.4, 0, TAU);
  ctx.fill();
  g = ctx.createRadialGradient(x - R * 0.3, y - R * 0.34, R * 0.05, x, y, R);
  g.addColorStop(0, '#ffffff');
  g.addColorStop(0.32, mixHex(color, '#ffffff', 0.42));
  g.addColorStop(0.8, color);
  g.addColorStop(1, mixHex(color, '#2b4536', 0.36));
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(x, y, R, 0, TAU);
  ctx.fill();
  if (glint && R >= 4) {
    ctx.save();
    ctx.strokeStyle = hexAlpha(mixHex(color, '#ffffff', 0.2), 0.5);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x - R * 1.9, y);
    ctx.lineTo(x + R * 1.9, y);
    ctx.moveTo(x, y - R * 1.9);
    ctx.lineTo(x, y + R * 1.9);
    ctx.stroke();
    ctx.restore();
  }
}

function drawEnterBadge(ctx, x, y, color) {
  ctx.beginPath();
  ctx.arc(x, y, 8.5, 0, TAU);
  ctx.fillStyle = 'rgba(255,255,255,0.94)';
  ctx.fill();
  ctx.strokeStyle = hexAlpha(color, 0.9);
  ctx.lineWidth = 1.4;
  ctx.stroke();
  ctx.fillStyle = mixHex(color, '#1f3328', 0.35);
  ctx.font = `700 13px ${FONT}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('›', x + 0.6, y - 0.4);
}

function drawToggleBadge(ctx, x, y, color, expanded) {
  ctx.save();
  ctx.beginPath();
  ctx.arc(x, y, 7.4, 0, TAU);
  ctx.fillStyle = 'rgba(255,255,255,0.96)';
  ctx.fill();
  ctx.strokeStyle = hexAlpha(color, 0.9);
  ctx.lineWidth = 1.4;
  ctx.stroke();
  ctx.strokeStyle = expanded ? hexAlpha(color, 0.95) : '#3f5a49';
  ctx.lineWidth = 1.7;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(x - 3.1, y); ctx.lineTo(x + 3.1, y);
  if (!expanded) { ctx.moveTo(x, y - 3.1); ctx.lineTo(x, y + 3.1); }
  ctx.stroke();
  ctx.restore();
}

function edgeCurve(a, b, bend) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  const mx = (a.x + b.x) / 2 + (-dy / len) * bend;
  const my = (a.y + b.y) / 2 + (dx / len) * bend;
  return { mx, my, lx: (a.x + 2 * mx + b.x) / 4, ly: (a.y + 2 * my + b.y) / 4 };
}

const UI_ICON_IMGS = new Map();
function uiIconImage(name) {
  let img = UI_ICON_IMGS.get(name);
  if (!img) {
    img = new Image();
    img.onload = () => { try { draw(); } catch { /* ignore */ } };
    img.src = '/static/icons/ui-' + name + '.png';
    UI_ICON_IMGS.set(name, img);
  }
  return img;
}

function draw(now = performance.now()) {
  resizeCanvas();
  const ctx = els.canvas.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  const w = state.cssW;
  const h = state.cssH;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  const k = state.tr.k;

  drawStarfield(ctx, w, h, now);

  const byKey = state.byKey;
  const nodes = state.nodes;
  const activeInfo = activeAround();
  const active = activeInfo?.active || null;
  const around = activeInfo?.around || null;
  const matches = state.matches;
  const matchContainers = state.matchContainers;
  const reveal = state.revealAt;
  const lineAppear = reveal ? easeOutCubic(clamp((now - reveal) / 360, 0, 1)) : 1;
  const nodeAppear = (idx) => (reveal ? easeOutCubic(clamp((now - reveal - Math.min(idx, 30) * 12) / 380, 0, 1)) : 1);

  // ---- 星轨：星系核周围按距离开出的轨道圈 ----
  for (const o of state.orbits) {
    const c = worldToScreen(o.x, o.y);
    const rr = o.r * k;
    if (rr < 14 || rr > Math.max(w, h) * 2.2) continue;
    if (c.x < -rr - 20 || c.x > w + rr + 20 || c.y < -rr - 20 || c.y > h + rr + 20) continue;
    ctx.save();
    ctx.globalAlpha = 0.72 * lineAppear;
    ctx.strokeStyle = hexAlpha(o.color, 0.42);
    ctx.lineWidth = 1.05;
    ctx.setLineDash([3, 7]);
    ctx.beginPath();
    ctx.arc(c.x, c.y, rr, 0, TAU);
    ctx.stroke();
    ctx.restore();
  }

  // ---- 归属星轨 / 容器边（领域、文件夹的钻取导航，不是双链；双链图的边全部走下面 e.link 分支）----
  for (const m of state.membership) {
    if (m.orbit) continue;
    const s = byKey.get(m.source);
    const t = byKey.get(m.target);
    if (!s || !t) continue;
    const a = worldToScreen(s.x, s.y);
    const b = worldToScreen(t.x, t.y);
    const hot = active && (active.id === s.id || active.id === t.id);
    ctx.save();
    if (m.tree) {
      // 神经突触：由父节点向子节点延伸的微光曲线
      const dx = b.x - a.x, dy = b.y - a.y;
      const len = Math.hypot(dx, dy) || 1;
      const bend = clamp(len * 0.06, 4, 20) * (hash01(s.id + '>' + t.id) > 0.5 ? 1 : -1);
      const cv = edgeCurve(a, b, bend);
      const grad = ctx.createLinearGradient(a.x, a.y, b.x, b.y);
      grad.addColorStop(0, hexAlpha(s.color, hot ? 0.85 : 0.46));
      grad.addColorStop(1, hexAlpha(t.color, hot ? 0.85 : 0.34));
      ctx.globalAlpha = (hot ? 0.95 : 0.72) * lineAppear;
      ctx.strokeStyle = grad;
      ctx.lineWidth = hot ? 1.9 : (t.depth <= 1 ? 1.35 : 1.05);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.quadraticCurveTo(cv.mx, cv.my, b.x, b.y);
      ctx.stroke();
    } else {
      ctx.globalAlpha = (hot ? 0.8 : 0.42) * lineAppear;
      ctx.strokeStyle = hot ? 'rgba(63,143,99,0.85)' : 'rgba(105,140,119,0.48)';
      ctx.lineWidth = hot ? 1.4 : 1;
      ctx.setLineDash([3, 6]);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }
    ctx.restore();
  }

  // ---- 跨文件知识链接：发光的弧形连线，颜色取两端星系 ----
  const showAllWeights = state.edges.length <= 30 && state.nodes.length <= 26;
  const focusSet = state.focusSet;
  for (const e of state.edges) {
    if (focusSet && (!focusSet.has(e.source) || !focusSet.has(e.target))) continue;
    const s = byKey.get(e.source);
    const t = byKey.get(e.target);
    if (!s || !t) continue;
    const a = worldToScreen(s.x, s.y);
    const b = worldToScreen(t.x, t.y);
    const incident = Boolean(active && (e.source === active.id || e.target === active.id));
    let alpha = 1;
    if (active && !incident) alpha = e.link ? 0.1 : 0.14;
    if (matches) {
      const onMatch = matches.has(e.source) || matches.has(e.target) || matchContainers?.has(e.source) || matchContainers?.has(e.target);
      if (!onMatch && !incident) alpha = Math.min(alpha, 0.1);
    }
    if (e.link) {
      // 双链（文件双链图谱唯一的边）：发光弧线；单向 = 箭头，双向 = 两端箭头，行内链接 = 虚线
      const baseW = clamp(1.05 + Math.log2((e.weight || 1) + 1) * 0.55, 1.2, 3.4);
      const bend = clamp(Math.hypot(b.x - a.x, b.y - a.y) * 0.16, 14, 64) * (hash01(e.source + e.target) > 0.5 ? 1 : -1);
      const cv = edgeCurve(a, b, bend);
      const grad = ctx.createLinearGradient(a.x, a.y, b.x, b.y);
      grad.addColorStop(0, hexAlpha(s.color, incident ? 0.98 : 0.72));
      grad.addColorStop(1, hexAlpha(t.color, incident ? 0.98 : 0.72));
      ctx.save();
      ctx.lineCap = 'round';
      ctx.strokeStyle = grad;
      if (e.inline) ctx.setLineDash([4, 4]);
      // 外发光
      ctx.globalAlpha = alpha * lineAppear * (incident ? 0.24 : 0.12);
      ctx.lineWidth = incident ? baseW + 6 : baseW + 3.5;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.quadraticCurveTo(cv.mx, cv.my, b.x, b.y);
      ctx.stroke();
      // 主弧线
      ctx.globalAlpha = alpha * lineAppear;
      ctx.lineWidth = incident ? baseW + 0.9 : baseW;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.quadraticCurveTo(cv.mx, cv.my, b.x, b.y);
      ctx.stroke();
      if (k >= 0.5) {
        const arrow = (tip, ctl, color) => {
          const ang = Math.atan2(tip.y - ctl.y, tip.x - ctl.x);
          const size = clamp((incident ? 7.4 : 5.8) * Math.sqrt(k), 4.5, 9);
          const px = tip.x - Math.cos(ang) * 2.5;
          const py = tip.y - Math.sin(ang) * 2.5;
          ctx.beginPath();
          ctx.moveTo(px, py);
          ctx.lineTo(px - Math.cos(ang - 0.42) * size, py - Math.sin(ang - 0.42) * size);
          ctx.lineTo(px - Math.cos(ang + 0.42) * size, py - Math.sin(ang + 0.42) * size);
          ctx.closePath();
          ctx.fillStyle = hexAlpha(color, incident ? 0.98 : 0.82);
          ctx.fill();
        };
        ctx.setLineDash([]);
        arrow(b, { x: cv.mx, y: cv.my }, t.color);
        if (e.bidirectional) arrow(a, { x: cv.mx, y: cv.my }, s.color);
      }
      ctx.restore();
      continue;
    }
    const baseW = e.neuron ? 1.25 : clamp(1 + Math.log2(e.weight + 1) * 0.62, 1.1, 5.2);
    const bend = clamp(Math.hypot(b.x - a.x, b.y - a.y) * (e.neuron ? 0.22 : 0.1), e.neuron ? 18 : 10, e.neuron ? 74 : 46) * (hash01(e.source + e.target) > 0.5 ? 1 : -1);
    const cv = edgeCurve(a, b, bend);
    const grad = ctx.createLinearGradient(a.x, a.y, b.x, b.y);
    grad.addColorStop(0, hexAlpha(s.color, incident ? 0.95 : 0.62));
    grad.addColorStop(1, hexAlpha(t.color, incident ? 0.95 : 0.62));
    ctx.save();
    ctx.lineCap = 'round';
    ctx.strokeStyle = grad;
    if (e.neuron) { ctx.setLineDash([5, 5]); }
    // 外发光（宽而透明）
    ctx.globalAlpha = alpha * lineAppear * (incident ? 0.22 : (e.neuron ? 0.06 : 0.1));
    ctx.lineWidth = incident ? baseW + 7 : baseW + 4;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.quadraticCurveTo(cv.mx, cv.my, b.x, b.y);
    ctx.stroke();
    // 主连线
    ctx.globalAlpha = alpha * lineAppear;
    ctx.lineWidth = incident ? baseW + 0.8 : baseW;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.quadraticCurveTo(cv.mx, cv.my, b.x, b.y);
    ctx.stroke();
    ctx.restore();

    if (!e.neuron && k >= 0.42 && (incident || showAllWeights || e.weight >= 10)) {
      const txt = String(e.weight);
      ctx.save();
      ctx.globalAlpha = (incident ? 1 : Math.max(0.4, Math.min(1, alpha * 0.85 + 0.2))) * lineAppear;
      ctx.font = `${incident ? '700 ' : ''}10.5px ${FONT}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const tw = ctx.measureText(txt).width;
      ctx.fillStyle = incident ? 'rgba(230,244,235,0.96)' : 'rgba(255,255,255,0.92)';
      roundRectPath(ctx, cv.lx - tw / 2 - 5, cv.ly - 8.5, tw + 10, 17, 8);
      ctx.fill();
      ctx.strokeStyle = incident ? 'rgba(63,143,99,0.55)' : 'rgba(110,145,124,0.32)';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = incident ? '#2b6a47' : '#5c7365';
      ctx.fillText(txt, cv.lx, cv.ly + 0.5);
      ctx.restore();
    }
  }

  // ---- 天体（星系 / 恒星）----
  const rank = (n) => (n.kind === 'domain' ? 0 : n.kind === 'group' ? 1 : n.kind === 'more' ? 2 : 3)
    + (n.id === state.selectedKey || n.id === state.hoverKey ? 20 : 0);
  const order = [...nodes].sort((a, b) => rank(a) - rank(b));
  const mapStars = nodes.filter((n) => n.kind === 'map' && !n.isCenter).length;
  const multiMap = mapStars > 12;
  const manyMaps = mapStars > 24; // 几十个文件恒星时不逐个铺标签：放大 / 悬停 / 选中才显示文件名
  const multiGroup = nodes.filter((n) => n.kind === 'group').length > 14;
  const lnodeCount = nodes.filter((n) => n.kind === 'lnode').length;
  const manyWeaves = lnodeCount > 80; // 双链图节点较多时先隐藏标签，放大 / 悬停 / 选中 / 搜索命中再显示

  order.forEach((n, idx) => {
    if (focusSet && !focusSet.has(n.id)) return;
    const p = worldToScreen(n.x, n.y);
    if (p.x < -180 || p.x > w + 180 || p.y < -180 || p.y > h + 180) return;
    const app = nodeAppear(idx);
    if (app <= 0.001) return;
    let alpha = 1;
    if (active && !around.has(n.id)) alpha = 0.28;
    if (matches) {
      const hitNode = matches.has(n.id) || Boolean(matchContainers && matchContainers.has(n.id));
      if (!hitNode && !(around && around.has(n.id) && active)) alpha = Math.min(alpha, 0.22);
    }
    const r = Math.max(3.2, n.r * k * (0.66 + 0.34 * app));
    const isSel = state.selectedKey === n.id;
    const isHover = state.hoverKey === n.id;
    const isGalaxy = n.kind === 'domain' || n.kind === 'group'
      || (n.kind === 'map' && n.isCenter)
      || (n.kind === 'more' && n.moreKind !== 'outlineKids');
    const phase = hash01(n.id) * TAU;
    ctx.save();
    ctx.globalAlpha = alpha * app;

    if (isSel) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, r + 9, 0, TAU);
      ctx.fillStyle = hexAlpha(n.color, 0.1);
      ctx.fill();
    }

    if (isGalaxy) {
      const galaxyR = n.kind === 'more' ? r * 0.8 : r;
      drawGalaxy(ctx, p.x, p.y, galaxyR, n.kind === 'more' ? '#8fa3c8' : n.color, { phase });
    } else if (n.kind === 'lnode' && n.external) {
      // 外部文件节点：菱形（表示"跳转到其他文件里的神经元"）
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(Math.PI / 4);
      const rr = r * 0.9;
      ctx.beginPath();
      ctx.rect(-rr, -rr, rr * 2, rr * 2);
      const g = ctx.createLinearGradient(-rr, -rr, rr, rr);
      g.addColorStop(0, hexAlpha(mixHex(n.color, '#ffffff', 0.45), 0.96));
      g.addColorStop(1, hexAlpha(n.color, 0.86));
      ctx.fillStyle = g;
      ctx.fill();
      ctx.strokeStyle = hexAlpha('#ffffff', 0.9);
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.restore();
    } else {
      drawStar(ctx, p.x, p.y, r, n.color, { glint: n.kind === 'map' || (n.kind === 'lnode' && (isSel || isHover)) });
    }

    if (state.linkFrom && (n.id === state.linkFrom || (n.id === state.hoverKey && n.id !== state.linkFrom))) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, r + 6, 0, TAU);
      ctx.setLineDash(n.id === state.linkFrom ? [] : [4, 4]);
      ctx.strokeStyle = 'rgba(217,138,31,0.95)';
      ctx.lineWidth = 2.1;
      ctx.stroke();
      ctx.setLineDash([]);
    }
    if (isSel || isHover) {
      const col = n.marked ? MARK_COLOR : n.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, r + 4, 0, TAU);
      ctx.strokeStyle = isSel ? hexAlpha(mixHex(col, '#1f3328', 0.25), 0.95) : hexAlpha(col, 0.62);
      ctx.lineWidth = isSel ? 2.1 : 1.3;
      ctx.stroke();
      if (isSel) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, r + 10, 0, TAU);
        ctx.setLineDash([4, 6]);
        ctx.strokeStyle = hexAlpha(col, 0.42);
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }

    // 来源文件（刚从这里跳来）：橙色描边 + 上方「来自」徽标（和当前文件的橙色大星一同特殊显示，但不代表层级）
    if (n.isOrigin) {
      if (!isSel && !isHover) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, r + 4, 0, TAU);
        ctx.strokeStyle = hexAlpha(CURRENT_COLOR, 0.95);
        ctx.lineWidth = 2.1;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(p.x, p.y, r + 8.5, 0, TAU);
        ctx.setLineDash([4, 5]);
        ctx.strokeStyle = hexAlpha(CURRENT_COLOR, 0.45);
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.setLineDash([]);
      }
      if (k >= 0.5) {
        const bsize = clamp(9.2 * Math.sqrt(k), 7.6, 9.8);
        const bw = bsize * 2 + 9;
        const bh = bsize + 5;
        const bx = p.x - bw / 2;
        const by = p.y - r - bh - 8;
        roundRectPath(ctx, bx, by, bw, bh, bh / 2);
        ctx.fillStyle = hexAlpha(CURRENT_COLOR, 0.96);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.font = `700 ${bsize}px ${FONT}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('来自', p.x, by + bh / 2 + 0.5);
      }
    }

    // 可钻取的星系 / 文件夹：右上角小「›」徽标；外部文件节点画「↗」标记
    const canEnter = (n.kind === 'domain' && !n.expanded)
      || (n.kind === 'group' && !n.isCore)
      || (n.kind === 'map' && n.isCenter);
    if (canEnter) drawEnterBadge(ctx, p.x + r * 0.78, p.y - r * 0.78, n.color);
    if (n.kind === 'lnode' && n.external) {
      // 外部文件节点右上角：自绘 clay「↗」图标（不再用字符）
      const im = uiIconImage('external');
      const sz = clamp(17 * Math.sqrt(k), 11, 21);
      const bx = p.x + r * 0.5;
      const by = p.y - r * 1.25 - sz * 0.55;
      if (im.complete && im.naturalWidth) ctx.drawImage(im, bx, by, sz, sz);
      ctx.globalAlpha = 1;
    }

    // 标签
    if (n.kind === 'domain') {
      const size = clamp(13 * Math.sqrt(k), 10, 14);
      drawHaloText(ctx, truncate(n.topic, 12), p.x, p.y + r + 7, { size, weight: '600', color: isSel ? '#1f6a45' : '#1f2d25' });
      drawHaloText(ctx, n.isCore ? `${n.fileCount} 个文件 · 当前领域` : `${n.fileCount} 个文件 · 点击进入`, p.x, p.y + r + 7 + size + 3, { size: clamp(10 * Math.sqrt(k), 8.4, 10.6), color: isSel ? '#1f6a45' : '#5f7568' });
    } else if (n.kind === 'group') {
      const size = clamp(12 * Math.sqrt(k), 9.4, 13.2);
      const color = isSel ? '#1f6a45' : '#26382d';
      const lines = wrap2(n.topic, multiGroup ? 10 : 12);
      let ly = p.y + r + 7;
      drawHaloText(ctx, lines[0], p.x, ly, { size, weight: '600', color });
      if (lines[1]) { ly += size * 1.16; drawHaloText(ctx, lines[1], p.x, ly, { size, weight: '600', color }); }
      const sub = n.isCore ? `${n.fileCount} 个文件 · 当前文件夹` : (n.isOrigin ? `${n.fileCount} 个文件 · 含来源文件` : (multiGroup ? `${n.fileCount} 个文件` : `${n.fileCount} 个文件 · 点击进入`));
      drawHaloText(ctx, sub, p.x, ly + size + 3, { size: clamp(9.8 * Math.sqrt(k), 8.2, 10.5), color: n.isOrigin && !n.isCore ? '#b25a1c' : '#5f7568' });
    } else if (n.kind === 'lnode') {
      const showLabel = !manyWeaves || isSel || isHover || n.degree >= 3 || k >= 1.05 || Boolean(matches && matches.has(n.id));
      if (showLabel) {
        const size = clamp((n.external ? 10.4 : 11.2) * Math.sqrt(k), 8.2, 12.4);
        const color = isSel ? '#1f6a45' : (n.external ? '#54707a' : (n.mark ? '#a55f10' : '#26382d'));
        const lines = wrap2(`${n.external ? '外部 · ' : ''}${n.mark ? n.mark : n.topic}`, n.external ? 11 : 12);
        let ly = p.y + r + (n.external ? 6 : 4.5);
        drawHaloText(ctx, lines[0], p.x, ly, { size, weight: isSel || n.mark ? '600' : '', color });
        if (lines[1]) { ly += size * 1.15; drawHaloText(ctx, lines[1], p.x, ly, { size, weight: isSel || n.mark ? '600' : '', color }); }
        if (isSel || isHover) {
          const sub = (n.external ? `外部文件：${n.mapTitle || '其他文件'}` : (n.section ? `分支：${n.section}` : '本文件 · 顶层 / 根'))
            + ` · 出 ${n.out} / 入 ${n.in} 条双链`;
          drawHaloText(ctx, sub, p.x, ly + size + 3, { size: clamp(9.4 * Math.sqrt(k), 8, 10.2), color: '#5f7568' });
        }
      }
    } else if (n.kind === 'more') {
      const size = clamp(11.2 * Math.sqrt(k), 9, 12.4);
      const lines = wrap2(n.topic, 13);
      drawHaloText(ctx, lines[0], p.x, p.y + r + 6, { size, weight: '600', color: '#4f6658' });
      if (lines[1]) drawHaloText(ctx, lines[1], p.x, p.y + r + 6 + size * 1.16, { size, weight: '600', color: '#4f6658' });
    } else {
      const isCur = Boolean(n.isCenter);
      const isOrigin = Boolean(n.isOrigin);
      const size = clamp((isCur ? 15 : (isOrigin ? 12.8 : 11.8)) * Math.sqrt(k), 9.2, isCur ? 15.5 : (isOrigin ? 14 : 13.2));
      const maxChars = isCur ? 20 : (isOrigin ? 15 : (multiMap ? 11 : 13));
      const color = isSel ? '#1f6a45' : '#26382d';
      const weight = isCur || isOrigin || isSel ? '600' : '';
      if (isCur) {
        drawHaloText(ctx, truncate(n.topic, maxChars), p.x, p.y + r + 6, { size, weight, color: '#17281e' });
        drawHaloText(ctx, `${fmt(n.nodeCount)} 个节点 · 当前文件`, p.x, p.y + r + 6 + size + 3, { size: clamp(10 * Math.sqrt(k), 8.5, 10.6), color: '#8a4a1c' });
      } else if (isOrigin) {
        const lines = wrap2(n.topic, maxChars);
        let ly = p.y + r + 5;
        drawHaloText(ctx, lines[0], p.x, ly, { size, weight, color });
        if (lines[1]) { ly += size * 1.14; drawHaloText(ctx, lines[1], p.x, ly, { size, weight, color }); }
        drawHaloText(ctx, `来源文件 · 从这里跳来 · ${relStrength(state.mapId, n.mapId)} 条链接`, p.x, ly + size + 3, { size: clamp(9.6 * Math.sqrt(k), 8, 10.4), color: '#b25a1c' });
      } else if (isSel || isHover || !manyMaps || k >= 1.08) {
        const lines = wrap2(n.topic, maxChars);
        drawHaloText(ctx, lines[0], p.x, p.y + r + 5, { size, weight, color });
        if (lines[1]) drawHaloText(ctx, lines[1], p.x, p.y + r + 5 + size * 1.14, { size, weight, color });
      }
    }

    // 搜索命中：琥珀色光圈 / 折叠容器虚线光圈
    if (matches && matches.has(n.id)) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, r + 6, 0, TAU);
      ctx.strokeStyle = 'rgba(217,138,31,0.95)';
      ctx.lineWidth = 2.2;
      ctx.stroke();
    } else if (matches && matchContainers && matchContainers.has(n.id)) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, r + 7, 0, TAU);
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = 'rgba(217,138,31,0.85)';
      ctx.lineWidth = 1.8;
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.restore();
  });

  // ---- 转场：方向不同 —— 进入更小星系 = 冰蓝星门向内收拢；回到更大星系 = 暖金波纹向外扩散 ----
  if (reveal) {
    const dirOut = state.revealDir === 'out';
    const dur = dirOut ? 860 : 980;
    const t = clamp((now - reveal) / dur, 0, 1);
    if (t < 1) {
      const f = state.revealFocus || { x: w / 2, y: (h - 24) / 2 };
      const R = Math.max(w, h);
      const rings = dirOut ? [[0, 0.5], [0.18, 0.36]] : [[0, 0.62], [0.2, 0.46]];
      for (const [delay, maxK] of rings) {
        const tt = clamp((t - delay) / (1 - delay), 0, 1);
        if (tt <= 0) continue;
        const rr = dirOut
          ? 14 + easeOutCubic(tt) * R * maxK
          : Math.max(10, (1 - easeOutCubic(tt)) * R * maxK + 10);
        ctx.save();
        ctx.globalAlpha = (dirOut ? (1 - tt) * 0.5 : (1 - tt) * (1 - tt) * 0.75 + 0.05);
        ctx.strokeStyle = dirOut ? 'rgba(214,146,40,0.85)' : 'rgba(46,136,150,0.8)';
        ctx.lineWidth = (dirOut ? 2.8 : 3.4) * (1 - tt) + 0.6;
        if (dirOut) ctx.setLineDash([9, 6]);
        ctx.beginPath();
        ctx.arc(f.x, f.y, rr, 0, TAU);
        ctx.stroke();
        if (!dirOut) {
          // 进入时：内侧再叠一圈，像星门向中心收束
          ctx.globalAlpha *= 0.55;
          ctx.beginPath();
          ctx.arc(f.x, f.y, Math.max(6, rr * 0.72), 0, TAU);
          ctx.stroke();
        }
        ctx.restore();
      }
      const g = ctx.createRadialGradient(f.x, f.y, 0, f.x, f.y, 300);
      if (dirOut) {
        g.addColorStop(0, `rgba(214,146,40,${0.16 * (1 - t)})`);
        g.addColorStop(1, 'rgba(214,146,40,0)');
      } else {
        g.addColorStop(0, `rgba(56,150,140,${0.24 * (1 - t)})`);
        g.addColorStop(0.4, `rgba(70,160,130,${0.1 * (1 - t)})`);
        g.addColorStop(1, 'rgba(70,160,130,0)');
      }
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(f.x, f.y, 300, 0, TAU);
      ctx.fill();
    }
  }
}

// ---------------- 命中 / 提示 ----------------
function hitTest(sx, sy) {
  const nodes = state.nodes;
  const focusSet = state.focusSet;
  for (let i = nodes.length - 1; i >= 0; i--) {
    const n = nodes[i];
    if (focusSet && !focusSet.has(n.id)) continue;
    const p = worldToScreen(n.x, n.y);
    const r = Math.max(8, n.r * state.tr.k + 4);
    const dx = sx - p.x;
    const dy = sy - p.y;
    if (dx * dx + dy * dy <= r * r) return n;
  }
  return null;
}

function hideTipOnly() {
  els.tip?.classList.add('hidden');
}

/** 隐藏小提示（同时收起悬停预览卡） */
function hideTip() {
  hideTipOnly();
  hideHoverCard();
}

function showTip(node, sx, sy) {
  const lines = [];
  const hint = (text) => lines.push({ text, small: true });
  if (node.kind === 'domain') {
    lines.push({ text: `${node.topic} · ${node.fileCount} 个文件 · ${fmt(node.nodeCount)} 个节点`, strong: true });
    if (node.full && node.full !== node.topic) lines.push({ text: `文件夹：${node.full}` });
    let cross = 0;
    for (const e of state.edges) if (e.source === node.id || e.target === node.id) cross++;
    if (cross) lines.push({ text: `${cross} 组跨领域知识链接` });
    if (node.expanded) { lines.push({ text: '当前领域星系' }); hint('单击进入 / 上方层级 ↑ 回更大星系 · 右键更多'); }
    else { lines.push({ text: `点击进入这个星系（${node.fileCount} 个文件）` }); hint('单击进入 · 右键打开详情 / 更多'); }
  } else if (node.kind === 'group') {
    lines.push({ text: `${node.topic} · ${node.fileCount} 个文件 · ${fmt(node.nodeCount)} 个节点`, strong: true });
    if (node.full && node.full !== node.topic) lines.push({ text: `文件夹：${node.full}` });
    if (state.scope === 'domains') {
      if (node.isCore) { lines.push({ text: '当前文件夹星系' }); hint('点上方层级 ↑ 回到领域星系'); }
      else { lines.push({ text: '单击进入这个文件夹星系；进入后右侧列出组内文件' }); hint('单击进入 · 右键更多'); }
    } else if (state.scope === 'file') {
      if (state.fileFocusGroup === node.key) { lines.push({ text: `当前关联文件夹星系（${node.fileCount} 个文件）` }); hint('单击组内文件看对应神经元 · 双击进入它的星系网络'); }
      else {
        lines.push({ text: `与当前文件共 ${node.weight || 0} 条链接` });
        if (node.isOrigin) lines.push({ text: '这个文件夹里有来源文件（橙色描边）' });
        lines.push({ text: `单击进入这个关联文件夹星系（${node.fileCount} 个文件）` });
        hint('进入后右侧列出组内文件 · 可继续钻到单个文件');
      }
    } else {
      lines.push({ text: '点击进入这个文件夹星系（更小星系）' }); hint('进入后右侧列出组内文件');
    }
  } else if (node.kind === 'lnode') {
    lines.push({ text: `${node.mark ? '标记 · ' + node.mark : node.topic}`, strong: true });
    if (node.external) lines.push({ text: `外部文件：${node.mapTitle || '其他文件'}${node.path ? ' › ' + node.path : ''}` });
    else lines.push({ text: node.path ? `路径：${node.path}` : '本文件 · 顶层 / 根节点' });
    lines.push({ text: `双链：出 ${node.out} · 入 ${node.in}（${node.degree} 条）${node.mark && node.mark !== node.topic ? ` · 原标题：${node.topic}` : ''}` });
    hint('单击右侧看它链接到 / 被谁链接 · 双击在主视图定位这个神经元');
  } else if (node.kind === 'more') {
    lines.push({ text: node.topic, strong: true });
    lines.push({ text: node.moreKind === 'groups' ? '文件夹太多，画布只画出前 44 个；其余文件夹在右侧列表里' : '这一层文件太多，画布只画出前一部分；其余在右侧列表里' });
    hint('单击在右侧查看剩余列表');
  } else {
    const rel = state.relIndex.get(node.mapId);
    let total = 0;
    if (rel) for (const r of rel.values()) total += r.strength;
    lines.push({ text: node.topic, strong: true });
    lines.push({ text: `${node.folder || '未分类'} · ${fmt(node.nodeCount)} 个节点` });
    lines.push({ text: `${rel?.size || 0} 个关联文件 / ${total} 条知识链接` });
    if (state.scope === 'file') {
      if (node.isCenter) {
        lines.push({ text: '当前文件（橙色大星）· 周围是与它有链接的文件' });
        hint('单击进入文件双链图谱 · 右键更多');
      } else if (node.isOrigin) {
        lines.push({ text: '来源文件（橙色描边 · 你刚从它跳来）' });
        lines.push({ text: `与当前文件 ${relStrength(state.mapId, node.mapId)} 条链接` });
        hint('单击看详情 · 双击进入它的星系网络（以它为中心）· 右键更多');
      } else {
        lines.push({ text: `与当前文件 ${relStrength(state.mapId, node.mapId)} 条链接` });
        hint('单击看详情 · 双击进入它的星系网络 · 右键更多');
      }
    } else {
      hint('单击看详情 · 双击进入它的星系网络 · 右键更多');
    }
  }
  els.tip.innerHTML = '';
  for (const l of lines) {
    const div = make(l.small ? 'small' : 'div', '', l.text);
    if (l.strong) div.style.fontWeight = '600';
    els.tip.appendChild(div);
  }
  els.tip.classList.remove('hidden');
  const tipW = els.tip.offsetWidth;
  const tipH = els.tip.offsetHeight;
  let x = sx + 14;
  let y = sy + 14;
  if (x + tipW > state.cssW - 8) x = sx - tipW - 12;
  if (y + tipH > state.cssH - 8) y = sy - tipH - 12;
  els.tip.style.left = Math.max(4, x) + 'px';
  els.tip.style.top = Math.max(4, y) + 'px';
}

// ---------------- 选中 / 进入星系 / 层级路径（面包屑）与方向化钻取 ----------------
function setSelected(key, { center = false, zoom = null } = {}) {
  if (key && state.focusMode && state.focusSet && !state.focusSet.has(key)) {
    resetFocus();
  }
  if (key && !state.byKey.has(key)) key = null;
  if (!key) state.orphanPanel = false;
  const changed = state.selectedKey !== key;
  state.selectedKey = key;
  closeNodeMenu();
  if (changed) {
    state.pairToken++;
  }
  els.app.classList.toggle('has-sel', Boolean(key));
  if (key) {
    fitSideIfOverlay();
    if (center) centerOn(key, zoom);
  }
  renderDetail();
  renderStats();
  draw();
}

function selectCore(key) {
  state.selectedKey = key && state.byKey.has(key) ? key : null;
  state.pairToken++;
  els.app.classList.toggle('has-sel', Boolean(state.selectedKey));
}

/** 某个文件所属的领域 / 文件夹层级（用于从文件网络的面包屑跳回） */
function domainCtxOf(mapId) {
  const m = state.mapsById.get(mapId);
  if (!m) return null;
  const d = state.domainsByKey.get(m.domain);
  const g = m.group ? (state.domainGroups.get(m.domain) || []).find((x) => x.key === m.group) : null;
  return {
    domainKey: m.domain,
    domainLabel: d?.label || m.domainLabel || m.domain,
    groupKey: m.direct ? null : (m.group || null),
    groupLabel: m.direct ? null : (g?.label || m.groupLabel || m.group || null),
  };
}

function currentDomainsCtx() {
  if (state.scope !== 'domains') return null;
  const dk = [...state.expandedDomains][0] || null;
  if (!dk) return null;
  const d = state.domainsByKey.get(dk) || state.data?.domains?.find((x) => x.key === dk);
  const g = state.focusGroupKey ? (state.domainGroups.get(dk) || []).find((x) => x.key === state.focusGroupKey) : null;
  return { domainKey: dk, domainLabel: d?.label || dk, groupKey: g?.key || null, groupLabel: g?.label || null };
}

/** 面包屑：始终完整显示层级路径（全部星系 › 领域 › 文件夹 › 文件 › 双链图谱） */
function buildCrumbs() {
  const trail = [{ kind: 'all', label: '全部星系', icon: 'sparkle' }];
  if (!state.data) return trail;
  if (state.scope === 'domains') {
    const dk = [...state.expandedDomains][0] || null;
    if (dk) {
      const d = state.domainsByKey.get(dk) || state.data.domains?.find((x) => x.key === dk);
      trail.push({ kind: 'domain', key: dk, label: d?.label || dk, icon: 'globe' });
      if (state.focusGroupKey) {
        const g = (state.domainGroups.get(dk) || []).find((x) => x.key === state.focusGroupKey);
        if (g) trail.push({ kind: 'group', key: g.key, domainKey: dk, label: g.label, icon: 'folder' });
      }
    }
    return trail;
  }
  const ctx = state.fileCrumbCtx || crumbCtxFromMeta(state.data.map);
  if (ctx) {
    trail.push({ kind: 'domain', key: ctx.domainKey, label: ctx.domainLabel, icon: 'globe' });
    if (ctx.groupKey) trail.push({ kind: 'group', key: ctx.groupKey, domainKey: ctx.domainKey, label: ctx.groupLabel, icon: 'folder' });
  }
  if (state.scope === 'file') {
    trail.push({ kind: 'file', mapId: state.mapId, label: state.data.map?.title || state.mapsById.get(state.mapId)?.title || '文件', icon: 'doc' });
    if (state.fileFocusGroup) {
      const fg = relatedGroupMeta(state.fileFocusGroup);
      trail.push({ kind: 'relatedGroup', mapId: state.mapId, groupKey: state.fileFocusGroup, label: fg?.label || '关联文件夹', icon: 'folder' });
    }
    return trail;
  }
  // 文件 · 双链图谱（只表达双链关系；没有父子层级节点链）
  const map = state.data.map;
  trail.push({ kind: 'file', mapId: map?.id || state.mapId, label: map?.title || '当前文件', icon: 'doc' });
  trail.push({ kind: 'insideRoot', mapId: map?.id, label: '双链图谱', icon: 'link' });
  return trail;
}

function renderCrumbs() {
  if (!els.crumb) return;
  const trail = buildCrumbs();
  state.trail = trail;
  els.crumb.innerHTML = '';
  trail.forEach((item, i) => {
    if (i > 0) els.crumb.appendChild(make('span', 'gc-sep', '›'));
    const isLast = i === trail.length - 1;
    const btn = make('button', 'gc-item' + (isLast ? ' current' : ' gc-up'));
    btn.type = 'button';
    btn.dataset.kind = item.kind;
    if (!isLast) {
      // 祖先层级：明确标记「↑ 回更大星系 / 上层」
      const dir = make('span', 'gc-dir', '↑');
      dir.title = item.kind === 'insideNode' ? '回到该节点并定位（上层）' : '回到更大星系 / 上层';
      btn.appendChild(dir);
    }
    if (item.icon) {
      const ic = make('span', 'gc-ico');
      ic.appendChild(gwi(item.icon, 'no-mr'));
      btn.appendChild(ic);
    }
    btn.appendChild(make('span', 'gc-label', truncate(item.label, 24)));
    if (isLast) {
      btn.disabled = true;
      btn.title = `当前层级：${item.label}`;
    } else {
      btn.title = item.kind === 'insideNode'
        ? `定位到这个节点：${item.label}`
        : `↑ 回到更大星系 / 上层：${item.label}`;
      btn.addEventListener('click', () => onCrumbClick(trail, i));
    }
    els.crumb.appendChild(btn);
  });
  try { els.crumb.scrollLeft = els.crumb.scrollWidth; } catch { /* ignore */ }
}

function onCrumbClick(trail, idx) {
  const item = trail[idx];
  if (!item) return;
  const fp = { x: state.cssW / 2, y: 40 };
  hideTip();
  closeNodeMenu();
  if (item.kind === 'all') {
    toast('↑ 回到更大星系：全部星系总览');
    openDomainsAt({ focus: fp, dir: 'out' });
    return;
  }
  if (item.kind === 'domain') {
    toast(`↑ 回到更大星系：领域「${item.label}」`);
    openDomainsAt({ domainKey: item.key, focus: fp, dir: 'out' });
    return;
  }
  if (item.kind === 'group') {
    toast(`↑ 回到更大星系：文件夹「${item.label}」`);
    openDomainsAt({ domainKey: item.domainKey, groupKey: item.key, focus: fp, dir: 'out' });
    return;
  }
  if (item.kind === 'file') {
    if (state.scope === 'file' && state.mapId === item.mapId && !state.fileFocusGroup) return;
    toast(`↑ 回到更大星系：文件「${item.label}」`);
    if (state.scope === 'file') {
      exitRelatedGroup({ focus: fp, silent: true });
      return;
    }
    enterFileNetwork(item.mapId, { push: false, ctx: state.fileCrumbCtx, dir: 'out', focus: fp });
    return;
  }
  if (item.kind === 'relatedGroup') return;
  if (item.kind === 'insideRoot') {
    // 回到双链图谱整体：取消节点选中，镜头拉远看全图
    toast('↑ 回到文件双链图谱整体');
    setSelected(null);
    cancelAnim();
    fitView({ animate: true, dir: 'out' });
  }
}

// ---------------- 领域星系：全部 → 领域 → 文件夹（点击 = 进入更小星系，层级 = 回到更大星系） ----------------
function exitDomainsToAll(opts = {}) {
  resetFocus();
  if (state.scope !== 'domains') return;
  const activeKey = [...state.expandedDomains][0] || '';
  const fp = opts.focus || (activeKey ? focusPointOf('domain:' + activeKey) : null);
  transitionInto(() => {
    state.expandedDomains = new Set();
    state.focusGroupKey = null;
    state.pos.clear();
    clearSearch();
    state.selectedKey = null;
    els.app.classList.remove('has-sel');
    state.pairToken++;
    buildView();
  }, { focus: fp, dir: 'out' });
  if (!opts.silent) toast('↑ 回到更大星系：全部星系总览');
}

function enterDomain(key) {
  resetFocus();
  if (state.scope !== 'domains') return;
  const fp = focusPointOf('domain:' + key);
  transitionInto(() => {
    state.expandedDomains = new Set([key]);
    state.focusGroupKey = null;
    state.pos.clear();
    clearSearch();
    state.selectedKey = 'domain:' + key;
    state.pairToken++;
    els.app.classList.toggle('has-sel', true);
    buildView();
  }, { focus: fp, dir: 'in' });
  const d = state.domainsByKey.get(key) || state.data?.domains?.find((x) => x.key === key);
  toast(`↓ 进入更小星系：「${d?.label || key}」领域 · ${d ? `${d.fileCount} 个文件` : ''} · 点文件夹 / 文件继续进入，或点上方层级 ↑ 返回`);
}

function enterGroup(groupKey, { domainKey = null, focus = null } = {}) {
  resetFocus();
  if (state.scope !== 'domains') return;
  const dk = domainKey || [...state.expandedDomains][0] || null;
  if (!dk) return;
  const fp = focus || focusPointOf('group:' + groupKey);
  transitionInto(() => {
    state.expandedDomains = new Set([dk]);
    state.focusGroupKey = groupKey;
    state.pos.clear();
    clearSearch();
    state.selectedKey = 'group:' + groupKey;
    state.pairToken++;
    els.app.classList.toggle('has-sel', true);
    buildView();
  }, { focus: fp, dir: 'in' });
  const g = (state.domainGroups.get(dk) || []).find((x) => x.key === groupKey);
  toast(`↓ 进入更小星系：文件夹「${g?.label || '文件夹'}」· ${g?.fileCount || 0} 个文件 · 点文件进入它的网络`);
}

/** 旧接口名保留：在全部星系点领域 = 进入（更小）；在领域内再点当前领域 = 回到全部（更大） */
function toggleDomain(key) {
  if (state.scope !== 'domains') return;
  const active = [...state.expandedDomains][0] || null;
  if (active === key && !state.focusGroupKey) { exitDomainsToAll(); return; }
  enterDomain(key);
}

/** 跳到领域总览 / 某领域 / 某文件夹星系（可从任意范围的面包屑或文件详情调用）；dir = 'out' 回到更大星系，'in' 进入更小 */
async function openDomainsAt({ domainKey = null, groupKey = null, focus = null, dir = 'out' } = {}) {
  resetFocus();
  const needFetch = state.scope !== 'domains' || !state.data || state.data.scope !== 'domains';
  hideTip();
  closeNodeMenu();
  cancelAnim();
  if (state.scope === 'file' && state.mapId) state.lastFileMapId = state.mapId;
  state.scope = 'domains';
  state.expandedDomains = domainKey ? new Set([domainKey]) : new Set();
  state.focusGroupKey = domainKey && groupKey ? groupKey : null;
  state.fileCrumbCtx = null;
  state.fileFocusGroup = null;
  state.fromMapId = null;
  state.selectedKey = null;
  state.hoverKey = null;
  state.pos.clear();
  clearSearch();
  els.app.classList.remove('has-sel');
  syncUrl();
  updateScopeControls();
  if (needFetch) {
    await loadGraph({ preserve: false, animate: true, dir, focus });
  } else {
    transitionInto(() => { buildView(); }, { focus, dir });
  }
  const selKey = state.focusGroupKey ? 'group:' + state.focusGroupKey : (domainKey ? 'domain:' + domainKey : null);
  if (selKey && state.byKey.has(selKey)) {
    selectCore(selKey);
    state.pairToken++;
    renderCrumbs();
    renderDetail();
    renderStats();
    draw();
  }
}

// ---------------- 文件双链图谱：选中 / 定位一个双链节点（只表达双链，没有父子展开 / 折叠） ----------------
/** 选中并聚焦双链图里的一个节点（lkey 形如 'm:nodeId' 或 'x:mapId:nodeId'）；节点不在当前图返回 false */
function revealLinkNode(lkey, { dir = 'in', silent = false } = {}) {
  if (state.scope !== 'outline') return false;
  const key = String(lkey || '');
  const id = 'ln:' + key;
  if (!state.byKey.has(id)) return false;
  clearSearch();
  state.selectedKey = id;
  state.pairToken++;
  els.app.classList.toggle('has-sel', true);
  renderCrumbs();
  renderDetail();
  renderStats();
  draw();
  centerOn(id, Math.max(1.15, state.tr.k));
  if (!silent) toast(`已定位双链节点「${truncate(state.byKey.get(id).topic, 16)}」`);
  return true;
}

// ---------------- 文件星系网络：进入文件 / 进入双链图谱 / 关联文件夹钻取 / 返回 ----------------
function enterFileNetwork(mapId, { push = true, ctx = null, dir = 'in', focus = null, fromMapId } = {}) {
  if (!mapId) return;
  closeNodeMenu();
  hideTip();
  if (state.scope === 'file' && state.mapId === mapId && !state.fileFocusGroup) return;
  const fp = focus || (state.hoverSx || state.hoverSy ? { x: state.hoverSx, y: state.hoverSy } : null);
  if (push) {
    if (state.scope === 'file' && state.mapId) state.navBack.push({ scope: 'file', mapId: state.mapId, ctx: state.fileCrumbCtx, fromMapId: state.fromMapId });
    else if (state.scope === 'outline' && state.mapId) state.navBack.push({ scope: 'outline', mapId: state.mapId, fromMapId: state.fromMapId });
    else state.navBack.push({ scope: 'domains', mapId: null, domainKey: [...state.expandedDomains][0] || null, groupKey: state.focusGroupKey });
  }
  if (state.scope === 'file' && state.mapId) state.lastFileMapId = state.mapId;
  // 跳转来源：显式传入 > 进入的正是来源文件（清空，它成为当前文件）> 从上一个文件钻过来（上一个文件标为来源 /「来自」）
  const prevFile = state.scope === 'file' && state.mapId && state.mapId !== mapId ? state.mapId : null;
  let nextFrom;
  if (fromMapId !== undefined) nextFrom = fromMapId;
  else if (mapId === state.fromMapId) nextFrom = null;
  else if (prevFile) nextFrom = prevFile;
  else if (state.mapId === mapId) nextFrom = state.fromMapId;
  else nextFrom = null;
  state.scope = 'file';
  state.mapId = mapId;
  state.lastFileMapId = mapId;
  state.fromMapId = nextFrom && nextFrom !== mapId ? nextFrom : null;
  state.fileCrumbCtx = ctx || null;
  state.fileFocusGroup = null;
  state.selectedKey = null;
  state.hoverKey = null;
  state.pos.clear();
  clearSearch();
  syncUrl();
  updateScopeControls();
  return loadGraph({ preserve: false, animate: true, dir, focus: fp });
}

/** 从文件星系进入文件双链图谱（更小星系 / 下一层）：只显示跳转双链（本文件节点 ↔ 其他文件节点） */
async function enterInsideFile(mapId = state.mapId, { dir = 'in', focus = null, silent = false } = {}) {
  if (!mapId) return;
  closeNodeMenu();
  hideTip();
  if (state.scope === 'outline' && state.mapId === mapId) return;
  state.scope = 'outline';
  state.mapId = mapId;
  state.lastFileMapId = mapId;
  state.fileFocusGroup = null;
  state.selectedKey = null;
  state.hoverKey = null;
  state.pos.clear();
  clearSearch();
  syncUrl();
  updateScopeControls();
  await loadGraph({ preserve: false, animate: true, dir, focus });
  if (!silent) {
    const title = state.data?.map?.title || '';
    const c = state.data?.counts || {};
    toast(c.links
      ? `↓ 进入更小星系：《${truncate(title, 16)}》双链图谱 · ${c.linkedNodes} 个节点 · ${c.links} 条双链`
      : `↓ 进入更小星系：《${truncate(title, 16)}》双链图谱 · 这个文件还没有双链`);
  }
}

/** 进入文件关联网络里的「关联文件夹星系」（关联文件 > 20 被归组时） */
function enterRelatedGroup(groupKey, { focus = null } = {}) {
  resetFocus();
  if (state.scope !== 'file') return;
  const fg = relatedGroupMeta(groupKey);
  if (!fg) return;
  const fp = focus || (state.byKey.has('group:' + groupKey) ? focusPointOf('group:' + groupKey) : null);
  transitionInto(() => {
    state.fileFocusGroup = groupKey;
    state.selectedKey = 'group:' + groupKey;
    state.pairToken++;
    els.app.classList.toggle('has-sel', true);
    state.pos.clear();
    buildView();
  }, { focus: fp, dir: 'in' });
  toast(`↓ 进入更小星系：关联文件夹「${truncate(fg.label, 16)}」· ${fg.files.length} 个文件 · 点文件（双击或右侧按钮）进入单个文件的星系网络`);
}

/** 从关联文件夹星系回到上层文件星系（更大星系） */
function exitRelatedGroup({ focus = null, silent = false } = {}) {
  resetFocus();
  if (state.scope !== 'file' || !state.fileFocusGroup) return;
  const fp = focus || { x: state.cssW / 2, y: 40 };
  transitionInto(() => {
    state.fileFocusGroup = null;
    state.selectedKey = 'map:' + state.mapId;
    state.pairToken++;
    els.app.classList.toggle('has-sel', true);
    state.pos.clear();
    buildView();
  }, { focus: fp, dir: 'out' });
  if (!silent) toast('↑ 回到更大星系：当前文件的关联星系网络');
}

function goBack() {
  resetFocus();
  const entry = state.navBack.pop();
  if (!entry) return;
  closeNodeMenu();
  hideTip();
  cancelAnim();
  if (entry.scope === 'domains') {
    if (state.scope !== 'domains' && state.mapId) state.lastFileMapId = state.mapId;
    state.scope = 'domains';
    state.expandedDomains = new Set(entry.domainKey ? [entry.domainKey] : []);
    state.focusGroupKey = entry.groupKey || null;
    state.fileCrumbCtx = null;
  } else if (entry.scope === 'outline') {
    state.scope = 'outline';
    state.mapId = entry.mapId;
    state.lastFileMapId = entry.mapId;
    state.fileFocusGroup = null;
  } else {
    state.scope = 'file';
    state.mapId = entry.mapId;
    state.lastFileMapId = entry.mapId;
    state.fileCrumbCtx = entry.ctx || null;
    state.fileFocusGroup = null;
    state.fromMapId = entry.fromMapId || null;
  }
  state.selectedKey = null;
  state.hoverKey = null;
  state.pos.clear();
  clearSearch();
  syncUrl();
  updateScopeControls();
  toast('↑ 回到上一个星系（更大范围）');
  loadGraph({ preserve: false, animate: true, dir: 'out' });
}

// 在当前的图里定位一个文件（必要时进入它的文件夹星系 / 领域星系）；定位不到就进入它的关联网络
function revealFile(mapId) {
  if (!mapId) return;
  if (state.scope === 'file') {
    if (state.mapId === mapId && !state.fileFocusGroup) { setSelected('map:' + mapId, { center: true }); return; }
    const container = state.containerOf.get(mapId);
    if (container && state.byKey.has(container)) { setSelected(container, { center: true }); return; }
    enterFileNetwork(mapId, { push: true });
    return;
  }
  if (state.scope === 'domains') {
    const m = state.mapsById.get(mapId);
    if (!m) return;
    const container = state.containerOf.get(mapId);
    if (container && state.byKey.has(container)) { setSelected(container, { center: true }); return; }
    openDomainsAt({ domainKey: m.domain, groupKey: m.direct ? null : m.group, focus: { x: state.cssW / 2, y: 40 }, dir: 'in' }).then(() => {
      const key = state.containerOf.get(mapId);
      if (key && state.byKey.has(key)) setSelected(key, { center: true });
    });
    return;
  }
  enterFileNetwork(mapId, { push: true, dir: 'out' });
}

// ---------------- 搜索：全库（文件 + 节点） ----------------
let searchTimer = null;
let searchSeq = 0;

function clearSearch() {
  clearTimeout(searchTimer);
  searchSeq++;
  if (els.search) els.search.value = '';
  state.search = '';
  state.searchLoading = false;
  state.searchHits = null;
  state.searchFiles = null;
  state.searchNodeHits = null;
  state.searchError = '';
  state.matches = null;
  state.matchContainers = new Set();
}

/** 全库文件匹配：标题 / 文件夹 / 领域标签，前缀优先 + 链接量降序 */
function searchGlobalMaps(terms) {
  const maps = state.globalMaps || (state.data?.scope === 'domains' ? state.data.maps : []) || [];
  const hits = [];
  for (const m of maps) {
    if (!m) continue;
    const hay = `${m.title || ''}\n${m.folder || ''}\n${m.domainLabel || ''}\n${m.domain || ''}`.toLowerCase();
    if (!terms.every((t) => hay.includes(t))) continue;
    hits.push(m);
  }
  hits.sort((a, b) => {
    const at = String(a.title || '').toLowerCase();
    const bt = String(b.title || '').toLowerCase();
    const sa = at.startsWith(terms[0]) ? 0 : 1;
    const sb = bt.startsWith(terms[0]) ? 0 : 1;
    return (sa - sb) || (globalLinkWeightOf(b.id) - globalLinkWeightOf(a.id)) || String(a.title || '').localeCompare(String(b.title || ''), 'zh');
  });
  return hits;
}

/** 让当前画布高亮搜索命中的天体：文件命中（含节点所属文件）/ 双链节点命中 */
function applySearchMatches() {
  const files = state.searchFiles || [];
  const nodeHits = state.searchNodeHits || [];
  if (!state.search) { state.matches = null; state.matchContainers = new Set(); return; }
  const fileIds = new Set(files.map((m) => m.id));
  const nodeIds = new Set(nodeHits.map((h) => h.nodeId));
  const hitMapIds = new Set(nodeHits.map((h) => h.mapId));
  const matches = new Set();
  const containers = new Set();
  if (state.scope === 'outline') {
    for (const n of state.linkNodes) if (nodeIds.has(n.nodeId) || hitMapIds.has(n.mapId)) matches.add('ln:' + n.key);
  } else {
    for (const n of state.nodes) if (n.kind === 'map' && fileIds.has(n.mapId)) matches.add(n.id);
    for (const m of state.data?.maps || []) {
      if (!fileIds.has(m.id) && !hitMapIds.has(m.id)) continue;
      const c = state.containerOf.get(m.id);
      if (c && state.byKey.has(c) && !matches.has(c)) containers.add(c);
    }
  }
  state.matches = matches;
  state.matchContainers = containers;
}

async function runSearch() {
  const q = String(els.search?.value || '').trim().toLowerCase();
  const seq = ++searchSeq;
  state.search = q;
  state.searchError = '';
  if (!q) {
    state.searchLoading = false;
    state.searchHits = null;
    state.searchFiles = null;
    state.searchNodeHits = null;
    state.matches = null;
    state.matchContainers = new Set();
    renderDetail(); renderStats(); draw();
    return;
  }
  state.searchLoading = true;
  state.searchHits = null;
  state.searchNodeHits = null;
  state.searchFiles = [];
  const terms = q.split(/\s+/).filter(Boolean);
  await refreshGlobalIndex();
  if (seq !== searchSeq) return;
  state.searchFiles = searchGlobalMaps(terms);
  applySearchMatches();
  renderDetail(); renderStats(); draw();
  let nodes = [];
  try {
    const res = await fetch('/api/search?q=' + encodeURIComponent(q));
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    nodes = Array.isArray(data.results) ? data.results : [];
  } catch (err) {
    if (seq !== searchSeq) return;
    state.searchError = err?.message || String(err);
  }
  if (seq !== searchSeq) return;
  state.searchNodeHits = nodes;
  state.searchHits = [...state.searchFiles.map((m) => ({ mapId: m.id, file: true, title: m.title || '' })), ...nodes];
  state.searchLoading = false;
  applySearchMatches();
  renderDetail(); renderStats(); draw();
}

/** 点文件结果：进入它的星系网络（以它为中心看它和其它文件的链接） */
function pickSearchFile(m) {
  if (!m?.id) return;
  clearSearch();
  enterFileNetwork(m.id, { push: true });
}

/** 点节点结果：打开所在文件 → 双链图谱 → 定位节点；节点没有任何双链就在主视图打开定位 */
async function pickSearchNode(hit) {
  if (!hit?.mapId || !hit?.nodeId) return;
  const { mapId, nodeId } = hit;
  clearSearch();
  if (state.scope === 'outline' && state.mapId === mapId) {
    if (revealLinkNode('m:' + nodeId, { silent: true })) { centerOn('ln:m:' + nodeId, Math.max(1.15, state.tr.k)); return; }
    toast('这个节点没有跳转双链 · 已在主视图打开定位');
    showNodeInMainView({ mapId, nodeId, topic: hit.topic });
    return;
  }
  if (!(state.scope === 'file' && state.mapId === mapId && !state.fileFocusGroup)) {
    await enterFileNetwork(mapId, { push: true });
  }
  await enterInsideFile(mapId, { silent: true });
  if (revealLinkNode('m:' + nodeId, { silent: true })) {
    centerOn('ln:m:' + nodeId, Math.max(1.15, state.tr.k));
    return;
  }
  toast('这个节点没有跳转双链 · 已在主视图打开定位');
  showNodeInMainView({ mapId, nodeId, topic: hit.topic });
}

function searchFieldLabel(field) {
  return field === 'topic' ? '标题' : field === 'tag' ? '标签' : field === 'note' ? '备注' : '';
}

// ---------------- 详情面板 ----------------
/** 给元素挂悬停提示（data-tip：全局 hover-tip.js 负责显示，替代常驻说明段落） */
function withTip(el, text) {
  if (el && text) el.dataset.tip = text;
  return el;
}
/** 详情栏小标题：点击 / 交互说明放进 data-tip，不再常驻占版面 */
function gdSection(label, tipText = '') {
  return withTip(make('div', 'gd-section', label), tipText);
}

function detailHead(label, color, onClose = null) {
  const head = make('div', 'gd-head');
  const dot = make('i');
  dot.style.background = color || '#7f9587';
  head.appendChild(dot);
  head.appendChild(make('span', '', label));
  const close = make('button', 'gd-close', '×');
  close.type = 'button';
  close.title = '关闭 (Esc)';
  close.addEventListener('click', () => {
    if (onClose) onClose();
    else setSelected(null);
  });
  head.appendChild(close);
  return head;
}

/** 信息预览卡的头部（不需要关闭按钮：未选中时展示当前星系信息，而不是空白说明） */
function homeHead(label, color) {
  const head = make('div', 'gd-head');
  const dot = make('i');
  dot.style.background = color || '#3f8f63';
  head.appendChild(dot);
  head.appendChild(make('span', '', label));
  return head;
}

/**
 * 未选中任何对象时的右侧「信息预览」：
 * - 全部星系总览：统计 + 领域列表（悬停高亮画布，单击在右侧预览详情，双击进入）
 * - 文件星系：当前文件信息 + 常用操作
 * - 文件双链图谱：统计 + 双链列表；没有任何双链时显示空态（不回退成父子树）
 */
function renderPlaceholder() {
  const scope = state.scope;
  const data = state.data;
  if (!data) return;
  if (scope === 'domains') {
    els.detail.appendChild(homeHead('全部星系 · 信息预览', '#3f8f63'));
    const c = data.counts || {};
    const doms = [...(data.domains || [])].sort((a, b) => (b.fileCount || 0) - (a.fileCount || 0));
    els.detail.appendChild(make('div', 'gd-topic', `全部 ${data.maps?.length || 0} 个文件 · ${doms.length} 个领域`));
    const meta = make('div', 'gd-meta');
    meta.appendChild(make('span', '', `${fmt((data.maps || []).reduce((s, m) => s + (m.nodeCount || 0), 0))} 个节点`));
    meta.appendChild(make('span', '', `${c.mapLinks ?? 0} 组文件间双链`));
    meta.appendChild(make('span', '', `画布 ${state.edges.length} 组跨领域连线`));
    els.detail.appendChild(meta);
    els.detail.appendChild(gdSection(`领域（${doms.length} 个）`, '领域只是文件分组（归属）；发光弧线才是双链：跨领域文件之间的跳转链接。悬停下方领域可在画布上高亮它；单击在右侧预览该领域详情（再点「进入这个星系」）；双击领域行或点击画布星系进入。'));
    const list = make('div', 'gd-rel');
    for (const d of doms) {
      const row = make('button', 'gd-rel-row');
      row.type = 'button';
      row.appendChild(make('span', 'dir', '✦'));
      row.appendChild(make('span', 'txt', d.label || d.key));
      row.appendChild(make('span', 'mp', `${d.fileCount || 0} 文件`));
      row.title = `${d.title || d.key} · ${d.fileCount || 0} 个文件 · ${fmt(d.nodeCount || 0)} 个节点 · 单击预览 · 双击进入`;
      row.addEventListener('mouseenter', () => { if (state.byKey.has('domain:' + d.key)) { state.hoverKey = 'domain:' + d.key; draw(); } });
      row.addEventListener('mouseleave', () => { if (state.hoverKey === 'domain:' + d.key) { state.hoverKey = null; draw(); } });
      row.addEventListener('click', () => setSelected('domain:' + d.key));
      row.addEventListener('dblclick', () => enterDomain(d.key));
      list.appendChild(row);
    }
    els.detail.appendChild(list);
    return;
  }
  if (scope === 'file') {
    const m = state.mapsById.get(state.mapId) || data.map;
    if (!m) return;
    const rel = state.relIndex.get(m.id) || new Map();
    let total = 0;
    for (const r of rel.values()) total += r.strength;
    els.detail.appendChild(homeHead('当前文件 · 信息预览', '#3f8f63'));
    els.detail.appendChild(make('div', 'gd-topic', m.title || '（未命名文件）'));
    els.detail.appendChild(make('div', 'gd-path', m.folder || '未分类'));
    const meta = make('div', 'gd-meta');
    meta.appendChild(make('span', '', `${fmt(m.nodeCount || 0)} 个节点`));
    meta.appendChild(make('span', '', `${rel.size} 个关联文件`));
    meta.appendChild(make('span', '', `${total} 条跨文件双链`));
    meta.dataset.tip = '发光弧线和数字 = 跨文件双链条数；单击关联文件在右侧看对应神经元，双击进入它的星系网络。点画布中心或上方按钮继续进入文件双链图谱。';
    els.detail.appendChild(meta);
    const actions = make('div', 'gd-actions');
    const inside = make('button', 'btn primary', '↓ 进入文件双链图谱（更小星系）');
    inside.type = 'button';
    inside.title = '只显示跳转双链：本文件节点 ↔ 被链接到的其他文件节点';
    inside.addEventListener('click', () => enterInsideFile(m.id));
    actions.appendChild(inside);
    const open = make('button', 'btn', '↗ 在主视图打开这个文件（整理视图）');
    open.type = 'button';
    open.addEventListener('click', () => openMapInMain({ mapId: m.id, topic: m.title || '', kind: 'map' }));
    actions.appendChild(open);
    const ref = make('button', 'btn', '🪟 在新窗口打开参考窗');
    ref.type = 'button';
    ref.addEventListener('click', () => openRefForMap(m.id));
    actions.appendChild(ref);
    els.detail.appendChild(actions);
    return;
  }
  // 文件双链图谱 · 信息预览 / 空态
  const map = data.map || {};
  const c = data.counts || {};
  els.detail.appendChild(homeHead('文件双链图谱 · 信息预览', '#3f8f63'));
  els.detail.appendChild(make('div', 'gd-topic', map.title || '（未命名文件）'));
  els.detail.appendChild(withTip(make('div', 'gd-path', map.folder || '未分类'), '文件双链图谱：只显示跳转双链（节点链接 / 行内 mindlink:// 链接），不显示知识图谱父子层级。'));
  const meta = make('div', 'gd-meta');
  meta.appendChild(make('span', '', `${c.linkedNodes ?? 0} 个双链节点（本文件 ${c.localNodes ?? 0} · 外部 ${c.externalNodes ?? 0}）`));
  meta.appendChild(make('span', '', `${c.links ?? 0} 条双链（跨文件 ${c.crossLinks ?? 0} · 文件内 ${c.internalLinks ?? 0}）`));
  if (c.bidirectionalLinks) meta.appendChild(make('span', '', `${c.bidirectionalLinks} 条双向`));
  if (c.inlineLinks) meta.appendChild(make('span', '', `${c.inlineLinks} 条行内链接`));
  if (c.truncated) meta.appendChild(make('span', '', `全量 ${c.totalNodes} 节点 / ${c.totalLinks} 条，显示双链最密集部分`));
  els.detail.appendChild(meta);
  const actions = make('div', 'gd-actions');
  const open = make('button', 'btn', '↗ 在主视图打开这个文件（整理视图）');
  open.type = 'button';
  open.addEventListener('click', () => openMapInMain({ mapId: map.id || state.mapId, topic: map.title || '', kind: 'map' }));
  actions.appendChild(open);
  const ref = make('button', 'btn', '🪟 在新窗口打开参考窗');
  ref.type = 'button';
  ref.addEventListener('click', () => openRefForMap(map.id || state.mapId));
  actions.appendChild(ref);
  const up = make('button', 'btn', '↑ 回到文件星系网络（更大星系）');
  up.type = 'button';
  up.addEventListener('click', () => enterFileNetwork(map.id || state.mapId, { push: false, ctx: state.fileCrumbCtx, dir: 'out', focus: { x: state.cssW / 2, y: 40 } }));
  actions.appendChild(up);
  els.detail.appendChild(actions);
  if (!(c.links > 0)) {
    els.detail.appendChild(withTip(
      make('div', 'gd-rel-empty', `共 ${fmt(c.neurons || 0)} 个神经元 · 还没有建立任何「跳转双链」`),
      '这个文件还没有节点链接、行内 mindlink:// 链接，也没有其他文件链接到它。去主视图给节点加上链接后，这里就会出现双链关系图。'
    ));
    if (c.marked) {
      const markNote = c.terminalNodes
        ? `有 ${c.terminalNodes} 个标记节点作为最终节点显示（默认不展开子树，防止星图过大）`
        : `${c.marked} 个标记节点已被展开（可取消顶栏「展开标记节点」恢复折叠）`;
      els.detail.appendChild(withTip(make('div', 'gd-rel-empty', markNote), '打了标记的节点在星空图谱里作为最终节点：默认不展开它的子树、也不沿它继续向外展开双链；可在星空图谱顶栏勾选「展开标记节点」临时展开。'));
    }
    return;
  }
  const allLinks = data.links || [];
  const linksTip = '圆点 = 本文件节点（按所属分支着色）；菱形 ↗ = 被链接到的其他文件节点；弧线只表示双链：单向带箭头、双向两端箭头、行内链接为虚线。单击节点在右侧看它的出链 / 入链，双击在主视图定位这个神经元。'
    + (allLinks.length > 60 ? ` 列表只列出前 60 条，还有 ${allLinks.length - 60} 条：可用上方搜索框搜节点，或点任意节点看完整出链 / 入链。` : '');
  els.detail.appendChild(gdSection(`双链（${Math.min(60, allLinks.length)} / ${allLinks.length} 条）`, linksTip));
  const list = make('div', 'gd-rel');
  const label = (n) => (n.external ? `↗${n.mapTitle || '外部'} · ` : '') + (n.mark ? '🏷 ' + n.mark : n.topic);
  const appendLabel = (span, n) => {
    if (n.external) { span.appendChild(gwi('external')); span.appendChild(document.createTextNode(`${n.mapTitle || '外部'} · `)); }
    if (n.mark) { span.appendChild(gwi('tag')); span.appendChild(document.createTextNode(n.mark)); }
    else span.appendChild(document.createTextNode(String(n.topic ?? '')));
  };
  for (const l of allLinks.slice(0, 60)) {
    const s = state.linkByKey.get(l.source);
    const t = state.linkByKey.get(l.target);
    if (!s || !t) continue;
    const row = make('button', 'gd-rel-row');
    row.type = 'button';
    row.appendChild(make('span', 'dir', l.bidirectional ? '⇄' : (l.inline ? '⇢' : '→')));
    const txt = make('span', 'txt');
    appendLabel(txt, s);
    txt.appendChild(document.createTextNode(l.bidirectional ? ' ↔ ' : ' → '));
    appendLabel(txt, t);
    row.appendChild(txt);
    row.appendChild(make('span', 'mp', `${l.count || 1} 条${l.inline ? ' · 行内' : ''}`));
    row.title = `${s.topic} ${l.bidirectional ? '⇄' : '→'} ${t.topic}${l.inline ? ' · 行内链接' : ''} · 单击选中起点节点`;
    row.addEventListener('click', () => setSelected('ln:' + l.source, { center: true }));
    list.appendChild(row);
  }
  els.detail.appendChild(list);
}

function renderSearchPanel() {
  const q = state.search;
  const files = state.searchFiles || [];
  const nodes = state.searchNodeHits || [];
  const loading = state.searchLoading || state.searchNodeHits === null;
  const head = make('div', 'gd-head');
  const dot = make('i');
  dot.style.background = '#d98a1f';
  head.appendChild(dot);
  head.appendChild(make('span', '', `搜索「${q}」`));
  const close = make('button', 'gd-close', '×');
  close.type = 'button';
  close.title = '清空搜索 (Esc)';
  close.addEventListener('click', () => { clearSearch(); renderDetail(); renderStats(); draw(); });
  head.appendChild(close);
  els.detail.appendChild(head);
  els.detail.appendChild(withTip(
    make('div', 'gd-topic', loading ? '搜索中…' : `${files.length} 个文件 · ${nodes.length} 个节点`),
    '搜索整个知识库：文件按标题 / 文件夹 / 领域匹配；节点按标题 / 备注 / 标签匹配（最多显示前 30 个节点）。'
  ));

  // ---- 文件结果 ----
  els.detail.appendChild(gdSection(`文件（全库 ${files.length} 个${files.length > SEARCH_FILE_LIMIT ? `，列出前 ${SEARCH_FILE_LIMIT} 个` : ''}）`, '单击进入这个文件的星系网络（看它和其它文件的链接）。'));
  if (!files.length) {
    els.detail.appendChild(make('div', 'gd-rel-empty', state.searchLoading ? '正在匹配文件…' : '没有文件名、文件夹或领域包含这些关键词。'));
  } else {
    const list = make('div', 'gd-rel');
    for (const m of files.slice(0, SEARCH_FILE_LIMIT)) {
      const row = make('button', 'gd-rel-row gd-hit');
      row.type = 'button';
      row.appendChild(make('span', 'gd-hit-title', m.title || '（未命名文件）'));
      row.appendChild(make('span', 'gd-hit-path', `${m.folder || m.domainLabel || '未分类'} · ${fmt(m.nodeCount || 0)} 节点 · ${globalLinkWeightOf(m.id)} 条链接`));
      row.title = '单击进入它的星系网络';
      row.addEventListener('click', () => pickSearchFile(m));
      list.appendChild(row);
    }
    els.detail.appendChild(list);
  }

  // ---- 节点结果 ----
  els.detail.appendChild(gdSection(`节点（${loading ? '搜索中…' : `${nodes.length} 个命中${nodes.length >= SEARCH_LIMIT ? '（最多显示前 30 个）' : ''}`}）`, '单击打开它所在的文件并定位这个节点（没有跳转双链的节点会在主视图打开定位）。'));
  if (loading) {
    els.detail.appendChild(make('div', 'gd-rel-empty', '正在搜索节点标题 / 备注 / 标签…'));
  } else if (state.searchError) {
    els.detail.appendChild(make('div', 'gd-rel-empty', '节点搜索失败：' + state.searchError));
  } else if (!nodes.length) {
    els.detail.appendChild(make('div', 'gd-rel-empty', '没有节点标题、备注或标签包含这些关键词。'));
  } else {
    const list = make('div', 'gd-rel');
    for (const h of nodes.slice(0, SEARCH_LIMIT)) {
      const row = make('button', 'gd-rel-row gd-hit');
      row.type = 'button';
      row.appendChild(make('span', 'gd-hit-title', h.topic || '（空主题）'));
      const fl = searchFieldLabel(h.field);
      row.appendChild(make('span', 'gd-hit-path', `${h.mapTitle || '未命名文件'}${fl ? ' · ' + fl : ''}${h.snippet ? ' · ' + h.snippet : ''}`));
      row.title = '单击打开所在文件并在双链图谱定位这个节点';
      row.addEventListener('click', () => { pickSearchNode(h); });
      list.appendChild(row);
    }
    els.detail.appendChild(list);
  }
}

function renderOrphanPanel() {
  const orph = orphanFiles();
  els.detail.appendChild(homeHead('孤岛文件 · 没有跨文件链接', '#8a9a8f'));
  els.detail.appendChild(make('div', 'gd-topic', `${orph.length} 个文件没有跨文件知识链接`));
  els.detail.appendChild(make('div', 'gd-path', '孤岛 = 没有任何节点链接 / 行内 mindlink:// 连到别的文件，也没有被别的文件链接。点一行进入它的星系网络；去主视图给它加上链接后，孤岛自然消失。'));
  const close = make('button', 'btn', '× 关闭孤岛列表');
  close.type = 'button';
  close.addEventListener('click', () => { state.orphanPanel = false; renderDetail(); renderStats(); });
  els.detail.appendChild(close);
  if (!orph.length) { els.detail.appendChild(make('div', 'gd-rel-empty', '没有孤岛文件：每个文件都至少有一条跨文件链接。')); return; }
  const list = make('div', 'gd-rel');
  for (const m of orph.slice(0, 120)) {
    const row = make('button', 'gd-rel-row');
    row.type = 'button';
    row.appendChild(make('span', 'dir', '✦'));
    row.appendChild(make('span', 'txt', m.title || '（未命名文件）'));
    row.appendChild(make('span', 'mp', `${fmt(m.nodeCount || 0)} 节点`));
    row.title = `${m.folder || m.domainLabel || '未分类'} · 单击进入它的星系网络`;
    row.addEventListener('click', () => { state.orphanPanel = false; enterFileNetwork(m.id, { push: true }); });
    list.appendChild(row);
  }
  els.detail.appendChild(list);
  if (orph.length > 120) els.detail.appendChild(make('div', 'gd-rel-empty', `只列出前 120 个（共 ${orph.length} 个）。`));
}

function renderDomainDetail(node) {
  const d = state.domainsByKey.get(node.key) || {
    key: node.key, label: node.topic, title: node.full, fileCount: node.fileCount, nodeCount: node.nodeCount, index: node.domainIndex,
  };
  const expanded = state.expandedDomains.has(node.key);
  els.detail.appendChild(detailHead(expanded ? '领域星系 · 当前' : '领域星系', node.color));
  els.detail.appendChild(make('div', 'gd-topic', d.label));
  els.detail.appendChild(make('div', 'gd-path', '文件夹：' + (d.title || d.label)));
  const meta = make('div', 'gd-meta');
  meta.appendChild(make('span', '', `${d.fileCount} 个文件`));
  meta.appendChild(make('span', '', `${fmt(d.nodeCount)} 个节点`));
  let incW = 0;
  let incN = 0;
  for (const l of state.data?.links || []) {
    const da = state.mapsById.get(l.source)?.domain;
    const db = state.mapsById.get(l.target)?.domain;
    if ((da === d.key) === (db === d.key)) continue;
    incN++;
    incW += Math.max(l.ab || 0, l.ba || 0);
  }
  if (incN) meta.appendChild(make('span', '', `${incN} 组跨领域链接 · ${incW} 条`));
  els.detail.appendChild(meta);

  const direct = (d.fileCount || 0) <= DOMAIN_DIRECT_MAX;
  const domainCtx = { domainKey: d.key, domainLabel: d.label, groupKey: null, groupLabel: null };
  const expandTip = direct
    ? `这个领域只有 ${d.fileCount} 个文件：进入后直接显示全部文件恒星。`
    : `进入后按一级文件夹归成 ${state.domainGroups.get(d.key)?.length || 0} 个小星系。`;
  const insideTip = direct
    ? '已进入这个领域星系：周围直接是文件恒星。点文件进入它的星系网络；点上方层级返回。'
    : '已进入这个领域星系：周围是文件夹小星系。点文件夹星系继续进入，或点上方层级返回。';

  const actions = make('div', 'gd-actions');
  if (expanded) {
    const back = make('button', 'btn', '↩ 回到全部星系');
    back.type = 'button';
    back.dataset.tip = '镜头拉远，回到全部星系总览';
    back.addEventListener('click', () => exitDomainsToAll());
    actions.appendChild(back);
  } else {
    const btn = make('button', 'btn primary', `✦ 进入这个星系（${d.fileCount} 个文件）`);
    btn.type = 'button';
    btn.dataset.tip = expandTip;
    btn.addEventListener('click', () => enterDomain(node.key));
    actions.appendChild(btn);
  }
  els.detail.appendChild(actions);

  if (direct) {
    const files = (state.data?.maps || []).filter((m) => m.domain === d.key).sort((a, b) => String(a.title || '').localeCompare(String(b.title || ''), 'zh'));
    els.detail.appendChild(gdSection(`文件（${files.length}）`, expanded ? insideTip : '单击文件进入它的星系网络'));
    const list = make('div', 'gd-rel');
    for (const m of files) {
      const row = make('button', 'gd-rel-row');
      row.type = 'button';
      row.appendChild(make('span', 'txt', m.title || '（未命名文件）'));
      row.appendChild(make('span', 'mp', `${fmt(m.nodeCount || 0)} 节点`));
      row.title = m.folder || '未分类';
      row.addEventListener('click', () => enterFileNetwork(m.id, { push: true, ctx: domainCtx }));
      list.appendChild(row);
    }
    els.detail.appendChild(list);
  } else {
    const groups = state.domainGroups.get(d.key) || [];
    if (groups.length === 1) {
      // 只有一个文件夹：直接列出里面的文件，省一次点击
      const files = groups[0].files;
      const MAX_ROWS = 60;
      const shownLabel = files.length > MAX_ROWS ? `前 ${MAX_ROWS} / 共 ${files.length}` : `${files.length}`;
      els.detail.appendChild(gdSection(`文件夹：${groups[0].label}（${shownLabel} 个文件）`, expanded ? insideTip : '单击文件进入它的星系网络'));
      const list = make('div', 'gd-rel');
      const ctx = { domainKey: d.key, domainLabel: d.label, groupKey: groups[0].key, groupLabel: groups[0].label };
      for (const m of files.slice(0, MAX_ROWS)) {
        const row = make('button', 'gd-rel-row');
        row.type = 'button';
        row.appendChild(make('span', 'txt', m.title || '（未命名文件）'));
        row.appendChild(make('span', 'mp', `${fmt(m.nodeCount || 0)} 节点`));
        row.title = m.folder || '未分类';
        row.addEventListener('click', () => enterFileNetwork(m.id, { push: true, ctx }));
        list.appendChild(row);
      }
      els.detail.appendChild(list);
      return;
    }
    els.detail.appendChild(gdSection(`文件夹星系（${groups.length} 个）`, (expanded ? insideTip + ' ' : '') + '点文件夹行：进入该领域星系并拉近到文件夹；也可以先进入领域再点画布上的文件夹星系。'));
    const list = make('div', 'gd-rel');
    for (const g of groups) {
      const row = make('button', 'gd-rel-row');
      row.type = 'button';
      row.appendChild(make('span', 'txt', g.label));
      row.appendChild(make('span', 'mp', `${g.fileCount} 个文件`));
      row.title = `${g.full} · ${g.fileCount} 个文件`;
      row.addEventListener('click', () => {
        if (!state.expandedDomains.has(d.key)) enterDomain(d.key);
        else enterGroup(g.key, { domainKey: d.key });
      });
      list.appendChild(row);
    }
    els.detail.appendChild(list);
  }
}

function renderGroupDetail(node) {
  const inFileScope = state.scope === 'file';
  if (inFileScope) {
    const isCore = state.fileFocusGroup === node.key;
    const files = (state.data?.maps || []).filter((m) => m.group === node.key)
      .sort((a, b) => (relStrength(state.mapId, b.id) - relStrength(state.mapId, a.id)) || String(a.title || '').localeCompare(String(b.title || ''), 'zh'));
    let weightSum = 0;
    for (const m of files) weightSum += relStrength(state.mapId, m.id);
    els.detail.appendChild(detailHead(isCore ? '关联文件夹星系 · 当前' : '关联文件夹星系 · 文件网络分组', node.color));
    els.detail.appendChild(make('div', 'gd-topic', node.topic));
    els.detail.appendChild(make('div', 'gd-path', '文件夹：' + (node.full || node.topic)));
    const meta = make('div', 'gd-meta');
    meta.appendChild(make('span', '', `${files.length} 个文件`));
    meta.appendChild(make('span', '', `${fmt(node.nodeCount)} 个节点`));
    meta.appendChild(make('span', '', `与当前文件共 ${weightSum} 条链接`));
    els.detail.appendChild(meta);
    const actions = make('div', 'gd-actions');
    if (isCore) {
      const up = make('button', 'btn primary', '↑ 回到文件星系网络（更大星系）');
      up.type = 'button';
      up.title = '镜头拉远，回到当前文件与其它文件的关联网络';
      up.addEventListener('click', () => exitRelatedGroup());
      actions.appendChild(up);
    } else {
      const enter = make('button', 'btn primary', `↓ 进入这个关联文件夹星系（${files.length} 个文件）`);
      enter.type = 'button';
      enter.title = '镜头拉近，文件夹星系成为中心，组内文件恒星围在周围';
      enter.addEventListener('click', () => enterRelatedGroup(node.key));
      actions.appendChild(enter);
      const sel = make('button', 'btn', '📂 打开详情（不改视图）');
      sel.type = 'button';
      sel.addEventListener('click', () => setSelected(node.id));
      actions.appendChild(sel);
    }
    els.detail.appendChild(actions);
    const MAX_ROWS = 80;
    const shown = files.length > MAX_ROWS ? `前 ${MAX_ROWS} / 共 ${files.length}` : `${files.length}`;
    els.detail.appendChild(gdSection(`组内文件（${shown} 个）`, isCore
      ? '这是关联文件夹星系内部：周围是组内文件恒星（与当前文件有知识链接）。单击文件恒星看它和当前文件的「关联神经元」；双击文件恒星（或右侧按钮）进入那个文件的星系网络——一直钻到单个文件为止。点上方层级里的「文件」或按 Esc ↑ 回到上层。'
      : '关联文件较多时按文件夹归组，避免几十上百个点挤在画布上。点文件夹星系拉近进入看组内文件；也可以直接从下面列表进入某个文件的星系网络。单击一行进入它的星系网络。'));
    const list = make('div', 'gd-rel');
    for (const m of files.slice(0, MAX_ROWS)) {
      const row = make('button', 'gd-rel-row');
      row.type = 'button';
      row.appendChild(make('span', 'dir', '↓'));
      row.appendChild(make('span', 'txt', m.title || '（未命名文件）'));
      const w = relStrength(state.mapId, m.id);
      row.appendChild(make('span', 'mp', `${w} 条链接`));
      row.title = `${m.folder || '未分类'} · 与当前文件 ${w} 条链接 · 点击进入它的星系网络`;
      row.addEventListener('click', () => enterFileNetwork(m.id, { push: true }));
      list.appendChild(row);
    }
    els.detail.appendChild(list);
    return;
  }
  // 领域内的文件夹星系（当前已进入）
  const g = (state.domainGroups.get(node.domainKey) || []).find((x) => x.key === node.key);
  const files = g ? g.files : [];
  const d = state.domainsByKey.get(node.domainKey) || state.data?.domains?.find((x) => x.key === node.domainKey);
  els.detail.appendChild(detailHead('文件夹星系 · 当前', node.color));
  els.detail.appendChild(make('div', 'gd-topic', node.topic));
  els.detail.appendChild(make('div', 'gd-path', '文件夹：' + (node.full || node.topic)));
  const meta = make('div', 'gd-meta');
  meta.appendChild(make('span', '', `${node.fileCount} 个文件`));
  meta.appendChild(make('span', '', `${fmt(node.nodeCount)} 个节点`));
  if (d?.label) meta.appendChild(make('span', '', `属于领域：${d.label}`));
  els.detail.appendChild(meta);
  const actions = make('div', 'gd-actions');
  const back = make('button', 'btn primary', `↑ 回到领域星系「${d?.label || node.domainKey}」（更大星系）`);
  back.type = 'button';
  back.addEventListener('click', () => enterDomain(node.domainKey));
  actions.appendChild(back);
  els.detail.appendChild(actions);
  const MAX_ROWS = 80;
  const shown = files.length > MAX_ROWS ? `前 ${MAX_ROWS} / 共 ${files.length}` : `${files.length}`;
  els.detail.appendChild(gdSection(`组内文件（${shown} 个）`, '这是文件夹星系内部：周围是组内文件恒星。点文件进入它的跨文件星系网络；点上方层级 ↑ 可回到领域星系或全部星系。文件较多时默认不逐个显示文件名：滚轮放大或把鼠标悬停在恒星上即可看到。'));
  const list = make('div', 'gd-rel');
  const sorted = [...files].sort((a, b) => ((b.nodeCount || 0) - (a.nodeCount || 0)) || String(a.title || '').localeCompare(String(b.title || ''), 'zh'));
  for (const m of sorted.slice(0, MAX_ROWS)) {
    const row = make('button', 'gd-rel-row');
    row.type = 'button';
    row.appendChild(make('span', 'dir', '✦'));
    row.appendChild(make('span', 'txt', m.title || '（未命名文件）'));
    row.appendChild(make('span', 'mp', `${fmt(m.nodeCount || 0)} 节点`));
    row.title = m.folder || '未分类';
    row.addEventListener('click', () => enterFileNetwork(m.id, { push: true, ctx: { domainKey: node.domainKey, domainLabel: d?.label || node.domainKey, groupKey: node.key, groupLabel: node.topic } }));
    list.appendChild(row);
  }
  els.detail.appendChild(list);
}

function loadPairs(section, box, aId, bId) {
  const token = ++state.pairToken;
  (async () => {
    try {
      const key = aId + '|' + bId;
      let data = state.pairCache.get(key);
      if (!data) {
        const res = await fetch(`/api/graph/pairs?a=${encodeURIComponent(aId)}&b=${encodeURIComponent(bId)}&limit=8`);
        if (!res.ok) throw new Error('HTTP ' + res.status);
        data = await res.json();
        state.pairCache.set(key, data);
      }
      if (token !== state.pairToken || state.selectedKey !== 'map:' + bId || state.scope !== 'file') return;
      section.textContent = `关联神经元（共 ${data.total} 对）`;
      box.innerHTML = '';
      if (!data.pairs?.length) {
        box.appendChild(make('div', 'gd-pair-msg', '没有可列出的节点对应。'));
        return;
      }
      for (const p of data.pairs) {
        const row = make('div', 'gd-pair');
        const aBtn = make('button', 'gd-pair-btn', p.a.topic);
        aBtn.type = 'button';
        aBtn.title = `在主视图定位本文件的神经元：${p.a.topic}${p.a.section ? '（' + p.a.section + '）' : ''}`;
        aBtn.addEventListener('click', () => showNodeInMainView({ mapId: aId, nodeId: p.a.nodeId, topic: p.a.topic }));
        const arrow = make('span', 'gd-pair-arrow', '→');
        const bBtn = make('button', 'gd-pair-btn', p.b.topic);
        bBtn.type = 'button';
        bBtn.title = `在主视图定位对方文件的神经元：${p.b.topic}${p.b.section ? '（' + p.b.section + '）' : ''}`;
        bBtn.addEventListener('click', () => showNodeInMainView({ mapId: bId, nodeId: p.b.nodeId, topic: p.b.topic }));
        row.appendChild(aBtn);
        row.appendChild(arrow);
        row.appendChild(bBtn);
        if (p.count > 1) row.appendChild(make('span', 'gd-pair-count', '×' + p.count));
        box.appendChild(row);
      }
      if (data.total > data.pairs.length) {
        box.appendChild(make('div', 'gd-pairs-more', `只列出前 ${data.pairs.length} 对（共 ${data.total} 对）。`));
      }
    } catch (err) {
      if (token !== state.pairToken) return;
      section.textContent = '关联神经元';
      box.innerHTML = '';
      box.appendChild(make('div', 'gd-pair-msg', '读取失败：' + (err.message || err)));
    }
  })();
}

/** 右栏两列清单：当前文件 → 对方（out）/ 对方 → 当前文件（in），按方向统计的跨文件链接 */
function appendFileDirectionLists() {
  const related = state.data?.maps || [];
  const cols = [
    { field: 'out', title: '它引用了谁（当前文件 → 对方）', dir: '→', tip: '当前文件里的节点链接到别的文件的条数（按方向统计；双向链接两边都算）。单击进入对方文件的星系网络。', empty: '当前文件还没有引用其它文件（它 → 对方 的跨文件链接）。' },
    { field: 'in', title: '谁引用了它（对方 → 当前文件）', dir: '←', tip: '别的文件的节点链接到当前文件的条数（按方向统计）。单击进入对方文件的星系网络。', empty: '还没有其他文件引用它（对方 → 它 的跨文件链接）。' },
  ];
  for (const col of cols) {
    const rows = related.filter((x) => (x[col.field] || 0) > 0)
      .sort((a, b) => ((b[col.field] || 0) - (a[col.field] || 0)) || String(a.title || '').localeCompare(String(b.title || ''), 'zh'));
    els.detail.appendChild(gdSection(`${col.title}（${rows.length} 个文件）`, col.tip));
    if (!rows.length) { els.detail.appendChild(make('div', 'gd-rel-empty', col.empty)); continue; }
    const list = make('div', 'gd-rel');
    for (const x of rows.slice(0, 30)) {
      const row = make('button', 'gd-rel-row');
      row.type = 'button';
      row.appendChild(make('span', 'dir', col.dir));
      row.appendChild(make('span', 'txt', x.title || '（未命名文件）'));
      row.appendChild(make('span', 'mp', `${x[col.field]} 条`));
      row.title = `${x[col.field]} 条${col.field === 'out' ? '当前文件 → 对方' : '对方 → 当前文件'}的跨文件链接 · 单击进入它的星系网络`;
      row.addEventListener('click', () => enterFileNetwork(x.id, { push: true }));
      list.appendChild(row);
    }
    els.detail.appendChild(list);
    if (rows.length > 30) els.detail.appendChild(make('div', 'gd-rel-empty', `…还有 ${rows.length - 30} 个文件（可用搜索查找）`));
  }
}

function renderFileDetail(node) {
  const m = state.mapsById.get(node.mapId);
  if (!m) { renderPlaceholder(); return; }
  const inFileScope = state.scope === 'file';
  const isCenter = inFileScope && state.mapId === m.id;
  const origin = inFileScope ? activeOrigin() : null;
  const isOriginNode = Boolean(inFileScope && node.isOrigin);
  const rel = state.relIndex.get(m.id) || new Map();
  let total = 0;
  for (const r of rel.values()) total += r.strength;
  const cur = inFileScope && !isCenter ? rel.get(state.mapId) : null;

  els.detail.appendChild(detailHead(isCenter ? '当前文件 · 链接网络' : (isOriginNode ? '来源文件 · 刚从这跳来' : (inFileScope ? '关联文件' : '文件')), node.color));
  els.detail.appendChild(make('div', 'gd-topic', m.title || '（未命名文件）'));
  if (isCenter && origin) els.detail.appendChild(make('div', 'gd-path', `来源文件：《${origin.title}》（你刚才从它跳来 · 图中橙色描边星）`));
  else if (isOriginNode) els.detail.appendChild(make('div', 'gd-path', `你刚才从它跳到当前文件《${state.data?.map?.title || state.mapsById.get(state.mapId)?.title || ''}》`));
  els.detail.appendChild(make('div', 'gd-path', m.folder || '未分类'));
  const meta = make('div', 'gd-meta');
  meta.appendChild(make('span', '', `${fmt(m.nodeCount || 0)} 个节点`));
  if (inFileScope && !isCenter) {
    meta.appendChild(make('span', '', `与当前文件 ${cur ? cur.strength : 0} 条链接`));
  } else {
    meta.appendChild(make('span', '', `${rel.size} 个关联文件 · 共 ${total} 条链接`));
  }
  els.detail.appendChild(meta);

  const actions = make('div', 'gd-actions');
  if (isCenter) {
    const inside = make('button', 'btn primary', '↓ 进入文件双链图谱（文件内部 · 更小星系）');
    inside.type = 'button';
    inside.title = '只显示跳转双链：本文件参与双链的节点 ↔ 被链接到的其他文件节点；不显示知识图谱父子层级';
    inside.addEventListener('click', () => enterInsideFile(m.id));
    actions.appendChild(inside);
    actions.appendChild(make('div', 'gd-current', origin
      ? `当前文件（橙色大星）· 你从《${origin.title}》跳来（橙色描边）· 点上面按钮继续看双链`
      : '正在看当前文件的链接网络 · 点上面按钮进入文件双链图谱（只画跳转双链）'));
  } else if (isOriginNode) {
    const go = make('button', 'btn primary', `✦ 进入它的星系网络（以《${truncate(origin?.title || m.title || '', 10)}》为中心）`);
    go.type = 'button';
    go.title = '以这个文件为中心，镜头拉近进入它和其它文件的链接网络';
    go.addEventListener('click', () => enterFileNetwork(m.id, { push: true, ctx: null }));
    actions.appendChild(go);
    actions.appendChild(make('div', 'gd-current', `来源文件（橙色描边）· 你刚才从它跳到《${state.data?.map?.title || ''}》`));
  } else {
    const go = make('button', 'btn primary', `✦ 进入它的星系网络（单个文件）`);
    go.type = 'button';
    go.title = '以这个文件为中心，镜头拉近进入它和其它文件的链接网络';
    go.addEventListener('click', () => enterFileNetwork(m.id, { push: true, ctx: state.scope === 'domains' ? currentDomainsCtx() : null }));
    actions.appendChild(go);
  }
  const open = make('button', 'btn', '↗ 在主视图打开这个文件');
  open.type = 'button';
  open.title = '让已打开的主视图跳到这个文件；没有主视图窗口时新开一个';
  open.addEventListener('click', () => openMapInMain({ mapId: m.id, topic: m.title || '', kind: 'map' }));
  actions.appendChild(open);
  const ref = make('button', 'btn', '🪟 在新窗口打开参考窗');
  ref.type = 'button';
  ref.title = '用独立的完整窗口打开这个文件（不打断主窗口）';
  ref.addEventListener('click', () => openRefForMap(m.id));
  actions.appendChild(ref);
  els.detail.appendChild(actions);

  // 当前文件：右栏两列清单——它引用了谁（当前文件 → 对方）/ 谁引用了它（对方 → 当前文件）
  if (inFileScope && isCenter) appendFileDirectionLists();

  // 关联文件：文件视图里选中的「关联文件」不携带它的全部关系（避免把整库关系拖进当前图），只列与当前文件的关系
  const relFull = !(inFileScope && !isCenter);
  const relList = relFull
    ? [...rel.values()].sort((a, b) => (b.strength - a.strength)
      || String(state.mapsById.get(a.mapId)?.title || '').localeCompare(String(state.mapsById.get(b.mapId)?.title || ''), 'zh'))
    : (cur ? [cur] : []);
  let relTip = '单击在图中定位这个文件；进入它的星系网络后可继续钻取。';
  if (!relFull) {
    if (inFileScope && !isCenter) {
      relTip = '这个文件与当前主视图文件的关联条数；单击在图中定位当前文件。';
    } else if ((state.data?.maps || []).length > RELATED_DIRECT_MAX) {
      relTip = '关联文件较多，已按文件夹归成「关联文件夹星系」：点画布上的文件夹星系拉近进入，里面是组内文件恒星；再点 / 双击单个文件进入它的星系网络。单击某个文件恒星仍可在右侧看它与当前文件的神经元对应。点中心文件星系进入文件双链图谱。';
    } else {
      relTip = '点一个关联文件（画布上的恒星，或上面的「关联文件」列表）看它与当前文件具体哪些神经元在对应；双击或右侧按钮进入它的星系网络。点中心文件星系进入文件双链图谱。';
    }
  }
  els.detail.appendChild(gdSection(relFull ? `关联文件（${relList.length} 个）` : '与当前文件', relTip));
  if (!relList.length) {
    els.detail.appendChild(make('div', 'gd-rel-empty', '这个文件暂时没有和其它文件建立跨文件知识链接。'));
  } else {
    const list = make('div', 'gd-rel');
    for (const r of relList) {
      const other = state.mapsById.get(r.mapId);
      const dir = r.out > 0 && r.in > 0 ? '⇄' : r.out > 0 ? '→' : '←';
      const row = make('button', 'gd-rel-row' + (inFileScope && r.mapId === state.mapId ? ' current' : ''));
      row.type = 'button';
      row.appendChild(make('span', 'dir', dir));
      row.appendChild(make('span', 'txt', other?.title || '（文件已不存在）'));
      row.appendChild(make('span', 'mp', `${r.strength} 条`));
      row.title = (dir === '⇄' ? '双向链接' : dir === '→' ? '这个文件指向它' : '它指向这个文件')
        + ` · 共 ${r.strength} 条 · ` + (inFileScope ? '点击进入它的星系网络' : '点击在图中定位');
      row.addEventListener('click', () => {
        if (inFileScope && r.mapId === state.mapId) setSelected('map:' + state.mapId, { center: true });
        else if (inFileScope) enterFileNetwork(r.mapId, { push: true });
        else revealFile(r.mapId);
      });
      list.appendChild(row);
    }
    els.detail.appendChild(list);
  }

  if (inFileScope && !isCenter && cur) {
    const section = gdSection('关联神经元（读取中…）', '每一对是「本文件里的神经元 → 对方文件里的神经元」；点任意一边可在主视图定位它。');
    els.detail.appendChild(section);
    const box = make('div', 'gd-pairs');
    box.appendChild(make('div', 'gd-pair-msg', '读取节点对应…'));
    els.detail.appendChild(box);
    loadPairs(section, box, state.mapId, m.id);
  }
}

/** 双链节点详情：只列出链 / 入链（不列父子）；可主视图定位、打开文件 / 参考窗 */
function renderLinkNodeDetail(node) {
  const data = state.data;
  const map = data.map || {};
  const isExt = Boolean(node.external);
  const where = isExt
    ? `外部文件：${node.mapTitle || '其他文件'}${node.path ? ' › ' + node.path : ''}`
    : (node.path ? `路径：${node.path}` : '本文件 · 顶层 / 根节点');
  els.detail.appendChild(detailHead(isExt ? '双链节点 · 外部文件' : '双链节点 · 本文件', node.color));
  if (node.mark) {
    const tp = make('div', 'gd-topic');
    tp.appendChild(gwi('tag'));
    tp.appendChild(document.createTextNode(String(node.mark)));
    els.detail.appendChild(tp);
  } else els.detail.appendChild(make('div', 'gd-topic', node.topic));
  if (node.mark && node.mark !== node.topic) els.detail.appendChild(make('div', 'gd-path', '原标题：' + node.topic));
  els.detail.appendChild(make('div', 'gd-path', where));
  const meta = make('div', 'gd-meta');
  meta.appendChild(make('span', '', `出链 ${node.out}`));
  meta.appendChild(make('span', '', `入链 ${node.in}`));
  meta.appendChild(make('span', '', `共 ${node.degree} 条双链`));
  if (node.mark) meta.appendChild(make('span', '', `🏷 ${data.expandMarks ? '已打标记（已展开子树）' : '最终节点 · 标记不展开子树'}`));
  meta.appendChild(make('span', '', isExt ? '↗ 属于其他文件' : `属于《${map.title || ''}》`));
  meta.dataset.tip = '双链有方向：→ 这个节点指向对方；← 对方指向它；⇄ 双向；行内 mindlink:// 链接用虚线 / ⇢。单击下面任意一行可选中并居中那个节点；双击节点或在主视图定位。';
  els.detail.appendChild(meta);
  const actions = make('div', 'gd-actions');
  const go = make('button', 'btn primary', '🎯 在主视图定位这个神经元');
  go.type = 'button';
  go.title = isExt ? `打开《${node.mapTitle || '目标文件'}》并跳到这个节点` : '让主视图跳到当前文件并聚焦这个节点';
  go.addEventListener('click', () => showNodeInMainView({ mapId: node.mapId, nodeId: node.nodeId, topic: node.topic }));
  actions.appendChild(go);
  const open = make('button', 'btn', isExt ? `↗ 在主视图打开「${truncate(node.mapTitle || '外部文件', 12)}」` : '↗ 在主视图打开这个文件');
  open.type = 'button';
  open.addEventListener('click', () => openMapInMain({ mapId: node.mapId, topic: node.mapTitle || node.topic, kind: 'map' }));
  actions.appendChild(open);
  const ref = make('button', 'btn', '🪟 在新窗口打开参考窗');
  ref.type = 'button';
  ref.addEventListener('click', () => openRefForMap(node.mapId, node.nodeId));
  actions.appendChild(ref);
  els.detail.appendChild(actions);

  // 从可见双链边汇总该节点的出链 / 入链
  const outRows = [];
  const inRows = [];
  for (const e of state.edges) {
    if (!e.link) continue;
    const otherId = e.source === node.id ? e.target : (e.target === node.id ? e.source : null);
    if (!otherId) continue;
    const other = state.byKey.get(otherId);
    if (!other) continue;
    const outgoing = e.source === node.id;
    let dir;
    if (e.bidirectional) dir = '⇄';
    else if (e.inline) dir = outgoing ? '⇢' : '⇠';
    else dir = outgoing ? '→' : '←';
    const row = { other, e, dir };
    if (e.bidirectional) { outRows.push(row); inRows.push(row); }
    else if (outgoing) outRows.push(row);
    else inRows.push(row);
  }
  const uniq = (rows) => {
    const seen = new Set();
    const out = [];
    for (const r of rows) {
      if (seen.has(r.other.lkey)) continue;
      seen.add(r.other.lkey);
      out.push(r);
    }
    return out;
  };
  const addList = (title, rows, emptyText) => {
    els.detail.appendChild(gdSection(`${title}（${rows.length} 条）`, '单击某一行在图中选中并居中对方；双击节点或在主视图定位它。'));
    if (!rows.length) { els.detail.appendChild(make('div', 'gd-rel-empty', emptyText)); return; }
    const list = make('div', 'gd-rel');
    for (const r of rows.slice(0, 60)) {
      const o = r.other;
      const row = make('button', 'gd-rel-row');
      row.type = 'button';
      row.appendChild(make('span', 'dir', r.dir));
      const txtEl = make('span', 'txt');
      if (o.external) { txtEl.appendChild(gwi('external')); txtEl.appendChild(document.createTextNode(' ')); }
      if (o.mark) { txtEl.appendChild(gwi('tag')); txtEl.appendChild(document.createTextNode(' ' + o.mark)); }
      else txtEl.appendChild(document.createTextNode(String(o.topic ?? '')));
      row.appendChild(txtEl);
      row.appendChild(make('span', 'mp', `${r.e.weight > 1 ? '×' + r.e.weight + ' · ' : ''}${o.external ? (o.mapTitle || '外部文件') : (o.section || '本文件')}`));
      row.title = `${o.topic}${o.external ? '（外部文件：' + (o.mapTitle || '') + '）' : ''}${r.e.inline ? ' · 行内链接' : ''} · 单击在图中选中并居中它`;
      row.addEventListener('click', () => { revealLinkNode(o.lkey, { silent: true }); toast(`已选中「${truncate(o.topic, 16)}」`); });
      list.appendChild(row);
    }
    els.detail.appendChild(list);
  };
  addList('链接到（出链）', uniq(outRows), '这个节点没有指向其他节点的双链。');
  addList('被链接（入链）', uniq(inRows), '没有其他节点链接到这个节点。');
}

function renderMoreDetail(node) {
  els.detail.appendChild(detailHead('更多', node.color || '#7f9587'));
  els.detail.appendChild(make('div', 'gd-topic', node.topic));
  if (node.moreKind === 'groups') {
    els.detail.appendChild(gdSection(`其余文件夹星系（${node.groups?.length || 0} 个）`, '这个领域的文件夹较多，画布只画出前 44 个文件夹星系；下面列出其余部分，点击进入。'));
    const list = make('div', 'gd-rel');
    for (const g of node.groups || []) {
      const row = make('button', 'gd-rel-row');
      row.type = 'button';
      row.appendChild(make('span', 'txt', g.label));
      row.appendChild(make('span', 'mp', `${g.fileCount} 个文件`));
      row.addEventListener('click', () => enterGroup(g.key, { domainKey: node.domainKey }));
      list.appendChild(row);
    }
    els.detail.appendChild(list);
  } else {
    els.detail.appendChild(gdSection(`其余文件（${node.files?.length || 0} 个）`, '这个文件夹的文件较多，画布只画出前 80 个；下面列出其余部分，点击进入它的星系网络。'));
    const list = make('div', 'gd-rel');
    const ctx = currentDomainsCtx();
    for (const m of (node.files || []).slice(0, 120)) {
      const row = make('button', 'gd-rel-row');
      row.type = 'button';
      row.appendChild(make('span', 'txt', m.title || '（未命名文件）'));
      row.appendChild(make('span', 'mp', `${fmt(m.nodeCount || 0)} 节点`));
      row.addEventListener('click', () => enterFileNetwork(m.id, { push: true, ctx }));
      list.appendChild(row);
    }
    els.detail.appendChild(list);
  }
}

function renderDetail() {
  els.detail.innerHTML = '';
  if (state.search) { renderSearchPanel(); refreshPreview(); return; }
  const node = state.selectedKey ? state.byKey.get(state.selectedKey) : null;
  if (!node) {
    if (state.orphanPanel && state.scope === 'domains') { renderOrphanPanel(); refreshPreview(); return; }
    renderPlaceholder(); refreshPreview(); return;
  }
  if (node.kind === 'more') renderMoreDetail(node);
  else if (node.kind === 'domain') renderDomainDetail(node);
  else if (node.kind === 'group') renderGroupDetail(node);
  else if (node.kind === 'lnode') renderLinkNodeDetail(node);
  else renderFileDetail(node);
  refreshPreview();
}

// ---------------- 统计行 ----------------
function renderStats() {
  const data = state.data;
  if (!data) { els.stats.textContent = ''; return; }
  let text = '';
  if (data.scope === 'file') {
    const c = data.map;
    const rel = state.relIndex.get(c.id) || new Map();
    let total = 0;
    for (const r of rel.values()) total += r.strength;
    const related = data.maps || [];
    const origin = activeOrigin();
    if (state.fileFocusGroup) {
      const fg = relatedGroupMeta(state.fileFocusGroup);
      text = `《${c.title}》· 关联文件夹星系「${fg?.label || ''}」· ${fg?.files.length || 0} 个文件 · 点单个文件进入它的星系网络 · 点上方「文件」↑ 回上层`;
    } else {
      text = `《${c.title}》· ${related.length} 个关联文件 · 共 ${total} 条跨文件双链`;
      if (origin) text += ` · 来源文件《${origin.title}》（橙色描边 · 从它跳来）`;
      if (related.length > RELATED_DIRECT_MAX) {
        const groups = new Set(related.map((m) => m.group)).size;
        text += ` · 已按文件夹归成 ${groups} 个关联文件夹星系（↓ 点文件夹进入看文件，直到单个文件）`;
      } else if (!related.length) {
        text += ' · 这个文件暂时没有跨文件双链 · 点中心文件进入双链图谱';
      } else {
        text += ' · 点中心文件进入文件双链图谱 · 单击关联文件看对应 · 双击进入它的网络';
      }
    }
  } else if (data.scope === 'outline') {
    const c = data.counts || {};
    if (!c.links) {
      text = `《${data.map.title}》· 双链图谱 · 共 ${fmt(c.neurons || 0)} 个神经元 · 还没有任何跳转双链（不显示知识图谱父子层级）`;
      if (c.marked) text += data.expandMarks ? ` · ${c.marked} 个标记（已展开标记节点）` : ` · ${c.terminalNodes ?? c.marked} 个最终节点（标记默认不展开子节点）`;
    } else {
      text = `《${data.map.title}》· 双链图谱 · ${c.linkedNodes} 个节点（本文件 ${c.localNodes} · 外部 ${c.externalNodes}）· ${c.links} 条双链（跨文件 ${c.crossLinks} · 文件内 ${c.internalLinks}）`;
      if (c.bidirectionalLinks) text += ` · ${c.bidirectionalLinks} 条双向`;
      if (c.inlineLinks) text += ` · ${c.inlineLinks} 条行内`;
      if (c.truncated) text += ` · 全量 ${c.totalNodes} 节点 / ${c.totalLinks} 条，显示双链最密集部分`;
      if (c.marked) text += data.expandMarks ? ` · ${c.marked} 个 🏷 标记（已展开标记节点）` : ` · ${c.terminalNodes ?? c.marked} 个 🏷 最终节点（标记默认不展开子节点）`;
    }
  } else {
    const c = data.counts || {};
    const dk = [...state.expandedDomains][0] || null;
    if (!dk) {
      text = `全部 ${c.maps ?? data.maps.length} 个文件 · ${(data.domains || []).length} 个领域 · ${c.mapLinks ?? 0} 组文件间链接（画布上 ${state.edges.length} 组领域连线）· 点击星系进入`;
    } else if (state.focusGroupKey) {
      const g = (state.domainGroups.get(dk) || []).find((x) => x.key === state.focusGroupKey);
      text = `文件夹星系「${g?.label || state.focusGroupKey}」· ${g?.fileCount || 0} 个文件 · 点文件进入它的星系网络`;
    } else {
      const d = state.domainsByKey.get(dk) || data.domains?.find((x) => x.key === dk);
      text = `领域星系「${d?.label || dk}」· ${d?.fileCount || 0} 个文件 · 点文件夹 / 文件继续进入`;
    }
  }
  if (data.scope === 'file' && state.nodes.some(isCurrentStar)) text += ` · ${RELATION_LEGEND}`;
  else if (data.scope === 'domains') text += ` · ${DOMAIN_LEGEND}`;
  if (state.focusMode && state.focusSet) text += ` · 聚焦 ${readFocusDepth()} 层（显示 ${state.focusSet.size} 个节点）`;
  els.stats.innerHTML = '';
  els.stats.appendChild(document.createTextNode(text));
  if (state.search) {
    const totalHits = (state.searchFiles || []).length + (state.searchNodeHits || []).length;
    els.stats.appendChild(document.createTextNode(
      state.searchHits ? ` · 搜索「${state.search}」匹配 ${totalHits} 个` : ` · 搜索「${state.search}」…`
    ));
  }
  // 孤岛提示（只在全库视图 domains）：没有任何跨文件知识链接的文件，可点开看列表
  if (data.scope === 'domains') {
    const orph = orphanFiles();
    if (orph.length) {
      els.stats.appendChild(document.createTextNode(' · '));
      const btn = make('button', 'gs-link', `孤岛 ${orph.length} 个文件（无跨文件链接）`);
      btn.type = 'button';
      btn.title = '没有任何跨文件知识链接的文件（孤岛）：单击在右侧列出';
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        state.orphanPanel = true;
        state.selectedKey = null;
        els.app.classList.remove('has-sel');
        renderDetail();
        renderStats();
        draw();
      });
      els.stats.appendChild(btn);
    }
  }
}

// ---------------- 右键菜单 ----------------
function closeNodeMenu() {
  if (!els.nodeMenu) return;
  els.nodeMenu.classList.add('hidden');
  els.nodeMenu.innerHTML = '';
  state.menuKey = null;
}

function openNodeMenu(node, x, y) {
  if (!els.nodeMenu) return;
  els.nodeMenu.innerHTML = '';
  state.menuKey = node.id;
  const menu = els.nodeMenu;
  const add = (label, onClick, title = '', disabled = false) => {
    const btn = make('button', 'gn-item', label);
    btn.type = 'button';
    if (title) btn.title = title;
    if (disabled) btn.disabled = true;
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      closeNodeMenu();
      if (!disabled) onClick();
    });
    menu.appendChild(btn);
  };
  if (node.kind === 'map') {
    const isCenter = state.scope === 'file' && state.mapId === node.mapId && !state.fileFocusGroup;
    if (isCenter) {
      add('↓ 进入文件双链图谱（文件内部 · 更小星系）', () => enterInsideFile(node.mapId), '只显示跳转双链：本文件节点 ↔ 被链接到的其他文件节点');
      add('↗ 在主视图打开这个文件', () => openMapInMain(node), '让已打开的主视图跳到这个文件，不新开窗口');
      add('🪟 在新窗口打开参考窗', () => openRefForMap(node.mapId), '用独立的完整窗口打开这个文件');
    } else {
      add('✦ 进入它的星系网络', () => enterFileNetwork(node.mapId, { push: true, dir: 'in' }), '以这个文件为中心，镜头拉近进入它和其它文件的星系网络');
      add('📍 在图中定位这个文件', () => revealFile(node.mapId), '在当前视图里选中它 / 进入它所在的文件夹星系');
      add('↗ 在主视图打开这个文件', () => openMapInMain(node), '让已打开的主视图跳到这个文件，不新开窗口');
      add('🪟 在新窗口打开参考窗', () => openRefForMap(node.mapId), '用独立的完整窗口打开这个文件');
    }
  } else if (node.kind === 'domain') {
    const entered = state.expandedDomains.has(node.key);
    add(entered ? '↑ 回到全部星系（更大星系）' : '↓ 进入这个领域星系（更小星系）', () => (entered ? exitDomainsToAll() : enterDomain(node.key)), entered ? '镜头拉远回到全部星系总览' : '镜头拉近进入领域内部');
    add('📂 打开详情', () => setSelected(node.id), '在右侧看这个领域的文件 / 文件夹列表');
  } else if (node.kind === 'group') {
    if (state.scope === 'domains') {
      const entered = state.focusGroupKey === node.key;
      add(entered ? '↑ 回到领域星系（更大星系）' : '↓ 进入这个文件夹星系（更小星系）', () => (entered ? enterDomain(node.domainKey) : enterGroup(node.key, { domainKey: node.domainKey })), entered ? '镜头拉远回到领域内部' : '镜头拉近进入文件夹内部看文件');
      add('📂 打开详情（看组内文件）', () => setSelected(node.id), '在右侧列出这个文件夹里的文件');
    } else if (state.scope === 'file') {
      const entered = state.fileFocusGroup === node.key;
      add(entered ? '↑ 回到文件星系网络（更大星系）' : `↓ 进入这个关联文件夹星系（${node.fileCount} 个文件）`, () => (entered ? exitRelatedGroup() : enterRelatedGroup(node.key)), entered ? '镜头拉远回到当前文件的关联网络' : '镜头拉近，文件夹星系内部是该组文件恒星，再点单个文件进入它的网络');
      add('📂 打开详情（看组内文件）', () => setSelected(node.id), '在右侧列出这个文件夹里的文件，可直接点进单个文件');
    } else {
      add('📂 打开详情', () => setSelected(node.id), '在右侧看节点详情');
    }
  } else if (node.kind === 'lnode') {
    add('🎯 在主视图定位这个神经元', () => showNodeInMainView({ mapId: node.mapId, nodeId: node.nodeId, topic: node.topic }), node.external ? `打开《${node.mapTitle || '目标文件'}》并聚焦这个节点` : '让已打开的主视图跳到这个节点并聚焦');
    add(node.external ? `↗ 在主视图打开「${truncate(node.mapTitle || '外部文件', 12)}」` : '↗ 在主视图打开这个文件', () => openMapInMain({ mapId: node.mapId, topic: node.mapTitle || node.topic, kind: 'map' }), '让已打开的主视图跳到这个文件');
    add('🪟 在新窗口打开参考窗', () => openRefForMap(node.mapId, node.nodeId));
    add('📂 打开详情（出链 / 入链）', () => setSelected(node.id), '在右侧看它链接到谁 / 被谁链接');
    add(state.linkFrom === node.id ? '✖ 取消建链' : '🔗 链接到另一个节点（双向）…', () => (state.linkFrom === node.id ? cancelLinkMode(true) : startLinkMode(node.id)), '再点另一个双链节点，直接建立双向双链（两边都能互相跳转）');
  } else if (node.kind === 'more') {
    add('📂 打开详情', () => setSelected(node.id), '查看其余没有画出来的文件夹 / 文件');
  }
  if (['lnode', 'map', 'domain', 'group'].includes(node.kind)) {
    add(`🎯 聚焦此节点（沿双链 ${readFocusDepth()} 层）`, () => { setSelected(node.id); enterFocus(node.id); }, '只显示从它出发沿双链 N 层能到达的链条网络');
    if (state.focusMode) add('↩ 退出聚焦（显示全部）', () => exitFocus(true), '取消聚焦，恢复显示全部节点');
  }
  menu.classList.remove('hidden');
  const rect = menu.getBoundingClientRect();
  const left = Math.max(8, Math.min(x, window.innerWidth - rect.width - 8));
  const top = Math.max(8, Math.min(y, window.innerHeight - rect.height - 8));
  menu.style.left = Math.round(left) + 'px';
  menu.style.top = Math.round(top) + 'px';
}

// ---------------- 指针交互 ----------------

function onPointerDown(e) {
  const isMouse = e.pointerType === 'mouse';
  hideTip();
  closeNodeMenu();
  if (state.anim || state.revealAt) { cancelAnim(); draw(); }
  if (isMouse && e.button === 1) {
    e.preventDefault();
    try { els.canvas.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    state.drag = { kind: 'pan', pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, trX: state.tr.x, trY: state.tr.y, moved: false };
    els.canvas.classList.add('dragging');
    return;
  }
  if (isMouse && e.button !== 0) return;
  try { els.canvas.setPointerCapture(e.pointerId); } catch { /* ignore */ }
  const rect = els.canvas.getBoundingClientRect();
  const sx = e.clientX - rect.left;
  const sy = e.clientY - rect.top;
  const node = hitTest(sx, sy);
  if (node) {
    state.drag = {
      kind: 'node',
      key: node.id,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      moved: false,
      offsetX: node.x - (sx - state.tr.x) / state.tr.k,
      offsetY: node.y - (sy - state.tr.y) / state.tr.k,
    };
    els.canvas.classList.add('dragging');
  } else {
    state.drag = { kind: 'pan', pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, trX: state.tr.x, trY: state.tr.y, moved: false };
    els.canvas.classList.add('dragging');
  }
}

function onPointerMove(e) {
  const rect = els.canvas.getBoundingClientRect();
  const sx = e.clientX - rect.left;
  const sy = e.clientY - rect.top;
  state.hoverSx = sx;
  state.hoverSy = sy;
  const drag = state.drag;
  if (drag) {
    if (drag.kind === 'node') {
      if (!drag.moved && Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) > 4) {
        drag.moved = true;
        hideTip();
      }
      if (drag.moved) {
        const n = state.byKey.get(drag.key);
        if (n) {
          const w = screenToWorld(sx, sy);
          n.x = w.x + drag.offsetX;
          n.y = w.y + drag.offsetY;
          state.pos.set(n.id, { x: n.x, y: n.y });
          draw();
        }
      }
      return;
    }
    if (drag.kind === 'pan') {
      const dx = e.clientX - drag.startX;
      const dy = e.clientY - drag.startY;
      if (!drag.moved && Math.hypot(dx, dy) > 3) drag.moved = true;
      if (drag.moved) {
        state.tr.x = drag.trX + dx;
        state.tr.y = drag.trY + dy;
        hideTip();
        draw();
      }
      return;
    }
  }
  const node = hitTest(sx, sy);
  const nextHover = node?.id || null;
  if (nextHover !== state.hoverKey) {
    state.hoverKey = nextHover;
    els.canvas.classList.toggle('on-node', Boolean(node));
    if (node && !state.linkFrom) { hideTipOnly(); showHoverCard(node.id); }
    else hideHoverCard();
    draw();
  }
  if (node) {
    if (!state.linkFrom) {
      // 悬停任意天体（星系 / 文件 / 双链节点）：鼠标旁显示预览卡（这个星系是什么），不再叠加小提示
      hideTipOnly();
      positionHoverCard(sx, sy);
    } else {
      hideHoverCard();
      showTip(node, sx, sy);
    }
  } else {
    hideTip();
  }
}

const clickGuard = { key: '', at: 0 };
function handleNodeClick(key) {
  const node = state.byKey.get(key);
  if (!node) return;
  // 双击会连续触发两次 pointerup / click：300ms 内同一节点的第二次点击忽略，避免「进入后又立刻退出」
  const now = performance.now();
  if (key === clickGuard.key && now - clickGuard.at < 300) return;
  clickGuard.key = key;
  clickGuard.at = now;
  if (state.linkFrom) {
    if (key === state.linkFrom) { cancelLinkMode(true); return; }
    if (node.kind !== 'lnode') { toast('请点击另一个双链节点（双链只在节点之间建立）'); return; }
    createLinkBetween(state.linkFrom, key);
    return;
  }
  if (node.kind === 'more') { setSelected(key); return; }
  if (node.kind === 'domain') { toggleDomain(node.key); return; }
  if (node.kind === 'group') {
    if (state.scope === 'domains') {
      if (state.focusGroupKey === node.key) { setSelected(key); return; }
      enterGroup(node.key, { domainKey: node.domainKey });
      return;
    }
    if (state.scope === 'file') {
      if (state.fileFocusGroup === node.key) { exitRelatedGroup(); return; }
      enterRelatedGroup(node.key);
      return;
    }
    setSelected(key);
    return;
  }
  if (node.kind === 'lnode') {
    if (state.focusMode && state.focusRoot !== key && state.rerootOnClick) { setSelected(key); enterFocus(key); return; }
    setSelected(key);
    return;
  }
  if (node.kind === 'map' && state.scope === 'file' && !state.fileFocusGroup && state.mapId === node.mapId && node.isCenter && node.isCurrent) {
    // 文件星系中心（当前文件）：点它继续往里面跳一层 → 文件双链图谱（只画双链）
    enterInsideFile(node.mapId);
    return;
  }
  setSelected(key);
}

// ---------------- 事件绑定 ----------------
function bindEvents() {
  els.canvas.addEventListener('pointerdown', onPointerDown);
  els.canvas.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', () => {
    const drag = state.drag;
    state.drag = null;
    els.canvas.classList.remove('dragging');
    if (!drag) return;
    if (drag.kind === 'node') {
      if (!drag.moved) handleNodeClick(drag.key);
    } else if (drag.kind === 'pan' && !drag.moved) {
      if (state.linkFrom) cancelLinkMode(true);
      else setSelected(null);
    }
  });
  els.canvas.addEventListener('pointercancel', () => { state.drag = null; els.canvas.classList.remove('dragging'); });
  els.canvas.addEventListener('pointerleave', () => {
    if (state.drag) return;
    if (state.hoverKey) { state.hoverKey = null; els.canvas.classList.remove('on-node'); draw(); }
    hideTip();
  });
  els.canvas.addEventListener('dblclick', (e) => {
    closeNodeMenu();
    const rect = els.canvas.getBoundingClientRect();
    const node = hitTest(e.clientX - rect.left, e.clientY - rect.top);
    if (!node) return;
    // 单击若已经切换了图（如点中心星系进入双链图谱），双击的第二次命中在另一张图上：忽略
    if (clickGuard.key && node.id !== clickGuard.key && performance.now() - clickGuard.at < 600) return;
    if (node.kind === 'map') {
      if (state.scope === 'file' && state.mapId === node.mapId && node.isCenter && !state.fileFocusGroup) {
        enterInsideFile(node.mapId);
        return;
      }
      enterFileNetwork(node.mapId, { push: true, dir: 'in' });
    } else if (node.kind === 'lnode') {
      // 双击双链节点：在主视图定位这个神经元（外部节点会同时打开它的文件）
      showNodeInMainView({ mapId: node.mapId, nodeId: node.nodeId, topic: node.topic });
    } else if (node.kind === 'more') {
      setSelected(node.id);
    }
  });
  els.canvas.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    hideTip();
    const rect = els.canvas.getBoundingClientRect();
    const node = hitTest(e.clientX - rect.left, e.clientY - rect.top);
    if (!node) { closeNodeMenu(); return; }
    if (state.selectedKey !== node.id) setSelected(node.id);
    openNodeMenu(node, e.clientX, e.clientY);
  });
  els.canvas.addEventListener('auxclick', (e) => { if (e.button === 1) e.preventDefault(); });
  els.canvas.addEventListener('mousedown', (e) => { if (e.button === 1) e.preventDefault(); });
  els.canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    if (state.anim || state.revealAt) cancelAnim();
    closeNodeMenu();
    hideTip();
    const rect = els.canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const before = screenToWorld(sx, sy);
    const factor = Math.exp(-e.deltaY * 0.0012);
    const nextK = clamp(state.tr.k * factor, 0.22, 4);
    state.tr.k = nextK;
    state.tr.x = sx - before.x * nextK;
    state.tr.y = sy - before.y * nextK;
    draw();
  }, { passive: false });

  document.addEventListener('mousedown', (e) => {
    if (!e.target.closest?.('#gNodeMenu')) closeNodeMenu();
    if (!e.target.closest?.('#gAssetMenu')) closeGraphAssetMenu();
  });
  els.assetMenu?.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); });

  // ---------- 预览卡 / 灯箱 / 视频与文档查看器（恢复旧版：单击内置打开，Shift+单击用系统默认程序） ----------
  window.addEventListener('keydown', (e) => { if (e.key === 'Shift') setShiftHeld(true); }, true);
  window.addEventListener('keyup', (e) => { if (e.key === 'Shift') setShiftHeld(false); }, true);
  window.addEventListener('blur', () => setShiftHeld(false));
  els.lbClose?.addEventListener('click', (e) => { e.stopPropagation(); closeGraphLightbox(); });
  els.lbOpen?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (state.lightboxSrc) openExternally(state.lightboxSrc, els.lbCaption?.textContent || '图片');
  });
  els.lightbox?.addEventListener('click', (e) => {
    if (e.target === els.lightbox) { closeGraphLightbox(); return; }
    if (e.shiftKey && state.lightboxSrc) openExternally(state.lightboxSrc, els.lbCaption?.textContent || '图片');
  });
  els.mediaModalClose?.addEventListener('click', closeGraphModal);
  els.mediaModalExternal?.addEventListener('click', () => {
    const item = state.mediaModalItem;
    if (!item) return;
    if (item.kind === 'url') window.open(item.url, '_blank', 'noopener');
    else openExternally(item.url, item.name || item.title || els.mediaModalTitle?.textContent || '附件');
  });
  els.mediaModal?.addEventListener('mousedown', (e) => { if (e.target === els.mediaModal) closeGraphModal(); });

  // 聚焦层数 / 勾选状态记忆
  try {
    const saved = Number(localStorage.getItem('mindlink.graphFocusDepth'));
    if (Number.isFinite(saved) && saved >= 1 && saved <= 6 && els.depth) els.depth.value = String(Math.round(saved));
    state.rerootOnClick = localStorage.getItem('mindlink.graphReroot') === '1';
  } catch { /* ignore */ }
  els.depth?.addEventListener('change', () => {
    const v = readFocusDepth();
    if (els.depth) els.depth.value = String(v);
    try { localStorage.setItem('mindlink.graphFocusDepth', String(v)); } catch { /* ignore */ }
    if (state.focusMode) applyFocusFilter({ fit: true });
  });
  els.focusBtn?.addEventListener('click', () => {
    if (state.focusMode) exitFocus(true);
    else enterFocus();
  });

  els.search.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => { runSearch(); }, 220);
  });
  els.search.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      clearTimeout(searchTimer);
      (async () => {
        if (!state.search || state.searchHits === null) await runSearch();
        if (state.searchFiles?.length) pickSearchFile(state.searchFiles[0]);
        else if (state.searchNodeHits?.length) pickSearchNode(state.searchNodeHits[0]);
        else if (state.search) toast('没有匹配的结果');
      })();
    }
    if (e.key === 'Escape') {
      clearSearch();
      renderDetail();
      renderStats();
      draw();
      els.search.blur();
    }
  });

  els.expandMarks?.addEventListener('change', () => {
    state.expandMarks = Boolean(els.expandMarks.checked);
    if (state.scope === 'outline') loadGraph({ preserve: true, silent: true });
  });

  els.scope.addEventListener('change', () => {
    const next = ['file', 'outline', 'domains'].includes(els.scope.value) ? els.scope.value : 'domains';
    if (next === state.scope) return;
    const prev = state.scope;
    if (next !== 'domains' && !(state.mapId || state.lastFileMapId)) {
      toast('先从总览进入一个文件，或从主窗口打开星空图谱');
      els.scope.value = prev;
      updateScopeControls();
      return;
    }
    closeNodeMenu();
    closeGraphAssetMenu();
    hideTip();
    cancelAnim();
    resetFocus();
    cancelLinkMode();
    state.selectedKey = null;
    state.hoverKey = null;
    state.navBack = [];
    state.pos.clear();
    state.fileCrumbCtx = null;
    state.fileFocusGroup = null;
    clearSearch();
    if (next !== 'domains') {
      const id = state.mapId || state.lastFileMapId;
      state.scope = next;
      state.mapId = id;
      state.lastFileMapId = id;
    } else {
      if (prev !== 'domains' && state.mapId) state.lastFileMapId = state.mapId;
      state.scope = 'domains';
      state.expandedDomains.clear();
      state.focusGroupKey = null;
    }
    const level = { domains: 0, file: 1, outline: 2 };
    const dir = level[next] > level[prev] ? 'in' : 'out';
    syncUrl();
    updateScopeControls();
    loadGraph({ preserve: false, animate: true, dir });
    toast(next === 'file'
      ? '当前文件 · 星系网络（点中心星系 ↓ 进入文件双链图谱）'
      : next === 'outline'
        ? '↓ 当前文件 · 双链图谱（只画跳转双链：本文件节点 ↔ 被链接到的其他文件节点）'
        : '全部文件 · 星系总览（点击星系 ↓ 进入更小星系，顶部层级 ↑ 返回）');
  });

  els.back?.addEventListener('click', () => goBack());
  els.fit.addEventListener('click', () => { cancelAnim(); fitView(); });
  els.refresh.addEventListener('click', () => loadGraph({ preserve: true, notify: true }));

  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      els.search.focus();
      els.search.select();
      return;
    }
    const ae = document.activeElement;
    const typing = ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA');
    if (!typing && !e.ctrlKey && !e.metaKey && !e.altKey && (e.key === 'f' || e.key === 'F')) {
      e.preventDefault();
      if (state.selectedKey && state.byKey.has(state.selectedKey)) {
        centerOn(state.selectedKey, Math.max(1.1, state.tr.k));
        toast('已居中到选中的天体（再按 F 或点「适应」看全部）');
      } else fitView();
      return;
    }
    if (e.key === 'Escape') {
      if (els.lightbox && !els.lightbox.classList.contains('hidden')) { closeGraphLightbox(); return; }
      if (els.mediaModal && !els.mediaModal.classList.contains('hidden')) { closeGraphModal(); return; }
      if (els.assetMenu && !els.assetMenu.classList.contains('hidden')) { closeGraphAssetMenu(); return; }
      if (els.nodeMenu && !els.nodeMenu.classList.contains('hidden')) { closeNodeMenu(); return; }
      if (typing) return;
      if (state.linkFrom) { cancelLinkMode(true); return; }
      if (state.focusMode) { exitFocus(true); return; }
      hideTip();
      const trail = buildCrumbs();
      const selected = state.selectedKey ? state.byKey.get(state.selectedKey) : null;
      const isCore = (() => {
        if (!selected) return false;
        if (state.scope === 'domains') return (selected.kind === 'domain' && selected.expanded) || (Boolean(state.focusGroupKey) && selected.kind === 'group' && selected.isCore);
        if (state.scope === 'file') return (selected.kind === 'map' && selected.isCenter) || Boolean(selected.isCore);
        if (state.scope === 'outline') return false; // 双链节点都不是"中心"，Esc 先取消选中
        return false;
      })();
      if (selected && !isCore) { setSelected(null); return; }
      if (trail.length > 1) {
        e.preventDefault();
        onCrumbClick(trail, trail.length - 2);
        return;
      }
      if (selected) setSelected(null);
    }
  });

  els.sideToggle?.addEventListener('click', () => toast('点画布上的星系 / 文件夹 / 文件看详情'));
  // 独立星空图谱窗口 → 拼进主窗口（作为停靠面板）
  if (EMBED) {
    document.body.classList.add('embed');
    if (els.dock) els.dock.classList.add('hidden');
  } else if (els.dock) {
    els.dock.addEventListener('click', () => {
      if (!graphChannel) { toast('当前浏览器不支持跨窗口拼入'); return; }
      const reqId = 'dock-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      let done = false;
      const finish = (ok) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        graphChannel.removeEventListener('message', onMsg);
        if (ok) {
          els.dock.textContent = '已拼入主窗口';
          setTimeout(() => { try { window.close(); } catch { /* ignore */ } }, 140);
        } else {
          els.dock.textContent = '未找到主窗口';
          setTimeout(() => { els.dock.textContent = '⧉ 拼入主窗口'; }, 1800);
        }
      };
      const onMsg = (ev) => {
        const m = ev.data || {};
        if (m.type === 'dock-panel-result' && m.reqId === reqId) finish(Boolean(m.ok));
      };
      graphChannel.addEventListener('message', onMsg);
      const timer = setTimeout(() => finish(false), 1200);
      try {
        graphChannel.postMessage({
          type: 'dock-panel-request',
          reqId,
          panel: { kind: 'graph', params: { mapId: state.mapId || INIT_MAP_ID || '', scope: state.scope === 'outline' ? 'outline' : '', from: state.fromMapId || '' } },
        });
      } catch { finish(false); }
    });
  }

  let resizeTimer = null;
  window.addEventListener('resize', () => {
    cancelAnim();
    resizeCanvas();
    updateNarrow();
    draw();
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (state.selectedKey && state.byKey.has(state.selectedKey)) centerOn(state.selectedKey);
      else fitView();
    }, 180);
  });
}

function updateNarrow() {
  document.body.classList.toggle('narrow', window.innerWidth < 760);
}

// ---------------- 顶栏控件 / URL ----------------
function updateScopeControls() {
  if (!els.scope) return;
  const hasFile = Boolean(state.mapId || state.lastFileMapId);
  for (const v of ['file', 'outline']) {
    const opt = els.scope.querySelector(`option[value="${v}"]`);
    if (opt) opt.disabled = !hasFile;
  }
  els.scope.value = state.scope;
  if (els.expandMarks) {
    els.expandMarks.checked = Boolean(state.expandMarks);
    const wrap = els.expandMarks.closest('.g-marks');
    if (wrap) wrap.classList.toggle('disabled', state.scope !== 'outline');
    els.expandMarks.disabled = state.scope !== 'outline';
  }
}

function updateNavUI() {
  if (!els.back) return;
  const has = state.navBack.length > 0;
  els.back.classList.toggle('hidden', !has);
  if (has) {
    const prev = state.navBack[state.navBack.length - 1];
    const title = prev.scope === 'file' && prev.mapId ? (state.mapsById.get(prev.mapId)?.title || '上一个文件')
      : prev.scope === 'outline' ? '上一个文件的双链图谱' : '领域总览';    els.back.title = `返回：${title}`;
  }
}

function syncUrl() {
  try {
    const pre = EMBED ? 'embed=1&' : '';
    const fromPart = state.scope === 'file' && state.fromMapId && state.fromMapId !== state.mapId ? '&from=' + encodeURIComponent(state.fromMapId) : '';
    if (state.scope === 'file' && state.mapId) history.replaceState(null, '', '/graph?' + pre + 'mapId=' + encodeURIComponent(state.mapId) + fromPart);
    else if (state.scope === 'outline' && state.mapId) history.replaceState(null, '', '/graph?' + pre + 'scope=outline&mapId=' + encodeURIComponent(state.mapId));
    else history.replaceState(null, '', '/graph' + (EMBED ? '?embed=1' : ''));
  } catch { /* ignore */ }
}

// ---------------- 加载 / 同步 ----------------
async function loadGraph({ preserve = false, notify = false, silent = false, animate = false, dir = 'in', focus = null } = {}) {
  try {
    let data;
    if ((state.scope === 'file' || state.scope === 'outline') && state.mapId) {
      const scope = state.scope;
      // 双击直达：URL 带 node 时让服务端把该节点也纳入双链图谱（即使它没有任何链接，也作为孤立节点返回）
      const nodeParam = scope === 'outline' && INIT_NODE_ID ? `&node=${encodeURIComponent(INIT_NODE_ID)}` : '';
      const markParam = scope === 'outline' && state.expandMarks ? '&expandMarks=1' : '';
      const res = await fetch(`/api/graph?scope=${scope}&mapId=` + encodeURIComponent(state.mapId) + nodeParam + markParam);
      if (res.status === 404) {
        if (!silent) toast('这个文件已不存在，回到全部星系总览');
        state.scope = 'domains';
        state.expandedDomains = new Set();
        state.focusGroupKey = null;
        state.navBack = [];
        updateScopeControls();
        syncUrl();
        return loadGraph({ preserve: false, animate: true, dir: 'out' });
      }
      if (!res.ok) throw new Error('HTTP ' + res.status);
      data = await res.json();
    } else {
      state.scope = 'domains';
      const res = await fetch('/api/graph?scope=domains');
      if (!res.ok) throw new Error('HTTP ' + res.status);
      data = await res.json();
    }
    state.data = data;
    state.scope = data.scope === 'file' ? 'file' : data.scope === 'outline' ? 'outline' : 'domains';
    state.orphanPanel = false;
    if (state.scope === 'file' || state.scope === 'outline') state.lastFileMapId = state.mapId;
    indexData(data);
    if (state.scope !== 'domains' && !state.globalMaps) refreshGlobalIndex();
    state.mapCache.clear(); // 内容预览缓存随每次同步刷新重建，避免显示旧内容
    if (state.scope === 'domains') {
      const keys = new Set((data.domains || []).map((d) => d.key));
      state.expandedDomains = new Set([...state.expandedDomains].filter((k) => keys.has(k)));
      const dk = [...state.expandedDomains][0] || null;
      if (!dk) state.focusGroupKey = null;
      else if (state.focusGroupKey && !(state.domainGroups.get(dk) || []).some((g) => g.key === state.focusGroupKey)) state.focusGroupKey = null;
      state.fileFocusGroup = null;
    } else if (state.scope === 'outline') {
      state.fileFocusGroup = null;
      if (!preserve) state.selectedKey = null;
      else if (state.selectedKey && state.selectedKey.startsWith('ln:') && !(data.nodes || []).some((n) => n.key === state.selectedKey.slice(3))) state.selectedKey = null;
    } else {
      // 文件范围：保留（或清空）关联文件夹钻取状态
      if (!preserve) state.fileFocusGroup = null;
      else if (state.fileFocusGroup && !relatedGroupMeta(state.fileFocusGroup)) state.fileFocusGroup = null;
      // 来源文件必须是与当前文件有链接的关联文件，否则不算来源（不标「来自」）
      if (state.fromMapId && (state.fromMapId === state.mapId || !(data.maps || []).some((m) => m.id === state.fromMapId))) state.fromMapId = null;
    }
    if (!preserve) { state.pos.clear(); resetFocus(); }
    resizeCanvas();
    buildView();
    updateScopeControls();
    // 右侧「信息预览」：进入星系后若没选中任何对象，自动选中当前星系中心（当前文件 / 领域核 / 文件夹核）
    if (!state.selectedKey || !state.byKey.has(state.selectedKey)) {
      let core = null;
      if (state.scope === 'file') core = state.fileFocusGroup ? 'group:' + state.fileFocusGroup : (state.mapId ? 'map:' + state.mapId : null);
      else if (state.scope === 'domains' && state.expandedDomains.size) core = state.focusGroupKey ? 'group:' + state.focusGroupKey : 'domain:' + [...state.expandedDomains][0];
      if (core && state.byKey.has(core)) {
        state.selectedKey = core;
        els.app.classList.add('has-sel');
      } else {
        state.selectedKey = null;
        els.app.classList.remove('has-sel');
      }
      state.pairToken++;
      renderCrumbs();
      renderDetail();
    }
    if (animate) fitView({ animate: true, dir, focus });
    else if (!preserve) fitView();
    else draw();
    renderModeBar();
    if (notify) {
      if (data.scope === 'file') toast(`已刷新：《${data.map.title}》· ${(data.maps || []).length} 个关联文件`);
      else if (data.scope === 'outline') toast(`已刷新：《${data.map.title}》· ${data.counts?.links || 0} 条双链 / ${data.counts?.linkedNodes || 0} 个节点`);
      else toast(`已刷新：${data.maps.length} 个文件 · ${data.domains.length} 个领域`);
    }
  } catch (err) {
    if (!silent) toast('读取 Weave 网络失败：' + (err.message || err));
  }
}

function setupLiveSync() {
  if (typeof EventSource === 'undefined') return;
  let timer = null;
  const es = new EventSource('/api/events');
  es.onmessage = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      state.globalMaps = null;
      state.globalLinkWeight = null;
      loadGraph({ preserve: true, silent: true }).catch(() => {});
    }, 450);
  };
  es.onerror = () => { /* 浏览器自动重连 */ };
}

/** 直达节点：加载完双链图谱后定位、选中并居中 URL 里指定的节点（孤立节点也能显示） */
function focusInitialGraphNode() {
  if (!INIT_NODE_ID || state.scope !== 'outline') return false;
  const key = 'm:' + INIT_NODE_ID;
  if (!state.byKey.has('ln:' + key)) return false;
  const ok = revealLinkNode(key, { silent: true });
  if (ok) {
    const n = state.byKey.get('ln:' + key);
    toast(`已定位节点「${truncate(n?.mark || n?.topic || '', 18)}」`, 2600);
  }
  return ok;
}

function boot() {
  initHoverTips();
  updateNarrow();
  if (INIT_MAP_ID) {
    state.scope = INIT_SCOPE === 'outline' ? 'outline' : 'file';
    state.mapId = INIT_MAP_ID;
    state.lastFileMapId = INIT_MAP_ID;
    state.fromMapId = INIT_FROM_ID || null;
  } else {
    state.scope = 'domains';
    state.mapId = null;
  }
  bindEvents();
  updateScopeControls();
  updateNavUI();
  loadGraph().then(() => { focusInitialGraphNode(); });
  setupLiveSync();
  // 供浏览器端测试与调试读取状态
  window.__neuronGraph = {
    get data() { return state.data; },
    get state() { return state; },
    // 供主窗口停靠面板调用：跟随主视图切换到某个文件（保持当前范围：文件网络 / 双链图谱；领域总览不打断）
    setMap(mapId, opts = {}) {
      if (!mapId) return false;
      const nextScope = opts.scope || (state.scope === 'domains' ? 'file' : state.scope);
      const nextFrom = opts && opts.from && opts.from !== mapId ? opts.from : null;
      if (state.mapId === mapId && state.scope === nextScope && state.data?.map?.id === mapId && state.fromMapId === nextFrom) return true;
      state.mapId = mapId;
      state.fromMapId = nextFrom;
      state.lastFileMapId = mapId;
      state.scope = nextScope === 'outline' ? 'outline' : 'file';
      state.selectedKey = null;
      state.hoverKey = null;
      state.pos.clear();
      state.pairToken++;
      state.navBack = [];
      resetFocus();
      updateScopeControls();
      updateNavUI();
      syncUrl();
      loadGraph({ preserve: false, silent: true });
      return true;
    },
    refresh() { return loadGraph({ preserve: true, silent: true }); },
    crumbs() { return buildCrumbs().map((c) => ({ ...c })); },
    renderCrumbs() { return [...document.querySelectorAll('#gCrumb .gc-item')].map((b) => b.textContent.trim()); },
    crumbKinds() { return buildCrumbs().map((c) => c.kind); },
    select(key, opts) { setSelected(key, opts); },
    toggleDomain(key) { toggleDomain(key); },
    enterDomain(key) { enterDomain(key); },
    enterGroup(key, opts) { enterGroup(key, opts); },
    exitDomains() { exitDomainsToAll(); },
    // 文件双链图谱（只画跳转双链；没有父子展开 / 折叠）
    revealLink(lkey, opts) { return revealLinkNode(lkey, opts); },
    focusNode(nodeId) { return revealLinkNode('m:' + nodeId, { silent: false }); },
    selectLink(lkey, opts) { const id = 'ln:' + lkey; if (!state.byKey.has(id)) return false; setSelected(id, opts); return true; },
    linkInfo() { return { nodes: state.nodes.filter((n) => n.kind === 'lnode').length, links: state.edges.filter((e) => e.link).length, counts: state.data?.counts || {} }; },
    enterFocus(key) { enterFocus(key); },
    exitFocus(showToast = true) { exitFocus(Boolean(showToast)); },
    focusState() { return { on: Boolean(state.focusMode), root: state.focusRoot, size: state.focusSet?.size || 0, depth: readFocusDepth() }; },
    // 文件星系 / 关联文件夹
    openFile(id, ctx = null, opts = {}) { enterFileNetwork(id, { push: true, ctx, ...opts }); },
    enterInside(id, opts = {}) { return enterInsideFile(id, opts); },
    enterRelatedGroup(key, opts) { enterRelatedGroup(key, opts); },
    exitRelatedGroup(opts) { exitRelatedGroup(opts); },
    back() { goBack(); },
    isAnimating() { return Boolean(state.anim || state.revealAt); },
    lastDir() { return state.lastTransition?.dir || null; },
    searchNow(q) { if (els.search) els.search.value = q == null ? '' : q; clearTimeout(searchTimer); return runSearch(); },
    previewState() {
      return {
        hoverOpen: !els.hover.classList.contains('hidden'),
        hoverText: els.hover.textContent || '',
        hoverRoot: els.hover.querySelectorAll('.root-preview .np-node').length,
        previewOpen: !els.preview.classList.contains('hidden'),
        previewText: els.preview.textContent || '',
        previewRoot: els.preview.querySelectorAll('.root-preview .np-node').length,
        previewHtml: els.preview.innerHTML.length,
      };
    },
    screenPos(key) {
      const n = state.byKey.get(key);
      if (!n) return null;
      const p = worldToScreen(n.x, n.y);
      const rect = els.canvas.getBoundingClientRect();
      return { x: rect.left + p.x, y: rect.top + p.y };
    },
  };
}

boot();
