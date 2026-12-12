const CANVAS_WIDTH = 208;
const CANVAS_HEIGHT = 148;
const TEX_SIZE = 512;
const GRID_X = 56;
const GRID_Y = 28;

const MINI_VERTEX_SHADER = `
precision highp float;

attribute vec2 a_uv;

uniform float u_time;
uniform float u_phase;

varying vec2 v_uv;
varying vec3 v_normal;
varying float v_fold;

const float FLAG_ASPECT = 1.54;

vec3 clothPos(vec2 uv, float t) {
  float u = uv.x;
  float v = uv.y - 0.5;

  // Hoist (u = 0) stays anchored cleanly to the flagpole; wave builds toward fly end.
  float env = u * (0.38 + 0.62 * u);
  float gust = 0.90 + 0.10 * sin(t * 1.15 + u_phase);

  float th1 = u * 5.6 - t * 3.1 + u_phase;
  float th2 = (u * 9.2 + v * 2.1) - t * 4.7 + u_phase * 1.5 + 0.9;

  float dy = (0.115 * sin(th1) + 0.024 * sin(th2)) * env * gust;
  float dz = (0.155 * cos(th1) + 0.036 * cos(th2)) * env * gust;
  float dx = -0.042 * (1.0 - cos(th1)) * env * gust;

  return vec3((u - 0.5) * FLAG_ASPECT + dx, v + dy, dz);
}

void main() {
  float t = u_time;
  vec3 p = clothPos(a_uv, t);
  vec3 px = clothPos(a_uv + vec2(0.004, 0.0), t);
  vec3 py = clothPos(a_uv + vec2(0.0, 0.004), t);
  vec3 n = normalize(cross(px - p, py - p));

  v_uv = a_uv;
  v_normal = n;
  v_fold = p.z;

  // Map flag body into [-0.96, 0.92] horizontally and [-0.74, 0.74] vertically
  // so smooth top/bottom wave curves have generous breathing room without clipping.
  float ndcX = -0.96 + ((p.x + 0.5 * FLAG_ASPECT) / FLAG_ASPECT) * 1.88;
  float ndcY = p.y * 1.44;
  float w = 1.0 - p.z * 0.18;

  gl_Position = vec4(ndcX, ndcY, 0.0, w);
}
`;

const MINI_FRAGMENT_SHADER = `
precision highp float;

uniform sampler2D u_tex;

varying vec2 v_uv;
varying vec3 v_normal;
varying float v_fold;

const float FLAG_ASPECT = 1.54;

float sdRoundedRect(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + vec2(r);
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

void main() {
  // Smooth anti-aliased rounded silhouette in physical flag aspect space.
  vec2 p = vec2((v_uv.x - 0.5) * FLAG_ASPECT, v_uv.y - 0.5);
  vec2 halfSize = vec2(0.5 * FLAG_ASPECT, 0.5);
  float dist = sdRoundedRect(p, halfSize, 0.15);
  float alpha = 1.0 - smoothstep(-0.014, 0.014, dist);

  if (alpha <= 0.002) {
    discard;
  }

  vec2 st = clamp(v_uv, 0.0, 1.0);
  vec3 albedo = pow(texture2D(u_tex, vec2(st.x, 1.0 - st.y)).rgb, vec3(2.2));

  vec3 N = normalize(v_normal);
  vec3 V = vec3(0.0, 0.0, 1.0);
  if (dot(N, V) < 0.0) {
    N = -N;
  }

  vec3 L = normalize(vec3(-0.55, 0.52, 0.65));
  vec3 L2 = normalize(vec3(0.45, -0.20, 0.75));

  // Soft matte cloth lighting (no plastic white glare).
  float diffuse = max(0.0, (dot(N, L) + 0.34) / 1.34);
  float fill = max(0.0, dot(N, L2)) * 0.24;
  float ambient = 0.20;
  float crease = mix(0.76, 1.05, smoothstep(-0.18, 0.16, v_fold));

  vec3 col = albedo * (diffuse * 0.86 + fill + ambient) * crease;
  col = pow(clamp(col, 0.0, 1.0), vec3(1.0 / 2.2));

  // Output premultiplied alpha so compositing onto transparent 2D canvas has zero dark fringe.
  gl_FragColor = vec4(col * alpha, alpha);
}
`;

interface MiniGrid {
  vertices: Float32Array;
  indices: Uint16Array;
}

function buildMiniGrid(nx: number, ny: number): MiniGrid {
  const vertices = new Float32Array((nx + 1) * (ny + 1) * 2);
  let k = 0;

  for (let j = 0; j <= ny; j++) {
    for (let i = 0; i <= nx; i++) {
      vertices[k++] = i / nx;
      vertices[k++] = j / ny;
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
    indices,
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
  dirty: boolean;
}

interface MiniUniforms {
  tex: WebGLUniformLocation | null;
  time: WebGLUniformLocation | null;
  phase: WebGLUniformLocation | null;
}

class MiniFlagEngine {
  private glCanvas: HTMLCanvasElement | null = null;
  private gl: WebGLRenderingContext | null = null;
  private program: WebGLProgram | null = null;
  private uniforms: MiniUniforms | null = null;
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

    const canvas = document.createElement("canvas");
    canvas.width = CANVAS_WIDTH;
    canvas.height = CANVAS_HEIGHT;

    const gl = canvas.getContext("webgl", {
      alpha: true,
      premultipliedAlpha: true,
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

    const vs = this.compileShader(gl, gl.VERTEX_SHADER, MINI_VERTEX_SHADER);
    const fs = this.compileShader(gl, gl.FRAGMENT_SHADER, MINI_FRAGMENT_SHADER);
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

    const grid = buildMiniGrid(GRID_X, GRID_Y);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, grid.vertices, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, grid.indices, gl.STATIC_DRAW);
    this.indexCount = grid.indices.length;

    const aUv = gl.getAttribLocation(program, "a_uv");
    gl.enableVertexAttribArray(aUv);
    gl.vertexAttribPointer(aUv, 2, gl.FLOAT, false, 0, 0);

    gl.viewport(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);
    gl.clearColor(0, 0, 0, 0);

    this.uniforms = {
      tex: gl.getUniformLocation(program, "u_tex"),
      time: gl.getUniformLocation(program, "u_time"),
      phase: gl.getUniformLocation(program, "u_phase"),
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
        raster.width = TEX_SIZE;
        raster.height = TEX_SIZE;
        const rctx = raster.getContext("2d");

        if (rctx) {
          rctx.imageSmoothingEnabled = true;
          rctx.imageSmoothingQuality = "high";
          rctx.drawImage(img, 0, 0, TEX_SIZE, TEX_SIZE);

          const gl = this.gl;
          const tex = gl.createTexture();

          if (tex) {
            gl.bindTexture(gl.TEXTURE_2D, tex);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            gl.texParameteri(
              gl.TEXTURE_2D,
              gl.TEXTURE_MIN_FILTER,
              gl.LINEAR_MIPMAP_LINEAR,
            );
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
            gl.texImage2D(
              gl.TEXTURE_2D,
              0,
              gl.RGBA,
              gl.RGBA,
              gl.UNSIGNED_BYTE,
              raster,
            );
            gl.generateMipmap(gl.TEXTURE_2D);

            record.texture = tex;
            record.status = "ready";
            this.markUrlDirty(url);
            this.ensureLoop();

            return;
          }
        }
      }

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
  ): () => void {
    const ctx2d = canvas.getContext("2d");

    if (!ctx2d) {
      return () => undefined;
    }

    canvas.width = CANVAS_WIDTH;
    canvas.height = CANVAS_HEIGHT;
    ctx2d.imageSmoothingEnabled = true;
    ctx2d.imageSmoothingQuality = "high";

    this.init();
    this.ensureTexture(url);

    const slot: SlotRecord = {
      canvas,
      ctx2d,
      url,
      phase,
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

      if (this.slots.size === 0 || document.hidden) {
        return;
      }

      const reduced = this.isMotionReduced();
      const elapsed = reduced ? 1.1 : (now - this.startTime) / 1000;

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

      const viewportHeight = window.innerHeight || 1080;

      for (const slot of this.slots) {
        if (reduced && !slot.dirty) {
          continue;
        }

        if (!slot.dirty) {
          const rect = slot.canvas.getBoundingClientRect();

          if (rect.bottom < -120 || rect.top > viewportHeight + 120) {
            continue;
          }
        }

        const record = this.textures.get(slot.url);

        if (!record || record.status !== "ready" || !record.texture) {
          continue;
        }

        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.bindTexture(gl.TEXTURE_2D, record.texture);
        gl.uniform1f(u.phase, slot.phase);
        gl.drawElements(gl.TRIANGLES, this.indexCount, gl.UNSIGNED_SHORT, 0);

        slot.ctx2d.clearRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);
        slot.ctx2d.drawImage(glCanvas, 0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);
        slot.dirty = false;
      }

      return;
    }

    // Smooth high-res 2D fallback if WebGL is unavailable.
    for (const slot of this.slots) {
      if (!slot.dirty) {
        continue;
      }

      const record = this.textures.get(slot.url);

      if (!record || record.status !== "ready" || !record.image) {
        continue;
      }

      // Match the resting WebGL cloth and keep the hoist next to the pole.
      const x = CANVAS_WIDTH * 0.02;
      const y = CANVAS_HEIGHT * 0.14;
      const width = CANVAS_WIDTH * 0.94;
      const height = CANVAS_HEIGHT * 0.72;
      const context = slot.ctx2d;
      context.clearRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);
      context.save();
      context.beginPath();
      context.roundRect(x, y, width, height, height * 0.15);
      context.clip();
      context.drawImage(record.image, x, y, width, height);
      context.restore();
      slot.dirty = false;
    }
  }
}

export const miniFlagEngine = new MiniFlagEngine();
