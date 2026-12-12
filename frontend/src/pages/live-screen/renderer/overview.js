/* Variant O — OVERVIEW: Minimalist Global Service Health Table + Live Flag Captures + Top Standings
 * for synchronized multi-screen broadcast with staggered enter / exit choreography.
 * Zero box-in-box nesting: open editorial layout directly on #0D0A33 separated by 1px hairlines. */
import { G } from './shared.js';
import './brand.js';
import './flagkit.js';
import './textures.js';
import {
  staggerVis,
  statusStyle,
  transitionDir,
} from './motion.js';

const C = G.C;
const E = G.E;
const K = G.K;
const TAU = Math.PI * 2;

const STATUS_ORDER = ['UP', 'MUMBLE', 'CORRUPT', 'DOWN', 'CHECKER FAILED', 'NO DATA'];
const HAIRLINE = G.rgba(C.light, 0.13);
const HAIRLINE_STRONG = G.rgba(C.light, 0.22);

function formatClock(seconds, available) {
  if (!available) {
    return '–:––';
  }

  const s = Math.max(0, Math.ceil(seconds));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

function summarizeServices(F) {
  const S = F.services.length;
  const N = F.N;
  const rows = [];
  let totalUp = 0;
  let totalChecks = 0;
  let totalFlags = 0;

  for (let si = 0; si < S; si++) {
    const counts = {
      UP: 0,
      MUMBLE: 0,
      CORRUPT: 0,
      DOWN: 0,
      'CHECKER FAILED': 0,
      'NO DATA': 0,
    };
    let stolen = 0;
    const teamStatuses = [];

    for (let ti = 0; ti < N; ti++) {
      const cell = F.serviceState?.[ti]?.[si];
      const st = cell?.status || 'NO DATA';
      counts[st] = (counts[st] || 0) + 1;
      teamStatuses.push(st);
      if (st !== 'NO DATA') {
        totalChecks += 1;
        if (st === 'UP') {
          totalUp += 1;
        }
      }

      stolen += cell?.stolen ?? 0;
    }

    totalFlags += stolen;
    const observed = N - counts['NO DATA'];
    const upPct = observed > 0 ? (counts.UP / observed) * 100 : null;
    rows.push({
      index: si,
      name: F.services[si].name,
      shape: F.services[si].shape,
      counts,
      observed,
      upPct,
      avgSla: F.services[si].sla,
      stolen,
      teamStatuses,
    });
  }

  return {
    rows,
    totalUp,
    totalChecks,
    totalFlags,
    globalUpPct: totalChecks > 0 ? (totalUp / totalChecks) * 100 : null,
  };
}

function drawTopBar(ctx, F, transition) {
  const kHdr = staggerVis(transition, 0.00, 0.34, 0.62, 0.98);
  if (kHdr <= 0.002) {
    return;
  }

  const dir = transitionDir(transition);
  ctx.save();
  ctx.globalAlpha = kHdr;
  ctx.translate(0, -dir * 14 * (1 - kHdr));

  G.drawLogo(ctx, 72, 42, 46, C.citron);

  ctx.fillStyle = HAIRLINE_STRONG;
  ctx.fillRect(318, 46, 1, 44);

  G.font(ctx, 'PM', 500, 12, 1.4);
  ctx.fillStyle = G.rgba(C.light, 0.52);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillText('GLOBAL TELEMETRY', 342, 44);

  G.font(ctx, 'BC', 800, 34, 0.6);
  ctx.fillStyle = C.light;
  ctx.fillText('SERVICES & LIVE FEED', 342, 60);

  // Right side: flat round counter + countdown (no pill box)
  const cur = F.round > 0 ? String(F.round) : '–';
  const total = F.totalRounds ? ` / ${F.totalRounds}` : '';
  const clockStr = formatClock(F.remaining, F.clockAvailable !== false);

  G.font(ctx, 'SG', 700, 36);
  ctx.fillStyle = C.citron;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(clockStr, 1848, 84);

  const clockW = ctx.measureText(clockStr).width;
  G.font(ctx, 'PM', 500, 14, 1.1);
  ctx.fillStyle = G.rgba(C.light, 0.58);
  ctx.fillText(`ROUND ${cur}${total}`, 1848 - clockW - 24, 82);

  // Clean hairline rule + live round progress bar
  ctx.fillStyle = HAIRLINE;
  ctx.fillRect(72, 110, 1776, 1);

  const frac = F.clockAvailable === false ? 0 : E.clamp01(F.remaining / Math.max(1, F.roundLen));
  if (frac > 0.002) {
    ctx.fillStyle = C.citron;
    ctx.fillRect(72, 109, 1776 * frac, 2);
  }

  ctx.restore();
}

function drawKpiStrip(ctx, F, summary, transition) {
  const kpis = [
    {
      label: 'SERVICES UP',
      value: summary.globalUpPct === null ? '–' : `${summary.globalUpPct.toFixed(1)}%`,
      accent: C.citron,
    },
    {
      label: 'ACTIVE SERVICES',
      value: String(F.services.length),
      accent: C.light,
    },
    {
      label: 'COMPETING TEAMS',
      value: String(F.N),
      accent: C.light,
    },
    {
      label: 'FLAGS CAPTURED',
      value: String(summary.totalFlags),
      accent: C.light,
    },
  ];

  const x0 = 72;
  const y0 = 134;
  const totalW = 1024;
  const colW = totalW / kpis.length;
  const dir = transitionDir(transition);

  for (let i = 0; i < kpis.length; i++) {
    const k = staggerVis(transition, 0.06 + i * 0.05, 0.40 + i * 0.05, 0.42 - i * 0.05, 0.78 - i * 0.05);
    if (k <= 0.002) {
      continue;
    }

    const x = x0 + i * colW;
    ctx.save();
    ctx.globalAlpha = k;
    ctx.translate(0, dir * 14 * (1 - k));

    if (i > 0) {
      ctx.fillStyle = HAIRLINE;
      ctx.fillRect(x, y0 + 6, 1, 66);
    }

    const tx = i === 0 ? x : x + 22;
    G.font(ctx, 'PM', 500, 11, 1.2);
    ctx.fillStyle = G.rgba(C.light, 0.54);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(kpis[i].label, tx, y0 + 4);

    G.font(ctx, 'SG', 700, 38);
    ctx.fillStyle = kpis[i].accent;
    ctx.fillText(kpis[i].value, tx, y0 + 26);

    ctx.restore();
  }

  const kRule = staggerVis(transition, 0.08, 0.44, 0.30, 0.68);
  if (kRule > 0.002) {
    ctx.save();
    ctx.globalAlpha = kRule;
    ctx.fillStyle = HAIRLINE;
    ctx.fillRect(x0, 224, totalW, 1);
    ctx.restore();
  }
}

function drawServiceTable(ctx, F, summary, transition) {
  const x0 = 72;
  const y0 = 248;
  const totalW = 1024;
  const rows = summary.rows;
  const count = rows.length;
  const dir = transitionDir(transition);

  const kHead = staggerVis(transition, 0.10, 0.44, 0.24, 0.62);
  if (kHead > 0.002) {
    ctx.save();
    ctx.globalAlpha = kHead;
    ctx.translate(0, dir * 10 * (1 - kHead));
    G.font(ctx, 'PM', 500, 11, 1.2);
    ctx.fillStyle = G.rgba(C.light, 0.50);
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left';
    ctx.fillText('SERVICE', x0, y0 + 12);
    ctx.fillText('STATUS', x0 + 324, y0 + 12);
    ctx.textAlign = 'right';
    ctx.fillText('SLA', x0 + 548, y0 + 12);
    ctx.fillText('FLAGS', x0 + 658, y0 + 12);
    ctx.fillText('TEAM CHECKS', x0 + totalW, y0 + 12);

    ctx.fillStyle = HAIRLINE_STRONG;
    ctx.fillRect(x0, y0 + 24, totalW, 1);
    ctx.restore();
  }

  if (!count) {
    const kEmpty = staggerVis(transition, 0.14, 0.50, 0.20, 0.60);
    if (kEmpty > 0.002) {
      ctx.save();
      ctx.globalAlpha = kEmpty;
      G.font(ctx, 'PM', 500, 15, 1.2);
      ctx.fillStyle = G.rgba(C.light, 0.48);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText('WAITING FOR SERVICE CHECKS', x0, y0 + 96);
      ctx.restore();
    }

    return;
  }

  const listTop = y0 + 25;
  const listBottom = 870;
  const rowH = Math.min(126, (listBottom - listTop) / count);

  for (let i = 0; i < count; i++) {
    const row = rows[i];
    const ry = listTop + i * rowH;
    const midY = ry + rowH * 0.48;
    const step = i / Math.max(1, count - 1);
    const k = staggerVis(
      transition,
      0.12 + step * 0.22,
      0.48 + step * 0.22,
      0.08 + (1 - step) * 0.22,
      0.46 + (1 - step) * 0.22,
    );
    if (k <= 0.002) {
      continue;
    }

    const dominantStatus = row.counts.DOWN > 0 && row.counts.UP === 0
      ? 'DOWN'
      : row.counts.CORRUPT > 0 && row.counts.UP === 0
        ? 'CORRUPT'
        : row.observed === 0
          ? 'NO DATA'
          : row.counts.UP === row.observed
            ? 'UP'
            : 'MUMBLE';
    const st = statusStyle(dominantStatus);

    ctx.save();
    ctx.globalAlpha = k;
    ctx.translate(0, dir * 16 * (1 - k));

    // Geometric service shape directly on dark field (no nested icon box)
    ctx.save();
    ctx.translate(x0 + 12, midY);
    ctx.fillStyle = st.accent;
    G.shapePath(ctx, row.shape || 'circle', 18);
    ctx.fill();
    ctx.restore();

    // Service name
    G.font(ctx, 'BC', 800, 34, 0.5);
    ctx.fillStyle = C.light;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(row.name.slice(0, 18), x0 + 38, midY + 1);

    // Status ratio (flat colored typography, no heavy pill)
    const ratioText = row.observed > 0 ? `${row.counts.UP}/${row.observed} UP` : 'NO DATA';
    G.font(ctx, 'PM', 600, 14, 0.6);
    ctx.fillStyle = st.accent;
    ctx.fillText(ratioText, x0 + 324, midY + 1);

    // AVG SLA
    G.font(ctx, 'SG', 600, 22);
    ctx.fillStyle = C.light;
    ctx.textAlign = 'right';
    ctx.fillText(row.avgSla === null ? '–' : `${row.avgSla.toFixed(1)}%`, x0 + 548, midY + 1);

    // FLAGS
    G.font(ctx, 'SG', 600, 22);
    ctx.fillStyle = G.rgba(C.light, 0.78);
    ctx.fillText(`+${row.stolen}`, x0 + 658, midY + 1);

    // Right: slim segmented health bar + per-team status dots
    const barX = x0 + 706;
    const barW = totalW - 706;
    const barH = 7;
    const barY = midY - 12;

    ctx.fillStyle = G.rgba(C.light, 0.10);
    ctx.beginPath();
    ctx.roundRect(barX, barY, barW, barH, 3.5);
    ctx.fill();

    if (F.N > 0) {
      let cursor = barX;
      ctx.save();
      ctx.beginPath();
      ctx.roundRect(barX, barY, barW, barH, 3.5);
      ctx.clip();
      for (const statusName of STATUS_ORDER) {
        const c = row.counts[statusName] || 0;
        if (!c) {
          continue;
        }

        const segW = (c / F.N) * barW;
        ctx.fillStyle = statusStyle(statusName).bar;
        ctx.fillRect(cursor, barY, segW + 0.6, barH);
        cursor += segW;
      }
      ctx.restore();
    }

    const dotY = midY + 14;
    const dotCount = Math.min(row.teamStatuses.length, 32);
    if (dotCount > 0) {
      const dotGap = Math.min(15.5, (barW - 6) / dotCount);
      const dotR = Math.min(3.6, Math.max(2.2, dotGap * 0.25));
      for (let ti = 0; ti < dotCount; ti++) {
        const dst = statusStyle(row.teamStatuses[ti]);
        ctx.fillStyle = dst.bar;
        ctx.beginPath();
        ctx.arc(barX + dotR + ti * dotGap, dotY, dotR, 0, TAU);
        ctx.fill();
      }
    }

    // Row bottom hairline
    ctx.fillStyle = HAIRLINE;
    ctx.fillRect(x0, ry + rowH - 1, totalW, 1);

    ctx.restore();
  }

  // Flat Checker Status Breakdown footer strip (ZERO nested boxes!)
  const kSummary = staggerVis(transition, 0.30, 0.68, 0.08, 0.46);
  if (kSummary > 0.002) {
    const totals = {
      UP: 0,
      MUMBLE: 0,
      CORRUPT: 0,
      DOWN: 0,
      'CHECKER FAILED': 0,
    };
    for (const row of rows) {
      for (const key of Object.keys(totals)) {
        totals[key] += row.counts[key] || 0;
      }
    }

    const sy = 898;
    ctx.save();
    ctx.globalAlpha = kSummary;
    ctx.translate(0, dir * 14 * (1 - kSummary));

    G.font(ctx, 'PM', 500, 11, 1.2);
    ctx.fillStyle = G.rgba(C.light, 0.50);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText('CHECKER STATUS SUMMARY', x0, sy);

    ctx.textAlign = 'right';
    ctx.fillText(`${summary.totalChecks} CHECKS`, x0 + totalW, sy);

    const keys = ['UP', 'MUMBLE', 'CORRUPT', 'DOWN', 'CHECKER FAILED'];
    const colW = totalW / keys.length;
    const rowTop = sy + 28;

    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      const st = statusStyle(key);
      const cx = x0 + i * colW;
      const tx = i === 0 ? cx : cx + 18;

      if (i > 0) {
        ctx.fillStyle = HAIRLINE;
        ctx.fillRect(cx, rowTop + 4, 1, 68);
      }

      // Slim 2px semantic bar at top of column
      ctx.fillStyle = st.bar;
      ctx.fillRect(tx, rowTop + 4, 28, 3);

      G.font(ctx, 'SG', 700, 32);
      ctx.fillStyle = totals[key] > 0 ? st.accent : G.rgba(C.light, 0.34);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(String(totals[key]), tx, rowTop + 16);

      G.font(ctx, 'PM', 500, 11, 0.8);
      ctx.fillStyle = G.rgba(C.light, 0.56);
      ctx.fillText(key === 'CHECKER FAILED' ? 'FAILED' : key, tx, rowTop + 56);
    }

    ctx.restore();
  }
}

function drawLiveFeedPanel(ctx, F, transition) {
  const x = 1144;
  const y = 134;
  const w = 704;
  const kPanel = staggerVis(transition, 0.10, 0.46, 0.34, 0.76);
  if (kPanel <= 0.002) {
    return;
  }

  const dir = transitionDir(transition);
  ctx.save();
  ctx.globalAlpha = kPanel;
  ctx.translate(dir * 20 * (1 - kPanel), 0);

  // Clean header directly on dark field (no outer box, no decorative dot)
  G.font(ctx, 'PM', 500, 12, 1.4);
  ctx.fillStyle = G.rgba(C.light, 0.62);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText('LIVE FLAG CAPTURES', x, y + 16);

  const recent = (F.recent || []).slice(0, 7);
  G.font(ctx, 'PM', 500, 11, 1.1);
  ctx.fillStyle = G.rgba(C.light, 0.46);
  ctx.textAlign = 'right';
  ctx.fillText(recent.length ? `LATEST ${recent.length}` : 'STANDBY', x + w, y + 16);

  ctx.fillStyle = HAIRLINE_STRONG;
  ctx.fillRect(x, y + 28, w, 1);

  if (!recent.length) {
    G.font(ctx, 'PM', 500, 13, 1.0);
    ctx.fillStyle = G.rgba(C.light, 0.42);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText('WAITING FOR LIVE FLAG CAPTURES', x, y + 92);
    ctx.restore();
    return;
  }

  const fit = (text, maxW) => {
    if (ctx.measureText(text).width <= maxW) {
      return text;
    }

    let out = text;
    while (out.length > 3 && ctx.measureText(`${out}…`).width > maxW) {
      out = out.slice(0, -1);
    }

    return `${out}…`;
  };

  const rowH = 66;
  for (let i = 0; i < recent.length; i++) {
    const ev = recent[i];
    const rowY = y + 32 + i * rowH;
    const midY = rowY + rowH / 2;
    const step = i / Math.max(1, recent.length - 1);
    const kRow = staggerVis(
      transition,
      0.18 + step * 0.22,
      0.56 + step * 0.22,
      0.04 + (1 - step) * 0.22,
      0.42 + (1 - step) * 0.22,
    );
    if (kRow <= 0.002) {
      continue;
    }

    const thief = F.teams[ev.thief];
    const victim = F.teams[ev.victim];
    const svc = F.services[ev.service];
    const age = F.t - ev.ta;
    const fresh = age >= 0 ? E.clamp01(1 - age / 2.2) : 0;

    ctx.save();
    ctx.globalAlpha = kPanel * kRow;
    ctx.translate(dir * 14 * (1 - kRow), 0);

    // Subtle flash wash ONLY for brand-new incoming capture (< 2.2s)
    if (fresh > 0.05) {
      ctx.fillStyle = G.rgba(C.citron, 0.11 * fresh);
      ctx.fillRect(x, rowY + 2, w, rowH - 4);
    }

    const thiefTex = thief ? G.flagTex(thief.cc) : null;
    if (thiefTex) {
      G.drawFlag(ctx, x + 20, midY, 20, {
        tex: thiefTex,
        pole: null,
        t: F.t,
        phase: ev.thief * 0.6,
        amp: 0.08,
        shade: 0.5,
      });
    }

    G.font(ctx, 'BC', 700, 22, 0.4);
    ctx.fillStyle = C.light;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(fit(thief?.name || 'TEAM', 162), x + 44, midY + 1);

    G.font(ctx, 'PM', 600, 13);
    ctx.fillStyle = C.citron;
    ctx.fillText('←', x + 214, midY + 1);

    const victimTex = victim ? G.flagTex(victim.cc) : null;
    if (victimTex) {
      G.drawFlag(ctx, x + 248, midY, 18, {
        tex: victimTex,
        pole: null,
        t: F.t,
        phase: ev.victim * 0.6,
        amp: 0.07,
        shade: 0.45,
      });
    }

    G.font(ctx, 'BC', 600, 20, 0.3);
    ctx.fillStyle = G.rgba(C.light, 0.66);
    ctx.fillText(fit(victim?.name || 'TEAM', 168), x + 270, midY + 1);

    // Service name (plain muted mono text, no bordered capsule)
    const svcName = (svc?.name || 'SERVICE').slice(0, 12).toUpperCase();
    G.font(ctx, 'PM', 500, 12, 0.7);
    ctx.fillStyle = G.rgba(C.light, 0.56);
    ctx.textAlign = 'right';
    ctx.fillText(svcName, x + w - 108, midY + 1);

    // Points delta
    G.font(ctx, 'SG', 700, 19);
    ctx.fillStyle = C.citron;
    ctx.textAlign = 'right';
    const pts = ev.delta ? G.fp(Math.abs(ev.delta)) : '+FLAG';
    ctx.fillText(pts, x + w, midY + 1);

    // Row bottom hairline
    ctx.fillStyle = HAIRLINE;
    ctx.fillRect(x, rowY + rowH - 1, w, 1);

    ctx.restore();
  }

  ctx.restore();
}

function drawTopStandingsPanel(ctx, F, transition) {
  const x = 1144;
  const y = 696;
  const w = 704;
  const kPanel = staggerVis(transition, 0.18, 0.54, 0.22, 0.64);
  if (kPanel <= 0.002) {
    return;
  }

  const dir = transitionDir(transition);
  ctx.save();
  ctx.globalAlpha = kPanel;
  ctx.translate(dir * 20 * (1 - kPanel), 0);

  // Clean header directly on dark field (matches nations.js)
  G.font(ctx, 'PM', 500, 12, 1.4);
  ctx.fillStyle = G.rgba(C.light, 0.62);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText('TOP STANDINGS', x, y + 16);

  G.font(ctx, 'PM', 500, 11, 1.1);
  ctx.fillStyle = G.rgba(C.light, 0.46);
  ctx.textAlign = 'right';
  ctx.fillText('FLAGS / PTS', x + w, y + 16);

  ctx.fillStyle = HAIRLINE_STRONG;
  ctx.fillRect(x, y + 28, w, 1);

  const ranked = Array.from({
    length: F.N
  }, (_, i) => i)
    .sort((a, b) => (F.scores[a]?.rank ?? a) - (F.scores[b]?.rank ?? b))
    .slice(0, 5);

  const rowH = 56;
  for (let r = 0; r < ranked.length; r++) {
    const ti = ranked[r];
    const team = F.teams[ti];
    const sc = F.scores[ti];
    const st = F.stats[ti];
    const rowY = y + 36 + r * rowH;
    const isLead = r === 0;

    if (isLead) {
      ctx.fillStyle = C.citron;
      ctx.beginPath();
      ctx.roundRect(x - 6, rowY + 4, w + 12, rowH - 8, (rowH - 8) / 2);
      ctx.fill();
    } else {
      ctx.fillStyle = HAIRLINE;
      ctx.fillRect(x, rowY + rowH - 1, w, 1);
    }

    const midY = rowY + rowH / 2;
    G.font(ctx, 'PM', 600, 14);
    ctx.fillStyle = isLead ? C.night : G.rgba(C.light, 0.48);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(r + 1).padStart(2, '0'), x + 10, midY + 1);

    const tex = G.flagTex(team.cc);
    if (tex) {
      G.drawFlag(ctx, x + 54, midY, 20, {
        tex,
        pole: null,
        t: F.t,
        phase: ti * 0.5,
        amp: 0.08,
        shade: 0.5,
      });
    }

    G.font(ctx, 'BC', 700, 24, 0.5);
    ctx.fillStyle = isLead ? C.night : C.light;
    ctx.fillText(team.name.slice(0, 22), x + 82, midY + 1);

    G.font(ctx, 'PM', 500, 12);
    ctx.textAlign = 'right';
    ctx.fillStyle = isLead ? G.rgba(C.night, 0.70) : G.rgba(C.light, 0.52);
    ctx.fillText(`+${st?.stolen ?? 0} / -${st?.lost ?? 0}`, x + w - 132, midY + 1);

    G.font(ctx, 'SG', 700, 22);
    ctx.fillStyle = isLead ? C.night : C.light;
    ctx.fillText((sc?.score ?? 0).toFixed(1), x + w - 8, midY + 1);
  }

  ctx.restore();
}

export function drawOverview(ctx, F, o = {}) {
  G.motion = o.motion !== false;
  const transition = o.transition;
  ctx.save();
  if (!o.skipBg && (!o.part || o.part === 'full')) {
    K.bg(ctx, {
      grid: 0,
    });
  }

  const summary = summarizeServices(F);
  drawTopBar(ctx, F, transition);

  // Subtle vertical hairline separating left telemetry and right live panels
  const kDiv = staggerVis(transition, 0.08, 0.44, 0.24, 0.64);
  if (kDiv > 0.002) {
    ctx.save();
    ctx.globalAlpha = kDiv;
    ctx.fillStyle = HAIRLINE;
    ctx.fillRect(1120, 134, 1, 886);
    ctx.restore();
  }

  drawKpiStrip(ctx, F, summary, transition);
  drawServiceTable(ctx, F, summary, transition);
  drawLiveFeedPanel(ctx, F, transition);
  drawTopStandingsPanel(ctx, F, transition);
  ctx.restore();
}
