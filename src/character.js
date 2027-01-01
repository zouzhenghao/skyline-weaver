import * as THREE from 'three';

const SUIT_RED = new THREE.MeshStandardMaterial({ color: 0xd9253a, roughness: 0.48, metalness: 0.12 });
const SUIT_BLUE = new THREE.MeshStandardMaterial({ color: 0x1b3f78, roughness: 0.55, metalness: 0.12 });
const SUIT_DARK = new THREE.MeshStandardMaterial({ color: 0x111d33, roughness: 0.6 });
const LENS_WHITE = new THREE.MeshStandardMaterial({ color: 0xeafcff, emissive: 0x9befff, emissiveIntensity: 0.65, roughness: 0.25 });
const ACCENT = new THREE.MeshStandardMaterial({ color: 0x48e5f0, emissive: 0x1ea9c4, emissiveIntensity: 0.5, roughness: 0.35 });

function box(w, h, d, mat, x = 0, y = 0, z = 0) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z);
  return m;
}

function limb(pivot, len, thickness, mat, zOffset = 0) {
  const g = new THREE.Group();
  const upper = box(thickness, len * 0.55, thickness, mat, 0, -len * 0.275, 0);
  g.add(upper);
  const lowerPivot = new THREE.Group();
  lowerPivot.position.y = -len * 0.55;
  const lower = box(thickness * 0.9, len * 0.45, thickness * 0.9, mat, 0, -len * 0.225, 0);
  lowerPivot.add(lower);
  g.add(lowerPivot);
  pivot.add(g);
  g.position.z = zOffset;
  return { group: g, lower: lowerPivot };
}

export class Hero {
  constructor(scene) {
    this.root = new THREE.Group();
    this.orient = new THREE.Group();
    this.tilt = new THREE.Group();
    this.model = new THREE.Group();
    this.root.add(this.orient);
    this.orient.add(this.tilt);
    this.tilt.add(this.model);
    scene.add(this.root);

    // 躯干、头、四肢（模型朝向 +Z，脚底 y=0，总高约 1.85）
    this.torso = box(0.56, 0.72, 0.32, SUIT_RED, 0, 1.16, 0);
    this.torso.add(box(0.22, 0.24, 0.34, SUIT_BLUE, 0, 0.08, 0.01));
    this.torso.add(box(0.18, 0.18, 0.02, ACCENT, 0, 0.12, 0.17)); // 胸前蜘蛛徽记
    this.model.add(this.torso);

    this.head = new THREE.Group();
    this.head.position.set(0, 1.62, 0);
    this.head.add(box(0.36, 0.38, 0.36, SUIT_RED));
    this.head.add(box(0.11, 0.085, 0.03, LENS_WHITE, -0.085, 0.03, 0.185));
    this.head.add(box(0.11, 0.085, 0.03, LENS_WHITE, 0.085, 0.03, 0.185));
    this.model.add(this.head);

    const makeArm = (side) => {
      const p = new THREE.Group();
      p.position.set(side * 0.4, 1.46, 0);
      const a = limb(p, 0.78, 0.16, SUIT_RED);
      a.group.add(box(0.17, 0.2, 0.17, SUIT_BLUE, 0, -0.16, 0));
      this.model.add(p);
      return { pivot: p, ...a };
    };
    const makeLeg = (side) => {
      const p = new THREE.Group();
      p.position.set(side * 0.17, 0.82, 0);
      const l = limb(p, 0.84, 0.19, SUIT_BLUE);
      l.group.add(box(0.2, 0.22, 0.2, SUIT_RED, 0, -0.15, 0));
      l.lower.add(box(0.22, 0.14, 0.34, SUIT_DARK, 0, -0.44, 0.06)); // 脚
      this.model.add(p);
      return { pivot: p, ...l };
    };

    this.armL = makeArm(-1);
    this.armR = makeArm(1);
    this.legL = makeLeg(-1);
    this.legR = makeLeg(1);

    // 蛛网绳（细长圆柱，每帧在手部与锚点之间缩放）
    const ropeGeo = new THREE.CylinderGeometry(0.055, 0.055, 1, 6);
    ropeGeo.translate(0, 0.5, 0);
    this.webLine = new THREE.Mesh(ropeGeo, new THREE.MeshBasicMaterial({ color: 0xffffff, fog: false, toneMapped: false }));
    this.webLine.visible = false;
    scene.add(this.webLine);
    const glowGeo = new THREE.CylinderGeometry(0.13, 0.13, 1, 6);
    glowGeo.translate(0, 0.5, 0);
    this.webGlow = new THREE.Mesh(glowGeo, new THREE.MeshBasicMaterial({ color: 0x6ef0ff, transparent: true, opacity: 0.28, fog: false, toneMapped: false }));
    this.webGlow.visible = false;
    scene.add(this.webGlow);

    // 锚点发光球
    this.webTip = new THREE.Mesh(new THREE.SphereGeometry(0.42, 10, 8), new THREE.MeshBasicMaterial({ color: 0x7ef4ff, fog: false, toneMapped: false }));
    this.webTip.visible = false;
    scene.add(this.webTip);

    // 高速拖尾光环
    this.speedRing = new THREE.Mesh(
      new THREE.TorusGeometry(0.85, 0.035, 6, 24),
      new THREE.MeshBasicMaterial({ color: 0x48e5f0, transparent: true, opacity: 0.0, fog: false })
    );
    this.speedRing.rotation.x = Math.PI / 2;
    this.speedRing.position.y = 1.0;
    this.model.add(this.speedRing);

    this.phase = 0;
    this.landPulse = 0;
    this._tmp = new THREE.Vector3();
    this._right = new THREE.Vector3();
    this._up = new THREE.Vector3();
    this._fwd = new THREE.Vector3();
    this._mat = new THREE.Matrix4();
  }

  triggerLand(strength = 1) {
    this.landPulse = Math.min(1, 0.45 + strength * 0.55);
  }

  /**
   * ctx: { state, velocity, pos, forward, wallNormal, wallTangent, anchor, speed, dt }
   */
  update(ctx) {
    const dt = ctx.dt;
    const speed = ctx.speed;
    this.landPulse = Math.max(0, this.landPulse - dt * 4.2);
    const squash = this.landPulse * 0.22;
    this.model.scale.set(1 + squash * 0.55, 1 - squash, 1 + squash * 0.55);

    const state = ctx.state;
    const vel = ctx.velocity;

    // 朝向计算
    let fwd = ctx.forward && ctx.forward.lengthSq() > 0.001 ? ctx.forward.clone() : new THREE.Vector3(0, 0, 1);
    let up = new THREE.Vector3(0, 1, 0);
    let tilt = 0;
    let phaseRate = 5 + Math.min(speed * 0.48, 11);

    if (state === 'ground') {
      fwd.y = 0; fwd.normalize();
      tilt = -Math.min(speed * 0.012, 0.32); // 前倾
    } else if (state === 'air') {
      fwd.y = 0;
      if (fwd.lengthSq() < 0.001) fwd.set(vel.x, 0, vel.z);
      fwd.normalize();
      tilt = ctx.gliding ? -1.02 : -0.14;
    } else if (state === 'wallrun' || state === 'climb') {
      const n = ctx.wallNormal ? ctx.wallNormal.clone().normalize() : new THREE.Vector3(0, 0, 1);
      const t = ctx.wallTangent && ctx.wallTangent.lengthSq() > 0.001
        ? ctx.wallTangent.clone().normalize()
        : new THREE.Vector3().crossVectors(up, n).normalize();
      if (state === 'climb') {
        fwd.copy(n).negate(); // 面朝墙面
        tilt = -0.12;
        phaseRate = 6.5;
      } else {
        fwd.copy(t);
        tilt = -0.85; // 身体向墙面倾斜，脚踩墙飞奔
        phaseRate = 9 + Math.min(speed * 0.35, 8);
      }
    } else if (state === 'swing') {
      const horiz = new THREE.Vector3(vel.x, 0, vel.z);
      if (horiz.lengthSq() > 0.1) fwd.copy(horiz.normalize());
      tilt = -0.38;
    }

    // 由 up/fwd 构造正交基
    this._fwd.copy(fwd).normalize();
    this._right.crossVectors(up, this._fwd).normalize();
    if (this._right.lengthSq() < 0.001) this._right.set(1, 0, 0);
    this._up.crossVectors(this._fwd, this._right).normalize();
    this._mat.makeBasis(this._right, this._up, this._fwd);
    this.orient.quaternion.setFromRotationMatrix(this._mat);
    this.tilt.rotation.set(tilt, 0, 0);

    // 姿态动画
    this.phase += dt * phaseRate;
    const s = Math.sin(this.phase);
    const c = Math.cos(this.phase);
    const moving = Math.min(speed / 12, 1);
    const L = this.legL, R = this.legR, AL = this.armL, AR = this.armR;

    const reset = () => {
      for (const p of [L, R, AL, AR]) {
        p.pivot.rotation.set(0, 0, 0);
        p.group.rotation.set(0, 0, 0);
        p.lower.rotation.set(0, 0, 0);
      }
      this.head.rotation.set(0, 0, 0);
    };
    reset();

    if (state === 'ground') {
      const amp = 0.78 * moving;
      L.pivot.rotation.x = s * amp;
      R.pivot.rotation.x = -s * amp;
      L.lower.rotation.x = Math.max(0, -c) * amp * 0.9;
      R.lower.rotation.x = Math.max(0, c) * amp * 0.9;
      AL.pivot.rotation.x = -s * amp * 0.85;
      AR.pivot.rotation.x = s * amp * 0.85;
      AL.pivot.rotation.z = 0.12;
      AR.pivot.rotation.z = -0.12;
      this.head.rotation.x = -tilt * 0.4;
    } else if (state === 'air' && ctx.gliding) {
      // 滑翔：双臂后掠成翼，身体水平舒展
      AL.pivot.rotation.x = 0.5;
      AL.pivot.rotation.z = 1.25;
      AR.pivot.rotation.x = 0.5;
      AR.pivot.rotation.z = -1.25;
      L.pivot.rotation.x = 0.12;
      R.pivot.rotation.x = 0.12;
      L.lower.rotation.x = 0.15;
      R.lower.rotation.x = 0.15;
      this.head.rotation.x = 0.35;
    } else if (state === 'air') {
      L.pivot.rotation.x = -0.55;
      L.lower.rotation.x = 0.95;
      R.pivot.rotation.x = 0.25;
      R.lower.rotation.x = 0.75;
      AL.pivot.rotation.x = -0.95;
      AL.pivot.rotation.z = 0.45;
      AR.pivot.rotation.x = -0.85;
      AR.pivot.rotation.z = -0.45;
    } else if (state === 'wallrun') {
      L.pivot.rotation.x = s * 0.85;
      R.pivot.rotation.x = -s * 0.85;
      L.lower.rotation.x = Math.max(0, -c) * 0.9;
      R.lower.rotation.x = Math.max(0, c) * 0.9;
      AL.pivot.rotation.x = -s * 0.65 + 0.4;
      AR.pivot.rotation.x = s * 0.65 + 0.4;
      AL.pivot.rotation.z = 0.55;
      AR.pivot.rotation.z = -0.55;
    } else if (state === 'climb') {
      L.pivot.rotation.x = -1.15 + s * 0.5;
      R.pivot.rotation.x = -1.15 - s * 0.5;
      L.lower.rotation.x = 0.5;
      R.lower.rotation.x = 0.5;
      AL.pivot.rotation.x = -2.25 + s * 0.55;
      AR.pivot.rotation.x = -2.25 - s * 0.55;
      AL.pivot.rotation.z = 0.28;
      AR.pivot.rotation.z = -0.28;
    } else if (state === 'swing') {
      // 右臂伸向锚点，身体随速度拖曳
      AR.pivot.rotation.x = -2.7;
      AR.pivot.rotation.z = -0.25;
      AL.pivot.rotation.x = -0.5;
      AL.pivot.rotation.z = 0.65;
      L.pivot.rotation.x = -0.28 + s * 0.08;
      L.lower.rotation.x = 0.9;
      R.pivot.rotation.x = 0.15 - s * 0.08;
      R.lower.rotation.x = 1.05;
    }

    // 蛛网绳从右手位置连到锚点
    if (state === 'swing' && ctx.anchor) {
      this.armR.pivot.getWorldPosition(this._tmp);
      this._tmp.y -= 0.35;
      const d = this._tmp.distanceTo(ctx.anchor);
      this.webLine.visible = true;
      this.webLine.position.copy(this._tmp);
      this.webLine.scale.set(1, d, 1);
      this.webLine.quaternion.setFromUnitVectors(
        new THREE.Vector3(0, 1, 0),
        new THREE.Vector3().subVectors(ctx.anchor, this._tmp).normalize()
      );
      this.webGlow.visible = true;
      this.webGlow.position.copy(this.webLine.position);
      this.webGlow.scale.copy(this.webLine.scale);
      this.webGlow.quaternion.copy(this.webLine.quaternion);
      this.webTip.visible = true;
      this.webTip.position.copy(ctx.anchor);
    } else {
      this.webLine.visible = false;
      this.webGlow.visible = false;
      this.webTip.visible = false;
    }

    // 高速动感环
    this.speedRing.material.opacity = Math.max(0, Math.min((speed - 18) / 30, 0.42));
    this.speedRing.rotation.z += dt * 3;
  }
}
