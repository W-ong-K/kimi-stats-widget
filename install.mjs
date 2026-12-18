#!/usr/bin/env node
// Installer / uninstaller for the Kimi Code Desktop composer stats widget plugin.
// Usage:
//   node install.mjs                 install: patch desktop renderer + register plugin
//   node install.mjs --resources <resources dir>
//   node install.mjs --no-register   patch desktop renderer only
//   node install.mjs --uninstall     remove plugin + restore desktop renderer
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ID = 'kimi-stats-widget';
const SCRIPT_NAME = 'kimi-stats-widget.js';
const ICON_NAME = 'kimi-stats-widget-icon.svg';
const TAG = `<script src="/${SCRIPT_NAME}"></script>`;
const TAG_RE = /\s*<script[^>]*kimi-stats-widget\.js[^>]*><\/script>/g;
const PROBE_RE = /\s*<script[^>]*__kmc_probe\.js[^>]*><\/script>\s*/g;

function parseArgs(argv) {
  const out = { uninstall: false, noRegister: false, resources: process.env.KIMI_CODE_RESOURCES || null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--uninstall') out.uninstall = true;
    else if (argv[i] === '--no-register') out.noRegister = true;
    else if (argv[i] === '--resources') out.resources = argv[++i];
  }
  return out;
}

function findResourcesFromProcess() {
  if (process.platform !== 'win32') return null;
  try {
    const ps = `Get-Process | Where-Object { $_.ProcessName -like 'Kimi Code*' } | Select-Object -First 1 -ExpandProperty Path`;
    const exe = execSync(`powershell -NoProfile -Command "${ps}"`, { encoding: 'utf8', timeout: 8000 }).trim();
    if (!exe) return null;
    const res = path.join(path.dirname(exe), 'resources');
    if (fs.existsSync(path.join(res, 'desktop-dist', 'index.html'))) return res;
  } catch {}
  return null;
}

function resolveResources(arg) {
  const candidates = [
    arg,
    process.env.KIMI_CODE_RESOURCES,
    findResourcesFromProcess(),
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Kimi Code', 'resources'),
    path.join(process.env.APPDATA || '', 'Kimi Code', 'resources'),
    'C:/Program Files/Kimi Code/resources',
    'C:/Program Files (x86)/Kimi Code/resources',
    '/Applications/Kimi Code.app/Contents/Resources',
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(path.join(c, 'desktop-dist', 'index.html'))) return c;
    if (path.basename(c) === 'desktop-dist' && fs.existsSync(path.join(c, 'index.html'))) return path.dirname(c);
  }
  return null;
}

function findServer() {
  const home = process.env.KIMI_CODE_HOME || path.join(os.homedir(), '.kimi-code');
  const instDir = path.join(home, 'server', 'instances');
  try {
    const files = fs.readdirSync(instDir).filter(f => f.endsWith('.json'));
    let best = null;
    for (const f of files) {
      try {
        const j = JSON.parse(fs.readFileSync(path.join(instDir, f), 'utf8'));
        if (!best || (j.heartbeat_at || 0) > (best.heartbeat_at || 0)) best = j;
      } catch {}
    }
    if (!best) return null;
    const token = fs.readFileSync(path.join(home, 'server.token'), 'utf8').trim();
    return { base: `http://${best.host || '127.0.0.1'}:${best.port}/api/v1`, token };
  } catch {
    return null;
  }
}

async function api(server, method, urlPath, body) {
  const res = await fetch(server.base + urlPath, {
    method,
    headers: { Authorization: 'Bearer ' + server.token, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { ok: res.ok && (!json || json.code === undefined || json.code === 0), status: res.status, json, text };
}

function patchHtml(html, withWidget) {
  let out = html.replace(PROBE_RE, '\n').replace(TAG_RE, '\n');
  if (withWidget) {
    if (!out.includes('</head>')) throw new Error('index.html 中找不到 </head>');
    out = out.replace(/<head(\s[^>]*)?>/i, function (m) { return m + '\n    ' + TAG; });
  }
  return out.replace(/\n\s*\n(\s*<\/head>)/, '\n$1');
}

function patchDesktop(resources, withWidget) {
  const distDir = path.join(resources, 'desktop-dist');
  const indexFile = path.join(distDir, 'index.html');
  const targetScript = path.join(distDir, SCRIPT_NAME);
  const sourceScript = path.join(HERE, 'assets', SCRIPT_NAME);
  const sourceIcon = path.join(HERE, 'assets', 'icon.svg');
  const targetIcon = path.join(distDir, ICON_NAME);
  const backupFile = path.join(distDir, 'index.html.kmc-backup');
  const html = fs.readFileSync(indexFile, 'utf8');
  if (withWidget) {
    if (!fs.existsSync(sourceScript)) throw new Error('缺少 ' + sourceScript);
    if (!fs.existsSync(backupFile)) fs.writeFileSync(backupFile, patchHtml(html, false), 'utf8');
    const patched = patchHtml(html, true);
    fs.copyFileSync(sourceScript, targetScript);
    if (fs.existsSync(sourceIcon)) fs.copyFileSync(sourceIcon, targetIcon);
    if (patched !== html) fs.writeFileSync(indexFile, patched, 'utf8');
  } else {
    const patched = patchHtml(html, false);
    if (patched !== html) fs.writeFileSync(indexFile, patched, 'utf8');
    for (const f of [targetScript, targetIcon, backupFile, path.join(distDir, '__kmc_probe.js')]) {
      try { fs.rmSync(f, { force: true }); } catch {}
    }
  }
}

async function managePlugin(server, install) {
  if (!server) return { skipped: true, reason: '未检测到运行中的 Kimi Code 本地服务（可稍后在 设置 → 插件 中安装/卸载）' };
  const list = await api(server, 'GET', '/plugins');
  const plugins = list.ok && list.json && list.json.data ? list.json.data.plugins || [] : [];
  const entry = plugins.find(p => p.id === PLUGIN_ID);
  if (install) {
    if (entry) return { skipped: false, installed: true, already: true, enabled: entry.enabled };
    const r = await api(server, 'POST', '/plugins', { source: HERE });
    return { skipped: false, installed: r.ok, already: false, error: r.ok ? undefined : r.text.slice(0, 200) };
  }
  if (!entry) return { skipped: false, removed: true, wasInstalled: false };
  const r = await api(server, 'POST', `/plugins/${encodeURIComponent(PLUGIN_ID)}:remove`, {});
  return { skipped: false, removed: r.ok, wasInstalled: true, error: r.ok ? undefined : r.text.slice(0, 200) };
}

const args = parseArgs(process.argv.slice(2));
const resources = resolveResources(args.resources);
const server = args.noRegister ? null : findServer();

if (!args.uninstall) {
  if (!resources) {
    console.error('未找到 Kimi Code 的 resources 目录，请用 --resources 指定，例如：');
    console.error('  node install.mjs --resources "<Kimi Code 安装目录>/resources"');
    process.exit(1);
  }
  patchDesktop(resources, true);
  console.log('已注入前端资源: ' + path.join(resources, 'desktop-dist'));
  const reg = await managePlugin(server, true);
  if (reg.skipped) console.log('插件注册: ' + reg.reason);
  else if (reg.installed) console.log('插件已注册到 Kimi Code 插件系统' + (reg.already ? '（已存在）' : '') + '，可在 设置 → 插件 → 我的插件 中启用/禁用/卸载。');
  else console.error('插件注册失败: ' + (reg.error || '未知错误'));
  console.log('请重启 Kimi Code（或在窗口内按 Ctrl+R 重新加载界面）后生效。');
  console.log('应用更新覆盖 resources 目录后，重新运行本脚本即可；插件启用时也会在会话启动时自动修复。');
} else {
  const reg = await managePlugin(server, false);
  if (reg.skipped) { /* no server */ }
  else if (reg.wasInstalled) console.log(reg.removed ? '插件已从 Kimi Code 插件系统移除。' : '插件移除失败: ' + reg.error);
  else console.log('插件当前未注册。');
  if (resources) { patchDesktop(resources, false); console.log('已还原前端资源: ' + path.join(resources, 'desktop-dist')); }
  console.log('请重启 Kimi Code 生效。');
}
