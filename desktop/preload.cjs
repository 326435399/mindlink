// 桌面版预加载：只暴露原生文件对话框相关的少量接口（不暴露 Node / fs）
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('neuronDesktop', {
  isDesktop: true,
  pickSavePath: (defaultName) => ipcRenderer.invoke('neuron:pick-save-path', String(defaultName || '未命名.lcyx')),
  pickOpenPath: () => ipcRenderer.invoke('neuron:pick-open-path'),
  openDataFolder: () => ipcRenderer.invoke('neuron:open-data-folder'),
  pickDirectory: (opts) => ipcRenderer.invoke('neuron:pick-directory', opts || {}),
  // 把从资源管理器拖进窗口的 File（含文件夹）取回硬盘上的真实绝对路径（Electron 专属；浏览器拿不到）
  getPathForFile: (file) => {
    try { return webUtils.getPathForFile(file) || ''; } catch { return ''; }
  },
});
