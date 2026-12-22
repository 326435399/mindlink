// Neuron 网络图：全部 Neuron 的节点 + 层级边 + 知识链接边，铺成一张可缩放、可拖动、可跳转的网络
import { openWithSystemApp } from '/static/open-utils.js';

const PAGE_PARAMS = new URLSearchParams(location.search);
const FOCUS_KEY = PAGE_PARAMS.get('focus') || '';
const MAP_ID = PAGE_PARAMS.get('mapId') || '';
const ROOT_DEPTH_PARAM = Number(PAGE_PARAMS.get('depth'));
const ROOT_DEPTH_DEFAULT = Number.isFinite(ROOT_DEPTH_PARAM) && ROOT_DEPTH_PARAM >= 1 ? Math.min(6, Math.round(ROOT_DEPTH_PARAM)) : 6;
const COLORS = ['#2f6fed', '#e8813a', '#1f9d63', '#7c4dff', '#d93025', '#0e9aa7', '#b7791f', '#c2185b', '#5b8c5a', '#5f6b7a'];

const $ = (id) => document.getElementById(id);
const els = {
  app: $('graphApp'),
  canvas: $('gCanvas'),
  tip: $('gTip'),
  hover: $('gHover'),
  modeBar: $('gModeBar'),
  linkBar: $('gLinkBar'),
  legend: $('gLegend'),
  empty: $('gEmpty'),
  side: $('gSide'),
  detail: $('gDetail'),
  preview: $('gPreview'),
  nodeMenu: $('gNodeMenu'),
  assetMenu: $('gAssetMenu'),
  sideToggle: $('gSideToggle'),
  search: $('gSearch'),
  tree: $('gTree'),
  scope: $('gScope'),
  rootDepth: $('gRootDepth'),
  rootDepthWrap: $('gRootDepthWrap'),
  depth: $('gDepth'),
  focusBtn: $('gFocus'),
  fit: $('gFit'),
  refresh: $('gRefresh'),
  stats: $('gStats'),
  toast: $('gToast'),
  lightbox: $('gLightbox'),
  lbImg: $('gLbImg'),
  lbCaption: $('gLbCaption'),
  lbClose: $('gLbClose'),
  lbOpen: $('gLbOpen'),
  mediaModal: $('gMediaModal'),
  mediaModalTitle: $('gMediaTitle'),
  mediaModalBody: $('gMediaBody'),
  mediaModalExternal: $('gMediaExternal'),
  mediaModalClose: $('gMediaClose'),
};

const state = {
  data: null,
  nodes: [], // 布局节点：{...raw, x, y, vx, vy, r, color}
  byKey: new Map(),
  edges: [], // {source, target, kind}
  mapColor: new Map(),
  hiddenMaps: new Set(),
  linkAdj: new Map(), // key -> { out: Set(key), in: Set(key) }（只算显式知识链接，不含层级）
  showTree: true,
  search: '',
  matches: null, // Set | null
  selectedKey: null,
  hoverKey: null,
  linkFrom: null, // 建链接模式：已选中的源节点 key（再点另一个节点即建立 源 → 目标）
  linkBusy: false,
  scope: MAP_ID ? 'map' : 'maps', // 'map' 当前文件（从根最多 N 层）| 'maps' 文件级星图
  scopeMapId: MAP_ID || null,
  rootDepth: ROOT_DEPTH_DEFAULT, // 当前文件网络图从根向下最多递归层数（1–6）
  focusMode: null, // null | 'hops'（聚焦：沿知识链接跳 N 层，只看这条链条网络）
  focusRoot: null,
  rerootOnClick: false, // 聚焦模式下点选其它节点是否换根（默认关：点选只看详情，不跳视图）
  filter: null, // Set(key) | null：聚焦模式下允许显示的节点
  tr: { x: 0, y: 0, k: 1 },
  cssW: 0,
  cssH: 0,
  alpha: 0,
  simRunning: false,
  rafId: 0,
  lastTs: 0,
  drag: null, // { kind:'pan'|'node'|'blank', ... }
  fitted: false,
  mapCache: new Map(), // mapId -> 完整记录（节点预览按需读取）
  previewToken: 0,
  previewTimer: null,
  hoverToken: 0,
  hoverSx: 0,
  hoverSy: 0,
  menuKey: null,
  lightboxSrc: '',
  mediaModalItem: null,
};

// ---------------- 小工具 ----------------
function make(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

let toastTimer = null;
function toast(message, ms = 2400) {
  if (!els.toast) return;
  els.toast.textContent = message;
  els.toast.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.add('hidden'), ms);
}

function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}

// 统一打开约定：单击 = 内置查看；Shift+单击 = 用系统默认程序打开（本地附件）/ 浏览器打开（网页）；右键 = 菜单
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
  els.lbImg.removeAttribute('src');
  state.lightboxSrc = '';
}

// ---------------- 资源文件右键菜单（内置查看 / 默认程序打开 / 打开所在位置 / 复制路径） ----------------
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
  hideNodeMenu();
  els.assetMenu.innerHTML = '';
  const isUrl = item.kind === 'url';
  const local = isLocalAsset(item);
  const add = (label, onClick, title = '') => {
    const btn = make('button', 'gn-item', label);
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
    else if (item.kind === 'video' || item.kind === 'url') openGraphMedia(item);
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
  els.assetMenu.style.left = Math.max(8, Math.min(x, window.innerWidth - rect.width - 8)) + 'px';
  els.assetMenu.style.top = Math.max(8, Math.min(y, window.innerHeight - rect.height - 8)) + 'px';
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
    els.mediaModalExternal.textContent = item?.kind === 'url' ? '↗ 用浏览器打开' : '↗ 用系统默认程序打开';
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

// 文档：单击在内置查看器阅读（Markdown/Word 渲染成 HTML、TXT、PDF），Shift+单击用系统默认程序打开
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

function getHost() {
  try {
    if (window.parent !== window && window.parent.MindLinkHost) return window.parent.MindLinkHost;
  } catch { /* ignore */ }
  try {
    if (window.opener && window.opener.MindLinkHost) return window.opener.MindLinkHost;
  } catch { /* ignore */ }
  return null;
}

function graphUrl(focusKey) {
  const p = new URLSearchParams();
  if (focusKey) p.set('focus', focusKey);
  const q = p.toString();
  return '/graph' + (q ? '?' + q : '');
}

function openRefForNode(node) {
  const p = new URLSearchParams({ ref: '1', mapId: node.mapId });
  if (node.nodeId) p.set('nodeId', node.nodeId);
  try {
    const win = window.open(
      '/?' + p.toString(),
      '_blank',
      'width=1080,height=880,menubar=no,toolbar=no,location=no,status=no,resizable=yes,scrollbars=yes'
    );
    if (!win) {
      toast('新窗口被浏览器拦截了：请允许本站弹出窗口');
      return null;
    }
    try { win.focus(); } catch { /* ignore */ }
    return win;
  } catch {
    toast('新窗口被浏览器拦截了');
    return null;
  }
}

// 没有宿主窗口（网络图是独立打开的）时：新开一个主视图窗口并直达、聚焦这个节点
function openMainForNode(node) {
  const p = new URLSearchParams({ mapId: node.mapId });
  if (node.nodeId) p.set('nodeId', node.nodeId);
  try {
    const win = window.open(
      '/?' + p.toString(),
      '_blank',
      'width=1280,height=880,menubar=no,toolbar=no,location=no,status=no,resizable=yes,scrollbars=yes'
    );
    if (!win) {
      toast('新窗口被浏览器拦截了：请允许本站弹出窗口');
      return null;
    }
    try { win.focus(); } catch { /* ignore */ }
    return win;
  } catch {
    toast('新窗口被浏览器拦截了');
    return null;
  }
}

// 跨窗口：让已经打开的主视图窗口跳到节点并聚焦（即使网络图没有 window.opener 也能找到）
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

// 文件星图里打开某个文件：让主视图切到该文件，没有主视图窗口就新开
async function openMapInMain(node) {
  const host = getHost();
  if (host?.openMap) {
    try {
      const res = await host.openMap(node.mapId);
      if (res && res.ok === false) { toast(res.error || '打开文件失败'); return false; }
      try { host.focus?.(); } catch { /* ignore */ }
      toast(`主视图已打开「${shortTopic(node.topic, 18)}」`);
      return true;
    } catch (err) {
      toast('打开文件失败：' + (err.message || err));
      return false;
    }
  }
  const win = openMainForNode(node);
  if (win) toast('已在新窗口打开这个文件');
  return Boolean(win);
}

// 在主视图显示并聚焦：优先已有主视图（宿主 / 同浏览器的其它 MindLink 窗口），都没有才新开
async function showNodeInMainView(node) {
  if (node.kind === 'map' || !node.nodeId) return openMapInMain(node);
  const host = getHost();
  if (host) {
    try {
      const res = await host.openNode({ mapId: node.mapId, nodeId: node.nodeId });
      if (res && res.ok === false) { toast(res.error || '主视图打开失败'); return false; }
      try { host.focus?.(); } catch { /* ignore */ }
      toast('主视图已跳到并聚焦这个节点');
      return true;
    } catch (err) {
      toast('主视图打开失败：' + (err.message || err));
      return false;
    }
  }
  const found = await requestOpenExistingMain(node);
  if (found) {
    toast('主视图已跳到并聚焦这个节点');
    return true;
  }
  const win = openMainForNode(node);
  if (win) toast('没有找到已打开的主视图窗口，已新开一个并聚焦这个节点');
  return Boolean(win);
}

async function linkNodeToHost(node) {
  const host = getHost();
  if (!host) { toast('当前网络图没有挂在主窗口上：从主窗口「网络图」打开后可用'); return; }
  try {
    const res = await host.addLink({ mapId: node.mapId, nodeId: node.nodeId, topic: node.topic });
    if (res?.ok) {
      toast(res.created === false ? '宿主窗口选中的节点已经和它双向链接了' : '已建立双向链接：宿主窗口选中的节点 ↔ 当前节点');
      loadGraph({ preserve: true, silent: true }).catch(() => {});
    } else toast(res?.error || '链接失败');
  } catch (err) {
    toast('链接失败：' + (err.message || err));
  }
}

function shortTopic(text, max = 16) {
  const s = String(text || '（空主题）').replace(/\s+/g, ' ').trim() || '（空主题）';
  return s.length > max ? s.slice(0, max) + '…' : s;
}

// ---------------- 网络图建链接：先选源节点，再点目标节点 ----------------
function renderLinkBar() {
  const bar = els.linkBar;
  if (!bar) return;
  const src = state.linkFrom ? state.byKey.get(state.linkFrom) : null;
  bar.textContent = '';
  els.canvas.classList.toggle('linking', Boolean(src));
  els.modeBar?.classList.toggle('below', Boolean(src));
  if (!src) {
    bar.classList.add('hidden');
    return;
  }
  bar.classList.remove('hidden');
  const label = make('span');
  label.appendChild(document.createTextNode('🔗 建立双向链接：从 '));
  label.appendChild(make('b', '', shortTopic(src.topic, 20)));
  label.appendChild(document.createTextNode(' ↔ 点击画布上的目标节点（两边出链同时建立）'));
  bar.appendChild(label);
  const cancel = make('button', 'btn lb-cancel', '取消 (Esc)');
  cancel.type = 'button';
  cancel.addEventListener('click', (e) => {
    e.stopPropagation();
    cancelLinkMode(true);
  });
  bar.appendChild(cancel);
}

function cancelLinkMode(showToast = false) {
  if (!state.linkFrom) return;
  state.linkFrom = null;
  renderLinkBar();
  renderDetail();
  kick(0);
  if (showToast) toast('已取消建立链接');
}

function startLinkMode(key) {
  if (!state.byKey.has(key)) return;
  if (state.linkFrom === key) {
    cancelLinkMode(true);
    return;
  }
  state.linkFrom = key;
  hideHoverCard();
  setSelected(key, { keepLink: true });
  renderLinkBar();
  kick(0);
  toast('已进入链接模式：点击另一个节点建立双向链接（Esc 取消）');
}

async function createLinkBetween(fromKey, toKey) {
  if (state.linkBusy) return;
  const from = state.byKey.get(fromKey);
  const to = state.byKey.get(toKey);
  if (!from || !to) {
    cancelLinkMode();
    return;
  }
  if (fromKey === toKey) {
    cancelLinkMode(true);
    return;
  }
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
    renderDetail();
    const pair = `${shortTopic(from.topic)} → ${shortTopic(to.topic)}`;
    toast(existed ? `这两个节点之间已经有双向链接了：${pair}` : `已建立双向链接（两边都能跳转）：${pair}`);
    await loadGraph({ preserve: true, silent: true });
  } catch (err) {
    toast('建立链接失败：' + (err.message || err));
  } finally {
    state.linkBusy = false;
    renderLinkBar();
  }
}

// ---------------- 数据 → 布局模型 ----------------
function buildModel(data, { preserve = false } = {}) {
  const prev = preserve ? state.byKey : new Map();
  const prevTr = preserve ? { ...state.tr } : null;
  state.data = data;
  state.mapColor = new Map();
  state.hiddenMaps = new Set([...state.hiddenMaps].filter((id) => data.maps.some((m) => m.id === id)));
  const maps = Array.isArray(data.maps) ? data.maps : [];
  maps.forEach((m, i) => state.mapColor.set(m.id, COLORS[i % COLORS.length]));

  const nodes = [];
  const byKey = new Map();
  const perMapCount = new Map();
  const mapIndex = new Map(maps.map((m, i) => [m.id, i]));
  const mapTotal = Math.max(1, maps.length);
  for (const raw of data.nodes || []) {
    const old = prev.get(raw.id);
    let x;
    let y;
    if (old) {
      x = old.x;
      y = old.y;
    } else {
      const mi = mapIndex.get(raw.mapId) || 0;
      const c = perMapCount.get(raw.mapId) || 0;
      perMapCount.set(raw.mapId, c + 1);
      // 每张 Neuron 的节点先在各自的小簇里螺旋排开，再交给力导向把簇推到平衡位置
      const clusterA = (mi / mapTotal) * Math.PI * 2 - Math.PI / 2;
      const clusterR = 175 + 16 * (mi % 3);
      const localA = c * 0.92;
      const localR = 10 + 22 * Math.sqrt(c);
      x = Math.cos(clusterA) * clusterR + Math.cos(localA) * localR;
      y = Math.sin(clusterA) * clusterR + Math.sin(localA) * localR;
    }
    const degree = Number(raw.degree) || 0;
    const node = {
      ...raw,
      x,
      y,
      vx: old?.vx || 0,
      vy: old?.vy || 0,
      r: clamp(4.2 + Math.sqrt(degree) * 1.45, 5, 14),
      color: state.mapColor.get(raw.mapId) || COLORS[0],
    };
    nodes.push(node);
    byKey.set(node.id, node);
  }
  state.nodes = nodes;
  state.byKey = byKey;
  state.edges = (data.links || []).filter((e) => byKey.has(e.source) && byKey.has(e.target));
  state.linkAdj = new Map();
  const adjOf = (key) => {
    if (!state.linkAdj.has(key)) state.linkAdj.set(key, { out: new Set(), in: new Set() });
    return state.linkAdj.get(key);
  };
  for (const e of state.edges) {
    if (e.kind !== 'link') continue;
    const a = adjOf(e.source);
    const b = adjOf(e.target);
    a.out.add(e.target);
    b.in.add(e.source);
    if (e.bidirectional) {
      // 双向链接：两边的出链 / 入链里都记上对方
      a.in.add(e.target);
      b.out.add(e.source);
    }
  }
  if (state.selectedKey && !byKey.has(state.selectedKey)) state.selectedKey = null;
  if (state.linkFrom && !byKey.has(state.linkFrom)) state.linkFrom = null;
  state.hoverKey = null;
  if (prevTr) state.tr = { ...prevTr };
  if (state.focusMode && (!state.focusRoot || !byKey.has(state.focusRoot))) {
    // 聚焦的根节点被删掉了：自动退出
    state.focusMode = null;
    state.focusRoot = null;
  }
  state.filter = state.focusMode && state.focusRoot ? computeFocusSet() : null;
  updateFocusButtons();
  renderModeBar();
  recomputeMatches();
  renderLegend();
  renderStats();
  renderDetail();
  renderLinkBar();
  els.empty.classList.toggle('hidden', nodes.length > 0);
  state.mapCache.clear();
  refreshPreview();
  hideHoverCard();
}

function visibleNodes() {
  const out = [];
  for (const n of state.nodes) {
    if (state.hiddenMaps.has(n.mapId)) continue;
    if (state.filter && !state.filter.has(n.id)) continue;
    out.push(n);
  }
  return out;
}

// ---------------- 聚焦：从选中节点沿知识链接跳 N 层，只看这条链条网络 ----------------
function readFocusDepth() {
  const rawText = String(els.depth?.value ?? '').trim();
  const raw = Number(rawText);
  const n = rawText !== '' && Number.isFinite(raw) ? Math.round(raw) : 2;
  return clamp(n, 1, 6);
}

function linkNeighbors(key) {
  const adj = state.linkAdj.get(key);
  if (!adj) return [];
  const out = new Set();
  for (const k of adj.out) out.add(k);
  for (const k of adj.in) out.add(k);
  return [...out];
}

// 聚焦 N 层：只沿知识链接（可双向跳转）向外 BFS N 层
function computeHopSet(rootKey, depth) {
  const set = new Set();
  if (!state.byKey.has(rootKey)) return set;
  let frontier = new Set([rootKey]);
  set.add(rootKey);
  for (let d = 0; d < depth; d++) {
    const next = new Set();
    for (const k of frontier) {
      for (const x of linkNeighbors(k)) {
        if (!x || set.has(x)) continue;
        set.add(x);
        next.add(x);
      }
    }
    if (!next.size) break;
    frontier = next;
  }
  return set;
}

function computeFocusSet() {
  if (!state.focusMode || !state.focusRoot || !state.byKey.has(state.focusRoot)) return null;
  return computeHopSet(state.focusRoot, readFocusDepth());
}

function updateFocusButtons() {
  const on = Boolean(state.focusMode);
  if (!els.focusBtn) return;
  els.focusBtn.classList.toggle('active', on);
  els.focusBtn.textContent = on ? '🎯 退出聚焦' : '🎯 聚焦';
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
  bar.appendChild(make('b', '', `🎯 聚焦 ${readFocusDepth()} 层`));
  bar.appendChild(make('span', '', `根：${shortTopic(root.topic, 20)} · 显示 ${state.filter?.size || 0} 个节点 · ${state.rerootOnClick ? '点其它节点会换根' : '点其它节点只看详情'}`));
  // 换根默认关闭：点其它节点只查看详情，勾选后才以新节点为根重算链条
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
  state.filter = state.focusMode ? computeFocusSet() : null;
  updateFocusButtons();
  renderModeBar();
  renderStats();
  kick(0);
  if (fit) fitView();
}

function enterFocus(rootKey) {
  const key = rootKey || state.selectedKey;
  const node = key ? state.byKey.get(key) : null;
  if (!node) {
    toast('先在画布上选中一个节点，再点「聚焦」');
    return;
  }
  if (state.linkFrom) cancelLinkMode();
  if (state.hiddenMaps.has(node.mapId)) {
    state.hiddenMaps.delete(node.mapId);
    renderLegend();
  }
  if (state.selectedKey !== key) {
    state.selectedKey = key;
    els.app.classList.toggle('has-sel', true);
    renderDetail();
    refreshPreview();
  }
  state.focusMode = 'hops';
  state.focusRoot = key;
  applyFocusFilter({ fit: true });
  const count = state.filter?.size || 0;
  toast(`🎯 已聚焦：${shortTopic(node.topic, 14)} 沿知识链接 ${readFocusDepth()} 层 · 显示 ${count} 个节点（Esc 退出；点其它节点只看详情，勾选「允许点选换根」才会换根）`, 4200);
}

function exitFocus(showToast = false) {
  if (!state.focusMode) return;
  state.focusMode = null;
  state.focusRoot = null;
  state.filter = null;
  updateFocusButtons();
  renderModeBar();
  renderStats();
  kick(0);
  fitView();
  if (showToast) toast('已退出聚焦，显示全部神经元');
}

function recomputeMatches() {
  const q = state.search.trim().toLowerCase();
  if (!q) {
    state.matches = null;
    return;
  }
  const terms = q.split(/\s+/).filter(Boolean);
  const hit = new Set();
  for (const n of state.nodes) {
    const tags = Array.isArray(n.tags) ? n.tags.join(' ') : '';
    const hay = `${n.topic || ''}\n${n.note || ''}\n${tags}\n${n.mapTitle || ''}`.toLowerCase();
    if (terms.every((t) => hay.includes(t))) hit.add(n.id);
  }
  state.matches = hit;
}

// ---------------- 渲染：图例 / 统计 / 详情 ----------------
function renderLegend() {
  els.legend.innerHTML = '';
  // 文件星图里每个圆点就是一个文件（图例没有意义，且几百个文件会把角落撑爆）
  els.legend.classList.toggle('hidden', state.data?.scope === 'maps');
  if (state.data?.scope === 'maps') return;
  for (const m of state.data?.maps || []) {
    const color = state.mapColor.get(m.id) || COLORS[0];
    const item = make('button', 'gl-item' + (state.hiddenMaps.has(m.id) ? ' off' : ''));
    item.type = 'button';
    item.title = state.hiddenMaps.has(m.id) ? '点击显示这张 Neuron' : '点击隐藏这张 Neuron';
    const dot = make('i');
    dot.style.background = color;
    item.appendChild(dot);
    item.appendChild(make('span', '', m.title));
    item.appendChild(make('em', '', String(m.nodeCount)));
    item.addEventListener('click', () => {
      if (state.hiddenMaps.has(m.id)) state.hiddenMaps.delete(m.id);
      else state.hiddenMaps.add(m.id);
      renderLegend();
      renderStats();
      kick(0.25);
    });
    els.legend.appendChild(item);
  }
}

function renderStats() {
  const c = state.data?.counts || { neurons: 0, knowledgeLinks: 0, treeLinks: 0 };
  const visible = visibleNodes().length;
  let text;
  if (state.data?.scope === 'maps') {
    text = `文件星图：${c.maps ?? visible} 个文件 · ${c.mapLinks ?? 0} 组跨文件知识链接（共 ${c.knowledgeLinks ?? 0} 次跳转；不展开文件内部节点）`;
    if (visible !== (c.maps ?? visible)) text += ` · 当前显示 ${visible}`;
  } else {
    text = `${c.neurons} 个神经元 · ${c.knowledgeLinks} 条知识链接 · ${c.treeLinks} 条层级连线`;
    if (c.totalNodes && c.totalNodes > c.neurons) text += ` · 当前文件共 ${c.totalNodes} 个节点，显示根起 ${c.depth ?? state.rootDepth} 层`;
    if (state.focusMode) text += ` · 🎯 聚焦 ${readFocusDepth()} 层`;
    if (visible !== c.neurons) text += ` · 当前显示 ${visible}`;
  }
  if (state.matches) text += ` · 匹配 ${state.matches.size}`;
  els.stats.textContent = text;
}

function relatedNodes(key) {
  const adj = state.linkAdj.get(key);
  const out = [];
  const seen = new Set();
  for (const k of adj?.out || []) {
    const n = state.byKey.get(k);
    if (!n || seen.has(k)) continue;
    seen.add(k);
    const both = adj?.in?.has(k);
    out.push({ dir: both ? '⇄' : '→', node: n });
  }
  for (const k of adj?.in || []) {
    if (seen.has(k)) continue;
    seen.add(k);
    const n = state.byKey.get(k);
    if (n) out.push({ dir: '←', node: n });
  }
  return out;
}

function setSelected(key, { center = false, zoom = null, keepLink = false } = {}) {
  if (key && !state.byKey.has(key)) key = null;
  if (state.linkFrom && !keepLink && key !== state.linkFrom) {
    state.linkFrom = null;
    renderLinkBar();
  }
  state.selectedKey = key;
  els.app.classList.toggle('has-sel', Boolean(key));
  renderDetail();
  refreshPreview();
  if (key) {
    fitSideIfOverlay();
    if (center) centerOn(key, zoom);
    // 聚焦模式：只有勾选了「允许点选换根」才以新选中的节点为根重算；默认只查看详情，视图不动
    if (state.focusMode && state.rerootOnClick && key !== state.focusRoot) {
      state.focusRoot = key;
      applyFocusFilter({ fit: true });
    }
  }
  kick(0);
}

// ---------------- 右侧下方：节点内容预览（始终显示选中的节点，样式复刻画布里的节点） ----------------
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
  return rec;
}

// 富文本 runs：只有拼接后与 topic 完全一致才使用（与主视图 validRichForNode 同一判断）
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

// 复刻画布节点（.me-tpc）：图片在上文字在下、换行保留、富文本加粗 / 颜色、附件芯片
// interactive=true（右侧预览）时：单击 = 内置查看 / 播放；Shift+单击 = 用系统默认程序打开（本地附件）/ 浏览器打开（网页）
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
        span.style.color = 'var(--accent)';
        span.style.textDecoration = 'underline';
      }
      text.appendChild(span);
    }
  } else {
    text.textContent = String(full.topic ?? '');
  }
  card.appendChild(text);

  const media = mediaList;
  if (media.length) {
    const box = make('div', 'np-media');
    for (const item of media) {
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
        const a = make('a', 'np-chip np-link', '▶ ' + (item.title || item.url));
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
        const ico = item.kind === 'pdf' ? '📕' : item.kind === 'markdown' || item.kind === 'txt' ? '📝' : '📄';
        const a = make('a', 'np-chip', `${ico} ${name}`);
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

function refreshPreview() {
  clearTimeout(state.previewTimer);
  if (!els.preview) return;
  const key = state.selectedKey;
  if (!key || !state.byKey.has(key)) {
    hidePreview();
    return;
  }
  renderPreview(key);
}

async function renderPreview(key) {
  if (!els.preview) return;
  const token = ++state.previewToken;
  const node = state.byKey.get(key);
  if (!node || key !== state.selectedKey) {
    hidePreview();
    return;
  }
  els.preview.classList.remove('hidden');
  els.preview.innerHTML = '';
  if (node.kind === 'map') {
    const head0 = make('div', 'gp-head');
    head0.appendChild(make('span', '', '文件信息'));
    head0.appendChild(make('em', '', node.folder || '未分类'));
    els.preview.appendChild(head0);
    const card0 = make('div', 'gp-card');
    card0.appendChild(make('div', 'np-text', node.topic || ''));
    card0.appendChild(make('div', 'gp-empty', `${node.nodeCount || 0} 个节点 · 与 ${relatedNodes(key).length} 个文件有知识链接`));
    els.preview.appendChild(card0);
    const open0 = make('button', 'gp-open', '打开这个文件 ↗');
    open0.type = 'button';
    open0.addEventListener('click', () => openMapInMain(node));
    els.preview.appendChild(open0);
    return;
  }
  const head = make('div', 'gp-head');
  head.appendChild(make('span', '', '节点内容预览'));
  head.appendChild(make('em', '', node.mapTitle || ''));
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
    const hasMedia = Array.isArray(full.media) && full.media.length > 0;
    if (!note && !tags.length && !full.image?.url && !hasMedia && !String(full.topic || '').trim()) {
      card.appendChild(make('div', 'gp-empty', '这个节点是空的；双击节点可在新窗口打开完整脑图。'));
    }
    const open = make('button', 'gp-open', '在新窗口打开完整内容 ↗');
    open.type = 'button';
    open.addEventListener('click', () => openRefForNode(node));
    els.preview.appendChild(open);
  } catch (err) {
    if (token !== state.previewToken) return;
    card.innerHTML = '';
    card.appendChild(make('div', 'gp-empty', '预览加载失败：' + (err.message || err)));
  }
}

// ---------------- 鼠标跟随预览：悬停节点时在鼠标右下角显示较大的内容卡 ----------------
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
    // 右边放不下：翻到鼠标左边；左边也放不下就贴右边
    const left = sx - w - gap;
    x = left >= 6 ? left : maxX;
  }
  if (y > maxY) {
    // 下边放不下：翻到鼠标上方；上方也放不下就贴底边
    const up = sy - h - gap;
    y = up >= 6 ? up : maxY;
  }
  x = clamp(x, 6, Math.max(6, state.cssW - w - 6));
  y = clamp(y, 6, Math.max(6, state.cssH - h - 6));
  el.style.left = Math.round(x) + 'px';
  el.style.top = Math.round(y) + 'px';
}

async function showHoverCard(key) {
  if (!els.hover) return;
  const node = state.byKey.get(key);
  if (!node || node.kind === 'map') {
    hideHoverCard();
    return;
  }
  const token = ++state.hoverToken;
  els.hover.classList.remove('hidden');
  els.hover.innerHTML = '';
  const head = make('div', 'gh-head');
  head.appendChild(make('span', 'gh-map', node.mapTitle || ''));
  head.appendChild(make('em', 'gh-hint', '节点预览 · 单击看详情 · 双击新窗口 · 右键菜单'));
  els.hover.appendChild(head);
  const body = make('div', 'gh-body');
  els.hover.appendChild(body);
  // 先用索引里的标题占位，完整内容（图片 / 富文本 / 附件）读取后替换
  const quick = make('div', 'np-node');
  quick.appendChild(make('div', 'np-text', node.topic || '（空主题）'));
  body.appendChild(quick);
  positionHoverCard(state.hoverSx, state.hoverSy);
  try {
    const rec = await fetchFullMap(node.mapId);
    if (token !== state.hoverToken || state.hoverKey !== key || state.linkFrom) return;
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
  } catch {
    /* 保留占位摘要 */
  }
}

function fitSideIfOverlay() {
  // 窄窗格 / 嵌入模式下详情是浮层，靠右会盖住中心点，选中时把该节点平移到左侧可见区
  if (!isOverlaySide()) return;
  const key = state.selectedKey;
  const node = state.byKey.get(key);
  if (!node) return;
  const sideW = Math.min(280, state.cssW * 0.84);
  const cx = state.tr.x + node.x * state.tr.k;
  const targetCx = (state.cssW - sideW) / 2;
  state.tr.x += targetCx - cx;
  kick(0);
}

function isOverlaySide() {
  return document.body.classList.contains('narrow');
}

function renderMapDetail(node) {
  const color = state.mapColor.get(node.mapId) || COLORS[0];
  const head = make('div', 'gd-head');
  const dot = make('i');
  dot.style.background = color;
  head.appendChild(dot);
  head.appendChild(make('span', '', 'Neuron 文件'));
  const closeBtn = make('button', 'gd-close', '×');
  closeBtn.type = 'button';
  closeBtn.title = '取消选中';
  closeBtn.addEventListener('click', () => setSelected(null));
  head.appendChild(closeBtn);
  els.detail.appendChild(head);
  els.detail.appendChild(make('div', 'gd-topic', node.topic || '（未命名文件）'));
  const meta = make('div', 'gd-meta');
  meta.appendChild(make('span', '', `${node.nodeCount || 0} 个节点`));
  meta.appendChild(make('span', '', `${relatedNodes(node.id).length} 个相关文件`));
  if (node.folder) meta.appendChild(make('span', '', node.folder));
  els.detail.appendChild(meta);
  els.detail.appendChild(make('div', 'gd-note', '文件星图：每个圆点代表一个 Neuron 文件，连线表示文件之间存在知识链接（数字是跳转次数）。点圆点只看文件关系；要看文件内部的知识网络，打开文件后在顶栏点「网络图」，默认只画当前文件从根开始最多 6 层。'));
  const actions = make('div', 'gd-actions');
  const openBtn = make('button', 'btn primary', '打开这个文件');
  openBtn.type = 'button';
  openBtn.addEventListener('click', () => openMapInMain(node));
  actions.appendChild(openBtn);
  els.detail.appendChild(actions);
  const rel = relatedNodes(node.id);
  els.detail.appendChild(make('div', 'gd-section', `有链接的文件 ${rel.length ? '（点一下跳过去）' : ''}`));
  if (!rel.length) {
    els.detail.appendChild(make('div', 'gd-rel-empty', '这个文件暂时没有和其它文件建立节点级链接。'));
  } else {
    const list = make('div', 'gd-rel');
    for (const r of rel) {
      const row = make('div', 'gd-rel-row');
      row.appendChild(make('span', 'dir', r.dir));
      row.appendChild(make('span', 'txt', r.node.topic || '（未命名文件）'));
      row.appendChild(make('span', 'mp', `${r.node.nodeCount || 0} 节点`));
      row.addEventListener('click', () => setSelected(r.node.id, { center: true }));
      list.appendChild(row);
    }
    els.detail.appendChild(list);
  }
}

function renderDetail() {
  els.detail.innerHTML = '';
  const node = state.selectedKey ? state.byKey.get(state.selectedKey) : null;
  if (!node) {
    const box = make('div', 'gd-placeholder');
    box.appendChild(make('b', '', '这是你的 Neuron 网络'));
    box.appendChild(make('div', '', '每个圆点是一个神经元（节点），连线是它们之间的知识链接；颜色区分不同的 Neuron 文件。'));
    const ul = document.createElement('ul');
    for (const line of [
      '左键拖动圆点：手动摆位置',
      '按住鼠标中键拖动：平移画布；滚轮：缩放',
      '单击圆点：在这里看详情，下方预览这个节点的内容',
      '鼠标移到圆点上：鼠标右下角跟随显示这个节点的内容预览',
      '右侧预览里的图片 / 视频 / 文档：单击内置查看 · Shift+单击用系统默认程序打开',
      '右键圆点：打开节点菜单（主视图聚焦 / 新窗口打开 / 建链接 / 聚焦此节点）',
      '选中节点后点「链接到另一个节点」，再点目标圆点：直接建立双向知识链接',
      '顶栏「聚焦」：只看选中节点沿知识链接跳 N 层的链条网络（层数可调；状态条里可勾「允许点选换根」）',
      '按 F：聚焦选中的神经元（再按一次适配全部）',
      '双击圆点：在新窗口打开这条资料',
      '点左下角图例：显示 / 隐藏某张 Neuron',
    ]) ul.appendChild(make('li', '', line));
    box.appendChild(ul);
    els.detail.appendChild(box);
    return;
  }
  if (node.kind === 'map') {
    renderMapDetail(node);
    return;
  }
  const color = state.mapColor.get(node.mapId) || COLORS[0];
  const head = make('div', 'gd-head');
  const dot = make('i');
  dot.style.background = color;
  head.appendChild(dot);
  head.appendChild(make('span', '', node.mapTitle || ''));
  const closeBtn = make('button', 'gd-close', '×');
  closeBtn.type = 'button';
  closeBtn.title = '取消选中';
  closeBtn.addEventListener('click', () => setSelected(null));
  head.appendChild(closeBtn);
  els.detail.appendChild(head);

  const topic = make('div', 'gd-topic', node.topic || '（空主题）');
  els.detail.appendChild(topic);

  const rel = relatedNodes(node.id);
  const meta = make('div', 'gd-meta');
  meta.appendChild(make('span', '', `${rel.length} 条知识链接`));
  meta.appendChild(make('span', '', `总连接 ${node.degree || 0}`));
  if (node.mediaCount) meta.appendChild(make('span', '', `附件 ${node.mediaCount}`));
  els.detail.appendChild(meta);

  if (node.note) els.detail.appendChild(make('div', 'gd-note', node.note));
  if (Array.isArray(node.tags) && node.tags.length) {
    const tags = make('div', 'gd-tags');
    for (const t of node.tags) tags.appendChild(make('span', 'gd-tag', '#' + t));
    els.detail.appendChild(tags);
  }

  const actions = make('div', 'gd-actions');
  const host = getHost();
  const inLinkMode = state.linkFrom === node.id;

  // 主视图显示并聚焦：只让已打开的主视图跳到这个节点并聚焦，不新开窗口；只有找不到主视图窗口时才新开
  const openMain = make('button', 'btn primary', '在主视图显示并聚焦');
  openMain.type = 'button';
  openMain.title = '让已打开的主视图跳到这个节点并自动聚焦（等价按一次 F），不会打开新窗口；只有找不到主视图窗口时才新开';
  openMain.addEventListener('click', () => { showNodeInMainView(node); });
  actions.appendChild(openMain);

  // 建链接：当前节点作为源（→），再点画布上另一个节点作为目标
  const buildLink = make('button', 'btn' + (inLinkMode ? ' active' : ''), inLinkMode ? '✕ 取消建立链接' : '🔗 链接到另一个节点（双向）…');
  buildLink.type = 'button';
  buildLink.title = '先选当前节点，再点画布上的另一个节点作为目标，建立双向知识链接（两边出链都会出现对方，可互相跳转）';
  buildLink.addEventListener('click', () => {
    if (state.linkFrom === node.id) cancelLinkMode(true);
    else startLinkMode(node.id);
  });
  actions.appendChild(buildLink);

  if (host) {
    const linkBtn = make('button', 'btn', '🔗 链到宿主窗选中的节点');
    linkBtn.type = 'button';
    linkBtn.addEventListener('click', () => { linkNodeToHost(node); });
    actions.appendChild(linkBtn);
  }
  const openRef = make('button', 'btn', '↗ 在新窗口打开这条资料（也可双击节点）');
  openRef.type = 'button';
  openRef.addEventListener('click', () => openRefForNode(node));
  actions.appendChild(openRef);
  els.detail.appendChild(actions);
  if (inLinkMode) {
    els.detail.appendChild(make('div', 'gd-hint', `链接模式：点击画布上另一个节点，建立「${shortTopic(node.topic, 16)} ↔ 目标」的双向链接（两边出链都有对方）；按 Esc 取消。`));
  }

  els.detail.appendChild(make('div', 'gd-section', `知识连接 ${rel.length ? '（点一下跳过去）' : ''}`));
  if (!rel.length) {
    els.detail.appendChild(make('div', 'gd-rel-empty', '这个神经元还没有和其它节点建立链接。右键节点文字或右侧「添加跳转链接」可以挂链接。'));
  } else {
    const list = make('div', 'gd-rel');
    for (const r of rel) {
      const row = make('div', 'gd-rel-row');
      row.appendChild(make('span', 'dir', r.dir));
      row.title = r.dir === '⇄'
        ? '双向链接（互相指向，可双向跳转）'
        : r.dir === '→' ? '这个节点指向它' : '它指向这个节点';
      row.appendChild(make('span', 'txt', r.node.topic || '（空主题）'));
      row.appendChild(make('span', 'mp', r.node.mapTitle || ''));
      row.addEventListener('click', () => {
        if (state.hiddenMaps.has(r.node.mapId)) state.hiddenMaps.delete(r.node.mapId);
        setSelected(r.node.id, { center: true });
      });
      list.appendChild(row);
    }
    els.detail.appendChild(list);
  }
}

// ---------------- 力导向布局（自写轻量版，无第三方依赖） ----------------
function pairPass(a) {
  const nodes = visibleNodes();
  const repK = 3400 * a;
  const linkK = 0.028 * a;
  const treeK = 0.011 * a;
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    // 向中心轻轻收拢，避免簇越漂越远
    n.vx += -n.x * 0.0022 * a;
    n.vy += -n.y * 0.0022 * a;
    for (let j = i + 1; j < nodes.length; j++) {
      const m = nodes[j];
      let dx = m.x - n.x;
      let dy = m.y - n.y;
      let d2 = dx * dx + dy * dy;
      if (d2 < 0.01) {
        dx = (i - j) * 0.7 + 0.3;
        dy = (i + j) * 0.3 + 0.2;
        d2 = dx * dx + dy * dy;
      }
      if (d2 > 90000) continue; // 500px 外不再计算斥力
      const dist = Math.sqrt(d2);
      const f = Math.min(5.5, repK / d2);
      const ux = dx / dist;
      const uy = dy / dist;
      n.vx -= ux * f;
      n.vy -= uy * f;
      m.vx += ux * f;
      m.vy += uy * f;
      const minD = n.r + m.r + 16;
      if (dist < minD) {
        const push = (minD - dist) * 0.22;
        n.vx -= ux * push;
        n.vy -= uy * push;
        m.vx += ux * push;
        m.vy += uy * push;
      }
    }
  }
  const draggingKey = state.drag?.kind === 'node' ? state.drag.key : null;
  for (const e of state.edges) {
    if (e.kind === 'tree' && !state.showTree) continue;
    const s = state.byKey.get(e.source);
    const t = state.byKey.get(e.target);
    if (!s || !t || state.hiddenMaps.has(s.mapId) || state.hiddenMaps.has(t.mapId)) continue;
    if (state.filter && (!state.filter.has(e.source) || !state.filter.has(e.target))) continue;
    let dx = t.x - s.x;
    let dy = t.y - s.y;
    let dist = Math.sqrt(dx * dx + dy * dy);
    if (dist < 0.01) {
      dx = 0.5;
      dy = 0.5;
      dist = 0.7;
    }
    const desired = e.kind === 'tree' ? 54 : 104;
    const k = e.kind === 'tree' ? treeK : linkK;
    const f = (dist - desired) * k;
    const ux = dx / dist;
    const uy = dy / dist;
    if (s.id !== draggingKey) { s.vx += ux * f; s.vy += uy * f; }
    if (t.id !== draggingKey) { t.vx -= ux * f; t.vy -= uy * f; }
  }
  for (const n of nodes) {
    if (n.id === draggingKey) { n.vx = 0; n.vy = 0; continue; }
    n.vx *= 0.82;
    n.vy *= 0.82;
    const sp = Math.sqrt(n.vx * n.vx + n.vy * n.vy);
    if (sp > 18) { n.vx = (n.vx / sp) * 18; n.vy = (n.vy / sp) * 18; }
    n.x += n.vx;
    n.y += n.vy;
  }
}

function frame(ts) {
  const dt = state.lastTs ? Math.min(3, Math.max(0.4, (ts - state.lastTs) / 16.67)) : 1;
  state.lastTs = ts;
  if (state.simRunning) {
    const a = Math.max(state.alpha, 0.02);
    pairPass(a);
    state.alpha *= Math.pow(0.982, dt);
    if (state.alpha < 0.045 && state.drag?.kind !== 'node') {
      state.simRunning = false;
      state.alpha = 0;
    }
  }
  draw();
  if (state.simRunning) {
    state.rafId = requestAnimationFrame(frame);
  } else {
    state.rafId = 0;
    state.lastTs = 0;
    if (!state.fitted) {
      state.fitted = true;
      fitView();
    }
  }
}

function kick(alpha = 0) {
  if (alpha > 0) {
    state.alpha = Math.max(state.alpha, alpha);
    state.simRunning = true;
  }
  if (!state.rafId) state.rafId = requestAnimationFrame(frame);
}

// ---------------- 视口：坐标变换、缩放、适配 ----------------
function worldToScreen(x, y) {
  return { x: x * state.tr.k + state.tr.x, y: y * state.tr.k + state.tr.y };
}

function screenToWorld(x, y) {
  return { x: (x - state.tr.x) / state.tr.k, y: (y - state.tr.y) / state.tr.k };
}

function fitView() {
  resizeCanvas();
  const nodes = visibleNodes();
  if (!nodes.length) {
    state.tr = { x: state.cssW / 2, y: state.cssH / 2, k: 1 };
    kick(0);
    return;
  }
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const n of nodes) {
    minX = Math.min(minX, n.x);
    maxX = Math.max(maxX, n.x);
    minY = Math.min(minY, n.y);
    maxY = Math.max(maxY, n.y);
  }
  const pad = 46;
  const w = state.cssW - pad * 2;
  const h = state.cssH - pad * 2 - 26;
  const spanX = Math.max(60, maxX - minX);
  const spanY = Math.max(60, maxY - minY);
  const k = clamp(Math.min(w / spanX, h / spanY), 0.25, 1.35);
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  state.tr = { k, x: state.cssW / 2 - cx * k, y: state.cssH / 2 - cy * k };
  kick(0);
}

function centerOn(key, zoom = null) {
  const n = state.byKey.get(key);
  if (!n) return;
  if (zoom) state.tr.k = clamp(zoom, 0.25, 3);
  const sideW = isOverlaySide() ? 0 : (els.side && els.side.offsetParent !== null ? els.side.getBoundingClientRect().width : 0);
  const viewW = Math.max(120, state.cssW - sideW);
  state.tr.x = viewW / 2 - n.x * state.tr.k;
  state.tr.y = state.cssH / 2 - n.y * state.tr.k;
  kick(0);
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

// ---------------- 绘制 ----------------
function draw() {
  resizeCanvas();
  const ctx = els.canvas.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  const w = state.cssW;
  const h = state.cssH;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  // 淡淡的点阵背景，放大时像神经网络的培养皿
  const k = state.tr.k;
  const gridStep = 42 * k;
  if (gridStep > 14) {
    ctx.fillStyle = 'rgba(148, 163, 184, .16)';
    const ox = ((state.tr.x % gridStep) + gridStep) % gridStep;
    const oy = ((state.tr.y % gridStep) + gridStep) % gridStep;
    for (let x = ox; x < w; x += gridStep) {
      for (let y = oy; y < h; y += gridStep) ctx.fillRect(x - 0.6, y - 0.6, 1.2, 1.2);
    }
  }

  const focusKey = state.selectedKey || state.hoverKey;
  let around = null; // 选中 / 悬停时相关的节点集合
  if (focusKey && state.byKey.has(focusKey)) {
    around = new Set([focusKey]);
    for (const e of state.edges) {
      if (e.source === focusKey) around.add(e.target);
      else if (e.target === focusKey) around.add(e.source);
    }
  }
  const matches = state.matches;

  // ---- 边 ----
  const linkSrcNode = state.linkFrom ? state.byKey.get(state.linkFrom) : null;
  const linkHoverNode = linkSrcNode && state.hoverKey && state.hoverKey !== state.linkFrom ? state.byKey.get(state.hoverKey) : null;
  if (linkSrcNode && linkHoverNode && !state.hiddenMaps.has(linkHoverNode.mapId) && !state.hiddenMaps.has(linkSrcNode.mapId)
    && (!state.filter || (state.filter.has(linkSrcNode.id) && state.filter.has(linkHoverNode.id)))) {
    const a = worldToScreen(linkSrcNode.x, linkSrcNode.y);
    const b = worldToScreen(linkHoverNode.x, linkHoverNode.y);
    ctx.save();
    ctx.strokeStyle = 'rgba(245, 158, 11, .92)';
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 5]);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
    ctx.restore();
  }
  for (const e of state.edges) {
    if (e.kind === 'tree' && !state.showTree) continue;
    const s = state.byKey.get(e.source);
    const t = state.byKey.get(e.target);
    if (!s || !t) continue;
    if (state.hiddenMaps.has(s.mapId) || state.hiddenMaps.has(t.mapId)) continue;
    if (state.filter && (!state.filter.has(e.source) || !state.filter.has(e.target))) continue;
    const a = worldToScreen(s.x, s.y);
    const b = worldToScreen(t.x, t.y);
    const connected = focusKey && (e.source === focusKey || e.target === focusKey);
    let alpha = 1;
    if (focusKey && !state.filter && !connected) alpha = 0.12;
    else if (matches && !matches.has(s.id) && !matches.has(t.id)) alpha = 0.12;
    ctx.save();
    if (e.kind === 'tree') {
      ctx.strokeStyle = `rgba(125, 137, 153, ${(connected ? 0.55 : 0.26) * alpha})`;
      ctx.lineWidth = connected ? 1.4 : 1;
      ctx.setLineDash(connected ? [] : [3, 3]);
    } else {
      ctx.strokeStyle = `rgba(47, 111, 237, ${(connected ? 0.95 : 0.56) * alpha})`;
      ctx.lineWidth = connected ? 2.2 : 1.6;
    }
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
    ctx.restore();
    if (e.kind === 'link' && connected && k > 0.45) {
      // 知识链接画小箭头：单向画目标端；双向（⇄）两端都画
      const drawArrow = (from, to, radius) => {
        const dx = to.x - from.x;
        const dy = to.y - from.y;
        const len = Math.sqrt(dx * dx + dy * dy) || 1;
        const ux = dx / len;
        const uy = dy / len;
        const tipX = to.x - ux * (radius * k + 3);
        const tipY = to.y - uy * (radius * k + 3);
        const size = 6;
        ctx.beginPath();
        ctx.moveTo(tipX, tipY);
        ctx.lineTo(tipX - ux * size - uy * size * 0.55, tipY - uy * size + ux * size * 0.55);
        ctx.lineTo(tipX - ux * size + uy * size * 0.55, tipY - uy * size - ux * size * 0.55);
        ctx.closePath();
        ctx.fill();
      };
      ctx.fillStyle = `rgba(47, 111, 237, ${0.95 * alpha})`;
      drawArrow(a, b, t.r);
      if (e.bidirectional) drawArrow(b, a, s.r);
    }
  }

  // ---- 节点 ----
  // 节点少或放大后全部显示标签；缩小时只保留骨干节点 / 悬停 / 选中 / 搜索命中的标签，避免糊成一片
  const showAllLabels = state.nodes.length <= 70 || k >= 1.2;
  for (const n of state.nodes) {
    if (state.hiddenMaps.has(n.mapId)) continue;
    if (state.filter && !state.filter.has(n.id)) continue;
    const p = worldToScreen(n.x, n.y);
    if (p.x < -60 || p.x > w + 60 || p.y < -60 || p.y > h + 60) continue;
    let alpha = 1;
    let ring = null; // 外圈颜色
    if (focusKey && !state.filter) {
      if (n.id === focusKey) alpha = 1;
      else if (around?.has(n.id)) alpha = 1;
      else alpha = 0.18;
    }
    if (matches) {
      if (matches.has(n.id)) {
        alpha = 1;
        ring = '#f59e0b';
      } else if (!focusKey) alpha = 0.15;
    }
    if (state.linkFrom && (n.id === state.linkFrom || n.id === state.hoverKey)) alpha = 1;
    if (state.linkFrom && n.id === state.hoverKey && n.id !== state.linkFrom) ring = '#f59e0b';
    const r = Math.max(2.5, n.r * k);
    ctx.save();
    ctx.globalAlpha = alpha;
    if (n.id === state.selectedKey) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, r + 5, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(47, 111, 237, .18)';
      ctx.fill();
    }
    if (n.id === state.linkFrom) {
      // 建链接模式的源节点：虚线圈提示「正在从它出发」
      ctx.beginPath();
      ctx.arc(p.x, p.y, r + 8, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(245, 158, 11, .95)';
      ctx.lineWidth = 2.2;
      ctx.setLineDash([4, 3]);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    if (state.focusMode && state.focusRoot === n.id) {
      // 聚焦的根节点：琥珀色虚线圈（换根关闭时点其它节点只看详情，也能一眼认出根）
      ctx.beginPath();
      ctx.arc(p.x, p.y, r + 8, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(232, 129, 58, .95)';
      ctx.lineWidth = 2.2;
      ctx.setLineDash([4, 3]);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    // 神经元：实心圆 + 白边 + 内核亮点
    ctx.beginPath();
    ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
    ctx.fillStyle = n.color;
    ctx.fill();
    ctx.lineWidth = n.id === state.selectedKey ? 2.4 : 1.4;
    ctx.strokeStyle = n.id === state.selectedKey ? '#1d4ed8' : '#ffffff';
    ctx.stroke();
    if (r >= 4) {
      ctx.beginPath();
      ctx.arc(p.x - r * 0.28, p.y - r * 0.28, Math.max(0.8, r * 0.26), 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255, 255, 255, .55)';
      ctx.fill();
    }
    if (ring) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, r + 3.5, 0, Math.PI * 2);
      ctx.strokeStyle = ring;
      ctx.lineWidth = 2;
      ctx.stroke();
    }
    ctx.restore();

    const wantLabel = n.id === focusKey || n.id === state.selectedKey || matches?.has(n.id) || showAllLabels || (n.degree >= 4 && k >= 0.65) || (Boolean(state.linkFrom) && (n.id === state.linkFrom || n.id === state.hoverKey));
    if (wantLabel && k >= 0.42) {
      const label = n.topic.length > 14 ? n.topic.slice(0, 13) + '…' : n.topic;
      const fontSize = clamp(11.5 * Math.sqrt(k), 9, 14);
      ctx.save();
      ctx.globalAlpha = focusKey && !state.filter && !around?.has(n.id) ? 0.28 : alpha;
      ctx.font = `${n.id === state.selectedKey ? '600 ' : ''}${fontSize}px "Microsoft YaHei", "PingFang SC", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.lineWidth = 3.2;
      ctx.strokeStyle = 'rgba(251, 252, 253, .92)';
      ctx.strokeText(label, p.x, p.y + r + 3);
      ctx.fillStyle = n.id === state.selectedKey ? '#1d4ed8' : '#374151';
      ctx.fillText(label, p.x, p.y + r + 3);
      ctx.restore();
    }
  }
}

// ---------------- 命中检测 ----------------
function hitTest(sx, sy) {
  const nodes = visibleNodes();
  for (let i = nodes.length - 1; i >= 0; i--) {
    const n = nodes[i];
    const p = worldToScreen(n.x, n.y);
    const r = Math.max(5, n.r * state.tr.k + 4);
    const dx = sx - p.x;
    const dy = sy - p.y;
    if (dx * dx + dy * dy <= r * r) return n;
  }
  return null;
}

// ---------------- 交互 ----------------
function onPointerDown(e) {
  const isMouse = e.pointerType === 'mouse';
  hideHoverCard();
  // 鼠标中键：平移画布（与主窗口统一）
  if (isMouse && e.button === 1) {
    e.preventDefault();
    hideNodeMenu();
    hideTip();
    try { els.canvas.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    state.drag = { kind: 'pan', pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, trX: state.tr.x, trY: state.tr.y, moved: false };
    els.canvas.classList.add('dragging', 'panning');
    return;
  }
  if (isMouse && e.button !== 0) return;
  hideNodeMenu();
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
    hideTip();
    kick(0.15);
  } else if (!isMouse) {
    state.drag = { kind: 'pan', pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, trX: state.tr.x, trY: state.tr.y, moved: false };
    els.canvas.classList.add('dragging');
  } else {
    // 左键点空白：只用于取消选中；平移统一用鼠标中键
    state.drag = { kind: 'blank', pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, moved: false };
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
        setSelected(drag.key);
      }
      if (drag.moved) {
        const n = state.byKey.get(drag.key);
        if (n) {
          const w = screenToWorld(sx, sy);
          n.x = w.x + drag.offsetX;
          n.y = w.y + drag.offsetY;
          n.vx = 0;
          n.vy = 0;
          kick(0.28);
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
        kick(0);
      }
      return;
    }
    if (drag.kind === 'blank') {
      if (!drag.moved && Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) > 4) drag.moved = true;
      return;
    }
  }
  // 悬停
  const node = hitTest(sx, sy);
  const nextHover = node?.id || null;
  if (nextHover !== state.hoverKey) {
    state.hoverKey = nextHover;
    els.canvas.classList.toggle('on-node', Boolean(node));
    if (state.linkFrom) hideHoverCard();
    else if (nextHover) showHoverCard(nextHover);
    else hideHoverCard();
    kick(0);
  }
  if (state.linkFrom) {
    // 建链接模式：保留原来的小提示（提示点击目标 / 源节点）
    hideHoverCard();
    if (node) showTip(node, sx, sy);
    else hideTip();
  } else {
    hideTip();
    if (node) positionHoverCard(sx, sy);
    else hideHoverCard();
  }
}

function onPointerUp() {
  const drag = state.drag;
  state.drag = null;
  els.canvas.classList.remove('dragging', 'panning');
  if (!drag) return;
  if (drag.kind === 'node') {
    if (!drag.moved) {
      if (state.linkFrom) {
        if (drag.key === state.linkFrom) cancelLinkMode(true);
        else createLinkBetween(state.linkFrom, drag.key);
      } else {
        setSelected(drag.key);
      }
    } else {
      const n = state.byKey.get(drag.key);
      if (n) { n.vx = 0; n.vy = 0; }
      kick(0.32);
    }
  } else if (drag.kind === 'blank' && !drag.moved) {
    setSelected(null);
  }
}

// ---------------- 节点右键菜单 ----------------
function hideNodeMenu() {
  if (!els.nodeMenu) return;
  els.nodeMenu.classList.add('hidden');
  els.nodeMenu.innerHTML = '';
  state.menuKey = null;
}

function openNodeMenu(node, x, y) {
  if (!els.nodeMenu) return;
  closeGraphAssetMenu();
  els.nodeMenu.innerHTML = '';
  state.menuKey = node.id;
  const menu = els.nodeMenu;
  const addItem = (label, onClick, title = '') => {
    const btn = make('button', 'gn-item', label);
    btn.type = 'button';
    if (title) btn.title = title;
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      hideNodeMenu();
      onClick();
    });
    menu.appendChild(btn);
    return btn;
  };
  addItem('🎯 在主视图显示并聚焦', () => { showNodeInMainView(node); }, '让已打开的主视图跳到这个节点并聚焦，不新开窗口（仅找不到主视图时才新开）');
  addItem('🪟 在新窗口打开（双击节点也可）', () => openRefForNode(node), '在新的独立完整窗口中打开这个节点');
  const hopsOn = Boolean(state.focusMode);
  addItem(`🎯 聚焦此节点：沿知识链接 ${readFocusDepth()} 层`, () => enterFocus(node.id), '只显示从该节点沿知识链接跳转 N 层能到达的链条网络（层数在顶栏调整）');
  if (hopsOn) addItem('✕ 退出聚焦（恢复全部）', () => exitFocus(true), '回到显示全部神经元');
  const inLink = state.linkFrom === node.id;
  addItem(inLink ? '✕ 取消建立链接' : '🔗 链接到另一个节点（双向）…', () => {
    if (inLink) cancelLinkMode(true);
    else startLinkMode(node.id);
  }, '先选当前节点，再点另一个节点建立双向知识链接');
  if (getHost()) {
    addItem('🔗 链到宿主窗选中的节点', () => { linkNodeToHost(node); });
  }
  const rel = relatedNodes(node.id);
  menu.appendChild(make('div', 'gn-sep'));
  menu.appendChild(make('div', 'gn-label', `知识连接（${rel.length}）`));
  if (!rel.length) {
    const none = make('div', 'gn-label', '还没有知识连接');
    none.style.fontWeight = '400';
    menu.appendChild(none);
  } else {
    for (const r of rel) {
      const btn = make('button', 'gn-item');
      btn.type = 'button';
      btn.title = '在图中定位并选中这个节点';
      btn.appendChild(make('span', 'gn-rel-dir', r.dir));
      btn.appendChild(make('span', 'gn-rel-name', r.node.topic || '（空主题）'));
      btn.appendChild(make('span', 'gn-rel-mp', r.node.mapTitle || ''));
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        hideNodeMenu();
        if (state.hiddenMaps.has(r.node.mapId)) {
          state.hiddenMaps.delete(r.node.mapId);
          renderLegend();
          renderStats();
        }
        setSelected(r.node.id, { center: true });
      });
      menu.appendChild(btn);
    }
  }
  menu.classList.remove('hidden');
  const rect = menu.getBoundingClientRect();
  const left = Math.max(8, Math.min(x, window.innerWidth - rect.width - 8));
  const top = Math.max(8, Math.min(y, window.innerHeight - rect.height - 8));
  menu.style.left = Math.round(left) + 'px';
  menu.style.top = Math.round(top) + 'px';
}

function onCanvasContextMenu(e) {
  e.preventDefault();
  hideTip();
  hideHoverCard();
  const rect = els.canvas.getBoundingClientRect();
  const node = hitTest(e.clientX - rect.left, e.clientY - rect.top);
  if (!node) { hideNodeMenu(); return; }
  if (state.selectedKey !== node.id) setSelected(node.id, { keepLink: Boolean(state.linkFrom) });
  openNodeMenu(node, e.clientX, e.clientY);
}

function onDblClick(e) {
  hideNodeMenu();
  const rect = els.canvas.getBoundingClientRect();
  const node = hitTest(e.clientX - rect.left, e.clientY - rect.top);
  if (node) {
    // 节点双击：自动在新窗口打开这条资料
    setSelected(node.id);
    openRefForNode(node);
  }
}

function onWheel(e) {
  e.preventDefault();
  hideNodeMenu();
  const rect = els.canvas.getBoundingClientRect();
  const sx = e.clientX - rect.left;
  const sy = e.clientY - rect.top;
  const before = screenToWorld(sx, sy);
  const factor = Math.exp(-e.deltaY * 0.0012);
  const nextK = clamp(state.tr.k * factor, 0.18, 4.5);
  state.tr.k = nextK;
  state.tr.x = sx - before.x * nextK;
  state.tr.y = sy - before.y * nextK;
  hideTip();
  hideHoverCard();
  kick(0);
}

function showTip(node, sx, sy) {
  els.tip.innerHTML = '';
  els.tip.appendChild(document.createTextNode(node.topic.length > 42 ? node.topic.slice(0, 41) + '…' : node.topic));
  let hint = `${node.mapTitle} · ${relatedNodes(node.id).length} 条知识链接`;
  if (state.linkFrom) {
    if (state.linkFrom === node.id) hint = '链接源：点击另一个节点作为目标（Esc 取消）';
    else {
      const src = state.byKey.get(state.linkFrom);
      hint = `点击建立链接：${shortTopic(src?.topic, 12)} → ${shortTopic(node.topic, 12)}`;
    }
  }
  const small = make('small', '', hint);
  els.tip.appendChild(small);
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

function hideTip() {
  els.tip.classList.add('hidden');
}

// ---------------- 搜索 / 键盘 ----------------
function focusFirstMatch() {
  if (!state.matches || !state.matches.size) return;
  let best = null;
  let bestScore = -1;
  for (const n of state.nodes) {
    if (!state.matches.has(n.id) || state.hiddenMaps.has(n.mapId)) continue;
    if (state.filter && !state.filter.has(n.id)) continue;
    const score = (n.id === state.selectedKey ? 100 : 0) + relatedNodes(n.id).length * 2 + (n.topic.toLowerCase().includes(state.search.trim().toLowerCase()) ? 1 : 0);
    if (score > bestScore) { bestScore = score; best = n; }
  }
  if (best) setSelected(best.id, { center: true });
}

function bindEvents() {
  // Shift 按下状态：视频原生控件让出点击，保证 Shift+单击视频 = 用系统默认播放器打开
  const setShiftHeld = (on) => document.body.classList.toggle('shift-held', Boolean(on));
  window.addEventListener('keydown', (e) => { if (e.key === 'Shift') setShiftHeld(true); }, true);
  window.addEventListener('keyup', (e) => { if (e.key === 'Shift') setShiftHeld(false); }, true);
  window.addEventListener('blur', () => setShiftHeld(false));

  els.canvas.addEventListener('pointerdown', onPointerDown);
  els.canvas.addEventListener('pointermove', onPointerMove);
  els.canvas.addEventListener('pointerup', onPointerUp);
  els.canvas.addEventListener('pointercancel', onPointerUp);
  els.canvas.addEventListener('pointerleave', () => { if (!state.drag) { state.hoverKey = null; hideTip(); hideHoverCard(); kick(0); } });
  els.canvas.addEventListener('dblclick', onDblClick);
  els.canvas.addEventListener('contextmenu', onCanvasContextMenu);
  els.canvas.addEventListener('auxclick', (e) => { if (e.button === 1) e.preventDefault(); });
  els.canvas.addEventListener('mousedown', (e) => { if (e.button === 1) e.preventDefault(); });
  els.canvas.addEventListener('wheel', onWheel, { passive: false });
  document.addEventListener('mousedown', (e) => {
    if (!e.target.closest?.('#gNodeMenu')) hideNodeMenu();
    if (!e.target.closest?.('#gAssetMenu')) closeGraphAssetMenu();
  });
  els.assetMenu?.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); });

  els.search.addEventListener('input', () => {
    state.search = els.search.value || '';
    recomputeMatches();
    renderStats();
    kick(0);
  });
  // ---------- 预览卡片的内置灯箱 / 查看器：单击内置打开，Shift+单击用系统默认程序；头部按钮外部打开 ----------
  els.lbClose?.addEventListener('click', (e) => { e.stopPropagation(); closeGraphLightbox(); });
  els.lbOpen?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (state.lightboxSrc) openExternally(state.lightboxSrc, els.lbCaption.textContent || '图片');
  });
  els.lightbox?.addEventListener('click', (e) => {
    if (e.target === els.lightbox || e.target.id === 'gLbClose') { closeGraphLightbox(); return; }
    if (e.shiftKey && state.lightboxSrc) openExternally(state.lightboxSrc, els.lbCaption.textContent || '图片');
  });
  els.mediaModalClose?.addEventListener('click', closeGraphModal);
  els.mediaModalExternal?.addEventListener('click', () => {
    const item = state.mediaModalItem;
    if (!item) return;
    if (item.kind === 'url') window.open(item.url, '_blank', 'noopener');
    else openExternally(item.url, item.name || item.title || els.mediaModalTitle.textContent || '附件');
  });
  els.mediaModal?.addEventListener('mousedown', (e) => { if (e.target === els.mediaModal) closeGraphModal(); });

  els.search.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); focusFirstMatch(); }
    if (e.key === 'Escape') { els.search.value = ''; state.search = ''; recomputeMatches(); renderStats(); els.search.blur(); kick(0); }
  });
  els.tree.addEventListener('change', () => {
    state.showTree = els.tree.checked;
    kick(0.35);
  });
  // 聚焦层数：默认 2，范围 1–6，记住上次设置
  try {
    const saved = Number(localStorage.getItem('mindlink.graphFocusDepth'));
    if (Number.isFinite(saved) && saved >= 1 && saved <= 6) els.depth.value = String(Math.round(saved));
    state.rerootOnClick = localStorage.getItem('mindlink.graphReroot') === '1';
    // 当前文件网络图：从根最多递归几层（默认 / 上限 6），URL 显式带 depth 时以 URL 为准
    if (!PAGE_PARAMS.get('depth')) {
      const savedRootDepth = Number(localStorage.getItem('mindlink.graphRootDepth'));
      if (Number.isFinite(savedRootDepth) && savedRootDepth >= 1 && savedRootDepth <= 6) state.rootDepth = Math.round(savedRootDepth);
    }
  } catch { /* ignore */ }
  updateScopeControls();
  // 范围切换：当前文件 ⇄ 文件星图
  els.scope?.addEventListener('change', () => {
    const next = els.scope.value === 'map' && state.scopeMapId ? 'map' : 'maps';
    if (next === state.scope) return;
    state.scope = next;
    state.focusMode = null; state.focusRoot = null; state.filter = null;
    state.selectedKey = null; state.linkFrom = null;
    hidePreview(); hideHoverCard();
    els.app.classList.toggle('has-sel', false);
    updateScopeControls();
    syncScopeUrl();
    loadGraph({ notify: false });
    toast(next === 'map' ? `只看当前文件（根起最多 ${state.rootDepth} 层）` : '文件星图：只显示不同文件之间的知识链接');
  });
  // 从根递归层数（1–6，默认 6）：改后重新加载当前文件网络图
  els.rootDepth?.addEventListener('change', () => {
    const v = clamp(Math.round(Number(els.rootDepth.value) || 6), 1, 6);
    state.rootDepth = v;
    els.rootDepth.value = String(v);
    try { localStorage.setItem('mindlink.graphRootDepth', String(v)); } catch { /* ignore */ }
    if (state.scope === 'map') {
      state.selectedKey = null; state.focusMode = null; state.focusRoot = null; state.filter = null;
      hidePreview(); hideHoverCard();
      els.app.classList.toggle('has-sel', false);
      syncScopeUrl();
      loadGraph({ notify: false });
      toast(`当前文件网络图：从根最多 ${v} 层`);
    }
  });
  els.rootDepth?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); els.rootDepth.blur(); }
  });
  els.depth.addEventListener('change', () => {
    const v = readFocusDepth();
    els.depth.value = String(v);
    try { localStorage.setItem('mindlink.graphFocusDepth', String(v)); } catch { /* ignore */ }
    if (state.focusMode === 'hops') {
      applyFocusFilter({ fit: true });
      toast(`聚焦层数已改为 ${v} 层 · 显示 ${state.filter?.size || 0} 个节点`);
    }
  });
  els.depth.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); els.depth.blur(); }
  });
  els.focusBtn.addEventListener('click', () => {
    if (state.focusMode) { exitFocus(true); return; }
    enterFocus();
  });
  els.fit.addEventListener('click', () => fitView());
  els.refresh.addEventListener('click', () => loadGraph({ preserve: true, notify: true }));
  els.sideToggle.addEventListener('click', () => {
    // 窄窗格里详情靠「选中节点」呼出；这里引导用户先点一个圆点
    toast('点一个神经元查看详情');
  });

  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      els.search.focus();
      els.search.select();
      return;
    }
    if (!e.ctrlKey && !e.metaKey && !e.altKey && (e.key === 'f' || e.key === 'F')) {
      const ae = document.activeElement;
      if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA')) return;
      e.preventDefault();
      if (state.selectedKey) {
        centerOn(state.selectedKey, Math.max(1.25, state.tr.k));
        toast('已聚焦到选中的神经元');
      } else {
        fitView();
        toast('未选中神经元：已适配全部网络');
      }
      return;
    }
    if (e.key === 'Escape') {
      const ae = document.activeElement;
      if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA')) return;
      if (els.nodeMenu && !els.nodeMenu.classList.contains('hidden')) {
        hideNodeMenu();
        return;
      }
      if (els.assetMenu && !els.assetMenu.classList.contains('hidden')) { closeGraphAssetMenu(); return; }
      if (els.lightbox && !els.lightbox.classList.contains('hidden')) { closeGraphLightbox(); return; }
      if (els.mediaModal && !els.mediaModal.classList.contains('hidden')) { closeGraphModal(); return; }
      if (state.linkFrom) {
        cancelLinkMode(true);
        return;
      }
      if (state.focusMode) {
        exitFocus(true);
        return;
      }
      hideHoverCard();
      if (state.selectedKey) setSelected(null);
      else hideTip();
    }
  });

  let resizeTimer = null;
  window.addEventListener('resize', () => {
    resizeCanvas();
    updateNarrow();
    kick(0);
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (state.selectedKey) centerOn(state.selectedKey);
      else fitView();
    }, 180);
  });

  // 从主窗口切回这个窗口 / 窗格时自动同步最新内容（保留现有布局位置，不重置视野）
  let lastSync = 0;
  const syncIfStale = () => {
    if (Date.now() - lastSync < 4000) return;
    lastSync = Date.now();
    loadGraph({ preserve: true, silent: true }).catch(() => {});
  };
  window.addEventListener('focus', syncIfStale);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) syncIfStale(); });
}

function updateNarrow() {
  document.body.classList.toggle('narrow', window.innerWidth < 760);
}

// ---------------- 与唯一数据源实时同步：任一窗口改了 Neuron，网络图自动更新（保留现有布局位置） ----------------
function setupLiveSync() {
  if (typeof EventSource === 'undefined') return;
  let timer = null;
  const es = new EventSource('/api/events');
  es.onmessage = () => {
    clearTimeout(timer);
    timer = setTimeout(() => { loadGraph({ preserve: true, silent: true }).catch(() => {}); }, 450);
  };
  es.onerror = () => { /* 浏览器自动重连 */ };
}

// ---------------- 范围（当前文件 / 文件星图）与 URL 同步 ----------------
function updateScopeControls() {
  if (!els.scope) return;
  const mapOpt = els.scope.querySelector('option[value="map"]');
  if (mapOpt) mapOpt.disabled = !state.scopeMapId;
  els.scope.value = state.scope === 'map' && state.scopeMapId ? 'map' : 'maps';
  if (els.rootDepth) els.rootDepth.value = String(state.rootDepth);
  els.rootDepthWrap?.classList.toggle('hidden', !(state.scope === 'map' && state.scopeMapId));
  els.legend?.classList.toggle('hidden', state.data?.scope === 'maps');
}

function syncScopeUrl() {
  try {
    const p = new URLSearchParams();
    if (state.scope === 'map' && state.scopeMapId) {
      p.set('mapId', state.scopeMapId);
      p.set('depth', String(state.rootDepth));
    } else {
      p.set('scope', 'maps');
    }
    if (FOCUS_KEY) p.set('focus', FOCUS_KEY);
    history.replaceState(null, '', '/graph?' + p.toString());
  } catch { /* ignore */ }
}

// ---------------- 加载 / 刷新 ----------------
async function loadGraph({ preserve = false, notify = false, silent = false } = {}) {
  try {
    const params = new URLSearchParams();
    if (state.scope === 'map' && state.scopeMapId) {
      params.set('scope', 'map');
      params.set('mapId', state.scopeMapId);
      params.set('depth', String(state.rootDepth));
    } else {
      state.scope = 'maps';
      params.set('scope', 'maps');
    }
    const res = await fetch('/api/graph?' + params.toString());
    if (res.status === 404 && state.scope === 'map') {
      // 当前文件被删了：退回文件星图
      state.scope = 'maps';
      state.scopeMapId = null;
      updateScopeControls();
      syncScopeUrl();
      return loadGraph({ preserve: false, notify: false, silent: true });
    }
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    state.scope = data.scope === 'maps' ? 'maps' : 'map';
    state.scopeMapId = data.mapId || state.scopeMapId;
    updateScopeControls();
    syncScopeUrl();
    buildModel(data, { preserve });
    state.fitted = preserve ? true : false;
    if (!preserve) {
      // 首次：先把初始簇放到合适位置，再开始收敛
      resizeCanvas();
      state.tr = { x: state.cssW / 2, y: state.cssH / 2, k: 1 };
      kick(0.9);
      if (FOCUS_KEY && state.byKey.has(FOCUS_KEY)) {
        setTimeout(() => {
          setSelected(FOCUS_KEY, { center: true, zoom: 1.35 });
        }, 900);
      }
    } else {
      kick(0.45);
    }
    if (notify) toast(data.scope === 'maps'
      ? '已刷新：' + (data.counts?.maps ?? 0) + ' 个文件 · ' + (data.counts?.mapLinks ?? 0) + ' 组跨文件链接'
      : '已刷新：' + (data.counts?.neurons ?? 0) + ' 个神经元' + (data.truncated ? `（根起 ${data.depth} 层，共 ${data.totalNodes} 个节点）` : ''));
  } catch (err) {
    if (!silent) toast('读取 Neuron 网络失败：' + (err.message || err));
  }
}

function boot() {
  updateNarrow();
  bindEvents();
  updateScopeControls();
  loadGraph();
  setupLiveSync();
  // 供浏览器端测试与调试读取位置
  window.__neuronGraph = {
    get data() { return state.data; },
    get state() { return state; },
    select(key, opts) { setSelected(key, opts); },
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
