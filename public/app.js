import MindElixir from '/vendor/mind-elixir/MindElixir.js';
import { zh_CN } from '/vendor/mind-elixir/i18n.js';

const $ = (id) => document.getElementById(id);
const els = {
  btnBack: $('btnBack'),
  btnForward: $('btnForward'),
  mapTitle: $('mapTitle'),
  searchInput: $('searchInput'),
  searchResults: $('searchResults'),
  saveStatus: $('saveStatus'),
  btnNew: $('btnNew'),
  fileImport: $('fileImport'),
  btnRefresh: $('btnRefresh'),
  mapList: $('mapList'),
  map: $('map'),
  emptyState: $('emptyState'),
  inspectorEmpty: $('inspectorEmpty'),
  inspectorBody: $('inspectorBody'),
  nodeTopic: $('nodeTopic'),
  nodeNote: $('nodeNote'),
  nodeImageBox: $('nodeImageBox'),
  btnPickImage: $('btnPickImage'),
  btnRemoveImage: $('btnRemoveImage'),
  imageFileInput: $('imageFileInput'),
  outLinks: $('outLinks'),
  btnAddLink: $('btnAddLink'),
  backLinks: $('backLinks'),
  linkPicker: $('linkPicker'),
  btnClosePicker: $('btnClosePicker'),
  pickerInput: $('pickerInput'),
  pickerResults: $('pickerResults'),
  toast: $('toast'),
};

const state = {
  maps: [],
  currentMapId: null,
  title: '',
  links: {},
  resolvedLinks: {},
  selectedNodeId: null,
  history: [],
  histIndex: -1,
  saveTimer: null,
  dirty: false,
  silent: false,
  pickerTarget: null,
};

let mind = null;

// ---------------- 基础工具 ----------------
async function api(path, options) {
  const res = await fetch(path, options);
  if (!res.ok) {
    let message = `请求失败 (${res.status})`;
    try {
      const data = await res.json();
      if (data?.error) message = data.error;
    } catch { /* ignore */ }
    throw new Error(message);
  }
  if (res.status === 204) return null;
  return res.json();
}

const jsonOptions = (method, body) => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

let toastTimer = null;
function toast(message, ms = 2400) {
  els.toast.textContent = message;
  els.toast.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.add('hidden'), ms);
}

function setSaveStatus(text) {
  els.saveStatus.textContent = text;
}

function nextFrame() {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

function make(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// ---------------- 图库 ----------------
async function loadMaps() {
  const { maps } = await api('/api/maps');
  state.maps = maps;
  renderMapList();
}

function renderMapList() {
  els.mapList.innerHTML = '';
  if (!state.maps.length) {
    els.mapList.appendChild(make('div', 'map-empty', '还没有脑图。点右上角「新建」，或导入一个 XMind 文件。'));
    return;
  }
  for (const meta of state.maps) {
    const item = make('div', 'map-item' + (meta.id === state.currentMapId ? ' active' : ''));
    item.title = '打开这张脑图';
    item.appendChild(make('div', 'mi-title', meta.title));
    item.appendChild(make('div', 'mi-meta', `${meta.nodeCount} 个节点`));
    const del = make('button', 'mi-del', '×');
    del.title = '删除脑图';
    del.type = 'button';
    del.addEventListener('click', (e) => {
      e.stopPropagation();
      deleteMap(meta);
    });
    item.appendChild(del);
    item.addEventListener('click', () => openMap(meta.id, { pushHistory: true }));
    els.mapList.appendChild(item);
  }
}

async function deleteMap(meta) {
  if (!confirm(`删除「${meta.title}」？文件会从磁盘移除，不能撤销。`)) return;
  try {
    await flushSave();
    await api(`/api/maps/${meta.id}`, { method: 'DELETE' });
    if (state.currentMapId === meta.id) {
      destroyMind();
      state.currentMapId = null;
      state.title = '';
      state.links = {};
      state.resolvedLinks = {};
      state.selectedNodeId = null;
      state.history = [];
      state.histIndex = -1;
      els.mapTitle.textContent = '未打开脑图';
      els.emptyState.classList.remove('hidden');
      showInspectorEmpty();
      updateNavButtons();
    }
    await loadMaps();
    if (!state.currentMapId && state.maps.length) {
      await openMap(state.maps[0].id, { pushHistory: true });
    }
    toast('已删除');
  } catch (err) {
    toast('删除失败：' + err.message);
  }
}

// ---------------- 脑图挂载 ----------------
// 固定为 XMind 逻辑图（右向）风格：白底卡片 + 灰色细边 + 暖色分支线
const ML_THEME = {
  ...MindElixir.THEME,
  name: 'MindLink Light',
  palette: ['#e8813a', '#e25b45', '#d7a13c', '#3f9e6e', '#3d8bd9', '#8a6bd6', '#cf5c94', '#6b7280'],
  cssVar: {
    ...MindElixir.THEME.cssVar,
    '--node-gap-x': '26px',
    '--node-gap-y': '10px',
    '--main-gap-x': '52px',
    '--main-gap-y': '32px',
    '--root-radius': '10px',
    '--main-radius': '8px',
    '--root-color': '#1f2328',
    '--root-bgcolor': '#ffffff',
    '--root-border-color': '#8d949e',
    '--main-border': '1px solid #c9ced6',
    '--main-color': '#1f2328',
    '--main-bgcolor': '#ffffff',
    '--main-bgcolor-transparent': '#ffffff',
    '--topic-padding': '4px 8px',
    '--color': '#4b5563',
    '--bgcolor': '#f6f7f9',
    '--selected': '#2f6fed',
    '--accent-color': '#e8813a',
    '--panel-color': '#333333',
    '--panel-bgcolor': '#ffffff',
    '--panel-border-color': '#e5e7eb',
    '--map-padding': '40px 60px',
  },
};

function destroyMind() {
  if (!mind) return;
  try { mind.destroy(); } catch { /* ignore */ }
  mind = null;
}

async function mountMind(data) {
  destroyMind();
  els.map.innerHTML = '';
  mind = new MindElixir({
    el: els.map,
    // 固定布局：只要右向逻辑图（不提供左向/双侧/向下切换）
    direction: MindElixir.RIGHT,
    editable: true,
    toolBar: true,
    keypress: true,
    contextMenu: { locale: zh_CN },
    theme: ML_THEME,
    scaleMin: 0.3,
    scaleMax: 2.4,
    overflowHidden: false,
  });
  mind.bus.addListener('operation', () => {
    if (state.silent) return;
    scheduleSave();
    // 节点改名 / 增删后，右侧面板与链接标签跟着刷新
    setTimeout(() => {
      if (state.selectedNodeId) renderInspector();
    }, 0);
  });
  mind.bus.addListener('selectNodes', (nodes) => {
    const last = Array.isArray(nodes) ? nodes[nodes.length - 1] : null;
    if (last) {
      state.selectedNodeId = last.id;
      renderInspector();
    }
  });
  const initData = structuredClone(data);
  initData.direction = 1;
  const err = await mind.init(initData);
  if (err) throw err;
  try { mind.scaleFit(); } catch { /* ignore */ }
  await nextFrame();
}

function serializeCurrentData() {
  if (!mind) return { nodeData: { id: 'root', topic: '空' } };
  const raw = mind.getData();
  const KEEP = ['style', 'tags', 'icons', 'hyperLink', 'expanded', 'image', 'branchColor', 'dangerouslySetInnerHTML', 'note', 'metadata', 'direction'];
  const cleanNode = (node) => {
    const out = { id: String(node.id), topic: String(node.topic ?? '') };
    for (const key of KEEP) {
      if (node[key] !== undefined) out[key] = node[key];
    }
    if (Array.isArray(node.children) && node.children.length) {
      out.children = node.children.map(cleanNode);
    }
    return out;
  };
  const data = { nodeData: cleanNode(raw.nodeData), direction: 1 };
  if (Array.isArray(raw.arrows) && raw.arrows.length) data.arrows = raw.arrows;
  if (Array.isArray(raw.summaries) && raw.summaries.length) data.summaries = raw.summaries;
  return data;
}

function findNodeElement(id) {
  if (!id) return null;
  const list = document.querySelectorAll('#map .me-tpc');
  for (const el of list) {
    if (el.dataset.nodeid === 'me' + id) return el;
  }
  return null;
}

function expandPath(node, targetId) {
  if (!node) return false;
  if (node.id === targetId) return true;
  let found = false;
  for (const child of node.children || []) {
    if (expandPath(child, targetId)) { found = true; break; }
  }
  if (found && node.expanded === false) node.expanded = true;
  return found;
}

// ---------------- 打开 / 跳转 / 历史 ----------------
async function openMap(mapId, { nodeId = null, pushHistory = true } = {}) {
  try {
    await flushSave();
    const rec = await api(`/api/maps/${mapId}`);
    state.currentMapId = rec.id;
    state.title = rec.title;
    state.links = rec.links || {};
    state.resolvedLinks = rec.resolvedLinks || {};
    state.selectedNodeId = null;
    els.mapTitle.textContent = rec.title;
    els.emptyState.classList.add('hidden');
    renderMapList();

    const data = structuredClone(rec.data);
    if (nodeId) expandPath(data.nodeData, nodeId);
    await mountMind(data);

    if (nodeId) {
      await nextFrame();
      const el = findNodeElement(nodeId);
      if (el) {
        state.selectedNodeId = nodeId;
        mind.selectNode(el);
        mind.scrollIntoView(el, true);
        el.classList.add('pulse');
        setTimeout(() => el.classList.remove('pulse'), 1800);
        renderInspector();
      } else {
        showInspectorEmpty();
      }
    } else {
      showInspectorEmpty();
    }
    if (pushHistory) pushHistoryEntry({ mapId: rec.id, nodeId: nodeId || null });
    updateNavButtons();
    setSaveStatus('已保存');
  } catch (err) {
    toast(err.message || '打开失败');
  }
}

function pushHistoryEntry(entry) {
  if (state.histIndex < state.history.length - 1) {
    state.history = state.history.slice(0, state.histIndex + 1);
  }
  const last = state.history[state.histIndex];
  if (last && last.mapId === entry.mapId && last.nodeId === entry.nodeId) return;
  state.history.push(entry);
  state.histIndex = state.history.length - 1;
  updateNavButtons();
}

function updateNavButtons() {
  els.btnBack.disabled = state.histIndex <= 0;
  els.btnForward.disabled = state.histIndex >= state.history.length - 1;
}

async function goHistory(delta) {
  const target = state.histIndex + delta;
  if (target < 0 || target >= state.history.length) return;
  state.histIndex = target;
  const entry = state.history[target];
  updateNavButtons();
  await openMap(entry.mapId, { nodeId: entry.nodeId, pushHistory: false });
  updateNavButtons();
}

function syncHistoryCurrent() {
  if (state.histIndex >= 0 && state.history[state.histIndex]) {
    state.history[state.histIndex] = { mapId: state.currentMapId, nodeId: state.selectedNodeId || null };
  }
}

async function jumpTo(mapId, nodeId) {
  if (!mapId || !nodeId) return;
  syncHistoryCurrent();
  if (mapId !== state.currentMapId) {
    await openMap(mapId, { nodeId, pushHistory: true });
    return;
  }
  // 同一张图：目标可能在折叠的分支里，先展开再定位
  const data = serializeCurrentData();
  const changed = expandPath(data.nodeData, nodeId);
  let el = findNodeElement(nodeId);
  if (!el && changed) {
    await mountMind(data);
    el = findNodeElement(nodeId);
  }
  if (!el) {
    toast('目标节点已不存在');
    return;
  }
  state.selectedNodeId = nodeId;
  mind.selectNode(el);
  mind.scrollIntoView(el, true);
  el.classList.add('pulse');
  setTimeout(() => el.classList.remove('pulse'), 1800);
  renderInspector();
  pushHistoryEntry({ mapId, nodeId });
}

// ---------------- 保存 ----------------
function scheduleSave() {
  state.dirty = true;
  setSaveStatus('未保存…');
  clearTimeout(state.saveTimer);
  state.saveTimer = setTimeout(() => {
    saveNow().catch((err) => toast('保存失败：' + err.message));
  }, 500);
}

async function flushSave() {
  clearTimeout(state.saveTimer);
  if (state.dirty) {
    try { await saveNow(); } catch (err) { toast('保存失败：' + err.message); }
  }
}

async function saveNow() {
  if (!state.currentMapId || !mind) return null;
  clearTimeout(state.saveTimer);
  state.dirty = false;
  setSaveStatus('保存中…');
  try {
    const payload = { title: state.title, data: serializeCurrentData(), links: state.links };
    const saved = await api(`/api/maps/${state.currentMapId}`, jsonOptions('PUT', payload));
    state.links = saved.links || {};
    state.resolvedLinks = saved.resolvedLinks || {};
    const summary = {
      id: saved.id, title: saved.title, fileName: saved.fileName,
      createdAt: saved.createdAt, updatedAt: saved.updatedAt, nodeCount: saved.nodeCount,
    };
    state.maps = state.maps.map((m) => (m.id === saved.id ? summary : m));
    renderMapList();
    const t = new Date();
    const hh = String(t.getHours()).padStart(2, '0');
    const mm = String(t.getMinutes()).padStart(2, '0');
    const ss = String(t.getSeconds()).padStart(2, '0');
    setSaveStatus(`已保存 ${hh}:${mm}:${ss}`);
    return saved;
  } catch (err) {
    state.dirty = true;
    setSaveStatus('保存失败');
    throw err;
  }
}

// ---------------- 右侧面板 ----------------
function showInspectorEmpty() {
  els.inspectorBody.classList.add('hidden');
  els.inspectorEmpty.classList.remove('hidden');
}

function renderInspector() {
  const nodeId = state.selectedNodeId;
  if (!nodeId || !mind) return showInspectorEmpty();
  const el = findNodeElement(nodeId);
  if (!el || !el.nodeObj) return showInspectorEmpty();
  const node = el.nodeObj;
  els.inspectorEmpty.classList.add('hidden');
  els.inspectorBody.classList.remove('hidden');
  els.nodeTopic.textContent = node.topic || '（空主题）';
  els.nodeNote.value = node.note || '';
  renderImageSection(node);
  renderOutLinks(nodeId);
  loadBacklinks(nodeId);
}

function renderImageSection(node) {
  els.nodeImageBox.innerHTML = '';
  const img = node?.image;
  if (img?.url) {
    const preview = document.createElement('img');
    preview.src = img.url;
    preview.alt = '节点图片';
    els.nodeImageBox.appendChild(preview);
    const isGif = /\.gif(\?|$)/i.test(img.url);
    els.nodeImageBox.appendChild(
      make('div', 'img-meta', `已嵌入 ${img.width}×${img.height}${isGif ? ' · GIF 动图' : ''}`)
    );
    els.btnRemoveImage.classList.remove('hidden');
  } else {
    els.nodeImageBox.appendChild(make('div', 'img-empty', '还没有图片'));
    els.btnRemoveImage.classList.add('hidden');
  }
}

async function uploadAssetFile(file) {
  const res = await fetch('/api/assets', {
    method: 'POST',
    headers: {
      'Content-Type': file.type || 'application/octet-stream',
      'X-File-Name': encodeURIComponent(file.name || 'image.png'),
    },
    body: file,
  });
  let data = null;
  try { data = await res.json(); } catch { /* ignore */ }
  if (!res.ok) throw new Error(data?.error || `上传失败 (${res.status})`);
  return data;
}

function setNodeImage(nodeId, image) {
  const el = findNodeElement(nodeId);
  if (!el || !mind) return false;
  state.silent = true;
  try {
    mind.reshapeNode(el, { image });
    if (typeof mind.layout === 'function') mind.layout();
    if (typeof mind.linkDiv === 'function') mind.linkDiv();
    // layout() 会重建节点 DOM，重新选中以保持高亮与键盘操作
    const again = findNodeElement(nodeId);
    if (again) {
      try { mind.selectNode(again); } catch { /* ignore */ }
    }
  } finally {
    state.silent = false;
  }
  return true;
}

function isImageFile(file) {
  return /^image\//.test(file?.type || '') || /\.(png|jpe?g|gif|webp|svg|bmp)$/i.test(file?.name || '');
}

async function attachImageToNode(nodeId, file) {
  if (!file) return;
  if (!isImageFile(file)) {
    toast('目前只支持图片 / GIF（视频嵌入留待下一步）');
    return;
  }
  try {
    const asset = await uploadAssetFile(file);
    const ok = setNodeImage(nodeId, { url: asset.url, width: asset.width || 240, height: asset.height || 160 });
    if (!ok) { toast('节点已不存在'); return; }
    scheduleSave();
    await flushSave();
    renderInspector();
    const isGif = /gif/i.test(file.type || '') || /\.gif$/i.test(file.name || '');
    toast(isGif ? '已嵌入 GIF 动图' : '已嵌入图片');
  } catch (err) {
    toast('图片添加失败：' + err.message);
  }
}

async function removeImageFromNode(nodeId) {
  if (!setNodeImage(nodeId, undefined)) return;
  scheduleSave();
  await flushSave();
  renderInspector();
  toast('已移除图片');
}

function renderLinkEmpty(container, text) {
  container.innerHTML = '';
  container.appendChild(make('div', 'link-empty', text));
}

function renderOutLinks(nodeId) {
  const list = state.resolvedLinks?.[nodeId] || [];
  els.outLinks.innerHTML = '';
  if (!list.length) return renderLinkEmpty(els.outLinks, '还没有跳转链接');
  for (const link of list) {
    const row = make('div', 'link-row' + (link.type === 'node' && !link.exists ? ' dead' : ''));
    const labelBox = make('div', 'lr-label');
    labelBox.appendChild(make('div', 'lr-name', link.label || '（空）'));
    labelBox.appendChild(make('div', 'lr-map', link.type === 'node' ? (link.mapTitle || '') : '外部网页'));
    row.appendChild(labelBox);
    const remove = make('button', 'lr-x', '×');
    remove.type = 'button';
    remove.title = '移除这条链接';
    remove.addEventListener('click', (e) => {
      e.stopPropagation();
      removeLink(nodeId, link);
    });
    row.appendChild(remove);
    row.title = link.type === 'node' ? '点击跳转' : '点击打开网页';
    row.addEventListener('click', () => {
      if (link.type === 'url') window.open(link.url, '_blank', 'noopener');
      else if (link.exists) jumpTo(link.mapId, link.nodeId);
      else toast('目标节点已不存在');
    });
    els.outLinks.appendChild(row);
  }
}

let backlinkToken = 0;
async function loadBacklinks(nodeId) {
  const token = ++backlinkToken;
  const mapId = state.currentMapId;
  try {
    const { backlinks } = await api(`/api/backlinks?mapId=${encodeURIComponent(mapId)}&nodeId=${encodeURIComponent(nodeId)}`);
    if (token !== backlinkToken || state.selectedNodeId !== nodeId) return;
    els.backLinks.innerHTML = '';
    if (!backlinks.length) return renderLinkEmpty(els.backLinks, '还没有节点引用它');
    for (const b of backlinks) {
      const row = make('div', 'link-row');
      const labelBox = make('div', 'lr-label');
      labelBox.appendChild(make('div', 'lr-name', b.topic));
      labelBox.appendChild(make('div', 'lr-map', b.mapTitle));
      row.appendChild(labelBox);
      row.title = '点击跳到引用它的节点';
      row.addEventListener('click', () => jumpTo(b.mapId, b.nodeId));
      els.backLinks.appendChild(row);
    }
  } catch (err) {
    if (token === backlinkToken) renderLinkEmpty(els.backLinks, '加载失败：' + err.message);
  }
}

// ---------------- 链接的增删 ----------------
function linkHref(link) {
  if (!link) return undefined;
  if (link.url) return link.url;
  if (link.to) return `mindlink://${link.to}`;
  return undefined;
}

function applyHyperLinks(nodeId) {
  const first = (state.links[nodeId] || [])[0];
  const href = linkHref(first);
  const el = findNodeElement(nodeId);
  if (!el || !mind) return;
  state.silent = true;
  try {
    mind.reshapeNode(el, { hyperLink: href });
  } catch (err) {
    console.warn('更新节点链接标记失败', err);
  } finally {
    state.silent = false;
  }
}

async function addLink(nodeId, target) {
  if (target.mapId === state.currentMapId && target.nodeId === nodeId) {
    toast('不能链接到自己');
    return;
  }
  const to = `${target.mapId}:${target.nodeId}`;
  const list = state.links[nodeId] || (state.links[nodeId] = []);
  if (list.some((l) => l.to === to)) {
    toast('已经链接过这个节点了');
    return;
  }
  list.push({ to });
  applyHyperLinks(nodeId);
  await saveNow();
  renderInspector();
  toast('已添加跳转链接');
}

async function removeLink(nodeId, link) {
  const list = state.links[nodeId] || [];
  const idx = list.findIndex((l) => (link.type === 'url' ? l.url === link.url : l.to === link.to));
  if (idx < 0) return;
  list.splice(idx, 1);
  if (!list.length) delete state.links[nodeId];
  applyHyperLinks(nodeId);
  await saveNow();
  renderInspector();
  toast('已移除链接');
}

// ---------------- 链接选择器 ----------------
let pickerTimer = null;
function openLinkPicker() {
  const nodeId = state.selectedNodeId;
  if (!nodeId) return;
  state.pickerTarget = nodeId;
  els.linkPicker.classList.remove('hidden');
  els.pickerInput.value = '';
  els.pickerResults.innerHTML = '';
  if (mind) {
    const el = findNodeElement(nodeId);
    if (el?.nodeObj) {
      els.pickerInput.placeholder = `搜索要链接到的节点（当前：${el.nodeObj.topic || '空'}）`;
    }
  }
  els.pickerInput.focus();
}

function closeLinkPicker() {
  els.linkPicker.classList.add('hidden');
  state.pickerTarget = null;
}

async function searchPicker() {
  const q = els.pickerInput.value.trim();
  if (!q) { els.pickerResults.innerHTML = ''; return; }
  try {
    const { results } = await api('/api/search?q=' + encodeURIComponent(q));
    els.pickerResults.innerHTML = '';
    if (!results.length) {
      els.pickerResults.appendChild(make('div', 'picker-empty', '没有找到匹配的节点'));
      return;
    }
    for (const r of results) {
      const item = make('div', 'picker-item');
      item.appendChild(make('div', 'pi-topic', r.topic));
      item.appendChild(make('div', 'pi-meta', r.mapTitle + (r.snippet ? ' · ' + r.snippet : '')));
      item.addEventListener('click', async () => {
        const targetNode = state.pickerTarget;
        closeLinkPicker();
        if (!targetNode) return;
        try { await addLink(targetNode, r); } catch (err) { toast(err.message); }
      });
      els.pickerResults.appendChild(item);
    }
  } catch (err) {
    els.pickerResults.innerHTML = '';
    els.pickerResults.appendChild(make('div', 'picker-empty', '搜索失败：' + err.message));
  }
}

// ---------------- 全局搜索下拉 ----------------
let searchTimer = null;
let searchSeq = 0;
function hideSearchResults() {
  els.searchResults.classList.add('hidden');
}

async function runGlobalSearch() {
  const q = els.searchInput.value.trim();
  const seq = ++searchSeq;
  if (!q) { hideSearchResults(); els.searchResults.innerHTML = ''; return; }
  try {
    const { results } = await api('/api/search?q=' + encodeURIComponent(q));
    if (seq !== searchSeq) return;
    els.searchResults.innerHTML = '';
    if (!results.length) {
      const item = make('div', 'search-item');
      item.appendChild(make('div', 'si-meta', '没有找到匹配的节点'));
      els.searchResults.appendChild(item);
    } else {
      for (const r of results) {
        const item = make('div', 'search-item');
        const title = make('div', 'si-topic');
        title.appendChild(make('span', '', r.topic));
        if (r.field === 'note') title.appendChild(make('span', 'badge note', '备注命中'));
        else title.appendChild(make('span', 'badge', '标题命中'));
        item.appendChild(title);
        item.appendChild(make('div', 'si-meta', r.mapTitle));
        if (r.snippet) item.appendChild(make('div', 'si-snippet', r.snippet));
        item.addEventListener('click', () => {
          hideSearchResults();
          els.searchInput.value = '';
          jumpTo(r.mapId, r.nodeId);
        });
        els.searchResults.appendChild(item);
      }
    }
    els.searchResults.classList.remove('hidden');
  } catch (err) {
    if (seq !== searchSeq) return;
    els.searchResults.innerHTML = '';
    els.searchResults.appendChild(make('div', 'search-item', '搜索失败：' + err.message));
    els.searchResults.classList.remove('hidden');
  }
}

// ---------------- 新建 / 导入 ----------------
async function createNewMap() {
  const title = prompt('新脑图的标题', '未命名脑图');
  if (title === null) return;
  try {
    await flushSave();
    const meta = await api('/api/maps', jsonOptions('POST', { title: (title || '').trim() || '未命名脑图' }));
    await loadMaps();
    await openMap(meta.id, { pushHistory: true });
    toast('已创建');
  } catch (err) {
    toast('创建失败：' + err.message);
  }
}

async function importXmindFile(file) {
  try {
    await flushSave();
    const buffer = await file.arrayBuffer();
    const res = await fetch('/api/import/xmind', {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: buffer,
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '导入失败');
    await loadMaps();
    if (data.created?.length) {
      toast(`已导入 ${data.created.length} 张脑图`);
      await openMap(data.created[0].id, { pushHistory: true });
    }
  } catch (err) {
    toast('导入失败：' + err.message);
  }
}

// ---------------- 全局事件绑定 ----------------
function bindEvents() {
  els.btnNew.addEventListener('click', createNewMap);
  els.btnRefresh.addEventListener('click', () => loadMaps().catch((err) => toast(err.message)));
  els.btnBack.addEventListener('click', () => goHistory(-1));
  els.btnForward.addEventListener('click', () => goHistory(1));
  els.fileImport.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) importXmindFile(file);
  });

  els.nodeNote.addEventListener('input', () => {
    const id = state.selectedNodeId;
    if (!id) return;
    const el = findNodeElement(id);
    if (!el || !el.nodeObj) return;
    el.nodeObj.note = els.nodeNote.value;
    scheduleSave();
  });

  // ---------- 图片 / GIF 嵌入 ----------
  let imageTargetId = null;
  els.btnPickImage.addEventListener('click', () => {
    if (!state.selectedNodeId) return;
    imageTargetId = state.selectedNodeId;
    els.imageFileInput.value = '';
    els.imageFileInput.click();
  });
  els.imageFileInput.addEventListener('change', () => {
    const file = els.imageFileInput.files?.[0];
    const target = imageTargetId;
    imageTargetId = null;
    els.imageFileInput.value = '';
    if (file && target) attachImageToNode(target, file);
  });
  els.btnRemoveImage.addEventListener('click', () => {
    if (state.selectedNodeId) removeImageFromNode(state.selectedNodeId);
  });

  // Ctrl+V 粘贴图片到当前选中节点
  document.addEventListener('paste', (e) => {
    const active = document.activeElement;
    if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable)) return;
    if (document.querySelector('#input-box')) return; // 正在编辑节点文字
    const items = e.clipboardData?.items || [];
    let file = null;
    for (const item of items) {
      if (item.kind === 'file' && /^image\//.test(item.type)) {
        file = item.getAsFile();
        break;
      }
    }
    if (!file) return;
    if (!state.selectedNodeId) {
      toast('请先选中一个节点，再粘贴图片');
      return;
    }
    e.preventDefault();
    attachImageToNode(state.selectedNodeId, file);
  });

  // 拖图片到画布里的节点上
  const workspace = document.getElementById('workspace');
  workspace.addEventListener('dragover', (e) => {
    if ([...(e.dataTransfer?.types || [])].includes('Files')) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    }
  });
  workspace.addEventListener('drop', (e) => {
    const files = [...(e.dataTransfer?.files || [])].filter(isImageFile);
    if (!files.length) return;
    e.preventDefault();
    const tpc = document.elementFromPoint(e.clientX, e.clientY)?.closest?.('.me-tpc');
    let nodeId = tpc?.dataset?.nodeid ? tpc.dataset.nodeid.replace(/^me/, '') : null;
    if (!nodeId) nodeId = state.selectedNodeId;
    if (!nodeId) {
      toast('请把图片拖到某个节点上，或先选中一个节点');
      return;
    }
    attachImageToNode(nodeId, files[0]);
  });

  els.btnAddLink.addEventListener('click', openLinkPicker);
  els.btnClosePicker.addEventListener('click', closeLinkPicker);
  els.linkPicker.addEventListener('mousedown', (e) => {
    if (e.target === els.linkPicker) closeLinkPicker();
  });
  els.pickerInput.addEventListener('input', () => {
    clearTimeout(pickerTimer);
    pickerTimer = setTimeout(searchPicker, 150);
  });

  els.searchInput.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(runGlobalSearch, 160);
  });
  els.searchInput.addEventListener('focus', () => {
    if (els.searchResults.children.length) els.searchResults.classList.remove('hidden');
  });
  els.searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { hideSearchResults(); els.searchInput.blur(); }
    if (e.key === 'Enter') { clearTimeout(searchTimer); runGlobalSearch(); }
  });
  document.addEventListener('mousedown', (e) => {
    if (!e.target.closest('.search-wrap')) hideSearchResults();
  });

  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      els.searchInput.focus();
      els.searchInput.select();
    }
    if (e.key === 'Escape') {
      if (!els.linkPicker.classList.contains('hidden')) closeLinkPicker();
      hideSearchResults();
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      flushSave().then(() => toast('已保存')).catch(() => {});
    }
  });

  // 拦截节点上的 mindlink:// 链接图标
  document.addEventListener('click', (e) => {
    const anchor = e.target.closest?.('a.hyper-link');
    if (!anchor) return;
    const href = anchor.getAttribute('href') || '';
    if (!href.startsWith('mindlink://')) return;
    e.preventDefault();
    e.stopPropagation();
    const raw = href.slice('mindlink://'.length);
    const sep = raw.indexOf(':');
    if (sep > 0) jumpTo(raw.slice(0, sep), raw.slice(sep + 1));
  }, true);

  document.addEventListener('visibilitychange', () => {
    if (document.hidden && state.dirty) flushSave();
  });
}

async function boot() {
  bindEvents();
  try {
    await loadMaps();
    if (state.maps.length) {
      await openMap(state.maps[0].id, { pushHistory: true });
    } else {
      showInspectorEmpty();
    }
  } catch (err) {
    toast('启动失败：' + err.message);
  }
}

boot();
