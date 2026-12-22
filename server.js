// 入口：node server.js
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Vault } from './server/vault.js';
import { createHttpServer } from './server/http.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const vaultDir = process.env.MINDLINK_VAULT || path.join(ROOT, 'vault');
const port = Number(process.env.PORT || 5178);

const vault = new Vault(vaultDir);
const server = createHttpServer(vault);

server.listen(port, '127.0.0.1', () => {
  console.log(`MindLink 已启动：http://127.0.0.1:${port}`);
  console.log(`数据目录：${vaultDir}（${vault.maps.size} 张脑图）`);
});
