import type { Visual } from '../core/anim';
import type { Grade } from '../core/filters';
import type { Adjust, BlendMode, Chroma, Crop, EffectStyle, LutRef, Mask } from '../core/types';

/**
 * Compositor WebGL2.
 * Pipeline: capas → FBO de escena (alpha premultiplicado) → pasadas de efecto (ping-pong) → canvas.
 * Todo el color, máscaras, croma y LUT 3D se resuelven en GPU en una sola pasada por capa.
 */

const VS_LAYER = `#version 300 es
layout(location=0) in vec2 a_pos;
uniform mat3 u_m;
out vec2 v_uv;
void main(){ v_uv = a_pos + 0.5; vec3 p = u_m * vec3(a_pos, 1.0); gl_Position = vec4(p.xy, 0.0, 1.0); }`;

const VS_FULL = `#version 300 es
layout(location=0) in vec2 a_pos;
out vec2 v_uv;
void main(){ v_uv = a_pos + 0.5; gl_Position = vec4(a_pos * 2.0, 0.0, 1.0); }`;

/** Corrección de color compartida por capas y capas de ajuste. */
const GRADE = `
uniform float u_bri, u_con, u_sat, u_temp, u_tint, u_hue, u_vig, u_fade, u_hl, u_shd;
uniform vec3 u_sh, u_hi;
uniform highp sampler3D u_lut;
uniform float u_lutAmt, u_lutN;
float luma(vec3 c){ return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
vec3 hueRot(vec3 c, float a){
  const mat3 toY = mat3(0.299, 0.596, 0.211, 0.587, -0.274, -0.523, 0.114, -0.322, 0.312);
  const mat3 toR = mat3(1.0, 1.0, 1.0, 0.956, -0.272, -1.106, 0.621, -0.647, 1.703);
  vec3 y = toY * c; float h = atan(y.z, y.y) + a; float ch = length(y.yz);
  return toR * vec3(y.x, ch * cos(h), ch * sin(h));
}
vec3 grade(vec3 rgb, vec2 uv){
  rgb += u_bri * 0.35;
  rgb = (rgb - 0.5) * (1.0 + u_con) + 0.5;
  float l0 = clamp(luma(rgb), 0.0, 1.0);
  rgb += u_shd * 0.35 * (1.0 - smoothstep(0.0, 0.5, l0));
  rgb += u_hl * 0.35 * smoothstep(0.5, 1.0, l0);
  rgb = mix(vec3(luma(rgb)), rgb, 1.0 + u_sat);
  rgb.r += u_temp * 0.09; rgb.b -= u_temp * 0.09;
  rgb.g -= u_tint * 0.07;
  if (u_hue != 0.0) rgb = hueRot(rgb, u_hue * 3.14159265);
  float l = clamp(luma(rgb), 0.0, 1.0);
  rgb += u_sh * (1.0 - smoothstep(0.0, 0.55, l)) + u_hi * smoothstep(0.45, 1.0, l);
  rgb = rgb * (1.0 - u_fade * 0.25) + u_fade * 0.1;
  if (u_lutAmt > 0.0) {
    vec3 c = clamp(rgb, 0.0, 1.0);
    vec3 lc = texture(u_lut, c * ((u_lutN - 1.0) / u_lutN) + 0.5 / u_lutN).rgb;
    rgb = mix(rgb, lc, u_lutAmt);
  }
  rgb *= 1.0 - u_vig * smoothstep(0.3, 0.85, distance(uv, vec2(0.5)));
  return rgb;
}`;

const FS_LAYER = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 o;
uniform sampler2D u_tex;
uniform vec2 u_texel;
uniform vec4 u_crop;
uniform float u_flipTex, u_aspect;
uniform float u_opacity, u_sharpen, u_glitch, u_flash, u_blur, u_time, u_wipe;
uniform int u_chroma;
uniform vec3 u_key;
uniform float u_sim, u_smooth, u_spill;
uniform int u_mask;
uniform vec2 u_mpos, u_msize;
uniform float u_mrot, u_mfeather, u_minv;
${GRADE}
float hash(float n){ return fract(sin(n) * 43758.5453); }
vec2 cbcr(vec3 c){ return vec2(-0.1146*c.r - 0.3854*c.g + 0.5*c.b, 0.5*c.r - 0.4542*c.g - 0.0458*c.b); }
vec2 map(vec2 uv){ vec2 t = u_crop.xy + clamp(uv, 0.0, 1.0) * u_crop.zw; if (u_flipTex > 0.5) t.y = 1.0 - t.y; return t; }
vec4 tap(vec2 uv){ return texture(u_tex, map(uv)); }
vec4 blurred(vec2 uv, float r){
  vec4 s = vec4(0.0);
  for (int x = -2; x <= 2; x++) for (int y = -2; y <= 2; y++) s += tap(uv + vec2(float(x), float(y)) * u_texel * r);
  return s / 25.0;
}
float maskAt(vec2 uv){
  if (u_mask == 0) return 1.0;
  vec2 p = uv - 0.5 - vec2(u_mpos.x, u_mpos.y);
  p.x *= u_aspect;
  float c = cos(-u_mrot), s = sin(-u_mrot);
  p = vec2(c * p.x - s * p.y, s * p.x + c * p.y);
  float f = max(0.002, u_mfeather * 0.5);
  float m;
  if (u_mask == 1) m = 1.0 - smoothstep(-f, f, p.y);
  else if (u_mask == 2) { float h = u_msize.y * 0.5; m = 1.0 - smoothstep(h - f, h + f, abs(p.y)); }
  else if (u_mask == 3) { vec2 ax = max(vec2(1e-3), vec2(u_msize.x * u_aspect, u_msize.y) * 0.5); float r = length(p / ax); m = 1.0 - smoothstep(1.0 - f * 2.0, 1.0 + f * 2.0, r); }
  else { vec2 ax = vec2(u_msize.x * u_aspect, u_msize.y) * 0.5; vec2 q = abs(p) - ax; float d = max(q.x, q.y); m = 1.0 - smoothstep(-f, f, d); }
  return u_minv > 0.5 ? 1.0 - m : m;
}
void main(){
  vec2 uv = v_uv;
  if (u_glitch > 0.0) {
    float band = floor(uv.y * 24.0);
    float j = hash(band + floor(u_time * 24.0));
    if (j > 1.0 - u_glitch * 0.6) uv.x += (j - 0.5) * 0.12 * u_glitch;
  }
  vec4 c = u_blur > 0.0 ? blurred(uv, 1.0 + u_blur * 10.0) : tap(uv);
  if (u_glitch > 0.0) { float sh = 0.012 * u_glitch; c.r = tap(uv + vec2(sh, 0.0)).r; c.b = tap(uv - vec2(sh, 0.0)).b; }
  if (u_sharpen > 0.0) {
    vec4 b = (tap(uv + vec2(u_texel.x, 0.0)) + tap(uv - vec2(u_texel.x, 0.0)) + tap(uv + vec2(0.0, u_texel.y)) + tap(uv - vec2(0.0, u_texel.y))) * 0.25;
    c.rgb += (c.rgb - b.rgb) * u_sharpen * 2.0;
  }
  vec3 rgb = c.rgb;
  float a = c.a;
  if (u_flipTex > 0.5 && a > 0.0) rgb /= a; // texturas de FBO vienen premultiplicadas
  if (u_chroma == 1) {
    float d = distance(cbcr(rgb), cbcr(u_key));
    a *= smoothstep(u_sim * 0.5, u_sim * 0.5 + u_smooth * 0.5, d);
    float spillMask = 1.0 - smoothstep(u_sim * 0.5, u_sim * 0.5 + u_smooth * 2.0 + 0.1, d);
    rgb = mix(rgb, vec3(luma(rgb)), u_spill * spillMask);
  }
  rgb = grade(rgb, v_uv);
  rgb = mix(rgb, vec3(1.0), u_flash);
  rgb = clamp(rgb, 0.0, 1.0);
  a *= maskAt(v_uv);
  if (u_wipe >= 0.0) { float w = u_wipe * 1.08 - 0.04; a *= 1.0 - smoothstep(w - 0.04, w + 0.04, v_uv.x); }
  float oa = a * u_opacity;
  o = vec4(rgb * oa, oa);
}`;

const FS_FX = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 o;
uniform sampler2D u_tex;
uniform vec2 u_res;
uniform int u_type;
uniform float u_int, u_speed, u_time, u_mix;
${GRADE}
float hash(float n){ return fract(sin(n) * 43758.5453); }
float hash2(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
float noise(float x){ float i = floor(x), f = fract(x); return mix(hash(i), hash(i + 1.0), f * f * (3.0 - 2.0 * f)); }
vec4 tx(vec2 uv){ return texture(u_tex, clamp(uv, 0.0, 1.0)); }
void main(){
  vec2 uv = v_uv;
  float I = u_int, T = u_time * u_speed;
  vec4 orig = tx(uv);
  vec4 col = orig;
  if (u_type == 0) {               // shake
    vec2 off = vec2(noise(T * 9.0), noise(T * 9.0 + 31.7)) - 0.5;
    col = tx((uv - 0.5) / (1.0 + 0.08 * I) + 0.5 + off * 0.06 * I);
  } else if (u_type == 1) {        // rgb split
    float a = 0.014 * I * (0.6 + 0.4 * sin(T * 3.0));
    col = vec4(tx(uv + vec2(a, 0.0)).r, orig.g, tx(uv - vec2(a, 0.0)).b, orig.a);
  } else if (u_type == 2) {        // glitch
    float band = floor(uv.y * 28.0);
    float j = hash(band + floor(T * 18.0));
    vec2 g = uv;
    if (j > 1.0 - I * 0.5) g.x += (j - 0.5) * 0.16 * I;
    float s = 0.01 * I;
    col = vec4(tx(g + vec2(s, 0.0)).r, tx(g).g, tx(g - vec2(s, 0.0)).b, 1.0);
    if (hash(floor(T * 12.0)) > 1.0 - I * 0.25) col.rgb = 1.0 - col.rgb;
  } else if (u_type == 3) {        // VHS
    vec2 g = uv;
    g.x += (hash(floor(uv.y * 240.0) + floor(T * 30.0)) - 0.5) * 0.004 * I;
    float track = fract(T * 0.25);
    g.x += smoothstep(0.04, 0.0, abs(uv.y - track)) * 0.02 * I;
    float s = 0.004 * I;
    col = vec4(tx(g + vec2(s, 0.0)).r, tx(g).g, tx(g - vec2(s, 0.0)).b, 1.0);
    col.rgb = mix(col.rgb, vec3(luma(col.rgb)), 0.3 * I);
    col.rgb *= 1.0 - 0.18 * I * step(0.5, fract(uv.y * u_res.y * 0.5));
    col.rgb += (hash2(uv * u_res + T) - 0.5) * 0.12 * I;
  } else if (u_type == 4) {        // pulse
    float z = 1.0 + 0.14 * I * pow(abs(sin(T * 3.14159)), 6.0);
    col = tx((uv - 0.5) / z + 0.5);
  } else if (u_type == 5) {        // pixel
    vec2 b = max(1.0, I * 56.0) / u_res;
    col = tx((floor(uv / b) + 0.5) * b);
  } else if (u_type == 6) {        // espejo
    vec2 g = uv; if (g.x > 0.5) g.x = 1.0 - g.x;
    col = mix(orig, tx(g), clamp(I * 1.5, 0.0, 1.0));
  } else if (u_type == 7) {        // caleidoscopio
    vec2 g = 0.5 - abs(uv - 0.5);
    g = (g - 0.25) * (1.0 + sin(T) * 0.05) + 0.25;
    col = mix(orig, tx(g * 2.0), clamp(I * 1.5, 0.0, 1.0));
  } else if (u_type == 8) {        // grano
    col.rgb += (hash2(uv * u_res + fract(T) * 97.0) - 0.5) * 0.35 * I;
  } else if (u_type == 9) {        // bloom
    vec3 acc = vec3(0.0);
    float r = 0.006 + 0.02 * I;
    for (int i = 0; i < 16; i++) {
      float ang = float(i) * 0.3927;
      for (int k = 1; k <= 2; k++) acc += max(tx(uv + vec2(cos(ang), sin(ang)) * r * float(k) * vec2(u_res.y / u_res.x, 1.0)).rgb - 0.55, 0.0);
    }
    col.rgb += acc / 32.0 * 3.0 * I;
  } else if (u_type == 10) {       // estrobo
    float f = step(0.5, fract(T * 4.0));
    col.rgb = mix(col.rgb, vec3(f), I * 0.85);
  } else if (u_type == 11) {       // ondas
    col = tx(uv + vec2(sin(uv.y * 22.0 + T * 4.0), cos(uv.x * 18.0 + T * 3.0) * 0.5) * 0.014 * I);
  } else if (u_type == 12) {       // ojo de pez
    vec2 d = uv - 0.5; d.x *= u_res.x / u_res.y;
    float r = length(d);
    float k = 1.0 + I * 0.9 * (r * r - 0.25);
    d *= k; d.x /= u_res.x / u_res.y;
    col = tx(0.5 + d);
  } else if (u_type == 13) {       // desenfoque
    vec4 s = vec4(0.0);
    vec2 px = (1.0 + I * 14.0) / u_res;
    for (int x = -3; x <= 3; x++) for (int y = -3; y <= 3; y++) s += tx(uv + vec2(float(x), float(y)) * px);
    col = s / 49.0;
  } else if (u_type == 14) {       // B/N
    float l = luma(col.rgb);
    col.rgb = mix(col.rgb, vec3((l - 0.5) * (1.0 + 0.3 * I) + 0.5), I);
  } else if (u_type == 15) {       // capa de ajuste
    col.rgb = grade(col.rgb, uv);
  }
  o = vec4(mix(orig.rgb, clamp(col.rgb, 0.0, 1.0), u_mix), 1.0);
}`;

const FS_BLIT = `#version 300 es
precision highp float;
in vec2 v_uv; out vec4 o; uniform sampler2D u_tex;
void main(){ o = vec4(texture(u_tex, v_uv).rgb, 1.0); }`;

export const EFFECT_INDEX: Record<EffectStyle['type'], number> = {
  shake: 0, rgb: 1, glitch: 2, vhs: 3, pulse: 4, pixel: 5, mirror: 6, kaleido: 7, grain: 8,
  bloom: 9, strobe: 10, wave: 11, bulge: 12, blur: 13, bw: 14, adjust: 15,
};

export interface LayerParams {
  srcW: number;
  srcH: number;
  /** 'contain' encaja en el cuadro; 'cover' lo llena; 'pixel' usa el tamaño de origen (ya escalado al render) */
  fit: 'contain' | 'cover' | 'pixel';
  visual: Visual;
  flipX: boolean;
  flipY: boolean;
  adjust: Adjust;
  grade: Grade;
  amount: number;
  lut: LutRef | null;
  chroma: Chroma;
  crop: Crop;
  mask: Mask;
  blend: BlendMode;
  time: number;
}

type U = Record<string, WebGLUniformLocation | null>;
interface Prog { p: WebGLProgram; u: U }
interface Target { fb: WebGLFramebuffer | null; tex: WebGLTexture | null; w: number; h: number }

const NO_MASK: Mask = { type: 'none', x: 0, y: 0, rotation: 0, width: 1, height: 1, feather: 0, invert: false };
const MASK_ID = { none: 0, linear: 1, mirror: 2, circle: 3, rect: 4 } as const;

export class Compositor {
  readonly gl: WebGL2RenderingContext;
  private layer: Prog;
  private fx: Prog;
  private blit: Prog;
  private textures = new Map<string, { tex: WebGLTexture; version: string; w: number; h: number }>();
  private luts = new Map<string, { tex: WebGLTexture; n: number }>();
  private dummyLut: WebGLTexture;
  private scene: [Target, Target] | null = null;
  private cur = 0;
  private small: Target | null = null;
  private target: Target = { fb: null, tex: null, w: 1, h: 1 };
  projectW = 1920;
  projectH = 1080;

  constructor(readonly canvas: HTMLCanvasElement | OffscreenCanvas) {
    const gl = canvas.getContext('webgl2', { premultipliedAlpha: true, alpha: false, antialias: false, preserveDrawingBuffer: true, powerPreference: 'high-performance' }) as WebGL2RenderingContext | null;
    if (!gl) throw new Error('WebGL2 no disponible');
    this.gl = gl;
    this.layer = this.link(VS_LAYER, FS_LAYER);
    this.fx = this.link(VS_FULL, FS_FX);
    this.blit = this.link(VS_FULL, FS_BLIT);
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-0.5, -0.5, 0.5, -0.5, -0.5, 0.5, 0.5, 0.5]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    this.dummyLut = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_3D, this.dummyLut);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, 1, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
    for (const pr of [this.layer, this.fx]) { gl.useProgram(pr.p); gl.uniform1i(pr.u.u_tex, 0); gl.uniform1i(pr.u.u_lut, 1); }
    gl.useProgram(this.blit.p);
    gl.uniform1i(this.blit.u.u_tex, 0);
    gl.activeTexture(gl.TEXTURE0);
  }

  private link(vs: string, fs: string): Prog {
    const gl = this.gl;
    const sh = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader');
      return s;
    };
    const p = gl.createProgram()!;
    gl.attachShader(p, sh(gl.VERTEX_SHADER, vs));
    gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? 'link');
    const u: U = {};
    const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS) as number;
    for (let i = 0; i < n; i++) { const info = gl.getActiveUniform(p, i)!; u[info.name] = gl.getUniformLocation(p, info.name); }
    return { p, u };
  }

  private makeTarget(w: number, h: number): Target {
    const gl = this.gl;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const fb = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    return { fb, tex, w, h };
  }

  private freeTarget(t: Target | null) {
    if (!t) return;
    this.gl.deleteFramebuffer(t.fb);
    this.gl.deleteTexture(t.tex);
  }

  private bindTarget(t: Target) {
    this.target = t;
    this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, t.fb);
    this.gl.viewport(0, 0, t.w, t.h);
  }

  setSize(w: number, h: number) {
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
    if (!this.scene || this.scene[0].w !== w || this.scene[0].h !== h) {
      this.scene?.forEach((t) => this.freeTarget(t));
      this.freeTarget(this.small);
      this.scene = [this.makeTarget(w, h), this.makeTarget(w, h)];
      const sw = 160;
      this.small = this.makeTarget(sw, Math.max(2, Math.round((sw * h) / w)));
    }
  }

  /** Comienza un cuadro: limpia la escena con el color de fondo. */
  begin(hex: string) {
    if (!this.scene) this.setSize(this.canvas.width, this.canvas.height);
    const gl = this.gl;
    this.cur = 0;
    this.bindTarget(this.scene![0]);
    const n = parseInt(hex.replace('#', '').padEnd(6, '0').slice(0, 6), 16);
    gl.clearColor(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  /** Vuelca la escena al canvas. */
  end() {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.disable(gl.BLEND);
    gl.useProgram(this.blit.p);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.scene![this.cur].tex);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  /** Alias de compatibilidad: begin + (las capas) + end se hace en drawScene. */
  clear(hex: string) { this.begin(hex); }

  setLut(id: string, n: number, rgba: Uint8Array) {
    const gl = this.gl;
    let e = this.luts.get(id);
    if (!e) { e = { tex: gl.createTexture()!, n }; this.luts.set(id, e); }
    e.n = n;
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_3D, e.tex);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    for (const w of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_3D, w, gl.CLAMP_TO_EDGE);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, n, n, n, 0, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
    gl.activeTexture(gl.TEXTURE0);
  }
  hasLut(id: string) { return this.luts.has(id); }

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
    return t.tex;
  }

  drop(key: string) {
    const t = this.textures.get(key);
    if (t) { this.gl.deleteTexture(t.tex); this.textures.delete(key); }
  }

  keys() { return [...this.textures.keys()]; }

  private setGrade(u: U, adjust: Adjust, grade: Grade, k: number, lut: LutRef | null, opts: { vignette: boolean } = { vignette: true }) {
    const gl = this.gl;
    gl.uniform1f(u.u_bri, adjust.brightness + grade.brightness * k);
    gl.uniform1f(u.u_con, adjust.contrast + grade.contrast * k);
    gl.uniform1f(u.u_sat, adjust.saturation + grade.saturation * k);
    gl.uniform1f(u.u_temp, adjust.temperature + grade.temperature * k);
    gl.uniform1f(u.u_tint, adjust.tint + grade.tint * k);
    gl.uniform1f(u.u_hue, adjust.hue + grade.hue * k);
    gl.uniform1f(u.u_vig, opts.vignette ? Math.min(1, adjust.vignette + grade.vignette * k) : 0);
    gl.uniform1f(u.u_fade, adjust.fade + grade.fade * k);
    gl.uniform1f(u.u_hl, adjust.highlights ?? 0);
    gl.uniform1f(u.u_shd, adjust.shadows ?? 0);
    gl.uniform3f(u.u_sh, grade.shadows[0] * k, grade.shadows[1] * k, grade.shadows[2] * k);
    gl.uniform3f(u.u_hi, grade.highlights[0] * k, grade.highlights[1] * k, grade.highlights[2] * k);
    const l = lut ? this.luts.get(lut.id) : undefined;
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_3D, l?.tex ?? this.dummyLut);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1f(u.u_lutAmt, l && lut ? lut.amount : 0);
    gl.uniform1f(u.u_lutN, l?.n ?? 1);
  }

  private blendFor(b: BlendMode) {
    const gl = this.gl;
    gl.enable(gl.BLEND);
    switch (b) {
      case 'add': gl.blendFunc(gl.ONE, gl.ONE); break;
      case 'screen': gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_COLOR); break;
      case 'multiply': gl.blendFunc(gl.DST_COLOR, gl.ONE_MINUS_SRC_ALPHA); break;
      default: gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    }
  }

  private drawQuad(tex: WebGLTexture, p: LayerParams, flipTex: boolean) {
    if (p.srcW <= 0 || p.srcH <= 0 || p.visual.opacity <= 0.001) return;
    const gl = this.gl;
    const W = this.target.w, H = this.target.h;
    const rs = W / this.projectW;
    const cw = Math.max(0.02, 1 - p.crop.l - p.crop.r), ch = Math.max(0.02, 1 - p.crop.t - p.crop.b);
    const vw = p.srcW * cw, vh = p.srcH * ch; // tamaño visible tras el recorte
    let qw: number, qh: number;
    if (p.fit === 'pixel') { qw = vw; qh = vh; }
    else {
      const f = p.fit === 'cover' ? Math.max(W / vw, H / vh) : Math.min(W / vw, H / vh);
      qw = vw * f; qh = vh * f;
    }
    const s = p.visual.scale;
    const sx = qw * s * (p.flipX ? -1 : 1), sy = qh * s * (p.flipY ? -1 : 1);
    const r = (p.visual.rotation * Math.PI) / 180, cos = Math.cos(r), sin = Math.sin(r);
    const tx = p.visual.x * rs, ty = p.visual.y * rs;
    const ax = 2 / W, ay = -2 / H;
    const m = new Float32Array([ax * cos * sx, ay * sin * sx, 0, ax * -sin * sy, ay * cos * sy, 0, ax * tx, ay * ty, 1]);

    gl.useProgram(this.layer.p);
    const u = this.layer.u;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.uniformMatrix3fv(u.u_m, false, m);
    gl.uniform2f(u.u_texel, 1 / p.srcW, 1 / p.srcH);
    gl.uniform4f(u.u_crop, p.crop.l, p.crop.t, cw, ch);
    gl.uniform1f(u.u_flipTex, flipTex ? 1 : 0);
    gl.uniform1f(u.u_aspect, vw / vh);
    gl.uniform1f(u.u_opacity, Math.min(1, Math.max(0, p.visual.opacity)));
    gl.uniform1f(u.u_sharpen, p.adjust.sharpen);
    gl.uniform1f(u.u_glitch, p.visual.glitch);
    gl.uniform1f(u.u_flash, p.visual.flash);
    gl.uniform1f(u.u_blur, p.visual.blur);
    gl.uniform1f(u.u_time, p.time);
    gl.uniform1f(u.u_wipe, p.visual.wipe);
    this.setGrade(u, p.adjust, p.grade, p.amount, p.lut);
    gl.uniform1i(u.u_chroma, p.chroma.enabled ? 1 : 0);
    gl.uniform3f(u.u_key, p.chroma.color[0], p.chroma.color[1], p.chroma.color[2]);
    gl.uniform1f(u.u_sim, p.chroma.similarity);
    gl.uniform1f(u.u_smooth, p.chroma.smoothness);
    gl.uniform1f(u.u_spill, p.chroma.spill);
    const mk = p.mask ?? NO_MASK;
    gl.uniform1i(u.u_mask, MASK_ID[mk.type]);
    gl.uniform2f(u.u_mpos, mk.x, mk.y);
    gl.uniform2f(u.u_msize, mk.width, mk.height);
    gl.uniform1f(u.u_mrot, (mk.rotation * Math.PI) / 180);
    gl.uniform1f(u.u_mfeather, mk.feather);
    gl.uniform1f(u.u_minv, mk.invert ? 1 : 0);
    this.blendFor(p.blend);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  /** Dibuja una capa en el destino actual. version = null → re-subir (vídeo). */
  draw(key: string, src: TexImageSource, p: LayerParams, version: string | null = null, reuse = false) {
    if (p.srcW <= 0 || p.srcH <= 0 || p.visual.opacity <= 0.001) return;
    const cached = reuse ? this.textures.get(key) : undefined;
    const tex = cached ? cached.tex : this.upload(key, src, p.srcW, p.srcH, version);
    this.drawQuad(tex, p, false);
  }

  /** Fondo desenfocado (vídeos verticales en lienzo horizontal y viceversa), estilo VN. */
  drawBlurFill(key: string, src: TexImageSource, p: LayerParams, version: string | null, amount = 1) {
    if (!this.small || !this.scene) return;
    const tex = this.upload(key, src, p.srcW, p.srcH, version);
    const back = this.target;
    // 1) cover reducido a una textura pequeña (el reescalado lineal ya desenfoca)
    this.bindTarget(this.small);
    this.gl.clearColor(0, 0, 0, 1);
    this.gl.clear(this.gl.COLOR_BUFFER_BIT);
    const base: LayerParams = {
      ...p, fit: 'cover', visual: { ...p.visual, x: 0, y: 0, scale: 1.08, rotation: 0, opacity: 1, blur: 1, glitch: 0, flash: 0, wipe: -1 },
      mask: NO_MASK, chroma: { ...p.chroma, enabled: false }, blend: 'normal', flipX: false, flipY: false,
    };
    this.drawQuad(tex, base, false);
    // 2) se amplía al cuadro completo con otra pasada de blur y algo de oscurecido
    this.bindTarget(back);
    const dim = { ...base.adjust, brightness: base.adjust.brightness - 0.12 * amount, vignette: 0 };
    this.drawQuad(this.small.tex!, { ...base, srcW: this.small.w, srcH: this.small.h, adjust: dim, visual: { ...base.visual, scale: 1, blur: amount }, crop: { l: 0, t: 0, r: 0, b: 0 } }, true);
  }

  /** Capa de efecto: procesa todo lo compuesto hasta ahora. */
  effect(e: EffectStyle, mix: number, time: number, adjust?: Adjust, grade?: Grade, amount = 1, lut: LutRef | null = null) {
    if (!this.scene || mix <= 0.001) return;
    const gl = this.gl;
    const src = this.scene[this.cur];
    const dst = this.scene[1 - this.cur];
    this.bindTarget(dst);
    gl.disable(gl.BLEND);
    gl.useProgram(this.fx.p);
    const u = this.fx.u;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, src.tex);
    gl.uniform2f(u.u_res, src.w, src.h);
    gl.uniform1i(u.u_type, EFFECT_INDEX[e.type]);
    gl.uniform1f(u.u_int, e.intensity);
    gl.uniform1f(u.u_speed, e.speed);
    gl.uniform1f(u.u_time, time);
    gl.uniform1f(u.u_mix, Math.min(1, mix));
    const zero = { brightness: 0, contrast: 0, saturation: 0, temperature: 0, tint: 0, hue: 0, vignette: 0, fade: 0, sharpen: 0, highlights: 0, shadows: 0 };
    const zg: Grade = { brightness: 0, contrast: 0, saturation: 0, temperature: 0, tint: 0, hue: 0, vignette: 0, fade: 0, shadows: [0, 0, 0], highlights: [0, 0, 0] };
    this.setGrade(u, adjust ?? zero, grade ?? zg, amount, lut);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    this.cur = 1 - this.cur;
  }

  dispose() {
    for (const k of this.keys()) this.drop(k);
    for (const l of this.luts.values()) this.gl.deleteTexture(l.tex);
    this.scene?.forEach((t) => this.freeTarget(t));
    this.freeTarget(this.small);
    this.gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}
