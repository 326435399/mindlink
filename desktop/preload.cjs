// 桌面版预加载：只暴露原生文件对话框相关的少量接口（不暴露 Node / fs）
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('neuronDesktop', {
  isDesktop: true,
  pickSavePath: (defaultName) => ipcRenderer.invoke('neuron:pick-save-path', String(defaultName || '未命名.lcyx')),
  pickOpenPath: () => ipcRenderer.invoke('neuron:pick-open-path'),
  openDataFolder: () => ipcRenderer.invoke('neuron:open-data-folder'),
  // 文件夹资源快速打开：主进程直接 stat + shell.openPath（比页面 fetch 本地服务更快）
  openFolderPath: (dirPath) => ipcRenderer.invoke('neuron:open-folder-path', String(dirPath || '')),
  pickDirectory: (opts) => ipcRenderer.invoke('neuron:pick-directory', opts || {}),
  // 独立资料窗口：主进程创建真正的顶层窗口（有副屏时自动放到另一块屏幕，可继续自由拖动 / 缩放）
  openDocWindow: (opts) => ipcRenderer.invoke('neuron:open-doc-window', opts || {}),
  // 主窗口：独立资料窗口被拖回 / 点「拼入主窗口」时，由主进程通知把资料重新开成主窗口里的资料面板
  onDockDocWindow: (cb) => {
    if (typeof cb !== 'function') return () => {};
    const listener = (_ev, payload) => { try { cb(payload || {}); } catch { /* ignore */ } };
    ipcRenderer.on('neuron:dock-doc-window', listener);
    return () => { try { ipcRenderer.removeListener('neuron:dock-doc-window', listener); } catch { /* ignore */ } };
  },
  // 独立资料窗口：一键把这份资料拼回主窗口（主窗口打开资料面板后关闭本窗口）
  dockDocWindowSelf: () => ipcRenderer.invoke('neuron:dock-doc-window-self'),
  // 把从资源管理器拖进窗口的 File（含文件夹）取回硬盘上的真实绝对路径（Electron 专属；浏览器拿不到）
  getPathForFile: (file) => {
    try { return webUtils.getPathForFile(file) || ''; } catch { return ''; }
  },
});
