# kimi-stats-widget — 输入框速度与缓存命中率小组件

在 Kimi Code Desktop 输入框下方工具栏（“必要时询问”与模型选择器之间）显示：

- **输出速度**：`⚡ 42.3 tok/s`，生成过程中实时更新（基于流式文本增量的滑动窗口估算，并在每步结束时用真实 `output tokens / 流式时长` 校准并显示最终速度）。
- **缓存命中率**：`缓存 87%`，本对话累计 `input_cache_read / (input_other + input_cache_read + input_cache_creation)`，每轮对话结束后更新。

## 通过插件系统统一管理

插件已按 Kimi Code 插件规范打包，安装后会出现在 **设置 → 插件 → 我的插件** 中（显示名“输入框速度与缓存命中率”），可以：

- 打开/关闭开关：关闭后小组件会在约 1.5 秒内自动隐藏，重新打开后恢复，无需重启；
- 卸载：从插件列表移除后小组件自动隐藏（`node install.mjs --uninstall` 会同时清理前端注入）。

实现方式：`hooks/sync-desktop.*` 作为插件 Hook（`SessionStart` / `UserPromptSubmit`）在插件启用期间保持前端注入同步；注入脚本以同步方式放在 `<head>` 最前面（早于应用主模块执行），每 1.5 秒通过插件状态接口检查启用状态，未启用或未安装时不显示。桌面端渲染进程运行在 `app://renderer` 下，脚本会自动从 `kimi_origin` 参数 / `kimi-desktop-server-origin` 解析本地服务地址，并监听 WebSocket 子协议与请求头以兼容 Web 端认证。

## 在其他电脑上安装（免命令行）

支持 `设置 → 插件 → 我的插件 → 安装自定义插件` 的三种来源：

1. **GitHub 公开仓库**：仓库根目录包含本目录文件（`kimi.plugin.json` 在根）。安装框填写 `https://github.com/<owner>/<repo>`（如默认网络访问 github.com 受限，可填 `https://github.com/<owner>/<repo>/tree/<branch>`，应用会直接走 codeload.github.com 下载）。
2. **HTTPS zip 直链**：把 `kimi-stats-widget.zip` 上传到任意可直连的 HTTPS 地址（对象存储、服务器等），安装框填写该链接。zip 内顶层为单个 `kimi-stats-widget/` 目录，应用会自动定位其中的 `kimi.plugin.json`。
3. **本地目录**：把 `kimi-stats-widget/` 目录拷到目标电脑，安装框填写该目录的绝对路径。

安装后：

- 在任意会话里发送一条消息（或新开会话），`UserPromptSubmit` / `SessionStart` Hook 会自动把前端脚本写入 Kimi Code 的 `resources/desktop-dist/` 并修补 `index.html`；
- 随后**重启 Kimi Code 或按 `Ctrl+R`** 重新加载界面，小组件即出现（首次安装共需一次轻量重载）。
- Hook 命令优先用 `node` 运行 `sync-desktop.mjs`；目标电脑没有 Node.js 时自动回退到 PowerShell（Windows，`sync-desktop.ps1`）或 POSIX sh（macOS/Linux，`sync-desktop.sh`）。
- 若 Kimi Code 安装在需要管理员权限的位置（如 `Program Files`），写入 `resources` 可能失败，此时改用用户级安装目录或以管理员身份运行一次 `node install.mjs`。

## 文件说明

- `kimi.plugin.json`：插件清单（含 `hooks`、`skills`、界面文案）。
- `hooks/sync-desktop.mjs` / `sync-desktop.ps1` / `sync-desktop.sh`：插件 Hook（Node / PowerShell / POSIX sh 三种实现，逻辑一致），在插件启用时把前端脚本同步到 `resources/desktop-dist/` 并确保 `index.html` 已注入 `<script src="/kimi-stats-widget.js"></script>`。
- `assets/kimi-stats-widget.js`：渲染端脚本（WebSocket 帧嗅探 + 插件状态门控 + DOM 挂载 + 插件列表图标替换）。
- `assets/icon.svg`：插件图标（淡蓝紫圆角方块 + 仪表盘/闪电，风格对齐官方插件图标），安装时复制为 `resources/desktop-dist/kimi-stats-widget-icon.svg`。
- `install.mjs`：一键安装 / 卸载（自动定位 Kimi Code、注入前端资源、通过本地服务 API 注册或移除插件）。
- `skills/kimi-stats/SKILL.md`：插件 Skill 说明。

## 命令行用法

```bash
# 安装：注入前端资源 + 注册到插件系统（等价于在设置里安装）
node install.mjs
# 手动指定 Kimi Code 安装目录
node install.mjs --resources "<Kimi Code 安装目录>/resources"
# 只注入前端资源，不注册插件
node install.mjs --no-register
# 卸载：从插件系统移除 + 还原前端资源
node install.mjs --uninstall
```

安装或卸载后需重启 Kimi Code（或在窗口内按 `Ctrl+R` 重新加载界面）。Kimi Code 更新覆盖 `resources/desktop-dist` 后，重新运行 `node install.mjs`；只要插件处于启用状态，会话启动/发送消息时的 Hook 也会自动修复注入。
