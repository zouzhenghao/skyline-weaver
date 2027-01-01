import * as THREE from 'three';

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);

/** 高速风线 + 落地冲击环 */
export class Effects {
  constructor(scene) {
    this.scene = scene;
    this.count = 44;
    const geo = new THREE.BoxGeometry(0.025, 0.025, 1);
    const mat = new THREE.MeshBasicMaterial({
      color: 0xa8f2ff, transparent: true, opacity: 0, depthWrite: false,
      blending: THREE.AdditiveBlending, fog: false, toneMapped: false,
    });
    this.mesh = new THREE.InstancedMesh(geo, mat, this.count);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    scene.add(this.mesh);

    this.streaks = [];
    for (let i = 0; i < this.count; i++) {
      this.streaks.push({
        angle: (i / this.count) * Math.PI * 2 * 3 + Math.random() * 0.5,
        radius: 3.2 + Math.random() * 9.5,
        height: -2.5 + Math.random() * 6.5,
        phase: Math.random(),
      });
    }
    this.dummy = new THREE.Object3D();
    this._dir = V(0, 0, 1);
    this._quat = new THREE.Quaternion();
    this._up = V(0, 0, 1);

    this.landRing = new THREE.Mesh(
      new THREE.TorusGeometry(1, 0.06, 6, 28),
      new THREE.MeshBasicMaterial({
        color: 0x7ef4ff, transparent: true, opacity: 0, depthWrite: false,
        blending: THREE.AdditiveBlending, fog: false, toneMapped: false,
      })
    );
    this.landRing.rotation.x = Math.PI / 2;
    this.landRing.visible = false;
    scene.add(this.landRing);
    this.landPulse = 0;

    // 滑翔光翼（一对后掠发光翼面，展开时淡入）
    const wingMat = new THREE.MeshBasicMaterial({
      color: 0x7ef4ff, transparent: true, opacity: 0, depthWrite: false,
      side: THREE.DoubleSide, blending: THREE.AdditiveBlending, fog: false, toneMapped: false,
    });
    const tri = (a, b, c) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute([...a, ...b, ...c], 3));
      g.computeVertexNormals();
      return g;
    };
    this.wings = new THREE.Group();
    this.wings.add(new THREE.Mesh(tri(
      [0.32, 1.45, 0.12], [-2.6, 1.8, 1.15], [-2.05, 1.62, -0.85]), wingMat));
    this.wings.add(new THREE.Mesh(tri(
      [-0.32, 1.45, 0.12], [2.6, 1.8, 1.15], [2.05, 1.62, -0.85]), wingMat));
    this.wings.visible = false;
    scene.add(this.wings);
    this.wingOpacity = 0;

    // 通用扩散环池（信标收集 / 连段冲击）
    const makePulseRing = (color) => {
      const m = new THREE.Mesh(
        new THREE.TorusGeometry(1, 0.09, 6, 30),
        new THREE.MeshBasicMaterial({
          color, transparent: true, opacity: 0, depthWrite: false,
          blending: THREE.AdditiveBlending, fog: false, toneMapped: false,
        })
      );
      m.rotation.x = Math.PI / 2;
      m.visible = false;
      scene.add(m);
      return { mesh: m, pulse: 0 };
    };
    this.popRing = makePulseRing(0x48e5f0);   // 信标收集：青色
    this.comboRing = makePulseRing(0xffb65c); // 连段冲击：金色
  }

  triggerLand() {
    this.landPulse = 1;
  }

  triggerBeacon(pos) {
    this.popRing.pulse = 1;
    this.popRing.mesh.position.set(pos.x, pos.y + 0.3, pos.z);
  }

  triggerCombo(pos) {
    this.comboRing.pulse = 1;
    this.comboRing.mesh.position.set(pos.x, pos.y + 0.8, pos.z);
  }

  update(dt, player) {
    this.time = (this.time || 0) + dt;
    const elapsedWing = this.time;
    const speed = player.totalSpeed;
    const alpha = THREE.MathUtils.clamp((speed - 24) / 30, 0, 0.34);
    this.mesh.material.opacity = alpha;
    this.mesh.visible = alpha > 0.01;
    if (this.mesh.visible) {
      this._dir.copy(player.vel);
      if (this._dir.lengthSq() < 0.01) this._dir.set(0, 0, 1);
      else this._dir.normalize();
      this._quat.setFromUnitVectors(this._up, this._dir);
      const p = player.pos;
      const d = this._dir;
      for (let i = 0; i < this.count; i++) {
        const s = this.streaks[i];
        s.phase = (s.phase + dt * (0.9 + speed * 0.022)) % 1;
        const along = (s.phase - 0.5) * 26;
        this.dummy.position.set(
          p.x + Math.cos(s.angle) * s.radius + d.x * along,
          p.y + s.height + d.y * along,
          p.z + Math.sin(s.angle) * s.radius + d.z * along
        );
        this.dummy.quaternion.copy(this._quat);
        this.dummy.scale.set(1, 1, 1.4 + speed * 0.055);
        this.dummy.updateMatrix();
        this.mesh.setMatrixAt(i, this.dummy.matrix);
      }
      this.mesh.instanceMatrix.needsUpdate = true;
    }

    if (this.landPulse > 0.01) {
      this.landPulse = Math.max(0, this.landPulse - dt * 2.6);
      const t = 1 - this.landPulse;
      this.landRing.visible = true;
      this.landRing.position.set(player.pos.x, player.pos.y + 0.12, player.pos.z);
      const r = 0.8 + t * 4.5;
      this.landRing.scale.set(r, r, r);
      this.landRing.material.opacity = this.landPulse * 0.6;
    } else {
      this.landRing.visible = false;
    }

    // 滑翔光翼：跟随玩家朝向，展开淡入 / 收起淡出，带轻微扇动
    const wingTarget = player.gliding ? 0.85 : 0;
    this.wingOpacity += (wingTarget - this.wingOpacity) * Math.min(1, dt * 7);
    this.wings.visible = this.wingOpacity > 0.02;
    if (this.wings.visible) {
      this.wings.position.set(player.pos.x, player.pos.y + Math.sin(elapsedWing * 9) * 0.05, player.pos.z);
      const f = player.facing;
      this.wings.rotation.y = Math.atan2(f.x, f.z);
      const flutter = 1 + Math.sin(elapsedWing * 11) * 0.045;
      this.wings.scale.set(flutter, 1, 1);
      this.wings.children.forEach(c => { c.material.opacity = this.wingOpacity; });
    }

    // 扩散环动画（信标 / 连段）
    const pulseRing = (ring, speed, maxR, alpha) => {
      if (ring.pulse > 0.01) {
        ring.pulse = Math.max(0, ring.pulse - dt * speed);
        const t = 1 - ring.pulse;
        ring.mesh.visible = true;
        const r = 0.6 + t * maxR;
        ring.mesh.scale.set(r, r, r);
        ring.mesh.material.opacity = ring.pulse * alpha;
      } else {
        ring.mesh.visible = false;
      }
    };
    pulseRing(this.popRing, 2.2, 5.5, 0.8);
    pulseRing(this.comboRing, 2.8, 7.5, 0.65);
  }
}
