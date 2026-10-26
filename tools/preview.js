// 天气效果方案的动态预览：左边列出 demos/ 下的方案，点哪个右边就播放哪个。
//   electron tools/preview.js
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');

const DEMOS = path.join(__dirname, '..', 'demos');
app.setPath('userData', path.join(require('os').tmpdir(), 'desk-preview-tool'));

app.whenReady().then(() => {
  const list = fs.readdirSync(DEMOS).filter(d => /^\d\d-/.test(d) && fs.existsSync(path.join(DEMOS, d, 'index.html'))).sort();
  const names = list.map(d => {
    const html = fs.readFileSync(path.join(DEMOS, d, 'index.html'), 'utf8');
    const m = html.match(/name:\s*['"`]([^'"`]+)['"`]/);
    return m ? m[1] : d;
  });
  const page = `<!doctype html><meta charset="utf-8"><title>天气效果方案预览</title>
<style>body{margin:0;display:flex;height:100vh;background:#111;font-family:"Microsoft YaHei UI",sans-serif;color:#ddd}
nav{width:250px;overflow:auto;border-right:1px solid #333}nav div{padding:12px 14px;cursor:pointer;font-size:14px;border-bottom:1px solid #222}
nav div:hover{background:#222}nav div.on{background:#2d4a8a;color:#fff}iframe{flex:1;border:0}</style>
<nav>${names.map((n, i) => `<div data-src="${encodeURI('file:///' + path.join(DEMOS, list[i], 'index.html').replace(/\\/g, '/'))}">${n}</div>`).join('')}</nav>
<iframe></iframe>
<script>const f=document.querySelector('iframe');document.querySelectorAll('nav div').forEach((d,i)=>{d.onclick=()=>{document.querySelectorAll('nav div').forEach(x=>x.classList.remove('on'));d.classList.add('on');f.src=d.dataset.src};if(!i)d.click()});</script>`;
  const tmp = path.join(app.getPath('userData'), 'preview.html');
  fs.mkdirSync(path.dirname(tmp), { recursive: true });
  fs.writeFileSync(tmp, page);
  const win = new BrowserWindow({ width: 2040, height: 680, title: '天气效果方案预览', autoHideMenuBar: true,
    webPreferences: { webSecurity: false } });   // 只为本地预览：允许 iframe 加载 file:// 的方案页和壁纸纹理
  win.loadFile(tmp);
});
app.on('window-all-closed', () => app.quit());
