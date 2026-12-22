// Neuron 网络图：全部 Neuron 的节点 + 层级边 + 知识链接边，铺成一张可缩放、可拖动、可跳转的网络
const PAGE_PARAMS = new URLSearchParams(location.search);
const FOCUS_KEY = PAGE_PARAMS.get('focus') || '';
const COLORS = ['#2f6fed', '#e8813a', '#1f9d63', '#7c4dff', '#d93025', '#0e9aa7', '#b7791f', '#c2185b', '#5b8c5a', '#5f6b7a'];

const $ = (id) => document.getElementById(id);
const els = {
  app: $('graphApp'),
  canvas: $('gCanvas'),
  tip: $('gTip'),
  linkBar: $('gLinkBar'),
  legend: $('gLegend'),
  empty: $('gEmpty'),
  side: $('gSide'),
  detail: $('gDetail'),
  sideToggle: $('gSideToggle'),
  search: $('gSearch'),
  tree: $('gTree'),
  fit: $('gFit'),
  refresh: $('gRefresh'),
  stats: $('gStats'),
  toast: $('gToast'),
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
  tr: { x: 0, y: 0, k: 1 },
  cssW: 0,
  cssH: 0,
  alpha: 0,
  simRunning: false,
  rafId: 0,
  lastTs: 0,
  drag: null, // { kind:'pan'|'node', ... }
  fitted: false,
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
  const p = new URLSearchParams({ ref: '1', mapId: node.mapId, nodeId: node.nodeId });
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
  const p = new URLSearchParams({ mapId: node.mapId, nodeId: node.nodeId });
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
  recomputeMatches();
  renderLegend();
  renderStats();
  renderDetail();
  renderLinkBar();
  els.empty.classList.toggle('hidden', nodes.length > 0);
}

function visibleNodes() {
  const out = [];
  for (const n of state.nodes) {
    if (state.hiddenMaps.has(n.mapId)) continue;
    out.push(n);
  }
  return out;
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
  let text = `${c.neurons} 个神经元 · ${c.knowledgeLinks} 条知识链接 · ${c.treeLinks} 条层级连线`;
  if (visible !== c.neurons) text += ` · 当前显示 ${visible}`;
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
  if (key) {
    fitSideIfOverlay();
    if (center) centerOn(key, zoom);
  }
  kick(0);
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

function renderDetail() {
  els.detail.innerHTML = '';
  const node = state.selectedKey ? state.byKey.get(state.selectedKey) : null;
  if (!node) {
    const box = make('div', 'gd-placeholder');
    box.appendChild(make('b', '', '这是你的 Neuron 网络'));
    box.appendChild(make('div', '', '每个圆点是一个神经元（节点），连线是它们之间的知识链接；颜色区分不同的 Neuron 文件。'));
    const ul = document.createElement('ul');
    for (const line of [
      '拖动圆点：手动摆位置',
      '拖空白 / 滚轮：平移与缩放',
      '单击圆点：在这里看详情与连接',
      '选中节点后点「链接到另一个节点」，再点目标圆点：直接建立双向知识链接（两边出链都有对方）',
      '按 F：聚焦选中的神经元（再按一次适配全部）',
      '双击圆点：在新参考窗打开这条资料',
      '点左下角图例：显示 / 隐藏某张 Neuron',
    ]) ul.appendChild(make('li', '', line));
    box.appendChild(ul);
    els.detail.appendChild(box);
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

  // 主视图显示并聚焦：有宿主窗口（从主窗口「网络图」打开）→ 让主窗口跳转并聚焦；否则新开主视图窗口直达聚焦
  const openMain = make('button', 'btn primary', host ? '在主视图显示并聚焦' : '在主视图显示（新窗口）');
  openMain.type = 'button';
  openMain.title = '主视图跳到这个节点并自动聚焦（等价按一次 F）';
  openMain.addEventListener('click', async () => {
    if (host) {
      try {
        const res = await host.openNode({ mapId: node.mapId, nodeId: node.nodeId });
        if (res && res.ok === false) {
          toast(res.error || '主视图打开失败');
          return;
        }
        try { host.focus?.(); } catch { /* ignore */ }
        toast('主视图已跳到并聚焦这个节点');
      } catch (err) {
        toast('主视图打开失败：' + (err.message || err));
      }
    } else {
      const win = openMainForNode(node);
      if (win) toast('已在新主视图窗口打开并聚焦这个节点');
    }
  });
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
    linkBtn.addEventListener('click', async () => {
      try {
        const res = await host.addLink({ mapId: node.mapId, nodeId: node.nodeId, topic: node.topic });
        if (res?.ok) {
          toast(res.created === false ? '宿主窗口选中的节点已经和它双向链接了' : '已建立双向链接：宿主窗口选中的节点 ↔ 当前节点');
          loadGraph({ preserve: true, silent: true }).catch(() => {});
        } else toast(res?.error || '链接失败');
      } catch (err) {
        toast('链接失败：' + (err.message || err));
      }
    });
    actions.appendChild(linkBtn);
  }
  const openRef = make('button', 'btn', '↗ 在新参考窗打开这条资料');
  openRef.type = 'button';
  openRef.addEventListener('click', () => openRefForNode(node));
  actions.appendChild(openRef);
  els.detail.appendChild(actions);
  if (inLinkMode) {
    els.detail.appendChild(make('div', 'gd-hint', `链接模式：点击画布上另一个节点，建立「${shortTopic(node.topic, 16)} ↔ 目标」的双向链接（两边出链都有对方）；按 Esc 取消。`));
  } else if (!host) {
    els.detail.appendChild(make('div', 'gd-hint', '当前网络图是独立打开的：点「在主视图显示」会新开一个主视图窗口并聚焦这个节点。'));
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
  if (linkSrcNode && linkHoverNode && !state.hiddenMaps.has(linkHoverNode.mapId) && !state.hiddenMaps.has(linkSrcNode.mapId)) {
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
    const a = worldToScreen(s.x, s.y);
    const b = worldToScreen(t.x, t.y);
    const connected = focusKey && (e.source === focusKey || e.target === focusKey);
    let alpha = 1;
    if (focusKey && !connected) alpha = 0.12;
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
    const p = worldToScreen(n.x, n.y);
    if (p.x < -60 || p.x > w + 60 || p.y < -60 || p.y > h + 60) continue;
    let alpha = 1;
    let ring = null; // 外圈颜色
    if (focusKey) {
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
      ctx.globalAlpha = focusKey && !around?.has(n.id) ? 0.28 : alpha;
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
  if (e.button !== 0 && e.pointerType === 'mouse') return;
  els.canvas.setPointerCapture(e.pointerId);
  const rect = els.canvas.getBoundingClientRect();
  const sx = e.clientX - rect.left;
  const sy = e.clientY - rect.top;
  const node = hitTest(sx, sy);
  if (node) {
    state.drag = {
      kind: 'node',
      key: node.id,
      startX: e.clientX,
      startY: e.clientY,
      moved: false,
      offsetX: node.x - (sx - state.tr.x) / state.tr.k,
      offsetY: node.y - (sy - state.tr.y) / state.tr.k,
    };
    els.canvas.classList.add('dragging');
    hideTip();
    kick(0.15);
  } else {
    state.drag = { kind: 'pan', startX: e.clientX, startY: e.clientY, trX: state.tr.x, trY: state.tr.y, moved: false };
    els.canvas.classList.add('dragging');
  }
}

function onPointerMove(e) {
  const rect = els.canvas.getBoundingClientRect();
  const sx = e.clientX - rect.left;
  const sy = e.clientY - rect.top;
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
  }
  // 悬停
  const node = hitTest(sx, sy);
  const nextHover = node?.id || null;
  if (nextHover !== state.hoverKey) {
    state.hoverKey = nextHover;
    els.canvas.classList.toggle('on-node', Boolean(node));
    kick(0);
  }
  if (node) showTip(node, sx, sy);
  else hideTip();
}

function onPointerUp() {
  const drag = state.drag;
  state.drag = null;
  els.canvas.classList.remove('dragging');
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
  }
}

function onDblClick(e) {
  const rect = els.canvas.getBoundingClientRect();
  const node = hitTest(e.clientX - rect.left, e.clientY - rect.top);
  if (node) {
    setSelected(node.id);
    openRefForNode(node);
  }
}

function onWheel(e) {
  e.preventDefault();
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
    const score = (n.id === state.selectedKey ? 100 : 0) + relatedNodes(n.id).length * 2 + (n.topic.toLowerCase().includes(state.search.trim().toLowerCase()) ? 1 : 0);
    if (score > bestScore) { bestScore = score; best = n; }
  }
  if (best) setSelected(best.id, { center: true });
}

function bindEvents() {
  els.canvas.addEventListener('pointerdown', onPointerDown);
  els.canvas.addEventListener('pointermove', onPointerMove);
  els.canvas.addEventListener('pointerup', onPointerUp);
  els.canvas.addEventListener('pointercancel', onPointerUp);
  els.canvas.addEventListener('pointerleave', () => { if (!state.drag) { state.hoverKey = null; hideTip(); kick(0); } });
  els.canvas.addEventListener('dblclick', onDblClick);
  els.canvas.addEventListener('wheel', onWheel, { passive: false });

  els.search.addEventListener('input', () => {
    state.search = els.search.value || '';
    recomputeMatches();
    renderStats();
    kick(0);
  });
  els.search.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); focusFirstMatch(); }
    if (e.key === 'Escape') { els.search.value = ''; state.search = ''; recomputeMatches(); renderStats(); els.search.blur(); kick(0); }
  });
  els.tree.addEventListener('change', () => {
    state.showTree = els.tree.checked;
    kick(0.35);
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
      if (state.linkFrom) {
        cancelLinkMode(true);
        return;
      }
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

// ---------------- 加载 / 刷新 ----------------
async function loadGraph({ preserve = false, notify = false, silent = false } = {}) {
  try {
    const res = await fetch('/api/graph');
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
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
    if (notify) toast('已刷新：' + ((data.counts?.neurons ?? 0)) + ' 个神经元');
  } catch (err) {
    if (!silent) toast('读取 Neuron 网络失败：' + (err.message || err));
  }
}

function boot() {
  updateNarrow();
  bindEvents();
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
