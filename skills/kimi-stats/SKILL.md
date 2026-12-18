---
name: kimi-stats
description: 安装、卸载或更新 Kimi Code Desktop 输入框底部工具栏的“输出速度 + 缓存命中率”小组件。
---

# 输入框速度与缓存命中率小组件

该插件在输入框底部工具栏显示模型实时输出速度（tok/s）与本对话累计缓存命中率（每轮结束后更新），并可通过 Kimi Code 的插件系统（设置 → 插件 → 我的插件）启用、禁用或卸载。

- `hooks/sync-desktop.*`（`.mjs` / `.ps1` / `.sh`）：插件启用期间在会话启动 / 提交消息时确保 `resources/desktop-dist` 中的前端注入完整；没有 Node.js 时自动回退到 PowerShell 或 sh。
- `assets/kimi-stats-widget.js`：渲染端脚本，每 1.5 秒检查插件启用状态，禁用或移除后自动隐藏。

## 通过 URL 安装（其他电脑）

在 `设置 → 插件 → 我的插件 → 安装自定义插件` 中填写以下任一来源即可：

- GitHub 公开仓库：`https://github.com/<owner>/<repo>`（或 `/tree/<branch>`）
- HTTPS zip 直链：`https://.../kimi-stats-widget.zip`
- 本地目录绝对路径

安装后在会话中发送一条消息触发 Hook 写入前端资源，再重启 Kimi Code 或按 `Ctrl+R` 生效。

## 操作

```bash
node install.mjs                 # 注入前端资源并注册到插件系统
node install.mjs --resources "<Kimi Code 安装目录>/resources"
node install.mjs --uninstall     # 移除插件并还原前端资源
```

应用更新覆盖 `resources/desktop-dist` 后重新运行 `node install.mjs` 即可，启用状态下 Hook 也会自动修复。
