# MindLink · 知识脑图

个人自用的本地脑图笔记工具：**XMind 式的树状脑图布局与文字排版 + Obsidian 式的双向链接、反向链接与跨文件全局搜索**。

- 本地优先：所有数据是本地文件夹里的纯文本 JSON，可用 Git 管理
- 离线单用户：无账号、无云、只监听 `127.0.0.1`
- 零构建前端：Node 内置 `http` 服务 + 原生 ES Modules，无需打包

## 快速开始

```bash
npm install        # 安装 mind-elixir 与 fflate
npm start          # 默认 http://127.0.0.1:5178
npm test           # 运行仓库层 + HTTP 接口测试
```

可选环境变量：

| 变量 | 默认值 | 说明 |
|---|---|---|
| `PORT` | `5178` | 本地端口 |
| `MINDLINK_VAULT` | `./vault` | 脑图数据目录 |

`vault/` 里已经预置了从 `动画管道_Maya到Unity.xmind` 导入的 4 张画布，打开即可体验。不需要的话在左侧列表里删除即可。

## 已实现功能（MVP）

### 脑图编辑（XMind 式）
- 树形节点编辑：新增子节点 / 同级节点、重命名、删除、拖拽移动、折叠展开（Mind Elixir 快捷键：Tab 子节点、Enter 同级、F2 改名、方向键、Ctrl+Z/Y）
- **布局固定为右向逻辑图**（白底卡片 + 灰色细边 + 暖色分支线的 XMind 风格）；库自带的「左向 / 双侧」切换按钮已隐藏，不提供布局切换
- 画布缩放平移、一键适配窗口
- 节点备注（右侧面板编辑，进入全局搜索）
- **节点内嵌图片 / GIF 动图**（图片在文字上方，与 XMind 一致）：
  - 导入 `.xmind` 时自动抽取 `resources/` 里的图片（可含 GIF），按最大 280×240 等比缩放显示
  - 右侧「添加图片 / GIF」选文件；`Ctrl+V` 直接粘贴剪贴板图片；把图片文件拖到节点上
  - 资源按内容哈希存入 `vault/assets/`，GIF 原样保留不动画帧；支持 PNG / JPG / GIF / WebP / SVG / BMP
  - 移除 / 替换图片
- 节点文字 / 样式沿用 Mind Elixir 能力（右键菜单等）

### 跳转与双向链接
- 节点 → 节点链接（同文件 / 跨文件）：右键节点或右侧「添加跳转链接」，搜索任意脑图节点后选中
- 有链接的节点会显示 🔗 图标，点击图标直接跳转；右侧「跳转链接（出链）」列表也可点击
- 跳到目标：自动切图、展开折叠的祖先、居中滚动并高亮脉冲
- 反向链接：「被引用（反向链接）」面板列出哪些图的哪些节点引用了它，可点击跳回
- 跳转历史：顶栏 ← →（后退回到来源节点）
- 链接自动维护：目标节点或整张图被删除时自动清理；支持网页 URL 链接（数据层）

### 跨文件全局搜索
- 顶栏搜索框（`Ctrl+K`），检索所有脑图的节点标题 + 备注 + 标签
- 下拉结果带「标题命中 / 备注命中」徽标、所属图名、备注片段；点击即跳转并定位
- 链接选择器复用同一套搜索

### 数据与存储
- 每张图一个文件：`vault/<标题>-<4位ID>.mind.json`，UTF-8、缩进 JSON，Git 友好
- 原子写入（临时文件 + rename），编辑后 0.5s 防抖自动保存，失焦切换时强制落盘
- 导入 `.xmind`（XMind 新版 zip + content.json）：文件选择或 `POST /api/import/xmind`
- 导入时保留标题 / 备注 / 标签 / 超链接；多画布拆成多张图

### 未做 / 后续
- **视频嵌入**：素材层已可存放 mp4/webm（`vault/assets`），节点内播放器与 UI 留到下一步
- 多标签页 / 多窗口、悬停预览、未链接提及、标签聚合视图、关系图谱
- 导出 PNG/SVG/Markdown、Markdown 大纲导入、别名、高级搜索语法（tag:/file:/OR）
- 中文菜单里 Mind Elixir 自身菜单语言已是中文；自带工具栏/快捷键沿用库默认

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
        { "id": "n1", "topic": "带图节点", "image": { "url": "/assets/93e3.png", "width": 280, "height": 238 } }
      ]
    },
    "direction": 1
  },
  "links": {
    "源节点ID": [{ "to": "m_xxxx:a1" }, { "url": "https://example.com" }]
  }
}
```

- `nodeData` 是 Mind Elixir 树结构；`links` 按源节点 ID 存出链，目标写成 `<图ID>:<节点ID>` 或 URL
- 跳转链接同时写入源节点的 `hyperLink`（`mindlink://<图ID>:<节点ID>`）用于显示 🔗
- 图片存 `vault/assets/<sha256前20位>.<ext>`（按内容去重），节点用 `image: {url,width,height}` 引用；`width/height` 是等比缩放到最大 280×240 后的展示尺寸
- `direction` 固定为 1（右向逻辑图）

## 项目结构

```
server.js                入口（端口 / 数据目录）
server/vault.js          仓库层：读写、链接裁剪、反链、搜索、XMind 导入
server/http.js           静态资源 + JSON API
public/index.html        页面骨架
public/style.css         界面样式
public/app.js            前端交互：编辑、跳转、反链、搜索、导入
test/vault.test.js       仓库层测试
test/http.test.js        接口测试
vault/                   数据目录（示例数据）
vault/assets/            节点图片 / GIF / 视频资源
docs/台账.md             踩坑与正确做法台账
```

## HTTP API

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/health` | 健康检查 |
| GET | `/api/maps` | 脑图列表（按更新时间倒序） |
| POST | `/api/maps` | 新建 `{title}` |
| GET | `/api/maps/:id` | 取完整脑图 + `resolvedLinks` |
| PUT | `/api/maps/:id` | 保存 `{title, data, links}`，返回裁剪后的链接 |
| DELETE | `/api/maps/:id` | 删除脑图并清理引用 |
| GET | `/api/search?q=` | 全库搜索 |
| GET | `/api/backlinks?mapId=&nodeId=` | 反向链接 |
| POST | `/api/assets` | 上传图片/GIF（原始二进制；`Content-Type` + `X-File-Name`），返回 `{url,width,height}` |
| GET | `/assets/:name` | 读取已上传资源 |
| POST | `/api/import/xmind` | 二进制体（octet-stream）或 `{path}` 导入 xmind（含内部图片） |

## 技术选型

- **Mind Elixir 6**：框架无关的脑图核心，默认即 MindNode/XMind 式右向布局，自带你需要的编辑、折叠、缩放、撤销
- **fflate**：读取 `.xmind` zip 包（只用到 unzip）
- **Node 内置 http**：无 Express，个人工具够用且零依赖维护
- **原生 ES Modules**：无打包步骤，改完即生效（`npm run dev` 可热重启）

## 验证记录（2026-12-22）

- `npm test`：11/11 通过（仓库层 8 + 接口 3）
- 无头 Chrome 端到端走通：选中节点 → 写备注 → 搜目标节点建跨图链接 → 点 🔗 / 点链接行跳转 → 显示反链 → 点反链跳回来源 → 后退前进 → 全局搜索跳转 → 新建脑图 → 上传导入 `.xmind` → 移除链接
- 图片链路走通：带图 `.xmind` 导入（`抓帧工具的问题.xmind` 的 4 张 PNG 抽到 `vault/assets` 并在节点上方显示）→ 右侧选择 GIF 嵌入 → `Ctrl+V` 粘贴图片 → 移除图片 → 刷新后导入的图片仍在
- 布局固定为右向逻辑图（隐藏左向/双侧切换按钮），白底卡片 + 灰色细边 + 暖色分支线
