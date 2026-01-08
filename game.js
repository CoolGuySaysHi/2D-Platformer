// game.js — FULL WORKING (everything included) + Option A eyes + mobile-safe + no zoom/squish
// Features:
// - Menu: level select (keyboard + tap/click)
// - Multiple levels from tilemap.js (window.LEVELS)
// - Per-level physics: friction, accel, gravity, jumpMult (optional)
// - Double jump
// - Coins (o), spikes (^)
// - Power-ups: speed (s), jump-boost (j), star/invincible (*)
// - Enemies: walker (e), jumping enemy (J)
// - Dash: Shift
// - Moving platforms: level.movingPlatforms (stable riding + crush protection)
// - Game over screen: score + time
// - HiDPI rendering (crisp) WITHOUT changing gameplay zoom
// - Pointer coordinates mapped correctly even when canvas is CSS-scaled
//
// Requires:
// <canvas id="game"></canvas>
// tilemap.js must define window.LEVELS = [ ... ]

(() => {
  "use strict";

  // ---------- Logical resolution (game "camera" size) ----------
  const LOGICAL_W = 960;
  const LOGICAL_H = 540;

  // ---------- Grab canvas ----------
  const canvas = document.getElementById("game");
  if (!canvas) {
    console.error('Canvas with id="game" not found.');
    // Try to leave a visible clue for future-you
    const div = document.createElement("div");
    div.style.cssText = "color:#fff;font:16px system-ui;padding:16px";
    div.textContent = 'CANVAS MISSING: add <canvas id="game"></canvas> to your HTML.';
    document.body.appendChild(div);
    return;
  }
  const ctx = canvas.getContext("2d");

  // ---------- Level data check ----------
  if (!window.LEVELS || !Array.isArray(window.LEVELS) || window.LEVELS.length === 0) {
    console.error("LEVELS not found. Make sure tilemap.js loads BEFORE game.js");
    // draw a visible error
    canvas.width = LOGICAL_W;
    canvas.height = LOGICAL_H;
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, LOGICAL_W, LOGICAL_H);
    ctx.fillStyle = "#fff";
    ctx.font = "18px system-ui";
    ctx.fillText("LEVELS not found.", 30, 60);
    ctx.fillText("Load tilemap.js BEFORE game.js", 30, 90);
    return;
  }

  // ---------- HUD elements (optional, from your HTML) ----------
  const scoreEl = document.getElementById("score");
  const livesEl = document.getElementById("lives");
  const powerEl = document.getElementById("power");

  // ---------- HiDPI crisp rendering WITHOUT changing coordinates ----------
  function setupHiDPI() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2); // cap at 2 to avoid melting iPads
    canvas.width = Math.floor(LOGICAL_W * dpr);
    canvas.height = Math.floor(LOGICAL_H * dpr);
    // Keep coordinate system logical:
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  setupHiDPI();
  window.addEventListener("resize", setupHiDPI);
  window.addEventListener("orientationchange", setupHiDPI);

  // ---------- Input ----------
  const keys = new Set();
  window.addEventListener("keydown", (e) => {
    if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Space"].includes(e.code)) e.preventDefault();
    keys.add(e.code);
  }, { passive: false });
  window.addEventListener("keyup", (e) => keys.delete(e.code));

  const isDown = (...codes) => codes.some((c) => keys.has(c));

  // Touch buttons -> keys (buttons with data-k="ArrowLeft" etc)
  function bindTouchButtons() {
    const root = document.getElementById("touch");
    if (!root) return;

    const press = (code) => keys.add(code);
    const release = (code) => keys.delete(code);

    root.addEventListener("pointerdown", (e) => {
      const btn = e.target.closest("button[data-k]");
      if (!btn) return;
      e.preventDefault();
      press(btn.dataset.k);
      if (btn.setPointerCapture) btn.setPointerCapture(e.pointerId);
    }, { passive: false });

    const up = (e) => {
      const btn = e.target.closest("button[data-k]");
      if (!btn) return;
      e.preventDefault();
      release(btn.dataset.k);
    };
    root.addEventListener("pointerup", up, { passive: false });
    root.addEventListener("pointercancel", up, { passive: false });
    root.addEventListener("pointerleave", up, { passive: false });
    root.addEventListener("pointerout", up, { passive: false });
  }
  bindTouchButtons();

  // Pointer click mapping to LOGICAL coords
  let click = null;
  function pointerToLogical(e) {
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * LOGICAL_W,
      y: ((e.clientY - rect.top) / rect.height) * LOGICAL_H,
    };
  }
  canvas.addEventListener("pointerdown", (e) => {
    click = pointerToLogical(e);
  });

  // ---------- Utils ----------
  const clamp = (v, mn, mx) => Math.max(mn, Math.min(mx, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const nowMs = () => performance.now();

  function aabb(a, b) {
    return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
  }

  function fmtTime(ms) {
    const total = Math.max(0, Math.floor(ms / 1000));
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${m}:${String(s).padStart(2, "0")}`;
  }

  function drawRect(x, y, w, h) {
    ctx.fillRect(Math.floor(x), Math.floor(y), w, h);
  }

  // ---------- Option A Eyes (white + pupil that shifts with facing) ----------
  function drawEyes(x, y, w, h, facing) {
    const eyeW = 6, eyeH = 6;
    const eyeY = y + 10;
    const leftX = x + 6;
    const rightX = x + w - 12;

    // whites
    ctx.fillStyle = "#fff";
    drawRect(leftX, eyeY, eyeW, eyeH);
    drawRect(rightX, eyeY, eyeW, eyeH);

    // pupils
    const px = facing === 1 ? 2 : -1;
    ctx.fillStyle = "#111";
    drawRect(leftX + px, eyeY + 2, 2, 2);
    drawRect(rightX + px, eyeY + 2, 2, 2);
  }

  // ---------- Tuning ----------
  const DASH = { durationMs: 300, cooldownMs: 1800, speedMult: 2.2, decay: 0.985 };
  const JUMPER = { hopEveryMs: 1200, hopVel: 700, walkSpeed: 85 };

  // ---------- State ----------
  const STATE = { MENU: "menu", PLAYING: "playing", GAMEOVER: "gameover" };
  let state = STATE.MENU;
  let selectedLevelIndex = 0;

  let runStartMs = 0;
  let runEndMs = 0;
  let runActive = false;

  // ---------- Theme / world / level ----------
  let THEME = {
    bgTop: "#6db7ff",
    bgBottom: "#bfe7ff",
    ground: "#2e8b57",
    groundShadow: "#1f5f3b",
    spike: "#b11",
  };

  let T = 32;
  let map = [];
  let rows = 0;
  let cols = 0;

  let WORLD = { w: 0, h: 0, gravity: 1900, friction: 0.82, accel: 1.0 };
  let JUMP_MULT = 1.0;

  const solids = [];
  const spikes = [];
  const coins = [];
  const powerups = [];
  const enemies = [];
  const movingPlatforms = [];
  let spawn = { x: 64, y: 64 };

  function tileRect(tx, ty) {
    return { x: tx * T, y: ty * T, w: T, h: T };
  }

  // ---------- Player ----------
  const player = {
    x: 0, y: 0, w: 26, h: 34,
    vx: 0, vy: 0,
    speed: 320,
    baseJumpVel: 740,
    jumpsLeft: 2,
    lives: 3,
    score: 0,
    facing: 1,

    invincibleUntil: 0,
    speedBoostUntil: 0,
    jumpBoostUntil: 0,
    hurtCooldownUntil: 0,

    riding: null,
    dashActiveUntil: 0,
    dashCooldownUntil: 0,
  };

  function isInvincible() { return nowMs() < player.invincibleUntil; }
  function hasSpeedBoost() { return nowMs() < player.speedBoostUntil; }
  function hasJumpBoost() { return nowMs() < player.jumpBoostUntil; }
  function dashActive() { return nowMs() < player.dashActiveUntil; }
  function dashReady() { return nowMs() >= player.dashCooldownUntil; }

  function currentSpeed() { return player.speed * (hasSpeedBoost() ? 1.45 : 1); }
  function currentJumpVel() {
    const boost = hasJumpBoost() ? 1.25 : 1;
    return player.baseJumpVel * boost * JUMP_MULT;
  }

  function powerName() {
    const n = nowMs();
    if (n < player.invincibleUntil) return "STAR";
    if (n < player.jumpBoostUntil) return "JUMP";
    if (n < player.speedBoostUntil) return "SPEED";
    return "none";
  }

  function syncHud() {
    if (scoreEl) scoreEl.textContent = String(player.score);
    if (livesEl) livesEl.textContent = String(player.lives);
    if (powerEl) {
      const dashTxt = dashReady() ? "Dash: ready" : `Dash: ${Math.ceil((player.dashCooldownUntil - nowMs()) / 1000)}s`;
      powerEl.textContent = `${powerName()} | ${dashTxt}`;
    }
  }

  function startNewRun() {
    player.lives = 3;
    player.score = 0;
    player.invincibleUntil = 0;
    player.speedBoostUntil = 0;
    player.jumpBoostUntil = 0;
    player.hurtCooldownUntil = 0;
    player.dashActiveUntil = 0;
    player.dashCooldownUntil = 0;

    runStartMs = nowMs();
    runEndMs = 0;
    runActive = true;
    syncHud();
  }

  function endRunGameOver() {
    runEndMs = nowMs();
    runActive = false;
    state = STATE.GAMEOVER;
    syncHud();
  }

  function resetPlayer(loseLife = true) {
    const n = nowMs();
    if (loseLife && !isInvincible() && n > player.hurtCooldownUntil) {
      player.lives = Math.max(0, player.lives - 1);
      player.hurtCooldownUntil = n + 900;
    }

    player.x = spawn.x;
    player.y = spawn.y;
    player.vx = 0;
    player.vy = 0;
    player.jumpsLeft = 2;
    player.riding = null;
    player.dashActiveUntil = 0;

    if (player.lives <= 0) {
      endRunGameOver();
      return;
    }
    syncHud();
  }

  // ---------- Entities ----------
  function makeWalker(x, y) {
    return { type: "walker", x, y, w: 28, h: 26, vx: 90 * (Math.random() < 0.5 ? -1 : 1), vy: 0, alive: true, onGround: false };
  }

  // Direction choice: based on spawn relative to enemy spawn
  function makeJumper(x, y, dir) {
    const d = dir === 0 ? 1 : (dir || 1);
    return {
      type: "jumper",
      x, y, w: 28, h: 28,
      vx: JUMPER.walkSpeed * d,
      vy: 0,
      alive: true,
      onGround: false,
      nextHopAt: nowMs() + 500 + Math.random() * 800,
    };
  }

  function makeMovingPlatform(def) {
    const startX = def.tx * T;
    const startY = def.ty * T;
    const endX = (def.tx + (def.dx ?? 0)) * T;
    const endY = (def.ty + (def.dy ?? 0)) * T;

    return {
      x: startX, y: startY,
      w: (def.w ?? 2) * T,
      h: (def.h ?? 1) * T,
      startX, startY, endX, endY,
      speed: def.speed ?? 90,
      t: 0, dir: 1,
      prevX: startX, prevY: startY,
      dxFrame: 0, dyFrame: 0,
    };
  }

  // ---------- Level parsing ----------
  function parseLevel() {
    solids.length = 0;
    spikes.length = 0;
    coins.length = 0;
    powerups.length = 0;
    enemies.length = 0;
    movingPlatforms.length = 0;

    // Find spawn first
    spawn = { x: 64, y: 64 };
    for (let ty = 0; ty < rows; ty++) {
      const line = map[ty];
      for (let tx = 0; tx < cols; tx++) {
        if (line[tx] === "P") {
          const r = tileRect(tx, ty);
          spawn = { x: r.x + 4, y: r.y + 2 };
        }
      }
    }

    // Build
    for (let ty = 0; ty < rows; ty++) {
      const line = map[ty];
      for (let tx = 0; tx < cols; tx++) {
        const ch = line[tx];
        const r = tileRect(tx, ty);

        if (ch === "#") solids.push(r);
        if (ch === "^") spikes.push({ ...r, w: T, h: T * 0.35, y: r.y + T * 0.65 });

        if (ch === "o") coins.push({ x: r.x + T * 0.25, y: r.y + T * 0.25, w: T * 0.5, h: T * 0.5, taken: false });

        if (ch === "s") powerups.push({ type: "speed", x: r.x + T * 0.225, y: r.y + T * 0.225, w: T * 0.55, h: T * 0.55, taken: false });
        if (ch === "j") powerups.push({ type: "jump",  x: r.x + T * 0.225, y: r.y + T * 0.225, w: T * 0.55, h: T * 0.55, taken: false });
        if (ch === "*") powerups.push({ type: "star",  x: r.x + T * 0.225, y: r.y + T * 0.225, w: T * 0.55, h: T * 0.55, taken: false });

        if (ch === "e") enemies.push(makeWalker(r.x + 6, r.y + 6));
        if (ch === "J") {
          const dir = (spawn.x > r.x) ? 1 : -1;
          enemies.push(makeJumper(r.x + 6, r.y + 6, dir));
        }
      }
    }

    // Merge solids into runs per row (perf)
    const merged = [];
    for (let ty = 0; ty < rows; ty++) {
      let run = null;
      const line = map[ty];
      for (let tx = 0; tx < cols; tx++) {
        if (line[tx] === "#") {
          if (!run) run = { x: tx * T, y: ty * T, w: T, h: T };
          else run.w += T;
        } else {
          if (run) merged.push(run);
          run = null;
        }
      }
      if (run) merged.push(run);
    }
    solids.length = 0;
    solids.push(...merged);

    // Moving platforms from level defs
    const lvl = LEVELS[selectedLevelIndex];
    for (const def of (lvl.movingPlatforms ?? [])) movingPlatforms.push(makeMovingPlatform(def));
  }

  function loadLevel(index) {
    selectedLevelIndex = clamp(index, 0, LEVELS.length - 1);
    const lvl = LEVELS[selectedLevelIndex];

    T = lvl.tileSize ?? 32;
    map = (lvl.map ?? []).slice();
    rows = map.length;
    cols = map[0]?.length ?? 0;

    THEME = {
      bgTop: lvl.theme?.bgTop ?? "#6db7ff",
      bgBottom: lvl.theme?.bgBottom ?? "#bfe7ff",
      ground: lvl.theme?.ground ?? "#2e8b57",
      groundShadow: lvl.theme?.groundShadow ?? "#1f5f3b",
      spike: lvl.theme?.spike ?? "#b11",
    };

    WORLD = {
      w: cols * T,
      h: rows * T,
      gravity: (lvl.physics && typeof lvl.physics.gravity === "number") ? lvl.physics.gravity : 1900,
      friction: (lvl.physics && typeof lvl.physics.friction === "number") ? lvl.physics.friction : 0.82,
      accel: (lvl.physics && typeof lvl.physics.accel === "number") ? lvl.physics.accel : 1.0,
    };

    JUMP_MULT = (lvl.physics && typeof lvl.physics.jumpMult === "number") ? lvl.physics.jumpMult : 1.0;

    parseLevel();
    resetPlayer(false);
    camera.x = 0;
    syncHud();
  }

  // ---------- Moving platforms ----------
  function updateMovingPlatforms(dt) {
    for (const p of movingPlatforms) {
      p.prevX = p.x;
      p.prevY = p.y;

      const dx = p.endX - p.startX;
      const dy = p.endY - p.startY;
      const len = Math.hypot(dx, dy) || 1;

      const step = (p.speed * dt) / len;
      p.t += step * p.dir;

      if (p.t >= 1) { p.t = 1; p.dir = -1; }
      if (p.t <= 0) { p.t = 0; p.dir = 1; }

      p.x = lerp(p.startX, p.endX, p.t);
      p.y = lerp(p.startY, p.endY, p.t);

      p.dxFrame = p.x - p.prevX;
      p.dyFrame = p.y - p.prevY;
    }
  }

  function detectRidingPlatform() {
    player.riding = null;
    const eps = 1.5;
    const bottom = player.y + player.h;

    for (const p of movingPlatforms) {
      const over = player.x + player.w > p.x + 1 && player.x < p.x + p.w - 1;
      const onTop = Math.abs(bottom - p.y) <= eps && player.vy === 0;
      if (over && onTop) {
        player.riding = p;
        return;
      }
    }
  }

  function crushProtection() {
    for (const p of movingPlatforms) {
      if (!aabb(player, p)) continue;

      const tries = [
        { x:  3, y:  0 }, { x: -3, y:  0 },
        { x:  0, y: -4 }, { x:  0, y:  4 },
        { x:  6, y:  0 }, { x: -6, y:  0 },
        { x:  0, y: -8 },
      ];

      let escaped = false;
      for (const t of tries) {
        const ox = player.x, oy = player.y;
        player.x += t.x; player.y += t.y;

        let hitSolid = false;
        for (const s of solids) { if (aabb(player, s)) { hitSolid = true; break; } }

        if (!aabb(player, p) && !hitSolid) { escaped = true; break; }
        player.x = ox; player.y = oy;
      }

      if (!escaped) {
        if (!isInvincible()) resetPlayer(true);
        else { player.y = p.y - player.h - 1; player.vy = 0; }
        return;
      }
    }
  }

  // ---------- Collision ----------
  function resolveEntity(entity, dt, rects) {
    entity.onGround = false;

    // X
    entity.x += entity.vx * dt;
    for (const r of rects) {
      if (!aabb(entity, r)) continue;
      if (entity.vx > 0) entity.x = r.x - entity.w;
      else if (entity.vx < 0) entity.x = r.x + r.w;
      entity.vx = 0;
    }

    // Y
    entity.y += entity.vy * dt;
    for (const r of rects) {
      if (!aabb(entity, r)) continue;
      if (entity.vy > 0) {
        entity.y = r.y - entity.h;
        entity.vy = 0;
        entity.onGround = true;
        if (entity === player) entity.jumpsLeft = 2;
      } else if (entity.vy < 0) {
        entity.y = r.y + r.h;
        entity.vy = 0;
      }
    }
  }

  // ---------- Camera ----------
  const camera = { x: 0, y: 0 };
  function updateCamera() {
    const targetX = player.x - LOGICAL_W * 0.4;
    camera.x = clamp(targetX, 0, Math.max(0, WORLD.w - LOGICAL_W));
    camera.y = 0;
  }

  // ---------- Edge detection ----------
  let jumpWasDown = false;
  let dashWasDown = false;

  function handleJumpInput() {
    const jumpDown = isDown("Space", "KeyW", "ArrowUp");
    const pressed = jumpDown && !jumpWasDown;
    jumpWasDown = jumpDown;

    if (!pressed) return;
    if (player.jumpsLeft > 0) {
      player.vy = -currentJumpVel();
      player.jumpsLeft -= 1;
    }
  }

  function tryDash() {
    const dashDown = isDown("ShiftLeft", "ShiftRight");
    const pressed = dashDown && !dashWasDown;
    dashWasDown = dashDown;

    if (!pressed || !dashReady()) return;

    const n = nowMs();
    player.dashActiveUntil = n + DASH.durationMs;
    player.dashCooldownUntil = n + DASH.cooldownMs;

    const dir = player.facing || 1;
    player.vx = dir * currentSpeed() * DASH.speedMult;
    if (player.vy > 450) player.vy = 450;
  }

  // ---------- Menu & Gameover layouts (LOGICAL coords) ----------
  function menuLayout() {
    const panelW = 620, panelH = 360;
    return { x: (LOGICAL_W - panelW) / 2, y: (LOGICAL_H - panelH) / 2, w: panelW, h: panelH };
  }
  function startButtonRect() {
    const p = menuLayout();
    return { x: p.x + p.w - 190, y: p.y + p.h - 70, w: 150, h: 42 };
  }
  function hitRect(mx, my, r) {
    return mx >= r.x && mx <= r.x + r.w && my >= r.y && my <= r.y + r.h;
  }
  function menuHitTest(mx, my) {
    const p = menuLayout();
    const listX = p.x + 40;
    const listY = p.y + 110;
    const rowH = 34;
    for (let i = 0; i < LEVELS.length; i++) {
      const r = { x: listX, y: listY + i * rowH, w: p.w - 80, h: rowH - 6 };
      if (hitRect(mx, my, r)) return i;
    }
    return null;
  }

  function gameOverPanel() {
    const w = 640, h = 320;
    return { x: (LOGICAL_W - w) / 2, y: (LOGICAL_H - h) / 2, w, h };
  }
  function gameOverRetryRect() {
    const p = gameOverPanel();
    return { x: p.x + 80, y: p.y + p.h - 80, w: 200, h: 46 };
  }
  function gameOverMenuRect() {
    const p = gameOverPanel();
    return { x: p.x + p.w - 280, y: p.y + p.h - 80, w: 200, h: 46 };
  }

  // ---------- Menu key edges ----------
  let upWas = false, downWas = false, enterWas = false;
  let escWas = false, rWas = false;
  let goEnterWas = false, goMW = false;

  // ---------- Update: Menu ----------
  function updateMenu() {
    const upNow = isDown("ArrowUp", "KeyW");
    const downNow = isDown("ArrowDown", "KeyS");
    const enterNow = isDown("Enter", "Space");

    const upPressed = upNow && !upWas;
    const downPressed = downNow && !downWas;
    let startPressed = enterNow && !enterWas;

    upWas = upNow;
    downWas = downNow;
    enterWas = enterNow;

    if (upPressed) selectedLevelIndex = (selectedLevelIndex - 1 + LEVELS.length) % LEVELS.length;
    if (downPressed) selectedLevelIndex = (selectedLevelIndex + 1) % LEVELS.length;

    if (click) {
      const hit = menuHitTest(click.x, click.y);
      if (hit !== null) selectedLevelIndex = hit;
      if (hitRect(click.x, click.y, startButtonRect())) startPressed = true;
      click = null;
    }

    if (startPressed) {
      startNewRun();
      loadLevel(selectedLevelIndex);
      state = STATE.PLAYING;
    }
  }

  // ---------- Update: Enemies ----------
  function updateEnemies(dt) {
    const n = nowMs();
    for (const e of enemies) {
      if (!e.alive) continue;

      e.vy += WORLD.gravity * dt;

      if (e.type === "jumper") {
        if (e.onGround && n >= e.nextHopAt) {
          e.vy = -JUMPER.hopVel;
          e.nextHopAt = n + JUMPER.hopEveryMs + Math.random() * 250;
        }
      }

      const beforeVx = e.vx;
      resolveEntity(e, dt, solids);

      // bounce off walls
      if (beforeVx !== 0 && e.vx === 0) e.vx = -beforeVx;
      if (e.vx === 0) {
        const base = (e.type === "jumper") ? JUMPER.walkSpeed : 90;
        e.vx = base * (Math.random() < 0.5 ? -1 : 1);
      }
    }
  }

  // ---------- Update: Playing ----------
  function updatePlaying(dt) {
    const n = nowMs();

    // ESC -> menu
    const escNow = isDown("Escape");
    const escPressed = escNow && !escWas;
    escWas = escNow;
    if (escPressed) { state = STATE.MENU; return; }

    // R -> restart
    const rNow = isDown("KeyR");
    const rPressed = rNow && !rWas;
    rWas = rNow;
    if (rPressed) { startNewRun(); loadLevel(selectedLevelIndex); return; }

    // movement
    let ax = 0;
    if (isDown("ArrowLeft", "KeyA")) ax -= 1;
    if (isDown("ArrowRight", "KeyD")) ax += 1;
    if (ax !== 0) player.facing = ax;

    tryDash();

    if (!dashActive()) {
      const targetVx = ax * currentSpeed();
      if (ax !== 0) {
        const a = clamp(WORLD.accel, 0.01, 1.0);
        player.vx = lerp(player.vx, targetVx, a);
      } else {
        player.vx *= WORLD.friction;
        if (Math.abs(player.vx) < 3) player.vx = 0;
      }
    } else {
      player.vx *= DASH.decay;
    }

    handleJumpInput();

    // platforms first
    updateMovingPlatforms(dt);

    // carry if riding
    if (player.riding) {
      player.x += player.riding.dxFrame || 0;
      player.y += player.riding.dyFrame || 0;
    }

    // gravity
    player.vy += WORLD.gravity * dt;

    // collide with solids + platforms
    resolveEntity(player, dt, solids.concat(movingPlatforms));

    crushProtection();
    if (state === STATE.GAMEOVER) return;

    detectRidingPlatform();

    // bounds / fall
    player.x = clamp(player.x, 0, WORLD.w - player.w);
    if (player.y > WORLD.h + 200) { resetPlayer(true); return; }

    // spikes
    for (const sp of spikes) {
      if (aabb(player, sp) && !isInvincible()) { resetPlayer(true); return; }
    }

    // coins
    for (const c of coins) {
      if (!c.taken && aabb(player, c)) { c.taken = true; player.score += 10; }
    }

    // powerups
    for (const p of powerups) {
      if (p.taken) continue;
      if (aabb(player, p)) {
        p.taken = true;
        if (p.type === "speed") player.speedBoostUntil = n + 8000;
        if (p.type === "jump")  player.jumpBoostUntil  = n + 8000;
        if (p.type === "star")  player.invincibleUntil = n + 6000;
      }
    }

    // enemies
    updateEnemies(dt);

    // player vs enemies
    for (const e of enemies) {
      if (!e.alive) continue;
      if (!aabb(player, e)) continue;

      const prevBottom = (player.y - player.vy * dt) + player.h;
      const stomp = prevBottom <= e.y + 6 && player.vy > 0;

      if (stomp) {
        e.alive = false;
        player.vy = -currentJumpVel() * 0.65;
        player.score += (e.type === "jumper") ? 70 : 50;
      } else {
        if (!isInvincible()) { resetPlayer(true); return; }
      }
    }

    // end of level -> next
    if (player.x > WORLD.w - 140) {
      player.score += 250;
      loadLevel((selectedLevelIndex + 1) % LEVELS.length);
    }

    updateCamera();
    syncHud();
  }

  // ---------- Update: Game Over ----------
  function updateGameOver() {
    const enterNow = isDown("Enter", "Space");
    const mNow = isDown("KeyM");
    const rNow = isDown("KeyR");

    const enterPressed = enterNow && !goEnterWas;
    const mPressed = mNow && !goMW;
    goEnterWas = enterNow;
    goMW = mNow;

    let retryClick = false, menuClick = false;
    if (click) {
      retryClick = hitRect(click.x, click.y, gameOverRetryRect());
      menuClick = hitRect(click.x, click.y, gameOverMenuRect());
      click = null;
    }

    if (rNow || enterPressed || retryClick) {
      startNewRun();
      loadLevel(selectedLevelIndex);
      state = STATE.PLAYING;
      return;
    }
    if (mPressed || menuClick) state = STATE.MENU;
  }

  // ---------- Render ----------
  function renderMenu() {
    // Background
    ctx.fillStyle = "#070a12";
    ctx.fillRect(0, 0, LOGICAL_W, LOGICAL_H);

    const p = menuLayout();
    ctx.fillStyle = "rgba(255,255,255,0.08)";
    ctx.fillRect(p.x, p.y, p.w, p.h);

    ctx.fillStyle = "#fff";
    ctx.font = "bold 34px system-ui";
    ctx.fillText("Level Select", p.x + 26, p.y + 52);

    ctx.font = "14px system-ui";
    ctx.fillStyle = "rgba(255,255,255,0.85)";
    ctx.fillText("↑/↓ or W/S to choose, Enter/Space to start, tap to pick.", p.x + 26, p.y + 78);

    const listX = p.x + 40;
    const listY = p.y + 110;
    const rowH = 34;

    for (let i = 0; i < LEVELS.length; i++) {
      const y = listY + i * rowH;
      const isSel = i === selectedLevelIndex;

      ctx.fillStyle = isSel ? "rgba(255,255,255,0.18)" : "rgba(255,255,255,0.06)";
      ctx.fillRect(listX, y, p.w - 80, rowH - 6);

      ctx.fillStyle = isSel ? "#fff" : "rgba(255,255,255,0.75)";
      ctx.font = isSel ? "bold 16px system-ui" : "16px system-ui";
      ctx.fillText(LEVELS[i].name ?? `Level ${i + 1}`, listX + 12, y + 20);
    }

    const b = startButtonRect();
    ctx.fillStyle = "rgba(255,255,255,0.16)";
    ctx.fillRect(b.x, b.y, b.w, b.h);
    ctx.fillStyle = "#fff";
    ctx.font = "bold 16px system-ui";
    ctx.fillText("Start ▶", b.x + 44, b.y + 27);

    // tiny joke
    ctx.font = "12px system-ui";
    ctx.fillStyle = "rgba(255,255,255,0.55)";
    ctx.fillText("Tip: Coins are tasty. Spikes are… not.", p.x + 26, p.y + p.h - 18);
  }

  function renderPlaying() {
    // Background
    const grad = ctx.createLinearGradient(0, 0, 0, LOGICAL_H);
    grad.addColorStop(0, THEME.bgTop);
    grad.addColorStop(1, THEME.bgBottom);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, LOGICAL_W, LOGICAL_H);

    // Solids
    ctx.fillStyle = THEME.ground;
    for (const s of solids) drawRect(s.x - camera.x, s.y - camera.y, s.w, s.h);

    // Ground top shadow
    ctx.fillStyle = THEME.groundShadow;
    for (const s of solids) drawRect(s.x - camera.x, s.y - camera.y, s.w, 4);

    // Moving platforms
    ctx.fillStyle = "rgba(255,255,255,0.35)";
    for (const p of movingPlatforms) drawRect(p.x - camera.x, p.y - camera.y, p.w, p.h);

    // Spikes
    ctx.fillStyle = THEME.spike;
    for (const sp of spikes) drawRect(sp.x - camera.x, sp.y - camera.y, sp.w, sp.h);

    // Coins
    for (const c of coins) {
      if (c.taken) continue;
      ctx.fillStyle = "#f2d14b";
      drawRect(c.x - camera.x, c.y - camera.y, c.w, c.h);
    }

    // Power-ups
    for (const p of powerups) {
      if (p.taken) continue;
      ctx.fillStyle =
        p.type === "star" ? "#ff5bd6" :
        p.type === "speed" ? "#51ff7a" :
        "#4fd8ff";
      drawRect(p.x - camera.x, p.y - camera.y, p.w, p.h);
    }

    // Enemies
    for (const e of enemies) {
      if (!e.alive) continue;
      ctx.fillStyle = (e.type === "jumper") ? "#7c3aed" : "#2b2b2b";
      drawRect(e.x - camera.x, e.y - camera.y, e.w, e.h);

      // eyes for enemies too (same style)
      drawEyes(e.x - camera.x, e.y - camera.y, e.w, e.h, e.vx >= 0 ? 1 : -1);
    }

    // Player body
    const px = player.x - camera.x;
    const py = player.y - camera.y;

    ctx.fillStyle = isInvincible() ? "#fff" : "#111";
    drawRect(px, py, player.w, player.h);

    // Option A Eyes (don’t draw if player is white)
    if (!isInvincible()) {
      drawEyes(px, py, player.w, player.h, player.facing);
    }

    // Dash spark
    if (dashActive()) {
      ctx.fillStyle = "rgba(255,255,255,0.6)";
      drawRect(px - (player.facing === 1 ? 6 : -2), py + 18, 6, 4);
    }

    // Top overlay timer/level name
    ctx.fillStyle = "rgba(0,0,0,0.35)";
    ctx.fillRect(12, 12, 520, 24);
    ctx.fillStyle = "#fff";
    ctx.font = "14px system-ui";
    const elapsed = runActive ? (nowMs() - runStartMs) : (runEndMs - runStartMs);
    ctx.fillText(`${LEVELS[selectedLevelIndex].name} | Time: ${fmtTime(elapsed)}`, 20, 30);

    // Controls hint
    ctx.fillStyle = "rgba(0,0,0,0.35)";
    ctx.fillRect(12, LOGICAL_H - 34, 760, 22);
    ctx.fillStyle = "#fff";
    ctx.font = "12px system-ui";
    ctx.fillText("Shift: Dash   ESC: Menu   R: Restart run", 20, LOGICAL_H - 18);
  }

  function renderGameOver() {
    ctx.fillStyle = "rgba(0,0,0,0.72)";
    ctx.fillRect(0, 0, LOGICAL_W, LOGICAL_H);

    const p = gameOverPanel();
    ctx.fillStyle = "rgba(20,20,20,0.94)";
    ctx.fillRect(p.x, p.y, p.w, p.h);

    ctx.fillStyle = "#fff";
    ctx.font = "bold 42px system-ui";
    ctx.fillText("GAME OVER", p.x + 170, p.y + 80);

    const elapsed = (runEndMs || nowMs()) - runStartMs;
    ctx.font = "20px system-ui";
    ctx.fillStyle = "rgba(255,255,255,0.9)";
    ctx.fillText(`Score: ${player.score}`, p.x + 80, p.y + 140);
    ctx.fillText(`Time:  ${fmtTime(elapsed)}`, p.x + 80, p.y + 175);

    ctx.font = "14px system-ui";
    ctx.fillStyle = "rgba(255,255,255,0.75)";
    ctx.fillText("Enter/R: Retry   M: Menu", p.x + 80, p.y + 220);

    const rr = gameOverRetryRect();
    const mr = gameOverMenuRect();
    ctx.fillStyle = "rgba(255,255,255,0.14)";
    ctx.fillRect(rr.x, rr.y, rr.w, rr.h);
    ctx.fillRect(mr.x, mr.y, mr.w, mr.h);

    ctx.fillStyle = "#fff";
    ctx.font = "bold 16px system-ui";
    ctx.fillText("Retry", rr.x + 78, rr.y + 29);
    ctx.fillText("Menu", mr.x + 78, mr.y + 29);
  }

  function render() {
    if (state === STATE.MENU) renderMenu();
    else if (state === STATE.PLAYING) renderPlaying();
    else renderGameOver();
  }

  // ---------- Update loop timing ----------
  let last = nowMs();

  function update() {
    const n = nowMs();
    let dt = (n - last) / 1000;
    dt = Math.min(dt, 0.033);
    last = n;

    if (state === STATE.MENU) updateMenu();
    else if (state === STATE.PLAYING) updatePlaying(dt);
    else updateGameOver();
  }

  // ---------- Crash-safe loop (no more silent “freeze”) ----------
  function loop() {
    try {
      update();
      render();
    } catch (err) {
      console.error("Game crashed:", err);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = "#000";
      ctx.fillRect(0, 0, LOGICAL_W, LOGICAL_H);
      ctx.fillStyle = "#fff";
      ctx.font = "16px system-ui";
      ctx.fillText("Game crashed. Open console (F12) and paste the red error line.", 20, 40);
      ctx.fillStyle = "rgba(255,255,255,0.85)";
      ctx.fillText(String(err?.message ?? err), 20, 70);
      return;
    }
    requestAnimationFrame(loop);
  }

  // ---------- Boot ----------
  syncHud();
  loop();
})();
