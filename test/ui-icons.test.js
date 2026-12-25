import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const icons = fs.readdirSync(path.join(ROOT, 'public/icons'))
  .filter((f) => f.startsWith('ui-') && f.endsWith('.png') && f.slice(3, -4).split('').every((c) => (c >= 'a' && c <= 'z') || c === '-'))
  .map((f) => f.slice(3, -4));

function collectBetween(text, marker, stopChars) {
  const out = [];
  let i = text.indexOf(marker);
  while (i >= 0) {
    let j = i + marker.length;
    while (j < text.length && !stopChars.includes(text[j])) j += 1;
    out.push(text.slice(i + marker.length, j));
    i = text.indexOf(marker, j);
  }
  return out;
}

test('界面图标集：public/icons/ui-*.png 齐全且非空；wi.css 的 .wi-xxx 类与文件一一对应', () => {
  assert.ok(icons.length >= 38, 'ui 图标数量不足：' + icons.length);
  assert.equal(new Set(icons).size, icons.length, 'ui 图标文件名重复');
  for (const name of icons) {
    const file = path.join(ROOT, 'public/icons/ui-' + name + '.png');
    const stat = fs.statSync(file);
    assert.ok(stat.size > 1000, `ui-${name}.png 过小/为空：${stat.size}`);
    const buf = fs.readFileSync(file);
    assert.deepEqual([...buf.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], `ui-${name}.png 不是 PNG`);
  }
  const css = read('public/wi.css');
  const seen = new Set();
  for (const line of css.split('\n')) {
    const t = line.trim();
    if (!t.startsWith('.wi-') || !t.includes("background-image: url('/static/icons/ui-")) continue;
    const cls = t.slice(4, t.indexOf(' '));
    const file = t.slice(t.lastIndexOf('/') + 1, t.lastIndexOf('.png'));
    const short = file.startsWith('ui-') ? file.slice(3) : file;
    assert.equal(cls, short, `.wi-${cls} 指向了不匹配的文件 ui-${short}.png`);
    assert.ok(icons.includes(short), `.wi-${cls} 指向不存在的图标文件 ui-${short}.png`);
    assert.ok(!seen.has(cls), '重复的 .wi 类：' + cls);
    seen.add(cls);
  }
  assert.equal(seen.size, icons.length, 'wi.css 的 .wi-xxx 数量应与 ui 图标数一致');
  for (const name of icons) assert.ok(seen.has(name), `图标 ui-${name}.png 没有对应的 .wi-${name} 类`);
});

test('界面代码引用的 clay 图标名都存在（app.js / index.html / graph.js / dock.js）', () => {
  const files = ['public/app.js', 'public/graph.js', 'public/dock.js', 'public/index.html', 'public/icon-text.js'];
  const missing = [];
  for (const file of files) {
    const text = read(file);
    const names = new Set();
    for (const n of collectBetween(text, "wi('", "'")) names.add(n);
    const splitParts = text.split('class="');
    for (const part of splitParts.slice(1)) {
      const head = part.slice(0, part.indexOf('"'));
      for (const tok of head.split(' ')) if (tok.startsWith('wi-')) names.add(tok.slice(3));
    }
    for (const n of collectBetween(text, "icon: 'wi-", "'")) names.add(n);
    const mapStart = text.indexOf('const EMOJI_TO_WI = {');
    if (mapStart >= 0) {
      const block = text.slice(mapStart, text.indexOf('};', mapStart));
      for (const m of block.matchAll(/: '([a-z-]+)'/g)) names.add(m[1]);
    }
    // icon-text.js 的映射表还有 '✔': 'check' 之类带引号键，同样解析
    const mapStart2 = text.indexOf('EMOJI_TO_WI = {');
    if (mapStart2 >= 0) {
      const block2 = text.slice(mapStart2, text.indexOf('};', mapStart2));
      for (const m of block2.matchAll(/: '([a-z-]+)'/g)) names.add(m[1]);
    }
    for (const name of names) {
      if (!name || name === 'no-mr' || name === 'up') continue;
      if (!icons.includes(name)) missing.push(`${file}: wi-${name}`);
    }
  }
  assert.deepEqual(missing, [], '引用了不存在的 ui 图标：' + missing.join(', '));
});

test('顶栏按钮与关键菜单项使用 clay 图标（不再直接用 emoji 字符当按钮）', () => {
  const html = read('public/index.html');
  for (const [id, cls] of [
    ['btnBack', 'wi-back'], ['btnForward', 'wi-forward'], ['btnOrganize', 'wi-tag'], ['btnNewFolder', 'wi-folder-plus'],
    ['btnRefresh', 'wi-refresh'], ['btnVaultLocation', 'wi-gear'], ['btnOpenVault', 'wi-folder'],
    ['edgeSideToggle', 'wi-back'], ['edgeInspToggle', 'wi-forward'], ['btnRefLinkHost', 'wi-link'],
  ]) {
    const start = html.indexOf(`id="${id}"`);
    assert.ok(start > 0, `找不到按钮 #${id}`);
    const btn = html.slice(start, html.indexOf('</button>', start) + 9);
    assert.ok(btn.includes(`wi ${cls}`), `按钮 #${id} 缺少图标 ${cls}：` + btn.slice(0, 120));
  }
  assert.ok(html.includes('id="btnTemplate"'), '顶栏缺少「模板 ▾」按钮');
  for (const mid of ['imgMenu', 'mediaRowMenu', 'assetMenu']) {
    const start = html.indexOf(`id="${mid}"`);
    assert.ok(start > 0, '缺少菜单 #' + mid);
    const block = html.slice(start, start + 2600);
    let p = block.indexOf('<button');
    let count = 0;
    while (p >= 0) {
      const tagEnd = block.indexOf('>', p);
      const btnEnd = block.indexOf('</button>', p);
      if (tagEnd < 0 || btnEnd < 0) break;
      const tag = block.slice(p, tagEnd);
      if (tag.includes('class="') && tag.includes('im-item')) {
        count += 1;
        assert.ok(block.slice(p, btnEnd).includes('<span class="wi wi-'), `#${mid} 的菜单项缺少图标：${tag.slice(0, 100)}`);
      }
      p = block.indexOf('<button', btnEnd);
    }
    assert.ok(count > 0, `#${mid} 没有菜单项`);
  }
});


test('统一图标映射（icon-text.js）：每个映射目标都是已存在图标；所有内置模板 / 主界面菜单文案的旧 emoji 都能被映射或已清理', async () => {
  const mod = await import('../public/icon-text.js');
  const map = mod.EMOJI_TO_WI;
  assert.ok(Object.keys(map).length >= 60, '映射数量过少：' + Object.keys(map).length);
  for (const [glyph, name] of Object.entries(map)) {
    assert.ok(icons.includes(name), `映射 ${glyph} → ${name} 指向不存在的图标`);
  }
  // 解析：图标前缀必须带空白 / 汉字 / 字母 / 结尾，不能误吞正文里的 × + 等
  assert.deepEqual(mod.splitLeadingIcon('🎯 在主视图定位'), { name: 'target', rest: '在主视图定位' });
  assert.deepEqual(mod.splitLeadingIcon('↗ 主视图'), { name: 'external', rest: '主视图' });
  assert.deepEqual(mod.splitLeadingIcon('×'), { name: 'close', rest: '' });
  assert.deepEqual(mod.splitLeadingIcon('3 × 4 = 12'), { name: '', rest: '3 × 4 = 12' });
  assert.deepEqual(mod.splitLeadingIcon('🎮 认识3D建模'), { name: '', rest: '🎮 认识3D建模' }, '未收录的 emoji 不应被误换');
  // toast 纯文本去图形 emoji（保留方向箭头与普通文字）
  assert.equal(mod.stripIconGlyphs('📷 当前帧已复制到剪贴板'), '当前帧已复制到剪贴板');
  assert.equal(mod.stripIconGlyphs('⚠ 有 2 个文件无法解析'), '有 2 个文件无法解析');
  assert.equal(mod.stripIconGlyphs('↑ 回到更大星系：全部星系总览'), '↑ 回到更大星系：全部星系总览');
  assert.equal(mod.stripIconGlyphs('A + B 正常保留'), 'A + B 正常保留');
  // 模板图标全部可以被映射成 clay 图标（模板菜单「内置模板」/ 对话框标题）
  const tpl = read('public/templates.js');
  const iconsInTpl = [...tpl.matchAll(/\bicon: '([^']+)'/g)].map((m) => m[1]);
  assert.ok(iconsInTpl.length >= 13, '模板图标数量不足：' + iconsInTpl.length);
  for (const em of iconsInTpl) {
    const { name, rest } = mod.splitLeadingIcon(em + ' 模板');
    assert.ok(name && rest === '模板', `模板图标 ${JSON.stringify(em)} 未映射到 clay 图标`);
  }
});

test('静态页面（index / graph / guide / player）不再把 emoji 当图标；图标样式统一来自 wi.css', () => {
  const banned = /[\u2300-\u27BF\u2B00-\u2BFF\uFE0F]|[\u{1F000}-\u{1FAFF}]/u;
  const allow = new Set(['▾', '→', '←', '↑', '↓', '↔', '⇄', '≥', '≤', '×', '＋']); // 排版箭头 / 下拉指示 / 数学符号
  for (const file of ['public/index.html', 'public/graph.html', 'public/guide.html', 'public/player.html']) {
    const text = read(file);
    assert.ok(text.includes('/static/wi.css'), `${file} 未引入 wi.css`);
    const bad = [];
    for (const ch of text) { const cp = ch.codePointAt(0); if (banned.test(ch) && !allow.has(ch) && !(cp >= 0x2460 && cp <= 0x24FF)) bad.push(ch); } // ①–⑳ 是正文序号，不算图标
    const uniq = [...new Set(bad)].filter((c) => c.codePointAt(0) !== 0xFE0F);
    assert.deepEqual(uniq, [], `${file} 仍有未换成 clay 图标的 emoji/符号：` + uniq.join(' ') + ' ' + uniq.map((c) => 'U+' + c.codePointAt(0).toString(16)).join(','));
  }
  // 主窗口 / 星空图谱 / 停靠 / 模板模块：脚本里不再保留旧 EMOJI 映射表（统一到 icon-text.js）
  for (const file of ['public/app.js', 'public/graph.js']) {
    const text = read(file);
    assert.ok(text.includes("from '/static/icon-text.js'"), `${file} 未引入统一图标映射`);
    assert.ok(!text.includes('const EMOJI_TO_WI = {') && !text.includes('const G_EMOJI_ICON = {'), `${file} 仍在本地维护旧图标映射表`);
  }
});
