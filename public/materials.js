// 资料（Material）类型注册表 —— 所有「资料」的识别、标签、图标、交互策略、资料窗口规格
// 都只在这里定义一次。
//
// 统一交互约定（唯一来源，界面 / 菜单 / 测试全部走这里，不要在 UI 里散落判断）：
//   · 单击 = 用我们内嵌的方式打开：视频在节点内嵌播放；图片 / 文档 / 视频链接进入「资料窗口」；
//   · Shift+单击 = 在「资料窗口」里打开（视频 / 音频等内嵌播放类资料会从节点内播放升级为资料窗口）；
//   · 右键菜单 = 「用系统默认程序打开」（本地附件）或「用浏览器打开」（外链）；
//   · 文件夹资源（kind:'folder'）= 硬盘上的文件夹位置（只存路径、不复制文件）：单击 / Shift+单击都直接用系统资源管理器打开，没有资料窗口；
//   · 网页链接资源（kind:'link'）= 学习资料所在的普通网页地址（http/https）：单击 / Shift+单击都用系统浏览器打开网页，没有资料窗口；
//   · 「拖到资料窗口打开」已直接取消（drop = none），资料卡不再可拖动；
//   · 显式按钮（如视频卡右上角 ⤢）/ 右键「在资料窗口查看」= 资料窗口。
//
// 以后扩展新的资料类型（音频、压缩包、思维导图附件、3D 模型…）：
//   1. 在 MATERIAL_DEFS（或调用 registerMaterial）加一项：kind / label / icon / docKind / file 匹配规则；
//   2. 如果要自定义资料窗口查看器：在 app.js 的 renderDocPanel 里按 docKind 加分支，否则自动走通用文档分支；
//   3. 画布预览默认渲染成通用附件卡片（icon + label），单击 / Shift+单击 / 右键菜单自动生效；
//   4. 需要「节点内嵌播放」的新类型，在 activation 里设 click: 'inline' 并在 renderNodeMedia 里提供内嵌渲染；
//   5. 在 test/materials.test.js 增加一条用例即可。

export const MATERIAL_ACTIONS = Object.freeze({
  LOCAL: 'local', // 本地打开（系统默认程序 / 浏览器；只用于右键菜单显式动作）
  DOC: 'doc', // 在资料窗口打开（内嵌查看器）
  INLINE: 'inline', // 节点内嵌播放（当前仅本地视频）
  NONE: 'none', // 已取消（拖拽到资料窗口）
});

export const MATERIAL_TRIGGERS = Object.freeze(['click', 'modified', 'explicit', 'drop']);

/** 全局默认策略：单击 = 内嵌方式（资料窗口）；Shift+单击 / 显式按钮 = 资料窗口；拖拽进资料窗口已取消 */
export const MATERIAL_POLICY = Object.freeze({
  click: MATERIAL_ACTIONS.DOC,
  modified: MATERIAL_ACTIONS.DOC,
  explicit: MATERIAL_ACTIONS.DOC,
  drop: MATERIAL_ACTIONS.NONE,
});

const DOC_EXTS = [
  { kind: 'markdown', label: 'Markdown', icon: '📝', exts: ['md', 'markdown'] },
  { kind: 'txt', label: '纯文本', icon: '📄', exts: ['txt'] },
  { kind: 'pdf', label: 'PDF', icon: '📕', exts: ['pdf'] },
  { kind: 'docx', label: 'Word 文档', icon: '📘', exts: ['docx'] },
  { kind: 'doc', label: '旧版 Word', icon: '📘', exts: ['doc'] },
];

// 每个定义：
//   kind       内部类型（保存到 node.media[].kind）
//   label/icon 界面显示
//   docKind    资料窗口用哪种查看器（image / video / url / doc；未来自定义查看器在 renderDocPanel 里加）
//   file       { exts?, mimes?: RegExp, mimePrefix? } 文件识别（上传 / 拖文件进节点自动分流）
//   activation 可选，覆盖全局策略（例如某种资料要相反顺序）
//   docTitle   可选，资料窗口标题
//   buildDocSpec 可选，自定义资料窗口参数（默认按 docKind 生成）
const MATERIAL_DEFS = [
  {
    kind: 'image',
    label: '图片',
    icon: '🖼',
    docKind: 'image',
    group: 'image',
    // 图片 / GIF：单击在知识图谱原位放大查看（不离开画布）；Shift+单击才打开资料窗口
    activation: { click: MATERIAL_ACTIONS.INLINE },
    file: { mimePrefix: 'image/', exts: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'avif', 'ico'] },
  },
  {
    kind: 'video',
    label: '视频',
    icon: '🎬',
    docKind: 'video',
    group: 'media',
    // 视频单击走节点内嵌播放（原生 <video controls>）；Shift+单击 / ⤢ / 右键「在资料窗口播放」才进资料窗口
    activation: { click: MATERIAL_ACTIONS.INLINE },
    file: {
      mimePrefix: 'video/',
      exts: ['mp4', 'webm', 'm4v', 'mov', 'mkv', 'ts', 'm2ts', 'mts', 'avi', 'wmv', 'flv', 'ogv', '3gp', 'mpg', 'mpeg'],
    },
    docTitle: (item) => item.name || '视频',
    buildDocSpec(item, extra = {}) {
      return {
        docKind: 'video',
        title: item.name || '视频',
        // 保留 clip / poster / subtitle / regions 等视频学习字段（片段子节点在资料窗口里也要只播自己那一段）
        item: { ...item, kind: 'video', url: item.url, name: item.name || '', size: item.size || 0 },
        ...extra,
      };
    },
  },
  {
    kind: 'audio',
    label: '音频',
    icon: '🎵',
    docKind: 'audio',
    group: 'media',
    // 音频单击在节点内嵌 <audio controls> 播放；Shift+单击 / ⤢ / 右键「在资料窗口播放」进资料窗口
    activation: { click: MATERIAL_ACTIONS.INLINE },
    file: { mimePrefix: 'audio/', exts: ['mp3', 'wav', 'm4a', 'aac', 'ogg', 'flac', 'opus'] },
    docTitle: (item) => item.name || '音频',
    buildDocSpec(item, extra = {}) {
      return {
        docKind: 'audio',
        title: item.name || '音频',
        item: { kind: 'audio', url: item.url, name: item.name || '', size: item.size || 0 },
        ...extra,
      };
    },
  },
  {
    kind: 'url',
    label: '视频链接',
    icon: '▶',
    docKind: 'url',
    group: 'link',
    labelOf: (item) => item.provider === 'bilibili' ? 'B站视频链接' : item.provider === 'youtube' ? 'YouTube 视频链接' : '外部视频直链',
    docTitle: (item) => item.title || '视频链接',
    buildDocSpec(item, extra = {}) {
      return { docKind: 'url', title: item.title || '视频链接', item: { ...item }, ...extra };
    },
  },
  {
    // 网页链接资源：url 存 http(s) 网址（学习资料所在的网页），name 是显示名；不抓取不保存网页内容，单击直接用系统浏览器打开
    kind: 'link',
    label: '网页链接',
    icon: '🔗',
    docKind: 'link',
    group: 'link',
    activation: {
      click: MATERIAL_ACTIONS.LOCAL,
      modified: MATERIAL_ACTIONS.LOCAL,
      explicit: MATERIAL_ACTIONS.LOCAL,
      drop: MATERIAL_ACTIONS.NONE,
    },
  },
  {
    // 文件夹资源：url 存硬盘上的绝对路径，name 是显示名；不复制文件、没有资料窗口，单击直接打开系统资源管理器
    kind: 'folder',
    label: '文件夹',
    icon: '📁',
    docKind: 'folder',
    group: 'folder',
    activation: {
      click: MATERIAL_ACTIONS.LOCAL,
      modified: MATERIAL_ACTIONS.LOCAL,
      explicit: MATERIAL_ACTIONS.LOCAL,
      drop: MATERIAL_ACTIONS.NONE,
    },
  },
  ...DOC_EXTS.map((d) => ({
    kind: d.kind,
    aliases: d.kind === 'txt' ? ['text'] : [],
    label: d.label,
    icon: d.icon,
    docKind: 'doc',
    group: 'document',
    file: { exts: d.exts },
  })),
  {
    kind: 'file',
    label: '附件',
    icon: '📎',
    docKind: 'doc',
    group: 'file',
  },
];

const VALID_KINDS = new Set();
const ALIAS_TO_KIND = new Map();

function validateDef(def) {
  if (!def || typeof def !== 'object') throw new Error('资料定义必须是对象');
  const kind = String(def.kind || '').trim();
  if (!/^[a-z][a-z0-9_-]*$/i.test(kind)) throw new Error(`资料类型 kind 非法：${def.kind}`);
  if (!def.label || !def.icon) throw new Error(`资料类型 ${kind} 缺少 label / icon`);
  const docKind = def.docKind || 'doc';
  return Object.freeze({
    kind,
    aliases: Array.isArray(def.aliases) ? def.aliases.map((a) => String(a).toLowerCase()) : [],
    label: String(def.label),
    icon: String(def.icon),
    docKind,
    group: def.group || 'file',
    file: def.file ? Object.freeze({ ...def.file }) : null,
    activation: def.activation ? Object.freeze({ ...def.activation }) : null,
    labelOf: typeof def.labelOf === 'function' ? def.labelOf : null,
    docTitle: typeof def.docTitle === 'function' ? def.docTitle : null,
    buildDocSpec: typeof def.buildDocSpec === 'function' ? def.buildDocSpec : null,
  });
}

function indexDef(def) {
  VALID_KINDS.add(def.kind);
  for (const a of def.aliases || []) ALIAS_TO_KIND.set(a, def.kind);
}

MATERIAL_DEFS.forEach((raw, i) => {
  MATERIAL_DEFS[i] = validateDef(raw);
  indexDef(MATERIAL_DEFS[i]);
});

const FALLBACK_KIND = 'file';

/** 注册新资料类型（扩展点；重复注册同 kind 会覆盖旧定义） */
export function registerMaterial(def) {
  const next = validateDef(def);
  const prev = MATERIAL_DEFS.findIndex((d) => d.kind === next.kind);
  if (prev >= 0) {
    for (const a of MATERIAL_DEFS[prev].aliases || []) {
      if (ALIAS_TO_KIND.get(a) === next.kind) ALIAS_TO_KIND.delete(a);
    }
    MATERIAL_DEFS[prev] = next;
  } else {
    MATERIAL_DEFS.push(next);
  }
  indexDef(next);
  return next;
}

/** 规范化类型名（别名 → 主 kind）；未知类型返回 null（调用方用 materialDef 取兜底） */
export function normalizeMaterialKind(kind) {
  const k = String(kind || '').trim().toLowerCase();
  if (!k) return null;
  if (VALID_KINDS.has(k)) return k;
  if (ALIAS_TO_KIND.has(k)) return ALIAS_TO_KIND.get(k);
  return null;
}

/** 取类型定义；未知类型自动回退到通用附件（不抛错，后续扩展 / 旧数据都安全） */
export function materialDef(kindOrItem) {
  const raw = kindOrItem && typeof kindOrItem === 'object' ? kindOrItem.kind : kindOrItem;
  const k = normalizeMaterialKind(raw);
  if (k) {
    const hit = MATERIAL_DEFS.find((d) => d.kind === k);
    if (hit) return hit;
  }
  const fileDef = MATERIAL_DEFS.find((d) => d.kind === FALLBACK_KIND);
  return fileDef || MATERIAL_DEFS[MATERIAL_DEFS.length - 1];
}

/** 所有已注册类型（复制，避免外部改动） */
export function materialKinds() {
  return MATERIAL_DEFS.map((d) => d.kind);
}

/** 把任意资料对象规范化成带已知 kind 的对象（缺 kind 时按 URL 末尾扩展名猜；永远不抛错） */
export function normalizeMaterialItem(item) {
  if (!item || typeof item !== 'object') return null;
  const given = String(item.kind || '').trim();
  let kind;
  if (given) {
    // 已知别名归一到主 kind；未知 kind 原样保留（读取时由 materialDef 安全回退，前向兼容新版资料类型）
    kind = normalizeMaterialKind(given) || given;
  } else {
    const guess = classifyMaterialFile({ name: String(item.url || item.name || item.title || '') });
    kind = guess?.kind || FALLBACK_KIND;
  }
  return { ...item, kind };
}

/** 资料显示名：名称 / 标题 / 链接末尾 */
export function materialTitle(item) {
  if (!item) return '';
  if (item.name) return String(item.name);
  if (item.title) return String(item.title);
  if (normalizeMaterialKind(item.kind) === 'folder') {
    // 文件夹资源没填名称时：取路径最后一级目录名（E:\Unity\Project → Project）；盘符根退回 E:
    const raw = String(item.url || '').replace(/[\\/]+$/, '');
    const tail = raw.split(/[\\/]/).filter(Boolean).pop();
    return tail || raw || '文件夹';
  }
  if (normalizeMaterialKind(item.kind) === 'link' && item.url) {
    // 网页链接没填名称：用网页域名（https://example.com/a → example.com）
    try { return new URL(String(item.url)).hostname || String(item.url); } catch { return String(item.url); }
  }
  if (item.kind === 'url' && item.url) {
    try { return new URL(item.url).hostname; } catch { /* ignore */ }
  }
  const url = String(item.url || '');
  const tail = url.split('/').pop()?.split('?')[0] || '';
  return tail || '';
}

/** 类型标签（例如「视频」「Markdown」「B站视频链接」） */
export function materialLabel(kindOrItem) {
  const def = materialDef(kindOrItem);
  if (def.labelOf && kindOrItem && typeof kindOrItem === 'object') {
    try { return def.labelOf(kindOrItem) || def.label; } catch { /* ignore */ }
  }
  return def.label;
}

export function materialIcon(kindOrItem) {
  return materialDef(kindOrItem).icon;
}

/** 资料窗口查看器类型（image / video / url / doc） */
export function materialDocKind(kindOrItem) {
  return materialDef(kindOrItem).docKind;
}

/** 按文件（上传 / 拖入）识别资料类型；返回 { kind, def, ext, mime, name } 或 null */
export function classifyMaterialFile(file, { fallback = false } = {}) {
  if (!file) return null;
  const name = String(file.name || '');
  const lower = name.toLowerCase();
  const ext = lower.match(/\.([a-z0-9]+)$/)?.[1] || '';
  const mime = String(file.type || '').toLowerCase();
  for (const def of MATERIAL_DEFS) {
    const rule = def.file;
    if (!rule) continue;
    let hit = false;
    if (rule.mimes && rule.mimes.test(mime)) hit = true;
    else if (rule.mimePrefix && mime.startsWith(rule.mimePrefix)) hit = true;
    else if (ext && Array.isArray(rule.exts) && rule.exts.includes(ext)) hit = true;
    if (hit) return { kind: def.kind, def, ext, mime, name };
  }
  if (!fallback) return null;
  return { kind: FALLBACK_KIND, def: materialDef(FALLBACK_KIND), ext, mime, name };
}

/** 判断资料属于哪一组（image / media / link / document / file…），UI 可按组批量处理 */
export function materialGroup(kindOrItem) {
  return materialDef(kindOrItem).group;
}

/**
 * 统一交互分发：给定资料类型与触发方式，返回该做什么。
 * trigger: 'click'（默认单击）| 'modified'（Shift+单击）| 'explicit'（显式按钮 / 右键「内置查看」）| 'drop'（拖进资料窗口）
 */
export function resolveMaterialAction(kindOrItem, trigger = 'click') {
  const def = materialDef(kindOrItem);
  const policy = { ...MATERIAL_POLICY, ...(def.activation || {}) };
  const action = policy[trigger] || MATERIAL_POLICY[trigger] || MATERIAL_ACTIONS.DOC;
  return Object.values(MATERIAL_ACTIONS).includes(action) ? action : MATERIAL_ACTIONS.DOC;
}

/** 该操作是否用本地程序打开（当前策略下默认不会；只保留给显式菜单判断或未来覆盖） */
export function shouldOpenMaterialLocally(kindOrItem, trigger = 'click') {
  return resolveMaterialAction(kindOrItem, trigger) === MATERIAL_ACTIONS.LOCAL;
}

/** 统一交互提示文案（tooltip / 标题一致） */
export function materialInteractionHint(kindOrItem) {
  const def = materialDef(kindOrItem);
  if (def.kind === 'folder' || def.docKind === 'folder') {
    return '单击 / Shift+单击：在资源管理器中打开这个文件夹 · 右键：复制路径 / 编辑位置 / 移除';
  }
  if (def.kind === 'link' || def.docKind === 'link') {
    return '单击 / Shift+单击：用系统浏览器打开这个网页 · 右键：复制网页链接 / 编辑名称·网址 / 移除';
  }
  const clickAction = resolveMaterialAction(kindOrItem, 'click');
  const isUrl = def.docKind === 'url' || def.group === 'link';
  const menuText = isUrl ? '用浏览器打开' : '用系统默认程序打开';
  if (clickAction === MATERIAL_ACTIONS.INLINE) {
    if (def.kind === 'image') return `单击：在知识图谱原位放大查看 · Shift+单击：在资料窗口打开 · 右键：${menuText}`;
    return `单击：节点内嵌播放 · Shift+单击：在资料窗口打开 · 右键：${menuText}`;
  }
  return `单击：在资料窗口打开 · Shift+单击：在资料窗口打开 · 右键：${menuText}`;
}

/** 把资料对象转成「资料窗口」面板参数（openDocPanel 用）；未知类型走通用文档分支（可下载 / 本地打开） */
export function materialDocSpec(item, extra = {}) {
  const norm = normalizeMaterialItem(item);
  if (!norm) return null;
  const def = materialDef(norm);
  // 文件夹资源没有资料窗口：点击直接打开系统资源管理器（由 app.js 的 openFolderResource 处理）
  if (def.kind === 'folder' || def.docKind === 'folder') return null;
  // 网页链接资源没有资料窗口：点击直接用系统浏览器打开网页（由 app.js 的 openLinkResource 处理）
  if (def.kind === 'link' || def.docKind === 'link') return null;
  const title = def.docTitle ? def.docTitle(norm) : (materialTitle(norm) || def.label || '资料');
  if (def.buildDocSpec) return def.buildDocSpec(norm, { title, ...extra });
  if (def.docKind === 'image') {
    return {
      docKind: 'image',
      title: extra.title || title || '图片',
      src: norm.url || norm.src || '',
      caption: extra.title || title || '',
      ...extra,
    };
  }
  // 文档 / 未来未知资料：统一带原 item，资料窗口通用分支负责预览或回退「本地打开 / 下载」
  return {
    docKind: def.docKind || 'doc',
    title,
    item: { ...norm },
    ...extra,
  };
}

/** 资料窗口面板 key（同一种资料只开一个；新类型自动按 docKind + url/name 去重） */
export function materialPanelKey(spec) {
  const s = spec || {};
  if (s.docKind === 'image') return 'image:' + String(s.src || '');
  if (s.docKind === 'map') return 'map:' + String(s.mapId || '') + (s.nodeId ? '#' + s.nodeId : '');
  if (s.docKind === 'player') return 'player:' + String(s.src || s.embedSrc || '');
  if (s.item) {
    // 同一个视频源可能有多个「片段子节点」：clip 区间不同 → 资料窗口 key 也不同，避免互相覆盖
    const c = s.item.clip && typeof s.item.clip === 'object' ? s.item.clip : null;
    const clipKey = c && Number.isFinite(Number(c.start)) && Number.isFinite(Number(c.end))
      ? `#clip=${Number(c.start)}-${Number(c.end)}`
      : '';
    return `${s.docKind}:${String(s.item.url || s.item.name || '')}${clipKey}`;
  }
  return `${s.docKind || 'doc'}:${String(s.title || '')}`;
}
