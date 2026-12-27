// Weave 停靠布局引擎（Unity 风格工作区）：
// - 面板可以停靠成标签页 / 左右上下分屏（拖到目标边缘）/ 合并到同一组（拖到目标中间）
// - 拖动分隔条自由调整各视口大小；面板可拖出成为浮动窗，或变成独立窗口；独立窗口也能「拼入主窗口」
// - 布局自动保存；支持命名「保存布局 / 读取布局 / 重置布局」与快捷分屏预设

const MIN_PX = 96;      // 任一视口最小像素尺寸
const FLOAT_MIN_W = 260;
const FLOAT_MIN_H = 170;

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}
// 面板类型图标支持 soft-clay：kind.icon 写成 'wi-xxx' 时渲染成 clay 图标（/static/icons/ui-xxx.png），否则原样文字
function paintIco(node, icon) {
  const s = String(icon || '');
  if (/^wi-[a-z-]+$/.test(s)) { node.textContent = ''; node.classList.add('wi', s); }
  else node.textContent = s || '▦';
}
function icoEl(cls, icon) {
  const node = el('span', cls);
  paintIco(node, icon);
  return node;
}
function wiIco(name) {
  const node = el('span', 'wi wi-' + name + ' no-mr');
  node.setAttribute('aria-hidden', 'true');
  return node;
}
function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }
function uid(prefix) {
  return prefix + Date.now().toString(36).slice(-4) + Math.random().toString(36).slice(2, 6);
}
function clone(obj) { return JSON.parse(JSON.stringify(obj)); }

export function createDock({
  layoutEl,
  floatEl,
  dropMark,
  bodyEl,               // 用于判断「拖出窗口外」的元素（默认 document.body）
  storageKey = 'mindlink.dockLayout.v1',
  presetsKey = 'mindlink.dockPresets.v1',
  storage = null,       // 可注入 Storage（例如内嵌视图不持久化 / 参考窗用 sessionStorage）
  presetsStorage = null,
  persist = true,       // false：不读取也不保存布局（内嵌 iframe 必须关闭，否则会恢复主窗口布局造成嵌套）
  onChange = null,
}) {
  const store = storage || (() => { try { return window.localStorage; } catch { return null; } })();
  const presetStore = presetsStorage || store;
  const kinds = new Map();
  /** @type {Map<string, any>} panelId -> panel */
  const panels = new Map();
  const floatEls = new Map();
  let layout = null;
  let seq = 0;
  let saveTimer = null;
  let zTop = 40;
  let dragState = null;
  let splitDrag = null;
  let mapPanelId = 'map';

  const rootEl = layoutEl.parentElement;

  // ---------------- 注册面板类型 ----------------
  function registerKind(kind, def) {
    kinds.set(kind, def || {});
  }
  function kindDef(kind) { return kinds.get(kind) || {}; }
  function canDetach(p) {
    if (!p || p.detachable === false) return false;
    const def = kindDef(p.kind);
    if (def.permanent) return false;
    return typeof def.standalone === 'function' && Boolean(def.standalone(p));
  }
  function canFloat(p) {
    if (!p) return false;
    const def = kindDef(p.kind);
    return p.floatable !== false && !def.permanent;
  }

  // ---------------- 面板创建 / 关闭 ----------------
  function createPanel(def = {}) {
    const kind = def.kind;
    const kdef = kinds.get(kind);
    if (!kdef) { console.warn('[dock] 未注册的面板类型', kind); return null; }
    const id = def.id || `${kind}-${++seq}-${Math.random().toString(36).slice(2, 6)}`;
    if (panels.has(id)) return panels.get(id);
    const params = def.params ? clone(def.params) : {};
    const panelEl = el('div', 'dock-panel');
    panelEl.dataset.panel = id;
    const body = el('div', 'dock-panel-body');
    panelEl.appendChild(body);
    const panel = {
      id, kind, params,
      title: def.title || (typeof kdef.title === 'function' ? kdef.title(params) : kdef.title) || kind,
      icon: def.icon || kdef.icon || '▦',
      closable: def.closable !== false && !kdef.permanent,
      detachable: def.detachable !== false && !kdef.permanent,
      floatable: def.floatable !== false && !kdef.permanent,
      float: def.float && Number.isFinite(def.float.x) ? { ...def.float } : null,
      element: panelEl,
      body,
      api: null,
      shown: false,
    };
    try {
      panel.api = kdef.create(panel, body, dockApi) || {};
    } catch (err) {
      console.warn('[dock] 面板创建失败', kind, err);
      body.appendChild(el('div', 'dock-panel-error', '面板打开失败：' + (err?.message || err)));
    }
    panels.set(id, panel);
    return panel;
  }

  function destroyPanel(id) {
    const p = panels.get(id);
    if (!p) return;
    if (p.closable === false && kindDef(p.kind).permanent) return;
    try { p.api?.destroy?.(); } catch { /* ignore */ }
    const f = floatEls.get(id);
    if (f) { f.remove(); floatEls.delete(id); }
    p.element.remove();
    panels.delete(id);
  }

  // ---------------- 布局树工具 ----------------
  function defaultGroup() {
    return { type: 'group', id: 'g-main', tabs: [mapPanelId], active: mapPanelId };
  }
  function defaultLayout() { return defaultGroup(); }

  function findGroupNode(node, groupId) {
    if (!node) return null;
    if (node.type === 'group') return node.id === groupId ? node : null;
    for (const c of node.children || []) {
      const r = findGroupNode(c, groupId);
      if (r) return r;
    }
    return null;
  }
  function listGroups(node, out = []) {
    if (!node) return out;
    if (node.type === 'group') { out.push(node); return out; }
    for (const c of node.children || []) listGroups(c, out);
    return out;
  }
  function groupOfPanel(node, panelId) {
    if (!node) return null;
    if (node.type === 'group') return node.tabs.includes(panelId) ? node : null;
    for (const c of node.children || []) {
      const r = groupOfPanel(c, panelId);
      if (r) return r;
    }
    return null;
  }
  function normalizeSizes(sizes) {
    const sum = sizes.reduce((a, b) => a + (Number(b) || 0), 0);
    if (!sum) return sizes.map(() => 1 / Math.max(1, sizes.length));
    return sizes.map((s) => (Number(s) || 0) / sum);
  }
  function makeSplit(dir, children, firstSize) {
    const a = clamp(Number(firstSize) || 0.5, 0.12, 0.88);
    return { type: 'split', id: uid('s'), dir, children, sizes: children.length === 2 ? [a, 1 - a] : normalizeSizes(children.map(() => 1)) };
  }

  function removePanelFromNode(node, panelId) {
    if (!node) return { node: null, changed: false };
    if (node.type === 'group') {
      const i = node.tabs.indexOf(panelId);
      if (i < 0) return { node, changed: false };
      node.tabs.splice(i, 1);
      if (node.active === panelId) node.active = node.tabs[node.tabs.length - 1] || null;
      if (!node.tabs.length) return { node: null, changed: true };
      return { node, changed: true };
    }
    let changed = false;
    const kids = [];
    const sizes = [];
    node.children.forEach((c, idx) => {
      const r = removePanelFromNode(c, panelId);
      if (r.changed) changed = true;
      if (r.node) { kids.push(r.node); sizes.push(node.sizes[idx] ?? 1); }
    });
    if (!changed) return { node, changed: false };
    if (!kids.length) return { node: null, changed: true };
    if (kids.length === 1) return { node: kids[0], changed: true };
    node.children = kids;
    node.sizes = normalizeSizes(sizes);
    return { node, changed: true };
  }

  /** 清理无效面板、空组、单子分屏（加载 / 恢复布局后调用） */
  function sanitizeTree(node) {
    if (!node) return null;
    if (node.type === 'group') {
      const tabs = (Array.isArray(node.tabs) ? node.tabs : []).filter((id) => panels.has(id));
      const seen = new Set();
      const uniq = tabs.filter((id) => (seen.has(id) ? false : (seen.add(id), true)));
      if (!uniq.length) return null;
      if (!uniq.includes(node.active)) node.active = uniq[uniq.length - 1];
      return { type: 'group', id: node.id || uid('g'), tabs: uniq, active: node.active };
    }
    if (node.type === 'split') {
      const dir = node.dir === 'col' ? 'col' : 'row';
      const kids = [];
      const sizes = [];
      (node.children || []).forEach((c, i) => {
        const r = sanitizeTree(c);
        if (r) { kids.push(r); sizes.push(node.sizes?.[i] ?? 1); }
      });
      if (!kids.length) return null;
      if (kids.length === 1) return kids[0];
      return { type: 'split', id: node.id || uid('s'), dir, children: kids, sizes: normalizeSizes(sizes) };
    }
    return null;
  }
  /** 确保布局里一定存在主视图面板；没有就补回默认组 */
  function ensureMapPanel() {
    if (!panels.has(mapPanelId)) createPanel({ id: mapPanelId, kind: 'map', params: {}, title: '知识图谱', closable: false, detachable: false, floatable: false });
    if (!layout) layout = defaultGroup();
    if (!groupOfPanel(layout, mapPanelId)) {
      layout = { type: 'split', id: uid('s'), dir: 'row', children: [defaultGroup(), layout], sizes: [0.5, 0.5] };
    }
  }

  // ---------------- 插入 / 分屏 / 浮动 / 停靠 ----------------
  function defaultInsert(panelId, opts = {}) {
    if (!layout) layout = defaultGroup();
    const mapGroup = groupOfPanel(layout, mapPanelId);
    if (!opts.targetGroupId) {
      if (layout.type === 'group' && mapGroup && mapGroup.id === layout.id && layout.tabs.length === 1) {
        // 只有知识图谱一屏：默认左右并排（知识图谱 58% | 新面板 42%）
        const newGroup = { type: 'group', id: uid('g'), tabs: [panelId], active: panelId };
        const mapNode = layout;
        layout = { type: 'split', id: uid('s'), dir: 'row', children: [mapNode, newGroup], sizes: [0.58, 0.42] };
        return;
      }
      const groups = listGroups(layout);
      const other = [...groups].reverse().find((g) => !g.tabs.includes(mapPanelId) && g.tabs.length < 5);
      if (other) { other.tabs.push(panelId); other.active = panelId; return; }
      const target = mapGroup || groups[0];
      if (target) splitGroupById(target.id, 'right', panelId, 0.56);
      else layout = defaultGroup();
      return;
    }
    const target = findGroupNode(layout, opts.targetGroupId);
    if (!target) { defaultInsert(panelId, { ...opts, targetGroupId: null }); return; }
    if (opts.side && opts.side !== 'center') splitGroupById(target.id, opts.side, panelId, opts.ratio || 0.5);
    else { target.tabs.push(panelId); target.active = panelId; }
  }

  function splitGroupById(groupId, side, newPanelId, ratio = 0.5) {
    if (!layout) return false;
    const dir = (side === 'left' || side === 'right') ? 'row' : 'col';
    let done = false;
    function rec(node) {
      if (!node) return node;
      if (node.type === 'group') {
        if (node.id !== groupId) return node;
        done = true;
        const newGroup = { type: 'group', id: uid('g'), tabs: [newPanelId], active: newPanelId };
        const first = side === 'left' || side === 'top' ? newGroup : node;
        const second = side === 'left' || side === 'top' ? node : newGroup;
        const r = clamp(ratio, 0.15, 0.85);
        return { type: 'split', id: uid('s'), dir, children: [first, second], sizes: [r, 1 - r] };
      }
      node.children = node.children.map(rec);
      return node;
    }
    layout = rec(layout);
    return done;
  }

  function defaultFloatRect(panelId) {
    const rr = rootEl.getBoundingClientRect();
    const w = clamp(Math.round(Math.max(FLOAT_MIN_W, Math.min(680, rr.width * 0.62))), FLOAT_MIN_W, Math.max(FLOAT_MIN_W, rr.width - 24));
    const h = clamp(Math.round(Math.max(FLOAT_MIN_H, Math.min(520, rr.height * 0.7))), FLOAT_MIN_H, Math.max(FLOAT_MIN_H, rr.height - 24));
    const n = floatEls.size + [...panels.values()].filter((p) => p.float).length;
    const off = (n % 6) * 26;
    const x = clamp(Math.round((rr.width - w) / 2 + off), 8, Math.max(8, rr.width - w - 8));
    const y = clamp(Math.round((rr.height - h) / 2 - 14 + off), 8, Math.max(8, rr.height - h - 8));
    return { x, y, w, h };
  }

  function floatPanel(id, rect = null) {
    const p = panels.get(id);
    if (!p || !canFloat(p)) return false;
    const inTree = Boolean(groupOfPanel(layout, id));
    if (inTree) {
      layout = removePanelFromNode(layout, id).node;
      if (!layout) layout = defaultGroup();
      ensureMapPanel();
    }
    p.float = rect && Number.isFinite(rect.x) ? { x: rect.x, y: rect.y, w: rect.w, h: rect.h } : defaultFloatRect(id);
    render();
    return true;
  }

  function dockPanel(id, opts = {}) {
    const p = panels.get(id);
    if (!p) return false;
    if (p.float) p.float = null;
    if (!opts || (!opts.targetGroupId && !opts.side)) {
      // 停靠回主区域（放在知识图谱旁边）
      p.float = null;
      defaultInsert(id);
    } else {
      const target = findGroupNode(layout, opts.targetGroupId);
      if (!target) defaultInsert(id);
      else if (opts.side && opts.side !== 'center') splitGroupById(opts.targetGroupId, opts.side, id, opts.ratio || 0.5);
      else { target.tabs.push(id); target.active = id; }
    }
    render();
    return true;
  }

  function closePanel(id) {
    const p = panels.get(id);
    if (!p) return false;
    if (!p.closable) return false;
    if (groupOfPanel(layout, id)) {
      layout = removePanelFromNode(layout, id).node;
      if (!layout) layout = defaultGroup();
      ensureMapPanel();
    }
    destroyPanel(id);
    render();
    return true;
  }

  function detachPanel(id, { silent = false } = {}) {
    const p = panels.get(id);
    if (!p) return null;
    const def = kindDef(p.kind);
    let info = null;
    try { info = def.standalone ? def.standalone(p) : null; } catch { info = null; }
    if (!info || !info.url) {
      if (!silent && dockApi.toast) dockApi.toast('这个面板不能变成独立窗口');
      return null;
    }
    let win = null;
    try { win = window.open(info.url, '_blank', info.features || 'width=1280,height=860,menubar=no,toolbar=no,location=no,status=no,resizable=yes,scrollbars=yes'); } catch { /* ignore */ }
    if (!win) {
      if (!silent && dockApi.toast) dockApi.toast('新窗口被浏览器拦截了：请允许本站弹出窗口');
      return null;
    }
    try { win.focus(); } catch { /* ignore */ }
    // 独立窗口打开成功后再从停靠区移除（页面内容保留在独立窗口里）
    closePanel(id);
    return win;
  }

  function setTitle(id, title) {
    const p = panels.get(id);
    if (!p) return;
    p.title = String(title || p.title || '');
    const tab = layoutEl.querySelector(`.dock-tab[data-tab-panel="${id}"] .dt-label`);
    if (tab) tab.textContent = p.title;
    const df = floatEls.get(id)?.querySelector('.df-title');
    if (df) df.textContent = p.title;
    persistSoon();
  }

  function getPanel(id) { return panels.get(id) || null; }

  // ---------------- 渲染 ----------------
  function tabEl(panel, group) {
    const tab = el('div', 'dock-tab' + (group.active === panel.id ? ' active' : ''));
    tab.dataset.tabPanel = panel.id;
    tab.title = `${panel.title} · 按住拖动可停靠分屏（拖到边缘左右上下分屏 / 中间合并成标签页 / 拖出窗口变浮动窗）`;
    tab.appendChild(icoEl('dt-ico', panel.icon || kindDef(panel.kind).icon || '▦'));
    tab.appendChild(el('span', 'dt-label', panel.title));
    if (canDetach(panel)) {
      const det = el('button', 'dt-btn dt-detach');
      det.appendChild(wiIco('external'));
      det.type = 'button';
      det.title = '变成独立窗口';
      det.addEventListener('pointerdown', (e) => e.stopPropagation());
      det.addEventListener('click', (e) => { e.stopPropagation(); detachPanel(panel.id); });
      tab.appendChild(det);
    }
    if (panel.closable) {
      const close = el('button', 'dt-btn dt-close');
      close.appendChild(wiIco('close'));
      close.type = 'button';
      close.title = '关闭面板';
      close.addEventListener('pointerdown', (e) => e.stopPropagation());
      close.addEventListener('click', (e) => { e.stopPropagation(); closePanel(panel.id); });
      tab.appendChild(close);
    }
    tab.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || e.target.closest('.dt-btn')) return;
      activateTab(group.id, panel.id);
      startTabDrag(panel.id, group.id, e);
    });
    return tab;
  }

  function renderGroupNode(node) {
    const g = el('div', 'dock-group');
    g.dataset.group = node.id;
    if (node.tabs.length === 1 && node.tabs[0] === mapPanelId) g.classList.add('dock-group-solo');
    const tabsBar = el('div', 'dock-tabs');
    const body = el('div', 'dock-group-body');
    if (!node.active || !node.tabs.includes(node.active)) node.active = node.tabs[node.tabs.length - 1] || null;
    for (const pid of node.tabs) {
      const p = panels.get(pid);
      if (!p) continue;
      tabsBar.appendChild(tabEl(p, node));
      const on = pid === node.active;
      body.appendChild(p.element);
      p.element.classList.toggle('dock-hidden', !on);
      syncShown(p, on);
    }
    g.appendChild(tabsBar);
    g.appendChild(body);
    g.addEventListener('pointerdown', () => { /* 点击组内空白：保持当前激活 */ });
    return g;
  }

  function renderSplitNode(node) {
    const s = el('div', 'dock-split dock-' + (node.dir === 'col' ? 'col' : 'row'));
    const cells = [];
    node.sizes = normalizeSizes((node.sizes || []).map((x) => Number(x) || 1));
    node.children.forEach((child, i) => {
      const cell = el('div', 'dock-cell');
      cell.style.flexGrow = String(node.sizes[i]);
      cell.appendChild(renderNode(child));
      cells.push(cell);
      s.appendChild(cell);
      if (i < node.children.length - 1) {
        const sp = el('div', 'dock-splitter ' + (node.dir === 'col' ? 'hs' : 'vs'));
        sp.title = '拖动调整两个视口的大小（双击均分）';
        sp.addEventListener('pointerdown', (e) => startSplitDrag(node, i, e, s, cells));
        sp.addEventListener('dblclick', () => {
          const n = node.children.length;
          node.sizes = node.children.map(() => 1 / n);
          cells.forEach((c, idx) => { c.style.flexGrow = String(node.sizes[idx]); });
          persistSoon();
        });
        s.appendChild(sp);
      }
    });
    return s;
  }

  function renderNode(node) {
    if (node.type === 'group') return renderGroupNode(node);
    return renderSplitNode(node);
  }

  function applyFloatRect(fEl, r, p) {
    const rr = rootEl.getBoundingClientRect();
    const w = clamp(Math.round(r.w || 480), Math.min(FLOAT_MIN_W, Math.max(120, rr.width - 16)), Math.max(FLOAT_MIN_W, rr.width - 8));
    const h = clamp(Math.round(r.h || 360), Math.min(FLOAT_MIN_H, Math.max(90, rr.height - 16)), Math.max(FLOAT_MIN_H, rr.height - 8));
    const x = clamp(Math.round(r.x || 0), 0, Math.max(0, rr.width - w));
    const y = clamp(Math.round(r.y || 0), 0, Math.max(0, rr.height - h));
    if (p) { p.float = { x, y, w, h }; }
    fEl.style.left = x + 'px';
    fEl.style.top = y + 'px';
    fEl.style.width = w + 'px';
    fEl.style.height = h + 'px';
  }

  function buildFloatEl(p) {
    const f = el('div', 'dock-float');
    f.dataset.panel = p.id;
    const head = el('div', 'dock-float-head');
    head.appendChild(icoEl('df-ico', p.icon || kindDef(p.kind).icon || '▦'));
    head.appendChild(el('span', 'df-title', p.title));
    const dockBtn = el('button', 'df-btn df-dock');
    dockBtn.appendChild(wiIco('home'));
    dockBtn.type = 'button'; dockBtn.title = '停靠回主窗口（也可把标题栏拖到视口边缘分屏 / 中间合并成标签页）';
    dockBtn.addEventListener('pointerdown', (e) => e.stopPropagation());
    dockBtn.addEventListener('click', () => dockApi.dock(p.id));
    head.appendChild(dockBtn);
    if (canDetach(p)) {
      const pop = el('button', 'df-btn df-pop');
      pop.appendChild(wiIco('external'));
      pop.type = 'button'; pop.title = '变成独立窗口';
      pop.addEventListener('pointerdown', (e) => e.stopPropagation());
      pop.addEventListener('click', () => detachPanel(p.id));
      head.appendChild(pop);
    }
    if (p.closable) {
      const close = el('button', 'df-btn df-close');
      close.appendChild(wiIco('close'));
      close.type = 'button'; close.title = '关闭';
      close.addEventListener('pointerdown', (e) => e.stopPropagation());
      close.addEventListener('click', () => closePanel(p.id));
      head.appendChild(close);
    }
    const body = el('div', 'dock-float-body');
    f.appendChild(head);
    f.appendChild(body);
    for (const dir of ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']) {
      const h = el('div', 'dock-rs dock-rs-' + dir);
      h.addEventListener('pointerdown', (e) => startFloatResize(p, f, dir, e));
      f.appendChild(h);
    }
    head.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || e.target.closest('.df-btn')) return;
      startFloatDrag(p, f, e);
    });
    f.addEventListener('pointerdown', () => {
      zTop += 1;
      f.style.zIndex = String(zTop);
    }, true);
    return f;
  }

  function renderFloats() {
    // 清理已不再浮动的浮窗外壳
    for (const [pid, f] of [...floatEls]) {
      const p = panels.get(pid);
      if (!p || !p.float) { f.remove(); floatEls.delete(pid); } else if (f.style.zIndex === '') { zTop += 1; f.style.zIndex = String(zTop); }
    }
    for (const p of panels.values()) {
      if (!p.float) continue;
      let f = floatEls.get(p.id);
      if (!f) {
        f = buildFloatEl(p);
        floatEl.appendChild(f);
        floatEls.set(p.id, f);
        zTop += 1;
        f.style.zIndex = String(zTop);
      }
      const fbody = f.querySelector('.dock-float-body');
      if (p.element.parentNode !== fbody) fbody.appendChild(p.element);
      p.element.classList.remove('dock-hidden');
      const head = f.querySelector('.df-title');
      if (head && head.textContent !== p.title) head.textContent = p.title;
      applyFloatRect(f, p.float, p);
      syncShown(p, true);
      notifyResizeSoon(p);
    }
  }

  function render() {
    if (!panels.has(mapPanelId)) {
      createPanel({ id: mapPanelId, kind: 'map', params: {}, title: '知识图谱', closable: false, detachable: false, floatable: false });
    }
    layout = sanitizeTree(layout) || defaultGroup();
    ensureMapPanel();
    layoutEl.innerHTML = '';
    layoutEl.appendChild(renderNode(layout));
    renderFloats();
    for (const p of panels.values()) {
      if (!p.float && !groupOfPanel(layout, p.id)) {
        // 既不在布局树也不在浮动层：按默认位置放回主区，避免面板丢失
        defaultInsert(p.id);
      }
    }
    // 保险：再次挂载未挂载的面板
    for (const p of panels.values()) {
      if (!p.element.isConnected) {
        if (p.float) {
          const body = floatEls.get(p.id)?.querySelector('.dock-float-body');
          body?.appendChild(p.element);
          p.element.classList.remove('dock-hidden');
        } else {
          const g = groupOfPanel(layout, p.id);
          if (g) { layoutEl.querySelector(`.dock-group[data-group="${g.id}"] .dock-group-body`)?.appendChild(p.element); }
        }
      }
    }
    persistSoon();
    try { onChange?.(); } catch { /* ignore */ }
  }

  function activateTab(groupId, panelId) {
    const g = findGroupNode(layout, groupId);
    if (!g || !g.tabs.includes(panelId)) return;
    g.active = panelId;
    const gEl = layoutEl.querySelector(`.dock-group[data-group="${groupId}"]`);
    if (!gEl) { render(); return; }
    gEl.querySelectorAll(':scope > .dock-tabs > .dock-tab').forEach((t) => {
      t.classList.toggle('active', t.dataset.tabPanel === panelId);
    });
    gEl.querySelectorAll(':scope > .dock-group-body > .dock-panel').forEach((pe) => {
      const on = pe.dataset.panel === panelId;
      pe.classList.toggle('dock-hidden', !on);
      const p = panels.get(pe.dataset.panel);
      if (p) { syncShown(p, on); if (on) notifyResizeSoon(p); }
    });
    persistSoon();
  }

  function syncShown(p, visible) {
    const next = Boolean(visible);
    if (p.shown === next) return;
    p.shown = next;
    try { if (next) p.api?.onShow?.(); else p.api?.onHide?.(); } catch (err) { console.warn('[dock] onShow/onHide', err); }
  }

  let resizeRaf = 0;
  const resizeQueue = new Set();
  function notifyResizeSoon(p) {
    resizeQueue.add(p);
    if (resizeRaf) return;
    resizeRaf = requestAnimationFrame(() => {
      resizeRaf = 0;
      const list = [...resizeQueue];
      resizeQueue.clear();
      for (const pp of list) {
        if (!pp.shown) continue;
        try { pp.api?.onResize?.(); } catch { /* ignore */ }
      }
    });
  }

  // ---------------- 分隔条拖动（调整视口大小） ----------------
  function startSplitDrag(splitNode, index, ev, splitEl, cells) {
    ev.preventDefault();
    ev.stopPropagation();
    const isRow = splitNode.dir !== 'col';
    const rect = splitEl.getBoundingClientRect();
    const total = isRow ? rect.width : rect.height;
    const splitterCount = Math.max(0, splitNode.children.length - 1);
    const contentPx = Math.max(1, total - splitterCount * 6);
    const totalFrac = (Number(splitNode.sizes[index]) || 0) + (Number(splitNode.sizes[index + 1]) || 0) || 1;
    const minFrac = Math.min(0.45, MIN_PX / contentPx);
    const startPos = isRow ? ev.clientX : ev.clientY;
    const startA = Number(splitNode.sizes[index]) || 0.5;
    const startB = Number(splitNode.sizes[index + 1]) || 0.5;
    const sum = startA + startB;
    document.body.classList.add('dock-resizing');
    const onMove = (e) => {
      const pos = isRow ? e.clientX : e.clientY;
      const deltaFrac = (pos - startPos) / contentPx;
      let a = clamp(startA + deltaFrac, minFrac, sum - minFrac);
      if (a < minFrac) a = minFrac;
      const b = sum - a;
      splitNode.sizes[index] = a;
      splitNode.sizes[index + 1] = b;
      if (cells[index] && cells[index + 1]) {
        cells[index].style.flexGrow = String(a);
        cells[index + 1].style.flexGrow = String(b);
      }
    };
    const onUp = () => {
      document.removeEventListener('pointermove', onMove, true);
      document.removeEventListener('pointerup', onUp, true);
      document.body.classList.remove('dock-resizing');
      splitDrag = null;
      // 通知所有可见面板尺寸变化
      for (const p of panels.values()) if (p.shown) notifyResizeSoon(p);
      persistSoon();
    };
    splitDrag = { splitNode, index };
    document.addEventListener('pointermove', onMove, true);
    document.addEventListener('pointerup', onUp, true);
  }

  /** 拖动浮动窗时的停靠目标：只有拖到工作区四边（边缘带）或某个标签栏上才停靠，普通移动不误停靠 */
  function floatingDropTarget(cx, cy, panelId) {
    const rootRect = layoutEl.getBoundingClientRect();
    if (cx < rootRect.left || cx > rootRect.right || cy < rootRect.top || cy > rootRect.bottom) return null;
    // 1) 拖到某个标签栏上 → 合并成标签页
    const stack = (document.elementsFromPoint(cx, cy) || []).filter((el) => !el.closest?.(`.dock-float[data-panel="${panelId}"]`));
    for (const el of stack) {
      const groupEl = el.closest?.('.dock-group');
      if (!groupEl || !groupEl.closest('#dockLayout')) continue;
      const tabsEl = el.closest('.dock-tabs');
      if (tabsEl) {
        const g = findGroupNode(layout, groupEl.dataset.group);
        if (g) {
          const r = groupEl.getBoundingClientRect();
          return { groupId: g.id, side: 'center', rect: { left: r.left, top: r.top, width: r.width, height: r.height } };
        }
      }
      break;
    }
    // 2) 拖到工作区边缘 → 整屏分割（左 / 右 / 上 / 下）
    // 边缘停靠感应带：两排顶栏后画布顶部下移，阈值收窄一点，避免在画布中上部拖动浮窗时误触「停靠到上方」
    const EDGE = 64;
    let side = null;
    if (cx - rootRect.left < EDGE) side = 'left';
    else if (rootRect.right - cx < EDGE) side = 'right';
    else if (cy - rootRect.top < EDGE) side = 'top';
    else if (rootRect.bottom - cy < EDGE) side = 'bottom';
    if (!side) return null;
    let rect;
    if (side === 'left') rect = { left: rootRect.left, top: rootRect.top, width: rootRect.width / 2, height: rootRect.height };
    else if (side === 'right') rect = { left: rootRect.left + rootRect.width / 2, top: rootRect.top, width: rootRect.width / 2, height: rootRect.height };
    else if (side === 'top') rect = { left: rootRect.left, top: rootRect.top, width: rootRect.width, height: rootRect.height / 2 };
    else rect = { left: rootRect.left, top: rootRect.top + rootRect.height / 2, width: rootRect.width, height: rootRect.height / 2 };
    return { rootSide: side, rect };
  }

  function dockFloatToRootSide(panelId, side) {
    const p = panels.get(panelId);
    if (!p || !layout) return false;
    p.float = null;
    const dir = (side === 'left' || side === 'right') ? 'row' : 'col';
    const first = side === 'left' || side === 'top';
    const newGroup = { type: 'group', id: uid('g'), tabs: [panelId], active: panelId };
    const old = layout;
    const r = 0.4;
    layout = { type: 'split', id: uid('s'), dir, children: first ? [newGroup, old] : [old, newGroup], sizes: first ? [r, 1 - r] : [1 - r, r] };
    ensureMapPanel();
    render();
    return true;
  }

  // ---------------- 浮动窗拖动 / 缩放 ----------------
  function startFloatDrag(p, f, ev) {
    ev.preventDefault();
    ev.stopPropagation();
    const rootRect = rootEl.getBoundingClientRect();
    const start = { x: ev.clientX, y: ev.clientY, rect: { ...p.float } };
    let moved = false;
    let dropTarget = null;
    const onMove = (e) => {
      const dx = e.clientX - start.x;
      const dy = e.clientY - start.y;
      if (!moved && Math.hypot(dx, dy) < 4) return;
      moved = true;
      dragState = { panelId: p.id, floating: true };
      document.body.classList.add('docking-drag');
      const next = {
        x: clamp(start.rect.x + dx, -start.rect.w + 80, Math.max(40, rootRect.width - 80)),
        y: clamp(start.rect.y + dy, 0, Math.max(0, rootRect.height - 34)),
        w: start.rect.w, h: start.rect.h,
      };
      p.float = next;
      f.style.left = next.x + 'px';
      f.style.top = next.y + 'px';
      // 判断是否拖到停靠区（指针在浮窗外的不透明区域仍可命中背后的视口）
      dropTarget = floatingDropTarget(e.clientX, e.clientY, p.id);
      showDropMark(dropTarget);
    };
    const onUp = (e) => {
      document.removeEventListener('pointermove', onMove, true);
      document.removeEventListener('pointerup', onUp, true);
      document.body.classList.remove('docking-drag');
      dragState = null;
      const target = dropTarget;
      dropTarget = null;
      showDropMark(null);
      if (!moved) return;
      if (target?.rootSide) {
        dockFloatToRootSide(p.id, target.rootSide);
      } else if (target?.groupId) {
        dockAtTarget(p.id, target);
      } else {
        applyFloatRect(f, p.float, p);
        persistSoon();
      }
    };
    document.addEventListener('pointermove', onMove, true);
    document.addEventListener('pointerup', onUp, true);
  }

  function startFloatResize(p, f, dir, ev) {
    ev.preventDefault();
    ev.stopPropagation();
    const rootRect = rootEl.getBoundingClientRect();
    const start = { x: ev.clientX, y: ev.clientY, rect: { ...p.float } };
    const onMove = (e) => {
      const dx = e.clientX - start.x;
      const dy = e.clientY - start.y;
      let { x, y, w, h } = start.rect;
      if (dir.includes('e')) w = start.rect.w + dx;
      if (dir.includes('s')) h = start.rect.h + dy;
      if (dir.includes('w')) { w = start.rect.w - dx; x = start.rect.x + dx; }
      if (dir.includes('n')) { h = start.rect.h - dy; y = start.rect.y + dy; }
      const minW = Math.min(FLOAT_MIN_W, rootRect.width - 16);
      const minH = Math.min(FLOAT_MIN_H, rootRect.height - 16);
      if (w < minW) { if (dir.includes('w')) x -= (minW - w); w = minW; }
      if (h < minH) { if (dir.includes('n')) y -= (minH - h); h = minH; }
      w = Math.min(w, rootRect.width - 4);
      h = Math.min(h, rootRect.height - 4);
      x = clamp(x, 0, Math.max(0, rootRect.width - w));
      y = clamp(y, 0, Math.max(0, rootRect.height - h));
      p.float = { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) };
      f.style.left = p.float.x + 'px';
      f.style.top = p.float.y + 'px';
      f.style.width = p.float.w + 'px';
      f.style.height = p.float.h + 'px';
      notifyResizeSoon(p);
    };
    const onUp = () => {
      document.removeEventListener('pointermove', onMove, true);
      document.removeEventListener('pointerup', onUp, true);
      document.body.classList.remove('dock-resizing');
      persistSoon();
    };
    document.addEventListener('pointermove', onMove, true);
    document.addEventListener('pointerup', onUp, true);
  }

  // ---------------- 标签拖拽 / 停靠命中 ----------------
  function hitDockTarget(cx, cy, dragPanelId) {
    const rootRect = layoutEl.getBoundingClientRect();
    if (cx < rootRect.left || cx > rootRect.right || cy < rootRect.top || cy > rootRect.bottom) return null;
    for (const gEl of layoutEl.querySelectorAll('.dock-group')) {
      const r = gEl.getBoundingClientRect();
      if (r.width < 30 || r.height < 30) continue;
      if (!(cx >= r.left && cx <= r.right && cy >= r.top && cy <= r.bottom)) continue;
      const gid = gEl.dataset.group;
      const group = findGroupNode(layout, gid);
      if (!group) continue;
      if (group.tabs.length === 1 && group.tabs[0] === dragPanelId) continue;
      const edgeX = Math.min(72, r.width * 0.28);
      const edgeY = Math.min(72, r.height * 0.28);
      let side = 'center';
      if (cx - r.left < edgeX) side = 'left';
      else if (r.right - cx < edgeX) side = 'right';
      else if (cy - r.top < edgeY) side = 'top';
      else if (r.bottom - cy < edgeY) side = 'bottom';
      let rect;
      if (side === 'center') rect = { left: r.left, top: r.top, width: r.width, height: r.height };
      else if (side === 'left') rect = { left: r.left, top: r.top, width: r.width / 2, height: r.height };
      else if (side === 'right') rect = { left: r.left + r.width / 2, top: r.top, width: r.width / 2, height: r.height };
      else if (side === 'top') rect = { left: r.left, top: r.top, width: r.width, height: r.height / 2 };
      else rect = { left: r.left, top: r.top + r.height / 2, width: r.width, height: r.height / 2 };
      return { groupId: gid, side, rect };
    }
    return null;
  }

  function showDropMark(target) {
    if (!dropMark) return;
    if (!target) { dropMark.classList.add('hidden'); return; }
    const rootRect = rootEl.getBoundingClientRect();
    const r = target.rect;
    dropMark.style.left = Math.max(0, r.left - rootRect.left) + 'px';
    dropMark.style.top = Math.max(0, r.top - rootRect.top) + 'px';
    dropMark.style.width = Math.max(0, r.width) + 'px';
    dropMark.style.height = Math.max(0, r.height) + 'px';
    dropMark.dataset.side = target.side;
    dropMark.classList.remove('hidden');
  }

  function dockAtTarget(panelId, target) {
    const p = panels.get(panelId);
    if (!p || !target) return;
    const inTree = Boolean(groupOfPanel(layout, panelId));
    if (inTree) {
      layout = removePanelFromNode(layout, panelId).node || defaultGroup();
      ensureMapPanel();
    }
    p.float = null;
    if (target.side === 'center') {
      const g = findGroupNode(layout, target.groupId);
      if (g) { g.tabs.push(panelId); g.active = panelId; }
      else defaultInsert(panelId);
    } else if (findGroupNode(layout, target.groupId)) {
      splitGroupById(target.groupId, target.side, panelId, 0.5);
    } else {
      defaultInsert(panelId);
    }
    render();
  }

  function startTabDrag(panelId, groupId, ev) {
    const startX = ev.clientX, startY = ev.clientY;
    let started = false;
    let target = null;
    let ghost = null;
    const rootRect = rootEl.getBoundingClientRect();
    const onMove = (e) => {
      const dx = e.clientX - startX, dy = e.clientY - startY;
      if (!started && Math.hypot(dx, dy) < 6) return;
      if (!started) {
        started = true;
        dragState = { panelId, fromGroup: groupId };
        document.body.classList.add('docking-drag');
        const p = panels.get(panelId);
        ghost = el('div', 'dock-drag-ghost');
        ghost.appendChild(icoEl('dg-ico', p?.icon || '▦'));
        ghost.appendChild(el('span', 'dg-label', p?.title || '面板'));
        document.body.appendChild(ghost);
      }
      if (ghost) { ghost.style.left = (e.clientX + 10) + 'px'; ghost.style.top = (e.clientY + 8) + 'px'; }
      target = hitDockTarget(e.clientX, e.clientY, panelId);
      showDropMark(target);
    };
    const onUp = (e) => {
      document.removeEventListener('pointermove', onMove, true);
      document.removeEventListener('pointerup', onUp, true);
      document.body.classList.remove('docking-drag');
      ghost?.remove();
      dragState = null;
      const t = target;
      target = null;
      showDropMark(null);
      if (!started) return;
      if (t) {
        dockAtTarget(panelId, t);
        return;
      }
      const insideRoot = e.clientX >= rootRect.left && e.clientX <= rootRect.right && e.clientY >= rootRect.top && e.clientY <= rootRect.bottom;
      const insideWindow = e.clientX >= 0 && e.clientY >= 0 && e.clientX <= window.innerWidth && e.clientY <= window.innerHeight;
      const p = panels.get(panelId);
      if (!insideWindow) {
        // 拖出到屏幕外：变成独立窗口（如果不支持则浮动）
        if (p && canDetach(p)) detachPanel(panelId);
        else if (p && canFloat(p)) floatPanel(panelId);
      } else if (!insideRoot) {
        // 拖出停靠区但仍在窗口内：变成浮动窗（Unity 风格）
        if (p && canFloat(p)) {
          const r = p.float || defaultFloatRect(panelId);
          floatPanel(panelId, { ...r, x: clamp(Math.round(e.clientX - r.w / 2), 8, Math.max(8, rootRect.width - r.w - 8)), y: clamp(Math.round(e.clientY - 20), 8, Math.max(8, rootRect.height - r.h - 8)) });
        }
      }
    };
    document.addEventListener('pointermove', onMove, true);
    document.addEventListener('pointerup', onUp, true);
  }

  // ---------------- 序列化 / 持久化 / 预设 ----------------
  function serialize() {
    const info = { v: 1, layout: layout ? clone(layout) : null, panels: [] };
    for (const p of panels.values()) {
      info.panels.push({
        id: p.id, kind: p.kind, title: p.title, params: clone(p.params || {}),
        closable: p.closable, detachable: p.detachable, floatable: p.floatable,
        float: p.float ? { ...p.float } : null,
      });
    }
    return info;
  }

  function persistNow() {
    if (!persist || !store) return;
    try { store.setItem(storageKey, JSON.stringify(serialize())); } catch { /* ignore */ }
  }
  function persistSoon() {
    if (!persist || !store) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(persistNow, 150);
  }

  function restore(data) {
    if (!data || typeof data !== 'object') return false;
    // 移除旧面板（保留 map 面板元素本身：它是主画布的容器）
    const keepMap = panels.get(mapPanelId);
    for (const p of [...panels.values()]) {
      if (p === keepMap) continue;
      try { p.api?.destroy?.(); } catch { /* ignore */ }
      const f = floatEls.get(p.id);
      if (f) { f.remove(); floatEls.delete(p.id); }
      p.element.remove();
      panels.delete(p.id);
    }
    if (keepMap) {
      keepMap.shown = false; // 强制重新触发布局
      keepMap.float = null;
    }
    // 按保存内容重建面板
    for (const def of data.panels || []) {
      if (!def || typeInvalid(def)) continue;
      if (def.id === mapPanelId) { if (keepMap) keepMap.title = def.title || keepMap.title; continue; }
      createPanel(def);
    }
    layout = sanitizeTree(data.layout ? clone(data.layout) : null) || defaultGroup();
    ensureMapPanel();
    render();
    return true;
  }
  function typeInvalid(def) { return !kinds.has(def.kind); }

  function saveLayoutNow() { persistNow(); }
  function loadSavedLayout() {
    if (!persist || !store) return false;
    try {
      const raw = store.getItem(storageKey);
      if (!raw) return false;
      return restore(JSON.parse(raw));
    } catch { return false; }
  }

  function listPresets() {
    if (!persist || !presetStore) return [];
    try {
      const arr = JSON.parse(presetStore.getItem(presetsKey) || '[]');
      return Array.isArray(arr) ? arr.filter((x) => x && x.name && x.data) : [];
    } catch { return []; }
  }
  function savePreset(name) {
    if (!persist || !presetStore) return false;
    const nm = String(name || '').trim();
    if (!nm) return false;
    const list = listPresets().filter((x) => x.name !== nm);
    list.push({ name: nm, savedAt: Date.now(), data: serialize() });
    try { presetStore.setItem(presetsKey, JSON.stringify(list)); } catch { /* ignore */ }
    return true;
  }
  function deletePreset(name) {
    if (!persist || !presetStore) return;
    const list = listPresets().filter((x) => x.name !== name);
    try { presetStore.setItem(presetsKey, JSON.stringify(list)); } catch { /* ignore */ }
  }
  function applyPreset(name) {
    const found = listPresets().find((x) => x.name === name);
    if (!found) return false;
    return restore(found.data);
  }

  function resetLayout() {
    // 关闭所有附加面板，只留知识图谱铺满（文档 / 星空图谱面板一并关闭）
    restore({ layout: defaultGroup(), panels: [] });
    persistNow();
    return true;
  }

  /** 快捷分屏：把某类面板（已有则复用）停靠到知识图谱右侧 [知识图谱 ratio | 面板 1-ratio] */
  function ensureSidePanel(kind, params = {}, { ratio = 0.42, title = '', reuse = true } = {}) {
    let p = null;
    if (reuse) {
      for (const q of panels.values()) if (q.kind === kind && (!params.mapId || q.params?.mapId === params.mapId) && q.kind !== 'doc') { p = q; break; }
    }
    if (p) {
      if (p.float) { p.float = null; dockPanel(p.id); }
      const g = groupOfPanel(layout, p.id);
      if (g) activateTab(g.id, p.id);
      return p;
    }
    p = createPanel({ kind, params, title: title || undefined });
    if (!p) return null;
    // 若当前只有知识图谱：指定比例并排；否则默认插入
    if (layout.type === 'group' && layout.tabs.length === 1 && layout.tabs[0] === mapPanelId) {
      const newGroup = { type: 'group', id: uid('g'), tabs: [p.id], active: p.id };
      layout = { type: 'split', id: uid('s'), dir: 'row', children: [layout, newGroup], sizes: [1 - ratio, ratio] };
      render();
    } else {
      defaultInsert(p.id);
      render();
    }
    return p;
  }

  // ---------------- 对外 API ----------------
  const dockApi = {
    registerKind,
    createPanel,
    getPanel,
    panels,
    get layout() { return layout; },
    /** 打开面板（默认按当前布局插入；float:true 则浮动窗口） */
    open(kind, params = {}, opts = {}) {
      const def = opts.def || {};
      if (def.id && panels.has(def.id)) {
        const old = panels.get(def.id);
        if (old.api?.update) old.api.update(params, opts);
        return old;
      }
      const p = createPanel({ id: opts.id, kind, params, title: opts.title, closable: opts.closable, detachable: opts.detachable, floatable: opts.floatable });
      if (!p) return null;
      if (opts.float) {
        floatPanel(p.id, opts.floatRect || null);
      } else {
        if (opts.targetGroupId || opts.side) defaultInsert(p.id, opts);
        else defaultInsert(p.id);
        render();
      }
      return p;
    },
    close: closePanel,
    float: floatPanel,
    dock: dockPanel,
    detach: detachPanel,
    setTitle,
    activateTab,
    /** 聚焦到某个面板：浮动的提到最上层；停靠的切到它所在标签组并激活它 */
    focus(id) {
      const p = panels.get(id);
      if (!p) return false;
      if (p.float) {
        const f = floatEls.get(id);
        if (f) { zTop += 1; f.style.zIndex = String(zTop); }
        return true;
      }
      const g = groupOfPanel(layout, id);
      if (g) activateTab(g.id, id);
      return Boolean(g);
    },
    groupOf(id) { const g = groupOfPanel(layout, id); return g ? g.id : null; },
    ensureSidePanel,
    serialize,
    restore,
    saveNow: saveLayoutNow,
    reset: resetLayout,
    savePreset,
    listPresets,
    deletePreset,
    applyPreset,
    init() {
      // 先建立 map 面板（若还没建）
      if (!panels.has(mapPanelId)) createPanel({ id: mapPanelId, kind: 'map', params: {}, title: '知识图谱', closable: false, detachable: false, floatable: false });
      if (!loadSavedLayout()) render();
      // 窗口尺寸变化：重排浮动窗（夹回可视范围）
      window.addEventListener('resize', () => {
        for (const p of panels.values()) {
          if (!p.float) continue;
          const f = floatEls.get(p.id);
          if (f) applyFloatRect(f, p.float, p);
        }
      });
      return dockApi;
    },
    /** 供测试读取的布局摘要 */
    summary() {
      const groups = listGroups(layout).map((g) => ({ id: g.id, tabs: g.tabs.slice(), active: g.active }));
      const floats = [...panels.values()].filter((p) => p.float).map((p) => ({ id: p.id, kind: p.kind, rect: { ...p.float } }));
      const count = (node) => (!node ? 0 : node.type === 'group' ? 1 : node.children.length);
      return { groups, floats, panels: [...panels.values()].map((p) => ({ id: p.id, kind: p.kind, title: p.title, float: Boolean(p.float) })), splitCount: count(layout), depth: treeDepth(layout) };
    },
    _debug: { defaultFloatRect, hitDockTarget, dockAtTarget, startSplitDrag },
  };
  function treeDepth(node) {
    if (!node) return 0;
    if (node.type === 'group') return 1;
    return 1 + Math.max(0, ...node.children.map(treeDepth));
  }
  return dockApi;
}
