import { G } from './shared.js';
import './brand.js';
import './flagkit.js';
import './textures.js';
import { statusStyle } from './motion.js';

const C = G.C, E = G.E, K = G.K;
const TAU = Math.PI * 2;
const SCX = 1380, SCY = 540, SR = 322;

/* ---------- Easing curves (strong ease-out on enter, brisk ease on exit) ---------- */
const seg = (t, a, b) => E.clamp01((t - a) / Math.max(1e-6, b - a));
// cubic-bezier(0.23, 1, 0.32, 1)-like strong quintic/quartic ease-out for entrances
const easeEnter = (x) => {
  const u = E.clamp01(x);
  return 1 - Math.pow(1 - u, 3.6);
};
// Brisk non-sluggish exit curve (starts moving immediately, settles cleanly to 0)
const easeExit = (x) => {
  const u = E.clamp01(x);
  return 1 - (u * u * (2.2 - 1.2 * u));
};

/** Visibility helper for an element that enters [in0..in1] and exits [out0..out1] */
function spotVis(st, in0, in1, out0, out1) {
  if (st <= in0 || st >= out1) {
    return 0;
  }

  if (st >= in1 && st <= out0) {
    return 1;
  }

  if (st < in1) {
    return easeEnter(seg(st, in0, in1));
  }

  return easeExit(seg(st, out0, out1));
}

/** Directional offset sign: -1 / +1 depending on whether entering or exiting */
const spotPhase = (st, mid = 18) => (st < mid ? 1 : -1);

const RED = '#FF3355';
const RED_HI = '#FF6B85';

/** Compute periodic red-glow intensity for tracked team `tid`, its services, and direct rivals when flags are lost */
function teamLeakState(F, tid) {
  const t = F.t;
  const S = F.services.length || 4;
  const svcLeak = new Array(S).fill(0);
  const rivalRecvLoss = new Array(F.N).fill(-1e9); // rival stole a flag FROM `tid` (arrival time)
  const rivalGaveSteal = new Array(F.N).fill(-1e9); // `tid` stole a flag FROM rival (depart time)
  let activeFlight = 0;
  let lastLand = -1e9;
  let lossCount = 0, lossFirst = 1e9, lossLast = -1e9;

  for (const e of F.tl.events) {
    if (e.thief === tid && e.t0 <= t && e.t0 > rivalGaveSteal[e.victim]) {
      rivalGaveSteal[e.victim] = e.t0;
    }

    if (e.victim !== tid) {
      continue;
    }

    if (e.t0 > t) {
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
    } else
      if (t - e.ta < 0.85) {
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
    last: lossLast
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
    lossGroup
  };
}

/** Ring label on Team Spotlight with red-highlighted lost-flag counter (glowing red on active loss) */
function drawSpotRingLabel(ctx, p, cx, cy, rLabel, team, stat, leak, nameSize = 17, statSize = 13, maxNameWidth = Infinity) {
  const lx = cx + p.cos * rLabel, ly = cy + p.sin * rLabel;
  let align = 'center', dy = 0;
  if (p.cos > 0.28) {
    align = 'left';
  } else
    if (p.cos < -0.28) {
      align = 'right';
    }

  if (align === 'center') {
    dy = p.sin < 0 ? -18 : 14;
  }

  ctx.textBaseline = 'middle';
  G.font(ctx, 'BC', 600, nameSize, 0.6);
  const measuredNameWidth = ctx.measureText(team.name).width;
  const fittedNameSize = measuredNameWidth > maxNameWidth
    ? Math.max(10, Math.floor(nameSize * (maxNameWidth / measuredNameWidth)))
    : nameSize;
  G.font(ctx, 'BC', 600, fittedNameSize, 0.6);
  ctx.fillStyle = G.rgba(C.light, 0.86);
  ctx.textAlign = align;
  ctx.fillText(team.name, lx, ly + dy - 10);

  G.font(ctx, 'PM', 500, statSize, 0.4);
  const sUp = `▲${stat.stolen}`;
  const sDn = `▼${stat.lost}`;
  const wUp = ctx.measureText(sUp).width;
  const gapW = ctx.measureText('  ').width;
  const wDn = ctx.measureText(sDn).width;
  const tot = wUp + gapW + wDn;
  const x0 = align === 'left' ? lx : (align === 'right' ? lx - tot : lx - tot / 2);
  const sy = ly + dy + 11;

  ctx.textAlign = 'left';
  ctx.fillStyle = C.citron;
  ctx.fillText(sUp, x0, sy);

  ctx.save();
  if (leak > 0.02) {
    ctx.shadowColor = G.rgba(RED, 0.9 * leak);
    ctx.shadowBlur = 12 * leak;
    ctx.fillStyle = RED_HI;
  } else {
    ctx.fillStyle = stat.lost > 0 ? C.loss : G.rgba(C.light, 0.42);
  }

  ctx.fillText(sDn, x0 + wUp + gapW, sy);
  ctx.restore();
}

/* ============================================================================
   * 2. TEAM SPOTLIGHT WITH STAGGERED ELEMENT CHOREOGRAPHY
   * ============================================================================ */
function drawSpotlightStaggered(ctx, F, tid, st, opts) {
  const t = F.t;
  const team = F.teams[tid];
  const scoreObj = F.scores[tid];
  const stat = F.stats[tid];
  const svcs = F.serviceState[tid];
  const rank = Math.round(F.scoreRank[tid]) + 1;
  const tex = G.flagTex(team.cc);
  const dir = spotPhase(st, 18); // +1 while entering, -1 while exiting
  const lk = teamLeakState(F, tid);

  // A. Clean single guide ring on the right (no radial orb blob)
  const kRings = spotVis(st, 10.58, 11.16, 25.22, 25.74);
  if (opts.part !== 'panel' && kRings > 0.002) {
    ctx.save();
    ctx.globalAlpha = kRings;
    const sc = 0.93 + 0.07 * kRings;
    ctx.translate(SCX, SCY);
    ctx.scale(sc, sc);
    ctx.translate(-SCX, -SCY);
    K.drawGuides(ctx, F, SCX, SCY, SR, {
      ticks: false,
      guides: [],
      ringAlpha: 0.22
    });
    ctx.restore();
  }

  if (opts.part !== 'map') {
    // B. LEFT COLUMN: Open minimalist editorial layout (zero nested boxes)
    const lx = 88, lw = 732;
    const hairline = G.rgba(C.light, 0.13);
    const hairlineStrong = G.rgba(C.light, 0.22);

    // B1. Hero Team Identity (y = 88..252) — waving flag directly on #0D0A33, no double box
    const kHero = spotVis(st, 10.66, 11.16, 24.94, 25.44);
    if (kHero > 0.002) {
      const hy0 = 88;
      ctx.save();
      ctx.globalAlpha = kHero;
      ctx.translate(0, dir * 18 * (1 - kHero));

      if (lk.hubGlow > 0.02) {
        const hg = ctx.createRadialGradient(lx + 72, hy0 + 82, 8, lx + 72, hy0 + 82, 86);
        hg.addColorStop(0, G.rgba(RED, 0.34 * lk.hubGlow));
        hg.addColorStop(1, G.rgba(RED, 0));
        ctx.fillStyle = hg;
        ctx.beginPath();
        ctx.arc(lx + 72, hy0 + 82, 86, 0, TAU);
        ctx.fill();
      }

      if (tex) {
        G.drawTeamLogo(ctx, lx + 72, hy0 + 82, 74, {
          tex,
          tint: lk.hubGlow > 0.02 ? [RED, 0.32 * lk.hubGlow] : null,
          pole: C.light,
          t,
          phase: tid * 0.7,
          amp: 0.075,
          shade: 0.85,
          poleLen: 0.42,
          stroke: lk.hubGlow > 0.04 ? G.rgba(RED_HI, 0.35 + 0.55 * lk.hubGlow) : G.rgba(C.light, 0.22),
          strokeW: lk.hubGlow > 0.04 ? 2.2 : 1.4,
        });
      } else {
        G.drawTeamLogo(ctx, lx + 72, hy0 + 82, 74, {
          cloth: C.blue,
          pole: C.light,
          text: team.tag,
          textColor: C.light,
          t,
          phase: tid
        });
      }

      const hx = lx + 166;
      const rankStr = `RANK #${String(rank).padStart(2, '0')}`;
      G.font(ctx, 'PM', 600, 14, 1.4);
      ctx.fillStyle = rank <= 3 ? C.citron : C.peri;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      ctx.fillText(rankStr, hx, hy0 + 36);

      const rw = ctx.measureText(rankStr).width;
      G.font(ctx, 'PM', 500, 13, 1.4);
      ctx.fillStyle = G.rgba(C.light, 0.50);
      ctx.fillText(`OF ${F.N} TEAMS`, hx + rw + 18, hy0 + 36);

      // Auto-fit team name
      G.font(ctx, 'BC', 800, 88, 0);
      const nw = ctx.measureText(team.name).width;
      const nfs = nw > lw - 166 ? Math.floor(88 * ((lw - 166) / nw)) : 88;
      G.font(ctx, 'BC', 800, nfs, 0);
      ctx.fillStyle = C.light;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      ctx.fillText(team.name, hx, hy0 + 126);

      ctx.fillStyle = hairline;
      ctx.fillRect(lx, hy0 + 168, lw, 1);

      ctx.restore();
    }

    // B2. Three Flat Typographic KPI Columns (y = 278..388) — hairline dividers, no boxes
    const ky = 278, kh = 104;
    const w1 = 294, w2 = 224, w3 = lw - w1 - w2;
    const kpiVis = (idx) => spotVis(
      st,
      10.84 + idx * 0.075, 11.30 + idx * 0.075,
      24.70 + (2 - idx) * 0.065, 25.12 + (2 - idx) * 0.065
    );
    const withColAnim = (tx, kv, showDivider, fn) => {
      if (kv <= 0.002) {
        return;
      }

      ctx.save();
      ctx.globalAlpha = kv;
      ctx.translate(0, dir * 14 * (1 - kv));
      if (showDivider) {
        ctx.fillStyle = hairline;
        ctx.fillRect(tx, ky + 6, 1, kh - 12);
      }

      fn(kv);
      ctx.restore();
    };

    // KPI 1: Total Score + live delta chip
    withColAnim(lx, kpiVis(0), false, () => {
      G.font(ctx, 'PM', 500, 12, 1.4);
      ctx.fillStyle = G.rgba(C.light, 0.54);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      ctx.fillText('TOTAL SCORE', lx, ky + 22);
      const dc = t - scoreObj.last;
      const scoreText = scoreObj.score.toFixed(1);
      const prevText = scoreObj.prev.toFixed(1);
      G.font(ctx, 'SG', 700, 44);
      const digitW = ctx.measureText('0').width;
      const dotW = ctx.measureText('.').width;
      let estW = 0;
      for (const ch of scoreText) {
        estW += /[0-9]/.test(ch) ? digitW : ch === '.' ? dotW : ctx.measureText(ch).width;
      }

      const maxScoreW = w1 - 54;
      const sfs = estW > maxScoreW ? Math.floor(44 * (maxScoreW / estW)) : 44;
      G.font(ctx, 'SG', 700, sfs);
      const scoreW = G.rollText(ctx, scoreText, prevText, dc / 0.45, lx, ky + 80, sfs, C.citron, 'left', scoreObj.lastD >= 0 ? 1 : -1);
      G.font(ctx, 'PM', 500, 13, 1.0);
      ctx.fillStyle = G.rgba(C.light, 0.48);
      ctx.textAlign = 'left';
      ctx.fillText('PTS', lx + scoreW + 10, ky + 78);
      if (dc >= 0 && dc < 2.2 && scoreObj.streakN > 0) {
        const pos = scoreObj.streak >= 0;
        const chipTxt = G.fp(scoreObj.streak);
        G.font(ctx, 'SG', 700, 13);
        const cw = ctx.measureText(chipTxt).width + 16;
        ctx.fillStyle = pos ? C.citron : RED;
        ctx.beginPath();
        ctx.roundRect(lx + w1 - cw - 20, ky + 8, cw, 22, 11);
        ctx.fill();
        ctx.fillStyle = C.night;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(chipTxt, lx + w1 - cw / 2 - 20, ky + 19.5);
      }
    });

    // KPI 2: Round Flags
    const k2x = lx + w1;
    withColAnim(k2x, kpiVis(1), true, () => {
      const tx = k2x + 24;
      const available = w2 - 48;
      const stolenText = `+${stat.stolen}`;
      const lostText = `-${stat.lost}`;
      G.font(ctx, 'PM', 500, 12, 1.4);
      ctx.fillStyle = G.rgba(C.light, 0.54);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      ctx.fillText('FLAGS WON / LOST', tx, ky + 22);
      G.font(ctx, 'SG', 700, 34);
      const gap = 18;
      const fullWidth = ctx.measureText(stolenText).width + gap + ctx.measureText(lostText).width;
      const fontSize = fullWidth > available
        ? Math.max(18, Math.floor(34 * (available / fullWidth)))
        : 34;
      G.font(ctx, 'SG', 700, fontSize);
      ctx.fillStyle = C.citron;
      ctx.fillText(stolenText, tx, ky + 78);
      const plusW = ctx.measureText(stolenText).width;
      ctx.save();
      if (lk.hubGlow > 0.05) {
        ctx.shadowColor = G.rgba(RED, 0.6 * lk.hubGlow);
        ctx.shadowBlur = 12 * lk.hubGlow;
      }

      ctx.fillStyle = lk.hubGlow > 0.25 ? RED_HI : '#FF5C7A';
      ctx.fillText(lostText, tx + plusW + gap, ky + 78);
      ctx.restore();
    });

    // KPI 3: SLA weighted by the number of checks
    const k3x = k2x + w2;
    withColAnim(k3x, kpiVis(2), true, (kv) => {
      const tx = k3x + 24;
      const bw = w3 - 24;
      const avgSla = stat.sla;
      G.font(ctx, 'PM', 500, 12, 1.4);
      ctx.fillStyle = G.rgba(C.light, 0.54);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      ctx.fillText('SLA', tx, ky + 22);
      G.font(ctx, 'SG', 700, 34);
      ctx.fillStyle = C.light;
      ctx.fillText(avgSla == null ? '–' : `${avgSla.toFixed(1)}%`, tx, ky + 72);
      ctx.fillStyle = G.rgba(C.light, 0.12);
      ctx.fillRect(tx, ky + 88, bw, 4);
      ctx.fillStyle = avgSla >= 92 ? C.citron : C.peri;
      ctx.fillRect(tx, ky + 88, bw * ((avgSla ?? 0) / 100) * kv, 4);
    });

    // B3. Services Header + Flat Hairline Service Rows (y = 414..988)
    const kSvcHdr = spotVis(st, 11.02, 11.40, 24.66, 25.02);
    if (kSvcHdr > 0.002) {
      ctx.save();
      ctx.globalAlpha = kSvcHdr;
      ctx.translate(0, dir * 10 * (1 - kSvcHdr));
      ctx.fillStyle = hairline;
      ctx.fillRect(lx, 404, lw, 1);

      G.font(ctx, 'PM', 500, 12, 1.4);
      ctx.fillStyle = G.rgba(C.light, 0.54);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      ctx.fillText('SERVICES / CHECKER STATUS', lx, 444);
      ctx.textAlign = 'right';
      ctx.fillText('SLA / PTS', lx + lw, 444);

      ctx.fillStyle = hairlineStrong;
      ctx.fillRect(lx, 456, lw, 1);
      ctx.restore();
    }

    ctx.save();
    const S_LEN = F.services.length;
    const sy0 = 458;
    const availH = 540;
    const sh = Math.min(108, availH / Math.max(1, S_LEN));

    for (let s = 0; s < S_LEN; s++) {
      const kCard = spotVis(
        st,
        11.08 + s * 0.08, 11.54 + s * 0.08,
        24.38 + (S_LEN - 1 - s) * 0.065, 24.78 + (S_LEN - 1 - s) * 0.065
      );
      if (kCard <= 0.002) {
        continue;
      }

      const svc = F.services[s], info = svcs[s];
      const ry = sy0 + s * sh;
      const midY = ry + sh * 0.5;
      const stCol = statusStyle(info.status);
      const sLeak = lk.svcLeak[s] || 0;

      ctx.save();
      ctx.globalAlpha = kCard;
      ctx.translate(0, dir * 16 * (1 - kCard));

      if (sLeak > 0.03) {
        ctx.fillStyle = G.rgba(RED, 0.10 * sLeak);
        ctx.fillRect(lx, ry + 2, lw, sh - 4);
      }

      // Service name + checker message + flags
      const sx = lx + 14;
      G.font(ctx, 'BC', 700, 32, 0.5);
      ctx.fillStyle = C.light;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      ctx.fillText(svc.name, sx, midY - 2);

      G.font(ctx, 'PM', 500, 12, 0.4);
      ctx.fillStyle = C.citron;
      ctx.fillText(`+${info.stolen}`, sx, midY + 24);
      const stW = ctx.measureText(`+${info.stolen}`).width;
      ctx.fillStyle = info.lost > 0 || sLeak > 0.02 ? '#FF5C7A' : G.rgba(C.light, 0.45);
      ctx.fillText(`-${info.lost}`, sx + stW + 12, midY + 24);

      if (info.msg) {
        G.font(ctx, 'PM', 400, 12, 0.2);
        ctx.fillStyle = G.rgba(C.light, 0.50);
        ctx.fillText(info.msg.slice(0, 28), sx + stW + 58, midY + 24);
      }

      // Clean typographic status (no heavy capsule pill on every row)
      G.font(ctx, 'PM', 600, 13, 1.2);
      ctx.fillStyle = info.status === 'UP' ? C.citron : info.status === 'DOWN' ? '#FF5C7A' : stCol.bar;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(info.status, lx + 436, midY);

      // SLA % + PTS + slim SLA bar
      const rx = lx + lw;
      G.font(ctx, 'SG', 700, 22);
      ctx.fillStyle = C.light;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'alphabetic';
      ctx.fillText(info.sla == null ? '–' : `${info.sla.toFixed(1)}%`, rx, midY - 6);

      G.font(ctx, 'PM', 500, 12);
      ctx.fillStyle = G.rgba(C.light, 0.52);
      ctx.fillText(info.score == null ? '– PTS' : `${info.score.toFixed(1)} PTS`, rx, midY + 14);

      const bw = 186, bx = rx - bw;
      ctx.fillStyle = G.rgba(C.light, 0.12);
      ctx.fillRect(bx, midY + 26, bw, 4);
      ctx.fillStyle = stCol.bar;
      ctx.fillRect(bx, midY + 26, bw * ((info.sla ?? 0) / 100) * kCard, 4);

      // Row hairline
      ctx.fillStyle = sLeak > 0.04 ? G.rgba(RED_HI, 0.45) : hairline;
      ctx.fillRect(lx, ry + sh - 1, lw, 1);

      ctx.restore();
    }

    ctx.restore();
  }

  if (opts.part !== 'panel') {
    // C. RIGHT SIDE: Centered-Team Hub-and-Spoke Flag Circle
    const others = [];
    for (let i = 0; i < F.N; i++) {
      if (i !== tid) {
        others.push(i);
      }
    }
    const pos = new Array(F.N);
    pos[tid] = {
      x: SCX,
      y: SCY,
      a: -Math.PI / 2,
      cos: 0,
      sin: -1,
      center: true
    };
    const ringPts = G.ring(others.length, SCX, SCY, SR);
    others.forEach((teamIdx, k) => {
      pos[teamIdx] = ringPts[k];
    });

    const redGlowSprite = G.glow(RED, 96);

    // C1. Hub-and-spoke memory chords + live flying flag comets (outbound lost flags glow RED!)
    const kSpokes = spotVis(st, 11.42, 12.02, 24.42, 24.92);
    if (kSpokes > 0.002) {
      const heat = F.tl.heat(t, 9);
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.lineCap = 'round';
      for (let th = 0; th < F.N; th++) {
        for (let v = 0; v < F.N; v++) {
          const h = heat[th][v];
          if (h < 0.04) {
            continue;
          }

          const involves = th === tid || v === tid;
          const pa = pos[v], pb = pos[th];
          if (involves) {
            const mx = (pa.x + pb.x) / 2, my = (pa.y + pb.y) / 2;
            const dx = pb.x - pa.x, dy = pb.y - pa.y;
            const qx = mx - dy * 0.14, qy = my + dx * 0.14;
            const col = th === tid ? C.citron : RED;
            ctx.strokeStyle = G.rgba(col, Math.min(0.58, 0.12 + h * 0.18) * kSpokes);
            ctx.lineWidth = Math.min(5.5, 1.4 + h * 1.4);
            ctx.beginPath();
            ctx.moveTo(pa.x, pa.y);
            ctx.quadraticCurveTo(qx, qy, pb.x, pb.y);
            ctx.stroke();
          } else {
            ctx.strokeStyle = G.rgba(C.peri, Math.min(0.07, 0.02 + h * 0.03) * kSpokes);
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(pa.x, pa.y);
            ctx.quadraticCurveTo(SCX, SCY, pb.x, pb.y);
            ctx.stroke();
          }
        }
      }
      ctx.restore();

      for (const e of F.flying) {
        const involves = e.thief === tid || e.victim === tid;
        const isLoss = e.victim === tid;
        const u = (t - e.t0) / e.dur;
        if (u < 0 || u > 1.25) {
          continue;
        }

        const pa = pos[e.victim], pb = pos[e.thief];
        const mx = (pa.x + pb.x) / 2, my = (pa.y + pb.y) / 2;
        const dx = pb.x - pa.x, dy = pb.y - pa.y;
        const cx2 = involves ? mx - dy * 0.16 : SCX + (mx - SCX) * 0.2;
        const cy2 = involves ? my + dx * 0.16 : SCY + (my - SCY) * 0.2;
        const pt = (s) => {
          const w = 1 - s;
          return {
            x: w * w * pa.x + 2 * w * s * cx2 + s * s * pb.x,
            y: w * w * pa.y + 2 * w * s * cy2 + s * s * pb.y
          };
        };
        const head = E.inOutCubic(Math.min(1, u));
        const tail = E.inOutCubic(Math.max(0, Math.min(1, u - (involves ? 0.36 : 0.22))));
        const fade = (u > 1 ? 1 - (u - 1) / 0.25 : 1) * kSpokes;
        if (head <= tail + 0.004) {
          continue;
        }

        const col = involves ? (isLoss ? RED : C.citron) : C.peri;
        const alpha = (involves ? 0.95 : 0.16) * fade;
        const steps = involves ? 14 : 8;
        ctx.save();
        ctx.lineCap = 'round';
        // Soft outer red bloom along outbound lost-flag trail
        if (isLoss) {
          for (let i = 0; i < steps; i++) {
            const s0 = E.lerp(tail, head, i / steps), s1 = E.lerp(tail, head, (i + 1) / steps);
            const a = pt(s0), b = pt(s1), f = (i + 1) / steps;
            ctx.strokeStyle = G.rgba(RED, 0.26 * fade * f * f);
            ctx.lineWidth = 15 * f;
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
            ctx.stroke();
          }
        }

        for (let i = 0; i < steps; i++) {
          const s0 = E.lerp(tail, head, i / steps), s1 = E.lerp(tail, head, (i + 1) / steps);
          const a = pt(s0), b = pt(s1), f = (i + 1) / steps;
          ctx.strokeStyle = G.rgba(isLoss && i >= steps - 3 ? RED_HI : col, alpha * f * f);
          ctx.lineWidth = (involves ? (isLoss ? 7.0 : 6.5) : 2.2) * f;
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.stroke();
        }
        if (u <= 1 && involves) {
          const hp = pt(head);
          const ftex = G.flagTex(F.teams[e.victim].cc);
          ctx.globalAlpha = kSpokes;
          const haloR = isLoss ? 38 : 26;
          const gr = ctx.createRadialGradient(hp.x, hp.y, 1, hp.x, hp.y, haloR);
          if (isLoss) {
            gr.addColorStop(0, G.rgba(RED, 0.95));
            gr.addColorStop(0.45, G.rgba(RED, 0.42));
            gr.addColorStop(1, G.rgba(RED, 0));
          } else {
            gr.addColorStop(0, G.rgba(col, 0.8));
            gr.addColorStop(1, G.rgba(col, 0));
          }

          ctx.fillStyle = gr;
          ctx.beginPath();
          ctx.arc(hp.x, hp.y, haloR, 0, TAU);
          ctx.fill();
          if (ftex) {
            G.drawTeamLogo(ctx, hp.x, hp.y, isLoss ? 17 : 15, {
              tex: ftex,
              tint: isLoss ? [RED, 0.40] : null,
              pole: isLoss ? RED_HI : col,
              t,
              phase: e.victim * 0.9,
              amp: 0.14,
              shade: 0.7,
              poleLen: 0.3,
              stroke: isLoss ? RED_HI : G.rgba(col, 0.9),
              strokeW: isLoss ? 1.8 : 1.4,
            });
          }
        }

        ctx.restore();
      }
    }

    // C2. Outer Rival Country Flags + Labels (scales smoothly up to 22 teams and down for smaller rosters)
    const groups = K.flagGroups(F);
    const dense = E.clamp01((others.length - 13) / 8);
    const outerFlagSz = 28 - 4 * dense;
    const outerNameSz = Math.max(12, 18 - 7 * dense);
    const outerStatSz = Math.max(9, 13 - 4 * dense);
    const outerLabelWidth = Math.max(58, Math.min(180, (2 * Math.PI * SR / Math.max(1, F.N)) * 0.62));
    for (let k = 0; k < others.length; k++) {
      const idx = others[k];
      const fracK = k / Math.max(1, others.length);
      const kOuter = spotVis(
        st,
        10.94 + fracK * 0.50, 11.36 + fracK * 0.50,
        24.50 + fracK * 0.46, 24.88 + fracK * 0.46
      );
      if (kOuter <= 0.002) {
        continue;
      }

      const p0 = pos[idx];
      const pull = (1 - kOuter) * 20;
      const px = p0.x - p0.cos * pull;
      const py = p0.y - p0.sin * pull;
      const sc = 0.86 + 0.14 * kOuter;

      const dHitLoss = t - lk.rivalRecvLoss[idx]; // `idx` just captured a lost flag from `tid`
      const dGaveSteal = t - lk.rivalGaveSteal[idx]; // `tid` just stole a flag from `idx`
      const leak = dHitLoss >= 0 ? E.clamp01(1 - dHitLoss / 0.78) : 0;
      const hot = dGaveSteal >= 0 ? E.clamp01(1 - dGaveSteal / 0.70) : 0;
      const ftex = G.flagTex(F.teams[idx].cc);

      ctx.save();
      ctx.globalAlpha = kOuter;
      if (leak > 0.02) {
        ctx.save();
        ctx.globalAlpha = kOuter * 0.82 * leak;
        ctx.drawImage(redGlowSprite, px - 44, py - 44, 88, 88);
        ctx.restore();
        if (dHitLoss >= 0 && dHitLoss < 0.78) {
          const ko = dHitLoss / 0.78;
          ctx.strokeStyle = G.rgba(RED, 0.88 * (1 - ko) * kOuter);
          ctx.lineWidth = 2.2 * (1 - ko) + 0.6;
          ctx.beginPath();
          ctx.arc(px, py, 24 + 22 * E.outCubic(ko), 0, TAU);
          ctx.stroke();
        }
      }

      ctx.save();
      ctx.translate(px, py);
      ctx.scale(sc, sc);
      if (ftex) {
        const useHot = hot >= leak && hot > 0.02;
        G.drawTeamLogo(ctx, 0, 0, outerFlagSz, {
          tex: ftex,
          tint: useHot ? [C.citron, 0.55 * hot] : [RED, 0.60 * leak],
          pole: G.rgba(C.light, 0.8),
          t,
          phase: idx * 0.7,
          amp: 0.08,
          shade: 0.85,
          stroke: useHot ? G.rgba(C.citron, hot) : (leak > 0.02 ? G.rgba(RED_HI, leak) : G.rgba(C.light, 0.18)),
          strokeW: (useHot || leak > 0.02) ? 2.5 : 1,
        });
      }

      ctx.restore();
      drawSpotRingLabel(
        ctx,
        p0,
        SCX,
        SCY,
        SR + 54 - pull * 0.6,
        F.teams[idx],
        F.stats[idx],
        leak,
        outerNameSz,
        outerStatSz,
        outerLabelWidth,
      );
      ctx.restore();
    }

    // C3. CENTER HUB: Selected Team Flag & "+N / -N FLAGS" Burst (glows RED when losing flags!)
    const kHub = spotVis(st, 10.70, 11.22, 25.08, 25.60);
    if (kHub > 0.002) {
      const enterSpring = st < 18 ? (0.86 + 0.14 * E.outBack(seg(st, 10.70, 11.24), 1.15)) : (0.88 + 0.12 * kHub);
      const dInC = t - F.lastIn[tid], dOutC = lk.dStart;
      const hotC = dInC >= 0 ? E.clamp01(1 - dInC / 0.85) : 0;
      const leakC = lk.hubGlow;

      ctx.save();
      ctx.globalAlpha = kHub;
      ctx.translate(SCX, SCY);
      ctx.scale(enterSpring, enterSpring);
      ctx.translate(-SCX, -SCY);

      // Ambient red aura behind the center hub whenever flags are being lost
      if (leakC > 0.01) {
        const rg = ctx.createRadialGradient(SCX, SCY, 24, SCX, SCY, 168);
        rg.addColorStop(0, G.rgba(RED, 0.52 * leakC));
        rg.addColorStop(0.55, G.rgba(RED, 0.22 * leakC));
        rg.addColorStop(1, G.rgba(RED, 0));
        ctx.fillStyle = rg;
        ctx.beginPath();
        ctx.arc(SCX, SCY, 168, 0, TAU);
        ctx.fill();
      }

      if (dInC >= 0 && dInC < 1.0) {
        const k = dInC;
        ctx.strokeStyle = G.rgba(C.citron, (1 - k) * kHub);
        ctx.lineWidth = 7 * (1 - k) + 0.8;
        ctx.beginPath();
        ctx.arc(SCX, SCY, 74 + 92 * E.outExpo(k), 0, TAU);
        ctx.stroke();
      }

      if (dOutC >= 0 && dOutC < 0.95) {
        const k = dOutC / 0.95;
        ctx.strokeStyle = G.rgba(RED, 0.95 * (1 - k) * kHub);
        ctx.lineWidth = 5.5 * (1 - k) + 0.8;
        ctx.beginPath();
        ctx.arc(SCX, SCY, 76 + 82 * E.outCubic(k), 0, TAU);
        ctx.stroke();
      }

      ctx.fillStyle = G.rgba(C.night, 0.92);
      ctx.beginPath();
      ctx.arc(SCX, SCY, 82, 0, TAU);
      ctx.fill();
      if (leakC > 0.02) {
        const ig = ctx.createRadialGradient(SCX, SCY - 8, 8, SCX, SCY, 82);
        ig.addColorStop(0, G.rgba(RED, 0.34 * leakC));
        ig.addColorStop(1, G.rgba(RED, 0));
        ctx.fillStyle = ig;
        ctx.beginPath();
        ctx.arc(SCX, SCY, 82, 0, TAU);
        ctx.fill();
      }

      const showRedHub = leakC > hotC && leakC > 0.03;
      ctx.strokeStyle = showRedHub
        ? G.mix(C.citron, RED, E.clamp01(leakC * 1.25))
        : (hotC > 0.05 ? G.mix(C.peri, C.citron, hotC) : G.rgba(C.citron, 0.72));
      ctx.lineWidth = showRedHub ? 3.8 : 3.2;
      ctx.beginPath();
      ctx.arc(SCX, SCY, 82, 0, TAU);
      ctx.stroke();

      const scC = 1 + E.kick(dInC, 0.16, 15, 6);
      const raiseC = E.kick(dInC, 10, 12, 5);
      ctx.save();
      ctx.translate(SCX + E.kick(dOutC, 3.5, 40, 9), SCY + 2);
      ctx.scale(scC, scC);
      if (tex) {
        const useHotC = hotC >= leakC && hotC > 0.02;
        G.drawTeamLogo(ctx, 4, 0, 56, {
          tex,
          tint: useHotC ? [C.citron, 0.65 * hotC] : [RED, 0.56 * leakC],
          pole: C.light,
          t,
          phase: tid * 0.7,
          amp: 0.1 + 0.06 * Math.max(hotC, leakC),
          raise: raiseC,
          shade: 0.9,
          poleLen: 0.28,
          stroke: useHotC ? G.rgba(C.citron, hotC) : (leakC > 0.03 ? G.rgba(RED_HI, Math.max(0.45, leakC)) : G.rgba(C.light, 0.25)),
          strokeW: (useHotC || leakC > 0.03) ? 3 : 1.5,
        });
      }

      ctx.restore();

      G.font(ctx, 'BC', 800, 22, 1.0);
      ctx.fillStyle = C.light;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(team.name, SCX, SCY + 104);

      const cg = groups[tid];
      const lg = lk.lossGroup;
      const showLossPop = lg && (!cg || lg.last >= cg.last);
      if (showLossPop) {
        const k = (t - lg.last) / 1.35;
        const ex = 1 - E.inExpo((k - 0.65) / 0.35);
        const pop = E.outBack((t - lg.first) / 0.28, 2);
        ctx.save();
        ctx.globalAlpha = ex * kHub;
        ctx.translate(SCX, SCY - 122 - 14 * E.outCubic(k));
        ctx.scale(pop, pop);
        ctx.shadowColor = G.rgba(RED, 0.9);
        ctx.shadowBlur = 16;
        G.font(ctx, 'SG', 700, 26);
        ctx.fillStyle = RED_HI;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(`-${lg.n} ${lg.n === 1 ? 'FLAG' : 'FLAGS'}`, 0, 0);
        ctx.restore();
      } else
        if (cg) {
          const k = (t - cg.last) / 1.3;
          const ex = 1 - E.inExpo((k - 0.65) / 0.35);
          const pop = E.outBack((t - cg.first) / 0.28, 2);
          ctx.save();
          ctx.globalAlpha = ex * kHub;
          ctx.translate(SCX, SCY - 122 - 14 * E.outCubic(k));
          ctx.scale(pop, pop);
          G.font(ctx, 'SG', 700, 26);
          ctx.fillStyle = C.citron;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(`+${cg.n} ${cg.n === 1 ? 'FLAG' : 'FLAGS'}`, 0, 0);
          ctx.restore();
        }

      ctx.restore();
    }
  }
}

function transitionToPhase(transition, fallbackPhase) {
  if (!transition) {
    return fallbackPhase ?? 16;
  }

  const p = E.clamp01(transition.progress);
  if (transition.mode === 'enter') {
    return 10.58 + p * (12.02 - 10.58);
  }

  if (transition.mode === 'exit') {
    return 24.40 + p * (25.78 - 24.40);
  }

  return 16;
}

export function drawSpotlight(ctx, F, focusIndex, opts = {}) {
  G.motion = opts.motion !== false;
  if (!F.N) {
    return;
  }

  ctx.save();
  if (!opts.skipBg && (!opts.part || opts.part === 'full')) {
    K.bg(ctx, {
      grid: 0
    });
  }

  const tid = Math.max(0, Math.min(F.N - 1, focusIndex));
  const phase = transitionToPhase(opts.transition, opts.phase);
  drawSpotlightStaggered(ctx, F, tid, phase, opts);
  ctx.restore();
}
