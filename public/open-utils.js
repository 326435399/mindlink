// 统一打开约定（主窗口 / 参考窗 / 网络图共用）
// 单击 = 内置查看 / 播放 / 跳转；Shift+单击 = 用系统默认程序打开（本地附件）或用浏览器打开网页；右键 = 更多菜单

// 把相对 / 绝对 src 归一成同源路径（/assets/xxx.ext）或原始外部 URL
export function assetPathOf(src) {
  try {
    const u = new URL(String(src || ''), location.href);
    if (u.origin === location.origin) return u.pathname + u.search;
    return u.href;
  } catch {
    return String(src || '');
  }
}

// 用系统默认程序打开：本地附件（同源 /assets/…）交给本地服务 /api/open（系统关联程序）；
// 外部 http(s) 链接交给浏览器新标签页。返回 { ok, kind: 'url' | 'asset', file?, opened? }；失败抛出可读错误
export async function openWithSystemApp(url, { title = '' } = {}) {
  if (!url) throw new Error('没有可打开的内容');
  const target = assetPathOf(url);
  // 同源 /assets/ 开头的才是库里的本地附件（img.src 是绝对地址，但同源仍算本地附件）
  if (/^\/assets\//i.test(target)) {
    const res = await fetch('/api/open', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: target, title }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return { ok: true, kind: 'asset', file: data.file, opened: data.opened };
  }
  if (/^https?:\/\//i.test(target)) {
    window.open(target, '_blank', 'noopener');
    return { ok: true, kind: 'url', url: target };
  }
  throw new Error('不支持打开这个地址');
}
