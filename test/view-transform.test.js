import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCanvasTransform, formatCanvasTransform } from '../public/view-transform.js';

test('解析画布 transform：普通 / 科学计数法 / 矩阵形式都不丢平移', () => {
  assert.deepEqual(parseCanvasTransform('translate3d(395.05px, -4211.32px, 0px) scale(0.45)'), { x: 395.05, y: -4211.32, scale: 0.45 });
  // 浏览器序列化极小的浮点数会出现科学计数法（旧实现会整段失配，把平移读成 0,0）
  const tiny = parseCanvasTransform('translate3d(2.84217e-14px, 200px, 0px) scale(0.6)');
  assert.ok(Math.abs(tiny.x) < 1e-9 && tiny.y === 200 && tiny.scale === 0.6, JSON.stringify(tiny));
  const neg = parseCanvasTransform('translate3d(-1.5E+2px, 3.2e-7px, 0px) scale(0.95)');
  assert.equal(neg.x, -150);
  assert.ok(Math.abs(neg.y - 3.2e-7) < 1e-12);
  assert.equal(neg.scale, 0.95);
  // 无 px 后缀的 0 / 旧格式
  assert.deepEqual(parseCanvasTransform('translate3d(12px, -34px, 0) scale(1.25)'), { x: 12, y: -34, scale: 1.25 });
  assert.deepEqual(parseCanvasTransform('translate(-8.5px, 9px) scale(0.7)'), { x: -8.5, y: 9, scale: 0.7 });
  // 浏览器计算值 matrix / matrix3d
  assert.deepEqual(parseCanvasTransform('matrix(0.6, 0, 0, 0.6, 12.5, -8)'), { x: 12.5, y: -8, scale: 0.6 });
  const m3 = parseCanvasTransform('matrix3d(0.5, 0, 0, 0, 0, 0.5, 0, 0, 0, 0, 1, 0, 30.5, -20.25, 0, 1)');
  assert.equal(m3.x, 30.5);
  assert.equal(m3.y, -20.25);
  assert.equal(m3.scale, 0.5);
  // 空 / none / 坏字符串回退
  assert.deepEqual(parseCanvasTransform('', 0.8), { x: 0, y: 0, scale: 0.8 });
  assert.deepEqual(parseCanvasTransform('none', 0.8), { x: 0, y: 0, scale: 0.8 });
  assert.deepEqual(parseCanvasTransform('rotate(30deg)', 0.8), { x: 0, y: 0, scale: 0.8 });
});

test('格式化画布 transform：极小值归零、不输出科学计数法、可往返解析', () => {
  const tiny = formatCanvasTransform(2.84217e-14, -0, 0.6270718232044199);
  assert.equal(tiny, 'translate3d(0px, 0px, 0px) scale(0.62707)');
  assert.equal(/\d(?:\.\d+)?e[+-]?\d/i.test(tiny), false);
  const neg = formatCanvasTransform(-123.456, 78.901, 0.45);
  assert.equal(neg, 'translate3d(-123.46px, 78.9px, 0px) scale(0.45)');
  const back = parseCanvasTransform(neg, 1);
  assert.deepEqual(back, { x: -123.46, y: 78.9, scale: 0.45 });
  // 非法值兜底，不产生 NaNpx / scale(0)
  assert.equal(formatCanvasTransform(NaN, undefined, -3), 'translate3d(0px, 0px, 0px) scale(1)');
  assert.equal(formatCanvasTransform(Infinity, 5, 0), 'translate3d(0px, 5px, 0px) scale(1)');
});
