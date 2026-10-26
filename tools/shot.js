// 给任意本地 HTML 截图（支持 WebGL / 动画）：
//   electron tools/shot.js <html路径> <输出png> [宽=1760] [高=600] [等待毫秒=4000]
// 窗口放在屏幕外，不打扰正在用的桌面。
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');

// 第 6 个参数 zoom（默认 1）：页面比屏幕还高时窗口会被系统裁掉，用 0.8 之类缩小后整页截下
const [file, out, w = 1760, h = 600, wait = 4000, zoom = 1] = process.argv.slice(2);
app.setPath('userData', path.join(require('os').tmpdir(), 'desk-shot-tool'));
app.whenReady().then(async () => {
  const win = new BrowserWindow({
    x: -6000, y: -6000, width: Math.round(w * zoom), height: Math.round(h * zoom), useContentSize: true, frame: false, show: true,
    skipTaskbar: true, focusable: false, backgroundColor: '#000',
    // webSecurity 关掉只为本地预览：file:// 图片当 WebGL 纹理会被判跨域
    webPreferences: { backgroundThrottling: false, webSecurity: false },
  });
  win.webContents.on('console-message', (_e, ...a) => console.log('[page]', a.map(String).join(' ')));
  win.webContents.on('render-process-gone', (_e, d) => console.log('[gone]', JSON.stringify(d)));
  win.webContents.setZoomFactor(+zoom);
  await win.loadFile(path.resolve(file));
  win.webContents.setZoomFactor(+zoom);
  await new Promise(r => setTimeout(r, +wait));
  fs.writeFileSync(out, (await win.webContents.capturePage()).toPNG());
  console.log('saved', out);
  app.quit();
});
