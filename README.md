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
- **点击图片放大**：节点内图片或右侧预览图点一下打开全屏灯箱（适应窗口 ↔ 原始大小，Esc / 点外围关闭），GIF 在灯箱里继续播放
- **节点文字局部富文本**：用鼠标选中一段文字 → 右键菜单可 **加粗 / 改颜色 / 添加跳转链接 / 移除链接 / 清除格式**；支持双击选词、拖选跨段
  - 行内链接可点击跳转（按「链接打开方式」设置，见下），一段话里可以挂多个链接
  - 反链：行内链接同时计入节点出链 / 反向链接；编辑文字（F2 / 双击纯文本节点）时未改动部分的格式自动保留
  - 节点右键菜单去掉用不上的「连接 / 双向连接」，改为四个命令：**折叠细分主题 / 展开细分主题 / 折叠所有次级分支 / 展开所有次级分支**（快捷键 `Ctrl+/`、`Ctrl+Shift+/`、`Ctrl+Alt+/`、`Ctrl+Alt+Shift+/`）
- **视频与文档附件**（右侧「视频与文档」）：
  - 视频：上传 mp4 / webm（带 Range 拖动进度），节点内直接播放，`⤢` 放大播放
  - 外部视频链接：B 站视频页、YouTube、mp4 / webm 直链 → 节点里生成可点击卡片，点开在弹窗播放
  - 文档：**Markdown / TXT / PDF / Word(.docx)** 上传或拖到节点上，节点里是文档卡片，点开在线阅读（`.doc` 旧格式只能下载，建议另存为 `.docx`）；支持同时挂多个附件

### 跳转、反向链接与知识链
- 节点 → 节点链接（同文件 / 跨文件）：右侧「添加跳转链接」，搜索任意脑图节点后选中
- 有链接的节点显示 🔗 图标；右侧「跳转链接（出链）」列表也可点击
- 反向链接：「被引用」面板列出哪些图的哪些节点引用了它（节点级链接与行内链接都计入），可点击回看
- 跳转历史：顶栏 ← →（后退回到来源节点；点击行内链接后会记住来源节点）
- 链接自动维护：目标节点或整张图被删除时自动清理
- **链接打开方式**：顶栏「↗ 新窗口 / → 当前窗口」切换（默认新窗口，记忆在浏览器 localStorage）。新窗口模式下点任何链接都在参考窗口打开，不打断主窗口编辑

### 参考窗口 / 参考板（查资料不打断当前学习）
- **参考窗**（独立弹窗，可拖到另一块屏幕）：`/?ref=1&[mapId=&nodeId=]`，打开即聚焦搜索框；窗口内搜索 / 点击链接只在本窗口内跳转，只读查看（含备注、图片、视频、文档、反链）
- **参考板**（主窗口右侧停靠）：顶栏「参考板」打开，可拖左边框调宽度；「＋ 窗格」上下叠放多个参考窗格（iframe，各自独立搜索与浏览）；窗格里 `⤢` 弹成独立窗口、`×` 关闭该窗格
- 链接目标在有参考板时进入第一个窗格；参考板关闭时弹独立参考窗
- **快速建链**：参考窗口 / 窗格顶部「🔗 链到主窗」把当前查看的资料节点直接链接到主窗口选中的节点（主窗口自动保存并刷新出链）

### 备份与搬家
- **导出**：顶栏「导出」打包全部脑图 + 所有图片 / 视频 / 文档附件为单个 `.mlpack`（zip，内含 `mindlink-backup.json`）；左侧每张图悬停的 ⬇ 可单独导出该图及其引用附件
- **恢复**：顶栏「恢复」上传 `.mlpack`，附件按哈希落盘，同名脑图覆盖、新脑图追加，跨图链接自动校验；换电脑拷一个文件即可完整恢复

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
- 悬停预览、未链接提及、标签聚合视图、关系图谱
- 导出 PNG/SVG/Markdown、Markdown 大纲导入、别名、高级搜索语法（tag:/file:/OR）
- 参考窗口与主窗口不实时同步（参考窗只读；主窗口改了内容后刷新对应参考窗即可）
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

- `nodeData` 是 Mind Elixir 树结构（`expanded:false` 表示该节点已折叠）；`links` 按源节点 ID 存出链，目标写成 `<图ID>:<节点ID>` 或 URL
- 跳转链接同时写入源节点的 `hyperLink`（`mindlink://<图ID>:<节点ID>`）用于显示 🔗
- `rich` 是行内富文本片段数组：`{t, b?, c?, l?}`（文本 / 加粗 / 颜色 / 链接 href），拼接后必须等于 `topic`；行内链接同时登记到 `links`
- `media` 是附件数组：`{kind, url, name, size?, provider?, title?}`；`kind` 取 `video / markdown / txt / pdf / docx / doc / url / file`
- 图片 / GIF / 视频 / 文档存 `vault/assets/<sha256前20位>.<ext>`（按内容去重），节点图片用 `image: {url,width,height}` 引用；`width/height` 是等比缩放到最大 280×240 后的展示尺寸
- `direction` 固定为 1（右向逻辑图）；备份包 `.mlpack` = zip（`mindlink-backup.json` + `assets/*`）

## 项目结构

```
server.js                入口（端口 / 数据目录）
server/vault.js          仓库层：读写、链接裁剪、反链、搜索、XMind 导入
server/http.js           静态资源 + JSON API
public/index.html        页面骨架
public/style.css         界面样式
public/app.js            前端交互：编辑、跳转、反链、搜索、导入、参考窗口 / 参考板
public/rich-runs.js      行内富文本片段纯函数（切分、改样式、编辑后 diff 保格式）
test/vault.test.js       仓库层测试（含 rich/media、文档预览、备份往返）
test/http.test.js        接口测试（含 Range、文档预览、备份导出恢复）
test/rich.test.js        富文本片段纯函数测试
vault/                   数据目录（示例数据）
vault/assets/            图片 / GIF / 视频 / 文档资源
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
| POST | `/api/assets` | 上传图片/GIF/视频/文档（原始二进制；`Content-Type` + `X-File-Name`），返回 `{url,kind,width,height,docKind?}` |
| GET | `/assets/:name` | 读取已上传资源（支持 `Range` 206，视频可拖进度） |
| GET | `/api/asset-preview?file=` | 文档预览：md→HTML、docx→HTML、txt→文本、pdf→URL；`doc` 返回 415 提示 |
| GET | `/api/export?mapId=` | 导出备份 `.mlpack`（不传 mapId 为全部） |
| POST | `/api/import/backup` | 上传 `.mlpack` 恢复（合并，同名覆盖） |
| POST | `/api/import/xmind` | 二进制体（octet-stream）或 `{path}` 导入 xmind（含内部图片） |

## 技术选型

- **Mind Elixir 6**：框架无关的脑图核心，默认即 MindNode/XMind 式右向布局，自带你需要的编辑、折叠、缩放、撤销
- **fflate**：读取 `.xmind` zip 包（只用到 unzip）
- **Node 内置 http**：无 Express，个人工具够用且零依赖维护
- **原生 ES Modules**：无打包步骤，改完即生效（`npm run dev` 可热重启）

## 验证记录（2026-12-22）

- `npm test`：23/23 通过（仓库层 18 + 接口 5，含富文本纯函数 6 + 备份往返 + 文档预览 + Range）
- 图片灯箱：节点内图片点击放大 → 切换 1:1 → Esc 关闭；右侧预览图同样可点开
- 局部富文本端到端：拖选 → 右键加粗 / 变红 → 右键加行内链接 → 点链接跳转 → 反链 → 后退 → 链接文字内拖选并移除链接 → 清除格式 → F2 编辑保留格式 → 刷新后格式仍在
- 视频 / 文档端到端：Markdown（iframe 渲染）、Word .docx（mammoth 转 HTML）、TXT、mp4（960×540 元数据加载、节点内播放与放大）、B 站外链卡片与嵌入 iframe、刷新后都在
- 参考窗口 / 参考板端到端：主窗口点行内链接弹出新参考窗（主窗口不动）→ 参考窗搜索聚焦与跳转 → 「链到主窗」把目标加到主窗选中节点 → 参考板窗格加载 / 上下双窗格 / 窗格内关闭 / 拖宽 / 收起 → 切「当前窗口」模式跳转与后退 → 「参考窗」空白窗搜索打开
- 备份恢复端到端：导出包在全新 vault 恢复后脑图 / 富文本 / 附件 / 跨图链接全部可用（浏览器 UI 恢复 6 张图通过）
- 无头 Chrome 端到端走通：选中节点 → 写备注 → 搜目标节点建跨图链接 → 点 🔗 / 点链接行跳转 → 显示反链 → 点反链跳回来源 → 后退前进 → 全局搜索跳转 → 新建脑图 → 上传导入 `.xmind` → 移除链接
- 图片链路走通：带图 `.xmind` 导入（`抓帧工具的问题.xmind` 的 4 张 PNG 抽到 `vault/assets` 并在节点上方显示）→ 右侧选择 GIF 嵌入 → `Ctrl+V` 粘贴图片 → 移除图片 → 刷新后导入的图片仍在
- 布局固定为右向逻辑图（隐藏左向/双侧切换按钮），白底卡片 + 灰色细边 + 暖色分支线
