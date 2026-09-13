// braind-bridge.js — the main-process half of the skull: owns the Python
// brain process and speaks JSON lines with it. The brain is a peer, not a
// plugin: this file carries spikes out and senses in, and invents nothing.

import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import os from 'node:os';
import path from 'node:path';

const HOME = os.homedir();
const DEFAULT_PYTHON = path.join(HOME, 'Projects/fly-brain/.venv/bin/python');
const DEFAULT_BRAIND = path.join(HOME, 'Projects/fly-brain/braind.py');

export function startBrainDaemon(overrides = {}) {
  const pythonBin = overrides.pythonBin || process.env.DESKTOPFLY_PYTHON || DEFAULT_PYTHON;
  const script = overrides.braind || process.env.DESKTOPFLY_BRAIND || DEFAULT_BRAIND;

  const proc = spawn(pythonBin, [script], {
    env: { ...process.env, NUMBA_NUM_THREADS: '4', FLY_DEVICE: 'cpu', PYTHONUNBUFFERED: '1' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const state = {
    proc,
    ready: null,            // meta message from the brain, null until it boots
    exited: false,
    stderr: '',
  };

  const readyWaiters = [];
  const tickListeners = [];

  const onLine = (line) => {
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    if (msg.t === 'ready') {
      state.ready = msg;
      for (const fn of readyWaiters.splice(0)) fn(msg);
    } else if (msg.t === 'tick') {
      for (const fn of tickListeners) fn(msg);
    }
  };
  createInterface({ input: proc.stdout }).on('line', onLine);
  createInterface({ input: proc.stderr }).on('line', (line) => {
    state.stderr = (state.stderr + line).slice(-4000);
    if (process.env.DESKTOPFLY_DEBUG) process.stderr.write(`[braind] ${line}\n`);
  });
  proc.on('exit', (code) => { state.exited = true; state.exitCode = code; });

  return {
    state,
    onReady(fn) {
      if (state.ready) fn(state.ready);
      else readyWaiters.push(fn);
    },
    onTick(fn) { tickListeners.push(fn); },
    send(obj) {
      if (!state.exited && proc.stdin.writable) proc.stdin.write(JSON.stringify(obj) + '\n');
    },
  };
}
