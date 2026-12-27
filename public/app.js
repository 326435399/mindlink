import MindElixir from '/vendor/mind-elixir/MindElixir.js';
import { zh_CN } from '/vendor/mind-elixir/i18n.js';
import {
  runsToPlain,
  normalizeRuns,
  hasRichFormat,
  validRichForNode,
  styleRange,
  rangeEvery,
  stripLinks,
  diffRuns,
} from '/static/rich-runs.js';
import { assetPathOf, openWithSystemApp } from '/static/open-utils.js';
import { parseCanvasTransform, formatCanvasTransform } from '/static/view-transform.js';
import { initHoverTips } from '/static/hover-tip.js';
import { EMOJI_TO_WI, splitLeadingIcon, stripIconGlyphs, makeWiEl } from '/static/icon-text.js';
import {
  formatVideoTime,
  formatClipTime,
  parseVideoTimeInput,
  normalizeVideoRegions,
  normalizeVideoClip,
  normalizeVideoBookmarks,
  videoClipBounds,
  flattenVideoRegions,
  ancestorVideoRegions,
  regionBounds,
  clampVideoTime,
  stepVideoTime,
  frameStepSeconds,
  VIDEO_REGION_LIMIT,
  DEFAULT_FPS,
  decodeSubtitleBytes,
  normalizeSubtitleText,
} from '/static/video-study.js';
import { PERSONAL_TEMPLATES, TEMPLATE_DEMOS, templateDemoKeys, buildTemplateData, cloneTemplateData, remapTemplateLinks, stripTemplateData } from '/static/templates.js';
import {
  SHORTCUTS_STORAGE_KEY,
  DEFAULT_PRESET_NAME,
  comboFromEvent,
  normalizeCombo,
  comboLabel,
  isModifierKey,
  defaultBindings,
  sanitizeBindings,
  findConflict,
  resolveActionForCombo,
  parseShortcutState,
  serializeShortcutState,
  sameBindings,
} from '/static/shortcuts.js';
import { createDock } from '/static/dock.js';
import {
  MATERIAL_ACTIONS,
  materialDef,
  materialLabel,
  materialIcon,
  materialDocSpec,
  materialDocKind,
  materialInteractionHint,
  materialPanelKey,
  resolveMaterialAction,
  normalizeMaterialItem,
  classifyMaterialFile,
  materialTitle,
} from '/static/materials.js';
import {
  STUDY_ICON,
  PRIORITIES,
  ICON_TAGS,
  MAX_ICON_TAGS,
  priorityInfo,
  iconTagInfo,
  studyState,
  studyBadgeTitle,
  startStudy,
  reviewStudy,
  normalizeStudy,
  normalizePriority,
  normalizeIconTags,
  reviewToast,
  startToast,
  formatDuration,
} from '/static/badge-logic.js';

const PAGE_PARAMS = new URLSearchParams(location.search);
// 所有窗口（主窗口 / 参考窗）都是完整功能的工作窗口（可编辑、可连主窗）；ref 只标记「从链接 / 参考窗打开」
const IS_REF = PAGE_PARAMS.has('ref');
// embed = 被停靠面板 / 内嵌参考视图加载（隐藏多余按钮、默认收起左右栏、不写全局界面偏好）
const IS_EMBED = PAGE_PARAMS.has('embed');
// docwin = 独立「资料窗口」（Electron 顶层窗口，可放到另一块屏幕；只显示一份资料面板）
const IS_DOCWIN = PAGE_PARAMS.get('docwin') === '1';
// 书签页是主窗口专属功能（参考窗 / 独立参考窗 / 内嵌面板不显示书签栏与书签操作）
const BOOKMARKS_ENABLED = !IS_REF && !IS_EMBED;
// 每个窗口一个客户端标识：保存时随请求带给服务端，用于多窗口实时同步时跳过自己
const CLIENT_ID = (typeof crypto !== 'undefined' && crypto.randomUUID)
  ? crypto.randomUUID()
  : 'c-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);

const $ = (id) => document.getElementById(id);
const els = {
  brand: $('brand'),
  winBadge: $('winBadge'),
  winBadgeLetter: $('winBadgeLetter'),
  winBadgeName: $('winBadgeName'),
  selKeepChip: $('selKeepChip'),
  selKeepText: $('selKeepText'),
  selKeepClear: $('selKeepClear'),
  btnSave: $('btnSave'),
  btnReadMode: $('btnReadMode'),
  btnWinName: $('btnWinName'),
  btnFav: $('btnFav'),
  btnFile: $('btnFile'),
  btnSwapWin: $('btnSwapWin'),
  swapModal: $('swapModal'),
  swapList: $('swapList'),
  swapClose: $('swapClose'),
  refPickModal: $('refPickModal'),
  refPickList: $('refPickList'),
  refPickClose: $('refPickClose'),
  refPickCancel: $('refPickCancel'),
  refPickNew: $('refPickNew'),
  swapCancel: $('swapCancel'),
  btnTemplate: $('btnTemplate'),
  btnOrganize: $('btnOrganize'),
  btnOpenWin: $('btnOpenWin'),
  btnHelpWin: $('btnHelpWin'),
  btnMore: $('btnMore'),
  btnRefLinkHost: $('btnRefLinkHost'),
  btnRefLinkHostLabel: $('btnRefLinkHostLabel'),
  btnRefLinkPick: $('btnRefLinkPick'),
  linkWinWrap: $('linkWinWrap'),
  btnRefDock: $('btnRefDock'),
  edgeSideToggle: $('edgeSideToggle'),
  edgeInspToggle: $('edgeInspToggle'),
  sidebar: $('sidebar'),
  sidebarResizer: $('sidebarResizer'),
  btnBack: $('btnBack'),
  btnForward: $('btnForward'),
  mapTitle: $('mapTitle'),
  searchInput: $('searchInput'),
  searchResults: $('searchResults'),
  searchPop: $('searchPop'),
  searchScopePop: $('searchScopePop'),
  searchScopeBtn: $('searchScopeBtn'),
  searchScopeCount: $('searchScopeCount'),
  saveStatus: $('saveStatus'),
  fileImport: $('fileImport'),
  backupImport: $('backupImport'),
  vaultPath: $('vaultPath'),
  btnOpenVault: $('btnOpenVault'),
  btnRefresh: $('btnRefresh'),
  btnNewFolder: $('btnNewFolder'),
  libFilter: $('libFilter'),
  libCrumb: $('libCrumb'),
  mapList: $('mapList'),
  libModal: $('libModal'),
  libModalTitle: $('libModalTitle'),
  libModalBody: $('libModalBody'),
  libModalOk: $('libModalOk'),
  libModalCancel: $('libModalCancel'),
  libModalClose: $('libModalClose'),
  map: $('map'),
  emptyState: $('emptyState'),
  inspectorEmpty: $('inspectorEmpty'),
  inspectorBody: $('inspectorBody'),
  nodeTopic: $('nodeTopic'),
  nodeTags: $('nodeTags'),
  nodeTagInput: $('nodeTagInput'),
  nodeAliases: $('nodeAliases'),
  nodeAliasInput: $('nodeAliasInput'),
  nodeNote: $('nodeNote'),
  nodeImageBox: $('nodeImageBox'),
  btnPickImage: $('btnPickImage'),
  btnRemoveImage: $('btnRemoveImage'),
  imageFileInput: $('imageFileInput'),
  outLinks: $('outLinks'),
  btnAddLink: $('btnAddLink'),
  backLinks: $('backLinks'),
  toast: $('toast'),
  // 视频与文档附件
  mediaList: $('mediaList'),
  btnPickVideo: $('btnPickVideo'),
  btnPickAudio: $('btnPickAudio'),
  btnPickDoc: $('btnPickDoc'),
  btnAddUrl: $('btnAddUrl'),
  videoFileInput: $('videoFileInput'),
  audioFileInput: $('audioFileInput'),
  docFileInput: $('docFileInput'),
  inlineResFileInput: $('inlineResFileInput'),
  // 富文本右键菜单
  richMenu: $('richMenu'),
  rmBold: $('rmBold'),
  rmSendRef: $('rmSendRef'),
  rmCopyLink: $('rmCopyLink'),
  rmLink: $('rmLink'),
  rmUnlink: $('rmUnlink'),
  rmClear: $('rmClear'),
  // 灯箱 / 查看器 / 外链弹窗 / 图片右键菜单
  imgMenu: $('imgMenu'),
  imRemove: $('imRemove'),
  imEdit: $('imEdit'),
  mrEdit: $('mrEdit'),
  amEdit: $('amEdit'),
  amEditSep: $('amEditSep'),
  imView: $('imView'),
  imExternal: $('imExternal'),
  imLocate: $('imLocate'),
  imCopyPath: $('imCopyPath'),
  imCopyRes: $('imCopyRes'),
  imCopy: $('imCopy'),
  mediaRowMenu: $('mediaRowMenu'),
  mrOpen: $('mrOpen'),
  mrExternal: $('mrExternal'),
  mrLocate: $('mrLocate'),
  mrCopyPath: $('mrCopyPath'),
  mrCopyRes: $('mrCopyRes'),
  mrRemove: $('mrRemove'),
  // 文件夹资源右键菜单 + 添加按钮
  folderMenu: $('folderMenu'),
  fldOpen: $('fldOpen'),
  fldCopy: $('fldCopy'),
  fldCopyRes: $('fldCopyRes'),
  fldPin: $('fldPin'),
  fldEdit: $('fldEdit'),
  fldRemove: $('fldRemove'),
  btnAddFolder: $('btnAddFolder'),
  // 网页链接资源：添加按钮 + 右键菜单
  linkMenu: $('linkMenu'),
  lkOpen: $('lkOpen'),
  lkCopy: $('lkCopy'),
  lkCopyRes: $('lkCopyRes'),
  lkEdit: $('lkEdit'),
  lkRemove: $('lkRemove'),
  btnAddWebLink: $('btnAddWebLink'),
  // 顶栏快捷访问
  quickBar: $('quickBar'),
  quickPrev: $('quickPrev'),
  quickNext: $('quickNext'),
  quickList: $('quickList'),
  quickMenu: $('quickMenu'),
  qmOpen: $('qmOpen'),
  qmRename: $('qmRename'),
  qmCopy: $('qmCopy'),
  qmRemove: $('qmRemove'),
  assetMenu: $('assetMenu'),
  amOpen: $('amOpen'),
  amExternal: $('amExternal'),
  amLocate: $('amLocate'),
  amCopyPath: $('amCopyPath'),
  amCopyRes: $('amCopyRes'),
  amAddBookmark: $('amAddBookmark'),
  amAddRangeBookmark: $('amAddRangeBookmark'),
  amBookmarkSep: $('amBookmarkSep'),
  mapItemMenu: $('mapItemMenu'),
  miOpen: $('miOpen'),
  btnDock: $('btnDock'),
  dockRoot: $('dockRoot'),
  dockLayout: $('dockLayout'),
  dockFloatLayer: $('dockFloatLayer'),
  dockDropMark: $('dockDropMark'),
  mapPanel: $('mapPanel'),
  bookmarkBar: $('bookmarkBar'),
  promptModal: $('promptModal'),
  promptTitle: $('promptTitle'),
  promptInput: $('promptInput'),
  promptTip: $('promptTip'),
  promptOk: $('promptOk'),
  promptCancel: $('promptCancel'),
  promptClose: $('promptClose'),
  urlModal: $('urlModal'),
  urlInput: $('urlInput'),
  urlConfirm: $('urlConfirm'),
  urlCancel: $('urlCancel'),
  urlModalClose: $('urlModalClose'),
};

const state = {
  maps: [],
  folders: [],
  libFilterText: '',
  libFolder: '',
  libPageLimit: 80,
  currentMapId: null,
  title: '',
  links: {},
  resolvedLinks: {},
  incomingLinks: {},
  selectedNodeId: null,
  jumpFrom: null, // 最近一次跨文件跳转的来源文件 ID（星空图谱据此给来源文件加橙色描边 +「来自」标记）
  history: [],
  histIndex: -1,
  saveTimer: null,
  saveRetryTimer: null, // 保存失败后的自动重试定时器
  saveRetryCount: 0, // 连续重试次数（指数退避 2s → 4s → 8s → 15s 封顶）
  saveRetryMapId: null, // 重试针对的知识图谱（切图后不再重试旧图）
  saveLeaveArmed: false, // 切图被「保存失败」拦下后：用户再次切换即明确放弃这次未保存的修改
  saveFailures: 0, // 保存失败累计次数（flushSave 据此判断在飞保存是否刚失败）
  lastSaveError: null, // 最近一次保存失败的错误（供 flushSave 返回给调用方判断临时 / 永久故障）
  dirty: false,
  silent: false,
  applying: false,
  editingNodeId: null,
  richMenuCtx: null,
  richMenuTargets: [],
  richMenuLinkTarget: null, // 右键选中的文字若带库内行内链接：{ mapId, nodeId, label }（供「在指定窗口显示」）
  selectionAt: 0, // 最近一次选中节点的时间（跨窗口排序谁是最新选中的节点）
  textSel: null, // 保留的文字选区 { mapId, nodeId, start, end, text, at }：切到别的窗口也不丢，回来可恢复、可继续建行内链接
  inlineDraft: null,
  imgMenuCtx: null,
  mediaRowMenuCtx: null,
  folderMenuCtx: null,
  linkMenuCtx: null,
  quickMenuCtx: null,
  quickAccess: [], // 顶栏「快捷访问」：全局文件夹书签 [{id, name, path}]（vault 级持久化，见 /api/quick-access）
  favorites: [], // 全局收藏（跨文件常看节点）：[{ id, mapId, nodeId, name, mapTitle, at }]（vault 级，见 /api/favorites）
  quickRenamingId: null,
  assetMenuCtx: null,
  mapItemMenuCtx: null,
  lightboxSrc: '',
  mediaModalItem: null,
  floatItem: null, // 正在悬浮播放的媒体项
  floatVideo: null, // 悬浮播放器里的 <video>（网页 iframe 时为 null，画中画不起作用）
  sideCollapsed: false,
  rootCenterPending: false,
  inspCollapsed: false,
  lastFocus: null, // { nodeId, scale } 用于 F 键在「聚焦选中」与「回到全局」间切换
  pendingExternalMapId: null, // 另一个窗口保存了当前图，等本地空下来再同步
  autoFitView: true, // 画布是否处于「自动适应」状态（停靠面板 / 视口尺寸变化时自动重新适应）
  readingMode: false, // 阅读模式：隐藏右侧节点面板与编辑控件 / 拖动热点（见 setReadingMode）
  readingPrevInspCollapsed: null, // 进入阅读模式前右侧面板是否收起（退出时恢复）
  restoringView: false, // 正在恢复上次阅读位置（期间不写回位置记录）
  enhancePending: false, // 画布隐藏期间有待套用的节点增强（图片/富文本/角标等），显示时补上
  bookmarks: [], // 当前文件的底部书签页（随知识图谱文件保存）
  bookmarkPage: 0, // 书签栏当前页（每页 BOOKMARK_PAGE_SIZE 个）
  bookmarkQuery: '', // 书签搜索关键词（只在当前窗口临时用，不保存）
  bookmarkEditingId: null,
  editMode: (() => { try { return localStorage.getItem('mindlink.editMode') === '1'; } catch { return false; } })(), // 图片/视频编辑模式：左键不放大，拖手柄缩放
  defaultFolder: (() => { try { return localStorage.getItem('weave.defaultFolder') || ''; } catch { return ''; } })(), // 默认知识库文件夹：新建的知识图谱默认放进这个文件夹
};

let mind = null;
let richObserver = null;
let nodeSizeObserver = null;

// ---------------- 基础工具 ----------------
async function api(path, options = {}) {
  const headers = { 'X-MindLink-Client': CLIENT_ID, ...(options.headers || {}) };
  const res = await fetch(path, { ...options, headers });
  if (!res.ok) {
    let message = `请求失败 (${res.status})`;
    try {
      const data = await res.json();
      if (data?.error) message = data.error;
    } catch { /* ignore */ }
    const error = new Error(message);
    error.status = res.status; // 让调用方区分「网络/磁盘临时故障（自动重试）」与「4xx 重试也没用」
    throw error;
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
  els.toast.textContent = stripIconGlyphs(message);
  els.toast.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.add('hidden'), ms);
}

function setSaveStatus(text) {
  els.saveStatus.textContent = text;
}

function nextFrame() {
  // 后台窗口 / 被遮挡的窗口里 requestAnimationFrame 会被暂停或极大节流：
  // 用 setTimeout 兜底，保证多窗口同步、打开知识图谱等流程不会卡在等下一帧上
  return new Promise((resolve) => {
    let done = false;
    const fin = () => { if (done) return; done = true; resolve(); };
    try { requestAnimationFrame(fin); } catch { fin(); }
    setTimeout(fin, 64);
  });
}

function make(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) setIconText(node, text);
  return node;
}

// ---------------- 界面 soft-clay 图标（/static/icons/ui-*.png，见 style.css .wi；映射表与解析在 /static/icon-text.js） ----------------
function wi(name, extra = '') {
  return makeWiEl(document, name, extra);
}
/** 给按钮 / 菜单项设置「图标 + 文字」（不把 emoji 塞进文案） */
function setWiText(el, name, text) {
  if (!el) return;
  el.textContent = '';
  if (name) el.appendChild(wi(name));
  el.appendChild(document.createTextNode(text || ''));
}
/** 文本开头若是已知 emoji 图标，就换成 soft-clay 图标 + 剩余文字（保留旧函数名给菜单 / 工具条复用） */
function splitLeadingEmoji(text) {
  const { name, rest } = splitLeadingIcon(text);
  return { icon: name, rest };
}
/** 把「图标 + 文字」写入任意元素（文案开头有已映射图标符号就换成 clay 图标；否则纯文字 / fallback 图标） */
function setIconText(el, text, fallbackIcon = '') {
  if (!el) return el;
  const { name, rest } = splitLeadingIcon(text);
  const icon = name || fallbackIcon;
  el.textContent = '';
  if (icon) el.appendChild(wi(icon));
  if (rest) el.appendChild(document.createTextNode(rest));
  return el;
}
/** 右键菜单右侧提示位：单个图标符号（↗ ⤢ ⇥ ⤓）→ clay 图标；其他文字（Tab / …）原样 */
function fillKeyHint(el, text) {
  if (!el) return;
  const raw = String(text ?? '');
  const { name, rest } = splitLeadingIcon(raw);
  el.textContent = '';
  if (name && !rest) { const ico = wi(name, 'no-mr'); ico.classList.add('key-wi'); el.appendChild(ico); return; }
  el.textContent = raw;
}
/** 菜单行左侧图标：emoji → soft-clay 图标（未知 emoji 仍原样显示） */
function menuIconEl(emoji, cls = '') {
  const w = EMOJI_TO_WI[emoji] || splitLeadingIcon(emoji).name;
  const el = make('span', 'menu-wi' + (cls ? ' ' + cls : ''));
  if (w) el.appendChild(wi(w, 'no-mr'));
  else el.textContent = emoji || '';
  return el;
}

/** 把「图标 + 文字」填进按钮 / 菜单项（兼容带旧 emoji 前缀的文案；没前缀时用 fallback 图标名） */
function setIconLabel(el, text, fallbackIcon) {
  if (!el) return;
  const { icon, rest } = splitLeadingEmoji(text);
  const name = icon || fallbackIcon;
  el.textContent = '';
  if (name) el.appendChild(wi(name, 'no-mr'));
  const body = rest || (icon ? '' : String(text ?? ''));
  if (body) el.appendChild(document.createTextNode(body));
}

// ---------------- 统一打开约定（主窗口 / 参考窗共用） ----------------
// 单击 = 内置查看 / 播放 / 跳转；Shift+单击 = 用系统默认程序打开（本地附件）或用浏览器打开网页；右键 = 更多菜单
async function openExternally(url, title = '') {
  if (!url) return;
  try {
    const r = await openWithSystemApp(url, { title });
    if (r.kind === 'asset') toast(`已用系统默认程序打开${title ? '「' + title + '」' : '附件'}`, 2600);
  } catch (err) {
    toast('用系统默认程序打开失败：' + (err?.message || err));
  }
}

// ---------------- 网页链接资源（学习资料所在的网页地址）：单击直接用系统浏览器打开 ----------------
/** 网页链接资源取网址（保存时放在 url 字段） */
function linkUrlOf(item) {
  return String(item?.url || '').trim();
}
function linkHostOf(url) {
  try { return new URL(String(url || '')).hostname || ''; } catch { return ''; }
}
/** 网页链接显示名：保存的名称 → 网页域名（https://example.com/a → example.com） */
function linkDisplayTitle(item) {
  const name = String(item?.name || item?.title || '').trim();
  if (name) return name;
  const url = linkUrlOf(item);
  const host = linkHostOf(url);
  if (host) return host;
  return url || '网页链接';
}
/** 规整用户输入的网页地址：没写协议自动补 https://，只接受 http(s)；返回 { url } 或 { error } */
function normalizeWebUrlInput(raw) {
  let s = String(raw || '').trim();
  if (!s) return { error: '请填写网页地址' };
  if (!/^[a-z][a-z0-9+.-]*:/i.test(s)) s = 'https://' + s;
  let u;
  try { u = new URL(s); } catch { return { error: '网页地址格式不正确，例如 https://example.com/learn' }; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { error: '只支持 http:// 或 https:// 开头的网页链接' };
  if (!u.hostname || (!u.hostname.includes('.') && u.hostname !== 'localhost')) return { error: '网页地址缺少有效的域名' };
  return { url: u.href };
}
/** 用系统浏览器打开网页链接资源（只保存网址，不抓取网页内容） */
function openLinkResource(item) {
  const url = linkUrlOf(item);
  if (!url) { toast('这个网页链接还没有填写网址（右键可编辑网址）', 3200); return; }
  openExternally(url, linkDisplayTitle(item));
  toast('已用系统浏览器打开：' + linkDisplayTitle(item), 2200);
}

// ---------------- 文件夹资源（硬盘上的文件夹位置）：单击直接用系统资源管理器打开 ----------------
/** 文件夹资源取路径（保存时放在 url 字段；兼容旧数据里的 path 字段） */
function folderPathOf(item) {
  return String(item?.url || item?.path || '').trim();
}

/** 路径最后一级目录名（用于默认显示名 / 输入框提示；E:\Unity\游戏 → 游戏） */
function folderBaseName(p) {
  const s = String(p || '').trim().replace(/[\\/]+$/, '');
  if (!s) return '';
  return s.split(/[\\/]+/).filter(Boolean).pop() || s;
}

/** 在系统资源管理器中打开文件夹资源（只打开位置，不复制文件）；桌面版优先走主进程 IPC 直开（更快） */
async function openFolderResource(item) {
  const p = folderPathOf(item);
  if (!p) { toast('这个文件夹资源还没有填写路径（右键可编辑位置）', 3200); return; }
  const desktop = window.neuronDesktop;
  if (desktop?.isDesktop && typeof desktop.openFolderPath === 'function') {
    try {
      const r = await desktop.openFolderPath(p);
      if (r?.ok) { toast('已在资源管理器中打开：' + (r.path || p), 2200); return; }
      const code = r?.code || '';
      if (code === 'ENOENT') { toast('文件夹不存在（可能已被移动 / 删除，或磁盘未连接）：' + (r?.path || p), 5200); return; }
      if (code === 'ENOTDIR') { toast('这个路径是一个文件，不是文件夹：' + (r?.path || p), 4200); return; }
      if (code === 'EINVAL') { toast('文件夹路径无效：' + (r?.error || p), 4200); return; }
      // EOPEN：系统没有弹出资源管理器时复制路径兜底
      const fallback = r?.path || p;
      const ok = await copyText(fallback);
      toast(ok ? '系统没有弹出资源管理器，已复制文件夹路径：' + fallback : '打开文件夹失败：' + (r?.error || '未知错误'), 6000);
      return;
    } catch { /* IPC 异常时回退到本地 HTTP 接口 */ }
  }
  try {
    const res = await fetch('/api/folder/open', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: p }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (res.status === 404) toast('文件夹不存在（可能已被移动 / 删除，或磁盘未连接）：' + (data.path || p), 5200);
      else toast('打开文件夹失败：' + (data.error || ('HTTP ' + res.status)), 4200);
      return;
    }
    if (data.opened) { toast('已在资源管理器中打开：' + (data.path || p), 2400); return; }
    const ok = await copyText(data.path || p);
    toast(ok ? '系统没有弹出资源管理器，已复制文件夹路径：' + (data.path || p) : '文件夹位置：' + (data.path || p), 6000);
  } catch (err) {
    toast('打开文件夹失败：' + (err?.message || err), 4200);
  }
}

// ============================================================
// 顶栏「快捷访问」：全局文件夹书签（vault 级持久化；只存路径，不复制文件）
// 单击打开；右键菜单打开 / 重命名 / 复制路径 / 移除；拖动排序；拖出快捷栏即移除；
// 把节点文件夹卡片 / 右侧文件夹行（或桌面版从资源管理器拖入文件夹）拖到顶栏即可添加；
// 条目多到一行放不下时出现左右滚动按钮。
// ============================================================
const QUICK_FOLDER_MIME = 'application/x-weave-folder';
const QUICK_ITEM_MIME = 'application/x-weave-quick';
let quickDragId = null;
let quickDragDropInside = false;
let quickArrowTimer = null;

function quickAccessItem(id) {
  return (state.quickAccess || []).find((it) => it.id === id) || null;
}

async function loadQuickAccess() {
  try {
    const r = await api('/api/quick-access');
    state.quickAccess = Array.isArray(r?.items) ? r.items : [];
  } catch { /* 读取失败：保持空列表，不阻塞启动 */ }
  renderQuickAccess();
}

async function refreshQuickAccess() {
  try {
    const r = await api('/api/quick-access');
    if (Array.isArray(r?.items)) { state.quickAccess = r.items; renderQuickAccess(); }
  } catch { /* ignore */ }
}

async function quickAccessOp(op) {
  try {
    const r = await api('/api/quick-access', jsonOptions('POST', op));
    if (Array.isArray(r?.items)) { state.quickAccess = r.items; renderQuickAccess(); }
    return r;
  } catch (err) {
    toast(err?.message || '快捷访问操作失败', 3600);
    return null;
  }
}

async function addToQuickAccess({ path: folderPath, name } = {}) {
  const pathText = String(folderPath || '').trim();
  if (!pathText) return null;
  const r = await quickAccessOp({ action: 'add', path: pathText, name: String(name || '').trim() });
  if (!r) return null;
  const label = r.item?.name || String(name || '').trim() || folderBaseName(pathText) || pathText;
  if (r.existed) toast('快捷访问里已经有这个文件夹：' + label, 2800);
  else toast('已添加到顶部快捷访问：' + label, 2600);
  return r;
}

async function removeQuickItem(id, { dragOut = false } = {}) {
  const item = quickAccessItem(id);
  if (!item) return;
  const r = await quickAccessOp({ action: 'remove', id });
  if (r) toast((dragOut ? '已拖出快捷栏并从快捷访问移除：' : '已从快捷访问移除：') + item.name + '（硬盘文件夹不动）', 3000);
  else refreshQuickAccess();
}

async function moveQuickBy(id, delta) {
  const arr = state.quickAccess || [];
  const from = arr.findIndex((x) => x.id === id);
  const to = from + delta;
  if (from < 0 || to < 0 || to >= arr.length) return;
  const ids = arr.map((x) => x.id);
  const [mid] = ids.splice(from, 1);
  ids.splice(to, 0, mid);
  await quickAccessOp({ action: 'reorder', ids });
}

function quickUpdateArrowsLater() {
  clearTimeout(quickArrowTimer);
  quickArrowTimer = setTimeout(updateQuickArrows, 0);
  setTimeout(updateQuickArrows, 120);
}

function updateQuickArrows() {
  const bar = els.quickBar;
  const list = els.quickList;
  if (!bar || !list) return;
  const maxScroll = Math.max(0, list.scrollWidth - list.clientWidth);
  const hasOverflow = maxScroll > 2;
  bar.classList.toggle('has-overflow', hasOverflow);
  bar.classList.toggle('can-left', list.scrollLeft > 1);
  bar.classList.toggle('can-right', hasOverflow && list.scrollLeft < maxScroll - 1);
  if (els.quickPrev) {
    els.quickPrev.classList.toggle('hidden', !hasOverflow);
    els.quickPrev.disabled = list.scrollLeft <= 1;
  }
  if (els.quickNext) {
    els.quickNext.classList.toggle('hidden', !hasOverflow);
    els.quickNext.disabled = list.scrollLeft >= maxScroll - 1;
  }
}

function openQuickMenu(item, x, y) {
  if (!els.quickMenu || !item) return;
  closeImgMenu();
  closeMediaRowMenu();
  closeAssetMenu();
  closeFolderMenu();
  closeLinkMenu();
  closeQuickMenu();
  state.quickMenuCtx = item;
  els.quickMenu.classList.remove('hidden');
  const rect = els.quickMenu.getBoundingClientRect();
  els.quickMenu.style.left = Math.max(8, Math.min(x, window.innerWidth - rect.width - 8)) + 'px';
  els.quickMenu.style.top = Math.max(8, Math.min(y, window.innerHeight - rect.height - 8)) + 'px';
}

function closeQuickMenu() {
  els.quickMenu?.classList.add('hidden');
  state.quickMenuCtx = null;
}

/** 快捷条目行内改名：双击？不——右键菜单 / F2 进入，Enter 或失焦保存，Esc 取消 */
function startQuickRename(id) {
  const item = quickAccessItem(id);
  if (!item) return;
  const chip = [...(els.quickList?.querySelectorAll('.qa-chip') || [])].find((c) => c.dataset.id === id);
  if (!chip || chip.dataset.editing === '1') return;
  const nameSpan = chip.querySelector('.qa-name');
  if (!nameSpan) return;
  chip.dataset.editing = '1';
  chip.draggable = false;
  const input = document.createElement('input');
  input.className = 'qa-rename';
  input.type = 'text';
  input.maxLength = 60;
  input.value = item.name || '';
  input.setAttribute('aria-label', '重命名快捷访问：' + (item.name || ''));
  nameSpan.style.display = 'none';
  chip.appendChild(input);
  input.focus();
  input.select();
  let finished = false;
  const restore = () => {
    chip.dataset.editing = '';
    chip.draggable = true;
    try { input.remove(); } catch { /* ignore */ }
    nameSpan.style.display = '';
  };
  const finish = async (commit) => {
    if (finished) return;
    finished = true;
    const next = input.value.replace(/\s+/g, ' ').trim();
    if (!commit || next === item.name) { restore(); return; }
    if (!next) { restore(); toast('名称不能为空', 2600); return; }
    const r = await quickAccessOp({ action: 'rename', id, name: next });
    if (!r) restore(); // 成功时 renderQuickAccess 已重建 DOM
  };
  input.addEventListener('click', (e) => e.stopPropagation());
  input.addEventListener('mousedown', (e) => e.stopPropagation());
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); finish(true); }
    else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
  });
  input.addEventListener('blur', () => { finish(true); });
}

/** 节点文件夹卡片 / 右侧文件夹行开始拖动：写入自定义 MIME，拖到顶栏快捷访问即可添加 */
function startFolderResourceDrag(e, item) {
  const p = folderPathOf(item);
  if (!p) return;
  const payload = JSON.stringify({ path: p, name: String(item?.name || '').trim() || folderBaseName(p) || '文件夹' });
  try {
    e.stopPropagation();
    e.dataTransfer.effectAllowed = 'copy';
    e.dataTransfer.setData(QUICK_FOLDER_MIME, payload);
  } catch { /* ignore */ }
}

function quickDragTypes(e) {
  try { return [...(e.dataTransfer?.types || [])]; } catch { return []; }
}

function isQuickAcceptDrag(e) {
  const types = quickDragTypes(e);
  return types.includes(QUICK_ITEM_MIME) || types.includes(QUICK_FOLDER_MIME) || types.includes('Files');
}

function quickInsertIndexAt(clientX) {
  const chips = [...(els.quickList?.querySelectorAll('.qa-chip') || [])];
  for (let i = 0; i < chips.length; i++) {
    const r = chips[i].getBoundingClientRect();
    if (clientX < r.left + r.width / 2) return i;
  }
  return chips.length;
}

function markQuickDropIndex(idx) {
  const list = els.quickList;
  if (!list) return;
  const chips = [...list.querySelectorAll('.qa-chip')];
  chips.forEach((c, i) => c.classList.toggle('drop-before', i === idx));
  list.classList.toggle('drop-end', chips.length > 0 && idx >= chips.length);
}

function clearQuickDropIndicator() {
  const list = els.quickList;
  if (!list) return;
  list.querySelectorAll('.qa-chip.drop-before').forEach((c) => c.classList.remove('drop-before'));
  list.classList.remove('drop-end');
}

function clearQuickDragState() {
  els.quickList?.querySelector('.qa-dragging')?.classList.remove('qa-dragging');
  els.quickBar?.classList.remove('is-drop-target');
  clearQuickDropIndicator();
  quickDragId = null;
  quickDragDropInside = false;
}

function onQuickChipDragStart(e) {
  const chip = e.currentTarget;
  const id = chip?.dataset?.id || '';
  if (!chip || chip.dataset.editing === '1' || !quickAccessItem(id)) { e.preventDefault(); return; }
  quickDragId = id;
  quickDragDropInside = false;
  try {
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData(QUICK_ITEM_MIME, id);
  } catch { /* ignore */ }
  chip.classList.add('qa-dragging');
}

function onQuickChipDragEnd(e) {
  const id = quickDragId;
  const inside = quickDragDropInside;
  clearQuickDragState();
  if (!id || inside) return;
  // 没有落在快捷栏内：指针在栏外松手 = 拖出移除（例如往下拖出顶栏）
  const rect = els.quickBar?.getBoundingClientRect();
  const x = Number(e.clientX);
  const y = Number(e.clientY);
  const outside = !rect || x < rect.left || x > rect.right || y < rect.top || y > rect.bottom;
  if (outside) removeQuickItem(id, { dragOut: true });
}

function buildQuickChip(item) {
  const chip = document.createElement('div');
  chip.className = 'qa-chip';
  chip.dataset.id = item.id;
  chip.setAttribute('role', 'listitem');
  chip.tabIndex = 0;
  chip.draggable = true;
  chip.title = `${item.name}\n${item.path}\n单击：在资源管理器中打开 · 右键：改名 / 复制路径 / 移除 · 拖动：调整顺序；拖出快捷栏即移除`;
  const ico = wi('folder', 'no-mr');
  ico.classList.add('qa-ico');
  chip.appendChild(ico);
  const name = document.createElement('span');
  name.className = 'qa-name';
  name.textContent = item.name || folderBaseName(item.path) || '文件夹';
  chip.appendChild(name);
  chip.addEventListener('click', (e) => {
    if (chip.dataset.editing === '1' || e.target.closest?.('.qa-rename')) return;
    openFolderResource(item);
  });
  chip.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    e.stopPropagation();
    openQuickMenu(item, e.clientX, e.clientY);
  });
  chip.addEventListener('keydown', (e) => {
    if (chip.dataset.editing === '1' || e.target.closest?.('.qa-rename')) return;
    if (e.key === 'Enter') { e.preventDefault(); openFolderResource(item); }
    else if (e.key === 'F2') { e.preventDefault(); startQuickRename(item.id); }
    else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); removeQuickItem(item.id); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); moveQuickBy(item.id, -1); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); moveQuickBy(item.id, 1); }
  });
  chip.addEventListener('dragstart', onQuickChipDragStart);
  chip.addEventListener('dragend', onQuickChipDragEnd);
  return chip;
}

function renderQuickAccess() {
  const list = els.quickList;
  if (!list) return;
  list.textContent = '';
  const items = Array.isArray(state.quickAccess) ? state.quickAccess : [];
  list.classList.toggle('is-empty', items.length === 0);
  if (!items.length) {
    const hint = document.createElement('div');
    hint.className = 'qa-empty';
    hint.title = '把节点里的文件夹卡片 / 右侧文件夹行拖到这里；桌面版也可以把资源管理器里的文件夹直接拖进来';
    hint.appendChild(wi('folder-plus', 'no-mr'));
    const txt = document.createElement('span');
    txt.textContent = '把文件夹卡片拖到这里，做快捷访问';
    hint.appendChild(txt);
    list.appendChild(hint);
  } else {
    items.forEach((item) => list.appendChild(buildQuickChip(item)));
  }
  quickUpdateArrowsLater();
}

function setupQuickAccessUI() {
  const bar = els.quickBar;
  const list = els.quickList;
  if (!bar || !list) return;
  const scrollQuick = (dir) => {
    const step = Math.max(120, Math.round(list.clientWidth * 0.65));
    list.scrollBy({ left: dir * step, behavior: 'smooth' });
  };
  els.quickPrev?.addEventListener('click', () => scrollQuick(-1));
  els.quickNext?.addEventListener('click', () => scrollQuick(1));
  list.addEventListener('scroll', () => updateQuickArrows());
  // 鼠标纵向滚轮在快捷栏上 = 横向滚动
  list.addEventListener('wheel', (e) => {
    if (!bar.classList.contains('has-overflow')) return;
    if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
    const before = list.scrollLeft;
    list.scrollLeft += e.deltaY;
    if (list.scrollLeft !== before) { e.preventDefault(); updateQuickArrows(); }
  }, { passive: false });
  if (typeof ResizeObserver !== 'undefined') {
    try {
      const ro = new ResizeObserver(() => updateQuickArrows());
      ro.observe(bar);
      ro.observe(list);
    } catch { /* ignore */ }
  }
  window.addEventListener('resize', () => updateQuickArrows());

  // ---------- 拖入 / 排序 / 拖出 ----------
  bar.addEventListener('dragenter', (e) => {
    if (!isQuickAcceptDrag(e)) return;
    e.preventDefault();
    bar.classList.add('is-drop-target');
  });
  bar.addEventListener('dragover', (e) => {
    if (!isQuickAcceptDrag(e)) return;
    e.preventDefault();
    const types = quickDragTypes(e);
    try { e.dataTransfer.dropEffect = types.includes(QUICK_ITEM_MIME) ? 'move' : 'copy'; } catch { /* ignore */ }
    bar.classList.add('is-drop-target');
    if (types.includes(QUICK_ITEM_MIME)) {
      if (quickDragId) markQuickDropIndex(quickInsertIndexAt(e.clientX));
      else clearQuickDropIndicator();
    } else {
      markQuickDropIndex((state.quickAccess || []).length);
    }
  });
  bar.addEventListener('dragleave', (e) => {
    if (e.relatedTarget && bar.contains(e.relatedTarget)) return;
    bar.classList.remove('is-drop-target');
    clearQuickDropIndicator();
  });
  bar.addEventListener('drop', async (e) => {
    if (!isQuickAcceptDrag(e)) return;
    e.preventDefault();
    e.stopPropagation();
    const dt = e.dataTransfer;
    const types = quickDragTypes(e);
    bar.classList.remove('is-drop-target');
    clearQuickDropIndicator();
    if (types.includes(QUICK_ITEM_MIME)) {
      quickDragDropInside = true; // 在栏内松手 = 排序，不触发拖出移除
      const id = dt?.getData(QUICK_ITEM_MIME) || quickDragId;
      const arr = state.quickAccess || [];
      const from = arr.findIndex((x) => x.id === id);
      if (from < 0) return;
      let to = quickInsertIndexAt(e.clientX);
      if (to > from) to -= 1;
      to = Math.max(0, Math.min(arr.length - 1, to));
      if (to !== from) {
        const ids = arr.map((x) => x.id);
        const [mid] = ids.splice(from, 1);
        ids.splice(to, 0, mid);
        await quickAccessOp({ action: 'reorder', ids });
      }
      return;
    }
    if (types.includes(QUICK_FOLDER_MIME)) {
      let payload = null;
      try { payload = JSON.parse(dt?.getData(QUICK_FOLDER_MIME) || 'null'); } catch { payload = null; }
      if (payload?.path) await addToQuickAccess({ path: payload.path, name: payload.name });
      return;
    }
    if (types.includes('Files')) {
      // 桌面版：从资源管理器直接把文件夹拖进快捷访问（用 getPathForFile 取真实绝对路径）
      const files = [...(dt?.files || [])];
      const desktop = window.neuronDesktop;
      let added = 0;
      for (const file of files.slice(0, 6)) {
        let p = '';
        try {
          if (desktop?.isDesktop && typeof desktop.getPathForFile === 'function') p = String(desktop.getPathForFile(file) || '').trim();
        } catch { p = ''; }
        if (!p) continue;
        try {
          const res = await fetch('/api/folder/info?path=' + encodeURIComponent(p));
          const info = await res.json().catch(() => ({}));
          if (!res.ok || !info.exists || !info.isDirectory) continue;
          const r = await addToQuickAccess({ path: info.path, name: String(file.name || '').trim() || info.name || folderBaseName(info.path) });
          if (r) added++;
        } catch { /* ignore */ }
      }
      if (!added && files.length) toast('只能把文件夹拖进快捷访问（普通文件不会添加）', 3200);
    }
  });

  // ---------- 快捷条目右键菜单 ----------
  els.quickMenu?.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); });
  els.qmOpen?.addEventListener('click', () => {
    const item = state.quickMenuCtx;
    closeQuickMenu();
    if (item) openFolderResource(item);
  });
  els.qmRename?.addEventListener('click', () => {
    const item = state.quickMenuCtx;
    closeQuickMenu();
    if (item) startQuickRename(item.id);
  });
  els.qmCopy?.addEventListener('click', async () => {
    const item = state.quickMenuCtx;
    closeQuickMenu();
    if (!item) return;
    const ok = await copyText(item.path);
    toast(ok ? '已复制文件夹路径：' + item.path : '文件夹路径：' + item.path, ok ? 4000 : 6000);
  });
  els.qmRemove?.addEventListener('click', () => {
    const item = state.quickMenuCtx;
    closeQuickMenu();
    if (item) removeQuickItem(item.id);
  });
}

// ---------------- 资料统一交互入口（规则全部来自 /static/materials.js 注册表） ----------------
// 单击 = 内嵌方式（视频节点内嵌播放；图片 / 文档 / 视频链接 → 资料窗口）；Shift+单击 = 资料窗口；
// 「用系统默认程序打开 / 用浏览器打开」只在右键菜单里；「拖到资料窗口」已取消（drop = none）
function openMaterialLocally(item) {
  const norm = normalizeMaterialItem(item);
  if (!norm) return false;
  // 文件夹资源：单击 / Shift+单击 = 用系统资源管理器打开这个位置（只打开文件夹，不复制文件）
  if (materialDocKind(norm) === 'folder') { openFolderResource(norm); return true; }
  // 网页链接资源：单击 / Shift+单击 = 用系统浏览器打开这个学习资料网页
  if (materialDocKind(norm) === 'link') { openLinkResource(norm); return true; }
  if (!norm.url) return false;
  // 统一交给 openExternally：同源 /assets/（含 img.src 的绝对地址）→ POST /api/open 用系统默认程序；
  // 外部 http(s) 链接（视频网站等）→ 浏览器新标签页
  openExternally(norm.url, materialTitle(norm) || materialLabel(norm));
  return true;
}

function openMaterialInDoc(item) {
  const norm = normalizeMaterialItem(item);
  if (norm && materialDocKind(norm) === 'folder') { openFolderResource(norm); return null; }
  if (norm && materialDocKind(norm) === 'link') { openLinkResource(norm); return null; }
  const spec = materialDocSpec(item);
  if (spec) return openDocPanel(spec);
  return null;
}

/** Shift+E：在独立资料窗口打开当前选中节点的第一个视频（桌面版独立顶层窗口，可拖到另一块屏幕；拖回主窗口会拼回来） */
function openSelectedNodeVideoDetached() {
  if (IS_DOCWIN) return null;
  const nodeId = state.selectedNodeId;
  const node = nodeId && mind?.nodeData ? findNodeInData(mind.nodeData, nodeId) : null;
  const media = Array.isArray(node?.media) ? node.media : [];
  const video = media.find((m) => m && materialDocKind(m) === 'video');
  if (!video) {
    toast('当前选中节点没有视频：先选中一个带视频的节点，再按 Shift+E 在独立窗口打开', 3000);
    return null;
  }
  return openMaterialInDoc(video);
}

/** 触发一次资料打开（e.shiftKey =「修饰单击」；单击视频返回 'inline' 交给节点内原生播放器） */
function activateMaterial(item, e) {
  const norm = normalizeMaterialItem(item);
  if (!norm) return null;
  const trigger = e?.shiftKey ? 'modified' : 'click';
  const action = resolveMaterialAction(norm, trigger);
  if (action === MATERIAL_ACTIONS.INLINE) return MATERIAL_ACTIONS.INLINE;
  if (action === MATERIAL_ACTIONS.NONE) return null;
  if (action === MATERIAL_ACTIONS.LOCAL) {
    openMaterialLocally(norm);
    return null;
  }
  return openMaterialInDoc(norm);
}

// ---------------- 复制文本 / 资源文件路径 / 打开文件所在位置 ----------------
async function copyText(text) {
  const value = String(text ?? '');
  if (!value) return false;
  try {
    if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(value); return true; }
  } catch { /* 回退到 textarea */ }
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

function isLocalAssetUrl(url) {
  return /^\/assets\//i.test(assetPathOf(url));
}

// 复制库附件的绝对路径（从服务端取真实路径，跨平台都对）
async function copyAssetPath(url) {
  try {
    const res = await fetch('/api/asset-path?url=' + encodeURIComponent(assetPathOf(url)));
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    const ok = await copyText(data.path);
    toast(ok ? `已复制文件路径：${data.path}` : `文件路径：${data.path}`, ok ? 3600 : 6000);
  } catch (err) {
    toast('获取文件路径失败：' + (err?.message || err));
  }
}

// 在文件管理器中打开并选中文件；系统打不开文件管理器（或测试禁用）时自动复制完整路径，方便手动找到并打开
async function revealAssetFile(url) {
  try {
    const res = await fetch('/api/reveal', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: assetPathOf(url) }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    if (data.opened) {
      toast('已在文件管理器中定位这个文件：' + (data.file || ''), 3400);
      return;
    }
    const path = data.file || data.dir || '';
    const ok = await copyText(path);
    toast(ok ? `系统没有打开文件管理器，已复制完整路径：${path}` : `文件位置：${path}`, ok ? 5600 : 7000);
  } catch (err) {
    toast('打开文件所在位置失败：' + (err?.message || err));
  }
}

// ---------------- 图库 + 分类文件夹（资源管理器式：进入文件夹 / 面包屑 / 返回上级） ----------------
const LIB_PAGE_SIZE = 80;

function folderParent(path) {
  const i = String(path || '').lastIndexOf('/');
  return i < 0 ? '' : path.slice(0, i);
}
function folderName(path) {
  const i = String(path || '').lastIndexOf('/');
  return i < 0 ? path : path.slice(i + 1);
}
function enterLibFolder(path) {
  state.libFolder = path || '';
  state.libPageLimit = LIB_PAGE_SIZE;
  renderMapList();
  try { els.mapList.scrollTop = 0; } catch { /* ignore */ }
}
function folderDescendantCounts() {
  const counts = new Map();
  for (const m of state.maps) {
    const f = String(m.folder || '');
    if (!f) continue;
    const segs = f.split('/');
    let acc = '';
    for (const seg of segs) {
      acc = acc ? `${acc}/${seg}` : seg;
      counts.set(acc, (counts.get(acc) || 0) + 1);
    }
  }
  return counts;
}
function folderExists(path) {
  if (!path) return true;
  if ((state.folders || []).includes(path)) return true;
  return state.maps.some((m) => m.folder === path || String(m.folder || '').startsWith(path + '/'));
}

async function loadMaps() {
  const res = await api('/api/maps');
  state.maps = res.maps || [];
  state.folders = Array.isArray(res.folders) ? res.folders : (await api('/api/folders').then((r) => r.folders || []).catch(() => []));
  // 文件搜索范围里选了已被删除 / 移走的文件：自动剔除，避免搜索一直为空
  if (pruneSearchMapIds()) {
    updateSearchScopeButton();
    if (els.searchScopePop && !els.searchScopePop.classList.contains('hidden')) renderSearchScopePop();
  }
  if (state.libFolder && !folderExists(state.libFolder)) state.libFolder = '';
  if (state.defaultFolder && !folderExists(state.defaultFolder)) {
    state.defaultFolder = '';
    try { localStorage.removeItem('weave.defaultFolder'); } catch { /* ignore */ }
  }
  renderMapList();
}

// 左栏库拖拽：知识图谱 / 文件夹都可拖到文件夹行、上一级或面包屑上级（能往下也能往上 / 回根目录）
const LIB_MAP_MIME = 'text/mindlink-map';
const LIB_FOLDER_MIME = 'text/mindlink-folder';
function libDragKind(e) {
  const types = e.dataTransfer?.types;
  if (!types) return '';
  if ([...types].includes(LIB_MAP_MIME)) return 'map';
  if ([...types].includes(LIB_FOLDER_MIME)) return 'folder';
  return '';
}
/** 给一个元素装上「接收左栏拖拽」：target 可以是固定路径或返回路径的函数 */
function bindLibDropTarget(el, getTarget) {
  el.addEventListener('dragover', (e) => {
    if (!libDragKind(e)) return;
    e.preventDefault();
    try { e.dataTransfer.dropEffect = 'move'; } catch { /* ignore */ }
    el.classList.add('drop-target');
  });
  el.addEventListener('dragleave', (e) => {
    if (e.relatedTarget && el.contains(e.relatedTarget)) return;
    el.classList.remove('drop-target');
  });
  el.addEventListener('drop', async (e) => {
    const kind = libDragKind(e);
    if (!kind) return;
    e.preventDefault();
    e.stopPropagation();
    el.classList.remove('drop-target');
    const target = typeof getTarget === 'function' ? getTarget() : getTarget;
    if (kind === 'map') {
      const id = e.dataTransfer.getData(LIB_MAP_MIME);
      if (id) await moveMapToFolder(id, target);
    } else {
      const from = e.dataTransfer.getData(LIB_FOLDER_MIME);
      if (from) await moveFolderToParent(from, target);
    }
  });
}

function renderLibCrumb(q) {
  if (!els.libCrumb) return;
  els.libCrumb.classList.toggle('hidden', Boolean(q));
  if (q) return;
  els.libCrumb.innerHTML = '';
  const segs = state.libFolder ? state.libFolder.split('/') : [];
  const addSeg = (label, path, isLast, home = false) => {
    const btn = make('button', 'lc-seg' + (isLast ? ' current' : '') + (home ? ' lc-home' : ''));
    if (home) setWiText(btn, 'home', label); else btn.textContent = label;
    btn.type = 'button';
    btn.title = home
      ? (isLast ? '当前位于库根目录' : '回到库根目录（也可把知识图谱 / 文件夹拖到这里移到根目录）')
      : (isLast ? '当前所在文件夹' : '打开「' + path + '」（也可把知识图谱 / 文件夹拖到这里）');
    if (!isLast) {
      btn.addEventListener('click', () => enterLibFolder(path));
      bindLibDropTarget(btn, () => path);
    }
    els.libCrumb.appendChild(btn);
  };
  addSeg('全部', '', segs.length === 0, true);
  let acc = '';
  segs.forEach((seg, i) => {
    acc = acc ? `${acc}/${seg}` : seg;
    els.libCrumb.appendChild(make('span', 'lc-sep', '›'));
    addSeg(seg, acc, i === segs.length - 1);
  });
}

function buildFolderRow(path, count, opts = {}) {
  const row = make('div', 'folder-item explorer' + (opts.up ? ' lib-up-row' : ''));
  row.dataset.folder = path;
  row.title = opts.up
    ? `返回上一级文件夹（${folderParent(path) || '根目录'}）\n也可把知识图谱 / 文件夹拖到这里移到上一级`
    : `${path}\n单击打开文件夹 · 可把知识图谱 / 文件夹拖到这里归类`;
  const caret = make('span', 'fi-caret');
  if (!opts.up) caret.appendChild(wi('forward', 'no-mr')); // 「上一级」行只保留一个向上箭头图标
  row.appendChild(caret);
  const ico = make('span', 'fi-ico');
  const icoWi = wi(opts.up ? 'back' : 'folder', 'no-mr');
  if (opts.up) icoWi.classList.add('wi-up');
  ico.appendChild(icoWi);
  row.appendChild(ico);
  row.appendChild(make('span', 'fi-name', opts.up ? '上一级' : folderName(path)));
  if (!opts.up) {
    const isDefault = state.defaultFolder === path;
    if (isDefault) {
      row.classList.add('is-default');
      const pin = make('span', 'fi-default');
      pin.appendChild(wi('pin', 'no-mr'));
      pin.title = '默认知识库文件夹：之后新建的知识图谱默认放到这里';
      row.appendChild(pin);
    }
    row.appendChild(make('span', 'fi-count', String(count || 0)));
    const acts = make('span', 'fi-actions');
    const defBtn = make('button', 'fi-btn fi-default-btn' + (isDefault ? ' on' : ''));
    defBtn.type = 'button';
    defBtn.appendChild(wi('pin', 'no-mr'));
    defBtn.title = isDefault ? '取消默认知识库文件夹（新建改放回根目录）' : '设为默认知识库文件夹（之后新建的知识图谱默认放这里）';
    defBtn.addEventListener('click', (e) => { e.stopPropagation(); setDefaultFolder(isDefault ? '' : path); });
    acts.appendChild(defBtn);
    const addBtn = make('button', 'fi-btn');
    addBtn.type = 'button';
    addBtn.appendChild(wi('plus', 'no-mr'));
    addBtn.title = '在此文件夹下新建子文件夹';
    addBtn.addEventListener('click', (e) => { e.stopPropagation(); promptNewFolder(path); });
    const renBtn = make('button', 'fi-btn');
    renBtn.type = 'button';
    renBtn.appendChild(wi('pencil', 'no-mr'));
    renBtn.title = '重命名 / 移动文件夹';
    renBtn.addEventListener('click', (e) => { e.stopPropagation(); promptRenameFolder(path); });
    const delBtn = make('button', 'fi-btn fi-del');
    delBtn.type = 'button';
    delBtn.appendChild(wi('close', 'no-mr'));
    delBtn.title = '删除空文件夹';
    delBtn.addEventListener('click', (e) => { e.stopPropagation(); deleteFolder(path); });
    acts.append(addBtn, renBtn, delBtn);
    row.appendChild(acts);
    // 文件夹也能拖走：拖到文件夹行 = 放进该文件夹；拖到「上一级」/ 面包屑上级 = 移到上级（含回根目录）
    row.draggable = true;
    row.addEventListener('dragstart', (e) => {
      if (e.target?.closest?.('button, .fi-actions')) { e.preventDefault(); return; }
      try {
        e.dataTransfer.setData(LIB_FOLDER_MIME, path);
        e.dataTransfer.setData('text/plain', path);
        e.dataTransfer.effectAllowed = 'move';
      } catch { /* ignore */ }
      row.classList.add('dragging');
    });
    row.addEventListener('dragend', () => row.classList.remove('dragging'));
  }
  row.addEventListener('click', () => enterLibFolder(opts.up ? folderParent(path) : path));
  bindLibDropTarget(row, () => (opts.up ? folderParent(path) : path));
  return row;
}

function renderMapList() {
  els.mapList.innerHTML = '';
  const q = String(state.libFilterText || '').trim().toLowerCase();
  renderLibCrumb(q);
  if (!state.maps.length && !(state.folders || []).length) {
    els.mapList.appendChild(make('div', 'map-empty', '还没有 Weave。点右上角「新建」，或导入一个 XMind 文件。'));
    return;
  }
  const frag = document.createDocumentFragment();

  // 搜索 / 筛选模式：跨全库按标题或文件夹路径匹配
  if (q) {
    const hits = state.maps.filter((m) => {
      const title = String(m.title || '').toLowerCase();
      const folder = String(m.folder || '').toLowerCase();
      return title.includes(q) || folder.includes(q) || folder.split('/').some((s) => s.includes(q));
    });
    hits.sort((a, b) => String(a.title).localeCompare(String(b.title), 'zh-CN', { numeric: true }));
    frag.appendChild(make('div', 'lib-filter-info', hits.length ? `筛选到 ${hits.length} 张知识图谱（清空筛选回到文件夹）` : '没有匹配的知识图谱或文件夹'));
    for (const meta of hits) frag.appendChild(buildMapItem(meta, 0));
    els.mapList.appendChild(frag);
    return;
  }

  const cur = state.libFolder || '';
  const counts = folderDescendantCounts();
  const folders = (state.folders || []).filter((f) => {
    if (!cur) return !f.includes('/');
    if (!f.startsWith(cur + '/')) return false;
    return !f.slice(cur.length + 1).includes('/');
  }).sort((a, b) => folderName(a).localeCompare(folderName(b), 'zh-CN', { numeric: true }));

  if (cur) frag.appendChild(buildFolderRow(cur, 0, { up: true }));
  for (const f of folders) frag.appendChild(buildFolderRow(f, counts.get(f) || 0));

  const direct = state.maps.filter((m) => String(m.folder || '') === cur)
    .sort((a, b) => String(a.title).localeCompare(String(b.title), 'zh-CN', { numeric: true }));
  const limit = Math.max(LIB_PAGE_SIZE, state.libPageLimit || LIB_PAGE_SIZE);
  const shown = direct.slice(0, limit);
  for (const meta of shown) frag.appendChild(buildMapItem(meta, 0));
  if (direct.length > limit) {
    const more = make('button', 'lib-more', `显示剩余 ${direct.length - limit} 张（共 ${direct.length} 张）`);
    more.type = 'button';
    more.addEventListener('click', () => {
      state.libPageLimit = limit + LIB_PAGE_SIZE;
      renderMapList();
    });
    frag.appendChild(more);
  }
  if (!folders.length && !direct.length) {
    frag.appendChild(make('div', 'map-empty', cur ? '这个文件夹是空的。\n可以点左上角「新建文件夹」按钮，或把知识图谱拖到这里。' : '还没有 Weave。点顶栏「新建」或「导入」开始。'));
  }
  els.mapList.appendChild(frag);
}

function buildMapItem(meta, depth = 0) {
  const item = make('div', 'map-item' + (meta.id === state.currentMapId ? ' active' : ''));
  item.dataset.mapId = meta.id;
  item.style.paddingLeft = `${10 + depth * 14}px`;
  item.title = '单击打开这张知识图谱 · Shift+单击在新窗口打开（参考窗） · 可拖到文件夹行 / 上一级 / 面包屑上级归类'
    + (meta.folder ? ' · 文件夹：' + meta.folder : '')
    + (meta.fileName ? '（库内文件：' + meta.fileName + '）' : '');
  item.appendChild(make('div', 'mi-title', meta.title));
  item.appendChild(make('div', 'mi-meta', `${meta.nodeCount} 个神经元`));
  if (state.libFilterText) item.appendChild(make('div', 'mi-path', meta.folder || '根目录'));
  const ren = make('button', 'mi-ren');
  ren.appendChild(wi('pencil', 'no-mr'));
  ren.title = '重命名（改完按 Enter 保存，Esc 取消）';
  ren.type = 'button';
  ren.addEventListener('click', (e) => {
    e.stopPropagation();
    startRenameMap(meta, item);
  });
  item.appendChild(ren);
  const move = make('button', 'mi-folder-btn');
  move.appendChild(wi('swap', 'no-mr'));
  move.title = '移动到分类文件夹…（也可以直接把知识图谱拖到左侧文件夹行、上一级或面包屑上级）';
  move.type = 'button';
  move.addEventListener('click', (e) => {
    e.stopPropagation();
    promptMoveMap(meta);
  });
  item.appendChild(move);
  const exp = make('button', 'mi-exp');
  exp.appendChild(wi('download', 'no-mr'));
  exp.title = '另存为 .lcyx 单文件（自己选保存位置，含图片 / 视频 / 文档附件；以后用顶栏「打开」即可载入）';
  exp.type = 'button';
  exp.addEventListener('click', (e) => {
    e.stopPropagation();
    saveMapAsFile(meta.id);
  });
  item.appendChild(exp);
  const revealBtn = make('button', 'mi-reveal');
  revealBtn.type = 'button';
  revealBtn.appendChild(wi('folder', 'no-mr'));
  revealBtn.title = '在文件管理器中打开这张图谱的文件夹（含 .mind.json 和它的 assets 资源）';
  item.appendChild(revealBtn);
  item.lastElementChild.addEventListener('click', (e) => {
    e.stopPropagation();
    openVaultFolder(meta.id);
  });
  const del = make('button', 'mi-del');
  del.appendChild(wi('close', 'no-mr'));
  del.title = '删除知识图谱';
  del.type = 'button';
  del.addEventListener('click', (e) => {
    e.stopPropagation();
    deleteMap(meta);
  });
  item.appendChild(del);
  item.draggable = true;
  item.addEventListener('dragstart', (e) => {
    e.dataTransfer.setData('text/mindlink-map', meta.id);
    e.dataTransfer.effectAllowed = 'copyMove';
    item.classList.add('dragging');
  });
  item.addEventListener('dragend', () => item.classList.remove('dragging'));
  item.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    e.stopPropagation();
    openMapItemMenu(meta, e.clientX, e.clientY);
  });
  item.addEventListener('click', (e) => {
    // 统一约定：Shift+单击 = 新窗口打开（这里是参考窗）；单击 = 在当前窗口打开
    if (e.shiftKey) openRefWindow({ mapId: meta.id });
    else openMap(meta.id, { pushHistory: true });
  });
  return item;
}

// ---------- 分类文件夹对话框 ----------
let libModalResolve = null;
let libModalRequired = false;

function closeLibModal(value = null) {
  if (els.libModal) els.libModal.classList.add('hidden');
  const resolve = libModalResolve;
  libModalResolve = null;
  libModalRequired = false;
  if (resolve) resolve(value);
}

function libAskText({ title, label, value = '', placeholder = '', hint = '', list = null, required = true, okText = '确定' }) {
  if (!els.libModal) return Promise.resolve(null);
  els.libModalTitle.textContent = title;
  els.libModalOk.textContent = okText;
  els.libModalBody.innerHTML = '';
  if (label) els.libModalBody.appendChild(make('label', '', label));
  const input = document.createElement('input');
  input.type = 'text';
  input.value = value;
  input.placeholder = placeholder;
  input.autocomplete = 'off';
  input.spellcheck = false;
  if (list) {
    const dlId = 'libList_' + Math.random().toString(36).slice(2, 8);
    const dl = document.createElement('datalist');
    dl.id = dlId;
    for (const opt of list) {
      const o = document.createElement('option');
      o.value = opt;
      dl.appendChild(o);
    }
    els.libModalBody.appendChild(dl);
    input.setAttribute('list', dlId);
  }
  els.libModalBody.appendChild(input);
  const err = make('div', 'lib-err');
  els.libModalBody.appendChild(err);
  if (hint) els.libModalBody.appendChild(make('div', 'lib-hint', hint));
  libModalRequired = required;
  els.libModal.classList.remove('hidden');
  setTimeout(() => { input.focus(); input.select(); }, 0);
  return new Promise((resolve) => {
    libModalResolve = resolve;
    const submit = () => {
      const val = input.value.trim();
      if (required && !val) { err.textContent = '不能为空'; input.focus(); return; }
      closeLibModal(val);
    };
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); submit(); }
      else if (e.key === 'Escape') { e.preventDefault(); closeLibModal(null); }
    });
    els.libModalOk.onclick = submit;
    els.libModalCancel.onclick = () => closeLibModal(null);
    els.libModalClose.onclick = () => closeLibModal(null);
  });
}

// ---------- 默认知识库文件夹：新建的知识图谱自动保存到这个文件夹 ----------
function resolveDefaultFolder() {
  const folder = String(state.defaultFolder || '');
  if (!folder) return '';
  return folderExists(folder) ? folder : '';
}

function setDefaultFolder(path, { silent = false } = {}) {
  const next = String(path || '');
  state.defaultFolder = next;
  try {
    if (next) localStorage.setItem('weave.defaultFolder', next);
    else localStorage.removeItem('weave.defaultFolder');
  } catch { /* ignore */ }
  if (!silent) toast(next ? `已设为默认知识库文件夹「${next}」：之后新建的知识图谱默认放进这里` : '已取消默认知识库文件夹（新建会放回根目录）', 3200);
  renderMapList();
}

async function promptNewFolder(parentPath = '') {
  const name = await libAskText({
    title: '新建分类文件夹',
    label: parentPath ? `在「${parentPath}」下新建` : '新建文件夹（可用 / 建多级，例如 学习/Unity）',
    placeholder: '文件夹名',
    hint: '文件夹只影响 Weave 库侧栏的归类，不会改变知识图谱内容；可以随时重命名或把知识图谱拖进拖出。',
  });
  if (name === null) return;
  const full = parentPath ? `${parentPath}/${name}` : name;
  try {
    const res = await api('/api/folders', jsonOptions('POST', { path: full }));
    await loadMaps();
    toast(`已新建文件夹「${res.folder}」`);
  } catch (err) {
    toast('新建文件夹失败：' + (err.message || err));
  }
}

async function promptRenameFolder(from) {
  const to = await libAskText({
    title: '重命名 / 移动文件夹',
    label: '文件夹完整路径（修改后，里面所有子文件夹和知识图谱都会一起移动）',
    value: from,
    hint: '例如把「学习文件/1_code」改成「编程/代码」。目标父文件夹会自动创建。',
  });
  if (to === null || to === from) return;
  try {
    await api('/api/folders', jsonOptions('PUT', { from, to }));
    if (state.libFolder === from || state.libFolder.startsWith(from + '/')) state.libFolder = to + state.libFolder.slice(from.length);
    else if (state.libFolder.startsWith(folderParent(from) + '/')) state.libFolder = state.libFolder;
    await loadMaps();
    toast(`已更新为「${to}」`);
  } catch (err) {
    toast('重命名失败：' + (err.message || err));
  }
}

async function deleteFolder(path) {
  if (!confirm(`删除空文件夹「${path}」？\n（只有里面没有知识图谱和子文件夹时才允许删除，不会删除任何知识图谱）`)) return;
  try {
    await api('/api/folders?path=' + encodeURIComponent(path), { method: 'DELETE' });
    if (state.libFolder === path || state.libFolder.startsWith(path + '/')) state.libFolder = folderParent(path);
    await loadMaps();
    toast(`已删除文件夹「${path}」`);
  } catch (err) {
    toast('删除失败：' + (err.message || err));
  }
}

async function moveMapToFolder(mapId, folder) {
  const meta = state.maps.find((m) => m.id === mapId);
  if (!meta) return;
  const target = String(folder || '').trim();
  if (String(meta.folder || '') === target) return;
  try {
    await flushSave();
    const saved = await api(`/api/maps/${mapId}/move`, jsonOptions('POST', { folder: target }));
    await loadMaps();
    toast(saved.folder ? `已移动到「${saved.folder}」` : '已移回根目录（全部）');
  } catch (err) {
    toast('移动失败：' + (err.message || err));
  }
}

/** 把文件夹整棵移到某个父文件夹下（parent='' 表示根目录）；用于拖到文件夹行 / 上一级 / 面包屑上级 */
async function moveFolderToParent(from, parent) {
  const src = String(from || '');
  if (!src) return;
  const name = folderName(src);
  const parentPath = String(parent || '').trim();
  const to = parentPath ? `${parentPath}/${name}` : name;
  if (to === src) return;
  if (parentPath === src || parentPath.startsWith(src + '/')) {
    toast('不能把文件夹移动到它自己的子文件夹里', 3400);
    return;
  }
  if ((state.folders || []).includes(to)) {
    toast(`目标位置已有同名文件夹「${name}」`, 3400);
    return;
  }
  try {
    await api('/api/folders', jsonOptions('PUT', { from: src, to }));
    if (state.libFolder === src || state.libFolder.startsWith(src + '/')) {
      state.libFolder = to + state.libFolder.slice(src.length);
    }
    await loadMaps();
    toast(`已移动文件夹「${name}」到「${parentPath || '根目录'}」`);
  } catch (err) {
    toast('移动文件夹失败：' + (err.message || err), 3600);
  }
}

async function promptMoveMap(meta) {
  const list = ['', ...(state.folders || [])];
  const folder = await libAskText({
    title: `移动「${meta.title}」到文件夹`,
    label: '目标文件夹路径（留空 = 根目录；可直接输入新路径，会自动创建）',
    value: meta.folder || '',
    placeholder: '例如 学习文件/Unity',
    list,
    required: false,
    hint: '也可以直接把知识图谱拖到左侧任意文件夹行、上一级或面包屑上的上级文件夹（能往下也能往上 / 回根目录）。',
    okText: '移动',
  });
  if (folder === null) return;
  await moveMapToFolder(meta.id, folder);
}

// 库内重命名：悬停条目点 ✎ → 原地输入，Enter / 失焦保存，Esc 取消
function startRenameMap(meta, item) {
  if (!item || item.querySelector('.mi-rename-input')) return;
  const titleEl = item.querySelector('.mi-title');
  if (!titleEl) return;
  const input = make('input', 'mi-rename-input');
  input.type = 'text';
  input.value = meta.title;
  input.maxLength = 80;
  input.title = 'Enter 保存 · Esc 取消';
  item.classList.add('renaming');
  titleEl.replaceWith(input);
  input.focus();
  input.select();
  for (const ev of ['click', 'dblclick', 'pointerdown']) input.addEventListener(ev, (e) => e.stopPropagation());
  let done = false;
  const restore = () => {
    item.classList.remove('renaming');
    if (input.isConnected) input.replaceWith(titleEl);
  };
  const finish = async (save) => {
    if (done) return;
    done = true;
    const next = input.value.trim();
    if (!save || !next || next === meta.title) {
      restore();
      return;
    }
    input.disabled = true;
    try {
      // 先落盘当前窗口未保存的修改，避免它随后保存时用旧标题把新名字盖回去
      await flushSave();
      const saved = await api(`/api/maps/${meta.id}`, jsonOptions('PUT', { title: next }));
      state.maps = state.maps.map((m) => (m.id === meta.id ? { ...m, title: saved.title } : m));
      if (state.currentMapId === meta.id) {
        state.title = saved.title;
        els.mapTitle.textContent = saved.title;
        updateDocumentTitle();
      }
      renderMapList();
      toast(`已重命名为「${saved.title}」`);
    } catch (err) {
      done = false;
      if (input.isConnected) {
        input.disabled = false;
        input.focus();
      }
      toast('重命名失败：' + err.message);
    }
  };
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') {
      e.preventDefault();
      finish(true);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      finish(false);
    }
  });
  input.addEventListener('blur', () => finish(true));
}

async function deleteMap(meta) {
  if (!confirm(`删除「${meta.title}」？\n会移到回收站（「文件 ▾ → 回收站」可恢复，最多保留最近 200 张）。`)) return;
  try {
    await flushSave();
    await api(`/api/maps/${meta.id}`, { method: 'DELETE' });
    if (state.currentMapId === meta.id) {
      destroyMind();
      state.currentMapId = null;
      state.title = '';
      state.links = {};
      state.resolvedLinks = {};
      state.incomingLinks = {};
      state.selectedNodeId = null;
      state.history = [];
      state.histIndex = -1;
      els.mapTitle.textContent = '未打开知识图谱';
      updateDocumentTitle();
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

// ---------------- 知识图谱挂载 ----------------
// 固定为 XMind 逻辑图（右向）风格：XMind 浅绿护眼主题 —— 浅绿画布 + 白色卡片 + 绿色主干 + 柔和分支线
const ML_THEME = {
  ...MindElixir.THEME,
  name: 'Weave Green',
  palette: ['#4c9e72', '#d99a45', '#5a93c9', '#c97a68', '#8879c9', '#c0779f', '#5ea98d', '#7c8f84'],
  cssVar: {
    ...MindElixir.THEME.cssVar,
    '--node-gap-x': '26px',
    '--node-gap-y': '10px',
    '--main-gap-x': '52px',
    '--main-gap-y': '32px',
    '--root-radius': '10px',
    '--main-radius': '8px',
    '--root-color': '#1f2d25',
    '--root-bgcolor': '#eef7f1',
    '--root-border-color': '#3f8f63',
    '--main-border': '1px solid #c9dccf',
    '--main-color': '#1f2d25',
    '--main-bgcolor': '#ffffff',
    '--main-bgcolor-transparent': '#ffffff',
    '--topic-padding': '4px 8px',
    '--color': '#33473b',
    '--bgcolor': 'transparent',
    '--selected': '#3f8f63',
    '--accent-color': '#4c9e72',
    '--panel-color': '#1f2d25',
    '--panel-bgcolor': '#ffffff',
    '--panel-border-color': '#dce8df',
    '--map-padding': '40px 60px',
  },
};

function destroyMind() {
  if (richObserver) { try { richObserver.disconnect(); } catch { /* ignore */ } richObserver = null; }
  closeRichMenu();
  state.editingNodeId = null;
  if (!mind) return;
  try { mind.destroy(); } catch { /* ignore */ }
  mind = null;
}

// ---------------- 画布视图（缩放 / 平移 / 适配） ----------------
// MindElixir 自带的 scale() 会把 transform-origin 从「50% 50%」切到「根节点中心」，
// 大图经过 scaleFit() 后再滚轮放大，整个画布会被甩出屏幕（看起来像不渲染/卡死）。
// 这里统一用 transform-origin: 0 0，自己接管 scale / scaleFit / toCenter，
// 其余依赖 move() / scrollIntoView() 的逻辑保持不变。
const VIEW_ORIGIN = '0 0';

function readCanvasView() {
  return parseCanvasTransform(getMapTransformEl()?.style.transform || '', mind?.scaleVal || 1);
}

function applyCanvasView(x, y, scale) {
  if (!mind) return;
  const c = getMapTransformEl();
  if (!c) return;
  const nextScale = Number(scale);
  const s = Number.isFinite(nextScale) && nextScale > 0 ? nextScale : 1;
  c.style.transformOrigin = VIEW_ORIGIN;
  c.style.transform = formatCanvasTransform(x, y, s); // 归一化：坐标不出现科学计数法
  mind.scaleVal = s;
  scheduleReadPosSave(); // 缩放 / 平移变化后记录阅读位置（防抖；恢复视图期间自动跳过）
}

function zoomCanvasTo(next, pivot) {
  if (!mind?.container) return false;
  const cur = mind.scaleVal || 1;
  const min = Number(mind.scaleMin) || 0.2;
  const max = Number(mind.scaleMax) || 2.4;
  const target = Math.min(max, Math.max(min, Number(next)));
  if (!Number.isFinite(target) || Math.abs(target - cur) < 1e-6) return false;
  const rect = mind.container.getBoundingClientRect();
  const { x, y } = readCanvasView();
  const px = Number.isFinite(pivot?.x) ? pivot.x - rect.left : rect.width / 2;
  const py = Number.isFinite(pivot?.y) ? pivot.y - rect.top : rect.height / 2;
  const wx = (px - x) / cur;
  const wy = (py - y) / cur;
  applyCanvasView(px - wx * target, py - wy * target, target);
  state.autoFitView = false;
  try { mind.bus.fire('scale', target); } catch { /* ignore */ }
  return true;
}

const MIN_FIT_SCALE = 0.45; // 超大图不要把整张图缩成一条线：保底缩放到根节点可读，再让用户自己平移 / 缩放
function fitCanvasView() {
  if (!mind?.container || !mind.nodes?.isConnected) return;
  const cw = mind.container.clientWidth;
  const ch = mind.container.clientHeight;
  if (cw < 20 || ch < 20) return; // 面板隐藏 / 尚未布局：不算出错误缩放，等显示后（onShow）再适配
  const nw = mind.nodes.offsetWidth;
  const nh = mind.nodes.offsetHeight;
  if (nw < 20 || nh < 20) return;
  const fit = Math.min(1, cw / nw, ch / nh);
  if (fit < MIN_FIT_SCALE) {
    // 整图太大：保持可读缩放，并把根节点放在视野中央（拖动 / 滚轮继续浏览）
    const scale = MIN_FIT_SCALE;
    const root = mind.map?.querySelector('.me-root');
    if (root && root.offsetWidth) {
      // 用屏幕坐标反推根节点在未缩放布局坐标系里的位置（offsetLeft/Top 在嵌套 transform 下不可靠）
      const cur = mind.scaleVal || 1;
      const rr = root.getBoundingClientRect();
      const nr = mind.nodes.getBoundingClientRect();
      const rx = (rr.left + rr.width / 2 - nr.left) / cur;
      const ry = (rr.top + rr.height / 2 - nr.top) / cur;
      applyCanvasView(cw / 2 - rx * scale, ch / 2 - ry * scale, scale);
      state.autoFitView = true;
      try { mind.bus.fire('scale', scale); } catch { /* ignore */ }
      return;
    }
  }
  const scale = fit;
  applyCanvasView((cw - nw * scale) / 2, (ch - nh * scale) / 2, scale);
  state.autoFitView = true;
  try { mind.bus.fire('scale', scale); } catch { /* ignore */ }
}

// 底部工具条的「回到中心」：把根节点移到视野中心（保留当前缩放）
function centerCanvasView() {
  if (!mind?.container || !mind.map) return;
  const root = mind.map.querySelector('.me-root');
  if (!root) return fitCanvasView();
  const cr = mind.container.getBoundingClientRect();
  const rr = root.getBoundingClientRect();
  const { x, y } = readCanvasView();
  const dx = cr.left + cr.width / 2 - (rr.left + rr.width / 2);
  const dy = cr.top + cr.height / 2 - (rr.top + rr.height / 2);
  applyCanvasView(x + dx, y + dy, mind.scaleVal || 1);
  state.autoFitView = false;
}

function installCanvasView() {
  if (!mind) return;
  mind.scale = (next, pivot) => zoomCanvasTo(next, pivot);
  mind.scaleFit = () => fitCanvasView();
  mind.toCenter = () => centerCanvasView();
}

// MindElixir 原生右键菜单（容器内 .context-menu）；自定义菜单项执行后需手动收起，Esc 也能关
function getMindMenuEl() {
  return els.map?.querySelector('.context-menu') || null;
}
function isMindMenuOpen() {
  const m = getMindMenuEl();
  return Boolean(m && !m.hidden);
}
// 右键节点菜单里的「🔗 跳转链接 / 🪟 打开链接（独立窗口）」子菜单
let ctxFlyout = null;
let ctxFlyoutAnchor = null;
let ctxFlyoutHideTimer = null;
let ctxMenuToken = 0;

function hideCtxFlyoutNow() {
  clearTimeout(ctxFlyoutHideTimer);
  if (ctxFlyout) ctxFlyout.classList.add('hidden');
  if (ctxFlyoutAnchor) ctxFlyoutAnchor.classList.remove('active');
  ctxFlyoutAnchor = null;
}
function scheduleHideCtxFlyout(delay = 180) {
  clearTimeout(ctxFlyoutHideTimer);
  ctxFlyoutHideTimer = setTimeout(hideCtxFlyoutNow, delay);
}

// 在当前知识图谱树里按 id 找节点（用于解析行内链接目标存在性 / 标题）
function treeNodeById(node, id) {
  if (!node || !id) return null;
  const stack = [node];
  while (stack.length) {
    const cur = stack.pop();
    if (!cur) continue;
    if (cur.id === id) return cur;
    if (Array.isArray(cur.children)) for (const c of cur.children) stack.push(c);
  }
  return null;
}

function nodeLinkKey(l) {
  return l.type === 'url' ? `url:${l.url}` : `node:${l.mapId}:${l.nodeId}`;
}

// 解析当前节点可供菜单 / 角标使用的全部跳转链接（节点链接 + 外部网页 + 正文文字行内链接）
function getNodeMenuLinks(nodeId, nodeObjHint = null) {
  const resolved = state.resolvedLinks?.[nodeId];
  let list = Array.isArray(resolved) ? resolved.slice() : [];
  if (!list.length) {
    list = (state.links?.[nodeId] || []).map((l) => {
      if (l?.url) return { type: 'url', url: l.url, label: l.label || l.url, exists: true };
      const raw = String(l?.to || '');
      const sep = raw.indexOf(':');
      if (sep <= 0) return null;
      return { type: 'node', to: raw, mapId: raw.slice(0, sep), nodeId: raw.slice(sep + 1), label: '节点', mapTitle: '', exists: true };
    }).filter(Boolean);
  }
  // 并入单向指向本节点的入链（旧单向数据 / 对方只写一边时，本节点也能看到角标与跳转菜单）
  for (const inc of state.incomingLinks?.[nodeId] || []) {
    if (!inc?.mapId || !inc?.nodeId) continue;
    if (inc.mapId === state.currentMapId && inc.nodeId === nodeId) continue;
    if (list.some((l) => l.type === 'node' && l.mapId === inc.mapId && l.nodeId === inc.nodeId)) continue;
    list.push({
      type: 'node',
      mapId: inc.mapId,
      mapTitle: inc.mapTitle || '',
      nodeId: inc.nodeId,
      label: inc.topic || '（空主题）',
      exists: true,
      incoming: true,
    });
  }
  // 并入正文文字上的行内跳转链接（rich runs 的 l）：与已有节点链接按目标去重，角标计数 / 菜单都能看到
  const nodeObj = nodeObjHint || findNodeElement(nodeId)?.nodeObj;
  if (nodeObj) {
    const seen = new Set(list.filter((l) => l && ((l.type === 'url' && l.url) || (l.type === 'node' && l.mapId && l.nodeId))).map(nodeLinkKey));
    const root = mind?.nodeData || null;
    for (const r of getNodeRuns(nodeObj)) {
      const href = r?.l ? String(r.l) : '';
      if (!href) continue;
      const text = String(r.t || '').replace(/\s+/g, ' ').trim();
      const shortText = text.length > 48 ? text.slice(0, 47) + '…' : text;
      if (href.startsWith('mindlink://')) {
        const raw = href.slice('mindlink://'.length);
        const sep = raw.indexOf(':');
        if (sep <= 0) continue;
        const mapId = raw.slice(0, sep);
        const tid = raw.slice(sep + 1);
        if (!mapId || !tid) continue;
        const key = `node:${mapId}:${tid}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const sameMap = mapId === state.currentMapId;
        const targetNode = sameMap && root ? treeNodeById(root, tid) : null;
        const meta = state.maps?.find?.((m) => m.id === mapId);
        list.push({
          type: 'node',
          to: `${mapId}:${tid}`,
          mapId,
          nodeId: tid,
          mapTitle: meta?.title || (sameMap ? (state.title || '') : ''),
          label: (targetNode?.topic || shortText || '（目标节点）'),
          text: shortText || targetNode?.topic || '',
          exists: sameMap ? Boolean(targetNode) : true,
          inline: true,
        });
      } else if (/^https?:\/\//i.test(href)) {
        const key = `url:${href}`;
        if (seen.has(key)) continue;
        seen.add(key);
        list.push({ type: 'url', url: href, label: shortText || href, text: shortText || href, exists: true, inline: true });
      }
    }
  }
  return list.filter((l) => l && ((l.type === 'url' && l.url) || (l.type === 'node' && l.mapId && l.nodeId)));
}

/** 右侧「跳转链接（出链）」：节点链接 + 网页链接 + 正文行内文字链接（不含单向入链） */
function outgoingLinksOf(nodeId, nodeObjHint = null) {
  return getNodeMenuLinks(nodeId, nodeObjHint).filter((l) => !l?.incoming);
}

// 右上角链接角标专用小菜单：右键只显示「跳转链接（N） / 打开链接（独立窗口）（N）」两行，悬停 / 点击展开对应子菜单
let linkBadgeMenu = null;
let linkBadgeMenuNodeId = '';
function ensureLinkBadgeMenu() {
  if (linkBadgeMenu?.isConnected) return linkBadgeMenu;
  const menu = document.createElement('div');
  menu.id = 'linkBadgeMenu';
  menu.className = 'ml-link-badge-menu hidden';
  menu.setAttribute('role', 'menu');
  for (const [kind, ico, label] of [
    ['jump', 'link', '跳转链接'],
    ['send', 'swap', '在指定窗口显示（不跳转）'],
    ['open', 'window', '打开链接（独立窗口）'],
  ]) {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'lb-menu-item';
    item.dataset.kind = kind;
    item.dataset.baseLabel = label;
    const ic = document.createElement('span');
    ic.className = 'lb-menu-ico';
    ic.appendChild(wi(ico, 'no-mr'));
    const tx = document.createElement('span');
    tx.className = 'lb-menu-label';
    const key = document.createElement('span');
    key.className = 'lb-menu-key';
    key.textContent = '›';
    item.append(ic, tx, key);
    item.addEventListener('mouseenter', () => {
      if (linkBadgeMenuNodeId) showCtxFlyout(item, kind, linkBadgeMenuNodeId);
    });
    item.addEventListener('mouseleave', () => scheduleHideCtxFlyout());
    item.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (linkBadgeMenuNodeId) showCtxFlyout(item, kind, linkBadgeMenuNodeId);
    });
    menu.appendChild(item);
  }
  document.body.appendChild(menu);
  linkBadgeMenu = menu;
  return menu;
}
function closeLinkBadgeMenu() {
  if (!linkBadgeMenu) return;
  linkBadgeMenu.classList.add('hidden');
  linkBadgeMenuNodeId = '';
  hideCtxFlyoutNow();
}
function openLinkBadgeMenu(anchor, nodeId, x, y) {
  const links = getNodeMenuLinks(nodeId);
  if (!links.length) return;
  const nodeLinkCount = links.filter((l) => l.type === 'node').length;
  const menu = ensureLinkBadgeMenu();
  linkBadgeMenuNodeId = nodeId;
  for (const item of menu.querySelectorAll('.lb-menu-item')) {
    const base = item.dataset.baseLabel || '';
    const kind = item.dataset.kind;
    const labelEl = item.querySelector('.lb-menu-label');
    if (kind === 'send') {
      item.classList.toggle('hidden', !nodeLinkCount);
      if (labelEl) labelEl.textContent = `${base}（${nodeLinkCount}）`;
    } else if (labelEl) {
      labelEl.textContent = `${base}（${links.length}）`;
    }
  }
  menu.classList.remove('hidden');
  const w = menu.offsetWidth;
  const h = menu.offsetHeight;
  let left = Number.isFinite(x) ? x : anchor.getBoundingClientRect().left;
  let top = Number.isFinite(y) ? y : anchor.getBoundingClientRect().bottom;
  left = Math.max(8, Math.min(left, window.innerWidth - w - 8));
  top = Math.max(8, Math.min(top, window.innerHeight - h - 8));
  menu.style.left = Math.round(left) + 'px';
  menu.style.top = Math.round(top) + 'px';
}

function ensureCtxFlyout() {
  if (ctxFlyout?.isConnected) return ctxFlyout;
  ctxFlyout = document.createElement('div');
  ctxFlyout.className = 'ml-ctx-flyout hidden';
  ctxFlyout.addEventListener('mouseenter', () => clearTimeout(ctxFlyoutHideTimer));
  ctxFlyout.addEventListener('mouseleave', () => scheduleHideCtxFlyout());
  ctxFlyout.addEventListener('mousedown', (e) => e.stopPropagation());
  document.body.appendChild(ctxFlyout);
  return ctxFlyout;
}

function showCtxFlyout(anchor, kind, nodeId) {
  const allLinks = getNodeMenuLinks(nodeId);
  const links = kind === 'send' ? allLinks.filter((l) => l.type === 'node') : allLinks;
  if (!links.length) return;
  const flyout = ensureCtxFlyout();
  clearTimeout(ctxFlyoutHideTimer);
  if (ctxFlyoutAnchor && ctxFlyoutAnchor !== anchor) ctxFlyoutAnchor.classList.remove('active');
  ctxFlyoutAnchor = anchor;
  anchor.classList.add('active');
  flyout.innerHTML = '';
  const title = kind === 'jump' ? '🔗 跳转链接' : kind === 'send' ? '⇄ 在指定窗口显示' : '🪟 打开链接（独立窗口）';
  const tip = kind === 'jump' ? '点击在当前窗口跳转' : kind === 'send' ? '已有参考窗口直接刷新，没有就新开一个（当前窗口不跳转）' : '在新独立窗口打开并聚焦';
  flyout.appendChild(make('div', 'ml-fly-head', `${title} · ${links.length} 条 · ${tip}`));
  for (const l of links) {
    const btn = make('button', 'ml-fly-item');
    btn.type = 'button';
    const flyIco = make('span', 'ml-fly-ico'); flyIco.appendChild(wi(l.type === 'url' ? 'globe' : 'link', 'no-mr')); btn.appendChild(flyIco);
    const txt = make('div', 'ml-fly-txt');
    txt.appendChild(make('div', 'ml-fly-name', l.label || '（空）'));
    const isDead = l.type === 'node' && l.exists === false;
    const meta = l.type === 'url' ? '外部网页' : `${l.mapTitle || ''}${isDead ? ' · 目标已失效' : ''}`;
    txt.appendChild(make('div', 'ml-fly-meta', meta));
    btn.appendChild(txt);
    btn.title = l.type === 'url'
      ? l.url
      : isDead ? '目标节点已不存在'
        : kind === 'send' ? '送到已打开的参考窗口显示（没有就新开一个），当前窗口不跳转'
          : '点击在独立窗口打开这个节点';
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      hideCtxFlyoutNow();
      closeMindMenu();
      closeLinkBadgeMenu();
      if (kind === 'send') {
        if (l.type !== 'node') return;
        if (isDead) toast('目标节点已不存在（可能已被删除）');
        else showTargetInRefWindow(l.mapId, l.nodeId, l.label || '');
      } else if (l.type === 'url') {
        window.open(l.url, '_blank', 'noopener');
      } else if (isDead) {
        toast('目标节点已不存在（可能已被删除）');
      } else if (kind === 'jump') {
        rememberHistoryNode(nodeId);
        followNodeLink(l.mapId, l.nodeId);
      } else {
        openRefWindow({ mapId: l.mapId, nodeId: l.nodeId });
      }
    });
    flyout.appendChild(btn);
  }
  flyout.classList.remove('hidden');
  const a = anchor.getBoundingClientRect();
  const fw = flyout.offsetWidth;
  const fh = flyout.offsetHeight;
  let left = a.right + 4;
  if (left + fw > window.innerWidth - 8) left = a.left - fw - 4;
  left = Math.max(8, left);
  let top = a.top - 5;
  if (top + fh > window.innerHeight - 8) top = window.innerHeight - fh - 8;
  top = Math.max(8, top);
  flyout.style.left = Math.round(left) + 'px';
  flyout.style.top = Math.round(top) + 'px';
}

function clampMindMenu(list) {
  if (!list) return;
  const r = list.getBoundingClientRect();
  if (!r.width || !r.height) return;
  const maxLeft = Math.max(8, window.innerWidth - r.width - 8);
  const maxTop = Math.max(8, window.innerHeight - r.height - 8);
  const left = Math.min(Math.max(8, r.left), maxLeft);
  const top = Math.min(Math.max(8, r.top), maxTop);
  if (Math.abs(left - r.left) > 0.5) list.style.left = Math.round(left) + 'px';
  if (Math.abs(top - r.top) > 0.5) list.style.top = Math.round(top) + 'px';
}

/** 改节点文字 / 给没有文字的纯资源节点补文字（右键菜单「编辑文字」与 F2 同效；空文字节点双击底部提示条也会进这里） */
function startNodeTextEdit(nodeId) {
  if (state.readingMode) { toast('阅读模式中不能编辑文字：先点顶栏「退出阅读」再编辑', 2400); return false; }
  if (!mind || !nodeId) return false;
  const el = findNodeElement(nodeId);
  if (!el?.nodeObj) { toast('节点不存在', 2400); return false; }
  state.selectedNodeId = nodeId;
  try { if (!el.classList.contains('selected')) mind.selectNode(el, false); } catch { /* ignore */ }
  try { mind.editTopic(el); } catch (err) { console.warn('[weave] 进入编辑文字失败', err); return false; }
  return Boolean(document.getElementById('input-box'));
}

function decorateNodeContextMenu(nodeId) {
  const menu = getMindMenuEl();
  const list = menu?.querySelector('.menu-list');
  if (!list) return;
  for (const el of list.querySelectorAll('[data-ml-ctx]')) el.remove();
  hideCtxFlyoutNow();
  // 「专注 / 取消专注」只显示当前可用的那一个：未专注显示「专注 H」，已专注显示「取消专注 H」
  try {
    const inFocus = Boolean(mind?.isFocusMode);
    const cmF = list.querySelector('#cm-fucus');
    const cmU = list.querySelector('#cm-unfucus');
    if (cmF) cmF.style.display = inFocus ? 'none' : '';
    if (cmU) cmU.style.display = inFocus ? '' : 'none';
  } catch { /* ignore */ }
  const markedNode = findNodeElement(nodeId)?.nodeObj;
  const markText = markedNode && typeof markedNode.mark === 'string' ? markedNode.mark.trim() : '';
  const links = getNodeMenuLinks(nodeId, markedNode);
  // 编辑文字：纯资源节点（只有图片 / 视频 / 文档等，没有文字）之前双击不到 .text，也没有菜单入口，补不了文字
  {
    const li = document.createElement('li');
    li.id = 'ml-ctx-edittext';
    li.dataset.mlCtx = '1';
    const s1 = document.createElement('span');
    s1.className = 'ml-ctx-label';
    setWiText(s1, 'pencil', '编辑文字');
    const s2 = document.createElement('span');
    s2.className = 'key';
    fillKeyHint(s2, 'F2');
    li.append(s1, s2);
    li.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      closeMindMenu();
      startNodeTextEdit(nodeId);
    });
    list.appendChild(li);
  }
  // 粘贴资源：把刚才右键「复制资源」复制的那一份（图片 / 视频 / 文档 / 文件夹 / 链接）贴到这个节点
  {
    const rec = readResourceClipboard();
    if (rec?.item) {
      const li = document.createElement('li');
      li.id = 'ml-ctx-paste-resource';
      li.dataset.mlCtx = '1';
      const s1 = document.createElement('span');
      s1.className = 'ml-ctx-label';
      setWiText(s1, 'plus', '粘贴资源：' + resourceClipboardLabel(rec.item));
      const s2 = document.createElement('span');
      s2.className = 'key';
      s2.textContent = 'Ctrl+V';
      li.append(s1, s2);
      li.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        closeMindMenu();
        pasteResourceToNode(nodeId, rec).catch((err) => toast('粘贴资源失败：' + (err?.message || err), 3200));
      });
      list.appendChild(li);
    }
  }
  const addMarkItem = () => {
    const li = document.createElement('li');
    li.id = 'ml-ctx-mark';
    li.dataset.mlCtx = '1';
    const s1 = document.createElement('span');
    s1.className = 'ml-ctx-label';
    setWiText(s1, 'tag', markText ? `取消标记「${markText.slice(0, 12)}」` : '打标记（给节点加标记名）');
    const s2 = document.createElement('span');
    s2.className = 'key';
    s2.textContent = markText ? '×' : '';
    li.appendChild(s1);
    li.appendChild(s2);
    li.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      closeMindMenu();
      editNodeMark(nodeId);
    });
    list.appendChild(li);
  };
  addMarkItem();
  // 图示标签（学习进度 / 重要程度 / 通用图标标签）弹层
  {
    const li = document.createElement('li');
    li.id = 'ml-ctx-badges';
    li.dataset.mlCtx = '1';
    const s1 = document.createElement('span');
    s1.className = 'ml-ctx-label';
    setWiText(s1, 'bookmark', '图示标签（学习进度 / 重要程度 / 图标）');
    const s2 = document.createElement('span');
    s2.className = 'key';
    s2.textContent = '…';
    li.appendChild(s1);
    li.appendChild(s2);
    li.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      closeMindMenu();
      const el = findNodeElement(nodeId);
      if (!el) return;
      const r = el.getBoundingClientRect();
      openBadgeMenu(el, { left: r.left + 24, right: r.left + 24, top: r.top + 12, bottom: r.top + 12 });
    });
    list.appendChild(li);
  }
  addBookmarkMenuItems(list, nodeId);
  {
    const sep = document.createElement('li');
    sep.className = 'ml-ctx-sep';
    sep.dataset.mlCtx = '1';
    list.appendChild(sep);
    // 快速查看 / 选资料：直接打开星空图谱定位这个节点，或开完整参考窗并居中这个节点
    const addAction = (id, ico, label, key, title, onClick) => {
      const li = document.createElement('li');
      li.id = id;
      li.dataset.mlCtx = '1';
      const s1 = document.createElement('span');
      s1.className = 'ml-ctx-label';
      const wico = EMOJI_TO_WI[ico];
      if (wico) { s1.appendChild(wi(wico)); s1.appendChild(document.createTextNode(label)); } else s1.textContent = `${ico} ${label}`;
      const s2 = document.createElement('span');
      s2.className = 'key';
      fillKeyHint(s2, key);
      li.appendChild(s1);
      li.appendChild(s2);
      li.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        closeMindMenu();
        onClick();
      });
      list.appendChild(li);
    };
    addAction('ml-ctx-stargraph', '✦', '在星空图谱中显示', '↗', '打开星空图谱（独立窗口），定位并选中这个节点（即使它还没有任何链接也会作为孤立节点显示）', () => openNodeInStarGraph(nodeId));
    addAction('ml-ctx-refwin', '🪟', '在参考窗中打开（居中显示）', '⤢', '新开完整参考窗口：打开当前文件并把视野居中、聚焦到这个节点', () => openRefWindow({ mapId: state.currentMapId, nodeId }));
    addAction('ml-ctx-sendref', '⇄', '在指定窗口显示（不跳转）', '⇥', '把当前节点送到已打开的参考窗口显示（有多个参考窗口时让你选择；没有就新开一个参考窗口），主窗口保持不动', () => showNodeInRefWindow(nodeId));
    addAction('ml-ctx-copylink', '🔗', '复制链接地址（Weave 内链）', '⧉', '复制 mindlink://图谱:节点 链接地址：选中节点按 Ctrl+V 直接粘贴成行内链接（或粘贴到正在编辑的文字里）', () => { copyNodeLink(state.currentMapId, nodeId, { topic: markedNode?.topic || '', mapTitle: state.title || '' }); });
    addAction('ml-ctx-copyquote', '⧉', '复制引用（标题 · 文件名）', '⧉', '复制「标题 · 文件名」纯文本引用（粘贴到聊天 / 笔记里能看出是哪个节点）', () => { copyNodeLink(state.currentMapId, nodeId, { topic: markedNode?.topic || '', mapTitle: state.title || '', quote: true }); });
    {
      const favHere = favoriteForNode(state.currentMapId, nodeId);
      addAction('ml-ctx-fav', '⭐', favHere ? '取消全局收藏' : '收藏到全局收藏', '', favHere
        ? '从顶栏「收藏」（跨文件常看节点）里移除这个节点'
        : '把这个节点加入顶栏「收藏」（全局收藏：跨文件常看节点，所有图谱里的收藏都能一键打开）', () => { toggleFavoriteNode(state.currentMapId, nodeId, markedNode?.topic || ''); });
    }
  }
  {
    const sep = document.createElement('li');
    sep.className = 'ml-ctx-sep';
    sep.dataset.mlCtx = '1';
    list.appendChild(sep);
    // 拆分为新知识图谱：把当前节点和全部子节点移到一个新文件，原位置留下跳转链接（双向互链）
    const rootNodeId = mind?.nodeData?.id || '';
    if (String(nodeId) !== String(rootNodeId)) {
      const splitLi = document.createElement('li');
      splitLi.id = 'ml-ctx-split';
      splitLi.dataset.mlCtx = '1';
      const s1 = document.createElement('span');
      s1.className = 'ml-ctx-label';
      setWiText(s1, 'folder', '拆分为新知识图谱（保留链接）');
      const s2 = document.createElement('span');
      s2.className = 'key';
      s2.textContent = '⇥';
      splitLi.appendChild(s1);
      splitLi.appendChild(s2);
      splitLi.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        closeMindMenu();
        splitNodeToNewMap(nodeId);
      });
      list.appendChild(splitLi);
    }
    const mdLi = document.createElement('li');
    mdLi.id = 'ml-ctx-md';
    mdLi.dataset.mlCtx = '1';
    const m1 = document.createElement('span');
    m1.className = 'ml-ctx-label';
    setWiText(m1, 'md', '导出 Markdown（当前分支）');
    const m2 = document.createElement('span');
    m2.className = 'key';
    m2.textContent = '⤓';
    mdLi.appendChild(m1);
    mdLi.appendChild(m2);
    mdLi.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      closeMindMenu();
      const node = findNodeElement(nodeId)?.nodeObj;
      exportMarkdown({ mapId: state.currentMapId, nodeId, title: String(node?.topic || '知识点').slice(0, 60) });
    });
    list.appendChild(mdLi);
  }
  if (links.length) {
    const sep = document.createElement('li');
    sep.className = 'ml-ctx-sep';
    sep.dataset.mlCtx = '1';
    list.appendChild(sep);
    const addSub = (id, ico, label, kind, count = links.length) => {
      const li = document.createElement('li');
      li.id = id;
      li.className = 'ml-ctx-sub';
      li.dataset.mlCtx = '1';
      const s1 = document.createElement('span');
      s1.className = 'ml-ctx-label';
      const wico2 = EMOJI_TO_WI[ico];
      if (wico2) { s1.appendChild(wi(wico2)); s1.appendChild(document.createTextNode(`${label}（${count}）`)); } else s1.textContent = `${ico} ${label}（${count}）`;
      const s2 = document.createElement('span');
      s2.className = 'key';
      s2.textContent = '›';
      li.appendChild(s1);
      li.appendChild(s2);
      li.addEventListener('mouseenter', () => showCtxFlyout(li, kind, nodeId));
      li.addEventListener('mouseleave', () => scheduleHideCtxFlyout());
      li.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        showCtxFlyout(li, kind, nodeId);
      });
      list.appendChild(li);
    };
    const nodeLinkCount = links.filter((l) => l.type === 'node').length;
    addSub('ml-ctx-jump', '🔗', '跳转链接', 'jump');
    if (nodeLinkCount) addSub('ml-ctx-send', '⇄', '在指定窗口显示（不跳转）', 'send', nodeLinkCount);
    addSub('ml-ctx-open', '🪟', '打开链接（独立窗口）', 'open');
  }
  // 追加自定义项后菜单变高：把原生菜单夹回视口内，避免底部项被屏幕裁掉
  clampMindMenu(list);
}

// ---------------- 星空图谱最终节点标记（mark） ----------------
// 打了标记的节点：在星空图谱「当前文件 · 双链图谱」里作为最终节点（终点），默认不展开它的子树、
// 也不沿它继续向外展开双链；即使没有链接也会作为孤立最终节点显示。可在星空图谱勾选「展开标记节点」临时展开。
function countSubtreeNodes(node) {
  let n = 0;
  const stack = [node];
  while (stack.length) {
    const x = stack.pop();
    if (!x) continue;
    n++;
    if (Array.isArray(x.children)) for (const c of x.children) stack.push(c);
  }
  return n;
}

function editNodeMark(nodeId) {
  const node = findNodeElement(nodeId)?.nodeObj;
  if (!node) { toast('先选中一个节点'); return; }
  const existing = typeof node.mark === 'string' && node.mark.trim() ? node.mark.trim() : '';
  const applyMark = (name) => {
    const clean = String(name ?? '').trim().slice(0, 60);
    if (clean) {
      node.mark = clean;
      const total = countSubtreeNodes(node);
      toast(total > 1
        ? `已打标记「${clean}」：节点显示 🏷 角标；星空图谱里作为最终节点，默认不展开它的 ${total - 1} 个子节点（可在星空图谱勾选「展开标记节点」临时展开）`
        : `已打标记「${clean}」：节点显示 🏷 角标；星空图谱里作为最终节点（默认不展开子节点）`, 4200);
    } else {
      delete node.mark;
      toast('已取消标记');
    }
    applyNodeEnhancements();
    scheduleSave();
  };
  if (existing) { applyMark(null); return; }
  const topic = String(node.topic || '').trim().slice(0, 40) || '未命名分组';
  if (typeof libAskText !== 'function') { applyMark(topic); return; }
  libAskText({
    title: '打标记',
    label: '这个节点的标记名称',
    value: topic,
    placeholder: '例如：骨骼创建',
    hint: '打了标记的节点会在知识图谱节点上显示 🏷 角标；在星空图谱里作为最终节点：默认不展开它的子节点、也不沿它继续向外展开双链（可防止星图过大）。留空并确定 = 取消标记。',
    required: false,
    okText: '打标记',
  }).then((name) => {
    if (name === null || name === undefined) return;
    applyMark(name);
  }).catch(() => {});
}

// 节点上的 🏷 标记角标（和 🔗 链接角标同一套位置逻辑，放在左上角）
function syncMarkBadges() {
  if (!mind) return;
  for (const el of els.map.querySelectorAll('.me-tpc')) {
    const node = el.nodeObj;
    if (!node) continue;
    const mark = typeof node.mark === 'string' ? node.mark.trim() : '';
    let badge = el.querySelector(':scope > .ml-mark-badge');
    if (!mark) {
      if (badge) badge.remove();
      continue;
    }
    if (!badge) {
      badge = document.createElement('span');
      badge.className = 'ml-mark-badge';
      badge.addEventListener('pointerdown', (e) => { e.stopPropagation(); });
      badge.addEventListener('contextmenu', (e) => e.stopPropagation());
      el.appendChild(badge);
    }
    if (badge.dataset.mlMark !== mark) {
      badge.dataset.mlMark = mark;
      badge.textContent = '';
      badge.appendChild(wi('tag', 'no-mr'));
      badge.appendChild(make('span', 'ml-mark-text', mark));
    }
    badge.title = `🏷 标记「${mark}」：知识图谱节点上显示角标；星空图谱里作为最终节点，默认不展开它的子节点（右键节点可取消 / 改名）`;
  }
}

// ---------------- 节点图示标签（学习进度 · 重要程度 · 通用图标标签） ----------------
// 一排 clay 图标徽章浮在节点卡片正上方最左边（从左往右排；不占布局、不影响节点尺寸、不挡节点）：
//   · 学习进度：按艾宾浩斯遗忘曲线（1 小时 → 1→2→4→7→15→30 天 → 半年）自动从「已学习」变「已遗忘」；点遗忘图标 = 复习并重新计时
//   · 重要程度：1–5 档圆形文字牌（忽略/次要/一般/重要/核心），点徽章弹出选择菜单
//   · 通用图标标签：高频 / 易错 / 疑问 / 灵感 / 常看，可多选；点徽章即取消
//   · 「+」小圆按钮（hover / 选中节点时出现）打开全部标签菜单
function badgeImg(src, extra) {
  const img = document.createElement('img');
  img.src = src;
  img.alt = '';
  img.draggable = false;
  if (extra) img.className = extra;
  return img;
}

function closeBadgeMenu() {
  const menu = document.getElementById('badgeMenu');
  if (menu) menu.classList.add('hidden');
}

function afterIconBadgeChange(nodeId, msg) {
  closeBadgeMenu();
  applyNodeEnhancements();
  scheduleSave();
  const node = findNodeElement(nodeId)?.nodeObj;
  if (node && state.selectedNodeId === nodeId) renderBadgePanel(node);
  if (msg) toast(msg, 3200);
}

function applyStudyStart(nodeId) {
  const node = findNodeElement(nodeId)?.nodeObj;
  if (!node) return;
  node.study = startStudy(Date.now());
  afterIconBadgeChange(nodeId, startToast(node.study));
}

function applyStudyReview(nodeId) {
  const node = findNodeElement(nodeId)?.nodeObj;
  if (!node || !normalizeStudy(node.study)) return;
  node.study = reviewStudy(node.study, Date.now());
  afterIconBadgeChange(nodeId, reviewToast(node.study));
}

function removeStudyBadge(nodeId) {
  const node = findNodeElement(nodeId)?.nodeObj;
  if (!node || !node.study) return;
  delete node.study;
  afterIconBadgeChange(nodeId, '已移除学习进度标签');
}

function applyPriority(nodeId, level) {
  const node = findNodeElement(nodeId)?.nodeObj;
  if (!node) return;
  const info = level == null ? null : priorityInfo(level);
  if (level == null || node.priority === level) {
    if (node.priority === undefined) return;
    delete node.priority;
    afterIconBadgeChange(nodeId, '已清除重要程度');
    return;
  }
  if (!info) return;
  node.priority = info.level;
  afterIconBadgeChange(nodeId, `重要程度：${info.level} · ${info.label}`, 2400);
}

function toggleIconTag(nodeId, key) {
  const node = findNodeElement(nodeId)?.nodeObj;
  const info = iconTagInfo(key);
  if (!node || !info) return;
  const tags = normalizeIconTags(node.iconTags);
  const i = tags.indexOf(key);
  if (i >= 0) {
    tags.splice(i, 1);
    if (tags.length) node.iconTags = tags;
    else delete node.iconTags;
    afterIconBadgeChange(nodeId, `已移除图示标签：${info.label}`, 2200);
    return;
  }
  if (tags.length >= MAX_ICON_TAGS) {
    toast(`图示标签最多 ${MAX_ICON_TAGS} 个`);
    return;
  }
  tags.push(key);
  node.iconTags = tags;
  afterIconBadgeChange(nodeId, `已添加图示标签：${info.label}`, 2200);
}

function onBadgeStripClick(btn, tpc) {
  const node = tpc?.nodeObj;
  if (!node) return;
  if (btn.classList.contains('ml-ib-add')) {
    openBadgeMenu(tpc, btn.getBoundingClientRect());
    return;
  }
  const kind = btn.dataset.kind;
  if (kind === 'study') {
    const st = studyState(node.study, Date.now());
    if (st?.forgotten) applyStudyReview(node.id);
    else openBadgeMenu(tpc, btn.getBoundingClientRect(), { kind: 'study' });
  } else if (kind === 'priority') {
    openBadgeMenu(tpc, btn.getBoundingClientRect(), { kind: 'priority' });
  } else if (kind === 'tag') {
    toggleIconTag(node.id, btn.dataset.tag);
  }
}

// 节点卡片正上方最左边的一排图标徽章（从左往右）：结构变化才重建，时间文案（title）每次刷新
function syncIconBadges() {
  if (!mind || !els.map) return;
  const now = Date.now();
  for (const el of els.map.querySelectorAll('.me-tpc')) {
    const node = el.nodeObj;
    if (!node) continue;
    const study = normalizeStudy(node.study);
    const st = study ? studyState(study, now) : null;
    const priority = normalizePriority(node.priority);
    const tags = normalizeIconTags(node.iconTags);
    const hasBadges = Boolean((study && st) || priority || tags.length);
    // 徽章行参与布局：给父容器加 .has-badges（CSS 顶部留 34px），避免徽章叠到上一个节点上
    const host = el.parentElement;
    if (host && host.classList.contains('me-parent')) host.classList.toggle('has-badges', hasBadges);
    const sig = JSON.stringify([study ? [study.at, study.stage, st.forgotten] : 0, priority, tags]);
    let strip = el.querySelector(':scope > .ml-ibadges');
    if (!strip) {
      strip = document.createElement('span');
      strip.className = 'ml-ibadges';
      strip.addEventListener('pointerdown', (e) => e.stopPropagation());
      strip.addEventListener('click', (e) => {
        const btn = e.target instanceof Element ? e.target.closest('.ml-ib, .ml-ib-add') : null;
        if (!btn || !strip.contains(btn)) return;
        e.preventDefault();
        e.stopPropagation();
        onBadgeStripClick(btn, el);
      });
      strip.addEventListener('contextmenu', (e) => {
        const btn = e.target instanceof Element ? e.target.closest('.ml-ib') : null;
        if (!btn) { e.stopPropagation(); return; }
        e.preventDefault();
        e.stopPropagation();
        openBadgeMenu(el, btn.getBoundingClientRect(), { kind: btn.dataset.kind });
      });
      el.appendChild(strip);
    }
    if (strip.dataset.mlBadgeSig !== sig) {
      strip.dataset.mlBadgeSig = sig;
      strip.innerHTML = '';
      if (study && st) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'ml-ib ml-ib-study ' + (st.forgotten ? 'is-forgot' : 'is-learned');
        b.dataset.kind = 'study';
        b.appendChild(badgeImg(st.forgotten ? STUDY_ICON.forgot : STUDY_ICON.learned));
        strip.appendChild(b);
      }
      if (priority) {
        const p = priorityInfo(priority);
        if (p) {
          const b = document.createElement('button');
          b.type = 'button';
          b.className = 'ml-ib ml-ib-priority';
          b.dataset.kind = 'priority';
          b.appendChild(badgeImg(p.icon));
          strip.appendChild(b);
        }
      }
      for (const k of tags) {
        const info = iconTagInfo(k);
        if (!info) continue;
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'ml-ib ml-ib-tag';
        b.dataset.kind = 'tag';
        b.dataset.tag = k;
        b.appendChild(badgeImg(info.icon));
        strip.appendChild(b);
      }
      const add = document.createElement('button');
      add.type = 'button';
      add.className = 'ml-ib-add';
      add.textContent = '+';
      add.title = '添加 / 编辑图示标签（学习进度 · 重要程度 · 通用标签）';
      strip.appendChild(add);
    }
    // 时间相关提示每次刷新
    const sbtn = strip.querySelector('.ml-ib-study');
    if (sbtn && study) {
      sbtn.title = studyBadgeTitle(study, now);
      sbtn.setAttribute('aria-label', studyBadgeTitle(study, now).split('\n')[0]);
    }
    const pbtn = strip.querySelector('.ml-ib-priority');
    if (pbtn) {
      const p = priorityInfo(priority);
      if (p) pbtn.title = `重要程度 ${p.level} · ${p.label}（${p.desc}）· 点击更改`;
    }
    strip.querySelectorAll('.ml-ib-tag').forEach((b) => {
      const info = iconTagInfo(b.dataset.tag);
      if (info) b.title = `图示标签：${info.label}（${info.desc}）· 点击移除`;
    });
  }
}

function bmItem({ icon, round, label, sub, on, danger, title, onClick, bare }) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'bm-item' + (on ? ' on' : '') + (danger ? ' bm-danger' : '');
  if (title) b.title = title;
  if (icon) b.appendChild(badgeImg(icon, round ? 'bm-round' : ''));
  else if (!bare) {
    const sp = document.createElement('span');
    sp.style.width = '24px';
    sp.style.flex = 'none';
    b.appendChild(sp);
  }
  const txt = document.createElement('span');
  txt.className = 'bm-txt';
  txt.textContent = label;
  if (sub) {
    const sb = document.createElement('span');
    sb.className = 'bm-sub';
    sb.textContent = sub;
    txt.appendChild(sb);
  }
  b.appendChild(txt);
  const ck = document.createElement('span');
  ck.className = 'bm-check';
  if (on) ck.appendChild(wi('check', 'no-mr'));
  b.appendChild(ck);
  b.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); if (onClick) onClick(); });
  return b;
}

function openBadgeMenu(tpc, rect, opts = {}) {
  const node = tpc?.nodeObj;
  const menu = document.getElementById('badgeMenu');
  if (!node || !menu) return;
  menu.innerHTML = '';
  const now = Date.now();
  const study = normalizeStudy(node.study);
  const st = study ? studyState(study, now) : null;
  const priority = normalizePriority(node.priority);
  const tags = normalizeIconTags(node.iconTags);

  // --- 学习进度 ---
  menu.appendChild(make('div', 'bm-sec', '学习进度 · 艾宾浩斯遗忘曲线（可不打）'));
  if (st) {
    const row = make('div', 'bm-study-row');
    row.appendChild(badgeImg(st.forgotten ? STUDY_ICON.forgot : STUDY_ICON.learned));
    const tx = make('div', 'bm-study-text');
    tx.appendChild(make('b', st.forgotten ? 'forgot' : '', st.forgotten ? '已遗忘 · 该复习了！' : `已学习 · 第 ${st.stageNo}/${st.stageCount} 阶段`));
    tx.appendChild(document.createTextNode(st.forgotten
      ? `上次学习 ${formatDuration(st.elapsedMs)}前，已过 ${st.intervalLabel}复习点。点一下遗忘图标 = 已复习（重新计时，进入下一阶段）`
      : `${st.intervalLabel}后复习（还剩 ${formatDuration(st.remainMs)}）；到点会自动变成「遗忘」图标提醒你`));
    row.appendChild(tx);
    menu.appendChild(row);
    menu.appendChild(bmItem({
      icon: STUDY_ICON.learned, round: true,
      label: '复习一次（重新计时）',
      title: '从现在重新计时，并进入下一阶段（间隔更长）',
      onClick: () => applyStudyReview(node.id),
    }));
    menu.appendChild(bmItem({
      label: '移除学习进度', danger: true, bare: true,
      title: '去掉这个节点的复习提醒（节点本身保留）',
      onClick: () => removeStudyBadge(node.id),
    }));
  } else {
    menu.appendChild(bmItem({
      icon: STUDY_ICON.learned, round: true,
      label: '打上学习进度',
      title: '记录第一次学习时间；按 1 小时 → 1 → 2 → 4 → 7 → 15 → 30 天 → 半年的遗忘曲线到点自动变成遗忘图标',
      onClick: () => applyStudyStart(node.id),
    }));
  }
  menu.appendChild(make('div', 'bm-sep'));

  // --- 重要程度 ---
  menu.appendChild(make('div', 'bm-sec', '重要程度 · 圆形文字牌 1–5 档（可不打）'));
  for (const p of PRIORITIES) {
    menu.appendChild(bmItem({
      icon: p.icon,
      label: `${p.level} · ${p.label}`,
      on: priority === p.level,
      title: p.desc,
      onClick: () => applyPriority(node.id, p.level),
    }));
  }
  if (priority) {
    menu.appendChild(bmItem({
      label: '清除重要程度', danger: true, bare: true,
      onClick: () => applyPriority(node.id, null),
    }));
  }
  menu.appendChild(make('div', 'bm-sep'));

  // --- 通用图标标签 ---
  menu.appendChild(make('div', 'bm-sec', '通用图标标签 · 可多选（可不打）'));
  for (const t of ICON_TAGS) {
    menu.appendChild(bmItem({
      icon: t.icon, round: true,
      label: t.label, sub: t.desc,
      on: tags.includes(t.key),
      title: `${t.label}：${t.desc}（点一下开关）`,
      onClick: () => toggleIconTag(node.id, t.key),
    }));
  }
  menu.appendChild(make('div', 'bm-tip', '提示：学习进度到点会自动换成「遗忘」图标；点遗忘图标即「已复习」。节点上的图标点一下也有对应操作，右键图标 = 这个菜单。'));

  menu.classList.remove('hidden');
  const mw = menu.offsetWidth || 250;
  const mh = menu.offsetHeight || 330;
  let left = Math.round(rect.left);
  let top = Math.round(rect.bottom + 6);
  if (left + mw > window.innerWidth - 8) left = window.innerWidth - mw - 8;
  if (left < 8) left = 8;
  if (top + mh > window.innerHeight - 8) top = Math.max(8, Math.round(rect.top - mh - 6));
  menu.style.left = left + 'px';
  menu.style.top = top + 'px';
  if (opts.kind === 'study') {
    const first = menu.querySelector('.bm-item');
    if (first) { try { first.focus({ preventScroll: true }); } catch { /* ignore */ } }
  }
}

function setupBadgeMenuDismiss() {
  document.addEventListener('pointerdown', (e) => {
    const menu = document.getElementById('badgeMenu');
    if (!menu || menu.classList.contains('hidden')) return;
    const t = e.target;
    if (t instanceof Element && (t.closest('#badgeMenu') || t.closest('.ml-ibadges'))) return;
    closeBadgeMenu();
  }, true);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeBadgeMenu();
  });
  window.addEventListener('resize', closeBadgeMenu);
}

let badgeTickTimer = null;
function startBadgeTick() {
  if (badgeTickTimer) return;
  const tick = () => {
    try { syncIconBadges(); } catch { /* ignore */ }
    const node = state.selectedNodeId ? findNodeElement(state.selectedNodeId)?.nodeObj : null;
    if (node && normalizeStudy(node.study)) {
      const panel = document.getElementById('nodeBadges');
      if (panel && panel.offsetParent !== null) renderBadgePanel(node);
    }
  };
  badgeTickTimer = setInterval(() => { if (!document.hidden) tick(); }, 30000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });
}

// 右侧节点面板的「图示标签」区块
function renderBadgePanel(node) {
  const host = document.getElementById('nodeBadges');
  if (!host) return;
  host.innerHTML = '';
  if (!node) return;
  const now = Date.now();
  const study = normalizeStudy(node.study);
  const st = study ? studyState(study, now) : null;
  const priority = normalizePriority(node.priority);
  const tags = normalizeIconTags(node.iconTags);

  // 1) 学习进度
  host.appendChild(make('div', 'badge-sec-label', '学习进度（艾宾浩斯遗忘曲线 · 可不打）'));
  if (!st) {
    const b = make('button', 'badge-btn');
    b.type = 'button';
    b.title = '打上后记录第一次学习时间；按 1 小时 → 1 → 2 → 4 → 7 → 15 → 30 天 → 半年的遗忘曲线到点自动变成「遗忘」图标提醒复习';
    b.appendChild(badgeImg(STUDY_ICON.learned, 'badge-round'));
    b.appendChild(document.createTextNode('打上学习进度'));
    b.addEventListener('click', () => applyStudyStart(node.id));
    const row = make('div', 'badge-row');
    row.appendChild(b);
    host.appendChild(row);
  } else {
    const card = make('div', 'badge-study-card' + (st.forgotten ? ' forgot' : ''));
    card.appendChild(badgeImg(st.forgotten ? STUDY_ICON.forgot : STUDY_ICON.learned));
    const info = make('div', 'badge-study-info');
    info.appendChild(make('div', 'badge-study-state', st.forgotten ? '已遗忘 · 该复习了！' : `已学习 · 第 ${st.stageNo}/${st.stageCount} 阶段`));
    info.appendChild(make('div', 'badge-study-sub', st.forgotten
      ? `上次学习 ${formatDuration(st.elapsedMs)}前，已过 ${st.intervalLabel}复习点`
      : `${st.intervalLabel}后复习（还剩 ${formatDuration(st.remainMs)}）`));
    const prog = make('div', 'badge-progress');
    for (let i = 0; i < st.stageCount; i++) {
      const dot = document.createElement('i');
      if (i < st.stage) dot.className = 'done';
      else if (i === st.stage) dot.className = st.forgotten ? 'now' : 'cur';
      prog.appendChild(dot);
    }
    info.appendChild(prog);
    card.appendChild(info);
    host.appendChild(card);
    const acts = make('div', 'badge-study-acts');
    const rev = make('button', 'badge-act primary', st.forgotten ? '✓ 已复习（重新计时）' : '✓ 提前复习一次');
    rev.type = 'button';
    rev.title = '从现在重新计时，并进入下一阶段（下一次间隔更长）';
    rev.addEventListener('click', () => applyStudyReview(node.id));
    acts.appendChild(rev);
    const rm = make('button', 'badge-act danger', '移除');
    rm.type = 'button';
    rm.title = '去掉这个节点的复习提醒';
    rm.addEventListener('click', () => removeStudyBadge(node.id));
    acts.appendChild(rm);
    host.appendChild(acts);
  }

  // 2) 重要程度
  host.appendChild(make('div', 'badge-sec-label', '重要程度（1–5 档 · 可不打 · 再点一次取消）'));
  const prow = make('div', 'badge-row');
  for (const p of PRIORITIES) {
    const b = make('button', 'badge-btn' + (priority === p.level ? ' on' : ''));
    b.type = 'button';
    b.title = `${p.level} · ${p.label}：${p.desc}（再点一次取消）`;
    b.appendChild(badgeImg(p.icon));
    b.appendChild(document.createTextNode(`${p.level} ${p.sign}`));
    b.addEventListener('click', () => applyPriority(node.id, p.level));
    prow.appendChild(b);
  }
  host.appendChild(prow);

  // 3) 通用图标标签
  host.appendChild(make('div', 'badge-sec-label', '通用图标标签（可多选 · 可不打）'));
  const trow = make('div', 'badge-row');
  for (const t of ICON_TAGS) {
    const on = tags.includes(t.key);
    const b = make('button', 'badge-btn' + (on ? ' on' : ''));
    b.type = 'button';
    b.title = `${t.label}：${t.desc}`;
    b.appendChild(badgeImg(t.icon, 'badge-round'));
    b.appendChild(document.createTextNode(t.label));
    b.addEventListener('click', () => toggleIconTag(node.id, t.key));
    trow.appendChild(b);
  }
  host.appendChild(trow);
  if (!st && !priority && !tags.length) {
    host.appendChild(make('div', 'badge-empty-hint', '图示标签都可以不打；需要时点上面任意图标即可，节点卡片正上方最左边会出现一排小徽章。'));
  }
}

function closeMindMenu() {
  hideCtxFlyoutNow();
  const m = getMindMenuEl();
  if (m) m.hidden = true;
}

// 打开文件时修复树数据：缺 id / 重复 id / children 非数组 / expanded 非布尔 / 过深（防坏数据把渲染卡死）
function repairTreeData(data) {
  if (!data || typeof data !== 'object' || !data.nodeData || typeof data.nodeData !== 'object') return data;
  const seen = new Set();
  const MAX_DEPTH = 300;
  const fix = (node, depth) => {
    if (!node || typeof node !== 'object') return false;
    let id = typeof node.id === 'string' || typeof node.id === 'number' ? String(node.id) : '';
    if (!id || seen.has(id)) { id = newPasteNodeId(); }
    seen.add(id);
    node.id = id;
    node.topic = String(node.topic ?? '');
    if (node.expanded !== undefined && typeof node.expanded !== 'boolean') delete node.expanded;
    if (node.children !== undefined && !Array.isArray(node.children)) delete node.children;
    if (Array.isArray(node.children) && depth < MAX_DEPTH) {
      node.children = node.children.filter((c) => fix(c, depth + 1));
      if (!node.children.length) delete node.children;
    } else if (Array.isArray(node.children)) {
      delete node.children; // 超过最大深度：截断，避免渲染/遍历爆栈
    }
    return true;
  };
  fix(data.nodeData, 0);
  return data;
}

async function mountMind(data) {
  data = repairTreeData(data);
  destroyMind();
  els.map.innerHTML = '';
  const contextMenuOpt = {
    locale: zh_CN,
    // 去掉用不上的「连接 / 双向连接」，追加四个折叠 / 展开命令
    link: false,
    extend: [
      { name: '折叠细分主题', key: 'Ctrl + /', onclick: () => { collapseSubtree(); closeMindMenu(); } },
      { name: '展开细分主题', key: 'Ctrl + Shift + /', onclick: () => { expandSubtree(); closeMindMenu(); } },
      { name: '折叠所有次级分支', key: 'Alt + Ctrl + /', onclick: () => { collapseAllSecondary(); closeMindMenu(); } },
      { name: '展开所有次级分支', key: 'Alt + Ctrl + Shift + /', onclick: () => { expandAllSecondary(); closeMindMenu(); } },
    ],
  };
  // 直接使用传入的数据（openMap 刚解析出的新对象 / 序列化出的新对象）：大图再克隆两次要白花 ~150ms
  data.direction = 1;
  focusReturnNodeId = null;
  mind = new MindElixir({
    el: els.map,
    // 固定布局：只要右向逻辑图（不提供左向/双侧/向下切换）
    direction: MindElixir.RIGHT,
    editable: true,
    toolBar: false, // 不要库自带工具栏：右下角 适应/居中/± 已按用户要求移除（缩放用滚轮 / Ctrl+滚轮，适应窗口用 F 聚焦）
    keypress: true,
    contextMenu: contextMenuOpt,
    theme: ML_THEME,
    scaleMin: 0.3,
    scaleMax: 2.4,
    overflowHidden: false,
    // 关掉库内置的「整图快照」撤销：它会连同直接改 nodeObj 的资源 / 标签一起回滚，而且每次操作都克隆整图。
    // 节点文字的撤销 / 重做由应用自己维护轻量文字栈（Ctrl+Z / Ctrl+Y）；
    // 结构编辑（删除节点 / 拖动换父节点 / 移除链接）由轻量结构撤销栈维护（见 undoStructEdit）。
    allowUndo: false,
    before: {
      removeNodes(tpcs) { recordBeforeRemove(tpcs); return true; },
      moveNodesIn(from) { recordBeforeMove(from); return true; },
      moveNodesBefore(from) { recordBeforeMove(from); return true; },
      moveNodesAfter(from) { recordBeforeMove(from); return true; },
    },
  });
  installCanvasView();
  mind.bus.addListener('operation', (op) => {
    // 结构编辑（删除节点 / 拖动换父节点）：记入结构撤销栈，Ctrl+Z / Ctrl+Y 可撤销 / 重做（撤销 / 重做执行期间不再记录）
    if (!structReversing) {
      if (op?.name === 'removeNodes') {
        const ctx = pendingRemoveCtx;
        pendingRemoveCtx = null;
        if (ctx && ctx.mapId === state.currentMapId && ctx.items.length) {
          const entry = { type: 'removeNodes', mapId: ctx.mapId, items: ctx.items, label: '删除节点', at: Date.now() };
          entry.links = collectSubtreeLinks(entry.items);
          entry.urlLinks = collectSubtreeUrlLinks(entry.items);
          pushStructUndo(entry);
          toast('已删除节点（Ctrl+Z 可撤销）', 2200);
        }
      } else if (op?.name === 'moveNodesIn' || op?.name === 'moveNodesBefore' || op?.name === 'moveNodesAfter') {
        const ctx = pendingMoveCtx;
        pendingMoveCtx = null;
        if (ctx && ctx.mapId === state.currentMapId && ctx.items.length) {
          pushStructUndo({ type: 'moveNodes', mapId: ctx.mapId, items: ctx.items, destinationId: String(op.destination?.id || ''), mode: op.name, label: '移动节点', at: Date.now() });
          const movedN = ctx.items.length;
          toast(movedN > 1 ? `已移动 ${movedN} 个节点（Ctrl+Z 可撤销）` : '已移动节点（Ctrl+Z 可撤销）', 2200);
        }
      } else if (op?.name !== 'beginEdit' && op?.name !== 'finishEdit' && op?.name !== 'reshapeNode') {
        // 其它操作（新增节点 / 粘贴副本等）不配对 before 记录：清掉可能残留的上下文
        pendingRemoveCtx = null;
        pendingMoveCtx = null;
      }
    }
    // 正在编辑节点文字时，先别用富文本渲染覆盖编辑器
    if (op?.name === 'beginEdit') {
      if (op.target?.id) {
        state.editingNodeId = op.target.id;
        // 进入编辑前记下原文字 / 富文本：提交时压入文字撤销栈（Ctrl+Z 只回滚文字，不影响节点上的媒体 / 标签）
        pendingTextEdit = { mapId: state.currentMapId, nodeId: op.target.id, before: nodeTextSnapshot(op.target) };
      }
      scheduleApply();
      return; // 只是进入编辑（还没改数据）：不保存，避免编辑中途把旧内容存盘冲掉其它窗口的实时草稿
    }
    if (op?.name === 'finishEdit') {
      state.editingNodeId = null;
      const target = op.target;
      // 先把新文字映射回富文本 runs（保留行内链接 / 资源 / 格式），再记文字撤销快照，撤销 / 重做拿到的 after 才是带链接的
      if (target) { try { syncRichNodeData(target); } catch { /* ignore */ } }
      const pend = pendingTextEdit && target && pendingTextEdit.nodeId === target.id ? pendingTextEdit : null;
      pendingTextEdit = null;
      if (target?.id && String(target.topic ?? '') !== String(op.origin ?? '')) {
        const origin = String(op.origin ?? '');
        const before = pend?.before && pend.before.topic === origin ? pend.before : { topic: origin };
        pushTextUndo({ mapId: pend?.mapId || state.currentMapId, nodeId: target.id, before, after: nodeTextSnapshot(target) });
      }
    }
    scheduleApply();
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
      state.selectionAt = Date.now();
      renderInspector();
    }
    scheduleApply();
    syncImageResizer();
    try { syncMultiSelectBar(); } catch { /* ignore */ }
    broadcastSwapView();
  });
  mind.bus.addListener('unselectNodes', () => {
    try { syncMultiSelectBar(); } catch { /* ignore */ }
  });
  const err = await mind.init(data);
  if (err) throw err;
  try {
    // 右键「摘要」用不到：直接移除该菜单项（不显示、不占位）
    els.map.querySelectorAll('#cm-summary').forEach((el) => el.remove());
    // 「专注 / 取消专注」标上快捷键 H（与键盘 H 同步），点击走应用逻辑（提示 / 节点增强刷新 / 退出后居中）
    for (const id of ['cm-fucus', 'cm-unfucus']) {
      const li = els.map.querySelector('#' + id);
      const keyEl = li?.querySelector('span:last-child');
      if (keyEl) { keyEl.className = 'key'; keyEl.textContent = 'H'; }
    }
    const cmFocus = els.map.querySelector('#cm-fucus');
    const cmUnfocus = els.map.querySelector('#cm-unfucus');
    if (cmFocus) {
      cmFocus.onclick = (ev) => {
        ev?.preventDefault?.();
        ev?.stopPropagation?.();
        closeMindMenu();
        if (!mind?.isFocusMode) toggleMindFocusMode();
      };
    }
    if (cmUnfocus) {
      cmUnfocus.onclick = (ev) => {
        ev?.preventDefault?.();
        ev?.stopPropagation?.();
        closeMindMenu();
        if (mind?.isFocusMode) toggleMindFocusMode();
      };
    }
  } catch { /* ignore */ }
  // XMind 式连线：节点右侧中点 → 子节点左侧中点（库默认是底部出线 / 二次曲线，改成横向平滑曲线）
  installXmindLines(mind);
  try { mind.scaleFit(); } catch { /* ignore */ }
  await nextFrame();
  applyNodeEnhancements();
  // 超大图使用了保底缩放：图片解码 / 排版稳定前根节点会被挤偏，期间由尺寸监听继续校正居中，用户一操作就停
  state.rootCenterPending = mind.scaleVal <= MIN_FIT_SCALE + 1e-6;
  // 折叠/展开、拖拽、自动布局等导致节点 DOM 被库重建时，自动重新套用富文本与媒体
  if (richObserver) richObserver.disconnect();
  richObserver = new MutationObserver(() => {
    if (state.applying) return;
    scheduleApply();
  });
  richObserver.observe(els.map, { childList: true, subtree: true });
}

function serializeCurrentData() {
  if (!mind) return { nodeData: { id: 'root', topic: '空' } };
  // 直接遍历内存里的活树（focus 模式下用完整备份树），不再调用 mind.getData()（它会 JSON.stringify 整棵树再 parse 回来，大图每次保存白花几百 ms）
  const rawRoot = mind.isFocusMode ? mind.nodeDataBackup : mind.nodeData;
  const KEEP = ['style', 'tags', 'aliases', 'icons', 'hyperLink', 'expanded', 'image', 'branchColor', 'dangerouslySetInnerHTML', 'note', 'metadata', 'direction', 'rich', 'media', 'mark', 'study', 'priority', 'iconTags'];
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
  const data = { nodeData: cleanNode(rawRoot), direction: 1 };
  if (Array.isArray(mind.arrows) && mind.arrows.length) data.arrows = mind.arrows;
  if (Array.isArray(mind.summaries) && mind.summaries.length) data.summaries = mind.summaries;
  return data;
}

/** 在内存活树里找从根到目标节点的路径（返回节点对象数组；找不到返回 null） */
function findNodePathInData(root, targetId) {
  if (!root || !targetId) return null;
  const stack = [];
  const dfs = (node) => {
    if (!node) return false;
    stack.push(node);
    if (String(node.id) === String(targetId)) return true;
    for (const c of node.children || []) {
      if (dfs(c)) return true;
    }
    stack.pop();
    return false;
  };
  return dfs(root) ? stack.slice() : null;
}

/** 同图跳转的快速路径：沿路径逐级展开折叠分支（MindElixir 增量 append 子树），不整图重挂 */
function revealNodeInPlace(nodeId) {
  if (!mind?.nodeData || mind.isFocusMode) return null;
  let el = findNodeElement(nodeId);
  if (el) return el;
  const path = findNodePathInData(mind.nodeData, nodeId);
  if (!path || path.length < 2) return null;
  const prevSilent = state.silent;
  state.silent = true;
  try {
    for (let i = 0; i < path.length - 1; i++) {
      const anc = path[i];
      const ae = findNodeElement(anc.id);
      if (!ae) return null;
      // 根节点始终展开（.me-root 包裹、下面直接 .me-main 分支，没有 .me-parent / .me-children 结构）；其余祖先看包裹层里有没有 .me-children
      const isRootNode = Boolean(ae.closest('.me-root'));
      if (!isRootNode) {
        const wrap = ae.closest('.me-parent')?.parentElement;
        const hasChildrenDom = Boolean(wrap?.querySelector(':scope > .me-children'));
        if (!hasChildrenDom) {
          // expandNode 只对 expanded===false 的节点动作；万一数据里 expanded 缺省但 DOM 没渲染子节点，先标 false 让库真正重建
          if (anc.expanded !== false) anc.expanded = false;
          try { mind.expandNode(ae, true, { silent: true }); } catch { return null; }
        }
      }
      if (anc.expanded !== true) anc.expanded = true;
    }
  } finally {
    state.silent = prevSilent;
  }
  try { applyNodeEnhancements(); } catch { /* ignore */ }
  return findNodeElement(nodeId);
}

function walkData(node, fn, depth = 0) {
  if (!node) return;
  fn(node, depth);
  for (const child of node.children || []) walkData(child, fn, depth + 1);
}

function findInData(node, id) {
  let found = null;
  walkData(node, (n) => {
    if (!found && n.id === id) found = n;
  });
  return found;
}

function refreshWithData(data, selectedId) {
  if (!mind) return;
  state.silent = true;
  try {
    mind.refresh(data);
  } catch (err) {
    console.warn('[mindlink] 刷新折叠状态失败', err);
  } finally {
    state.silent = false;
  }
  if (selectedId) {
    const el = findNodeElement(selectedId);
    if (el) {
      state.selectedNodeId = selectedId;
      try { mind.selectNode(el); } catch { /* ignore */ }
    }
  }
  applyNodeEnhancements();
  renderInspector();
  scheduleSave();
}

function getSelectedNodeObj() {
  if (!state.selectedNodeId) return null;
  const el = findNodeElement(state.selectedNodeId);
  return el?.nodeObj || null;
}

// 折叠 / 展开四个命令：选中分支的细分主题（局部），以及全图所有次级分支（全局）
function changeSubtreeExpanded(collapse) {
  const node = getSelectedNodeObj();
  if (!node) {
    toast('请先选中一个节点');
    return;
  }
  if (!node.children?.length) {
    toast('这个节点没有子主题');
    return;
  }
  const data = serializeCurrentData();
  const target = findInData(data.nodeData, state.selectedNodeId);
  if (!target) return;
  walkData(target, (n) => {
    if (!n.children?.length) return;
    if (collapse) n.expanded = false;
    else delete n.expanded;
  });
  refreshWithData(data, state.selectedNodeId);
  toast(collapse ? '已折叠细分主题' : '已展开细分主题');
}

function collapseSubtree() { changeSubtreeExpanded(true); }
function expandSubtree() { changeSubtreeExpanded(false); }

function changeAllSecondaryExpanded(collapse) {
  if (!mind) return;
  const data = serializeCurrentData();
  walkData(data.nodeData, (n, depth) => {
    if (!n.children?.length) return;
    if (collapse) {
      if (depth === 0) delete n.expanded; // 根保持展开，只露出第一层分支
      else n.expanded = false;
    } else {
      delete n.expanded;
    }
  });
  refreshWithData(data, state.selectedNodeId);
  toast(collapse ? '已折叠所有次级分支（只保留第一层）' : '已展开所有分支');
}

function collapseAllSecondary() { changeAllSecondaryExpanded(true); }
function expandAllSecondary() { changeAllSecondaryExpanded(false); }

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

// ---------------- 大图读取缓存（文本级） ----------------
// 频繁在两张图之间来回跳（如「梳理」↔「全览」）：缓存上次拿到的原始 JSON 文本，
// 再次打开时只需 JSON.parse（几十 ms），不用重新下载 / gzip 解压 20MB 响应；内容一变立即失效。
const MAP_TEXT_CACHE = new Map(); // mapId -> { updatedAt, text }
const MAP_TEXT_CACHE_MAX_CHARS = 48_000_000;
let mapTextCacheChars = 0;
function mapTextCacheClear() { MAP_TEXT_CACHE.clear(); mapTextCacheChars = 0; }
function invalidateMapTextCache(mapId) {
  const hit = MAP_TEXT_CACHE.get(mapId);
  if (!hit) return;
  mapTextCacheChars = Math.max(0, mapTextCacheChars - hit.text.length);
  MAP_TEXT_CACHE.delete(mapId);
}
function storeMapTextCache(mapId, rec, text) {
  if (!rec?.updatedAt || typeof text !== 'string' || text.length > 32_000_000) return;
  invalidateMapTextCache(mapId);
  if (mapTextCacheChars + text.length > MAP_TEXT_CACHE_MAX_CHARS) {
    // 先丢最旧的，直到腾出空间
    for (const k of [...MAP_TEXT_CACHE.keys()]) {
      if (mapTextCacheChars + text.length <= MAP_TEXT_CACHE_MAX_CHARS) break;
      invalidateMapTextCache(k);
    }
  }
  if (mapTextCacheChars + text.length > MAP_TEXT_CACHE_MAX_CHARS) return;
  MAP_TEXT_CACHE.set(mapId, { updatedAt: rec.updatedAt, text });
  mapTextCacheChars += text.length;
}
async function fetchMapRecord(mapId, { force = false } = {}) {
  if (!force) {
    const hit = MAP_TEXT_CACHE.get(mapId);
    const latest = state.maps?.find?.((m) => m.id === mapId)?.updatedAt || '';
    if (hit && latest && hit.updatedAt === latest) {
      try { return JSON.parse(hit.text); } catch { invalidateMapTextCache(mapId); }
    }
  }
  const res = await fetch(`/api/maps/${mapId}`, { headers: { 'X-MindLink-Client': CLIENT_ID }, cache: 'no-store' });
  if (!res.ok) {
    let message = `请求失败 (${res.status})`;
    try { const data = await res.json(); if (data?.error) message = data.error; } catch { /* ignore */ }
    const error = new Error(message);
    error.status = res.status;
    throw error;
  }
  const text = await res.text();
  let rec;
  try { rec = JSON.parse(text); } catch { throw new Error('读取知识图谱失败：返回内容不是有效 JSON'); }
  storeMapTextCache(mapId, rec, text);
  return rec;
}

// ---------------- 打开 / 跳转 / 历史 ----------------
async function openMap(mapId, { nodeId = null, pushHistory = true, focus = false, syncLibFolder = true, fromMapId = null, hitTerms = null, restoreView = true } = {}) {
  try {
    const flushed = await flushSave();
    if (!flushed.ok) {
      if (isRetryableSaveError(flushed.err) && !state.saveLeaveArmed) {
        // 临时故障（网络 / 5xx / 磁盘短暂被占用）：自动重试很可能马上成功，先留在原文件，避免切走后未保存的修改丢失
        state.saveLeaveArmed = true;
        toast('当前文件的修改还没保存成功，已留在原文件（稍后会自动重试）。若确定放弃这次修改，请再点一次要打开的文件', 6000);
        return false;
      }
      // 非临时故障（4xx，重试无意义）或用户被提醒后再次切换：明确放弃未保存修改，并清掉脏标记 / 重试，避免旧修改被保存到新打开的文件里
      clearTimeout(state.saveTimer);
      clearSaveRetry();
      state.dirty = false;
      state.saveLeaveArmed = false;
      toast('原文件的修改未能保存，已放弃并继续打开所选文件', 3600);
    } else {
      state.saveLeaveArmed = false;
    }
    const rec = await fetchMapRecord(mapId);
    if (state.currentMapId !== rec.id) clearTextUndoHistory();
    clearSearchHitHighlight();
    state.currentMapId = rec.id;
    state.jumpFrom = fromMapId && fromMapId !== rec.id ? fromMapId : null;
    state.title = rec.title;
    state.links = rec.links || {};
    state.resolvedLinks = rec.resolvedLinks || {};
    state.incomingLinks = rec.incomingLinks || {};
    state.bookmarks = Array.isArray(rec.bookmarks) ? rec.bookmarks : [];
    state.bookmarkQuery = '';
    state.bookmarkEditingId = null;
    state.selectedNodeId = null;
    els.mapTitle.textContent = rec.title;
    updateDocumentTitle();
    els.emptyState.classList.add('hidden');
    if (syncLibFolder) {
      state.libFolder = rec.folder || '';
      state.libPageLimit = LIB_PAGE_SIZE;
    }
    if (state.libFilterText) { state.libFilterText = ''; if (els.libFilter) els.libFilter.value = ''; }
    renderMapList();

    const data = rec.data;
    // 无显式 nodeId 打开时：恢复这张图上次的阅读位置（节点 + 缩放 + 平移；设置 restoreView:false 可跳过）
    const restorePos = (!nodeId && restoreView) ? readPositionOf(rec.id) : null;
    const restoreNodeId = restorePos?.nodeId && nodeExistsInTree(data.nodeData, restorePos.nodeId) ? restorePos.nodeId : null;
    const targetNodeId = nodeId || restoreNodeId;
    if (targetNodeId) expandPath(data.nodeData, targetNodeId);
    state.restoringView = Boolean(restorePos);
    await mountMind(data);
    if (state.readingMode) { try { mind?.disableEdit?.(); } catch { /* ignore */ } }

    state.lastFocus = null;
    if (restorePos) applyReadPosition(restorePos, restoreNodeId);
    state.restoringView = false;
    if (targetNodeId) {
      await nextFrame();
      const el = findNodeElement(targetNodeId);
      if (el) {
        state.selectedNodeId = targetNodeId;
        if (restorePos) {
          // 恢复阅读位置：只选中节点，不聚焦 / 不滚动（保留恢复的缩放与平移）
          try { mind.clearSelection(); mind.selectNodes(el); } catch { try { mind.selectNode(el); } catch { /* ignore */ } }
        } else {
          mind.selectNode(el);
          if (focus) focusNodeElement(el, { silent: true });
          else mind.scrollIntoView(el, true);
        }
        el.classList.add('pulse');
        setTimeout(() => el.classList.remove('pulse'), 1800);
        renderInspector();
        if (Array.isArray(hitTerms) && hitTerms.length) applySearchHitHighlight(el, hitTerms, { scroll: true });
      } else {
        showInspectorEmpty();
      }
    } else {
      showInspectorEmpty();
    }
    if (pushHistory) pushHistoryEntry({ mapId: rec.id, nodeId: targetNodeId || null });
    updateNavButtons();
    setSaveStatus('已保存');
    // 停靠工作区联动：知识图谱标签标题、跟随当前文件的星空图谱面板、底部书签栏
    try { dock?.setTitle('map', state.title ? '知识图谱 · ' + state.title : '知识图谱'); } catch { /* ignore */ }
    syncDockedGraphs(rec.id, state.jumpFrom);
    renderBookmarks();
    try { syncMultiSelectBar(); } catch { /* ignore */ }
    broadcastSwapView();
    return true;
  } catch (err) {
    toast(err.message || '打开失败');
    return false;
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
  await openMap(entry.mapId, { nodeId: entry.nodeId, pushHistory: false, focus: Boolean(entry.nodeId) });
  updateNavButtons();
}

function syncHistoryCurrent() {
  if (state.histIndex >= 0 && state.history[state.histIndex]) {
    state.history[state.histIndex] = { mapId: state.currentMapId, nodeId: state.selectedNodeId || null };
  }
}

// 点击节点文字里的链接时，当前历史位置记为来源节点，后退才能回到出发点
function rememberHistoryNode(nodeId) {
  const entry = state.history[state.histIndex];
  if (entry && entry.mapId === state.currentMapId && nodeId) entry.nodeId = nodeId;
}

// 链接跳转：无论同图还是跨图，都自动聚焦目标节点（居中 + 放大，等价按一次 F）
function ensureNodeInView(el) {
  if (!el || !mind) return;
  const mr = els.map.getBoundingClientRect();
  const r = el.getBoundingClientRect();
  const pad = 16;
  const inside = r.right > mr.left + pad && r.left < mr.right - pad && r.bottom > mr.top + pad && r.top < mr.bottom - pad;
  if (!inside) {
    try { mind.scrollIntoView(el, true); } catch { /* ignore */ }
  }
}

async function jumpTo(mapId, nodeId, opts = {}) {
  if (!mapId || !nodeId) return false;
  const hitTerms = Array.isArray(opts?.hitTerms) ? opts.hitTerms : null;
  syncHistoryCurrent();
  if (mapId !== state.currentMapId) {
    const ok = await openMap(mapId, { nodeId, pushHistory: true, focus: true, fromMapId: state.currentMapId, hitTerms });
    return ok !== false;
  }
  clearSearchHitHighlight();
  // 同一张图：目标可能在折叠的分支里 → 先沿路径增量展开（快，不重建整图）；失败再退回整图重挂
  let el = revealNodeInPlace(nodeId);
  if (!el) {
    const data = serializeCurrentData();
    expandPath(data.nodeData, nodeId);
    try { await mountMind(data); } catch (err) { console.warn('[weave] 展开后重新挂载失败', err); }
    await nextFrame();
    el = findNodeElement(nodeId);
    if (!el) { await nextFrame(); el = findNodeElement(nodeId); }
  }
  if (!el) {
    toast('未找到目标节点（可能在折叠分支里且未成功展开，请重试一次）', 3400);
    return false;
  }
  state.selectedNodeId = nodeId;
  try { mind.selectNode(el); } catch { /* ignore */ }
  focusNodeElement(el, { silent: true });
  await nextFrame();
  ensureNodeInView(el);
  el.classList.add('pulse');
  setTimeout(() => el.classList.remove('pulse'), 1800);
  renderInspector();
  if (hitTerms?.length) applySearchHitHighlight(el, hitTerms, { scroll: true });
  pushHistoryEntry({ mapId, nodeId });
  syncImageResizer();
  return true;
}

// ---------------- 搜索命中定位：跳转后在节点正文里高亮命中的词，并把第一处滚到视口中央 ----------------
// 用 CSS Custom Highlight API（不改节点 DOM，不与富文本 / 行内链接 / 观察器打架）；不支持时退化为只在右侧备注定位。
let searchHitHighlightTimer = 0;
function clearSearchHitHighlight() {
  clearTimeout(searchHitHighlightTimer);
  try { window.CSS?.highlights?.delete('weave-search-hit'); } catch { /* ignore */ }
}
function highlightTermsOf(q) {
  const raw = String(q || '').trim();
  if (!raw) return [];
  const out = [];
  const re = /"([^"]+)"|(\S+)/g;
  let m;
  while ((m = re.exec(raw))) {
    let t = m[1] || m[2] || '';
    if (!m[1]) {
      if (/^(OR|AND)$/i.test(t)) continue;
      if (t.startsWith('-')) continue;
      if (/^[a-z]+:/i.test(t)) t = t.replace(/^[a-z]+:/i, '');
    }
    t = t.trim();
    if (t) out.push(t);
  }
  return [...new Set(out)].slice(0, 8);
}
function noteHitScroll(node, terms) {
  if (!node || !els.nodeNote) return;
  const note = String(node.note || '');
  if (!note) return;
  const lower = note.toLowerCase();
  let idx = -1;
  for (const t of terms) {
    const i = lower.indexOf(String(t).toLowerCase());
    if (i >= 0 && (idx < 0 || i < idx)) idx = i;
  }
  if (idx < 0) return;
  // 估算命中所在行，把右侧备注框滚到那行附近（不夺焦点）
  const line = note.slice(0, idx).split('\n').length - 1;
  const lh = parseFloat(getComputedStyle(els.nodeNote).lineHeight) || 20;
  const target = Math.max(0, line * lh - els.nodeNote.clientHeight / 2 + lh);
  try { els.nodeNote.scrollTop = target; } catch { /* ignore */ }
}
function applySearchHitHighlight(el, terms, { scroll = true } = {}) {
  clearSearchHitHighlight();
  if (!el) return;
  const list = [...new Set((Array.isArray(terms) ? terms : []).map((t) => String(t || '').trim().toLowerCase()).filter(Boolean))];
  if (!list.length) return;
  const node = el.nodeObj;
  noteHitScroll(node, list);
  const textEl = el.querySelector(':scope > .text') || el;
  const ranges = [];
  const walker = document.createTreeWalker(textEl, NodeFilter.SHOW_TEXT);
  let firstRange = null;
  let n;
  while ((n = walker.nextNode())) {
    const str = n.nodeValue || '';
    const lower = str.toLowerCase();
    for (const term of list) {
      let from = 0;
      while (term) {
        const i = lower.indexOf(term, from);
        if (i < 0) break;
        const range = document.createRange();
        range.setStart(n, i);
        range.setEnd(n, i + term.length);
        ranges.push(range);
        if (!firstRange) firstRange = range;
        from = i + term.length;
      }
    }
  }
  if (!ranges.length) return;
  try {
    if (window.CSS && CSS.highlights && typeof Highlight === 'function') {
      const hl = new Highlight();
      for (const r of ranges) hl.add(r);
      CSS.highlights.set('weave-search-hit', hl);
    }
  } catch { /* ignore */ }
  if (scroll && firstRange) {
    requestAnimationFrame(() => {
      try {
        // 前面的 focus / scrollIntoView 可能正在做 0.3s transform 过渡（库会临时设 style.transition='transform 0.3s'）：
        // 过渡中 getBoundingClientRect 还是旧位置、readCanvasView 却是目标 transform，直接算 dx/dy 会算错并被过渡带到错误位置。
        // 先关掉过渡让画面立刻落到当前目标位置，再按实际几何精确居中到第一处命中。
        const c = getMapTransformEl();
        if (c?.style) { c.style.transition = 'none'; void c.offsetWidth; }
        const rect = firstRange.getBoundingClientRect();
        const box = els.map.getBoundingClientRect();
        if (!rect.width || !box.width) return;
        const tr = readCanvasView();
        const dx = box.left + box.width / 2 - (rect.left + rect.width / 2);
        const dy = box.top + box.height * 0.42 - (rect.top + rect.height / 2);
        applyCanvasView((tr.x || 0) + dx, (tr.y || 0) + dy, mind?.scaleVal || tr.scale || 1);
      } catch { /* ignore */ }
    });
  }
  clearTimeout(searchHitHighlightTimer);
  searchHitHighlightTimer = setTimeout(clearSearchHitHighlight, 9000);
}

// ---------------- 上次阅读位置（每张知识图谱记住上次选中节点 + 缩放 + 平移；无打开参数时恢复） ----------------
const READ_POS_KEY = 'weave.readPositions.v1';
const READ_POS_MAX = 200;
let readPosTimer = 0;
function loadReadPositions() {
  try {
    const o = JSON.parse(localStorage.getItem(READ_POS_KEY) || '{}');
    return o && typeof o === 'object' && !Array.isArray(o) ? o : {};
  } catch { return {}; }
}
function readPositionOf(mapId) {
  if (!mapId) return null;
  const p = loadReadPositions()[mapId];
  if (!p || typeof p !== 'object') return null;
  const scale = Number(p.scale);
  if (!Number.isFinite(scale) || scale <= 0) return null;
  return {
    nodeId: typeof p.nodeId === 'string' && p.nodeId ? p.nodeId : null,
    scale,
    x: Number(p.x),
    y: Number(p.y),
    at: Number(p.at) || 0,
  };
}
function nodeExistsInTree(root, id) {
  if (!root || !id) return false;
  const stack = [root];
  while (stack.length) {
    const n = stack.pop();
    if (!n) continue;
    if (String(n.id) === String(id)) return true;
    for (const c of n.children || []) stack.push(c);
  }
  return false;
}
function applyReadPosition(pos, nodeId = null) {
  if (!pos || !mind) return false;
  const lo = Number(mind.scaleMin) || 0.3;
  const hi = Number(mind.scaleMax) || 2.4;
  const scale = Math.min(hi, Math.max(lo, Number(pos.scale) || 1));
  const x = Number(pos.x);
  const y = Number(pos.y);
  state.autoFitView = false; // 恢复的视图是用户的阅读位置：不要让停靠面板 / 视口尺寸回调再自动 fit 覆盖
  state.rootCenterPending = false;
  if (Number.isFinite(x) && Number.isFinite(y)) {
    applyCanvasView(x, y, scale);
  } else {
    try { mind.scale(scale); } catch { /* ignore */ }
    if (nodeId) {
      const el = findNodeElement(nodeId);
      if (el) { try { mind.scrollIntoView(el, true); } catch { /* ignore */ } }
    }
  }
  try { mind.bus.fire('scale', scale); } catch { /* ignore */ }
  return true;
}
function flushReadPosSave() {
  clearTimeout(readPosTimer);
  readPosTimer = 0;
  if (state.restoringView || !state.currentMapId || !mind) return;
  try {
    const mapId = state.currentMapId;
    const tr = readCanvasView();
    const scale = Number(tr.scale || mind.scaleVal || 1);
    if (!Number.isFinite(scale) || scale <= 0) return;
    const sel = state.selectedNodeId && findNodeElement(state.selectedNodeId) ? state.selectedNodeId : null;
    const all = loadReadPositions();
    all[mapId] = {
      nodeId: sel,
      scale: Number(scale.toFixed(4)),
      x: Math.round(Number(tr.x) || 0),
      y: Math.round(Number(tr.y) || 0),
      at: Date.now(),
    };
    const ids = Object.keys(all);
    if (ids.length > READ_POS_MAX) {
      ids.sort((a, b) => (Number(all[a]?.at) || 0) - (Number(all[b]?.at) || 0));
      for (const id of ids.slice(0, ids.length - READ_POS_MAX)) delete all[id];
    }
    localStorage.setItem(READ_POS_KEY, JSON.stringify(all));
  } catch { /* ignore */ }
}
function scheduleReadPosSave() {
  if (state.restoringView || !state.currentMapId || !mind) return;
  clearTimeout(readPosTimer);
  readPosTimer = setTimeout(flushReadPosSave, 700);
}
function setupReadPositionTracking() {
  document.addEventListener('pointerup', () => scheduleReadPosSave(), true);
  document.addEventListener('wheel', () => scheduleReadPosSave(), { passive: true, capture: true });
  document.addEventListener('visibilitychange', () => { if (document.hidden) flushReadPosSave(); });
  window.addEventListener('pagehide', flushReadPosSave);
  window.addEventListener('beforeunload', flushReadPosSave);
}

// 聚焦：把某个节点放大到「看得清」的尺度并居中（参考窗口默认用它；主窗口按 F 触发）
function computeFocusScale(el) {
  if (!mind || !el) return 1;
  const box = els.map.getBoundingClientRect();
  const cur = mind.scaleVal || 1;
  const r = el.getBoundingClientRect();
  const naturalW = Math.max(90, r.width / cur);
  const naturalH = Math.max(36, r.height / cur);
  const padX = 110;
  const padY = 110;
  const fit = Math.min((box.width - padX) / naturalW, (box.height - padY) / naturalH);
  const lo = IS_REF ? 0.95 : 0.85;
  const hi = 1.5;
  return Math.min(hi, Math.max(lo, fit));
}

function focusNodeElement(el, { silent = false, toggle = false } = {}) {
  if (!mind || !el?.nodeObj) return false;
  const cur = mind.scaleVal || 1;
  const target = computeFocusScale(el);
  // 再按一次 F：已经聚焦在这个节点上时切回整体视图
  if (toggle && state.lastFocus && state.lastFocus.nodeId === el.nodeObj.id && Math.abs(cur - state.lastFocus.scale) < 0.03) {
    try { mind.scaleFit(); } catch { /* ignore */ }
    state.lastFocus = null;
    if (!silent) toast('已回到整体视图');
    return true;
  }
  try { mind.scale(target); } catch { /* ignore */ }
  try { mind.scrollIntoView(el, true); } catch { /* ignore */ }
  state.lastFocus = { nodeId: el.nodeObj.id, scale: target };
  if (!silent) toast(`已聚焦到选中节点（${Math.round(target * 100)}%）· 再按 F 回到整体`);
  return true;
}

function focusSelectedPart() {
  if (!state.currentMapId) {
    toast('先打开一份 Weave，再按 F 聚焦');
    return;
  }
  const el = state.selectedNodeId ? findNodeElement(state.selectedNodeId) : null;
  if (!el) {
    toast('先选中一个节点，再按 F 聚焦');
    return;
  }
  // 若节点在折叠的分支里（理论上选中即在视野内），直接聚焦
  focusNodeElement(el, { toggle: true });
}

// 记住进入专注前聚焦的节点：退出专注后回到它并居中显示
let focusReturnNodeId = null;

/** 把某个节点移到画布正中间（不改缩放；临时关闭过渡，避免和节点尺寸变化打架而飞偏） */
function centerNodeInViewport(nodeId, { pulse = false } = {}) {
  if (!mind || !nodeId) return false;
  const el = findNodeElement(nodeId);
  if (!el) return false;
  const transformEl = getMapTransformEl();
  if (transformEl) transformEl.style.transition = 'none';
  const canvas = els.map.getBoundingClientRect();
  const r = el.getBoundingClientRect();
  if (!canvas.width || !canvas.height || !r.width) return false;
  const tr = readCanvasView();
  const dx = canvas.left + canvas.width / 2 - (r.left + r.width / 2);
  const dy = canvas.top + canvas.height / 2 - (r.top + r.height / 2);
  applyCanvasView((tr.x || 0) + dx, (tr.y || 0) + dy, mind.scaleVal || tr.scale || 1);
  if (pulse) {
    el.classList.add('pulse');
    setTimeout(() => { try { el.classList.remove('pulse'); } catch { /* ignore */ } }, 1500);
  }
  return true;
}

/** H 键：专注 / 取消专注（MindElixir 专注模式：只显示当前选中节点和它的子节点；再按 H 或 Esc 退出） */
function toggleMindFocusMode() {
  if (!mind) return;
  if (mind.isFocusMode) {
    const anchorId = focusReturnNodeId || state.selectedNodeId;
    focusReturnNodeId = null;
    const transformEl = getMapTransformEl();
    if (transformEl) transformEl.style.transition = 'none';
    try { mind.cancelFocus(); } catch (err) { console.warn('[weave] 取消专注失败', err); }
    // cancelFocus 内部会调 scrollIntoView 并写回 0.3s 过渡：立刻清掉，待节点增强套用完再精确居中
    if (transformEl) transformEl.style.transition = 'none';
    state.lastFocus = null;
    try { applyNodeEnhancements(); syncImageResizer(); } catch { /* ignore */ }
    if (anchorId) {
      const el = findNodeElement(anchorId);
      if (el) {
        state.selectedNodeId = anchorId;
        try { mind.selectNode(el, false); } catch { /* ignore */ }
        renderInspector();
      }
    }
    if (transformEl) transformEl.style.transition = 'none';
    nextFrame().then(() => {
      if (!mind || mind.isFocusMode) return;
      if (transformEl) transformEl.style.transition = 'none';
      // 节点增强（图片 / 视频 / 富文本大小）会改变布局：套用后再居中一次，保证退出专注时回到原节点中间
      try { applyNodeEnhancements(); syncImageResizer(); } catch { /* ignore */ }
      if (anchorId) centerNodeInViewport(anchorId, { pulse: true });
    });
    toast('已取消专注：恢复显示全部节点，并回到刚才专注的节点', 2400);
    return;
  }
  const el = state.selectedNodeId ? findNodeElement(state.selectedNodeId) : null;
  if (!el?.nodeObj) {
    toast('先选中一个节点，再按 H 专注（只显示这个节点和它的子节点）', 2800);
    return;
  }
  if (!el.nodeObj.parent) {
    toast('根节点就是整张图谱，先选中一个子节点再按 H 专注', 2800);
    return;
  }
  const topic = String(el.nodeObj.topic || '未命名').slice(0, 18);
  focusReturnNodeId = el.nodeObj.id;
  try { mind.focusNode(el); } catch (err) { focusReturnNodeId = null; toast('专注失败：' + (err?.message || err), 2800); return; }
  setTimeout(() => { try { applyNodeEnhancements(); syncImageResizer(); } catch { /* ignore */ } }, 40);
  toast(`已专注「${topic}」：只显示这个节点和它的子节点（再按 H 或 Esc 取消专注）`, 3000);
}

// ---------------- 保存 ----------------
let saveQueue = Promise.resolve(); // 串行化保存请求：同一时间只允许一个 PUT 在飞
let saveInFlight = 0;

const SAVE_RETRY_BASE_MS = 2000;
const SAVE_RETRY_MAX_MS = 15000;

/** 只有临时类故障才自动重试：网络中断 / 服务未响应（无 status）、5xx、408、429；4xx 重试无意义 */
function isRetryableSaveError(err) {
  const status = Number(err?.status) || 0;
  return !status || status >= 500 || status === 408 || status === 429;
}

function clearSaveRetry() {
  clearTimeout(state.saveRetryTimer);
  state.saveRetryTimer = null;
  state.saveRetryCount = 0;
  state.saveRetryMapId = null;
}

function scheduleSaveRetry(mapId) {
  if (state.saveRetryTimer) return;
  const delay = Math.min(SAVE_RETRY_MAX_MS, SAVE_RETRY_BASE_MS * 2 ** state.saveRetryCount);
  state.saveRetryCount += 1;
  state.saveRetryMapId = mapId;
  state.saveRetryTimer = setTimeout(() => {
    state.saveRetryTimer = null;
    if (!state.dirty || !state.currentMapId || !mind) return;
    if (state.currentMapId !== state.saveRetryMapId) { clearSaveRetry(); return; } // 已切到别的图：旧图不再重试
    if (editingTextNow()) { scheduleSaveRetry(mapId); return; } // 正在输入文字：不打断，稍后再试
    saveNow().catch(() => { /* 状态栏已显示「保存失败，稍后自动重试…」，失败会再次排期 */ });
  }, delay);
}

function scheduleSave() {
  state.dirty = true;
  setSaveStatus('未保存…');
  clearTimeout(state.saveTimer);
  state.saveTimer = setTimeout(() => {
    saveNow().catch((err) => toast('保存失败：' + err.message + (isRetryableSaveError(err) ? '（稍后自动重试）' : '')));
  }, 500);
}

/**
 * 落盘当前窗口的未保存修改。返回 { ok, err? }：
 * ok=false 表示当前文件有修改没能保存成功（调用方据此决定是否继续切图 / 刷新），err 用于区分临时故障与 4xx。
 */
async function flushSave() {
  clearTimeout(state.saveTimer);
  const failuresBefore = state.saveFailures;
  if (state.dirty) {
    try {
      await saveNow();
    } catch (err) {
      toast('保存失败：' + err.message);
      return { ok: false, err };
    }
  } else {
    // 没有本地脏数据，但可能还有一个保存请求在飞：等它落盘再继续（切图 / 刷新链接前必须读到最新内容）
    await saveQueue;
  }
  // 在飞保存刚失败时 catch 会把 dirty 重新置回 true（并计数）→ 同样按失败返回
  if (state.dirty && state.saveFailures > failuresBefore) return { ok: false, err: state.lastSaveError || new Error('保存失败') };
  return { ok: true };
}

function saveNow() {
  if (!state.currentMapId || !mind) return Promise.resolve(null);
  clearTimeout(state.saveTimer);
  const mapId = state.currentMapId;
  // 后到的保存等前一个结束再按最新内容写，避免「防抖 / Ctrl+S / 切图」同时触发时旧响应后到覆盖新状态
  const run = saveQueue.then(() => doSaveNow(mapId), () => doSaveNow(mapId));
  saveQueue = run.then(() => {}, () => {});
  return run;
}

/** 关闭 / 刷新窗口前：还有没落盘的修改（防抖等待中 / 保存失败等待重试 / 请求在飞）时先确认，避免白改 */
function setupUnsavedGuard() {
  if (IS_EMBED) return; // 停靠面板 iframe 不单独拦截（主窗口保存状态自己负责）
  window.addEventListener('beforeunload', (e) => {
    if (!state.dirty && saveInFlight === 0) return;
    e.preventDefault();
    e.returnValue = ''; // Chrome / Edge 需要设置 returnValue 才会弹出「离开此页？」确认；Electron 由主进程弹原生对话框
  });
}

async function doSaveNow(mapId) {
  if (!mind || state.currentMapId !== mapId) return null;
  captureAllVideoPlayback();
  state.dirty = false;
  saveInFlight += 1;
  setSaveStatus('保存中…');
  try {
    const payload = { title: state.title, data: serializeCurrentData(), links: state.links, bookmarks: state.bookmarks || [] };
    // 请求头 X-Weave-Slim：只返回链接 / 节点数等元信息（保持 URL 仍为 /api/maps/:id 不变），服务端不用把整棵大图再克隆 + 序列化发回来（省 20MB 传输与 200ms+）
    const saved = await api(`/api/maps/${mapId}`, { ...jsonOptions('PUT', payload), headers: { 'Content-Type': 'application/json', 'X-Weave-Slim': '1' } });
    const recovered = state.saveRetryCount > 0 && state.saveRetryMapId === mapId;
    clearSaveRetry();
    state.lastSaveError = null;
    state.saveLeaveArmed = false;
    if (state.currentMapId === mapId) {
      state.links = saved.links || {};
      state.resolvedLinks = saved.resolvedLinks || {};
      state.incomingLinks = saved.incomingLinks || {};
    }
    invalidateMapTextCache(saved.id);
    const summary = {
      id: saved.id, title: saved.title, folder: saved.folder || '', fileName: saved.fileName,
      createdAt: saved.createdAt, updatedAt: saved.updatedAt, nodeCount: saved.nodeCount,
    };
    state.maps = state.maps.map((m) => (m.id === saved.id ? summary : m));
    renderMapList();
    // 本次 PUT 落盘的是发请求那一刻的内容：若保存期间用户又改了（dirty 被 scheduleSave 重新置回 true），
    // 这条「已保存」确认就比本地内容旧了——不能显示「已保存」/ 不能弹「已重新保存成功」，保持「未保存…」等下一轮保存确认
    // （旧确认不得给新改动背书；否则用户看着「已保存 14:32」关窗，而 14:32 之后那次改动其实还没写盘）
    const editedDuringSave = state.currentMapId === mapId && state.dirty;
    if (editedDuringSave) {
      setSaveStatus('未保存…');
    } else {
      const t = new Date();
      const hh = String(t.getHours()).padStart(2, '0');
      const mm = String(t.getMinutes()).padStart(2, '0');
      const ss = String(t.getSeconds()).padStart(2, '0');
      setSaveStatus(`已保存 ${hh}:${mm}:${ss}`);
      if (recovered) toast('已自动重新保存成功（之前保存失败的内容已落盘）', 2800);
    }
    if (state.pendingExternalMapId === state.currentMapId) setTimeout(() => { applyPendingExternal(); }, 30);
    // 同时用 BroadcastChannel 通知同浏览器的其它窗口（与 SSE 互为兜底，响应更快）
    try {
      windowChannel?.postMessage({ type: 'map-updated', mapId: saved.id, updatedAt: saved.updatedAt, title: saved.title, source: CLIENT_ID });
    } catch { /* ignore */ }
    return saved;
  } catch (err) {
    if (state.currentMapId === mapId) {
      state.dirty = true;
      state.saveFailures += 1;
      state.lastSaveError = err;
      if (isRetryableSaveError(err)) {
        setSaveStatus('保存失败，稍后自动重试…');
        scheduleSaveRetry(mapId);
      } else {
        setSaveStatus('保存失败');
      }
    }
    throw err;
  } finally {
    saveInFlight = Math.max(0, saveInFlight - 1);
  }
}

// ---------------- 右侧面板 ----------------
function showInspectorEmpty() {
  els.inspectorBody.classList.add('hidden');
  els.inspectorEmpty.classList.remove('hidden');
}

function renderInspector() {
  scheduleReadPosSave(); // 选中节点变化后记录阅读位置（防抖）
  const nodeId = state.selectedNodeId;
  if (!nodeId || !mind) return showInspectorEmpty();
  const el = findNodeElement(nodeId);
  if (!el || !el.nodeObj) return showInspectorEmpty();
  const node = el.nodeObj;
  els.inspectorEmpty.classList.add('hidden');
  els.inspectorBody.classList.remove('hidden');
  els.nodeTopic.textContent = node.topic || '（空主题）';
  els.nodeNote.value = node.note || '';
  renderLabelEditor(node, 'tags');
  renderLabelEditor(node, 'aliases');
  renderBadgePanel(node);
  renderImageSection(node);
  renderMediaSection(node);
  renderOutLinks(nodeId);
  updateInspectorAddLinkButton();
  loadBacklinks(nodeId);
}

function renderImageSection(node) {
  els.nodeImageBox.innerHTML = '';
  const img = node?.image;
  if (img?.url) {
    const preview = document.createElement('img');
    preview.src = img.url;
    preview.alt = '节点图片';
    preview.draggable = false;
    preview.title = materialInteractionHint({ kind: 'image' }) + ' · 右键：用系统默认程序打开 / 更多';
    preview.addEventListener('click', (e) => {
      if (state.editMode) {
        const el = findNodeElement(node.id);
        if (el) selectTpc(el);
        toast('编辑模式：请在画布上拖图片右下角的蓝色手柄调整大小', 2400);
        return;
      }
      clickNodeImageForZoom({ src: img.url, rect: preview.getBoundingClientRect(), caption: node.topic || '', shiftKey: e.shiftKey });
    });
    preview.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openImgMenu({ nodeId: node.id, src: img.url, caption: node.topic || '' }, e.clientX, e.clientY);
    });
    els.nodeImageBox.appendChild(preview);
    const isGif = /\.gif(\?|$)/i.test(img.url);
    const imgMeta = make('div', 'img-meta', `${img.width}×${img.height}${isGif ? ' · GIF' : ''}`);
    imgMeta.dataset.tip = '已嵌入节点图片 · 单击：原位放大 · Shift+单击：用系统默认程序打开 · 右键：更多';
    els.nodeImageBox.appendChild(imgMeta);
    els.btnRemoveImage.classList.remove('hidden');
  } else {
    els.nodeImageBox.appendChild(make('div', 'img-empty', '还没有图片'));
    els.btnRemoveImage.classList.add('hidden');
  }
}

// ---------------- 视频 / 文档附件（右侧列表 + 节点内渲染） ----------------
// 资料标签 / 图标统一来自注册表（扩展新类型无需改这里）
function mediaLabel(item) {
  return item ? materialLabel(item) : '';
}

function mediaIcon(item) {
  return item ? materialIcon(item) : '📎';
}
const MATERIAL_WI = { '📝': 'md', '📄': 'txt', '📕': 'pdf', '📘': 'word', '🖼': 'image', '🎬': 'video', '🎵': 'audio', '▶': 'video', '📁': 'folder', '🔗': 'link', '📎': 'doc' };
function mediaWiName(item) { return MATERIAL_WI[mediaIcon(item)] || 'doc'; }
function mediaWiEl(item) {
  const el = make('span', 'media-wi');
  el.appendChild(wi(mediaWiName(item), 'no-mr'));
  return el;
}

function formatBytes(n) {
  if (!n) return '';
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  if (n < 1024 * 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' MB';
  return (n / 1024 / 1024 / 1024).toFixed(2) + ' GB';
}

// ---------------- 资源复制 / 粘贴（单个图片 / 视频 / 音频 / 文档 / 文件夹 / 网页链接 / 视频链接：复制后粘贴到别的节点，共用同一份文件） ----------------
const RES_CLIP_KEY = 'weave.resourceClipboard.v1';
let resClipMem = null;
/** 复制资源时只带「资源本身」字段：不带视频书签 / 旧版区域标签等属于原节点的学习记录；片段视频保留 clip / 封面 / 字幕 */
function resourceCopyPayload(item) {
  const norm = normalizeMaterialItem(item);
  if (!norm || !norm.url) return null;
  if (norm.kind === 'image') {
    const out = { kind: 'image', url: String(norm.url) };
    if (norm.name) out.name = String(norm.name).slice(0, 200);
    if (Number(norm.width) > 0) out.width = Math.round(Number(norm.width));
    if (Number(norm.height) > 0) out.height = Math.round(Number(norm.height));
    return out;
  }
  const out = { kind: norm.kind, url: String(norm.url) };
  for (const k of ['name', 'title', 'size', 'width', 'height', 'poster', 'provider']) {
    if (norm[k] !== undefined && norm[k] !== null && norm[k] !== '') out[k] = norm[k];
  }
  if (norm.clip && Number.isFinite(Number(norm.clip.start)) && Number.isFinite(Number(norm.clip.end))) {
    out.clip = { start: Number(norm.clip.start), end: Number(norm.clip.end) };
  }
  if (norm.subtitle?.url) out.subtitle = { url: norm.subtitle.url, name: norm.subtitle.name || '字幕' };
  return out;
}
function resourceClipboardLabel(item) {
  const title = materialTitle(item) || item?.title || item?.name || item?.url || '';
  return `${materialLabel(item) || '资源'}「${String(title).slice(0, 40)}」`;
}
/** 应用内资源剪贴板：localStorage 存一份（同源多个窗口共用），内存兜底 */
function readResourceClipboard() {
  let rec = null;
  try {
    const raw = localStorage.getItem(RES_CLIP_KEY);
    if (raw) rec = JSON.parse(raw);
  } catch { /* ignore */ }
  if (!rec?.item?.url || !rec.item.kind) rec = resClipMem;
  return rec?.item?.url ? rec : null;
}
function writeResourceClipboard(payload) {
  const token = 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const rec = { token, item: payload, at: Date.now() };
  resClipMem = rec;
  try { localStorage.setItem(RES_CLIP_KEY, JSON.stringify(rec)); } catch { /* ignore */ }
  return rec;
}
/** 把资源标记同步写进系统剪贴板（带行内标记，Ctrl+V 能识别）；失败 / 无权限时静默 —— 右键节点「粘贴资源」仍然可用 */
async function syncResourceToSystemClipboard(rec, payload) {
  try {
    const text = `Weave 资源：${materialTitle(payload) || payload.url}`;
    const holder = document.createElement('div');
    holder.textContent = text;
    const html = `<!-- weave-resource:${rec.token} -->${holder.innerHTML}`;
    if (!navigator.clipboard?.write || typeof ClipboardItem !== 'function') return;
    await Promise.race([
      navigator.clipboard.write([new ClipboardItem({
        'text/plain': new Blob([text], { type: 'text/plain' }),
        'text/html': new Blob([html], { type: 'text/html' }),
      })]),
      new Promise((resolve) => setTimeout(resolve, 800)),
    ]);
  } catch { /* 系统剪贴板不可用 / 被拒绝：忽略 */ }
}
/** 右键「复制资源」：记到应用剪贴板，并后台同步一份带标记的系统剪贴板（Ctrl+V 能认出是 Weave 资源） */
async function copyResourceToClipboard(item) {
  const payload = resourceCopyPayload(item);
  if (!payload) { toast('这个资源没有可复制的内容', 2600); return null; }
  const rec = writeResourceClipboard(payload);
  syncResourceToSystemClipboard(rec, payload);
  toast(`已复制${resourceClipboardLabel(payload)}：选中另一个节点按 Ctrl+V，或右键节点选「粘贴资源」`, 3800);
  return rec;
}
/** 从图片右键 ctx 推出可复制的图片资源（画布节点图片 / 右侧图片行 / 资料窗口大图） */
function resourceImageFromCtx(ctx) {
  let node = ctx?.nodeId ? findNodeElement(ctx.nodeId)?.nodeObj : null;
  let url = node?.image?.url || '';
  if (!url && ctx?.src) {
    const src = String(ctx.src);
    for (const tpc of els.map?.querySelectorAll('.me-tpc') || []) {
      const img = tpc.nodeObj?.image;
      if (img?.url && (img.url === src || src.endsWith(img.url))) { node = tpc.nodeObj; url = img.url; break; }
    }
    if (!url) {
      const rel = src.startsWith(location.origin) ? src.slice(location.origin.length) : src;
      if (rel.startsWith('/assets/')) url = rel;
    }
  }
  if (!url) return null;
  const out = { kind: 'image', url };
  if (node?.image?.name) out.name = node.image.name;
  if (Number(node?.image?.width) > 0) out.width = Number(node.image.width);
  if (Number(node?.image?.height) > 0) out.height = Number(node.image.height);
  return out;
}
function nodeHasResource(node, payload) {
  if (!node || !payload) return false;
  if (payload.kind === 'image') return Boolean(node.image?.url) && node.image.url === payload.url;
  const list = Array.isArray(node.media) ? node.media : [];
  return list.some((m) => m && m.kind === payload.kind && m.url === payload.url && (payload.kind !== 'video' || sameMediaClip(m, payload)));
}
/** 把应用剪贴板里的资源粘贴到指定节点（图片→节点图片；其余→追加到 media 列表，同一份文件不重复上传） */
async function pasteResourceToNode(nodeId, rec = readResourceClipboard()) {
  const payload = rec?.item?.url ? resourceCopyPayload(rec.item) : null;
  if (!payload) { toast('还没有复制资源：先在图片 / 视频 / 文档 / 文件夹 / 链接上右键「复制资源」', 3200); return false; }
  const el = nodeId ? findNodeElement(nodeId) : null;
  if (!el?.nodeObj) { toast('请先选中要粘贴资源的节点', 2600); return false; }
  if (nodeHasResource(el.nodeObj, payload)) {
    toast(`这个节点里已经有同一份${resourceClipboardLabel(payload)}了`, 2800);
    return false;
  }
  if (payload.kind === 'image') {
    const replaced = Boolean(el.nodeObj.image?.url);
    const img = { url: payload.url, width: 0, height: 0 };
    if (Number(payload.width) > 0 && Number(payload.height) > 0) {
      img.width = Math.round(Number(payload.width)); img.height = Math.round(Number(payload.height));
    } else {
      const dim = await new Promise((resolve) => {
        const probe = new Image();
        probe.onload = () => resolve({ w: probe.naturalWidth, h: probe.naturalHeight });
        probe.onerror = () => resolve(null);
        probe.src = payload.url;
      });
      img.width = dim?.w > 0 ? dim.w : 240;
      img.height = dim?.h > 0 ? dim.h : 160;
    }
    const ok = setNodeImage(nodeId, img);
    if (!ok) { toast('节点已不存在'); return false; }
    scheduleSave();
    try { await flushSave(); } catch { /* ignore */ }
    renderInspector();
    toast(replaced ? `已把${resourceClipboardLabel(payload)}粘贴到这个节点（替换了原来的图片）` : `已把${resourceClipboardLabel(payload)}粘贴到这个节点`, 3000);
    return true;
  }
  return addMediaAndSave(nodeId, resourceCopyPayload(payload), `已把${resourceClipboardLabel(payload)}粘贴到这个节点`);
}

function renderMediaSection(node) {
  els.mediaList.innerHTML = '';
  const media = Array.isArray(node?.media) ? node.media : [];
  if (!media.length) {
    els.mediaList.appendChild(make('div', 'media-empty', '还没有视频、文档、文件夹或网页链接'));
    return;
  }
  for (const item of media) {
    const isFolder = item.kind === 'folder';
    const isLink = item.kind === 'link';
    const row = make('div', 'media-row' + (isFolder ? ' media-row-folder' : isLink ? ' media-row-link' : ''));
    const mrIco = make('span', 'mr-ico'); mrIco.appendChild(mediaWiEl(item)); row.appendChild(mrIco);
    const label = make('div', 'mr-label');
    const displayName = isFolder ? (item.name || folderBaseName(folderPathOf(item)) || '文件夹') : isLink ? linkDisplayTitle(item) : (item.name || item.title || item.url);
    label.appendChild(make('div', 'mr-name', displayName));
    const size = formatBytes(item.size);
    const clipMeta = getVideoClip(item);
    const metaText = (isFolder
      ? '文件夹 · ' + (folderPathOf(item) || '（路径为空）')
      : isLink
        ? '网页链接 · ' + (linkUrlOf(item) || '（网址为空）')
        : mediaLabel(item) + (clipMeta ? ` · 片段 ${formatClipTime(clipMeta.start)}–${formatClipTime(clipMeta.end)}` : '') + (size ? ' · ' + size : '')) + (item.inline ? ' · 文字中挂载' : '');
    label.appendChild(make('div', 'mr-meta', metaText));
    row.appendChild(label);
    const remove = make('button', 'mr-x', '×');
    remove.type = 'button';
    remove.title = isFolder ? '移除这个文件夹资源（硬盘上的文件夹不动）' : isLink ? '移除这个网页链接（网页本身不受影响）' : '移除这个附件';
    remove.addEventListener('click', (e) => {
      e.stopPropagation();
      removeMediaFromNode(node.id, item);
    });
    row.appendChild(remove);
    // 右侧附件行：单击 / Shift+单击都在资料窗口内置查看 / 播放；文件夹资源单击 = 用系统资源管理器打开
    row.title = isFolder
      ? materialInteractionHint(item) + ' · 路径：' + folderPathOf(item) + ' · 可拖到顶部「快捷访问」 · 右键：更多'
      : isLink
        ? materialInteractionHint(item) + ' · 网址：' + linkUrlOf(item) + ' · 右键：更多'
        : '单击 / Shift+单击：在资料窗口查看 / 播放 · 右键：用系统默认程序打开 / 移除';
    row.draggable = isFolder;
    if (isFolder) row.addEventListener('dragstart', (e) => startFolderResourceDrag(e, item));
    row.addEventListener('click', (e) => { e.preventDefault(); if (isFolder) openFolderResource(item); else if (isLink) openLinkResource(item); else openMediaItem(item); });
    row.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (isFolder) openFolderMenu({ nodeId: node.id, item }, e.clientX, e.clientY);
      else if (isLink) openLinkMenu({ nodeId: node.id, item }, e.clientX, e.clientY);
      else openMediaRowMenu({ nodeId: node.id, item }, e.clientX, e.clientY);
    });
    els.mediaList.appendChild(row);
  }
}

// 右侧附件行右键菜单：内置查看 / 用系统默认程序打开 / 移除附件
function openMediaRowMenu(ctx, x, y) {
  if (!ctx?.item) return;
  if (ctx.item.kind === 'folder') { openFolderMenu(ctx, x, y); return; }
  if (ctx.item.kind === 'link') { openLinkMenu(ctx, x, y); return; }
  if (!els.mediaRowMenu) return;
  closeImgMenu();
  closeAssetMenu();
  closeFolderMenu();
  closeLinkMenu();
  closeQuickMenu();
  state.mediaRowMenuCtx = ctx;
  const isUrl = ctx.item.kind === 'url';
  if (els.mrExternal) {
    setWiText(els.mrExternal, isUrl ? 'globe' : 'external', isUrl ? '用浏览器打开视频网页' : '用系统默认程序打开');
  }
  if (els.mrOpen) {
    setWiText(els.mrOpen, 'eye', isUrl ? '在资料窗口播放' : '在资料窗口查看 / 播放');
  }
  els.mrLocate?.classList.toggle('hidden', isUrl);
  els.mrEdit?.classList.toggle('hidden', ctx.item.kind !== 'video');
  if (els.mrCopyPath) setWiText(els.mrCopyPath, 'copy', isUrl ? '复制链接' : '复制文件路径');
  updateEditMenuLabels();
  els.mediaRowMenu.classList.remove('hidden');
  const rect = els.mediaRowMenu.getBoundingClientRect();
  els.mediaRowMenu.style.left = Math.max(8, Math.min(x, window.innerWidth - rect.width - 8)) + 'px';
  els.mediaRowMenu.style.top = Math.max(8, Math.min(y, window.innerHeight - rect.height - 8)) + 'px';
}

function closeMediaRowMenu() {
  els.mediaRowMenu?.classList.add('hidden');
  state.mediaRowMenuCtx = null;
}

// 画布附件（本地视频 / 文档 / 视频链接）右键菜单
function openAssetMenu(ctx, x, y) {
  if (!ctx?.item) return;
  closeVMarkMenu();
  if (ctx.item.kind === 'folder') { openFolderMenu(ctx, x, y); return; }
  if (ctx.item.kind === 'link') { openLinkMenu(ctx, x, y); return; }
  if (!els.assetMenu) return;
  closeImgMenu();
  closeMediaRowMenu();
  closeFolderMenu();
  closeLinkMenu();
  closeQuickMenu();
  state.assetMenuCtx = ctx;
  const item = ctx.item;
  const isUrl = item.kind === 'url';
  if (els.amOpen) {
    setWiText(els.amOpen, 'eye', item.kind === 'video'
      ? '在资料窗口播放视频（Shift+单击）'
      : isUrl ? '在资料窗口播放' : '在资料窗口阅读文档');
  }
  if (els.amExternal) setWiText(els.amExternal, isUrl ? 'globe' : 'external', isUrl ? '用浏览器打开视频网页' : '用系统默认程序打开');
  els.amLocate?.classList.toggle('hidden', isUrl);
  if (els.amCopyPath) setWiText(els.amCopyPath, 'copy', isUrl ? '复制链接' : '复制文件路径');
  const canEditVideo = item.kind === 'video' && !ctx.fromModal && !ctx.fromFloat;
  els.amEdit?.classList.toggle('hidden', !canEditVideo);
  els.amEditSep?.classList.toggle('hidden', !canEditVideo);
  updateEditMenuLabels();
  // 视频书签：右键视频画面可直接创建（当前位置时间点书签 / 当前范围书签）
  const bmVideo = item.kind === 'video' && ctx.video ? ctx.video : null;
  const bmOwn = bmVideo ? resolveVideoBookmarkOwner(item, ctx.owner) : null;
  const canBookmark = Boolean(bmVideo && bmOwn);
  let rangeReady = false;
  if (canBookmark) {
    const st = videoStudyState(bmVideo);
    const liveItem = bmOwn.item || item; // 资料面板旧引用过期时按 url + clip 取活的附件（设起点 / 片段范围才读得到）
    const activeRegion = getVideoRegions(liveItem).find((r) => r.id === st.activeId);
    rangeReady = Boolean(
      (st.pending && Number(bmVideo.currentTime) > st.pending.start + 0.05)
      || activeRegion
      || getVideoClip(liveItem)
    );
  }
  els.amAddBookmark?.classList.toggle('hidden', !canBookmark);
  els.amAddRangeBookmark?.classList.toggle('hidden', !(canBookmark && rangeReady));
  els.amBookmarkSep?.classList.toggle('hidden', !canBookmark);
  els.assetMenu.classList.remove('hidden');
  const rect = els.assetMenu.getBoundingClientRect();
  els.assetMenu.style.left = Math.max(8, Math.min(x, window.innerWidth - rect.width - 8)) + 'px';
  els.assetMenu.style.top = Math.max(8, Math.min(y, window.innerHeight - rect.height - 8)) + 'px';
}

function closeAssetMenu() {
  els.assetMenu?.classList.add('hidden');
  state.assetMenuCtx = null;
}

// 文件夹资源右键菜单（画布卡片 / 右侧附件行共用）：资源管理器打开 / 复制路径 / 编辑位置 / 移除
function openFolderMenu(ctx, x, y) {
  if (!els.folderMenu || !ctx?.item) return;
  closeImgMenu();
  closeMediaRowMenu();
  closeAssetMenu();
  closeQuickMenu();
  closeLinkMenu();
  state.folderMenuCtx = ctx;
  els.folderMenu.classList.remove('hidden');
  const rect = els.folderMenu.getBoundingClientRect();
  els.folderMenu.style.left = Math.max(8, Math.min(x, window.innerWidth - rect.width - 8)) + 'px';
  els.folderMenu.style.top = Math.max(8, Math.min(y, window.innerHeight - rect.height - 8)) + 'px';
}

function closeFolderMenu() {
  els.folderMenu?.classList.add('hidden');
  state.folderMenuCtx = null;
}

// 网页链接资源右键菜单（画布卡片 / 右侧附件行共用）：浏览器打开 / 复制网址 / 编辑名称·网址 / 移除
function openLinkMenu(ctx, x, y) {
  if (!els.linkMenu || !ctx?.item) return;
  closeImgMenu();
  closeMediaRowMenu();
  closeAssetMenu();
  closeFolderMenu();
  closeQuickMenu();
  state.linkMenuCtx = ctx;
  els.linkMenu.classList.remove('hidden');
  const rect = els.linkMenu.getBoundingClientRect();
  els.linkMenu.style.left = Math.max(8, Math.min(x, window.innerWidth - rect.width - 8)) + 'px';
  els.linkMenu.style.top = Math.max(8, Math.min(y, window.innerHeight - rect.height - 8)) + 'px';
}

function closeLinkMenu() {
  els.linkMenu?.classList.add('hidden');
  state.linkMenuCtx = null;
}

function addMediaToNode(nodeId, item) {
  const el = findNodeElement(nodeId);
  if (!el?.nodeObj) return false;
  const beforeRect = el.getBoundingClientRect();
  const list = Array.isArray(el.nodeObj.media) ? el.nodeObj.media : [];
  // 视频按「url + 片段区间」判重：同一原视频的不同片段子节点可以共存在一个节点里
  const dup = list.some((m) => m && m.url === item.url && m.kind === item.kind && (item.kind !== 'video' || sameMediaClip(m, item)));
  if (item.kind === 'url' || !item.url || !dup) {
    list.push(item);
  }
  el.nodeObj.media = list;
  try { applyNodeEnhancements(); } catch { scheduleApply(); }
  compensateNodeMotion(nodeId, beforeRect);
  return true;
}

async function addMediaAndSave(nodeId, item, okMessage) {
  if (!addMediaToNode(nodeId, item)) {
    toast('节点已不存在');
    return false;
  }
  scheduleApply();
  await saveNow();
  renderInspector();
  if (okMessage) toast(okMessage);
  return true;
}

async function removeMediaFromNode(nodeId, item) {
  const el = findNodeElement(nodeId);
  if (!el?.nodeObj || !Array.isArray(el.nodeObj.media)) return;
  const beforeRect = el.getBoundingClientRect();
  const removedIds = new Set();
  el.nodeObj.media = el.nodeObj.media.filter((m) => {
    const hit = m === item || (m && m.url === item.url && m.kind === item.kind);
    if (hit && m.id) removedIds.add(m.id);
    return !hit;
  });
  if (!el.nodeObj.media.length) delete el.nodeObj.media;
  // 同时清掉文字里指向被删资源的挂载标记（文字保留）
  if (removedIds.size && Array.isArray(el.nodeObj.rich)) {
    const next = styleRange(el.nodeObj.rich, 0, Number.MAX_SAFE_INTEGER, (r) => { if (r.r && removedIds.has(r.r)) delete r.r; });
    if (next.length && hasRichFormat(next)) el.nodeObj.rich = next;
    else delete el.nodeObj.rich;
  }
  normalizeInlineMediaState(el.nodeObj);
  try { applyNodeEnhancements(); } catch { scheduleApply(); }
  compensateNodeMotion(nodeId, beforeRect);
  await saveNow();
  renderInspector();
  toast(item?.kind === 'folder' ? '已移除文件夹资源（硬盘上的文件夹和文件不动）' : item?.kind === 'link' ? '已移除网页链接（网页本身不受影响）' : '已移除附件');
}

function isVideoFile(file) {
  return classifyMaterialFile(file)?.kind === 'video';
}

function isAudioFile(file) {
  return classifyMaterialFile(file)?.kind === 'audio';
}

async function attachAudioToNode(nodeId, file) {
  if (!file) return;
  if (!isAudioFile(file)) {
    toast('请选择音频文件（支持 mp3 / wav / m4a / aac / ogg / flac / opus）');
    return;
  }
  try {
    const saved = await uploadAssetFile(file);
    const item = { kind: 'audio', url: saved.url, name: saved.name || file.name || 'audio.mp3', size: saved.size || file.size || 0 };
    await addMediaAndSave(nodeId, item, '已添加音频：单击节点内播放 · Shift+单击 / ⤢ 在资料窗口播放 · 右键可用默认程序打开');
  } catch (err) {
    toast('音频添加失败：' + (err.message || err));
  }
}

function makeVideoFallback(item) {
  const fb = make('div', 'ml-video-fallback');
  fb.appendChild(document.createTextNode(`浏览器无法直接解码这个视频${item.name ? '（' + item.name + '）' : ''}。`));
  const a = document.createElement('a');
  a.href = item.url;
  a.target = '_blank';
  a.rel = 'noopener';
  a.textContent = '下载 / 用本地播放器打开';
  a.addEventListener('click', (e) => e.stopPropagation());
  fb.appendChild(a);
  return fb;
}

function isDocFile(file) {
  const kind = classifyMaterialFile(file)?.kind;
  return Boolean(kind && ['markdown', 'txt', 'pdf', 'docx', 'doc'].includes(kind));
}

async function attachVideoToNode(nodeId, file) {
  if (!file) return;
  if (!isVideoFile(file)) {
    toast('请选择视频文件（支持 mp4 / webm / mkv / ts / avi / mov / flv / wmv 等）');
    return;
  }
  const ext = (file.name || '').toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] || '';
  const nativeExt = /^(mp4|webm|m4v|ogv|ogg|3gp)$/.test(ext) || /^video\/(mp4|webm|ogg|3gpp)$/i.test(file.type || '');
  if (!nativeExt) toast(`正在上传 ${ext ? ext.toUpperCase() + ' ' : ''}视频${ext ? '并转码' : ''}，大文件需要等一会儿…`, 8000);
  else if (file.size > 30 * 1024 * 1024) toast(`正在上传视频「${file.name || ''}」（${formatBytes(file.size)}），大文件需要等一会儿…`, 8000);
  try {
    const saved = await uploadAssetFile(file);
    const item = { kind: 'video', url: saved.url, name: saved.name || file.name || 'video.mp4', size: saved.size || file.size || 0 };
    if (saved.converted) await addMediaAndSave(nodeId, item, `已把 ${String(saved.convertedFrom || ext || '').toUpperCase()} 转成 MP4 并嵌入，可直接播放`);
    else if (saved.needsPlayer) await addMediaAndSave(nodeId, item, '浏览器不能直接播放这个格式，已保存为视频附件（可下载用本地播放器打开）');
    else await addMediaAndSave(nodeId, item, '已添加视频：单击节点内播放 · Shift+单击 / ⤢ 在资料窗口播放 · 右键可用默认程序打开');
  } catch (err) {
    toast('视频添加失败：' + err.message);
  }
}

const DOC_KIND_BY_EXT = { md: 'markdown', markdown: 'markdown', txt: 'txt', pdf: 'pdf', docx: 'docx', doc: 'doc' };

async function attachDocToNode(nodeId, file) {
  if (!file) return;
  const ext = (file.name || '').toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] || '';
  if (!DOC_KIND_BY_EXT[ext]) {
    toast('文档支持 Markdown / TXT / PDF / Word(.docx / .doc)');
    return;
  }
  try {
    const saved = await uploadAssetFile(file);
    const kind = saved.docKind === 'text' ? 'txt' : (saved.docKind || DOC_KIND_BY_EXT[ext]);
    const item = {
      kind,
      url: saved.url,
      name: file.name || saved.name || '文档',
      size: saved.size || file.size || 0,
    };
    const hint = ext === 'doc'
      ? '已添加（旧版 .doc 在资料窗口查看 / 右键用默认程序打开）'
      : '已添加文档：单击在资料窗口阅读 · 右键可用默认程序打开';
    await addMediaAndSave(nodeId, item, hint);
  } catch (err) {
    toast('文档添加失败：' + err.message);
  }
}

/** 解析外部视频链接，返回 { provider, title } 或 { error } */
function parseVideoUrl(raw) {
  const input = String(raw || '').trim();
  if (!input) return { error: '请输入视频链接' };
  let u;
  try { u = new URL(input); } catch { return { error: '链接格式不正确' }; }
  if (!/^https?:$/.test(u.protocol)) return { error: '只支持 http / https 链接' };
  const host = u.hostname.toLowerCase();
  if (/(^|\.)bilibili\.com$/.test(host)) {
    const bv = input.match(/\b(BV[0-9A-Za-z]{10})\b/);
    if (bv) return { provider: 'bilibili', title: 'B站视频 ' + bv[1] };
    return { error: '没有在链接里找到 BV 号，请复制视频页完整地址' };
  }
  if (host === 'b23.tv') return { error: 'b23.tv 短链无法直接解析，请先打开视频页再复制完整链接' };
  if (/(^|\.)youtube\.com$/.test(host) || host === 'youtu.be') {
    const m = input.match(/(?:[?&]v=|youtu\.be\/|shorts\/)([A-Za-z0-9_-]{6,})/);
    if (m) return { provider: 'youtube', title: 'YouTube 视频 ' + m[1] };
    return { error: '没有在链接里找到 YouTube 视频 ID' };
  }
  if (/\.(mp4|webm|ogv|m4v)([?#]|$)/i.test(input)) {
    return { provider: 'direct', title: decodeURIComponent(u.pathname.split('/').pop() || '外部视频') };
  }
  return { error: '暂不认识这个链接（支持 B 站、YouTube、mp4 / webm 直链）' };
}

function externalVideoEmbed(item) {
  const url = item.url || '';
  if (item.provider === 'bilibili') {
    const bv = url.match(/\b(BV[0-9A-Za-z]{10})\b/);
    if (bv) return { type: 'iframe', src: `https://player.bilibili.com/player.html?bvid=${bv[1]}&autoplay=1&high_quality=1` };
    return null;
  }
  if (item.provider === 'youtube') {
    const m = url.match(/(?:[?&]v=|youtu\.be\/|shorts\/)([A-Za-z0-9_-]{6,})/);
    if (m) return { type: 'iframe', src: `https://www.youtube.com/embed/${m[1]}?autoplay=1` };
    return null;
  }
  return { type: 'video', src: url };
}

// ---------------- 外部视频链接弹窗 ----------------
let urlModalInlineCtx = null;
function openUrlModal(inlineCtx = null) {
  if (!state.selectedNodeId) return;
  urlModalInlineCtx = inlineCtx ? { ...inlineCtx } : null;
  els.urlInput.value = '';
  els.urlModal.classList.remove('hidden');
  setTimeout(() => els.urlInput.focus(), 0);
}

function closeUrlModal() {
  els.urlModal.classList.add('hidden');
  urlModalInlineCtx = null;
}

function confirmAddExternalVideo() {
  const nodeId = state.selectedNodeId;
  if (!nodeId) return;
  const parsed = parseVideoUrl(els.urlInput.value);
  if (parsed.error) {
    toast(parsed.error);
    els.urlInput.focus();
    return;
  }
  const url = els.urlInput.value.trim();
  const ctx = urlModalInlineCtx;
  closeUrlModal();
  const item = { kind: 'url', provider: parsed.provider, url, title: parsed.title };
  if (ctx) { mountInlineResource(ctx, item); return; }
  addMediaAndSave(nodeId, item, '已添加视频链接：单击在资料窗口播放 · 右键用浏览器打开');
}

// ---------------- 资料窗口（图片 / 视频 / 文档 / 外链 / 知识图谱 统一的内置查看面板） ----------------
// 所有内置查看都进入「资料窗口」：可自由拖动 / 缩放 / 停靠分屏 / 变独立窗口（已取消拖拽资料到资料窗口打开）

function truncateText(text, max = 24) {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim();
  return t.length > max ? t.slice(0, max - 1) + '…' : t;
}

function docPanelKey(spec) {
  return materialPanelKey(spec);
}

function docTitleText(title) {
  return truncateText(title || '资料', 34) || '资料';
}

function lastDocFloatRect() {
  try {
    const r = JSON.parse(localStorage.getItem('mindlink.docFloatRect') || 'null');
    if (r && [r.x, r.y, r.w, r.h].every((n) => Number.isFinite(Number(n)))) return { x: Number(r.x), y: Number(r.y), w: Number(r.w), h: Number(r.h) };
  } catch { /* ignore */ }
  return null;
}

function rememberDocFloatRect(panel) {
  if (!panel?.float) return;
  try { localStorage.setItem('mindlink.docFloatRect', JSON.stringify(panel.float)); } catch { /* ignore */ }
}

/** 停靠布局里有没有「资料窗口」停靠槽位（模板 / 菜单打开的资料窗口，空着或已有内容）：新资料优先进入这里而不是弹浮窗 */
function findDockedDocSlot() {
  if (!dock) return null;
  for (const p of dock.panels.values()) {
    if (p.kind !== 'doc' || !p.params?.slot) continue;
    if (p.float) continue;
    if (!p.element?.isConnected) continue;
    return p;
  }
  return null;
}

/** 打开资料窗口：同一份资料不重复开；有停靠的「资料窗口」时新资料直接进入它；targetPanelId = 打开到某个已有资料窗口（替换内容） */
function openDocPanel(spec, opts = {}) {
  closeInlineImgZoom();
  if (!dock || !spec) return null;
  const key = docPanelKey(spec);
  const title = docTitleText(spec.title);
  spec = { ...spec, title };
  const target = opts.targetPanelId ? dock.getPanel(opts.targetPanelId) : null;
  if (target && target.kind === 'doc') {
    const keepSlot = target.params?.slot === true;
    target.params = { ...spec, ...(keepSlot ? { slot: true } : {}), key };
    dock.setTitle(target.id, '资料窗口 · ' + title);
    try { target.api?.update?.(); } catch (err) { console.warn(err); }
    dock.focus(target.id);
    state.lastDocPanelId = target.id;
    return target;
  }
  const existing = [...dock.panels.values()].find((p) => p.kind === 'doc' && p.params?.key === key);
  if (existing) {
    if (existing.params?.title !== title) { existing.params = { ...existing.params, title }; dock.setTitle(existing.id, '资料窗口 · ' + title); }
    if (opts.float === false && existing.float) dock.dock(existing.id);
    dock.focus(existing.id);
    flashDocPanel(existing);
    state.lastDocPanelId = existing.id;
    return existing;
  }
  // 布局里有停靠的「资料窗口」槽位（例如「左知识图谱 · 右上资料窗口 · 右下星空图谱」模板，或菜单「资料窗口（待放入资料）」）：
  // 资料窗口（含停靠槽位）接住打开的资料（之后打开别的资料会替换窗口里的内容）；去掉槽位后才恢复浮动
  const slot = opts.float === false ? null : findDockedDocSlot();
  if (slot) {
    slot.params = { ...spec, slot: true, key };
    dock.setTitle(slot.id, '资料窗口 · ' + title);
    try { slot.api?.update?.(); } catch (err) { console.warn(err); }
    dock.focus(slot.id);
    state.lastDocPanelId = slot.id;
    flashDocPanel(slot);
    return slot;
  }
  // 桌面版主窗口：视频资料窗口（Shift+单击视频 / 点 ⤢ / 右键「在资料窗口播放」）默认直接弹成独立顶层窗口，
  // 可拖到另一块屏幕；拖回主窗口或点「拼入主窗口」时再变回主窗口里的资料面板（inPlace 时不走这里）。
  if (spec.docKind === 'video' && !opts.inPlace && !IS_DOCWIN && !IS_REF && !IS_EMBED
      && typeof window.neuronDesktop?.openDocWindow === 'function') {
    openDetachedDocWindow({ params: spec });
    return null;
  }
  const float = opts.float !== false;
  const rect = float ? (opts.floatRect || lastDocFloatRect() || undefined) : undefined;
  const panel = dock.open('doc', { ...spec, key, title }, { title: '资料窗口 · ' + title, float, floatRect: rect });
  if (panel) {
    state.lastDocPanelId = panel.id;
    if (float && !IS_DOCWIN) rememberDocFloatRect(panel);
  }
  return panel;
}

function flashDocPanel(panel) {
  const f = panel?.element?.closest?.('.dock-float');
  const el = f || panel?.element;
  if (!el) return;
  el.classList.remove('doc-flash');
  void el.offsetWidth;
  el.classList.add('doc-flash');
  setTimeout(() => el.classList.remove('doc-flash'), 700);
}

function stopDocMedia(panel) {
  const el = panel?.element;
  if (!el) return;
  el.querySelectorAll('video').forEach((v) => {
    try { v.pause(); } catch { /* ignore */ }
    try { if (document.pictureInPictureElement === v) document.exitPictureInPicture().catch(() => {}); } catch { /* ignore */ }
  });
}

function docToolbar(root, panel, actions = []) {
  const bar = make('div', 'docp-bar');
  bar.appendChild(make('span', 'docp-title', panel.params?.title || '资料'));
  const tools = make('div', 'docp-tools');
  const list = actions.filter(Boolean).slice();
  // 所有资料窗口都能一键弹成独立顶层窗口（可拖到另一块屏幕；桌面版有副屏时自动开在副屏）
  if (!IS_DOCWIN && panel?.params?.docKind && panel.params.docKind !== 'slot') {
    list.push({
      label: '⧉ 独立窗口',
      title: '把整个资料窗口弹到独立窗口（工具台 / 字幕 / 逐帧都在；可拖到另一块屏幕，有副屏时自动开在副屏）',
      onClick: () => openDetachedDocWindow(panel),
      cls: 'docp-detach',
    });
  }
  // 独立资料窗口：一键拼回主窗口（主进程把资料交给主窗口并关掉本窗口）
  if (IS_DOCWIN && panel?.params?.docKind && panel.params.docKind !== 'slot' && window.neuronDesktop?.dockDocWindowSelf) {
    list.push({
      label: '⧉ 拼入主窗口',
      title: '把这份资料拼回主窗口（变成主窗口里的资料面板，可停靠 / 浮动，继续边看边记笔记）',
      onClick: () => dockThisDocWindowToMain(),
      cls: 'docp-dockback',
    });
  }
  for (const a of list) {
    if (!a) continue;
    const b = make('button', 'docp-btn' + (a.cls ? ' ' + a.cls : ''));
    setIconLabel(b, a.label, a.icon);
    b.type = 'button';
    if (a.title) b.title = a.title;
    b.addEventListener('click', (e) => { e.stopPropagation(); a.onClick?.(e); });
    tools.appendChild(b);
  }
  bar.appendChild(tools);
  root.appendChild(bar);
  return bar;
}

function renderDocPanel(panel, body) {
  captureAllVideoPlayback();
  stopDocMedia(panel);
  body.innerHTML = '';
  const p = panel.params || {};
  const title = p.title || (p.slot && !p.docKind ? '资料窗口' : '资料');
  const root = make('div', 'docp docp-' + (p.docKind || 'slot'));
  body.appendChild(root);

  // 停靠的「资料窗口」槽位（还没放入内容）：显示引导，之后打开资料会自动在这里显示
  if (!p.docKind) {
    root.classList.add('docp-slot');
    const bar = make('div', 'docp-bar');
    bar.appendChild(make('span', 'docp-title', '资料窗口'));
    const tools = make('div', 'docp-tools');
    tools.appendChild(make('span', 'docp-slot-tag', '待放入资料'));
    bar.appendChild(tools);
    root.appendChild(bar);
    const stage = make('div', 'docp-stage docp-slot-stage');
    const slotIco = make('div', 'docp-slot-ico');
    slotIco.appendChild(wi('doc', 'no-mr'));
    stage.appendChild(slotIco);
    stage.appendChild(make('div', 'docp-slot-h', '按住 Shift 单击知识图谱里的视频（图片 / 文档直接单击即可）'));
    stage.appendChild(make('div', 'docp-slot-p', '资料默认用内嵌方式打开：视频在节点内播放，图片 / 文档 / 视频链接在资料窗口查看；按住 Shift 单击视频就会在这个资料窗口里播放。再打开别的资料会替换当前内容。'));
    const chips = make('div', 'docp-slot-chips');
    for (const [ic, tx] of [['image', '图片'], ['video', '视频'], ['md', '文档'], ['globe', '外链'], ['target', '知识图谱']]) {
      const chip = make('span', 'docp-slot-chip');
      chip.appendChild(wi(ic, 'no-mr'));
      chip.appendChild(document.createTextNode(' ' + tx));
      chips.appendChild(chip);
    }
    stage.appendChild(chips);
    root.appendChild(stage);
    return;
  }

  if (p.docKind === 'image') {
    docToolbar(root, panel, [
      { label: '↗ 用系统默认程序打开', title: '用系统默认程序打开这张图片', onClick: () => openExternally(p.src, title) },
    ]);
    const stage = make('div', 'docp-stage docp-img-stage');
    const img = document.createElement('img');
    img.className = 'docp-img';
    img.src = p.src;
    img.alt = title;
    img.draggable = false;
    img.title = '单击切换「适应窗口 / 原始大小」 · 右键：更多';
    stage.appendChild(img);
    root.appendChild(stage);
    root.appendChild(make('div', 'docp-hint', '单击图片切换「适应窗口 / 原始大小」 · 右键：查看 / 复制 / 打开位置'));
    stage.addEventListener('click', (e) => {
      if (e.shiftKey) { openExternally(p.src, title); return; }
      stage.classList.toggle('actual');
    });
    img.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openImgMenu({ src: p.src, caption: title }, e.clientX, e.clientY);
    });
    return;
  }

  if (p.docKind === 'video') {
    const item = p.item || { kind: 'video', url: p.src || '', name: title };
    const mediaOwner = findMediaOwnerForItem(item); // 按 url + clip 区间匹配，避免多个片段子节点共用同一原视频时认错节点
    const vItem = mediaOwner?.item || item; // 拿到节点里保存的同一份附件对象（片段 / 字幕改动才能随文件保存）
    const docClip = getVideoClip(vItem);
    const video = document.createElement('video');
    video.className = 'docp-video';
    video.controls = !docClip; // 片段资料同样用只覆盖片段长度的自定义控制条
    video.autoplay = true;
    video.playsInline = true;
    video.src = vItem.url;
    if (vItem.poster) video.poster = vItem.poster;
    attachVideoSubtitleTrack(video, vItem);
    attachVideoClipGuard(video, vItem); // 片段子节点：资料窗口里也只播这一段
    if (mediaOwner?.node) attachVideoProgress(video, mediaOwner.node, vItem, state.currentMapId);
    const pipSupported = typeof video.requestPictureInPicture === 'function' && Boolean(document.pictureInPictureEnabled);
    const pipBtn = pipSupported ? {
      label: '⧉ 画中画',
      title: '画中画：视频悬浮在最上层，可边看边在任意软件记笔记',
      onClick: () => toggleDocPip(panel, video),
    } : null;
    docToolbar(root, panel, [
      pipBtn,
      {
        label: vItem.subtitle ? '💬 更换字幕…' : '💬 加载字幕…',
        title: '选择本地字幕文件（.srt / .vtt，自动转成 WebVTT 并保存到库里；中文 GBK 字幕自动识别）。字幕会随视频附件保存，在节点内播放时也可显示',
        onClick: () => {
          if (!mediaOwner) { toast('当前视频不在打开的知识图谱里，无法挂字幕'); return; }
          pickSubtitleFileForVideo(video, vItem);
        },
      },
      { label: '↗ 用系统默认程序打开', title: '用系统默认程序打开原视频（右键菜单也可）', onClick: () => openExternally(vItem.url, title) },
    ]);
    const wrap = make('div', 'docp-stage docp-video-stage');
    wrap.appendChild(video);
    const fb = makeVideoFallback(vItem);
    fb.classList.add('hidden');
    wrap.appendChild(fb);
    video.addEventListener('error', () => { wrap.classList.add('video-failed'); fb.classList.remove('hidden'); });
    if (docClip) buildClipControls({ video, item: vItem, host: wrap, bigPlay: true });
    root.appendChild(wrap);
    root.appendChild(make('div', 'docp-hint', docClip ? '片段资料：进度条只覆盖片段时长 · 可拖标题栏移动 / 拖边框缩放 · 右键：更多' : '可拖标题栏移动 / 拖边框缩放 / 拖到主窗口边缘分屏 · 右键：更多'));
    // 视频下方：学习工具台（逐帧 / 设起终点 / 循环 / 跳转 / 截图）+ 片段标签 + 字幕状态
    const regionOwner = mediaOwner ? { node: mediaOwner.node, item: vItem, el: mediaOwner.el } : null;
    root.appendChild(buildVideoStudyPanel({ item: vItem, video, owner: regionOwner, allowAdd: true }));
    wrap.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openAssetMenu({ item: vItem, fromModal: true, video, owner: regionOwner, nodeId: mediaOwner?.node?.id || '' }, e.clientX, e.clientY);
    });
    return;
  }

  if (p.docKind === 'audio') {
    const item = p.item || { kind: 'audio', url: p.src || '', name: title };
    const audio = document.createElement('audio');
    audio.className = 'docp-audio';
    audio.controls = true;
    audio.autoplay = true;
    audio.src = item.url;
    docToolbar(root, panel, [
      { label: '↗ 用系统默认程序打开', title: '用系统默认程序打开原音频（右键菜单也可）', onClick: () => openExternally(item.url, title) },
    ]);
    const wrap = make('div', 'docp-stage docp-video-stage');
    wrap.appendChild(audio);
    root.appendChild(wrap);
    root.appendChild(make('div', 'docp-hint', '音频 · 内嵌播放 · 右键：更多'));
    wrap.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openAssetMenu({ item, fromModal: true }, e.clientX, e.clientY);
    });
    return;
  }

  if (p.docKind === 'url') {
    const item = p.item || { kind: 'url', url: p.url || '', title };
    const embed = externalVideoEmbed(item);
    const bodyVideo = document.createElement('video');
    bodyVideo.className = 'docp-video';
    bodyVideo.controls = true;
    bodyVideo.autoplay = true;
    bodyVideo.playsInline = true;
    const tools = [
      { label: '🌐 用浏览器打开', title: '用浏览器打开这个视频网页', onClick: () => window.open(item.url, '_blank', 'noopener') },
      { label: '↗ 独立窗口', title: '在新的独立浏览器窗口打开播放器', onClick: () => openPlayerWindow(item, embed?.type === 'video' ? (bodyVideo.currentTime || 0) : 0) },
    ];
    docToolbar(root, panel, tools);
    const wrap = make('div', 'docp-stage docp-video-stage');
    if (!embed) {
      wrap.appendChild(make('div', 'docp-msg', '无法解析这个视频链接'));
    } else if (embed.type === 'iframe') {
      const frame = document.createElement('iframe');
      frame.src = embed.src;
      frame.className = 'docp-iframe';
      frame.setAttribute('allow', 'autoplay; fullscreen; encrypted-media; picture-in-picture');
      frame.setAttribute('allowfullscreen', '');
      frame.referrerPolicy = 'no-referrer';
      wrap.appendChild(frame);
    } else {
      bodyVideo.src = embed.src;
      wrap.appendChild(bodyVideo);
    }
    root.appendChild(wrap);
    root.appendChild(make('div', 'docp-hint', '外部视频链接 · 内置播放 · 可拖到主窗口边缘分屏'));
    wrap.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openAssetMenu({ item, fromModal: true }, e.clientX, e.clientY);
    });
    return;
  }

  if (p.docKind === 'player') {
    if (p.src && !p.embedSrc) {
      const video = document.createElement('video');
      video.className = 'docp-video';
      video.controls = true; video.autoplay = true; video.playsInline = true; video.src = p.src;
      docToolbar(root, panel, [
        { label: '↗ 用系统默认程序打开', onClick: () => openExternally(p.src, title) },
      ]);
      const wrap = make('div', 'docp-stage docp-video-stage');
      wrap.appendChild(video);
      root.appendChild(wrap);
      return;
    }
    docToolbar(root, panel, [{ label: '↗ 独立窗口', onClick: () => openPlayerWindow({ kind: 'url', url: p.embedSrc || p.src, title, provider: /bilibili/.test(p.embedSrc || '') ? 'bilibili' : 'youtube' }, 0) }]);
    const wrap = make('div', 'docp-stage docp-video-stage');
    const frame = document.createElement('iframe');
    frame.src = p.embedSrc || p.src;
    frame.className = 'docp-iframe';
    frame.setAttribute('allow', 'autoplay; fullscreen; encrypted-media; picture-in-picture');
    frame.setAttribute('allowfullscreen', '');
    frame.referrerPolicy = 'no-referrer';
    wrap.appendChild(frame);
    root.appendChild(wrap);
    return;
  }

  if (p.docKind === 'map') {
    const params = p;
    docToolbar(root, panel, [
      { label: '🧠 在主视图打开', title: '让主视图切到这个文件并聚焦节点', onClick: () => openMapInMainFromDoc(params) },
      { label: '↗ 独立窗口', title: '在独立参考窗口中打开', onClick: () => openRefWindow({ mapId: params.mapId || null, nodeId: params.nodeId || null }) },
    ]);
    const wrap = make('div', 'docp-stage docp-map-stage');
    const frame = document.createElement('iframe');
    const q = new URLSearchParams({ embed: '1', ref: '1' });
    if (params.mapId) q.set('mapId', params.mapId);
    if (params.nodeId) q.set('nodeId', params.nodeId);
    frame.src = '/?' + q.toString();
    frame.className = 'docp-iframe';
    wrap.appendChild(frame);
    root.appendChild(wrap);
    return;
  }

  // 文档（Markdown / TXT / PDF / Word）
  const item = p.item || {};
  docToolbar(root, panel, [
    {
      label: item.kind === 'url' ? '🌐 用浏览器打开' : '↗ 用系统默认程序打开',
      title: '用系统默认程序打开原文件（右键菜单也可）',
      onClick: () => { if (item.kind === 'url') window.open(item.url, '_blank', 'noopener'); else openExternally(item.url, title); },
    },
  ]);
  const stage = make('div', 'docp-stage docp-doc-stage');
  const loading = make('div', 'docp-loading', '正在打开文档…');
  stage.appendChild(loading);
  root.appendChild(stage);
  const fileName = String(item.url || '').split('/').pop();
  (async () => {
    const renderMsg = (text, withLink = true) => {
      stage.innerHTML = '';
      const box = make('div', 'docp-msg');
      box.appendChild(make('div', '', text));
      if (withLink && item.url) {
        const link = make('a', '', '下载 / 打开原文件');
        link.href = item.url;
        link.download = title;
        link.target = '_blank';
        link.rel = 'noopener';
        box.appendChild(link);
      }
      stage.appendChild(box);
    };
    try {
      const res = await fetch('/api/asset-preview?file=' + encodeURIComponent(fileName));
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || `打开失败 (${res.status})`);
      if (panel._closed) return;
      stage.innerHTML = '';
      if (data.kind === 'html') {
        const frame = document.createElement('iframe');
        frame.className = 'docp-iframe docp-doc-html';
        frame.setAttribute('sandbox', '');
        frame.srcdoc = data.html || '';
        stage.appendChild(frame);
      } else if (data.kind === 'text') {
        stage.appendChild(make('pre', 'docp-doc-text', data.text || ''));
      } else if (data.kind === 'pdf') {
        const frame = document.createElement('iframe');
        frame.className = 'docp-iframe docp-doc-html';
        frame.src = data.url || item.url;
        stage.appendChild(frame);
      } else {
        renderMsg(data.message || '该类型不支持在线预览');
      }
    } catch (err) {
      if (!panel._closed) renderMsg(err.message || '打开失败');
    }
  })();
}

function toggleDocPip(panel, video) {
  if (!video || !document.pictureInPictureEnabled || typeof video.requestPictureInPicture !== 'function') {
    toast('当前浏览器不支持画中画：可继续用浮动资料窗口悬浮观看');
    return;
  }
  if (document.pictureInPictureElement === video) {
    try { document.exitPictureInPicture().catch(() => {}); } catch { /* ignore */ }
    return;
  }
  const btn = panel?.element?.querySelector('.docp-btn');
  video.requestPictureInPicture().then(() => {
    if (btn && /画中画/.test(btn.textContent)) btn.textContent = '⧉ 退出画中画';
  }).catch((err) => toast('画中画打开失败：' + (err?.message || err || '未知错误')));
  video.addEventListener('leavepictureinpicture', () => {
    if (btn && /退出画中画/.test(btn.textContent)) btn.textContent = '⧉ 画中画';
  }, { once: true });
}

function openMapInMainFromDoc(params) {
  if (!params?.mapId) return;
  dock?.focus?.('map');
  openMap(params.mapId, { nodeId: params.nodeId || null, pushHistory: true, focus: Boolean(params.nodeId) });
}

function registerDocPanelKind() {
  dock.registerKind('doc', {
    icon: 'wi-doc',
    title: (params) => (params?.docKind ? '资料窗口 · ' + docTitleText(params?.title) : '资料窗口'),
    create(panel, body) {
      panel._closed = false;
      renderDocPanel(panel, body);
      return {
        update() { renderDocPanel(panel, body); },
        onShow() { /* 重新挂载后保持内容 */ },
        destroy() {
          panel._closed = true;
          stopDocMedia(panel);
        },
      };
    },
    standalone(panel) {
      const p = panel.params || {};
      if (!p.docKind || p.docKind === 'slot') return null;
      return { url: buildDocWindowUrl(p) };
    },
  });
}

// 显式「在资料窗口打开」（菜单 / 按钮用；默认单击的本地打开走 activateMaterial）
// 文件夹资源没有资料窗口：统一改为用系统资源管理器打开（右侧附件行单击 / 其它调用方都安全）
function openMediaItem(item) {
  if (item && materialDocKind(item) === 'folder') return openFolderResource(item);
  if (item && materialDocKind(item) === 'link') return openLinkResource(item);
  return openMaterialInDoc(item);
}

function playerUrlForItem(item, startAt = 0) {
  const p = new URLSearchParams();
  p.set('title', item.name || item.title || '视频播放');
  if (item.kind === 'video') {
    p.set('src', item.url);
    if (startAt > 1) p.set('t', String(Math.floor(startAt)));
  } else if (item.kind === 'url') {
    const embed = externalVideoEmbed(item);
    if (!embed) return '';
    if (embed.type === 'iframe') p.set('embed', embed.src);
    else {
      p.set('src', embed.src);
      if (startAt > 1) p.set('t', String(Math.floor(startAt)));
    }
  } else {
    return '';
  }
  return '/player?' + p.toString();
}

// ---------------- 独立「资料窗口」（Electron 顶层窗口 / 浏览器弹窗）：可放到另一块屏幕，边看视频边在主窗口记笔记 ----------------
function findNodeInData(root, id) {
  if (!root) return null;
  if (root.id === id) return root;
  for (const c of root.children || []) {
    const r = findNodeInData(c, id);
    if (r) return r;
  }
  return null;
}

/** 构造资料窗口的 URL（/?docwin=1&mapId=...&nodeId=...&docKind=...&url=...） */
function buildDocWindowUrl(params = {}) {
  const p = params || {};
  const item = p.item || null;
  const q = new URLSearchParams();
  q.set('docwin', '1');
  if (state.currentMapId) q.set('mapId', state.currentMapId);
  let ownerId = '';
  try { if (item) ownerId = findMediaOwnerForItem(item)?.node?.id || ''; } catch { /* ignore */ }
  if (ownerId) q.set('nodeId', ownerId);
  q.set('docKind', p.docKind || '');
  q.set('title', p.title || '');
  if (p.docKind === 'image') {
    q.set('src', p.src || '');
  } else if (p.docKind === 'video') {
    q.set('url', item?.url || p.src || '');
    const clip = getVideoClip(item);
    if (clip) q.set('clip', `${clip.start}-${clip.end}`);
  } else if (p.docKind === 'url') {
    if (item?.url) q.set('url', item.url);
  } else if (p.docKind === 'player') {
    if (p.embedSrc) q.set('embed', p.embedSrc);
    else if (p.src) q.set('src', p.src);
  } else {
    if (item?.url) q.set('url', item.url);
    else if (p.src) q.set('src', p.src);
  }
  return '/?' + q.toString();
}

/** 把面板里的资料弹成独立窗口：桌面版走主进程（有副屏时自动放到另一块屏幕），浏览器退回 window.open */
function openDetachedDocWindow(panel) {
  const p = panel?.params || {};
  if (!p.docKind || p.docKind === 'slot') { toast('资料窗口里还没有资料'); return false; }
  const url = buildDocWindowUrl(p);
  const title = '资料窗口 · ' + (p.title || '资料');
  const desktop = window.neuronDesktop;
  if (desktop?.openDocWindow) {
    desktop.openDocWindow({ url, title }).then((res) => {
      if (!res?.ok) { toast('打开独立资料窗口失败：' + (res?.error || '未知错误'), 3600); return; }
      if (res.focused) toast('这份资料的独立窗口已经开着（已切到前台）', 2400);
      else if (res.movedToOther) toast('资料窗口已打开在另一块屏幕（可自由拖动 / 缩放；拖回主窗口会自动拼回去）', 3000);
      else toast('资料窗口已在独立窗口打开（可拖到另一块屏幕；拖回主窗口会自动拼回去）', 2800);
    }).catch((err) => toast('打开独立窗口失败：' + (err?.message || err), 3200));
    return true;
  }
  let win = null;
  try { win = window.open(url, '_blank', 'width=1280,height=860,menubar=no,toolbar=no,location=no,status=no,resizable=yes,scrollbars=yes'); } catch { /* ignore */ }
  if (!win) { toast('新窗口被浏览器拦截了：请允许本站弹出窗口'); return false; }
  try { win.focus(); } catch { /* ignore */ }
  return true;
}

/** 把资料窗口 URL 的参数还原成资料面板 spec（独立资料窗口启动 & 主窗口把独立窗口拼回来时共用） */
async function buildDocSpecFromDocWinParams(params) {
  const get = (k) => (typeof params?.get === 'function' ? (params.get(k) || '') : '');
  const mapId = get('mapId');
  const nodeId = get('nodeId');
  const docKind = get('docKind');
  const title = get('title') || '资料窗口';
  const url = get('url');
  const src = get('src');
  const clipStr = get('clip');
  let node = null;
  if (mapId && state.currentMapId !== mapId && state.maps.some((m) => m.id === mapId)) {
    try { await openMap(mapId, { pushHistory: false }); } catch (err) { console.warn('[weave] 资料窗口打开图谱失败', err?.message || err); }
  }
  if (mind && nodeId) node = findNodeInData(mind.nodeData, nodeId);
  if (docKind === 'image') {
    const img = node?.image || null;
    return { docKind: 'image', title: title || node?.topic || '图片', src: img?.url || src || url, caption: node?.topic || title };
  }
  if (docKind === 'player') {
    return { docKind: 'player', title, src, embedSrc: get('embed') };
  }
  let item = null;
  if (node && url) {
    const list = Array.isArray(node.media) ? node.media : [];
    const sameUrl = list.filter((m) => m && m.url === url);
    if (clipStr) {
      item = sameUrl.find((m) => { const c = getVideoClip(m); return c && `${c.start}-${c.end}` === clipStr; }) || null;
    }
    item = item || sameUrl[0] || null;
  }
  if (!item && url) item = { kind: docKind === 'video' ? 'video' : (docKind || 'text'), url, name: title || url };
  if (!item) return null;
  return materialDocSpec(item) || { docKind: materialDocKind(item), title: title || materialLabel(item), item };
}

/** docwin 页面启动：只打开这一份资料（渲染与主窗口资料窗口完全同一套 renderDocPanel） */
async function openDocWinFromParams() {
  document.body.classList.add('docwin-mode');
  const spec = await buildDocSpecFromDocWinParams(PAGE_PARAMS);
  if (!spec) {
    document.body.innerHTML = '<div style="padding:32px;font:14px/1.8 Microsoft YaHei,sans-serif;color:#526057">找不到这份资料（所在节点或附件可能已被删除）。</div>';
    return;
  }
  const panel = openDocPanel(spec, { float: true, floatRect: { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight } });
  try {
    const floatEl = panel?.element?.closest?.('.dock-float');
    if (floatEl) floatEl.classList.add('docwin-panel');
  } catch { /* ignore */ }
  document.title = '资料窗口 · ' + (spec.title || '资料');
}

/** 独立资料窗口被拖回主窗口 / 点「拼入主窗口」：主窗口把这份资料重新开成主窗口里的资料面板（停靠槽位 / 浮动） */
let dockingDocWin = false;
async function dockDocWindowIntoMain(payload) {
  if (IS_DOCWIN || dockingDocWin) return false;
  const rel = typeof payload === 'string' ? payload : String(payload?.url || '');
  if (!rel) return false;
  let q = null;
  try { q = new URL(rel, location.origin).searchParams; } catch { return false; }
  if (q.get('docwin') !== '1') return false;
  dockingDocWin = true;
  try {
    const spec = await buildDocSpecFromDocWinParams(q);
    if (!spec) { toast('没有找到要拼回来的资料（所在节点或附件可能已被删除）', 3200); return false; }
    const panel = openDocPanel(spec, { inPlace: true });
    if (!panel) return false;
    flashDocPanel(panel);
    toast('资料窗口已拼回主窗口（可拖动标题栏 · 拖到边缘分屏）', 2800);
    return true;
  } catch (err) {
    toast('拼回主窗口失败：' + (err?.message || err), 3400);
    return false;
  } finally {
    dockingDocWin = false;
  }
}

/** 独立资料窗口（docwin）里的「⧉ 拼入主窗口」按钮：通知主进程把资料交给主窗口并关掉本窗口 */
function dockThisDocWindowToMain() {
  const api = window.neuronDesktop?.dockDocWindowSelf;
  if (!api) { toast('当前环境不支持拼入主窗口（请从桌面版使用）', 2800); return; }
  Promise.resolve(api()).then((res) => {
    if (!res?.ok) toast('拼入主窗口失败：' + (res?.error || '没有找到主窗口'), 3200);
  }).catch((err) => toast('拼入主窗口失败：' + (err?.message || err), 3200));
}

// 在独立的浏览器窗口播放（/player）：可拖到副屏、与主窗口并排，主窗口关掉也能继续播
function openPlayerWindow(item, startAt = 0) {
  if (!item) return null;
  const url = playerUrlForItem(item, startAt);
  if (!url) { toast('这个链接无法解析为播放器'); return null; }
  let win = null;
  try {
    win = window.open(url, '_blank', 'width=680,height=460,menubar=no,toolbar=no,location=no,status=no,resizable=yes,scrollbars=yes');
  } catch { /* ignore */ }
  if (!win) {
    toast('新窗口被浏览器拦截了：请允许本站弹出窗口');
    return null;
  }
  try { win.focus(); } catch { /* ignore */ }
  return win;
}

// 兼容旧入口：打开图片 = 打开一个图片资料窗口
function openLightbox(src, { caption } = {}) {
  if (!src) return null;
  closeRichMenu();
  closeImgMenu();
  state.lightboxSrc = src;
  const panel = openDocPanel({ docKind: 'image', title: caption || '图片', src, caption: caption || '' });
  return panel;
}

// ---------------- 图片 / GIF：单击在知识图谱原位放大（不离开画布、不打断阅读）；Shift+单击才进资料窗口 ----------------
let inlineImgZoomEl = null;
let inlineImgZoomSrc = '';

function closeInlineImgZoom() {
  if (!inlineImgZoomEl || !inlineImgZoomEl.classList.contains('open')) return false;
  inlineImgZoomEl.classList.remove('open');
  inlineImgZoomSrc = '';
  return true;
}

const IZ_CAP_H = 27; // 底部说明条固定高度（与 style.css .iiz-cap 一致）
/** 以图片当前位置为中心放大展开；点击任意处 / 滚轮 / Esc 关闭。再次点击同一图片也关闭
 *  注意：图片按显式像素宽高渲染（不靠 flex 百分比高度），盒子总高 = 图片高 + 说明条高，再宽的横条图也不会被挤成一条细线 */
function toggleInlineImgZoom({ src, rect, caption = '' }) {
  if (!src) return;
  if (inlineImgZoomEl?.classList.contains('open') && inlineImgZoomSrc === src) {
    closeInlineImgZoom();
    return;
  }
  if (!inlineImgZoomEl) {
    const layer = document.createElement('div');
    layer.id = 'inlineImgZoom';
    layer.className = 'inline-img-zoom';
    layer.setAttribute('role', 'dialog');
    layer.setAttribute('aria-label', '图片原位放大预览');
    layer.innerHTML = '<div class="iiz-box"><img class="iiz-img" alt=""><div class="iiz-cap"></div></div>';
    layer.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); closeInlineImgZoom(); });
    layer.addEventListener('wheel', (e) => { e.preventDefault(); closeInlineImgZoom(); }, { passive: false });
    layer.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); });
    document.body.appendChild(layer);
    inlineImgZoomEl = layer;
  }
  const layer = inlineImgZoomEl;
  const img = layer.querySelector('.iiz-img');
  const cap = layer.querySelector('.iiz-cap');
  const box = layer.querySelector('.iiz-box');
  inlineImgZoomSrc = src;
  img.alt = caption || '图片';
  cap.textContent = (caption ? caption + ' · ' : '') + '单击任意处关闭';
  const vw = window.innerWidth, vh = window.innerHeight, pad = 14;
  const r = rect && rect.width > 8 && rect.height > 8 ? rect : { left: vw / 2 - 80, top: vh / 2 - 60, width: 160, height: 120 };
  const place = () => {
    // 还没加载完时先用节点里的显示尺寸占位，加载完再按自然尺寸重排一次
    const nw = img.naturalWidth > 0 ? img.naturalWidth : (r.width || 320);
    const nh = img.naturalHeight > 0 ? img.naturalHeight : (r.height || 240);
    const ratio = nw > 0 && nh > 0 ? nw / nh : 1;
    const maxW = Math.max(160, Math.min(960, vw - pad * 2));
    const maxImgH = Math.max(120, vh - pad * 2 - IZ_CAP_H - 2);
    // 至少比节点里大一点（放大），但不超过原图自然尺寸（小图不会被拉糊）和视口上限
    let iw = Math.min(Math.max(nw, Math.round(r.width * 1.15)), maxW);
    let ih = iw / ratio;
    if (ih > maxImgH) { ih = maxImgH; iw = Math.max(120, Math.round(ih * ratio)); }
    iw = Math.round(Math.max(48, iw));
    ih = Math.round(Math.max(18, Math.min(maxImgH, iw / ratio)));
    const boxW = iw + 2; // 左右 1px 边框（box-sizing: border-box）
    const boxH = ih + IZ_CAP_H + 2;
    const cx = Math.min(vw - pad, Math.max(pad, r.left + r.width / 2));
    const cy = Math.min(vh - pad, Math.max(pad, r.top + r.height / 2));
    const left = Math.min(Math.max(pad, cx - boxW / 2), Math.max(pad, vw - pad - boxW));
    const top = Math.min(Math.max(pad, cy - boxH / 2), Math.max(pad, vh - pad - boxH));
    img.style.width = iw + 'px';
    img.style.height = ih + 'px';
    box.style.left = Math.round(left) + 'px';
    box.style.top = Math.round(top) + 'px';
    box.style.width = Math.round(boxW) + 'px';
    box.style.height = Math.round(boxH) + 'px';
  };
  img.onload = place;
  img.src = src;
  // 先给个安全占位，避免加载完成前盒子是 0 高
  box.style.left = Math.round(r.left) + 'px';
  box.style.top = Math.round(r.top) + 'px';
  box.style.width = Math.round(r.width + 2) + 'px';
  box.style.height = Math.round(r.height + IZ_CAP_H + 2) + 'px';
  img.style.width = Math.round(r.width) + 'px';
  img.style.height = Math.round(r.height) + 'px';
  box.classList.add('ready');
  layer.classList.add('open');
  place();
}

/** 统一处理图片点击：Shift+单击 → 资料窗口；普通单击 → 原位放大查看；编辑模式只选中等手柄缩放 */
function clickNodeImageForZoom({ src, rect, caption, shiftKey, editMode }) {
  if (editMode) return 'edit';
  if (shiftKey) { openMaterialInDoc({ kind: 'image', url: src, name: caption || '图片' }); return 'doc'; }
  toggleInlineImgZoom({ src, rect, caption });
  return 'inline';
}

/** Esc：先关最上层的浮动资料窗口（返回 true 表示已处理） */
function closeTopDocLayer() {
  const layer = els.dockFloatLayer;
  if (!layer || !dock) return false;
  const floats = [...layer.querySelectorAll('.dock-float')]
    .filter((f) => dock.getPanel(f.dataset.panel)?.kind === 'doc')
    .sort((a, b) => Number(b.style.zIndex || 0) - Number(a.style.zIndex || 0));
  if (!floats.length) return false;
  const id = floats[0].dataset.panel;
  dock.close(id);
  return true;
}

// ---------------- 节点图片：左键选中 + 拖拽缩放；右键查看大图 / 复制 ----------------
const IMG_MIN_W = 48;
const IMG_MAX_W = 440;
const IMG_MAX_H = 680;

function openImgMenu(ctx, x, y) {
  if (!els.imgMenu) return;
  closeMediaRowMenu();
  closeAssetMenu();
  closeFolderMenu();
  closeLinkMenu();
  closeQuickMenu();
  updateEditMenuLabels();
  const local = isLocalAssetUrl(ctx?.src);
  els.imLocate?.classList.toggle('hidden', !local);
  els.imCopyPath?.classList.toggle('hidden', !local);
  state.imgMenuCtx = ctx;
  hideCtxFlyoutNow();
  for (const el of els.imgMenu.querySelectorAll('[data-ml-img-link]')) el.remove();
  // 图片也属于节点：右键图片时若节点有跳转链接，同样给出「跳转链接 / 打开链接（独立窗口）」
  const links = ctx?.nodeId ? getNodeMenuLinks(ctx.nodeId, findNodeElement(ctx.nodeId)?.nodeObj) : [];
  if (links.length) {
    const sep = make('div', 'im-sep');
    sep.dataset.mlImgLink = '1';
    els.imgMenu.appendChild(sep);
    const head = make('div', 'im-head', `节点跳转链接（${links.length}）`);
    head.dataset.mlImgLink = '1';
    els.imgMenu.appendChild(head);
    const nodeLinkCount = links.filter((l) => l.type === 'node').length;
    const linkKinds = [['jump', '🔗', '跳转链接'], ...(nodeLinkCount ? [['send', '⇄', '在指定窗口显示（不跳转）']] : []), ['open', '🪟', '打开链接（独立窗口）']];
    for (const [kind, ico, label] of linkKinds) {
      const btn = make('button', 'im-item im-link-sub');
      const count = kind === 'send' ? nodeLinkCount : links.length;
      setIconLabel(btn, `${ico} ${label}（${count}） ›`, EMOJI_TO_WI[ico] || 'link');
      btn.type = 'button';
      btn.dataset.mlImgLink = '1';
      btn.addEventListener('mouseenter', () => showCtxFlyout(btn, kind, ctx.nodeId));
      btn.addEventListener('mouseleave', () => scheduleHideCtxFlyout());
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        showCtxFlyout(btn, kind, ctx.nodeId);
      });
      els.imgMenu.appendChild(btn);
    }
  }
  els.imgMenu.classList.remove('hidden');
  const rect = els.imgMenu.getBoundingClientRect();
  const left = Math.max(8, Math.min(x, window.innerWidth - rect.width - 8));
  const top = Math.max(8, Math.min(y, window.innerHeight - rect.height - 8));
  els.imgMenu.style.left = left + 'px';
  els.imgMenu.style.top = top + 'px';
}

function closeImgMenu() {
  if (!els.imgMenu) return;
  hideCtxFlyoutNow();
  els.imgMenu.classList.add('hidden');
  state.imgMenuCtx = null;
}

async function copyImageToClipboard(ctx) {
  if (!ctx?.src) return;
  if (!navigator.clipboard || typeof navigator.clipboard.write !== 'function' || typeof ClipboardItem === 'undefined') {
    toast('当前浏览器不支持直接复制图片：可先「查看大图」再右键另存');
    return;
  }
  try {
    const res = await fetch(ctx.src);
    if (!res.ok) throw new Error('读取图片失败');
    const blob = await res.blob();
    let png = blob;
    if (blob.type !== 'image/png') {
      png = await new Promise((resolve, reject) => {
        const canvas = document.createElement('canvas');
        const img = new Image();
        img.onload = () => {
          try {
            canvas.width = img.naturalWidth || 1;
            canvas.height = img.naturalHeight || 1;
            canvas.getContext('2d').drawImage(img, 0, 0);
            canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('转换成 PNG 失败'))), 'image/png');
          } catch (err) { reject(err); }
        };
        img.onerror = () => reject(new Error('图片加载失败'));
        img.src = ctx.src;
      });
    }
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
    toast('已复制图片，可直接粘贴到其它软件');
  } catch (err) {
    toast('复制图片失败：' + (err?.message || err));
  }
}

function placeImageResizer(tpc, img, handle) {
  const scale = mind?.scaleVal || 1;
  const tr = tpc.getBoundingClientRect();
  const ir = img.getBoundingClientRect();
  handle.style.left = Math.max(0, (ir.right - tr.left) / scale - 9) + 'px';
  handle.style.top = Math.max(0, (ir.bottom - tr.top) / scale - 9) + 'px';
}

// 只有「当前选中的节点」的图片右下角出现缩放手柄；换选 / 取消选中 / 节点重建后自动同步
// 编辑模式：图片 / 视频节点进入后可拖右下角手柄缩放；左键不再放大/播放
function updateEditMenuLabels() {
  const on = Boolean(state.editMode);
  const imgText = on ? '退出编辑模式（图片恢复单击放大）' : '进入编辑模式（拖动调整图片大小）';
  const videoText = on ? '退出编辑模式（视频恢复单击播放）' : '进入编辑模式（拖动调整视频大小）';
  const ico = on ? 'play' : 'pencil';
  if (els.imEdit) setWiText(els.imEdit, ico, imgText);
  if (els.mrEdit) setWiText(els.mrEdit, ico, videoText);
  if (els.amEdit) setWiText(els.amEdit, ico, videoText);
  document.body.classList.toggle('edit-mode', on);
  els.map?.classList.toggle('edit-mode', on);
}

function applyEditModeUI() {
  updateEditMenuLabels();
  syncImageResizer();
}

function setEditMode(on, { selectId = null } = {}) {
  const next = Boolean(on);
  state.editMode = next;
  try { localStorage.setItem('mindlink.editMode', next ? '1' : '0'); } catch { /* ignore */ }
  if (next && selectId) {
    const el = findNodeElement(selectId);
    if (el?.nodeObj) selectTpc(el);
  }
  applyEditModeUI();
  scheduleRelink();
}

function toggleEditMode(nodeId = null, kind = 'image') {
  const next = !state.editMode;
  setEditMode(next, { selectId: nodeId });
  if (next) {
    toast(`编辑模式已开启：左键选中${kind === 'video' ? '视频' : '图片'}，拖右下角蓝色手柄调整大小；右键可退出（Esc 也可退出）`, 3600);
  } else {
    toast('已退出编辑模式：图片单击恢复放大、视频单击恢复播放');
  }
}

// 编辑文字时：MindElixir 的 #input-box 会复制节点的边框 / 底色 / 圆角，盖在文字区上变成「第二个带框的卡片」，
// 有图片 / 视频的节点看起来就像两个节点拼在一起。这里把编辑框改成透明、宽度对齐文字区，
// 让它只作为卡片内部的文字编辑区（整张节点卡片仍是同一个框）。
// 宽度按隐藏 .text 的实际宽度 + 卡片左右内边距 / 边框计算（不再直接拿 offsetWidth：
// offsetWidth 取整后会比文字内容窄 1~2px，输入框里文字会提前换行，看起来像两行错位）。
function fitEditBoxToNode() {
  const box = document.getElementById('input-box');
  if (!box) return;
  const tpc = state.editingNodeId ? findNodeElement(state.editingNodeId) : null;
  if (!tpc) {
    box.classList.remove('ml-edit-inline');
    box.style.removeProperty('width');
    box.style.removeProperty('max-width');
    box.style.removeProperty('min-width');
    return;
  }
  if (!box.classList.contains('ml-edit-inline')) box.classList.add('ml-edit-inline');
  const textEl = tpc.querySelector(':scope > .text');
  const scale = mind?.scaleVal || 1;
  const cs = getComputedStyle(tpc);
  const padX = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
  const bordX = (parseFloat(cs.borderLeftWidth) || 0) + (parseFloat(cs.borderRightWidth) || 0);
  const contentW = textEl ? textEl.getBoundingClientRect().width / scale : 0;
  // +1px 容差避免亚像素取整造成输入框比卡片窄一点而提前折行
  const w = contentW > 0 ? Math.ceil(contentW + padX + bordX) + 1 : Math.round(tpc.offsetWidth);
  const nextW = Math.max(24, w) + 'px';
  if (box.style.width !== nextW) box.style.width = nextW;
  const maxW = cs.maxWidth && cs.maxWidth !== 'none' ? cs.maxWidth : '';
  if (box.style.maxWidth !== maxW) box.style.maxWidth = maxW;
  if (box.style.minWidth !== '0px') box.style.minWidth = '0px';
}

// 读取编辑框草稿纯文本：用 textContent 而不是 innerText，避免可视折行被当成换行写回节点
function editBoxDraftText(box) {
  return String(box?.textContent ?? '').replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ');
}

// ---------------- 编辑节点文字时实时自适应节点大小 ----------------
// MindElixir 进入编辑会把节点里的 .text 变透明，再在上面绝对定位一个 #input-box；
// 卡片宽度 / 高度仍按旧文字算，所以输入过程中节点不会跟着变，要等 Enter / 失焦提交才调整。
// 这里边输入边把草稿同步回隐藏的 .text，让 flex 布局即时重排；下一帧对齐编辑框宽度并重画连线。
let liveEditFrame = 0;
function restoreEditPreview(tpc) {
  if (!tpc) return;
  const textEl = tpc.querySelector(':scope > .text');
  if (textEl) {
    textEl.textContent = String(tpc.nodeObj?.topic ?? '');
    delete textEl.dataset.mlRich;
    renderRichInto(textEl, tpc.nodeObj);
  }
  tpc.classList.toggle('has-text', Boolean(String(tpc.nodeObj?.topic ?? '').trim()));
}

function syncEditLiveResize() {
  const box = document.getElementById('input-box');
  if (!box || !state.editingNodeId) return;
  const tpc = findNodeElement(state.editingNodeId);
  if (!tpc) return;
  const textEl = tpc.querySelector(':scope > .text');
  if (!textEl) return;
  const raw = editBoxDraftText(box);
  const text = raw.trim();
  if (textEl.textContent !== text) {
    textEl.textContent = text;
    delete textEl.dataset.mlRich; // 草稿是纯文本，别留下旧的富文本签名
  }
  const hasText = Boolean(text);
  if (tpc.classList.contains('has-text') !== hasText) tpc.classList.toggle('has-text', hasText);
  if (liveEditFrame) return;
  liveEditFrame = requestAnimationFrame(() => {
    liveEditFrame = 0;
    if (!document.getElementById('input-box')) return;
    fitEditBoxToNode();
    try { mind?.linkDiv?.(); } catch { /* ignore */ }
  });
}

function setupEditLiveResize() {
  if (typeof document === 'undefined') return;
  const onEdit = (e) => {
    if (!e.target || e.target.id !== 'input-box') return;
    syncEditLiveResize();
  };
  document.addEventListener('input', onEdit, true);
  document.addEventListener('compositionupdate', onEdit, true);
  // 失焦发生在库的 blur 处理器之前（捕获阶段）：先把卡片文字恢复成真实内容
  // （提交成功时库随后会写入新文字；Esc 取消 / 没改动时就不会残留草稿预览）
  document.addEventListener('blur', (e) => {
    const box = e.target;
    if (!(box instanceof Element) || box.id !== 'input-box') return;
    const tpc = state.editingNodeId ? findNodeElement(state.editingNodeId) : null;
    restoreEditPreview(tpc);
  }, true);
}

function syncImageResizer() {
  if (!mind || !els.map) return;
  if (state.readingMode) {
    // 阅读模式：移除图片 / 视频的缩放手柄（拖动热点）
    for (const h of els.map.querySelectorAll('.img-resizer, .media-resizer')) h.remove();
    return;
  }
  const selected = els.map.querySelector('.me-tpc.selected');
  const edit = Boolean(state.editMode);
  // 图片：平时只给选中的图片节点手柄；编辑模式给所有图片节点手柄
  const wantImgs = new Set();
  for (const tpc of els.map.querySelectorAll('.me-tpc')) {
    if (!tpc.querySelector(':scope > img')) continue;
    if (state.editingNodeId && tpc.nodeObj?.id === state.editingNodeId) continue; // 正在改文字：先不显示图片缩放手柄，免得和编辑区叠在一起
    if (edit || tpc === selected) wantImgs.add(tpc);
  }
  for (const h of els.map.querySelectorAll('.img-resizer')) {
    if (!wantImgs.has(h.parentElement)) h.remove();
  }
  for (const tpc of wantImgs) {
    const img = tpc.querySelector(':scope > img');
    if (!img) continue;
    let handle = tpc.querySelector(':scope > .img-resizer');
    if (!handle) {
      handle = make('div', 'img-resizer');
      handle.title = '拖动调整图片大小（等比缩放）';
      handle.addEventListener('pointerdown', (e) => startImageResize(e, tpc, handle));
      tpc.appendChild(handle);
    }
    placeImageResizer(tpc, img, handle);
  }
  // 视频：仅编辑模式给所有本地视频节点手柄
  const wantVideos = new Set();
  if (edit) {
    for (const wrap of els.map.querySelectorAll('.ml-video-wrap')) {
      if (wrap.__mlItem?.kind === 'video') wantVideos.add(wrap);
    }
  }
  for (const h of els.map.querySelectorAll('.media-resizer')) {
    if (!wantVideos.has(h.parentElement)) h.remove();
  }
  for (const wrap of wantVideos) {
    let handle = wrap.querySelector(':scope > .media-resizer');
    if (!handle) {
      handle = make('div', 'media-resizer');
      handle.title = '拖动调整视频大小（等比缩放）';
      handle.addEventListener('pointerdown', (e) => startVideoResize(e, wrap, handle));
      wrap.appendChild(handle);
    }
  }
}

function startImageResize(e, tpc, handle) {
  if (e.button !== 0 || !mind || !tpc.nodeObj?.image) return;
  const img = tpc.querySelector(':scope > img');
  if (!img) return;
  e.preventDefault();
  e.stopPropagation();
  const cur = tpc.nodeObj.image;
  const startW = Math.max(IMG_MIN_W, Number(cur.width) || img.offsetWidth || 240);
  const startH = Math.max(16, Number(cur.height) || img.offsetHeight || 160);
  const ratio = img.naturalWidth && img.naturalHeight ? img.naturalWidth / img.naturalHeight : startW / startH;
  const scale = mind.scaleVal || 1;
  const startX = e.clientX;
  let nextW = startW;
  let nextH = startH;
  handle.classList.add('dragging');
  try { handle.setPointerCapture(e.pointerId); } catch { /* ignore */ }
  const onMove = (ev) => {
    if (ev.pointerId !== e.pointerId) return;
    const dx = (ev.clientX - startX) / scale;
    let w = Math.min(IMG_MAX_W, Math.max(IMG_MIN_W, Math.round(startW + dx)));
    let h = Math.max(16, Math.round(w / ratio));
    if (h > IMG_MAX_H) {
      h = IMG_MAX_H;
      w = Math.max(IMG_MIN_W, Math.round(h * ratio));
    }
    nextW = w;
    nextH = h;
    img.style.width = w + 'px';
    img.style.height = h + 'px';
    placeImageResizer(tpc, img, handle);
  };
  const onUp = (ev) => {
    if (ev.pointerId !== e.pointerId) return;
    handle.classList.remove('dragging');
    handle.removeEventListener('pointermove', onMove);
    handle.removeEventListener('pointerup', onUp);
    handle.removeEventListener('pointercancel', onUp);
    if (nextW === startW && nextH === startH) return;
    try {
      const el = findNodeElement(tpc.nodeObj.id) || tpc;
      if (!el?.nodeObj?.image) return;
      mind.reshapeNode(el, { image: { ...el.nodeObj.image, width: nextW, height: nextH } });
      applyNodeEnhancements();
      renderInspector();
      toast(`图片已调整为 ${nextW}×${nextH}`);
    } catch (err) {
      toast('调整图片大小失败：' + err.message);
    }
  };
  handle.addEventListener('pointermove', onMove);
  handle.addEventListener('pointerup', onUp);
  handle.addEventListener('pointercancel', onUp);
}

function startVideoResize(e, wrap, handle) {
  if (e.button !== 0 || !mind || !wrap) return;
  const tpc = wrap.closest?.('.me-tpc');
  const node = tpc?.nodeObj;
  const item = wrap.__mlItem;
  if (!tpc || !node || !item) return;
  e.preventDefault();
  e.stopPropagation();
  const video = wrap.querySelector('video');
  const startW = Math.max(120, Number(item.width) || wrap.offsetWidth || 260);
  const startH = Math.max(60, Number(item.height) || wrap.offsetHeight || Math.round(startW * 0.5625));
  const vw = video?.videoWidth || 0;
  const vh = video?.videoHeight || 0;
  const ratio = vw && vh ? vw / vh : (startW / startH) || 16 / 9;
  const scale = mind.scaleVal || 1;
  const startX = e.clientX;
  let nextW = startW;
  let nextH = startH;
  handle.classList.add('dragging');
  try { handle.setPointerCapture(e.pointerId); } catch { /* ignore */ }
  const onMove = (ev) => {
    if (ev.pointerId !== e.pointerId) return;
    const dx = (ev.clientX - startX) / scale;
    let w = Math.min(960, Math.max(120, Math.round(startW + dx)));
    let h = Math.round(w / ratio);
    if (h > 760) {
      h = 760;
      w = Math.max(120, Math.round(h * ratio));
    }
    nextW = w;
    nextH = h;
    wrap.style.width = w + 'px';
    wrap.style.height = h + 'px';
    wrap.style.maxWidth = 'none';
    if (video) {
      video.style.height = '100%';
      video.style.maxHeight = 'none';
      video.style.objectFit = 'contain';
    }
    tpc.style.maxWidth = Math.max(320, w + 32) + 'px';
    scheduleRelink();
  };
  const onUp = (ev) => {
    if (ev.pointerId !== e.pointerId) return;
    handle.classList.remove('dragging');
    handle.removeEventListener('pointermove', onMove);
    handle.removeEventListener('pointerup', onUp);
    handle.removeEventListener('pointercancel', onUp);
    if (nextW === startW && nextH === startH) return;
    item.width = nextW;
    item.height = nextH;
    // 父视频调整大小后：它的片段子节点（含孙片段）一起跟随（自己单独拖过不同尺寸的片段保持不动）
    let followed = 0;
    eachClipDescendantMedia(node, item.url, (m) => {
      const hasOwn = Number(m.width) > 0 || Number(m.height) > 0;
      if (!hasOwn || (Number(m.width) === startW && Number(m.height) === startH)) {
        m.width = nextW;
        m.height = nextH;
        followed++;
      }
    });
    if (followed) scheduleApply();
    if (state.selectedNodeId !== node.id) {
      state.selectedNodeId = node.id;
      try { mind?.selectNode(tpc, false); } catch { /* ignore */ }
      renderInspector();
    }
    scheduleSave();
    scheduleRelink();
    syncImageResizer();
    toast(followed ? `视频已调整为 ${nextW}×${nextH}（${followed} 个片段子节点同步）` : `视频已调整为 ${nextW}×${nextH}`);
  };
  handle.addEventListener('pointermove', onMove);
  handle.addEventListener('pointerup', onUp);
  handle.addEventListener('pointercancel', onUp);
}

// ---------------- 节点 DOM 增强：富文本 + 视频/文档 ----------------
let applyScheduled = false;
function scheduleApply() {
  if (applyScheduled) return;
  applyScheduled = true;
  requestAnimationFrame(() => {
    applyScheduled = false;
    try { applyNodeEnhancements(); } catch (err) { console.warn('[mindlink] 节点渲染失败', err); }
  });
}

function syncRichNodeData(node) {
  if (!node || !Array.isArray(node.rich)) return false;
  const norm = normalizeRuns(node.rich);
  if (!norm.length) {
    delete node.rich;
    return true;
  }
  const topic = String(node.topic ?? '');
  const plain = runsToPlain(norm);
  if (plain === topic) {
    if (hasRichFormat(norm)) node.rich = norm;
    else delete node.rich;
    return false;
  }
  // 用户手工改过文字：把改动映射到 runs 上，保住未改动部分的格式
  const next = diffRuns(norm, topic);
  if (next.length && hasRichFormat(next)) node.rich = next;
  else delete node.rich;
  return true;
}

function inlineResourceForRun(node, r) {
  if (!r || !r.r || !node || !Array.isArray(node.media)) return null;
  const hit = node.media.find((m) => m && m.id === r.r && m.inline === true);
  return hit && inlineMountableItem(hit) ? hit : null;
}

function renderRichInto(textEl, node) {
  const rich = validRichForNode(node);
  if (!rich) {
    if (textEl.dataset.mlRich) {
      textEl.textContent = String(node.topic ?? '');
      delete textEl.dataset.mlRich;
    }
    return;
  }
  // 签名含行内挂载资源的元信息：资源改名 / 类型变化时也要重绘（否则只改 media 不改 rich 会不刷新）
  const sig = JSON.stringify(rich) + '|' + JSON.stringify(rich.map((r) => {
    if (!r.r) return null;
    const item = inlineResourceForRun(node, r);
    return item ? [item.id, materialDef(item).kind, materialTitle(item)] : [r.r, null];
  }));
  if (textEl.dataset.mlRich === sig) return;
  textEl.textContent = '';
  for (const r of rich) {
    let el;
    const resItem = inlineResourceForRun(node, r);
    if (resItem) {
      // 行内挂载的资源（文档 / 文件夹位置 / 网页链接 / 视频链接 / 音频）：同款 span，避免 <a> 抢走拖选文字
      el = document.createElement('span');
      el.className = 'ml-ilink ml-rlink';
      el.setAttribute('role', 'link');
      el.dataset.mlRes = resItem.id;
      el.dataset.mlResKind = materialDef(resItem).kind;
      el.style.setProperty('--ml-ico', `url('/static/icons/ui-${inlineResourceIconName(resItem)}.png')`);
      el.title = inlineResourceHint(resItem);
    } else if (r.l) {
      // 用 span 而不是 <a>：避免浏览器原生链接拖拽抢走文字选区
      el = document.createElement('span');
      // 注意：不要加 tabindex，否则 Chrome 里从链接文字内部按下鼠标无法拖选文字
      const external = !r.l.startsWith('mindlink://');
      el.className = 'ml-ilink' + (external ? ' ml-ilink-ext' : '');
      el.setAttribute('role', 'link');
      el.dataset.mlLink = r.l;
      el.title = external
        ? '网页链接 · 单击：系统浏览器打开 · Shift+单击：新标签页打开'
        : '跳转链接 · 单击：当前窗口跳转 · Shift+单击：新窗口打开 · Alt+单击：在指定窗口显示 · 右键：更多';
    } else {
      el = document.createElement('span');
    }
    el.textContent = r.t;
    if (r.b) el.style.fontWeight = '700';
    if (r.c) el.style.color = r.c;
    textEl.appendChild(el);
  }
  textEl.dataset.mlRich = sig;
}

// ---------------- 视频学习：区域标签（片段播放）+ 本地字幕（SRT/VTT） ----------------
function findMediaOwnerByUrl(url) {
  if (!url || !els.map) return null;
  for (const tpc of els.map.querySelectorAll('.me-tpc')) {
    const node = tpc.nodeObj;
    const item = (Array.isArray(node?.media) ? node.media : []).find((m) => m && m.url === url);
    if (item) return { node, item, el: tpc };
  }
  return null;
}

// 同一个视频源可能挂在多个节点上（片段子节点共用原视频）：优先按「url + clip 区间」找到精确的那一份附件
function sameMediaClip(a, b) {
  const ca = normalizeVideoClip(a?.clip);
  const cb = normalizeVideoClip(b?.clip);
  if (!ca && !cb) return true;
  if (!ca || !cb) return false;
  return Math.abs(ca.start - cb.start) < 0.01 && Math.abs(ca.end - cb.end) < 0.01;
}

function findMediaOwnerForItem(item) {
  if (!item || !els.map) return null;
  for (const tpc of els.map.querySelectorAll('.me-tpc')) {
    const node = tpc.nodeObj;
    const list = Array.isArray(node?.media) ? node.media : [];
    const hit = list.find((m) => m && m.url === item.url && sameMediaClip(m, item));
    if (hit) return { node, item: hit, el: tpc };
  }
  return findMediaOwnerByUrl(item.url);
}

function getVideoClip(item) {
  return normalizeVideoClip(item?.clip);
}

/**
 * 片段视频的「有效设置」：优先用片段自己的 width / height / subtitle；
 * 没设置时沿父链找同一视频的祖先（老版本创建的片段节点也能自动跟随父节点设置）。
 */
function effectiveVideoMeta(node, item) {
  const out = {
    width: Number(item?.width) > 0 ? Number(item.width) : 0,
    height: Number(item?.height) > 0 ? Number(item.height) : 0,
    subtitle: item?.subtitle?.url ? item.subtitle : null,
  };
  if (!getVideoClip(item)) return out;
  let cur = node?.parent;
  while (cur) {
    const src = (Array.isArray(cur.media) ? cur.media : []).find((m) => m && m.url === item.url);
    if (src) {
      if (!out.width && Number(src.width) > 0) out.width = Number(src.width);
      if (!out.height && Number(src.height) > 0) out.height = Number(src.height);
      if (!out.subtitle && src.subtitle?.url) out.subtitle = src.subtitle;
      if (out.width && out.height && out.subtitle) break;
    }
    cur = cur.parent;
  }
  return out;
}

function eachClipDescendantCount(node, url) {
  let n = 0;
  eachClipDescendantMedia(node, url, () => { n++; });
  return n;
}

/** 遍历某个节点下所有片段子节点（递归）里与 url 相同的视频附件：用于字幕继承 / 移除同步 */
function eachClipDescendantMedia(node, url, fn) {
  for (const c of Array.isArray(node?.children) ? node.children : []) {
    for (const m of Array.isArray(c?.media) ? c.media : []) {
      if (m && m.url === url && getVideoClip(m)) fn(m);
    }
    eachClipDescendantMedia(c, url, fn);
  }
}

/** 视频的区域标签 / 字幕变化后：重绘画布上同视频的节点内区域条 + 通知资料窗口刷新 + 刷新右侧面板 */
function refreshVideoStudyUi(url, nodeId = null) {
  if (url) {
    for (const tpc of els.map.querySelectorAll('.me-tpc')) {
      const node = tpc.nodeObj;
      if (nodeId && node?.id !== nodeId) continue;
      if ((node?.media || []).some((m) => m?.url === url)) renderNodeMedia(tpc, node);
    }
  }
  try { renderInspector(); } catch { /* ignore */ }
  try { window.dispatchEvent(new CustomEvent('neuron:video-meta-changed', { detail: { url } })); } catch { /* ignore */ }
}

/** 给 <video> 挂上外挂字幕轨（挂载在节点内或资料窗口的同一个视频元素都可用） */
function attachVideoSubtitleTrack(video, item) {
  const sub = item?.subtitle;
  if (!video || !sub?.url) return;
  const track = document.createElement('track');
  track.kind = 'subtitles';
  track.label = '字幕';
  track.srclang = 'zh';
  track.src = sub.url;
  track.default = true;
  track.addEventListener('load', () => {
    try { track.track.mode = 'showing'; } catch { /* ignore */ }
    try { video.__clipSync?.(); } catch { /* ignore */ }
  });
  video.appendChild(track);
}

/**
 * 片段子节点：给 <video> 装上区间守卫（与父节点共用同一份原视频，只播放 [start, end] 这一段）。
 * 播到终点自动暂停（loop=true 时回到起点继续播）；用原生进度条拖出区间时自动夹回。
 * 返回 guard 对象（guard.loop 控制循环），没有 clip 时返回 null。
 */
function attachVideoClipGuard(video, item) {
  if (!video) return null;
  const clip = getVideoClip(item);
  if (!clip) return null;
  if (video.__vClipGuard) return video.__vClipGuard;
  const guard = { start: clip.start, end: clip.end, loop: false, ready: false, armed: true };
  const syncBounds = () => {
    const b = videoClipBounds(item.clip, video.duration || Infinity);
    if (b) { guard.start = b.start; guard.end = b.end; }
  };
  const toStart = () => { try { video.currentTime = guard.start; } catch { /* ignore */ } };
  // 只在首次定位阶段（还没播放过）把播放头摆到片段起点；播放结束后延迟触发的 canplay / loadeddata 不能把画面拉回起点
  const onMeta = () => {
    syncBounds();
    guard.ready = true;
    if (!guard.armed) return;
    if (video.currentTime < guard.start - 0.005) { toStart(); return; }
    if (video.currentTime < guard.end - 0.02) guard.armed = false;
  };
  const onPlay = () => {
    syncBounds();
    guard.ready = true;
    guard.armed = false;
    const t = video.currentTime;
    if (t < guard.start - 0.005 || t >= guard.end - 0.04) toStart();
  };
  const onTime = () => {
    if (!guard.ready) return;
    if (video.currentTime >= guard.end - 0.04) {
      if (guard.loop && guard.end > guard.start + 0.03) { toStart(); return; }
      try { video.pause(); } catch { /* ignore */ }
      try { video.currentTime = guard.end; } catch { /* ignore */ }
    }
  };
  const onSeeked = () => {
    if (!guard.ready) return;
    if (video.currentTime < guard.start - 0.005) toStart();
    else if (video.currentTime > guard.end + 0.05) { try { video.currentTime = guard.end; } catch { /* ignore */ } }
  };
  video.addEventListener('loadedmetadata', onMeta);
  video.addEventListener('loadeddata', onMeta);
  video.addEventListener('canplay', onMeta);
  video.addEventListener('durationchange', onMeta);
  video.addEventListener('play', onPlay);
  video.addEventListener('timeupdate', onTime);
  video.addEventListener('seeked', onSeeked);
  video.__vClipGuard = guard;
  if (video.readyState >= 1) onMeta();
  return guard;
}

/** 把 <input type=range> 的滑块拖动夹在片段内：pointerdown 期间不让 timeupdate 把 value 抢回去 */
function bindClipSeekDrag(seek, endDrag) {
  seek.addEventListener('pointerdown', () => {
    const up = () => { window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up); endDrag(); };
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  });
}

/**
 * 片段子节点 / 片段资料的自定义播放器控制条：进度条与时间显示只覆盖片段本身（0 ~ end-start），
 * 不再显示原视频总时长（如 15:57）和整条进度条。宿主元素会加 clip-mode 类。
 */
function buildClipControls({ video, item, host, bigPlay = true }) {
  const clip = getVideoClip(item);
  if (!clip || !host || !video) return null;
  attachVideoClipGuard(video, item);
  video.controls = false; // 原生控制条只能显示整段原视频，片段改用自定义控制条
  host.classList.add('clip-mode');
  const bounds = () => videoClipBounds(item.clip, video.duration || Infinity) || clip;

  const bar = make('div', 'clip-ctl');
  const setCcIcon = (btn, name) => {
    btn.textContent = '';
    btn.appendChild(wi(name, 'no-mr'));
  };
  const playBtn = make('button', 'cc-btn cc-play');
  setCcIcon(playBtn, 'play');
  playBtn.type = 'button';
  playBtn.dataset.tip = '播放 / 暂停这一片段（也可以直接点画面）';
  const timeEl = make('span', 'cc-time');
  const curEl = make('span', 'cc-cur', '0:00');
  const durEl = make('span', 'cc-dur', formatClipTime(clip.end - clip.start));
  timeEl.append(curEl, make('span', 'cc-sep', ' / '), durEl);
  const seek = document.createElement('input');
  seek.type = 'range';
  seek.className = 'cc-seek';
  seek.min = '0';
  seek.step = '0.01';
  seek.value = '0';
  seek.setAttribute('aria-label', '片段进度');
  seek.dataset.tip = '片段进度条：范围只覆盖当前片段（0 ~ 片段时长），拖不出片段外';
  const ccBtn = make('button', 'cc-btn cc-cc', 'CC');
  ccBtn.type = 'button';
  ccBtn.dataset.tip = '字幕开 / 关（片段视频沿用同一份字幕）';
  const muteBtn = make('button', 'cc-btn cc-mute');
  setCcIcon(muteBtn, 'volume');
  muteBtn.type = 'button';
  muteBtn.dataset.tip = '静音 / 取消静音';
  const fsBtn = make('button', 'cc-btn cc-full');
  setCcIcon(fsBtn, 'expand');
  fsBtn.type = 'button';
  fsBtn.dataset.tip = '全屏播放（片段控制条一起全屏）';
  bar.append(playBtn, timeEl, seek, ccBtn, muteBtn, fsBtn);
  host.appendChild(bar);

  let big = null;
  if (bigPlay) {
    big = make('button', 'clip-bigplay');
    setCcIcon(big, 'play');
    big.type = 'button';
    big.dataset.tip = '播放这一片段';
    big.setAttribute('aria-label', '播放片段');
    host.appendChild(big);
  }

  let dragging = false;
  const sync = () => {
    const b = bounds();
    const dur = Math.max(0.01, b.end - b.start);
    const rel = Math.min(Math.max(0, (Number(video.currentTime) || 0) - b.start), dur);
    const paused = video.paused || video.ended;
    setCcIcon(playBtn, paused ? 'play' : 'pause');
    playBtn.dataset.state = paused ? 'paused' : 'playing';
    playBtn.dataset.tip = paused ? '播放这一片段（也可以直接点画面）' : '暂停（也可以直接点画面）';
    if (big) big.hidden = !paused;
    host.classList.toggle('clip-playing', !paused);
    curEl.textContent = formatClipTime(rel);
    durEl.textContent = formatClipTime(dur);
    if (!dragging) seek.value = String(rel);
    seek.max = String(Math.round(dur * 100) / 100);
    seek.style.setProperty('--p', (dur > 0 ? (rel / dur) * 100 : 0).toFixed(2) + '%');
    const isMuted = video.muted || video.volume === 0;
    if (muteBtn.dataset.state !== (isMuted ? 'muted' : 'on')) {
      muteBtn.dataset.state = isMuted ? 'muted' : 'on';
      setCcIcon(muteBtn, isMuted ? 'mute' : 'volume');
    }
    const hasSub = Boolean(item.subtitle?.url);
    ccBtn.hidden = !hasSub;
    const tr = hasSub ? video.querySelector('track[src]')?.track : null;
    ccBtn.classList.toggle('on', Boolean(hasSub && (!tr || tr.mode === 'showing')));
  };
  const togglePlay = () => {
    if (video.paused || video.ended) {
      const b = bounds();
      if (video.currentTime < b.start - 0.005 || video.currentTime >= b.end - 0.04) {
        try { video.currentTime = b.start; } catch { /* ignore */ }
      }
      try {
        const p = video.play();
        if (p && typeof p.catch === 'function') p.catch(() => {});
      } catch { /* ignore */ }
    } else {
      try { video.pause(); } catch { /* ignore */ }
    }
  };
  playBtn.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); togglePlay(); });
  big?.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); togglePlay(); });
  // 直接点画面也能播放 / 暂停；Shift+单击仍交给宿主打开资料窗口
  video.addEventListener('click', (e) => {
    if (e.shiftKey) return;
    e.preventDefault();
    togglePlay();
  });
  seek.addEventListener('pointerdown', () => { dragging = true; });
  bindClipSeekDrag(seek, () => {
    if (!dragging) return;
    dragging = false;
    try { video.currentTime = bounds().start + (Number(seek.value) || 0); } catch { /* ignore */ }
    sync();
  });
  seek.addEventListener('input', () => {
    const b = bounds();
    const dur = Math.max(0.01, b.end - b.start);
    const rel = Math.min(Math.max(0, Number(seek.value) || 0), dur);
    curEl.textContent = formatClipTime(rel);
    seek.style.setProperty('--p', ((rel / dur) * 100).toFixed(2) + '%');
    try { video.currentTime = b.start + rel; } catch { /* ignore */ }
  });
  seek.addEventListener('change', () => { dragging = false; sync(); });
  ccBtn.addEventListener('click', (e) => {
    e.preventDefault(); e.stopPropagation();
    const tr = video.querySelector('track[src]')?.track;
    if (!tr) return;
    try { tr.mode = tr.mode === 'showing' ? 'hidden' : 'showing'; } catch { /* ignore */ }
    sync();
  });
  muteBtn.addEventListener('click', (e) => {
    e.preventDefault(); e.stopPropagation();
    video.muted = !video.muted;
    if (!video.muted && video.volume === 0) { try { video.volume = 1; } catch { /* ignore */ } }
    sync();
  });
  fsBtn.addEventListener('click', (e) => {
    e.preventDefault(); e.stopPropagation();
    try {
      if (document.fullscreenElement === host) document.exitFullscreen();
      else if (host.requestFullscreen) host.requestFullscreen().catch(() => {});
      else if (video.requestFullscreen) video.requestFullscreen().catch(() => {});
    } catch { /* ignore */ }
  });
  for (const ev of ['loadedmetadata', 'loadeddata', 'durationchange', 'play', 'pause', 'ended', 'timeupdate', 'seeking', 'seeked', 'volumechange', 'emptied']) {
    video.addEventListener(ev, sync);
  }
  const onFs = () => {
    if (!host.isConnected) { document.removeEventListener('fullscreenchange', onFs); return; }
    sync();
  };
  document.addEventListener('fullscreenchange', onFs);
  let raf = 0;
  const tick = () => {
    if (!host.isConnected) { raf = 0; return; }
    sync();
    if (!video.paused && !video.ended) raf = requestAnimationFrame(tick);
  };
  video.addEventListener('play', () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(tick); });
  video.addEventListener('pause', () => { cancelAnimationFrame(raf); raf = 0; sync(); });
  video.__clipSync = sync;
  sync();
  return bar;
}

function countClipChildren(el) {
  const node = el?.nodeObj;
  if (!node) return 0;
  return (Array.isArray(node.children) ? node.children : []).filter((c) => (Array.isArray(c?.media) ? c.media : []).some((m) => getVideoClip(m))).length;
}

function newClipNodeId() {
  return 'clip' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

/**
 * 把当前视频的一段区间保存为「当前节点的子节点」：子节点里是同一个原视频 + clip 区间（不复制视频）。
 * 之后子节点可以继续写学习笔记 / 贴截图，也可以再设起点、设终点切出更小的子片段节点。
 */
async function createSegmentChildNode({ owner, item, start, end, poster, index, label = '', notice = '' }) {
  if (!mind || !owner?.el?.nodeObj) {
    toast('当前视频不在打开的知识图谱里，无法生成子节点', 3000);
    return null;
  }
  const parentEl = owner.el;
  const n = index || countClipChildren(parentEl) + 1;
  const mediaItem = { kind: 'video', url: item.url, name: item.name || '视频', clip: { start, end } };
  // 跟随父节点设置：字幕 + 显示宽高直接继承（老片段没存过尺寸时沿祖先链找父视频设置），不用再设一遍
  const eff = effectiveVideoMeta(parentEl.nodeObj, item);
  if (eff.subtitle) mediaItem.subtitle = { ...eff.subtitle };
  if (eff.width > 0) mediaItem.width = eff.width;
  if (eff.height > 0) mediaItem.height = eff.height;
  if (poster) mediaItem.poster = poster;
  const rangeText = `${formatClipTime(start)}–${formatClipTime(end)}`;
  const child = {
    id: newClipNodeId(),
    topic: label ? `${label}（${rangeText}）` : `片段 ${n}（${rangeText}）`,
    media: [mediaItem],
  };
  await mind.addChild(parentEl, child);
  const childEl = findNodeElement(child.id);
  if (childEl) {
    try { mind.scrollIntoView(childEl, true); } catch { /* ignore */ }
    childEl.classList.add('pulse');
    setTimeout(() => childEl.classList.remove('pulse'), 1600);
  }
  scheduleApply();
  scheduleSave();
  try { await flushSave(); } catch { /* ignore */ }
  toast(notice || `已生成片段子节点「${child.topic}」：点子节点里的视频只播这一段，可继续拆分或写笔记`, 3800);
  return child.id;
}

/** 旧版区域标签 → 片段子节点：按 parent 嵌套关系在当前节点下生成子节点树，然后清空 item.regions */
async function convertRegionsToChildNodes({ item, video, owner }) {
  if (!mind || !owner?.el?.nodeObj) { toast('当前视频不在打开的知识图谱里，无法转换', 3000); return 0; }
  const regions = getVideoRegions(item);
  if (!regions.length) return 0;
  const ordered = flattenVideoRegions(regions);
  const created = new Map(); // region.id -> 新建子节点的 .me-tpc
  let count = 0;
  for (const { region: r } of ordered) {
    const parentEl = (r.parent && created.get(r.parent)) || owner.el;
    if (!parentEl) continue;
    const mediaItem = { kind: 'video', url: item.url, name: item.name || '视频', clip: { start: r.start, end: r.end } };
    const eff = effectiveVideoMeta(owner.el.nodeObj, item);
    if (eff.subtitle) mediaItem.subtitle = { ...eff.subtitle };
    if (eff.width > 0) mediaItem.width = eff.width;
    if (eff.height > 0) mediaItem.height = eff.height;
    if (r.thumb) mediaItem.poster = r.thumb;
    const child = { id: newClipNodeId(), topic: r.label || `片段 ${count + 1}`, media: [mediaItem] };
    await mind.addChild(parentEl, child);
    const el = findNodeElement(child.id);
    if (el) created.set(r.id, el);
    count++;
  }
  // 清掉旧版区域标签，避免同一批片段在父节点和子节点各显示一遍
  delete item.regions;
  if (owner.item && owner.item !== item) delete owner.item.regions;
  scheduleApply();
  scheduleSave();
  try { await flushSave(); } catch { /* ignore */ }
  refreshVideoStudyUi(item.url, owner.node?.id || null);
  toast(`已把 ${count} 个旧版区域标签转为片段子节点（原视频仍只有一份，子节点只引用各自的时间区间）`, 3800);
  return count;
}

// ---------------- 视频学习工具台（片段子节点 / 逐帧 / 循环 / 截图 / 旧版区域标签） ----------------
const videoStudyStates = new WeakMap();
const roundVideoSec = (t) => Math.round(Math.max(0, Number(t) || 0) * 100) / 100;

function videoStudyState(video) {
  let st = videoStudyStates.get(video);
  if (!st) {
    st = { activeId: null, pending: null, loop: false, refresh: null };
    videoStudyStates.set(video, st);
  }
  return st;
}

function getVideoRegions(item) {
  return normalizeVideoRegions(item?.regions || []);
}

// ---------------- 视频书签（时间点 / 范围段：随视频附件保存；不进 regions/clip 体系） ----------------
function getVideoBookmarks(item) {
  return normalizeVideoBookmarks(item?.videoBookmarks || []);
}
function newVideoBookmarkId(list) {
  const ids = new Set((list || []).map((b) => b.id));
  let id = '';
  do { id = 'vb' + Math.random().toString(36).slice(2, 8); } while (ids.has(id));
  return id;
}
/** 书签写回视频附件（owner.item 若指向另一份副本也一起写，随后随图谱保存） */
function syncOwnerBookmarks(owner, item, list) {
  const next = Array.isArray(list) && list.length ? normalizeVideoBookmarks(list) : [];
  if (next.length) item.videoBookmarks = next; else delete item.videoBookmarks;
  const other = owner?.item;
  if (other && other !== item) {
    if (next.length) other.videoBookmarks = next.map((b) => ({ ...b }));
    else delete other.videoBookmarks;
  }
}
/** 书签跳转：时间点书签暂停在这一刻；范围段书签从 at 播到 end 自动暂停 */
function jumpToVideoBookmark(video, bookmark) {
  if (!video || !bookmark) return;
  const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : Infinity;
  const at = clampVideoTime(bookmark.at, dur);
  const endNum = Number(bookmark.end);
  if (Number.isFinite(endNum) && endNum > bookmark.at + 0.05) {
    const end = clampVideoTime(endNum, dur);
    if (end > at + 0.02) { playVideoSegment(video, { start: at, end }, { loop: false }); return; }
  }
  stopVideoSegment(video);
  try { video.pause(); } catch { /* ignore */ }
  try { video.currentTime = at; } catch { /* ignore */ }
}
/**
 * 在当前打开的知识图谱数据里按 url + clip 找「活的」节点和视频附件对象。
 * 资料面板（独立 docwin / 资料窗口）在地图因其它窗口保存而被重载（reloadCurrentMapFromServer）后，
 * 面板闭包里还握着被替换掉的旧附件对象：只改旧对象不会随图谱保存，也读不到别处新加的书签。
 */
function findLiveMediaOwner(item, preferNodeId = '') {
  if (!item || !mind?.nodeData) return null;
  let first = null;
  let preferred = null;
  walkData(mind.nodeData, (node) => {
    if (preferred) return;
    const list = Array.isArray(node?.media) ? node.media : [];
    const hit = list.find((m) => m && m.url === item.url && sameMediaClip(m, item));
    if (!hit) return;
    if (!first) first = { node, item: hit };
    if (preferNodeId && node.id === preferNodeId) preferred = { node, item: hit };
  });
  return preferred || first;
}

/**
 * 能否对当前视频用书签：必须属于打开着的知识图谱（保存 / 跳转都要用到节点）。
 * 优先解析成当前图谱数据里「活的」节点 / 附件（资料面板旧引用过期时自动重新绑定），
 * 这样在不同窗口之间加书签 / 改书签都写到同一份数据上，不会丢。
 */
function resolveVideoBookmarkOwner(item, owner) {
  const live = item ? findLiveMediaOwner(item, owner?.node?.id || '') : null;
  if (live) {
    const freshEl = findNodeElement(live.node.id);
    const el = freshEl || (owner?.el?.isConnected ? owner.el : null);
    return { node: live.node, item: live.item, el };
  }
  if (owner?.node && owner.el?.isConnected) return { node: owner.node, item: owner.item || item, el: owner.el };
  if (owner?.node && !mind?.nodeData) return { node: owner.node, item: owner.item || item, el: owner.el || null };
  try {
    const found = findMediaOwnerForItem(item);
    if (found?.node) {
      const el = findNodeElement(found.node.id) || found.el || null;
      return { node: found.node, item: found.item || item, el };
    }
  } catch { /* ignore */ }
  return null;
}
/**
 * 在当前位置加视频书签：
 * - mode 'point'：当前位置 → 时间点书签
 * - mode 'range'：用「设起点」待定区间 / 当前选中片段 / 区域标签范围（或片段子节点自身区间）→ 范围段书签
 * - mode 'auto'：有「设起点」且当前位置晚于起点 → 起点→当前位置的范围书签；否则当前位置时间点书签
 */
async function addVideoBookmarkAtCurrent({ item, video, owner, mode = 'auto' }) {
  if (!item || !video) return null;
  const own = resolveVideoBookmarkOwner(item, owner);
  if (!own) { toast('当前视频不在打开的知识图谱里，无法保存书签（请在主窗口打开这张知识图谱后再试）', 3400); return null; }
  const target = own.item || item; // 写当前图谱数据里的活附件对象（旧引用只在专门对象上改不会落盘）
  const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : Infinity;
  const now = roundVideoSec(clampVideoTime(Number(video.currentTime) || 0, dur));
  const st = videoStudyState(video);
  const list = getVideoBookmarks(target);
  let at = now, end;
  const pendingRange = st.pending && now > st.pending.start + 0.05 ? { start: roundVideoSec(st.pending.start), end: now } : null;
  if (mode === 'range' || (mode === 'auto' && pendingRange)) {
    if (pendingRange) {
      at = pendingRange.start; end = pendingRange.end;
    } else {
      const active = getVideoRegions(target).find((r) => r.id === st.activeId);
      const clip = getVideoClip(target);
      const bounds = active ? { start: active.start, end: active.end } : (clip ? { start: clip.start, end: clip.end } : null);
      if (bounds && bounds.end > bounds.start + 0.05) { at = roundVideoSec(bounds.start); end = roundVideoSec(bounds.end); }
      else {
        toast('还没有可用的范围：先点「设起点」并播到终点，或点选一个片段 / 区域标签后再试', 3600);
        return null;
      }
    }
  }
  const isRange = Number.isFinite(end) && end > at + 0.05;
  const base = isRange ? '范围 ' : '书签 ';
  const names = new Set(list.map((b) => b.label));
  let n = list.length + 1;
  while (names.has(base + n)) n++;
  const bm = { id: newVideoBookmarkId(list), label: base + n, at };
  if (isRange) bm.end = end;
  list.push(bm);
  syncOwnerBookmarks(own, target, list);
  await persistVideoStudyChange(target, own);
  toast(isRange
    ? `已添加范围书签「${bm.label}」：${formatClipTime(at)}–${formatClipTime(end)}（单击书签播放这一段；双击或右键可修改）`
    : `已添加书签「${bm.label}」：${formatVideoTime(at)}（单击书签跳转；双击或右键可修改成范围）`, 3400);
  return bm;
}
/** 删除一个书签 */
async function removeVideoBookmark({ item, video, owner, bookmarkId }) {
  const own = resolveVideoBookmarkOwner(item, owner);
  if (!own || !bookmarkId) return false;
  const target = own.item || item;
  const list = getVideoBookmarks(target);
  const next = list.filter((b) => b.id !== bookmarkId);
  if (next.length === list.length) return false;
  syncOwnerBookmarks(own, target, next);
  await persistVideoStudyChange(target, own);
  toast('已删除视频书签', 2000);
  return true;
}
/** 快速修改一个书签：field = start/end → 把对应时间改成当前播放位置 */
async function updateVideoBookmarkTime({ item, video, owner, bookmarkId, field }) {
  const own = resolveVideoBookmarkOwner(item, owner);
  if (!own || !bookmarkId) return false;
  const target = own.item || item;
  const list = getVideoBookmarks(target);
  const idx = list.findIndex((b) => b.id === bookmarkId);
  if (idx < 0) return false;
  const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : Infinity;
  const t = roundVideoSec(clampVideoTime(Number(video.currentTime) || 0, dur));
  const bm = { ...list[idx] };
  if (field === 'end') {
    if (!(t > bm.at + 0.05)) { toast(`终点必须在起点（${formatClipTime(bm.at)}）之后`, 2800); return false; }
    bm.end = t;
  } else {
    if (Number.isFinite(Number(bm.end)) && bm.end > bm.at + 0.05) {
      if (!(t < bm.end - 0.05)) { toast('起点必须早于当前终点；想改整段请用「编辑书签…」', 3000); return false; }
    }
    bm.at = t;
  }
  list[idx] = bm;
  syncOwnerBookmarks(own, target, list);
  await persistVideoStudyChange(target, own);
  toast(field === 'end' ? `书签「${bm.label}」终点已改为 ${formatClipTime(t)}` : `书签「${bm.label}」位置已改为 ${formatClipTime(t)}`, 2400);
  return true;
}

/**
 * 范围书签 → 视频片段子节点：以书签的起点 / 终点为 clip 区间，在当前节点下生成「片段子节点」
 * （原视频不复制，只引用这一段），并用起点那一帧截封面；书签本身保留。
 */
async function convertBookmarkToVideoClip({ item, video, owner, bookmarkId }) {
  const own = resolveVideoBookmarkOwner(item, owner);
  if (!own?.node || !own?.el) { toast('当前视频不在打开的知识图谱里，无法转换为片段子节点', 3200); return null; }
  const target = own.item || item;
  const bm = getVideoBookmarks(target).find((b) => b.id === bookmarkId);
  if (!bm || !(Number(bm.end) > bm.at + 0.05)) { toast('只有带起点和终点的范围书签才能转为视频片段', 3000); return null; }
  const dur = Number.isFinite(Number(video?.duration)) && video.duration > 0 ? video.duration : Infinity;
  const start = roundVideoSec(clampVideoTime(bm.at, dur));
  const end = roundVideoSec(clampVideoTime(bm.end, dur));
  if (!(end > start + 0.05)) { toast('这个书签的范围太短，无法生成视频片段', 3000); return null; }
  const curClip = getVideoClip(target);
  if (curClip && (start < curClip.start - 0.005 || end > curClip.end + 0.005)) {
    toast(`书签范围超出当前片段（${formatClipTime(curClip.start)}–${formatClipTime(curClip.end)}）：片段子节点只能落在当前片段内`, 3800);
    return null;
  }
  let poster = '';
  try {
    const blob = await captureFrameBlobAt(target.url, start, { maxWidth: 480, mime: 'image/jpeg', quality: 0.82 });
    if (blob) poster = await uploadVideoThumbBlob(blob) || '';
  } catch { /* 截封面失败不影响生成片段 */ }
  const generic = /^(书签|范围)\s*\d+$/.test(String(bm.label || ''));
  const label = bm.label && !generic ? bm.label : '';
  return createSegmentChildNode({
    owner: own,
    item: target,
    start,
    end,
    poster,
    label,
    notice: `已把范围书签「${bm.label}」转为片段子节点（${formatClipTime(start)}–${formatClipTime(end)}），书签保留`,
  });
}

/** 视频书签编辑弹窗（新建 / 修改）：名称、位置（时间点）、终点（可留空 = 时间点书签；填了 = 范围段书签）、删除 */
function openVideoBookmarkEditor({ item, video, owner, bookmark = null, init = null }) {
  if (!item) return;
  const own = resolveVideoBookmarkOwner(item, owner);
  if (!own) { toast('当前视频不在打开的知识图谱里，无法编辑书签（请在主窗口打开这张知识图谱后再试）', 3200); return; }
  const isNew = !bookmark;
  const overlay = make('div', 'vr-overlay vb-overlay');
  const box = make('div', 'vr-box vb-box');
  overlay.appendChild(box);
  const head = make('div', 'vr-head');
  head.appendChild(make('span', 'vr-title', isNew ? '添加视频书签' : '编辑视频书签'));
  head.appendChild(make('span', 'vr-sub', String(item.name || '视频').slice(0, 42)));
  box.appendChild(head);
  box.appendChild(make('div', 'vr-tip', '书签记录视频上的一个位置（时间点），也可以填上终点记成一段范围：单击书签直接跳回这里，范围书签会从起点播到终点自动暂停。时间可填秒数（42.5）或 分:秒（0:42）。'));
  const grid = make('div', 'vb-grid');
  const addField = (labelText, input, extra) => {
    grid.appendChild(make('div', 'vb-label', labelText));
    const line = make('div', 'vb-line');
    line.appendChild(input);
    if (extra) line.appendChild(extra);
    grid.appendChild(line);
    return line;
  };
  const nameInput = make('input', 'vr-input vb-name');
  nameInput.type = 'text';
  nameInput.placeholder = '书签名称（例如：关键起跳 / 走路循环讲解）';
  nameInput.maxLength = 80;
  nameInput.value = bookmark?.label || '';
  addField('名称', nameInput);
  const nowVal = () => {
    const t = Number(video?.currentTime);
    return Number.isFinite(t) ? Math.max(0, t) : 0;
  };
  const atInput = make('input', 'vr-input vb-at');
  atInput.type = 'text';
  atInput.placeholder = '位置，例如 0:42';
  atInput.value = formatClipTime(bookmark ? bookmark.at : (init?.at !== undefined ? init.at : nowVal()));
  const atNow = make('button', 'vr-ic vb-now', '＝当前');
  atNow.type = 'button';
  atNow.title = '用当前播放位置作为书签位置';
  atNow.addEventListener('click', () => { atInput.value = formatClipTime(nowVal()); });
  addField('位置', atInput, atNow);
  const endInput = make('input', 'vr-input vb-end');
  endInput.type = 'text';
  endInput.placeholder = '终点（留空 = 时间点书签）';
  endInput.value = bookmark && Number.isFinite(Number(bookmark.end)) ? formatClipTime(bookmark.end) : (init?.end !== undefined ? formatClipTime(init.end) : '');
  const endNow = make('button', 'vr-ic vb-now', '＝当前');
  endNow.type = 'button';
  endNow.title = '用当前播放位置作为范围终点';
  endNow.addEventListener('click', () => { endInput.value = formatClipTime(nowVal()); });
  addField('终点', endInput, endNow);
  box.appendChild(grid);
  const errEl = make('div', 'vr-err hidden');
  box.appendChild(errEl);
  const showErr = (msg) => { errEl.textContent = msg; errEl.classList.remove('hidden'); };
  const foot = make('div', 'vr-foot');
  const delBtn = make('button', 'btn small vb-del', '删除书签');
  delBtn.type = 'button';
  if (isNew) delBtn.classList.add('hidden');
  const cancelBtn = make('button', 'btn small', '取消');
  cancelBtn.type = 'button';
  const saveBtn = make('button', 'btn small primary vb-save', '保存');
  saveBtn.type = 'button';
  foot.append(delBtn, cancelBtn, saveBtn);
  box.appendChild(foot);
  const close = () => {
    overlay.remove();
    document.removeEventListener('keydown', onKey, true);
  };
  const onKey = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    else if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); e.stopPropagation(); saveBtn.click(); }
  };
  document.addEventListener('keydown', onKey, true);
  overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) close(); });
  cancelBtn.addEventListener('click', close);
  saveBtn.addEventListener('click', async () => {
    const atVal = parseVideoTimeInput(atInput.value);
    const dur = Number.isFinite(video?.duration) && video.duration > 0 ? video.duration : Infinity;
    if (!Number.isFinite(atVal) || atVal < 0) { showErr('位置格式不对：填秒数（42）或 分:秒（0:42）'); atInput.focus(); return; }
    const at = roundVideoSec(clampVideoTime(atVal, dur));
    let end;
    if (endInput.value.trim()) {
      const endVal = parseVideoTimeInput(endInput.value);
      if (!Number.isFinite(endVal) || endVal < 0) { showErr('终点格式不对：填秒数（65）或 分:秒（1:05），或留空'); endInput.focus(); return; }
      const endR = roundVideoSec(clampVideoTime(endVal, dur));
      if (!(endR > at + 0.05)) { showErr('终点必须晚于位置（起点）；只想记一个时间点就把终点留空'); endInput.focus(); return; }
      end = endR;
    }
    // 保存时重新按 url + clip 绑定当前图谱数据里的活附件（打开编辑器期间地图可能被别的窗口同步重载过）
    const curOwn = resolveVideoBookmarkOwner(item, owner) || own;
    const target = curOwn.item || item;
    const list = getVideoBookmarks(target);
    let label = nameInput.value.trim().replace(/\s+/g, ' ').slice(0, 80);
    let saved;
    if (bookmark) {
      if (!label) label = bookmark.label || '书签';
      saved = { id: bookmark.id, label, at };
      if (end !== undefined) saved.end = end;
      const idx = list.findIndex((b) => b.id === bookmark.id);
      if (idx >= 0) list[idx] = saved; else list.push(saved);
    } else {
      if (!label) {
        const base = end !== undefined ? '范围 ' : '书签 ';
        const names = new Set(list.map((b) => b.label));
        let n = list.length + 1;
        while (names.has(base + n)) n++;
        label = base + n;
      }
      saved = { id: newVideoBookmarkId(list), label, at };
      if (end !== undefined) saved.end = end;
      list.push(saved);
    }
    errEl.classList.add('hidden');
    saveBtn.disabled = true;
    try {
      syncOwnerBookmarks(curOwn, target, list);
      await persistVideoStudyChange(target, curOwn);
      close();
      toast(end !== undefined
        ? `已保存范围书签「${saved.label}」：${formatClipTime(at)}–${formatClipTime(end)}`
        : `已保存书签「${saved.label}」：${formatVideoTime(at)}`, 2600);
    } catch (err) {
      saveBtn.disabled = false;
      showErr('保存失败：' + (err?.message || err));
    }
  });
  delBtn.addEventListener('click', async () => {
    if (!bookmark) return;
    const ok = await removeVideoBookmark({ item, video, owner: own, bookmarkId: bookmark.id });
    if (ok) close();
  });
  document.body.appendChild(overlay);
  setTimeout(() => { try { (nameInput.value ? atInput : nameInput).focus(); } catch { /* ignore */ } }, 30);
}

/** 书签右键菜单：跳转 / 编辑 / 起点或终点设为当前 / 删除 */
let vmarkMenuEl = null;
function closeVMarkMenu() {
  if (!vmarkMenuEl) return false;
  try { vmarkMenuEl.__cleanup?.(); } catch { /* ignore */ }
  vmarkMenuEl.remove();
  vmarkMenuEl = null;
  return true;
}
function openVMarkMenu(bookmark, { item, video, owner }, x, y) {
  if (!bookmark) return;
  closeVMarkMenu();
  closeAssetMenu();
  const menu = make('div', 'img-menu vmark-menu');
  const ctx = { item, video, owner };
  const current = () => {
    const live = resolveVideoBookmarkOwner(item, owner);
    return getVideoBookmarks(live?.item || item).find((b) => b.id === bookmark.id) || bookmark;
  };
  const addItem = (ico, text, fn, cls = '') => {
    const b = make('button', 'im-item' + (cls ? ' ' + cls : ''));
    b.type = 'button';
    if (ico) b.appendChild(wi(ico, 'no-mr'));
    b.appendChild(document.createTextNode((ico ? ' ' : '') + text));
    b.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      closeVMarkMenu();
      Promise.resolve(fn()).catch((err) => toast('操作失败：' + (err?.message || err), 3000));
    });
    menu.appendChild(b);
    return b;
  };
  const bm = current();
  const isRange = Number.isFinite(Number(bm.end)) && Number(bm.end) > bm.at + 0.05;
  const liveOwn = resolveVideoBookmarkOwner(item, owner);
  const liveClip = getVideoClip(liveOwn?.item || item);
  const clipOk = !liveClip || (bm.at >= liveClip.start - 0.005 && Number(bm.end) <= liveClip.end + 0.005);
  const canConvert = isRange && Boolean(liveOwn?.node && liveOwn?.el) && clipOk;
  addItem('play', isRange ? '播放这一段书签' : '跳转到这个位置', () => jumpToVideoBookmark(video, bm));
  addItem('pencil', '编辑书签…', () => openVideoBookmarkEditor({ ...ctx, bookmark: bm }));
  if (canConvert) addItem('video', '转为视频片段（生成子节点）', () => convertBookmarkToVideoClip({ ...ctx, bookmarkId: bm.id }));
  addItem('pin', isRange ? '把起点设为当前播放位置' : '把位置设为当前播放位置', () => updateVideoBookmarkTime({ ...ctx, bookmarkId: bm.id, field: 'start' }));
  if (isRange) addItem('pin', '把终点设为当前播放位置', () => updateVideoBookmarkTime({ ...ctx, bookmarkId: bm.id, field: 'end' }));
  menu.appendChild(make('div', 'im-sep'));
  addItem('close', '删除书签', () => removeVideoBookmark({ ...ctx, bookmarkId: bm.id }), 'im-danger');
  menu.appendChild(make('div', 'im-tip', isRange
    ? `范围书签 ${formatClipTime(bm.at)}–${formatClipTime(bm.end)} · 单击播放这一段${canConvert ? ' · 右键可转为视频片段' : ''}`
    : `时间点书签 ${formatVideoTime(bm.at)} · 单击跳转到此处 · 双击也可编辑`));
  document.body.appendChild(menu);
  vmarkMenuEl = menu;
  const rect = menu.getBoundingClientRect();
  menu.style.left = Math.max(8, Math.min(x, window.innerWidth - rect.width - 8)) + 'px';
  menu.style.top = Math.max(8, Math.min(y, window.innerHeight - rect.height - 8)) + 'px';
  const onDown = (e) => { if (!menu.contains(e.target)) closeVMarkMenu(); };
  const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeVMarkMenu(); } };
  const onCtx = (e) => { if (!menu.contains(e.target)) closeVMarkMenu(); };
  setTimeout(() => {
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('contextmenu', onCtx, true);
    document.addEventListener('keydown', onKey, true);
  }, 0);
  menu.__cleanup = () => {
    document.removeEventListener('pointerdown', onDown, true);
    document.removeEventListener('contextmenu', onCtx, true);
    document.removeEventListener('keydown', onKey, true);
  };
}

function syncOwnerRegions(owner, item, regions) {
  const list = Array.isArray(regions) ? regions : [];
  if (list.length) item.regions = list;
  else delete item.regions;
  if (owner?.item && owner.item !== item) {
    if (list.length) owner.item.regions = list;
    else delete owner.item.regions;
  }
}

function notifyVideoMetaChanged(url) {
  try { window.dispatchEvent(new CustomEvent('neuron:video-meta-changed', { detail: { url } })); } catch { /* ignore */ }
}

async function persistVideoStudyChange(item, owner) {
  scheduleSave();
  try { await flushSave(); } catch { /* ignore */ }
  notifyVideoMetaChanged(item.url);
}

function nextRegionId(regions) {
  const ids = new Set((regions || []).map((r) => r.id));
  let id = '';
  do { id = 'r' + Math.random().toString(36).slice(2, 8); } while (ids.has(id));
  return id;
}

function stopVideoSegment(video) {
  if (!video) return;
  const ctx = video.__vRegionCtx;
  if (!ctx) return;
  if (ctx.onTime) video.removeEventListener('timeupdate', ctx.onTime);
  video.__vRegionCtx = null;
}

/** 播放一个视频片段：跳到起点开始播放，到终点自动暂停（loop=true 时回到起点继续播，按原视频时间区间引用，不复制视频） */
function playVideoSegment(video, region, { loop = false } = {}) {
  if (!video || !region) return;
  stopVideoSegment(video);
  const { start, end } = regionBounds(region, video.duration || Infinity);
  const ctx = { start, end, loop: Boolean(loop), onTime: null };
  ctx.onTime = () => {
    if (video.__vRegionCtx !== ctx) return;
    if (video.currentTime >= end - 0.04) {
      if (ctx.loop && end > start + 0.03) {
        try { video.currentTime = start; } catch { /* ignore */ }
        return;
      }
      try { video.pause(); } catch { /* ignore */ }
      if (video.currentTime > end + 0.15) { try { video.currentTime = end; } catch { /* ignore */ } }
      stopVideoSegment(video);
    }
  };
  video.__vRegionCtx = ctx;
  video.addEventListener('timeupdate', ctx.onTime);
  try { video.currentTime = start; } catch { /* ignore */ }
  try {
    const p = video.play();
    if (p && typeof p.catch === 'function') p.catch(() => {});
  } catch { /* ignore */ }
}

/** 用 requestVideoFrameCallback 探测视频帧率（逐帧步进用；探测不到回退 30fps） */
function probeVideoFps(video) {
  if (!video || video.__fpsProbing || video.__fps) return;
  if (typeof video.requestVideoFrameCallback !== 'function') return;
  video.__fpsProbing = true;
  let last = null;
  const done = () => { video.__fpsProbing = false; };
  const cb = (_now, meta) => {
    if (!video.isConnected || video.__fps) { done(); return; }
    const t = Number(meta?.mediaTime);
    if (last !== null && Number.isFinite(t) && t > last + 0.0005) {
      const fps = 1 / (t - last);
      if (fps >= 5 && fps <= 240) video.__fps = Math.round(fps * 100) / 100;
      done();
      return;
    }
    last = Number.isFinite(t) ? t : last;
    try { video.requestVideoFrameCallback(cb); } catch { done(); }
  };
  try { video.requestVideoFrameCallback(cb); } catch { done(); }
}
function readVideoFps(video) {
  const f = Number(video?.__fps);
  return Number.isFinite(f) && f > 0 ? f : DEFAULT_FPS;
}

/** 把视频当前帧画到 canvas 并导出 Blob（maxWidth=0 表示原分辨率；缩略图用 jpeg 限宽 480） */
function drawVideoToBlob(video, { maxWidth = 0, mime = 'image/png', quality } = {}) {
  return new Promise((resolve) => {
    const vw = Number(video?.videoWidth) || 0;
    const vh = Number(video?.videoHeight) || 0;
    if (!vw || !vh || video.readyState < 2) { resolve(null); return; }
    const scale = maxWidth > 0 ? Math.min(1, maxWidth / vw) : 1;
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(vw * scale));
    canvas.height = Math.max(1, Math.round(vh * scale));
    try {
      canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
    } catch { resolve(null); return; }
    try { canvas.toBlob((blob) => resolve(blob || null), mime, quality); } catch { resolve(null); }
  });
}

/** 另起一个隐藏 video 精确 seek 到指定时间，抓取那一帧（用于给已有的片段补第一帧缩略图） */
function captureFrameBlobAt(src, time, { maxWidth = 480, mime = 'image/jpeg', quality = 0.82 } = {}) {
  return new Promise((resolve) => {
    if (!src) { resolve(null); return; }
    const v = document.createElement('video');
    v.muted = true;
    v.preload = 'auto';
    v.playsInline = true;
    let done = false;
    let timer = null;
    const finish = (blob) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      try { v.removeAttribute('src'); v.load(); } catch { /* ignore */ }
      resolve(blob || null);
    };
    timer = setTimeout(() => finish(null), 7000);
    v.addEventListener('loadedmetadata', () => {
      try {
        const dur = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : Infinity;
        const at = Math.max(0, Math.min(Number(time) || 0, Number.isFinite(dur) ? Math.max(0, dur - 0.05) : Infinity));
        v.currentTime = at;
      } catch { finish(null); }
    }, { once: true });
    v.addEventListener('seeked', () => {
      drawVideoToBlob(v, { maxWidth, mime, quality }).then(finish).catch(() => finish(null));
    }, { once: true });
    v.addEventListener('error', () => finish(null), { once: true });
    v.src = src;
  });
}

async function uploadVideoThumbBlob(blob) {
  if (!blob) return '';
  try {
    const saved = await uploadAssetFile(new File([blob], 'clip-frame.jpg', { type: blob.type || 'image/jpeg' }));
    return saved?.url || '';
  } catch { return ''; }
}

function screenshotFilename(time) {
  return `截图-${formatVideoTime(time).replace(/:/g, 'm')}.png`;
}

/** 截图当前帧：优先复制 PNG 到剪贴板（方便直接粘贴到其它软件当讲解图）；剪贴板不可用时下载 PNG */
async function captureFrameForClipboard(video) {
  if (!video) return;
  const blob = await drawVideoToBlob(video, { mime: 'image/png' });
  if (!blob) { toast('这一帧还没加载完成，稍等一下再点截图', 2600); return; }
  try {
    if (navigator.clipboard?.write && typeof window.ClipboardItem === 'function') {
      // 同时写入 image/png 与 text/html(data:image)：其它软件可按位图粘贴；贴回 Weave 时即使拿不到文件项也能从 HTML 里取出图片
      let parts = { 'image/png': blob };
      try {
        const dataUrl = await new Promise((resolve) => {
          const fr = new FileReader();
          fr.onload = () => resolve(String(fr.result || ''));
          fr.onerror = () => resolve('');
          fr.readAsDataURL(blob);
        });
        if (dataUrl) parts = { ...parts, 'text/html': new Blob([`<img src="${dataUrl}" alt="视频截图">`], { type: 'text/html' }) };
      } catch { /* ignore */ }
      try {
        await navigator.clipboard.write([new window.ClipboardItem(parts)]);
      } catch {
        await navigator.clipboard.write([new window.ClipboardItem({ 'image/png': blob })]);
      }
      toast('📷 当前帧已复制到剪贴板：可粘贴到其它软件，也可以选中子节点 / 编辑标题 / 写备注时 Ctrl+V 贴进节点', 3800);
      return;
    }
    throw new Error('clipboard unavailable');
  } catch { /* 回退下载 */ }
  try {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = screenshotFilename(video.currentTime || 0);
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    toast('📷 当前帧已保存为 PNG 文件（剪贴板不可用）', 3200);
  } catch {
    toast('截图失败：当前环境无法复制或保存图片', 3000);
  }
}

/**
 * 视频学习工具台：返回 [工具按钮行 + 片段标签条]。
 * 片段 = 原视频上的时间区间引用（不复制视频）；parent 指向父片段实现嵌套切片；
 * 工具栏：逐帧前后、设片段起点/终点（在选中片段内切子片段）、循环开关、跳到片段开头/结尾、截图复制、取消选中
 */
function buildVideoStudyPanel({ item, video, owner, allowAdd = true }) {
  const st = videoStudyState(video);
  if (!video.__fpsHooked) {
    video.__fpsHooked = true;
    video.addEventListener('play', () => probeVideoFps(video));
  }
  const clipGuard = attachVideoClipGuard(video, item);
  if (clipGuard) clipGuard.loop = Boolean(st.loop);
  const root = make('div', 'ml-vstudy');
  const tools = make('div', 'ml-vtools');
  const marks = make('div', 'ml-vmarks hidden');
  const bar = make('div', 'ml-vregions');
  root.append(tools, marks, bar);

  const needOwner = () => {
    liveSync();
    if (owner && owner.node) return true;
    toast('当前视频不在打开的知识图谱里，无法保存片段（请在主窗口打开这张知识图谱后再试）', 3000);
    return false;
  };
  /**
   * 资料面板（独立 docwin / 资料窗口）所在页面若因别的窗口保存而重载过地图（reloadCurrentMapFromServer），
   * 面板闭包里的 item / owner 会指向被替换掉的旧对象：每次刷新 / 操作前按 url + clip 重新绑定到当前图谱数据里的活附件。
   */
  const liveSync = () => {
    const live = item ? findLiveMediaOwner(item, owner?.node?.id || '') : null;
    if (!live) return { item, owner };
    if (live.item !== item) item = live.item;
    const node = live.node;
    if (!owner || owner.node !== node || owner.item !== item) {
      owner = { node, item, el: findNodeElement(node.id) || (owner?.el?.isConnected ? owner.el : null) };
    }
    return { item, owner };
  };
  const findActive = (regions = getVideoRegions(item)) => regions.find((r) => r.id === st.activeId) || null;

  const syncTools = () => {
    const clearBtn = tools.querySelector('[data-vtool="clear"]');
    if (clearBtn) {
      const show = Boolean(st.activeId || st.pending);
      clearBtn.hidden = !show;
      const active = findActive();
      clearBtn.dataset.tip = st.pending
        ? '放弃这个还没设终点的片段（回到顶层）'
        : (active ? `取消选中「${active.label}」，回到顶层（再点「设起点」会新建顶级片段，而不是它的子片段）` : '取消选中当前片段');
    }
    const loopBtn = tools.querySelector('[data-vtool="loop"]');
    if (loopBtn) {
      loopBtn.classList.toggle('on', Boolean(st.loop));
      loopBtn.setAttribute('aria-pressed', String(Boolean(st.loop)));
    }
    const startBtn = tools.querySelector('[data-vtool="set-start"]');
    if (startBtn) startBtn.classList.toggle('on', Boolean(st.pending));
    const subBtn = tools.querySelector('[data-vtool="subtitle"]');
    if (subBtn) {
      const hasSub = Boolean(item.subtitle?.url);
      setIconLabel(subBtn, hasSub ? '💬 换字幕' : '💬 字幕', 'doc');
      subBtn.dataset.tip = hasSub
        ? `已加载字幕「${item.subtitle.name || '字幕'}」：点击更换本地 .srt / .vtt 字幕文件（片段子节点会一起继承）`
        : '选择本地字幕文件（.srt / .vtt）：自动转成 WebVTT 并保存到库里；节点内与资料窗口都会显示，之后切出的片段子节点也会继承字幕';
    }
  };

  const VTOOL_ICON = {
    'frame-prev': 'back', 'frame-next': 'forward', 'set-start': 'pin', 'set-end': 'bookmark',
    'bookmark': 'bookmark',
    'loop': 'refresh', 'jump-start': 'back', 'jump-end': 'forward', 'screenshot': 'image',
    'subtitle': 'doc', 'clear': 'close',
  };
  const addTool = (id, text, tip, onClick) => {
    const b = make('button', 'ml-vtool');
    b.type = 'button';
    b.dataset.vtool = id;
    b.dataset.tip = tip;
    setIconLabel(b, text, VTOOL_ICON[id] || 'sparkle');
    b.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      Promise.resolve(onClick(e)).catch((err) => toast('操作失败：' + (err?.message || err), 3000));
    });
    tools.appendChild(b);
    return b;
  };

  const stepFrame = (dir) => {
    stopVideoSegment(video);
    try { video.pause(); } catch { /* ignore */ }
    const fps = readVideoFps(video);
    const dur = video.duration || Infinity;
    let t = stepVideoTime(video.currentTime, dir, fps, dur);
    const b = getVideoClip(item);
    if (b) {
      // 片段子节点里逐帧不越过片段边界
      const lastFrame = Math.max(b.start, b.end - frameStepSeconds(fps));
      t = Math.min(Math.max(t, b.start), lastFrame);
    }
    try { video.currentTime = clampVideoTime(t, dur); } catch { /* ignore */ }
  };
  addTool('frame-prev', '◀ 帧', '上一帧：暂停视频并后退一帧（按视频帧率，未探测到时按 30fps）；片段子节点里不会越过片段起点', () => stepFrame(-1));
  addTool('frame-next', '▶ 帧', '下一帧：暂停视频并前进一帧（按视频帧率，未探测到时按 30fps）；片段子节点里不会越过片段终点', () => stepFrame(1));
  addTool('set-start', '设起点', '把当前播放位置记为新片段起点并截取这一帧作封面；播到终点点「设终点」后，会在当前节点下生成一个「片段子节点」（原视频只有一份，不复制，只引用这一段）。在片段子节点里再设起点 / 设终点，就能把片段继续切成更小的子节点。', async () => {
    if (!needOwner()) return;
    const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : Infinity;
    const t = roundVideoSec(clampVideoTime(video.currentTime, dur));
    const b = getVideoClip(item);
    if (b && (t < b.start - 0.005 || t >= b.end - 0.005)) {
      toast(`起点必须在当前片段（${formatClipTime(b.start)}–${formatClipTime(b.end)}）范围内`, 3400);
      return;
    }
    const thumbPromise = drawVideoToBlob(video, { maxWidth: 480, mime: 'image/jpeg', quality: 0.82 }).catch(() => null);
    st.pending = { start: t, thumbPromise };
    st.activeId = null;
    refreshAll();
    toast(`已设片段起点 ${formatVideoTime(t)}；播到终点后点「设终点」生成子节点`, 3000);
  });
  addTool('set-end', '设终点', '已点「设起点」时：以当前播放位置为终点，在当前节点下生成「片段子节点」（只含这一段视频，可继续写笔记 / 继续拆分子节点）。没有未完成片段时：把当前播放位置设为选中「区域标签」的终点（旧版区域标签）。', async () => {
    if (!needOwner()) return;
    const regions = getVideoRegions(item);
    const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : Infinity;
    const t = roundVideoSec(clampVideoTime(video.currentTime, dur));
    if (st.pending) {
      const p = st.pending;
      if (t <= p.start + 0.005) {
        toast(`终点必须晚于起点 ${formatVideoTime(p.start)}`, 2800);
        return;
      }
      const b = getVideoClip(item);
      if (b && (p.start < b.start - 0.005 || t > b.end + 0.005)) {
        toast(`子片段必须完全落在当前片段（${formatClipTime(b.start)}–${formatClipTime(b.end)}）内`, 3600);
        return;
      }
      let thumbBlob = null;
      try { thumbBlob = await p.thumbPromise; } catch { /* ignore */ }
      if (!thumbBlob) {
        try { thumbBlob = await captureFrameBlobAt(item.url, p.start, { maxWidth: 480, mime: 'image/jpeg', quality: 0.82 }); } catch { /* ignore */ }
      }
      const poster = await uploadVideoThumbBlob(thumbBlob);
      st.pending = null;
      refreshAll();
      await createSegmentChildNode({ owner, item, start: p.start, end: t, poster });
      return;
    }
    const active = findActive(regions);
    if (!active) {
      toast('先点「设起点」开始切片段（设终点后会生成子节点）；或点选旧版区域标签再改它的终点', 3000);
      return;
    }
    if (t <= active.start + 0.005) {
      toast(`终点必须晚于起点 ${formatVideoTime(active.start)}`, 2800);
      return;
    }
    const parent = active.parent ? regions.find((r) => r.id === active.parent) : null;
    if (parent && t > parent.end + 0.005) {
      toast(`「${active.label}」是子片段，终点不能超过父片段「${parent.label}」的终点 ${formatVideoTime(parent.end)}`, 3200);
      return;
    }
    const childEnd = regions.filter((r) => r.parent === active.id).reduce((m, r) => Math.max(m, r.end), 0);
    if (childEnd > t + 0.005) {
      toast(`「${active.label}」里已有子片段到 ${formatVideoTime(childEnd)}，终点不能早于它（先把子片段缩短或删除）`, 3400);
      return;
    }
    const updated = regions.map((r) => (r.id === active.id ? { ...r, end: t } : r));
    syncOwnerRegions(owner, item, normalizeVideoRegions(updated));
    refreshAll();
    await persistVideoStudyChange(item, owner);
    toast(`已更新「${active.label}」终点为 ${formatVideoTime(t)}`, 2600);
  });
  addTool('bookmark', '书签', '视频书签：单击在当前播放位置加书签（如果刚点过「设起点」且当前位置晚于起点，会存成「起点 → 当前位置」的范围书签）；Shift+单击 打开编辑器，可自己填名称 / 位置 / 终点（留空 = 时间点书签）。单击下方书签直接跳转（范围书签播放这一段）；双击书签或右键书签可修改 / 设为当前 / 删除。也可以在视频画面上右键直接创建。', (e) => {
    if (!needOwner()) return;
    if (e?.shiftKey) {
      const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : Infinity;
      const now = roundVideoSec(clampVideoTime(Number(video.currentTime) || 0, dur));
      const init = st.pending && now > st.pending.start + 0.05 ? { at: roundVideoSec(st.pending.start), end: now } : { at: now };
      openVideoBookmarkEditor({ item, video, owner, init });
      return;
    }
    return addVideoBookmarkAtCurrent({ item, video, owner, mode: 'auto' });
  });
  addTool('loop', '🔁 循环', '片段循环播放开 / 关：播放片段（或当前片段子节点的视频）到终点后自动回到起点继续播；关闭则到终点自动暂停', () => {
    st.loop = !st.loop;
    if (video.__vRegionCtx) video.__vRegionCtx.loop = st.loop;
    const guard = video.__vClipGuard || attachVideoClipGuard(video, item);
    if (guard) guard.loop = st.loop;
    refreshAll();
    toast(st.loop ? '🔁 片段循环播放：开（到终点回到起点继续播）' : '片段循环播放：关（到终点自动暂停）', 2400);
  });
  const jumpBounds = () => {
    const active = findActive();
    if (active) return { start: active.start, end: active.end };
    return getVideoClip(item);
  };
  addTool('jump-start', '⇤ 开头', '跳到当前片段子节点 / 选中区域标签的第一帧（暂停）', () => {
    const b = jumpBounds();
    if (!b) { toast('进入片段子节点或点选一个区域标签后，再跳到它的开头', 2600); return; }
    stopVideoSegment(video);
    try { video.pause(); } catch { /* ignore */ }
    try { video.currentTime = clampVideoTime(b.start, video.duration || Infinity); } catch { /* ignore */ }
  });
  addTool('jump-end', '⇥ 结尾', '跳到当前片段子节点 / 选中区域标签的最后一帧（暂停）', () => {
    const b = jumpBounds();
    if (!b) { toast('进入片段子节点或点选一个区域标签后，再跳到它的结尾', 2600); return; }
    stopVideoSegment(video);
    try { video.pause(); } catch { /* ignore */ }
    const dur = video.duration || Infinity;
    const last = Math.max(b.start, b.end - frameStepSeconds(readVideoFps(video)));
    try { video.currentTime = clampVideoTime(last, dur); } catch { /* ignore */ }
  });
  addTool('screenshot', '📷 截图', '截取当前停下的这一帧：复制成 PNG 到剪贴板（可直接粘贴到其它软件当讲解图，也可以在选中节点 / 编辑节点标题 / 写备注时直接 Ctrl+V 贴进节点）；剪贴板不可用时自动下载 PNG', () => captureFrameForClipboard(video));
  addTool('subtitle', '💬 字幕', '选择本地字幕文件（.srt / .vtt）：自动转成 WebVTT 并保存到库里；节点内与资料窗口都会显示，之后切出的片段子节点也会继承字幕', () => {
    liveSync();
    if (!owner || !owner.node) { toast('当前视频不在打开的知识图谱里，无法挂字幕（请在主窗口打开这张知识图谱后再试）', 3000); return; }
    pickSubtitleFileForVideo(video, item);
  });
  const clearBtn = addTool('clear', '✕', '放弃未完成的新片段 / 取消选中旧版区域标签', () => {
    st.activeId = null;
    st.pending = null;
    refreshAll();
    toast('已取消（再点「设起点」会新建一个片段）', 2200);
  });
  clearBtn.hidden = true;

  const selectAndPlay = (id) => {
    const regions = getVideoRegions(item);
    const r = regions.find((x) => x.id === id);
    if (!r) return;
    st.activeId = id;
    st.pending = null;
    refreshAll();
    playVideoSegment(video, r, { loop: st.loop });
  };

  const fill = () => {
    liveSync();
    bar.innerHTML = '';
    const regions = getVideoRegions(item);
    const clip = getVideoClip(item);
    if (clip) {
      // 片段子节点：当前节点自己就是原视频切出来的一段
      const chip = make('button', 'vclip-chip');
      chip.type = 'button';
      chip.dataset.tip = `片段子节点：和父节点共用同一份原视频（不复制），只播放 ${formatClipTime(clip.start)}–${formatClipTime(clip.end)} 这一段（时长 ${formatVideoTime(clip.end - clip.start)}）。单击从头播放；点上方「设起点」+「设终点」可在本节点下继续切出更小的子片段节点`;
      const vci = make('span', 'vclip-ico');
      vci.appendChild(wi('video', 'no-mr'));
      chip.appendChild(vci);
      chip.appendChild(make('span', 'vclip-label', '片段'));
      chip.appendChild(make('span', 'vclip-time', `${formatClipTime(clip.start)}–${formatClipTime(clip.end)}`));
      chip.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        playVideoSegment(video, clip, { loop: st.loop });
      });
      bar.appendChild(chip);
    }
    const ordered = flattenVideoRegions(regions);
    for (const { region: r, depth, path } of ordered) {
      const chip = make('button', 'vreg-chip' + (depth ? ' child' : ''));
      chip.type = 'button';
      chip.dataset.regionId = r.id;
      if (st.activeId === r.id) chip.classList.add('active');
      if (depth > 0) chip.style.marginLeft = Math.min(depth, 5) * 14 + 'px';
      const inParent = path.length > 1 ? `位于「${path.slice(0, -1).join(' › ')}」内的子片段 · ` : '';
      chip.dataset.tip = `${inParent}${r.label}：${formatVideoTime(r.start)}–${formatVideoTime(r.end)}（时长 ${formatVideoTime(r.end - r.start)}）。单击播放这一段，到终点自动暂停${st.loop ? '（循环开：回到起点继续播）' : ''}；双击打开区域编辑器改名 / 改时间`;
      if (r.thumb) {
        const img = make('img', 'vreg-thumb');
        img.src = r.thumb;
        img.alt = '';
        img.loading = 'lazy';
        img.draggable = false;
        img.addEventListener('error', () => {
          const ph = make('span', 'vreg-thumb vreg-thumb-none');
          ph.appendChild(wi('play', 'no-mr'));
          img.replaceWith(ph);
        }, { once: true });
        chip.appendChild(img);
      } else {
        const ph0 = make('span', 'vreg-thumb vreg-thumb-none');
        ph0.appendChild(wi('play', 'no-mr'));
        chip.appendChild(ph0);
      }
      if (depth > 0) chip.appendChild(make('span', 'vreg-branch', '└'));
      chip.appendChild(make('span', 'vreg-label', r.label));
      chip.appendChild(make('span', 'vreg-time', `${formatVideoTime(r.start)}–${formatVideoTime(r.end)}`));
      chip.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        selectAndPlay(r.id);
      });
      chip.addEventListener('dblclick', (e) => {
        e.preventDefault();
        e.stopPropagation();
        openVideoRegionEditor({ item, video, owner });
      });
      bar.appendChild(chip);
    }
    // 新片段统一生成为「片段子节点」（上方设起点/设终点）；这里只保留旧版区域标签的编辑 / 转换入口
    if (allowAdd && regions.length) {
      const conv = make('button', 'vreg-add vreg-convert', '⇄ 转为子节点');
      conv.type = 'button';
      conv.dataset.tip = '把旧的「区域标签」一次性转成当前节点下的片段子节点（保留父子嵌套；原视频不复制，每个子节点只引用自己那一段时间）。转换后旧的区域标签会被清空';
      conv.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        Promise.resolve(convertRegionsToChildNodes({ item, video, owner })).catch((err) => toast('转换失败：' + (err?.message || err), 3000));
      });
      bar.appendChild(conv);
      const add = make('button', 'vreg-add');
      add.appendChild(wi('plus', 'no-mr'));
      add.appendChild(document.createTextNode(' 区域标签'));
      add.type = 'button';
      add.dataset.tip = '编辑旧版区域标签（名称 / 起止时间 / 删除）。新切片请直接用上方「设起点」+「设终点」生成片段子节点';
      add.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        openVideoRegionEditor({ item, video, owner });
      });
      bar.appendChild(add);
    }
    const sub = item.subtitle;
    if (sub?.url) {
      const chip = make('span', 'vsub-chip');
      chip.dataset.tip = `已加载字幕：${sub.name || '字幕'}（可在视频控制条里开关字幕 / CC）`;
      const vsubName = make('span', 'vsub-name');
      vsubName.appendChild(wi('doc', 'no-mr'));
      vsubName.appendChild(document.createTextNode(sub.name || '字幕'));
      chip.appendChild(vsubName);
      if (owner && owner.node) {
        const x = make('button', 'vsub-x');
        x.appendChild(wi('close', 'no-mr'));
        x.type = 'button';
        x.dataset.tip = '移除这个视频的字幕';
        x.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          const info = findMediaOwnerForItem(item);
          delete item.subtitle;
          if (owner?.item && owner.item !== item) delete owner.item.subtitle;
          if (info?.item && info.item !== item) delete info.item.subtitle;
          if (info?.node) eachClipDescendantMedia(info.node, item.url, (m) => { if (m !== item) delete m.subtitle; });
          scheduleSave();
          refreshVideoStudyUi(item.url, owner?.node?.id || null);
          toast('已移除视频字幕');
        });
        chip.appendChild(x);
      }
      bar.appendChild(chip);
    }
    bar.classList.toggle('hidden', !bar.children.length);
    syncTools();
  };

  function fillMarks() {
    liveSync();
    marks.innerHTML = '';
    const list = getVideoBookmarks(item);
    marks.classList.toggle('hidden', !list.length);
    if (!list.length) return;
    for (const bm of list) {
      const isRange = Number.isFinite(Number(bm.end)) && Number(bm.end) > bm.at + 0.05;
      const chip = make('button', 'vmark-chip' + (isRange ? ' range' : ''));
      chip.type = 'button';
      chip.dataset.bmId = bm.id;
      const ico = make('span', 'vmark-ico');
      ico.appendChild(wi('bookmark', 'no-mr'));
      chip.appendChild(ico);
      chip.appendChild(make('span', 'vmark-label', bm.label));
      chip.appendChild(make('span', 'vmark-time', isRange ? `${formatClipTime(bm.at)}–${formatClipTime(bm.end)}` : formatClipTime(bm.at)));
      chip.dataset.tip = isRange
        ? `范围书签「${bm.label}」：${formatClipTime(bm.at)}–${formatClipTime(bm.end)}（时长 ${formatVideoTime(bm.end - bm.at)}）。单击从起点播到终点自动暂停；双击 / 右键可修改名称、起止时间或删除`
        : `时间点书签「${bm.label}」：${formatVideoTime(bm.at)}。单击跳到这个播放位置并暂停；双击 / 右键可修改名称、位置，或改成范围段书签`;
      const fresh = () => getVideoBookmarks(item).find((x) => x.id === bm.id) || bm;
      chip.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        jumpToVideoBookmark(video, fresh());
      });
      chip.addEventListener('dblclick', (e) => {
        e.preventDefault();
        e.stopPropagation();
        openVideoBookmarkEditor({ item, video, owner, bookmark: fresh() });
      });
      chip.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        openVMarkMenu(fresh(), { item, video, owner }, e.clientX, e.clientY);
      });
      marks.appendChild(chip);
    }
  }

  function refreshAll() {
    fill();
    fillMarks();
  }
  st.refresh = refreshAll;

  const onMeta = (e) => {
    if (!root.isConnected) {
      window.removeEventListener('neuron:video-meta-changed', onMeta);
      return;
    }
    liveSync();
    if (e.detail?.url && e.detail.url !== item.url) return;
    // 字幕增删后同步当前视频元素上的 <track>
    try {
      if (item.subtitle?.url) {
        const has = [...video.querySelectorAll('track')].some((t) => t.getAttribute('src') === item.subtitle.url);
        if (!has) {
          [...video.querySelectorAll('track')].forEach((t) => t.remove());
          attachVideoSubtitleTrack(video, item);
        }
      } else {
        [...video.querySelectorAll('track')].forEach((t) => t.remove());
      }
    } catch { /* ignore */ }
    try { video.__clipSync?.(); } catch { /* ignore */ }
    const regions = getVideoRegions(item);
    if (st.activeId && !regions.some((r) => r.id === st.activeId)) st.activeId = null;
    refreshAll();
  };
  window.addEventListener('neuron:video-meta-changed', onMeta);
  refreshAll();
  return root;
}

/** 选择本地字幕文件（.srt / .vtt）→ 转成 WebVTT 保存到库里的 assets → 挂到视频附件上 */
function pickSubtitleFileForVideo(video, item) {
  if (!item) return;
  const input = document.getElementById('subtitleFileInput');
  if (!input) return;
  input.value = '';
  input.onchange = async () => {
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    try {
      if (file.size > 8 * 1024 * 1024) throw new Error('字幕文件太大（上限 8MB）');
      const bytes = new Uint8Array(await file.arrayBuffer());
      const vtt = normalizeSubtitleText(decodeSubtitleBytes(bytes));
      if (!vtt) throw new Error('没有识别到字幕时间轴（支持 .srt / .vtt）');
      const saved = await uploadAssetFile(new File([vtt], 'subtitle.vtt', { type: 'text/vtt' }));
      if (!saved?.url) throw new Error('字幕保存失败');
      item.subtitle = { url: saved.url, name: String(file.name || '字幕').slice(0, 120) };
      const subOwner = findMediaOwnerForItem(item);
      if (subOwner?.item && subOwner.item !== item) subOwner.item.subtitle = { ...item.subtitle };
      // 片段子节点继承字幕：在父节点加载字幕后，已有的片段 / 孙片段节点一起带上（已单独设过字幕的片段不覆盖）
      if (subOwner?.node) {
        eachClipDescendantMedia(subOwner.node, item.url, (m) => {
          if (m !== item && !m.subtitle?.url) m.subtitle = { ...item.subtitle };
        });
      }
      if (video) {
        [...video.querySelectorAll('track')].forEach((t) => t.remove());
        attachVideoSubtitleTrack(video, item);
        try { video.__clipSync?.(); } catch { /* ignore */ }
      }
      scheduleSave();
      refreshVideoStudyUi(item.url, subOwner?.node?.id || null);
      toast(`已加载字幕：${item.subtitle.name}${subOwner?.node && eachClipDescendantCount(subOwner.node, item.url) ? '（片段子节点也会一起显示）' : ''}`, 2800);
    } catch (err) {
      toast('字幕加载失败：' + (err?.message || err), 3600);
    }
  };
  input.click();
}

/** 视频区域标签编辑器：每行一个片段（名称 / 起点 / 终点 / 试播 / 删除）；保留父子嵌套关系，并给缺少缩略图的片段补第一帧 */
function openVideoRegionEditor({ item, video, owner }) {
  if (!item) return;
  const overlay = make('div', 'vr-overlay');
  const box = make('div', 'vr-box');
  overlay.appendChild(box);
  const head = make('div', 'vr-head');
  head.appendChild(make('span', 'vr-title', '视频区域标签'));
  head.appendChild(make('span', 'vr-sub', String(item.name || '视频').slice(0, 42)));
  box.appendChild(head);
  box.appendChild(make('div', 'vr-tip', '每个标签保存一个视频片段（原视频上的时间区间，不复制视频）。在知识图谱 / 资料窗口点标签即从起点播放、到终点自动暂停；子片段（在已选片段内继续切出的片段）用缩进显示。时间可填秒数（65）或 分:秒（1:05）。保存时会自动给新片段截取第一帧当缩略图。'));
  const rowsBox = make('div', 'vr-rows');
  box.appendChild(rowsBox);
  const errEl = make('div', 'vr-err hidden');
  box.appendChild(errEl);
  const foot = make('div', 'vr-foot');
  const addBtn = make('button', 'btn small', '＋ 添加片段');
  addBtn.type = 'button';
  const cancelBtn = make('button', 'btn small', '取消');
  cancelBtn.type = 'button';
  const saveBtn = make('button', 'btn small primary', '保存');
  saveBtn.type = 'button';
  foot.append(addBtn, cancelBtn, saveBtn);
  box.appendChild(foot);

  const duration = () => (Number.isFinite(video?.duration) && video.duration > 0 ? video.duration : Infinity);
  const now = () => {
    const t = Number(video?.currentTime);
    return Number.isFinite(t) && t > 0 ? t : 0;
  };
  const addRow = (r = {}) => {
    const row = make('div', 'vr-row');
    row.__meta = {
      id: r.id || '',
      parent: r.parent || '',
      thumb: r.thumb || '',
      origStart: typeof r.start === 'number' ? r.start : undefined,
    };
    const label = make('input', 'vr-input vr-label');
    label.type = 'text';
    label.placeholder = r.parent ? '子片段名称' : '片段名称（例如：关键步骤）';
    label.maxLength = 60;
    label.value = r.label || '';
    const start = make('input', 'vr-input vr-time vr-start');
    start.type = 'text';
    start.placeholder = '起点 0:12';
    start.value = r.start !== undefined && r.start !== '' ? (typeof r.start === 'number' ? formatVideoTime(r.start) : String(r.start)) : '';
    const dash = make('span', 'vr-dash', '→');
    const end = make('input', 'vr-input vr-time vr-end');
    end.type = 'text';
    end.placeholder = '终点 0:45';
    end.value = r.end !== undefined && r.end !== '' ? (typeof r.end === 'number' ? formatVideoTime(r.end) : String(r.end)) : '';
    const play = make('button', 'vr-ic', '▶');
    play.type = 'button';
    play.title = '试播这一段（按当前输入的时间）';
    play.addEventListener('click', () => {
      const s = parseVideoTimeInput(start.value);
      const e = parseVideoTimeInput(end.value);
      if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) {
        errEl.textContent = '终点必须大于起点';
        errEl.classList.remove('hidden');
        return;
      }
      errEl.classList.add('hidden');
      playVideoSegment(video, { start: s, end: e });
    });
    const del = make('button', 'vr-ic vr-del', '×');
    del.type = 'button';
    del.title = '删除这一行';
    del.addEventListener('click', () => row.remove());
    row.append(label, start, dash, end, play, del);
    rowsBox.appendChild(row);
    return row;
  };
  const old = normalizeVideoRegions(item.regions || []);
  for (const { region: r, depth } of flattenVideoRegions(old)) {
    const row = addRow(r);
    if (depth > 0) row.querySelector('.vr-label').style.paddingLeft = Math.min(depth, 6) * 8 + 'px';
  }
  if (!rowsBox.children.length) {
    const t = now();
    const endT = Number.isFinite(duration()) ? Math.min(duration(), t + 8) : t + 8;
    const row = addRow({ start: t, end: Math.max(t + 1, endT) });
    const labelEl = row.querySelector('.vr-label');
    if (labelEl) labelEl.focus();
  }
  addBtn.addEventListener('click', () => {
    const t = now();
    const endT = Number.isFinite(duration()) ? Math.min(duration(), t + 8) : t + 8;
    const row = addRow({ start: t, end: Math.max(t + 1, endT) });
    const labelEl = row.querySelector('.vr-label');
    if (labelEl) labelEl.focus();
  });
  const close = () => {
    overlay.remove();
    document.removeEventListener('keydown', onKey, true);
  };
  const onKey = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      saveBtn.click();
    }
  };
  document.addEventListener('keydown', onKey, true);
  cancelBtn.addEventListener('click', close);
  overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) close(); });
  saveBtn.addEventListener('click', async () => {
    const rows = [...rowsBox.querySelectorAll('.vr-row')];
    const raw = [];
    const errs = [];
    rows.forEach((row, i) => {
      const meta = row.__meta || {};
      const label = row.querySelector('.vr-label')?.value?.trim() || '';
      const sTxt = row.querySelector('.vr-start')?.value || '';
      const eTxt = row.querySelector('.vr-end')?.value || '';
      if (!label && !sTxt && !eTxt) return;
      const s = parseVideoTimeInput(sTxt);
      const e = parseVideoTimeInput(eTxt);
      if (!Number.isFinite(s) || !Number.isFinite(e)) {
        errs.push(`第 ${i + 1} 行时间格式不对（用秒数或 分:秒）`);
        return;
      }
      if (e <= s) {
        errs.push(`第 ${i + 1} 行终点必须大于起点`);
        return;
      }
      const startR = roundVideoSec(s);
      const endR = roundVideoSec(Number.isFinite(duration()) ? Math.min(duration(), e) : e);
      const entry = { label: label || `片段 ${raw.length + 1}`, start: startR, end: endR };
      if (meta.id) entry.id = meta.id;
      if (meta.parent) entry.parent = meta.parent;
      if (meta.thumb && meta.origStart !== undefined && Math.abs(meta.origStart - startR) < 0.005) entry.thumb = meta.thumb;
      entry._rowNo = i + 1;
      raw.push(entry);
    });
    if (errs.length) {
      errEl.textContent = errs[0];
      errEl.classList.remove('hidden');
      return;
    }
    const cleaned = normalizeVideoRegions(raw);
    if (cleaned.length !== raw.length) {
      errEl.textContent = '有片段的格式无效，请检查后重试';
      errEl.classList.remove('hidden');
      return;
    }
    for (let i = 0; i < raw.length; i++) {
      if (raw[i].parent && cleaned[i].parent !== raw[i].parent) {
        errs.push(`第 ${raw[i]._rowNo} 行「${raw[i].label}」的父片段不存在、范围超出父片段或嵌套超过 8 层`);
      }
    }
    if (errs.length) {
      errEl.textContent = errs[0];
      errEl.classList.remove('hidden');
      return;
    }
    if (!owner) {
      errEl.textContent = '当前视频不在打开的知识图谱里，无法保存（请在主窗口打开该文件后重试）';
      errEl.classList.remove('hidden');
      return;
    }
    // 给没有缩略图（新加的或改了起点的）片段截取第一帧并上传；每次保存最多补 30 个，避免片段很多时等太久
    saveBtn.disabled = true;
    saveBtn.textContent = '保存中…';
    let budget = 30;
    for (let i = 0; i < cleaned.length && budget > 0; i++) {
      if (raw[i].thumb) continue;
      budget--;
      try {
        const blob = await captureFrameBlobAt(item.url, cleaned[i].start, { maxWidth: 480, mime: 'image/jpeg', quality: 0.82 });
        const url = await uploadVideoThumbBlob(blob);
        if (url) cleaned[i].thumb = url;
      } catch { /* 忽略单个缩略图失败，片段照常保存 */ }
    }
    syncOwnerRegions(owner, item, cleaned);
    scheduleSave();
    try { await flushSave(); } catch { /* ignore */ }
    close();
    notifyVideoMetaChanged(item.url);
    try { renderInspector(); } catch { /* ignore */ }
    toast(cleaned.length ? `已保存 ${cleaned.length} 个视频区域标签` : '已清空视频区域标签', 2400);
  });
  document.body.appendChild(overlay);
  setTimeout(() => { const el = rowsBox.querySelector('.vr-label'); if (el) el.focus(); }, 30);
}

// ---------------- 视频播放进度：vault 级持久记忆（粘贴图片 / 切片 / 重开图谱 / 独立窗口都不丢） ----------------
// 存服务端 .playback.json：key = `${mapId}|${nodeId}|${media.url}|${clip 区间}`；按视频原片绝对时间（秒）记录
const playbackStore = new Map(); // fullKey -> { t, d, at }
const playbackDirty = new Map(); // fullKey -> { mapId, key, t, d }
const videoResumePlay = new Map(); // fullKey -> true（重绘前正在播放 → 新视频恢复位置后继续播）
let playbackPushTimer = null;
let playbackRetryTimer = null;

function videoPlaybackKeyFor(nodeId, item) {
  const clip = getVideoClip(item);
  const clipKey = clip ? `${Number(clip.start).toFixed(2)}-${Number(clip.end).toFixed(2)}` : '';
  return `${nodeId || ''}|${item?.url || ''}|${clipKey}`;
}
function playbackFullKey(mapId, key) { return `${mapId || ''}|${key}`; }
function getSavedVideoProgress(mapId, key) {
  return playbackStore.get(playbackFullKey(mapId, key)) || null;
}

async function loadPlaybackStore() {
  try {
    const data = await api('/api/playback');
    const items = data && typeof data.items === 'object' && data.items ? data.items : {};
    for (const mapId of Object.keys(items)) {
      const bucket = items[mapId];
      if (!bucket || typeof bucket !== 'object') continue;
      for (const key of Object.keys(bucket)) {
        const v = bucket[key];
        if (!v || !Number.isFinite(Number(v.t))) continue;
        const fk = playbackFullKey(mapId, key);
        if (!playbackStore.has(fk)) playbackStore.set(fk, { t: Number(v.t) || 0, d: Number(v.d) || 0, at: Number(v.at) || 0 });
      }
    }
  } catch (err) { console.warn('[weave] 读取播放进度失败', err?.message || err); }
}

function schedulePlaybackPush(delay = 900) {
  if (playbackPushTimer) return;
  playbackPushTimer = setTimeout(() => { playbackPushTimer = null; flushPlaybackPush().catch(() => {}); }, delay);
}

async function flushPlaybackPush({ beacon = false } = {}) {
  if (playbackRetryTimer) { clearTimeout(playbackRetryTimer); playbackRetryTimer = null; }
  if (!playbackDirty.size) return;
  const entries = [...playbackDirty.values()];
  playbackDirty.clear();
  const failed = [];
  for (const it of entries) {
    const body = { mapId: it.mapId, key: it.key, t: it.t, d: it.d };
    try {
      if (beacon && typeof navigator !== 'undefined' && navigator.sendBeacon) {
        const blob = new Blob([JSON.stringify(body)], { type: 'application/json' });
        if (!navigator.sendBeacon('/api/playback', blob)) throw new Error('beacon rejected');
      } else {
        const res = await fetch('/api/playback', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-MindLink-Client': CLIENT_ID },
          body: JSON.stringify(body),
          keepalive: true,
        });
        if (!res.ok) throw new Error('HTTP ' + res.status);
      }
    } catch { failed.push(it); }
  }
  if (failed.length) {
    for (const it of failed) {
      const fk = playbackFullKey(it.mapId, it.key);
      if (!playbackDirty.has(fk)) playbackDirty.set(fk, it);
    }
    if (!playbackRetryTimer) playbackRetryTimer = setTimeout(() => { playbackRetryTimer = null; flushPlaybackPush().catch(() => {}); }, 4000);
  }
}

function recordVideoProgress(mapId, key, t, d) {
  if (!mapId || !key) return;
  const fk = playbackFullKey(mapId, key);
  const tv = Math.max(0, Math.round((Number(t) || 0) * 100) / 100);
  const dv = Math.max(0, Math.round((Number(d) || 0) * 100) / 100);
  const prev = playbackStore.get(fk);
  if (prev && Math.abs(prev.t - tv) < 0.01 && Math.abs(prev.d - dv) < 0.5) return;
  playbackStore.set(fk, { t: tv, d: dv, at: Date.now() });
  playbackDirty.set(fk, { mapId, key, t: tv, d: dv });
  schedulePlaybackPush();
}

/** 从某个 DOM 子树里的 <video> 抓取当前进度（重绘 / 保存前调用：先记住旧元素播到哪、是否正在播） */
function captureVideoPlaybackFrom(rootEl) {
  if (!rootEl) return;
  const videos = rootEl.tagName === 'VIDEO' ? [rootEl] : [...(rootEl.querySelectorAll ? rootEl.querySelectorAll('video') : [])];
  for (const v of videos) {
    const info = v.__mlPlayback;
    if (!info || !info.mapId || !info.key) continue;
    const t = Number(v.currentTime);
    const d = Number(v.duration);
    if (Number.isFinite(t)) recordVideoProgress(info.mapId, info.key, v.ended ? 0 : t, Number.isFinite(d) ? d : 0);
    const fk = playbackFullKey(info.mapId, info.key);
    if (!v.paused && !v.ended) videoResumePlay.set(fk, true);
    else videoResumePlay.delete(fk);
  }
}
function captureAllVideoPlayback() {
  for (const v of document.querySelectorAll('video')) {
    const info = v.__mlPlayback;
    if (!info || !info.mapId || !info.key) continue;
    const t = Number(v.currentTime);
    const d = Number(v.duration);
    if (Number.isFinite(t)) recordVideoProgress(info.mapId, info.key, v.ended ? 0 : t, Number.isFinite(d) ? d : 0);
    const fk = playbackFullKey(info.mapId, info.key);
    if (!v.paused && !v.ended) videoResumePlay.set(fk, true);
    else videoResumePlay.delete(fk);
  }
}

/**
 * 给 <video> 挂播放进度保存 / 恢复：
 * - 元数据就绪后回到上次位置（片段子节点只恢复片段区间内的位置；接近片尾的位置视为看完，下次从头）
 * - timeupdate 每秒记一次，pause / seeked / ended 立即记，并异步推送到服务端（窗口关闭用 sendBeacon 兜底）
 * - 重绘前正在播放的（videoResumePlay）恢复位置后自动继续播
 */
function attachVideoProgress(video, node, item, mapId) {
  if (!video || !mapId) return;
  const key = videoPlaybackKeyFor(node?.id, item);
  if (!key || key.startsWith('|')) return;
  video.__mlPlayback = { mapId, key };
  const fk = playbackFullKey(mapId, key);
  let restoring = false;
  let lastRecord = Date.now();
  const saveNow = (force) => {
    if (restoring) return;
    const t = Number(video.currentTime), d = Number(video.duration);
    if (!Number.isFinite(t)) return;
    if (!force && !Number.isFinite(d)) return;
    recordVideoProgress(mapId, key, video.ended ? 0 : t, Number.isFinite(d) ? d : 0);
    lastRecord = Date.now();
  };
  const restore = () => {
    try {
      const saved = getSavedVideoProgress(mapId, key);
      const d = Number(video.duration);
      const clip = getVideoClip(item);
      let target = saved ? Number(saved.t) : 0;
      if (clip) {
        if (!(target >= clip.start && target < clip.end - 0.05)) target = clip.start;
      } else if (Number.isFinite(d) && d > 0) {
        if (!(target > 0.3 && target < d - 0.5)) target = 0;
      } else if (!(target > 0.3)) target = 0;
      if (target > 0.05 && Math.abs((Number(video.currentTime) || 0) - target) > 0.05) {
        restoring = true;
        try { video.currentTime = target; } catch { restoring = false; }
        const done = () => { restoring = false; };
        video.addEventListener('seeked', done, { once: true });
        setTimeout(done, 1500);
      }
      if (videoResumePlay.get(fk)) {
        videoResumePlay.delete(fk);
        try { const p = video.play(); if (p && p.catch) p.catch(() => {}); } catch { /* ignore */ }
      }
      lastRecord = Date.now();
    } catch { /* ignore */ }
  };
  if (video.readyState >= 1) restore();
  else video.addEventListener('loadedmetadata', restore, { once: true });
  video.addEventListener('timeupdate', () => {
    if (restoring) return;
    if (Date.now() - lastRecord < 900) return;
    saveNow(false);
  });
  video.addEventListener('pause', () => saveNow(true));
  video.addEventListener('seeked', () => { if (!restoring) saveNow(true); });
  video.addEventListener('ended', () => {
    recordVideoProgress(mapId, key, 0, Number(video.duration) || 0);
    videoResumePlay.delete(fk);
  });
  video.addEventListener('play', () => { if (Date.now() - lastRecord > 900) saveNow(true); });
}

function renderNodeMedia(el, node) {
  const media = Array.isArray(node?.media) ? node.media : [];
  // 已经挂载在文字上的资源（inline:true）不在节点里再占一张卡片，由文字上的链接 + 图标代替
  const visible = media.filter((m) => m && m.inline !== true);
  // 老版本创建的片段节点没存过尺寸 / 字幕：渲染前从祖先视频补上（之后保存会一并落盘）
  for (const m of media) {
    if (!m || m.kind !== 'video' || !getVideoClip(m)) continue;
    const eff = effectiveVideoMeta(node, m);
    if (!(Number(m.width) > 0) && eff.width > 0) m.width = eff.width;
    if (!(Number(m.height) > 0) && eff.height > 0) m.height = eff.height;
    if (!m.subtitle?.url && eff.subtitle) m.subtitle = { ...eff.subtitle };
  }
  // 结构签名只含会影响「媒体元素本身」的字段：片段 regions / 字幕 subtitle 改动不重建 <video>（保留播放进度与选中状态），由学习面板刷新
  const sig = media.length
    ? JSON.stringify(media.map((m) => ({
      kind: m?.kind, url: m?.url, name: m?.name, title: m?.title, provider: m?.provider,
      size: m?.size, width: m?.width, height: m?.height,
      clip: m?.clip && typeof m.clip === 'object' ? [m.clip.start, m.clip.end] : null,
      poster: m?.poster || '',
      inline: m?.inline === true ? 1 : 0, id: m?.id || '',
    })))
    : '';
  if ((el.dataset.mlMedia || '') === sig) return;
  captureVideoPlaybackFrom(el);
  el.querySelectorAll(':scope > .ml-media').forEach((n) => n.remove());
  if (!visible.length) {
    if (!media.length) delete el.dataset.mlMedia;
    else el.dataset.mlMedia = sig;
    return;
  }
  const box = make('div', 'ml-media');
  for (const item of visible) {
    const def = materialDef(item);
    if (def.docKind === 'video') {
      const wrap = make('div', 'ml-video-wrap');
      wrap.__mlItem = item;
      wrap.title = materialInteractionHint(item) + ' · 右键：资料窗口播放 / 默认程序打开 / 编辑模式';
      const customW = Number(item.width);
      const customH = Number(item.height);
      const clipInfo = getVideoClip(item);
      if (customW > 0) {
        wrap.style.width = Math.round(customW) + 'px';
        wrap.style.maxWidth = 'none';
      }
      // 片段子节点下面还要放自定义控制条：wrap 高度自适应，视频本身保持父节点设置的宽高
      if (customH > 0 && !clipInfo) {
        wrap.style.height = Math.round(customH) + 'px';
      }
      // 普通视频：单击 = 节点内嵌播放（原生控制条）；Shift+单击 = 资料窗口播放
      // 片段子节点：原生控制条会显示整段原视频（如 15:57），改用只覆盖片段长度的自定义控制条（buildClipControls）
      const video = document.createElement('video');
      video.src = item.url;
      video.controls = !clipInfo;
      video.preload = 'metadata';
      video.playsInline = true;
      video.title = item.name || '视频';
      if (item.poster) video.poster = item.poster;
      attachVideoSubtitleTrack(video, item);
      attachVideoClipGuard(video, item); // 片段子节点：只播放 [start, end] 这一段
      attachVideoProgress(video, node, item, state.currentMapId); // 记忆播放进度：重绘/切片/重开图谱后回到上次位置
      if (customH > 0) {
        // 片段：视频高度直接用父节点设置的高度（wrap 还要给控制条留位置）；普通视频维持 wrap 内 100%
        video.style.height = clipInfo ? Math.round(customH) + 'px' : '100%';
        video.style.maxHeight = 'none';
        video.style.objectFit = 'contain';
      }
      video.addEventListener('error', () => {
        wrap.classList.add('video-failed');
        if (!wrap.querySelector('.ml-video-fallback')) wrap.appendChild(makeVideoFallback(item));
      });
      wrap.addEventListener('click', (e) => {
        if (!e.shiftKey || e.target.closest?.('.ml-expand')) return;
        e.preventDefault();
        e.stopPropagation();
        try { video.pause(); } catch { /* ignore */ }
        openMaterialInDoc(item);
      }, true);
      wrap.appendChild(video);
      const expand = make('button', 'ml-expand', '⤢');
      expand.type = 'button';
      expand.title = '在资料窗口里播放（Shift+单击视频同效）';
      expand.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        try { video.pause(); } catch { /* ignore */ }
        openMaterialInDoc(item);
      });
      wrap.appendChild(expand);
      if (clipInfo) {
        wrap.title = `片段 ${formatClipTime(clipInfo.start)}–${formatClipTime(clipInfo.end)}：只播放这一段（进度条也只覆盖片段）· 点击画面播放/暂停 · Shift+单击：在资料窗口打开 · 右键：更多`;
        buildClipControls({ video, item, host: wrap, bigPlay: true });
      }
      box.appendChild(wrap);
      // 视频区域标签（片段）+ 字幕 chip：点标签直接播放这一段
      box.appendChild(buildVideoStudyPanel({ item, video, owner: { node: el.nodeObj, item, el }, allowAdd: true }));
    } else if (def.docKind === 'audio') {
      const wrap = make('div', 'ml-video-wrap ml-audio-wrap');
      wrap.__mlItem = item;
      wrap.title = materialInteractionHint(item) + ' · 右键：资料窗口播放 / 默认程序打开';
      const audio = document.createElement('audio');
      audio.src = item.url;
      audio.controls = true;
      audio.preload = 'metadata';
      audio.title = item.name || '音频';
      wrap.appendChild(audio);
      const expand = make('button', 'ml-expand', '⤢');
      expand.type = 'button';
      expand.title = '在资料窗口里播放（Shift+单击音频同效）';
      expand.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        try { audio.pause(); } catch { /* ignore */ }
        openMaterialInDoc(item);
      });
      wrap.appendChild(expand);
      wrap.addEventListener('click', (e) => {
        if (!e.shiftKey || e.target.closest?.('.ml-expand')) return;
        e.preventDefault();
        e.stopPropagation();
        try { audio.pause(); } catch { /* ignore */ }
        openMaterialInDoc(item);
      }, true);
      box.appendChild(wrap);
    } else if (def.docKind === 'url') {
      const card = make('div', 'ml-link-card');
      card.__mlItem = item;
      card.title = materialInteractionHint(item) + ' · 右键：用浏览器打开 / 更多：' + (item.title || item.url);
      const mlIco = make('span', 'ml-ico');
      mlIco.appendChild(wi('play', 'no-mr'));
      card.appendChild(mlIco);
      card.appendChild(make('span', 'ml-name', item.title || mediaLabel(item)));
      card.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        activateMaterial(item, e);
      });
      box.appendChild(card);
    } else {
      // 文档 / 文件夹 / 其它（含以后扩展的）资料类型：统一附件卡片；单击 / Shift+单击按注册表策略
      const chip = make('div', 'ml-doc-chip');
      const isFolder = def.kind === 'folder';
      const isLink = def.kind === 'link';
      if (isFolder) {
        chip.classList.add('ml-folder-card');
        chip.draggable = true; // 可拖到顶栏「快捷访问」
        chip.addEventListener('dragstart', (e) => startFolderResourceDrag(e, item));
      }
      if (isLink) chip.classList.add('ml-web-card');
      chip.__mlItem = item;
      chip.title = isFolder
        ? materialInteractionHint(item) + ' · 路径：' + folderPathOf(item) + ' · 拖到顶部「快捷访问」可固定 · 右键：更多'
        : isLink
          ? materialInteractionHint(item) + ' · 网址：' + linkUrlOf(item) + ' · 右键：更多'
          : materialInteractionHint(item) + ' · 右键：默认程序打开 / 更多：' + (item.name || '');
      chip.appendChild(mediaWiEl(item));
      chip.appendChild(make('span', 'ml-name', isFolder ? (item.name || folderBaseName(folderPathOf(item)) || '文件夹') : isLink ? linkDisplayTitle(item) : (item.name || mediaLabel(item))));
      chip.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        activateMaterial(item, e);
      });
      box.appendChild(chip);
    }
  }
  el.appendChild(box);
  el.dataset.mlMedia = sig;
}

// 节点有跳转链接时显示清晰的角标（库自带 hyper-link 只有 8px 小字，几乎看不见）
function syncLinkBadges() {
  if (!mind) return;
  for (const el of els.map.querySelectorAll('.me-tpc')) {
    const node = el.nodeObj;
    if (!node) continue;
    const links = getNodeMenuLinks(node.id, node);
    let badge = el.querySelector(':scope > .ml-link-badge');
    if (!links.length) {
      if (badge) badge.remove();
      continue;
    }
    if (!badge) {
      badge = document.createElement('span');
      badge.className = 'ml-link-badge';
      badge.setAttribute('role', 'link');
      badge.addEventListener('pointerdown', (e) => { e.stopPropagation(); });
      badge.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const tpc = badge.parentElement;
        const nid = tpc?.nodeObj?.id;
        if (!nid) return;
        const first = getNodeMenuLinks(nid, tpc.nodeObj).find((l) => l.type === 'url' || l.exists !== false);
        if (!first) { toast('目标节点已不存在'); return; }
        if (e.altKey && !e.shiftKey && first.type === 'node') {
          clearNativeTextSelection();
          if (first.exists === false) { toast('目标节点已不存在'); return; }
          showTargetInRefWindow(first.mapId, first.nodeId, first.label || '');
          return;
        }
        if (state.selectedNodeId !== nid) {
          state.selectedNodeId = nid;
          try { mind?.selectNode(tpc); } catch { /* ignore */ }
          renderInspector();
        }
        if (first.type === 'url') window.open(first.url, '_blank', 'noopener');
        else {
          if (e.shiftKey) clearNativeTextSelection();
          rememberHistoryNode(nid);
          followNodeLink(first.mapId, first.nodeId, { newWindow: e.shiftKey });
        }
      });
      el.appendChild(badge);
    }
    if (badge.dataset.mlCount !== String(links.length)) {
      badge.dataset.mlCount = String(links.length);
      badge.textContent = '';
      badge.appendChild(wi('link', 'no-mr'));
      if (links.length > 1) badge.appendChild(make('span', 'lb-count', String(links.length)));
    }
    const labels = links.map((l) => l.label || (l.type === 'url' ? l.url : '')).filter(Boolean);
    badge.title = `有 ${links.length} 条跳转链接${labels.length ? '：' + labels.slice(0, 4).join(' / ') : ''}`
      + '（点击在当前窗口跳转 / 网页在浏览器打开 · Shift+点击新窗口打开 / 网页在新标签页打开 · Alt+点击在已打开的参考窗口显示 · 右键角标或节点可选任意一条）';
  }
}

const observedSizeNodes = new WeakSet();

// 节点内容（图片 / 视频 / 文档 / 富文本）会改变节点实际尺寸，而 mind-elixir 只在操作时重绘连线，
// 因此需要在尺寸变化后主动重绘分支，否则连线与节点会错位（焦点图/混合资源节点尤其明显）。
function relinkBranches() {
  if (!mind) return;
  const mapEl = els.map;
  if (!mapEl || !mapEl.isConnected) return;
  const rect = mapEl.getBoundingClientRect();
  if (rect.width < 20 || rect.height < 20) return; // 知识图谱标签页被切走（隐藏）时不重绘连线，避免零尺寸算出 NaN 路径
  const obs = richObserver;
  if (obs) obs.disconnect();
  try { mind.linkDiv(); } catch { /* ignore */ }
  if (obs) {
    obs.takeRecords();
    obs.observe(els.map, { childList: true, subtree: true });
  }
}

let relinkScheduled = false;
function scheduleRelink() {
  if (relinkScheduled) return;
  relinkScheduled = true;
  requestAnimationFrame(() => {
    relinkScheduled = false;
    relinkBranches();
    if (state.rootCenterPending && mind && mind.scaleVal <= MIN_FIT_SCALE + 1e-6) {
      try { fitCanvasView(); } catch { /* ignore */ }
    }
  });
}

function watchNodeSizes() {
  if (typeof ResizeObserver === 'undefined' || !els.map) return;
  if (!nodeSizeObserver) nodeSizeObserver = new ResizeObserver(() => scheduleRelink());
  for (const el of els.map.querySelectorAll('.me-tpc')) {
    if (observedSizeNodes.has(el)) continue;
    observedSizeNodes.add(el);
    nodeSizeObserver.observe(el);
  }
}

// ---------------- XMind 式连线 ----------------
// 库默认连线从节点底部/居中位置出线（二次曲线绕过节点），看起来像从节点下面长出来；
// 这里在库每次 linkDiv 之后，用真实 DOM 几何重画一遍：
//   · 主干：根节点右侧中点 → 一级节点左侧中点
//   · 子分支：父节点右侧中点 → 每个子节点左侧中点（同一父节点的线从同一点扇形展开）
// 水平切线进出（三次贝塞尔），效果与 XMind 逻辑图一致；折叠按钮就能稳稳贴在节点右侧中点上。
function xmindBranchPath(sx, sy, ex, ey) {
  const r = (n) => Math.round(n * 100) / 100;
  const dx = ex - sx;
  if (Math.abs(ey - sy) < 0.5 || dx <= 1) return `M ${r(sx)} ${r(sy)} L ${r(ex)} ${r(ey)}`;
  const k = Math.max(6, Math.min(dx * 0.55, 80));
  return `M ${r(sx)} ${r(sy)} C ${r(sx + k)} ${r(sy)} ${r(ex - k)} ${r(ey)} ${r(ex)} ${r(ey)}`;
}

function redrawWeaveLines() {
  if (!mind || !els.map || !els.map.isConnected) return;
  const mapEl = els.map;
  const nodesEl = mapEl.querySelector('.me-nodes');
  const linesSvg = mapEl.querySelector('.lines');
  if (!nodesEl || !linesSvg) return;
  const nodesRect = nodesEl.getBoundingClientRect();
  if (nodesRect.width < 20 || nodesRect.height < 20) return;
  // 画布被缩放时 getBoundingClientRect 是屏幕像素，需要换算回缩放前的布局像素
  const k = nodesEl.offsetWidth > 0 ? nodesRect.width / nodesEl.offsetWidth : 1;
  const scale = k > 0 ? k : 1;
  const linesRect = linesSvg.getBoundingClientRect();
  const mainBase = (linesRect.width > 0 && linesRect.height > 0) ? linesRect : nodesRect;
  const rootEl = nodesEl.querySelector('.me-root');
  if (!rootEl) return;
  const NS = 'http://www.w3.org/2000/svg';
  const mkPath = (d, color, width) => {
    const p = document.createElementNS(NS, 'path');
    p.setAttribute('d', d);
    p.setAttribute('fill', 'none');
    p.setAttribute('stroke', color);
    p.setAttribute('stroke-width', String(width));
    p.setAttribute('stroke-linecap', 'round');
    return p;
  };
  const palette = (mind.theme && mind.theme.palette) || ['#4c9e72'];
  const rr = rootEl.getBoundingClientRect();
  const rootX = (rr.right - mainBase.left) / scale;
  const rootY = (rr.top + rr.height / 2 - mainBase.top) / scale;
  const mains = [...nodesEl.querySelectorAll('.me-main > .me-wrapper')];
  const mainFrag = document.createDocumentFragment();
  for (let i = 0; i < mains.length; i++) {
    const mw = mains[i];
    const tpc = mw.querySelector(':scope > .me-parent > .me-tpc') || mw.querySelector('.me-tpc');
    if (!tpc || !tpc.nodeObj) continue;
    const color = tpc.nodeObj.branchColor || palette[i % palette.length];
    const tr = tpc.getBoundingClientRect();
    const tx = (tr.left - mainBase.left) / scale;
    const ty = (tr.top + tr.height / 2 - mainBase.top) / scale;
    mainFrag.appendChild(mkPath(xmindBranchPath(rootX, rootY, tx, ty), color, 2.5));
    // 子分支画在这个一级节点的 subLines svg 里（坐标相对该 wrapper 左上角）
    const subSvg = [...mw.children].find((c) => c.tagName && c.tagName.toLowerCase() === 'svg' && c.classList.contains('subLines'));
    if (!subSvg) continue;
    const mwRect = mw.getBoundingClientRect();
    const subFrag = document.createDocumentFragment();
    const walk = (wrapper, parentTpc, branchColor) => {
      const childrenBox = [...wrapper.children].find((c) => c.classList && c.classList.contains('me-children'));
      if (!childrenBox) return;
      const pr = parentTpc.getBoundingClientRect();
      const sx = (pr.right - mwRect.left) / scale;
      const sy = (pr.top + pr.height / 2 - mwRect.top) / scale;
      for (const cw of childrenBox.children) {
        if (!cw.classList || !cw.classList.contains('me-wrapper')) continue;
        const ctpc = cw.querySelector(':scope > .me-parent > .me-tpc') || cw.querySelector('.me-tpc');
        if (!ctpc || !ctpc.nodeObj) continue;
        const cr = ctpc.getBoundingClientRect();
        const ex = (cr.left - mwRect.left) / scale;
        const ey = (cr.top + cr.height / 2 - mwRect.top) / scale;
        const cColor = ctpc.nodeObj.branchColor || branchColor;
        subFrag.appendChild(mkPath(xmindBranchPath(sx, sy, ex, ey), cColor, 2));
        walk(cw, ctpc, cColor);
      }
    };
    walk(mw, tpc, color);
    subSvg.textContent = '';
    subSvg.appendChild(subFrag);
  }
  linesSvg.textContent = '';
  linesSvg.appendChild(mainFrag);
}

/** 接管 mind.linkDiv：库每次重画连线后，立即用我们的几何覆盖（滚动 / 折叠 / 拖拽 / 尺寸变化都会触发） */
function installXmindLines(mindInstance) {
  if (!mindInstance || mindInstance.__weaveLinesInstalled) return;
  mindInstance.__weaveLinesInstalled = true;
  const orig = mindInstance.linkDiv.bind(mindInstance);
  mindInstance.linkDiv = (...args) => {
    const out = orig(...args);
    try { redrawWeaveLines(); } catch (err) { console.warn('[weave] 连线重绘失败', err); }
    return out;
  };
  try { redrawWeaveLines(); } catch { /* ignore */ }
}

function applyNodeEnhancements() {
  if (!mind) return;
  const mapEl = els.map;
  if (mapEl && (!mapEl.isConnected || (() => { const r = mapEl.getBoundingClientRect(); return r.width < 20 || r.height < 20; })())) {
    state.enhancePending = true; // 面板被隐藏 / 切到别的标签页：等重新显示（onShow）时再套用，避免隐藏画布算连线出现 NaN
    return;
  }
  state.enhancePending = false;
  state.applying = true;
  let dataChanged = false;
  try {
    for (const el of els.map.querySelectorAll('.me-tpc')) {
      const node = el.nodeObj;
      if (!node) continue;
      dataChanged = syncRichNodeData(node) || dataChanged;
      if (normalizeInlineMediaState(node)) dataChanged = true;
      const textEl = el.querySelector(':scope > .text');
      // 其它窗口正在编辑的草稿（dataset.draftOrig）保留显示，不拿本地旧内容覆盖；正式保存后整图同步接管
      if (textEl && node.id !== state.editingNodeId && el.dataset.draftOrig == null) renderRichInto(textEl, node);
      // 资源组合标记（图片 / 文本 / 附件）：用于混合资源节点的统一单列排版
      const hasImage = Boolean(node.image?.url);
      const hasMedia = Array.isArray(node.media) && node.media.length > 0;
      const hasText = Boolean(String(node.topic ?? '').trim());
      el.classList.toggle('has-image', hasImage);
      el.classList.toggle('has-media', hasMedia);
      el.classList.toggle('has-text', hasText);
      const imgEl = el.querySelector(':scope > img');
      if (imgEl) {
        imgEl.title = state.editMode
          ? '编辑模式：拖右下角的蓝色手柄调整图片大小 · 右键：退出编辑模式 / 删除图片'
          : materialInteractionHint({ kind: 'image' }) + ' · 右键：用系统默认程序打开 / 更多（进入编辑模式可拖动调整大小 / 删除图片）';
        imgEl.draggable = false;
      }
      // 图片 / 视频被放大后，允许节点本身跟着变宽（否则会被 320px 的节点最大宽度裁住）
      const baseMax = el.classList.contains('me-root') ? 360 : 320;
      let customMax = Number(node.image?.width) || 0;
      if (Array.isArray(node.media)) {
        for (const m of node.media) if (m?.kind === 'video') customMax = Math.max(customMax, Number(m.width) || 0);
      }
      if (customMax > baseMax - 24) el.style.maxWidth = Math.round(customMax + 32) + 'px';
      else el.style.removeProperty('max-width');
      renderNodeMedia(el, node);
      // 折叠 / 展开按钮（自绘 clay 小图标）：补悬停提示，展开时显示收起图标、折叠时显示展开图标
      const epd = el.parentElement?.classList.contains('me-parent') ? el.parentElement.querySelector(':scope > .me-epd') : null;
      if (epd) {
        const folded = node.expanded === false;
        epd.title = folded ? '展开子节点' : '折叠子节点';
        epd.classList.toggle('ml-folded', folded);
        const foldIcon = folded ? '/static/icons/ui-unfold.png' : '/static/icons/ui-fold.png';
        if (epd.dataset.mlFoldIcon !== foldIcon) {
          epd.dataset.mlFoldIcon = foldIcon;
          epd.style.setProperty('background-image', 'url("' + foldIcon + '")', 'important');
        }
      }
    }
    fitEditBoxToNode();
    syncImageResizer();
    syncLinkBadges();
    syncMarkBadges();
    syncIconBadges();
    refreshBookmarkBadges();
    watchNodeSizes();
    relinkBranches();
  } finally {
    if (richObserver) richObserver.takeRecords();
    state.applying = false;
  }
  if (dataChanged && !state.silent) scheduleSave();
}

function selectTpc(tpc) {
  if (!tpc?.nodeObj || !mind) return;
  if (state.textSel && state.textSel.nodeId !== tpc.nodeObj.id) clearTextSelectionSnapshot();
  state.selectedNodeId = tpc.nodeObj.id;
  try {
    // 不能用 mind.selectNode：库内部先 scrollIntoView，节点靠近视口边缘（<50px）时会把整幅画布平移过去，
    // 表现为「点一下节点 / 删除图片后画面莫名跳到其他地方」。这里只做选中，不动画布视口。
    if (typeof mind.clearSelection === 'function' && typeof mind.selectNodes === 'function') {
      mind.clearSelection();
      mind.selectNodes(tpc);
    } else {
      mind.selectNode(tpc);
    }
  } catch { /* ignore */ }
  renderInspector();
  syncImageResizer();
  try { syncMultiSelectBar(); } catch { /* ignore */ }
}

// ---------------- 节点内富文本：选区 / 右键菜单 / 局部链接 ----------------
function getNodeRuns(node) {
  const valid = validRichForNode(node);
  if (valid) return valid;
  const topic = String(node?.topic ?? '');
  return topic ? [{ t: topic }] : [];
}

function textOffsetsFromRange(range, root) {
  const pre = document.createRange();
  pre.selectNodeContents(root);
  pre.setEnd(range.startContainer, range.startOffset);
  const start = pre.toString().length;
  const pre2 = document.createRange();
  pre2.selectNodeContents(root);
  pre2.setEnd(range.endContainer, range.endOffset);
  const end = pre2.toString().length;
  return { start, end };
}

function selectOffsets(root, start, end) {
  if (!root) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let pos = 0;
  let startNode = null;
  let startOffset = 0;
  let endNode = null;
  let endOffset = 0;
  let n;
  while ((n = walker.nextNode())) {
    const len = n.nodeValue.length;
    if (!startNode && start <= pos + len) {
      startNode = n;
      startOffset = Math.max(0, start - pos);
    }
    if (end <= pos + len) {
      endNode = n;
      endOffset = Math.max(0, end - pos);
      break;
    }
    pos += len;
  }
  if (!startNode || !endNode) return;
  // 选区终点落在文本节点末尾且后面还有节点时，归一化交给浏览器
  try {
    const range = document.createRange();
    range.setStart(startNode, Math.min(startOffset, startNode.nodeValue.length));
    range.setEnd(endNode, Math.min(endOffset, endNode.nodeValue.length));
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
  } catch { /* ignore */ }
}

/** 编辑框内选中文字点右键加粗 / 改色前：先把草稿提交进节点并退出编辑，再按纯文本 offset 套富文本 */
function prepareRichEditContext(ctx) {
  if (!ctx?.fromEdit) return true;
  const box = document.getElementById('input-box');
  const el = findNodeElement(ctx.nodeId);
  const node = el?.nodeObj;
  if (!node) return false;
  if (box) {
    const text = editBoxDraftText(box).trim();
    if (text !== String(node.topic ?? '')) {
      node.topic = text;
      syncRichNodeData(node); // 保住未改动部分的已有格式
    }
    try { box.blur(); } catch { /* ignore */ }
  }
  delete ctx.fromEdit;
  if (state.editingNodeId === ctx.nodeId) state.editingNodeId = null;
  const textEl = el.querySelector(':scope > .text');
  if (textEl) {
    delete textEl.dataset.mlRich;
    renderRichInto(textEl, node);
  }
  scheduleApply();
  return ctx.end > ctx.start;
}

function commitRich(nodeId, runs, { restoreSelection = false } = {}) {
  const el = findNodeElement(nodeId);
  if (!el?.nodeObj) return false;
  const node = el.nodeObj;
  const norm = normalizeRuns(runs);
  if (norm.length && hasRichFormat(norm)) node.rich = norm;
  else delete node.rich;
  const textEl = el.querySelector(':scope > .text');
  if (textEl) {
    // 不先清 dataset：renderRichInto 靠它判断“之前渲染过富文本”，清除格式时才能把旧 span 换回纯文本
    renderRichInto(textEl, node);
    if (restoreSelection && state.richMenuCtx) {
      selectOffsets(textEl, state.richMenuCtx.start, state.richMenuCtx.end);
    }
  }
  // 行内链接增删后，节点右上角链接角标计数（含正文行内链接）要立即同步
  try { syncLinkBadges(); } catch { /* ignore */ }
  scheduleSave();
  return true;
}

/** 右键菜单里的「链接到另一窗口选中的节点」：每次打开菜单按当前其它窗口选中的节点动态生成 */
function renderRichPeerLinks(nodeId) {
  const box = document.getElementById('rmPeerLinks');
  if (!box) return;
  const targets = peerTargetsForNode(nodeId);
  state.richMenuTargets = targets;
  box.innerHTML = '';
  if (!targets.length) {
    box.appendChild(make('div', 'rm-peer-empty', '先在其它窗口（A 主窗口 / B 参考窗口 / 参考板窗格）选中要链接到的节点，再回来右键选中文字'));
    return;
  }
  targets.slice(0, 4).forEach((t, idx) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'rm-item rm-peer-link';
    btn.dataset.act = 'linkpeer';
    btn.dataset.idx = String(idx);
    btn.title = `把选中的文字链接到 ${t.label} 的节点「${t.topic || '（无文字节点）'}」（行内链接 + 双向出链，单击文字可跳过去）`;
    const ico = document.createElement('span');
    ico.className = 'wi wi-link';
    btn.appendChild(ico);
    btn.appendChild(document.createTextNode(`链接到 ${t.label}「${shortTopic(t.topic)}」`));
    box.appendChild(btn);
  });
}

async function linkSelectionToPeer(ctx, target) {
  const res = await addInlineLink(ctx, target);
  if (!res?.ok) { toast('创建链接失败：' + (res?.error || '未知错误'), 3200); return; }
  toast(res.created === false
    ? '已为选中文字添加链接（之前已链接过）'
    : `已把选中文字链接到${target.label}的「${shortTopic(target.topic)}」（单击文字可跳过去）`, 3000);
}

/** 选中文字范围 [start,end) 若覆盖到库内行内链接，返回该链接目标（供右键「在指定窗口显示」） */
function findLinkTargetInRuns(runs, start, end) {
  let pos = 0;
  for (const r of Array.isArray(runs) ? runs : []) {
    const len = String(r?.t ?? '').length;
    const from = pos;
    const to = pos + len;
    pos = to;
    if (!len || !r?.l) continue;
    if (to <= start || from >= end) continue;
    const href = String(r.l);
    if (!href.startsWith('mindlink://')) continue;
    const raw = href.slice('mindlink://'.length);
    const sep = raw.indexOf(':');
    if (sep <= 0) continue;
    const mapId = raw.slice(0, sep);
    const nodeId = raw.slice(sep + 1);
    if (!mapId || !nodeId) continue;
    return { mapId, nodeId, label: String(r.t || '').replace(/\s+/g, ' ').trim().slice(0, 40) };
  }
  return null;
}

function openRichMenu(ctx, x, y) {
  state.richMenuCtx = ctx;
  state.richMenuLinkTarget = null;
  const el = findNodeElement(ctx.nodeId);
  const node = el?.nodeObj;
  if (!node) return;
  let runs = getNodeRuns(node);
  let savedRuns = runs;
  if (ctx.fromEdit) {
    // 编辑框里选的是草稿文字：草稿和已保存文字不同时按纯文本算「是否已加粗」
    const box = document.getElementById('input-box');
    const draft = box ? editBoxDraftText(box).trim() : String(node.topic ?? '');
    if (draft !== String(node.topic ?? '')) { runs = draft ? [{ t: draft }] : []; savedRuns = []; }
  }
  state.richMenuLinkTarget = findLinkTargetInRuns(savedRuns, ctx.start, ctx.end);
  if (els.rmSendRef) {
    const target = state.richMenuLinkTarget;
    els.rmSendRef.style.display = target ? '' : 'none';
    els.rmSendRef.title = target
      ? `把这个文字链接的目标节点送到已打开的参考窗口显示（有多个参考窗口时让你选择；没有就新开一个），当前窗口不跳转：${target.label || '目标节点'}`
      : '';
  }
  if (els.rmCopyLink) {
    const target = state.richMenuLinkTarget;
    els.rmCopyLink.style.display = target ? '' : 'none';
    els.rmCopyLink.title = target ? `复制这段文字链接的地址（mindlink://…）：${target.label || '目标节点'}` : '';
  }
  const allBold = rangeEvery(runs, ctx.start, ctx.end, 'b');
  els.rmBold.textContent = allBold ? '取消加粗' : '加粗';
  renderRichPeerLinks(ctx.nodeId);
  els.richMenu.classList.remove('hidden');
  const rect = els.richMenu.getBoundingClientRect();
  const left = Math.min(x, window.innerWidth - rect.width - 8);
  const top = Math.min(y, window.innerHeight - rect.height - 8);
  els.richMenu.style.left = Math.max(8, left) + 'px';
  els.richMenu.style.top = Math.max(8, top) + 'px';
}

function closeRichMenu() {
  if (!els.richMenu) return;
  els.richMenu.classList.add('hidden');
  state.richMenuCtx = null;
  state.richMenuLinkTarget = null;
}

function applyBoldToSelection() {
  const ctx = state.richMenuCtx;
  if (!ctx) return;
  if (!prepareRichEditContext(ctx)) return;
  const el = findNodeElement(ctx.nodeId);
  const node = el?.nodeObj;
  if (!node) return;
  const runs = getNodeRuns(node);
  const allBold = rangeEvery(runs, ctx.start, ctx.end, 'b');
  const next = styleRange(runs, ctx.start, ctx.end, (r) => {
    if (allBold) delete r.b;
    else r.b = true;
  });
  commitRich(ctx.nodeId, next, { restoreSelection: true });
  els.rmBold.textContent = allBold ? '加粗' : '取消加粗';
}

function applyColorToSelection(color) {
  const ctx = state.richMenuCtx;
  if (!ctx) return;
  if (!prepareRichEditContext(ctx)) return;
  const el = findNodeElement(ctx.nodeId);
  const node = el?.nodeObj;
  if (!node) return;
  const runs = getNodeRuns(node);
  const next = styleRange(runs, ctx.start, ctx.end, (r) => {
    if (color) r.c = color;
    else delete r.c;
  });
  commitRich(ctx.nodeId, next, { restoreSelection: true });
}

function removeLinkEntries(nodeId, hrefs) {
  let changed = false;
  const list = state.links[nodeId] || [];
  if (!list.length) return;
  const all = [...hrefs].filter(Boolean);
  const tos = new Set(all.filter((h) => h.startsWith('mindlink://')).map((h) => h.slice('mindlink://'.length)));
  const urls = new Set(all.filter((h) => !h.startsWith('mindlink://')));
  if (!tos.size && !urls.size) return;
  const kept = list.filter((l) => !((l.to && tos.has(l.to)) || (l.url && urls.has(l.url))));
  if (kept.length !== list.length) {
    changed = true;
    if (kept.length) state.links[nodeId] = kept;
    else delete state.links[nodeId];
  }
  if (changed) applyHyperLinks(nodeId);
}

/** 右键移除行内链接 / 清除格式后：库内双向链接也两边一起移除（对方出链 + 行内标记）；外部网页链接只清本地 */
async function unlinkRemovedLinks(nodeId, removedHrefs) {
  let linked = false;
  for (const href of removedHrefs || []) {
    if (!href || !href.startsWith('mindlink://')) continue;
    const raw = href.slice('mindlink://'.length);
    const sep = raw.indexOf(':');
    if (sep <= 0) continue;
    const mapId = raw.slice(0, sep), targetId = raw.slice(sep + 1);
    if (!mapId || !targetId) continue;
    try {
      await api('/api/links/remove', jsonOptions('POST', {
        from: { mapId: state.currentMapId, nodeId },
        to: { mapId, nodeId: targetId },
      }));
      linked = true;
    } catch { /* 目标已不存在等：本地已清理，忽略 */ }
  }
  if (linked && state.currentMapId) {
    try { await refreshCurrentLinksFromServer(); } catch { /* ignore */ }
    applyHyperLinks(nodeId);
  }
  return linked;
}

async function applyUnlinkToSelection() {
  const ctx = state.richMenuCtx;
  if (!ctx) return;
  if (!prepareRichEditContext(ctx)) return;
  const el = findNodeElement(ctx.nodeId);
  const node = el?.nodeObj;
  if (!node) return;
  const runs = getNodeRuns(node);
  const before = new Set(runs.map((r) => r.l).filter(Boolean));
  const beforeRes = new Set(runs.map((r) => r.r).filter(Boolean));
  const next = styleRange(runs, ctx.start, ctx.end, (r) => { delete r.l; delete r.r; });
  const after = new Set(next.map((r) => r.l).filter(Boolean));
  const removed = [...before].filter((h) => !after.has(h));
  const afterRes = new Set(next.map((r) => r.r).filter(Boolean));
  const removedRes = [...beforeRes].filter((id) => !afterRes.has(id));
  commitRich(ctx.nodeId, next, { restoreSelection: true });
  closeRichMenu();
  const restored = normalizeInlineMediaState(node);
  if (restored) { try { applyNodeEnhancements(); } catch { scheduleApply(); } }
  if (removed.length) removeLinkEntries(ctx.nodeId, removed);
  if (removed.length || removedRes.length || restored) {
    try {
      await saveNow();
      await unlinkRemovedLinks(ctx.nodeId, removed);
    } catch (err) { toast('保存失败：' + err.message); }
    renderInspector();
    if (removedRes.length) toast('已取消文字上的资源挂载（资源回到节点附件卡片）');
  }
}

async function clearFormatOfSelection() {
  const ctx = state.richMenuCtx;
  if (!ctx) return;
  if (!prepareRichEditContext(ctx)) return;
  const el = findNodeElement(ctx.nodeId);
  const node = el?.nodeObj;
  if (!node) return;
  const runs = getNodeRuns(node);
  const before = new Set(runs.map((r) => r.l).filter(Boolean));
  const beforeRes = new Set(runs.map((r) => r.r).filter(Boolean));
  const next = styleRange(runs, ctx.start, ctx.end, (r) => {
    delete r.b;
    delete r.c;
    delete r.l;
    delete r.r;
  });
  const after = new Set(next.map((r) => r.l).filter(Boolean));
  const removed = [...before].filter((h) => !after.has(h));
  const afterRes = new Set(next.map((r) => r.r).filter(Boolean));
  const removedRes = [...beforeRes].filter((id) => !afterRes.has(id));
  commitRich(ctx.nodeId, next, { restoreSelection: true });
  closeRichMenu();
  const restored = normalizeInlineMediaState(node);
  if (restored) { try { applyNodeEnhancements(); } catch { scheduleApply(); } }
  if (removed.length) removeLinkEntries(ctx.nodeId, removed);
  if (removed.length || removedRes.length || restored) {
    try {
      await saveNow();
      await unlinkRemovedLinks(ctx.nodeId, removed);
    } catch (err) { toast('保存失败：' + err.message); }
    renderInspector();
  }
}

async function addInlineLink(ctx, target) {
  if (!ctx || !prepareRichEditContext(ctx)) return { ok: false, error: '请先选中一段文字' };
  const el = findNodeElement(ctx.nodeId);
  const node = el?.nodeObj;
  if (!node) return { ok: false, error: '节点已不存在' };
  if (!target?.mapId || !target?.nodeId) return { ok: false, error: '目标节点无效' };
  if (target.mapId === state.currentMapId && target.nodeId === ctx.nodeId) {
    return { ok: false, error: '不能把文字链接到它所在的节点自己' };
  }
  const href = `mindlink://${target.mapId}:${target.nodeId}`;
  const next = styleRange(getNodeRuns(node), ctx.start, ctx.end, (r) => { delete r.r; r.l = href; });
  commitRich(ctx.nodeId, next, { restoreSelection: false });
  if (normalizeInlineMediaState(node)) { try { applyNodeEnhancements(); } catch { scheduleApply(); } }
  try {
    // 先保存富文本（行内链接标记），再由服务端把双向链接条目写进两边
    await saveNow();
    const result = await api('/api/links', jsonOptions('POST', {
      from: { mapId: state.currentMapId, nodeId: ctx.nodeId },
      to: { mapId: target.mapId, nodeId: target.nodeId },
    }));
    await refreshCurrentLinksFromServer();
    applyHyperLinks(ctx.nodeId);
    scheduleApply();
    renderInspector();
    clearTextSelectionSnapshot(); // 选区已用来建链接，保留提示收起
    return { ok: true, created: result?.created !== false };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

/** 当前窗口选中的文字（节点正文选区 / 编辑框草稿选区）：没有选区返回 null。跨窗口建链用 */
function currentTextSelection() {
  const editBox = document.getElementById('input-box');
  if (editBox) {
    const sel0 = window.getSelection();
    if (sel0 && sel0.rangeCount && !sel0.isCollapsed) {
      const range0 = sel0.getRangeAt(0);
      if (editBox.contains(range0.startContainer) && editBox.contains(range0.endContainer)) {
        const editId = state.editingNodeId || editBox.closest?.('.me-tpc')?.nodeObj?.id;
        const editTpc = editId ? findNodeElement(editId) : null;
        if (editId && editTpc?.nodeObj) {
          const raw = editBoxDraftText(editBox);
          const draft = raw.trim();
          const lead = raw.length - raw.replace(/^\s+/, '').length;
          const offs = textOffsetsFromRange(range0, editBox);
          const start = Math.max(0, Math.min(draft.length, offs.start - lead));
          const end = Math.max(0, Math.min(draft.length, offs.end - lead));
          if (end > start) return { nodeId: editId, start, end, fromEdit: true, text: draft.slice(start, end) };
        }
      }
    }
    return null;
  }
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount || sel.isCollapsed) return null;
  const range = sel.getRangeAt(0);
  let textEl = null;
  for (const t of document.querySelectorAll('#map .me-tpc > .text')) {
    if (t.contains(range.startContainer) && t.contains(range.endContainer)) { textEl = t; break; }
  }
  if (!textEl) return null;
  const tpc = textEl.parentElement;
  const node = tpc?.nodeObj;
  if (!node) return null;
  const { start, end } = textOffsetsFromRange(range, textEl);
  if (end <= start) return null;
  const text = runsToPlain(getNodeRuns(node)).slice(start, end).replace(/\s+/g, ' ').trim();
  return { nodeId: node.id, start, end, text };
}

// ---------------- 文字选区保留（切到别的窗口不丢：快照 + 回来恢复高亮 + 跨窗口共享） ----------------
// 以前建链用实时 DOM 选区：切到辅助窗口点节点，主窗口的原生选区就没了，只能退回成节点链接。
// 现在选中文字后立刻快照（图 / 节点 / 起止 / 文字），只有在本窗口画布里重新点击、换图、改文字或点 × 才清。
let selSnapshotTimer = 0;
let selBroadcastTimer = 0;

function textSelView(snap) {
  if (!snap || !snap.text) return null;
  let nodeTopic = snap.nodeTopic || '';
  if (!nodeTopic && snap.nodeId) {
    try { nodeTopic = findNodeElement(snap.nodeId)?.nodeObj?.topic || ''; } catch { /* ignore */ }
  }
  return {
    nodeId: snap.nodeId,
    text: String(snap.text).slice(0, 120),
    start: snap.start,
    end: snap.end,
    at: snap.at || Date.now(),
    fromEdit: Boolean(snap.fromEdit),
    nodeTopic: String(nodeTopic || '').slice(0, 60),
  };
}
/** 快照是否仍有效：同一张图、节点还在、文字没被改过、范围合法 */
function validateTextSel(snap) {
  if (!snap || !snap.mapId || !snap.nodeId) return null;
  if (snap.mapId !== state.currentMapId) return null;
  const el = findNodeElement(snap.nodeId);
  const node = el?.nodeObj;
  if (!node) return null;
  const plain = runsToPlain(getNodeRuns(node));
  const start = Number(snap.start), end = Number(snap.end);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || start < 0 || end > plain.length) return null;
  const nowText = plain.slice(start, end).replace(/\s+/g, ' ').trim();
  if (!nowText) return null;
  if (snap.text && nowText !== snap.text) return null; // 节点文字被改过：旧选区失效
  return { ...snap, mapId: state.currentMapId, start, end, text: nowText };
}
/** 当前可用于建链的文字选区：实时选区优先，其次保留的快照（切窗口后仍能用） */
function effectiveTextSelection() {
  const live = currentTextSelection();
  if (live && live.text) return live;
  const snap = state.textSel ? validateTextSel(state.textSel) : null;
  if (state.textSel && !snap) { state.textSel = null; try { updateSelKeepChip(); } catch { /* ignore */ } }
  return snap;
}
function scheduleSelBroadcast() {
  clearTimeout(selBroadcastTimer);
  selBroadcastTimer = setTimeout(() => { try { broadcastSwapView(); } catch { /* ignore */ } }, 90);
}
function updateSelKeepChip() {
  const box = els.selKeepChip;
  if (!box) return;
  const snap = state.textSel ? validateTextSel(state.textSel) : null;
  if (!snap) {
    if (state.textSel) state.textSel = null;
    box.classList.add('hidden');
    return;
  }
  const live = currentTextSelection();
  const liveSame = Boolean(live && live.nodeId === snap.nodeId && live.start === snap.start && live.end === snap.end);
  // 本窗口有焦点且原生选区还在 → 不需要提示；失焦或原生选区已没 / 点了工具栏后仍显示
  const focused = typeof document.hasFocus === 'function' ? document.hasFocus() : true;
  const show = !focused || !liveSame;
  box.classList.toggle('hidden', !show);
  if (show) {
    if (els.selKeepText) els.selKeepText.textContent = `「${shortTopic(snap.text, 22)}」`;
    box.title = `已保留文字选区（${selfWindowLabel()}）：切到其它窗口不会丢；点击回到并选中这段文字，点 × 清除`;
  }
}
function captureTextSelectionSnapshot() {
  if (document.getElementById('input-box')) { updateSelKeepChip(); return; }
  const live = currentTextSelection();
  if (live && live.text && !live.fromEdit && state.currentMapId) {
    const prev = state.textSel;
    const changed = !prev || prev.mapId !== state.currentMapId || prev.nodeId !== live.nodeId
      || prev.start !== live.start || prev.end !== live.end || prev.text !== live.text;
    state.textSel = { mapId: state.currentMapId, nodeId: live.nodeId, start: live.start, end: live.end, text: live.text, at: Date.now() };
    if (changed) scheduleSelBroadcast();
  }
  updateSelKeepChip();
}
function clearTextSelectionSnapshot({ broadcast = true } = {}) {
  if (!state.textSel) return;
  state.textSel = null;
  try { updateSelKeepChip(); } catch { /* ignore */ }
  if (broadcast) scheduleSelBroadcast();
}
/** 把保留的选区恢复成原生选区（窗口重新获得焦点 / 点提示条时） */
function restoreTextSelectionVisual({ force = false } = {}) {
  const snap = state.textSel ? validateTextSel(state.textSel) : null;
  if (!snap) {
    if (state.textSel) clearTextSelectionSnapshot();
    updateSelKeepChip();
    return false;
  }
  const live = currentTextSelection();
  const liveSame = Boolean(live && live.nodeId === snap.nodeId && live.start === snap.start && live.end === snap.end);
  if (liveSame && !force) { updateSelKeepChip(); return true; }
  const el = findNodeElement(snap.nodeId);
  const textEl = el?.querySelector(':scope > .text');
  if (!textEl) { updateSelKeepChip(); return false; }
  selectOffsets(textEl, snap.start, snap.end);
  updateSelKeepChip();
  return true;
}
function setupTextSelectionKeep() {
  document.addEventListener('selectionchange', () => {
    clearTimeout(selSnapshotTimer);
    selSnapshotTimer = setTimeout(captureTextSelectionSnapshot, 80);
  });
  // 在画布里松开鼠标：有文字选区就记下来；只是点了一下（没有选区）→ 旧的保留选区作废。
  // 点顶栏按钮 / 弹窗不在 #map 内，不会清掉选区（点「链到窗口」时源选区仍在）。
  document.addEventListener('mouseup', (e) => {
    const t = e.target instanceof Element ? e.target : null;
    if (!t || !t.closest('#map')) return;
    setTimeout(() => {
      const live = currentTextSelection();
      if (live && live.text) captureTextSelectionSnapshot();
      else clearTextSelectionSnapshot();
    }, 0);
  }, true);
  window.addEventListener('blur', () => setTimeout(updateSelKeepChip, 0));
  window.addEventListener('focus', () => setTimeout(() => { restoreTextSelectionVisual(); }, 40));
  els.selKeepChip?.addEventListener('click', (e) => {
    if (e.target instanceof Element && e.target.closest('#selKeepClear')) {
      e.preventDefault();
      e.stopPropagation();
      clearTextSelectionSnapshot();
      toast('已清除保留的文字选区', 1800);
      return;
    }
    const snap = state.textSel;
    if (!snap) return;
    const el = findNodeElement(snap.nodeId);
    if (el) {
      try { selectTpc(el); } catch { /* ignore */ }
      restoreTextSelectionVisual({ force: true });
      try { focusNodeElement(el, { silent: true }); } catch { /* ignore */ }
    }
  });
  // 节点文字被编辑提交后，同节点的旧选区快照失效
  document.addEventListener('keydown', () => { /* noop: 保留占位，编辑提交在 syncRichNodeData / finishEdit 里处理 */ });
}

// ---------------- 行内挂载资源（文档 / 文件夹位置 / 网页链接 / 视频链接 / 音频 挂到选中文字上） ----------------
// 数据：node.media 项带稳定 id + inline:true，node.rich 的 run.r 指向这个 id；
// 画布不再为 inline 资源显示卡片（由文字上的实线下划线 + 资源图标代替），单击走与资源卡片相同的 activateMaterial 策略。
const INLINE_MOUNT_DOC_KINDS = new Set(['folder', 'link', 'url', 'doc', 'audio']);

function inlineMountableItem(item) {
  if (!item || typeof item !== 'object' || !item.url) return false;
  const def = materialDef(item);
  if (def.kind === 'image' || def.kind === 'video') return false;
  return INLINE_MOUNT_DOC_KINDS.has(def.docKind);
}

function newInlineResourceId() {
  let id;
  do { id = 'r' + Math.random().toString(36).slice(2, 10); } while (document.querySelector(`[data-ml-res="${id}"]`));
  return id;
}

function inlineResourceIconName(item) {
  const def = materialDef(item);
  if (def.kind === 'folder') return 'folder';
  if (def.kind === 'link') return 'globe';
  if (def.kind === 'url') return 'play';
  if (def.kind === 'audio') return 'audio';
  if (def.kind === 'markdown' || def.kind === 'md') return 'md';
  if (def.kind === 'txt' || def.kind === 'text') return 'txt';
  if (def.kind === 'pdf') return 'pdf';
  if (def.kind === 'docx' || def.kind === 'doc' || def.kind === 'word') return 'word';
  return 'doc';
}

function inlineResourceHint(item) {
  const def = materialDef(item);
  const name = materialTitle(item) || materialLabel(item) || '资源';
  const tip = ' · 右键文字「移除链接」取消挂载';
  if (def.kind === 'folder') return `文件夹《${name}》：单击 / Shift+单击：在资源管理器中打开` + tip;
  if (def.kind === 'link') return `网页链接《${name}》：单击 / Shift+单击：用系统浏览器打开` + tip;
  if (def.docKind === 'url') return `视频链接《${name}》：单击：在资料窗口打开` + tip;
  if (def.docKind === 'audio') return `音频《${name}》：单击：在资料窗口播放` + tip;
  return `文档《${name}》：单击：在资料窗口打开` + tip;
}

/** 行内挂载资源失去所有文字引用时恢复成普通附件卡片（不丢资源）；返回是否有改动 */
function normalizeInlineMediaState(node) {
  if (!node || !Array.isArray(node.media)) return false;
  const used = new Set((Array.isArray(node.rich) ? node.rich : []).map((r) => r && r.r).filter(Boolean));
  let changed = false;
  for (const m of node.media) {
    if (m && m.inline && (!m.id || !used.has(m.id))) { delete m.inline; changed = true; }
  }
  return changed;
}

function mountResEls() {
  const byId = (id) => document.getElementById(id);
  return {
    modal: byId('mountResModal'), close: byId('mountResClose'), preview: byId('mountResPreview'),
    existing: byId('mountResExisting'), addDoc: byId('mountResAddDoc'), addFolder: byId('mountResAddFolder'),
    addLink: byId('mountResAddLink'), addUrl: byId('mountResAddUrl'),
  };
}

function selectedTextForCtx(ctx, node) {
  let text = '';
  if (ctx.fromEdit) {
    const box = document.getElementById('input-box');
    if (box) text = editBoxDraftText(box).slice(ctx.start, ctx.end);
  }
  if (!text) {
    try { text = runsToPlain(getNodeRuns(node)).slice(ctx.start, ctx.end); } catch { /* ignore */ }
  }
  return String(text || '').replace(/\s+/g, ' ').trim();
}

function openMountResModal(ctx) {
  const el = findNodeElement(ctx?.nodeId);
  const node = el?.nodeObj;
  const m = mountResEls();
  if (!node || !m.modal) return;
  state.mountResCtx = { ...ctx };
  const picked = selectedTextForCtx(ctx, node);
  m.preview.textContent = '选中文字：' + (picked.length > 120 ? picked.slice(0, 120) + '…' : (picked || '（空）'));
  m.existing.innerHTML = '';
  const options = (Array.isArray(node.media) ? node.media : []).filter(inlineMountableItem);
  if (!options.length) {
    m.existing.appendChild(make('div', 'mount-res-empty', '这个节点还没有可挂载的资源（文档 / 文件夹位置 / 网页链接 / 视频链接 / 音频）；点下面按钮添加一个并挂上去。'));
  } else {
    for (const item of options) {
      const row = make('button', 'mount-res-item' + (item.inline ? ' is-inline' : ''));
      row.type = 'button';
      const ico = make('span', 'mr-ico');
      ico.appendChild(wi(inlineResourceIconName(item), 'no-mr'));
      row.appendChild(ico);
      row.appendChild(make('span', 'mount-res-name', materialTitle(item) || item.url || '资源'));
      const meta = materialLabel(item) + (item.inline ? ' · 已在文字中（再挂到这段文字）' : ' · 转为文字挂载');
      row.appendChild(make('span', 'mount-res-meta', meta));
      row.title = item.inline ? '这个资源已挂载在别处文字上；点它把当前选中的文字也挂到同一份资源' : '把这个资源从节点卡片转为挂在选中文字上';
      row.addEventListener('click', async () => {
        const cur = state.mountResCtx;
        if (!cur) return;
        closeMountResModal();
        await mountInlineResource(cur, item);
      });
      m.existing.appendChild(row);
    }
  }
  m.modal.classList.remove('hidden');
}

function closeMountResModal() {
  mountResEls().modal?.classList.add('hidden');
  state.mountResCtx = null;
}

/** 把资源（已有或新建 item）挂到 ctx 选中的文字上：同一份资源只存一次，文字变实线下划线 + 资源图标，节点卡片不再重复显示 */
async function mountInlineResource(ctx, item) {
  if (!ctx || !item) return false;
  if (!prepareRichEditContext(ctx)) { toast('请先选中文字'); return false; }
  const el = findNodeElement(ctx.nodeId);
  const node = el?.nodeObj;
  if (!node) { toast('节点已不存在'); return false; }
  if (!inlineMountableItem(item)) { toast('图片 / 视频排版复杂，仍作为节点资源卡片；文档 / 文件夹 / 网页链接等可以挂到文字上'); return false; }
  const list = Array.isArray(node.media) ? node.media : [];
  let target = list.find((m) => m === item);
  if (!target) {
    target = list.find((m) => m && m.kind === item.kind && m.url === item.url && String(m.name || m.title || '') === String(item.name || item.title || ''));
  }
  if (!target) {
    target = item;
    list.push(target);
  }
  if (!target.id) target.id = newInlineResourceId();
  target.inline = true;
  node.media = list;
  const next = styleRange(getNodeRuns(node), ctx.start, ctx.end, (r) => { delete r.l; r.r = target.id; });
  commitRich(ctx.nodeId, next, { restoreSelection: false });
  try { applyNodeEnhancements(); } catch { scheduleApply(); }
  scheduleSave();
  try {
    await saveNow();
  } catch (err) {
    toast('保存失败：' + err.message);
    return false;
  }
  renderInspector();
  toast('已把「' + (materialTitle(target) || '资源') + '」挂到选中文字：单击打开 · 右键「移除链接」可取消挂载');
  return true;
}

async function attachDocInline(ctx, file) {
  if (!file) return;
  const ext = (file.name || '').toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] || '';
  if (!DOC_KIND_BY_EXT[ext]) { toast('文档支持 Markdown / TXT / PDF / Word(.docx / .doc)'); return; }
  try {
    const saved = await uploadAssetFile(file);
    const kind = saved.docKind === 'text' ? 'txt' : (saved.docKind || DOC_KIND_BY_EXT[ext]);
    const item = { kind, url: saved.url, name: file.name || saved.name || '文档', size: saved.size || file.size || 0 };
    await mountInlineResource(ctx, item);
  } catch (err) {
    toast('文档添加失败：' + err.message);
  }
}

let inlineDocMountCtx = null;

function setupMountResUI() {
  const m = mountResEls();
  if (!m.modal) return;
  m.close?.addEventListener('click', closeMountResModal);
  m.modal.addEventListener('mousedown', (e) => { if (e.target === m.modal) closeMountResModal(); });
  m.addDoc?.addEventListener('click', () => {
    const ctx = state.mountResCtx;
    if (!ctx) return;
    closeMountResModal();
    inlineDocMountCtx = { ...ctx };
    const input = els.inlineResFileInput;
    if (!input) { toast('找不到文档选择框'); return; }
    input.value = '';
    input.click();
  });
  m.addFolder?.addEventListener('click', () => {
    const ctx = state.mountResCtx;
    if (!ctx) return;
    closeMountResModal();
    openFolderModal({ mode: 'add', nodeId: ctx.nodeId, inlineCtx: ctx });
  });
  m.addLink?.addEventListener('click', () => {
    const ctx = state.mountResCtx;
    if (!ctx) return;
    closeMountResModal();
    openLinkModal({ mode: 'add', nodeId: ctx.nodeId, inlineCtx: ctx });
  });
  m.addUrl?.addEventListener('click', () => {
    const ctx = state.mountResCtx;
    if (!ctx) return;
    closeMountResModal();
    openUrlModal(ctx);
  });
  els.inlineResFileInput?.addEventListener('change', () => {
    const input = els.inlineResFileInput;
    const file = input.files?.[0];
    const ctx = inlineDocMountCtx;
    inlineDocMountCtx = null;
    input.value = '';
    if (file && ctx) attachDocInline(ctx, file);
  });
}

const MAX_UPLOAD_BYTES = 20 * 1024 * 1024 * 1024; // 单个附件上限 20GB（服务端流式落盘，不占内存）

async function uploadAssetFile(file) {
  if (file.size > MAX_UPLOAD_BYTES) {
    throw new Error(`文件太大（${formatBytes(file.size)}）：单个附件上限 20GB，请压缩或分段后再添加`);
  }
  let res;
  try {
    // 带 mapId：资源直接存进当前图谱自己的 assets/（一张图谱一个文件夹，不再全堆在库根 assets）
    const uploadMapId = state.currentMapId || '';
    res = await fetch('/api/assets' + (uploadMapId ? '?mapId=' + encodeURIComponent(uploadMapId) : ''), {
      method: 'POST',
      headers: {
        'Content-Type': file.type || 'application/octet-stream',
        'X-File-Name': encodeURIComponent(file.name || 'image.png'),
      },
      body: file,
    });
  } catch {
    // 网络层失败（连接被重置 / 服务未启动）时 fetch 只会抛 "Failed to fetch"，这里换成能看懂的提示
    throw new Error('上传中断：和本地服务的连接断开了。请确认本地服务仍在运行、磁盘空间足够，然后重试');
  }
  let data = null;
  try { data = await res.json(); } catch { /* ignore */ }
  if (!res.ok) throw new Error(data?.error || `上传失败 (${res.status})`);
  return data;
}

// 增删图片 / 附件会改变节点尺寸，布局以根为中心重排时整幅画布会"跳"一下；
// 记下被操作节点在屏幕上的位置，重排后用画布平移补偿回来，让用户视线稳定在原处。
function compensateNodeMotion(nodeId, beforeRect) {
  if (!mind || !beforeRect) return;
  const settle = () => {
    const el = findNodeElement(nodeId);
    if (!el) return;
    const after = el.getBoundingClientRect();
    const dx = after.left - beforeRect.left;
    const dy = after.top - beforeRect.top;
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
    // 直接改画布 transform 平移补偿（不用 mind.move：库会按容器边界 clamp，内容一变矮就补不回来）
    const view = readCanvasView();
    applyCanvasView(view.x - dx, view.y - dy, view.scale);
  };
  settle();
  // 节点尺寸变化 / 重排可能在随后的帧里才稳定（scheduleApply、ResizeObserver），再补两次
  requestAnimationFrame(() => requestAnimationFrame(settle));
  setTimeout(settle, 80);
}

function setNodeImage(nodeId, image) {
  const el = findNodeElement(nodeId);
  if (!el || !mind) return false;
  const beforeRect = el.getBoundingClientRect();
  captureAllVideoPlayback(); // reshapeNode 会重建节点内容（清掉 <video>）：先记住播放进度与是否正在播
  state.silent = true;
  try {
    mind.reshapeNode(el, { image });
    if (typeof mind.layout === 'function') mind.layout();
    if (typeof mind.linkDiv === 'function') mind.linkDiv();
    // 重新选中以保持高亮与键盘操作（用 selectTpc：只选中、不滚动视口，否则删图/改尺寸后画面会跳走）
    const again = findNodeElement(nodeId);
    if (again) { selectTpc(again); compensateNodeMotion(nodeId, beforeRect); }
  } finally {
    state.silent = false;
  }
  scheduleApply();
  return true;
}

function isImageFile(file) {
  return classifyMaterialFile(file)?.kind === 'image';
}

async function attachImageToNode(nodeId, file) {
  if (!file) return;
  if (!isImageFile(file)) {
    toast('这是图片专用入口；视频 / 文档请用右侧「视频与文档」按钮，或直接拖到节点上');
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
  // 出链 = 服务端 links（节点 / 网页）+ 正文里的行内文字链接（老数据 / 纯富文本链接没有 links 条目，也要显示在这里）
  const nodeObj = findNodeElement(nodeId)?.nodeObj || null;
  const list = outgoingLinksOf(nodeId, nodeObj);
  els.outLinks.innerHTML = '';
  if (!list.length) return renderLinkEmpty(els.outLinks, '还没有跳转链接');
  for (const link of list) {
    const row = make('div', 'link-row' + (link.type === 'node' && !link.exists ? ' dead' : '') + (link.inline ? ' link-inline' : ''));
    if (link.inline) row.dataset.inline = '1';
    const labelBox = make('div', 'lr-label');
    // 行内文字链接：主文字显示正文里的链接文字（和节点上看到的一致），副文字标注来源与所在文件
    const nameText = link.inline ? (link.text || link.label || '（空）') : (link.label || '（空）');
    labelBox.appendChild(make('div', 'lr-name', nameText));
    const mapText = link.type === 'node'
      ? (link.inline
        ? ['正文文字链接', link.mapTitle || ''].filter(Boolean).join(' · ')
        : [link.mapTitle || '', link.exists ? '' : '目标已失效'].filter(Boolean).join(' · '))
      : (link.inline ? '正文文字链接 · 网页' : '外部网页');
    labelBox.appendChild(make('div', 'lr-map', mapText));
    row.appendChild(labelBox);
    const remove = make('button', 'lr-x', '×');
    remove.type = 'button';
    remove.title = link.inline ? '移除这条正文文字链接（文字保留，Ctrl+Z 可撤销）' : '移除这条链接';
    remove.addEventListener('click', (e) => {
      e.stopPropagation();
      removeLink(nodeId, link);
    });
    row.appendChild(remove);
    row.title = link.type === 'node'
      ? (link.inline ? '正文文字链接 · ' : '') + '点击在当前窗口跳转 · Shift+点击在新窗口打开 · Alt+点击在指定窗口显示 · 右键：更多'
      : '点击打开网页';
    row.addEventListener('click', (e) => {
      if (link.type === 'url') window.open(link.url, '_blank', 'noopener');
      else if (!link.exists) toast('目标节点已不存在');
      else if (e.altKey && !e.shiftKey) {
        clearNativeTextSelection();
        showTargetInRefWindow(link.mapId, link.nodeId, link.label || '');
      } else followNodeLink(link.mapId, link.nodeId, { newWindow: e.shiftKey });
    });
    if (link.type === 'node') {
      row.dataset.mapId = link.mapId || '';
      row.dataset.nodeId = link.nodeId || '';
      row.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        openLinkTargetMenu({ mapId: link.mapId, nodeId: link.nodeId, label: link.label || '', text: link.text || '' }, e.clientX, e.clientY);
      });
    }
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
    // 双向链接已经在上方「出链」里；这里只展示单向指向本节点、尚未互相链接的引用
    const outSet = new Set((state.resolvedLinks?.[nodeId] || [])
      .filter((l) => l.type === 'node')
      .map((l) => `${l.mapId}:${l.nodeId}`));
    const oneWay = backlinks.filter((b) => !outSet.has(`${b.mapId}:${b.nodeId}`));
    if (!oneWay.length) return renderLinkEmpty(els.backLinks, '没有单向引用的节点');
    for (const b of oneWay) {
      const row = make('div', 'link-row');
      const labelBox = make('div', 'lr-label');
      labelBox.appendChild(make('div', 'lr-name', b.topic));
      labelBox.appendChild(make('div', 'lr-map', b.mapTitle));
      row.appendChild(labelBox);
      row.dataset.mapId = b.mapId || '';
      row.dataset.nodeId = b.nodeId || '';
      row.title = '点击在当前窗口跳到引用它的节点 · Shift+点击在新窗口打开 · Alt+点击在指定窗口显示 · 右键：更多';
      row.addEventListener('click', (e) => {
        if (e.altKey && !e.shiftKey) {
          clearNativeTextSelection();
          showTargetInRefWindow(b.mapId, b.nodeId, b.topic || '');
        } else followNodeLink(b.mapId, b.nodeId, { newWindow: e.shiftKey });
      });
      row.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        openLinkTargetMenu({ mapId: b.mapId, nodeId: b.nodeId, label: b.topic || '' }, e.clientX, e.clientY);
      });
      els.backLinks.appendChild(row);
    }
  } catch (err) {
    if (token === backlinkToken) renderLinkEmpty(els.backLinks, '加载失败：' + err.message);
  }
}

// ---------------- 标签 / 别名（节点面板 chips 编辑；保存到 node.tags / node.aliases） ----------------
function readLabelList(node, field) {
  const raw = node?.[field];
  if (!Array.isArray(raw)) return [];
  return raw.map((t) => (typeof t === 'string' ? t : t?.text || '')).map((s) => String(s).trim()).filter(Boolean);
}

function cleanLabelInput(text) {
  const seen = new Set();
  const out = [];
  for (const part of String(text ?? '').split(/[,，;；\n]/)) {
    const s = part.trim().replace(/\s+/g, ' ').slice(0, 40);
    if (!s) continue;
    const key = s.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(s);
  }
  return out;
}

function renderLabelEditor(node, field) {
  const box = field === 'tags' ? els.nodeTags : els.nodeAliases;
  const input = field === 'tags' ? els.nodeTagInput : els.nodeAliasInput;
  if (!box || !input) return;
  const list = readLabelList(node, field);
  box.innerHTML = '';
  if (!list.length) {
    box.appendChild(make('span', 'label-empty', field === 'tags' ? '还没有标签' : '还没有别名'));
  } else {
    list.forEach((name) => {
      const chip = make('span', 'label-chip' + (field === 'aliases' ? ' alias' : ''));
      chip.appendChild(make('span', 'label-chip-t', field === 'tags' ? '#' + name : name));
      const x = make('button', 'label-chip-x', '×');
      x.type = 'button';
      x.title = field === 'tags' ? '移除这个标签' : '移除这个别名';
      x.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const id = node.id;
        applyNodeLabels(id, field, readLabelList(node, field).filter((t) => t.toLowerCase() !== name.toLowerCase()));
      });
      chip.appendChild(x);
      box.appendChild(chip);
    });
  }
  input.value = '';
}

function applyNodeLabels(nodeId, field, list) {
  const el = findNodeElement(nodeId);
  const node = el?.nodeObj;
  if (!node) return;
  const seen = new Set();
  const clean = [];
  for (const raw of Array.isArray(list) ? list : []) {
    const s = String(raw ?? '').trim().replace(/\s+/g, ' ').slice(0, 40);
    if (!s) continue;
    const key = s.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    clean.push(s);
  }
  if (clean.length) node[field] = clean;
  else delete node[field];
  if (field === 'tags' && mind) {
    // 让 MindElixir 重建节点的 .tags DOM（节点上直接显示 / 消失）；失败不影响保存
    try { Promise.resolve(mind.reshapeNode(el, { tags: clean })).catch(() => {}); } catch { /* ignore */ }
  }
  scheduleSave();
  renderLabelEditor(node, field);
}

function bindLabelInput(input, field) {
  if (!input) return;
  const commit = () => {
    const id = state.selectedNodeId;
    if (!id) return;
    const el = findNodeElement(id);
    const node = el?.nodeObj;
    if (!node) return;
    const added = cleanLabelInput(input.value);
    input.value = '';
    if (!added.length) return;
    const existing = readLabelList(node, field);
    const seen = new Set(existing.map((t) => t.toLowerCase()));
    const next = existing.slice();
    for (const a of added) {
      const key = a.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      next.push(a);
    }
    if (next.length === existing.length) return; // 全是重复项
    applyNodeLabels(id, field, next);
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ',' || e.key === '，') {
      e.preventDefault();
      commit();
    } else if (e.key === 'Backspace' && !input.value) {
      const id = state.selectedNodeId;
      const node = id ? findNodeElement(id)?.nodeObj : null;
      if (!node) return;
      const list = readLabelList(node, field);
      if (!list.length) return;
      applyNodeLabels(id, field, list.slice(0, -1));
    }
  });
  input.addEventListener('blur', () => { if (input.value.trim()) commit(); });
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
  // reshapeNode 会用纯文字重建节点内容：立刻把富文本（行内链接 / 加粗 / 颜色）重新画回来，
  // 不等下一帧 applyNodeEnhancements —— 否则刚建完链接的一帧内 .ml-ilink 不存在，点不到 / 右键失败
  const textEl = el.querySelector(':scope > .text');
  if (textEl && el.nodeObj) {
    delete textEl.dataset.mlRich;
    renderRichInto(textEl, el.nodeObj);
  }
  syncLinkBadges();
  scheduleApply();
}

async function refreshCurrentLinksFromServer() {
  if (!state.currentMapId) return null;
  const rec = await api(`/api/maps/${state.currentMapId}`);
  if (!rec || rec.id !== state.currentMapId) return null;
  state.links = rec.links || {};
  state.resolvedLinks = rec.resolvedLinks || {};
  state.incomingLinks = rec.incomingLinks || {};
  return rec;
}

// 添加节点链接：通过服务端同时写入两边（A 的出链有 B，B 的出链也有 A），实现双链互跳
async function addLink(nodeId, target, opts = {}) {
  const silent = Boolean(opts.silent);
  if (!target || !target.mapId || !target.nodeId) return { ok: false, error: '链接目标无效' };
  if (target.mapId === state.currentMapId && target.nodeId === nodeId) {
    if (!silent) toast('不能链接到自己');
    return { ok: false, error: '不能链接到自己' };
  }
  if (!state.currentMapId) return { ok: false, error: '还没有打开 Weave' };
  try {
    await flushSave();
    const result = await api('/api/links', jsonOptions('POST', {
      from: { mapId: state.currentMapId, nodeId },
      to: { mapId: target.mapId, nodeId: target.nodeId },
    }));
    await refreshCurrentLinksFromServer();
    applyHyperLinks(nodeId);
    scheduleSave();
    renderInspector();
    if (!silent) {
      if (result?.created === false) toast('已经链接过这个节点了（双向链接已存在）');
      else toast('已建立双向链接：两边节点都能互相跳转');
    }
    return { ok: true, created: result?.created !== false };
  } catch (err) {
    if (!silent) toast('添加链接失败：' + err.message);
    return { ok: false, error: err.message };
  }
}

/** 节点面板按钮：跨窗口建链入口（按窗口标识列候选；单一可能直接建，多种可能弹确认条） */
function updateInspectorAddLinkButton() {
  const btn = els.btnAddLink;
  if (!btn) return;
  const targets = peerLinkTargets();
  btn.textContent = '＋ 链到其它窗口…';
  btn.title = targets.length
    ? `跨窗口建链：按其它窗口当前选中的内容建立链接（${targets.slice(0, 3).map((t) => t.label).join('、')}${targets.length > 3 ? ' 等' : ''}）——只有一种可能时直接建立并提示，多种可能时弹出确认条写明谁→谁`
    : '跨窗口建链：先在另一个窗口（A 主窗口 / B 参考窗口，或参考板窗格）选中节点或文字，再回来点这里';
}

async function linkSelectedNodeToPeer() {
  if (!state.selectedNodeId) { toast('先在当前窗口选中一个节点'); return; }
  await openLinkToWindowFlow({ entry: 'node' });
}

async function removeLink(nodeId, link, opts = {}) {
  const mapId = state.currentMapId;
  const el0 = findNodeElement(nodeId);
  const richBefore = (() => {
    const node = el0?.nodeObj;
    return Array.isArray(node?.rich) ? JSON.parse(JSON.stringify(node.rich)) : null;
  })();
  const hasServerLink = (state.links?.[nodeId] || []).some((l) => link?.type === 'node' && link.mapId && link.nodeId
    ? l?.to === `${link.mapId}:${link.nodeId}`
    : (link?.type === 'url' && link.url ? l?.url === link.url : false));
  // 只存在于正文文字里的行内链接（服务端 links 没有条目：老数据 / 纯富文本链接）：本地清掉链接标记即可，文字与其它样式保留
  const stripInlineOnly = async (href, doneText) => {
    const el = findNodeElement(nodeId);
    if (!el?.nodeObj) return false;
    const next = stripLinks(getNodeRuns(el.nodeObj), href);
    if (hasRichFormat(next)) el.nodeObj.rich = next;
    else delete el.nodeObj.rich;
    try { applyHyperLinks(nodeId); } catch { /* ignore */ }
    try { applyNodeEnhancements(); } catch { /* ignore */ }
    scheduleApply();
    await saveNow();
    try { renderInspector(); } catch { /* ignore */ }
    if (!structReversing) {
      pushStructUndo({ type: 'unlink', sub: 'inline', mapId, nodeId, href, richBefore, label: '移除链接', at: Date.now() });
      toast(doneText + '（Ctrl+Z 可撤销）');
    } else if (!opts.silent) {
      toast(doneText);
    }
    return true;
  };
  if (link?.type === 'node' && link.mapId && link.nodeId) {
    if (!mapId) return false;
    const href = `mindlink://${link.mapId}:${link.nodeId}`;
    if (!hasServerLink) return stripInlineOnly(href, '已移除正文文字链接，文字保留');
    try {
      await flushSave();
      await api('/api/links/remove', jsonOptions('POST', {
        from: { mapId, nodeId },
        to: { mapId: link.mapId, nodeId: link.nodeId },
      }));
      await reloadCurrentMapFromServer(mapId, { preserveView: true });
      if (!structReversing) {
        pushStructUndo({
          type: 'unlink', sub: 'node', mapId, nodeId,
          link: { type: 'node', mapId: link.mapId, nodeId: link.nodeId, label: link.label || '' },
          richBefore, label: '移除链接', at: Date.now(),
        });
        toast('已移除链接（含双向条目与行内链接标记；Ctrl+Z 可撤销）');
      } else if (!opts.silent) {
        toast('已移除链接（含双向条目与行内链接标记）');
      }
      return true;
    } catch (err) {
      // 目标节点 / 图已不存在（失效链接）：服务端 unlink 会 404，退回本地清掉正文链接标记（文字保留）
      if (link.inline || Array.isArray(richBefore)) {
        return stripInlineOnly(href, '已移除正文文字链接，文字保留');
      }
      toast('移除链接失败：' + err.message);
      return false;
    }
  }
  const list = Array.isArray(state.links[nodeId]) ? state.links[nodeId] : [];
  const idx = list.findIndex((l) => (link.type === 'url' ? l.url === link.url : l.to === link.to));
  const el = findNodeElement(nodeId);
  const href = link.type === 'url' ? String(link.url || '') : `mindlink://${link.to}`;
  const hasRichLink = Boolean(el?.nodeObj && href && Array.isArray(el.nodeObj.rich) && el.nodeObj.rich.some((r) => r?.l === href));
  if (idx < 0 && !hasRichLink) return false;
  const entry = idx >= 0 ? list[idx] : null;
  if (idx >= 0) {
    list.splice(idx, 1);
    if (!list.length) delete state.links[nodeId];
  }
  // 同步清掉节点文字里同一条行内链接的标记（文字保留）
  if (el?.nodeObj) {
    const next = stripLinks(getNodeRuns(el.nodeObj), href);
    if (hasRichFormat(next)) el.nodeObj.rich = next;
    else delete el.nodeObj.rich;
  }
  applyHyperLinks(nodeId);
  scheduleApply();
  await saveNow();
  try { applyNodeEnhancements(); } catch { /* ignore */ }
  renderInspector();
  if (!structReversing) {
    pushStructUndo({
      type: 'unlink', sub: 'entry', mapId, nodeId,
      entry: entry ? JSON.parse(JSON.stringify(entry)) : null,
      richBefore, href, inline: Boolean(link.inline), label: '移除链接', at: Date.now(),
    });
    toast('已移除链接' + (link.inline ? '，文字保留' : '') + '（Ctrl+Z 可撤销）');
  } else if (!opts.silent) {
    toast('已移除链接');
  }
  return true;
}

// ---------------- 全局搜索下拉 ----------------
let searchTimer = null;
let searchSeq = 0;
let searchEntries = []; // 当前可键盘选择的项 [{ el, pick(shiftKey) }]
let searchActiveIndex = -1;
let searchListKind = ''; // 'results' | 'recent'
const RECENT_SEARCH_KEY = 'neuron.recentSearches.v1';
const MAX_RECENT_SEARCHES = 8;

function hideSearchResults() {
  els.searchResults.classList.add('hidden');
  syncSearchPop();
}

// ---------- 搜索范围（搜索框下方：7 个内容范围 + 可选只搜索哪些文件） ----------
const SEARCH_SCOPES = [
  { key: 'topic', label: '节点标题与原文', desc: '节点卡片上的文字（含官方原文全文）' },
  { key: 'note', label: '备注', desc: '节点备注内容' },
  { key: 'tags', label: '标签', desc: '节点标签（也支持 tag: 语法）' },
  { key: 'aliases', label: '别名', desc: '节点别名' },
  { key: 'folder', label: '文件夹资源', desc: '挂载的文件夹位置名称 / 盘符路径' },
  { key: 'link', label: '网页链接资源', desc: '网页链接名称 / 网址' },
  { key: 'map', label: '图谱名与分类', desc: '知识图谱标题 / 所在分类文件夹（整张图内命中）' },
];
const SEARCH_SCOPE_KEY = 'weave.searchScopes.v1';
const SEARCH_MAP_SCOPE_KEY = 'weave.searchMapScope.v1';
let searchScopes = null;
let searchMapIds = null; // 勾选的文件 id；空 = 全部文件
let searchFileQuery = '';
function loadSearchScopes() {
  if (searchScopes) return searchScopes;
  try {
    const arr = JSON.parse(localStorage.getItem(SEARCH_SCOPE_KEY) || 'null');
    if (Array.isArray(arr)) {
      const set = new Set(arr.filter((k) => SEARCH_SCOPES.some((s) => s.key === k)));
      if (set.size) { searchScopes = set; return searchScopes; }
    }
  } catch { /* ignore */ }
  searchScopes = new Set(SEARCH_SCOPES.map((s) => s.key));
  return searchScopes;
}
function saveSearchScopes() {
  try { localStorage.setItem(SEARCH_SCOPE_KEY, JSON.stringify([...loadSearchScopes()])); } catch { /* ignore */ }
}
function loadSearchMapIds() {
  if (searchMapIds) return searchMapIds;
  try {
    const arr = JSON.parse(localStorage.getItem(SEARCH_MAP_SCOPE_KEY) || '[]');
    searchMapIds = new Set(Array.isArray(arr) ? arr.filter((x) => typeof x === 'string' && x) : []);
  } catch { searchMapIds = new Set(); }
  return searchMapIds;
}
function saveSearchMapIds() {
  try { localStorage.setItem(SEARCH_MAP_SCOPE_KEY, JSON.stringify([...loadSearchMapIds()])); } catch { /* ignore */ }
}
/** 删掉已不存在的文件 id；返回是否有变化（loadMaps 后调用） */
function pruneSearchMapIds() {
  const set = loadSearchMapIds();
  if (!set.size || !Array.isArray(state.maps) || !state.maps.length) return false;
  const known = new Set(state.maps.map((m) => m.id));
  let changed = false;
  for (const id of [...set]) if (!known.has(id)) { set.delete(id); changed = true; }
  if (changed) saveSearchMapIds();
  return changed;
}
function searchScopeFieldsParam() {
  const set = loadSearchScopes();
  if (set.size >= SEARCH_SCOPES.length) return '';
  return SEARCH_SCOPES.filter((s) => set.has(s.key)).map((s) => s.key).join(',');
}
function searchScopeMapsParam() {
  const set = loadSearchMapIds();
  return set.size ? [...set].join(',') : '';
}
/** 当前筛选输入框下可见（按文件名 / 分类过滤）的文件列表，按 分类 → 名称 排序 */
function filteredSearchMaps() {
  const maps = Array.isArray(state.maps) ? state.maps.slice() : [];
  maps.sort((a, b) => String(a.folder || '').localeCompare(String(b.folder || ''), 'zh-CN')
    || String(a.title || '').localeCompare(String(b.title || ''), 'zh-CN'));
  const terms = searchFileQuery.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return maps;
  return maps.filter((m) => {
    const hay = `${m.title || ''}\n${m.folder || ''}`.toLowerCase();
    return terms.every((t) => hay.includes(t));
  });
}
function syncSearchPop() {
  if (!els.searchPop) return;
  const show = !els.searchResults.classList.contains('hidden') || (els.searchScopePop && !els.searchScopePop.classList.contains('hidden'));
  els.searchPop.classList.toggle('hidden', !show);
}
function updateSearchScopeButton() {
  const set = loadSearchScopes();
  const mapSet = loadSearchMapIds();
  const fieldsAll = set.size >= SEARCH_SCOPES.length;
  const mapCount = mapSet.size;
  let countText = '全部';
  if (!fieldsAll || mapCount) {
    const parts = [];
    if (!fieldsAll) parts.push(`${set.size}/${SEARCH_SCOPES.length}`);
    if (mapCount) parts.push(`${mapCount}文件`);
    countText = parts.join('·');
  }
  if (els.searchScopeCount) els.searchScopeCount.textContent = countText;
  if (els.searchScopeBtn) {
    els.searchScopeBtn.classList.toggle('active', !fieldsAll || mapCount > 0);
    const names = SEARCH_SCOPES.filter((s) => set.has(s.key)).map((s) => s.label).join('、');
    const fileNames = mapCount
      ? [...mapSet].slice(0, 4).map((id) => state.maps?.find?.((m) => m.id === id)?.title || id).join('、') + (mapCount > 4 ? ' 等' : '')
      : '全部文件';
    els.searchScopeBtn.title = `搜索范围（点开勾选要搜索的内容与文件）：字段 ${names || '全部'}；文件 ${mapCount ? `已选 ${mapCount} 个（${fileNames}）` : '全部文件'}`;
  }
}
/** 只更新范围面板上的计数 / 文件提示（不重建 DOM，避免筛选输入框失焦） */
function refreshSearchScopeLabels() {
  updateSearchScopeButton();
  const pop = els.searchScopePop;
  if (!pop) return;
  const set = loadSearchScopes();
  const mapCount = loadSearchMapIds().size;
  const fieldsAll = set.size >= SEARCH_SCOPES.length;
  const hint = pop.querySelector('.ss-main-hint');
  if (hint) hint.textContent = (fieldsAll && !mapCount) ? '全部范围' : `字段 ${set.size}/${SEARCH_SCOPES.length} · 文件 ${mapCount ? `${mapCount} 个` : '全部'}`;
  const fhint = pop.querySelector('.ss-files-hint');
  if (fhint) fhint.textContent = mapCount ? `已选 ${mapCount} 个文件` : '全部文件';
  const sfBtn = pop.querySelector('[data-ss-act="select-filtered"]');
  if (sfBtn) {
    const n = filteredSearchMaps().length;
    sfBtn.disabled = !n;
    sfBtn.textContent = `勾选筛选（${n}）`;
    sfBtn.title = n ? `把当前筛选出的 ${n} 个文件全部勾选进搜索范围` : '没有可勾选的文件';
  }
  const curBtn = pop.querySelector('[data-ss-act="current"]');
  if (curBtn) curBtn.disabled = !state.currentMapId;
}
function syncSearchFieldCheckboxes() {
  const set = loadSearchScopes();
  for (const cb of els.searchScopePop?.querySelectorAll('input[data-scope]') || []) cb.checked = set.has(cb.dataset.scope);
}
function rerunSearchForScope() {
  if (!els.searchInput.value.trim()) return;
  clearTimeout(searchTimer);
  searchTimer = setTimeout(runGlobalSearch, 80);
}
function renderSearchFileList() {
  const listEl = els.searchScopePop?.querySelector('.ss-file-list');
  if (!listEl) return;
  const prevScroll = listEl.scrollTop;
  const maps = filteredSearchMaps();
  const selected = loadSearchMapIds();
  listEl.innerHTML = '';
  if (!maps.length) {
    listEl.appendChild(make('div', 'ss-file-empty', (state.maps || []).length ? '没有匹配的文件（换个关键词，或点「全部文件」清空选择）' : '当前知识库还没有知识图谱'));
  } else {
    for (const m of maps) {
      const label = document.createElement('label');
      label.className = 'ss-file-item';
      label.title = `${m.title || '（未命名）'}${m.folder ? ' · ' + m.folder : ''}${m.nodeCount ? ' · ' + m.nodeCount + ' 个节点' : ''}`;
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.dataset.mapId = m.id;
      cb.checked = selected.has(m.id);
      cb.addEventListener('change', () => {
        const set = loadSearchMapIds();
        if (cb.checked) set.add(m.id); else set.delete(m.id);
        saveSearchMapIds();
        refreshSearchScopeLabels();
        rerunSearchForScope();
      });
      label.appendChild(cb);
      label.appendChild(make('span', 'ss-file-name', m.title || '（未命名）'));
      if (m.folder) label.appendChild(make('span', 'ss-file-folder', m.folder));
      listEl.appendChild(label);
    }
  }
  listEl.scrollTop = prevScroll;
  refreshSearchScopeLabels();
}
function renderSearchScopePop() {
  const pop = els.searchScopePop;
  if (!pop) return;
  pruneSearchMapIds();
  const set = loadSearchScopes();
  const prevScroll = pop.querySelector('.ss-file-list')?.scrollTop || 0;
  pop.innerHTML = '';
  const head = document.createElement('div');
  head.className = 'ss-head';
  const hIcon = document.createElement('span');
  hIcon.appendChild(wi('list', 'no-mr'));
  head.appendChild(hIcon);
  head.appendChild(document.createTextNode('搜索范围（勾选参与搜索的内容）'));
  const hint = document.createElement('span');
  hint.className = 'ss-hint ss-main-hint';
  head.appendChild(hint);
  pop.appendChild(head);

  // 我的预设：把「字段 + 文件」范围组合存下来一键切换
  {
    const presets = loadSearchPresets();
    const psec = make('div', 'ss-presets');
    const phead = make('div', 'ss-head ss-presets-head');
    const pIco = document.createElement('span');
    pIco.appendChild(wi('bookmark', 'no-mr'));
    phead.appendChild(pIco);
    phead.appendChild(document.createTextNode('我的预设（字段 + 文件范围一键切换）'));
    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'ss-mini ss-preset-save';
    saveBtn.textContent = '存为预设…';
    saveBtn.title = '把当前勾选的字段范围 + 文件范围保存成一个预设，以后一键切回来';
    saveBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      promptSaveSearchPreset().catch(() => {});
    });
    phead.appendChild(saveBtn);
    psec.appendChild(phead);
    if (presets.length) {
      const chips = make('div', 'ss-preset-list');
      for (const pr of presets) {
        const chip = make('span', 'ss-preset-chip' + (presetMatchesCurrent(pr) ? ' active' : ''));
        chip.dataset.presetId = pr.id;
        chip.title = `${pr.name}：${describeSearchPreset(pr)}（点名称应用；× 删除）`;
        const applyBtn = document.createElement('button');
        applyBtn.type = 'button';
        applyBtn.className = 'ss-preset-apply';
        applyBtn.textContent = pr.name;
        applyBtn.dataset.presetApply = pr.id;
        applyBtn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          applySearchPreset(pr.id);
        });
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'ss-preset-del';
        delBtn.textContent = '×';
        delBtn.dataset.presetDel = pr.id;
        delBtn.title = `删除预设「${pr.name}」`;
        delBtn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          deleteSearchPreset(pr.id);
        });
        chip.append(applyBtn, delBtn);
        chips.appendChild(chip);
      }
      psec.appendChild(chips);
    } else {
      psec.appendChild(make('div', 'ss-preset-empty', '还没有预设：先勾好字段 / 文件范围，再点右上「存为预设…」'));
    }
    pop.appendChild(psec);
  }

  const list = document.createElement('div');
  list.className = 'ss-list';
  for (const sc of SEARCH_SCOPES) {
    const label = document.createElement('label');
    label.className = 'ss-item';
    label.title = sc.desc;
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = set.has(sc.key);
    cb.dataset.scope = sc.key;
    cb.addEventListener('change', () => {
      const next = loadSearchScopes();
      if (cb.checked) next.add(sc.key);
      else {
        if (next.size <= 1) {
          // 至少保留一个搜索范围
          cb.checked = true;
          toast('至少保留一个搜索范围', 2000);
          return;
        }
        next.delete(sc.key);
      }
      saveSearchScopes();
      refreshSearchScopeLabels();
      rerunSearchForScope();
    });
    const txt = document.createElement('span');
    txt.textContent = sc.label;
    label.append(cb, txt);
    list.appendChild(label);
  }
  pop.appendChild(list);

  // 文件范围：只搜索勾选的知识图谱；不勾 = 全部文件；可按名称 / 分类筛选文件后勾选
  const filesSec = document.createElement('div');
  filesSec.className = 'ss-files';
  const fhead = document.createElement('div');
  fhead.className = 'ss-head ss-files-head';
  const fIcon = document.createElement('span');
  fIcon.appendChild(wi('folder', 'no-mr'));
  fhead.appendChild(fIcon);
  fhead.appendChild(document.createTextNode('文件范围（不勾 = 全部文件）'));
  const fhint = document.createElement('span');
  fhint.className = 'ss-hint ss-files-hint';
  fhead.appendChild(fhint);
  filesSec.appendChild(fhead);
  const tools = document.createElement('div');
  tools.className = 'ss-file-tools';
  const filter = document.createElement('input');
  filter.type = 'search';
  filter.className = 'ss-file-filter';
  filter.placeholder = '筛选文件（名称 / 分类）';
  filter.autocomplete = 'off';
  filter.spellcheck = false;
  filter.value = searchFileQuery;
  filter.addEventListener('input', () => {
    searchFileQuery = filter.value;
    renderSearchFileList();
  });
  tools.appendChild(filter);
  const mkMini = (text, title, fn) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'ss-mini';
    b.textContent = text;
    b.title = title;
    b.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); fn(); });
    return b;
  };
  tools.appendChild(mkMini('全部文件', '清空文件选择 = 搜索全部文件', () => {
    searchMapIds = new Set();
    saveSearchMapIds();
    renderSearchScopePop();
    rerunSearchForScope();
  }));
  const curBtn = mkMini('仅当前文件', '只搜索当前打开的知识图谱', () => {
    if (!state.currentMapId) { toast('当前还没有打开知识图谱', 2000); return; }
    searchMapIds = new Set([state.currentMapId]);
    saveSearchMapIds();
    renderSearchScopePop();
    rerunSearchForScope();
  });
  curBtn.dataset.ssAct = 'current';
  tools.appendChild(curBtn);
  const selBtn = mkMini('勾选筛选（0）', '把当前筛选出的文件全部勾选进搜索范围', () => {
    const maps = filteredSearchMaps();
    if (!maps.length) return;
    const next = loadSearchMapIds();
    for (const m of maps) next.add(m.id);
    saveSearchMapIds();
    renderSearchScopePop();
    rerunSearchForScope();
  });
  selBtn.dataset.ssAct = 'select-filtered';
  tools.appendChild(selBtn);
  filesSec.appendChild(tools);
  const fileList = document.createElement('div');
  fileList.className = 'ss-file-list';
  filesSec.appendChild(fileList);
  pop.appendChild(filesSec);

  const actions = document.createElement('div');
  actions.className = 'ss-actions';
  const mkBtn = (text, title, fn) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'ss-mini';
    b.textContent = text;
    b.title = title;
    b.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); fn(); });
    return b;
  };
  actions.appendChild(mkBtn('全选', '勾选全部内容范围（文件范围不变）', () => {
    searchScopes = new Set(SEARCH_SCOPES.map((s) => s.key));
    saveSearchScopes(); syncSearchFieldCheckboxes(); refreshSearchScopeLabels(); rerunSearchForScope();
  }));
  actions.appendChild(mkBtn('仅标题与原文', '只搜索节点标题 / 原文文字（文件范围不变）', () => {
    searchScopes = new Set(['topic']);
    saveSearchScopes(); syncSearchFieldCheckboxes(); refreshSearchScopeLabels(); rerunSearchForScope();
  }));
  const cnt = document.createElement('span');
  cnt.className = 'ss-count';
  cnt.textContent = '支持关键词 / tag: / in: / -排除 / "短语" / OR';
  actions.appendChild(cnt);
  pop.appendChild(actions);
  renderSearchFileList();
  const newList = pop.querySelector('.ss-file-list');
  if (newList) newList.scrollTop = prevScroll;
  refreshSearchScopeLabels();
}
function openSearchScopePop() {
  if (!els.searchScopePop) return;
  renderSearchScopePop();
  els.searchScopePop.classList.remove('hidden');
  els.searchScopeBtn?.classList.add('open');
  syncSearchPop();
}
function closeSearchScopePop() {
  if (!els.searchScopePop) return;
  els.searchScopePop.classList.add('hidden');
  els.searchScopeBtn?.classList.remove('open');
  syncSearchPop();
}
function toggleSearchScopePop() {
  if (!els.searchScopePop) return;
  if (els.searchScopePop.classList.contains('hidden')) openSearchScopePop();
  else closeSearchScopePop();
}

// ---------- 搜索范围预设（保存「字段 + 文件」组合，一键切换；本机 localStorage 持久化） ----------
const SEARCH_PRESET_KEY = 'weave.searchPresets.v1';
const SEARCH_PRESET_MAX = 20;
function loadSearchPresets() {
  try {
    const arr = JSON.parse(localStorage.getItem(SEARCH_PRESET_KEY) || '[]');
    if (!Array.isArray(arr)) return [];
    return arr.filter((p) => p && typeof p.name === 'string' && p.name.trim()).map((p) => ({
      id: String(p.id || ('p' + Math.random().toString(36).slice(2, 8))),
      name: String(p.name).trim().slice(0, 30),
      scopes: Array.isArray(p.scopes) ? p.scopes.filter((k) => SEARCH_SCOPES.some((s) => s.key === k)) : [],
      maps: Array.isArray(p.maps) ? p.maps.filter((x) => typeof x === 'string' && x) : [],
      at: Number(p.at) || 0,
    })).slice(0, SEARCH_PRESET_MAX);
  } catch { return []; }
}
function saveSearchPresets(list) {
  try { localStorage.setItem(SEARCH_PRESET_KEY, JSON.stringify(list.slice(0, SEARCH_PRESET_MAX))); } catch { /* ignore */ }
}
function describeSearchPreset(p) {
  const sc = Array.isArray(p.scopes) ? p.scopes : [];
  const mp = Array.isArray(p.maps) ? p.maps : [];
  const fieldText = sc.length >= SEARCH_SCOPES.length ? '全部字段' : `字段 ${sc.length}/${SEARCH_SCOPES.length}`;
  let fileText = '全部文件';
  if (mp.length) {
    const titles = mp.map((id) => state.maps?.find?.((m) => m.id === id)?.title || '').filter(Boolean);
    fileText = mp.length <= 2 && titles.length === mp.length ? titles.join('、') : `${mp.length} 个文件`;
  }
  return `${fieldText} · ${fileText}`;
}
function presetMatchesCurrent(p) {
  const sc = new Set(Array.isArray(p.scopes) && p.scopes.length ? p.scopes : SEARCH_SCOPES.map((s) => s.key));
  const curSc = loadSearchScopes();
  if (sc.size !== curSc.size || [...sc].some((k) => !curSc.has(k))) return false;
  const mp = new Set(p.maps || []);
  const curMp = loadSearchMapIds();
  if (mp.size !== curMp.size || [...mp].some((id) => !curMp.has(id))) return false;
  return true;
}
function applySearchPreset(id) {
  const p = loadSearchPresets().find((x) => x.id === id);
  if (!p) { toast('预设不存在（可能已删除）', 2200); return; }
  const known = new Set((state.maps || []).map((m) => m.id));
  const validScopes = p.scopes.filter((k) => SEARCH_SCOPES.some((s) => s.key === k));
  searchScopes = new Set(validScopes.length ? validScopes : SEARCH_SCOPES.map((s) => s.key));
  saveSearchScopes();
  const validMaps = p.maps.filter((mid) => known.has(mid));
  searchMapIds = new Set(validMaps);
  saveSearchMapIds();
  updateSearchScopeButton();
  if (els.searchScopePop) renderSearchScopePop();
  rerunSearchForScope();
  const dropped = p.maps.length - validMaps.length;
  toast(`已应用预设「${p.name}」` + (dropped ? `（${dropped} 个文件已不存在，已忽略）` : ''), 2400);
}
function deleteSearchPreset(id) {
  const p = loadSearchPresets().find((x) => x.id === id);
  if (!p) return;
  saveSearchPresets(loadSearchPresets().filter((x) => x.id !== id));
  toast(`已删除预设「${p.name}」`, 2000);
  if (els.searchScopePop) renderSearchScopePop();
}
async function promptSaveSearchPreset() {
  const scopes = [...loadSearchScopes()];
  const maps = [...loadSearchMapIds()];
  const defName = `预设 ${loadSearchPresets().length + 1}`;
  const name = await libAskText({
    title: '保存搜索范围预设',
    label: '预设名称',
    value: defName,
    placeholder: '例如：只搜学习梳理图',
    hint: `当前范围：字段 ${scopes.length >= SEARCH_SCOPES.length ? '全部 7 项' : scopes.length + '/' + SEARCH_SCOPES.length} 项 · 文件 ${maps.length ? maps.length + ' 个' : '全部文件'}。保存后可在搜索范围面板里一键切换。`,
    okText: '保存预设',
    required: true,
  });
  // 弹窗（在 .search-wrap 外）的点击会触发「点外面收搜索」：结束后恢复搜索范围面板
  const reopen = () => {
    if (!els.searchScopePop) return;
    renderSearchScopePop();
    els.searchScopePop.classList.remove('hidden');
    els.searchScopeBtn?.classList.add('open');
    syncSearchPop();
  };
  if (!name || !String(name).trim()) { reopen(); return; }
  const clean = String(name).trim().slice(0, 30);
  const list = loadSearchPresets().filter((p) => p.name !== clean);
  list.unshift({ id: 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), name: clean, scopes, maps, at: Date.now() });
  saveSearchPresets(list);
  reopen();
  updateSearchScopeButton();
  toast(`已保存搜索预设「${clean}」（范围面板顶部可一键切换）`, 2800);
}

function searchTermsOf(q) {
  return [...new Set(String(q || '').toLowerCase().split(/\s+/).filter(Boolean))];
}

/** 把命中关键词的部分包成 <mark>（DOM 节点拼装，不拼 HTML，标题里的特殊字符安全） */
function appendHighlighted(el, text, terms) {
  const str = String(text ?? '');
  const lower = str.toLowerCase();
  if (!terms.length) { el.appendChild(document.createTextNode(str)); return; }
  const ranges = [];
  for (const t of terms) {
    let from = 0;
    while (t) {
      const i = lower.indexOf(t, from);
      if (i < 0) break;
      ranges.push([i, i + t.length]);
      from = i + t.length;
    }
  }
  if (!ranges.length) { el.appendChild(document.createTextNode(str)); return; }
  ranges.sort((a, b) => a[0] - b[0]);
  let pos = 0;
  for (const [s, e] of ranges) {
    if (s < pos) continue;
    if (s > pos) el.appendChild(document.createTextNode(str.slice(pos, s)));
    el.appendChild(make('mark', 'search-hl', str.slice(s, e)));
    pos = e;
  }
  if (pos < str.length) el.appendChild(document.createTextNode(str.slice(pos)));
}

function getRecentSearches() {
  try {
    const arr = JSON.parse(localStorage.getItem(RECENT_SEARCH_KEY) || '[]');
    return Array.isArray(arr) ? arr.filter((x) => typeof x === 'string' && x.trim()).slice(0, MAX_RECENT_SEARCHES) : [];
  } catch { return []; }
}

function rememberSearch(q) {
  const clean = String(q || '').trim();
  if (!clean) return;
  const next = [clean, ...getRecentSearches().filter((x) => x !== clean)].slice(0, MAX_RECENT_SEARCHES);
  try { localStorage.setItem(RECENT_SEARCH_KEY, JSON.stringify(next)); } catch { /* ignore */ }
}

function resetSearchEntries(kind = '') {
  searchEntries = [];
  searchActiveIndex = -1;
  searchListKind = kind;
}

function searchEntryVisible(entry) {
  const el = entry?.el;
  if (!el || !el.isConnected) return false;
  if (el.closest('.sf-group.collapsed')) return false; // 所在文件组被折叠 → 键盘跳过
  // 结果刚渲染、弹层还未去掉 hidden 时没有布局盒（首次 setSearchActive(0) 时）：只按折叠组判断
  if (els.searchResults?.classList.contains('hidden')) return true;
  try { return el.getClientRects().length > 0; } catch { return true; }
}
function setSearchActive(idx) {
  if (!searchEntries.length) { searchActiveIndex = -1; return; }
  const n = searchEntries.length;
  const target = ((idx % n) + n) % n;
  let next = -1;
  for (let k = 0; k < n; k += 1) {
    const i = (target + k) % n;
    if (searchEntryVisible(searchEntries[i])) { next = i; break; }
  }
  if (next < 0) { searchActiveIndex = -1; searchEntries.forEach((entry) => entry.el.classList.remove('active')); return; }
  searchEntries.forEach((entry, i) => entry.el.classList.toggle('active', i === next));
  searchActiveIndex = next;
  try { searchEntries[next].el.scrollIntoView({ block: 'nearest' }); } catch { /* ignore */ }
}

function activateSearchEntry(idx, shiftKey = false, sendRef = false) {
  const entry = searchEntries[idx];
  if (!entry) return false;
  entry.pick(shiftKey, sendRef);
  return true;
}

/** 输入框为空时显示最近搜索（最多 8 条，可一键重搜 / 清空） */
function showRecentSearches() {
  clearTimeout(searchTimer);
  searchSeq++; // 作废还在路上的搜索结果
  const recent = getRecentSearches();
  els.searchResults.innerHTML = '';
  resetSearchEntries(recent.length ? 'recent' : '');
  if (!recent.length) { hideSearchResults(); return; }
  const head = make('div', 'search-head');
  head.appendChild(make('span', 'search-count', '最近搜索'));
  const clearBtn = make('button', 'search-recent-clear', '清空');
  clearBtn.type = 'button';
  clearBtn.title = '清空最近搜索记录';
  clearBtn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    try { localStorage.removeItem(RECENT_SEARCH_KEY); } catch { /* ignore */ }
    showRecentSearches();
    els.searchInput.focus();
  });
  head.appendChild(clearBtn);
  els.searchResults.appendChild(head);
  recent.forEach((q) => {
    const item = make('div', 'search-item search-recent');
    item.setAttribute('role', 'option');
    const title = make('div', 'si-topic');
    const recIco = make('span', 'search-recent-ico');
    recIco.appendChild(wi('refresh', 'no-mr'));
    title.appendChild(recIco);
    title.appendChild(make('span', 'si-topic-text', q));
    item.appendChild(title);
    item.title = '点击重新搜索「' + q + '」';
    const run = () => {
      els.searchInput.value = q;
      els.searchInput.focus();
      runGlobalSearch();
    };
    item.addEventListener('click', run);
    els.searchResults.appendChild(item);
    searchEntries.push({ el: item, pick: run });
  });
  els.searchResults.classList.remove('hidden');
  syncSearchPop();
}

async function runGlobalSearch() {
  const q = els.searchInput.value.trim();
  const seq = ++searchSeq;
  if (!q) { showRecentSearches(); return; }
  const terms = searchTermsOf(q);
  try {
    const fieldsParam = searchScopeFieldsParam();
    const mapsParam = searchScopeMapsParam();
    let searchUrl = '/api/search?q=' + encodeURIComponent(q);
    if (fieldsParam) searchUrl += '&fields=' + encodeURIComponent(fieldsParam);
    if (mapsParam) searchUrl += '&maps=' + encodeURIComponent(mapsParam);
    const { results = [], folders = [], links = [] } = await api(searchUrl);
    if (seq !== searchSeq) return;
    els.searchResults.innerHTML = '';
    resetSearchEntries('results');
    // 文件夹 / 网页链接资源命中单独成组（不受 100 条标题命中上限影响）→ 节点主列表里不再重复显示
    const regular = results.filter((r) => r.field !== 'folder' && r.field !== 'link');
    const total = folders.length + links.length + regular.length;
    const hitTerms = highlightTermsOf(q);
    if (!total) {
      const item = make('div', 'search-item search-empty');
      const mapsActive = loadSearchMapIds().size > 0;
      item.appendChild(make('div', 'si-meta', mapsActive
        ? '所选文件里没有找到匹配的节点（可以点搜索框右侧范围按钮换文件，或点「全部文件」恢复全部文件）'
        : '没有找到匹配的节点（可以试更短的关键词，或用空格分开多个词；也支持 tag:标签 · in:图名 · -排除 · "短语" · OR）'));
      els.searchResults.appendChild(item);
    } else {
      // 普通结果按文件分组：每文件一组（可折叠 / 命中数 / 只搜此文件）
      const fileBuckets = new Map();
      for (const r of regular) {
        const key = r.mapId || r.mapTitle || '';
        let g = fileBuckets.get(key);
        if (!g) { g = { mapId: r.mapId || '', mapTitle: r.mapTitle || '（未知文件）', items: [] }; fileBuckets.set(key, g); }
        g.items.push(r);
      }
      const fileGroups = [...fileBuckets.values()].sort((a, b) => b.items.length - a.items.length || String(a.mapTitle).localeCompare(String(b.mapTitle), 'zh-CN'));
      const head = make('div', 'search-head');
      const countLabel = `找到 ${total}${(results.length >= 100 || folders.length >= 20 || links.length >= 20) ? '+' : ''} 个节点`
        + (fileGroups.length ? ` · 命中 ${fileGroups.length} 个文件` : '');
      head.appendChild(make('span', 'search-count', countLabel));
      head.appendChild(make('span', 'search-keys', '↑↓选择 · Enter 打开 · Shift+Enter 新窗 · Alt+Enter 指定窗口'));
      els.searchResults.appendChild(head);
      const afterHitPick = () => {
        rememberSearch(q);
        hideSearchResults();
        closeSearchScopePop();
        els.searchInput.value = '';
      };
      const pickHit = (r, shiftKey = false, sendRef = false) => {
        if (!r?.mapId || !r?.nodeId) return;
        afterHitPick();
        if (sendRef) showTargetInRefWindow(r.mapId, r.nodeId, r.topic || '');
        else if (shiftKey) openRefWindow({ mapId: r.mapId, nodeId: r.nodeId });
        else jumpTo(r.mapId, r.nodeId, { hitTerms });
      };
      const bindSearchHit = (item, r) => {
        item.draggable = false;
        if (r?.mapId) item.dataset.mapId = r.mapId;
        if (r?.nodeId) item.dataset.nodeId = r.nodeId;
        item.title = '点击打开 · Shift+点击新窗口 · Alt+点击在指定窗口显示 · 右键：更多';
        item.addEventListener('click', (e) => pickHit(r, e.shiftKey, e.altKey && !e.shiftKey));
        item.addEventListener('contextmenu', (e) => {
          e.preventDefault();
          e.stopPropagation();
          openLinkTargetMenu({ mapId: r.mapId, nodeId: r.nodeId, label: r.topic || '' }, e.clientX, e.clientY, { before: afterHitPick });
        });
        searchEntries.push({ el: item, pick: (shiftKey, sendRef) => pickHit(r, shiftKey, sendRef) });
      };
      // 顶部「文件夹」分组：命中节点里文件夹卡片 / 右侧文件夹行的名称或硬盘路径
      if (folders.length) {
        const group = make('div', 'search-group search-folder-group');
        const gTitle = make('div', 'search-group-title');
        gTitle.appendChild(wi('folder', 'no-mr'));
        const gLabel = document.createElement('span');
        gLabel.textContent = `文件夹资源（${folders.length}）`;
        gTitle.appendChild(gLabel);
        const gSub = document.createElement('span');
        gSub.className = 'search-group-sub';
        gSub.textContent = '名称 / 路径命中宿主节点';
        gTitle.appendChild(gSub);
        group.appendChild(gTitle);
        folders.forEach((r) => {
          const item = make('div', 'search-item search-folder-hit');
          item.setAttribute('role', 'option');
          item.dataset.mapId = r.mapId || '';
          item.dataset.nodeId = r.nodeId || '';
          const all = (Array.isArray(r.folders) ? r.folders : []).filter((f) => f && (f.name || f.path));
          const matched = all.filter((f) => terms.some((t) => `${f.name || ''} ${f.path || ''}`.toLowerCase().includes(t)));
          const shown = matched.length ? matched : all;
          const first = shown[0] || { name: '', path: '' };
          const title = make('div', 'si-topic');
          title.appendChild(wi('folder', 'no-mr'));
          const nameSpan = make('span', 'si-folder-name-text');
          appendHighlighted(nameSpan, first.name || folderBaseName(first.path) || '文件夹', terms);
          title.appendChild(nameSpan);
          title.appendChild(make('span', 'badge note', '文件夹命中'));
          item.appendChild(title);
          if (first.path) {
            const pathEl = make('div', 'si-folder-path');
            appendHighlighted(pathEl, first.path, terms);
            item.appendChild(pathEl);
          }
          if (shown.length > 1) {
            const more = make('div', 'si-folder-extra');
            more.textContent = `同一节点还有 ${shown.length - 1} 个匹配文件夹：` + shown.slice(1, 3).map((f) => f.name || folderBaseName(f.path)).join(' / ');
            item.appendChild(more);
          }
          const meta = make('div', 'si-meta');
          meta.textContent = `所在节点：${r.topic || '（空主题）'} · ${r.mapTitle || ''}`;
          item.appendChild(meta);
          group.appendChild(item);
          bindSearchHit(item, r);
        });
        els.searchResults.appendChild(group);
      }
      // 网页链接资源分组：命中节点里网页链接卡片的名称或网址（单独成组，不被普通结果上限挤占）
      if (links.length) {
        const group = make('div', 'search-group search-folder-group search-link-group');
        const gTitle = make('div', 'search-group-title');
        gTitle.appendChild(wi('link', 'no-mr'));
        const gLabel = document.createElement('span');
        gLabel.textContent = `网页链接资源（${links.length}）`;
        gTitle.appendChild(gLabel);
        const gSub = document.createElement('span');
        gSub.className = 'search-group-sub';
        gSub.textContent = '名称 / 网址命中宿主节点';
        gTitle.appendChild(gSub);
        group.appendChild(gTitle);
        links.forEach((r) => {
          const item = make('div', 'search-item search-link-hit');
          item.setAttribute('role', 'option');
          item.dataset.mapId = r.mapId || '';
          item.dataset.nodeId = r.nodeId || '';
          const all = (Array.isArray(r.links) ? r.links : []).filter((f) => f && (f.name || f.url));
          const matched = all.filter((f) => terms.some((t) => `${f.name || ''} ${f.url || ''}`.toLowerCase().includes(t)));
          const shown = matched.length ? matched : all;
          const first = shown[0] || { name: '', url: '' };
          const title = make('div', 'si-topic');
          title.appendChild(wi('link', 'no-mr'));
          const nameSpan = make('span', 'si-folder-name-text si-link-name-text');
          appendHighlighted(nameSpan, first.name || linkHostOf(first.url) || '网页链接', terms);
          title.appendChild(nameSpan);
          title.appendChild(make('span', 'badge note', '网页链接命中'));
          item.appendChild(title);
          if (first.url) {
            const urlEl = make('div', 'si-folder-path si-link-url');
            appendHighlighted(urlEl, first.url, terms);
            item.appendChild(urlEl);
          }
          if (shown.length > 1) {
            const more = make('div', 'si-folder-extra');
            more.textContent = `同一节点还有 ${shown.length - 1} 个匹配网页链接：` + shown.slice(1, 3).map((f) => f.name || linkHostOf(f.url) || '网页链接').join(' / ');
            item.appendChild(more);
          }
          const meta = make('div', 'si-meta');
          meta.textContent = `所在节点：${r.topic || '（空主题）'} · ${r.mapTitle || ''}`;
          item.appendChild(meta);
          group.appendChild(item);
          bindSearchHit(item, r);
        });
        els.searchResults.appendChild(group);
      }
      const buildRegularItem = (container, r) => {
        const item = make('div', 'search-item');
        item.setAttribute('role', 'option');
        const title = make('div', 'si-topic');
        const topicSpan = make('span', 'si-topic-text');
        appendHighlighted(topicSpan, r.topic, terms);
        title.appendChild(topicSpan);
        if (r.field === 'tag') title.appendChild(make('span', 'badge note', '标签命中'));
        else if (r.field === 'alias') title.appendChild(make('span', 'badge note', '别名命中'));
        else if (r.field === 'note') title.appendChild(make('span', 'badge note', '备注命中'));
        else if (r.field === 'map') title.appendChild(make('span', 'badge map-hit', '图谱范围命中'));
        else title.appendChild(make('span', 'badge', '标题命中'));
        item.appendChild(title);
        item.appendChild(make('div', 'si-meta', r.mapTitle));
        if (r.snippet) {
          const snippet = make('div', 'si-snippet');
          appendHighlighted(snippet, r.snippet, terms);
          item.appendChild(snippet);
        }
        container.appendChild(item);
        bindSearchHit(item, r);
      };
      for (const g of fileGroups) {
        const group = make('div', 'sf-group');
        group.dataset.mapId = g.mapId || '';
        group.dataset.mapTitle = g.mapTitle;
        const headRow = make('div', 'sf-head');
        const toggle = document.createElement('button');
        toggle.type = 'button';
        toggle.className = 'sf-toggle';
        toggle.title = '点击折叠 / 展开这个文件的命中结果';
        toggle.setAttribute('aria-expanded', 'true');
        const caret = make('span', 'sf-caret', '▾');
        const nameEl = make('span', 'sf-name');
        nameEl.appendChild(wi('folder', 'no-mr'));
        nameEl.appendChild(document.createTextNode(' ' + g.mapTitle));
        const folderOfMap = g.mapId ? (state.maps?.find?.((m) => m.id === g.mapId)?.folder || '') : '';
        if (folderOfMap) nameEl.appendChild(make('span', 'sf-folder', ' · ' + folderOfMap));
        const cnt = make('span', 'sf-count', `命中 ${g.items.length}`);
        toggle.append(caret, nameEl, cnt);
        headRow.appendChild(toggle);
        const onlyBtn = document.createElement('button');
        onlyBtn.type = 'button';
        onlyBtn.className = 'sf-only';
        const scopedIds = loadSearchMapIds();
        const alreadyOnly = Boolean(g.mapId) && scopedIds.size === 1 && scopedIds.has(g.mapId);
        onlyBtn.textContent = alreadyOnly ? '仅搜此文件' : '只搜此文件';
        onlyBtn.disabled = alreadyOnly || !g.mapId;
        onlyBtn.title = alreadyOnly ? '当前搜索范围已经只包含这个文件' : `把搜索文件范围设为只搜「${g.mapTitle}」并重新搜索`;
        onlyBtn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          if (!g.mapId) return;
          searchMapIds = new Set([g.mapId]);
          saveSearchMapIds();
          updateSearchScopeButton();
          if (els.searchScopePop && !els.searchScopePop.classList.contains('hidden')) renderSearchScopePop();
          rerunSearchForScope();
          toast(`搜索范围已设为只搜「${g.mapTitle}」`, 2200);
        });
        headRow.appendChild(onlyBtn);
        group.appendChild(headRow);
        const itemsBox = make('div', 'sf-items');
        for (const r of g.items) buildRegularItem(itemsBox, r);
        group.appendChild(itemsBox);
        toggle.addEventListener('click', () => {
          const folded = group.classList.toggle('collapsed');
          toggle.setAttribute('aria-expanded', String(!folded));
          caret.textContent = folded ? '▸' : '▾';
          // 折叠后若当前键盘选中项被隐藏，自动把选中态移到下一个可见项
          const activeEntry = searchEntries[searchActiveIndex];
          if (folded && activeEntry && itemsBox.contains(activeEntry.el)) setSearchActive(Math.max(0, searchActiveIndex));
        });
        els.searchResults.appendChild(group);
      }
      setSearchActive(0); // 默认高亮第一条，直接按 Enter 即可打开
    }
    els.searchResults.classList.remove('hidden');
    syncSearchPop();
  } catch (err) {
    if (seq !== searchSeq) return;
    els.searchResults.innerHTML = '';
    resetSearchEntries('');
    els.searchResults.appendChild(make('div', 'search-item search-empty', '搜索失败：' + err.message));
    els.searchResults.classList.remove('hidden');
    syncSearchPop();
  }
}

// ---------------- 新建 / 导入 ----------------
async function createNewMap() {
  // 用应用内对话框代替 window.prompt：Electron 桌面版不支持 prompt()，会直接抛错导致「新建」没反应
  const targetFolder = resolveDefaultFolder();
  const title = await libAskText({
    title: '新建知识图谱',
    label: '新知识图谱的标题',
    value: '未命名知识图谱',
    placeholder: '知识图谱标题',
    hint: `将保存到：${targetFolder ? '「' + targetFolder + '」' : '根目录'}（左侧文件夹行悬停点图钉可修改默认知识库文件夹）`,
    okText: '创建',
  });
  if (title === null) return;
  try {
    await flushSave();
    const meta = await api('/api/maps', jsonOptions('POST', { title: (title || '').trim() || '未命名知识图谱', folder: targetFolder }));
    await loadMaps();
    await openMap(meta.id, { pushHistory: true });
    toast('已创建');
  } catch (err) {
    toast('创建失败：' + err.message);
  }
}

// ---------------- 从模板新建（个人场景模板库，见 /static/templates.js） ----------------
/** 上传模板自带的示例资源（视频 / 音频 / Markdown）；失败只跳过该资源，不阻止创建图谱 */
async function uploadTemplateDemoAssets(tpl) {
  const assets = {};
  for (const key of templateDemoKeys(tpl)) {
    const spec = TEMPLATE_DEMOS[key];
    if (!spec) continue;
    try { assets[spec.file] = await uploadDemoAsset(spec.file, spec.mime, spec.name); } catch { /* 跳过该示例资源 */ }
  }
  return assets;
}

async function createMapFromTemplate(tpl) {
  try {
    await flushSave();
    const assets = await uploadTemplateDemoAssets(tpl);
    const meta = await api('/api/maps', jsonOptions('POST', { title: tpl.name, folder: resolveDefaultFolder() }));
    const data = buildTemplateData(tpl, { assets });
    await api(`/api/maps/${meta.id}`, jsonOptions('PUT', { title: tpl.name, data, links: {} }));
    closeListDialog();
    await loadMaps();
    await openMap(meta.id, { pushHistory: true });
    toast(`已从模板创建：${tpl.name}`);
  } catch (err) {
    toast('创建失败：' + (err?.message || err));
  }
}

function openTemplateDialog() {
  closeListDialog();
  const list = openListDialog({
    id: 'templateModal',
    ariaLabel: '从模板新建',
    heading: `从模板新建 Weave（${PERSONAL_TEMPLATES.length} 个）`,
    hint: '选一个个人场景模板，会新建并打开一张知识图谱（当前打开的 Weave 不受影响）；模板里的提示文字都可以直接改。' + (resolveDefaultFolder() ? `将保存到：${resolveDefaultFolder()}` : ''),
  });
  for (const tpl of PERSONAL_TEMPLATES) {
    const row = make('div', 'trash-row');
    const info = make('div', 'trash-info');
    info.appendChild(make('div', 'trash-title', `${tpl.icon || '🧩'} ${tpl.name}`));
    info.appendChild(make('div', 'trash-meta', tpl.desc));
    row.appendChild(info);
    const btn = make('button', 'btn trash-restore', '使用');
    btn.type = 'button';
    btn.dataset.template = tpl.id;
    btn.addEventListener('click', () => { btn.disabled = true; createMapFromTemplate(tpl).finally(() => { btn.disabled = false; }); });
    row.appendChild(btn);
    list.appendChild(row);
  }
}

async function importXmindFile(file) {
  try {
    await flushSave();
    const buffer = await file.arrayBuffer();
    const res = await fetch('/api/import/xmind', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-MindLink-Client': CLIENT_ID,
        // 文件名参与导入命名：单画布直接叫文件名，多画布叫「文件名 - 画布名」（默认「画布 1」用「文件名 2」）
        'X-MindLink-Filename': encodeURIComponent(file.name || ''),
      },
      body: buffer,
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || '导入失败');
    await loadMaps();
    if (data.created?.length) {
      const names = data.created.map((m) => m.title).filter(Boolean);
      const head = `已导入 ${data.created.length} 张知识图谱：${names.slice(0, 3).join('、')}${names.length > 3 ? ' 等' : ''}`;
      // 图片缺失 / 读取失败：明确告诉用户哪几张图没进来（不再导入成功但悄悄丢图）
      const img = data.images || {};
      const missing = Array.isArray(img.missing) ? img.missing : [];
      const failed = Array.isArray(img.failed) ? img.failed : [];
      if (missing.length || failed.length) {
        const parts = [];
        if (missing.length) parts.push(`${missing.length} 张图片在 .xmind 包里找不到`);
        if (failed.length) parts.push(`${failed.length} 张图片读取失败`);
        const sampleNames = [...missing, ...failed.map((f) => f?.image).filter(Boolean)];
        const sample = sampleNames.slice(0, 3).join('、') + (sampleNames.length > 3 ? ' 等' : '');
        toast(`${head}；⚠ ${parts.join('，')}：${sample}（其它内容已正常导入，可回 XMind 检查原图后重新添加）`, 9000);
      } else {
        toast(head);
      }
      await openMap(data.created[0].id, { pushHistory: true });
    }
  } catch (err) {
    toast('导入失败：' + err.message);
  }
}

// ---------------- 拆分为新知识图谱（拆分节点子树到新文件 + 原位留链接 + 双向互链） ----------------
async function splitNodeToNewMap(nodeId = state.selectedNodeId) {
  if (!state.currentMapId || !mind) { toast('先打开一张知识图谱，再拆分节点'); return null; }
  if (editingTextNow()) {
    toast('正在编辑节点文字：先按 Enter 确认（或 Esc 取消），再拆分节点');
    return null;
  }
  const el = nodeId ? findNodeElement(nodeId) : null;
  if (!el?.nodeObj) { toast('先选中要拆分的节点'); return null; }
  const rootNodeId = mind.nodeData?.id || mind.getData?.()?.nodeData?.id || '';
  if (String(el.nodeObj.id) === String(rootNodeId)) {
    toast('根节点就是整张知识图谱本身，不能拆分：请右键它下面的子节点');
    return null;
  }
  const mapId = state.currentMapId;
  const splitNodeId = el.nodeObj.id;
  const firstLine = String(el.nodeObj.topic || '').split(/\r?\n/).map((x) => x.trim()).find(Boolean) || '拆分知识图谱';
  try {
    // 先把当前未保存改动 / 链接写盘，保证服务端拆分的是最新内容
    if (state.dirty) await saveNow();
    const res = await api(`/api/maps/${encodeURIComponent(mapId)}/split`, jsonOptions('POST', { nodeId: splitNodeId }));
    await loadMaps();
    if (state.currentMapId === mapId) {
      await reloadCurrentMapFromServer(mapId, { preserveView: true });
      const sel = findNodeElement(res.nodeId);
      if (sel) {
        state.selectedNodeId = res.nodeId;
        try { mind.selectNode(sel); } catch { /* ignore */ }
        sel.classList.add('pulse');
        setTimeout(() => sel.classList.remove('pulse'), 1800);
        renderInspector();
      }
    }
    toast(`已拆分为新知识图谱「${res.map.title}」：原位置留下链接节点（点击跳转），新知识图谱根节点也已链回这里`, 4800);
    return res;
  } catch (err) {
    toast('拆分失败：' + (err?.message || err));
    return null;
  }
}

function openMapItemMenu(meta, x, y) {
  if (!els.mapItemMenu || !meta) return;
  closeImgMenu();
  closeMediaRowMenu();
  closeAssetMenu();
  closeFolderMenu();
  closeLinkMenu();
  closeQuickMenu();
  state.mapItemMenuCtx = meta;
  els.mapItemMenu.classList.remove('hidden');
  const rect = els.mapItemMenu.getBoundingClientRect();
  els.mapItemMenu.style.left = Math.max(8, Math.min(x, window.innerWidth - rect.width - 8)) + 'px';
  els.mapItemMenu.style.top = Math.max(8, Math.min(y, window.innerHeight - rect.height - 8)) + 'px';
}

function closeMapItemMenu() {
  els.mapItemMenu?.classList.add('hidden');
  state.mapItemMenuCtx = null;
}

function setupMapItemMenuUI() {
  els.mapItemMenu?.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); });
  els.miOpen?.addEventListener('click', () => {
    const meta = state.mapItemMenuCtx;
    closeMapItemMenu();
    if (!meta) return;
    if (meta.id === state.currentMapId) return;
    openMap(meta.id, { pushHistory: true });
  });
  document.getElementById('miReveal')?.addEventListener('click', () => {
    const meta = state.mapItemMenuCtx;
    closeMapItemMenu();
    if (!meta) return;
    openVaultFolder(meta.id);
  });
}

// ---------------- 备份导出 / 恢复（换电脑可搬走全部数据） ----------------
function downloadFromUrl(url) {
  const a = document.createElement('a');
  a.href = url;
  a.download = '';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => a.remove(), 1500);
}

async function exportBackup(mapId = null) {
  try {
    await flushSave();
  } catch { /* flushSave 内部已提示 */ }
  downloadFromUrl('/api/export' + (mapId ? '?mapId=' + encodeURIComponent(mapId) : ''));
  toast(mapId ? '正在下载这张知识图谱的独立备份（含附件）' : '正在下载全部数据的备份（含图片 / 视频 / 文档）');
}

// ---------------- 单文件另存 / 打开 / 库文件夹 ----------------
function fileSafeBase(name) {
  return String(name || '未命名').replace(/[\\/:*?"<>|\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) || '未命名';
}

// 把一张知识图谱另存为一个自包含的 .lcyx 文件（zip：manifest + 全部附件），以后用「打开」选它即可载入
async function saveMapAsFile(mapId = state.currentMapId) {
  const meta = state.maps.find((m) => m.id === mapId);
  if (!meta) { toast('先打开一张知识图谱，再另存为文件'); return; }
  const suggestedName = fileSafeBase(meta.title) + '.lcyx';
  const url = '/api/export?mapId=' + encodeURIComponent(mapId);
  // 桌面版：系统原生「另存为」对话框，直接写到用户选的 .lcyx 路径
  if (window.neuronDesktop?.pickSavePath) {
    try {
      try { await flushSave(); } catch { /* flushSave 内部已提示 */ }
      const target = await window.neuronDesktop.pickSavePath(suggestedName);
      if (!target) return;
      const res = await fetch('/api/export/to', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mapId, path: target }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || ('导出失败 (HTTP ' + res.status + ')'));
      toast(`已另存为「${data.name || target}」：含全部图片 / 视频 / 文档附件；以后点顶栏「打开」选它即可载入`, 3800);
    } catch (err) {
      toast('另存失败：' + (err?.message || err));
    }
    return;
  }
  if (typeof window.showSaveFilePicker === 'function') {
    let handle = null;
    try {
      handle = await window.showSaveFilePicker({
        suggestedName,
        types: [{ description: 'Weave 单文件 (.lcyx)', accept: { 'application/octet-stream': ['.lcyx'] } }],
      });
    } catch (err) {
      if (err?.name === 'AbortError') return; // 用户在系统对话框里取消
      handle = null; // 当前环境不支持 / 被拦截：回退为浏览器下载
    }
    if (handle) {
      try {
        try { await flushSave(); } catch { /* flushSave 内部已提示 */ }
        const res = await fetch(url);
        if (!res.ok) throw new Error('导出失败 (HTTP ' + res.status + ')');
        const buf = await res.arrayBuffer();
        const writable = await handle.createWritable();
        await writable.write(buf);
        await writable.close();
        toast(`已另存为「${handle.name}」：含全部图片 / 视频 / 文档附件；以后点顶栏「打开」选它即可载入`, 3800);
      } catch (err) {
        toast('另存失败：' + (err?.message || err));
      }
      return;
    }
  }
  try { await flushSave(); } catch { /* flushSave 内部已提示 */ }
  downloadFromUrl(url);
  toast(`已开始下载「${suggestedName}」（在浏览器下载文件夹）；以后点顶栏「打开」选它即可载入`, 3800);
}

async function openVaultFolder(mapId = null) {
  try {
    const res = await fetch('/api/reveal', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(mapId ? { mapId } : {}),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'HTTP ' + res.status);
    toast(mapId ? '已在文件管理器中打开该图谱的文件夹（并选中 .mind.json）' : '已在文件管理器中打开知识库文件夹');
  } catch (err) {
    toast('打开文件夹失败：' + (err?.message || err));
  }
}

// ============================================================
// 文件夹资源（硬盘上的文件夹位置）：添加 / 编辑弹窗（系统文件夹选择框） + 保存
// ============================================================
let folderModalState = { mode: 'add', nodeId: null, item: null, busy: false };
const FOLDER_HINT_ADD = '单击节点里的文件夹卡片 = 直接用系统资源管理器打开这个文件夹（只保存位置，不复制文件）。一个节点可以放多个不同盘、不同位置的文件夹。';
const FOLDER_HINT_EDIT = '改完点「保存修改」只更新这个节点里保存的名称 / 位置，硬盘上的文件不动。';

function folderModalEls() {
  const byId = (id) => document.getElementById(id);
  return {
    modal: byId('folderModal'), title: byId('folderModalTitle'), close: byId('folderModalClose'),
    name: byId('folderNameInput'), path: byId('folderPathInput'), pick: byId('folderPickNative'),
    hint: byId('folderHint'), cancel: byId('folderCancel'), confirm: byId('folderConfirm'),
  };
}

function updateFolderNamePlaceholder(pathText) {
  const m = folderModalEls();
  if (!m.name) return;
  const base = folderBaseName(pathText || m.path?.value || '');
  m.name.placeholder = base ? '留空就叫「' + base + '」' : '留空就用文件夹名，例如 MyGame';
}

function openFolderModal({ mode = 'add', nodeId = null, item = null, inlineCtx = null } = {}) {
  const m = folderModalEls();
  if (!m.modal) return;
  folderModalState = { mode, nodeId: nodeId || state.selectedNodeId, item, inlineCtx: inlineCtx || null, busy: false };
  const editing = mode === 'edit' && Boolean(item);
  if (m.title) m.title.textContent = editing ? '编辑文件夹位置' : '添加文件夹位置';
  if (m.confirm) m.confirm.textContent = editing ? '保存修改' : '添加';
  if (m.name) m.name.value = editing ? String(item.name || '') : '';
  if (m.path) m.path.value = editing ? folderPathOf(item) : '';
  updateFolderNamePlaceholder(m.path?.value || '');
  if (m.hint) m.hint.textContent = editing ? FOLDER_HINT_EDIT : FOLDER_HINT_ADD;
  m.modal.classList.remove('hidden');
  setTimeout(() => { m.path?.focus(); m.path?.select?.(); }, 0);
}

function closeFolderModal() {
  const m = folderModalEls();
  m.modal?.classList.add('hidden');
  folderModalState = { mode: 'add', nodeId: null, item: null, inlineCtx: null, busy: false };
}

/** 选文件夹：桌面版用系统原生「选择文件夹」对话框；网页测试 / 非桌面环境提示直接输入路径 */
async function chooseFolderForResource() {
  const m = folderModalEls();
  const desktop = window.neuronDesktop;
  if (desktop?.isDesktop && typeof desktop.pickDirectory === 'function') {
    let picked = null;
    try {
      picked = await desktop.pickDirectory({
        title: '选择文件夹位置',
        defaultPath: String(m.path?.value || '').trim() || undefined,
        buttonLabel: '使用这个文件夹',
      });
    } catch { picked = null; }
    if (!picked) return;
    if (m.path) m.path.value = picked;
    updateFolderNamePlaceholder(picked);
    return;
  }
  toast('请直接粘贴或输入文件夹路径（系统文件夹选择框只在桌面版可用）', 3200);
  m.path?.focus();
}

async function updateFolderItemInNode(nodeId, oldItem, nextItem) {
  const el = findNodeElement(nodeId);
  if (!el?.nodeObj) { toast('节点已不存在'); return false; }
  const list = Array.isArray(el.nodeObj.media) ? el.nodeObj.media : [];
  let idx = list.indexOf(oldItem);
  if (idx < 0) idx = list.findIndex((m) => m && m.kind === 'folder' && folderPathOf(m) === folderPathOf(oldItem) && String(m.name || '') === String(oldItem.name || ''));
  if (idx < 0) { toast('这个文件夹资源已不存在（可能已被移除或被其它窗口修改）', 3600); return false; }
  const beforeRect = el.getBoundingClientRect();
  if (oldItem?.id) nextItem.id = oldItem.id;
  if (oldItem?.inline) nextItem.inline = true;
  list[idx] = nextItem;
  el.nodeObj.media = list;
  try { applyNodeEnhancements(); } catch { scheduleApply(); }
  compensateNodeMotion(nodeId, beforeRect);
  scheduleApply();
  await saveNow();
  renderInspector();
  toast('已更新文件夹位置：' + nextItem.name);
  return true;
}

async function submitFolderModal() {
  const m = folderModalEls();
  if (folderModalState.busy) return;
  const rawPath = String(m.path?.value || '').trim();
  if (!rawPath) { toast('请填写文件夹路径，或点「浏览…」选一个文件夹'); m.path?.focus(); return; }
  folderModalState.busy = true;
  if (m.confirm) m.confirm.disabled = true;
  try {
    let info = null;
    try {
      const res = await fetch('/api/folder/info?path=' + encodeURIComponent(rawPath));
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
      info = data;
    } catch (err) {
      toast('文件夹路径无效：' + (err?.message || err), 4200);
      m.path?.focus();
      return;
    }
    if (info.exists && info.isDirectory === false) {
      toast('这个路径是一个文件，不是文件夹：' + info.path, 3800);
      m.path?.focus();
      return;
    }
    if (!info.exists) {
      const ok = window.confirm('这个文件夹现在不存在（可能已被移动，或在未连接的移动硬盘里）：\n' + info.path + '\n\n仍然保存这个文件夹位置吗？');
      if (!ok) return;
    }
    const customName = String(m.name?.value || '').trim();
    const nextItem = { kind: 'folder', url: info.path, name: customName || info.name || folderBaseName(info.path) || '文件夹' };
    const st = folderModalState;
    const ok = st.mode === 'edit' && st.item
      ? await updateFolderItemInNode(st.nodeId, st.item, nextItem)
      : st.inlineCtx
        ? await mountInlineResource(st.inlineCtx, nextItem)
        : await addMediaAndSave(st.nodeId, nextItem, '已添加文件夹：单击卡片在资源管理器中打开 · 右键可编辑位置 / 复制路径');
    if (ok !== false) closeFolderModal();
  } finally {
    folderModalState.busy = false;
    if (m.confirm) m.confirm.disabled = false;
  }
}

function setupFolderModalUI() {
  const m = folderModalEls();
  if (!m.modal) return;
  m.close?.addEventListener('click', closeFolderModal);
  m.cancel?.addEventListener('click', closeFolderModal);
  m.modal.addEventListener('mousedown', (e) => { if (e.target === m.modal) closeFolderModal(); });
  m.confirm?.addEventListener('click', submitFolderModal);
  m.pick?.addEventListener('click', chooseFolderForResource);
  m.path?.addEventListener('input', () => updateFolderNamePlaceholder(m.path.value));
  m.path?.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submitFolderModal(); } });
  m.name?.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submitFolderModal(); } });
}

// ============================================================
// 网页链接资源（学习资料所在的网页）：添加 / 编辑弹窗 + 保存
// ============================================================
let linkModalState = { mode: 'add', nodeId: null, item: null, inlineCtx: null, busy: false };
const LINK_HINT_ADD = '单击节点里的网页链接卡片 = 用系统浏览器打开这个学习资料网页（只保存网址，不抓取网页内容）。一个节点可以放多个不同网页。';
const LINK_HINT_EDIT = '改完点「保存修改」只更新这个节点里保存的名称 / 网址，不会影响网页本身。';

function linkModalEls() {
  const byId = (id) => document.getElementById(id);
  return {
    modal: byId('linkModal'), title: byId('linkModalTitle'), close: byId('linkModalClose'),
    name: byId('linkNameInput'), url: byId('linkUrlInput'),
    hint: byId('linkHint'), cancel: byId('linkCancel'), confirm: byId('linkConfirm'),
  };
}

function updateLinkNamePlaceholder(urlText) {
  const m = linkModalEls();
  if (!m.name) return;
  const parsed = normalizeWebUrlInput(urlText || m.url?.value || '');
  const host = parsed.url ? linkHostOf(parsed.url) : '';
  m.name.placeholder = host ? '留空就叫「' + host + '」' : '留空就用网站域名，例如 GDC Vault';
}

function openLinkModal({ mode = 'add', nodeId = null, item = null, inlineCtx = null } = {}) {
  const m = linkModalEls();
  if (!m.modal) return;
  linkModalState = { mode, nodeId: nodeId || state.selectedNodeId, item, inlineCtx: inlineCtx || null, busy: false };
  const editing = mode === 'edit' && Boolean(item);
  if (m.title) m.title.textContent = editing ? '编辑网页链接' : '添加网页链接';
  if (m.confirm) m.confirm.textContent = editing ? '保存修改' : '添加';
  if (m.name) m.name.value = editing ? String(item.name || '') : '';
  if (m.url) m.url.value = editing ? linkUrlOf(item) : '';
  updateLinkNamePlaceholder(m.url?.value || '');
  if (m.hint) m.hint.textContent = editing ? LINK_HINT_EDIT : inlineCtx ? '填好网页地址后，这段选中文字会变成网页链接（实线下划线 + 图标，单击用系统浏览器打开）；不会再在节点里占一张卡片。' : LINK_HINT_ADD;
  m.modal.classList.remove('hidden');
  setTimeout(() => { m.url?.focus(); m.url?.select?.(); }, 0);
}

function closeLinkModal() {
  const m = linkModalEls();
  m.modal?.classList.add('hidden');
  linkModalState = { mode: 'add', nodeId: null, item: null, inlineCtx: null, busy: false };
}

async function updateLinkItemInNode(nodeId, oldItem, nextItem) {
  const el = findNodeElement(nodeId);
  if (!el?.nodeObj) { toast('节点已不存在'); return false; }
  const list = Array.isArray(el.nodeObj.media) ? el.nodeObj.media : [];
  let idx = list.indexOf(oldItem);
  if (idx < 0) idx = list.findIndex((m) => m && m.kind === 'link' && linkUrlOf(m) === linkUrlOf(oldItem) && String(m.name || '') === String(oldItem.name || ''));
  if (idx < 0) { toast('这个网页链接已不存在（可能已被移除或被其它窗口修改）', 3600); return false; }
  const beforeRect = el.getBoundingClientRect();
  if (oldItem?.id) nextItem.id = oldItem.id;
  if (oldItem?.inline) nextItem.inline = true;
  list[idx] = nextItem;
  el.nodeObj.media = list;
  try { applyNodeEnhancements(); } catch { scheduleApply(); }
  compensateNodeMotion(nodeId, beforeRect);
  scheduleApply();
  await saveNow();
  renderInspector();
  toast('已更新网页链接：' + linkDisplayTitle(nextItem));
  return true;
}

async function submitLinkModal() {
  const m = linkModalEls();
  if (linkModalState.busy) return;
  const parsed = normalizeWebUrlInput(m.url?.value || '');
  if (parsed.error) {
    toast(parsed.error, 3600);
    m.url?.focus();
    return;
  }
  const host = linkHostOf(parsed.url);
  const customName = String(m.name?.value || '').trim();
  const nextItem = { kind: 'link', url: parsed.url, name: customName || host || parsed.url };
  linkModalState.busy = true;
  if (m.confirm) m.confirm.disabled = true;
  try {
    const st = linkModalState;
    const ok = st.mode === 'edit' && st.item
      ? await updateLinkItemInNode(st.nodeId, st.item, nextItem)
      : st.inlineCtx
        ? await mountInlineResource(st.inlineCtx, nextItem)
        : await addMediaAndSave(st.nodeId, nextItem, '已添加网页链接：单击卡片用系统浏览器打开网页 · 右键可编辑网址 / 复制链接');
    if (ok !== false) closeLinkModal();
  } finally {
    linkModalState.busy = false;
    if (m.confirm) m.confirm.disabled = false;
  }
}

function setupLinkModalUI() {
  const m = linkModalEls();
  if (!m.modal) return;
  m.close?.addEventListener('click', closeLinkModal);
  m.cancel?.addEventListener('click', closeLinkModal);
  m.modal.addEventListener('mousedown', (e) => { if (e.target === m.modal) closeLinkModal(); });
  m.confirm?.addEventListener('click', submitLinkModal);
  m.url?.addEventListener('input', () => updateLinkNamePlaceholder(m.url.value));
  m.url?.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submitLinkModal(); } });
  m.name?.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submitLinkModal(); } });
}

// ============================================================
// 切换知识库（硬盘上的真实文件夹）：查看 / 打开 / 切换 / 新建 / 整体迁移
// ============================================================
let vaultInfoState = { dir: '', count: 0 };
let vaultBrowseState = { path: '', parent: null, looksLikeVault: false, exists: true };
let vaultSwitchBusy = false;

function vaultModalEls() {
  const byId = (id) => document.getElementById(id);
  return {
    modal: byId('vaultModal'), curPath: byId('vaultCurPath'), openBtn: byId('vaultOpenBtn'), copyBtn: byId('vaultCopyBtn'),
    changeBtn: byId('vaultChangeBtn'), closeBtn: byId('vaultModalClose'), pickPane: byId('vaultPickPane'),
    input: byId('vaultPathInput'), nativeBtn: byId('vaultPickNative'), browse: byId('vaultBrowse'), browseUp: byId('vaultBrowseUp'),
    browsePath: byId('vaultBrowsePath'), browseRoots: byId('vaultBrowseRoots'), browseList: byId('vaultBrowseList'),
    browseFlag: byId('vaultBrowseVaultFlag'), browseChoose: byId('vaultBrowseChoose'), hint: byId('vaultPickHint'),
    switchBtn: byId('vaultSwitchBtn'), moveBtn: byId('vaultMoveBtn'), cancelBtn: byId('vaultPickCancel'),
  };
}

function vaultPathKey(p) {
  return String(p || '').trim().split(String.fromCharCode(92)).join('/').replace(/[/]+$/, '').toLowerCase();
}

async function loadVaultInfo() {
  try {
    const info = await api('/api/vault-info');
    vaultInfoState = info || {};
    const dir = info.dir || '';
    const tip = '当前知识库文件夹（硬盘上的真实位置）：\n' + dir + '\n\n每张图谱一个文件夹：分类/图名-编号/图名-编号.mind.json，它用的图片 / 视频 / 文档在旁边自己的 assets/ 里\n（点击切换知识库）';
    if (els.vaultPath) {
      els.vaultPath.textContent = dir;
      els.vaultPath.title = tip;
    }
    const modalCur = document.getElementById('vaultCurPath');
    if (modalCur) modalCur.textContent = dir || '（未知）';
  } catch { /* ignore */ }
}

function updateVaultPickHint() {
  const m = vaultModalEls();
  if (!m.hint) return;
  const cur = String(vaultInfoState.dir || '');
  const target = String(m.input?.value || '').trim();
  if (!target) { m.hint.textContent = '在硬盘上选一个文件夹作为新知识库，或直接输入完整路径（不存在的路径会自动新建为空知识库）。'; return; }
  if (cur && vaultPathKey(target) === vaultPathKey(cur)) {
    m.hint.textContent = '这就是当前知识库文件夹。';
    return;
  }
  const browsed = vaultBrowseState.path && vaultPathKey(vaultBrowseState.path) === vaultPathKey(target);
  if (browsed && vaultBrowseState.looksLikeVault) {
    m.hint.textContent = '这个文件夹里已有 Weave 知识库：点「打开 / 新建知识库」会直接打开它（当前库的文件不会被删除）。';
  } else if (browsed && vaultBrowseState.exists === false) {
    m.hint.textContent = '这个文件夹还不存在：点「打开 / 新建知识库」会自动创建它作为空知识库；也可以点「迁移当前知识库到这里」把当前整个知识库搬过来。';
  } else if (browsed) {
    m.hint.textContent = '这个文件夹里没有 Weave 数据：点「打开 / 新建知识库」会把它作为新的空知识库；点「迁移当前知识库到这里」会把当前所有图谱和资源搬过来（仅支持空文件夹或新路径）。';
  } else {
    m.hint.textContent = '点「打开 / 新建知识库」使用这个路径；点「迁移」把当前知识库整体搬过去（目标必须是空文件夹或新路径）。';
  }
}

function renderVaultBrowse(data) {
  const m = vaultModalEls();
  vaultBrowseState = { path: data.path, parent: data.parent, looksLikeVault: !!data.looksLikeVault, exists: true };
  if (m.browsePath) m.browsePath.textContent = data.path || '';
  if (m.browseRoots) {
    m.browseRoots.innerHTML = '';
    for (const r of data.roots || []) {
      const b = make('button', 'vault-root-btn' + (String(data.path).toLowerCase().startsWith(String(r.path).toLowerCase()) ? ' on' : ''), r.name);
      b.type = 'button';
      b.title = '查看磁盘 ' + r.name;
      b.addEventListener('click', () => { m.input.value = r.path; browseVaultFolder(r.path); });
      m.browseRoots.appendChild(b);
    }
  }
  if (m.browseList) {
    m.browseList.innerHTML = '';
    const dirs = data.dirs || [];
    if (!dirs.length) m.browseList.appendChild(make('div', 'vault-browse-empty', '（这个文件夹里没有子文件夹）'));
    for (const d of dirs) {
      const row = make('button', 'vault-dir-row');
      row.appendChild(wi('folder', 'no-mr'));
      row.appendChild(document.createTextNode(' ' + d.name));
      row.type = 'button';
      row.title = d.path + '（单击进入）';
      row.addEventListener('click', () => { m.input.value = d.path; browseVaultFolder(d.path); });
      m.browseList.appendChild(row);
    }
    if (data.truncated) m.browseList.appendChild(make('div', 'vault-browse-empty', '子文件夹太多，仅显示前 600 个；可直接在上面的路径框输入完整路径。'));
  }
  if (m.browseFlag) {
    if (data.looksLikeVault) setIconText(m.browseFlag, '✅ 这是一个 Weave 知识库');
  else m.browseFlag.textContent = data.isCurrent ? '当前知识库' : '';
  }
  if (m.browseUp) m.browseUp.disabled = !data.parent;
  updateVaultPickHint();
  return data;
}

async function browseVaultFolder(target) {
  const m = vaultModalEls();
  if (!m.browse) return null;
  m.browse.classList.remove('hidden');
  if (m.browseList) m.browseList.innerHTML = '<div class="vault-browse-empty">读取中…</div>';
  let data = null;
  let ok = false;
  try {
    const res = await fetch('/api/vault/browse?path=' + encodeURIComponent(target || ''));
    data = await res.json().catch(() => ({}));
    ok = res.ok;
    if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
  } catch {
    // 路径不存在（例如打算新建的文件夹）或读不了：仍允许作为目标路径，提示会自动创建
    vaultBrowseState = { path: String(target || ''), parent: null, looksLikeVault: false, exists: false };
    if (m.browsePath) m.browsePath.textContent = String(target || '');
    if (m.browseRoots) m.browseRoots.innerHTML = '';
    if (m.browseList) m.browseList.innerHTML = '';
    if (m.browseFlag) m.browseFlag.textContent = '文件夹还不存在（将自动创建）';
    if (m.browseUp) m.browseUp.disabled = true;
    updateVaultPickHint();
    return null;
  }
  if (data && data.path) m.input.value = data.path;
  return ok ? renderVaultBrowse(data) : null;
}

function showVaultPickPane(show = true) {
  const m = vaultModalEls();
  if (!m.pickPane) return;
  m.pickPane.classList.toggle('hidden', !show);
  if (show) { updateVaultPickHint(); setTimeout(() => m.input?.focus(), 0); }
}

async function openVaultLocationModal() {
  const m = vaultModalEls();
  if (!m.modal) return;
  m.modal.classList.remove('hidden');
  if (m.curPath) m.curPath.textContent = vaultInfoState.dir || '读取中…';
  showVaultPickPane(false);
  if (m.browse) m.browse.classList.add('hidden');
  await loadVaultInfo();
  if (m.curPath) m.curPath.textContent = vaultInfoState.dir || '（未知）';
}

async function openVaultChangeFlow() {
  const m = vaultModalEls();
  if (!m.modal) return;
  const cur = String(vaultInfoState.dir || '');
  // 桌面版：用系统文件夹选择框在硬盘上直接挑文件夹
  const desktop = window.neuronDesktop;
  if (desktop?.isDesktop && typeof desktop.pickDirectory === 'function') {
    let picked = null;
    try {
      picked = await desktop.pickDirectory({ title: '选择知识库文件夹（可新建文件夹）', defaultPath: cur || undefined, buttonLabel: '选择这个文件夹' });
    } catch { picked = null; }
    if (!picked) return;
    showVaultPickPane(true);
    m.input.value = picked;
    await browseVaultFolder(picked);
    return;
  }
  // 浏览器：展开服务端目录浏览器（从当前知识库文件夹开始，可切磁盘 / 上一级 / 进入子文件夹）
  showVaultPickPane(true);
  m.input.value = cur;
  await browseVaultFolder(cur);
}

async function submitVaultLocation(move) {
  const m = vaultModalEls();
  if (vaultSwitchBusy) return;
  const dir = String(m.input?.value || '').trim();
  if (!dir) { toast('请先选择或填写知识库文件夹'); m.input?.focus(); return; }
  const cur = String(vaultInfoState.dir || '');
  if (!move && cur && vaultPathKey(dir) === vaultPathKey(cur)) { toast('这就是当前知识库文件夹', 1800); return; }
  if (move) {
    const ok = window.confirm('把当前整个知识库（所有图谱和资源文件）移动到：\n' + dir + '\n\n目标必须是空文件夹或还不存在的新路径；移动完成后 Weave 会自动重新加载新位置。');
    if (!ok) return;
  }
  vaultSwitchBusy = true;
  if (m.switchBtn) m.switchBtn.disabled = true;
  if (m.moveBtn) m.moveBtn.disabled = true;
  try {
    const res = await fetch('/api/vault/switch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dir, move: !!move }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
    if (m.curPath) m.curPath.textContent = data.dir || dir;
    if (els.vaultPath) els.vaultPath.textContent = data.dir || dir;
    toast(data.moved ? '知识库已整体迁移到：' + data.dir : '已切换知识库：' + data.dir, 2400);
    setTimeout(() => { location.href = '/'; }, 650);
  } catch (err) {
    toast('操作失败：' + (err?.message || err), 6500);
  } finally {
    vaultSwitchBusy = false;
    if (m.switchBtn) m.switchBtn.disabled = false;
    if (m.moveBtn) m.moveBtn.disabled = false;
  }
}

function setupVaultLocationUI() {
  const m = vaultModalEls();
  if (!m.modal) return;
  const closeModal = () => m.modal.classList.add('hidden');
  document.getElementById('btnVaultLocation')?.addEventListener('click', (e) => { e.stopPropagation(); openVaultLocationModal(); });
  document.getElementById('vaultPath')?.addEventListener('click', () => openVaultLocationModal());
  document.getElementById('vaultPath')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openVaultLocationModal(); }
  });
  m.closeBtn?.addEventListener('click', closeModal);
  m.modal.addEventListener('mousedown', (e) => { if (e.target === m.modal) closeModal(); });
  m.openBtn?.addEventListener('click', () => openVaultFolder());
  m.copyBtn?.addEventListener('click', async () => {
    const dir = String(vaultInfoState.dir || '');
    if (!dir) return;
    try {
      await navigator.clipboard.writeText(dir);
      toast('已复制知识库文件夹路径', 1600);
    } catch {
      toast('复制失败，请手动选中路径复制', 2200);
    }
  });
  m.changeBtn?.addEventListener('click', () => { openVaultChangeFlow(); });
  m.cancelBtn?.addEventListener('click', () => { showVaultPickPane(false); });
  m.nativeBtn?.addEventListener('click', () => {
    if (window.neuronDesktop?.isDesktop && typeof window.neuronDesktop.pickDirectory === 'function') { openVaultChangeFlow(); return; }
    const val = String(m.input?.value || '').trim() || String(vaultInfoState.dir || '');
    if (m.browse) m.browse.classList.remove('hidden');
    browseVaultFolder(val);
  });
  m.browseUp?.addEventListener('click', () => {
    if (!vaultBrowseState.path) return;
    const parentPath = vaultBrowseState.parent;
    if (parentPath && parentPath !== vaultBrowseState.path) browseVaultFolder(parentPath);
  });
  m.browseChoose?.addEventListener('click', () => {
    if (!vaultBrowseState.path) return;
    m.input.value = vaultBrowseState.path;
    updateVaultPickHint();
    toast('已填入当前浏览的文件夹，点下面按钮确认', 1800);
  });
  m.input?.addEventListener('input', () => { updateVaultPickHint(); });
  m.input?.addEventListener('keydown', async (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const val = String(m.input.value || '').trim();
    if (!val) return;
    if (m.browse && !m.browse.classList.contains('hidden')) {
      if (vaultPathKey(val) !== vaultPathKey(vaultBrowseState.path)) await browseVaultFolder(val);
    } else updateVaultPickHint();
  });
  m.input?.addEventListener('change', async () => {
    const val = String(m.input.value || '').trim();
    if (!val) { updateVaultPickHint(); return; }
    if (vaultPathKey(val) === vaultPathKey(vaultBrowseState.path)) return;
    if (m.browse && !m.browse.classList.contains('hidden')) await browseVaultFolder(val);
    else updateVaultPickHint();
  });
  m.switchBtn?.addEventListener('click', () => submitVaultLocation(false));
  m.moveBtn?.addEventListener('click', () => submitVaultLocation(true));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !m.modal.classList.contains('hidden')) { e.stopPropagation(); closeModal(); }
  }, true);
}

// 启动时检查库健康：有无法解析而被跳过的 .mind.json 时提示一次（只提示，不改动 / 不移动原文件）
async function checkVaultHealth() {
  if (IS_REF || IS_EMBED) return;
  try {
    const h = await api('/api/health');
    const list = Array.isArray(h?.corrupt) ? h.corrupt : [];
    const n = Number(h?.corruptCount) || list.length;
    if (!n) return;
    const names = list.map((c) => c && c.file).filter(Boolean);
    const shown = names.slice(0, 2).join('、') + (n > 2 ? ` 等 ${n} 个` : '');
    toast(`⚠ 有 ${n} 个知识图谱文件无法解析，已跳过（原文件未改动）：${shown}${names.length ? '' : '（详见 /api/health）'}。请到库文件夹检查或从备份恢复`, 9000);
  } catch { /* 健康检查失败不影响启动 */ }
}

async function applyBackupImportResult(data, fileName = '') {
  await loadMaps();
  const baseName = String(fileName || '').split(/[\\/]/).pop();
  const isSingle = /\.(lcyx|neuron)$/i.test(baseName);
  if (isSingle && data.maps?.length === 1) {
    toast(`已打开「${data.maps[0].title}」：来自 ${/\.neuron$/i.test(baseName) ? '.neuron（兼容旧格式）' : '.lcyx'} 单文件（库中同名知识图谱已按文件内容更新）`, 3600);
  } else {
    toast(`已从文件载入 ${data.restored} 张知识图谱与全部附件`);
  }
  if (data.maps?.length) {
    const want = state.currentMapId && state.maps.some((m) => m.id === state.currentMapId)
      ? state.currentMapId
      : data.maps[0].id;
    await openMap(want, { pushHistory: true });
  } else if (state.currentMapId) {
    await openMap(state.currentMapId, { pushHistory: true });
  }
}

async function importBackupFile(file) {
  if (!file) return;
  try {
    await flushSave();
    const buffer = await file.arrayBuffer();
    const res = await fetch('/api/import/backup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream', 'X-MindLink-Client': CLIENT_ID },
      body: buffer,
    });
    let data = null;
    try { data = await res.json(); } catch { /* ignore */ }
    if (!res.ok) throw new Error(data?.error || `打开失败 (${res.status})`);
    await applyBackupImportResult(data, file.name || '');
  } catch (err) {
    toast('打开失败：' + err.message);
  }
}

// 打开自己的 .lcyx 单文件（也兼容旧 .neuron 与 .mlpack 备份）
async function openWeaveFile() {
  if (window.neuronDesktop?.pickOpenPath) {
    try {
      const target = await window.neuronDesktop.pickOpenPath();
      if (!target) return;
      await flushSave();
      const res = await fetch('/api/import/backup/path', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-MindLink-Client': CLIENT_ID },
        body: JSON.stringify({ path: target }),
      });
      let data = null;
      try { data = await res.json(); } catch { /* ignore */ }
      if (!res.ok) throw new Error(data?.error || `打开失败 (${res.status})`);
      await applyBackupImportResult(data, data.name || target);
    } catch (err) {
      toast('打开失败：' + (err?.message || err));
    }
    return;
  }
  els.backupImport.value = '';
  els.backupImport.click();
}

// ---------------- 参考窗口（在新窗口打开完整 Weave，不打断主窗口） ----------------
function buildRefUrl(target) {
  const p = new URLSearchParams({ ref: '1' });
  if (target?.mapId) p.set('mapId', target.mapId);
  if (target?.nodeId) p.set('nodeId', target.nodeId);
  return '/?' + p.toString();
}

function buildGraphUrl(focusKey = null, mapId = state.currentMapId) {
  const p = new URLSearchParams();
  if (mapId) p.set('mapId', mapId);
  if (mapId && state.jumpFrom && state.jumpFrom !== mapId) p.set('from', state.jumpFrom);
  if (focusKey) p.set('focus', focusKey);
  const q = p.toString();
  return '/graph' + (q ? '?' + q : '');
}

// 打开独立的 Weave 星空图谱窗口（每点一次开一个独立窗口，可拖到副屏自由摆放）
// 打开独立星空图谱窗口并定位某个节点（右键菜单「在星空图谱中显示」；孤立无链接节点也会由图谱作为孤立点返回）
function openNodeInStarGraph(nodeId) {
  if (!state.currentMapId || !nodeId) return null;
  const p = new URLSearchParams({ scope: 'outline', mapId: state.currentMapId, node: nodeId });
  if (state.jumpFrom && state.jumpFrom !== state.currentMapId) p.set('from', state.jumpFrom);
  const url = '/graph?' + p.toString();
  let win = null;
  try {
    win = window.open(url, '_blank', 'width=1280,height=860,menubar=no,toolbar=no,location=no,status=no,resizable=yes,scrollbars=yes');
  } catch { /* ignore */ }
  if (!win) {
    toast('新窗口被浏览器拦截了：请允许本站弹出窗口');
    return null;
  }
  try { win.focus(); } catch { /* ignore */ }
  return win;
}

function openGraphWindow() {
  const url = buildGraphUrl(null);
  let win = null;
  try {
    win = window.open(url, '_blank', 'width=1280,height=860,menubar=no,toolbar=no,location=no,status=no,resizable=yes,scrollbars=yes');
  } catch { /* ignore */ }
  if (!win) {
    toast('新窗口被浏览器拦截了：请允许本站弹出窗口');
    return null;
  }
  try { win.focus(); } catch { /* ignore */ }
  return win;
}

function openRefWindow(target) {
  const url = buildRefUrl(target);
  let win = null;
  try {
    win = window.open(
      url,
      '_blank',
      'width=1080,height=880,menubar=no,toolbar=no,location=no,status=no,resizable=yes,scrollbars=yes'
    );
  } catch { /* ignore */ }
  if (!win) {
    toast('新窗口被浏览器拦截了：请允许本站弹出窗口');
    return null;
  }
  try { win.focus(); } catch { /* ignore */ }
  return win;
}

// ---------------- 主窗口 ↔ 参考窗口：交换显示（顶部「切换窗口」按钮，位于「文件」旁） ----------------
// 只有一个可交换窗口（参考窗）时直接交换两窗正在看的图谱 / 节点；有多个时弹出选择。
// 实时注册表：各窗口在打开图谱 / 选中节点 / 启动时广播自己的当前视图（swap-view），
// 点击「切换窗口」直接读注册表立即交换，不再每次固定等 260ms 询问回复；兜底才走一问一答。
const SWAP_QUERY_WAIT = 140;
const SWAP_PEER_TTL_MS = 60000;
const SWAP_HEARTBEAT_MS = 5000;
const swapPeers = new Map(); // clientId -> { clientId, role, view, lastSeen }
const swapQueries = new Map(); // reqId -> { list: Map<clientId, peer>, timer }
let swapReqSeq = 0;
let swapHeartbeatTimer = 0;

function isSwapRole() {
  return !IS_DOCWIN && !IS_EMBED;
}

function swapRoleName() {
  return IS_REF ? 'ref' : 'main';
}

function postSwapMessage(msg) {
  if (!windowChannel) return;
  try { windowChannel.postMessage(msg); } catch { /* ignore */ }
}

function pruneSwapPeers() {
  const now = Date.now();
  for (const [id, p] of swapPeers) {
    if (now - (p.lastSeen || 0) > SWAP_PEER_TTL_MS) swapPeers.delete(id);
  }
}

function rememberSwapPeer(msg) {
  if (!msg?.clientId || msg.clientId === CLIENT_ID) return;
  if (msg.role !== 'main' && msg.role !== 'ref') return;
  swapPeers.set(msg.clientId, {
    clientId: msg.clientId,
    role: msg.role,
    view: msg.view || {},
    lastSeen: Date.now(),
  });
  try { updateInspectorAddLinkButton(); } catch { /* ignore */ }
}

function liveSwapPeers() {
  pruneSwapPeers();
  return [...swapPeers.values()];
}

/** 广播本窗口当前显示（图谱 / 选中节点）给其它窗口的实时注册表；打开图谱、切换节点、交换完成后都会调用 */
function broadcastSwapView() {
  if (!windowChannel || !isSwapRole()) return;
  postSwapMessage({ type: 'swap-view', clientId: CLIENT_ID, role: swapRoleName(), view: currentViewState() });
}

function startSwapPresence() {
  if (!windowChannel || !isSwapRole()) return;
  clearInterval(swapHeartbeatTimer);
  swapHeartbeatTimer = setInterval(() => {
    pruneSwapPeers();
    touchWindowLetter();
    broadcastSwapView();
  }, SWAP_HEARTBEAT_MS);
  const bye = () => postSwapMessage({ type: 'swap-bye', clientId: CLIENT_ID });
  window.addEventListener('pagehide', bye);
  window.addEventListener('beforeunload', bye);
  document.addEventListener('visibilitychange', () => { if (!document.hidden && isSwapRole()) broadcastSwapView(); });
  setTimeout(() => broadcastSwapView(), 0);
}

// ---------------- 窗口标识：主窗口固定 A；参考窗口按打开顺序领 B/C/D/E/F（关闭释放、新开补空位、刷新保留） ----------------
// 每个顶层窗口在 localStorage 的认领表里占一条（按 sessionStorage 里的 slotId 认人，刷新仍认出自己）；
// 心跳续期，关闭释放；两个窗口同时抢同一字母时：主窗口优先 A，其余按 (at, slot) 先到先得，后来者自动重领空闲字母。
const WIN_LETTER_CLAIMS_KEY = 'weave.windowLetters.v1';
const WIN_SLOT_KEY = 'weave.windowSlot.v1';
const WIN_LETTER_SESSION_KEY = 'weave.windowLetter.v1';
const WIN_LETTER_TTL_MS = 15000;
const WIN_LETTER_REF_POOL = 'BCDEFGHIJKLMNOPQRSTUVWXYZ';
window.__weaveWinLetter = '';

function myWinSlotId() {
  try {
    let slot = sessionStorage.getItem(WIN_SLOT_KEY);
    if (!slot || slot.length < 6) {
      slot = 'w-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
      sessionStorage.setItem(WIN_SLOT_KEY, slot);
    }
    return slot;
  } catch { return 'c-' + CLIENT_ID.slice(0, 12); }
}
function readWinLetterClaims() {
  try {
    const raw = JSON.parse(localStorage.getItem(WIN_LETTER_CLAIMS_KEY) || '{}');
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  } catch { return {}; }
}
function writeWinLetterClaims(claims) {
  try { localStorage.setItem(WIN_LETTER_CLAIMS_KEY, JSON.stringify(claims)); } catch { /* ignore */ }
}
function liveWinLetterClaims(now = Date.now(), keepSlot = '') {
  const raw = readWinLetterClaims();
  const out = {};
  for (const [slot, c] of Object.entries(raw)) {
    if (!c || typeof c !== 'object') continue;
    if (!/^[A-Z]$/.test(String(c.letter || ''))) continue;
    if (slot !== keepSlot && now - Number(c.at || 0) > WIN_LETTER_TTL_MS) continue;
    out[slot] = c;
  }
  return out;
}
function sessionWinLetter() {
  try { const v = sessionStorage.getItem(WIN_LETTER_SESSION_KEY) || ''; return /^[A-Z]$/.test(v) ? v : ''; } catch { return ''; }
}
function rememberWinLetter(letter) {
  window.__weaveWinLetter = /^[A-Z]$/.test(String(letter || '')) ? letter : '';
  try { if (window.__weaveWinLetter) sessionStorage.setItem(WIN_LETTER_SESSION_KEY, window.__weaveWinLetter); } catch { /* ignore */ }
}
function getWindowLetter() {
  if (isSwapRole()) return window.__weaveWinLetter || sessionWinLetter() || (swapRoleName() === 'main' ? 'A' : '');
  try { return String(getHostWindow()?.__weaveWinLetter || ''); } catch { return ''; }
}
function selfWindowLabel() {
  const letter = getWindowLetter();
  const roleLabel = IS_REF ? '参考窗口' : (IS_EMBED || IS_DOCWIN ? '' : '主窗口');
  const nm = getWindowName();
  if (letter) return nm ? `${letter} · ${nm}` : (roleLabel ? `${letter} ${roleLabel}` : letter);
  return nm || roleLabel || '当前窗口';
}
function updateDocumentTitle() {
  if (IS_DOCWIN) return;
  const letter = getWindowLetter();
  const mapT = String(state?.title || '').trim();
  const base = mapT ? `${mapT} — Weave` : 'Weave · 本地知识库';
  document.title = letter ? `[${letter}] ${base}` : base;
}
function updateWinBadge() {
  const badge = els.winBadge;
  const letter = getWindowLetter();
  const show = Boolean(letter) && isSwapRole();
  if (badge) {
    badge.classList.toggle('hidden', !show);
    if (show) {
      if (els.winBadgeLetter) els.winBadgeLetter.textContent = letter;
      const nm = getWindowName();
      const roleLabel = IS_REF ? '参考窗口' : '主窗口';
      if (els.winBadgeName) els.winBadgeName.textContent = nm || roleLabel;
      badge.classList.toggle('is-main', letter === 'A');
      badge.title = `窗口 ${letter}（${nm ? nm + ' · ' : ''}${roleLabel}）——「链到窗口」「切换窗口」「在指定窗口显示」和窗口选择列表里都用这个字母`;
      badge.dataset.letter = letter;
    }
  }
  updateDocumentTitle();
}
function pickFreeRefLetter(claims, ownSlot, preferred = '') {
  const used = new Set();
  for (const [slot, c] of Object.entries(claims)) if (slot !== ownSlot) used.add(String(c.letter || ''));
  const pref = String(preferred || '').toUpperCase();
  if (pref && WIN_LETTER_REF_POOL.includes(pref) && !used.has(pref)) return pref;
  for (const c of WIN_LETTER_REF_POOL) if (!used.has(c)) return c;
  return '';
}
function initWindowLetter() {
  if (!isSwapRole() || !windowChannel) { updateWinBadge(); return ''; }
  const role = swapRoleName();
  const slot = myWinSlotId();
  const now = Date.now();
  const claims = liveWinLetterClaims(now, slot);
  let letter = '';
  const own = claims[slot];
  if (role === 'main') {
    letter = 'A';
    // 主窗口永远拿 A：把其它窗口占用的 A 清掉，它们收到 storage 事件后会自己重领
    for (const [k, c] of Object.entries(claims)) if (k !== slot && c.letter === 'A') delete claims[k];
  } else {
    const prefer = own?.role === 'ref' ? own.letter : sessionWinLetter();
    letter = pickFreeRefLetter(claims, slot, prefer) || 'Z';
  }
  claims[slot] = { letter, role, at: now, clientId: CLIENT_ID };
  writeWinLetterClaims(claims);
  rememberWinLetter(letter);
  updateWinBadge();
  // 两个窗口几乎同时打开时可能抢到同一个字母：稍后复查两次，让冲突方重领
  setTimeout(() => { resolveWinLetterConflict(); }, 140);
  setTimeout(() => { resolveWinLetterConflict(); }, 520);
  return letter;
}
function resolveWinLetterConflict() {
  if (!isSwapRole() || !windowChannel) return;
  const slot = myWinSlotId();
  const now = Date.now();
  const claims = liveWinLetterClaims(now, slot);
  const mine = claims[slot];
  if (!mine) {
    // 自己的认领被主窗口清了（或过期被回收）：重新领一个
    const old = window.__weaveWinLetter;
    const letter = initWindowLetter();
    if (old && letter && old !== letter) { broadcastSwapView(); }
    return;
  }
  if (mine.role === 'main') {
    let changed = false;
    for (const [k, c] of Object.entries(claims)) {
      if (k === slot || c.letter !== 'A') continue;
      const free = pickFreeRefLetter(claims, k, '') || 'Z';
      claims[k] = { ...c, letter: free, at: now };
      changed = true;
    }
    if (changed) writeWinLetterClaims(claims);
    return;
  }
  const rivals = Object.entries(claims).filter(([k, c]) => k !== slot && c.letter === mine.letter);
  if (!rivals.length) return;
  const rivalWins = rivals.some(([k, c]) => c.role === 'main'
    || (Number(c.at || 0) < Number(mine.at || 0))
    || (Number(c.at || 0) === Number(mine.at || 0) && k < slot));
  if (!rivalWins) return;
  const used = new Set();
  for (const [k, c] of Object.entries(claims)) if (k !== slot) used.add(String(c.letter || ''));
  let letter = '';
  for (const c of WIN_LETTER_REF_POOL) if (!used.has(c)) { letter = c; break; }
  if (!letter) letter = mine.letter;
  claims[slot] = { ...mine, letter, at: now };
  writeWinLetterClaims(claims);
  rememberWinLetter(letter);
  updateWinBadge();
  broadcastSwapView();
  toast(`窗口字母 ${mine.letter} 已被占用，本窗口改为 ${letter}`, 2600);
}
function touchWindowLetter() {
  if (!isSwapRole() || !windowChannel) return;
  const slot = myWinSlotId();
  const mine = window.__weaveWinLetter;
  if (!mine) return;
  const now = Date.now();
  const claims = liveWinLetterClaims(now, slot);
  if (!claims[slot]) { initWindowLetter(); return; }
  claims[slot] = { ...claims[slot], letter: mine, role: swapRoleName(), at: now, clientId: CLIENT_ID };
  writeWinLetterClaims(claims);
}
function releaseWindowLetter() {
  if (!isSwapRole()) return;
  const slot = myWinSlotId();
  const claims = readWinLetterClaims();
  if (!claims[slot]) return;
  delete claims[slot];
  writeWinLetterClaims(claims);
}
function setupWindowLetterSync() {
  window.addEventListener('storage', (e) => {
    if (e.key !== WIN_LETTER_CLAIMS_KEY || !isSwapRole()) return;
    if (swapRoleName() === 'ref') resolveWinLetterConflict();
  });
  window.addEventListener('pagehide', releaseWindowLetter);
  window.addEventListener('beforeunload', releaseWindowLetter);
}

// ---------------- 参考窗口命名（window.name 保存，每个窗口独立且刷新保留） ----------------
const WIN_NAME_PREFIX = 'weave-win:';
function getWindowName() {
  try {
    const n = String(window.name || '');
    return n.startsWith(WIN_NAME_PREFIX) ? n.slice(WIN_NAME_PREFIX.length).trim().slice(0, 20) : '';
  } catch { return ''; }
}
function peerDisplayName(peer, idx = -1) {
  const letter = String(peer?.view?.letter || peer?.letter || '').toUpperCase();
  const nm = String(peer?.view?.name || peer?.name || '').trim();
  const roleLabel = peer?.role === 'main' ? '主窗口' : '参考窗口';
  if (letter) return nm ? `${letter} · ${nm}` : `${letter} ${roleLabel}`;
  if (nm) return nm;
  if (peer?.role === 'main') return '主窗口';
  return idx >= 0 ? `参考窗口 ${idx + 1}` : '参考窗口';
}
function sortPeersByWindow(peers) {
  return [...(peers || [])].sort((a, b) => {
    const la = String(a?.view?.letter || a?.letter || '￿');
    const lb = String(b?.view?.letter || b?.letter || '￿');
    if ((a?.role === 'main') !== (b?.role === 'main')) return a?.role === 'main' ? -1 : 1;
    return la.localeCompare(lb);
  });
}
function updateWinNameButton() {
  const btn = els.btnWinName;
  if (!btn) return;
  const name = getWindowName();
  const label = btn.querySelector('#btnWinNameText');
  if (label) label.textContent = name || '命名窗口';
  btn.classList.toggle('active', Boolean(name));
  const letter = getWindowLetter();
  const who = letter ? `窗口 ${letter}` : '这个窗口';
  btn.title = name
    ? `${who} 的名字：「${name}」——点击修改或清除（窗口列表会显示成「${letter ? letter + ' · ' : ''}${name}」）`
    : `给${who}起个名字（例如：全览 / 动画梳理）；窗口列表会显示成「${letter ? letter + ' · ' : ''}名字」`;
}
function setWindowName(name) {
  const clean = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 20);
  try { window.name = clean ? WIN_NAME_PREFIX + clean : ''; } catch { /* ignore */ }
  updateWinNameButton();
  updateWinBadge();
  broadcastSwapView();
  return clean;
}
async function promptWindowName() {
  const cur = getWindowName();
  const name = await libAskText({
    title: '给这个参考窗口命名',
    label: '窗口名称（留空 = 恢复默认「参考窗口 N」）',
    value: cur,
    placeholder: '例如：全览 / 动画梳理',
    hint: '只用于「切换窗口」「在指定窗口显示」等窗口列表的显示与提示，不影响图谱内容；名字随这个窗口保留（刷新后仍在）。',
    required: false,
    okText: '保存名称',
  });
  if (name === null) return;
  const saved = setWindowName(name);
  toast(saved ? `窗口已命名为「${saved}」` : '已清除窗口名称（恢复默认「参考窗口 N」）', 2400);
}

function currentViewState() {
  const nodeEl = state.selectedNodeId ? findNodeElement(state.selectedNodeId) : null;
  const ts = viewTextSelNow();
  return {
    mapId: state.currentMapId || '',
    mapTitle: state.title || '',
    nodeId: nodeEl?.nodeObj ? state.selectedNodeId : null,
    nodeTopic: nodeEl?.nodeObj ? String(nodeEl.nodeObj.topic || '').slice(0, 60) : '',
    selAt: state.selectionAt || 0,
    name: getWindowName(),
    letter: getWindowLetter(),
    textSel: ts,
  };
}
/** 广播给其它窗口看的文字选区摘要（保留的快照优先，其次当前实时选区） */
function viewTextSelNow() {
  let s = state.textSel ? validateTextSel(state.textSel) : null;
  if (!s) {
    const live = currentTextSelection();
    if (live && live.text && !live.fromEdit) s = { ...live, at: Date.now() };
  }
  return s ? textSelView(s) : null;
}

function peerRoleLabel(role) {
  if (role === 'ref') return '参考窗口';
  if (role === 'main') return '主窗口';
  return role || '其它窗口';
}

function shortTopic(text, n = 18) {
  const t = String(text || '').replace(/\s+/g, ' ').trim() || '（无文字节点）';
  return t.length > n ? t.slice(0, n) + '…' : t;
}

// ---------------- 跨窗口建链统一模型：窗口标识 + 当前内容（文字 / 节点）+ 明确的「源 → 目标」动作 ----------------
function windowInfoLabel({ letter = '', name = '', role = 'ref' } = {}) {
  const roleLabel = role === 'main' ? '主窗口' : (role === 'embed' ? '参考板窗格' : '参考窗口');
  if (letter) return name ? `${letter} · ${name}` : `${letter} ${roleLabel}`;
  return name || roleLabel;
}
function readLastLinkTarget() { try { return localStorage.getItem('weave.linkTarget.v1') || ''; } catch { return ''; } }
function writeLastLinkTarget(clientId) { try { if (clientId) localStorage.setItem('weave.linkTarget.v1', clientId); } catch { /* ignore */ } }

function peerInfoFromRegistry(pr) {
  const v = pr?.view || {};
  const role = pr?.role === 'main' ? 'main' : 'ref';
  const letter = String(v.letter || '').toUpperCase();
  const name = String(v.name || '');
  return {
    clientId: pr.clientId || '',
    role, letter, name,
    label: windowInfoLabel({ letter, name, role }),
    mapId: v.mapId || '',
    mapTitle: v.mapTitle || '',
    nodeId: v.nodeId || null,
    nodeTopic: String(v.nodeTopic || '').slice(0, 80),
    selAt: Number(v.selAt) || 0,
    textSel: v.textSel && v.textSel.nodeId && v.textSel.text ? { ...v.textSel } : null,
    viaHost: false,
  };
}
function peerInfoFromContext(c, { iframe = false } = {}) {
  if (!c || !c.clientId || c.clientId === CLIENT_ID) return null;
  const role = iframe ? 'embed' : (c.role === 'ref' || c.isRef ? 'ref' : (c.role === 'embed' ? 'ref' : 'main'));
  const letter = role === 'embed' ? '' : String(c.letter || '').toUpperCase();
  const name = String(c.name || '');
  return {
    clientId: c.clientId,
    role, letter, name,
    label: windowInfoLabel({ letter, name, role }),
    mapId: c.mapId || '',
    mapTitle: c.mapTitle || '',
    nodeId: c.nodeId || null,
    nodeTopic: String(c.nodeTopic || c.topic || '').slice(0, 80),
    selAt: Number(c.selAt) || 0,
    textSel: c.textSel && c.textSel.nodeId && c.textSel.text ? { ...c.textSel } : null,
    viaHost: true,
    iframe: Boolean(iframe),
  };
}
/** 对方窗口资格：主窗口只把参考窗 / 参考板当对方（主窗口自己是发起方，不会链到自己；也避免开发/测试里多主窗互相干扰）；
 *  参考窗可连主窗口 A、其它参考窗与宿主窗格 */
function peerEligible(info) {
  if (!info || !info.clientId || info.clientId === CLIENT_ID) return false;
  if (isSwapRole() && !IS_REF) return info.role === 'ref' || info.role === 'embed';
  return info.role === 'main' || info.role === 'ref' || info.role === 'embed';
}
function sortPeerInfos(list) {
  const rank = (p) => (p.role === 'main' ? 0 : p.role === 'ref' ? 1 : 2);
  return [...list].sort((a, b) => {
    const ra = rank(a), rb = rank(b);
    if (ra !== rb) return ra - rb;
    const la = `${a.letter || 'Z'}-${a.label}`;
    const lb = `${b.letter || 'Z'}-${b.label}`;
    return la.localeCompare(lb);
  });
}
/** 其它窗口（A 主窗口 / B–F 参考窗口 / 参考板窗格 / 宿主）当前视图 */
function peerWindowInfosSync() {
  const out = [];
  const seen = new Set();
  const push = (info) => {
    if (!info || !peerEligible(info)) return;
    if (seen.has(info.clientId)) return;
    seen.add(info.clientId);
    out.push(info);
  };
  if (isSwapRole()) {
    for (const pr of liveSwapPeers()) push(peerInfoFromRegistry(pr));
  }
  const host = getHostWindow();
  if (host) {
    try { push(peerInfoFromContext(host.MindLinkHost?.getContext?.())); } catch { /* ignore */ }
  }
  if (!IS_REF && !IS_EMBED && !IS_DOCWIN) {
    for (const f of document.querySelectorAll('iframe')) {
      try { push(peerInfoFromContext(f.contentWindow?.MindLinkHost?.getContext?.(), { iframe: true })); } catch { /* ignore */ }
    }
  }
  return sortPeerInfos(out);
}
async function getPeerWindowInfos({ refresh = false } = {}) {
  let list = peerWindowInfosSync();
  if (refresh && !list.some((p) => p.role === 'main' || p.role === 'ref') && windowChannel && isSwapRole()) {
    try {
      const asked = await collectSwapPeers(160);
      for (const pr of asked) rememberSwapPeer({ clientId: pr.clientId, role: pr.role, view: pr.view, lastSeen: Date.now() });
    } catch { /* ignore */ }
    list = peerWindowInfosSync();
  }
  return list;
}
function selfWindowInfo() {
  const el = state.selectedNodeId ? findNodeElement(state.selectedNodeId) : null;
  const ts = effectiveTextSelection();
  const role = isSwapRole() ? swapRoleName() : 'embed';
  const letter = getWindowLetter();
  const name = getWindowName();
  return {
    clientId: CLIENT_ID, role, letter, name,
    label: role === 'embed' ? `${letter ? letter + ' ' : ''}参考板窗格` : selfWindowLabel(),
    mapId: state.currentMapId || '',
    mapTitle: state.title || '',
    nodeId: el?.nodeObj ? state.selectedNodeId : (ts?.nodeId || null),
    nodeTopic: el?.nodeObj ? String(el.nodeObj.topic || '').slice(0, 80) : '',
    selAt: state.selectionAt || 0,
    textSel: ts && ts.text ? { nodeId: ts.nodeId, text: String(ts.text).slice(0, 120), start: ts.start, end: ts.end, at: ts.at || Date.now(), nodeTopic: findNodeElement(ts.nodeId)?.nodeObj?.topic || '' } : null,
    viaHost: false,
  };
}
function linkNodeTopicOf(info) {
  if (!info) return '';
  if (info.nodeTopic) return info.nodeTopic;
  if (info.textSel?.nodeTopic) return info.textSel.nodeTopic;
  if (info.textSel?.nodeId && info.textSel.nodeId === info.nodeId) {
    try { return findNodeElement(info.nodeId)?.nodeObj?.topic || ''; } catch { return ''; }
  }
  return '';
}
/** 一个窗口当前拿来建链的「主内容」：有选中的文字优先用文字，否则用选中节点 */
function linkPrimaryOf(info) {
  if (!info) return null;
  if (info.textSel && info.textSel.text) {
    return { kind: 'text', nodeId: info.textSel.nodeId || info.nodeId || null, text: info.textSel.text, start: Number(info.textSel.start) || 0, end: Number(info.textSel.end) || 0 };
  }
  if (info.nodeId) return { kind: 'node', nodeId: info.nodeId, topic: linkNodeTopicOf(info) };
  return null;
}
function shortLinkText(text, n = 24) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  if (!t) return '（空）';
  return t.length > n ? t.slice(0, n) + '…' : t;
}
/** 当前窗口（self）与目标窗口（peer）之间所有成立的建链姿势；只有一种时直接建，多种时弹确认条 */
function linkActionsBetween(self, peer) {
  const out = [];
  if (!self || !peer) return out;
  const S = linkPrimaryOf(self), T = linkPrimaryOf(peer);
  if (!S || !T) return out;
  const add = (a) => {
    if (!a) return;
    if (a.kind === 'inline') {
      if (!a.fromMapId || !a.fromNodeId || !a.toMapId || !a.toNodeId || !(a.end > a.start)) return;
    } else if (!a.fromMapId || !a.fromNodeId || !a.toMapId || !a.toNodeId) return;
    if (a.fromMapId === a.toMapId && a.fromNodeId === a.toNodeId) return;
    if (out.some((x) => x.kind === a.kind && x.fromNodeId === a.fromNodeId && x.toNodeId === a.toNodeId)) return;
    a.otherClientId = peer.clientId;
    a.otherLabel = peer.label;
    out.push(a);
  };
  const nodeDesc = (w) => `${w.label} 的节点「${linkNodeTopicOf(w) ? shortTopic(linkNodeTopicOf(w), 20) : '（空主题节点）'}」`;
  const makeInline = (srcWin, srcPrimary, dstWin) => {
    const srcNodeId = srcPrimary.nodeId;
    const dstNodeId = dstWin.textSel?.nodeId || dstWin.nodeId;
    if (!srcNodeId || !dstNodeId) return null;
    return {
      kind: 'inline',
      selfIsSource: srcWin === self,
      sourceWin: srcWin, targetWin: dstWin,
      fromMapId: srcWin.mapId, fromNodeId: srcNodeId, start: srcPrimary.start, end: srcPrimary.end, text: srcPrimary.text,
      toMapId: dstWin.mapId, toNodeId: dstNodeId, topic: linkNodeTopicOf(dstWin),
      sentence: `${srcWin.label} 的文字「${shortLinkText(srcPrimary.text, 24)}」→ ${nodeDesc(dstWin)}`,
      typeLabel: '行内链接',
    };
  };
  const makeNode = (selfNodeId, peerNodeId) => {
    if (!selfNodeId || !peerNodeId) return null;
    if (self.mapId === peer.mapId && selfNodeId === peerNodeId) return null;
    const selfTopic = selfNodeId === self.nodeId ? linkNodeTopicOf(self) : (self.textSel?.nodeId === selfNodeId ? (self.textSel.nodeTopic || '') : '');
    const peerTopic = peerNodeId === peer.nodeId ? linkNodeTopicOf(peer) : (peer.textSel?.nodeId === peerNodeId ? (peer.textSel.nodeTopic || '') : '');
    return {
      kind: 'node',
      selfNodeId, peerNodeId,
      fromMapId: self.mapId, fromNodeId: selfNodeId,
      toMapId: peer.mapId, toNodeId: peerNodeId, topic: peerTopic || '',
      sentence: `${self.label} 的节点「${selfTopic ? shortTopic(selfTopic, 20) : '（空主题节点）'}」↔ ${peer.label} 的节点「${peerTopic ? shortTopic(peerTopic, 20) : '（空主题节点）'}」`,
      typeLabel: '节点双向链接',
    };
  };
  if (S.kind === 'text' && T.kind === 'node') {
    add(makeInline(self, S, peer));
  } else if (S.kind === 'node' && T.kind === 'text') {
    add(makeInline(peer, T, self));
  } else if (S.kind === 'node' && T.kind === 'node') {
    add(makeNode(S.nodeId, T.nodeId));
  } else if (S.kind === 'text' && T.kind === 'text') {
    // 两边都选中了文字：两个方向都可能，外加节点 ↔ 节点（文字所在节点）——交给确认条选
    add(makeInline(self, S, peer));
    add(makeInline(peer, T, self));
    add(makeNode(S.nodeId, T.nodeId));
  }
  return out;
}

function requestRemoteInlineLink(sourceClientId, payload) {
  return new Promise((resolve) => {
    if (!windowChannel || !sourceClientId) { resolve({ ok: false, error: '源窗口不可用（可能已关闭）' }); return; }
    const reqId = 'ilink-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);
    let done = false;
    const finish = (res) => {
      if (done) return;
      done = true;
      windowChannel.removeEventListener('message', onMsg);
      clearTimeout(timer);
      resolve(res);
    };
    const onMsg = (ev) => {
      const m = ev?.data;
      if (m && m.type === 'link-inline-result' && m.reqId === reqId) finish({ ok: Boolean(m.ok), created: m.created, error: m.error || '' });
    };
    windowChannel.addEventListener('message', onMsg);
    const timer = setTimeout(() => finish({ ok: false, error: '源窗口没有响应（可能已关闭）' }), 4000);
    try { windowChannel.postMessage({ type: 'link-inline-request', reqId, target: sourceClientId, ...payload }); }
    catch (err) { finish({ ok: false, error: err?.message || '消息发送失败' }); }
  });
}
async function handleRemoteInlineLinkRequest(msg) {
  linkUiToastGuardUntil = Date.now() + 2500;
  const reply = (res) => {
    try { windowChannel?.postMessage({ type: 'link-inline-result', reqId: msg.reqId, ok: Boolean(res?.ok), created: res?.created, error: res?.error || '' }); } catch { /* ignore */ }
  };
  try {
    if (String(msg.fromMapId || '') !== String(state.currentMapId || '')) {
      reply({ ok: false, error: `源窗口（${selfWindowLabel()}）已切换知识图谱，选中的文字已失效` });
      return;
    }
    const el = findNodeElement(msg.fromNodeId);
    const node = el?.nodeObj;
    if (!node) { reply({ ok: false, error: '选中文字所在的节点已不存在' }); return; }
    const plain = runsToPlain(getNodeRuns(node));
    const start = Number(msg.start), end = Number(msg.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || start < 0 || end > plain.length) {
      reply({ ok: false, error: `源窗口（${selfWindowLabel()}）选中的文字范围已失效，请重新选中文字` });
      return;
    }
    const nowText = plain.slice(start, end).replace(/\s+/g, ' ').trim();
    if (msg.text && nowText !== String(msg.text).replace(/\s+/g, ' ').trim()) {
      reply({ ok: false, error: `源窗口（${selfWindowLabel()}）选中的文字已被修改，请重新选中文字` });
      return;
    }
    const res = await addInlineLink({ nodeId: msg.fromNodeId, start, end }, { mapId: msg.toMapId, nodeId: msg.toNodeId, topic: msg.topic || '' });
    reply(res || { ok: false, error: '建链失败' });
  } catch (err) {
    reply({ ok: false, error: err?.message || String(err) });
  }
}

async function executeLinkAction(action) {
  if (!action) return { ok: false, error: '没有可建立的链接' };
  linkUiToastGuardUntil = Date.now() + 3000;
  if (action.otherClientId) writeLastLinkTarget(action.otherClientId);
  if (action.kind === 'node') {
    if (!state.currentMapId || action.fromMapId !== state.currentMapId) return { ok: false, error: '当前窗口的图谱已变化，请重试' };
    const res = await addLink(action.fromNodeId, { mapId: action.toMapId, nodeId: action.toNodeId, topic: action.topic || '' }, { silent: true });
    if (res?.ok) toast(`已建立链接：${action.sentence}` + (res.created === false ? '（之前已存在）' : ''), 4200);
    else toast('建链失败：' + (res?.error || '未知错误'), 3400);
    return res;
  }
  if (action.selfIsSource) {
    const res = await addInlineLink({ nodeId: action.fromNodeId, start: action.start, end: action.end }, { mapId: action.toMapId, nodeId: action.toNodeId, topic: action.topic || '' });
    if (res?.ok) toast(`已建立链接：${action.sentence}` + (res.created === false ? '（之前已存在）' : ''), 4200);
    else toast('建链失败：' + (res?.error || '未知错误'), 3400);
    return res;
  }
  const res = await requestRemoteInlineLink(action.sourceWin.clientId, {
    fromMapId: action.fromMapId, fromNodeId: action.fromNodeId, start: action.start, end: action.end, text: action.text || '',
    toMapId: action.toMapId, toNodeId: action.toNodeId, topic: action.topic || '',
  });
  if (res?.ok) {
    toast(`已建立链接：${action.sentence}` + (res.created === false ? '（之前已存在）' : ''), 4200);
    try { await refreshCurrentLinksFromServer(); } catch { /* ignore */ }
    if (state.selectedNodeId) { try { applyHyperLinks(state.selectedNodeId); } catch { /* ignore */ } }
    try { renderInspector(); } catch { /* ignore */ }
  } else {
    toast('建链失败：' + (res?.error || '未知错误'), 3400);
  }
  return res;
}

let linkConfirmCleanup = null;
let linkConfirmState = null;
let linkUiToastGuardUntil = 0; // 建链后短时间内不让「另一个窗口修改已同步」覆盖「已建立链接：A 的文字 → B 的节点」的明确提示
function closeLinkConfirmModal() {
  if (linkConfirmCleanup) { try { linkConfirmCleanup(); } catch { /* ignore */ } linkConfirmCleanup = null; }
  const m = document.getElementById('linkConfirmModal');
  if (m) m.remove();
  linkConfirmState = null;
}
function linkWinCard(info, { self = false } = {}) {
  const card = make('div', 'lc-card' + (self ? ' self' : '') + (info.role === 'embed' ? ' is-embed' : ''));
  card.dataset.clientId = info.clientId || '';
  const head = make('div', 'lc-card-head');
  head.appendChild(make('span', 'lc-letter', info.role === 'embed' ? '板' : (info.letter || '·')));
  head.appendChild(make('span', 'lc-win-name', info.label + (self ? '（当前窗口）' : '')));
  head.appendChild(make('span', 'lc-file', info.mapTitle ? `《${shortTopic(info.mapTitle, 16)}》` : '未打开图谱'));
  card.appendChild(head);
  const ts = info.textSel;
  if (ts && ts.text) {
    const line = make('div', 'lc-line is-text');
    line.appendChild(make('span', 'lc-k', '选中文字'));
    const host = linkNodeTopicOf(info);
    line.appendChild(document.createTextNode(`「${shortLinkText(ts.text, 38)}」` + (host ? `（在节点「${shortTopic(host, 14)}」里）` : '')));
    card.appendChild(line);
  }
  if (info.nodeId) {
    const line = make('div', 'lc-line');
    line.appendChild(make('span', 'lc-k', '选中节点'));
    line.appendChild(document.createTextNode(`「${linkNodeTopicOf(info) ? shortTopic(linkNodeTopicOf(info), 24) : '（空主题节点）'}」`));
    card.appendChild(line);
  }
  if (!(ts && ts.text) && !info.nodeId) card.appendChild(make('div', 'lc-line is-empty', '还没有选中节点或文字'));
  return card;
}
function openLinkConfirmModal(self, peersAll, preferredClientId) {
  closeLinkConfirmModal();
  let targetId = preferredClientId || peersAll[0]?.clientId || '';
  const modal = make('div', 'modal');
  modal.id = 'linkConfirmModal';
  const box = make('div', 'modal-box lc-box');
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-label', '确认链接的源与目标');
  modal.appendChild(box);
  document.body.appendChild(modal);
  const render = () => {
    const peer = peersAll.find((p) => p.clientId === targetId) || null;
    const actions = peer ? linkActionsBetween(self, peer) : [];
    box.innerHTML = '';
    const head = make('div', 'modal-head');
    head.appendChild(make('span', 'lc-title', '建立链接：确认「谁 → 谁」'));
    const closeBtn = make('button', 'icon-btn', '×');
    closeBtn.type = 'button'; closeBtn.title = '关闭（Esc）';
    closeBtn.addEventListener('click', closeLinkConfirmModal);
    head.appendChild(closeBtn);
    box.appendChild(head);
    box.appendChild(make('div', 'lc-sub', '下面写明了是哪一边的什么内容，链接到哪一边的什么内容。点一行就是它——不再自动猜「其它窗口」或「宿主窗口」。'));
    if (peersAll.length > 1) {
      const chips = make('div', 'lc-win-chips');
      chips.appendChild(make('span', 'lc-chips-k', '对方窗口：'));
      for (const p of peersAll) {
        const chip = make('button', 'lc-win-chip' + (p.clientId === targetId ? ' active' : ''), p.label);
        chip.type = 'button';
        chip.dataset.peerId = p.clientId;
        chip.dataset.peerLetter = p.letter || '';
        const prim = linkPrimaryOf(p);
        chip.title = `${p.label} ·《${p.mapTitle || '未打开图谱'}》` + (prim ? '' : '（还没有选中节点或文字）');
        chip.disabled = !prim;
        chip.addEventListener('click', () => { targetId = p.clientId; render(); });
        chips.appendChild(chip);
      }
      box.appendChild(chips);
    }
    const cards = make('div', 'lc-cards');
    cards.appendChild(linkWinCard(self, { self: true }));
    cards.appendChild(make('div', 'lc-arrow', '↔'));
    if (peer) cards.appendChild(linkWinCard(peer, { self: false }));
    box.appendChild(cards);
    const acts = make('div', 'lc-actions');
    if (!actions.length) {
      acts.appendChild(make('div', 'lc-empty', peer
        ? `「${peer.label}」还没有可用的选中内容：先在 ${peer.label} 选中节点或文字（切回本窗口后选区也会保留）。`
        : '请选择一个对方窗口。'));
    } else {
      acts.appendChild(make('div', 'lc-actions-title', actions.length > 1 ? `有 ${actions.length} 种建链方式，点选你要的那一种：` : '将建立这条链接：'));
      actions.forEach((a, idx) => {
        const btn = make('button', 'lc-action' + (idx === 0 ? ' primary' : ''));
        btn.type = 'button';
        btn.dataset.actionIdx = String(idx);
        btn.dataset.actionKind = a.kind;
        btn.appendChild(make('span', 'lc-type' + (a.kind === 'inline' ? ' is-inline' : ''), a.typeLabel));
        btn.appendChild(make('span', 'lc-sentence', a.sentence));
        btn.appendChild(make('span', 'lc-go', '建立链接'));
        btn.addEventListener('click', async () => {
          closeLinkConfirmModal();
          await executeLinkAction(a);
        });
        acts.appendChild(btn);
      });
    }
    box.appendChild(acts);
    const foot = make('div', 'lc-foot');
    foot.appendChild(make('div', 'lc-hint', 'Enter = 建立默认选中的那一条 · Esc = 取消。行内链接加在文字上（双向写入）；节点链接是节点 ↔ 节点双向。'));
    const cancel = make('button', 'btn', '取消');
    cancel.type = 'button';
    cancel.addEventListener('click', closeLinkConfirmModal);
    foot.appendChild(cancel);
    box.appendChild(foot);
    linkConfirmState = { self, peersAll, targetId, actions };
  };
  render();
  const onKey = (e) => {
    if (!document.getElementById('linkConfirmModal')) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeLinkConfirmModal(); return; }
    if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const ae = document.activeElement;
      if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.tagName === 'SELECT')) return;
      const primary = box.querySelector('.lc-action.primary') || box.querySelector('.lc-action');
      if (primary) { e.preventDefault(); e.stopPropagation(); primary.click(); }
    }
  };
  document.addEventListener('keydown', onKey, true);
  linkConfirmCleanup = () => document.removeEventListener('keydown', onKey, true);
  modal.addEventListener('pointerdown', (e) => { if (e.target === modal) closeLinkConfirmModal(); });
  setTimeout(() => {
    try { (box.querySelector('.lc-action.primary') || box.querySelector('.lc-win-chip:not(:disabled)'))?.focus(); } catch { /* ignore */ }
  }, 30);
}

/** 链到窗口主入口：参考窗默认主窗 A；▾ 选指定窗口；单一可能直接建，多种可能弹确认条 */
async function openLinkToWindowFlow(opts = {}) {
  if (!state.currentMapId) { toast('先在当前窗口打开一张知识图谱', 2600); return; }
  const self = selfWindowInfo();
  if (!linkPrimaryOf(self)) { toast('当前窗口还没有选中节点或文字：先选中要链接的内容（在另一窗口也选好对方的内容），再回来点「链到窗口」', 3200); return; }
  const peersAll = await getPeerWindowInfos({ refresh: true });
  if (!peersAll.length) { toast('没有其它窗口可链：先用「窗口 ▾ → 参考窗」或 Shift+单击打开另一个窗口', 3200); return; }
  const runOrConfirm = async (peer, actions) => {
    if (!actions.length) {
      toast(`「${peer.label}」还没有可用的选中内容：先在「${peer.label}」选中节点或文字（切回本窗口后选区也不会丢），再回来建链`, 3800);
      return;
    }
    if (actions.length === 1) { await executeLinkAction(actions[0]); return; }
    openLinkConfirmModal(self, peersAll, peer.clientId);
  };
  if (opts.targetClientId) {
    const target = peersAll.find((p) => p.clientId === opts.targetClientId);
    if (!target) { toast('目标窗口已关闭，请重新选择', 2800); return; }
    await runOrConfirm(target, linkActionsBetween(self, target));
    return;
  }
  const withContent = peersAll.filter((p) => linkPrimaryOf(p));
  let defPeer = null;
  if (isSwapRole() && IS_REF) {
    defPeer = peersAll.find((p) => p.role === 'main') || null; // 参考窗默认链到主窗口 A
  } else {
    const lastId = readLastLinkTarget();
    defPeer = peersAll.find((p) => p.clientId === lastId) || (peersAll.length === 1 ? peersAll[0] : null);
    if (!defPeer) {
      const sorted = [...withContent].sort((a, b) => (Number(b.selAt) || 0) - (Number(a.selAt) || 0));
      defPeer = sorted[0] || null;
    }
  }
  if (defPeer) {
    const actions = linkActionsBetween(self, defPeer);
    if (actions.length) { await runOrConfirm(defPeer, actions); return; }
  }
  const candidates = [];
  for (const p of withContent) for (const a of linkActionsBetween(self, p)) candidates.push(a);
  if (!candidates.length) {
    const labels = peersAll.map((p) => p.label).join('、');
    toast(peersAll.length === 1
      ? `「${peersAll[0].label}」还没有选中节点或文字：先在「${peersAll[0].label}」选中要链接的内容，再回来点「链到窗口」`
      : `其它窗口（${labels}）都还没有选中节点或文字：先在任一窗口选中内容，再回来建链`, 4200);
    return;
  }
  if (candidates.length === 1) { await executeLinkAction(candidates[0]); return; }
  openLinkConfirmModal(self, peersAll, candidates[0].otherClientId || withContent[0].clientId);
}

let linkWinMenuEl = null;
function closeLinkWinMenu() {
  if (linkWinMenuEl) { try { linkWinMenuEl.remove(); } catch { /* ignore */ } linkWinMenuEl = null; }
}
async function openLinkWinMenu() {
  if (linkWinMenuEl) { closeLinkWinMenu(); return; }
  const self = selfWindowInfo();
  const peersAll = await getPeerWindowInfos({ refresh: true });
  closeLinkWinMenu();
  const menu = make('div', 'dock-menu file-menu link-win-menu');
  menu.id = 'linkWinMenu';
  menu.appendChild(make('div', 'dm-label', `链到哪个窗口？（当前：${self.label}）`));
  if (!peersAll.length) {
    menu.appendChild(make('div', 'lw-head', '暂时没有其它窗口。先用「窗口 ▾ → 参考窗」或 Shift+单击链接打开一个参考窗口。'));
  } else {
    menu.appendChild(make('div', 'lw-head', '选一个窗口：只有一种链接方式时直接建立并提示；有多种时再弹确认条写明谁→谁。'));
    for (const p of peersAll) {
      const row = make('button', 'fm-row' + (p.role === 'main' ? ' is-main' : ''));
      row.type = 'button';
      row.dataset.peerId = p.clientId;
      row.dataset.peerLetter = p.letter || '';
      const ico = make('span', 'fm-ico');
      ico.appendChild(wi(p.role === 'main' ? 'home' : 'window', 'no-mr'));
      row.appendChild(ico);
      const txt = make('span', 'fm-txt');
      txt.appendChild(make('span', 'fm-label', p.label));
      const prim = linkPrimaryOf(p);
      let meta = '还没有选中节点或文字';
      if (prim?.kind === 'text') meta = `选中文字「${shortLinkText(prim.text, 22)}」`;
      else if (prim?.kind === 'node') meta = `选中节点「${linkNodeTopicOf(p) ? shortTopic(linkNodeTopicOf(p), 18) : '（空主题节点）'}」`;
      txt.appendChild(make('span', 'lw-meta', `${p.mapTitle ? '《' + shortTopic(p.mapTitle, 14) + '》 · ' : ''}${meta}`));
      row.appendChild(txt);
      row.appendChild(make('span', 'lw-tag', p.role === 'main' ? '主窗口' : (p.role === 'embed' ? '窗格' : '参考窗')));
      row.addEventListener('click', (e) => {
        e.stopPropagation();
        closeLinkWinMenu();
        openLinkToWindowFlow({ targetClientId: p.clientId }).catch((err) => toast('建链失败：' + (err?.message || err), 3200));
      });
      menu.appendChild(row);
    }
  }
  document.body.appendChild(menu);
  const anchor = els.btnRefLinkPick || els.btnRefLinkHost;
  const r = anchor?.getBoundingClientRect?.() || { left: 200, bottom: 100 };
  const mw = menu.offsetWidth || 360;
  const mh = menu.offsetHeight || 200;
  menu.style.left = Math.max(8, Math.min(r.left - 100, window.innerWidth - mw - 8)) + 'px';
  menu.style.top = Math.min(r.bottom + 6, window.innerHeight - mh - 8) + 'px';
  linkWinMenuEl = menu;
  const onDoc = (ev) => {
    if (!linkWinMenuEl) { document.removeEventListener('pointerdown', onDoc, true); return; }
    const t = ev.target instanceof Element ? ev.target : null;
    if (linkWinMenuEl.contains(t) || t?.closest?.('#btnRefLinkPick')) return;
    closeLinkWinMenu();
    document.removeEventListener('pointerdown', onDoc, true);
  };
  const onKey = (ev) => { if (ev.key === 'Escape') { ev.stopPropagation(); closeLinkWinMenu(); } };
  setTimeout(() => document.addEventListener('pointerdown', onDoc, true), 0);
  document.addEventListener('keydown', onKey, true);
  menu.__cleanup = () => document.removeEventListener('keydown', onKey, true);
}

/** 其它窗口当前选中的节点（右键文字菜单「链接到 X 窗口」用；排序按最近选中） */
function peerLinkTargets() {
  return peerWindowInfosSync()
    .filter((p) => p.mapId && p.nodeId)
    .map((p) => ({ ...p, topic: p.nodeTopic || '', label: p.label }))
    .sort((a, b) => (Number(b.selAt) || 0) - (Number(a.selAt) || 0));
}

function peerTargetsForNode(nodeId) {
  const mapId = state.currentMapId;
  return peerLinkTargets().filter((t) => !(t.mapId === mapId && t.nodeId === nodeId));
}

function swapReqId() {
  swapReqSeq += 1;
  return 'swap-' + Date.now().toString(36) + '-' + swapReqSeq.toString(36) + '-' + CLIENT_ID.slice(0, 6);
}

/** 询问其它窗口当前显示（兜底路径）：收集主窗口 / 参考窗口的回应（等待一小段时间后返回） */
function collectSwapPeers(waitMs = SWAP_QUERY_WAIT) {
  if (!windowChannel || !isSwapRole()) return Promise.resolve([]);
  const reqId = swapReqId();
  return new Promise((resolve) => {
    const entry = { list: new Map(), timer: 0, finished: false };
    const finish = () => {
      if (entry.finished) return;
      entry.finished = true;
      clearTimeout(entry.timer);
      swapQueries.delete(reqId);
      resolve([...entry.list.values()]);
    };
    entry.timer = setTimeout(finish, waitMs);
    swapQueries.set(reqId, entry);
    try { windowChannel.postMessage({ type: 'swap-query', reqId, source: CLIENT_ID }); } catch { finish(); }
  });
}

/** 把一个窗口的显示状态应用到当前窗口：换到对应图谱并选中 / 聚焦同一个节点 */
async function applySwappedView(view) {
  if (!view?.mapId) return false;
  const nodeId = view.nodeId || null;
  if (view.mapId === state.currentMapId) {
    state.lastFocus = null;
    if (nodeId) {
      const el = findNodeElement(nodeId);
      if (el?.nodeObj) {
        state.selectedNodeId = nodeId;
        try { mind?.selectNode(el); } catch { /* ignore */ }
        focusNodeElement(el, { silent: true });
        renderInspector();
      } else {
        showInspectorEmpty();
      }
    }
    broadcastSwapView();
    return true;
  }
  await openMap(view.mapId, { nodeId, pushHistory: false, focus: Boolean(nodeId), syncLibFolder: true });
  broadcastSwapView();
  return true;
}

async function swapWithPeer(peer) {
  if (!windowChannel || !peer?.clientId) return false;
  const mine = currentViewState();
  const theirs = peer.view || {};
  if (!theirs.mapId) { toast('对方窗口还没有打开图谱，无法交换显示', 2800); return false; }
  const reqId = swapReqId();
  try {
    windowChannel.postMessage({ type: 'swap-apply', reqId, target: peer.clientId, fromLabel: selfWindowLabel(), view: mine });
  } catch { /* ignore */ }
  // 立刻把对方在注册表里的视图更新成「它马上就会换成的这份」（防连续点击 / 双击时仍读到旧视图）
  if (swapPeers.has(peer.clientId)) swapPeers.set(peer.clientId, { ...peer, view: mine, lastSeen: Date.now() });
  try {
    await applySwappedView(theirs);
    toast(`已和「${peerDisplayName(peer)}」交换显示：${theirs.mapTitle || '已切换'}`, 2600);
    return true;
  } catch (err) {
    toast('交换显示失败：' + (err?.message || err), 3200);
    return false;
  }
}

function closeSwapChooser() {
  els.swapModal?.classList.add('hidden');
  if (els.swapList) els.swapList.innerHTML = '';
}

function openSwapChooser(candidates) {
  if (!els.swapModal || !els.swapList) return;
  els.swapList.innerHTML = '';
  candidates.forEach((peer, idx) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'swap-item';
    btn.dataset.peerId = peer.clientId;
    btn.dataset.role = peer.role || 'ref';
    const ico = make('span', 'si-icon');
    ico.appendChild(wi(peer.role === 'main' ? 'home' : 'window'));
    const main = make('span', 'si-main');
    const label = peerDisplayName(peer, idx);
    main.appendChild(make('div', 'si-name', `${label} ·《${peer.view?.mapTitle || '未打开图谱'}》`));
    main.appendChild(make('div', 'si-meta', peer.view?.nodeTopic ? `当前节点：${peer.view.nodeTopic}` : '未选中节点'));
    const go = make('span', 'si-go', '交换显示');
    btn.append(ico, main, go);
    btn.addEventListener('click', () => {
      closeSwapChooser();
      swapWithPeer(peer).catch(() => {});
    });
    els.swapList.appendChild(btn);
  });
  els.swapModal.classList.remove('hidden');
}

let swapBusy = false; // 本窗口正在交换显示：期间的点击排队一次，等当前交换完成后再换回去（防双击用旧视图连发）
let swapPendingClick = false;
let swapRemoteChain = Promise.resolve(); // 其它窗口发来的交换请求串行应用

/** 点击顶部「切换窗口」：查询其它窗口；只有一个直接交换，多个弹出选择 */
async function requestSwapWindow() {
  if (!isSwapRole() || !windowChannel) { toast('当前窗口不支持切换显示', 2600); return; }
  if (!state.currentMapId) { toast('当前窗口还没打开图谱，无法交换显示', 2600); return; }
  if (swapBusy) { swapPendingClick = true; return; }
  swapBusy = true;
  try {
    // 先用实时注册表（各窗口一有变化就广播当前图谱 / 选中节点）→ 点击立即交换，不等询问超时；注册表为空才兜底询问
    let all = liveSwapPeers();
    if (!all.length) all = await collectSwapPeers();
    // 主窗口点了切换：只找参考窗口（主窗口只有一个）；参考窗里点：可换主窗口或其它参考窗口
    const peers = all
      .filter((p) => p.clientId && p.clientId !== CLIENT_ID && p.view?.mapId)
      .filter((p) => (IS_REF ? (p.role === 'main' || p.role === 'ref') : p.role === 'ref'));
    sortPeersByWindow(peers);
    if (!peers.length) {
      toast(IS_REF ? '没有可交换的主窗口或参考窗口' : '当前没有打开的参考窗口：先在「窗口 ▾」里新开一个参考窗口，再点「切换窗口」交换显示', 3600);
      return;
    }
    if (peers.length === 1) { await swapWithPeer(peers[0]); return; }
    openSwapChooser(peers);
  } finally {
    swapBusy = false;
    if (swapPendingClick) {
      swapPendingClick = false;
      requestSwapWindow().catch(() => {});
    }
  }
}

// ---------------- 右键「在指定窗口显示」：把节点送到某个参考窗口，主窗口不跳转 ----------------
function sendOpenNodeToWindow(clientId, mapId, nodeId, { noFocus = true } = {}) {
  return new Promise((resolve) => {
    if (!windowChannel || !clientId) { resolve({ ok: false, error: '窗口不可用' }); return; }
    const reqId = 'open-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
    let done = false;
    const finish = (res) => {
      if (done) return;
      done = true;
      windowChannel.removeEventListener('message', onMsg);
      clearTimeout(timer);
      resolve(res);
    };
    const onMsg = (ev) => {
      const m = ev?.data;
      if (m && m.type === 'open-node-result' && m.reqId === reqId) finish({ ok: Boolean(m.ok), error: m.error || '' });
    };
    windowChannel.addEventListener('message', onMsg);
    const timer = setTimeout(() => finish({ ok: false, error: '目标窗口没有响应（可能已关闭）' }), 2500);
    try {
      windowChannel.postMessage({ type: 'open-node-command', reqId, target: clientId, mapId, nodeId, noFocus });
    } catch (err) {
      finish({ ok: false, error: err?.message || '消息发送失败' });
    }
  });
}

function closeRefPickModal() {
  els.refPickModal?.classList.add('hidden');
  if (els.refPickList) els.refPickList.innerHTML = '';
  pendingRefPick = null;
}

let pendingRefPick = null;
function openRefPickModal(peers, mapId, nodeId, topic) {
  if (!els.refPickModal || !els.refPickList) return;
  pendingRefPick = { mapId, nodeId };
  els.refPickList.innerHTML = '';
  peers.forEach((peer, idx) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'swap-item';
    btn.dataset.peerId = peer.clientId;
    btn.dataset.letter = peer.letter || '';
    const ico = make('span', 'si-icon');
    ico.appendChild(wi(peer.role === 'main' ? 'home' : 'window'));
    const label = peer.label || peerDisplayName(peer, idx);
    const main = make('span', 'si-main');
    main.appendChild(make('div', 'si-name', `${label} ·《${peer.mapTitle || '未打开图谱'}》`));
    const meta = [];
    if (peer.nodeTopic) meta.push(`当前节点：${peer.nodeTopic}`);
    if (peer.textSel?.text) meta.push(`保留文字：「${shortLinkText(peer.textSel.text, 16)}」`);
    main.appendChild(make('div', 'si-meta', meta.length ? meta.join(' · ') : '当前未选中节点'));
    const go = make('span', 'si-go', '在这里显示');
    btn.append(ico, main, go);
    btn.addEventListener('click', async () => {
      closeRefPickModal();
      const res = await sendOpenNodeToWindow(peer.clientId, mapId, nodeId);
      if (res.ok) toast(`已在「${label}」显示：${shortTopic(topic, 18)}`, 2400);
      else toast(`「${label}」打开失败：` + (res.error || '窗口可能已关闭'), 3200);
    });
    els.refPickList.appendChild(btn);
  });
  els.refPickModal.classList.remove('hidden');
}

// 统一的「在指定窗口显示」：可送到任何其它顶层窗口（A 主窗口 + B/C… 参考窗口 / 参考板窗格），当前窗口不跳转；
// 只有一个其它窗口就直接送；有多个时弹出带字母的窗口列表；一个都没有（主窗口且没开参考窗）才新开参考窗口。
async function showTargetInRefWindow(mapId, nodeId, topicHint = '') {
  if (!mapId || !nodeId) return;
  let topic = String(topicHint || '').trim();
  if (!topic && mapId === state.currentMapId) topic = findNodeElement(nodeId)?.nodeObj?.topic || '';
  if (!topic) topic = state.maps?.find?.((m) => m.id === mapId)?.title || '';
  const fallback = topic || '目标节点';
  const peers = await getPeerWindowInfos({ refresh: true });
  if (!peers.length) {
    // 没有任何其它窗口（主窗口且没开参考窗）：新开一个参考窗口来显示
    const win = openRefWindow({ mapId, nodeId });
    if (win) toast('没有其它窗口可显示，已新开参考窗口：' + shortTopic(fallback, 18), 2600);
    return;
  }
  if (peers.length === 1) {
    const peer = peers[0];
    const res = await sendOpenNodeToWindow(peer.clientId, mapId, nodeId);
    if (res.ok) toast(`已在「${peer.label}」显示：${shortTopic(fallback, 18)}`, 2400);
    else toast(`「${peer.label}」打开失败：` + (res.error || '窗口可能已关闭'), 3200);
    return;
  }
  openRefPickModal(peers, mapId, nodeId, fallback);
}

async function showNodeInRefWindow(nodeId) {
  const mapId = state.currentMapId;
  if (!mapId || !nodeId) return;
  const topic = findNodeElement(nodeId)?.nodeObj?.topic || '';
  return showTargetInRefWindow(mapId, nodeId, topic);
}

// ---------------- 复制链接 / 引用（节点右键、链接行右键、搜索结果右键、行内链接右键共用） ----------------
function mapTitleOf(mapId) {
  return state.maps?.find?.((m) => m.id === mapId)?.title || '';
}
async function copyNodeLink(mapId, nodeId, { topic = '', mapTitle = '', quote = false } = {}) {
  if (!mapId || !nodeId) return false;
  const title = String(mapTitle || mapTitleOf(mapId) || '（未知文件）');
  const cleanTopic = String(topic || '').replace(/\s+/g, ' ').trim() || '（空主题）';
  const text = quote ? `「${cleanTopic}」 · ${title}` : `mindlink://${mapId}:${nodeId}`;
  const ok = await copyText(text);
  toast(ok
    ? (quote ? '已复制引用：' + text.slice(0, 52) + (text.length > 52 ? '…' : '') : '已复制链接地址（选中节点按 Ctrl+V 即可粘贴成行内链接）')
    : '复制失败：剪贴板不可用', 2600);
  return ok;
}
/** 粘贴的内链地址：整段只有 mindlink://图谱:节点 才算 */
function parseWeaveInlineLink(text) {
  const m = /^mindlink:\/\/([^:\s]+):(\S+)$/.exec(String(text || '').trim());
  if (!m) return null;
  return { mapId: m[1], nodeId: m[2] };
}
/** 粘贴一枚 Weave 内链到节点文字：在正文末尾追加一段行内链接（文字 = 目标标题）+ 双向链接条目 */
async function pasteInlineLinkToNode(linkMapId, linkNodeId, nodeIdIn = '') {
  const nodeId = nodeIdIn || state.editingNodeId || state.selectedNodeId;
  if (!state.currentMapId || !nodeId) { toast('先选中要粘贴链接的节点', 2400); return false; }
  if (linkMapId === state.currentMapId && linkNodeId === nodeId) { toast('不能把节点链接到它自己', 2200); return false; }
  const el = findNodeElement(nodeId);
  if (!el?.nodeObj) { toast('要粘贴到的节点不在当前画布（可能在折叠分支里）：先展开它再粘贴', 2800); return false; }
  let title = '';
  if (linkMapId === state.currentMapId) title = String(findNodeElement(linkNodeId)?.nodeObj?.topic || '').trim();
  if (!title) {
    try {
      const pv = await api(`/api/node-preview?mapId=${encodeURIComponent(linkMapId)}&nodeId=${encodeURIComponent(linkNodeId)}`);
      if (pv?.exists === false) { toast('链接目标已不存在（可能已被删除）', 2600); return false; }
      title = String(pv?.topic || '').trim();
    } catch { /* ignore */ }
  }
  title = (title.split(/\r?\n/).map((x) => x.trim()).find(Boolean) || '跳转链接').slice(0, 40);
  const href = `mindlink://${linkMapId}:${linkNodeId}`;
  const node = el.nodeObj;
  const runs = getNodeRuns(node).map((r) => ({ ...r }));
  if (runs.length && !/\s$/.test(String(runs[runs.length - 1].t || ''))) runs.push({ t: ' ' });
  runs.push({ t: title, l: href });
  // 富文本 plain 必须与节点 topic 一致（否则节点增强会把新追加的行内链接按旧 topic 裁掉）：先同步文字
  node.topic = runs.map((r) => String(r.t ?? '')).join('');
  commitRich(nodeId, runs, { restoreSelection: false });
  try { await saveNow(); } catch { /* ignore */ }
  try {
    await api('/api/links', jsonOptions('POST', { from: { mapId: state.currentMapId, nodeId }, to: { mapId: linkMapId, nodeId: linkNodeId } }));
    await refreshCurrentLinksFromServer();
  } catch { /* 链接条目失败也保留行内链接 */ }
  applyHyperLinks(nodeId);
  scheduleApply();
  renderInspector();
  toast(`已粘贴为行内链接：${title}`, 2400);
  return true;
}

// ---------------- 链接目标悬停预览卡（约 0.5 秒出现：标题 / 所在文件 / 备注摘录 / 首图；只展示原文不摘要） ----------------
const NODE_PREVIEW_DELAY = 500;
let nodePreviewCardEl = null;
let nodePreviewTimer = 0;
let nodePreviewSeq = 0;
let nodePreviewAnchor = null;
function ensureNodePreviewCard() {
  if (nodePreviewCardEl) return nodePreviewCardEl;
  const card = make('div', 'np-card hidden');
  card.id = 'nodePreviewCard';
  card.setAttribute('role', 'tooltip');
  document.body.appendChild(card);
  nodePreviewCardEl = card;
  return card;
}
function hideNodePreview() {
  clearTimeout(nodePreviewTimer);
  nodePreviewSeq += 1;
  nodePreviewAnchor = null;
  nodePreviewCardEl?.classList.add('hidden');
}
function previewTargetOf(e) {
  const t = e.target instanceof Element ? e.target : null;
  if (!t) return null;
  if (t.closest('#nodePreviewCard')) return null;
  const il = t.closest('.ml-ilink[data-ml-link]');
  if (il) {
    const href = il.dataset.mlLink || '';
    if (!href.startsWith('mindlink://')) return null;
    const raw = href.slice('mindlink://'.length);
    const sep = raw.indexOf(':');
    if (sep <= 0) return null;
    return { mapId: raw.slice(0, sep), nodeId: raw.slice(sep + 1), anchor: il };
  }
  const badge = t.closest('.ml-link-badge');
  if (badge) {
    const tpc = badge.closest('.me-tpc');
    const nid = tpc?.nodeObj?.id;
    if (!nid) return null;
    const first = getNodeMenuLinks(nid, tpc.nodeObj).find((l) => l.type === 'node' && l.exists !== false);
    if (!first) return null;
    return { mapId: first.mapId, nodeId: first.nodeId, anchor: badge };
  }
  const row = t.closest('.link-row');
  if (row && row.dataset.mapId && row.dataset.nodeId) return { mapId: row.dataset.mapId, nodeId: row.dataset.nodeId, anchor: row };
  const hit = t.closest('.search-item');
  if (hit && !hit.classList.contains('search-empty') && hit.dataset.mapId && hit.dataset.nodeId) {
    return { mapId: hit.dataset.mapId, nodeId: hit.dataset.nodeId, anchor: hit };
  }
  return null;
}
function positionNodePreview(anchor) {
  const card = nodePreviewCardEl;
  if (!card || !anchor) return;
  const r = anchor.getBoundingClientRect();
  const cw = card.offsetWidth || 300;
  const ch = card.offsetHeight || 120;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const left = Math.min(Math.max(8, r.left), vw - cw - 8);
  let top = r.bottom + 8;
  if (top + ch > vh - 8) top = r.top - ch - 8;
  if (top < 8) top = Math.max(8, Math.min(vh - ch - 8, r.bottom + 8));
  card.style.left = Math.round(left) + 'px';
  card.style.top = Math.round(top) + 'px';
}
function renderNodePreview(card, pv) {
  card.innerHTML = '';
  if (!pv || pv.exists === false) {
    card.appendChild(make('div', 'np-title', '目标已不存在'));
    card.appendChild(make('div', 'np-note', pv?.error || '这个节点可能已被删除'));
    return;
  }
  card.appendChild(make('div', 'np-title', String(pv.topic || '（空主题）')));
  const fileRow = make('div', 'np-file');
  fileRow.appendChild(wi('folder', 'no-mr'));
  fileRow.appendChild(make('span', '', ` ${pv.mapTitle || '（未知文件）'}${pv.mapFolder ? ' · ' + pv.mapFolder : ''}`));
  card.appendChild(fileRow);
  if (pv.image) {
    const img = document.createElement('img');
    img.className = 'np-img';
    img.src = pv.image;
    img.alt = '';
    img.loading = 'lazy';
    card.appendChild(img);
  }
  if (pv.note) card.appendChild(make('div', 'np-note', pv.note));
  if (Array.isArray(pv.tags) && pv.tags.length) {
    const tags = make('div', 'np-tags');
    for (const tag of pv.tags.slice(0, 5)) tags.appendChild(make('span', 'np-tag', '#' + tag));
    card.appendChild(tags);
  }
  const metaParts = [];
  if (pv.childCount) metaParts.push(`子节点 ${pv.childCount}`);
  if (pv.mediaCount) metaParts.push(`附件 ${pv.mediaCount}`);
  if (pv.marked) metaParts.push(`标记：${String(pv.marked).slice(0, 12)}`);
  metaParts.push('单击跳转 · Shift 新窗 · Alt 指定窗口');
  card.appendChild(make('div', 'np-foot', metaParts.join(' · ')));
}
async function showNodePreview(anchor, mapId, nodeId) {
  const seq = ++nodePreviewSeq;
  const card = ensureNodePreviewCard();
  let pv = null;
  try { pv = await api(`/api/node-preview?mapId=${encodeURIComponent(mapId)}&nodeId=${encodeURIComponent(nodeId)}`); } catch { pv = null; }
  if (seq !== nodePreviewSeq || nodePreviewAnchor !== anchor) return;
  if (!anchor.isConnected) return;
  renderNodePreview(card, pv);
  if (seq !== nodePreviewSeq || nodePreviewAnchor !== anchor) return;
  card.classList.remove('hidden');
  positionNodePreview(anchor);
}
function setupNodePreviewHover() {
  if (typeof document === 'undefined') return;
  document.addEventListener('mouseover', (e) => {
    const tgt = previewTargetOf(e);
    if (!tgt) return;
    if (nodePreviewAnchor === tgt.anchor) return;
    clearTimeout(nodePreviewTimer);
    nodePreviewSeq += 1;
    nodePreviewAnchor = tgt.anchor;
    nodePreviewCardEl?.classList.add('hidden');
    const anchor = tgt.anchor;
    const { mapId, nodeId } = tgt;
    nodePreviewTimer = setTimeout(() => { showNodePreview(anchor, mapId, nodeId).catch(() => {}); }, NODE_PREVIEW_DELAY);
  });
  document.addEventListener('mouseout', (e) => {
    if (!nodePreviewAnchor) return;
    const to = e.relatedTarget instanceof Element ? e.relatedTarget : null;
    if (to && (nodePreviewAnchor.contains(to) || to.closest('#nodePreviewCard'))) return;
    hideNodePreview();
  });
  document.addEventListener('mousedown', () => hideNodePreview(), true);
  document.addEventListener('wheel', () => hideNodePreview(), { passive: true, capture: true });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideNodePreview(); }, true);
  // 滚动：卡片已经显示时藏起来；卡片还没到点出现（如悬停前浏览器刚把元素滚进视口）则保留计时，到点按新位置显示
  document.addEventListener('scroll', () => {
    if (!nodePreviewAnchor) return;
    if (nodePreviewCardEl && !nodePreviewCardEl.classList.contains('hidden')) hideNodePreview();
  }, true);
}

// ---------------- 链接目标通用右键菜单（节点面板出链 / 反向链接 / 搜索结果）：在指定窗口显示 或 新参考窗打开 ----------------
let linkTargetMenuEl = null;
function closeLinkTargetMenu() {
  if (!linkTargetMenuEl) return;
  try { linkTargetMenuEl.__cleanup?.(); linkTargetMenuEl.remove(); } catch { /* ignore */ }
  linkTargetMenuEl = null;
}
function openLinkTargetMenu(target, x, y, { before = null } = {}) {
  closeLinkTargetMenu();
  const mapId = target?.mapId || '';
  const nodeId = target?.nodeId || '';
  if (!mapId || !nodeId) return;
  const topic = String(target.label || '').trim();
  const menu = make('div', 'img-menu link-target-menu');
  menu.id = 'linkTargetMenu';
  menu.appendChild(make('div', 'im-head', `跳转目标：${truncateText(topic || '节点', 20)}`));
  const addItem = (icon, text, title, fallbackIcon, fn) => {
    const b = make('button', 'im-item');
    b.type = 'button';
    setIconLabel(b, `${icon} ${text}`, fallbackIcon);
    b.title = title || text;
    b.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      closeLinkTargetMenu();
      if (typeof before === 'function') before();
      fn();
    });
    menu.appendChild(b);
    return b;
  };
  addItem('⇄', '在指定窗口显示（不跳转）', '送到已打开的参考窗口显示（有多个参考窗口时让你选择；没有就新开一个），当前窗口不跳转', 'swap', () => showTargetInRefWindow(mapId, nodeId, topic));
  addItem('🪟', '在新参考窗口打开', '新开一个完整参考窗口直达这个节点', 'window', () => openRefWindow({ mapId, nodeId }));
  addItem('🔗', '复制链接地址（Weave 内链）', '复制 mindlink://图谱:节点：选中节点按 Ctrl+V 直接粘贴成行内链接（或粘贴到正在编辑的文字里）', 'link', () => { copyNodeLink(mapId, nodeId, { topic, mapTitle: mapTitleOf(mapId) }); });
  addItem('📋', '复制引用（标题 · 文件名）', '复制「标题 · 文件名」纯文本引用', 'copy', () => { copyNodeLink(mapId, nodeId, { topic, mapTitle: mapTitleOf(mapId), quote: true }); });
  menu.appendChild(make('div', 'im-tip', '单击链接 = 当前窗口打开 · Shift+单击 = 新参考窗 · Alt+单击 = 指定窗口显示 · 右键可复制链接地址 / 引用'));
  document.body.appendChild(menu);
  menu.style.left = Math.max(8, Math.min(x, window.innerWidth - menu.offsetWidth - 8)) + 'px';
  menu.style.top = Math.max(8, Math.min(y, window.innerHeight - menu.offsetHeight - 8)) + 'px';
  linkTargetMenuEl = menu;
  const onDown = (e) => { if (linkTargetMenuEl && !linkTargetMenuEl.contains(e.target)) closeLinkTargetMenu(); };
  const onKey = (e) => { if (e.key === 'Escape' && linkTargetMenuEl) { e.stopPropagation(); closeLinkTargetMenu(); } };
  setTimeout(() => {
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey, true);
  }, 0);
  menu.__cleanup = () => {
    document.removeEventListener('pointerdown', onDown, true);
    document.removeEventListener('keydown', onKey, true);
  };
}

/** 清掉浏览器原生文字选区（Shift/Alt+单击链接类控件时，避免从旧光标处把整片节点一起选中） */
function clearNativeTextSelection() {
  try {
    const sel = window.getSelection?.();
    if (sel && sel.rangeCount) sel.removeAllRanges();
  } catch { /* ignore */ }
}

function setupSwapWindowUI() {
  startSwapPresence();
  els.btnSwapWin?.addEventListener('click', () => { requestSwapWindow().catch((err) => toast('切换显示失败：' + (err?.message || err), 3000)); });
  els.btnWinName?.addEventListener('click', () => { promptWindowName().catch(() => {}); });
  els.swapClose?.addEventListener('click', closeSwapChooser);
  els.swapCancel?.addEventListener('click', closeSwapChooser);
  els.swapModal?.addEventListener('click', (e) => { if (e.target === els.swapModal) closeSwapChooser(); });
  els.refPickClose?.addEventListener('click', closeRefPickModal);
  els.refPickCancel?.addEventListener('click', closeRefPickModal);
  els.refPickModal?.addEventListener('click', (e) => { if (e.target === els.refPickModal) closeRefPickModal(); });
  els.refPickNew?.addEventListener('click', () => {
    const info = pendingRefPick;
    closeRefPickModal();
    if (!info) return;
    const win = openRefWindow(info);
    if (win) toast('已新开参考窗口：' + shortTopic(state.title || '', 18), 2400);
  });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && els.refPickModal && !els.refPickModal.classList.contains('hidden')) {
      e.preventDefault();
      e.stopPropagation();
      closeRefPickModal();
      return;
    }
    if (e.key === 'Escape' && els.swapModal && !els.swapModal.classList.contains('hidden')) {
      e.preventDefault();
      e.stopPropagation();
      closeSwapChooser();
    }
  }, true);
}

// 链接点击：默认在当前窗口跳转；按住 Shift 点击 → 打开一个新的完整参考窗口（所有功能一致）
async function followNodeLink(mapId, nodeId, { newWindow = false } = {}) {  if (!mapId || !nodeId) return;
  if (newWindow) {
    openRefWindow({ mapId, nodeId });
    return;
  }
  await jumpTo(mapId, nodeId);
}

function getHostWindow() {
  try {
    if (window.parent !== window && window.parent.MindLinkHost) return window.parent;
  } catch { /* ignore */ }
  try {
    if (window.opener && window.opener.MindLinkHost) return window.opener;
  } catch { /* ignore */ }
  return null;
}

const SIDEBAR_W_KEY = 'mindlink.sidebarW';
const SIDEBAR_COLLAPSE_KEY = 'mindlink.sidebarCollapsed';

function syncEdgeToggles() {
  // 最左 / 最右边缘箭头：收起 ↔ 展开（不再占顶栏按钮）
  const set = (btn, collapsed, expandIcon, collapseIcon, expandTitle, collapseTitle, label) => {
    if (!btn) return;
    btn.textContent = '';
    btn.appendChild(wi(collapsed ? expandIcon : collapseIcon, 'no-mr'));
    btn.title = collapsed ? expandTitle : collapseTitle;
    btn.classList.toggle('is-collapsed', collapsed);
    btn.setAttribute('aria-expanded', String(!collapsed));
    btn.setAttribute('aria-label', label);
  };
  set(els.edgeSideToggle, state.sideCollapsed, 'chevron-right', 'chevron-left', '展开 Weave 库（左栏）', '收起 Weave 库（左栏）', '收起或展开 Weave 库');
  set(els.edgeInspToggle, state.inspCollapsed, 'chevron-left', 'chevron-right', '展开节点面板（右栏）', '收起节点面板（右栏）', '收起或展开节点面板');
}

function applySidebarCollapsed(collapsed, { persist = true } = {}) {
  state.sideCollapsed = Boolean(collapsed);
  document.body.classList.toggle('side-collapsed', state.sideCollapsed);
  syncEdgeToggles();
  if (persist) {
    try { localStorage.setItem(SIDEBAR_COLLAPSE_KEY, state.sideCollapsed ? '1' : '0'); } catch { /* ignore */ }
  }
}

function initSidebarWidth() {
  try {
    const saved = Number(localStorage.getItem(SIDEBAR_W_KEY));
    if (saved >= 160 && saved <= 460) {
      els.sidebar.style.width = Math.round(saved) + 'px';
      document.documentElement.style.setProperty('--sidebar-w', Math.round(saved) + 'px');
    }
  } catch { /* ignore */ }
}

const INSPECTOR_COLLAPSE_KEY = 'mindlink.inspectorCollapsed';
function applyInspectorCollapsed(collapsed, { persist = true } = {}) {
  state.inspCollapsed = Boolean(collapsed);
  document.body.classList.toggle('insp-collapsed', state.inspCollapsed);
  syncEdgeToggles();
  if (persist) {
    try { localStorage.setItem(INSPECTOR_COLLAPSE_KEY, state.inspCollapsed ? '1' : '0'); } catch { /* ignore */ }
  }
}
function initInspectorCollapse() {
  let collapsed = false;
  try { collapsed = localStorage.getItem(INSPECTOR_COLLAPSE_KEY) === '1'; } catch { /* ignore */ }
  applyInspectorCollapsed(collapsed, { persist: false });
}

function initRefModeUI() {
  if (IS_DOCWIN) els.btnSwapWin?.classList.add('hidden');
  if (IS_EMBED) {
    // 内嵌面板（停靠的参考视图 / iframe）：默认收起左右栏，不读写全局界面偏好，避免影响主窗口
    document.body.classList.add('embed');
    els.btnSwapWin?.classList.add('hidden');
    applySidebarCollapsed(true, { persist: false });
    applyInspectorCollapsed(true, { persist: false });
    if (getHostWindow()) els.linkWinWrap?.classList.remove('hidden');
    return;
  }
  let collapsed = false;
  try { collapsed = localStorage.getItem(SIDEBAR_COLLAPSE_KEY) === '1'; } catch { /* ignore */ }
  applySidebarCollapsed(collapsed, { persist: false });
  initSidebarWidth();
  // 「链到窗口」分段按钮：所有顶层窗口都显示（主窗口也可以把节点/文字链到参考窗）
  initInspectorCollapse();
  if (isSwapRole()) els.linkWinWrap?.classList.remove('hidden');
  if (IS_REF && !IS_EMBED) {
    els.btnRefDock?.classList.remove('hidden');
    els.btnWinName?.classList.remove('hidden');
    updateWinNameButton();
  }
}

// ---------------- 阅读模式：收起右侧节点面板 / 编辑按钮 / 拖动热点，只保留跳转、搜索、展开折叠、书签 ----------------
function setReadingMode(on) {
  const next = Boolean(on);
  state.readingMode = next;
  document.body.classList.toggle('reading-mode', next);
  if (next) {
    state.readingPrevInspCollapsed = Boolean(state.inspCollapsed);
    if (!state.inspCollapsed) applyInspectorCollapsed(true, { persist: false });
    if (state.editMode) { try { setEditMode(false); } catch { /* ignore */ } }
    try { closeRichMenu(); closeImgMenu(); closeMediaRowMenu(); closeAssetMenu(); hideNodePreview(); } catch { /* ignore */ }
    try { mind?.disableEdit?.(); } catch { /* ignore */ }
    if (mind) { try { mind.dragged = null; } catch { /* ignore */ } }
  } else {
    const prev = state.readingPrevInspCollapsed;
    state.readingPrevInspCollapsed = null;
    if (prev === false) applyInspectorCollapsed(false, { persist: false });
    try { mind?.enableEdit?.(); } catch { /* ignore */ }
  }
  const btn = els.btnReadMode;
  if (btn) {
    btn.classList.toggle('active', next);
    btn.classList.toggle('primary', next);
    btn.setAttribute('aria-pressed', String(next));
    const lbl = btn.querySelector('.rd-label');
    if (lbl) lbl.textContent = next ? '退出阅读' : '阅读模式';
    btn.title = next ? '退出阅读模式：恢复右侧节点面板与编辑控件' : '阅读模式：收起右侧节点面板与编辑控件（拖动 / 缩放手柄 / 文字编辑），只保留跳转、搜索、展开折叠、书签；再点一次退出';
  }
  try { syncImageResizer(); } catch { /* ignore */ }
  try { applyNodeEnhancements(); } catch { /* ignore */ }
  toast(next
    ? '阅读模式：已收起右侧节点面板与编辑控件（拖动 / 缩放 / 文字编辑已停用；跳转、搜索、展开折叠、书签照常）'
    : '已退出阅读模式：编辑控件已恢复', 2600);
}
function setupReadingModeUI() {
  els.btnReadMode?.addEventListener('click', () => setReadingMode(!state.readingMode));
  // 阅读模式下在画布上按编辑类按键（Delete/Backspace/Enter/F2/Tab）不触发 MindElixir 的删节点 / 新建节点 / 编辑文字
  document.addEventListener('keydown', (e) => {
    if (!state.readingMode) return;
    const ae = document.activeElement;
    const typing = ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.isContentEditable || ae.id === 'input-box');
    if (typing) return;
    if (document.querySelector('.modal:not(.hidden)') || document.querySelector('.mind-elixir-menu')) return;
    const k = e.key;
    if (k === 'Delete' || k === 'Backspace' || k === 'Enter' || k === 'F2' || k === 'Tab') {
      e.preventDefault();
      e.stopImmediatePropagation();
    }
  }, true);
}

async function linkFromHost(target) {
  if (!target?.mapId || !target?.nodeId) return { ok: false, error: '目标节点无效' };
  // 选中了一段文字（实时选区或保留的选区快照）→ 把这段文字链到目标节点（行内链接 + 双向链接）
  const selText = effectiveTextSelection();
  if (selText) {
    if (target.mapId === state.currentMapId && target.nodeId === selText.nodeId) {
      return { ok: false, error: '不能把文字链接到它所在的节点自己' };
    }
    const res = await addInlineLink(selText, target);
    return res.ok ? { ok: true, created: res.created, linkedTo: 'text' } : { ok: false, error: res.error || '链接失败' };
  }
  if (!state.selectedNodeId || !findNodeElement(state.selectedNodeId)) {
    return { ok: false, error: '宿主窗口还没有选中节点或文字：先在宿主窗口点一个节点或选中一段文字' };
  }
  try {
    const res = await addLink(state.selectedNodeId, target);
    return res?.ok ? { ...res, linkedTo: 'node' } : { ok: false, error: res?.error || '链接失败' };
  } catch (err) {
    return { ok: false, error: err.message || '链接失败' };
  }
}

function setupHostBridge() {
  window.MindLinkHost = {
    version: 1,
    getContext() {
      return {
        mapId: state.currentMapId,
        nodeId: state.selectedNodeId,
        topic: getSelectedNodeObj()?.topic || '',
        mapTitle: state.title, // 文件标题（窗口列表 / 建链确认条显示）
        clientId: CLIENT_ID,
        selAt: state.selectionAt || 0,
        isRef: IS_REF,
        role: isSwapRole() ? swapRoleName() : 'embed',
        letter: getWindowLetter(),
        name: getWindowName(),
        textSelected: Boolean(effectiveTextSelection()),
        textSel: (() => { const ts = effectiveTextSelection(); return ts ? { nodeId: ts.nodeId, text: String(ts.text || '').slice(0, 120), start: ts.start, end: ts.end, at: ts.at || Date.now(), fromEdit: Boolean(ts.fromEdit) } : null; })(),
      };
    },
    addLink(target) {
      return linkFromHost(target);
    },
    async openNode(target) {
      if (!target?.mapId || !target?.nodeId) return { ok: false, error: '目标节点无效' };
      // 星空图谱等其它窗口让主视图「显示」某个节点：跳到它并自动聚焦（jumpTo 内部已等价按 F）
      try { window.focus(); } catch { /* ignore */ }
      const ok = await jumpTo(target.mapId, target.nodeId);
      return ok === false ? { ok: false, error: '目标节点已不存在（可能已被删除）' } : { ok: true };
    },
    async openMap(mapId) {
      if (!mapId) return { ok: false, error: '目标文件无效' };
      try { window.focus(); } catch { /* ignore */ }
      try {
        const ok = await openMap(mapId, { pushHistory: true });
        if (ok === false) return { ok: false, error: '当前文件的修改尚未保存成功，暂时无法切换' };
        return { ok: true };
      } catch (err) {
        return { ok: false, error: '目标文件可能已被删除：' + (err.message || err) };
      }
    },
  };
}

// ============================================================
// 顶栏「文件 ▾」下拉菜单：文件相关（新建 / 打开 / 导入 XMind / 保存 / 另存为 .lcyx）
// 以后新增文件操作只要往 fileMenuItems() 里加一项，菜单自动出现
// ============================================================
let fileMenuEl = null;
function fileMenuItems() {
  return [
    { id: 'new', icon: '🆕', label: '新建知识图谱', desc: '新建一张空白 Weave（应用内对话框，默认取库）', run: () => createNewMap() },
    { id: 'template', icon: '🧩', label: '从模板新建…', desc: '打开模板列表（内置模板 / 我的自定义模板）快速开始', run: () => openTemplateMenu() },
    { id: 'open', icon: '📂', label: '打开 .lcyx / 备份…', desc: '打开单文件 .lcyx（兼容旧 .neuron / .mlpack 备份）', key: 'Ctrl+O', run: () => openWeaveFile() },
    { id: 'vaultloc', icon: '🗂', label: '切换知识库…', desc: '切换 / 新建另一个知识库（每个知识库是硬盘上一个独立文件夹，可分开存放不同主题；每张图谱一个文件夹，资源跟着图谱走）', run: () => openVaultLocationModal() },
    { id: 'import', icon: '📥', label: '导入 XMind…', desc: '导入 .xmind 文件（每张画布变成一张知识图谱）', run: () => pickXmindFile() },
    { sep: true },
    { id: 'save', icon: '💾', label: '保存', desc: '把当前 Weave 保存到本地 vault（平时也会自动保存）', key: 'Ctrl+S', run: () => manualSave() },
    { id: 'saveas', icon: '📄', label: '另存为 .lcyx 单文件…', desc: '导出自包含单文件（含图片 / 视频 / 文档附件）', key: 'Ctrl+Shift+S', run: () => saveMapAsFile() },
    { id: 'exportmd', icon: '📝', label: '导出 Markdown…', desc: '把当前 Weave 的全部节点 / 备注 / 标签 / 附件链接导出为 .md 文件', run: () => exportMarkdown({ mapId: state.currentMapId, title: state.title }) },
    { sep: true },
    { id: 'history', icon: '🕘', label: '历史版本…', desc: '查看当前 Weave 保存前自动保留的旧版本，可一键恢复（恢复前会先保留当前版本）', run: () => openHistoryDialog() },
    { id: 'trash', icon: '🗑', label: '回收站…', desc: '查看最近删除的 Weave，可一键恢复回库', run: () => openTrashDialog() },
  ];
}

// ---------------- 回收站（软删除恢复） ----------------
// ---------------- 回收站 / 历史版本共用的列表弹窗骨架 ----------------
let listDialogEl = null;
let listDialogKeyHandler = null;

function closeListDialog() {
  if (listDialogEl) { listDialogEl.remove(); listDialogEl = null; }
  if (listDialogKeyHandler) { document.removeEventListener('keydown', listDialogKeyHandler, true); listDialogKeyHandler = null; }
}

/**
 * 打开一个列表弹窗骨架：遮罩 / 标题 + × / 说明 / 列表容器 / 底部「关闭」，点遮罩与 Esc 关闭。
 * 返回 list 容器由调用方自行填行；DOM 结构与 .trash-* 类名保持不变（两个弹窗共用样式）。
 */
function openListDialog({ id, ariaLabel, heading, hint }) {
  closeListDialog();
  const modal = make('div', 'modal trash-modal');
  modal.id = id;
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-label', ariaLabel);
  const box = make('div', 'modal-box trash-box');
  const head = make('div', 'modal-head');
  head.appendChild(make('span', '', heading));
  const closeBtn = make('button', 'icon-btn', '×');
  closeBtn.type = 'button';
  closeBtn.title = '关闭';
  closeBtn.addEventListener('click', closeListDialog);
  head.appendChild(closeBtn);
  box.appendChild(head);
  box.appendChild(make('div', 'trash-hint', hint));
  const list = make('div', 'trash-list');
  box.appendChild(list);
  const actions = make('div', 'url-actions');
  const closeBottom = make('button', 'btn primary', '关闭');
  closeBottom.type = 'button';
  closeBottom.addEventListener('click', closeListDialog);
  actions.appendChild(closeBottom);
  box.appendChild(actions);
  modal.appendChild(box);
  modal.addEventListener('pointerdown', (e) => { if (e.target === modal) closeListDialog(); });
  listDialogKeyHandler = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeListDialog(); }
  };
  document.addEventListener('keydown', listDialogKeyHandler, true);
  document.body.appendChild(modal);
  listDialogEl = modal;
  return list;
}

function formatListTime(iso) {
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) return '未知时间';
  const p = (n) => String(n).padStart(2, '0');
  return `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())} ${p(t.getHours())}:${p(t.getMinutes())}`;
}

function formatListSize(bytes) {
  const n = Number(bytes) || 0;
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

// ---------------- 回收站弹窗：列出已删除的 Weave，可逐条恢复回库 ----------------
async function openTrashDialog() {
  closeListDialog();
  let items = [];
  let loadError = '';
  try {
    const data = await api('/api/trash');
    items = Array.isArray(data?.items) ? data.items : [];
  } catch (err) {
    loadError = err?.message || String(err);
  }
  const list = openListDialog({
    id: 'trashModal',
    ariaLabel: '回收站',
    heading: `回收站（${items.length}）`,
    hint: '删除的 Weave 会先放进库目录的 .trash 文件夹（最多保留最近 200 张）。恢复后回到库里，但原先指向它的跨图链接不会自动恢复。',
  });
  if (loadError) {
    list.appendChild(make('div', 'trash-empty', '读取回收站失败：' + loadError));
  } else if (!items.length) {
    list.appendChild(make('div', 'trash-empty', '回收站是空的'));
  } else {
    for (const it of items) {
      const row = make('div', 'trash-row');
      const info = make('div', 'trash-info');
      info.appendChild(make('div', 'trash-title', it.title + (it.folder ? ` · ${it.folder}` : '')));
      info.appendChild(make('div', 'trash-meta', `${it.nodeCount} 个节点 · ${formatListSize(it.size)} · 删除于 ${formatListTime(it.deletedAt)}`));
      row.appendChild(info);
      const btn = make('button', 'btn trash-restore', '恢复');
      btn.type = 'button';
      btn.dataset.entry = it.entry;
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try {
          const r = await api('/api/trash/restore', jsonOptions('POST', { entry: it.entry }));
          toast(`已恢复「${r?.map?.title || it.title}」`);
          await loadMaps();
          closeListDialog();
        } catch (err) {
          btn.disabled = false;
          toast('恢复失败：' + (err?.message || err));
        }
      });
      row.appendChild(btn);
      list.appendChild(row);
    }
  }
}

// ---------------- 历史版本弹窗：当前 Weave 保存前自动保留的旧版，可一键恢复 ----------------
async function openHistoryDialog() {
  closeListDialog();
  const mapId = state.currentMapId;
  if (!mapId) { toast('还没有打开 Weave，没有历史版本可看', 2200); return; }
  const mapTitle = state.title;
  let items = [];
  let loadError = '';
  try {
    const data = await api(`/api/maps/${mapId}/history`);
    items = Array.isArray(data?.items) ? data.items : [];
  } catch (err) {
    loadError = err?.message || String(err);
  }
  if (state.currentMapId !== mapId) return; // 读列表期间已切到别的文件
  const list = openListDialog({
    id: 'historyModal',
    ariaLabel: '历史版本',
    heading: `历史版本 · ${mapTitle}（${items.length}）`,
    hint: '每次保存前会把上一版自动存进库目录的 .history.git（git 仓库；同一张图每分钟最多 1 份，只保留最近 15 天，超期自动清理）。点「恢复」回到那个时间点的内容；恢复前会先把当前版本也存一份，所以恢复错了还能再恢复回来。',
  });
  if (loadError) {
    list.appendChild(make('div', 'trash-empty', '读取历史版本失败：' + loadError));
  } else if (!items.length) {
    list.appendChild(make('div', 'trash-empty', '还没有历史版本：这张 Weave 修改保存一次后，旧版会自动留在这里'));
  } else {
    for (const it of items) {
      const row = make('div', 'trash-row');
      const info = make('div', 'trash-info');
      info.appendChild(make('div', 'trash-title', it.title + (it.title !== mapTitle ? `（当前标题：${mapTitle}）` : '')));
      info.appendChild(make('div', 'trash-meta', `${formatListTime(it.savedAt)} · ${it.nodeCount} 个节点 · ${formatListSize(it.size)}`));
      row.appendChild(info);
      const btn = make('button', 'btn trash-restore', '恢复');
      btn.type = 'button';
      btn.dataset.snapshot = it.snapshot;
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try {
          // 先把当前窗口里还没落盘的修改保存（保存本身会先给当前版本拍快照），再让服务端恢复，避免本地改动被覆盖丢掉
          if (state.dirty) await saveNow();
          await api(`/api/maps/${mapId}/history/restore`, jsonOptions('POST', { snapshot: it.snapshot }));
          if (state.currentMapId === mapId) {
            await reloadCurrentMapFromServer(mapId, { preserveView: true, reason: 'history-restore' });
            setSaveStatus('已保存');
          }
          toast(`已恢复到 ${formatListTime(it.savedAt)} 的版本；恢复前的内容已存入历史版本，可再次恢复回来`, 4200);
          closeListDialog();
          await loadMaps().catch(() => {});
        } catch (err) {
          btn.disabled = false;
          toast('恢复失败：' + (err?.message || err));
        }
      });
      row.appendChild(btn);
      list.appendChild(row);
    }
  }
}
// ---------------- 知识整理（左栏 🏷）：标签聚合 / 孤立知识图谱 / 当前图孤立节点 ----------------
let organizeModalEl = null;
let organizeKeyHandler = null;

function closeOrganizeModal() {
  if (organizeModalEl) { organizeModalEl.remove(); organizeModalEl = null; }
  if (organizeKeyHandler) { document.removeEventListener('keydown', organizeKeyHandler, true); organizeKeyHandler = null; }
}

// ---------------- 失效链接「重新指向」目标选择器（知识整理 · 失效链接 tab） ----------------
let deadPickTimer = 0;
let deadPickItem = null;
let deadPickOnDone = null;
let deadPickSeq = 0;
function closeDeadPickModal() {
  clearTimeout(deadPickTimer);
  document.getElementById('deadPickModal')?.remove();
  deadPickItem = null;
  deadPickOnDone = null;
}
function openDeadRetargetPicker(item, onDone = null) {
  closeDeadPickModal();
  if (!item) return;
  deadPickItem = item;
  deadPickOnDone = onDone;
  const modal = make('div', 'modal');
  modal.id = 'deadPickModal';
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-label', '重新指向目标节点');
  const box = make('div', 'modal-box trash-box dead-pick-box');
  const head = make('div', 'modal-head');
  head.appendChild(make('span', '', '重新指向失效链接'));
  const closeBtn = make('button', 'icon-btn', '×');
  closeBtn.type = 'button';
  closeBtn.title = '关闭（Esc）';
  closeBtn.addEventListener('click', closeDeadPickModal);
  head.appendChild(closeBtn);
  box.appendChild(head);
  const info = make('div', 'dead-pick-info');
  info.appendChild(make('div', 'dead-pick-src', `源节点：${item.nodeTopic || '（空主题）'} · ${item.mapTitle || ''}`));
  info.appendChild(make('div', 'dead-pick-old', `旧目标：${item.kind === 'inline' ? '行内链接' + (item.text ? '「' + item.text + '」' : '') : '节点链接'} → ${item.href || ''}${item.reason ? '（' + item.reason + '）' : ''}`));
  box.appendChild(info);
  const input = make('input', 'org-filter dead-pick-input');
  input.type = 'search';
  input.placeholder = '输入关键词搜索新的目标节点（标题 / 原文 / 备注 / 标签）…';
  input.autocomplete = 'off';
  box.appendChild(input);
  const hint = make('div', 'dead-pick-hint', '输入关键词后从结果里点一个节点作为新的链接目标（建立双向链接；行内链接文字保留、只改指向）。');
  box.appendChild(hint);
  const list = make('div', 'dead-pick-list');
  box.appendChild(list);
  const actions = make('div', 'url-actions');
  const cancel = make('button', 'btn', '取消');
  cancel.type = 'button';
  cancel.addEventListener('click', closeDeadPickModal);
  actions.appendChild(cancel);
  box.appendChild(actions);
  modal.appendChild(box);
  modal.addEventListener('pointerdown', (e) => { if (e.target === modal) closeDeadPickModal(); });
  document.body.appendChild(modal);
  let seq = 0;
  const FIELD_LABEL = { topic: '标题命中', note: '备注命中', tag: '标签命中', alias: '别名命中', map: '图谱范围命中', folder: '文件夹命中', link: '网页链接命中' };
  const runSearch = async () => {
    const q = input.value.trim();
    const my = ++seq;
    deadPickSeq = my;
    if (!q) {
      list.innerHTML = '';
      hint.textContent = '输入关键词后从结果里点一个节点作为新的链接目标（建立双向链接；行内链接文字保留、只改指向）。';
      return;
    }
    hint.textContent = '搜索中…';
    try {
      const { results = [] } = await api('/api/search?q=' + encodeURIComponent(q));
      if (my !== seq || !document.getElementById('deadPickModal') || !deadPickItem) return;
      hint.textContent = results.length ? `找到 ${results.length} 个节点（显示前 20 个）；点一个作为新目标` : '没有找到匹配的节点，换个关键词试试';
      list.innerHTML = '';
      const seen = new Set();
      let shown = 0;
      for (const r of results) {
        if (shown >= 20) break;
        const key = r.mapId + ':' + r.nodeId;
        if (seen.has(key)) continue;
        seen.add(key);
        if (r.mapId === deadPickItem.mapId && r.nodeId === deadPickItem.nodeId) continue;
        const row = make('button', 'dead-pick-row');
        row.type = 'button';
        row.dataset.mapId = r.mapId || '';
        row.dataset.nodeId = r.nodeId || '';
        const main = make('span', 'dead-pick-row-main');
        main.appendChild(make('span', 'org-row-topic', r.topic || '（空主题）'));
        main.appendChild(make('span', 'org-row-meta', `${r.mapTitle || ''}${r.field && FIELD_LABEL[r.field] ? ' · ' + FIELD_LABEL[r.field] : ''}`));
        row.appendChild(main);
        row.appendChild(make('span', 'dead-pick-go', '指向这里'));
        row.addEventListener('click', () => { pickDeadTarget(r); });
        list.appendChild(row);
        shown += 1;
      }
    } catch (err) {
      if (my === seq) hint.textContent = '搜索失败：' + (err?.message || err);
    }
  };
  async function pickDeadTarget(r) {
    const it = deadPickItem;
    const done = deadPickOnDone;
    if (!it || !r?.mapId || !r?.nodeId) return;
    closeDeadPickModal();
    try {
      const res = await api('/api/organize/dead-links/retarget', jsonOptions('POST', {
        mapId: it.mapId, nodeId: it.nodeId, kind: it.kind, href: it.href, toMapId: r.mapId, toNodeId: r.nodeId,
      }));
      toast(`已重新指向「${shortTopic(r.topic, 18)}」` + (it.kind === 'inline' ? '（行内链接文字保留）' : ''), 2600);
      if ((res?.changedMaps || []).some((m) => m.id === state.currentMapId)) {
        await reloadCurrentMapFromServer(state.currentMapId, { preserveView: true }).catch(() => {});
      }
      if (typeof done === 'function') done(res);
    } catch (err) {
      toast('重新指向失败：' + (err?.message || err), 3200);
      if (typeof done === 'function') done(null);
    }
  }
  input.addEventListener('input', () => { clearTimeout(deadPickTimer); deadPickTimer = setTimeout(runSearch, 250); });
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); closeDeadPickModal(); }
  });
  setTimeout(() => input.focus(), 0);
}

function openOrganizeModal() {
  closeOrganizeModal();
  if (typeof closeListDialog === 'function') closeListDialog();
  const st = { tab: 'tags', scope: 'all', tag: '', filter: '' };
  const modal = make('div', 'modal');
  modal.id = 'organizeModal';
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-label', '知识整理');
  const box = make('div', 'modal-box trash-box organize-box');
  const head = make('div', 'modal-head');
  head.appendChild(make('span', '', '🧹 知识整理'));
  const closeBtn = make('button', 'icon-btn', '×');
  closeBtn.type = 'button';
  closeBtn.title = '关闭（Esc）';
  closeBtn.addEventListener('click', closeOrganizeModal);
  head.appendChild(closeBtn);
  box.appendChild(head);
  const tabs = make('div', 'org-tabs');
  box.appendChild(tabs);
  const body = make('div', 'org-body');
  box.appendChild(body);
  const actions = make('div', 'url-actions');
  const closeBottom = make('button', 'btn primary', '关闭');
  closeBottom.type = 'button';
  closeBottom.addEventListener('click', closeOrganizeModal);
  actions.appendChild(closeBottom);
  box.appendChild(actions);
  modal.appendChild(box);
  modal.addEventListener('pointerdown', (e) => { if (e.target === modal) closeOrganizeModal(); });
  organizeKeyHandler = (e) => {
    if (e.key !== 'Escape') return;
    if (document.getElementById('deadPickModal')) {
      e.preventDefault();
      e.stopPropagation();
      closeDeadPickModal();
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    closeOrganizeModal();
  };
  document.addEventListener('keydown', organizeKeyHandler, true);
  document.body.appendChild(modal);
  organizeModalEl = modal;

  const jumpToNode = (mapId, nodeId) => {
    if (!mapId) return;
    closeOrganizeModal();
    openMap(mapId, { nodeId: nodeId || null, focus: Boolean(nodeId), pushHistory: true });
  };

  const tabDefs = [
    { id: 'tags', label: '🏷 标签聚合' },
    { id: 'maps', label: '🏝 孤立知识图谱' },
    { id: 'nodes', label: '🔹 当前图孤立节点' },
    { id: 'dead', label: '🔗 失效链接' },
  ];
  const renderTabs = () => {
    tabs.innerHTML = '';
    for (const t of tabDefs) {
      const b = make('button', 'org-tab' + (st.tab === t.id ? ' active' : ''), t.label);
      b.type = 'button';
      b.dataset.orgTab = t.id;
      b.addEventListener('click', () => {
        if (st.tab === t.id) return;
        st.tab = t.id;
        renderTabs();
        render();
      });
      tabs.appendChild(b);
    }
  };

  const renderTags = async () => {
    body.innerHTML = '';
    const bar = make('div', 'org-toolbar');
    const addScopeBtn = (scope, label, title) => {
      const b = make('button', 'btn small' + (st.scope === scope ? ' primary' : ''), label);
      b.type = 'button';
      b.dataset.orgScope = scope;
      b.title = title;
      if (scope === 'map' && !state.currentMapId) b.disabled = true;
      b.addEventListener('click', () => {
        if (st.scope === scope) return;
        st.scope = scope;
        st.tag = '';
        render();
      });
      bar.appendChild(b);
    };
    addScopeBtn('all', '全库', '统计 / 查看全部 Weave 的标签');
    addScopeBtn('map', '当前图', state.currentMapId ? '只看当前打开的 Weave' : '先打开一张 Weave 再选当前图');
    const filterInput = make('input', 'org-filter');
    filterInput.type = 'search';
    filterInput.placeholder = '筛选标签…';
    filterInput.value = st.filter;
    bar.appendChild(filterInput);
    body.appendChild(bar);
    const summary = make('div', 'org-summary', '读取中…');
    body.appendChild(summary);
    const cloud = make('div', 'org-tag-cloud');
    body.appendChild(cloud);
    const listTitle = make('div', 'org-list-title', '选择上方标签，查看包含它的节点');
    const list = make('div', 'org-node-list');
    body.appendChild(listTitle);
    body.appendChild(list);
    let allTags = [];
    let tagSeq = 0;
    function paintCloud() {
      cloud.innerHTML = '';
      if (!allTags.length) {
        cloud.appendChild(make('span', 'org-empty-inline', '还没有标签：在节点右侧面板的「标签」里添加'));
        return;
      }
      const kw = st.filter.toLowerCase();
      const shown = kw ? allTags.filter((t) => String(t.name).toLowerCase().includes(kw)) : allTags;
      if (!shown.length) {
        cloud.appendChild(make('span', 'org-empty-inline', `没有匹配「${st.filter}」的标签`));
        return;
      }
      for (const t of shown.slice(0, 400)) {
        const active = st.tag.toLowerCase() === String(t.name).toLowerCase();
        const chip = make('button', 'org-tag-chip' + (active ? ' active' : ''));
        chip.type = 'button';
        chip.dataset.orgTag = t.name;
        chip.title = `${t.count} 个节点 · ${t.maps} 张知识图谱（点击查看节点，再点一次取消）`;
        chip.appendChild(make('span', '', '#' + t.name));
        chip.appendChild(make('span', 'org-tag-count', String(t.count)));
        chip.addEventListener('click', () => {
          if (st.tag.toLowerCase() === String(t.name).toLowerCase()) {
            st.tag = '';
            paintCloud();
            listTitle.textContent = '选择上方标签，查看包含它的节点';
            list.innerHTML = '';
            return;
          }
          loadTagNodes(t.name);
        });
        cloud.appendChild(chip);
      }
      if (shown.length > 400) cloud.appendChild(make('span', 'org-empty-inline', `…还有 ${shown.length - 400} 个，输入关键词筛选`));
    }
    async function loadTagNodes(tag) {
      st.tag = tag;
      paintCloud();
      const seq = ++tagSeq;
      listTitle.textContent = `#${tag} · 读取中…`;
      list.innerHTML = '';
      try {
        const q = new URLSearchParams({ tag, scope: st.scope });
        if (state.currentMapId) q.set('mapId', state.currentMapId);
        const data = await api('/api/organize/tag-nodes?' + q.toString());
        if (!organizeModalEl || seq !== tagSeq) return;
        listTitle.textContent = `#${tag} · ${data.total} 个节点` + (data.truncated ? `（显示前 ${data.nodes.length} 个）` : '');
        if (!data.nodes.length) {
          list.appendChild(make('div', 'org-empty', '这个标签下没有节点'));
          return;
        }
        for (const n of data.nodes) {
          const row = make('div', 'org-row');
          const main = make('div', 'org-row-main');
          main.appendChild(make('div', 'org-row-topic', n.topic));
          main.appendChild(make('div', 'org-row-meta', n.mapTitle + (n.folder ? ` · ${n.folder}` : '')));
          if (n.note) main.appendChild(make('div', 'org-row-note', n.note));
          row.appendChild(main);
          row.title = '点击打开这张 Weave 并定位到这个节点';
          row.addEventListener('click', () => jumpToNode(n.mapId, n.nodeId));
          list.appendChild(row);
        }
      } catch (err) {
        if (organizeModalEl && seq === tagSeq) listTitle.textContent = '读取失败：' + (err?.message || err);
      }
    }
    filterInput.addEventListener('input', () => { st.filter = filterInput.value.trim(); paintCloud(); });
    try {
      const q = new URLSearchParams({ scope: st.scope });
      if (state.currentMapId) q.set('mapId', state.currentMapId);
      const data = await api('/api/organize/tags?' + q.toString());
      if (!organizeModalEl) return;
      allTags = Array.isArray(data.tags) ? data.tags : [];
      summary.textContent = `共 ${data.totalTags} 个标签 · ${data.taggedNodes} 个节点带标签`;
      paintCloud();
    } catch (err) {
      summary.textContent = '读取标签失败：' + (err?.message || err);
    }
  };

  const loadOrphans = async () => {
    const q = state.currentMapId ? `?mapId=${encodeURIComponent(state.currentMapId)}` : '';
    return api('/api/organize/orphans' + q);
  };

  const renderMaps = async () => {
    body.innerHTML = '';
    const summary = make('div', 'org-summary', '读取中…');
    body.appendChild(summary);
    const filter = make('input', 'org-filter');
    filter.type = 'search';
    filter.placeholder = '筛选孤立知识图谱（标题 / 文件夹）…';
    body.appendChild(filter);
    const list = make('div', 'org-node-list');
    body.appendChild(list);
    try {
      const data = await loadOrphans();
      if (!organizeModalEl) return;
      const all = Array.isArray(data.maps) ? data.maps : [];
      summary.textContent = `全库 ${data.totalMaps} 张知识图谱中，有 ${all.length} 张没有任何跨图链接（没有出链到别的图，也没有别的图链进来）`;
      const paint = () => {
        list.innerHTML = '';
        const kw = filter.value.trim().toLowerCase();
        const shown = kw ? all.filter((m) => `${m.title}\n${m.folder}`.toLowerCase().includes(kw)) : all;
        if (!shown.length) {
          list.appendChild(make('div', 'org-empty', all.length ? '没有匹配的孤立知识图谱' : '没有孤立知识图谱：每张图都至少有一条跨图链接'));
          return;
        }
        for (const m of shown) {
          const row = make('div', 'org-row');
          const main = make('div', 'org-row-main');
          main.appendChild(make('div', 'org-row-topic', m.title));
          main.appendChild(make('div', 'org-row-meta', `${m.folder || '根目录'} · ${m.nodeCount} 个节点`));
          row.appendChild(main);
          row.dataset.mapId = m.id;
          row.title = '点击打开这张 Weave';
          row.addEventListener('click', () => jumpToNode(m.id, null));
          list.appendChild(row);
        }
      };
      filter.addEventListener('input', paint);
      paint();
    } catch (err) {
      summary.textContent = '读取失败：' + (err?.message || err);
    }
  };

  const renderNodes = async () => {
    body.innerHTML = '';
    if (!state.currentMapId) {
      body.appendChild(make('div', 'org-empty', '先打开一张 Weave，再查看它里面的孤立节点'));
      return;
    }
    const summary = make('div', 'org-summary', '读取中…');
    body.appendChild(summary);
    const list = make('div', 'org-node-list');
    body.appendChild(list);
    try {
      const data = await loadOrphans();
      if (!organizeModalEl) return;
      const nodes = Array.isArray(data.nodes) ? data.nodes : [];
      summary.textContent = `当前图「${state.title || ''}」：${nodes.length} 个孤立节点（没有出链 / 入链，也没有子节点的叶子节点，不含根节点）`;
      if (!nodes.length) {
        list.appendChild(make('div', 'org-empty', '这张图没有孤立节点'));
        return;
      }
      for (const n of nodes) {
        const row = make('div', 'org-row');
        const main = make('div', 'org-row-main');
        main.appendChild(make('div', 'org-row-topic', n.topic));
        main.appendChild(make('div', 'org-row-meta', n.path?.length ? '上级：' + n.path.join(' › ') : '上级：（根节点）'));
        row.appendChild(main);
        row.dataset.nodeId = n.nodeId;
        row.title = '点击在当前知识图谱中定位这个节点';
        row.addEventListener('click', () => jumpToNode(state.currentMapId, n.nodeId));
        list.appendChild(row);
      }
    } catch (err) {
      summary.textContent = '读取失败：' + (err?.message || err);
    }
  };

  const renderDead = async () => {
    body.innerHTML = '';
    const summary = make('div', 'org-summary', '扫描全库失效链接中…');
    body.appendChild(summary);
    const bar = make('div', 'org-toolbar');
    const filter = make('input', 'org-filter');
    filter.type = 'search';
    filter.placeholder = '筛选失效链接（源文件 / 节点 / 目标 / 原因）…';
    bar.appendChild(filter);
    const reread = make('button', 'btn small dead-tool-btn', '重新扫描');
    reread.type = 'button';
    reread.dataset.deadRescan = '1';
    const removeAll = make('button', 'btn small dead-tool-btn dead-danger', '全部移除…');
    removeAll.type = 'button';
    removeAll.dataset.deadRemoveAll = '1';
    bar.append(reread, removeAll);
    body.appendChild(bar);
    const listWrap = make('div', 'org-node-list dead-list');
    body.appendChild(listWrap);
    let all = [];
    let shownNow = [];
    let lastKw = '';
    let seq = 0;
    let busy = false;
    const reloadCurrentIfNeeded = async (changedMaps) => {
      if ((changedMaps || []).some((m) => m.id === state.currentMapId)) {
        await reloadCurrentMapFromServer(state.currentMapId, { preserveView: true }).catch(() => {});
      }
    };
    const load = async () => {
      const mySeq = ++seq;
      try {
        const data = await api('/api/organize/dead-links');
        if (!organizeModalEl || mySeq !== seq) return;
        all = Array.isArray(data.items) ? data.items : [];
        removeAll.disabled = !all.length;
        paint();
      } catch (err) {
        if (organizeModalEl && mySeq === seq) summary.textContent = '读取失败：' + (err?.message || err);
      }
    };
    const removeItems = async (items, label) => {
      if (!items.length || busy) return;
      busy = true;
      try {
        const res = await api('/api/organize/dead-links/remove', jsonOptions('POST', {
          items: items.map((x) => ({ mapId: x.mapId, nodeId: x.nodeId, kind: x.kind, href: x.href })),
        }));
        toast(`已移除 ${res.removed ?? items.length} 条失效链接（${label}）`, 2400);
        await reloadCurrentIfNeeded(res.changedMaps);
        await load();
      } catch (err) {
        toast('移除失效链接失败：' + (err?.message || err), 3000);
      } finally {
        busy = false;
      }
    };
    const paint = () => {
      listWrap.innerHTML = '';
      const kw = filter.value.trim().toLowerCase();
      lastKw = kw;
      const shown = kw
        ? all.filter((x) => `${x.mapTitle || ''} ${x.nodeTopic || ''} ${x.href || ''} ${x.text || ''} ${x.reason || ''}`.toLowerCase().includes(kw))
        : all;
      shownNow = shown;
      removeAll.textContent = kw ? `移除筛选（${shown.length}）…` : '全部移除…';
      removeAll.title = kw ? `只移除当前筛选出的 ${shown.length} 条失效链接（其它文件不受影响）` : '移除全库所有失效链接（可先用筛选框缩小范围再清理）';
      if (!all.length) {
        removeAll.disabled = true;
        removeAll.textContent = '全部移除…';
        summary.textContent = '没有失效链接：全库所有链接目标都存在 ✓';
        listWrap.appendChild(make('div', 'org-empty', '没有失效链接；可以点「重新扫描」再查一次'));
        return;
      }
      removeAll.disabled = !shown.length;
      const mapCount = new Set(all.map((x) => x.mapId)).size;
      summary.textContent = `共 ${all.length} 条失效链接 · 分布在 ${mapCount} 个文件中（这里只列清单，点「移除」或「重新指向」才会改动；清理前可先逐条检查）`;
      if (!shown.length) {
        listWrap.appendChild(make('div', 'org-empty', '没有匹配筛选条件的失效链接'));
        return;
      }
      const groups = new Map();
      for (const it of shown) {
        if (!groups.has(it.mapId)) groups.set(it.mapId, { mapId: it.mapId, mapTitle: it.mapTitle, items: [] });
        groups.get(it.mapId).items.push(it);
      }
      for (const g of groups.values()) {
        const gEl = make('div', 'dead-group');
        gEl.dataset.mapId = g.mapId;
        const gh = make('div', 'dead-group-head');
        gh.appendChild(make('span', 'dead-group-title', `${g.mapTitle || '（未命名）'} · ${g.items.length} 条`));
        const gRemove = make('button', 'dead-act dead-danger', '移除本文件全部');
        gRemove.type = 'button';
        gRemove.addEventListener('click', () => { removeItems(g.items, g.mapTitle || '本文件'); });
        gh.appendChild(gRemove);
        gEl.appendChild(gh);
        for (const it of g.items) {
          const row = make('div', 'org-row dead-row');
          row.dataset.deadHref = it.href;
          row.dataset.deadKind = it.kind;
          const main = make('div', 'org-row-main');
          const top = make('div', 'org-row-topic');
          top.appendChild(make('span', 'dead-kind', it.kind === 'inline' ? '行内链接' : '节点链接'));
          top.appendChild(document.createTextNode(' ' + (it.nodeTopic || '（空主题）')));
          if (it.kind === 'inline' && it.text) top.appendChild(make('span', 'dead-inline-text', ` → 文字「${it.text}」`));
          main.appendChild(top);
          main.appendChild(make('div', 'org-row-meta', `失效目标：${it.href}${it.reason ? ' · ' + it.reason : ''}`));
          row.appendChild(main);
          const acts = make('div', 'dead-actions');
          const bLoc = make('button', 'dead-act', '定位源节点');
          bLoc.type = 'button';
          bLoc.addEventListener('click', (e) => {
            e.stopPropagation();
            closeOrganizeModal();
            jumpToNode(it.mapId, it.srcExists === false ? null : it.nodeId);
          });
          const bRe = make('button', 'dead-act', '重新指向…');
          bRe.type = 'button';
          bRe.dataset.deadRetarget = '1';
          bRe.title = '搜索并选一个新的目标节点：建立双向链接（行内链接保留文字、只改指向）';
          bRe.addEventListener('click', (e) => {
            e.stopPropagation();
            openDeadRetargetPicker(it, () => { load(); });
          });
          const bRm = make('button', 'dead-act dead-danger', '移除');
          bRm.type = 'button';
          bRm.dataset.deadRemove = '1';
          bRm.addEventListener('click', (e) => {
            e.stopPropagation();
            removeItems([it], '单条');
          });
          acts.append(bLoc, bRe, bRm);
          row.appendChild(acts);
          gEl.appendChild(row);
        }
        listWrap.appendChild(gEl);
      }
    };
    filter.addEventListener('input', paint);
    reread.addEventListener('click', () => { summary.textContent = '扫描全库失效链接中…'; load(); });
    removeAll.addEventListener('click', () => { if (shownNow.length) removeItems(shownNow.slice(), lastKw ? '筛选结果' : '全部'); });
    await load();
  };

  const render = () => {
    if (st.tab === 'tags') renderTags();
    else if (st.tab === 'maps') renderMaps();
    else if (st.tab === 'dead') renderDead();
    else renderNodes();
  };

  renderTabs();
  render();
}

// ---------------- 导出 Markdown（整张知识图谱 / 指定节点子树） ----------------
async function exportMarkdown({ mapId = state.currentMapId, nodeId = null, title = '' } = {}) {
  if (!mapId) { toast('先打开一张知识图谱，再导出 Markdown'); return null; }
  try {
    try { await flushSave(); } catch { /* flushSave 已提示 */ }
    const query = new URLSearchParams({ mapId });
    if (nodeId) query.set('nodeId', nodeId);
    const res = await fetch('/api/export/markdown?' + query.toString());
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || ('导出失败 (HTTP ' + res.status + ')'));
    const nameBase = fileSafeBase(title || data.title || '知识图谱') + (nodeId ? '-分支' : '') + '.md';
    const blob = new Blob([data.markdown || ''], { type: 'text/markdown;charset=utf-8' });
    if (typeof window.showSaveFilePicker === 'function') {
      let handle = null;
      try {
        handle = await window.showSaveFilePicker({
          suggestedName: nameBase,
          types: [{ description: 'Markdown 文档', accept: { 'text/markdown': ['.md'] } }],
        });
      } catch (err) {
        if (err?.name === 'AbortError') return null;
        handle = null;
      }
      if (handle) {
        try {
          const writable = await handle.createWritable();
          await writable.write(blob);
          await writable.close();
          toast(`已导出 Markdown「${handle.name}」：${data.nodeCount || 0} 个节点`, 3600);
          return { ok: true, name: handle.name, nodeCount: data.nodeCount };
        } catch (err) {
          toast('保存 Markdown 失败：' + (err?.message || err));
          return null;
        }
      }
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = nameBase;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { try { URL.revokeObjectURL(url); } catch { /* ignore */ } a.remove(); }, 2500);
    toast(`已导出 Markdown「${nameBase}」：${data.nodeCount || 0} 个节点`, 3600);
    return { ok: true, name: nameBase, nodeCount: data.nodeCount };
  } catch (err) {
    toast('导出 Markdown 失败：' + (err?.message || err));
    return null;
  }
}


function pickXmindFile() {
  if (!els.fileImport) return;
  els.fileImport.value = '';
  els.fileImport.click();
}

/** 顶栏「保存」按钮 / Ctrl+S：手动保存当前 Weave */
async function manualSave() {
  if (!state.currentMapId) { toast('还没有打开 Weave，没有可保存的内容'); return false; }
  if (editingTextNow()) { toast('正在编辑节点文字：先按 Enter 确认（或 Esc 取消），再保存'); return false; }
  if (!state.dirty) { toast('已是最新保存（没有未保存的修改）', 1600); return true; }
  try {
    await saveNow();
    // 保存期间用户又改动了：Ctrl+S 那一刻的内容确实已落盘，但更新的改动还没存完，不能只说「已保存」让人以为可以关窗
    if (state.dirty) toast('已保存；保存期间的新改动会自动接着保存', 2600);
    else toast('已保存');
    return true;
  } catch (err) {
    toast('保存失败：' + (err.message || err));
    return false;
  }
}

function closeFileMenu() {
  if (fileMenuEl) { fileMenuEl.remove(); fileMenuEl = null; }
}

function openFileMenu() {
  closeHelpMenu();
  closeWindowMenu();
  closeDockMenu();
  closeFileMenu();
  const menu = make('div', 'dock-menu file-menu');
  menu.appendChild(make('div', 'dm-label', '文件'));
  for (const item of fileMenuItems()) {
    if (item.sep) { menu.appendChild(make('div', 'dm-sep')); continue; }
    const row = make('button', 'fm-row');
    row.type = 'button';
    row.id = 'fm-' + item.id;
    row.dataset.item = item.id;
    // 说明只在鼠标悬停 / 键盘聚焦时出现（全局 hover-tip.js 气泡），菜单行只留「图标 + 名称 + 快捷键」
    row.dataset.tip = item.desc + (item.key ? `（快捷键 ${item.key}）` : '');
    row.appendChild(menuIconEl(item.icon, 'fm-ico'));
    const txt = make('span', 'fm-txt');
    txt.appendChild(make('span', 'fm-label', item.label));
    row.appendChild(txt);
    if (item.key) row.appendChild(make('span', 'fm-key', item.key));
    row.addEventListener('click', (e) => {
      e.stopPropagation();
      closeFileMenu();
      try { item.run(); } catch (err) { toast('操作失败：' + (err.message || err)); }
    });
    menu.appendChild(row);
  }
  document.body.appendChild(menu);
  const r = els.btnFile.getBoundingClientRect();
  menu.style.left = Math.max(8, Math.min(r.left, window.innerWidth - menu.offsetWidth - 8)) + 'px';
  menu.style.top = Math.min(r.bottom + 6, window.innerHeight - menu.offsetHeight - 8) + 'px';
  fileMenuEl = menu;
}

function setupFileMenuUI() {
  els.btnFile?.addEventListener('click', (e) => {
    e.stopPropagation();
    closeTemplateMenu();
    if (fileMenuEl) closeFileMenu();
    else openFileMenu();
  });
  els.btnSave?.addEventListener('click', (e) => { e.stopPropagation(); closeFileMenu(); manualSave(); });
  document.addEventListener('pointerdown', (e) => {
    if (!fileMenuEl) return;
    if (fileMenuEl.contains(e.target) || els.btnFile?.contains(e.target)) return;
    closeFileMenu();
  }, true);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && fileMenuEl) { closeFileMenu(); e.stopPropagation(); }
  }, true);
}


// ============================================================
// 顶栏「模板 ▾」下拉菜单：内置模板 / 我的自定义模板（保存当前 Weave 为模板）
// 自定义模板存服务端 vault/.templates/*.weavetpl.json（GET/POST /api/templates）
// ============================================================
let templateMenuEl = null;
let customTemplatesCache = null;

const TEMPLATE_WI = {
  'book-note': 'bookmark', 'course-note': 'doc', 'exam-review': 'md', 'skill-roadmap': 'sparkle',
  'weekly-report': 'doc', 'retro': 'refresh', 'meeting': 'doc', 'sop': 'doc',
  'decision': 'swap', 'travel': 'globe', 'home-project': 'home', 'year-goals': 'target',
  'video-note': 'video',
};
function templateWi(tpl) { return TEMPLATE_WI[tpl?.id] || 'bookmark'; }

function closeTemplateMenu() {
  if (templateMenuEl) { templateMenuEl.remove(); templateMenuEl = null; }
}

/** 刷新自定义模板缓存（失败保留旧值，不打断菜单） */
async function refreshCustomTemplates() {
  try {
    const res = await api('/api/templates');
    customTemplatesCache = Array.isArray(res?.templates) ? res.templates : [];
  } catch {
    if (customTemplatesCache === null) customTemplatesCache = [];
  }
  return customTemplatesCache;
}

/** 从自定义模板新建：克隆全部节点换新 ID、重映射同一文件内的链接，再建图并打开 */
async function createMapFromCustomTemplate(meta) {
  try {
    await flushSave();
    const rec = await api('/api/templates/' + encodeURIComponent(meta.id));
    const tpl = rec?.template;
    if (!tpl?.data?.nodeData) throw new Error('模板内容损坏或不存在');
    const folder = resolveDefaultFolder();
    const created = await api('/api/maps', jsonOptions('POST', { title: tpl.name || meta.name || '新知识图谱', folder }));
    const { data, idMap } = cloneTemplateData(tpl.data);
    const links = remapTemplateLinks(tpl.links || {}, idMap, tpl.sourceMapId || '', created.id);
    await api(`/api/maps/${created.id}`, jsonOptions('PUT', { title: tpl.name || meta.name || '新知识图谱', data, links }));
    closeTemplateMenu();
    await loadMaps();
    await openMap(created.id, { pushHistory: true });
    toast(`已从我的模板创建：${tpl.name || meta.name}`);
  } catch (err) {
    toast('创建失败：' + (err?.message || err));
  }
}

/** 把当前打开的知识图谱保存为自定义模板（去掉附件与学习进度，保留结构 / 文字 / 标签 / 备注 / 图示标签 / 链接） */
async function saveCurrentAsTemplate() {
  if (!state.currentMapId || !mind) { toast('先打开一张知识图谱，再保存为模板'); return; }
  const name = await libAskText({
    title: '保存当前为自定义模板',
    label: '模板名称',
    value: state.title || '我的模板',
    placeholder: '例如：我的读书笔记 / 项目复盘',
    hint: '会把当前这张 Weave 的节点结构、文字、备注、标签、图示标签（重要程度 / 图标）和知识链接存成模板，之后在「模板 ▾」里一键新建；图片 / 视频 / 文档附件和学习进度不会带入模板。',
    okText: '保存模板',
  });
  if (name === null) return;
  try {
    const data = stripTemplateData(serializeCurrentData());
    // 只保留源图内部的节点链接（外部链接保留原目标）；与源图无关的链接一并保留原样
    const links = JSON.parse(JSON.stringify(state.links || {}));
    const res = await api('/api/templates', jsonOptions('POST', {
      name: (name || '').trim() || state.title || '我的模板',
      desc: `自定义模板 · ${countTemplateNodes(data.nodeData)} 个节点`,
      data,
      links,
      sourceMapId: state.currentMapId,
      sourceTitle: state.title || '',
    }));
    customTemplatesCache = null;
    await refreshCustomTemplates();
    toast(`已保存为自定义模板「${res?.template?.name || name}」：顶栏「模板 ▾」里随时新建`);
  } catch (err) {
    toast('保存模板失败：' + (err?.message || err));
  }
}

function countTemplateNodes(root) {
  let n = 0;
  const walk = (x) => { if (!x || typeof x !== 'object') return; n++; if (Array.isArray(x.children)) for (const c of x.children) walk(c); };
  walk(root);
  return n;
}

async function deleteCustomTemplate(tpl) {
  try {
    await api('/api/templates/' + encodeURIComponent(tpl.id), { method: 'DELETE' });
    customTemplatesCache = null;
    await refreshCustomTemplates();
    if (templateMenuEl) { closeTemplateMenu(); openTemplateMenu(); }
    toast(`已删除自定义模板「${tpl.name}」`, 2200);
  } catch (err) {
    toast('删除失败：' + (err?.message || err));
  }
}

function openTemplateMenu() {
  closeHelpMenu();
  closeWindowMenu();
  closeDockMenu();
  closeFileMenu();
  closeTemplateMenu();
  const menu = make('div', 'dock-menu file-menu template-menu');
  menu.appendChild(make('div', 'dm-label', '模板'));

  const addRow = (icon, label, desc, onClick, opts = {}) => {
    const row = make('button', 'fm-row');
    row.type = 'button';
    if (opts.id) row.id = opts.id;
    row.dataset.tip = desc || label;
    const ico = make('span', 'fm-ico');
    ico.appendChild(wi(icon, 'no-mr'));
    row.appendChild(ico);
    const txt = make('span', 'fm-txt');
    txt.appendChild(make('span', 'fm-label', label));
    row.appendChild(txt);
    if (opts.badge) row.appendChild(make('span', 'fm-key', opts.badge));
    if (opts.extra) row.appendChild(opts.extra);
    row.addEventListener('click', (e) => {
      if (e.target instanceof Element && e.target.closest('.tpl-del')) return;
      e.stopPropagation();
      if (opts.keepOpen) { try { onClick(); } catch (err) { toast('操作失败：' + (err.message || err)); } return; }
      closeTemplateMenu();
      try { onClick(); } catch (err) { toast('操作失败：' + (err.message || err)); }
    });
    menu.appendChild(row);
    return row;
  };

  // 1) 内置模板
  menu.appendChild(make('div', 'tm-sec', `内置模板（${PERSONAL_TEMPLATES.length} 个）`));
  for (const tpl of PERSONAL_TEMPLATES) {
    addRow(templateWi(tpl), tpl.name, tpl.desc, () => createMapFromTemplate(tpl), { id: 'tm-builtin-' + tpl.id });
  }

  // 2) 我的自定义模板
  menu.appendChild(make('div', 'dm-sep'));
  const custom = Array.isArray(customTemplatesCache) ? customTemplatesCache : [];
  menu.appendChild(make('div', 'tm-sec', '我的模板（自定义）'));
  if (!custom.length) {
    menu.appendChild(make('div', 'tm-empty', '还没有自定义模板：打开一张满意的 Weave，用下面的「保存当前为自定义模板…」存下来。'));
  } else {
    for (const tpl of custom) {
      const del = make('span', 'tpl-del');
      del.title = '删除这个自定义模板';
      del.appendChild(wi('trash', 'no-mr'));
      del.addEventListener('click', (e) => {
        e.stopPropagation();
        e.preventDefault();
        deleteCustomTemplate(tpl);
      });
      addRow('bookmark', tpl.name, tpl.desc || `自定义模板 · ${tpl.nodeCount || 0} 个节点`, () => createMapFromCustomTemplate(tpl), {
        id: 'tm-custom-' + tpl.id, badge: `${tpl.nodeCount || 0} 节点`, extra: del,
      });
    }
  }

  // 3) 保存当前为自定义模板
  menu.appendChild(make('div', 'dm-sep'));
  addRow('plus', '保存当前为自定义模板…', '把当前打开的知识图谱存成模板（节点结构 / 文字 / 标签 / 备注 / 图示标签 / 链接）', () => saveCurrentAsTemplate(), { id: 'tm-save-current' });

  document.body.appendChild(menu);
  const r = els.btnTemplate.getBoundingClientRect();
  menu.style.left = Math.max(8, Math.min(r.left, window.innerWidth - menu.offsetWidth - 8)) + 'px';
  menu.style.top = Math.min(r.bottom + 6, window.innerHeight - menu.offsetHeight - 8) + 'px';
  templateMenuEl = menu;

  // 打开时后台刷新自定义模板；只有内容变化且菜单还开着才重绘（签名一致不重绘，避免无限刷新）
  const customSigAtOpen = JSON.stringify(customTemplatesCache || []);
  refreshCustomTemplates().then((list) => {
    if (templateMenuEl !== menu) return;
    if (JSON.stringify(list || []) === customSigAtOpen) return;
    closeTemplateMenu();
    openTemplateMenu();
  });
}

function setupTemplateMenuUI() {
  els.btnTemplate?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (templateMenuEl) closeTemplateMenu();
    else openTemplateMenu();
  });
  document.addEventListener('pointerdown', (e) => {
    if (!templateMenuEl) return;
    if (templateMenuEl.contains(e.target) || els.btnTemplate?.contains(e.target)) return;
    closeTemplateMenu();
  }, true);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && templateMenuEl) { closeTemplateMenu(); e.stopPropagation(); }
  }, true);
}

// ============================================================
// 顶栏「帮助 ▾」下拉菜单：🚀 新手指引（所有功能 + 范例知识图谱）/ 📖 使用说明
// ============================================================
let helpMenuEl = null;
function openHelpWindow() {
  try {
    // 不用 noopener：带 features 时 window.open 会返回新窗口句柄（不会误把当前主窗口跳到 /help）
    const w = window.open('/help', '_blank', 'width=1180,height=880,menubar=no,toolbar=no,location=no,status=no,resizable=yes,scrollbars=yes');
    if (!w) window.location.href = '/help';
  } catch { window.location.href = '/help'; }
}
function openGuideWindow() {
  try {
    const w = window.open('/static/guide.html', '_blank', 'width=1120,height=880,menubar=no,toolbar=no,location=no,status=no,resizable=yes,scrollbars=yes');
    if (!w) window.location.href = '/static/guide.html';
  } catch { window.location.href = '/static/guide.html'; }
}
function helpMenuItems() {
  return [
    {
      id: 'shortcuts', icon: '📋', label: '快捷键设置…', desc: '查看 / 修改所有常用动作的快捷键（冲突提示、恢复默认、保存多套预设）', plain: true,
      run: () => openShortcutModal(),
    },
    {
      id: 'guide', icon: '🚀', label: '新手指引', desc: '所有功能怎么用；内含可打开的「范例知识图谱」，一步步照着点', key: 'F1',
      main: () => openGuideWindow(), dock: () => openBeginnerGuide(), dockTitle: '把新手指引拼进主窗口作为面板',
    },
    {
      id: 'help', icon: '📖', label: '使用说明', desc: '完整的 Weave 使用文档（Windows 桌面版）',
      main: () => openHelpWindow(), dock: () => openDockPanel('help'), dockTitle: '把使用说明拼进主窗口作为面板',
    },
  ];
}
function closeHelpMenu() {
  if (helpMenuEl) { helpMenuEl.remove(); helpMenuEl = null; }
}
function openHelpMenu() {
  closeFileMenu();
  closeWindowMenu();
  closeDockMenu();
  closeHelpMenu();
  const menu = make('div', 'dock-menu win-menu help-menu');
  menu.appendChild(make('div', 'dm-label', '帮助（单击新窗口 · Shift+单击 或「⧉ 拼入」= 拼进主窗口）'));
  for (const item of helpMenuItems()) {
    const row = make('div', 'wm-row');
    row.dataset.kind = item.id;
    const main = make('button', 'dm-item wm-main');
    main.type = 'button';
    main.id = 'hm-' + item.id;
    main.dataset.tip = item.desc + '（单击 = 新窗口' + (item.key ? ' · 快捷键 ' + item.key : '') + '；Shift+单击 = 拼进主窗口）';
    main.appendChild(menuIconEl(item.icon, 'wm-ico'));
    const txt = make('span', 'wm-txt');
    txt.appendChild(make('span', 'wm-label', item.label + (item.key ? '（' + item.key + '）' : '')));
    main.appendChild(txt);
    main.addEventListener('click', (e) => {
      e.stopPropagation();
      closeHelpMenu();
      try {
        if (item.run) { item.run(); return; }
        const dockIt = e.shiftKey || e.altKey;
        dockIt ? item.dock() : item.main();
      } catch (err) { toast('打开失败：' + (err.message || err)); }
    });
    row.appendChild(main);
    if (item.plain || !item.dock) { menu.appendChild(row); continue; }
    const dockBtn = make('button', 'dm-sbtn wm-dock', '⧉ 拼入');
    dockBtn.type = 'button';
    dockBtn.id = 'hm-' + item.id + '-dock';
    dockBtn.dataset.tip = item.dockTitle;
    dockBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      closeHelpMenu();
      try { item.dock(); } catch (err) { toast('拼入失败：' + (err.message || err)); }
    });
    row.appendChild(dockBtn);
    menu.appendChild(row);
  }
  document.body.appendChild(menu);
  const r = els.btnHelpWin.getBoundingClientRect();
  menu.style.left = Math.max(8, Math.min(r.left, window.innerWidth - menu.offsetWidth - 8)) + 'px';
  menu.style.top = Math.min(r.bottom + 6, window.innerHeight - menu.offsetHeight - 8) + 'px';
  helpMenuEl = menu;
}
// ---------------- 顶栏「更多 ▾」：把帮助（新手指引 / 使用说明 / 快捷键设置）与布局拼窗收进一个菜单，默认界面只留核心入口 ----------------
let moreMenuEl = null;
function closeMoreMenu() {
  if (moreMenuEl) { try { moreMenuEl.remove(); } catch { /* ignore */ } moreMenuEl = null; }
}
function openMoreMenu() {
  closeFileMenu();
  closeTemplateMenu();
  closeWindowMenu();
  closeHelpMenu();
  closeDockMenu();
  closeMoreMenu();
  const menu = make('div', 'dock-menu win-menu more-menu');
  menu.appendChild(make('div', 'dm-label', '帮助与设置'));
  // 帮助类条目（与旧「帮助」菜单一致：新手指引 / 使用说明带「⧉ 拼入」，快捷键设置是普通条目）
  for (const item of helpMenuItems()) {
    const main = make('button', 'dm-item wm-main');
    main.type = 'button';
    main.id = 'hm-' + item.id;
    main.dataset.tip = item.desc + (item.run ? '' : '（单击 = 新窗口 · Shift+单击 = 拼进主窗口）');
    main.appendChild(menuIconEl(item.icon, 'wm-ico'));
    const txt = make('span', 'wm-txt');
    txt.appendChild(make('span', 'wm-label', item.label + (item.key ? '（' + item.key + '）' : '')));
    main.appendChild(txt);
    main.addEventListener('click', (e) => {
      e.stopPropagation();
      closeMoreMenu();
      try {
        if (item.run) { item.run(); return; }
        const dockIt = e.shiftKey || e.altKey;
        dockIt ? item.dock() : item.main();
      } catch (err) { toast('打开失败：' + (err.message || err)); }
    });
    if (item.plain || !item.dock) { menu.appendChild(main); continue; }
    const row = make('div', 'wm-row');
    row.appendChild(main);
    const dockBtn = make('button', 'dm-sbtn wm-dock', '⧉ 拼入');
    dockBtn.type = 'button';
    dockBtn.id = 'hm-' + item.id + '-dock';
    dockBtn.dataset.tip = item.dockTitle;
    dockBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      closeMoreMenu();
      try { item.dock(); } catch (err) { toast('拼入失败：' + (err.message || err)); }
    });
    row.appendChild(dockBtn);
    menu.appendChild(row);
  }
  if (dock) {
    menu.appendChild(make('div', 'dm-sep'));
    menu.appendChild(make('div', 'dm-label', '布局与拼窗'));
    fillDockMenu(menu, { close: closeMoreMenu, reopen: openMoreMenu });
  }
  document.body.appendChild(menu);
  const r = (els.btnMore || els.btnHelpWin).getBoundingClientRect();
  menu.style.left = Math.max(8, Math.min(r.left, window.innerWidth - menu.offsetWidth - 8)) + 'px';
  menu.style.top = Math.min(r.bottom + 6, window.innerHeight - menu.offsetHeight - 8) + 'px';
  moreMenuEl = menu;
}
function setupMoreMenuUI() {
  els.btnMore?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (moreMenuEl) closeMoreMenu(); else openMoreMenu();
  });
  document.addEventListener('pointerdown', (e) => {
    if (!moreMenuEl) return;
    if (moreMenuEl.contains(e.target) || els.btnMore?.contains(e.target)) return;
    closeMoreMenu();
  }, true);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && moreMenuEl) { closeMoreMenu(); e.stopPropagation(); }
  }, true);
}

function setupHelpMenuUI() {
  els.btnHelpWin?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (helpMenuEl) closeHelpMenu(); else openHelpMenu();
  });
  document.addEventListener('pointerdown', (e) => {
    if (!helpMenuEl) return;
    if (helpMenuEl.contains(e.target) || els.btnHelpWin?.contains(e.target)) return;
    closeHelpMenu();
  }, true);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && helpMenuEl) { closeHelpMenu(); e.stopPropagation(); }
  }, true);
  // 新手指引 iframe 里点「打开范例知识图谱」→ 通知宿主的 Weave 窗口打开范例
  window.addEventListener('message', (e) => {
    if (e.origin !== location.origin) return;
    const m = e.data || {};
    if (m.type === 'open-guide-demo') openGuideDemoMap().catch((err) => toast('打开范例失败：' + (err.message || err)));
  });
  if (IS_EMBED) document.body.classList.add('embed');
}

/** 新手指引：主窗口里作为停靠面板打开；参考窗 / 嵌入视图里新开指引窗口 */
function openBeginnerGuide() {
  if (IS_EMBED || IS_REF) { openGuideWindow(); return null; }
  return openDockPanel('guide');
}

// ---------------- 新手指引范例知识图谱（第一次打开时生成到你的 vault，之后直接复用） ----------------
const GUIDE_DEMO_TITLE = '新手指引 · 范例知识图谱';
async function uploadDemoAsset(file, mime, name) {
  const r = await fetch('/static/demo/' + file);
  if (!r.ok) throw new Error('找不到演示素材：' + file);
  const blob = await r.blob();
  const up = await fetch('/api/assets', {
    method: 'POST',
    headers: { 'Content-Type': mime, 'X-File-Name': encodeURIComponent(name) },
    body: blob,
  });
  const data = await up.json().catch(() => null);
  if (!up.ok || !data?.url) throw new Error('上传演示素材失败：' + (data?.error || up.status));
  return data;
}

async function openGuideDemoMap() {
  const list = await api('/api/maps');
  const existing = (list.maps || []).find((m) => m.title === GUIDE_DEMO_TITLE);
  if (existing) {
    dock?.focus?.('map');
    await openMap(existing.id, { pushHistory: true, syncLibFolder: true });
    toast('已打开新手指引范例：跟着节点上的说明点一点试试（图片 / 文档 / 🔗 / 底部书签 / 窗口 ▾ / 布局 ▾）', 3800);
    return true;
  }
  let pic, video, doc;
  try {
    [pic, video, doc] = await Promise.all([
      uploadDemoAsset('guide-pic.png', 'image/png', 'guide-pic.png'),
      uploadDemoAsset('guide-video.mp4', 'video/mp4', 'guide-video.mp4'),
      uploadDemoAsset('guide-note.md', 'text/markdown', 'guide-note.md'),
    ]);
  } catch (err) {
    toast(err?.message || String(err));
    return false;
  }
  const created = await api('/api/maps', jsonOptions('POST', { title: GUIDE_DEMO_TITLE, folder: '' }));
  const now = new Date().toISOString();
  const nodeData = {
    id: 'guide-root', topic: '🚀 Weave 新手指引（范例）', expanded: true,
    children: [
      { id: 'g1', topic: '1️⃣ 基本编辑（最先学会）', expanded: true, children: [
        { id: 'g1a', topic: '双击或 F2 改文字 · Tab 加子节点 · Enter 加同级' },
        { id: 'g1b', topic: '图片：单击在资料窗口看大图（右键可用本地看图程序打开）', image: { url: pic.url, width: 260, height: 160 } },
        { id: 'g1c', topic: '文档：单击在资料窗口阅读 Markdown（右键可用本地程序打开）', media: [{ kind: 'markdown', url: doc.url, name: 'guide-note.md' }] },
        { id: 'g1d', topic: '视频：单击节点内播放 · Shift+单击 / 右上角 ⤢ 在资料窗口播放', media: [{ kind: 'video', url: video.url, name: 'guide-video.mp4' }] },
        { id: 'g1e', topic: '备注：写一条备注，Ctrl+K 搜「示例备注」就能找到它', note: '这是一条示例备注：按 Ctrl+K 输入「示例备注」就能搜到这个节点。' },
      ] },
      { id: 'g2', topic: '2️⃣ 双向链接（🔗）', expanded: true, children: [
        { id: 'g2a', topic: '起点：有跳转双链到这个节点 → 点右上角 🔗 跳到「终点」', mark: '重点' },
        { id: 'g2b', topic: '终点：和「起点」互相链接（双向）' },
        { id: 'g2c', topic: '搜索任意关键词后，可在右键 / 搜索里引用别的 Weave 文件' },
      ] },
      { id: 'g3', topic: '3️⃣ 书签（主窗口底部）', expanded: true, children: [
        { id: 'g3a', topic: '⭐ 书签示例：缩放 / 平移后，点底部书签「书签示例」会跳回这里（保留缩放）' },
        { id: 'g3b', topic: '节点右边的 🔖 是书签角标：单击跳回，Shift+单击新窗口打开' },
      ] },
      { id: 'g4', topic: '4️⃣ 窗口 / 布局 / 资料窗口', expanded: true, children: [
        { id: 'g4a', topic: '顶栏「窗口 ▾」：参考窗 / 星空图谱 / 资料窗口；行内「⧉ 拼入」直接拼到旁边' },
        { id: 'g4b', topic: '顶栏「布局 ▾ → 一键布局模板」：试试「左知识图谱 · 右上资料窗口 · 右下星空图谱」' },
        { id: 'g4c', topic: '停靠的资料窗口空着时：单击图片 / 文档，或按住 Shift 单击视频，会直接在右上角打开' },
        { id: 'g4d', topic: '拖标签可分屏 / 合并；拖出变浮动窗；拖出窗口变独立窗口' },
      ] },
      { id: 'g5', topic: '5️⃣ 文件与保存', expanded: true, children: [
        { id: 'g5a', topic: '顶栏「文件 ▾」：新建 / 打开 .lcyx / 导入 XMind / 保存 / 另存为 .lcyx' },
        { id: 'g5b', topic: '顶栏「保存」按钮随时手动保存（Ctrl+S）；平时改完约 0.5 秒自动保存' },
      ] },
      { id: 'g6', topic: '6️⃣ 帮助与更多', expanded: false, children: [
        { id: 'g6a', topic: '「帮助 ▾ → 新手指引 / 使用说明」随时回来；按 F1 也能打开本指引' },
      ] },
    ],
  };
  const links = { g2a: [{ to: `${created.id}:g2b` }] };
  const bookmarks = [{ id: 'bm-guide-1', name: '书签示例', nodeId: 'g3a', view: { x: 0, y: 0, scale: 1, dx: 0, dy: 0 }, createdAt: now, updatedAt: now }];
  await api('/api/maps/' + created.id, jsonOptions('PUT', { title: GUIDE_DEMO_TITLE, data: { nodeData, direction: 1 }, links, bookmarks }));
  await loadMaps();
  dock?.focus?.('map');
  await openMap(created.id, { pushHistory: true, syncLibFolder: true });
  toast('已创建新手指引范例：图片 / 文档 / 视频 / 🔗 / 书签都能直接点；「布局 ▾」还能试拼视图', 4200);
  return true;
}

// ============================================================
// 顶栏统一的「窗口 ▾」下拉菜单：参考窗 / 星空图谱 / 资料窗口（资料视口）
// 以后新增窗口 / 视口只要往 WINDOW_KINDS 里加一项（图标、名称、说明、独立打开、拼入主窗口），菜单自动出现
// ============================================================
let winMenuEl = null;
function windowKinds() {
  return [
    {
      id: 'ref', icon: '📚', label: '参考窗',
      desc: '完整工作窗口：可搜索 / 编辑全部 Weave，修改实时同步',
      standalone: () => openRefWindow(null),
      dock: () => openDockPanel('ref'),
      dockTitle: '拼入主窗口作为「参考视图」面板',
    },
    {
      id: 'graph', icon: '🕸', label: '星空图谱',
      desc: '星系图：只画跳转双链（当前文件关联 / 全部领域总览）',
      standalone: () => openGraphWindow(),
      dock: () => openDockPanel('graph', { follow: true }),
      dockTitle: '拼入主窗口作为「星空图谱」面板（跟随当前文件）',
    },
    {
      id: 'doc', icon: '📄', label: '资料窗口',
      desc: '资料视口：图片 / 视频 / 文档 / 知识图谱，内嵌查看窗口（Shift+单击视频 / 单击文档图片在这里打开）',
      standalone: () => openDocSlot({ float: true }),
      dock: () => openDocSlot({ float: false }),
      dockTitle: '拼入主窗口作为停靠的「资料窗口」面板',
    },
  ];
}

function closeWindowMenu() {
  if (winMenuEl) { winMenuEl.remove(); winMenuEl = null; }
}

function openWindowMenu() {
  closeFileMenu();
  closeHelpMenu();
  closeDockMenu();
  closeWindowMenu();
  const menu = make('div', 'dock-menu win-menu');
  const addWinAction = (id, icon, label, desc, onClick) => {
    const btn = make('button', 'dm-item wm-action');
    btn.type = 'button';
    btn.id = id;
    btn.dataset.tip = desc;
    btn.appendChild(wi(icon, 'dm-ico'));
    btn.appendChild(make('span', 'wm-action-label', label));
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      closeWindowMenu();
      try { onClick(); } catch (err) { toast('操作失败：' + (err?.message || err)); }
    });
    menu.appendChild(btn);
  };
  menu.appendChild(make('div', 'dm-label', '窗口'));
  addWinAction('wm-switch', 'swap', `切换窗口（${shortcutText('switch-window')}）`, '和另一个窗口交换正在看的图谱 / 选中节点（只有一个候选时直接交换，多个时弹出选择）', () => requestSwapWindow());
  if (IS_REF && !IS_EMBED) {
    addWinAction('wm-rename-win', 'tag', `命名这个窗口…${getWindowName() ? `（当前：${getWindowName()}）` : ''}`, '给当前参考窗口起个名字（显示在窗口列表与提示里；同时显示窗口字母 B / C…）', () => promptWindowName());
    addWinAction('wm-dock-self', 'copy', '把本窗口拼入主窗口', '把当前参考窗口作为面板拼进主窗口（像 Unity 一样停靠 / 分屏）', () => requestDockSelfToMain());
  }
  menu.appendChild(make('div', 'dm-sep'));
  menu.appendChild(make('div', 'dm-label', '打开窗口 / 视口（单击新窗口 · Shift+单击 或「⧉ 拼入」= 拼进主窗口）'));
  for (const item of windowKinds()) {
    const row = make('div', 'wm-row');
    row.dataset.kind = item.id;
    const main = make('button', 'dm-item wm-main');
    main.type = 'button';
    main.dataset.tip = item.desc + '（单击 = 新窗口 / 视口；Shift+单击 = 拼进主窗口）';
    main.appendChild(menuIconEl(item.icon, 'wm-ico'));
    const txt = make('span', 'wm-txt');
    txt.appendChild(make('span', 'wm-label', item.label));
    main.appendChild(txt);
    main.addEventListener('click', (e) => {
      e.stopPropagation();
      const dockIt = e.shiftKey || e.altKey;
      closeWindowMenu();
      try { dockIt ? item.dock() : item.standalone(); } catch (err) { toast('打开失败：' + (err.message || err)); }
    });
    row.appendChild(main);
    const dockBtn = make('button', 'dm-sbtn wm-dock', '⧉ 拼入');
    dockBtn.type = 'button';
    dockBtn.dataset.tip = item.dockTitle;
    dockBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      closeWindowMenu();
      try { item.dock(); } catch (err) { toast('拼入失败：' + (err.message || err)); }
    });
    row.appendChild(dockBtn);
    menu.appendChild(row);
  }
  document.body.appendChild(menu);
  const r = els.btnOpenWin.getBoundingClientRect();
  menu.style.left = Math.max(8, Math.min(r.left, window.innerWidth - menu.offsetWidth - 8)) + 'px';
  menu.style.top = Math.min(r.bottom + 6, window.innerHeight - menu.offsetHeight - 8) + 'px';
  winMenuEl = menu;
}

function requestDockSelfToMain() {
  if (!windowChannel) { toast('当前窗口不支持跨窗口拼入', 2600); return; }
  const reqId = 'dock-ref-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  let done = false;
  const finish = (ok) => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    windowChannel.removeEventListener('message', onMsg);
    if (ok) {
      toast('已拼入主窗口', 1800);
      setTimeout(() => { try { window.close(); } catch { /* ignore */ } }, 140);
    } else {
      toast('未找到主窗口（主窗口可能已关闭）', 2600);
    }
  };
  const onMsg = (ev) => {
    const m = ev.data || {};
    if (m.type === 'dock-panel-result' && m.reqId === reqId) finish(Boolean(m.ok));
  };
  windowChannel.addEventListener('message', onMsg);
  const timer = setTimeout(() => finish(false), 1400);
  try {
    windowChannel.postMessage({
      type: 'dock-panel-request',
      reqId,
      panel: { kind: 'ref', params: { mapId: state.currentMapId || null, nodeId: state.selectedNodeId || null } },
    });
  } catch { finish(false); }
}

function setupRefWindowEvents() {
  // 顶栏「窗口 ▾」：一个下拉菜单统一打开 参考窗 / 星空图谱 / 资料窗口（单击新窗口 · Shift+单击拼入主窗口）
  els.btnOpenWin?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (winMenuEl) closeWindowMenu();
    else openWindowMenu();
  });
  document.addEventListener('pointerdown', (e) => {
    if (!winMenuEl) return;
    if (winMenuEl.contains(e.target) || els.btnOpenWin?.contains(e.target)) return;
    closeWindowMenu();
  }, true);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && winMenuEl) { closeWindowMenu(); e.stopPropagation(); }
  }, true);
  // 独立参考窗 → 作为面板拼进主窗口（入口在「窗口 ▾」菜单的「把本窗口拼入主窗口」，也供旧按钮调用）
  els.btnRefDock?.addEventListener('click', () => requestDockSelfToMain());
  // 链到窗口：主按钮走默认目标（参考窗默认主窗 A；主窗默认上次 / 唯一 / 最近有内容的窗口）；
  // ▾ 打开窗口列表手动选择；单一可能直接建立，多种可能弹确认条写明「谁的文字/节点 → 谁的节点」。
  els.btnRefLinkHost?.addEventListener('click', () => {
    openLinkToWindowFlow().catch((err) => toast('建链失败：' + (err?.message || err), 3200));
  });
  els.btnRefLinkPick?.addEventListener('click', (e) => {
    e.stopPropagation();
    openLinkWinMenu().catch(() => {});
  });
}

// 左栏 / 右栏：最左、最右边缘箭头收起与展开；拖动左栏边框调宽（160–460px），双击恢复默认
function setupSidebarUI() {
  // 其它窗口改了默认知识库文件夹：本窗口跟着更新侧栏标记
  window.addEventListener('storage', (e) => {
    if (e.key !== 'weave.defaultFolder') return;
    state.defaultFolder = e.newValue || '';
    renderMapList();
  });
  els.edgeSideToggle?.addEventListener('click', () => applySidebarCollapsed(!state.sideCollapsed, { persist: !IS_EMBED }));
  els.edgeInspToggle?.addEventListener('click', () => applyInspectorCollapsed(!state.inspCollapsed, { persist: !IS_EMBED }));
  if (!IS_EMBED) window.addEventListener('storage', (e) => {
    if (e.key === INSPECTOR_COLLAPSE_KEY) applyInspectorCollapsed(e.newValue === '1', { persist: false });
    if (e.key === SIDEBAR_COLLAPSE_KEY) applySidebarCollapsed(e.newValue === '1', { persist: false });
  });
  els.sidebarResizer?.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = els.sidebar.getBoundingClientRect().width;
    els.sidebarResizer.classList.add('dragging');
    const onMove = (ev) => {
      const next = Math.min(460, Math.max(160, Math.round(startW + (ev.clientX - startX))));
      els.sidebar.style.width = next + 'px';
      document.documentElement.style.setProperty('--sidebar-w', next + 'px');
    };
    const onUp = () => {
      els.sidebarResizer.classList.remove('dragging');
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      try { localStorage.setItem(SIDEBAR_W_KEY, String(Math.round(els.sidebar.getBoundingClientRect().width))); } catch { /* ignore */ }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  });
  els.sidebarResizer?.addEventListener('dblclick', () => {
    els.sidebar.style.width = '';
    document.documentElement.style.removeProperty('--sidebar-w');
    try { localStorage.removeItem(SIDEBAR_W_KEY); } catch { /* ignore */ }
  });
}

// ---------------- 文字复制（覆盖 MindElixir 的节点 JSON 剪贴板） ----------------
async function copySelectionText() {
  const sel = window.getSelection();
  const text = sel && !sel.isCollapsed ? sel.toString() : '';
  if (!text) { toast('先拖选要复制的文字'); return false; }
  try {
    if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(text);
    else throw new Error('clipboard unavailable');
  } catch {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    } catch { /* ignore */ }
  }
  toast('已复制文字', 1400);
  return true;
}

// ---------------- 节点文字撤销 / 重做（Ctrl+Z / Ctrl+Y 或 Ctrl+Shift+Z） ----------------
// 只记录「节点文字（topic + 富文本标记）」的变化：撤销只回滚文字，不会连带影响节点上的媒体 / 标签 / 链接等资源；
// 没有可撤销的文字修改时，Ctrl+Z / Ctrl+Y 保持原来的后退 / 前进历史跳转（后退 = 上一步打开的文件 / 节点）。
const TEXT_UNDO_LIMIT = 200;
let textUndoStack = [];
let textRedoStack = [];
let pendingTextEdit = null; // { mapId, nodeId, before }：进入编辑时记下原文字，提交时生成撤销记录

function nodeTextSnapshot(nodeObj) {
  const snap = { topic: String(nodeObj?.topic ?? '') };
  if (Array.isArray(nodeObj?.rich) && nodeObj.rich.length) {
    try { snap.rich = JSON.parse(JSON.stringify(nodeObj.rich)); } catch { /* ignore */ }
  }
  return snap;
}
function sameNodeText(a, b) {
  return Boolean(a && b) && a.topic === b.topic && JSON.stringify(a.rich || null) === JSON.stringify(b.rich || null);
}
function clearTextUndoHistory() {
  textUndoStack = [];
  textRedoStack = [];
  pendingTextEdit = null;
  // 结构撤销栈跟文字栈一样按知识图谱隔离：切图后清空
  structUndoStack = [];
  structRedoStack = [];
  pendingRemoveCtx = null;
  pendingMoveCtx = null;
}
function pushTextUndo(entry) {
  if (!entry || sameNodeText(entry.before, entry.after)) return;
  // 纯文字相同（仅富文本归一化差异）时不记录
  if (entry.before.topic === entry.after.topic && !entry.before.rich && !entry.after.rich) return;
  textUndoStack.push(entry);
  if (textUndoStack.length > TEXT_UNDO_LIMIT) textUndoStack.shift();
  textRedoStack = [];
}
function restoreNodeTextSnapshot(nodeId, snap) {
  if (!snap) return false;
  const el = findNodeElement(nodeId);
  if (!el?.nodeObj) return false;
  const node = el.nodeObj;
  node.topic = String(snap.topic ?? '');
  if (snap.rich) node.rich = JSON.parse(JSON.stringify(snap.rich)); else delete node.rich;
  const textEl = el.querySelector(':scope > .text');
  if (textEl) {
    delete textEl.dataset.mlRich;
    textEl.textContent = node.topic;
    if (node.rich) renderRichInto(textEl, node);
  }
  el.classList.toggle('has-text', Boolean(node.topic.trim()));
  try { mind?.linkDiv?.(); } catch { /* ignore */ }
  state.silent = true;
  try { applyNodeEnhancements(); } catch { /* ignore */ }
  state.silent = false;
  syncImageResizer();
  if (state.selectedNodeId === nodeId) renderInspector();
  scheduleSave();
  return true;
}
// ---------------- 结构编辑撤销 / 重做（删除节点 / 拖动换父节点 / 移除链接；Ctrl+Z / Ctrl+Y） ----------------
// 文字撤销优先；没有文字可撤销时撤销结构编辑；都没有才回退历史跳转。
// 与文字栈一样：切换知识图谱时清空；撤销失败（节点 / 位置已变化）不会误改，可回退历史版本。
const STRUCT_UNDO_LIMIT = 20;
let structUndoStack = [];
let structRedoStack = [];
let structReversing = false;
let pendingRemoveCtx = null;
let pendingMoveCtx = null;

function cloneNodeForUndo(node) {
  return JSON.parse(JSON.stringify(node, (k, v) => (k === 'parent' ? undefined : v)));
}
function collectTreeIds(node, out = []) {
  if (!node) return out;
  out.push(String(node.id));
  for (const c of node.children || []) collectTreeIds(c, out);
  return out;
}
function recordBeforeRemove(tpcs) {
  if (structReversing) return true;
  pendingRemoveCtx = null;
  const list = Array.isArray(tpcs) ? tpcs : [];
  const listIds = new Set(list.map((el) => (el?.nodeObj?.id != null ? String(el.nodeObj.id) : '')).filter(Boolean));
  const items = [];
  for (const el of list) {
    const node = el?.nodeObj;
    if (!node) continue;
    const parent = node.parent;
    if (!parent) continue;
    // 父子同时在删除列表：父节点的克隆已含整棵子树，跳过子节点避免重复恢复
    let anc = parent;
    let parentInList = false;
    while (anc) {
      if (listIds.has(String(anc.id))) { parentInList = true; break; }
      anc = anc.parent;
    }
    if (parentInList) continue;
    const index = Array.isArray(parent.children) ? parent.children.indexOf(node) : -1;
    items.push({ data: cloneNodeForUndo(node), parentId: String(parent.id), index: index >= 0 ? index : 0 });
  }
  pendingRemoveCtx = items.length ? { mapId: state.currentMapId, items } : null;
  return true;
}
function recordBeforeMove(fromEls) {
  if (structReversing) return true;
  pendingMoveCtx = null;
  const items = [];
  for (const el of Array.isArray(fromEls) ? fromEls : []) {
    const node = el?.nodeObj;
    const parent = node?.parent;
    if (!node || !parent) continue;
    const index = Array.isArray(parent.children) ? parent.children.indexOf(node) : -1;
    items.push({ id: String(node.id), parentId: String(parent.id), index: index >= 0 ? index : 0 });
  }
  pendingMoveCtx = items.length ? { mapId: state.currentMapId, items } : null;
  return true;
}
function pushStructUndo(entry) {
  if (!entry || structReversing) return;
  structUndoStack.push(entry);
  if (structUndoStack.length > STRUCT_UNDO_LIMIT) structUndoStack.shift();
  structRedoStack = [];
}
function collectSubtreeLinks(items) {
  const mapId = state.currentMapId;
  const ids = new Set();
  for (const it of items) for (const id of collectTreeIds(it.data)) ids.add(id);
  const links = [];
  const seen = new Set();
  const add = (fromMapId, fromNodeId, toMapId, toNodeId) => {
    if (!fromMapId || !fromNodeId || !toMapId || !toNodeId) return;
    if (fromMapId === toMapId && fromNodeId === toNodeId) return;
    const key = `${fromMapId}:${fromNodeId}>${toMapId}:${toNodeId}`;
    if (seen.has(key)) return;
    seen.add(key);
    links.push({ fromMapId, fromNodeId, toMapId, toNodeId });
  };
  for (const src of ids) {
    for (const l of state.links?.[src] || []) {
      if (typeof l?.to !== 'string') continue;
      const sep = l.to.indexOf(':');
      if (sep <= 0) continue;
      add(mapId, src, l.to.slice(0, sep), l.to.slice(sep + 1));
    }
  }
  for (const [src, arr] of Object.entries(state.links || {})) {
    if (ids.has(src) || !Array.isArray(arr)) continue;
    for (const l of arr) {
      if (typeof l?.to !== 'string') continue;
      const sep = l.to.indexOf(':');
      if (sep <= 0) continue;
      const tm = l.to.slice(0, sep);
      const tn = l.to.slice(sep + 1);
      if (tm === mapId && ids.has(tn)) add(mapId, src, mapId, tn);
    }
  }
  for (const tid of ids) {
    const inc = state.incomingLinks?.[tid];
    if (!Array.isArray(inc)) continue;
    for (const b of inc) {
      if (!b?.mapId || !b?.nodeId) continue;
      add(String(b.mapId), String(b.nodeId), mapId, tid);
    }
  }
  return links;
}
function collectSubtreeUrlLinks(items) {
  const out = [];
  for (const it of items) {
    for (const id of collectTreeIds(it.data)) {
      for (const l of state.links?.[id] || []) {
        if (typeof l?.url === 'string' && l.url) out.push({ source: id, entry: JSON.parse(JSON.stringify(l)) });
      }
    }
  }
  return out;
}
async function undoRemoveNodes(entry) {
  const byParent = new Map();
  for (const it of entry.items) {
    if (!byParent.has(it.parentId)) byParent.set(it.parentId, []);
    byParent.get(it.parentId).push(it);
  }
  let any = false;
  let failed = 0;
  for (const [parentId, list] of byParent) {
    const parentEl = findNodeElement(parentId);
    if (!parentEl) { failed += list.length; continue; }
    if (parentEl.nodeObj && parentEl.nodeObj.expanded === false) {
      try { mind.expandNode(parentEl, true, { silent: true }); } catch { /* ignore */ }
    }
    list.sort((a, b) => b.index - a.index); // 同父内从后往前插回，保持原顺序
    for (const it of list) {
      const data = cloneNodeForUndo(it.data);
      const kids = parentEl.nodeObj?.children || [];
      let inserted = false;
      if (it.index < kids.length) {
        const refEl = findNodeElement(String(kids[it.index].id));
        if (refEl) {
          try { mind.insertSibling('before', refEl, data); inserted = true; } catch (err) { console.warn('[weave] 恢复节点插入失败', err); }
        }
      }
      if (!inserted) {
        try { mind.addChild(parentEl, data); inserted = true; } catch (err) { console.warn('[weave] 恢复节点追加失败', err); }
      }
      if (inserted) any = true; else failed += 1;
    }
  }
  if (!any) return false;
  // 恢复节点带来的链接（同图 / 跨图 / 双向；URL 链接）
  const restoredIds = [];
  for (const it of entry.items) collectTreeIds(it.data, restoredIds);
  // 先把恢复的节点写盘：服务端 /api/links 要能找到刚恢复的节点，否则重建链接会 404
  try { await saveNow(); } catch { /* ignore */ }
  try {
    for (const l of entry.links || []) {
      try {
        await api('/api/links', jsonOptions('POST', { from: { mapId: l.fromMapId, nodeId: l.fromNodeId }, to: { mapId: l.toMapId, nodeId: l.toNodeId } }));
      } catch { /* 目标可能已被删：跳过 */ }
    }
    await refreshCurrentLinksFromServer();
    for (const u of entry.urlLinks || []) {
      if (!u?.source || !u?.entry) continue;
      const arr = Array.isArray(state.links[u.source]) ? state.links[u.source] : [];
      if (!arr.some((l) => l?.url === u.entry.url)) { arr.push({ ...u.entry }); state.links[u.source] = arr; }
    }
    for (const id of restoredIds) { try { applyHyperLinks(id); } catch { /* ignore */ } }
    await saveNow();
    try { applyNodeEnhancements(); } catch { /* ignore */ }
  } catch { /* 链接恢复失败不影响节点恢复 */ }
  // 选中第一棵恢复的顶层节点并确保在视野内
  const firstId = String(entry.items[0]?.data?.id || '');
  const firstEl = firstId ? findNodeElement(firstId) : null;
  if (firstEl) {
    try { selectTpc(firstEl); ensureNodeInView(firstEl); } catch { /* ignore */ }
  }
  return failed === 0 || any;
}
function undoMoveNodes(entry) {
  const items = entry.items.slice().sort((a, b) => a.index - b.index);
  let any = false;
  for (const it of items) {
    const nodeEl = findNodeElement(it.id);
    const parentEl = findNodeElement(it.parentId);
    if (!nodeEl || !parentEl) continue;
    if (parentEl.nodeObj && parentEl.nodeObj.expanded === false) {
      try { mind.expandNode(parentEl, true, { silent: true }); } catch { /* ignore */ }
    }
    const kids = (parentEl.nodeObj?.children || []).filter((c) => String(c.id) !== String(it.id));
    let placed = false;
    if (it.index < kids.length) {
      const refEl = findNodeElement(String(kids[it.index].id));
      if (refEl) { try { placed = Boolean(mind.moveNodesBefore([nodeEl], refEl)); } catch { placed = false; } }
    }
    if (!placed) { try { mind.moveNodesIn([nodeEl], parentEl); any = true; } catch { /* ignore */ } } else any = true;
    try { const el = findNodeElement(it.id); if (el) selectTpc(el); } catch { /* ignore */ }
  }
  return any;
}
async function applyUnlinkUndo(entry) {
  if (entry.sub === 'node') {
    try {
      await api('/api/links', jsonOptions('POST', { from: { mapId: entry.mapId, nodeId: entry.nodeId }, to: { mapId: entry.link.mapId, nodeId: entry.link.nodeId } }));
    } catch { return false; }
    await reloadCurrentMapFromServer(entry.mapId, { preserveView: true });
    const el = findNodeElement(entry.nodeId);
    if (el?.nodeObj) {
      if (entry.richBefore) el.nodeObj.rich = JSON.parse(JSON.stringify(entry.richBefore));
      try { applyHyperLinks(entry.nodeId); } catch { /* ignore */ }
      scheduleApply();
      await saveNow();
    }
    return true;
  }
  const node = findNodeElement(entry.nodeId)?.nodeObj;
  if (!node) return false;
  const list = Array.isArray(state.links[entry.nodeId]) ? state.links[entry.nodeId] : [];
  const dup = list.some((l) => (entry.entry?.url ? l?.url === entry.entry.url : entry.entry?.to && l?.to === entry.entry.to));
  if (!dup && entry.entry) { list.push(JSON.parse(JSON.stringify(entry.entry))); state.links[entry.nodeId] = list; }
  if (entry.richBefore) node.rich = JSON.parse(JSON.stringify(entry.richBefore));
  else delete node.rich;
  try { applyHyperLinks(entry.nodeId); } catch { /* ignore */ }
  try { applyNodeEnhancements(); } catch { /* ignore */ }
  scheduleApply();
  await saveNow();
  return true;
}
async function redoRemoveNodes(entry) {
  const els = [];
  for (const it of entry.items) {
    const el = findNodeElement(String(it.data?.id || ''));
    if (el) els.push(el);
  }
  if (!els.length) return false;
  await mind.removeNodes(els);
  return true;
}
function redoMoveNodes(entry) {
  const destEl = entry.destinationId ? findNodeElement(entry.destinationId) : null;
  if (!destEl) return false;
  const els = entry.items.map((it) => findNodeElement(it.id)).filter(Boolean);
  if (!els.length) return false;
  let ok = false;
  try {
    if (entry.mode === 'moveNodesIn') ok = Boolean(mind.moveNodesIn(els, destEl));
    else if (entry.mode === 'moveNodesBefore') ok = Boolean(mind.moveNodesBefore(els, destEl));
    else if (entry.mode === 'moveNodesAfter') ok = Boolean(mind.moveNodesAfter(els, destEl));
  } catch { ok = false; }
  return ok;
}
async function redoUnlinkEntry(entry) {
  if (entry.sub === 'inline') {
    const el = findNodeElement(entry.nodeId);
    if (!el?.nodeObj || !entry.href) return false;
    const next = stripLinks(getNodeRuns(el.nodeObj), entry.href);
    if (hasRichFormat(next)) el.nodeObj.rich = next;
    else delete el.nodeObj.rich;
    try { applyHyperLinks(entry.nodeId); } catch { /* ignore */ }
    try { applyNodeEnhancements(); } catch { /* ignore */ }
    scheduleApply();
    await saveNow();
    try { renderInspector(); } catch { /* ignore */ }
    return true;
  }
  const spec = entry.sub === 'node'
    ? { type: 'node', mapId: entry.link.mapId, nodeId: entry.link.nodeId, label: entry.link.label || '' }
    : { type: 'url', url: entry.href || entry.entry?.url || '', inline: Boolean(entry.inline) };
  return (await removeLink(entry.nodeId, spec, { silent: true })) === true;
}
function undoStructEdit() {
  const entry = structUndoStack.pop();
  if (!entry) return false;
  if (state.currentMapId !== entry.mapId) {
    structUndoStack.push(entry);
    toast('上一次结构编辑属于另一张知识图谱（切图后结构撤销已清空）；这里没有可撤销的结构操作', 2600);
    return true;
  }
  structReversing = true;
  (async () => {
    let ok = false;
    try {
      if (entry.type === 'removeNodes') ok = await undoRemoveNodes(entry);
      else if (entry.type === 'moveNodes') ok = undoMoveNodes(entry);
      else if (entry.type === 'unlink') ok = await applyUnlinkUndo(entry);
    } catch (err) {
      console.warn('[weave] 结构撤销失败', err);
      toast('撤销失败：' + (err?.message || err), 3000);
    } finally {
      structReversing = false;
    }
    if (ok) {
      structRedoStack.push(entry);
      if (structRedoStack.length > STRUCT_UNDO_LIMIT) structRedoStack.shift();
      toast('已撤销：' + (entry.label || '结构编辑') + '（Ctrl+Y 可重做）', 2300);
      try { renderInspector(); } catch { /* ignore */ }
      scheduleSave();
    } else {
      structUndoStack.push(entry);
      toast('撤销失败：节点或位置已变化，可回退到历史版本', 2800);
    }
  })();
  return true;
}
function redoStructEdit() {
  const entry = structRedoStack.pop();
  if (!entry) return false;
  if (state.currentMapId !== entry.mapId) {
    structRedoStack.push(entry);
    toast('上一次结构编辑属于另一张知识图谱（切图后结构重做已清空）', 2400);
    return true;
  }
  structReversing = true;
  (async () => {
    let ok = false;
    try {
      if (entry.type === 'removeNodes') ok = await redoRemoveNodes(entry);
      else if (entry.type === 'moveNodes') ok = redoMoveNodes(entry);
      else if (entry.type === 'unlink') ok = await redoUnlinkEntry(entry);
    } catch (err) {
      console.warn('[weave] 结构重做失败', err);
      toast('重做失败：' + (err?.message || err), 3000);
    } finally {
      structReversing = false;
    }
    if (ok) {
      structUndoStack.push(entry);
      if (structUndoStack.length > STRUCT_UNDO_LIMIT) structUndoStack.shift();
      toast('已重做：' + (entry.label || '结构编辑'), 2200);
      try { renderInspector(); } catch { /* ignore */ }
      scheduleSave();
    } else {
      structRedoStack.push(entry);
      toast('重做失败：节点或位置已变化', 2600);
    }
  })();
  return true;
}
function applyTextUndo(direction) {
  const from = direction < 0 ? textUndoStack : textRedoStack;
  const to = direction < 0 ? textRedoStack : textUndoStack;
  if (!from.length) return false;
  const entry = from[from.length - 1];
  if (state.currentMapId && entry.mapId && entry.mapId !== state.currentMapId) return false;
  const el = findNodeElement(entry.nodeId);
  const expect = direction < 0 ? entry.after : entry.before;
  // 节点已不存在或文字已被别处改动：丢弃过期记录，不误覆盖
  if (!el?.nodeObj || String(el.nodeObj.topic ?? '') !== String(expect?.topic ?? '')) {
    from.pop();
    return false;
  }
  from.pop();
  const target = direction < 0 ? entry.before : entry.after;
  if (!restoreNodeTextSnapshot(entry.nodeId, target)) return false;
  to.push(entry);
  if (to.length > TEXT_UNDO_LIMIT) to.shift();
  toast(direction < 0 ? '已撤销文字修改' : '已重做文字修改', 1800);
  return true;
}

// Ctrl+Z = 撤销节点文字修改（没有时后退历史跳转）；Ctrl+Y / Ctrl+Shift+Z = 重做文字修改（没有时前进历史跳转）
function setupHistoryShortcuts() {
  document.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    const key = String(e.key || '').toLowerCase();
    if (key !== 'z' && key !== 'y') return;
    const ae = document.activeElement;
    const typing = ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.isContentEditable);
    if (typing || document.querySelector('#input-box')) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const forward = key === 'y' || (key === 'z' && e.shiftKey);
    if (applyTextUndo(forward ? 1 : -1)) return;
    if (forward ? redoStructEdit() : undoStructEdit()) return;
    goHistory(forward ? 1 : -1);
  }, true);
}

// 跨窗口通信：星空图谱没有 opener 时也能请求已打开的主视图窗口跳到节点并聚焦
const windowChannel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('mindlink-windows') : null;
let lastFocusAt = Date.now();
window.addEventListener('focus', () => { lastFocusAt = Date.now(); });
function setupWindowChannel() {
  if (!windowChannel) return;
  windowChannel.addEventListener('message', (ev) => {
    const msg = ev.data;
    if (!msg || typeof msg !== 'object') return;
    // 其它窗口请求在「本窗口选中的文字」上建立行内链接（跨窗口建链时由源窗口落地富文本修改）
    if (msg.type === 'link-inline-request' && msg.target === CLIENT_ID) {
      handleRemoteInlineLinkRequest(msg);
      return;
    }
    // 主窗口 ↔ 参考窗口交换显示：实时注册表（各窗口状态变化 / 心跳 / 新窗口加入）
    if ((msg.type === 'swap-view' || msg.type === 'swap-hello') && msg.clientId) {
      if (msg.clientId === CLIENT_ID) return;
      const known = swapPeers.has(msg.clientId);
      rememberSwapPeer(msg);
      // 第一次见到这个窗口（刚打开 / 刚建好）：回一份自己的视图，双方立刻互相可见，不用等心跳
      if (!known && isSwapRole()) broadcastSwapView();
      return;
    }
    if (msg.type === 'swap-bye' && msg.clientId) {
      swapPeers.delete(msg.clientId);
      return;
    }
    // 一问一答兜底：收集各窗口当前看到的图谱 / 节点
    if (msg.type === 'swap-query' && msg.reqId) {
      if (!isSwapRole()) return;
      try {
        windowChannel.postMessage({
          type: 'swap-state', reqId: msg.reqId, clientId: CLIENT_ID,
          role: swapRoleName(), view: currentViewState(),
        });
      } catch { /* ignore */ }
      return;
    }
    if (msg.type === 'swap-state' && msg.reqId) {
      if (msg.clientId && msg.clientId !== CLIENT_ID) rememberSwapPeer({ clientId: msg.clientId, role: msg.role || 'ref', view: msg.view || {} });
      const q = swapQueries.get(msg.reqId);
      if (q && msg.clientId && msg.clientId !== CLIENT_ID) {
        q.list.set(msg.clientId, { clientId: msg.clientId, role: msg.role || 'ref', view: msg.view || {} });
      }
      return;
    }
    if (msg.type === 'swap-apply' && msg.target === CLIENT_ID) {
      const view = msg.view || {};
      const reqId = msg.reqId;
      const fromLabel = msg.fromLabel || '另一个窗口';
      // 串行应用：连续快速交换时排队，避免两次整图挂载互相打断
      swapRemoteChain = swapRemoteChain.then(async () => {
        let ok = false;
        try {
          ok = (await applySwappedView(view)) !== false;
        } catch (err) {
          toast('交换显示失败：' + (err?.message || err), 3200);
        }
        postSwapMessage({ type: 'swap-applied', reqId, clientId: CLIENT_ID, ok });
        if (ok) {
          toast(`已与「${fromLabel}」交换显示：${view.mapTitle || '已切换'}`, 2600);
          try { window.focus(); } catch { /* ignore */ }
        }
      }).catch(() => {});
      return;
    }
    if (msg.type === 'open-node-request') {
      try { windowChannel.postMessage({ type: 'open-node-ack', reqId: msg.reqId, clientId: CLIENT_ID, lastFocusAt }); } catch { /* ignore */ }
      return;
    }
    if (msg.type === 'open-node-command' && msg.target === CLIENT_ID) {
      if (!msg.mapId || !msg.nodeId) return;
      if (!msg.noFocus) { try { window.focus(); } catch { /* ignore */ } }
      jumpTo(msg.mapId, msg.nodeId).then((ok) => {
        try { windowChannel.postMessage({ type: 'open-node-result', reqId: msg.reqId, clientId: CLIENT_ID, ok: ok !== false }); } catch { /* ignore */ }
      }).catch((err) => {
        try { windowChannel.postMessage({ type: 'open-node-result', reqId: msg.reqId, clientId: CLIENT_ID, ok: false, error: err.message }); } catch { /* ignore */ }
      });
      return;
    }
    // 其它窗口保存了这份知识图谱（BroadcastChannel 快速通道；SSE 仍作为兜底）
    if (msg.type === 'map-updated') {
      if (msg.source === CLIENT_ID || !msg.mapId) return;
      invalidateMapTextCache(msg.mapId);
      syncSidebarSoon();
      if (msg.mapId === state.currentMapId) {
        state.pendingExternalMapId = msg.mapId;
        applyPendingExternal();
      }
      return;
    }
    // 另一个窗口正在输入节点文字：先把草稿实时显示出来（正式保存后由整图同步接管）
    if (msg.type === 'node-edit-draft') {
      if (msg.source === CLIENT_ID || !msg.mapId || msg.mapId !== state.currentMapId) return;
      const el = msg.nodeId ? findNodeElement(msg.nodeId) : null;
      if (!el || state.editingNodeId === msg.nodeId) return;
      const textEl = el.querySelector(':scope > .text');
      if (!textEl) return;
      if (msg.cancel) {
        if (el.dataset.draftOrig != null) textEl.textContent = el.dataset.draftOrig;
        delete el.dataset.draftOrig;
        delete el.dataset.draftTopic;
        return;
      }
      if (typeof msg.topic !== 'string') return;
      if (el.dataset.draftOrig == null) el.dataset.draftOrig = textEl.textContent || '';
      if (textEl.textContent !== msg.topic) textEl.textContent = msg.topic;
      el.dataset.draftTopic = '1';
      return;
    }
    // 独立窗口（星空图谱 / 参考窗 / 说明 / 播放器）请求「拼入主窗口」：由主窗口停靠接管
    if (msg.type === 'dock-panel-request') {
      if (IS_EMBED || IS_REF || !dock) return; // 只有主窗口担任宿主
      const kind = msg.panel?.kind;
      if (!['graph', 'ref', 'help', 'doc'].includes(kind)) return;
      try {
        if (kind === 'graph') {
          const p = msg.panel.params || {};
          openDockPanel('graph', { follow: p.follow === true, mapId: p.mapId || state.currentMapId || '', scope: p.scope || '' }, { reuse: false });
        } else {
          openDockPanel(kind, msg.panel.params || {}, { reuse: false });
        }
        try { window.focus(); } catch { /* ignore */ }
        try { windowChannel.postMessage({ type: 'dock-panel-result', reqId: msg.reqId, ok: true, clientId: CLIENT_ID }); } catch { /* ignore */ }
      } catch (err) {
        try { windowChannel.postMessage({ type: 'dock-panel-result', reqId: msg.reqId, ok: false, error: err?.message || String(err), clientId: CLIENT_ID }); } catch { /* ignore */ }
      }
      return;
    }
    // 星空图谱（无 opener 的独立窗口）让已打开的主视图切换到某个文件
    if (msg.type === 'open-map-request') {
      try { windowChannel.postMessage({ type: 'open-map-ack', reqId: msg.reqId, clientId: CLIENT_ID, lastFocusAt }); } catch { /* ignore */ }
      return;
    }
    if (msg.type === 'open-map-command' && msg.target === CLIENT_ID) {
      if (!msg.mapId) return;
      try { window.focus(); } catch { /* ignore */ }
      Promise.resolve(openMap(msg.mapId, { pushHistory: true })).then(() => {
        try { windowChannel.postMessage({ type: 'open-map-result', reqId: msg.reqId, clientId: CLIENT_ID, ok: true }); } catch { /* ignore */ }
      }).catch((err) => {
        try { windowChannel.postMessage({ type: 'open-map-result', reqId: msg.reqId, clientId: CLIENT_ID, ok: false, error: err?.message || String(err) }); } catch { /* ignore */ }
      });
    }
  });
}

// 是否真的正在编辑节点文字：以页面里存在编辑框为准。
// 库里「没改文字直接失焦」「清空文字提交」都不会 fire finishEdit，state.editingNodeId 会残留成"幽灵编辑中"，
// 导致之后每次保存都被当成正在输入而卡住 / 一直重试。
function editingTextNow() {
  const hasBox = Boolean(document.getElementById('input-box'));
  if (!hasBox && state.editingNodeId) state.editingNodeId = null;
  return hasBox;
}

// 编辑框从页面消失即视为编辑结束（兜底清掉残留的 editingNodeId 并恢复节点增强渲染）
function setupEditEndWatch() {
  if (typeof MutationObserver === 'undefined' || !document.body) return;
  const check = () => {
    if (!state.editingNodeId) return;
    if (document.getElementById('input-box')) { fitEditBoxToNode(); return; }
    state.editingNodeId = null;
    pendingTextEdit = null;
    scheduleApply();
  };
  try { new MutationObserver(check).observe(document.body, { childList: true, subtree: true }); } catch { /* ignore */ }
  document.addEventListener('focusin', check, true);
}

// 允许节点没有文字（只有图片 / 视频 / 附件）：MindElixir 编辑提交遇到空字符串会直接忽略（topic 改不回空），
// 这里在编辑框失焦后补提交一次空 topic；按 Esc 取消时库会先把原文字写回编辑框，读到的不为空，不会误触发。
function setupEmptyTopicCommit() {
  // 必须用 blur 捕获阶段：库的 blur 处理器会先 n.remove() 把编辑框移出文档，之后的 focusout 不再派发（读不到）
  document.addEventListener('blur', (e) => {
    const box = e.target;
    if (!(box instanceof Element) || box.id !== 'input-box') return;
    const id = state.editingNodeId;
    if (!id) return;
    const raw = String(box.innerText ?? '').replace(/\u00a0/g, ' ').trim();
    if (raw) return; // 有文字：交给库自己的 onCommit
    const elNow = findNodeElement(id);
    const beforeSnap = pendingTextEdit?.nodeId === id ? pendingTextEdit.before : (elNow?.nodeObj ? nodeTextSnapshot(elNow.nodeObj) : null);
    const mapIdNow = pendingTextEdit?.mapId || state.currentMapId;
    setTimeout(() => {
      if (document.getElementById('input-box')) return; // 又进入了编辑状态
      const el = findNodeElement(id);
      if (state.editingNodeId === id) state.editingNodeId = null; // 库空提交不 fire finishEdit，这里补上
      if (pendingTextEdit?.nodeId === id) pendingTextEdit = null;
      if (!el?.nodeObj) return;
      if (String(el.nodeObj.topic ?? '') === '') return;
      const before = beforeSnap || nodeTextSnapshot(el.nodeObj);
      el.nodeObj.topic = '';
      delete el.nodeObj.rich;
      // 清空全部文字同样记入文字撤销栈（库对空提交不触发 finishEdit）
      pushTextUndo({ mapId: mapIdNow, nodeId: id, before, after: nodeTextSnapshot(el.nodeObj) });
      const textEl = el.querySelector(':scope > .text');
      if (textEl) { textEl.textContent = ''; delete textEl.dataset.mlRich; }
      try { mind?.linkDiv?.(); } catch { /* ignore */ }
      scheduleApply();
      if (!state.silent) scheduleSave();
      if (state.selectedNodeId === id) renderInspector();
    }, 0);
  }, true);
}

// 节点文字编辑中的实时草稿同步：同浏览器多窗口（含参考窗 / 停靠面板 iframe）立即看到正在输入的文字
let draftTimer = null;
function setupLiveDraftSync() {
  if (!windowChannel) return;
  const send = (topic, extra = {}) => {
    if (!state.currentMapId || !state.editingNodeId) return;
    try {
      windowChannel.postMessage({ type: 'node-edit-draft', mapId: state.currentMapId, nodeId: state.editingNodeId, topic, source: CLIENT_ID, ...extra });
    } catch { /* ignore */ }
  };
  document.addEventListener('input', (e) => {
    if (!e.target || e.target.id !== 'input-box' || !state.editingNodeId) return;
    const text = String(e.target.innerText ?? '').replace(/\u00a0/g, ' ').trim();
    clearTimeout(draftTimer);
    draftTimer = setTimeout(() => send(text), 60);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !state.editingNodeId) return;
    if (!document.querySelector('#input-box')) return;
    clearTimeout(draftTimer);
    send(null, { cancel: true });
  }, true);
}

// ============================================================
// 停靠布局（Unity 风格工作区）：星空图谱 / 参考视图 / 使用说明 / 资料窗口 都能拼进主窗口或独立
// ============================================================
let dock = null;
let dockMenuEl = null;
let promptResolve = null;

function openPrompt({ title = '输入', value = '', placeholder = '', tip = '', okText = '确定' } = {}) {
  return new Promise((resolve) => {
    if (!els.promptModal) { resolve(null); return; }
    promptResolve = resolve;
    els.promptTitle.textContent = title;
    els.promptInput.value = value || '';
    els.promptInput.placeholder = placeholder || '';
    els.promptTip.textContent = tip || '';
    els.promptTip.classList.toggle('hidden', !tip);
    els.promptOk.textContent = okText;
    els.promptModal.classList.remove('hidden');
    setTimeout(() => { try { els.promptInput.focus(); els.promptInput.select(); } catch { /* ignore */ } }, 20);
  });
}
function closePrompt(result) {
  els.promptModal?.classList.add('hidden');
  const r = promptResolve;
  promptResolve = null;
  if (r) r(result);
}
function setupPromptModal() {
  if (!els.promptModal) return;
  els.promptOk.addEventListener('click', () => closePrompt(els.promptInput.value.trim()));
  els.promptCancel.addEventListener('click', () => closePrompt(null));
  els.promptClose.addEventListener('click', () => closePrompt(null));
  els.promptModal.addEventListener('mousedown', (e) => { if (e.target === els.promptModal) closePrompt(null); });
  els.promptInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); closePrompt(els.promptInput.value.trim()); }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePrompt(null); }
  });
}

function graphPanelUrl(panel) {
  const params = panel?.params || {};
  const q = new URLSearchParams({ embed: '1' });
  const mapId = params.follow !== false ? (state.currentMapId || params.mapId || '') : (params.mapId || '');
  if (mapId) q.set('mapId', mapId);
  const from = params.from && params.from !== mapId ? params.from : '';
  if (from) q.set('from', from);
  if (params.scope) q.set('scope', params.scope);
  return '/graph?' + q.toString();
}

function refPanelUrl(panel) {
  const params = panel?.params || {};
  const q = new URLSearchParams({ embed: '1', ref: '1' });
  if (params.mapId) q.set('mapId', params.mapId);
  if (params.nodeId) q.set('nodeId', params.nodeId);
  return '/?' + q.toString();
}

/** 当前文件切换 / 改名后，让所有「跟随当前文件」的停靠星空图谱面板同步刷新（附带跳转来源 from：给来源文件加橙色描边 +「来自」标记） */
function syncDockedGraphs(mapId, from = null) {
  if (!dock || !mapId) return;
  const nextFrom = from && from !== mapId ? from : '';
  for (const p of dock.panels.values()) {
    if (p.kind !== 'graph') continue;
    if (p.params?.follow === false) continue;
    p.params = { ...(p.params || {}), from: nextFrom };
    try {
      if (p.api?.setMap) p.api.setMap(mapId, { from: nextFrom });
      else if (p.frame) p.frame.contentWindow?.__neuronGraph?.setMap?.(mapId, { from: nextFrom });
    } catch { /* ignore */ }
  }
}

function registerDockKinds() {
  dock.registerKind('map', {
    icon: 'wi-target', title: '知识图谱', permanent: true,
    create(panel, body) {
      els.mapPanel.classList.remove('map-panel-src');
      body.appendChild(els.mapPanel);
      return {
        onShow() {
          setTimeout(() => {
            try { if (state.enhancePending) applyNodeEnhancements(); } catch { /* ignore */ }
            if (mind && state.autoFitView) { try { fitCanvasView(); } catch { /* ignore */ } }
          }, 30);
        },
        onResize() { if (mind && state.autoFitView) { try { fitCanvasView(); } catch { /* ignore */ } } },
      };
    },
  });

  dock.registerKind('graph', {
    icon: 'wi-globe', title: '星空图谱',
    create(panel, body) {
      const frame = document.createElement('iframe');
      frame.className = 'dock-frame';
      frame.title = 'Weave 星空图谱';
      frame.src = graphPanelUrl(panel);
      body.appendChild(frame);
      panel.frame = frame;
      const applyMap = (mapId, opts = {}) => {
        if (!mapId || panel.params?.follow === false) return;
        const nextFrom = opts?.from && opts.from !== mapId ? opts.from : '';
        panel.params = { ...(panel.params || {}), mapId, from: nextFrom };
        try {
          const g = frame.contentWindow?.__neuronGraph;
          if (g && typeof g.setMap === 'function') { g.setMap(mapId, { from: nextFrom }); return; }
        } catch { /* ignore */ }
        frame.src = graphPanelUrl(panel);
      };
      frame.addEventListener('load', () => {
        try {
          const target = panel.params?.follow === false ? panel.params?.mapId : (state.currentMapId || panel.params?.mapId);
          if (target) frame.contentWindow?.__neuronGraph?.setMap?.(target, { from: panel.params?.from || '' });
        } catch { /* ignore */ }
      });
      return {
        setMap: applyMap,
        update(params = {}) {
          panel.params = { ...(panel.params || {}), ...params };
          frame.src = graphPanelUrl(panel);
        },
        onShow() { try { frame.contentWindow?.__neuronGraph?.refresh?.(); } catch { /* ignore */ } },
        destroy() { frame.remove(); },
      };
    },
    standalone(panel) {
      const params = panel.params || {};
      const q = new URLSearchParams();
      const mapId = params.follow === false ? (params.mapId || '') : (state.currentMapId || params.mapId || '');
      if (mapId) q.set('mapId', mapId);
      if (mapId) {
        const from = params.follow === false ? (params.from || '') : (state.jumpFrom || '');
        if (from && from !== mapId) q.set('from', from);
      }
      if (params.scope) q.set('scope', params.scope);
      return { url: '/graph' + (q.toString() ? '?' + q.toString() : '') };
    },
  });

  dock.registerKind('ref', {
    icon: 'wi-bookmark', title: '参考视图',
    create(panel, body) {
      const frame = document.createElement('iframe');
      frame.className = 'dock-frame';
      frame.title = 'Weave 参考视图';
      frame.src = refPanelUrl(panel);
      body.appendChild(frame);
      return {
        update(params = {}) {
          panel.params = { ...(panel.params || {}), ...params };
          frame.src = refPanelUrl(panel);
        },
        destroy() { frame.remove(); },
      };
    },
    standalone(panel) {
      const params = panel.params || {};
      const q = new URLSearchParams({ ref: '1' });
      if (params.mapId) q.set('mapId', params.mapId);
      if (params.nodeId) q.set('nodeId', params.nodeId);
      return { url: '/?' + q.toString() };
    },
  });

  dock.registerKind('guide', {
    icon: 'wi-play', title: '新手指引',
    create(panel, body) {
      const frame = document.createElement('iframe');
      frame.className = 'dock-frame';
      frame.title = 'Weave 新手指引';
      frame.src = '/static/guide.html?embed=1';
      body.appendChild(frame);
      return { destroy() { frame.remove(); } };
    },
    standalone() { return { url: '/static/guide.html' }; },
  });

  dock.registerKind('help', {
    icon: 'wi-md', title: '使用说明',
    create(panel, body) {
      const frame = document.createElement('iframe');
      frame.className = 'dock-frame';
      frame.title = 'Weave 使用说明';
      frame.src = '/help?embed=1';
      body.appendChild(frame);
      return { destroy() { frame.remove(); } };
    },
    standalone() { return { url: '/help' }; },
  });

  registerDocPanelKind();
}

/** 打开（或复用）一个停靠面板。kind: graph / ref / help / doc */
function openDockPanel(kind, params = {}, opts = {}) {
  if (!dock) return null;
  // 参考视图本身不能嵌套在参考窗 / 内嵌视图里（避免无限套娃），只在主窗口拼入
  if (kind === 'ref' && (IS_REF || IS_EMBED)) {
    toast('参考视图只在主窗口拼入（「布局 ▾ → 参考视图」）；当前已是参考窗口');
    return null;
  }
  if (kind === 'graph') {
    const existing = [...dock.panels.values()].find((p) => p.kind === 'graph' && params.follow !== false && p.params?.follow !== false);
    if (existing && opts.reuse !== false) {
      dock.focus(existing.id);
      return existing;
    }
    const p = dock.open('graph', { follow: params.follow !== false, mapId: params.mapId || '', scope: params.scope || '' }, { title: '星空图谱' });
    return p;
  }
  if (kind === 'guide') {
    const existing = [...dock.panels.values()].find((p) => p.kind === 'guide');
    if (existing && opts.reuse !== false) { dock.focus(existing.id); return existing; }
    return dock.open('guide', {}, { title: '新手指引' });
  }
  if (kind === 'help') {
    const existing = [...dock.panels.values()].find((p) => p.kind === 'help');
    if (existing && opts.reuse !== false) { dock.focus(existing.id); return existing; }
    return dock.open('help', {}, { title: '使用说明' });
  }
  if (kind === 'ref') {
    const p = dock.open('ref', { mapId: params.mapId || null, nodeId: params.nodeId || null }, { title: '参考视图' + (params.title ? ' · ' + params.title : '') });
    return p;
  }
  if (kind === 'doc') return openDocPanel(params, { ...opts, inPlace: true });
  return null;
}

// ---------------- 内置布局模板（一键摆好分屏；之后可拖标签 / 分隔条微调，也可另存为布局方案） ----------------
function layoutGroupNode(id, tabs) {
  return { type: 'group', id, tabs: tabs.slice(), active: tabs[tabs.length - 1] };
}
function layoutSplitNode(id, dir, children, sizes) {
  return { type: 'split', id, dir, children, sizes: sizes.slice() };
}
function layoutPanelDef(kind) {
  if (kind === 'graph') return { id: 'tpl-graph', kind: 'graph', title: '星空图谱', params: { follow: true, mapId: '', scope: '' } };
  if (kind === 'ref') return { id: 'tpl-ref', kind: 'ref', title: '参考视图', params: { mapId: null, nodeId: null } };
  if (kind === 'doc') return { id: 'tpl-doc', kind: 'doc', title: '资料窗口', params: { slot: true } };
  return null;
}
function tplMap() { return layoutGroupNode('tpl-map', ['map']); }
function tplGroup(kind) { return layoutGroupNode('tpl-g-' + kind, ['tpl-' + kind]); }
function tplRightColumn(bottomKind) {
  // 右侧上下分屏：上 = 资料窗口（内嵌查看窗口，打开资料自动在这里显示），下 = 星空图谱或参考视图
  return layoutSplitNode('tpl-right', 'col', [tplGroup('doc'), tplGroup(bottomKind)], [0.52, 0.48]);
}
const LAYOUT_TEMPLATES = [
  {
    id: 'solo',
    icon: 'target',
    label: '只知识图谱（默认铺满）',
    hint: '只保留知识图谱，一屏铺满（关闭所有附加面板）',
    toast: '已切换为：只知识图谱（铺满）',
    build: () => ({ layout: tplMap(), panels: [] }),
  },
  {
    id: 'graph-right',
    icon: 'globe',
    label: '左知识图谱 · 右星空图谱',
    hint: '知识图谱 58% | 星空图谱 42%（星空图谱跟随当前文件切换）',
    toast: '已切换为：左知识图谱 · 右星空图谱（可拖动中间分隔条调节大小）',
    build: () => ({
      layout: layoutSplitNode('tpl-root', 'row', [tplMap(), tplGroup('graph')], [0.58, 0.42]),
      panels: [layoutPanelDef('graph')],
    }),
  },
  {
    id: 'ref-right',
    icon: 'bookmark',
    label: '左知识图谱 · 右参考视图',
    hint: '知识图谱 58% | 参考视图 42%（右侧可搜索全部 Weave、可编辑，实时同步）',
    toast: '已切换为：左知识图谱 · 右参考视图（右侧可搜索全部 Weave，编辑实时同步）',
    build: () => ({
      layout: layoutSplitNode('tpl-root', 'row', [tplMap(), tplGroup('ref')], [0.58, 0.42]),
      panels: [layoutPanelDef('ref')],
    }),
  },
  {
    id: 'doc-graph',
    icon: 'doc',
    label: '左知识图谱 · 右上资料窗口 · 右下星空图谱',
    hint: '知识图谱在左铺满；右上资料窗口（Shift+单击视频、单击图片 / 文档即在这里打开）；右下星系图（星空图谱，跟随当前文件）',
    star: true,
    build: () => ({
      layout: layoutSplitNode('tpl-root', 'row', [tplMap(), tplRightColumn('graph')], [0.58, 0.42]),
      panels: [layoutPanelDef('doc'), layoutPanelDef('graph')],
    }),
  },
  {
    id: 'doc-ref',
    icon: 'bookmark',
    label: '左知识图谱 · 右上资料窗口 · 右下参考视图',
    hint: '知识图谱在左铺满；右上资料窗口；右下参考视图（可搜索 / 编辑其它 Weave，实时同步）',
    star: true,
    build: () => ({
      layout: layoutSplitNode('tpl-root', 'row', [tplMap(), tplRightColumn('ref')], [0.58, 0.42]),
      panels: [layoutPanelDef('doc'), layoutPanelDef('ref')],
    }),
  },
  {
    id: 'graph-ref',
    icon: 'globe',
    label: '左知识图谱 · 右上星空图谱 · 右下参考视图',
    hint: '知识图谱在左铺满；右侧上面星系图、下面参考视图（不占资料窗口位置）',
    build: () => ({
      layout: layoutSplitNode('tpl-root', 'row', [tplMap(), layoutSplitNode('tpl-right', 'col', [tplGroup('graph'), tplGroup('ref')], [0.5, 0.5])], [0.58, 0.42]),
      panels: [layoutPanelDef('graph'), layoutPanelDef('ref')],
    }),
  },
  {
    id: 'triple',
    icon: 'expand',
    label: '三栏（带鱼屏）：左知识图谱 · 中参考视图 · 右星空图谱',
    hint: '适合超宽 / 带鱼屏：知识图谱 42% | 参考视图 29% | 星空图谱 29%',
    build: () => ({
      layout: layoutSplitNode('tpl-root', 'row', [tplMap(), tplGroup('ref'), tplGroup('graph')], [0.42, 0.29, 0.29]),
      panels: [layoutPanelDef('ref'), layoutPanelDef('graph')],
    }),
  },
];

/** 打开 / 聚焦「资料窗口」槽位（还没放入内容时显示引导；之后打开资料都在这里显示） */
function openDocSlot(opts = {}) {
  if (!dock) return null;
  const wantFloat = opts.float === true;
  const slots = [...dock.panels.values()].filter((p) => p.kind === 'doc' && p.params?.slot);
  const same = slots.find((p) => Boolean(p.float) === wantFloat);
  if (same) { dock.focus(same.id); flashDocPanel(same); return same; }
  const other = slots[0];
  if (other) {
    if (wantFloat) dock.float(other.id); else dock.dock(other.id);
    dock.focus(other.id);
    flashDocPanel(other);
    return other;
  }
  const p = dock.open('doc', { slot: true }, { title: '资料窗口', float: wantFloat || undefined });
  if (p) {
    dock.saveNow();
    toast(wantFloat
      ? '已打开浮动资料窗口：Shift+单击视频（或单击图片 / 文档）就会在这里打开'
      : '已打开资料窗口：之后 Shift+单击视频、单击图片 / 文档就会在这里打开');
  }
  return p;
}

/** 应用内置布局模板：重新排好分屏；如果原来的资料窗口已经打开着资料，切到带资料窗口的模板时把内容带过去 */
function applyLayoutTemplate(id) {
  if (!dock) return false;
  const tpl = LAYOUT_TEMPLATES.find((t) => t.id === id);
  if (!tpl) return false;
  const prevSlot = [...dock.panels.values()].find((p) => p.kind === 'doc' && p.params?.slot);
  const built = tpl.build();
  if (prevSlot?.params?.docKind) {
    for (const def of built.panels) {
      if (def.kind === 'doc' && def.params?.slot) {
        def.params = { ...prevSlot.params, slot: true };
        def.title = '资料窗口 · ' + docTitleText(prevSlot.params.title || '资料');
      }
    }
  }
  let toastText = tpl.toast || `已切换布局：${tpl.label}`;
  // 带右侧 / 下方面板的模板：顺手收起「节点」右侧面板，让左边知识图谱画布占满整列（点顶栏「◧ 节点」可随时展开）
  if (tpl.id !== 'solo' && !state.inspCollapsed) {
    try {
      applyInspectorCollapsed(true, { persist: true });
      toastText += '（已收起节点面板，点顶栏「◧ 节点」可展开）';
    } catch { /* ignore */ }
  }
  dock.restore(built);
  dock.saveNow();
  syncDockedGraphs(state.currentMapId, state.jumpFrom);
  toast(toastText);
  return true;
}

async function saveDockLayoutPrompt() {
  const name = await openPrompt({
    title: '保存当前布局',
    placeholder: '例如：带鱼屏 · 知识图谱 + 星空图谱 + 参考视图',
    tip: '保存当前所有面板的停靠位置、分屏大小和浮动窗位置；之后在「布局 ▾ → 读取布局」里一键恢复。',
    okText: '保存布局',
  });
  if (!name) return;
  dock.savePreset(name);
  toast(`已保存布局「${name}」`);
}

function closeDockMenu() {
  if (dockMenuEl) { dockMenuEl.remove(); dockMenuEl = null; }
}

function fillDockMenu(menu, { close = closeDockMenu, reopen = openDockMenu } = {}) {
  if (!dock) return;
  const addLabel = (text) => menu.appendChild(make('div', 'dm-label', text));
  const addSep = () => menu.appendChild(make('div', 'dm-sep'));
  // 菜单行统一「soft-clay 图标 + 文字」，说明只在悬停时出现（data-tip）
  const addItem = (icon, text, fn, tip = '', cls = '') => {
    const b = make('button', 'dm-item' + (cls ? ' ' + cls : ''));
    b.type = 'button';
    b.appendChild(wi(icon, 'dm-ico'));
    b.appendChild(document.createTextNode(text));
    if (tip) b.dataset.tip = tip;
    b.addEventListener('click', (e) => { e.stopPropagation(); close(); fn(); });
    menu.appendChild(b);
    return b;
  };
  addLabel('拼入面板（可按住标签页拖动分屏 / 拖出浮动）');
  addItem('globe', '星空图谱（跟随当前文件）', () => openDockPanel('graph', { follow: true }), '只画跳转双链的关联视图，和知识图谱互补；随当前文件切换自动刷新');
  addItem('bookmark', '参考视图（可搜索全部资料）', () => openDockPanel('ref'), '内嵌一个完整工作窗口：可搜索、可编辑，修改实时同步到主窗口与其它窗口');
  addItem('md', '使用说明', () => openDockPanel('help'), '把使用说明作为面板拼进主窗口');
  addItem('doc', '资料窗口（内嵌查看窗口）', () => openDocSlot(), '停靠的资料窗口：之后 Shift+单击视频、单击图片 / 文档就会直接在这里打开');
  addSep();
  addLabel('一键布局模板（点一下摆好分屏 · 之后可继续拖标签 / 分隔条微调，也可另存为方案）');
  for (const tpl of LAYOUT_TEMPLATES) {
    addItem(tpl.icon || 'expand', tpl.label, () => applyLayoutTemplate(tpl.id), tpl.hint, tpl.star ? 'dm-star' : '');
  }
  addSep();
  addLabel('布局（自动记住上次布局）');
  addItem('download', '保存当前布局…', () => saveDockLayoutPrompt(), '把当前分屏 / 面板 / 浮动窗位置保存成命名方案');
  const presets = dock.listPresets();
  if (presets.length) {
    for (const pr of presets) {
      const row = make('div', 'dm-preset');
      const it = make('button', 'dm-item');
      it.type = 'button';
      it.appendChild(wi('folder', 'dm-ico'));
      it.appendChild(document.createTextNode(pr.name));
      it.dataset.tip = '读取这个布局';
      it.addEventListener('click', (e) => {
        e.stopPropagation(); close();
        if (dock.applyPreset(pr.name)) toast(`已读取布局「${pr.name}」`);
      });
      row.appendChild(it);
      const del = make('button', 'dm-x');
      del.type = 'button';
      del.appendChild(wi('close', 'no-mr'));
      del.dataset.tip = `删除布局「${pr.name}」`;
      del.addEventListener('click', (e) => {
        e.stopPropagation();
        dock.deletePreset(pr.name);
        close();
        reopen();
        toast(`已删除布局「${pr.name}」`);
      });
      row.appendChild(del);
      menu.appendChild(row);
    }
  } else {
    menu.appendChild(make('div', 'dm-empty', '还没有保存的布局方案：摆好分屏后点「保存当前布局…」。'));
  }
  addSep();
  addItem('refresh', '重置为默认布局（只留知识图谱）', () => {
    dock.reset();
    toast('已重置为默认布局（只留知识图谱）');
  }, '关闭所有附加面板，知识图谱重新铺满主窗口', 'dm-danger');
}

function openDockMenu() {
  closeFileMenu();
  closeHelpMenu();
  closeWindowMenu();
  closeDockMenu();
  if (!dock) return;
  const menu = make('div', 'dock-menu');
  fillDockMenu(menu, { close: closeDockMenu, reopen: openDockMenu });
  document.body.appendChild(menu);
  const anchor = els.btnDock || els.btnMore;
  const r = anchor?.getBoundingClientRect?.() || { left: 200, bottom: 100 };
  menu.style.left = Math.max(8, Math.min(r.left, window.innerWidth - menu.offsetWidth - 8)) + 'px';
  menu.style.top = Math.min(r.bottom + 6, window.innerHeight - menu.offsetHeight - 8) + 'px';
  dockMenuEl = menu;
}

function setupDockUI() {
  els.btnDock?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (dockMenuEl) closeDockMenu();
    else openDockMenu();
  });
  document.addEventListener('pointerdown', (e) => {
    if (!dockMenuEl) return;
    if (dockMenuEl.contains(e.target) || els.btnDock?.contains(e.target)) return;
    closeDockMenu();
  }, true);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && dockMenuEl) { closeDockMenu(); e.stopPropagation(); }
  }, true);
}

function initDock() {
  // 只有主窗口持久化停靠布局：
  // - 内嵌视图（?embed=1，停靠的参考视图 / 说明页 iframe）不读取也不写入，只显示知识图谱本身（否则会恢复主窗口的布局，拼出「参考视图里再套参考视图」）
  // - 独立参考窗用 sessionStorage 各存各的，不覆盖主窗口布局
  const embed = IS_EMBED || IS_DOCWIN;
  const store = embed ? null : (IS_REF ? window.sessionStorage : window.localStorage);
  dock = createDock({
    layoutEl: els.dockLayout,
    floatEl: els.dockFloatLayer,
    dropMark: els.dockDropMark,
    storage: store,
    presetsStorage: store,
    storageKey: IS_REF ? 'mindlink.dockLayout.ref.v1' : 'mindlink.dockLayout.v1',
    presetsKey: IS_REF ? 'mindlink.dockPresets.ref.v1' : 'mindlink.dockPresets.v1',
    persist: !embed,
    onChange: () => {},
  });
  registerDockKinds();
  dock.init();
  window.__dock = dock;
  if (IS_EMBED) document.body.classList.add('embed');
  if (IS_DOCWIN) document.body.classList.add('docwin-mode');
  setupDockUI();
}

// ============================================================
// 底部书签页（每个文件各自保存）：书签 = 节点 + 当时的缩放位置；可翻页 / 改名 / 删除 / 更新位置 / 排序整理
// ============================================================
const BOOKMARK_PAGE_SIZE = 20; // 彩色小书签很紧凑：一页可放 20 个（搜不到时用搜索栏按名称 / 节点标题查）
const BOOKMARK_DRAG_MIME = 'text/mindlink-bookmark';
// 书签颜色（按当前页顺序轮换，保证相邻书签颜色不同）
const BOOKMARK_COLORS = ['#e07a3f', '#3f8f63', '#4a7fc1', '#8a63c9', '#c9506f', '#b98a1f', '#2f9e9a', '#6d7f4a'];
let bmMenuEl = null;
let bmMenuCleanup = null;

function bookmarkById(id) { return (state.bookmarks || []).find((b) => b.id === id) || null; }
function bookmarksForNode(nodeId) { return (state.bookmarks || []).filter((b) => b.nodeId === nodeId); }
function bookmarkPagesCount() { return Math.max(1, Math.ceil((state.bookmarks?.length || 0) / BOOKMARK_PAGE_SIZE)); }
function bookmarkPageOfIndex(i) { return Math.floor(Math.max(0, i) / BOOKMARK_PAGE_SIZE); }
function nodeTopicOf(nodeId) { return findNodeElement(nodeId)?.nodeObj?.topic || ''; }
function bookmarkQueryText() { return String(state.bookmarkQuery || '').trim(); }
function bookmarkMatches(bm, q) {
  if (!q) return true;
  const s = q.toLowerCase();
  return String(bm?.name || '').toLowerCase().includes(s) || String(nodeTopicOf(bm?.nodeId) || '').toLowerCase().includes(s);
}
/** 搜索书签：返回 [{ bm, idx }]（idx 是它在完整书签列表里的下标，右键整理仍然有效） */
function searchBookmarkEntries() {
  const q = bookmarkQueryText();
  const out = [];
  (state.bookmarks || []).forEach((bm, idx) => { if (bookmarkMatches(bm, q)) out.push({ bm, idx }); });
  return out;
}
function clampBookmarkPage() {
  const pages = bookmarkPagesCount();
  state.bookmarkPage = Math.min(Math.max(0, Number(state.bookmarkPage) || 0), pages - 1);
  return state.bookmarkPage;
}

function captureBookmarkView(nodeId) {
  const view = { x: 0, y: 0, scale: Number(mind?.scaleVal) || 1, dx: 0, dy: 0 };
  const el = findNodeElement(nodeId);
  const canvas = els.map?.getBoundingClientRect();
  if (el && canvas && canvas.width && canvas.height) {
    const r = el.getBoundingClientRect();
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const mx = canvas.left + canvas.width / 2, my = canvas.top + canvas.height / 2;
    view.dx = Math.round(cx - mx);
    view.dy = Math.round(cy - my);
    const tr = readCanvasView();
    view.x = Math.round(tr.x);
    view.y = Math.round(tr.y);
  }
  return view;
}

/** 跳到书签：选中它指向的节点，并恢复当时「节点在屏幕上的相对位置 + 缩放」 */
async function jumpToBookmark(bm) {
  if (!bm || !state.currentMapId || !mind) return false;
  let el = findNodeElement(bm.nodeId);
  if (!el) {
    const data = serializeCurrentData();
    if (!findInData(data.nodeData, bm.nodeId)) { toast('书签对应的节点已不存在（可能已被删除）'); return false; }
    const changed = expandPath(data.nodeData, bm.nodeId);
    if (changed) {
      state.silent = true;
      try { mind.refresh(data); } catch { /* ignore */ }
      state.silent = false;
      applyNodeEnhancements();
      el = findNodeElement(bm.nodeId);
    }
  }
  if (!el) { toast('书签对应的节点已不存在（可能已被删除）'); return false; }
  // 关键：不要走 MindElixir 的 scrollIntoView 平移动画（选中的节点离屏时它会触发 0.3s transition，
  // 在动画未结束时测量节点坐标会算错偏移 → 跳过去「乱飞」）。这里直接定位 + 临时关掉画布过渡。
  const transformEl = getMapTransformEl();
  state.autoFitView = false;
  state.lastFocus = null;
  if (transformEl) transformEl.style.transition = 'none';
  state.selectedNodeId = bm.nodeId;
  try { mind.selectNode(el, false); } catch { /* ignore */ }
  renderInspector();
  syncImageResizer();
  if (transformEl) { transformEl.style.transition = 'none'; void transformEl.offsetWidth; }
  const view = bm.view || {};
  const scale = Math.min(Number(mind.scaleMax) || 2.4, Math.max(Number(mind.scaleMin) || 0.3, Number(view.scale) || 1));
  try { mind.scale(scale); } catch { /* ignore */ }
  await nextFrame();
  if (transformEl) transformEl.style.transition = 'none';
  const canvas = els.map.getBoundingClientRect();
  const r = el.getBoundingClientRect();
  const curCx = r.left + r.width / 2, curCy = r.top + r.height / 2;
  const tr = readCanvasView();
  // 恢复「节点相对画布中心的偏移 + 缩放」：同尺寸视口下与保存时位置完全一致；
  // 视口变小（例如只占半屏 / 停靠分屏）时只夹到视口内，保证节点仍看得见。
  const maxDx = Math.max(0, canvas.width / 2);
  const maxDy = Math.max(0, canvas.height / 2);
  const wantCx = canvas.left + canvas.width / 2 + Math.max(-maxDx, Math.min(maxDx, Number(view.dx) || 0));
  const wantCy = canvas.top + canvas.height / 2 + Math.max(-maxDy, Math.min(maxDy, Number(view.dy) || 0));
  applyCanvasView((tr.x || 0) + (wantCx - curCx), (tr.y || 0) + (wantCy - curCy), scale);
  el.classList.add('pulse');
  setTimeout(() => { try { el.classList.remove('pulse'); } catch { /* ignore */ } }, 1600);
  state.bookmarkPage = bookmarkPageOfIndex(state.bookmarks.findIndex((b) => b.id === bm.id));
  renderBookmarks();
  toast(`已跳到书签「${bm.name}」`, 1600);
  return true;
}

function addBookmarkAtCurrentView(name) {
  if (!BOOKMARKS_ENABLED) { toast('书签是主窗口专属功能：请在主窗口使用书签'); return null; }
  if (!state.currentMapId) { toast('先打开一份 Weave 再加书签'); return null; }
  const nodeId = state.selectedNodeId;
  if (!nodeId || !findNodeElement(nodeId)) { toast('先点选一个节点，再加书签（会记住节点和当前缩放位置）'); return null; }
  const node = findNodeElement(nodeId)?.nodeObj;
  const bm = {
    id: 'bm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    name: String(name ?? node?.topic ?? '书签').trim().slice(0, 40) || '书签',
    nodeId,
    view: captureBookmarkView(nodeId),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  if (!Array.isArray(state.bookmarks)) state.bookmarks = [];
  state.bookmarks.push(bm);
  state.bookmarkPage = bookmarkPageOfIndex(state.bookmarks.length - 1);
  afterBookmarksChanged();
  toast(`已添加书签「${bm.name}」：记住这个节点和当前缩放位置（下方书签栏可点回）`);
  return bm;
}

function afterBookmarksChanged() {
  scheduleSave();
  refreshBookmarkBadges();
  renderBookmarks();
}

async function renameBookmark(id) {
  const bm = bookmarkById(id);
  if (!bm) return false;
  const name = await openPrompt({
    title: '书签改名',
    value: bm.name,
    placeholder: '书签名称（最多 40 字）',
    tip: '只改显示名称，不影响书签指向的节点和位置。',
    okText: '保存',
  });
  if (name == null) return false;
  const next = String(name).trim().slice(0, 40);
  if (!next) { toast('书签名称不能为空'); return false; }
  bm.name = next;
  bm.updatedAt = new Date().toISOString();
  afterBookmarksChanged();
  toast(`书签已改名为「${bm.name}」`);
  return true;
}

function updateBookmarkView(id) {
  const bm = bookmarkById(id);
  if (!bm) return false;
  const sel = state.selectedNodeId && findNodeElement(state.selectedNodeId) ? state.selectedNodeId : null;
  const targetNodeId = sel || (findNodeElement(bm.nodeId) ? bm.nodeId : null);
  if (!targetNodeId) { toast('没有可用节点：先选中一个节点再更新书签位置'); return false; }
  const moved = targetNodeId !== bm.nodeId;
  bm.nodeId = targetNodeId;
  bm.view = captureBookmarkView(targetNodeId);
  bm.updatedAt = new Date().toISOString();
  afterBookmarksChanged();
  toast(moved ? `已把书签「${bm.name}」改到当前选中节点` : `已更新书签「${bm.name}」到当前位置`);
  return true;
}

function removeBookmark(id) {
  const idx = (state.bookmarks || []).findIndex((b) => b.id === id);
  if (idx < 0) return false;
  const [bm] = state.bookmarks.splice(idx, 1);
  clampBookmarkPage();
  afterBookmarksChanged();
  toast(`已删除书签「${bm.name}」`);
  return true;
}

function removeBookmarksForNode(nodeId) {
  const list = state.bookmarks || [];
  const keep = list.filter((b) => b.nodeId !== nodeId);
  if (keep.length === list.length) return 0;
  const removed = list.length - keep.length;
  state.bookmarks = keep;
  clampBookmarkPage();
  afterBookmarksChanged();
  toast(`已删除这个节点的 ${removed} 个书签`);
  return removed;
}

function moveBookmarkToIndex(id, toIndex) {
  const list = state.bookmarks || [];
  const from = list.findIndex((b) => b.id === id);
  if (from < 0) return false;
  const [bm] = list.splice(from, 1);
  const target = Math.max(0, Math.min(list.length, Number(toIndex) || 0));
  list.splice(target, 0, bm);
  bm.updatedAt = new Date().toISOString();
  state.bookmarkPage = bookmarkPageOfIndex(target);
  afterBookmarksChanged();
  return true;
}

/** 放到指定书签页：edge='start' 放在该页开头，'end' 放在该页末尾 */
function moveBookmarkToPage(id, page, edge = 'start') {
  const list = state.bookmarks || [];
  const from = list.findIndex((b) => b.id === id);
  if (from < 0) return false;
  const pages = bookmarkPagesCount();
  const p = Math.max(0, Math.min(pages - 1, page));
  const [bm] = list.splice(from, 1);
  let target;
  if (edge === 'end') target = Math.min(list.length, (p + 1) * BOOKMARK_PAGE_SIZE) - 1;
  else target = Math.min(list.length, p * BOOKMARK_PAGE_SIZE);
  target = Math.max(0, Math.min(list.length, target));
  list.splice(target, 0, bm);
  bm.updatedAt = new Date().toISOString();
  state.bookmarkPage = bookmarkPageOfIndex(target);
  afterBookmarksChanged();
  return true;
}

function goBookmarkPage(page) {
  const pages = bookmarkPagesCount();
  const next = ((Number(page) || 0) % pages + pages) % pages;
  if (next === state.bookmarkPage) return;
  state.bookmarkPage = next;
  renderBookmarks();
}

function closeBookmarkMenu() {
  if (!bmMenuEl) return false;
  try { bmMenuCleanup?.(); } catch { /* ignore */ }
  bmMenuEl.remove();
  bmMenuEl = null;
  bmMenuCleanup = null;
  return true;
}

function openBookmarkMenu(bm, x, y) {
  closeBookmarkMenu();
  const list = state.bookmarks || [];
  const idx = list.findIndex((b) => b.id === bm.id);
  if (idx < 0) return;
  const page = bookmarkPageOfIndex(idx);
  const pages = bookmarkPagesCount();
  const menu = make('div', 'img-menu bm-menu');
  const add = (act, text, fn, cls = '') => {
    const b = make('button', 'im-item' + (cls ? ' ' + cls : ''));
    setIconLabel(b, text, 'bookmark');
    b.type = 'button';
    b.dataset.act = act;
    b.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); closeBookmarkMenu(); fn(); });
    menu.appendChild(b);
    return b;
  };
  const sep = () => menu.appendChild(make('div', 'im-sep'));
  menu.appendChild(make('div', 'im-head', `书签「${truncateText(bm.name, 14)}」 · 第 ${page + 1}/${pages} 页 · 第 ${(idx % BOOKMARK_PAGE_SIZE) + 1} 个`));
  add('jump', '🔖 跳到这个书签（Shift+单击 = 新窗口）', () => jumpToBookmark(bm));
  add('sendref', '⇄ 在指定窗口显示（不跳转）', () => showTargetInRefWindow(state.currentMapId, bm.nodeId, findNodeElement(bm.nodeId)?.nodeObj?.topic || bm.name || ''));
  add('fav', '⭐ 收藏到全局收藏', () => addFavoriteNode(state.currentMapId, bm.nodeId, bm.name));
  add('rename', '✏️ 改名…', () => renameBookmark(bm.id));
  add('update', state.selectedNodeId && state.selectedNodeId !== bm.nodeId ? '📍 改到当前选中节点（更新位置）' : '📍 更新位置为当前视图', () => updateBookmarkView(bm.id));
  sep();
  add('first', '⤒ 放到最前（第 1 页第 1 个）', () => {
    if (idx === 0) { toast('已经在最前了'); return; }
    moveBookmarkToIndex(bm.id, 0);
    toast('已放到最前');
  });
  if (page > 0) {
    add('prev-page', '◀ 放到上一页（上一页末尾）', () => {
      moveBookmarkToPage(bm.id, page - 1, 'end');
      toast(`已放到第 ${page} 页`);
    });
  }
  if (page < pages - 1) {
    add('next-page', `▶ 放到下一页（第 ${page + 2} 页开头）`, () => {
      moveBookmarkToPage(bm.id, page + 1, 'start');
      toast(`已放到第 ${page + 2} 页`);
    });
  }
  add('last', '⤓ 移到末尾（最后一页）', () => {
    if (idx === list.length - 1) { toast('已经在末尾了'); return; }
    moveBookmarkToIndex(bm.id, list.length - 1);
    toast('已移到末尾');
  });
  if (idx > 0) add('left', '↑ 前移一位', () => moveBookmarkToIndex(bm.id, idx - 1));
  if (idx < list.length - 1) add('right', '↓ 后移一位', () => moveBookmarkToIndex(bm.id, idx + 1));
  sep();
  add('delete', '🗑 删除书签', () => removeBookmark(bm.id), 'im-danger');
  menu.appendChild(make('div', 'im-tip', '单击书签在主页面跳转 · Shift+单击在新窗口打开 · Alt+单击在指定窗口显示 · 右键整理 · 拖动排序'));
  document.body.appendChild(menu);
  const left = Math.max(8, Math.min(x, window.innerWidth - menu.offsetWidth - 8));
  const top = Math.max(8, Math.min(y, window.innerHeight - menu.offsetHeight - 8));
  menu.style.left = left + 'px';
  menu.style.top = top + 'px';
  bmMenuEl = menu;
  const onDown = (e) => { if (bmMenuEl && !bmMenuEl.contains(e.target)) closeBookmarkMenu(); };
  const onKey = (e) => { if (e.key === 'Escape' && bmMenuEl) { e.stopPropagation(); closeBookmarkMenu(); } };
  setTimeout(() => {
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey, true);
  }, 0);
  bmMenuCleanup = () => {
    document.removeEventListener('pointerdown', onDown, true);
    document.removeEventListener('keydown', onKey, true);
  };
}

/** 画布节点上的书签角标（🔖）：节点有书签时显示，点击可跳转 / 管理 */
function refreshBookmarkBadges() {
  if (!els.map) return;
  if (!BOOKMARKS_ENABLED) {
    els.map.querySelectorAll('.ml-bookmark-badge').forEach((b) => b.remove());
    return;
  }
  const counts = new Map();
  for (const b of state.bookmarks || []) counts.set(b.nodeId, (counts.get(b.nodeId) || 0) + 1);
  for (const el of els.map.querySelectorAll('.me-tpc')) {
    const id = el.nodeObj?.id || (el.dataset.nodeid ? el.dataset.nodeid.replace(/^me/, '') : '');
    const n = id ? (counts.get(id) || 0) : 0;
    let badge = el.querySelector(':scope > .ml-bookmark-badge');
    if (!n) { if (badge) badge.remove(); continue; }
    if (!badge) {
      badge = document.createElement('span');
      badge.className = 'ml-bookmark-badge';
      badge.addEventListener('pointerdown', (e) => e.stopPropagation());
      badge.addEventListener('contextmenu', (e) => e.stopPropagation());
      badge.addEventListener('click', (e) => {
        e.preventDefault(); e.stopPropagation();
        if (e.shiftKey) { clearNativeTextSelection(); openRefWindow({ mapId: state.currentMapId, nodeId: id }); return; }
        if (e.altKey) { clearNativeTextSelection(); showTargetInRefWindow(state.currentMapId, id, findNodeElement(id)?.nodeObj?.topic || ''); return; }
        onBookmarkBadgeClick(id);
      });
      el.appendChild(badge);
    }
    if (badge.dataset.mlBmCount !== String(n)) {
      badge.dataset.mlBmCount = String(n);
      badge.textContent = '';
      badge.appendChild(wi('bookmark', 'no-mr'));
      if (n > 1) badge.appendChild(make('span', 'bm-count', String(n)));
    }
    badge.title = n > 1 ? `这个节点有 ${n} 个书签 · 点击查看 / 跳转` : '这个节点有书签 · 点击跳转到书签位置';
  }
}

function onBookmarkBadgeClick(nodeId) {
  const marks = bookmarksForNode(nodeId);
  if (!marks.length) return;
  if (marks.length === 1) { jumpToBookmark(marks[0]); return; }
  const r = findNodeElement(nodeId)?.querySelector(':scope > .ml-bookmark-badge')?.getBoundingClientRect();
  const x = r ? r.left : 200, y = r ? r.bottom + 4 : 200;
  openBookmarksNodeMenu(marks, x, y);
}

function openBookmarksNodeMenu(marks, x, y) {
  closeBookmarkMenu();
  const menu = make('div', 'img-menu bm-menu');
  menu.appendChild(make('div', 'im-head', `这个节点有 ${marks.length} 个书签`));
  for (const bm of marks) {
    const b = make('button', 'im-item');
    setIconLabel(b, `🔖 跳到「${truncateText(bm.name, 16)}」`, 'bookmark');
    b.type = 'button';
    b.dataset.act = 'jump-node-' + bm.id;
    b.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); closeBookmarkMenu(); jumpToBookmark(bm); });
    const row = make('div', 'bm-menu-row');
    row.appendChild(b);
    const ren = make('button', 'im-item bm-mini');
    setIconLabel(ren, '✏️', 'pencil');
    ren.type = 'button';
    ren.title = '改名…';
    ren.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); closeBookmarkMenu(); renameBookmark(bm.id); });
    row.appendChild(ren);
    menu.appendChild(row);
  }
  document.body.appendChild(menu);
  menu.style.left = Math.max(8, Math.min(x, window.innerWidth - menu.offsetWidth - 8)) + 'px';
  menu.style.top = Math.max(8, Math.min(y, window.innerHeight - menu.offsetHeight - 8)) + 'px';
  bmMenuEl = menu;
  const onDown = (e) => { if (bmMenuEl && !bmMenuEl.contains(e.target)) closeBookmarkMenu(); };
  setTimeout(() => document.addEventListener('pointerdown', onDown, true), 0);
  bmMenuCleanup = () => document.removeEventListener('pointerdown', onDown, true);
}

/** 在节点右键菜单里追加书签相关操作 */
function addBookmarkMenuItems(list, nodeId) {
  if (!BOOKMARKS_ENABLED) return;
  const marks = bookmarksForNode(nodeId);
  const addLi = (id, text, title, fn, cls = '') => {
    const li = document.createElement('li');
    li.id = id;
    li.dataset.mlCtx = '1';
    if (cls) li.className = cls;
    const s1 = document.createElement('span');
    s1.className = 'ml-ctx-label';
    setIconText(s1, text);
    const s2 = document.createElement('span');
    s2.className = 'key';
    s2.textContent = '';
    li.appendChild(s1);
    li.appendChild(s2);
    li.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); closeMindMenu(); fn(); });
    list.appendChild(li);
    return li;
  };
  if (!marks.length) {
    addLi('ml-ctx-bm-add', '🔖 设为书签（记住当前位置）', '把当前选中节点和缩放位置存到下方书签栏（也可按 B）', () => addBookmarkAtCurrentView());
    return;
  }
  marks.slice(0, 4).forEach((bm, i) => {
    addLi(i === 0 ? 'ml-ctx-bm-jump' : 'ml-ctx-bm-jump-' + i, `🔖 跳到书签「${truncateText(bm.name, 12)}」`, '回到书签保存的节点和缩放位置', () => jumpToBookmark(bm));
  });
  addLi('ml-ctx-bm-update', '📍 更新书签位置为当前视图', '把书签的位置改成现在看到的缩放 / 偏移（或当前选中的节点）', () => updateBookmarkView(marks[0].id));
  addLi('ml-ctx-bm-rename', '✏️ 重命名书签…', '给书签改一个好记的名字', () => renameBookmark(marks[0].id));
  addLi('ml-ctx-bm-remove', '🗑 删除这个节点的书签', '删除这个节点上的全部书签', () => removeBookmarksForNode(nodeId));
}

/** 底部书签栏：一排书签 + 翻页 + ＋书签；每页 BOOKMARK_PAGE_SIZE 个 */
function renderBookmarks(opts = {}) {
  const bar = els.bookmarkBar;
  if (!bar) return;
  const open = BOOKMARKS_ENABLED && Boolean(state.currentMapId);
  bar.classList.toggle('hidden', !open);
  if (!open) { bar.innerHTML = ''; return; }
  const list = state.bookmarks || [];
  const q = bookmarkQueryText();
  const searching = Boolean(q);
  const page = clampBookmarkPage();
  const pages = bookmarkPagesCount();
  // 书签可能很多：默认按页显示（一页 20 个彩色小书签）；搜索时直接显示全部匹配项（带完整下标，右键 / 拖动逻辑不变）
  const entries = searching
    ? searchBookmarkEntries()
    : list.slice(page * BOOKMARK_PAGE_SIZE, page * BOOKMARK_PAGE_SIZE + BOOKMARK_PAGE_SIZE).map((bm, i) => ({ bm, idx: page * BOOKMARK_PAGE_SIZE + i }));
  bar.innerHTML = '';

  const label = make('span', 'bm-label', '🔖 书签');
  label.title = '书签会记住「节点 + 当前缩放位置」；单击在主页面跳转 · Shift+单击在新窗口打开 · 双击改名 · 右键书签可改名 / 删除 / 更新位置 / 整理顺序';
  bar.appendChild(label);

  // 书签搜索栏：按书签名称或节点标题筛选（书签很多时用）
  const searchWrap = make('div', 'bm-search-wrap');
  searchWrap.appendChild(make('span', 'bm-search-ico', '🔍'));
  const input = document.createElement('input');
  input.className = 'bm-search-input';
  input.type = 'search';
  input.placeholder = '搜索书签…';
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.value = state.bookmarkQuery || '';
  input.title = '按书签名称 / 节点标题搜索书签（Esc 清空）';
  input.setAttribute('aria-label', '搜索书签');
  input.addEventListener('input', () => {
    state.bookmarkQuery = input.value;
    state.bookmarkPage = 0;
    renderBookmarks({ focusSearch: true });
  });
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') {
      e.preventDefault();
      if (input.value) { state.bookmarkQuery = ''; renderBookmarks({ focusSearch: true }); }
      else input.blur();
    }
  });
  searchWrap.appendChild(input);
  if (state.bookmarkQuery) {
    const clr = make('button', 'bm-search-clear', '×');
    clr.type = 'button';
    clr.title = '清空书签搜索';
    clr.setAttribute('aria-label', '清空书签搜索');
    clr.addEventListener('click', () => { state.bookmarkQuery = ''; renderBookmarks({ focusSearch: true }); });
    searchWrap.appendChild(clr);
  }
  bar.appendChild(searchWrap);

  if (searching) {
    const hit = make('span', 'bm-match', `匹配 ${entries.length}`);
    hit.title = '清空搜索框（或按 Esc）可恢复翻页';
    bar.appendChild(hit);
  } else {
    const prev = make('button', 'bm-nav', '‹');
    prev.type = 'button'; prev.title = '上一页书签（Alt+←）'; prev.disabled = page <= 0;
    prev.addEventListener('click', () => goBookmarkPage(page - 1));
    bar.appendChild(prev);
    const pager = make('button', 'bm-page', `${page + 1} / ${pages}`);
    pager.type = 'button';
    pager.title = pages > 1 ? '当前书签页 · 点击翻到下一页（也可在书签栏上滚动鼠标滚轮翻页）' : '只有一页';
    pager.disabled = pages <= 1;
    pager.addEventListener('click', () => { if (pages > 1) goBookmarkPage(page + 1); });
    bar.appendChild(pager);
    const next = make('button', 'bm-nav', '›');
    next.type = 'button'; next.title = '下一页书签（Alt+→）'; next.disabled = page >= pages - 1;
    next.addEventListener('click', () => goBookmarkPage(page + 1));
    bar.appendChild(next);
  }

  const strip = make('div', 'bm-strip');
  strip.dataset.page = String(page);
  if (!list.length) {
    strip.appendChild(make('span', 'bm-empty', '还没有书签：点选一个节点后按「＋ 书签」（或按 B），返回时可点书签回到这个节点和缩放位置'));
  } else if (!entries.length) {
    strip.appendChild(make('span', 'bm-empty', `没有找到匹配「${truncateText(q, 16)}」的书签`));
  }
  entries.forEach(({ bm, idx }, i) => {
    const chip = make('div', 'bm-chip' + (state.selectedNodeId === bm.nodeId ? ' current' : ''));
    // 一排彩色小书签：颜色按位置轮换，静止时只占一个窄书签（一页能放很多个）
    chip.style.setProperty('--bmc', BOOKMARK_COLORS[(idx % BOOKMARK_COLORS.length + BOOKMARK_COLORS.length) % BOOKMARK_COLORS.length]);
    chip.dataset.bmId = bm.id;
    chip.dataset.bmIndex = String(idx);
    chip.dataset.color = String(idx % BOOKMARK_COLORS.length);
    chip.draggable = !searching;
    chip.tabIndex = 0;
    chip.setAttribute('role', 'button');
    chip.setAttribute('aria-label', `书签：${bm.name}`);
    const sub = nodeTopicOf(bm.nodeId);
    chip.title = `${bm.name}\n跳到：${sub || '（节点可能已删除）'}\n缩放 ${Math.round((bm.view?.scale || 1) * 100)}% · 第 ${idx + 1} 个 / 共 ${list.length} 个\n单击 = 在主页面跳到这个位置 · Shift+单击 = 在新窗口打开这个位置 · Alt+单击 = 在已打开的参考窗口显示（不跳转） · 双击 = 改名\n右键：改名 / 更新位置 / 删除 / 放到最前 · 放到上一页 · 放到下一页 · 移到末尾 · 按住拖动排序`;
    chip.appendChild(make('span', 'bm-ico', '🔖'));
    // 悬停 / 聚焦时往上弹出来显示的文字标签（名称 + 节点标题 + 缩放）
    const pop = make('div', 'bm-pop');
    pop.appendChild(make('span', 'bm-pop-name', bm.name));
    pop.appendChild(make('span', 'bm-pop-sub', sub ? `${truncateText(sub, 22)} · ${Math.round((bm.view?.scale || 1) * 100)}%` : '节点可能已删除'));
    chip.appendChild(pop);
    // 供读屏 / 自动化读取的名称（静止时视觉隐藏，文字在悬停弹出的 .bm-pop 里）
    chip.appendChild(make('span', 'bm-name', bm.name));
    chip.addEventListener('click', (e) => {
      closeBookmarkMenu();
      if (e.altKey && !e.shiftKey) {
        // Alt+单击 = 在指定窗口显示（复用已打开的参考窗口；没有就新开；多参考窗让选择），主窗口不跳转
        clearNativeTextSelection();
        showTargetInRefWindow(state.currentMapId, bm.nodeId, findNodeElement(bm.nodeId)?.nodeObj?.topic || bm.name || '');
        return;
      }
      if (e.shiftKey) {
        // 主页面专属书签：Shift+单击 = 在新窗口打开这个节点（参考窗）
        openRefWindow({ mapId: state.currentMapId, nodeId: bm.nodeId });
        toast(`已在新窗口打开书签「${bm.name}」`, 1800);
        return;
      }
      jumpToBookmark(bm);
    });
    chip.addEventListener('dblclick', (e) => { e.preventDefault(); e.stopPropagation(); renameBookmark(bm.id); });
    chip.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); jumpToBookmark(bm); }
      else if (e.key === 'F2') { e.preventDefault(); renameBookmark(bm.id); }
    });
    chip.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); openBookmarkMenu(bm, e.clientX, e.clientY); });
    if (!searching) {
      chip.addEventListener('dragstart', (e) => {
        closeBookmarkMenu();
        try { e.dataTransfer.setData(BOOKMARK_DRAG_MIME, bm.id); e.dataTransfer.effectAllowed = 'move'; } catch { /* ignore */ }
        chip.classList.add('dragging');
      });
      chip.addEventListener('dragend', () => { chip.classList.remove('dragging'); strip.querySelectorAll('.drag-over').forEach((x) => x.classList.remove('drag-over')); });
      chip.addEventListener('dragover', (e) => {
        if (![...(e.dataTransfer?.types || [])].includes(BOOKMARK_DRAG_MIME)) return;
        e.preventDefault();
        try { e.dataTransfer.dropEffect = 'move'; } catch { /* ignore */ }
        chip.classList.add('drag-over');
      });
      chip.addEventListener('dragleave', () => chip.classList.remove('drag-over'));
      chip.addEventListener('drop', (e) => {
        const id = e.dataTransfer?.getData(BOOKMARK_DRAG_MIME);
        chip.classList.remove('drag-over');
        if (!id || id === bm.id) return;
        e.preventDefault();
        e.stopPropagation();
        // 拖到某书签上：放到它前面（若向后拖则落在它后面，符合直觉）
        const movingIdx = list.findIndex((b) => b.id === id);
        let target = idx;
        if (movingIdx >= 0 && movingIdx < idx) target = idx;
        moveBookmarkToIndex(id, target);
      });
    }
    strip.appendChild(chip);
  });
  const add = make('button', 'bm-add', '＋ 书签');
  add.type = 'button';
  add.title = '把当前选中的节点和缩放位置存为书签（快捷键 B）';
  add.addEventListener('click', () => addBookmarkAtCurrentView());
  strip.appendChild(add);
  if (!searching) {
    strip.addEventListener('dragover', (e) => {
      if ([...(e.dataTransfer?.types || [])].includes(BOOKMARK_DRAG_MIME)) e.preventDefault();
    });
    strip.addEventListener('drop', (e) => {
      if (e.target.closest?.('.bm-chip')) return;
      const id = e.dataTransfer?.getData(BOOKMARK_DRAG_MIME);
      if (!id) return;
      e.preventDefault();
      moveBookmarkToIndex(id, (state.bookmarks?.length || 1) - 1);
    });
  }
  bar.appendChild(strip);
  const totalText = !list.length ? '' : (searching ? `匹配 ${entries.length} / 共 ${list.length}` : `共 ${list.length} 个`);
  bar.appendChild(make('span', 'bm-total', totalText));
  bar.onwheel = (e) => {
    if (searching || pages <= 1) return;
    const d = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
    if (Math.abs(d) < 6) return;
    e.preventDefault();
    goBookmarkPage(page + (d > 0 ? 1 : -1));
  };
  if (opts.focusSearch) {
    try { input.focus(); const len = input.value.length; input.setSelectionRange(len, len); } catch { /* ignore */ }
  }
}

// ---------------- 全局事件绑定 ----------------
// ---------------- 从 XMind 剪贴板粘贴为知识图谱分支 ----------------
let __pasteNodeSeq = 0;
function newPasteNodeId() {
  __pasteNodeSeq++;
  let rand = '';
  try {
    if (typeof crypto !== 'undefined' && crypto.randomUUID) rand = crypto.randomUUID().slice(0, 8);
    else rand = Math.random().toString(36).slice(2, 10);
  } catch { rand = Math.random().toString(36).slice(2, 10); }
  return `p${Date.now().toString(36)}_${__pasteNodeSeq.toString(36)}_${rand}`;
}

// XMind 复制到剪贴板的纯文本：每行一个主题，用前导 Tab 数表示层级
function parseIndentedOutline(text) {
  const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
  const nonEmpty = lines.filter((line) => line.trim());
  if (!nonEmpty.length) return null;
  const hasTabs = nonEmpty.some((line) => /^\t/.test(line));
  const spaces = [];
  for (const line of nonEmpty) {
    const m = line.match(/^( +)\S/);
    if (m) spaces.push(m[1].length);
  }
  const unit = hasTabs ? 4 : (spaces.length ? Math.min(...spaces) : 2);
  const stack = [];
  const roots = [];
  for (const line of nonEmpty) {
    const m = line.match(/^([ \t]*)(.*)$/);
    const indent = m[1] || '';
    const content = (m[2] || '').replace(/\s+$/, '');
    if (!content) continue;
    const tabs = (indent.match(/\t/g) || []).length;
    const spaceCount = indent.replace(/\t/g, '').length;
    const depth = tabs + (spaceCount ? Math.round(spaceCount / Math.max(1, unit)) : 0);
    const node = { id: newPasteNodeId(), topic: content };
    while (stack.length && stack[stack.length - 1].depth >= depth) stack.pop();
    const parent = stack[stack.length - 1];
    if (parent) {
      if (!parent.node.children) parent.node.children = [];
      parent.node.children.push(node);
    } else {
      roots.push(node);
    }
    stack.push({ depth, node });
  }
  return roots.length ? roots : null;
}

// XMind / 网页复制的 HTML：通常是嵌套的 <ul><li>…<ul><li>…；也兼容 ol
function parseHtmlOutline(html) {
  if (!html || !/<(?:ul|ol)\b/i.test(html)) return null;
  let doc;
  try { doc = new DOMParser().parseFromString(html, 'text/html'); } catch { return null; }
  const top = doc.querySelector('ul, ol');
  if (!top) return null;
  const textOf = (el) => {
    let out = '';
    for (const child of el.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) { out += child.nodeValue || ''; continue; }
      if (child.nodeType !== Node.ELEMENT_NODE) continue;
      const tag = child.tagName.toUpperCase();
      if (tag === 'UL' || tag === 'OL' || tag === 'SCRIPT' || tag === 'STYLE') continue;
      if (tag === 'BR') { out += '\n'; continue; }
      out += textOf(child);
      if (tag === 'P' || tag === 'DIV' || tag === 'LI') out += ' ';
    }
    return out;
  };
  const build = (li) => {
    let topic = textOf(li).replace(/[ \t]+\n/g, '\n').replace(/[ \t]{2,}/g, ' ').replace(/\n{2,}/g, '\n').trim();
    if (!topic && li.querySelector('img')) topic = '[图片]';
    const node = { id: newPasteNodeId(), topic };
    const lists = [];
    for (const child of li.children) {
      const tag = child.tagName.toUpperCase();
      if (tag === 'UL' || tag === 'OL') lists.push(child);
    }
    const children = [];
    for (const list of lists) {
      for (const sub of list.children) {
        if (sub.tagName && sub.tagName.toUpperCase() === 'LI') children.push(build(sub));
      }
    }
    if (children.length) node.children = children;
    return node;
  };
  const roots = [];
  for (const li of top.children) {
    if (li.tagName && li.tagName.toUpperCase() === 'LI') roots.push(build(li));
  }
  return roots.length ? roots : null;
}

function parseClipboardOutline(plain, html) {
  // 优先解析 HTML 大纲：XMind 的纯文本是「前导 Tab 表层级、节点标题原样拼在 Tab 后」，
  // 标题里带换行（多行节点）时后续行没有 Tab 前缀，会被误判成同级 / 错位节点；
  // HTML（<li><p>…</p><ul>…</ul></li>）保留真实层级与标题内的换行，所以先走 HTML 再退回纯文本。
  if (html && /<(?:ul|ol)\b/i.test(html)) {
    const fromHtml = parseHtmlOutline(html);
    if (fromHtml && fromHtml.length) return fromHtml;
  }
  const text = String(plain || '').replace(/\r\n?/g, '\n');
  if (text.includes('\t') || /\n[ \t]{2,}\S/.test(text)) {
    const fromText = parseIndentedOutline(text);
    if (fromText && fromText.length) return fromText;
  }
  return null;
}

function countPastedNodes(roots) {
  let n = 0;
  const walk = (node) => { n++; for (const c of node.children || []) walk(c); };
  for (const r of roots) walk(r);
  return n;
}

function assignPasteIds(node) {
  if (!node || typeof node !== 'object') return;
  if (!node.id) node.id = newPasteNodeId();
  for (const c of node.children || []) assignPasteIds(c);
}

// 从 HTML 里找 XMind 的片段 id（每次 Ctrl+C 生成的唯一标识，用来匹配 XMind 本机剪贴板缓存）
function clipboardXmindFragmentId(html) {
  const s = String(html || '');
  const m = s.match(/xmind-vk-document-fragment-id\s*=\s*["']([^"']+)["']/i)
    || s.match(/xmind-vk-document-fragment-id\s*=\s*["']?([^"'\s>]+)/i);
  return m ? m[1] : '';
}

function looksLikeOutlineClipboard(plain, html) {
  const text = String(plain || '').replace(/\r\n?/g, '\n');
  if (clipboardXmindFragmentId(html)) return true;
  if (/xap:\/\/|xmind-vk-document-fragment-id/i.test(String(html || ''))) return true;
  if (html && /<(?:ul|ol)\b/i.test(html)) return true;
  return text.includes('\t') || /\n[ \t]{2,}\S/.test(text);
}

const delayMs = (ms) => new Promise((res) => setTimeout(res, ms));

// 向后端查 XMind 本机剪贴板缓存（带图 / 备注 / 链接的完整主题树）。
// XMind 写完缓存有延迟：第一次没命中时稍等再试（0ms → 180ms → 520ms），过一会儿能成功正是这个原因。
async function fetchXmindClipboard(html, frag) {
  const retryReasons = new Set(['unreadable-xmind-cache', 'no-xmind-cache', 'stale-xmind-cache']);
  let lastReason = '';
  for (const wait of [0, 180, 520]) {
    if (wait) await delayMs(wait);
    let data = null;
    try {
      const res = await fetch('/api/xmind-clipboard', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ html, fragmentId: frag || '' }),
      });
      data = await res.json().catch(() => null);
      if (res.ok && data?.ok && Array.isArray(data.roots) && data.roots.length) {
        return {
          ok: true,
          roots: data.roots,
          imageCount: Number(data.imageCount) || 0,
          imageFailed: Number(data.imageFailed) || 0,
          matchedBy: data.matchedBy || '',
        };
      }
      lastReason = String(data?.reason || 'not-found');
    } catch {
      lastReason = 'network';
      continue; // 网络瞬时失败：等下一轮再试
    }
    if (!retryReasons.has(lastReason)) break; // 缓存明确对不上（stale 也重试一次，XMind 可能正在落盘）
  }
  return { ok: false, reason: lastReason };
}

// 粘贴解析：XMind 剪贴板优先走后端取回带图片的完整主题树；取不到再退回 HTML / 纯文字大纲，并带回失败原因。
async function parseClipboardRich(plain, html) {
  const frag = clipboardXmindFragmentId(html);
  const htmlLooksXmind = Boolean(frag) || /xap:\/\/|xmind-vk-document-fragment-id/i.test(String(html || ''));
  let cacheReason = '';
  if (htmlLooksXmind || frag) {
    const got = await fetchXmindClipboard(html, frag);
    if (got.ok) return { roots: got.roots, imageCount: got.imageCount, imageFailed: got.imageFailed, source: 'xmind-cache' };
    cacheReason = got.reason || '';
  }
  const roots = parseClipboardOutline(plain, html);
  if (roots && roots.length) {
    // 剪贴板 HTML 里如果带 <img>（xap: 协议 / data:）但缓存没取到，提醒用户图片没跟过来
    const htmlImgCount = (String(html || '').match(/<img\b/gi) || []).length;
    return { roots, imageCount: 0, imageFailed: 0, source: 'outline', cacheReason, htmlImgCount };
  }
  return null;
}

const MAX_PASTE_NODES = 4000;
const MAX_PASTE_DEPTH = 80;

// 清洗从剪贴板拿到的节点树：只保留已知字段、统一 topic 字符串、一律换成全新 id（避免与图内已有节点撞 id），
// 并限制节点总数 / 深度，防止一次粘贴把库或画布拖垮。注意：节点必须带 id，否则 MindElixir 的查找会出错。
function sanitizePastedRoots(roots) {
  let count = 0;
  let truncated = false;
  const seenDepth = MAX_PASTE_DEPTH;
  const clean = (raw, depth) => {
    if (!raw || typeof raw !== 'object' || count >= MAX_PASTE_NODES) { truncated = true; return null; }
    if (depth > seenDepth) { truncated = true; return null; }
    count++;
    const node = { id: newPasteNodeId(), topic: String(raw.topic ?? raw.title ?? '') };
    const im = raw.image;
    if (im && typeof im === 'object' && typeof im.url === 'string' && im.url) {
      node.image = {
        url: im.url,
        width: Number(im.width) > 0 ? Number(im.width) : 240,
        height: Number(im.height) > 0 ? Number(im.height) : 160,
      };
    }
    if (typeof raw.note === 'string' && raw.note.trim()) node.note = raw.note;
    if (typeof raw.hyperLink === 'string' && raw.hyperLink) node.hyperLink = raw.hyperLink;
    if (Array.isArray(raw.children) && raw.children.length) {
      const kids = [];
      for (const c of raw.children) {
        const k = clean(c, depth + 1);
        if (k) kids.push(k);
      }
      if (kids.length) node.children = kids;
    }
    return node;
  };
  const out = [];
  for (const r of roots || []) {
    const c = clean(r, 0);
    if (c) out.push(c);
  }
  return { roots: out, count, truncated };
}

let pasteBusy = false;

async function pasteMindmapRoots(roots, { imageCount = 0, imageFailed = 0, source = '', cacheReason = '', htmlImgCount = 0 } = {}) {
  if (!mind || !Array.isArray(roots) || !roots.length) return;
  if (pasteBusy) { toast('上一条粘贴还在处理中，请稍候再试…', 2000); return; }
  pasteBusy = true;
  try {
    const { roots: cleanRoots, truncated } = sanitizePastedRoots(roots);
    if (!cleanRoots.length) { toast('剪贴板里没有可粘贴的节点'); return; }
    let targetId = state.selectedNodeId;
    if (!targetId || !findNodeElement(targetId)) targetId = mind.nodeData?.id;
    let targetEl = (targetId && findNodeElement(targetId)) || mind.root;
    if (!targetEl?.nodeObj) { toast('先在画布上选中一个节点，再粘贴 XMind 内容'); return; }
    const targetNode = targetEl.nodeObj;
    const targetTopic = String(targetNode.topic || '根节点').slice(0, 24);
    // 折叠的节点先单独展开并等布局稳定，再挂粘贴子树。
    // （库的 addChild 遇到折叠目标会在内部临时 expandNode 再继续挂载，折叠状态下连续挂多个分支容易把内部状态搅乱）
    if (targetNode.expanded === false) {
      try { mind.expandNode(targetEl, true); } catch (err) { console.warn('[weave] 展开粘贴目标失败', err); }
      await nextFrame(); await nextFrame();
      const refreshed = findNodeElement(targetId);
      if (refreshed) targetEl = refreshed;
      else { toast('粘贴目标节点已不在画布上，请重新选中后再粘贴'); return; }
    }
    // 逐根添加（保留 XMind 的多个顶层分支）；每根都重新确认目标元素仍有效，单根失败不拖垮整次粘贴
    let added = 0;
    for (const root of cleanRoots) {
      try {
        mind.addChild(targetEl, root);
        added += cleanRoots.length ? 1 : 0;
      } catch (err) {
        console.warn('[weave] 粘贴分支失败', err);
        const fresh = targetId ? findNodeElement(targetId) : null;
        if (fresh) targetEl = fresh;
      }
      await nextFrame();
    }
    // addChild 默认会选中新节点；连续粘贴时保持目标节点选中，避免下一次误粘到刚粘进来的分支里
    try {
      const fresh = findNodeElement(targetId) || targetEl;
      selectTpc(fresh);
      if (targetNode.id) { state.selectedNodeId = targetNode.id; renderInspector(); }
    } catch { /* ignore */ }
    scheduleApply();
    scheduleSave();
    const n = cleanRoots.reduce((acc, r) => acc + countPastedNodes([r]), 0);
    let extra = imageCount > 0 ? `（含 ${imageCount} 张图片）` : '';
    if (truncated) extra += `（内容过多，仅保留前 ${MAX_PASTE_NODES} 个节点）`;
    let warn = '';
    if (imageFailed > 0) warn += `，${imageFailed} 张图片未能还原`;
    else if (source === 'outline' && (cacheReason || htmlImgCount > 0)) warn += '，图片未跟随（可稍等后重新从 XMind 复制再粘贴）';
    toast(`已从 XMind 粘贴 ${n} 个节点${extra}到「${targetTopic}」下${warn}`, warn ? 5200 : 3400);
  } finally {
    pasteBusy = false;
  }
}

/** 从剪贴板数据里取图片文件：优先 clipboardData.items 的 image/* 文件；再退 files；最后兼容只带 data:image HTML 的来源 */
function clipboardImageFile(cd) {
  if (!cd) return null;
  for (const item of cd.items || []) {
    if (item.kind === 'file' && /^image\//i.test(item.type || '')) {
      const f = item.getAsFile?.();
      if (f) return f;
    }
  }
  for (const f of cd.files || []) {
    if (f && /^image\//i.test(f.type || '')) return f;
  }
  try {
    const html = cd.getData('text/html') || '';
    const m = html.match(/<img[^>]+src=["'](data:image\/[a-z0-9.+-]+;base64,[^"']+)["']/i);
    if (m) {
      const comma = m[1].indexOf(',');
      const mime = /data:([^;]+)/.exec(m[1].slice(0, comma))?.[1] || 'image/png';
      const bin = atob(m[1].slice(comma + 1));
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const ext = mime.split('/')[1]?.replace(/[^a-z0-9]/gi, '') || 'png';
      return new File([bytes], `粘贴图片.${ext}`, { type: mime });
    }
  } catch { /* ignore */ }
  return null;
}

// ---------------- XMind 式节点交互：左键选中 + 按住拖动换父节点 ----------------
// 库的选中 / 拖动只认 pointerdown 落在 .me-tpc 本身；点文字（.text）、图片、附件时事件目标不是 .me-tpc，
// 所以以前经常点不中、也拖不动。这里在捕获阶段统一接管：
//   · 左键按下（节点任意位置，除链接 / 缩放角标 / 折叠按钮等控件）→ 立即选中节点；
//   · 按住移动超过 5px → 进入拖动，松手时落到目标节点上：中间 = 成为子节点，上/下沿 = 插到前 / 后；
//   · 按住 Alt 拖动 = 保留原来的「拖选文字」（之后右键可加粗 / 改色 / 行内链接）。
let nodeDragState = null;

function xmindNodeDragAllowed(e) {
  if (state.readingMode) return null; // 阅读模式：禁用拖动节点换父节点（仍可单击选中 / 跳转）
  if (!mind || e.button !== 0 || e.pointerType === 'touch') return null;
  if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return null; // Alt+拖选文字；Ctrl/Shift 多选交给库
  if (document.getElementById('input-box')) return null; // 正在编辑标题
  const t = e.target;
  if (!(t instanceof Element)) return null;
  if (t.closest('.me-epd')) return null;
  const tpc = t.closest('.me-tpc');
  if (!tpc || !tpc.nodeObj || !els.map.contains(tpc)) return null;
  if (t.closest('.ml-link-badge, .ml-mark-badge, .ml-bookmark-badge, .img-resizer, .media-resizer, .clip-ctl, .clip-bigplay')) return null;
  if (t.closest('.ml-ilink')) return null; // 行内链接：照常点击跳转（拖动仍可选字）
  // 节点文字：只选中节点，不启动节点拖动 —— 把拖动留给浏览器原生「拖选文字」（右键可加粗 / 改色 / 创建跳转链接）
  const textBox = t.closest('.text');
  if (textBox && textBox.parentElement === tpc) return { tpc, selectOnly: true };
  if (t.closest('button, input, select, textarea, video, audio, label, [contenteditable="true"]')) return null; // 自带 pointerdown / 原生控件的部件放行
  const media = t.closest('.ml-media');
  if (media && media.parentElement === tpc) return { tpc, selectOnly: true }; // 视频 / 音频控件、附件、链接卡片
  const img = t.closest('.me-tpc > img');
  if (img && img.parentElement === tpc) return { tpc, selectOnly: true }; // 图片：选中 + 点击放大，不拖动
  if (t.closest('[contenteditable="true"], input, textarea, select, button, video, audio')) return null;
  return { tpc, selectOnly: false };
}

function nodeDragCleanupVisuals(st) {
  if (!st) return;
  if (st.ghost) { try { st.ghost.remove(); } catch { /* ignore */ } st.ghost = null; }
  if (st.srcWrap) { st.srcWrap.classList.remove('ml-drag-src'); st.srcWrap = null; }
  if (st.dropEl) {
    st.dropEl.classList.remove('ml-drop-in', 'ml-drop-before', 'ml-drop-after');
    st.dropEl = null;
  }
  st.dropMode = '';
  document.body.classList.remove('ml-node-dragging');
}

function pickNodeDropTarget(st, x, y) {
  let hit = null;
  const under = document.elementFromPoint(x, y);
  const direct = under && under.closest ? under.closest('.me-tpc') : null;
  if (direct && st.candidates.some((c) => c.el === direct)) hit = direct;
  if (!hit) {
    // 落在节点间隙：在候选里找最近的（外扩 14×12px），让拖到节点上下空隙也能插到前 / 后
    let best = null;
    for (const c of st.candidates) {
      const r = c.rect;
      if (x < r.left - 14 || x > r.right + 14 || y < r.top - 12 || y > r.bottom + 12) continue;
      const nx = Math.max(r.left, Math.min(x, r.right));
      const ny = Math.max(r.top, Math.min(y, r.bottom));
      const dist = Math.hypot(x - nx, y - ny);
      if (!best || dist < best.dist) best = { el: c.el, dist };
    }
    if (best) hit = best.el;
  }
  if (!hit || !hit.nodeObj) return null;
  const rect = hit.getBoundingClientRect();
  const isRoot = !hit.nodeObj.parent;
  let mode = 'in';
  if (!isRoot) {
    // 边缘只有几条像素宽才判为「插到前 / 后」，其余都算落在节点上（成为子节点）；
    // 拖到节点外侧的上下空隙（外扩 12px 的兜底命中）rel 会 <0 或 >1，自然落到 before / after。
    const edge = Math.min(12, Math.max(6, rect.height * 0.18));
    if (y < rect.top + edge) mode = 'before';
    else if (y > rect.bottom - edge) mode = 'after';
    else mode = 'in';
  }
  return { el: hit, mode };
}

function onNodePointerDownCapture(e) {
  if (nodeDragState) return;
  // 左键在节点范围（文字 / 留白 / 图片 / 视频 / 附件 / 链接卡，任意位置）按下 → 立刻选中该节点。
  // 这里不比较 state.selectedNodeId：重绘后 state 可能还是这个 id 但 DOM 已经丢了 .selected，
  // 只比较 state 会导致"点很多次都不动"；每次都幂等 selectTpc 即可保证一次点中。
  const rawT = e.target instanceof Element ? e.target : null;
  const anyTpc = rawT?.closest('.me-tpc');
  let multiHeld = false; // 按在已多选的节点上：先保持多选（按住拖动 = 整组移动）；松开没拖动才收成单选
  if (anyTpc && anyTpc.nodeObj && els.map.contains(anyTpc)
      && e.button === 0 && e.pointerType !== 'touch'
      && !document.getElementById('input-box')) {
    // Ctrl/⌘+单击节点任意位置 = 多选开关（增 / 减选这个节点，不切换单选）：
    // 库自带的 Ctrl+单击只在 pointerdown 落在 .me-tpc 本身时有效（点文字 / 图片时目标不是 .me-tpc），
    // 所以这里自己接管，直接对 .me-tpc 调 selection.select / deselect（会同步 currentNodes 与 .selected）。
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey) {
      e.preventDefault();
      e.stopImmediatePropagation();
      toggleNodeMultiSelect(anyTpc);
      return;
    }
    if (!e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
      const multiNow = multiSelectedElems();
      multiHeld = multiNow.length > 1 && multiNow.includes(anyTpc);
      // 多选成员被按下时不能先 selectTpc（会把多选清成单个，之后拖动只剩鼠标下这一个节点）
      if (!multiHeld && (state.selectedNodeId !== anyTpc.nodeObj.id || !anyTpc.classList.contains('selected'))) selectTpc(anyTpc);
    }
  }
  const hit = xmindNodeDragAllowed(e);
  if (!hit) return;
  const { tpc, selectOnly } = hit;
  // 自己接管本次按下：不再让 MindElixir 的 pointerdown 拖拽 / 平移 / 框选逻辑重复处理
  e.stopImmediatePropagation();
  if (selectOnly) {
    // 点在文字 / 图片 / 媒体控件上：选中不拖动；多选中点文字 / 图片收成单选（方便拖选文字 / 看大图）
    if (multiHeld || state.selectedNodeId !== tpc.nodeObj.id || !tpc.classList.contains('selected')) selectTpc(tpc);
    return;
  }
  if (!tpc.nodeObj.parent) {
    if (multiHeld || state.selectedNodeId !== tpc.nodeObj.id || !tpc.classList.contains('selected')) selectTpc(tpc);
    return; // 根节点不可拖动
  }
  nodeDragState = {
    tpc, nodeId: tpc.nodeObj.id, startX: e.clientX, startY: e.clientY, pointerId: e.pointerId,
    dragging: false, ghost: null, srcWrap: null, dropEl: null, dropMode: '', candidates: [],
    multiHeld, // 按住的是多选成员：拖动 = 整组一起移动到落点；只点不拖 = 收成单选这个节点
  };
}

function beginNodeDrag(st, e) {
  st.dragging = true;
  try { window.getSelection()?.removeAllRanges(); } catch { /* ignore */ }
  document.body.classList.add('ml-node-dragging');
  // 源节点半透明
  const wrap = st.tpc.closest('.me-parent')?.parentElement;
  if (wrap) { wrap.classList.add('ml-drag-src'); st.srcWrap = wrap; }
  // 多选拖动：整组选中的节点一起移动（候选落点排除组内成员）
  const group = st.multiHeld ? multiSelectedElems() : [];
  const groupIds = group.length > 1 ? new Set(group.map((el) => String(el.nodeObj?.id || ''))) : null;
  st.groupCount = groupIds ? group.length : 1;
  // 幽灵卡片
  const ghost = document.createElement('div');
  ghost.className = 'ml-drag-ghost';
  const topic = String(st.tpc.nodeObj?.topic || '').replace(/\s+/g, ' ').trim() || '（空主题）';
  ghost.textContent = (st.groupCount > 1 ? `${st.groupCount} 个节点：` : '') + (topic.length > 26 ? topic.slice(0, 26) + '…' : topic);
  document.body.appendChild(ghost);
  st.ghost = ghost;
  // 候选落点：所有可见节点，排除组内成员（拖动组不能落在自己组内节点上）
  st.candidates = [...els.map.querySelectorAll('.me-tpc')]
    .filter((el) => el !== st.tpc && el.nodeObj)
    .filter((el) => !groupIds || !groupIds.has(String(el.nodeObj?.id || '')))
    .map((el) => ({ el, rect: el.getBoundingClientRect() }));
  updateNodeDrag(st, e);
}

function updateNodeDrag(st, e) {
  if (st.ghost) {
    st.ghost.style.transform = `translate(${Math.round(e.clientX + 14)}px, ${Math.round(e.clientY + 12)}px)`;
  }
  const found = pickNodeDropTarget(st, e.clientX, e.clientY);
  if (st.dropEl && (!found || found.el !== st.dropEl)) {
    st.dropEl.classList.remove('ml-drop-in', 'ml-drop-before', 'ml-drop-after');
    st.dropEl = null;
    st.dropMode = '';
  }
  if (found) {
    const cls = found.mode === 'in' ? 'ml-drop-in' : found.mode === 'before' ? 'ml-drop-before' : 'ml-drop-after';
    if (st.dropEl !== found.el || st.dropMode !== found.mode) {
      if (st.dropEl) st.dropEl.classList.remove('ml-drop-in', 'ml-drop-before', 'ml-drop-after');
      found.el.classList.remove('ml-drop-in', 'ml-drop-before', 'ml-drop-after');
      found.el.classList.add(cls);
      st.dropEl = found.el;
      st.dropMode = found.mode;
    }
  }
}

function finishNodeDrag(e, cancelled = false) {
  const st = nodeDragState;
  if (!st) return;
  if (e && e.pointerId !== undefined && e.pointerId !== st.pointerId) return;
  nodeDragState = null;
  const wasDragging = st.dragging;
  const targetEl = st.dropEl;
  const mode = st.dropMode;
  nodeDragCleanupVisuals(st);
  if (!wasDragging) {
    // 只是一次点击：多选成员被单击 → 收成单选这个节点（pointerdown 时为保留拖动没改选择）
    if (st.multiHeld) { try { selectTpc(st.tpc); } catch { /* ignore */ } }
    return;
  }
  if (cancelled || !targetEl || !mode || !mind) return;
  // 多选成员拖动：整组一起移动（父子同选只移父，子随父走；不能移到组内节点 / 自己的子树）
  const primary = st.tpc;
  const selectedNow = st.multiHeld ? multiSelectedElems() : [];
  const groupSource = selectedNow.length > 1 && selectedNow.includes(primary) ? selectedNow : [primary];
  const moveEls = planBatchMoveEls(groupSource, targetEl);
  if (!moveEls.length) { toast('不能把节点移到它自己或它的子树下面', 2600); return; }
  const targetTopic = String(targetEl.nodeObj?.topic || '节点').replace(/\s+/g, ' ').slice(0, 20);
  let ok = false;
  try {
    if (mode === 'in') ok = mind.moveNodesIn(moveEls, targetEl);
    else if (mode === 'before') ok = mind.moveNodesBefore(moveEls, targetEl);
    else ok = mind.moveNodesAfter(moveEls, targetEl);
  } catch (err) {
    console.warn('[weave] 移动节点失败', err);
  }
  if (!ok) return; // 例如拖到自己的后代上：库会拒绝，保持原样
  // 移动后保持节点选中，刷新面板；库的 moveNodes* 已触发 operation → 自动保存与重绘
  try {
    const el = findNodeElement(st.nodeId) || primary;
    state.selectedNodeId = st.nodeId;
    selectTpc(el);
    el.classList.add('pulse');
    setTimeout(() => el.classList.remove('pulse'), 1400);
    renderInspector();
  } catch { /* ignore */ }
  scheduleSave();
  scheduleApply();
  // 移动成功提示统一由 operation 监听（已移动 N 个节点 / 已移动节点，Ctrl+Z 可撤销）发出
}

function bindNodePointerInteraction() {
  els.map.addEventListener('pointerdown', onNodePointerDownCapture, true);
  window.addEventListener('pointermove', (e) => {
    const st = nodeDragState;
    if (!st || e.pointerId !== st.pointerId) return;
    if (!st.dragging) {
      if (Math.hypot(e.clientX - st.startX, e.clientY - st.startY) < 5) return;
      beginNodeDrag(st, e);
    }
    e.preventDefault();
    updateNodeDrag(st, e);
  }, true);
  window.addEventListener('pointerup', (e) => { finishNodeDrag(e, false); }, true);
  window.addEventListener('pointercancel', (e) => { finishNodeDrag(e, true); }, true);
  document.addEventListener('selectstart', (e) => { if (nodeDragState?.dragging) e.preventDefault(); }, true);
}

function bindEvents() {
  // Shift 按下状态：视频原生控件在按住 Shift 时让出点击（CSS pointer-events:none + 遮罩提示），
  // Shift 按下状态：视频预览卡显示「Shift+单击 = 在资料窗口打开」提示
  const setShiftHeld = (on) => document.body.classList.toggle('shift-held', Boolean(on));
  window.addEventListener('keydown', (e) => { if (e.key === 'Shift') setShiftHeld(true); }, true);
  window.addEventListener('keyup', (e) => { if (e.key === 'Shift') setShiftHeld(false); }, true);
  window.addEventListener('blur', () => setShiftHeld(false));

  // 拖选节点文字后按 Ctrl+C / 右键复制：只复制纯文字，覆盖 MindElixir 默认写入的节点 JSON
  document.addEventListener('copy', (e) => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return;
    const text = sel.toString();
    if (!text) return;
    const aEl = sel.anchorNode?.nodeType === 1 ? sel.anchorNode : sel.anchorNode?.parentElement;
    const fEl = sel.focusNode?.nodeType === 1 ? sel.focusNode : sel.focusNode?.parentElement;
    if (!aEl?.closest?.('#map') && !fEl?.closest?.('#map')) return;
    const ae = document.activeElement;
    if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.isContentEditable)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.clipboardData) e.clipboardData.setData('text/plain', text);
    else if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).catch(() => {});
    toast('已复制文字', 1200);
  }, true);
  els.btnRefresh.addEventListener('click', () => loadMaps().catch((err) => toast(err.message)));
  // 用户开始拖动画布 / 滚轮缩放后，大图的根节点自动居中立即停止，不抢操作
  els.map.addEventListener('pointerdown', () => { state.rootCenterPending = false; }, true);
  // 视口尺寸变化（停靠分屏 / 拖动分隔条 / 标签页切回）：处于「自动适应」时重新适配画布
  if (typeof ResizeObserver !== 'undefined' && els.map) {
    let viewResizeTimer = null;
    let lastW = 0, lastH = 0;
    const viewResizeObserver = new ResizeObserver(() => {
      const r = els.map.getBoundingClientRect();
      const w = Math.round(r.width), h = Math.round(r.height);
      if (w < 20 || h < 20) return;
      if (w === lastW && h === lastH) return;
      lastW = w; lastH = h;
      clearTimeout(viewResizeTimer);
      viewResizeTimer = setTimeout(() => {
        if (!mind || !state.autoFitView) return;
        try { fitCanvasView(); } catch { /* ignore */ }
      }, 60);
    });
    viewResizeObserver.observe(els.map);
  }
  els.map.addEventListener('wheel', () => { state.rootCenterPending = false; }, { capture: true, passive: true });
  els.btnNewFolder?.addEventListener('click', () => promptNewFolder(state.libFolder || ''));
  els.btnOrganize?.addEventListener('click', () => openOrganizeModal());
  bindLabelInput(els.nodeTagInput, 'tags');
  bindLabelInput(els.nodeAliasInput, 'aliases');
  els.libFilter?.addEventListener('input', () => {
    state.libFilterText = els.libFilter.value || '';
    renderMapList();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && els.libModal && !els.libModal.classList.contains('hidden')) {
      e.stopPropagation();
      closeLibModal(null);
    }
  }, true);
  els.btnBack.addEventListener('click', () => goHistory(-1));
  els.btnForward.addEventListener('click', () => goHistory(1));
  els.fileImport.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) importXmindFile(file);
  });
  els.btnOpenVault?.addEventListener('click', () => openVaultFolder());
  // 把 .lcyx（兼容旧 .neuron）/ .mlpack / .xmind 文件直接拖进窗口即可打开
  document.addEventListener('dragover', (e) => {
    if (e.dataTransfer?.types?.includes('Files')) e.preventDefault();
  });
  document.addEventListener('drop', (e) => {
    const files = e.dataTransfer?.files ? [...e.dataTransfer.files] : [];
    if (!files.length) return;
    e.preventDefault();
    const f = files[0];
    if (/\.(lcyx|neuron|mlpack|zip)$/i.test(f.name)) importBackupFile(f);
    else if (/\.xmind$/i.test(f.name)) importXmindFile(f);
    else toast('只支持拖入 .lcyx（兼容旧 .neuron）/ .mlpack / .xmind 文件');
  });
  els.backupImport.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) importBackupFile(file);
  });

  els.nodeNote.addEventListener('input', () => {
    const id = state.selectedNodeId;
    if (!id) return;
    const el = findNodeElement(id);
    if (!el || !el.nodeObj) return;
    el.nodeObj.note = els.nodeNote.value;
    scheduleSave();
  });
  // 正在备注框里打字时先不打断，失焦后再补同步其它窗口的更新
  els.nodeNote.addEventListener('blur', () => {
    if (state.pendingExternalMapId) setTimeout(() => applyPendingExternal(), 30);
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

  // ---------- 视频 / 文档 / 外部视频链接 ----------
  let videoTargetId = null;
  els.btnPickVideo.addEventListener('click', () => {
    if (!state.selectedNodeId) return;
    videoTargetId = state.selectedNodeId;
    els.videoFileInput.value = '';
    els.videoFileInput.click();
  });
  els.videoFileInput.addEventListener('change', () => {
    const file = els.videoFileInput.files?.[0];
    const target = videoTargetId;
    videoTargetId = null;
    els.videoFileInput.value = '';
    if (file && target) attachVideoToNode(target, file);
  });
  let audioTargetId = null;
  els.btnPickAudio.addEventListener('click', () => {
    if (!state.selectedNodeId) return;
    audioTargetId = state.selectedNodeId;
    els.audioFileInput.value = '';
    els.audioFileInput.click();
  });
  els.audioFileInput.addEventListener('change', () => {
    const file = els.audioFileInput.files?.[0];
    const target = audioTargetId;
    audioTargetId = null;
    els.audioFileInput.value = '';
    if (file && target) attachAudioToNode(target, file);
  });
  let docTargetId = null;
  els.btnPickDoc.addEventListener('click', () => {
    if (!state.selectedNodeId) return;
    docTargetId = state.selectedNodeId;
    els.docFileInput.value = '';
    els.docFileInput.click();
  });
  els.docFileInput.addEventListener('change', () => {
    const file = els.docFileInput.files?.[0];
    const target = docTargetId;
    docTargetId = null;
    els.docFileInput.value = '';
    if (file && target) attachDocToNode(target, file);
  });
  els.btnAddUrl.addEventListener('click', openUrlModal);
  els.urlConfirm.addEventListener('click', confirmAddExternalVideo);
  els.urlCancel.addEventListener('click', closeUrlModal);
  els.urlModalClose.addEventListener('click', closeUrlModal);
  els.urlModal.addEventListener('mousedown', (e) => { if (e.target === els.urlModal) closeUrlModal(); });
  els.urlInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); confirmAddExternalVideo(); }
  });

  // ---------- 资料窗口（图片 / 视频 / 文档 / 外链 / 知识图谱）统一浮窗：Esc 关闭最上层 ----------
  // ---------- 图片右键菜单：内置查看大图 / 用系统默认程序打开 / 复制图片 ----------
  els.imgMenu?.addEventListener('mousedown', (e) => {
    e.preventDefault();
    e.stopPropagation();
  });
  els.imView?.addEventListener('click', () => {
    const ctx = state.imgMenuCtx;
    closeImgMenu();
    if (ctx) openLightbox(ctx.src, { caption: ctx.caption || '' });
  });
  els.imExternal?.addEventListener('click', () => {
    const ctx = state.imgMenuCtx;
    closeImgMenu();
    if (ctx) openExternally(ctx.src, ctx.caption || '图片');
  });
  els.imLocate?.addEventListener('click', () => {
    const ctx = state.imgMenuCtx;
    closeImgMenu();
    if (ctx?.src) revealAssetFile(ctx.src);
  });
  els.imCopyPath?.addEventListener('click', () => {
    const ctx = state.imgMenuCtx;
    closeImgMenu();
    if (ctx?.src) copyAssetPath(ctx.src);
  });
  els.imCopy?.addEventListener('click', () => {
    const ctx = state.imgMenuCtx;
    closeImgMenu();
    if (ctx) copyImageToClipboard(ctx);
  });
  els.imCopyRes?.addEventListener('click', () => {
    const ctx = state.imgMenuCtx;
    closeImgMenu();
    const item = resourceImageFromCtx(ctx);
    if (item) copyResourceToClipboard(item).catch((err) => toast('复制资源失败：' + (err?.message || err), 3000));
  });
  els.imRemove?.addEventListener('click', () => {
    const ctx = state.imgMenuCtx;
    closeImgMenu();
    if (!ctx?.nodeId) return;
    removeImageFromNode(ctx.nodeId).catch((err) => toast('删除图片失败：' + (err?.message || err)));
  });
  els.imEdit?.addEventListener('click', () => {
    const ctx = state.imgMenuCtx;
    closeImgMenu();
    toggleEditMode(ctx?.nodeId || null, 'image');
  });

  // ---------- 右侧附件行右键菜单：内置查看 / 外部打开 / 移除 ----------
  els.mediaRowMenu?.addEventListener('mousedown', (e) => {
    e.preventDefault();
    e.stopPropagation();
  });
  els.mrOpen?.addEventListener('click', () => {
    const ctx = state.mediaRowMenuCtx;
    closeMediaRowMenu();
    if (ctx?.item) openMediaItem(ctx.item);
  });
  els.mrExternal?.addEventListener('click', () => {
    const ctx = state.mediaRowMenuCtx;
    closeMediaRowMenu();
    if (!ctx?.item) return;
    if (ctx.item.kind === 'url') window.open(ctx.item.url, '_blank', 'noopener');
    else openExternally(ctx.item.url, ctx.item.name || ctx.item.title || '附件');
  });
  els.mrLocate?.addEventListener('click', () => {
    const ctx = state.mediaRowMenuCtx;
    closeMediaRowMenu();
    if (ctx?.item && ctx.item.kind !== 'url') revealAssetFile(ctx.item.url);
  });
  els.mrCopyPath?.addEventListener('click', async () => {
    const ctx = state.mediaRowMenuCtx;
    closeMediaRowMenu();
    const item = ctx?.item;
    if (!item) return;
    if (item.kind === 'url') {
      const ok = await copyText(item.url);
      toast(ok ? '已复制链接' : '复制链接失败', 2200);
    } else {
      copyAssetPath(item.url);
    }
  });
  els.mrCopyRes?.addEventListener('click', () => {
    const ctx = state.mediaRowMenuCtx;
    closeMediaRowMenu();
    if (ctx?.item) copyResourceToClipboard(ctx.item).catch((err) => toast('复制资源失败：' + (err?.message || err), 3000));
  });
  els.mrEdit?.addEventListener('click', () => {
    const ctx = state.mediaRowMenuCtx;
    closeMediaRowMenu();
    if (ctx?.item?.kind !== 'video') return;
    toggleEditMode(ctx?.nodeId || null, 'video');
  });
  els.mrRemove?.addEventListener('click', () => {
    const ctx = state.mediaRowMenuCtx;
    closeMediaRowMenu();
    if (ctx?.nodeId && ctx.item) removeMediaFromNode(ctx.nodeId, ctx.item);
  });

  // ---------- 画布附件右键菜单（内置查看 / 默认程序打开 / 打开所在位置 / 复制路径或链接） ----------
  els.assetMenu?.addEventListener('mousedown', (e) => {
    e.preventDefault();
    e.stopPropagation();
  });
  els.amOpen?.addEventListener('click', () => {
    const ctx = state.assetMenuCtx;
    closeAssetMenu();
    if (ctx?.item) openMediaItem(ctx.item);
  });
  els.amExternal?.addEventListener('click', () => {
    const ctx = state.assetMenuCtx;
    closeAssetMenu();
    const item = ctx?.item;
    if (!item) return;
    if (item.kind === 'url') window.open(item.url, '_blank', 'noopener');
    else openExternally(item.url, item.name || item.title || '附件');
  });
  els.amLocate?.addEventListener('click', () => {
    const ctx = state.assetMenuCtx;
    closeAssetMenu();
    const item = ctx?.item;
    if (item && item.kind !== 'url') revealAssetFile(item.url);
  });
  els.amCopyPath?.addEventListener('click', async () => {
    const ctx = state.assetMenuCtx;
    closeAssetMenu();
    const item = ctx?.item;
    if (!item) return;
    if (item.kind === 'url') {
      const ok = await copyText(item.url);
      toast(ok ? '已复制链接' : '复制链接失败', 2200);
    } else {
      copyAssetPath(item.url);
    }
  });

  els.amCopyRes?.addEventListener('click', () => {
    const ctx = state.assetMenuCtx;
    closeAssetMenu();
    if (ctx?.item) copyResourceToClipboard(ctx.item).catch((err) => toast('复制资源失败：' + (err?.message || err), 3000));
  });
  els.amEdit?.addEventListener('click', () => {
    const ctx = state.assetMenuCtx;
    closeAssetMenu();
    if (ctx?.item?.kind !== 'video') return;
    toggleEditMode(ctx?.nodeId || null, 'video');
  });
  els.amAddBookmark?.addEventListener('click', () => {
    const ctx = state.assetMenuCtx;
    closeAssetMenu();
    if (ctx?.item?.kind !== 'video' || !ctx.video) return;
    addVideoBookmarkAtCurrent({ item: ctx.item, video: ctx.video, owner: ctx.owner, mode: 'point' })
      .catch((err) => toast('添加书签失败：' + (err?.message || err), 3000));
  });
  els.amAddRangeBookmark?.addEventListener('click', () => {
    const ctx = state.assetMenuCtx;
    closeAssetMenu();
    if (ctx?.item?.kind !== 'video' || !ctx.video) return;
    addVideoBookmarkAtCurrent({ item: ctx.item, video: ctx.video, owner: ctx.owner, mode: 'range' })
      .catch((err) => toast('添加书签失败：' + (err?.message || err), 3000));
  });

  // ---------- 文件夹资源：添加按钮 + 右键菜单（资源管理器打开 / 复制路径 / 编辑位置 / 移除） ----------
  els.btnAddFolder?.addEventListener('click', () => {
    if (!state.selectedNodeId) return;
    openFolderModal({ mode: 'add', nodeId: state.selectedNodeId });
  });
  els.folderMenu?.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); });
  els.fldOpen?.addEventListener('click', () => {
    const ctx = state.folderMenuCtx;
    closeFolderMenu();
    if (ctx?.item) openFolderResource(ctx.item);
  });
  els.fldCopy?.addEventListener('click', async () => {
    const ctx = state.folderMenuCtx;
    closeFolderMenu();
    const p = folderPathOf(ctx?.item);
    if (!p) return;
    const ok = await copyText(p);
    toast(ok ? '已复制文件夹路径：' + p : '文件夹路径：' + p, ok ? 4000 : 6000);
  });
  els.fldCopyRes?.addEventListener('click', () => {
    const ctx = state.folderMenuCtx;
    closeFolderMenu();
    if (ctx?.item) copyResourceToClipboard(ctx.item).catch((err) => toast('复制资源失败：' + (err?.message || err), 3000));
  });
  els.fldPin?.addEventListener('click', async () => {
    const ctx = state.folderMenuCtx;
    closeFolderMenu();
    if (!ctx?.item) return;
    await addToQuickAccess({ path: folderPathOf(ctx.item), name: ctx.item.name || folderBaseName(folderPathOf(ctx.item)) });
  });
  els.fldEdit?.addEventListener('click', () => {
    const ctx = state.folderMenuCtx;
    closeFolderMenu();
    if (ctx?.item) openFolderModal({ mode: 'edit', nodeId: ctx.nodeId, item: ctx.item });
  });
  els.fldRemove?.addEventListener('click', () => {
    const ctx = state.folderMenuCtx;
    closeFolderMenu();
    if (ctx?.nodeId && ctx.item) removeMediaFromNode(ctx.nodeId, ctx.item);
  });

  // ---------- 网页链接资源：添加按钮 + 右键菜单（系统浏览器打开 / 复制网址 / 编辑 / 移除） ----------
  els.btnAddWebLink?.addEventListener('click', () => {
    if (!state.selectedNodeId) return;
    openLinkModal({ mode: 'add', nodeId: state.selectedNodeId });
  });
  els.linkMenu?.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); });
  els.lkOpen?.addEventListener('click', () => {
    const ctx = state.linkMenuCtx;
    closeLinkMenu();
    if (ctx?.item) openLinkResource(ctx.item);
  });
  els.lkCopy?.addEventListener('click', async () => {
    const ctx = state.linkMenuCtx;
    closeLinkMenu();
    const u = linkUrlOf(ctx?.item);
    if (!u) return;
    const ok = await copyText(u);
    toast(ok ? '已复制网页链接：' + u : '网页链接：' + u, ok ? 4000 : 6000);
  });
  els.lkCopyRes?.addEventListener('click', () => {
    const ctx = state.linkMenuCtx;
    closeLinkMenu();
    if (ctx?.item) copyResourceToClipboard(ctx.item).catch((err) => toast('复制资源失败：' + (err?.message || err), 3000));
  });
  els.lkEdit?.addEventListener('click', () => {
    const ctx = state.linkMenuCtx;
    closeLinkMenu();
    if (ctx?.item) openLinkModal({ mode: 'edit', nodeId: ctx.nodeId, item: ctx.item });
  });
  els.lkRemove?.addEventListener('click', () => {
    const ctx = state.linkMenuCtx;
    closeLinkMenu();
    if (ctx?.nodeId && ctx.item) removeMediaFromNode(ctx.nodeId, ctx.item);
  });

  // ---------- 节点局部文字右键菜单 ----------
  els.richMenu.addEventListener('mousedown', (e) => {
    e.preventDefault(); // 避免点击菜单时把文字选区清掉
    e.stopPropagation();
  });
  els.richMenu.addEventListener('click', (e) => {
    const colorBtn = e.target.closest?.('.rm-color');
    if (colorBtn) {
      applyColorToSelection(colorBtn.dataset.color || '');
      return;
    }
    const act = e.target.closest?.('.rm-item')?.dataset.act;
    if (act === 'copy') { copySelectionText(); closeRichMenu(); }
    else if (act === 'bold') applyBoldToSelection();
    else if (act === 'linkpeer') {
      const ctx = state.richMenuCtx;
      const idx = Number(e.target.closest?.('.rm-peer-link')?.dataset.idx);
      const target = Array.isArray(state.richMenuTargets) ? state.richMenuTargets[idx] : null;
      if (!ctx || !target) return;
      closeRichMenu();
      linkSelectionToPeer(ctx, target);
    } else if (act === 'sendref') {
      const target = state.richMenuLinkTarget;
      closeRichMenu();
      if (target) showTargetInRefWindow(target.mapId, target.nodeId, target.label);
    } else if (act === 'copylink') {
      const target = state.richMenuLinkTarget;
      closeRichMenu();
      if (target) copyNodeLink(target.mapId, target.nodeId, { topic: target.label });
    } else if (act === 'mount') {
      const ctx = state.richMenuCtx;
      if (!ctx) return;
      closeRichMenu();
      openMountResModal(ctx);
    } else if (act === 'unlink') applyUnlinkToSelection();
    else if (act === 'clear') clearFormatOfSelection();
  });

  // Ctrl+V：图片粘贴到当前节点（含正在编辑节点标题 / 写备注时）；从 XMind 复制的分支（Tab 缩进文本 / 嵌套列表 HTML）粘贴为子树
  document.addEventListener('paste', (e) => {
    const cd = e.clipboardData;
    if (!cd) return;
    const active = document.activeElement;
    const imgFile = clipboardImageFile(cd);
    // 1) 正在编辑节点标题（MindElixir 的 #input-box 覆盖层）：先提交标题，再把截图贴进这个节点
    const inputBox = document.getElementById('input-box');
    if (inputBox) {
      if (!imgFile) {
        // 粘贴一枚 Weave 内链（mindlink://图谱:节点）：提交当前编辑，并把链接追加成这个节点的行内链接
        const inlineLink = parseWeaveInlineLink(cd.getData('text/plain') || '');
        if (inlineLink) {
          e.preventDefault();
          e.stopPropagation();
          const editingId = state.editingNodeId || inputBox.closest?.('.me-tpc')?.nodeObj?.id || state.selectedNodeId;
          try { inputBox.blur(); } catch { /* ignore */ }
          setTimeout(() => { pasteInlineLinkToNode(inlineLink.mapId, inlineLink.nodeId, editingId).catch((err) => toast('粘贴链接失败：' + (err?.message || err), 2800)); }, 0);
        }
        return; // 文字粘贴交给编辑框
      }
      e.preventDefault();
      e.stopPropagation();
      const editingId = state.editingNodeId || inputBox.closest?.('.me-tpc')?.nodeObj?.id || state.selectedNodeId;
      try { inputBox.blur(); } catch { /* ignore */ }
      if (!editingId) { toast('请先选中一个节点，再粘贴图片'); return; }
      setTimeout(() => attachImageToNode(editingId, imgFile), 0);
      return;
    }
    // 2) 正在写节点备注：截图同样贴进当前节点（备注文字粘贴保持默认行为）
    if (active === els.nodeNote) {
      if (!imgFile) return;
      e.preventDefault();
      e.stopPropagation();
      if (!state.selectedNodeId) { toast('请先选中一个节点，再粘贴图片'); return; }
      attachImageToNode(state.selectedNodeId, imgFile);
      return;
    }
    if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable)) return;
    const plain = cd.getData('text/plain') || '';
    // 粘贴一枚 Weave 内链（mindlink://图谱:节点）到选中节点：追加行内链接 + 双向链接
    const inlinePasted = parseWeaveInlineLink(plain);
    if (inlinePasted) {
      e.preventDefault();
      e.stopPropagation();
      if (!state.selectedNodeId) { toast('先选中要粘贴链接的节点', 2400); return; }
      pasteInlineLinkToNode(inlinePasted.mapId, inlinePasted.nodeId, state.selectedNodeId).catch((err) => toast('粘贴链接失败：' + (err?.message || err), 2800));
      return;
    }
    const html = cd.getData('text/html') || '';
    // 0) 资源剪贴板：图片 / 视频 / 文档 / 文件夹 / 链接右键「复制资源」时写进系统剪贴板的标记 → 粘贴到当前选中节点
    const resHit = /weave-resource:([a-z0-9]+)/i.exec(html + '\n' + plain);
    if (resHit) {
      const rec = readResourceClipboard();
      if (rec && rec.token === resHit[1]) {
        e.preventDefault();
        e.stopPropagation();
        if (!state.selectedNodeId) { toast('请先选中要粘贴资源的节点', 2600); return; }
        pasteResourceToNode(state.selectedNodeId, rec).catch((err) => toast('粘贴资源失败：' + (err?.message || err), 3200));
        return;
      }
    }
    // 先判断是不是树状大纲（XMind 复制分支 / 带缩进文本 / 嵌套列表）：这类要保留层级，不能被当成单张图片
    if (looksLikeOutlineClipboard(plain, html)) {
      e.preventDefault();
      parseClipboardRich(plain, html)
        .then((parsed) => {
          if (parsed?.roots?.length) {
            return pasteMindmapRoots(parsed.roots, {
              imageCount: parsed.imageCount,
              imageFailed: parsed.imageFailed,
              source: parsed.source,
              cacheReason: parsed.cacheReason || '',
              htmlImgCount: parsed.htmlImgCount || 0,
            });
          }
          toast('未能识别剪贴板里的 XMind 内容：请回到 XMind 重新复制一次（等 1 秒再粘贴），或改用纯文本缩进大纲粘贴', 4200);
        })
        .catch((err) => toast('粘贴失败：' + (err?.message || err), 3600));
      return;
    }
    if (!imgFile) return; // 普通文字：交给默认行为
    if (!state.selectedNodeId) {
      toast('请先选中一个节点，再粘贴图片');
      return;
    }
    e.preventDefault();
    attachImageToNode(state.selectedNodeId, imgFile);
  });

  // 拖图片到画布里的节点上
  const workspace = document.getElementById('workspace');
  workspace.addEventListener('dragover', (e) => {
    if ([...(e.dataTransfer?.types || [])].includes('Files')) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    }
  });
  // 把资源管理器里拖进来的文件夹直接变成文件夹资源（桌面版专属：系统只对 Electron 开放拖入项的真实硬盘路径）
  async function tryAttachDroppedFolder(nodeId, file) {
    const api = window.neuronDesktop;
    if (!api?.isDesktop || typeof api.getPathForFile !== 'function' || !file) return false;
    let p = '';
    try { p = String(api.getPathForFile(file) || '').trim(); } catch { p = ''; }
    if (!p) return false;
    try {
      const res = await fetch('/api/folder/info?path=' + encodeURIComponent(p));
      const info = await res.json().catch(() => ({}));
      if (!res.ok || !info.exists || !info.isDirectory) return false;
      const displayName = String(file.name || '').trim() || info.name || folderBaseName(info.path) || '文件夹';
      await addMediaAndSave(nodeId, { kind: 'folder', url: info.path, name: displayName }, '已添加文件夹：单击卡片在资源管理器中打开 · 右键可编辑位置');
      return true;
    } catch {
      return false;
    }
  }

  workspace.addEventListener('drop', async (e) => {
    const all = [...(e.dataTransfer?.files || [])];
    if (!all.length) return;
    e.preventDefault();
    const tpc = document.elementFromPoint(e.clientX, e.clientY)?.closest?.('.me-tpc');
    let nodeId = tpc?.dataset?.nodeid ? tpc.dataset.nodeid.replace(/^me/, '') : null;
    if (tpc?.nodeObj && tpc.nodeObj.id === nodeId) selectTpc(tpc);
    if (!nodeId) nodeId = state.selectedNodeId;
    if (!nodeId) {
      toast('请把文件拖到某个节点上，或先选中一个节点');
      return;
    }
    for (const file of all.slice(0, 6)) {
      if (await tryAttachDroppedFolder(nodeId, file)) continue;
      if (isImageFile(file)) attachImageToNode(nodeId, file);
      else if (isVideoFile(file)) attachVideoToNode(nodeId, file);
      else if (isAudioFile(file)) attachAudioToNode(nodeId, file);
      else if (isDocFile(file)) attachDocToNode(nodeId, file);
      else toast(`不支持的文件：${file.name}`);
    }
  });

  els.btnAddLink?.addEventListener('click', () => { linkSelectedNodeToPeer(); });

  els.searchInput.addEventListener('input', () => {
    clearTimeout(searchTimer);
    resetSearchEntries('');
    const q = els.searchInput.value.trim();
    if (!q) { showRecentSearches(); return; }
    searchTimer = setTimeout(runGlobalSearch, 160);
  });
  els.searchScopeBtn?.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    toggleSearchScopePop();
  });
  updateSearchScopeButton();
  els.searchInput.addEventListener('focus', () => {
    if (!els.searchInput.value.trim()) { showRecentSearches(); return; }
    if (els.searchResults.children.length) { els.searchResults.classList.remove('hidden'); syncSearchPop(); }
  });
  // 用 Enter 打开结果后输入框仍保持焦点（值已清空），再点一次输入框不会再触发 focus，这里补上
  els.searchInput.addEventListener('click', () => {
    if (!els.searchInput.value.trim()) showRecentSearches();
  });
  els.searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (els.searchScopePop && !els.searchScopePop.classList.contains('hidden')) { closeSearchScopePop(); return; }
      hideSearchResults(); els.searchInput.blur(); return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!searchEntries.length) return;
      e.preventDefault();
      clearTimeout(searchTimer);
      if (els.searchResults.classList.contains('hidden')) { els.searchResults.classList.remove('hidden'); syncSearchPop(); }
      if (searchActiveIndex < 0) setSearchActive(e.key === 'ArrowDown' ? 0 : searchEntries.length - 1);
      else setSearchActive(searchActiveIndex + (e.key === 'ArrowDown' ? 1 : -1));
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      clearTimeout(searchTimer);
      const sendRef = e.altKey && !e.shiftKey && searchListKind === 'results';
      if (searchActiveIndex >= 0 && activateSearchEntry(searchActiveIndex, e.shiftKey, sendRef)) return;
      if (searchListKind === 'results' && activateSearchEntry(0, e.shiftKey, sendRef)) return;
      runGlobalSearch();
      return;
    }
    if (e.key === 'Tab') hideSearchResults();
  });
  // Shift+单击链接类控件 = 新窗口 / 资料窗打开：捕获阶段阻止浏览器把它当成「从旧光标处扩选文字」，
  // 否则只要之前有文字选区（如编辑过文字 / 拖选过），Shift+单击链接会把整片节点都蓝色选中。
  const SHIFT_CLICK_GUARD_SEL = '.ml-ilink, .ml-link-badge, .ml-bookmark-badge, .ml-doc-chip, .ml-link-card, .ml-video-wrap';
  document.addEventListener('mousedown', (e) => {
    if (e.button !== 0 || !e.shiftKey) return;
    if (!e.target.closest?.(SHIFT_CLICK_GUARD_SEL)) return;
    e.preventDefault();
    clearNativeTextSelection();
  }, true);
  document.addEventListener('mousedown', (e) => {
    if (!e.target.closest('.search-wrap') && !e.target.closest('#linkTargetMenu')) { hideSearchResults(); closeSearchScopePop(); }
    if (!e.target.closest('#richMenu')) closeRichMenu();
    if (!e.target.closest('#imgMenu')) closeImgMenu();
    if (!e.target.closest('#mediaRowMenu')) closeMediaRowMenu();
    if (!e.target.closest('#assetMenu')) closeAssetMenu();
    if (!e.target.closest('#folderMenu')) closeFolderMenu();
    if (!e.target.closest('#linkMenu')) closeLinkMenu();
    if (!e.target.closest('#quickMenu')) closeQuickMenu();
    if (!e.target.closest('#favPop') && !e.target.closest('#btnFav') && !e.target.closest('.fav-item-menu')) closeFavoritesPanel();
    if (!e.target.closest('.fav-item-menu')) closeFavItemMenu();
    if (!e.target.closest('#mapItemMenu')) closeMapItemMenu();
    if (!e.target.closest('#linkBadgeMenu') && !e.target.closest('.ml-ctx-flyout')) closeLinkBadgeMenu();
    if (!e.target.closest('#linkTargetMenu')) closeLinkTargetMenu();
    if (!e.target.closest('.ml-ctx-flyout') && !e.target.closest('.ml-ctx-sub')) hideCtxFlyoutNow();
  });
  window.addEventListener('wheel', () => { hideCtxFlyoutNow(); closeLinkBadgeMenu(); closeLinkTargetMenu(); }, { passive: true, capture: true });
  window.addEventListener('blur', () => { hideCtxFlyoutNow(); closeLinkBadgeMenu(); closeLinkTargetMenu(); });

  // 主画布移动统一改为「按住鼠标中键拖动」；右键不再拖动平移，只打开节点右键菜单
  let mapMiddlePan = null;
  els.map.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'mouse') return;
    if (e.button === 1) {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      const v = readCanvasView();
      mapMiddlePan = { id: e.pointerId, x: v.x, y: v.y, scale: v.scale, startX: e.clientX, startY: e.clientY };
      try { els.map.setPointerCapture?.(e.pointerId); } catch { /* ignore */ }
      document.body.classList.add('map-panning');
      closeRichMenu();
      closeImgMenu();
      closeMediaRowMenu();
      closeAssetMenu();
      closeFolderMenu();
      closeLinkMenu();
      closeQuickMenu();
      closeMindMenu();
      hideSearchResults();
      return;
    }
    if (e.button === 2) {
      // 阻止 MindElixir 右键拖动平移画布；contextmenu 事件照常冒泡到节点菜单处理
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
    }
  }, true);
  els.map.addEventListener('pointermove', (e) => {
    if (!mapMiddlePan || e.pointerId !== mapMiddlePan.id) return;
    e.preventDefault();
    e.stopPropagation();
    applyCanvasView(mapMiddlePan.x + (e.clientX - mapMiddlePan.startX), mapMiddlePan.y + (e.clientY - mapMiddlePan.startY), mapMiddlePan.scale);
    state.autoFitView = false;
  }, true);
  const endMapMiddlePan = (e) => {
    if (!mapMiddlePan) return;
    if (e && e.pointerId !== undefined && e.pointerId !== mapMiddlePan.id) return;
    mapMiddlePan = null;
    document.body.classList.remove('map-panning');
  };
  window.addEventListener('pointerup', endMapMiddlePan, true);
  window.addEventListener('pointercancel', endMapMiddlePan, true);
  window.addEventListener('blur', () => endMapMiddlePan());
  els.map.addEventListener('mousedown', (e) => { if (e.button === 1) e.preventDefault(); }, true);
  els.map.addEventListener('auxclick', (e) => { if (e.button === 1) e.preventDefault(); }, true);

  // XMind 式节点交互：任意位置左键选中 + 按住拖动换父节点（Alt+拖 = 拖选文字）
  bindNodePointerInteraction();
  document.addEventListener('pointerup', () => { setTimeout(syncImageResizer, 0); }, true);

  els.map.addEventListener('click', (e) => {
    const tpc = e.target.closest?.('.me-tpc');
    if (!tpc) return;
    const text = e.target.closest?.('.text');
    if (text && text.parentElement === tpc) e.stopPropagation();
  }, false);

  els.map.addEventListener('dblclick', (e) => {
    const text = e.target.closest?.('.text');
    const tpc = text?.parentElement;
    if (text && tpc?.classList.contains('me-tpc') && tpc.nodeObj && mind) {
      if (e.target.closest('.ml-ilink')) return;
      // 纯文本节点双击直接编辑；带格式节点双击先选中词（用于局部加粗 / 变色），F2 或右键菜单再编辑文字
      if (!tpc.nodeObj.rich) {
        e.preventDefault();
        try { mind.editTopic(tpc); } catch (err) { console.warn(err); }
      }
      return;
    }
    // 纯资源节点（没有文字）：双击卡片空白处 / 媒体容器空隙 / 图片（非编辑模式）也能补文字
    // （空文字的 .text 现在有一条约 22px 的「＋ 添加文字（双击）」提示条，这里再兜底卡片其它空白区域）
    const card = e.target.closest?.('.me-tpc');
    if (!card || !card.nodeObj || !mind) return;
    if (String(card.nodeObj.topic ?? '').trim()) return;
    if (state.editMode) return;
    if (e.target.closest('video, audio, button, a, input, .ml-video-wrap, .ml-doc-chip, .ml-link-card, .ml-ibadges, .ml-vstudy, .vreg-chip, .vmark-chip, .me-tpc > img')) return;
    e.preventDefault();
    try { mind.editTopic(card); } catch (err) { console.warn(err); }
  }, false);

  // 右键：图片 → 图片菜单（查看大图 / 复制）；文字有选区 → 富文本菜单；否则节点菜单
  document.addEventListener('contextmenu', (e) => {
    if (e.__mlInternal) return; // 下面自己转发的节点菜单事件，放行给 MindElixir
    const targetEl = e.target;
    // 视频书签 chip / 书签菜单：右键由它们自己的菜单处理（它们在 .ml-media 的工具台里，不能被当成节点右键转发）
    if (targetEl.closest?.('.vmark-chip, .vmark-menu')) return;
    // 右上角跳转链接角标：右键只弹「跳转链接 / 打开链接（独立窗口）」两行小菜单，不弹节点右键菜单
    const linkBadgeHit = targetEl.closest?.('.ml-link-badge');
    if (linkBadgeHit?.parentElement?.nodeObj) {
      const tpcB = linkBadgeHit.parentElement;
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      closeRichMenu();
      closeImgMenu();
      closeMediaRowMenu();
      closeAssetMenu();
      closeFolderMenu();
      closeLinkMenu();
      closeQuickMenu();
      closeMapItemMenu();
      closeMindMenu();
      if (state.selectedNodeId !== tpcB.nodeObj.id || !tpcB.classList.contains('selected')) selectTpc(tpcB);
      openLinkBadgeMenu(linkBadgeHit, tpcB.nodeObj.id, e.clientX, e.clientY);
      return;
    }
    // 正在编辑节点文字时，在 #input-box 里选中文字右键 → 同样弹富文本菜单（加粗 / 颜色 / 行内链接）
    const editBox = targetEl.closest?.('#input-box');
    if (editBox) {
      const editId = state.editingNodeId;
      const editTpc = editId ? findNodeElement(editId) : null;
      const sel = window.getSelection();
      if (editTpc?.nodeObj && sel && sel.rangeCount && !sel.isCollapsed) {
        const range = sel.getRangeAt(0);
        if (editBox.contains(range.startContainer) && editBox.contains(range.endContainer)) {
          const raw = editBoxDraftText(editBox);
          const draft = raw.trim();
          const lead = raw.length - raw.replace(/^\s+/, '').length;
          const offs = textOffsetsFromRange(range, editBox);
          const start = Math.max(0, Math.min(draft.length, offs.start - lead));
          const end = Math.max(0, Math.min(draft.length, offs.end - lead));
          if (end > start) {
            e.preventDefault();
            e.stopPropagation();
            e.stopImmediatePropagation();
            if (state.selectedNodeId !== editId || !editTpc.classList.contains('selected')) selectTpc(editTpc);
            openRichMenu({ nodeId: editId, start, end, fromEdit: true }, e.clientX, e.clientY);
            return;
          }
        }
      }
    }
    const textEl = targetEl.closest?.('.text');
    const tpcFromText = textEl && textEl.parentElement?.classList.contains('me-tpc') ? textEl.parentElement : null;
    const tpc = tpcFromText || targetEl.closest?.('.me-tpc');
    if (!tpc?.nodeObj) {
      // 画布空白处右键：不弹浏览器原生菜单，也不平移画布
      if (targetEl.closest?.('#map') || targetEl.closest?.('#workspace')) e.preventDefault();
      return;
    }
    // 节点内的附件（本地视频 / 文档 / 视频链接）：右键弹附件菜单（内置查看 / 默认程序打开 / 所在位置 / 复制路径）
    const mediaBox = targetEl.closest?.('.ml-media');
    if (mediaBox && mediaBox.parentElement === tpc) {
      const hit = targetEl.closest?.('.ml-video-wrap, .ml-doc-chip, .ml-link-card');
      const item = hit?.__mlItem;
      if (item) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        if (state.selectedNodeId !== tpc.nodeObj.id) selectTpc(tpc);
        closeRichMenu();
        const mediaVideo = hit.matches?.('.ml-video-wrap') ? hit.querySelector('video') : null;
        openAssetMenu({ item, nodeId: tpc.nodeObj.id, video: mediaVideo, owner: mediaVideo ? { node: tpc.nodeObj, item, el: tpc } : null }, e.clientX, e.clientY);
        return;
      }
    }
    const imgEl = targetEl.closest?.('.me-tpc > img');
    if (imgEl && imgEl.parentElement === tpc) {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      if (state.selectedNodeId !== tpc.nodeObj.id || !tpc.classList.contains('selected')) selectTpc(tpc);
      closeRichMenu();
      openImgMenu({ nodeId: tpc.nodeObj.id, src: imgEl.currentSrc || imgEl.src, caption: tpc.nodeObj.topic || '' }, e.clientX, e.clientY);
      return;
    }
    if (state.selectedNodeId !== tpc.nodeObj.id || !tpc.classList.contains('selected')) selectTpc(tpc);
    // 1) 节点文字内有选区 → 富文本菜单（加粗 / 颜色 / 跨窗口建链 / 挂载资源 / 移除链接 / 清除格式）
    if (textEl && tpcFromText) {
      const sel = window.getSelection();
      const activeRange = sel && sel.rangeCount && !sel.isCollapsed
        && textEl.contains(sel.getRangeAt(0).startContainer) && textEl.contains(sel.getRangeAt(0).endContainer)
        ? sel.getRangeAt(0) : null;
      const openCtxMenu = (start, end) => {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        openRichMenu({ nodeId: tpc.nodeObj.id, start, end }, e.clientX, e.clientY);
      };
      // 1a) 右键直接点在行内跳转链接 / 挂载到文字的资源上（没选中它）：自动选中这一段并弹同款富文本菜单
      //     → 直接「移除链接 / 清除格式」，而不是只弹节点右键菜单
      const linkSpan = targetEl.closest?.('.ml-ilink');
      if (linkSpan && textEl.contains(linkSpan)) {
        let covered = false;
        if (activeRange) { try { covered = activeRange.intersectsNode(linkSpan); } catch { covered = false; } }
        if (!covered) {
          const range = document.createRange();
          range.selectNodeContents(linkSpan);
          const { start, end } = textOffsetsFromRange(range, textEl);
          if (end > start) {
            selectOffsets(textEl, start, end);
            openCtxMenu(start, end);
            return;
          }
        }
      }
      if (activeRange) {
        const { start, end } = textOffsetsFromRange(activeRange, textEl);
        if (end > start) { openCtxMenu(start, end); return; }
      }
    }
    // 2) 节点菜单：统一由这里转发到 .me-tpc（库的菜单只认节点本身）
    //    自己 preventDefault + 转发，避免点在文字 span / 图片 / 附件上时受浏览器原生菜单或冒泡差异影响
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    const synth = new MouseEvent('contextmenu', {
      bubbles: true, cancelable: true, view: window, button: 2, buttons: 2, clientX: e.clientX, clientY: e.clientY,
    });
    synth.__mlInternal = true;
    tpc.dispatchEvent(synth);
    // 原生菜单在 200ms 后才显示（MindElixir 内部 setTimeout），显示后追加「跳转链接 / 打开链接（独立窗口）」子菜单
    const menuNodeId = tpc.nodeObj.id;
    const token = ++ctxMenuToken;
    let tries = 0;
    const tryDecorate = () => {
      if (token !== ctxMenuToken) return;
      if (isMindMenuOpen()) {
        decorateNodeContextMenu(menuNodeId);
        return;
      }
      if (++tries < 14) setTimeout(tryDecorate, 50);
    };
    setTimeout(tryDecorate, 215);
  }, true);

  // 点击节点内图片：统一约定（materials.js）—— 单击 / Shift+单击 = 资料窗口（灯箱内置查看）；右键菜单才有「用系统默认程序打开」
  document.addEventListener('click', (e) => {
    const img = e.target.closest?.('.me-tpc > img');
    if (img) {
      e.preventDefault();
      e.stopPropagation();
      const tpc = img.parentElement;
      if (tpc?.nodeObj) {
        if (state.selectedNodeId !== tpc.nodeObj.id) selectTpc(tpc);
        syncImageResizer();
        const src = img.currentSrc || img.src;
        if (state.editMode) {
          // 编辑模式：左键只选中节点，不打开查看器；拖右下角手柄缩放
        } else {
          clickNodeImageForZoom({ src, rect: img.getBoundingClientRect(), caption: tpc.nodeObj.topic || '', shiftKey: e.shiftKey });
        }
      }
      return;
    }
    const a = e.target.closest?.('.ml-ilink');
    if (!a) return;
    // 在链接文字上拖选文字时不触发跳转；但 Shift+单击 = 新窗口打开、Alt+单击 = 指定窗口显示，不能因此挡掉跳转
    const selNow = window.getSelection();
    if (!e.shiftKey && !e.altKey && selNow && !selNow.isCollapsed && selNow.toString().trim()) return;
    e.preventDefault();
    e.stopPropagation();
    const resId = a.dataset.mlRes || '';
    if (resId) {
      const srcTpc = a.closest('.me-tpc');
      const srcNode = srcTpc?.nodeObj;
      const item = (Array.isArray(srcNode?.media) ? srcNode.media : []).find((m) => m && m.id === resId);
      if (!item) { toast('这条文字挂载的资源已不存在（可右键「移除链接」清理）'); return; }
      if (srcNode && state.selectedNodeId !== srcNode.id) {
        state.selectedNodeId = srcNode.id;
        try { mind?.selectNode(srcTpc); } catch { /* ignore */ }
        renderInspector();
      }
      const act = activateMaterial(item, e);
      if (act === MATERIAL_ACTIONS.INLINE) openMaterialInDoc(item);
      return;
    }
    const href = a.dataset.mlLink || '';
    if (href.startsWith('mindlink://')) {
      const raw = href.slice('mindlink://'.length);
      const sep = raw.indexOf(':');
      if (sep > 0) {
        const targetMap = raw.slice(0, sep);
        const targetNode = raw.slice(sep + 1);
        if (e.altKey && !e.shiftKey) {
          clearNativeTextSelection();
          showTargetInRefWindow(targetMap, targetNode, String(a.textContent || '').trim().slice(0, 40));
          return;
        }
        if (e.shiftKey) clearNativeTextSelection();
        const srcTpc = a.closest('.me-tpc');
        if (srcTpc?.nodeObj) rememberHistoryNode(srcTpc.nodeObj.id);
        followNodeLink(targetMap, targetNode, { newWindow: e.shiftKey });
      }
    } else if (href) {
      window.open(href, '_blank', 'noopener');
    }
  }, true);

  document.addEventListener('keydown', (e) => {
    // 可配置快捷键（Ctrl+K 搜索 / F 聚焦 / H 专注 / B 书签 / Ctrl+/ 折叠展开 / Ctrl+S 保存 / F1 指引 / Alt+K 切换窗口 / Alt+L 链到窗口…）
    // 统一在 window 捕获阶段的快捷键注册表里处理（见 setupShortcutSettingsUI / onShortcutKeydownCapture）；这里只保留固定快捷键。
    if ((e.ctrlKey || e.metaKey) && e.altKey && e.code === 'Slash') {
      e.preventDefault();
      if (e.shiftKey) expandAllSecondary();
      else collapseAllSecondary();
      return;
    }
    // Shift+E：把当前选中节点的视频在独立资料窗口打开（可拖到另一块屏幕；拖回主窗口自动拼合）
    if (e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && (e.key === 'E' || e.key === 'e')) {
      const ae = document.activeElement;
      const typing = ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.isContentEditable || ae.id === 'input-box');
      if (!typing && !document.querySelector('#input-box') && !isMindMenuOpen() && state.selectedNodeId) {
        e.preventDefault();
        openSelectedNodeVideoDetached();
        return;
      }
    }
    // 固定快捷键：Alt+←/→ 翻书签页（可配置动作见 SHORTCUT_ACTIONS）
    if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight') && state.currentMapId) {
      const ae = document.activeElement;
      const typing = ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.isContentEditable);
      if (!typing) {
        e.preventDefault();
        goBookmarkPage((state.bookmarkPage || 0) + (e.key === 'ArrowRight' ? 1 : -1));
        return;
      }
    }
    if (e.key === 'Escape') {
      if (closeInlineImgZoom()) { /* 已关闭原位放大图片 */ }
      else if (closeBookmarkMenu()) { /* 已关闭书签菜单 */ }
      else if (closeTopDocLayer()) { /* 已关闭最上层浮动资料窗口 */ }
      else if (!els.urlModal.classList.contains('hidden')) closeUrlModal();
      else if (mountResEls().modal && !mountResEls().modal.classList.contains('hidden')) closeMountResModal();
      else if (!folderModalEls().modal?.classList.contains('hidden')) closeFolderModal();
      else if (linkModalEls().modal && !linkModalEls().modal.classList.contains('hidden')) closeLinkModal();
      else if (els.folderMenu && !els.folderMenu.classList.contains('hidden')) closeFolderMenu();
      else if (els.linkMenu && !els.linkMenu.classList.contains('hidden')) closeLinkMenu();
      else if (els.quickMenu && !els.quickMenu.classList.contains('hidden')) closeQuickMenu();
      else if (!els.richMenu.classList.contains('hidden')) closeRichMenu();
      else if (!els.imgMenu.classList.contains('hidden')) closeImgMenu();
      else if (els.mediaRowMenu && !els.mediaRowMenu.classList.contains('hidden')) closeMediaRowMenu();
      else if (els.assetMenu && !els.assetMenu.classList.contains('hidden')) closeAssetMenu();
      else if (els.mapItemMenu && !els.mapItemMenu.classList.contains('hidden')) closeMapItemMenu();
      else if (linkBadgeMenu && !linkBadgeMenu.classList.contains('hidden')) closeLinkBadgeMenu();
      else if (isMindMenuOpen()) closeMindMenu();
      else if (mind?.isFocusMode) { e.preventDefault(); toggleMindFocusMode(); return; }
      else if (state.editMode) {
        setEditMode(false);
        toast('已退出编辑模式：图片单击恢复放大、视频单击恢复播放', 2400);
      }
      hideSearchResults();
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
    const srcTpc = anchor.closest('.me-tpc');
    if (srcTpc?.nodeObj) rememberHistoryNode(srcTpc.nodeObj.id);
    const raw = href.slice('mindlink://'.length);
    const sep = raw.indexOf(':');
    if (sep > 0) followNodeLink(raw.slice(0, sep), raw.slice(sep + 1), { newWindow: e.shiftKey });
  }, true);

  document.addEventListener('visibilitychange', () => {
    if (document.hidden && state.dirty) flushSave();
  });
}

// ---------------- 多窗口实时同步（唯一数据源 = 服务端 vault；各窗口只是同一份数据的渲染视图） ----------------
let syncSidebarTimer = null;
function syncSidebarSoon() {
  clearTimeout(syncSidebarTimer);
  syncSidebarTimer = setTimeout(() => { loadMaps().catch(() => {}); }, 220);
}

function isLocalBusy() {
  if (state.dirty) return true;
  if (editingTextNow()) return true;
  if (els.urlModal && !els.urlModal.classList.contains('hidden')) return true;
  if (mountResEls().modal && !mountResEls().modal.classList.contains('hidden')) return true;
  if (document.activeElement === els.nodeNote) return true; // 备注输入中，失焦后补同步
  return false;
}

function getMapTransformEl() {
  return els.map.querySelector('.map-canvas') || mind?.map || null;
}

// 另一个窗口保存了当前打开的 Weave：重新读取唯一数据源，保留本窗口的缩放 / 位置 / 选中
async function reloadCurrentMapFromServer(mapId, { preserveView = true, reason = '' } = {}) {
  captureAllVideoPlayback();
  invalidateMapTextCache(mapId);
  const rec = await fetchMapRecord(mapId, { force: true });
  if (state.currentMapId !== mapId) return;
  const transformEl = getMapTransformEl();
  const oldTransform = preserveView && transformEl ? transformEl.style.transform : '';
  const wasAutoFit = state.autoFitView;
  const selId = state.selectedNodeId;
  state.silent = true;
  try {
    state.title = rec.title;
    state.links = rec.links || {};
    state.resolvedLinks = rec.resolvedLinks || {};
    state.incomingLinks = rec.incomingLinks || {};
    state.bookmarks = Array.isArray(rec.bookmarks) ? rec.bookmarks : [];
    if (state.bookmarkPage >= Math.max(1, Math.ceil(state.bookmarks.length / BOOKMARK_PAGE_SIZE))) state.bookmarkPage = 0;
    els.mapTitle.textContent = rec.title;
    updateDocumentTitle();
    try { dock?.setTitle('map', rec.title ? '知识图谱 · ' + rec.title : '知识图谱'); } catch { /* ignore */ }
    renderBookmarks();
    const data = rec.data;
    if (selId) expandPath(data.nodeData, selId);
    await mountMind(data);
    // mountMind 会 scaleFit，把本窗口原来看到的位置 / 缩放还原回去
    const mapEl = getMapTransformEl();
    if (preserveView && oldTransform && mapEl) {
      const parsed = parseCanvasTransform(oldTransform, mind?.scaleVal || 1);
      if (mind) mind.scaleVal = parsed.scale;
      mapEl.style.transformOrigin = VIEW_ORIGIN;
      mapEl.style.transform = formatCanvasTransform(parsed.x, parsed.y, parsed.scale);
      state.autoFitView = wasAutoFit; // 同步刷新不是用户手动平移：保留原来的「自动适应」状态
    }
    await nextFrame();
    applyNodeEnhancements();
    // 地图重载后：资料窗口（独立 docwin / 资料面板）里的视频学习面板可能还握着被替换掉的旧附件引用，
    // 发一个不带 url 的刷新通知，让它们按 url + clip 重新绑定到新数据并刷新书签 / 片段 / 字幕（scope='reload' 供测试区分）
    try { window.dispatchEvent(new CustomEvent('neuron:video-meta-changed', { detail: { url: '', scope: 'reload' } })); } catch { /* ignore */ }
    if (selId) {
      const el = findNodeElement(selId);
      if (el) {
        state.selectedNodeId = selId;
        try { mind?.selectNode(el); } catch { /* ignore */ }
      } else {
        state.selectedNodeId = null;
      }
    }
    state.lastFocus = null;
    renderInspector();
    setSaveStatus('已同步');
  } finally {
    state.silent = false;
  }
  if (reason === 'external' && Date.now() > linkUiToastGuardUntil) toast('另一个窗口修改了这份 Weave，已同步', 2000);
}

let externalApplying = false;
let externalBusyTimer = null;
function scheduleExternalRetry(delay = 320) {
  if (externalBusyTimer) return;
  externalBusyTimer = setTimeout(() => {
    externalBusyTimer = null;
    if (state.pendingExternalMapId) applyPendingExternal();
  }, delay);
}
async function applyPendingExternal() {
  const mapId = state.pendingExternalMapId;
  if (!mapId || mapId !== state.currentMapId || externalApplying) return;
  // 本地还在保存 / 编辑：稍后自动重试（不能只等失焦，否则粘贴/编辑后可能一直不同步）
  if (isLocalBusy()) { scheduleExternalRetry(); return; }
  state.pendingExternalMapId = null;
  externalApplying = true;
  try {
    await reloadCurrentMapFromServer(mapId, { preserveView: true, reason: 'external' });
  } catch (err) {
    console.warn('同步其它窗口的修改失败', err);
    // 网络 / 读取偶发失败：保留待同步标记稍后重试
    if (state.currentMapId === mapId && !state.pendingExternalMapId) state.pendingExternalMapId = mapId;
    scheduleExternalRetry(800);
  } finally {
    externalApplying = false;
    // 应用期间又来了新的事件，继续跟上
    if (state.pendingExternalMapId && state.pendingExternalMapId === state.currentMapId) {
      setTimeout(() => applyPendingExternal(), 60);
    }
  }
}

async function handleRemoteMapDeleted(id) {
  await loadMaps().catch(() => {});
  if (state.currentMapId !== id) return;
  clearTimeout(state.saveTimer);
  clearSaveRetry();
  state.dirty = false;
  state.pendingExternalMapId = null;
  destroyMind();
  state.currentMapId = null;
  state.title = '';
  state.links = {};
  state.resolvedLinks = {};
  state.incomingLinks = {};
  state.selectedNodeId = null;
  state.history = [];
  state.histIndex = -1;
  state.lastFocus = null;
  els.mapTitle.textContent = '未打开 Weave';
  updateDocumentTitle();
  els.emptyState.classList.remove('hidden');
  showInspectorEmpty();
  updateNavButtons();
  setSaveStatus('');
  if (state.maps.length) await openMap(state.maps[0].id, { pushHistory: true });
  toast('这份 Weave 已在另一个窗口被删除', 3000);
}

function setupSync() {
  if (typeof EventSource === 'undefined') return;
  const es = new EventSource('/api/events?client=' + encodeURIComponent(CLIENT_ID));
  es.onmessage = (ev) => {
    let msg;
    try { msg = JSON.parse(ev.data); } catch { return; }
    if (!msg || !msg.type) return;
    if (msg.type === 'map-saved') {
      invalidateMapTextCache(msg.id);
      syncSidebarSoon();
      if (msg.id === state.currentMapId) {
        state.pendingExternalMapId = msg.id;
        applyPendingExternal();
      }
    } else if (msg.type === 'map-created') {
      syncSidebarSoon();
    } else if (msg.type === 'map-deleted') {
      invalidateMapTextCache(msg.id);
      handleRemoteMapDeleted(msg.id);
    } else if (msg.type === 'maps-reloaded') {
      mapTextCacheClear();
      syncSidebarSoon();
      if (state.currentMapId) {
        state.pendingExternalMapId = state.currentMapId;
        applyPendingExternal();
      }
    } else if (msg.type === 'templates-changed') {
      customTemplatesCache = null;
      if (templateMenuEl) { closeTemplateMenu(); openTemplateMenu(); }
    } else if (msg.type === 'quick-access-changed') {
      refreshQuickAccess();
    } else if (msg.type === 'favorites-changed') {
      loadFavorites().catch(() => {});
    } else if (msg.type === 'vault-changed') {
      // 知识库文件夹被切换 / 迁移：整个窗口换到新的知识库
      if (window.__weaveVaultReloading) return;
      window.__weaveVaultReloading = true;
      setTimeout(() => { location.href = '/'; }, 500);
    }
  };
  es.onerror = () => { /* 浏览器会自动重连 */ };
  window.addEventListener('beforeunload', () => { try { es.close(); } catch { /* ignore */ } });
}

// ---------------- 全局收藏（跨文件常看节点；vault 级 favorites.json，多窗口共享） ----------------
let favPopEl = null;
let favItemMenuEl = null;
function favoriteForNode(mapId, nodeId) {
  return (state.favorites || []).find((it) => it.mapId === mapId && it.nodeId === nodeId) || null;
}
async function loadFavorites() {
  try {
    const r = await api('/api/favorites');
    state.favorites = Array.isArray(r?.items) ? r.items : [];
  } catch { /* 读取失败保留旧列表 */ }
  renderFavBadge();
  if (favPopEl && !favPopEl.classList.contains('hidden')) paintFavoritesPanel();
}
async function favoritesOp(op) {
  const r = await api('/api/favorites', jsonOptions('POST', op));
  if (Array.isArray(r?.items)) {
    state.favorites = r.items;
    renderFavBadge();
    if (favPopEl) paintFavoritesPanel();
  }
  return r;
}
function renderFavBadge() {
  const n = Array.isArray(state.favorites) ? state.favorites.length : 0;
  const badge = document.getElementById('favCount');
  if (badge) badge.textContent = n ? String(n) : '';
  const btn = document.getElementById('btnFav');
  if (btn) btn.classList.toggle('has-favs', n > 0);
}
async function addFavoriteNode(mapId, nodeId, name = '') {
  if (!mapId || !nodeId) return null;
  try {
    const r = await favoritesOp({ action: 'add', mapId, nodeId, name });
    toast(r?.existed ? '这个节点已经在全局收藏里了' : `已加入全局收藏：${r?.item?.name || ''}（点顶栏「收藏」随时打开）`, 2400);
    return r?.item || null;
  } catch (err) {
    toast('加入全局收藏失败：' + (err?.message || err), 2800);
    return null;
  }
}
async function toggleFavoriteNode(mapId, nodeId, name = '') {
  const existing = favoriteForNode(mapId, nodeId);
  if (existing) {
    try {
      await favoritesOp({ action: 'remove', id: existing.id });
      toast(`已取消全局收藏：${existing.name}`, 2200);
    } catch (err) { toast('取消收藏失败：' + (err?.message || err), 2600); }
    return;
  }
  await addFavoriteNode(mapId, nodeId, name);
}
function closeFavItemMenu() {
  if (favItemMenuEl) {
    try { favItemMenuEl.remove(); } catch { /* ignore */ }
    favItemMenuEl = null;
  }
}
async function renameFavorite(fav) {
  if (!fav) return;
  const name = await libAskText({ title: '重命名全局收藏', label: '收藏名称', value: fav.name || '', placeholder: '例如：常看的节点', okText: '保存', required: true });
  if (!name || !String(name).trim()) return;
  try {
    await favoritesOp({ action: 'rename', id: fav.id, name: String(name).trim() });
    toast('已重命名收藏', 2000);
  } catch (err) { toast('重命名失败：' + (err?.message || err), 2600); }
}
function openFavItemMenu(fav, x, y) {
  closeFavItemMenu();
  if (!fav) return;
  const menu = make('div', 'img-menu fav-item-menu');
  const add = (ico, text, fn, cls = '') => {
    const b = make('button', 'im-item' + (cls ? ' ' + cls : ''));
    setIconLabel(b, `${ico} ${text}`, 'sparkle');
    b.type = 'button';
    b.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); closeFavItemMenu(); fn(); });
    menu.appendChild(b);
    return b;
  };
  menu.appendChild(make('div', 'im-head', `收藏：${truncateText(fav.name || '', 16)}`));
  add('⇄', '在指定窗口显示（不跳转）', () => showTargetInRefWindow(fav.mapId, fav.nodeId, fav.name || ''));
  add('🪟', '在新参考窗口打开', () => openRefWindow({ mapId: fav.mapId, nodeId: fav.nodeId }));
  add('🔗', '复制链接地址（Weave 内链）', () => { copyNodeLink(fav.mapId, fav.nodeId, { topic: fav.name || '' }); });
  add('✏️', '重命名…', () => { renameFavorite(fav).catch(() => {}); });
  menu.appendChild(make('div', 'im-sep'));
  add('🗑', '移除收藏', async () => {
    try { await favoritesOp({ action: 'remove', id: fav.id }); toast(`已移除收藏：${fav.name}`, 2200); } catch (err) { toast('移除失败：' + (err?.message || err), 2600); }
  }, 'im-danger');
  document.body.appendChild(menu);
  menu.style.left = Math.max(8, Math.min(x, window.innerWidth - menu.offsetWidth - 8)) + 'px';
  menu.style.top = Math.max(8, Math.min(y, window.innerHeight - menu.offsetHeight - 8)) + 'px';
  favItemMenuEl = menu;
}
function closeFavoritesPanel() {
  if (!favPopEl) return;
  try { favPopEl.remove(); } catch { /* ignore */ }
  favPopEl = null;
}
function favoriteJump(fav, { shiftKey = false, altKey = false } = {}) {
  if (!fav) return;
  if (altKey && !shiftKey) {
    clearNativeTextSelection();
    closeFavoritesPanel();
    showTargetInRefWindow(fav.mapId, fav.nodeId, fav.name || '');
    return;
  }
  if (shiftKey) {
    closeFavoritesPanel();
    openRefWindow({ mapId: fav.mapId, nodeId: fav.nodeId });
    return;
  }
  closeFavoritesPanel();
  const meta = state.maps?.find?.((m) => m.id === fav.mapId);
  if (!meta) { toast('收藏对应的知识图谱已不存在（文件可能已被删除）', 3000); return; }
  jumpTo(fav.mapId, fav.nodeId).then((ok) => { if (ok === false) toast('收藏的节点可能已被删除（可在「收藏」里移除这条）', 2800); });
}
function paintFavoritesPanel() {
  if (!favPopEl) return;
  const list = favPopEl.querySelector('.fav-list');
  if (!list) return;
  const items = Array.isArray(state.favorites) ? state.favorites : [];
  const count = favPopEl.querySelector('.fav-count-num');
  if (count) count.textContent = `（${items.length}）`;
  const addCur = favPopEl.querySelector('.fav-add-current');
  if (addCur) {
    const selId = state.selectedNodeId;
    const selNode = selId ? findNodeElement(selId)?.nodeObj : null;
    const already = selId && favoriteForNode(state.currentMapId, selId);
    addCur.disabled = !selNode;
    addCur.textContent = already ? '当前节点已收藏' : '＋ 收藏当前选中节点';
  }
  list.innerHTML = '';
  if (!items.length) {
    list.appendChild(make('div', 'fav-empty', '还没有全局收藏：选中一个节点后右键「收藏到全局收藏」，或点上方「＋ 收藏当前选中节点」'));
    return;
  }
  for (const fav of items) {
    const row = make('div', 'fav-row');
    row.dataset.favId = fav.id;
    row.dataset.mapId = fav.mapId;
    row.dataset.nodeId = fav.nodeId;
    row.tabIndex = 0;
    const meta = state.maps?.find?.((m) => m.id === fav.mapId);
    const fileTitle = (meta && meta.title) || fav.mapTitle || '（文件已不存在）';
    const main = make('div', 'fav-row-main');
    main.appendChild(make('div', 'fav-row-name', fav.name || '未命名收藏'));
    main.appendChild(make('div', 'fav-row-sub', `《${fileTitle}》${meta?.folder ? ' · ' + meta.folder : ''}`));
    row.appendChild(main);
    const x = make('button', 'fav-x', '×');
    x.type = 'button';
    x.title = '移除这条全局收藏（不影响节点）';
    x.addEventListener('click', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      try { await favoritesOp({ action: 'remove', id: fav.id }); toast(`已移除收藏：${fav.name}`, 2000); } catch (err) { toast('移除失败：' + (err?.message || err), 2400); }
    });
    row.appendChild(x);
    row.title = '单击在当前窗口跳到这个节点 · Shift+单击新开参考窗口 · Alt+单击在指定窗口显示 · 右键更多';
    row.addEventListener('click', (e) => favoriteJump(fav, { shiftKey: e.shiftKey, altKey: e.altKey && !e.shiftKey }));
    row.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); openFavItemMenu(fav, e.clientX, e.clientY); });
    row.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); favoriteJump(fav); } });
    list.appendChild(row);
  }
}
function openFavoritesPanel() {
  if (favPopEl) { closeFavoritesPanel(); return; }
  closeBookmarkMenu();
  const btn = els.btnFav;
  const pop = make('div', 'fav-pop');
  pop.id = 'favPop';
  pop.setAttribute('role', 'menu');
  const head = make('div', 'fav-head');
  head.appendChild(wi('sparkle', 'no-mr'));
  head.appendChild(document.createTextNode(' 全局收藏 '));
  head.appendChild(make('span', 'fav-count-num', ''));
  const addCur = make('button', 'fav-add-current', '＋ 收藏当前选中节点');
  addCur.type = 'button';
  addCur.addEventListener('click', async (e) => {
    e.preventDefault();
    e.stopPropagation();
    const id = state.selectedNodeId;
    const node = id ? findNodeElement(id)?.nodeObj : null;
    if (!id || !node) { toast('先在画布上选中一个节点', 2200); return; }
    await addFavoriteNode(state.currentMapId, id, node.topic || '');
    paintFavoritesPanel();
  });
  head.appendChild(addCur);
  pop.appendChild(head);
  pop.appendChild(make('div', 'fav-tip', '跨文件收藏常看的节点：单击跳转 · Shift+单击新开参考窗口 · Alt+单击在指定窗口显示 · 右键改名 / 复制链接 / 移除'));
  const list = make('div', 'fav-list');
  pop.appendChild(list);
  document.body.appendChild(pop);
  favPopEl = pop;
  paintFavoritesPanel();
  const r = btn?.getBoundingClientRect();
  const pw = pop.offsetWidth || 340;
  const left = r ? Math.max(8, Math.min(r.left, window.innerWidth - pw - 8)) : 16;
  pop.style.left = Math.round(left) + 'px';
  pop.style.top = Math.round((r ? r.bottom + 6 : 50)) + 'px';
  pop.style.maxHeight = Math.max(180, window.innerHeight - (r ? r.bottom + 18 : 70)) + 'px';
}
function setupFavoritesUI() {
  els.btnFav?.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); openFavoritesPanel(); });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    closeFavItemMenu();
    if (favPopEl) closeFavoritesPanel();
  }, true);
  renderFavBadge();
}

// ---------------- 多选批量操作（Ctrl+单击 / 空白框选 2 个以上节点后浮出的工具条） ----------------
let movePickTimer = 0;
function multiSelectedElems() {
  const list = Array.isArray(mind?.currentNodes) ? mind.currentNodes : [];
  return list.filter((el) => el?.nodeObj && el.isConnected && els.map?.contains(el));
}
/** Ctrl/⌘+单击节点：切换这个节点是否在多选集合里（首次多选会保留之前的单选节点）。 */
function toggleNodeMultiSelect(tpc) {
  if (!tpc?.nodeObj || !mind) return;
  const cur = Array.isArray(mind.currentNodes) ? mind.currentNodes.filter((el) => el?.nodeObj) : [];
  const inSel = cur.includes(tpc);
  if (typeof mind.selection?.select === 'function' && typeof mind.selection?.deselect === 'function') {
    if (inSel) mind.selection.deselect(tpc);
    else mind.selection.select(tpc);
  } else {
    // 兜底：手动维护 currentNodes / .selected / 事件（库版本变了也不会失效）
    if (inSel) {
      tpc.classList.remove('selected');
      mind.currentNodes = cur.filter((el) => el !== tpc);
      try { mind.bus.fire('unselectNodes', [tpc.nodeObj]); } catch { /* ignore */ }
    } else {
      tpc.classList.add('selected');
      mind.currentNodes = [...cur, tpc];
      try { mind.bus.fire('selectNodes', [tpc.nodeObj]); } catch { /* ignore */ }
    }
  }
  if (!inSel || cur.length <= 1) {
    state.selectedNodeId = tpc.nodeObj.id;
    try { renderInspector(); } catch { /* ignore */ }
  } else {
    // 取消的是当前右侧面板显示的节点：改显示剩下的最后一个
    const rest = (mind.currentNodes || []).filter((el) => el?.nodeObj);
    const last = rest[rest.length - 1];
    if (last) {
      state.selectedNodeId = last.nodeObj.id;
      try { renderInspector(); } catch { /* ignore */ }
    }
  }
  try { syncMultiSelectBar(); } catch { /* ignore */ }
  broadcastSwapView();
}
function syncMultiSelectBar() {
  const bar = document.getElementById('multiBar');
  if (!bar) return;
  const list = multiSelectedElems();
  const show = list.length >= 2;
  bar.classList.toggle('hidden', !show);
  if (!show) return;
  const cnt = bar.querySelector('.mb-count');
  if (cnt) cnt.textContent = `已选 ${list.length} 个节点`;
  const moveBtn = bar.querySelector('[data-mb="move"]');
  if (moveBtn) moveBtn.title = `把选中的 ${list.length} 个节点移到另一个节点下面（也可直接按住某个选中节点拖到目标节点上，整组一起移动）`;
}
function closeMovePickModal() {
  clearTimeout(movePickTimer);
  document.getElementById('movePickModal')?.remove();
}
function nodeHasAncestorId(node, ancestorId) {
  let p = node?.parent || null;
  while (p) {
    if (String(p.id) === String(ancestorId)) return true;
    p = p.parent || null;
  }
  return false;
}
/** 多选移动时实际要移动的节点：父子同选只移父（子随父走）、排除目标自身与目标在其子树里的节点 */
function planBatchMoveEls(sourceEls, targetEl) {
  const list = (Array.isArray(sourceEls) ? sourceEls : []).filter((el) => el?.nodeObj && el.isConnected);
  const top = list.filter((el) => !list.some((other) => other !== el && nodeHasAncestorId(el.nodeObj, other.nodeObj?.id)));
  return top.filter((el) => el !== targetEl && !nodeHasAncestorId(targetEl?.nodeObj, el.nodeObj?.id));
}
function openMoveTargetPicker() {
  closeMovePickModal();
  const moving = multiSelectedElems();
  if (moving.length < 2) return;
  const movingIds = new Set(moving.map((el) => String(el.nodeObj?.id || '')));
  const modal = make('div', 'modal');
  modal.id = 'movePickModal';
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-label', '把选中节点移到哪个节点下面');
  const box = make('div', 'modal-box trash-box dead-pick-box');
  const head = make('div', 'modal-head');
  head.appendChild(make('span', '', `把 ${moving.length} 个选中节点移到哪个节点下面？`));
  const closeBtn = make('button', 'icon-btn', '×');
  closeBtn.type = 'button';
  closeBtn.title = '关闭（Esc）';
  closeBtn.addEventListener('click', closeMovePickModal);
  head.appendChild(closeBtn);
  box.appendChild(head);
  box.appendChild(make('div', 'dead-pick-info', `将移动：${moving.slice(0, 4).map((el) => `「${shortTopic(el.nodeObj?.topic || '', 12)}」`).join('、')}${moving.length > 4 ? ' 等' : ''}。只列出当前图谱里可见的节点（折叠分支里的节点先展开才能选）；不能移到被移动节点自己的子树里。`));
  const input = make('input', 'org-filter dead-pick-input');
  input.type = 'search';
  input.placeholder = '搜索当前图谱里的目标节点（标题 / 原文 / 备注 / 标签）…';
  input.autocomplete = 'off';
  box.appendChild(input);
  const hint = make('div', 'dead-pick-hint', '输入关键词后从结果里点一个节点：选中的节点都会成为它的子节点（Ctrl+Z 可撤销）。');
  box.appendChild(hint);
  const list = make('div', 'dead-pick-list');
  box.appendChild(list);
  const actions = make('div', 'url-actions');
  const cancel = make('button', 'btn', '取消');
  cancel.type = 'button';
  cancel.addEventListener('click', closeMovePickModal);
  actions.appendChild(cancel);
  box.appendChild(actions);
  modal.appendChild(box);
  modal.addEventListener('pointerdown', (e) => { if (e.target === modal) closeMovePickModal(); });
  document.body.appendChild(modal);
  let seq = 0;
  const runSearch = async () => {
    const q = input.value.trim();
    const my = ++seq;
    if (!q) {
      list.innerHTML = '';
      hint.textContent = '输入关键词后从结果里点一个节点：选中的节点都会成为它的子节点（Ctrl+Z 可撤销）。';
      return;
    }
    hint.textContent = '搜索中…';
    try {
      const { results = [] } = await api('/api/search?q=' + encodeURIComponent(q) + '&maps=' + encodeURIComponent(state.currentMapId || ''));
      if (my !== seq || !document.getElementById('movePickModal')) return;
      const targets = [];
      for (const r of results) {
        if (r.mapId !== state.currentMapId || !r.nodeId) continue;
        if (movingIds.has(String(r.nodeId))) continue;
        const el = findNodeElement(r.nodeId);
        if (!el?.nodeObj) continue; // 折叠分支里不可见：先展开
        // 目标不能是任一被移动节点的后代（否则把节点移进自己的子树）
        if (moving.some((m) => nodeHasAncestorId(el.nodeObj, m.nodeObj?.id))) continue;
        if (targets.some((x) => x.nodeId === r.nodeId)) continue;
        targets.push({ r, el });
        if (targets.length >= 15) break;
      }
      hint.textContent = targets.length
        ? '点一个节点作为新父节点（选中节点都会移到它下面）'
        : '当前图谱可见节点里没有匹配的目标（折叠分支里的节点先展开；不能移进被移动节点自己的子树）';
      list.innerHTML = '';
      for (const { r } of targets) {
        const row = make('button', 'dead-pick-row');
        row.type = 'button';
        row.dataset.nodeId = r.nodeId;
        const main = make('span', 'dead-pick-row-main');
        main.appendChild(make('span', 'org-row-topic', r.topic || '（空主题）'));
        main.appendChild(make('span', 'org-row-meta', '当前图谱节点'));
        row.appendChild(main);
        row.appendChild(make('span', 'dead-pick-go', '移到这里'));
        row.addEventListener('click', async () => {
          const targetEl = findNodeElement(r.nodeId);
          const existing = [...movingIds].map((id) => findNodeElement(id)).filter((el) => el?.nodeObj);
          closeMovePickModal();
          if (!targetEl?.nodeObj) { toast('目标节点已不在画布上', 2400); return; }
          // 用打开选择器时记下的节点集合：真实鼠标点击面板按钮可能先把画布多选收成单选，这里不依赖当前选择
          if (existing.length < 2) { toast('选中的节点有变化，请重新多选后再移动', 2800); return; }
          const elsNow = planBatchMoveEls(existing, targetEl);
          if (!elsNow.length) { toast('不能把节点移到它自己或它的子树下面', 2800); return; }
          let ok = false;
          try { ok = Boolean(mind.moveNodesIn(elsNow, targetEl)); } catch { ok = false; }
          if (!ok) { toast('移动失败（不能移到被移动节点自己的子树里）', 2800); return; }
          try { mind.clearSelection(); } catch { /* ignore */ }
          syncMultiSelectBar();
        });
        list.appendChild(row);
      }
    } catch (err) {
      if (my === seq) hint.textContent = '搜索失败：' + (err?.message || err);
    }
  };
  input.addEventListener('input', () => { clearTimeout(movePickTimer); movePickTimer = setTimeout(runSearch, 250); });
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); closeMovePickModal(); }
  });
  setTimeout(() => input.focus(), 0);
}
function setupMultiSelectUI() {
  const bar = document.getElementById('multiBar');
  if (!bar) return;
  bar.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    const btn = e.target.closest?.('[data-mb]');
    if (!btn) return;
    const act = btn.dataset.mb;
    if (act === 'move') openMoveTargetPicker();
    else if (act === 'clear') {
      try { mind?.clearSelection?.(); } catch { /* ignore */ }
      state.selectedNodeId = null;
      try { showInspectorEmpty(); } catch { /* ignore */ }
      syncMultiSelectBar();
    }
  });
  // 多选时按 Esc 优先取消多选（单个选中 / 弹层打开时保持原行为）
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (multiSelectedElems().length < 2) return;
    if (document.querySelector('.modal:not(.hidden), .mind-elixir-menu, .img-menu:not(.hidden), #richMenu:not(.hidden)')) return;
    const ae = document.activeElement;
    if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.isContentEditable)) return;
    e.preventDefault();
    e.stopPropagation();
    try { mind?.clearSelection?.(); } catch { /* ignore */ }
    syncMultiSelectBar();
  }, true);
}

// ============================================================
// 快捷键：可配置动作注册表 + 捕获阶段分发 + 设置弹窗 / 预设（默认：Alt+K 切换窗口 · Alt+L 链到窗口 · Alt+O 指定窗口显示当前节点 · Alt+R 阅读模式）
// ============================================================
const SHORTCUT_ACTIONS = [
  { id: 'switch-window', group: '窗口', label: '切换窗口', desc: '和另一个窗口交换正在看的图谱 / 选中节点（多个候选时弹出选择）', defaultKey: 'Alt+K', allowInInput: false, allowInModal: false, run: () => requestSwapWindow() },
  { id: 'link-window', group: '窗口', label: '链到窗口', desc: '用当前选中的文字 / 节点与其它窗口建链：默认主窗 A；只有一种方式直接建立，多种方式弹确认条', defaultKey: 'Alt+L', allowInInput: false, allowInModal: false, run: () => openLinkToWindowFlow() },
  { id: 'send-node-window', group: '窗口', label: '在指定窗口显示当前节点', desc: '把当前选中的节点送到另一个窗口显示（当前窗口不跳转；没有其它窗口时新开参考窗）', defaultKey: 'Alt+O', allowInInput: false, allowInModal: false, run: () => { if (!state.selectedNodeId) { toast('先选中一个节点', 2200); return; } showNodeInRefWindow(state.selectedNodeId); } },
  { id: 'toggle-reading', group: '窗口', label: '阅读模式开关', desc: '收起右侧节点面板与编辑控件，只保留跳转 / 搜索 / 折叠 / 书签；再按退出', defaultKey: 'Alt+R', allowInInput: false, allowInModal: false, run: () => setReadingMode(!state.readingMode) },
  { id: 'global-search', group: '常用', label: '全局搜索', desc: '聚焦搜索框并全选（支持 tag: / in: / -排除 / "短语" / OR）', defaultKey: 'Ctrl+K', allowInInput: true, allowInModal: false, run: () => { els.searchInput.focus(); els.searchInput.select(); } },
  { id: 'save', group: '常用', label: '保存当前图谱', desc: '立即保存（平时也会自动保存；Ctrl+S）', defaultKey: 'Ctrl+S', allowInInput: true, allowInModal: true, run: () => manualSave() },
  { id: 'save-as', group: '常用', label: '另存为 .lcyx', desc: '把当前图谱另存为单文件 .lcyx（兼容旧 .neuron / .mlpack 备份）', defaultKey: 'Ctrl+Shift+S', allowInInput: true, allowInModal: true, run: () => saveMapAsFile() },
  { id: 'open-file', group: '常用', label: '打开 .lcyx / 备份…', desc: '打开单文件 .lcyx（兼容旧备份）', defaultKey: 'Ctrl+O', allowInInput: true, allowInModal: true, run: () => openWeaveFile() },
  { id: 'focus-node', group: '画布', label: '聚焦选中节点', desc: '把选中节点居中放大（再按一次回整体）', defaultKey: 'F', allowInInput: false, allowInModal: false, run: () => focusSelectedPart() },
  { id: 'mind-focus', group: '画布', label: '专注模式', desc: '只显示当前选中节点和它的子节点（再按一次或 Esc 退出）', defaultKey: 'H', allowInInput: false, allowInModal: false, run: () => toggleMindFocusMode() },
  { id: 'add-bookmark', group: '画布', label: '存为书签', desc: '把当前选中节点 + 缩放位置存成底部书签（主窗口专属）', defaultKey: 'B', allowInInput: false, allowInModal: false, run: () => { if (!BOOKMARKS_ENABLED) { toast('书签是主窗口专属功能', 2200); return; } addBookmarkAtCurrentView(); } },
  { id: 'fold-branch', group: '画布', label: '折叠当前分支', desc: '折叠选中节点以下的子树', defaultKey: 'Ctrl+/', allowInInput: false, allowInModal: false, run: () => collapseSubtree() },
  { id: 'unfold-branch', group: '画布', label: '展开当前分支', desc: '展开选中节点以下的子树', defaultKey: 'Ctrl+Shift+/', allowInInput: false, allowInModal: false, run: () => expandSubtree() },
  { id: 'help-guide', group: '帮助', label: '新手指引', desc: '打开新手指引（主窗口里拼成面板；参考窗里新开窗口）', defaultKey: 'F1', allowInInput: true, allowInModal: false, run: () => { if (IS_EMBED || IS_REF) openGuideWindow(); else openDockPanel('guide'); } },
];
const SHORTCUT_GROUP_ORDER = ['窗口', '常用', '画布', '帮助'];
let shortcutState = { bindings: {}, presets: {}, activePreset: DEFAULT_PRESET_NAME };
let shortcutRecording = null; // { actionId }
let shortcutModalEl = null;
let shortcutModalCleanup = null;

function initShortcuts() {
  let raw = null;
  try { raw = localStorage.getItem(SHORTCUTS_STORAGE_KEY); } catch { /* ignore */ }
  shortcutState = parseShortcutState(raw, SHORTCUT_ACTIONS);
  updateShortcutLabels();
  window.addEventListener('storage', (e) => {
    if (e.key !== SHORTCUTS_STORAGE_KEY) return;
    shortcutState = parseShortcutState(e.newValue, SHORTCUT_ACTIONS);
    updateShortcutLabels();
    if (shortcutModalEl) renderShortcutModal();
  });
}
function persistShortcuts() {
  try { localStorage.setItem(SHORTCUTS_STORAGE_KEY, serializeShortcutState(shortcutState)); } catch { /* ignore */ }
  updateShortcutLabels();
}
function shortcutKeyOf(actionId) { return shortcutState.bindings[actionId] || ''; }
function shortcutText(actionId) { return comboLabel(shortcutKeyOf(actionId)) || '未设置'; }
function updateShortcutLabels() {
  try {
    if (els.btnSwapWin) els.btnSwapWin.title = `和参考窗口交换显示（${shortcutText('switch-window')}）：把本窗口与参考窗口正在看的图谱 / 节点互换（只有一个参考窗口时直接交换；有多个时弹出选择）`;
    if (els.searchInput) els.searchInput.placeholder = `搜索 Weave  ${shortcutText('global-search')}`;
    if (els.btnRefLinkHost) els.btnRefLinkHost.title = `跨窗口建链（${shortcutText('link-window')}）：默认和主窗口建链；右侧 ▾ 可选择其它窗口。只有一种可能时直接建立，多种可能时弹出确认条`;
    if (els.btnReadMode) {
      const base = state?.readingMode ? '退出阅读模式：恢复右侧节点面板与编辑控件' : '阅读模式：收起右侧节点面板与编辑控件（拖动 / 缩放手柄 / 文字编辑），只保留跳转、搜索、展开折叠、书签；再点一次退出';
      els.btnReadMode.title = `${base}（${shortcutText('toggle-reading')}）`;
    }
  } catch { /* ignore */ }
}
function shortcutIsTyping(e) {
  const isField = (el) => Boolean(el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable));
  return isField(document.activeElement) || isField(e?.target) || Boolean(document.getElementById('input-box'));
}
function onShortcutKeydownCapture(e) {
  if (e.isComposing || shortcutRecording) return;
  const combo = comboFromEvent(e);
  if (!combo) return;
  const actionId = resolveActionForCombo(shortcutState.bindings, combo, SHORTCUT_ACTIONS);
  if (!actionId) return;
  const action = SHORTCUT_ACTIONS.find((a) => a.id === actionId);
  if (!action) return;
  if (shortcutIsTyping(e) && !action.allowInInput) return;
  if (document.querySelector('.modal:not(.hidden), #linkConfirmModal, .mind-elixir-menu') && !action.allowInModal) return;
  e.preventDefault();
  e.stopPropagation();
  e.stopImmediatePropagation();
  try {
    const ret = action.run(e);
    if (ret && typeof ret.catch === 'function') ret.catch((err) => toast('快捷键执行失败：' + (err?.message || err), 2800));
  } catch (err) {
    toast('快捷键执行失败：' + (err?.message || err), 2800);
  }
}
function onShortcutRecordKey(e) {
  if (!shortcutRecording) return;
  e.preventDefault();
  e.stopPropagation();
  e.stopImmediatePropagation();
  const actionId = shortcutRecording.actionId;
  if (e.key === 'Escape') { shortcutRecording = null; renderShortcutModal(); return; }
  if ((e.key === 'Backspace' || e.key === 'Delete') && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey) {
    shortcutRecording = null;
    applyShortcutBinding(actionId, '');
    renderShortcutModal();
    return;
  }
  if (isModifierKey(e.key)) return; // 只按了修饰键：继续等主键
  const combo = comboFromEvent(e);
  if (!combo) return;
  shortcutRecording = null;
  applyShortcutBinding(actionId, combo);
  if (shortcutModalEl) renderShortcutModal();
}
function applyShortcutBinding(actionId, combo) {
  const action = SHORTCUT_ACTIONS.find((a) => a.id === actionId);
  if (!action) return false;
  const norm = combo ? normalizeCombo(combo) : '';
  if (combo && !norm) { toast('这个按键不能用作快捷键', 2200); return false; }
  const conflictId = norm ? findConflict(shortcutState.bindings, actionId, norm, SHORTCUT_ACTIONS) : '';
  if (conflictId) {
    const other = SHORTCUT_ACTIONS.find((a) => a.id === conflictId);
    toast(`「${norm}」已经分配给「${other?.label || conflictId}」了：先改掉那一个，或换一个组合键`, 3400);
    return false;
  }
  shortcutState.bindings = { ...shortcutState.bindings, [actionId]: norm };
  const isDefault = sameBindings(shortcutState.bindings, defaultBindings(SHORTCUT_ACTIONS), SHORTCUT_ACTIONS);
  shortcutState.activePreset = isDefault ? DEFAULT_PRESET_NAME : '';
  persistShortcuts();
  return true;
}
function applyShortcutPreset(name) {
  if (name === DEFAULT_PRESET_NAME) {
    shortcutState.bindings = defaultBindings(SHORTCUT_ACTIONS);
  } else if (shortcutState.presets[name]) {
    shortcutState.bindings = sanitizeBindings(shortcutState.presets[name], SHORTCUT_ACTIONS);
  } else {
    return;
  }
  shortcutState.activePreset = name;
  persistShortcuts();
  if (shortcutModalEl) renderShortcutModal();
  toast(`已应用快捷键方案「${name}」`, 2200);
}
function resetAllShortcuts() {
  shortcutState.bindings = defaultBindings(SHORTCUT_ACTIONS);
  shortcutState.activePreset = DEFAULT_PRESET_NAME;
  shortcutRecording = null;
  persistShortcuts();
  if (shortcutModalEl) renderShortcutModal();
  toast('已恢复默认快捷键', 2200);
}
async function saveShortcutPreset() {
  if (shortcutModalEl) shortcutModalEl.classList.add('hidden');
  let name = null;
  try {
    name = await libAskText({
      title: '保存快捷键预设',
      label: '预设名称（同名会覆盖）',
      value: '',
      placeholder: '例如：我的常用 / 笔记本',
      hint: '保存当前所有动作的按键分配；之后可在「快捷键设置」的预设列表里一键应用或删除。',
      okText: '保存预设',
    });
  } finally {
    if (shortcutModalEl) { shortcutModalEl.classList.remove('hidden'); renderShortcutModal(); }
  }
  if (name === null) return;
  const nm = String(name).trim().slice(0, 24);
  if (!nm) { toast('预设名称不能为空', 2200); return; }
  if (nm === DEFAULT_PRESET_NAME) { toast('「默认方案」不能覆盖，换一个名字', 2600); return; }
  shortcutState.presets = { ...shortcutState.presets, [nm]: { ...shortcutState.bindings } };
  shortcutState.activePreset = nm;
  persistShortcuts();
  if (shortcutModalEl) renderShortcutModal();
  toast(`已保存快捷键预设「${nm}」`, 2400);
}
function deleteShortcutPreset(name) {
  if (!shortcutState.presets[name]) return;
  const next = { ...shortcutState.presets };
  delete next[name];
  shortcutState.presets = next;
  if (shortcutState.activePreset === name) {
    shortcutState.activePreset = sameBindings(shortcutState.bindings, defaultBindings(SHORTCUT_ACTIONS), SHORTCUT_ACTIONS) ? DEFAULT_PRESET_NAME : '';
  }
  persistShortcuts();
  if (shortcutModalEl) renderShortcutModal();
  toast(`已删除快捷键预设「${name}」`, 2200);
}
function closeShortcutModal() {
  shortcutRecording = null;
  if (shortcutModalCleanup) { try { shortcutModalCleanup(); } catch { /* ignore */ } shortcutModalCleanup = null; }
  if (shortcutModalEl) { try { shortcutModalEl.remove(); } catch { /* ignore */ } shortcutModalEl = null; }
}
function renderShortcutModal() {
  if (!shortcutModalEl) return;
  const box = shortcutModalEl.querySelector('.sc-box');
  if (!box) return;
  box.innerHTML = '';
  const head = make('div', 'sc-head');
  const title = make('div', 'sc-title', '快捷键设置');
  head.appendChild(title);
  const closeBtn = make('button', 'icon-btn', '×');
  closeBtn.type = 'button'; closeBtn.title = '关闭（Esc）';
  closeBtn.addEventListener('click', closeShortcutModal);
  head.appendChild(closeBtn);
  box.appendChild(head);

  const top = make('div', 'sc-top');
  const activeLabel = make('div', 'sc-active');
  activeLabel.dataset.role = 'active-preset';
  activeLabel.append('当前方案：');
  activeLabel.appendChild(make('b', '', shortcutState.activePreset || '自定义'));
  top.appendChild(activeLabel);
  const savePresetBtn = make('button', 'btn', '＋ 保存为预设…');
  savePresetBtn.type = 'button'; savePresetBtn.id = 'scSavePreset';
  savePresetBtn.title = '把当前所有按键分配存成一个命名预设（以后一键切回）';
  savePresetBtn.addEventListener('click', () => { shortcutRecording = null; saveShortcutPreset().catch((err) => toast('保存预设失败：' + (err?.message || err), 2800)); });
  top.appendChild(savePresetBtn);
  const resetBtn = make('button', 'btn', '恢复默认');
  resetBtn.type = 'button'; resetBtn.id = 'scResetAll';
  resetBtn.title = '把所有动作恢复成默认快捷键';
  resetBtn.addEventListener('click', () => resetAllShortcuts());
  top.appendChild(resetBtn);
  box.appendChild(top);

  const scroll = make('div', 'sc-scroll');
  for (const group of SHORTCUT_GROUP_ORDER) {
    const actions = SHORTCUT_ACTIONS.filter((a) => a.group === group);
    if (!actions.length) continue;
    scroll.appendChild(make('div', 'sc-group-title', group));
    for (const action of actions) {
      const row = make('div', 'sc-row');
      row.dataset.actionId = action.id;
      const main = make('div', 'sc-row-main');
      main.appendChild(make('span', 'sc-row-label', action.label));
      main.appendChild(make('span', 'sc-row-desc', action.desc + `（默认：${action.defaultKey}）`));
      row.appendChild(main);
      const recording = shortcutRecording?.actionId === action.id;
      const keyBtn = make('button', 'sc-key-btn' + (recording ? ' recording' : '') + (!shortcutKeyOf(action.id) && !recording ? ' unbound' : ''), recording ? '按下新快捷键…' : (shortcutKeyOf(action.id) || '未设置'));
      keyBtn.type = 'button';
      keyBtn.dataset.actionId = action.id;
      keyBtn.title = recording ? '按下新的组合键（Esc 取消，Backspace 清除绑定）' : '点击后按下新的组合键（可与 Ctrl / Alt / Shift 组合）';
      keyBtn.addEventListener('click', () => {
        shortcutRecording = { actionId: action.id };
        renderShortcutModal();
      });
      row.appendChild(keyBtn);
      const clearBtn = make('button', 'sc-mini', '×');
      clearBtn.type = 'button';
      clearBtn.dataset.clearAction = action.id;
      clearBtn.title = '清除这个动作的快捷键（不分配按键）';
      clearBtn.disabled = !shortcutKeyOf(action.id);
      clearBtn.addEventListener('click', () => {
        shortcutRecording = null;
        applyShortcutBinding(action.id, '');
        renderShortcutModal();
      });
      row.appendChild(clearBtn);
      const defBtn = make('button', 'sc-mini', '↺');
      defBtn.type = 'button';
      defBtn.dataset.resetAction = action.id;
      defBtn.title = `恢复这个动作的默认快捷键（${action.defaultKey}）`;
      defBtn.disabled = shortcutKeyOf(action.id) === normalizeCombo(action.defaultKey);
      defBtn.addEventListener('click', () => {
        shortcutRecording = null;
        const def = normalizeCombo(action.defaultKey);
        if (def) {
          const conflictId = findConflict(shortcutState.bindings, action.id, def, SHORTCUT_ACTIONS);
          if (conflictId) {
            const other = SHORTCUT_ACTIONS.find((a) => a.id === conflictId);
            toast(`默认键「${def}」当前被「${other?.label || conflictId}」占用：先改掉那个动作`, 3200);
            return;
          }
        }
        applyShortcutBinding(action.id, action.defaultKey || '');
        renderShortcutModal();
      });
      row.appendChild(defBtn);
      scroll.appendChild(row);
    }
  }
  box.appendChild(scroll);

  const presetsBox = make('div', 'sc-presets');
  presetsBox.appendChild(make('div', 'sc-presets-title', '预设方案（保存当前按键分配，之后一键应用；所有窗口实时同步）'));
  const presetNames = [DEFAULT_PRESET_NAME, ...Object.keys(shortcutState.presets || {})];
  for (const name of presetNames) {
    const row = make('div', 'sc-preset' + (shortcutState.activePreset === name ? ' is-active' : ''));
    row.dataset.presetName = name;
    row.appendChild(make('span', 'sc-preset-name', name));
    if (shortcutState.activePreset === name) row.appendChild(make('span', 'sc-preset-badge', '使用中'));
    const applyBtn = make('button', 'btn', shortcutState.activePreset === name ? '重新应用' : '应用');
    applyBtn.type = 'button';
    applyBtn.dataset.applyPreset = name;
    applyBtn.addEventListener('click', () => { shortcutRecording = null; applyShortcutPreset(name); });
    row.appendChild(applyBtn);
    if (name !== DEFAULT_PRESET_NAME) {
      const delBtn = make('button', 'btn', '删除');
      delBtn.type = 'button';
      delBtn.dataset.deletePreset = name;
      delBtn.addEventListener('click', () => { shortcutRecording = null; deleteShortcutPreset(name); });
      row.appendChild(delBtn);
    }
    presetsBox.appendChild(row);
  }
  box.appendChild(presetsBox);

  const foot = make('div', 'sc-foot');
  foot.appendChild(make('div', 'sc-hint', shortcutRecording
    ? `正在录制「${SHORTCUT_ACTIONS.find((a) => a.id === shortcutRecording.actionId)?.label || ''}」：按下新组合键（Esc 取消 · Backspace 清除）`
    : '点按键按钮后按下新组合键即可修改；冲突会被拦下并提示。Esc 关闭。'));
  const doneBtn = make('button', 'btn primary', '完成');
  doneBtn.type = 'button';
  doneBtn.id = 'scDone';
  doneBtn.addEventListener('click', closeShortcutModal);
  foot.appendChild(doneBtn);
  box.appendChild(foot);
}
function openShortcutModal() {
  closeShortcutModal();
  const modal = make('div', 'modal');
  modal.id = 'shortcutModal';
  const box = make('div', 'modal-box sc-box');
  modal.appendChild(box);
  document.body.appendChild(modal);
  shortcutModalEl = modal;
  const onKey = (e) => {
    if (e.key === 'Escape' && !shortcutRecording) { e.preventDefault(); e.stopPropagation(); closeShortcutModal(); }
  };
  document.addEventListener('keydown', onKey, true);
  modal.addEventListener('pointerdown', (e) => { if (e.target === modal) closeShortcutModal(); });
  shortcutModalCleanup = () => document.removeEventListener('keydown', onKey, true);
  shortcutState.bindings = sanitizeBindings(shortcutState.bindings, SHORTCUT_ACTIONS);
  renderShortcutModal();
}
function setupShortcutSettingsUI() {
  window.addEventListener('keydown', onShortcutRecordKey, true);
  window.addEventListener('keydown', onShortcutKeydownCapture, true);
}

async function boot() {
  if (IS_DOCWIN) document.body.classList.add('docwin-mode');
  initWindowLetter();
  setupWindowLetterSync();
  initShortcuts();
  initRefModeUI();
  initHoverTips();
  bindEvents();
  setupUnsavedGuard();
  applyEditModeUI();
  setupHostBridge();
  initDock();
  setupPromptModal();
  setupWindowChannel();
  setupTextSelectionKeep();
  setupSwapWindowUI();
  setupNodePreviewHover();
  setupReadingModeUI();
  setupReadPositionTracking();
  setupLiveDraftSync();
  setupEmptyTopicCommit();
  setupEditLiveResize();
  setupEditEndWatch();
  setupBadgeMenuDismiss();
  startBadgeTick();
  // 窗口重新可见 / 获得焦点时，补上因后台暂停而没完成的同步
  document.addEventListener('visibilitychange', () => { if (!document.hidden && state.pendingExternalMapId) applyPendingExternal(); });
  window.addEventListener('focus', () => {
    if (state.pendingExternalMapId) applyPendingExternal();
    if (state.dirty) scheduleSave();
  });
  setupHistoryShortcuts();
  setupRefWindowEvents();
  setupFileMenuUI();
  setupTemplateMenuUI();
  setupVaultLocationUI();
  setupFolderModalUI();
  setupLinkModalUI();
  setupMountResUI();
  setupQuickAccessUI();
  setupHelpMenuUI();
  setupMoreMenuUI();
  setupShortcutSettingsUI();
  setupMapItemMenuUI();
  setupSidebarUI();
  loadVaultInfo();
  loadQuickAccess();
  loadFavorites();
  setupFavoritesUI();
  setupMultiSelectUI();
  checkVaultHealth();
  try {
    await Promise.all([loadMaps(), loadPlaybackStore()]);
    const flushPlaybackOnLeave = () => {
      try { captureAllVideoPlayback(); flushPlaybackPush({ beacon: true }); } catch { /* ignore */ }
    };
    window.addEventListener('pagehide', flushPlaybackOnLeave);
    window.addEventListener('beforeunload', flushPlaybackOnLeave);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushPlaybackOnLeave(); });
    // 独立资料窗口被拖回主窗口 / 点「拼入主窗口」：主进程通知主窗口，把资料重新开成主窗口里的资料面板
    try {
      if (!IS_DOCWIN && window.neuronDesktop?.onDockDocWindow) {
        window.neuronDesktop.onDockDocWindow((payload) => { dockDocWindowIntoMain(payload).catch(() => {}); });
      }
    } catch { /* ignore */ }
    if (IS_DOCWIN) { await openDocWinFromParams(); return; }
    const paramMapId = PAGE_PARAMS.get('mapId');
    const paramNodeId = PAGE_PARAMS.get('nodeId');
    if (paramMapId && state.maps.some((m) => m.id === paramMapId)) {
      // 从链接 / 新窗口直达某个节点：默认聚焦（放大到看得清的尺度并居中）
      await openMap(paramMapId, { nodeId: paramNodeId || null, pushHistory: true, focus: Boolean(paramNodeId) });
    } else if (IS_REF) {
      els.mapTitle.textContent = '参考窗口';
      updateDocumentTitle();
      els.emptyState.classList.remove('hidden');
      const titleEl = els.emptyState.querySelector('.empty-title');
      const subEl = els.emptyState.querySelector('.empty-sub');
      if (titleEl) titleEl.textContent = '搜索全部 Weave 资料';
      if (subEl) subEl.textContent = '在搜索框输入关键词；这里和主窗口功能一致。按住 Shift 点击链接可再开一个新窗口';
      showInspectorEmpty();
      setTimeout(() => {
        try { els.searchInput.focus(); els.searchInput.select(); } catch { /* ignore */ }
      }, 80);
    } else if (state.maps.length) {
      await openMap(state.maps[0].id, { pushHistory: true, syncLibFolder: false });
    } else {
      showInspectorEmpty();
    }
  } catch (err) {
    toast('启动失败：' + err.message);
  }
  // /?demo=1（从新手指引窗口的「打开范例知识图谱」过来）：创建或打开范例知识图谱
  if (PAGE_PARAMS.has('demo')) {
    try { await openGuideDemoMap(); } catch (err) { toast('打开新手指引范例失败：' + (err.message || err)); }
  }
  setupSync();
  // 调试 / 端到端测试钩子（只读状态 + 统一打开入口）
  window.__mindlink = {
    get state() { return state; },
    get mind() { return mind; },
    get shortcutState() { return JSON.parse(JSON.stringify(shortcutState)); },
    getLinkPeers: () => peerWindowInfosSync(),
    openExternally,
    activateMaterial,
    toggleInlineImgZoom,
    toggleMindFocusMode,
    currentViewState,
    getSwapPeers: () => liveSwapPeers(),
    requestSwapWindow,
    applySwappedView,
    splitNodeToNewMap,
    openDocPanel,
    openLightbox,
    openMediaItem,
    openDockPanel,
    applyLayoutTemplate,
    openDocSlot,
    openGuideDemoMap,
    openBeginnerGuide,
    addBookmarkAtCurrentView,
    jumpToBookmark,
    jumpTo,
    renameBookmark,
    updateBookmarkView,
    moveBookmarkToIndex,
    moveBookmarkToPage,
    removeBookmark,
    get dock() { return dock; },
    saveNow: () => saveNow(),
    applyExternal: () => applyPendingExternal(),
  };
}

boot();
