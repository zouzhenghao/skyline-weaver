import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const ROOT = process.cwd();
const DIST = path.join(ROOT, 'dist');
const PORT = 4179;

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript', '.css': 'text/css' };
const server = http.createServer((req, res) => {
  const file = path.join(DIST, req.url === '/' ? 'index.html' : req.url.split('?')[0]);
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end('not found'); return; }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});

await new Promise(r => server.listen(PORT, '127.0.0.1', r));

const browser = await puppeteer.launch({
  executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: 'new',
  args: [
    '--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage',
    '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
    '--window-size=1280,720',
  ],
});

const page = await browser.newPage();
await page.setViewport({ width: 1280, height: 720 });
const errors = [];
page.on('pageerror', e => errors.push('PAGEERROR: ' + e.message));
page.on('console', m => { if (m.type() === 'error') errors.push('CONSOLE: ' + m.text()); });

await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'networkidle0' });
await page.waitForFunction(() => !!window.__game, { timeout: 15000 });
await new Promise(r => setTimeout(r, 600));
await page.screenshot({ path: path.join(ROOT, 'shot_v2_start.png') });

// 进入游戏
await page.click('#startBtn');
await new Promise(r => setTimeout(r, 500));
await page.screenshot({ path: path.join(ROOT, 'shot_v2_play.png') });

// 基础信息与状态机测试
const result = await page.evaluate(() => {
  const g = window.__game;
  const { player, city, followCam, challenges, hud } = g;
  const out = { buildings: city.buildings.length, anchors: city.anchors.length, tests: {} };
  const baseInput = (o = {}) => ({
    moveX: 0, moveZ: 0, sprint: false, swingHeld: false,
    jumpPressed: false, swingPressed: false, swingReleased: false,
    attachPressed: false, detachPressed: false, zipPressed: false,
    cameraYaw: followCam.yaw, cameraForward3D: followCam.getForward(),
    ...o,
  });
  const step = (n, o) => { for (let i = 0; i < n; i++) player.update(1 / 60, baseInput(o)); };

  // 1. 地面加速与减速
  player.resetToStart();
  step(60, { moveZ: 1, sprint: true });
  out.tests.groundSprintSpeed = +player.speed.toFixed(2);
  step(60, {});
  out.tests.groundDecelSpeed = +player.speed.toFixed(2);

  // 2. 跳跃与落地
  player.resetToStart();
  step(1, { jumpPressed: true });
  out.tests.jumpState = player.state;
  step(120, {});
  out.tests.afterLanding = { state: player.state, y: +player.pos.y.toFixed(2), grounded: player.grounded };

  // 3. 高速冲向墙面 -> 自动贴墙
  const target = city.buildings.find(b => b.isStart);
  // 放在起始楼北侧墙外，朝 -Z 冲向墙面
  player.pos.set(target.x, 22, target.maxZ + 3.5);
  player.vel.set(0, 0, -24);
  player.state = 'air'; player.grounded = false; player.wallLockTimer = 0;
  followCam.yaw = 0; // 朝 -Z，仅测试碰撞贴墙
  step(30, { moveZ: 0 });
  out.tests.wallImpact = { state: player.state, y: +player.pos.y.toFixed(2), wall: !!player.wall };

  // 4. 攀爬与翻越屋顶（切到攀爬模式并向上）
  if (player.state === 'climb' || player.state === 'wallrun') {
    followCam.yaw = 0;
    step(1, { attachPressed: true }); // 切换攀爬模式
    const climbStart = player.state;
    step(160, { moveZ: 1, sprint: true });
    challenges.update(1 / 60, player, 2);
    out.tests.afterClimb = { climbStart, state: player.state, y: +player.pos.y.toFixed(2), mantles: player.stats.mantles, challengeIndex: challenges.index, score: challenges.score };
  }

  // 5. 蹬墙跳（先以真实碰撞贴墙，再按 Space）
  player.pos.set(target.x, 30, target.maxZ + 1.2);
  player.vel.set(0, 0, -12);
  player.state = 'air'; player.grounded = false; player.wall = null; player.wallLockTimer = 0;
  step(10, {});
  const beforeJump = player.state;
  step(1, { jumpPressed: true });
  out.tests.wallJump = { before: beforeJump, after: player.state, vy: +player.vel.y.toFixed(2), vz: +player.vel.z.toFixed(2) };

  // 6. 摆荡与释放
  player.resetToStart();
  followCam.yaw = 0; // 面向 -Z 城市中心
  step(1, { swingPressed: true, swingHeld: true, moveZ: 1 });
  out.tests.swingStart = { state: player.state, hasSwing: !!player.swing, anchor: player.swing ? player.swing.anchor.toArray().map(v => Math.round(v)) : null };
  step(100, { swingHeld: true, moveZ: 1, sprint: true });
  out.tests.swingSpeed = +player.totalSpeed.toFixed(2);
  out.tests.swingY = +player.pos.y.toFixed(2);
  step(1, { swingHeld: false, swingReleased: true });
  out.tests.swingRelease = { state: player.state, vy: +player.vel.y.toFixed(2), swings: player.stats.swings };

  // 7. 锚点选择
  out.tests.anchorAvailable = !!player.selectAnchor(followCam.getForward());

  // 8. 相机防穿模：把玩家贴到墙角，检查相机不在任何建筑内
  player.pos.set(target.x, 30, target.maxZ + 0.6);
  followCam.update(1 / 60, player, baseInput());
  const cp = g.camera.position;
  let inside = 0;
  for (const b of city.buildings) {
    if (cp.y < b.h && cp.x > b.minX && cp.x < b.maxX && cp.z > b.minZ && cp.z < b.maxZ) inside++;
  }
  out.tests.cameraInsideBuildings = inside;

  // 9. 挑战目标存在
  out.tests.guidance = challenges.getGuidance(player);
  out.tests.challengeTitle = challenges.currentDef.title;

  // 10. 蛛网弹射 F
  player.resetToStart();
  followCam.yaw = 0;
  step(1, { zipPressed: true });
  out.tests.zipStart = { state: player.state, hasTarget: !!player.zip, cooldown: +player.zipCooldown.toFixed(2), speed: +player.totalSpeed.toFixed(1) };
  step(90, {});
  out.tests.zipEnd = { state: player.state, cooldown: +player.zipCooldown.toFixed(2), y: +player.pos.y.toFixed(1) };

  // 11. 贴墙跑方向跟随镜头翻转
  player.pos.set(target.x, 30, target.maxZ + 0.55);
  player.vel.set(18, 5, 0);
  player.state = 'wallrun'; player.grounded = false;
  player.wall = { building: target, normal: new g.camera.position.constructor(0, 0, 1), along: 'z' };
  player.wallTangent.set(1, 0, 0);
  player.wallRunTimer = 2.6; player.wallLockTimer = 0;
  followCam.yaw = -Math.PI * 0.5;
  step(18, { moveZ: 1 });
  const vx1 = player.vel.x;
  followCam.yaw = Math.PI * 0.5;
  step(60, { moveZ: 1 });
  const vx2 = player.vel.x;
  out.tests.wallrunDirection = { before: +vx1.toFixed(1), after: +vx2.toFixed(1), flipped: vx1 > 0 && vx2 < 0 };

  // 12. 墙角顺势弹射
  player.pos.set(target.x + target.w / 2 - 1.5, 30, target.maxZ + 0.55);
  player.vel.set(18, 5, 0);
  player.state = 'wallrun'; player.grounded = false;
  player.wall = { building: target, normal: new g.camera.position.constructor(0, 0, 1), along: 'z' };
  player.wallTangent.set(1, 0, 0);
  player.wallRunTimer = 2.6; player.wallLockTimer = 0;
  followCam.yaw = -Math.PI * 0.5;
  step(12, { moveZ: 1 });
  out.tests.cornerLaunch = { state: player.state, vy: +player.vel.y.toFixed(1), vz: +player.vel.z.toFixed(1) };

  // 13. 镜头仰视不被强制抬到角色上方
  player.resetToStart();
  followCam.pitch = 0.65;
  followCam.update(0.08, player, baseInput());
  out.tests.cameraLookUp = { camY: +g.camera.position.y.toFixed(2), playerY: +player.pos.y.toFixed(2), belowPlayer: g.camera.position.y < player.pos.y + 1.55 };
  followCam.pitch = -0.12;

  // 14. 城市车流
  const t0 = city.cars[0].t;
  city.updateTraffic(0.5);
  out.tests.traffic = { cars: city.cars.length, moved: +(city.cars[0].t - t0).toFixed(2) };

  // 15. 目标指引光柱
  out.tests.guideBeamVisible = challenges.guideBeam.visible;

  // 16. 速度线与落地冲击环
  player.vel.set(0, 0, 40);
  g.effects.update(1 / 60, player);
  g.effects.triggerLand();
  g.effects.update(1 / 60, player);
  out.tests.effects = { speedLines: g.effects.mesh.visible, landRing: g.effects.landRing.visible };

  // 17. 路线挑战重开
  challenges.restart();
  out.tests.challengeRestart = { index: challenges.index, title: challenges.currentDef.title };
  out.tests.records = { bestSpeed: Math.round(player.bestSpeed), bestCombo: player.bestCombo };

  // 18. 操作方向一致性：鼠标右移 / 方向键右 / D 键 / 罗盘均朝屏幕右
  player.resetToStart();
  followCam.yaw = 0; followCam.pitch = 0;
  followCam.dragging = true;
  followCam.lastMouse = { x: 100, y: 100 };
  const yawBefore = followCam.yaw;
  document.dispatchEvent(new MouseEvent('mousemove', { clientX: 140, clientY: 100, movementX: 40 }));
  const yawAfter = followCam.yaw;
  followCam.dragging = false;
  const mouseRight = followCam.getForward().x > 0.05;
  followCam.yaw = 0;
  followCam.update(0.1, player, { turnX: 1, turnY: 0 });
  const arrowRight = followCam.getForward().x > 0.05;
  followCam.yaw = 0;
  player.resetToStart();
  step(12, { moveX: 1 });
  const dRight = player.vel.x > 0.5;
  const fx = -Math.sin(followCam.yaw), fz = -Math.cos(followCam.yaw);
  const rx = Math.cos(followCam.yaw), rz = -Math.sin(followCam.yaw);
  const dx = rx * 10 + fx * 10, dz = rz * 10 + fz * 10;
  const compassDeg = Math.atan2(dx * rx + dz * rz, dx * fx + dz * fz) * 180 / Math.PI;
  out.tests.inputDirection = { yawBefore: +yawBefore.toFixed(3), yawAfter: +yawAfter.toFixed(3), mouseRight, arrowRight, dRight, compassDeg: +compassDeg.toFixed(1), ok: mouseRight && arrowRight && dRight && compassDeg > 40 && compassDeg < 50 };

  // 19. 屋顶垂直扫掠着陆（高速下落不被误判成侧面碰撞弹出）+ 高空硬着陆
  const roof = city.buildings.find(b => !b.isStart && b.h > 25 && b.h < 50);
  player.resetToStart();
  player.pos.set(roof.x, roof.h + 30, roof.z);
  player.vel.set(0, -70, 0);
  player.state = 'air'; player.grounded = false; player.wall = null; player.wallLockTimer = 0;
  player.fallStartY = roof.h + 30;
  const hard0 = player.stats.hardLandings;
  step(180, {});
  out.tests.roofSweepLanding = {
    state: player.state, y: +player.pos.y.toFixed(2), expected: roof.h,
    hardLanding: player.stats.hardLandings > hard0,
    ok: Math.abs(player.pos.y - roof.h) < 0.1 && player.state === 'ground' &&
      player.pos.x > roof.minX && player.pos.x < roof.maxX &&
      player.pos.z > roof.minZ && player.pos.z < roof.maxZ && player.stats.hardLandings > hard0,
  };

  // 20. 跳跃缓冲：落地前 0.1s 按跳，着地瞬间自动起跳
  player.resetToStart();
  player.pos.y = 0.8; player.vel.set(0, -6, 0);
  player.state = 'air'; player.grounded = false; player.airTime = 0.5;
  const jb0 = player.stats.jumps;
  step(1, { jumpPressed: true });
  step(20, {});
  out.tests.jumpBuffer = {
    jumps: player.stats.jumps - jb0, state: player.state, vy: +player.vel.y.toFixed(1),
    ok: player.stats.jumps > jb0 && player.state === 'air' && player.vel.y > 3,
  };

  // 21. 土狼时间：离开屋顶边缘后短时间仍可起跳
  player.resetToStart();
  player.pos.y += 0.5; player.vel.set(0, -1, 0);
  player.state = 'air'; player.grounded = false; player.coyoteTimer = 0.12;
  const cj0 = player.stats.coyoteJumps;
  step(1, { jumpPressed: true });
  out.tests.coyoteJump = {
    jumps: player.stats.coyoteJumps - cj0, vy: +player.vel.y.toFixed(1),
    ok: player.stats.coyoteJumps > cj0 && player.vel.y > 10,
  };

  // 22. 可变跳高：长按 Space 明显高于轻点
  player.resetToStart();
  step(1, { jumpPressed: true, jumpHeld: true });
  let maxHold = player.pos.y;
  for (let i = 0; i < 40; i++) { step(1, { jumpHeld: true }); maxHold = Math.max(maxHold, player.pos.y); }
  player.resetToStart();
  step(1, { jumpPressed: true, jumpHeld: false });
  let maxTap = player.pos.y;
  for (let i = 0; i < 40; i++) { step(1, { jumpHeld: false }); maxTap = Math.max(maxTap, player.pos.y); }
  out.tests.variableJump = { hold: +maxHold.toFixed(2), tap: +maxTap.toFixed(2), ok: maxHold > maxTap + 2 };

  // 23. 超速动量保留：40 m/s 空中按 W 不被强行拉低到 22.5
  player.resetToStart();
  player.pos.set(0, 60, 140);
  player.vel.set(0, 4, -40);
  player.state = 'air'; player.grounded = false; player.wall = null; player.wallLockTimer = 0;
  followCam.yaw = 0;
  step(20, { moveZ: 1 });
  out.tests.momentumAir = { speed: +player.speed.toFixed(1), ok: player.speed > 30 };

  // 24/25. 贴墙跑垂直控制：默认巡航不强制冲顶，Shift+W 主动冲升
  const setupWall = () => {
    player.resetToStart();
    player.pos.set(target.x, 20, target.maxZ + 0.55);
    player.vel.set(18, 2, 0);
    player.state = 'wallrun'; player.grounded = false;
    player.wall = { building: target, normal: new g.camera.position.constructor(0, 0, 1), along: 'z' };
    player.wallTangent.set(1, 0, 0);
    player.wallRunTimer = 2.6; player.wallLockTimer = 0; player.wallCamSign = 1;
    followCam.yaw = -Math.PI * 0.5;
  };
  setupWall();
  step(60, { moveZ: 1 });
  const cruiseRise = player.pos.y - 20;
  setupWall();
  step(60, { moveZ: 1, sprint: true });
  const boostRise = player.pos.y - 20;
  out.tests.wallrunVertical = {
    cruise: +cruiseRise.toFixed(1), boost: +boostRise.toFixed(1),
    ok: cruiseRise < 4 && boostRise > cruiseRise + 3,
  };

  // 26. 摆荡收绳加速
  player.resetToStart(); followCam.yaw = 0;
  step(1, { swingPressed: true, swingHeld: true, moveZ: 1 });
  const rope0 = player.swing ? player.swing.length : 0;
  step(40, { swingHeld: true, moveZ: 1, sprint: true });
  const rope1 = player.swing ? player.swing.length : null;
  out.tests.swingReel = {
    before: +rope0.toFixed(1), after: rope1 ? +rope1.toFixed(1) : null,
    ok: rope1 !== null && rope1 < rope0 - 1.5,
  };

  // 27. 完美跃离：过最低点且径向速度低时松手
  player.resetToStart(); followCam.yaw = 0;
  step(1, { swingPressed: true, swingHeld: true, moveZ: 1 });
  const pr0 = player.stats.perfectReleases;
  if (player.swing) {
    player.swing.time = 0.8;
    player.swing.radial = 0.2;
    player.pos.y = 30;
    player.vel.set(0, 0, -35);
    step(1, { swingHeld: false, swingReleased: true });
  }
  out.tests.perfectRelease = { count: player.stats.perfectReleases - pr0, ok: player.stats.perfectReleases > pr0 };

  // 28. Zip 与 Swing 同帧互斥，不残留双状态
  player.resetToStart(); followCam.yaw = 0;
  step(1, { zipPressed: true, swingPressed: true });
  out.tests.zipSwingMutex = {
    state: player.state, hasZip: !!player.zip, hasSwing: !!player.swing,
    ok: player.state === 'zip' && !!player.zip && !player.swing,
  };

  // 29. 固定子步：不同帧率下相同输入轨迹一致
  const runPath = (dt, frames) => {
    player.resetToStart(); followCam.yaw = 0;
    for (let i = 0; i < frames; i++) player.update(dt, {
      moveX: 0, moveZ: 1, sprint: true, swingHeld: false, jumpPressed: false,
      swingPressed: false, swingReleased: false, attachPressed: false,
      detachPressed: false, zipPressed: false, cameraYaw: 0, cameraForward3D: followCam.getForward(),
    });
    return player.pos.clone();
  };
  const p60 = runPath(1 / 60, 60);
  const p30 = runPath(1 / 30, 30);
  out.tests.fixedStep = { delta: +p60.distanceTo(p30).toFixed(2), ok: p60.distanceTo(p30) < 1.5 };

  // 30. 物理遥测面板
  const panelHidden0 = document.getElementById('physicsPanel').classList.contains('hidden');
  hud.togglePhysicsPanel();
  const panelShown = !document.getElementById('physicsPanel').classList.contains('hidden');
  hud.updatePhysicsPanel(0.016, player);
  const telemetry = document.getElementById('physicsText').textContent;
  hud.togglePhysicsPanel();
  out.tests.physicsPanel = { toggled: panelHidden0 && panelShown, hasTelemetry: telemetry.includes('子步') && telemetry.includes('土狼'), ok: panelHidden0 && panelShown && telemetry.includes('子步') };

  // 31. 俯冲动量转化：高速下坠撞墙后水平速度获得额外提升
  player.resetToStart();
  player.pos.set(target.x, 40, target.maxZ + 2.0);
  player.vel.set(0, -30, -20);
  player.state = 'air'; player.grounded = false; player.wall = null; player.wallLockTimer = 0;
  followCam.yaw = 0;
  step(10, {});
  out.tests.diveConvert = {
    state: player.state, speed: +player.speed.toFixed(1),
    ok: player.state === 'wallrun' && player.speed > 24,
  };

  // 32. 触屏控制模块：摇杆 / 视角滑动 / 动作按钮（合成 pointer 事件模拟触屏）
  const touchOut = (() => {
    const t = g.touch;
    const res = { exists: !!t, isTouchFlag: g.isTouch };
    if (!t) return res;
    t.root.classList.remove('hidden'); // 桌面环境默认隐藏，测试需要展开
    const fire = (el, type, opts) => el.dispatchEvent(new PointerEvent(type, {
      bubbles: true, pointerId: 7, pointerType: 'touch', isPrimary: true, ...opts,
    }));
    // 摇杆：上推前进，右推满冲刺，松开归零
    const joy = document.getElementById('joyBase');
    const r = joy.getBoundingClientRect();
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    fire(joy, 'pointerdown', { clientX: cx, clientY: cy });
    fire(joy, 'pointermove', { clientX: cx, clientY: cy - 44 });
    res.joyForward = { moveZ: +t.moveZ.toFixed(2), moveX: +t.moveX.toFixed(2) };
    fire(joy, 'pointermove', { clientX: cx + 70, clientY: cy });
    res.joySprint = { moveX: +t.moveX.toFixed(2), sprint: t.sprint };
    fire(joy, 'pointerup', { clientX: cx + 70, clientY: cy });
    res.joyRelease = { moveX: t.moveX, moveZ: t.moveZ, sprint: t.sprint };
    // 视角：右侧滑动，右滑视野向右（yaw 减小）
    const cv = document.getElementById('scene');
    g.followCam.yaw = 0;
    fire(cv, 'pointerdown', { pointerId: 8, clientX: 400, clientY: 300 });
    fire(cv, 'pointermove', { pointerId: 8, clientX: 450, clientY: 300 });
    fire(cv, 'pointerup', { pointerId: 8, clientX: 450, clientY: 300 });
    res.lookYaw = +g.followCam.yaw.toFixed(3);
    res.lookOk = g.followCam.yaw < -0.1;
    // 按钮 edges（冻结主循环避免边沿被消费）
    g.freeze = true;
    const press = (id) => { const el = document.getElementById(id); fire(el, 'pointerdown', { pointerId: 9 }); return el; };
    const swingBtn = press('tBtnSwing');
    res.swingHeld = t.swingHeld;
    res.edgesSwingPressed = t.edges.swingPressed;
    fire(swingBtn, 'pointerup', { pointerId: 9 });
    res.edgesSwingReleased = t.edges.swingReleased;
    res.edgesSwingHeldOff = !t.swingHeld;
    const jumpBtn = press('tBtnJump');
    res.jumpHeld = t.jumpHeld;
    res.edgesJump = t.edges.jumpPressed;
    fire(jumpBtn, 'pointerup', { pointerId: 9 });
    res.jumpReleased = !t.jumpHeld;
    press('tBtnWall');
    res.wallToggle = t.edges.wallToggle;
    press('tBtnZip');
    res.zipPressed = t.edges.zipPressed;
    g.freeze = false;
    res.ok = res.joyForward.moveZ > 0.6 && Math.abs(res.joyForward.moveX) < 0.2
      && res.joySprint.sprint && res.joyRelease.moveX === 0 && res.joyRelease.moveZ === 0
      && res.lookOk && res.swingHeld && res.edgesSwingPressed && res.edgesSwingReleased
      && res.edgesSwingHeldOff && res.jumpHeld && res.edgesJump && res.jumpReleased
      && res.wallToggle && res.zipPressed;
    return res;
  })();
  out.tests.touchControls = touchOut;

  // 33. 纪录持久化：写入 localStorage 并可回读
  g.records.bestSpeed = 233; g.records.bestCombo = 9; g.records.bestScore = 1234;
  g.saveRecords();
  const savedRaw = localStorage.getItem('skyline-weaver-records-v1');
  const savedObj = savedRaw ? JSON.parse(savedRaw) : null;
  out.tests.recordsPersist = {
    saved: savedObj,
    ok: !!savedObj && savedObj.bestScore === 1234 && savedObj.bestCombo >= 9 && savedObj.bestSpeed >= 233,
  };
  g.records.bestSpeed = 0; g.records.bestCombo = 0; g.records.bestScore = 0;
  g.saveRecords();

  // 34. 信标猎人挑战：定义存在、指引可用、收集 5 枚后判定完成
  const hunterOk = (() => {
    const defs = challenges.definitions;
    if (defs.length !== 8 || defs[7].title !== '信标猎人') return { ok: false, total: defs.length };
    challenges.index = 7;
    challenges._activate(7);
    const guide = challenges.getGuidance(player);
    let n = 0;
    for (const b of challenges.beacons) { if (n < 5 && !b.collected) { b.collected = true; n++; } }
    const done = defs[7].check(player, challenges.state, challenges);
    const prog = defs[7].progress(challenges.state, challenges);
    challenges.restart();
    return { total: defs.length, guide: !!guide, done, prog: +prog.toFixed(2), ok: !!guide && done && prog === 1 };
  })();
  out.tests.beaconHunter = hunterOk;

  // 35. 滑翔系统：空中展开光翼、下沉率钳制、推进补速、收翼与取消
  const glideOk = (() => {
    player.resetToStart();
    player.pos.set(0, 160, 150); // 高于全部建筑，避免途中撞墙自动吸附
    player.vel.set(0, -9, -26);
    player.state = 'air'; player.grounded = false; player.wall = null; player.wallLockTimer = 0;
    followCam.yaw = 0;
    const input0 = baseInput({ glidePressed: true });
    player.update(1 / 60, input0);
    const started = player.gliding;
    const evt = [];
    player.onEvent = (t, d) => evt.push([t, d]);
    for (let i = 0; i < 120; i++) player.update(1 / 60, baseInput({ moveZ: 1 }));
    const fallRate = player.vel.y;
    const hSpeed = player.speed;
    const dist = Math.hypot(player.pos.x - 0, player.pos.z - 150);
    const glideEndEvt = evt.find(([t]) => t === 'glideEnd');
    // 收翼
    player.update(1 / 60, baseInput({ glidePressed: true }));
    const stopped = !player.gliding;
    // 摆荡取消（回到起始屋顶上空，保证有锚点）
    player.resetToStart();
    followCam.yaw = 0;
    player.pos.y += 30;
    player.vel.set(0, -8, -20);
    player.state = 'air'; player.grounded = false; player.wall = null; player.wallLockTimer = 0;
    player.update(1 / 60, baseInput({ glidePressed: true }));
    const glideRestarted = player.gliding;
    player.update(1 / 60, baseInput({ swingPressed: true, swingHeld: true }));
    const cancelOnSwing = !player.gliding && player.state === 'swing';
    // 挑战定义
    const defs = challenges.definitions;
    const idx = defs.findIndex(d => d.title === '滑翔大师');
    return {
      started, stopped, glideRestarted, cancelOnSwing, fallRate: +fallRate.toFixed(2), hSpeed: +hSpeed.toFixed(1),
      dist: +dist.toFixed(1), glideEndDist: glideEndEvt ? +glideEndEvt[1].distance.toFixed(1) : null,
      challengeIndex: idx, total: defs.length,
      ok: started && stopped && glideRestarted && cancelOnSwing && fallRate > -4.2 && fallRate < -2.4
        && hSpeed > 22 && dist > 40 && idx === 6 && defs.length === 8,
    };
  })();
  out.tests.glideSystem = glideOk;

  // 36. 音效系统：静音开关与风声节点
  const audioOk = (() => {
    const m0 = hud.muted;
    const t1 = hud.toggleMute();
    const mutedOn = hud.muted && !m0;
    const t2 = hud.toggleMute();
    const mutedOff = !hud.muted;
    // 无 AudioContext（无头）时风声接口不抛错
    let windSafe = true;
    try { hud.updateWind(40); hud.updateWind(0); } catch (e) { windSafe = false; }
    return { mutedOn, mutedOff, windSafe, ok: mutedOn && mutedOff && windSafe };
  })();
  out.tests.audioMute = audioOk;

  // 37. 特效：滑翔光翼 / 信标爆闪环 / 连段冲击环
  const fxOk = (() => {
    player.resetToStart();
    player.vel.set(0, -3, -20);
    player.state = 'air'; player.grounded = false; player.gliding = true;
    g.effects.update(0.5, player);
    const wingsShown = g.effects.wings.visible;
    player.gliding = false;
    g.effects.update(1.2, player);
    const wingsHidden = !g.effects.wings.visible;
    player.pos.set(10, 30, 10);
    g.effects.triggerBeacon(player.pos);
    g.effects.update(1 / 60, player);
    const popShown = g.effects.popRing.mesh.visible;
    g.effects.triggerCombo(player.pos);
    g.effects.update(1 / 60, player);
    const comboShown = g.effects.comboRing.mesh.visible;
    g.effects.update(2, player);
    return {
      wingsShown, wingsHidden, popShown, comboShown,
      ok: wingsShown && wingsHidden && popShown && comboShown,
    };
  })();
  out.tests.glideEffects = fxOk;

  // 38. 触屏翼按钮
  const glideBtnOk = (() => {
    const t = g.touch;
    t.root.classList.remove('hidden');
    g.freeze = true;
    const el = document.getElementById('tBtnGlide');
    el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 12, pointerType: 'touch', isPrimary: true }));
    const pressed = t.edges.glidePressed;
    el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 12, pointerType: 'touch', isPrimary: true }));
    g.freeze = false;
    return { pressed, exists: !!el, ok: pressed && !!el };
  })();
  out.tests.glideTouchBtn = glideBtnOk;

  const checks = Object.entries(out.tests).filter(([, v]) => v && typeof v === 'object' && 'ok' in v);
  out.summary = { total: checks.length, passed: checks.filter(([, v]) => v.ok).length, failed: checks.filter(([, v]) => !v.ok).map(([k]) => k) };
  return out;
});

console.log('=== 验证结果 ===');
console.log(JSON.stringify(result, null, 2));
console.log('=== 控制台错误 ===');
console.log(errors.length ? errors.join('\n') : '无');

// 冻结主循环并渲染摆荡画面
await page.evaluate(() => {
  const g = window.__game;
  g.freeze = true;
  g.player.resetToStart();
  g.player.pos.set(38, 52, 152);
  g.player.vel.set(0, 0, -22);
  g.player.state = 'air'; g.player.grounded = false;
  g.followCam.yaw = 0;
  for (let i = 0; i < 34; i++) g.player.update(1 / 60, {
    moveX: 0, moveZ: 1, sprint: true, swingHeld: true, swingPressed: i === 0,
    swingReleased: false, jumpPressed: false, attachPressed: false, detachPressed: false,
    cameraYaw: g.followCam.yaw, cameraForward3D: g.followCam.getForward(),
  });
  g.followCam.update(0.2, g.player, {});
  g.hero.root.position.copy(g.player.pos);
  g.hero.update({ dt: 1 / 60, state: g.player.state, speed: g.player.speed, velocity: g.player.vel, forward: g.player.facing, anchor: g.player.swing?.anchor });
  g.hud.update(1 / 60, g.player, g.followCam, g.camera);
  g.renderer.render(g.city.scene || window.__game.hero.root.parent, g.camera);
});
await page.screenshot({ path: path.join(ROOT, 'shot_v2_swing.png') });

// 渲染贴墙疾跑画面
await page.evaluate(() => {
  const g = window.__game;
  const b = g.city.buildings.find(x => x.isStart);
  g.player.pos.set(b.x, 34, b.maxZ + 0.55);
  g.player.vel.set(18, 5, 0);
  g.player.state = 'wallrun';
  g.player.wall = { building: b, normal: g.player.facing.clone().set(0, 0, 1), along: 'z' };
  g.player.wallTangent.set(1, 0, 0);
  g.followCam.yaw = -Math.PI * 0.5;
  g.followCam.update(0.3, g.player, {});
  g.hero.root.position.copy(g.player.pos);
  g.hero.update({ dt: 1 / 60, state: 'wallrun', speed: 18, velocity: g.player.vel, forward: g.player.facing, wallNormal: g.player.wall.normal, wallTangent: g.player.wallTangent });
  g.hud.update(1 / 60, g.player, g.followCam, g.camera);
  g.renderer.render(g.hero.root.parent, g.camera);
});
await page.screenshot({ path: path.join(ROOT, 'shot_v2_wall.png') });

// 渲染高速弹射 + 车流 + 速度线画面
await page.evaluate(() => {
  const g = window.__game;
  const a = g.city.anchors.find(x => x.y > 65 && x.z < 120 && x.z > 20 && Math.abs(x.x) < 90);
  g.player.resetToStart();
  g.player.pos.set(38, 32, 190);
  g.player.vel.set(0, 14, -45);
  g.player.state = 'zip';
  g.player.zip = { target: a ? a.pos.clone() : g.city.anchors[0].pos.clone(), time: 0.1 };
  g.player.zipCooldown = 1.8;
  g.followCam.yaw = 0;
  g.followCam.pitch = -0.06;
  g.city.updateTraffic(0.3);
  g.effects.triggerLand();
  g.effects.update(1 / 60, g.player);
  g.followCam.update(0.25, g.player, {});
  g.hero.root.position.copy(g.player.pos);
  g.hero.update({ dt: 1 / 60, state: 'swing', speed: g.player.totalSpeed, velocity: g.player.vel, forward: g.player.facing, anchor: g.player.zip.target });
  g.hud.update(1 / 60, g.player, g.followCam, g.camera);
  g.renderer.render(g.hero.root.parent, g.camera);
});
await page.screenshot({ path: path.join(ROOT, 'shot_v3_zip.png') });

// ---------- 移动端布局验证（竖屏 / 横屏） ----------
async function mobileShot(width, height, portrait, file) {
  await page.setViewport({ width, height });
  await page.evaluate((p) => {
    const g = window.__game;
    document.body.classList.add('is-touch');
    document.body.classList.toggle('portrait', p);
    g.touch.root.classList.remove('hidden');
    g.freeze = true;
    g.player.resetToStart();
    g.followCam.yaw = 0.42; g.followCam.pitch = 0.08;
    g.followCam.update(0.25, g.player, {});
    g.hero.root.position.copy(g.player.pos);
    g.hero.update({ dt: 1 / 60, state: 'ground', speed: 0, velocity: g.player.vel, forward: g.player.facing });
    g.hud.update(1 / 60, g.player, g.followCam, g.camera);
    g.renderer.render(g.hero.root.parent, g.camera);
  }, portrait);
  await page.screenshot({ path: path.join(ROOT, file) });
  return page.evaluate((p) => {
    const vw = innerWidth, vh = innerHeight;
    const ids = ['joyBase', 'tBtnJump', 'tBtnSwing', 'tBtnZip', 'tBtnWall', 'tBtnGlide', 'tBtnFull', 'tBtnPause'];
    const pos = {};
    let all = true;
    for (const id of ids) {
      const r = document.getElementById(id).getBoundingClientRect();
      const inView = r.width > 0 && r.right > 0 && r.bottom > 0 && r.left < vw && r.top < vh;
      pos[id] = inView;
      if (!inView) all = false;
    }
    const status = document.querySelector('.status-panel').getBoundingClientRect();
    const challenge = document.querySelector('.challenge-panel').getBoundingClientRect();
    const overlap = !(status.right < challenge.left || challenge.right < status.left);
    return { viewport: `${vw}x${vh}`, portrait: p, buttonsInView: pos, allButtonsInView: all, panelsOverlap: overlap };
  }, portrait);
}

const mobilePortrait = await mobileShot(390, 844, true, 'shot_mobile_portrait.png');
const mobileLandscape = await mobileShot(844, 390, false, 'shot_mobile_landscape.png');
console.log('=== 移动端布局 ===');
console.log(JSON.stringify({ portrait: mobilePortrait, landscape: mobileLandscape }, null, 2));

await browser.close();
server.close();
