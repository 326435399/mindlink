// Neuron 网络图 · 星系视图：逐级钻取（全部星系 → 领域星系 → 文件夹星系 → 文件星系 → 文件内部神经网络）
// - 每一层只画当前星系及它的下一层，点天体 / 顶部层级路径前进（更小星系）或后退（更大星系），转场方向不同
// - 文件内部（outline）= 径向神经网络：根中心 → 一圈一级知识点 → 向外发散的层级树，点节点展开 / 收起，可显示内部知识链接

const PAGE = new URLSearchParams(location.search);
const INIT_MAP_ID = PAGE.get('mapId') || '';
const INIT_SCOPE = (() => {
  const s = PAGE.get('scope');
  if (s === 'outline' && INIT_MAP_ID) return 'outline';
  if (s === 'domains' || s === 'maps') return 'domains';
  if (s === 'file' || s === 'map' || s === 'outline') return INIT_MAP_ID ? 'file' : 'domains';
  return INIT_MAP_ID ? 'file' : 'domains';
})();

// 17 个领域用固定色板（按领域顺序：文件数从多到少）；同一领域的文件夹 / 文件继承同一种颜色（深空底上更亮的星云色）
const DOMAIN_COLORS = [
  '#6ea8ff', '#ffb05c', '#4fe0a1', '#b18cff', '#ff7a86', '#4fd8e8', '#ffd166', '#ff7ac8',
  '#9be564', '#a8b8dc', '#67e8f9', '#e879f9', '#7cf5a0', '#ffb86b', '#5cc8ff', '#ff8fab',
  '#c4b5fd',
];
const MARK_COLOR = '#f5a524';
const INSIDE_KIDS_FIRST = 36;  // 文件内部网络：展开一个节点时首批最多显示的直接子节点
const INSIDE_KIDS_STEP = 48;   // 点「更多」每次再展开的子节点数
const RADIAL_BASE = 185;       // 径向树第 1 层半径
const RADIAL_STEP = 150;       // 径向树每深入一层增加的半径
const REVEAL_MS = 460;        // 进入星系时新天体淡入 / 星门光环时长
const ANIM_MS = 620;          // 镜头拉近 / 拉远时长
const REDUCED_MOTION = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)').matches : false;
const TAU = Math.PI * 2;
const RELATED_DIRECT_MAX = 20; // 关联文件超过 20 个才按文件夹归组（真实库里只有 17 个枢纽文件会触发）
const DOMAIN_DIRECT_MAX = 12;  // 领域内文件 ≤ 12 个时展开直接显示文件，否则按一级文件夹归组
const OUTLINE_AUTO_MAX = 36;   // 章节结构首次加载自动展开到大约这么多项，超过就留给用户点开
const SEARCH_LIMIT = 30;
const FONT = '"Microsoft YaHei", "PingFang SC", "Noto Sans SC", system-ui, sans-serif';

const $ = (id) => document.getElementById(id);
const els = {
  app: $('graphApp'),
  canvas: $('gCanvas'),
  crumb: $('gCrumb'),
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
  scope: INIT_SCOPE, // 'file' | 'outline'（文件内部神经网络） | 'domains'
  mapId: INIT_MAP_ID || null, // 当前文件（关联网络 / 章节结构）的中心文件
  lastFileMapId: INIT_MAP_ID || null,
  data: null,
  mapsById: new Map(),
  domainsByKey: new Map(),
  domainGroups: new Map(), // domainKey -> [{key,label,full,files,fileCount,nodeCount}]
  relIndex: new Map(), // mapId -> Map(otherId -> {mapId,out,in,strength})
  outlineIndex: new Map(), // outline nodeId -> {raw,parentId,depth,order,hasChildren,oKind,label}
  outlineList: [],
  outlineRawById: new Map(), // 内部树 id -> raw
  outlineExpanded: new Set(), // 已展开子节点的 rawId（根默认展开）
  outlineLimits: new Map(), // rawId -> 当前允许显示的子节点上限（超过时出现「还有 N 个」）
  outlineLinks: [], // 文件内部知识链接 [{source,target,bidirectional}]
  outlineLinkAdj: new Map(), // rawId -> Set(rawId)
  outlineCoreId: null,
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
  searchHits: null,
  matches: null, // Set(节点 id)
  matchContainers: null, // Set(可见容器节点 id)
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
  state.outlineRawById = new Map();
  state.outlineLinks = [];
  state.outlineLinkAdj = new Map();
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
      state.outlineRawById.set(raw.id, raw);
      state.outlineList.push(entry);
      for (const c of raw.children || []) walk(c, raw.id, depth + 1);
    };
    if (data.outline) walk(data.outline, null, 0);
    // 文件内部知识链接：只保留两端都在树里的
    const adj = new Map();
    for (const l of data.links || []) {
      if (!l || !state.outlineIndex.has(l.source) || !state.outlineIndex.has(l.target) || l.source === l.target) continue;
      state.outlineLinks.push(l);
      if (!adj.has(l.source)) adj.set(l.source, new Set());
      if (!adj.has(l.target)) adj.set(l.target, new Set());
      adj.get(l.source).add(l.target);
      adj.get(l.target).add(l.source);
    }
    state.outlineLinkAdj = adj;
    apiIndexDomains(data);
  }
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

// 章节结构接口本身不带领域列表；用已知领域表给文件着色的兜底（无则用 0 号星云色）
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

function outlineBranchColor(raw) {
  // 文件内部神经网络配色：同一顶级分支下的节点使用同一色系（更容易看出是哪一支），不同顶级分支颜色不同
  let cur = raw?.id || '';
  let entry = state.outlineIndex.get(cur);
  let guard = 0;
  while (entry && entry.depth > 1 && guard++ < 80) {
    cur = entry.parentId;
    entry = state.outlineIndex.get(cur);
  }
  if (entry && Number.isFinite(entry.order)) return colorOfIndex(entry.order * 4 + 3);
  return colorOfIndex(0);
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

function buildView() {
  const data = state.data;
  const nodes = [];
  const byKey = new Map();
  const membership = [];
  state.containerOf = new Map();
  state.orbits = [];
  state.outlineCoreId = null;
  state._outlineTree = null;
  state._fileFocusEdges = null;
  if (!data) { state.nodes = []; state.byKey = byKey; state.edges = []; state.membership = []; return; }
  const addNode = (n) => { nodes.push(n); byKey.set(n.id, n); return n; };

  if (data.scope === 'file') {
    // 当前文件 · 关联网络：中心是当前文件星系，周围是与它有跨文件知识链接的文件星系 / 文件夹星系
    const c = data.map;
    const related = data.maps || [];
    const fg = state.fileFocusGroup ? relatedGroupMeta(state.fileFocusGroup) : null;
    if (fg) {
      // 已进入某个「关联文件夹星系」：中心文件夹星系 + 组内文件恒星，点文件进入单个文件的星系网络
      const core = addNode({
        id: 'group:' + fg.key, kind: 'group', key: fg.key, domainKey: fg.domainKey, domainIndex: fg.domainIndex,
        topic: fg.label, full: fg.full, color: colorOfIndex(fg.domainIndex),
        fileCount: fg.files.length,
        nodeCount: fg.files.reduce((s, m) => s + (m.nodeCount || 0), 0),
        weight: fg.files.reduce((s, m) => s + relStrength(c.id, m.id), 0),
        r: clamp(20 + Math.sqrt(fg.files.length) * 1.7, 24, 40), isCore: true, isRelatedGroup: true,
      });
      const sorted = [...fg.files].sort((a, b) => (relStrength(c.id, b.id) - relStrength(c.id, a.id)) || String(a.title || '').localeCompare(String(b.title || ''), 'zh'));
      const edges = [];
      for (const m of sorted) {
        const st = relStrength(c.id, m.id);
        const n = mapNodeFrom(m, { strength: st, r: clamp(7.5 + Math.log2(st + 1) * 1.25, 8, 15) });
        n.parentId = core.id;
        addNode(n);
        state.containerOf.set(m.id, n.id);
        membership.push({ source: core.id, target: n.id, orbit: true });
        edges.push({ source: core.id, target: n.id, weight: Math.max(1, st), neuron: true });
      }
      state._fileFocusEdges = edges;
    } else {
      const centerNode = mapNodeFrom(c, { isCenter: true, strength: totalLinkStrength(c.id), r: 26 });
      addNode(centerNode);
      state.containerOf.set(c.id, centerNode.id);
      if (related.length <= RELATED_DIRECT_MAX) {
        for (const m of related) {
          const st = relStrength(c.id, m.id);
          const n = mapNodeFrom(m, { strength: st, r: clamp(7.5 + Math.log2(st + 1) * 1.25, 8, 15) });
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
          state.containerOf.set(m.id, 'group:' + m.group);
        }
        for (const g of groups.values()) {
          g.r = clamp(11 + Math.sqrt(g.fileCount) * 1.8, 13, 26);
          addNode(g);
          membership.push({ source: centerNode.id, target: g.id, orbit: true });
        }
      }
    }
  } else if (data.scope === 'outline') {
    // 当前文件内部 · 神经网络：从根节点出发，一圈一级知识点，展开节点后子节点向外一层层发散；支持折叠
    const map = data.map;
    state.outlineExpanded.add(data.outline.id);
    let visOrder = 0;
    const makeNode = (raw, { depth, parentId, isRoot = false, kidsCount, expanded = false, hiddenKids = 0 }) => {
      const hasChildren = kidsCount > 0;
      const marked = Boolean(raw.mark) && !isRoot;
      const color = isRoot ? colorOfIndex(map.domainIndex ?? 0) : (marked ? MARK_COLOR : outlineBranchColor(raw));
      const entry = state.outlineIndex.get(raw.id);
      return {
        id: 'o:' + raw.id, kind: 'onode',
        oKind: isRoot ? 'root' : hasChildren ? 'branch' : 'leaf',
        isCore: isRoot,
        outlineId: raw.id, mapId: map.id,
        topic: isRoot ? (map.title || raw.topic || '（空主题）') : (raw.topic || '（空主题）'),
        mark: Boolean(raw.mark) ? raw.mark : '',
        label: raw.mark || raw.topic || '（空主题）',
        count: raw.count || 1,
        kidsCount, shownKids: kidsCount, hiddenKids,
        hasChildren, expanded, depth,
        order: entry ? entry.order : visOrder++,
        parentId,
        marked,
        color,
        r: isRoot
          ? 20
          : hasChildren
            ? clamp(6.2 + Math.log2((raw.count || 1) + 1) * 1.65, 7.6, 16)
            : (marked ? 7.2 : 4.8),
      };
    };
    const visit = (raw, depth, parentId, isRoot) => {
      const kids = Array.isArray(raw.children) ? raw.children : [];
      const open = isRoot || (state.outlineExpanded.has(raw.id) && kids.length > 0);
      const limit = Math.max(INSIDE_KIDS_FIRST, state.outlineLimits.get(raw.id) || 0);
      const shown = open ? kids.slice(0, limit) : [];
      const hidden = kids.length - shown.length;
      const node = addNode(makeNode(raw, { depth, parentId, isRoot, kidsCount: kids.length, expanded: open, hiddenKids: hidden }));
      node.shownKids = open ? shown.length : 0;
      const childTrees = [];
      if (open) {
        for (const c of shown) {
          const t = visit(c, depth + 1, node.id, false);
          membership.push({ source: node.id, target: t.node.id, tree: true });
          childTrees.push(t);
        }
        if (hidden > 0) {
          const rest = kids.length - shown.length;
          const more = addNode({
            id: 'o-more:' + raw.id, kind: 'more', moreKind: 'outlineKids',
            outlineParentId: raw.id, mapId: map.id,
            topic: `还有 ${rest} 个子节点…`, label: `还有 ${rest} 个子节点…`,
            depth: depth + 1, order: 90000 + visOrder++, parentId: node.id,
            color: '#9fb2d8', r: 9, count: rest, hasChildren: false, expanded: false,
            mark: '', marked: false, kidsCount: 0, hiddenKids: rest, oKind: 'more',
          });
          membership.push({ source: node.id, target: more.id, tree: true });
          childTrees.push({ node: more, children: [], weight: 1, pseudo: true });
        }
      }
      const weight = childTrees.length ? childTrees.reduce((s, c) => s + c.weight, 0) : 1;
      return { node, children: childTrees, weight, pseudo: false };
    };
    const tree = visit(data.outline, 0, null, true);
    state._outlineTree = tree;
    state.outlineCoreId = tree.node.id;
  } else {
    const doms = data.domains || [];
    const activeDomain = [...state.expandedDomains][0] || null;
    if (!activeDomain) {
      // 全部星系总览：17 个领域星系围成一圈，星系之间是跨文件知识链接
      for (const m of data.maps || []) state.containerOf.set(m.id, 'domain:' + m.domain);
      for (const d of doms) {
        addNode({
          id: 'domain:' + d.key, kind: 'domain', key: d.key,
          topic: d.label, full: d.title || d.key,
          fileCount: d.fileCount || 0, nodeCount: d.nodeCount || 0,
          domainIndex: d.index || 0, color: colorOfIndex(d.index || 0),
          r: clamp(20 + Math.sqrt(d.fileCount || 1) * 1.75, 23, 48),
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
        r: clamp(24 + Math.sqrt(d.fileCount || 1) * 1.3, 28, 46),
        expanded: true, isHub: true, isCore: true,
      });
      const direct = (d.fileCount || 0) <= DOMAIN_DIRECT_MAX;
      if (direct) {
        for (const m of data.maps || []) {
          if (m.domain !== d.key) continue;
          const st = totalLinkStrength(m.id);
          const n = addNode(mapNodeFrom(m, { strength: st, r: clamp(7.5 + Math.log2(st + 1) * 1.0, 8, 14) }));
          n.parentId = core.id;
          state.containerOf.set(m.id, n.id);
          membership.push({ source: core.id, target: n.id, orbit: true });
        }
      } else {
        const groups = state.domainGroups.get(d.key) || [];
        const shown = groups.slice(0, 44);
        for (const g of shown) {
          const node = addNode({
            id: 'group:' + g.key, kind: 'group', key: g.key, domainKey: d.key, domainIndex: d.index || 0,
            topic: g.label, full: g.full, color: colorOfIndex(d.index || 0),
            fileCount: g.fileCount, nodeCount: g.nodeCount, weight: 0,
            r: clamp(13 + Math.sqrt(g.fileCount) * 2.1, 15, 28), parentId: core.id,
          });
          membership.push({ source: core.id, target: node.id, orbit: true });
          for (const m of g.files) state.containerOf.set(m.id, node.id);
        }
        const rest = groups.slice(44);
        if (rest.length) {
          const restNode = addNode({
            id: 'group-more:' + d.key, kind: 'more', moreKind: 'groups', domainKey: d.key,
            topic: `还有 ${rest.length} 个文件夹…`, label: `还有 ${rest.length} 个文件夹`, groups: rest,
            color: colorOfIndex(d.index || 0), r: 15, parentId: core.id,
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
        r: clamp(22 + Math.sqrt(g.fileCount) * 1.6, 26, 40), isCore: true,
      });
      const files = [...g.files].sort((a, b) => ((b.nodeCount || 0) - (a.nodeCount || 0)) || String(a.title || '').localeCompare(String(b.title || ''), 'zh'));
      const shown = files.slice(0, 80);
      for (const m of shown) {
        const st = totalLinkStrength(m.id);
        const n = addNode(mapNodeFrom(m, { strength: st, r: clamp(7.5 + Math.log2((m.nodeCount || 0) + 1) * 0.8, 8, 14) }));
        n.parentId = core.id;
        state.containerOf.set(m.id, n.id);
        membership.push({ source: core.id, target: n.id, orbit: true });
      }
      const restFiles = files.slice(shown.length);
      if (restFiles.length) {
        const more = addNode({
          id: 'file-more:' + g.key, kind: 'more', moreKind: 'files', files: restFiles,
          topic: `还有 ${restFiles.length} 个文件…`, label: `还有 ${restFiles.length} 个文件`,
          color: colorOfIndex(d?.index || 0), r: 14, parentId: core.id,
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
    // 文件内部知识链接：只画两端当前都可见的神经元
    for (const l of data.links || []) {
      const s = 'o:' + l.source;
      const t = 'o:' + l.target;
      if (!byKey.has(s) || !byKey.has(t)) continue;
      edges.push({ source: s, target: t, weight: 1, neuron: true, bidirectional: Boolean(l.bidirectional) });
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
  recomputeMatches(false);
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

/** 文件内部径向树：根在中心，展开的子节点按可见子树大小为扇区向外一层层发散 */
function layoutOutlineRadial(tree) {
  if (!tree) return;
  const radOf = (depth) => (depth <= 0 ? 0 : RADIAL_BASE + (depth - 1) * RADIAL_STEP);
  const root = tree.node;
  root.x = 0; root.y = 0; root.angle = -Math.PI / 2; root.ringR = 0;
  const assign = (t, a0, a1) => {
    if (!t.children.length) return;
    const total = t.children.reduce((s, c) => s + c.weight, 0) || 1;
    let cur = a0;
    for (const c of t.children) {
      const span = ((a1 - a0) * c.weight) / total;
      const mid = cur + span / 2;
      const rad = radOf(c.node.depth) * (c.pseudo ? 0.94 : 1);
      c.node.x = Math.cos(mid) * rad;
      c.node.y = Math.sin(mid) * rad;
      c.node.angle = mid;
      c.node.ringR = rad;
      assign(c, cur, cur + span);
      cur += span;
    }
  };
  const kids = tree.children;
  if (!kids.length) return;
  const total = kids.reduce((s, c) => s + c.weight, 0) || 1;
  const firstSpan = (TAU * kids[0].weight) / total;
  // 让第一个子节点中心正好朝上，整圈按扇区权重绕满 360°
  let cur = -Math.PI / 2 - firstSpan / 2;
  for (const c of kids) {
    const span = (TAU * c.weight) / total;
    const mid = cur + span / 2;
    const rad = radOf(c.node.depth);
    c.node.x = Math.cos(mid) * rad;
    c.node.y = Math.sin(mid) * rad;
    c.node.angle = mid;
    c.node.ringR = rad;
    assign(c, cur, cur + span);
    cur += span;
  }
}

function layoutView() {
  const nodes = state.nodes;
  const data = state.data;
  if (!data || !nodes.length) return;
  for (const n of nodes) n.ringR = 0;
  if (data.scope === 'outline') {
    layoutOutlineRadial(state._outlineTree);
  } else if (data.scope === 'file') {
    if (state.fileFocusGroup) {
      // 关联文件夹星系内部：文件夹核居中，组内关联文件恒星围成一圈
      const core = nodes.find((n) => n.isCore) || nodes[0];
      core.x = 0; core.y = 0; core.angle = -Math.PI / 2;
      const others = nodes.filter((n) => n !== core).sort((a, b) => ((b.strength || 0) - (a.strength || 0)) || String(a.topic || '').localeCompare(String(b.topic || ''), 'zh'));
      if (others.length) ringPack(others, { startR: others.length <= 4 ? 200 : others.length <= 8 ? 235 : 260, minArc: 102, gap: 92 });
    } else {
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
function drawHaloText(ctx, text, x, y, { size = 11.5, weight = '', color = '#e9efff', align = 'center', baseline = 'top', halo = 'rgba(4,9,20,0.9)' } = {}) {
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
      a: 0.22 + rnd() * 0.62,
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
    ctx.fillStyle = s.warm ? '#ffe8c8' : (s.depth > 0.78 ? '#dbe8ff' : '#a9c0ee');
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
  g.addColorStop(0, hexAlpha(color, 0.34));
  g.addColorStop(0.34, hexAlpha(color, 0.15));
  g.addColorStop(0.68, hexAlpha(color, 0.05));
  g.addColorStop(1, hexAlpha(color, 0));
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(x, y, R * 3.2, 0, TAU);
  ctx.fill();
  for (const [rk, alpha, lw] of [[1.72, 0.34, 1.15], [2.24, 0.18, 0.9]]) {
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
  const dust = mixHex(color, '#ffffff', 0.62);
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
  bg.addColorStop(0.26, mixHex(color, '#ffffff', 0.52));
  bg.addColorStop(0.7, color);
  bg.addColorStop(1, mixHex(color, '#050912', 0.55));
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
  g.addColorStop(0, hexAlpha(color, 0.42));
  g.addColorStop(0.4, hexAlpha(color, 0.14));
  g.addColorStop(1, hexAlpha(color, 0));
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(x, y, R * 3.4, 0, TAU);
  ctx.fill();
  g = ctx.createRadialGradient(x - R * 0.3, y - R * 0.34, R * 0.05, x, y, R);
  g.addColorStop(0, '#ffffff');
  g.addColorStop(0.32, mixHex(color, '#ffffff', 0.55));
  g.addColorStop(0.8, color);
  g.addColorStop(1, mixHex(color, '#050912', 0.4));
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(x, y, R, 0, TAU);
  ctx.fill();
  if (glint && R >= 4) {
    ctx.save();
    ctx.strokeStyle = hexAlpha(mixHex(color, '#ffffff', 0.7), 0.5);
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
  ctx.fillStyle = 'rgba(7,13,28,0.9)';
  ctx.fill();
  ctx.strokeStyle = hexAlpha(color, 0.95);
  ctx.lineWidth = 1.4;
  ctx.stroke();
  ctx.fillStyle = mixHex(color, '#ffffff', 0.65);
  ctx.font = `700 13px ${FONT}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('›', x + 0.6, y - 0.4);
}

function drawToggleBadge(ctx, x, y, color, expanded) {
  ctx.save();
  ctx.beginPath();
  ctx.arc(x, y, 7.4, 0, TAU);
  ctx.fillStyle = 'rgba(6,11,24,0.94)';
  ctx.fill();
  ctx.strokeStyle = expanded ? hexAlpha(color, 0.95) : hexAlpha(mixHex(color, '#ffffff', 0.35), 0.95);
  ctx.lineWidth = 1.4;
  ctx.stroke();
  ctx.strokeStyle = expanded ? hexAlpha(color, 0.95) : '#eaf2ff';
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

  // ---- 树状边（文件内部神经网络的父子连接；包含关系虚线保留兼容）----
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
      ctx.strokeStyle = hot ? 'rgba(160,195,255,0.9)' : 'rgba(120,150,215,0.5)';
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
  for (const e of state.edges) {
    const s = byKey.get(e.source);
    const t = byKey.get(e.target);
    if (!s || !t) continue;
    const a = worldToScreen(s.x, s.y);
    const b = worldToScreen(t.x, t.y);
    const incident = Boolean(active && (e.source === active.id || e.target === active.id));
    let alpha = 1;
    if (active && !incident) alpha = 0.14;
    if (matches) {
      const onMatch = matches.has(e.source) || matches.has(e.target) || matchContainers?.has(e.source) || matchContainers?.has(e.target);
      if (!onMatch && !incident) alpha = Math.min(alpha, 0.1);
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
      ctx.fillStyle = incident ? 'rgba(30,64,140,0.95)' : 'rgba(9,16,36,0.88)';
      roundRectPath(ctx, cv.lx - tw / 2 - 5, cv.ly - 8.5, tw + 10, 17, 8);
      ctx.fill();
      ctx.strokeStyle = incident ? 'rgba(150,190,255,0.85)' : 'rgba(120,150,220,0.35)';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = incident ? '#eaf2ff' : '#a9bde3';
      ctx.fillText(txt, cv.lx, cv.ly + 0.5);
      ctx.restore();
    }
  }

  // ---- 天体（星系 / 恒星）----
  const rank = (n) => (n.kind === 'domain' ? 0 : n.kind === 'group' ? 1 : n.kind === 'onode' && (n.oKind === 'root' || n.oKind === 'branch' || n.marked) ? 1 : n.kind === 'more' ? 2 : 3)
    + (n.id === state.selectedKey || n.id === state.hoverKey ? 20 : 0);
  const order = [...nodes].sort((a, b) => rank(a) - rank(b));
  const mapStars = nodes.filter((n) => n.kind === 'map' && !n.isCenter).length;
  const multiMap = mapStars > 12;
  const manyMaps = mapStars > 24; // 几十个文件恒星时不逐个铺标签：放大 / 悬停 / 选中才显示文件名
  const multiGroup = nodes.filter((n) => n.kind === 'group').length > 14;
  const leafStars = nodes.filter((n) => n.kind === 'onode' && n.oKind === 'leaf').length;
  const manyLeaves = leafStars > 30;
  const neuronNodes = state.scope === 'outline' ? nodes.filter((n) => n.kind === 'onode' && n.oKind !== 'root').length : 0;
  const manyNeurons = neuronNodes > 130; // 内部网络展开很多节点时，深处的小标签先隐藏，放大 / 悬停 / 选中再显示

  order.forEach((n, idx) => {
    const p = worldToScreen(n.x, n.y);
    if (p.x < -180 || p.x > w + 180 || p.y < -180 || p.y > h + 180) return;
    const app = nodeAppear(idx);
    if (app <= 0.001) return;
    let alpha = 1;
    if (active && !around.has(n.id)) alpha = 0.28;
    if (matches) {
      const hitNode = matches.has(n.id) || (matchContainers && matchContainers.has(n.id) && n.kind !== 'map' && !(n.kind === 'onode' && n.oKind === 'leaf'));
      if (!hitNode && !(around && around.has(n.id) && active)) alpha = Math.min(alpha, 0.22);
    }
    const r = Math.max(3.2, n.r * k * (0.66 + 0.34 * app));
    const isSel = state.selectedKey === n.id;
    const isHover = state.hoverKey === n.id;
    const isGalaxy = n.kind === 'domain' || n.kind === 'group'
      || (n.kind === 'onode' && n.oKind === 'root')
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
    } else if (n.kind === 'onode' && n.oKind === 'branch') {
      // 内部网络的分支神经元：发光球体 + 外圈细环（展开时亮环，折叠时虚环）
      drawStar(ctx, p.x, p.y, r, n.color, { glint: false });
      ctx.beginPath();
      ctx.arc(p.x, p.y, r + 3.2, 0, TAU);
      ctx.strokeStyle = hexAlpha(mixHex(n.color, '#ffffff', 0.3), n.expanded ? 0.9 : 0.42);
      ctx.lineWidth = n.expanded ? 1.7 : 1.1;
      if (!n.expanded) ctx.setLineDash([2.5, 3]);
      ctx.stroke();
      if (!n.expanded) ctx.setLineDash([]);
    } else {
      drawStar(ctx, p.x, p.y, r, n.color, { glint: n.kind === 'map' || (n.kind === 'onode' && n.oKind === 'leaf' && r >= 5.5 && (isSel || isHover)) });
    }

    if (isSel || isHover) {
      const col = n.marked ? MARK_COLOR : n.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, r + 4, 0, TAU);
      ctx.strokeStyle = isSel ? hexAlpha(mixHex(col, '#ffffff', 0.35), 0.95) : hexAlpha(col, 0.72);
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

    // 可钻取的星系 / 文件夹：右上角小「›」徽标；文件内部的分支节点用「+ / −」表示展开 / 收起
    const canEnter = (n.kind === 'domain' && !n.expanded)
      || (n.kind === 'group' && !n.isCore)
      || (n.kind === 'map' && n.isCenter);
    if (canEnter) drawEnterBadge(ctx, p.x + r * 0.78, p.y - r * 0.78, n.color);
    if (n.kind === 'onode' && n.oKind === 'branch' && n.hasChildren) {
      drawToggleBadge(ctx, p.x + r * 0.86, p.y - r * 0.86, n.color, n.expanded);
    }

    // 标签
    if (n.kind === 'domain') {
      const size = clamp(13 * Math.sqrt(k), 10, 14);
      drawHaloText(ctx, truncate(n.topic, 12), p.x, p.y + r + 7, { size, weight: '600', color: isSel ? '#b9d3ff' : '#eef3ff' });
      drawHaloText(ctx, n.isCore ? `${n.fileCount} 个文件 · 当前星系` : `${n.fileCount} 个文件 · 点击进入`, p.x, p.y + r + 7 + size + 3, { size: clamp(10 * Math.sqrt(k), 8.4, 10.6), color: '#8fa3c9' });
    } else if (n.kind === 'group') {
      const size = clamp(12 * Math.sqrt(k), 9.4, 13.2);
      const color = isSel ? '#b9d3ff' : '#e6edff';
      const lines = wrap2(n.topic, multiGroup ? 10 : 12);
      let ly = p.y + r + 7;
      drawHaloText(ctx, lines[0], p.x, ly, { size, weight: '600', color });
      if (lines[1]) { ly += size * 1.16; drawHaloText(ctx, lines[1], p.x, ly, { size, weight: '600', color }); }
      const sub = n.isCore ? `${n.fileCount} 个文件 · 当前文件夹` : (multiGroup ? `${n.fileCount} 个文件` : `${n.fileCount} 个文件 · 点击进入`);
      drawHaloText(ctx, sub, p.x, ly + size + 3, { size: clamp(9.8 * Math.sqrt(k), 8.2, 10.5), color: '#8fa3c9' });
    } else if (n.kind === 'onode') {
      const showLabel = !manyNeurons || isSel || isHover || n.depth <= 2 || k >= 0.95 || Boolean(matches && matches.has(n.id));
      if (n.oKind === 'root') {
        const size = clamp(14 * Math.sqrt(k), 10, 14.8);
        drawHaloText(ctx, truncate(n.topic, 22), p.x, p.y + r + 6, { size, weight: '600', color: isSel ? '#b9d3ff' : '#f3f7ff' });
        drawHaloText(ctx, `共 ${fmt(n.count)} 个节点 · ${state.edges.length} 条内部链接 · 点节点展开 / 收起`, p.x, p.y + r + 6 + size + 3, { size: clamp(9.8 * Math.sqrt(k), 8.2, 10.6), color: '#8fa3c9' });
      } else if (n.oKind === 'branch' || n.marked) {
        const size = clamp(11.4 * Math.sqrt(k), 8.9, 12.6);
        const color = n.marked ? '#ffc078' : (isSel ? '#b9d3ff' : '#e2ebff');
        const lines = wrap2(`${n.marked ? '🏷 ' : ''}${n.label}`, 12);
        let ly = p.y + r + 6;
        if (showLabel) {
          drawHaloText(ctx, lines[0], p.x, ly, { size, weight: '600', color });
          if (lines[1]) { ly += size * 1.16; drawHaloText(ctx, lines[1], p.x, ly, { size, weight: '600', color }); }
        } else {
          ly -= 2;
        }
        if (n.depth <= 1 || isSel || isHover) {
          const sub = n.expanded ? `${n.kidsCount} 个子节点 · 点击收起` : `${n.kidsCount} 个子节点 · 点击展开`;
          drawHaloText(ctx, sub, p.x, ly + size + 2.5, { size: clamp(9.4 * Math.sqrt(k), 8, 10.2), color: n.marked ? '#d9a05c' : '#8fa3c9' });
        }
      } else if (showLabel) {
        const size = clamp(10.8 * Math.sqrt(k), 8.4, 12);
        const lines = wrap2(n.topic, 11);
        const color = isSel ? '#b9d3ff' : '#d7e2fb';
        drawHaloText(ctx, lines[0], p.x, p.y + r + 4.5, { size, weight: isSel ? '600' : '', color });
        if (lines[1]) drawHaloText(ctx, lines[1], p.x, p.y + r + 4.5 + size * 1.15, { size, weight: isSel ? '600' : '', color });
      }
    } else if (n.kind === 'more') {
      const size = clamp(11.2 * Math.sqrt(k), 9, 12.4);
      const lines = wrap2(n.topic, 13);
      drawHaloText(ctx, lines[0], p.x, p.y + r + 6, { size, weight: '600', color: '#b9c8e6' });
      if (lines[1]) drawHaloText(ctx, lines[1], p.x, p.y + r + 6 + size * 1.16, { size, weight: '600', color: '#b9c8e6' });
    } else {
      const size = clamp((n.isCenter ? 15 : 11.8) * Math.sqrt(k), 9.2, n.isCenter ? 15.5 : 13.2);
      const maxChars = n.isCenter ? 20 : (multiMap ? 11 : 13);
      const color = isSel ? '#b9d3ff' : '#e6edff';
      const weight = n.isCenter || isSel ? '600' : '';
      if (n.isCenter) {
        drawHaloText(ctx, truncate(n.topic, maxChars), p.x, p.y + r + 6, { size, weight, color: '#f4f7ff' });
        drawHaloText(ctx, `${fmt(n.nodeCount)} 个节点 · 当前文件星系`, p.x, p.y + r + 6 + size + 3, { size: clamp(10 * Math.sqrt(k), 8.5, 10.6), color: '#8fa3c9' });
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
      ctx.strokeStyle = 'rgba(255,190,90,0.95)';
      ctx.lineWidth = 2.2;
      ctx.stroke();
    } else if (matches && matchContainers && matchContainers.has(n.id) && !(n.kind === 'onode' && n.oKind === 'leaf')) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, r + 7, 0, TAU);
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = 'rgba(255,190,90,0.85)';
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
        ctx.strokeStyle = dirOut ? 'rgba(255,205,140,0.9)' : 'rgba(150,215,255,0.95)';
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
        g.addColorStop(0, `rgba(255,205,140,${0.16 * (1 - t)})`);
        g.addColorStop(1, 'rgba(255,205,140,0)');
      } else {
        g.addColorStop(0, `rgba(125,195,255,${0.24 * (1 - t)})`);
        g.addColorStop(0.4, `rgba(130,170,255,${0.1 * (1 - t)})`);
        g.addColorStop(1, 'rgba(125,195,255,0)');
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
    if (node.expanded) lines.push({ text: '当前所在领域星系；点上方层级回到「全部星系」' });
    else lines.push({ text: `点击进入这个星系（${node.fileCount} 个文件）` });
  } else if (node.kind === 'group') {
    lines.push({ text: `${node.topic} · ${node.fileCount} 个文件 · ${fmt(node.nodeCount)} 个节点`, strong: true });
    if (state.scope === 'domains') {
      lines.push({ text: node.isCore ? '当前文件夹星系；点上方层级回到领域星系' : '点击进入这个文件夹星系（更小星系）' });
    } else if (state.scope === 'file') {
      if (state.fileFocusGroup === node.key) lines.push({ text: `当前关联文件夹星系（${node.fileCount} 个文件）· 点击回到上层文件星系` });
      else lines.push({ text: `与当前文件共 ${node.weight || 0} 条链接 · 点击进入这个关联文件夹星系（${node.fileCount} 个文件）` });
    } else {
      lines.push({ text: `点击进入这个文件夹星系（${node.fileCount} 个文件）` });
    }
  } else if (node.kind === 'onode') {
    if (node.oKind === 'root') {
      lines.push({ text: `《${node.topic}》· 共 ${fmt(node.count)} 个节点`, strong: true });
      lines.push({ text: '文件内部神经网络：一圈一级知识点，点节点展开下一层；顶部层级随时跳回文件 / 更大星系' });
    } else if (node.oKind === 'branch' || node.marked) {
      lines.push({ text: `${node.marked ? '🏷 ' : ''}${node.marked ? node.mark : node.topic} · ${fmt(node.count)} 个节点（含子节点）`, strong: true });
      lines.push({ text: node.expanded ? `已展开 ${node.shownKids} / ${node.kidsCount} 个子节点 · 点击收起` : `点击展开 ${node.kidsCount} 个子节点（向外发散）` });
    } else if (node.oKind === 'more') {
      lines.push({ text: node.topic, strong: true });
      lines.push({ text: '这一层节点较多，只画出了前一部分；可用上方搜索框或主视图定位其余节点' });
    } else {
      lines.push({ text: node.topic, strong: true });
      lines.push({ text: `第 ${node.depth + 1} 层 · ${node.marked ? '🏷 已打标记 · ' : ''}单击看详情 · 双击在主视图定位` });
    }
  } else if (node.kind === 'more') {
    lines.push({ text: node.topic, strong: true });
    if (node.moreKind === 'outlineKids') lines.push({ text: '点击再显示下一批子节点（也可用上方搜索直达）' });
    else lines.push({ text: node.moreKind === 'groups' ? '文件夹太多，画布只画出前 44 个；其余文件夹在右侧列表里' : '这一层太多，画布只画出前一部分；其余在右侧列表里' });
  } else {
    const rel = state.relIndex.get(node.mapId);
    let total = 0;
    if (rel) for (const r of rel.values()) total += r.strength;
    lines.push({ text: node.topic, strong: true });
    lines.push({ text: `${node.folder || '未分类'} · ${fmt(node.nodeCount)} 个节点 · ${rel?.size || 0} 个关联文件 / ${total} 条链接` });
    if (state.scope === 'file') {
      if (node.isCenter) lines.push({ text: '当前文件星系（中心）· 点击进入文件内部神经网络（更小星系）' });
      else lines.push({ text: `与当前文件 ${relStrength(state.mapId, node.mapId)} 条链接 · 单击看对应神经元 · 双击进入它的星系网络` });
    } else {
      lines.push({ text: '单击看详情 · 双击进入它的星系网络' });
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

// ---------------- 选中 / 进入星系 / 层级路径（面包屑）与方向化钻取 ----------------
function setSelected(key, { center = false, zoom = null } = {}) {
  if (key && !state.byKey.has(key)) key = null;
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
  if (state.scope === 'outline') renderCrumbs();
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

/** 面包屑：始终完整显示层级路径（全部星系 › 领域 › 文件夹 › 文件 › 内部神经网络 › 节点链…） */
function buildCrumbs() {
  const trail = [{ kind: 'all', label: '全部星系', icon: '✦' }];
  if (!state.data) return trail;
  if (state.scope === 'domains') {
    const dk = [...state.expandedDomains][0] || null;
    if (dk) {
      const d = state.domainsByKey.get(dk) || state.data.domains?.find((x) => x.key === dk);
      trail.push({ kind: 'domain', key: dk, label: d?.label || dk, icon: '🌌' });
      if (state.focusGroupKey) {
        const g = (state.domainGroups.get(dk) || []).find((x) => x.key === state.focusGroupKey);
        if (g) trail.push({ kind: 'group', key: g.key, domainKey: dk, label: g.label, icon: '📁' });
      }
    }
    return trail;
  }
  const ctx = state.fileCrumbCtx || crumbCtxFromMeta(state.data.map);
  if (ctx) {
    trail.push({ kind: 'domain', key: ctx.domainKey, label: ctx.domainLabel, icon: '🌌' });
    if (ctx.groupKey) trail.push({ kind: 'group', key: ctx.groupKey, domainKey: ctx.domainKey, label: ctx.groupLabel, icon: '📁' });
  }
  if (state.scope === 'file') {
    trail.push({ kind: 'file', mapId: state.mapId, label: state.data.map?.title || state.mapsById.get(state.mapId)?.title || '文件', icon: '✦' });
    if (state.fileFocusGroup) {
      const fg = relatedGroupMeta(state.fileFocusGroup);
      trail.push({ kind: 'relatedGroup', mapId: state.mapId, groupKey: state.fileFocusGroup, label: fg?.label || '关联文件夹', icon: '📁' });
    }
    return trail;
  }
  // 文件内部神经网络
  const map = state.data.map;
  trail.push({ kind: 'file', mapId: map?.id || state.mapId, label: map?.title || '当前文件', icon: '✦' });
  trail.push({ kind: 'insideRoot', mapId: map?.id, label: '内部神经网络', icon: '🧠' });
  const sel = state.selectedKey && state.selectedKey.startsWith('o:') ? state.selectedKey.slice(2) : null;
  if (sel && state.data.outline && sel !== state.data.outline.id) {
    const chain = [];
    let cur = sel;
    let guard = 0;
    while (cur && guard++ < 80) {
      const e = state.outlineIndex.get(cur);
      if (!e || e.depth === 0) break;
      chain.unshift(e);
      cur = e.parentId;
    }
    for (const e of chain) trail.push({ kind: 'insideNode', mapId: map?.id, nodeId: e.raw.id, label: e.label || '节点', icon: '✦' });
  }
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
    if (item.icon) btn.appendChild(make('span', 'gc-ico', item.icon));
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
    toast('↑ 回到文件内部神经网络根节点');
    focusOutlineRoot({ dir: 'out' });
    return;
  }
  if (item.kind === 'insideNode') {
    revealOutline(item.nodeId, { dir: 'out', silent: true, keepView: false });
  }
}

// ---------------- 领域星系：全部 → 领域 → 文件夹（点击 = 进入更小星系，层级 = 回到更大星系） ----------------
function exitDomainsToAll(opts = {}) {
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

// ---------------- 文件内部神经网络：展开 / 收起节点、定位、回到根 ----------------
function outlineKidsOf(raw) {
  return raw && Array.isArray(raw.children) ? raw.children : [];
}

/** 收起或展开内部网络里的一个节点（点有子节点的节点 = 切换；折叠/展开镜头分别向外 / 向内） */
function toggleOutlineNode(rawId, opts = {}) {
  if (state.scope !== 'outline') return false;
  const entry = state.outlineIndex.get(rawId);
  if (!entry) return false;
  const kids = outlineKidsOf(entry.raw);
  if (entry.depth === 0) {
    setSelected('o:' + rawId);
    return false;
  }
  if (!kids.length) {
    setSelected('o:' + rawId);
    return false;
  }
  const willExpand = !state.outlineExpanded.has(rawId);
  const fp = state.byKey.has('o:' + rawId) ? focusPointOf('o:' + rawId) : null;
  transitionInto(() => {
    if (willExpand) state.outlineExpanded.add(rawId);
    else state.outlineExpanded.delete(rawId);
    state.pos.clear();
    clearSearch();
    state.selectedKey = 'o:' + rawId;
    state.pairToken++;
    els.app.classList.toggle('has-sel', true);
    buildView();
  }, { focus: fp, dir: willExpand ? 'in' : 'out' });
  if (!opts.silent) {
    toast(willExpand
      ? `↓ 展开下一层：「${truncate(entry.label, 14)}」的 ${Math.min(kids.length, Math.max(INSIDE_KIDS_FIRST, state.outlineLimits.get(rawId) || 0))} 个子节点`
      : `↑ 收起：「${truncate(entry.label, 14)}」（镜头向外回到整体）`);
  }
  return willExpand;
}

/** 旧接口名：点分支 = 展开 / 收起（保留给外部脚本） */
function enterOutlineBranch(rawId, opts = {}) {
  return toggleOutlineNode(rawId, opts);
}

/** 「还有 N 个子节点…」：再显示一批 */
function expandOutlineMore(parentRawId, opts = {}) {
  const entry = state.outlineIndex.get(parentRawId);
  if (!entry) return;
  const kids = outlineKidsOf(entry.raw);
  const cur = Math.max(INSIDE_KIDS_FIRST, state.outlineLimits.get(parentRawId) || 0);
  const next = Math.min(kids.length, cur + INSIDE_KIDS_STEP);
  const fp = state.byKey.has('o-more:' + parentRawId) ? focusPointOf('o-more:' + parentRawId) : null;
  transitionInto(() => {
    state.outlineLimits.set(parentRawId, next);
    state.outlineExpanded.add(parentRawId);
    state.selectedKey = 'o:' + parentRawId;
    state.pairToken++;
    els.app.classList.toggle('has-sel', true);
    buildView();
  }, { focus: fp, dir: 'in' });
  if (!opts.silent) toast(`↓ 已再显示 ${Math.min(INSIDE_KIDS_STEP, kids.length - cur)} 个子节点（共显示 ${next} / ${kids.length}）`);
}

/** 选中 / 定位某个节点：自动展开它的全部祖先（以及可选自身），再聚焦高亮 */
function revealOutline(rawId, { dir = null, silent = false, keepView = false } = {}) {
  const entry = state.outlineIndex.get(rawId);
  if (!entry) return;
  if (rawId === state.data?.outline?.id) { focusOutlineRoot({ dir: dir || 'out' }); return; }
  const ancestors = [];
  let cur = entry.parentId;
  let guard = 0;
  while (cur && guard++ < 100) {
    ancestors.unshift(cur);
    cur = state.outlineIndex.get(cur)?.parentId || null;
  }
  const fp = { x: state.cssW / 2, y: 40 };
  const doIt = () => {
    for (const id of ancestors) {
      const e = state.outlineIndex.get(id);
      if (e && e.depth > 0) state.outlineExpanded.add(id);
    }
    clearSearch();
    state.selectedKey = 'o:' + rawId;
    state.pairToken++;
    els.app.classList.toggle('has-sel', true);
    state.pos.clear();
    buildView();
  };
  if (keepView) { doIt(); draw(); }
  else transitionInto(doIt, { focus: fp, focusKey: 'o:' + rawId, dir: dir || 'in' });
  if (!silent) toast(`已展开到「${truncate(entry.label, 16)}」${entry.depth ? `（第 ${entry.depth + 1} 层）` : ''}`);
}

/** 回到内部网络的根视图（仍保留已展开的分支，只取消选中并整体适配） */
function focusOutlineRoot({ dir = 'out' } = {}) {
  if (state.scope !== 'outline' || !state.data?.outline) return;
  const rootKey = 'o:' + state.data.outline.id;
  state.selectedKey = rootKey;
  state.pairToken++;
  els.app.classList.toggle('has-sel', true);
  renderCrumbs();
  renderDetail();
  renderStats();
  draw();
  if (state.byKey.has(rootKey)) {
    fitView({ animate: true, dir, focus: focusPointOf(rootKey) });
  }
  toast('↑ 已定位到文件内部神经网络根节点（分支展开状态保留；再点节点可收起）');
}

// ---------------- 文件星系网络：进入文件 / 进入内部神经网络 / 关联文件夹钻取 / 返回 ----------------
function enterFileNetwork(mapId, { push = true, ctx = null, dir = 'in', focus = null } = {}) {
  if (!mapId) return;
  closeNodeMenu();
  hideTip();
  if (state.scope === 'file' && state.mapId === mapId && !state.fileFocusGroup) return;
  const fp = focus || (state.hoverSx || state.hoverSy ? { x: state.hoverSx, y: state.hoverSy } : null);
  if (push) {
    if (state.scope === 'file' && state.mapId) state.navBack.push({ scope: 'file', mapId: state.mapId, ctx: state.fileCrumbCtx });
    else if (state.scope === 'outline' && state.mapId) state.navBack.push({ scope: 'outline', mapId: state.mapId });
    else state.navBack.push({ scope: 'domains', mapId: null, domainKey: [...state.expandedDomains][0] || null, groupKey: state.focusGroupKey });
  }
  if (state.scope === 'file' && state.mapId) state.lastFileMapId = state.mapId;
  state.scope = 'file';
  state.mapId = mapId;
  state.lastFileMapId = mapId;
  state.fileCrumbCtx = ctx || null;
  state.fileFocusGroup = null;
  state.selectedKey = null;
  state.hoverKey = null;
  state.pos.clear();
  clearSearch();
  syncUrl();
  updateScopeControls();
  loadGraph({ preserve: false, animate: true, dir, focus: fp });
}

/** 从文件星系进入文件内部神经网络（更小星系 / 下一层） */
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
  state.outlineExpanded = new Set();
  state.outlineLimits = new Map();
  clearSearch();
  syncUrl();
  updateScopeControls();
  await loadGraph({ preserve: false, animate: true, dir, focus });
  if (!silent) {
    const title = state.data?.map?.title || '';
    toast(`↓ 进入更小星系：《${truncate(title, 16)}》内部神经网络 · 从根节点出发，点节点展开下一层`);
  }
}

/** 进入文件关联网络里的「关联文件夹星系」（关联文件 > 20 被归组时） */
function enterRelatedGroup(groupKey, { focus = null } = {}) {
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
  if (state.scope === 'outline') { revealOutline(m.id); return; }
  if (state.scope === 'domains') {
    enterFileNetwork(m.id, { push: true, ctx: domainCtxOf(m.id) });
    return;
  }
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
  dot.style.background = color || '#8fa3c8';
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
  box.appendChild(make('b', '', scope === 'file' ? '当前文件的星系网络（文件层级）' : scope === 'outline' ? '文件内部神经网络（更小星系 · 节点层级）' : '全部星系总览'));
  const ul = document.createElement('ul');
  const lines = scope === 'file'
    ? [
      '中心大星系是当前文件；周围是与它有跨文件知识链接的文件恒星，发光弧线上的数字是链接条数（双向去重）',
      '↓ 继续往里面跳：点中心文件星系（或下面的按钮）进入文件内部神经网络，看到根节点向外发散的神经元树',
      '单击关联文件恒星：右侧列出「哪些神经元在对应」，点神经元可在主视图定位',
      '关联文件 > 20 个时自动按文件夹归成「关联文件夹星系」：点文件夹星系拉近进入，里面是组内文件恒星，再点 / 双击单个文件进入它的星系网络',
      '↑ 回到更大星系：点画布上方层级路径里的任意一项（全部星系 / 领域 / 文件夹 / 文件）',
      '滚轮缩放 · 拖动空白平移 · 拖动天体可手动摆位 · F 适应视野 · 搜索框回车定位',
    ]
    : scope === 'outline'
      ? [
        '从根节点出发：中心是根，一圈是一级知识点，点有子节点的节点就会向外一层展开它的子节点（径向树）',
        '再点已展开的节点（或右上角 − 圈）即可收起这一支，旁边的分支自动重新排布；支持一层层反复展开 / 收起',
        '虚线发光曲线是文件内部的知识链接（只在两端都可见时画出）；节点颜色按所属顶级分支区分，🏷 标记节点为琥珀色',
        '点任意节点：右侧显示它属于哪一层、子节点数、内部链接；可「在主视图定位这个神经元」或新窗口打开参考窗',
        '层级路径（全部星系 › 领域 › 文件夹 › 文件 › 内部神经网络 › 节点链）可随时点回任意上层；↑ 是更大星系 / 上层，↓ 是进入更小星系 / 展开下一层',
        '搜索框输入节点标题或标记名：回车自动展开到它并高亮；滚轮缩放 · 拖动空白平移 · F 适应 · Esc 取消选中 / ↑ 回上层',
      ]
      : [
        '每个发光星系是一个领域（按你的文件夹归类），星系之间的连线是跨领域知识链接，数字是链接条数',
        '↓ 点击领域星系拉近进入：中心是领域核，周围一圈是文件夹小星系（文件少的领域直接是文件恒星）',
        '↓ 再点文件夹星系进入它的内部看文件；点文件进入它的星系网络（文件层级），还能继续点中心星系进入文件内部神经网络',
        '↑ 画布上方层级路径（全部星系 › 领域 › 文件夹 › 文件 › 内部）里带 ↑ 的项都可以点回更大星系',
        '搜索框输入文件名：回车进入它的星系网络；匹配的领域 / 文件夹会用琥珀色虚线圈标出',
        '滚轮缩放 · 拖动空白平移 · 拖动天体可手动摆位 · F 适应视野',
      ];
  for (const line of lines) ul.appendChild(make('li', '', line));
  box.appendChild(ul);
  els.detail.appendChild(box);
  if (scope === 'file' && state.mapId) {
    const actions = make('div', 'gd-actions');
    const inside = make('button', 'btn primary', '↓ 进入内部神经网络（文件内部 · 更小星系）');
    inside.type = 'button';
    inside.title = '以当前文件为根节点，向外一层层展开神经元树（可折叠）';
    inside.addEventListener('click', () => enterInsideFile(state.mapId));
    actions.appendChild(inside);
    els.detail.appendChild(actions);
  }
}

function renderSearchPanel() {
  const hits = state.searchHits || [];
  const head = make('div', 'gd-head');
  const dot = make('i');
  dot.style.background = '#f5a524';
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
    ? '点结果进入它的星系网络（或按回车进入第一个）。'
    : state.scope === 'outline'
      ? '点结果自动进入它所在的层级并定位（或按回车定位第一个）。'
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

  const actions = make('div', 'gd-actions');
  if (expanded) {
    const back = make('button', 'btn', '↩ 回到全部星系');
    back.type = 'button';
    back.addEventListener('click', () => exitDomainsToAll());
    actions.appendChild(back);
  } else {
    const btn = make('button', 'btn primary', `✦ 进入这个星系（${d.fileCount} 个文件）`);
    btn.type = 'button';
    btn.addEventListener('click', () => enterDomain(node.key));
    actions.appendChild(btn);
  }
  els.detail.appendChild(actions);

  const direct = (d.fileCount || 0) <= DOMAIN_DIRECT_MAX;
  const domainCtx = { domainKey: d.key, domainLabel: d.label, groupKey: null, groupLabel: null };
  els.detail.appendChild(make('div', 'gd-hint', expanded
    ? (direct ? '已进入这个领域星系：周围直接是文件恒星。点文件进入它的星系网络；点上方层级返回。' : '已进入这个领域星系：周围是文件夹小星系。点文件夹星系继续进入，或点上方层级返回。')
    : (direct ? `这个领域只有 ${d.fileCount} 个文件：进入后直接显示全部文件恒星。` : `进入后按一级文件夹归成 ${state.domainGroups.get(d.key)?.length || 0} 个小星系。`)));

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
      row.addEventListener('click', () => enterFileNetwork(m.id, { push: true, ctx: domainCtx }));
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
      if (files.length > MAX_ROWS) els.detail.appendChild(make('div', 'gd-hint', `还有 ${files.length - MAX_ROWS} 个文件没列出，用上方搜索定位。`));
      return;
    }
    els.detail.appendChild(make('div', 'gd-section', `下面的文件夹星系（${groups.length}）`));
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
    if (!expanded) els.detail.appendChild(make('div', 'gd-hint', '点文件夹行：进入该领域星系并拉近到文件夹；也可以先进入领域再点画布上的文件夹星系。'));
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
    els.detail.appendChild(make('div', 'gd-hint', isCore
      ? '这是关联文件夹星系内部：周围是组内文件恒星（与当前文件有知识链接）。单击文件恒星看它和当前文件的「关联神经元」；双击文件恒星（或右侧按钮）进入那个文件的星系网络——一直钻到单个文件为止。点上方层级里的「文件」或按 Esc ↑ 回到上层。'
      : '关联文件较多时按文件夹归组，避免几十上百个点挤在画布上。点文件夹星系拉近进入看组内文件；也可以直接从下面列表进入某个文件的星系网络。'));
    els.detail.appendChild(make('div', 'gd-section', `组内文件（${files.length} 个 · 点一下进入它的星系网络）`));
    const MAX_ROWS = 80;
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
    if (files.length > MAX_ROWS) els.detail.appendChild(make('div', 'gd-hint', `还有 ${files.length - MAX_ROWS} 个文件没列出，可用上方搜索或在画布上放大查看。`));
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
  els.detail.appendChild(make('div', 'gd-hint', '这是文件夹星系内部：周围是组内文件恒星。点文件进入它的跨文件星系网络；点上方层级 ↑ 可回到领域星系或全部星系。文件较多时默认不逐个显示文件名：滚轮放大或把鼠标悬停在恒星上即可看到。'));
  els.detail.appendChild(make('div', 'gd-section', `组内文件（${files.length} 个）`));
  const MAX_ROWS = 80;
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

  els.detail.appendChild(detailHead(isCenter ? '当前文件星系' : (inFileScope ? '文件星系' : '文件'), node.color));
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
    const inside = make('button', 'btn primary', '↓ 进入内部神经网络（文件内部 · 更小星系）');
    inside.type = 'button';
    inside.title = '以当前文件为根节点，向外一层层展开神经元树（支持折叠）；点画布中心文件星系也可以进入';
    inside.addEventListener('click', () => enterInsideFile(m.id));
    actions.appendChild(inside);
    actions.appendChild(make('div', 'gd-current', '正在看这个文件的星系网络 · 点中心星系继续往里跳'));
  } else {
    const go = make('button', 'btn primary', `✦ 进入它的星系网络（单个文件）`);
    go.type = 'button';
    go.title = '以这个文件为中心，镜头拉近进入它和其它文件的星系网络';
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
    const section = make('div', 'gd-section', '关联神经元（读取中…）');
    els.detail.appendChild(section);
    const box = make('div', 'gd-pairs');
    box.appendChild(make('div', 'gd-pair-msg', '读取节点对应…'));
    els.detail.appendChild(box);
    els.detail.appendChild(make('div', 'gd-hint', '每一对是「本文件里的神经元 → 对方文件里的神经元」；点任意一边可在主视图定位它。'));
    loadPairs(section, box, state.mapId, m.id);
  } else if (inFileScope && isCenter && (state.data?.maps || []).length) {
    const grouped = (state.data?.maps || []).length > RELATED_DIRECT_MAX;
    els.detail.appendChild(make('div', 'gd-hint', grouped
      ? '关联文件较多，已按文件夹归成「关联文件夹星系」：点画布上的文件夹星系拉近进入，里面是组内文件恒星；再点 / 双击单个文件进入它的星系网络。单击某个文件恒星仍可在右侧看它与当前文件的神经元对应。点中心文件星系进入文件内部神经网络。'
      : '点一个关联文件（画布上的恒星，或上面的「关联文件」列表）看它与当前文件具体哪些神经元在对应；双击或右侧按钮进入它的星系网络。点中心文件星系进入文件内部神经网络。'));
  }
}

function appendOutlineLinks(rawId) {
  const set = state.outlineLinkAdj.get(rawId);
  if (!set || !set.size) return;
  els.detail.appendChild(make('div', 'gd-section', `知识链接（${set.size} 条 · 点一下定位到对方）`));
  const list = make('div', 'gd-rel');
  let n = 0;
  for (const other of set) {
    const e = state.outlineIndex.get(other);
    if (!e) continue;
    if (n++ >= 40) break;
    const row = make('button', 'gd-rel-row');
    row.type = 'button';
    row.appendChild(make('span', 'dir', '↔'));
    row.appendChild(make('span', 'txt', `${e.raw.mark ? '🏷 ' : ''}${e.label || e.raw.topic || '节点'}`));
    row.appendChild(make('span', 'mp', `第 ${e.depth + 1} 层`));
    row.title = '点击展开到它并定位';
    row.addEventListener('click', () => revealOutline(other));
    list.appendChild(row);
  }
  els.detail.appendChild(list);
  if (set.size > 40) els.detail.appendChild(make('div', 'gd-hint', `还有 ${set.size - 40} 条链接没列出；在画布上放大或悬停节点可看到高亮连线。`));
}

function appendOutlineKids(kids, limit = 100) {
  const list = make('div', 'gd-rel');
  for (const c of kids.slice(0, limit)) {
    const ce = state.outlineIndex.get(c.id);
    const row = make('button', 'gd-rel-row');
    row.type = 'button';
    const has = Boolean(ce?.hasChildren);
    row.appendChild(make('span', 'dir', has ? '＋' : '·'));
    row.appendChild(make('span', 'txt', `${c.mark ? '🏷 ' : ''}${c.mark || c.topic || '（空主题）'}`));
    row.appendChild(make('span', 'mp', has ? `${c.count || 1} 节点` : '神经元'));
    row.title = has ? '点击定位（再点画布节点可展开 / 收起）' : '点击定位这个神经元';
    row.addEventListener('click', () => revealOutline(c.id));
    list.appendChild(row);
  }
  els.detail.appendChild(list);
  if (kids.length > limit) els.detail.appendChild(make('div', 'gd-hint', `还有 ${kids.length - limit} 个直接子节点没列出，用上方搜索框可直达。`));
}

function renderOutlineDetail(node) {
  const map = state.data.map;
  const raw = state.outlineRawById.get(node.outlineId);
  const kids = outlineKidsOf(raw);
  if (node.oKind === 'root') {
    els.detail.appendChild(detailHead('文件内部神经网络 · 根节点', node.color));
    els.detail.appendChild(make('div', 'gd-topic', map.title || '（未命名文件）'));
    els.detail.appendChild(make('div', 'gd-path', map.folder || '未分类'));
    const meta = make('div', 'gd-meta');
    meta.appendChild(make('span', '', `共 ${fmt(node.count)} 个节点`));
    meta.appendChild(make('span', '', `已展开 ${Math.max(0, state.outlineExpanded.size - 1)} 个分支`));
    meta.appendChild(make('span', '', `当前显示 ${state.nodes.length} 个节点`));
    meta.appendChild(make('span', '', `${state.outlineLinks.length} 条内部知识链接`));
    if (state.data.counts?.marked) meta.appendChild(make('span', '', `${state.data.counts.marked} 个 🏷 标记`));
    els.detail.appendChild(meta);
    const actions = make('div', 'gd-actions');
    const up = make('button', 'btn primary', '↑ 回到文件星系网络（更大星系）');
    up.type = 'button';
    up.addEventListener('click', () => enterFileNetwork(map.id, { push: false, ctx: state.fileCrumbCtx, dir: 'out', focus: { x: state.cssW / 2, y: 40 } }));
    actions.appendChild(up);
    const open = make('button', 'btn', '↗ 在主视图打开这个文件');
    open.type = 'button';
    open.addEventListener('click', () => openMapInMain({ mapId: map.id, topic: map.title || '', kind: 'map' }));
    actions.appendChild(open);
    const ref = make('button', 'btn', '🪟 在新窗口打开参考窗');
    ref.type = 'button';
    ref.addEventListener('click', () => openRefForMap(map.id));
    actions.appendChild(ref);
    if (state.outlineExpanded.size > 1 || state.outlineLimits.size > 0) {
      const collapse = make('button', 'btn', '↺ 收起所有已展开的分支');
      collapse.type = 'button';
      collapse.title = '只保留根节点和一级知识点（再点节点可重新逐层展开）';
      collapse.addEventListener('click', () => {
        const fp = { x: state.cssW / 2, y: state.cssH / 2 };
        transitionInto(() => {
          state.outlineExpanded = new Set([state.data.outline.id]);
          state.outlineLimits = new Map();
          state.selectedKey = 'o:' + state.data.outline.id;
          state.pairToken++;
          els.app.classList.toggle('has-sel', true);
          buildView();
        }, { dir: 'out', focus: fp });
        toast('↑ 已收起所有分支：只显示根节点和一圈一级知识点');
      });
      actions.appendChild(collapse);
    }
    els.detail.appendChild(actions);
    els.detail.appendChild(make('div', 'gd-hint', '从根节点出发，一圈是一级知识点，向外一层层发散。点有子节点的节点：展开它的下一层；再点已展开的节点：收起这一支。每个分支节点右上角的「＋ / −」也可以切换。虚线发光弧线是文件内部知识链接；节点标题下方的数字是这一支的节点总数。'));
    els.detail.appendChild(make('div', 'gd-section', `一级知识点（${kids.length} 个）`));
    appendOutlineKids(kids, 80);
    return;
  }
  if (node.hasChildren) {
    els.detail.appendChild(detailHead(node.marked ? '🏷 已标记分支神经元' : `分支神经元 · ${node.expanded ? '已展开' : '已收起'}`, node.color));
    els.detail.appendChild(make('div', 'gd-topic', node.marked ? `🏷 ${node.mark}` : node.topic));
    if (node.marked && node.topic !== node.mark) els.detail.appendChild(make('div', 'gd-path', '原标题：' + node.topic));
    const meta = make('div', 'gd-meta');
    meta.appendChild(make('span', '', `第 ${node.depth + 1} 层`));
    meta.appendChild(make('span', '', `${fmt(node.count)} 个节点（含全部子节点）`));
    meta.appendChild(make('span', '', `${node.kidsCount} 个直接子节点`));
    if (node.expanded) meta.appendChild(make('span', '', `当前显示 ${node.shownKids} 个${node.hiddenKids ? ` · 还有 ${node.hiddenKids} 个未显示` : ''}`));
    if (node.marked) meta.appendChild(make('span', '', '🏷 已打标记'));
    els.detail.appendChild(meta);
    const actions = make('div', 'gd-actions');
    const toggle = make('button', 'btn primary', node.expanded
      ? `↑ 收起这一支（${node.shownKids} 个子节点）`
      : `↓ 展开下一层（${Math.min(node.kidsCount, Math.max(INSIDE_KIDS_FIRST, state.outlineLimits.get(node.outlineId) || 0))} 个子节点，向外发散）`);
    toggle.type = 'button';
    toggle.addEventListener('click', () => toggleOutlineNode(node.outlineId));
    actions.appendChild(toggle);
    const loc = make('button', 'btn', '🎯 在主视图定位这个神经元');
    loc.type = 'button';
    loc.addEventListener('click', () => showNodeInMainView({ mapId: node.mapId, nodeId: node.outlineId, topic: node.topic }));
    actions.appendChild(loc);
    const ref = make('button', 'btn', '🪟 在新窗口打开参考窗');
    ref.type = 'button';
    ref.addEventListener('click', () => openRefForMap(node.mapId, node.outlineId));
    actions.appendChild(ref);
    els.detail.appendChild(actions);
    els.detail.appendChild(make('div', 'gd-hint', node.expanded
      ? '这一支已展开：子节点在画布外圈发散排布。点节点本身或按钮可收起；点子节点继续向外展开下一层。'
      : '这一支目前收起：点节点本身或按钮，把它的直接子节点向外一层展开；更深层可继续逐层点开。'));
    appendOutlineLinks(node.outlineId);
    els.detail.appendChild(make('div', 'gd-section', `直接子节点（${kids.length} 个 · 点一下定位）`));
    appendOutlineKids(kids, 100);
    return;
  }
  // 叶子神经元
  els.detail.appendChild(detailHead(node.marked ? '🏷 已标记神经元' : '神经元', node.color));
  els.detail.appendChild(make('div', 'gd-topic', node.marked ? `🏷 ${node.mark}` : node.topic));
  if (node.marked && node.topic !== node.mark) els.detail.appendChild(make('div', 'gd-path', '原标题：' + node.topic));
  const meta = make('div', 'gd-meta');
  meta.appendChild(make('span', '', `第 ${node.depth + 1} 层`));
  meta.appendChild(make('span', '', `属于《${map.title}》`));
  if (node.marked) meta.appendChild(make('span', '', '🏷 已打标记'));
  els.detail.appendChild(meta);
  const actions = make('div', 'gd-actions');
  const go = make('button', 'btn primary', '🎯 在主视图定位这个神经元');
  go.type = 'button';
  go.addEventListener('click', () => showNodeInMainView({ mapId: map.id, nodeId: node.outlineId, topic: node.topic }));
  actions.appendChild(go);
  const ref = make('button', 'btn', '🪟 在新窗口打开参考窗');
  ref.type = 'button';
  ref.addEventListener('click', () => openRefForMap(map.id, node.outlineId));
  actions.appendChild(ref);
  els.detail.appendChild(actions);
  els.detail.appendChild(make('div', 'gd-hint', '这是最末端的知识点（没有子节点）。在主视图里右键这个节点可以打 / 取消 🏷 标记；点上方层级路径里的文件 / 内部网络 / 分支可回到上层。'));
  appendOutlineLinks(node.outlineId);
}

function renderMoreDetail(node) {
  if (node.moreKind === 'outlineKids') {
    els.detail.appendChild(detailHead('还有更多子节点', node.color || '#8fa3c8'));
    els.detail.appendChild(make('div', 'gd-topic', node.topic));
    const parent = state.outlineIndex.get(node.outlineParentId);
    els.detail.appendChild(make('div', 'gd-hint', `「${truncate(parent?.label || parent?.raw?.topic || '', 16)}」的直接子节点较多（共 ${parent?.raw?.children?.length || 0} 个），画布分批显示：点下面的按钮再显示下一批；也可以直接用上方搜索框直达某个节点。`));
    const actions = make('div', 'gd-actions');
    const more = make('button', 'btn primary', `↓ 再显示 ${Math.min(INSIDE_KIDS_STEP, node.hiddenKids || INSIDE_KIDS_STEP)} 个子节点`);
    more.type = 'button';
    more.addEventListener('click', () => expandOutlineMore(node.outlineParentId));
    actions.appendChild(more);
    els.detail.appendChild(actions);
    return;
  }
  els.detail.appendChild(detailHead('更多', node.color || '#8fa3c8'));
  els.detail.appendChild(make('div', 'gd-topic', node.topic));
  if (node.moreKind === 'groups') {
    els.detail.appendChild(make('div', 'gd-hint', `这个领域的文件夹较多，画布只画出前 44 个文件夹星系；下面列出其余 ${node.groups?.length || 0} 个，点击进入。`));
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
    els.detail.appendChild(make('div', 'gd-hint', `这个文件夹的文件较多，画布只画出前 80 个；下面列出其余 ${node.files?.length || 0} 个，点击进入它的星系网络。`));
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
  if (state.search) { renderSearchPanel(); return; }
  const node = state.selectedKey ? state.byKey.get(state.selectedKey) : null;
  if (!node) { renderPlaceholder(); return; }
  if (node.kind === 'more') renderMoreDetail(node);
  else if (node.kind === 'domain') renderDomainDetail(node);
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
    if (state.fileFocusGroup) {
      const fg = relatedGroupMeta(state.fileFocusGroup);
      text = `《${c.title}》· 关联文件夹星系「${fg?.label || ''}」· ${fg?.files.length || 0} 个文件 · 点单个文件进入它的星系网络 · 点上方「文件」↑ 回上层`;
    } else {
      text = `《${c.title}》· ${related.length} 个关联文件 · 共 ${total} 条知识链接`;
      if (related.length > RELATED_DIRECT_MAX) {
        const groups = new Set(related.map((m) => m.group)).size;
        text += ` · 已按文件夹归成 ${groups} 个关联文件夹星系（↓ 点文件夹进入看文件，直到单个文件）`;
      } else if (!related.length) {
        text += ' · 这个文件暂时没有跨文件知识链接 · 点中心星系 ↓ 进入内部神经网络';
      } else {
        text += ' · 点中心星系 ↓ 进入内部神经网络 · 单击关联文件看对应 · 双击进入它的网络';
      }
    }
  } else if (data.scope === 'outline') {
    const c = data.counts || {};
    const expandedBranches = Math.max(0, state.outlineExpanded.size - 1);
    let maxDepth = 0;
    for (const n of state.nodes) if ((n.depth || 0) > maxDepth) maxDepth = n.depth;
    text = `《${data.map.title}》· 共 ${fmt(c.neurons || 0)} 个节点 · 内部神经网络 · 已展开 ${expandedBranches} 个分支 · 显示 ${state.nodes.length} 个节点 / 最深第 ${maxDepth + 1} 层`;
    if (c.knowledgeLinks) text += ` · ${c.knowledgeLinks} 条内部知识链接`;
    if (c.marked) text += ` · ${c.marked} 个 🏷 标记`;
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
    const isCenter = state.scope === 'file' && state.mapId === node.mapId && !state.fileFocusGroup;
    if (isCenter) {
      add('↓ 进入内部神经网络（文件内部 · 更小星系）', () => enterInsideFile(node.mapId), '从根节点出发向外逐层展开神经元树，可折叠');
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
  } else if (node.kind === 'onode') {
    if (node.oKind === 'root') {
      add('↑ 回到文件星系网络（更大星系）', () => enterFileNetwork(node.mapId, { push: false, ctx: state.fileCrumbCtx, dir: 'out', focus: { x: state.cssW / 2, y: 40 } }));
      add('↗ 在主视图打开这个文件', () => openMapInMain({ mapId: node.mapId, topic: node.topic, kind: 'map' }));
      add('🪟 在新窗口打开参考窗', () => openRefForMap(node.mapId));
    } else if (node.hasChildren) {
      add(node.expanded ? `↑ 收起这一支（${node.shownKids} 个子节点）` : `↓ 展开下一层（${node.kidsCount} 个子节点，向外发散）`, () => toggleOutlineNode(node.outlineId), node.expanded ? '镜头向外收回到整体，隐藏子节点' : '镜头拉近，子节点在外圈按扇区发散排布');
      add('🎯 在主视图定位这个节点', () => showNodeInMainView({ mapId: node.mapId, nodeId: node.outlineId, topic: node.topic }), '让已打开的主视图跳到这个节点并聚焦');
      add('🪟 在新窗口打开参考窗', () => openRefForMap(node.mapId, node.outlineId));
    } else {
      add('🎯 在主视图定位这个神经元', () => showNodeInMainView({ mapId: node.mapId, nodeId: node.outlineId, topic: node.topic }), '让已打开的主视图跳到这个节点并聚焦');
      add('🪟 在新窗口打开参考窗', () => openRefForMap(node.mapId, node.outlineId));
    }
  } else if (node.kind === 'more') {
    if (node.moreKind === 'outlineKids') {
      add('↓ 再显示下一批子节点', () => expandOutlineMore(node.outlineParentId), '分批显示这个节点其余的子节点');
    }
    add('📂 打开详情', () => setSelected(node.id), '查看其余没有画出来的文件夹 / 文件 / 子节点');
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
    draw();
  }
  if (node) showTip(node, sx, sy);
  else hideTip();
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
  if (node.kind === 'more') {
    if (node.moreKind === 'outlineKids') expandOutlineMore(node.outlineParentId);
    else setSelected(key);
    return;
  }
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
  if (node.kind === 'onode') {
    if (node.oKind === 'root') { setSelected(key); return; }
    if (node.hasChildren) { toggleOutlineNode(node.outlineId); return; }
    setSelected(key);
    return;
  }
  if (node.kind === 'map' && state.scope === 'file' && !state.fileFocusGroup && state.mapId === node.mapId && node.isCenter) {
    // 文件星系中心：点它继续往里面跳一层 → 文件内部神经网络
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
    if (node.kind === 'map') {
      if (state.scope === 'file' && state.mapId === node.mapId && !state.fileFocusGroup) return;
      enterFileNetwork(node.mapId, { push: true, dir: 'in' });
    } else if (node.kind === 'onode') {
      if (node.hasChildren) return; // 单击已经展开 / 收起
      if (node.oKind !== 'root') showNodeInMainView({ mapId: node.mapId, nodeId: node.outlineId, topic: node.topic });
    } else if (node.kind === 'more' && node.moreKind === 'outlineKids') {
      expandOutlineMore(node.outlineParentId);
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
    const prev = state.scope;
    if (next !== 'domains' && !(state.mapId || state.lastFileMapId)) {
      toast('先从总览进入一个文件，或从主窗口打开网络图');
      els.scope.value = prev;
      updateScopeControls();
      return;
    }
    closeNodeMenu();
    hideTip();
    cancelAnim();
    state.selectedKey = null;
    state.hoverKey = null;
    state.navBack = [];
    state.pos.clear();
    state.fileCrumbCtx = null;
    state.fileFocusGroup = null;
    state.outlineExpanded = new Set();
    state.outlineLimits = new Map();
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
      ? '当前文件 · 星系网络（点中心星系 ↓ 进入内部神经网络）'
      : next === 'outline'
        ? '↓ 当前文件 · 内部神经网络（根 → 一圈知识点 → 点节点逐层展开 / 收起）'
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
      if (els.nodeMenu && !els.nodeMenu.classList.contains('hidden')) { closeNodeMenu(); return; }
      if (typing) return;
      hideTip();
      const trail = buildCrumbs();
      const selected = state.selectedKey ? state.byKey.get(state.selectedKey) : null;
      const isCore = (() => {
        if (!selected) return false;
        if (state.scope === 'domains') return (selected.kind === 'domain' && selected.expanded) || (Boolean(state.focusGroupKey) && selected.kind === 'group' && selected.isCore);
        if (state.scope === 'file') return (selected.kind === 'map' && selected.isCenter) || Boolean(selected.isCore);
        if (state.scope === 'outline') return selected.oKind === 'root';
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
async function loadGraph({ preserve = false, notify = false, silent = false, animate = false, dir = 'in', focus = null } = {}) {
  try {
    let data;
    if ((state.scope === 'file' || state.scope === 'outline') && state.mapId) {
      const scope = state.scope;
      const res = await fetch(`/api/graph?scope=${scope}&mapId=` + encodeURIComponent(state.mapId));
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
    if (state.scope === 'file' || state.scope === 'outline') state.lastFileMapId = state.mapId;
    indexData(data);
    if (state.scope === 'domains') {
      const keys = new Set((data.domains || []).map((d) => d.key));
      state.expandedDomains = new Set([...state.expandedDomains].filter((k) => keys.has(k)));
      const dk = [...state.expandedDomains][0] || null;
      if (!dk) state.focusGroupKey = null;
      else if (state.focusGroupKey && !(state.domainGroups.get(dk) || []).some((g) => g.key === state.focusGroupKey)) state.focusGroupKey = null;
      state.fileFocusGroup = null;
    } else if (state.scope === 'outline') {
      state.fileFocusGroup = null;
      if (!preserve) {
        state.outlineExpanded = new Set([data.outline.id]);
        state.outlineLimits = new Map();
        state.selectedKey = null;
      } else {
        const valid = new Set();
        for (const id of state.outlineExpanded) if ((state.outlineIndex.get(id)?.depth || 0) > 0) valid.add(id);
        valid.add(data.outline.id);
        state.outlineExpanded = valid;
        if (state.outlineLimits.size) {
          const lim = new Map();
          for (const [id, v] of state.outlineLimits) if (state.outlineIndex.has(id)) lim.set(id, v);
          state.outlineLimits = lim;
        }
        if (state.selectedKey && state.selectedKey.startsWith('o:') && !state.outlineIndex.has(state.selectedKey.slice(2))) state.selectedKey = null;
      }
    } else {
      // 文件范围：保留（或清空）关联文件夹钻取状态
      if (!preserve) state.fileFocusGroup = null;
      else if (state.fileFocusGroup && !relatedGroupMeta(state.fileFocusGroup)) state.fileFocusGroup = null;
    }
    if (!preserve) state.pos.clear();
    resizeCanvas();
    buildView();
    updateScopeControls();
    if (animate) fitView({ animate: true, dir, focus });
    else if (!preserve) fitView();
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
    crumbs() { return buildCrumbs().map((c) => ({ ...c })); },
    renderCrumbs() { return [...document.querySelectorAll('#gCrumb .gc-item')].map((b) => b.textContent.trim()); },
    crumbKinds() { return buildCrumbs().map((c) => c.kind); },
    select(key, opts) { setSelected(key, opts); },
    toggleDomain(key) { toggleDomain(key); },
    enterDomain(key) { enterDomain(key); },
    enterGroup(key, opts) { enterGroup(key, opts); },
    exitDomains() { exitDomainsToAll(); },
    // 文件内部神经网络
    toggleOutline(rawId, opts) { return toggleOutlineNode(rawId, opts); },
    expandNode(rawId, opts) {
      const e = state.outlineIndex.get(rawId);
      if (e && (e.raw.children || []).length && !state.outlineExpanded.has(rawId)) return toggleOutlineNode(rawId, opts);
      return false;
    },
    collapseNode(rawId, opts) {
      if (state.outlineExpanded.has(rawId) && state.data?.outline?.id !== rawId) return toggleOutlineNode(rawId, opts);
      return false;
    },
    revealNode(rawId, opts) { revealOutline(rawId, opts); },
    expandMore(parentRawId, opts) { expandOutlineMore(parentRawId, opts); },
    focusRoot(opts) { focusOutlineRoot(opts); },
    // 文件星系 / 关联文件夹
    openFile(id, ctx = null, opts = {}) { enterFileNetwork(id, { push: true, ctx, ...opts }); },
    enterInside(id, opts = {}) { return enterInsideFile(id, opts); },
    enterRelatedGroup(key, opts) { enterRelatedGroup(key, opts); },
    exitRelatedGroup(opts) { exitRelatedGroup(opts); },
    back() { goBack(); },
    isAnimating() { return Boolean(state.anim || state.revealAt); },
    lastDir() { return state.lastTransition?.dir || null; },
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
