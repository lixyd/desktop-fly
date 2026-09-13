// remotebrain.js — the renderer-side face of the external brain.
//
// The complete MaleCNS connectome (166,700 neurons) lives in a Python
// process (braind.py); this class is just its nerve bundle. It carries
// senses in (loom, air puff, gait rhythm, optogenetic stimulation) and
// neural activity out (descending-neuron rates, giant-fiber spikes),
// and drives the local LocomotorSim — the spinal cord and leg mechanics
// that translate descending commands into joint torques.
//
// This class invents no behavior. If rates are quiet, the body stands.

import { LocomotorSim } from './locomotor.js';

const TICK_MS = 20;              // braind steps at 50 Hz

export class RemoteBrain {
  constructor(locomotorCircuit, spikeBus, api) {
    this.api = api;
    this.spikeBus = spikeBus;
    this.locomotor = locomotorCircuit ? new LocomotorSim(locomotorCircuit) : null;
    this.n = 0;

    // sensory inputs (written by the coordinator each tick)
    this.loomL = 0; this.loomR = 0;
    this.airPuff = 0;
    this.gaitDrive = 0; this.gaitPhase = 0;
    this.activityScale = 1; this.sensoryGate = 1;
    this.legFeedback = [];

    // neural outputs (written by incoming brain ticks)
    this.rateLoom = 0; this.rateDNaL = 0; this.rateDNaR = 0;
    this.rateMDN = 0; this.rateFwd = 0; this.rateGroom = 0;
    this.rateEscW = 0; this.ratePop = 0;
    this.gfLatch = false;
    this.alive = false;

    this._msSinceInput = 0;
  }

  // called by the main process for every brain tick (50 Hz)
  onTick(tick) {
    this.alive = true;
    this.n = tick.n || this.n;
    this.rateLoom = tick.loom;
    // combined steering rate per side: DNa01 + DNa02
    this.rateDNaL = (tick.dna01L || 0) + (tick.dna02L || 0);
    this.rateDNaR = (tick.dna01R || 0) + (tick.dna02R || 0);
    this.rateMDN = Math.max(tick.mdnL || 0, tick.mdnR || 0);
    this.rateFwd = ((tick.fwdL || 0) + (tick.fwdR || 0)) / 2;
    this.rateGroom = tick.groom;
    this.rateEscW = tick.escw;
    this.ratePop = tick.pop;
    if (tick.gf) this.gfLatch = true;

    if (this.locomotor) {
      // descending neurons are the brain's only cables to the cord
      this.locomotor.setDescending('DNa01', 'L', tick.dna01L || 0);
      this.locomotor.setDescending('DNa01', 'R', tick.dna01R || 0);
      this.locomotor.setDescending('DNa02', 'L', tick.dna02L || 0);
      this.locomotor.setDescending('DNa02', 'R', tick.dna02R || 0);
      this.locomotor.setDescending('MDN', 'L', tick.mdnL || 0);
      this.locomotor.setDescending('MDN', 'R', tick.mdnR || 0);
      this.locomotor.setDescending('DNp09', 'L', tick.fwdL || 0);
      this.locomotor.setDescending('DNp09', 'R', tick.fwdR || 0);
    }

    if (this.spikeBus && tick.spikes && tick.spikes.length) {
      this.spikeBus.push(tick.spikes.map(([neuron, isGF]) => ({ neuron, isGF: !!isGF })));
    }
  }

  onMeta(meta) { this.n = meta.n; this.groups = meta.counts; }

  consumeGF() { const s = this.gfLatch; this.gfLatch = false; return s; }

  // optogenetic stimulation: named population or explicit neuron indices
  stimulate(target, strength, durationMs) {
    if (Array.isArray(target)) {
      this.api.sendBrainStim({ cmd: 'stimIdx', idx: target, amount: strength, ms: durationMs });
    } else if (typeof target === 'string') {
      this.api.sendBrainStim({ cmd: 'stim', group: target, amount: strength, ms: durationMs });
    }
  }

  step(ms) {
    // senses out at the brain's own tempo (50 Hz)
    this._msSinceInput += ms;
    if (this._msSinceInput >= TICK_MS) {
      this._msSinceInput = 0;
      this.api.sendBrainInput({
        loomL: this.loomL, loomR: this.loomR, airPuff: this.airPuff,
        gaitDrive: this.gaitDrive, gaitPhase: this.gaitPhase,
        activityScale: this.activityScale, sensoryGate: this.sensoryGate,
      });
    }
    // the body keeps its own 120 Hz mechanics; the brain speaks at 50 Hz
    if (this.locomotor) this.locomotor.step(ms);
  }
}
