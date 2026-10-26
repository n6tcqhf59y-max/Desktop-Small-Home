// 翻页时钟：每张卡片显示两位数，数值变化时上半片向下翻、下半片翻出新值。
// 结构：两块静态半片（上=新值，下=旧值）+ 两块动画翻片（上=旧值折下去，下=新值翻出来）
class FlipCard {
  constructor() {
    this.el = document.createElement('div');
    this.el.className = 'flip';
    this.el.innerHTML = `<div class="half top"><span></span></div><div class="half bottom"><span></span></div>`;
    this.top = this.el.querySelector('.half.top span');
    this.bottom = this.el.querySelector('.half.bottom span');
    this.value = null;
  }
  set(v) {
    if (v === this.value) return;
    const old = this.value;
    this.value = v;
    this.top.textContent = v;
    if (old === null || document.hidden) { this.bottom.textContent = v; return; }

    const fold = document.createElement('div');
    fold.className = 'half top flap fold';
    fold.innerHTML = `<span>${old}</span>`;
    const unfold = document.createElement('div');
    unfold.className = 'half bottom flap unfold';
    unfold.innerHTML = `<span>${v}</span>`;
    this.el.append(fold, unfold);
    unfold.addEventListener('animationend', () => {
      this.bottom.textContent = v;
      fold.remove(); unfold.remove();
    }, { once: true });
  }
}

const WEEK = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];

function mountClock(body) {
  body.innerHTML = `<div class="date"></div><div class="cards"></div>`;
  const cards = [new FlipCard(), new FlipCard(), new FlipCard()];
  cards.forEach(c => body.querySelector('.cards').appendChild(c.el));
  const date = body.querySelector('.date');
  const pad = n => String(n).padStart(2, '0');
  const tick = () => {
    const n = new Date();
    date.textContent = `${n.getFullYear()}年${n.getMonth() + 1}月${n.getDate()}日 ${WEEK[n.getDay()]}`;
    cards[0].set(pad(n.getHours())); cards[1].set(pad(n.getMinutes())); cards[2].set(pad(n.getSeconds()));
  };
  // 每次都对齐到下一个整秒，避免 setInterval 累积漂移
  let timer;
  const loop = () => { tick(); timer = setTimeout(loop, 1000 - Date.now() % 1000 + 5); };
  loop();
  return () => clearTimeout(timer);
}
