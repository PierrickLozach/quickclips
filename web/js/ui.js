/* Quickcli.ps - small interface pieces: notices, menus, dialogs. */
import { h, t } from "./util.js";

export function toast(msg, { err = false, action = null, label = "Undo", ms = 4200 } = {}) {
  const box = document.getElementById("toasts");
  const el = h("div.toast" + (err ? ".err" : ""), { role: err ? "alert" : "status" }, h("span", {}, msg));
  if (action) el.append(h("button", { onclick: () => { action(); el.remove(); } }, label));
  box.append(el);
  setTimeout(() => el.remove(), err ? Math.max(ms, 7000) : ms);
  return el;
}

let openMenu = null;
export function closeMenu() { if (openMenu) { openMenu.remove(); openMenu = null; } }
/** items: [{label, onclick, on, disabled} | "-" | {header}] shown under the anchor (or at x,y). */
export function menu(anchor, items, at = null) {
  closeMenu();
  const m = h("div.menu", { role: "menu" });
  for (const it of items) {
    if (it === "-") { m.append(h("hr")); continue; }
    if (it.header) { m.append(h("div.mh", {}, it.header)); continue; }
    const b = h("button" + (it.on ? ".on" : ""), { role: "menuitem", disabled: it.disabled, onclick: () => { closeMenu(); it.onclick && it.onclick(); } }, it.icon || "", h("span", it.noi18n ? { "data-noi18n": "" } : {}, it.label));
    m.append(b);
  }
  document.body.append(m);
  const r = at || anchor.getBoundingClientRect();
  const mw = m.offsetWidth, mh = m.offsetHeight;
  let x = at ? at.x : (document.dir === "rtl" ? r.right - mw : r.left), y = at ? at.y : r.bottom + 4;
  x = Math.max(6, Math.min(innerWidth - mw - 6, x));
  if (y + mh > innerHeight - 6) y = Math.max(6, (at ? at.y : r.top) - mh - 4);
  m.style.left = x + "px"; m.style.top = y + "px";
  openMenu = m;
  const first = m.querySelector("button:not([disabled])"); if (first) first.focus();
  m.addEventListener("keydown", (e) => {
    const bs = [...m.querySelectorAll("button:not([disabled])")], i = bs.indexOf(document.activeElement);
    if (e.key === "ArrowDown") { e.preventDefault(); bs[(i + 1) % bs.length].focus(); }
    if (e.key === "ArrowUp") { e.preventDefault(); bs[(i - 1 + bs.length) % bs.length].focus(); }
    if (e.key === "Escape") { closeMenu(); anchor && anchor.focus && anchor.focus(); }
  });
  return m;
}
addEventListener("pointerdown", (e) => { if (openMenu && !openMenu.contains(e.target)) closeMenu(); }, true);
addEventListener("resize", closeMenu);

/** A modal dialog. buttons: [{label, value, primary, danger}] -> Promise(value) (null when closed). */
export function dialog(title, body, buttons = [{ label: "OK", value: true, primary: true }], { wide = false, onOpen = null } = {}) {
  return new Promise((res) => {
    const d = h("dialog", { "aria-label": title });
    if (wide) d.style.width = "min(760px, calc(100vw - 24px))";
    const close = (v) => { d.close(); d.remove(); res(v); };
    d.append(h("div.dlg-h", {}, h("span", { style: { flex: 1 } }, title),
      h("button.ico", { "aria-label": "Close", title: "Close", onclick: () => close(null) }, svgX())));
    d.append(h("div.dlg-b", {}, body));
    if (buttons.length) d.append(h("div.dlg-f", {}, buttons.map((b) => h("button." + (b.primary ? "primary" : "btn") + (b.danger ? ".danger" : ""), { onclick: () => (b.onclick ? b.onclick(close) : close(b.value)), id: b.id }, b.label))));
    d.addEventListener("cancel", (e) => { e.preventDefault(); close(null); });
    document.body.append(d);
    d.showModal();
    d.close$ = close;
    if (onOpen) onOpen(d, close);
  });
}
export const confirmBox = (title, text, ok = "OK", danger = false) =>
  dialog(title, h("p", { style: { margin: 0 } }, text), [{ label: "Cancel", value: false }, { label: ok, value: true, primary: !danger, danger }]);

export function svgX() {
  const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  s.setAttribute("viewBox", "0 0 24 24");
  s.innerHTML = '<path d="M6 6l12 12M18 6 6 18"/>';
  return s;
}
/** An inline SVG icon from path data. */
export function icon(d, extra = "") {
  const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  s.setAttribute("viewBox", "0 0 24 24");
  s.innerHTML = `<path d="${d}"/>${extra}`;
  return s;
}
export const ICONS = {
  eye: "M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z", eyeOff: "M3 3l18 18M10.6 5.1A10 10 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-3.2 4.2M6.6 6.6C3.9 8.4 2 12 2 12s3.5 7 10 7a9.7 9.7 0 0 0 5.4-1.6",
  sound: "M11 5 6 9H3v6h3l5 4zM15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13", mute: "M11 5 6 9H3v6h3l5 4zM22 9l-6 6M16 9l6 6",
  lock: "M5 11h14v10H5zM8 11V7a4 4 0 0 1 8 0v4", unlock: "M5 11h14v10H5zM8 11V7a4 4 0 0 1 7.5-2",
  sparkle: "M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8zM19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8zM5 14l.6 1.4L7 16l-1.4.6L5 18l-.6-1.4L3 16l1.4-.6z",
  plus: "M12 5v14M5 12h14", trash: "M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3", diamond: "M12 3l9 9-9 9-9-9z",
  bowtie: "M3 6v12l9-6zM21 6v12l-9-6z", mic: "M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5 11a7 7 0 0 0 14 0M12 18v3",
  image: "M3 5h18v14H3zM3 16l5-5 4 4 3-3 6 6", film: "M3 5h18v14H3zM7 5v14M17 5v14M3 9h4M3 15h4M17 9h4M17 15h4", music: "M9 18V6l10-2v12M6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM16 19a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
};
