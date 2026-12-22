// Maya 试点：把多本教材、教程、计划记录里的 Maya 知识抽取、去重、按专题合并成新脑图
// 用法：node tools/kb-rebuild-maya.mjs            # 干跑，输出统计和 kb/rebuild-maya-draft.json
//       node tools/kb-rebuild-maya.mjs --write    # 写入 Neuron：知识库/Maya + 知识库/00 知识总纲
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.MINDLINK_BASE || 'http://127.0.0.1:5178';
const KB_DIR = 'E:/学习的思考/mindlink/kb';
const REPORT_PATH = path.join(KB_DIR, 'rebuild-maya-report.json');
const DRAFT_PATH = path.join(KB_DIR, 'rebuild-maya-draft.json');
const ARCHIVE_DIR = path.join(KB_DIR, 'archive-records');
const FOLDER = '知识库/Maya';
const OVERVIEW_FOLDER = '知识库';
const OVERVIEW_TITLE = '00 知识总纲';
const MAX_FILE_NODES = 500;
const WRITE = process.argv.includes('--write');

async function api(p, options = {}) {
  const res = await fetch(BASE + p, options);
  const text = await res.text();
  let data = null; try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) throw new Error(`${options.method || 'GET'} ${p} → ${res.status} ${data?.error || String(text).slice(0, 120)}`);
  return data;
}
const jsonOpts = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const log = (...args) => console.log(...args);

// ---------------- 文本清洗与相似判断 ----------------
const PH_RE = /^(?:未命名(?:\s*\d+)?|分支主题\s*\d*|子主题\s*\d*|细分主题\s*\d*|主题|主题名|中心主题|new node|新节点|test|测试|空白|无标题|标题|分支|子分支)$/i;
const GENERIC_LABEL_RE = /^(?:示例|作用|目标|其他|知识点|内容|总结|练习|作业|模板|备注|说明|注意|概念|定义|参数)$/;

function cleanTopic(input) {
  let s = String(input ?? '').normalize('NFKC').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s) return '';
  s = s.replace(/^[•·▪◦\-–—*]\s*/, '');
  // 去掉“知识点: / 技巧:”这类标签前缀，让同名概念能合并
  s = s.replace(/^(?:知识点|知识要点|要点|技巧|注意项|说明|总结)\s*[:：]\s*/, '');
  // 去掉前置章节编号（1. / （1） / 第3章），但保留 10.00-11.00 时间、3.6 这类小数
  s = s.replace(/^[（(]\d+[)）][.、．:：]?\s*/, '');
  s = s.replace(/^\d+[.、．:：]\s*(?=[^\d\s])/, '');
  s = s.replace(/^第[一二三四五六七八九十百\d]+[章节部分篇][.．:：\s]*/, '');
  // 去掉笔记里常见的尾部 “- -” 这类拖尾符号
  s = s.replace(/[\s\-–—~～]+$/, '');
  return s.replace(/\s+/g, ' ').trim();
}
function isPlaceholder(topic) {
  const t = cleanTopic(topic);
  return !t || PH_RE.test(t) || /^[\s\d.\-_/]+$/.test(t);
}
function normKey(s) {
  return String(s ?? '').normalize('NFKC').toLowerCase().replace(/[\s\u3000]+/g, '').replace(/[\p{P}\p{S}]/gu, '');
}
function keyVariants(topic) {
  const n = normKey(topic);
  const set = new Set();
  if (n) set.add(n);
  const cjk = (n.match(/[\u4e00-\u9fff]+/g) || []).join('');
  const latin = n.replace(/[\u4e00-\u9fff]+/g, '');
  // 中英混排「Modeling建模」→ 额外生成「建模」别名键；但「Mesh系列」不能因此和「Curves系列」合并
  if (cjk.length >= 2 && latin.length >= 3 && !GENERIC_PART_RE.test(cjk)) set.add(cjk);
  return set;
}
// 安全省略后缀（不改变概念含义）：创建骨骼系列 ↔ 创建骨骼；渲染工具 ↔ 渲染
const SAFE_SUFFIX_ALT = '基础|入门|介绍|详解|讲解|总结|学习|笔记|教程|工具|命令|操作|方法|技巧|流程|设置|属性|面板|选项|用法|使用|功能|相关|系列';
const SAFE_SUFFIX_RE = new RegExp('^(?:' + SAFE_SUFFIX_ALT + ')$');
const SAFE_SUFFIX_END_RE = new RegExp('(?:' + SAFE_SUFFIX_ALT + ')$');
function stripSafeSuffix(v) {
  let s = String(v || '');
  for (let i = 0; i < 3; i++) {
    if (!SAFE_SUFFIX_END_RE.test(s)) break;
    const core = s.replace(SAFE_SUFFIX_END_RE, '');
    if (core.length < 2) break;
    s = core;
  }
  return s;
}
function charSig(s) { return [...s].sort().join(''); }
// 概念的等价键：全称 / 去安全后缀 / 中英混合的中文部分 / 纯中文同字异序（创建骨骼 ↔ 骨骼创建）
function conceptTitleKeys(topic) {
  const set = new Set();
  for (const v of keyVariants(topic)) {
    if (!v) continue;
    set.add(v);
    const core = stripSafeSuffix(v);
    if (core && core.length >= 2) set.add(core);
  }
  for (const v of [...set]) if (/^[\u4e00-\u9fff]{3,8}$/.test(v)) set.add('~' + charSig(v));
  return set;
}
function dice(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const map = new Map();
  for (let i = 0; i < a.length - 1; i++) { const g = a.slice(i, i + 2); map.set(g, (map.get(g) || 0) + 1); }
  let hit = 0;
  for (let i = 0; i < b.length - 1; i++) {
    const g = b.slice(i, i + 2);
    const c = map.get(g) || 0;
    if (c > 0) { hit++; map.set(g, c - 1); }
  }
  return (2 * hit) / (a.length + b.length - 2);
}
// 用于中英混排别名键过滤，以及避免把「系列/类型/结构」当成翻译
const GENERIC_PART_RE = /^(?:基础|入门|介绍|详解|总结|学习|笔记|教程|工具|命令|操作|方法|技巧|流程|设置|属性|面板|选项|作用|用法|使用|功能|模式|系统|相关|系列|类型|结构|对象|内容|知识|数据|信息|效果|问题|项目|文件|名称|参数|步骤|过程|方式|情况|列表|集合)$/;
function titlesSimilar(a, b) {
  const va = conceptTitleKeys(a), vb = conceptTitleKeys(b);
  for (const x of va) if (vb.has(x)) return true;
  const na = normKey(a), nb = normKey(b);
  if (!na || !nb) return false;
  // 只兼容「镜像 ↔ 镜像流程 / 创建骨骼 ↔ 创建骨骼系列」这类通用后缀差异
  if (na.length >= 2 && nb.length >= 2) {
    if (na.startsWith(nb) && SAFE_SUFFIX_RE.test(na.slice(nb.length))) return true;
    if (nb.startsWith(na) && SAFE_SUFFIX_RE.test(nb.slice(na.length))) return true;
  }
  // 不再做“一字之差”的模糊合并，避免 顶部/底部、不多/很多、第一种/第二种 误合
  return false;
}

// ---------------- Maya 专题分类 ----------------
const CATEGORY_ORDER = ['ui', 'model', 'uv', 'rig', 'anim', 'fx', 'render', 'script', 'workflow', 'learning', 'misc'];
const CATEGORY_TITLE = {
  ui: '界面与基础操作',
  model: '建模',
  uv: 'UV与贴图',
  rig: '绑定与骨骼',
  anim: '动画',
  fx: '特效与动力学',
  render: '渲染与灯光',
  script: '脚本与工具',
  workflow: '工作流与导出',
  learning: '学习路线与资料',
  misc: '综合与技巧',
};
const CLASSIFY_RULES = [
  ['learning', [/学习路线|路线图|看课纪律|看课|教程分工|课程规划|参考资料|学习资料|资料|教程|阶段\s*[0-9一二三四五六]|Day-?0|https?:\/\/|youtube|学习规划/i]],
  ['script', [/脚本|script|mel\b|python|表达式|expression|插件|自定义脚本|命令行/i]],
  ['workflow', [/导出|导入.*(?:模型|fbx|unity|文件)|fbx|互导|unity|maya.*之间|检查清单|工作流|命名规范|项目设置|Delete History|删除历史|烘焙/i]],
  ['render', [/渲染|灯光|照明|arnold|aronld|skydome|render|lighting|环境纹理|hdr/i]],
  ['uv', [/uv\b|展\s*uv|贴图|纹理|材质|texture|pbr/i]],
  ['rig', [/骨骼|蒙皮|绑定|权重|关节|joint|\bik\b|\bfk\b|控制器|骨架|rigging|\brig\b/i]],
  ['anim', [/动画|关键帧|时间轴|timeline|time\s*editor|时间编辑器|曲线编辑器|graph\s*editor|节奏|挤压|压缩|伸展|扭曲|预备|anticipation|staging|夸张|跟随|缓冲|动作|姿态|pose|走路|跑步|循环动画|动画原则|squash/i]],
  ['fx', [/动力学|粒子|流体|布料|毛发|xgen|dynamics|ncloth|nparticle|bifrost|模拟|特效|tyflow/i]],
  ['model', [/建模|模型|多边形|polygon|拓扑|曲线|曲面|nurbs|网格|mesh|挤出|倒角|布尔|boolean|对称|mirror|镜像|细分|smooth|加线|循环边|循环线|insert\s*ring|卡线|桥接|合并|分离|实例|轴点|轴心|对齐|align|snap|target\s*weld|目标焊接|晶格|lattice|ep\s*curve|sweep|pull|推拉|参考平面|材质分析|模型分析|构建|布线|圆形化|球形化|道具|角色建模|顶点|组件|重建实例|层级关系|组管理|打组|定形|定位对象|变形|放样|拉伸/i]],
  ['ui', [/界面|主菜单|菜单栏|菜单集|工具栏|工具架|工具箱|视口|视图|大纲|outliner|时间滑块|快捷键|选择操作|选择模式|选择工具|选择相关|显示|隐藏对象|高亮|heads\s*up|hud|工作区|布局|面板|中英文|环境变量|首选项|偏好|设置|安装|项目文件夹|基础训练|基础|入门|introduction|节点和属性|节点|属性|坐标空间|坐标系|右手坐标|三维坐标|对象类型|单位|测量|measure|切换|新版本|新特性|摄像机|相机|查看.*场景|场景视图|播放控件|范围滑块|命令行|帮助行|通道盒|变换|旋转对象|移动对象|缩放对象|图标|文字.*大小|语言|transform|数值控制|通道盒|选择方式|显示模式|线框|捕捉|吸附|按住|加选|减选|多选|框选/i]],
];
function classifyMaya(topic) {
  const t = cleanTopic(topic);
  if (!t) return null;
  // 视口着色/线框显示类词条归界面基础，避免被后面的“材质/纹理”吸走
  if (/^(?:线框|实体|默认材质|真实纹理)/.test(t)) return 'ui';
  for (const [key, rules] of CLASSIFY_RULES) if (rules.some((re) => re.test(t))) return key;
  return null;
}

// ---------------- 统计与合并 ----------------
const stats = { rawNodes: 0, placeholderRemoved: 0, sourceNodes: 0, duplicateMerged: 0, outputNodes: 0, droppedGeneric: 0, droppedFiller: 0, droppedEmptyContainer: 0 };
const samples = { aliases: [], duplicates: [], fallback: [] };
const SAMPLE_LIMIT = { aliases: 80, duplicates: 120, fallback: 150 };

function pickImage(img) {
  if (!img || typeof img !== 'object' || !img.url) return null;
  const out = { url: String(img.url) };
  if (Number(img.width) > 0) out.width = Number(img.width);
  if (Number(img.height) > 0) out.height = Number(img.height);
  return out;
}
function sanitizeNode(raw) {
  const rawTopic = String(raw?.topic ?? '').trim();
  const isKnowledgeLabel = /^知识点(?:\s*[:：]|\s|$)/.test(rawTopic);
  const topic = cleanTopic(raw?.topic);
  const kids = [];
  for (const c of raw?.children || []) {
    const s = sanitizeNode(c);
    if (Array.isArray(s)) kids.push(...s);
    else if (s) kids.push(s);
  }
  stats.rawNodes++;
  const img = pickImage(raw?.image);
  if (!topic || isPlaceholder(topic)) {
    stats.placeholderRemoved++;
    // 占位节点本身常常承载一张截图（原图未命名但有 image），不能因为标题是“未命名”就把图丢掉
    const out = [];
    if (img) out.push({ topic: '图解', note: '', id: null, image: img, children: [] });
    if (kids.length) out.push(...kids);
    return out.length ? out : null;
  }
  const node = { topic, note: raw?.note ? String(raw.note).trim() : '', id: raw?.id || null, children: kids };
  if (img) node.image = img;
  if (raw?.hyperLink) node.hyperLink = String(raw.hyperLink);
  if (isKnowledgeLabel) node._k = true;
  return node;
}
function countTree(n) { let c = 1; for (const x of n.children || []) c += countTree(x); return c; }
function rawMapSig(n) {
  return normKey(cleanTopic(n?.topic)) + '|' + (n?.image?.url || '') + '[' + (n?.children || []).map(rawMapSig).join(',') + ']';
}

const merged = new Map();
function ensureCategory(cat) {
  if (!merged.has(cat)) merged.set(cat, { cat, topic: CATEGORY_TITLE[cat] || '综合与技巧', notes: [], refs: [], aliases: [], children: [] });
  return merged.get(cat);
}
function refKey(r) {
  if (r.mapId && r.nodeId) return r.mapId + ':' + r.nodeId;
  return (r.sourceLabel || '') + '|' + (r.path || []).join('›');
}
function mergeImage(target, img) {
  const im = pickImage(img);
  if (!im) return;
  if (!target.images) target.images = [];
  if (!target.images.some((x) => x.url === im.url)) target.images.push(im);
}
function addNode(parent, src, base, path, cat) {
  const topic = src.topic;
  let existing = null;
  for (const c of parent.children) { if (titlesSimilar(c.topic, topic)) { existing = c; break; } }
  if (!existing) {
    existing = { topic, notes: [], refs: [], aliases: [], images: [], children: [], cat };
    parent.children.push(existing);
  } else {
    stats.duplicateMerged++;
    // 原来只是空壳/只有一张图，后来的节点带完整知识子树时，以内容更完整的标题为主
    if (!(existing.children || []).length && (src.children || []).length && existing.topic !== topic) {
      if (existing.aliases.length < 8 && !existing.aliases.includes(existing.topic)) existing.aliases.push(existing.topic);
      existing.topic = topic;
    } else if (existing.topic !== topic) {
      if (existing.aliases.length < 8 && !existing.aliases.includes(topic)) existing.aliases.push(topic);
      if (samples.aliases.length < SAMPLE_LIMIT.aliases) samples.aliases.push({ kept: existing.topic, merged: topic, cat });
    }
    if (samples.duplicates.length < SAMPLE_LIMIT.duplicates) samples.duplicates.push({ topic: existing.topic, duplicate: topic, cat });
  }
  stats.sourceNodes++;
  mergeImage(existing, src.image);
  if (src.note) {
    for (const n of String(src.note).split(/\n{2,}/).map((x) => x.trim()).filter(Boolean)) {
      if (!existing.notes.includes(n)) existing.notes.push(n);
    }
  }
  if (base) {
    const ref = { ...base, nodeId: base.mapId ? src.id : null, path: [...path] };
    const key = refKey(ref);
    if (!existing.refs.some((r) => refKey(r) === key)) existing.refs.push(ref);
  }
  const nextPath = [...path, src.topic];
  for (const child of src.children || []) addNode(existing, child, base, nextPath, cat);
}
function attach(cat, src, base, path) {
  const root = ensureCategory(cat);
  addNode(root, src, base, path, cat);
}
// 这些是“容器/目录性”标题：不单独成为知识点，继续向下分发（避免整个目录只归到一个分类）
const DESCEND_CONTAINER_RE = /^(?:界面汇总|技巧汇总|流程相关|制作过程中流程|开始阶段|最后阶段|汇总|思考|其他|功能相关|控制相关|整体管理|示例|作用|目标|知识点|内容|总结|练习|作业|模板|备注|说明|注意|参考|基本技能)$/;
function truncateReference(node, depth = 3) {
  // 参考资料目录只保留前几层（链接 + 一级栏目），更深层多为官方文档目录，交给原图回看
  if (depth <= 0) return { ...node, children: [] };
  return { ...node, children: (node.children || []).map((c) => truncateReference(c, depth - 1)) };
}
let prunedReferenceNodes = 0;
function containsKnowledge(n) {
  if (!n) return false;
  if (n._k) return true;
  for (const c of n.children || []) if (containsKnowledge(c)) return true;
  return false;
}
// 学习路线/计划文档里常夹带整段“知识点:xxx”。把知识点子树抽出来按内容归类，计划本身仍留在 learning
function extractPlanKnowledge(node, extracts) {
  const keep = [];
  for (const c of node.children || []) {
    if (c._k && c.topic === '知识点') {
      for (const cc of c.children || []) extracts.push(cc);
      continue;
    }
    if (c._k) { extracts.push(c); continue; }
    if (containsKnowledge(c)) {
      const kept = extractPlanKnowledge(c, extracts);
      if (kept) keep.push(kept);
    } else {
      keep.push(c);
    }
  }
  return { ...node, children: keep };
}
function routeNode(node, defaultCat, base, path) {
  let cur = node;
  // 压缩 Maya 官方帮助目录这类“参考资料”大树枝
  if (/^参考资料/.test(cleanTopic(cur.topic)) && countTree(cur) > 80) {
    const before = countTree(cur);
    cur = truncateReference(cur, 3);
    const cut = before - countTree(cur);
    prunedReferenceNodes += cut;
    cur.note = (cur.note ? cur.note + '\n' : '') + `[自动整理] 这里只保留到官网链接与一级栏目（裁剪了 ${cut} 个官网目录节点，多为文档导航目录）；完整目录可点来源链接回原图查看。`;
  }
  const t = cleanTopic(cur.topic);
  if (DESCEND_CONTAINER_RE.test(t)) {
    if (!cur.children || !cur.children.length) { stats.droppedEmptyContainer++; return null; }
    // 容器标题本身也带领域信息（如“界面汇总”归 ui），向下分发时作为子节点的默认分类
    const inherited = classifyMaya(t) || defaultCat;
    let any = null;
    for (const c of cur.children) {
      const r = routeNode(c, inherited, base, [...path, t]);
      if (r) any = r;
    }
    return any;
  }
  const own = classifyMaya(t);
  if (own === 'learning' && !cur._k && cur.children?.length && containsKnowledge(cur)) {
    const extracts = [];
    const planNode = extractPlanKnowledge(cur, extracts);
    if (!cur._k) attach('learning', planNode, base, path);
    for (const ex of extracts) routeNode(ex, defaultCat, base, [...path, t]);
    return 'learning';
  }
  if (own) { attach(own, cur, base, path); return own; }
  if (cur.children && cur.children.length) {
    let any = false;
    for (const c of cur.children) {
      const r = routeNode(c, defaultCat, base, [...path, t]);
      if (r) any = true;
    }
    if (!any) {
      if (/^(?:示例|作用|目标|其他|知识点|内容|总结|练习|作业|模板|备注|说明|注意)$/.test(t)) { stats.droppedGeneric++; return null; }
      attach(defaultCat, cur, base, path);
      return defaultCat;
    }
    return null;
  }
  if (/^(?:示例|作用|目标|其他|知识点|内容|总结|练习|作业|模板|备注|说明|注意)$/.test(t)) { stats.droppedGeneric++; return null; }
  if (/^(?:最终|完成|全部完成|不存在|没有|确定大型|开始|结束|下一步|结果|最后|待录入|待补|待定)$/.test(t)) { stats.droppedFiller++; return null; }
  if (samples.fallback.length < SAMPLE_LIMIT.fallback) samples.fallback.push({ cat: defaultCat, topic: cur.topic.slice(0, 70), source: base?.sourceLabel });
  attach(defaultCat, cur, base, path);
  return defaultCat;
}

function unwrapTop(raw) {
  const s = sanitizeNode(raw);
  const roots = Array.isArray(s) ? s : (s ? [s] : []);
  if (roots.length !== 1) return roots;
  let node = roots[0];
  let guard = 0;
  while (node.children && node.children.length === 1 && guard++ < 12) node = node.children[0];
  return node.children && node.children.length ? node.children : [node];
}

// ---------------- 活跃来源处理 ----------------
const allMaps = (await api('/api/maps')).maps;
const activeCandidates = [];
const addActive = (m) => { if (m) activeCandidates.push(m); };
byTitle('Maya汇总', (f) => f === '').forEach(addActive);
byTitle('Maya汇总', (f) => f.startsWith('思维导图/')).forEach(addActive);
['Complete Guide to Maya 2024', 'maya入门', 'MAX和Maya和Unity互相导入', '01 路线图 · 六道通行证', '02 导出检查清单', '03 教程分工', '04 指导思想速查'].forEach((title) => byTitle(title).forEach(addActive));
function byTitle(title, folderTest) { return allMaps.filter((m) => m.title === title && (!folderTest || folderTest(m.folder || ''))); }

const DEFAULT_CAT = {
  'Maya汇总': 'misc',
  'Complete Guide to Maya 2024': 'model',
  'maya入门': 'ui',
  'MAX和Maya和Unity互相导入': 'workflow',
  '01 路线图 · 六道通行证': 'learning',
  '02 导出检查清单': 'workflow',
  '03 教程分工': 'learning',
  '04 指导思想速查': 'anim',
};
// 这些文件是“学习路线/检查清单/互导记录”，整张图归到同一专题更合理，不按字面关键词打散
const FORCE_CAT = {
  'maya入门': 'ui',
  'MAX和Maya和Unity互相导入': 'workflow',
  // 01 路线图 不再整图强归 learning：其中“阶段 0”夹带的骨骼/蒙皮知识点需要抽到对应专题
  '02 导出检查清单': 'workflow',
  '03 教程分工': 'learning',
  '04 指导思想速查': 'anim',
};
const seenMapSig = new Map();
const duplicateMaps = [];
const activeSources = [];
const seenIds = new Set();
for (const meta of activeCandidates) {
  if (seenIds.has(meta.id)) continue;
  seenIds.add(meta.id);
  const full = await api('/api/maps/' + meta.id);
  const raw = full.data?.nodeData;
  if (!raw) continue;
  const sig = rawMapSig(raw);
  if (seenMapSig.has(sig)) {
    const first = seenMapSig.get(sig);
    duplicateMaps.push({ kept: first.title + ' (' + first.id + ')', skipped: meta.title + ' (' + meta.id + ')', reason: '整图结构完全相同' });
    log(`  跳过整图重复：《${meta.title}》(${meta.id}) 与《${first.title}》(${first.id}) 相同`);
    continue;
  }
  seenMapSig.set(sig, { title: meta.title, id: meta.id });
  const top = unwrapTop(raw);
  const defCat = DEFAULT_CAT[meta.title] || 'misc';
  const forceCat = FORCE_CAT[meta.title] || null;
  const base = { mapId: meta.id, mapTitle: meta.title, sourceLabel: `《${meta.title}》`, sourceType: 'mindmap' };
  activeSources.push({ id: meta.id, title: meta.title, topBranches: top.length, nodes: countRawNodes(raw), defaultCat: defCat, forceCat });
  log(`  处理来源《${meta.title}》(${meta.id}) 顶层 ${top.length} 个，原始节点 ${countRawNodes(raw)}，${forceCat ? '整图归类 ' + forceCat : '默认分类 ' + defCat}`);
  for (const node of top) {
    if (forceCat) attach(forceCat, node, base, []);
    else routeNode(node, defCat, base, []);
  }
}
function countRawNodes(n) { let c = 1; for (const x of n.children || []) c += countRawNodes(x); return c; }

// ---------------- 记录类（计划跟踪等）抽取 ----------------
const SCHEDULE_RE = /^(?:\d+月(?:计划跟踪)?|\d+-\d+|\d+年.*|\d+月\d+[号日]?.*|星期[1-7日]|周[1-7]|周[一二三四五六日]|上午|下午|早上|中午|晚上|凌晨|\d{1,2}[.:：]\d{2}(?:\s*[-~]\s*\d{1,2}[.:：]\d{2})?(?:\s*.*)?|其他|未命名|模板|本月学习目标|重要的部分|当前选择|接下来.*|今天|明天|本周|本月|目标|总结|周复习|复习总结|每日学习模板|每日计划|待办|计划|时间|每日|复习|要求|根据优先级|汇总|艺术相关)$/;
const TIME_PATH_RE = /^(?:星期[1-7日]|周[1-7]|周[一二三四五六日]|上午|下午|早上|中午|晚上|凌晨|\d{1,2}[.:：]\d{2}(?:\s*[-~]\s*\d{1,2}[.:：]\d{2})?|周复习|复习总结|\d+-\d+|\d+月\d*[号日]?.*|时间规划|计划)$/;
const MAYA_TITLE_RE = /^(?:maya|complete guide to maya|修改maya|maya学习|maya官网|maya官方|maya动画|maya展?uv)/i;
const STRONG_MAYA_RE = /maya|玛雅|complete guide to maya|软选择|挤出|倒角|循环边|循环线|insert ring|细分|轴点|轴心|镜像|mirror|拓扑|展?uv|骨骼|蒙皮|权重|绑定|关键帧|动画原则|动画制作原则|预备|挤压|压缩|伸展|拉伸|节奏|多边形|nurbs|ep曲线|目标焊接|实例|冻结|freeze|卡线|布尔|对称|右手坐标|三维坐标|时间编辑器|time editor|节点和属性|大纲|outliner|视口控制|环境变量|中英文切换|显示文字和图标|hud|heads up|模型分析|材质分析|模型构建|曲线|菜单丢失|坐标空间|对象类型|变换|删除历史|枢轴|组件|顶点|圆形化|球形化|晶格|lattice|revolve|loft|extrude|bevel|smooth|boolean|uv|纹理|渲染|灯光|摄像机|材质球|arnold|aronld|lag|控制器|参考平面|加线|独立显示|数字资产|故事板/gi;
const OTHER_SUBJECT_RE = /zbrush|z球|solidworks|substance|sd学习|designer学习|unity|monobehaviour|c#|csharp|pr剪辑|premiere|speedtree|gaea2|轻游|播音|英语|深度学习|图形学|数学学习|像素|pixel|对象池|animator|hlsl|shader|ue5|unreal|游戏分析|视频制作|剪辑|摄影|blender|c4d|houdini|3d数学|opengl|cherno|图形和游戏开发/i;
const REJECT_SESSION_RE = /没有具体.*实践|没有学|休息去了|没有做到|没有实践|只了解|没有具体|没有做|只是了解|一个是.*学习|需要掌握.*能力/;
const GENERIC_SESSION_LABEL_RE = /^(?:示例|作用|目标|其他|知识点|内容|总结|练习|作业|模板|备注|说明|注意|概念|定义|参数)$/;
const recordSessions = [];
const recordSkipped = [];

function meaningfulNodes(raw, maxDepth = 8) {
  const texts = [];
  let count = 0;
  (function w(n, depth) {
    if (depth > maxDepth || !n) return;
    const t = cleanTopic(n.topic);
    if (t && !isPlaceholder(t)) {
      count++;
      texts.push(t);
    }
    for (const c of n.children || []) w(c, depth + 1);
  })(raw, 0);
  return { texts, count };
}
function firstLevelTitles(raw) {
  const out = [];
  (function collect(node) {
    for (const c of node.children || []) {
      const t = cleanTopic(c.topic);
      if (!t || isPlaceholder(t) || GENERIC_SESSION_LABEL_RE.test(t)) { collect(c); continue; }
      out.push(t);
    }
  })(raw);
  return out.slice(0, 12);
}
function sessionDefaultCat(node, topChildren) {
  const counts = new Map();
  const add = (cat, w = 1) => { if (cat) counts.set(cat, (counts.get(cat) || 0) + w); };
  // 优先按“顶层小节标题”判断，避免某个小节的细节太多把整段时间的默认分类带偏
  for (const c of topChildren) {
    const own = classifyMaya(c.topic);
    if (own) add(own, 4);
    for (const cc of c.children || []) add(classifyMaya(cc.topic), 1);
  }
  const own = classifyMaya(cleanTopic(node.topic));
  add(own, 2);
  if (!counts.size) {
    for (const c of topChildren) {
      (function walk(n, d) { if (d > 2) return; add(classifyMaya(n.topic), 1); for (const x of n.children || []) walk(x, d + 1); })(c, 0);
    }
  }
  let best = null, bestN = 0;
  for (const [cat, n] of counts) if (n > bestN) { best = cat; bestN = n; }
  return best || 'misc';
}
function flattenSessionChildren(nodes, sessionTitle) {
  const out = [];
  for (const n of nodes) {
    const sameAsSession = normKey(n.topic) === normKey(sessionTitle);
    if (sameAsSession || GENERIC_SESSION_LABEL_RE.test(n.topic)) {
      if (n.children && n.children.length) out.push(...flattenSessionChildren(n.children, sessionTitle));
      continue;
    }
    out.push(n);
  }
  return out;
}
function flattenNestedSessionRoots(node) {
  // 例如 Complete Guide 节点里还有一个同名子节点
  let n = node;
  let guard = 0;
  while (n.children && n.children.length === 1 && normKey(n.children[0].topic) === normKey(n.topic) && guard++ < 5) n = n.children[0];
  return n;
}

const recordFiles = fs.readdirSync(ARCHIVE_DIR).filter((f) => f.endsWith('.mind.json')).sort();
log(`\n扫描记录归档 ${recordFiles.length} 个文件…`);
for (const file of recordFiles) {
  let rec;
  try { rec = JSON.parse(fs.readFileSync(path.join(ARCHIVE_DIR, file), 'utf8')); } catch { continue; }
  const recTitle = String(rec.title || file);
  if (!rec?.data?.nodeData) continue;
  const sessions = [];
  (function walk(raw, pathArr) {
    const t = cleanTopic(raw.topic);
    const kids = raw.children || [];
    const underTime = pathArr.some((x) => TIME_PATH_RE.test(x)) || TIME_PATH_RE.test(t) === false && pathArr.length === 0;
    const timeAncestor = pathArr.some((x) => TIME_PATH_RE.test(x)) && !pathArr.some((x) => /模板/.test(x));
    if (kids.length && t && !isPlaceholder(t) && !SCHEDULE_RE.test(t)) {
      const titleMaya = MAYA_TITLE_RE.test(t) && t.length <= 30;
      const genericLearn = /^学习\d*$/.test(t) && timeAncestor;
      const animStudy = /^动画学习(?:\(看书\))?$/.test(t) && timeAncestor;
      const shortTutorial = timeAncestor && /教程|课程|入门/.test(t) && t.length <= 20 && !/计划|目标|总结|复习|待办|周复习/.test(t) && !GENERIC_SESSION_LABEL_RE.test(t);
      if ((titleMaya || genericLearn || animStudy || shortTutorial) && timeAncestor) {
        const info = meaningfulNodes(raw);
        const allText = info.texts.join(' ');
        const firstTitles = firstLevelTitles(raw).slice(0, 8);
        const hits = [...new Set(allText.match(STRONG_MAYA_RE) || [])];
        const other = OTHER_SUBJECT_RE.test(t + ' ' + firstTitles.join(' ') + ' ' + allText.slice(0, 350));
        const reject = REJECT_SESSION_RE.test(allText) || firstTitles.length === 0;
        let accept = false;
        const goalOnly = info.count <= 4 && hits.length === 0 && /学习|掌握|能力|目标|计划|一个是/.test(allText) && !/快捷键|快捷键|界面|设置|环境变量|坐标/.test(allText);
        if (!reject && !goalOnly && info.count >= 2) {
          if (titleMaya) accept = !(/灵感/.test(t));
          else if (animStudy) accept = /关键帧|骨骼|蒙皮|绑定|动画|节奏|挤压|拉伸|预备|缓冲|跟随|夸张|姿势|动作/.test(allText) && !/英语|视频剪辑/.test(allText);
          else if (genericLearn) accept = hits.length >= 2 && !other;
        }
        // 教程类时段标题（例如「超级入门教程」）但内容明显是 Maya 的
        if (!accept && !reject && info.count >= 2 && timeAncestor && /maya/i.test(allText) && !other && t.length <= 20 && !/计划|目标|总结|复习/.test(t)) {
          accept = true;
        }
        if (accept) {
          sessions.push({ raw, path: [...pathArr, t], title: t });
          return; // 不再向下找嵌套会话
        }
        const plausibleSkip = titleMaya || animStudy || /maya/i.test(t) || (genericLearn && hits.length >= 1);
        if (plausibleSkip && info.count >= 2 && recordSkipped.length < 80) recordSkipped.push({ record: recTitle, title: t, reason: reject ? '事务/未学习' : other ? '其他科目' : '非 Maya', path: [...pathArr, t].slice(-3).join(' › ') });
      }
    }
    for (const c of kids) walk(c, [...pathArr, t].filter(Boolean));
  })(rec.data.nodeData, []);

  for (const s of sessions) {
    const rawTop = flattenNestedSessionRoots(s.raw);
    const sanitized = sanitizeNode(rawTop);
    const sNode = Array.isArray(sanitized) ? { topic: s.title, children: sanitized } : sanitized;
    if (!sNode || !(sNode.children || []).length) continue;
    const topChildren = flattenSessionChildren(sNode.children, s.title);
    if (!topChildren.length) continue;
    const defCat = sessionDefaultCat(sNode, topChildren);
    const base = { mapId: null, mapTitle: recTitle, sourceLabel: `记录《${recTitle}》`, sourceType: 'record' };
    const startPath = [s.title];
    const countBefore = stats.sourceNodes;
    for (const child of topChildren) routeNode(child, defCat, base, startPath);
    recordSessions.push({
      record: recTitle, recordFile: file, session: s.title, path: s.path.slice(-4).join(' › '),
      defaultCat: defCat, firstLevel: topChildren.slice(0, 6).map((x) => x.topic.slice(0, 32)),
      meaningfulCount: meaningfulNodes(rawTop).count, addedNodes: stats.sourceNodes - countBefore,
    });
  }
}
log(`记录中抽取 ${recordSessions.length} 个 Maya 学习时段，过滤疑似时段 ${recordSkipped.length} 个`);

// ---------------- 输出树整理 ----------------
// 清理空分类
for (const [cat, root] of [...merged.entries()]) {
  if (!root.children.length) merged.delete(cat);
}
// 全局“完全相同的子树”去重：同一专题里不同位置出现完全一样的知识点/分支只保留第一处，来源合并
const dedupeStats = { removedNodes: 0, groups: 0, samples: [] };
function dedupeIdenticalSubtrees(root) {
  const sigCache = new WeakMap();
  function sig(node) {
    if (sigCache.has(node)) return sigCache.get(node);
    const kids = (node.children || []).map(sig).sort();
    const imgSig = (node.images || []).map((im) => im.url).join('|');
    const s = normKey(node.topic) + '#' + imgSig + '[' + kids.join(',') + ']';
    sigCache.set(node, s);
    return s;
  }
  function isSpecific(node) {
    const t = cleanTopic(node.topic);
    if (t.length < 2) return false;
    if (DESCEND_CONTAINER_RE.test(t)) return false;
    if (/^(?:示例|作用|目标|其他|知识点|内容|总结|练习|作业|模板|备注|说明|注意|参数|概念|定义)$/.test(t)) return false;
    return true;
  }
  const kept = new Map(); // sig -> node
  function walk(node) {
    // 子节点先处理，去掉重复的子节点；再登记当前节点
    if (node.children && node.children.length) {
      node.children = node.children.filter((c) => walk(c));
    }
    if (!isSpecific(node)) return true;
    const s = sig(node);
    if (kept.has(s)) {
      const target = kept.get(s);
      // 合并来源 / 备注 / 别名
      for (const r of node.refs || []) if (!target.refs.some((x) => refKey(x) === refKey(r))) target.refs.push(r);
      for (const n of node.notes || []) if (!target.notes.includes(n)) target.notes.push(n);
      for (const a of node.aliases || []) if (!target.aliases.includes(a)) target.aliases.push(a);
      for (const im of node.images || []) {
        if (!(target.images || (target.images = [])).some((x) => x.url === im.url)) target.images.push(im);
      }
      // 把被删节点的子树节点数记为去重（只算整个子树）
      dedupeStats.removedNodes += countTree(node);
      dedupeStats.groups++;
      if (dedupeStats.samples.length < 80) dedupeStats.samples.push({ topic: node.topic.slice(0, 60), cat: target.cat || node.cat, removed: countTree(node) });
      return false;
    }
    kept.set(s, node);
    return true;
  }
  walk(root);
}
// 排序：分类按固定顺序 + 其它；分类内按子树大小（大主题在前），同大小保持首次出现顺序
const catOrder = (cat) => { const i = CATEGORY_ORDER.indexOf(cat); return i < 0 ? 999 : i; };
const catRoots = [...merged.values()].sort((a, b) => catOrder(a.cat) - catOrder(b.cat));
for (const r of catRoots) dedupeIdenticalSubtrees(r);

// 跨父节点/跨专题合并同名知识点：同一个概念在不同书/不同记录分支里重复出现时只留一个主节点，把细节、来源并入主节点
const conceptStats = { removed: 0, groups: 0, samples: [] };
const GENERIC_CONCEPT_RE = /^(?:作用|示例|目标|其他|知识点|内容|总结|练习|作业|模板|备注|说明|注意|参数|概念|定义|结构|分析|制作|完成|最终|开始|结束|下一步|结果|分类|方法|步骤|过程|问题|方式|类型|名称|来源|目录|列表|图解|配图|示意图|补充配图)$/;
function isConsolidatable(node) {
  const t = cleanTopic(node.topic);
  if (t.length < 2) return false;
  if (DESCEND_CONTAINER_RE.test(t) || GENERIC_CONCEPT_RE.test(t)) return false;
  return true;
}
function absorbMergedNode(primary, dup) {
  for (const r of dup.refs || []) if (!primary.refs.some((x) => refKey(x) === refKey(r))) primary.refs.push(r);
  for (const n of dup.notes || []) if (!primary.notes.includes(n)) primary.notes.push(n);
  for (const a of dup.aliases || []) if (!primary.aliases.includes(a)) primary.aliases.push(a);
  for (const im of dup.images || []) {
    if (!(primary.images || (primary.images = [])).some((x) => x.url === im.url)) primary.images.push(im);
  }
  for (const c of dup.children || []) {
    const ex = primary.children.find((x) => titlesSimilar(x.topic, c.topic));
    if (ex) absorbMergedNode(ex, c);
    else primary.children.push(c);
  }
}
function consolidateSameConcepts() {
  const keyOwner = new Map();
  const groupListRaw = [];
  for (const root of catRoots) {
    (function walk(node) {
      for (const c of node.children || []) {
        if (isConsolidatable(c)) {
          const keys = [...conceptTitleKeys(c.topic)];
          let g = null;
          for (const k of keys) { if (keyOwner.has(k)) { g = keyOwner.get(k); break; } }
          if (!g) { g = { keys: new Set(), list: [] }; groupListRaw.push(g); }
          g.list.push({ node: c, cat: root.cat });
          for (const k of keys) { if (!keyOwner.has(k)) keyOwner.set(k, g); }
        }
        walk(c);
      }
    })(root);
  }
  const removed = new Set();
  // 先处理子树大的组，保证主节点尽量选在内容最丰富的位置
  const groupList = groupListRaw.filter((g) => g.list.length > 1).sort((a, b) => b.list.length - a.list.length);
  for (const { list } of groupList) {
    const title = list[0].node.topic;
    const preferred = classifyMaya(title);
    const sorted = [...list].sort((a, b) => {
      const ap = preferred && a.cat === preferred ? 1 : 0;
      const bp = preferred && b.cat === preferred ? 1 : 0;
      if (ap !== bp) return bp - ap;
      const as = countTree(a.node), bs = countTree(b.node);
      if (as !== bs) return bs - as;
      return catOrder(a.cat) - catOrder(b.cat);
    });
    const primary = sorted[0];
    if (removed.has(primary.node)) continue;
    for (const other of sorted.slice(1)) {
      if (other.node === primary.node || removed.has(other.node)) continue;
      absorbMergedNode(primary.node, other.node);
      removed.add(other.node);
      conceptStats.removed++;
      if (conceptStats.samples.length < 80) conceptStats.samples.push({ topic: title.slice(0, 50), fromCat: other.cat, toCat: primary.cat, movedChildren: (other.node.children || []).length });
    }
    conceptStats.groups++;
  }
  if (removed.size) {
    for (const root of catRoots) {
      (function prune(node) {
        if (!node.children) return;
        node.children = node.children.filter((c) => { if (removed.has(c)) return false; prune(c); return true; });
      })(root);
    }
  }
}
consolidateSameConcepts();
// 合并后可能又产生完全相同的子树，再跑一遍
for (const r of catRoots) dedupeIdenticalSubtrees(r);
function sortTree(root) {
  const size = (n) => 1 + (n.children || []).reduce((s, c) => s + size(c), 0);
  for (const c of root.children) sortTree(c);
  root.children.sort((a, b) => size(b) - size(a));
}
for (const r of catRoots) sortTree(r);

function uniqueRefs(refs) { const m = new Map(); for (const r of refs) if (!m.has(refKey(r))) m.set(refKey(r), r); return [...m.values()]; }
// 检索别名：把中英/同义叫法写进备注，让全局搜索能命中（例如搜「吸附」也能找到「捕捉 / Snap」）
const SEARCH_ALIAS_RULES = [
  [/捕捉|吸附|snap/i, ['吸附', '捕捉', 'Snap']],
  [/挤出|extrude/i, ['挤出', 'Extrude']],
  [/倒角|bevel/i, ['倒角', 'Bevel']],
  [/镜像|mirror|对称/i, ['镜像', 'Mirror']],
  [/细分|平滑|smooth|subdiv/i, ['细分', '平滑', 'Smooth']],
  [/绑定|rig(?:ging)?\b/i, ['绑定', 'Rig']],
  [/蒙皮|skin/i, ['蒙皮', 'Skin']],
  [/权重|weight/i, ['权重', 'Weight']],
  [/关键帧|keyframe/i, ['关键帧', 'Keyframe']],
  [/材质|material/i, ['材质', 'Material']],
  [/贴图|纹理|texture|^uv|uv\b|\buv/i, ['UV', '贴图', '纹理', 'Texture']],
  [/渲染|render/i, ['渲染', 'Render']],
  [/灯光|照明|light/i, ['灯光', '照明', 'Light']],
  [/摄像机|相机|camera/i, ['摄像机', '相机', 'Camera']],
  [/动画|anim(?:ation)?\b/i, ['动画', 'Animation']],
  [/建模|模型|model(?:ing)?\b/i, ['建模', '模型', 'Modeling']],
  [/拓扑|topology/i, ['拓扑', 'Topology', '布线']],
  [/曲线|curve/i, ['曲线', 'Curve']],
  [/布尔|boolean/i, ['布尔', 'Boolean']],
  [/粒子|particle/i, ['粒子', 'Particle']],
  [/骨骼|骨架|joint|bone/i, ['骨骼', '关节', 'Joint']],
  [/动力学|dynamic/i, ['动力学', 'Dynamics']],
];
function searchAliasLine(topic) {
  const set = new Set();
  for (const [re, words] of SEARCH_ALIAS_RULES) if (re.test(topic)) for (const w of words) set.add(w);
  if (!set.size) return '';
  return '检索别名：' + [...set].slice(0, 8).join(' / ');
}

function buildNote(node) {
  const lines = [];
  if (node.notes && node.notes.length) lines.push(node.notes.join('\n'));
  const aliasLine = searchAliasLine(node.topic);
  if (aliasLine) lines.push(aliasLine);
  const refs = uniqueRefs(node.refs || []);
  if (refs.length) {
    lines.push(`来源（${refs.length} 处）：`);
    for (const r of refs.slice(0, 6)) {
      const src = r.sourceLabel || (r.mapTitle ? `《${r.mapTitle}》` : '');
      const p = (r.path || []).slice(-3).join(' › ');
      lines.push(`· ${src}${p ? ' › ' + p : ''}`);
    }
    if (refs.length > 6) lines.push(`· …等共 ${refs.length} 处`);
  }
  if (node.aliases && node.aliases.length) lines.push('合并别称：' + node.aliases.slice(0, 6).join(' / '));
  return lines.join('\n');
}

function makeOut(mergedNode, ctx) {
  const out = { id: `${ctx.prefix}_${(++ctx.seq).toString(36)}`, topic: mergedNode.topic };
  const note = buildNote(mergedNode);
  if (note) out.note = note;
  const imgs = mergedNode.images || [];
  if (imgs.length) {
    const first = imgs[0];
    out.image = { url: first.url, ...(first.width ? { width: first.width } : {}), ...(first.height ? { height: first.height } : {}) };
  }
  if (mergedNode.hyperLink) out.hyperLink = mergedNode.hyperLink;
  if (mergedNode.children && mergedNode.children.length) out.children = mergedNode.children.map((c) => makeOut(c, ctx));
  // 同一概念合并了多张截图时，第一张挂在节点上，其余作为子节点保留
  if (imgs.length > 1) {
    out.children = out.children || [];
    for (const im of imgs.slice(1)) {
      out.children.push({
        id: `${ctx.prefix}_${(++ctx.seq).toString(36)}`,
        topic: '补充配图',
        note: '补充配图：同一知识点合并多个来源时保留的额外截图（来源见主节点备注）。',
        image: { url: im.url, ...(im.width ? { width: im.width } : {}), ...(im.height ? { height: im.height } : {}) },
      });
    }
  }
  // 收集可用于双链的来源（每个来源脑图最多 1 个）
  const refs = uniqueRefs(mergedNode.refs || []).filter((r) => r.mapId && r.nodeId);
  const picked = []; const seenMaps = new Set();
  for (const r of refs) { if (seenMaps.has(r.mapId)) continue; seenMaps.add(r.mapId); picked.push(r); if (picked.length >= 4) break; }
  if (picked.length) ctx.links.push({ fromNodeId: out.id, to: picked.map((r) => ({ mapId: r.mapId, nodeId: r.nodeId })) });
  return out;
}

function splitIntoParts(root, maxNodes, baseTitle) {
  const total = countTree(root);
  if (total <= maxNodes) {
    return [{ title: baseTitle, root: { ...root, topic: baseTitle, children: root.children }, nodes: total }];
  }
  const parts = [];
  const normalChildren = [];
  for (const child of root.children) {
    const cs = countTree(child);
    if (cs > maxNodes - 1) {
      // 单个子分支太大：递归拆成子部分
      parts.push(...splitIntoParts(child, maxNodes, `${baseTitle} · ${child.topic.slice(0, 24)}`));
    } else {
      normalChildren.push({ child, size: cs });
    }
  }
  const bodyCap = maxNodes - 1;
  const totalBody = normalChildren.reduce((s, x) => s + x.size, 0);
  if (normalChildren.length) {
    let k = Math.max(1, Math.ceil(totalBody / bodyCap));
    let bins = null;
    for (let attempt = 0; attempt < 6; attempt++) {
      bins = Array.from({ length: k }, () => ({ items: [], count: 1 }));
      for (const item of normalChildren) {
        bins.sort((a, b) => a.count - b.count);
        const bin = bins[0];
        bin.items.push(item.child);
        bin.count += item.size;
      }
      if (bins.every((b) => b.count <= maxNodes)) break;
      k++;
    }
    for (const bin of bins) {
      if (!bin.items.length) continue;
      parts.push({ title: baseTitle, root: { ...root, topic: baseTitle, children: bin.items }, nodes: bin.count });
    }
  }
  if (parts.length > 1) {
    const totalParts = parts.length;
    parts.forEach((p, i) => {
      p.title = `${baseTitle}（${i + 1}/${totalParts}）`;
      p.root = { ...p.root, topic: p.title };
    });
  }
  return parts;
}

const report = {
  generatedAt: new Date().toISOString(),
  mode: WRITE ? 'write' : 'dry',
  sources: {
    activeMaps: activeSources,
    duplicateMaps,
    recordFiles: 0,
    recordSessions: recordSessions.length,
    recordSessionDetails: recordSessions,
    recordSkippedCount: recordSkipped.length,
    recordSkippedSamples: recordSkipped.slice(0, 30),
  },
  stats: {},
  categories: [],
  samples: {
    aliases: samples.aliases.slice(0, 60),
    duplicates: samples.duplicates.slice(0, 60),
    fallback: samples.fallback.slice(0, 80),
  },
};

const draftMaps = [];
const partsAll = [];
for (const catRoot of catRoots) {
  const baseTitle = `Maya · ${catRoot.topic}`;
  const parts = splitIntoParts(catRoot, MAX_FILE_NODES, baseTitle);
  const catStats = { cat: catRoot.cat, title: catRoot.topic, nodes: countTree(catRoot), mergedSourceNodes: 0, parts: [] };
  // 统计分类来源（合并树中的refs）
  const srcSet = new Set(); const recSet = new Set();
  (function collect(n) { for (const r of n.refs || []) { if (r.mapId) srcSet.add(r.mapTitle); else if (r.sourceType === 'record') recSet.add(r.sourceLabel); } for (const c of n.children || []) collect(c); })(catRoot);
  catStats.sources = [...srcSet];
  catStats.records = [...recSet];
  for (const part of parts) {
    const ctx = { prefix: `maya_${catRoot.cat}`, seq: 0, links: [] };
    const outRoot = makeOut(part.root, ctx);
    outRoot.id = `maya_${catRoot.cat}_root_${parts.indexOf(part)}`;
    const srcCount = new Set(ctx.links.map((l) => l.fromNodeId)).size;
    const rootNote = [
      `Maya 知识专题「${part.title}」，由 Maya 相关教材、教程与学习记录自动抽取合并而成。`,
      `本文件 ${countTree(outRoot)} 个节点；原始内容经归一化去重后合并到此。`,
      `来源：${[...srcSet].join('、') || '—'}${recSet.size ? '；记录：' + [...recSet].map((x) => x.replace('记录《', '').replace('》', '')).join('、') : ''}`,
      `每个知识点备注中保留来源（书 / 分支），节点上的双链可跳回原脑图；自动生成，可重新运行脚本覆盖。`,
    ].join('\n');
    outRoot.note = rootNote;
    const fileNodes = countTree(part.root);
    catStats.mergedSourceNodes += fileNodes;
    catStats.parts.push({ title: part.title, nodes: fileNodes, nodeCount: countTree(outRoot) });
    report.stats.outputNodes += countTree(outRoot);
    partsAll.push({ cat: catRoot.cat, title: part.title, folder: FOLDER, root: outRoot, links: ctx.links, nodes: countTree(outRoot) });
    draftMaps.push({ title: part.title, nodes: countTree(outRoot), children: outRoot.children?.map((c) => ({ topic: c.topic, children: (c.children || []).length })) });
  }
  report.categories.push(catStats);
}
report.stats.rawNodes = stats.rawNodes;
report.stats.prunedReferenceNodes = prunedReferenceNodes;
report.stats.placeholderRemoved = stats.placeholderRemoved;
report.stats.droppedGeneric = stats.droppedGeneric;
report.stats.droppedFiller = stats.droppedFiller;
report.stats.droppedEmptyContainer = stats.droppedEmptyContainer;
report.stats.sourceNodes = stats.sourceNodes;
report.stats.imageNodes = 0;
for (const p of partsAll) { (function cnt(n) { if (n.image) report.stats.imageNodes++; for (const c of n.children || []) cnt(c); })(p.root); }
report.stats.duplicateMerged = stats.duplicateMerged;
report.stats.globalSubtreeDedupeRemoved = dedupeStats.removedNodes;
report.stats.globalSubtreeDedupeGroups = dedupeStats.groups;
report.stats.conceptConsolidatedNodes = conceptStats.removed;
report.stats.conceptConsolidatedGroups = conceptStats.groups;
report.samples.conceptConsolidated = conceptStats.samples;
report.samples.globalDedupe = dedupeStats.samples;
report.stats.outputNodes = partsAll.reduce((s, p) => s + p.nodes, 0);
report.stats.compression = stats.sourceNodes ? +(report.stats.outputNodes / stats.sourceNodes).toFixed(3) : 0;

// ---------------- 打印报告 ----------------
log('\n================ Maya 试点汇总 ================');
log(`活跃来源图 ${activeSources.length} 张；整图重复跳过 ${duplicateMaps.length} 张`);
log(`记录学习时段 ${recordSessions.length} 个；有效原始节点 ${stats.rawNodes}，剔除占位/空节点 ${stats.placeholderRemoved}`);
log(`挂接来源节点 ${stats.sourceNodes} 个 → 输出 ${partsAll.reduce((s, p) => s + p.nodes, 0)} 个节点；同级合并 ${stats.duplicateMerged} 次、相同子树去重 ${dedupeStats.removedNodes} 节点（${dedupeStats.groups} 组）、同名知识点合并 ${conceptStats.removed} 节点（${conceptStats.groups} 组）、参考资料裁剪 ${prunedReferenceNodes} 节点；压缩率 ${report.stats.compression}`);
log('\n各专题文件：');
for (const c of report.categories) {
  log(`  [${c.cat}] ${c.title}: ${c.parts.map((p) => `${p.title}(${p.nodes})`).join(' / ')}`);
  log(`       来源图：${c.sources.join('、') || '—'}；记录：${c.records.length} 个`);
}
log('\n抽取到的记录学习时段：');
for (const s of recordSessions) log(`  [${s.record}] ${s.session} (${s.path}) -> ${s.defaultCat}, 节点 ${s.meaningfulCount}, 首层: ${s.firstLevel.join(' / ').slice(0, 140)}`);
if (duplicateMaps.length) log('\n整图重复：\n' + duplicateMaps.map((d) => `  ${d.skipped} == ${d.kept}`).join('\n'));
log('\n合并样例（前 30 个别称/重复）：');
for (const a of samples.aliases.slice(0, 30)) log(`  [${a.cat}] "${a.kept}" ← "${a.merged}"`);
log('\n未匹配落入默认分类的样例：');
for (const f of samples.fallback.slice(0, 30)) log(`  [${f.cat}] ${f.topic} (${f.source})`);

fs.writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2));
fs.writeFileSync(DRAFT_PATH, JSON.stringify({ generatedAt: report.generatedAt, maps: partsAll.map((p) => ({ title: p.title, nodes: p.nodes, root: p.root })) }, null, 1));
log(`\n报告：${REPORT_PATH}\n草稿：${DRAFT_PATH}`);

// ---------------- 写入 Neuron ----------------
if (!WRITE) {
  log('\n干跑结束，未写入库。确认后加 --write 写入。');
  process.exit(0);
}

// 清理上次本脚本创建的图（仅依据上次报告里的 id）
let oldReport = null;
try { oldReport = JSON.parse(fs.readFileSync(REPORT_PATH, 'utf8')); } catch { /* ignore */ }
// 注意：REPORT_PATH 刚刚已被覆盖，改为从旧文件副本读取由 main 提前保留？见下
const cleanupPath = path.join(KB_DIR, 'rebuild-maya-created.json');
let createdBefore = null;
try { createdBefore = JSON.parse(fs.readFileSync(cleanupPath, 'utf8')); } catch { /* ignore */ }
if (createdBefore?.maps?.length) {
  log('\n清理上次生成的 Maya 专题图…');
  for (const m of createdBefore.maps) {
    try { await api('/api/maps/' + m.id, { method: 'DELETE' }); } catch (e) { if (!/404/.test(e.message)) log('  删除旧图失败', m.id, e.message); }
  }
  if (createdBefore.overviewId) {
    try { await api('/api/maps/' + createdBefore.overviewId, { method: 'DELETE' }); } catch (e) { if (!/404/.test(e.message)) log('  删除旧总纲失败', e.message); }
  }
}

// 写入各专题
const createdMaps = [];
let linkOk = 0, linkFail = 0; const linkFails = [];
for (const part of partsAll) {
  const created = await api('/api/maps', jsonOpts('POST', { title: part.title, folder: FOLDER }));
  const saved = await api('/api/maps/' + created.id, jsonOpts('PUT', { title: part.title, data: { nodeData: part.root, direction: 1 }, links: {} }));
  createdMaps.push({ id: saved.id, title: part.title, folder: FOLDER, nodes: saved.nodeCount, rootId: part.root.id });
  log(`  创建「${part.title}」id=${saved.id} nodes=${saved.nodeCount}`);
  for (const l of part.links) {
    for (const to of l.to) {
      try {
        const r = await api('/api/links', jsonOpts('POST', { from: { mapId: saved.id, nodeId: l.fromNodeId }, to: { mapId: to.mapId, nodeId: to.nodeId } }));
        if (r?.ok) linkOk++; else { linkFail++; if (linkFails.length < 10) linkFails.push({ from: part.title, node: l.fromNodeId, to, error: r?.error }); }
      } catch (e) { linkFail++; if (linkFails.length < 10) linkFails.push({ from: part.title, node: l.fromNodeId, to, error: e.message }); }
    }
  }
}

// 总纲（Maya 部分）
const overviewRootId = 'kb_overview_root';
const mayaOverviewId = 'kb_overview_maya';
const overviewRoot = {
  id: overviewRootId,
  topic: '知识库 · 总纲',
  note: `知识库按主题领域重组的总目录（试点：Maya）。\n各专题由不同教材、教程、学习记录自动抽取合并；节点上的 🔗 可跳到专题文件。`,
  children: [{
    id: mayaOverviewId,
    topic: `Maya（${partsAll.length} 个专题）`,
    note: `汇集 Maya 相关教材、教程、学习记录，已按知识点去重合并。点击每个专题节点上的 🔗 打开。`,
    children: createdMaps.map((m, i) => ({
      id: `kb_overview_maya_${i}`,
      topic: m.title.replace(/^Maya · /, ''),
      note: `${m.nodes} 个节点 · 文件夹 ${m.folder}`,
    })),
  }],
};
const ov = await api('/api/maps', jsonOpts('POST', { title: OVERVIEW_TITLE, folder: OVERVIEW_FOLDER }));
const ovSaved = await api('/api/maps/' + ov.id, jsonOpts('PUT', { title: OVERVIEW_TITLE, data: { nodeData: overviewRoot, direction: 1 }, links: {} }));
let ovLinks = 0;
for (let i = 0; i < createdMaps.length; i++) {
  const m = createdMaps[i];
  const r = await api('/api/links', jsonOpts('POST', { from: { mapId: ovSaved.id, nodeId: `kb_overview_maya_${i}` }, to: { mapId: m.id, nodeId: m.rootId } }));
  if (r?.ok) ovLinks++;
}
report.created = { maps: createdMaps, overviewId: ovSaved.id, overviewTitle: OVERVIEW_TITLE, overviewFolder: OVERVIEW_FOLDER, overviewLinks: ovLinks, links: { ok: linkOk, fail: linkFail, fails: linkFails } };
fs.writeFileSync(cleanupPath, JSON.stringify({ maps: createdMaps, overviewId: ovSaved.id, generatedAt: new Date().toISOString() }, null, 2));
fs.writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2));
log(`\n写入完成：${createdMaps.length} 个专题图 + 总纲；双链 ${linkOk} 条成功 / ${linkFail} 条失败；总纲入口链接 ${ovLinks}`);
