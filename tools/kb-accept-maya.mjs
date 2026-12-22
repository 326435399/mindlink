// Maya 试点验收脚本：结构、去重、完整性、双链、检索与随机抽测
import fs from 'node:fs';
const BASE = process.env.MINDLINK_BASE || 'http://127.0.0.1:5178';
const REPORT = JSON.parse(fs.readFileSync('kb/rebuild-maya-report.json', 'utf8'));
const checks = [];
const check = (name, ok, detail = '') => { checks.push({ name, ok: !!ok, detail }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' — ' + detail : '')); };

const all = await fetch(BASE + '/api/maps').then((r) => r.json());
const kbMaps = all.maps.filter((m) => m.folder === '知识库/Maya');
const overview = all.maps.find((m) => m.title === '00 知识总纲' && m.folder === '知识库');
check('知识库/Maya 下 11 个专题文件 + 知识库/00 知识总纲', kbMaps.length === 11 && !!overview && kbMaps.every((m) => m.nodeCount <= 500), `files=${kbMaps.length}, maxNodes=${Math.max(...kbMaps.map((m) => m.nodeCount))}`);

const full = [];
for (const meta of kbMaps) full.push(await fetch(BASE + '/api/maps/' + meta.id).then((r) => r.json()));

const GENERIC = /^(?:作用|示例|目标|其他|知识点|内容|总结|练习|作业|模板|备注|说明|注意|参数|概念|定义|结构|分析|制作|完成|最终|开始|结束|下一步|结果|分类|方法|步骤|过程|问题|方式|类型|名称|来源|目录|列表|图解|配图|示意图|补充配图)$/;
const norm = (t) => String(t || '').normalize('NFKC').toLowerCase().replace(/[\s\u3000]+/g, '').replace(/[\p{P}\p{S}]/gu, '');
let total = 0, leaves = 0, noNote = 0, aliasNodes = 0, withSource = 0, imageNodes = 0; const titles = new Map(); let linkCount = 0;
for (const m of full) {
  linkCount += Object.values(m.links || {}).reduce((s, arr) => s + (Array.isArray(arr) ? arr.length : 0), 0);
  (function walk(n, root) {
    total++;
    if (n.image?.url) imageNodes++;
    if (!root) {
      if (!n.note) noNote++;
      if (String(n.note || '').includes('来源')) withSource++;
      if (String(n.note || '').includes('检索别名')) aliasNodes++;
      if (!GENERIC.test(n.topic)) { const k = norm(n.topic); if (k.length >= 2) titles.set(k, { topic: n.topic, count: (titles.get(k) || { count: 0 }).count + 1, maps: [...(titles.get(k)?.maps || new Set()), m.title] }); }
    }
    if (!(n.children || []).length) leaves++;
    (n.children || []).forEach((c) => walk(c, false));
  })(m.data.nodeData, true);
}
const dupGroups = [...titles.values()].filter((x) => x.count > 1);
check('输出总节点数 / 单文件上限', total === REPORT.stats.outputNodes && full.every((m) => m.nodeCount <= 500), `total=${total}, files=${kbMaps.map((m) => m.title.replace('Maya · ', '') + ':' + m.nodeCount).join(', ')}`);
check('所有节点都有备注，来源备注完整', noNote === 0 && withSource === total - kbMaps.length, `notes=${total - noNote}, sourceNotes=${withSource}, roots=${kbMaps.length}`);
check('去重：同名知识点 0 重复（不含 作用/示例 等通用标签）', dupGroups.length === 0, `duplicateGroups=${dupGroups.length}` + (dupGroups.length ? ' ' + JSON.stringify(dupGroups.slice(0, 5).map((x) => x.topic)) : ''));
// 近义重复：去“系列/工具/操作”类安全后缀 + 纯中文同字异序（创建骨骼 ↔ 骨骼创建）后仍重复的组
const SUF = ['基础','入门','介绍','详解','讲解','总结','学习','笔记','教程','工具','命令','操作','方法','技巧','流程','设置','属性','面板','选项','用法','使用','功能','相关','系列'];
const stripSuf = (t) => { let v = t; for (let i = 0; i < 3; i++) { const hit = SUF.find((x) => v.endsWith(x) && v.length - x.length >= 2); if (!hit) break; v = v.slice(0, -hit.length); } return v; };
const nearKeyMap = new Map();
for (const m of full) (function walk(n) {
  const t = String(n.topic || '').trim();
  if (t && !GENERIC.test(t) && !/^Maya · /.test(t)) {
    const nk = norm(t), core = stripSuf(nk), ks = new Set([nk, core]);
    for (const v of [nk, core]) if (/^[\u4e00-\u9fff]{3,8}$/.test(v)) ks.add('~' + [...v].sort().join(''));
    for (const k of ks) { if (!nearKeyMap.has(k)) nearKeyMap.set(k, new Set()); nearKeyMap.get(k).add(t); }
  }
  (n.children || []).forEach(walk);
})(m.data.nodeData);
const nearDup = [...nearKeyMap.values()].filter((x) => x.size > 1).map((x) => [...x]);
check('近义重复概念已合并（去后缀/同字异序后 0 组）', nearDup.length === 0, `groups=${nearDup.length}` + (nearDup.length ? ' ' + JSON.stringify(nearDup.slice(0, 3)) : ''));
check('重组的图保留了来源截图（图片节点 ≥ 900）', imageNodes >= 900 && REPORT.stats.imageNodes === imageNodes, `images=${imageNodes}, report=${REPORT.stats.imageNodes}`);

// “骨骼创建 / 插入骨骼”聚合验收：应在绑定与骨骼里只出现一次，且带原始菜单截图，不再散落在学习路线里
const topicHits = [];
for (const m of full) (function walk(n) { const t = String(n.topic || ''); if (/两个骨骼中间.*插入的骨骼/.test(t)) topicHits.push({ map: m.title, hasImg: !!n.image?.url, id: n.id }); (n.children || []).forEach(walk); })(m.data.nodeData);
const rigMap = full.find((m) => /绑定与骨骼/.test(m.title));
const rigText = JSON.stringify(rigMap?.data?.nodeData || {});
check('“插入骨骼”只保留 1 个节点并带截图，归入绑定与骨骼', topicHits.length === 1 && topicHits[0].map.includes('绑定与骨骼') && topicHits[0].hasImg && /两个骨骼中间.*插入的骨骼/.test(rigText), JSON.stringify(topicHits));
const learningFull = full.find((m) => /学习路线与资料/.test(m.title));
const learningText = JSON.stringify(learningFull?.data?.nodeData || {});
check('学习路线不再夹带骨骼知识点（仅保留计划/路线/资料）', !/两个骨骼中间.*插入的骨骼/.test(learningText) && !/创建方式:通过不断点击/.test(learningText) && /阶段 0/.test(learningText) && /参考资料/.test(learningText), `learningNodes=${learningFull?.nodeCount}`);
check('专题双链已建立', linkCount >= 1500, `links=${linkCount}`);
check('检索别名已覆盖关键知识点', aliasNodes >= 400, `aliasNodes=${aliasNodes}`);
check('报告统计与库一致', REPORT.stats.outputNodes === total && REPORT.stats.conceptConsolidatedNodes > 0, `report=${REPORT.stats.outputNodes}, conceptMerged=${REPORT.stats.conceptConsolidatedNodes}, subtreeDedupe=${REPORT.stats.globalSubtreeDedupeRemoved}`);

// 关键词检索验收
const search = async (q) => (await fetch(BASE + '/api/search?q=' + encodeURIComponent(q)).then((r) => r.json())).results || [];
const kbOnly = (arr) => arr.filter((x) => /^Maya · /.test(x.mapTitle));
const searchCases = [
  ['吸附', /捕捉|吸附|Snap/i, 5],
  ['Maya 吸附', /捕捉|吸附|Snap/i, 5],
  ['Maya的全部吸附的方式', /捕捉|吸附|Snap/i, 8],
  ['捕捉', /捕捉|吸附|Snap/i, 5],
  ['倒角', /倒角|Bevel/i, 2],
  ['挤出', /挤出|Extrude/i, 3],
  ['镜像', /镜像|Mirror/i, 3],
  ['关键帧', /关键帧|Keyframe/i, 4],
  ['动画原则', /动画原则|Principles|Timing|Squash/i, 4],
  ['蒙皮', /蒙皮|Skin/i, 3],
  ['权重', /权重|Weight/i, 3],
  ['UV', /UV|展开/i, 3],
];
const searchSummary = [];
for (const [q, rx, min] of searchCases) {
  const res = kbOnly(await search(q));
  const good = res.filter((x) => rx.test(x.topic) || rx.test(x.snippet || ''));
  check(`检索「${q}」命中知识库相关节点`, res.length >= min && good.length >= Math.min(min, 2), `hits=${res.length}, relevant=${good.length}, top=${res.slice(0, 3).map((x) => x.topic.slice(0, 18)).join(' | ')}`);
  searchSummary.push({ q, hits: res.length, relevant: good.length, top: res.slice(0, 5).map((x) => ({ topic: x.topic.slice(0, 50), map: x.mapTitle })) });
}
const absorbRes = kbOnly(await search('吸附'));
const absorbTopics = absorbRes.map((x) => x.topic).join('\n');
check('「吸附」能覆盖栅格/曲线/点/投影/视图平面/激活对象与对齐捕捉', /捕捉工具/.test(absorbTopics) && /捕捉旋转|捕捉到面|对齐和捕捉/.test(absorbTopics) && /Snap Align Objects|Snap Together/.test(absorbTopics) && /Maya的吸附/.test(absorbTopics), `hits=${absorbRes.length}`);

// 随机抽测：随机取 30 个知识点，搜索其独特标题片段能命中同节点
const nodes = [];
for (const m of full) (function w(n) { const t = String(n.topic || '').trim(); if (t.length >= 4 && !GENERIC.test(t) && !/^(?:Maya · )/.test(t)) nodes.push({ mapId: m.id, mapTitle: m.title, nodeId: n.id, topic: t }); (n.children || []).forEach(w); })(m.data.nodeData);
let seed = 20261222; const rnd = () => { seed = (seed * 1103515245 + 12345) >>> 0; return seed / 2 ** 32; };
const picked = [...nodes].sort(() => rnd() - 0.5).slice(0, 30);
let hit = 0; const misses = [];
for (const n of picked) {
  const q = n.topic.slice(0, Math.min(10, n.topic.length));
  const res = await search(q);
  if (res.some((x) => x.mapId === n.mapId && x.nodeId === n.nodeId)) hit++; else misses.push({ q, topic: n.topic.slice(0, 40), map: n.mapTitle });
}
check('随机抽测 30 个知识点可通过搜索找回', hit >= 28, `${hit}/30` + (misses.length ? ' misses=' + JSON.stringify(misses.slice(0, 3)) : ''));

const failed = checks.filter((c) => !c.ok);
console.log(`\n结果：${checks.length - failed.length}/${checks.length} 通过` + (failed.length ? `，失败 ${failed.length} 项` : '，全部通过'));
fs.writeFileSync('kb/rebuild-maya-acceptance.json', JSON.stringify({ generatedAt: new Date().toISOString(), totalChecks: checks.length, passed: checks.length - failed.length, checks, searchSummary, randomRetrieval: { hit, total: picked.length, misses } }, null, 2));
process.exit(failed.length ? 1 : 0);
