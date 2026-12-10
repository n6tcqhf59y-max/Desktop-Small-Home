const path = require('path');

/* Windows 开机项写在 HKCU\Software\Microsoft\Windows\CurrentVersion\Run。
 * Electron 44 的 AddQuoteForArg（shell/common/command_line_util_win.cc）遇到
 * 反斜杠、空格、引号才会加引号，反斜杠只在引号前或结尾才成对转义。这里照这个规则
 * 拼出注册表里的命令行，方便对照，也避免自己再套一层引号。 */
function quoteWinArg(arg) {
  if (!/[ \\"]/.test(arg)) return arg;
  let out = '"';
  for (let i = 0; i < arg.length; i++) {
    const c = arg[i];
    if (c === '\\') {
      let end = i + 1;
      while (end < arg.length && arg[end] === '\\') end++;
      let n = end - i;
      if (end === arg.length || arg[end] === '"') n *= 2;
      out += '\\'.repeat(n);
      i = end - 1;
    } else if (c === '"') {
      out += '\\"';
    } else {
      out += c;
    }
  }
  return out + '"';
}

function assertAbs(p, what) {
  if (typeof p !== 'string' || !path.win32.isAbsolute(p))
    throw new Error(`${what} must be an absolute path`);
}

/* 开发态（启动桌面.vbs / npm start）把项目目录传给 electron，process.defaultApp 为 true。
 * 品牌化后的可执行文件叫 DeskHome.exe。Electron 用文件名判断 app.isPackaged：
 * 不是 electron.exe 就当成已打包。按 isPackaged 省略参数时，Run 里只剩 exe。
 * 登录时工作目录不是项目目录，Electron 找不到 package.json，就打开自带欢迎页。
 * 欢迎页命令框是模板 `${execPath} path-to-app`，path-to-app 并不是真正的参数。
 * 真正打包的 exe 不经过 default app，参数留空，由 Electron 启动自己。 */
function loginItemOptions({ defaultApp, execPath, appRoot }) {
  if (!defaultApp) return {};
  assertAbs(execPath, 'executable');
  assertAbs(appRoot, 'app directory');
  return { path: execPath, args: [appRoot] };
}

function sameWinPath(a, b) {
  const norm = p => path.win32.normalize(String(p)).replace(/[\\/]+$/, '').toLowerCase();
  return norm(a) === norm(b);
}

/* Run 项在，但参数里没有项目目录：开机就会进欢迎页。没有 Run 项就别擅自打开。 */
function loginItemNeedsHeal({ defaultApp, launchItems, appRoot }) {
  if (!defaultApp) return false;
  const items = launchItems || [];
  if (!items.length) return false;
  return !items.some(i => (i.args || []).some(a => sameWinPath(a, appRoot)));
}

/* Electron setLoginItemSettings 写入注册表的那一行。路径都是绝对路径，不看 cwd。 */
function loginItemCommand({ defaultApp, execPath, appRoot }) {
  const opts = loginItemOptions({ defaultApp, execPath, appRoot });
  const exe = opts.path || execPath;
  assertAbs(exe, 'executable');
  return [exe, ...(opts.args || [])].map(quoteWinArg).join(' ');
}

module.exports = { quoteWinArg, loginItemOptions, loginItemNeedsHeal, loginItemCommand, sameWinPath };
