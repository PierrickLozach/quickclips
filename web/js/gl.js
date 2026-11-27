/* Quickcli.ps - the compositor: draws the layers of a frame with WebGL, back to front, with their
 * position, size, rotation, crop, colour adjustments, chroma key, blur, rounded corners, blend mode,
 * and the transitions between clips. The preview and the export each have one. */
import { VERT_LAYER, FRAG_LAYER, VERT_FULL, FRAG_BLUR, FRAG_COPY, VERT_TR, transition } from "./shaders.js";
import { rgb, ease } from "./util.js";
import { geometry } from "./frame.js";

const BLEND = { normal: 1, multiply: 1, screen: 1, add: 1, lighten: 1, darken: 1 };

export class Compositor {
  /** canvas: the output (its size is the output size). */
  constructor(canvas) {
    this.canvas = canvas;
    const gl = canvas.getContext("webgl", { alpha: false, premultipliedAlpha: true, preserveDrawingBuffer: true, antialias: true, powerPreference: "high-performance" });
    if (!gl) throw new Error("WebGL is not available in this browser.");
    this.gl = gl;
    this.textures = new Map();             // key -> {tex, version, w, h}
    this.programs = new Map();
    this.targets = [];
    this.q01 = this.buffer([0, 0, 1, 0, 0, 1, 1, 1]);
    this.q11 = this.buffer([-1, -1, 1, -1, -1, 1, 1, 1]);
    this.layer = this.program("layer", VERT_LAYER, FRAG_LAYER);
    this.blurP = this.program("blur", VERT_FULL, FRAG_BLUR);
    this.copyP = this.program("copy", VERT_FULL, FRAG_COPY);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    canvas.addEventListener && canvas.addEventListener("webglcontextlost", (e) => { e.preventDefault(); this.lost = true; });
  }
  get w() { return this.canvas.width; }
  get h() { return this.canvas.height; }
  resize(w, h) { if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; } }

  buffer(data) { const gl = this.gl, b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW); return b; }
  program(name, vs, fs) {
    if (this.programs.has(name)) return this.programs.get(name);
    const gl = this.gl;
    const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(`${name}: ${gl.getShaderInfoLog(s)}`); return s; };
    const p = gl.createProgram();
    gl.attachShader(p, sh(gl.VERTEX_SHADER, vs)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(`${name}: ${gl.getProgramInfoLog(p)}`);
    const u = {};
    const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) { const info = gl.getActiveUniform(p, i); u[info.name.replace(/\[0\]$/, "")] = gl.getUniformLocation(p, info.name); }
    const prog = { p, u, a: gl.getAttribLocation(p, "a_pos") };
    this.programs.set(name, prog);
    return prog;
  }
  use(prog, quad) {
    const gl = this.gl;
    gl.useProgram(prog.p);
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.enableVertexAttribArray(prog.a);
    gl.vertexAttribPointer(prog.a, 2, gl.FLOAT, false, 0, 0);
  }
  newTexture() {
    const gl = this.gl, tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    return tex;
  }
  /** The texture of a source, uploaded again only when its version changed. */
  texture(src) {
    const gl = this.gl;
    let t = this.textures.get(src.key);
    if (!t) { t = { tex: this.newTexture(), version: undefined }; this.textures.set(src.key, t); }
    if (t.version !== src.version) {
      gl.bindTexture(gl.TEXTURE_2D, t.tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src.img);
      t.version = src.version;
    }
    t.used = this.frameNo;
    return t.tex;
  }
  /** A render target the size of the output (or w×h). */
  target(i, w = this.w, h = this.h) {
    const gl = this.gl;
    let t = this.targets[i];
    if (!t || t.w !== w || t.h !== h) {
      if (t) { gl.deleteTexture(t.tex); gl.deleteFramebuffer(t.fb); }
      const tex = this.newTexture();
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      const fb = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      t = this.targets[i] = { tex, fb, w, h };
    }
    return t;
  }
  bind(t) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, t ? t.fb : null);
    gl.viewport(0, 0, t ? t.w : this.w, t ? t.h : this.h);
  }
  blend(mode) {
    const gl = this.gl;
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    if (mode === "add") gl.blendFunc(gl.ONE, gl.ONE);
    else if (mode === "screen") gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_COLOR);
    else if (mode === "multiply") gl.blendFuncSeparate(gl.DST_COLOR, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    else if (mode === "lighten" && gl.getExtension("EXT_blend_minmax")) { gl.blendEquation(gl.getExtension("EXT_blend_minmax").MAX_EXT); gl.blendFunc(gl.ONE, gl.ONE); }
    else gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }

  /** Blur a texture of size w×h by `radius` pixels of that texture: returns a target holding it. */
  blurTex(tex, w, h, radius) {
    const gl = this.gl;
    // blur at a reduced size: large radii stay fast
    const f = Math.min(1, 640 / Math.max(w, h), radius > 12 ? 12 / radius * 2 : 1);
    const bw = Math.max(2, Math.round(w * Math.max(f, 0.08))), bh = Math.max(2, Math.round(h * Math.max(f, 0.08)));
    const r = radius * (bw / w);
    const a = this.target(2, bw, bh), b = this.target(3, bw, bh);
    gl.disable(gl.BLEND);
    this.bind(a); this.use(this.copyP, this.q01);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tex); gl.uniform1i(this.copyP.u.u_tex, 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    const passes = Math.max(1, Math.ceil(r / 5));
    const step = r / passes / 5.18;
    for (let i = 0; i < passes; i++) {
      for (const [src, dst, dir] of [[a, b, [step / bw, 0]], [b, a, [0, step / bh]]]) {
        this.bind(dst); this.use(this.blurP, this.q01);
        gl.bindTexture(gl.TEXTURE_2D, src.tex); gl.uniform1i(this.blurP.u.u_tex, 0);
        gl.uniform2f(this.blurP.u.u_dir, dir[0], dir[1]);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      }
    }
    return a;
  }

  /** Draw one layer into the bound target. src: {img, w, h, key, version, kind: "media"|"raster"} */
  drawLayer(op, src, fw, fh, k, target) {
    const gl = this.gl, c = op.clip, pr = op.props;
    if (!src || pr.opacity <= 0.001) return;
    let tex = this.texture(src);
    const g = geometry({ width: fw, height: fh }, c, pr, src, k);
    if (g.empty) return;
    const crop = pr.crop, l = crop.l || 0, r = crop.r || 0, t = crop.t || 0, b = crop.b || 0;
    let uv = [l, t, 1 - r, 1 - b];
    if (c.flipH) uv = [uv[2], uv[1], uv[0], uv[3]];
    if (c.flipV) uv = [uv[0], uv[3], uv[2], uv[1]];
    const qw = g.w, qh = g.h, cx = g.cx, cy = g.cy, sc = pr.scale, bw = g.bw;
    const a = (pr.rotation * Math.PI) / 180, cs = Math.cos(a), sn = Math.sin(a);
    // blur first, into a texture of the picture's size
    const blur = pr.blur || 0;
    if (blur > 0.3) {
      const scaleToSrc = (src.kind === "raster" ? 1 : src.w / Math.max(1, bw)) / Math.max(0.01, sc);
      const bt = this.blurTex(tex, src.w, src.h, blur * k * scaleToSrc);
      tex = bt.tex;
      this.bind(target);
    }
    // a_pos (0..1, y down) -> clip space, through the layer's size, rotation and position
    const W = this.curW, H = this.curH;
    const m00 = (qw * cs) * 2 / W, m01 = (-qh * sn) * 2 / W, m02 = (cx - (qw * cs - qh * sn) / 2) * 2 / W - 1;
    const m10 = -(qw * sn) * 2 / H, m11 = -(qh * cs) * 2 / H, m12 = 1 - (cy - (qw * sn + qh * cs) / 2) * 2 / H;
    this.use(this.layer, this.q01);
    const u = this.layer.u;
    gl.uniformMatrix3fv(u.u_m, false, [m00, m10, 0, m01, m11, 0, m02, m12, 1]);
    gl.uniform4f(u.u_uv, uv[0], uv[1], uv[2], uv[3]);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tex); gl.uniform1i(u.u_tex, 0);
    gl.uniform1f(u.u_opacity, Math.min(1, pr.opacity));
    gl.uniform2f(u.u_size, qw, qh);
    gl.uniform1f(u.u_radius, (c.radius || 0) * Math.min(qw, qh) / 2);
    const fx = c.fx || {};
    gl.uniform1f(u.u_bright, (fx.brightness || 0) * 0.5);
    gl.uniform1f(u.u_contrast, fx.contrast || 0);
    gl.uniform1f(u.u_sat, fx.saturation || 0);
    gl.uniform1f(u.u_hue, ((fx.hue || 0) * Math.PI) / 180);
    gl.uniform1f(u.u_temp, fx.temperature || 0);
    gl.uniform1f(u.u_tint, fx.tint || 0);
    gl.uniform1f(u.u_gray, fx.grayscale || 0);
    gl.uniform1f(u.u_sepia, fx.sepia || 0);
    gl.uniform1f(u.u_invert, fx.invert || 0);
    gl.uniform1f(u.u_vignette, fx.vignette || 0);
    gl.uniform1f(u.u_grain, fx.grain || 0);
    gl.uniform1f(u.u_seed, (op.rel * 37.13) % 100);
    const ck = c.chroma;
    gl.uniform1f(u.u_keyOn, ck && ck.on ? 1 : 0);
    if (ck && ck.on) { const kc = rgb(ck.color); gl.uniform3f(u.u_key, kc[0], kc[1], kc[2]); gl.uniform1f(u.u_keySim, ck.similarity); gl.uniform1f(u.u_keySmooth, ck.smoothness); }
    this.blend(BLEND[c.blend] ? c.blend : "normal");
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  /** Draw a whole frame. ops: frame.evaluate(); sourceOf(layerOp) -> src or null;
   *  fw, fh: the project's frame size (positions are fractions of it). */
  render(ops, sourceOf, fw, fh, background = "#000000") {
    const gl = this.gl;
    if (this.lost || gl.isContextLost()) return false;
    this.frameNo = (this.frameNo || 0) + 1;
    const k = this.w / fw;
    this.bind(null); this.curW = this.w; this.curH = this.h;
    const bg = rgb(background);
    gl.clearColor(bg[0], bg[1], bg[2], 1); gl.clear(gl.COLOR_BUFFER_BIT);
    for (const op of ops) {
      if (op.kind === "layer") { this.drawLayer(op, sourceOf(op), fw, fh, k, null); continue; }
      // transition: both clips into their own target, then mixed by the transition's shader
      const A = this.target(0), B = this.target(1);
      for (const [t, l] of [[A, op.from], [B, op.to]]) {
        this.bind(t); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
        if (l) this.drawLayer(l, sourceOf(l), fw, fh, k, t);
      }
      this.bind(null);
      const prog = this.program("tr:" + op.type, VERT_TR, transition(op.type));
      this.use(prog, this.q11);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, A.tex); gl.uniform1i(prog.u.u_from, 0);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, B.tex); gl.uniform1i(prog.u.u_to, 1);
      gl.uniform1f(prog.u.u_progress, ease("inout", op.p));
      gl.uniform2f(prog.u.u_resolution, this.w, this.h);
      // HyperFrames' default accent colours (warm orange)
      gl.uniform3f(prog.u.u_accent, 1, 0.6, 0.2); gl.uniform3f(prog.u.u_accent_dark, 0.4, 0.15, 0); gl.uniform3f(prog.u.u_accent_bright, 1, 0.85, 0.5);
      this.blend("normal");
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      gl.activeTexture(gl.TEXTURE0);
    }
    // forget textures of clips no longer shown
    if (this.frameNo % 120 === 0) for (const [key, t] of this.textures) if (this.frameNo - (t.used || 0) > 240) { gl.deleteTexture(t.tex); this.textures.delete(key); }
    return true;
  }
}
