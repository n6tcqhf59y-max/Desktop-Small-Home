import os, subprocess, sys
from PIL import Image, ImageDraw, ImageFont

OUT = os.path.dirname(os.path.abspath(__file__))
CHROME = r"C:\Program Files\Google\Chrome\Application\chrome.exe"
SQ = 'M128 14C40 14 14 40 14 128s26 114 114 114 114-26 114-114S216 14 128 14z'  # squircle

ICONS = {}

# 1 暮光：落日壁纸 + 时钟小组件 + 底部 dock
ICONS['01_暮光'] = f'''
<defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1">
<stop offset="0" stop-color="#ffcf7a"/><stop offset=".55" stop-color="#ff7d5c"/><stop offset="1" stop-color="#e2486a"/></linearGradient>
<clipPath id="c"><path d="{SQ}"/></clipPath></defs>
<g clip-path="url(#c)">
<rect width="256" height="256" fill="url(#s)"/>
<circle cx="168" cy="150" r="44" fill="#fff3cf"/>
<path d="M0 182 L58 128 L104 168 L150 120 L214 178 L256 150 V256 H0Z" fill="#a8374f"/>
<path d="M0 214 L70 170 L140 206 L200 180 L256 200 V256 H0Z" fill="#6e2241"/>
</g>
<rect x="40" y="42" width="84" height="50" rx="14" fill="#fff" opacity=".88"/>
<rect x="54" y="56" width="40" height="10" rx="5" fill="#e2486a"/>
<rect x="54" y="72" width="56" height="7" rx="3.5" fill="#f2a08a"/>
<rect x="66" y="198" width="124" height="26" rx="13" fill="#fff" opacity=".55"/>
<g fill="#fff"><circle cx="90" cy="211" r="7"/><circle cx="113" cy="211" r="7"/><circle cx="136" cy="211" r="7"/><circle cx="159" cy="211" r="7"/></g>
'''

# 2 木桌：俯视木纹桌面 + 便利贴 + 咖啡杯
ICONS['02_木桌'] = f'''
<defs><linearGradient id="w" x1="0" y1="0" x2="1" y2="1">
<stop offset="0" stop-color="#d9a066"/><stop offset="1" stop-color="#a5652e"/></linearGradient>
<clipPath id="c"><path d="{SQ}"/></clipPath></defs>
<g clip-path="url(#c)">
<rect width="256" height="256" fill="url(#w)"/>
<g fill="none" stroke="#7a4518" stroke-opacity=".28" stroke-width="4" stroke-linecap="round">
<path d="M0 50 C70 40 150 66 256 46"/><path d="M0 104 C90 92 170 120 256 98"/>
<path d="M0 160 C80 150 160 176 256 152"/><path d="M0 214 C90 204 170 230 256 206"/>
<ellipse cx="190" cy="74" rx="18" ry="7"/></g>
</g>
<g transform="rotate(-8 100 120)">
<rect x="46" y="62" width="104" height="104" rx="6" fill="#ffdc4a"/>
<path d="M46 62 h104 v18 h-104z" fill="#f5c42c"/>
<g stroke="#b88a10" stroke-width="7" stroke-linecap="round"><path d="M64 104h66"/><path d="M64 124h52"/><path d="M64 144h60"/></g>
</g>
<circle cx="182" cy="178" r="36" fill="#fff"/><circle cx="182" cy="178" r="26" fill="#5b3216"/>
<circle cx="174" cy="170" r="7" fill="#8a5a33"/>
<rect x="210" y="170" width="20" height="16" rx="8" fill="none" stroke="#fff" stroke-width="7"/>
'''

# 3 时针台：深色底 + 琥珀色时钟组件 + 天气胶囊
ICONS['03_时针台'] = f'''
<defs><linearGradient id="b" x1="0" y1="0" x2="0" y2="1">
<stop offset="0" stop-color="#30363f"/><stop offset="1" stop-color="#16191e"/></linearGradient></defs>
<path d="{SQ}" fill="url(#b)"/>
<circle cx="128" cy="112" r="66" fill="#1d2127" stroke="#ffb02e" stroke-width="11"/>
<g stroke="#ffb02e" stroke-width="7" stroke-linecap="round" opacity=".7">
<path d="M128 58v10"/><path d="M128 156v10"/><path d="M74 112h10"/><path d="M172 112h10"/></g>
<g stroke-linecap="round"><path d="M128 112 L128 76" stroke="#fff" stroke-width="10"/>
<path d="M128 112 L156 128" stroke="#ffb02e" stroke-width="10"/></g>
<circle cx="128" cy="112" r="8" fill="#fff"/>
<rect x="72" y="194" width="112" height="30" rx="15" fill="#2b3038"/>
<circle cx="96" cy="209" r="9" fill="#ffd24a"/>
<rect x="114" y="204" width="54" height="10" rx="5" fill="#8a929e"/>
'''

# 4 格子铺：奶油底 + 大小不一的彩色组件块（时钟 / 太阳 / 曲线）
ICONS['04_格子铺'] = f'''
<path d="{SQ}" fill="#fff4e3"/>
<rect x="40" y="40" width="94" height="108" rx="18" fill="#ff6b57"/>
<circle cx="87" cy="94" r="30" fill="none" stroke="#fff" stroke-width="9"/>
<path d="M87 94V76M87 94l12 8" stroke="#fff" stroke-width="8" stroke-linecap="round"/>
<rect x="142" y="40" width="74" height="50" rx="16" fill="#18b39b"/>
<circle cx="179" cy="65" r="14" fill="#ffe066"/>
<rect x="142" y="98" width="74" height="50" rx="16" fill="#ffc63a"/>
<rect x="154" y="114" width="50" height="8" rx="4" fill="#fff"/><rect x="154" y="128" width="34" height="8" rx="4" fill="#fff" opacity=".7"/>
<rect x="40" y="156" width="176" height="60" rx="18" fill="#2b2d42"/>
<polyline points="58,200 88,184 112,194 140,170 168,180 198,166" fill="none" stroke="#4ee08a" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/>
'''

# 5 浮岛：等距悬浮绿色台面，上面立着小图标和一棵树（无底板，异形轮廓）
ICONS['05_浮岛'] = '''
<path d="M128 70 L232 128 L128 186 L24 128Z" fill="#7ad98f"/>
<path d="M24 128 L128 186 L128 214 L24 156Z" fill="#3ea865"/>
<path d="M232 128 L128 186 L128 214 L232 156Z" fill="#2c8a50"/>
<path d="M24 156 L128 214 L128 236 Z" fill="#9a6a42"/>
<path d="M232 156 L128 214 L128 236 Z" fill="#7d5333"/>
<g>
<path d="M78 112 l22 -12 l22 12 v24 l-22 12 l-22 -12z" fill="#fff"/><path d="M78 112 l22 12 v24 l-22 -12z" fill="#dfe8e2"/><path d="M100 124 l22 -12 v24 l-22 12z" fill="#c4d4ca"/>
<path d="M120 136 l18 -10 l18 10 v18 l-18 10 l-18 -10z" fill="#ffcf4a"/><path d="M120 136 l18 10 v18 l-18 -10z" fill="#f0b52a"/><path d="M138 146 l18 -10 v18 l-18 10z" fill="#d89a16"/>
</g>
<rect x="171" y="96" width="8" height="30" fill="#7d5333"/>
<circle cx="175" cy="78" r="26" fill="#2fa35a"/><circle cx="166" cy="70" r="10" fill="#5cc97c"/>
<circle cx="70" cy="44" r="10" fill="#fff" opacity=".9"/><circle cx="86" cy="40" r="14" fill="#fff" opacity=".9"/><circle cx="104" cy="46" r="9" fill="#fff" opacity=".9"/>
'''

# 6 夜窗：显示器造型，屏幕里是深青夜空 + 月牙星星
ICONS['06_夜窗'] = '''
<defs><linearGradient id="n" x1="0" y1="0" x2="0" y2="1">
<stop offset="0" stop-color="#0b3a46"/><stop offset="1" stop-color="#14707a"/></linearGradient></defs>
<path d="M104 196 h48 l10 30 h-68z" fill="#3a434f"/>
<rect x="70" y="222" width="116" height="14" rx="7" fill="#2a313a"/>
<rect x="18" y="34" width="220" height="166" rx="26" fill="#252b33"/>
<rect x="32" y="48" width="192" height="138" rx="14" fill="url(#n)"/>
<path d="M176 74 a30 30 0 1 0 22 52 a26 26 0 1 1 -22 -52z" fill="#ffe28a"/>
<g fill="#fff"><circle cx="70" cy="76" r="4"/><circle cx="104" cy="98" r="3"/><circle cx="140" cy="70" r="3.5"/><circle cx="86" cy="130" r="2.5"/></g>
<path d="M32 160 C80 140 120 170 160 152 C190 140 210 150 224 146 V172 a14 14 0 0 1 -14 14 H46 a14 14 0 0 1 -14 -14z" fill="#062a33"/>
'''

# 7 桌面小家：橙色小房子，窗户是桌面图标格
ICONS['07_桌面小家'] = '''
<defs><linearGradient id="h" x1="0" y1="0" x2="0" y2="1">
<stop offset="0" stop-color="#ff9a4d"/><stop offset="1" stop-color="#f25c2a"/></linearGradient></defs>
<rect x="170" y="44" width="26" height="50" rx="4" fill="#c2431b"/>
<path d="M128 22 L238 116 a10 10 0 0 1 -7 17 H25 a10 10 0 0 1 -7 -17Z" fill="#d84a1e"/>
<path d="M44 120 H212 V214 a18 18 0 0 1 -18 18 H62 a18 18 0 0 1 -18 -18Z" fill="url(#h)"/>
<rect x="80" y="134" width="96" height="84" rx="16" fill="#fff4ea"/>
<rect x="92" y="146" width="32" height="26" rx="7" fill="#ff7a3d"/><rect x="132" y="146" width="32" height="26" rx="7" fill="#2bb59a"/>
<rect x="92" y="180" width="32" height="26" rx="7" fill="#ffc63a"/><rect x="132" y="180" width="32" height="26" rx="7" fill="#4a90e2"/>
'''

# 8 桌角：薄荷底 + 显示器 + 盆栽 + 桌沿
ICONS['08_桌角'] = f'''
<defs><linearGradient id="m" x1="0" y1="0" x2="0" y2="1">
<stop offset="0" stop-color="#d8f7ea"/><stop offset="1" stop-color="#9fe2c4"/></linearGradient>
<clipPath id="c"><path d="{SQ}"/></clipPath></defs>
<path d="{SQ}" fill="url(#m)"/>
<g clip-path="url(#c)"><rect x="0" y="184" width="256" height="72" fill="#c98a52"/><rect x="0" y="184" width="256" height="10" fill="#e0a86e"/></g>
<rect x="36" y="70" width="128" height="88" rx="12" fill="#2b313a"/>
<rect x="46" y="80" width="108" height="66" rx="6" fill="#5fd0b0"/>
<rect x="54" y="88" width="16" height="14" rx="4" fill="#fff"/><rect x="54" y="108" width="16" height="14" rx="4" fill="#fff" opacity=".8"/>
<path d="M92 158h16l6 26h-28z" fill="#2b313a"/>
<path d="M196 150 C170 120 168 96 184 76 C190 104 200 120 196 150z" fill="#2f9e5a"/>
<path d="M200 150 C214 116 230 104 236 92 C240 120 226 140 200 150z" fill="#45b86d"/>
<path d="M194 152 C180 136 160 130 150 132 C160 148 176 154 194 152z" fill="#3aa864"/>
<path d="M174 148 h48 l-6 40 h-36z" fill="#e0703f"/>
'''

# 9 桌印：朱红印章 + 楷体「桌」
ICONS['09_桌印'] = '''
<rect x="22" y="22" width="212" height="212" rx="30" fill="#d23a2c"/>
<rect x="38" y="38" width="180" height="180" rx="18" fill="none" stroke="#fff3e8" stroke-width="7"/>
<text x="128" y="176" text-anchor="middle" font-size="150" font-family="KaiTi, STKaiti, SimSun, serif" font-weight="700" fill="#fff3e8">桌</text>
'''

# 10 绿野：蓝天绿丘经典壁纸 + 左侧一列桌面图标
ICONS['10_绿野'] = f'''
<defs><linearGradient id="k" x1="0" y1="0" x2="0" y2="1">
<stop offset="0" stop-color="#2f8ff0"/><stop offset="1" stop-color="#bfe6ff"/></linearGradient>
<linearGradient id="g" x1="0" y1="0" x2="0" y2="1">
<stop offset="0" stop-color="#7fd14a"/><stop offset="1" stop-color="#2f8f2a"/></linearGradient>
<clipPath id="c"><path d="{SQ}"/></clipPath></defs>
<g clip-path="url(#c)">
<rect width="256" height="256" fill="url(#k)"/>
<g fill="#fff" opacity=".9"><circle cx="160" cy="70" r="18"/><circle cx="184" cy="62" r="24"/><circle cx="208" cy="72" r="16"/><rect x="150" y="70" width="70" height="18" rx="9"/></g>
<path d="M0 170 C70 120 170 120 256 176 V256 H0Z" fill="url(#g)"/>
</g>
<g fill="#fff"><rect x="42" y="50" width="30" height="30" rx="8"/><rect x="42" y="92" width="30" height="30" rx="8" opacity=".9"/><rect x="42" y="134" width="30" height="30" rx="8" opacity=".8"/></g>
'''

NAMES = {k: k.split('_', 1)[1] for k in ICONS}

def render(key, svg):
    html = os.path.join(OUT, key + '.html')
    png = os.path.join(OUT, key + '.png')
    with open(html, 'w', encoding='utf-8') as f:
        f.write('<!doctype html><meta charset="utf-8"><style>html,body{margin:0;background:transparent}</style>'
                f'<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 256 256">{svg}</svg>')
    subprocess.run([CHROME, '--headless=new', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=1',
                    '--default-background-color=00000000', '--window-size=512,512',
                    '--screenshot=' + png, 'file:///' + html.replace('\\', '/')], check=True,
                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    im = Image.open(png).convert('RGBA').crop((0, 0, 512, 512)).resize((256, 256), Image.LANCZOS)
    im.save(png)
    im.save(os.path.join(OUT, key + '.ico'), sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
    return im

ims = [render(k, v) for k, v in ICONS.items()]

# 预览图：上排 256 大图 + 名字，下排 48/32/16 小图检查小尺寸辨识度
font = ImageFont.truetype(r'C:\Windows\Fonts\msyh.ttc', 28)
W, H = 300, 420
sheet = Image.new('RGBA', (W * 5, H * 2), (238, 240, 244, 255))
d = ImageDraw.Draw(sheet)
for i, (k, im) in enumerate(zip(ICONS, ims)):
    x, y = (i % 5) * W, (i // 5) * H
    sheet.alpha_composite(im, (x + 22, y + 20))
    d.text((x + W // 2, y + 300), f'{i+1}. {NAMES[k]}', fill=(30, 30, 30), font=font, anchor='mm')
    sx = x + 60
    for s in (48, 32, 16):
        sheet.alpha_composite(im.resize((s, s), Image.LANCZOS), (sx, y + 350 + (48 - s) // 2))
        sx += s + 30
sheet.save(os.path.join(OUT, 'preview.png'))
print('ok')
