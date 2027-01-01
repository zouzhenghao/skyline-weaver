import * as THREE from 'three';

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);

/** 射线与 AABB 的最近交点参数 t，未命中返回 Infinity */
function rayBoxT(origin, dir, b, maxT, pad = 0.35) {
  let tmin = 0, tmax = maxT;
  const axes = [
    [origin.x, dir.x, b.minX - pad, b.maxX + pad],
    [origin.y, dir.y, 0, b.h + pad],
    [origin.z, dir.z, b.minZ - pad, b.maxZ + pad],
  ];
  for (const [o, d, lo, hi] of axes) {
    if (Math.abs(d) < 1e-8) {
      if (o < lo || o > hi) return Infinity;
    } else {
      let t1 = (lo - o) / d, t2 = (hi - o) / d;
      if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
      tmin = Math.max(tmin, t1);
      tmax = Math.min(tmax, t2);
      if (tmin > tmax) return Infinity;
    }
  }
  return tmin >= 0 && tmin <= maxT ? tmin : Infinity;
}

export class FollowCamera {
  constructor(camera, city, domElement) {
    this.camera = camera;
    this.city = city;
    this.dom = domElement;
    this.yaw = 0; // 起始朝向 -Z（城市中心），与 Three.js 标准右手系一致
    this.pitch = -0.12;
    this.sensitivity = 0.0024;
    this.lookTarget = V();
    this.curPos = V();
    this.shake = 0;
    this.initialized = false;
    this.dragging = false;
    this.lastMouse = { x: 0, y: 0 };
    this._dir = V();
    this._desired = V();
    this._tmp = V();
  }

  /** 相机朝向（含俯仰），用于锚点选择 */
  getForward(out = V()) {
    const cp = Math.cos(this.pitch);
    return out.set(-Math.sin(this.yaw) * cp, Math.sin(this.pitch), -Math.cos(this.yaw) * cp).normalize();
  }

  attachInput(opts) {
    const { onLockChange } = opts;
    this.onLockChange = onLockChange;
    document.addEventListener('mousemove', (e) => {
      if (document.pointerLockElement === this.dom) {
        this.yaw -= e.movementX * this.sensitivity;
        this.pitch = THREE.MathUtils.clamp(this.pitch - e.movementY * this.sensitivity, -1.08, 0.92);
      } else if (this.dragging) {
        this.yaw -= (e.clientX - this.lastMouse.x) * this.sensitivity * 1.6;
        this.pitch = THREE.MathUtils.clamp(this.pitch - (e.clientY - this.lastMouse.y) * this.sensitivity * 1.6, -1.08, 0.92);
        this.lastMouse.x = e.clientX; this.lastMouse.y = e.clientY;
      }
    });
    this.dom.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'touch') return; // 触屏视角由 TouchControls 处理
      if (e.button === 0 && document.pointerLockElement !== this.dom) {
        this.dragging = true;
        this.lastMouse.x = e.clientX; this.lastMouse.y = e.clientY;
      }
    });
    window.addEventListener('pointerup', () => { this.dragging = false; });
    document.addEventListener('pointerlockchange', () => {
      if (this.onLockChange) this.onLockChange(document.pointerLockElement === this.dom);
    });
  }

  addShake(amount) {
    this.shake = Math.min(0.7, this.shake + amount);
  }

  update(dt, player, input) {
    // 方向键也能转视角（无需鼠标）
    if (input.turnX) this.yaw -= input.turnX * 1.9 * dt;
    if (input.turnY) this.pitch = THREE.MathUtils.clamp(this.pitch + input.turnY * 1.35 * dt, -1.08, 0.92);

    const speed = player.speed;
    const pos = player.pos;
    const fwd = this.getForward(this._dir);

    // 目标点：角色上半身 + 适度速度前瞻
    const lookAhead = V(player.vel.x, Math.max(-8, Math.min(8, player.vel.y * 0.35)), player.vel.z)
      .multiplyScalar(Math.min(0.18, 0.5 / Math.max(1, speed)));
    const target = V(pos.x, pos.y + 1.55, pos.z).add(lookAhead);
    if (!this.initialized) {
      this.lookTarget.copy(target);
      this.initialized = true;
    } else {
      this.lookTarget.lerp(target, Math.min(1, dt * 9.5));
    }

    // 跟随距离随速度略微拉远，保证高速转向视野
    let dist = 7.4 + Math.min(speed * 0.105, 3.6);
    if (player.state === 'swing') dist += 1.4;
    if (player.state === 'climb') dist = 6.6;
    const anchor = this.lookTarget.clone();
    let wallNormal = null;
    if (player.wall) wallNormal = player.wall.normal;
    else if (player.state === 'swing' || player.state === 'air') {
      const w = this.city.findNearbyWall(V(pos.x, pos.y + 1.0, pos.z), 3.2);
      if (w) wallNormal = w.normal;
    }
    if (wallNormal) anchor.addScaledVector(wallNormal, 1.1);

    this._desired.copy(anchor).addScaledVector(fwd, -dist);
    // 允许仰视高楼顶部（相机可低于角色，但不得钻入地面）
    if (this._desired.y < 1.1) this._desired.y = 1.1;

    // 射线防遮挡：从锚点向期望位置检测建筑
    const ray = this._desired.clone().sub(anchor);
    const rayLen = ray.length();
    ray.multiplyScalar(1 / Math.max(rayLen, 0.001));
    let hitT = rayLen;
    for (const b of this.city.buildings) {
      const t = rayBoxT(anchor, ray, b, hitT, 0.4);
      if (t < hitT) hitT = t;
    }
    const safeDist = Math.max(1.3, hitT - 0.35);
    this._desired.copy(anchor).addScaledVector(ray, safeDist);
    if (this._desired.y < 0.9) this._desired.y = 0.9;

    // 贴墙/摆荡时把镜头推向远离墙面的一侧，避免被立面占满屏幕
    if (wallNormal) {
      const signed = (this._desired.x - pos.x) * wallNormal.x + (this._desired.z - pos.z) * wallNormal.z;
      if (signed < 2.0) {
        this._desired.x += wallNormal.x * (2.0 - signed);
        this._desired.z += wallNormal.z * (2.0 - signed);
      }
    }

    // 穿模兜底：若相机被挤进建筑，推向最近外表面
    for (const b of this.city.buildings) {
      const p = this._desired;
      if (p.y >= b.h + 0.4 || p.y < -0.2) continue;
      if (p.x > b.minX - 0.35 && p.x < b.maxX + 0.35 && p.z > b.minZ - 0.35 && p.z < b.maxZ + 0.35) {
        const dl = Math.abs(p.x - b.minX), dr = Math.abs(b.maxX - p.x);
        const db = Math.abs(p.z - b.minZ), df = Math.abs(b.maxZ - p.z);
        const m = Math.min(dl, dr, db, df);
        if (m === dl) p.x = b.minX - 0.45;
        else if (m === dr) p.x = b.maxX + 0.45;
        else if (m === db) p.z = b.minZ - 0.45;
        else p.z = b.maxZ + 0.45;
      }
    }

    // 回拉快、推出慢，避免贴墙时镜头抖动
    const curDist = this.curPos.distanceTo(anchor);
    const desiredDist = this._desired.distanceTo(anchor);
    const rate = desiredDist < curDist - 0.15 ? 22 : 8.5;
    if (!this.posInitialized) {
      this.camera.position.copy(this._desired);
      this.posInitialized = true;
    } else {
      this.camera.position.lerp(this._desired, Math.min(1, dt * rate));
    }
    this.curPos.copy(this.camera.position);

    // 落地轻震
    if (this.shake > 0.001) {
      const s = this.shake * 0.18;
      this.camera.position.x += (Math.random() - 0.5) * s;
      this.camera.position.y += (Math.random() - 0.5) * s;
      this.shake = Math.max(0, this.shake - dt * 2.8);
    }

    this.camera.lookAt(this.lookTarget);
    const targetFov = 68 + Math.min(speed * 0.52, 17) + (player.state === 'swing' ? 3 : 0);
    this.camera.fov += (targetFov - this.camera.fov) * Math.min(1, dt * 4.5);
    this.camera.updateProjectionMatrix();
  }
}
