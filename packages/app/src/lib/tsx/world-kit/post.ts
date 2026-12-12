/**
 * The world kit's camera: the scene is drawn into a high-range target, its
 * brightest parts are blurred into a glow at three sizes, and one full-screen
 * pass tone-maps (ACES), grades (cool shadows / warm highlights, contrast,
 * saturation), and adds lens fringe, vignette and film grain. Distilled from
 * the 1984 card's grade. When the device cannot render into float targets the
 * pass falls back to drawing the scene straight to the screen.
 *
 * Depth of field (a TV camera's long lens) runs only while `look.aperture` is above
 * zero: the scene target then also keeps its depth, a half-size pass works out how
 * blurred each pixel is from its distance to the focus, and a half-size gather blurs
 * it, weighting each sample by its own blur so a sharp face never smears into the
 * background. If that path fails on a device it is dropped, never the picture.
 */
import * as THREE from "three";

export interface Look {
  exposure: number;
  bloom: number;
  bloomThreshold: number;
  grain: number;
  vignette: number;
  contrast: number;
  saturation: number;
  fringe: number;
  shadowTint: THREE.Color;
  highlightTint: THREE.Color;
  /** 0..1 fade to black. */
  dark: number;
  /** Depth of field: metres from the camera that stay sharp. */
  focus: number;
  /** Depth of field strength; 0 leaves it out entirely (no extra passes). */
  aperture: number;
  /** How much nearer-than-focus things blur (0..1). */
  nearBlur: number;
}

const QUAD_VS = "varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }";

const BRIGHT_FS = `
uniform sampler2D tSrc; uniform vec2 uTexel; uniform float uThreshold, uExposure;
varying vec2 vUv;
vec3 pick(vec2 uv) {
  vec3 c = texture2D(tSrc, uv).rgb;
  float l = max(c.r, max(c.g, c.b)) * uExposure;
  return c * smoothstep(uThreshold, uThreshold * 2.2 + 0.2, l);
}
void main() {
  vec3 c = pick(vUv + uTexel * vec2(-1.0, -1.0)) + pick(vUv + uTexel * vec2(1.0, -1.0))
         + pick(vUv + uTexel * vec2(-1.0, 1.0)) + pick(vUv + uTexel * vec2(1.0, 1.0));
  gl_FragColor = vec4(min(c * 0.25, vec3(40.0)), 1.0);
}`;

const BLUR_FS = `
uniform sampler2D tSrc; uniform vec2 uDir;
varying vec2 vUv;
void main() {
  vec3 c = texture2D(tSrc, vUv).rgb * 0.2270270270;
  c += texture2D(tSrc, vUv + uDir * 1.3846153846).rgb * 0.3162162162;
  c += texture2D(tSrc, vUv - uDir * 1.3846153846).rgb * 0.3162162162;
  c += texture2D(tSrc, vUv + uDir * 3.2307692308).rgb * 0.0702702703;
  c += texture2D(tSrc, vUv - uDir * 3.2307692308).rgb * 0.0702702703;
  gl_FragColor = vec4(c, 1.0);
}`;

const GRADE_FS = `
uniform sampler2D tScene, tBloom1, tBloom2, tBloom3;
uniform vec2 uTexel;
uniform float uTime, uBloom, uGrain, uVignette, uContrast, uSaturation, uFringe, uDark, uSmooth, uHasBloom;
uniform vec3 uShadowTint, uHighTint;
varying vec2 vUv;
float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
#ifdef DOF
uniform sampler2D tBlur, tDepth;
uniform float uNear, uFar, uFocus, uAperture, uNearBlur;
float cocAt(vec2 uv) {
  float z = -(uNear * uFar) / ((uFar - uNear) * texture2D(tDepth, uv).x - uFar);
  float k = (z - uFocus) / z * uAperture;
  return clamp(k < 0.0 ? -k * uNearBlur : k, 0.0, 1.0);
}
// The sharp picture where it is in focus, the blurred one where it is not.
vec3 sceneAt(vec2 uv) {
  vec4 b = texture2D(tBlur, uv);
  return mix(texture2D(tScene, uv).rgb, b.rgb, smoothstep(0.02, 0.22, max(cocAt(uv), b.a * 0.85)));
}
#else
vec3 sceneAt(vec2 uv) { return texture2D(tScene, uv).rgb; }
#endif
void main() {
  vec2 uv = vUv, c = uv - 0.5;
  float edge = dot(c, c);
  vec2 fr = c * edge * 0.012 * uFringe;
  vec3 col = vec3(sceneAt(uv - fr).r, sceneAt(uv).g, sceneAt(uv + fr).b);
  if (uSmooth > 0.5) {
    vec3 n = sceneAt(uv + vec2(0.0, uTexel.y)), s = sceneAt(uv - vec2(0.0, uTexel.y));
    vec3 e = sceneAt(uv + vec2(uTexel.x, 0.0)), w = sceneAt(uv - vec2(uTexel.x, 0.0));
    vec4 L = vec4(dot(n, vec3(.3, .59, .11)), dot(s, vec3(.3, .59, .11)), dot(e, vec3(.3, .59, .11)), dot(w, vec3(.3, .59, .11)));
    float lo = min(min(L.x, L.y), min(L.z, L.w)), hi = max(max(L.x, L.y), max(L.z, L.w));
    float k = (hi - lo) / (hi + 0.06);
    col = mix(col, (n + s + e + w + col) * 0.2, smoothstep(0.18, 0.6, k) * 0.7);
  }
  if (uHasBloom > 0.5) {
    vec3 b = texture2D(tBloom1, uv).rgb * 0.5 + texture2D(tBloom2, uv).rgb * 0.8 + texture2D(tBloom3, uv).rgb * 1.1;
    col += b * uBloom * 0.35;
  }
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  vec3 g = clamp(gl_FragColor.rgb, 0.0, 1.0);
  float l = dot(g, vec3(.2126, .7152, .0722));
  // Split tone: shadows lean one way, highlights the other.
  g *= mix(uShadowTint, vec3(1.0), smoothstep(0.0, 0.35, l));
  g *= mix(vec3(1.0), uHighTint, smoothstep(0.25, 0.85, l));
  g = clamp(g, 0.0, 1.0);
  g = mix(g, g * g * (3.0 - 2.0 * g), uContrast);
  float l2 = dot(g, vec3(.2126, .7152, .0722));
  g = mix(vec3(l2), g, uSaturation);
  float v = smoothstep(1.05, 0.25, length(c * vec2(1.0, 0.8)));
  g *= mix(1.0 - 0.55 * uVignette, 1.0, v);
  g *= 1.0 - uDark;
  g += (hash(gl_FragCoord.xy + fract(uTime * 7.31) * 113.0) - 0.5) * 0.022 * uGrain * (1.0 - abs(l2 * 2.0 - 1.0) * 0.6);
  gl_FragColor.rgb = max(g, vec3(0.0));
  #include <colorspace_fragment>
}`;

// Half size: the picture (averaged 2×2) with how blurred each pixel should be in alpha.
const PRE_FS = `
uniform sampler2D tScene, tDepth; uniform float uNear, uFar, uFocus, uAperture, uNearBlur;
varying vec2 vUv;
void main() {
  float z = -(uNear * uFar) / ((uFar - uNear) * texture2D(tDepth, vUv).x - uFar);
  float k = (z - uFocus) / z * uAperture;
  gl_FragColor = vec4(texture2D(tScene, vUv).rgb, clamp(k < 0.0 ? -k * uNearBlur : k, 0.0, 1.0));
}`;

// Half size: 28 samples on a golden-angle spiral as wide as this pixel's blur; a sample counts for as much as it is
// blurred itself, so a sharp face does not bleed into the soft background behind it.
const DOF_FS = `
uniform sampler2D tSrc; uniform vec2 uTexel; uniform float uMaxR;
varying vec2 vUv;
float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
void main() {
  vec4 c = texture2D(tSrc, vUv);
  float cc = c.a, rot = ign(gl_FragCoord.xy) * 6.2832, ws = 1.0;
  vec3 acc = c.rgb;
  for (int i = 0; i < 28; i++) {
    float fi = float(i), r = sqrt((fi + 0.5) / 28.0), a = fi * 2.39996 + rot;
    vec4 s = texture2D(tSrc, vUv + vec2(cos(a), sin(a)) * r * cc * uMaxR * uTexel);
    float w = clamp(s.a / max(cc * r, 0.02), 0.03, 1.0) * (1.0 + dot(s.rgb, vec3(0.2)) * 0.6);
    acc += s.rgb * w; ws += w;
  }
  gl_FragColor = vec4(acc / ws, cc);
}`;

/** Widest blur, in pixels of a 1080-line picture. */
const MAX_BLUR = 16;

export class Post {
  readonly enabled: boolean;
  private renderer: THREE.WebGLRenderer;
  private sceneRT: THREE.WebGLRenderTarget | null = null;
  private bloomRT: THREE.WebGLRenderTarget[] = [];
  private tmpRT: THREE.WebGLRenderTarget[] = [];
  private quad: THREE.Mesh;
  private postScene = new THREE.Scene();
  private postCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private bright: THREE.ShaderMaterial;
  private blur: THREE.ShaderMaterial;
  private grade: THREE.ShaderMaterial;
  private size = new THREE.Vector2();
  private opts: { msaa: boolean; type: THREE.TextureDataType };
  // Depth of field: made the first time a look asks for it, never before.
  private deep = false;
  private preRT: THREE.WebGLRenderTarget | null = null;
  private dofRT: THREE.WebGLRenderTarget | null = null;
  private pre: THREE.ShaderMaterial | null = null;
  private dof: THREE.ShaderMaterial | null = null;
  private gradeDof: THREE.ShaderMaterial | null = null;
  private dofFrames = 0;
  scale = 1;
  bloomOn = true;
  /** The quality level allows depth of field. */
  dofOn = true;
  /** Why depth of field was dropped on this device (the picture goes on without it). */
  dofFailed: string | null = null;
  failed: string | null = null;
  private frames = 0;
  look: Look;

  constructor(renderer: THREE.WebGLRenderer, opts: { msaa: boolean }) {
    this.renderer = renderer;
    const caps = renderer.capabilities;
    const ext = renderer.extensions;
    const has = (n: string) => { try { return Boolean(ext.has(n)); } catch { return false; } };
    const half = caps.isWebGL2 ? has("EXT_color_buffer_float") || has("EXT_color_buffer_half_float") : false;
    this.enabled = caps.isWebGL2;
    const type = half ? THREE.HalfFloatType : THREE.UnsignedByteType;
    this.opts = { msaa: opts.msaa, type };
    this.look = {
      exposure: 1, bloom: 0.6, bloomThreshold: 1, grain: 0.6, vignette: 0.5, contrast: 0.3, saturation: 1, fringe: 0.4,
      shadowTint: new THREE.Color(1, 1, 1), highlightTint: new THREE.Color(1, 1, 1), dark: 0, focus: 4, aperture: 0, nearBlur: 0.6,
    };
    if (this.enabled) {
      this.sceneRT = new THREE.WebGLRenderTarget(2, 2, { type, samples: opts.msaa ? 4 : 0, depthBuffer: true });
      for (let i = 0; i < 3; i++) {
        this.bloomRT.push(new THREE.WebGLRenderTarget(2, 2, { type, depthBuffer: false }));
        this.tmpRT.push(new THREE.WebGLRenderTarget(2, 2, { type, depthBuffer: false }));
      }
    }
    this.bright = new THREE.ShaderMaterial({
      uniforms: { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() }, uThreshold: { value: 1 }, uExposure: { value: 1 } },
      vertexShader: QUAD_VS, fragmentShader: BRIGHT_FS, depthTest: false, depthWrite: false, toneMapped: false,
    });
    this.blur = new THREE.ShaderMaterial({
      uniforms: { tSrc: { value: null }, uDir: { value: new THREE.Vector2() } },
      vertexShader: QUAD_VS, fragmentShader: BLUR_FS, depthTest: false, depthWrite: false, toneMapped: false,
    });
    this.grade = this.makeGrade(false);
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.grade);
    this.quad.frustumCulled = false;
    this.postScene.add(this.quad);
  }

  private makeGrade(dof: boolean) {
    const uniforms: Record<string, THREE.IUniform> = {
      tScene: { value: null }, tBloom1: { value: null }, tBloom2: { value: null }, tBloom3: { value: null },
      uTexel: { value: new THREE.Vector2() }, uTime: { value: 0 }, uBloom: { value: 0.6 }, uGrain: { value: 0.6 },
      uVignette: { value: 0.5 }, uContrast: { value: 0.3 }, uSaturation: { value: 1 }, uFringe: { value: 0.4 },
      uDark: { value: 0 }, uSmooth: { value: this.opts.msaa ? 0 : 1 }, uHasBloom: { value: 1 },
      uShadowTint: { value: new THREE.Color(1, 1, 1) }, uHighTint: { value: new THREE.Color(1, 1, 1) },
    };
    if (dof) Object.assign(uniforms, { tBlur: { value: null }, tDepth: { value: null }, uNear: { value: 0.1 }, uFar: { value: 100 }, uFocus: { value: 4 }, uAperture: { value: 0 }, uNearBlur: { value: 0.6 } });
    return new THREE.ShaderMaterial({
      uniforms, defines: dof ? { DOF: "" } : {},
      vertexShader: QUAD_VS, fragmentShader: GRADE_FS, depthTest: false, depthWrite: false,
    });
  }

  private sceneTarget(depth: boolean) {
    const t = new THREE.WebGLRenderTarget(2, 2, { type: this.opts.type, samples: this.opts.msaa ? 4 : 0, depthBuffer: true });
    if (depth) { t.depthTexture = new THREE.DepthTexture(2, 2); t.depthTexture.type = THREE.UnsignedIntType; }
    return t;
  }

  /** The first frame that wants depth of field: the scene target keeps its depth from now on. */
  private makeDeep() {
    try {
      this.sceneRT?.dispose();
      this.sceneRT = this.sceneTarget(true);
      const half = { type: this.opts.type, depthBuffer: false };
      this.preRT = new THREE.WebGLRenderTarget(2, 2, half);
      this.dofRT = new THREE.WebGLRenderTarget(2, 2, half);
      this.pre = new THREE.ShaderMaterial({
        uniforms: { tScene: { value: null }, tDepth: { value: null }, uNear: { value: 0.1 }, uFar: { value: 100 }, uFocus: { value: 4 }, uAperture: { value: 0 }, uNearBlur: { value: 0.6 } },
        vertexShader: QUAD_VS, fragmentShader: PRE_FS, depthTest: false, depthWrite: false, toneMapped: false,
      });
      this.dof = new THREE.ShaderMaterial({
        uniforms: { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() }, uMaxR: { value: MAX_BLUR } },
        vertexShader: QUAD_VS, fragmentShader: DOF_FS, depthTest: false, depthWrite: false, toneMapped: false,
      });
      this.gradeDof = this.makeGrade(true);
      this.deep = true;
      this.dofFrames = 0;
    } catch (e) {
      this.dropDof("setup: " + ((e as Error)?.message || String(e)));
    }
  }

  /** Depth of field failed on this device: back to the plain scene target, the picture carries on without it. */
  private dropDof(why: string) {
    this.dofFailed = why;
    console.warn("[world] depth of field off:", why);
    if (!this.deep && this.sceneRT?.depthTexture == null) return;
    this.sceneRT?.dispose();
    this.sceneRT?.depthTexture?.dispose();
    this.sceneRT = this.sceneTarget(false);
    for (const t of [this.preRT, this.dofRT]) t?.dispose();
    for (const m of [this.pre, this.dof, this.gradeDof]) m?.dispose();
    this.preRT = this.dofRT = null;
    this.pre = this.dof = this.gradeDof = null;
    this.deep = false;
  }

  /** Depth of field will run this frame (a look or shot asks for it and the device and quality level allow it). */
  get dofLive() {
    return this.enabled && !this.failed && this.dofOn && !this.dofFailed && this.look.aperture > 0.001;
  }

  private pass(material: THREE.ShaderMaterial, target: THREE.WebGLRenderTarget | null) {
    this.quad.material = material;
    this.renderer.setRenderTarget(target);
    this.renderer.render(this.postScene, this.postCam);
  }

  render(scene: THREE.Scene, camera: THREE.Camera, time: number) {
    const r = this.renderer;
    r.toneMappingExposure = this.look.exposure;
    if (!this.enabled || this.failed || !this.sceneRT) { r.setRenderTarget(null); r.render(scene, camera); return; }
    const L = this.look;
    // Depth of field only when a look asks for it and the quality level allows it; otherwise nothing below changes.
    if (this.dofOn && !this.dofFailed && L.aperture > 0.001 && !this.deep) this.makeDeep();
    let dof = this.deep && this.dofOn && !this.dofFailed && L.aperture > 0.001;
    r.getDrawingBufferSize(this.size);
    const w = Math.max(2, Math.round(this.size.x * this.scale)), h = Math.max(2, Math.round(this.size.y * this.scale));
    if (this.sceneRT.width !== w || this.sceneRT.height !== h) {
      this.sceneRT.setSize(w, h);
      for (let i = 0; i < 3; i++) {
        const d = 2 << i;
        this.bloomRT[i].setSize(Math.max(2, w / d | 0), Math.max(2, h / d | 0));
        this.tmpRT[i].setSize(Math.max(2, w / d | 0), Math.max(2, h / d | 0));
      }
    }
    if (this.preRT && this.dofRT && (this.preRT.width !== Math.max(2, w >> 1) || this.preRT.height !== Math.max(2, h >> 1))) {
      this.preRT.setSize(Math.max(2, w >> 1), Math.max(2, h >> 1));
      this.dofRT.setSize(Math.max(2, w >> 1), Math.max(2, h >> 1));
    }
    r.setRenderTarget(this.sceneRT);
    this.frames++;
    const gl = r.getContext();
    if (this.frames === 4 || (dof && this.dofFrames === 0)) {
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
        if (dof) { this.dropDof("framebuffer"); r.setRenderTarget(null); r.render(scene, camera); return; }
        this.failed = "framebuffer"; r.setRenderTarget(null); r.render(scene, camera); return;
      }
    }
    // The first few frames with depth of field are checked for GL errors (a depth resolve the device refuses).
    const probe = dof && this.dofFrames < 3;
    if (probe) for (let i = 0; i < 8 && gl.getError() !== gl.NO_ERROR; i++) { /* clear older errors */ }
    r.render(scene, camera);
    if (dof && this.sceneRT.depthTexture && this.pre && this.dof && this.preRT && this.dofRT) {
      const cam = camera as THREE.PerspectiveCamera;
      const p = this.pre.uniforms;
      p.tScene.value = this.sceneRT.texture; p.tDepth.value = this.sceneRT.depthTexture;
      p.uNear.value = cam.near ?? 0.1; p.uFar.value = cam.far ?? 100;
      p.uFocus.value = Math.max(0.05, L.focus); p.uAperture.value = L.aperture; p.uNearBlur.value = L.nearBlur;
      this.pass(this.pre, this.preRT);
      const d = this.dof.uniforms;
      d.tSrc.value = this.preRT.texture; d.uTexel.value.set(1 / w, 1 / h); d.uMaxR.value = MAX_BLUR * h / 1080;
      this.pass(this.dof, this.dofRT);
      this.dofFrames++;
      if (probe && gl.getError() !== gl.NO_ERROR) { this.dropDof("gl-error"); dof = false; r.setRenderTarget(null); r.render(scene, camera); return; }
    } else dof = false;
    const bloom = this.bloomOn && L.bloom > 0.01;
    if (bloom) {
      // With depth of field the glow comes from the defocused picture, so a blurred lamp glows as a soft disc.
      let src: THREE.Texture = dof && this.dofRT ? this.dofRT.texture : this.sceneRT.texture;
      for (let i = 0; i < 3; i++) {
        const t = this.bloomRT[i], tmp = this.tmpRT[i];
        if (i === 0) {
          this.bright.uniforms.tSrc.value = src;
          this.bright.uniforms.uTexel.value.set(0.5 / w, 0.5 / h);
          this.bright.uniforms.uThreshold.value = L.bloomThreshold;
          this.bright.uniforms.uExposure.value = L.exposure;
          this.pass(this.bright, t);
        } else {
          this.blur.uniforms.tSrc.value = src;
          this.blur.uniforms.uDir.value.set(0, 0);
          this.pass(this.blur, t);
        }
        this.blur.uniforms.tSrc.value = t.texture;
        this.blur.uniforms.uDir.value.set(1 / t.width, 0);
        this.pass(this.blur, tmp);
        this.blur.uniforms.tSrc.value = tmp.texture;
        this.blur.uniforms.uDir.value.set(0, 1 / t.height);
        this.pass(this.blur, t);
        src = t.texture;
      }
    }
    const grade = dof && this.gradeDof ? this.gradeDof : this.grade;
    const u = grade.uniforms;
    if (grade === this.gradeDof && this.dofRT) {
      const cam = camera as THREE.PerspectiveCamera;
      u.tBlur.value = this.dofRT.texture; u.tDepth.value = this.sceneRT.depthTexture;
      u.uNear.value = cam.near ?? 0.1; u.uFar.value = cam.far ?? 100;
      u.uFocus.value = Math.max(0.05, L.focus); u.uAperture.value = L.aperture; u.uNearBlur.value = L.nearBlur;
    }
    u.tScene.value = this.sceneRT.texture;
    u.tBloom1.value = this.bloomRT[0].texture; u.tBloom2.value = this.bloomRT[1].texture; u.tBloom3.value = this.bloomRT[2].texture;
    u.uHasBloom.value = bloom ? 1 : 0;
    u.uTexel.value.set(1 / w, 1 / h);
    u.uTime.value = time;
    u.uBloom.value = L.bloom; u.uGrain.value = L.grain; u.uVignette.value = L.vignette; u.uContrast.value = L.contrast;
    u.uSaturation.value = L.saturation; u.uFringe.value = L.fringe; u.uDark.value = L.dark;
    u.uShadowTint.value.copy(L.shadowTint); u.uHighTint.value.copy(L.highlightTint);
    this.pass(grade, null);
    if (this.frames === 8 || this.frames === 60 || (dof && this.dofFrames === 6 && L.dark < 0.9)) this.checkBlack(scene, camera, dof);
  }

  /**
   * Some engines (seen in Safari) draw the graded picture black; fall back to a direct draw if so. A black picture
   * with depth of field on drops only the depth of field.
   */
  private checkBlack(scene: THREE.Scene, camera: THREE.Camera, dof = false) {
    const gl = this.renderer.getContext();
    const px = new Uint8Array(4);
    const black = () => {
      const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
      for (const [x, y] of [[0.5, 0.5], [0.25, 0.3], [0.75, 0.3], [0.25, 0.7], [0.75, 0.7], [0.5, 0.15], [0.5, 0.85]]) {
        gl.readPixels(Math.floor(x * (w - 1)), Math.floor(y * (h - 1)), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
        if (px[0] || px[1] || px[2]) return false;
      }
      return true;
    };
    try {
      if (!black()) return;
      if (dof) { this.dropDof("black-output"); this.renderer.setRenderTarget(null); this.renderer.render(scene, camera); return; }
      this.renderer.setRenderTarget(null);
      this.renderer.render(scene, camera);
      if (!black()) this.failed = "black-output";
    } catch { /* A probe never breaks a frame. */ }
  }

  dispose() {
    this.sceneRT?.depthTexture?.dispose();
    this.sceneRT?.dispose();
    for (const t of [...this.bloomRT, ...this.tmpRT, this.preRT, this.dofRT]) t?.dispose();
    for (const m of [this.pre, this.dof, this.gradeDof]) m?.dispose();
    this.bright.dispose(); this.blur.dispose(); this.grade.dispose();
    this.quad.geometry.dispose();
  }
}
