// 快捷键：组合键解析 / 规范化 / 冲突检测 / 预设存取（浏览器与 node 单测共用，不依赖 DOM）
// 组合键规范格式：修饰键按 Ctrl → Alt → Shift 顺序，用 + 连接，最后一个是不带修饰的键名（大写字母 / 数字 / F1 / / 等）
export const SHORTCUTS_STORAGE_KEY = 'weave.shortcuts.v1';
export const DEFAULT_PRESET_NAME = '默认方案';
const MODS = ['Ctrl', 'Alt', 'Shift'];
const MOD_ALIASES = {
  ctrl: 'Ctrl', control: 'Ctrl', cmd: 'Ctrl', command: 'Ctrl', meta: 'Ctrl', '⌘': 'Ctrl',
  alt: 'Alt', option: 'Alt',
  shift: 'Shift',
};

export function isModifierKey(key) {
  return ['Control', 'Shift', 'Alt', 'Meta', 'OS', 'AltGraph'].includes(String(key || ''));
}

/** 键盘事件 → 规范键名（优先用物理键位 e.code，保证 Shift / 不同布局下字母数字一致） */
export function keyNameFromEvent(e) {
  const code = String(e?.code || '');
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (code === 'Slash') return '/';
  if (code === 'Backslash') return '\\';
  if (code === 'BracketLeft') return '[';
  if (code === 'BracketRight') return ']';
  if (code === 'Semicolon') return ';';
  if (code === 'Quote') return "'";
  if (code === 'Comma') return ',';
  if (code === 'Period') return '.';
  if (code === 'Minus') return '-';
  if (code === 'Equal') return '=';
  if (code === 'Backquote') return '`';
  if (code === 'Space') return 'Space';
  if (/^F([1-9]|1[0-2])$/.test(code)) return code;
  if (/^Arrow(Left|Right|Up|Down)$/.test(code)) return code;
  if (/^Numpad[0-9]$/.test(code)) return code.slice(6);
  const key = String(e?.key || '');
  if (!key || isModifierKey(key)) return '';
  if (key === ' ') return 'Space';
  if (key.length === 1) return key.toUpperCase();
  return key;
}

/** 键盘事件 → 规范组合键字符串；只按了修饰键返回 '' */
export function comboFromEvent(e) {
  if (!e) return '';
  const key = keyNameFromEvent(e);
  if (!key) return '';
  const mods = [];
  if (e.ctrlKey || e.metaKey) mods.push('Ctrl');
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey) mods.push('Shift');
  return [...mods, key].join('+');
}

function normalizeKeyToken(input) {
  const s = String(input ?? '').trim();
  if (!s) return '';
  if (s.length === 1) return s.toUpperCase();
  if (/^f([1-9]|1[0-2])$/i.test(s)) return s.toUpperCase();
  const low = s.toLowerCase();
  const named = {
    space: 'Space', tab: 'Tab', enter: 'Enter', escape: 'Escape', backspace: 'Backspace',
    delete: 'Delete', home: 'Home', end: 'End', pageup: 'PageUp', pagedown: 'PageDown', insert: 'Insert',
    arrowleft: 'ArrowLeft', arrowright: 'ArrowRight', arrowup: 'ArrowUp', arrowdown: 'ArrowDown',
    slash: '/',
  };
  if (named[low]) return named[low];
  return '';
}

/** 任意字符串 / 组合键 → 规范格式；无效返回 '' */
export function normalizeCombo(input) {
  const raw = String(input ?? '').trim();
  if (!raw) return '';
  const parts = raw.split('+').map((x) => x.trim()).filter(Boolean);
  if (!parts.length) return '';
  if (parts.length === 1) return normalizeKeyToken(parts[0]);
  const mods = new Set();
  let key = '';
  for (let i = 0; i < parts.length; i += 1) {
    const p = parts[i];
    const low = p.toLowerCase();
    const alias = MOD_ALIASES[low] || MOD_ALIASES[p];
    if (alias) { mods.add(alias); continue; }
    if (i !== parts.length - 1) return ''; // 修饰键后面还有非修饰键 → 非法
    key = normalizeKeyToken(p);
  }
  if (!key) return '';
  return [...MODS.filter((m) => mods.has(m)), key].join('+');
}

/** 展示用文本（目前与规范格式一致；保留函数方便以后按平台美化） */
export function comboLabel(combo) {
  return normalizeCombo(combo);
}

/** 默认绑定：{ actionId: 规范组合键 } */
export function defaultBindings(actions) {
  const out = {};
  for (const a of actions || []) {
    if (!a?.id) continue;
    const c = normalizeCombo(a.defaultKey || '');
    if (c) out[a.id] = c;
    else if (a.defaultKey === '') out[a.id] = '';
  }
  return out;
}

/** 清洗一份绑定表：缺省动作回退默认；显式空串 = 未绑定；非法组合回退默认 */
export function sanitizeBindings(raw, actions) {
  const defaults = defaultBindings(actions);
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const out = {};
  for (const a of actions || []) {
    if (!a?.id) continue;
    if (Object.prototype.hasOwnProperty.call(src, a.id)) {
      const val = src[a.id];
      if (val === '') out[a.id] = '';
      else {
        const norm = normalizeCombo(val);
        out[a.id] = norm || defaults[a.id] || '';
      }
    } else {
      out[a.id] = defaults[a.id] || '';
    }
  }
  return out;
}

/** 冲突检测：同一份绑定表里，combo 是否已被别的动作占用（返回该动作 id，无冲突返回 ''） */
export function findConflict(bindings, actionId, combo, actions) {
  const norm = normalizeCombo(combo);
  if (!norm) return '';
  const table = bindings || {};
  for (const a of actions || []) {
    if (!a?.id || a.id === actionId) continue;
    const other = normalizeCombo(table[a.id]);
    if (other && other === norm) return a.id;
  }
  return '';
}

/** 按组合键找要执行的动作 id（未绑定动作跳过） */
export function resolveActionForCombo(bindings, combo, actions) {
  const norm = normalizeCombo(combo);
  if (!norm) return '';
  const table = bindings || {};
  for (const a of actions || []) {
    if (!a?.id) continue;
    if (normalizeCombo(table[a.id]) === norm) return a.id;
  }
  return '';
}

/** 空状态 */
export function emptyShortcutState(actions) {
  return { bindings: defaultBindings(actions), presets: {}, activePreset: DEFAULT_PRESET_NAME };
}

/** 解析存储的 JSON / 对象 → { bindings, presets, activePreset }（容错：坏数据回退默认） */
export function parseShortcutState(raw, actions) {
  let obj = raw;
  if (typeof raw === 'string') {
    try { obj = raw.trim() ? JSON.parse(raw) : null; } catch { obj = null; }
  }
  const base = emptyShortcutState(actions);
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return base;
  const bindings = sanitizeBindings(obj.bindings, actions);
  const presets = {};
  if (obj.presets && typeof obj.presets === 'object' && !Array.isArray(obj.presets)) {
    for (const [name, table] of Object.entries(obj.presets)) {
      const nm = String(name || '').trim().slice(0, 24);
      if (!nm || nm === DEFAULT_PRESET_NAME) continue;
      presets[nm] = sanitizeBindings(table, actions);
    }
  }
  let activePreset = String(obj.activePreset || '').trim();
  if (activePreset === DEFAULT_PRESET_NAME) activePreset = DEFAULT_PRESET_NAME;
  else if (!activePreset || !presets[activePreset]) activePreset = '';
  return { bindings, presets, activePreset };
}

export function serializeShortcutState(state) {
  return JSON.stringify({
    version: 1,
    bindings: state?.bindings || {},
    presets: state?.presets || {},
    activePreset: state?.activePreset || '',
  });
}

/** 绑定表是否与默认完全一致 */
export function sameBindings(a, b, actions) {
  const na = sanitizeBindings(a, actions);
  const nb = sanitizeBindings(b, actions);
  return (actions || []).every((act) => (na[act.id] || '') === (nb[act.id] || ''));
}
