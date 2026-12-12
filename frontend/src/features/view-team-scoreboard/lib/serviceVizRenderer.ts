import {
  STATUS_META_BY_CODE,
  STATUS_OK,
} from "../../../shared/config/statuses.ts";

const TAU = Math.PI * 2;
const CYCLE = 30;

const C = {
  night: "#0D0A33",
  citron: "#E4FA48",
  blue: "#402FFF",
  peri: "#697EF6",
  light: "#EDF2F6",
  amber: "#F59E0B",
  amberHi: "#FBBF24",
  red: "#FF3355",
  redHi: "#FF6B85",
  slate: "#433F78",
  slateHi: "#98A4CC",
} as const;

export const CHECKER_FAILED_LABEL = "CHECKER FAILED";

export type VizStatusKey = "UP" | "CORRUPT" | "MUMBLE" | "DOWN" | "CHECK_FAILED" | "UNKNOWN";

export interface ServiceVizStyle {
  key: VizStatusKey;
  label: string;
  bg: string;
  fg: string;
  accent: string;
  glow: string;
}

export function resolveVizStatus(code?: number | null): ServiceVizStyle {
  const meta = code != null ? STATUS_META_BY_CODE[code] : undefined;

  if (code === 104) {
    return {
      key: "DOWN",
      label: meta?.label ?? "DOWN",
      bg: C.red,
      fg: C.night,
      accent: C.redHi,
      glow: C.red,
    };
  }

  if (code === 102) {
    return {
      key: "CORRUPT",
      label: meta?.label ?? "CORRUPT",
      bg: C.amber,
      fg: C.night,
      accent: C.amberHi,
      glow: C.amber,
    };
  }

  if (code === 103) {
    return {
      key: "MUMBLE",
      label: meta?.label ?? "MUMBLE",
      bg: C.peri,
      fg: C.night,
      accent: "#A5B4FC",
      glow: C.peri,
    };
  }

  if (code === 110) {
    return {
      key: "CHECK_FAILED",
      label: CHECKER_FAILED_LABEL,
      bg: C.slate,
      fg: C.light,
      accent: C.slateHi,
      glow: C.slate,
    };
  }

  if (code !== STATUS_OK) {
    return {
      key: "UNKNOWN",
      label: "NO STATUS",
      bg: C.slate,
      fg: C.light,
      accent: C.slateHi,
      glow: C.slate,
    };
  }

  return {
    key: "UP",
    label: meta?.label ?? "UP",
    bg: C.citron,
    fg: C.night,
    accent: C.citron,
    glow: C.blue,
  };
}

function rgba(hex: string, alpha: number): string {
  const clean = hex.replace("#", "");
  const full = clean.length === 3
    ? clean.split("").map((ch) => `${ch}${ch}`).join("")
    : clean;
  const num = Number.parseInt(full, 16);
  const r = (num >> 16) & 255;
  const g = (num >> 8) & 255;
  const b = num & 255;

  return `rgba(${r}, ${g}, ${b}, ${Math.max(0, Math.min(1, alpha)).toFixed(3)})`;
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

type Vec3 = [number, number, number];
type Edge = [number, number, number];

interface Mesh3D {
  v: Vec3[];
  e: Edge[];
}

function rotProj(
  p: Vec3,
  rx: number,
  ry: number,
  rz: number,
  cx: number,
  cy: number,
  scale: number,
  fov = 4.6,
) {
  let x = p[0];
  let y = p[1];
  const z = p[2];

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

function buildMeshes(): Mesh3D[] {
  // 0: VAULT - nested cube + inner lock core + orbital ring
  const vaultV: Vec3[] = [];
  const vaultE: Edge[] = [];
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      for (const sz of [-1, 1]) {
        vaultV.push([sx * 0.92, sy * 0.92, sz * 0.92]);
      }
    }
  }
  for (let i = 0; i < 8; i++) {
    for (let j = i + 1; j < 8; j++) {
      const diff =
        Number(vaultV[i][0] !== vaultV[j][0]) +
        Number(vaultV[i][1] !== vaultV[j][1]) +
        Number(vaultV[i][2] !== vaultV[j][2]);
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
      const diff =
        Number(a[0] !== b[0]) +
        Number(a[1] !== b[1]) +
        Number(a[2] !== b[2]);
      if (diff === 1) {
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

  // 1: MARKET / ORACLE - 3D torus wireframe + central octahedron
  const orV: Vec3[] = [];
  const orE: Edge[] = [];
  const segU = 18;
  const segV = 8;
  const R1 = 1.05;
  const R2 = 0.36;
  for (let u = 0; u < segU; u++) {
    const tu = (u / segU) * TAU;
    for (let v = 0; v < segV; v++) {
      const tv = (v / segV) * TAU;
      orV.push([
        (R1 + R2 * Math.cos(tv)) * Math.cos(tu),
        R2 * Math.sin(tv),
        (R1 + R2 * Math.cos(tv)) * Math.sin(tu),
      ]);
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
  const octPts: Vec3[] = [
    [0, 0.52, 0],
    [0, -0.52, 0],
    [0.52, 0, 0],
    [-0.52, 0, 0],
    [0, 0, 0.52],
    [0, 0, -0.52],
  ];
  for (const pt of octPts) {
    orV.push(pt);
  }
  const octEdges: [number, number][] = [
    [0, 2],
    [0, 3],
    [0, 4],
    [0, 5],
    [1, 2],
    [1, 3],
    [1, 4],
    [1, 5],
    [2, 4],
    [4, 3],
    [3, 5],
    [5, 2],
  ];
  for (const [a, b] of octEdges) {
    orE.push([ocBase + a, ocBase + b, 1]);
  }

  // 2: NOTES / SKYLINE - cluster of 6 architectural 3D towers
  const skV: Vec3[] = [];
  const skE: Edge[] = [];
  const towers = [
    {
      x: 0,
      z: 0,
      w: 0.36,
      h: 1.55,
      hi: 1,
    },
    {
      x: -0.62,
      z: -0.28,
      w: 0.32,
      h: 1.1,
      hi: 0,
    },
    {
      x: 0.6,
      z: -0.34,
      w: 0.3,
      h: 1.24,
      hi: 0,
    },
    {
      x: -0.54,
      z: 0.52,
      w: 0.3,
      h: 0.84,
      hi: 0,
    },
    {
      x: 0.56,
      z: 0.48,
      w: 0.34,
      h: 0.96,
      hi: 1,
    },
    {
      x: 0.02,
      z: -0.74,
      w: 0.28,
      h: 0.92,
      hi: 0,
    },
  ];
  for (const tw of towers) {
    const b = skV.length;
    const hw = tw.w / 2;
    const y0 = 0.72;
    const y1 = 0.72 - tw.h;
    const pts: Vec3[] = [
      [tw.x - hw, y0, tw.z - hw],
      [tw.x + hw, y0, tw.z - hw],
      [tw.x + hw, y0, tw.z + hw],
      [tw.x - hw, y0, tw.z + hw],
      [tw.x - hw, y1, tw.z - hw],
      [tw.x + hw, y1, tw.z - hw],
      [tw.x + hw, y1, tw.z + hw],
      [tw.x - hw, y1, tw.z + hw],
    ];
    for (const p of pts) {
      skV.push(p);
    }
    for (let i = 0; i < 4; i++) {
      skE.push([b + i, b + ((i + 1) % 4), 2]);
      skE.push([b + 4 + i, b + 4 + ((i + 1) % 4), tw.hi]);
      skE.push([b + i, b + 4 + i, tw.hi ? 1 : 0]);
    }
  }

  // 3: CLOUD / BAZAAR - faceted icosahedron + orbiting ring
  const bzV: Vec3[] = [];
  const bzE: Edge[] = [];
  const phi = (1 + Math.sqrt(5)) / 2;
  const raw: Vec3[] = [
    [-1, phi, 0],
    [1, phi, 0],
    [-1, -phi, 0],
    [1, -phi, 0],
    [0, -1, phi],
    [0, 1, phi],
    [0, -1, -phi],
    [0, 1, -phi],
    [phi, 0, -1],
    [phi, 0, 1],
    [-phi, 0, -1],
    [-phi, 0, 1],
  ];
  for (const p of raw) {
    const m = Math.hypot(p[0], p[1], p[2]);
    bzV.push([(p[0] / m) * 1.15, (p[1] / m) * 1.15, (p[2] / m) * 1.15]);
  }
  for (let i = 0; i < bzV.length; i++) {
    for (let j = i + 1; j < bzV.length; j++) {
      const dist = Math.hypot(
        bzV[i][0] - bzV[j][0],
        bzV[i][1] - bzV[j][1],
        bzV[i][2] - bzV[j][2],
      );
      if (dist < 1.28) {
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

  // 4: MAIL / NEXUS - intersecting twin geodesic rings + diamond spire
  const nxV: Vec3[] = [];
  const nxE: Edge[] = [];
  const spire: Vec3[] = [
    [0, -1.25, 0],
    [0, 1.25, 0],
    [0.64, 0, 0],
    [-0.64, 0, 0],
    [0, 0, 0.64],
    [0, 0, -0.64],
  ];
  for (const p of spire) {
    nxV.push(p);
  }
  for (const [a, b] of octEdges) {
    nxE.push([a, b, 1]);
  }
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
      e: vaultE,
    },
    {
      v: orV,
      e: orE,
    },
    {
      v: skV,
      e: skE,
    },
    {
      v: bzV,
      e: bzE,
    },
    {
      v: nxV,
      e: nxE,
    },
  ];
}

const MESHES = buildMeshes();

export function renderServiceVizFrame(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  serviceName: string,
  serviceIndex: number,
  statusCode: number | null | undefined,
  elapsedSec: number,
): void {
  const st = resolveVizStatus(statusCode);
  const t = elapsedSec;

  ctx.save();
  ctx.clearRect(0, 0, width, height);

  const isDown = st.key === "DOWN";
  const isCorrupt = st.key === "CORRUPT";
  const isMumble = st.key === "MUMBLE";
  const isFailed = st.key === "CHECK_FAILED";
  const isNeutral = isFailed || st.key === "UNKNOWN";

  // 1. Deep viewport backdrop gradient
  const bg = ctx.createLinearGradient(0, 0, 0, height);
  if (isDown) {
    bg.addColorStop(0, "#1B0714");
    bg.addColorStop(0.55, "#2A081A");
    bg.addColorStop(1, "#120510");
  } else if (isCorrupt) {
    bg.addColorStop(0, "#1B110A");
    bg.addColorStop(0.55, "#26180B");
    bg.addColorStop(1, "#110C1E");
  } else if (isMumble) {
    bg.addColorStop(0, "#0F1134");
    bg.addColorStop(0.55, "#181B4A");
    bg.addColorStop(1, "#0B0B26");
  } else if (isNeutral) {
    bg.addColorStop(0, "#14122D");
    bg.addColorStop(0.55, "#1E1B42");
    bg.addColorStop(1, "#0D0B22");
  } else {
    bg.addColorStop(0, "#0B0E2E");
    bg.addColorStop(0.55, "#13164A");
    bg.addColorStop(1, "#0A0A26");
  }

  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);

  // Scale factor relative to native 736x414 broadcast monitor
  const unit = width / 736;
  const cx = width * 0.5;
  const cy = height * (isDown ? 0.54 : 0.48);
  const pulse =
    0.5 +
    0.5 *
      Math.sin(
        ((t * TAU * (isDown ? 4 : isCorrupt ? 6 : 2)) / CYCLE) * 5 +
          serviceIndex,
      );

  // 2. Ambient radial core aura
  const auraR = (isDown ? 210 : 188) * unit;
  const aura = ctx.createRadialGradient(cx, cy, 10 * unit, cx, cy, auraR);
  if (isDown) {
    aura.addColorStop(0, rgba(C.red, 0.34 + 0.14 * pulse));
    aura.addColorStop(0.55, rgba(C.red, 0.12));
    aura.addColorStop(1, rgba(C.red, 0));
  } else if (isCorrupt) {
    aura.addColorStop(0, rgba(C.amber, 0.3 + 0.12 * pulse));
    aura.addColorStop(0.55, rgba(C.red, 0.1));
    aura.addColorStop(1, rgba(C.amber, 0));
  } else if (isMumble) {
    aura.addColorStop(0, rgba(C.peri, 0.3 + 0.1 * pulse));
    aura.addColorStop(0.6, rgba(C.blue, 0.1));
    aura.addColorStop(1, rgba(C.peri, 0));
  } else if (isNeutral) {
    aura.addColorStop(0, rgba(C.slateHi, 0.22 + 0.06 * pulse));
    aura.addColorStop(1, rgba(C.slate, 0));
  } else {
    aura.addColorStop(0, rgba(C.blue, 0.38));
    aura.addColorStop(0.42, rgba(C.citron, 0.13 + 0.05 * pulse));
    aura.addColorStop(1, rgba(C.blue, 0));
  }

  ctx.fillStyle = aura;
  ctx.fillRect(0, 0, width, height);

  // 3. 3D Perspective Floor Grid (horizon at 58% height)
  const horY = height * 0.58;
  const gridCol = isDown
    ? C.red
    : isCorrupt
      ? C.amber
      : isNeutral
        ? C.slateHi
        : C.peri;
  const gridAlpha = isDown ? 0.24 : isCorrupt ? 0.22 : 0.18;

  ctx.save();
  ctx.strokeStyle = rgba(gridCol, gridAlpha);
  ctx.lineWidth = Math.max(1, unit);
  for (let g = -6; g <= 6; g++) {
    ctx.beginPath();
    ctx.moveTo(cx + g * 18 * unit, horY);
    ctx.lineTo(cx + g * 88 * unit, height + 6 * unit);
    ctx.stroke();
  }

  const scrollSpd = isDown || isNeutral ? 0 : isMumble ? 2 : isCorrupt ? 6 : 5;
  const phase = ((t * scrollSpd) / CYCLE) % 1;
  for (let r = 0; r < 6; r++) {
    const frac = (r + phase) / 6;
    const y = horY + Math.pow(frac, 1.85) * (height - horY + 12 * unit);
    ctx.strokeStyle = rgba(gridCol, gridAlpha * (0.25 + 0.75 * frac));
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(width, y);
    ctx.stroke();
  }
  ctx.restore();

  // 4. Projected 3D Service Object
  const mesh = MESHES[serviceIndex % MESHES.length];
  const tNorm = isMumble ? Math.floor(t * 3.5) / 3.5 : t;
  const baseRy =
    (tNorm * TAU * (isDown || isNeutral ? 1 : isMumble ? 2 : 3)) / CYCLE +
    serviceIndex * 1.1;
  const baseRx = isDown
    ? 0.62
    : 0.34 + 0.12 * Math.sin((tNorm * TAU * 2) / CYCLE + serviceIndex);
  const baseRz = isDown
    ? 0.44
    : isCorrupt
      ? 0.14 * Math.sin((t * TAU * 8) / CYCLE)
      : 0;
  const scale3d = (isDown ? 86 : 104) * unit;

  const drawMeshPass = (
    ox: number,
    oy: number,
    mainCol: string,
    hiCol: string,
    subCol: string,
    alphaMul: number,
    distort: number,
  ) => {
    const proj = mesh.v.map((pt, vi) => {
      let p: Vec3 = pt;
      if (distort > 0) {
        const jx = Math.sin(vi * 13.7 + (t * TAU * 6) / CYCLE) * distort;
        const jy = Math.cos(vi * 9.3 + (t * TAU * 4) / CYCLE) * distort;
        const jz = Math.sin(vi * 5.1) * distort * 0.6;
        p = [
          pt[0] + jx,
          isDown ? pt[1] * 0.62 + 0.38 + jy : pt[1] + jy,
          pt[2] + jz,
        ];
      } else if (isDown) {
        p = [pt[0] * 1.06, pt[1] * 0.64 + 0.34, pt[2] * 1.06];
      }

      return rotProj(p, baseRx, baseRy, baseRz, cx + ox, cy + oy, scale3d);
    });

    ctx.save();
    ctx.lineCap = "round";
    for (const [a, b, kind] of mesh.e) {
      const pa = proj[a];
      const pb = proj[b];
      const depthA = clamp01((pa.d + pb.d) * 0.55);
      ctx.strokeStyle =
        kind === 1
          ? rgba(hiCol, (0.45 + 0.55 * depthA) * alphaMul)
          : kind === 2
            ? rgba(subCol, (0.2 + 0.35 * depthA) * alphaMul)
            : rgba(mainCol, (0.34 + 0.58 * depthA) * alphaMul);
      ctx.lineWidth =
        (kind === 1 ? 2.1 : kind === 2 ? 1.0 : 1.55) *
        (0.7 + 0.4 * depthA) *
        unit;
      ctx.beginPath();
      ctx.moveTo(pa.x, pa.y);
      ctx.lineTo(pb.x, pb.y);
      ctx.stroke();
    }

    ctx.fillStyle = rgba(hiCol, 0.85 * alphaMul);
    const step = proj.length > 40 ? 3 : 1;
    for (let i = 0; i < proj.length; i += step) {
      const p = proj[i];
      ctx.beginPath();
      ctx.arc(p.x, p.y, 1.85 * p.d * unit, 0, TAU);
      ctx.fill();
    }
    ctx.restore();
  };

  if (isCorrupt) {
    const gx = Math.sin((t * TAU * 10) / CYCLE + serviceIndex) * 8 * unit;
    drawMeshPass(-gx, -2 * unit, C.red, C.redHi, C.red, 0.45, 0.14);
    drawMeshPass(gx, 2 * unit, C.peri, "#38BDF8", C.peri, 0.42, 0.12);
    drawMeshPass(0, 0, C.amber, C.amberHi, C.red, 0.96, 0.08);
  } else if (isDown) {
    drawMeshPass(0, 0, C.red, C.redHi, "#7F1D1D", 0.85, 0.18);
  } else if (isMumble) {
    drawMeshPass(0, 0, C.peri, "#A5B4FC", C.blue, 0.92, 0.04);
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate((t * TAU * 5) / CYCLE);
    ctx.setLineDash([12 * unit, 10 * unit]);
    ctx.strokeStyle = rgba(C.peri, 0.65);
    ctx.lineWidth = 2.4 * unit;
    ctx.beginPath();
    ctx.arc(0, 0, 108 * unit, 0, TAU * 0.72);
    ctx.stroke();
    ctx.restore();
  } else if (isNeutral) {
    drawMeshPass(0, 0, C.slateHi, C.light, C.slate, 0.72, 0.03);
  } else {
    ctx.save();
    ctx.strokeStyle = rgba(C.citron, 0.25);
    ctx.lineWidth = 1.2 * unit;
    ctx.beginPath();
    ctx.ellipse(cx, cy + 78 * unit, 126 * unit, 26 * unit, 0, 0, TAU);
    ctx.stroke();
    ctx.restore();
    drawMeshPass(0, 0, C.peri, C.citron, C.blue, 0.98, 0);
  }

  // 5. Status-specific overlays
  if (isCorrupt) {
    for (let g = 0; g < 4; g++) {
      const gy =
        (46 + ((g * 74 + Math.floor(t * 28)) % Math.max(40, 414 - 96))) * unit;
      const gw = (120 + ((g * 67) % 180)) * unit;
      const gx =
        (40 + ((g * 137 + Math.floor(t * 45) * 23) % Math.max(40, 736 - 260))) *
        unit;
      ctx.fillStyle = rgba(g % 2 ? C.amber : C.red, 0.19);
      ctx.fillRect(gx, gy, gw, 5 * unit);
    }
  }

  if (isDown || isFailed) {
    if (isDown) {
      ctx.save();
      const stripeH = 12 * unit;
      ctx.fillStyle = rgba(C.red, 0.22);
      ctx.fillRect(0, 0, width, stripeH);
      ctx.fillRect(0, height - stripeH, width, stripeH);
      ctx.strokeStyle = rgba(C.red, 0.55);
      ctx.lineWidth = 6 * unit;
      for (let sx = -24 * unit; sx < width + 24 * unit; sx += 22 * unit) {
        ctx.beginPath();
        ctx.moveTo(sx, 0);
        ctx.lineTo(sx + 12 * unit, stripeH);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(sx, height - stripeH);
        ctx.lineTo(sx + 12 * unit, height);
        ctx.stroke();
      }
      ctx.restore();
    }

    const stampText = isDown ? "SERVICE DOWN" : CHECKER_FAILED_LABEL;
    const bw = 264 * unit;
    const bh = 56 * unit;
    const bx = cx - bw / 2;
    const by = cy - bh / 2;
    const stampCol = isDown ? C.redHi : C.slateHi;
    const stampGlow = isDown ? C.red : C.slate;

    ctx.save();
    ctx.fillStyle = isDown ? "rgba(20, 4, 12, 0.84)" : "rgba(13, 10, 40, 0.86)";
    ctx.beginPath();
    ctx.roundRect(bx, by, bw, bh, 12 * unit);
    ctx.fill();
    ctx.shadowColor = rgba(stampGlow, 0.72 * (0.65 + 0.35 * pulse));
    ctx.shadowBlur = 18 * unit;
    ctx.strokeStyle = rgba(stampCol, 0.85);
    ctx.lineWidth = 2 * unit;
    ctx.stroke();
    ctx.restore();

    ctx.font = `800 ${Math.round(33 * unit)}px "Barlow Condensed", sans-serif`;
    ctx.fillStyle = stampCol;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(stampText, cx, cy + unit);
  }

  // 6. Corner framing and service name
  const cLen = 14 * unit;
  const pad = 12 * unit;
  ctx.strokeStyle = rgba(st.accent, 0.48);
  ctx.lineWidth = 1.6 * unit;
  const corners: [number, number, number, number][] = [
    [pad, pad, 1, 1],
    [width - pad, pad, -1, 1],
    [pad, height - pad, 1, -1],
    [width - pad, height - pad, -1, -1],
  ];
  for (const [x0, y0, dx, dy] of corners) {
    ctx.beginPath();
    ctx.moveTo(x0, y0 + dy * cLen);
    ctx.lineTo(x0, y0);
    ctx.lineTo(x0 + dx * cLen, y0);
    ctx.stroke();
  }

  const pillX = 18 * unit;
  const pillY = 18 * unit;
  ctx.font = `600 ${Math.max(9, Math.round(11 * unit))}px "IBM Plex Mono", monospace`;
  const pillW = Math.min(width - 2 * pillX, ctx.measureText(serviceName).width + 34 * unit);
  const pillH = 24 * unit;
  ctx.fillStyle = "rgba(10, 10, 32, 0.76)";
  ctx.beginPath();
  ctx.roundRect(pillX, pillY, pillW, pillH, 6 * unit);
  ctx.fill();

  ctx.fillStyle = st.accent;
  ctx.beginPath();
  ctx.arc(pillX + 12 * unit, pillY + pillH / 2, 3.6 * unit, 0, TAU);
  ctx.fill();

  ctx.fillStyle = rgba(C.light, 0.88);
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(
    serviceName,
    pillX + 22 * unit,
    pillY + pillH / 2 + 0.5 * unit,
    pillW - 34 * unit,
  );

  ctx.restore();
}
