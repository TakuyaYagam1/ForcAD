/* Variant L — SERVICES 3D CAROUSEL: Team Detail + 5-Service Horizontal 3D Monitor Carousel
 * adapted for live ForcAD multi-screen broadcast with full staggered enter/exit choreography.
 * Left column: Hero team card, 3 KPI tiles, clean single-ring live Flag Radar, Round/Flag Stream.
 * Right stage: 3D rotating 16:9 service monitors (procedural 3D meshes + status HUD) & status dock. */
import { G } from './shared.js';
import './brand.js';
import './flagkit.js';
import './textures.js';
import {
  AMBER,
  AMBER_HI,
  RED,
  RED_HI,
  staggerVis,
  statusStyle,
  teamLeakState,
  transitionDir,
} from './motion.js';

const C = G.C;
const E = G.E;
const K = G.K;
const TAU = Math.PI * 2;
const CYCLE = 30;
const CAR_STEP = 4.5;
const CAR_ANIM = 0.85;

function carouselState(carTime, motion) {
  const ct = Math.max(0, carTime);
  const idx = Math.floor(ct / CAR_STEP);
  const local = ct - idx * CAR_STEP;
  const hold = CAR_STEP - CAR_ANIM;
  const moving = motion && local >= hold;
  const moveU = moving ? E.clamp01((local - hold) / CAR_ANIM) : 0;
  return {
    pos: idx + (moving ? E.inOutCubic(moveU) : 0),
    progress: E.clamp01(local / hold),
    moving,
  };
}

function rotProj(p, rx, ry, rz, cx, cy, scale, fov = 4.6) {
  let [x, y, z] = p;
  if (rz) {
    const cz = Math.cos(rz);
    const sz = Math.sin(rz);
    const x1 = x * cz - y * sz;
    const y1 = x * sz + y * cz;
    x = x1;
    y = y1;
  }

  const cy1 = Math.cos(ry);
  const sy1 = Math.sin(ry);
  const x2 = x * cy1 + z * sy1;
  const z2 = -x * sy1 + z * cy1;
  const cx1 = Math.cos(rx);
  const sx1 = Math.sin(rx);
  const y3 = y * cx1 - z2 * sx1;
  const z3 = y * sx1 + z2 * cx1;
  const d = fov / (fov + z3 + 2.8);
  return {
    x: cx + x2 * scale * d,
    y: cy + y3 * scale * d,
    z: z3,
    d,
  };
}

const MESHES = (() => {
  // 0: Vault — outer cube + inner diamond cube + lock ring
  const vaultV = [];
  const vaultE = [];
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      for (const sz of [-1, 1]) {
        vaultV.push([sx * 0.92, sy * 0.92, sz * 0.92]);
      }
    }
  }
  for (let i = 0; i < 8; i++) {
    for (let j = i + 1; j < 8; j++) {
      const diff = (vaultV[i][0] !== vaultV[j][0]) + (vaultV[i][1] !== vaultV[j][1]) + (vaultV[i][2] !== vaultV[j][2]);
      if (diff === 1) {
        vaultE.push([i, j, 0]);
      }
    }
  }
  const vBase = vaultV.length;
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      for (const sz of [-1, 1]) {
        vaultV.push([sx * 0.46, sy * 0.46, sz * 0.46]);
      }
    }
  }
  for (let i = 0; i < 8; i++) {
    for (let j = i + 1; j < 8; j++) {
      const a = vaultV[vBase + i];
      const b = vaultV[vBase + j];
      if ((a[0] !== b[0]) + (a[1] !== b[1]) + (a[2] !== b[2]) === 1) {
        vaultE.push([vBase + i, vBase + j, 1]);
      }
    }
  }
  for (let i = 0; i < 8; i++) {
    vaultE.push([i, vBase + i, 2]);
  }
  const rBase = vaultV.length;
  const rN = 16;
  for (let i = 0; i < rN; i++) {
    const a = (i / rN) * TAU;
    vaultV.push([Math.cos(a) * 1.48, Math.sin(a) * 0.14, Math.sin(a) * 1.48]);
    vaultE.push([rBase + i, rBase + ((i + 1) % rN), 1]);
  }

  // 1: Torus wireframe + central octahedron
  const orV = [];
  const orE = [];
  const segU = 18;
  const segV = 8;
  const R1 = 1.05;
  const R2 = 0.36;
  for (let u = 0; u < segU; u++) {
    const tu = (u / segU) * TAU;
    for (let v = 0; v < segV; v++) {
      const tv = (v / segV) * TAU;
      orV.push([(R1 + R2 * Math.cos(tv)) * Math.cos(tu), R2 * Math.sin(tv), (R1 + R2 * Math.cos(tv)) * Math.sin(tu)]);
    }
  }
  for (let u = 0; u < segU; u++) {
    for (let v = 0; v < segV; v++) {
      const a = u * segV + v;
      const b = ((u + 1) % segU) * segV + v;
      const c = u * segV + ((v + 1) % segV);
      orE.push([a, b, 0]);
      if (u % 2 === 0) {
        orE.push([a, c, 2]);
      }
    }
  }
  const ocBase = orV.length;
  [[0, 0.52, 0], [0, -0.52, 0], [0.52, 0, 0], [-0.52, 0, 0], [0, 0, 0.52], [0, 0, -0.52]].forEach((p) => orV.push(p));
  [[0, 2], [0, 3], [0, 4], [0, 5], [1, 2], [1, 3], [1, 4], [1, 5], [2, 4], [4, 3], [3, 5], [5, 2]].forEach(([a, b]) => orE.push([ocBase + a, ocBase + b, 1]));

  // 2: Cluster of 6 architectural towers
  const skV = [];
  const skE = [];
  const towers = [
    {
      x: 0,
      z: 0,
      w: 0.36,
      h: 1.55,
      hi: 1
    },
    {
      x: -0.62,
      z: -0.28,
      w: 0.32,
      h: 1.10,
      hi: 0
    },
    {
      x: 0.60,
      z: -0.34,
      w: 0.30,
      h: 1.24,
      hi: 0
    },
    {
      x: -0.54,
      z: 0.52,
      w: 0.30,
      h: 0.84,
      hi: 0
    },
    {
      x: 0.56,
      z: 0.48,
      w: 0.34,
      h: 0.96,
      hi: 1
    },
    {
      x: 0.02,
      z: -0.74,
      w: 0.28,
      h: 0.92,
      hi: 0
    },
  ];
  for (const tw of towers) {
    const b = skV.length;
    const hw = tw.w / 2;
    const y0 = 0.72;
    const y1 = 0.72 - tw.h;
    const pts = [
      [tw.x - hw, y0, tw.z - hw], [tw.x + hw, y0, tw.z - hw], [tw.x + hw, y0, tw.z + hw], [tw.x - hw, y0, tw.z + hw],
      [tw.x - hw, y1, tw.z - hw], [tw.x + hw, y1, tw.z - hw], [tw.x + hw, y1, tw.z + hw], [tw.x - hw, y1, tw.z + hw],
    ];
    pts.forEach((p) => skV.push(p));
    for (let i = 0; i < 4; i++) {
      skE.push([b + i, b + ((i + 1) % 4), 2]);
      skE.push([b + 4 + i, b + 4 + ((i + 1) % 4), tw.hi]);
      skE.push([b + i, b + 4 + i, tw.hi ? 1 : 0]);
    }
  }

  // 3: Faceted icosahedron prism + orbiting ring
  const bzV = [];
  const bzE = [];
  const phi = (1 + Math.sqrt(5)) / 2;
  const raw = [
    [-1, phi, 0], [1, phi, 0], [-1, -phi, 0], [1, -phi, 0],
    [0, -1, phi], [0, 1, phi], [0, -1, -phi], [0, 1, -phi],
    [phi, 0, -1], [phi, 0, 1], [-phi, 0, -1], [-phi, 0, 1],
  ];
  for (const p of raw) {
    const m = Math.hypot(p[0], p[1], p[2]);
    bzV.push([(p[0] / m) * 1.15, (p[1] / m) * 1.15, (p[2] / m) * 1.15]);
  }
  for (let i = 0; i < bzV.length; i++) {
    for (let j = i + 1; j < bzV.length; j++) {
      const d = Math.hypot(bzV[i][0] - bzV[j][0], bzV[i][1] - bzV[j][1], bzV[i][2] - bzV[j][2]);
      if (d < 1.28) {
        bzE.push([i, j, 0]);
      }
    }
  }
  const brBase = bzV.length;
  const brN = 14;
  for (let i = 0; i < brN; i++) {
    const a = (i / brN) * TAU;
    bzV.push([Math.cos(a) * 1.56, Math.cos(a * 2) * 0.22, Math.sin(a) * 1.56]);
    bzE.push([brBase + i, brBase + ((i + 1) % brN), 1]);
  }

  // 4: Twin geodesic rings + diamond spire
  const nxV = [];
  const nxE = [];
  const spire = [[0, -1.25, 0], [0, 1.25, 0], [0.64, 0, 0], [-0.64, 0, 0], [0, 0, 0.64], [0, 0, -0.64]];
  spire.forEach((p) => nxV.push(p));
  [[0, 2], [0, 3], [0, 4], [0, 5], [1, 2], [1, 3], [1, 4], [1, 5], [2, 4], [4, 3], [3, 5], [5, 2]].forEach(([a, b]) => nxE.push([a, b, 1]));
  const ringN = 18;
  const r1Base = nxV.length;
  for (let i = 0; i < ringN; i++) {
    const a = (i / ringN) * TAU;
    nxV.push([Math.cos(a) * 1.28, Math.sin(a) * 0.72, Math.sin(a) * 1.04]);
    nxE.push([r1Base + i, r1Base + ((i + 1) % ringN), 0]);
  }
  const r2Base = nxV.length;
  for (let i = 0; i < ringN; i++) {
    const a = (i / ringN) * TAU;
    nxV.push([Math.cos(a) * 1.28, -Math.sin(a) * 0.72, Math.sin(a) * 1.04]);
    nxE.push([r2Base + i, r2Base + ((i + 1) % ringN), 0]);
    if (i % 3 === 0) {
      nxE.push([r1Base + i, r2Base + i, 2]);
    }
  }

  return [
    {
      v: vaultV,
      e: vaultE
    },
    {
      v: orV,
      e: orE
    },
    {
      v: skV,
      e: skE
    },
    {
      v: bzV,
      e: bzE
    },
    {
      v: nxV,
      e: nxE
    },
  ];
})();

function drawServiceViewport(ctx, info, sIdx, vx, vy, vw, vh, t, sLeak, vis) {
  const status = info.status || 'NO DATA';
  const stCol = statusStyle(status);
  const isMumble = status === 'MUMBLE';
  const isCorrupt = status === 'CORRUPT';
  const isDown = status === 'DOWN';
  const isCheckFailed = status === 'CHECKER FAILED';
  const isIdle = status === 'NO DATA';

  ctx.save();
  ctx.beginPath();
  ctx.rect(vx, vy, vw, vh);
  ctx.clip();

  // 1. Deep viewport backdrop gradient
  const bg = ctx.createLinearGradient(vx, vy, vx, vy + vh);
  if (isDown) {
    bg.addColorStop(0, '#1B0714');
    bg.addColorStop(0.55, '#2A081A');
    bg.addColorStop(1, '#120510');
  } else if (isCorrupt) {
    bg.addColorStop(0, '#1B110A');
    bg.addColorStop(0.55, '#26180B');
    bg.addColorStop(1, '#110C1E');
  } else if (isCheckFailed) {
    bg.addColorStop(0, '#160B2E');
    bg.addColorStop(0.55, '#211145');
    bg.addColorStop(1, '#0D0924');
  } else if (isMumble || isIdle) {
    bg.addColorStop(0, '#0F1134');
    bg.addColorStop(0.55, '#181B4A');
    bg.addColorStop(1, '#0B0B26');
  } else {
    bg.addColorStop(0, '#0B0E2E');
    bg.addColorStop(0.55, '#13164A');
    bg.addColorStop(1, '#0A0A26');
  }

  ctx.fillStyle = bg;
  ctx.fillRect(vx, vy, vw, vh);

  // 2. Ambient radial core aura
  const cx = vx + vw * 0.50;
  const cy = vy + vh * (isDown ? 0.54 : 0.48);
  const pulse = G.motion === false ? 0.5 : 0.5 + 0.5 * Math.sin(((t * TAU * (isDown ? 4 : isCorrupt ? 6 : 2)) / CYCLE) * 5 + sIdx);
  const auraR = isDown ? 210 : 185;
  const aura = ctx.createRadialGradient(cx, cy, 12, cx, cy, auraR);
  if (isDown) {
    aura.addColorStop(0, G.rgba(RED, 0.34 + 0.14 * pulse));
    aura.addColorStop(0.55, G.rgba(RED, 0.12));
    aura.addColorStop(1, G.rgba(RED, 0));
  } else if (isCorrupt) {
    aura.addColorStop(0, G.rgba(AMBER, 0.30 + 0.12 * pulse));
    aura.addColorStop(0.55, G.rgba(RED, 0.10));
    aura.addColorStop(1, G.rgba(AMBER, 0));
  } else if (isCheckFailed) {
    aura.addColorStop(0, G.rgba('#8B5CF6', 0.34 + 0.10 * pulse));
    aura.addColorStop(0.55, G.rgba(C.peri, 0.10));
    aura.addColorStop(1, G.rgba('#8B5CF6', 0));
  } else if (isMumble || isIdle) {
    aura.addColorStop(0, G.rgba(C.peri, 0.28 + 0.10 * pulse));
    aura.addColorStop(0.6, G.rgba(C.blue, 0.10));
    aura.addColorStop(1, G.rgba(C.peri, 0));
  } else {
    aura.addColorStop(0, G.rgba(C.blue, 0.36));
    aura.addColorStop(0.42, G.rgba(C.citron, 0.12 + 0.05 * pulse));
    aura.addColorStop(1, G.rgba(C.blue, 0));
  }

  ctx.fillStyle = aura;
  ctx.fillRect(vx, vy, vw, vh);

  // 3. 3D Perspective Floor Grid
  const horY = vy + vh * 0.58;
  const gridCol = isDown ? RED : isCorrupt ? AMBER : isCheckFailed ? '#8B5CF6' : C.peri;
  const gridAlpha = isDown ? 0.22 : isCorrupt ? 0.20 : 0.18;
  ctx.save();
  ctx.strokeStyle = G.rgba(gridCol, gridAlpha);
  ctx.lineWidth = 1;
  for (let g = -6; g <= 6; g++) {
    const bx = cx + g * 88;
    ctx.beginPath();
    ctx.moveTo(cx + g * 18, horY);
    ctx.lineTo(bx, vy + vh + 6);
    ctx.stroke();
  }
  const scrollSpd = G.motion === false || isDown || isIdle ? 0 : isMumble ? 2 : isCorrupt ? 6 : 5;
  const phase = ((t * scrollSpd) / CYCLE) % 1;
  for (let r = 0; r < 6; r++) {
    const frac = (r + phase) / 6;
    const y = horY + Math.pow(frac, 1.85) * (vy + vh - horY + 12);
    ctx.strokeStyle = G.rgba(gridCol, gridAlpha * (0.25 + 0.75 * frac));
    ctx.beginPath();
    ctx.moveTo(vx, y);
    ctx.lineTo(vx + vw, y);
    ctx.stroke();
  }
  ctx.restore();

  // 4. Projected 3D Service Mesh
  const mesh = MESHES[sIdx % MESHES.length];
  const tAnim = G.motion === false ? 4.2 : t;
  const tNorm = isMumble ? Math.floor(tAnim * 3.5) / 3.5 : tAnim;
  const baseRy = (tNorm * TAU * (isDown || isIdle ? 1 : isMumble ? 2 : 3)) / CYCLE + sIdx * 1.1;
  const baseRx = isDown ? 0.62 : 0.34 + 0.12 * Math.sin((tNorm * TAU * 2) / CYCLE + sIdx);
  const baseRz = isDown ? 0.44 : isCorrupt ? 0.14 * Math.sin((tAnim * TAU * 8) / CYCLE) : 0;
  const vpScale = vh / 414;
  const scale3d = (isDown ? 86 : 102) * vpScale * (0.94 + 0.06 * vis);

  const drawMeshPass = (ox, oy, mainCol, hiCol, subCol, alphaMul, distort) => {
    const proj = mesh.v.map((pt, vi) => {
      let p = pt;
      if (distort > 0) {
        const jx = Math.sin(vi * 13.7 + (tAnim * TAU * 6) / CYCLE) * distort;
        const jy = Math.cos(vi * 9.3 + (tAnim * TAU * 4) / CYCLE) * distort;
        const jz = Math.sin(vi * 5.1) * distort * 0.6;
        p = [pt[0] + jx, isDown ? pt[1] * 0.62 + 0.38 + jy : pt[1] + jy, pt[2] + jz];
      } else if (isDown) {
        p = [pt[0] * 1.06, pt[1] * 0.64 + 0.34, pt[2] * 1.06];
      }

      return rotProj(p, baseRx, baseRy, baseRz, cx + ox, cy + oy, scale3d);
    });

    ctx.save();
    ctx.lineCap = 'round';
    for (const [a, b, kind] of mesh.e) {
      const pa = proj[a];
      const pb = proj[b];
      const depthA = E.clamp01((pa.d + pb.d) * 0.55);
      ctx.strokeStyle = kind === 1
        ? G.rgba(hiCol, (0.45 + 0.55 * depthA) * alphaMul)
        : kind === 2
          ? G.rgba(subCol, (0.20 + 0.35 * depthA) * alphaMul)
          : G.rgba(mainCol, (0.34 + 0.58 * depthA) * alphaMul);
      ctx.lineWidth = (kind === 1 ? 2.1 : kind === 2 ? 1.0 : 1.55) * (0.7 + 0.4 * depthA);
      ctx.beginPath();
      ctx.moveTo(pa.x, pa.y);
      ctx.lineTo(pb.x, pb.y);
      ctx.stroke();
    }
    ctx.fillStyle = G.rgba(hiCol, 0.85 * alphaMul);
    for (let i = 0; i < proj.length; i += (proj.length > 40 ? 3 : 1)) {
      const p = proj[i];
      ctx.beginPath();
      ctx.arc(p.x, p.y, 1.8 * p.d, 0, TAU);
      ctx.fill();
    }
    ctx.restore();
  };

  if (isCorrupt) {
    const gx = Math.sin((tAnim * TAU * 10) / CYCLE + sIdx) * 8;
    drawMeshPass(-gx, -2, RED, RED_HI, RED, 0.45, 0.14);
    drawMeshPass(gx, 2, C.peri, '#38BDF8', C.peri, 0.42, 0.12);
    drawMeshPass(0, 0, AMBER, AMBER_HI, RED, 0.96, 0.08);
  } else if (isDown) {
    drawMeshPass(0, 0, RED, RED_HI, '#7F1D1D', 0.85, 0.18);
  } else if (isCheckFailed) {
    drawMeshPass(0, 0, '#8B5CF6', '#DDD6FE', C.blue, 0.88, 0.06);
  } else if (isMumble || isIdle) {
    drawMeshPass(0, 0, C.peri, '#A5B4FC', C.blue, isIdle ? 0.58 : 0.92, isMumble ? 0.04 : 0);
    if (isMumble) {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate((tAnim * TAU * 5) / CYCLE);
      ctx.setLineDash([12, 10]);
      ctx.strokeStyle = G.rgba(C.peri, 0.65);
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.arc(0, 0, 108 * vpScale, 0, TAU * 0.72);
      ctx.stroke();
      ctx.restore();
    }
  } else {
    ctx.save();
    ctx.strokeStyle = G.rgba(C.citron, 0.24);
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.ellipse(cx, cy + 78 * vpScale, 126 * vpScale, 26 * vpScale, 0, 0, TAU);
    ctx.stroke();
    ctx.restore();
    drawMeshPass(0, 0, C.peri, C.citron, C.blue, 0.98, 0);
  }

  // 5. Status-specific overlays
  if (isCorrupt) {
    for (let g = 0; g < 4; g++) {
      const gy = vy + 46 + ((g * 74 + Math.floor(tAnim * 28)) % (vh - 96));
      const gw = 120 + ((g * 67) % 180);
      const gx = vx + 40 + ((g * 137 + Math.floor(tAnim * 45) * 23) % Math.max(40, vw - gw - 80));
      ctx.fillStyle = G.rgba(g % 2 ? AMBER : RED, 0.18);
      ctx.fillRect(gx, gy, gw, 5);
    }
  }

  if (isDown) {
    ctx.save();
    const stripeH = 12;
    ctx.fillStyle = G.rgba(RED, 0.22);
    ctx.fillRect(vx, vy, vw, stripeH);
    ctx.fillRect(vx, vy + vh - stripeH, vw, stripeH);
    ctx.strokeStyle = G.rgba(RED, 0.55);
    ctx.lineWidth = 6;
    for (let sx = vx - 24; sx < vx + vw + 24; sx += 22) {
      ctx.beginPath();
      ctx.moveTo(sx, vy);
      ctx.lineTo(sx + 12, vy + stripeH);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(sx, vy + vh - stripeH);
      ctx.lineTo(sx + 12, vy + vh);
      ctx.stroke();
    }
    ctx.restore();

    ctx.save();
    ctx.fillStyle = 'rgba(13, 10, 51, 0.78)';
    ctx.fillRect(vx, cy - 28, vw, 56);
    ctx.fillStyle = G.rgba(RED_HI, 0.75);
    ctx.fillRect(vx, cy - 28, vw, 1);
    ctx.fillRect(vx, cy + 27, vw, 1);
    ctx.restore();

    G.font(ctx, 'BC', 800, 32, 2.0);
    ctx.fillStyle = RED_HI;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('SERVICE DOWN', cx, cy + 1);
  }

  if (sLeak > 0.03) {
    const rg = ctx.createRadialGradient(vx + vw / 2, vy + vh / 2, vw * 0.22, vx + vw / 2, vy + vh / 2, vw * 0.62);
    rg.addColorStop(0, G.rgba(RED, 0));
    rg.addColorStop(1, G.rgba(RED, 0.42 * sLeak));
    ctx.fillStyle = rg;
    ctx.fillRect(vx, vy, vw, vh);
  }

  ctx.restore();

  ctx.strokeStyle = sLeak > 0.04
    ? G.rgba(RED_HI, 0.45 + 0.5 * sLeak)
    : (isDown ? G.rgba(RED, 0.65) : G.rgba(C.light, 0.12));
  ctx.lineWidth = (sLeak > 0.06 || isDown) ? 1.5 : 1;
  ctx.beginPath();
  ctx.moveTo(vx, vy);
  ctx.lineTo(vx + vw, vy);
  ctx.moveTo(vx, vy + vh);
  ctx.lineTo(vx + vw, vy + vh);
  ctx.stroke();
}

// Move the old value out before bringing the new one in. Keep labels and
// dividers stationary, and avoid two partial words sharing the same line.
function rollField(ctx, travel, progress, draw) {
  const old = progress < 0.5;
  if (progress <= 0 || progress >= 1) {
    draw(old);
    return;
  }

  const offset = old ? -progress : 1 - progress;
  ctx.save();
  ctx.globalAlpha *= Math.abs(2 * progress - 1);
  ctx.translate(0, travel * offset);
  draw(old);
  ctx.restore();
}

// Only the two countries exchanging the hub take curved paths. Other flags
// slide along the circumference to fill the vacated slot, in stable ID order.
function radarPositions(count, from, to, cx, cy, radius, progress) {
  const ring = G.ring(count - 1, cx, cy, radius);
  const center = {
    x: cx,
    y: cy
  };
  const slot = (id, focus) => id === focus ? center : ring[id < focus ? id : id - 1];
  if (progress >= 1) {
    ring.splice(to, 0, center);
    return ring;
  }

  const incoming = slot(to, from);
  const outgoing = slot(from, to);
  const side = Math.sin(outgoing.a - incoming.a) < 0 ? -1 : 1;

  return Array.from({
    length: count
  }, (_, id) => {
    const end = slot(id, to);
    const start = slot(id, from);
    if (id !== from && id !== to) {
      const angle = E.lerp(start.a, end.a, progress);
      return {
        x: cx + Math.cos(angle) * radius,
        y: cy + Math.sin(angle) * radius,
      };
    }

    const bend = side * 0.28 * Math.sin(Math.PI * progress);
    return {
      x: E.lerp(start.x, end.x, progress) - (end.y - start.y) * bend,
      y: E.lerp(start.y, end.y, progress) + (end.x - start.x) * bend,
    };
  });
}

export function drawServices(ctx, F, focusIndex, opts = {}) {
  G.motion = opts.motion !== false;
  if (!F.N) {
    return;
  }

  const tid = Math.max(0, Math.min(F.N - 1, focusIndex));
  const transition = opts.transition;
  const dir = transitionDir(transition);
  const t = F.t;
  const from = opts.teamChange?.from ?? tid;
  const elapsed = opts.teamChange?.elapsed ?? Infinity;
  const roll = (delay, duration = 400) => E.inOutCubic((elapsed - delay) / duration);
  const exchange = roll(0, 750);
  const active = exchange < 0.5 ? from : tid;
  const serviceTeam = F.serviceState[active] || [];
  const items = F.services.map((svc, idx) => ({
    svc,
    info: serviceTeam[idx] || {
      status: 'NO DATA',
      sla: null,
      score: null,
      stolen: 0,
      lost: 0,
    },
  }));
  const lk = teamLeakState(F, active);
  const redGlowSprite = G.glow(RED, 96);

  ctx.save();
  if (!opts.skipBg && (!opts.part || opts.part === 'full')) {
    K.bg(ctx, {
      grid: 0,
    });
  }

  const lx = 56;
  const lw = 532;
  const gx = 636;
  const gwTotal = 1232;
  const hairline = G.rgba(C.light, 0.13);
  const hairlineStrong = G.rgba(C.light, 0.22);

  if (opts.part !== 'carousel' && opts.part !== 'left') {
    const kDiv = staggerVis(transition, 0.08, 0.44, 0.24, 0.64);
    if (kDiv > 0.002) {
      ctx.save();
      ctx.globalAlpha = kDiv;
      ctx.fillStyle = hairline;
      ctx.fillRect(610, 52, 1, 976);
      ctx.restore();
    }
  }

  if (opts.part !== 'carousel') {
    // A1. Hero Team Identity (y = 52..210) — flat directly on #0D0A33, zero double box
    const kHero = staggerVis(transition, 0.00, 0.40, 0.46, 0.90);
    if (kHero > 0.002) {
      const hy = 52;
      ctx.save();
      ctx.globalAlpha = kHero;
      ctx.translate(0, dir * 16 * (1 - kHero));

      if (lk.hubGlow > 0.02) {
        const hg = ctx.createRadialGradient(lx + 62, hy + 72, 8, lx + 62, hy + 72, 76);
        hg.addColorStop(0, G.rgba(RED, 0.36 * lk.hubGlow));
        hg.addColorStop(1, G.rgba(RED, 0));
        ctx.fillStyle = hg;
        ctx.beginPath();
        ctx.arc(lx + 62, hy + 72, 76, 0, TAU);
        ctx.fill();
      }

      const flagTurn = E.clamp01(elapsed / 500);
      const flagId = flagTurn < 0.5 ? from : tid;
      const flag = F.teams[flagId];
      const tex = G.flagTex(flag.cc);
      G.drawFlag(ctx, lx + 62, hy + 72, 64, {
        tex,
        cloth: C.blue,
        text: tex ? undefined : flag.tag,
        textColor: C.light,
        tint: lk.hubGlow > 0.02 ? [RED, 0.34 * lk.hubGlow] : null,
        pole: C.light,
        t,
        phase: flagId * 0.7,
        amp: 0.075,
        shade: 0.85,
        poleLen: 0.42,
        unfurl: E.outCubic(Math.abs(2 * flagTurn - 1)),
        stroke: lk.hubGlow > 0.04 ? G.rgba(RED_HI, 0.4 + 0.5 * lk.hubGlow) : G.rgba(C.light, 0.22),
        strokeW: lk.hubGlow > 0.04 ? 2.2 : 1.4,
      });

      const hx = lx + 148;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      G.font(ctx, 'PM', 600, 13, 1.3);
      rollField(ctx, 16, roll(50), (old) => {
        const rank = Math.round(F.scoreRank[old ? from : tid]) + 1;
        ctx.fillStyle = rank <= 3 ? C.citron : C.peri;
        ctx.fillText(`RANK #${String(rank).padStart(2, '0')}`, hx, hy + 36);
      });

      rollField(ctx, 36, roll(100), (old) => {
        const name = F.teams[old ? from : tid].name;
        G.font(ctx, 'BC', 800, 76, 0);
        const nw = ctx.measureText(name).width;
        if (nw > lw - 148) {
          G.font(ctx, 'BC', 800, Math.floor(76 * ((lw - 148) / nw)), 0);
        }

        ctx.fillStyle = C.light;
        ctx.fillText(name, hx, hy + 118);
      });

      ctx.fillStyle = hairline;
      ctx.fillRect(lx, hy + 154, lw, 1);
      ctx.restore();
    }

    // A2. Three Flat KPI Columns (y = 224..324) — 1px vertical dividers, zero boxes
    const ky = 224;
    const kh = 92;
    const w1 = 212;
    const w2 = 160;
    const w3 = lw - w1 - w2;
    const kpiVis = (idx) => staggerVis(
      transition,
      0.10 + idx * 0.06, 0.48 + idx * 0.06,
      0.34 + (2 - idx) * 0.06, 0.76 + (2 - idx) * 0.06,
    );
    const withCol = (tx, kv, showDivider, fn) => {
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

    // KPI 1: Total Score
    withCol(lx, kpiVis(0), false, () => {
      G.font(ctx, 'PM', 500, 11, 1.3);
      ctx.fillStyle = G.rgba(C.light, 0.54);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      ctx.fillText('TOTAL SCORE', lx, ky + 20);
      rollField(ctx, 20, roll(150), (old) => {
        const scoreObj = F.scores[old ? from : tid];
        const dc = t - scoreObj.last;
        const scoreText = scoreObj.score.toFixed(1);
        const prevText = scoreObj.prev.toFixed(1);
        G.font(ctx, 'SG', 700, 36);
        const digitW = ctx.measureText('0').width;
        const dotW = ctx.measureText('.').width;
        let estW = 0;
        for (const ch of scoreText) {
          estW += /[0-9]/.test(ch) ? digitW : ch === '.' ? dotW : ctx.measureText(ch).width;
        }

        const maxScoreW = w1 - 48;
        const sfs = estW > maxScoreW ? Math.floor(36 * (maxScoreW / estW)) : 36;
        G.font(ctx, 'SG', 700, sfs);
        const scoreW = G.rollText(ctx, scoreText, prevText, dc / 0.45, lx, ky + 72, sfs, C.citron, 'left', scoreObj.lastD >= 0 ? 1 : -1);
        G.font(ctx, 'PM', 500, 11, 0.8);
        ctx.fillStyle = G.rgba(C.light, 0.52);
        ctx.textAlign = 'left';
        ctx.fillText('PTS', lx + scoreW + 8, ky + 70);
      });
      const scoreObj = F.scores[active];
      const dc = t - scoreObj.last;
      if (dc >= 0 && dc < 2.2 && scoreObj.streakN > 0) {
        const pos = scoreObj.streak >= 0;
        const chipTxt = G.fp(scoreObj.streak);
        G.font(ctx, 'SG', 700, 12);
        const cw = ctx.measureText(chipTxt).width + 14;
        ctx.fillStyle = pos ? C.citron : RED;
        ctx.beginPath();
        ctx.roundRect(lx + w1 - cw - 12, ky + 6, cw, 20, 10);
        ctx.fill();
        ctx.fillStyle = C.night;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(chipTxt, lx + w1 - cw / 2 - 12, ky + 16.5);
      }
    });

    // KPI 2: Flags
    const k2x = lx + w1;
    withCol(k2x, kpiVis(1), true, () => {
      const tx = k2x + 18;
      G.font(ctx, 'PM', 500, 11, 1.3);
      ctx.fillStyle = G.rgba(C.light, 0.54);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      ctx.fillText('FLAGS', tx, ky + 20);
      rollField(ctx, 20, roll(200), (old) => {
        const stat = F.stats[old ? from : tid];
        G.font(ctx, 'SG', 700, 26);
        ctx.fillStyle = C.citron;
        ctx.fillText(`+${stat.stolen}`, tx, ky + 70);
        const pw = ctx.measureText(`+${stat.stolen}`).width;
        ctx.save();
        if (lk.hubGlow > 0.05) {
          ctx.shadowColor = G.rgba(RED, 0.55 * lk.hubGlow);
          ctx.shadowBlur = 10 * lk.hubGlow;
        }

        ctx.fillStyle = lk.hubGlow > 0.25 ? RED_HI : '#FF5C7A';
        ctx.fillText(`-${stat.lost}`, tx + pw + 12, ky + 70);
        ctx.restore();
      });
    });

    // KPI 3: SLA weighted by the number of checks
    const k3x = k2x + w2;
    const avgSla = F.stats[tid].sla;
    const oldSla = F.stats[from].sla;
    const slaTurn = roll(250);
    withCol(k3x, kpiVis(2), true, (kv) => {
      const tx = k3x + 18;
      const bw = w3 - 18;
      G.font(ctx, 'PM', 500, 11, 1.3);
      ctx.fillStyle = G.rgba(C.light, 0.54);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      ctx.fillText('SLA', tx, ky + 20);
      G.font(ctx, 'SG', 700, 28);
      ctx.fillStyle = C.light;
      rollField(ctx, 16, slaTurn, (old) => {
        const value = old ? oldSla : avgSla;
        ctx.fillText(value === null ? '–' : `${value.toFixed(1)}%`, tx, ky + 66);
      });
      ctx.fillStyle = G.rgba(C.light, 0.12);
      ctx.fillRect(tx, ky + 80, bw, 4);
      const bar = E.lerp(oldSla ?? 0, avgSla ?? 0, slaTurn);
      if (bar > 0) {
        ctx.fillStyle = C.peri;
        ctx.fillRect(tx, ky + 80, bw * E.clamp01(bar / 100) * kv, 4);
      }
    });

    const kKpiRule = staggerVis(transition, 0.14, 0.52, 0.28, 0.68);
    if (kKpiRule > 0.002) {
      ctx.save();
      ctx.globalAlpha = kKpiRule;
      ctx.fillStyle = hairline;
      ctx.fillRect(lx, 334, lw, 1);
      ctx.restore();
    }

    // A3. Floating Single-Ring Flag Radar (y = 352..784) — directly on #0D0A33, no box around circle!
    const kRadar = staggerVis(transition, 0.18, 0.60, 0.20, 0.66);
    if (kRadar > 0.002) {
      const ry = 352;
      const rh = 432;
      const rcx = lx + lw / 2;
      const rcy = ry + rh / 2;
      const rRad = 166;
      ctx.save();
      ctx.globalAlpha = kRadar;
      ctx.translate(rcx, rcy + dir * 18 * (1 - kRadar));
      const sc = 0.96 + 0.04 * kRadar;
      ctx.scale(sc, sc);
      ctx.translate(-rcx, -rcy);

      // Single clean outer flag ring
      ctx.strokeStyle = G.rgba(C.peri, 0.22);
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(rcx, rcy, rRad, 0, TAU);
      ctx.stroke();

      const pos = radarPositions(F.N, from, tid, rcx, rcy, rRad, exchange);
      const hubVisibility = Math.abs(2 * exchange - 1);
      ctx.save();
      ctx.globalAlpha *= hubVisibility;
      const heat = F.tl.heat(t, 9);
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.lineCap = 'round';
      for (let th = 0; th < F.N; th++) {
        for (let v = 0; v < F.N; v++) {
          const h = heat[th][v];
          if (h < 0.04 || (th !== active && v !== active)) {
            continue;
          }

          const pa = pos[v];
          const pb = pos[th];
          const mx = (pa.x + pb.x) / 2;
          const my = (pa.y + pb.y) / 2;
          const dx = pb.x - pa.x;
          const dy = pb.y - pa.y;
          const col = th === active ? C.citron : RED;
          ctx.strokeStyle = G.rgba(col, Math.min(0.55, 0.14 + h * 0.18));
          ctx.lineWidth = Math.min(3.5, 1.2 + h * 1.1);
          ctx.beginPath();
          ctx.moveTo(pa.x, pa.y);
          ctx.quadraticCurveTo(mx - dy * 0.15, my + dx * 0.15, pb.x, pb.y);
          ctx.stroke();
        }
      }
      ctx.restore();

      for (const e of F.flying) {
        if (e.thief !== active && e.victim !== active) {
          continue;
        }

        const isLoss = e.victim === active;
        const u = (t - e.t0) / e.dur;
        if (u < 0 || u > 1.25) {
          continue;
        }

        const pa = pos[e.victim];
        const pb = pos[e.thief];
        const mx = (pa.x + pb.x) / 2;
        const my = (pa.y + pb.y) / 2;
        const dx = pb.x - pa.x;
        const dy = pb.y - pa.y;
        const cx2 = mx - dy * 0.16;
        const cy2 = my + dx * 0.16;
        const pt = (s) => {
          const w = 1 - s;
          return {
            x: w * w * pa.x + 2 * w * s * cx2 + s * s * pb.x,
            y: w * w * pa.y + 2 * w * s * cy2 + s * s * pb.y,
          };
        };
        const head = E.inOutCubic(Math.min(1, u));
        const tail = E.inOutCubic(Math.max(0, Math.min(1, u - 0.36)));
        const fade = u > 1 ? 1 - (u - 1) / 0.25 : 1;
        if (head <= tail + 0.005) {
          continue;
        }

        const col = isLoss ? RED : C.citron;
        ctx.save();
        ctx.lineCap = 'round';
        for (let i = 0; i < 10; i++) {
          const s0 = E.lerp(tail, head, i / 10);
          const s1 = E.lerp(tail, head, (i + 1) / 10);
          const a = pt(s0);
          const b = pt(s1);
          const f = (i + 1) / 10;
          ctx.strokeStyle = G.rgba(isLoss && i >= 7 ? RED_HI : col, 0.92 * fade * f * f);
          ctx.lineWidth = (isLoss ? 4.8 : 4.2) * f;
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.stroke();
        }
        if (u <= 1) {
          const hp = pt(head);
          const hr = isLoss ? 22 : 15;
          const gr = ctx.createRadialGradient(hp.x, hp.y, 1, hp.x, hp.y, hr);
          gr.addColorStop(0, G.rgba(col, 0.95));
          gr.addColorStop(1, G.rgba(col, 0));
          ctx.fillStyle = gr;
          ctx.beginPath();
          ctx.arc(hp.x, hp.y, hr, 0, TAU);
          ctx.fill();
          const ftex = G.flagTex(F.teams[e.victim].cc);
          if (ftex) {
            G.drawFlag(ctx, hp.x, hp.y, isLoss ? 12 : 10, {
              tex: ftex,
              tint: isLoss ? [RED, 0.42] : null,
              pole: isLoss ? RED_HI : col,
              t,
              phase: e.victim,
              amp: 0.12,
              shade: 0.7,
              poleLen: 0.28,
              stroke: isLoss ? RED_HI : col,
              strokeW: 1.4,
            });
          }
        }

        ctx.restore();
      }

      ctx.restore();

      // Center Hub
      ctx.save();
      ctx.globalAlpha *= hubVisibility;
      const dInC = t - F.lastIn[active];
      const dOutC = lk.dStart;
      const hotC = dInC >= 0 ? E.clamp01(1 - dInC / 0.85) : 0;
      const leakC = lk.hubGlow;
      if (leakC > 0.02) {
        const rg = ctx.createRadialGradient(rcx, rcy, 12, rcx, rcy, 96);
        rg.addColorStop(0, G.rgba(RED, 0.52 * leakC));
        rg.addColorStop(1, G.rgba(RED, 0));
        ctx.fillStyle = rg;
        ctx.beginPath();
        ctx.arc(rcx, rcy, 96, 0, TAU);
        ctx.fill();
      }

      if (dOutC >= 0 && dOutC < 0.95) {
        const k = dOutC / 0.95;
        ctx.strokeStyle = G.rgba(RED, 0.9 * (1 - k));
        ctx.lineWidth = 3.5 * (1 - k) + 0.6;
        ctx.beginPath();
        ctx.arc(rcx, rcy, 44 + 48 * E.outCubic(k), 0, TAU);
        ctx.stroke();
      }

      if (dInC >= 0 && dInC < 0.95) {
        const k = dInC / 0.95;
        ctx.strokeStyle = G.rgba(C.citron, 0.85 * (1 - k));
        ctx.lineWidth = 4 * (1 - k) + 0.6;
        ctx.beginPath();
        ctx.arc(rcx, rcy, 44 + 52 * E.outExpo(k), 0, TAU);
        ctx.stroke();
      }

      ctx.fillStyle = G.rgba(C.night, 0.94);
      ctx.beginPath();
      ctx.arc(rcx, rcy, 48, 0, TAU);
      ctx.fill();
      const showRed = leakC > hotC && leakC > 0.03;
      ctx.strokeStyle = showRed ? G.mix(C.citron, RED, E.clamp01(leakC * 1.25)) : G.rgba(C.citron, 0.82);
      ctx.lineWidth = showRed ? 3 : 2.4;
      ctx.beginPath();
      ctx.arc(rcx, rcy, 48, 0, TAU);
      ctx.stroke();
      ctx.restore();

      // Draw each flag exactly once. Cloth and pole travel together, including
      // the frame in which the active country changes.
      const miniFlagSz = Math.round(20 - 3 * E.clamp01((F.N - 14) / 8));
      for (let idx = 0; idx < F.N; idx++) {
        const weight = idx === tid ? exchange : idx === from ? 1 - exchange : 0;
        const p = pos[idx];
        const dHitLoss = t - lk.rivalRecvLoss[idx];
        const dGaveSteal = t - lk.rivalGaveSteal[idx];
        const leak = hubVisibility * (idx === active ? leakC : E.clamp01(1 - dHitLoss / 0.78));
        const hot = hubVisibility * (idx === active ? hotC : E.clamp01(1 - dGaveSteal / 0.70));
        if (idx !== active && leak > 0.02) {
          ctx.save();
          ctx.globalAlpha *= 0.75 * leak;
          ctx.drawImage(redGlowSprite, p.x - 26, p.y - 26, 52, 52);
          ctx.restore();
        }

        const tex = G.flagTex(F.teams[idx].cc);
        const useHot = hot >= leak && hot > 0.02;
        const size = E.lerp(tex ? miniFlagSz : miniFlagSz - 2, 34, weight);
        G.drawFlag(ctx, p.x + 3 * weight, p.y + 2 * weight, size, {
          tex,
          cloth: C.blue,
          text: tex ? undefined : F.teams[idx].tag,
          textColor: C.light,
          tint: useHot ? [C.citron, 0.55 * hot] : [RED, 0.60 * leak],
          pole: G.rgba(C.light, E.lerp(0.75, 1, weight)),
          t,
          phase: idx * 0.7,
          amp: E.lerp(0.06, 0.09, weight),
          shade: E.lerp(0.8, 0.9, weight),
          poleLen: E.lerp(0.72, 0.28, weight),
          stroke: useHot ? G.rgba(C.citron, hot) : (leak > 0.02 ? G.rgba(RED_HI, leak) : G.rgba(C.light, 0.2)),
          strokeW: (useHot || leak > 0.02) ? 2 : E.lerp(0.9, 1.2, weight),
        });
      }

      // Clear the label before either travelling flag can cross its baseline.
      ctx.globalAlpha *= E.clamp01((hubVisibility - 0.65) / 0.35);
      G.font(ctx, 'BC', 700, 15, 0.8);
      ctx.fillStyle = C.light;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(F.teams[active].name, rcx, rcy + 64);

      const groups = K.flagGroups(F);
      const cg = groups[active];
      const lg = lk.lossGroup;
      if (lg && (!cg || lg.last >= cg.last)) {
        const k = (t - lg.last) / 1.35;
        const ex = 1 - E.inExpo((k - 0.65) / 0.35);
        ctx.save();
        ctx.globalAlpha *= ex;
        ctx.shadowColor = G.rgba(RED, 0.9);
        ctx.shadowBlur = 12;
        G.font(ctx, 'SG', 700, 19);
        ctx.fillStyle = RED_HI;
        ctx.fillText(`-${lg.n} ${lg.n === 1 ? 'FLAG' : 'FLAGS'}`, rcx, rcy - 66 - 8 * E.outCubic(k));
        ctx.restore();
      } else if (cg) {
        const k = (t - cg.last) / 1.3;
        const ex = 1 - E.inExpo((k - 0.65) / 0.35);
        ctx.save();
        ctx.globalAlpha *= ex;
        G.font(ctx, 'SG', 700, 19);
        ctx.fillStyle = C.citron;
        ctx.fillText(`+${cg.n} ${cg.n === 1 ? 'FLAG' : 'FLAGS'}`, rcx, rcy - 66 - 8 * E.outCubic(k));
        ctx.restore();
      }

      ctx.restore();
    }

    // A4. Bottom Live Telemetry & Round Timer Strip (y = 816..1028) — flat directly on #0D0A33
    const kFeed = staggerVis(transition, 0.28, 0.68, 0.12, 0.56);
    if (kFeed > 0.002) {
      const fy = 816;
      ctx.save();
      ctx.globalAlpha = kFeed;
      ctx.translate(0, dir * 14 * (1 - kFeed));

      ctx.fillStyle = hairline;
      ctx.fillRect(lx, fy, lw, 1);

      G.font(ctx, 'PM', 500, 11, 1.3);
      ctx.fillStyle = G.rgba(C.light, 0.54);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      const roundText = F.round > 0 ? `ROUND ${F.round}${F.totalRounds ? ` / ${F.totalRounds}` : ''}` : 'WAITING FOR ROUND';
      ctx.fillText(roundText, lx, fy + 26);

      const tr = F.clockAvailable === false ? {
        cur: '–:––',
        prev: '–:––',
        k: 1,
      } : G.timerRoll(F.remaining, F.roundLen, F.clockPaused);
      G.font(ctx, 'SG', 700, 20);
      ctx.textBaseline = 'alphabetic';
      G.rollText(ctx, tr.cur, tr.prev, tr.k, lx + lw, fy + 33, 20, C.citron, 'right');

      ctx.fillStyle = hairlineStrong;
      ctx.fillRect(lx, fy + 44, lw, 1);

      ctx.globalAlpha *= Math.abs(2 * roll(175) - 1);
      const recent = F.recent || [];
      const teamEvs = recent.filter((e) => e.thief === active || e.victim === active).slice(0, 4);
      const feedEvs = teamEvs.length ? teamEvs : recent.slice(0, 4);
      if (!feedEvs.length) {
        G.font(ctx, 'PM', 500, 12, 0.6);
        ctx.fillStyle = G.rgba(C.light, 0.42);
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText('LIVE FLAG STREAM / STANDBY', lx, fy + 92);
      } else {
        for (let i = 0; i < feedEvs.length; i++) {
          const e = feedEvs[i];
          const isLoss = e.victim === active;
          const involvesTeam = e.thief === active || e.victim === active;
          const other = F.teams[isLoss ? e.thief : e.victim] || F.teams[0];
          const svc = items[e.service % Math.max(1, items.length)]?.svc;
          const rowY = fy + 68 + i * 38;
          const age = t - e.ta;
          const fresh = age >= 0 ? E.clamp01(1 - age / 1.4) : 0;

          if (fresh > 0.05) {
            ctx.fillStyle = G.rgba(isLoss ? RED : C.citron, 0.11 * fresh);
            ctx.fillRect(lx, rowY - 15, lw, 30);
          }

          G.font(ctx, 'PM', 600, 11, 0.6);
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillStyle = isLoss ? '#FF5C7A' : C.citron;
          ctx.fillText(involvesTeam ? (isLoss ? 'LOST' : 'STOLE') : 'FLAG', lx, rowY + 0.5);

          G.font(ctx, 'BC', 700, 17, 0.5);
          ctx.fillStyle = C.light;
          ctx.fillText(svc?.name || 'SERVICE', lx + 56, rowY + 0.5);

          G.font(ctx, 'PM', 400, 12, 0.2);
          ctx.fillStyle = G.rgba(C.light, 0.62);
          const shortName = (name) => {
            if (!name) {
              return '';
            }

            if (name === 'UNITED ARAB EMIRATES') {
              return 'UAE';
            }

            if (name === 'UNITED KINGDOM') {
              return 'UK';
            }

            if (name === 'UNITED STATES') {
              return 'USA';
            }

            if (name === 'SAUDI ARABIA') {
              return 'SAUDI';
            }

            return name;
          };
          const peerRaw = involvesTeam
            ? `${isLoss ? '→' : '←'} ${shortName(other.name)}`
            : `${shortName(F.teams[e.thief]?.name)} ← ${shortName(F.teams[e.victim]?.name)}`;
          const maxPeerW = (e.delta ? lx + lw - 82 : lx + lw) - (lx + 148);
          let peer = peerRaw;
          while (peer.length > 4 && ctx.measureText(peer).width > maxPeerW) {
            peer = `${peer.slice(0, -2)}…`;
          }

          ctx.fillText(peer, lx + 148, rowY + 0.5);

          if (e.delta) {
            G.font(ctx, 'SG', 700, 14);
            ctx.textAlign = 'right';
            ctx.fillStyle = isLoss ? '#FF5C7A' : C.citron;
            ctx.fillText(G.fp(isLoss ? -Math.abs(e.delta) : Math.abs(e.delta)), lx + lw, rowY + 0.5);
          }

          if (i < feedEvs.length - 1) {
            ctx.fillStyle = hairline;
            ctx.fillRect(lx, rowY + 19, lw, 1);
          }
        }
      }

      ctx.restore();
    }
  }

  // B. RIGHT STAGE — 3D HORIZONTAL SERVICE CAROUSEL + MINIMALIST STATUS STRIP
  if (opts.part !== 'left' && items.length > 0) {
    const M = items.length;
    const carCX = gx + gwTotal / 2;
    const car = opts.film?.update(items, G.motion, CAR_ANIM) ?? carouselState(opts.carouselElapsed ?? 0, G.motion);
    const kCar = staggerVis(transition, 0.16, 0.72, 0.14, 0.64);

    if (kCar > 0.002) {
      ctx.save();
      ctx.globalAlpha = kCar;
      const trackY = 770;
      ctx.strokeStyle = G.rgba(C.light, 0.10);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.ellipse(carCX, trackY, 460, 22, 0, 0, TAU);
      ctx.stroke();
      ctx.restore();

      const cardW = 736;
      const topH = 56;
      const vidW = 736;
      const vidH = 414;
      const botH = 66;
      const cardH = topH + vidH + botH;
      const carCY = 472;
      const rx = M > 1 ? 352 : 0;
      const ry = M > 1 ? 112 : 0;

      const order = [];
      for (let s = 0; s < M; s++) {
        const theta = M > 1 ? ((s - car.pos) * TAU) / M : 0;
        const cosT = Math.cos(theta);
        const sinT = Math.sin(theta);
        const depth = (cosT + 1) * 0.5;
        const scale = M > 1 ? 0.44 + 0.56 * Math.pow(depth, 1.55) : 1;
        const x = carCX + sinT * rx;
        const y = carCY - (1 - cosT) * ry;
        order.push({
          s,
          cosT,
          depth,
          scale,
          x,
          y
        });
      }
      order.sort((a, b) => a.cosT - b.cosT);

      for (const node of order) {
        const { s, depth, scale, x, y } = node;
        const { svc, info } = items[s];
        const stCol = statusStyle(info.status);
        const previousStatus = F.serviceState[from][s].status;
        const nextStatus = F.serviceState[tid][s].status;
        const statusProgress = previousStatus === nextStatus ? 1 : roll(175);
        const banner = statusProgress === 1 ? stCol.bg
          : G.mix(statusStyle(previousStatus).bg, statusStyle(nextStatus).bg, statusProgress);
        const sLeak = lk.svcLeak[s] || 0;
        const isDown = info.status === 'DOWN';

        const entScale = (0.94 + 0.06 * kCar) * scale;
        const entY = y + dir * 24 * (1 - kCar);
        const cardAlpha = kCar * (0.58 + 0.42 * depth);

        ctx.save();
        ctx.globalAlpha = cardAlpha;
        ctx.translate(x, entY);
        ctx.scale(entScale, entScale);
        ctx.translate(-cardW / 2, -cardH / 2);

        // Elevation shadow only for foreground depth separation in the 3D carousel
        ctx.save();
        if (depth > 0.65) {
          ctx.shadowColor = G.rgba('#030214', 0.68 * depth);
          ctx.shadowBlur = 24 * depth;
          ctx.shadowOffsetY = 12 * depth;
        }

        ctx.fillStyle = isDown ? '#1E0816' : '#11103B';
        ctx.beginPath();
        ctx.roundRect(0, 0, cardW, cardH, 14);
        ctx.fill();
        ctx.restore();

        if (sLeak > 0.02) {
          ctx.fillStyle = G.rgba(RED, 0.10 * sLeak);
          ctx.beginPath();
          ctx.roundRect(0, 0, cardW, cardH, 14);
          ctx.fill();
        }

        // Geometric service mark directly in monitor header (no nested square box)
        ctx.save();
        ctx.translate(28, topH / 2);
        G.shapePath(ctx, svc.shape, 16);
        ctx.fillStyle = banner;
        ctx.fill();
        ctx.restore();

        G.font(ctx, 'BC', 800, 30, 0.6);
        ctx.fillStyle = C.light;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(svc.name, 52, topH / 2 + 1);

        rollField(ctx, 16, roll(175), (old) => {
          const cell = F.serviceState[old ? from : tid][s] ?? info;
          G.font(ctx, 'SG', 700, 22);
          ctx.fillStyle = isDown ? RED_HI : C.light;
          ctx.textAlign = 'right';
          ctx.textBaseline = 'middle';
          ctx.fillText(cell.sla == null ? '–' : `${cell.sla.toFixed(1)}%`, cardW - 22, topH / 2 + 0.5);

          G.font(ctx, 'PM', 500, 12);
          ctx.fillStyle = G.rgba(C.light, 0.54);
          ctx.fillText(cell.score == null ? '–' : `${cell.score.toFixed(1)} PTS`, cardW - 110, topH / 2 + 0.5);
        });

        ctx.save();
        ctx.globalAlpha *= 0.25 + 0.75 * Math.abs(2 * statusProgress - 1);
        if (!opts.film?.draw(ctx, items[s], s, topH, vidW, vidH)) {
          drawServiceViewport(ctx, info, s, 0, topH, vidW, vidH, t, sLeak, kCar);
        }

        ctx.restore();

        const by = topH + vidH;
        ctx.fillStyle = banner;
        ctx.beginPath();
        ctx.roundRect(0, by, cardW, botH, [0, 0, 14, 14]);
        ctx.fill();

        G.font(ctx, 'BC', 800, 34, 3.0);
        ctx.fillStyle = stCol.fg;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        rollField(ctx, 24, statusProgress, () => {
          ctx.fillText(info.status, cardW / 2, by + botH / 2 + 1);
        });

        if (depth < 0.99) {
          ctx.fillStyle = G.rgba(C.night, (1 - depth) * 0.58);
          ctx.beginPath();
          ctx.roundRect(0, 0, cardW, cardH, 14);
          ctx.fill();
        }

        ctx.strokeStyle = isDown
          ? G.rgba(RED, 0.50 + 0.40 * depth)
          : sLeak > 0.04
            ? G.rgba(RED_HI, 0.35 + 0.55 * sLeak)
            : depth > 0.85
              ? G.rgba(stCol.bg, info.status === 'UP' ? 0.45 : 0.72)
              : G.rgba(C.light, 0.14);
        ctx.lineWidth = (depth > 0.85 || isDown) ? 1.5 : 1;
        ctx.beginPath();
        ctx.roundRect(0, 0, cardW, cardH, 14);
        ctx.stroke();

        ctx.restore();
      }
    }

    // B2. Minimalist 5-Column Horizontal Service Status Strip (y = 852..1026) — zero nested boxes!
    const dy0 = 852;
    const dockH = 172;
    const dockCount = Math.min(M, 6);
    const colW = gwTotal / Math.max(1, dockCount);

    const kDockRule = staggerVis(transition, 0.24, 0.62, 0.04, 0.42);
    if (kDockRule > 0.002) {
      ctx.save();
      ctx.globalAlpha = kDockRule;
      ctx.fillStyle = hairline;
      ctx.fillRect(gx, dy0, gwTotal, 1);
      ctx.restore();
    }

    for (let s = 0; s < dockCount; s++) {
      const kSlot = staggerVis(
        transition,
        0.26 + s * 0.06, 0.66 + s * 0.06,
        0.00 + (dockCount - 1 - s) * 0.05, 0.38 + (dockCount - 1 - s) * 0.05,
      );
      if (kSlot <= 0.002) {
        continue;
      }

      const { svc, info } = items[s];
      const stCol = statusStyle(info.status);
      const theta = M > 1 ? ((s - car.pos) * TAU) / M : 0;
      const focus = M > 1 ? E.clamp01((Math.cos(theta) - 0.38) / 0.62) : 1;
      const sx0 = gx + s * colW;
      const tx = s === 0 ? sx0 : sx0 + 22;

      ctx.save();
      ctx.globalAlpha = kSlot * (0.64 + 0.36 * focus);
      ctx.translate(0, dir * 14 * (1 - kSlot));

      // Vertical column divider
      if (s > 0) {
        ctx.fillStyle = hairline;
        ctx.fillRect(sx0, dy0 + 18, 1, dockH - 28);
      }

      // Active column top indicator bar (with hold progress)
      if (focus > 0.25) {
        ctx.fillStyle = G.rgba(C.light, 0.14 * focus);
        ctx.fillRect(sx0, dy0, colW, 3);
        const prog = M > 1 && !car.moving ? car.progress : 1;
        ctx.fillStyle = stCol.bg;
        ctx.fillRect(sx0, dy0, colW * prog, 3);
      }

      // Geometric mark + Service Name
      ctx.save();
      ctx.translate(tx + 7, dy0 + 36);
      G.shapePath(ctx, svc.shape, 13);
      ctx.fillStyle = stCol.bg;
      ctx.fill();
      ctx.restore();

      G.font(ctx, 'BC', 800, 26, 0.5);
      ctx.fillStyle = C.light;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(svc.name, tx + 24, dy0 + 37);

      rollField(ctx, 24, roll(150 + 50 * s, 350), (old) => {
        const cell = F.serviceState[old ? from : tid][s] ?? info;
        // SLA %
        G.font(ctx, 'SG', 700, 32);
        ctx.fillStyle = cell.status === 'DOWN' ? '#FF5C7A' : C.light;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'alphabetic';
        ctx.fillText(cell.sla == null ? '–' : `${cell.sla.toFixed(1)}%`, tx, dy0 + 96);

        // PTS
        G.font(ctx, 'PM', 500, 12, 0.5);
        ctx.fillStyle = G.rgba(C.light, 0.62);
        ctx.fillText(cell.score == null ? '–' : `${cell.score.toFixed(1)} PTS`, tx, dy0 + 118);

        // Clean typographic status line at bottom of column
        G.font(ctx, 'PM', 600, 13, 1.3);
        ctx.fillStyle = cell.status === 'UP' ? C.citron : cell.status === 'DOWN' ? '#FF5C7A' : statusStyle(cell.status).bar;
        ctx.fillText(cell.status, tx, dy0 + 150);
      });
      ctx.restore();
    }
  }

  ctx.restore();
}

function globalServiceSummary(F) {
  const t = F.t;
  const S = F.services.length;
  const leak = new Array(S).fill(0);

  if (F.tl?.events) {
    for (const e of F.tl.events) {
      if (e.t0 > t || t - e.t0 > 1.5) {
        continue;
      }

      const si = e.service % Math.max(1, S);
      const intensity = E.clamp01(1 - (t - e.t0) / 1.5);
      if (intensity > leak[si]) {
        leak[si] = intensity;
      }
    }
  }

  return F.services.map((svc, si) => {
    let up = 0;
    const statuses = new Set();
    let observed = 0;
    let stolen = 0;

    for (let ti = 0; ti < F.N; ti++) {
      const cell = F.serviceState?.[ti]?.[si];
      const st = cell?.status || 'NO DATA';
      if (st !== 'NO DATA') {
        observed += 1;
        statuses.add(st);
        up += Number(st === 'UP');
      }

      stolen += cell?.stolen ?? 0;
    }

    const status = statuses.size > 1 ? 'MIXED' : statuses.values().next().value ?? 'NO DATA';

    return {
      svc,
      leak: leak[si] || 0,
      info: {
        status,
        sla: svc.sla,
        up,
        observed,
        stolen,
      },
    };
  });
}

export function drawServicesRing(ctx, F, opts = {}) {
  G.motion = opts.motion !== false;
  if (!F.services?.length) {
    return;
  }

  const transition = opts.transition;
  const dir = transitionDir(transition);
  const t = F.t;
  const items = globalServiceSummary(F);
  const M = items.length;

  ctx.save();
  if (!opts.skipBg && (!opts.part || opts.part === 'full')) {
    K.bg(ctx, {
      grid: 0,
    });
  }

  const carCX = 960;
  const carCY = opts.portrait ? 804 : 436;
  const car = opts.film?.update(items, G.motion, CAR_ANIM) ?? carouselState(opts.carouselElapsed ?? 0, G.motion);
  const carPos = M > 0 ? car.pos % M : 0;
  const kCar = staggerVis(transition, 0.12, 0.68, 0.12, 0.64);

  if (kCar > 0.002) {
    const cardW = 860;
    const topH = 62;
    const vidW = 860;
    const vidH = 484;
    const botH = 72;
    const cardH = topH + vidH + botH;
    const rx = M > 1 ? (opts.portrait ? 85 : 520) : 0;
    const ry = M > 1 ? (opts.portrait ? 300 : 128) : 0;

    const order = [];
    for (let s = 0; s < M; s++) {
      const theta = M > 1 ? ((s - carPos) * TAU) / M : 0;
      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);
      const depth = (cosT + 1) * 0.5;
      const scale = M > 1 ? 0.44 + 0.56 * Math.pow(depth, 1.55) : 1;
      const x = carCX + sinT * rx;
      const y = carCY - (1 - cosT) * ry;
      order.push({
        s,
        cosT,
        depth,
        scale,
        x,
        y,
      });
    }
    order.sort((a, b) => a.cosT - b.cosT);

    for (const node of order) {
      const { s, depth, scale, x, y } = node;
      const { svc, info, leak: sLeak } = items[s];
      const stCol = statusStyle(info.status === 'MIXED' ? 'MUMBLE' : info.status);
      const isDown = info.status === 'DOWN';

      const entScale = (0.94 + 0.06 * kCar) * scale;
      const entY = y + dir * 24 * (1 - kCar);
      const cardAlpha = kCar * (0.58 + 0.42 * depth);

      ctx.save();
      ctx.globalAlpha = cardAlpha;
      ctx.translate(x, entY);
      ctx.scale(entScale, entScale);
      ctx.translate(-cardW / 2, -cardH / 2);

      ctx.save();
      if (depth > 0.65) {
        ctx.shadowColor = G.rgba('#030214', 0.68 * depth);
        ctx.shadowBlur = 28 * depth;
        ctx.shadowOffsetY = 14 * depth;
      }

      ctx.fillStyle = isDown ? '#1E0816' : '#11103B';
      ctx.beginPath();
      ctx.roundRect(0, 0, cardW, cardH, 16);
      ctx.fill();
      ctx.restore();

      if (sLeak > 0.02) {
        ctx.fillStyle = G.rgba(RED, 0.10 * sLeak);
        ctx.beginPath();
        ctx.roundRect(0, 0, cardW, cardH, 16);
        ctx.fill();
      }

      ctx.save();
      ctx.translate(32, topH / 2);
      G.shapePath(ctx, svc.shape, 18);
      ctx.fillStyle = stCol.bg;
      ctx.fill();
      ctx.restore();

      G.font(ctx, 'BC', 800, 34, 0.6);
      ctx.fillStyle = C.light;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(svc.name, 58, topH / 2 + 1, cardW - 290);

      G.font(ctx, 'SG', 700, 24);
      ctx.fillStyle = isDown ? RED_HI : C.light;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(info.sla == null ? '–' : `${info.sla.toFixed(1)}%`, cardW - 26, topH / 2 + 0.5);

      G.font(ctx, 'PM', 500, 13, 0.5);
      ctx.fillStyle = G.rgba(C.light, 0.56);
      const flagsLabel = `+${info.stolen} FLAGS`;
      ctx.fillText(flagsLabel, cardW - 126, topH / 2 + 0.5);

      if (!opts.film?.draw(ctx, items[s], s, topH, vidW, vidH)) {
        drawServiceViewport(ctx, info, s, 0, topH, vidW, vidH, t, sLeak, kCar);
      }

      const by = topH + vidH;
      ctx.fillStyle = stCol.bg;
      ctx.beginPath();
      ctx.roundRect(0, by, cardW, botH, [0, 0, 16, 16]);
      ctx.fill();

      const statusBanner = info.observed > 0
        ? `${info.status}  ·  ${info.up}/${info.observed} UP`
        : info.status;
      G.font(ctx, 'BC', 800, 36, 2.4);
      ctx.fillStyle = stCol.fg;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(statusBanner, cardW / 2, by + botH / 2 + 1);

      if (depth < 0.99) {
        ctx.fillStyle = G.rgba(C.night, (1 - depth) * 0.58);
        ctx.beginPath();
        ctx.roundRect(0, 0, cardW, cardH, 16);
        ctx.fill();
      }

      ctx.strokeStyle = isDown
        ? G.rgba(RED, 0.50 + 0.40 * depth)
        : sLeak > 0.04
          ? G.rgba(RED_HI, 0.35 + 0.55 * sLeak)
          : depth > 0.85
            ? G.rgba(stCol.bg, info.status === 'UP' ? 0.45 : 0.72)
            : G.rgba(C.light, 0.14);
      ctx.lineWidth = (depth > 0.85 || isDown) ? 1.5 : 1;
      ctx.beginPath();
      ctx.roundRect(0, 0, cardW, cardH, 16);
      ctx.stroke();

      ctx.restore();
    }
  }

  ctx.restore();
}
