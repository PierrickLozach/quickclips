/* Quickcli.ps - the editor's shared state: the open project, the selection, the playhead, undo,
 * and the events the panels listen to:
 *   "project" (src)  something in the project changed     "select"  the selection changed
 *   "time" (t)       the playhead moved                    "media"   the media library changed */
import { Emitter, clamp } from "./util.js";
import { History, duration, clipById } from "./model.js";

export const S = {
  p: null, pool: null, sel: new Set(), t: 0, playing: false, loop: false, snap: true, pps: 60,
  inPt: null, outPt: null, ev: new Emitter(), dirty: false,
  requestRender: () => {}, renderer: null, scrubbing: false, missing: new Set(),
  scrubStart: () => {}, scrubEnd: () => {}, onScrub: null,
};
export const ev = S.ev;

S.history = new History(() => S.p, (json) => replaceProject(json), (kind) => { touch("history"); ev.emit("history", kind); });

/** Swap the project's content (undo, redo, open) keeping the same object. */
export function replaceProject(json) {
  for (const k of Object.keys(S.p)) delete S.p[k];
  Object.assign(S.p, json);
  for (const id of [...S.sel]) if (!clipById(S.p, id)) S.sel.delete(id);
  ev.emit("select");
}
/** Something changed (already applied): redraw everything that shows the project. */
export function touch(src = "") {
  S.dirty = true;
  if (S.p) S.p.modified = Date.now();
  ev.emit("project", src);
  S.requestRender();
}
/** Apply fn as one undoable step. */
export function change(label, fn, src = "") {
  const r = S.history.run(label, fn);
  touch(src);
  return r;
}
export const begin = () => S.history.begin();
export const end = (label) => S.history.end(label);

export const selected = () => [...S.sel].map((id) => clipById(S.p, id)).filter(Boolean);
export const first = () => selected()[0] || null;
export function select(ids, { add = false, toggle = false } = {}) {
  if (!add && !toggle) S.sel.clear();
  for (const id of [].concat(ids || [])) {
    if (toggle && S.sel.has(id)) S.sel.delete(id);
    else S.sel.add(id);
  }
  ev.emit("select");
  S.requestRender();
}
export function seek(t, src = "") {
  const D = duration(S.p);
  const fps = S.p.fps;
  t = clamp(Math.round(t * fps) / fps, 0, Math.max(0, D));
  if (S.playing && S.onSeekWhilePlaying) return S.onSeekWhilePlaying(t);
  S.t = t;
  ev.emit("time", t, src);
  if (S.scrubbing && S.onScrub) S.onScrub(t); else S.requestRender();
}
export const frame = () => 1 / S.p.fps;
