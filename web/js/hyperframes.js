/* Quickcli.ps - HyperFrames projects (https://github.com/heygen-com/hyperframes).
 *
 * Export: the project as a HyperFrames composition, index.html + assets/, that `npx hyperframes
 * preview` opens and `npx hyperframes render` turns into an MP4: clips are HTML elements timed with
 * data-start / data-duration / data-track-index, media keep data-media-start, data-playback-rate,
 * data-volume, data-fade-in, data-fade-out; keyframes, in/out animations, word animations and
 * transitions become a paused GSAP timeline registered in window.__timelines. quickclips.json, in
 * the same ZIP, keeps the project exactly as it is here, to open it again in this editor.
 *
 * Import: a HyperFrames composition (index.html with its media, or a ZIP of the folder). Timed
 * <video>, <audio>, <img> and text elements become clips; their place and look are read from the
 * page's own CSS. Animations written in JavaScript are not run (they are listed as not imported). */
import { newProject, newClip, placeClip, newTrack, end, duration as projectDuration, mediaOf } from "./model.js";
import { ANIMS, TRANSITIONS } from "./frame.js";
import { cleanProject } from "./sanitize.js";
import { escapeHtml, GSAP_EASE, safeName, uid } from "./util.js";
import { makeZip, readZip } from "./zip.js";
import { families, SYSTEM } from "./fonts.js";

const GSAP = "https://cdn.jsdelivr.net/npm/gsap@3.15.0/dist/gsap.min.js";
// the exported page runs GSAP from the CDN only if it is exactly this file (Subresource Integrity, OWASP A08)
const GSAP_SRI = "sha384-XmJ9SoHtVOHoQUcKvFAzVXwdkKo1Ie3bhmSoIAkcdsHGaIrVJIkmozyq0FJeb/Ly";
const r3 = (n) => Math.round(n * 1000) / 1000;
const px = (n) => `${Math.round(n * 100) / 100}px`;

function baseSize(p, c, m) {
  if (c.type === "shape") return { w: c.w * p.width, h: c.h * p.height };
  if (!m || !m.width) return { w: p.width, h: p.height };
  const fit = c.fit || "contain";
  if (fit === "fill") return { w: p.width, h: p.height };
  const s = fit === "cover" ? Math.max(p.width / m.width, p.height / m.height) : fit === "none" ? 1 : Math.min(p.width / m.width, p.height / m.height);
  return { w: m.width * s, h: m.height * s };
}
function cssFilter(c) {
  const f = c.fx || {}, out = [];
  if (f.brightness) out.push(`brightness(${r3(1 + f.brightness * 0.5)})`);
  if (f.contrast) out.push(`contrast(${r3(1 + f.contrast)})`);
  if (f.saturation) out.push(`saturate(${r3(1 + f.saturation)})`);
  if (f.hue) out.push(`hue-rotate(${r3(f.hue)}deg)`);
  if (f.grayscale) out.push(`grayscale(${r3(f.grayscale)})`);
  if (f.sepia) out.push(`sepia(${r3(f.sepia)})`);
  if (f.invert) out.push(`invert(${r3(f.invert)})`);
  if (f.blur) out.push(`blur(${r3(f.blur)}px)`);
  return out.join(" ");
}
function textCss(c) {
  const fam = SYSTEM[c.font] ? SYSTEM[c.font] : `"${c.font}", system-ui, sans-serif`;
  const s = [`font-family:${fam}`, `font-size:${px(c.size)}`, `font-weight:${c.weight}`, `color:${c.color}`, `text-align:${c.align}`,
    `line-height:${c.lineHeight}`, `white-space:pre-wrap`];
  if (c.italic) s.push("font-style:italic");
  if (c.letterSpacing) s.push(`letter-spacing:${px(c.letterSpacing)}`);
  if (c.uppercase) s.push("text-transform:uppercase");
  if (c.stroke && c.stroke.width > 0) s.push(`-webkit-text-stroke:${px(c.stroke.width * 2)} ${c.stroke.color}`, "paint-order:stroke fill");
  if (c.shadow && c.shadow.opacity > 0 && (c.shadow.blur || c.shadow.x || c.shadow.y)) {
    const a = Math.round(c.shadow.opacity * 255).toString(16).padStart(2, "0");
    s.push(`text-shadow:${px(c.shadow.x)} ${px(c.shadow.y)} ${px(c.shadow.blur)} ${c.shadow.color}${a}`);
  }
  if (c.bg && c.bg.opacity > 0) {
    const a = Math.round(c.bg.opacity * 255).toString(16).padStart(2, "0");
    s.push(`background:${c.bg.color}${a}`, `padding:${px(c.bg.padding * c.size)}`, `border-radius:${px(c.bg.radius * c.size)}`);
  }
  return s.join(";");
}
const SHAPE_CLIP = {
  triangle: "polygon(50% 0, 100% 100%, 0 100%)",
  star: "polygon(50% 0,61.8% 35.4%,97.6% 34.5%,69% 57.1%,79.4% 90.5%,50% 70%,20.6% 90.5%,31% 57.1%,2.4% 34.5%,38.2% 35.4%)",
  arrow: "polygon(0 32%,62% 32%,62% 0,100% 50%,62% 100%,62% 68%,0 68%)",
};

/** The composition's HTML and the files it needs: {html, files: [{name, media}], fonts: [family]} */
export function toComposition(p0) {
  // written into HTML, CSS and a script: only safe values (a project may come from an imported file or the AI)
  const p = cleanProject(p0, { TRANSITIONS, ANIMS });
  const W = p.width, H = p.height, D = r3(Math.max(0.04, projectDuration(p)));
  const tracks = p.tracks;
  const els = [], tl = [], setup = [], fonts = new Set(), files = new Map(), notes = [];
  const z = (c) => tracks.length - tracks.findIndex((x) => x.id === c.track);
  const ti = (c) => tracks.findIndex((x) => x.id === c.track);
  const fileOf = (m) => {
    if (!files.has(m.id)) {
      const ext = (/\.[a-z0-9]{2,5}$/i.exec(m.name) || [""])[0].toLowerCase();
      let name = safeName(m.name.replace(/\.[^.]+$/, "")).replace(/[^\w.-]+/g, "-") + ext;
      while ([...files.values()].includes("assets/" + name)) name = name.replace(/(\.[^.]+)?$/, `-${files.size}$1`);
      files.set(m.id, "assets/" + name);
    }
    return files.get(m.id);
  };
  const timing = (c) => `data-start="${r3(c.start)}" data-duration="${r3(c.duration)}" data-track-index="${ti(c)}"`;
  for (const c of p.clips.slice().sort((a, b) => a.start - b.start || z(a) - z(b))) {
    const id = "qc-" + c.id;
    const tr = tracks.find((x) => x.id === c.track);
    if (c.type === "audio") {
      const m = mediaOf(p, c); if (!m) continue;
      els.push(`<audio id="${id}" src="${fileOf(m)}" ${timing(c)} data-media-start="${r3(c.in || 0)}"` +
        (c.speed !== 1 ? ` data-playback-rate="${r3(c.speed)}"` : "") + ` data-volume="${r3(c.muted || (tr && tr.muted) ? 0 : c.volume)}"` +
        (c.fadeIn ? ` data-fade-in="${r3(c.fadeIn)}"` : "") + (c.fadeOut ? ` data-fade-out="${r3(c.fadeOut)}"` : "") + `></audio>`);
      continue;
    }
    const m = mediaOf(p, c);
    const b = c.type === "text" || c.type === "captions" ? null : baseSize(p, c, m);
    // the place is CSS; the transform belongs to GSAP (HyperFrames' lint: no CSS transform under a GSAP tween)
    const style = [`left:${px(c.x * W)}`, `top:${px(c.y * H)}`, `z-index:${z(c)}`, `opacity:${r3(c.opacity)}`];
    const sels = c.type === "captions" ? (c.cues || []).map((q, i) => `#${id}-q${i}`) : ["#" + id];
    for (const sel of sels) setup.push(`tl.set(${JSON.stringify(sel)}, { xPercent: -50, yPercent: -50, rotation: ${r3(c.rotation)}, scale: ${r3(c.scale)}${c.flipH ? ", rotationY: 180" : ""}${c.flipV ? ", rotationX: 180" : ""} }, 0);`);
    if (b) style.push(`width:${px(b.w)}`, `height:${px(b.h)}`);
    const cr = c.crop || {};
    if (cr.l || cr.t || cr.r || cr.b) style.push(`clip-path:inset(${r3(cr.t * 100)}% ${r3(cr.r * 100)}% ${r3(cr.b * 100)}% ${r3(cr.l * 100)}%)`);
    if (c.radius) style.push(`border-radius:${px((c.radius * Math.min(b ? b.w : 0, b ? b.h : 0)) / 2)}`);
    const filter = cssFilter(c); if (filter) style.push(`filter:${filter}`);
    if (c.blend && c.blend !== "normal") style.push(`mix-blend-mode:${c.blend === "add" ? "plus-lighter" : c.blend}`);
    if (tr && tr.hidden) style.push("visibility:hidden");
    const fx = c.fx || {};
    if (fx.temperature || fx.tint || fx.vignette || fx.grain || (c.chroma && c.chroma.on)) notes.push(`${id}: warmth, tint, vignette, grain and chroma key have no HTML equivalent and are left out`);
    if (c.type === "video") {
      if (!m) continue;
      const audible = m.hasAudio && !c.muted && !(tr && tr.muted);
      style.push(`object-fit:${c.fit === "cover" ? "cover" : c.fit === "fill" ? "fill" : "contain"}`);
      els.push(`<video id="${id}" class="clip" src="${fileOf(m)}" ${timing(c)} data-media-start="${r3(c.in || 0)}"` +
        (c.speed !== 1 ? ` data-playback-rate="${r3(c.speed)}"` : "") +
        (audible ? ` data-has-audio="true" data-volume="${r3(c.volume)}"` + (c.fadeIn ? ` data-fade-in="${r3(c.fadeIn)}"` : "") + (c.fadeOut ? ` data-fade-out="${r3(c.fadeOut)}"` : "") : " muted") +
        ` playsinline style="${escapeHtml(style.join(";"))}"></video>`);
    } else if (c.type === "image") {
      if (!m) continue;
      style.push(`object-fit:${c.fit === "cover" ? "cover" : c.fit === "fill" ? "fill" : "contain"}`);
      els.push(`<img id="${id}" class="clip" src="${fileOf(m)}" alt="" ${timing(c)} style="${escapeHtml(style.join(";"))}">`);
    } else if (c.type === "shape") {
      const fill = c.fill2 ? `linear-gradient(${r3(c.angle || 0)}deg, ${c.fill}, ${c.fill2})` : c.fill;
      style.push(`background:${fill}`);
      if (c.shape === "ellipse") style.push("border-radius:50%");
      else if (SHAPE_CLIP[c.shape]) style.push(`clip-path:${SHAPE_CLIP[c.shape]}`);
      else if (c.corner) style.push(`border-radius:${px((c.corner * Math.min(b.w, b.h)) / 2)}`);
      if (c.strokeWidth) style.push(`outline:${px(c.strokeWidth)} solid ${c.strokeColor}`, `outline-offset:-${px(c.strokeWidth / 2)}`);
      els.push(`<div id="${id}" class="clip" ${timing(c)} style="${escapeHtml(style.join(";"))}"></div>`);
    } else {
      fonts.add(c.font);
      const maxW = c.boxWidth > 0 ? `max-width:${px(c.boxWidth * W)};width:max-content` : "width:max-content";
      const words = (txt, prefix) => txt.split(/(\s+)/).map((w, i) => (/^\s+$/.test(w) ? w : `<span class="w" id="${prefix}-${i}">${escapeHtml(w)}</span>`)).join("");
      if (c.type === "captions") {
        const cues = (c.cues || []).map((q, i) => {
          const qid = `${id}-q${i}`;
          const anim = c.textAnim !== "none";
          tl.push(...wordTweens(c, q, `#${qid}`, c.start + q.s));
          return `  <div id="${qid}" class="clip" data-start="${r3(c.start + q.s)}" data-duration="${r3(q.e - q.s)}" data-track-index="${ti(c)}" style="${escapeHtml(style.join(";") + ";" + maxW + ";" + textCss(c))}">${anim ? words(q.text, qid) : escapeHtml(q.text)}</div>`;
        });
        els.push(`<!-- captions (${escapeHtml(c.name || "captions")}) -->\n` + cues.join("\n"));
        continue;
      }
      const anim = c.textAnim && c.textAnim !== "none";
      els.push(`<div id="${id}" class="clip" ${timing(c)} style="${escapeHtml(style.join(";") + ";" + maxW + ";" + textCss(c))}">${anim ? words(c.text, id) : escapeHtml(c.text)}</div>`);
      if (anim) tl.push(...wordTweens(c, { s: 0, e: Math.max(0.3, Math.min(c.duration * 0.8, c.text.split(/\s+/).length * 0.35)), text: c.text }, `#${id}`, c.start));
    }
    tl.push(...clipTweens(p, c, "#" + id));
  }
  // transitions at cuts: the incoming clip fades (or wipes, or slides) in over the outgoing one
  for (const c of p.clips) {
    if (!c.tr || !c.tr.type || c.type === "audio") continue;
    const d = r3(c.tr.d), at = r3(Math.max(0, c.start - d / 2));
    const sel = c.type === "captions" ? `[id^="qc-${c.id}-q"]` : `#qc-${c.id}`;
    const t = c.tr.type;
    if (/^wipe-/.test(t)) {
      const from = { "wipe-left": "inset(0 0 0 100%)", "wipe-right": "inset(0 100% 0 0)", "wipe-up": "inset(100% 0 0 0)", "wipe-down": "inset(0 0 100% 0)" }[t];
      tl.push(`tl.fromTo(${JSON.stringify(sel)}, { clipPath: ${JSON.stringify(from)} }, { clipPath: "inset(0% 0% 0% 0%)", duration: ${d}, ease: "power2.inOut" }, ${at});`);
    } else if (/^(slide|push)-/.test(t)) {
      const dir = { left: [W, 0], right: [-W, 0], up: [0, H], down: [0, -H] }[t.split("-")[1]];
      tl.push(`tl.from(${JSON.stringify(sel)}, { x: ${dir[0]}, y: ${dir[1]}, duration: ${d}, ease: "power2.inOut", immediateRender: false }, ${at});`);
    } else tl.push(`tl.fromTo(${JSON.stringify(sel)}, { opacity: 0 }, { opacity: ${r3(c.opacity)}, duration: ${d}, ease: "power2.inOut", immediateRender: false }, ${at}); // ${String(t).replace(/[^\w-]/g, "")}`);
  }
  const fontFaces = [...fonts].filter((f) => !SYSTEM[f] && families().includes(f));
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=${W}, height=${H}" />
<!-- Made with Quickcli.ps, a video editor that runs in the browser. This is a HyperFrames composition:
     preview it with "npx hyperframes preview" and render it with "npx hyperframes render"
     (https://github.com/heygen-com/hyperframes). -->
<script src="${GSAP}" integrity="${GSAP_SRI}" crossorigin="anonymous"></script>
<style>
* { margin: 0; padding: 0; box-sizing: border-box; }
html, body { width: ${W}px; height: ${H}px; overflow: hidden; background: ${p.background}; }
#root { position: relative; width: ${W}px; height: ${H}px; overflow: hidden; isolation: isolate; background: ${p.background}; }
.clip { position: absolute; transform-origin: 50% 50%; }
${fontFaces.map((f) => `@font-face { font-family: "${f}"; src: url("assets/fonts/${f.replace(/\s+/g, "-")}-400.woff2") format("woff2"); font-weight: 400; }\n@font-face { font-family: "${f}"; src: url("assets/fonts/${f.replace(/\s+/g, "-")}-700.woff2") format("woff2"); font-weight: 700 900; }`).join("\n")}
</style>
</head>
<body>
<div id="root" data-composition-id="main" data-start="0" data-duration="${D}" data-width="${W}" data-height="${H}" data-fps="${p.fps}">
${els.join("\n")}
</div>
<script>
window.__timelines = window.__timelines || {};
const tl = gsap.timeline({ paused: true });
${setup.join("\n")}
${tl.join("\n")}
tl.set({}, {}, ${D});
window.__timelines["main"] = tl;
</script>
${notes.length ? `<!-- Not carried over:\n${notes.map((n) => "  - " + n).join("\n")}\n-->\n` : ""}</body>
</html>
`;
  return { html, files: [...files.entries()].map(([id, name]) => ({ name, media: id })), fonts: fontFaces };
}

/** GSAP for a clip's keyframes and in/out animations. */
function clipTweens(p, c, sel) {
  const out = [], S = JSON.stringify(sel), W = p.width, H = p.height;
  const map = { x: (v) => ["left", px(v * W)], y: (v) => ["top", px(v * H)], scale: (v) => ["scale", r3(v)], rotation: (v) => ["rotation", r3(v)], opacity: (v) => ["opacity", r3(v)], blur: (v) => ["filter", `blur(${r3(v)}px)`] };
  for (const [k, list] of Object.entries(c.kf || {})) {
    if (!map[k] || !list || !list.length) continue;
    const [prop, v0] = map[k](list[0].v);
    out.push(`tl.set(${S}, { ${prop}: ${JSON.stringify(v0)} }, ${r3(c.start)});`);
    for (let i = 1; i < list.length; i++) {
      const [, v] = map[k](list[i].v);
      out.push(`tl.to(${S}, { ${prop}: ${JSON.stringify(v)}, duration: ${r3(list[i].t - list[i - 1].t)}, ease: "${GSAP_EASE[list[i].e] || "none"}" }, ${r3(c.start + list[i - 1].t)});`);
    }
  }
  const anim = (a, isIn) => {
    if (!a || a.type === "none" || !ANIMS[a.type] || !ANIMS[a.type].f) return;
    const d = r3(Math.min(a.d, c.duration)), at = r3(isIn ? c.start : end(c) - d);
    const hidden = ANIMS[a.type].f(0, 0);
    const v = {};
    if (hidden.o !== undefined) v.opacity = r3(hidden.o * c.opacity);
    if (hidden.dx) v.x = Math.round(hidden.dx * W);
    if (hidden.dy) v.y = Math.round(hidden.dy * H);
    if (hidden.s !== undefined) v.scale = r3(hidden.s * c.scale);
    if (hidden.r) v.rotation = r3(c.rotation + hidden.r);
    if (hidden.blur) v.filter = `blur(${r3(hidden.blur)}px)`;
    if (hidden.crop) { const q = hidden.crop; v.clipPath = `inset(${(q.t || 0) * 100}% ${(q.r || 0) * 100}% ${(q.b || 0) * 100}% ${(q.l || 0) * 100}%)`; }
    const ease = a.type === "pop" ? "back.out(1.7)" : a.type === "bounce" ? "bounce.out" : isIn ? "power2.out" : "power2.in";
    if (isIn) out.push(`tl.from(${S}, { ${Object.entries(v).map(([k, x]) => `${k}: ${JSON.stringify(x)}`).join(", ")}, duration: ${d}, ease: "${ease}", immediateRender: false }, ${at});`);
    else out.push(`tl.to(${S}, { ${Object.entries(v).map(([k, x]) => `${k}: ${JSON.stringify(x)}`).join(", ")}, duration: ${d}, ease: "${ease}" }, ${at});`);
  };
  anim(c.animIn, true); anim(c.animOut, false);
  return out;
}

/** GSAP for word animations (typewriter, words, karaoke…) of a text or one caption. */
function wordTweens(c, q, sel, t0) {
  const a = c.textAnim, out = [];
  if (!a || a === "none") return out;
  const words = q.text.split(/\s+/).filter(Boolean);
  const total = words.reduce((x, w) => x + Math.max(1, w.length), 0) || 1;
  let at = q.s;
  const times = q.words && q.words.length === words.length ? q.words : words.map((w) => { const d = ((q.e - q.s) * Math.max(1, w.length)) / total; const r = { s: at, e: at + d }; at += d; return r; });
  const ws = JSON.stringify(sel + " .w");
  if (a === "words" || a === "pop-words" || a === "typewriter") {
    const from = a === "words" ? "{ opacity: 0, y: 20 }" : a === "pop-words" ? "{ opacity: 0, scale: 0.5 }" : "{ opacity: 0 }";
    out.push(`tl.from(${ws}, { ...${from}, duration: ${a === "typewriter" ? 0.01 : 0.25}, ease: "${a === "pop-words" ? "back.out(1.7)" : "power2.out"}", stagger: ${r3((q.e - q.s) / Math.max(1, words.length))}, immediateRender: false }, ${r3(t0 - q.s + times[0].s)});`);
  } else {
    const prop = a === "karaoke" ? `color: "${c.highlight}"` : `backgroundColor: "${c.highlight}", borderRadius: "0.18em"`;
    times.forEach((w, i) => {
      out.push(`tl.set(${JSON.stringify(`${sel} .w:nth-of-type(${i + 1})`)}, { ${prop} }, ${r3(t0 - q.s + w.s)});`);
      out.push(`tl.set(${JSON.stringify(`${sel} .w:nth-of-type(${i + 1})`)}, { ${a === "karaoke" ? `color: "${c.color}"` : `backgroundColor: "transparent"`} }, ${r3(t0 - q.s + w.e)});`);
    });
  }
  return out;
}

/** The ZIP to download: index.html, assets/, quickclips.json and a short README. */
export async function exportZip(p, pool) {
  const { html, files, fonts } = toComposition(p);
  const zip = [{ name: "index.html", data: html }];
  const saved = structuredClone(p);
  for (const f of files) {
    const e = pool.get(f.media);
    if (!e) throw new Error("A media file of this project is missing.");
    zip.push({ name: f.name, data: e.blob });
    const m = saved.media.find((x) => x.id === f.media);
    if (m) { m.file = f.name; delete m.peaks; }
  }
  for (const fam of fonts) {
    const slug = fam.toLowerCase().replace(/\s+/g, "-");
    for (const w of [400, 700]) {
      const r = await fetch(new URL(`../fonts/${slug}-latin-${w}.woff2`, import.meta.url)).catch(() => null);
      const r2 = r && r.ok ? r : await fetch(new URL(`../fonts/${slug}-latin-400.woff2`, import.meta.url)).catch(() => null);
      if (r2 && r2.ok) zip.push({ name: `assets/fonts/${fam.replace(/\s+/g, "-")}-${w}.woff2`, data: await r2.blob() });
    }
  }
  zip.push({ name: "quickclips.json", data: JSON.stringify(saved, null, 1) });
  zip.push({ name: "README.txt", data:
`${p.name}

This folder is a HyperFrames composition made with Quickcli.ps.

- To edit it again in Quickcli.ps, open this ZIP file (or quickclips.json) in the editor.
- To preview or render it with HyperFrames (Node.js 22 and FFmpeg needed):
    npx hyperframes preview
    npx hyperframes render
  More: https://github.com/heygen-com/hyperframes
` });
  return makeZip(zip);
}

/* ---------------------------------------------------------------- import */
/** files: File[] (a ZIP, or index.html with its media, or quickclips.json with its media).
 *  Returns {project, blobs: Map(mediaId -> Blob), skipped: [text]} */
export async function importFiles(files) {
  let entries = [];
  for (const f of files) {
    if (/\.zip$/i.test(f.name) || f.type === "application/zip") entries.push(...(await readZip(f)).map((x) => ({ name: x.name, blob: x.blob })));
    else entries.push({ name: f.webkitRelativePath || f.name, blob: f });
  }
  // a ZIP of a folder: paths relative to the folder holding index.html / quickclips.json
  const main = entries.find((e) => /(^|\/)quickclips\.json$/i.test(e.name)) || entries.find((e) => /(^|\/)index\.html?$/i.test(e.name)) || entries.find((e) => /\.html?$/i.test(e.name));
  if (!main) throw new Error("No project found: open a HyperFrames project (index.html and its media, or a ZIP of its folder).");
  const dir = main.name.includes("/") ? main.name.slice(0, main.name.lastIndexOf("/") + 1) : "";
  const find = (src) => {
    if (!src) return null;
    const clean = decodeURIComponent(src.replace(/^\.\//, "").split(/[?#]/)[0]);
    return entries.find((e) => e.name === dir + clean) || entries.find((e) => e.name.endsWith("/" + clean) || e.name === clean) ||
      entries.find((e) => e.name.split("/").pop() === clean.split("/").pop()) || null;
  };
  if (/quickclips\.json$/i.test(main.name)) {
    if (main.blob.size > 20 * 1024 * 1024) throw new Error("This project file is too large (20 MB at most).");
    const raw = JSON.parse(await main.blob.text());
    if (!raw || raw.format !== "quickclips") throw new Error("This file is not a Quickcli.ps project.");
    // a project made somewhere else: its values are checked before they are used (OWASP A08, ASI05)
    const p = cleanProject(raw, { TRANSITIONS, ANIMS });
    const blobs = new Map(), skipped = [];
    for (const m of p.media) {
      const e = find(m.file) || find(m.name);
      if (e) blobs.set(m.id, new File([e.blob], m.name, { type: m.mime || e.blob.type }));
      else skipped.push(`missing file: ${m.name}`);
    }
    p.id = uid("p");
    return { project: p, blobs, skipped };
  }
  return importComposition(await main.blob.text(), find);
}

function resolveStarts(els) {
  const byId = new Map(els.map((e) => [e.el.id, e]));
  const startOf = (e, seen = new Set()) => {
    if (e.start !== undefined) return e.start;
    const raw = (e.el.getAttribute("data-start") || "0").trim();
    if (/^-?[\d.]+$/.test(raw)) return (e.start = parseFloat(raw));
    const m = /^([\w-]+)\s*(?:([+-])\s*([\d.]+))?$/.exec(raw);
    const ref = m && byId.get(m[1]);
    if (!ref || seen.has(ref)) return (e.start = 0);
    seen.add(e);
    const base = startOf(ref, seen) + (ref.dur || 0);
    return (e.start = Math.max(0, base + (m[2] ? (m[2] === "-" ? -1 : 1) * parseFloat(m[3]) : 0)));
  };
  for (const e of els) startOf(e);
}

/** Read a HyperFrames composition's HTML; find(src) gives a file of the project. */
export async function importComposition(html, find) {
  // its CSS and scripts are taken out before parsing: the editor's security policy allows no inline
  // style or script, and only the CSS is used (through the CSSOM, which the policy allows)
  const css = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1]).join("\n");
  const scripts = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]).join("\n");
  html = html.replace(/<style[^>]*>[\s\S]*?<\/style>/gi, "").replace(/<script[^>]*>[\s\S]*?<\/script>/gi, "");
  const doc = new DOMParser().parseFromString(html, "text/html");
  const root = doc.querySelector("[data-composition-id]");
  if (!root) throw new Error("This page is not a HyperFrames composition (no data-composition-id).");
  const W = parseInt(root.getAttribute("data-width")) || 1920, H = parseInt(root.getAttribute("data-height")) || 1080;
  const p = newProject({ w: W, h: H }, (doc.title || "HyperFrames project").trim());
  p.fps = parseInt(root.getAttribute("data-fps")) || 30;
  const skipped = [];
  if (/gsap|__timelines|animate/i.test(scripts)) skipped.push("animations written in JavaScript (GSAP…): the clips are imported in their resting place");
  // lay the page out (its CSS, no scripts) in a hidden box to read where each element is and how it looks
  const host = document.createElement("div");
  host.style.cssText = `position:fixed;left:-${W + 100}px;top:0;width:${W}px;height:${H}px;overflow:hidden;visibility:hidden;pointer-events:none;contain:strict`;
  document.body.append(host);
  const shadow = host.attachShadow({ mode: "open" });
  try {
    const sheet = new CSSStyleSheet();
    // the page's html/body rules apply to a box of its own inside the shadow tree, never to the hidden host
    // (a :host rule with !important would win over the host's own style and could show it over the editor)
    sheet.replaceSync(css.replace(/@import[^;]+;/g, "").replace(/:host(-context)?(\([^)]*\))?/g, ".qc-page").replace(/\bhtml\b|\bbody\b/g, ".qc-page"));
    shadow.adoptedStyleSheets = [sheet];
  } catch (e) { skipped.push("the page's styles could not be read"); }
  const copy = root.cloneNode(true);
  // nothing that can act: scripts, frames, plug-ins, page refreshes, a base address, forms, SVG animation
  copy.querySelectorAll("script, link, iframe, frame, object, embed, meta, base, form, input, button, textarea, select, portal, animate, set, animateMotion, animateTransform, foreignObject").forEach((x) => x.remove());
  for (const el of copy.querySelectorAll("*")) for (const a of [...el.attributes]) if (/^(href|xlink:href|srcset|poster|action|formaction|background|ping)$/i.test(a.name)) el.removeAttribute(a.name);
  // inline styles through the CSSOM (allowed by the editor's security policy, unlike style="" in HTML)
  const styled = [];
  for (const el of [copy, ...copy.querySelectorAll("[style]")]) { if (el.hasAttribute("style")) { styled.push([el, el.getAttribute("style")]); el.removeAttribute("style"); } }
  for (const el of copy.querySelectorAll("[src]")) { el.setAttribute("data-qc-src", el.getAttribute("src")); el.removeAttribute("src"); }
  for (const el of copy.querySelectorAll("*")) for (const a of [...el.attributes]) if (/^on/i.test(a.name)) el.removeAttribute(a.name);
  const live = document.importNode(copy, true);
  const page = document.createElement("div");
  page.className = "qc-page";
  page.style.cssText = `position:relative;width:${W}px;height:${H}px;overflow:hidden`;
  page.append(live);
  shadow.append(page);
  // map copies to live nodes by order (the same tree)
  const flat = (n) => [n, ...n.querySelectorAll("*")];
  const lc = flat(copy), ll = flat(live);
  for (const [el, css] of styled) { const i = lc.indexOf(el); if (i >= 0) ll[i].style.cssText = css; }
  live.style.position = live.style.position || "relative"; live.style.width = W + "px"; live.style.height = H + "px";
  const rootBox = live.getBoundingClientRect();
  const timed = [...live.querySelectorAll("[data-start]")].filter((el) => !el.hasAttribute("data-composition-id"));
  for (const el of live.querySelectorAll("[data-composition-src]")) skipped.push(`nested composition "${el.getAttribute("data-composition-src")}"`);
  const items = timed.map((el, order) => ({ el, order, dur: parseFloat(el.getAttribute("data-duration")) || undefined }));
  const blobs = new Map();
  const { probe } = await import("./media.js");
  for (const it of items) {
    const el = it.el, tag = el.tagName.toLowerCase();
    if (tag === "video" || tag === "audio" || tag === "img") {
      const src = el.getAttribute("data-qc-src");
      const f = find(src);
      if (!f) { skipped.push(`missing file: ${src}`); it.skip = true; continue; }
      const file = new File([f.blob], f.name.split("/").pop(), { type: f.blob.type });
      try { it.info = await probe(file); it.file = file; } catch (e) { skipped.push(`${src}: ${e.message}`); it.skip = true; continue; }
      if (!it.dur) it.dur = tag === "img" ? 3 : Math.max(0.1, (it.info.duration - (parseFloat(el.getAttribute("data-media-start") || el.getAttribute("data-playback-start")) || 0)) / (parseFloat(el.getAttribute("data-playback-rate")) || 1));
    } else if (!it.dur) it.dur = 3;
  }
  resolveStarts(items);
  const trackFor = new Map();
  const cs = (el) => getComputedStyle(el);
  const known = families();
  const orderZ = (it) => { const z = parseInt(cs(it.el).zIndex); return (isNaN(z) ? 0 : z) * 10000 + it.order; };
  for (const it of items.slice().sort((a, b) => orderZ(a) - orderZ(b))) {
    if (it.skip) continue;
    const el = it.el, tag = el.tagName.toLowerCase(), s = cs(el);
    const box = el.getBoundingClientRect();
    const geo = { x: (box.left - rootBox.left + box.width / 2) / W, y: (box.top - rootBox.top + box.height / 2) / H };
    const ti = parseInt(el.getAttribute("data-track-index")) || 0;
    let c;
    if (tag === "video" || tag === "audio" || tag === "img") {
      const info = it.info;
      p.media.push(info); blobs.set(info.id, it.file);
      const type = tag === "img" ? "image" : info.type === "audio" || tag === "audio" ? "audio" : "video";
      c = newClip(type, { media: info.id, start: it.start, duration: it.dur, name: info.name });
      if (type === "video" || type === "audio") {
        c.in = parseFloat(el.getAttribute("data-media-start") || el.getAttribute("data-playback-start")) || 0;
        c.speed = parseFloat(el.getAttribute("data-playback-rate")) || 1;
        c.volume = el.hasAttribute("data-volume") ? parseFloat(el.getAttribute("data-volume")) : 1;
        c.fadeIn = parseFloat(el.getAttribute("data-fade-in")) || 0;
        c.fadeOut = parseFloat(el.getAttribute("data-fade-out")) || 0;
        if (type === "video") c.muted = el.hasAttribute("muted") && el.getAttribute("data-has-audio") !== "true";
      }
      if (type !== "audio") {
        const fit = s.objectFit === "cover" ? "cover" : s.objectFit === "fill" ? "fill" : "contain";
        c.fit = fit; Object.assign(c, geo);
        if (box.width > 0 && info.width) {
          const b = baseSize(p, c, info);
          const shown = fit === "fill" ? box.width : Math.min(box.width / (b.w || 1), box.height / (b.h || 1)) * b.w;
          c.scale = Math.max(0.01, Math.round((shown / (b.w || 1)) * 1000) / 1000);
        }
        c.opacity = parseFloat(s.opacity); if (!isFinite(c.opacity)) c.opacity = 1;
      }
    } else {
      // a text element: its own text (elements holding other timed elements are containers)
      if (el.querySelector("[data-start]") || !el.textContent.trim()) { if (!el.querySelector("[data-start]") && el.children.length) skipped.push(`#${el.id || tag}: no text or picture to import`); continue; }
      const inner = el.querySelector("h1,h2,h3,h4,p,span,div") && el.children.length === 1 ? el.firstElementChild : el;
      const ts = cs(inner);
      const fam = (ts.fontFamily || "").split(",").map((x) => x.trim().replace(/^["']|["']$/g, "")).find((x) => known.includes(x)) || "System";
      const color = rgbToHex(ts.color) || "#ffffff";
      c = newClip("text", { text: el.innerText.trim() || el.textContent.trim(), start: it.start, duration: it.dur, font: fam, weight: parseInt(ts.fontWeight) || 400,
        size: Math.round(parseFloat(ts.fontSize) || 48), color, align: ["left", "right", "center"].includes(ts.textAlign) ? ts.textAlign : "center",
        italic: ts.fontStyle === "italic", uppercase: ts.textTransform === "uppercase", ...geo, boxWidth: Math.min(1, Math.max(0.2, (box.width + 4) / W)) });
      const bg = rgbToHex(cs(el).backgroundColor, true);
      if (bg) { c.bg = { color: bg.hex, opacity: bg.a, padding: 0.2, radius: Math.min(1, (parseFloat(cs(el).borderRadius) || 0) / c.size) }; }
      c.opacity = parseFloat(s.opacity); if (!isFinite(c.opacity)) c.opacity = 1;
      c.name = el.id || "";
    }
    let tr = trackFor.get(ti + (c.type === "audio" ? "a" : "v"));
    placeClip(p, c, c.start, tr || null);
    if (!tr) trackFor.set(ti + (c.type === "audio" ? "a" : "v"), c.track);
  }
  host.remove();
  p.tracks = p.tracks.filter((t) => p.clips.some((c) => c.track === t.id));
  if (!p.tracks.some((t) => t.kind === "visual")) p.tracks.unshift(newTrack("visual", "Track 1"));
  p.tracks.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === "visual" ? -1 : 1));
  // HyperFrames draws later and higher z-index elements in front: so does our first track
  const vis = p.tracks.filter((t) => t.kind === "visual").reverse(), aud = p.tracks.filter((t) => t.kind === "audio");
  p.tracks = [...vis, ...aud];
  p.tracks.forEach((t, i) => (t.name = t.kind === "audio" ? `Audio ${aud.indexOf(t) + 1}` : `Track ${vis.length - vis.indexOf(t)}`));
  return { project: p, blobs, skipped };
}

function rgbToHex(css, withAlpha = false) {
  const m = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?/.exec(css || "");
  if (!m) return null;
  const hex = "#" + [m[1], m[2], m[3]].map((x) => Math.round(+x).toString(16).padStart(2, "0")).join("");
  const a = m[4] === undefined ? 1 : +m[4];
  if (withAlpha) return a > 0.01 ? { hex, a } : null;
  return hex;
}
