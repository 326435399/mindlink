// 桌面版预加载：只暴露原生文件对话框相关的少量接口（不暴露 Node / fs）
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('neuronDesktop', {
  isDesktop: true,
  pickSavePath: (defaultName) => ipcRenderer.invoke('neuron:pick-save-path', String(defaultName || '未命名.lcyx')),
  pickSaveHtmlPath: (defaultName) => ipcRenderer.invoke('neuron:pick-save-html-path', String(defaultName || '离线知识点.html')),
  pickOpenPath: () => ipcRenderer.invoke('neuron:pick-open-path'),
  openDataFolder: () => ipcRenderer.invoke('neuron:open-data-folder'),
  pickDirectory: (opts) => ipcRenderer.invoke('neuron:pick-directory', opts || {}),
});
