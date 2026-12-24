// 个人场景内置模板：纯数据 + 纯函数（浏览器与 node 单测共用）
// 每个模板是一棵树（topic / children），buildTemplateData 生成 MindElixir 的 data 结构（每次新 id，避免冲突）
let idSeq = 0;
function rid(prefix = 'n') {
  idSeq += 1;
  return `${prefix}${Date.now().toString(36)}${idSeq.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

// 内置模板可挂「示例资源」（真实视频 / 音频 / Markdown 文档）：新建图谱时先把示例上传成 vault 资源再填进节点 media，
// 让模板不只是 XMind 式的纯文字树，创建后就能直接点开视频、听音频、读 Markdown 文档（这些示例可随时右键 / 拖自己的文件替换）。
export const TEMPLATE_DEMOS = {
  video: { file: 'guide-video.mp4', mime: 'video/mp4', kind: 'video', name: '示例视频.mp4' },
  audio: { file: 'guide-audio.wav', mime: 'audio/wav', kind: 'audio', name: '示例音频.wav' },
  md: { file: 'guide-note.md', mime: 'text/markdown', kind: 'markdown', name: '示例文档.md' },
};

/** 模板里用到的示例资源 keys（去重，按出现顺序） */
export function templateDemoKeys(tpl) {
  const keys = [];
  const walk = (spec) => {
    if (!spec || typeof spec !== 'object') return;
    if (Array.isArray(spec.media)) {
      for (const m of spec.media) {
        if (m && typeof m.demo === 'string' && !keys.includes(m.demo)) keys.push(m.demo);
      }
    }
    if (Array.isArray(spec.children)) for (const c of spec.children) walk(c);
  };
  walk(tpl && typeof tpl === 'object' ? { children: [tpl] } : null);
  return keys;
}

export function buildTemplateData(tpl, opts = {}) {
  const assets = opts && typeof opts.assets === 'object' && opts.assets ? opts.assets : {};
  const root = toNode({ topic: tpl.root || tpl.name, children: tpl.children || [] }, 'tpl', assets);
  return { nodeData: root, direction: 1 };
}

function toNode(spec, prefix, assets = {}) {
  const node = { id: rid(prefix), topic: spec.topic };
  if (spec.note) node.note = spec.note;
  if (Array.isArray(spec.media) && spec.media.length) {
    const media = [];
    for (const m of spec.media) {
      if (!m || typeof m !== 'object') continue;
      const demo = m.demo ? TEMPLATE_DEMOS[m.demo] : null;
      if (demo) {
        const saved = assets[demo.file];
        if (saved && saved.url) media.push({ kind: demo.kind, url: saved.url, name: m.name || demo.name });
      } else if (typeof m.url === 'string' && m.url) {
        media.push({ kind: m.kind || 'doc', url: m.url, name: m.name || '' });
      }
    }
    if (media.length) node.media = media;
  }
  if (Array.isArray(spec.children) && spec.children.length) node.children = spec.children.map((c) => toNode(c, prefix, assets));
  return node;
}

/** 内置个人模板（只放「结构 + 提示问题」，创建后随便改） */
export const PERSONAL_TEMPLATES = [
  {
    id: 'book-note',
    icon: '📚',
    name: '读书笔记',
    desc: '书名 / 核心观点 / 摘录 / 行动启发，适合拆书与书摘',
    children: [
      { topic: '书籍信息', children: [{ topic: '书名 / 作者' }, { topic: '为什么读这本书' }] },
      { topic: '一句话总结' },
      { topic: '核心观点', children: [{ topic: '观点 1', children: [{ topic: '论据 / 例子' }] }, { topic: '观点 2' }] },
      { topic: '印象深刻的摘录', children: [{ topic: '原文：…（附页码）' }] },
      { topic: '我的思考 / 反驳' },
      { topic: '行动启发', children: [{ topic: '准备用到哪件事上' }] },
      { topic: '延伸阅读' },
    ],
  },
  {
    id: 'course-note',
    icon: '🎓',
    name: '课程 / 讲座笔记',
    desc: '课程目标 / 章节知识点 / 疑问 / 作业，可挂截图与视频',
    children: [
      { topic: '课程信息', children: [{ topic: '课程 / 讲师 / 日期' }, { topic: '学习目标' }] },
      { topic: '章节 1：…', children: [{ topic: '知识点' }, { topic: '截图 / 素材' }] },
      { topic: '章节 2：…' },
      { topic: '疑问待查' },
      { topic: '练习 / 作业' },
      { topic: '学完后的总结' },
    ],
  },
  {
    id: 'exam-review',
    icon: '📝',
    name: '考试复习计划',
    desc: '考纲 / 知识框架 / 错题 / 复习进度，适合考试与考证',
    children: [
      { topic: '考试信息', children: [{ topic: '考试时间 / 科目' }, { topic: '目标分数' }] },
      { topic: '考纲范围', children: [{ topic: '科目 / 章节 → 重点 / 难点' }] },
      { topic: '知识框架', children: [{ topic: '模块 1', children: [{ topic: '掌握程度' }, { topic: '易错点' }] }] },
      { topic: '错题本', children: [{ topic: '题目 / 错因 / 正确思路' }] },
      { topic: '复习计划', children: [{ topic: '第 1 轮：过一遍' }, { topic: '第 2 轮：刷题查漏' }, { topic: '第 3 轮：冲刺记忆' }] },
    ],
  },
  {
    id: 'skill-roadmap',
    icon: '🧭',
    name: '学习路线 / 技能树',
    desc: '目标 → 阶段 → 资源 → 作品，适合学软件、转行、长期自学',
    children: [
      { topic: '目标', children: [{ topic: '想达到什么水平 / 用来做什么' }] },
      { topic: '阶段 1：基础', children: [{ topic: '要掌握的知识点' }, { topic: '推荐资源（书 / 课 / 教程）' }, { topic: '练习作品' }] },
      { topic: '阶段 2：进阶', children: [{ topic: '知识点 / 资源 / 作品' }] },
      { topic: '阶段 3：实战', children: [{ topic: '项目 / 输出 / 复盘' }] },
      { topic: '卡点与记录' },
    ],
  },
  {
    id: 'weekly-report',
    icon: '🗒',
    name: '周报 / 月报',
    desc: '本周完成 / 进行中 / 问题风险 / 下周计划',
    children: [
      { topic: '本周完成', children: [{ topic: '事项 —— 结果 / 产出链接' }] },
      { topic: '进行中', children: [{ topic: '事项 —— 进度 / 卡点' }] },
      { topic: '问题与风险', children: [{ topic: '问题 —— 需要谁支持' }] },
      { topic: '下周计划', children: [{ topic: '重点 1' }, { topic: '重点 2' }] },
      { topic: '收获与复盘' },
    ],
  },
  {
    id: 'retro',
    icon: '🔁',
    name: '项目复盘',
    desc: '目标 / 结果 / 做得好的 / 待改进 / 下次行动（SOP 化）',
    children: [
      { topic: '背景与目标', children: [{ topic: '原本想达成什么 / 衡量标准' }] },
      { topic: '实际结果', children: [{ topic: '数据 / 结果与预期差距' }] },
      { topic: '做得好的（保持）', children: [{ topic: '为什么有效 / 如何复用' }] },
      { topic: '没做好的（原因）', children: [{ topic: '直接原因 / 根本原因' }] },
      { topic: '下次怎么做', children: [{ topic: '可固化成清单 / SOP 的条目' }] },
    ],
  },
  {
    id: 'meeting',
    icon: '🗣',
    name: '会议纪要',
    desc: '议题 / 结论 / 待办（谁·何时·交付） / 遗留问题',
    children: [
      { topic: '会议信息', children: [{ topic: '时间 / 参与人 / 主题' }] },
      { topic: '议程与讨论', children: [{ topic: '议题 1 —— 要点 / 分歧' }] },
      { topic: '结论 / 决定', children: [{ topic: '决定 —— 依据 / 影响范围' }] },
      { topic: '待办事项', children: [{ topic: '谁 —— 做什么 —— 截止时间' }] },
      { topic: '遗留问题 / 下次议程' },
    ],
  },
  {
    id: 'sop',
    icon: '📋',
    name: 'SOP / 工作清单',
    desc: '适用场景 / 前置准备 / 操作步骤 / 检查项，重复的事照着做',
    children: [
      { topic: '适用范围与目标', children: [{ topic: '什么时候用 / 做到什么算完成' }] },
      { topic: '前置准备', children: [{ topic: '工具 / 文件 / 权限' }] },
      { topic: '操作步骤', children: [{ topic: '步骤 1', children: [{ topic: '要点 / 常见错误' }] }, { topic: '步骤 2' }] },
      { topic: '完成检查清单（Checklist）' },
      { topic: '异常处理', children: [{ topic: '遇到…怎么办' }] },
    ],
  },
  {
    id: 'decision',
    icon: '⚖️',
    name: '决策对比',
    desc: '目标 / 方案优缺点 / 评分 / 最终决定与理由',
    children: [
      { topic: '要决定什么', children: [{ topic: '目标 / 约束条件（预算、时间、底线）' }] },
      { topic: '方案 A', children: [{ topic: '优点' }, { topic: '缺点' }, { topic: '成本 / 风险' }] },
      { topic: '方案 B', children: [{ topic: '优点' }, { topic: '缺点' }, { topic: '成本 / 风险' }] },
      { topic: '评分对比', children: [{ topic: '维度 → 权重 → 得分' }] },
      { topic: '决定与理由', children: [{ topic: '最终选哪个 / 什么情况下推翻' }] },
    ],
  },
  {
    id: 'travel',
    icon: '✈️',
    name: '旅行规划',
    desc: '行程 / 交通住宿 / 预算 / 行李清单 / 回顾',
    children: [
      { topic: '行程概览', children: [{ topic: '目的地 / 天数 / 同行人 / 预算' }] },
      { topic: '每日行程', children: [{ topic: 'Day 1', children: [{ topic: '景点 / 交通 / 餐饮' }] }] },
      { topic: '交通与住宿', children: [{ topic: '机票 / 火车 / 酒店预订信息' }] },
      { topic: '行前清单', children: [{ topic: '证件 / 衣物 / 药品 / 装备' }] },
      { topic: '花费记录' },
      { topic: '回来后的回顾 / 照片' },
    ],
  },
  {
    id: 'home-project',
    icon: '🏠',
    name: '装修 / 采购 / 生活项目',
    desc: '需求 / 预算 / 清单 / 对比 / 进度 / 保修，装修、搬家、大件采购都能用',
    children: [
      { topic: '需求与约束', children: [{ topic: '想要什么 / 预算 / 截止时间' }] },
      { topic: '清单与费用', children: [{ topic: '项目 —— 数量 / 预算 / 实际花费 / 购买链接' }] },
      { topic: '方案 / 商家对比', children: [{ topic: '商家 A / B 报价、优缺点' }] },
      { topic: '进度与联系人', children: [{ topic: '阶段 —— 负责人 / 电话 / 完成日期' }] },
      { topic: '合同 / 保修 / 售后', children: [{ topic: '合同与发票存放位置 / 保修期' }] },
      { topic: '踩坑记录' },
    ],
  },
  {
    id: 'year-goals',
    icon: '🎯',
    name: '年度目标 / 计划',
    desc: '愿景 / 年度目标 / 季度拆解 / 每月行动 / 复盘',
    children: [
      { topic: '我的愿景（3 年后）' },
      { topic: '年度目标', children: [{ topic: '目标 1 —— 衡量标准 / 截止日期' }, { topic: '目标 2' }] },
      { topic: '季度拆解', children: [{ topic: 'Q1 关键任务' }, { topic: 'Q2' }, { topic: 'Q3' }, { topic: 'Q4' }] },
      { topic: '每月行动 / 复盘', children: [{ topic: '1 月：做了什么 / 卡在哪里 / 下月调整' }] },
      { topic: '年度总结' },
    ],
  },
  // ---- 以下三个模板不只是纯文字结构：自带真实「视频 / 音频 / Markdown 文档」示例资源（可右键或拖自己的文件替换）----
  {
    id: 'video-note',
    icon: '🎬',
    name: '视频学习笔记',
    desc: '围绕一段视频做笔记：视频素材 + 时间轴要点 + 关键画面 + MD 摘要（自带示例视频，可直接播放）',
    children: [
      {
        topic: '视频素材（示例视频 · 右键可替换）',
        media: [{ demo: 'video' }],
        note: '单击节点里的视频直接播放；Shift+单击在资料窗口播放；右键可打开所在位置 / 用系统默认程序打开。把自己的视频文件拖到节点上即可替换示例。',
        children: [
          { topic: '视频信息：标题 / 来源 / 时长 / 作者' },
          { topic: '时间轴笔记', children: [{ topic: '00:00 开场 —— 主题是什么' }, { topic: '00:00 重点 1 —— 复述 + 我的理解' }, { topic: '00:00 重点 2' }] },
        ],
      },
      { topic: '关键画面 / 截图', note: '把视频截图拖到节点上，或 Ctrl+V 粘贴图片；Shift+单击图片可在资料窗口看大图。' },
      { topic: '配套文档（示例 Markdown · 可替换）', media: [{ demo: 'md' }], note: '单击文档卡片在资料窗口阅读 Markdown / TXT / PDF / Word；右键用系统默认程序打开。' },
      { topic: '一句话总结' },
      { topic: '疑问与待查' },
      { topic: '行动 / 用在哪里' },
    ],
  },
  {
    id: 'audio-note',
    icon: '🎧',
    name: '音频课程 / 播客笔记',
    desc: '听课程、播客、录音时用：音频素材 + 分段笔记 + 文字稿 MD + 行动清单（自带示例音频，可直接播放）',
    children: [
      {
        topic: '音频素材（示例音频 · 右键可替换）',
        media: [{ demo: 'audio' }],
        note: '单击节点里的音频卡片播放；Shift+单击在资料窗口播放。把自己的 mp3 / wav / m4a / 录音等文件拖到节点上即可替换示例。',
        children: [
          { topic: '音频信息：节目 / 讲师 / 时长 / 期数' },
          { topic: '音频分段', children: [{ topic: '00:00 开场 / 本期主题' }, { topic: '00:00 核心观点' }, { topic: '00:00 例子 / 故事' }] },
        ],
      },
      { topic: '金句摘录' },
      { topic: '文字稿 / 讲义（示例 Markdown）', media: [{ demo: 'md' }], note: '把音频的文字稿、讲义或自己转写的 Markdown / TXT / PDF 文档挂在这里，单击即可在资料窗口阅读。' },
      { topic: '我的思考 / 反驳' },
      { topic: '行动清单（听完做什么）' },
    ],
  },
  {
    id: 'doc-reading',
    icon: '📖',
    name: '文档精读（MD / PDF）',
    desc: '精读 Markdown / TXT / PDF / Word：原文文档 + 摘录 + 结构脉络 + 延伸视频 / 音频资源（自带示例文档）',
    children: [
      { topic: '原文文档（示例 Markdown · 可替换）', media: [{ demo: 'md' }], note: '单击在资料窗口阅读；右键用系统默认程序打开；可替换为 Markdown / TXT / PDF / Word 文档。' },
      { topic: '文档信息：标题 / 作者 / 出处 / 为什么读' },
      { topic: '核心论点' },
      { topic: '结构脉络', children: [{ topic: '第一部分 —— 讲了什么' }, { topic: '第二部分' }] },
      { topic: '摘录（原文 + 页码 / 位置）' },
      {
        topic: '关联资源：图文 / 视频 / 音频',
        note: '把相关的图片、视频、音频拖到这一支的节点上，单击即可在资料窗口查看 / 播放。',
        children: [
          { topic: '延伸视频（示例视频 · 可替换）', media: [{ demo: 'video' }], note: '示例视频，可直接播放；换成你手头的讲解视频。' },
          { topic: '延伸音频（示例音频 · 可替换）', media: [{ demo: 'audio' }], note: '示例音频，可直接播放；换成访谈 / 播客片段。' },
        ],
      },
      { topic: '我的评价与待验证' },
    ],
  },
];

/** 模板名（唯一 id）→ 模板 */
export function findTemplate(id) {
  return PERSONAL_TEMPLATES.find((t) => t.id === id) || null;
}

// ---------------- 自定义模板：克隆节点（全部换新 ID）与链接重映射 ----------------
/** 深拷贝 { nodeData, direction... }，并给每个节点分配全新 ID；返回 { data, idMap: Map<oldId,newId> } */
export function cloneTemplateData(data) {
  const raw = JSON.parse(JSON.stringify(data || {}));
  const idMap = new Map();
  const walk = (n) => {
    if (!n || typeof n !== 'object') return;
    if (n.id !== undefined && n.id !== null && n.id !== '') {
      const oldId = String(n.id);
      const nextId = rid('tpl');
      n.id = nextId;
      idMap.set(oldId, nextId);
    }
    if (Array.isArray(n.children)) for (const c of n.children) walk(c);
  };
  if (raw.nodeData) walk(raw.nodeData);
  else if (raw.id !== undefined) walk(raw);
  return { data: raw, idMap };
}

/** 重映射模板里的链接：源节点 ID 与「指向同一文件内的节点」都换成新 ID；外部链接保持原样 */
export function remapTemplateLinks(links, idMap, oldMapId, newMapId) {
  const out = {};
  for (const [from, arr] of Object.entries(links || {})) {
    if (!Array.isArray(arr)) continue;
    const newFrom = idMap?.get?.(String(from)) || from;
    const list = [];
    for (const l of arr) {
      if (!l || typeof l !== 'object') continue;
      if (l.url) { list.push({ ...l }); continue; }
      const to = String(l.to || '');
      const sep = to.indexOf(':');
      if (sep <= 0) continue;
      const tMap = to.slice(0, sep);
      const tNode = to.slice(sep + 1);
      if (oldMapId && tMap === String(oldMapId) && idMap?.has?.(tNode)) {
        list.push({ ...l, to: `${newMapId}:${idMap.get(tNode)}` });
      } else {
        list.push({ ...l });
      }
    }
    if (list.length) out[newFrom] = list;
  }
  return out;
}

/** 保存为模板前清理：去掉图片 / 视频 / 文档附件（资源随图存放，模板不带资源，避免模板体积过大且新图引用不到）与学习进度（新图重新计时） */
export function stripTemplateData(data) {
  const raw = JSON.parse(JSON.stringify(data || {}));
  const walk = (n) => {
    if (!n || typeof n !== 'object') return;
    delete n.image;
    delete n.media;
    delete n.study;
    if (Array.isArray(n.children)) for (const c of n.children) walk(c);
  };
  if (raw.nodeData) walk(raw.nodeData);
  return raw;
}

/** 自定义模板文件格式说明（供界面/文档使用） */
export const TEMPLATE_FORMAT = {
  type: 'weave-template',
  version: 1,
  ext: '.weavetpl.json',
  dir: '.templates',
};
