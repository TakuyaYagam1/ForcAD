/* Shared broadcast choreography helpers for live multi-screen canvas renderers.
 * Provides consistent enter / steady / exit staggered timing, easing curves,
 * status color styles, and live per-team flag-leak glow computation. */
import { G } from './shared.js';

const C = G.C;
const E = G.E;

export const RED = '#FF3355';

export const RED_HI = '#FF6B85';

export const AMBER = '#F59E0B';

export const AMBER_HI = '#FBBF24';

export const STATUS_STYLE = {
  UP: {
    bg: C.citron,
    fg: C.night,
    bar: C.citron,
    accent: C.citron,
    glow: C.blue,
  },
  MUMBLE: {
    bg: C.peri,
    fg: C.night,
    bar: C.peri,
    accent: C.peri,
    glow: C.peri,
  },
  CORRUPT: {
    bg: AMBER,
    fg: C.night,
    bar: AMBER,
    accent: AMBER_HI,
    glow: AMBER,
  },
  DOWN: {
    bg: '#F43F5E',
    fg: C.night,
    bar: '#F43F5E',
    accent: RED_HI,
    glow: RED,
  },
  'CHECKER FAILED': {
    bg: '#433F78',
    fg: '#FFFFFF',
    bar: '#8B5CF6',
    accent: '#C4B5FD',
    glow: '#8B5CF6',
  },
  'NO DATA': {
    bg: '#2A2A5E',
    fg: '#A9B4EE',
    bar: '#4B5588',
    accent: '#A9B4EE',
    glow: '#4B5588',
  },
};

export function statusStyle(status) {
  return STATUS_STYLE[status] || STATUS_STYLE['NO DATA'];
}

export const seg = (t, a, b) => E.clamp01((t - a) / Math.max(1e-6, b - a));

// Strong quintic-like ease-out for crisp broadcast entrances
export function easeEnter(x) {
  const u = E.clamp01(x);
  return 1 - Math.pow(1 - u, 3.6);
}

// Brisk non-sluggish exit curve (starts moving immediately, settles cleanly to 0)
export function easeExit(x) {
  const u = E.clamp01(x);
  return 1 - (u * u * (2.2 - 1.2 * u));
}

/**
 * Compute 0..1 visibility for an element given a normalized SceneTransition:
 *   { mode: 'enter' | 'steady' | 'exit', progress: 0..1 }
 * in0..in1   : normalized enter window within [0..1]
 * out0..out1 : normalized exit window within [0..1]
 */
export function staggerVis(transition, in0, in1, out0, out1) {
  if (!transition || transition.mode === 'steady') {
    return 1;
  }

  const p = E.clamp01(transition.progress);
  if (transition.mode === 'enter') {
    if (p <= in0) {
      return 0;
    }

    if (p >= in1) {
      return 1;
    }

    return easeEnter(seg(p, in0, in1));
  }

  // exit
  if (p <= out0) {
    return 1;
  }

  if (p >= out1) {
    return 0;
  }

  return easeExit(seg(p, out0, out1));
}

/** Directional slide sign: +1 while entering (rises from below), -1 while exiting (lifts upward) */
export function transitionDir(transition) {
  return transition && transition.mode === 'exit' ? -1 : 1;
}

/** Compute live red-glow intensity for tracked team `tid`, its services, and direct rivals when flags are lost */
export function teamLeakState(F, tid) {
  const t = F.t;
  const S = F.services.length || 1;
  const svcLeak = new Array(S).fill(0);
  const rivalRecvLoss = new Array(F.N).fill(-1e9);
  const rivalGaveSteal = new Array(F.N).fill(-1e9);
  let activeFlight = 0;
  let lastLand = -1e9;
  let lossCount = 0;
  let lossFirst = 1e9;
  let lossLast = -1e9;

  for (const e of F.tl.events) {
    if (e.thief === tid && e.t0 <= t && e.t0 > rivalGaveSteal[e.victim]) {
      rivalGaveSteal[e.victim] = e.t0;
    }

    if (e.victim !== tid || e.t0 > t) {
      continue;
    }

    if (e.ta <= t && e.ta > lastLand) {
      lastLand = e.ta;
    }

    if (e.ta <= t && e.ta > rivalRecvLoss[e.thief]) {
      rivalRecvLoss[e.thief] = e.ta;
    }

    if (t - e.t0 < 1.35) {
      lossCount++;
      if (e.t0 < lossFirst) {
        lossFirst = e.t0;
      }

      if (e.t0 > lossLast) {
        lossLast = e.t0;
      }
    }

    const si = e.service % S;
    if (t <= e.ta + 0.45) {
      const w = E.clamp01((t - e.t0) / 0.16) * (1 - E.clamp01((t - e.ta) / 0.45));
      if (w > activeFlight) {
        activeFlight = w;
      }

      if (w > svcLeak[si]) {
        svcLeak[si] = w;
      }
    } else if (t - e.ta < 0.85) {
      const w = 0.75 * E.clamp01(1 - (t - e.ta) / 0.85);
      if (w > svcLeak[si]) {
        svcLeak[si] = w;
      }
    }
  }

  const dStart = t - F.lastOut[tid];
  const startPulse = dStart >= 0 ? E.clamp01(1 - dStart / 0.95) : 0;
  const landPulse = lastLand > -1e8 ? E.clamp01(1 - (t - lastLand) / 0.85) : 0;
  const hubGlow = Math.max(startPulse, 0.78 * activeFlight, 0.72 * landPulse);
  const lossGroup = lossCount > 0 ? {
    n: lossCount,
    first: lossFirst,
    last: lossLast,
  } : null;

  return {
    dStart,
    startPulse,
    landPulse,
    activeFlight,
    hubGlow,
    svcLeak,
    rivalRecvLoss,
    rivalGaveSteal,
    lossGroup,
  };
}
