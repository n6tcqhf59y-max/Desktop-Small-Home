#!/usr/bin/env node
/*
 * 开发运行时的品牌化：让桌面在任务管理器 / 托盘相关的系统界面里显示成「桌面小家」+ 自己的图标，
 * 而不是 Electron 的原子图标（那些位置读的是 exe 的 PE 资源，不是 BrowserWindow 的 icon:）。
 * 做法同文件管理器的 scripts/brand-dev-exe.js：
 *   1. 复制 electron.exe -> DeskHome.exe（运行中的 exe 不能原地覆盖；原文件保留）
 *   2. rcedit 那份副本：写入 appicon.ico 和版本字符串（FileDescription = 任务管理器那一行的名字）
 *   3. node_modules/electron/path.txt 指向副本，npm start 也用它
 * exe 文件名用 ASCII：启动桌面.vbs 按 ANSI 读，不能出现中文。
 * 由 postinstall 调用，重新 npm install 会自动再做一次；DeskHome.exe 已是最新就跳过（--force 强制）。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const DIST = path.join(ROOT, 'node_modules', 'electron', 'dist');
const SRC_EXE = path.join(DIST, 'electron.exe');
const OUT_NAME = 'DeskHome.exe';
const OUT_EXE = path.join(DIST, OUT_NAME);
const PATH_TXT = path.join(ROOT, 'node_modules', 'electron', 'path.txt');
const ICO = path.join(ROOT, 'appicon.ico');
const NAME = '桌面小家';
const RCEDIT = path.join(ROOT, 'node_modules', 'rcedit', 'bin', 'rcedit-x64.exe');

const log = (...a) => console.log('[brand]', ...a);

if (process.platform !== 'win32') { log('not Windows, nothing to do'); process.exit(0); }
for (const [f, what] of [[SRC_EXE, 'electron.exe'], [RCEDIT, 'rcedit'], [ICO, 'appicon.ico']])
  if (!fs.existsSync(f)) { log(`${what} missing, skipping`); process.exit(0); }

try {
  const fresh = fs.existsSync(OUT_EXE) &&
    fs.statSync(OUT_EXE).mtimeMs >= fs.statSync(SRC_EXE).mtimeMs &&
    fs.statSync(OUT_EXE).mtimeMs >= fs.statSync(ICO).mtimeMs;
  if (fresh && !process.argv.includes('--force')) {
    log(`${OUT_NAME} already branded, skipping (pass --force to redo)`);
  } else {
    // rcedit 走 ANSI 文件 API，项目路径里有中文（win桌面）会 "Unable to load file"，先挪到纯 ASCII 临时目录里改
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'brand-'));
    const tmpExe = path.join(tmpDir, 'app.exe');
    const tmpIco = path.join(tmpDir, 'app.ico');
    fs.copyFileSync(SRC_EXE, tmpExe);
    fs.copyFileSync(ICO, tmpIco);
    const version = require(path.join(ROOT, 'package.json')).version;
    execFileSync(RCEDIT, [
      tmpExe,
      '--set-icon', tmpIco,
      '--set-version-string', 'CompanyName', NAME,
      '--set-version-string', 'ProductName', NAME,
      '--set-version-string', 'FileDescription', NAME,
      '--set-version-string', 'InternalName', NAME,
      '--set-version-string', 'OriginalFilename', OUT_NAME,
      '--set-version-string', 'LegalCopyright', NAME,
      '--set-file-version', version,
      '--set-product-version', version,
    ], { stdio: 'inherit' });
    fs.copyFileSync(tmpExe, OUT_EXE);
    fs.rmSync(tmpDir, { recursive: true, force: true });
    log(`${OUT_NAME} branded`);
  }
  if (fs.readFileSync(PATH_TXT, 'utf8').trim() !== OUT_NAME) {
    fs.writeFileSync(PATH_TXT, OUT_NAME);
    log(`path.txt -> ${OUT_NAME}`);
  }
} catch (e) {
  // 品牌化只是外观，失败不该让安装挂掉。最常见是 DeskHome.exe 正在运行——退出桌面后重跑
  log(`branding failed (dev exe stays "Electron"):`, e.message);
}
