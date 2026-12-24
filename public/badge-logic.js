// 节点「图示标签」纯逻辑（浏览器与 node:test 共用）
// - 学习进度：按艾宾浩斯遗忘曲线间隔复习；到点自动变为「已遗忘」，复习（点击）后回到已学习并进入下一阶段
// - 重要程度：1–5 档（小人举牌图标）
// - 通用图标标签：可多选（火苗 / 感叹号 / 问号 / 灯泡 / 星星）
// 图标资源由 design/icons/build_icons.py 用本机 Blender 渲染，输出在 public/icons/。

export const DAY_MS = 24 * 60 * 60 * 1000;
export const HOUR_MS = 60 * 60 * 1000;
export const MINUTE_MS = 60 * 1000;

// 艾宾浩斯复习间隔（天）：刚打上标签（阶段 0）→ 1 天后第一次提醒；每次复习后进入下一档、间隔拉长
export const STUDY_INTERVALS_DAYS = [1, 2, 4, 7, 15, 30];
export const STUDY_MAX_STAGE = STUDY_INTERVALS_DAYS.length - 1;

export const STUDY_ICON = {
  learned: '/static/icons/study-learned.png',
  forgot: '/static/icons/study-forgot.png',
};

export const PRIORITIES = [
  { level: 1, label: '可忽略', sign: '忽略', desc: '可忽略：先放一边，没空可以不看', color: '#A7B3AC', deep: '#56655D', icon: '/static/icons/priority-1.png' },
  { level: 2, label: '不重要', sign: '不重要', desc: '不重要：知道有这回事就行', color: '#6FB0BE', deep: '#2F6270', icon: '/static/icons/priority-2.png' },
  { level: 3, label: '一般', sign: '一般', desc: '一般：正常了解 / 掌握', color: '#5C90DC', deep: '#2C559B', icon: '/static/icons/priority-3.png' },
  { level: 4, label: '重要', sign: '重要', desc: '重要：要花时间学扎实', color: '#F09B45', deep: '#9A5616', icon: '/static/icons/priority-4.png' },
  { level: 5, label: '核心', sign: '核心', desc: '核心：必须吃透、反复用', color: '#E2585E', deep: '#8E2A30', icon: '/static/icons/priority-5.png' },
];

export const ICON_TAGS = [
  { key: 'hot', label: '高频', desc: '高频出现 / 常用', icon: '/static/icons/tag-hot.png' },
  { key: 'warn', label: '易错', desc: '容易踩坑 / 易错', icon: '/static/icons/tag-warn.png' },
  { key: 'ask', label: '疑问', desc: '还没弄懂，待解决', icon: '/static/icons/tag-ask.png' },
  { key: 'idea', label: '灵感', desc: '灵感 / 想法', icon: '/static/icons/tag-idea.png' },
  { key: 'star', label: '常看', desc: '值得反复看 / 收藏', icon: '/static/icons/tag-star.png' },
];

export const ICON_TAG_KEYS = ICON_TAGS.map((t) => t.key);
export const MAX_ICON_TAGS = 8;

export function priorityInfo(level) {
  return PRIORITIES.find((p) => p.level === Number(level)) || null;
}

export function iconTagInfo(key) {
  return ICON_TAGS.find((t) => t.key === key) || null;
}

/** 规范化学习进度：{ at: 上次学习/复习时间戳 ms, stage: 阶段 0..5 }；无效返回 null */
export function normalizeStudy(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const at = Number(raw.at);
  if (!Number.isFinite(at) || at <= 0) return null;
  let stage = Math.floor(Number(raw.stage));
  if (!Number.isFinite(stage)) stage = 0;
  stage = Math.min(Math.max(stage, 0), STUDY_MAX_STAGE);
  return { at: Math.round(at), stage };
}

export function normalizePriority(v) {
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= 5 ? n : null;
}

export function normalizeIconTags(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const raw of list) {
    const k = String(raw ?? '');
    if (ICON_TAG_KEYS.includes(k) && !out.includes(k)) out.push(k);
    if (out.length >= MAX_ICON_TAGS) break;
  }
  return out;
}

/** 打上学习进度（第一次学习）：阶段 0 → 1 天后提醒 */
export function startStudy(now) {
  return { at: Math.round(Number(now) || Date.now()), stage: 0 };
}

/** 复习一次：从现在重新计时，并进入下一阶段（间隔更长；到顶后保持 30 天） */
export function reviewStudy(study, now) {
  const cur = normalizeStudy(study);
  const stage = cur ? Math.min(cur.stage + 1, STUDY_MAX_STAGE) : 0;
  return { at: Math.round(Number(now) || Date.now()), stage };
}

/**
 * 计算当前学习状态（随时间自动从「已学习」变「已遗忘」）：
 * forgotten=true 表示已过本次复习点 → 图标显示为遗忘（该复习了）；
 * 点击复习后 study.at 重置为现在，forgotten=false，并进入下一阶段。
 */
export function studyState(study, now = Date.now()) {
  const s = normalizeStudy(study);
  if (!s) return null;
  const intervalDays = STUDY_INTERVALS_DAYS[s.stage];
  const intervalMs = intervalDays * DAY_MS;
  const dueAt = s.at + intervalMs;
  const forgotten = now >= dueAt;
  return {
    stage: s.stage,
    stageNo: s.stage + 1,
    stageCount: STUDY_INTERVALS_DAYS.length,
    intervalDays,
    dueAt,
    learnedAt: s.at,
    forgotten,
    elapsedMs: Math.max(0, now - s.at),
    remainMs: Math.max(0, dueAt - now),
    overdueMs: Math.max(0, now - dueAt),
  };
}

export function formatDuration(ms) {
  const m = Math.max(0, Number(ms) || 0);
  const min = Math.floor(m / MINUTE_MS);
  if (min < 1) return '不到 1 分钟';
  if (min < 60) return `${min} 分钟`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr} 小时`;
  const d = Math.floor(hr / 24);
  const h = hr % 24;
  if (d < 10 && h > 0) return `${d} 天 ${h} 小时`;
  return `${d} 天`;
}

/** 节点徽章 hover 提示（学习进度） */
export function studyBadgeTitle(study, now = Date.now()) {
  const st = studyState(study, now);
  if (!st) return '';
  if (st.forgotten) {
    return `学习进度：已遗忘 😴 该复习了！\n上次学习：${formatDuration(st.elapsedMs)}前 · 已过第 ${st.stageNo}/${st.stageCount} 个复习点（${st.intervalDays} 天）\n点一下图标 = 已复习（重新计时并进入下一阶段）`;
  }
  return `学习进度：已学习 🌱 第 ${st.stageNo}/${st.stageCount} 阶段（${st.intervalDays} 天复习点）\n下次提醒：${formatDuration(st.remainMs)}后（${new Date(st.dueAt).toLocaleString('zh-CN', { hour12: false })}）\n点一下图标：查看 / 提前复习 / 移除`;
}

/** 节点面板里的简短状态文案 */
export function studyPanelText(study, now = Date.now()) {
  const st = studyState(study, now);
  if (!st) return '';
  if (st.forgotten) return `已遗忘 · 该复习了（上次学习 ${formatDuration(st.elapsedMs)}前，已过 ${st.intervalDays} 天复习点）`;
  return `已学习 · 第 ${st.stageNo}/${st.stageCount} 阶段：${st.intervalDays} 天后复习（还剩 ${formatDuration(st.remainMs)}）`;
}

/** 复习后的 toast 文案 */
export function reviewToast(study, now = Date.now()) {
  const st = studyState(study, now);
  if (!st) return '';
  return `已复习 ✓ 下次提醒：${st.intervalDays} 天后（第 ${st.stageNo}/${st.stageCount} 阶段）`;
}

/** 打上学习进度时的 toast 文案 */
export function startToast(study) {
  const st = studyState(study);
  if (!st) return '';
  return `已打上学习进度 🌱 第一次复习：${st.intervalDays} 天后；到时会自动变成「遗忘」图标提醒你`;
}
