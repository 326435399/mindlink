// 离线知识点导出：把任意节点子树 / 整张知识图谱打包成一个自包含 HTML（单文件）
// · 手机 / 电脑直接用浏览器打开即可离线查看（不依赖 Neuron、不联网、无外部 CSS/JS）
// · 内嵌：富文本、备注、标记、标签、图片（base64）、Markdown / TXT / Word 文档正文、小视频（base64）、PDF（base64 下载）
// · 链接：本包内节点互跳（#锚点）、外部网页链接；跨文件 / 子树外节点显示为不可点引用
// · 防爆内存：单个较大附件超过预算时跳过并明确提示，不阻断整份导出
import fs from 'node:fs';
import { validRichForNode, runsToPlain } from '../public/rich-runs.js';

const MAX_TOTAL_EMBED_BYTES = 32 * 1024 * 1024;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_VIDEO_BYTES = 12 * 1024 * 1024;
const MAX_FILE_BYTES = 10 * 1024 * 1024;

const HTML_ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => HTML_ESC[c]);
}

function safeId(id) {
  return encodeURIComponent(String(id ?? '')).replace(/%/g, '_').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 120) || 'n';
}

function formatSize(n) {
  const v = Number(n) || 0;
  if (v < 1024) return v + ' B';
  if (v < 1024 * 1024) return (v / 1024).toFixed(1) + ' KB';
  if (v < 1024 * 1024 * 1024) return (v / (1024 * 1024)).toFixed(1) + ' MB';
  return (v / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
}

function collectIds(node, set = new Set()) {
  if (!node) return set;
  set.add(String(node.id));
  for (const c of node.children || []) collectIds(c, set);
  return set;
}

function findNode(root, id) {
  if (!root) return null;
  if (String(root.id) === String(id)) return root;
  for (const c of root.children || []) {
    const hit = findNode(c, id);
    if (hit) return hit;
  }
  return null;
}

function countNodes(node) {
  if (!node) return 0;
  let n = 1;
  for (const c of node.children || []) n += countNodes(c);
  return n;
}

function plainTopic(node) {
  const rich = validRichForNode(node);
  return rich ? runsToPlain(rich) : String(node?.topic ?? '');
}

function nodeTags(node) {
  if (!Array.isArray(node?.tags)) return [];
  return node.tags.map((t) => (typeof t === 'string' ? t : (t?.text || ''))).map((s) => String(s).trim()).filter(Boolean);
}

function isHttpUrl(s) {
  return /^https?:\/\//i.test(String(s || ''));
}

function htmlBodyOf(full) {
  const m = /<body[^>]*>([\s\S]*)<\/body>/i.exec(String(full || ''));
  return m ? m[1] : String(full || '');
}

function linkTarget(rawHref, ctx) {
  const href = String(rawHref || '').trim();
  if (!href) return null;
  if (isHttpUrl(href)) return { external: true, href };
  if (href.startsWith('mindlink://')) {
    const raw = href.slice('mindlink://'.length);
    const sep = raw.indexOf(':');
    if (sep <= 0) return null;
    const mapId = raw.slice(0, sep);
    const nodeId = raw.slice(sep + 1);
    return nodeRefInfo(mapId, nodeId, ctx);
  }
  return null;
}

function nodeRefInfo(mapId, nodeId, ctx) {
  if (mapId === ctx.mapId && ctx.includeIds.has(String(nodeId))) {
    return { internal: true, href: '#sec-' + safeId(nodeId), nodeId };
  }
  const title = ctx.lookupTopic(mapId, nodeId);
  const mapTitle = ctx.lookupMapTitle(mapId);
  return {
    internal: false,
    label: title || '（未知节点）',
    note: mapId === ctx.mapId ? '（本分支外，未包含在本次导出）' : `（其他文件${mapTitle ? '《' + mapTitle + '》' : ''}，未包含在本次导出）`,
  };
}

function renderRich(node, ctx) {
  const rich = validRichForNode(node);
  if (!rich) return escapeHtml(String(node?.topic ?? ''));
  return rich.map((r) => {
    let html = escapeHtml(r.t);
    const color = /^#[0-9a-f]{3,8}$/i.test(String(r.c || '')) ? r.c : '';
    if (r.b) html = `<strong>${html}</strong>`;
    if (color) html = `<span style="color:${color}">${html}</span>`;
    if (r.l) {
      const target = linkTarget(r.l, ctx);
      if (target?.external) html = `<a href="${escapeHtml(target.href)}" target="_blank" rel="noopener noreferrer">${html}</a>`;
      else if (target?.internal) html = `<a class="jump" href="${escapeHtml(target.href)}">${html}</a>`;
      else if (target?.label) html = `<span class="ref-out" title="未包含在离线包里">${html}<sup>↗</sup></span>`;
    }
    return html;
  }).join('');
}

export async function buildOfflineHtml(vault, { mapId, nodeId = null, now = new Date() } = {}) {
  if (!mapId) throw Object.assign(new Error('缺少 mapId'), { status: 400 });
  const rec = vault.get(mapId);
  if (!rec) throw Object.assign(new Error('知识图谱不存在'), { status: 404 });
  const rootAll = rec.data?.nodeData;
  if (!rootAll) throw Object.assign(new Error('知识图谱内容为空'), { status: 404 });
  let root = rootAll;
  if (nodeId) {
    root = findNode(rootAll, nodeId);
    if (!root) throw Object.assign(new Error('节点不存在'), { status: 404 });
  }
  const includeIds = collectIds(root);
  const mapTitle = String(rec.title || '未命名');
  const rootTitle = plainTopic(root).trim() || mapTitle;

  // 跨文件 / 子树外链接名称解析（只读已加载的 vault；不强行加载其它大图）
  const mapTitleCache = new Map([[mapId, mapTitle]]);
  const topicCache = new Map();
  const lookupMapTitle = (id) => {
    if (mapTitleCache.has(id)) return mapTitleCache.get(id);
    const m = vault.maps?.get?.(id);
    const title = m?.title || '';
    mapTitleCache.set(id, title);
    return title;
  };
  const lookupTopic = (mid, nid) => {
    const key = mid + ':' + nid;
    if (topicCache.has(key)) return topicCache.get(key);
    let title = '';
    if (mid === mapId) {
      const n = findNode(rootAll, nid);
      title = n ? plainTopic(n) : '';
    } else {
      const m = vault.maps?.get?.(mid);
      const n = m ? findNode(m.data?.nodeData, nid) : null;
      title = n ? plainTopic(n) : '';
    }
    topicCache.set(key, title);
    return title;
  };

  const budget = { used: 0, max: MAX_TOTAL_EMBED_BYTES, embedded: 0, skipped: [] };
  const assetCache = new Map();

  function assetFromUrl(rawUrl) {
    const raw = String(rawUrl || '').trim();
    const pathOnly = raw.split(/[?#]/)[0];
    const m = pathOnly.match(/(?:^|\/)(?:assets\/)?([a-f0-9]{8,64}\.[a-z0-9]{2,5})$/i);
    if (!m) return null;
    const asset = vault.assetPath(m[1]);
    if (!asset || !fs.existsSync(asset.path)) return null;
    return { name: m[1], path: asset.path, mime: asset.mime, size: fs.statSync(asset.path).size };
  }

  const ctx = { mapId, includeIds, lookupTopic, lookupMapTitle, budget, assetCache, assetFromUrl, rootTitle, mapTitle };

  /** 内嵌二进制附件（图片 / 视频 / PDF 等）：带单文件与总预算控制，超限记录为跳过 */
  function embedAsset(rawUrl, { maxBytes, label, kind }) {
    const raw = String(rawUrl || '');
    if (!raw) return { skip: '附件地址为空' };
    if (raw.startsWith('data:')) {
      return { dataUrl: raw, size: Math.round(raw.length * 0.75) };
    }
    if (/^https?:\/\//i.test(raw)) return { external: raw };
    if (assetCache.has(raw)) return assetCache.get(raw);
    const asset = assetFromUrl(raw);
    if (!asset) {
      const miss = { missing: true };
      assetCache.set(raw, miss);
      return miss;
    }
    if (asset.size > maxBytes || budget.used + asset.size > budget.max) {
      const reason = asset.size > maxBytes ? `超过单文件上限 ${formatSize(maxBytes)}` : `超过离线包总量上限 ${formatSize(budget.max)}`;
      const skipped = { skipped: true, size: asset.size, reason, label: label || asset.name, kind };
      budget.skipped.push({ label: skipped.label, size: asset.size, reason });
      assetCache.set(raw, skipped);
      return skipped;
    }
    let buf;
    try { buf = fs.readFileSync(asset.path); } catch { return { missing: true }; }
    budget.used += buf.length;
    budget.embedded += 1;
    const out = { dataUrl: `data:${asset.mime || 'application/octet-stream'};base64,${buf.toString('base64')}`, size: buf.length, name: asset.name, mime: asset.mime };
    assetCache.set(raw, out);
    return out;
  }

  function mediaFileName(item) {
    const raw = String(item?.url || '');
    if (/^data:/i.test(raw)) return '';
    const pathOnly = raw.split(/[?#]/)[0];
    const tail = pathOnly.split('/').pop() || '';
    return tail;
  }

  async function renderDoc(item) {
    const fileName = mediaFileName(item) || item?.name || '';
    const name = escapeHtml(item?.name || item?.title || fileName || '文档');
    let preview = null;
    try {
      if (fileName) preview = await vault.previewAsset(fileName);
    } catch (err) {
      preview = { kind: 'unsupported', message: err?.message || '无法内置预览' };
    }
    if (preview?.kind === 'html') {
      return `<details class="res res-doc" open><summary>📝 ${name}</summary><div class="doc-body">${htmlBodyOf(preview.html)}</div></details>`;
    }
    if (preview?.kind === 'text') {
      return `<details class="res res-doc" open><summary>📄 ${name}</summary><pre class="doc-text">${escapeHtml(preview.text || '')}</pre></details>`;
    }
    if (preview?.kind === 'pdf') {
      const emb = embedAsset(item?.url, { maxBytes: MAX_FILE_BYTES, label: item?.name || fileName, kind: 'pdf' });
      if (emb?.dataUrl) {
        return `<div class="res res-file"><span class="res-ico">📕</span><a href="${emb.dataUrl}" download="${name}.pdf">${name}</a><span class="res-meta">PDF 原件已内嵌（${formatSize(emb.size || 0)}），点击打开 / 下载</span></div>`;
      }
      if (emb?.skipped) return renderSkipped(emb, '📕', name);
      if (emb?.external) return `<div class="res res-file"><span class="res-ico">📕</span><a href="${escapeHtml(emb.external)}" target="_blank" rel="noopener">${name}</a><span class="res-meta">PDF 外链（需联网）</span></div>`;
      return `<div class="res res-file"><span class="res-ico">📕</span><span>${name}</span><span class="res-meta">${escapeHtml(preview?.message || '原文件缺失，无法内嵌')}</span></div>`;
    }
    // 旧版 .doc / 其它未知类型 / 读取失败：尝试提供可下载内嵌或明确提示
    const emb = embedAsset(item?.url, { maxBytes: MAX_FILE_BYTES, label: item?.name || fileName, kind: 'file' });
    if (emb?.dataUrl) {
      return `<div class="res res-file"><span class="res-ico">📎</span><a href="${emb.dataUrl}" download="${escapeHtml(item?.name || fileName || '附件')}">${name}</a><span class="res-meta">已内嵌原件（${formatSize(emb.size || 0)}），点击下载查看</span></div>`;
    }
    if (emb?.skipped) return renderSkipped(emb, '📎', name);
    return `<div class="res res-file"><span class="res-ico">📎</span><span>${name}</span><span class="res-meta">${escapeHtml(preview?.message || '该类型暂不支持离线预览')}</span></div>`;
  }

  function renderSkipped(emb, icon, nameHtml) {
    return `<div class="res res-skip"><span class="res-ico">${icon}</span><span>${nameHtml}</span><span class="res-meta">未内嵌：${escapeHtml(emb.reason || '文件较大')}（${formatSize(emb.size || 0)}）</span></div>`;
  }

  async function renderMediaItem(item) {
    const kind = String(item?.kind || '').toLowerCase();
    const nameHtml = escapeHtml(item?.name || item?.title || '');

    if (kind === 'image') {
      const emb = embedAsset(item?.url, { maxBytes: MAX_IMAGE_BYTES, label: item?.name || '图片', kind: 'image' });
      if (emb?.dataUrl) return `<figure class="node-img"><img loading="lazy" src="${emb.dataUrl}" alt="${nameHtml}"></figure>`;
      if (emb?.skipped) return `<div class="res res-skip"><span class="res-ico">🖼</span><span>${nameHtml || '图片'}</span><span class="res-meta">未内嵌：${escapeHtml(emb.reason)}（${formatSize(emb.size || 0)}）</span></div>`;
      return `<div class="res res-file"><span class="res-ico">🖼</span><span>${nameHtml || '图片'}</span><span class="res-meta">图片缺失</span></div>`;
    }
    if (kind === 'video') {
      const emb = embedAsset(item?.url, { maxBytes: MAX_VIDEO_BYTES, label: item?.name || '视频', kind: 'video' });
      if (emb?.dataUrl) {
        return `<div class="res res-video"><video controls playsinline preload="metadata" src="${emb.dataUrl}"></video>${nameHtml ? `<div class="res-name">🎬 ${nameHtml}</div>` : ''}</div>`;
      }
      if (emb?.skipped) return `<div class="res res-skip"><span class="res-ico">🎬</span><span>${nameHtml || '视频'}</span><span class="res-meta">未内嵌：${escapeHtml(emb.reason)}（${formatSize(emb.size || 0)}）</span></div>`;
      return `<div class="res res-skip"><span class="res-ico">🎬</span><span>${nameHtml || '视频'}</span><span class="res-meta">视频文件缺失，未内嵌</span></div>`;
    }
    if (kind === 'url') {
      const url = String(item?.url || '');
      const title = escapeHtml(item?.title || item?.name || url);
      return `<a class="res res-url" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer"><span class="res-ico">▶</span><span>${title}</span><span class="res-meta">外部视频链接（需联网）</span></a>`;
    }
    return renderDoc(item);
  }

  function renderLinkList(node) {
    const resolved = rec.resolvedLinks?.[node.id];
    const links = Array.isArray(resolved) ? resolved : [];
    if (!links.length) return '';
    const items = [];
    const seen = new Set();
    for (const l of links) {
      if (!l) continue;
      let html = '';
      if (l.type === 'url' && l.url) {
        const key = 'url:' + l.url;
        if (seen.has(key)) continue;
        seen.add(key);
        html = `<a href="${escapeHtml(l.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(l.label || l.url)}</a>`;
      } else if (l.type === 'node' && l.mapId && l.nodeId) {
        const key = 'node:' + l.mapId + ':' + l.nodeId;
        if (seen.has(key)) continue;
        seen.add(key);
        const info = nodeRefInfo(l.mapId, l.nodeId, ctx);
        const label = escapeHtml(l.label || info.label || '节点');
        if (info.internal) html = `<a class="jump" href="${escapeHtml(info.href)}">${label}</a>`;
        else html = `<span class="ref-out">${label}${escapeHtml(l.mapTitle ? ' · 《' + l.mapTitle + '》' : '')}${escapeHtml(info.note || '')}</span>`;
      }
      if (html) items.push(`<li>${html}</li>`);
    }
    if (!items.length) return '';
    return `<div class="links"><span class="links-title">🔗 关联</span><ul>${items.join('')}</ul></div>`;
  }

  async function renderNode(node, depth) {
    const plain = plainTopic(node);
    const searchParts = [plain, String(node.note || ''), node.mark || '', nodeTags(node).join(' ')].filter(Boolean);
    const mark = typeof node.mark === 'string' && node.mark.trim() ? node.mark.trim() : '';
    const tags = nodeTags(node);
    const hTag = depth === 0 ? 'h2' : depth === 1 ? 'h3' : 'h4';
    let bodyHtml = '';

    if (node.note && String(node.note).trim()) {
      bodyHtml += `<div class="note">${escapeHtml(node.note)}</div>`;
    }
    if (node.image?.url) {
      const emb = embedAsset(node.image.url, { maxBytes: MAX_IMAGE_BYTES, label: plain || '图片', kind: 'image' });
      if (emb?.dataUrl) {
        bodyHtml += `<figure class="node-img"><img loading="lazy" src="${emb.dataUrl}" alt="${escapeHtml(plain || '图片')}"></figure>`;
      } else if (emb?.skipped) {
        bodyHtml += `<div class="res res-skip"><span class="res-ico">🖼</span><span>图片</span><span class="res-meta">未内嵌：${escapeHtml(emb.reason)}（${formatSize(emb.size || 0)}）</span></div>`;
        searchParts.push('图片');
      } else if (emb?.external) {
        bodyHtml += `<figure class="node-img"><img loading="lazy" src="${escapeHtml(emb.external)}" alt="${escapeHtml(plain || '图片')}"><figcaption>外部图片（需联网）</figcaption></figure>`;
      } else {
        bodyHtml += `<div class="res res-skip"><span class="res-ico">🖼</span><span>图片</span><span class="res-meta">图片缺失</span></div>`;
      }
    }
    for (const item of Array.isArray(node.media) ? node.media : []) {
      try {
        bodyHtml += await renderMediaItem(item);
      } catch (err) {
        bodyHtml += `<div class="res res-skip"><span class="res-ico">📎</span><span>${escapeHtml(item?.name || '附件')}</span><span class="res-meta">处理失败：${escapeHtml(err?.message || err)}</span></div>`;
      }
      searchParts.push(item?.name || item?.title || '');
    }
    bodyHtml += renderLinkList(node);

    const badges = [];
    if (mark) badges.push(`<span class="badge mark">🏷 ${escapeHtml(mark)}</span>`);
    for (const t of tags) badges.push(`<span class="badge tag">#${escapeHtml(t)}</span>`);

    const childArr = Array.isArray(node.children) ? node.children : [];
    let kidsHtml = '';
    if (childArr.length) {
      const inner = [];
      for (const child of childArr) inner.push(await renderNode(child, depth + 1));
      kidsHtml = `<details class="kids" open><summary>子节点 ${childArr.length} 个</summary><div class="kids-body">${inner.join('\n')}</div></details>`;
    }
    const searchText = searchParts.join(' ').replace(/\s+/g, ' ').trim().slice(0, 3000).toLowerCase();
    return `<section class="node depth-${Math.min(depth, 6)}" id="sec-${safeId(node.id)}" data-node-id="${escapeHtml(node.id)}" data-search="${escapeHtml(searchText)}">
  <div class="node-head"><${hTag}>${renderRich(node, ctx)}</${hTag}>${badges.length ? `<div class="badges">${badges.join('')}</div>` : ''}</div>
  ${bodyHtml}
  ${kidsHtml}
</section>`;
  }

  const rootHtml = await renderNode(root, 0);
  const total = countNodes(root);
  const exportedAt = now instanceof Date ? now : new Date(now);
  const stamp = exportedAt.toLocaleString('zh-CN', { hour12: false });
  const escTitle = escapeHtml(rootTitle);
  const escMapTitle = escapeHtml(mapTitle);
  const scopeText = nodeId ? `节点分支「${escTitle}」` : `整张知识图谱「${escMapTitle}」`;

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="generator" content="Neuron Offline Export">
<meta name="color-scheme" content="light">
<title>${escTitle} · 离线知识点</title>
<style>
:root{--bg:#edf3ee;--panel:#fff;--panel2:#f7fbf8;--ink:#1f2d25;--muted:#5f7568;--border:#d3e1d7;--accent:#3f8f63;--accent-strong:#2f7a52;--accent-soft:#e6f2ea;--mark:#b45309;--shadow:0 4px 18px rgba(25,60,40,.08)}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--ink);font-family:"PingFang SC","Microsoft YaHei","Noto Sans SC",system-ui,-apple-system,sans-serif;font-size:15px;line-height:1.75}
.top{position:sticky;top:0;z-index:20;background:rgba(237,243,238,.96);backdrop-filter:blur(8px);border-bottom:1px solid var(--border);padding:10px 14px 8px}
.top-inner{max-width:820px;margin:0 auto}
.kicker{font-size:11.5px;letter-spacing:.4px;color:var(--accent-strong);font-weight:700;margin-bottom:2px}
.top h1{margin:0;font-size:19px;line-height:1.35;overflow-wrap:anywhere}
.meta{font-size:12px;color:var(--muted);margin-top:3px}
.search-row{display:flex;gap:8px;align-items:center;margin-top:8px}
.search-row input{flex:1;min-width:0;height:34px;border:1px solid var(--border);border-radius:17px;background:#fff;padding:0 14px;font:inherit;font-size:14px;color:var(--ink);outline:none}
.search-row input:focus{border-color:var(--accent);box-shadow:0 0 0 3px rgba(63,143,99,.14)}
.search-row button{height:34px;border:1px solid var(--border);border-radius:17px;background:#fff;color:var(--accent-strong);font:inherit;font-size:12.5px;padding:0 11px;cursor:pointer;white-space:nowrap}
.status{font-size:12px;color:var(--muted);margin-top:4px;min-height:16px}
.wrap{max-width:820px;margin:0 auto;padding:14px 12px 96px}
.node{background:var(--panel);border:1px solid var(--border);border-radius:12px;padding:13px 14px 12px;margin:10px 0;box-shadow:var(--shadow);scroll-margin-top:128px;overflow-wrap:anywhere}
.node.depth-0{background:linear-gradient(180deg,#fff,#fbfefc);border-color:#c7ddd0}
.node-head h2,.node-head h3,.node-head h4{margin:0;line-height:1.4;font-weight:650;color:#20372a}
.node-head h2{font-size:19px}.node-head h3{font-size:16.5px}.node-head h4{font-size:15px}
.node-head strong{font-weight:750}
.badges{display:flex;flex-wrap:wrap;gap:5px;margin-top:6px}
.badge{display:inline-flex;align-items:center;gap:3px;padding:1px 8px;border-radius:999px;font-size:11.5px;line-height:1.6}
.badge.mark{background:#fff4dc;color:var(--mark);border:1px solid #f4d7a4}
.badge.tag{background:var(--accent-soft);color:var(--accent-strong);border:1px solid #c6e0d0}
.note{margin-top:8px;padding:8px 11px;background:var(--panel2);border-left:3px solid #9fc9b0;border-radius:0 8px 8px 0;color:#31483a;white-space:pre-wrap;font-size:14px}
.node-img{margin:9px 0 0;text-align:center}
.node-img img{max-width:100%;height:auto;border-radius:8px;border:1px solid var(--border);background:#fff;cursor:zoom-in;vertical-align:middle}
.node-img figcaption{font-size:11.5px;color:var(--muted);margin-top:3px}
.res{margin-top:8px;border:1px solid var(--border);border-radius:9px;background:var(--panel2);overflow:hidden}
.res-video video{display:block;width:100%;max-height:62vh;background:#000}
.res-name{font-size:12px;color:var(--muted);padding:4px 9px;border-top:1px solid var(--border)}
.res-url,.res-file{display:flex;align-items:center;gap:7px;padding:8px 10px;color:var(--accent-strong);text-decoration:none;font-size:13.5px;flex-wrap:wrap}
.res-url:hover,.res-file a:hover{background:var(--accent-soft)}
.res-file a{color:var(--accent-strong);font-weight:600}
.res-ico{flex:none}
.res-meta{font-size:11.5px;color:var(--muted);font-weight:400}
.res-skip{display:flex;align-items:center;gap:7px;padding:8px 10px;font-size:13px;color:#7a5a1e;background:#fff8e8;border-color:#f0d9a8;flex-wrap:wrap}
.res-doc>summary{cursor:pointer;padding:8px 10px;font-size:13px;font-weight:600;color:var(--accent-strong);background:#f1f8f3;user-select:none}
.doc-body{padding:4px 12px 12px;border-top:1px solid var(--border);background:#fff;font-size:14px}
.doc-body h1{font-size:19px}.doc-body h2{font-size:17px}.doc-body h3{font-size:15px}
.doc-body h1,.doc-body h2,.doc-body h3,.doc-body h4{line-height:1.4;margin:.9em 0 .4em;color:#20372a}
.doc-body p{margin:.5em 0}
.doc-body img{max-width:100%;height:auto;border-radius:6px}
.doc-body code{background:#eef4f0;border-radius:4px;padding:1px 4px;font-family:Consolas,Menlo,monospace;font-size:.9em;color:#28573f}
.doc-body pre{background:#f4f9f5;border:1px solid #e0ece3;border-radius:8px;padding:9px 11px;overflow:auto;font-size:12.5px}
.doc-body blockquote{margin:.7em 0;padding:4px 11px;border-left:3px solid #a9cdb8;background:#f4f9f5;color:#456050;border-radius:0 6px 6px 0}
.doc-body table{border-collapse:collapse;display:block;overflow-x:auto;margin:.7em 0;font-size:13px}
.doc-body th,.doc-body td{border:1px solid #cfe0d5;padding:5px 8px;text-align:left}
.doc-body th{background:#eef6f1}
.doc-body a{color:var(--accent)}
.doc-text{margin:0;padding:10px 12px;background:#fff;border-top:1px solid var(--border);white-space:pre-wrap;font:13px/1.7 Consolas,Menlo,"PingFang SC",monospace;overflow-x:auto}
.links{margin-top:9px;font-size:13px}
.links-title{font-size:12px;color:var(--muted);font-weight:600}
.links ul{margin:3px 0 0;padding-left:19px}
.links li{margin:2px 0}
.links a,.doc-body a{color:var(--accent-strong)}
.ref-out{color:#7a8a80;border-bottom:1px dashed #b9c9bf}
.kids{margin-top:10px;border-top:1px dashed #dbe8df;padding-top:7px}
.kids>summary{cursor:pointer;font-size:12px;color:var(--muted);user-select:none;outline:none}
.kids-body{margin-left:5px;padding-left:10px;border-left:2px solid #dcebe2}
.kids-body>.node{margin:9px 0 0;box-shadow:none;border-color:#dde9e1;background:#fcfefd}
.kids-body .kids-body{margin-left:2px;padding-left:9px}
.hide{display:none!important}
.footer{max-width:820px;margin:0 auto;padding:0 14px 40px;color:var(--muted);font-size:12px;line-height:1.7}
.to-top{position:fixed;right:14px;bottom:calc(16px + env(safe-area-inset-bottom));z-index:25;width:42px;height:42px;border-radius:50%;border:1px solid #b9d8c4;background:#fff;color:var(--accent-strong);font-size:18px;box-shadow:var(--shadow);cursor:pointer;display:none}
.to-top.show{display:block}
#imgViewer{position:fixed;inset:0;z-index:60;background:rgba(10,18,13,.9);display:none;align-items:center;justify-content:center;padding:12px;cursor:zoom-out}
#imgViewer.open{display:flex}
#imgViewer img{max-width:100%;max-height:100%;object-fit:contain;border-radius:6px}
@media (max-width:480px){.wrap{padding:10px 8px 90px}.node{padding:11px 11px 10px;border-radius:11px}.top h1{font-size:17px}}
@media print{.top{position:static;background:#fff}.search-row,.status,.to-top{display:none}.node{box-shadow:none;break-inside:avoid}.kids{display:block}}
</style>
</head>
<body>
<header class="top">
  <div class="top-inner">
    <div class="kicker">NEURON · 离线知识点</div>
    <h1>${escTitle}</h1>
    <div class="meta">${scopeText} · 来自《${escMapTitle}》 · ${total} 个节点 · 导出于 ${escapeHtml(stamp)}</div>
    <div class="search-row"><input id="q" type="search" placeholder="搜索这份离线知识点…" autocomplete="off"><button id="qClear" type="button">清空</button></div>
    <div class="status" id="searchStatus"></div>
  </div>
</header>
<main class="wrap" id="doc">
${rootHtml}
</main>
<footer class="footer">由 Neuron 导出 · 单文件自包含 HTML，可直接发到手机用浏览器离线打开（图片 / 文档 / 视频已尽量内嵌，外部链接需联网）。</footer>
<button class="to-top" id="toTop" type="button" aria-label="回到顶部">↑</button>
<div id="imgViewer" role="dialog" aria-label="放大预览"><img alt=""></div>
<script>
(function(){
  var q=document.getElementById('q'), st=document.getElementById('searchStatus'), clearBtn=document.getElementById('qClear');
  function directKids(node){ var k=node.querySelector(':scope > .kids'); if(!k) return []; var b=k.querySelector(':scope > .kids-body'); return b ? Array.prototype.slice.call(b.children).filter(function(x){return x.classList.contains('node');}) : []; }
  function filterNode(node, term){
    var own=(node.getAttribute('data-search')||'').indexOf(term)>=0, childHit=false;
    directKids(node).forEach(function(c){ if(filterNode(c,term)) childHit=true; });
    var show=!term || own || childHit;
    node.classList.toggle('hide', !show);
    if(term && childHit){ var d=node.querySelector(':scope > .kids'); if(d) d.open=true; }
    return show;
  }
  function applyFilter(){
    var term=(q.value||'').trim().toLowerCase();
    var roots=Array.prototype.slice.call(document.querySelectorAll('#doc > .node'));
    roots.forEach(function(r){ filterNode(r,term); });
    if(!term){ st.textContent=''; return; }
    var n=document.querySelectorAll('#doc .node:not(.hide)').length;
    st.textContent = n ? ('找到 '+n+' 个相关知识点') : '没有找到匹配的知识点';
  }
  q.addEventListener('input', applyFilter);
  clearBtn.addEventListener('click', function(){ q.value=''; applyFilter(); q.focus(); });
  var viewer=document.getElementById('imgViewer'), vimg=viewer.querySelector('img');
  document.getElementById('doc').addEventListener('click', function(e){
    var img=e.target.closest ? e.target.closest('.node-img img') : null;
    if(!img) return;
    var src=img.getAttribute('src'); if(!src) return;
    vimg.src=src; vimg.alt=img.alt||''; viewer.classList.add('open');
  });
  viewer.addEventListener('click', function(){ viewer.classList.remove('open'); vimg.removeAttribute('src'); });
  document.addEventListener('keydown', function(e){
    if(e.key==='Escape'){ if(viewer.classList.contains('open')){ viewer.classList.remove('open'); vimg.removeAttribute('src'); } else if(document.activeElement===q){ q.blur(); } }
  });
  var topBtn=document.getElementById('toTop');
  window.addEventListener('scroll', function(){ topBtn.classList.toggle('show', window.scrollY>600); }, {passive:true});
  topBtn.addEventListener('click', function(){ window.scrollTo({top:0,behavior:'smooth'}); });
  // 内部锚点跳转后自动展开被折叠的父级
  document.addEventListener('click', function(e){
    var a=e.target.closest ? e.target.closest('a[href^="#sec-"]') : null;
    if(!a) return;
    var id=a.getAttribute('href').slice(1); var el=document.getElementById(id);
    if(!el) return;
    var p=el.parentElement;
    while(p && p!==document.body){ if(p.tagName==='DETAILS') p.open=true; p=p.parentElement; }
  });
})();
</script>
</body>
</html>
`;

  return {
    html,
    title: rootTitle,
    mapTitle,
    mapId,
    nodeId: nodeId || null,
    nodeCount: total,
    bytes: Buffer.byteLength(html, 'utf8'),
    embeddedAssets: budget.embedded,
    skippedAssets: budget.skipped,
    exportedAt: exportedAt.toISOString(),
  };
}

export function offlineExportFileName(title, suffix = '离线知识点') {
  const base = String(title || '未命名').replace(/[\\/:*?"<>|\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) || '未命名';
  return `${base}-${suffix}.html`;
}

