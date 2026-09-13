"""braind.py — the fly's skull.

Loads the complete MaleCNS v1.0 connectome (166,700 neurons, weights.npz)
and runs it as a real-time leaky integrate-and-fire simulation, speaking
JSON lines over stdin/stdout.

Design law (per the owner): the brain is the ONLY decision-maker. This
process contains no behavior logic — it never tells the body to walk or
flee. Its entire output is spike activity of neurons. What reaches it from
outside is only transduction: environment -> sensory drive (loom -> LC4/
LPLC2 looming detectors, air puff -> sensory neurons, gait rhythm ->
ascending proprioceptive neurons) and optional "optogenetic" stimulation
of named populations. The body listens to descending neuron rates and the
giant fiber, nothing else.

Protocol (one JSON object per line):
  stdout:
    {"t":"ready", n, pos_b64, class_b64, class_names, role_b64, role_names, counts}
    {"t":"tick", loom, dnaL, dnaR, mdn, fwd, groom, escw, pop, gf,
                 dna01L, dna01R, dna02L, dna02R, fwdL, fwdR, mdnL, mdnR,
                 spikes:[[idx, isGF], ...]}
  stdin:
    {"cmd":"inputs", loomL, loomR, airPuff, gaitDrive, gaitPhase,
                     activityScale, sensoryGate}
    {"cmd":"stim",   group, amount, ms}     # optogenetic, per-ms voltage
    {"cmd":"stimIdx","idx":[...], amount, ms}
    {"cmd":"pause",  value}                 # halt time itself
"""
from __future__ import annotations

import base64
import json
import os
import sys
import threading
import time
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from fly_brain import FlyBrain  # noqa: E402

DATA = Path(os.environ.get("FLY_DATA", Path.home() / "Projects/fly-brain/fly-data"))

DT_MS = 20                      # one LIF step, 50 Hz
RATE_TAU_MS = 120.0             # EMA window matching the body's SignalBuilder
ALPHA = 1 - np.exp(-DT_MS / RATE_TAU_MS)

# Sensory transduction gains: environment -> per-step voltage on sensory
# populations. These calibrate the *senses*, not the behavior.
LOOM_GAIN = 3.0                 # looming contrast -> LC4/LPLC2 per step
PUFF_GAIN = 2.4                 # air-puff level -> sensory neurons per step
GAIT_GAIN = 1.2                 # walking rhythm -> ascending per step
STIM_MS_EQUIV = 18.0            # JS stim "per ms for ms" -> per-step equivalent

# role codes shared with the brain window renderer
ROLES = ["other", "lc4", "lplc2", "dna01", "dna02", "mdn", "dnp09", "dng11", "escw", "gf"]
CLASS_NAMES = ["optic", "central", "sensory", "visual_projection", "visual_centrifugal",
               "descending", "ascending", "motor", "endocrine"]
CLASS_MAP = {
    "ol_intrinsic": 0, "cb_intrinsic": 1, "vnc_intrinsic": 1, "visual_projection": 3,
    "vnc_sensory": 2, "ol_sensory": 2, "cb_sensory": 2, "ascending_neuron": 6,
    "descending_neuron": 5, "vnc_motor": 7, "visual_centrifugal": 4,
    "sensory_ascending": 6, "cb_motor": 7, "vnc_efferent": 5, "cb_endocrine": 8,
}


def b64(arr: np.ndarray) -> str:
    return base64.b64encode(np.ascontiguousarray(arr).tobytes()).decode("ascii")


class BrainDaemon:
    def __init__(self) -> None:
        self.brain = FlyBrain(data=DATA)
        self.brain.reset(seed=64)
        meta = self.brain
        self.n = meta.n
        ct, side, sc = meta.cell_type, meta.side, meta.superclass

        def where(types) -> np.ndarray:
            return np.flatnonzero(np.isin(ct, types))

        # descending command populations (the body's only inputs)
        self.g_loomL = where(["LC4", "LPLC2"])[side[where(["LC4", "LPLC2"])] == "L"]
        loomR_all = where(["LC4", "LPLC2"])
        self.g_loomR = loomR_all[side[loomR_all] == "R"]
        self.g_gf = where(["DNp01"])
        dna = where(["DNa01", "DNa02"])
        self.g_dnaL = dna[side[dna] == "L"]
        self.g_dnaR = dna[side[dna] == "R"]
        self.g_dna01L = where(["DNa01"])[side[where(["DNa01"])] == "L"]
        d01 = where(["DNa01"])
        self.g_dna01L = d01[side[d01] == "L"]
        self.g_dna01R = d01[side[d01] == "R"]
        d02 = where(["DNa02"])
        self.g_dna02L = d02[side[d02] == "L"]
        self.g_dna02R = d02[side[d02] == "R"]
        self.g_mdnL = where(["MDN"])[side[where(["MDN"])] == "L"]
        mdn = where(["MDN"])
        self.g_mdnR = mdn[side[mdn] == "R"]
        fwd = where(["DNp09"])
        if len(fwd) == 0:
            fwd = where(["DNg100"])
        self.g_fwdL = fwd[side[fwd] == "L"]
        self.g_fwdR = fwd[side[fwd] == "R"]
        self.g_groom = where(["DNg11"])
        self.g_escw = where(["DNp02", "DNp04", "DNp11"])
        # ascending (proprioceptive) and sensory afferents
        self.g_ascend = flatnonzero_super(sc, ["ascending_neuron", "sensory_ascending"])
        self.g_sens = flatnonzero_super(sc, ["vnc_sensory", "ol_sensory", "cb_sensory"])

        self.groups = {
            "loomL": self.g_loomL, "loomR": self.g_loomR, "gf": self.g_gf,
            "dnaL": self.g_dnaL, "dnaR": self.g_dnaR, "mdnL": self.g_mdnL,
            "mdnR": self.g_mdnR, "fwdL": self.g_fwdL, "fwdR": self.g_fwdR,
            "groom": self.g_groom, "escw": self.g_escw, "sens": self.g_sens,
            "ascend": self.g_ascend,
        }

        # rate EMAs (Hz per neuron) — the whole body-to-language interface
        self.rates = {k: 0.0 for k in
                      ["loom", "dna01L", "dna01R", "dna02L", "dna02R",
                       "mdnL", "mdnR", "fwdL", "fwdR", "groom", "escw", "pop"]}
        self._rate_groups = {
            "dna01L": self.g_dna01L, "dna01R": self.g_dna01R,
            "dna02L": self.g_dna02L, "dna02R": self.g_dna02R,
            "mdnL": self.g_mdnL, "mdnR": self.g_mdnR, "fwdL": self.g_fwdL,
            "fwdR": self.g_fwdR, "groom": self.g_groom, "escw": self.g_escw,
        }
        self._gf_set = frozenset(self.g_gf.tolist())
        self._loom_sets = {"loomL": frozenset(self.g_loomL.tolist()),
                           "loomR": frozenset(self.g_loomR.tolist())}
        self._group_sets = {k: frozenset(v.tolist()) for k, v in self._rate_groups.items()
                            if v is not None}
        self.gf_flag = False
        self.total_steps = 0

        # sensory state, written by the reader thread
        self.lock = threading.Lock()
        self.inputs = {"loomL": 0.0, "loomR": 0.0, "airPuff": 0.0,
                       "gaitDrive": 0.0, "gaitPhase": 0.0,
                       "activityScale": 1.0, "sensoryGate": 1.0}
        self.stims: list[dict] = []       # {idx, per_step, until_step}
        self.paused = False

    # ---- lifecycle ----

    def meta_message(self) -> dict:
        pos = self.brain.positions.astype(np.float32).copy()
        finite = np.isfinite(pos).all(axis=1)
        lo = np.percentile(pos[finite], 1, axis=0)
        hi = np.percentile(pos[finite], 99, axis=0)
        center = (lo + hi) / 2
        scale = 24.0 / max(1.0, float((hi - lo).max()))
        pos = np.where(finite[:, None], (pos - center) * scale, -5000.0).astype(np.float32)

        cls = np.zeros(self.n, np.uint8)
        for name, idx in CLASS_MAP.items():
            cls[self.brain.superclass == name] = idx
        role = np.zeros(self.n, np.uint8)
        for code, types in [(1, ["LC4"]), (2, ["LPLC2"]), (3, ["DNa01"]), (4, ["DNa02"]),
                            (5, ["MDN"]), (6, ["DNp09", "DNg100"]), (7, ["DNg11"]),
                            (8, ["DNp02", "DNp04", "DNp11"]), (9, ["DNp01"])]:
            role[np.isin(self.brain.cell_type, types)] = code

        return {
            "t": "ready",
            "n": int(self.n),
            "pos_b64": b64(pos.ravel()),
            "class_b64": b64(cls),
            "class_names": CLASS_NAMES,
            "role_b64": b64(role),
            "role_names": ROLES,
            "counts": {k: int(len(v)) for k, v in self.groups.items()},
        }

    # ---- sensory side ----

    def apply_inputs(self) -> None:
        with self.lock:
            inp = dict(self.inputs)
            stims = self.stims
            self.stims = [s for s in stims if s["until_step"] > self.total_steps]
        b = self.brain
        gate = inp["sensoryGate"]
        if inp["loomL"] > 0.001:
            b.stimulate(self.g_loomL, np.float32(inp["loomL"] * LOOM_GAIN * gate))
        if inp["loomR"] > 0.001:
            b.stimulate(self.g_loomR, np.float32(inp["loomR"] * LOOM_GAIN * gate))
        if inp["airPuff"] > 0.001:
            b.stimulate(self.g_sens, np.float32(inp["airPuff"] * PUFF_GAIN * gate))
        if inp["gaitDrive"] > 0.001:
            phase = inp["gaitPhase"] * 2 * np.pi
            mod = 0.5 + 0.5 * np.sin(phase + np.linspace(0, np.pi, len(self.g_ascend)))
            b.v[self.g_ascend] += np.float32(inp["gaitDrive"] * GAIT_GAIN * gate) * mod.astype(np.float32)
        for s in self.stims:
            b.stimulate(s["idx"], np.float32(s["per_step"]))

    def apply_rates(self, fired: np.ndarray) -> None:
        if len(fired):
            fired_members = set(fired.tolist())
        else:
            fired_members = set()
        ema = lambda cur, new: cur + (new - cur) * ALPHA
        loom = 0.0
        for key, idx in [("loomL", self.g_loomL), ("loomR", self.g_loomR)]:
            if len(idx):
                c = sum(1 for i in fired_members if i in self._loom_sets[key])
                loom += c * (1000 / DT_MS) / len(idx)
        self.rates["loom"] = ema(self.rates["loom"], loom / 2)
        for key, idx in self._rate_groups.items():
            if len(idx) == 0:
                continue
            members = self._group_sets[key]
            c = sum(1 for i in fired_members if i in members)
            self.rates[key] = ema(self.rates[key], c * (1000 / DT_MS) / len(idx))
        pop_hz = len(fired) * (1000 / DT_MS) / self.n
        self.rates["pop"] = ema(self.rates["pop"], pop_hz)
        if fired_members & self._gf_set:
            self.gf_flag = True

    def tick_message(self) -> dict:
        fired = self.brain.fired
        spikes = []
        if len(fired):
            stride = max(1, len(fired) // 10)
            sample = fired[::stride][:10]
            gf_set = set(self.g_gf.tolist())
            spikes = [[int(i), int(i) in gf_set] for i in sample]
        r = self.rates
        gf = self.gf_flag
        self.gf_flag = False
        return {"t": "tick", **{k: round(v, 3) for k, v in r.items()}, "gf": int(gf),
                "spikes": spikes}

    # ---- io ----

    def reader(self) -> None:
        for line in sys.stdin:
            line = line.strip()
            if not line:
                continue
            try:
                msg = json.loads(line)
            except json.JSONDecodeError:
                continue
            cmd = msg.get("cmd")
            with self.lock:
                if cmd == "inputs":
                    for k in self.inputs:
                        if k in msg:
                            self.inputs[k] = float(msg[k])
                elif cmd == "stim":
                    idx = self.groups.get(msg.get("group", ""))
                    if idx is not None and len(idx):
                        per_step = float(msg.get("amount", 0.25)) * STIM_MS_EQUIV / 20.0
                        self.stims.append({"idx": idx,
                                           "per_step": per_step,
                                           "until_step": self.total_steps
                                                        + int(msg.get("ms", 400)) // DT_MS + 1})
                elif cmd == "stimIdx":
                    idx = np.asarray(msg.get("idx", []), dtype=np.int64)
                    idx = idx[(idx >= 0) & (idx < self.n)]
                    if len(idx):
                        per_step = float(msg.get("amount", 0.25)) * STIM_MS_EQUIV / 20.0
                        self.stims.append({"idx": idx, "per_step": per_step,
                                           "until_step": self.total_steps
                                                        + int(msg.get("ms", 400)) // DT_MS + 1})
                elif cmd == "pause":
                    self.paused = bool(msg.get("value", False))
                elif cmd == "reset":
                    self.brain.reset()

    def run(self) -> None:
        threading.Thread(target=self.reader, daemon=True).start()
        out = sys.stdout
        out.write(json.dumps(self.meta_message()) + "\n")
        out.flush()
        next_step = time.monotonic()
        while True:
            next_step += DT_MS / 1000
            if not self.paused:
                self.apply_inputs()
                self.brain.step()          # one 20 ms LIF step, no eye vector
                self.total_steps += 1
                self.apply_rates(self.brain.fired)
                out.write(json.dumps(self.tick_message()) + "\n")
                out.flush()
            delay = next_step - time.monotonic()
            if delay > 0:
                time.sleep(delay)
            else:
                next_step = time.monotonic()   # fell behind: drop, don't spiral


def flatnonzero_super(sc: np.ndarray, names: list[str]) -> np.ndarray:
    return np.flatnonzero(np.isin(sc, names))


if __name__ == "__main__":
    BrainDaemon().run()
