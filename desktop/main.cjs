// Weave 桌面版主进程：启动内置本地服务（仅监听 127.0.0.1）并打开应用窗口
const { app, BrowserWindow, dialog, ipcMain, Menu, shell, screen } = require('electron');
const { shouldDockDocWindow } = require('./docwin-arrange.cjs');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

app.setName('Weave');
const APP_ROOT = path.resolve(__dirname, '..');
const ICON_PATH = path.join(APP_ROOT, 'build', 'icon.ico');

let mainWindow = null;
let httpServer = null;
let serverPort = 0;
let vaultDir = '';
let switchingVault = false;
const docWindows = new Set();

const configFile = () => path.join(app.getPath('userData'), 'config.json');
function readConfig() {
  try {
    const raw = fs.readFileSync(configFile(), 'utf8');
    const cfg = JSON.parse(raw);
    return cfg && typeof cfg === 'object' ? cfg : {};
  } catch {
    // 更名 Weave 前的旧版 Neuron 桌面配置：首次启动时沿用原来的知识库设置
    try {
      const legacyFile = path.join(app.getPath('appData'), 'Neuron', 'config.json');
      if (fs.existsSync(legacyFile)) {
        const legacy = JSON.parse(fs.readFileSync(legacyFile, 'utf8'));
        if (legacy && typeof legacy === 'object') {
          writeConfig(legacy);
          return legacy;
        }
      }
    } catch { /* ignore */ }
    return {};
  }
}
function writeConfig(cfg) {
  try {
    fs.mkdirSync(path.dirname(configFile()), { recursive: true });
    fs.writeFileSync(configFile(), JSON.stringify(cfg, null, 2), 'utf8');
  } catch { /* ignore */ }
}
function defaultVaultDir() {
  return path.join(app.getPath('documents'), 'Weave', 'vault');
}
function portableVaultDir() {
  return path.join(path.dirname(app.getPath('exe')), 'vault');
}

async function resolveVaultDir() {
  const envDir = process.env.MINDLINK_VAULT;
  if (envDir) {
    fs.mkdirSync(envDir, { recursive: true });
    return envDir;
  }
  const cfg = readConfig();
  if (cfg.vaultDir && fs.existsSync(cfg.vaultDir)) return cfg.vaultDir;
  const portable = portableVaultDir();
  if (fs.existsSync(portable)) {
    writeConfig({ ...cfg, vaultDir: portable });
    return portable;
  }
  const def = defaultVaultDir();
  fs.mkdirSync(def, { recursive: true });
  const res = await dialog.showMessageBox({
    type: 'question',
    title: '欢迎使用 Weave',
    message: '选择 Weave 知识库',
    detail: `Weave 的知识图谱、附件都保存在一个知识库文件夹里（每个知识库互相独立，可以建多个分开存放不同主题）。\n\n• 新建默认知识库：${def}\n• 如果你已有 Weave 知识库，可以直接选择它继续使用。\n\n之后也可以在菜单「文件 → 切换知识库…」里切换。`,
    buttons: ['新建默认知识库', '打开已有知识库…', '退出'],
    defaultId: 1,
    cancelId: 2,
    noLink: true,
  });
  if (res.response === 2) return null;
  let chosen = def;
  if (res.response === 1) {
    const picked = await dialog.showOpenDialog({
      title: '选择 Weave 知识库文件夹',
      defaultPath: path.dirname(def),
      properties: ['openDirectory', 'createDirectory'],
      buttonLabel: '使用这个知识库',
    });
    if (picked.canceled || !picked.filePaths[0]) return null;
    chosen = picked.filePaths[0];
  }
  fs.mkdirSync(chosen, { recursive: true });
  writeConfig({ ...cfg, vaultDir: chosen });
  return chosen;
}

async function startServer(dir) {
  process.env.MINDLINK_VAULT = dir;
  const vaultMod = await import(pathToFileURL(path.join(APP_ROOT, 'server', 'vault.js')).href);
  const httpMod = await import(pathToFileURL(path.join(APP_ROOT, 'server', 'http.js')).href);
  const vault = new vaultMod.Vault(dir);
  const server = httpMod.createHttpServer(vault, {
    // 页面里「切换知识库」切换 / 迁移了文件夹：更新内存路径并写进桌面配置，下次启动直接打开新位置
    onVaultDirChanged: (nextDir) => {
      if (!nextDir) return;
      vaultDir = nextDir;
      process.env.MINDLINK_VAULT = nextDir;
      try { writeConfig({ ...readConfig(), vaultDir: nextDir }); } catch { /* ignore */ }
    },
  });
  const preferredPort = Number(process.env.MINDLINK_PORT);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(preferredPort > 0 ? preferredPort : 0, '127.0.0.1', resolve);
  });
  httpServer = server;
  return server.address().port;
}

// 自动化测试用：不真的拉起系统浏览器（与 server.js 的 MINDLINK_NO_OPEN 同类）；把外链目标打到 stdout 供断言
const NO_EXTERNAL_OPEN = process.env.MINDLINK_NO_EXTERNAL === '1';
function openExternalSafe(url) {
  try {
    if (!/^https?:\/\//i.test(url)) return;
    if (NO_EXTERNAL_OPEN) { console.log('[weave] external-link ' + url); return; }
    shell.openExternal(url).catch(() => {});
  } catch { /* ignore */ }
}
/** 是不是 Weave 自己的页面地址（内置本地服务 http://127.0.0.1:<port>/…） */
function isWeaveUrl(url) {
  return Boolean(serverPort) && typeof url === 'string' && url.startsWith(`http://127.0.0.1:${serverPort}/`);
}
/**
 * 所有 Weave 窗口（主窗口 / 参考窗 / 星空图谱 / 独立资料窗口）统一外链行为：
 * 新开窗口 = Weave 自己的地址才允许（参考窗等）；其余 http(s) 一律交给系统默认浏览器（shell.openExternal），
 * 不在 Electron 里新开裸窗口（以前只有主窗口挂了拦截，参考窗 / 独立资料窗口点网页链接会在 Electron 里弹一个自己的窗口）。
 */
function attachExternalLinkGuards(contents) {
  if (!contents || contents.__weaveLinkGuards) return;
  contents.__weaveLinkGuards = true;
  contents.setWindowOpenHandler(({ url }) => {
    if (isWeaveUrl(url)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 1280,
          height: 860,
          minWidth: 960,
          minHeight: 620,
          autoHideMenuBar: true,
          backgroundColor: '#f7f8fb',
          icon: ICON_PATH,
          webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: false },
        },
      };
    }
    openExternalSafe(url);
    return { action: 'deny' };
  });
  contents.on('will-navigate', (e, url) => {
    if (isWeaveUrl(url)) return;
    e.preventDefault();
    openExternalSafe(url);
  });
}

/**
 * 把独立资料窗口「拼回主窗口」：主窗口收到后会把这份资料重新开成主窗口里的资料面板（停靠 / 浮动），
 * 然后关闭独立窗口。拖回主窗口（中心落在主窗口内松手）和点「拼入主窗口」按钮都走这里。
 */
function dockDocWindowToMain(win) {
  try {
    if (!win || win.isDestroyed()) return { ok: false, error: '窗口已关闭' };
    if (!mainWindow || mainWindow.isDestroyed()) return { ok: false, error: '主窗口没有打开' };
    let rel = '';
    try {
      const u = new URL(win.webContents.getURL());
      rel = u.pathname + u.search;
    } catch { /* ignore */ }
    if (!rel.startsWith('/?') || !/[?&]docwin=1(?:&|$)/.test(rel)) return { ok: false, error: '不是独立资料窗口' };
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    mainWindow.webContents.send('neuron:dock-doc-window', { url: rel });
    setTimeout(() => { try { if (!win.isDestroyed()) win.close(); } catch { /* ignore */ } }, 120);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  }
}

function createMainWindow() {
  const base = `http://127.0.0.1:${serverPort}`;
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1024,
    minHeight: 640,
    title: 'Weave',
    backgroundColor: '#f7f8fb',
    show: false,
    autoHideMenuBar: true,
    icon: ICON_PATH,
    webPreferences: {
      preload: path.join(APP_ROOT, 'desktop', 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
    },
  });
  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.on('closed', () => { mainWindow = null; });
  attachExternalLinkGuards(mainWindow.webContents);
  mainWindow.loadURL(base + '/');
}

async function switchVaultFolder() {
  if (switchingVault) return;
  const cur = vaultDir;
  const picked = await dialog.showOpenDialog({
    title: '切换 Weave 知识库',
    defaultPath: cur ? path.dirname(cur) : app.getPath('documents'),
    properties: ['openDirectory', 'createDirectory'],
    buttonLabel: '使用这个知识库并重启',
  });
  if (picked.canceled || !picked.filePaths[0]) return;
  const next = picked.filePaths[0];
  if (next === cur) return;
  const cfg = readConfig();
  writeConfig({ ...cfg, vaultDir: next });
  switchingVault = true;
  await dialog.showMessageBox({
    type: 'info',
    title: 'Weave',
    message: '知识库已切换',
    detail: `新知识库文件夹：\n${next}\n\nWeave 将重新启动以加载新的知识库。`,
    buttons: ['确定'],
    noLink: true,
  });
  app.relaunch();
  app.exit(0);
}

function buildMenu() {
  const template = [
    {
      label: '文件',
      submenu: [
        { label: '打开知识库文件夹', click: () => { if (vaultDir) shell.openPath(vaultDir); } },
        { label: '切换知识库…', click: () => switchVaultFolder() },
        { type: 'separator' },
        { label: '退出 Weave', role: 'quit' },
      ],
    },
    {
      label: '编辑',
      submenu: [
        { label: '撤销', role: 'undo' },
        { label: '重做', role: 'redo' },
        { type: 'separator' },
        { label: '剪切', role: 'cut' },
        { label: '复制', role: 'copy' },
        { label: '粘贴', role: 'paste' },
        { label: '全选', role: 'selectAll' },
      ],
    },
    {
      label: '视图',
      submenu: [
        { label: '刷新', role: 'reload' },
        { type: 'separator' },
        { label: '实际大小', role: 'resetZoom' },
        { label: '放大', role: 'zoomIn' },
        { label: '缩小', role: 'zoomOut' },
        { type: 'separator' },
        { label: '全屏', role: 'togglefullscreen' },
        { label: '开发者工具', role: 'toggleDevTools' },
      ],
    },
    {
      label: '帮助',
      submenu: [
        {
          label: '新手指引（含范例知识图谱）',
          click: () => {
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.executeJavaScript("window.__mindlink && window.__mindlink.openBeginnerGuide && window.__mindlink.openBeginnerGuide();").catch(() => {});
            }
          },
        },
        {
          label: '使用说明',
          click: () => {
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.executeJavaScript("window.open('/help', '_blank')").catch(() => {});
            } else {
              shell.openExternal(`http://127.0.0.1:${serverPort}/help`);
            }
          },
        },
        { type: 'separator' },
        {
          label: '关于 Weave',
          click: () => {
            dialog.showMessageBox(mainWindow, {
              type: 'info',
              title: '关于 Weave',
              message: 'Weave · 本地优先的知识库',
              detail: `版本 ${app.getVersion()}\n知识库文件夹：${vaultDir}\n服务地址：http://127.0.0.1:${serverPort}（仅本机可访问）`,
              buttons: ['确定'],
              noLink: true,
            });
          },
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  // 页面 beforeunload 判定「还有修改未保存」时，Electron 不会自己弹确认框，只静默取消关闭；
  // 这里所有窗口统一弹原生对话框，让用户选「继续编辑（等自动重试保存）」或「仍然关闭」。
  app.on('browser-window-created', (_event, win) => {
    win.webContents.on('will-prevent-unload', (event) => {
      const choice = dialog.showMessageBoxSync(win, {
        type: 'warning',
        title: 'Weave',
        message: '还有修改没有保存成功',
        detail: '现在关闭窗口会丢失这些修改。可以点「继续编辑」保持窗口打开（Weave 会在后台自动重试保存），或点「仍然关闭」放弃这些修改。',
        buttons: ['继续编辑', '仍然关闭'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      if (choice === 1) event.preventDefault(); // 允许本次卸载 / 关闭
    });
  });

  // 独立资料窗口：真正的顶层 BrowserWindow（不是主窗口里的浮动面板），有副屏时默认放到另一块屏幕
  ipcMain.handle('neuron:open-doc-window', async (event, opts) => {
    try {
      const o = opts && typeof opts === 'object' ? opts : {};
      const rel = String(o.url || '');
      if (!serverPort) return { ok: false, error: '本地服务尚未就绪' };
      if (!rel.startsWith('/') || rel.startsWith('//')) return { ok: false, error: '无效的窗口地址' };
      // 同一份资料已经有独立窗口：直接切到前台，不再重复开一个
      for (const w of docWindows) {
        if (!w || w.isDestroyed()) continue;
        if (w.__weaveDocUrl !== rel) continue;
        try {
          if (w.isMinimized()) w.restore();
          w.show();
          w.focus();
          return { ok: true, focused: true, movedToOther: false };
        } catch { /* ignore */ }
      }
      const senderWin = BrowserWindow.fromWebContents(event.sender);
      const srcDisplay = senderWin && !senderWin.isDestroyed() ? screen.getDisplayMatching(senderWin.getBounds()) : screen.getPrimaryDisplay();
      const displays = screen.getAllDisplays();
      const other = displays.find((d) => d.id !== srcDisplay.id) || srcDisplay;
      const wa = other.workArea || other.bounds;
      const width = Math.min(1360, Math.max(760, Math.round(wa.width * 0.74)));
      const height = Math.min(920, Math.max(540, Math.round(wa.height * 0.84)));
      const x = Math.round(wa.x + (wa.width - width) / 2);
      const y = Math.round(wa.y + (wa.height - height) / 2);
      const win = new BrowserWindow({
        x, y, width, height,
        minWidth: 640,
        minHeight: 420,
        title: String(o.title || 'Weave 资料窗口'),
        backgroundColor: '#eef4ef',
        autoHideMenuBar: true,
        icon: ICON_PATH,
        webPreferences: {
          preload: path.join(APP_ROOT, 'desktop', 'preload.cjs'),
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: false,
          spellcheck: false,
        },
      });
      docWindows.add(win);
      win.__weaveDocUrl = rel;
      win.__userMoved = false;
      win.on('closed', () => { docWindows.delete(win); });
      // 用户拖动窗口结束（Windows 上松手才触发 moved）：中心落回主窗口内 → 认为要拼回主窗口，交给主窗口停靠/浮动
      win.on('will-move', () => { win.__userMoved = true; });
      win.on('moved', () => {
        if (!win.__userMoved || win.isDestroyed()) return;
        win.__userMoved = false;
        if (!mainWindow || mainWindow.isDestroyed() || mainWindow.isMinimized()) return;
        if (!shouldDockDocWindow(win.getBounds(), mainWindow.getBounds())) return;
        dockDocWindowToMain(win);
      });
      await win.loadURL(`http://127.0.0.1:${serverPort}${rel}`);
      return { ok: true, movedToOther: other.id !== srcDisplay.id, displayId: other.id, bounds: { x, y, width, height } };
    } catch (err) {
      return { ok: false, error: String(err?.message || err) };
    }
  });

  // 独立资料窗口里的「⧉ 拼入主窗口」按钮
  ipcMain.handle('neuron:dock-doc-window-self', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    return dockDocWindowToMain(win);
  });

  ipcMain.handle('neuron:pick-save-path', async (_e, defaultName) => {
    const safeName = String(defaultName || '未命名.lcyx').replace(/[\\/:*?"<>|]+/g, ' ').trim() || '未命名.lcyx';
    const name = /\.lcyx$/i.test(safeName) ? safeName : safeName + '.lcyx';
    const lastDir = readConfig().lastSaveDir || app.getPath('documents');
    const res = await dialog.showSaveDialog(mainWindow, {
      title: '另存为 Weave 单文件',
      defaultPath: path.join(lastDir, name),
      filters: [{ name: 'Weave 单文件 (*.lcyx)', extensions: ['lcyx'] }],
      properties: ['createDirectory', 'showOverwriteConfirmation'],
    });
    if (res.canceled || !res.filePath) return null;
    let target = res.filePath;
    if (!/\.lcyx$/i.test(target)) target += '.lcyx';
    const cfg = readConfig();
    writeConfig({ ...cfg, lastSaveDir: path.dirname(target) });
    return target;
  });
  ipcMain.handle('neuron:pick-open-path', async () => {
    const lastDir = readConfig().lastOpenDir || app.getPath('documents');
    const res = await dialog.showOpenDialog(mainWindow, {
      title: '打开 Weave 文件',
      defaultPath: lastDir,
      filters: [
        { name: 'Weave 单文件 (*.lcyx;*.neuron)', extensions: ['lcyx', 'neuron'] },
        { name: 'Weave 备份包 (*.mlpack)', extensions: ['mlpack'] },
      ],
      properties: ['openFile'],
    });
    if (res.canceled || !res.filePaths[0]) return null;
    const target = res.filePaths[0];
    const cfg = readConfig();
    writeConfig({ ...cfg, lastOpenDir: path.dirname(target) });
    return target;
  });
  ipcMain.handle('neuron:open-data-folder', async () => {
    if (vaultDir) await shell.openPath(vaultDir);
    return true;
  });
  // 文件夹资源快速打开：主进程直接校验并调系统 Shell（省掉页面 → 本地 HTTP → explorer.exe 子进程的往返）
  ipcMain.handle('neuron:open-folder-path', async (_e, rawPath) => {
    let s = String(rawPath || '').trim();
    if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) s = s.slice(1, -1).trim();
    if (!s || !path.isAbsolute(s)) return { ok: false, code: 'EINVAL', error: '请填写文件夹的完整绝对路径' };
    const resolved = path.resolve(s);
    try {
      const st = await fs.promises.stat(resolved);
      if (!st.isDirectory()) {
        return { ok: false, code: 'ENOTDIR', exists: true, isDirectory: false, path: resolved, error: '这个路径是一个文件，不是文件夹' };
      }
    } catch {
      return { ok: false, code: 'ENOENT', exists: false, path: resolved, error: '文件夹不存在（可能已被移动 / 删除，或磁盘未连接）' };
    }
    const err = await shell.openPath(resolved);
    if (err) return { ok: false, code: 'EOPEN', opened: false, path: resolved, error: String(err) };
    return { ok: true, opened: true, path: resolved };
  });
  ipcMain.handle('neuron:pick-directory', async (_e, opts) => {
    const o = opts && typeof opts === 'object' ? opts : {};
    const res = await dialog.showOpenDialog(mainWindow, {
      title: String(o.title || '选择文件夹'),
      defaultPath: String(o.defaultPath || app.getPath('documents')),
      properties: ['openDirectory', 'createDirectory'],
      buttonLabel: String(o.buttonLabel || '选择此文件夹'),
    });
    return res.canceled || !res.filePaths[0] ? null : res.filePaths[0];
  });

  app.whenReady().then(async () => {
    // 所有窗口（含之后由 window.open / IPC 弹出的参考窗、独立资料窗口）统一挂外链守卫
    app.on('web-contents-created', (_e, contents) => {
      try { if (contents?.getType?.() === 'window') attachExternalLinkGuards(contents); } catch { /* ignore */ }
    });
    try {
      vaultDir = await resolveVaultDir();
      if (!vaultDir) { app.quit(); return; }
      serverPort = await startServer(vaultDir);
      buildMenu();
      createMainWindow();
    } catch (err) {
      dialog.showErrorBox('Weave 启动失败', String(err?.stack || err));
      app.quit();
    }
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0 && serverPort) createMainWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
  app.on('before-quit', () => {
    try { httpServer?.close(); } catch { /* ignore */ }
  });
}
