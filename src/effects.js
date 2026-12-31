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
  }

  triggerLand() {
    this.landPulse = 1;
  }

  update(dt, player) {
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
  }
}
