/* Quickcli.ps - GLSL (WebGL, GLSL ES 1.00).
 *
 * The 14 transitions from "domain-warp" to "light-leak" are HyperFrames' shader transitions, copied
 * from @hyperframes/shader-transitions (packages/shader-transitions/src/shaders/registry.ts and
 * common.ts, https://github.com/heygen-com/hyperframes), Copyright HeyGen, Apache License 2.0
 * (see NOTICE). Their bodies are unchanged; transition() below only wraps them so that a clip that
 * does not fill the frame (picture in picture) keeps its transparency. */

export const VERT_LAYER = `
attribute vec2 a_pos;
uniform mat3 u_m;
uniform vec4 u_uv;          // x0, y0, x1, y1 in the source texture
varying vec2 v_uv; varying vec2 v_local;
void main(){
  v_local = a_pos;
  v_uv = vec2(mix(u_uv.x, u_uv.z, a_pos.x), mix(u_uv.y, u_uv.w, a_pos.y));
  vec3 p = u_m * vec3(a_pos, 1.0);
  gl_Position = vec4(p.xy, 0.0, 1.0);
}`;

export const FRAG_LAYER = `
precision highp float;
varying vec2 v_uv; varying vec2 v_local;
uniform sampler2D u_tex;
uniform float u_opacity;
uniform vec2 u_size;                 // layer size in output pixels (rounded corners)
uniform float u_radius;              // corner radius in output pixels
uniform float u_bright, u_contrast, u_sat, u_hue, u_temp, u_tint, u_gray, u_sepia, u_invert, u_vignette, u_grain, u_seed;
uniform vec3 u_key; uniform float u_keyOn, u_keySim, u_keySmooth;
float rnd(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233)) + u_seed) * 43758.5453); }
vec3 hueRotate(vec3 c, float a){
  const mat3 toYIQ = mat3(0.299, 0.596, 0.211, 0.587, -0.274, -0.523, 0.114, -0.322, 0.312);
  const mat3 toRGB = mat3(1.0, 1.0, 1.0, 0.956, -0.272, -1.106, 0.621, -0.647, 1.703);
  vec3 yiq = toYIQ * c; float h = atan(yiq.z, yiq.y) + a; float ch = length(yiq.yz);
  return toRGB * vec3(yiq.x, ch * cos(h), ch * sin(h));
}
void main(){
  vec4 t = texture2D(u_tex, v_uv);
  float a = t.a;
  vec3 c = a > 0.0 ? t.rgb / a : vec3(0.0);
  if (u_keyOn > 0.5) {
    // chroma key: distance from the key colour in the CbCr plane
    float kb = 0.5 + (-0.168736 * u_key.r - 0.331264 * u_key.g + 0.5 * u_key.b);
    float kr = 0.5 + (0.5 * u_key.r - 0.418688 * u_key.g - 0.081312 * u_key.b);
    float cb = 0.5 + (-0.168736 * c.r - 0.331264 * c.g + 0.5 * c.b);
    float cr = 0.5 + (0.5 * c.r - 0.418688 * c.g - 0.081312 * c.b);
    float d = distance(vec2(cb, cr), vec2(kb, kr));
    float k = smoothstep(u_keySim * 0.5, u_keySim * 0.5 + u_keySmooth * 0.5 + 0.001, d);
    a *= k;
    // remove the key colour's spill on edges
    float luma = dot(c, vec3(0.299, 0.587, 0.114));
    c = mix(vec3(luma), c, k);
  }
  c += u_bright;
  c = (c - 0.5) * (1.0 + u_contrast) + 0.5;
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = mix(vec3(l), c, 1.0 + u_sat);
  if (u_hue != 0.0) c = hueRotate(c, u_hue);
  c.r += u_temp * 0.12; c.b -= u_temp * 0.12; c.g += u_tint * 0.1;
  l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = mix(c, vec3(l), u_gray);
  vec3 sep = vec3(dot(c, vec3(0.393, 0.769, 0.189)), dot(c, vec3(0.349, 0.686, 0.168)), dot(c, vec3(0.272, 0.534, 0.131)));
  c = mix(c, sep, u_sepia);
  c = mix(c, 1.0 - c, u_invert);
  if (u_vignette > 0.0) { float v = distance(v_local, vec2(0.5)); c *= 1.0 - u_vignette * smoothstep(0.3, 0.75, v); }
  if (u_grain > 0.0) c += (rnd(v_local * u_size) - 0.5) * u_grain * 0.35;
  c = clamp(c, 0.0, 1.0);
  if (u_radius > 0.0) {
    vec2 q = abs(v_local - 0.5) * u_size - (u_size * 0.5 - vec2(u_radius));
    float dist = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - u_radius;
    a *= clamp(0.5 - dist, 0.0, 1.0);
  }
  a *= u_opacity;
  gl_FragColor = vec4(c * a, a);
}`;

/** Separable gaussian blur (premultiplied colours). */
export const VERT_FULL = `attribute vec2 a_pos; varying vec2 v_uv; void main(){ v_uv = a_pos; gl_Position = vec4(a_pos * 2.0 - 1.0, 0.0, 1.0); }`;
export const FRAG_BLUR = `
precision highp float; varying vec2 v_uv; uniform sampler2D u_tex; uniform vec2 u_dir;
void main(){
  vec4 s = texture2D(u_tex, v_uv) * 0.1964825501511404;
  s += texture2D(u_tex, v_uv + u_dir * 1.411764705882353) * 0.2969069646728344;
  s += texture2D(u_tex, v_uv - u_dir * 1.411764705882353) * 0.2969069646728344;
  s += texture2D(u_tex, v_uv + u_dir * 3.2941176470588234) * 0.09447039785044732;
  s += texture2D(u_tex, v_uv - u_dir * 3.2941176470588234) * 0.09447039785044732;
  s += texture2D(u_tex, v_uv + u_dir * 5.176470588235294) * 0.010381362401148057;
  s += texture2D(u_tex, v_uv - u_dir * 5.176470588235294) * 0.010381362401148057;
  gl_FragColor = s;
}`;
export const FRAG_COPY = `precision highp float; varying vec2 v_uv; uniform sampler2D u_tex; void main(){ gl_FragColor = texture2D(u_tex, v_uv); }`;

/* ---------------------------------------------------------------- transitions */
// HyperFrames' vertex shader and uniform header (common.ts)
// HyperFrames' vertex shader flips v_uv.y because it samples canvases (top row first); ours samples
// frames the GPU rendered (bottom row first), so v_uv.y = 0 is the bottom of the frame here.
export const VERT_TR = "attribute vec2 a_pos; varying vec2 v_uv; void main(){" +
  "v_uv=a_pos*0.5+0.5; gl_Position=vec4(a_pos,0,1);}";
const H = "precision mediump float;" + "varying vec2 v_uv;" + "uniform sampler2D u_from, u_to;" + "uniform float u_progress;" +
  "uniform vec2 u_resolution;" + "uniform vec3 u_accent;" + "uniform vec3 u_accent_dark;" + "uniform vec3 u_accent_bright;\n";
const NQ = "float hash(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}" +
  "float vnoise(vec2 p){vec2 i=floor(p),f=fract(p);" + "f=f*f*f*(f*(f*6.-15.)+10.);" +
  "return mix(mix(hash(i),hash(i+vec2(1,0)),f.x)," + "mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x),f.y);}" +
  "float fbm(vec2 p){float v=0.,a=.5;" + "mat2 R=mat2(.8,.6,-.6,.8);" + "for(int i=0;i<5;i++){v+=a*vnoise(p);p=R*p*2.02;a*=.5;}return v;}";

// our own transitions (same uniforms as HyperFrames')
const A = "vec4 A=texture2D(u_from,v_uv),B=texture2D(u_to,v_uv);";
const OWN = {
  fade: H + "void main(){" + A + "gl_FragColor=mix(A,B,u_progress);}",
  "dip-black": H + "void main(){" + A + "vec4 K=vec4(0.,0.,0.,max(A.a,B.a));gl_FragColor=u_progress<.5?mix(A,K,u_progress*2.):mix(K,B,u_progress*2.-1.);}",
  "dip-white": H + "void main(){" + A + "float m=max(A.a,B.a);vec4 K=vec4(m,m,m,m);gl_FragColor=u_progress<.5?mix(A,K,u_progress*2.):mix(K,B,u_progress*2.-1.);}",
  "wipe-left": H + "void main(){" + A + "gl_FragColor=mix(A,B,smoothstep(1.-u_progress+.02,1.-u_progress-.02,1.-v_uv.x));}",
  "wipe-right": H + "void main(){" + A + "gl_FragColor=mix(A,B,smoothstep(u_progress+.02,u_progress-.02,v_uv.x));}",
  "wipe-up": H + "void main(){" + A + "gl_FragColor=mix(A,B,smoothstep(u_progress+.02,u_progress-.02,v_uv.y));}",
  "wipe-down": H + "void main(){" + A + "gl_FragColor=mix(A,B,smoothstep(u_progress+.02,u_progress-.02,1.-v_uv.y));}",
  "slide-left": H + "void main(){vec4 A=texture2D(u_from,v_uv);vec2 u=v_uv+vec2(1.-u_progress,0.);vec4 B=u.x<=1.?texture2D(u_to,u):vec4(0.);gl_FragColor=B+A*(1.-B.a);}",
  "slide-right": H + "void main(){vec4 A=texture2D(u_from,v_uv);vec2 u=v_uv-vec2(1.-u_progress,0.);vec4 B=u.x>=0.?texture2D(u_to,u):vec4(0.);gl_FragColor=B+A*(1.-B.a);}",
  "slide-up": H + "void main(){vec4 A=texture2D(u_from,v_uv);vec2 u=v_uv+vec2(0.,1.-u_progress);vec4 B=u.y<=1.?texture2D(u_to,u):vec4(0.);gl_FragColor=B+A*(1.-B.a);}",
  "slide-down": H + "void main(){vec4 A=texture2D(u_from,v_uv);vec2 u=v_uv-vec2(0.,1.-u_progress);vec4 B=u.y>=0.?texture2D(u_to,u):vec4(0.);gl_FragColor=B+A*(1.-B.a);}",
  "push-left": H + "void main(){float x=v_uv.x+u_progress;gl_FragColor=x<1.?texture2D(u_from,vec2(x,v_uv.y)):texture2D(u_to,vec2(x-1.,v_uv.y));}",
  "push-right": H + "void main(){float x=v_uv.x-u_progress;gl_FragColor=x>=0.?texture2D(u_from,vec2(x,v_uv.y)):texture2D(u_to,vec2(x+1.,v_uv.y));}",
  "zoom-in": H + "void main(){vec2 c=v_uv-.5;vec4 A=texture2D(u_from,.5+c/(1.+u_progress));vec4 B=texture2D(u_to,.5+c*(1.4-.4*u_progress));gl_FragColor=mix(A,B,smoothstep(.2,.8,u_progress));}",
  "zoom-out": H + "void main(){vec2 c=v_uv-.5;vec2 ua=.5+c*(1.+u_progress);vec4 A=(ua.x>=0.&&ua.x<=1.&&ua.y>=0.&&ua.y<=1.)?texture2D(u_from,ua):vec4(0.);vec4 B=texture2D(u_to,.5+c/(1.4-.4*u_progress));gl_FragColor=mix(A,B,smoothstep(.2,.8,u_progress));}",
  circle: H + "void main(){" + A + "vec2 uv=(v_uv-.5)*vec2(u_resolution.x/u_resolution.y,1.);float r=u_progress*length(vec2(u_resolution.x/u_resolution.y,1.))*.5+.001;gl_FragColor=mix(A,B,smoothstep(r+.01,r-.01,length(uv)));}",
  clock: H + "void main(){" + A + "vec2 d=v_uv-.5;float an=fract(atan(d.x,d.y)/6.2831853+1.);gl_FragColor=mix(A,B,smoothstep(u_progress+.005,u_progress-.005,an));}",
  blinds: H + "void main(){" + A + "gl_FragColor=mix(A,B,step(fract(v_uv.y*10.),u_progress));}",
  pixelate: H + "void main(){float s=1.-abs(u_progress*2.-1.);float n=max(1.,s*60.);vec2 cells=u_resolution/(n*4.);vec2 uv=s>.02?(floor(v_uv*cells)+.5)/cells:v_uv;gl_FragColor=mix(texture2D(u_from,uv),texture2D(u_to,uv),step(.5,u_progress));}",
  blur: H + "void main(){float r=sin(u_progress*3.14159)*.012;vec4 a=vec4(0.),b=vec4(0.);for(int i=-4;i<=4;i++){for(int j=-4;j<=4;j++){vec2 o=vec2(float(i),float(j))*r;a+=texture2D(u_from,v_uv+o);b+=texture2D(u_to,v_uv+o);}}gl_FragColor=mix(a,b,u_progress)/81.;}",
};

// HyperFrames' shaders, unchanged (registry.ts)
const HF = {
  "domain-warp": H + NQ + "void main(){" + "vec2 q=vec2(fbm(v_uv*3.),fbm(v_uv*3.+vec2(5.2,1.3)));" + "vec2 r=vec2(fbm(v_uv*3.+q*4.+vec2(1.7,9.2)),fbm(v_uv*3.+q*4.+vec2(8.3,2.8)));" + "float n=fbm(v_uv*3.+r*2.);" + "vec2 warpDir=(q-.5)*.4;" + "vec4 A=texture2D(u_from,clamp(v_uv+warpDir*u_progress,0.,1.));" + "vec4 B=texture2D(u_to,clamp(v_uv-warpDir*(1.-u_progress),0.,1.));" + "float e=smoothstep(u_progress-.08,u_progress+.08,n);" + "float ed=abs(n-u_progress);" + "float em=smoothstep(.1,0.,ed)*(1.-step(1.,u_progress));" + "vec3 ec=mix(u_accent_dark,u_accent_bright,smoothstep(0.,.1,ed));" + "gl_FragColor=vec4(mix(B,A,e).rgb+ec*em*2.,1.);}",
  "ridged-burn": H + NQ + "float ridged(vec2 p){float v=0.,a=.5;mat2 R=mat2(.8,.6,-.6,.8);" + "for(int i=0;i<5;i++){v+=a*abs(vnoise(p)*2.-1.);p=R*p*2.02;a*=.5;}return v;}" + "void main(){vec4 A=texture2D(u_from,v_uv),B=texture2D(u_to,v_uv);" + "float n=ridged(v_uv*4.);" + "float e=smoothstep(u_progress-.04,u_progress+.04,n);" + "float heat=smoothstep(.12,0.,abs(n-u_progress))*(1.-step(1.,u_progress));" + "vec3 burn=mix(u_accent_dark,u_accent,smoothstep(0.,.25,heat));" + "burn=mix(burn,u_accent_bright,smoothstep(.25,.5,heat));" + "burn=mix(burn,vec3(1),smoothstep(.5,1.,heat));" + "float sparks=step(.92,vnoise(v_uv*80.))*heat*3.;" + "gl_FragColor=vec4(mix(B,A,e).rgb+burn*heat*3.5+u_accent_bright*sparks,1.);}",
  "whip-pan": H + "void main(){" + "float fromOff=u_progress*1.5;vec3 fromC=vec3(0.);" + "for(int i=0;i<10;i++){float f=float(i)/10.;" + "vec2 fuv=vec2(v_uv.x+fromOff+u_progress*.08*f,v_uv.y);" + "fromC+=texture2D(u_from,clamp(fuv,0.,1.)).rgb;}fromC/=10.;" + "float toOff=(1.-u_progress)*1.5;vec3 toC=vec3(0.);" + "for(int i=0;i<10;i++){float f=float(i)/10.;" + "vec2 tuv=vec2(v_uv.x-toOff-(1.-u_progress)*.08*f,v_uv.y);" + "toC+=texture2D(u_to,clamp(tuv,0.,1.)).rgb;}toC/=10.;" + "gl_FragColor=vec4(mix(fromC,toC,u_progress),1.);}",
  "sdf-iris": H + "void main(){vec4 A=texture2D(u_from,v_uv),B=texture2D(u_to,v_uv);" + "vec2 uv=(v_uv-.5)*vec2(u_resolution.x/u_resolution.y,1.);" + "float d=length(uv);float radius=u_progress*1.2;float fw=.003;" + "float edge=smoothstep(radius+fw,radius-fw,d);" + "float ring1=exp(-abs(d-radius)*25.);" + "float ring2=exp(-abs(d-radius+.04)*20.)*.5;" + "float ring3=exp(-abs(d-radius+.08)*15.)*.25;" + "float glow=(ring1+ring2+ring3)*u_progress*(1.-u_progress)*4.;" + "gl_FragColor=vec4(mix(A,B,edge).rgb+u_accent_bright*glow*.6,1.);}",
  "ripple-waves": H + "void main(){vec2 uv=v_uv-.5;float dist=length(uv);vec2 dir=normalize(uv+.001);" + "float fromAmp=u_progress*.04;" + "float fw1=exp(sin(dist*25.-u_progress*12.)-1.);" + "float fw2=exp(sin(dist*50.-u_progress*18.)-1.)*.5;" + "vec2 fromUv=clamp(v_uv+dir*(fw1+fw2)*fromAmp,0.,1.);" + "float toAmp=(1.-u_progress)*.04;" + "float tw1=exp(sin(dist*25.+u_progress*12.)-1.);" + "float tw2=exp(sin(dist*50.+u_progress*18.)-1.)*.5;" + "vec2 toUv=clamp(v_uv-dir*(tw1+tw2)*toAmp,0.,1.);" + "vec4 A=texture2D(u_from,fromUv);vec4 B=texture2D(u_to,toUv);" + "float peak=fw1*u_progress;vec3 tint=u_accent_bright*peak*.1;" + "gl_FragColor=vec4(mix(A.rgb+tint,B.rgb,u_progress),1.);}",
  "gravitational-lens": H + "void main(){vec4 B=texture2D(u_to,v_uv);" + "vec2 uv=v_uv-.5;float dist=length(uv);float pull=u_progress*2.;" + "float warpStr=pull*.3/(dist+.1);" + "vec2 warped=clamp(v_uv-uv*warpStr,0.,1.);" + "vec4 A=texture2D(u_from,warped);" + "float horizon=smoothstep(0.,.3,dist/(1.-u_progress*.85+.001));" + "float shift=pull*.02/(dist+.2);" + "float r=texture2D(u_from,clamp(v_uv-uv*(warpStr+shift),0.,1.)).r;" + "float b=texture2D(u_from,clamp(v_uv-uv*(warpStr-shift),0.,1.)).b;" + "float horizonStrength=smoothstep(0.,.3,u_progress);" + "vec3 lensed=vec3(r,A.g,b)*mix(1.,horizon,horizonStrength);" + "gl_FragColor=vec4(mix(lensed,B.rgb,smoothstep(.3,.9,u_progress)),1.);}",
  "cinematic-zoom": H + "void main(){vec2 d=v_uv-vec2(.5);" + "float fromS=u_progress*.08;float toS=(1.-u_progress)*.06;" + "float fr=0.,fg=0.,fb=0.;" + "for(int i=0;i<12;i++){float f=float(i)/12.;" + "fr+=texture2D(u_from,v_uv-d*(fromS*1.06)*f).r;" + "fg+=texture2D(u_from,v_uv-d*fromS*f).g;" + "fb+=texture2D(u_from,v_uv-d*(fromS*.94)*f).b;}" + "vec3 fromBl=vec3(fr,fg,fb)/12.;" + "float tr=0.,tg=0.,tb=0.;" + "for(int i=0;i<12;i++){float f=float(i)/12.;" + "tr+=texture2D(u_to,v_uv+d*(toS*1.06)*f).r;" + "tg+=texture2D(u_to,v_uv+d*toS*f).g;" + "tb+=texture2D(u_to,v_uv+d*(toS*.94)*f).b;}" + "vec3 toBl=vec3(tr,tg,tb)/12.;" + "gl_FragColor=vec4(mix(fromBl,toBl,u_progress),1.);}",
  "chromatic-split": H + "void main(){vec2 c=v_uv-.5;" + "float fromShift=u_progress*.06;" + "float fr=texture2D(u_from,clamp(v_uv+c*fromShift,0.,1.)).r;" + "float fg=texture2D(u_from,v_uv).g;" + "float fb=texture2D(u_from,clamp(v_uv-c*fromShift,0.,1.)).b;" + "vec3 fromSplit=vec3(fr,fg,fb);" + "float toShift=(1.-u_progress)*.06;" + "float tr=texture2D(u_to,clamp(v_uv-c*toShift,0.,1.)).r;" + "float tg=texture2D(u_to,v_uv).g;" + "float tb=texture2D(u_to,clamp(v_uv+c*toShift,0.,1.)).b;" + "vec3 toSplit=vec3(tr,tg,tb);" + "gl_FragColor=vec4(mix(fromSplit,toSplit,u_progress),1.);}",
  glitch: H + "float rand(vec2 co){return fract(sin(dot(co,vec2(12.9898,78.233)))*43758.5453);}" + "void main(){float inten=u_progress*(1.-u_progress)*4.;" + "float lineY=floor(v_uv.y*60.)/60.;" + "float lineDisp=(rand(vec2(lineY,floor(u_progress*17.)))-.5)*.18*inten;" + "vec2 block=floor(v_uv*vec2(12.,8.));" + "float br=rand(block+vec2(floor(u_progress*11.)));" + "float ba=step(.83,br)*inten;" + "vec2 bd=(vec2(rand(block*2.1),rand(block*3.7))-.5)*.35*ba;" + "vec2 uv=clamp(v_uv+vec2(lineDisp,0.)+bd,0.,1.);" + "float shift=inten*.035;" + "float r=texture2D(u_from,uv+vec2(shift,0.)).r;" + "float g=texture2D(u_from,uv).g;" + "float b=texture2D(u_from,uv-vec2(shift,0.)).b;" + "vec3 col=vec3(r,g,b);" + "col-=step(.5,fract(v_uv.y*u_resolution.y*.5))*.05*inten;" + "col*=1.+(rand(vec2(floor(u_progress*23.)))-.5)*.3*inten;" + "float levels=mix(256.,8.,inten*.5);" + "col=floor(col*levels)/levels;" + "gl_FragColor=mix(vec4(col,1.),texture2D(u_to,v_uv),u_progress);}",
  "swirl-vortex": H + NQ + "void main(){vec2 uv=v_uv-.5;float dist=length(uv);" + "float warp=fbm(v_uv*4.)*.5;" + "float fromAng=u_progress*(1.-dist)*10.+warp*u_progress*3.;" + "float fs=sin(fromAng),fc=cos(fromAng);" + "vec2 fromUv=clamp(vec2(uv.x*fc-uv.y*fs,uv.x*fs+uv.y*fc)+.5,0.,1.);" + "float toAng=-(1.-u_progress)*(1.-dist)*10.-warp*(1.-u_progress)*3.;" + "float ts=sin(toAng),tc=cos(toAng);" + "vec2 toUv=clamp(vec2(uv.x*tc-uv.y*ts,uv.x*ts+uv.y*tc)+.5,0.,1.);" + "vec4 A=texture2D(u_from,fromUv);vec4 B=texture2D(u_to,toUv);" + "gl_FragColor=mix(A,B,u_progress);}",
  "thermal-distortion": H + NQ + "void main(){float heat=u_progress*1.5;" + "float yFade=smoothstep(1.,0.,v_uv.y);" + "float shimmer=sin(v_uv.y*40.+fbm(v_uv*6.)*8.)*fbm(v_uv*3.+vec2(0.,u_progress*2.));" + "float dispX=shimmer*heat*.03*yFade;" + "vec2 fromUv=clamp(v_uv+vec2(dispX,0.),0.,1.);" + "vec4 A=texture2D(u_from,fromUv);" + "float invShimmer=sin(v_uv.y*40.+fbm(v_uv*6.+3.)*8.)*fbm(v_uv*3.+vec2(3.,u_progress*2.));" + "float dispX2=invShimmer*(1.-u_progress)*.03*yFade;" + "vec2 toUv=clamp(v_uv+vec2(dispX2,0.),0.,1.);" + "vec4 B=texture2D(u_to,toUv);" + "float haze=heat*yFade*.15*(1.-u_progress);" + "gl_FragColor=vec4(mix(A.rgb,B.rgb,u_progress)+u_accent_bright*haze,1.);}",
  "flash-through-white": H + "void main(){vec4 A=texture2D(u_from,v_uv),B=texture2D(u_to,v_uv);" + "float toWhite=smoothstep(0.,.45,u_progress);" + "vec3 fromC=mix(A.rgb,vec3(1.),toWhite);" + "float fromWhite=1.-smoothstep(.5,1.,u_progress);" + "vec3 toC=mix(B.rgb,vec3(1.),fromWhite);" + "gl_FragColor=vec4(mix(fromC,toC,smoothstep(.35,.65,u_progress)),1.);}",
  "cross-warp-morph": H + NQ + "void main(){vec2 disp=vec2(fbm(v_uv*3.),fbm(v_uv*3.+vec2(7.3,3.7)))-.5;" + "vec2 fromUv=clamp(v_uv+disp*u_progress*.5,0.,1.);" + "vec2 toUv=clamp(v_uv-disp*(1.-u_progress)*.5,0.,1.);" + "vec4 A=texture2D(u_from,fromUv);vec4 B=texture2D(u_to,toUv);" + "float n=fbm(v_uv*4.+vec2(3.1,1.7));" + "float blend=smoothstep(.4,.6,n+u_progress*1.2-.6);" + "gl_FragColor=mix(A,B,blend);}",
  "light-leak": H + "vec3 aces(vec3 x){return clamp((x*(2.51*x+.03))/(x*(2.43*x+.59)+.14),0.,1.);}" + "void main(){vec4 A=texture2D(u_from,v_uv),B=texture2D(u_to,v_uv);" + "vec2 lp=vec2(1.3,-.2);float dist=length(v_uv-lp);" + "float leak=clamp(exp(-dist*1.8)*u_progress*4.,0.,1.);" + "vec3 warmColor=mix(u_accent,u_accent_bright,dist*.7);" + "float flare=exp(-abs(v_uv.y-(-.2+v_uv.x*.3))*15.)*leak*.3;" + "vec3 overexposed=A.rgb+warmColor*leak*3.+u_accent_bright*flare;" + "overexposed=aces(overexposed);" + "gl_FragColor=vec4(mix(overexposed,B.rgb,smoothstep(.15,.85,u_progress)),1.);}",
};
export const HF_SHADERS = Object.keys(HF);

/** The fragment shader of a transition. Its result keeps the clips' transparency: where neither
 *  clip covers the frame (a picture in picture) nothing is drawn. */
export function transition(name) {
  if (OWN[name]) return OWN[name];
  const src = HF[name] || OWN.fade;
  if (src === OWN.fade) return src;
  // HyperFrames' shaders are written for full-frame scenes and always write an opaque colour
  const body = src.replace(/gl_FragColor/g, "qc_out").replace("void main(){", "vec4 qc_out; void qc_main(){");
  return body + "\nvoid main(){ qc_main(); float qa=max(texture2D(u_from,v_uv).a,texture2D(u_to,v_uv).a);" +
    " gl_FragColor=vec4(clamp(qc_out.rgb,0.,1.)*qa,qa); }";
}
