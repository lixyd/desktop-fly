// brain.js — Fly Brain v2: the complete MaleCNS connectome as a glowing
// constellation. Custom shader point cloud (soft round sprites, depth
// attenuation, energy control so 166k overlapping points never blow out to
// white), real synapse wiring of the escape/steering circuit drawn as faint
// colored filaments (excitatory cyan, inhibitory rose), a halo that breathes
// with network activity, and click-to-stimulate.
//
// The sim lives in braind.py; spikes arrive over IPC and stimulation
// requests go back the same way.

import * as THREE from '../node_modules/three/build/three.module.js';

const api = window.flyAPI;
const labelEl = document.getElementById('label');

// a small stats readout, created here so brain.html stays untouched
const statsEl = document.createElement('div');
statsEl.id = 'stats';
document.body.appendChild(statsEl);

// ---- palettes -------------------------------------------------------------
// superclass palette — muted jewel tones that keep their hue under additive
// blending (the old flat palette saturated to white in dense regions)
const CLASS_COLORS = [
  [0.16, 0.30, 0.52],   // optic — steel blue
  [0.62, 0.46, 0.20],   // central — amber
  [0.10, 0.52, 0.46],   // sensory — teal
  [0.10, 0.62, 0.78],   // visual_projection — cyan
  [0.50, 0.30, 0.72],   // visual_centrifugal — violet
  [0.85, 0.42, 0.12],   // descending — orange
  [0.24, 0.62, 0.24],   // ascending — green
  [0.78, 0.20, 0.22],   // motor — crimson
  [0.68, 0.30, 0.55],   // endocrine — orchid
];
const CLASS_NAMES = ['optic', 'central', 'sensory', 'visual projection',
  'visual centrifugal', 'descending', 'ascending', 'motor', 'endocrine'];

const ROLE_COLORS = {
  lc4: [0.20, 0.95, 1.0], lplc2: [0.20, 0.95, 1.0],
  dna01: [1.0, 0.60, 0.12], dna02: [1.0, 0.60, 0.12],
  mdn: [1.0, 0.25, 0.85],
  dnp09: [0.30, 1.0, 0.40],
  dng11: [0.80, 0.60, 1.0],
  escw: [1.0, 0.40, 0.30],
  gf: [1.0, 0.92, 0.45],
};

// ---- base64 helpers -------------------------------------------------------
function b64ToUint8(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function b64ToFloat32(b64) {
  return new Float32Array(b64ToUint8(b64).buffer);
}

// ---- renderer / scene -----------------------------------------------------
const scene = new THREE.Scene();

const group = new THREE.Group();
group.rotation.x = -0.15;
scene.add(group);

const camera = new THREE.PerspectiveCamera(46, window.innerWidth / window.innerHeight, 1, 300);
camera.position.set(0, 0.6, 29);

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(window.devicePixelRatio);
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.85;
renderer.setClearColor(0x05070d, 1);
document.body.appendChild(renderer.domElement);

// post-processing: the additive accumulation of ~140k overlapping sprites
// would hard-clip to white in dense regions; a float render target plus ACES
// tone mapping lets the core roll off into a bright hue instead, and the
// bloom pass turns bright circuit neurons into real glow.
import { EffectComposer } from '../node_modules/three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from '../node_modules/three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from '../node_modules/three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from '../node_modules/three/examples/jsm/postprocessing/OutputPass.js';

let composer = null, bloomPass = null;
try {
  composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  bloomPass = new UnrealBloomPass(
    new THREE.Vector2(window.innerWidth, window.innerHeight), 0.25, 0.55, 0.78);
  composer.addPass(bloomPass);
  composer.addPass(new OutputPass());
  composer.setSize(window.innerWidth, window.innerHeight);
} catch (err) {
  console.warn('post-processing unavailable, rendering directly:', err);
  composer = null;
}

// point-size scale: world units -> pixels at the current fov/height
function pointScale() {
  return renderer.domElement.height / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)));
}

// ---- shader point cloud ---------------------------------------------------
// soft round sprites with per-point size/color; energy and opacity are
// uniforms so the whole cloud can breathe with network activity
function makeCloudMaterial(energy, opacity) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uScale: { value: pointScale() },
      uEnergy: { value: energy },
      uOpacity: { value: opacity },
    },
    vertexShader: `
      attribute float aSize;
      varying vec3 vColor;
      uniform float uScale;
      void main() {
        vColor = color;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = aSize * uScale / -mv.z;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `
      varying vec3 vColor;
      uniform float uEnergy;
      uniform float uOpacity;
      void main() {
        float d = length(gl_PointCoord - 0.5) * 2.0;
        float core = smoothstep(1.0, 0.0, d);
        float alpha = pow(core, 1.7);
        gl_FragColor = vec4(vColor * uEnergy, alpha * uOpacity);
      }`,
    vertexColors: true,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
}

const cloudMaterials = [];

function addCloud(positions, colors, sizes, energy, opacity) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  g.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
  const m = makeCloudMaterial(energy, opacity);
  m.userData.baseEnergy = energy;
  cloudMaterials.push(m);
  const pts = new THREE.Points(g, m);
  pts.frustumCulled = false;
  group.add(pts);
  return pts;
}

function cloudMaterialEnergy(scale) {
  for (const m of cloudMaterials) {
    m.uniforms.uEnergy.value = m.userData.baseEnergy * scale;
  }
}

// ---- glow sprite texture (flashes / markers / halo) -----------------------
function makeGlowTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const ctx = c.getContext('2d');
  const grad = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.25, 'rgba(255,255,255,0.55)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
}
const glowTex = makeGlowTexture();

// ---- state ----------------------------------------------------------------
let neurons = null;        // { n, roles, classes, positions }
const flashPool = [];
const flashState = [];
let flashNext = 0;
let stimRing = null;
let stimRingT = 0;
let halo = null;
let idleSince = 0;
let hovering = false;
let dragging = false;
let dragMoved = 0;
let dragX = 0, dragY = 0;
let labelTimer = null;

// activity meter: spikes seen in the last second (EMA), drives halo + energy
let spikeRate = 0;
let spikeCountWindow = 0;

function makeFlashSprite(color, scale) {
  const m = new THREE.SpriteMaterial({
    map: glowTex, color: new THREE.Color().setRGB(color[0], color[1], color[2]),
    blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0,
  });
  const s = new THREE.Sprite(m);
  s.scale.set(scale, scale, 1);
  s.visible = false;
  group.add(s);
  return s;
}

// ---- build ----------------------------------------------------------------
function build(remote, circuit) {
  const pos = b64ToFloat32(remote.pos_b64);
  const cls = b64ToUint8(remote.class_b64);
  const role = b64ToUint8(remote.role_b64);
  const roleNames = remote.role_names;
  const n = remote.n;

  // 1. the whole brain: one soft sprite per located neuron
  const cpos = new Float32Array(n * 3);
  const ccol = new Float32Array(n * 3);
  const csiz = new Float32Array(n);
  let k = 0;
  for (let i = 0; i < n; i++) {
    const x = pos[3 * i], y = pos[3 * i + 1], z = pos[3 * i + 2];
    if (y <= -4000) continue;                       // unlocated soma
    cpos[3 * k] = x; cpos[3 * k + 1] = y; cpos[3 * k + 2] = z;
    const c = CLASS_COLORS[cls[i]] || [0.3, 0.3, 0.3];
    const v = 0.75 + 0.5 * Math.random();           // per-neuron brightness
    ccol[3 * k] = c[0] * v; ccol[3 * k + 1] = c[1] * v; ccol[3 * k + 2] = c[2] * v;
    csiz[k] = 0.085 + 0.05 * Math.random();
    k++;
  }
  addCloud(cpos.subarray(0, 3 * k), ccol.subarray(0, 3 * k), csiz.subarray(0, k), 0.30, 0.8);

  // 2. command neurons: fewer, brighter, bigger
  const rpos = new Float32Array(n * 3);
  const rcol = new Float32Array(n * 3);
  const rsiz = new Float32Array(n);
  let r = 0;
  for (let i = 0; i < n; i++) {
    const rn = roleNames[role[i]] || 'other';
    if (rn === 'other') continue;
    if (pos[3 * i + 1] <= -4000) continue;
    rpos[3 * r] = pos[3 * i]; rpos[3 * r + 1] = pos[3 * i + 1]; rpos[3 * r + 2] = pos[3 * i + 2];
    const c = ROLE_COLORS[rn] || [0.6, 0.6, 0.65];
    rcol[3 * r] = c[0]; rcol[3 * r + 1] = c[1]; rcol[3 * r + 2] = c[2];
    rsiz[r] = rn === 'gf' ? 0.5 : 0.30;
    r++;
  }
  addCloud(rpos.subarray(0, 3 * r), rcol.subarray(0, 3 * r), rsiz.subarray(0, r), 0.55, 0.9);

  // 3. real wiring of the escape/steering circuit (668 n / ~19k synapses),
  //    drawn at the circuit's own soma positions
  if (circuit && circuit.neurons && circuit.edges) {
    const cn = circuit.neurons.length;
    const wpos = new Float32Array(cn * 3);
    for (let i = 0; i < cn; i++) {
      const p = circuit.neurons[i].pos || [0, 0, 0];
      wpos[3 * i] = p[0]; wpos[3 * i + 1] = p[1]; wpos[3 * i + 2] = p[2];
    }
    const lw = circuit.edges.length;
    const lpos = new Float32Array(lw * 6);
    const lcol = new Float32Array(lw * 6);
    let wmax = 1;
    for (const e of circuit.edges) wmax = Math.max(wmax, Math.abs(e[2]));
    for (let e = 0; e < lw; e++) {
      const [pre, post, w] = circuit.edges[e];
      for (let half = 0; half < 2; half++) {
        const src = half === 0 ? pre : post;
        lpos.set([wpos[3 * src], wpos[3 * src + 1], wpos[3 * src + 2]], (e * 2 + half) * 3);
      }
      const t = Math.pow(Math.abs(w) / wmax, 0.35);         // synapse count -> brightness
      const inh = w < 0;
      const c = inh ? [0.85, 0.22, 0.38] : [0.20, 0.75, 0.95];
      const b = 0.015 + 0.09 * t;
      lcol.set([c[0] * b, c[1] * b, c[2] * b], (e * 2) * 3);
      lcol.set([c[0] * b, c[1] * b, c[2] * b], (e * 2 + 1) * 3);
    }
    const lg = new THREE.BufferGeometry();
    lg.setAttribute('position', new THREE.BufferAttribute(lpos, 3));
    lg.setAttribute('color', new THREE.BufferAttribute(lcol, 3));
    const lm = new THREE.LineBasicMaterial({
      vertexColors: true, transparent: true, opacity: 0.30,
      blending: THREE.AdditiveBlending, depthWrite: false,
    });
    const lines = new THREE.LineSegments(lg, lm);
    lines.frustumCulled = false;
    group.add(lines);

    // circuit somas as tiny bright beads
    const bpos = new Float32Array(cn * 3);
    const bcol = new Float32Array(cn * 3);
    const bsiz = new Float32Array(cn);
    for (let i = 0; i < cn; i++) {
      bpos.set([wpos[3 * i], wpos[3 * i + 1], wpos[3 * i + 2]], 3 * i);
      const crole = circuit.neurons[i].role;
      const c = ROLE_COLORS[crole] || [0.55, 0.60, 0.70];
      bcol.set(c, 3 * i);
      bsiz[i] = crole === 'gf' ? 0.5 : 0.16;
    }
    addCloud(bpos, bcol, bsiz, 0.55, 0.85);
  }

  // 4. giant fiber markers: two golden embers
  for (let i = 0; i < n; i++) {
    if ((roleNames[role[i]] || '') !== 'gf') continue;
    if (pos[3 * i + 1] <= -4000) continue;
    const s = makeFlashSprite([1.0, 0.85, 0.30], 1.6);
    s.material.opacity = 0.30;
    s.position.set(pos[3 * i], pos[3 * i + 1], pos[3 * i + 2]);
    s.visible = true;
  }

  // 5. activity halo behind the brain — breathes with the population
  halo = makeFlashSprite([0.25, 0.45, 0.85], 46);
  halo.material.opacity = 0.05;
  halo.position.set(0, 0, -14);
  halo.visible = true;

  // 6. spike flash pool
  for (let i = 0; i < 64; i++) {
    const s = makeFlashSprite([0.65, 0.90, 1.0], 0.9);
    flashPool.push(s);
    flashState.push({ ttl: 0, dur: 1, peak: 0.9 });
  }

  // reusable stimulation ring
  stimRing = makeFlashSprite([1.0, 0.9, 0.5], 5.5);
  stimRing.material.opacity = 0;

  neurons = { n, roles: Array.from(role, (c) => roleNames[c]),
              classes: Array.from(cls, (c) => c), positions: pos };
  updateStats();
}

// ---- spikes / flashes -----------------------------------------------------
function flash(neuron, isGF) {
  if (!neurons || neuron >= neurons.n || !flashPool.length) return;
  const p = neurons.positions;
  if (p[3 * neuron + 1] <= -4000) return;
  const idx = flashNext;
  flashNext = (flashNext + 1) % flashPool.length;
  const node = flashPool[idx];
  node.position.set(p[3 * neuron], p[3 * neuron + 1], p[3 * neuron + 2]);
  const color = isGF ? [1.0, 0.90, 0.35] : [0.65, 0.90, 1.0];
  node.material.color.setRGB(color[0], color[1], color[2]);
  node.scale.set(isGF ? 3.4 : 0.9, isGF ? 3.4 : 0.9, 1);
  node.visible = true;
  const dur = isGF ? 0.7 : 0.38;
  node.material.opacity = isGF ? 0.9 : 0.45;
  flashState[idx] = { ttl: dur, dur, peak: node.material.opacity };
}

function flashRing(x, y, z) {
  stimRing.position.set(x, y, z);
  stimRing.visible = true;
  stimRing.scale.set(1.6, 1.6, 1);
  stimRing.material.opacity = 0.9;
  stimRingT = 0.55;
}

function showLabel(text) {
  labelEl.textContent = text;
  labelEl.classList.add('on');
  clearTimeout(labelTimer);
  labelTimer = setTimeout(() => labelEl.classList.remove('on'), 2200);
}

function regionName(picked) {
  const counts = {};
  for (const i of picked) counts[neurons.roles[i]] = (counts[neurons.roles[i]] || 0) + 1;
  let major = picked.length ? neurons.roles[picked[0]] : 'other';
  let best = -1;
  for (const [role, c] of Object.entries(counts)) if (c > best) { best = c; major = role; }
  const sideSuffix = (role) => {
    const l = picked.filter((i) => neurons.roles[i] === role && neurons.positions[3 * i] < 0).length;
    const r = picked.filter((i) => neurons.roles[i] === role).length - l;
    return l === r ? '' : (l > r ? ' · left' : ' · right');
  };
  switch (major) {
    case 'lc4': case 'lplc2': return `⚡ Looming detectors (LC4/LPLC2)${sideSuffix(major)}`;
    case 'gf': return '⚡ Giant Fiber (DNp01) — escape!';
    case 'dna01': case 'dna02': return `⚡ Steering neurons (DNa01/02)${sideSuffix(major)}`;
    case 'dnp09': return '⚡ Walking command (DNp09)';
    case 'dng11': return '⚡ Grooming command (DNg11)';
    case 'escw': return '⚡ Escape-wing DNs (DNp02/04/11)';
    case 'mdn': return '⚡ Moonwalker neurons (MDN)';
    default: {
      const c = CLASS_NAMES[neurons.classes[picked[0]]];
      return `⚡ ${c || 'central'} neurons`;
    }
  }
}

// ---- interaction ----------------------------------------------------------
const raycaster = new THREE.Raycaster();

function handleClick(ev) {
  if (!neurons) return;
  const rect = renderer.domElement.getBoundingClientRect();
  const ndc = new THREE.Vector2(
    ((ev.clientX - rect.left) / rect.width) * 2 - 1,
    -((ev.clientY - rect.top) / rect.height) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);

  // the click ray, in the (rotating) brain group's own frame
  group.updateMatrixWorld();
  const inv = new THREE.Matrix4().copy(group.matrixWorld).invert();
  const a = raycaster.ray.origin.clone().applyMatrix4(inv);
  const b = raycaster.ray.origin.clone()
    .add(raycaster.ray.direction.clone().multiplyScalar(100)).applyMatrix4(inv);
  const d = b.sub(a).normalize();

  // nearest located neuron to the click ray
  const p = neurons.positions;
  let best = -1, bestPerp = Infinity;
  const ap = new THREE.Vector3();
  for (let i = 0; i < neurons.n; i++) {
    if (p[3 * i + 1] <= -4000) continue;
    ap.set(p[3 * i] - a.x, p[3 * i + 1] - a.y, p[3 * i + 2] - a.z);
    const along = ap.dot(d);
    const perp = Math.hypot(ap.x - along * d.x, ap.y - along * d.y, ap.z - along * d.z);
    if (perp < bestPerp) { bestPerp = perp; best = i; }
  }
  if (best < 0) return;
  const ax = p[3 * best], ay = p[3 * best + 1], az = p[3 * best + 2];
  const dist2 = (i) => (p[3 * i] - ax) ** 2 + (p[3 * i + 1] - ay) ** 2 + (p[3 * i + 2] - az) ** 2;

  let picked = [];
  for (let i = 0; i < neurons.n; i++) {
    if (p[3 * i + 1] <= -4000) continue;
    if (dist2(i) < 2.2 * 2.2) picked.push(i);
  }
  if (picked.length < 4) {
    picked = Array.from({ length: neurons.n }, (_, i) => i)
      .filter((i) => p[3 * i + 1] > -4000)
      .sort((x, y) => dist2(x) - dist2(y)).slice(0, 6);
  } else if (picked.length > 60) {
    picked = picked.sort((x, y) => dist2(x) - dist2(y)).slice(0, 60);
  }

  api.stimulate({ indices: picked, strength: 0.25, durationMs: 400 });
  for (const i of picked.slice(0, 16)) flash(i, false);
  flashRing(ax, ay, az);
  showLabel(regionName(picked));
}

const canvas = renderer.domElement;
canvas.addEventListener('pointerdown', (ev) => {
  dragging = true; dragMoved = 0;
  dragX = ev.clientX; dragY = ev.clientY;
  idleSince = 0;
  hovering = true;
  canvas.setPointerCapture(ev.pointerId);
});
canvas.addEventListener('pointermove', (ev) => {
  hovering = true;
  idleSince = 0;
  if (!dragging) return;
  const dx = ev.clientX - dragX, dy = ev.clientY - dragY;
  dragX = ev.clientX; dragY = ev.clientY;
  dragMoved += Math.abs(dx) + Math.abs(dy);
  group.rotation.y += dx * 0.008;
  group.rotation.x = Math.max(-1.2, Math.min(1.2, group.rotation.x + dy * 0.008));
});
canvas.addEventListener('pointerup', (ev) => {
  if (dragging && dragMoved < 5) handleClick(ev);   // a press that stayed put
  dragging = false;
  idleSince = 0;
  if (canvas.hasPointerCapture(ev.pointerId)) canvas.releasePointerCapture(ev.pointerId);
});
canvas.addEventListener('pointerenter', () => { hovering = true; idleSince = 0; });
canvas.addEventListener('pointerover', () => { hovering = true; idleSince = 0; });
canvas.addEventListener('pointerleave', () => { hovering = false; dragging = false; });

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
  for (const m of cloudMaterials) m.uniforms.uScale.value = pointScale();
  if (composer) composer.setSize(window.innerWidth, window.innerHeight);
});

api.onSpikes((list) => {
  spikeCountWindow += list.length;
  for (const e of list) flash(e.neuron, e.isGF);
});

// ---- stats readout --------------------------------------------------------
function updateStats() {
  if (!neurons) return;
  statsEl.textContent = `${neurons.n.toLocaleString()} neurons · 25.6M synapses`
    + ` · ${spikeRate.toFixed(0)} spikes/s`;
}

setInterval(() => {
  spikeRate += (spikeCountWindow - spikeRate) * 0.4;
  spikeCountWindow = 0;
  updateStats();
}, 1000);

// ---- frame loop -----------------------------------------------------------
let last = null;
function frame(tMs) {
  requestAnimationFrame(frame);
  const t = tMs / 1000;
  if (last === null) { last = t; return; }
  const dt = Math.min(0.05, t - last);
  last = t;

  // slow rotation about the vertical axis; parked while the pointer is busy
  idleSince += dt;
  if (!dragging && (!hovering || idleSince > 4) && idleSince > 2) {
    group.rotation.y += (0.35 / 6) * dt;
  }

  // the brain breathes: halo + cloud energy follow recent spike activity
  const arousal = Math.min(1, spikeRate / 60);
  if (halo) {
    const beat = 0.05 + 0.22 * arousal;
    halo.material.opacity += (beat - halo.material.opacity) * Math.min(1, dt * 3);
    const hs = 46 * (1 + 0.04 * Math.sin(t * 2.2));
    halo.scale.set(hs, hs, 1);
  }
  cloudMaterialEnergy(1 + 0.18 * arousal);

  for (let i = 0; i < flashPool.length; i++) {
    const st = flashState[i];
    if (st.ttl <= 0) continue;
    st.ttl -= dt;
    if (st.ttl <= 0) { flashPool[i].visible = false; continue; }
    flashPool[i].material.opacity = st.peak * (st.ttl / st.dur);
  }
  if (stimRingT > 0) {
    stimRingT -= dt;
    const k = Math.max(0, stimRingT / 0.55);
    const s = 1.6 + 3.2 * (1 - k);
    stimRing.scale.set(s, s, 1);
    stimRing.material.opacity = k;
    if (stimRingT <= 0) stimRing.visible = false;
  }

  if (composer) composer.render();
  else renderer.render(scene, camera);
}

(async () => {
  const data = await api.getBrainData();
  if (data && data.remote) {
    build(data.remote, data.circuit);
    requestAnimationFrame(frame);
  } else {
    // the brain boots slower than the window; build when the connectome lands
    api.onBrainMeta((meta) => {
      if (neurons) return;
      build(meta, data ? data.circuit : null);
      requestAnimationFrame(frame);
    });
    showLabel('waiting for the connectome…');
  }
})();
