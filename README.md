# MindLink · Neuron 知识网络

个人自用的本地脑图笔记工具：**XMind 式的树状脑图布局与文字排版 + Obsidian 式的双向链接、反向链接、全局搜索与知识网络图**。

- 统一定义：每张脑图 / 笔记文件在这里都叫 **Neuron**（一个 Neuron = 一个 `*.mind.json` 文件，里面的节点是「神经元」）
- **唯一数据源**：数据只在本地 `vault/` 里存一份；主窗口、参考窗口、网络图都是这份数据的渲染视图，任何窗口修改都会写回同一份数据并实时同步到其它窗口
- 本地优先：纯文本 JSON，可用 Git 管理；离线单用户；只监听 `127.0.0.1`
- 零构建前端：Node 内置 `http` + 原生 ES Modules，无需打包

## 快速开始

```bash
npm install
npm start          # 默认 http://127.0.0.1:5178
npm test           # 仓库层 + HTTP 接口 + 网络图 + SSE 同步测试

# 可选环境变量
# PORT=5178  MINDLINK_VAULT=./vault  node server.js
```

`vault/` 里预置了从 `动画管道_Maya到Unity.xmind` 导入的 4 张画布 + 1 张带图的「画布 1」；不需要就在左侧列表删除。

## 核心交互约定（2026-12-22 统一后）

| 操作 | 行为 |
|---|---|
| 普通点击链接（节点 🔗、行内文字链接、出链 / 反链行、搜索结果） | 在**当前窗口**跳转过去 |
| **Shift + 点击链接** | 打开一个**新的完整参考窗口**，直达目标节点并默认聚焦（放大居中）；原窗口不被打断 |
| 顶栏「参考窗」 | 新开一个完整工作窗口（等同再开一个主窗口，可拖到任意屏幕；每次点都新开一个） |
| 顶栏「网络图」 | 新开 Neuron 知识网络图独立窗口（可多开、拖到任意屏幕） |
| 左侧「Neuron 库」 | 点 `«` 收起（顶栏出现「☰ 库」可展开）；拖右边框可调宽 160–460px，双击恢复 232px |
| `F` | 聚焦到当前选中节点（放大到看得清的尺度并居中）；再按一次回到整体视图；输入框 / 编辑节点文字时不触发 |
| `Ctrl+K` | 全局搜索全部 Neuron（标题 / 备注 / 标签） |
| `Ctrl+S` | 立即保存 |

**参考窗口与主窗口功能完全一致**：都能编辑节点 / 富文本 / 图片 GIF / 视频文档 / 链接 / 备份，都会写回唯一数据源，并通过 SSE 互相同步：

- 修改在任意窗口保存后，其它打开了同一份 Neuron 的窗口会自动重读并刷新内容（保留各自的缩放、位置与选中）
- 正在保存、编辑节点文字或写备注时会延后应用，备注失焦 / 保存完成后再同步，避免抢走输入焦点
- 新建 / 删除 / 导入 / 恢复备份后，所有窗口的 Neuron 库列表会同步刷新；当前图被其它窗口删除会自动切到别的图

## 已实现功能

### 脑图编辑（XMind 式）
- 树形节点：新增子 / 同级节点、重命名、删除、拖拽移动、折叠展开、快捷键（Tab、Enter、F2、方向键、Ctrl+Z/Y）
- 布局固定为右向逻辑图（白底卡片 + 灰色细边 + 暖色分支线），隐藏库自带的布局切换按钮
- 缩放平移、适配窗口；缩放以鼠标位置为锚点，大图（数百节点 / 大量图片）放大不会跑飞；`F` 聚焦选中节点 / 再按回整体
- 节点备注（右侧面板，进入全局搜索）
- 节点右键菜单：去掉「连接 / 双向连接」，保留四个折叠 / 展开命令（`Ctrl+/`、`Ctrl+Shift+/`、`Ctrl+Alt+/`、`Ctrl+Alt+Shift+/`）
- **图片 / GIF**：上传、`Ctrl+V` 粘贴、拖拽到节点；导入 `.xmind` 自动抽取 `resources/` 图片；GIF 原帧保留；按内容哈希存入 `vault/assets/`；点击节点图片或右侧预览图打开全屏灯箱（适应窗口 ↔ 原始大小，Esc 关闭）
- **文字局部富文本**：拖选 / 双击选词 → 右键可 **加粗 / 改颜色 / 添加跳转链接 / 移除链接 / 清除格式**；行内链接同步计入出链 / 反链；一段文字可挂多个链接；F2 / 双击纯文本节点编辑时未改动部分格式保留
- **视频与文档**：mp4 / webm 节点内播放与放大；B 站 / YouTube / mp4 / webm 直链生成播放卡片；Markdown / TXT / PDF / Word(.docx) 上传或拖到节点后在线阅读（旧 `.doc` 只能下载）

### 跳转、反向链接与知识网络
- 节点 → 节点链接（同文件 / 跨文件），链接目标搜索补全；出链面板点击跳转
- 反向链接面板列出所有引用它的节点，可点击 / Shift+点击打开
- 跳转历史前进后退（行内链接会记住来源节点）
- 目标节点或整图删除时自动清理链接
- **Neuron 网络图**（`/graph`，独立窗口）：
  - 全部 Neuron 的所有节点 + 层级连线（可关）+ 知识链接边（带方向箭头）
  - 自写轻量力导向布局（无第三方依赖），支持拖节点、拖画布平移、滚轮缩放、适配
  - 按 Neuron 颜色分组；左下角图例点击可显示 / 隐藏某张 Neuron
  - 搜索（标题 / 备注 / 标签）高亮匹配并回车定位；`F` 聚焦选中神经元 / 再按适配全部
  - 单击节点看详情（所属 Neuron、备注片段、标签、知识连接列表）；点击连接行跳过去
  - 详情按钮：在打开它的窗口定位该节点、🔗 链到宿主窗当前选中节点、↗ 在新参考窗打开
  - 数据通过 SSE 实时刷新（保留已有节点位置）
  - 窗口拖窄（< 760px）时详情浮层显示

### 跨文件全局搜索
- 顶栏搜索框（`Ctrl+K`）检索所有 Neuron 的节点标题 + 备注 + 标签
- 结果带命中徽标、所属 Neuron、备注片段；普通点击当前窗口跳转，Shift+点击新窗口打开
- 链接选择器复用同一套搜索

### 备份与搬家
- 顶栏「导出」打包全部 Neuron + 所有图片 / 视频 / 文档为单个 `.mlpack`；侧栏每张图悬停 ⬇ 单独导出该图
- 顶栏「恢复」上传 `.mlpack`：附件按哈希落盘，同名图覆盖、新图追加，跨图链接自动校验

### 数据与存储
- 每张图一个文件：`vault/<标题>-<4位ID>.mind.json`，UTF-8、缩进 JSON；原子写入（tmp + rename），0.5s 防抖自动保存
- 附件存 `vault/assets/<sha256前20位>.<ext>`（按内容去重）
- 导入 `.xmind`（新版 zip + content.json）：保留标题 / 备注 / 标签 / 超链接 / 内部图片，多画布拆成多张图
- 所有编辑请求带 `X-MindLink-Client`（每窗口一个 UUID），服务端 SSE 广播时跳过来源窗口

### 未做 / 后续
- 悬停预览、未链接提及、标签聚合视图、别名
- 导出 PNG/SVG/Markdown、Markdown 大纲导入、高级搜索语法（tag:/file:/OR）
- 冲突合并（当前是服务端后写覆盖 + 其它窗口自动重读；同一节点同时改可能后保存者胜出）

## 数据格式

```json
{
  "version": 1,
  "id": "m_fa581a18",
  "title": "04 指导思想速查",
  "createdAt": "2026-12-22T00:41:57.206Z",
  "updatedAt": "2026-12-22T00:45:10.000Z",
  "data": {
    "nodeData": {
      "id": "c47f...",
      "topic": "根主题",
      "children": [
        {
          "id": "n1",
          "topic": "带图节点",
          "image": { "url": "/assets/93e3.png", "width": 280, "height": 238 },
          "rich": [{ "t": "带图" }, { "t": "节点", "b": true }],
          "media": [{ "kind": "markdown", "url": "/assets/abc.md", "name": "笔记.md" }]
        }
      ]
    },
    "direction": 1
  },
  "links": {
    "源节点ID": [{ "to": "m_xxxx:a1" }, { "url": "https://example.com" }]
  }
}
```

- `nodeData` 是 Mind Elixir 树结构（`expanded:false` 表示折叠）；`links` 按源节点 ID 存出链，目标 `<图ID>:<节点ID>` 或 URL
- 跳转链接同时写入源节点 `hyperLink`（`mindlink://<图ID>:<节点ID>`）显示 🔗
- `rich` 行内片段：`{t, b?, c?, l?}`（文本 / 加粗 / 颜色 / 链接），拼接等于 `topic`；行内链接同时登记 `links`
- `media` 附件：`{kind, url, name, size?, provider?, title?}`
- `direction` 固定 1；备份包 `.mlpack` = zip（`mindlink-backup.json` + `assets/*`）

## 项目结构

```
server.js                入口（端口 / 数据目录）
server/vault.js          仓库层：读写、链接裁剪、反链、搜索、XMind 导入、知识网络 graph()
server/http.js           静态资源 + JSON API + SSE 多窗口同步事件流
public/index.html        工作窗口骨架（主窗口 / 参考窗口共用）
public/style.css         界面样式
public/app.js            前端交互：编辑、跳转、反链、搜索、导入、参考窗、SSE 同步、聚焦、画布视图
public/rich-runs.js      行内富文本片段纯函数
public/graph.html        知识网络图页面
public/graph.js          网络图渲染、力导向布局、交互、实时刷新
public/graph.css         网络图样式
test/vault.test.js       仓库层测试（rich/media、文档预览、备份往返）
test/http.test.js        接口测试（Range、预览、备份导出恢复）
test/rich.test.js        富文本片段纯函数测试
test/graph.test.js       知识网络数据 / 页面接口 / SSE 广播测试
vault/                   唯一数据源（示例数据）
vault/assets/            图片 / GIF / 视频 / 文档资源
docs/台账.md             踩坑与正确做法台账
```

## HTTP API

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/health` | 健康检查 |
| GET | `/api/events?client=` | SSE 事件流；`map-saved` / `map-created` / `map-deleted` / `maps-reloaded`，跳过来源客户端 |
| GET | `/api/graph` | 全库知识网络：`{maps, nodes, links(层级/知识), counts, externalUrls}` |
| GET | `/api/maps` | Neuron 列表（按更新时间倒序） |
| POST | `/api/maps` | 新建 `{title}` |
| GET | `/api/maps/:id` | 取完整 Neuron + `resolvedLinks` |
| PUT | `/api/maps/:id` | 保存 `{title, data, links}`；请求头 `X-MindLink-Client` 用于跳过自身广播 |
| DELETE | `/api/maps/:id` | 删除并清理引用 |
| GET | `/api/search?q=` | 全库搜索 |
| GET | `/api/backlinks?mapId=&nodeId=` | 反向链接 |
| POST | `/api/assets` | 上传图片/GIF/视频/文档（原始二进制；`Content-Type` + `X-File-Name`） |
| GET | `/assets/:name` | 读取资源（支持 `Range` 206） |
| GET | `/api/asset-preview?file=` | 文档预览（md/docx→HTML、txt→文本、pdf→URL） |
| GET | `/graph` | Neuron 知识网络图页面（`?focus=<图ID:节点ID>` 可选聚焦某个节点） |
| GET | `/api/export?mapId=` | 导出 `.mlpack` |
| POST | `/api/import/backup` | 恢复 `.mlpack` |
| POST | `/api/import/xmind` | 二进制或 `{path}` 导入 xmind |

## 技术选型

- **Mind Elixir 6**：脑图核心（右向逻辑图布局、编辑、折叠、缩放、撤销）
- **fflate**：读取 `.xmind` zip、导出备份包
- **Node 内置 http**：零框架依赖；SSE 用原生 `EventSource` 对接
- **原生 ES Modules**：无打包步骤，改完刷新即生效
- **自写力导向布局**：网络图不需要引入 d3；106 节点场景轻松跑满

## 验证记录（2026-12-22）

- `npm test`：**26/26 通过**（覆盖仓库层存取/富文本/媒体/备份、HTTP 接口、知识网络节点与边去重、`/graph` 页面、SSE 广播及跳过来源窗口）
- 无头 Chrome 端到端（当日最终版）：
  - 大图缩放（267 节点 / 195 张图 / 画布 7248×21009）：`scaleFit` 0.041 → `F` 聚焦 150% 居中（节点居中偏差 0,0）→ 滚轮放大到 190% 仍锚定鼠标位置、图片正常渲染；工具条 `+ / − / 回到中心`、`Ctrl+0` 复位 100% 均正常；`F` 再按一次回到整体视图（再按回到原聚焦位置）
  - 参考窗：顶栏「参考窗」打开独立完整窗口（侧栏 232px、节点面板 300px、可搜索）；直达链接 `/?ref=1&mapId=&nodeId=` 自动选中并 150% 居中聚焦，继续放大不跑飞
  - 去除参考板：顶栏只剩「参考窗 / 网络图 / 新建 / 导入 / 导出 / 恢复」，DOM 中已无 `#refDock` / 嵌入窗格按钮；左侧栏收起（232px→0）与「☰ 库」展开仍正常
  - 网络图独立窗口：267 神经元 / 266 层级线正常渲染，无窗格专用按钮
  - 备份恢复：导出包在全新 vault 恢复后脑图 / 富文本 / 附件 / 跨图链接全部可用（历史验证保留）
