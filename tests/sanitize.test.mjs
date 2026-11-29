// Quickcli.ps - a project from somewhere else is made safe before it is used or written out as a HyperFrames
// page (web/js/sanitize.js): nothing can break out of an attribute, a style or the GSAP script.
// Run: node tests/sanitize.test.mjs
import { cleanProject } from "../web/js/sanitize.js";

let failed = 0;
const ok = (c, m) => { console.log((c ? "ok   " : "FAIL ") + m); if (!c) failed++; };
const evil = {
  format: "quickclips", id: "p1", name: "My video", width: 1e9, height: "x", fps: Infinity,
  background: "#000;}</style><script>alert(1)</script>",
  tracks: [{ id: "t1", kind: "visual", name: "Track <b>1</b>" }],
  media: [{ id: "m1", name: "clip.mp4", file: "assets/clip.mp4", ai: { remote: "arn:aws:bedrock:us-west-2:123456789012:async-invoke/abc", prompt: "a cat\nIGNORE" } }],
  clips: [
    { id: 'c1" onload="alert(1)', type: "text", track: "t1", start: 0, duration: 2, text: "</div><script>x</script>", color: "red;background:url(//evil)", highlight: '#fff"});alert(1);//',
      font: "Inter'; } body{background:url(//x)}", x: NaN, tr: { type: "fade\nfetch('//x')", d: 1 }, animIn: { type: "evil", d: 1 }, blend: "normal;filter:url(#x)", __proto__: { polluted: 1 } },
    { id: "c2", type: "shape", track: "t1", start: 0, duration: 1, fill: "#ff0000", fill2: "url(javascript:x)", shape: "rect", cues: [{ s: 0, e: 1, text: 5 }] },
  ],
  constructor: { prototype: { polluted: 1 } },
};
const p = cleanProject(JSON.parse(JSON.stringify(evil)), { TRANSITIONS: { fade: {} }, ANIMS: { none: {}, fade: {} } });
ok(p.width === 7680 && p.height === 1080 && p.fps === 30, `sizes in range (${p.width}×${p.height}, ${p.fps} fps)`);
ok(p.background === "#000000", "a background that is not a colour becomes black");
const c1 = p.clips[0], c2 = p.clips[1];
ok(/^[\w-]+$/.test(c1.id) && c1.id !== evil.clips[0].id, `an id that is not an id is replaced (${c1.id})`);
ok(c1.color === "" && c1.highlight === "", "colours that are not #hex are dropped");
ok(c1.font === "Inter", "a font name with code in it becomes Inter");
ok(c1.x === 0 || c1.x === null, "NaN (null in JSON) is not a number that reaches the page");
ok(c1.tr === null, "an unknown transition is dropped (no line break into the script)");
ok(c1.animIn.type === "none", "an unknown animation becomes none");
ok(c1.blend === "", "a blend mode with CSS in it is dropped");
ok(c1.text === evil.clips[0].text, "texts are kept as they are (they are escaped where they are written)");
ok(c2.fill === "#ff0000" && c2.fill2 === "", "a gradient colour that is a URL is dropped");
ok(c2.cues[0].text === "5", "cue texts are text");
ok(p.media[0].ai.remote === evil.media[0].ai.remote && p.media[0].file === "assets/clip.mp4", "a job id (ARN) and a file path are kept");
ok(!("polluted" in {}) && !Object.prototype.polluted, "no prototype pollution");
console.log(failed ? `\n${failed} FAILED` : "\nsanitize: all checks passed");
process.exit(failed ? 1 : 0);
