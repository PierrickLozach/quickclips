"""Download the third-party files the editor serves, at pinned versions, checked against npm's
SHA-512 integrity, into web/vendor/ and web/fonts/. Run it after changing a version below:

    python3 tools/vendor.py            # download what is missing, check everything
    python3 tools/vendor.py --update   # also rewrite tools/vendor.lock.json (after a deliberate upgrade)

tools/build_site.py runs `vendor.py --check`: it stops when a served file differs from the lock
(SHA-256 of every vendored file), so nothing changed by accident reaches the site.

What is vendored and why:
  mediabunny               MPL-2.0  reads and writes MP4/WebM/MOV/MP3/WAV… with the browser's WebCodecs
  @mediabunny/aac-encoder  MPL-2.0  AAC encoder in WebAssembly for browsers without one (Firefox)
  gifenc                   MIT      animated GIF export
  @fontsource/*            OFL-1.1  fonts for titles and captions (Latin and Latin Extended)
"""
import base64, hashlib, io, json, pathlib, re, sys, tarfile, urllib.request

ROOT = pathlib.Path(__file__).resolve().parent.parent
WEB = ROOT / "web"
LOCK = ROOT / "tools" / "vendor.lock.json"
CACHE = ROOT / "vendor"                     # downloaded packages (not in git)

PACKAGES = {
    "mediabunny": "1.66.5",
    "@mediabunny/aac-encoder": "1.66.5",
    "gifenc": "1.0.3",
}
# family -> (npm package, version, weights)
FONTS = {
    "Inter": ("@fontsource/inter", "5.3.0", [400, 700, 900]),
    "Montserrat": ("@fontsource/montserrat", "5.3.0", [400, 700, 900]),
    "Poppins": ("@fontsource/poppins", "5.3.0", [400, 700, 900]),
    "Bebas Neue": ("@fontsource/bebas-neue", "5.3.0", [400]),
    "Anton": ("@fontsource/anton", "5.3.0", [400]),
    "Oswald": ("@fontsource/oswald", "5.3.0", [400, 700]),
    "Playfair Display": ("@fontsource/playfair-display", "5.3.0", [400, 700, 900]),
    "Lora": ("@fontsource/lora", "5.3.0", [400, 700]),
    "Roboto Mono": ("@fontsource/roboto-mono", "5.3.0", [400, 700]),
    "Permanent Marker": ("@fontsource/permanent-marker", "5.3.0", [400]),
    "Caveat": ("@fontsource/caveat", "5.3.0", [400, 700]),
    "Lobster": ("@fontsource/lobster", "5.3.0", [400]),
}
SUBSETS = ["latin", "latin-ext"]


def registry(name, version):
    with urllib.request.urlopen(f"https://registry.npmjs.org/{name}/{version}", timeout=60) as r:
        return json.load(r)["dist"]


def tarball(name, version):
    """The package's files {path: bytes}, from the cache or npm, checked against npm's integrity."""
    CACHE.mkdir(exist_ok=True)
    f = CACHE / (name.replace("/", "__") + "-" + version + ".tgz")
    dist = registry(name, version) if not f.exists() else None
    if not f.exists():
        with urllib.request.urlopen(dist["tarball"], timeout=120) as r:
            data = r.read()
        algo, want = dist["integrity"].split("-", 1)
        got = base64.b64encode(hashlib.new(algo, data).digest()).decode()
        if got != want:
            sys.exit(f"{name}@{version}: integrity mismatch (npm says {want}, got {got})")
        f.write_bytes(data)
    out = {}
    with tarfile.open(fileobj=io.BytesIO(f.read_bytes())) as t:
        for m in t.getmembers():
            if m.isfile():
                out[m.name.split("/", 1)[1]] = t.extractfile(m).read()
    return out


def install():
    v = WEB / "vendor"
    mb = tarball("mediabunny", PACKAGES["mediabunny"])
    (v / "mediabunny").mkdir(parents=True, exist_ok=True)
    (v / "mediabunny" / "mediabunny.min.mjs").write_bytes(mb["dist/bundles/mediabunny.min.mjs"])
    (v / "mediabunny" / "LICENSE.txt").write_bytes(mb["LICENSE"])
    aac = tarball("@mediabunny/aac-encoder", PACKAGES["@mediabunny/aac-encoder"])
    code = aac["dist/bundles/mediabunny-aac-encoder.min.mjs"].decode()
    # the package imports the bare name "mediabunny": point it at our copy (no import map needed)
    code, n = re.subn(r'from\s*"mediabunny"', 'from"./mediabunny.min.mjs"', code)
    assert n >= 1, "aac-encoder: import of mediabunny not found"
    (v / "mediabunny" / "mediabunny-aac-encoder.min.mjs").write_text(code)
    (v / "mediabunny" / "mediabunny-aac-encoder.worker.js").write_bytes(aac["dist/bundles/mediabunny-aac-encoder.worker.js"])
    g = tarball("gifenc", PACKAGES["gifenc"])
    (v / "gifenc").mkdir(parents=True, exist_ok=True)
    (v / "gifenc" / "gifenc.esm.js").write_bytes(g["dist/gifenc.esm.js"])
    (v / "gifenc" / "LICENSE.txt").write_bytes(g["LICENSE.md"])
    fonts, css = WEB / "fonts", []
    fonts.mkdir(exist_ok=True)
    catalogue = []
    for family, (pkg, ver, weights) in FONTS.items():
        files = tarball(pkg, ver)
        slug = pkg.split("/")[1]
        lic = next((files[k] for k in ("LICENSE", "LICENSE.md", "OFL.txt") if k in files), None)
        if lic: (fonts / f"{slug}.LICENSE.txt").write_bytes(lic)
        got = []
        for w in weights:
            for s in SUBSETS:
                name = f"files/{slug}-{s}-{w}-normal.woff2"
                if name not in files:
                    continue
                (fonts / f"{slug}-{s}-{w}.woff2").write_bytes(files[name])
                got.append([w, s, f"{slug}-{s}-{w}.woff2"])
        if not got:
            sys.exit(f"{pkg}: no font files found")
        catalogue.append({"family": family, "weights": sorted({x[0] for x in got}), "files": got, "licence": "OFL-1.1", "source": f"{pkg}@{ver}"})
    (fonts / "fonts.json").write_text(json.dumps(catalogue, indent=1) + "\n")


def hashes():
    out = {}
    for base in (WEB / "vendor", WEB / "fonts"):
        for p in sorted(base.rglob("*")):
            if p.is_file() and p.name != ".DS_Store":
                out[str(p.relative_to(WEB))] = hashlib.sha256(p.read_bytes()).hexdigest()
    return out


if __name__ == "__main__":
    if "--check" not in sys.argv:
        install()
    now = hashes()
    if "--update" in sys.argv or not LOCK.exists():
        LOCK.write_text(json.dumps({"packages": PACKAGES, "fonts": {k: f"{v[0]}@{v[1]}" for k, v in FONTS.items()}, "sha256": now}, indent=1) + "\n")
        print(f"vendor.lock.json written ({len(now)} files)")
        sys.exit(0)
    want = json.loads(LOCK.read_text())["sha256"]
    bad = sorted(k for k in set(want) | set(now) if want.get(k) != now.get(k))
    if bad:
        sys.exit("vendored files differ from tools/vendor.lock.json: " + ", ".join(bad[:8]) + (" …" if len(bad) > 8 else "")
                 + "\n(run python3 tools/vendor.py to restore them, or --update after a deliberate upgrade)")
    print(f"vendored files OK ({len(now)})")
