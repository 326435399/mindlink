import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Vault } from '../server/vault.js';
import {
  DAY_MS,
  STUDY_INTERVALS_DAYS,
  STUDY_MAX_STAGE,
  PRIORITIES,
  ICON_TAGS,
  normalizeStudy,
  normalizePriority,
  normalizeIconTags,
  startStudy,
  reviewStudy,
  studyState,
  formatDuration,
  studyBadgeTitle,
  studyPanelText,
  reviewToast,
  startToast,
} from '../public/badge-logic.js';

const T0 = 1_800_000_000_000;

test('学习进度：按艾宾浩斯间隔 1/2/4/7/15/30 天到点自动变遗忘，复习后回到已学并进入下一阶段', () => {
  assert.deepEqual(STUDY_INTERVALS_DAYS, [1, 2, 4, 7, 15, 30]);
  const st0 = startStudy(T0);
  assert.deepEqual(st0, { at: T0, stage: 0 });
  // 刚打上：已学习，还剩 1 天
  let st = studyState(st0, T0 + 3600_000);
  assert.equal(st.forgotten, false);
  assert.equal(st.stage, 0);
  assert.equal(st.intervalDays, 1);
  assert.equal(st.stageNo, 1);
  assert.ok(Math.abs(st.remainMs - (DAY_MS - 3600_000)) < 1000);
  // 差 1ms 没到点：仍已学习；到点：遗忘
  assert.equal(studyState(st0, T0 + DAY_MS - 1).forgotten, false);
  assert.equal(studyState(st0, T0 + DAY_MS).forgotten, true);
  assert.ok(studyState(st0, T0 + DAY_MS).overdueMs === 0);

  // 复习一次：stage 0 → 1（间隔 2 天），at 重置
  const rev1 = reviewStudy(st0, T0 + DAY_MS + 5000);
  assert.equal(rev1.stage, 1);
  assert.equal(rev1.at, T0 + DAY_MS + 5000);
  st = studyState(rev1, T0 + DAY_MS + 5000 + 3600_000);
  assert.equal(st.forgotten, false);
  assert.equal(st.intervalDays, 2);
  assert.equal(st.stageNo, 2);
  // 还没到 2 天不忘；到 2 天忘
  assert.equal(studyState(rev1, rev1.at + 2 * DAY_MS - 1).forgotten, false);
  assert.equal(studyState(rev1, rev1.at + 2 * DAY_MS).forgotten, true);
  // 继续复习：阶段递增到顶后保持 30 天
  let cur = rev1;
  const expected = [4, 7, 15, 30, 30, 30];
  for (const days of expected) {
    cur = reviewStudy(cur, cur.at + 1);
    const s = studyState(cur, cur.at);
    assert.equal(s.intervalDays, days);
    assert.equal(s.stage, Math.min(s.stage, STUDY_MAX_STAGE));
  }
  assert.equal(cur.stage, STUDY_MAX_STAGE);
  assert.equal(studyState(cur, cur.at + 30 * DAY_MS - 1).forgotten, false);
  assert.equal(studyState(cur, cur.at + 30 * DAY_MS).forgotten, true);
});

test('学习进度：无效数据被规范化/拒绝，提示文案包含阶段与复习信息', () => {
  assert.equal(normalizeStudy(null), null);
  assert.equal(normalizeStudy({ at: 0, stage: 0 }), null);
  assert.equal(normalizeStudy({ at: 'x' }), null);
  assert.deepEqual(normalizeStudy({ at: T0 + 0.6, stage: 99 }), { at: T0 + 1, stage: STUDY_MAX_STAGE });
  assert.deepEqual(normalizeStudy({ at: T0, stage: -3 }), { at: T0, stage: 0 });
  assert.deepEqual(normalizeStudy({ at: T0, stage: 'x' }), { at: T0, stage: 0 });
  assert.equal(studyState(null), null);
  assert.equal(reviewStudy(null, T0).stage, 0); // 无记录时等于刚开始
  assert.equal(formatDuration(30_000), '不到 1 分钟');
  assert.equal(formatDuration(5 * 60_000), '5 分钟');
  assert.equal(formatDuration(3 * 3600_000), '3 小时');
  assert.equal(formatDuration(2 * DAY_MS + 3 * 3600_000), '2 天 3 小时');
  assert.equal(formatDuration(12 * DAY_MS), '12 天');

  const study = startStudy(T0);
  const titleOk = studyBadgeTitle(study, T0 + 3600_000);
  assert.match(titleOk, /已学习/);
  assert.match(titleOk, /第 1\/6 阶段/);
  assert.match(titleOk, /1 天复习点/);
  const titleForgot = studyBadgeTitle(study, T0 + 2 * DAY_MS);
  assert.match(titleForgot, /已遗忘/);
  assert.match(titleForgot, /点一下图标 = 已复习/);
  assert.match(studyPanelText(study, T0 + 1000), /1 天后复习/);
  assert.match(reviewToast(reviewStudy(study, T0), T0), /下次提醒：2 天后/);
  assert.match(startToast(study), /第一次复习：1 天后/);
});

test('重要程度 1–5 档与通用图标标签：白名单、去重、上限、空值处理', () => {
  assert.deepEqual(PRIORITIES.map((p) => p.level), [1, 2, 3, 4, 5]);
  assert.deepEqual(PRIORITIES.map((p) => p.label), ['可忽略', '不重要', '一般', '重要', '核心']);
  for (const p of PRIORITIES) assert.ok(fs.existsSync(path.join('public', p.icon.replace(/^\/static\//, ''))), '缺图标 ' + p.icon);
  for (const t of ICON_TAGS) assert.ok(fs.existsSync(path.join('public', t.icon.replace(/^\/static\//, ''))), '缺图标 ' + t.icon);

  assert.equal(normalizePriority(1), 1);
  assert.equal(normalizePriority('5'), 5);
  assert.equal(normalizePriority(0), null);
  assert.equal(normalizePriority(6), null);
  assert.equal(normalizePriority(2.5), null);
  assert.equal(normalizePriority(''), null);
  assert.equal(normalizePriority(null), null);

  assert.deepEqual(normalizeIconTags(['hot', 'ask', 'hot', 'nope', 7, 'star']), ['hot', 'ask', 'star']);
  assert.deepEqual(normalizeIconTags('hot'), []);
  assert.deepEqual(normalizeIconTags(null), []);
  // 超过上限截断
  const many = Array.from({ length: 20 }, () => 'hot');
  assert.equal(normalizeIconTags(many).length, 1);
});

test('服务端保存往返：study / priority / iconTags 保留并清洗非法值', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weave-badges-'));
  const vault = new Vault(dir);
  const meta = vault.create('标签测试', '');
  const raw = {
    nodeData: {
      id: 'r', topic: '根',
      study: { at: T0, stage: 2 },
      priority: 4,
      iconTags: ['hot', 'star'],
      children: [
        { id: 'a', topic: '只有学习', study: { at: T0 - 1000, stage: 99 } },
        { id: 'b', topic: '非法学习', study: { at: -5, stage: 3 }, priority: 9, iconTags: ['hot', 'bogus', 'hot'] },
        { id: 'c', topic: '空数组', priority: 0, iconTags: [] },
        { id: 'd', topic: '普通节点' },
      ],
    },
    direction: 1,
  };
  vault.save(meta.id, { title: '标签测试', data: raw, links: {} });
  const got = vault.get(meta.id).data.nodeData;
  assert.deepEqual(got.study, { at: T0, stage: 2 });
  assert.equal(got.priority, 4);
  assert.deepEqual(got.iconTags, ['hot', 'star']);
  // stage 越界夹到 30 天档；at 非正数 → study 丢弃
  assert.deepEqual(got.children[0].study, { at: T0 - 1000, stage: STUDY_MAX_STAGE });
  assert.equal(got.children[1].study, undefined, '非法 study 应被丢弃');
  assert.equal(got.children[1].priority, undefined, 'priority 越界应被丢弃');
  assert.deepEqual(got.children[1].iconTags, ['hot'], 'iconTags 去重并过滤未知 key');
  assert.equal(got.children[2].priority, undefined);
  assert.equal(got.children[2].iconTags, undefined, '空数组不保存');
  assert.equal(got.children[3].study, undefined);
  assert.equal(got.children[3].priority, undefined);
  assert.equal(got.children[3].iconTags, undefined);
  // 落盘到磁盘再重新加载（新 Vault 实例读回）
  const vault2 = new Vault(dir);
  const got2 = vault2.get(meta.id).data.nodeData;
  assert.deepEqual(got2.study, { at: T0, stage: 2 });
  assert.equal(got2.priority, 4);
  assert.deepEqual(got2.iconTags, ['hot', 'star']);
  fs.rmSync(dir, { recursive: true, force: true });
});
