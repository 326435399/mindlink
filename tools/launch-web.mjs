#!/usr/bin/env node
// 一键启动浏览器版 Neuron：若本机服务已在运行，直接打开浏览器；否则启动内置本地服务，就绪后打开默认浏览器。
// 环境变量：PORT（默认 5178）、MINDLINK_VAULT（数据目录，默认项目下 vault）、NEURON_NO_BROWSER=1（不弹浏览器，供验证/无桌面环境）。
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 5178);
const URL = `http://127.0.0.1:${PORT}/`;

async function isNeuronUp() {
  try {
    const res = await fetch(`http://127.0.0.1:${PORT}/api/health`, { signal: AbortSignal.timeout(1200) });
    if (!res.ok) return false;
    const data = await res.json();
    return Boolean(data && data.ok === true && typeof data.maps === 'number');
  } catch {
    return false;
  }
}

function openBrowser(url) {
  if (process.env.NEURON_NO_BROWSER === '1') {
    console.log(`浏览器打开：${url}`);
    return;
  }
  let cmd;
  let args;
  if (process.platform === 'win32') { cmd = 'cmd'; args = ['/c', 'start', '', url]; }
  else if (process.platform === 'darwin') { cmd = 'open'; args = [url]; }
  else { cmd = 'xdg-open'; args = [url]; }
  try {
    const child = spawn(cmd, args, { stdio: 'ignore', detached: true, windowsHide: true });
    child.on('error', () => console.log(`请手动在浏览器打开：${url}`));
    child.unref();
  } catch {
    console.log(`请手动在浏览器打开：${url}`);
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  if (await isNeuronUp()) {
    console.log(`Neuron 已在运行：${URL}`);
    openBrowser(URL);
    return;
  }
  const child = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT) },
    stdio: 'inherit',
  });
  let exited = false;
  child.on('error', (err) => {
    exited = true;
    process.exitCode = 1;
    console.error(`启动 Neuron 服务失败：${err.message}`);
  });
  child.on('exit', (code) => {
    exited = true;
    process.exitCode = code ?? 0;
  });
  // 等待本地服务就绪（最多 20 秒），就绪后再打开浏览器
  const deadline = Date.now() + 20000;
  while (!exited && Date.now() < deadline) {
    await sleep(150);
    if (await isNeuronUp()) {
      openBrowser(URL);
      return;
    }
  }
  if (!exited) console.log(`等待服务启动超时：请手动在浏览器打开 ${URL}`);
}

await main();
