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

/**
 * 节点文字被手工编辑后，把 old runs → newText 的改动映射回去：
 * 保留公共前缀/后缀的格式，只把被替换的中间段当成普通纯文本。
 */
export function diffRuns(runs, newText) {
  const clean = normalizeRuns(runs);
  const old = runsToPlain(clean);
  const next = String(newText ?? '');
  if (old === next) return clean;
  const minLen = Math.min(old.length, next.length);
  let prefix = 0;
  while (prefix < minLen && old[prefix] === next[prefix]) prefix++;
  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    old[old.length - 1 - suffix] === next[next.length - 1 - suffix]
  ) {
    suffix++;
  }
  const before = [];
  const after = [];
  const tailStart = old.length - suffix;
  let pos = 0;
  for (const r of clean) {
    const rs = pos;
    const re = pos + r.t.length;
    pos = re;
    const beforeEnd = Math.min(re, prefix);
    if (beforeEnd > rs) before.push({ ...r, t: r.t.slice(0, beforeEnd - rs) });
    const afterStart = Math.max(rs, tailStart);
    if (re > afterStart) after.push({ ...r, t: r.t.slice(afterStart - rs) });
  }
  const inserted = next.slice(prefix, next.length - suffix);
  const out = [...before];
  if (inserted) out.push({ t: inserted });
  out.push(...after);
  return normalizeRuns(out);
}
