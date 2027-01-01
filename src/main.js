import * as THREE from 'three';
import './style.css';
import { City } from './city.js';
import { Hero } from './character.js';
import { PlayerController } from './physics.js';
import { FollowCamera } from './camera.js';
import { ChallengeManager } from './challenges.js';
import { HUD } from './hud.js';
import { Effects } from './effects.js';

const canvas = document.getElementById('scene');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.18;
renderer.outputColorSpace = THREE.SRGBColorSpace;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(68, window.innerWidth / window.innerHeight, 0.12, 1400);

const city = new City(scene);
const hero = new Hero(scene);
const followCam = new FollowCamera(camera, city, canvas);

let hud;
let challenges;

const TRICKS = {
  wallrun: ['贴墙飞奔', 15],
  walljump: ['蹬墙跳', 10],
  mantle: ['翻越登顶', 15],
  cornerLaunch: ['墙角弹射', 20],
  zipEnd: ['蛛网弹射', 15],
  dive: ['极限俯冲', 15],
  diveConvert: ['俯冲动量转化', 20],
  hardLanding: ['极限落地', 25],
};

function onPlayerEvent(type, data) {
  if (challenges) challenges.onEvent(type, data);
  if (!hud) return;
  hud.sound(type);
  const now = performance.now();
  const trick = TRICKS[type];
  if (trick && (!onPlayerEvent._lastTrick || now - onPlayerEvent._lastTrick > 900)) {
    onPlayerEvent._lastTrick = now;
    challenges.hooks.addScore(trick[1]);
    hud.toast(`${trick[0]}  +${trick[1]}`, '');
  }
  if (type === 'land') {
    followCam.addShake(Math.min(0.5, (data.impact || 0) / 45));
    effects.triggerLand();
    if (data.impact > 16) hud.toast('稳稳落地', '');
  } else if (type === 'jump' && data.coyote) {
    hud.toast('土狼跳  +10', 'gold');
    challenges.hooks.addScore(10);
  } else if (type === 'walljump' && data.chain) {
    hud.toast('双墙连跳  +15', 'gold');
    challenges.hooks.addScore(15);
  } else if (type === 'swingStart' && data.chain) {
    hud.toast('完美衔接摆荡！  +25', 'gold');
    challenges.hooks.addScore(25);
  } else if (type === 'swingRelease' && data.perfect) {
    hud.sound('perfectRelease');
    hud.toast('完美跃离  +30', 'gold');
    challenges.hooks.addScore(30);
  } else if (type === 'swingRelease' && data.speed > 35) {
    if (!onPlayerEvent._lastFast || now - onPlayerEvent._lastFast > 1200) {
      onPlayerEvent._lastFast = now;
      hud.toast('高速跃离  +20', 'gold');
      challenges.hooks.addScore(20);
    }
  } else if (type === 'noAnchor') {
    if (!onPlayerEvent._lastNoAnchor || now - onPlayerEvent._lastNoAnchor > 1500) {
      onPlayerEvent._lastNoAnchor = now;
      hud.toast('附近没有可用锚点，靠近高楼或抬头瞄准', 'red');
    }
  }
}

const player = new PlayerController(city, hero, onPlayerEvent);

challenges = new ChallengeManager(city, scene, {
  toast: (t, k) => hud && hud.toast(t, k),
  flash: () => hud && hud.flash(),
  sound: (t) => hud && hud.sound(t),
  addScore: (n) => { challenges.score += n; },
});

hud = new HUD(city, challenges);
const effects = new Effects(scene);

// ---------- 输入 ----------
const keys = new Set();
const edges = {
  jumpPressed: false, swingPressed: false, swingReleased: false,
  attachPressed: false, detachPressed: false, resetPressed: false,
  zipPressed: false, restartPressed: false, debugPressed: false,
};
let swingHeld = false;
let playing = false;
let paused = false;

const startOverlay = document.getElementById('startOverlay');
const pauseOverlay = document.getElementById('pauseOverlay');

function requestLock() {
  try {
    const p = canvas.requestPointerLock && canvas.requestPointerLock();
    if (p && typeof p.catch === 'function') p.catch(() => {});
  } catch (e) { /* 无头或受限环境忽略 */ }
}

function startGame() {
  playing = true;
  paused = false;
  startOverlay.classList.add('hidden');
  pauseOverlay.classList.add('hidden');
  hud.show();
  hud.unlockAudio();
  requestLock();
}

function pauseGame() {
  if (!playing || paused) return;
  paused = true;
  swingHeld = false;
  pauseOverlay.classList.remove('hidden');
}

function resumeGame() {
  paused = false;
  pauseOverlay.classList.add('hidden');
  hud.unlockAudio();
  requestLock();
}

document.getElementById('startBtn').addEventListener('click', startGame);
document.getElementById('resumeBtn').addEventListener('click', resumeGame);
canvas.addEventListener('contextmenu', e => e.preventDefault());
canvas.addEventListener('mousedown', e => {
  if (!playing || paused) return;
  if (e.button === 2) {
    swingHeld = true;
    edges.swingPressed = true;
    e.preventDefault();
  } else if (e.button === 0 && document.pointerLockElement !== canvas) {
    requestLock();
  }
});
window.addEventListener('mouseup', e => {
  if (e.button === 2 && swingHeld) {
    swingHeld = false;
    edges.swingReleased = true;
  }
});

followCam.attachInput({
  onLockChange: (locked) => {
    if (!locked && playing && !paused) pauseGame();
  },
});

window.addEventListener('keydown', (e) => {
  const code = e.code;
  if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(code)) e.preventDefault();
  if (code === 'Escape') {
    if (playing && !paused) pauseGame();
    else if (paused) resumeGame();
    return;
  }
  if (!playing || paused) return;
  if (!keys.has(code)) {
    if (code === 'Space') edges.jumpPressed = true;
    if (code === 'KeyQ') { swingHeld = true; edges.swingPressed = true; }
    if (code === 'KeyE') edges.attachPressed = true;
    if (code === 'KeyC') edges.detachPressed = true;
    if (code === 'KeyR') edges.resetPressed = true;
    if (code === 'KeyF') edges.zipPressed = true;
    if (code === 'KeyT') edges.restartPressed = true;
    if (code === 'KeyP') edges.debugPressed = true;
  }
  keys.add(code);
});

window.addEventListener('keyup', (e) => {
  keys.delete(e.code);
  if (e.code === 'KeyQ' && swingHeld) {
    swingHeld = false;
    edges.swingReleased = true;
  }
});

window.addEventListener('blur', () => { keys.clear(); swingHeld = false; });
window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

function buildInput() {
  const moveZ = (keys.has('KeyW') ? 1 : 0) - (keys.has('KeyS') ? 1 : 0);
  const moveX = (keys.has('KeyD') ? 1 : 0) - (keys.has('KeyA') ? 1 : 0);
  const input = {
    moveX, moveZ,
    sprint: keys.has('ShiftLeft') || keys.has('ShiftRight'),
    jumpHeld: keys.has('Space'),
    swingHeld,
    cameraYaw: followCam.yaw,
    cameraForward3D: followCam.getForward(),
    turnX: (keys.has('ArrowRight') ? 1 : 0) - (keys.has('ArrowLeft') ? 1 : 0),
    turnY: (keys.has('ArrowUp') ? 1 : 0) - (keys.has('ArrowDown') ? 1 : 0),
    ...edges,
  };
  return input;
}

function clearEdges() {
  for (const k of Object.keys(edges)) edges[k] = false;
}

// ---------- 主循环 ----------
let lastTime = performance.now();
let elapsed = 0;
let lastCombo = 0;

function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
  lastTime = now;

  if (playing && !paused && !window.__game.freeze) {
    elapsed += dt;
    const input = buildInput();
    if (input.resetPressed) {
      player.resetToStart();
      hud.toast('已回到起始屋顶', '');
    }
    if (input.restartPressed) challenges.restart();
    if (input.debugPressed) hud.togglePhysicsPanel();
    player.update(dt, input);
    followCam.update(dt, player, input);

    hero.root.position.copy(player.pos);
    hero.update({
      dt,
      state: player.state === 'zip' ? 'swing' : player.state,
      speed: player.speed,
      velocity: player.vel,
      forward: player.facing,
      wallNormal: player.wall ? player.wall.normal : null,
      wallTangent: player.wallTangent,
      anchor: player.swing ? player.swing.anchor : (player.zip ? player.zip.target : null),
    });

    city.updateTraffic(dt);
    challenges.update(dt, player, elapsed);
    effects.update(dt, player);
    hud.update(dt, player, followCam, camera);
    hud.updatePhysicsPanel(dt, player);

    if (player.combo >= 4 && player.combo !== lastCombo) {
      challenges.score += 10;
      hud.toast(`流畅连段 ×${player.combo}  +10`, 'gold');
    }
    lastCombo = player.combo;
    clearEdges();
  } else {
    // 开始/暂停界面下持续缓慢环绕展示城市
    followCam.yaw += dt * 0.06;
    hero.root.position.copy(player.pos);
    hero.update({ dt, state: 'ground', speed: 0, velocity: new THREE.Vector3(), forward: player.facing });
    followCam.update(dt, player, { turnX: 0, turnY: 0 });
  }
  renderer.render(scene, camera);
}
requestAnimationFrame(frame);

// 便于自动化验收与调试
window.__game = { city, hero, player, followCam, challenges, hud, effects, camera, renderer, startGame, pauseGame, resumeGame };
