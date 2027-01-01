import * as THREE from 'three';

const STATE_INFO = {
  ground:  { label: '地面奔跑', en: 'GROUND',    color: '#48e5f0', hints: [['WASD', '移动'], ['Shift', '冲刺'], ['Space', '长按高跳'], ['右键/Q', '摆荡'], ['F', '弹射'], ['E', '贴墙']] },
  air:     { label: '腾空飞行', en: 'AIRBORNE',  color: '#ffb65c', hints: [['WASD', '惯性微调'], ['Shift', '俯冲蓄速'], ['X', '展开滑翔翼'], ['右键/Q', '发射蛛网'], ['F', '弹射'], ['E', '贴近墙面']] },
  wallrun: { label: '贴墙疾跑', en: 'WALL RUN',  color: '#7ef4ff', hints: [['W/S', '加速 / 折返'], ['Shift+W', '冲升登顶'], ['Space', '蹬墙跳'], ['E', '切换攀爬'], ['F', '弹射'], ['C', '脱离']] },
  climb:   { label: '立面攀爬', en: 'CLIMBING',  color: '#7ef4ff', hints: [['W/S', '向上 / 向下'], ['A/D', '横向移动'], ['Shift', '加速攀爬'], ['E', '转贴墙跑'], ['F', '弹射'], ['Space', '蹬墙跳']] },
  swing:   { label: '蛛网摆荡', en: 'SWINGING',  color: '#ffb65c', hints: [['W/Shift', '泵速收绳'], ['S', '放绳制动'], ['A/D', '转向'], ['Space', '跃离释放'], ['最低点松开', '完美跃离']] },
  zip:     { label: '蛛网弹射', en: 'WEB ZIP',   color: '#7ef4ff', hints: [['自动', '高速牵引至锚点'], ['抵达', '顺势上扬跃离']] },
};

export class HUD {
  constructor(city, challenges) {
    this.city = city;
    this.challenges = challenges;
    this.el = {
      hud: document.getElementById('hud'),
      stateDot: document.getElementById('stateDot'),
      stateLabel: document.getElementById('stateLabel'),
      stateEn: document.getElementById('stateEn'),
      speedVal: document.getElementById('speedVal'),
      heightVal: document.getElementById('heightVal'),
      scoreVal: document.getElementById('scoreVal'),
      flowFill: document.getElementById('flowFill'),
      comboText: document.getElementById('comboText'),
      zipText: document.getElementById('zipText'),
      recordText: document.getElementById('recordText'),
      objectiveCompass: document.getElementById('objectiveCompass'),
      compassArrow: document.getElementById('compassArrow'),
      distanceText: document.getElementById('distanceText'),
      challengeIndex: document.getElementById('challengeIndex'),
      challengePoints: document.getElementById('challengePoints'),
      challengeTitle: document.getElementById('challengeTitle'),
      challengeDesc: document.getElementById('challengeDesc'),
      challengeProgressFill: document.getElementById('challengeProgressFill'),
      challengeSteps: document.getElementById('challengeSteps'),
      anchorReticle: document.getElementById('anchorReticle'),
      anchorReticleText: document.getElementById('anchorReticleText'),
      worldMarkers: document.getElementById('worldMarkers'),
      contextHints: document.getElementById('contextHints'),
      toastStack: document.getElementById('toastStack'),
      flash: document.getElementById('flash'),
      minimap: document.getElementById('minimap'),
      physicsPanel: document.getElementById('physicsPanel'),
      physicsText: document.getElementById('physicsText'),
    };
    this.mapCtx = this.el.minimap.getContext('2d');
    this.anchorTimer = 0;
    this.panelTimer = 0;
    this.debugTimer = 0;
    this.fps = 60;
    this.physicsDebug = false;
    this.lastAnchor = null;
    this.markerPool = [];
    this.audioCtx = null;
    this.muted = false;
    this.windSource = null;
    this.windFilter = null;
    this.windGain = null;
  }

  show() { this.el.hud.classList.remove('hidden'); }

  togglePhysicsPanel() {
    this.physicsDebug = !this.physicsDebug;
    this.el.physicsPanel.classList.toggle('hidden', !this.physicsDebug);
    return this.physicsDebug;
  }

  updatePhysicsPanel(dt, player) {
    if (!this.physicsDebug) return;
    this.fps += (1 / Math.max(dt, 0.001) - this.fps) * 0.12;
    this.debugTimer -= dt;
    if (this.debugTimer > 0) return;
    this.debugTimer = 0.06;
    const f = (v) => v.toFixed(1).padStart(6);
    const lines = [
      `FPS ${Math.round(this.fps)}  子步 ${String(player.lastSubsteps).padStart(2)} / 120Hz`,
      `STATE ${player.state.toUpperCase()}`,
      `水平速度 ${f(player.speed)} m/s`,
      `垂直速度 ${f(player.vel.y)} m/s`,
      `位置 ${f(player.pos.x)} ${f(player.pos.y)} ${f(player.pos.z)}`,
      `跳跃缓冲 ${f(player.jumpBufferTimer)}  土狼 ${f(player.coyoteTimer)}`,
      `落地缓冲 ${f(player.landRecoveryTimer)}  滞空 ${f(player.airTime)}`,
      `贴墙计时 ${f(player.wallRunTimer)}  连段 ×${player.combo}`,
    ];
    if (player.swing) lines.push(`绳长 ${f(player.swing.length)}  径向 ${f(player.swing.radial)}  ${f(player.swing.time)}s`);
    if (player.wall) lines.push(`墙面 ${player.wall.along}  法线 ${player.wall.normal.x},${player.wall.normal.z}`);
    lines.push(`完美跃离 ${player.stats.perfectReleases}  土狼跳 ${player.stats.coyoteJumps}`);
    this.el.physicsText.textContent = lines.join('\n');
  }

  unlockAudio() {
    try {
      if (!this.audioCtx) this.audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      if (this.audioCtx.state === 'suspended') this.audioCtx.resume();
      this._initWind();
    } catch (e) { /* 静音环境忽略 */ }
  }

  /** 风声环境音：白噪声 + 低通滤波，音量与频率随速度变化 */
  _initWind() {
    const ctx = this.audioCtx;
    if (!ctx || this.windSource) return;
    const len = ctx.sampleRate * 2;
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 220;
    filter.Q.value = 0.7;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    src.connect(filter).connect(gain).connect(ctx.destination);
    src.start();
    this.windSource = src;
    this.windFilter = filter;
    this.windGain = gain;
  }

  /** 每帧更新风声：速度越高越响越尖 */
  updateWind(speed) {
    const ctx = this.audioCtx;
    if (!ctx || !this.windGain) return;
    const now = ctx.currentTime;
    const target = (this.muted || document.hidden) ? 0 : THREE.MathUtils.clamp((speed - 7) / 46, 0, 0.15);
    this.windGain.gain.setTargetAtTime(target, now, 0.12);
    this.windFilter.frequency.setTargetAtTime(200 + Math.min(speed, 60) * 32, now, 0.15);
  }

  toggleMute() {
    this.muted = !this.muted;
    if (this.muted && this.windGain && this.audioCtx) {
      this.windGain.gain.setTargetAtTime(0, this.audioCtx.currentTime, 0.05);
    }
    return this.muted;
  }

  sound(type, pitch = 1) {
    const ctx = this.audioCtx;
    if (!ctx || this.muted) return;
    const now = ctx.currentTime;
    const notes = {
      jump: [320, 520, 0.11, 'sine', 0.08],
      walljump: [380, 680, 0.13, 'triangle', 0.09],
      wallrun: [240, 420, 0.14, 'sawtooth', 0.04],
      swingStart: [520, 880, 0.14, 'sine', 0.08],
      swingRelease: [600, 340, 0.14, 'sine', 0.07],
      checkpoint: [660, 990, 0.18, 'sine', 0.1],
      beacon: [780, 1170, 0.22, 'sine', 0.09],
      complete: [523, 1046, 0.42, 'triangle', 0.13],
      zipStart: [420, 1180, 0.16, 'sawtooth', 0.05],
      zipEnd: [760, 520, 0.13, 'sine', 0.06],
      glideStart: [320, 560, 0.18, 'sine', 0.06],
      glideEnd: [480, 240, 0.14, 'sine', 0.05],
      combo: [500, 700, 0.1, 'triangle', 0.07],
      diveConvert: [300, 920, 0.16, 'sawtooth', 0.06],
      land: [140, 70, 0.12, 'triangle', 0.07],
      hardLanding: [110, 45, 0.2, 'triangle', 0.1],
      perfectRelease: [780, 1320, 0.2, 'sine', 0.09],
      noAnchor: [220, 180, 0.08, 'sine', 0.04],
      mantle: [420, 620, 0.12, 'sine', 0.06],
    };
    const n = notes[type];
    if (!n) return;
    const [f0, f1, dur, wave, vol] = n;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = wave;
    osc.frequency.setValueAtTime(f0 * pitch, now);
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, f1 * pitch), now + dur);
    gain.gain.setValueAtTime(vol, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + dur);
    osc.connect(gain).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + dur + 0.02);
  }

  toast(text, kind = '') {
    const d = document.createElement('div');
    d.className = 'toast ' + kind;
    d.textContent = text;
    this.el.toastStack.appendChild(d);
    setTimeout(() => {
      d.style.opacity = '0';
      d.style.transition = 'opacity 0.3s';
      setTimeout(() => d.remove(), 320);
    }, 2100);
    while (this.el.toastStack.children.length > 3) this.el.toastStack.firstChild.remove();
  }

  flash() {
    this.el.flash.classList.add('on');
    setTimeout(() => this.el.flash.classList.remove('on'), 240);
  }

  update(dt, player, followCam, camera) {
    const info = STATE_INFO[player.state] || STATE_INFO.ground;
    this.el.stateDot.style.background = info.color;
    this.el.stateDot.style.boxShadow = `0 0 10px ${info.color}`;
    this.el.stateLabel.textContent = info.label;
    this.el.stateEn.textContent = info.en;
    this.el.speedVal.textContent = Math.round(player.totalSpeed * 3.6);
    this.el.heightVal.textContent = Math.round(player.pos.y);
    this.el.scoreVal.textContent = this.challenges.score;
    this.el.flowFill.style.width = Math.round(player.flow * 100) + '%';
    this.el.comboText.textContent = player.combo > 1
      ? `连段 ×${player.combo} · 机动加成中`
      : '连段 ×0 · 保持机动积累加成';
    this.el.zipText.textContent = player.zipCooldown > 0.05
      ? `F 蛛网弹射 · 冷却 ${player.zipCooldown.toFixed(1)}s`
      : 'F 蛛网弹射 · 就绪';
    this.el.zipText.classList.toggle('cooling', player.zipCooldown > 0.05);
    this.el.recordText.textContent = this.records
      ? `最高速 ${Math.round(player.bestSpeed)} km/h · 最高连段 ${player.bestCombo} · 最佳 ${Math.round(Math.max(this.records.bestScore, this.challenges.score))} 分`
      : `最高速 ${Math.round(player.bestSpeed)} km/h · 最高连段 ${player.bestCombo}`;

    // 状态按键提示
    if (this._hintState !== player.state) {
      this._hintState = player.state;
      this.el.contextHints.innerHTML = info.hints.map(([k, v]) => `<span><kbd>${k}</kbd>${v}</span>`).join('');
    }

    // 目标指引与罗盘
    const guide = this.challenges.getGuidance(player);
    if (guide) {
      const dx = guide.pos.x - player.pos.x, dz = guide.pos.z - player.pos.z;
      const dist = Math.hypot(dx, dz, guide.pos.y - player.pos.y);
      const fx = -Math.sin(followCam.yaw), fz = -Math.cos(followCam.yaw);
      const rx = Math.cos(followCam.yaw), rz = -Math.sin(followCam.yaw);
      const angle = Math.atan2(dx * rx + dz * rz, dx * fx + dz * fz);
      this.el.compassArrow.style.transform = `rotate(${(angle * 180 / Math.PI).toFixed(0)}deg)`;
      this.el.objectiveCompass.textContent = `${guide.label} · 距目标`;
      this.el.distanceText.textContent = `${Math.round(dist)} m`;
    } else {
      this.el.objectiveCompass.textContent = '自由探索 · 全部目标已完成';
      this.el.distanceText.textContent = '—';
    }

    // 挑战面板（低频率刷新）
    this.panelTimer -= dt;
    if (this.panelTimer <= 0) {
      this.panelTimer = 0.2;
      const p = this.challenges.getPanelData();
      this.el.challengeIndex.textContent = `路线挑战 ${p.index} / ${p.total}`;
      this.el.challengePoints.textContent = p.points ? `+${p.points}` : 'FREE';
      this.el.challengeTitle.textContent = p.title;
      this.el.challengeDesc.textContent = p.desc;
      this.el.challengeProgressFill.style.width = Math.round(p.progress * 100) + '%';
      this.el.challengeSteps.innerHTML = p.steps.map(s =>
        `<li class="${s.done ? 'done' : s.active ? 'active' : ''}"><span class="tick">✓</span>${s.label}</li>`
      ).join('');
    }

    // 可摆荡锚点提示
    this.anchorTimer -= dt;
    if (this.anchorTimer <= 0) {
      this.anchorTimer = 0.12;
      this.lastAnchor = player.state === 'swing' ? null : player.selectAnchor(followCam.getForward());
    }
    if (this.lastAnchor || player.state === 'swing') {
      this.el.anchorReticle.classList.remove('hidden');
      this.el.anchorReticleText.textContent = player.state === 'swing' ? '摆荡中 · Space 跃离' : '可摆荡锚点 · 右键 / Q';
    } else {
      this.el.anchorReticle.classList.add('hidden');
    }

    this._updateWorldMarkers(player, camera, guide);
    this._drawMinimap(player, followCam, guide);
  }

  _updateWorldMarkers(player, camera, guide) {
    const items = [];
    if (guide) items.push({ pos: guide.pos, label: `${guide.short} · ${Math.round(player.pos.distanceTo(guide.pos))}m`, cyan: guide.color === 'cyan' });
    if (this.challenges.state && this.challenges.state.next < this.challenges.checkpoints.length) {
      const cp = this.challenges.checkpoints[this.challenges.state.next];
      if (!guide || cp.distanceTo(guide.pos) > 1) {
        items.push({ pos: cp, label: '检查点', cyan: false });
      }
    }
    const w = window.innerWidth, h = window.innerHeight;
    const proj = new THREE.Vector3();
    const camDir = camera.getWorldDirection(new THREE.Vector3());
    const toMarker = new THREE.Vector3();
    items.forEach((it, i) => {
      let node = this.markerPool[i];
      if (!node) {
        node = document.createElement('div');
        node.className = 'world-marker';
        node.innerHTML = '<div class="diamond"></div><div class="label"></div>';
        this.el.worldMarkers.appendChild(node);
        this.markerPool[i] = node;
      }
      toMarker.copy(it.pos).sub(camera.position);
      const behind = toMarker.dot(camDir) < 0;
      proj.copy(it.pos).project(camera);
      let x = (proj.x * 0.5 + 0.5) * w;
      let y = (-proj.y * 0.5 + 0.5) * h;
      if (behind) { x = w - x; y = h - 70; }
      x = Math.max(40, Math.min(w - 40, x));
      y = Math.max(70, Math.min(h - 90, y));
      node.style.left = x + 'px';
      node.style.top = y + 'px';
      node.style.opacity = behind ? '0.6' : '1';
      node.className = 'world-marker' + (it.cyan ? ' cyan' : '');
      node.querySelector('.label').textContent = it.label;
      node.style.display = '';
    });
    for (let i = items.length; i < this.markerPool.length; i++) {
      this.markerPool[i].style.display = 'none';
    }
  }

  _drawMinimap(player, followCam, guide) {
    const ctx = this.mapCtx;
    const W = 180, H = 180, cx = W / 2, cy = H / 2;
    const scale = 0.42; // 约 215m 半径视野
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = 'rgba(4, 12, 24, 0.86)';
    ctx.fillRect(0, 0, W, H);

    // 网格道路
    ctx.strokeStyle = 'rgba(80, 130, 170, 0.16)';
    ctx.lineWidth = 1;
    const pitch = 76 * scale;
    const ox = (((38 - player.pos.x) % 76) + 76) % 76 * scale;
    const oz = (((38 - player.pos.z) % 76) + 76) % 76 * scale;
    for (let x = cx - ox; x < W; x += pitch) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke(); }
    for (let y = cy - oz; y < H; y += pitch) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); }

    // 建筑
    ctx.fillStyle = 'rgba(64, 108, 150, 0.48)';
    for (const b of this.city.buildings) {
      const x = cx + (b.x - player.pos.x) * scale;
      const y = cy + (b.z - player.pos.z) * scale;
      const bw = b.w * scale, bd = b.d * scale;
      if (x + bw < 0 || x - bw > W || y + bd < 0 || y - bd > H) continue;
      ctx.fillRect(x - bw / 2, y - bd / 2, bw, bd);
    }

    // 探索信标 & 检查点
    for (const p of this.challenges.getMapPoints()) {
      const x = cx + (p.x - player.pos.x) * scale;
      const y = cy + (p.z - player.pos.z) * scale;
      if (x < 2 || x > W - 2 || y < 2 || y > H - 2) continue;
      ctx.fillStyle = p.color;
      ctx.beginPath(); ctx.arc(x, y, p.size, 0, Math.PI * 2); ctx.fill();
    }
    if (guide) {
      const x = cx + (guide.pos.x - player.pos.x) * scale;
      const y = cy + (guide.pos.z - player.pos.z) * scale;
      ctx.strokeStyle = guide.color === 'cyan' ? '#48e5f0' : '#ffb65c';
      ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.arc(x, y, 6, 0, Math.PI * 2); ctx.stroke();
    }

    // 玩家箭头（朝向随相机 yaw）
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(-followCam.yaw);
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.moveTo(0, -7); ctx.lineTo(5, 6); ctx.lineTo(0, 3); ctx.lineTo(-5, 6);
    ctx.closePath(); ctx.fill();
    ctx.restore();
  }
}
