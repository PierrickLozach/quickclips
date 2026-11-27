# Putting Quickcli.ps online (free) and attaching a domain

The site is **only static files**: no Worker code, no database, no accounts, no cookies. It is
hosted on Cloudflare Workers' free plan, where static files are served free and without limit.

## Update the site

```sh
cd site
npm install             # the first time
npm run deploy          # builds the site (tools/build_site.py) and uploads it
```

The first time on a computer: `npx wrangler login` (a browser window opens: click **Allow**).
Address until a domain is attached: https://quickclips.pierrick35.workers.dev

## Attach a domain (for example quickcli.ps)

1. Buy the domain (Cloudflare Registrar when it sells the extension, else any registrar). A
   domain bought elsewhere: in Cloudflare **Add a domain** (free plan), then at the registrar
   replace the nameservers with the two Cloudflare gives, and wait until the zone is *Active*.
2. In `site/wrangler.jsonc`, add:
   ```jsonc
   "routes": [
     { "pattern": "quickcli.ps", "custom_domain": true },
     { "pattern": "www.quickcli.ps", "custom_domain": true }
   ],
   ```
3. In `site/site.json`, set `"url": "https://quickcli.ps"` (canonical links, hreflang, sitemap,
   social previews and structured data use it), and `publisher.email` (e.g. `contact@quickcli.ps`
   with Cloudflare Email Routing).
4. `npm run deploy`.
5. In the Cloudflare dashboard of the zone: **SSL/TLS › Edge Certificates › Always Use HTTPS: on**
   (http:// then answers a 301 to https://, so search engines never index an http copy), and a
   **Redirect Rule** from `www.quickcli.ps/*` to `https://quickcli.ps/${1}` (301), so that only one
   address is indexed.
6. Turn `workers_dev` to `false` in `wrangler.jsonc` once the domain works, so the workers.dev
   copy disappears (or keep it: every page's canonical link points to the domain).
7. Google Search Console: add the domain, submit `https://quickcli.ps/sitemap.xml`.

## Before going live

- `site/site.json`: `publisher.name` appears on the legal notice and terms; `publisher.email` is the
  contact on the terms, privacy, contact pages, structured data and security.txt.
- As a non-professional publisher, the legal notice gives only the host's details (French LCEN):
  make sure the host (your Cloudflare account) has your real name and postal address.
- `site/site.json` `"source"`: the public address of the source code (e.g. a GitHub repository),
  once published. While it is empty the footer's "Source code" link points to the licence served
  with the editor (the served files are the complete source, unminified).

## Languages

12 languages: en (default, at `/`), fr, es, pt, de, nl, it, pl, ar, he (right to left), zh, ja.
To add one: add it to `web/i18n/languages.json`, `web/i18n.js` (LANGS) and `site/site.json`
(`languages`), create `web/i18n/<l>.json`, `site/i18n/<l>.json` and `site/pages/<l>/`, then run
`python3 tools/check_i18n.py <l>`.

## Search engines

Every indexable page has its own title and description, a canonical link, hreflang links to its
other languages and x-default, Open Graph tags, and schema.org structured data (Organization,
WebSite, WebApplication and FAQPage on the home page; Article on guides; AboutPage, ContactPage,
CollectionPage, WebPage elsewhere; BreadcrumbList). The build stops on a duplicate title or a page
without structured data. robots.txt lets search engines in and keeps AI-training crawlers out
(content signals `search=yes, ai-train=no`). The language redirect for visitors never applies to
crawlers, so each language's pages are indexed as themselves.


## AI studio

- The editor calls AI providers directly from the browser (Google Gemini, OpenAI, Anthropic, fal.ai) with the user's own key, or through the **bridge** (`bridge/`, a Node.js program the user runs; downloadable from `/bridge/quickclips-bridge.zip`, built by `tools/build_site.py`). The site itself has no server code.
- The editor's Content-Security-Policy lists the providers' API hosts and `http://127.0.0.1:*` (`AI_CONNECT` in `tools/build_site.py`). A new provider called from the browser needs its host added there.
- The bridge accepts the origins in `~/.quickclips/bridge.json` (`origins`, default: this site and quickcli.ps). After a domain change, add it there or start the bridge with `--origin https://new-domain`.
- Tests: `node tests/pw/ai.pw.mjs all` (providers simulated, 3 browsers), `node tests/bridge.test.mjs`.
