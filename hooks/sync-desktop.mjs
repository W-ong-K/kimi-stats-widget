// Hook script: keeps the desktop renderer patch in sync while the plugin is enabled.
// Runs on SessionStart (startup|resume) / UserPromptSubmit with cwd = plugin root.
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = process.env.KIMI_PLUGIN_ROOT || path.dirname(HERE);
const SOURCE_SCRIPT = path.join(PLUGIN_ROOT, 'assets', 'kimi-stats-widget.js');
const SCRIPT_NAME = 'kimi-stats-widget.js';
const ICON_NAME = 'kimi-stats-widget-icon.svg';
const SOURCE_ICON = path.join(PLUGIN_ROOT, 'assets', 'icon.svg');
const TAG = '<script src="/' + SCRIPT_NAME + '"></script>';
const TAG_RE = /\s*<script[^>]*kimi-stats-widget\.js[^>]*><\/script>/g;
const CACHE_FILE = path.join(PLUGIN_ROOT, '.resources-path');

function findResources() {
  const candidates = [];
  if (process.env.KIMI_CODE_RESOURCES) candidates.push(process.env.KIMI_CODE_RESOURCES);
  try {
    const cached = fs.readFileSync(CACHE_FILE, 'utf8').trim();
    if (cached && fs.existsSync(path.join(cached, 'desktop-dist', 'index.html'))) return cached;
  } catch {}
  if (process.platform === 'win32') {
    try {
      const ps = "Get-Process | Where-Object { $_.ProcessName -like 'Kimi Code*' } | Select-Object -First 1 -ExpandProperty Path";
      const exe = execSync('powershell -NoProfile -Command "' + ps + '"', { encoding: 'utf8', timeout: 5000 }).trim();
      if (exe) candidates.push(path.join(path.dirname(exe), 'resources'));
    } catch {}
  }
  candidates.push(
    process.env.KIMI_CODE_APP_RESOURCES,
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Kimi Code', 'resources'),
    path.join(process.env.APPDATA || '', 'Kimi Code', 'resources'),
    'C:/Program Files/Kimi Code/resources',
    'C:/Program Files (x86)/Kimi Code/resources',
    '/Applications/Kimi Code.app/Contents/Resources',
  );
  for (const c of candidates) {
    if (!c) continue;
    let found = null;
    if (fs.existsSync(path.join(c, 'desktop-dist', 'index.html'))) found = c;
    else if (path.basename(c) === 'desktop-dist' && fs.existsSync(path.join(c, 'index.html'))) found = path.dirname(c);
    if (found) {
      try { fs.writeFileSync(CACHE_FILE, found, 'utf8'); } catch {}
      return found;
    }
  }
  return null;
}

try {
  try { process.stdin.resume(); } catch {}

  const resources = findResources();
  if (!resources || !fs.existsSync(SOURCE_SCRIPT)) process.exit(0);
  const distDir = path.join(resources, 'desktop-dist');
  const indexFile = path.join(distDir, 'index.html');
  const targetScript = path.join(distDir, SCRIPT_NAME);
  const backupFile = path.join(distDir, 'index.html.kmc-backup');

  const source = fs.readFileSync(SOURCE_SCRIPT, 'utf8');
  let needScript = true;
  try { needScript = fs.readFileSync(targetScript, 'utf8') !== source; } catch {}
  if (needScript) fs.copyFileSync(SOURCE_SCRIPT, targetScript);
  if (fs.existsSync(SOURCE_ICON)) {
    const targetIcon = path.join(distDir, ICON_NAME);
    const iconSrc = fs.readFileSync(SOURCE_ICON, 'utf8');
    let needIcon = true;
    try { needIcon = fs.readFileSync(targetIcon, 'utf8') !== iconSrc; } catch {}
    if (needIcon) fs.copyFileSync(SOURCE_ICON, targetIcon);
  }

  const html = fs.readFileSync(indexFile, 'utf8');
  if (!html.includes(TAG) && html.includes('</head>')) {
    if (!fs.existsSync(backupFile)) fs.writeFileSync(backupFile, html, 'utf8');
    const cleaned = html.replace(TAG_RE, '\n');
    const patched = cleaned.replace(/<head(\s[^>]*)?>/i, function (m) { return m + '\n    ' + TAG; });
    fs.writeFileSync(indexFile, patched, 'utf8');
  }
} catch (e) {
  // Hook failures are fail-open; never disturb the session.
}
process.exit(0);
