// 节点内富文本片段（runs）的纯函数工具，浏览器与服务端测试共用
// run: { t: string, b?: true, c?: '#hex', l?: 'mindlink://map:node' | 'https://...', r?: '资源 id（把文档/文件夹/网页链接等资源挂载在文字上）' }

export function runsToPlain(runs) {
  return (runs || []).map((r) => (r && typeof r.t === 'string' ? r.t : '')).join('');
}

export function normalizeRuns(runs) {
  const out = [];
  for (const r of runs || []) {
    if (!r || typeof r.t !== 'string' || !r.t) continue;
    const clean = { t: r.t };
    if (r.b) clean.b = true;
    if (r.c) clean.c = String(r.c);
    if (r.l) clean.l = String(r.l);
    if (r.r) clean.r = String(r.r);
    const last = out[out.length - 1];
    if (
      last &&
      !!last.b === !!clean.b &&
      (last.c || '') === (clean.c || '') &&
      (last.l || '') === (clean.l || '') &&
      (last.r || '') === (clean.r || '')
    ) {
      last.t += clean.t;
    } else {
      out.push(clean);
    }
  }
  return out;
}

export function hasRichFormat(runs) {
  return normalizeRuns(runs).some((r) => r.b || r.c || r.l || r.r);
}

/** 节点上的 rich 若与 topic 文本一致且确实带格式，返回规范化后的 runs；否则 null */
export function validRichForNode(node) {
  if (!node || !Array.isArray(node.rich)) return null;
  const norm = normalizeRuns(node.rich);
  if (!norm.length || !hasRichFormat(norm)) return null;
  if (runsToPlain(norm) !== String(node.topic ?? '')) return null;
  return norm;
}

/**
 * 对 [start, end) 字符区间应用 mutate(runCopy)。
 * mutate 可修改 b/c/l 或删除它们；返回规范化后的新 runs。
 */
export function styleRange(runs, start, end, mutate) {
  const clean = normalizeRuns(runs);
  const total = runsToPlain(clean).length;
  const s = Math.max(0, Math.min(Number(start) || 0, total));
  const e = Math.max(s, Math.min(Number(end) || 0, total));
  const out = [];
  let pos = 0;
  for (const r of clean) {
    const rs = pos;
    const re = pos + r.t.length;
    pos = re;
    if (re <= s || rs >= e) {
      out.push({ ...r });
      continue;
    }
    const ms = Math.max(s, rs);
    const me = Math.min(e, re);
    if (ms > rs) out.push({ ...r, t: r.t.slice(0, ms - rs) });
    const mid = { ...r, t: r.t.slice(ms - rs, me - rs) };
    mutate(mid);
    if (mid.t) out.push(mid);
    if (me < re) out.push({ ...r, t: r.t.slice(me - rs) });
  }
  return normalizeRuns(out);
}

/** 区间内每个字符是否都带某个格式键（用于「加粗/取消加粗」判断） */
export function rangeEvery(runs, start, end, key) {
  const clean = normalizeRuns(runs);
  const total = runsToPlain(clean).length;
  const s = Math.max(0, Math.min(start, total));
  const e = Math.max(s, Math.min(end, total));
  if (e <= s) return false;
  let pos = 0;
  let seen = 0;
  for (const r of clean) {
    const rs = pos;
    const re = pos + r.t.length;
    pos = re;
    if (re <= s || rs >= e) continue;
    const covered = Math.min(re, e) - Math.max(rs, s);
    if (covered <= 0) continue;
    seen += covered;
    if (!r[key]) return false;
  }
  return seen === e - s;
}

/** 去掉某些 run 的链接标记；href 省略则去掉区间内全部链接 */
export function stripLinks(runs, href, start, end) {
  const clean = normalizeRuns(runs);
  const total = runsToPlain(clean).length;
  return styleRange(clean, start ?? 0, end ?? total, (mid) => {
    if (!href || mid.l === href) delete mid.l;
  });
}

// ---------------- 文字手工编辑后的格式 / 链接 / 资源映射 ----------------
// 旧实现只保留公共前后缀的格式，中间被改动的整段都当普通纯文本——只要改到链接文字里一个字，
// 这段文字链接（或行内资源 / 颜色 / 加粗）就整个丢失。
// 现在按字符对齐：
//   · 没改的字符保留原属性；
//   · 被替换的那段按位置比例继承原属性（整段重写链接文字，链接依然在）；
//   · 纯插入继承插入点前一个字符的属性（链接末尾继续打字 = 延续链接；纯文本处插入不会凭空变链接）；
//   · 多行节点且行数不变时逐行映射（改中间那行不会打乱其它行的链接）。
// 属性 = { b, c, l, r }（b 加粗 / c 颜色 / l 链接 / r 行内挂载资源），null = 纯文本。
const ATTR_KEYS = ['b', 'c', 'l', 'r'];

function attrOf(run) {
  if (!run) return null;
  let a = null;
  for (const k of ATTR_KEYS) {
    if (!run[k]) continue;
    if (!a) a = {};
    a[k] = k === 'b' ? true : run[k];
  }
  return a;
}

function sameAttr(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  return !!a.b === !!b.b && (a.c || '') === (b.c || '') && (a.l || '') === (b.l || '') && (a.r || '') === (b.r || '');
}

function expandAttrs(clean) {
  const out = [];
  for (const r of clean) {
    const a = attrOf(r);
    for (let i = 0; i < r.t.length; i++) out.push(a);
  }
  return out;
}

/** 新字符属性数组 → 规范化 runs（相邻同属性合并） */
function attrsToRuns(text, attrs) {
  const out = [];
  let cur = null;
  const flush = (end) => {
    if (!cur || end <= cur.start) return;
    const run = { t: text.slice(cur.start, end) };
    if (cur.a) {
      if (cur.a.b) run.b = true;
      if (cur.a.c) run.c = cur.a.c;
      if (cur.a.l) run.l = cur.a.l;
      if (cur.a.r) run.r = cur.a.r;
    }
    out.push(run);
  };
  for (let i = 0; i < text.length; i++) {
    const a = attrs[i] || null;
    if (cur && sameAttr(cur.a, a)) continue;
    if (cur) flush(i);
    cur = { a, start: i };
  }
  if (cur) flush(text.length);
  return normalizeRuns(out);
}

/** 一段文字 oldText → newText 的逐字符属性映射（未改字符保留属性；替换段按位置继承；纯插入继承前一个字符） */
function mapAttrsSequence(oldText, oldAttrs, newText) {
  const oldLen = oldText.length;
  const newLen = newText.length;
  if (oldText === newText) return oldAttrs.slice();
  if (!newLen) return [];
  if (!oldLen) return new Array(newLen).fill(null);
  // 先裁公共前后缀，缩小 DP 规模（常见「改中间几个字」只剩很少字符）
  let prefix = 0;
  const minLen = Math.min(oldLen, newLen);
  while (prefix < minLen && oldText[prefix] === newText[prefix]) prefix++;
  let suffix = 0;
  while (suffix < minLen - prefix && oldText[oldLen - 1 - suffix] === newText[newLen - 1 - suffix]) suffix++;
  const out = oldAttrs.slice(0, prefix);
  const a = oldText.slice(prefix, oldLen - suffix);
  const aAttrs = oldAttrs.slice(prefix, oldLen - suffix);
  const b = newText.slice(prefix, newLen - suffix);
  const n = a.length, m = b.length;
  if (m) {
    // 不匹配区间：a[oldStart..oldEnd) 对应新字符 count 个（count 为 0 = 纯删除，跳过）
    const fillGap = (oldStart, oldEnd, count) => {
      if (count <= 0) return;
      const oiLen = oldEnd - oldStart;
      if (oiLen <= 0) {
        // 纯插入：优先延续前一个字符的属性（链接末尾打字），前面没有属性再看后一个字符（链接开头打字）
        // 注意 a 是裁掉公共前后缀后的片段：片段开头的前一个字符在 prefix 之前，片段末尾的后一个字符在 suffix 起点
        const prevA = oldStart > 0 ? aAttrs[oldStart - 1] : (prefix > 0 ? oldAttrs[prefix - 1] : null);
        const nextA = oldStart < n ? aAttrs[oldStart] : (prefix + n < oldLen ? oldAttrs[prefix + n] : null);
        const pick = prevA || nextA || null;
        for (let k = 0; k < count; k++) out.push(pick);
      } else {
        // 替换：按位置比例继承被替换段的属性（整段改写链接文字，链接仍在）
        for (let k = 0; k < count; k++) {
          const idx = oldStart + Math.min(oiLen - 1, Math.floor((k * oiLen) / count));
          out.push(aAttrs[idx] || null);
        }
      }
    };
    if (n === 0 || n * m > 400000) {
      fillGap(0, n, m);
    } else {
      // LCS 方向表：dp[i][j] = a[i..] 与 b[j..] 的最长公共子序列长度
      const W = m + 1;
      const dp = new Uint32Array((n + 1) * W);
      for (let i = n - 1; i >= 0; i--) {
        const row = i * W;
        const nextRow = (i + 1) * W;
        const ch = a[i];
        for (let j = m - 1; j >= 0; j--) {
          dp[row + j] = ch === b[j] ? dp[nextRow + j + 1] + 1 : Math.max(dp[nextRow + j], dp[row + j + 1]);
        }
      }
      let i = 0, j = 0, gapOld = 0, gapNew = 0;
      while (i < n && j < m) {
        if (a[i] === b[j] && dp[i * W + j] === dp[(i + 1) * W + (j + 1)] + 1) {
          fillGap(gapOld, i, j - gapNew);
          out.push(aAttrs[i] || null);
          i++; j++;
          gapOld = i; gapNew = j;
        } else if (dp[(i + 1) * W + j] >= dp[i * W + (j + 1)]) {
          i++;
        } else {
          j++;
        }
      }
      fillGap(gapOld, n, m - gapNew);
    }
  }
  for (let k = oldLen - suffix; k < oldLen; k++) out.push(oldAttrs[k] || null);
  return out;
}

/** 多行文字的行级对齐：相同行按行内映射；等行数替换段逐行映射（保住整行链接）；拆行 / 合并行整段按字符映射；新增行纯文本 */
function mapLines(oldLines, oldLineAttrs, newLines) {
  const n = oldLines.length, m = newLines.length;
  const W = m + 1;
  const dp = new Uint32Array((n + 1) * W);
  for (let i = n - 1; i >= 0; i--) {
    const row = i * W;
    const nextRow = (i + 1) * W;
    for (let j = m - 1; j >= 0; j--) {
      dp[row + j] = oldLines[i] === newLines[j]
        ? dp[nextRow + j + 1] + 1
        : Math.max(dp[nextRow + j], dp[row + j + 1]);
    }
  }
  const out = [];
  let i = 0, j = 0, gapI = 0, gapJ = 0;
  // 每输出一行后，若它不是新文本的最后一行，补一个换行符属性（null）
  const emitGap = (oldEnd, newEnd) => {
    const oldCount = oldEnd - gapI;
    const newCount = newEnd - gapJ;
    if (newCount <= 0) return; // 纯删除行：直接丢掉
    if (oldCount === 0) {
      // 新增行：纯文本（null），不凭空继承链接
      for (let k = gapJ; k < newEnd; k++) {
        for (let c = 0; c < newLines[k].length; c++) out.push(null);
        if (k < m - 1) out.push(null);
      }
      return;
    }
    if (oldCount === newCount) {
      // 等行数替换：逐行映射（改中间某行不影响其它行；整行改写的链接行仍保留本行属性）
      for (let k = 0; k < newCount; k++) {
        const mapped = mapAttrsSequence(oldLines[gapI + k], oldLineAttrs[gapI + k], newLines[gapJ + k]);
        for (const a of mapped) out.push(a);
        if (gapJ + k < m - 1) out.push(null);
      }
      return;
    }
    // 行数不等（拆行 / 合并行）：拼成一段按字符映射（内部 \n 由 mapAttrsSequence 生成属性）
    const oldChunk = oldLines.slice(gapI, oldEnd).join('\n');
    const oldAttrs = [];
    for (let k = gapI; k < oldEnd; k++) {
      for (const a of oldLineAttrs[k]) oldAttrs.push(a);
      if (k < oldEnd - 1) oldAttrs.push(null);
    }
    const newChunk = newLines.slice(gapJ, newEnd).join('\n');
    const mapped = mapAttrsSequence(oldChunk, oldAttrs, newChunk);
    for (const a of mapped) out.push(a);
    if (newEnd < m) out.push(null); // gap 最后一行与下一行之间的换行
  };
  while (i < n && j < m) {
    if (oldLines[i] === newLines[j] && dp[i * W + j] === dp[(i + 1) * W + (j + 1)] + 1) {
      emitGap(i, j);
      // 整行文本未变：原样保留该行每个字符的属性
      for (const a of oldLineAttrs[i]) out.push(a);
      if (j < m - 1) out.push(null);
      i++; j++;
      gapI = i; gapJ = j;
    } else if (dp[(i + 1) * W + j] >= dp[i * W + (j + 1)]) {
      i++;
    } else {
      j++;
    }
  }
  emitGap(n, m);
  return out;
}

/**
 * 节点文字被手工编辑后，把 old runs → newText 的改动映射回去：
 * 未改字符保留格式 / 行内链接 / 行内资源；替换段按位置继承；多行按行对齐（改一行不打乱其它行的链接）。
 */
export function diffRuns(runs, newText) {
  const clean = normalizeRuns(runs);
  const old = runsToPlain(clean);
  const next = String(newText ?? '');
  if (old === next) return clean;
  if (!next) return [];
  if (!old) return [{ t: next }];
  const oldAttrs = expandAttrs(clean);
  const oldLines = old.split('\n');
  const newLines = next.split('\n');
  let nextAttrs;
  if (oldLines.length > 1 || newLines.length > 1) {
    const lineAttrs = [];
    let pos = 0;
    for (const line of oldLines) {
      lineAttrs.push(oldAttrs.slice(pos, pos + line.length));
      pos += line.length + 1; // 跳过换行符
    }
    nextAttrs = mapLines(oldLines, lineAttrs, newLines);
  } else {
    nextAttrs = mapAttrsSequence(old, oldAttrs, next);
  }
  return attrsToRuns(next, nextAttrs);
}
