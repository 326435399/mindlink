import test from 'node:test';
import assert from 'node:assert/strict';
import {
  runsToPlain,
  normalizeRuns,
  hasRichFormat,
  validRichForNode,
  styleRange,
  rangeEvery,
  stripLinks,
  diffRuns,
} from '../public/rich-runs.js';

test('runs 规范化：合并同格式相邻片段，去空片段', () => {
  const norm = normalizeRuns([
    { t: '你' },
    { t: '好' },
    { t: '' },
    { t: '世界', b: true },
    { t: '！', b: true, c: '' },
  ]);
  assert.deepEqual(norm, [{ t: '你好' }, { t: '世界！', b: true }]);
  assert.equal(runsToPlain(norm), '你好世界！');
  assert.equal(hasRichFormat(norm), true);
  assert.equal(hasRichFormat([{ t: '普通' }]), false);
});

test('styleRange：精确切分并只改选中区间', () => {
  const runs = [{ t: '掌握动作的精髓' }];
  const bold = styleRange(runs, 2, 4, (r) => { r.b = true; });
  assert.deepEqual(bold, [{ t: '掌握' }, { t: '动作', b: true }, { t: '的精髓' }]);
  assert.equal(runsToPlain(bold), '掌握动作的精髓');

  const colored = styleRange(bold, 2, 4, (r) => { r.c = '#d93025'; });
  assert.deepEqual(colored, [
    { t: '掌握' },
    { t: '动作', b: true, c: '#d93025' },
    { t: '的精髓' },
  ]);
  // 再取消加粗：只改 [2,3) 的「动」，颜色保留
  const unbold = styleRange(colored, 2, 3, (r) => { delete r.b; });
  assert.deepEqual(unbold, [
    { t: '掌握' },
    { t: '动', c: '#d93025' },
    { t: '作', b: true, c: '#d93025' },
    { t: '的精髓' },
  ]);
  // 区间越界会被截断到文本长度
  const all = styleRange(runs, -5, 999, (r) => { r.b = true; });
  assert.deepEqual(all, [{ t: '掌握动作的精髓', b: true }]);
});

test('rangeEvery 判断区间是否全部加粗', () => {
  const runs = [{ t: 'AB', b: true }, { t: 'CD' }];
  assert.equal(rangeEvery(runs, 0, 2, 'b'), true);
  assert.equal(rangeEvery(runs, 1, 3, 'b'), false);
  assert.equal(rangeEvery(runs, 0, 0, 'b'), false);
});

test('styleRange 添加与移除链接；stripLinks', () => {
  const withLink = styleRange([{ t: '先学绑定再学动画' }], 2, 4, (r) => { r.l = 'mindlink://m1:n1'; });
  assert.deepEqual(withLink, [
    { t: '先学' },
    { t: '绑定', l: 'mindlink://m1:n1' },
    { t: '再学动画' },
  ]);
  const stripped = stripLinks(withLink, 'mindlink://m1:n1');
  assert.deepEqual(stripped, [{ t: '先学绑定再学动画' }]);
  assert.equal(hasRichFormat(stripped), false);
});

test('diffRuns：编辑文字后保留未改动部分的格式', () => {
  const runs = [
    { t: '重点：' },
    { t: '动作精髓', b: true, c: '#d93025' },
    { t: '，要抓住' },
  ];
  // 修改末尾
  const tail = diffRuns(runs, '重点：动作精髓，要牢牢抓住');
  assert.deepEqual(tail, [
    { t: '重点：' },
    { t: '动作精髓', b: true, c: '#d93025' },
    { t: '，要牢牢抓住' },
  ]);
  // 修改开头
  const head = diffRuns(runs, '核心：动作精髓，要抓住');
  assert.deepEqual(head, [
    { t: '核心：' },
    { t: '动作精髓', b: true, c: '#d93025' },
    { t: '，要抓住' },
  ]);
  // 替换中间（覆盖带格式部分）：公共前后缀保留原格式，中间新文字为普通样式
  const mid = diffRuns(runs, '重点：重量感，要抓住');
  assert.equal(runsToPlain(mid), '重点：重量感，要抓住');
  assert.deepEqual(mid, [{ t: '重点：重量感，要抓住' }]);
  // 没变化
  assert.deepEqual(diffRuns(runs, runsToPlain(runs)), runs);
});

test('validRichForNode：与 topic 不一致的 rich 视为失效', () => {
  assert.equal(validRichForNode({ topic: 'abc', rich: [{ t: 'ab', b: true }, { t: 'c' }] }).length, 2);
  assert.equal(validRichForNode({ topic: 'abcd', rich: [{ t: 'ab', b: true }, { t: 'c' }] }), null);
  assert.equal(validRichForNode({ topic: 'abc', rich: [{ t: 'abc' }] }), null);
  assert.equal(validRichForNode({ topic: 'abc' }), null);
});

test('行内网页链接：l 可为 http(s) 网址，与加粗/颜色叠加、移除只清链接保留文字', () => {
  const withUrl = styleRange([{ t: '查看官方文档说明' }], 2, 8, (r) => { r.l = 'https://example.com/guide'; });
  assert.deepEqual(withUrl, [
    { t: '查看' },
    { t: '官方文档说明', l: 'https://example.com/guide' },
  ]);
  const mixed = styleRange(withUrl, 2, 6, (r) => { r.b = true; });
  assert.deepEqual(mixed, [
    { t: '查看' },
    { t: '官方文档', b: true, l: 'https://example.com/guide' },
    { t: '说明', l: 'https://example.com/guide' },
  ]);
  const stripped = stripLinks(mixed, 'https://example.com/guide');
  assert.deepEqual(stripped, [{ t: '查看' }, { t: '官方文档', b: true }, { t: '说明' }]);
  assert.equal(runsToPlain(stripped), '查看官方文档说明');
  assert.deepEqual(validRichForNode({ topic: '查看官方文档说明', rich: stripped })?.map((r) => r.t), ['查看', '官方文档', '说明']);
});
