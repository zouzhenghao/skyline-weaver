/**
 * 触屏控制：左侧虚拟摇杆（模拟量移动 + 满推冲刺）、右侧滑动转视角、
 * 动作按钮（跳 / 网 / 弹 / 墙 / 暂停 / 全屏）。
 * 只在触屏设备激活；所有输入汇入 main.js 的 edges / buildInput 管线。
 */

export function isTouchDevice() {
  return ('ontouchstart' in window) || (navigator.maxTouchPoints || 0) > 0;
}

const LOOK_SENS = 0.0046;
const JOY_RADIUS = 58;
const SPRINT_RATIO = 0.94;

export class TouchControls {
  constructor(followCam, edges, opts = {}) {
    this.followCam = followCam;
    this.edges = edges;
    this.enabled = isTouchDevice();
    // 模拟量输出（main.js 每帧读取）
    this.moveX = 0;
    this.moveZ = 0;
    this.sprint = false;
    this.jumpHeld = false;
    this.swingHeld = false;
    // 内部
    this._joyId = null;
    this._lookId = null;
    this._joyCenter = { x: 0, y: 0 };
    this._lookLast = { x: 0, y: 0 };
    this.onPause = opts.onPause || (() => {});
    this.root = document.getElementById('touchUI');
    // 监听始终绑定（自动化测试需要）；仅触屏设备显示 UI 与启用手势拦截
    if (this.enabled) document.body.classList.add('is-touch');
    this._mount();
    this._bindLook();
    if (this.enabled) this._preventGestures();
  }

  _mount() {
    const root = document.getElementById('touchUI');
    this.root = root;
    if (this.enabled) root.classList.remove('hidden');
    this.joyBase = document.getElementById('joyBase');
    this.joyThumb = document.getElementById('joyThumb');

    const capture = (el, id) => {
      try { el.setPointerCapture(id); } catch (e) { /* 合成事件或无效指针忽略 */ }
    };

    const bind = (id, down, up) => {
      const el = document.getElementById(id);
      el.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        capture(el, e.pointerId);
        el.classList.add('pressed');
        down(e);
      });
      const end = (e) => {
        el.classList.remove('pressed');
        if (up) up(e);
      };
      el.addEventListener('pointerup', (e) => { e.preventDefault(); end(e); });
      el.addEventListener('pointercancel', () => end());
    };

    // 摇杆
    this.joyBase.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (this._joyId !== null) return;
      const r = this.joyBase.getBoundingClientRect();
      this._joyCenter = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      this._joyId = e.pointerId;
      capture(this.joyBase, e.pointerId);
      this._joyMove(e);
    });
    this.joyBase.addEventListener('pointermove', (e) => {
      if (e.pointerId !== this._joyId) return;
      e.preventDefault();
      this._joyMove(e);
    });
    const joyEnd = (e) => {
      if (e.pointerId !== this._joyId) return;
      this._joyId = null;
      this.moveX = 0; this.moveZ = 0; this.sprint = false;
      this.joyThumb.style.transform = 'translate(-50%, -50%)';
    };
    this.joyBase.addEventListener('pointerup', joyEnd);
    this.joyBase.addEventListener('pointercancel', joyEnd);

    // 动作按钮
    bind('tBtnJump', () => {
      this.edges.jumpPressed = true;
      this.jumpHeld = true;
    }, () => { this.jumpHeld = false; });

    bind('tBtnSwing', () => {
      this.edges.swingPressed = true;
      this.swingHeld = true;
    }, () => {
      this.swingHeld = false;
      this.edges.swingReleased = true;
    });

    bind('tBtnZip', () => { this.edges.zipPressed = true; });
    bind('tBtnWall', () => { this.edges.wallToggle = true; });
    bind('tBtnGlide', () => { this.edges.glidePressed = true; });
    bind('tBtnPause', () => this.onPause());

    const full = document.getElementById('tBtnFull');
    full.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.toggleFullscreen();
    });
  }

  _joyMove(e) {
    let dx = e.clientX - this._joyCenter.x;
    let dy = e.clientY - this._joyCenter.y;
    const mag = Math.hypot(dx, dy);
    if (mag > JOY_RADIUS) { dx *= JOY_RADIUS / mag; dy *= JOY_RADIUS / mag; }
    const nx = dx / JOY_RADIUS, ny = dy / JOY_RADIUS;
    this.moveX = Math.abs(nx) < 0.08 ? 0 : nx;
    this.moveZ = Math.abs(ny) < 0.08 ? 0 : -ny;
    this.sprint = Math.hypot(nx, ny) >= SPRINT_RATIO;
    this.joyThumb.style.transform = `translate(calc(-50% + ${dx.toFixed(1)}px), calc(-50% + ${dy.toFixed(1)}px))`;
  }

  /** 触屏转视角：按住画面任意空白区域拖动 */
  _bindLook() {
    const canvas = this.followCam.dom;
    canvas.addEventListener('pointerdown', (e) => {
      if (e.pointerType !== 'touch') return;
      e.preventDefault();
      if (this._lookId !== null) return;
      this._lookId = e.pointerId;
      this._lookLast = { x: e.clientX, y: e.clientY };
    });
    canvas.addEventListener('pointermove', (e) => {
      if (e.pointerId !== this._lookId) return;
      e.preventDefault();
      const dx = e.clientX - this._lookLast.x;
      const dy = e.clientY - this._lookLast.y;
      this._lookLast = { x: e.clientX, y: e.clientY };
      // 与鼠标一致：右滑视野向右（yaw 减小），上滑抬升视角
      this.followCam.yaw -= dx * LOOK_SENS;
      this.followCam.pitch = Math.max(-1.08, Math.min(0.92, this.followCam.pitch - dy * LOOK_SENS));
    });
    const end = (e) => {
      if (e.pointerId !== this._lookId) return;
      this._lookId = null;
    };
    canvas.addEventListener('pointerup', end);
    canvas.addEventListener('pointercancel', end);
  }

  _preventGestures() {
    // 阻止双指缩放 / 下拉刷新 / 长按菜单
    document.addEventListener('gesturestart', (e) => e.preventDefault());
    document.addEventListener('dblclick', (e) => e.preventDefault());
    document.addEventListener('contextmenu', (e) => {
      if (e.pointerType !== 'mouse') e.preventDefault();
    });
    document.addEventListener('touchmove', (e) => {
      if (e.target.closest && e.target.closest('.overlay .modal')) return; // 说明文字可滚动
      e.preventDefault();
    }, { passive: false });
  }

  toggleFullscreen() {
    try {
      if (document.fullscreenElement) {
        document.exitFullscreen && document.exitFullscreen();
      } else {
        const p = document.documentElement.requestFullscreen && document.documentElement.requestFullscreen();
        if (p && typeof p.catch === 'function') p.catch(() => {});
      }
    } catch (e) { /* 不支持则忽略 */ }
  }

  /** 汇入 buildInput 的融合值 */
  blend(input) {
    if (!this.enabled) return input;
    input.moveX = Math.max(-1, Math.min(1, input.moveX + this.moveX));
    input.moveZ = Math.max(-1, Math.min(1, input.moveZ + this.moveZ));
    input.sprint = input.sprint || this.sprint;
    input.jumpHeld = input.jumpHeld || this.jumpHeld;
    input.swingHeld = input.swingHeld || this.swingHeld;
    return input;
  }
}
