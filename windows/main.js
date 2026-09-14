// main.js — the Electron main process: the Windows counterpart of AppDelegate
// in main.swift. It owns the transparent click-through overlay, the brain
// panel, the tray menu, and the permission-free environment senses.
//
// AppKit -> Electron/Win32 mapping:
//   NSPanel .borderless + ignoresMouseEvents -> BrowserWindow transparent,
//                                               frame:false, setIgnoreMouseEvents
//   NSStatusItem                             -> Tray
//   NSEvent.mouseLocation                    -> screen.getCursorScreenPoint()
//   CGEventSource idle                       -> powerMonitor.getSystemIdleTime()
//   CGWindowListCopyWindowInfo               -> win32.listWindows (see win32.js)
//   NSScreen.screens                         -> screen.getAllDisplays()

import { app, BrowserWindow, Tray, Menu, screen, ipcMain, powerMonitor, nativeImage }
  from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadBrainData } from './src/data.js';
import { circadianActivity, ThermalTempo } from './src/environment.js';
import { listWindows, pollMouseButtons, win32Available } from './src/win32.js';
import { startBrainDaemon } from './src/braind-bridge.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEBUG = !!process.env.DESKTOPFLY_DEBUG;

let overlay = null;
let brain = null;
let tray = null;
let desktop = null;          // union of every display, in DIP
let paused = false;
let brainVisible = true;
let mouseTimer = null;
let windowTimer = null;
let typingLevel = 0;
let prevCursor = null;
let mouseMovedAt = 0;
const thermal = new ThermalTempo();

let brainData = null;
let dataInfo = 'brain booting…';
let daemon = null;             // the external brain (braind.py)
let locomotorCircuit = null;   // spinal cord + leg motor circuit (body side)

// The overlay spans every display, so the fly can walk and fly from one
// monitor to the next the way it crosses any other part of the desktop.
// macOS pins the fly to one NSScreen and hops on a menu command; here the
// whole virtual desktop is one scene.
function virtualBounds() {
  const all = screen.getAllDisplays();
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const d of all) {
    x0 = Math.min(x0, d.bounds.x); y0 = Math.min(y0, d.bounds.y);
    x1 = Math.max(x1, d.bounds.x + d.bounds.width);
    y1 = Math.max(y1, d.bounds.y + d.bounds.height);
  }
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

// scene coordinates: origin at the center of the virtual desktop, +Y up
function toScene(x, y) {
  return {
    x: x - (desktop.x + desktop.width / 2),
    y: (desktop.y + desktop.height / 2) - y,
  };
}

// each display as a scene-space rect, so the fly never targets the dead
// corners of a non-rectangular multi-monitor layout
function screenRects() {
  return screen.getAllDisplays().map((d) => {
    const tl = toScene(d.bounds.x, d.bounds.y);
    const br = toScene(d.bounds.x + d.bounds.width, d.bounds.y + d.bounds.height);
    return { id: d.id, x0: tl.x, x1: br.x, y0: br.y, y1: tl.y };
  });
}

function createOverlay(b) {
  const isDarwin = process.platform === 'darwin';
  const win = new BrowserWindow({
    x: b.x,
    y: b.y,
    width: b.width,
    height: b.height,
    transparent: true,
    frame: false,
    // resizable/movable must stay true: Windows clamps a fixed-size window to
    // one monitor's work area, which would cut the overlay down to a single
    // display while the scene still believes it spans the whole desktop.
    // (enableLargerThanScreen is macOS-only and does not help here.)
    resizable: true,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    // focusable MUST stay true on Windows. A non-focusable window is treated
    // as non-interactive, and Chromium then stops scheduling
    // requestAnimationFrame for it: the renderer initialises, the logs look
    // perfect, and the desktop stays permanently empty. The overlay never
    // steals focus anyway — it passes the mouse straight through and is shown
    // with showInactive(), so nothing the user is doing is interrupted.
    focusable: true,
    // macOS: desktop-pet layer — do not force always-on-top so normal windows
    // can cover the fly. Windows keeps alwaysOnTop + screen-saver level.
    alwaysOnTop: !isDarwin,
    webPreferences: {
      preload: path.join(HERE, 'preload.mjs'),
      backgroundThrottling: false,
      sandbox: false,
    },
  });
  // Windows applies its own clamp at creation time; re-assert the full
  // virtual-desktop rect afterwards, then verify (see checkOverlayFit).
  win.setMinimumSize(1, 1);
  win.setBounds({ x: b.x, y: b.y, width: b.width, height: b.height });
  win.setIgnoreMouseEvents(true);                       // clicks pass through to the desktop
  if (isDarwin) {
    // Join Spaces but do not force visibleOnFullScreen — fullscreen apps
    // should be able to cover the pet (Electron has no true .desktopIcon).
    win.setVisibleOnAllWorkspaces(true);
  } else {
    win.setAlwaysOnTop(true, 'screen-saver');
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  }
  pipeConsole(win, 'overlay');
  win.loadFile(path.join(HERE, 'renderer', 'overlay.html'));
  return win;
}

function createBrain(d) {
  const W = 340, H = 300;
  const win = new BrowserWindow({
    x: d.workArea.x + d.workArea.width - W - 18,
    y: d.workArea.y + d.workArea.height - H - 18,
    width: W,
    height: H,
    title: 'Fly Brain — MaleCNS v1.0 (click = stimulate)',
    backgroundColor: '#080a10',
    skipTaskbar: true,
    alwaysOnTop: true,
    webPreferences: {
      preload: path.join(HERE, 'preload.mjs'),
      backgroundThrottling: false,
      sandbox: false,
    },
  });
  win.setMenu(null);
  win.on('close', (e) => {           // closing hides, like orderOut on the NSPanel
    if (!app.isQuitting) { e.preventDefault(); win.hide(); brainVisible = false; }
  });
  pipeConsole(win, 'brain');
  win.loadFile(path.join(HERE, 'renderer', 'brain.html'));
  return win;
}

// Renderer errors are invisible in a windowless tray app; surface them.
function pipeConsole(win, tag) {
  win.webContents.on('console-message', (_e, level, message, line, source) => {
    if (DEBUG || level >= 2) {
      process.stderr.write(`[${tag}] ${message} (${source}:${line})
`);
    }
  });
  win.webContents.on('did-fail-load', (_e, code, desc) => {
    process.stderr.write(`[${tag}] load failed: ${desc} (${code})
`);
  });
  win.webContents.on('render-process-gone', (_e, details) => {
    process.stderr.write(`[${tag}] renderer gone: ${details.reason}
`);
  });
}

function send(win, channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function buildTrayMenu() {
  return Menu.buildFromTemplate([
    { label: 'Desktop Fly', enabled: false },
    { label: dataInfo, enabled: false },
    { type: 'separator' },
    {
      label: paused ? 'Resume' : 'Pause',
      click: () => {
        paused = !paused;
        if (daemon) daemon.send({ cmd: 'pause', value: paused });
        send(overlay, 'cmd', { name: 'pause', value: paused });
        refreshTray();
      },
    },
    {
      label: 'Show/Hide Brain',
      click: () => {
        if (!brain) return;
        brainVisible = !brainVisible;
        if (brainVisible) brain.show(); else brain.hide();
      },
    },
    {
      // Optogenetic electrode: writes INTO neurons; the body still obeys
      // only their output. Nothing here commands the body directly.
      label: 'Stimulate Neurons',
      submenu: [
        ['Grooming — DNg11', 'groom'],
        ['Walk forward — DNp09', 'fwd'],
        ['Backward walk — MDN', 'mdn'],
        ['Escape takeoff — giant fiber DNp01', 'gf'],
        ['Raise wings — DNp02/04/11', 'escw'],
        ['Startle — sensory (tap)', 'sens'],
        ['Steer left — DNa left', 'dnaL'],
        ['Steer right — DNa right', 'dnaR'],
      ].map(([label, group]) => ({
        label,
        click: () => send(overlay, 'cmd', { name: 'stim', group }),
      })),
    },
    { type: 'separator' },
    { label: 'Quit', click: () => { app.isQuitting = true; app.quit(); } },
  ]);
}

function refreshTray() { if (tray) tray.setContextMenu(buildTrayMenu()); }

// A display was plugged in or unplugged: resize the overlay to the new
// virtual desktop and tell the scene about it.
function refitDesktop() {
  const want = virtualBounds();
  if (overlay && !overlay.isDestroyed()) {
    overlay.setBounds({ x: want.x, y: want.y, width: want.width, height: want.height });
  }
  publishGeometry();
  placeBrain();
  refreshTray();
}

// The window manager gets the final say on the overlay's rect, so the scene is
// always told the size the window actually has. Anything else and the fly
// walks into coordinates that are not on screen — it simply vanishes.
function publishGeometry() {
  if (!overlay || overlay.isDestroyed()) return;
  const b = overlay.getBounds();
  const want = virtualBounds();
  if (DEBUG && (b.width !== want.width || b.height !== want.height)) {
    process.stderr.write(`overlay clamped by Windows: wanted ${want.width}x${want.height}, `
      + `got ${b.width}x${b.height}
`);
  }
  desktop = b;
  send(overlay, 'retarget', { width: b.width, height: b.height, screens: screenRects() });
}

function placeBrain() {
  if (!brain || brain.isDestroyed()) return;
  const d = screen.getPrimaryDisplay();
  const [W, H] = brain.getSize();
  brain.setPosition(d.workArea.x + d.workArea.width - W - 18,
                    d.workArea.y + d.workArea.height - H - 18);
}

// ---- environment senses ----

// 30 Hz: cursor, taps, typing, circadian hour, idleness, thermal tempo
function pollAmbient() {
  const cursor = screen.getCursorScreenPoint();
  const scene = toScene(cursor.x, cursor.y);

  const now = Date.now();
  const moved = prevCursor && Math.hypot(cursor.x - prevCursor.x, cursor.y - prevCursor.y) > 1.5;
  if (moved) mouseMovedAt = now;
  prevCursor = cursor;

  const buttons = pollMouseButtons();
  if (buttons.left || buttons.right) {
    mouseMovedAt = now;
    // a global click = a tap on the fly's substrate -> sensory pathway
    send(overlay, 'tap', scene);
  }

  const idle = powerMonitor.getSystemIdleTime();   // seconds
  // typing = substrate vibration (when, never what). The system idle timer
  // says "someone touched an input device"; if the cursor did not move and no
  // button went down, that input was the keyboard.
  const typingNow = (idle < 1 && now - mouseMovedAt > 400) ? 1 : 0;
  typingLevel += (typingNow - typingLevel) * 0.15;

  const t = new Date();
  const h = t.getHours() + t.getMinutes() / 60;
  const sleepy = (idle > 600 && (h >= 22 || h < 6)) || idle > 1800;

  send(overlay, 'ambient', {
    mouse: scene,
    typing: typingLevel,
    sleepy,
    tempo: thermal.poll(),
    activity: circadianActivity(h),
  });
}

// ~1.4 Hz: window terrain and new-window looms
function pollWindows() {
  const W = desktop.width, H = desktop.height;
  const ledges = [];
  const newWindows = [];

  for (const w of listWindows(process.pid)) {
    // Win32 reports physical pixels; Electron's geometry is in DIP
    const tlp = screen.screenToDipPoint({ x: w.left, y: w.top });
    const brp = screen.screenToDipPoint({ x: w.right, y: w.bottom });
    const tl = toScene(tlp.x, tlp.y);
    const br = toScene(brp.x, brp.y);

    const topY = tl.y;
    const x0 = Math.max(tl.x, -W / 2 + 15);
    const x1 = Math.min(br.x, W / 2 - 15);
    if (topY < H / 2 - 8 && topY > -H / 2 + 8 && x1 - x0 > 100 && ledges.length < 12) {
      ledges.push({ y: topY, x0, x1, id: w.id });
    }
    newWindows.push({
      id: w.id,
      center: { x: (tl.x + br.x) / 2, y: (tl.y + br.y) / 2 },
      size: Math.max(br.x - tl.x, tl.y - br.y),
    });
  }
  if (DEBUG) {
    process.stderr.write(`terrain: ${newWindows.length} windows on display, `
      + `${ledges.length} walkable ledges`
      + (ledges.length ? ` [${ledges.map((l) => Math.round(l.y)).join(', ')}]` : '') + '\n');
  }
  send(overlay, 'terrain', { ledges, windows: newWindows });
}

// ---- app lifecycle ----

app.setAppUserModelId('com.desktopfly.windows');
// A transparent, always-on-top overlay does not need to steal focus.
app.commandLine.appendSwitch('disable-renderer-backgrounding');

app.whenReady().then(() => {
  brainData = loadBrainData();
  locomotorCircuit = brainData?.locomotor || null;
  if (brainData?.locomotor) {
    dataInfo = `MaleCNS ${brainData.locomotor.neurons.length}n cord · brain booting…`;
  }
  if (!win32Available()) {
    process.stderr.write('win32: running without window terrain (koffi unavailable)\n');
  }

  // wake the brain. The overlay and brain window start brainless and stand
  // still; they connect when the connectome finishes loading.
  daemon = startBrainDaemon();
  daemon.onReady((meta) => {
    dataInfo = `MaleCNS v1.0 · ${meta.n.toLocaleString()} neurons · full connectome`;
    if (brainData?.locomotor) {
      dataInfo += ` · cord ${brainData.locomotor.neurons.length}n`;
    }
    if (!brain) brain = createBrain(screen.getPrimaryDisplay());
    refreshTray();
    send(overlay, 'brain-meta', meta);
  });
  daemon.onTick((tick) => {
    send(overlay, 'brain-tick', tick);
    if (tick.spikes && tick.spikes.length && brain && brainVisible) {
      send(brain, 'spikes', tick.spikes.map(([neuron, gf]) => ({ neuron, isGF: !!gf })));
    }
  });

  desktop = virtualBounds();
  overlay = createOverlay(desktop);
  overlay.webContents.once('did-finish-load', publishGeometry);
  overlay.on('resize', publishGeometry);
  overlay.on('move', publishGeometry);

  tray = new Tray(nativeImage.createFromPath(path.join(HERE, 'assets', 'tray.png')));
  tray.setToolTip('Desktop Fly');
  refreshTray();

  mouseTimer = setInterval(pollAmbient, 1000 / 30);
  windowTimer = setInterval(pollWindows, 700);

  // a monitor came or went: the virtual desktop changed shape
  screen.on('display-removed', refitDesktop);
  screen.on('display-added', refitDesktop);
  screen.on('display-metrics-changed', refitDesktop);
});

ipcMain.handle('brain-data', () => ({
  locomotor: locomotorCircuit,
  remote: daemon?.state?.ready || null,
  circuit: brainData?.circuit || null,
}));
ipcMain.on('brain-input', (_e, inputs) => daemon?.send({ cmd: 'inputs', ...inputs }));
ipcMain.on('brain-stim', (_e, req) => daemon?.send(req));
ipcMain.on('spikes', () => { /* spikes now flow from the brain daemon */ });
ipcMain.on('stimulate', (_e, req) => {
  if (daemon) daemon.send({ cmd: 'stimIdx', idx: req.indices, amount: req.strength, ms: req.durationMs });
});

app.on('window-all-closed', () => { /* tray-only app: stay alive */ });
app.on('before-quit', () => {
  app.isQuitting = true;
  clearInterval(mouseTimer);
  clearInterval(windowTimer);
});
