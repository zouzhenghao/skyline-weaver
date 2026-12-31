import * as THREE from 'three';

const GRAVITY = 26;
const RADIUS = 0.46;
const HEIGHT = 1.8;
const MAX_RUN = 13;
const MAX_SPRINT = 22.5;
const GROUND_ACCEL = 68;
const GROUND_DECEL = 46;
const AIR_ACCEL = 24;
const JUMP_VEL = 13.2;
const WALL_RUN_MIN = 15;
const WALL_RUN_MAX = 27;
const WALL_RUN_TIME = 2.6;
const CLIMB_SPEED = 10;
const CLIMB_SPRINT = 15;
const WALL_JUMP_OUT = 14;
const WALL_JUMP_UP = 15;
const SWING_GRAVITY = 25;
const SWING_MAX_SPEED = 56;
const SWING_RANGE = 82;
const ZIP_SPEED = 48;
const ZIP_COOLDOWN = 2.2;

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);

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
    this.wallLockId = -1;
    this.wallLockTimer = 0;
    this.swing = null;
    this.zip = null;
    this.zipCooldown = 0;
    this.swingReleaseGrace = 0;
    this.bestSpeed = 0;
    this.bestCombo = 0;
    this.lastAnchor = null;
    this.airTime = 0;
    this.lastGroundY = 0;
    this.prevSpeed = 0;
    this.flow = 0;
    this.combo = 0;
    this.comboTimer = 0;
    this.stats = { wallRuns: 0, wallJumps: 0, swings: 0, swingChains: 0, jumps: 0, mantles: 0, maxSpeed: 0 };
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
    this.facing.set(0, 0, -1);
    this.wallLockTimer = 0;
    this.airTime = 0;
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

  /** 主更新：大步长拆成固定小步，避免高速穿墙 */
  update(dt, input) {
    const steps = Math.max(1, Math.min(6, Math.ceil(dt / (1 / 120))));
    const h = dt / steps;
    for (let i = 0; i < steps; i++) this._step(h, input, i === 0);
  }

  _step(dt, input, edgeFrame) {
    this.wallLockTimer = Math.max(0, this.wallLockTimer - dt);
    this.comboTimer = Math.max(0, this.comboTimer - dt);
    if (this.comboTimer <= 0) this.combo = 0;
    this.swingReleaseGrace = Math.max(0, this.swingReleaseGrace - dt);
    this.zipCooldown = Math.max(0, this.zipCooldown - dt);
    this.flow = Math.max(0, this.flow - dt * (this.grounded ? 0.14 : 0.045));

    const camF = V(-Math.sin(input.cameraYaw), 0, -Math.cos(input.cameraYaw));
    const camR = V(Math.cos(input.cameraYaw), 0, -Math.sin(input.cameraYaw));
    // 输入方向（W 为相机前方）
    const wish = V()
      .addScaledVector(camF, input.moveZ)
      .addScaledVector(camR, input.moveX);
    if (wish.lengthSq() > 1) wish.normalize();

    const jump = edgeFrame && input.jumpPressed;
    const attach = edgeFrame && input.attachPressed;
    const detach = edgeFrame && input.detachPressed;

    switch (this.state) {
      case 'ground': this._ground(dt, input, wish, jump, attach); break;
      case 'air': this._air(dt, input, wish, jump, attach); break;
      case 'wallrun':
      case 'climb': this._wall(dt, input, wish, jump, attach, detach); break;
      case 'swing': this._swing(dt, input, wish, jump); break;
      case 'zip': this._zip(dt, input); break;
    }

    // 蛛网弹射（F）：向视野前方的锚点高速牵引
    if (edgeFrame && input.zipPressed && this.state !== 'zip' && this.state !== 'swing') {
      this._startZip(input.cameraForward3D || camF);
    }

    // 蛛网发射 / 释放
    if (edgeFrame && input.swingPressed && this.state !== 'swing') {
      this._startSwing(input.cameraForward3D || camF);
    }
    if (this.state === 'swing' && ((edgeFrame && input.swingReleased) || !input.swingHeld)) {
      this._endSwing(jump);
    }

    // 位置积分与碰撞（摆荡/弹射内部已积分，这里只做碰撞修正）
    if (this.state !== 'swing' && this.state !== 'zip') {
      this.pos.addScaledVector(this.vel, dt);
    }
    const hit = this._resolveCollisions(dt);
    // 摆荡高速撞墙时顺势脱离，避免绳索约束与碰撞修正互相拉扯
    if (this.state === 'swing' && hit.wall && hit.wall.impactSpeed > 5) {
      this.vel.addScaledVector(hit.wall.normal, 2.5);
      this._endSwing(false);
    }
    if (this.state === 'zip' && hit.wall && hit.wall.impactSpeed > 6) {
      this._endZip();
    }

    // 世界边界柔性限制
    const lim = this.city.worldLimit - 8;
    if (Math.abs(this.pos.x) > lim) { this.pos.x = Math.sign(this.pos.x) * lim; this.vel.x *= -0.25; }
    if (Math.abs(this.pos.z) > lim) { this.pos.z = Math.sign(this.pos.z) * lim; this.vel.z *= -0.25; }
    if (this.pos.y < 0) { this.pos.y = 0; if (this.vel.y < 0) this.vel.y = 0; }

    // 自动贴墙（高速冲向立面；使用碰撞前的冲击速度，碰撞后法向速度已被清零）
    if ((this.state === 'air' || this.state === 'ground') && this.wallLockTimer <= 0 && hit.wall) {
      if (hit.wall.impactSpeed > 3.2 || attach) this._attachToWall(hit.wall, true);
    }

    // 朝向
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

  _ground(dt, input, wish, jump, attach) {
    const maxSpeed = input.sprint ? MAX_SPRINT : MAX_RUN;
    if (wish.lengthSq() > 0.01) {
      const target = wish.clone().multiplyScalar(maxSpeed);
      const accel = GROUND_ACCEL * (input.sprint ? 1.15 : 1);
      const dv = target.sub(V(this.vel.x, 0, this.vel.z));
      const len = dv.length();
      const step = Math.min(len, accel * dt);
      if (len > 0.001) dv.multiplyScalar(step / len);
      this.vel.x += dv.x; this.vel.z += dv.z;
    } else {
      const s = this.speed;
      const dec = Math.min(s, GROUND_DECEL * dt);
      if (s > 0.001) { this.vel.x *= (s - dec) / s; this.vel.z *= (s - dec) / s; }
    }
    // 地面贴合
    const support = this._supportHeight();
    if (this.pos.y > support + 0.35) {
      this.state = 'air';
      this.grounded = false;
      this.airTime = 0;
    } else {
      this.pos.y = support;
      this.vel.y = 0;
      this.grounded = true;
    }

    if (jump) {
      this.vel.y = JUMP_VEL + Math.min(this.speed * 0.12, 2.8);
      this.state = 'air';
      this.grounded = false;
      this.airTime = 0;
      this.stats.jumps++;
      this.bumpCombo('jump');
      this.onEvent('jump', { speed: this.speed });
    }
    if (attach) {
      const w = this.city.findNearbyWall(this.pos.clone().add(V(0, 1, 0)), 1.5, this.facing);
      if (w) this._attachToWall(w, false);
    }
  }

  _air(dt, input, wish, jump, attach) {
    this.airTime += dt;
    this.grounded = false;
    this.vel.y -= GRAVITY * dt;
    if (wish.lengthSq() > 0.01) {
      const target = wish.clone().multiplyScalar(input.sprint ? MAX_SPRINT : MAX_RUN);
      const dv = target.sub(V(this.vel.x, 0, this.vel.z));
      const len = dv.length();
      const step = Math.min(len, AIR_ACCEL * dt);
      if (len > 0.001) dv.multiplyScalar(step / len);
      this.vel.x += dv.x; this.vel.z += dv.z;
    }
    // 空中俯冲：Shift 向下前方加速
    if (input.sprint && this.vel.y < 2) {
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

  _attachToWall(wall, fromImpact) {
    const n = wall.normal.clone();
    const b = wall.building;
    if (this.wallLockTimer > 0 && this.wallLockId === b.id) return;
    // 计算沿墙切向（优先保留速度方向）
    const t = V(this.vel.x, 0, this.vel.z);
    t.addScaledVector(n, -t.dot(n));
    if (t.lengthSq() < 0.5) {
      t.copy(this.facing).addScaledVector(n, -this.facing.dot(n));
    }
    if (t.lengthSq() < 0.01) t.crossVectors(V(0, 1, 0), n);
    t.normalize();

    this.wall = { building: b, normal: n, along: wall.along };
    this.wallTangent = t;
    this.grounded = false;
    this.swing = null;

    // 推到墙面外侧
    const eps = RADIUS + 0.04;
    if (wall.along === 'x') this.pos.x = n.x > 0 ? b.maxX + eps : b.minX - eps;
    else this.pos.z = n.z > 0 ? b.maxZ + eps : b.minZ - eps;

    const tangentialSpeed = Math.abs(this.vel.x * t.x + this.vel.z * t.z);
    if (fromImpact || tangentialSpeed >= WALL_RUN_MIN) {
      this.state = 'wallrun';
      this.wallRunTimer = WALL_RUN_TIME;
      const sign = Math.sign(this.vel.x * t.x + this.vel.z * t.z) || 1;
      this.wallTangent.multiplyScalar(sign);
      const runSpeed = Math.max(tangentialSpeed, WALL_RUN_MIN + 3);
      this.vel.set(t.x * runSpeed, Math.max(this.vel.y, 2.2), t.z * runSpeed);
      this.stats.wallRuns++;
      this.bumpCombo('wallrun');
      this.onEvent('wallrun', { building: b });
    } else {
      this.state = 'climb';
      this.vel.set(0, 0, 0);
      this.onEvent('climb', { building: b });
    }
  }

  _wall(dt, input, wish, jump, attach, detach) {
    const w = this.wall;
    if (!w) { this.state = 'air'; return; }
    const b = w.building;
    const n = w.normal;
    const along = w.along === 'x' ? 'z' : 'x';
    // 沿墙的水平单位向量（取当前 wallTangent 的投影符号）
    let t = V(this.wallTangent.x, 0, this.wallTangent.z);
    t.addScaledVector(n, -t.dot(n));
    if (t.lengthSq() < 0.01) t.set(along === 'x' ? 1 : 0, 0, along === 'x' ? 0 : 1);
    t.normalize();

    // 输入沿墙的分量
    const camProj = V(-Math.sin(input.cameraYaw), 0, -Math.cos(input.cameraYaw));
    camProj.addScaledVector(n, -camProj.dot(n));
    if (camProj.lengthSq() > 0.01) camProj.normalize(); else camProj.copy(t);
    const sign = camProj.dot(t) >= 0 ? 1 : -1;

    // 切换模式：E 在攀爬/贴墙跑之间切换；Shift 在攀爬时爆发进入贴墙跑
    if (attach) {
      if (this.state === 'climb') {
        this.state = 'wallrun';
        this.wallRunTimer = WALL_RUN_TIME;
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

    if (jump) {
      this.vel.copy(n).multiplyScalar(WALL_JUMP_OUT);
      this.vel.y = WALL_JUMP_UP;
      this.vel.addScaledVector(t, Math.sign(this.vel.x * t.x + this.vel.z * t.z || sign) * Math.min(this.speed, 16) * 0.55);
      this.state = 'air';
      this.wall = null;
      this.wallLockId = b.id;
      this.wallLockTimer = 0.34;
      this.stats.wallJumps++;
      this.bumpCombo('walljump');
      this.onEvent('walljump', {});
      return;
    }
    if (detach) {
      this.vel.copy(n).multiplyScalar(4.5);
      this.vel.y = Math.max(this.vel.y, 2);
      this.state = 'air';
      this.wall = null;
      this.wallLockId = b.id;
      this.wallLockTimer = 0.22;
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
      const maxS = Math.min(WALL_RUN_MAX, WALL_RUN_MIN + (input.sprint ? 10 : 4));
      let cur = this.vel.x * t.x + this.vel.z * t.z;
      // 沿墙跑动方向跟随镜头：W 朝镜头所指方向加速，S 反向制动/折返
      if (Math.abs(input.moveZ) > 0.1) {
        const dirSign = input.moveZ < 0 ? -sign : sign;
        const target = dirSign * maxS * (input.moveZ < 0 ? 0.65 : 1);
        cur += (target - cur) * Math.min(1, dt * (input.sprint ? 4.2 : 3.0));
      } else {
        cur *= Math.max(0, 1 - dt * 0.6);
      }
      cur = Math.max(-maxS, Math.min(maxS, cur));
      if (Math.abs(cur) > 0.5) this.wallTangent.copy(t).multiplyScalar(Math.sign(cur));
      this.vel.set(t.x * cur, 4.0 + Math.min(Math.abs(cur) * 0.12, 3.5), t.z * cur);

      // 抵达墙面边缘时顺势蹬离，避免卡在楼角
      const axis = w.along === 'x' ? 'z' : 'x';
      const min = w.along === 'x' ? b.minZ : b.minX;
      const max = w.along === 'x' ? b.maxZ : b.maxX;
      const next = this.pos[axis] + this.vel[axis] * dt;
      if (next > max - 0.35 || next < min + 0.35) {
        this.vel.addScaledVector(n, 3.8);
        this.vel.y = Math.max(this.vel.y, 7.0);
        this.state = 'air';
        this.wall = null;
        this.wallLockId = b.id;
        this.wallLockTimer = 0.2;
        this.bumpCombo('cornerLaunch');
        this.onEvent('cornerLaunch', {});
        return;
      }
      if (this.wallRunTimer <= 0 || Math.abs(cur) < 5) {
        this.vel.addScaledVector(n, 3.2);
        this.state = 'air';
        this.wall = null;
        this.wallLockId = b.id;
        this.wallLockTimer = 0.18;
        return;
      }
    }

    // 限制在墙面范围内
    const eps = RADIUS + 0.04;
    if (w.along === 'x') {
      this.pos.x = n.x > 0 ? b.maxX + eps : b.minX - eps;
      this.pos.z = Math.max(b.minZ + 0.3, Math.min(b.maxZ - 0.3, this.pos.z));
    } else {
      this.pos.z = n.z > 0 ? b.maxZ + eps : b.minZ - eps;
      this.pos.x = Math.max(b.minX + 0.3, Math.min(b.maxX - 0.3, this.pos.x));
    }
    this.pos.y = Math.min(b.h - 0.05, Math.max(0.05, this.pos.y + this.vel.y * dt));

    // 登顶翻越
    if (this.pos.y >= b.h - 0.4 && this.vel.y > 0) {
      const push = 1.2;
      this.pos.y = b.h + 0.04;
      this.pos.x += n.x * push;
      this.pos.z += n.z * push;
      this.vel.y = 3.5;
      this.state = 'air';
      this.grounded = false;
      this.wall = null;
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

  _startSwing(cameraForward) {
    const anchor = this.selectAnchor(cameraForward);
    if (!anchor) {
      this.onEvent('noAnchor', {});
      return;
    }
    const origin = V(this.pos.x, this.pos.y + 1.2, this.pos.z);
    const dist = origin.distanceTo(anchor.pos);
    this.swing = { anchor: anchor.pos, buildingId: anchor.buildingId, length: Math.max(8, dist * 0.93), time: 0 };
    this.state = 'swing';
    this.wall = null;
    this.grounded = false;
    this.lastAnchor = anchor;
    this.stats.swings++;

    // 起摆给予顺向速度，避免静止悬挂
    const toA = anchor.pos.clone().sub(origin).normalize();
    const fwd = cameraForward.clone().setY(0).normalize();
    const boost = Math.max(0, 13 - this.speed);
    this.vel.addScaledVector(toA, boost * 0.45);
    this.vel.addScaledVector(fwd, boost * 0.75);
    this.vel.y = Math.max(this.vel.y, 2);
    this.bumpCombo('swing');
    this.onEvent('swingStart', { anchor: anchor.pos, chain: this.swingReleaseGrace > 0 });
  }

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
    this.zipCooldown = ZIP_COOLDOWN;
    this.lastAnchor = best;
    const dir = best.pos.clone().sub(origin).normalize();
    this.vel.copy(dir).multiplyScalar(ZIP_SPEED);
    this.bumpCombo('zip');
    this.onEvent('zipStart', { target: best.pos });
  }

  _zip(dt) {
    const s = this.zip;
    s.time += dt;
    const origin = V(this.pos.x, this.pos.y + 1.2, this.pos.z);
    const dir = s.target.clone().sub(origin);
    const dist = dir.length();
    if (dist < 3.0 || s.time > 1.2) { this._endZip(); return; }
    dir.multiplyScalar(1 / dist);
    this.vel.lerp(dir.multiplyScalar(ZIP_SPEED), Math.min(1, dt * 14));
    this.pos.addScaledVector(this.vel, dt);
    if (this.pos.y < 0.8) this._endZip();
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
    this.onEvent('zipEnd', { speed: this.speed });
  }

  _swing(dt, input, wish) {
    const s = this.swing;
    s.time += dt;
    this.vel.y -= SWING_GRAVITY * dt;

    // 摆荡泵速：W/Shift 沿当前水平速度或相机方向加速
    const horiz = V(this.vel.x, 0, this.vel.z);
    const dir = horiz.lengthSq() > 4 ? horiz.clone().normalize()
      : wish.lengthSq() > 0.01 ? wish.clone().normalize()
      : V(-Math.sin(input.cameraYaw), 0, -Math.cos(input.cameraYaw));
    const pump = input.sprint ? 34 : (input.moveZ > 0 ? 20 : 7);
    this.vel.addScaledVector(dir, pump * dt);

    // A/D 转向（让摆荡轨迹可规划）
    if (Math.abs(input.moveX) > 0.1) {
      const angle = input.moveX * 1.45 * dt;
      const ca = Math.cos(angle), sa = Math.sin(angle);
      const vx = this.vel.x, vz = this.vel.z;
      this.vel.x = vx * ca - vz * sa;
      this.vel.z = vx * sa + vz * ca;
    }
    // 限速
    if (this.vel.length() > SWING_MAX_SPEED) this.vel.setLength(SWING_MAX_SPEED);

    this.pos.addScaledVector(this.vel, dt);

    // 绳索约束
    const origin = V(this.pos.x, this.pos.y + 1.2, this.pos.z);
    const d = origin.sub(s.anchor);
    const len = d.length();
    if (len > s.length) {
      const n = d.clone().multiplyScalar(1 / len);
      origin.copy(s.anchor).addScaledVector(n, s.length);
      this.pos.set(origin.x, origin.y - 1.2, origin.z);
      const radial = this.vel.dot(n);
      if (radial > 0) this.vel.addScaledVector(n, -radial);
    }
    // 太低或停滞则自动释放
    if (this.pos.y < 1.2 || s.time > 5.5 || (s.time > 1.2 && this.vel.length() < 4)) {
      this._endSwing(false);
    }
  }

  _endSwing(jump) {
    if (!this.swing) return;
    const chain = this.swingReleaseGrace > 0;
    this.swing = null;
    this.state = 'air';
    this.grounded = false;
    // 释放时削减下坠速度并给予上扬，便于衔接下一段摆荡或屋顶
    this.vel.y = Math.max(this.vel.y * 0.28, 0) + (jump ? 12 : 7.5);
    if (this.speed > 10) {
      const h = V(this.vel.x, 0, this.vel.z).normalize();
      this.vel.addScaledVector(h, jump ? 6 : 4);
    }
    this.swingReleaseGrace = 1.15;
    if (chain) this.stats.swingChains++;
    this.bumpCombo('swingRelease');
    this.onEvent('swingRelease', { chain, speed: this.speed });
  }

  /** 水平碰撞 + 地面/屋顶支撑。返回碰撞信息供自动贴墙使用 */
  _resolveCollisions(dt) {
    let wallHit = null;
    let floorY = 0;
    let landed = false;

    for (const b of this.city.buildings) {
      // 屋顶支撑判定（即使站在屋顶也要检测）
      if (this.pos.x > b.minX - RADIUS * 0.6 && this.pos.x < b.maxX + RADIUS * 0.6 &&
          this.pos.z > b.minZ - RADIUS * 0.6 && this.pos.z < b.maxZ + RADIUS * 0.6) {
        if (b.h <= this.pos.y + 0.4 && b.h > floorY) floorY = b.h;
      }
      // 垂直重叠才做水平碰撞
      if (this.pos.y >= b.h - 0.02 || this.pos.y + HEIGHT <= 0) continue;

      // 水平圆与 AABB
      const cx = Math.max(b.minX, Math.min(b.maxX, this.pos.x));
      const cz = Math.max(b.minZ, Math.min(b.maxZ, this.pos.z));
      const dx = this.pos.x - cx, dz = this.pos.z - cz;
      const d2 = dx * dx + dz * dz;

      if (d2 < RADIUS * RADIUS) {
        let nx = 0, nz = 0, pen = 0;
        if (d2 > 1e-7) {
          const dist = Math.sqrt(d2);
          nx = dx / dist; nz = dz / dist;
          pen = RADIUS - dist;
        } else {
          // 中心在盒内：找最近的面推出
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
        wallHit = { building: b, normal: V(nx, 0, nz), along: Math.abs(nx) > 0.5 ? 'x' : 'z', impactSpeed };
      }
    }

    // 落地判定
    if (this.state !== 'climb' && this.state !== 'wallrun' && this.state !== 'swing' && this.state !== 'zip') {
      if (this.vel.y <= 0 && this.pos.y <= floorY + 0.06 && this.pos.y >= floorY - 0.8) {
        const impact = -this.vel.y;
        this.pos.y = floorY;
        this.vel.y = 0;
        if (!this.grounded) {
          this.grounded = true;
          landed = true;
          this.hero.triggerLand(Math.min(1, impact / 24));
          if (this.airTime > 0.18 && impact > 4) {
            this.onEvent('land', { impact, airTime: this.airTime, speed: this.speed, height: this.pos.y });
          }
        }
        if (this.state === 'air') this.state = 'ground';
      } else if (this.pos.y > floorY + 0.08) {
        this.grounded = false;
        if (this.state === 'ground') this.state = 'air';
      }
    }

    return { horizontal: wallHit, wall: wallHit, floor: landed, floorY };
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
