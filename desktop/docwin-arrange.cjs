// 独立资料窗口排版判定（纯函数，主进程与单元测试共用）：
// 把独立资料窗口拖回主窗口上松手 → 窗口中心点落在主窗口矩形内，判定为「拼回主窗口」。
// 多屏坐标可为负数，不做 0 下限假设；非法 bounds 一律不拼。
function shouldDockDocWindow(docBounds, mainBounds) {
  if (!docBounds || !mainBounds) return false;
  const nums = [
    docBounds.x, docBounds.y, docBounds.width, docBounds.height,
    mainBounds.x, mainBounds.y, mainBounds.width, mainBounds.height,
  ];
  if (!nums.every((n) => typeof n === 'number' && Number.isFinite(n))) return false;
  if (docBounds.width <= 0 || docBounds.height <= 0 || mainBounds.width <= 0 || mainBounds.height <= 0) return false;
  const cx = docBounds.x + docBounds.width / 2;
  const cy = docBounds.y + docBounds.height / 2;
  return cx >= mainBounds.x && cx <= mainBounds.x + mainBounds.width
    && cy >= mainBounds.y && cy <= mainBounds.y + mainBounds.height;
}

module.exports = { shouldDockDocWindow };
