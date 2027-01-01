import * as THREE from 'three';

// ---------- 手感常量（统一调参入口） ----------
const FIXED_H = 1 / 120;          // 固定物理子步
const MAX_SUBSTEPS = 12;          // 单帧最多子步，防止卡顿时穿墙
const GRAVITY = 26;
const RADIUS = 0.46;
const HEIGHT = 1.8;
const MAX_RUN = 13;
const MAX_SPRINT = 22.5;
const GROUND_ACCEL = 68;
const GROUND_DECEL = 46;
const AIR_ACCEL = 24;
const AIR_TURN = 30;              // 超速状态下的侧向转向加速度（保留动量）
const AIR_BRAKE = 28;             // 主动反向制动
const JUMP_VEL = 13.2;
const JUMP_BUFFER = 0.14;         // 落地前预输入跳跃缓冲
const COYOTE_TIME = 0.12;         // 离开边缘后的土狼时间
const JUMP_HOLD_TIME = 0.22;      // 长按高跳窗口
const WALL_RUN_MIN = 15;
const WALL_RUN_MAX = 27;
const WALL_RUN_TIME = 2.6;
const WALL_LIFT_IDLE = 1.2;       // 贴墙跑默认轻微爬升，不强制冲顶
const WALL_LIFT_BOOST = 7.5;      // Shift+W 主动冲升
const CLIMB_SPEED = 10;
const CLIMB_SPRINT = 15;
const WALL_JUMP_OUT = 14;
const WALL_JUMP_UP = 15;
const SWING_GRAVITY = 25;
const SWING_MAX_SPEED = 56;
const SWING_RANGE = 82;
const SWING_REEL_IN = 3.4;        // W/Shift 收绳速率
const SWING_REEL_OUT = 4.2;       // S 放绳速率
const ZIP_SPEED = 48;
const ZIP_COOLDOWN = 2.2;
const GLIDE_FALL = -3.4;          // 滑翔时的目标下沉速率
const GLIDE_MAX = MAX_SPRINT + 3; // 滑翔水平速度上限（保动量）

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const clamp = (v, lo, hi) => v < lo ? lo : (v > hi ? hi : v);

export class PlayerController {
  constructor(city, hero, onEvent = () => {}) {
    this.city = city;
    this.hero = hero;
    this.onEvent = onEvent;
    this.pos = V(0, 0, 0);
    this.vel = V(0, 0, 0);
    this.state = 'ground';
    this.grounded = true;
    this.facing = V(0, 0, 1);
    this.wall = null;
    this.wallTangent = V(1, 0, 0);
    this.wallRunTimer = 0;
    this.wallRunCap = WALL_RUN_MIN + 4;
    this.wallCamSign = 1;
    this.wallLockId = -1;
    this.wallLockTimer = 0;
    this.swing = null;
    this.zip = null;
    this.zipCooldown = 0;
    this.swingReleaseGrace = 0;
    this.jumpBufferTimer = 0;
    this.coyoteTimer = 0;
    this.jumpHoldTimer = 0;
    this.landRecoveryTimer = 0;
    this.fallStartY = 0;
    this.lastWallBuildingId = -1;
    this.bestSpeed = 0;
    this.bestCombo = 0;
    this.lastAnchor = null;
    this.airTime = 0;
    this.lastGroundY = 0;
    this.gliding = false;
    this.glideTimer = 0;
    this.glideStartPos = V();
    this.prevSpeed = 0;
    this.flow = 0;
    this.combo = 0;
    this.comboTimer = 0;
    this.lastSubsteps = 1;
    this.stats = {
      wallRuns: 0, wallJumps: 0, swings: 0, swingChains: 0,
      jumps: 0, mantles: 0, maxSpeed: 0, perfectReleases: 0,
      coyoteJumps: 0, hardLandings: 0, airChanges: 0,
    };
    this.resetToStart();
  }

  resetToStart() {
    const b = this.city.startBuilding;
    this.pos.set(b.x, b.h + 0.02, b.z + 6);
    this.vel.set(0, 0, 0);
    this.state = 'ground';
    this.grounded = true;
    this.wall = null;
    this.swing = null;
    this.zip = null;
    this.zipCooldown = 0;
    this.wallLockTimer = 0;
    this.wallLockId = -1;
    this.wallCamSign = 1;
    this.wallRunCap = WALL_RUN_MIN + 4;
    this.jumpBufferTimer = 0;
    this.coyoteTimer = 0;
    this.jumpHoldTimer = 0;
    this.landRecoveryTimer = 0;
    this.swingReleaseGrace = 0;
    this.fallStartY = this.pos.y;
    this.airTime = 0;
    this.gliding = false;
    this.glideTimer = 0;
    this.facing.set(0, 0, -1);
    this.onEvent('reset', {});
  }

  get speed() { return Math.hypot(this.vel.x, this.vel.z); }
  get totalSpeed() { return this.vel.length(); }

  bumpCombo(label) {
    this.combo += 1;
    this.comboTimer = 3.6;
    this.flow = Math.min(1, this.flow + 0.16);
  }

  /** 寻找最佳可摆荡锚点（同时用于 HUD 提示） */
  selectAnchor(cameraForward) {
    const origin = V(this.pos.x, this.pos.y + 1.2, this.pos.z);
    const fwd = cameraForward.clone().normalize();
    const list = [];
    for (const a of this.city.anchors) {
      const dx = a.x - origin.x, dy = a.y - origin.y, dz = a.z - origin.z;
      const distSq = dx * dx + dy * dy + dz * dz;
      if (distSq < 100 || distSq > SWING_RANGE * SWING_RANGE) continue;
      if (dy < 1.5) continue;
      const dist = Math.sqrt(distSq);
      const align = (dx * fwd.x + dy * fwd.y + dz * fwd.z) / dist;
      if (align < 0.08) continue;
      const bonus = this.lastAnchor && this.lastAnchor.buildingId === a.buildingId ? -0.35 : 0.3;
      const score = align * 2.6 + Math.min(dy, 45) * 0.012 - dist * 0.014 + bonus;
      list.push({ a, score, dist });
    }
    list.sort((x, y) => y.score - x.score);
    for (const item of list.slice(0, 16)) {
      if (this.city.hasLineOfSight(origin, item.a.pos, item.a.buildingId)) return item.a;
    }
    return null;
  }

  /** 固定子步均分：不同帧率下步长恒为 1/120s，保证物理轨迹确定且不穿墙 */
  update(dt, input) {
    const total = clamp(dt, 0.001, 0.1);
    const steps = Math.min(MAX_SUBSTEPS, Math.max(1, Math.ceil(total / FIXED_H)));
    const h = total / steps;
    this.lastSubsteps = steps;
    for (let i = 0; i < steps; i++) this._step(h, input, i === 0);
  }

  _step(dt, input, edgeFrame) {
    const prevY = this.pos.y;

    // 计时器
    this.wallLockTimer = Math.max(0, this.wallLockTimer - dt);
    this.comboTimer = Math.max(0, this.comboTimer - dt);
    if (this.comboTimer <= 0) this.combo = 0;
    this.swingReleaseGrace = Math.max(0, this.swingReleaseGrace - dt);
    this.zipCooldown = Math.max(0, this.zipCooldown - dt);
    this.jumpBufferTimer = Math.max(0, this.jumpBufferTimer - dt);
    this.coyoteTimer = Math.max(0, this.coyoteTimer - dt);
    this.jumpHoldTimer = Math.max(0, this.jumpHoldTimer - dt);
    this.landRecoveryTimer = Math.max(0, this.landRecoveryTimer - dt);
    this.flow = Math.max(0, this.flow - dt * (this.grounded ? 0.14 : 0.045));

    const camF = V(-Math.sin(input.cameraYaw), 0, -Math.cos(input.cameraYaw));
    const camR = V(Math.cos(input.cameraYaw), 0, -Math.sin(input.cameraYaw));
    const wish = V().addScaledVector(camF, input.moveZ).addScaledVector(camR, input.moveX);
    if (wish.lengthSq() > 1) wish.normalize();

    const jump = edgeFrame && input.jumpPressed;
    const attach = edgeFrame && input.attachPressed;
    const detach = edgeFrame && input.detachPressed;
    const glide = edgeFrame && input.glidePressed;
    if (jump) this.jumpBufferTimer = JUMP_BUFFER;

    // ① 速度逻辑（只改速度与状态，不直接积分位置）
    switch (this.state) {
      case 'ground': this._groundVelocity(dt, input, wish, attach); break;
      case 'air': this._airVelocity(dt, input, wish, attach, glide); break;
      case 'wallrun':
      case 'climb': this._wallVelocity(dt, input, wish, jump, attach, detach); break;
      case 'swing': this._swingVelocity(dt, input, wish); break;
      case 'zip': this._zipVelocity(dt); break;
    }

    // ② 蛛网发射 / 弹射（互斥，避免同帧按键覆盖状态）
    if (edgeFrame && input.zipPressed && this.state !== 'zip' && this.state !== 'swing') {
      this._startZip(input.cameraForward3D || camF);
    }
    if (edgeFrame && input.swingPressed && this.state !== 'swing' && this.state !== 'zip') {
      this._startSwing(input.cameraForward3D || camF);
    }
    if (this.state === 'swing' && ((edgeFrame && input.swingReleased) || !input.swingHeld)) {
      this._endSwing(jump);
    }

    // ③ 统一位置积分
    this.pos.addScaledVector(this.vel, dt);

    // ④ 碰撞解算（贴墙状态由 _wallConstrain 负责墙面约束）
    const wallState = this.state === 'wallrun' || this.state === 'climb';
    const hit = this._resolveCollisions(dt, prevY, wallState);

    // ⑤ 状态后约束：贴墙 / 绳索 / 弹射
    if (wallState && this.wall) {
      this._wallConstrain(dt);
    } else if (this.state === 'swing' && this.swing) {
      if (hit.wall && hit.wall.impactSpeed > 5) {
        this.vel.addScaledVector(hit.wall.normal, 2.5);
        this._endSwing(false);
      } else {
        this._swingConstrain(dt);
      }
    } else if (this.state === 'zip' && this.zip) {
      if (hit.wall && hit.wall.impactSpeed > 6) this._endZip();
      else this._zipConstrain(dt);
    }

    // ⑥ 世界边界柔性限制
    const lim = this.city.worldLimit - 8;
    if (Math.abs(this.pos.x) > lim) { this.pos.x = Math.sign(this.pos.x) * lim; this.vel.x *= -0.25; }
    if (Math.abs(this.pos.z) > lim) { this.pos.z = Math.sign(this.pos.z) * lim; this.vel.z *= -0.25; }
    if (this.pos.y < 0) { this.pos.y = 0; if (this.vel.y < 0) this.vel.y = 0; }

    // ⑦ 自动贴墙（使用碰撞前法向冲击速度）
    if ((this.state === 'air' || this.state === 'ground') && this.wallLockTimer <= 0 && hit.wall) {
      if (hit.wall.impactSpeed > 3.2 || attach) this._attachToWall(hit.wall, true);
    }

    // ⑧ 朝向
    const hs = this.speed;
    if (hs > 0.6 && this.state !== 'climb') {
      const target = V(this.vel.x, 0, this.vel.z).normalize();
      this.facing.lerp(target, Math.min(1, dt * (this.state === 'ground' ? 11 : 6))).normalize();
    } else if (wish.lengthSq() > 0.01 && this.state === 'ground') {
      this.facing.lerp(wish.normalize(), Math.min(1, dt * 10)).normalize();
    }

    this.stats.maxSpeed = Math.max(this.stats.maxSpeed, this.totalSpeed);
    this.bestSpeed = Math.max(this.bestSpeed, this.totalSpeed * 3.6);
    this.bestCombo = Math.max(this.bestCombo, this.combo);
    this.prevSpeed = this.speed;
  }

  // ---------- 地面：各向异性加减速（转向抓地强、急停干脆） ----------
  _groundVelocity(dt, input, wish, attach) {
    const maxSpeed = input.sprint ? MAX_SPRINT : MAX_RUN;
    const scale = this.landRecoveryTimer > 0 ? 0.72 : 1;
    if (wish.lengthSq() > 0.01) {
      const target = wish.clone().multiplyScalar(maxSpeed);
      const dv = target.sub(V(this.vel.x, 0, this.vel.z));
      const h = V(this.vel.x, 0, this.vel.z);
      const hs = h.length();
      if (hs > 0.5) {
        const dir = h.multiplyScalar(1 / hs);
        const along = dv.dot(dir);
        const side = dv.clone().addScaledVector(dir, -along);
        const alongRate = (along < 0 ? GROUND_DECEL * 1.15 : GROUND_ACCEL * (input.sprint ? 1.12 : 1)) * scale;
        const sideRate = GROUND_ACCEL * 1.35 * scale;
        const aStep = Math.sign(along) * Math.min(Math.abs(along), alongRate * dt);
        const sLen = side.length();
        if (sLen > 1e-6) side.multiplyScalar(Math.min(sLen, sideRate * dt) / sLen);
        this.vel.x += dir.x * aStep + side.x;
        this.vel.z += dir.z * aStep + side.z;
      } else {
        const len = dv.length();
        const step = Math.min(len, GROUND_ACCEL * dt * scale);
        if (len > 1e-4) { dv.multiplyScalar(step / len); this.vel.x += dv.x; this.vel.z += dv.z; }
      }
    } else {
      const s = this.speed;
      const dec = Math.min(s, GROUND_DECEL * dt);
      if (s > 0.001) { this.vel.x *= (s - dec) / s; this.vel.z *= (s - dec) / s; }
    }

    const support = this._supportHeight();
    if (this.pos.y > support + 0.35) {
      this.state = 'air';
      this.grounded = false;
      this.coyoteTimer = COYOTE_TIME;
      this.fallStartY = this.pos.y;
      this.airTime = 0;
    } else {
      this.pos.y = support;
      this.vel.y = 0;
      this.grounded = true;
      this.coyoteTimer = COYOTE_TIME;
    }

    // 跳跃缓冲：落地前按下的 Space 在此刻兑现
    if (this.jumpBufferTimer > 0) {
      this._doJump(input, false);
    }
    if (attach) {
      const w = this.city.findNearbyWall(this.pos.clone().add(V(0, 1, 0)), 1.5, this.facing);
      if (w) this._attachToWall(w, false);
    }
  }

  // ---------- 空中：保留动量 + 可变跳高 + 土狼跳 + 滑翔 ----------
  _airVelocity(dt, input, wish, attach, glide) {
    this.airTime += dt;
    this.grounded = false;

    if (this.coyoteTimer > 0 && this.jumpBufferTimer > 0) {
      this._doJump(input, true);
    }

    // 滑翔切换：空中按 X 展开 / 收起光翼
    if (glide) {
      if (this.gliding) this._endGlide(true);
      else if (this.pos.y > 2.5) this._startGlide();
    }

    // 可变跳高：按住 Space 引力更轻，提前松开立即截断上升
    const holding = input.jumpHeld !== false;
    let g = GRAVITY;
    if (this.vel.y > 0 && holding && this.jumpHoldTimer > 0) g *= 0.68;
    else if (this.vel.y > 0 && !holding) g *= 1.6;
    this.vel.y -= g * dt;

    if (this.gliding) {
      this.glideTimer += dt;
      // 下沉率钳制：重力照常生效后，以有限减速度（空气刹车）把下沉速度
      // 平滑收敛到 GLIDE_FALL，到位后每子步抵消重力增量保持恒定下沉
      if (this.vel.y < GLIDE_FALL) {
        this.vel.y = Math.min(GLIDE_FALL, this.vel.y + 30 * dt);
      }
      // 低速补速推进，高速只保留动量不硬拉上限
      if (this.speed < GLIDE_MAX) {
        const dir = wish.lengthSq() > 0.01 ? wish.clone().normalize()
          : V(-Math.sin(input.cameraYaw), 0, -Math.cos(input.cameraYaw));
        const add = Math.min((GLIDE_MAX - this.speed) * 0.55, 8) * dt;
        this.vel.x += dir.x * add;
        this.vel.z += dir.z * add;
      }
    }

    if (wish.lengthSq() > 0.01) {
      const target = wish.clone().multiplyScalar(input.sprint ? MAX_SPRINT : MAX_RUN);
      const h = V(this.vel.x, 0, this.vel.z);
      const s = h.length();
      const maxS = input.sprint ? MAX_SPRINT : MAX_RUN;
      if (s > maxS + 0.3) {
        // 超速动量保留：只转向或主动制动，不自动掉速
        const dir = h.multiplyScalar(1 / s);
        const align = wish.dot(dir);
        if (align < -0.35) {
          const dv = target.sub(V(this.vel.x, 0, this.vel.z));
          const len = dv.length();
          const step = Math.min(len, AIR_BRAKE * dt);
          if (len > 1e-4) { dv.multiplyScalar(step / len); this.vel.x += dv.x; this.vel.z += dv.z; }
        } else {
          const side = wish.clone().addScaledVector(dir, -wish.dot(dir));
          if (side.lengthSq() > 0.01) {
            side.normalize().multiplyScalar(AIR_TURN * dt);
            const ns = V(this.vel.x + side.x, 0, this.vel.z + side.z);
            if (ns.length() > s) ns.setLength(s);
            this.vel.x = ns.x; this.vel.z = ns.z;
          }
        }
      } else {
        const dv = target.sub(V(this.vel.x, 0, this.vel.z));
        const len = dv.length();
        const step = Math.min(len, AIR_ACCEL * dt);
        if (len > 1e-4) { dv.multiplyScalar(step / len); this.vel.x += dv.x; this.vel.z += dv.z; }
      }
    }

    // 空中俯冲：Shift 下压，蓄能加速（滑翔时不冲突）
    if (input.sprint && !this.gliding && this.vel.y < 2) {
      this.vel.y -= 16 * dt;
      if (wish.lengthSq() > 0.01) {
        this.vel.x += wish.x * 11 * dt;
        this.vel.z += wish.z * 11 * dt;
      }
      if (this.airTime > 0.25 && this.comboTimer > 0 && Math.random() < dt * 2) this.onEvent('dive', {});
    }

    if (attach) {
      const probe = this.pos.clone().add(V(0, 1, 0));
      const w = this.city.findNearbyWall(probe, 1.6, this.facing);
      if (w) this._attachToWall(w, false);
    }
  }

  _doJump(input, fromCoyote) {
    this.vel.y = JUMP_VEL * (fromCoyote ? 0.96 : 1) + Math.min(this.speed * 0.12, 2.8);
    this.state = 'air';
    this.grounded = false;
    this.jumpBufferTimer = 0;
    this.coyoteTimer = 0;
    this.jumpHoldTimer = JUMP_HOLD_TIME;
    this.fallStartY = this.pos.y;
    this.airTime = 0;
    this.stats.jumps++;
    if (fromCoyote) this.stats.coyoteJumps++;
    this.bumpCombo('jump');
    this.onEvent('jump', { speed: this.speed, coyote: fromCoyote });
  }

  // ---------- 滑翔：展开光翼，减速下落并保持水平动量 ----------
  _startGlide() {
    this.gliding = true;
    this.glideTimer = 0;
    this.glideStartPos.copy(this.pos);
    this.onEvent('glideStart', {});
  }

  _endGlide(cancelled) {
    if (!this.gliding) return;
    const duration = this.glideTimer;
    const distance = Math.hypot(this.pos.x - this.glideStartPos.x, this.pos.z - this.glideStartPos.z);
    this.gliding = false;
    this.glideTimer = 0;
    this.onEvent('glideEnd', { duration, distance, cancelled: !!cancelled });
  }

  // ---------- 贴墙：速度逻辑 ----------
  _wallVelocity(dt, input, wish, jump, attach, detach) {
    const w = this.wall;
    if (!w) { this.state = 'air'; return; }
    const b = w.building;
    const n = w.normal;
    const along = w.along === 'x' ? 'z' : 'x';
    let t = V(this.wallTangent.x, 0, this.wallTangent.z);
    t.addScaledVector(n, -t.dot(n));
    if (t.lengthSq() < 0.01) t.set(along === 'x' ? 1 : 0, 0, along === 'x' ? 0 : 1);
    t.normalize();

    // 相机沿墙投影，带迟滞避免平行视角时来回翻向
    const camProj = V(-Math.sin(input.cameraYaw), 0, -Math.cos(input.cameraYaw));
    camProj.addScaledVector(n, -camProj.dot(n));
    let sign = this.wallCamSign;
    if (camProj.lengthSq() > 0.01) {
      camProj.normalize();
      const dot = camProj.dot(t);
      if (Math.abs(dot) > 0.08) sign = dot >= 0 ? 1 : -1;
    }
    this.wallCamSign = sign;

    if (attach) {
      if (this.state === 'climb') {
        this.state = 'wallrun';
        this.wallRunTimer = WALL_RUN_TIME;
        this.wallRunCap = WALL_RUN_MIN + 4;
        this.wallTangent.copy(t).multiplyScalar(sign);
        this.vel.set(t.x * sign * (WALL_RUN_MIN + 4), 2.5, t.z * sign * (WALL_RUN_MIN + 4));
        this.stats.wallRuns++;
        this.bumpCombo('wallrun');
        this.onEvent('wallrun', { building: b });
      } else {
        this.state = 'climb';
        this.vel.set(0, 0, 0);
        this.onEvent('climb', { building: b });
      }
    }

    if (jump || this.jumpBufferTimer > 0) {
      const chain = b.id !== this.lastWallBuildingId;
      this.vel.copy(n).multiplyScalar(WALL_JUMP_OUT);
      this.vel.y = WALL_JUMP_UP;
      this.vel.addScaledVector(t, Math.sign(this.vel.x * t.x + this.vel.z * t.z || sign) * Math.min(this.speed, 16) * (chain ? 0.68 : 0.55));
      this.state = 'air';
      this.wall = null;
      this.wallLockId = b.id;
      this.wallLockTimer = 0.34;
      this.jumpBufferTimer = 0;
      this.fallStartY = this.pos.y;
      this.airTime = 0;
      this.lastWallBuildingId = b.id;
      this.stats.wallJumps++;
      this.bumpCombo('walljump');
      this.onEvent('walljump', { chain });
      return;
    }
    if (detach) {
      this.vel.copy(n).multiplyScalar(4.5);
      this.vel.y = Math.max(this.vel.y, 2);
      this.state = 'air';
      this.wall = null;
      this.wallLockId = b.id;
      this.wallLockTimer = 0.22;
      this.fallStartY = this.pos.y;
      return;
    }

    if (this.state === 'climb') {
      const vertical = input.moveZ;
      const strafe = input.moveX;
      const climbSpeed = input.sprint ? CLIMB_SPRINT : CLIMB_SPEED;
      this.vel.y = vertical * climbSpeed;
      const horiz = strafe * 7.5 * sign;
      this.vel.set(t.x * horiz, this.vel.y, t.z * horiz);
      this.wallTangent.copy(t).multiplyScalar(sign);
    } else {
      this.wallRunTimer -= dt;
      const baseMax = Math.min(WALL_RUN_MAX, WALL_RUN_MIN + (input.sprint ? 10 : 4));
      // 保留高速吸附时带来的动量，缓慢衰减回基础上限
      this.wallRunCap = Math.max(baseMax, this.wallRunCap - dt * 12);
      const maxS = this.wallRunCap;
      let cur = this.vel.x * t.x + this.vel.z * t.z;
      if (Math.abs(input.moveZ) > 0.1) {
        const dirSign = input.moveZ < 0 ? -sign : sign;
        const target = dirSign * maxS * (input.moveZ < 0 ? 0.65 : 1);
        cur += (target - cur) * Math.min(1, dt * (input.sprint ? 4.2 : 3.0));
      } else {
        cur *= Math.max(0, 1 - dt * 0.6);
      }
      cur = clamp(cur, -maxS, maxS);
      if (Math.abs(cur) > 0.5) this.wallTangent.copy(t).multiplyScalar(Math.sign(cur));

      // 贴墙跑以水平为主；Shift+W 主动冲升，不再被迫自动翻顶
      const lift = input.sprint && input.moveZ > 0.1 ? WALL_LIFT_BOOST : WALL_LIFT_IDLE;
      const targetVy = Math.min(lift + Math.abs(cur) * 0.04, 9.5);
      this.vel.y += (targetVy - this.vel.y) * Math.min(1, dt * 4.0);
      this.vel.set(t.x * cur, this.vel.y, t.z * cur);

      if (this.wallRunTimer <= 0 || Math.abs(cur) < 5) {
        this.vel.addScaledVector(n, 3.2);
        this.state = 'air';
        this.wall = null;
        this.wallLockId = b.id;
        this.wallLockTimer = 0.18;
        this.fallStartY = this.pos.y;
        return;
      }
    }
  }

  /** 贴墙位置约束：位置已由统一积分推进，此处做边缘检测、贴面与翻越 */
  _wallConstrain(dt) {
    const w = this.wall;
    if (!w) return;
    const b = w.building, n = w.normal;
    const eps = RADIUS + 0.04;
    const axis = w.along === 'x' ? 'z' : 'x';
    const min = w.along === 'x' ? b.minZ : b.minX;
    const max = w.along === 'x' ? b.maxZ : b.maxX;

    if (this.state === 'wallrun') {
      if (this.pos[axis] > max - 0.28 || this.pos[axis] < min + 0.28) {
        this.vel.addScaledVector(n, 3.8);
        this.vel.y = Math.max(this.vel.y, 7.0);
        this.state = 'air';
        this.wall = null;
        this.wallLockId = b.id;
        this.wallLockTimer = 0.2;
        this.fallStartY = this.pos.y;
        this.bumpCombo('cornerLaunch');
        this.onEvent('cornerLaunch', {});
        return;
      }
    }

    if (w.along === 'x') {
      this.pos.x = n.x > 0 ? b.maxX + eps : b.minX - eps;
      this.pos.z = clamp(this.pos.z, min + 0.3, max - 0.3);
    } else {
      this.pos.z = n.z > 0 ? b.maxZ + eps : b.minZ - eps;
      this.pos.x = clamp(this.pos.x, min + 0.3, max - 0.3);
    }
    this.pos.y = clamp(this.pos.y, 0.05, b.h - 0.05);

    if (this.pos.y >= b.h - 0.4 && this.vel.y > 0) {
      const push = 1.2;
      this.pos.y = b.h + 0.04;
      this.pos.x += n.x * push;
      this.pos.z += n.z * push;
      this.vel.y = 3.5;
      this.state = 'air';
      this.grounded = false;
      this.wall = null;
      this.fallStartY = this.pos.y;
      this.stats.mantles++;
      this.bumpCombo('mantle');
      this.onEvent('mantle', { building: b });
    } else if (this.pos.y <= 0.08 && this.vel.y <= 0) {
      this.pos.y = 0.02;
      this.state = 'ground';
      this.grounded = true;
      this.wall = null;
      this.vel.y = 0;
    }
  }

  _attachToWall(wall, fromImpact) {
    const n = wall.normal.clone();
    const b = wall.building;
    if (this.wallLockTimer > 0 && this.wallLockId === b.id) return;
    const t = V(this.vel.x, 0, this.vel.z);
    t.addScaledVector(n, -t.dot(n));
    if (t.lengthSq() < 0.5) t.copy(this.facing).addScaledVector(n, -this.facing.dot(n));
    if (t.lengthSq() < 0.01) t.crossVectors(V(0, 1, 0), n);
    t.normalize();

    this.wall = { building: b, normal: n, along: wall.along };
    this.wallTangent = t;
    this.wallCamSign = 1;
    this.grounded = false;
    this.swing = null;
    this.zip = null;
    this._endGlide(true);

    const eps = RADIUS + 0.04;
    if (wall.along === 'x') this.pos.x = n.x > 0 ? b.maxX + eps : b.minX - eps;
    else this.pos.z = n.z > 0 ? b.maxZ + eps : b.minZ - eps;

    const tangentialSpeed = Math.abs(this.vel.x * t.x + this.vel.z * t.z);
    const diveBonus = fromImpact && this.vel.y < -12 ? Math.min(10, -this.vel.y * 0.32) : 0;
    if (fromImpact || tangentialSpeed >= WALL_RUN_MIN) {
      this.state = 'wallrun';
      this.wallRunTimer = WALL_RUN_TIME;
      const sign = Math.sign(this.vel.x * t.x + this.vel.z * t.z) || 1;
      this.wallTangent.multiplyScalar(sign);
      const runSpeed = Math.min(WALL_RUN_MAX, Math.max(tangentialSpeed, WALL_RUN_MIN + 3) + diveBonus);
      this.wallRunCap = runSpeed;
      this.vel.set(t.x * runSpeed, Math.max(this.vel.y, 2.2), t.z * runSpeed);
      this.stats.wallRuns++;
      this.bumpCombo('wallrun');
      this.onEvent('wallrun', { building: b });
      if (diveBonus > 0) this.onEvent('diveConvert', { bonus: diveBonus });
    } else {
      this.state = 'climb';
      this.vel.set(0, 0, 0);
      this.onEvent('climb', { building: b });
    }
  }

  // ---------- 摆荡：绳索泵速 + 收放绳 + 完美跃离 ----------
  _startSwing(cameraForward) {
    const anchor = this.selectAnchor(cameraForward);
    if (!anchor) {
      this.onEvent('noAnchor', {});
      return;
    }
    const origin = V(this.pos.x, this.pos.y + 1.2, this.pos.z);
    const dist = origin.distanceTo(anchor.pos);
    this.swing = { anchor: anchor.pos, buildingId: anchor.buildingId, length: Math.max(8, dist * 0.98), time: 0, radial: 0 };
    this.state = 'swing';
    this.wall = null;
    this.zip = null;
    this.grounded = false;
    this._endGlide(true);
    this.lastAnchor = anchor;
    this.stats.swings++;

    const toA = anchor.pos.clone().sub(origin).normalize();
    const fwd = cameraForward.clone().setY(0).normalize();
    const boost = Math.max(0, 13 - this.speed);
    const diveBonus = this.vel.y < -12 ? Math.min(12, -this.vel.y * 0.3) : 0;
    this.vel.addScaledVector(toA, boost * 0.45);
    this.vel.addScaledVector(fwd, boost * 0.75 + diveBonus);
    this.vel.y = Math.max(this.vel.y, 2);
    this.bumpCombo('swing');
    this.onEvent('swingStart', { anchor: anchor.pos, chain: this.swingReleaseGrace > 0 });
    if (diveBonus > 0) this.onEvent('diveConvert', { bonus: diveBonus });
  }

  _swingVelocity(dt, input, wish) {
    const s = this.swing;
    s.time += dt;
    this.vel.y -= SWING_GRAVITY * dt;

    const horiz = V(this.vel.x, 0, this.vel.z);
    const dir = horiz.lengthSq() > 4 ? horiz.clone().normalize()
      : wish.lengthSq() > 0.01 ? wish.clone().normalize()
      : V(-Math.sin(input.cameraYaw), 0, -Math.cos(input.cameraYaw));
    let pump = input.sprint ? 34 : (input.moveZ > 0 ? 20 : 7);
    if (input.moveZ < -0.1) pump = -14; // S 键反泵制动
    this.vel.addScaledVector(dir, pump * dt);

    // 收绳 / 放绳：收绳自然提升角速度，让摆荡节奏可主动加速
    if (input.moveZ > 0.1) s.length = Math.max(9, s.length - (input.sprint ? SWING_REEL_IN : SWING_REEL_IN * 0.5) * dt);
    else if (input.moveZ < -0.1) s.length = Math.min(78, s.length + SWING_REEL_OUT * dt);

    if (Math.abs(input.moveX) > 0.1) {
      const angle = input.moveX * 1.45 * dt;
      const ca = Math.cos(angle), sa = Math.sin(angle);
      const vx = this.vel.x, vz = this.vel.z;
      this.vel.x = vx * ca - vz * sa;
      this.vel.z = vx * sa + vz * ca;
    }
    if (this.vel.length() > SWING_MAX_SPEED) this.vel.setLength(SWING_MAX_SPEED);
  }

  /** 碰撞之后再施加绳索约束，避免与碰撞修正互相拉扯 */
  _swingConstrain(dt) {
    const s = this.swing;
    const origin = V(this.pos.x, this.pos.y + 1.2, this.pos.z);
    const d = origin.sub(s.anchor);
    const len = d.length();
    if (len > s.length && len > 1e-5) {
      const n = d.clone().multiplyScalar(1 / len);
      origin.copy(s.anchor).addScaledVector(n, s.length);
      this.pos.set(origin.x, origin.y - 1.2, origin.z);
      const radial = this.vel.dot(n);
      if (radial > 0) this.vel.addScaledVector(n, -radial);
      s.radial = radial;
      // 绳索回弹后可能穿入相邻建筑，做一次水平推出
      this._collideHorizontal();
    } else {
      s.radial = 0;
    }
    if (this.pos.y < 1.2 || s.time > 5.5 || (s.time > 1.2 && this.vel.length() < 4)) {
      this._endSwing(false);
    }
  }

  _endSwing(jump) {
    if (!this.swing) return;
    const s = this.swing;
    const chain = this.swingReleaseGrace > 0;
    const perfect = !jump && s.time > 0.45 && this.speed > 24 && Math.abs(s.radial) < 4.5 && this.pos.y > 3;
    const heightScale = clamp((this.pos.y - 0.8) / 5.5, 0, 1);
    this.swing = null;
    this.state = 'air';
    this.grounded = false;
    this.fallStartY = this.pos.y;
    // 低空释放不再强制弹起；经过最低点的高速释放给完美跃离加速
    this.vel.y = Math.max(this.vel.y * 0.28, 0) * heightScale + (jump ? 12 : 7.5) * heightScale;
    if (this.speed > 10) {
      const h = V(this.vel.x, 0, this.vel.z).normalize();
      this.vel.addScaledVector(h, jump ? 6 : (perfect ? 10 : 4));
    }
    this.swingReleaseGrace = 1.15;
    if (chain) this.stats.swingChains++;
    if (perfect) this.stats.perfectReleases++;
    this.bumpCombo('swingRelease');
    this.onEvent('swingRelease', { chain, perfect, speed: this.speed });
  }

  // ---------- 蛛网弹射 ----------
  _startZip(cameraForward) {
    if (this.zipCooldown > 0) return;
    const origin = V(this.pos.x, this.pos.y + 1.2, this.pos.z);
    const fwd = cameraForward.clone().normalize();
    let best = null, bestScore = -Infinity;
    for (const a of this.city.anchors) {
      const dv = a.pos.clone().sub(origin);
      const dist = dv.length();
      if (dist < 9 || dist > 68) continue;
      if (a.y < this.pos.y - 4) continue;
      const align = dv.dot(fwd) / dist;
      if (align < 0.25) continue;
      const score = align * 3 + (a.y > this.pos.y + 3 ? 0.8 : 0) - dist * 0.02;
      if (score > bestScore) { bestScore = score; best = a; }
    }
    if (!best || !this.city.hasLineOfSight(origin, best.pos, best.buildingId)) {
      this.onEvent('noAnchor', {});
      return;
    }
    this.zip = { target: best.pos.clone(), time: 0 };
    this.state = 'zip';
    this.wall = null;
    this.swing = null;
    this.grounded = false;
    this._endGlide(true);
    this.zipCooldown = ZIP_COOLDOWN;
    this.lastAnchor = best;
    const dir = best.pos.clone().sub(origin).normalize();
    this.vel.copy(dir).multiplyScalar(ZIP_SPEED);
    this.bumpCombo('zip');
    this.onEvent('zipStart', { target: best.pos });
  }

  _zipVelocity(dt) {
    const s = this.zip;
    s.time += dt;
    const origin = V(this.pos.x, this.pos.y + 1.2, this.pos.z);
    const dir = s.target.clone().sub(origin);
    const dist = dir.length();
    if (dist > 1e-4) {
      dir.multiplyScalar(1 / dist);
      this.vel.lerp(dir.multiplyScalar(ZIP_SPEED), Math.min(1, dt * 14));
    }
  }

  _zipConstrain() {
    const origin = V(this.pos.x, this.pos.y + 1.2, this.pos.z);
    if (origin.distanceTo(this.zip.target) < 3.0 || this.zip.time > 1.2 || this.pos.y < 0.8) {
      this._endZip();
    }
  }

  _endZip() {
    if (!this.zip) return;
    this.zip = null;
    this.state = 'air';
    this.grounded = false;
    this.vel.y = Math.max(this.vel.y, 6) + 4;
    const h = V(this.vel.x, 0, this.vel.z);
    if (h.lengthSq() > 1) this.vel.addScaledVector(h.normalize(), 3);
    this.swingReleaseGrace = 1.15;
    this.fallStartY = this.pos.y;
    this.onEvent('zipEnd', { speed: this.speed });
  }

  // ---------- 碰撞解算 ----------
  /** 纯水平圆-AABB 推出，返回最强碰撞信息 */
  _collideHorizontal(excludeIds = null) {
    let wallHit = null;
    const strong = { impactSpeed: -1 };
    for (const b of this.city.buildings) {
      if (excludeIds && excludeIds.has(b.id)) continue;
      if (this.pos.y >= b.h - 0.02 || this.pos.y + HEIGHT <= 0) continue;
      const cx = clamp(this.pos.x, b.minX, b.maxX);
      const cz = clamp(this.pos.z, b.minZ, b.maxZ);
      const dx = this.pos.x - cx, dz = this.pos.z - cz;
      const d2 = dx * dx + dz * dz;
      if (d2 >= RADIUS * RADIUS) continue;

      let nx = 0, nz = 0, pen = 0;
      if (d2 > 1e-7) {
        const dist = Math.sqrt(d2);
        nx = dx / dist; nz = dz / dist;
        pen = RADIUS - dist;
      } else {
        const dl = Math.abs(this.pos.x - b.minX), dr = Math.abs(b.maxX - this.pos.x);
        const db = Math.abs(this.pos.z - b.minZ), df = Math.abs(b.maxZ - this.pos.z);
        const m = Math.min(dl, dr, db, df);
        if (m === dl) { nx = -1; pen = dl + RADIUS; }
        else if (m === dr) { nx = 1; pen = dr + RADIUS; }
        else if (m === db) { nz = -1; pen = db + RADIUS; }
        else { nz = 1; pen = df + RADIUS; }
      }
      const vn = this.vel.x * nx + this.vel.z * nz;
      const impactSpeed = vn < 0 ? -vn : 0;
      this.pos.x += nx * pen;
      this.pos.z += nz * pen;
      if (vn < 0) {
        this.vel.x -= nx * vn;
        this.vel.z -= nz * vn;
      }
      const info = { building: b, normal: V(nx, 0, nz), along: Math.abs(nx) > 0.5 ? 'x' : 'z', impactSpeed };
      if (impactSpeed > strong.impactSpeed) { strong.impactSpeed = impactSpeed; wallHit = info; }
    }
    return wallHit;
  }

  /**
   * 屋顶垂直扫掠 + 水平碰撞 + 落地判定。
   * 关键修复：先用 [prevY, pos.y] 检测是否穿过屋顶平面，避免下落时被误判成侧面碰撞弹出。
   */
  _resolveCollisions(dt, prevY, wallState) {
    const roofIds = new Set();
    let floorY = 0;
    let landed = false;
    const canLand = !wallState && this.state !== 'swing' && this.state !== 'zip';
    const pad = RADIUS * 0.55;

    for (const b of this.city.buildings) {
      const insideXZ = this.pos.x > b.minX - pad && this.pos.x < b.maxX + pad &&
        this.pos.z > b.minZ - pad && this.pos.z < b.maxZ + pad;
      if (!insideXZ) continue;
      // 垂直扫掠着陆：上一子步在屋顶上方、本子步穿过屋顶且正在下落
      if (canLand && this.vel.y <= 0 && prevY >= b.h - 0.1 && this.pos.y <= b.h + 0.04) {
        roofIds.add(b.id);
        if (b.h > floorY) floorY = b.h;
      } else if (b.h <= this.pos.y + 0.4 && b.h > floorY) {
        // 屋顶支撑高度（含站立）
        floorY = b.h;
      }
    }

    const hit = wallState ? null : this._collideHorizontal(roofIds);

    if (canLand) {
      if (this.vel.y <= 0 && this.pos.y <= floorY + 0.06 && this.pos.y >= floorY - 1.2) {
        const impact = -this.vel.y;
        const fallHeight = Math.max(0, this.fallStartY - floorY);
        this.pos.y = floorY;
        this.vel.y = 0;
        if (!this.grounded) {
          this.grounded = true;
          landed = true;
          this._endGlide(true);
          this.hero.triggerLand(Math.min(1, impact / 24));
          this.landRecoveryTimer = Math.min(0.22, impact / 90);
          if (impact > 18) {
            this.vel.x *= 0.88;
            this.vel.z *= 0.88;
          }
          if (this.airTime > 0.18 && impact > 4) {
            this.onEvent('land', { impact, airTime: this.airTime, speed: this.speed, height: this.pos.y, fallHeight });
          }
          if (fallHeight > 25) {
            this.stats.hardLandings++;
            this.onEvent('hardLanding', { fallHeight, impact });
          }
          this.coyoteTimer = COYOTE_TIME;
        }
        if (this.state === 'air') this.state = 'ground';
      } else if (this.pos.y > floorY + 0.08) {
        this.grounded = false;
        if (this.state === 'ground') {
          this.state = 'air';
          this.coyoteTimer = COYOTE_TIME;
          this.fallStartY = this.pos.y;
          this.airTime = 0;
        }
      }
    }

    return { horizontal: hit, wall: hit, floor: landed, floorY };
  }

  /** 查询当前位置的支撑高度（地面或屋顶） */
  _supportHeight() {
    let y = 0;
    for (const b of this.city.buildings) {
      if (this.pos.x >= b.minX - 0.2 && this.pos.x <= b.maxX + 0.2 &&
          this.pos.z >= b.minZ - 0.2 && this.pos.z <= b.maxZ + 0.2 &&
          b.h <= this.pos.y + 0.35 && b.h > y) y = b.h;
    }
    return y;
  }
}
