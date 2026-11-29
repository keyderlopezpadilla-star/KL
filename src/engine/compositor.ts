import type { Visual } from '../core/anim';
import type { Grade } from '../core/filters';
import type { Adjust, BlendMode, Chroma } from '../core/types';

/** Compositor WebGL2: una pasada por capa, alpha premultiplicado, todo el color en GPU. */

const VS = `#version 300 es
layout(location=0) in vec2 a_pos;
uniform mat3 u_m;
out vec2 v_uv;
void main(){
  v_uv = a_pos + 0.5;
  vec3 p = u_m * vec3(a_pos, 1.0);
  gl_Position = vec4(p.xy, 0.0, 1.0);
}`;

const FS = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 o;
uniform sampler2D u_tex;
uniform vec2 u_texel;
uniform float u_opacity, u_bri, u_con, u_sat, u_temp, u_tint, u_hue, u_vig, u_fade, u_sharpen;
uniform float u_glitch, u_flash, u_blur, u_time;
uniform vec3 u_sh, u_hi;
uniform int u_chroma;
uniform vec3 u_key;
uniform float u_sim, u_smooth, u_spill;

float hash(float n){ return fract(sin(n) * 43758.5453); }
float luma(vec3 c){ return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
vec2 cbcr(vec3 c){ return vec2(-0.1146*c.r - 0.3854*c.g + 0.5*c.b, 0.5*c.r - 0.4542*c.g - 0.0458*c.b); }
vec3 hueRot(vec3 c, float a){
  const mat3 toY = mat3(0.299, 0.596, 0.211, 0.587, -0.274, -0.523, 0.114, -0.322, 0.312);
  const mat3 toR = mat3(1.0, 1.0, 1.0, 0.956, -0.272, -1.106, 0.621, -0.647, 1.703);
  vec3 y = toY * c; float h = atan(y.z, y.y) + a; float ch = length(y.yz);
  return toR * vec3(y.x, ch * cos(h), ch * sin(h));
}
vec4 tap(vec2 uv){ return texture(u_tex, clamp(uv, vec2(0.0), vec2(1.0))); }
vec4 blurred(vec2 uv, float r){
  vec4 s = vec4(0.0);
  for (int x = -2; x <= 2; x++) for (int y = -2; y <= 2; y++) s += tap(uv + vec2(float(x), float(y)) * u_texel * r);
  return s / 25.0;
}
void main(){
  vec2 uv = v_uv;
  if (u_glitch > 0.0) {
    float band = floor(uv.y * 24.0);
    float j = hash(band + floor(u_time * 24.0));
    if (j > 1.0 - u_glitch * 0.6) uv.x += (j - 0.5) * 0.12 * u_glitch;
  }
  vec4 c = u_blur > 0.0 ? blurred(uv, 1.0 + u_blur * 10.0) : tap(uv);
  if (u_glitch > 0.0) {
    float sh = 0.012 * u_glitch;
    c.r = tap(uv + vec2(sh, 0.0)).r;
    c.b = tap(uv - vec2(sh, 0.0)).b;
  }
  if (u_sharpen > 0.0) {
    vec4 b = (tap(uv + vec2(u_texel.x, 0.0)) + tap(uv - vec2(u_texel.x, 0.0)) + tap(uv + vec2(0.0, u_texel.y)) + tap(uv - vec2(0.0, u_texel.y))) * 0.25;
    c.rgb += (c.rgb - b.rgb) * u_sharpen * 2.0;
  }
  vec3 rgb = c.rgb;
  float a = c.a;

  if (u_chroma == 1) {
    float d = distance(cbcr(rgb), cbcr(u_key));
    float m = smoothstep(u_sim * 0.5, u_sim * 0.5 + u_smooth * 0.5, d);
    a *= m;
    float spillMask = 1.0 - smoothstep(u_sim * 0.5, u_sim * 0.5 + u_smooth * 2.0 + 0.1, d);
    rgb = mix(rgb, vec3(luma(rgb)), u_spill * spillMask);
  }

  rgb += u_bri * 0.35;
  rgb = (rgb - 0.5) * (1.0 + u_con) + 0.5;
  rgb = mix(vec3(luma(rgb)), rgb, 1.0 + u_sat);
  rgb.r += u_temp * 0.09; rgb.b -= u_temp * 0.09;
  rgb.g -= u_tint * 0.07;
  if (u_hue != 0.0) rgb = hueRot(rgb, u_hue * 3.14159265);
  float l = clamp(luma(rgb), 0.0, 1.0);
  rgb += u_sh * (1.0 - smoothstep(0.0, 0.55, l)) + u_hi * smoothstep(0.45, 1.0, l);
  rgb = rgb * (1.0 - u_fade * 0.25) + u_fade * 0.1;
  float dv = distance(v_uv, vec2(0.5));
  rgb *= 1.0 - u_vig * smoothstep(0.3, 0.85, dv);
  rgb = mix(rgb, vec3(1.0), u_flash);
  rgb = clamp(rgb, 0.0, 1.0);
  float oa = a * u_opacity;
  o = vec4(rgb * oa, oa);
}`;

export interface LayerParams {
  srcW: number;
  srcH: number;
  /** 'contain' encaja el medio en el cuadro; 'pixel' usa el tamaño de origen × escala de render */
  fit: 'contain' | 'pixel';
  visual: Visual;
  flipX: boolean;
  adjust: Adjust;
  grade: Grade;
  amount: number;
  chroma: Chroma;
  blend: BlendMode;
  time: number;
}

type U = Record<string, WebGLUniformLocation | null>;

export class Compositor {
  readonly gl: WebGL2RenderingContext;
  private prog: WebGLProgram;
  private u: U = {};
  private textures = new Map<string, { tex: WebGLTexture; version: string; w: number; h: number }>();
  /** Resolución lógica del proyecto (las posiciones se expresan en estos píxeles). */
  projectW = 1920;
  projectH = 1080;

  constructor(readonly canvas: HTMLCanvasElement | OffscreenCanvas) {
    const gl = canvas.getContext('webgl2', { premultipliedAlpha: true, alpha: false, antialias: true, preserveDrawingBuffer: true, powerPreference: 'high-performance' }) as WebGL2RenderingContext | null;
    if (!gl) throw new Error('WebGL2 no disponible');
    this.gl = gl;
    this.prog = this.link();
    for (const n of ['u_m', 'u_tex', 'u_texel', 'u_opacity', 'u_bri', 'u_con', 'u_sat', 'u_temp', 'u_tint', 'u_hue', 'u_vig', 'u_fade', 'u_sharpen', 'u_glitch', 'u_flash', 'u_blur', 'u_time', 'u_sh', 'u_hi', 'u_chroma', 'u_key', 'u_sim', 'u_smooth', 'u_spill']) {
      this.u[n] = gl.getUniformLocation(this.prog, n);
    }
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-0.5, -0.5, 0.5, -0.5, -0.5, 0.5, 0.5, 0.5]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.useProgram(this.prog);
    gl.uniform1i(this.u.u_tex, 0);
    gl.enable(gl.BLEND);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  }

  private link() {
    const gl = this.gl;
    const sh = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader');
      return s;
    };
    const p = gl.createProgram()!;
    gl.attachShader(p, sh(gl.VERTEX_SHADER, VS));
    gl.attachShader(p, sh(gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? 'link');
    return p;
  }

  setSize(w: number, h: number) {
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.gl.viewport(0, 0, w, h);
  }

  clear(hex: string) {
    const gl = this.gl;
    const n = parseInt(hex.replace('#', '').padEnd(6, '0').slice(0, 6), 16);
    gl.clearColor(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  /** Sube (o reutiliza) la textura. version = null → siempre re-subir (vídeo). */
  private upload(key: string, src: TexImageSource, w: number, h: number, version: string | null) {
    const gl = this.gl;
    let t = this.textures.get(key);
    if (!t) {
      const tex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      t = { tex, version: '', w: 0, h: 0 };
      this.textures.set(key, t);
    }
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, t.tex);
    if (version === null || t.version !== version || t.w !== w || t.h !== h) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
      t.version = version ?? '';
      t.w = w;
      t.h = h;
    }
  }

  drop(key: string) {
    const t = this.textures.get(key);
    if (t) { this.gl.deleteTexture(t.tex); this.textures.delete(key); }
  }

  keys() { return [...this.textures.keys()]; }

  draw(key: string, src: TexImageSource, p: LayerParams, version: string | null = null) {
    if (p.srcW <= 0 || p.srcH <= 0 || p.visual.opacity <= 0.001) return;
    const gl = this.gl;
    const W = this.canvas.width, H = this.canvas.height;
    const rs = W / this.projectW; // escala de render
    this.upload(key, src, p.srcW, p.srcH, version);

    // Tamaño del quad en píxeles de salida
    let qw: number, qh: number;
    if (p.fit === 'contain') {
      const f = Math.min(W / p.srcW, H / p.srcH);
      qw = p.srcW * f; qh = p.srcH * f;
    } else { qw = p.srcW; qh = p.srcH; }
    const s = p.visual.scale;
    const sx = qw * s * (p.flipX ? -1 : 1), sy = qh * s;
    const r = (p.visual.rotation * Math.PI) / 180, cos = Math.cos(r), sin = Math.sin(r);
    const tx = p.visual.x * rs, ty = p.visual.y * rs;
    // NDC = Sndc · T · R · S   (y hacia abajo en píxeles → invertido en NDC)
    const ax = 2 / W, ay = -2 / H;
    const m = new Float32Array([
      ax * cos * sx, ay * sin * sx, 0,
      ax * -sin * sy, ay * cos * sy, 0,
      ax * tx, ay * ty, 1,
    ]);

    const k = p.amount, gr = p.grade, ad = p.adjust;
    const u = this.u;
    gl.uniformMatrix3fv(u.u_m, false, m);
    gl.uniform2f(u.u_texel, 1 / p.srcW, 1 / p.srcH);
    gl.uniform1f(u.u_opacity, Math.min(1, Math.max(0, p.visual.opacity)));
    gl.uniform1f(u.u_bri, ad.brightness + gr.brightness * k);
    gl.uniform1f(u.u_con, ad.contrast + gr.contrast * k);
    gl.uniform1f(u.u_sat, ad.saturation + gr.saturation * k);
    gl.uniform1f(u.u_temp, ad.temperature + gr.temperature * k);
    gl.uniform1f(u.u_tint, ad.tint + gr.tint * k);
    gl.uniform1f(u.u_hue, ad.hue + gr.hue * k);
    gl.uniform1f(u.u_vig, Math.min(1, ad.vignette + gr.vignette * k));
    gl.uniform1f(u.u_fade, ad.fade + gr.fade * k);
    gl.uniform1f(u.u_sharpen, ad.sharpen);
    gl.uniform1f(u.u_glitch, p.visual.glitch);
    gl.uniform1f(u.u_flash, p.visual.flash);
    gl.uniform1f(u.u_blur, p.visual.blur);
    gl.uniform1f(u.u_time, p.time);
    gl.uniform3f(u.u_sh, gr.shadows[0] * k, gr.shadows[1] * k, gr.shadows[2] * k);
    gl.uniform3f(u.u_hi, gr.highlights[0] * k, gr.highlights[1] * k, gr.highlights[2] * k);
    gl.uniform1i(u.u_chroma, p.chroma.enabled ? 1 : 0);
    gl.uniform3f(u.u_key, p.chroma.color[0], p.chroma.color[1], p.chroma.color[2]);
    gl.uniform1f(u.u_sim, p.chroma.similarity);
    gl.uniform1f(u.u_smooth, p.chroma.smoothness);
    gl.uniform1f(u.u_spill, p.chroma.spill);

    switch (p.blend) {
      case 'add': gl.blendFunc(gl.ONE, gl.ONE); break;
      case 'screen': gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_COLOR); break;
      case 'multiply': gl.blendFunc(gl.DST_COLOR, gl.ONE_MINUS_SRC_ALPHA); break;
      default: gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    }
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  dispose() {
    for (const k of this.keys()) this.drop(k);
    this.gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}
