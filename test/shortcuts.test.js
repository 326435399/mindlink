import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_PRESET_NAME,
  keyNameFromEvent,
  comboFromEvent,
  normalizeCombo,
  defaultBindings,
  sanitizeBindings,
  findConflict,
  resolveActionForCombo,
  parseShortcutState,
  serializeShortcutState,
  sameBindings,
} from '../public/shortcuts.js';

const ACTIONS = [
  { id: 'switch-window', group: '窗口', label: '切换窗口', defaultKey: 'Alt+K' },
  { id: 'link-window', group: '窗口', label: '链到窗口', defaultKey: 'Alt+L' },
  { id: 'global-search', group: '常用', label: '全局搜索', defaultKey: 'Ctrl+K' },
  { id: 'save', group: '常用', label: '保存', defaultKey: 'Ctrl+S' },
  { id: 'save-as', group: '常用', label: '另存为', defaultKey: 'Ctrl+Shift+S' },
  { id: 'fold-branch', group: '画布', label: '折叠', defaultKey: 'Ctrl+/' },
  { id: 'unfold-branch', group: '画布', label: '展开', defaultKey: 'Ctrl+Shift+/' },
  { id: 'no-key', group: '其它', label: '无默认键', defaultKey: '' },
];

test('normalizeCombo：修饰键顺序统一、别名归一、大小写与特殊键规范化', () => {
  assert.equal(normalizeCombo('alt + k'), 'Alt+K');
  assert.equal(normalizeCombo('shift+ctrl+s'), 'Ctrl+Shift+S');
  assert.equal(normalizeCombo('Cmd + Alt + L'), 'Ctrl+Alt+L');
  assert.equal(normalizeCombo('meta+shift+slash'), 'Ctrl+Shift+/'); // 单词别名 slash → /
  assert.equal(normalizeCombo('Ctrl+NotAThing'), '', '未知键名无效');
  assert.equal(normalizeCombo('ctrl+/'), 'Ctrl+/');
  assert.equal(normalizeCombo('Ctrl+Shift+/'), 'Ctrl+Shift+/');
  assert.equal(normalizeCombo('f1'), 'F1');
  assert.equal(normalizeCombo('alt+o'), 'Alt+O');
  assert.equal(normalizeCombo('Ctrl'), '');
  assert.equal(normalizeCombo('Alt+Shift'), '');
  assert.equal(normalizeCombo(''), '');
  assert.equal(normalizeCombo(null), '');
});

test('comboFromEvent：按物理键位取字母数字，组合键按 Ctrl→Alt→Shift 排序；只按修饰键返回空', () => {
  const ev = (over) => ({ ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, code: '', key: '', ...over });
  assert.equal(comboFromEvent(ev({ altKey: true, code: 'KeyK', key: 'k' })), 'Alt+K');
  assert.equal(comboFromEvent(ev({ ctrlKey: true, shiftKey: true, code: 'KeyS', key: 'S' })), 'Ctrl+Shift+S');
  assert.equal(comboFromEvent(ev({ metaKey: true, code: 'KeyK', key: 'k' })), 'Ctrl+K');
  assert.equal(comboFromEvent(ev({ ctrlKey: true, code: 'Slash', key: '/' })), 'Ctrl+/');
  assert.equal(comboFromEvent(ev({ ctrlKey: true, altKey: true, code: 'Slash', key: '?' })), 'Ctrl+Alt+/');
  assert.equal(comboFromEvent(ev({ code: 'F1', key: 'F1' })), 'F1');
  assert.equal(comboFromEvent(ev({ code: 'KeyF', key: 'f' })), 'F');
  assert.equal(comboFromEvent(ev({ shiftKey: true, code: 'KeyE', key: 'E' })), 'Shift+E');
  assert.equal(comboFromEvent(ev({ key: 'Control', code: 'ControlLeft' })), '');
  assert.equal(comboFromEvent(ev({ altKey: true, key: 'Alt', code: 'AltLeft' })), '');
  assert.equal(keyNameFromEvent(ev({ code: 'Digit5', key: '%' })), '5');
  assert.equal(keyNameFromEvent(ev({ code: 'Space', key: ' ' })), 'Space');
});

test('defaultBindings / sanitizeBindings：缺省回退默认、空串保留为未绑定、非法值回退默认', () => {
  const def = defaultBindings(ACTIONS);
  assert.deepEqual(def, {
    'switch-window': 'Alt+K',
    'link-window': 'Alt+L',
    'global-search': 'Ctrl+K',
    save: 'Ctrl+S',
    'save-as': 'Ctrl+Shift+S',
    'fold-branch': 'Ctrl+/',
    'unfold-branch': 'Ctrl+Shift+/',
    'no-key': '',
  });
  // 缺省字段回退默认；显式空串 = 未绑定；等价写法会规范化
  const cleaned = sanitizeBindings({
    'switch-window': '',
    'link-window': 'alt + j',
    save: 'Ctrl+NotAThing', // 两段式但含非法键仍按规范拼接？这里检查是否能被规范化
    'global-search': 'Ctrl',
  }, ACTIONS);
  assert.equal(cleaned['switch-window'], '');
  assert.equal(cleaned['link-window'], 'Alt+J');
  assert.equal(cleaned['global-search'], 'Ctrl+K', '无效组合应回退默认');
  assert.equal(cleaned.save, 'Ctrl+S', '非法组合键回退默认');
  assert.equal(cleaned['unfold-branch'], 'Ctrl+Shift+/');
  assert.equal(cleaned['no-key'], '');
  // 非对象输入 → 全默认
  assert.deepEqual(sanitizeBindings(null, ACTIONS), def);
  assert.deepEqual(sanitizeBindings([], ACTIONS), def);
});

test('findConflict / resolveActionForCombo：同一组合键冲突检测与精确匹配（包括 Ctrl+/ 与 Ctrl+Shift+/ 互不干扰）', () => {
  const bindings = defaultBindings(ACTIONS);
  assert.equal(findConflict(bindings, 'link-window', 'Alt+K', ACTIONS), 'switch-window');
  assert.equal(findConflict(bindings, 'link-window', 'alt + k', ACTIONS), 'switch-window');
  assert.equal(findConflict(bindings, 'link-window', 'Alt+L', ACTIONS), '', '自己占用不算冲突');
  assert.equal(findConflict(bindings, 'link-window', '', ACTIONS), '');
  assert.equal(resolveActionForCombo(bindings, 'Alt+K', ACTIONS), 'switch-window');
  assert.equal(resolveActionForCombo(bindings, 'ctrl+shift+s', ACTIONS), 'save-as');
  assert.equal(resolveActionForCombo(bindings, 'Ctrl+S', ACTIONS), 'save');
  assert.equal(resolveActionForCombo(bindings, 'Ctrl+/', ACTIONS), 'fold-branch');
  assert.equal(resolveActionForCombo(bindings, 'Ctrl+Shift+/', ACTIONS), 'unfold-branch');
  assert.equal(resolveActionForCombo(bindings, 'Alt+Z', ACTIONS), '');
  // 清空绑定后不再触发，也不参与冲突
  bindings['link-window'] = '';
  assert.equal(resolveActionForCombo(bindings, 'Alt+L', ACTIONS), '');
  assert.equal(findConflict(bindings, 'switch-window', 'Alt+L', ACTIONS), '');
});

test('预设存取：保存 / 应用 / 覆盖 / 删除的序列化往返；默认方案不可覆盖；坏数据回退默认', () => {
  const bindings = defaultBindings(ACTIONS);
  bindings['switch-window'] = 'Ctrl+Shift+K';
  bindings['link-window'] = '';
  const state = {
    bindings,
    presets: {
      我的方案: { 'switch-window': 'Alt+J', 'link-window': 'Alt+L' },
    },
    activePreset: '我的方案',
  };
  const raw = serializeShortcutState(state);
  const parsed = parseShortcutState(raw, ACTIONS);
  assert.deepEqual(parsed.bindings, bindings);
  assert.equal(parsed.activePreset, '我的方案');
  assert.equal(parsed.presets['我的方案']['switch-window'], 'Alt+J');
  assert.equal(parsed.presets['我的方案']['link-window'], 'Alt+L');
  assert.equal(parsed.presets['我的方案'].save, 'Ctrl+S', '预设缺省动作应补齐默认值');
  // 默认方案名字不能作为自定义预设保存（忽略），「默认方案」只能通过 activePreset 表示
  const p2 = parseShortcutState({
    bindings: {},
    presets: { [DEFAULT_PRESET_NAME]: { save: 'Ctrl+Q' }, '  方案二  ': { save: 'ctrl+q' } },
    activePreset: '不存在的方案',
  }, ACTIONS);
  assert.equal(p2.presets[DEFAULT_PRESET_NAME], undefined);
  assert.equal(p2.presets['方案二'].save, 'Ctrl+Q');
  assert.equal(p2.activePreset, '', '不存在的 activePreset 应清空为自定义');
  // activePreset 为默认方案时保留
  assert.equal(parseShortcutState({ bidings: 1, activePreset: DEFAULT_PRESET_NAME }, ACTIONS).activePreset, DEFAULT_PRESET_NAME);
  // 坏 JSON / 空 → 默认
  const bad = parseShortcutState('{not json', ACTIONS);
  assert.deepEqual(bad.bindings, defaultBindings(ACTIONS));
  assert.equal(bad.activePreset, DEFAULT_PRESET_NAME);
  assert.deepEqual(bad.presets, {});
  // sameBindings
  assert.equal(sameBindings(defaultBindings(ACTIONS), defaultBindings(ACTIONS), ACTIONS), true);
  assert.equal(sameBindings({ ...defaultBindings(ACTIONS), save: 'Ctrl+Q' }, defaultBindings(ACTIONS), ACTIONS), false);
  assert.equal(sameBindings({ save: 'Ctrl+S' }, {}, ACTIONS), true, '缺省项相同算一致');
});
