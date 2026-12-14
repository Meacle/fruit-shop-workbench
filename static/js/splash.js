import { icon } from "/static/js/icons.js";
import { SPLASH_SKIP_KEY, todayIso } from "/static/js/state.js";

let activeCleanup = null;

export function shouldShowSplashOnBoot() {
  return localStorage.getItem(SPLASH_SKIP_KEY) !== todayIso();
}

export function hideSplash() {
  const root = document.getElementById("splash-root");
  if (!root || root.classList.contains("hidden")) return;
  const overlay = root.querySelector(".splash-overlay");
  if (activeCleanup) {
    activeCleanup();
    activeCleanup = null;
  }
  if (overlay) {
    overlay.classList.add("is-leaving");
    setTimeout(() => {
      root.className = "hidden";
      root.innerHTML = "";
    }, 400);
  } else {
    root.className = "hidden";
    root.innerHTML = "";
  }
}

export function showSplash(meta = {}) {
  const root = document.getElementById("splash-root");
  if (!root) return;
  if (activeCleanup) {
    activeCleanup();
    activeCleanup = null;
  }

  const skippedToday = localStorage.getItem(SPLASH_SKIP_KEY) === todayIso();
  const marketDate = meta.marketDate || todayIso();

  root.className = "";
  root.innerHTML = `
    <div class="splash-overlay" role="dialog" aria-modal="true" aria-label="TATA果物商店交互启动页">
      <div class="splash-bento">

        <!-- Tile 1 (Left Top 2 Rows): 剥橘子交互卡片 -->
        <div class="bezel-shell tile-orange" style="--tile-idx: 0;">
          <div class="bezel-core core-orange" id="splash-peel-card" tabindex="0" role="button" aria-label="悬停或点击剥开橘子">
            <div class="flex items-center justify-between gap-2">
              <span class="text-xs font-bold tracking-wider uppercase" style="color: rgba(255,250,243,0.85);">FRESH CITRUS</span>
              <span id="peel-status-pill" class="px-2.5 py-0.5 rounded-full text-xs font-semibold" style="background: rgba(255,255,255,0.2); color: #fffaf3;">
                悬停 / 点击剥橘子
              </span>
            </div>

            <div class="peel-stage my-2" aria-hidden="true">
              <!-- Micro Citrus Juice Sparkles -->
              <span class="juice-spark" style="--dx: -84px; --dy: -54px;"></span>
              <span class="juice-spark" style="--dx: 86px; --dy: -48px;"></span>
              <span class="juice-spark" style="--dx: -76px; --dy: 62px;"></span>
              <span class="juice-spark" style="--dx: 78px; --dy: 58px;"></span>
              <span class="juice-spark" style="--dx: 0px; --dy: -94px;"></span>
              <span class="juice-spark" style="--dx: -98px; --dy: 6px;"></span>
              <span class="juice-spark" style="--dx: 96px; --dy: 10px;"></span>
              <span class="juice-spark" style="--dx: 28px; --dy: -86px;"></span>

              <svg width="210" height="210" viewBox="0 0 220 220" fill="none">
                <!-- Inner Juicy Tangerine Flesh (Revealed on Peel) -->
                <g class="peel-flesh" transform-origin="110 116">
                  <circle cx="110" cy="116" r="72" fill="#FFF3D6" stroke="#F8D286" stroke-width="4"/>
                  <g fill="#FF942E">
                    <path d="M110 116 L110 50 A66 66 0 0 1 154 68 Z"/>
                    <path d="M110 116 L158 72 A66 66 0 0 1 174 114 Z"/>
                    <path d="M110 116 L174 120 A66 66 0 0 1 156 162 Z"/>
                    <path d="M110 116 L152 166 A66 66 0 0 1 112 182 Z"/>
                    <path d="M110 116 L106 182 A66 66 0 0 1 64 164 Z"/>
                    <path d="M110 116 L60 160 A66 66 0 0 1 44 118 Z"/>
                    <path d="M110 116 L44 112 A66 66 0 0 1 62 70 Z"/>
                    <path d="M110 116 L66 66 A66 66 0 0 1 106 50 Z"/>
                  </g>
                  <circle cx="110" cy="116" r="10" fill="#FFF8E8"/>
                  <circle cx="94" cy="84" r="3" fill="#FFD38A" opacity="0.85"/>
                  <circle cx="136" cy="94" r="3" fill="#FFD38A" opacity="0.85"/>
                  <circle cx="134" cy="140" r="3" fill="#FFD38A" opacity="0.85"/>
                  <circle cx="88" cy="142" r="3" fill="#FFD38A" opacity="0.85"/>
                </g>

                <!-- 4 Peelable Outer Citrus Rind Petals -->
                <path class="peel-petal peel-petal-tl" d="M110 42 C68 42 36 74 36 116 L110 116 Z" fill="#D9520E" stroke="#F89A4B" stroke-width="2"/>
                <path class="peel-petal peel-petal-tr" d="M110 42 C152 42 184 74 184 116 L110 116 Z" fill="#E86217" stroke="#F89A4B" stroke-width="2"/>
                <path class="peel-petal peel-petal-bl" d="M36 116 C36 158 68 190 110 190 L110 116 Z" fill="#C9490B" stroke="#F89A4B" stroke-width="2"/>
                <path class="peel-petal peel-petal-br" d="M184 116 C184 158 152 190 110 190 L110 116 Z" fill="#DC5812" stroke="#F89A4B" stroke-width="2"/>

                <!-- Top Stem & Leaf -->
                <path d="M110 42 C110 26 126 16 146 22 C137 37 123 44 110 42 Z" fill="#2F855A"/>
                <path d="M110 42 C106 30 98 25 89 27 C95 38 103 43 110 42 Z" fill="#48BB78"/>
                <circle cx="110" cy="43" r="5" fill="#7C311F"/>
              </svg>
            </div>

            <div>
              <div class="text-xl font-extrabold tracking-tight">当季精品柑橘直采</div>
              <p class="text-xs m-0 mt-1" style="color: rgba(255,250,243,0.88);">
                每日凌家塘果品区实盘行情联动，严选糖度与鲜度
              </p>
            </div>
          </div>
        </div>

        <!-- Tile 2 (Center Top): 柠檬黄 TATA 品牌徽章卡 -->
        <div class="bezel-shell tile-lemon" style="--tile-idx: 1;">
          <div class="bezel-core core-lemon">
            <div class="flex items-center justify-between gap-2">
              <span class="text-xs font-extrabold tracking-widest uppercase">TATA FRUIT STUDIO</span>
              <span class="px-2.5 py-0.5 rounded-full text-xs font-bold num" style="background: rgba(54,37,18,0.1); color: #362512;">
                行情基准 ${marketDate}
              </span>
            </div>
            <div class="flex items-end justify-between gap-3">
              <div>
                <div class="text-2xl font-black tracking-tight leading-tight">一口鲜甜，全店透明</div>
                <p class="text-xs m-0 mt-1.5 font-medium" style="color: rgba(54,37,18,0.78);">
                  单文件本地账本 · 毫秒级响应 · 离线稳定运行
                </p>
              </div>
              <div class="w-12 h-12 rounded-2xl flex items-center justify-center shrink-0" style="background: #8B3A26; color: #F8DB6C;">
                <svg width="26" height="26" viewBox="0 0 24 24" fill="none">
                  <circle cx="12" cy="12" r="8" stroke="currentColor" stroke-width="1.8"/>
                  <path d="M12 4V20M4 12H20M6.3 6.3L17.7 17.7M17.7 6.3L6.3 17.7" stroke="currentColor" stroke-width="1.4"/>
                </svg>
              </div>
            </div>
          </div>
        </div>

        <!-- Tile 3 (Right Top): 撕零食包装交互卡片 -->
        <div class="bezel-shell tile-snack" style="--tile-idx: 2;">
          <div class="bezel-core core-snack" id="splash-pouch-card" tabindex="0" role="button" aria-label="悬停或划过撕开零食包装">
            <div class="flex items-center justify-between gap-2">
              <span class="text-xs font-bold tracking-wider uppercase" style="color: #8B3A26;">ARTISAN SNACKS</span>
              <span id="pouch-status-pill" class="px-2.5 py-0.5 rounded-full text-xs font-semibold" style="background: rgba(139,58,38,0.12); color: #8B3A26;">
                悬停 / 划过撕开包装
              </span>
            </div>

            <div class="pouch-stage" aria-hidden="true">
              <svg width="230" height="122" viewBox="0 0 230 122" fill="none">
                <!-- Floating Freeze-Dried Snacks Popping Out -->
                <g class="pouch-snack-bit" style="--sx: -30px; --sy: -32px; --sr: -18deg;">
                  <ellipse cx="95" cy="54" rx="13" ry="10" fill="#D43826"/>
                  <circle cx="91" cy="52" r="1.5" fill="#FFE8B6"/>
                  <circle cx="98" cy="55" r="1.5" fill="#FFE8B6"/>
                </g>
                <g class="pouch-snack-bit" style="--sx: 6px; --sy: -40px; --sr: 10deg;">
                  <rect x="110" y="42" width="18" height="15" rx="5" fill="#F2AE30"/>
                </g>
                <g class="pouch-snack-bit" style="--sx: 36px; --sy: -28px; --sr: 24deg;">
                  <ellipse cx="136" cy="54" rx="11" ry="8" fill="#A65E2E"/>
                  <path d="M130 54 H142" stroke="#D9A066" stroke-width="1.4"/>
                </g>

                <!-- Main Pouch Body -->
                <path d="M58 44 H172 L180 112 C180 116 176 119 171 119 H59 C54 119 50 116 50 112 L58 44 Z" fill="#B6422C"/>
                <rect x="70" y="62" width="90" height="40" rx="8" fill="#FFF7EE"/>
                <text x="115" y="79" text-anchor="middle" fill="#8B3A26" font-size="11" font-weight="800" font-family="sans-serif">TATA 冻干鲜果脆</text>
                <text x="115" y="94" text-anchor="middle" fill="#E86A1E" font-size="9" font-weight="700" font-family="monospace">60% MARGIN LINE</text>

                <!-- Dashed Tear Guide -->
                <line x1="58" y1="44" x2="172" y2="44" stroke="#FFF3D6" stroke-width="2" stroke-dasharray="5 4"/>

                <!-- Tear-Off Top Foil Strip with Serrated Edge -->
                <g class="pouch-top-strip">
                  <path d="M58 42 L64 24 H166 L172 42 L166 44 L160 40 L154 44 L148 40 L142 44 L136 40 L130 44 L124 40 L118 44 L112 40 L106 44 L100 40 L94 44 L88 40 L82 44 L76 40 L70 44 L64 40 Z" fill="#8B3A26"/>
                  <circle cx="115" cy="31" r="3" fill="#F8E8D4"/>
                </g>
              </svg>
            </div>
          </div>
        </div>

        <!-- Tile 4 (Center Main 2 Rows): 陶土棕中央核心主卡 -->
        <div class="bezel-shell tile-core" style="--tile-idx: 3;">
          <div class="bezel-core core-terra">
            <div class="flex items-center justify-between gap-2">
              <span class="px-3 py-1 rounded-full text-xs font-bold tracking-wide" style="background: rgba(255,247,238,0.14); color: #F8DB6C;">
                DESKTOP WORKBENCH
              </span>
              <span class="text-xs font-semibold num" style="color: rgba(255,247,238,0.72);">v2.0 SSOT</span>
            </div>

            <div class="my-auto py-4">
              <h1 class="text-4xl font-black tracking-tight m-0 leading-tight" style="color: #FFF8F0;">
                TATA 果物商店
                <span class="block text-xl font-bold mt-1.5" style="color: #F8DB6C;">本地经营工作台</span>
              </h1>
              <p class="text-sm m-0 mt-4 leading-relaxed" style="color: rgba(255,247,238,0.84); max-width: 34ch;">
                鲜果到店 · 智慧经营。融合凌家塘实盘行情、克重级多拼果切核算、储值核销与打烊对账防呆。
              </p>

              <div class="mt-7 flex flex-col items-start gap-4">
                <button type="button" id="splash-enter-btn" class="splash-cta">
                  <span>进入工作台</span>
                  <span class="splash-cta-circle">${icon("arrowRight", 17)}</span>
                </button>

                <label class="inline-flex items-center gap-2 text-xs font-medium cursor-pointer select-none" style="color: rgba(255,247,238,0.84);">
                  <input id="splash-skip-today" type="checkbox" ${skippedToday ? "checked" : ""} style="accent-color: #F3D152; width: 15px; height: 15px;" />
                  <span>今日跳过启动页（点击工作台左上角 TATA 图标可随时返回）</span>
                </label>
              </div>
            </div>
          </div>
        </div>

        <!-- Tile 5 (Left Bottom): 门店核心风控准则卡 -->
        <div class="bezel-shell tile-craft" style="--tile-idx: 4;">
          <div class="bezel-core core-ivory">
            <div class="flex items-center justify-between">
              <span class="text-xs font-bold" style="color: #B6422C;">核心经营风控体系</span>
              <span class="text-xs num" style="color: #8A7E74;">fruit_shop.db</span>
            </div>
            <div class="grid grid-cols-3 gap-2.5 mt-3">
              <div class="p-2.5 rounded-xl" style="background: #FAF5EC;">
                <div class="text-xs font-bold" style="color: #241D18;">核销制营收</div>
                <div class="text-xs mt-0.5" style="color: #8A7E74;">剥离预付负债</div>
              </div>
              <div class="p-2.5 rounded-xl" style="background: #FEF1EE;">
                <div class="text-xs font-bold num" style="color: #B82D1E;">65% 红线</div>
                <div class="text-xs mt-0.5" style="color: #8A7E74;">备付专款留存</div>
              </div>
              <div class="p-2.5 rounded-xl" style="background: #FFF3EA;">
                <div class="text-xs font-bold" style="color: #CF5A14;">克重级 BOM</div>
                <div class="text-xs mt-0.5" style="color: #8A7E74;">多拼果切算价</div>
              </div>
            </div>
          </div>
        </div>

        <!-- Tile 6 (Right Bottom 2 Rows): 水果忍者 HTML5 Canvas 切水果交互区 -->
        <div class="bezel-shell tile-ninja" style="--tile-idx: 5;">
          <div class="bezel-core core-ninja">
            <canvas id="splash-ninja-canvas" class="ninja-canvas"></canvas>
            <div class="pointer-events-none absolute top-4 left-5 right-5 flex items-center justify-between gap-2">
              <div>
                <div class="text-xs font-bold tracking-wider uppercase" style="color: #F3D152;">FRUIT CUT LAB</div>
                <div class="text-sm font-bold mt-0.5" style="color: #FFF7EE;">按住或快划切开鲜果</div>
              </div>
              <span id="ninja-score-pill" class="px-2.5 py-1 rounded-full text-xs font-bold num" style="background: rgba(255,247,238,0.12); color: #F8DB6C;">
                划动体验刀光
              </span>
            </div>
            <div class="pointer-events-none absolute bottom-3.5 left-5 right-5 flex items-center justify-between text-xs" style="color: rgba(255,247,238,0.62);">
              <span>一分为二飞溅 · 果汁微粒消散</span>
              <span>松手 2 秒自动复位</span>
            </div>
          </div>
        </div>

      </div>
    </div>
  `;

  // Wire Skip Today checkbox & Enter CTA
  const skipChk = document.getElementById("splash-skip-today");
  const syncSkip = () => {
    if (skipChk?.checked) {
      localStorage.setItem(SPLASH_SKIP_KEY, todayIso());
    } else {
      localStorage.removeItem(SPLASH_SKIP_KEY);
    }
  };
  skipChk?.addEventListener("change", syncSkip);

  document.getElementById("splash-enter-btn")?.addEventListener("click", () => {
    syncSkip();
    hideSplash();
  });

  // Wire Peelable Tangerine Card
  const peelCard = document.getElementById("splash-peel-card");
  const peelPill = document.getElementById("peel-status-pill");
  peelCard?.addEventListener("click", () => {
    const on = peelCard.classList.toggle("is-peeled");
    if (peelPill) peelPill.textContent = on ? "已剥开 · 橘瓣鲜甜" : "悬停 / 点击剥橘子";
  });

  // Wire Tear-Open Snack Pouch Card (Click or Horizontal Swipe)
  const pouchCard = document.getElementById("splash-pouch-card");
  const pouchPill = document.getElementById("pouch-status-pill");
  let pouchStartX = null;
  pouchCard?.addEventListener("pointerdown", (e) => {
    pouchStartX = e.clientX;
  });
  pouchCard?.addEventListener("pointermove", (e) => {
    if (pouchStartX !== null && Math.abs(e.clientX - pouchStartX) > 26) {
      pouchCard.classList.add("is-torn");
      if (pouchPill) pouchPill.textContent = "已沿虚线撕开";
      pouchStartX = null;
    }
  });
  pouchCard?.addEventListener("pointerup", () => {
    pouchStartX = null;
  });
  pouchCard?.addEventListener("click", () => {
    const on = pouchCard.classList.toggle("is-torn");
    if (pouchPill) pouchPill.textContent = on ? "已沿虚线撕开" : "悬停 / 划过撕开包装";
  });

  // Mount 60fps HTML5 Canvas Fruit Ninja Mini-Game
  const stopNinja = mountFruitNinjaCanvas(
    document.getElementById("splash-ninja-canvas"),
    document.getElementById("ninja-score-pill")
  );

  const onEsc = (e) => {
    if (e.key === "Escape") {
      syncSkip();
      hideSplash();
    }
  };
  document.addEventListener("keydown", onEsc);

  activeCleanup = () => {
    stopNinja();
    document.removeEventListener("keydown", onEsc);
  };
}

/* ==================== 60fps HTML5 Canvas Fruit Ninja Interactive Zone ==================== */
function mountFruitNinjaCanvas(canvas, scoreEl) {
  if (!canvas) return () => {};
  const ctx = canvas.getContext("2d");
  if (!ctx) return () => {};

  const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  let rafId = null;
  let width = 420;
  let height = 420;

  const fruitDefs = [
    { kind: "watermelon", label: "西瓜", rx: 0.28, ry: 0.36, r: 38, juice: "#F2443A", phase: 0.0 },
    { kind: "orange",     label: "柑橘", rx: 0.72, ry: 0.36, r: 36, juice: "#FF922B", phase: 1.4 },
    { kind: "strawberry", label: "草莓", rx: 0.30, ry: 0.69, r: 34, juice: "#E03131", phase: 2.6 },
    { kind: "kiwi",       label: "奇异果", rx: 0.70, ry: 0.69, r: 35, juice: "#69DB7C", phase: 3.9 },
  ];

  const fruits = fruitDefs.map((def) => ({
    ...def,
    x: 0,
    y: 0,
    sliced: false,
    scale: 1,
    halves: [],
  }));

  const particles = [];
  const trail = [];
  let isDown = false;
  let lastPt = null;
  let sliceCount = 0;
  let resetTimer = null;

  function resize() {
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = Math.max(260, rect.width);
    height = Math.max(260, rect.height);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    fruits.forEach((f) => {
      f.x = width * f.rx;
      f.y = height * f.ry;
      f.r = Math.max(28, Math.min(40, Math.min(width, height) * 0.095));
    });
  }

  function scheduleReset() {
    if (resetTimer) clearTimeout(resetTimer);
    resetTimer = setTimeout(() => {
      fruits.forEach((f) => {
        if (f.sliced) {
          f.sliced = false;
          f.halves = [];
          f.scale = 0.05;
        }
      });
    }, 2000);
  }

  function distToSegment(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len2 = dx * dx + dy * dy;
    if (len2 < 0.001) return Math.hypot(px - x1, py - y1);
    const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / len2));
    return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
  }

  function spawnSlice(fruit, angle, bobY) {
    fruit.sliced = true;
    sliceCount += 1;
    if (scoreEl) {
      scoreEl.textContent = `已切 ${sliceCount} 颗鲜果`;
    }
    const nx = -Math.sin(angle);
    const ny = Math.cos(angle);
    const speed = 3.2;
    fruit.halves = [
      { x: fruit.x, y: fruit.y + bobY, vx: nx * speed, vy: ny * speed - 2.6, rot: 0, vrot: -0.075, side: 1, alpha: 1, cutAngle: angle },
      { x: fruit.x, y: fruit.y + bobY, vx: -nx * speed, vy: -ny * speed - 2.2, rot: 0, vrot: 0.075, side: -1, alpha: 1, cutAngle: angle },
    ];

    for (let i = 0; i < 20; i++) {
      const a = Math.random() * Math.PI * 2;
      const spd = 1.8 + Math.random() * 5.2;
      particles.push({
        x: fruit.x,
        y: fruit.y + bobY,
        vx: Math.cos(a) * spd,
        vy: Math.sin(a) * spd - 1.5,
        r: 2.2 + Math.random() * 4.2,
        color: fruit.juice,
        alpha: 1.0,
      });
    }
    scheduleReset();
  }

  function drawFruitArt(kind, r) {
    if (kind === "watermelon") {
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fillStyle = "#2F7D3B";
      ctx.fill();
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.86, 0, Math.PI * 2);
      ctx.fillStyle = "#E8F5E9";
      ctx.fill();
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.78, 0, Math.PI * 2);
      ctx.fillStyle = "#E63946";
      ctx.fill();
      ctx.fillStyle = "#2A1B16";
      for (let i = 0; i < 7; i++) {
        const a = (i / 7) * Math.PI * 2;
        ctx.beginPath();
        ctx.ellipse(Math.cos(a) * r * 0.44, Math.sin(a) * r * 0.44, 2.2, 3.8, a, 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (kind === "orange") {
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fillStyle = "#E86A1E";
      ctx.fill();
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.85, 0, Math.PI * 2);
      ctx.fillStyle = "#FFF4DB";
      ctx.fill();
      ctx.fillStyle = "#FF9929";
      for (let i = 0; i < 8; i++) {
        const a1 = (i / 8) * Math.PI * 2 + 0.08;
        const a2 = ((i + 1) / 8) * Math.PI * 2 - 0.08;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.arc(0, 0, r * 0.76, a1, a2);
        ctx.closePath();
        ctx.fill();
      }
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.14, 0, Math.PI * 2);
      ctx.fillStyle = "#FFF8EA";
      ctx.fill();
    } else if (kind === "strawberry") {
      ctx.beginPath();
      ctx.moveTo(0, r * 0.95);
      ctx.bezierCurveTo(r * 0.95, r * 0.45, r * 0.95, -r * 0.65, 0, -r * 0.8);
      ctx.bezierCurveTo(-r * 0.95, -r * 0.65, -r * 0.95, r * 0.45, 0, r * 0.95);
      ctx.fillStyle = "#D62828";
      ctx.fill();
      ctx.fillStyle = "#FFD166";
      const seeds = [[-10, -8], [10, -8], [0, 2], [-12, 10], [12, 10], [0, 18], [-6, -18], [6, -18]];
      seeds.forEach(([sx, sy]) => {
        ctx.beginPath();
        ctx.ellipse(sx * (r / 35), sy * (r / 35), 1.6, 2.6, 0, 0, Math.PI * 2);
        ctx.fill();
      });
      ctx.beginPath();
      ctx.moveTo(-r * 0.45, -r * 0.72);
      ctx.lineTo(0, -r * 0.95);
      ctx.lineTo(r * 0.45, -r * 0.72);
      ctx.lineTo(0, -r * 0.46);
      ctx.closePath();
      ctx.fillStyle = "#2E9E5B";
      ctx.fill();
    } else {
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.fillStyle = "#8C5E3C";
      ctx.fill();
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.87, 0, Math.PI * 2);
      ctx.fillStyle = "#68C151";
      ctx.fill();
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.34, 0, Math.PI * 2);
      ctx.fillStyle = "#EDF7D2";
      ctx.fill();
      ctx.fillStyle = "#241D18";
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * Math.PI * 2;
        ctx.beginPath();
        ctx.arc(Math.cos(a) * r * 0.52, Math.sin(a) * r * 0.52, 1.8, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  function handlePointer(clientX, clientY, forceSlash) {
    const rect = canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    const now = performance.now();

    if (lastPt) {
      const dist = Math.hypot(x - lastPt.x, y - lastPt.y);
      if (forceSlash || dist > 6) {
        trail.push({ x, y, t: now });
        const angle = Math.atan2(y - lastPt.y, x - lastPt.x);
        const tSec = now * 0.002;
        fruits.forEach((f) => {
          if (f.sliced || f.scale < 0.75) return;
          const bobY = reduceMotion ? 0 : Math.sin(tSec + f.phase) * 5;
          if (distToSegment(f.x, f.y + bobY, lastPt.x, lastPt.y, x, y) <= f.r * 0.92) {
            spawnSlice(f, angle, bobY);
          }
        });
      }
    } else if (forceSlash) {
      trail.push({ x, y, t: now });
    }
    lastPt = { x, y };
  }

  const onDown = (e) => {
    isDown = true;
    lastPt = null;
    handlePointer(e.clientX, e.clientY, true);
  };
  const onMove = (e) => {
    handlePointer(e.clientX, e.clientY, isDown);
  };
  const onUp = () => {
    isDown = false;
    lastPt = null;
    if (fruits.some((f) => f.sliced)) {
      scheduleReset();
    }
  };

  canvas.addEventListener("pointerdown", onDown);
  canvas.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
  window.addEventListener("resize", resize);

  resize();

  function frame(now) {
    ctx.clearRect(0, 0, width, height);

    // Subtle warm radial glow backdrop inside dark charcoal canvas
    const grad = ctx.createRadialGradient(width * 0.5, height * 0.52, 15, width * 0.5, height * 0.52, Math.max(width, height) * 0.62);
    grad.addColorStop(0, "rgba(232, 106, 30, 0.14)");
    grad.addColorStop(1, "rgba(29, 21, 17, 0)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);

    const tSec = now * 0.0022;

    // 1. Render intact fruits & sliced flying halves
    fruits.forEach((f) => {
      if (!f.sliced) {
        if (f.scale < 1) {
          f.scale = Math.min(1, f.scale + (1 - f.scale) * 0.16 + 0.02);
        }
        const bobY = reduceMotion ? 0 : Math.sin(tSec + f.phase) * 5;
        ctx.save();
        ctx.translate(f.x, f.y + bobY);
        ctx.scale(f.scale, f.scale);
        drawFruitArt(f.kind, f.r);
        ctx.restore();
      } else {
        f.halves.forEach((h) => {
          h.x += h.vx;
          h.y += h.vy;
          h.vy += 0.24;
          h.rot += h.vrot;
          h.alpha = Math.max(0, h.alpha - 0.015);
          if (h.alpha <= 0.01) return;
          ctx.save();
          ctx.globalAlpha = h.alpha;
          ctx.translate(h.x, h.y);
          ctx.rotate(h.rot + h.cutAngle);
          ctx.beginPath();
          if (h.side > 0) {
            ctx.rect(-f.r * 1.4, -f.r * 1.4, f.r * 2.8, f.r * 1.4);
          } else {
            ctx.rect(-f.r * 1.4, 0, f.r * 2.8, f.r * 1.4);
          }
          ctx.clip();
          drawFruitArt(f.kind, f.r);
          ctx.restore();
        });
      }
    });

    // 2. Render juice splash particles
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.x += p.vx;
      p.y += p.vy;
      p.vy += 0.18;
      p.alpha -= 0.024;
      if (p.alpha <= 0.02) {
        particles.splice(i, 1);
        continue;
      }
      ctx.save();
      ctx.globalAlpha = p.alpha;
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // 3. Render tapered glowing katana blade trail
    for (let i = trail.length - 1; i >= 0; i--) {
      if (now - trail[i].t > 190) {
        trail.splice(i, 1);
      }
    }
    if (trail.length >= 2) {
      ctx.save();
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      for (let i = 1; i < trail.length; i++) {
        const prev = trail[i - 1];
        const curr = trail[i];
        const life = Math.max(0, 1 - (now - curr.t) / 190);
        // Outer tangerine blade aura
        ctx.strokeStyle = `rgba(245, 133, 47, ${life * 0.72})`;
        ctx.lineWidth = Math.max(1.5, life * 11);
        ctx.beginPath();
        ctx.moveTo(prev.x, prev.y);
        ctx.lineTo(curr.x, curr.y);
        ctx.stroke();
        // Crisp luminous white-gold inner core
        ctx.strokeStyle = `rgba(255, 250, 232, ${life * 0.96})`;
        ctx.lineWidth = Math.max(1, life * 4.5);
        ctx.beginPath();
        ctx.moveTo(prev.x, prev.y);
        ctx.lineTo(curr.x, curr.y);
        ctx.stroke();
      }
      ctx.restore();
    }

    rafId = requestAnimationFrame(frame);
  }

  rafId = requestAnimationFrame(frame);

  return () => {
    if (rafId) cancelAnimationFrame(rafId);
    if (resetTimer) clearTimeout(resetTimer);
    canvas.removeEventListener("pointerdown", onDown);
    canvas.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("resize", resize);
  };
}
