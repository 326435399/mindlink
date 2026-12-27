// 个人场景内置模板：纯数据 + 纯函数（浏览器与 node 单测共用）
// 每个模板是一棵树（topic / children），buildTemplateData 生成 MindElixir 的 data 结构（每次新 id，避免冲突）
import { normalizePriority, normalizeIconTags } from './badge-logic.js';

let idSeq = 0;
function rid(prefix = 'n') {
  idSeq += 1;
  return `${prefix}${Date.now().toString(36)}${idSeq.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

// 内置模板可挂「示例资源」（真实视频）：新建图谱时先把示例上传成 vault 资源再填进节点 media，
// 让模板不只是 XMind 式的纯文字树，创建后就能直接播放示例视频（可随时右键 / 拖自己的视频替换）。
export const TEMPLATE_DEMOS = {
  video: { file: 'guide-video.mp4', mime: 'video/mp4', kind: 'video', name: '示例视频.mp4' },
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
  const root = toNode({
    topic: tpl.root || tpl.name,
    note: tpl.rootNote,
    tags: tpl.rootTags,
    aliases: tpl.rootAliases,
    priority: tpl.priority,
    iconTags: tpl.iconTags,
    children: tpl.children || [],
  }, 'tpl', assets);
  return { nodeData: root, direction: 1 };
}

/** 模板里可写的节点增强字段（标签 / 别名 / 重要程度 / 图示标签）—— 新建后直接带徽章，展示搜索 tag: / 悬停预览 / 标签整理 */
function cleanTextList(raw, max = 12) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    const s = String(typeof item === 'string' ? item : item?.text || '').trim().replace(/^#+/, '').replace(/\s+/g, ' ').slice(0, 40);
    if (!s) continue;
    const key = s.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(s);
    if (out.length >= max) break;
  }
  return out;
}

function toNode(spec, prefix, assets = {}) {
  const node = { id: rid(prefix), topic: spec.topic };
  if (spec.note) node.note = spec.note;
  const tags = cleanTextList(spec.tags);
  if (tags.length) node.tags = tags;
  const aliases = cleanTextList(spec.aliases, 6);
  if (aliases.length) node.aliases = aliases;
  const priority = normalizePriority(spec.priority);
  if (priority) node.priority = priority;
  const iconTags = normalizeIconTags(spec.iconTags);
  if (iconTags.length) node.iconTags = iconTags;
  if (Array.isArray(spec.media) && spec.media.length) {
    const media = [];
    for (const m of spec.media) {
      if (!m || typeof m !== 'object') continue;
      const demo = m.demo ? TEMPLATE_DEMOS[m.demo] : null;
      if (demo) {
        const saved = assets[demo.file];
        if (saved && saved.url) {
          const item = { kind: demo.kind, url: saved.url, name: m.name || demo.name };
          // 视频片段子节点：同一份示例视频 + clip 区间（只播这一段，不复制视频）
          if (m.clip && typeof m.clip === 'object') {
            const start = Number(m.clip.start);
            const end = Number(m.clip.end);
            if (Number.isFinite(start) && Number.isFinite(end) && start >= 0 && end > start) {
              item.clip = { start: Math.round(start * 100) / 100, end: Math.round(end * 100) / 100 };
            }
          }
          media.push(item);
        }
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
    desc: '书名 / 核心观点 / 摘录 / 行动启发，带重要程度、图示标签与「读书」标签（可用 tag:读书 搜索）',
    rootTags: ['读书'],
    rootAliases: ['拆书', '书摘'],
    children: [
      { topic: '书籍信息', children: [{ topic: '书名 / 作者' }, { topic: '为什么读这本书' }] },
      { topic: '一句话总结', priority: 5, iconTags: ['star'], note: '整本书压成一句话：写不出说明还没读透。最常回看的节点可右键「收藏到全局收藏」。' },
      { topic: '核心观点', priority: 5, iconTags: ['star'], children: [{ topic: '观点 1', children: [{ topic: '论据 / 例子' }] }, { topic: '观点 2' }] },
      { topic: '印象深刻的摘录', priority: 4, iconTags: ['hot'], children: [{ topic: '原文：…（附页码）' }] },
      { topic: '我的思考 / 反驳', iconTags: ['idea'], note: '不同意的地方点节点徽章标「疑问」，回头集中查。' },
      { topic: '行动启发', priority: 4, iconTags: ['idea'], children: [{ topic: '准备用到哪件事上' }] },
      { topic: '延伸阅读', priority: 2 },
    ],
  },
  {
    id: 'course-note',
    icon: '🎓',
    name: '课程 / 讲座笔记',
    desc: '课程目标 / 章节知识点 / 疑问 / 作业，可挂截图与视频，带标签与练习 / 总结节点',
    rootTags: ['课程'],
    children: [
      { topic: '课程信息', children: [{ topic: '课程 / 讲师 / 日期' }, { topic: '学习目标' }] },
      { topic: '章节 1：…', priority: 5, iconTags: ['star'], children: [{ topic: '知识点' }, { topic: '截图 / 素材' }] },
      { topic: '章节 2：…' },
      { topic: '疑问待查', priority: 4, iconTags: ['ask'], note: '把没听懂的问题记下来，解决后改成结论或删掉。' },
      { topic: '练习 / 作业', priority: 4 },
      { topic: '学完后的总结', iconTags: ['idea'] },
    ],
  },
  {
    id: 'exam-review',
    icon: '📝',
    name: '考试复习计划',
    desc: '考纲 / 知识框架 / 错题 / 复习进度；节点可打学习进度（艾宾浩斯提醒复习）与易错标记',
    rootTags: ['考试', '复习'],
    children: [
      { topic: '考试信息', children: [{ topic: '考试时间 / 科目' }, { topic: '目标分数' }] },
      { topic: '考纲范围', priority: 3, children: [{ topic: '科目 / 章节 → 重点 / 难点' }] },
      { topic: '知识框架', priority: 5, iconTags: ['star'], children: [{ topic: '模块 1', children: [{ topic: '掌握程度' }, { topic: '易错点' }] }] },
      { topic: '错题本', priority: 4, iconTags: ['warn'], note: '右键节点可在「图示标签」里点学习进度图标，按艾宾浩斯间隔提醒复习（到期图标会变棕）。', children: [{ topic: '题目 / 错因 / 正确思路' }] },
      { topic: '复习计划', priority: 4, children: [{ topic: '第 1 轮：过一遍' }, { topic: '第 2 轮：刷题查漏' }, { topic: '第 3 轮：冲刺记忆' }] },
    ],
  },
  {
    id: 'skill-roadmap',
    icon: '🧭',
    name: '学习路线 / 技能树',
    desc: '目标 → 阶段 → 资源 → 作品，适合学软件、转行、长期自学；阶段带重要程度，卡点标「疑问 / 易错」',
    rootTags: ['学习路线'],
    children: [
      { topic: '目标', priority: 5, iconTags: ['star'], children: [{ topic: '想达到什么水平 / 用来做什么' }] },
      { topic: '阶段 1：基础', priority: 4, iconTags: ['hot'], children: [{ topic: '要掌握的知识点' }, { topic: '推荐资源（书 / 课 / 教程）' }, { topic: '练习作品' }] },
      { topic: '阶段 2：进阶', priority: 4, children: [{ topic: '知识点 / 资源 / 作品' }] },
      { topic: '阶段 3：实战', priority: 4, children: [{ topic: '项目 / 输出 / 复盘' }] },
      { topic: '卡点与记录', iconTags: ['warn', 'ask'], note: '每个卡点单独记一条；解决后写成结论，下次直接查。' },
    ],
  },
  {
    id: 'weekly-report',
    icon: '🗒',
    name: '周报 / 月报',
    desc: '本周完成 / 进行中 / 问题风险 / 下周计划；问题标「易错」，重点带重要程度',
    rootTags: ['周报'],
    children: [
      { topic: '本周完成', priority: 5, children: [{ topic: '事项 —— 结果 / 产出链接' }] },
      { topic: '进行中', children: [{ topic: '事项 —— 进度 / 卡点' }] },
      { topic: '问题与风险', priority: 4, iconTags: ['warn'], children: [{ topic: '问题 —— 需要谁支持' }] },
      { topic: '下周计划', priority: 4, iconTags: ['star'], children: [{ topic: '重点 1' }, { topic: '重点 2' }] },
      { topic: '收获与复盘', iconTags: ['idea'] },
    ],
  },
  {
    id: 'retro',
    icon: '🔁',
    name: '项目复盘',
    desc: '目标 / 结果 / 做得好的 / 待改进 / 下次行动（SOP 化）；好的标「常看」，没做好的标「易错」',
    rootTags: ['复盘'],
    children: [
      { topic: '背景与目标', children: [{ topic: '原本想达成什么 / 衡量标准' }] },
      { topic: '实际结果', priority: 4, children: [{ topic: '数据 / 结果与预期差距' }] },
      { topic: '做得好的（保持）', priority: 4, iconTags: ['star'], children: [{ topic: '为什么有效 / 如何复用' }] },
      { topic: '没做好的（原因）', priority: 4, iconTags: ['warn'], children: [{ topic: '直接原因 / 根本原因' }] },
      { topic: '下次怎么做', priority: 5, iconTags: ['idea'], children: [{ topic: '可固化成清单 / SOP 的条目' }] },
    ],
  },
  {
    id: 'meeting',
    icon: '🗣',
    name: '会议纪要',
    desc: '议题 / 结论 / 待办（谁·何时·交付） / 遗留问题；结论与待办带重要程度，遗留问题标「疑问」',
    rootTags: ['会议'],
    children: [
      { topic: '会议信息', children: [{ topic: '时间 / 参与人 / 主题' }] },
      { topic: '议程与讨论', children: [{ topic: '议题 1 —— 要点 / 分歧' }] },
      { topic: '结论 / 决定', priority: 5, iconTags: ['star'], children: [{ topic: '决定 —— 依据 / 影响范围' }] },
      { topic: '待办事项', priority: 4, children: [{ topic: '谁 —— 做什么 —— 截止时间' }] },
      { topic: '遗留问题 / 下次议程', iconTags: ['ask'] },
    ],
  },
  {
    id: 'sop',
    icon: '📋',
    name: 'SOP / 工作清单',
    desc: '适用场景 / 前置准备 / 操作步骤 / 检查项，重复的事照着做；步骤带重要程度，异常标「易错 / 疑问」',
    rootTags: ['SOP'],
    children: [
      { topic: '适用范围与目标', children: [{ topic: '什么时候用 / 做到什么算完成' }] },
      { topic: '前置准备', children: [{ topic: '工具 / 文件 / 权限' }] },
      { topic: '操作步骤', priority: 5, iconTags: ['hot'], children: [{ topic: '步骤 1', children: [{ topic: '要点 / 常见错误' }] }, { topic: '步骤 2' }] },
      { topic: '完成检查清单（Checklist）', priority: 4 },
      { topic: '异常处理', iconTags: ['warn', 'ask'], children: [{ topic: '遇到…怎么办' }] },
    ],
  },
  {
    id: 'decision',
    icon: '⚖️',
    name: '决策对比',
    desc: '目标 / 方案优缺点 / 评分 / 最终决定与理由；最终决定标「核心 + 常看」',
    rootTags: ['决策'],
    children: [
      { topic: '要决定什么', priority: 4, children: [{ topic: '目标 / 约束条件（预算、时间、底线）' }] },
      { topic: '方案 A', children: [{ topic: '优点' }, { topic: '缺点' }, { topic: '成本 / 风险' }] },
      { topic: '方案 B', children: [{ topic: '优点' }, { topic: '缺点' }, { topic: '成本 / 风险' }] },
      { topic: '评分对比', priority: 3, children: [{ topic: '维度 → 权重 → 得分' }] },
      { topic: '决定与理由', priority: 5, iconTags: ['star'], children: [{ topic: '最终选哪个 / 什么情况下推翻' }] },
    ],
  },
  {
    id: 'travel',
    icon: '✈️',
    name: '旅行规划',
    desc: '行程 / 交通住宿 / 预算 / 行李清单 / 回顾；预订与行前清单带重要程度',
    rootTags: ['旅行'],
    children: [
      { topic: '行程概览', priority: 4, children: [{ topic: '目的地 / 天数 / 同行人 / 预算' }] },
      { topic: '每日行程', children: [{ topic: 'Day 1', children: [{ topic: '景点 / 交通 / 餐饮' }] }] },
      { topic: '交通与住宿', priority: 5, iconTags: ['hot'], children: [{ topic: '机票 / 火车 / 酒店预订信息' }] },
      { topic: '行前清单', priority: 4, children: [{ topic: '证件 / 衣物 / 药品 / 装备' }] },
      { topic: '花费记录', priority: 3 },
      { topic: '回来后的回顾 / 照片', iconTags: ['star'] },
    ],
  },
  {
    id: 'home-project',
    icon: '🏠',
    name: '装修 / 采购 / 生活项目',
    desc: '需求 / 预算 / 清单 / 对比 / 进度 / 保修，装修、搬家、大件采购都能用；踩坑标「易错」',
    rootTags: ['装修', '采购'],
    children: [
      { topic: '需求与约束', children: [{ topic: '想要什么 / 预算 / 截止时间' }] },
      { topic: '清单与费用', priority: 5, iconTags: ['hot'], children: [{ topic: '项目 —— 数量 / 预算 / 实际花费 / 购买链接' }] },
      { topic: '方案 / 商家对比', children: [{ topic: '商家 A / B 报价、优缺点' }] },
      { topic: '进度与联系人', priority: 4, children: [{ topic: '阶段 —— 负责人 / 电话 / 完成日期' }] },
      { topic: '合同 / 保修 / 售后', priority: 4, children: [{ topic: '合同与发票存放位置 / 保修期' }] },
      { topic: '踩坑记录', iconTags: ['warn'], note: '装修 / 采购踩过的坑记在这里，下次直接避雷。' },
    ],
  },
  {
    id: 'year-goals',
    icon: '🎯',
    name: '年度目标 / 计划',
    desc: '愿景 / 年度目标 / 季度拆解 / 每月行动 / 复盘；目标标「核心 + 常看」',
    rootTags: ['年度计划'],
    children: [
      { topic: '我的愿景（3 年后）', iconTags: ['star'] },
      { topic: '年度目标', priority: 5, iconTags: ['star'], children: [{ topic: '目标 1 —— 衡量标准 / 截止日期' }, { topic: '目标 2' }] },
      { topic: '季度拆解', priority: 4, children: [{ topic: 'Q1 关键任务' }, { topic: 'Q2' }, { topic: 'Q3' }, { topic: 'Q4' }] },
      { topic: '每月行动 / 复盘', priority: 4, iconTags: ['idea'], children: [{ topic: '1 月：做了什么 / 卡在哪里 / 下月调整' }] },
      { topic: '年度总结' },
    ],
  },
  // ---- 唯一带示例资源的媒体模板：把示例视频拆成 0–1 秒 / 1–2 秒两个片段子节点，分别写视频感受 ----
  {
    id: 'video-note',
    icon: '🎬',
    name: '视频学习笔记',
    desc: '把视频拆成小片段做笔记：示例视频 0–1 秒 / 1–2 秒两个片段子节点，分别写视频感受（自带示例视频，可直接播放；带「视频笔记」标签）',
    rootTags: ['视频笔记'],
    children: [
      {
        topic: '示例视频（右键可替换 · 可继续拆分片段）',
        priority: 4,
        iconTags: ['star'],
        media: [{ demo: 'video' }],
        note: '单击节点里的视频直接播放；Shift+单击在资料窗口播放。用视频工具条的「设起点」「设终点」可把任意区间存成片段子节点——下面两个子节点就是同一段示例视频切出来的 0–1 秒和 1–2 秒片段（共用一份原视频，只播各自区间）。把自己的视频拖到本节点即可替换示例。',
        children: [
          {
            topic: '片段 1（0:00–0:01）',
            media: [{ demo: 'video', clip: { start: 0, end: 1 } }],
            note: '片段子节点：只播放原视频的 0:00–0:01 这一段（不复制视频）。选中它还能继续「设起点」「设终点」切出更小的孙片段。',
            children: [
              { topic: '视频感受：0–1 秒 —— 画面 / 声音 / 节奏给我的第一感觉，哪个细节最值得记下来？' },
            ],
          },
          {
            topic: '片段 2（0:01–0:02）',
            media: [{ demo: 'video', clip: { start: 1, end: 2 } }],
            note: '片段子节点：只播放原视频的 0:01–0:02 这一段（和上一段共用同一个示例视频）。把右栏「备注」或下面的子节点换成你自己的这一段的感受。',
            children: [
              { topic: '视频感受：1–2 秒 —— 和上一段相比变了什么？我想到了什么 / 准备用在哪里？' },
            ],
          },
        ],
      },
      { topic: '一句话总结', priority: 5, iconTags: ['star'] },
      { topic: '疑问与待查', iconTags: ['ask'] },
      { topic: '行动 / 用在哪里', iconTags: ['idea'] },
    ],
  },
  // ---- 展示新能力：标签 / 重要程度 / 图示标签 / 别名 + 提示「复制引用、内链悬停预览、全局收藏、tag: 搜索」 ----
  {
    id: 'deep-reading',
    icon: '📖',
    name: '精读笔记（文章 / 网页 / 论文）',
    desc: '出处与链接 / 核心问题 / 论点与证据 / 批注 / 待查 / 延伸关联；自带「精读」「待查」标签与重要程度、图示标签，演示 tag: 搜索、悬停预览、复制引用与全局收藏',
    rootTags: ['精读'],
    rootAliases: ['精读笔记', '文献笔记'],
    children: [
      {
        topic: '出处与链接',
        priority: 4,
        iconTags: ['hot'],
        note: '贴好原文链接后，选中本节点右键「复制引用（标题 · 文件名）」可直接引用到聊天 / 周报里；右键「复制链接地址」得到 Weave 内链，粘贴到别的节点会自动变成行内链接。',
        children: [{ topic: '标题 / 作者 / 来源' }, { topic: '原文链接' }, { topic: '发表时间 / 阅读日期' }],
      },
      {
        topic: '核心问题',
        priority: 5,
        iconTags: ['star'],
        note: '作者想解决什么问题？写在下面两个子节点里。',
        children: [{ topic: '这篇文章想回答的问题' }, { topic: '为什么值得读（和我有什么关系）' }],
      },
      {
        topic: '主要论点与证据',
        priority: 4,
        children: [
          { topic: '论点 1', priority: 4, children: [{ topic: '证据 / 例子' }, { topic: '我的判断（成立 / 存疑）' }] },
          { topic: '论点 2' },
        ],
      },
      {
        topic: '关键概念',
        tags: ['概念'],
        note: '概念名可以单独拆成知识图谱文件，再用「复制链接地址」互相链接：鼠标悬停在链接上约 0.5 秒会弹出目标节点预览卡（标题 / 所在文件 / 备注摘录 / 首图 / 标签）。',
        children: [{ topic: '概念 —— 定义 / 我的理解' }],
      },
      {
        topic: '我的批注 / 反驳',
        iconTags: ['idea'],
        children: [{ topic: '认同的地方' }, { topic: '存疑 / 想反驳的地方' }],
      },
      { topic: '待查与疑问', priority: 3, iconTags: ['ask'], tags: ['待查'], note: '按 Ctrl+K 搜「tag:待查」可跨文件找出所有还没解决的问题；解决后删掉标签即可。' },
      { topic: '金句摘抄', iconTags: ['hot'], children: [{ topic: '原文：…（页码 / 段落）' }] },
      { topic: '延伸阅读与关联', iconTags: ['star'], children: [{ topic: '相关笔记 / 概念（在另一个窗口选中目标节点后，右侧面板一键建立双向链接）' }] },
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
