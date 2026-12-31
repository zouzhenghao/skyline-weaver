import * as THREE from 'three';

export const BLOCK_PITCH = 76;
export const ROAD_WIDTH = 18;
export const CITY_RADIUS = 4; // 9x9 blocks => 684m across

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 生成共用外立面纹理（基础色 + 发光窗）。
 * 纹理按 4 列 x 8 行窗口排布，对应世界尺寸 12m x 16m。
 */
function makeFacadeTextures(rng, palette) {
  const w = 256, h = 512;
  const base = document.createElement('canvas');
  base.width = w; base.height = h;
  const bc = base.getContext('2d');
  const em = document.createElement('canvas');
  em.width = w; em.height = h;
  const ec = em.getContext('2d');

  bc.fillStyle = palette.wall;
  bc.fillRect(0, 0, w, h);
  ec.fillStyle = '#000000';
  ec.fillRect(0, 0, w, h);

  // 楼层横线 / 结构缝
  bc.fillStyle = 'rgba(255,255,255,0.035)';
  for (let row = 0; row < 8; row++) {
    bc.fillRect(0, row * 64, w, 2);
  }
  bc.fillStyle = 'rgba(0,0,0,0.22)';
  for (let col = 0; col < 4; col++) {
    bc.fillRect(col * 64, 0, 2, h);
  }

  const cols = 4, rows = 8;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = c * 64 + 12, y = r * 64 + 14, ww = 40, wh = 36;
      // 窗框
      bc.fillStyle = palette.frame;
      bc.fillRect(x - 3, y - 3, ww + 6, wh + 6);
      const lit = rng() < palette.litRatio;
      if (lit) {
        const col = rng() < 0.72 ? palette.warm : palette.cool;
        bc.fillStyle = col;
        bc.fillRect(x, y, ww, wh);
        ec.fillStyle = col;
        ec.fillRect(x, y, ww, wh);
        // 窗内明暗层次
        bc.fillStyle = 'rgba(255,255,255,0.14)';
        bc.fillRect(x, y, ww, 5);
        ec.fillStyle = 'rgba(255,255,255,0.2)';
        ec.fillRect(x, y, ww, 5);
      } else {
        bc.fillStyle = palette.dark;
        bc.fillRect(x, y, ww, wh);
        if (rng() < 0.2) {
          bc.fillStyle = 'rgba(120,160,190,0.08)';
          bc.fillRect(x, y, ww, wh);
        }
      }
    }
  }

  const map = new THREE.CanvasTexture(base);
  const emissiveMap = new THREE.CanvasTexture(em);
  for (const t of [map, emissiveMap]) {
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 4;
  }
  return { map, emissiveMap };
}

function makeGroundTexture() {
  const s = 512;
  const c = document.createElement('canvas');
  c.width = c.height = s;
  const g = c.getContext('2d');
  // 街区内部底色
  g.fillStyle = '#1a2634';
  g.fillRect(0, 0, s, s);
  // 道路中心线位于瓦片边缘，每侧半条路 (ROAD_WIDTH/2)
  const road = Math.round((ROAD_WIDTH / 2 / BLOCK_PITCH) * s);
  const walk = Math.round((3 / BLOCK_PITCH) * s);
  // 人行道
  g.fillStyle = '#263444';
  g.fillRect(0, road, s, walk);
  g.fillRect(0, s - road - walk, s, walk);
  g.fillRect(road, 0, walk, s);
  g.fillRect(s - road - walk, 0, walk, s);
  // 沥青路面
  g.fillStyle = '#111c29';
  g.fillRect(0, 0, s, road);
  g.fillRect(0, s - road, s, road);
  g.fillRect(0, 0, road, s);
  g.fillRect(s - road, 0, road, s);
  // 中央黄虚线（贴近瓦片边缘）
  g.strokeStyle = 'rgba(235, 210, 140, 0.55)';
  g.lineWidth = 2;
  g.setLineDash([16, 14]);
  for (const pos of [1, s - 1]) {
    g.beginPath(); g.moveTo(0, pos); g.lineTo(s, pos); g.stroke();
    g.beginPath(); g.moveTo(pos, 0); g.lineTo(pos, s); g.stroke();
  }
  g.setLineDash([]);
  // 斑马线（靠近四角路口）
  g.fillStyle = 'rgba(210, 230, 240, 0.3)';
  for (let i = 0; i < 6; i++) {
    const o = road + walk + 8 + i * 9;
    if (o + 4 < s - road - walk) {
      g.fillRect(o, 4, 4, road - 8);
      g.fillRect(o, s - road + 4, 4, road - 8);
      g.fillRect(4, o, road - 8, 4);
      g.fillRect(s - road + 4, o, road - 8, 4);
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

function makeRoofTexture() {
  const s = 128;
  const c = document.createElement('canvas');
  c.width = c.height = s;
  const g = c.getContext('2d');
  g.fillStyle = '#26313d';
  g.fillRect(0, 0, s, s);
  g.strokeStyle = 'rgba(255,255,255,0.05)';
  g.lineWidth = 1;
  for (let i = 0; i < s; i += 16) {
    g.beginPath(); g.moveTo(i, 0); g.lineTo(i, s); g.stroke();
    g.beginPath(); g.moveTo(0, i); g.lineTo(s, i); g.stroke();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** 按建筑实际尺寸缩放 BoxGeometry 的 UV，保证所有楼窗户大小一致 */
function scaleBoxUV(geo, w, h, d) {
  const uv = geo.attributes.uv;
  const TW = 12, TH = 16;
  const faceScale = [
    [d / TW, h / TH], // +X
    [d / TW, h / TH], // -X
    [w / TW, d / TW], // +Y
    [w / TW, d / TW], // -Y
    [w / TW, h / TH], // +Z
    [w / TW, h / TH], // -Z
  ];
  for (let f = 0; f < 6; f++) {
    const [su, sv] = faceScale[f];
    for (let i = 0; i < 4; i++) {
      const idx = f * 4 + i;
      uv.setXY(idx, uv.getX(idx) * su, uv.getY(idx) * sv);
    }
  }
  uv.needsUpdate = true;
}

export class City {
  constructor(scene) {
    this.scene = scene;
    this.buildings = [];
    this.anchors = [];
    this.rng = mulberry32(20261231);
    this.groundY = 0;
    this.worldLimit = (CITY_RADIUS + 0.5) * BLOCK_PITCH;
    this._buildEnvironment();
    this._generateBuildings();
    this._generateAnchors();
    this._generateStreetLamps();
    this._generateTraffic();
    this._generateDistantSkyline();
  }

  _buildEnvironment() {
    const scene = this.scene;
    // 渐变夜空 + 地平线余晖
    const skyGeo = new THREE.SphereGeometry(1100, 32, 20);
    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        uSunDir: { value: new THREE.Vector3(0.55, 0.08, -0.83).normalize() },
      },
      vertexShader: `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: `
        varying vec3 vDir;
        uniform vec3 uSunDir;
        void main() {
          float h = clamp(vDir.y, -0.2, 1.0);
          vec3 zenith = vec3(0.025, 0.055, 0.13);
          vec3 mid = vec3(0.075, 0.13, 0.24);
          vec3 horizon = vec3(0.35, 0.20, 0.22);
          vec3 col = mix(horizon, mid, smoothstep(0.0, 0.22, h));
          col = mix(col, zenith, smoothstep(0.18, 0.72, h));
          float sun = pow(max(dot(normalize(vDir), uSunDir), 0.0), 11.0);
          col += vec3(0.85, 0.36, 0.14) * sun * 0.55;
          float glow = pow(max(dot(normalize(vDir), uSunDir), 0.0), 2.2);
          col += vec3(0.32, 0.13, 0.08) * glow * 0.35;
          gl_FragColor = vec4(col, 1.0);
        }`,
    });
    scene.add(new THREE.Mesh(skyGeo, skyMat));
    scene.fog = new THREE.FogExp2(0x16253b, 0.0021);

    // 星点
    const rng = this.rng;
    const starPos = [];
    for (let i = 0; i < 420; i++) {
      const theta = rng() * Math.PI * 2;
      const phi = rng() * Math.PI * 0.42;
      const r = 900;
      starPos.push(Math.cos(theta) * Math.cos(phi) * r, Math.sin(phi) * r + 60, Math.sin(theta) * Math.cos(phi) * r);
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.Float32BufferAttribute(starPos, 3));
    scene.add(new THREE.Points(starGeo, new THREE.PointsMaterial({ color: 0xbfe4ff, size: 1.9, sizeAttenuation: false, transparent: true, opacity: 0.72, fog: false })));

    // 地面
    const groundTex = makeGroundTexture();
    const tiles = 18; // 18 * 76 = 1368m，瓦片边缘正好对齐道路中心线
    const groundSpan = tiles * BLOCK_PITCH;
    groundTex.repeat.set(tiles, tiles);
    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(groundSpan, groundSpan),
      new THREE.MeshStandardMaterial({ map: groundTex, roughness: 0.95, metalness: 0.05 })
    );
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    scene.add(ground);
    this.ground = ground;

    // 光照
    scene.add(new THREE.HemisphereLight(0x8eb8e8, 0x2a2430, 0.95));
    const sun = new THREE.DirectionalLight(0xffb478, 1.55);
    sun.position.set(180, 150, -260);
    sun.castShadow = false;
    scene.add(sun);
    const fill = new THREE.DirectionalLight(0x5b9bd5, 0.55);
    fill.position.set(-160, 120, 140);
    scene.add(fill);
  }

  _generateBuildings() {
    const rng = this.rng;
    const palettes = [
      { wall: '#1a2432', frame: '#111a26', dark: '#0b131e', warm: '#ffbe70', cool: '#7fd9f5', litRatio: 0.32 },
      { wall: '#232b38', frame: '#18202b', dark: '#0e1620', warm: '#ffd089', cool: '#9be9ff', litRatio: 0.26 },
      { wall: '#151f2d', frame: '#0d1621', dark: '#09111a', warm: '#ffae5c', cool: '#5fd0f0', litRatio: 0.38 },
      { wall: '#2a2a35', frame: '#1d1d27', dark: '#111119', warm: '#ffcb7e', cool: '#89d8f2', litRatio: 0.3 },
      { wall: '#1b2b36', frame: '#12202a', dark: '#0b1720', warm: '#ffc576', cool: '#7ce8ff', litRatio: 0.34 },
      { wall: '#202633', frame: '#161b26', dark: '#0d121b', warm: '#f9b368', cool: '#73c8ea', litRatio: 0.24 },
      { wall: '#18212e', frame: '#101822', dark: '#0a1018', warm: '#ffd694', cool: '#9bdfff', litRatio: 0.42 },
      { wall: '#262b34', frame: '#1a1f28', dark: '#0f131b', warm: '#ffbb6b', cool: '#68d7f2', litRatio: 0.29 },
    ];
    const facadeMats = palettes.map((p, i) => {
      const tex = makeFacadeTextures(rng, p);
      return new THREE.MeshStandardMaterial({
        map: tex.map,
        emissive: new THREE.Color(0xffffff),
        emissiveMap: tex.emissiveMap,
        emissiveIntensity: 0.92,
        roughness: 0.82,
        metalness: 0.16,
        name: 'facade-' + i,
      });
    });
    const roofTex = makeRoofTexture();
    const roofMat = new THREE.MeshStandardMaterial({ map: roofTex, roughness: 0.9, metalness: 0.1 });
    const roofTrimMat = new THREE.MeshStandardMaterial({ color: 0x39495a, roughness: 0.8 });
    const propMat = new THREE.MeshStandardMaterial({ color: 0x2b3846, roughness: 0.85 });
    const beaconMat = new THREE.MeshStandardMaterial({ color: 0x1d2c3c, roughness: 0.7 });

    let id = 0;
    for (let gx = -CITY_RADIUS; gx <= CITY_RADIUS; gx++) {
      for (let gz = -CITY_RADIUS; gz <= CITY_RADIUS; gz++) {
        const cx = gx * BLOCK_PITCH;
        const cz = gz * BLOCK_PITCH;
        const dist = Math.hypot(gx, gz);
        const isLandmark = gx === 0 && gz === 0;
        const isStart = gx === 0 && gz === 1;

        // 每个街区 1~2 栋楼，留出可跳跃/摆荡的巷道
        const lots = rng() < 0.52
          ? [{ ox: 0, oz: 0, w: 34 + rng() * 18, d: 34 + rng() * 18 }]
          : (rng() < 0.5
            ? [
                { ox: -14.5, oz: 0, w: 20 + rng() * 7, d: 40 + rng() * 12 },
                { ox: 14.5, oz: 0, w: 20 + rng() * 7, d: 40 + rng() * 12 },
              ]
            : [
                { ox: 0, oz: -14.5, w: 40 + rng() * 12, d: 20 + rng() * 7 },
                { ox: 0, oz: 14.5, w: 40 + rng() * 12, d: 20 + rng() * 7 },
              ]);

        for (const lot of lots) {
          let w = lot.w, d = lot.d;
          let h;
          if (isLandmark) {
            w = 44; d = 44; h = 148;
          } else if (isStart) {
            w = 44; d = 44; h = 56;
          } else {
            const coreBoost = Math.max(0, 1 - dist / 5.2);
            const base = 16 + rng() * 34 + coreBoost * (28 + rng() * 48);
            h = Math.round(base / 4) * 4;
            h = Math.min(h, 122);
          }

          const bx = cx + lot.ox;
          const bz = cz + lot.oz;
          const mat = facadeMats[Math.floor(rng() * facadeMats.length)];
          const geo = new THREE.BoxGeometry(w, h, d);
          scaleBoxUV(geo, w, h, d);
          const mesh = new THREE.Mesh(geo, [mat, mat, roofMat, roofMat, mat, mat]);
          mesh.position.set(bx, h / 2, bz);
          this.scene.add(mesh);

          const b = {
            id: id++,
            x: bx, z: bz, w, d, h,
            minX: bx - w / 2, maxX: bx + w / 2,
            minZ: bz - d / 2, maxZ: bz + d / 2,
            isLandmark, isStart,
            mesh,
          };
          this.buildings.push(b);

          // 屋顶女儿墙（视觉装饰，不参与碰撞）
          const trimH = 0.75, trimT = 0.55;
          const addTrim = (tw, td, px, pz) => {
            const m = new THREE.Mesh(new THREE.BoxGeometry(tw, trimH, td), roofTrimMat);
            m.position.set(px, h + trimH / 2, pz);
            this.scene.add(m);
          };
          addTrim(w, trimT, bx, bz - d / 2 + trimT / 2);
          addTrim(w, trimT, bx, bz + d / 2 - trimT / 2);
          addTrim(trimT, d, bx - w / 2 + trimT / 2, bz);
          addTrim(trimT, d, bx + w / 2 - trimT / 2, bz);

          // 屋顶设备与天线
          if (rng() < 0.72 && !isStart) {
            const n = 1 + Math.floor(rng() * 2);
            for (let k = 0; k < n; k++) {
              const pw = 3 + rng() * 5, pd = 3 + rng() * 5, ph = 1.8 + rng() * 2.6;
              const prop = new THREE.Mesh(new THREE.BoxGeometry(pw, ph, pd), propMat);
              prop.position.set(
                bx + (rng() - 0.5) * (w - pw - 4),
                h + ph / 2,
                bz + (rng() - 0.5) * (d - pd - 4)
              );
              this.scene.add(prop);
            }
          }
          if (h > 65 && rng() < 0.55) {
            const ah = 8 + rng() * 14;
            const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.24, ah, 6), roofTrimMat);
            mast.position.set(bx + (rng() - 0.5) * (w - 6), h + ah / 2, bz + (rng() - 0.5) * (d - 6));
            this.scene.add(mast);
            const tip = new THREE.Mesh(new THREE.SphereGeometry(0.45, 8, 6), beaconMat);
            tip.position.set(mast.position.x, h + ah, mast.position.z);
            this.scene.add(tip);
          }
          if (isLandmark || isStart) {
            // 停机坪标记
            const ring = new THREE.Mesh(
              new THREE.RingGeometry(6.5, 7.2, 32),
              new THREE.MeshBasicMaterial({ color: isLandmark ? 0xffb65c : 0x48e5f0, side: THREE.DoubleSide })
            );
            ring.rotation.x = -Math.PI / 2;
            ring.position.set(bx, h + 0.08, bz);
            this.scene.add(ring);
          }
        }
      }
    }
    this.startBuilding = this.buildings.find(b => b.isStart);
    this.landmark = this.buildings.find(b => b.isLandmark);
  }

  _generateAnchors() {
    const anchorGeo = new THREE.OctahedronGeometry(0.4, 0);
    const anchorMat = new THREE.MeshBasicMaterial({ color: 0x67f0ff, transparent: true, opacity: 0.55, fog: false });
    const positions = [];
    for (const b of this.buildings) {
      if (b.h < 20) continue;
      const levels = [b.h + 1.2];
      for (let y = b.h - 22; y >= 18; y -= 24) levels.push(y);

      for (const y of levels) {
        // 四个角 + 长边中点，向外偏移 0.9m 保证视线畅通
        const corners = [
          [b.minX - 0.9, b.minZ - 0.9], [b.maxX + 0.9, b.minZ - 0.9],
          [b.minX - 0.9, b.maxZ + 0.9], [b.maxX + 0.9, b.maxZ + 0.9],
        ];
        for (const [x, z] of corners) positions.push({ x, y, z, buildingId: b.id });
        if (b.w > 30) {
          positions.push({ x: b.x, y, z: b.minZ - 0.9, buildingId: b.id });
          positions.push({ x: b.x, y, z: b.maxZ + 0.9, buildingId: b.id });
        }
        if (b.d > 30) {
          positions.push({ x: b.minX - 0.9, y, z: b.z, buildingId: b.id });
          positions.push({ x: b.maxX + 0.9, y, z: b.z, buildingId: b.id });
        }
      }
    }
    // 用 InstancedMesh 批量渲染锚点
    const inst = new THREE.InstancedMesh(anchorGeo, anchorMat, positions.length);
    const dummy = new THREE.Object3D();
    positions.forEach((p, i) => {
      dummy.position.set(p.x, p.y, p.z);
      dummy.updateMatrix();
      inst.setMatrixAt(i, dummy.matrix);
    });
    inst.instanceMatrix.needsUpdate = true;
    this.scene.add(inst);
    this.anchorMesh = inst;
    this.anchors = positions.map(p => ({ ...p, pos: new THREE.Vector3(p.x, p.y, p.z) }));
  }

  _generateStreetLamps() {
    const positions = [];
    for (let gx = -CITY_RADIUS; gx <= CITY_RADIUS; gx++) {
      for (let gz = -CITY_RADIUS; gz <= CITY_RADIUS; gz++) {
        const cx = gx * BLOCK_PITCH + BLOCK_PITCH / 2;
        const cz = gz * BLOCK_PITCH + BLOCK_PITCH / 2;
        // 路灯立在路口四角的人行道上，避开车行道
        const o = ROAD_WIDTH / 2 + 1.8;
        positions.push(
          [cx - o, cz - o], [cx + o, cz - o],
          [cx - o, cz + o], [cx + o, cz + o]
        );
      }
    }
    const poleGeo = new THREE.CylinderGeometry(0.12, 0.16, 7.5, 5);
    const poleMat = new THREE.MeshStandardMaterial({ color: 0x3b4856, roughness: 0.7 });
    const bulbGeo = new THREE.SphereGeometry(0.42, 6, 5);
    const bulbMat = new THREE.MeshBasicMaterial({ color: 0xffd28a, fog: false });
    const poles = new THREE.InstancedMesh(poleGeo, poleMat, positions.length);
    const bulbs = new THREE.InstancedMesh(bulbGeo, bulbMat, positions.length);
    const dummy = new THREE.Object3D();
    positions.forEach(([x, z], i) => {
      dummy.position.set(x, 3.75, z); dummy.updateMatrix(); poles.setMatrixAt(i, dummy.matrix);
      dummy.position.set(x, 7.6, z); dummy.updateMatrix(); bulbs.setMatrixAt(i, dummy.matrix);
    });
    poles.instanceMatrix.needsUpdate = true;
    bulbs.instanceMatrix.needsUpdate = true;
    this.scene.add(poles, bulbs);
  }

  _generateTraffic() {
    const rng = this.rng;
    const laneCoords = [];
    for (let i = -CITY_RADIUS; i <= CITY_RADIUS; i++) laneCoords.push(i * BLOCK_PITCH + BLOCK_PITCH / 2);

    this.cars = [];
    const count = 52;
    for (let i = 0; i < count; i++) {
      const axis = i % 2 === 0 ? 'x' : 'z';
      const lane = laneCoords[Math.floor(rng() * laneCoords.length)];
      const dir = rng() < 0.5 ? 1 : -1;
      const color = new THREE.Color().setHSL(
        rng() < 0.55 ? 0.57 + rng() * 0.08 : (rng() < 0.5 ? 0.06 : 0.98),
        0.3 + rng() * 0.25,
        0.42 + rng() * 0.22
      );
      this.cars.push({ axis, lane, dir, t: (rng() * 2 - 1) * this.worldLimit, speed: 9 + rng() * 11, color });
    }

    const bodyGeo = new THREE.BoxGeometry(2.0, 1.35, 4.2);
    const bodyMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.42, metalness: 0.35 });
    this.carBodies = new THREE.InstancedMesh(bodyGeo, bodyMat, count);
    this.cars.forEach((c, i) => this.carBodies.setColorAt(i, c.color));
    this.carBodies.instanceColor.needsUpdate = true;

    const lampGeo = new THREE.BoxGeometry(0.38, 0.22, 0.12);
    this.carHeads = new THREE.InstancedMesh(
      lampGeo,
      new THREE.MeshBasicMaterial({ color: 0xfff3cc, fog: false, toneMapped: false }),
      count * 2
    );
    this.carTails = new THREE.InstancedMesh(
      lampGeo,
      new THREE.MeshBasicMaterial({ color: 0xff4b5c, fog: false, toneMapped: false }),
      count * 2
    );
    this.scene.add(this.carBodies, this.carHeads, this.carTails);
    this._trafficDummy = new THREE.Object3D();
    this.updateTraffic(0);
  }

  /** 沿网格道路循环行驶的车流（装饰，不参与碰撞） */
  updateTraffic(dt) {
    const d = this._trafficDummy;
    const lim = this.worldLimit + 12;
    for (let i = 0; i < this.cars.length; i++) {
      const car = this.cars[i];
      car.t += car.dir * car.speed * dt;
      if (car.t > lim) car.t = -lim;
      else if (car.t < -lim) car.t = lim;
      const side = car.dir * 4.2;
      let x, z, rotY;
      if (car.axis === 'x') {
        x = car.t; z = car.lane + side; rotY = car.dir > 0 ? Math.PI / 2 : -Math.PI / 2;
      } else {
        z = car.t; x = car.lane - side; rotY = car.dir > 0 ? 0 : Math.PI;
      }
      d.position.set(x, 0.72, z);
      d.rotation.set(0, rotY, 0);
      d.updateMatrix();
      this.carBodies.setMatrixAt(i, d.matrix);

      const fx = Math.sin(rotY), fz = Math.cos(rotY);
      const rx = Math.cos(rotY), rz = -Math.sin(rotY);
      for (let k = 0; k < 2; k++) {
        const s = k === 0 ? -0.62 : 0.62;
        d.position.set(x + fx * 2.12 + rx * s, 0.72, z + fz * 2.12 + rz * s);
        d.updateMatrix();
        this.carHeads.setMatrixAt(i * 2 + k, d.matrix);
        d.position.set(x - fx * 2.12 + rx * s, 0.72, z - fz * 2.12 + rz * s);
        d.updateMatrix();
        this.carTails.setMatrixAt(i * 2 + k, d.matrix);
      }
    }
    this.carBodies.instanceMatrix.needsUpdate = true;
    this.carHeads.instanceMatrix.needsUpdate = true;
    this.carTails.instanceMatrix.needsUpdate = true;
  }

  _generateDistantSkyline() {
    const rng = this.rng;
    const mat = new THREE.MeshStandardMaterial({ color: 0x101b2b, roughness: 0.95 });
    const count = 90;
    const geo = new THREE.BoxGeometry(1, 1, 1);
    const inst = new THREE.InstancedMesh(geo, mat, count);
    const dummy = new THREE.Object3D();
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2 + rng() * 0.04;
      const r = 420 + rng() * 160;
      const w = 24 + rng() * 34, d = 24 + rng() * 34, h = 30 + rng() * 105;
      dummy.position.set(Math.cos(a) * r, h / 2, Math.sin(a) * r);
      dummy.scale.set(w, h, d);
      dummy.updateMatrix();
      inst.setMatrixAt(i, dummy.matrix);
    }
    inst.instanceMatrix.needsUpdate = true;
    this.scene.add(inst);
  }

  /** 线段是否与某栋楼相交（slab 测试） */
  segmentHitsBuilding(a, b, box, pad = 0) {
    const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
    let tmin = 0, tmax = 1;
    const axes = [
      [a.x, dx, box.minX - pad, box.maxX + pad],
      [a.y, dy, 0, box.h + pad],
      [a.z, dz, box.minZ - pad, box.maxZ + pad],
    ];
    for (const [o, d, lo, hi] of axes) {
      if (Math.abs(d) < 1e-8) {
        if (o < lo || o > hi) return false;
      } else {
        let t1 = (lo - o) / d, t2 = (hi - o) / d;
        if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
        tmin = Math.max(tmin, t1);
        tmax = Math.min(tmax, t2);
        if (tmin > tmax) return false;
      }
    }
    return true;
  }

  /** 检测视线是否被建筑遮挡（可忽略锚点所属建筑） */
  hasLineOfSight(a, b, ignoreBuildingId = -1) {
    for (const box of this.buildings) {
      if (box.id === ignoreBuildingId) continue;
      if (this.segmentHitsBuilding(a, b, box, -0.15)) return false;
    }
    return true;
  }

  /** 查询某点附近的可附着墙面 */
  findNearbyWall(pos, maxDist = 1.35, normalHint = null) {
    let best = null;
    for (const b of this.buildings) {
      if (pos.y > b.h + 0.6 || pos.y < -0.5) continue;
      const faces = [
        { n: new THREE.Vector3(1, 0, 0), dist: pos.x - b.maxX, ex: b.maxX, ez: pos.z, along: 'z', min: b.minZ, max: b.maxZ },
        { n: new THREE.Vector3(-1, 0, 0), dist: b.minX - pos.x, ex: b.minX, ez: pos.z, along: 'z', min: b.minZ, max: b.maxZ },
        { n: new THREE.Vector3(0, 0, 1), dist: pos.z - b.maxZ, ex: b.x, ez: b.maxZ, along: 'x', min: b.minX, max: b.maxX },
        { n: new THREE.Vector3(0, 0, -1), dist: b.minZ - pos.z, ex: b.x, ez: b.minZ, along: 'x', min: b.minX, max: b.maxX },
      ];
      for (const f of faces) {
        const coord = f.along === 'x' ? pos.x : pos.z;
        if (coord < f.min - 0.15 || coord > f.max + 0.15) continue;
        if (f.dist < -0.35 || f.dist > maxDist) continue;
        let score = f.dist;
        if (normalHint) score -= f.n.dot(normalHint) * 0.35;
        if (!best || score < best.score) {
          best = { building: b, normal: f.n, point: new THREE.Vector3(pos.x, pos.y, pos.z), dist: f.dist, score, along: f.along, min: f.min, max: f.max };
        }
      }
    }
    return best;
  }
}
