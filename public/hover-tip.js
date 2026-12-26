// 全局悬停提示：带 data-tip 属性的元素，鼠标移上去（或键盘聚焦）在浮层里即时显示说明文字。
// 约定：说明性内容不要再常驻界面占空间 —— 要么写进元素的 data-tip（悬停可见），要么写进帮助文档。
// 注意：加了 data-tip 的按钮 / 标签不要再写 title，避免出现两份提示（浏览器原生提示更慢且会重复）。
let tipEl = null;
let activeEl = null;
let showTimer = 0;
let bound = false;

function ensureTip() {
  if (tipEl?.isConnected) return tipEl;
  tipEl = document.createElement('div');
  tipEl.id = 'uiHoverTip';
  tipEl.className = 'ui-hover-tip hidden';
  tipEl.setAttribute('role', 'tooltip');
  document.body.appendChild(tipEl);
  return tipEl;
}

function hideTip() {
  clearTimeout(showTimer);
  activeEl = null;
  if (tipEl) tipEl.classList.add('hidden');
}

function placeTip(el) {
  const text = el.getAttribute('data-tip') || '';
  if (!text) { hideTip(); return; }
  const tip = ensureTip();
  if (tip.textContent !== text) tip.textContent = text;
  tip.classList.remove('hidden');
  const r = el.getBoundingClientRect();
  const gap = 6;
  const margin = 8;
  let left = r.left + r.width / 2 - tip.offsetWidth / 2;
  left = Math.max(margin, Math.min(left, window.innerWidth - tip.offsetWidth - margin));
  let top = r.bottom + gap;
  if (top + tip.offsetHeight > window.innerHeight - margin) {
    top = Math.max(margin, r.top - tip.offsetHeight - gap);
  }
  tip.style.left = Math.round(left) + 'px';
  tip.style.top = Math.round(top) + 'px';
}

function showTip(el) {
  if (activeEl === el) return;
  activeEl = el;
  clearTimeout(showTimer);
  showTimer = setTimeout(() => { if (activeEl === el) placeTip(el); }, 70);
}

function tipTarget(node) {
  const el = node?.nodeType === 1 ? node : node?.parentElement;
  return el?.closest?.('[data-tip]') || null;
}

/** 在页面启动时调用一次（重复调用无副作用） */
export function initHoverTips() {
  if (bound || typeof document === 'undefined') return;
  bound = true;
  document.addEventListener('mouseover', (e) => {
    const el = tipTarget(e.target);
    if (!el) { if (activeEl) hideTip(); return; }
    showTip(el);
  });
  document.addEventListener('mouseout', (e) => {
    if (!activeEl) return;
    if (tipTarget(e.relatedTarget) === activeEl) return;
    hideTip();
  });
  // 键盘聚焦按钮 / 标题时同样出现提示；输入框不弹，避免打断输入
  document.addEventListener('focusin', (e) => {
    const el = tipTarget(e.target);
    if (el && !/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) showTip(el);
  });
  document.addEventListener('focusout', () => hideTip());
  document.addEventListener('mousedown', hideTip, true);
  document.addEventListener('contextmenu', hideTip, true);
  document.addEventListener('wheel', hideTip, true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideTip(); }, true);
  document.addEventListener('scroll', hideTip, true);
  window.addEventListener('resize', hideTip);
  window.addEventListener('blur', hideTip);
}
