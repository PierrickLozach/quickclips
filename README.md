# Quickcli.ps — a video editor that runs in the browser

Free video editor with a timeline: cut, trim and arrange clips on several tracks, titles and
animated captions, transitions (including HeyGen's HyperFrames shader transitions), colour and
effects, green screen, keyframes, sound mixing and voice-over, export to MP4, WebM, MOV, GIF or
sound alone, up to 4K. Everything runs in the visitor's browser (WebCodecs + WebGL): videos are
never uploaded. Projects are saved as **HyperFrames** compositions, and HyperFrames compositions
can be opened.

The website around it (home page, guides, legal pages, 12 languages, SEO, security headers) is
built the same way as Quicktou.ch's.

## What is where

| Path | What |
| --- | --- |
| `web/` | the editor, served at `/app/` — plain ES modules, no build step |
| `web/js/model.js` | the project: tracks, clips, keyframes, undo |
| `web/js/frame.js` | what a frame shows at time t (animations, transitions), layer geometry |
| `web/js/gl.js`, `web/js/shaders.js` | WebGL compositor; transitions (14 from HyperFrames, Apache 2.0) |
| `web/js/media.js` | probing, frame-accurate video decoding, audio reading, thumbnails, waveforms (Mediabunny) |
| `web/js/audio.js` | the 48 kHz mix (preview and export share it) |
| `web/js/text.js`, `web/js/fonts.js` | titles, captions (karaoke, highlight, pop…), shapes; bundled OFL fonts |
| `web/js/export.js` | MP4/WebM/MOV/GIF/WAV/M4A export, streamed to disk where the browser allows |
| `web/js/hyperframes.js`, `web/js/zip.js` | HyperFrames export (index.html + GSAP timeline + assets) and import |
| `web/js/app.js`, `timeline.js`, `stage.js`, `inspector.js`, `panels.js`, `ui.js`, `state.js` | the interface |
| `web/i18n.js`, `web/i18n/<lang>.json` | interface translations (same module as Quicktou.ch); `strings.json` = the English reference |
| `web/vendor/`, `web/fonts/` | Mediabunny, its AAC encoder, gifenc, fonts — downloaded by `tools/vendor.py`, locked by SHA-256 |
| `site/pages/<lang>/` | website pages; `site/i18n/<lang>.json` header/footer words; `site/site.json` name, address, publisher |
| `site/wrangler.jsonc` | Cloudflare Workers (static assets only, free plan) |
| `tools/` | `build_site.py`, `check_i18n.py`, `extract_strings.py`, `vendor.py`, `serve.py` |
| `tests/` | browser tests (Playwright: Chrome, Firefox, WebKit), fixtures, HyperFrames render check |

## Run it locally

```sh
python3 tools/serve.py 8790          # editor at http://127.0.0.1:8790/web/index.html
cd site && npm install && npm run dev  # the built site with its real headers at http://127.0.0.1:8787
```

## Tests

```sh
sh tests/run-all.sh                  # builds the site, starts wrangler dev and a dev server, runs everything
```

It runs: the engine page (decoding, seeking, transitions, effects, chroma key, text, mix) and the
export page (MP4, WebM, MOV, GIF, WAV, M4A read back frame by frame) in the 3 browsers; the
editor end to end (import, split, undo, drag, trim, title, keyframe, transition, freeze frame,
playback, MP4 export checked with ffprobe, HyperFrames ZIP saved and reopened, reload recovery)
under the production security policy; HyperFrames import; the website (SEO tags, structured data,
sitemap, headers, language redirects, right-to-left, editor translated in every language, no
request to another site); and the translations (`tools/check_i18n.py`).

`sh tests/hyperframes-render.sh /tmp/qc-e2e-chrome.zip` also checks a saved project with
HyperFrames' own tools (`npx hyperframes lint` must find nothing, `npx hyperframes render` must
make a video of the right length). It needs Node 22+, FFmpeg and the network.

## Deploy

See [site/DEPLOY.md](site/DEPLOY.md). In short: `cd site && npm run deploy`.

## Translations

The interface is written in English. After changing texts: `python3 tools/extract_strings.py`
(updates `web/i18n/strings.json`), translate the new texts in every `web/i18n/<lang>.json`, then
`python3 tools/check_i18n.py` must pass. Pages: `site/pages/en/` is the reference; guides exist in
English and French only (`langs: en, fr` in their header).

## Licence

GNU AGPL v3, or a commercial licence from the author. Third-party works and their licences:
[NOTICE](NOTICE).
