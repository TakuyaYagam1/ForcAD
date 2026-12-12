/* GCC brand primitives for canvas: palette, type roles, logo, constructor shapes,
 * and shared UI components (leaderboard, feed, timer, ring geometry). */
import { G } from './shared.js';


const E = G.E;

// Brandbook p.06 — four colours. `night`/`deep` are tonal shades of the
// electric blue (as in the poster's multiplied blue field), used for screens.
const C = (G.C = {
  light: '#EDF2F6',
  citron: '#E4FA48',
  blue: '#402FFF',
  peri: '#697EF6',
  ink: '#16152B',
  white: '#FFFFFF',
  night: '#0D0A33',
  deep: '#2618C8',
});

const hexCache = {};
G.rgba = (hex, a) => {
  let c = hexCache[hex];
  if (!c) {
    const n = parseInt(hex.slice(1), 16);
    c = hexCache[hex] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }

  return `rgba(${c[0]},${c[1]},${c[2]},${a})`;
};
G.mix = (h1, h2, k) => {
  G.rgba(h1, 1);
  G.rgba(h2, 1);
  const a = hexCache[h1], b = hexCache[h2];
  const m = (i) => Math.round(a[i] + (b[i] - a[i]) * E.clamp01(k));
  return '#' + ((1 << 24) | (m(0) << 16) | (m(1) << 8) | m(2)).toString(16).slice(1);
};

/* ---------- type roles (brandbook p.08) ---------- */
const FAM = {
  SG: 'Space Grotesk',
  BC: 'Barlow Condensed',
  PM: 'IBM Plex Mono'
};
G.font = (ctx, fam, weight, size, spacing = 0) => {
  ctx.font = `${weight} ${size}px "${FAM[fam]}"`;
  ctx.letterSpacing = spacing ? `${spacing}px` : '0px';
};
G.FONTS_TO_LOAD = [
  '400 20px "Space Grotesk"', '500 20px "Space Grotesk"', '700 20px "Space Grotesk"',
  '300 20px "Barlow Condensed"', '400 20px "Barlow Condensed"', '600 20px "Barlow Condensed"', '700 20px "Barlow Condensed"', '800 20px "Barlow Condensed"',
  '400 20px "IBM Plex Mono"', '500 20px "IBM Plex Mono"', '600 20px "IBM Plex Mono"',
];

/* ---------- logo ----------
   * Vector reconstruction of the GCC mark for preview purposes.
   * Replace with the official SVG from 02_Logos before production. */
const MARK_L = 'M90 0H51A51 51 0 0 0 51 102H90V64H52A13 13 0 0 1 52 38H90Z';
const MARK_R = 'M100 14H139A51 51 0 0 1 139 116H100V80H138A13 13 0 0 0 138 54H100Z';
let markPath = null;
G.drawMark = (ctx, x, y, h, color) => {
  if (!markPath) {
    markPath = new Path2D(MARK_L);
    markPath.addPath(new Path2D(MARK_R));
  }

  const s = h / 116;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(s, s);
  ctx.fillStyle = color;
  ctx.fill(markPath);
  ctx.restore();
  return 190 * s;
};
/** short lockup: mark + GCC + "Cybersecurity 2026" (IBM Plex Mono Regular) */
G.drawLogo = (ctx, x, y, h, color) => {
  const w = G.drawMark(ctx, x, y, h, color);
  ctx.fillStyle = color;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  G.font(ctx, 'SG', 700, h * 0.74, -h * 0.01);
  ctx.fillText('GCC', x + w + h * 0.22, y + h * 0.62);
  G.font(ctx, 'PM', 400, h * 0.25);
  ctx.fillText('Cybersecurity 2026', x + w + h * 0.24, y + h * 0.98);
  return w + h * 0.24 + ctx.measureText('Cybersecurity 2026').width;
};

/* ---------- constructor shapes (brandbook p.10), centred, size = height ---------- */
G.shapePath = (ctx, kind, s) => {
  const h = s / 2;
  ctx.beginPath();
  switch (kind) {
    case 'circle':
      ctx.arc(0, 0, h, 0, Math.PI * 2);
      break;
    case 'capsule': {
      const w = s * 1.9, hh = s * 0.8;
      ctx.roundRect(-w / 2, -hh / 2, w, hh, hh / 2);
      break; }
    case 'vcapsule': {
      const w = s * 0.42;
      ctx.roundRect(-w / 2, -h, w, s, w / 2);
      break; }
    case 'quarter':
      ctx.moveTo(-h, -h);
      ctx.lineTo(h, -h);
      ctx.arc(-h, -h, s, 0, Math.PI / 2);
      ctx.closePath();
      break;
    case 'arch': {
      const w = s * 0.8, cy = -h + w / 2, ri = w * 0.17;
      ctx.moveTo(-w / 2, h);
      ctx.lineTo(-w / 2, cy);
      ctx.arc(0, cy, w / 2, Math.PI, 0);
      ctx.lineTo(w / 2, h);
      ctx.lineTo(ri, h);
      ctx.lineTo(ri, cy);
      ctx.arc(0, cy, ri, 0, Math.PI, true);
      ctx.lineTo(-ri, h);
      ctx.closePath();
      break;
    }
    case 'turn': {
      // elbow: vertical bar top-right, horizontal bar bottom-left, round outer corner, small inner fillet
      ctx.moveTo(0, -h);
      ctx.lineTo(h, -h);
      ctx.lineTo(h, 0);
      ctx.arc(0, 0, h, 0, Math.PI / 2);
      ctx.lineTo(-h, h);
      ctx.lineTo(-h, -0.1 * s);
      ctx.lineTo(-0.12 * s, -0.1 * s);
      ctx.arc(-0.12 * s, -0.22 * s, 0.12 * s, Math.PI / 2, 0, true);
      ctx.closePath();
      break;
    }
  }
};
G.shape = (ctx, kind, x, y, s, color, rot = 0) => {
  ctx.save();
  ctx.translate(x, y);
  if (rot) {
    ctx.rotate(rot);
  }

  G.shapePath(ctx, kind, s);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.restore();
};

/* ---------- glow sprite cache ---------- */
const sprites = {};
G.glow = (color, size = 128) => {
  const key = color + size;
  if (sprites[key]) {
    return sprites[key];
  }

  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  const r = size / 2;
  const gr = g.createRadialGradient(r, r, 0, r, r, r);
  gr.addColorStop(0, G.rgba(color, 0.9));
  gr.addColorStop(0.25, G.rgba(color, 0.35));
  gr.addColorStop(1, G.rgba(color, 0));
  g.fillStyle = gr;
  g.fillRect(0, 0, size, size);
  return (sprites[key] = c);
};

/* ---------- ring geometry ---------- */
G.ring = (N, cx, cy, r, start = -Math.PI / 2) =>
  Array.from({
    length: N
  }, (_, i) => {
    const a = start + (i * Math.PI * 2) / N;
    return {
      a,
      x: cx + Math.cos(a) * r,
      y: cy + Math.sin(a) * r,
      cos: Math.cos(a),
      sin: Math.sin(a)
    };
  });

/** quadratic chord from victim to thief, bowed toward centre, with a side
   *  offset so A→B and B→A never overlap */
G.chord = (P, cx, cy, victim, thief, pull = 0.18, side = 34) => {
  const a = P[victim], b = P[thief];
  const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
  let c = {
    x: cx + (mx - cx) * pull,
    y: cy + (my - cy) * pull
  };
  const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1;
  const sgn = victim < thief ? 1 : -1;
  c.x += (-dy / len) * side * sgn;
  c.y += (dx / len) * side * sgn;
  return {
    a,
    c,
    b
  };
};
G.bez = (q, u) => {
  const v = 1 - u;
  return {
    x: v * v * q.a.x + 2 * v * u * q.c.x + u * u * q.b.x,
    y: v * v * q.a.y + 2 * v * u * q.c.y + u * u * q.b.y
  };
};
G.bezAngle = (q, u) => {
  const dx = 2 * (1 - u) * (q.c.x - q.a.x) + 2 * u * (q.b.x - q.c.x);
  const dy = 2 * (1 - u) * (q.c.y - q.a.y) + 2 * u * (q.b.y - q.c.y);
  return Math.atan2(dy, dx);
};
G.strokeBezRange = (ctx, q, u0, u1, steps = 28) => {
  ctx.beginPath();
  for (let i = 0; i <= steps; i++) {
    const p = G.bez(q, u0 + ((u1 - u0) * i) / steps);
    i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y);
  }
  ctx.stroke();
};

/** labels outside the ring */
G.drawRingLabel = (ctx, p, cx, cy, rLabel, team, stat, o) => {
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

  ctx.textAlign = align;
  ctx.textBaseline = 'middle';
  G.font(ctx, 'BC', 600, o.nameSize || 24, 0.6);
  ctx.fillStyle = o.name;
  ctx.fillText(team.name, lx, ly + dy - 11);
  G.font(ctx, 'PM', 500, o.statSize || 14, 0.5);
  ctx.fillStyle = o.stat;
  ctx.fillText(`▲${stat.stolen}  ▼${stat.lost}`, lx, ly + dy + 13);
};

/* ---------- rolling numbers ---------- */
/** draws `text`; characters that differ from `prev` roll upward with progress k */
G.rollText = (ctx, text, prev, k, x, y, size, color, align = 'left', dir = 1) => {
  if (G.motion === false) {
    k = 1;
  }

  if (k < 1 && prev.length > text.length) {
    text = text.padStart(prev.length, ' ');
  }

  const adv = (ch) => ctx.measureText(/[0-9]/.test(ch) ? '0' : ch).width;
  let w = 0;
  for (const ch of text) {
    w += adv(ch);
  }
  let cx = align === 'left' ? x : align === 'right' ? x - w : x - w / 2;
  ctx.textAlign = 'center';
  ctx.fillStyle = color;
  const e = E.outExpo(k);
  const pad = prev.padStart(text.length, ' ');
  for (let i = 0; i < text.length; i++) {
    const ch = text[i], pc = pad[i], a = adv(ch), mx = cx + a / 2;
    if (ch !== pc && k < 1) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(cx - 4, y - size * 0.95, a + 8, size * 1.25);
      ctx.clip();
      const base = ctx.globalAlpha;
      ctx.globalAlpha = base * (1 - e);
      ctx.fillText(pc, mx, y - dir * e * size * 1.1);
      ctx.globalAlpha = base * e;
      ctx.fillText(ch, mx, y + dir * (1 - e) * size * 1.1);
      ctx.restore();
    } else {
      ctx.fillText(ch, mx, y);
    }

    cx += a;
  }
  return w;
};
G.fmtTime = (s) => {
  const v = Math.max(0, Math.ceil(s - 1e-6));
  return `${String(Math.floor(v / 60)).padStart(2, '0')}:${String(v % 60).padStart(2, '0')}`;
};
/** timer text + previous text + roll progress (rolls at each whole second) */
G.timerRoll = (remaining, L = 1e9, paused = false) => {
  const cur = G.fmtTime(remaining);
  const prev = G.fmtTime(Math.min(L, remaining + 1));
  if (paused || remaining <= 0 || prev === cur) {
    return {
      cur,
      prev: cur,
      k: 1
    };
  }

  const frac = Math.ceil(remaining - 1e-6) - remaining; // 0 right after a tick
  return {
    cur,
    prev,
    k: E.clamp01(frac / 0.35)
  };
};
/** "flags this round" counter: rolls on each capture, rolls down to 0 at round start */
G.fp = (v) => (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(1);

/* ---------- shared components ---------- */
/** Leaderboard rows sorted by FP gained this round. Rows glide between ranks. */
