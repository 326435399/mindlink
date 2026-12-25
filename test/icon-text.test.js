import test from 'node:test';
import assert from 'node:assert/strict';
import { EMOJI_TO_WI, splitLeadingIcon, stripIconGlyphs, makeWiEl, setIconText } from '../public/icon-text.js';

// 最小 DOM 桩：验证 setIconText / makeWiEl 的节点结构（不依赖 jsdom）
function fakeDoc() {
  const node = (tag) => ({
    tag, className: '', children: [], attrs: {}, _text: '', ownerDocument: null,
    set textContent(v) { this._text = String(v); this.children = []; },
    get textContent() { return this.children.length ? this.children.map((c) => c.text ?? c.textContent ?? '').join('') : this._text; },
    setAttribute(k, v) { this.attrs[k] = v; },
    appendChild(c) { this.children.push(c); return c; },
  });
  const owner = {
    createElement: (tag) => { const n = node(tag); n.ownerDocument = owner; return n; },
    createTextNode: (t) => ({ text: String(t) }),
  };
  return owner;
}

test('图标文案解析：仅当前缀符号后接空白 / 汉字 / 字母 / 结尾才换成图标；未知 emoji 与正文符号不误伤', () => {
  assert.deepEqual(splitLeadingIcon('🎯 在主视图定位这个神经元'), { name: 'target', rest: '在主视图定位这个神经元' });
  assert.deepEqual(splitLeadingIcon('🎯在主视图'), { name: 'target', rest: '在主视图' });
  assert.deepEqual(splitLeadingIcon('↗ 主视图'), { name: 'external', rest: '主视图' });
  assert.deepEqual(splitLeadingIcon('×'), { name: 'close', rest: '' });
  assert.deepEqual(splitLeadingIcon('＋ 添加'), { name: 'plus', rest: '添加' });
  assert.deepEqual(splitLeadingIcon('→ 下一步'), { name: 'forward', rest: '下一步' });
  assert.deepEqual(splitLeadingIcon('↑ 上层'), { name: 'arrow-up', rest: '上层' });
  assert.deepEqual(splitLeadingIcon('⇄ 双向'), { name: 'swap', rest: '双向' });
  assert.deepEqual(splitLeadingIcon('✔ 完成'), { name: 'check', rest: '完成' });
  assert.deepEqual(splitLeadingIcon('✂ 裁剪'), { name: '', rest: '✂ 裁剪' }, '未收录 emoji 原样返回');
  assert.deepEqual(splitLeadingIcon('3 × 4 = 12'), { name: '', rest: '3 × 4 = 12' }, '正文中间乘法符号不误伤');
  assert.deepEqual(splitLeadingIcon('🎮 认识3D建模'), { name: '', rest: '🎮 认识3D建模' }, '用户内容里的 emoji 不改写');
  assert.deepEqual(splitLeadingIcon(''), { name: '', rest: '' });
  assert.deepEqual(splitLeadingIcon(null), { name: '', rest: '' });
});

test('toast 文本去图形 emoji：只去图标类 emoji，排版箭头 / 加号 / 文字保留', () => {
  assert.equal(stripIconGlyphs('📷 当前帧已复制到剪贴板'), '当前帧已复制到剪贴板');
  assert.equal(stripIconGlyphs('⚠ 有 2 个文件无法解析'), '有 2 个文件无法解析');
  assert.equal(stripIconGlyphs('🎯 已聚焦：节点 A 沿 2 层'), '已聚焦：节点 A 沿 2 层');
  assert.equal(stripIconGlyphs('已保存 ✅'), '已保存');
  assert.equal(stripIconGlyphs('↑ 回到更大星系：全部星系总览'), '↑ 回到更大星系：全部星系总览');
  assert.equal(stripIconGlyphs('A + B 正常保留'), 'A + B 正常保留');
  assert.equal(stripIconGlyphs('括号（说明）与「引号」保留'), '括号（说明）与「引号」保留');
});

test('makeWiEl / setIconText：图标名映射成 span.wi.wi-xxx(aria-hidden)，带文字时追加文本节点，fallback 图标在无前缀时生效', () => {
  const doc = fakeDoc();
  const ico = makeWiEl(doc, 'target', 'no-mr');
  assert.equal(ico.tag, 'span');
  assert.equal(ico.className, 'wi wi-target no-mr');
  assert.equal(ico.attrs['aria-hidden'], 'true');

  const el = doc.createElement('button');
  setIconText(el, '🎯 在主视图定位这个神经元');
  assert.equal(el.children.length, 2);
  assert.equal(el.children[0].className, 'wi wi-target');
  assert.equal(el.children[1].text, '在主视图定位这个神经元');

  const plain = doc.createElement('span');
  setIconText(plain, '普通文字', 'sparkle');
  assert.equal(plain.children[0].className, 'wi wi-sparkle');
  assert.equal(plain.children[1].text, '普通文字');

  const onlyText = doc.createElement('span');
  setIconText(onlyText, '没有任何图标');
  assert.equal(onlyText.children.length, 1);
  assert.equal(onlyText.textContent, '没有任何图标');

  const empty = doc.createElement('span');
  setIconText(empty, '');
  assert.equal(empty.children.length, 0);
});

test('统一图标映射表：每个目标都是已存在的 ui 图标名（含新增 check / clock / save / network / book / list / camera / window / warn / arrow-up / arrow-down）', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const names = new Set(fs.readdirSync(path.join(process.cwd(), 'public/icons')).filter((f) => f.startsWith('ui-') && f.endsWith('.png')).map((f) => f.slice(3, -4)));
  for (const need of ['check', 'clock', 'save', 'network', 'book', 'list', 'camera', 'window', 'warn', 'arrow-up', 'arrow-down']) {
    assert.ok(names.has(need), '缺少新图标 ui-' + need + '.png');
  }
  for (const [glyph, name] of Object.entries(EMOJI_TO_WI)) {
    assert.ok(names.has(name), `映射 ${JSON.stringify(glyph)} → ${name} 指向不存在的图标`);
  }
});
