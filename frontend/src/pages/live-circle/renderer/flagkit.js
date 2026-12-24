/* Flag kit — shared pieces for the round-2 variants (Pennant, Relay, Standings, Signal):
 * waving team flags with rounded cloth, the Orbit-style ring, "+N flags" labels,
 * total-score leaderboard with ± point chips, and the GCC info panel on the right.
 * Everything is a pure function of the frame snapshot F (see engine.js). */
import { G } from './shared.js';


const C = G.C, E = G.E;
const TAU = Math.PI * 2;
const K = (G.K = {});

/* ---------- flag ---------- */
// travelling wave along the cloth; period 2 s so it tiles the 30 s loop exactly
const wave = (u, t, ph, amp) => amp * u * Math.sin(ph + t * Math.PI - 2.8 * u);
const waveD = (u, t, ph, amp) => {
  const a = ph + t * Math.PI - 2.8 * u;
  return amp * (Math.sin(a) - 2.8 * u * Math.cos(a));
};

// Reusable offscreen scratch canvas for fading flags (globalAlpha < 1) so
// pole + cloth strips + shading + stroke composite once with zero seam stripes.
let flagScratch = null;
let flagScratchCtx = null;

function getFlagScratch(w, h) {
  if (!flagScratch) {
    flagScratch = document.createElement('canvas');
    flagScratchCtx = flagScratch.getContext('2d');
  }

  if (flagScratch.width < w || flagScratch.height < h) {
    flagScratch.width = Math.max(flagScratch.width, w);
    flagScratch.height = Math.max(flagScratch.height, h);
  }

  return {
    canvas: flagScratch,
    ctx: flagScratchCtx,
  };
}

function drawFlagCore(ctx, x, y, s, o, pxScale) {
  const w = s * 1.5, h = s;
  const t = G.motion === false ? 0 : o.t || 0, ph = o.phase || 0, amp = G.motion === false ? 0 : (o.amp ?? 0.1) * s;
  const pw = Math.max(2.2, s * 0.09);
  const xL = x - w / 2, xR = x + w / 2;
  const top = y - h / 2 - (o.raise || 0);
  const poleTop = y - h / 2 - s * 0.32, poleBot = y + h / 2 + s * (o.poleLen ?? 0.72);
  if (o.pole !== null) {
    ctx.fillStyle = o.pole || C.peri;
    ctx.beginPath();
    ctx.roundRect(xL - pw / 2, poleTop, pw, poleBot - poleTop, pw / 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(xL, poleTop, pw * 0.95, 0, TAU);
    ctx.fill();
  }

  // Fold only the fabric around the fixed pole during a country change.
  if (o.unfurl < 1) {
    ctx.save();
    ctx.translate(xL, 0);
    ctx.scale(Math.max(0.001, o.unfurl), 1);
    ctx.translate(-xL, 0);
  }

  const pixelW = w * pxScale * (o.unfurl ?? 1);
  const isFlat = amp <= 0.05;
  // Scale segment count with actual device-pixel width so 4K/8K hero & ring flags stay silky smooth
  const rawM = isFlat
    ? 2
    : o.tex
      ? Math.max(18, Math.min(64, Math.ceil(pixelW / 2.8)))
      : (pixelW < 60 ? 12 : 24);
  const M = rawM & 1 ? rawM + 1 : rawM;
  const xs = [], dys = [];
  for (let k = 0; k <= M; k++) {
    const u = k / M;
    xs.push(xL + (xR - xL) * u);
    dys.push(isFlat ? 0 : wave(u, t, ph, amp));
  }

  const rr = Math.max(0.1, Math.min(o.radius ?? s * 0.18, h / 2 - 0.5));
  const ks = isFlat ? 1 : Math.max(1, Math.min(M / 2 - 1, Math.ceil(rr / ((xR - xL) / M))));
  const path = new Path2D();
  if (isFlat) {
    path.roundRect(xL, top, w, h, rr);
  } else {
    path.moveTo(xs[ks], top + dys[ks]);
    for (let k = ks + 1; k <= M - ks; k++) {
      path.lineTo(xs[k], top + dys[k]);
    }
    path.arcTo(xs[M], top + dys[M], xs[M], top + h + dys[M], rr);
    path.arcTo(xs[M], top + h + dys[M], xs[M - ks], top + h + dys[M - ks], rr);
    for (let k = M - ks; k >= ks; k--) {
      path.lineTo(xs[k], top + h + dys[k]);
    }
    path.arcTo(xs[0], top + h + dys[0], xs[0], top + dys[0], rr);
    path.arcTo(xs[0], top + dys[0], xs[ks], top + dys[ks], rr);
    path.closePath();
  }

  if (o.tex) {
    const src = G.flagMip ? G.flagMip(o.tex, pixelW) : o.tex;
    const tw = src.width, th = src.height;
    if (tw > 0 && th > 0) {
      ctx.save();
      ctx.clip(path);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      const vPad = 0.6 / pxScale;
      if (isFlat) {
        ctx.drawImage(src, 0, 0, tw, th, xL - vPad, top - vPad, w + vPad * 2, h + vPad * 2);
      } else {
        // Tangent-sheared vertical strips clipped to the smooth cloth silhouette:
        // internal horizontal stripes curve continuously without staircase artifacts.
        const m = ctx.getTransform();
        const overlapPx = 0.75 / pxScale;
        for (let k = 0; k < M; k++) {
          const x0 = xs[k];
          const x1 = xs[k + 1];
          const segW = x1 - x0;
          const dy0 = dys[k];
          const dy1 = dys[k + 1];
          const slope = (dy1 - dy0) / segW;
          const ov = k < M - 1 ? Math.min(segW * 0.45, overlapPx) : 0;
          const dw = segW + ov;
          const sx = (k / M) * tw;
          const sw = Math.min(tw - sx, (dw / w) * tw);
          const ty = top + dy0;
          ctx.setTransform(
            m.a + m.c * slope,
            m.b + m.d * slope,
            m.c,
            m.d,
            m.e + m.a * x0 + m.c * ty,
            m.f + m.b * x0 + m.d * ty,
          );
          ctx.drawImage(src, sx, 0, sw, th, 0, -vPad, dw, h + vPad * 2);
        }
      }

      ctx.restore();
    }

    if (o.tint && o.tint[1] > 0.004) {
      ctx.fillStyle = G.rgba(o.tint[0], o.tint[1]);
      ctx.fill(path);
    }
  } else {
    ctx.fillStyle = o.cloth || C.light;
    ctx.fill(path);
  }

  const shade = o.shade ?? 1;
  if (shade > 0 && amp > 0.3) {
    const gr = ctx.createLinearGradient(xL, 0, xR, 0);
    const GS = Math.min(M, 12);
    for (let k = 0; k <= GS; k++) {
      const v = waveD(k / GS, t, ph, amp) / (amp * 2.2);
      gr.addColorStop(k / GS, v > 0 ? G.rgba(C.night, Math.min(0.28, 0.2 * v * shade)) : G.rgba(C.white, Math.min(0.22, -0.14 * v * shade)));
    }
    ctx.fillStyle = gr;
    ctx.fill(path);
  }

  if (o.stroke) {
    ctx.strokeStyle = o.stroke;
    ctx.lineWidth = o.strokeW || 1.5;
    ctx.stroke(path);
  }

  if (o.text) {
    const u = 0.54, dy = wave(u, t, ph, amp), ang = Math.atan(waveD(u, t, ph, amp) / (xR - xL));
    ctx.save();
    ctx.translate(xL + (xR - xL) * u, top + h / 2 + dy);
    ctx.rotate(ang);
    G.font(ctx, 'BC', 700, s * 0.5, 0.3);
    ctx.fillStyle = o.textColor || C.night;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(o.text, 0, s * 0.04);
    ctx.restore();
  }

  if (o.unfurl < 1) {
    ctx.restore();
  }

  return {
    xL,
    poleTop,
    poleBot
  };
}

/** Flag centred on its cloth at (x, y). s = cloth height, cloth width = 1.5 s.
   *  o: cloth, pole, text, textColor, stroke, t, phase, amp, raise, radius, poleLen, shade */
G.drawFlag = (ctx, x, y, s, o = {}) => {
  if (!(s > 1.5)) {
    return null;
  }

  const m = ctx.getTransform();
  const pxScale = Math.max(Math.hypot(m.a, m.b), Math.hypot(m.c, m.d)) || 1;

  // When fading a textured flag (scene enter/exit), composite at alpha = 1 onto a
  // reusable scratch canvas first, then blit once at ctx.globalAlpha to prevent strip seams.
  if (o.tex && ctx.globalAlpha < 0.995) {
    const w = s * 1.5, h = s;
    const amp = G.motion === false ? 0 : (o.amp ?? 0.1) * s;
    const pw = Math.max(2.2, s * 0.09);
    const strokePad = (o.strokeW || 1.5) + 2;
    const xL = x - w / 2, xR = x + w / 2;
    const top = y - h / 2 - (o.raise || 0);
    const poleTop = y - h / 2 - s * 0.32, poleBot = y + h / 2 + s * (o.poleLen ?? 0.72);
    const minX = (o.pole !== null ? xL - pw * 1.2 : xL) - strokePad;
    const maxX = xR + strokePad;
    const minY = Math.min(o.pole !== null ? poleTop - pw * 1.2 : top, top - amp) - strokePad;
    const maxY = Math.max(o.pole !== null ? poleBot + pw : top + h, top + h + amp) + strokePad;
    const cw = Math.ceil((maxX - minX) * pxScale) + 2;
    const ch = Math.ceil((maxY - minY) * pxScale) + 2;

    if (cw > 2 && ch > 2 && cw <= 2048 && ch <= 2048) {
      const { canvas, ctx: sctx } = getFlagScratch(cw, ch);
      if (sctx) {
        sctx.setTransform(1, 0, 0, 1, 0, 0);
        sctx.clearRect(0, 0, cw, ch);
        sctx.globalAlpha = 1;
        sctx.setTransform(pxScale, 0, 0, pxScale, -minX * pxScale + 1, -minY * pxScale + 1);
        const res = drawFlagCore(sctx, x, y, s, o, pxScale);
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(
          canvas,
          0,
          0,
          cw,
          ch,
          minX - 1 / pxScale,
          minY - 1 / pxScale,
          cw / pxScale,
          ch / pxScale,
        );
        return res;
      }
    }
  }

  return drawFlagCore(ctx, x, y, s, o, pxScale);
};
G.miniFlag = (ctx, x, y, s, cloth, pole, t = 0, phase = 0) =>
  G.drawFlag(ctx, x, y, s, {
    cloth,
    pole,
    t,
    phase,
    amp: 0.13,
    shade: 0.7,
    radius: s * 0.22,
  });

/* ---------- scene pieces ---------- */
let gridTile = null;
K.bg = (ctx, o = {}) => {
  ctx.fillStyle = C.night;
  ctx.fillRect(0, 0, 1920, 1080);
  if (o.grid) {
    // one pattern fill instead of ~1600 fillRects per frame
    const key = o.grid;
    if (!gridTile || gridTile.key !== key) {
      const c = document.createElement('canvas');
      c.width = c.height = 36;
      const g = c.getContext('2d');
      g.fillStyle = G.rgba(C.peri, o.grid);
      g.fillRect(24, 24, 2, 2);
      gridTile = {
        key,
        c,
        pats: new WeakMap()
      };
    }

    let pat = gridTile.pats.get(ctx);
    if (!pat) {
      pat = ctx.createPattern(gridTile.c, 'repeat');
      gridTile.pats.set(ctx, pat);
    }

    ctx.fillStyle = pat;
    ctx.fillRect(0, 0, 1920, 1080);
  }
};

/** concentric guides + ring + rotating ticks (one turn per 30 s) */
K.drawGuides = (ctx, F, cx, cy, R, o = {}) => {
  const col = o.color || C.light;
  ctx.strokeStyle = G.rgba(col, 0.08);
  ctx.lineWidth = 1;
  for (const r of o.guides || [R - 88, R + 120]) {
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, TAU);
    ctx.stroke();
  }
  ctx.strokeStyle = G.rgba(col, o.ringAlpha ?? 0.22);
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.arc(cx, cy, R, 0, TAU);
  ctx.stroke();
  if (o.ticks === false) {
    return;
  }

  const rot = (F.t / 30) * TAU * (o.dir || 1);
  const r0 = R + 104;
  for (let i = 0; i < 120; i++) {
    const a = rot + (i / 120) * TAU, big = i % 10 === 0;
    const r1 = R + (big ? 120 : 112);
    ctx.strokeStyle = G.rgba(col, big ? 0.36 : 0.13);
    ctx.lineWidth = big ? 2 : 1;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
    ctx.lineTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
    ctx.stroke();
  }
};

K.drawNewRoundSweep = (ctx, F, cx, cy, R) => {
  const k = F.since;
  if (k > 1.8) {
    return;
  }

  const a = E.outExpo(k / 1.0), fade = 1 - E.clamp01((k - 0.9) / 0.9);
  ctx.strokeStyle = G.rgba(C.citron, fade);
  ctx.lineWidth = 5;
  ctx.lineCap = 'round';
  if (a > 0.002) {
    ctx.beginPath();
    ctx.arc(cx, cy, R, -Math.PI / 2, -Math.PI / 2 + TAU * a);
    ctx.stroke();
  }

  ctx.lineCap = 'butt';
};

/** comet trails victim → thief with a small waving flag as the head */
K.drawComets = (ctx, F, P, cx, cy, o = {}) => {
  const glow = G.glow(o.glow || C.citron, 120);
  const headS = o.headS || 15;
  for (const e of F.flying) {
    const q = G.chord(P, cx, cy, e.victim, e.thief, o.pull ?? 0.16, o.side ?? 30);
    const p = (F.t - e.t0) / e.dur;
    const env = E.clamp01(p / 0.2) * (1 - E.clamp01((F.t - e.ta) / 0.9));
    ctx.strokeStyle = G.rgba(C.light, 0.1 * env);
    ctx.lineWidth = 1.5;
    G.strokeBezRange(ctx, q, 0, 1, 30);
    const Kn = 26;
    let prev = null;
    ctx.lineCap = 'round';
    for (let k = Kn; k >= 0; k--) {
      const pk = (F.t - k * 0.016 - e.t0) / e.dur;
      if (pk <= 0) {
        prev = null;
        continue;
      }

      const pt = G.bez(q, E.inOutCubic(Math.min(1, pk)));
      if (prev) {
        const f = 1 - k / Kn;
        ctx.strokeStyle = k < 7 ? G.rgba(o.core || C.citron, 0.4 + 0.6 * f) : G.rgba(o.tail || C.light, 0.55 * f * f);
        ctx.lineWidth = 1 + (o.width || 9) * f * f;
        ctx.beginPath();
        ctx.moveTo(prev.x, prev.y);
        ctx.lineTo(pt.x, pt.y);
        ctx.stroke();
      }

      prev = pt;
    }
    ctx.lineCap = 'butt';
    if (p < 1) {
      const u = E.inOutCubic(p), pt = G.bez(q, u);
      ctx.globalAlpha = 0.5;
      ctx.drawImage(glow, pt.x - 60, pt.y - 60);
      ctx.globalAlpha = 1;
      const sz = headS * E.outBack(p / 0.2, 2.2);
      G.drawFlag(ctx, pt.x, pt.y, sz, {
        cloth: C.gold,
        pole: C.light,
        t: F.t,
        phase: e.victim,
        amp: 0.13,
        shade: 0.7,
        radius: sz * 0.22,
        stroke: C.gold,
        strokeW: 1.5,
      });
    }
  }
};

/** solid flag travelling along a ribbon (Relay) */
/** "+N" captures per thief: arrivals chained with gaps < 0.9 s, visible 1.3 s after the latest */
K.flagGroups = (F) => {
  const per = {};
  for (const e of F.tl.events) {
    if (e.ta > F.t || F.t - e.ta > 8) {
      continue;
    }

    (per[e.thief] || (per[e.thief] = [])).push(e.ta);
  }
  const g = {};
  for (const k of Object.keys(per)) {
    const a = per[k].sort((x, y) => y - x);
    if (F.t - a[0] > 1.3) {
      continue;
    }

    let n = 1, first = a[0];
    for (let j = 1; j < a.length && a[j - 1] - a[j] < 0.9; j++) {
      n++;
      first = a[j];
    }
    g[k] = {
      n,
      last: a[0],
      first
    };
  }
  return g;
};

K.flagLossGroups = (F) => {
  const per = {};
  for (const e of F.tl.events) {
    (per[e.victim] || (per[e.victim] = [])).push(e.ta);
  }

  const groups = {};
  for (const key of Object.keys(per)) {
    const arrivals = per[key].sort((a, b) => b - a);
    if (F.t - arrivals[0] > 1.3) {
      continue;
    }

    let count = 1;
    let first = arrivals[0];
    for (let index = 1; index < arrivals.length && arrivals[index - 1] - arrivals[index] < 0.9; index++) {
      count += 1;
      first = arrivals[index];
    }

    groups[key] = {
      n: count,
      last: arrivals[0],
      first,
    };
  }
  return groups;
};

/** team flags on the ring + capture/leak effects + names + "+N flags" */
K.drawFlagNodes = (ctx, F, P, cx, cy, R, o = {}) => {
  const s = o.s || 36, col = o.colors || {};
  const groups = K.flagGroups(F);
  const t = F.t;
  for (let i = 0; i < F.N; i++) {
    const p = P[i];
    const dIn = t - F.lastIn[i], dOut = t - F.lastOut[i];
    const g = groups[i];
    // lingering capture halo while "+N" is visible (Orbit reference)
    if (g) {
      const k = (t - g.last) / 1.3;
      const r = 64 + 6 * E.kick(t - g.last, 1, 14, 6);
      ctx.strokeStyle = G.rgba(C.light, 0.32 * (1 - k * k));
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, TAU);
      ctx.stroke();
    }

    if (dOut >= 0 && dOut < 0.9) {
      const k = dOut / 0.9;
      ctx.strokeStyle = G.rgba(C.peri, 0.8 * (1 - k));
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 34 + 30 * E.outCubic(k), 0, TAU);
      ctx.stroke();
    }

    if (dIn >= 0 && dIn < 1.0) {
      const k = dIn;
      ctx.strokeStyle = G.rgba(C.citron, 1 - k);
      ctx.lineWidth = 7 * (1 - k) + 0.5;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 34 + 72 * E.outExpo(k), 0, TAU);
      ctx.stroke();
      for (let n = 0; n < 8; n++) {
        const a = p.a + (n / 8) * TAU + 0.4, rr = 44 + 72 * E.outExpo(k);
        ctx.fillStyle = G.rgba(C.citron, 1 - k);
        ctx.beginPath();
        ctx.arc(p.x + Math.cos(a) * rr, p.y + Math.sin(a) * rr, 3.2 * (1 - k), 0, TAU);
        ctx.fill();
      }
    }

    const hot = dIn >= 0 ? E.clamp01(1 - dIn / 0.8) : 0;
    const leak = dOut >= 0 ? E.clamp01(1 - dOut / 0.6) : 0;
    const base = col.cloth || C.light;
    const cloth = hot > 0
      ? (hot > 0.35 ? G.mix(C.light, C.citron, (hot - 0.35) / 0.65) : G.mix(base, C.light, hot / 0.35))
      : G.mix(base, C.peri, leak * 0.85);
    const textColor = hot > 0.2 ? C.night : (col.text || C.night);
    const sc = 1 + E.kick(dIn, 0.2, 16, 6);
    const raise = E.kick(dIn, s * 0.26, 12, 5);
    const dip = E.kick(dOut, s * 0.1, 30, 9), shake = E.kick(dOut, 4, 42, 9);
    ctx.save();
    ctx.translate(p.x + shake, p.y + dip);
    ctx.scale(sc, sc);
    const tex = o.country ? G.flagTex(F.teams[i].cc) : null;
    if (tex) {
      // country flag: the cloth itself stays the flag; capture/leak read as a colour wash + outline
      G.drawTeamLogo(ctx, 0, 0, s, {
        tex,
        tint: hot > 0 ? [C.citron, 0.75 * hot] : [C.peri, 0.6 * leak],
        pole: col.pole || C.light,
        t,
        phase: i * 0.7,
        amp: 0.09 + 0.08 * hot,
        raise,
        shade: col.shade ?? 0.9,
        stroke: hot > 0.02 ? G.rgba(C.citron, hot) : G.rgba(C.light, 0.18),
        strokeW: hot > 0.02 ? 3 : 1,
      });
    } else {
      G.drawTeamLogo(ctx, 0, 0, s, {
        cloth,
        pole: col.pole || C.peri,
        text: F.teams[i].tag,
        textColor,
        t,
        phase: i * 0.7,
        amp: 0.09 + 0.08 * hot,
        raise,
        stroke: hot > 0 ? null : col.stroke,
        shade: col.shade ?? 1,
      });
    }

    ctx.restore();
    G.drawRingLabel(ctx, p, cx, cy, o.labelR || R + 64, F.teams[i], F.stats[i], {
      name: col.name || C.light,
      stat: col.stat || G.rgba(C.light, 0.6),
      nameSize: o.nameSize || 23
    });
    // "+N" flags captured, floating toward the centre
    if (g) {
      const k = (t - g.last) / 1.3;
      const lx = cx + p.cos * (R - (o.plusIn || 92)), ly = cy + p.sin * (R - (o.plusIn || 92)) - 22 * E.outCubic(k);
      const pop = 1 + E.kick(t - g.last, 0.4, 18, 7);
      const ap = E.outBack(Math.min(1, (t - g.first) / 0.25), 2.4);
      ctx.save();
      ctx.globalAlpha = 1 - k * k;
      ctx.translate(lx, ly);
      ctx.scale(pop * ap, pop * ap);
      const txt = '+' + g.n;
      G.font(ctx, 'SG', 700, 28);
      const tw = ctx.measureText(txt).width;
      const fw = 22, tot = tw + 8 + fw;
      ctx.fillStyle = C.citron;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(txt, -tot / 2, 1);
      G.miniFlag(ctx, -tot / 2 + tw + 8 + fw / 2 + 2, -3, 13, C.citron, C.light, t, i);
      ctx.restore();
    }
  }
};

/* ---------- total-score leaderboard ---------- */
const scoreTxt = (v) => v.toFixed(1);
/** o: x, y, w, rowH, rows, title, mode ('plain' | 'bars' | 'spark'), spark (per-team samples), colors */
K.drawScoreBoard = (ctx, F, o) => {
  const { x, y, w, rowH } = o;
  const rowStart = Math.max(0, Math.min(o.rowStart || 0, F.N - 1));
  const rows = Math.min(o.rows || F.N, F.N - rowStart);
  const col = o.colors;
  const t = F.t;
  G.font(ctx, 'PM', 500, 13, 2);
  ctx.fillStyle = col.label;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(o.title || `TOP ${rows} / TOTAL SCORE`, x, y);
  ctx.textAlign = 'right';
  ctx.fillText('PTS', x + w, y);
  const top = y + 18;
  const S = F.scores;
  let lo = Infinity, hi = -Infinity;
  for (const s of S) {
    lo = Math.min(lo, s.score);
    hi = Math.max(hi, s.score);
  }
  lo -= (hi - lo) * 0.25 + 1;
  const fs = rowH * 0.4;
  G.font(ctx, 'SG', 700, fs);
  const scoreW = ctx.measureText('0000.0').width;

  // row flashes behind everything
  for (let i = 0; i < F.N; i++) {
    const rp = F.scoreRank[i] - rowStart;
    if (rp < 0 || rp > rows - 0.02) {
      continue;
    }

    const sc = S[i], dc = t - sc.last;
    if (dc >= 0 && dc < 0.7) {
      ctx.fillStyle = G.rgba(sc.lastD >= 0 ? C.citron : C.peri, 0.16 * (1 - dc / 0.7) * E.clamp01(rows - rp));
      ctx.beginPath();
      ctx.roundRect(x - 10, top + rp * rowH + 3, w + 20, rowH - 6, (rowH - 6) / 2);
      ctx.fill();
    }
  }
  const paintRows = (pt, lead) => {
    for (let i = 0; i < F.N; i++) {
      const rp = F.scoreRank[i] - rowStart;
      if (rp < 0 || rp > rows - 0.02) {
        continue;
      }

      if (lead && rp >= 1) {
        continue;
      } // leader pass only repaints rows overlapping slot 01

      const ry = top + rp * rowH, dy = ry + rowH / 2;
      const alpha = E.clamp01(rows - rp);
      const sc = S[i], dc = t - sc.last;
      ctx.globalAlpha = alpha;
      // flag tag
      const fsz = Math.min(24, rowH * 0.44);
      const fx = x + 34 + fsz * 0.75;
      const btex = o.country ? G.flagTex(F.teams[i].cc) : null;
      if (btex) {
        G.drawTeamLogo(ctx, fx, dy - fsz * 0.12, fsz, {
          tex: btex,
          pole: pt.pole,
          t,
          phase: i * 0.7,
          amp: 0.07,
          shade: 0.6,
          poleLen: 0.3,
          stroke: G.rgba(C.night, 0.18),
          strokeW: 1
        });
      } else {
        G.drawTeamLogo(ctx, fx, dy - fsz * 0.12, fsz, {
          cloth: pt.flag,
          pole: pt.pole,
          text: F.teams[i].tag,
          textColor: pt.flagText,
          t,
          phase: i * 0.7,
          amp: 0.07,
          shade: 0.6,
          poleLen: 0.3
        });
      }

      const nx = fx + fsz * 0.75 + 14;
      const nameMaxWidth = Math.max(24, x + w - scoreW - 26 - nx);
      const nameSize = rowH * 0.42;
      G.font(ctx, 'BC', 600, nameSize, 0.4);
      const nameWidth = ctx.measureText(F.teams[i].name).width;
      const fittedNameSize = nameWidth > nameMaxWidth
        ? Math.max(10, Math.floor(nameSize * (nameMaxWidth / nameWidth)))
        : nameSize;
      G.font(ctx, 'BC', 600, fittedNameSize, 0.4);
      ctx.fillStyle = pt.text;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.save();
      ctx.beginPath();
      ctx.rect(nx, ry, nameMaxWidth, rowH);
      ctx.clip();
      ctx.fillText(F.teams[i].name, nx, dy + 1);
      ctx.restore();
      // score
      G.font(ctx, 'SG', 700, fs);
      ctx.textBaseline = 'alphabetic';
      const dir = sc.lastD >= 0 ? 1 : -1;
      G.rollText(ctx, scoreTxt(sc.score), scoreTxt(sc.prev), dc / 0.45, x + w, dy + fs * 0.36, fs, pt.score, 'right', dir);
      // bars (omitted inside the solid citron leader pill so nothing clips its rounded edge)
      if (o.mode === 'bars' && !lead) {
        const bx = nx, bw = x + w - nx, fr = E.clamp01((sc.score - lo) / (hi - lo || 1));
        const barH = rowH < 42 ? 2.5 : 3;
        const barY = ry + rowH - (rowH < 42 ? 5.5 : 7);
        ctx.fillStyle = pt.track;
        ctx.fillRect(bx, barY, bw, barH);
        ctx.fillStyle = dc >= 0 && dc < 0.6 ? G.mix(pt.bar, C.citron, 1 - dc / 0.6) : pt.bar;
        ctx.fillRect(bx, barY, bw * fr, barH);
      }

      if (o.mode === 'spark' && o.spark) {
        const sp = o.spark[i], sw = 92, sh = rowH * 0.36, sx = x + w - scoreW - 26 - sw - 70, sy = dy - sh / 2;
        let a = Infinity, b = -Infinity;
        for (const v of sp) {
          a = Math.min(a, v);
          b = Math.max(b, v);
        }
        const span = Math.max(40, b - a), mid = (a + b) / 2;
        ctx.strokeStyle = pt.spark;
        ctx.lineWidth = 1.6;
        ctx.lineJoin = 'round';
        ctx.beginPath();
        sp.forEach((v, j) => {
          const px = sx + (j / (sp.length - 1)) * sw, py = sy + sh / 2 - ((v - mid) / span) * sh;
          j ? ctx.lineTo(px, py) : ctx.moveTo(px, py);
        });
        ctx.stroke();
        const lv = sp[sp.length - 1], ly = sy + sh / 2 - ((lv - mid) / span) * sh;
        ctx.fillStyle = pt.sparkDot;
        ctx.beginPath();
        ctx.arc(sx + sw, ly, 3 + 2 * E.clamp01(1 - dc / 0.5), 0, TAU);
        ctx.fill();
      }

      // ± chip
      if (dc >= 0 && dc < 1.35 && sc.streakN > 0) {
        const pos = sc.streak >= 0;
        const cc = lead ? (pos ? pt.chipPos : pt.chipNeg) : (pos ? pt.chipPos : pt.chipNeg);
        const ent = E.outBack((t - sc.streakStart) / 0.3, 2);
        const ex = 1 - E.inExpo((dc - 0.95) / 0.4);
        const pop = 1 + 0.2 * E.kick(dc, 1, 18, 7);
        const txt = G.fp(sc.streak);
        G.font(ctx, 'SG', 700, rowH * 0.3);
        const cw = ctx.measureText(txt).width + 18, ch = Math.round(rowH * 0.5);
        const cx = x + w - scoreW - 14 - cw / 2 + (1 - ent) * 24;
        ctx.save();
        ctx.globalAlpha = alpha * ex;
        ctx.translate(cx, dy);
        ctx.scale(ent * pop, ent * pop);
        ctx.fillStyle = cc[0];
        ctx.beginPath();
        ctx.roundRect(-cw / 2, -ch / 2, cw, ch, ch / 2);
        ctx.fill();
        ctx.fillStyle = cc[1];
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(txt, 0, 1);
        ctx.restore();
      }

      ctx.globalAlpha = 1;
    }
  };
  for (let r = 0; r < rows; r++) {
    const ry = top + r * rowH;
    G.font(ctx, 'PM', 500, 13);
    ctx.fillStyle = col.label;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(rowStart + r + 1).padStart(2, '0'), x, ry + rowH / 2 + 1);
    ctx.fillStyle = col.line;
    ctx.fillRect(x, ry + rowH - 1, w, 1);
  }
  paintRows(col.row, false);
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(x - 10, top + 3, w + 20, rowH - 6, (rowH - 6) / 2);
  ctx.fillStyle = col.leadBg;
  ctx.fill();
  ctx.clip();
  G.font(ctx, 'PM', 500, 13);
  ctx.fillStyle = col.lead.text;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(rowStart + 1).padStart(2, '0'), x, top + rowH / 2 + 1);
  paintRows(col.lead, true);
  ctx.restore();
  return top + rows * rowH;
};

/** night palette for the leaderboard */
K.boardColors = (o = {}) => ({
  label: G.rgba(C.light, 0.55),
  line: G.rgba(C.light, 0.09),
  leadBg: o.leadBg || C.citron,
  row: {
    flag: C.light,
    pole: C.peri,
    flagText: C.night,
    text: C.light,
    score: C.light,
    chipPos: [C.citron, C.night],
    chipNeg: [C.peri, C.night],
    track: G.rgba(C.light, 0.08),
    bar: C.peri,
    spark: G.rgba(C.peri, 0.95),
    sparkDot: C.citron,
    ...(o.row || {}),
  },
  lead: {
    flag: C.night,
    pole: C.deep,
    flagText: C.citron,
    text: C.night,
    score: C.night,
    chipPos: [C.night, C.citron],
    chipNeg: [C.deep, C.light],
    track: G.rgba(C.night, 0.15),
    bar: C.night,
    spark: C.night,
    sparkDot: C.night,
    ...(o.lead || {}),
  },
});

/* ---------- GCC info panel (right column) ---------- */
/** L: x, w, logoY, title:{size, y:[b1,b2,b3]}, subY, timer:{labelY, y, size, barY} | null,
   *  board:{y,rowH,rows,mode,title,spark}, dateY, colors */
K.fbBand = (ctx, F, cx, cy, o = {}) => {
  for (const fb of F.fb) {
    const k = G.motion === false ? 1 : F.t - fb.t;
    const inK = E.outExpo(k / 0.5), outK = E.inExpo((k - 2.7) / 0.5);
    const bw = o.w || 1040, bh = 150, bx = cx - bw / 2, by = cy - bh / 2;
    const x0 = bx + bw * outK, x1 = bx + bw * inK;
    if (x1 - x0 < 1) {
      continue;
    }

    ctx.fillStyle = G.rgba(C.night, 0.6 * (1 - outK) * inK);
    ctx.fillRect(0, 0, o.dimW || 1240, 1080);
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(x0, by, x1 - x0, bh, bh / 2);
    ctx.fillStyle = C.citron;
    ctx.fill();
    ctx.clip();
    const ty = E.outExpo((k - 0.12) / 0.55);
    const ftex = o.country ? G.flagTex(F.teams[fb.thief].cc) : null;
    if (ftex) {
      G.drawTeamLogo(ctx, bx + 108, cy - 10 + (1 - ty) * 90, 62, {
        tex: ftex,
        pole: C.night,
        t: F.t * 1.4,
        amp: 0.14,
        shade: 0.6,
        stroke: C.night,
        strokeW: 2
      });
    } else {
      G.drawTeamLogo(ctx, bx + 108, cy - 10 + (1 - ty) * 90, 62, {
        cloth: C.night,
        pole: C.night,
        t: F.t * 1.4,
        amp: 0.14,
        text: F.teams[fb.thief].tag,
        textColor: C.citron,
        shade: 0.5
      });
    }

    G.font(ctx, 'BC', 800, 88, 0.8);
    ctx.fillStyle = C.night;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    const titleX = bx + 176;
    const titleW = ctx.measureText('FIRST BLOOD').width;
    ctx.fillText('FIRST BLOOD', titleX, cy + 32 + (1 - ty) * 110);

    const rightX = bx + bw - 56;
    const maxRightW = Math.max(160, rightX - (titleX + titleW + 28));
    const ty2 = E.outExpo((k - 0.3) / 0.55);
    ctx.textAlign = 'right';

    const svcTxt = `SERVICE  ${F.services[fb.service].name}`;
    G.font(ctx, 'PM', 500, 15, 0.8);
    const svcW = ctx.measureText(svcTxt).width;
    if (svcW > maxRightW) {
      G.font(ctx, 'PM', 500, Math.max(11, Math.floor(15 * (maxRightW / svcW))), 0.4);
    }

    ctx.fillText(svcTxt, rightX, cy - 22 + (1 - ty2) * 90);

    const thiefTxt = F.teams[fb.thief].name;
    G.font(ctx, 'BC', 700, 36, 0.4);
    const thiefW = ctx.measureText(thiefTxt).width;
    if (thiefW > maxRightW) {
      G.font(ctx, 'BC', 700, Math.max(20, Math.floor(36 * (maxRightW / thiefW))), 0.2);
    }

    ctx.fillText(thiefTxt, rightX, cy + 18 + (1 - ty2) * 90);

    const vicTxt = `← ${F.teams[fb.victim].name}`;
    G.font(ctx, 'PM', 400, 14);
    const vicW = ctx.measureText(vicTxt).width;
    if (vicW > maxRightW) {
      G.font(ctx, 'PM', 400, Math.max(11, Math.floor(14 * (maxRightW / vicW))));
    }

    ctx.fillText(vicTxt, rightX, cy + 44 + (1 - ty2) * 90);
    ctx.restore();
  }
};

/** citron takeover of the right panel */
