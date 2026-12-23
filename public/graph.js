// Neuron 网络图：由粗到细、按需展开（领域总览 → 文件夹 → 文件；当前文件 → 关联文件 → 对应神经元；当前文件 → 章节结构 + 🏷 标记分组）
// 设计目标：不再一次铺开整库所有节点。默认只画 17 个领域 / 当前文件的十几个关联文件 / 章节树的前两层，
// 标签始终可读；点击气泡才展开下一层，打 🏷 标记的节点与其全部子节点始终合并成一个节点显示。

const PAGE = new URLSearchParams(location.search);
const INIT_MAP_ID = PAGE.get('mapId') || '';
const INIT_SCOPE = (() => {
  const s = PAGE.get('scope');
  if (s === 'outline' && INIT_MAP_ID) return 'outline';
  if (s === 'domains' || s === 'maps') return 'domains';
  if (s === 'file' || s === 'map' || s === 'outline') return INIT_MAP_ID ? 'file' : 'domains';
  return INIT_MAP_ID ? 'file' : 'domains';
})();

// 17 个领域用固定色板（按领域顺序：文件数从多到少）；同一领域的文件夹 / 文件继承同一种颜色
const DOMAIN_COLORS = [
  '#2f6fed', '#e8813a', '#1f9d63', '#7c4dff', '#d93025', '#0e9aa7', '#b7791f', '#c2185b',
  '#5b8c5a', '#5f6b7a', '#0b7285', '#9c36b5', '#2b8a3e', '#e67700', '#1971c2', '#c2255c', '#495057',
];
const MARK_COLOR = '#d97706';
const RELATED_DIRECT_MAX = 20; // 关联文件超过 20 个才按文件夹归组（真实库里只有 17 个枢纽文件会触发）
const DOMAIN_DIRECT_MAX = 12;  // 领域内文件 ≤ 12 个时展开直接显示文件，否则按一级文件夹归组
const OUTLINE_AUTO_MAX = 36;   // 章节结构首次加载自动展开到大约这么多项，超过就留给用户点开
const SEARCH_LIMIT = 30;
const FONT = '"Microsoft YaHei", "PingFang SC", "Noto Sans SC", system-ui, sans-serif';

const $ = (id) => document.getElementById(id);
const els = {
  app: $('graphApp'),
  canvas: $('gCanvas'),
  tip: $('gTip'),
  empty: $('gEmpty'),
  side: $('gSide'),
  detail: $('gDetail'),
  sideToggle: $('gSideToggle'),
  search: $('gSearch'),
  scope: $('gScope'),
  back: $('gBack'),
  fit: $('gFit'),
  refresh: $('gRefresh'),
  stats: $('gStats'),
  nodeMenu: $('gNodeMenu'),
  toast: $('gToast'),
};

const state = {
  scope: INIT_SCOPE, // 'file' | 'outline' | 'domains'
  mapId: INIT_MAP_ID || null, // 当前文件（关联网络 / 章节结构）的中心文件
  lastFileMapId: INIT_MAP_ID || null,
  data: null,
  mapsById: new Map(),
  domainsByKey: new Map(),
  domainGroups: new Map(), // domainKey -> [{key,label,full,files,fileCount,nodeCount}]
  relIndex: new Map(), // mapId -> Map(otherId -> {mapId,out,in,strength})
  outlineIndex: new Map(), // outline nodeId -> {raw,parentId,depth,order,hasChildren,oKind,label}
  outlineList: [],
  // 视图
  nodes: [],
  byKey: new Map(),
  edges: [], // 聚合后的可见连线 {source,target,weight,out,back}
  membership: [], // 领域 / 分支 → 子节点（包含关系，虚线）
  containerOf: new Map(), // mapId -> 当前可见的容器节点 id
  expandedDomains: new Set(),
  expandedOutline: new Set(),
  pos: new Map(), // 手动拖动过的节点位置 key -> {x,y}
  // 交互
  selectedKey: null,
  hoverKey: null,
  search: '',
  searchHits: null,
  matches: null, // Set(节点 id)
  matchContainers: null, // Set(可见容器节点 id)
  tr: { x: 0, y: 0, k: 1 },
  cssW: 0,
  cssH: 0,
  drag: null,
  hoverSx: 0,
  hoverSy: 0,
  navBack: [],
  pairToken: 0,
  pairCache: new Map(),
  menuKey: null,
};

// ---------------- 小工具 ----------------
function make(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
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

let toastTimer = null;
function toast(message, ms = 2600) {
  if (!els.toast) return;
  els.toast.textContent = message;
  els.toast.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.add('hidden'), ms);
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

// 没有宿主窗口（网络图是独立打开的）时：新开一个主视图窗口并直达这个文件 / 节点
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

// ---------------- 数据索引 ----------------
function indexData(data) {
  state.mapsById = new Map();
  state.domainsByKey = new Map();
  state.domainGroups = new Map();
  state.relIndex = new Map();
  state.outlineIndex = new Map();
  state.outlineList = [];
  if (!data) return;
  if (data.scope === 'domains') {
    for (const d of data.domains || []) state.domainsByKey.set(d.key, d);
  }
  const maps = data.scope === 'outline' ? [data.map] : (data.scope === 'file' ? [data.map, ...(data.maps || [])] : (data.maps || []));
  for (const m of maps) {
    if (!m) continue;
    state.mapsById.set(m.id, m);
    if (data.scope === 'domains' && !state.domainsByKey.has(m.domain)) {
      state.domainsByKey.set(m.domain, { key: m.domain, label: m.domainLabel, title: m.domain, fileCount: 1, nodeCount: m.nodeCount || 0, index: m.domainIndex || 0 });
    }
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
    let order = 0;
    const walk = (raw, parentId, depth) => {
      order++;
      const hasChildren = Array.isArray(raw.children) && raw.children.length > 0;
      const entry = {
        raw, parentId, depth, order, hasChildren,
        oKind: depth === 0 ? 'root' : hasChildren ? 'branch' : 'leaf',
        label: raw.mark || raw.topic || '（空主题）',
      };
      state.outlineIndex.set(raw.id, entry);
      state.outlineList.push(entry);
      for (const c of raw.children || []) walk(c, raw.id, depth + 1);
    };
    if (data.outline) walk(data.outline, null, 0);
  }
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

// ---------------- 构建当前可见的图（节点 + 聚合边） ----------------
function mapNodeFrom(m, { isCenter = false, strength = 0, r = 10 } = {}) {
  const title = m.title || m.topic || '（未命名文件）';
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
    domainIndex: m.domainIndex || 0,
    color: colorOfIndex(m.domainIndex || 0),
    strength,
    r,
    isCenter,
  };
}

function buildView() {
  const data = state.data;
  const nodes = [];
  const byKey = new Map();
  const membership = [];
  state.containerOf = new Map();
  if (!data) { state.nodes = []; state.byKey = byKey; state.edges = []; state.membership = []; return; }
  const addNode = (n) => { nodes.push(n); byKey.set(n.id, n); return n; };

  if (data.scope === 'file') {
    const c = data.map;
    const centerNode = mapNodeFrom(c, { isCenter: true, strength: totalLinkStrength(c.id), r: 21 });
    addNode(centerNode);
    state.containerOf.set(c.id, centerNode.id);
    const related = data.maps || [];
    if (related.length <= RELATED_DIRECT_MAX) {
      for (const m of related) {
        const st = relStrength(c.id, m.id);
        const n = mapNodeFrom(m, { strength: st, r: clamp(6 + Math.log2(st + 1) * 1.15, 6.5, 13) });
        addNode(n);
        state.containerOf.set(m.id, n.id);
      }
    } else {
      // 枢纽文件：关联文件按文件夹归组成簇（点簇在右侧列文件，不把几十上百个点撒在画布上）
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
        state.containerOf.set(m.id, 'group:' + m.group);
      }
      for (const g of groups.values()) {
        g.r = clamp(10 + Math.sqrt(g.fileCount) * 1.7, 12, 24);
        addNode(g);
      }
    }
  } else if (data.scope === 'outline') {
    // 章节结构：折叠树 + 🏷 标记分组
    const map = data.map;
    const baseColor = colorOfIndex(map.domainIndex || 0);
    let order = 0;
    const walk = (raw, parentId, depth) => {
      order++;
      const hasChildren = Array.isArray(raw.children) && raw.children.length > 0;
      const isRoot = depth === 0;
      const marked = Boolean(raw.mark) && !isRoot;
      const expanded = isRoot ? true : (hasChildren && state.expandedOutline.has(raw.id));
      const node = {
        id: 'o:' + raw.id, kind: 'onode',
        oKind: isRoot ? 'root' : hasChildren ? 'branch' : 'leaf',
        outlineId: raw.id, mapId: map.id,
        topic: isRoot ? (map.title || raw.topic || '（空主题）') : (raw.topic || '（空主题）'),
        mark: marked ? raw.mark : '',
        label: marked ? raw.mark : (raw.topic || '（空主题）'),
        count: raw.count || 1,
        kidsCount: hasChildren ? raw.children.length : 0,
        hasChildren, depth, order,
        parentId: parentId ? 'o:' + parentId : null,
        expanded, marked,
        color: marked ? MARK_COLOR : baseColor,
        r: isRoot ? 20 : hasChildren ? clamp(9 + Math.sqrt(raw.count || 1) * 1.5, 11, 24) : (marked ? 9 : 6.4),
      };
      addNode(node);
      if (parentId) membership.push({ source: 'o:' + parentId, target: node.id });
      if (hasChildren && expanded) for (const c of raw.children) walk(c, raw.id, depth + 1);
    };
    walk(data.outline, null, 0);
  } else {
    // 领域总览
    const doms = data.domains || [];
    for (const m of data.maps || []) state.containerOf.set(m.id, 'domain:' + m.domain);
    for (const d of doms) {
      addNode({
        id: 'domain:' + d.key, kind: 'domain', key: d.key,
        topic: d.label, full: d.title || d.key,
        fileCount: d.fileCount || 0, nodeCount: d.nodeCount || 0,
        domainIndex: d.index || 0, color: colorOfIndex(d.index || 0),
        r: clamp(15 + Math.sqrt(d.fileCount || 1) * 1.45, 17, 40),
        expanded: state.expandedDomains.has(d.key),
        isHub: state.expandedDomains.has(d.key),
      });
    }
    for (const d of doms) {
      if (!state.expandedDomains.has(d.key)) continue;
      const parentId = 'domain:' + d.key;
      if ((d.fileCount || 0) <= DOMAIN_DIRECT_MAX) {
        for (const m of data.maps || []) {
          if (m.domain !== d.key) continue;
          const st = totalLinkStrength(m.id);
          const n = mapNodeFrom(m, { strength: st, r: clamp(6.5 + Math.log2(st + 1) * 0.9, 7, 12) });
          n.parentId = parentId;
          addNode(n);
          state.containerOf.set(m.id, n.id);
        }
      } else {
        for (const g of state.domainGroups.get(d.key) || []) {
          const node = {
            id: 'group:' + g.key, kind: 'group', key: g.key,
            domainKey: d.key, domainIndex: d.index || 0,
            topic: g.label, full: g.full,
            color: colorOfIndex(d.index || 0),
            fileCount: g.fileCount, nodeCount: g.nodeCount, weight: 0,
            r: clamp(10 + Math.sqrt(g.fileCount) * 1.7, 12, 24),
            parentId: parentId,
          };
          addNode(node);
          for (const m of g.files) state.containerOf.set(m.id, node.id);
        }
      }
    }
  }

  state.nodes = nodes;
  state.byKey = byKey;
  state.membership = membership;

  // 聚合连线：把每条文件级链接映射到两端当前可见的容器；内部链接不再重复画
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
  const edges = [];
  for (const e of pairMap.values()) {
    // 双向知识链接两边各存一条（镜像），按较强方向计，避免重复计数
    e.weight = Math.max(e.out, e.back);
    if (e.weight > 0) edges.push(e);
  }
  state.edges = edges;

  if (state.selectedKey && !byKey.has(state.selectedKey)) state.selectedKey = null;
  if (state.hoverKey && !byKey.has(state.hoverKey)) state.hoverKey = null;
  els.app.classList.toggle('has-sel', Boolean(state.selectedKey));

  layoutView();
  recomputeMatches(false);
  renderStats();
  renderDetail();
  updateNavUI();
  els.empty.classList.toggle('hidden', nodes.length > 0);
  draw();
}

// ---------------- 布局：确定性径向布局（无实时物理模拟，展开 / 收起不抖） ----------------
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
    }
  }
}

// 从父节点沿「向外」方向呈扇形展开子节点：内圈放满再往外一圈，每个节点间距 ≥ minArc
function fanLayout(parent, items) {
  const total = items.length;
  if (!total) return;
  const half = 1.24;
  const minArc = 110;
  const gap = 84;
  const startR = 118;
  const rings = [];
  let capSum = 0;
  let r = startR;
  while (capSum < total) {
    const cap = Math.max(1, Math.floor((2 * half * r) / minArc));
    rings.push({ r, cap });
    capSum += cap;
    r += gap;
  }
  let idx = 0;
  for (const ring of rings) {
    const k = Math.min(total - idx, ring.cap);
    if (k <= 0) break;
    const step = minArc / ring.r;
    for (let j = 0; j < k; j++) {
      const off = (j - (k - 1) / 2) * step;
      const a = (parent.angle ?? 0) + off;
      const node = items[idx++];
      node.x = parent.x + Math.cos(a) * ring.r;
      node.y = parent.y + Math.sin(a) * ring.r;
      node.angle = a;
    }
  }
}

function layoutView() {
  const nodes = state.nodes;
  const data = state.data;
  if (!data || !nodes.length) return;
  if (data.scope === 'file') {
    const center = nodes.find((n) => n.isCenter) || nodes[0];
    center.x = 0; center.y = 0; center.angle = -Math.PI / 2;
    const others = nodes.filter((n) => n !== center);
    if (others.length) {
      if (others[0].kind === 'group') {
        const sorted = [...others].sort((a, b) => ((b.weight || 0) - (a.weight || 0)) || ((b.fileCount || 0) - (a.fileCount || 0)) || a.topic.localeCompare(b.topic, 'zh'));
        ringPack(sorted, { startR: 235, minArc: 104, gap: 90 });
      } else {
        const sorted = [...others].sort((a, b) => (b.strength - a.strength) || a.topic.localeCompare(b.topic, 'zh'));
        const n = sorted.length;
        const R = n <= 6 ? 200 : n <= 10 ? 240 : n <= 15 ? 290 : 345;
        sorted.forEach((node, i) => {
          const a = -Math.PI / 2 + (i * 2 * Math.PI) / n;
          node.x = Math.cos(a) * R;
          node.y = Math.sin(a) * R;
          node.angle = a;
        });
      }
    }
  } else if (data.scope === 'outline') {
    const root = nodes.find((n) => n.oKind === 'root') || nodes[0];
    root.x = 0; root.y = 0; root.angle = -Math.PI / 2;
    const top = nodes.filter((n) => n.parentId === root.id).sort((a, b) => a.order - b.order);
    ringPack(top, { startR: 240, minArc: 104, gap: 86 });
    for (const n of nodes) {
      if (n.oKind !== 'branch' || !n.expanded) continue;
      const kids = nodes.filter((k) => k.parentId === n.id).sort((a, b) => a.order - b.order);
      if (kids.length) fanLayout(n, kids);
    }
  } else {
    // 领域总览：未展开时 17 个领域围成一圈；展开某个领域后它变成中心，里面的文件夹 / 文件围在它周围，
    // 其它领域退到外圈当上下文（避免扇形子节点和相邻领域撞在一起）
    const doms = nodes.filter((n) => n.kind === 'domain');
    const activeKey = [...state.expandedDomains][0] || null;
    const active = activeKey ? doms.find((d) => d.key === activeKey) : null;
    if (active) {
      active.x = 0; active.y = 0; active.angle = -Math.PI / 2;
      const kids = nodes.filter((n) => n.parentId === active.id).sort((a, b) => {
        const fa = a.kind === 'group' ? a.fileCount : (a.strength || 0);
        const fb = b.kind === 'group' ? b.fileCount : (b.strength || 0);
        return (fb - fa) || a.topic.localeCompare(b.topic, 'zh');
      });
      ringPack(kids, { startR: 220, minArc: 100, gap: 86 });
      let maxR = 0;
      for (const k of kids) maxR = Math.max(maxR, Math.hypot(k.x, k.y) + k.r + 80);
      const R_OUT = Math.max(360, maxR + 110);
      const others = doms.filter((d) => d !== active).sort((a, b) => (b.fileCount || 0) - (a.fileCount || 0) || a.topic.localeCompare(b.topic, 'zh'));
      others.forEach((d, i) => {
        const a = -Math.PI / 2 + (i * 2 * Math.PI) / Math.max(1, others.length);
        d.x = Math.cos(a) * R_OUT;
        d.y = Math.sin(a) * R_OUT;
        d.angle = a;
        d.isOuter = true;
      });
    } else {
      const n = doms.length;
      const RD = n <= 1 ? 0 : 300;
      doms.forEach((d, i) => {
        const a = -Math.PI / 2 + (i * 2 * Math.PI) / Math.max(1, n);
        d.x = Math.cos(a) * RD;
        d.y = Math.sin(a) * RD;
        d.angle = a;
      });
    }
  }
  for (const n of nodes) {
    const p = state.pos.get(n.id);
    if (p) { n.x = p.x; n.y = p.y; }
  }
}

// ---------------- 视口 ----------------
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
    const ex = n.r + 66;
    const ey = n.r + 48;
    minX = Math.min(minX, n.x - ex);
    maxX = Math.max(maxX, n.x + ex);
    minY = Math.min(minY, n.y - ey);
    maxY = Math.max(maxY, n.y + ey + 56);
  }
  return { minX, maxX, minY, maxY };
}

function fitView() {
  resizeCanvas();
  const nodes = state.nodes;
  const w = state.cssW;
  const h = state.cssH;
  if (!nodes.length) {
    state.tr = { x: w / 2, y: h / 2, k: 1 };
    draw();
    return;
  }
  const b = boundsOf(nodes);
  const pad = 22;
  const k = clamp(Math.min((w - pad * 2) / Math.max(80, b.maxX - b.minX), (h - pad * 2 - 24) / Math.max(80, b.maxY - b.minY)), 0.25, 1.5);
  const cx = (b.minX + b.maxX) / 2;
  const cy = (b.minY + b.maxY) / 2;
  state.tr = { k, x: w / 2 - cx * k, y: (h - 24) / 2 - cy * k };
  draw();
}

function focusNodes(ids, { pad = 80, maxK = 1.08, minK = 0.5 } = {}) {
  resizeCanvas();
  const nodes = ids.map((id) => state.byKey.get(id)).filter(Boolean);
  if (!nodes.length) { fitView(); return; }
  const b = boundsOf(nodes);
  const w = state.cssW;
  const h = state.cssH;
  const k = clamp(Math.min((w - pad * 2) / Math.max(100, b.maxX - b.minX), (h - pad * 2 - 24) / Math.max(100, b.maxY - b.minY)), minK, maxK);
  const cx = (b.minX + b.maxX) / 2;
  const cy = (b.minY + b.maxY) / 2;
  state.tr = { k, x: w / 2 - cx * k, y: (h - 24) / 2 - cy * k };
  draw();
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

// ---------------- 绘制 ----------------
function drawHaloText(ctx, text, x, y, { size = 11.5, weight = '', color = '#374151', align = 'center', baseline = 'top' } = {}) {
  if (!text) return;
  ctx.font = `${weight ? weight + ' ' : ''}${size}px ${FONT}`;
  ctx.textAlign = align;
  ctx.textBaseline = baseline;
  ctx.lineJoin = 'round';
  ctx.lineWidth = Math.max(3, size * 0.34);
  ctx.strokeStyle = 'rgba(251,252,253,0.94)';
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

function drawExpandBadge(ctx, x, y, expanded, color) {
  const br = 8;
  ctx.beginPath();
  ctx.arc(x, y, br, 0, Math.PI * 2);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.font = `700 12px ${FONT}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(expanded ? '−' : '+', x, y + 0.8);
}

function draw() {
  resizeCanvas();
  const ctx = els.canvas.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  const w = state.cssW;
  const h = state.cssH;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  const k = state.tr.k;

  // 极淡的点阵背景
  const gridStep = 42 * k;
  if (gridStep > 16) {
    ctx.fillStyle = 'rgba(148, 163, 184, .13)';
    const ox = ((state.tr.x % gridStep) + gridStep) % gridStep;
    const oy = ((state.tr.y % gridStep) + gridStep) % gridStep;
    for (let x = ox; x < w; x += gridStep) {
      for (let y = oy; y < h; y += gridStep) ctx.fillRect(x - 0.6, y - 0.6, 1.2, 1.2);
    }
  }

  const byKey = state.byKey;
  const nodes = state.nodes;
  const activeInfo = activeAround();
  const active = activeInfo?.active || null;
  const around = activeInfo?.around || null;
  const matches = state.matches;
  const matchContainers = state.matchContainers;

  // ---- 包含关系（领域 → 文件夹 / 文件；章节父节点 → 子节点）----
  for (const m of state.membership) {
    const s = byKey.get(m.source);
    const t = byKey.get(m.target);
    if (!s || !t) continue;
    const a = worldToScreen(s.x, s.y);
    const b = worldToScreen(t.x, t.y);
    const hot = active && (active.id === s.id || active.id === t.id);
    ctx.save();
    ctx.strokeStyle = `rgba(148,163,184,${hot ? 0.62 : 0.36})`;
    ctx.lineWidth = 1.1;
    ctx.setLineDash([3, 4]);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
    ctx.restore();
  }

  // ---- 链接（聚合后的跨文件知识链接）----
  // 节点多时（展开领域 / 枢纽文件分组）只给选中 / 悬停的连线标数字，避免几十个数字挤在一起
  const showAllWeights = state.edges.length <= 30 && state.nodes.length <= 24;
  for (const e of state.edges) {
    const s = byKey.get(e.source);
    const t = byKey.get(e.target);
    if (!s || !t) continue;
    const a = worldToScreen(s.x, s.y);
    const b = worldToScreen(t.x, t.y);
    const incident = Boolean(active && (e.source === active.id || e.target === active.id));
    let alpha = 1;
    if (active && !incident) alpha = 0.12;
    if (matches) {
      const onMatch = matches.has(e.source) || matches.has(e.target) || matchContainers?.has(e.source) || matchContainers?.has(e.target);
      if (!onMatch && !incident) alpha = Math.min(alpha, 0.1);
    }
    const baseW = clamp(0.9 + Math.log2(e.weight + 1) * 0.55, 1, 4.2);
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = incident ? 'rgba(47,111,237,0.92)' : 'rgba(100,116,139,0.32)';
    ctx.lineWidth = incident ? baseW + 0.7 : baseW;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
    ctx.restore();

    if (k >= 0.5 && (incident || showAllWeights || e.weight >= 10)) {
      const mx = (a.x + b.x) / 2;
      const my = (a.y + b.y) / 2;
      const txt = String(e.weight);
      ctx.save();
      ctx.globalAlpha = incident ? 1 : Math.max(0.35, Math.min(1, alpha * 0.85 + 0.2));
      ctx.font = `${incident ? '600 ' : ''}10.5px ${FONT}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const tw = ctx.measureText(txt).width;
      ctx.fillStyle = incident ? '#eaf1ff' : 'rgba(251,252,253,0.9)';
      roundRectPath(ctx, mx - tw / 2 - 4.5, my - 8, tw + 9, 16, 5);
      ctx.fill();
      if (incident) { ctx.strokeStyle = 'rgba(47,111,237,0.45)'; ctx.lineWidth = 1; ctx.stroke(); }
      ctx.fillStyle = incident ? '#1d4ed8' : '#64748b';
      ctx.fillText(txt, mx, my + 0.5);
      ctx.restore();
    }
  }

  // ---- 节点 ----
  const rank = (n) => (n.kind === 'domain' ? 0 : n.kind === 'group' ? 1 : n.kind === 'onode' && n.oKind === 'branch' ? 1 : 2)
    + (n.id === state.selectedKey || n.id === state.hoverKey ? 10 : 0);
  const order = [...nodes].sort((a, b) => rank(a) - rank(b));
  const multiMap = nodes.filter((n) => n.kind === 'map' && !n.isCenter).length > 12;
  const multiGroup = nodes.filter((n) => n.kind === 'group').length > 14;
  for (const n of order) {
    const p = worldToScreen(n.x, n.y);
    if (p.x < -150 || p.x > w + 150 || p.y < -150 || p.y > h + 150) continue;
    let alpha = 1;
    if (active && !around.has(n.id)) alpha = 0.3;
    if (matches) {
      const hitNode = matches.has(n.id) || (matchContainers && matchContainers.has(n.id) && n.kind !== 'map' && !(n.kind === 'onode' && n.oKind === 'leaf'));
      if (!hitNode && !(around && around.has(n.id) && active)) alpha = Math.min(alpha, 0.24);
    }
    const r = Math.max(3, n.r * k);
    const isSel = state.selectedKey === n.id;
    const isHover = state.hoverKey === n.id;
    ctx.save();
    ctx.globalAlpha = alpha;

    if (isSel) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, r + 7, 0, Math.PI * 2);
      ctx.fillStyle = hexAlpha(n.color, 0.15);
      ctx.fill();
    }

    if (n.kind === 'domain') {
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.fillStyle = n.color;
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();
      if (isSel || isHover) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, r + 4.5, 0, Math.PI * 2);
        ctx.strokeStyle = n.color;
        ctx.lineWidth = 1.6;
        ctx.stroke();
      }
      drawExpandBadge(ctx, p.x + r * 0.76, p.y - r * 0.76, n.expanded, n.color);
    } else if (n.kind === 'group') {
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.fillStyle = hexAlpha(n.color, 0.17);
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = n.color;
      ctx.stroke();
      if (isSel || isHover) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, r + 4.5, 0, Math.PI * 2);
        ctx.strokeStyle = n.color;
        ctx.lineWidth = 1.3;
        ctx.stroke();
      }
    } else if (n.kind === 'onode') {
      if (n.marked) {
        // 🏷 分组标记：琥珀色实线边框 + 浅琥珀底
        ctx.beginPath();
        ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
        ctx.fillStyle = hexAlpha(MARK_COLOR, 0.2);
        ctx.fill();
        ctx.lineWidth = 2.4;
        ctx.strokeStyle = MARK_COLOR;
        ctx.stroke();
        if (n.hasChildren) drawExpandBadge(ctx, p.x + r * 0.78, p.y - r * 0.78, n.expanded, MARK_COLOR);
      } else if (n.oKind === 'root') {
        ctx.beginPath();
        ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
        ctx.fillStyle = n.color;
        ctx.fill();
        ctx.lineWidth = 2.5;
        ctx.strokeStyle = '#ffffff';
        ctx.stroke();
      } else if (n.oKind === 'branch') {
        ctx.beginPath();
        ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
        ctx.fillStyle = hexAlpha(n.color, 0.16);
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = n.color;
        ctx.stroke();
        drawExpandBadge(ctx, p.x + r * 0.78, p.y - r * 0.78, n.expanded, n.color);
      } else {
        // 叶子：单个神经元
        ctx.beginPath();
        ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
        ctx.fillStyle = n.color;
        ctx.fill();
        ctx.lineWidth = isSel ? 2.4 : 1.3;
        ctx.strokeStyle = isSel ? '#1d4ed8' : '#ffffff';
        ctx.stroke();
      }
      if (isSel || isHover) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, r + 4.5, 0, Math.PI * 2);
        ctx.strokeStyle = n.marked ? MARK_COLOR : n.color;
        ctx.lineWidth = 1.4;
        ctx.stroke();
      }
    } else {
      // 文件
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.fillStyle = n.color;
      ctx.fill();
      ctx.lineWidth = isSel ? 2.6 : 1.4;
      ctx.strokeStyle = isSel ? '#1d4ed8' : '#ffffff';
      ctx.stroke();
      if (isHover && !isSel) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, r + 3.5, 0, Math.PI * 2);
        ctx.strokeStyle = n.color;
        ctx.lineWidth = 1.2;
        ctx.stroke();
      }
    }

    if (isSel && n.kind === 'map') {
      ctx.beginPath();
      ctx.arc(p.x, p.y, r + 4.2, 0, Math.PI * 2);
      ctx.strokeStyle = '#1d4ed8';
      ctx.lineWidth = 2.2;
      ctx.stroke();
    }

    // 标签
    if (n.kind === 'domain') {
      const size = clamp(12.5 * Math.sqrt(k), 10, 13.5);
      drawHaloText(ctx, truncate(n.topic, 11), p.x, p.y + r + 6, { size, weight: '600', color: '#1f2937' });
      drawHaloText(ctx, `${n.fileCount} 个文件`, p.x, p.y + r + 6 + size + 3, { size: clamp(10 * Math.sqrt(k), 8.5, 10.5), color: '#8a94a3' });
    } else if (n.kind === 'group') {
      const size = clamp(11.8 * Math.sqrt(k), 9.2, 13);
      const color = isSel ? '#1d4ed8' : '#334155';
      const lines = wrap2(n.topic, multiGroup ? 10 : 12);
      let ly = p.y + r + 6;
      drawHaloText(ctx, lines[0], p.x, ly, { size, weight: '600', color });
      if (lines[1]) { ly += size * 1.16; drawHaloText(ctx, lines[1], p.x, ly, { size, weight: '600', color }); }
      drawHaloText(ctx, `${n.fileCount} 个文件`, p.x, ly + size + 3, { size: clamp(9.8 * Math.sqrt(k), 8.2, 10.5), color: '#8a94a3' });
    } else if (n.kind === 'onode') {
      if (n.oKind === 'root') {
        const size = clamp(14.5 * Math.sqrt(k), 10, 15);
        drawHaloText(ctx, truncate(n.topic, 18), p.x, p.y + r + 5, { size, weight: '600', color: isSel ? '#1d4ed8' : '#374151' });
        drawHaloText(ctx, `共 ${fmt(n.count)} 个节点`, p.x, p.y + r + 5 + size + 3, { size: clamp(10 * Math.sqrt(k), 8.5, 10.5), color: '#8a94a3' });
      } else if (n.oKind === 'branch' || n.marked) {
        const size = clamp(11.8 * Math.sqrt(k), 9.2, 13);
        const color = n.marked ? '#b45309' : (isSel ? '#1d4ed8' : '#334155');
        const lines = wrap2(`${n.marked ? '🏷 ' : ''}${n.label}`, 11);
        let ly = p.y + r + 6;
        drawHaloText(ctx, lines[0], p.x, ly, { size, weight: '600', color });
        if (lines[1]) { ly += size * 1.16; drawHaloText(ctx, lines[1], p.x, ly, { size, weight: '600', color }); }
        drawHaloText(ctx, `${n.count} 个节点`, p.x, ly + size + 3, { size: clamp(9.8 * Math.sqrt(k), 8.2, 10.5), color: n.marked ? '#c2833a' : '#8a94a3' });
      } else {
        const size = clamp(11.6 * Math.sqrt(k), 9.2, 13);
        const lines = wrap2(n.topic, 11);
        const color = isSel ? '#1d4ed8' : '#374151';
        drawHaloText(ctx, lines[0], p.x, p.y + r + 5, { size, weight: isSel ? '600' : '', color });
        if (lines[1]) drawHaloText(ctx, lines[1], p.x, p.y + r + 5 + size * 1.16, { size, weight: isSel ? '600' : '', color });
      }
    } else {
      const size = clamp((n.isCenter ? 14.5 : 11.6) * Math.sqrt(k), 9.2, n.isCenter ? 15 : 13);
      const maxChars = n.isCenter ? 18 : (multiMap ? 11 : 13);
      const color = isSel ? '#1d4ed8' : '#374151';
      const weight = n.isCenter || isSel ? '600' : '';
      if (n.isCenter) {
        drawHaloText(ctx, truncate(n.topic, maxChars), p.x, p.y + r + 5, { size, weight, color });
        drawHaloText(ctx, `${fmt(n.nodeCount)} 个节点`, p.x, p.y + r + 5 + size + 3, { size: clamp(10 * Math.sqrt(k), 8.5, 10.5), color: '#8a94a3' });
      } else {
        const lines = wrap2(n.topic, maxChars);
        drawHaloText(ctx, lines[0], p.x, p.y + r + 5, { size, weight, color });
        if (lines[1]) drawHaloText(ctx, lines[1], p.x, p.y + r + 5 + size * 1.14, { size, weight, color });
      }
    }

    // 搜索命中
    if (matches && matches.has(n.id)) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, r + 4.8, 0, Math.PI * 2);
      ctx.strokeStyle = '#f59e0b';
      ctx.lineWidth = 2;
      ctx.stroke();
    } else if (matches && n.kind !== 'map' && n.kind !== 'onode' && matchContainers && matchContainers.has(n.id)) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, r + 5.5, 0, Math.PI * 2);
      ctx.setLineDash([4, 3]);
      ctx.strokeStyle = 'rgba(245,158,11,0.9)';
      ctx.lineWidth = 1.8;
      ctx.stroke();
      ctx.setLineDash([]);
    } else if (matches && n.kind === 'onode' && n.oKind !== 'leaf' && matchContainers && matchContainers.has(n.id)) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, r + 5.5, 0, Math.PI * 2);
      ctx.setLineDash([4, 3]);
      ctx.strokeStyle = 'rgba(245,158,11,0.9)';
      ctx.lineWidth = 1.8;
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.restore();
  }
}

// ---------------- 命中 / 提示 ----------------
function hitTest(sx, sy) {
  const nodes = state.nodes;
  for (let i = nodes.length - 1; i >= 0; i--) {
    const n = nodes[i];
    const p = worldToScreen(n.x, n.y);
    const r = Math.max(8, n.r * state.tr.k + 4);
    const dx = sx - p.x;
    const dy = sy - p.y;
    if (dx * dx + dy * dy <= r * r) return n;
  }
  return null;
}

function hideTip() {
  els.tip.classList.add('hidden');
}

function showTip(node, sx, sy) {
  const lines = [];
  if (node.kind === 'domain') {
    lines.push({ text: `${node.topic} · ${node.fileCount} 个文件 · ${fmt(node.nodeCount)} 个节点`, strong: true });
    lines.push({ text: state.expandedDomains.has(node.key) ? '点击收起；展开后点文件夹 / 文件看详情' : '点击展开里面的文件夹 / 文件' });
  } else if (node.kind === 'group') {
    lines.push({ text: `${node.topic} · ${node.fileCount} 个文件 · ${fmt(node.nodeCount)} 个节点`, strong: true });
    lines.push({ text: (state.scope === 'file' ? `与当前文件共 ${node.weight || 0} 条链接 · ` : '') + '点击在右侧列出组内文件' });
  } else if (node.kind === 'onode') {
    if (node.oKind === 'root') {
      lines.push({ text: `《${node.topic}》· 共 ${fmt(node.count)} 个节点`, strong: true });
      lines.push({ text: '当前显示章节折叠结构：点气泡展开下一层；右键节点可打 🏷 标记' });
    } else if (node.oKind === 'branch') {
      lines.push({ text: `${node.marked ? '🏷 ' : ''}${node.marked ? node.mark : node.topic} · ${node.count} 个节点（含子节点）`, strong: true });
      lines.push({ text: node.expanded ? `已展开 ${node.kidsCount} 个直接子节点 · 点击收起` : `点击展开下一层（${node.kidsCount} 个直接子节点）` });
    } else {
      lines.push({ text: node.topic, strong: true });
      lines.push({ text: `第 ${node.depth + 1} 层 · ${node.marked ? '🏷 已打标记 · ' : ''}单击看详情 · 双击在主视图定位` });
    }
  } else {
    const rel = state.relIndex.get(node.mapId);
    let total = 0;
    if (rel) for (const r of rel.values()) total += r.strength;
    lines.push({ text: node.topic, strong: true });
    lines.push({ text: `${node.folder || '未分类'} · ${fmt(node.nodeCount)} 个节点 · ${rel?.size || 0} 个关联文件 / ${total} 条链接` });
    if (state.scope === 'file') {
      if (node.isCenter) lines.push({ text: '当前文件' });
      else lines.push({ text: `与当前文件 ${relStrength(state.mapId, node.mapId)} 条链接 · 单击看对应神经元 · 双击进入它的网络` });
    } else {
      lines.push({ text: '单击看详情 · 双击进入它的关联网络' });
    }
  }
  els.tip.innerHTML = '';
  for (const l of lines) {
    const div = make('div', '', l.text);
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

// ---------------- 选中 / 展开 / 返回 ----------------
function setSelected(key, { center = false, zoom = null } = {}) {
  if (key && !state.byKey.has(key)) key = null;
  const changed = state.selectedKey !== key;
  state.selectedKey = key;
  closeNodeMenu();
  if (changed) {
    state.pairToken++;
    renderDetail();
  }
  els.app.classList.toggle('has-sel', Boolean(key));
  if (key) {
    fitSideIfOverlay();
    if (center) centerOn(key, zoom);
  }
  renderStats();
  draw();
}

function toggleDomain(key, { selectKey = null, focus = true } = {}) {
  if (state.scope !== 'domains') return;
  const wasOpen = state.expandedDomains.has(key);
  // 一次只展开一个领域：展开后它变成图中心，其它领域退到外圈；再点它收起，点别的领域直接切换
  state.expandedDomains = wasOpen ? new Set() : new Set([key]);
  buildView();
  const target = !wasOpen && selectKey && state.byKey.has(selectKey) ? selectKey : (state.byKey.has('domain:' + key) ? 'domain:' + key : null);
  if (state.selectedKey !== target) {
    state.selectedKey = target;
    state.pairToken++;
    renderDetail();
    els.app.classList.toggle('has-sel', Boolean(target));
  }
  if (focus) fitView();
  renderStats();
  draw();
  if (!wasOpen) {
    const kids = state.nodes.filter((n) => n.parentId === 'domain:' + key);
    const isGroup = kids.some((n) => n.kind === 'group');
    const d = state.domainsByKey.get(key);
    toast(`已展开「${d?.label || key}」：${kids.length} 个${isGroup ? '文件夹（点文件夹在右侧看文件）' : '文件'}；其它领域退到外圈，再点它收起`);
  }
}

// ---------------- 章节结构：自动展开 / 展开收起 / 定位 ----------------
function initOutlineExpansion() {
  state.expandedOutline = new Set();
  const root = state.data?.outline;
  if (!root) return;
  state.expandedOutline.add(root.id);
  const l1 = Array.isArray(root.children) ? root.children : [];
  let visible = 1 + l1.length;
  for (const c of l1) {
    if (!Array.isArray(c.children) || !c.children.length) continue;
    if (c.mark) continue; // 打了 🏷 标记的分支保持合并显示
    if (visible + c.children.length > OUTLINE_AUTO_MAX) continue;
    state.expandedOutline.add(c.id);
    visible += c.children.length;
  }
}

function toggleOutlineNode(rawId, { focus = true } = {}) {
  if (state.scope !== 'outline') return;
  const entry = state.outlineIndex.get(rawId);
  if (!entry || !entry.hasChildren) return;
  if (entry.depth === 0) return; // 根节点始终展开
  const open = !state.expandedOutline.has(rawId);
  if (open) state.expandedOutline.add(rawId);
  else state.expandedOutline.delete(rawId);
  buildView();
  const key = 'o:' + rawId;
  state.selectedKey = state.byKey.has(key) ? key : null;
  state.pairToken++;
  els.app.classList.toggle('has-sel', Boolean(state.selectedKey));
  renderDetail();
  if (open && focus) {
    const ids = [key, ...state.nodes.filter((n) => n.parentId === key).map((n) => n.id)];
    focusNodes(ids, { pad: 84, maxK: 1.02, minK: 0.45 });
  } else if (!open && focus) {
    centerOn(key);
  }
  renderStats();
  draw();
}

function revealOutline(rawId) {
  const entry = state.outlineIndex.get(rawId);
  if (!entry) return;
  let changed = false;
  let cur = entry.parentId;
  while (cur) {
    if (!state.expandedOutline.has(cur)) { state.expandedOutline.add(cur); changed = true; }
    cur = state.outlineIndex.get(cur)?.parentId || null;
  }
  clearSearch();
  if (changed) buildView();
  const key = 'o:' + rawId;
  if (state.byKey.has(key)) {
    setSelected(key, { center: true });
  } else {
    renderDetail();
    renderStats();
    draw();
  }
}

function enterFileNetwork(mapId, { push = true } = {}) {
  if (!mapId) return;
  closeNodeMenu();
  hideTip();
  if (state.scope === 'file' && state.mapId === mapId) return;
  if (push) {
    if (state.scope === 'outline' && state.mapId) state.navBack.push({ scope: 'outline', mapId: state.mapId, expandedOutline: new Set(state.expandedOutline) });
    else if (state.scope === 'file' && state.mapId) state.navBack.push({ scope: 'file', mapId: state.mapId });
    else state.navBack.push({ scope: 'domains', mapId: null, expanded: new Set(state.expandedDomains) });
  }
  if (state.scope === 'file' && state.mapId) state.lastFileMapId = state.mapId;
  state.scope = 'file';
  state.mapId = mapId;
  state.lastFileMapId = mapId;
  state.selectedKey = null;
  state.hoverKey = null;
  state.pos.clear();
  clearSearch();
  syncUrl();
  updateScopeControls();
  loadGraph();
}

function goBack() {
  const entry = state.navBack.pop();
  if (!entry) return;
  closeNodeMenu();
  hideTip();
  if (entry.scope === 'domains') {
    if (state.scope !== 'domains' && state.mapId) state.lastFileMapId = state.mapId;
    state.scope = 'domains';
    state.expandedDomains = new Set(entry.expanded || []);
  } else if (entry.scope === 'outline') {
    state.scope = 'outline';
    state.mapId = entry.mapId;
    state.lastFileMapId = entry.mapId;
    state.expandedOutline = new Set(entry.expandedOutline || []);
  } else {
    state.scope = 'file';
    state.mapId = entry.mapId;
    state.lastFileMapId = entry.mapId;
  }
  state.selectedKey = null;
  state.hoverKey = null;
  state.pos.clear();
  clearSearch();
  syncUrl();
  updateScopeControls();
  loadGraph({ preserve: state.scope === 'outline' });
}

// 在当前的图里定位一个文件（必要时展开它的领域 / 选中它所在的分组）；定位不到就进入它的关联网络
function revealFile(mapId) {
  if (!mapId) return;
  if (state.selectedKey && state.byKey.get(state.selectedKey)?.mapId === mapId) {
    centerOn(state.selectedKey);
    return;
  }
  if (state.scope === 'domains') {
    const m = state.mapsById.get(mapId);
    if (!m) return;
    if (!state.expandedDomains.has(m.domain)) {
      state.expandedDomains = new Set([m.domain]);
      buildView();
    }
  }
  const container = state.containerOf.get(mapId);
  if (!container) { enterFileNetwork(mapId, { push: true }); return; }
  const key = mapId === state.mapId && state.scope === 'file' ? 'map:' + mapId : container;
  setSelected(key, { center: true });
  const node = state.byKey.get(key);
  if (node?.kind === 'group') toast(`它在文件夹「${node.topic}」里：右侧已列出组内文件`);
}

// ---------------- 搜索 ----------------
function clearSearch() {
  if (els.search) els.search.value = '';
  state.search = '';
  state.searchHits = null;
  state.matches = null;
  state.matchContainers = new Set();
}

function searchSource() {
  if (!state.data) return [];
  if (state.scope === 'domains') return state.data.maps || [];
  if (state.scope === 'file') return [state.data.map, ...(state.data.maps || [])];
  return state.outlineList.map((e) => ({
    id: e.raw.id,
    title: (e.raw.mark || e.raw.topic || '（空主题）'),
    folder: e.raw.mark ? `🏷 已标记 · 原标题：${e.raw.topic || ''}` : '',
    domainLabel: '章节节点',
    _outline: e,
  }));
}

function recomputeMatches(render = true) {
  const raw = String(els.search?.value || '');
  const q = raw.trim().toLowerCase();
  state.search = q;
  if (!q) {
    state.searchHits = null;
    state.matches = null;
    state.matchContainers = new Set();
    if (render && state.data) { renderDetail(); renderStats(); draw(); }
    return;
  }
  const terms = q.split(/\s+/).filter(Boolean);
  const source = searchSource();
  const hits = [];
  for (const m of source) {
    if (!m) continue;
    const title = String(m.title || '').toLowerCase();
    const folder = String(m.folder || '').toLowerCase();
    const dom = String(m.domainLabel || '').toLowerCase();
    if (!terms.every((t) => title.includes(t) || folder.includes(t) || dom.includes(t))) continue;
    hits.push(m);
  }
  if (state.scope === 'outline') {
    hits.sort((a, b) => {
      const sa = String(a.title || '').toLowerCase().startsWith(terms[0]) ? 0 : 1;
      const sb = String(b.title || '').toLowerCase().startsWith(terms[0]) ? 0 : 1;
      if (sa !== sb) return sa - sb;
      return (b._outline.raw.count || 0) - (a._outline.raw.count || 0);
    });
  } else {
    hits.sort((a, b) => {
      const sa = String(a.title || '').toLowerCase().startsWith(terms[0]) ? 0 : 1;
      const sb = String(b.title || '').toLowerCase().startsWith(terms[0]) ? 0 : 1;
      if (sa !== sb) return sa - sb;
      return (totalLinkStrength(b.id) - totalLinkStrength(a.id)) || String(a.title || '').localeCompare(String(b.title || ''), 'zh');
    });
  }
  state.searchHits = hits;
  state.matches = new Set();
  state.matchContainers = new Set();
  for (const m of hits) {
    if (state.scope === 'outline') {
      state.matches.add('o:' + m.id);
      // 命中节点被折叠时，找到最近的可见祖先气泡标虚线
      if (!state.byKey.has('o:' + m.id)) {
        let cur = state.outlineIndex.get(m.id)?.parentId || null;
        while (cur) {
          if (state.byKey.has('o:' + cur)) { state.matchContainers.add('o:' + cur); break; }
          cur = state.outlineIndex.get(cur)?.parentId || null;
        }
      }
    } else {
      state.matches.add('map:' + m.id);
      const c = state.containerOf.get(m.id);
      if (c) state.matchContainers.add(c);
    }
  }
  if (render) { renderDetail(); renderStats(); draw(); }
}

function onSearchPick(m) {
  if (!m) return;
  if (state.scope === 'domains') { enterFileNetwork(m.id, { push: true }); return; }
  if (state.scope === 'outline') { revealOutline(m.id); return; }
  clearSearch();
  if (m.id === state.mapId) {
    setSelected('map:' + m.id, { center: true });
    return;
  }
  const container = state.containerOf.get(m.id);
  if (container) {
    setSelected(container, { center: true });
    const node = state.byKey.get(container);
    if (node?.kind === 'group') toast(`「${truncate(m.title, 14)}」在文件夹「${node.topic}」里：右侧已列出组内文件`);
    return;
  }
  enterFileNetwork(m.id, { push: true });
}

// ---------------- 详情面板 ----------------
function detailHead(label, color, onClose = null) {
  const head = make('div', 'gd-head');
  const dot = make('i');
  dot.style.background = color || '#94a3b8';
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

function renderPlaceholder() {
  const box = make('div', 'gd-placeholder');
  const scope = state.scope;
  box.appendChild(make('b', '', scope === 'file' ? '当前文件的关联网络' : scope === 'outline' ? '当前文件的章节结构' : '这是你的 Neuron 领域总览'));
  const ul = document.createElement('ul');
  const lines = scope === 'file'
    ? [
      '中心大圆是当前文件；外圈是与它有跨文件知识链接的文件，连线上的数字是链接条数（双向去重）',
      '单击关联文件：右侧列出它和当前文件「哪些神经元在对应」，点神经元可在主视图定位',
      '双击关联文件，或点右侧「查看它的关联网络」：以它为中心继续逛',
      '关联文件超过 20 个时会自动按文件夹归组；点文件夹在右侧看组内文件',
      '顶栏「← 返回」回到上一个视图；范围可切到「章节结构」或「全部文件」',
      '滚轮缩放 · 拖动空白平移 · 拖动圆点可手动摆位置 · F 适应视野',
      '搜索框输入文件名或文件夹：回车定位第一个匹配',
    ]
    : scope === 'outline'
      ? [
        '中心是当前文件；每个气泡代表一个分支，后面的数字是这一支的节点总数（含全部子节点）',
        '默认只展开前两层左右：点气泡（或 + 号）展开下一层，再点收起；叶子圆点才是单个神经元',
        '在主视图右键节点「🏷 打标记」：打了标记的节点在网络图里永远和全部子节点合并成一个 🏷 气泡，不随层级展开',
        '点气泡：右侧列出直接子节点和展开 / 收起按钮；点叶子：右侧可「在主视图定位这个神经元」',
        '双击叶子也可在主视图定位；右键节点有菜单',
        '滚轮缩放 · 拖动空白平移 · 拖动圆点可手动摆位置 · F 适应视野',
        '搜索框输入节点标题或标记名：回车展开并定位到它',
      ]
      : [
        '每个大圆是一个领域（按你的文件夹归类），连线上的数字是领域之间的知识链接条数',
        '点击领域圆点（或 + 号）展开：文件多的领域按一级文件夹归组，文件少的直接显示文件',
        '再点一次领域收起；点文件夹在右侧看组内文件',
        '点文件看它和哪些文件相连；双击文件（或「查看它的关联网络」）进入这个文件的关系网',
        '搜索框输入文件名：回车直接进入它的关联网络；匹配的领域 / 文件夹会用琥珀色虚线圈标出',
        '滚轮缩放 · 拖动空白平移 · 拖动圆点可手动摆位置 · F 适应视野',
      ];
  for (const line of lines) ul.appendChild(make('li', '', line));
  box.appendChild(ul);
  els.detail.appendChild(box);
}

function renderSearchPanel() {
  const hits = state.searchHits || [];
  const head = make('div', 'gd-head');
  const dot = make('i');
  dot.style.background = '#f59e0b';
  head.appendChild(dot);
  head.appendChild(make('span', '', `搜索「${state.search}」`));
  const close = make('button', 'gd-close', '×');
  close.type = 'button';
  close.title = '清空搜索 (Esc)';
  close.addEventListener('click', () => { clearSearch(); renderDetail(); renderStats(); draw(); });
  head.appendChild(close);
  els.detail.appendChild(head);
  els.detail.appendChild(make('div', 'gd-topic', `${hits.length} 个匹配`));
  els.detail.appendChild(make('div', 'gd-hint', state.scope === 'domains'
    ? '点结果进入它的关联网络（或按回车进入第一个）。'
    : state.scope === 'outline'
      ? '点结果自动展开到它并定位（或按回车定位第一个）。'
      : '点结果在图中定位；在文件夹分组里会选中分组并在下方列出成员。'));
  if (!hits.length) {
    els.detail.appendChild(make('div', 'gd-rel-empty', '没有标题、文件夹或领域包含这些关键词的文件。'));
    return;
  }
  els.detail.appendChild(make('div', 'gd-section', hits.length > SEARCH_LIMIT ? `匹配（列出前 ${SEARCH_LIMIT} 个）` : '匹配'));
  const list = make('div', 'gd-rel');
  for (const m of hits.slice(0, SEARCH_LIMIT)) {
    const row = make('button', 'gd-rel-row gd-hit');
    row.type = 'button';
    row.appendChild(make('span', 'gd-hit-title', state.scope === 'outline' ? (m._outline.label || m.title) : (m.title || '（未命名文件）')));
    let sub = '';
    if (state.scope === 'outline') sub = `第 ${m._outline.depth + 1} 层 · ${m._outline.raw.count || 1} 个节点` + (m._outline.raw.mark ? ' · 🏷 已标记' : '');
    else sub = m.folder || '未分类';
    row.appendChild(make('span', 'gd-hit-path', sub));
    if (state.scope === 'file' && m.id !== state.mapId) row.title = `${m.folder || '未分类'} · 与当前文件 ${relStrength(state.mapId, m.id)} 条链接`;
    else row.title = state.scope === 'outline' ? `${m._outline.label || m.title}（第 ${m._outline.depth + 1} 层）` : (m.folder || '未分类');
    row.addEventListener('click', () => onSearchPick(m));
    list.appendChild(row);
  }
  els.detail.appendChild(list);
}

function renderDomainDetail(node) {
  const d = state.domainsByKey.get(node.key) || {
    key: node.key, label: node.topic, title: node.full, fileCount: node.fileCount, nodeCount: node.nodeCount, index: node.domainIndex,
  };
  const expanded = state.expandedDomains.has(node.key);
  els.detail.appendChild(detailHead('领域', node.color));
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

  const actions = make('div', 'gd-actions');
  const btn = make('button', 'btn' + (expanded ? '' : ' primary'), expanded ? '▾ 收起这个领域' : `▸ 展开这个领域（${d.fileCount} 个文件）`);
  btn.type = 'button';
  btn.addEventListener('click', () => toggleDomain(node.key));
  actions.appendChild(btn);
  els.detail.appendChild(actions);

  const direct = (d.fileCount || 0) <= DOMAIN_DIRECT_MAX;
  els.detail.appendChild(make('div', 'gd-hint', expanded
    ? (direct ? '这个领域文件不多：已直接显示全部文件。点文件看详情。' : '已按一级文件夹归组：点右侧文件夹看组内文件，或点画布上的文件夹圆点。')
    : (direct ? `这个领域只有 ${d.fileCount} 个文件：展开后直接显示全部文件。` : `展开后按一级文件夹归组（共 ${d.fileCount} 个文件）。`)));

  if (direct) {
    const files = (state.data?.maps || []).filter((m) => m.domain === d.key).sort((a, b) => String(a.title || '').localeCompare(String(b.title || ''), 'zh'));
    els.detail.appendChild(make('div', 'gd-section', `文件（${files.length}）`));
    const list = make('div', 'gd-rel');
    for (const m of files) {
      const row = make('button', 'gd-rel-row');
      row.type = 'button';
      row.appendChild(make('span', 'txt', m.title || '（未命名文件）'));
      row.appendChild(make('span', 'mp', `${fmt(m.nodeCount || 0)} 节点`));
      row.title = m.folder || '未分类';
      row.addEventListener('click', () => revealFile(m.id));
      list.appendChild(row);
    }
    els.detail.appendChild(list);
  } else {
    const groups = state.domainGroups.get(d.key) || [];
    if (groups.length === 1) {
      // 只有一个文件夹：直接列出里面的文件，省一次点击
      const files = groups[0].files;
      els.detail.appendChild(make('div', 'gd-section', `文件夹：${groups[0].label}（${files.length} 个文件）`));
      const list = make('div', 'gd-rel');
      const MAX_ROWS = 60;
      for (const m of files.slice(0, MAX_ROWS)) {
        const row = make('button', 'gd-rel-row');
        row.type = 'button';
        row.appendChild(make('span', 'txt', m.title || '（未命名文件）'));
        row.appendChild(make('span', 'mp', `${fmt(m.nodeCount || 0)} 节点`));
        row.title = m.folder || '未分类';
        row.addEventListener('click', () => enterFileNetwork(m.id, { push: true }));
        list.appendChild(row);
      }
      els.detail.appendChild(list);
      if (files.length > MAX_ROWS) els.detail.appendChild(make('div', 'gd-hint', `还有 ${files.length - MAX_ROWS} 个文件没列出，用上方搜索定位。`));
      return;
    }
    els.detail.appendChild(make('div', 'gd-section', expanded ? `下面的文件夹（${groups.length}）` : `文件夹（${groups.length} 个）`));
    const list = make('div', 'gd-rel');
    for (const g of groups) {
      const row = make('button', 'gd-rel-row');
      row.type = 'button';
      row.appendChild(make('span', 'txt', g.label));
      row.appendChild(make('span', 'mp', `${g.fileCount} 个文件`));
      row.title = `${g.full} · ${g.fileCount} 个文件`;
      row.addEventListener('click', () => {
        if (!state.expandedDomains.has(d.key)) toggleDomain(d.key, { selectKey: 'group:' + g.key });
        else setSelected('group:' + g.key, { center: true });
      });
      list.appendChild(row);
    }
    els.detail.appendChild(list);
    if (!expanded) els.detail.appendChild(make('div', 'gd-hint', '点文件夹行：展开领域并定位这个文件夹，右侧列出组内文件。'));
  }
}

function renderGroupDetail(node) {
  const inFileScope = state.scope === 'file';
  let files;
  let weightSum = 0;
  if (inFileScope) {
    files = (state.data?.maps || []).filter((m) => m.group === node.key)
      .sort((a, b) => (relStrength(state.mapId, b.id) - relStrength(state.mapId, a.id)) || String(a.title || '').localeCompare(String(b.title || ''), 'zh'));
    for (const m of files) weightSum += relStrength(state.mapId, m.id);
  } else {
    const g = (state.domainGroups.get(node.domainKey) || []).find((x) => x.key === node.key);
    files = g ? g.files : [];
  }
  els.detail.appendChild(detailHead(inFileScope ? '文件夹 · 关联文件分组' : '文件夹', node.color));
  els.detail.appendChild(make('div', 'gd-topic', node.topic));
  els.detail.appendChild(make('div', 'gd-path', '文件夹：' + (node.full || node.topic)));
  const meta = make('div', 'gd-meta');
  meta.appendChild(make('span', '', `${node.fileCount} 个文件`));
  meta.appendChild(make('span', '', `${fmt(node.nodeCount)} 个节点`));
  if (inFileScope) meta.appendChild(make('span', '', `与当前文件共 ${weightSum} 条链接`));
  els.detail.appendChild(meta);
  els.detail.appendChild(make('div', 'gd-hint', inFileScope
    ? '关联文件较多时按文件夹归组，避免几十上百个点挤在画布上。下面是组内文件（按与当前文件的链接数排序），点文件名进入它的关联网络。'
    : '下面是这个文件夹里的文件，点文件名进入它的关联网络。'));
  els.detail.appendChild(make('div', 'gd-section', `组内文件（${files.length} 个）`));
  const MAX_ROWS = 80;
  const list = make('div', 'gd-rel');
  for (const m of files.slice(0, MAX_ROWS)) {
    const row = make('button', 'gd-rel-row');
    row.type = 'button';
    row.appendChild(make('span', 'txt', m.title || '（未命名文件）'));
    const w = inFileScope ? relStrength(state.mapId, m.id) : 0;
    row.appendChild(make('span', 'mp', inFileScope ? `${w} 条链接` : `${fmt(m.nodeCount || 0)} 节点`));
    row.title = `${m.folder || '未分类'}${inFileScope ? ` · 与当前文件 ${w} 条链接` : ''}`;
    row.addEventListener('click', () => enterFileNetwork(m.id, { push: true }));
    list.appendChild(row);
  }
  els.detail.appendChild(list);
  if (files.length > MAX_ROWS) els.detail.appendChild(make('div', 'gd-hint', `还有 ${files.length - MAX_ROWS} 个文件没列出，用上方搜索定位。`));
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

function renderFileDetail(node) {
  const m = state.mapsById.get(node.mapId);
  if (!m) { renderPlaceholder(); return; }
  const inFileScope = state.scope === 'file';
  const isCenter = inFileScope && state.mapId === m.id;
  const rel = state.relIndex.get(m.id) || new Map();
  let total = 0;
  for (const r of rel.values()) total += r.strength;
  const cur = inFileScope && !isCenter ? rel.get(state.mapId) : null;

  els.detail.appendChild(detailHead(isCenter ? '当前文件' : '文件', node.color));
  els.detail.appendChild(make('div', 'gd-topic', m.title || '（未命名文件）'));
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
    actions.appendChild(make('div', 'gd-current', '正在看这个文件的关联网络'));
  } else {
    const go = make('button', 'btn primary', '🧭 查看它的关联网络');
    go.type = 'button';
    go.title = '以这个文件为中心，看它和其它文件的知识链接';
    go.addEventListener('click', () => enterFileNetwork(m.id, { push: true }));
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

  // 关联文件：文件视图里选中的「关联文件」不携带它的全部关系（避免把整库关系拖进当前图），只列与当前文件的关系
  const relFull = !(inFileScope && !isCenter);
  const relList = relFull
    ? [...rel.values()].sort((a, b) => (b.strength - a.strength)
      || String(state.mapsById.get(a.mapId)?.title || '').localeCompare(String(state.mapsById.get(b.mapId)?.title || ''), 'zh'))
    : (cur ? [cur] : []);
  els.detail.appendChild(make('div', 'gd-section', relFull ? `关联文件（${relList.length} 个 · 点一下在图中定位）` : '与当前文件'));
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
        + ` · 共 ${r.strength} 条 · 点击在图中定位`;
      row.addEventListener('click', () => {
        if (inFileScope && r.mapId === state.mapId) setSelected('map:' + state.mapId, { center: true });
        else revealFile(r.mapId);
      });
      list.appendChild(row);
    }
    els.detail.appendChild(list);
  }

  if (inFileScope && !isCenter && cur) {
    const section = make('div', 'gd-section', '关联神经元（读取中…）');
    els.detail.appendChild(section);
    const box = make('div', 'gd-pairs');
    box.appendChild(make('div', 'gd-pair-msg', '读取节点对应…'));
    els.detail.appendChild(box);
    els.detail.appendChild(make('div', 'gd-hint', '每一对是「本文件里的神经元 → 对方文件里的神经元」；点任意一边可在主视图定位它。'));
    loadPairs(section, box, state.mapId, m.id);
  } else if (inFileScope && isCenter && (state.data?.maps || []).length) {
    els.detail.appendChild(make('div', 'gd-hint', '点一个关联文件（画布上的圆点，或上面的「关联文件」列表）看它们和当前文件具体哪些神经元在对应。'));
  }
}

function renderOutlineDetail(node) {
  const map = state.data.map;
  const entry = state.outlineIndex.get(node.outlineId);
  if (node.oKind === 'root') {
    els.detail.appendChild(detailHead('当前文件 · 章节结构', node.color));
    els.detail.appendChild(make('div', 'gd-topic', map.title || '（未命名文件）'));
    els.detail.appendChild(make('div', 'gd-path', map.folder || '未分类'));
    const meta = make('div', 'gd-meta');
    meta.appendChild(make('span', '', `共 ${fmt(node.count)} 个节点`));
    meta.appendChild(make('span', '', `当前显示 ${state.nodes.length} 个气泡 / 节点`));
    if (state.data.counts?.marked) meta.appendChild(make('span', '', `${state.data.counts.marked} 个 🏷 标记分组`));
    els.detail.appendChild(meta);
    const actions = make('div', 'gd-actions');
    const go = make('button', 'btn primary', '🧭 查看这个文件的关联网络');
    go.type = 'button';
    go.addEventListener('click', () => enterFileNetwork(map.id, { push: true }));
    actions.appendChild(go);
    const open = make('button', 'btn', '↗ 在主视图打开这个文件');
    open.type = 'button';
    open.addEventListener('click', () => openMapInMain({ mapId: map.id, topic: map.title || '', kind: 'map' }));
    actions.appendChild(open);
    els.detail.appendChild(actions);
    els.detail.appendChild(make('div', 'gd-hint', '节点多时默认只展开前两层左右：每个气泡 = 一个分支（数字是这一支的节点总数），点气泡展开下一层。在主视图右键节点「🏷 打标记」后，这个节点和全部子节点在网络图里永远合并成一个 🏷 气泡。'));
    const kids = entry?.raw?.children || [];
    els.detail.appendChild(make('div', 'gd-section', `一级分支（${kids.length}）`));
    const list = make('div', 'gd-rel');
    for (const c of kids) {
      const ce = state.outlineIndex.get(c.id);
      const row = make('button', 'gd-rel-row');
      row.type = 'button';
      const has = Boolean(ce?.hasChildren);
      row.appendChild(make('span', 'txt', `${c.mark ? '🏷 ' : ''}${c.mark || c.topic || '（空主题）'}`));
      row.appendChild(make('span', 'mp', `${c.count || 1} 节点`));
      row.title = has ? '展开 / 定位这一支' : '定位这个神经元';
      row.addEventListener('click', () => {
        if (has) toggleOutlineNode(c.id);
        else revealOutline(c.id);
      });
      list.appendChild(row);
    }
    els.detail.appendChild(list);
    return;
  }
  if (node.oKind === 'branch') {
    els.detail.appendChild(detailHead(node.marked ? '🏷 标记分组' : '分支气泡', node.color));
    els.detail.appendChild(make('div', 'gd-topic', node.marked ? `🏷 ${node.mark}` : node.topic));
    if (node.marked) els.detail.appendChild(make('div', 'gd-path', '原标题：' + node.topic));
    const meta = make('div', 'gd-meta');
    meta.appendChild(make('span', '', `${fmt(node.count)} 个节点（含全部子节点）`));
    meta.appendChild(make('span', '', `${node.kidsCount} 个直接子节点`));
    if (node.marked) meta.appendChild(make('span', '', '🏷 已打标记 · 始终合并显示'));
    els.detail.appendChild(meta);
    const actions = make('div', 'gd-actions');
    const btn = make('button', 'btn' + (node.expanded ? '' : ' primary'), node.expanded ? '▾ 收起这一支' : `▸ 展开下一层（${node.kidsCount} 个子节点）`);
    btn.type = 'button';
    btn.addEventListener('click', () => toggleOutlineNode(node.outlineId));
    actions.appendChild(btn);
    els.detail.appendChild(actions);
    els.detail.appendChild(make('div', 'gd-hint', node.marked
      ? '这个节点在主视图里打了 🏷 标记：在网络图里它和全部子节点始终合并成一个节点显示，不随层级展开；点「展开下一层」可临时展开查看。'
      : '气泡把这一支的子节点合并成一个显示（避免一次铺开整棵树），点气泡或上面的按钮展开下一层。要在主视图折叠它：右键节点 → 打标记。'));
    const kids = entry?.raw?.children || [];
    els.detail.appendChild(make('div', 'gd-section', `直接子节点（${kids.length}）`));
    const list = make('div', 'gd-rel');
    for (const c of kids) {
      const ce = state.outlineIndex.get(c.id);
      const row = make('button', 'gd-rel-row');
      row.type = 'button';
      row.appendChild(make('span', 'txt', `${c.mark ? '🏷 ' : ''}${c.mark || c.topic || '（空主题）'}`));
      row.appendChild(make('span', 'mp', ce?.hasChildren ? `${c.count || 1} 节点` : '神经元'));
      row.addEventListener('click', () => revealOutline(c.id));
      list.appendChild(row);
    }
    els.detail.appendChild(list);
    return;
  }
  // 叶子神经元
  els.detail.appendChild(detailHead(node.marked ? '🏷 已标记节点' : '神经元', node.color));
  els.detail.appendChild(make('div', 'gd-topic', node.topic));
  const meta = make('div', 'gd-meta');
  meta.appendChild(make('span', '', `第 ${node.depth + 1} 层`));
  meta.appendChild(make('span', '', `属于《${map.title}》`));
  if (node.marked) meta.appendChild(make('span', '', `🏷 ${node.mark}`));
  els.detail.appendChild(meta);
  const actions = make('div', 'gd-actions');
  const go = make('button', 'btn primary', '🎯 在主视图定位这个神经元');
  go.type = 'button';
  go.addEventListener('click', () => showNodeInMainView({ mapId: map.id, nodeId: node.outlineId, topic: node.topic }));
  actions.appendChild(go);
  const net = make('button', 'btn', '🧭 查看当前文件的关联网络');
  net.type = 'button';
  net.addEventListener('click', () => enterFileNetwork(map.id, { push: true }));
  actions.appendChild(net);
  els.detail.appendChild(actions);
  els.detail.appendChild(make('div', 'gd-hint', '在主视图里右键这个节点可以打 / 取消 🏷 标记；在当前文件网络图里它是否和其它文件有对应，看「关联网络」。'));
}

function renderDetail() {
  els.detail.innerHTML = '';
  if (state.search) { renderSearchPanel(); return; }
  const node = state.selectedKey ? state.byKey.get(state.selectedKey) : null;
  if (!node) { renderPlaceholder(); return; }
  if (node.kind === 'domain') renderDomainDetail(node);
  else if (node.kind === 'group') renderGroupDetail(node);
  else if (node.kind === 'onode') renderOutlineDetail(node);
  else renderFileDetail(node);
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
    text = `《${c.title}》· ${related.length} 个关联文件 · 共 ${total} 条知识链接`;
    if (related.length > RELATED_DIRECT_MAX) {
      const groups = new Set(related.map((m) => m.group)).size;
      text += ` · 文件较多，已按文件夹归成 ${groups} 组（点文件夹看组内文件）`;
    } else if (!related.length) {
      text += ' · 这个文件暂时没有跨文件知识链接';
    }
  } else if (data.scope === 'outline') {
    const c = data.counts || {};
    text = `《${data.map.title}》· 共 ${fmt(c.neurons || 0)} 个节点 · 当前显示 ${state.nodes.length} 个气泡 / 节点 · 点气泡展开下一层`;
    if (c.marked) text += ` · ${c.marked} 个 🏷 标记分组（不随层级展开）`;
  } else {
    const c = data.counts || {};
    text = `全部 ${c.maps ?? data.maps.length} 个文件 · ${(data.domains || []).length} 个领域 · ${c.mapLinks ?? 0} 组跨文件链接`;
    if (state.expandedDomains.size) text += ` · 已展开 ${state.expandedDomains.size} 个领域`;
    else text += ' · 点击领域展开文件夹';
  }
  if (state.search && state.searchHits) {
    text += state.searchHits.length
      ? ` · 搜索「${state.search}」匹配 ${state.searchHits.length} 个`
      : ` · 搜索「${state.search}」没有匹配`;
  }
  els.stats.textContent = text;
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
    const isCenter = state.scope === 'file' && state.mapId === node.mapId;
    add('🧭 查看它的关联网络', () => enterFileNetwork(node.mapId, { push: true }), '以这个文件为中心，看它和哪些文件有知识链接', isCenter);
    if (!isCenter) add('📍 在图中定位这个文件', () => revealFile(node.mapId), '在当前视图里展开并选中它');
    add('↗ 在主视图打开这个文件', () => openMapInMain(node), '让已打开的主视图跳到这个文件，不新开窗口');
    add('🪟 在新窗口打开参考窗', () => openRefForMap(node.mapId), '用独立的完整窗口打开这个文件');
  } else if (node.kind === 'domain') {
    const exp = state.expandedDomains.has(node.key);
    add(exp ? '▾ 收起这个领域' : '▸ 展开这个领域', () => toggleDomain(node.key), '展开后显示里面的文件夹 / 文件');
    add('📂 打开详情', () => setSelected(node.id), '在右侧看这个领域的文件 / 文件夹列表');
  } else if (node.kind === 'group') {
    add('📂 打开详情（看组内文件）', () => setSelected(node.id), '在右侧列出这个文件夹里的文件');
  } else if (node.kind === 'onode') {
    if (node.oKind === 'root') {
      add('🧭 查看这个文件的关联网络', () => enterFileNetwork(node.mapId, { push: true }));
      add('↗ 在主视图打开这个文件', () => openMapInMain({ mapId: node.mapId, topic: node.topic, kind: 'map' }));
      add('🪟 在新窗口打开参考窗', () => openRefForMap(node.mapId));
    } else if (node.oKind === 'branch') {
      add(node.expanded ? '▾ 收起这一支' : '▸ 展开下一层', () => toggleOutlineNode(node.outlineId), node.marked ? '打了标记的节点默认合并显示；展开后可临时查看子节点' : '展开下一层子节点');
      add('🎯 在主视图定位这个节点', () => showNodeInMainView({ mapId: node.mapId, nodeId: node.outlineId, topic: node.topic }), '让已打开的主视图跳到这个节点并聚焦');
      add('🪟 在新窗口打开参考窗', () => openRefForMap(node.mapId, node.outlineId));
    } else {
      add('🎯 在主视图定位这个神经元', () => showNodeInMainView({ mapId: node.mapId, nodeId: node.outlineId, topic: node.topic }), '让已打开的主视图跳到这个节点并聚焦');
      add('🪟 在新窗口打开参考窗', () => openRefForMap(node.mapId, node.outlineId));
    }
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
    draw();
  }
  if (node) showTip(node, sx, sy);
  else hideTip();
}

function handleNodeClick(key) {
  const node = state.byKey.get(key);
  if (!node) return;
  if (node.kind === 'domain') {
    toggleDomain(node.key);
    return;
  }
  if (node.kind === 'onode' && node.oKind === 'branch') {
    toggleOutlineNode(node.outlineId);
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
      setSelected(null);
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
    if (node.kind === 'map') enterFileNetwork(node.mapId, { push: true });
    else if (node.kind === 'onode') {
      if (node.oKind === 'leaf') showNodeInMainView({ mapId: node.mapId, nodeId: node.outlineId, topic: node.topic });
      else if (node.oKind === 'branch') toggleOutlineNode(node.outlineId);
      else enterFileNetwork(node.mapId, { push: true });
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
  });

  els.search.addEventListener('input', () => {
    recomputeMatches(true);
  });
  els.search.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const hits = state.searchHits || [];
      if (hits.length) onSearchPick(hits[0]);
      else if (state.search) toast('没有匹配的结果');
    }
    if (e.key === 'Escape') {
      clearSearch();
      renderDetail();
      renderStats();
      draw();
      els.search.blur();
    }
  });

  els.scope.addEventListener('change', () => {
    const next = ['file', 'outline', 'domains'].includes(els.scope.value) ? els.scope.value : 'domains';
    if (next === state.scope) return;
    closeNodeMenu();
    hideTip();
    const prevScope = state.scope;
    state.selectedKey = null;
    state.hoverKey = null;
    state.navBack = [];
    state.pos.clear();
    clearSearch();
    if (next !== 'domains') {
      const id = state.mapId || state.lastFileMapId;
      if (!id) { toast('先从总览进入一个文件，或从主窗口打开网络图'); updateScopeControls(); return; }
      state.scope = next;
      state.mapId = id;
      state.lastFileMapId = id;
    } else {
      if (prevScope !== 'domains' && state.mapId) state.lastFileMapId = state.mapId;
      state.scope = 'domains';
      state.expandedDomains.clear();
    }
    syncUrl();
    updateScopeControls();
    loadGraph();
    toast(next === 'file' ? '当前文件 · 关联网络' : next === 'outline' ? '当前文件 · 章节结构（点气泡展开下一层）' : '全部文件 · 领域总览（点击领域展开）');
  });

  els.back?.addEventListener('click', () => goBack());
  els.fit.addEventListener('click', () => fitView());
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
        toast('已居中到选中的节点（再按 F 或点「适应」看全部）');
      } else fitView();
      return;
    }
    if (e.key === 'Escape') {
      if (els.nodeMenu && !els.nodeMenu.classList.contains('hidden')) { closeNodeMenu(); return; }
      if (typing) return;
      hideTip();
      if (state.selectedKey) { setSelected(null); return; }
    }
  });

  els.sideToggle?.addEventListener('click', () => toast('点画布上的领域 / 文件 / 气泡查看详情'));

  let resizeTimer = null;
  window.addEventListener('resize', () => {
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
}

function updateNavUI() {
  if (!els.back) return;
  const has = state.navBack.length > 0;
  els.back.classList.toggle('hidden', !has);
  if (has) {
    const prev = state.navBack[state.navBack.length - 1];
    const title = prev.scope === 'file' && prev.mapId ? (state.mapsById.get(prev.mapId)?.title || '上一个文件')
      : prev.scope === 'outline' ? '上一个文件的章节结构' : '领域总览';
    els.back.title = `返回：${title}`;
  }
}

function syncUrl() {
  try {
    if (state.scope === 'file' && state.mapId) history.replaceState(null, '', '/graph?mapId=' + encodeURIComponent(state.mapId));
    else if (state.scope === 'outline' && state.mapId) history.replaceState(null, '', '/graph?scope=outline&mapId=' + encodeURIComponent(state.mapId));
    else history.replaceState(null, '', '/graph');
  } catch { /* ignore */ }
}

// ---------------- 加载 / 同步 ----------------
async function loadGraph({ preserve = false, notify = false, silent = false } = {}) {
  try {
    let data;
    if ((state.scope === 'file' || state.scope === 'outline') && state.mapId) {
      const scope = state.scope;
      const res = await fetch(`/api/graph?scope=${scope}&mapId=` + encodeURIComponent(state.mapId));
      if (res.status === 404) {
        if (!silent) toast('这个文件已不存在，回到领域总览');
        state.scope = 'domains';
        state.navBack = [];
        updateScopeControls();
        syncUrl();
        return loadGraph({ preserve: false, notify: false, silent: true });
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
    if (state.scope === 'file' || state.scope === 'outline') state.lastFileMapId = state.mapId;
    if (state.scope === 'domains') {
      const keys = new Set((data.domains || []).map((d) => d.key));
      state.expandedDomains = new Set([...state.expandedDomains].filter((k) => keys.has(k)));
    }
    indexData(data);
    if (!preserve) {
      state.pos.clear();
      if (state.scope === 'outline') initOutlineExpansion();
    } else if (state.scope === 'outline') {
      state.expandedOutline = new Set([...state.expandedOutline].filter((id) => state.outlineIndex.has(id)));
    }
    resizeCanvas();
    buildView();
    updateScopeControls();
    if (!preserve) fitView();
    else draw();
    if (notify) {
      if (data.scope === 'file') toast(`已刷新：《${data.map.title}》· ${(data.maps || []).length} 个关联文件`);
      else if (data.scope === 'outline') toast(`已刷新：《${data.map.title}》· ${fmt(data.counts?.neurons || 0)} 个节点`);
      else toast(`已刷新：${data.maps.length} 个文件 · ${data.domains.length} 个领域`);
    }
  } catch (err) {
    if (!silent) toast('读取 Neuron 网络失败：' + (err.message || err));
  }
}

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

function boot() {
  updateNarrow();
  if (INIT_MAP_ID) {
    state.scope = INIT_SCOPE === 'outline' ? 'outline' : 'file';
    state.mapId = INIT_MAP_ID;
    state.lastFileMapId = INIT_MAP_ID;
  } else {
    state.scope = 'domains';
    state.mapId = null;
  }
  bindEvents();
  updateScopeControls();
  updateNavUI();
  loadGraph();
  setupLiveSync();
  // 供浏览器端测试与调试读取状态
  window.__neuronGraph = {
    get data() { return state.data; },
    get state() { return state; },
    select(key, opts) { setSelected(key, opts); },
    toggleDomain(key, opts) { toggleDomain(key, opts); },
    toggleOutline(rawId) { toggleOutlineNode(rawId); },
    openFile(id) { enterFileNetwork(id, { push: true }); },
    back() { goBack(); },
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
