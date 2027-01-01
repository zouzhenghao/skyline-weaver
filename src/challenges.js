import * as THREE from 'three';

const V = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);

function makeRing(color, radius = 5.2) {
  const g = new THREE.Group();
  const ring = new THREE.Mesh(
    new THREE.TorusGeometry(radius, 0.32, 8, 36),
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.9, fog: false })
  );
  g.add(ring);
  const halo = new THREE.Mesh(
    new THREE.TorusGeometry(radius * 1.18, 0.08, 6, 36),
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.35, fog: false })
  );
  g.add(halo);
  const diamond = new THREE.Mesh(
    new THREE.OctahedronGeometry(1.15, 0),
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.85, fog: false })
  );
  diamond.position.y = radius + 2.1;
  g.add(diamond);
  g.userData = { ring, halo, diamond };
  return g;
}

export class ChallengeManager {
  constructor(city, scene, hooks) {
    this.city = city;
    this.scene = scene;
    this.hooks = hooks; // { toast, flash, sound, addScore }
    this.group = new THREE.Group();
    scene.add(this.group);
    this.markerGroup = new THREE.Group();
    scene.add(this.markerGroup);
    this.guideBeam = new THREE.Mesh(
      new THREE.CylinderGeometry(0.28, 0.28, 1, 8),
      new THREE.MeshBasicMaterial({ color: 0xffb65c, transparent: true, opacity: 0.18, depthWrite: false, blending: THREE.AdditiveBlending, fog: false })
    );
    scene.add(this.guideBeam);

    this.score = 0;
    this.index = 0;
    this.state = {};
    this.checkpoints = [];
    this.activeRing = null;
    this.beacons = [];
    this._makeBeacons();
    this._activate(0);
  }

  _closestBuilding(x, z, exclude = null) {
    let best = null, bd = Infinity;
    for (const b of this.city.buildings) {
      if (b === exclude) continue;
      const d = Math.hypot(b.x - x, b.z - z);
      if (d < bd) { bd = d; best = b; }
    }
    return best;
  }

  _route(coords, heightOffset = 12) {
    return coords.map(([x, z]) => {
      const b = this._closestBuilding(x, z);
      return V(b.x, Math.min(b.h + heightOffset, 150), b.z);
    });
  }

  _makeBeacons() {
    const rng = (n) => ((Math.sin(n * 91.7) * 43758.5453) % 1 + 1) % 1;
    const candidates = this.city.buildings.filter(b => !b.isStart && !b.isLandmark && b.h >= 28 && b.h <= 105);
    const chosen = [];
    for (let i = 0; i < 180 && chosen.length < 12; i++) {
      const b = candidates[Math.floor(rng(i + 3) * candidates.length)];
      if (chosen.some(o => o.id === b.id || Math.hypot(o.x - b.x, o.z - b.z) < 95)) continue;
      chosen.push(b);
    }
    const geo = new THREE.OctahedronGeometry(1.0, 0);
    const mat = new THREE.MeshBasicMaterial({ color: 0x6cf3ff, fog: false });
    const beamGeo = new THREE.CylinderGeometry(0.16, 0.16, 10, 6);
    const beamMat = new THREE.MeshBasicMaterial({ color: 0x48e5f0, transparent: true, opacity: 0.22, fog: false });
    for (const b of chosen) {
      const pos = V(b.x, b.h + 2.0, b.z);
      const crystal = new THREE.Mesh(geo, mat);
      crystal.position.copy(pos);
      const beam = new THREE.Mesh(beamGeo, beamMat);
      beam.position.set(b.x, b.h + 7, b.z);
      this.markerGroup.add(crystal, beam);
      this.beacons.push({ pos, crystal, beam, building: b, collected: false });
    }
  }

  _beaconsCollected() {
    let n = 0;
    for (const b of this.beacons) if (b.collected) n++;
    return n;
  }

  _nearestBeacon(player) {
    let best = null, bd = Infinity;
    for (const b of this.beacons) {
      if (b.collected) continue;
      const d = player.pos.distanceTo(b.pos);
      if (d < bd) { bd = d; best = b; }
    }
    return best;
  }

  get definitions() {
    if (this._defs) return this._defs;
    this._defs = [
      {
        title: '登上任意屋顶',
        desc: '高速冲向建筑立面自动吸附，沿墙攀爬或贴墙奔跑翻上屋顶',
        points: 100,
        steps: ['吸附任意建筑立面', '翻越至屋顶'],
        ring: null,
        onEvent: (type, data, s) => {
          if (type === 'wallrun' || type === 'climb') s.attached = true;
          if (type === 'mantle' || (type === 'land' && data && data.height >= 16 && s.attached)) s.done = true;
        },
        check: (player, s) => {
          const h = player.pos.y;
          if (h >= 16 && player.grounded && s.attached) s.done = true;
          return s.done;
        },
        progress: (s) => (s.done ? 1 : s.attached ? 0.5 : 0),
        stepStates: (s) => [s.attached, s.done],
      },
      {
        title: '穿越空中检查点',
        desc: '借蛛网摆荡与屋顶跃迁，依次穿过 5 个金色光环',
        points: 150,
        steps: ['依次穿过 5 个空中检查点'],
        ring: this._route([[-38, 38], [0, 0], [38, -38], [76, -76], [0, -114]], 12),
        onEvent: () => {},
        check: (player, s, mgr) => {
          if (s.next < mgr.checkpoints.length) {
            const d = player.pos.distanceTo(mgr.checkpoints[s.next]);
            if (d < 7.2) {
              s.next++;
              mgr.hooks.addScore(20);
              mgr.hooks.sound('checkpoint');
              mgr.hooks.toast(`检查点 ${s.next} / ${mgr.checkpoints.length}  +20`, 'gold');
              if (s.next >= mgr.checkpoints.length) return true;
              mgr._setActiveRing(s.next);
            }
          }
          return false;
        },
        progress: (s, mgr) => s.next / mgr.checkpoints.length,
        stepStates: (s, mgr) => [s.next >= mgr.checkpoints.length],
        stepLabels: (s, mgr) => [`穿越检查点 ${s.next} / ${mgr.checkpoints.length}`],
      },
      {
        title: '摆荡连段',
        desc: '不着地连续完成 3 次蛛网摆荡释放，把速度串起来',
        points: 180,
        steps: ['连续摆荡释放 3 次（不落地）'],
        ring: null,
        onEvent: (type, data, s) => {
          if (type === 'swingRelease') {
            if (data.chain) s.count = Math.min(3, (s.count || 0) + 1);
            else s.count = 1;
          }
          if (type === 'land') s.count = 0;
        },
        check: (player, s) => s.count >= 3,
        progress: (s) => (s.count || 0) / 3,
        stepStates: (s) => [(s.count || 0) >= 3],
        stepLabels: (s) => [`连续摆荡释放 ${s.count || 0} / 3`],
      },
      {
        title: '立面穿行',
        desc: '完成 2 次贴墙疾跑与 1 次蹬墙跳，演练墙面机动',
        points: 160,
        ring: null,
        onEvent: (type, data, s) => {
          if (type === 'wallrun') s.runs = (s.runs || 0) + 1;
          if (type === 'walljump') s.jumps = (s.jumps || 0) + 1;
        },
        check: (player, s) => (s.runs || 0) >= 2 && (s.jumps || 0) >= 1,
        progress: (s) => (Math.min(s.runs || 0, 2) + Math.min(s.jumps || 0, 1)) / 3,
        stepStates: (s) => [(s.runs || 0) >= 2, (s.jumps || 0) >= 1],
        stepLabels: (s) => [`贴墙疾跑 ${Math.min(s.runs || 0, 2)} / 2`, `蹬墙跳 ${Math.min(s.jumps || 0, 1)} / 1`],
      },
      {
        title: '天际竞速',
        desc: '50 秒内依次穿越 4 个高处检查点，别落地浪费时间',
        points: 240,
        steps: ['限时穿越 4 个检查点'],
        ring: this._route([[-76, 0], [0, -76], [76, 0], [0, 76]], 14),
        onEvent: () => {},
        check: (player, s, mgr) => {
          if (s.timeLeft <= 0) return false;
          if (s.next < mgr.checkpoints.length) {
            if (player.pos.distanceTo(mgr.checkpoints[s.next]) < 7.5) {
              s.next++;
              mgr.hooks.addScore(25);
              mgr.hooks.sound('checkpoint');
              mgr.hooks.toast(`检查点 ${s.next} / ${mgr.checkpoints.length}  +25`, 'gold');
              if (s.next >= mgr.checkpoints.length) return true;
              mgr._setActiveRing(s.next);
            }
          }
          return false;
        },
        progress: (s, mgr) => s.next / mgr.checkpoints.length,
        stepStates: (s, mgr) => [s.next >= mgr.checkpoints.length],
        stepLabels: (s, mgr) => [`检查点 ${s.next} / ${mgr.checkpoints.length}`, `剩余 ${Math.ceil(s.timeLeft)} 秒`],
      },
      {
        title: '登顶地标塔',
        desc: '抵达城市中央最高塔的停机坪，完成天际线巡礼',
        points: 300,
        steps: ['抵达地标塔顶（148m）'],
        ring: [V(this.city.landmark.x, this.city.landmark.h + 2.5, this.city.landmark.z)],
        onEvent: () => {},
        check: (player, s) => {
          const l = this.city.landmark;
          return Math.hypot(player.pos.x - l.x, player.pos.z - l.z) < 18 && player.pos.y > l.h - 3;
        },
        progress: (s) => 0,
        stepStates: (s) => [s.done],
      },
      {
        title: '滑翔大师',
        desc: '从高处跃下按 X 展开滑翔翼，单次滑翔跨越 60 米',
        points: 220,
        steps: ['单次滑翔 60 m'],
        ring: null,
        onEvent: (type, data, s) => {
          if (type === 'glideEnd' && data.distance > (s.best || 0)) s.best = data.distance;
        },
        check: (player, s) => (s.best || 0) >= 60,
        progress: (s) => Math.min(1, (s.best || 0) / 60),
        stepStates: (s) => [(s.best || 0) >= 60],
        stepLabels: (s) => [`单次滑翔 ${Math.round(s.best || 0)} / 60 m`],
      },
      {
        title: '信标猎人',
        desc: '收集 5 枚屋顶探索信标，跟随青色光柱逐一点亮全城高点',
        points: 200,
        steps: ['收集探索信标 5 / 12'],
        ring: null,
        onEvent: () => {},
        check: (player, s, mgr) => mgr._beaconsCollected() >= 5,
        progress: (s, mgr) => Math.min(1, mgr._beaconsCollected() / 5),
        stepStates: (s, mgr) => [mgr._beaconsCollected() >= 5],
        stepLabels: (s, mgr) => [`收集探索信标 ${mgr._beaconsCollected()} / 5`],
      },
    ];
    return this._defs;
  }

  _activate(index) {
    this.index = index;
    const def = this.definitions[index];
    this.state = {
      next: 0,
      attached: false,
      done: false,
      completed: false,
      count: 0,
      runs: 0,
      jumps: 0,
      best: 0,
      timeLeft: def.title === '天际竞速' ? 50 : 0,
    };
    this.hasTimer = def.title === '天际竞速';
    this.checkpoints = def.ring ? def.ring.map(p => p.clone()) : [];
    // 清理并重建光环
    while (this.group.children.length) {
      const c = this.group.children[0];
      this.group.remove(c);
    }
    this.rings = this.checkpoints.map((p, i) => {
      const r = makeRing(0xffb65c, 5.2);
      r.position.copy(p);
      r.userData.baseY = p.y;
      if (i > 0) r.visible = false;
      this.group.add(r);
      return r;
    });
    this._setActiveRing(0);
    if (def.title === '天际竞速') {
      this.hooks.toast('计时开始：50 秒穿越 4 个检查点', 'gold');
    }
  }

  _setActiveRing(idx) {
    this.activeRing = idx;
    this.rings.forEach((r, i) => {
      r.visible = i === idx;
      if (i === idx) {
        const p = this.checkpoints[i];
        // 让环面朝向下一个目标方向
        const next = this.checkpoints[Math.min(i + 1, this.checkpoints.length - 1)];
        const dir = next.clone().sub(p);
        if (dir.lengthSq() > 0.1 && i < this.checkpoints.length - 1) {
          r.lookAt(p.clone().add(dir.normalize()));
        }
      }
    });
  }

  onEvent(type, data) {
    const def = this.definitions[this.index];
    if (!def) return;
    def.onEvent(type, data, this.state, this);
    if (type === 'land') this.state.landedHeight = data && data.height;
  }

  update(dt, player, elapsed) {
    const def = this.definitions[this.index];
    if (!def) return;

    // 目标指引光柱（远距离也能定位）
    const guide = this.getGuidance(player);
    if (guide) {
      const top = Math.max(12, guide.pos.y + 18);
      this.guideBeam.visible = true;
      this.guideBeam.position.set(guide.pos.x, top / 2, guide.pos.z);
      this.guideBeam.scale.set(1, top, 1);
      this.guideBeam.material.color.setHex(guide.color === 'cyan' ? 0x48e5f0 : 0xffb65c);
    } else {
      this.guideBeam.visible = false;
    }

    // 光环动画
    for (let i = 0; i < this.rings.length; i++) {
      const r = this.rings[i];
      if (!r.visible) continue;
      r.userData.ring.rotation.z = elapsed * 0.9;
      r.userData.halo.rotation.z = -elapsed * 0.6;
      r.userData.diamond.rotation.y = elapsed * 2;
      r.position.y = r.userData.baseY + Math.sin(elapsed * 2 + i) * 0.35;
    }
    // 信标动画 + 拾取
    for (const b of this.beacons) {
      if (b.collected) continue;
      b.crystal.rotation.y = elapsed * 1.8;
      b.crystal.position.y = b.pos.y + Math.sin(elapsed * 2.5 + b.building.id) * 0.35;
      if (player.pos.distanceTo(b.pos) < 3.6) {
        b.collected = true;
        b.crystal.visible = false;
        b.beam.visible = false;
        this.hooks.addScore(25);
        this.hooks.sound('beacon');
        this.hooks.toast('发现探索信标  +25', '');
        if (this.hooks.pop) this.hooks.pop(b.pos);
      }
    }

    if (this.state.completed) return;
    if (this.hasTimer) this.state.timeLeft = Math.max(0, this.state.timeLeft - dt);
    const timedOut = this.hasTimer && this.state.timeLeft <= 0;

    const completed = def.check(player, this.state, this);
    if (completed && !timedOut) {
      this.state.completed = true;
      this.hooks.addScore(def.points);
      this.hooks.sound('complete');
      this.hooks.flash();
      this.hooks.toast(`挑战完成：${def.title}  +${def.points}`, 'gold');
      this.index++;
      if (this.index < this.definitions.length) {
        this._activate(this.index);
      } else {
        setTimeout(() => this.hooks.toast('全城路线挑战已通关！自由探索继续', 'gold'), 600);
      }
    } else if (timedOut) {
      this.hooks.toast('时间耗尽，重新挑战', 'red');
      this._activate(this.index);
    }
  }

  restart() {
    this.index = 0;
    this._activate(0);
    this.hooks.toast('路线挑战已重新开启', 'gold');
  }

  get currentDef() {
    return this.definitions[Math.min(this.index, this.definitions.length - 1)];
  }

  getPanelData() {
    const def = this.currentDef;
    const finished = this.index >= this.definitions.length;
    const labels = def.stepLabels ? def.stepLabels(this.state, this) : def.steps;
    const states = def.stepStates ? def.stepStates(this.state, this) : def.steps.map((_, i) => i === 0 && this.state.next === 0);
    return {
      index: Math.min(this.index + 1, this.definitions.length),
      total: this.definitions.length,
      title: finished ? '自由探索' : def.title,
      desc: finished ? '所有路线挑战已完成，继续收集探索信标或刷新连段纪录' : def.desc,
      points: finished ? 0 : def.points,
      progress: finished ? 1 : def.progress(this.state, this),
      steps: finished ? ['全城挑战完成'] : labels.map((label, i) => ({ label, done: !!states[i], active: !states[i] && i === states.findIndex(s => !s) })),
    };
  }

  /** 当前主要指引目标 */
  getGuidance(player) {
    if (this.index >= this.definitions.length) {
      // 全通关后指向最近的未收集信标
      const best = this._nearestBeacon(player);
      return best ? { pos: best.pos, label: '探索信标', short: '信标', color: 'cyan' } : null;
    }
    const def = this.definitions[this.index];
    if (def.title === '登上任意屋顶') {
      // 指向起始楼附近的立面
      const b = this._closestBuilding(player.pos.x + 30, player.pos.z - 30, this.city.startBuilding);
      return { pos: V(b.x, b.h * 0.6, b.z + b.d / 2 + 1), label: '冲向建筑立面', short: '攀爬目标', color: 'gold' };
    }
    if (def.title === '信标猎人') {
      const best = this._nearestBeacon(player);
      return best ? { pos: best.pos, label: '收集探索信标', short: '信标', color: 'cyan' } : null;
    }
    if (this.state.next < this.checkpoints.length) {
      return { pos: this.checkpoints[this.state.next], label: '穿越检查点', short: '检查点', color: 'gold' };
    }
    if (def.title === '滑翔大师' || def.title === '摆荡连段' || def.title === '立面穿行') {
      const b = this._closestBuilding(player.pos.x + 45, player.pos.z - 45);
      return { pos: V(b.x, b.h + 4, b.z), label: '寻找机动路线', short: '机动区', color: 'cyan' };
    }
    if (def.title === '登顶地标塔') {
      const l = this.city.landmark;
      return { pos: V(l.x, l.h + 3, l.z), label: '地标塔顶', short: '地标塔', color: 'gold' };
    }
    return null;
  }

  /** 小地图绘制所需点 */
  getMapPoints() {
    const pts = [];
    for (const b of this.beacons) {
      if (!b.collected) pts.push({ x: b.pos.x, z: b.pos.z, color: '#48e5f0', size: 2.4 });
    }
    if (this.state.next < this.checkpoints.length) {
      const p = this.checkpoints[this.state.next];
      pts.push({ x: p.x, z: p.z, color: '#ffb65c', size: 3.6 });
    }
    return pts;
  }
}
