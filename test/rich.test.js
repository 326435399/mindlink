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

test('diffRuns：编辑文字后保留未改动部分的格式，替换段沿用原格式', () => {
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
  // 替换中间（覆盖带格式部分）：改错字保留原来的加粗 / 颜色（以前会把整段变成普通文字）
  const mid = diffRuns(runs, '重点：重量感，要抓住');
  assert.equal(runsToPlain(mid), '重点：重量感，要抓住');
  assert.deepEqual(mid, [
    { t: '重点：' },
    { t: '重量感', b: true, c: '#d93025' },
    { t: '，要抓住' },
  ]);
  // 没变化
  assert.deepEqual(diffRuns(runs, runsToPlain(runs)), runs);
});

test('diffRuns：改写正文文字后保留行内链接（改链接文字本身 / 改其它文字 / 整段重写）', () => {
  const linked = '先把动画选项调好再调播放';
  const runs = [
    { t: '先把' },
    { t: '动画选项', l: 'mindlink://map1:nodeA' },
    { t: '调好再调播放' },
  ];
  // 1) 改链接文字中间的错字（「选项」→「设置」）：链接仍在
  const r1 = diffRuns(runs, '先把动画设置调好再调播放');
  assert.deepEqual(r1, [
    { t: '先把' },
    { t: '动画设置', l: 'mindlink://map1:nodeA' },
    { t: '调好再调播放' },
  ]);
  // 2) 在链接文字里插入字：插入点落在链接里，继续属于链接
  const r2 = diffRuns(runs, '先把动画选项设置调好再调播放');
  assert.deepEqual(r2, [
    { t: '先把' },
    { t: '动画选项设置', l: 'mindlink://map1:nodeA' },
    { t: '调好再调播放' },
  ]);
  // 3) 改链接外的其它文字：链接不受影响
  const r3 = diffRuns(runs, '先把动画选项调好，再调播放速度');
  assert.deepEqual(r3, [
    { t: '先把' },
    { t: '动画选项', l: 'mindlink://map1:nodeA' },
    { t: '调好，再调播放速度' },
  ]);
  // 4) 删除链接文字里的字：剩余的链接文字仍链接
  const r4 = diffRuns(runs, '先把动画项调好再调播放');
  assert.deepEqual(r4, [
    { t: '先把' },
    { t: '动画项', l: 'mindlink://map1:nodeA' },
    { t: '调好再调播放' },
  ]);
  // 5) 整段重写链接文字（完全不同的字）：按位置继承，链接不丢
  const r5 = diffRuns(runs, '先把关键参数调好再调播放');
  assert.deepEqual(r5, [
    { t: '先把' },
    { t: '关键参数', l: 'mindlink://map1:nodeA' },
    { t: '调好再调播放' },
  ]);
  // 6) 在纯文本处追加字不会误染成链接
  const r6 = diffRuns(runs, '先把动画选项调好再调播放速度');
  assert.deepEqual(r6, [
    { t: '先把' },
    { t: '动画选项', l: 'mindlink://map1:nodeA' },
    { t: '调好再调播放速度' },
  ]);
  // 7) 行内挂载资源 r 同样保留（改文字不改资源挂载）
  const withRes = [
    { t: '参考 ' },
    { t: '规范文档.pdf', r: 'res1' },
    { t: ' 的说明' },
  ];
  assert.deepEqual(diffRuns(withRes, '参考 规范文档.pdf 的详细说明'), [
    { t: '参考 ' },
    { t: '规范文档.pdf', r: 'res1' },
    { t: ' 的详细说明' },
  ]);
  assert.deepEqual(diffRuns(withRes, '参考 设计规范.pdf 的说明'), [
    { t: '参考 ' },
    { t: '设计规范.pdf', r: 'res1' },
    { t: ' 的说明' },
  ]);
});

test('diffRuns：多行节点逐行映射——改一行不会丢其它行的链接', () => {
  const runs = [
    { t: 'Time Slider设置:控制播放帧率', l: 'mindlink://m:n1' },
    { t: '\n' },
    { t: 'Playback设置:控制播放速率', l: 'mindlink://m:n2' },
    { t: '\n' },
    { t: 'Playspeed模式:控制实际渲染帧率', l: 'mindlink://m:n3' },
  ];
  // 只把第一行改成完全不同的话：三行的链接都保留
  const next = '时间滑块设置:管理关键帧\nPlayback设置:控制播放速率\nPlayspeed模式:控制实际渲染帧率';
  const out = diffRuns(runs, next);
  assert.equal(runsToPlain(out), next);
  assert.deepEqual(out, [
    { t: '时间滑块设置:管理关键帧', l: 'mindlink://m:n1' },
    { t: '\n' },
    { t: 'Playback设置:控制播放速率', l: 'mindlink://m:n2' },
    { t: '\n' },
    { t: 'Playspeed模式:控制实际渲染帧率', l: 'mindlink://m:n3' },
  ]);
  // 只改第三行的个别字
  const out2 = diffRuns(runs, 'Time Slider设置:控制播放帧率\nPlayback设置:控制播放速率\nPlayspeed模式:控制帧率');
  assert.deepEqual(out2, [
    { t: 'Time Slider设置:控制播放帧率', l: 'mindlink://m:n1' },
    { t: '\n' },
    { t: 'Playback设置:控制播放速率', l: 'mindlink://m:n2' },
    { t: '\n' },
    { t: 'Playspeed模式:控制帧率', l: 'mindlink://m:n3' },
  ]);
  // 删除中间一行：剩余两行的链接保留（整段字符对齐）
  const out3 = diffRuns(runs, 'Time Slider设置:控制播放帧率\nPlayspeed模式:控制实际渲染帧率');
  assert.equal(runsToPlain(out3), 'Time Slider设置:控制播放帧率\nPlayspeed模式:控制实际渲染帧率');
  assert(out3.some((r) => r.l === 'mindlink://m:n1' && r.t.includes('Time Slider设置')), JSON.stringify(out3));
  assert(out3.some((r) => r.l === 'mindlink://m:n3' && r.t.includes('Playspeed模式')), JSON.stringify(out3));
  assert(!out3.some((r) => r.l === 'mindlink://m:n2'), '被删的行不应留下链接');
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
