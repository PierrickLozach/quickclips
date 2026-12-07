"""Build the deployable website in site/public from:
  web/                   the editor                          -> public/app/
  site/pages/<lang>/     one folder of pages per language    -> public/ (default language), public/<lang>/
  site/i18n/<lang>.json  the words of the header and footer
  site/site.json         name, address, publisher, host, languages
The same build as Quicktou.ch's site: canonical and hreflang links, structured data (JSON-LD) on
every page, sitemap, robots.txt (search yes, AI training no), security headers and Content
Security Policy, security.txt. It stops on a duplicate title, a page without structured data, or a
vendored file that differs from tools/vendor.lock.json.
Add a language: see site/DEPLOY.md ("Languages"); python3 tools/check_i18n.py checks a translation.
Usage: python3 tools/build_site.py [--url https://your-domain.com] [--langs en,fr]"""
import datetime, hashlib, html, json, pathlib, re, shutil, subprocess, sys
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))

ROOT = pathlib.Path(__file__).resolve().parent.parent
# Amazon: only the Bedrock, Polly and STS hosts of the regions the editor offers (web/js/ai/aws.js REGIONS), never
# "*.amazonaws.com", which would also let a script send data to anyone's S3 bucket or API (OWASP A02). The video
# bucket (S3) is reached through the relay, which only reaches the editor's own quickclips-… buckets.
def _aws_hosts():
    src = (ROOT / "web" / "js" / "ai" / "aws.js").read_text(encoding="utf-8")
    block = src[src.index("export const REGIONS"):]
    block = block[:block.index("];")]
    regions = re.findall(r'\["([a-z]{2}(?:-[a-z]+)+-\d)"', block)
    if len(regions) < 10:
        raise SystemExit("build: the AWS regions could not be read from web/js/ai/aws.js")
    return " ".join(f"https://{svc}.{r}.amazonaws.com" for r in regions for svc in ("bedrock", "bedrock-runtime", "polly", "sts"))
AI_HOSTS = (" https://generativelanguage.googleapis.com https://api.openai.com https://api.anthropic.com "
            "https://agents.lumalabs.ai https://queue.fal.run https://rest.fal.ai https://*.fal.media")
def _csp_meta():
    return "connect-src 'self' data: blob: " + _aws_hosts() + AI_HOSTS
WEB, SITE = ROOT / "web", ROOT / "site"
PUB, PAGES, I18N = SITE / "public", SITE / "pages", SITE / "i18n"

cfg = json.loads((SITE / "site.json").read_text())
if "--url" in sys.argv: cfg["url"] = sys.argv[sys.argv.index("--url") + 1]
cfg["url"] = cfg["url"].rstrip("/")
LANGS = cfg.get("languages", ["en"])
if "--langs" in sys.argv: LANGS = [x for x in sys.argv[sys.argv.index("--langs") + 1].split(",") if x]     # a quick local build
_ed = [x["code"] for x in json.loads((WEB / "i18n" / "languages.json").read_text())]
assert set(LANGS) <= set(_ed), f"languages in site.json missing from web/i18n/languages.json: {set(LANGS) - set(_ed)}"
DEFAULT = cfg.get("default_language", LANGS[0])
T = {l: json.loads((I18N / f"{l}.json").read_text()) for l in LANGS}
root_of = lambda l: "/" if l == DEFAULT else f"/{l}/"
url_of = lambda l, slug: root_of(l) + ("" if slug == "index" else slug)
SOURCE = cfg.get("source", "")

def date_in(l, d=None):
    d, t = d or datetime.date.today(), T[l]
    s = d.strftime(t.get("date_format", "%Y-%m-%d"))
    if t.get("months"): s = s.replace(d.strftime("%B"), t["months"][d.month - 1])
    return s

def blocks(text):
    """<!-- source:on --> … <!-- /source:on --> is kept only when the source code has a public address
    (site.json "source"), source:off the opposite."""
    return re.sub(r"[ \t]*<!-- source:(on|off) -->\n?(.*?)[ \t]*<!-- /source:\1 -->\n?", lambda m: m.group(2) if (m.group(1) == "on") == bool(SOURCE) else "", text, flags=re.S)

def page_info(slug):
    raw = (PAGES / DEFAULT / f"{slug}.html").read_text()
    m = re.match(r"\s*<!--(.*?)-->\s*", raw, re.S)
    return dict(re.findall(r"^\s*([a-z]+):\s*(.*?)\s*$", m.group(1), re.M)) if m else {}

def langs_of(slug):
    v = page_info(slug).get("langs") if (PAGES / DEFAULT / f"{slug}.html").exists() else None
    return [x.strip() for x in v.split(",") if x.strip() in LANGS] if v else list(LANGS)

def local_root(l, slug):
    return root_of(l) if l in langs_of(slug) else root_of(DEFAULT)

def _text(h):
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", h))).strip()

def _meta_of(l, slug):
    src = PAGES / l / f"{slug}.html"
    if not src.exists(): src = PAGES / DEFAULT / f"{slug}.html"
    m = re.match(r"\s*<!--(.*?)-->\s*", src.read_text(), re.S)
    return dict(re.findall(r"^\s*([a-z]+):\s*(.*?)\s*$", m.group(1), re.M)) if m else {}

def fill(text, l, raw=False):
    vals = {"name": T[l]["site_name"], "root": root_of(l), "updated": date_in(l), "url": cfg["url"], "source": SOURCE, "host": cfg["host"],
            "guidesroot": local_root(l, "guides"), "whatsroot": local_root(l, "whats-new"), "publisher.name": cfg["publisher"]["name"], "publisher.email": cfg["publisher"]["email"]}
    return re.sub(r"\{\{([a-z.]+)\}\}", lambda m: vals[m.group(1)] if raw else html.escape(vals[m.group(1)]), text if raw else blocks(text))

PAGE_TYPE = {"about": "AboutPage", "contact": "ContactPage", "guides": "CollectionPage", "whats-new": "WebPage", "privacy": "WebPage", "cookies": "WebPage", "terms": "WebPage", "legal": "WebPage"}
ld = lambda x: '<script type="application/ld+json">' + json.dumps(x, ensure_ascii=False).replace("</", "<\\/") + "</script>\n"

def jsonld(l, slug, meta, path, body=""):
    """schema.org data: the site, its publisher and the editor on the home page (with its questions as
    an FAQPage), an Article on guides, the right WebPage type elsewhere, and a breadcrumb."""
    if slug == "404": return ""
    url, name, pub = cfg["url"], T[l]["site_name"], cfg["publisher"]["name"]
    org_id, site_id, app_id = url + "/#organization", url + "/#website", url + "/#editor"
    author = {"@type": "Person", "name": pub, "url": url + url_of(DEFAULT if l not in langs_of("about") else l, "about")}
    org = {"@type": "Organization", "@id": org_id, "name": name, "url": url + "/", "logo": {"@type": "ImageObject", "url": url + "/icon.png"},
           "email": cfg["publisher"]["email"], "founder": author,
           "contactPoint": {"@type": "ContactPoint", "contactType": "customer support", "email": cfg["publisher"]["email"],
                            "url": url + url_of(l, "contact"), "availableLanguage": ["en", "fr"]}}
    if SOURCE: org["sameAs"] = [SOURCE]
    title = fill(meta.get("title", ""), l, raw=True)
    if meta.get("title", "").rstrip().endswith("{{name}}"): title = re.sub(r"\s+–\s+[^–]*$", "", title)
    desc = fill(meta.get("description", ""), l, raw=True)
    h1 = re.search(r"<h1[^>]*>(.*?)</h1>", body, re.S)
    crumb = _text(h1.group(1)) if h1 else title
    home = {"@type": "ListItem", "position": 1, "name": name, "item": url + root_of(l)}
    items = []
    if slug == "index":
        items.append({"@context": "https://schema.org", **org})
        items.append({"@context": "https://schema.org", "@type": "WebSite", "@id": site_id, "name": name, "url": url + root_of(l), "description": desc, "inLanguage": l, "publisher": {"@id": org_id}})
        app = {"@context": "https://schema.org", "@type": "WebApplication", "@id": app_id, "name": name, "url": url + "/app/", "description": desc,
               "applicationCategory": "MultimediaApplication", "applicationSubCategory": "Video editor", "operatingSystem": "Any (web browser)",
               "browserRequirements": "Chrome, Edge, Firefox or Safari with WebCodecs", "offers": {"@type": "Offer", "price": "0", "priceCurrency": "EUR"},
               "isAccessibleForFree": True, "inLanguage": LANGS, "author": author, "publisher": {"@id": org_id}, "image": url + "/assets/og.png",
               "screenshot": url + "/assets/editor.webp", "license": url + "/app/LICENSE.txt"}
        items.append(app)
        qa = [{"@type": "Question", "name": _text(q), "acceptedAnswer": {"@type": "Answer", "text": _text(a)}} for q, a in re.findall(r"<details>\s*<summary>(.*?)</summary>\s*(.*?)</details>", body, re.S)]
        faq_h = re.search(r'id="faq".*?<h2[^>]*>(.*?)</h2>', body, re.S)
        if qa: items.append({"@context": "https://schema.org", "@type": "FAQPage", "name": (_text(faq_h.group(1)) + " – " + name) if faq_h else name, "inLanguage": l, "url": url + path + "#faq", "mainEntity": qa})
        return "".join(ld(x) for x in items)
    site_ref = {"@type": "WebSite", "@id": site_id, "name": name, "url": url + root_of(l)}
    if meta.get("type") == "article":
        items.append({"@context": "https://schema.org", "@type": "Article", "headline": title, "description": desc, "inLanguage": l, "author": author,
                      "publisher": {"@type": "Organization", "@id": org_id, "name": name, "logo": {"@type": "ImageObject", "url": url + "/icon.png"}},
                      "datePublished": meta.get("published", ""), "dateModified": meta.get("modified", meta.get("published", "")),
                      "image": url + meta.get("image", "/assets/og.png"), "mainEntityOfPage": url + path, "isPartOf": site_ref})
        g = local_root(l, "guides")
        crumbs = [home, {"@type": "ListItem", "position": 2, "name": T[l].get("nav_guides", "Guides"), "item": url + g + "guides"}, {"@type": "ListItem", "position": 3, "name": title, "item": url + path}]
    else:
        page = {"@context": "https://schema.org", "@type": PAGE_TYPE.get(slug, "WebPage"), "@id": url + path, "url": url + path, "name": title, "description": desc,
                "inLanguage": l, "isPartOf": site_ref, "publisher": {"@type": "Organization", "@id": org_id, "name": name}}
        if meta.get("published"): page["datePublished"] = meta["published"]
        if meta.get("modified") or meta.get("published"): page["dateModified"] = meta.get("modified", meta.get("published"))
        if slug == "about": page["mainEntity"] = author
        if slug == "contact": page["mainEntity"] = {k: v for k, v in org.items() if k != "founder"}
        if slug == "guides":
            arts = [x for x in sorted(p.stem for p in (PAGES / DEFAULT).glob("*.html")) if page_info(x).get("type") == "article" and l in langs_of(x)]
            page["mainEntity"] = {"@type": "ItemList", "itemListElement": [{"@type": "ListItem", "position": i + 1, "url": url + url_of(l, x),
                "name": re.sub(r"\s+–\s+[^–]*$", "", fill(_meta_of(l, x).get("title", ""), l, raw=True))} for i, x in enumerate(arts)]}
        items.append(page)
        crumbs = [home, {"@type": "ListItem", "position": 2, "name": crumb, "item": url + path}]
    items.append({"@context": "https://schema.org", "@type": "BreadcrumbList", "itemListElement": crumbs})
    return "".join(ld(x) for x in items)

# ---------------------------------------------------------------- the editor
subprocess.run([sys.executable, str(ROOT / "tools" / "vendor.py"), "--check"], check=True)        # stops on changed vendored files
if PUB.exists(): shutil.rmtree(PUB)
shutil.copytree(WEB, PUB / "app", ignore=shutil.ignore_patterns("package.json", "README.md", ".DS_Store"))
shutil.copytree(PAGES / "assets", PUB / "assets", ignore=shutil.ignore_patterns(".DS_Store"))
shutil.copy(ROOT / "LICENSE", PUB / "app" / "LICENSE.txt")
shutil.copy(ROOT / "NOTICE", PUB / "app" / "NOTICE.txt")
# icons: the SVG logo, and a PNG of it for browsers, the manifest and structured data
shutil.copy(WEB / "icon.svg", PUB / "assets" / "favicon.svg")
if (SITE / "pages" / "icon.png").exists(): shutil.copy(SITE / "pages" / "icon.png", PUB / "icon.png")
# pages that moved: site/_redirects (relative paths, "301" each, kept for good) is served as is
if (SITE / "_redirects").exists(): shutil.copy(SITE / "_redirects", PUB / "_redirects")
ver = hashlib.sha256(b"".join(p.read_bytes() for p in sorted((PAGES / "assets").rglob("*")) if p.is_file())).hexdigest()[:10]
appver = hashlib.sha256(b"".join(p.read_bytes() for p in sorted(WEB.rglob("*")) if p.is_file() and "vendor" not in p.parts)).hexdigest()[:10]
# the editor's own files get a version, so a new deployment is never mixed with old cached files
_app = PUB / "app" / "index.html"
_h = _app.read_text()
for a, b in (('src="i18n.js"', f'src="i18n.js?v={appver}"'), ('href="style.css"', f'href="style.css?v={appver}"'), ('src="js/app.js"', f'src="js/app.js?v={appver}"')):
    assert a in _h, a
    _h = _h.replace(a, b)
GLOBE = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z"/></svg>'
GH = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0 0 16 8c0-4.42-3.58-8-8-8z"/></svg>'

LAYOUT = """<!doctype html>
<html lang="{lang}" dir="{dir}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{title}</title>
<meta name="description" content="{description}">
{robots}<link rel="canonical" href="{url}{path}">
{alternates}
<script src="/assets/lang.js?v={ver}"></script>
<meta property="og:type" content="{ogtype}">
<meta property="og:site_name" content="{name}">
<meta property="og:title" content="{title}">
<meta property="og:description" content="{description}">
<meta property="og:url" content="{url}{path}">
<meta property="og:locale" content="{locale}">
<meta property="og:image" content="{url}/assets/og.png">
<meta name="twitter:card" content="summary_large_image">
<meta name="theme-color" content="#f0432a">
<link rel="icon" href="/assets/favicon.svg" type="image/svg+xml">
<link rel="icon" href="/icon.png" type="image/png">
<link rel="apple-touch-icon" href="/icon.png">
<link rel="manifest" href="/manifest.webmanifest">
<link rel="stylesheet" href="/assets/site.css?v={ver}">
<script type="module" src="/assets/site.js?v={ver}"></script>
{jsonld}</head>
<body data-page="{page}">
<a class="skip" href="#main">{t_skip}</a>
<header class="site-header"><div class="wrap">
  <a class="brand" href="{root}"><span class="logo" aria-hidden="true"></span>{name}</a>
  <nav class="site-nav" aria-label="{t_nav_editor}">
    <a href="/app/">{t_nav_editor}</a><a href="{root}#features">{t_nav_features}</a><a href="{guidesroot}guides">{t_nav_guides}</a><a href="{root}about">{t_nav_about}</a><a href="{root}#faq">{t_nav_faq}</a>
  </nav>
  <div id="userArea">
    {github}<label class="lang-switch">{globe}<span class="visually-hidden">{t_language}</span><select id="langSwitch">{options}</select></label>
    <a class="btn primary" href="/app/">{t_open_editor}</a>
  </div>
</div></header>
{body}
<footer class="site-footer"><div class="wrap">
  <nav aria-label="{t_footer_legal}">
    <a href="/app/">{t_nav_editor}</a><a href="{root}about">{t_footer_about}</a><a href="{root}contact">{t_footer_contact}</a><a href="{guidesroot}guides">{t_footer_guides}</a><a href="{whatsroot}whats-new">{t_footer_whatsnew}</a><a href="{root}privacy">{t_footer_privacy}</a><a href="{root}cookies">{t_footer_cookies}</a><a href="{root}terms">{t_footer_terms}</a><a href="{root}legal">{t_footer_legal}</a>{source_link}
  </nav>
  <span class="copy">© <span id="year"></span> {publisher} · {t_footer_free}</span>
</div></footer>
</body>
</html>
"""

BYLINE = {"en": "By {author} · Updated {date}", "fr": "Par {author} · Mis à jour le {date}"}
slugs = sorted(p.stem for p in (PAGES / DEFAULT).glob("*.html"))
ONLY = {s: langs_of(s) for s in slugs}
sitemap, TITLES = [], {}
for l in LANGS:
    out = PUB if l == DEFAULT else PUB / l
    out.mkdir(parents=True, exist_ok=True)
    for slug in slugs:
        if l not in ONLY[slug]: continue
        src = PAGES / l / f"{slug}.html"
        if not src.exists(): src = PAGES / DEFAULT / f"{slug}.html"      # not translated yet: default language
        raw = src.read_text()
        m = re.match(r"\s*<!--(.*?)-->\s*", raw, re.S)
        meta = dict(re.findall(r"^\s*([a-z]+):\s*(.*?)\s*$", m.group(1), re.M)) if m else {}
        body = raw[m.end():] if m else raw
        path = url_of(l, slug)
        alts = ONLY[slug]
        alternates = "\n".join(f'<link rel="alternate" hreflang="{x}" href="{cfg["url"]}{url_of(x, slug)}">' for x in alts)
        alternates += f'\n<link rel="alternate" hreflang="x-default" href="{cfg["url"]}{url_of(DEFAULT, slug)}">'
        options = f'<option value="auto">{html.escape(T[l].get("language_auto", "Browser language"))}</option>' + \
                  "".join(f'<option value="{x}" data-href="{url_of(x, slug if x in ONLY[slug] else "index")}"{" selected" if x == l else ""}>{html.escape(T[x]["name"])}</option>' for x in LANGS)
        words = {f"t_{k}": html.escape(v) for k, v in T[l].items() if isinstance(v, str)}
        filled = fill(body, l)
        if meta.get("type") == "article":
            when = datetime.date.fromisoformat(meta.get("modified") or meta["published"])
            by = BYLINE.get(l, BYLINE[DEFAULT]).format(author=f'<a href="{root_of(l if l in langs_of("about") else DEFAULT)}about">{html.escape(cfg["publisher"]["name"])}</a>',
                                                       date=f'<time datetime="{when.isoformat()}">{html.escape(date_in(l, when))}</time>')
            filled = re.sub(r"(</h1>)", lambda mm: mm.group(1) + f'\n  <p class="byline">{by}</p>', filled, count=1)
        page = LAYOUT.format(lang=l, dir=T[l].get("dir", "ltr"), title=fill(meta.get("title", T[l]["site_name"]), l),
                             description=fill(meta.get("description", ""), l), robots='<meta name="robots" content="noindex">\n' if meta.get("noindex") else "",
                             url=cfg["url"], path=path, alternates=alternates, ver=ver, name=html.escape(T[l]["site_name"]), locale=T[l].get("locale", l),
                             page=slug, root=root_of(l), globe=GLOBE, options=options, body=filled, publisher=html.escape(cfg["publisher"]["name"]),
                             github=f'<a class="gh-link" href="{html.escape(SOURCE)}" target="_blank" rel="noopener" title="{words["t_github"]}" aria-label="{words["t_github"]}">{GH}</a>' if SOURCE else "",
                             source_link=f'<a href="{html.escape(SOURCE)}">{words["t_footer_source"]}</a>' if SOURCE else f'<a href="/app/LICENSE.txt">{words["t_footer_source"]}</a>',
                             jsonld=jsonld(l, slug, meta, path, filled), ogtype="article" if meta.get("type") == "article" else "website",
                             guidesroot=local_root(l, "guides"), whatsroot=local_root(l, "whats-new"), **words)
        page = re.sub(r'(<nav class="site-nav"[^>]*>.*?</nav>)', lambda mm: mm.group(1).replace(f'<a href="{path}">', f'<a href="{path}" aria-current="page">'), page, count=1, flags=re.S)
        page = re.sub(r'(src|poster)="(/assets/[^"?]+\.(?:webp|png|jpg|gif|mp4|vtt|svg))"', lambda mm: f'{mm.group(1)}="{mm.group(2)}?v={ver}"', page)
        (out / f"{slug}.html").write_text(page)
        if slug != "404" and not meta.get("noindex"):
            t = re.search(r"<title>(.*?)</title>", page, re.S).group(1)
            if t in TITLES: sys.exit(f"duplicate title on {path} and {TITLES[t]}: {html.unescape(t)} (every indexable page needs its own)")
            TITLES[t] = path
            if "application/ld+json" not in page: sys.exit(f"{path}: no JSON-LD structured data")
            sitemap.append((path, meta.get("modified") or meta.get("published") or datetime.date.today().isoformat()))

# ---------------------------------------------------------------- the editor's page: canonical address and structured data
_ld = {"@context": "https://schema.org", "@type": "WebApplication", "@id": cfg["url"] + "/#editor", "name": T[DEFAULT]["site_name"], "url": cfg["url"] + "/app/",
       "description": cfg["description"], "applicationCategory": "MultimediaApplication", "operatingSystem": "Any (web browser)",
       "browserRequirements": "Chrome, Edge, Firefox or Safari with WebCodecs", "offers": {"@type": "Offer", "price": "0", "priceCurrency": "EUR"},
       "isAccessibleForFree": True, "inLanguage": LANGS, "publisher": {"@type": "Organization", "@id": cfg["url"] + "/#organization", "name": T[DEFAULT]["site_name"], "url": cfg["url"] + "/"},
       "screenshot": cfg["url"] + "/assets/editor.webp", "license": cfg["url"] + "/app/LICENSE.txt"}
assert "</head>" in _h and "application/ld+json" not in _h
_h = _h.replace("</head>", f'<link rel="canonical" href="{cfg["url"]}/app/">\n' + ld(_ld) + "</head>", 1)
# a second policy, in the page itself: the browser applies both, so what the editor may reach is the exact list
# below (the header line cannot hold it: Cloudflare ignores _headers lines over 2000 characters)
assert '<meta charset="utf-8">' in _h
_h = _h.replace('<meta charset="utf-8">', '<meta charset="utf-8">\n<meta http-equiv="Content-Security-Policy" content="' + html.escape(_csp_meta()) + '">', 1)
_app.write_text(_h)

# ---------------------------------------------------------------- site files
(PUB / "robots.txt").write_text(f"""# {cfg['url']}/robots.txt
#
# Search engines are welcome. Not indexed: the editor's code, fonts and video engine.
# Content signals (contentsignals.org): search=yes, ai-train=no, use=reference, i.e. index,
# excerpt and link, but no AI training and no reproduction: a reservation of rights under
# Article 4 of EU Directive 2019/790.

User-agent: *
Disallow: /app/vendor/
Disallow: /app/fonts/
Disallow: /app/js/
Disallow: /app/i18n/
Content-signal: search=yes, ai-train=no, use=reference

User-agent: GPTBot
User-agent: ClaudeBot
User-agent: Google-Extended
User-agent: CCBot
User-agent: Bytespider
User-agent: Amazonbot
User-agent: Applebot-Extended
User-agent: meta-externalagent
User-agent: PerplexityBot
Disallow: /

Sitemap: {cfg['url']}/sitemap.xml
""")
today = datetime.date.today().isoformat()
(PUB / "sitemap.xml").write_text('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    "".join(f"  <url><loc>{cfg['url']}{p}</loc><lastmod>{d}</lastmod></url>\n" for p, d in sitemap + [("/app/", today)]) + "</urlset>\n")
(PUB / "manifest.webmanifest").write_text(json.dumps({
    "name": T[DEFAULT]["site_name"], "short_name": T[DEFAULT]["site_name"], "description": cfg["description"], "start_url": "/app/", "scope": "/",
    "display": "standalone", "background_color": "#101015", "theme_color": "#f0432a",
    "icons": [{"src": "/icon.png", "sizes": "512x512", "type": "image/png", "purpose": "any"}, {"src": "/assets/favicon.svg", "sizes": "any", "type": "image/svg+xml"}],
}, indent=1))

# Security headers. "/*" covers everything, 404 pages and files included; the editor (/app/*)
# replaces the Content-Security-Policy with its own: WebAssembly (the AAC encoder), its worker,
# pictures and fonts made in the page, the microphone for voice-overs. It connects to no other site.
SITE_CSP = ("default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; media-src 'self'; "
            "connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
# AI studio: the page reaches only the AI providers the user connects (with their own keys) and the
# files they return; Runway and Replicate, which refuse web pages, through the site's relay (same site).
# the header: short (one Cloudflare _headers line); the page's own <meta> policy narrows Amazon to the exact hosts
AI_CONNECT = "https://*.amazonaws.com" + AI_HOSTS
APP_CSP = ("default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; style-src 'self'; img-src 'self' data: blob:; "
           f"media-src 'self' data: blob:; font-src 'self' data: blob:; connect-src 'self' data: blob: {AI_CONNECT}; object-src 'none'; base-uri 'none'; "
           "form-action 'none'; frame-ancestors 'none'")
common = ("  X-Content-Type-Options: nosniff\n  Referrer-Policy: strict-origin-when-cross-origin\n  X-Frame-Options: DENY\n"
          "  Strict-Transport-Security: max-age=63072000; includeSubDomains\n"
          "  Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), bluetooth=(), interest-cohort=()\n"
          "  Cross-Origin-Opener-Policy: same-origin\n  Cross-Origin-Resource-Policy: same-origin\n  X-Permitted-Cross-Domain-Policies: none\n")
rules = [f"/*\n  Content-Security-Policy: {SITE_CSP}\n{common}"]
rules.append(f"/app/*\n  ! Content-Security-Policy\n  Content-Security-Policy: {APP_CSP}\n  ! Permissions-Policy\n"
             "  Permissions-Policy: camera=(), microphone=(self), geolocation=(), payment=(), usb=(), serial=(), bluetooth=(), interest-cohort=()\n")
rules.append("/app/vendor/*\n  Cache-Control: public, max-age=86400\n")
rules.append("/app/fonts/*\n  Cache-Control: public, max-age=86400\n")
rules.append("/assets/*\n  Cache-Control: public, max-age=86400\n")
rules.append("/.well-known/*\n  Content-Type: text/plain; charset=utf-8\n  X-Robots-Tag: noindex\n")
# Search engines (lessons from Quicktou.ch's Search Console, 11/2026):
# - the workers.dev address is never indexed, before or after a domain is attached: Google only ever
#   knows one address per page (the domain's), so attaching the domain leaves no "Page with redirect"
#   or duplicate pages to clean up. The rule matches the host only, so the domain stays indexable.
# - plain-text files (licences, security.txt) can be opened from the footer but are not search results.
rules.append("https://:worker.:account.workers.dev/*\n  X-Robots-Tag: noindex\n")
rules.append("/app/LICENSE.txt\n  X-Robots-Tag: noindex\n")
rules.append("/app/NOTICE.txt\n  X-Robots-Tag: noindex\n")
wk = PUB / ".well-known"; wk.mkdir(exist_ok=True)
expires = (datetime.date.today() + datetime.timedelta(days=330)).isoformat() + "T00:00:00Z"
(wk / "security.txt").write_text(f"Contact: mailto:{cfg['publisher']['email']}\n" + (f"Contact: {SOURCE}/security/advisories/new\n" if SOURCE else "") +
    f"Expires: {expires}\nPreferred-Languages: en, fr\nCanonical: {cfg['url']}/.well-known/security.txt\n")
import offline as OFF
rules.append(OFF.headers_rule())
(PUB / "_headers").write_text("# Generated by tools/build_site.py\n" + "\n".join(rules))
# offline: a complete copy of the site kept in the browser (tools/offline.py, the same file as Quickpho.to's)
off = OFF.build(PUB, name="quickclips", editor="/app/", exclude_paths=("/api/",))
print(f"offline copy: {off['core']} files, {off['coreMB']} MB, version {off['version']} ({off['pages']} pages load offline.js)")

n = sum(1 for p in PUB.rglob("*") if p.is_file())
big = [p for p in PUB.rglob("*") if p.is_file() and p.stat().st_size > 25 * 1024 * 1024]
if big: sys.exit("Cloudflare serves files of 25 MB at most: " + ", ".join(str(p.relative_to(PUB)) for p in big))
print(f"site built in {PUB} ({n} files, languages: {', '.join(LANGS)}) for {cfg['url']}")
