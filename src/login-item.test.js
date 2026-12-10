const assert = require('assert');
const os = require('os');
const path = require('path');
const { loginItemOptions, loginItemNeedsHeal, loginItemCommand } = require('./login-item');

const EXE = 'C:\\projects-grok\\Desktop_Small_Home\\node_modules\\electron\\dist\\DeskHome.exe';
const ROOT = 'C:\\projects-grok\\Desktop_Small_Home';
const dev = { defaultApp: true, execPath: EXE, appRoot: ROOT };

// CommandLineToArgvW 的够用子集：引号成对，反斜杠只在引号前转义。
function splitWinCmd(cmd) {
  const args = [];
  let cur = '';
  let inQ = false;
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    if (c === '\\') {
      let n = 0;
      while (cmd[i] === '\\') { n++; i++; }
      if (cmd[i] === '"') {
        cur += '\\'.repeat(Math.floor(n / 2));
        if (n % 2 === 1) cur += '"';
        else inQ = !inQ;
      } else {
        cur += '\\'.repeat(n);
        i--;
      }
      continue;
    }
    if (c === '"') { inQ = !inQ; continue; }
    if (c === ' ' && !inQ) {
      if (cur) args.push(cur);
      cur = '';
      continue;
    }
    cur += c;
  }
  if (cur) args.push(cur);
  return args;
}

const cmd = loginItemCommand(dev);
const expected = '"C:\\projects-grok\\Desktop_Small_Home\\node_modules\\electron\\dist\\DeskHome.exe" "C:\\projects-grok\\Desktop_Small_Home"';
assert.strictEqual(cmd, expected);
assert.ok(!cmd.includes('path-to-app'), cmd);

const argv = splitWinCmd(cmd);
assert.deepStrictEqual(argv, [EXE, ROOT]);

const opts = loginItemOptions(dev);
assert.deepStrictEqual(opts, { path: EXE, args: [ROOT] });
assert.ok(path.win32.isAbsolute(opts.path));
assert.ok(path.win32.isAbsolute(opts.args[0]));

// DeskHome.exe 会让 app.isPackaged === true。只要是 default app 启动，参数仍要带上。
assert.strictEqual(path.win32.basename(EXE), 'DeskHome.exe');
assert.notDeepStrictEqual(loginItemOptions(dev), {});

// 真正打包的 exe 不经过 default app，不追加项目目录。
assert.deepStrictEqual(loginItemOptions({ defaultApp: false, execPath: EXE, appRoot: ROOT }), {});
assert.strictEqual(loginItemCommand({ defaultApp: false, execPath: EXE, appRoot: ROOT }), `"${EXE}"`);

// 路径里有空格时仍是两个参数，不依赖启动时的 cwd。
const spacedExe = 'C:\\Users\\Ada\\Desktop Small Home\\node_modules\\electron\\dist\\DeskHome.exe';
const spacedRoot = 'C:\\Users\\Ada\\Desktop Small Home';
const prev = process.cwd();
process.chdir(os.tmpdir());
try {
  const spaced = loginItemCommand({ defaultApp: true, execPath: spacedExe, appRoot: spacedRoot });
  assert.deepStrictEqual(splitWinCmd(spaced), [spacedExe, spacedRoot]);
  assert.ok(!spaced.includes('path-to-app'));
} finally {
  process.chdir(prev);
}

assert.throws(() => loginItemOptions({ defaultApp: true, execPath: EXE, appRoot: 'path-to-app' }));
assert.throws(() => loginItemOptions({ defaultApp: true, execPath: EXE, appRoot: '.' }));

const bad = [{ name: 'my-desktop', path: EXE, args: [], scope: 'user' }];
assert.strictEqual(loginItemNeedsHeal({ defaultApp: true, launchItems: bad, appRoot: ROOT }), true);
assert.strictEqual(loginItemNeedsHeal({
  defaultApp: true,
  launchItems: [{ name: 'my-desktop', path: EXE, args: ['path-to-app'], scope: 'user' }],
  appRoot: ROOT,
}), true);
assert.strictEqual(loginItemNeedsHeal({
  defaultApp: true,
  launchItems: [{ path: EXE, args: [ROOT] }],
  appRoot: ROOT,
}), false);
assert.strictEqual(loginItemNeedsHeal({
  defaultApp: true,
  launchItems: [{ path: EXE, args: [ROOT.toLowerCase() + '\\'] }],
  appRoot: ROOT,
}), false);
assert.strictEqual(loginItemNeedsHeal({ defaultApp: true, launchItems: [], appRoot: ROOT }), false);
assert.strictEqual(loginItemNeedsHeal({ defaultApp: false, launchItems: bad, appRoot: ROOT }), false);

console.log(cmd);
