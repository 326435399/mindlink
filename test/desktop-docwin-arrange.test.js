import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { shouldDockDocWindow } = require('../desktop/docwin-arrange.cjs');

test('独立资料窗口拼回判定：中心点落在主窗口内才拼，负坐标（副屏）也正确', () => {
  const main = { x: 0, y: 0, width: 1440, height: 920 };
  // 独立窗口中心在主窗口内
  assert.equal(shouldDockDocWindow({ x: 300, y: 150, width: 800, height: 500 }, main), true);
  // 略微超出但中心仍在主窗口内（拖回主窗口右半并压到边缘）
  assert.equal(shouldDockDocWindow({ x: 900, y: 300, width: 800, height: 500 }, main), true);
  // 放在主窗口旁边（中心不在主窗口内）→ 不拼
  assert.equal(shouldDockDocWindow({ x: 1440, y: 0, width: 800, height: 500 }, main), false);
  assert.equal(shouldDockDocWindow({ x: 1100, y: 0, width: 800, height: 500 }, main), false);
  // 副屏在主窗口左侧（负坐标）：拖到副屏不拼，拖回主窗口则拼
  const mainRight = { x: 0, y: 0, width: 1920, height: 1080 };
  assert.equal(shouldDockDocWindow({ x: -1400, y: 100, width: 1200, height: 800 }, mainRight), false);
  assert.equal(shouldDockDocWindow({ x: 400, y: 100, width: 1200, height: 800 }, mainRight), true);
  // 主窗口本身在负坐标副屏：独立窗口拖过去也按几何判断
  const mainNeg = { x: -1920, y: 0, width: 1920, height: 1080 };
  assert.equal(shouldDockDocWindow({ x: -1500, y: 200, width: 900, height: 600 }, mainNeg), true);
  assert.equal(shouldDockDocWindow({ x: 100, y: 200, width: 900, height: 600 }, mainNeg), false);
  // 边界与非法值
  assert.equal(shouldDockDocWindow({ x: 0, y: 0, width: 0, height: 500 }, main), false);
  assert.equal(shouldDockDocWindow({ x: 0, y: 0, width: 800, height: 500 }, { x: 0, y: 0, width: 0, height: 920 }), false);
  assert.equal(shouldDockDocWindow(null, main), false);
  assert.equal(shouldDockDocWindow({ x: 0, y: 0, width: 800, height: 500 }, null), false);
  assert.equal(shouldDockDocWindow({ x: NaN, y: 0, width: 800, height: 500 }, main), false);
});
