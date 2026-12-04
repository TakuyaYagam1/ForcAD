export type SilkFlagVariant = "row" | "card" | "hero";

interface VariantSpec {
  width: number;
  height: number;
  amp: number;
  zoom: number;
  yaw: number;
  pitch: number;
  weave: number;
  grain: number;
}

const VARIANT_SPECS: Readonly<Record<SilkFlagVariant, VariantSpec>> = {
  row: {
    width: 360,
    height: 112,
    amp: 0.8,
    zoom: 1.06,
    yaw: 0.14,
    pitch: -0.22,
    weave: 0,
    grain: 0,
  },
  card: {
    width: 560,
    height: 340,
    amp: 0.92,
    zoom: 1.08,
    yaw: 0.16,
    pitch: -0.22,
    weave: 0.55,
    grain: 0.012,
  },
  hero: {
    width: 1280,
    height: 320,
    amp: 0.9,
    zoom: 1.06,
    yaw: 0.18,
    pitch: -0.24,
    weave: 0.65,
    grain: 0.015,
  },
};

const TEX_WIDTH = 1024;
const TEX_HEIGHT = 682;

// Cloth mesh resolution and how far the cloth extends past the flag edges
// (edge pixels are clamped, so a tilted strip never exposes the background).
const GRID_X = 150;
const GRID_Y = 48;
const MARGIN_X = 0.14;
const MARGIN_Y = 0.52;

const GLOSS = 1;

/**
 * Real 3D cloth: every vertex of a dense grid is displaced by travelling waves
 * that run from the hoist to the fly end, grow in amplitude toward the free
 * edge, and bunch the fabric (Gerstner drift) so ridges look crisp. The mesh
 * is then seen through a perspective camera, so the flag texture bends and
 * foreshortens exactly like filmed footage.
 */
export const SILK_VERTEX_SHADER = `
precision highp float;

attribute vec2 a_uv;

uniform float u_time;
uniform float u_phase;
uniform float u_tilt;
uniform float u_aspect;
uniform float u_amp;
uniform float u_zoom;
uniform vec2 u_view;

varying vec2 v_uv;
varying vec3 v_normal;
varying vec3 v_toCam;
varying float v_fold;

const float CAM_DIST = 3.0;

// Skewed wave: steep leading face, long back slope, like wind-driven fabric.
float swave(float th) {
  return sin(th + 0.42 * sin(th));
}

vec3 clothPos(vec2 uv, float t) {
  float W = u_aspect;
  float s = uv.x * W;
  float y = uv.y - 0.5;

  // The hoist is attached to the pole, the fly end flaps freely.
  float hoist = clamp(uv.x, 0.0, 1.0);
  float env = 0.42 + 0.58 * hoist * hoist * (3.0 - 2.0 * hoist);
  float gust = 0.86 + 0.14 * sin(t * 1.0472 + u_phase);
  float amp = env * gust * u_amp;

  // Angular speeds are multiples of 2pi/6 so a 6 s recording loops seamlessly.
  float th1 = 5.0 * (s + 0.34 * y) - t * 4.1888 + u_phase;
  float th2 = 8.2 * (s - 0.18 * y) - t * 6.2832 + u_phase * 1.7 + 1.3 + 0.35 * sin(th1);
  float th3 = 2.6 * (s + 0.75 * y) - t * 2.0944 + u_phase * 0.6 + 2.1;
  float th4 = 14.0 * (s + 0.10 * y) - t * 10.472 + u_phase * 2.3 + 0.6 * sin(th1);

  float z = 0.150 * swave(th1) + 0.070 * swave(th2) + 0.085 * sin(th3) + 0.010 * sin(th4);
  // Gerstner drift: fabric bunches toward the crests, which sharpens the ridges.
  float dx = 0.075 * cos(th1) + 0.020 * cos(th2);
  // The free end also lifts and drops, so stripes undulate vertically.
  float dy = 0.080 * sin(th3 + 0.7) * hoist + 0.018 * cos(th1);

  return vec3(s - 0.5 * W + dx * amp, y + dy * amp, z * amp);
}

vec3 rotateView(vec3 p, float roll) {
  float cr = cos(roll);
  float sr = sin(roll);
  p.xy = mat2(cr, sr, -sr, cr) * p.xy;

  float cy = cos(u_view.x);
  float sy = sin(u_view.x);
  p = vec3(p.x * cy + p.z * sy, p.y, -p.x * sy + p.z * cy);

  float cp = cos(u_view.y);
  float sp = sin(u_view.y);

  return vec3(p.x, p.y * cp - p.z * sp, p.y * sp + p.z * cp);
}

void main() {
  float t = u_time;
  vec3 p = clothPos(a_uv, t);
  vec3 px = clothPos(a_uv + vec2(0.0025, 0.0), t);
  vec3 py = clothPos(a_uv + vec2(0.0, 0.0025), t);
  vec3 n = normalize(cross(px - p, py - p));

  v_fold = p.z / (0.28 * u_amp + 0.001);

  float roll = -u_tilt;
  p = rotateView(p, roll);
  n = rotateView(n, roll);

  v_uv = a_uv;
  v_normal = n;
  v_toCam = vec3(0.0, 0.0, CAM_DIST) - p;

  float f = 2.0 * CAM_DIST * u_zoom;
  gl_Position = vec4(p.x * f / u_aspect, p.y * f, 0.0, CAM_DIST - p.z);
}
`;

/**
 * Matte fabric shading in linear light: soft wrapped diffuse (light scatters
 * through threads), crease occlusion, only a very broad dye-tinted sheen (no
 * plastic-like white glint), then an ACES filmic curve.
 */
export const SILK_FRAGMENT_SHADER = `
precision highp float;

uniform sampler2D u_tex;
uniform float u_gloss;
uniform float u_grain;
uniform float u_weave;
uniform float u_time;

varying vec2 v_uv;
varying vec3 v_normal;
varying vec3 v_toCam;
varying float v_fold;

vec3 aces(vec3 x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}

void main() {
  vec2 st = clamp(v_uv, 0.0, 1.0);
  vec3 albedo = pow(texture2D(u_tex, vec2(st.x, 1.0 - st.y)).rgb, vec3(2.2));
  float warp = sin(v_uv.x * 1900.0) * 0.5 + 0.5;
  float weft = sin(v_uv.y * 1100.0) * 0.5 + 0.5;
  albedo *= 1.0 - u_weave * 0.07 * (warp * 0.6 + weft * 0.4);

  vec3 N = normalize(v_normal);
  vec3 V = normalize(v_toCam);

  if (dot(N, V) < 0.0) {
    N = -N;
  }

  vec3 L = normalize(vec3(-0.70, 0.50, 0.42));
  vec3 L2 = normalize(vec3(0.55, -0.25, 0.55));
  vec3 H = normalize(L + V);

  float diffuse = max(0.0, (dot(N, L) + 0.22) / 1.22);
  float fill = max(0.0, dot(N, L2)) * 0.25;
  float sky = 0.13 + 0.10 * N.y;
  float crease = mix(0.40, 1.0, smoothstep(-0.95, 0.40, v_fold));

  float ndh = max(dot(N, H), 0.0);
  float spec = pow(ndh, 7.0) * 0.08 * u_gloss;
  float sheen = pow(1.0 - max(dot(N, V), 0.0), 4.0) * 0.12 * u_gloss;

  vec3 col = albedo * (diffuse * 1.05 + fill + sky) * crease;
  col += spec * mix(vec3(1.0), albedo, 0.65) * crease;
  col += sheen * (albedo * 0.85 + 0.03);

  col = pow(aces(col * 1.2), vec3(1.0 / 2.2));

  float noise = fract(sin(dot(gl_FragCoord.xy + u_time * 61.0, vec2(12.9898, 78.233))) * 43758.5453);
  col += (noise - 0.5) * u_grain;

  gl_FragColor = vec4(col, 1.0);
}
`;

export interface ClothGrid {
  vertices: Float32Array;
  indices: Uint16Array;
}

export function buildClothGrid(
  nx: number,
  ny: number,
  marginX: number,
  marginY: number,
): ClothGrid {
  const vertices = new Float32Array((nx + 1) * (ny + 1) * 2);
  let k = 0;

  for (let j = 0; j <= ny; j++) {
    for (let i = 0; i <= nx; i++) {
      vertices[k++] = -marginX + ((1 + 2 * marginX) * i) / nx;
      vertices[k++] = -marginY + ((1 + 2 * marginY) * j) / ny;
    }
  }

  const indices = new Uint16Array(nx * ny * 6);
  k = 0;

  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const a = j * (nx + 1) + i;
      const b = a + 1;
      const c = a + nx + 1;
      const d = c + 1;
      indices[k++] = a;
      indices[k++] = b;
      indices[k++] = c;
      indices[k++] = b;
      indices[k++] = d;
      indices[k++] = c;
    }
  }

  return {
    vertices,
    indices
  };
}

interface TextureRecord {
  status: "loading" | "ready" | "error";
  texture: WebGLTexture | null;
  image: HTMLImageElement | null;
}

interface SlotRecord {
  canvas: HTMLCanvasElement;
  ctx2d: CanvasRenderingContext2D;
  url: string;
  phase: number;
  tilt: number;
  variant: SilkFlagVariant;
  dirty: boolean;
}

interface Uniforms {
  tex: WebGLUniformLocation | null;
  time: WebGLUniformLocation | null;
  phase: WebGLUniformLocation | null;
  tilt: WebGLUniformLocation | null;
  aspect: WebGLUniformLocation | null;
  amp: WebGLUniformLocation | null;
  zoom: WebGLUniformLocation | null;
  view: WebGLUniformLocation | null;
  gloss: WebGLUniformLocation | null;
  grain: WebGLUniformLocation | null;
  weave: WebGLUniformLocation | null;
}

class SilkFlagEngine {
  private glCanvas: HTMLCanvasElement | null = null;
  private gl: WebGLRenderingContext | null = null;
  private program: WebGLProgram | null = null;
  private uniforms: Uniforms | null = null;
  private indexCount = 0;
  private initialized = false;
  private supported = true;

  private textures = new Map<string, TextureRecord>();
  private slots = new Set<SlotRecord>();
  private rafId: number | null = null;
  private startTime = 0;

  private init(): boolean {
    if (this.initialized) {
      return this.supported;
    }

    this.initialized = true;

    const initialSpec = VARIANT_SPECS.hero;
    const canvas = document.createElement("canvas");
    canvas.width = initialSpec.width;
    canvas.height = initialSpec.height;

    const gl = canvas.getContext("webgl", {
      alpha: false,
      antialias: true,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: true,
      powerPreference: "low-power",
    });

    if (!gl) {
      this.supported = false;

      return false;
    }

    const vs = this.compileShader(gl, gl.VERTEX_SHADER, SILK_VERTEX_SHADER);
    const fs = this.compileShader(gl, gl.FRAGMENT_SHADER, SILK_FRAGMENT_SHADER);
    const program = gl.createProgram();

    if (!vs || !fs || !program) {
      this.supported = false;

      return false;
    }

    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);

    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      this.supported = false;

      return false;
    }

    gl.useProgram(program);

    const grid = buildClothGrid(GRID_X, GRID_Y, MARGIN_X, MARGIN_Y);

    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, grid.vertices, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, grid.indices, gl.STATIC_DRAW);
    this.indexCount = grid.indices.length;

    const aUv = gl.getAttribLocation(program, "a_uv");
    gl.enableVertexAttribArray(aUv);
    gl.vertexAttribPointer(aUv, 2, gl.FLOAT, false, 0, 0);

    gl.viewport(0, 0, initialSpec.width, initialSpec.height);

    const loc = (name: string) => gl.getUniformLocation(program, name);
    this.uniforms = {
      tex: loc("u_tex"),
      time: loc("u_time"),
      phase: loc("u_phase"),
      tilt: loc("u_tilt"),
      aspect: loc("u_aspect"),
      amp: loc("u_amp"),
      zoom: loc("u_zoom"),
      view: loc("u_view"),
      gloss: loc("u_gloss"),
      grain: loc("u_grain"),
      weave: loc("u_weave"),
    };

    this.glCanvas = canvas;
    this.gl = gl;
    this.program = program;

    document.addEventListener("visibilitychange", () => {
      if (!document.hidden && this.slots.size > 0) {
        this.ensureLoop();
      }
    });

    return true;
  }

  private compileShader(
    gl: WebGLRenderingContext,
    type: number,
    source: string,
  ): WebGLShader | null {
    const shader = gl.createShader(type);

    if (!shader) {
      return null;
    }

    gl.shaderSource(shader, source);
    gl.compileShader(shader);

    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      gl.deleteShader(shader);

      return null;
    }

    return shader;
  }

  private ensureTexture(url: string): TextureRecord {
    const existing = this.textures.get(url);

    if (existing) {
      return existing;
    }

    const record: TextureRecord = {
      status: "loading",
      texture: null,
      image: null,
    };

    this.textures.set(url, record);

    const img = new Image();
    img.crossOrigin = "anonymous";
    img.decoding = "async";

    img.onload = () => {
      record.image = img;

      if (this.gl) {
        const raster = document.createElement("canvas");
        raster.width = TEX_WIDTH;
        raster.height = TEX_HEIGHT;
        const rctx = raster.getContext("2d");

        if (rctx) {
          rctx.drawImage(img, 0, 0, TEX_WIDTH, TEX_HEIGHT);

          const gl = this.gl;
          const tex = gl.createTexture();

          if (tex) {
            gl.bindTexture(gl.TEXTURE_2D, tex);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
            gl.texImage2D(
              gl.TEXTURE_2D,
              0,
              gl.RGBA,
              gl.RGBA,
              gl.UNSIGNED_BYTE,
              raster,
            );
            record.texture = tex;
            record.status = "ready";
            this.markUrlDirty(url);
            this.ensureLoop();

            return;
          }
        }
      }

      // 2D fallback ready
      record.status = "ready";
      this.markUrlDirty(url);
      this.ensureLoop();
    };

    img.onerror = () => {
      record.status = "error";
    };

    img.src = url;

    return record;
  }

  private markUrlDirty(url: string): void {
    for (const slot of this.slots) {
      if (slot.url === url) {
        slot.dirty = true;
      }
    }
  }

  private isMotionReduced(): boolean {
    if (document.documentElement.dataset.motion === "off") {
      return true;
    }

    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  }

  register(
    canvas: HTMLCanvasElement,
    url: string,
    phase: number,
    tilt = -0.1,
    variant: SilkFlagVariant = "hero",
  ): () => void {
    const ctx2d = canvas.getContext("2d");

    if (!ctx2d) {
      return () => undefined;
    }

    const spec = VARIANT_SPECS[variant];
    canvas.width = spec.width;
    canvas.height = spec.height;

    this.init();
    this.ensureTexture(url);

    const slot: SlotRecord = {
      canvas,
      ctx2d,
      url,
      phase,
      tilt,
      variant,
      dirty: true,
    };

    this.slots.add(slot);
    this.ensureLoop();

    return () => {
      this.slots.delete(slot);

      if (this.slots.size === 0 && this.rafId !== null) {
        cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
    };
  }

  private ensureLoop(): void {
    if (this.rafId !== null || this.slots.size === 0) {
      return;
    }

    if (!this.startTime) {
      this.startTime = performance.now();
    }

    const tick = (now: number) => {
      this.rafId = null;

      if (this.slots.size === 0) {
        return;
      }

      if (document.hidden) {
        return;
      }

      const reduced = this.isMotionReduced();
      const elapsed = reduced ? 1.4 : (now - this.startTime) / 1000;

      this.renderAll(elapsed, reduced);

      if (!reduced) {
        this.rafId = requestAnimationFrame(tick);
      }
    };

    this.rafId = requestAnimationFrame(tick);
  }

  private renderAll(elapsed: number, reduced: boolean): void {
    const gl = this.gl;
    const glCanvas = this.glCanvas;
    const u = this.uniforms;

    if (gl && glCanvas && this.program && u) {
      gl.useProgram(this.program);
      gl.activeTexture(gl.TEXTURE0);
      gl.uniform1i(u.tex, 0);
      gl.uniform1f(u.time, elapsed);
      gl.uniform1f(u.gloss, GLOSS);

      const viewportHeight = window.innerHeight || 1080;

      for (const slot of this.slots) {
        if (reduced && !slot.dirty) {
          continue;
        }

        if (!slot.dirty) {
          const rect = slot.canvas.getBoundingClientRect();

          if (rect.bottom < -160 || rect.top > viewportHeight + 160) {
            continue;
          }
        }

        const record = this.textures.get(slot.url);

        if (!record || record.status !== "ready" || !record.texture) {
          continue;
        }

        const spec = VARIANT_SPECS[slot.variant];

        if (glCanvas.width !== spec.width || glCanvas.height !== spec.height) {
          glCanvas.width = spec.width;
          glCanvas.height = spec.height;
          gl.viewport(0, 0, spec.width, spec.height);
        }

        gl.bindTexture(gl.TEXTURE_2D, record.texture);
        gl.uniform1f(u.aspect, spec.width / spec.height);
        gl.uniform1f(u.amp, spec.amp);
        gl.uniform1f(u.zoom, spec.zoom);
        gl.uniform2f(u.view, spec.yaw, spec.pitch);
        gl.uniform1f(u.grain, spec.grain);
        gl.uniform1f(u.weave, spec.weave);
        gl.uniform1f(u.phase, slot.phase);
        gl.uniform1f(u.tilt, slot.tilt);
        gl.drawElements(gl.TRIANGLES, this.indexCount, gl.UNSIGNED_SHORT, 0);

        slot.ctx2d.drawImage(
          glCanvas,
          0,
          0,
          slot.canvas.width,
          slot.canvas.height,
        );
        slot.dirty = false;
      }

      return;
    }

    // Fallback when WebGL is unavailable
    for (const slot of this.slots) {
      if (!slot.dirty) {
        continue;
      }

      const record = this.textures.get(slot.url);

      if (!record || record.status !== "ready" || !record.image) {
        continue;
      }

      slot.ctx2d.drawImage(
        record.image,
        0,
        0,
        slot.canvas.width,
        slot.canvas.height,
      );
      slot.dirty = false;
    }
  }
}

export const silkFlagEngine = new SilkFlagEngine();
