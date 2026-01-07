// game.js — FULL WORKING FILE (everything included)
// Features:
// - Start screen (level select) + click support
// - Multiple levels from window.LEVELS (tilemap.js)
// - Per-level physics: friction, accel, gravity, jumpMult
// - Double jump
// - Coins, spikes, power-ups: speed(s), jump-boost(j), star(*)
// - Enemies: walker (e), jumping enemy (J)
// - Dash (Shift) with cooldown
// - Moving platforms via level.movingPlatforms (stable riding + crush protection)
// - Game over screen showing score + time
//
// Requires in HTML:
//   <canvas id="game" width="960" height="540"></canvas>
//   <div id="score"></div><div id="lives"></div><div id="power"></div>
// And tilemap.js must set window.LEVELS.

// Fix "needs F11" height issues by using real visible height
function setAppHeight() {
  document.documentElement.style.setProperty("--app-h", `${window.innerHeight}px`);
}
window.addEventListener("resize", setAppHeight);
window.addEventListener("orientationchange", setAppHeight);
setAppHeight();

(() => {
  // ---------- Safety checks ----------
  if (!window.LEVELS || !Array.isArray(window.LEVELS) || window.LEVELS.length === 0) {
    console.error("LEVELS not found. Make sure tilemap.js is loaded before game.js");
    return;
  }

  const canvas = document.getElementById("game");
  if (!canvas) {
    console.error('Canvas with id="game" not found.');
    return;
  }
  const ctx = canvas.getContext("2d");

  // --- High-res rendering WITHOUT changing gameplay zoom ---
const LOGICAL_W = 960;
const LOGICAL_H = 540;

function setCanvasHiDPI() {
  const dpr = Math.min(window.devicePixelRatio || 1, 2); // cap at 2 for performance
  canvas.width = Math.floor(LOGICAL_W * dpr);
  canvas.height = Math.floor(LOGICAL_H * dpr);

  // Keep the game's coordinate system at 960x540
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}
setCanvasHiDPI();
window.addEventListener("resize", setCanvasHiDPI);


  const scoreEl = document.getElementById("score");
  const livesEl = document.getElementById("lives");
  const powerEl = document.getElementById("power");

  // ---------- Tuning ----------
  const DASH = {
    durationMs: 300,
    cooldownMs: 1800,
    speedMult: 2.2,
    decay: 0.985, // slight slowdown while dashing
  };

  const JUMPER = {
    hopEveryMs: 1200,
    hopVel: 700,
    walkSpeed: 85,
  };

  // ---------- Input ----------
  const keys = new Set();
  window.addEventListener("keydown", (e) => {
    if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Space"].includes(e.code)) e.preventDefault();
    keys.add(e.code);
  });
  window.addEventListener("keyup", (e) => keys.delete(e.code));
  const isDown = (...codes) => codes.some((c) => keys.has(c));

  // Click for UI
  let click = null;
  canvas.addEventListener("mousedown", (e) => {
    const rect = canvas.getBoundingClientRect();
    click = {
      x: ((e.clientX - rect.left) / rect.width) * canvas.width,
      y: ((e.clientY - rect.top) / rect.height) * canvas.height,
    };
  });

  // ---------- Utils ----------
  const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
  const lerp = (a, b, t) => a + (b - a) * t;

  function aabb(a, b) {
    return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
  }

  function fmtTime(ms) {
    const totalSec = Math.max(0, Math.floor(ms / 1000));
    const m = Math.floor(totalSec / 60);
    const s = totalSec % 60;
    return `${m}:${String(s).padStart(2, "0")}`;
  }

  // ---------- State ----------
  const STATE = { MENU: "menu", PLAYING: "playing", GAMEOVER: "gameover" };
  let state = STATE.MENU;
  let selectedLevelIndex = 0;

  let runStartMs = 0;
  let runEndMs = 0;
  let runActive = false;

  // Theme
  let THEME = {
    bgTop: "#6db7ff",
    bgBottom: "#bfe7ff",
    ground: "#3b2a1b",
    groundShadow: "#2a1c12",
    spike: "#b11",
  };

  // ---------- Level data ----------
  let T = 32;
  let map = [];
  let rows = 0;
  let cols = 0;

  let WORLD = {
    w: 0,
    h: 0,
    gravity: 1900,
    friction: 0.82,
    accel: 1.0,
  };

  // per-level jump scaling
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

  // ---------- Entities ----------
  function makeWalker(x, y) {
    return {
      type: "walker",
      x, y,
      w: 28, h: 26,
      vx: 90 * (Math.random() < 0.5 ? -1 : 1),
      vy: 0,
      alive: true,
      onGround: false,
    };
  }

  // Option 3: choose direction based on player spawn.x at spawn time
  function makeJumper(x, y, dir) {
    const d = dir === 0 ? 1 : (dir || 1);
    return {
      type: "jumper",
      x, y,
      w: 28, h: 28,
      vx: JUMPER.walkSpeed * d,
      vy: 0,
      alive: true,
      onGround: false,
      nextHopAt: performance.now() + 500 + Math.random() * 800,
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
      startX, startY,
      endX, endY,
      speed: def.speed ?? 90,
      t: 0,
      dir: 1,
      prevX: startX,
      prevY: startY,
      dxFrame: 0,
      dyFrame: 0,
    };
  }

  // ---------- Parse Level ----------
  function parseLevel() {
    solids.length = 0;
    spikes.length = 0;
    coins.length = 0;
    powerups.length = 0;
    enemies.length = 0;
    movingPlatforms.length = 0;

    // Two-pass: find spawn first (so jumpers can "choose direction")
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

    // Main pass
    for (let ty = 0; ty < rows; ty++) {
      const line = map[ty];
      for (let tx = 0; tx < cols; tx++) {
        const ch = line[tx];
        const r = tileRect(tx, ty);

        if (ch === "#") solids.push(r);
        if (ch === "^") spikes.push({ ...r, w: T, h: T * 0.35, y: r.y + T * 0.65 });

        if (ch === "o") coins.push({
          x: r.x + T * 0.25, y: r.y + T * 0.25, w: T * 0.5, h: T * 0.5, taken: false
        });

        if (ch === "s") powerups.push({
          type: "speed", x: r.x + T * 0.225, y: r.y + T * 0.225, w: T * 0.55, h: T * 0.55, taken: false
        });
        if (ch === "j") powerups.push({
          type: "jump", x: r.x + T * 0.225, y: r.y + T * 0.225, w: T * 0.55, h: T * 0.55, taken: false
        });
        if (ch === "*") powerups.push({
          type: "star", x: r.x + T * 0.225, y: r.y + T * 0.225, w: T * 0.55, h: T * 0.55, taken: false
        });

        if (ch === "e") enemies.push(makeWalker(r.x + 6, r.y + 6));
        if (ch === "J") {
          const dir = (spawn.x > r.x) ? 1 : -1;
          enemies.push(makeJumper(r.x + 6, r.y + 6, dir));
        }
      }
    }

    // Merge solid runs per row (performance)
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

    THEME = {
      bgTop: lvl.theme?.bgTop ?? "#6db7ff",
      bgBottom: lvl.theme?.bgBottom ?? "#bfe7ff",
      ground: lvl.theme?.ground ?? "#3b2a1b",
      groundShadow: lvl.theme?.groundShadow ?? "#2a1c12",
      spike: lvl.theme?.spike ?? "#b11",
    };

    T = lvl.tileSize ?? 32;
    map = (lvl.map ?? []).slice();
    rows = map.length;
    cols = map[0]?.length ?? 0;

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

  // ---------- Player ----------
  const player = {
    x: 0, y: 0, w: 26, h: 34,
    vx: 0, vy: 0,
    speed: 320,
    baseJumpVel: 740,
    onGround: false,
    jumpsLeft: 2,
    lives: 3,
    score: 0,
    facing: 1,

    invincibleUntil: 0,
    speedBoostUntil: 0,
    jumpBoostUntil: 0,
    hurtCooldownUntil: 0,

    riding: null, // moving platform ref
    dashActiveUntil: 0,
    dashCooldownUntil: 0,
  };

  function isInvincible() { return performance.now() < player.invincibleUntil; }
  function hasSpeedBoost() { return performance.now() < player.speedBoostUntil; }
  function hasJumpBoost() { return performance.now() < player.jumpBoostUntil; }
  function dashActive() { return performance.now() < player.dashActiveUntil; }
  function dashReady() { return performance.now() >= player.dashCooldownUntil; }

  function currentSpeed() { return player.speed * (hasSpeedBoost() ? 1.45 : 1); }
  function currentJumpVel() {
    const boost = hasJumpBoost() ? 1.25 : 1;
    return player.baseJumpVel * boost * JUMP_MULT;
  }

  function powerName() {
    const now = performance.now();
    if (now < player.invincibleUntil) return "STAR";
    if (now < player.jumpBoostUntil) return "JUMP";
    if (now < player.speedBoostUntil) return "SPEED";
    return "none";
  }

  function syncHud() {
    if (scoreEl) scoreEl.textContent = String(player.score);
    if (livesEl) livesEl.textContent = String(player.lives);

    const dashTxt = dashReady()
      ? "Dash: ready"
      : `Dash: ${Math.ceil((player.dashCooldownUntil - performance.now()) / 1000)}s`;

    if (powerEl) powerEl.textContent = `${powerName()} | ${dashTxt}`;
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

    runStartMs = performance.now();
    runEndMs = 0;
    runActive = true;
  }

  function endRunGameOver() {
    runEndMs = performance.now();
    runActive = false;
    state = STATE.GAMEOVER;
    syncHud();
  }

  function resetPlayer(loseLife = true) {
    const now = performance.now();

    if (loseLife && !isInvincible() && now > player.hurtCooldownUntil) {
      player.lives = Math.max(0, player.lives - 1);
      player.hurtCooldownUntil = now + 900;
    }

    player.x = spawn.x;
    player.y = spawn.y;
    player.vx = 0;
    player.vy = 0;
    player.onGround = false;
    player.jumpsLeft = 2;
    player.riding = null;
    player.dashActiveUntil = 0;

    if (player.lives <= 0) {
      endRunGameOver();
      return;
    }
    syncHud();
  }

  // ---------- Moving platforms ----------
  function updateMovingPlatforms(dt) {
    for (const p of movingPlatforms) {
      p.prevX = p.x;
      p.prevY = p.y;

      const dx = p.endX - p.startX;
      const dy = p.endY - p.startY;
      const pathLen = Math.hypot(dx, dy) || 1;

      const step = (p.speed * dt) / pathLen;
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
    const playerBottom = player.y + player.h;

    for (const p of movingPlatforms) {
      const horizontallyOver = player.x + player.w > p.x + 1 && player.x < p.x + p.w - 1;
      const onTop = Math.abs(playerBottom - p.y) <= eps && player.vy === 0;
      if (horizontallyOver && onTop) {
        player.riding = p;
        return;
      }
    }
  }

  // Crush protection: platform overlaps player => try to nudge out; if impossible, take damage (unless star)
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
        player.x += t.x;
        player.y += t.y;

        const hitPlatform = aabb(player, p);
        let hitSolid = false;
        for (const s of solids) { if (aabb(player, s)) { hitSolid = true; break; } }

        if (!hitPlatform && !hitSolid) { escaped = true; break; }
        player.x = ox; player.y = oy;
      }

      if (!escaped) {
        if (!isInvincible()) resetPlayer(true);
        else {
          player.y = p.y - player.h - 1;
          player.vy = 0;
        }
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
    const targetX = player.x - canvas.width * 0.4;
    camera.x = clamp(targetX, 0, Math.max(0, WORLD.w - canvas.width));
    camera.y = 0;
  }

  // ---------- Jump + Dash edge detection ----------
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

    if (!pressed) return;
    if (!dashReady()) return;

    const now = performance.now();
    player.dashActiveUntil = now + DASH.durationMs;
    player.dashCooldownUntil = now + DASH.cooldownMs;

    const dir = player.facing || 1;
    player.vx = dir * currentSpeed() * DASH.speedMult;

    // stop super-awkward plummeting mid-dash
    if (player.vy > 450) player.vy = 450;
  }

  // ---------- UI edge detection ----------
  let upWas = false, downWas = false, enterWas = false;
  let escWas = false, rWas = false;
  let goEnterWas = false, goMW = false;

  // ---------- Loop timing ----------
  let last = performance.now();
  let dt = 0;

  // ---------- Menu ----------
  function menuLayout() {
    const panelW = 620, panelH = 360;
    return { x: (canvas.width - panelW) / 2, y: (canvas.height - panelH) / 2, w: panelW, h: panelH };
  }

  function menuHitTest(mx, my) {
    const panel = menuLayout();
    const listX = panel.x + 40;
    const listY = panel.y + 110;
    const rowH = 34;
    for (let i = 0; i < LEVELS.length; i++) {
      const r = { x: listX, y: listY + i * rowH, w: panel.w - 80, h: rowH - 6 };
      if (mx >= r.x && mx <= r.x + r.w && my >= r.y && my <= r.y + r.h) return i;
    }
    return null;
  }

  function startButtonRect() {
    const panel = menuLayout();
    return { x: panel.x + panel.w - 190, y: panel.y + panel.h - 70, w: 150, h: 42 };
  }

  function startButtonHitTest(mx, my) {
    const b = startButtonRect();
    return mx >= b.x && mx <= b.x + b.w && my >= b.y && my <= b.y + b.h;
  }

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
      if (startButtonHitTest(click.x, click.y)) startPressed = true;
      click = null;
    }

    if (startPressed) {
      startNewRun();
      loadLevel(selectedLevelIndex);
      state = STATE.PLAYING;
    }
  }

  // ---------- Enemies ----------
  function updateEnemies(now) {
    for (const e of enemies) {
      if (!e.alive) continue;

      // gravity
      e.vy += WORLD.gravity * dt;

      if (e.type === "jumper") {
        if (e.onGround && now >= e.nextHopAt) {
          e.vy = -JUMPER.hopVel;
          e.nextHopAt = now + JUMPER.hopEveryMs + Math.random() * 250;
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

  // ---------- Playing ----------
  function updatePlaying() {
    const now = performance.now();

    // ESC -> menu
    const escNow = isDown("Escape");
    const escPressed = escNow && !escWas;
    escWas = escNow;
    if (escPressed) { state = STATE.MENU; return; }

    // R -> restart run
    const rNow = isDown("KeyR");
    const rPressed = rNow && !rWas;
    rWas = rNow;
    if (rPressed) { startNewRun(); loadLevel(selectedLevelIndex); return; }

    // Input X
    let ax = 0;
    if (isDown("ArrowLeft", "KeyA")) ax -= 1;
    if (isDown("ArrowRight", "KeyD")) ax += 1;
    if (ax !== 0) player.facing = ax;

    // Dash
    tryDash();

    // Horizontal movement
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

    // Jump
    handleJumpInput();

    // Platforms first
    updateMovingPlatforms(dt);

    // Pre-carry
    if (player.riding) {
      player.x += player.riding.dxFrame || 0;
      player.y += player.riding.dyFrame || 0;
    }

    // Gravity
    player.vy += WORLD.gravity * dt;

    // Collide with solids + moving platforms
    const colliders = solids.concat(movingPlatforms);
    resolveEntity(player, dt, colliders);

    // Platform overlap safety
    crushProtection();
    if (state === STATE.GAMEOVER) return;

    // Riding check
    detectRidingPlatform();

    // Bounds + fall
    player.x = clamp(player.x, 0, WORLD.w - player.w);
    if (player.y > WORLD.h + 200) { resetPlayer(true); return; }

    // Spikes
    for (const sp of spikes) {
      if (aabb(player, sp) && !isInvincible()) { resetPlayer(true); return; }
    }

    // Coins
    for (const c of coins) {
      if (!c.taken && aabb(player, c)) { c.taken = true; player.score += 10; }
    }

    // Powerups
    for (const p of powerups) {
      if (p.taken) continue;
      if (aabb(player, p)) {
        p.taken = true;
        if (p.type === "speed") player.speedBoostUntil = now + 8000;
        if (p.type === "jump")  player.jumpBoostUntil  = now + 8000;
        if (p.type === "star")  player.invincibleUntil = now + 6000;
      }
    }

    // Enemies
    updateEnemies(now);

    // Player vs enemies
    for (const e of enemies) {
      if (!e.alive) continue;
      if (!aabb(player, e)) continue;

      const playerBottomPrev = (player.y - player.vy * dt) + player.h;
      const comingFromAbove = playerBottomPrev <= e.y + 6 && player.vy > 0;

      if (comingFromAbove) {
        e.alive = false;
        player.vy = -currentJumpVel() * 0.65;
        player.score += (e.type === "jumper") ? 70 : 50;
      } else {
        if (!isInvincible()) { resetPlayer(true); return; }
      }
    }

    // Win: reach end -> next level
    if (player.x > WORLD.w - 140) {
      player.score += 250;
      loadLevel((selectedLevelIndex + 1) % LEVELS.length);
    }

    updateCamera();
    syncHud();
  }

  // ---------- Game over ----------
  function gameOverPanel() {
    const w = 640, h = 320;
    return { x: (canvas.width - w) / 2, y: (canvas.height - h) / 2, w, h };
  }
  function gameOverRetryRect() {
    const p = gameOverPanel();
    return { x: p.x + 80, y: p.y + p.h - 80, w: 200, h: 46 };
  }
  function gameOverMenuRect() {
    const p = gameOverPanel();
    return { x: p.x + p.w - 280, y: p.y + p.h - 80, w: 200, h: 46 };
  }
  function hitRect(mx, my, r) {
    return mx >= r.x && mx <= r.x + r.w && my >= r.y && my <= r.y + r.h;
  }

  function updateGameOver() {
    const enterNow = isDown("Enter", "Space");
    const mNow = isDown("KeyM");
    const rNow = isDown("KeyR");

    const enterPressed = enterNow && !goEnterWas;
    const mPressed = mNow && !goMW;
    goEnterWas = enterNow;
    goMW = mNow;

    let retryClick = false;
    let menuClick = false;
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

  // ---------- Update dispatcher ----------
  function update() {
    const now = performance.now();
    dt = (now - last) / 1000;
    dt = Math.min(dt, 0.033);
    last = now;

    if (state === STATE.MENU) updateMenu();
    else if (state === STATE.PLAYING) updatePlaying();
    else updateGameOver();
  }

  // ---------- Render ----------
  function drawRect(x, y, w, h) {
    ctx.fillRect(Math.floor(x), Math.floor(y), w, h);
  }

  function renderPlaying() {
    // Background
    const grad = ctx.createLinearGradient(0, 0, 0, canvas.height);
    grad.addColorStop(0, THEME.bgTop);
    grad.addColorStop(1, THEME.bgBottom);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    // Solids
    ctx.fillStyle = THEME.ground;
    for (const s of solids) drawRect(s.x - camera.x, s.y - camera.y, s.w, s.h);

    // Shadow edge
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

    // Powerups
    for (const p of powerups) {
      if (p.taken) continue;
      ctx.fillStyle =
        p.type === "star" ? "#ff5bd6" :
        p.type === "speed" ? "#51ff7a" :
        "#4fd8ff"; // jump
      drawRect(p.x - camera.x, p.y - camera.y, p.w, p.h);
    }

    // Enemies
    for (const e of enemies) {
      if (!e.alive) continue;
      ctx.fillStyle = (e.type === "jumper") ? "#7c3aed" : "#2b2b2b";
      drawRect(e.x - camera.x, e.y - camera.y, e.w, e.h);
      ctx.fillStyle = "#fff";
      drawRect(e.x - camera.x + 6, e.y - camera.y + 9, 4, 4);
      drawRect(e.x - camera.x + e.w - 10, e.y - camera.y + 9, 4, 4);
    }

    // Player
    const inv = isInvincible();
    ctx.fillStyle = inv ? "#fff" : "#111";
    drawRect(player.x - camera.x, player.y - camera.y, player.w, player.h);

    // dash spark
    if (dashActive()) {
      ctx.fillStyle = "rgba(255,255,255,0.6)";
      drawRect(player.x - camera.x - (player.facing === 1 ? 6 : -2), player.y - camera.y + 18, 6, 4);
    }

    // eye
    ctx.fillStyle = inv ? "#111" : "#fff";
    const eyeX = player.facing === 1 ? player.x + player.w - 8 : player.x + 4;
    drawRect(eyeX - camera.x, player.y - camera.y + 10, 4, 4);

    // Level name + timer
    ctx.fillStyle = "rgba(0,0,0,0.35)";
    ctx.fillRect(12, 44, 360, 22);
    ctx.fillStyle = "#fff";
    ctx.font = "14px system-ui";
    ctx.fillText(LEVELS[selectedLevelIndex].name ?? `Level ${selectedLevelIndex + 1}`, 20, 60);

    const elapsed = runActive ? (performance.now() - runStartMs) : (runEndMs - runStartMs);
    ctx.fillStyle = "rgba(0,0,0,0.35)";
    ctx.fillRect(12, 70, 160, 22);
    ctx.fillStyle = "#fff";
    ctx.fillText(`Time: ${fmtTime(elapsed)}`, 20, 86);

    // Controls
    ctx.fillStyle = "rgba(0,0,0,0.35)";
    ctx.fillRect(12, canvas.height - 36, 820, 24);
    ctx.fillStyle = "#fff";
    ctx.fillText("Shift: Dash   ESC: Menu   R: Restart run", 20, canvas.height - 18);
  }

  function renderMenu() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    ctx.fillStyle = "rgba(0,0,0,0.35)";
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    const panel = menuLayout();
    ctx.fillStyle = "rgba(20,20,20,0.92)";
    ctx.fillRect(panel.x, panel.y, panel.w, panel.h);

    ctx.fillStyle = "#fff";
    ctx.font = "28px system-ui";
    ctx.fillText("Level Select", panel.x + 30, panel.y + 60);

    ctx.font = "14px system-ui";
    ctx.fillStyle = "rgba(255,255,255,0.8)";
    ctx.fillText("↑/↓ or W/S to choose, Enter/Space to start, click to select.", panel.x + 30, panel.y + 86);

    const listX = panel.x + 40;
    const listY = panel.y + 110;
    const rowH = 34;

    for (let i = 0; i < LEVELS.length; i++) {
      const y = listY + i * rowH;
      const isSel = i === selectedLevelIndex;

      ctx.fillStyle = isSel ? "rgba(255,255,255,0.18)" : "rgba(255,255,255,0.06)";
      ctx.fillRect(listX, y, panel.w - 80, rowH - 6);

      ctx.fillStyle = isSel ? "#fff" : "rgba(255,255,255,0.75)";
      ctx.font = isSel ? "bold 16px system-ui" : "16px system-ui";
      ctx.fillText(LEVELS[i].name ?? `Level ${i + 1}`, listX + 12, y + 20);
    }

    const b = startButtonRect();
    ctx.fillStyle = "rgba(255,255,255,0.14)";
    ctx.fillRect(b.x, b.y, b.w, b.h);
    ctx.fillStyle = "#fff";
    ctx.font = "bold 16px system-ui";
    ctx.fillText("Start ▶", b.x + 42, b.y + 27);

    ctx.fillStyle = "rgba(255,255,255,0.55)";
    ctx.font = "12px system-ui";
    ctx.fillText("Tip: if you dash into trouble, you did it faster. That’s progress.", panel.x + 30, panel.y + panel.h - 20);
  }

  function renderGameOver() {
    ctx.fillStyle = "rgba(0,0,0,0.55)";
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    const p = gameOverPanel();
    ctx.fillStyle = "rgba(20,20,20,0.94)";
    ctx.fillRect(p.x, p.y, p.w, p.h);

    ctx.fillStyle = "#fff";
    ctx.font = "bold 42px system-ui";
    ctx.fillText("GAME OVER", p.x + 170, p.y + 80);

    const elapsed = (runEndMs || performance.now()) - runStartMs;

    ctx.font = "20px system-ui";
    ctx.fillStyle = "rgba(255,255,255,0.9)";
    ctx.fillText(`Score: ${player.score}`, p.x + 80, p.y + 140);
    ctx.fillText(`Time:  ${fmtTime(elapsed)}`, p.x + 80, p.y + 175);
    ctx.fillText(`Level: ${LEVELS[selectedLevelIndex].name ?? `Level ${selectedLevelIndex + 1}`}`, p.x + 80, p.y + 210);

    ctx.font = "14px system-ui";
    ctx.fillStyle = "rgba(255,255,255,0.7)";
    ctx.fillText("Press Enter/R to retry, or M to return to Level Select.", p.x + 80, p.y + 240);

    const retry = gameOverRetryRect();
    const menu = gameOverMenuRect();

    ctx.fillStyle = "rgba(255,255,255,0.14)";
    ctx.fillRect(retry.x, retry.y, retry.w, retry.h);
    ctx.fillRect(menu.x, menu.y, menu.w, menu.h);

    ctx.fillStyle = "#fff";
    ctx.font = "bold 16px system-ui";
    ctx.fillText("Retry (Enter/R)", retry.x + 44, retry.y + 29);
    ctx.fillText("Menu (M)", menu.x + 70, menu.y + 29);
  }

  function render() {
    if (state === STATE.MENU) renderMenu();
    else if (state === STATE.PLAYING) renderPlaying();
    else renderGameOver();
  }

  // ---------- Main loop ----------
  function loop() {
    try {
      update();
      render();
    } catch (err) {
      // If anything ever throws, show it clearly instead of "freezing silently"
      console.error("Game crashed:", err);
      ctx.fillStyle = "rgba(0,0,0,0.8)";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = "#fff";
      ctx.font = "16px system-ui";
      ctx.fillText("Game crashed. Check console (F12) for the error.", 40, 80);
      ctx.fillText(String(err?.message ?? err), 40, 110);
      return; // stop loop to avoid spam
    }
    requestAnimationFrame(loop);
  }

  // ---------- Boot ----------
  // Don’t auto-load a level yet; menu will do it.
  syncHud();
  loop();
})();
