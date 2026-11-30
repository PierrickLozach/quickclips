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
6. Keep `workers_dev` on: old links to the workers.dev address keep working, and that address is
   never indexed (`X-Robots-Tag: noindex` on its host only, written by `tools/build_site.py`), so
   Google only ever sees the domain.
7. Google Search Console: add a **Domain** property for `quickcli.ps` (DNS check, Cloudflare can add the
   record), then submit `https://quickcli.ps/sitemap.xml`. That is all: no "Validate fix" to run.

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

- The editor calls AI providers straight from the browser with the user's own keys (Amazon Bedrock, Polly and STS with requests signed in the page: `web/js/ai/aws.js`; Google Gemini, OpenAI, Anthropic, Luma, fal.ai).
- **The relay** (`site/worker.js`, route `/api/relay`, the only Worker code) forwards what refuses web pages: Runway and Replicate (with the user's key, passed through), their result files, and the S3 requests that set up the video bucket `quickclips-<account>-<region>` (already signed in the browser: the secret key never reaches it). It answers only the editor's pages and only these hosts; it keeps and logs nothing. Free plan: 100,000 requests a day, 100 MB per request.
- The editor's Content-Security-Policy lists the providers' hosts (`AI_CONNECT` in `tools/build_site.py`). A new provider called from the browser needs its host there; one that refuses web pages needs it in the relay (`site/worker.js`).
- After a domain change, add it to `SITES` in `site/worker.js` and `SITE_ORIGINS` in `web/js/ai/aws.js` (the S3 bucket's CORS rule).
- Tests: `node tests/pw/ai.pw.mjs all` (providers simulated, 3 browsers), `node tests/relay.test.mjs` (with `wrangler dev`), `node tests/aws-sign.test.mjs` (SigV4; real AWS calls when AWS keys are in the environment), `node tests/pw/aws-live.pw.mjs` (real Bedrock from a browser, free calls only).

## Search Console: what to expect, what to avoid

Learned on Quicktou.ch (Search Console, 11/2026):

- **Page with redirect** lists `http://quickcli.ps/`, `https://www.quickcli.ps/` and any old path: normal, they
  are meant to redirect. Never press "Validate fix" for this reason: it fails as long as one of
  them still redirects, which they always will.
- Never send a search engine to another page by script (the visitor language redirect skips
  crawlers in `site/pages/assets/lang.js`: keep it that way), or every language page is filed
  as "Page with redirect".
- Never rename or remove an indexed page. If one must move, add a line `/old /new 301` to `site/_redirects`
  (relative paths only; the build copies it into `public/`) and keep it.
- Pages with `noindex: true` (terms, legal, cookies) stay out of the sitemap; the build does it.
- "Discovered/Crawled – currently not indexed" are Google's own pace on a new site: nothing to fix.
  URL inspection › Request indexing (about 10 a day) speeds up the important pages.

