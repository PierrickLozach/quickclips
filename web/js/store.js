/* Quickcli.ps - projects and their media kept in this browser (IndexedDB), so that work survives a
 * reload. Nothing is sent anywhere. */
const DB = "quickclips", VER = 2;
let dbp = null;
function db() {
  if (!dbp) dbp = new Promise((res, rej) => {
    const r = indexedDB.open(DB, VER);
    r.onupgradeneeded = () => {
      const d = r.result;
      if (!d.objectStoreNames.contains("projects")) d.createObjectStore("projects", { keyPath: "id" });
      if (!d.objectStoreNames.contains("media")) d.createObjectStore("media", { keyPath: "id" });
      // AI studio: generation jobs (prompt, inputs, the provider's job id, state)
      if (!d.objectStoreNames.contains("jobs")) { const j = d.createObjectStore("jobs", { keyPath: "id" }); j.createIndex("project", "projectId"); }
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return dbp;
}
async function tx(store, mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction(store, mode);
    const s = t.objectStore(store);
    let out;
    Promise.resolve(fn(s)).then((v) => { out = v; });
    t.oncomplete = () => res(out);
    t.onerror = () => rej(t.error || new Error("The browser's storage refused this."));
    t.onabort = () => rej(t.error || new Error("The browser's storage refused this."));
  });
}
const req = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

export async function saveProject(p, thumb = null) {
  const rec = { id: p.id, name: p.name, modified: p.modified, width: p.width, height: p.height,
    duration: p.clips.reduce((d, c) => Math.max(d, c.start + c.duration), 0), json: JSON.stringify(p) };
  if (thumb) rec.thumb = thumb;
  else { const old = await tx("projects", "readonly", (s) => req(s.get(p.id))); if (old && old.thumb) rec.thumb = old.thumb; }
  await tx("projects", "readwrite", (s) => { s.put(rec); });
}
export async function listProjects() {
  const all = await tx("projects", "readonly", (s) => req(s.getAll()));
  return all.map(({ json, ...r }) => r).sort((a, b) => b.modified - a.modified);
}
export async function loadProject(id) {
  const r = await tx("projects", "readonly", (s) => req(s.get(id)));
  return r ? JSON.parse(r.json) : null;
}
/** Remove a project and the media no other project uses. */
export async function deleteProject(id) {
  const p = await loadProject(id);
  await tx("projects", "readwrite", (s) => { s.delete(id); });
  try { for (const j of await jobsOf(id)) await deleteJob(j.id); } catch (e) {}
  if (!p) return;
  const others = await tx("projects", "readonly", (s) => req(s.getAll()));
  const used = new Set(others.flatMap((o) => JSON.parse(o.json).media.map((m) => m.id)));
  await tx("media", "readwrite", (s) => { for (const m of p.media) if (!used.has(m.id)) s.delete(m.id); });
}
/** Keep a media file. Some browsers (Safari in a private window) cannot keep files in their
 *  database: then its bytes are kept instead, up to 1 GB. */
export async function putMedia(id, blob, peaks = null) {
  try { await tx("media", "readwrite", (s) => { s.put({ id, blob, peaks }); }); return; }
  catch (e) { if (blob.size > 1e9) throw e; }
  const buf = await blob.arrayBuffer();
  await tx("media", "readwrite", (s) => { s.put({ id, buf, type: blob.type, name: blob.name || "", peaks }); });
}
export async function getMedia(id) {
  const r = await tx("media", "readonly", (s) => req(s.get(id)));
  if (r && !r.blob && r.buf) r.blob = new File([r.buf], r.name || "media", { type: r.type || "" });
  return r;
}
export const setPeaks = async (id, peaks) => {
  const r = await tx("media", "readonly", (s) => req(s.get(id)));
  if (r) await tx("media", "readwrite", (s) => { s.put({ ...r, peaks }); }).catch(() => {});
};
/** The film strip of a media file (version 2: keyframe pictures). */
export const setThumbs = async (id, thumbs) => {
  const r = await tx("media", "readonly", (s) => req(s.get(id)));
  if (r) await tx("media", "readwrite", (s) => { s.put({ ...r, thumbs, thumbsV: 2 }); }).catch(() => {});
};
/* AI jobs */
export const putJob = (job) => tx("jobs", "readwrite", (s) => { s.put(job); });
export const getJob = (id) => tx("jobs", "readonly", (s) => req(s.get(id)));
export const jobsOf = (projectId) => tx("jobs", "readonly", (s) => req(s.index("project").getAll(projectId)));
export const deleteJob = (id) => tx("jobs", "readwrite", (s) => { s.delete(id); });
export const deleteMedia = (id) => tx("media", "readwrite", (s) => { s.delete(id); });
/** Media not used by any project (left by deleted clips). */
export async function collect() {
  const projects = await tx("projects", "readonly", (s) => req(s.getAll()));
  const used = new Set(projects.flatMap((o) => JSON.parse(o.json).media.map((m) => m.id)));
  const keys = await tx("media", "readonly", (s) => req(s.getAllKeys()));
  await tx("media", "readwrite", (s) => { for (const k of keys) if (!used.has(k)) s.delete(k); });
}
export async function space() {
  try { const e = await navigator.storage.estimate(); return { used: e.usage || 0, quota: e.quota || 0 }; } catch (e) { return null; }
}
export async function persist() { try { if (navigator.storage && navigator.storage.persist) return await navigator.storage.persist(); } catch (e) {} return false; }
