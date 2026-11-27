/* Quickcli.ps - website pages: language switcher, footer year. No cookies, no accounts, no tracking. */
const $ = (s, el = document) => el.querySelector(s);
const KEY = "qclp.lang";
const sel = $("#langSwitch");
if (sel) {
  let chosen = null;
  try { chosen = localStorage.getItem(KEY); } catch (e) {}
  if (!chosen) sel.value = "auto";                       // following the browser
  sel.addEventListener("change", () => {
    if (sel.value === "auto") {                           // back to the browser's language
      try { localStorage.removeItem(KEY); } catch (e) {}
      location.reload();
      return;
    }
    try { localStorage.setItem(KEY, sel.value); } catch (e) {}
    location.href = sel.selectedOptions[0].dataset.href + location.hash;
  });
}
// a demonstration video plays by itself, muted; it stays still for people who asked for less motion
const promo = $("video.promo");
if (promo && matchMedia("(prefers-reduced-motion: reduce)").matches) { promo.autoplay = false; promo.pause(); }
const y = $("#year"); if (y) y.textContent = new Date().getFullYear();
