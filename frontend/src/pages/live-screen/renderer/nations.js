/* Variant I — NATIONS: clean single flag circle (no extra inner/outer guide rings),
 * round timer & round counter in center, GCC title + full standings table on the right,
 * and full element-by-element staggered broadcast transitions (enter / steady / exit). */
import { G } from './shared.js';
import './brand.js';
import './flagkit.js';
import './textures.js';
import { staggerVis } from './motion.js';

const C = G.C;
const E = G.E;
const K = G.K;
const CX = 640;
const CY = 556;
const R = 300;
const PX = 1290;
const PW = 526;
const TAU = Math.PI * 2;

function drawMemory(ctx, F, P, alpha, cx = CX, cy = CY) {
  const heat = F.tl.heat(F.t, 9);
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.lineCap = 'round';
  for (let th = 0; th < F.N; th++) {
    for (let v = 0; v < F.N; v++) {
      const h = heat[th][v];
      if (h < 0.03) {
        continue;
      }

      const q = G.chord(P, cx, cy, v, th, 0.16, 30);
      ctx.strokeStyle = G.rgba(C.peri, Math.min(0.4, 0.05 + h * 0.12) * alpha);
      ctx.lineWidth = Math.min(6, 1 + h * 1.4);
      ctx.beginPath();
      ctx.moveTo(q.a.x, q.a.y);
      ctx.quadraticCurveTo(q.c.x, q.c.y, q.b.x, q.b.y);
      ctx.stroke();
    }
  }
  ctx.restore();
}

/** Center round timer: depleting citron arc + rolling mm:ss + "ROUND X / Y" */
function drawCenter(ctx, F, kCenter, cx = CX, cy = CY) {
  if (kCenter <= 0.002) {
    return;
  }

  ctx.save();
  ctx.globalAlpha = kCenter;
  const sc = 0.91 + 0.09 * kCenter;
  ctx.translate(cx, cy);
  ctx.scale(sc, sc);
  ctx.translate(-cx, -cy);

  const r = 118;
  const L = F.roundLen;
  const k0 = F.since;
  const frac = F.clockAvailable === false ? 0 : F.remaining / L;
  const f = (k0 < 0.7 ? frac * E.outExpo(k0 / 0.7) : frac) * kCenter;

  ctx.fillStyle = G.rgba(C.night, 0.85);
  ctx.beginPath();
  ctx.arc(cx, cy, r - 14, 0, TAU);
  ctx.fill();

  ctx.lineCap = 'round';
  ctx.strokeStyle = G.rgba(C.light, 0.12);
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, TAU);
  ctx.stroke();

  ctx.strokeStyle = C.citron;
  ctx.lineWidth = 8;
  if (f > 0.002) {
    ctx.beginPath();
    ctx.arc(cx, cy, r, -Math.PI / 2, -Math.PI / 2 + TAU * f);
    ctx.stroke();
    const a = -Math.PI / 2 + TAU * f;
    ctx.fillStyle = C.light;
    ctx.beginPath();
    ctx.arc(cx + Math.cos(a) * r, cy + Math.sin(a) * r, 3, 0, TAU);
    ctx.fill();
  }

  ctx.lineCap = 'butt';
  const tr = F.clockAvailable === false ? {
    cur: '–:––',
    prev: '–:––',
    k: 1,
  } : G.timerRoll(F.remaining, L, F.clockPaused);
  G.font(ctx, 'SG', 700, 66);
  ctx.textBaseline = 'alphabetic';
  G.rollText(ctx, tr.cur, tr.prev, tr.k, cx, cy + 8, 66, C.light, 'center');

  const cur = F.round > 0 ? String(F.round) : '–';
  const prev = F.prevRound > 0 ? String(F.prevRound) : '–';
  const total = F.totalRounds ? ` / ${F.totalRounds}` : '';
  G.font(ctx, 'PM', 500, 13, 2.2);
  const label = 'ROUND ';
  const lw = ctx.measureText(label).width;
  G.font(ctx, 'PM', 600, 17, 1);
  const tw = ctx.measureText(cur + total).width;
  const x0 = cx - (lw + tw) / 2;
  const y = cy + 46;

  G.font(ctx, 'PM', 500, 13, 2.2);
  ctx.fillStyle = G.rgba(C.light, 0.6);
  ctx.textAlign = 'left';
  ctx.fillText(label, x0, y);

  G.font(ctx, 'PM', 600, 17, 1);
  const k = cur !== prev && k0 < 0.8 ? k0 / 0.45 : 1;
  const cw = G.rollText(ctx, cur, prev, k, x0 + lw, y, 17, C.citron, 'left');
  ctx.fillStyle = G.rgba(C.light, 0.85);
  ctx.textAlign = 'left';
  ctx.fillText(total, x0 + lw + cw, y);

  ctx.restore();
}

/** Staggered ring of waving country flags + labels */
function drawFlagNodesStaggered(ctx, F, P, big, transition, cx = CX, cy = CY, radius = R) {
  const N = F.N;
  const t = F.t;
  const groups = K.flagGroups(F);
  const sFlag = 36 - 9.5 * big;
  const nameSize = 23 - 6 * big;
  const statSize = 14 - 2 * big;
  const labelR = radius + 62 - 7 * big;

  for (let i = 0; i < N; i++) {
    const fracI = i / Math.max(1, N);
    const kNode = staggerVis(
      transition,
      0.12 + fracI * 0.36, 0.46 + fracI * 0.36,
      0.20 + fracI * 0.36, 0.56 + fracI * 0.36,
    );
    if (kNode <= 0.002) {
      continue;
    }

    const p0 = P[i];
    const pull = (1 - kNode) * 22;
    const px = p0.x - p0.cos * pull;
    const py = p0.y - p0.sin * pull;
    const nodeScale = 0.86 + 0.14 * kNode;

    const dIn = t - F.lastIn[i];
    const dOut = t - F.lastOut[i];
    const g = groups[i];

    ctx.save();
    ctx.globalAlpha = kNode;

    if (g) {
      const k = (t - g.last) / 1.3;
      const r = 64 + 6 * E.kick(t - g.last, 1, 14, 6);
      ctx.strokeStyle = G.rgba(C.light, 0.32 * (1 - k * k) * kNode);
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(px, py, r, 0, TAU);
      ctx.stroke();
    }

    if (dOut >= 0 && dOut < 0.9) {
      const k = dOut / 0.9;
      ctx.strokeStyle = G.rgba(C.peri, 0.8 * (1 - k) * kNode);
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(px, py, 34 + 30 * E.outCubic(k), 0, TAU);
      ctx.stroke();
    }

    if (dIn >= 0 && dIn < 1.0) {
      const k = dIn;
      ctx.strokeStyle = G.rgba(C.citron, (1 - k) * kNode);
      ctx.lineWidth = 7 * (1 - k) + 0.5;
      ctx.beginPath();
      ctx.arc(px, py, 34 + 72 * E.outExpo(k), 0, TAU);
      ctx.stroke();
      for (let n = 0; n < 8; n++) {
        const a = p0.a + (n / 8) * TAU + 0.4;
        const rr = 44 + 72 * E.outExpo(k);
        ctx.fillStyle = G.rgba(C.citron, (1 - k) * kNode);
        ctx.beginPath();
        ctx.arc(px + Math.cos(a) * rr, py + Math.sin(a) * rr, 3.2 * (1 - k), 0, TAU);
        ctx.fill();
      }
    }

    const hot = dIn >= 0 ? E.clamp01(1 - dIn / 0.8) : 0;
    const leak = dOut >= 0 ? E.clamp01(1 - dOut / 0.6) : 0;
    const sc = (1 + E.kick(dIn, 0.2, 16, 6)) * nodeScale;
    const raise = E.kick(dIn, sFlag * 0.26, 12, 5);
    const dip = E.kick(dOut, sFlag * 0.1, 30, 9);
    const shake = E.kick(dOut, 4, 42, 9);

    ctx.save();
    ctx.translate(px + shake, py + dip);
    ctx.scale(sc, sc);
    const tex = G.flagTex(F.teams[i].cc);
    if (tex) {
      G.drawFlag(ctx, 0, 0, sFlag, {
        tex,
        tint: hot > 0 ? [C.citron, 0.75 * hot] : [C.peri, 0.6 * leak],
        pole: C.light,
        t,
        phase: i * 0.7,
        amp: 0.09 + 0.08 * hot,
        raise,
        shade: 0.9,
        stroke: hot > 0.02 ? G.rgba(C.citron, hot) : G.rgba(C.light, 0.18),
        strokeW: hot > 0.02 ? 3 : 1,
      });
    } else {
      G.drawFlag(ctx, 0, 0, sFlag, {
        cloth: C.light,
        pole: C.peri,
        text: F.teams[i].tag,
        textColor: C.night,
        t,
        phase: i * 0.7,
      });
    }

    ctx.restore();

    G.drawRingLabel(ctx, p0, cx, cy, labelR - pull * 0.7, F.teams[i], F.stats[i], {
      name: C.light,
      stat: G.rgba(C.light, 0.6),
      nameSize,
      statSize,
    });

    if (g) {
      const k = (t - g.last) / 1.3;
      const lx = cx + p0.cos * (radius - 92);
      const ly = cy + p0.sin * (radius - 92) - 22 * E.outCubic(k);
      const pop = 1 + E.kick(t - g.last, 0.4, 18, 7);
      const ap = E.outBack(Math.min(1, (t - g.first) / 0.25), 2.4);
      ctx.save();
      ctx.globalAlpha = (1 - k * k) * kNode;
      ctx.translate(lx, ly);
      ctx.scale(pop * ap, pop * ap);
      const txt = `+${g.n}`;
      G.font(ctx, 'SG', 700, 28);
      const tw = ctx.measureText(txt).width;
      const fw = 22;
      const tot = tw + 8 + fw;
      ctx.fillStyle = C.citron;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(txt, -tot / 2, 1);
      G.miniFlag(ctx, -tot / 2 + tw + 8 + fw / 2 + 2, -3, 13, C.citron, C.light, t, i);
      ctx.restore();
    }

    ctx.restore();
  }
}

/** Logo + two-line title in one compact row */
function drawHeader(ctx, kHead) {
  if (kHead <= 0.002) {
    return;
  }

  ctx.save();
  ctx.globalAlpha = kHead;
  ctx.translate(0, -18 * (1 - kHead));

  const x = PX;
  const ly = 64;
  const lh = 46;
  const lw = G.drawLogo(ctx, x + 4, ly, lh, C.light);
  const tx = x + 4 + lw + 30;
  const avail = x + 4 + PW - tx;

  ctx.fillStyle = G.rgba(C.light, 0.18);
  ctx.fillRect(tx - 15, ly + 2, 1, lh - 4);
  G.font(ctx, 'BC', 800, 100, 0);
  const w1 = ctx.measureText('GLOBAL CODING CHAMPIONSHIP').width / 100;
  const fs = Math.min(27, Math.floor(avail / w1));
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  G.font(ctx, 'BC', 800, fs, 0);
  ctx.fillStyle = C.light;
  ctx.fillText('GLOBAL CODING CHAMPIONSHIP', tx, ly + lh * 0.5);
  G.font(ctx, 'BC', 300, fs, 0);
  ctx.fillStyle = C.citron;
  ctx.fillText('CYBERSECURITY', tx, ly + lh * 0.5 + fs * 0.98);

  ctx.restore();
}

export function nationsStandingsLayout(teamCount) {
  const y = 158;
  const rowH = Math.min(52, Math.floor((1040 - y - 18) / Math.max(1, teamCount)));
  return {
    x: PX + 4,
    y,
    w: PW,
    rowH,
    top: y + 18,
  };
}

/** Staggered standings leaderboard panel (row-by-row cascade on enter/exit) */
function drawPanelStaggered(ctx, F, opts, transition) {
  const kHead = staggerVis(transition, 0.16, 0.52, 0.18, 0.54);
  drawHeader(ctx, kHead);

  const rows = Math.min(opts.rowCount || F.N, F.N);
  const { x, y, w, rowH, top } = nationsStandingsLayout(rows);
  if (!transition || transition.mode === 'steady') {
    K.drawScoreBoard(ctx, F, {
      x,
      y,
      w,
      rowH,
      rows,
      rowStart: opts.rowStart || 0,
      mode: 'bars',
      title: 'STANDINGS / TOTAL SCORE',
      colors: K.boardColors(),
      country: true,
    });
    return;
  }

  // Staggered row-by-row cascade during enter/exit
  const col = K.boardColors();
  const S = F.scores;
  const t = F.t;
  const fs = Math.min(20, rowH * 0.42);
  let lo = Infinity;
  let hi = -Infinity;
  for (const s of S) {
    if (s.score < lo) {
      lo = s.score;
    }

    if (s.score > hi) {
      hi = s.score;
    }
  }
  lo = Math.min(lo, hi * 0.72);
  G.font(ctx, 'SG', 700, fs);
  const scoreW = ctx.measureText(hi.toFixed(1)).width;

  const slotVis = (slotIndex) => {
    const frac = E.clamp01(slotIndex / Math.max(1, rows - 1));
    return staggerVis(
      transition,
      0.22 + frac * 0.36, 0.56 + frac * 0.36,
      0.00 + frac * 0.32, 0.32 + frac * 0.32,
    );
  };

  const kColHead = staggerVis(transition, 0.20, 0.50, 0.12, 0.44);
  if (kColHead > 0.002) {
    ctx.save();
    ctx.globalAlpha = kColHead;
    ctx.translate((1 - kColHead) * 20, 0);
    G.font(ctx, 'PM', 500, 12, 1.8);
    ctx.fillStyle = col.label;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText('STANDINGS / TOTAL SCORE', x, y + 6);
    ctx.textAlign = 'right';
    ctx.fillText('PTS', x + w, y + 6);
    ctx.restore();
  }

  for (let r = 0; r < rows; r++) {
    const kv = slotVis(r);
    if (kv <= 0.002) {
      continue;
    }

    const ry = top + r * rowH;
    ctx.save();
    ctx.globalAlpha = kv;
    ctx.translate((1 - kv) * 28, 0);
    G.font(ctx, 'PM', 500, 13);
    ctx.fillStyle = col.label;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(r + 1).padStart(2, '0'), x, ry + rowH / 2 + 1);
    ctx.fillStyle = col.line;
    ctx.fillRect(x, ry + rowH - 1, w, 1);
    ctx.restore();
  }

  const paintRows = (pt, lead) => {
    for (let i = 0; i < F.N; i++) {
      const rp = F.scoreRank[i];
      if (rp > rows - 0.02) {
        continue;
      }

      if (lead && rp >= 1) {
        continue;
      }

      const kv = lead ? slotVis(0) : slotVis(rp);
      if (kv <= 0.002) {
        continue;
      }

      const ry = top + rp * rowH;
      const dy = ry + rowH / 2;
      const alpha = E.clamp01(rows - rp) * kv;
      const sc = S[i];
      const dc = t - sc.last;
      const dx = lead ? 0 : (1 - kv) * 32;

      ctx.save();
      ctx.globalAlpha = alpha;
      if (dx) {
        ctx.translate(dx, 0);
      }

      const fsz = Math.min(24, rowH * 0.44);
      const fx = x + 34 + fsz * 0.75;
      const btex = G.flagTex(F.teams[i].cc);
      if (btex) {
        G.drawFlag(ctx, fx, dy - fsz * 0.12, fsz, {
          tex: btex,
          pole: pt.pole,
          t,
          phase: i * 0.7,
          amp: 0.07,
          shade: 0.6,
          poleLen: 0.3,
          stroke: G.rgba(C.night, 0.18),
          strokeW: 1,
        });
      } else {
        G.drawFlag(ctx, fx, dy - fsz * 0.12, fsz, {
          cloth: pt.flag,
          pole: pt.pole,
          text: F.teams[i].tag,
          textColor: pt.flagText,
          t,
          phase: i * 0.7,
          amp: 0.07,
          shade: 0.6,
          poleLen: 0.3,
        });
      }

      const nx = fx + fsz * 0.75 + 14;
      G.font(ctx, 'BC', 600, rowH * 0.42, 0.4);
      ctx.fillStyle = pt.text;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(F.teams[i].name, nx, dy + 1);

      G.font(ctx, 'SG', 700, fs);
      ctx.textBaseline = 'alphabetic';
      const dir = sc.lastD >= 0 ? 1 : -1;
      G.rollText(ctx, sc.score.toFixed(1), sc.prev.toFixed(1), dc / 0.45, x + w, dy + fs * 0.36, fs, pt.score, 'right', dir);

      if (!lead) {
        const bx = nx;
        const bw = x + w - nx;
        const fr = E.clamp01((sc.score - lo) / (hi - lo || 1)) * kv;
        const barH = rowH < 42 ? 2.5 : 3;
        const barY = ry + rowH - (rowH < 42 ? 5.5 : 7);
        ctx.fillStyle = pt.track;
        ctx.fillRect(bx, barY, bw, barH);
        ctx.fillStyle = dc >= 0 && dc < 0.6 ? G.mix(pt.bar, C.citron, 1 - dc / 0.6) : pt.bar;
        ctx.fillRect(bx, barY, bw * fr, barH);
      }

      if (dc >= 0 && dc < 1.35 && sc.streakN > 0) {
        const pos = sc.streak >= 0;
        const cc = pos ? pt.chipPos : pt.chipNeg;
        const ent = E.outBack((t - sc.streakStart) / 0.3, 2);
        const ex = 1 - E.inExpo((dc - 0.95) / 0.4);
        const pop = 1 + 0.2 * E.kick(dc, 1, 18, 7);
        const txt = G.fp(sc.streak);
        G.font(ctx, 'SG', 700, rowH * 0.3);
        const cw = ctx.measureText(txt).width + 18;
        const ch = Math.round(rowH * 0.5);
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

      ctx.restore();
    }
  };

  paintRows(col.row, false);
  const kLead = slotVis(0);
  if (kLead > 0.002) {
    ctx.save();
    ctx.globalAlpha = kLead;
    ctx.translate((1 - kLead) * 32, 0);
    ctx.beginPath();
    ctx.roundRect(x - 10, top + 3, w + 20, rowH - 6, (rowH - 6) / 2);
    ctx.fillStyle = col.leadBg;
    ctx.fill();
    ctx.clip();
    G.font(ctx, 'PM', 500, 13);
    ctx.fillStyle = col.lead.text;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText('01', x, top + rowH / 2 + 1);
    paintRows(col.lead, true);
    ctx.restore();
  }
}

export function drawNations(ctx, F, o = {}) {
  G.motion = o.motion !== false;
  if (!F.N) {
    return;
  }

  const transition = o.transition;
  const cx = o.cx ?? CX;
  const cy = o.cy ?? CY;
  const radius = o.radius ?? R;
  ctx.save();
  if (!o.skipBg && (!o.part || o.part === 'full')) {
    K.bg(ctx, {
      grid: 0,
    });
  }

  if (o.part !== 'panel') {
    const P = G.ring(F.N, cx, cy, radius);
    const big = E.clamp01((F.N - 12) / 10);

    // Clean single flag ring — NO dim gray inner or outer guide circles!
    const kRing = staggerVis(transition, 0.00, 0.38, 0.56, 1.00);
    if (kRing > 0.002) {
      ctx.save();
      ctx.globalAlpha = kRing;
      const sc = 0.94 + 0.06 * kRing;
      ctx.translate(cx, cy);
      ctx.scale(sc, sc);
      ctx.translate(-cx, -cy);
      K.drawGuides(ctx, F, cx, cy, radius, {
        ticks: false,
        guides: [],
      });
      ctx.restore();
    }

    const kFlow = staggerVis(transition, 0.38, 0.86, 0.04, 0.46);
    if (kFlow > 0.002) {
      ctx.save();
      ctx.globalAlpha = kFlow;
      drawMemory(ctx, F, P, kFlow, cx, cy);
      K.drawNewRoundSweep(ctx, F, cx, cy, radius);
      K.drawComets(ctx, F, P, cx, cy, {
        headS: 15 - 3 * big,
        tail: C.peri,
        width: 7 - 2 * big,
        country: true,
      });
      ctx.restore();
    }

    if (!o.noCenter) {
      const kCenter = staggerVis(transition, 0.08, 0.48, 0.16, 0.58);
      drawCenter(ctx, F, kCenter, cx, cy);
    }

    drawFlagNodesStaggered(ctx, F, P, big, transition, cx, cy, radius);
  }

  if (o.part !== 'map') {
    drawPanelStaggered(ctx, F, o, transition);
  }

  if (o.part !== 'panel' && !o.noFb) {
    const kFb = staggerVis(transition, 0.30, 0.70, 0.00, 0.35);
    if (kFb > 0.002) {
      ctx.save();
      ctx.globalAlpha = kFb;
      K.fbBand(ctx, F, cx, cy, {
        country: true,
        dimW: o.dimW ?? (o.part === 'map' ? 1920 : 1240),
      });
      ctx.restore();
    }
  }

  ctx.restore();
}

export function drawFlagsRing(ctx, F, o = {}) {
  drawNations(ctx, F, {
    ...o,
    part: 'map',
    noCenter: true,
    noFb: true,
    cx: o.cx ?? 960,
    cy: o.cy ?? 540,
    radius: o.radius ?? 344,
    dimW: o.dimW ?? 1920,
  });
}
