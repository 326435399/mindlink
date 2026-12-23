// 性能基准：对真实库（只读）测启动、列表、搜索、打开大图、网络图各接口耗时与内存
// 用法：node tools/bench.mjs [vaultDir] [--json]
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { Vault } from '../server/vault.js';

const argDir = process.argv.slice(2).find((a) => !a.startsWith('--'));
const dir = argDir || process.env.MINDLINK_VAULT || path.resolve('vault');
const asJson = process.argv.includes('--json');
const t = (fn, n = 3) => {
  const times = [];
  let out;
  for (let i = 0; i < n; i++) {
    const s = performance.now();
    out = fn();
    times.push(performance.now() - s);
  }
  const first = +times[0].toFixed(2); // 首次（冷 / 未命中缓存）耗时
  const sorted = [...times].sort((a, b) => a - b);
  return { first, ms: +sorted[Math.floor(sorted.length / 2)].toFixed(2), all: times.map((x) => +x.toFixed(2)), out };
};
const mb = (n) => +(n / 1024 / 1024).toFixed(1);

const report = {};
const s0 = performance.now();
const vault = new Vault(dir);
report.bootMs = +(performance.now() - s0).toFixed(1);
report.rssAfterBootMB = mb(process.memoryUsage().rss);
report.maps = vault.maps.size;

const list = t(() => vault.list(), 5);
report.list = { ms: list.ms, count: list.out.length };

const searchCases = ['骨骼创建', '吸附', 'Maya 吸附', '插入骨骼', 'python', '的'];
report.search = {};
for (const q of searchCases) {
  const r = t(() => vault.search(q), 3);
  report.search[q] = { firstMs: r.first, ms: r.ms, hits: r.out.length };
}
report.loadedAfterSearch = [...vault.maps.values()].filter((m) => m._loaded).length;
report.rssAfterSearchMB = mb(process.memoryUsage().rss);

const maps = [...vault.maps.values()];
const big = maps.map((m) => ({ id: m.id, title: m.title, size: fs.statSync(path.join(dir, m.fileName)).size })).sort((a, b) => b.size - a.size)[0];
const getBig = t(() => vault.get(big.id), 3);
report.getBig = { title: big.title, bytes: big.size, ms: getBig.ms };
report.rssAfterGetBigMB = mb(process.memoryUsage().rss);

const dom = t(() => vault.graph({ scope: 'domains' }), 5);
report.graphDomains = { ms: dom.ms, maps: dom.out.maps.length, domains: dom.out.domains.length, links: dom.out.links.length, bytes: JSON.stringify(dom.out).length };

const maya = maps.find((m) => m.title === 'Maya汇总') || maps[0];
const file = t(() => vault.graph({ scope: 'file', mapId: maya.id }), 5);
report.graphFile = { title: maya.title, ms: file.ms, related: file.out.maps.length, bytes: JSON.stringify(file.out).length };

const outline = t(() => vault.graph({ scope: 'outline', mapId: maya.id }), 3);
report.graphOutline = { ms: outline.ms, neurons: outline.out.counts.neurons, bytes: JSON.stringify(outline.out).length };

const stars = t(() => vault.graph({ scope: 'maps' }), 3);
report.graphStars = { ms: stars.ms, nodes: stars.out.nodes.length, links: stars.out.links.length };

report.rssEndMB = mb(process.memoryUsage().rss);
if (asJson) console.log(JSON.stringify(report, null, 2));
else {
  console.log(`vault: ${report.maps} maps | boot ${report.bootMs}ms | RSS ${report.rssAfterBootMB}MB → ${report.rssEndMB}MB`);
  console.log(`list: ${report.list.ms}ms`);
  console.log(`search: ${Object.entries(report.search).map(([q, v]) => `「${q}」首次${v.firstMs}ms/后续${v.ms}ms/${v.hits}命中`).join(' · ')}（搜索后已加载正文 ${report.loadedAfterSearch} 张）`);
  console.log(`rss after search ${report.rssAfterSearchMB}MB`);
  console.log(`get big: ${report.getBig.title} ${mb(report.getBig.bytes)}MB → ${report.getBig.ms}ms`);
  console.log(`graph domains ${report.graphDomains.ms}ms (${report.graphDomains.bytes}B) | file ${report.graphFile.ms}ms | outline ${report.graphOutline.ms}ms | stars ${report.graphStars.ms}ms`);
}
