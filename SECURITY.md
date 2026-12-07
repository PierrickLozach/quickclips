# Security

Quickcli.ps is a video editor that runs in the browser: videos stay on the person's device. The only server code
is the relay `/api/relay` (`site/worker.js`), used for the AI providers whose APIs refuse web pages.

## Reporting a vulnerability

Please report it privately through **[GitHub → Security → Report a vulnerability](https://github.com/PierrickLozach/quickclips/security/advisories/new)**
(also linked from `/.well-known/security.txt` on the site). Do not open a public issue.

## Review of 29/11/2026

Checked against OWASP Top 10:2025, OWASP Top 10 for LLM Applications 2025 and OWASP Top 10 for Agentic Applications
2026. Scans: Semgrep (OWASP Top 10, JavaScript, XSS, secrets), Gitleaks over the whole history, OSV-Scanner and
`npm audit`: nothing found. Fixed:

- **Relay (A01 SSRF, A06):** redirects followed by hand and every hop checked again (the key never follows a redirect
  to another host); only the S3 calls the editor makes on its own `quickclips-…` buckets (is it there, create, block
  public access, 7-day expiry, CORS, list a job's files, read a file); no address with a user name; localhost pages
  only on a local test server; 120 requests a minute per visitor (Workers Rate Limiting); the upload size counted as
  it arrives; answers carry `Content-Security-Policy: sandbox`, `nosniff`, `X-Frame-Options: DENY`, and a web page or
  script from a provider is passed on as plain bytes.
- **AI assistant (LLM05/LLM06/LLM10, ASI01/ASI02/ASI09):** every tool call is checked against its schema (types,
  lists, numbers in range, colours `#hex`, font names, known transitions and animations). A paid generation asks the
  person first, with the prompt, the model and the price; at most 4 per reply and 8 shots per storyboard, 3,000
  characters of voice-over, 20 tool calls a round. Clip names, texts, captions and file names are never in the
  system prompt: they come back from `get_timeline` as data, and the model is told to ignore instructions in them.
- **HyperFrames export and import (A03/A05, ASI05):** `web/js/sanitize.js` cleans an imported `quickclips.json` and
  every project before it is written into `index.html`: only numbers, `#hex` colours, font names, ids, known words
  and escaped text reach the HTML, CSS and GSAP script. The exported page loads GSAP with Subresource Integrity.
  An imported page loses scripts, frames, forms, `meta`/`base`, SVG animation and link attributes, and its CSS
  cannot style the hidden box it is laid out in. Test: `tests/sanitize.test.mjs`.
- **Keys (A04/A07):** a key is sent only to its provider's exact origin (`queue.fal.run.evil.example` no longer
  passes); addresses a provider sends back are followed only on its own origin; results only over https; the
  unused "server address" override is gone. Keys stay for the tab only unless "Keep it on this device" is ticked.
- **AWS (A01):** every S3 call names the account that must own the bucket (`x-amz-expected-bucket-owner`, and
  `bucketOwner` for Bedrock's output), so a bucket of the same name made first by someone else is refused. The
  policy shown marks the Marketplace permission as needed once only.
- **Policy (A02):** the editor may connect only to the Bedrock, Bedrock runtime, Polly and STS hosts of the offered
  regions (a `<meta>` policy in the editor page; the header keeps a shorter list because Cloudflare ignores
  `_headers` lines over 2,000 characters), never to any `*.amazonaws.com`; S3 always goes through the relay.
- **ZIP files (A04/A10):** at most 5,000 entries, 8 GB in all, and a deflated entry stops unpacking past 200 times its
  size (a ZIP bomb); `quickclips.json` at most 20 MB.

Accepted: the keys of a provider the person connects are readable by a script running in the editor's page, as in
any web app that calls the provider from the browser; the policy above limits where such a script could send them.
