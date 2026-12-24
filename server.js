// 入口：node server.js
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Vault } from './server/vault.js';
import { createHttpServer } from './server/http.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT || 5178);
// 页面里「知识库位置」改过文件夹后记在这里；下次 npm start 继续用这个位置（环境变量 MINDLINK_VAULT 优先）
const locationFile = path.join(ROOT, '.weave-location.json');

let vaultDir = process.env.MINDLINK_VAULT || '';
if (!vaultDir) {
  try {
    const saved = JSON.parse(fs.readFileSync(locationFile, 'utf8'));
    if (saved && typeof saved.dir === 'string' && saved.dir) {
      if (fs.existsSync(saved.dir)) vaultDir = saved.dir;
      else console.warn(`[weave] 上次选择的知识库文件夹已不存在：${saved.dir}，改回默认库`);
    }
  } catch { /* 没保存过位置 */ }
}
if (!vaultDir) vaultDir = path.join(ROOT, 'vault');

const vault = new Vault(vaultDir);
// 只有默认（没指定 MINDLINK_VAULT 环境变量）的 npm start 才把界面上切库的位置记到 .weave-location.json；
// 测试 / 桌面版用环境变量指定数据目录时由它们自己的配置管理，不能改写仓库里的默认位置。
const server = createHttpServer(vault, process.env.MINDLINK_VAULT ? {} : {
  onVaultDirChanged: (dir) => {
    try { fs.writeFileSync(locationFile, JSON.stringify({ dir }, null, 2) + '\n', 'utf8'); } catch { /* 记忆失败不影响当前使用 */ }
  },
});

server.listen(port, '127.0.0.1', () => {
  console.log(`MindLink 已启动：http://127.0.0.1:${port}`);
  console.log(`数据目录：${vault.dir}（${vault.maps.size} 张脑图）`);
});
