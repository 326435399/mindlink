// 仓库层：知识图谱文件的读写、链接裁剪、反向链接、全局搜索、XMind 导入
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { unzipSync, zipSync, strToU8, strFromU8 } from 'fflate';
import { normalizeStudy, normalizePriority, normalizeIconTags } from '../public/badge-logic.js';
import { normalizeVideoBookmarks } from '../public/video-study.js';

const MAP_EXT = '.mind.json';
export const FOLDERS_FILE = 'folders.json';
// 顶栏「快捷访问」：硬盘文件夹的全局书签列表（vault 级，不随单张图谱进出，只存路径和显示名）
export const QUICK_ACCESS_FILE = 'quick-access.json';
export const FAVORITES_FILE = 'favorites.json';
const FAVORITES_MAX = 200;
const FAVORITE_NAME_MAX = 40;
const QUICK_ACCESS_MAX = 60;
const QUICK_ACCESS_NAME_MAX = 60;
// 视频播放进度（vault 级，不进知识图谱文件）：{ version, items: { [mapId]: { [nodeId|url|clip]: { t, d, at } } } }
export const PLAYBACK_FILE = '.playback.json';
const PLAYBACK_MAX_MAPS = 300;
const PLAYBACK_MAX_PER_MAP = 600;
// 软删除回收站：删除的知识图谱文件先移到这里（不进索引 / 搜索 / 备份），最多保留最近 TRASH_MAX 条
export const TRASH_DIR = '.trash';
const TRASH_MAX = 200;
// 历史版本：以 git 仓库（裸库 .history.git）保存快照，覆盖写盘前把旧版提交进 refs/snap/<图ID>/<时间戳>-<序号>
// 只留最近 15 天：超期的引用自动删除并 git gc 回收；只写对象库，不参与列表 / 搜索 / 导出 / 备份
export const HISTORY_DIR = '.history.git';
export const HISTORY_RETENTION_DAYS = 15;
const HISTORY_RETENTION_MS = HISTORY_RETENTION_DAYS * 24 * 60 * 60 * 1000;
const HISTORY_MIN_INTERVAL_MS = 60 * 1000; // 同一张图最多每分钟留 1 个版本
const HISTORY_GC_INTERVAL_MS = 24 * 60 * 60 * 1000; // 过期引用清理 / gc 最多每天做一次（启动后首次保存或查看列表时触发）
const HISTORY_IDENTITY = 'Weave <neuron@127.0.0.1>';
const HISTORY_GIT_TIMEOUT_MS = 15000;
const HISTORY_GC_TIMEOUT_MS = 60000;
const BACKUP_MANIFEST = 'mindlink-backup.json';
// 元信息索引缓存（不参与导出/备份）：启动时按文件 mtime+size 校验，未变动的文件只读索引、不解析整份知识图谱
const INDEX_FILE = '.neuron-index.json';
const INDEX_VERSION = 2;
// 全文检索索引（不参与导出/备份）：按文件存 [节点id, topic, 小写检索文本, 原始备注, 标签数组, 别名数组]，
// 首次搜索时按需读取，之后搜索不再加载任何知识图谱正文；保存 / 删除时只让对应文件条目失效并按需重建
const SEARCH_INDEX_FILE = '.neuron-search.json';
// v5：检索行末列存文件夹文本；v6：再存原始文件夹明细 [{name, path}]（供 Ctrl+K 顶部「文件夹」分组展示名称 + 路径）
const SEARCH_INDEX_VERSION = 7;
const SEARCH_CACHE_MAX = 24;
const SEARCH_HIT_LIMIT = 100;
const SEARCH_FOLDER_HIT_LIMIT = 20;
// 搜索范围（Ctrl+K 下方「搜索范围」勾选项）：节点标题/原文、备注、标签、别名、文件夹资源、网页链接、图谱名/分类
const SEARCH_SCOPE_FIELDS = ['topic', 'note', 'tags', 'aliases', 'folder', 'link', 'map'];
function normalizeSearchScopes(fields) {
  if (fields === undefined || fields === null || fields === '') return null;
  const list = Array.isArray(fields) ? fields : String(fields).split(',');
  const set = new Set();
  for (const raw of list) {
    const k = String(raw || '').trim().toLowerCase();
    if (SEARCH_SCOPE_FIELDS.includes(k)) set.add(k);
  }
  // 全部取消 / 无效字段 → 按全部范围处理（前端也不会允许全部取消）
  return set.size ? set : null;
}
// 搜索文件范围：maps=<mapId,mapId…>（不传 / 空 = 全部文件）；未知 id 不报错，只是不会命中任何行
function normalizeSearchMaps(maps) {
  if (maps === undefined || maps === null || maps === '') return null;
  const list = Array.isArray(maps) ? maps : String(maps).split(',');
  const set = new Set();
  for (const raw of list) {
    const id = String(raw || '').trim();
    if (id) set.add(id);
  }
  return set.size ? set : null;
}

/** 快捷访问 / 文件夹卡片路径规范化（绝对路径；去两端引号，支持 file:// 链接） */
function normalizeQuickPath(raw) {
  let s = String(raw ?? '').trim();
  if (!s) return { ok: false, error: '缺少文件夹路径' };
  if (s.length > 2048) return { ok: false, error: '文件夹路径太长（最多 2048 个字符）' };
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) s = s.slice(1, -1).trim();
  if (/^file:\/\//i.test(s)) {
    try { s = fileURLToPath(s); } catch { return { ok: false, error: 'file:// 链接无法识别为文件夹路径' }; }
  }
  if (!s) return { ok: false, error: '缺少文件夹路径' };
  if (process.platform === 'win32') {
    const driveAbs = /^[a-zA-Z]:[\\/]/.test(s);
    const uncAbs = /^\\\\[^\\/]+[\\/][^\\/]+/.test(s);
    const deviceAbs = /^\\\\[?.][\\/]/.test(s);
    if (!driveAbs && !uncAbs && !deviceAbs) return { ok: false, error: '请填写以盘符开头的完整路径（例如 E:\\Unity\\项目）' };
  } else if (!s.startsWith('/')) {
    return { ok: false, error: '请填写以 / 开头的完整路径' };
  }
  const resolved = path.resolve(s);
  const trimmed = resolved.replace(/[\\/]+$/, '');
  const name = path.basename(trimmed) || trimmed || resolved;
  return { ok: true, path: resolved, name };
}

function quickAccessKey(p) {
  return process.platform === 'win32' ? String(p || '').toLowerCase() : String(p || '');
}

function makeQuickId() {
  return 'qa_' + crypto.randomBytes(4).toString('hex');
}

/** 读盘清洗快捷访问列表：丢弃非法路径 / 重复路径，补 id 与显示名 */
function sanitizeQuickAccess(rawList) {
  if (!Array.isArray(rawList)) return [];
  const out = [];
  const seenPaths = new Set();
  const seenIds = new Set();
  for (const raw of rawList) {
    if (!raw || typeof raw !== 'object') continue;
    const p = normalizeQuickPath(raw.path ?? raw.url);
    if (!p.ok) continue;
    const key = quickAccessKey(p.path);
    if (seenPaths.has(key)) continue;
    seenPaths.add(key);
    let id = String(raw.id || '').trim().slice(0, 40);
    if (!id || seenIds.has(id)) id = makeQuickId();
    while (seenIds.has(id)) id = makeQuickId();
    seenIds.add(id);
    const name = String(raw.name ?? '').replace(/\s+/g, ' ').trim().slice(0, QUICK_ACCESS_NAME_MAX) || p.name;
    out.push({ id, name, path: p.path });
    if (out.length >= QUICK_ACCESS_MAX) break;
  }
  return out;
}

/** 归一化节点 tags / aliases：字符串或 {text} → 去空、去重（忽略大小写）的字符串数组 */
export function normalizeNodeLabels(raw, maxItems = 40, maxLen = 40) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    const rawText = typeof item === 'string' || typeof item === 'number' ? String(item) : item?.text ?? item?.name ?? '';
    const s = String(rawText).trim().replace(/\s+/g, ' ').slice(0, maxLen);
    if (!s) continue;
    const key = s.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(s);
    if (out.length >= maxItems) break;
  }
  return out;
}

/**
 * 解析高级搜索语法（个人知识库整理用）：
 *   tag:标签（多个为 AND，精确匹配节点标签，忽略大小写；可写 tag:#标签）
 *   in:关键词 / file:关键词（只搜「标题或文件夹」包含该词的知识图谱；多个为 AND）
 *   -词（排除标题 / 备注 / 标签 / 别名里包含该词的节点）
 *   OR（大写或小写都认，前后空格分隔；组内条件 AND，组间 OR）
 *   "短语"（引号内空格不拆词）
 * 没有任何语法时 advanced=false：搜索走原来的关键词 + 自然语言兜底。
 */
export function parseSearchQuery(input) {
  const raw = String(input ?? '').trim();
  const empty = { raw, advanced: false, groups: [], excludes: [] };
  if (!raw) return empty;
  const tokens = [];
  const re = /"([^"]*)"|“([^”]*)”|(\S+)/g;
  let m;
  while ((m = re.exec(raw))) {
    const quoted = m[1] !== undefined ? m[1] : m[2];
    const val = (quoted !== undefined ? quoted : m[3]).trim();
    if (!val) continue;
    tokens.push({ val, quoted: quoted !== undefined });
  }
  if (!tokens.length) return empty;
  const groups = [{ terms: [], tags: [], ins: [] }];
  const excludes = [];
  let advanced = false;
  for (const tk of tokens) {
    if (!tk.quoted && /^or$/i.test(tk.val)) {
      advanced = true;
      const last = groups[groups.length - 1];
      if (last.terms.length || last.tags.length || last.ins.length) groups.push({ terms: [], tags: [], ins: [] });
      continue;
    }
    const g = groups[groups.length - 1];
    if (!tk.quoted) {
      const tagM = /^tag[:：](.+)$/i.exec(tk.val);
      if (tagM) {
        const tag = tagM[1].replace(/^#/, '').trim().toLowerCase();
        if (tag) { g.tags.push(tag); advanced = true; }
        continue;
      }
      const inM = /^(?:in|file)[:：](.+)$/i.exec(tk.val);
      if (inM) {
        const scope = inM[1].trim().toLowerCase();
        if (scope) { g.ins.push(scope); advanced = true; }
        continue;
      }
      if (tk.val.length > 1 && tk.val.startsWith('-')) {
        excludes.push(tk.val.slice(1).toLowerCase());
        advanced = true;
        continue;
      }
    } else {
      advanced = true;
    }
    g.terms.push(tk.val.toLowerCase());
  }
  // in: 只是范围限制，不单独构成正向条件；没有任何普通词或 tag: 的组不产生命中（避免「只有 in:」返回全库）
  const valid = groups.filter((g) => g.terms.length || g.tags.length);
  return { raw, advanced, groups: valid, excludes };
}

function nodeSearchTags(n) {
  return Array.isArray(n.tags) ? n.tags.map((t) => (typeof t === 'string' ? t : t?.text || '')).filter(Boolean).join(' ') : '';
}

/** 节点别名（去空、去重，与 tags 同规则） */
function nodeAliases(n) {
  return normalizeNodeLabels(n.aliases);
}

/** 归一化分类文件夹路径：统一用 / 分隔、去空段、去掉控制字符，禁止相对跳转；根目录返回 '' */
export function normalizeFolderPath(input) {
  const raw = String(input ?? '').replace(/\\/g, '/').trim();
  if (!raw) return '';
  const segs = [];
  for (const part of raw.split('/')) {
    const s = part.replace(/[\u0000-\u001f\u007f]/g, '').trim();
    if (!s || s === '.') continue;
    if (s === '..') { segs.pop(); continue; }
    segs.push(s.slice(0, 80));
  }
  return segs.join('/');
}

/** 分类文件夹名 → 磁盘上可用的目录名（去掉 Windows 非法字符、尾部点 / 空格，避开设备保留名） */
function safeFsSegment(input) {
  let s = String(input ?? '')
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, '_')
    .replace(/[. ]+$/g, '')
    .trim();
  if (!s || s === '.' || s === '..') s = '_';
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(s)) s = '_' + s;
  return s.slice(0, 80);
}

/** 把记录里的分类文件夹路径映射成磁盘相对目录（逐级清理，用 / 分隔；根目录返回 ''） */
function physicalFolderRel(folder) {
  const norm = normalizeFolderPath(folder);
  if (!norm) return '';
  return norm.split('/').map((seg) => safeFsSegment(seg)).join('/');
}

/** 把目录里所有条目移进另一个目录（目标已存在时合并，重名加后缀）；用于文件夹重命名合并等边界情况 */
function mergeMoveDir(srcAbs, dstAbs) {
  fs.mkdirSync(dstAbs, { recursive: true });
  for (const name of fs.readdirSync(srcAbs)) {
    let target = path.join(dstAbs, name);
    if (fs.existsSync(target)) {
      const ext = path.extname(name);
      const base = name.slice(0, name.length - ext.length);
      let i = 1;
      while (fs.existsSync(target)) target = path.join(dstAbs, `${base}-${i++}${ext}`);
    }
    try { fs.renameSync(path.join(srcAbs, name), target); } catch { /* 单个失败不影响其余 */ }
  }
  try { fs.rmdirSync(srcAbs); } catch { /* 非空 / 失败忽略 */ }
}
const ASSET_EXT_BY_MIME = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
  'image/bmp': 'bmp',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/ogg': 'ogv',
  'video/3gpp': '3gp',
  'video/quicktime': 'mov',
  'video/x-matroska': 'mkv',
  'video/matroska': 'mkv',
  'video/mp2t': 'ts',
  'video/mpeg': 'mpg',
  'video/x-msvideo': 'avi',
  'video/avi': 'avi',
  'video/x-ms-wmv': 'wmv',
  'video/x-flv': 'flv',
  'video/x-m4v': 'm4v',
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/wave': 'wav',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/aac': 'aac',
  'audio/ogg': 'ogg',
  'audio/flac': 'flac',
  'audio/x-flac': 'flac',
  'audio/opus': 'opus',
  'text/markdown': 'md',
  'text/x-markdown': 'md',
  'text/plain': 'txt',
  'application/pdf': 'pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/msword': 'doc',
  'text/vtt': 'vtt',
};
const ASSET_MIME_BY_EXT = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  bmp: 'image/bmp',
  mp4: 'video/mp4',
  webm: 'video/webm',
  m4v: 'video/x-m4v',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  flac: 'audio/flac',
  opus: 'audio/opus',
  mov: 'video/quicktime',
  mkv: 'video/x-matroska',
  ts: 'video/mp2t',
  m2ts: 'video/mp2t',
  mts: 'video/mp2t',
  avi: 'video/x-msvideo',
  wmv: 'video/x-ms-wmv',
  flv: 'video/x-flv',
  ogv: 'video/ogg',
  ogg: 'audio/ogg',
  '3gp': 'video/3gpp',
  mpg: 'video/mpeg',
  mpeg: 'video/mpeg',
  md: 'text/markdown; charset=utf-8',
  markdown: 'text/markdown; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  doc: 'application/msword',
  vtt: 'text/vtt; charset=utf-8',
};
const DOC_KIND_BY_EXT = {
  md: 'markdown',
  markdown: 'markdown',
  txt: 'text',
  pdf: 'pdf',
  docx: 'docx',
  doc: 'doc',
};
const VIDEO_EXTS = new Set([
  'mp4', 'webm', 'm4v', 'mov', 'mkv', 'ts', 'm2ts', 'mts', 'avi',
  'wmv', 'flv', 'ogv', '3gp', 'mpg', 'mpeg',
]);
// 浏览器 <video> 原生可播放的容器：其它视频在服务端用 ffmpeg 转成 mp4（H.264 + AAC）
const BROWSER_VIDEO_EXTS = new Set(['mp4', 'webm', 'ogv', 'm4v', '3gp']);
// 音频素材（学习/听课录音等）：浏览器 <audio> 直接播放，不转码
const AUDIO_EXTS = new Set(['mp3', 'wav', 'm4a', 'aac', 'ogg', 'flac', 'opus']);
const IMAGE_MAX_W = 280;
const IMAGE_MAX_H = 240;

let ffmpegCache;
/** 查找可用的 ffmpeg（环境变量 MINDLINK_FFMPEG / PATH / Windows 常见安装位置如 Krita 内置） */
function findFfmpeg() {
  if (ffmpegCache !== undefined) return ffmpegCache;
  const candidates = [];
  if (process.env.MINDLINK_FFMPEG) candidates.push(process.env.MINDLINK_FFMPEG);
  candidates.push(process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
  if (process.platform === 'win32') {
    const roots = [process.env.ProgramFiles || 'C:////Program Files', process.env['ProgramFiles(x86)'] || 'C:////Program Files (x86)'];
    for (const root of roots) {
      try {
        for (const name of fs.readdirSync(root)) {
          if (/^(krita|ffmpeg|handbrake|shotcut)/i.test(name)) {
            candidates.push(path.join(root, name, 'bin', 'ffmpeg.exe'));
            candidates.push(path.join(root, name, 'ffmpeg.exe'));
          }
        }
      } catch { /* ignore */ }
    }
  }
  for (const bin of candidates) {
    try {
      const r = spawnSync(bin, ['-version'], { stdio: 'ignore', timeout: 4000, windowsHide: true });
      if (r.status === 0) { ffmpegCache = bin; return bin; }
    } catch { /* try next */ }
  }
  ffmpegCache = null;
  return null;
}

let ffmpegEncodersCache = null;
function getFfmpegEncoders(bin) {
  if (ffmpegEncodersCache) return ffmpegEncodersCache;
  const set = new Set();
  try {
    const r = spawnSync(bin, ['-hide_banner', '-encoders'], { encoding: 'utf8', timeout: 6000, windowsHide: true });
    for (const line of String(r.stdout || '').split(/\r?\n/)) {
      const m = /^\s*[VAS][.A-Z]{5}\s+([A-Za-z0-9_]+)/.exec(line);
      if (m) set.add(m[1]);
    }
  } catch { /* ignore */ }
  ffmpegEncodersCache = set;
  return set;
}

function runFfmpeg(bin, args, timeoutMs = 15 * 60 * 1000) {
  return new Promise((resolve, reject) => {
    let stderr = '';
    let child;
    try {
      child = spawn(bin, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    } catch (err) {
      reject(err);
      return;
    }
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
      reject(new Error('视频转码超时'));
    }, timeoutMs);
    child.stderr.on('data', (d) => {
      stderr += String(d);
      if (stderr.length > 6000) stderr = stderr.slice(-3000);
    });
    child.on('error', (err) => { clearTimeout(timer); reject(err); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg 退出码 ${code}：${stderr.trim().slice(-260)}`));
    });
  });
}

/** 读原始视频的视频 / 音频编码名，判断是否可以直接无损换封装成浏览器可播的 MP4（只认 H.264 + AAC/MP3） */
function probeCodecs(ffmpeg, input) {
  const ffprobe = path.join(path.dirname(ffmpeg), process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe');
  const probeBin = fs.existsSync(ffprobe) ? ffprobe : null;
  const read = (args) => {
    const r = spawnSync(probeBin || ffmpeg, args, { encoding: 'utf8', timeout: 10000, windowsHide: true });
    return String(r.stdout || '') + String(r.stderr || '');
  };
  let video = '';
  let audio = '';
  try {
    if (probeBin) {
      video = read(['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name', '-of', 'default=nw=1:nk=1', input]).trim().split(/\r?\n/)[0] || '';
      audio = read(['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=codec_name', '-of', 'default=nw=1:nk=1', input]).trim().split(/\r?\n/)[0] || '';
    } else {
      const out = read(['-hide_banner', '-i', input]);
      const vm = /Stream #[^\n]*Video: ([a-z0-9_]+)/i.exec(out);
      const am = /Stream #[^\n]*Audio: ([a-z0-9_]+)/i.exec(out);
      if (vm) video = vm[1].toLowerCase();
      if (am) audio = am[1].toLowerCase();
    }
  } catch { /* ignore */ }
  return { video: video.toLowerCase(), audio: audio.toLowerCase() };
}

/** 把浏览器不能直接播放的视频（mkv / ts / avi / mov / flv / wmv …）转成 mp4，返回 mp4 二进制 */
async function transcodeVideoToMp4(ffmpeg, buffer, ext) {
  const tmpDir = path.join(os.tmpdir(), 'mindlink-transcode');
  fs.mkdirSync(tmpDir, { recursive: true });
  const tag = `${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  const input = path.join(tmpDir, `in-${tag}.${ext || 'video'}`);
  const out1 = path.join(tmpDir, `out-${tag}-remux.mp4`);
  const out2 = path.join(tmpDir, `out-${tag}-enc.mp4`);
  fs.writeFileSync(input, buffer);
  try {
    // 1) 仅当视频已经是 H.264（音频 AAC/MP3/无）时才无损换封装成 MP4，避免把 MPEG-4 Part 2 等浏览器不支持的编码直接塞进 mp4
    const codecs = probeCodecs(ffmpeg, input);
    const remuxOk = codecs.video === 'h264' && (!codecs.audio || codecs.audio === 'aac' || codecs.audio === 'mp3');
    if (remuxOk) {
      try {
        await runFfmpeg(ffmpeg, ['-y', '-v', 'error', '-i', input, '-map', '0:v:0?', '-map', '0:a:0?', '-c', 'copy', '-movflags', '+faststart', out1]);
        if (fs.existsSync(out1) && fs.statSync(out1).size > 0) return fs.readFileSync(out1);
      } catch { /* 换封装不兼容，走重新编码 */ }
    }
    // 2) 兜底重新编码 H.264 + AAC（兼容所有浏览器）；不同 ffmpeg 构建可用编码器不同（如 Krita 自带的是 libopenh264）
    const enc = getFfmpegEncoders(ffmpeg);
    let vArgs;
    if (enc.has('libx264')) vArgs = ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p'];
    else if (enc.has('libopenh264')) vArgs = ['-c:v', 'libopenh264', '-b:v', '2500k', '-g', '30', '-pix_fmt', 'yuv420p'];
    else if (enc.has('mpeg4')) vArgs = ['-c:v', 'mpeg4', '-q:v', '4', '-pix_fmt', 'yuv420p'];
    else vArgs = ['-c:v', 'mpeg4'];
    const aArgs = enc.has('aac') ? ['-c:a', 'aac', '-b:a', '160k'] : ['-c:a', 'aac'];
    await runFfmpeg(ffmpeg, [
      '-y', '-v', 'error', '-i', input,
      '-map', '0:v:0?', '-map', '0:a:0?',
      ...vArgs, ...aArgs,
      '-movflags', '+faststart', out2,
    ]);
    if (!fs.existsSync(out2) || fs.statSync(out2).size === 0) throw new Error('转码输出为空');
    return fs.readFileSync(out2);
  } finally {
    for (const f of [input, out1, out2]) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } }
  }
}

function extFromName(name) {
  const m = String(name || '').toLowerCase().match(/\.([a-z0-9]+)$/);
  return m ? m[1] : '';
}

function normalizeExt(ext) {
  if (ext === 'markdown') return 'md';
  if (ext === 'jpeg') return 'jpg';
  return ext;
}

function fitImageSize(width, height) {
  if (!width || !height) return null;
  const scale = Math.min(1, IMAGE_MAX_W / width, IMAGE_MAX_H / height);
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/** 读取常见图片二进制头里的原始宽高（PNG / GIF / JPEG / WebP / BMP / SVG） */
export function imageDimensions(buffer, ext = '') {
  if (!buffer || buffer.length < 12) return null;
  try {
    if (buffer.length >= 24 && buffer.readUInt32BE(0) === 0x89504e47) {
      return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
    }
    const head6 = buffer.subarray(0, 6).toString('ascii');
    if (head6 === 'GIF87a' || head6 === 'GIF89a') {
      return { width: buffer.readUInt16LE(6), height: buffer.readUInt16LE(8) };
    }
    if (buffer[0] === 0xff && buffer[1] === 0xd8) {
      let i = 2;
      while (i + 9 < buffer.length) {
        if (buffer[i] !== 0xff) { i++; continue; }
        const marker = buffer[i + 1];
        if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
          return { height: buffer.readUInt16BE(i + 5), width: buffer.readUInt16BE(i + 7) };
        }
        if (marker >= 0xd0 && marker <= 0xd9) { i += 2; continue; }
        if (marker === 0xda) break;
        i += 2 + buffer.readUInt16BE(i + 2);
      }
      return null;
    }
    if (buffer.length >= 30 && buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') {
      const chunk = buffer.subarray(12, 16).toString('ascii');
      if (chunk === 'VP8X') {
        const w = 1 + (buffer[24] | (buffer[25] << 8) | (buffer[26] << 16));
        const h = 1 + (buffer[27] | (buffer[28] << 8) | (buffer[29] << 16));
        return { width: w, height: h };
      }
      if (chunk === 'VP8 ' && buffer.length >= 30) {
        return { width: buffer.readUInt16LE(26) & 0x3fff, height: buffer.readUInt16LE(28) & 0x3fff };
      }
      return null;
    }
    if (buffer[0] === 0x42 && buffer[1] === 0x4d && buffer.length >= 26) {
      return { width: buffer.readInt32LE(18), height: Math.abs(buffer.readInt32LE(22)) };
    }
    if (ext === 'svg') {
      const text = buffer.toString('utf8').slice(0, 4000);
      const wm = text.match(/\bwidth\s*=\s*["']\s*([\d.]+)/i);
      const hm = text.match(/\bheight\s*=\s*["']\s*([\d.]+)/i);
      if (wm && hm) return { width: Math.round(Number(wm[1])) || 200, height: Math.round(Number(hm[1])) || 150 };
      const vb = text.match(/viewBox\s*=\s*["']\s*[-\d.]+\s+[-\d.]+\s+([\d.]+)\s+([\d.]+)/i);
      if (vb) return { width: Math.round(Number(vb[1])) || 200, height: Math.round(Number(vb[2])) || 150 };
      return { width: 200, height: 150 };
    }
    return null;
  } catch {
    return null;
  }
}
const NODE_FIELDS = [
  'style',
  'tags',
  'aliases',
  'icons',
  'hyperLink',
  'expanded',
  'image',
  'branchColor',
  'dangerouslySetInnerHTML',
  'note',
  'metadata',
  'direction',
  'rich',
  'media',
];

const MEDIA_KINDS = new Set(['video', 'folder', 'link', 'markdown', 'docx', 'pdf', 'txt', 'text', 'doc', 'url', 'file', 'embed']);
// 可以「挂载在选中文字上」的资源类型（图片 / 视频排版复杂，仍然只做节点卡片）
export const INLINE_MOUNT_KINDS = new Set(['folder', 'link', 'markdown', 'docx', 'pdf', 'txt', 'text', 'doc', 'url', 'audio']);

function sanitizeRich(raw) {
  if (!Array.isArray(raw)) return undefined;
  const out = [];
  for (const r of raw) {
    if (!r || typeof r.t !== 'string' || !r.t) continue;
    const item = { t: r.t };
    if (r.b) item.b = true;
    if (typeof r.c === 'string' && r.c) item.c = r.c.slice(0, 32);
    if (typeof r.l === 'string' && r.l) item.l = r.l.slice(0, 4096);
    if (typeof r.r === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(r.r)) item.r = r.r;
    out.push(item);
  }
  return out.length ? out : undefined;
}

/**
 * 清洗视频区域标签（片段）：{ id, label, start, end, parent?, thumb? }
 * - 片段 = 原视频上的时间区间引用（不复制视频）；parent 指向父片段 id，实现「切开的部分继续切开」的嵌套切片
 * - 子片段范围必须落在父片段内；最多 2000 个、嵌套最多 8 层；父片段无效时只丢弃 parent（片段保留为顶层）
 * - thumb 为片段第一帧缩略图的资产地址（/assets/...，可选）
 */
function sanitizeVideoRegions(raw) {
  if (!Array.isArray(raw)) return [];
  const VIDEO_REGION_LIMIT = 2000;
  const VIDEO_REGION_MAX_DEPTH = 8;
  const seen = new Set();
  const parsed = [];
  const parseT = (v) => {
    if (typeof v === 'number') return v;
    const s = String(v ?? '').trim();
    if (/^\d+(?:\.\d+)?$/.test(s)) return Number(s);
    if (!s.includes(':')) return NaN;
    const parts = s.split(':').map(Number);
    if (!parts.length || parts.length > 3 || parts.some((n) => !Number.isFinite(n) || n < 0)) return NaN;
    return parts.reduce((acc, n) => acc * 60 + n, 0);
  };
  for (const r of raw) {
    if (!r || typeof r !== 'object') continue;
    const start = parseT(r.start);
    const end = parseT(r.end);
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
    const s = Math.min(24 * 3600, Math.round(Math.max(0, start) * 100) / 100);
    const e = Math.min(24 * 3600, Math.round(Math.max(0, end) * 100) / 100);
    if (!(e > s)) continue;
    const label = String(r.label ?? r.name ?? '').trim().replace(/\s+/g, ' ').slice(0, 60) || '视频区域';
    let id = String(r.id ?? '').trim();
    if (!/^[a-z0-9_-]{1,32}$/i.test(id) || seen.has(id)) id = 'r' + randomHex(3) + parsed.length.toString(36);
    seen.add(id);
    const item = { id, label, start: s, end: e };
    const thumb = typeof r.thumb === 'string' ? r.thumb.trim() : '';
    if (/^\/assets\/[A-Za-z0-9._-]{1,160}$/.test(thumb)) item.thumb = thumb;
    const parent = typeof r.parent === 'string' ? r.parent.trim() : '';
    parsed.push({ item, parent: parent && parent !== id ? parent : '' });
    if (parsed.length >= VIDEO_REGION_LIMIT) break;
  }
  const byId = new Map(parsed.map((p) => [p.item.id, p.item]));
  const parentOf = new Map(parsed.map((p) => [p.item.id, p.parent]));
  for (const p of parsed) {
    const pid = p.parent;
    if (!pid || !byId.has(pid)) continue;
    const parent = byId.get(pid);
    if (p.item.start < parent.start - 0.005 || p.item.end > parent.end + 0.005) continue;
    let cur = parent;
    let depth = 0;
    let ok = true;
    const visited = new Set([p.item.id]);
    while (cur) {
      if (visited.has(cur.id)) { ok = false; break; }
      visited.add(cur.id);
      depth++;
      if (depth > VIDEO_REGION_MAX_DEPTH) { ok = false; break; }
      const nextId = parentOf.get(cur.id);
      cur = nextId && nextId !== cur.id ? byId.get(nextId) : null;
    }
    if (!ok) continue;
    p.item.parent = pid;
  }
  return parsed.map((p) => p.item);
}

function sanitizeMedia(raw) {
  if (!Array.isArray(raw)) return undefined;
  const out = [];
  const usedIds = new Set();
  for (const m of raw) {
    if (!m || typeof m !== 'object' || typeof m.url !== 'string' || !m.url) continue;
    // 资料类型向前兼容：已知类型原样保留；未来新增类型（如 audio）只要求安全标识符，原样保留不清洗成 file
    const rawKind = String(m.kind || '').trim().toLowerCase();
    const kind = MEDIA_KINDS.has(rawKind) ? rawKind : (/^[a-z][a-z0-9_-]{0,31}$/.test(rawKind) ? rawKind : 'file');
    // 文件夹资源（kind:'folder'）的 url 存硬盘上的绝对路径：去首尾空白、最长 1024；
    // 网页链接资源（kind:'link'）只接受 http(s) 网页地址（去首尾空白，最长 4096），其它协议（javascript: / file: 等）丢弃
    const item = { kind, url: kind === 'folder' ? m.url.trim().slice(0, 1024) : kind === 'link' ? m.url.trim().slice(0, 4096) : m.url.slice(0, 4096) };
    if (!item.url) continue;
    if (kind === 'link') {
      try {
        const u = new URL(item.url);
        if (u.protocol !== 'http:' && u.protocol !== 'https:') continue;
      } catch { continue; }
    }
    if (typeof m.name === 'string' && m.name) item.name = m.name.slice(0, 300);
    // 文字内挂载的资源引用：节点 media 项带稳定 id + inline:true，节点 rich 的 run.r 指向这个 id
    if (INLINE_MOUNT_KINDS.has(kind)) {
      if (typeof m.id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(m.id) && !usedIds.has(m.id)) {
        item.id = m.id;
        usedIds.add(m.id);
        if (m.inline === true) item.inline = true;
      } else if (m.inline === true) {
        let nid = 'm' + randomHex(4);
        while (usedIds.has(nid)) nid = 'm' + randomHex(4);
        item.id = nid;
        usedIds.add(nid);
        item.inline = true;
      }
    }
    if (m.size) item.size = Number(m.size) || 0;
    if (typeof m.provider === 'string' && m.provider) item.provider = m.provider.slice(0, 32);
    if (typeof m.title === 'string' && m.title) item.title = m.title.slice(0, 300);
    // 图片 / 本地视频在编辑模式下可拖拽调整显示尺寸，尺寸随附件项保存
    const w = Number(m.width);
    const h = Number(m.height);
    if (Number.isFinite(w) && w > 0) item.width = Math.max(40, Math.min(4000, Math.round(w)));
    if (Number.isFinite(h) && h > 0) item.height = Math.max(24, Math.min(4000, Math.round(h)));
    // 视频学习辅助：外挂字幕引用 + 区域标签（旧版片段）/ 片段子节点区间 + 首帧封面只对本地视频保留
    if (kind === 'video') {
      if (m.subtitle && typeof m.subtitle === 'object' && typeof m.subtitle.url === 'string' && m.subtitle.url.startsWith('/assets/')) {
        item.subtitle = {
          url: m.subtitle.url.slice(0, 4096),
          name: String(m.subtitle.name || '字幕').slice(0, 200),
        };
      }
      // 片段子节点：clip = 原视频上的时间区间引用（不复制视频）；poster = 片段第一帧缩略图
      if (m.clip && typeof m.clip === 'object') {
        const toSec = (v) => {
          if (typeof v === 'number') return v;
          const t = String(v ?? '').trim();
          if (/^\d+(?:\.\d+)?$/.test(t)) return Number(t);
          if (!t.includes(':')) return NaN;
          const parts = t.split(':').map(Number);
          if (!parts.length || parts.length > 3 || parts.some((n) => !Number.isFinite(n) || n < 0)) return NaN;
          return parts.reduce((acc, n) => acc * 60 + n, 0);
        };
        const s = toSec(m.clip.start);
        const e = toSec(m.clip.end);
        if (Number.isFinite(s) && Number.isFinite(e)) {
          const cs = Math.min(24 * 3600, Math.round(Math.max(0, s) * 100) / 100);
          const ce = Math.min(24 * 3600, Math.round(Math.max(0, e) * 100) / 100);
          if (ce > cs + 0.01) item.clip = { start: cs, end: ce };
        }
      }
      const poster = typeof m.poster === 'string' ? m.poster.trim() : '';
      if (/^\/assets\/[A-Za-z0-9._-]{1,160}$/.test(poster)) item.poster = poster;
      const regions = sanitizeVideoRegions(m.regions);
      if (regions.length) item.regions = regions;
      // 视频书签：时间点 / 范围段（at → end，原视频时间轴上；和 regions/clip 一样随附件保存）
      const marks = normalizeVideoBookmarks(m.videoBookmarks);
      if (marks.length) item.videoBookmarks = marks;
    }
    out.push(item);
  }
  return out.length ? out : undefined;
}

/** 统一清洗底部书签：只保留稳定字段，防止脏数据写盘（每张图最多 500 个） */
export function cleanBookmarks(input) {
  if (!Array.isArray(input)) return [];
  const out = [];
  const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
  for (const b of input) {
    if (!b || typeof b !== 'object') continue;
    const nodeId = String(b.nodeId || '');
    if (!nodeId) continue;
    const v = b.view && typeof b.view === 'object' ? b.view : {};
    out.push({
      id: String(b.id || randomHex(6)),
      name: String(b.name || '书签').trim().slice(0, 80) || '书签',
      nodeId,
      view: {
        x: num(v.x, 0),
        y: num(v.y, 0),
        scale: Math.min(4, Math.max(0.1, num(v.scale, 1))),
        dx: num(v.dx, 0),
        dy: num(v.dy, 0),
      },
      createdAt: b.createdAt || new Date().toISOString(),
      updatedAt: b.updatedAt || b.createdAt || new Date().toISOString(),
    });
    if (out.length >= 500) break;
  }
  return out;
}

export function randomHex(bytes) {
  return crypto.randomBytes(bytes).toString('hex');
}

// Windows 上目标文件被杀毒 / 同步盘 / 搜索索引短暂占用时 rename 会抛 EPERM / EBUSY / EACCES：退避重试几次（最多多等 450ms）
const RENAME_RETRY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);
const RENAME_RETRY_DELAYS_MS = [30, 60, 120, 240];

function sleepSync(ms) {
  if (!(ms > 0)) return;
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch { /* ignore */ }
}

/**
 * 原子写盘：先写同目录临时文件，再改名替换目标；失败时清理临时文件并抛出原错误（目标文件保持不变）。
 * 临时文件与目标同目录（同一分区）保证 rename 是原子的，不会出现读到半截 JSON 的中间态。
 */
export function atomicWriteFileSync(file, data, { encoding } = {}) {
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${randomHex(2)}`;
  try {
    fs.writeFileSync(tmp, data, encoding === undefined ? undefined : encoding);
    for (let attempt = 0; ; attempt++) {
      try {
        fs.renameSync(tmp, file);
        return;
      } catch (err) {
        if (!RENAME_RETRY_CODES.has(err?.code) || attempt >= RENAME_RETRY_DELAYS_MS.length) throw err;
        sleepSync(RENAME_RETRY_DELAYS_MS[attempt]);
      }
    }
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    throw err;
  }
}

export function walkNodes(node, fn) {
  if (!node || typeof node !== 'object') return;
  fn(node);
  if (Array.isArray(node.children)) {
    for (const child of node.children) walkNodes(child, fn);
  }
}

export function findNode(root, id) {
  let found = null;
  walkNodes(root, (n) => {
    if (!found && n.id === id) found = n;
  });
  return found;
}

export function countNodes(root) {
  let count = 0;
  walkNodes(root, () => count++);
  return count;
}

/**
 * 星空图谱的分组口径（与侧栏文件夹树一致）：
 * - 领域：`思维导图/<大分类>`、`知识库/<子库>` 取前两段；其余取第一段；根目录单独一组
 * - 组（领域内一级子文件夹）：领域路径之后的第一个文件夹名；直接放在领域根下的文件归到领域本身
 */
export function graphFolderInfo(folder) {
  const parts = String(folder || '').split('/').filter(Boolean);
  let domain;
  let domainLabel;
  let depth;
  if (!parts.length) {
    domain = '（根目录）';
    domainLabel = '（根目录）';
    depth = 0;
  } else if (parts[0] === '思维导图' && parts[1]) {
    domain = '思维导图/' + parts[1];
    domainLabel = parts[1];
    depth = 2;
  } else if (parts[0] === '知识库' && parts[1]) {
    domain = '知识库/' + parts[1];
    domainLabel = domain;
    depth = 2;
  } else {
    domain = parts[0];
    domainLabel = parts[0];
    depth = 1;
  }
  const rest = parts.slice(depth);
  const sub = rest.join('/');
  const first = rest[0] || '';
  return {
    folder: String(folder || ''),
    domain,
    domainLabel,
    sub,
    group: first ? `${domain}/${first}` : domain,
    groupLabel: first || domainLabel,
    direct: !first,
  };
}

function sanitizeNode(raw) {
  if (!raw || typeof raw !== 'object') return { id: randomHex(8), topic: '未命名' };
  const out = {
    id: String(raw.id ?? randomHex(8)),
    topic: String(raw.topic ?? ''),
  };
  for (const field of NODE_FIELDS) {
    if (raw[field] !== undefined) out[field] = raw[field];
  }
  // 标签 / 别名统一成去重字符串数组（丢弃空项，避免脏数据进入搜索索引与标签聚合）
  if (raw.tags !== undefined) {
    const tags = normalizeNodeLabels(raw.tags);
    if (tags.length) out.tags = tags;
    else delete out.tags;
  }
  if (raw.aliases !== undefined) {
    const aliases = normalizeNodeLabels(raw.aliases);
    if (aliases.length) out.aliases = aliases;
    else delete out.aliases;
  }
  // 星空图谱分组标记：打了标记的节点在「章节结构」星空图谱里与全部子节点合并成一个 🏷 节点显示
  if (typeof raw.mark === 'string' && raw.mark.trim()) out.mark = raw.mark.trim().slice(0, 60);
  // 图示标签：学习进度（艾宾浩斯遗忘曲线）/ 重要程度 1–5 / 通用图标标签（白名单 key）
  if (raw.study !== undefined) {
    const study = normalizeStudy(raw.study);
    if (study) out.study = study;
    else delete out.study;
  }
  if (raw.priority !== undefined) {
    const priority = normalizePriority(raw.priority);
    if (priority !== null) out.priority = priority;
    else delete out.priority;
  }
  if (raw.iconTags !== undefined) {
    const iconTags = normalizeIconTags(raw.iconTags);
    if (iconTags.length) out.iconTags = iconTags;
    else delete out.iconTags;
  }
  if (raw.rich !== undefined) {
    const rich = sanitizeRich(raw.rich);
    if (rich) out.rich = rich;
    else delete out.rich;
  }
  if (raw.media !== undefined) {
    const media = sanitizeMedia(raw.media);
    if (media) out.media = media;
    else delete out.media;
  }
  // 行内挂载资源一致性：rich run.r 指向的媒体项必须存在；不再被任何文字引用的资源自动恢复成普通附件卡片
  if (Array.isArray(out.media)) {
    const ids = new Set(out.media.filter((m) => m.id).map((m) => m.id));
    if (Array.isArray(out.rich)) {
      let dropped = false;
      for (const r of out.rich) {
        if (r.r && !ids.has(r.r)) { delete r.r; dropped = true; }
      }
      if (dropped && !out.rich.some((r) => r.b || r.c || r.l || r.r)) delete out.rich;
    }
    const used = new Set((out.rich || []).map((r) => r && r.r).filter(Boolean));
    for (const m of out.media) {
      if (m.inline && (!m.id || !used.has(m.id))) delete m.inline;
    }
  } else if (Array.isArray(out.rich)) {
    let dropped = false;
    for (const r of out.rich) if (r.r) { delete r.r; dropped = true; }
    if (dropped && !out.rich.some((r) => r.b || r.c || r.l || r.r)) delete out.rich;
  }
  if (Array.isArray(raw.children) && raw.children.length) {
    out.children = raw.children.map(sanitizeNode);
  }
  return out;
}

function sanitizeData(data) {
  if (!data || typeof data !== 'object' || !data.nodeData) {
    throw new Error('data.nodeData 缺失');
  }
  const out = { nodeData: sanitizeNode(data.nodeData) };
  if (data.direction !== undefined) out.direction = data.direction;
  if (Array.isArray(data.arrows) && data.arrows.length) out.arrows = data.arrows;
  if (Array.isArray(data.summaries) && data.summaries.length) out.summaries = data.summaries;
  return out;
}

function wrapDocHtml(body) {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>
  *{box-sizing:border-box}
  body{font-family:"Microsoft YaHei","PingFang SC","Noto Sans SC",system-ui,sans-serif;color:#1f2328;line-height:1.75;font-size:15px;padding:22px 28px;margin:0;max-width:900px}
  h1,h2,h3,h4{line-height:1.35;margin:1.1em 0 .5em;font-weight:600}
  h1{font-size:1.55em;border-bottom:1px solid #e3e6ea;padding-bottom:.3em}
  h2{font-size:1.28em}
  h3{font-size:1.1em}
  p{margin:.55em 0}
  code{background:#f3f5f8;border-radius:4px;padding:.12em .36em;font-family:Consolas,"Courier New",monospace;font-size:.92em}
  pre{background:#f6f8fa;border-radius:8px;padding:12px 14px;overflow:auto}
  pre code{background:none;padding:0}
  blockquote{margin:.8em 0;padding:.2em 1em;border-left:3px solid #d7dce3;color:#57606a;background:#fafbfc}
  table{border-collapse:collapse;margin:.8em 0;display:block;overflow-x:auto}
  th,td{border:1px solid #d0d7de;padding:5px 10px;text-align:left}
  th{background:#f6f8fa}
  img{max-width:100%}
  a{color:#2f6fed}
  hr{border:0;border-top:1px solid #e3e6ea;margin:1.2em 0}
  </style></head><body>${body}</body></html>`;
}

function hashFileSha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const rs = fs.createReadStream(filePath);
    rs.on('error', reject);
    rs.on('data', (chunk) => hash.update(chunk));
    rs.on('end', () => resolve(hash.digest('hex').slice(0, 20)));
  });
}

function slugify(title) {
  const base = String(title || '未命名')
    .normalize('NFKC')
    .trim()
    .replace(/[\\/:*?"<>|]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40);
  return base || 'map';
}

function noteSnippet(text, terms, max = 72) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  const lower = clean.toLowerCase();
  let idx = -1;
  for (const term of terms) {
    const i = lower.indexOf(term);
    if (i >= 0 && (idx < 0 || i < idx)) idx = i;
  }
  if (idx < 0) return clean.slice(0, max);
  const start = Math.max(0, idx - 20);
  const end = Math.min(clean.length, start + max);
  return (start > 0 ? '…' : '') + clean.slice(start, end) + (end < clean.length ? '…' : '');
}

// XMind 图片引用 → 给用户看的短名（data: 内嵌图没有文件名；xap:resources/a/b.png 取文件名）
function xmindImageLabel(src) {
  const s = String(src || '');
  if (/^data:/i.test(s)) return '内嵌图片';
  const tail = s.replace(/^xap:/i, '').split(/[\\/]/).filter(Boolean).pop();
  return tail || s.slice(0, 60) || '未知图片';
}

function extractXmindNote(t) {
  const n = t?.notes;
  if (!n) return '';
  if (typeof n === 'string') return n;
  if (typeof n.plain?.content === 'string') return n.plain.content;
  if (typeof n.realHTML?.content === 'string') {
    return n.realHTML.content.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  }
  return '';
}

function convertXmindTopic(t, resolveImage) {
  const node = {
    id: String(t?.id || randomHex(8)),
    topic: String(t?.title || '未命名'),
  };
  const note = extractXmindNote(t);
  if (note) node.note = note;
  if (typeof t?.href === 'string' && t.href) node.hyperLink = t.href;
  if (Array.isArray(t?.labels) && t.labels.length) {
    node.tags = t.labels.map((l) => (typeof l === 'string' ? l : String(l?.text || '') )).filter(Boolean);
  }
  if (t?.image && typeof t.image.src === 'string' && typeof resolveImage === 'function') {
    try {
      const resolved = resolveImage(t.image.src);
      if (resolved) node.image = resolved;
    } catch (err) {
      console.warn('[vault] 读取 xmind 图片失败:', t.image.src, err.message);
    }
  }
  const kids = Array.isArray(t?.children?.attached)
    ? t.children.attached.map((k) => convertXmindTopic(k, resolveImage))
    : [];
  if (kids.length) node.children = kids;
  return node;
}

// XMind 新画布的默认名字（「画布 1」「Canvas 1」「Sheet 1」「未命名」…）没有区分度：导入时优先用文件名
const GENERIC_SHEET_TITLE = /^(?:画布|画板|canvas|sheet|工作表|页面|page|未命名(?:知识图谱|画布|画板)?)(?:\s*[-_#]?\s*\d+)?$/i;

function importFileBase(filename) {
  if (!filename) return '';
  const base = String(filename).replace(/\\/g, '/').split('/').pop() || '';
  return base.replace(/\.[^.\/]+$/, '').trim();
}

/**
 * 导入 .xmind 时决定每张画布在 Weave 库里的名字：
 * - 有文件名：单画布直接用文件名；多画布用「文件名 - 画布名」，默认画布名（画布 1…）则用「文件名 2、文件名 3」
 * - 没有文件名：用有意义的画布名 → 根主题 → 回退原画布名
 */
export function pickXmindImportTitle(sheetTitle, rootTopic, fileBase, index, total) {
  const sheet = String(sheetTitle || '').trim();
  const root = String(rootTopic || '').trim();
  const meaningfulSheet = sheet && !GENERIC_SHEET_TITLE.test(sheet) ? sheet : '';
  const base = String(fileBase || '').trim();
  if (base) {
    if (total <= 1) return base;
    if (meaningfulSheet && meaningfulSheet !== base) return `${base} - ${meaningfulSheet}`;
    return index === 0 ? base : `${base} ${index + 1}`;
  }
  if (meaningfulSheet) return meaningfulSheet;
  const meaningfulRoot = root && !GENERIC_SHEET_TITLE.test(root) ? root : '';
  if (meaningfulRoot) return meaningfulRoot;
  return sheet || root || '导入的知识图谱';
}

/**
 * 解析 .xmind（新版 zip + content.json）。返回 [{title, sheetTitle, rootNode}]
 * resolveImage(src) 可把 xmind 内部图片/资源引用转换成 {url,width,height}
 */
export function parseXmindBuffer(buffer, resolveImage) {
  let zip;
  try {
    zip = unzipSync(new Uint8Array(buffer));
  } catch {
    throw new Error('不是有效的 .xmind 文件（无法解压）');
  }
  const entry = zip['content.json'];
  if (!entry) {
    if (zip['content.xml']) {
      throw new Error('这是旧版 XMind 8 格式（content.xml），请先用 XMind 另存为新版 .xmind 再导入');
    }
    throw new Error('xmind 文件里找不到 content.json');
  }
  let json;
  try {
    json = JSON.parse(strFromU8(entry));
  } catch {
    throw new Error('content.json 解析失败');
  }
  const sheets = Array.isArray(json) ? json : Array.isArray(json?.sheets) ? json.sheets : [];
  const out = [];
  for (const sheet of sheets) {
    const rootTopic = sheet?.rootTopic;
    if (!rootTopic) continue;
    const rootNode = convertXmindTopic(rootTopic, resolveImage);
    const sheetTitle = String(sheet.title || '').trim();
    const title = sheetTitle || String(rootNode.topic || '导入的知识图谱').trim() || '导入的知识图谱';
    out.push({ title, sheetTitle, rootNode });
  }
  if (!out.length) throw new Error('xmind 文件里没有可导入的画布');
  return out;
}


/** 播放进度文件容错清洗：只保留合法数字 / 字符串键，剔除坏数据 */
function sanitizePlayback(raw) {
  const out = { version: 1, items: {} };
  const src = raw && typeof raw === 'object' && raw.items && typeof raw.items === 'object' ? raw.items : null;
  if (!src) return out;
  for (const mid of Object.keys(src).slice(0, PLAYBACK_MAX_MAPS)) {
    if (!/^[\w-]{1,80}$/.test(mid)) continue;
    const bucket = src[mid];
    if (!bucket || typeof bucket !== 'object') continue;
    const dst = {};
    for (const k of Object.keys(bucket).slice(0, PLAYBACK_MAX_PER_MAP)) {
      const v = bucket[k];
      if (!v || typeof v !== 'object' || typeof k !== 'string' || !k || k.length > 300) continue;
      const t = Number(v.t), d = Number(v.d);
      if (!Number.isFinite(t) || !Number.isFinite(d) || t < 0 || d < 0) continue;
      dst[k] = { t: Math.round(t * 100) / 100, d: Math.round(d * 100) / 100, at: Number.isFinite(Number(v.at)) ? Number(v.at) : 0 };
    }
    if (Object.keys(dst).length) out.items[mid] = dst;
  }
  return out;
}

export class Vault {
  constructor(dir, opts = {}) {
    this.dir = path.resolve(dir);
    fs.mkdirSync(this.dir, { recursive: true });
    this.assetsDir = path.join(this.dir, 'assets');
    // 历史版本（git）参数：默认见 HISTORY_* 常量；单测可传 historyMinIntervalMs / historyRetentionMs / historyGcIntervalMs / historyNow（注入时钟）
    const opt = (v, d) => (v === undefined || v === null ? d : v);
    this._historyMinInterval = Math.max(0, Number(opt(opts.historyMinIntervalMs, HISTORY_MIN_INTERVAL_MS)) || 0);
    this._historyRetention = Math.max(1, Number(opt(opts.historyRetentionMs, HISTORY_RETENTION_MS)) || 1);
    this._historyGcInterval = Math.max(0, Number(opt(opts.historyGcIntervalMs, HISTORY_GC_INTERVAL_MS)) || 0);
    this._historyNow = typeof opts.historyNow === 'function' ? opts.historyNow : () => Date.now();
    this._historyLast = new Map(); // 图ID -> 最近一次快照时间（ms），免去每次保存都查 refs
    this._historySeq = 0;
    this._historyRepoReady = false; // 是否已确认 .history.git 可用
    this._historyDisabled = false; // git 不可用 / 仓库路径被占用：本次进程内停用（只 warn 一次，不影响保存）
    this._historyLastPrune = -Infinity; // 上次过期清理时间（ms）
    this.maps = new Map(); // id -> record（含 fileName = 相对库根的路径，如 "分类/图名-id/图名-id.mind.json"；data 为按需读取的惰性属性，见 _attachData）
    this._assetIndex = new Map(); // 资源文件名 -> Set<绝对路径>（根 assets 共享池 + 每张图谱文件夹内的 assets）
    this._migrating = false;
    this.folders = new Set(); // 分类文件夹路径（"学习/Unity" 形式，已展开所有上级）
    this.quickAccess = []; // 顶栏快捷访问：[{ id, name, path }]（全局，vault 级，见 quick-access.json）
    this.favorites = []; // 全局收藏（跨文件常看节点）：[{ id, mapId, nodeId, name, mapTitle, at }]（vault 级，见 favorites.json）
    this.playback = { version: 1, items: {} }; // 视频播放进度（vault 级，见 .playback.json）
    this._playbackTimer = null;
    this.corruptFiles = []; // 解析失败被跳过的 .mind.json（loadAll 时收集；供 /api/health 与启动提示，原文件不动）
    // 派生索引（链接计数 / 反向索引 / 搜索结果缓存），随每次 write 增量更新
    this._outIndex = new Map(); // mapId -> Map(targetMapId -> 链接条目数)
    this._inIndex = new Map(); // mapId -> Map(sourceMapId -> 链接条目数)
    this._linkVersion = 0;
    this._pairCache = null;
    this._previewCache = new Map(); // 节点悬停预览缓存（key: mapId:nodeId@updatedAt，LRU 上限 400）
    this._walkCache = new Map(); // mapId -> { root, idx }（节点元信息/行内链接索引，供双链图谱按需复用）
    this._searchCache = new Map();
    this._indexFile = path.join(this.dir, INDEX_FILE);
    this._cachedIndex = null;
    this._indexSaveTimer = null;
    this._indexDirty = false;
    // 全文检索索引：懒加载 + 每文件条目（sig 与元信息索引一致时直接复用）
    this._searchFile = path.join(this.dir, SEARCH_INDEX_FILE);
    this._searchIdx = null; // { version, files: { fileName: { sig, nodes: [[id, topic, hay, note]] } } }
    this._searchIdxSaveTimer = null;
    this.loadAll();
  }

  /** 保存图片 / GIF / 视频等二进制资源，按内容哈希去重，返回可引用的 url 与尺寸（传 mapId 则存进该图谱自己的文件夹） */
  saveAsset(buffer, { mime = '', filename = '', mapId = '' } = {}) {
    if (!buffer || !buffer.length) throw new Error('文件内容为空');
    let ext = normalizeExt(extFromName(filename));
    if (!ASSET_MIME_BY_EXT[ext]) ext = normalizeExt(ASSET_EXT_BY_MIME[String(mime).toLowerCase()] || '');
    if (!ASSET_MIME_BY_EXT[ext]) {
      throw new Error(
        `不支持的文件类型：${mime || ext || '未知'}（支持 png / jpg / gif / webp / svg / bmp / mp4 / webm / mkv / ts / avi / mov / flv / wmv 等常见视频 / mp3 / wav / m4a / aac / ogg / flac 音频 / md / txt / pdf / docx / doc）`
      );
    }
    const hash = crypto.createHash('sha256').update(buffer).digest('hex').slice(0, 20);
    const fileName = `${hash}.${ext}`;
    const targetDir = this._assetTargetDir(mapId);
    const full = path.join(targetDir, fileName);
    let isNew = false;
    if (!fs.existsSync(full)) {
      fs.mkdirSync(targetDir, { recursive: true });
      const existing = this._findOtherAssetPath(fileName, full);
      if (existing) {
        // 同样内容已在别处（共享池 / 别的图谱文件夹）：在目标位置建硬链接，不重复占空间
        if (!this._linkAssetInto(existing, full)) atomicWriteFileSync(full, buffer);
      } else {
        atomicWriteFileSync(full, buffer);
        isNew = true;
      }
      this._registerAssetPath(fileName, full);
    }
    const isVideo = VIDEO_EXTS.has(ext);
    const isAudio = AUDIO_EXTS.has(ext);
    const isSubtitle = ext === 'vtt';
    const docKind = DOC_KIND_BY_EXT[ext] || '';
    const result = {
      url: `/assets/${fileName}`,
      name: filename || fileName,
      size: buffer.length,
      mime: ASSET_MIME_BY_EXT[ext],
      fileName,
      kind: isVideo ? 'video' : isAudio ? 'audio' : isSubtitle ? 'file' : docKind ? 'document' : 'image',
    };
    if (isVideo) result.playable = BROWSER_VIDEO_EXTS.has(ext);
    if (isAudio) result.playable = true;
    if (docKind) result.docKind = docKind;
    if (!isVideo && !isAudio && !isSubtitle && !docKind) {
      const dims = imageDimensions(buffer, ext) || { width: 240, height: 160 };
      const display = fitImageSize(dims.width, dims.height) || { width: 240, height: 160 };
      result.naturalWidth = dims.width;
      result.naturalHeight = dims.height;
      result.width = display.width;
      result.height = display.height;
    }
    Object.defineProperty(result, '_isNew', { value: isNew, enumerable: false });
    return result;
  }

  /**
   * 上传大文件（视频可达数百 MB / 数 GB）：HTTP 层先把请求体流式写到临时文件，不占内存；
   * 这里按内容哈希把临时文件移到 assets 目录。浏览器原生格式（mp4 / webm / …）直接搬移；
   * 需要转码的非原生视频（mkv / ts / avi …）再读入内存交给 ffmpeg，失败/无 ffmpeg 时保存原件。
   */
  async saveAssetFromFile(tempPath, { mime = '', filename = '', size = 0, mapId = '' } = {}) {
    const cleanup = () => { try { fs.unlinkSync(tempPath); } catch { /* ignore */ } };
    let ext = normalizeExt(extFromName(filename));
    if (!ASSET_MIME_BY_EXT[ext]) ext = normalizeExt(ASSET_EXT_BY_MIME[String(mime).toLowerCase()] || '');
    if (!ASSET_MIME_BY_EXT[ext]) {
      cleanup();
      throw new Error(
        `不支持的文件类型：${mime || ext || '未知'}（支持 png / jpg / gif / webp / svg / bmp / mp4 / webm / mkv / ts / avi / mov / flv / wmv 等常见视频 / md / txt / pdf / docx / doc）`
      );
    }
    const isVideo = VIDEO_EXTS.has(ext);
    const isAudio = AUDIO_EXTS.has(ext);
    const needsTranscode = isVideo && !BROWSER_VIDEO_EXTS.has(ext);
    if (needsTranscode) {
      const buf = fs.readFileSync(tempPath);
      cleanup();
      return this.saveAssetPlayable(buf, { mime, filename });
    }
    const hash = await hashFileSha256(tempPath);
    const fileName = `${hash}.${ext}`;
    const targetDir = this._assetTargetDir(mapId);
    const full = path.join(targetDir, fileName);
    fs.mkdirSync(targetDir, { recursive: true });
    if (fs.existsSync(full)) {
      cleanup();
    } else {
      const existing = this._findOtherAssetPath(fileName, full);
      if (existing && this._linkAssetInto(existing, full)) {
        cleanup();
      } else {
        try {
          fs.renameSync(tempPath, full);
        } catch {
          fs.copyFileSync(tempPath, full);
          cleanup();
        }
      }
      this._registerAssetPath(fileName, full);
    }
    const fileSize = size || fs.statSync(full).size;
    const isSubtitle = ext === 'vtt';
    const docKind = DOC_KIND_BY_EXT[ext] || '';
    const result = {
      url: `/assets/${fileName}`,
      name: filename || fileName,
      size: fileSize,
      mime: ASSET_MIME_BY_EXT[ext],
      fileName,
      kind: isVideo ? 'video' : isAudio ? 'audio' : isSubtitle ? 'file' : docKind ? 'document' : 'image',
    };
    if (isVideo) result.playable = BROWSER_VIDEO_EXTS.has(ext);
    if (isAudio) result.playable = true;
    if (docKind) result.docKind = docKind;
    if (!isVideo && !isAudio && !isSubtitle && !docKind) {
      const buf = fs.readFileSync(full);
      const dims = imageDimensions(buf, ext) || { width: 240, height: 160 };
      const display = fitImageSize(dims.width, dims.height) || { width: 240, height: 160 };
      result.naturalWidth = dims.width;
      result.naturalHeight = dims.height;
      result.width = display.width;
      result.height = display.height;
    }
    return result;
  }

  /** 上传入口使用：非浏览器原生视频（mkv / ts / avi / mov …）先保存原件；能转码则转成 mp4 */
  async saveAssetPlayable(buffer, { mime = '', filename = '', mapId = '' } = {}) {
    let ext = normalizeExt(extFromName(filename));
    if (!ASSET_MIME_BY_EXT[ext]) ext = normalizeExt(ASSET_EXT_BY_MIME[String(mime).toLowerCase()] || '');
    if (!VIDEO_EXTS.has(ext) || BROWSER_VIDEO_EXTS.has(ext)) return this.saveAsset(buffer, { mime, filename, mapId });
    const ffmpeg = findFfmpeg();
    if (ffmpeg) {
      try {
        const mp4 = await transcodeVideoToMp4(ffmpeg, buffer, ext);
        const base = String(filename || 'video').replace(/\.[^.]+$/, '') || 'video';
        const saved = this.saveAsset(mp4, { mime: 'video/mp4', filename: `${base}.mp4`, mapId });
        saved.name = filename || saved.name;
        saved.converted = true;
        saved.convertedFrom = ext;
        saved.originalExt = ext;
        saved.playable = true;
        return saved;
      } catch (err) {
        const saved = this.saveAsset(buffer, { mime, filename, mapId });
        saved.playable = false;
        saved.needsPlayer = true;
        saved.convertError = err.message || String(err);
        return saved;
      }
    }
    const saved = this.saveAsset(buffer, { mime, filename, mapId });
    saved.playable = false;
    saved.needsPlayer = true;
    saved.transcodeSkipped = true;
    return saved;
  }

  /** 读取并转换文档附件用于在线预览：Markdown / TXT / PDF / Word(.docx) */
  async previewAsset(fileName) {
    const safeName = String(fileName || '');
    const asset = this.assetPath(safeName);
    if (!asset) throw Object.assign(new Error('资源不存在'), { status: 404 });
    if (!this.previewCache) this.previewCache = new Map();
    if (this.previewCache.has(safeName)) return this.previewCache.get(safeName);
    const ext = normalizeExt(extFromName(safeName));
    const buf = fs.readFileSync(asset.path);
    let out;
    if (ext === 'md') {
      const { marked } = await import('marked');
      const body = marked.parse(buf.toString('utf8'), { gfm: true, breaks: false, async: false });
      out = { kind: 'html', format: 'markdown', title: safeName, html: wrapDocHtml(body) };
    } else if (ext === 'txt') {
      out = { kind: 'text', title: safeName, text: buf.toString('utf8') };
    } else if (ext === 'docx') {
      const mammoth = (await import('mammoth')).default;
      const result = await mammoth.convertToHtml({ buffer: buf });
      out = {
        kind: 'html',
        format: 'docx',
        title: safeName,
        html: wrapDocHtml(result.value || '<p>（文档内容为空）</p>'),
        warnings: Array.isArray(result.messages) ? result.messages.length : 0,
      };
    } else if (ext === 'pdf') {
      out = { kind: 'pdf', title: safeName, url: `/assets/${safeName}` };
    } else if (ext === 'doc') {
      throw Object.assign(
        new Error('旧版 .doc 无法在线预览，请用 Word 另存为 .docx 后上传；也可以直接下载查看'),
        { status: 415 }
      );
    } else {
      out = { kind: 'unsupported', title: safeName, message: '该类型不支持在线预览，请下载后查看' };
    }
    this.previewCache.set(safeName, out);
    return out;
  }

  // ===== 存储布局：一张图谱一个文件夹（分类/图名-id/图名-id.mind.json + assets/）=====
  /** 记录在磁盘上的完整路径（rec.fileName 是相对库根的路径，兼容旧平铺文件） */
  _mapFile(rec) {
    return path.join(this.dir, rec.fileName);
  }
  _mapDir(rec) {
    return path.dirname(this._mapFile(rec));
  }
  /** 记录是否为「图谱文件夹」形式（旧版平铺在库根的文件返回 false） */
  _isFolderized(rec) {
    return path.resolve(this._mapDir(rec)) !== path.resolve(this.dir);
  }
  _mapAssetsDir(rec) {
    return this._isFolderized(rec) ? path.join(this._mapDir(rec), 'assets') : this.assetsDir;
  }
  /** 新上传的资源该放到哪：有 mapId 且该图谱是文件夹形式 → 它自己的 assets/；否则根 assets 共享池 */
  _assetTargetDir(mapId) {
    const rec = mapId ? this.maps.get(String(mapId)) : null;
    if (rec && this._isFolderized(rec)) return path.join(this._mapDir(rec), 'assets');
    return this.assetsDir;
  }
  _assetNameValid(name) {
    return /^[a-f0-9]{8,64}\.[a-z0-9]{2,5}$/i.test(String(name || ''));
  }
  _registerAssetPath(name, full) {
    if (!this._assetIndex) this._assetIndex = new Map();
    let set = this._assetIndex.get(name);
    if (!set) { set = new Set(); this._assetIndex.set(name, set); }
    set.add(full);
  }
  _unregisterAssetPath(name, full) {
    const set = this._assetIndex?.get(name);
    if (set) { set.delete(full); if (!set.size) this._assetIndex.delete(name); }
  }
  /** 同一份内容（同名哈希文件）在本库其它位置是否已存在（用于建硬链接，避免重复占磁盘） */
  _findOtherAssetPath(name, excludeFull) {
    const set = this._assetIndex?.get(name);
    if (set) {
      for (const p of set) {
        if (path.resolve(p) === path.resolve(excludeFull)) continue;
        try { if (fs.existsSync(p)) return p; } catch { /* ignore */ }
      }
    }
    const rootPath = path.join(this.assetsDir, name);
    if (rootPath !== excludeFull && fs.existsSync(rootPath)) return rootPath;
    return null;
  }
  /**
   * 把已有资源"挂"到目标路径：优先硬链接（同一份磁盘数据，零额外占用）；
   * 不支持硬链接的磁盘（FAT / exFAT 等）对小文件退回复制，大文件放弃（解析仍能通过资源索引找到原处）。
   */
  _linkAssetInto(existing, target) {
    try {
      if (!existing || !fs.existsSync(existing)) return false;
      if (fs.existsSync(target)) return false;
      fs.mkdirSync(path.dirname(target), { recursive: true });
      try {
        fs.linkSync(existing, target);
      } catch (err) {
        if (err && err.code === 'EEXIST') return false;
        let size = 0;
        try { size = fs.statSync(existing).size; } catch { /* ignore */ }
        if (!(size > 0 && size <= 64 * 1024 * 1024)) return false;
        fs.copyFileSync(existing, target);
      }
      this._registerAssetPath(path.basename(target), target);
      return true;
    } catch { return false; }
  }
  /** 重建资源索引：根 assets 共享池 + 每张图谱文件夹里的 assets/ */
  _rebuildAssetIndex() {
    const idx = new Map();
    const add = (dir) => {
      let names;
      try { names = fs.readdirSync(dir); } catch { return; }
      for (const name of names) {
        if (!this._assetNameValid(name)) continue;
        const full = path.join(dir, name);
        try { if (!fs.statSync(full).isFile()) continue; } catch { continue; }
        let set = idx.get(name);
        if (!set) { set = new Set(); idx.set(name, set); }
        set.add(full);
      }
    };
    add(this.assetsDir);
    for (const rec of this.maps.values()) {
      if (this._isFolderized(rec)) add(this._mapAssetsDir(rec));
    }
    this._assetIndex = idx;
  }
  /** 图谱文件夹被移动 / 重命名时，把资源索引里的绝对路径前缀一起改掉 */
  _rebaseAssetIndex(oldDirAbs, newDirAbs) {
    if (!this._assetIndex || !oldDirAbs || !newDirAbs) return;
    const oldPrefix = path.resolve(oldDirAbs) + path.sep;
    const newBase = path.resolve(newDirAbs) + path.sep;
    for (const [name, set] of [...this._assetIndex]) {
      const next = new Set();
      let changed = false;
      for (const p of set) {
        const res = path.resolve(p);
        if (res.startsWith(oldPrefix)) { next.add(newBase + res.slice(oldPrefix.length)); changed = true; }
        else next.add(p);
      }
      if (changed) this._assetIndex.set(name, next);
    }
  }
  /** 图谱文件夹被删除 / 移入回收站：去掉资源索引里这个目录下的路径 */
  _removeDirFromAssetIndex(dirAbs) {
    if (!this._assetIndex || !dirAbs) return;
    const prefix = path.resolve(dirAbs) + path.sep;
    for (const [name, set] of [...this._assetIndex]) {
      for (const p of [...set]) { if (path.resolve(p).startsWith(prefix)) set.delete(p); }
      if (!set.size) this._assetIndex.delete(name);
    }
  }
  /**
   * 写入图谱时保证：这张图谱正文引用到的每个资源，在它自己的 assets/ 里都有一份（硬链接 / 已存在就跳过）。
   * 跨图谱引用（拆分节点 / 复制粘贴 / 共享图片）也能让每个图谱文件夹保持"自包含"。
   */
  _syncMapAssetLinks(rec, text) {
    if (!rec || !this._isFolderized(rec) || typeof text !== 'string') return 0;
    const dir = this._mapAssetsDir(rec);
    const seen = new Set();
    const re = /\/assets\/([a-f0-9]{8,64}\.[a-z0-9]{2,5})/gi;
    let m;
    while ((m = re.exec(text))) seen.add(m[1]);
    // 已经确认落进这张图 assets/ 的资源记在内存集合里：大图有几千个资源，每次保存都 existsSync 几千次很慢
    if (!rec._assetLinkedSet) rec._assetLinkedSet = new Set();
    let created = 0;
    for (const name of seen) {
      const target = path.join(dir, name);
      if (rec._assetLinkedSet.has(target)) continue;
      try { if (fs.existsSync(target)) { rec._assetLinkedSet.add(target); continue; } } catch { continue; }
      const src = this._findOtherAssetPath(name, target);
      if (!src) continue;
      if (this._linkAssetInto(src, target)) { created++; rec._assetLinkedSet.add(target); }
    }
    return created;
  }

  assetPath(fileName) {
    const name = String(fileName || '');
    if (!this._assetNameValid(name)) return null;
    const mime = ASSET_MIME_BY_EXT[name.split('.').pop().toLowerCase()] || 'application/octet-stream';
    const set = this._assetIndex?.get(name);
    if (set) {
      for (const full of set) {
        try {
          if (fs.existsSync(full)) return { path: full, dir: path.dirname(full), mime };
        } catch { /* ignore */ }
      }
    }
    // 兜底：索引还没来得及收录 / 刚写进来的根 assets 文件
    const fallback = path.join(this.assetsDir, name);
    if (fs.existsSync(fallback)) return { path: fallback, dir: this.assetsDir, mime };
    return null;
  }

  /** 把 xmind 内的图片引用（xap:resources/xxx.png / data:image/...）转成 vault 里的 asset */
  resolveXmindImage(src, zipEntries) {
    let buffer;
    let ext = '';
    if (src.startsWith('data:')) {
      const m = src.match(/^data:([^;,]*)(;base64)?,(.*)$/s);
      if (!m) return null;
      ext = ASSET_EXT_BY_MIME[(m[1] || '').toLowerCase()] || '';
      buffer = m[2] ? Buffer.from(m[3], 'base64') : Buffer.from(decodeURIComponent(m[3]), 'utf8');
    } else {
      const normalized = src.replace(/^xap:/, '').replace(/^\/+/, '');
      const base = normalized.split('/').pop();
      const candidates = [normalized, `resources/${base}`, `attachments/${base}`, base];
      const hit = candidates.find((c) => zipEntries[c]);
      if (!hit) return null;
      buffer = Buffer.from(zipEntries[hit]);
      ext = extFromName(hit);
    }
    const saved = this.saveAsset(buffer, { filename: `xmind.${ext || 'png'}` });
    return { url: saved.url, width: saved.width || 240, height: saved.height || 160, _isNew: saved._isNew === true };
  }

  /** 给记录挂上惰性 data 属性：首次访问 rec.data 时才读文件 + JSON.parse；data 是显式字段，不污染索引 */
  _attachData(rec, data) {
    if (data !== undefined) {
      rec._data = data;
      rec._loaded = true;
      rec._nodeCountValid = false;
    } else {
      rec._loaded = false;
      rec._nodeCountValid = false;
    }
    Object.defineProperty(rec, 'data', {
      enumerable: true,
      configurable: true,
      get: () => {
        if (!rec._loaded) this._loadRecordData(rec);
        return rec._data;
      },
      set: (v) => {
        rec._data = v;
        rec._loaded = true;
        rec._nodeCountValid = false;
      },
    });
  }

  _loadRecordData(rec) {
    const full = path.join(this.dir, rec.fileName);
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
    } catch (err) {
      throw new Error(`读取知识图谱文件失败：${rec.fileName}（${err.message}）`);
    }
    if (!parsed || !parsed.data || !parsed.data.nodeData) throw new Error(`知识图谱文件内容损坏：${rec.fileName}`);
    rec._data = parsed.data;
    rec._loaded = true;
    rec._nodeCountValid = false;
    if (parsed.bookmarks !== undefined) rec.bookmarks = cleanBookmarks(parsed.bookmarks);
  }

  /** 惰性记录可能来自旧索引缓存：缺书签字段时单独读一次文件补齐 */
  _ensureBookmarks(rec) {
    if (!rec) return [];
    if (Array.isArray(rec.bookmarks)) return rec.bookmarks;
    if (!rec._loaded) {
      try {
        const parsed = JSON.parse(fs.readFileSync(path.join(this.dir, rec.fileName), 'utf8'));
        rec.bookmarks = cleanBookmarks(parsed.bookmarks);
      } catch { rec.bookmarks = []; }
    } else {
      rec.bookmarks = cleanBookmarks(rec.bookmarks);
    }
    return rec.bookmarks;
  }

  _normalizeLoadedRecord(parsed, name) {
    if (!parsed?.id || !parsed?.data?.nodeData) throw new Error('缺少 id 或 data.nodeData');
    const rec = {
      id: parsed.id,
      title: String(parsed.title || '未命名'),
      folder: normalizeFolderPath(parsed.folder || ''),
      createdAt: parsed.createdAt || new Date().toISOString(),
      updatedAt: parsed.updatedAt || parsed.createdAt || new Date().toISOString(),
      links: parsed.links && typeof parsed.links === 'object' ? parsed.links : {},
      bookmarks: cleanBookmarks(parsed.bookmarks),
      fileName: name,
    };
    this._attachData(rec, parsed.data);
    return rec;
  }

  /** 从磁盘索引缓存恢复记录：只有元信息 + links + nodeCount 在内存，data 等真正用到时再读文件 */
  _hydrateCachedRecord(c, name) {
    const rec = {
      id: c.id,
      title: c.title || '未命名',
      folder: normalizeFolderPath(c.folder || ''),
      createdAt: c.createdAt || new Date().toISOString(),
      updatedAt: c.updatedAt || new Date().toISOString(),
      links: c.links && typeof c.links === 'object' ? c.links : {},
      bookmarks: Array.isArray(c.bookmarks) ? cleanBookmarks(c.bookmarks) : undefined,
      fileName: name,
      _nodeCount: Number(c.nodeCount) || 0,
      _nodeCountValid: true,
    };
    this._attachData(rec); // 不传 data：惰性
    rec._nodeCount = Number(c.nodeCount) || 0;
    rec._nodeCountValid = true;
    return rec;
  }

  _storableRecord(rec) {
    return {
      id: rec.id,
      title: rec.title,
      folder: rec.folder || '',
      createdAt: rec.createdAt,
      updatedAt: rec.updatedAt,
      links: rec.links || {},
      bookmarks: Array.isArray(rec.bookmarks) ? rec.bookmarks : [],
      nodeCount: this._nodeCount(rec),
    };
  }

  _nodeCount(rec) {
    if (!rec) return 0;
    if (!rec._nodeCountValid) {
      rec._nodeCount = countNodes(rec.data?.nodeData);
      rec._nodeCountValid = true;
    }
    return rec._nodeCount;
  }

  _indexSig(stat) {
    return `${Math.round(stat.mtimeMs)}:${stat.size}`;
  }

  _scheduleIndexSave(delay = 700) {
    this._indexDirty = true;
    if (delay <= 0) { this._flushIndex(); return; }
    if (this._indexSaveTimer) return;
    this._indexSaveTimer = setTimeout(() => {
      this._indexSaveTimer = null;
      this._flushIndex();
    }, delay);
    if (this._indexSaveTimer.unref) this._indexSaveTimer.unref();
  }

  _flushIndex() {
    if (!this._cachedIndex) return;
    this._indexDirty = false;
    try {
      atomicWriteFileSync(this._indexFile, JSON.stringify(this._cachedIndex), { encoding: 'utf8' });
    } catch (err) { /* 索引只是加速缓存，失败不影响数据 */ }
  }

  /** 测试 / 退出前强制落盘索引（正常运行时 700ms 防抖自动写，索引丢失只影响下次启动速度） */
  flushIndex() {
    if (this._indexSaveTimer) { clearTimeout(this._indexSaveTimer); this._indexSaveTimer = null; }
    this._flushIndex();
    if (this._searchIdxSaveTimer) { clearTimeout(this._searchIdxSaveTimer); this._searchIdxSaveTimer = null; }
    this._flushSearchIndex();
  }

  // ---- 全文检索索引：懒加载、按文件增量重建 ----
  _scheduleSearchIndexSave(delay = 700) {
    if (delay <= 0) { this._flushSearchIndex(); return; }
    if (this._searchIdxSaveTimer) return;
    this._searchIdxSaveTimer = setTimeout(() => {
      this._searchIdxSaveTimer = null;
      this._flushSearchIndex();
    }, delay);
    if (this._searchIdxSaveTimer.unref) this._searchIdxSaveTimer.unref();
  }

  _flushSearchIndex() {
    if (!this._searchIdx) return;
    try {
      atomicWriteFileSync(this._searchFile, JSON.stringify(this._searchIdx), { encoding: 'utf8' });
    } catch (err) { /* 检索索引只是加速缓存，失败不影响数据 */ }
  }

  _buildSearchEntry(rec) {
    const nodes = [];
    walkNodes(rec.data?.nodeData, (n) => {
      const topic = String(n.topic ?? '');
      const note = String(n.note ?? '');
      const tags = normalizeNodeLabels(n.tags);
      const aliases = normalizeNodeLabels(n.aliases);
      // 文件夹资源（kind:'folder'）的名称 / 路径也进入检索文本：Ctrl+K 搜「Unity」「工程目录」能命中挂了文件夹卡片的节点
      const folderItems = (Array.isArray(n.media) ? n.media : [])
        .filter((m) => m && String(m.kind || '').toLowerCase() === 'folder')
        .map((m) => ({ name: String(m.name || m.title || '').trim(), path: String(m.url || '').trim() }))
        .filter((f) => f.name || f.path);
      const folderText = folderItems.map((f) => [f.name, f.path].filter(Boolean).join(' ')).join('\n');
      // 网页链接资源（kind:'link'）的名称 / 网址也进入检索文本：Ctrl+K 搜「GDC」「教程链接」能命中挂了网页链接卡片的节点
      const linkItems = (Array.isArray(n.media) ? n.media : [])
        .filter((m) => m && String(m.kind || '').toLowerCase() === 'link')
        .map((m) => ({ name: String(m.name || m.title || '').trim(), url: String(m.url || '').trim() }))
        .filter((f) => f.name || f.url);
      const linkText = linkItems.map((f) => [f.name, f.url].filter(Boolean).join(' ')).join('\n');
      const allExtra = [folderText, linkText].filter(Boolean).join('\n');
      // 行格式 [id, 原始标题, 小写检索文本（标题+备注+标签+别名+文件夹/网页链接资源）, 原始备注, 标签数组, 别名数组, 原始文件夹检索文本, 文件夹明细 [{name,path}], 原始网页链接检索文本, 网页链接明细 [{name,url}]]
      nodes.push([
        n.id ?? null,
        topic,
        `${topic}\n${note}\n${tags.join(' ')}\n${aliases.join(' ')}${allExtra ? '\n' + allExtra : ''}`.toLowerCase(),
        note,
        tags,
        aliases,
        folderText,
        folderItems,
        linkText,
        linkItems,
      ]);
    });
    return { nodes };
  }

  /** 文件当前签名：优先用元信息索引（写入时已更新），退化为现取 stat */
  _fileSig(fileName) {
    const sig = this._cachedIndex?.files?.[fileName]?.sig;
    if (sig) return sig;
    try {
      return this._indexSig(fs.statSync(path.join(this.dir, fileName)));
    } catch {
      return '';
    }
  }

  /** 首次搜索前调用：读取磁盘检索索引，只重建缺失 / 已改动的文件条目（不加载未改动文件的正文） */
  _ensureSearchIndex() {
    if (!this._searchIdx) {
      let loaded = null;
      try { loaded = JSON.parse(fs.readFileSync(this._searchFile, 'utf8')); } catch { loaded = null; }
      const ok = loaded && loaded.version === SEARCH_INDEX_VERSION && loaded.files && typeof loaded.files === 'object';
      this._searchIdx = ok ? loaded : { version: SEARCH_INDEX_VERSION, files: {} };
      this._searchDirty = !ok;
    }
    const idx = this._searchIdx;
    let changed = false;
    if (this._searchDirty) { this._searchDirty = false; changed = true; }
    const alive = new Set();
    for (const m of this.maps.values()) {
      alive.add(m.fileName);
      const entry = idx.files[m.fileName];
      if (entry && entry.sig === this._fileSig(m.fileName) && Array.isArray(entry.nodes)) continue;
      idx.files[m.fileName] = { sig: this._fileSig(m.fileName), ...this._buildSearchEntry(m) };
      changed = true;
    }
    for (const name of Object.keys(idx.files)) {
      if (!alive.has(name)) {
        delete idx.files[name];
        changed = true;
      }
    }
    if (changed) this._scheduleSearchIndexSave(0);
  }

  /** 某张知识图谱内容变了：只删掉它的检索条目，下次搜索按需重建 */
  _invalidateSearchEntry(fileName) {
    if (this._searchIdx && fileName in this._searchIdx.files) {
      delete this._searchIdx.files[fileName];
      this._scheduleSearchIndexSave();
    }
  }

  _rebuildLinkIndex() {
    this._outIndex = new Map();
    this._inIndex = new Map();
    for (const rec of this.maps.values()) this._addOutToIndex(rec.id, rec.links);
    this._linkVersion++;
    this._pairCache = null;
  }

  _addOutToIndex(mapId, links) {
    const out = new Map();
    for (const arr of Object.values(links || {})) {
      if (!Array.isArray(arr)) continue;
      for (const l of arr) {
        if (typeof l?.to !== 'string') continue;
        const sep = l.to.indexOf(':');
        if (sep <= 0) continue;
        const tid = l.to.slice(0, sep);
        if (!tid || tid === mapId) continue;
        out.set(tid, (out.get(tid) || 0) + 1);
      }
    }
    if (!out.size) return;
    this._outIndex.set(mapId, out);
    for (const [tid, cnt] of out) {
      let inMap = this._inIndex.get(tid);
      if (!inMap) { inMap = new Map(); this._inIndex.set(tid, inMap); }
      inMap.set(mapId, cnt);
    }
  }

  _removeOutFromIndex(mapId) {
    const old = this._outIndex.get(mapId);
    if (!old) return;
    for (const tid of old.keys()) {
      const inMap = this._inIndex.get(tid);
      if (!inMap) continue;
      inMap.delete(mapId);
      if (!inMap.size) this._inIndex.delete(tid);
    }
    this._outIndex.delete(mapId);
  }

  _reindexLinks(rec) {
    this._removeOutFromIndex(rec.id);
    this._addOutToIndex(rec.id, rec.links);
    this._linkVersion++;
    this._pairCache = null;
  }

  loadAll() {
    this.maps.clear();
    this.folders.clear();
    this.quickAccess = [];
    this.playback = { version: 1, items: {} };
    if (this._playbackTimer) { clearTimeout(this._playbackTimer); this._playbackTimer = null; }
    this.corruptFiles = [];
    this._outIndex = new Map();
    this._inIndex = new Map();
    this._searchCache.clear();
    this._searchIdx = null;
    this._searchDirty = false;
    if (this._searchIdxSaveTimer) { clearTimeout(this._searchIdxSaveTimer); this._searchIdxSaveTimer = null; }
    this._pairCache = null;
    this._walkCache = new Map();
    this._linkVersion++;
    this._wireCache = new Map();
    const foldersPath = path.join(this.dir, FOLDERS_FILE);
    if (fs.existsSync(foldersPath)) {
      try {
        const arr = JSON.parse(fs.readFileSync(foldersPath, 'utf8'));
        if (Array.isArray(arr)) {
          for (const p of arr) this.addFolderPrefixes(normalizeFolderPath(p));
        }
      } catch (err) {
        console.warn(`[vault] 读取分类文件夹失败: ${err.message}`);
      }
    }
    // 顶栏快捷访问（全局文件夹书签）：读盘时容错，坏文件不影响其它数据
    try {
      const quickPath = path.join(this.dir, QUICK_ACCESS_FILE);
      if (fs.existsSync(quickPath)) this.quickAccess = sanitizeQuickAccess(JSON.parse(fs.readFileSync(quickPath, 'utf8')));
    } catch (err) {
      console.warn(`[vault] 读取快捷访问失败: ${err.message}`);
      this.quickAccess = [];
    }
    // 全局收藏（跨文件常看节点）：读盘容错
    try {
      const favPath = path.join(this.dir, FAVORITES_FILE);
      if (fs.existsSync(favPath)) {
        const raw = JSON.parse(fs.readFileSync(favPath, 'utf8'));
        this.favorites = Array.isArray(raw) ? raw
          .filter((it) => it && typeof it === 'object' && it.id && it.mapId && it.nodeId)
          .map((it) => ({
            id: String(it.id),
            mapId: String(it.mapId),
            nodeId: String(it.nodeId),
            name: String(it.name || '').replace(/\s+/g, ' ').trim().slice(0, FAVORITE_NAME_MAX) || '未命名收藏',
            mapTitle: String(it.mapTitle || ''),
            at: String(it.at || ''),
          }))
          .slice(0, FAVORITES_MAX) : [];
      }
    } catch (err) {
      console.warn(`[vault] 读取全局收藏失败: ${err.message}`);
      this.favorites = [];
    }
    // 视频播放进度：读盘容错（坏文件 / 旧格式不影响其它数据）
    try {
      const pbPath = path.join(this.dir, PLAYBACK_FILE);
      if (fs.existsSync(pbPath)) this.playback = sanitizePlayback(JSON.parse(fs.readFileSync(pbPath, 'utf8')));
    } catch (err) {
      console.warn(`[vault] 读取播放进度失败: ${err.message}`);
      this.playback = { version: 1, items: {} };
    }
    let cached = null;
    try {
      cached = JSON.parse(fs.readFileSync(this._indexFile, 'utf8'));
    } catch { cached = null; }
    const cacheFiles = cached && cached.version === INDEX_VERSION && cached.files && typeof cached.files === 'object' ? cached.files : null;
    const nextFiles = {};
    let cacheChanged = !cacheFiles;
    const items = this._listMapEntries();
    const names = items.map((item) => item.fileName);
    if (cacheFiles) {
      for (const oldName of Object.keys(cacheFiles)) {
        if (!names.includes(oldName)) { cacheChanged = true; break; }
      }
    }
    for (const item of items) {
      const name = item.fileName; // 相对库根的路径：旧平铺是 "xx.mind.json"，新布局是 "分类/图名-id/图名-id.mind.json"
      const full = path.join(this.dir, name);
      let stat;
      try { stat = fs.statSync(full); } catch { continue; }
      const sig = this._indexSig(stat);
      const hit = cacheFiles && cacheFiles[name] && cacheFiles[name].sig === sig && cacheFiles[name].rec && cacheFiles[name].rec.id;
      if (hit) {
        const rec = this._hydrateCachedRecord(cacheFiles[name].rec, name);
        this.maps.set(rec.id, rec);
        if (rec.folder) this.addFolderPrefixes(rec.folder);
        nextFiles[name] = cacheFiles[name];
        continue;
      }
      try {
        const parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
        const rec = this._normalizeLoadedRecord(parsed, name);
        this.maps.set(rec.id, rec);
        if (rec.folder) this.addFolderPrefixes(rec.folder);
        nextFiles[name] = { sig, rec: this._storableRecord(rec) };
        cacheChanged = true;
      } catch (err) {
        console.warn('[vault] 跳过损坏的文件 ' + name + ': ' + err.message);
        this.corruptFiles.push({ file: name, error: String(err?.message || err) });
        cacheChanged = true;
      }
    }
    this._cachedIndex = { version: INDEX_VERSION, files: nextFiles };
    if (cacheChanged) this._scheduleIndexSave(0);
    // 资源索引：根 assets 共享池 + 每张图谱文件夹里的 assets/
    this._rebuildAssetIndex();
    for (const rec of this.maps.values()) this._addOutToIndex(rec.id, rec.links);
    this._linkVersion++;
    this._pairCache = null;
    // 旧版平铺库：启动时一次性整理为「一图一文件夹」（已整理过直接跳过）
    if ([...this.maps.values()].some((rec) => !this._isFolderized(rec))) this._migrateFlatMaps();
  }

  /** 扫描库里的全部知识图谱文件：根目录旧平铺文件 + 分类文件夹里的图谱文件夹（每个文件夹一个 .mind.json） */
  _listMapEntries() {
    const out = [];
    let rootEntries = [];
    try { rootEntries = fs.readdirSync(this.dir, { withFileTypes: true }); } catch { return out; }
    for (const ent of rootEntries) {
      if (ent.isFile() && ent.name.endsWith(MAP_EXT)) out.push({ fileName: ent.name });
    }
    const skipRoot = new Set(['assets', TRASH_DIR, HISTORY_DIR]);
    for (const ent of rootEntries) {
      if (!ent.isDirectory() || ent.isSymbolicLink()) continue;
      if (ent.name.startsWith('.') || skipRoot.has(ent.name)) continue;
      this._walkCategoryDir(path.join(this.dir, ent.name), ent.name, out, 0);
    }
    return out;
  }

  _walkCategoryDir(absDir, relPrefix, out, depth) {
    if (depth > 10) return;
    let entries;
    try { entries = fs.readdirSync(absDir, { withFileTypes: true }); } catch { return; }
    const mapFiles = entries.filter((e) => e.isFile() && e.name.endsWith(MAP_EXT)).map((e) => e.name);
    if (mapFiles.length) {
      // 图谱文件夹：只认它自己这一层的 .mind.json，不再往下钻（里面的 assets/ 只是资源）
      for (const name of mapFiles) out.push({ fileName: relPrefix + '/' + name });
      return;
    }
    for (const ent of entries) {
      if (!ent.isDirectory() || ent.isSymbolicLink() || ent.name.startsWith('.')) continue;
      this._walkCategoryDir(path.join(absDir, ent.name), relPrefix + '/' + ent.name, out, depth + 1);
    }
  }

  /** 在库里分配一个新的图谱文件夹相对目录（已存在同名文件夹就加 -2 / -3 后缀） */
  _allocateMapRelDir(parentRel, baseDirName, fileName) {
    const base = safeFsSegment(baseDirName);
    const parentAbs = parentRel ? path.join(this.dir, ...parentRel.split('/')) : this.dir;
    let name = base;
    let i = 1;
    for (;;) {
      const dirAbs = path.join(parentAbs, name);
      let usable = false;
      if (!fs.existsSync(dirAbs)) usable = true;
      else {
        try {
          if (fs.statSync(dirAbs).isDirectory()) {
            const entries = fs.readdirSync(dirAbs);
            if (entries.includes(fileName)) usable = true; // 上次迁移中断留下的同一个图谱文件夹：接着用
            else if (!entries.some((n) => n.endsWith(MAP_EXT))) usable = true; // 空壳目录（只有资源或空）可复用
          }
        } catch { /* ignore */ }
      }
      if (usable) return parentRel ? parentRel + '/' + name : name;
      name = base + '-' + (i++);
    }
  }

  /** 新建图谱时分配相对路径：分类物理目录/图名-id/图名-id.mind.json */
  _allocateNewMapFileName(title, id, folder) {
    const slug = slugify(title);
    const parentRel = physicalFolderRel(folder || '');
    const base = safeFsSegment(slug + '-' + String(id).slice(-4));
    const parentAbs = parentRel ? path.join(this.dir, ...parentRel.split('/')) : this.dir;
    let name = base;
    let i = 1;
    for (;;) {
      const dirAbs = path.join(parentAbs, name);
      let existsNonEmpty = false;
      if (fs.existsSync(dirAbs)) {
        try { existsNonEmpty = fs.readdirSync(dirAbs).length > 0; } catch { existsNonEmpty = true; }
      }
      if (!existsNonEmpty) break;
      name = base + '-' + (i++);
    }
    const dirRel = parentRel ? parentRel + '/' + name : name;
    return dirRel + '/' + name + MAP_EXT;
  }

  /**
   * 一次性迁移：旧版「库根一排 .mind.json + 根 assets 一堆资源」→「按分类嵌套的图谱文件夹」
   *  - 每张图谱：移进 分类/图名-id/图名-id.mind.json，并在旁边建 assets/
   *  - 只被这一张图谱引用的资源：移进它的 assets/（不再占根 assets）
   *  - 被多张图谱共用的资源：留在根 assets 当共享池，并在每个引用它的图谱文件夹 assets/ 里建硬链接（不额外占空间）
   * 迁移可中断：加载同时兼容新旧两种位置；下次启动会接着迁移剩下的平铺图谱；单个文件失败只跳过不丢数据。
   */
  _migrateFlatMaps() {
    if (this._migrating) return;
    const flat = [...this.maps.values()].filter((rec) => !this._isFolderized(rec));
    if (!flat.length) return;
    this._migrating = true;
    const started = Date.now();
    try {
      // 1) 先读每张图谱正文里的资源引用（迁移前一切文件都在原位）
      const assetUsers = new Map(); // 资源文件名 -> Set<图谱 id>
      for (const rec of this.maps.values()) {
        let text = '';
        try { text = fs.readFileSync(this._mapFile(rec), 'utf8'); } catch { continue; }
        const re = /\/assets\/([a-f0-9]{8,64}\.[a-z0-9]{2,5})/gi;
        const seen = new Set();
        let m;
        while ((m = re.exec(text))) seen.add(m[1]);
        for (const name of seen) {
          let set = assetUsers.get(name);
          if (!set) { set = new Set(); assetUsers.set(name, set); }
          set.add(rec.id);
        }
      }
      // 2) 图谱文件搬进各自文件夹
      let movedMaps = 0, failedMaps = 0;
      for (const rec of flat) {
        const baseName = path.basename(rec.fileName);
        const base = baseName.replace(/\.mind\.json$/i, '');
        const parentRel = physicalFolderRel(rec.folder || '');
        const dirRel = this._allocateMapRelDir(parentRel, base, baseName);
        const oldAbs = path.join(this.dir, rec.fileName);
        const dirAbs = path.join(this.dir, ...dirRel.split('/'));
        const newAbs = path.join(dirAbs, baseName);
        try {
          fs.mkdirSync(path.join(dirAbs, 'assets'), { recursive: true });
          if (oldAbs !== newAbs) fs.renameSync(oldAbs, newAbs);
          rec.fileName = dirRel + '/' + baseName;
          movedMaps++;
        } catch (err) {
          console.warn('[vault] 迁移图谱文件失败（保留原位置）：' + rec.fileName + ': ' + err.message);
          failedMaps++;
          try { if (!fs.existsSync(oldAbs) && fs.existsSync(newAbs)) fs.renameSync(newAbs, oldAbs); } catch { /* ignore */ }
        }
      }
      // 3) 资源归位
      let movedAssets = 0, linkedAssets = 0, sharedAssets = 0;
      let names = [];
      try { names = fs.readdirSync(this.assetsDir); } catch { names = []; }
      const rootAssetsAbs = this.assetsDir;
      for (const name of names) {
        if (!this._assetNameValid(name)) continue;
        const src = path.join(rootAssetsAbs, name);
        const users = assetUsers.get(name);
        if (!users || !users.size) continue; // 没被任何图谱引用的资源：原样留在根 assets
        const recs = [...users].map((id) => this.maps.get(id)).filter((r) => r && this._isFolderized(r));
        if (!recs.length) continue;
        if (users.size === 1 && recs.length === 1) {
          const destDir = this._mapAssetsDir(recs[0]);
          const dest = path.join(destDir, name);
          try {
            if (fs.existsSync(dest)) { try { fs.unlinkSync(src); } catch { /* ignore */ } }
            else { fs.mkdirSync(destDir, { recursive: true }); fs.renameSync(src, dest); }
            movedAssets++;
          } catch (err) {
            try { fs.copyFileSync(src, dest); fs.unlinkSync(src); movedAssets++; } catch { /* 搬不动就留原地，资源索引仍能找到 */ }
          }
        } else {
          sharedAssets++;
          for (const rec of recs) {
            const dest = path.join(this._mapAssetsDir(rec), name);
            if (this._linkAssetInto(src, dest)) linkedAssets++;
          }
        }
      }
      // 4) 重建资源 / 元信息 / 搜索索引（键从文件名变成相对路径）
      this._rebuildAssetIndex();
      try {
        const files = {};
        for (const rec of this.maps.values()) {
          let st;
          try { st = fs.statSync(this._mapFile(rec)); } catch { continue; }
          files[rec.fileName] = { sig: this._indexSig(st), rec: this._storableRecord(rec) };
        }
        this._cachedIndex = { version: INDEX_VERSION, files };
        this._scheduleIndexSave(0);
        this.flushIndex();
        this._searchIdx = { version: SEARCH_INDEX_VERSION, files: {} };
        this._scheduleSearchIndexSave(0);
      } catch { /* 索引失败不影响数据 */ }
      console.log('[vault] 已整理为「一图一文件夹」：' + movedMaps + ' 张图谱、' + movedAssets + ' 个专属资源移入各自文件夹、' + linkedAssets + ' 个共享资源链接（根共享池 ' + sharedAssets + ' 个）' + (failedMaps ? '、' + failedMaps + ' 张迁移失败保留原位' : '') + '，用时 ' + (Date.now() - started) + 'ms');
    } finally {
      this._migrating = false;
    }
  }

  addFolderPrefixes(folder) {
    if (!folder) return;
    const segs = folder.split('/');
    for (let i = 1; i <= segs.length; i++) this.folders.add(segs.slice(0, i).join('/'));
  }

  writeFolders() {
    const full = path.join(this.dir, FOLDERS_FILE);
    atomicWriteFileSync(full, JSON.stringify([...this.folders].sort((a, b) => a.localeCompare(b, 'zh-CN')), null, 2) + '\n', { encoding: 'utf8' });
  }

  listFolders() {
    return [...this.folders].sort((a, b) => a.localeCompare(b, 'zh-CN', { numeric: true }));
  }

  // ---------------- 顶栏「快捷访问」：全局文件夹书签（增 / 改名 / 移除 / 排序；不改硬盘文件） ----------------
  listQuickAccess() {
    return (this.quickAccess || []).map((it) => ({ ...it }));
  }

  writeQuickAccess() {
    const full = path.join(this.dir, QUICK_ACCESS_FILE);
    atomicWriteFileSync(full, JSON.stringify(this.quickAccess || [], null, 2) + '\n', { encoding: 'utf8' });
  }

  /**
   * 快捷访问操作（单次原子操作，多窗口不会互相覆盖）：
   *   add { path, name? } | rename { id, name } | remove { id } | move { id, toIndex } | reorder { ids } | clear
   * 返回 { items, ... }；非法参数抛 status 400 / 找不到条目 404
   */
  quickAccessOp(op = {}) {
    const action = String(op?.action || '').toLowerCase();
    const items = this.quickAccess || (this.quickAccess = []);
    const done = (extra = {}) => ({ items: this.listQuickAccess(), ...extra });
    if (action === 'add') {
      const p = normalizeQuickPath(op.path ?? op.url);
      if (!p.ok) throw Object.assign(new Error(p.error), { status: 400 });
      const key = quickAccessKey(p.path);
      const existing = items.find((it) => quickAccessKey(it.path) === key);
      if (existing) return done({ existed: true, item: { ...existing } });
      if (items.length >= QUICK_ACCESS_MAX) {
        throw Object.assign(new Error(`快捷访问最多保存 ${QUICK_ACCESS_MAX} 个文件夹，请先移除一些`), { status: 400 });
      }
      const name = String(op.name ?? '').replace(/\s+/g, ' ').trim().slice(0, QUICK_ACCESS_NAME_MAX) || p.name;
      const item = { id: makeQuickId(), name, path: p.path };
      items.push(item);
      this.writeQuickAccess();
      return done({ existed: false, item: { ...item } });
    }
    const findIndex = (id) => items.findIndex((it) => it.id === String(id || ''));
    if (action === 'rename') {
      const idx = findIndex(op.id);
      if (idx < 0) throw Object.assign(new Error('快捷访问条目不存在（可能已在其它窗口移除）'), { status: 404 });
      const name = String(op.name ?? '').replace(/\s+/g, ' ').trim().slice(0, QUICK_ACCESS_NAME_MAX);
      if (!name) throw Object.assign(new Error('名称不能为空'), { status: 400 });
      items[idx] = { ...items[idx], name };
      this.writeQuickAccess();
      return done({ item: { ...items[idx] } });
    }
    if (action === 'remove') {
      const idx = findIndex(op.id);
      if (idx < 0) throw Object.assign(new Error('快捷访问条目不存在（可能已在其它窗口移除）'), { status: 404 });
      const [removed] = items.splice(idx, 1);
      this.writeQuickAccess();
      return done({ removed: { ...removed } });
    }
    if (action === 'move') {
      const idx = findIndex(op.id);
      if (idx < 0) throw Object.assign(new Error('快捷访问条目不存在（可能已在其它窗口移除）'), { status: 404 });
      const rawTo = Number(op.toIndex);
      if (!Number.isFinite(rawTo)) throw Object.assign(new Error('目标位置无效'), { status: 400 });
      const to = Math.max(0, Math.min(items.length - 1, Math.trunc(rawTo)));
      if (to !== idx) {
        const [it] = items.splice(idx, 1);
        items.splice(to, 0, it);
        this.writeQuickAccess();
      }
      return done({ id: items[to].id, toIndex: to });
    }
    if (action === 'reorder') {
      if (!Array.isArray(op.ids)) throw Object.assign(new Error('缺少排序后的 id 列表'), { status: 400 });
      const byId = new Map(items.map((it) => [it.id, it]));
      const next = [];
      for (const raw of op.ids) {
        const id = String(raw || '');
        if (byId.has(id)) { next.push(byId.get(id)); byId.delete(id); }
      }
      for (const it of items) if (byId.has(it.id)) next.push(it);
      this.quickAccess = next;
      this.writeQuickAccess();
      return done();
    }
    if (action === 'clear') {
      this.quickAccess = [];
      this.writeQuickAccess();
      return done();
    }
    throw Object.assign(new Error('未知的快捷访问操作：' + action), { status: 400 });
  }

  // ---------------- 全局收藏（跨文件常看节点；vault 级 favorites.json，多窗口共享） ----------------
  listFavorites() {
    return (this.favorites || []).map((it) => ({ ...it }));
  }

  writeFavorites() {
    const full = path.join(this.dir, FAVORITES_FILE);
    atomicWriteFileSync(full, JSON.stringify(this.favorites || [], null, 2) + '\n', { encoding: 'utf8' });
  }

  /**
   * 全局收藏操作（原子操作，多窗口不会互相覆盖）：
   *   add { mapId, nodeId, name? } | rename { id, name } | remove { id } | reorder { ids } | clear
   * 同一节点（mapId+nodeId）只收藏一次；新增放最前。
   */
  favoritesOp(op = {}) {
    const action = String(op?.action || '').toLowerCase();
    const items = this.favorites || (this.favorites = []);
    const done = (extra = {}) => ({ items: this.listFavorites(), ...extra });
    if (action === 'add') {
      const mapId = String(op.mapId || '').trim();
      const nodeId = String(op.nodeId || '').trim();
      if (!mapId || !nodeId) throw Object.assign(new Error('缺少图谱或节点'), { status: 400 });
      const rec = this.maps.get(mapId);
      if (!rec) throw Object.assign(new Error('要收藏的节点所在知识图谱不存在'), { status: 404 });
      const node = findNode(rec.data?.nodeData, nodeId);
      if (!node) throw Object.assign(new Error('要收藏的节点不存在（可能已被删除）'), { status: 404 });
      const existing = items.find((it) => it.mapId === mapId && it.nodeId === nodeId);
      if (existing) return done({ existed: true, item: { ...existing } });
      if (items.length >= FAVORITES_MAX) {
        throw Object.assign(new Error(`全局收藏最多保存 ${FAVORITES_MAX} 个节点，请先移除一些`), { status: 400 });
      }
      const topic = String(node.topic || '').replace(/\s+/g, ' ').trim();
      const name = String(op.name ?? '').replace(/\s+/g, ' ').trim().slice(0, FAVORITE_NAME_MAX) || (topic ? topic.slice(0, FAVORITE_NAME_MAX) : '（空主题）');
      const item = {
        id: 'fv' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
        mapId, nodeId, name,
        mapTitle: rec.title || '',
        at: new Date().toISOString(),
      };
      items.unshift(item);
      this.writeFavorites();
      return done({ existed: false, item: { ...item } });
    }
    const findIndex = (id) => items.findIndex((it) => it.id === String(id || ''));
    if (action === 'rename') {
      const idx = findIndex(op.id);
      if (idx < 0) throw Object.assign(new Error('收藏条目不存在（可能已在其它窗口移除）'), { status: 404 });
      const name = String(op.name ?? '').replace(/\s+/g, ' ').trim().slice(0, FAVORITE_NAME_MAX);
      if (!name) throw Object.assign(new Error('名称不能为空'), { status: 400 });
      items[idx] = { ...items[idx], name };
      this.writeFavorites();
      return done({ item: { ...items[idx] } });
    }
    if (action === 'remove') {
      const idx = findIndex(op.id);
      if (idx < 0) throw Object.assign(new Error('收藏条目不存在（可能已在其它窗口移除）'), { status: 404 });
      const [removed] = items.splice(idx, 1);
      this.writeFavorites();
      return done({ removed: { ...removed } });
    }
    if (action === 'reorder') {
      if (!Array.isArray(op.ids)) throw Object.assign(new Error('缺少排序后的 id 列表'), { status: 400 });
      const byId = new Map(items.map((it) => [it.id, it]));
      const next = [];
      for (const raw of op.ids) {
        const id = String(raw || '');
        if (byId.has(id)) { next.push(byId.get(id)); byId.delete(id); }
      }
      for (const it of items) if (byId.has(it.id)) next.push(it);
      this.favorites = next;
      this.writeFavorites();
      return done();
    }
    if (action === 'clear') {
      this.favorites = [];
      this.writeFavorites();
      return done();
    }
    throw Object.assign(new Error('未知的全局收藏操作：' + action), { status: 400 });
  }

  // ---------------- 视频播放进度（vault 级 .playback.json；按 图谱 / 节点+视频+片段 记住上次看到的位置） ----------------
  getPlayback() {
    return { version: 1, items: JSON.parse(JSON.stringify(this.playback?.items || {})) };
  }

  _prunePlaybackBucket(bucket) {
    const keys = Object.keys(bucket);
    if (keys.length <= PLAYBACK_MAX_PER_MAP) return;
    keys.sort((a, b) => (bucket[a].at || 0) - (bucket[b].at || 0));
    for (const k of keys.slice(0, keys.length - PLAYBACK_MAX_PER_MAP)) delete bucket[k];
  }

  _prunePlaybackMaps(items) {
    const ids = Object.keys(items);
    if (ids.length <= PLAYBACK_MAX_MAPS) return;
    const latest = (id) => Math.max(0, ...Object.values(items[id] || {}).map((v) => Number(v?.at) || 0));
    ids.sort((a, b) => latest(a) - latest(b));
    for (const id of ids.slice(0, ids.length - PLAYBACK_MAX_MAPS)) delete items[id];
  }

  /**
   * 记录一个视频的播放位置：{ mapId, key, t (秒，原视频绝对时间), d (时长秒) }
   * key 由前端拼：节点 id | 视频 url | clip 区间（同节点多视频 / 片段子节点互不覆盖）
   */
  recordPlayback(input = {}) {
    const mapId = String(input?.mapId || '');
    const key = typeof input?.key === 'string' ? input.key : '';
    if (!/^[\w-]{1,80}$/.test(mapId)) throw Object.assign(new Error('mapId 无效'), { status: 400 });
    if (!key || key.length > 300) throw Object.assign(new Error('进度键无效'), { status: 400 });
    let t = Number(input?.t);
    let d = Number(input?.d);
    if (!Number.isFinite(t) || t < 0) throw Object.assign(new Error('播放位置无效'), { status: 400 });
    if (!Number.isFinite(d) || d < 0) d = 0;
    const MAX_SEC = 1e6;
    d = Math.min(d, MAX_SEC);
    t = Math.min(t, d > 0 ? d : MAX_SEC);
    const store = this.playback && this.playback.items ? this.playback : (this.playback = { version: 1, items: {} });
    const bucket = store.items[mapId] || (store.items[mapId] = {});
    bucket[key] = { t: Math.round(t * 100) / 100, d: Math.round(d * 100) / 100, at: Date.now() };
    this._prunePlaybackBucket(bucket);
    this._prunePlaybackMaps(store.items);
    this.schedulePlaybackWrite();
    return { ok: true, t: bucket[key].t, d: bucket[key].d };
  }

  schedulePlaybackWrite() {
    if (this._playbackTimer) return;
    this._playbackTimer = setTimeout(() => {
      this._playbackTimer = null;
      try { this.writePlayback(); } catch (err) { console.warn('[vault] 保存播放进度失败: ' + err.message); }
    }, 400);
  }

  writePlayback() {
    atomicWriteFileSync(path.join(this.dir, PLAYBACK_FILE), JSON.stringify(this.playback || { version: 1, items: {} }, null, 2) + '\n', { encoding: 'utf8' });
  }

  flushPlayback() {
    if (this._playbackTimer) { clearTimeout(this._playbackTimer); this._playbackTimer = null; }
    this.writePlayback();
  }

  createFolder(input) {
    const folder = normalizeFolderPath(input);
    if (!folder) throw Object.assign(new Error('文件夹名不能为空'), { status: 400 });
    if (this.folders.has(folder)) return { folder, existed: true };
    this.addFolderPrefixes(folder);
    try { fs.mkdirSync(path.join(this.dir, ...physicalFolderRel(folder).split('/')), { recursive: true }); } catch { /* 物理目录可选 */ }
    this.writeFolders();
    return { folder, existed: false };
  }

  renameFolder(fromInput, toInput) {
    const from = normalizeFolderPath(fromInput);
    const to = normalizeFolderPath(toInput);
    if (!from) throw Object.assign(new Error('不能重命名根目录'), { status: 400 });
    if (!to) throw Object.assign(new Error('新文件夹名不能为空'), { status: 400 });
    if (!this.folders.has(from)) throw Object.assign(new Error('文件夹不存在'), { status: 404 });
    if (to === from) return { from, to, maps: 0, folders: 0 };
    if (to.startsWith(`${from}/`)) throw Object.assign(new Error('不能把文件夹移动到它自己的子文件夹里'), { status: 400 });
    if (this.folders.has(to)) throw Object.assign(new Error('目标位置已有同名文件夹'), { status: 409 });

    let folderCount = 0;
    const next = new Set();
    for (const f of this.folders) {
      if (f === from || f.startsWith(`${from}/`)) {
        next.add(to + f.slice(from.length));
        folderCount++;
      } else {
        next.add(f);
      }
    }
    for (const p of [...next]) this.addFolderPrefixesTo(next, p);
    this.folders = next;

    // 分类文件夹在磁盘上也是真实嵌套目录：一起重命名（旧的并进已存在的目标目录）
    const oldPhys = physicalFolderRel(from);
    const newPhys = physicalFolderRel(to);
    const oldAbs = oldPhys ? path.join(this.dir, ...oldPhys.split('/')) : this.dir;
    const newAbs = newPhys ? path.join(this.dir, ...newPhys.split('/')) : this.dir;
    let movedPhys = false;
    if (oldPhys && newPhys && oldPhys !== newPhys && fs.existsSync(oldAbs)) {
      try {
        fs.mkdirSync(path.dirname(newAbs), { recursive: true });
        if (fs.existsSync(newAbs)) {
          let empty = false;
          try { empty = fs.readdirSync(newAbs).length === 0; } catch { /* ignore */ }
          if (empty) { fs.rmdirSync(newAbs); fs.renameSync(oldAbs, newAbs); movedPhys = true; }
          else { mergeMoveDir(oldAbs, newAbs); movedPhys = true; }
        } else {
          fs.renameSync(oldAbs, newAbs);
          movedPhys = true;
        }
      } catch (err) {
        console.warn('[vault] 重命名分类文件夹的磁盘目录失败：', err?.message || err);
      }
    }
    if (movedPhys) this._rebaseAssetIndex(oldAbs, newAbs);

    let mapCount = 0;
    const oldPrefix = oldPhys ? oldPhys + '/' : '';
    const newPrefix = newPhys ? newPhys + '/' : '';
    for (const rec of this.maps.values()) {
      if (!rec.folder || (rec.folder !== from && !rec.folder.startsWith(`${from}/`))) continue;
      rec.folder = to + rec.folder.slice(from.length);
      const oldKey = rec.fileName;
      if (movedPhys && oldPrefix && rec.fileName.startsWith(oldPrefix)) {
        rec.fileName = newPrefix + rec.fileName.slice(oldPrefix.length);
        if (this._cachedIndex?.files && this._cachedIndex.files[oldKey]) {
          this._cachedIndex.files[rec.fileName] = this._cachedIndex.files[oldKey];
          delete this._cachedIndex.files[oldKey];
        }
        this._invalidateSearchEntry(oldKey);
      }
      this.write(rec);
      mapCount++;
    }
    this.writeFolders();
    return { from, to, maps: mapCount, folders: folderCount };
  }

  addFolderPrefixesTo(set, folder) {
    const segs = folder.split('/');
    for (let i = 1; i <= segs.length; i++) set.add(segs.slice(0, i).join('/'));
  }

  deleteFolder(input) {
    const folder = normalizeFolderPath(input);
    if (!folder) throw Object.assign(new Error('不能删除根目录'), { status: 400 });
    if (!this.folders.has(folder)) throw Object.assign(new Error('文件夹不存在'), { status: 404 });
    const childFolder = [...this.folders].find((f) => f.startsWith(`${folder}/`));
    if (childFolder) throw Object.assign(new Error('文件夹里还有子文件夹，请先删除或移走子文件夹'), { status: 409 });
    const childMap = [...this.maps.values()].find((m) => m.folder === folder || m.folder?.startsWith(`${folder}/`));
    if (childMap) throw Object.assign(new Error(`文件夹里还有 ${childMap.folder === folder ? 1 : '多'} 张知识图谱，请先移走再删除`), { status: 409 });
    this.folders.delete(folder);
    try { fs.rmdirSync(path.join(this.dir, ...physicalFolderRel(folder).split('/'))); } catch { /* 非空 / 不存在忽略 */ }
    this.writeFolders();
    return { folder };
  }

  moveMap(mapId, folderInput) {
    const rec = this.maps.get(mapId);
    if (!rec) throw Object.assign(new Error('知识图谱不存在'), { status: 404 });
    const folder = normalizeFolderPath(folderInput);
    const oldAbsDir = this._mapDir(rec);
    if (this._isFolderized(rec)) {
      const parentRel = physicalFolderRel(folder);
      const targetParentAbs = parentRel ? path.join(this.dir, ...parentRel.split('/')) : this.dir;
      if (path.resolve(targetParentAbs) !== path.resolve(path.dirname(oldAbsDir))) {
        fs.mkdirSync(targetParentAbs, { recursive: true });
        const dirName = path.basename(oldAbsDir);
        let newName = dirName;
        let i = 1;
        while (fs.existsSync(path.join(targetParentAbs, newName))) newName = dirName + '-' + (i++);
        const newAbsDir = path.join(targetParentAbs, newName);
        try {
          fs.renameSync(oldAbsDir, newAbsDir);
        } catch (err) {
          throw Object.assign(new Error('移动图谱文件夹失败：' + (err?.message || err)), { status: 500 });
        }
        const baseName = path.basename(rec.fileName);
        const oldKey = rec.fileName;
        const newRel = path.relative(this.dir, path.join(newAbsDir, baseName)).split(path.sep).join('/');
        rec.fileName = newRel;
        if (this._cachedIndex?.files && this._cachedIndex.files[oldKey]) {
          this._cachedIndex.files[newRel] = this._cachedIndex.files[oldKey];
          delete this._cachedIndex.files[oldKey];
        }
        this._invalidateSearchEntry(oldKey);
        this._rebaseAssetIndex(oldAbsDir, newAbsDir);
      }
    }
    if (folder) this.addFolderPrefixes(folder);
    rec.folder = folder;
    this.write(rec);
    if (folder) this.writeFolders();
    return this.summary(rec);
  }

  /** 某张知识图谱在磁盘上的完整路径（用于在文件管理器中定位）；不存在返回 null */
  mapFilePath(mapId) {
    const rec = this.maps.get(mapId);
    if (!rec) return null;
    return path.join(this.dir, rec.fileName);
  }

  summary(rec) {
    return {
      id: rec.id,
      title: rec.title,
      folder: rec.folder || '',
      fileName: rec.fileName,
      createdAt: rec.createdAt,
      updatedAt: rec.updatedAt,
      nodeCount: this._nodeCount(rec),
    };
  }

  list() {
    return [...this.maps.values()]
      .map((m) => this.summary(m))
      .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  }

  serialize(rec) {
    this._ensureBookmarks(rec);
    // 紧凑 JSON：大图（2 万节点）从 46MB 降到 19.5MB，写盘 / 读取 / 历史快照 / 窗口同步都更快（仍为标准 .mind.json）
    return (
      JSON.stringify({
        version: 1,
        id: rec.id,
        title: rec.title,
        folder: rec.folder || '',
        createdAt: rec.createdAt,
        updatedAt: rec.updatedAt,
        data: rec.data,
        links: rec.links,
        bookmarks: rec.bookmarks || [],
      }) + '\n'
    );
  }

  /** 导出 Markdown（当前图整棵 / 指定节点子树）：标题层级 + 备注引用 + 子节点 + 标签 + 链接 */
  exportMarkdown(mapId, nodeId = null) {
    const id = String(mapId || '');
    const rec = this.maps.get(id);
    if (!rec) throw Object.assign(new Error('知识图谱不存在'), { status: 404 });
    const rootData = this.get(id).data?.nodeData;
    if (!rootData) throw Object.assign(new Error('知识图谱内容为空，无法导出'), { status: 404 });
    let root = rootData;
    if (nodeId) {
      const stack = [rootData];
      root = null;
      while (stack.length) {
        const n = stack.pop();
        if (!n) continue;
        if (String(n.id) === String(nodeId)) { root = n; break; }
        for (const c of n.children || []) stack.push(c);
      }
      if (!root) throw Object.assign(new Error('节点不存在'), { status: 404 });
    }
    const clean = (v) => String(v ?? '').replace(/\r?\n/g, ' ').replace(/\s+/g, ' ').trim();
    const lines = [];
    let count = 0;
    const walk = (node, depth) => {
      if (!node) return;
      count += 1;
      const topic = clean(node.topic) || '未命名';
      const hashes = '#'.repeat(Math.min(6, depth));
      lines.push(hashes + ' ' + topic);
      lines.push('');
      const note = typeof node.note === 'string' ? node.note.trim() : '';
      if (note) { lines.push(...note.split(/\r?\n/).map((l) => '> ' + l)); lines.push(''); }
      if (Array.isArray(node.tags) && node.tags.length) {
        const tags = node.tags.map((t) => (typeof t === 'string' ? t : t?.text || '')).filter(Boolean);
        if (tags.length) { lines.push('标签：' + tags.map((t) => '#' + t.replace(/\s+/g, '-')).join(' ')); lines.push(''); }
      }
      if (Array.isArray(node.media) && node.media.length) {
        for (const m of node.media) {
          const url = String(m?.url || '');
          if (String(m?.kind || '').toLowerCase() === 'folder') {
            // 文件夹资源只是位置引用：导出为文字（名称 + 路径），不做成打不开的链接
            const nm = clean(m?.name) || clean(url) || '文件夹';
            lines.push('- 文件夹：' + nm + (url ? '（' + url + '）' : ''));
            continue;
          }
          if (String(m?.kind || '').toLowerCase() === 'link') {
            // 网页链接资源（学习资料所在网页）：导出为 Markdown 链接
            const nm = clean(m?.name || m?.title) || clean(url) || '网页链接';
            lines.push('- 网页链接：[' + nm + '](' + url + ')');
            continue;
          }
          const name = clean(m?.name || m?.title || url.split('/').pop() || '附件');
          if (url) lines.push('- 附件：[' + name + '](' + url + ')');
        }
        lines.push('');
      }
      if (node.hyperLink) { lines.push('链接：' + String(node.hyperLink)); lines.push(''); }
      for (const c of node.children || []) walk(c, depth + 1);
    };
    walk(root, 1);
    while (lines.length && lines[lines.length - 1] === '') lines.pop();
    const title = nodeId ? (clean(root.topic) || rec.title) : rec.title;
    return { mapId: id, title, nodeId: nodeId || null, nodeCount: count, markdown: lines.join('\n') + '\n' };
  }

  /** 历史版本仓库目录（裸库 .history.git：对象与 refs 都在这里，不往库根目录放文件） */
  _historyRepo() {
    return path.join(this.dir, HISTORY_DIR);
  }

  /** 仓库是否已初始化过（读路径用：只查看历史时不会顺手创建目录） */
  _historyRepoPresent() {
    try { return fs.statSync(path.join(this._historyRepo(), 'HEAD')).isFile(); } catch { return false; }
  }

  /** 调用 git：统一 --git-dir 指向库内 .history.git（windowsHide 防闪黑窗，禁交互提示） */
  _historyGit(args, input, { timeout = HISTORY_GIT_TIMEOUT_MS } = {}) {
    const res = spawnSync('git', ['--git-dir', this._historyRepo(), ...args], {
      input,
      encoding: 'utf8',
      maxBuffer: 128 * 1024 * 1024,
      windowsHide: true,
      timeout,
      cwd: this.dir,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    });
    if (res.error) throw res.error;
    return res;
  }

  /** 确保 .history.git 裸库存在（首次保存时才初始化）；失败则本次进程内停用历史并警告一次 */
  _historyEnsureRepo() {
    if (this._historyRepoReady) return true;
    if (this._historyDisabled) return false;
    try {
      const repo = this._historyRepo();
      let st = null;
      try { st = fs.statSync(repo); } catch { /* 还没建过 */ }
      if (st && !st.isDirectory()) throw new Error('仓库路径被同名文件占用');
      const res = this._historyGit(['init', '--bare', '--quiet']);
      if (res.status !== 0) throw new Error((res.stderr || '').trim() || 'git init 失败');
      this._historyRepoReady = true;
      return true;
    } catch (err) {
      this._historyDisabled = true;
      try { console.warn(`[vault] 历史版本不可用（不影响保存）：${err.message}`); } catch { /* ignore */ }
      return false;
    }
  }

  /** 某张图已有最新版本的时间戳（ms；重启后据此继续遵守最小间隔） */
  _latestHistoryTs(id) {
    if (!this._historyRepoPresent()) return null;
    let out;
    try {
      const res = this._historyGit(['for-each-ref', '--format=%(refname)', `refs/snap/${id}/`]);
      if (res.status !== 0) return null;
      out = res.stdout;
    } catch { return null; }
    let max = null;
    for (const line of out.split('\n')) {
      const m = /^refs\/snap\/[^/]+\/(\d+)-\d+$/.exec(line.trim());
      if (!m) continue;
      const ts = Number(m[1]);
      if (max == null || ts > max) max = ts;
    }
    return max;
  }

  /**
   * 覆盖写盘前把磁盘上的旧版本存进 git：一个快照 = 一个无父提交（refs/snap/<图ID>/<时间戳>-<序号>），
   * 提交说明存元信息（图ID / 标题 / 节点数 / 字节数），git 负责去重压缩；保留 15 天由 _pruneHistory 清理。
   * force=true 忽略最小间隔（恢复历史版本前强制保留当前版本）。返回是否已保留 / 无需保留（false = 没保住）。
   * 任何失败只 console.warn，绝不影响正常保存（历史只是额外保险）。
   */
  _snapshotHistory(rec, full, { force = false } = {}) {
    try {
      const id = String(rec?.id || '');
      if (!/^[\w-]+$/.test(id)) return false; // 只接受安全 ID，杜绝路径穿越
      // 先看快照间隔：不到最小间隔直接跳过，不再每次保存都 readFileSync + JSON.parse 整个大图（白花 ~200ms）
      const now = this._historyNow();
      let last = this._historyLast.get(id);
      if (last == null) {
        last = this._latestHistoryTs(id);
        if (last != null) this._historyLast.set(id, last);
      }
      if (!force && last != null && now - last < this._historyMinInterval) return true;
      let stat;
      try { stat = fs.statSync(full); } catch { return true; } // 新文件：还没有旧版本可保
      if (!stat.isFile() || stat.size === 0) return true; // 空文件（例如上次写到一半）不值得存
      let content;
      let parsed;
      try {
        content = fs.readFileSync(full);
        parsed = JSON.parse(content.toString('utf8'));
      } catch { return true; } // 旧文件损坏 / 读不出：不把坏内容记进历史
      if (!parsed?.data?.nodeData) return true;
      if (parsed.id && String(parsed.id) !== id) return true; // 别的图的内容混进这个文件名：不当作本图历史
      if (!this._historyEnsureRepo()) return false;
      const metaBuf = Buffer.from(JSON.stringify({
        id,
        title: String(parsed.title || '未命名'),
        nodeCount: countNodes(parsed.data.nodeData),
        size: content.length,
      }), 'utf8');
      const seq = String(this._historySeq++ % 10000).padStart(4, '0');
      const ref = `refs/snap/${id}/${now}-${seq}`;
      const sec = Math.floor(now / 1000);
      const stream = Buffer.concat([
        Buffer.from('feature done\n'),
        Buffer.from(`blob\nmark :1\ndata ${content.length}\n`), content, Buffer.from('\n'),
        Buffer.from(`commit ${ref}\ncommitter ${HISTORY_IDENTITY} ${sec} +0800\ndata ${metaBuf.length}\n`), metaBuf, Buffer.from('\n'),
        Buffer.from(`M 100644 :1 ${id}.mind.json\n\ndone\n`),
      ]);
      const res = this._historyGit(['fast-import', '--quiet'], stream);
      if (res.status !== 0) throw new Error((res.stderr || '').trim() || 'git fast-import 失败');
      this._historyLast.set(id, now);
      this._pruneHistory(now);
      return true;
    } catch (err) {
      try { console.warn(`[vault] 历史版本快照失败（不影响保存）: ${err.message}`); } catch { /* ignore */ }
      return false;
    }
  }

  /** 删除超过保留期（默认 15 天）的历史引用并 git gc 回收对象；最多每 HISTORY_GC_INTERVAL_MS 一次，失败只警告 */
  _pruneHistory(now) {
    if (now - this._historyLastPrune < this._historyGcInterval) return;
    this._historyLastPrune = now;
    if (!this._historyRepoPresent()) return;
    const cutoff = now - this._historyRetention;
    try {
      const res = this._historyGit(['for-each-ref', '--format=%(refname)', 'refs/snap/']);
      if (res.status !== 0) return;
      const expired = [];
      for (const line of res.stdout.split('\n')) {
        const ref = line.trim();
        const m = /^refs\/snap\/[^/]+\/(\d+)-\d+$/.exec(ref);
        if (m && Number(m[1]) < cutoff) expired.push(ref);
      }
      if (!expired.length) return;
      const del = this._historyGit(['update-ref', '--stdin'], expired.map((r) => `delete ${r}\n`).join(''));
      if (del.status !== 0) throw new Error((del.stderr || '').trim() || 'git update-ref 失败');
      const gc = this._historyGit(['gc', '--prune=now', '--quiet'], undefined, { timeout: HISTORY_GC_TIMEOUT_MS });
      if (gc.status !== 0) throw new Error((gc.stderr || '').trim() || 'git gc 失败');
    } catch (err) {
      try { console.warn(`[vault] 清理过期历史版本失败（不影响保存）: ${err.message}`); } catch { /* ignore */ }
    }
  }

  /** 某张图的历史版本列表（新 → 旧）；只列 15 天内的有效快照，过期 / 损坏 / 不匹配的条目跳过 */
  listHistory(mapId) {
    const id = String(mapId || '');
    if (!this.maps.has(id)) throw Object.assign(new Error('知识图谱不存在'), { status: 404 });
    if (!this._historyRepoPresent()) return [];
    let out;
    try {
      const res = this._historyGit([
        'for-each-ref',
        '--format=%(refname)%09%(committerdate:unix)%09%(contents:subject)',
        `refs/snap/${id}/`,
      ]);
      if (res.status !== 0) return [];
      out = res.stdout;
    } catch { return []; }
    const now = this._historyNow();
    const cutoff = now - this._historyRetention;
    const items = [];
    for (const line of out.split('\n')) {
      if (!line) continue;
      const m = /^refs\/snap\/([^/]+)\/(\d+)-(\d+)\t([^\t]*)\t(.*)$/.exec(line);
      if (!m || m[1] !== id) continue;
      const ts = Number(m[2]);
      const seq = Number(m[3]);
      if (!Number.isFinite(ts) || ts < cutoff) continue; // 超过 15 天：不再列出（磁盘回收见 _pruneHistory）
      let meta;
      try { meta = JSON.parse(m[5]); } catch { continue; }
      if (!meta || String(meta.id || '') !== id || typeof meta.title !== 'string' || !Number.isFinite(meta.nodeCount) || !Number.isFinite(meta.size)) continue;
      items.push({
        snapshot: `${m[2]}-${m[3]}`,
        savedAt: new Date(ts).toISOString(),
        size: meta.size,
        title: meta.title,
        nodeCount: meta.nodeCount,
        _ts: ts,
        _seq: seq,
      });
    }
    this._pruneHistory(now); // 查看列表时也触发一次过期清理（受每日节流约束）
    return items
      .sort((a, b) => b._ts - a._ts || b._seq - a._seq)
      .map(({ _ts, _seq, ...rest }) => rest);
  }

  /**
   * 把某张图恢复到指定历史版本的内容（节点树 / 标题 / 链接 / 书签）。
   * 恢复前先把「当前版本」强制存进 git 历史（不受最小间隔限制），所以恢复本身也能再退回去；
   * 当前版本没能保留下来时拒绝恢复（500），避免当前内容白丢。
   */
  restoreHistory(mapId, snapshotInput) {
    const id = String(mapId || '');
    const rec = this.maps.get(id);
    if (!rec) throw Object.assign(new Error('知识图谱不存在'), { status: 404 });
    const snap = String(snapshotInput || '');
    // 只接受 refs/snap/<图ID>/<时间戳>-<序号> 的版本标识（纯数字 + 连字符，杜绝任意 ref / 路径）
    if (!/^\d+-\d+$/.test(snap)) throw Object.assign(new Error('无效的历史版本'), { status: 400 });
    const ts = Number(snap.split('-')[0]);
    const now = this._historyNow();
    const gone = () => Object.assign(new Error('历史版本不存在（可能已超过 15 天保留期被清理）'), { status: 404 });
    if (!Number.isFinite(ts) || ts < now - this._historyRetention) throw gone();
    if (!this._historyRepoPresent()) throw gone();
    const ref = `refs/snap/${id}/${snap}`;
    let exists;
    let show;
    try {
      exists = this._historyGit(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
      if (!exists || exists.status !== 0) throw gone();
      show = this._historyGit(['cat-file', '-p', `${ref}:${id}.mind.json`]);
    } catch (err) {
      if (err && err.status) throw err;
      throw Object.assign(new Error('无法读取历史版本（git 不可用）：' + (err?.message || err)), { status: 500 });
    }
    if (show.status !== 0) throw Object.assign(new Error('历史版本文件已损坏，无法恢复'), { status: 400 });
    let parsed;
    try { parsed = JSON.parse(show.stdout); } catch { throw Object.assign(new Error('历史版本文件已损坏，无法恢复'), { status: 400 }); }
    if (!parsed?.data?.nodeData) throw Object.assign(new Error('历史版本内容不完整，无法恢复'), { status: 400 });
    if (parsed.id && String(parsed.id) !== id) throw Object.assign(new Error('历史版本与当前文件不匹配，未恢复'), { status: 400 });
    const kept = this._snapshotHistory(rec, path.join(this.dir, rec.fileName), { force: true });
    if (!kept) {
      throw Object.assign(new Error('恢复前没能把当前版本存入历史（git 历史版本不可用），为避免当前内容丢失未执行恢复'), { status: 500 });
    }
    const saved = this.save(
      id,
      {
        title: typeof parsed.title === 'string' ? parsed.title : undefined,
        data: parsed.data,
        links: parsed.links && typeof parsed.links === 'object' ? parsed.links : {},
        bookmarks: Array.isArray(parsed.bookmarks) ? parsed.bookmarks : [],
      },
      { skipHistorySnapshot: true } // 上面已强制存过当前版本，这次写盘不用再存
    );
    return { ...saved, restoredFrom: snap };
  }

  write(rec, { skipHistorySnapshot = false } = {}) {
    const full = this._mapFile(rec);
    const folderized = this._isFolderized(rec);
    if (folderized) {
      try { fs.mkdirSync(path.dirname(full), { recursive: true }); } catch { /* 下面写盘失败会照常抛错 */ }
    }
    rec._nodeCountValid = false; // 内容可能变了：下次取节点数时重算
    const text = this.serialize(rec); // 惰性记录在这里按需读文件
    if (folderized) this._syncMapAssetLinks(rec, text); // 这张图谱用到的资源都挂进它自己的 assets/（硬链接，不重复占空间）
    if (!skipHistorySnapshot) this._snapshotHistory(rec, full); // 覆盖前先留一份旧版本（有最小间隔 / 上限，失败不影响保存）
    atomicWriteFileSync(full, text, { encoding: 'utf8' });
    this._reindexLinks(rec);
    this._searchCache.clear();
    this._invalidateSearchEntry(rec.fileName);
    // 增量更新磁盘索引（只留元信息 + links + nodeCount，不存知识图谱正文）
    try {
      const stat = fs.statSync(full);
      if (!this._cachedIndex) this._cachedIndex = { version: INDEX_VERSION, files: {} };
      this._cachedIndex.files[rec.fileName] = { sig: this._indexSig(stat), rec: this._storableRecord(rec) };
      this._scheduleIndexSave();
    } catch { /* 索引只是加速缓存，失败不影响数据 */ }
  }

  createRecord(title, rootNode, opts = {}) {
    const cleanTitle = String(title || '未命名知识图谱').trim() || '未命名知识图谱';
    const id = 'm_' + randomHex(4);
    const now = new Date().toISOString();
    const folder = normalizeFolderPath(opts?.folder || '');
    if (folder) {
      this.addFolderPrefixes(folder);
      this.writeFolders();
    }
    const rec = {
      id,
      title: cleanTitle,
      folder,
      fileName: this._allocateNewMapFileName(cleanTitle, id, folder),
      createdAt: now,
      updatedAt: now,
      links: {},
      bookmarks: [],
    };
    this._attachData(rec, { nodeData: rootNode ?? { id: randomHex(8), topic: cleanTitle }, direction: 1 });
    this.maps.set(id, rec);
    if (this._isFolderized(rec)) {
      try { fs.mkdirSync(this._mapAssetsDir(rec), { recursive: true }); } catch { /* ignore */ }
    }
    this.write(rec);
    return rec;
  }

  create(title, folder = '') {
    return this.summary(this.createRecord(title, null, { folder }));
  }

  get(id, { clone = true, omitData = false } = {}) {
    const rec = this.maps.get(id);
    if (!rec) return null;
    const out = { ...this.summary(rec) };
    // clone=false 只给“马上 JSON.stringify 发走”的读路径使用（不深拷贝大图，避免每次打开都复制几十 MB）
    if (!omitData) out.data = clone ? structuredClone(rec.data) : rec.data;
    out.links = clone ? structuredClone(rec.links) : rec.links;
    out.resolvedLinks = this.resolveLinks(rec);
    // 指向本图各节点的入链（含其它 Weave 的单向引用与双向链接），供节点角标 / 右键菜单使用
    out.incomingLinks = this.incomingLinks(rec);
    out.bookmarks = clone ? structuredClone(this._ensureBookmarks(rec)) : this._ensureBookmarks(rec);
    return out;
  }

  /** HTTP GET /api/maps/:id 用的缓存 JSON：内容没变（updatedAt / 链接索引 / 书签）就直接复用上次序列化结果（含按需 gzip） */
  getWire(id) {
    const rec = this.maps.get(id);
    if (!rec) return null;
    const key = `${rec.updatedAt || ''}|${this._linkVersion}|${(rec.bookmarks || []).length}`;
    let hit = this._wireCache?.get(id);
    if (hit && hit.key === key) return hit;
    const body = JSON.stringify(this.get(id, { clone: false }));
    hit = { key, body, bytes: 0, gz: null };
    if (!this._wireCache) this._wireCache = new Map();
    this._wireCache.set(id, hit);
    return hit;
  }

  /** 其它节点指向本图节点的引用（按本图节点 ID 聚合；跨图单向引用也能在目标节点上看到 / 跳回） */
  incomingLinks(rec) {
    const out = {};
    if (!rec) return out;
    const ownIds = new Set();
    walkNodes(rec.data?.nodeData, (n) => ownIds.add(n.id));
    // 只看链接索引里真正指向本图的来源文件，不再每次打开都扫全库所有文件的 links
    const srcIds = new Set([rec.id]);
    const idx = this._inIndex.get(rec.id);
    if (idx) for (const id of idx.keys()) srcIds.add(id);
    for (const srcMapId of srcIds) {
      const m = this.maps.get(srcMapId);
      if (!m) continue;
      for (const [sourceId, arr] of Object.entries(m.links || {})) {
        if (!Array.isArray(arr)) continue;
        let sourceNode = null;
        for (const l of arr) {
          if (typeof l?.to !== 'string') continue;
          const sep = l.to.indexOf(':');
          if (sep <= 0) continue;
          if (l.to.slice(0, sep) !== rec.id) continue;
          const targetNodeId = l.to.slice(sep + 1);
          if (!ownIds.has(targetNodeId)) continue;
          if (!sourceNode) sourceNode = findNode(m.data?.nodeData, sourceId);
          if (!sourceNode) break;
          const list = out[targetNodeId] || (out[targetNodeId] = []);
          if (!list.some((x) => x.mapId === m.id && x.nodeId === sourceId)) {
            list.push({
              mapId: m.id,
              mapTitle: m.title,
              nodeId: sourceId,
              topic: sourceNode.topic || '（空主题）',
            });
          }
        }
      }
    }
    return out;
  }

  save(id, patch = {}, opts = {}) {
    const rec = this.maps.get(id);
    if (!rec) return null;
    // 写盘失败（磁盘被占用 / 无权限 / 空间不足）时回滚内存字段，保证内存与磁盘上的旧版本一致
    const prev = { title: rec.title, data: rec.data, links: rec.links, bookmarks: rec.bookmarks, updatedAt: rec.updatedAt, nodeCountValid: rec._nodeCountValid };
    try {
      if (typeof patch.title === 'string' && patch.title.trim()) rec.title = patch.title.trim();
      if (patch.data) rec.data = this.pruneRichLinks(id, sanitizeData(patch.data));
      rec.links = this.pruneLinks(id, rec.data, patch.links ?? rec.links);
      if (Array.isArray(patch.bookmarks)) {
        // 书签指向的节点必须仍存在（删除节点后失效的书签自动清理）
        const valid = new Set();
        const walk = (n) => { if (!n) return; valid.add(String(n.id)); for (const c of n.children || []) walk(c); };
        walk(rec.data?.nodeData);
        rec.bookmarks = cleanBookmarks(patch.bookmarks).filter((b) => valid.has(b.nodeId));
      }
      if (!Array.isArray(rec.bookmarks)) this._ensureBookmarks(rec);
      rec.updatedAt = new Date().toISOString();
      this.write(rec, opts);
    } catch (err) {
      rec.title = prev.title;
      rec.data = prev.data;
      rec.links = prev.links;
      rec.bookmarks = prev.bookmarks;
      rec.updatedAt = prev.updatedAt;
      rec._nodeCountValid = prev.nodeCountValid;
      throw err;
    }
    this.pruneIncoming(rec);
    // slim（HTTP PUT ?slim=1）：自动保存只需要链接 / 节点数等元信息，不用把整棵大图再克隆 + 序列化发回客户端
    return this.get(id, opts?.slim ? { clone: false, omitData: true } : undefined);
  }

  /**
   * 拆分节点到新知识图谱（拆分 + 跳转链接）：
   *  - 把 nodeId 及其全部子节点移到一个新建的独立知识图谱（同一文件夹，标题默认取节点标题首行）；
   *  - 新知识图谱根节点沿用原子树（根节点换新 id，子节点 id 保持），内容/备注/图片/附件原样保留；
   *  - 原位置留下一个新的链接节点：标题取原节点首行，hyperLink 指向新知识图谱根节点，并与新根建立双向知识链接；
   *  - 书签随子树迁移；子树内部 / 外部指向子树节点的链接自动改指新知识图谱（含其它知识图谱的链接与 hyperLink / 行内链接）。
   */
  splitNode(mapId, nodeId, opts = {}) {
    const src = this.maps.get(String(mapId || ''));
    if (!src) throw Object.assign(new Error('源知识图谱不存在'), { status: 404 });
    const root = src.data?.nodeData;
    const targetId = String(nodeId || '');
    if (!root || !targetId) throw Object.assign(new Error('缺少源知识图谱或要拆分的节点'), { status: 400 });
    if (String(root.id) === targetId) {
      throw Object.assign(new Error('根节点就是整张知识图谱本身，不能拆分；请右键它下面的子节点'), { status: 400 });
    }
    let parent = null, target = null;
    const findIn = (n) => {
      for (const c of Array.isArray(n.children) ? n.children : []) {
        if (String(c.id) === targetId) { parent = n; target = c; return true; }
        if (findIn(c)) return true;
      }
      return false;
    };
    if (!findIn(root) || !target) throw Object.assign(new Error('要拆分的节点不存在（可能已被删除）'), { status: 404 });
    const siblings = parent.children;
    const idx = siblings.findIndex((c) => String(c.id) === targetId);
    if (idx < 0) throw Object.assign(new Error('要拆分的节点不存在（可能已被删除）'), { status: 404 });

    const now = new Date().toISOString();
    const moved = structuredClone(target);
    const movedIds = new Set();
    walkNodes(moved, (n) => movedIds.add(String(n.id)));
    const origRootId = targetId;
    const newRootId = randomHex(8);
    moved.id = newRootId;
    const firstLine = String(target.topic ?? '').split(/\r?\n/).map((x) => x.trim()).find(Boolean) || '';
    const title = String(opts.title || firstLine || '拆分知识图谱').trim().slice(0, 80) || '拆分知识图谱';

    const movedRec = this.createRecord(title, moved, { folder: src.folder || '' });

    // 原位置替换为链接占位节点（新 id，只保留标题首行 + 指向新知识图谱的跳转链接）
    const placeholderId = randomHex(8);
    const placeholder = {
      id: placeholderId,
      topic: firstLine || '（已拆分）',
      hyperLink: `mindlink://${movedRec.id}:${newRootId}`,
    };
    siblings.splice(idx, 1, placeholder);

    const mapMovedId = (id) => (String(id) === origRootId ? newRootId : String(id));
    const remapTarget = (to) => {
      if (typeof to !== 'string') return to;
      const sep = to.indexOf(':');
      if (sep <= 0) return to;
      const tm = to.slice(0, sep), tn = to.slice(sep + 1);
      if (tm !== src.id || !movedIds.has(tn)) return to;
      return `${movedRec.id}:${mapMovedId(tn)}`;
    };
    const mapLinkEntry = (l) => {
      if (!l || typeof l !== 'object') return null;
      if (typeof l.url === 'string' && l.url) return { ...l };
      if (typeof l.to !== 'string') return null;
      return { ...l, to: remapTarget(l.to) };
    };

    // 书签：指向子树节点的随拆分迁到新知识图谱；留在原图的保留
    const srcBookmarks = [];
    const movedBookmarks = [];
    for (const b of cleanBookmarks(src.bookmarks || [])) {
      if (movedIds.has(String(b.nodeId))) movedBookmarks.push({ ...b, nodeId: mapMovedId(b.nodeId) });
      else srcBookmarks.push(b);
    }

    // 源图 links：子树节点的出链搬到新图；留在原图的条目里指向子树的目标改指新图
    const sourceLinks = {};
    const movedLinks = {};
    for (const [key, arr] of Object.entries(src.links || {})) {
      if (!Array.isArray(arr)) continue;
      const next = arr.map(mapLinkEntry).filter(Boolean);
      if (movedIds.has(key)) {
        const nk = mapMovedId(key);
        movedLinks[nk] = (movedLinks[nk] || []).concat(next);
      } else if (next.length) {
        sourceLinks[key] = next;
      }
    }
    // 占位链接节点 ↔ 新知识图谱根节点：双向链接
    sourceLinks[placeholderId] = [{ to: `${movedRec.id}:${newRootId}` }];
    movedLinks[newRootId] = (movedLinks[newRootId] || []).filter((l) => l?.to !== `${src.id}:${placeholderId}`);
    movedLinks[newRootId].push({ to: `${src.id}:${placeholderId}` });

    // 节点上的 hyperLink / 行内链接字符串同步改指新知识图谱
    const fromPrefix = `mindlink://${src.id}:`;
    const rewriteHref = (href) => {
      if (typeof href !== 'string' || !href.startsWith(fromPrefix)) return href;
      const rest = href.slice(fromPrefix.length);
      const sep = rest.indexOf(':');
      const nid = sep >= 0 ? rest.slice(0, sep) : rest;
      if (!movedIds.has(nid)) return href;
      return `mindlink://${movedRec.id}:${mapMovedId(nid)}${sep >= 0 ? rest.slice(sep) : ''}`;
    };
    const rewriteNodeHrefs = (node) => {
      let dirty = false;
      walkNodes(node, (n) => {
        if (typeof n.hyperLink === 'string') {
          const next = rewriteHref(n.hyperLink);
          if (next !== n.hyperLink) { n.hyperLink = next; dirty = true; }
        }
        if (Array.isArray(n.rich)) {
          for (const r of n.rich) {
            if (typeof r?.l === 'string') {
              const next = rewriteHref(r.l);
              if (next !== r.l) { r.l = next; dirty = true; }
            }
          }
        }
      });
      return dirty;
    };
    rewriteNodeHrefs(root);   // 原图剩余节点（指向被拆分子的链接改指新图）
    rewriteNodeHrefs(moved);  // 被拆分子树内部指向自己的链接改指新图

    // 其它知识图谱：把指向被拆分子树节点的链接 / hyperLink 改指新知识图谱（只扫链到本图的知识图谱）
    const changedMaps = [];
    const inIdx = this._inIndex.get(src.id);
    if (inIdx) {
      for (const otherId of [...inIdx.keys()]) {
        if (otherId === src.id || otherId === movedRec.id) continue;
        const other = this.maps.get(otherId);
        if (!other) continue;
        const nextLinks = {};
        let linksDirty = false;
        for (const [key, arr] of Object.entries(other.links || {})) {
          if (!Array.isArray(arr)) continue;
          const next = [];
          for (const l of arr) {
            if (!l || typeof l !== 'object') continue;
            if (typeof l.url === 'string' && l.url) { next.push({ ...l }); continue; }
            if (typeof l.to !== 'string') continue;
            const mapped = remapTarget(l.to);
            if (mapped !== l.to) linksDirty = true;
            next.push({ ...l, to: mapped });
          }
          if (next.length) nextLinks[key] = next;
        }
        const hrefDirty = rewriteNodeHrefs(other.data.nodeData);
        if (linksDirty || hrefDirty) {
          other.links = this.pruneLinks(other.id, other.data, nextLinks);
          other.updatedAt = now;
          this.write(other);
          changedMaps.push({ id: other.id, updatedAt: other.updatedAt, nodeCount: this._nodeCount(other) });
        }
      }
    }

    // 写回源图与新图
    src.bookmarks = cleanBookmarks(srcBookmarks);
    src.links = this.pruneLinks(src.id, src.data, sourceLinks);
    src.updatedAt = now;
    this.write(src);

    movedRec.bookmarks = cleanBookmarks(movedBookmarks);
    movedRec.links = this.pruneLinks(movedRec.id, movedRec.data, movedLinks);
    movedRec.updatedAt = now;
    this.write(movedRec);

    return {
      ok: true,
      map: this.summary(movedRec),
      source: this.summary(src),
      changedMaps,
      nodeId: placeholderId,
      movedRootId: newRootId,
      movedNodeCount: movedIds.size,
      bookmarksMoved: movedBookmarks.length,
    };
  }

  /** 双向知识链接：source ↔ target 两边都写入出链（同图写同一记录，跨图分别写两份记录） */
  linkNodes(fromMapId, fromNodeId, toMapId, toNodeId) {
    const fail = (status, error) => ({ ok: false, status, error });
    const src = String(fromMapId || '');
    const sNode = String(fromNodeId || '');
    const dst = String(toMapId || '');
    const dNode = String(toNodeId || '');
    if (!src || !sNode || !dst || !dNode) return fail(400, '缺少源节点或目标节点');
    const from = this.maps.get(src);
    const to = this.maps.get(dst);
    if (!from) return fail(404, '源 Weave 不存在');
    if (!to) return fail(404, '目标 Weave 不存在');
    if (!findNode(from.data?.nodeData, sNode)) return fail(404, '源节点不存在');
    if (!findNode(to.data?.nodeData, dNode)) return fail(404, '目标节点不存在');
    if (src === dst && sNode === dNode) return fail(400, '不能把节点链接到它自己');
    const sourceKey = `${from.id}:${sNode}`;
    const targetKey = `${to.id}:${dNode}`;

    const addDir = (rec, nodeId, key) => {
      const clean = this.pruneLinks(rec.id, rec.data, rec.links || {});
      const arr = Array.isArray(clean[nodeId]) ? clean[nodeId] : [];
      const added = !arr.some((l) => l && l.to === key);
      if (added) {
        arr.push({ to: key });
        clean[nodeId] = arr;
        rec.links = clean;
        return true;
      }
      rec.links = clean;
      return false;
    };

    const now = new Date().toISOString();
    let forwardCreated = false;
    let reverseCreated = false;
    const changed = new Set();
    if (from.id === to.id) {
      // 同图：两条方向都在同一份 links 上，一起改完再写一次盘
      const clean = this.pruneLinks(from.id, from.data, from.links || {});
      const arrF = Array.isArray(clean[sNode]) ? clean[sNode] : [];
      const arrT = Array.isArray(clean[dNode]) ? clean[dNode] : [];
      forwardCreated = !arrF.some((l) => l && l.to === targetKey);
      reverseCreated = !arrT.some((l) => l && l.to === sourceKey);
      if (forwardCreated) { arrF.push({ to: targetKey }); clean[sNode] = arrF; }
      if (reverseCreated) { arrT.push({ to: sourceKey }); clean[dNode] = arrT; }
      from.links = clean;
      if (forwardCreated || reverseCreated) {
        from.updatedAt = now;
        this.write(from);
        changed.add(from);
      }
    } else {
      forwardCreated = addDir(from, sNode, targetKey);
      reverseCreated = addDir(to, dNode, sourceKey);
      if (forwardCreated) { from.updatedAt = now; this.write(from); changed.add(from); }
      if (reverseCreated) { to.updatedAt = now; this.write(to); changed.add(to); }
    }
    return {
      ok: true,
      created: forwardCreated || reverseCreated,
      createdForward: forwardCreated,
      createdReverse: reverseCreated,
      bidirectional: true,
      mapId: from.id,
      from: { mapId: from.id, nodeId: sNode },
      to: { mapId: to.id, nodeId: dNode },
      updatedAt: from.updatedAt,
      nodeCount: this._nodeCount(from),
      changedMaps: [...changed].map((rec) => ({
        id: rec.id,
        updatedAt: rec.updatedAt,
        nodeCount: this._nodeCount(rec),
      })),
    };
  }

  /** 移除一条知识链接（含它的双向条目，以及节点文字里对应的行内链接标记） */
  unlinkNodes(fromMapId, fromNodeId, toMapId, toNodeId) {
    const fail = (status, error) => ({ ok: false, status, error });
    const src = String(fromMapId || '');
    const sNode = String(fromNodeId || '');
    const dst = String(toMapId || '');
    const dNode = String(toNodeId || '');
    if (!src || !sNode || !dst || !dNode) return fail(400, '缺少源节点或目标节点');
    const from = this.maps.get(src);
    const to = this.maps.get(dst);
    if (!from) return fail(404, '源 Weave 不存在');
    if (!to) return fail(404, '目标 Weave 不存在');
    const fromNode = findNode(from.data?.nodeData, sNode);
    const toNode = findNode(to.data?.nodeData, dNode);
    if (!fromNode) return fail(404, '源节点不存在');
    if (!toNode) return fail(404, '目标节点不存在');
    if (src === dst && sNode === dNode) return fail(400, '不能把节点链接到它自己');

    const sourceKey = `${from.id}:${sNode}`;
    const targetKey = `${to.id}:${dNode}`;
    const stripRich = (node, href) => {
      if (!Array.isArray(node.rich)) return false;
      let hit = false;
      for (const r of node.rich) {
        if (r && typeof r === 'object' && r.l === href) {
          delete r.l;
          hit = true;
        }
      }
      if (hit && !node.rich.some((r) => r && (r.b || r.c || r.l))) delete node.rich;
      return hit;
    };
    const dropDir = (rec, nodeId, key) => {
      const arr = rec.links?.[nodeId];
      if (!Array.isArray(arr)) return false;
      const kept = arr.filter((l) => l?.to !== key);
      if (kept.length === arr.length) return false;
      if (kept.length) rec.links[nodeId] = kept;
      else delete rec.links[nodeId];
      return true;
    };

    const now = new Date().toISOString();
    const changed = new Set();
    let removed = false;
    if (from.id === to.id) {
      let hit = false;
      if (dropDir(from, sNode, targetKey)) hit = true;
      if (dropDir(from, dNode, sourceKey)) hit = true;
      if (stripRich(fromNode, `mindlink://${targetKey}`)) hit = true;
      if (stripRich(toNode, `mindlink://${sourceKey}`)) hit = true;
      removed = hit;
      if (hit) { from.updatedAt = now; this.write(from); changed.add(from); }
    } else {
      let hitFrom = false;
      if (dropDir(from, sNode, targetKey)) hitFrom = true;
      if (stripRich(fromNode, `mindlink://${targetKey}`)) hitFrom = true;
      if (hitFrom) { from.updatedAt = now; this.write(from); changed.add(from); }
      let hitTo = false;
      if (dropDir(to, dNode, sourceKey)) hitTo = true;
      if (stripRich(toNode, `mindlink://${sourceKey}`)) hitTo = true;
      if (hitTo) { to.updatedAt = now; this.write(to); changed.add(to); }
      removed = hitFrom || hitTo;
    }
    return {
      ok: true,
      removed,
      from: { mapId: from.id, nodeId: sNode },
      to: { mapId: to.id, nodeId: dNode },
      changedMaps: [...changed].map((rec) => ({
        id: rec.id,
        updatedAt: rec.updatedAt,
        nodeCount: this._nodeCount(rec),
      })),
    };
  }

  /** 清掉 rich 行内链接里指向已不存在的图/节点的链接标记（保留文字） */
  pruneRichLinks(mapId, data) {
    // 每个目标地图只建一次「节点 id 集合」：之前每条行内链接都整树 findNode，2 万节点 + 2 万链接 = 数亿次遍历（保存卡 10 秒）
    const idSets = new Map();
    const idsOf = (mid) => {
      if (idSets.has(mid)) return idSets.get(mid);
      const targetData = mid === mapId ? data : this.maps.get(mid)?.data;
      let set = null;
      if (targetData?.nodeData) {
        set = new Set();
        walkNodes(targetData.nodeData, (n) => set.add(String(n.id)));
      }
      idSets.set(mid, set);
      return set;
    };
    walkNodes(data.nodeData, (node) => {
      if (!Array.isArray(node.rich)) return;
      for (const r of node.rich) {
        if (typeof r.l !== 'string' || !r.l.startsWith('mindlink://')) continue;
        const to = r.l.slice('mindlink://'.length);
        const sep = to.indexOf(':');
        if (sep <= 0) {
          delete r.l;
          continue;
        }
        const targetMapId = to.slice(0, sep);
        const targetNodeId = to.slice(sep + 1);
        const ids = idsOf(targetMapId);
        if (!ids || !ids.has(String(targetNodeId))) delete r.l;
      }
    });
    return data;
  }

  stripRichLinksByPrefix(rec, prefix) {
    let changed = false;
    walkNodes(rec.data?.nodeData, (node) => {
      if (!Array.isArray(node.rich)) return;
      let nodeChanged = false;
      for (const r of node.rich) {
        if (typeof r.l === 'string' && r.l.startsWith(prefix)) {
          delete r.l;
          nodeChanged = true;
        }
      }
      if (!nodeChanged) return;
      changed = true;
      // 只重建真正被改动的节点（旧实现在闭包共享 changed，命中后其余节点也会被无谓地 map + filter 克隆一遍）
      if (node.rich.length) {
        node.rich = node.rich.map((r) => ({ ...r })).filter((r) => r.t);
      }
    });
    return changed;
  }

  _trashDirPath() {
    return path.join(this.dir, TRASH_DIR);
  }

  /** 把要删除的知识图谱移进回收站：图谱文件夹整个搬走（资源和地图文件一起）；旧平铺单文件也兼容 */
  _moveToTrash(rec) {
    const trashDir = this._trashDirPath();
    try {
      fs.mkdirSync(trashDir, { recursive: true });
      if (this._isFolderized(rec)) {
        const mapDir = this._mapDir(rec);
        const entry = Date.now() + '-' + path.basename(mapDir);
        const to = path.join(trashDir, entry);
        try {
          fs.renameSync(mapDir, to);
        } catch {
          fs.cpSync(mapDir, to, { recursive: true });
          fs.rmSync(mapDir, { recursive: true, force: true });
        }
        this._removeDirFromAssetIndex(mapDir);
        return entry;
      }
      const entry = Date.now() + '-' + path.basename(rec.fileName);
      const from = this._mapFile(rec);
      const to = path.join(trashDir, entry);
      try {
        fs.renameSync(from, to);
      } catch {
        fs.copyFileSync(from, to);
        fs.rmSync(from, { force: true });
      }
      return entry;
    } catch (err) {
      // 回收站不可写 / 移动失败：库内原文件保持不动，按服务端错误上报（500），避免被当成请求参数错误（400）
      throw Object.assign(new Error('移入回收站失败，文件未被删除：' + err.message), { status: 500 });
    }
  }

  /** 回收站只保留最近 TRASH_MAX 条，超出后清理最旧的 */
  _pruneTrash() {
    let entries;
    try { entries = fs.readdirSync(this._trashDirPath()); } catch { return; }
    const list = entries.filter((n) => !n.startsWith('.')).sort();
    if (list.length <= TRASH_MAX) return;
    for (const name of list.slice(0, list.length - TRASH_MAX)) {
      try { fs.rmSync(path.join(this._trashDirPath(), name), { recursive: true, force: true }); } catch { /* 清理失败不影响删除 */ }
    }
  }

  /** 回收站条目 → 里面的 .mind.json 文件与体积（文件夹条目找里面第一张图谱） */
  _trashEntryMapFile(full) {
    const stat = fs.statSync(full);
    if (stat.isDirectory()) {
      const names = fs.readdirSync(full).filter((n) => n.endsWith(MAP_EXT)).sort();
      if (!names.length) return null;
      const mapFile = path.join(full, names[0]);
      let size = 0;
      try { size = fs.statSync(mapFile).size; } catch { /* ignore */ }
      return { mapFile, size, kind: 'folder' };
    }
    if (stat.isFile() && full.endsWith(MAP_EXT)) return { mapFile: full, size: stat.size, kind: 'file' };
    return null;
  }

  /** 回收站列表（新 → 旧）；损坏的条目跳过 */
  listTrash() {
    const trashDir = this._trashDirPath();
    let names;
    try { names = fs.readdirSync(trashDir); } catch { return []; }
    const out = [];
    for (const entry of names) {
      if (entry.startsWith('.')) continue;
      const full = path.join(trashDir, entry);
      let info;
      try { info = this._trashEntryMapFile(full); } catch { continue; }
      if (!info) continue;
      let parsed;
      try { parsed = JSON.parse(fs.readFileSync(info.mapFile, 'utf8')); } catch { continue; }
      if (!parsed?.id || !parsed?.data?.nodeData) continue;
      const m = /^(\d+)-(.+)$/.exec(entry);
      const ts = m ? Number(m[1]) : 0;
      const folder = normalizeFolderPath(parsed.folder || '');
      const innerName = path.basename(info.mapFile);
      let shownName = m ? m[2] : entry;
      if (info.kind === 'folder') {
        const parentRel = physicalFolderRel(folder);
        shownName = (parentRel ? parentRel + '/' : '') + shownName + '/' + innerName;
      }
      let stat;
      try { stat = fs.statSync(full); } catch { stat = null; }
      out.push({
        entry,
        kind: info.kind,
        id: parsed.id,
        title: String(parsed.title || '未命名'),
        folder,
        nodeCount: countNodes(parsed.data.nodeData),
        size: info.size,
        deletedAt: new Date(Number.isFinite(ts) && ts > 0 ? ts : (stat?.mtimeMs || Date.now())).toISOString(),
        fileName: shownName,
      });
    }
    return out.sort((a, b) => String(b.deletedAt).localeCompare(String(a.deletedAt)));
  }

  /** 从回收站恢复一张知识图谱：移回库目录（按原分类路径）并重新加载；ID 冲突 / 条目损坏时给出明确错误 */
  restoreTrash(entryInput) {
    const entry = String(entryInput || '');
    // 只接受纯条目名（禁止路径穿越 / 隐藏文件）
    if (!entry || entry !== path.basename(entry) || /[\\/]/.test(entry) || entry.startsWith('.')) {
      throw Object.assign(new Error('无效的回收站条目'), { status: 400 });
    }
    const from = path.join(this._trashDirPath(), entry);
    let info;
    try { info = this._trashEntryMapFile(from); } catch { info = null; }
    if (!info) throw Object.assign(new Error('回收站条目不存在'), { status: 404 });
    let parsed;
    try { parsed = JSON.parse(fs.readFileSync(info.mapFile, 'utf8')); } catch { throw Object.assign(new Error('回收站文件已损坏，无法恢复'), { status: 400 }); }
    if (!parsed?.id || !parsed?.data?.nodeData) throw Object.assign(new Error('回收站文件内容不完整，无法恢复'), { status: 400 });
    if (this.maps.has(parsed.id)) throw Object.assign(new Error('库里已有同一张知识图谱（ID 相同），未重复恢复'), { status: 409 });
    const m = /^\d+-(.+)$/.exec(entry);
    const origBase = m ? m[1] : entry;
    const title = String(parsed.title || '未命名');
    const folder = normalizeFolderPath(parsed.folder || '');
    let targetRel = '';
    if (info.kind === 'folder') {
      const dirName = safeFsSegment(origBase.replace(/\.mind\.json$/i, '') || '图谱');
      const parentRel = physicalFolderRel(folder);
      const parentAbs = parentRel ? path.join(this.dir, ...parentRel.split('/')) : this.dir;
      let name = dirName;
      let i = 1;
      while (fs.existsSync(path.join(parentAbs, name))) name = dirName + '-' + (i++);
      const dirRel = parentRel ? parentRel + '/' + name : name;
      const targetAbs = path.join(this.dir, ...dirRel.split('/'));
      try {
        fs.mkdirSync(path.dirname(targetAbs), { recursive: true });
        try { fs.renameSync(from, targetAbs); } catch { fs.cpSync(from, targetAbs, { recursive: true }); fs.rmSync(from, { recursive: true, force: true }); }
      } catch (err) {
        throw Object.assign(new Error('恢复失败：' + (err?.message || err)), { status: 500 });
      }
      targetRel = dirRel + '/' + path.basename(info.mapFile);
    } else {
      targetRel = this._allocateNewMapFileName(title, parsed.id, folder);
      const targetAbs = path.join(this.dir, targetRel);
      fs.mkdirSync(path.dirname(targetAbs), { recursive: true });
      try { fs.renameSync(from, targetAbs); } catch { fs.copyFileSync(from, targetAbs); fs.rmSync(from, { force: true }); }
    }
    this.loadAll();
    const rec = this.maps.get(parsed.id);
    if (!rec) throw Object.assign(new Error('恢复后重新加载失败，文件已放回库目录：' + targetRel), { status: 500 });
    return { restored: true, map: this.summary(rec) };
  }

  delete(id) {
    const rec = this.maps.get(id);
    if (!rec) return false;
    // 软删除：先移进回收站（可在「文件 ▾ → 回收站」恢复），再清理内存索引与其它图的引用
    this._moveToTrash(rec);
    this._pruneTrash();
    this.maps.delete(id);
    this._removeOutFromIndex(id);
    this._linkVersion++;
    this._pairCache = null;
    this._searchCache.clear();
    this._invalidateSearchEntry(rec.fileName);
    if (this._cachedIndex) {
      delete this._cachedIndex.files[rec.fileName];
      this._scheduleIndexSave();
    }
    // 清掉其他图里指向它的链接（含节点行内链接标记）
    for (const m of this.maps.values()) {
      const linksChanged = this.removeLinksByPrefix(m, `${id}:`);
      const richChanged = this.stripRichLinksByPrefix(m, `mindlink://${id}:`);
      if (linksChanged || richChanged) {
        m.updatedAt = new Date().toISOString();
        this.write(m);
      }
    }
    return true;
  }

  removeLinksByPrefix(rec, prefix) {
    let changed = false;
    for (const [nodeId, arr] of Object.entries(rec.links || {})) {
      const kept = arr.filter((l) => !(typeof l?.to === 'string' && l.to.startsWith(prefix)));
      if (kept.length !== arr.length) {
        changed = true;
        if (kept.length) rec.links[nodeId] = kept;
        else delete rec.links[nodeId];
      }
    }
    return changed;
  }

  pruneLinks(mapId, data, rawLinks) {
    const ownIds = new Set();
    walkNodes(data.nodeData, (n) => ownIds.add(n.id));
    const out = {};
    if (!rawLinks || typeof rawLinks !== 'object') return out;
    // 目标图节点 id 集合在本图保存时按需建一次并复用（同一次保存里 1000 条链接不再对目标图做 1000 次整树 findNode）
    const idSets = new Map([[mapId, ownIds]]);
    const hasNode = (mid, nid) => {
      let set = idSets.get(mid);
      if (!set) {
        const targetMap = this.maps.get(mid);
        set = new Set();
        if (targetMap) walkNodes(targetMap.data?.nodeData, (n) => set.add(n.id));
        idSets.set(mid, set);
      }
      return set.has(nid);
    };
    for (const [sourceId, arr] of Object.entries(rawLinks)) {
      if (!ownIds.has(sourceId) || !Array.isArray(arr)) continue;
      const kept = [];
      for (const l of arr) {
        if (!l || typeof l !== 'object') continue;
        if (typeof l.url === 'string' && l.url) {
          const item = { url: l.url };
          if (l.label) item.label = String(l.label);
          kept.push(item);
          continue;
        }
        if (typeof l.to !== 'string') continue;
        const sep = l.to.indexOf(':');
        if (sep <= 0) continue;
        const targetMapId = l.to.slice(0, sep);
        const targetNodeId = l.to.slice(sep + 1);
        if (!targetMapId || !targetNodeId) continue;
        if (targetMapId === mapId) {
          if (!ownIds.has(targetNodeId)) continue;
        } else if (!this.maps.has(targetMapId) || !hasNode(targetMapId, targetNodeId)) continue;
        const item = { to: l.to };
        if (l.label) item.label = String(l.label);
        kept.push(item);
      }
      if (kept.length) out[sourceId] = kept;
    }
    return out;
  }

  /** 目标图保存后，清掉其他图里指向“已不存在的节点”的链接 */
  pruneIncoming(targetRec) {
    const valid = new Set();
    walkNodes(targetRec.data.nodeData, (n) => valid.add(n.id));
    for (const m of this.maps.values()) {
      if (m.id === targetRec.id) continue;
      let changed = false;
      for (const [sourceId, arr] of Object.entries(m.links || {})) {
        const kept = arr.filter((l) => {
          if (typeof l?.to !== 'string' || !l.to.startsWith(targetRec.id + ':')) return true;
          return valid.has(l.to.slice(targetRec.id.length + 1));
        });
        if (kept.length !== arr.length) {
          changed = true;
          if (kept.length) m.links[sourceId] = kept;
          else delete m.links[sourceId];
        }
      }
      if (changed) {
        m.updatedAt = new Date().toISOString();
        this.write(m);
      }
    }
  }

  resolveLinks(rec) {
    const out = {};
    // 目标地图建一次 id→节点 的 Map，避免每条链接都整树 findNode（大图 1000+ 链接时从 O(链接×节点) 降到 O(节点+链接)）
    const lookups = new Map();
    const lookup = (mapId) => {
      let hit = lookups.get(mapId);
      if (hit !== undefined) return hit;
      const targetMap = this.maps.get(mapId);
      if (!targetMap) { hit = null; } else {
        const byId = new Map();
        walkNodes(targetMap.data?.nodeData, (n) => { if (!byId.has(n.id)) byId.set(n.id, n); });
        hit = { map: targetMap, byId };
      }
      lookups.set(mapId, hit);
      return hit;
    };
    for (const [sourceId, arr] of Object.entries(rec.links || {})) {
      out[sourceId] = arr.map((l) => {
        if (l.url) return { type: 'url', url: l.url, label: l.label || l.url, exists: true };
        const sep = l.to.indexOf(':');
        const targetMapId = l.to.slice(0, sep);
        const targetNodeId = l.to.slice(sep + 1);
        const lk = lookup(targetMapId);
        const targetNode = lk ? lk.byId.get(targetNodeId) || null : null;
        return {
          type: 'node',
          to: l.to,
          mapId: targetMapId,
          nodeId: targetNodeId,
          mapTitle: lk?.map?.title || '',
          label: l.label || (targetNode ? targetNode.topic || '（空主题）' : '（已失效）'),
          exists: Boolean(targetNode),
        };
      });
    }
    return out;
  }

  // ---------------- 新版星空图谱数据（由粗到细，避免一次铺开整库） ----------------

  /** 文件级元信息 + 文件夹分组 */
  _graphMapMeta(m) {
    const info = graphFolderInfo(m.folder);
    const title = m.title || '（未命名文件）';
    return {
      id: m.id,
      title,
      topic: title,
      ...info,
      nodeCount: this._nodeCount(m),
      updatedAt: m.updatedAt || '',
    };
  }

  /** 跨文件链接：source 文件 → target 文件的链接条目数（读内存链接索引，不扫任何知识图谱内容） */
  _graphOutCounts(m) {
    const out = new Map();
    if (!m) return out;
    const idx = this._outIndex.get(m.id);
    if (!idx) return out;
    for (const [tid, cnt] of idx) if (this.maps.has(tid)) out.set(tid, cnt);
    return out;
  }

  /** 全库文件对权重（按链接索引缓存；任意文件 links 变化后自动重建） */
  _pairList() {
    if (this._pairCache && this._pairCache.version === this._linkVersion) return this._pairCache.list;
    const pairs = new Map();
    for (const [srcId, out] of this._outIndex) {
      if (!this.maps.has(srcId)) continue;
      for (const [tid, cnt] of out) {
        if (tid === srcId || !this.maps.has(tid)) continue;
        const a = srcId < tid ? srcId : tid;
        const b = srcId < tid ? tid : srcId;
        const key = `${a}\u0000${b}`;
        let p = pairs.get(key);
        if (!p) { p = { source: a, target: b, weight: 0, ab: 0, ba: 0 }; pairs.set(key, p); }
        if (srcId === a) p.ab += cnt; else p.ba += cnt;
        p.weight += cnt;
      }
    }
    const list = [...pairs.values()];
    this._pairCache = { version: this._linkVersion, list };
    return list;
  }

  /**
   * 全部文件 · 领域总览：只输出领域 / 文件元信息 + 文件对之间的链接权重。
   * 前端按 领域 → 子文件夹 → 文件 折叠展示，聚合边在前端按可见层现算；不铺开 24 万个神经元节点。
   */
  _graphDomains() {
    const records = [...this.maps.values()];
    const metas = records.map((m) => this._graphMapMeta(m));
    const cleanLinks = this._pairList();
    let crossEntries = 0;
    for (const p of cleanLinks) crossEntries += p.weight;
    const domains = new Map();
    for (const meta of metas) {
      let d = domains.get(meta.domain);
      if (!d) {
        d = { key: meta.domain, label: meta.domainLabel, title: meta.domain, fileCount: 0, nodeCount: 0 };
        domains.set(meta.domain, d);
      }
      d.fileCount++;
      d.nodeCount += meta.nodeCount;
    }
    const domList = [...domains.values()].sort((x, y) => (y.fileCount - x.fileCount) || x.key.localeCompare(y.key, 'zh'));
    domList.forEach((d, i) => { d.index = i; });
    return {
      scope: 'domains',
      domains: domList,
      maps: metas,
      links: cleanLinks,
      counts: {
        maps: metas.length,
        domains: domList.length,
        nodes: metas.reduce((s, x) => s + x.nodeCount, 0),
        neurons: metas.reduce((s, x) => s + x.nodeCount, 0),
        mapLinks: cleanLinks.length,
        knowledgeLinks: crossEntries,
        linkEntries: crossEntries,
        treeLinks: 0,
      },
      generatedAt: new Date().toISOString(),
    };
  }

  /**
   * 当前文件 · 关联网络：中心是当前文件，周围是跟它有双向跨文件知识链接的其他文件（按链接条数加权）。
   * 不再输出整棵内部树（大图几百上千个点只会糊成一团）；节点级对应关系走 graphPairs 按需读取。
   */
  _graphFileNetwork(mapId) {
    const m = this.maps.get(String(mapId || ''));
    if (!m) return null;
    const out = this._graphOutCounts(m);
    const inc = new Map();
    const inIdx = this._inIndex.get(m.id);
    if (inIdx) {
      for (const [otherId, cnt] of inIdx) {
        if (otherId !== m.id && cnt > 0 && this.maps.has(otherId)) inc.set(otherId, cnt);
      }
    }
    const center = this._graphMapMeta(m);
    center.outEntries = [...out.values()].reduce((s, n) => s + n, 0);
    center.inEntries = [...inc.values()].reduce((s, n) => s + n, 0);
    const ids = new Set([...out.keys(), ...inc.keys()]);
    const maps = [];
    const links = [];
    for (const id of ids) {
      const other = this.maps.get(id);
      if (!other) continue;
      const meta = this._graphMapMeta(other);
      const o = out.get(id) || 0;
      const i = inc.get(id) || 0;
      meta.out = o;
      meta.in = i;
      meta.weight = o + i;
      maps.push(meta);
      links.push({ source: m.id, target: id, weight: o + i, ab: o, ba: i });
    }
    maps.sort((x, y) => (y.weight - x.weight) || x.title.localeCompare(y.title, 'zh'));
    const linkEntries = maps.reduce((s, x) => s + x.weight, 0);
    return {
      scope: 'file',
      map: center,
      maps,
      links,
      counts: {
        related: maps.length,
        linkEntries,
        knowledgeLinks: linkEntries,
        neurons: center.nodeCount,
        treeLinks: 0,
      },
      generatedAt: new Date().toISOString(),
    };
  }

  /** 两个文件之间的节点级对应关系（用于右侧详情里看「哪些神经元连到哪些神经元」），按唯一对去重 */
  _graphPairs(aId, bId, limit = 8) {
    const a = this.maps.get(String(aId || ''));
    const b = this.maps.get(String(bId || ''));
    if (!a || !b || a.id === b.id) return null;
    const nLimit = Number.isFinite(Number(limit)) ? Math.max(1, Math.min(50, Math.trunc(Number(limit)))) : 8;
    const indexOf = (rec) => {
      const idx = new Map();
      const root = rec.data?.nodeData;
      if (!root) return idx;
      const walk = (n, section) => {
        idx.set(n.id, { topic: String(n.topic || '（空主题）'), section });
        for (const c of n.children || []) walk(c, section || String(c.topic || '（空主题）'));
      };
      walk(root, '');
      return idx;
    };
    const ia = indexOf(a);
    const ib = indexOf(b);
    const pairMap = new Map();
    const addPair = (aNodeId, bNodeId, dir) => {
      if (!aNodeId || !bNodeId) return;
      if (!ia.has(aNodeId) && !ib.has(bNodeId)) return;
      const key = `${aNodeId}\u0000${bNodeId}`;
      let p = pairMap.get(key);
      if (!p) {
        p = {
          a: { nodeId: aNodeId, topic: ia.get(aNodeId)?.topic || '（节点已不存在）', section: ia.get(aNodeId)?.section || '' },
          b: { nodeId: bNodeId, topic: ib.get(bNodeId)?.topic || '（节点已不存在）', section: ib.get(bNodeId)?.section || '' },
          count: 0,
          dirs: [],
        };
        pairMap.set(key, p);
      }
      p.count++;
      if (dir === 'b→a') p.dirBA = true; else p.dirAB = true;
    };
    let entries = 0;
    for (const [sid, arr] of Object.entries(a.links || {})) {
      if (!Array.isArray(arr)) continue;
      for (const l of arr) {
        if (typeof l?.to !== 'string') continue;
        const sep = l.to.indexOf(':');
        if (sep <= 0 || l.to.slice(0, sep) !== b.id) continue;
        entries++;
        addPair(sid, l.to.slice(sep + 1), 'a→b');
      }
    }
    for (const [sid, arr] of Object.entries(b.links || {})) {
      if (!Array.isArray(arr)) continue;
      for (const l of arr) {
        if (typeof l?.to !== 'string') continue;
        const sep = l.to.indexOf(':');
        if (sep <= 0 || l.to.slice(0, sep) !== a.id) continue;
        entries++;
        addPair(l.to.slice(sep + 1), sid, 'b→a');
      }
    }
    const all = [...pairMap.values()];
    return {
      a: { id: a.id, title: a.title || '（未命名文件）' },
      b: { id: b.id, title: b.title || '（未命名文件）' },
      total: all.length,
      entries,
      pairs: all.slice(0, nLimit).map((p) => ({
        a: p.a,
        b: p.b,
        count: p.count,
        ab: Boolean(p.dirAB),
        ba: Boolean(p.dirBA),
      })),
    };
  }

  graphPairs(aId, bId, limit = 8) {
    return this._graphPairs(aId, bId, limit);
  }

  /**
   * 节点元信息索引（按需建一次，供文件内部双链图谱解析源 / 目标节点）：
   * nodeId -> { id, topic, mark, section（所属一级分支）, path（父级路径）, refs（行内 mindlink:// 引用） }
   * 知识图谱的父子结构只在这里用于取"节点属于哪一段、上下文路径"，不会作为星空图谱的边返回。
   */
  _walkIndex(m) {
    const root = m?.data?.nodeData;
    if (!root) return null;
    const cached = this._walkCache.get(m.id);
    if (cached && cached.root === root) return cached.idx;
    const idx = new Map();
    const walk = (n, depth, section, parents, suppressed) => {
      const id = String(n.id);
      const topic = String(n.topic || '（空主题）');
      const mark = depth > 0 && typeof n.mark === 'string' ? n.mark.trim().slice(0, 60) : '';
      const refs = [];
      if (Array.isArray(n.rich)) {
        for (const r of n.rich) {
          if (typeof r?.l !== 'string' || !r.l.startsWith('mindlink://')) continue;
          const raw = r.l.slice('mindlink://'.length);
          const sep = raw.indexOf(':');
          if (sep > 0) refs.push({ tid: raw.slice(0, sep), nodeId: raw.slice(sep + 1) });
        }
      }
      idx.set(id, {
        id,
        topic,
        mark,
        suppressed: Boolean(suppressed), // 位于某个标记节点的子树里：星空图谱默认把它折叠掉（最终节点不展开）
        section: section || '',
        path: parents.length ? parents.slice(-6).join(' › ') : '',
        refs,
      });
      const kids = Array.isArray(n.children) ? n.children : [];
      const childSuppressed = Boolean(suppressed || mark);
      for (const k of kids) {
        // 一级分支 = 根的直接子节点：整支共用它的主题作为分组；根自身不属于任何分支
        const nextSection = depth === 0 ? String(k.topic || '（空主题）') : section;
        walk(k, depth + 1, nextSection, parents.length < 8 ? [...parents, topic] : parents, childSuppressed);
      }
    };
    walk(root, 0, '', [], false);
    this._walkCache.set(m.id, { root, idx });
    if (this._walkCache.size > 160) this._walkCache.delete(this._walkCache.keys().next().value);
    return idx;
  }

  /**
   * 当前文件 · 双链图谱（只表达跳转双链，不画 XMind 父子关系）：
   * - 节点：参与双链的本文件节点 + 被链接到的其他文件节点（外部节点）
   * - 边：显式节点链接（本文件出链 + 指向本文件的入链）+ 行内 mindlink:// 链接；同向 / 双向 / 行内标记
   * - 知识图谱父子层级只用于给节点标"所属分支 / 上下文路径"，不输出 children、不产生任何父子边（treeLinks 恒为 0）
   * - 大文件限制节点 / 边数量（优先保留双链密集部分），counts.totalNodes / totalLinks 给出全量并标记 truncated
   */
  _graphOutline(mapId, includeNodeId = '', expandMarks = false) {
    const m = this.maps.get(String(mapId || ''));
    if (!m) return null;
    const localIdx = this._walkIndex(m);
    if (!localIdx || !localIdx.size) return null;
    let totalLocal = 0;
    let markedTotal = 0;
    for (const info of localIdx.values()) {
      totalLocal++;
      if (info.mark) markedTotal++;
    }
    const nodes = new Map(); // key -> node（key: 本文件 m:<nodeId>；外部 x:<mapId>:<nodeId>）
    const pairs = new Map(); // "a\u0000b"（a<b）-> { a, b, ab, ba, inline, cnt }
    let entries = 0;
    // 标记节点 = 星空图谱的最终节点：默认不展开（它自己不出边，子树里的节点也不展开）；
    // 传入 expandMarks=true 时恢复完整双链。指向标记节点本身的链接仍然保留，作为终点。
    const allowedSource = (info) => Boolean(info) && (expandMarks || (!info.suppressed && !info.mark));
    const allowedTarget = (info) => Boolean(info) && (expandMarks || !info.suppressed);

    const addLocal = (nodeId) => {
      const info = localIdx.get(String(nodeId));
      if (!info) return null;
      const key = 'm:' + info.id;
      let n = nodes.get(key);
      if (!n) {
        n = {
          key, nodeId: info.id, mapId: m.id, mapTitle: m.title || '',
          external: false, topic: info.topic, mark: info.mark, terminal: Boolean(info.mark),
          section: info.section, path: info.path, out: 0, in: 0, degree: 0,
        };
        nodes.set(key, n);
      }
      return n;
    };
    const addExternal = (tid, nodeId) => {
      const tm = this.maps.get(String(tid || ''));
      if (!tm) return null;
      const idx = this._walkIndex(tm);
      const info = idx?.get(String(nodeId));
      if (!info) return null;
      if (!allowedTarget(info)) return null;
      const key = 'x:' + tm.id + ':' + info.id;
      let n = nodes.get(key);
      if (!n) {
        n = {
          key, nodeId: info.id, mapId: tm.id, mapTitle: tm.title || '',
          external: true, topic: info.topic, mark: info.mark, terminal: Boolean(info.mark),
          section: info.section, path: info.path, out: 0, in: 0, degree: 0,
        };
        nodes.set(key, n);
      }
      return n;
    };
    const addPair = (src, dst, inline) => {
      if (!src || !dst || src.key === dst.key) return;
      const a = src.key < dst.key ? src.key : dst.key;
      const b = src.key < dst.key ? dst.key : src.key;
      const key = a + '\u0000' + b;
      let p = pairs.get(key);
      if (!p) { p = { a, b, ab: false, ba: false, inline: false, cnt: 0 }; pairs.set(key, p); }
      if (src.key < dst.key) p.ab = true; else p.ba = true;
      if (inline) p.inline = true;
      p.cnt++;
    };

    // 0) 标记节点（最终节点）总是纳入双链图谱，即使它没有任何链接；默认不展开它的子树
    for (const info of localIdx.values()) {
      if (info.mark && (expandMarks || !info.suppressed)) addLocal(info.id);
    }

    // 1) 本文件节点级链接（可指向本文件，也可指向其他文件）；标记节点 / 折叠子树不出边、也不展开子树里的节点
    for (const [sid, arr] of Object.entries(m.links || {})) {
      if (!Array.isArray(arr)) continue;
      const srcId = String(sid);
      const srcInfo = localIdx.get(srcId);
      if (!allowedSource(srcInfo)) continue;
      for (const l of arr) {
        if (typeof l?.to !== 'string') continue;
        const sep = l.to.indexOf(':');
        if (sep <= 0) continue;
        const tid = l.to.slice(0, sep);
        const tnode = l.to.slice(sep + 1);
        if (!tid || !tnode) continue;
        let dst = null;
        if (tid === m.id) {
          if (!allowedTarget(localIdx.get(tnode))) continue;
          dst = addLocal(tnode);
        } else {
          dst = addExternal(tid, tnode);
        }
        if (!dst) continue;
        const src = addLocal(srcId);
        if (!src) continue;
        entries++;
        addPair(src, dst, false);
      }
    }
    // 2) 本文件行内 mindlink:// 链接（本文件或其他文件节点）
    for (const info of localIdx.values()) {
      if (!allowedSource(info)) continue;
      for (const ref of info.refs) {
        let dst = null;
        if (ref.tid === m.id) {
          if (!allowedTarget(localIdx.get(ref.nodeId))) continue;
          dst = addLocal(ref.nodeId);
        } else {
          dst = addExternal(ref.tid, ref.nodeId);
        }
        if (!dst) continue;
        const src = addLocal(info.id);
        if (!src) continue;
        entries++;
        addPair(src, dst, true);
      }
    }
    // 3) 入链：其他文件显式链接指向本文件节点（来自链接索引，不扫全库）
    const inMap = this._inIndex.get(m.id);
    if (inMap) {
      for (const srcMapId of inMap.keys()) {
        if (srcMapId === m.id) continue;
        const sm = this.maps.get(srcMapId);
        if (!sm) continue;
        const sidx = this._walkIndex(sm);
        if (!sidx) continue;
        for (const [sid, arr] of Object.entries(sm.links || {})) {
          if (!Array.isArray(arr)) continue;
          const srcId = String(sid);
          if (!allowedSource(sidx.get(srcId))) continue;
          for (const l of arr) {
            if (typeof l?.to !== 'string') continue;
            const sep = l.to.indexOf(':');
            if (sep <= 0 || l.to.slice(0, sep) !== m.id) continue;
            const tnode = l.to.slice(sep + 1);
            if (!allowedTarget(localIdx.get(tnode))) continue;
            const dst = addLocal(tnode);
            if (!dst) continue;
            const src = addExternal(srcMapId, srcId);
            if (!src) continue;
            entries++;
            addPair(src, dst, false);
          }
        }
      }
    }

    // 定向直达：URL 指定的节点即使没有任何双链，也纳入作为孤立节点显示
    if (includeNodeId) addLocal(includeNodeId);

    const allNodes = [...nodes.values()];
    const allPairs = [...pairs.values()];
    for (const p of allPairs) {
      const a = nodes.get(p.a);
      const b = nodes.get(p.b);
      if (p.ab) { a.out++; b.in++; }
      if (p.ba) { b.out++; a.in++; }
    }
    for (const n of allNodes) n.degree = n.out + n.in;

    // 大图保护：以双链对为单位挑选（双向优先、条数多优先、端点度之和高优先），再取边两端节点；
    // 保证不会出现「节点被截断后所有边的另一端都被截掉」导致空图
    const MAX_NODES = 420;
    const MAX_LINKS = 800;
    let truncated = false;
    let keptPairs = allPairs;
    if (allPairs.length > MAX_LINKS || allNodes.length > MAX_NODES) {
      const ranked = [...allPairs].sort((x, y) => {
        const xb = x.ab && x.ba ? 1 : 0;
        const yb = y.ab && y.ba ? 1 : 0;
        if (xb !== yb) return yb - xb;
        if (x.cnt !== y.cnt) return y.cnt - x.cnt;
        const xd = (nodes.get(x.a).degree || 0) + (nodes.get(x.b).degree || 0);
        const yd = (nodes.get(y.a).degree || 0) + (nodes.get(y.b).degree || 0);
        if (xd !== yd) return yd - xd;
        return x.a.localeCompare(y.a, 'zh') || x.b.localeCompare(y.b, 'zh');
      });
      keptPairs = [];
      const picked = new Set();
      for (const p of ranked) {
        if (keptPairs.length >= MAX_LINKS) { truncated = true; break; }
        const add = (picked.has(p.a) ? 0 : 1) + (picked.has(p.b) ? 0 : 1);
        if (picked.size + add > MAX_NODES) { truncated = true; continue; }
        picked.add(p.a);
        picked.add(p.b);
        keptPairs.push(p);
      }
    }
    const used = new Set();
    for (const p of keptPairs) { used.add(p.a); used.add(p.b); }
    // 标记节点（最终节点）即使没有任何双链也保留显示，作为星空图谱里的终点 / 孤立节点
    let keptNodes = allNodes.filter((n) => used.has(n.key) || n.terminal);
    if (includeNodeId) {
      const fk = 'm:' + String(includeNodeId);
      const fn = nodes.get(fk);
      if (fn && !keptNodes.some((n) => n.key === fk)) keptNodes.push(fn); // 大图截断也保住直达节点
    }
    for (const n of keptNodes) { n.out = 0; n.in = 0; }
    for (const p of keptPairs) {
      const a = nodes.get(p.a);
      const b = nodes.get(p.b);
      if (p.ab) { a.out++; b.in++; }
      if (p.ba) { b.out++; a.in++; }
    }
    for (const n of keptNodes) n.degree = n.out + n.in;
    keptNodes.sort((x, y) => (Number(x.external) - Number(y.external))
      || (y.degree - x.degree)
      || x.topic.localeCompare(y.topic, 'zh')
      || x.key.localeCompare(y.key));

    const links = keptPairs.map((p) => {
      const a = nodes.get(p.a);
      const b = nodes.get(p.b);
      const bidir = p.ab && p.ba;
      return {
        source: bidir ? p.a : (p.ab ? p.a : p.b),
        target: bidir ? p.b : (p.ab ? p.b : p.a),
        count: p.cnt,
        bidirectional: Boolean(bidir),
        inline: Boolean(p.inline),
        cross: a.external !== b.external,
      };
    });
    const localKept = keptNodes.filter((n) => !n.external).length;
    return {
      scope: 'outline',
      map: this._graphMapMeta(m),
      expandMarks: Boolean(expandMarks),
      nodes: keptNodes,
      links,
      counts: {
        neurons: totalLocal,
        marked: markedTotal,
        terminalNodes: keptNodes.filter((n) => n.terminal && !n.external).length,
        expandMarks: Boolean(expandMarks),
        linkedNodes: keptNodes.length,
        localNodes: localKept,
        externalNodes: keptNodes.length - localKept,
        links: links.length,
        internalLinks: links.filter((l) => !l.cross).length,
        crossLinks: links.filter((l) => l.cross).length,
        bidirectionalLinks: links.filter((l) => l.bidirectional).length,
        inlineLinks: links.filter((l) => l.inline).length,
        linkEntries: entries,
        totalNodes: allNodes.length,
        totalLinks: allPairs.length,
        truncated,
        treeLinks: 0,
      },
      generatedAt: new Date().toISOString(),
    };
  }

  /** 全库知识网络：所有 Weave 的节点（按 `图ID:节点ID` 唯一键）+ 层级边 + 显式知识链接边 */
  // 单张知识图谱的局部星空图谱：只包含该文件，从根节点向下最多 depth 层（默认 6），避免大库整图把前端卡死
  _graphSingleMap(mapId, depth = 6) {
    const m = this.maps.get(String(mapId || ''));
    if (!m) return null;
    const nDepth = Number(depth);
    const maxDepth = Number.isFinite(nDepth) ? Math.max(0, Math.min(12, Math.trunc(nDepth))) : 6;
    const nodes = [];
    const edges = [];
    const nodeByKey = new Map();
    const externalUrls = [];
    const totalNodes = countNodes(m.data?.nodeData);
    const makeItem = (n, d) => {
      const key = `${m.id}:${n.id}`;
      const tags = Array.isArray(n.tags)
        ? n.tags.map((t) => (typeof t === 'string' ? t : t?.text || '')).filter(Boolean).slice(0, 12)
        : [];
      const item = {
        id: key,
        mapId: m.id,
        nodeId: n.id,
        mapTitle: m.title,
        topic: String(n.topic || '（空主题）'),
        degree: 0,
        depth: d,
      };
      if (n.note) item.note = String(n.note).slice(0, 600);
      if (tags.length) item.tags = tags;
      if (n.image?.url) item.image = n.image.url;
      if (Array.isArray(n.media) && n.media.length) item.mediaCount = n.media.length;
      return item;
    };
    const walk = (n, parentKey, d) => {
      if (!n || typeof n !== 'object' || d > maxDepth) return;
      const key = `${m.id}:${n.id}`;
      if (nodeByKey.has(key)) return;
      const item = makeItem(n, d);
      nodes.push(item);
      nodeByKey.set(key, item);
      if (parentKey) edges.push({ source: parentKey, target: key, kind: 'tree' });
      if (Array.isArray(n.children)) for (const c of n.children) walk(c, key, d + 1);
    };
    if (m.data?.nodeData) walk(m.data.nodeData, null, 0);

    const linkByPair = new Map();
    const addLink = (sourceKey, targetKey) => {
      if (!sourceKey || !targetKey || sourceKey === targetKey) return;
      if (!nodeByKey.has(sourceKey) || !nodeByKey.has(targetKey)) return;
      const pair = sourceKey < targetKey ? `${sourceKey}\u0000${targetKey}` : `${targetKey}\u0000${sourceKey}`;
      const existing = linkByPair.get(pair);
      if (existing) {
        if (!(existing.source === sourceKey && existing.target === targetKey)) existing.bidirectional = true;
        return;
      }
      const edge = { source: sourceKey, target: targetKey, kind: 'link', bidirectional: false };
      linkByPair.set(pair, edge);
      edges.push(edge);
    };
    for (const [sourceId, arr] of Object.entries(m.links || {})) {
      if (!Array.isArray(arr)) continue;
      const sourceKey = `${m.id}:${sourceId}`;
      if (!nodeByKey.has(sourceKey)) continue;
      for (const l of arr) {
        if (!l || typeof l !== 'object') continue;
        if (typeof l.url === 'string' && l.url) externalUrls.push(l.url);
        if (typeof l.to === 'string') addLink(sourceKey, l.to);
      }
    }
    // 行内 mindlink:// 链接：两端都在当前局部图内才显示
    walkNodes(m.data?.nodeData, (n) => {
      if (!Array.isArray(n.rich)) return;
      const sourceKey = `${m.id}:${n.id}`;
      if (!nodeByKey.has(sourceKey)) return;
      for (const r of n.rich) {
        if (typeof r?.l === 'string' && r.l.startsWith('mindlink://')) addLink(sourceKey, r.l.slice('mindlink://'.length));
      }
    });
    for (const e of edges) {
      const s = nodeByKey.get(e.source);
      const t = nodeByKey.get(e.target);
      if (s) s.degree++;
      if (t) t.degree++;
    }
    return {
      scope: 'map',
      mapId: m.id,
      depth: maxDepth,
      totalNodes,
      truncated: nodes.length < totalNodes,
      maps: [{ id: m.id, title: m.title, folder: m.folder || '', nodeCount: totalNodes, updatedAt: m.updatedAt }],
      nodes,
      links: edges,
      externalUrls: externalUrls.length,
      counts: {
        neurons: nodes.length,
        totalNodes,
        knowledgeLinks: edges.filter((e) => e.kind === 'link').length,
        treeLinks: edges.filter((e) => e.kind === 'tree').length,
        depth: maxDepth,
      },
      generatedAt: new Date().toISOString(),
    };
  }

  // 文件级“星图”：每个 Weave 文件缩成一个节点，只显示不同文件之间的知识链接
  _graphMapStars() {
    const maps = [];
    const nodes = [];
    const byId = new Map();
    const records = [...this.maps.values()]
      .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')) || String(a.id).localeCompare(String(b.id)));
    for (const m of records) {
      const meta = { id: m.id, title: m.title, folder: m.folder || '', nodeCount: this._nodeCount(m), updatedAt: m.updatedAt };
      maps.push(meta);
      const item = {
        id: `map:${m.id}`,
        mapId: m.id,
        nodeId: null,
        mapTitle: m.title,
        topic: m.title || '（未命名文件）',
        folder: meta.folder,
        nodeCount: meta.nodeCount,
        kind: 'map',
        degree: 0,
      };
      nodes.push(item);
      byId.set(m.id, item);
    }
    const links = this._pairList().map((p) => ({ source: `map:${p.source}`, target: `map:${p.target}`, kind: 'link', weight: p.weight }));
    for (const e of links) {
      const s = byId.get(e.source.slice(4));
      const t = byId.get(e.target.slice(4));
      if (s) s.degree++;
      if (t) t.degree++;
    }
    return {
      scope: 'maps',
      maps,
      nodes,
      links,
      counts: {
        maps: nodes.length,
        neurons: maps.reduce((sum, m) => sum + (m.nodeCount || 0), 0),
        knowledgeLinks: links.reduce((sum, e) => sum + (e.weight || 0), 0),
        mapLinks: links.length,
        treeLinks: 0,
      },
      generatedAt: new Date().toISOString(),
    };
  }

  graph(options = {}) {
    if (options && typeof options === 'object') {
      if (options.scope === 'domains') return this._graphDomains();
      if (options.scope === 'file') return this._graphFileNetwork(options.mapId);
      if (options.scope === 'outline') return this._graphOutline(options.mapId, options.node || '', Boolean(options.expandMarks));
      if (options.scope === 'maps') return this._graphMapStars();
      if (options.scope === 'map' || options.mapId) return this._graphSingleMap(options.mapId, options.depth ?? 6);
    }
    const maps = [];
    const nodes = [];
    const edges = [];
    const nodeByKey = new Map();
    const edgeSeen = new Set();
    const linkByPair = new Map(); // 知识链接无向配对：双向条目合并为一条边并标记 bidirectional
    const addEdge = (source, target, kind) => {
      if (!source || !target || source === target) return;
      if (!nodeByKey.has(source) || !nodeByKey.has(target)) return;
      if (kind === 'link') {
        const pair = source < target ? `${source}\u0000${target}` : `${target}\u0000${source}`;
        const existing = linkByPair.get(pair);
        if (existing) {
          if (!(existing.source === source && existing.target === target)) existing.bidirectional = true;
          return;
        }
        const edge = { source, target, kind, bidirectional: false };
        linkByPair.set(pair, edge);
        edges.push(edge);
        return;
      }
      const key = `${kind}|${source}|${target}`;
      if (edgeSeen.has(key)) return;
      edgeSeen.add(key);
      edges.push({ source, target, kind });
    };
    // 稳定顺序（创建时间），前端按这个顺序给不同 Weave 分配颜色
    const records = [...this.maps.values()]
      .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')) || String(a.id).localeCompare(String(b.id)));
    for (const m of records) {
      maps.push({
        id: m.id,
        title: m.title,
        nodeCount: this._nodeCount(m),
        updatedAt: m.updatedAt,
      });
      const walk = (n, parentKey) => {
        if (!n || typeof n !== 'object') return;
        const key = `${m.id}:${n.id}`;
        if (nodeByKey.has(key)) return;
        const tags = Array.isArray(n.tags)
          ? n.tags.map((t) => (typeof t === 'string' ? t : t?.text || '')).filter(Boolean).slice(0, 12)
          : [];
        const item = {
          id: key,
          mapId: m.id,
          nodeId: n.id,
          mapTitle: m.title,
          topic: String(n.topic || '（空主题）'),
          degree: 0,
        };
        if (n.note) item.note = String(n.note).slice(0, 600);
        if (tags.length) item.tags = tags;
        if (n.image?.url) item.image = n.image.url;
        if (Array.isArray(n.media) && n.media.length) item.mediaCount = n.media.length;
        nodes.push(item);
        nodeByKey.set(key, item);
        if (parentKey) addEdge(parentKey, key, 'tree');
        if (Array.isArray(n.children)) for (const c of n.children) walk(c, key);
      };
      if (m.data?.nodeData) walk(m.data.nodeData, null);
    }
    // 显式链接（节点链接面板 + 行内链接都记在 links 里）；行内链接若没登记到 links 也兜底扫描
    const addTargetLink = (mapId, sourceId, to) => {
      if (typeof to !== 'string') return;
      const sep = to.indexOf(':');
      if (sep <= 0) return;
      const sourceKey = `${mapId}:${sourceId}`;
      const targetKey = to;
      if (!nodeByKey.has(sourceKey) || !nodeByKey.has(targetKey)) return;
      if (sourceKey === targetKey) return;
      addEdge(sourceKey, targetKey, 'link');
    };
    let externalUrls = 0;
    for (const m of records) {
      for (const [sourceId, arr] of Object.entries(m.links || {})) {
        if (!Array.isArray(arr)) continue;
        for (const l of arr) {
          if (!l || typeof l !== 'object') continue;
          if (typeof l.url === 'string' && l.url) externalUrls++;
          if (typeof l.to === 'string') addTargetLink(m.id, sourceId, l.to);
        }
      }
      walkNodes(m.data?.nodeData, (n) => {
        if (!Array.isArray(n.rich)) return;
        for (const r of n.rich) {
          if (typeof r?.l === 'string' && r.l.startsWith('mindlink://')) {
            addTargetLink(m.id, n.id, r.l.slice('mindlink://'.length));
          }
        }
      });
    }
    for (const e of edges) {
      const s = nodeByKey.get(e.source);
      const t = nodeByKey.get(e.target);
      if (s) s.degree++;
      if (t) t.degree++;
    }
    return {
      maps,
      nodes,
      links: edges,
      externalUrls,
      counts: {
        neurons: nodes.length,
        knowledgeLinks: edges.filter((e) => e.kind === 'link').length,
        treeLinks: edges.filter((e) => e.kind === 'tree').length,
      },
      generatedAt: new Date().toISOString(),
    };
  }

  backlinks(mapId, nodeId) {
    const target = `${mapId}:${nodeId}`;
    const out = [];
    const srcIds = new Set([mapId]);
    const idx = this._inIndex.get(mapId);
    if (idx) for (const id of idx.keys()) srcIds.add(id);
    for (const srcMapId of srcIds) {
      const m = this.maps.get(srcMapId);
      if (!m) continue;
      for (const [sourceId, arr] of Object.entries(m.links || {})) {
        if (!Array.isArray(arr) || !arr.some((l) => l?.to === target)) continue;
        const sourceNode = findNode(m.data?.nodeData, sourceId);
        if (!sourceNode) continue;
        out.push({
          mapId: m.id,
          mapTitle: m.title,
          nodeId: sourceId,
          topic: sourceNode.topic || '（空主题）',
        });
      }
    }
    return out;
  }

  _scopeFieldTexts(row) {
    return {
      topic: String(row[1] || '').toLowerCase(),
      note: String(row[3] || '').toLowerCase(),
      tags: (Array.isArray(row[4]) ? row[4] : []).join(' ').toLowerCase(),
      aliases: (Array.isArray(row[5]) ? row[5] : []).join(' ').toLowerCase(),
      folder: String(row[6] || '').toLowerCase(),
      link: String(row[8] || '').toLowerCase(),
    };
  }

  /** 按所选范围拼出这一行的检索文本（scopes=null 表示全部范围，直接用索引第 3 列合并文本） */
  _rowScopeText(row, scopes) {
    if (!scopes) return row[2] || '';
    const parts = [];
    if (scopes.has('topic')) parts.push(String(row[1] || ''));
    if (scopes.has('note')) parts.push(String(row[3] || ''));
    if (scopes.has('tags')) parts.push((Array.isArray(row[4]) ? row[4] : []).join(' '));
    if (scopes.has('aliases')) parts.push((Array.isArray(row[5]) ? row[5] : []).join(' '));
    if (scopes.has('folder')) parts.push(String(row[6] || ''));
    if (scopes.has('link')) parts.push(String(row[8] || ''));
    return parts.join('\n').toLowerCase();
  }

  /** 命中字段归类（标题 / 备注 / 标签 / 别名 / 文件夹 / 网页链接 / 图谱范围）；全部范围时保持旧逻辑口径 */
  _searchFieldFor(row, terms, scopes, matchTerm = null) {
    const allow = (f) => !scopes || scopes.has(f);
    const f = this._scopeFieldTexts(row);
    if (allow('topic') && terms.some((t) => f.topic.includes(t))) return 'topic';
    if (!scopes) {
      const base = `${row[3] || ''}\n${(row[4] || []).join(' ')}\n${(row[5] || []).join(' ')}`.toLowerCase();
      const hitAll = (s) => terms.every((t) => s.includes(t) || (matchTerm && matchTerm(s, t)));
      if (hitAll(base)) {
        // 全部范围也细分命中来源，界面徽标才不会把「标签 / 别名命中」误显示成「备注命中」
        if (f.note && hitAll(f.note)) return 'note';
        if (f.tags && terms.some((t) => f.tags.includes(t))) return 'tag';
        if (f.aliases && terms.some((t) => f.aliases.includes(t))) return 'alias';
        return 'note';
      }
      if (String(row[6] || '') && terms.some((t) => f.folder.includes(t))) return 'folder';
      if (String(row[8] || '') && terms.some((t) => f.link.includes(t))) return 'link';
      return 'note';
    }
    const baseParts = [];
    if (allow('note')) baseParts.push(f.note);
    if (allow('tags')) baseParts.push(f.tags);
    if (allow('aliases')) baseParts.push(f.aliases);
    const base = baseParts.join('\n');
    if (base && terms.every((t) => base.includes(t) || (matchTerm && matchTerm(base, t)))) {
      if (allow('tags') && terms.some((t) => f.tags.includes(t))) return 'tag';
      if (allow('aliases') && terms.some((t) => f.aliases.includes(t))) return 'alias';
      return allow('note') ? 'note' : (allow('tags') ? 'tag' : 'alias');
    }
    if (allow('folder') && f.folder && terms.some((t) => f.folder.includes(t))) return 'folder';
    if (allow('link') && f.link && terms.some((t) => f.link.includes(t))) return 'link';
    if (allow('tags') && f.tags && terms.some((t) => f.tags.includes(t))) return 'tag';
    if (allow('aliases') && f.aliases && terms.some((t) => f.aliases.includes(t))) return 'alias';
    if (allow('note') && f.note) return 'note';
    if (allow('map')) return 'map';
    return allow('topic') ? 'topic' : (allow('note') ? 'note' : 'topic');
  }

  _searchByTerms(terms, { loose = false, folderSink = null, linkSink = null, scopes = null, mapFilter = null } = {}) {
    // 宽松匹配（仅在精确搜索完全无结果时使用）：中文长词允许“按顺序包含每个字”，
    // 例：「插入骨骼」能找到「在两个骨骼中间增加一个插入的骨骼」（插入 … 骨骼，中间隔了“的”）。
    const cjkOrderedMatch = (haystack, term) => {
      const chars = (term.match(/[\u4e00-\u9fff]/g) || []);
      if (chars.length < 3) return false;
      let from = 0;
      for (const ch of chars) {
        const idx = haystack.indexOf(ch, from);
        if (idx < 0) return false;
        from = idx + 1;
      }
      return true;
    };
    const termHit = (haystack, term) => haystack.includes(term) || (loose && cjkOrderedMatch(haystack, term));
    // 只保留最好的前 SEARCH_HIT_LIMIT 条：不再把几万条命中全部建对象 / 全量排序；摘要也只给最终入选的 100 条算
    const rank = (a, b) => {
      if (a.field !== b.field) return a.field === 'topic' ? -1 : 1;
      if (a.topic.length !== b.topic.length) return a.topic.length - b.topic.length;
      return a.mapTitle.localeCompare(b.mapTitle, 'zh-CN');
    };
    const better = (a, b) => {
      const c = rank(a, b);
      return c !== 0 ? c < 0 : a.seq < b.seq;
    };
    const heap = []; // 堆顶 = 当前最差的一条
    const siftUp = (i) => {
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (!better(heap[p], heap[i])) break;
        [heap[p], heap[i]] = [heap[i], heap[p]];
        i = p;
      }
    };
    const siftDown = (i) => {
      const n = heap.length;
      for (;;) {
        let w = i;
        const l = i * 2 + 1;
        const r = l + 1;
        if (l < n && better(heap[w], heap[l])) w = l;
        if (r < n && better(heap[w], heap[r])) w = r;
        if (w === i) break;
        [heap[i], heap[w]] = [heap[w], heap[i]];
        i = w;
      }
    };
    let seq = 0;
    const offer = (hit) => {
      if (heap.length < SEARCH_HIT_LIMIT) {
        heap.push(hit);
        siftUp(heap.length - 1);
      } else if (better(hit, heap[0])) {
        heap[0] = hit;
        siftDown(0);
      }
    };
    this._ensureSearchIndex();
    const mapScope = !scopes || scopes.has('map');
    for (const m of this.maps.values()) {
      if (mapFilter && !mapFilter.has(m.id)) continue;
      // 地图标题 / 文件夹也作为检索上下文（仅勾选了「图谱名 / 分类」范围时生效）：搜「Maya 吸附」时能命中 Maya 专题里的相关节点
      const mapContext = mapScope ? `${m.title || ''}\n${m.folder || ''}`.toLowerCase() : '';
      const ctxHit = terms.map((t) => mapScope && termHit(mapContext, t));
      const allByCtx = mapScope && ctxHit.every(Boolean);
      const rows = this._searchIdx.files[m.fileName]?.nodes;
      if (!Array.isArray(rows) || !rows.length) continue;
      for (const row of rows) {
        // 范围子集：只拼选中的字段；全部范围直接用索引里建好的合并文本（大图 2 万行时省去逐行拼串）
        const hay = scopes ? this._rowScopeText(row, scopes) : (row[2] || '');
        if (!allByCtx) {
          let ok = true;
          for (let i = 0; i < terms.length; i++) {
            if (ctxHit[i]) continue;
            if (!termHit(hay, terms[i])) { ok = false; break; }
          }
          if (!ok) continue;
        }
        const topic = row[1] || '（空主题）';
        const topicHit = (!scopes || scopes.has('topic')) && terms.some((t) => row[1].toLowerCase().includes(t));
        let field;
        if (topicHit) field = 'topic';
        else if (scopes && allByCtx && !terms.some((t) => hay.includes(t) || (loose && cjkOrderedMatch(hay, t)))) field = 'map';
        else field = this._searchFieldFor(row, terms, scopes, (h, t) => (loose && cjkOrderedMatch(h, t)));
        const hit = {
          mapId: m.id,
          mapTitle: m.title,
          nodeId: row[0],
          topic,
          field,
          note: field === 'folder' ? String(row[6] || '') : field === 'link' ? String(row[8] || '') : row[3],
          folderItems: row[7],
          linkItems: row[9],
          seq: seq++,
        };
        // 文件夹 / 网页链接命中额外收集：不受 SEARCH_HIT_LIMIT 挤占（常见词可能有 100+ 标题命中），由 /api/search 单独返回分组
        if (field === 'folder' && folderSink) folderSink.push(hit);
        if (field === 'link' && linkSink) linkSink.push(hit);
        offer(hit);
      }
    }
    heap.sort((a, b) => (better(a, b) ? -1 : better(b, a) ? 1 : 0));
    return heap.map((h) => ({
      mapId: h.mapId,
      mapTitle: h.mapTitle,
      nodeId: h.nodeId,
      topic: h.topic,
      field: h.field,
      snippet: h.note ? noteSnippet(h.note, terms) : '',
    }));
  }

  /** 把收集到的文件夹资源命中整理为独立分组（保证展示：按宿主标题长度排序、去重、最多 SEARCH_FOLDER_HIT_LIMIT 条） */
  _folderHitsFrom(list, terms = []) {
    if (!Array.isArray(list) || !list.length) return [];
    const sorted = [...list].sort((a, b) => (a.topic.length - b.topic.length)
      || a.mapTitle.localeCompare(b.mapTitle, 'zh-CN')
      || a.seq - b.seq);
    const seen = new Set();
    const out = [];
    for (const h of sorted) {
      const key = h.mapId + ':' + h.nodeId;
      if (seen.has(key)) continue;
      seen.add(key);
      const text = String(h.note || '');
      const folders = Array.isArray(h.folderItems)
        ? h.folderItems.filter((f) => f && (f.name || f.path)).map((f) => ({ name: String(f.name || ''), path: String(f.path || '') }))
        : [];
      out.push({
        mapId: h.mapId,
        mapTitle: h.mapTitle,
        nodeId: h.nodeId,
        topic: h.topic,
        field: 'folder',
        snippet: text ? noteSnippet(text, terms) : '',
        folders,
      });
      if (out.length >= SEARCH_FOLDER_HIT_LIMIT) break;
    }
    return out;
  }

  /** 把收集到的网页链接资源命中整理为独立分组（与文件夹分组同一套排序 / 去重 / 上限） */
  _linkHitsFrom(list, terms = []) {
    if (!Array.isArray(list) || !list.length) return [];
    const sorted = [...list].sort((a, b) => (a.topic.length - b.topic.length)
      || a.mapTitle.localeCompare(b.mapTitle, 'zh-CN')
      || a.seq - b.seq);
    const seen = new Set();
    const out = [];
    for (const h of sorted) {
      const key = h.mapId + ':' + h.nodeId;
      if (seen.has(key)) continue;
      seen.add(key);
      const text = String(h.note || '');
      const links = Array.isArray(h.linkItems)
        ? h.linkItems.filter((f) => f && (f.name || f.url)).map((f) => ({ name: String(f.name || ''), url: String(f.url || '') }))
        : [];
      out.push({
        mapId: h.mapId,
        mapTitle: h.mapTitle,
        nodeId: h.nodeId,
        topic: h.topic,
        field: 'link',
        snippet: text ? noteSnippet(text, terms) : '',
        links,
      });
      if (out.length >= SEARCH_FOLDER_HIT_LIMIT) break;
    }
    return out;
  }

  search(query, opts = {}) {
    return this.searchDetailed(query, opts).results;
  }

  /**
   * 全局搜索（详细）：返回 { results, folders, links }
   *   results：节点命中（标题 / 备注 / 标签 / 别名 / 文件夹 / 网页链接文本；标题优先，最多 SEARCH_HIT_LIMIT 条）
   *   folders：只靠文件夹资源名称 / 路径命中的宿主节点分组（不受 100 条上限挤占，供 Ctrl+K 顶部「文件夹资源」分组展示名称与路径）
   *   links：只靠网页链接资源名称 / 网址命中的宿主节点分组（同样不受上限挤占，供 Ctrl+K「网页链接资源」分组展示）
   */
  searchDetailed(query, opts = {}) {
    const raw = String(query ?? '').trim().toLowerCase();
    if (!raw) return { results: [], folders: [], links: [] };
    const scopes = normalizeSearchScopes(opts?.fields ?? opts?.scopes);
    const mapFilter = normalizeSearchMaps(opts?.maps ?? opts?.mapIds);
    const scopeKey = scopes ? [...scopes].sort().join(',') : '';
    // 全部范围 + 全部文件沿用 raw 键（兼容既有性能测试 / 默认缓存）；缩小字段或文件范围时各自独立缓存
    const cacheParts = [];
    if (scopeKey) cacheParts.push(scopeKey);
    if (mapFilter) cacheParts.push('m:' + [...mapFilter].sort().join(','));
    const cacheKey = cacheParts.length ? `${raw}\u0000${cacheParts.join('\u0000')}` : raw;
    const copyDetailed = (d) => ({
      results: d.results.map((h) => ({ ...h })),
      folders: d.folders.map((f) => ({ ...f, folders: (f.folders || []).map((x) => ({ ...x })) })),
      links: (d.links || []).map((f) => ({ ...f, links: (f.links || []).map((x) => ({ ...x })) })),
    });
    const cached = this._searchCache.get(cacheKey);
    if (cached) {
      // LRU：命中后移到队尾
      this._searchCache.delete(cacheKey);
      this._searchCache.set(cacheKey, cached);
      return copyDetailed(cached);
    }
    const commit = (results, folders, links) => {
      const entry = { results, folders, links };
      this._searchCache.set(cacheKey, entry);
      if (this._searchCache.size > SEARCH_CACHE_MAX) this._searchCache.delete(this._searchCache.keys().next().value);
      return copyDetailed(entry);
    };
    // 高级语法（tag: / in: / -排除 / OR / "短语"）：结构化匹配，不走自然语言兜底
    const parsed = parseSearchQuery(raw);
    if (parsed.advanced) {
      const sink = [];
      const linkSink = [];
      const advHits = this._searchStructured(parsed, { folderSink: sink, linkSink, scopes, mapFilter });
      const advTerms = [...new Set((parsed.groups || []).flatMap((g) => [...(g.terms || []), ...(g.tags || [])]))];
      return commit(advHits, this._folderHitsFrom(sink, advTerms), this._linkHitsFrom(linkSink, advTerms));
    }
    const terms = [...new Set(raw.split(/\s+/).filter(Boolean))];
    const runSimple = (tms, runOpts = {}) => {
      const sink = [];
      const linkSink = [];
      const results = this._searchByTerms(tms, { ...runOpts, folderSink: sink, linkSink, scopes, mapFilter });
      return { results, sink, linkSink, terms: tms };
    };
    let attempt = runSimple(terms);
    // 自然语言式查询兜底：「Maya的全部吸附的方式」→ 去虚词后按「maya / 吸附」再搜一次
    if (!attempt.results.length) {
      const stripped = raw.replace(/[，,。.?？!！:：;；、]/g, ' ').replace(/(?:全部|所有|有哪些|有什么|怎么|如何|怎样|是什么|哪里|哪个|相关|一下|请问|的|吗|呢|方式|方法)/g, ' ').trim();
      if (stripped) {
        const spaced = stripped
          .replace(/([a-z0-9+#._-]+)(?=[\u4e00-\u9fff])/g, '$1 ')
          .replace(/([\u4e00-\u9fff])(?=[a-z0-9+#._-]+)/g, '$1 ');
        const simple = [...new Set(spaced.split(/\s+/).filter(Boolean))];
        if (simple.length && simple.join(' ') !== terms.join(' ')) attempt = runSimple(simple);
        if (!attempt.results.length && simple.length) attempt = runSimple(simple, { loose: true });
      }
    }
    if (!attempt.results.length) attempt = runSimple(terms, { loose: true });
    return commit(attempt.results, this._folderHitsFrom(attempt.sink, attempt.terms), this._linkHitsFrom(attempt.linkSink, attempt.terms));
  }

  /** 高级搜索语法执行：组内 AND（普通词 + tag: + in:），组间 OR；先剔除排除词，再按标题优先排序取前 SEARCH_HIT_LIMIT 条 */
  _searchStructured(parsed, { folderSink = null, linkSink = null, scopes = null, mapFilter = null } = {}) {
    const groups = (parsed.groups || []).filter((g) => g.terms.length || g.tags.length);
    if (!groups.length) return [];
    const excludes = parsed.excludes || [];
    this._ensureSearchIndex();
    const hits = [];
    let seq = 0;
    const allow = (f) => !scopes || scopes.has(f);
    for (const m of this.maps.values()) {
      if (mapFilter && !mapFilter.has(m.id)) continue;
      const ctx = `${m.title || ''}\n${m.folder || ''}`.toLowerCase();
      const applicable = groups.filter((g) => g.ins.every((s) => ctx.includes(s)));
      if (!applicable.length) continue;
      const rows = this._searchIdx.files[m.fileName]?.nodes;
      if (!Array.isArray(rows) || !rows.length) continue;
      for (const row of rows) {
        const text = this._rowScopeText(row, scopes);
        if (excludes.length && excludes.some((ex) => text.includes(ex))) continue;
        const topicLower = String(row[1] || '').toLowerCase();
        let via = null;
        for (const g of applicable) {
          if (g.terms.length && !g.terms.every((t) => text.includes(t))) continue;
          if (g.tags.length) {
            const tags = (row[4] || []).map((t) => String(t).toLowerCase());
            if (!g.tags.every((tg) => tags.includes(tg))) continue;
          }
          via = g;
          break;
        }
        if (!via) continue;
        const topicHit = allow('topic') && (via.terms.some((t) => topicLower.includes(t)) || via.tags.some((tg) => topicLower.includes(tg)));
        let field;
        if (topicHit) field = 'topic';
        else if (scopes) {
          const viaTerms = via.terms.length ? via.terms : via.tags;
          field = this._searchFieldFor(row, viaTerms, scopes, null);
          if (field === 'note' && !via.terms.length) field = 'tag';
        } else {
          field = via.terms.length ? 'note' : 'tag';
          if (via.terms.length) {
            const folderText = String(row[6] || '').toLowerCase();
            const base = `${row[3] || ''}\n${(row[4] || []).join(' ')}\n${(row[5] || []).join(' ')}`.toLowerCase();
            if (folderText && via.terms.some((t) => folderText.includes(t)) && !via.terms.every((t) => base.includes(t))) field = 'folder';
            else {
              const linkText = String(row[8] || '').toLowerCase();
              if (linkText && via.terms.some((t) => linkText.includes(t)) && !via.terms.every((t) => base.includes(t))) field = 'link';
            }
          }
        }
        const hit = {
          mapId: m.id,
          mapTitle: m.title,
          nodeId: row[0],
          topic: row[1] || '（空主题）',
          field,
          note: field === 'folder' ? String(row[6] || '') : field === 'link' ? String(row[8] || '') : row[3],
          folderItems: row[7],
          linkItems: row[9],
          seq: seq++,
        };
        if (field === 'folder' && folderSink) folderSink.push(hit);
        if (field === 'link' && linkSink) linkSink.push(hit);
        hits.push(hit);
      }
    }
    const rankField = (f) => (f === 'topic' ? 0 : 1);
    hits.sort((a, b) => rankField(a.field) - rankField(b.field)
      || a.topic.length - b.topic.length
      || a.mapTitle.localeCompare(b.mapTitle, 'zh-CN')
      || a.seq - b.seq);
    const structuredTerms = [...new Set(groups.flatMap((g) => [...(g.terms || []), ...(g.tags || [])]))];
    return hits.slice(0, SEARCH_HIT_LIMIT).map((h) => ({
      mapId: h.mapId,
      mapTitle: h.mapTitle,
      nodeId: h.nodeId,
      topic: h.topic,
      field: h.field,
      snippet: h.note ? noteSnippet(h.note, structuredTerms) : '',
    }));
  }

  // ---------------- 知识整理（个人库）：标签聚合 / 未链接提及 / 孤立清单 ----------------
  /**
   * 标签聚合：统计每个标签的节点数与所在知识图谱数。
   * scope: 'all'（全库，默认）| 'map'（只给定 mapId 的当前图）
   */
  tagStats({ scope = 'all', mapId = '' } = {}) {
    this._ensureSearchIndex();
    let recs;
    if (scope === 'map') {
      const rec = this.maps.get(String(mapId || ''));
      if (!rec) throw Object.assign(new Error('知识图谱不存在'), { status: 404 });
      recs = [rec];
    } else {
      recs = [...this.maps.values()];
    }
    const tagMap = new Map(); // 小写标签名 -> { name, count, maps:Set }
    let taggedNodes = 0;
    for (const rec of recs) {
      const rows = this._searchIdx.files[rec.fileName]?.nodes;
      if (!Array.isArray(rows)) continue;
      for (const row of rows) {
        const tags = Array.isArray(row[4]) ? row[4] : [];
        if (!tags.length) continue;
        taggedNodes += 1;
        for (const raw of tags) {
          const name = String(raw || '').trim();
          if (!name) continue;
          const key = name.toLowerCase();
          let item = tagMap.get(key);
          if (!item) { item = { name, count: 0, maps: new Set() }; tagMap.set(key, item); }
          item.count += 1;
          item.maps.add(rec.id);
        }
      }
    }
    const tags = [...tagMap.values()]
      .map((t) => ({ name: t.name, count: t.count, maps: t.maps.size }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-CN'));
    return {
      scope: scope === 'map' ? 'map' : 'all',
      mapId: scope === 'map' ? String(mapId) : '',
      totalTags: tags.length,
      taggedNodes,
      tags,
    };
  }

  /** 某标签下的节点列表（忽略大小写、精确匹配标签，不是子串）：带所属知识图谱与简短备注 */
  tagNodes(tagInput, { scope = 'all', mapId = '', limit = 300 } = {}) {
    const want = String(tagInput ?? '').trim().toLowerCase();
    if (!want) throw Object.assign(new Error('缺少标签名'), { status: 400 });
    this._ensureSearchIndex();
    let recs;
    if (scope === 'map') {
      const rec = this.maps.get(String(mapId || ''));
      if (!rec) throw Object.assign(new Error('知识图谱不存在'), { status: 404 });
      recs = [rec];
    } else {
      recs = [...this.maps.values()];
    }
    const cap = Math.min(2000, Math.max(1, Number(limit) || 300));
    const nodes = [];
    for (const rec of recs) {
      const rows = this._searchIdx.files[rec.fileName]?.nodes;
      if (!Array.isArray(rows)) continue;
      for (const row of rows) {
        const tags = Array.isArray(row[4]) ? row[4] : [];
        if (!tags.some((t) => String(t).toLowerCase() === want)) continue;
        nodes.push({
          mapId: rec.id,
          mapTitle: rec.title,
          folder: rec.folder || '',
          nodeId: row[0],
          topic: row[1] || '（空主题）',
          note: String(row[3] || '').replace(/\s+/g, ' ').trim().slice(0, 120),
        });
      }
    }
    nodes.sort((a, b) => a.mapTitle.localeCompare(b.mapTitle, 'zh-CN') || a.topic.localeCompare(b.topic, 'zh-CN'));
    return {
      tag: want,
      scope: scope === 'map' ? 'map' : 'all',
      total: nodes.length,
      nodes: nodes.slice(0, cap),
      truncated: nodes.length > cap,
    };
  }

  /**
   * 未链接提及：全库中标题 / 备注 / 别名提到本节点（标题或任一别名）、但双方还没有任何链接关系的节点。
   * 单字词（长度 < 2）不参与匹配，避免噪声；最多返回 30 条，total 为全部命中数。
   */
  nodeMentions(mapIdInput, nodeIdInput) {
    const mapId = String(mapIdInput || '');
    const nodeId = String(nodeIdInput || '');
    const rec = this.maps.get(mapId);
    if (!rec) throw Object.assign(new Error('知识图谱不存在'), { status: 404 });
    const node = findNode(rec.data?.nodeData, nodeId);
    // 新建但还没保存落盘的节点：返回空结果（200），等保存后前端刷新，避免无谓的 404
    if (!node) return { terms: [], total: 0, mentions: [], truncated: false, pending: true };
    const terms = [];
    const pushTerm = (v) => {
      const s = String(v ?? '').trim().replace(/\s+/g, ' ');
      if (s.length < 2) return;
      const key = s.toLowerCase();
      if (terms.some((t) => t.key === key)) return;
      terms.push({ key, label: s });
    };
    pushTerm(node.topic);
    for (const a of nodeAliases(node)) pushTerm(a);
    if (!terms.length) return { terms: [], total: 0, mentions: [], truncated: false };

    // 已经存在的链接（双向都算：本节点出链 + 对方链回本节点）
    const linked = new Set();
    for (const l of rec.links?.[nodeId] || []) {
      if (typeof l?.to === 'string') linked.add(l.to);
    }
    const selfKey = `${mapId}:${nodeId}`;
    this._ensureSearchIndex();
    const cap = 30;
    const mentions = [];
    let total = 0;
    for (const m of this.maps.values()) {
      const rows = this._searchIdx.files[m.fileName]?.nodes;
      if (!Array.isArray(rows)) continue;
      for (const row of rows) {
        const rid = String(row[0] ?? '');
        if (m.id === mapId && rid === nodeId) continue;
        const aliases = Array.isArray(row[5]) ? row[5] : [];
        const topic = String(row[1] || '');
        const note = String(row[3] || '');
        const hay = `${topic}\n${note}\n${aliases.join(' ')}`.toLowerCase();
        let hit = null;
        for (const t of terms) {
          if (hay.includes(t.key)) { hit = t; break; }
        }
        if (!hit) continue;
        if (linked.has(`${m.id}:${rid}`)) continue;
        const back = m.links?.[rid];
        if (Array.isArray(back) && back.some((l) => l?.to === selfKey)) continue;
        total += 1;
        if (mentions.length >= cap) continue;
        const noteIdx = note.toLowerCase().indexOf(hit.key);
        const topicHit = topic.toLowerCase().includes(hit.key);
        const aliasHit = aliases.some((a) => String(a).toLowerCase().includes(hit.key));
        let where = 'note';
        if (noteIdx >= 0) where = 'note';
        else if (topicHit) where = 'topic';
        else if (aliasHit) where = 'alias';
        let snippet = '';
        if (noteIdx >= 0) {
          const from = Math.max(0, noteIdx - 24);
          const to = Math.min(note.length, noteIdx + hit.key.length + 36);
          snippet = (from > 0 ? '…' : '') + note.slice(from, to).replace(/\s+/g, ' ').trim() + (to < note.length ? '…' : '');
        }
        mentions.push({
          mapId: m.id,
          mapTitle: m.title,
          nodeId: rid,
          topic: topic || '（空主题）',
          matched: hit.label,
          where,
          snippet,
        });
      }
    }
    return { terms: terms.map((t) => t.label), total, mentions, truncated: total > mentions.length };
  }

  /**
   * 知识整理：孤立清单。
   * - maps：全库中没有任何「跨图知识链接」（既无出链到别的图，也无别的图链进来）的孤立知识图谱
   * - nodes：给定 mapId 的知识图谱里，没有任何知识链接（无出链、无入链）且没有子节点的叶子节点（不含根节点）
   */
  organizeOrphans(mapIdInput = '') {
    const mapId = String(mapIdInput || '');
    const out = { mapId, totalMaps: this.maps.size, maps: [], nodes: [], totalNodes: 0 };
    for (const m of this.maps.values()) {
      // 跨图链接：_outIndex / _inIndex 只记录「源图 ≠ 目标图」的节点跳转链接
      const outN = this._outIndex.get(m.id)?.size || 0;
      const inN = this._inIndex.get(m.id)?.size || 0;
      if (outN === 0 && inN === 0) {
        out.maps.push({ id: m.id, title: m.title, folder: m.folder || '', nodeCount: Number(m.nodeCount) || 0 });
      }
    }
    out.maps.sort((a, b) => a.title.localeCompare(b.title, 'zh-CN'));
    const rec = this.maps.get(mapId);
    if (!rec) return out;
    const data = this.get(mapId);
    const root = data?.data?.nodeData;
    if (!root) return out;
    const prefix = `${mapId}:`;
    const hasOut = new Set();
    const inLinked = new Set();
    for (const [srcId, arr] of Object.entries(data.links || {})) {
      if (!Array.isArray(arr)) continue;
      for (const l of arr) {
        if (typeof l?.to !== 'string') continue;
        if (!l.to.includes(':')) continue;
        hasOut.add(String(srcId));
        if (l.to.startsWith(prefix)) inLinked.add(l.to.slice(prefix.length));
      }
    }
    for (const tid of Object.keys(data.incomingLinks || {})) inLinked.add(String(tid));
    const rootId = String(root.id);
    const nodes = [];
    const stack = [[root, []]];
    while (stack.length) {
      const [n, path] = stack.pop();
      if (!n || typeof n !== 'object') continue;
      const id = String(n.id);
      const topic = String(n.topic || '').trim();
      const kids = Array.isArray(n.children) ? n.children : [];
      if (id !== rootId && !kids.length && !hasOut.has(id) && !inLinked.has(id)) {
        nodes.push({ nodeId: id, topic: topic || '（空主题）', path: path.filter(Boolean) });
      }
      if (kids.length) {
        const nextPath = [...path, topic].filter(Boolean);
        for (let i = kids.length - 1; i >= 0; i -= 1) stack.push([kids[i], nextPath]);
      }
    }
    out.nodes = nodes;
    out.totalNodes = nodes.length;
    return out;
  }

  /**
   * 节点悬停预览（跨图链接悬停卡）：目标标题、所在文件、备注摘录、首图、标签等。
   * 只做「原文截取展示」不做 AI 摘要：备注只截前 220 字，正文不参与。
   */
  nodePreview(mapIdInput, nodeIdInput) {
    const mapId = String(mapIdInput || '');
    const nodeId = String(nodeIdInput || '');
    const rec = this.maps.get(mapId);
    if (!rec) return { ok: false, exists: false, mapId, nodeId, error: '目标知识图谱已不存在' };
    const cacheKey = `${mapId}:${nodeId}@${rec.updatedAt || ''}`;
    const hit = this._previewCache.get(cacheKey);
    if (hit) {
      this._previewCache.delete(cacheKey);
      this._previewCache.set(cacheKey, hit);
      return { ...hit };
    }
    const node = findNode(rec.data?.nodeData, nodeId);
    if (!node) return { ok: false, exists: false, mapId, mapTitle: rec.title || '', nodeId, error: '目标节点已不存在' };
    const flatNote = String(node.note || '').replace(/\s+/g, ' ').trim();
    const noteText = flatNote.length > 220 ? flatNote.slice(0, 220) + '…' : flatNote;
    const images = [];
    if (node.image?.url) images.push(String(node.image.url));
    if (Array.isArray(node.media)) {
      for (const m of node.media) {
        if (m && m.url && (m.kind === 'image' || m.kind === 'gif')) images.push(String(m.url));
      }
    }
    const tags = (Array.isArray(node.tags) ? node.tags : [])
      .map((t) => (typeof t === 'string' ? t : t?.text || ''))
      .map((s) => String(s).trim())
      .filter(Boolean)
      .slice(0, 6);
    const fullTopic = String(node.topic || '').trim() || '（空主题）';
    const preview = {
      ok: true,
      exists: true,
      mapId,
      mapTitle: rec.title || '',
      mapFolder: rec.folder || '',
      nodeId,
      topic: fullTopic.length > 240 ? fullTopic.slice(0, 240) + '…' : fullTopic,
      topicTruncated: fullTopic.length > 240,
      note: noteText,
      noteTruncated: flatNote.length > noteText.length,
      image: images[0] || '',
      imageCount: images.length,
      tags,
      childCount: Array.isArray(node.children) ? node.children.length : 0,
      mediaCount: Array.isArray(node.media) ? node.media.length : 0,
      marked: typeof node.mark === 'string' && node.mark.trim() ? node.mark.trim() : '',
    };
    this._previewCache.set(cacheKey, preview);
    if (this._previewCache.size > 400) this._previewCache.delete(this._previewCache.keys().next().value);
    return { ...preview };
  }

  /**
   * 失效链接清单（全库）：节点 links 里指向已不存在的图谱 / 节点 + 正文行内 mindlink:// 标记失效的条目。
   * 正常情况下保存会 prune，这里主要兜底历史遗留 / 手工改过的库；返回按源文件分组所需的全部字段。
   */
  organizeDeadLinks() {
    const idSets = new Map();
    const mapHasNode = (mid, nid) => {
      if (!this.maps.has(mid)) return false;
      let set = idSets.get(mid);
      if (!set) {
        set = new Set();
        walkNodes(this.maps.get(mid).data?.nodeData, (n) => set.add(String(n.id)));
        idSets.set(mid, set);
      }
      return set.has(String(nid));
    };
    const items = [];
    for (const rec of this.maps.values()) {
      const topics = new Map();
      const inlineDead = [];
      const walk = (n) => {
        if (!n || typeof n !== 'object') return;
        const id = String(n.id);
        topics.set(id, String(n.topic || '').trim() || '（空主题）');
        if (Array.isArray(n.rich)) {
          for (const r of n.rich) {
            if (!r || typeof r.l !== 'string' || !r.l.startsWith('mindlink://')) continue;
            const raw = r.l.slice('mindlink://'.length);
            const sep = raw.indexOf(':');
            if (sep <= 0) continue;
            const tm = raw.slice(0, sep);
            const tn = raw.slice(sep + 1);
            if (mapHasNode(tm, tn)) continue;
            inlineDead.push({ nodeId: id, href: r.l, text: String(r.t || '').slice(0, 40), tm, tn });
          }
        }
        for (const c of n.children || []) walk(c);
      };
      walk(rec.data?.nodeData);
      for (const [nodeId, arr] of Object.entries(rec.links || {})) {
        if (!Array.isArray(arr)) continue;
        for (const l of arr) {
          if (typeof l?.to !== 'string') continue;
          const sep = l.to.indexOf(':');
          if (sep <= 0) continue;
          const tm = l.to.slice(0, sep);
          const tn = l.to.slice(sep + 1);
          if (mapHasNode(tm, tn)) continue;
          const srcExists = topics.has(String(nodeId));
          items.push({
            mapId: rec.id,
            mapTitle: rec.title || '',
            folder: rec.folder || '',
            nodeId: String(nodeId),
            nodeTopic: srcExists ? topics.get(String(nodeId)) : '（源节点已不存在）',
            srcExists,
            kind: 'link',
            href: l.to,
            text: '',
            reason: this.maps.has(tm) ? '目标节点不存在' : '目标知识图谱不存在',
          });
        }
      }
      for (const it of inlineDead) {
        items.push({
          mapId: rec.id,
          mapTitle: rec.title || '',
          folder: rec.folder || '',
          nodeId: it.nodeId,
          nodeTopic: topics.get(it.nodeId) || '（空主题）',
          srcExists: true,
          kind: 'inline',
          href: it.href,
          text: it.text,
          reason: this.maps.has(it.tm) ? '目标节点不存在' : '目标知识图谱不存在',
        });
      }
    }
    items.sort((a, b) => String(a.mapTitle || '').localeCompare(String(b.mapTitle || ''), 'zh-CN')
      || String(a.nodeTopic || '').localeCompare(String(b.nodeTopic || ''), 'zh-CN'));
    const mapCount = new Set(items.map((x) => x.mapId)).size;
    return { total: items.length, mapCount, items };
  }

  /** 清理失效链接：按条移除（节点 links 条目 / 正文行内链接标记；文字保留） */
  removeDeadLinks(itemsInput) {
    const list = Array.isArray(itemsInput) ? itemsInput : [];
    const dirty = new Map();
    let removed = 0;
    for (const it of list) {
      const rec = this.maps.get(String(it?.mapId || ''));
      if (!rec) continue;
      const nodeId = String(it?.nodeId || '');
      const href = String(it?.href || '');
      const kind = it?.kind === 'inline' ? 'inline' : 'link';
      if (kind === 'link') {
        const arr = rec.links?.[nodeId];
        if (!Array.isArray(arr)) continue;
        const kept = arr.filter((l) => !(typeof l?.to === 'string' && l.to === href));
        if (kept.length === arr.length) continue;
        removed += arr.length - kept.length;
        if (kept.length) rec.links[nodeId] = kept;
        else delete rec.links[nodeId];
        dirty.set(rec.id, rec);
      } else {
        const node = findNode(rec.data?.nodeData, nodeId);
        if (!node || !Array.isArray(node.rich)) continue;
        let n = 0;
        for (const r of node.rich) {
          if (r && r.l === href) { delete r.l; n += 1; }
        }
        if (!n) continue;
        removed += n;
        dirty.set(rec.id, rec);
      }
    }
    const now = new Date().toISOString();
    const changed = [];
    for (const rec of dirty.values()) {
      rec.updatedAt = now;
      this.write(rec);
      this._invalidateSearchEntry(rec.fileName);
      changed.push({ id: rec.id, updatedAt: rec.updatedAt, nodeCount: this._nodeCount(rec) });
    }
    if (changed.length) {
      this._linkVersion += 1;
      this._pairCache = null;
      this._searchCache.clear();
      this._rebuildLinkIndex();
    }
    return { ok: true, removed, changedMaps: changed };
  }

  /** 把一条失效链接重新指向有效节点（重建双向链接；行内链接把文字标记一并改指新目标） */
  retargetDeadLink(input = {}) {
    const mapId = String(input.mapId || '');
    const nodeId = String(input.nodeId || '');
    const kind = input.kind === 'inline' ? 'inline' : 'link';
    const oldHref = String(input.href || '');
    const toMapId = String(input.toMapId || '');
    const toNodeId = String(input.toNodeId || '');
    const rec = this.maps.get(mapId);
    if (!rec) return { ok: false, status: 404, error: '源知识图谱不存在' };
    if (!findNode(rec.data?.nodeData, nodeId)) return { ok: false, status: 404, error: '源节点不存在' };
    const target = this.maps.get(toMapId);
    if (!target) return { ok: false, status: 404, error: '目标知识图谱不存在' };
    const tnode = findNode(target.data?.nodeData, toNodeId);
    if (!tnode) return { ok: false, status: 404, error: '目标节点不存在' };
    if (toMapId === mapId && toNodeId === nodeId) return { ok: false, status: 400, error: '不能把链接改到节点自己' };
    const newHref = `${toMapId}:${toNodeId}`;
    // 行内链接：先把文字上的旧标记改指新目标（run 位置保留，文字不变）；改完再清旧死链条目
    let inlineRun = null;
    if (kind === 'inline') {
      const srcNode = findNode(rec.data?.nodeData, nodeId);
      if (srcNode && Array.isArray(srcNode.rich)) {
        for (const r of srcNode.rich) {
          if (r && r.l === oldHref) { r.l = `mindlink://${newHref}`; inlineRun = r; break; }
        }
      }
    }
    const removedRes = this.removeDeadLinks([{ mapId, nodeId, kind, href: oldHref }]);
    const linkRes = this.linkNodes(mapId, nodeId, toMapId, toNodeId);
    if (!linkRes.ok) {
      if (inlineRun) inlineRun.l = oldHref;
      return linkRes;
    }
    const changed = new Set((linkRes.changedMaps || []).map((m) => m.id));
    for (const m of removedRes.changedMaps || []) changed.add(m.id);
    if (inlineRun) {
      const src = this.maps.get(mapId);
      src.updatedAt = new Date().toISOString();
      this.write(src);
      this._invalidateSearchEntry(src.fileName);
      changed.add(src.id);
    }
    const changedMaps = [];
    for (const id of changed) {
      const r = this.maps.get(id);
      if (!r) continue;
      changedMaps.push({ id: r.id, updatedAt: r.updatedAt, nodeCount: this._nodeCount(r) });
    }
    return { ok: true, removed: removedRes.removed, href: newHref, targetTopic: String(tnode.topic || '').trim() || '（空主题）', changedMaps };
  }

  importXmindBuffer(buffer, opts = {}) {
    const filename = typeof opts === 'string' ? opts : String(opts?.filename || '');
    const folder = typeof opts === 'object' ? normalizeFolderPath(opts?.folder || '') : '';
    // 可选出参：调用方传 opts.report = {} 时，把导入明细（目前是图片缺失 / 失败）写回 report.images
    const report = typeof opts === 'object' && opts?.report && typeof opts.report === 'object' ? opts.report : null;
    let zipEntries = null;
    try {
      zipEntries = unzipSync(new Uint8Array(buffer));
    } catch {
      zipEntries = null;
    }
    // 图片引用了却不在 .xmind 包里 / 读取保存失败：不再只打 console.warn 静默丢图，计入导入明细交给调用方提示用户
    const images = { total: 0, imported: 0, missing: [], failed: [] };
    const newAssetUrls = []; // 这次导入新写到根 assets 的资源（随后搬进对应图谱文件夹）
    const resolveImage = zipEntries
      ? (src) => {
          if (typeof src !== 'string' || !src) return null;
          images.total++;
          try {
            const resolved = this.resolveXmindImage(src, zipEntries);
            if (resolved) {
              images.imported++;
              if (resolved._isNew && resolved.url) newAssetUrls.push(resolved.url);
              return resolved;
            }
            images.missing.push(xmindImageLabel(src));
            return null;
          } catch (err) {
            const image = xmindImageLabel(src);
            console.warn('[vault] 读取 xmind 图片失败:', src, err?.message || err);
            images.failed.push({ image, error: String(err?.message || err) });
            return null;
          }
        }
      : null;
    const sheets = parseXmindBuffer(buffer, resolveImage);
    const fileBase = importFileBase(filename);
    const total = sheets.length;
    const created = [];
    sheets.forEach((sheet, index) => {
      // 画布名是 XMind 默认的「画布 1」时不要拿来当标题：按导入的文件名命名
      const title = pickXmindImportTitle(sheet.sheetTitle ?? sheet.title, sheet.rootNode?.topic, fileBase, index, total);
      const rec = this.createRecord(title, sheet.rootNode, { folder });
      if (newAssetUrls.length) this._adoptImportedAssets(rec, newAssetUrls);
      created.push(this.summary(rec));
    });
    if (report) report.images = images;
    return created;
  }

  /** 把本次导入新写入根 assets 的资源搬进该图谱自己的 assets/（只搬正文里确实引用到的） */
  _adoptImportedAssets(rec, urls) {
    if (!rec || !this._isFolderized(rec) || !Array.isArray(urls) || !urls.length) return;
    let text = '';
    try { text = JSON.stringify(rec.data || {}); } catch { return; }
    const dir = this._mapAssetsDir(rec);
    for (const url of urls) {
      if (!url || !text.includes(url)) continue;
      const name = url.replace(/^\/assets\//, '');
      if (!this._assetNameValid(name)) continue;
      const src = path.join(this.assetsDir, name);
      const dest = path.join(dir, name);
      if (!fs.existsSync(src) || fs.existsSync(dest)) continue;
      try {
        fs.mkdirSync(dir, { recursive: true });
        fs.renameSync(src, dest);
        this._unregisterAssetPath(name, src);
        this._registerAssetPath(name, dest);
      } catch { /* 留在根共享池也能正常解析 */ }
    }
  }

  importXmindPath(filePath, opts = {}) {
    const full = path.resolve(String(filePath || ''));
    if (!fs.existsSync(full)) throw new Error(`文件不存在：${full}`);
    const folder = typeof opts === 'object' ? opts.folder : opts;
    const report = typeof opts === 'object' ? opts.report : undefined;
    return this.importXmindBuffer(fs.readFileSync(full), { filename: path.basename(full), folder, report });
  }

  /** 导出备份包（.mlpack = zip）：全部或单张知识图谱 + 所需附件，换电脑可完整恢复 */
  exportBuffer(mapId = null) {
    const maps = mapId ? [this.maps.get(mapId)].filter(Boolean) : [...this.maps.values()];
    if (!maps.length) throw Object.assign(new Error('没有可导出的知识图谱'), { status: 404 });
    const manifest = {
      app: 'MindLink',
      version: 1,
      exportedAt: new Date().toISOString(),
      maps: maps.map((m) => ({
        id: m.id,
        title: m.title,
        folder: m.folder || '',
        createdAt: m.createdAt,
        updatedAt: m.updatedAt,
        data: structuredClone(m.data),
        links: structuredClone(m.links || {}),
      })),
    };
    const files = { [BACKUP_MANIFEST]: [strToU8(JSON.stringify(manifest)), { level: 6 }] };
    const addAsset = (name) => {
      if (!this._assetNameValid(name) || files[`assets/${name}`]) return;
      const resolved = this.assetPath(name);
      if (!resolved) return;
      try {
        // 图片 / 视频等已压缩文件直接存储，避免白耗 CPU
        files[`assets/${name}`] = [new Uint8Array(fs.readFileSync(resolved.path)), { level: 0 }];
      } catch { /* 单个资源读取失败不阻断导出 */ }
    };
    if (mapId) {
      for (const m of maps) {
        walkNodes(m.data?.nodeData, (node) => {
          if (typeof node.image?.url === 'string' && node.image.url.startsWith('/assets/')) {
            addAsset(node.image.url.split('/').pop().split('?')[0]);
          }
          if (Array.isArray(node.media)) {
            for (const item of node.media) {
              if (typeof item?.url === 'string' && item.url.startsWith('/assets/')) {
                addAsset(item.url.split('/').pop().split('?')[0]);
              }
            }
          }
        });
      }
    } else {
      // 全部导出：根共享池 + 所有图谱文件夹里的资源（资源索引里全都有）
      const names = new Set(this._assetIndex ? this._assetIndex.keys() : []);
      try { for (const name of fs.readdirSync(this.assetsDir)) names.add(name); } catch { /* ignore */ }
      for (const name of names) addAsset(name);
    }
    return Buffer.from(zipSync(files));
  }

  /** 从备份包恢复：附件按哈希落盘，同名知识图谱覆盖、新知识图谱追加；跨图链接在全部载入后再裁剪 */
  importBackupBuffer(buffer) {
    let zip;
    try {
      zip = unzipSync(new Uint8Array(buffer));
    } catch {
      throw new Error('不是有效的 Weave 文件 / 备份包（无法解压）');
    }
    const rawManifest = zip[BACKUP_MANIFEST] || zip['manifest.json'];
    if (!rawManifest) throw new Error('文件里找不到 ' + BACKUP_MANIFEST + '（请确认选的是 Weave 导出的 .lcyx 单文件、旧版 .neuron 单文件或 .mlpack 备份）');
    let manifest;
    try {
      manifest = JSON.parse(strFromU8(rawManifest));
    } catch {
      throw new Error('备份清单解析失败');
    }
    const maps = Array.isArray(manifest?.maps) ? manifest.maps : [];
    if (!maps.length) throw new Error('备份里没有知识图谱');

    fs.mkdirSync(this.assetsDir, { recursive: true });
    for (const [name, data] of Object.entries(zip)) {
      if (!name.startsWith('assets/')) continue;
      const base = name.slice('assets/'.length);
      if (!/^[a-f0-9]{8,64}\.[a-z0-9]{2,5}$/i.test(base)) continue;
      const full = path.join(this.assetsDir, base);
      if (!fs.existsSync(full)) {
        atomicWriteFileSync(full, Buffer.from(data));
      }
    }

    const now = new Date().toISOString();
    const restored = [];
    for (const raw of maps) {
      if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !/^[\w-]+$/.test(raw.id)) continue;
      if (!raw.data?.nodeData) continue;
      let data;
      try { data = sanitizeData(raw.data); } catch { continue; }
      const title = String(raw.title || data.nodeData.topic || '恢复的知识图谱').trim() || '恢复的知识图谱';
      const existing = this.maps.get(raw.id);
      const rec = {
        id: raw.id,
        title,
        folder: normalizeFolderPath(raw.folder || ''),
        fileName: existing ? existing.fileName : this._allocateNewMapFileName(title, raw.id, normalizeFolderPath(raw.folder || '')),
        createdAt: raw.createdAt || now,
        updatedAt: raw.updatedAt || now,
        links: raw.links && typeof raw.links === 'object' ? raw.links : {},
      };
      this._attachData(rec, data);
      this.maps.set(rec.id, rec);
      restored.push(rec);
    }
    if (!restored.length) throw new Error('备份里没有可恢复的知识图谱');
    const out = [];
    for (const rec of restored) {
      rec.data = this.pruneRichLinks(rec.id, rec.data);
      rec.links = this.pruneLinks(rec.id, rec.data, rec.links);
      if (rec.folder) this.addFolderPrefixes(rec.folder);
      this.write(rec);
      out.push(this.summary(rec));
    }
    if (restored.some((r) => r.folder)) this.writeFolders();
    return out;
  }

  // ---------------- 自定义模板（vault/.templates/*.weavetpl.json，不进入知识图谱列表） ----------------
  templatesDirPath() {
    return path.join(this.dir, '.templates');
  }

  _countNodes(root) {
    let n = 0;
    const walk = (x) => {
      if (!x || typeof x !== 'object') return;
      n++;
      if (Array.isArray(x.children)) for (const c of x.children) walk(c);
    };
    walk(root);
    return n;
  }

  _templateMetaOf(tpl) {
    return {
      id: tpl.id,
      name: tpl.name,
      desc: tpl.desc || '',
      icon: tpl.icon || 'bookmark',
      sourceTitle: tpl.sourceTitle || '',
      nodeCount: Number(tpl.nodeCount) || this._countNodes(tpl.data?.nodeData),
      createdAt: tpl.createdAt || null,
      updatedAt: tpl.updatedAt || null,
      custom: true,
    };
  }

  listTemplates() {
    const dir = this.templatesDirPath();
    let names = [];
    try { names = fs.readdirSync(dir).filter((n) => n.endsWith('.weavetpl.json')); } catch { return []; }
    const out = [];
    for (const name of names) {
      try {
        const raw = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
        if (!raw || raw.type !== 'weave-template' || !raw.id || !raw.data?.nodeData) continue;
        out.push(this._templateMetaOf(raw));
      } catch { /* 跳过损坏的模板文件 */ }
    }
    out.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
    return out;
  }

  getTemplate(id) {
    const key = String(id || '').trim();
    if (!/^[\w-]+$/.test(key)) return null;
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(this.templatesDirPath(), key + '.weavetpl.json'), 'utf8'));
      if (!raw || raw.type !== 'weave-template' || !raw.id || !raw.data?.nodeData) return null;
      return raw;
    } catch { return null; }
  }

  saveTemplate(input = {}) {
    const name = String(input.name || '').replace(/\s+/g, ' ').trim().slice(0, 80);
    if (!name) { const e = new Error('模板名称不能为空'); e.status = 400; throw e; }
    const desc = String(input.desc || '').replace(/\s+/g, ' ').trim().slice(0, 200);
    let data;
    try { data = sanitizeData(input.data); } catch (err) { const e = new Error('模板内容不是有效的知识图谱：' + (err?.message || err)); e.status = 400; throw e; }
    if (!data?.nodeData) { const e = new Error('模板内容缺少节点数据'); e.status = 400; throw e; }
    // 模板只保留结构 / 文案 / 标签 / 备注 / 图示标签 / 链接：图片、音视频附件与学习进度一律不入模板（客户端已去一次，服务端兜底）
    const stripAssets = (n) => {
      if (!n || typeof n !== 'object') return;
      delete n.image; delete n.media; delete n.study;
      if (Array.isArray(n.children)) for (const c of n.children) stripAssets(c);
    };
    stripAssets(data.nodeData);
    const links = input.links && typeof input.links === 'object' && !Array.isArray(input.links) ? input.links : {};
    const now = new Date().toISOString();
    const id = 'tpl-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);
    const tpl = {
      type: 'weave-template',
      version: 1,
      id,
      name,
      desc,
      icon: 'bookmark',
      sourceMapId: typeof input.sourceMapId === 'string' ? input.sourceMapId : '',
      sourceTitle: String(input.sourceTitle || '').slice(0, 120),
      nodeCount: this._countNodes(data.nodeData),
      createdAt: now,
      updatedAt: now,
      data,
      links,
    };
    const text = JSON.stringify(tpl);
    if (text.length > 30 * 1024 * 1024) { const e = new Error('模板太大（超过 30MB），请精简后再保存'); e.status = 413; throw e; }
    fs.mkdirSync(this.templatesDirPath(), { recursive: true });
    atomicWriteFileSync(path.join(this.templatesDirPath(), id + '.weavetpl.json'), text);
    return tpl;
  }

  deleteTemplate(id) {
    const key = String(id || '').trim();
    if (!/^[\w-]+$/.test(key)) return false;
    const file = path.join(this.templatesDirPath(), key + '.weavetpl.json');
    try { fs.unlinkSync(file); return true; } catch { return false; }
  }
}
