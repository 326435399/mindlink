// HTTP 服务：静态资源 + JSON API
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Vault } from './vault.js';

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
  '.ico': 'image/x-icon',
};
const MAX_BODY = 200 * 1024 * 1024;

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendText(res, status, text, type = 'text/plain; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(text);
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
  });
  fs.createReadStream(filePath).pipe(res);
}

export function createHttpServer(vault) {
  if (!(vault instanceof Vault)) vault = new Vault(vault);

  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      const pathname = decodeURIComponent(url.pathname);
      const method = req.method || 'GET';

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
      if (method === 'GET' && pathname === '/favicon.ico') {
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
        return sendJson(res, 200, { ok: true, vault: vault.dir, maps: vault.maps.size });
      }

      if (pathname === '/api/maps') {
        if (method === 'GET') return sendJson(res, 200, { maps: vault.list() });
        if (method === 'POST') {
          const body = await readJson(req);
          return sendJson(res, 201, vault.create(body.title));
        }
        return sendJson(res, 405, { error: 'Method Not Allowed' });
      }

      const mapMatch = pathname.match(/^\/api\/maps\/([\w-]+)$/);
      if (mapMatch) {
        const id = mapMatch[1];
        if (method === 'GET') {
          const map = vault.get(id);
          return map ? sendJson(res, 200, map) : sendJson(res, 404, { error: '脑图不存在' });
        }
        if (method === 'PUT') {
          const body = await readJson(req);
          const saved = vault.save(id, body);
          return saved ? sendJson(res, 200, saved) : sendJson(res, 404, { error: '脑图不存在' });
        }
        if (method === 'DELETE') {
          return vault.delete(id) ? (res.writeHead(204), res.end()) : sendJson(res, 404, { error: '脑图不存在' });
        }
        return sendJson(res, 405, { error: 'Method Not Allowed' });
      }

      if (method === 'GET' && pathname === '/api/search') {
        const q = url.searchParams.get('q') || '';
        return sendJson(res, 200, { query: q, results: vault.search(q) });
      }

      if (method === 'GET' && pathname === '/api/backlinks') {
        const mapId = url.searchParams.get('mapId') || '';
        const nodeId = url.searchParams.get('nodeId') || '';
        if (!mapId || !nodeId) return sendJson(res, 400, { error: '缺少 mapId 或 nodeId' });
        return sendJson(res, 200, { backlinks: vault.backlinks(mapId, nodeId) });
      }

      if (method === 'POST' && pathname === '/api/assets') {
        const buf = await readBody(req);
        if (!buf.length) return sendJson(res, 400, { error: '文件内容为空' });
        const mime = String(req.headers['content-type'] || '').split(';')[0].trim();
        const rawName = String(req.headers['x-file-name'] || '');
        let filename = rawName;
        try { filename = decodeURIComponent(rawName); } catch { /* keep raw */ }
        const saved = vault.saveAsset(buf, { mime, filename });
        return sendJson(res, 201, saved);
      }

      // ---------- 备份导出 / 恢复 ----------
      if (method === 'GET' && pathname === '/api/export') {
        const mapId = url.searchParams.get('mapId') || null;
        const buf = vault.exportBuffer(mapId);
        const stamp = new Date().toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-');
        const fileName = mapId ? `mindlink-map-${mapId}-${stamp}.mlpack` : `mindlink-backup-${stamp}.mlpack`;
        res.writeHead(200, {
          'Content-Type': 'application/zip',
          'Content-Length': buf.length,
          'Content-Disposition': `attachment; filename="${fileName}"`,
          'Cache-Control': 'no-store',
        });
        res.end(buf);
        return;
      }

      if (method === 'POST' && pathname === '/api/import/backup') {
        const buf = await readBody(req);
        if (!buf.length) return sendJson(res, 400, { error: '空文件' });
        const maps = vault.importBackupBuffer(buf);
        return sendJson(res, 201, { restored: maps.length, maps });
      }

      if (method === 'POST' && pathname === '/api/import/xmind') {
        const type = String(req.headers['content-type'] || '');
        let created;
        if (type.includes('application/json')) {
          const body = await readJson(req);
          if (!body.path) return sendJson(res, 400, { error: '缺少 path' });
          created = vault.importXmindPath(body.path);
        } else {
          const buf = await readBody(req);
          if (!buf.length) return sendJson(res, 400, { error: '空文件' });
          created = vault.importXmindBuffer(buf);
        }
        return sendJson(res, 201, { created });
      }

      return sendJson(res, 404, { error: 'Not Found' });
    } catch (err) {
      const status = err?.status || 400;
      return sendJson(res, status, { error: err?.message || '服务器错误' });
    }
  });
}

export { PUBLIC_DIR, VENDOR_DIR };
