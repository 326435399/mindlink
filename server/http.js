// HTTP 服务：静态资源 + JSON API
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { Vault, atomicWriteFileSync } from './vault.js';
import { readXmindClipboard } from './xmind-clipboard.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const VENDOR_DIR = path.join(ROOT, 'node_modules', 'mind-elixir', 'dist');
const VENDOR_FILES = new Set(['MindElixir.js', 'MindElixir.css', 'i18n.js']);
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.mp4': 'video/mp4',
  '.m4v': 'video/x-m4v',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.ts': 'video/mp2t',
  '.m2ts': 'video/mp2t',
  '.mts': 'video/mp2t',
  '.mov': 'video/quicktime',
  '.avi': 'video/x-msvideo',
  '.wmv': 'video/x-ms-wmv',
  '.flv': 'video/x-flv',
  '.ogv': 'video/ogg',
  '.ogg': 'video/ogg',
  '.3gp': 'video/3gpp',
  '.mpg': 'video/mpeg',
  '.mpeg': 'video/mpeg',
};
const MAX_BODY = 200 * 1024 * 1024;
// 视频等附件：流式写入临时文件（不占内存），默认上限 20GB，可用环境变量 MINDLINK_MAX_UPLOAD_MB 调整
const MAX_UPLOAD_MB = Math.max(1, Number(process.env.MINDLINK_MAX_UPLOAD_MB) || 20480);
const MAX_UPLOAD_BYTES = MAX_UPLOAD_MB * 1024 * 1024;
const MAX_UPLOAD_LABEL = MAX_UPLOAD_MB >= 1024 ? `${Math.round((MAX_UPLOAD_MB / 1024) * 10) / 10}GB` : `${MAX_UPLOAD_MB}MB`;

// 下载 / 另存文件名：去掉 Windows 不允许的字符，限制长度
function safeFileBase(name, fallback = '未命名') {
  const clean = String(name || '')
    .replace(/[\\/:*?"<>|\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
  return clean || fallback;
}

// 用系统文件管理器显示文件夹（选中某个文件则定位到它）
function revealInFileManager(dir, filePath, env = process.env) {
  if (env.MINDLINK_NO_REVEAL) return false;
  try {
    let child;
    if (process.platform === 'win32') {
      child = filePath
        ? spawn('explorer.exe', ['/select,', filePath], { detached: true, stdio: 'ignore' })
        : spawn('explorer.exe', [dir], { detached: true, stdio: 'ignore' });
    } else if (process.platform === 'darwin') {
      child = spawn('open', filePath ? ['-R', filePath] : [dir], { detached: true, stdio: 'ignore' });
    } else {
      child = spawn('xdg-open', [dir], { detached: true, stdio: 'ignore' });
    }
    child.on('error', () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}

// 用系统默认程序打开本地附件（Shift+单击图片 / 视频 / 文档；右键「用系统默认程序打开」）
// MINDLINK_NO_OPEN=1 时不真正拉起进程（供测试）
function openWithDefaultApp(filePath, env = process.env) {
  if (env.MINDLINK_NO_OPEN) return false;
  try {
    let child;
    if (process.platform === 'win32') {
      // cmd 的 start 第一个带引号参数是窗口标题：留空标题 "" 再跟文件路径，才会按扩展名交给默认关联程序
      child = spawn('cmd.exe', ['/c', 'start', '', filePath], { detached: true, stdio: 'ignore', windowsHide: true });
    } else if (process.platform === 'darwin') {
      child = spawn('open', [filePath], { detached: true, stdio: 'ignore' });
    } else {
      child = spawn('xdg-open', [filePath], { detached: true, stdio: 'ignore' });
    }
    child.on('error', () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}

// ============================================================
// 文件夹资源（节点附件 kind:'folder'，只保存硬盘上的文件夹位置，不复制文件）
// ============================================================
// 把用户填的文件夹路径规范成绝对路径（去两端引号 / 支持 file:// 链接）；返回 { ok, path, name } 或 { ok:false, status, error }
function normalizeFolderPath(raw) {
  let s = String(raw ?? '').trim();
  if (!s) return { ok: false, status: 400, error: '请填写文件夹的完整路径（例如 E:\\Unity\\项目）' };
  if (s.length > 2048) return { ok: false, status: 400, error: '文件夹路径太长（最多 2048 个字符）' };
  // 从资源管理器「复制文件地址」常带一对引号
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) s = s.slice(1, -1).trim();
  if (/^file:\/\//i.test(s)) {
    try { s = fileURLToPath(s); } catch { return { ok: false, status: 400, error: 'file:// 链接无法识别为文件夹路径' }; }
  }
  if (!s) return { ok: false, status: 400, error: '请填写文件夹的完整路径（例如 E:\\Unity\\项目）' };
  if (process.platform === 'win32') {
    const driveAbs = /^[a-zA-Z]:[\\/]/.test(s);
    const uncAbs = /^\\\\[^\\/]+[\\/][^\\/]+/.test(s);
    const deviceAbs = /^\\\\[?.][\\/]/.test(s);
    if (!driveAbs && !uncAbs && !deviceAbs) {
      return { ok: false, status: 400, error: '请填写以盘符开头的完整路径（例如 E:\\Unity\\项目 或 \\\\服务器\\共享\\文件夹）' };
    }
  } else if (!path.isAbsolute(s) || !s.startsWith('/')) {
    return { ok: false, status: 400, error: '请填写以 / 开头的完整路径' };
  }
  const resolved = path.resolve(s);
  return { ok: true, path: resolved, name: folderDisplayName(resolved) };
}

// 文件夹显示名：取最后一级目录名；磁盘根（如 E:\）退回盘符本身
function folderDisplayName(p) {
  const raw = String(p || '').replace(/[\\/]+$/, '');
  return path.basename(raw) || raw || String(p || '文件夹');
}

// 探测路径：存在 / 是否为文件夹（路径不存在、盘符未连接都算不存在）
function probeFolder(p) {
  try {
    const st = fs.statSync(p);
    return { exists: true, isDirectory: st.isDirectory() };
  } catch {
    return { exists: false, isDirectory: false };
  }
}

// 文件夹资源单击：用系统文件管理器打开这个文件夹（只打开位置，不读 / 不改文件；测试环境可用 MINDLINK_NO_OPEN / MINDLINK_NO_REVEAL 禁用）
function openFolderInFileManager(dir, env = process.env) {
  if (env.MINDLINK_NO_OPEN || env.MINDLINK_NO_REVEAL) return false;
  try {
    let child;
    if (process.platform === 'win32') child = spawn('explorer.exe', [dir], { detached: true, stdio: 'ignore' });
    else if (process.platform === 'darwin') child = spawn('open', [dir], { detached: true, stdio: 'ignore' });
    else child = spawn('xdg-open', [dir], { detached: true, stdio: 'ignore' });
    child.on('error', () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
  // 大 JSON（领域总览 400KB+、地图列表、搜索等）按需 gzip：本机回环省的不多，但局域网 / 远程访问与浏览器解析都更轻
  let ae = '';
  try { ae = String(res.req?.headers?.['accept-encoding'] || ''); } catch { ae = ''; }
  const rawBytes = Buffer.byteLength(body, 'utf8');
  if (rawBytes > 32768 && ae.includes('gzip')) {
    try {
      const gz = zlib.gzipSync(body, { level: 4 });
      // 只有确实压小了才用压缩版本（中文 JSON：按 UTF-8 字节算阈值，不能按字符串长度）
      if (gz.length < rawBytes) {
        headers['Content-Encoding'] = 'gzip';
        headers['Content-Length'] = gz.length;
        headers.Vary = 'Accept-Encoding';
        res.writeHead(status, headers);
        return res.end(gz);
      }
    } catch { /* 回退为不压缩 */ }
  }
  headers['Content-Length'] = rawBytes;
  res.writeHead(status, headers);
  res.end(body);
}

// 发送已经序列化好的 JSON（vault.getWire 缓存的大图 JSON）：按需 gzip 并缓存压缩结果，避免每次打开大图都重新 stringify + gzip
function sendWireJson(res, status, wire) {
  const body = typeof wire === 'string' ? wire : wire.body;
  const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
  if (!wire.bytes) wire.bytes = Buffer.byteLength(body, 'utf8');
  let ae = '';
  try { ae = String(res.req?.headers?.['accept-encoding'] || ''); } catch { ae = ''; }
  if (wire.bytes > 32768 && ae.includes('gzip')) {
    try {
      if (!wire.gz) wire.gz = zlib.gzipSync(body, { level: 4 });
      if (wire.gz.length < wire.bytes) {
        headers['Content-Encoding'] = 'gzip';
        headers['Content-Length'] = wire.gz.length;
        headers.Vary = 'Accept-Encoding';
        res.writeHead(status, headers);
        return res.end(wire.gz);
      }
    } catch { /* 回退为不压缩 */ }
  }
  headers['Content-Length'] = wire.bytes;
  res.writeHead(status, headers);
  res.end(body);
}

function sendText(res, status, text, type = 'text/plain; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(text);
}

// 把请求体流式写到临时文件（用于大视频上传）；超过上限时以 413 拒绝
function receiveToTempFile(req, destPath, limit) {
  return new Promise((resolve, reject) => {
    const out = fs.createWriteStream(destPath);
    let size = 0;
    let settled = false;
    const cleanup = () => { try { fs.unlinkSync(destPath); } catch { /* ignore */ } };
    const fail = (err) => {
      if (settled) return;
      settled = true;
      try { out.destroy(); } catch { /* ignore */ }
      cleanup();
      reject(err);
    };
    req.on('data', (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > limit) {
        try { req.pause(); } catch { /* ignore */ }
        fail(Object.assign(new Error(`文件太大：单个附件上限 ${MAX_UPLOAD_LABEL}，请压缩或分段后再上传`), { status: 413 }));
        return;
      }
      if (!out.write(chunk)) {
        try { req.pause(); } catch { /* ignore */ }
        out.once('drain', () => { try { req.resume(); } catch { /* ignore */ } });
      }
    });
    req.on('end', () => {
      if (settled) return;
      out.end(() => {
        if (settled) return;
        settled = true;
        resolve({ size });
      });
    });
    req.on('error', (err) => fail(Object.assign(err || new Error('上传中断'), { status: 400 })));
    req.on('aborted', () => fail(Object.assign(new Error('上传被中断'), { status: 400 })));
    out.on('error', fail);
  });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(Object.assign(new Error('请求体过大'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJson(req) {
  const buf = await readBody(req);
  if (!buf.length) return {};
  try {
    return JSON.parse(buf.toString('utf8'));
  } catch {
    throw Object.assign(new Error('JSON 格式错误'), { status: 400 });
  }
}

function serveFile(res, filePath, options = {}) {
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return sendText(res, 404, 'Not Found');
  }
  if (!stat.isFile()) return sendText(res, 404, 'Not Found');
  const type = options.mime || MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
  const cacheControl = options.cacheControl || 'no-cache';
  // 协商缓存：静态 JS / CSS / HTML 与图片带 ETag，刷新时未改动直接 304（省掉重复下载与解析）
  const etag = `W/"${stat.size.toString(16)}-${Math.round(stat.mtimeMs).toString(16)}"`;
  const reqHeaders = res.req?.headers || {};
  if (!options.range && reqHeaders['if-none-match'] && reqHeaders['if-none-match'] === etag) {
    res.writeHead(304, { ETag: etag, 'Cache-Control': cacheControl });
    res.end();
    return;
  }
  // 视频拖进度需要 Range（206）；无 Range 时退化为整文件 200
  if (options.range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(String(options.range).trim());
    if (m && (m[1] !== '' || m[2] !== '')) {
      const start = m[1] === '' ? Math.max(0, stat.size - Number(m[2])) : Number(m[1]);
      const end = m[1] === '' || m[2] === '' ? stat.size - 1 : Math.min(Number(m[2]), stat.size - 1);
      if (Number.isFinite(start) && Number.isFinite(end) && start <= end && start < stat.size) {
        res.writeHead(206, {
          'Content-Type': type,
          'Content-Length': end - start + 1,
          'Content-Range': `bytes ${start}-${end}/${stat.size}`,
          'Accept-Ranges': 'bytes',
          'Cache-Control': cacheControl,
          ETag: etag,
        });
        fs.createReadStream(filePath, { start, end }).pipe(res);
        return;
      }
      res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
      res.end();
      return;
    }
  }
  res.writeHead(200, {
    'Content-Type': type,
    'Content-Length': stat.size,
    'Accept-Ranges': 'bytes',
    'Cache-Control': cacheControl,
    ETag: etag,
  });
  fs.createReadStream(filePath).pipe(res);
}

/** 目录看起来是不是一个 Weave 知识库（有图谱文件 / folders.json / 图谱文件夹） */
function looksLikeWeaveVault(dir) {
  try {
    if (!dir || !fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return false;
    const ents = fs.readdirSync(dir, { withFileTypes: true });
    if (ents.some((e) => e.isFile() && (e.name === 'folders.json' || e.name.endsWith('.mind.json')))) return true;
    for (const e of ents) {
      if (!e.isDirectory() || e.isSymbolicLink() || e.name.startsWith('.') || e.name === 'assets') continue;
      try {
        const inner = fs.readdirSync(path.join(dir, e.name), { withFileTypes: true });
        if (inner.some((x) => x.isFile() && x.name.endsWith('.mind.json'))) return true;
        if (inner.some((x) => x.isDirectory() && !x.name.startsWith('.') && x.name !== 'assets')) {
          // 分类文件夹：再看一层
          for (const sub of inner) {
            if (!sub.isDirectory() || sub.name.startsWith('.') || sub.name === 'assets') continue;
            try {
              if (fs.readdirSync(path.join(dir, e.name, sub.name)).some((n) => n.endsWith('.mind.json'))) return true;
            } catch { /* ignore */ }
          }
        }
      } catch { /* ignore */ }
    }
    return false;
  } catch { return false; }
}

function listRootPaths() {
  if (process.platform === 'win32') {
    const roots = [];
    for (let c = 65; c <= 90; c++) {
      const p = String.fromCharCode(c) + ':\\';
      try { if (fs.existsSync(p)) roots.push({ name: String.fromCharCode(c) + ':', path: p }); } catch { /* ignore */ }
    }
    return roots;
  }
  return [{ name: '/', path: '/' }];
}

export function createHttpServer(vault, options = {}) {
  if (!(vault instanceof Vault)) vault = new Vault(vault);

  // ---- 多窗口实时同步：SSE 事件流 ----
  // 每个窗口带自己的 X-MindLink-Client / ?client= 标识；保存后向其它窗口广播，源窗口自己跳过
  const sseClients = new Set();
  const clientOf = (req) => String(req.headers['x-mindlink-client'] || '');
  const broadcast = (event, sourceClient = '') => {
    const payload = `data: ${JSON.stringify(event)}\n\n`;
    for (const c of sseClients) {
      if (sourceClient && c.clientId === sourceClient) continue;
      try { c.res.write(payload); } catch { /* 连接已断开 */ }
    }
  };

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      const pathname = decodeURIComponent(url.pathname);
      const method = req.method || 'GET';

      // ---------- 多窗口同步事件流（SSE） ----------
      if (method === 'GET' && pathname === '/api/events') {
        const clientId = url.searchParams.get('client') || clientOf(req);
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        });
        res.write('retry: 1500\n\n');
        const client = { res, clientId };
        sseClients.add(client);
        const ping = setInterval(() => {
          try { res.write(': ping\n\n'); } catch { /* ignore */ }
        }, 20000);
        req.on('close', () => {
          clearInterval(ping);
          sseClients.delete(client);
        });
        return;
      }

      // ---------- 静态页面 ----------
      if (method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
        return serveFile(res, path.join(PUBLIC_DIR, 'index.html'));
      }
      if (method === 'GET' && pathname.startsWith('/static/')) {
        const rel = pathname.slice('/static/'.length);
        const full = path.resolve(PUBLIC_DIR, rel);
        if (!full.startsWith(PUBLIC_DIR + path.sep)) return sendText(res, 403, 'Forbidden');
        return serveFile(res, full);
      }
      if (method === 'GET' && pathname.startsWith('/vendor/mind-elixir/')) {
        const name = pathname.slice('/vendor/mind-elixir/'.length);
        if (!VENDOR_FILES.has(name)) return sendText(res, 404, 'Not Found');
        return serveFile(res, path.join(VENDOR_DIR, name));
      }
      if (method === 'GET' && (pathname === '/help' || pathname === '/manual')) {
        // 使用说明：唯一来源 docs/使用说明.md，在页面里直接渲染成可读文档
        try {
          const md = fs.readFileSync(path.join(ROOT, 'docs', '使用说明.md'), 'utf8');
          const { marked } = await import('marked');
          const body = marked.parse(md, { gfm: true, breaks: false, async: false });
          const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Weave 使用说明</title><style>
          *{box-sizing:border-box}
          body{margin:0;background:#eef4ef;color:#1f2d25;font-family:"Microsoft YaHei","PingFang SC","Noto Sans SC",system-ui,sans-serif;line-height:1.8;font-size:15px}
          .help-top{position:sticky;top:0;z-index:5;display:flex;align-items:center;gap:10px;padding:9px 18px;background:rgba(255,255,255,.94);border-bottom:1px solid #dce8df;font-size:13px;backdrop-filter:blur(8px)}
          .help-top b{font-size:14px;color:#2f7a52}
          .help-top .hp-src{color:#7f9587}
          .help-top a{color:#3f8f63;text-decoration:none}
          .help-top a:hover{text-decoration:underline}
          .help-top .hp-sp{flex:1}
          #helpDock{height:28px;padding:0 11px;border-radius:8px;border:1px solid #b9d8c4;background:#e3f2e8;color:#2f7a52;cursor:pointer;font:inherit;font-size:12px}
          #helpDock:hover{background:#d5ebdc}
          body.help-embed .help-top{display:none}
          .help-wrap{max-width:980px;margin:18px auto 60px;padding:26px 34px 40px;background:#fff;border:1px solid #dce8df;border-radius:12px;box-shadow:0 6px 24px rgba(31,61,44,.06)}
          h1,h2,h3,h4{line-height:1.4;margin:1.25em 0 .5em;font-weight:600}
          h1{font-size:1.7em;border-bottom:1px solid #dce8df;padding-bottom:.35em;margin-top:.2em;color:#1f2d25}
          h2{font-size:1.3em;padding-top:.25em;border-top:1px solid #e6f0e9;margin-top:1.7em;color:#2b4a38}
          h3{font-size:1.1em;color:#2f7a52}
          p{margin:.6em 0}
          ul,ol{padding-left:1.5em;margin:.55em 0}
          li{margin:.22em 0}
          code{background:#eef5f0;border-radius:4px;padding:.12em .4em;font-family:Consolas,"Courier New",monospace;font-size:.92em;color:#28573f}
          pre{background:#f4f9f5;border:1px solid #e0ece3;border-radius:8px;padding:12px 14px;overflow:auto}
          pre code{background:none;padding:0}
          blockquote{margin:.8em 0;padding:.4em 1em;border-left:3px solid #a9cdb8;color:#4c6555;background:#f4f9f5;border-radius:0 6px 6px 0}
          table{border-collapse:collapse;margin:.9em 0;width:100%;display:block;overflow-x:auto}
          th,td{border:1px solid #cfe0d5;padding:6px 10px;text-align:left;vertical-align:top;font-size:13.5px}
          th{background:#eef6f1;white-space:nowrap}
          tr:nth-child(even) td{background:#f7fbf8}
          img{max-width:100%}
          a{color:#3f8f63}
          hr{border:0;border-top:1px solid #dce8df;margin:1.5em 0}
          @media (max-width:700px){.help-wrap{margin:0;border-radius:0;border:0;padding:18px 16px 40px}}
          .help-toc{font-size:12.5px;color:#5f7568;margin:0 0 10px}
          </style></head><body>
          <div class="help-top"><b>Weave 使用说明</b><span class="hp-src">docs/使用说明.md</span><span class="hp-sp"></span><button id="helpDock" type="button" title="把使用说明作为一个面板拼进主窗口（像 Unity 一样停靠 / 分屏）">⧉ 拼入主窗口</button><a href="/" target="_self">← 回到 Weave</a></div>
          <div class="help-wrap">${body}</div>
          <script>
            (function () {
              if (new URLSearchParams(location.search).has('embed')) { document.body.classList.add('help-embed'); return; }
              var btn = document.getElementById('helpDock');
              var ch = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('mindlink-windows') : null;
              if (!ch) { btn.style.display = 'none'; return; }
              btn.addEventListener('click', function () {
                var reqId = 'dock-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
                var timer = setTimeout(function () { btn.textContent = '未找到主窗口'; setTimeout(function () { btn.textContent = '⧉ 拼入主窗口'; }, 1800); }, 900);
                function onMsg(ev) {
                  var m = ev.data || {};
                  if (m.type !== 'dock-panel-result' || m.reqId !== reqId) return;
                  clearTimeout(timer);
                  if (!m.ok) { btn.textContent = '拼入失败'; setTimeout(function () { btn.textContent = '⧉ 拼入主窗口'; }, 1800); return; }
                  ch.removeEventListener('message', onMsg);
                  btn.textContent = '已拼入主窗口';
                  setTimeout(function () { try { window.close(); } catch (e) {} }, 120);
                }
                ch.addEventListener('message', onMsg);
                ch.postMessage({ type: 'dock-panel-request', reqId: reqId, panel: { kind: 'help', params: {} } });
              });
            })();
          </script></body></html>`;
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
          return res.end(html);
        } catch (err) {
          return sendText(res, 404, '使用说明不存在：' + (err.message || err));
        }
      }
      if (method === 'GET' && (pathname === '/graph' || pathname === '/graph.html')) {
        return serveFile(res, path.join(PUBLIC_DIR, 'graph.html'));
      }
      if (method === 'GET' && (pathname === '/player' || pathname === '/player.html')) {
        return serveFile(res, path.join(PUBLIC_DIR, 'player.html'));
      }
      if (method === 'GET' && pathname === '/favicon.ico') {
        const icon = path.join(ROOT, 'build', 'icon.png');
        if (fs.existsSync(icon)) {
          return serveFile(res, icon, { mime: 'image/png', cacheControl: 'public, max-age=86400' });
        }
        res.writeHead(204);
        return res.end();
      }

      // ---------- 节点图片 / GIF / 视频资源 ----------
      if (method === 'GET' && pathname.startsWith('/assets/')) {
        const name = pathname.slice('/assets/'.length);
        const asset = vault.assetPath(name);
        if (!asset) return sendText(res, 404, 'Not Found');
        return serveFile(res, asset.path, {
          mime: asset.mime,
          cacheControl: 'public, max-age=31536000, immutable',
          range: req.headers.range,
        });
      }

      if (method === 'GET' && pathname === '/api/asset-preview') {
        const preview = await vault.previewAsset(url.searchParams.get('file') || '');
        return sendJson(res, 200, preview);
      }

      // ---------- API ----------
      if (method === 'GET' && pathname === '/api/health') {
        const corrupt = Array.isArray(vault.corruptFiles) ? vault.corruptFiles : [];
        return sendJson(res, 200, {
          ok: true,
          vault: vault.dir,
          maps: vault.maps.size,
          corruptCount: corrupt.length,
          corrupt: corrupt.slice(0, 20),
        });
      }

      // ---------- 自定义模板（vault/.templates，保存当前知识图谱结构为模板） ----------
      if (pathname === '/api/templates') {
        if (method === 'GET') {
          return sendJson(res, 200, { templates: vault.listTemplates ? vault.listTemplates() : [] });
        }
        if (method === 'POST') {
          try {
            const body = await readJson(req).catch(() => null);
            if (!body || typeof body !== 'object') return sendJson(res, 400, { error: '请求内容无效' });
            if (typeof vault.saveTemplate !== 'function') return sendJson(res, 501, { error: '当前库不支持自定义模板' });
            const tpl = vault.saveTemplate(body);
            const meta = vault._templateMetaOf(tpl);
            broadcast({ type: 'templates-changed' }, clientOf(req));
            return sendJson(res, 201, { ok: true, template: meta });
          } catch (err) {
            return sendJson(res, err?.status || 500, { error: err?.message || '保存模板失败' });
          }
        }
      }
      if (pathname.startsWith('/api/templates/')) {
        const tid = decodeURIComponent(pathname.slice('/api/templates/'.length));
        if (method === 'GET') {
          const tpl = vault.getTemplate ? vault.getTemplate(tid) : null;
          if (!tpl) return sendJson(res, 404, { error: '模板不存在' });
          return sendJson(res, 200, { ok: true, template: tpl });
        }
        if (method === 'DELETE') {
          const okDel = vault.deleteTemplate ? vault.deleteTemplate(tid) : false;
          if (!okDel) return sendJson(res, 404, { error: '模板不存在' });
          broadcast({ type: 'templates-changed' }, clientOf(req));
          return sendJson(res, 200, { ok: true });
        }
      }
      if (pathname === '/api/maps') {
        if (method === 'GET') return sendJson(res, 200, { maps: vault.list(), folders: vault.listFolders() });
        if (method === 'POST') {
          const body = await readJson(req);
          const created = vault.create(body.title, body.folder || '');
          broadcast({ type: 'map-created', id: created.id }, clientOf(req));
          return sendJson(res, 201, created);
        }
        return sendJson(res, 405, { error: 'Method Not Allowed' });
      }

      // 回收站：删除的知识图谱先移到 vault/.trash，可列出并恢复到库
      if (pathname === '/api/trash') {
        if (method !== 'GET') return sendJson(res, 405, { error: 'Method Not Allowed' });
        try {
          return sendJson(res, 200, { items: vault.listTrash(), dir: path.join(vault.dir, '.trash') });
        } catch (err) {
          return sendJson(res, 500, { error: err.message || '读取回收站失败' });
        }
      }
      if (method === 'POST' && pathname === '/api/trash/restore') {
        try {
          const body = await readJson(req).catch(() => ({}));
          const result = vault.restoreTrash(body?.entry);
          broadcast({ type: 'maps-reloaded', reason: 'trash', id: result.map.id }, clientOf(req));
          return sendJson(res, 200, result);
        } catch (err) {
          return sendJson(res, err.status || 400, { error: err.message || '恢复失败' });
        }
      }

      if (pathname === '/api/folders') {
        try {
          if (method === 'GET') return sendJson(res, 200, { folders: vault.listFolders() });
          if (method === 'POST') {
            const body = await readJson(req);
            const created = vault.createFolder(body.path);
            broadcast({ type: 'maps-reloaded', reason: 'folders' }, clientOf(req));
            return sendJson(res, created.existed ? 200 : 201, created);
          }
          if (method === 'PUT' || method === 'PATCH') {
            const body = await readJson(req);
            const renamed = vault.renameFolder(body.from, body.to);
            broadcast({ type: 'maps-reloaded', reason: 'folders' }, clientOf(req));
            return sendJson(res, 200, renamed);
          }
          if (method === 'DELETE') {
            let pathParam = '';
            try { pathParam = new URL(req.url, 'http://localhost').searchParams.get('path') || ''; } catch { /* ignore */ }
            if (!pathParam) {
              const body = await readJson(req).catch(() => ({}));
              pathParam = body?.path || '';
            }
            const deleted = vault.deleteFolder(pathParam);
            broadcast({ type: 'maps-reloaded', reason: 'folders' }, clientOf(req));
            return sendJson(res, 200, deleted);
          }
          return sendJson(res, 405, { error: 'Method Not Allowed' });
        } catch (err) {
          return sendJson(res, err.status || 400, { error: err.message || '文件夹操作失败' });
        }
      }

      // 顶栏「快捷访问」：全局文件夹书签（vault 级，增 / 改名 / 移除 / 排序；只存路径，不改硬盘文件）
      if (pathname === '/api/quick-access') {
        try {
          if (method === 'GET') return sendJson(res, 200, { items: vault.listQuickAccess() });
          if (method === 'POST') {
            const body = await readJson(req);
            const result = vault.quickAccessOp(body || {});
            broadcast({ type: 'quick-access-changed' }, clientOf(req));
            return sendJson(res, 200, result);
          }
          return sendJson(res, 405, { error: 'Method Not Allowed' });
        } catch (err) {
          return sendJson(res, err.status || 400, { error: err.message || '快捷访问操作失败' });
        }
      }

      // 全局收藏（跨文件常看节点，vault 级 favorites.json）：GET 列表，POST 原子操作（add / rename / remove / reorder / clear）
      if (pathname === '/api/favorites') {
        try {
          if (method === 'GET') return sendJson(res, 200, { items: vault.listFavorites() });
          if (method === 'POST') {
            const body = await readJson(req);
            const result = vault.favoritesOp(body || {});
            broadcast({ type: 'favorites-changed' }, clientOf(req));
            return sendJson(res, 200, result);
          }
          return sendJson(res, 405, { error: 'Method Not Allowed' });
        } catch (err) {
          return sendJson(res, err.status || 400, { error: err.message || '全局收藏操作失败' });
        }
      }

      // 视频播放进度（vault 级 .playback.json）：GET 全量，POST 记录单条 { mapId, key, t, d }
      if (pathname === '/api/playback') {
        try {
          if (method === 'GET') return sendJson(res, 200, vault.getPlayback());
          if (method === 'POST') {
            const body = await readJson(req);
            return sendJson(res, 200, vault.recordPlayback(body || {}));
          }
          return sendJson(res, 405, { error: 'Method Not Allowed' });
        } catch (err) {
          return sendJson(res, err.status || 400, { error: err.message || '播放进度保存失败' });
        }
      }

      const moveMatch = pathname.match(/^\/api\/maps\/([\w-]+)\/move$/);
      if (moveMatch && method === 'POST') {
        try {
          const body = await readJson(req);
          const moved = vault.moveMap(moveMatch[1], body.folder || '');
          broadcast({ type: 'maps-reloaded', reason: 'move' }, clientOf(req));
          return sendJson(res, 200, moved);
        } catch (err) {
          return sendJson(res, err.status || 400, { error: err.message || '移动失败' });
        }
      }

      // 拆分节点到新知识图谱并留下双向跳转链接（拆分 + 跳转）
      const splitMatch = pathname.match(/^\/api\/maps\/([\w-]+)\/split$/);
      if (splitMatch) {
        if (method !== 'POST') return sendJson(res, 405, { error: 'Method Not Allowed' });
        try {
          const body = await readJson(req).catch(() => ({}));
          const result = vault.splitNode(splitMatch[1], body?.nodeId, { title: body?.title });
          const source = clientOf(req);
          broadcast({ type: 'map-created', id: result.map.id, title: result.map.title }, source);
          broadcast({ type: 'map-saved', id: result.source.id, updatedAt: result.source.updatedAt, nodeCount: result.source.nodeCount }, source);
          for (const c of result.changedMaps || []) {
            broadcast({ type: 'map-saved', id: c.id, updatedAt: c.updatedAt, nodeCount: c.nodeCount }, source);
          }
          return sendJson(res, 200, result);
        } catch (err) {
          return sendJson(res, err.status || 500, { error: err.message || '拆分失败' });
        }
      }

      const mapMatch = pathname.match(/^\/api\/maps\/([\w-]+)$/);
      if (mapMatch) {
        const id = mapMatch[1];
        if (method === 'GET') {
          if (typeof vault.getWire === 'function') {
            const wire = vault.getWire(id);
            if (wire) return sendWireJson(res, 200, wire);
            return sendJson(res, 404, { error: '知识图谱不存在' });
          }
          const map = vault.get(id);
          return map ? sendJson(res, 200, map) : sendJson(res, 404, { error: '知识图谱不存在' });
        }
        if (method === 'PUT') {
          try {
            const body = await readJson(req);
            // ?slim=1：自动保存只要元信息 / 链接，不用把整棵大图（几十 MB）再发回客户端
            const slim = url.searchParams.get('slim') === '1' || String(req.headers?.['x-weave-slim'] || '') === '1';
            const saved = slim ? vault.save(id, body, { slim: true }) : vault.save(id, body);
            if (saved) broadcast({ type: 'map-saved', id, updatedAt: saved.updatedAt, nodeCount: saved.nodeCount }, clientOf(req));
            return saved ? sendJson(res, 200, saved) : sendJson(res, 404, { error: '知识图谱不存在' });
          } catch (err) {
            // 磁盘写失败（被占用 / 无权限 / 空间不足）是服务端故障：返回 500（非 400），前端据此自动退避重试
            return sendJson(res, err.status || 500, { error: err.message || '保存失败' });
          }
        }
        if (method === 'DELETE') {
          try {
            const deleted = vault.delete(id);
            if (deleted) broadcast({ type: 'map-deleted', id }, clientOf(req));
            return deleted ? (res.writeHead(204), res.end()) : sendJson(res, 404, { error: '知识图谱不存在' });
          } catch (err) {
            return sendJson(res, err.status || 500, { error: err.message || '删除失败' });
          }
        }
        return sendJson(res, 405, { error: 'Method Not Allowed' });
      }

      // 历史版本：列出当前图在 vault/.history.git 里的旧版本（git 仓库，保留 15 天），可一键恢复（恢复前自动把当前版本也存一份）
      const historyMatch = pathname.match(/^\/api\/maps\/([\w-]+)\/history$/);
      if (historyMatch) {
        if (method !== 'GET') return sendJson(res, 405, { error: 'Method Not Allowed' });
        try {
          return sendJson(res, 200, { items: vault.listHistory(historyMatch[1]) });
        } catch (err) {
          return sendJson(res, err.status || 500, { error: err.message || '读取历史版本失败' });
        }
      }
      const historyRestoreMatch = pathname.match(/^\/api\/maps\/([\w-]+)\/history\/restore$/);
      if (historyRestoreMatch) {
        if (method !== 'POST') return sendJson(res, 405, { error: 'Method Not Allowed' });
        try {
          const body = await readJson(req).catch(() => ({}));
          const saved = vault.restoreHistory(historyRestoreMatch[1], body?.snapshot);
          broadcast({ type: 'map-saved', id: saved.id, updatedAt: saved.updatedAt, nodeCount: saved.nodeCount }, clientOf(req));
          return sendJson(res, 200, saved);
        } catch (err) {
          return sendJson(res, err.status || 500, { error: err.message || '恢复历史版本失败' });
        }
      }

      if (method === 'GET' && pathname === '/api/graph/pairs') {
        const a = url.searchParams.get('a') || '';
        const b = url.searchParams.get('b') || '';
        if (!a || !b) return sendJson(res, 400, { error: '缺少 a / b 参数' });
        const r = vault.graphPairs(a, b, url.searchParams.get('limit') || 8);
        return r ? sendJson(res, 200, r) : sendJson(res, 404, { error: '知识图谱不存在或相同' });
      }

      if (method === 'GET' && pathname === '/api/graph') {
        const scope = url.searchParams.get('scope') || '';
        const mapId = url.searchParams.get('mapId') || '';
        if (scope === 'domains') return sendJson(res, 200, vault.graph({ scope: 'domains' }));
        if (scope === 'file') {
          if (!mapId) return sendJson(res, 400, { error: '缺少 mapId' });
          const g = vault.graph({ scope: 'file', mapId });
          return g ? sendJson(res, 200, g) : sendJson(res, 404, { error: '知识图谱不存在' });
        }
        if (scope === 'outline') {
          if (!mapId) return sendJson(res, 400, { error: '缺少 mapId' });
          const g = vault.graph({
            scope: 'outline', mapId,
            node: url.searchParams.get('node') || '',
            expandMarks: url.searchParams.get('expandMarks') === '1',
          });
          return g ? sendJson(res, 200, g) : sendJson(res, 404, { error: '知识图谱不存在' });
        }
        if (scope === 'maps') return sendJson(res, 200, vault.graph({ scope: 'maps' }));
        if (scope === 'map' || mapId) {
          if (!mapId) return sendJson(res, 400, { error: '缺少 mapId' });
          const g = vault.graph({ scope: 'map', mapId, depth: url.searchParams.get('depth') ?? 6 });
          return g ? sendJson(res, 200, g) : sendJson(res, 404, { error: '知识图谱不存在' });
        }
        return sendJson(res, 200, vault.graph());
      }

      if (method === 'GET' && pathname === '/api/search') {
        const q = url.searchParams.get('q') || '';
        const fields = url.searchParams.get('fields') || '';
        const maps = url.searchParams.get('maps') || '';
        const opts = {};
        if (fields) opts.fields = fields;
        if (maps) opts.maps = maps;
        const detailed = typeof vault.searchDetailed === 'function'
          ? vault.searchDetailed(q, Object.keys(opts).length ? opts : undefined)
          : { results: vault.search(q, Object.keys(opts).length ? opts : undefined), folders: [], links: [] };
        return sendJson(res, 200, { query: q, results: detailed.results, folders: detailed.folders || [], links: detailed.links || [] });
      }

      // XMind 复制分支时图片只存在 XMind 本机剪贴板缓存里；按 HTML 片段 id 取回带图片的主题树
      if (method === 'POST' && pathname === '/api/xmind-clipboard') {
        const body = await readJson(req).catch(() => ({}));
        const found = readXmindClipboard({ html: String(body?.html || ''), fragmentId: String(body?.fragmentId || '') });
        if (!found.ok) return sendJson(res, 200, { ok: false, reason: found.reason || 'not-found' });
        let nodeCount = 0;
        let imageCount = 0;
        let imageFailed = 0;
        const shape = (n) => {
          nodeCount++;
          const out = { topic: String(n.title || '（空主题）'), children: [] };
          if (n.image?.buffer?.length) {
            try {
              const saved = vault.saveAsset(n.image.buffer, { filename: n.image.filename || 'xmind.png' });
              out.image = { url: saved.url, width: saved.width, height: saved.height };
              imageCount++;
            } catch { imageFailed++; /* 单张图保存失败不阻断其余文字 */ }
          } else if (n.image && !n.image.buffer?.length) {
            imageFailed++;
          }
          if (n.note) out.note = n.note;
          if (n.href) out.hyperLink = n.href;
          out.children = (n.children || []).map(shape);
          return out;
        };
        const roots = (found.roots || []).map(shape);
        return sendJson(res, 200, { ok: true, fragmentId: found.fragmentId || '', matchedBy: found.matchedBy || '', roots, nodeCount, imageCount, imageFailed });
      }

      if (method === 'GET' && pathname === '/api/backlinks') {
        const mapId = url.searchParams.get('mapId') || '';
        const nodeId = url.searchParams.get('nodeId') || '';
        if (!mapId || !nodeId) return sendJson(res, 400, { error: '缺少 mapId 或 nodeId' });
        return sendJson(res, 200, { backlinks: vault.backlinks(mapId, nodeId) });
      }

      // 未链接提及：提到节点标题 / 别名但双方还没有链接的其它节点
      if (method === 'GET' && pathname === '/api/mentions') {
        const mapId = url.searchParams.get('mapId') || '';
        const nodeId = url.searchParams.get('nodeId') || '';
        if (!mapId || !nodeId) return sendJson(res, 400, { error: '缺少 mapId 或 nodeId' });
        try {
          return sendJson(res, 200, vault.nodeMentions(mapId, nodeId));
        } catch (err) {
          return sendJson(res, err.status || 500, { error: err.message || '读取未链接提及失败' });
        }
      }

      // 知识整理：标签聚合（全库 / 当前图）
      if (method === 'GET' && pathname === '/api/organize/tags') {
        try {
          const scope = url.searchParams.get('scope') === 'map' ? 'map' : 'all';
          return sendJson(res, 200, vault.tagStats({ scope, mapId: url.searchParams.get('mapId') || '' }));
        } catch (err) {
          return sendJson(res, err.status || 500, { error: err.message || '读取标签统计失败' });
        }
      }

      // 知识整理：某标签下的节点
      if (method === 'GET' && pathname === '/api/organize/tag-nodes') {
        try {
          const scope = url.searchParams.get('scope') === 'map' ? 'map' : 'all';
          return sendJson(res, 200, vault.tagNodes(url.searchParams.get('tag') || '', {
            scope,
            mapId: url.searchParams.get('mapId') || '',
            limit: url.searchParams.get('limit') || 300,
          }));
        } catch (err) {
          return sendJson(res, err.status || 500, { error: err.message || '读取标签节点失败' });
        }
      }

      // 知识整理：孤立知识图谱（全库）+ 当前图孤立节点
      if (method === 'GET' && pathname === '/api/organize/orphans') {
        try {
          return sendJson(res, 200, vault.organizeOrphans(url.searchParams.get('mapId') || ''));
        } catch (err) {
          return sendJson(res, err.status || 500, { error: err.message || '读取孤立清单失败' });
        }
      }

      // 节点悬停预览（跨图链接悬停卡）：目标标题 / 所在文件 / 备注摘录 / 首图
      if (method === 'GET' && pathname === '/api/node-preview') {
        try {
          return sendJson(res, 200, vault.nodePreview(url.searchParams.get('mapId') || '', url.searchParams.get('nodeId') || ''));
        } catch (err) {
          return sendJson(res, err.status || 500, { error: err.message || '读取节点预览失败' });
        }
      }

      // 知识整理：失效链接清单（全库）
      if (method === 'GET' && pathname === '/api/organize/dead-links') {
        try {
          return sendJson(res, 200, vault.organizeDeadLinks());
        } catch (err) {
          return sendJson(res, err.status || 500, { error: err.message || '读取失效链接失败' });
        }
      }

      // 知识整理：清理失效链接（按条移除；文字保留）
      if (method === 'POST' && pathname === '/api/organize/dead-links/remove') {
        const body = await readJson(req);
        const result = vault.removeDeadLinks(body?.items);
        const source = clientOf(req);
        for (const m of result.changedMaps || []) {
          broadcast({ type: 'map-saved', id: m.id, updatedAt: m.updatedAt, nodeCount: m.nodeCount }, source);
        }
        return sendJson(res, 200, result);
      }

      // 知识整理：失效链接重新指向有效节点（重建双向链接）
      if (method === 'POST' && pathname === '/api/organize/dead-links/retarget') {
        const body = await readJson(req);
        const result = vault.retargetDeadLink(body || {});
        if (!result.ok) return sendJson(res, result.status || 400, { error: result.error });
        const source = clientOf(req);
        for (const m of result.changedMaps || []) {
          broadcast({ type: 'map-saved', id: m.id, updatedAt: m.updatedAt, nodeCount: m.nodeCount }, source);
        }
        return sendJson(res, 200, result);
      }

      // 建立双向知识链接：源节点 ↔ 目标节点（两边都写入出链；跨图时两份记录一起更新）
      if (method === 'POST' && pathname === '/api/links') {
        const body = await readJson(req);
        const result = vault.linkNodes(body?.from?.mapId, body?.from?.nodeId, body?.to?.mapId, body?.to?.nodeId);
        if (!result.ok) return sendJson(res, result.status || 400, { error: result.error });
        if (result.created) {
          const source = clientOf(req);
          for (const m of result.changedMaps || []) {
            broadcast({ type: 'map-saved', id: m.id, updatedAt: m.updatedAt, nodeCount: m.nodeCount }, source);
          }
        }
        return sendJson(res, result.created ? 201 : 200, result);
      }

      // 移除知识链接（同时移除对方的双向条目与两边行内链接标记）
      if (method === 'POST' && pathname === '/api/links/remove') {
        const body = await readJson(req);
        const result = vault.unlinkNodes(body?.from?.mapId, body?.from?.nodeId, body?.to?.mapId, body?.to?.nodeId);
        if (!result.ok) return sendJson(res, result.status || 400, { error: result.error });
        if (result.removed) {
          const source = clientOf(req);
          for (const m of result.changedMaps || []) {
            broadcast({ type: 'map-saved', id: m.id, updatedAt: m.updatedAt, nodeCount: m.nodeCount }, source);
          }
        }
        return sendJson(res, 200, result);
      }

      if (method === 'POST' && pathname === '/api/assets') {
        const mime = String(req.headers['content-type'] || '').split(';')[0].trim();
        const rawName = String(req.headers['x-file-name'] || '');
        let filename = rawName;
        try { filename = decodeURIComponent(rawName); } catch { /* keep raw */ }
        // 大视频不再整块读进内存：先流式落到 assets 里的临时文件（最多 20GB），再按哈希入库
        fs.mkdirSync(vault.assetsDir, { recursive: true });
        const tmpPath = path.join(vault.assetsDir, `.upload-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.tmp`);
        const mapId = String(url.searchParams.get('mapId') || req.headers['x-weave-map'] || '').trim();
        const { size } = await receiveToTempFile(req, tmpPath, MAX_UPLOAD_BYTES);
        if (!size) {
          try { fs.unlinkSync(tmpPath); } catch { /* ignore */ }
          return sendJson(res, 400, { error: '文件内容为空' });
        }
        const saved = await vault.saveAssetFromFile(tmpPath, { mime, filename, size, mapId });
        return sendJson(res, 201, saved);
      }

      // ---------- 数据文件夹信息 / 在文件管理器中打开 / 切换位置 ----------
      if (method === 'GET' && pathname === '/api/vault-info') {
        return sendJson(res, 200, {
          dir: vault.dir,
          assetsDir: vault.assetsDir,
          count: vault.maps.size,
          layout: 'map-folders', // 一张图谱一个文件夹：分类/图名-id/ 内含 .mind.json 与 assets/
        });
      }
      // 浏览硬盘上的文件夹（给浏览器端的「知识库位置」选择器用；只返回目录列表，不读文件内容）
      if (method === 'GET' && pathname === '/api/vault/browse') {
        try {
          const raw = String(url.searchParams.get('path') || '').trim();
          let cur = raw ? path.resolve(raw) : vault.dir;
          if (!fs.existsSync(cur)) return sendJson(res, 404, { error: '文件夹不存在：' + cur });
          if (!fs.statSync(cur).isDirectory()) cur = path.dirname(cur);
          let entries = [];
          try {
            entries = fs.readdirSync(cur, { withFileTypes: true });
          } catch (err) {
            return sendJson(res, 400, { error: '无法读取这个文件夹：' + (err?.message || err) });
          }
          const dirs = entries
            .filter((e) => e.isDirectory() && !e.isSymbolicLink())
            .map((e) => ({ name: e.name, path: path.join(cur, e.name) }))
            .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true }));
          const parent = path.dirname(cur);
          return sendJson(res, 200, {
            path: cur,
            parent: parent !== cur ? parent : null,
            roots: listRootPaths(),
            dirs: dirs.slice(0, 600),
            truncated: dirs.length > 600,
            looksLikeVault: looksLikeWeaveVault(cur),
            isCurrent: path.resolve(cur) === path.resolve(vault.dir),
          });
        } catch (err) {
          return sendJson(res, 500, { error: err?.message || '浏览文件夹失败' });
        }
      }
      // 设置知识库文件夹：切到指定文件夹（空的新库 / 已有库直接打开），或把当前整个知识库搬到新文件夹
      if (method === 'POST' && pathname === '/api/vault/switch') {
        try {
          const body = await readJson(req).catch(() => ({}));
          const raw = String(body?.dir || '').trim();
          const move = body?.move === true;
          if (!raw) return sendJson(res, 400, { error: '请先选择或填写知识库文件夹' });
          if (!path.isAbsolute(raw)) return sendJson(res, 400, { error: '请填写完整的绝对路径（例如 D:////Weave知识库）' });
          const target = path.resolve(raw);
          if (fs.existsSync(target) && !fs.statSync(target).isDirectory()) {
            return sendJson(res, 400, { error: '这个路径是一个文件，不是文件夹' });
          }
          const oldDir = vault.dir;
          let moved = false;
          if (path.resolve(target) === path.resolve(oldDir)) {
            return sendJson(res, 200, { ok: true, dir: oldDir, maps: vault.maps.size, moved: false, unchanged: true });
          }
          if (move) {
            if (oldDir.startsWith(target + path.sep)) {
              return sendJson(res, 400, { error: '不能把知识库移动到它自己的子文件夹里' });
            }
            let targetEmpty = true;
            if (fs.existsSync(target)) {
              try { targetEmpty = fs.readdirSync(target).length === 0; } catch { targetEmpty = false; }
            }
            if (!targetEmpty) {
              return sendJson(res, 409, { error: '目标文件夹不是空的：迁移只能选空文件夹或还不存在的新路径（不会覆盖已有文件）' });
            }
            try {
              vault.flushIndex?.();
              if (fs.existsSync(target)) fs.rmdirSync(target);
              fs.mkdirSync(path.dirname(target), { recursive: true });
              fs.renameSync(oldDir, target);
              moved = true;
            } catch (err) {
              if (err && err.code === 'EXDEV') {
                return sendJson(res, 400, { error: '目标位置和当前知识库不在同一个磁盘，无法直接搬移：请先在资源管理器里把整个知识库文件夹复制 / 移动到目标磁盘，再在这里选择它的新位置' });
              }
              return sendJson(res, 500, { error: '移动知识库文件夹失败：' + (err?.message || err) });
            }
          } else {
            fs.mkdirSync(target, { recursive: true });
          }
          let nextVault;
          try {
            nextVault = new Vault(target);
          } catch (err) {
            if (moved) { try { fs.renameSync(target, oldDir); } catch { /* ignore */ } }
            return sendJson(res, 500, { error: '打开新知识库文件夹失败：' + (err?.message || err) });
          }
          vault = nextVault;
          try { options.onVaultDirChanged?.(vault.dir); } catch { /* ignore */ }
          broadcast({ type: 'vault-changed', dir: vault.dir }, clientOf(req));
          return sendJson(res, 200, { ok: true, dir: vault.dir, maps: vault.maps.size, moved });
        } catch (err) {
          return sendJson(res, err?.status || 500, { error: err?.message || '切换知识库文件夹失败' });
        }
      }
      if (method === 'POST' && pathname === '/api/reveal') {
        const body = await readJson(req).catch(() => ({}));
        const mapId = body && typeof body.mapId === 'string' ? body.mapId : '';
        const rawUrl = body && typeof body.url === 'string' ? body.url.trim() : '';
        let dir = vault.dir;
        let filePath = null;
        if (mapId) {
          filePath = vault.mapFilePath(mapId);
          if (!filePath) return sendJson(res, 404, { error: '知识图谱不存在' });
          dir = path.dirname(filePath);
        } else if (rawUrl) {
          // 定位库里的某个附件（图片 / 视频 / 文档）：打开它所在的文件夹并选中该文件
          const m = rawUrl.match(/^\/assets\/([^/?#]+)(?:[?#].*)?$/);
          if (!m) return sendJson(res, 400, { error: '只支持定位库里的附件（/assets/…）' });
          const asset = vault.assetPath(m[1]);
          if (!asset) return sendJson(res, 404, { error: '附件不存在' });
          dir = asset.dir || path.dirname(asset.path);
          filePath = asset.path;
        }
        const opened = revealInFileManager(dir, filePath);
        return sendJson(res, 200, { ok: true, opened, dir, file: filePath });
      }

      // ---------- 附件绝对路径（右键「复制文件路径」） ----------
      if (method === 'GET' && pathname === '/api/asset-path') {
        const raw = String(url.searchParams.get('url') || '').trim();
        const m = raw.match(/^\/assets\/([^/?#]+)(?:[?#].*)?$/);
        if (!m) return sendJson(res, 400, { error: '只支持库里的附件（/assets/…）' });
        const asset = vault.assetPath(m[1]);
        if (!asset) return sendJson(res, 404, { error: '附件不存在' });
        return sendJson(res, 200, { ok: true, path: asset.path, dir: asset.dir || path.dirname(asset.path), name: m[1] });
      }

      // ---------- 用系统默认程序打开附件（Shift+单击 / 右键菜单） ----------
      if (method === 'POST' && pathname === '/api/open') {
        const body = await readJson(req);
        const raw = String(body?.url || '').trim();
        // 只允许打开库里 assets 目录的附件（/assets/<hash>.<ext>），不接受任意路径
        const m = raw.match(/^\/assets\/([^/?#]+)(?:[?#].*)?$/);
        if (!m) return sendJson(res, 400, { error: '只支持用系统默认程序打开库里的附件（/assets/…）' });
        const asset = vault.assetPath(m[1]);
        if (!asset) return sendJson(res, 404, { error: '附件不存在' });
        const opened = openWithDefaultApp(asset.path);
        return sendJson(res, 200, { ok: true, opened, file: m[1] });
      }

      // ---------- 文件夹资源：校验 / 规范化路径（绝对路径、是否存在、是否为文件夹） ----------
      if (method === 'GET' && pathname === '/api/folder/info') {
        const norm = normalizeFolderPath(url.searchParams.get('path') || '');
        if (!norm.ok) return sendJson(res, norm.status, { error: norm.error });
        const st = probeFolder(norm.path);
        return sendJson(res, 200, { ok: true, path: norm.path, name: norm.name, exists: st.exists, isDirectory: st.isDirectory });
      }

      // ---------- 文件夹资源：在系统资源管理器中打开这个文件夹（单击节点里的文件夹卡片） ----------
      if (method === 'POST' && pathname === '/api/folder/open') {
        const body = await readJson(req).catch(() => ({}));
        const norm = normalizeFolderPath(body?.path || '');
        if (!norm.ok) return sendJson(res, norm.status, { error: norm.error });
        const st = probeFolder(norm.path);
        if (!st.exists) return sendJson(res, 404, { error: '文件夹不存在：' + norm.path, exists: false, path: norm.path });
        if (!st.isDirectory) return sendJson(res, 400, { error: '这个路径是一个文件，不是文件夹：' + norm.path, exists: true, isDirectory: false, path: norm.path });
        const opened = openFolderInFileManager(norm.path);
        return sendJson(res, 200, { ok: true, opened, path: norm.path, name: norm.name });
      }

      // ---------- 备份导出 / 单文件另存 / 打开恢复 ----------
      if (method === 'GET' && pathname === '/api/export') {
        const mapId = url.searchParams.get('mapId') || null;
        const buf = vault.exportBuffer(mapId);
        const stamp = new Date().toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-');
        let fileName;
        let disposition;
        if (mapId) {
          // 单个 Weave：一个自包含的 .lcyx 文件（可自由保存到任意文件夹，以后用「打开文件」直接打开）
          fileName = `${safeFileBase(vault.maps.get(mapId)?.title, '未命名')}.lcyx`;
          disposition = `attachment; filename="neuron-${mapId}.lcyx"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
        } else {
          fileName = `mindlink-backup-${stamp}.mlpack`;
          disposition = `attachment; filename="${fileName}"`;
        }
        res.writeHead(200, {
          'Content-Type': 'application/zip',
          'Content-Length': buf.length,
          'Content-Disposition': disposition,
          'Cache-Control': 'no-store',
        });
        res.end(buf);
        return;
      }

      // 导出 Markdown（整张知识图谱 / 指定节点子树）
      if (method === 'GET' && pathname === '/api/export/markdown') {
        try {
          const mapId = String(url.searchParams.get('mapId') || '');
          const nodeId = url.searchParams.get('nodeId') || null;
          return sendJson(res, 200, vault.exportMarkdown(mapId, nodeId));
        } catch (err) {
          return sendJson(res, err.status || 500, { error: err.message || '导出 Markdown 失败' });
        }
      }

      if (method === 'POST' && pathname === '/api/export/to') {
        // 桌面版：直接写到用户通过原生「另存为」对话框选定的路径（不经过浏览器下载目录）
        try {
          const body = await readJson(req);
          const mapId = String(body?.mapId || '');
          let target = String(body?.path || '');
          if (!mapId || !target) return sendJson(res, 400, { error: '缺少 mapId 或保存路径' });
          if (!vault.maps.has(mapId)) return sendJson(res, 404, { error: '知识图谱不存在' });
          if (!/\.lcyx$/i.test(target)) target += '.lcyx';
          const buf = vault.exportBuffer(mapId);
          fs.mkdirSync(path.dirname(target), { recursive: true });
          // 原子写：先写同目录临时文件再改名（Windows 被短暂占用时退避重试），失败不会把用户已有的旧 .lcyx 写成半截
          atomicWriteFileSync(target, buf);
          return sendJson(res, 200, { ok: true, path: target, name: path.basename(target), bytes: buf.length });
        } catch (err) {
          return sendJson(res, err.status || 500, { error: '导出失败：' + (err.message || '写入文件出错') });
        }
      }

      if (method === 'POST' && pathname === '/api/import/backup/path') {
        // 桌面版：读取用户通过原生「打开」对话框选定的 .lcyx 文件
        const body = await readJson(req);
        const p = String(body?.path || '');
        if (!p) return sendJson(res, 400, { error: '缺少文件路径' });
        if (!fs.existsSync(p)) return sendJson(res, 404, { error: '文件不存在' });
        const buf = fs.readFileSync(p);
        if (!buf.length) return sendJson(res, 400, { error: '空文件' });
        try {
          const maps = vault.importBackupBuffer(buf);
          broadcast({ type: 'maps-reloaded', reason: 'backup', count: maps.length }, clientOf(req));
          return sendJson(res, 201, { restored: maps.length, maps, path: p, name: path.basename(p) });
        } catch (err) {
          return sendJson(res, 400, { error: err.message || '打开失败' });
        }
      }

      if (method === 'POST' && pathname === '/api/import/backup') {
        const buf = await readBody(req);
        if (!buf.length) return sendJson(res, 400, { error: '空文件' });
        const maps = vault.importBackupBuffer(buf);
        broadcast({ type: 'maps-reloaded', reason: 'backup', count: maps.length }, clientOf(req));
        return sendJson(res, 201, { restored: maps.length, maps });
      }

      if (method === 'POST' && pathname === '/api/import/xmind') {
        const type = String(req.headers['content-type'] || '');
        let created;
        // 导入明细（图片缺失 / 失败）随响应返回：前端据此在 toast 里提示，不再悄悄丢图
        const importReport = {};
        if (type.includes('application/json')) {
          const body = await readJson(req);
          if (!body.path) return sendJson(res, 400, { error: '缺少 path' });
          created = vault.importXmindPath(body.path, { folder: body.folder || '', report: importReport });
        } else {
          const buf = await readBody(req);
          if (!buf.length) return sendJson(res, 400, { error: '空文件' });
          // 上传原始 .xmind 时前端带上文件名（encodeURIComponent）：导入后的画布名优先用文件名，而不是 XMind 默认的「画布 1」
          const rawName = req.headers['x-mindlink-filename'];
          let filename = '';
          if (rawName) {
            try { filename = decodeURIComponent(String(rawName)); } catch { filename = String(rawName); }
          }
          created = vault.importXmindBuffer(buf, { filename, report: importReport });
        }
        const source = clientOf(req);
        for (const m of created) broadcast({ type: 'map-created', id: m.id, title: m.title }, source);
        const images = importReport.images || { total: 0, imported: 0, missing: [], failed: [] };
        return sendJson(res, 201, { created, images });
      }

      return sendJson(res, 404, { error: 'Not Found' });
    } catch (err) {
      const status = err?.status || 400;
      return sendJson(res, status, { error: err?.message || '服务器错误' });
    }
  });
  server.on('close', () => {
    for (const c of sseClients) {
      try { c.res.end(); } catch { /* ignore */ }
    }
    sseClients.clear();
  });
  return server;
}

export { PUBLIC_DIR, VENDOR_DIR, normalizeFolderPath };
