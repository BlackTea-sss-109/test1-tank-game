/* 坦克大战 - 原创实现 */
(() => {
  "use strict";

  const canvas = document.getElementById("gameCanvas");
  const ctx = canvas.getContext("2d");

  const TILE = 24;               // 每块地形格子大小
  const COLS = canvas.width / TILE;   // 26
  const ROWS = canvas.height / TILE;  // 26
  const TANK_SIZE = TILE * 2 - 4;     // 坦克占 2x2 格

  // 地形类型
  const T = { EMPTY: 0, BRICK: 1, STEEL: 2, WATER: 3, GRASS: 4, BASE: 5 };

  // ---------- 游戏状态 ----------
  let map = [];
  let player = null;
  let enemies = [];
  let bullets = [];
  let explosions = [];
  let powerUps = [];
  let score = 0;
  let lives = 3;
  let level = 1;
  let enemiesRemaining = 0;   // 待出场 + 场上
  let maxOnScreen = 4;
  let spawnTimer = 0;
  let gameRunning = false;
  let paused = false;
  let baseAlive = true;
  let shieldTimer = 0;        // 基地护盾
  let keys = {};

  // ---------- 音效（WebAudio 合成，无外部资源） ----------
  let audioCtx = null;
  function beep(freq, dur, type = "square", vol = 0.08) {
    if (!audioCtx) return;
    const o = audioCtx.createOscillator();
    const g = audioCtx.createGain();
    o.type = type;
    o.frequency.value = freq;
    g.gain.setValueAtTime(vol, audioCtx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + dur);
    o.connect(g).connect(audioCtx.destination);
    o.start();
    o.stop(audioCtx.currentTime + dur);
  }
  const sfx = {
    shoot: () => beep(600, 0.08),
    hit: () => beep(200, 0.15, "sawtooth"),
    explode: () => { beep(120, 0.3, "sawtooth", 0.15); beep(80, 0.4, "triangle", 0.12); },
    power: () => { beep(500, 0.1); setTimeout(() => beep(800, 0.15), 100); },
    over: () => { beep(300, 0.3); setTimeout(() => beep(200, 0.5), 300); },
  };

  // ---------- 地图生成 ----------
  function emptyMap() {
    return Array.from({ length: ROWS }, () => new Array(COLS).fill(T.EMPTY));
  }

  function buildMap(lv) {
    const m = emptyMap();
    // 随机砖块块
    const brickClusters = 10 + lv * 2;
    for (let i = 0; i < brickClusters; i++) {
      const cx = Math.floor(Math.random() * (COLS - 4)) + 1;
      const cy = Math.floor(Math.random() * (ROWS - 8)) + 2;
      const w = 2 + Math.floor(Math.random() * 3);
      const h = 2 + Math.floor(Math.random() * 3);
      for (let y = cy; y < cy + h && y < ROWS; y++)
        for (let x = cx; x < cx + w && x < COLS; x++)
          m[y][x] = T.BRICK;
    }
    // 一些钢墙
    for (let i = 0; i < 2 + lv; i++) {
      const x = Math.floor(Math.random() * (COLS - 2)) + 1;
      const y = Math.floor(Math.random() * (ROWS - 10)) + 3;
      m[y][x] = T.STEEL;
      if (x + 1 < COLS) m[y][x + 1] = T.STEEL;
    }
    // 水域
    if (lv >= 2) {
      const wy = 10 + Math.floor(Math.random() * 6);
      for (let x = 4; x < COLS - 4; x++) {
        if (Math.random() < 0.7) m[wy][x] = T.WATER;
      }
    }
    // 草丛
    for (let i = 0; i < 4; i++) {
      const x = Math.floor(Math.random() * (COLS - 3)) + 1;
      const y = Math.floor(Math.random() * (ROWS - 6)) + 2;
      m[y][x] = T.GRASS; m[y][x + 1] = T.GRASS;
      if (y + 1 < ROWS) { m[y + 1][x] = T.GRASS; m[y + 1][x + 1] = T.GRASS; }
    }
    // 清空出生区域（玩家底部中间，敌人顶部）
    clearArea(m, 11, 22, 4, 4);
    clearArea(m, 0, 0, 4, 2);
    clearArea(m, 11, 0, 4, 2);
    clearArea(m, 22, 0, 4, 2);
    // 基地（底部中间）+ 保护砖墙
    const bx = 12, by = 24;
    m[by][bx] = T.BASE;
    m[by][bx + 1] = T.BASE;
    m[by - 1][bx] = T.BASE;
    m[by - 1][bx + 1] = T.BASE;
    // 基地围墙
    for (let x = bx - 1; x <= bx + 2; x++) m[by - 2][x] = T.BRICK;
    m[by - 1][bx - 1] = T.BRICK;
    m[by][bx - 1] = T.BRICK;
    m[by - 1][bx + 2] = T.BRICK;
    m[by][bx + 2] = T.BRICK;
    return m;
  }

  function clearArea(m, x, y, w, h) {
    for (let yy = y; yy < y + h && yy < ROWS; yy++)
      for (let xx = x; xx < x + w && xx < COLS; xx++)
        m[yy][xx] = T.EMPTY;
  }

  // ---------- 碰撞辅助 ----------
  function rectsOverlap(a, b) {
    return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
  }

  // 检查矩形是否与不可穿越地形/边界碰撞
  function mapCollides(x, y, w, h, forBullet = false) {
    if (x < 0 || y < 0 || x + w > canvas.width || y + h > canvas.height) return true;
    const x0 = Math.floor(x / TILE), x1 = Math.floor((x + w - 1) / TILE);
    const y0 = Math.floor(y / TILE), y1 = Math.floor((y + h - 1) / TILE);
    for (let ty = y0; ty <= y1; ty++) {
      for (let tx = x0; tx <= x1; tx++) {
        const t = map[ty][tx];
        if (t === T.STEEL || t === T.BRICK || t === T.BASE) return { tx, ty, t };
        if (!forBullet && t === T.WATER) return { tx, ty, t };
      }
    }
    return null;
  }

  // ---------- 坦克 ----------
  class Tank {
    constructor(x, y, isPlayer, kind = 0) {
      this.x = x; this.y = y;
      this.w = TANK_SIZE; this.h = TANK_SIZE;
      this.isPlayer = isPlayer;
      this.kind = kind;            // 敌方种类 0普通 1快速 2重装
      this.dir = isPlayer ? "up" : "down";
      this.speed = isPlayer ? 2.2 : (kind === 1 ? 2.4 : 1.2);
      this.hp = kind === 2 ? 3 : 1;
      this.cooldown = 0;
      this.fireRate = isPlayer ? 18 : 60 + Math.random() * 60;
      this.moveTimer = 0;
      this.color = isPlayer ? "#ffd369" : (kind === 1 ? "#6bcbef" : kind === 2 ? "#c56cf0" : "#e94560");
      this.alive = true;
      this.treadOffset = 0;
    }

    tryMove(dx, dy) {
      const nx = this.x + dx, ny = this.y + dy;
      if (mapCollides(nx, ny, this.w, this.h)) return false;
      // 坦克间碰撞
      const box = { x: nx, y: ny, w: this.w, h: this.h };
      const all = [player, ...enemies].filter(t => t && t !== this && t.alive);
      for (const t of all) if (rectsOverlap(box, t)) return false;
      this.x = nx; this.y = ny;
      this.treadOffset = (this.treadOffset + 1) % 8;
      return true;
    }

    move(dir) {
      this.dir = dir;
      const s = this.speed;
      if (dir === "up") this.tryMove(0, -s);
      else if (dir === "down") this.tryMove(0, s);
      else if (dir === "left") this.tryMove(-s, 0);
      else this.tryMove(s, 0);
    }

    shoot() {
      if (this.cooldown > 0) return;
      this.cooldown = this.fireRate;
      const cx = this.x + this.w / 2, cy = this.y + this.h / 2;
      let bx = cx, by = cy, vx = 0, vy = 0;
      const bs = this.isPlayer ? 6 : 4;
      if (this.dir === "up") { vy = -bs; by = this.y - 6; }
      if (this.dir === "down") { vy = bs; by = this.y + this.h + 2; }
      if (this.dir === "left") { vx = -bs; bx = this.x - 6; }
      if (this.dir === "right") { vx = bs; bx = this.x + this.w + 2; }
      bullets.push(new Bullet(bx - 3, by - 3, vx, vy, this.isPlayer, this));
      if (this.isPlayer) sfx.shoot();
    }

    update() {
      if (this.cooldown > 0) this.cooldown--;
      if (!this.isPlayer) this.aiUpdate();
    }

    aiUpdate() {
      this.moveTimer--;
      if (this.moveTimer <= 0) {
        // 简单AI：偏向朝玩家/基地方向走
        const dirs = ["up", "down", "left", "right"];
        let choice;
        const targetX = player && player.alive ? player.x : canvas.width / 2;
        const targetY = player && player.alive ? player.y : canvas.height - TILE * 2;
        if (Math.random() < 0.55) {
          const prefer = [];
          if (this.x < targetX) prefer.push("right"); else prefer.push("left");
          if (this.y < targetY) prefer.push("down"); else prefer.push("up");
          choice = prefer[Math.floor(Math.random() * prefer.length)];
        } else {
          choice = dirs[Math.floor(Math.random() * dirs.length)];
        }
        this.dir = choice;
        this.moveTimer = 30 + Math.floor(Math.random() * 90);
      }
      this.move(this.dir);
      if (Math.random() < 0.02) this.shoot();
    }

    draw() {
      const { x, y, w, h, dir, color } = this;
      ctx.save();
      ctx.translate(x + w / 2, y + h / 2);
      const angle = { up: 0, right: Math.PI / 2, down: Math.PI, left: -Math.PI / 2 }[dir];
      ctx.rotate(angle);
      ctx.translate(-w / 2, -h / 2);
      // 履带
      ctx.fillStyle = "#333";
      ctx.fillRect(0, 0, 8, h);
      ctx.fillRect(w - 8, 0, 8, h);
      ctx.fillStyle = "#555";
      for (let i = 0; i < h; i += 8) {
        const off = this.treadOffset % 8;
        ctx.fillRect(1, (i + off) % h, 6, 3);
        ctx.fillRect(w - 7, (i + off) % h, 6, 3);
      }
      // 车身
      ctx.fillStyle = color;
      ctx.fillRect(8, 4, w - 16, h - 8);
      // 炮塔
      ctx.fillStyle = this.isPlayer ? "#fff3b0" : "#2f3542";
      ctx.beginPath();
      ctx.arc(w / 2, h / 2, 8, 0, Math.PI * 2);
      ctx.fill();
      // 炮管
      ctx.fillStyle = "#222";
      ctx.fillRect(w / 2 - 3, -6, 6, h / 2 + 6);
      // 重装甲标记
      if (this.kind === 2) {
        ctx.strokeStyle = "#fff";
        ctx.lineWidth = 2;
        ctx.strokeRect(10, 6, w - 20, h - 12);
      }
      ctx.restore();
    }
  }

  // ---------- 子弹 ----------
  class Bullet {
    constructor(x, y, vx, vy, fromPlayer, owner) {
      this.x = x; this.y = y; this.vx = vx; this.vy = vy;
      this.w = 6; this.h = 6;
      this.fromPlayer = fromPlayer;
      this.owner = owner;
      this.dead = false;
    }
    update() {
      this.x += this.vx; this.y += this.vy;
      // 出界
      if (this.x < 0 || this.y < 0 || this.x > canvas.width || this.y > canvas.height) {
        this.dead = true; return;
      }
      // 地形
      const hit = mapCollides(this.x, this.y, this.w, this.h, true);
      if (hit) {
        this.dead = true;
        if (hit.t === T.BRICK) {
          map[hit.ty][hit.tx] = T.EMPTY;
          sfx.hit();
        } else if (hit.t === T.STEEL) {
          sfx.hit();
        } else if (hit.t === T.BASE) {
          if (shieldTimer <= 0) {
            baseAlive = false;
            gameOver(false);
          }
          sfx.hit();
        }
        explosions.push(new Explosion(this.x, this.y, 12));
        return;
      }
      // 打坦克
      if (this.fromPlayer) {
        for (const e of enemies) {
          if (e.alive && rectsOverlap(this, e)) {
            this.dead = true;
            e.hp--;
            if (e.hp <= 0) {
              e.alive = false;
              score += e.kind === 2 ? 300 : e.kind === 1 ? 200 : 100;
              explosions.push(new Explosion(e.x + e.w / 2, e.y + e.h / 2, 30));
              sfx.explode();
              maybeDropPowerUp(e.x, e.y);
            } else {
              explosions.push(new Explosion(this.x, this.y, 10));
              sfx.hit();
            }
            return;
          }
        }
      } else {
        // 打玩家
        if (player && player.alive && rectsOverlap(this, player)) {
          this.dead = true;
          if (player.shield > 0) {
            explosions.push(new Explosion(this.x, this.y, 10));
            return;
          }
          playerHit();
          return;
        }
        // 敌方子弹互相抵消
        for (const b of bullets) {
          if (b !== this && b.fromPlayer && !b.dead && rectsOverlap(this, b)) {
            this.dead = true; b.dead = true;
            explosions.push(new Explosion(this.x, this.y, 10));
            return;
          }
        }
      }
    }
    draw() {
      ctx.fillStyle = this.fromPlayer ? "#ffd369" : "#ff6b6b";
      ctx.beginPath();
      ctx.arc(this.x + 3, this.y + 3, 4, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // ---------- 爆炸效果 ----------
  class Explosion {
    constructor(x, y, maxR) {
      this.x = x; this.y = y; this.r = 4; this.maxR = maxR; this.dead = false;
    }
    update() {
      this.r += 2;
      if (this.r >= this.maxR) this.dead = true;
    }
    draw() {
      const alpha = 1 - this.r / this.maxR;
      ctx.strokeStyle = `rgba(255, ${Math.floor(150 * alpha + 80)}, 0, ${alpha})`;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(this.x, this.y, this.r, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  // ---------- 道具 ----------
  const POWER_TYPES = ["star", "shield", "life"];
  class PowerUp {
    constructor(x, y, type) {
      this.x = x; this.y = y; this.w = 20; this.h = 20;
      this.type = type; this.timer = 600; this.dead = false;
    }
    update() {
      if (--this.timer <= 0) this.dead = true;
      if (player && player.alive && rectsOverlap(this, player)) {
        this.dead = true;
        sfx.power();
        if (this.type === "star") { player.fireRate = Math.max(8, player.fireRate - 4); player.speed += 0.3; }
        if (this.type === "shield") { player.shield = 600; }
        if (this.type === "life") { lives++; }
      }
    }
    draw() {
      const blink = this.timer < 120 && Math.floor(this.timer / 10) % 2 === 0;
      if (blink) return;
      const icons = { star: "★", shield: "🛡", life: "❤" };
      const colors = { star: "#ffd369", shield: "#6bcbef", life: "#ff6b81" };
      ctx.fillStyle = colors[this.type];
      ctx.fillRect(this.x, this.y, this.w, this.h);
      ctx.fillStyle = "#16213e";
      ctx.font = "bold 14px sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(icons[this.type], this.x + 10, this.y + 11);
    }
  }

  function maybeDropPowerUp(x, y) {
    if (Math.random() < 0.25) {
      const type = POWER_TYPES[Math.floor(Math.random() * POWER_TYPES.length)];
      powerUps.push(new PowerUp(
        Math.min(Math.max(x, 0), canvas.width - 20),
        Math.min(Math.max(y, 0), canvas.height - 20),
        type
      ));
    }
  }

  // ---------- 玩家 ----------
  function createPlayer() {
    const p = new Tank(canvas.width / 2 - TANK_SIZE / 2, canvas.height - TANK_SIZE - 4, true);
    p.shield = 180; // 出生保护
    return p;
  }

  function playerHit() {
    explosions.push(new Explosion(player.x + player.w / 2, player.y + player.h / 2, 30));
    sfx.explode();
    lives--;
    if (lives < 0) { gameOver(false); return; }
    player = createPlayer();
  }

  // ---------- 敌人刷新 ----------
  function spawnEnemy() {
    const spots = [TILE, canvas.width / 2 - TANK_SIZE / 2, canvas.width - TANK_SIZE - TILE];
    const x = spots[Math.floor(Math.random() * spots.length)];
    const box = { x, y: TILE, w: TANK_SIZE, h: TANK_SIZE };
    const all = [player, ...enemies].filter(t => t && t.alive);
    for (const t of all) if (rectsOverlap(box, t)) return;
    const r = Math.random();
    const kind = r < 0.5 ? 0 : r < 0.8 ? 1 : 2;
    const e = new Tank(x, TILE, false, kind);
    e.shield = 0;
    enemies.push(e);
    enemiesRemaining--;
  }

  // ---------- 关卡 ----------
  function startLevel(lv) {
    level = lv;
    map = buildMap(lv);
    enemies = [];
    bullets = [];
    explosions = [];
    powerUps = [];
    enemiesRemaining = 8 + lv * 4;
    maxOnScreen = Math.min(4 + Math.floor(lv / 2), 6);
    spawnTimer = 0;
    shieldTimer = 0;
    baseAlive = true;
    player = createPlayer();
    updateHUD();
  }

  function gameOver(win) {
    gameRunning = false;
    sfx.over();
    showOverlay(
      win ? "🎉 胜利！" : "💥 游戏结束",
      `最终得分: ${score}  到达关卡: ${level}`,
      "再来一局"
    );
  }

  // ---------- HUD / 界面 ----------
  const scoreEl = document.getElementById("score");
  const livesEl = document.getElementById("lives");
  const levelEl = document.getElementById("level");
  const enemiesEl = document.getElementById("enemies");
  function updateHUD() {
    scoreEl.textContent = `得分: ${score}`;
    livesEl.textContent = `生命: ${Math.max(lives, 0)}`;
    levelEl.textContent = `关卡: ${level}`;
    enemiesEl.textContent = `敌人: ${enemiesRemaining + enemies.filter(e => e.alive).length}`;
  }

  const overlay = document.getElementById("overlay");
  const overlayTitle = document.getElementById("overlayTitle");
  const overlayText = document.getElementById("overlayText");
  const startBtn = document.getElementById("startBtn");
  function showOverlay(title, text, btnText) {
    overlayTitle.textContent = title;
    overlayText.textContent = text;
    startBtn.textContent = btnText;
    overlay.classList.remove("hidden");
  }
  function hideOverlay() { overlay.classList.add("hidden"); }

  // ---------- 地图绘制 ----------
  function drawMap(layer) {
    for (let y = 0; y < ROWS; y++) {
      for (let x = 0; x < COLS; x++) {
        const t = map[y][x];
        const px = x * TILE, py = y * TILE;
        if (layer === "ground") {
          if (t === T.BRICK) {
            ctx.fillStyle = "#b34724";
            ctx.fillRect(px, py, TILE, TILE);
            ctx.strokeStyle = "#7a2f15";
            ctx.lineWidth = 1;
            ctx.strokeRect(px + 0.5, py + 0.5, TILE - 1, TILE / 2 - 1);
            ctx.strokeRect(px + 0.5, py + TILE / 2 + 0.5, TILE - 1, TILE / 2 - 1);
          } else if (t === T.STEEL) {
            ctx.fillStyle = "#9aa5b1";
            ctx.fillRect(px, py, TILE, TILE);
            ctx.fillStyle = "#c8d0d8";
            ctx.fillRect(px + 3, py + 3, TILE - 6, TILE - 6);
          } else if (t === T.WATER) {
            ctx.fillStyle = "#1e5aa8";
            ctx.fillRect(px, py, TILE, TILE);
            ctx.strokeStyle = "#3d7dd8";
            const off = Math.floor(Date.now() / 400) % 2 ? 4 : 0;
            ctx.beginPath();
            ctx.moveTo(px + 3 + off, py + 8);
            ctx.lineTo(px + 10 + off, py + 8);
            ctx.moveTo(px + 12 - off, py + 16);
            ctx.lineTo(px + 20 - off, py + 16);
            ctx.stroke();
          } else if (t === T.BASE) {
            ctx.fillStyle = baseAlive ? "#ffd369" : "#555";
            ctx.fillRect(px, py, TILE, TILE);
            ctx.fillStyle = "#16213e";
            ctx.font = "16px sans-serif";
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            ctx.fillText("★", px + TILE / 2, py + TILE / 2 + 1);
          }
        } else if (layer === "top" && t === T.GRASS) {
          ctx.fillStyle = "rgba(46, 139, 60, 0.85)";
          ctx.fillRect(px, py, TILE, TILE);
          ctx.fillStyle = "rgba(80, 200, 100, 0.6)";
          ctx.fillRect(px + 4, py + 4, 4, 4);
          ctx.fillRect(px + 14, py + 10, 4, 4);
        }
      }
    }
    // 基地护盾
    if (shieldTimer > 0) {
      ctx.strokeStyle = `rgba(107, 203, 239, ${0.4 + 0.3 * Math.sin(Date.now() / 100)})`;
      ctx.lineWidth = 3;
      ctx.strokeRect(11 * TILE, 23 * TILE, TILE * 4, TILE * 3);
    }
  }

  // ---------- 主循环 ----------
  function update() {
    // 玩家输入
    if (player && player.alive) {
      let moved = false;
      if (keys["ArrowUp"] || keys["KeyW"]) { player.move("up"); moved = true; }
      else if (keys["ArrowDown"] || keys["KeyS"]) { player.move("down"); moved = true; }
      else if (keys["ArrowLeft"] || keys["KeyA"]) { player.move("left"); moved = true; }
      else if (keys["ArrowRight"] || keys["KeyD"]) { player.move("right"); moved = true; }
      if (keys["Space"]) player.shoot();
      if (player.shield > 0) player.shield--;
    }

    // 敌人
    for (const e of enemies) if (e.alive) e.update();
    enemies = enemies.filter(e => e.alive);

    // 刷新敌人
    if (enemiesRemaining > 0 && enemies.length < maxOnScreen) {
      if (--spawnTimer <= 0) {
        spawnEnemy();
        spawnTimer = Math.max(60, 150 - level * 10);
      }
    }

    // 子弹
    for (const b of bullets) b.update();
    bullets = bullets.filter(b => !b.dead);

    // 爆炸
    for (const ex of explosions) ex.update();
    explosions = explosions.filter(e => !e.dead);

    // 道具
    for (const p of powerUps) p.update();
    powerUps = powerUps.filter(p => !p.dead);

    if (shieldTimer > 0) shieldTimer--;

    // 过关判定
    if (enemiesRemaining === 0 && enemies.length === 0 && baseAlive) {
      score += 500;
      startLevel(level + 1);
    }

    updateHUD();
  }

  function draw() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    drawMap("ground");
    for (const p of powerUps) p.draw();
    if (player && player.alive) {
      player.draw();
      // 出生/道具护盾
      if (player.shield > 0) {
        ctx.strokeStyle = `rgba(107, 203, 239, ${0.5 + 0.3 * Math.sin(Date.now() / 80)})`;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(player.x + player.w / 2, player.y + player.h / 2, player.w / 2 + 6, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
    for (const e of enemies) e.draw();
    for (const b of bullets) b.draw();
    drawMap("top"); // 草丛盖在坦克上
    for (const ex of explosions) ex.draw();
    if (paused) {
      ctx.fillStyle = "rgba(0,0,0,0.5)";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = "#ffd369";
      ctx.font = "bold 40px sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("已暂停", canvas.width / 2, canvas.height / 2);
    }
  }

  function loop() {
    if (!gameRunning) return;
    if (!paused) update();
    draw();
    requestAnimationFrame(loop);
  }

  // ---------- 输入 ----------
  document.addEventListener("keydown", (e) => {
    if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Space"].includes(e.code)) {
      e.preventDefault();
    }
    keys[e.code] = true;
    if (e.code === "KeyP" && gameRunning) paused = !paused;
  });
  document.addEventListener("keyup", (e) => { keys[e.code] = false; });

  startBtn.addEventListener("click", () => {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    score = 0;
    lives = 3;
    hideOverlay();
    startLevel(1);
    if (!gameRunning) {
      gameRunning = true;
      loop();
    }
  });

  // 初始画面
  map = buildMap(1);
  draw();
})();
