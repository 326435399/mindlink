# 参与贡献（CONTRIBUTING）

感谢你愿意改进 Weave。提 Issue、写文档、修 Bug、加功能都欢迎。

## 反馈问题

在 [Issues](https://github.com/326435399/mindlink/issues) 新建问题，尽量附上：

- Weave 版本号（`更多 ▾ → 使用说明` 或在 `package.json` 查看）与 Windows 版本；
- 复现步骤：从哪个窗口、选中什么、点了哪个按钮，期望什么、实际什么；
- 截图或录屏（有的话最好）；
- 控制台报错（桌面版按 `Ctrl+Shift+I` 打开开发者工具，Console 面板复制红色报错）。

## 开发环境

- Windows 10/11 x64，[Node.js](https://nodejs.org/) 20 及以上（开发机使用 Node 22）；
- 安装依赖：`npm install`
- 开发运行：`npm start`（只监听 `127.0.0.1:5178`，用于调试与自动化测试）或 `npm run desktop`（Electron 桌面版）
- 打包安装包：`npm run dist:win` → `dist/Weave-<版本>-win-x64.exe`

## 测试

提交前请确保下面三类都通过：

```bash
npm test                 # 单元 / 接口测试（node --test，秒级）
npm run test:e2e         # 全量端到端（Puppeteer，需要本机 Chrome；首次约 8–10 分钟）
npm run test:e2e:desktop # 桌面版冒烟（需先 npm run dist:win）
```

- 端到端测试默认写到 `kb/`（已忽略，不进仓库），不会弄脏工作区；
- 修 Bug 请尽量补一条能复现的测试：纯函数放 `test/*.test.js`，界面流程放 `tools/e2e-full.mjs` 的对应步骤。

## 代码约定

- **零构建**：前端是原生 ES Modules，直接改 `public/` 刷新即可；服务端是 Node 内置 `http`，无框架。
- **核心逻辑尽量写成纯函数模块**（如 `public/shortcuts.js`、`public/rich-runs.js`、`public/badge-logic.js`），方便单测；DOM 与网络留在 `public/app.js`。
- **数据格式**：`docs/开发文档.md` 记录了 `.mind.json` 字段、项目结构、HTTP API 与既有交互约定；加字段请同步更新该文档，并确保旧文件仍可打开。
- **本地优先与安全**：服务只绑 `127.0.0.1`；不要把用户数据、本机绝对路径、个人知识库写进代码或测试夹具。
- **界面文案**：中文为主；界面图标用 `public/icons/ui-*.png`（soft-clay 风格），不要在界面文案里加 emoji（`npm test` 的图标测试会检查）。

## 提交与 Pull Request

- 小步提交：一次提交只做一件事，提交信息用中文写清「改了什么、为什么」，例如 `fix(link): 修正跨窗口建链时的 toast 被同步提示覆盖`。
- PR 请描述：问题背景、改动点、验证方式（贴 `npm test` 与相关端到端步骤结果）、是否更新了文档。
- 新增版本号改动时，请同步更新 `CHANGELOG.md`。

## 许可

提交贡献即表示你同意你的代码以 [MIT License](LICENSE) 随本项目发布。
