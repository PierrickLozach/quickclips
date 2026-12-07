#!/bin/sh
# Every test: translations, site build, engine and export pages, the editor end to end under the
# production security policy, HyperFrames import, the website. From the repository: sh tests/run-all.sh
set -e
cd "$(dirname "$0")/.."
echo "== translations"; python3 tools/extract_strings.py >/dev/null; python3 tools/check_i18n.py | tail -1
echo "== build"; python3 tools/build_site.py | tail -1
echo "== what's new (dates, languages, footer link)"; node tests/whatsnew.test.mjs | tail -1
pkill -f "tools/serve.py 8790" 2>/dev/null || true
pkill -f "wrangler dev --local --port 8787" 2>/dev/null || true
python3 tools/serve.py 8790 > /dev/null 2>&1 &
(cd site && ./node_modules/.bin/wrangler dev --local --port 8787 --ip 127.0.0.1 > /tmp/qc-wrangler.log 2>&1 &)
for i in $(seq 1 60); do sleep 1; curl -s -o /dev/null http://127.0.0.1:8787/ && curl -s -o /dev/null http://127.0.0.1:8790/web/index.html && break; done
cd tests/pw
echo "== engine (3 browsers)"; node run-page.mjs engine all
echo "== export (3 browsers)"; node run-page.mjs export all
echo "== editor end to end, production headers (3 browsers)"; QC_APP=http://127.0.0.1:8787/app/ node editor.pw.mjs all | grep -E "==|FAIL" || true
QC_APP=http://127.0.0.1:8787/app/ node editor.pw.mjs all > /tmp/qc-editor.log 2>&1 || { cat /tmp/qc-editor.log; exit 1; }
echo "== HyperFrames import (3 browsers)"; QC_APP=http://127.0.0.1:8787/app/ node hf.pw.mjs all | grep -E "==|FAIL" || true
QC_APP=http://127.0.0.1:8787/app/ node hf.pw.mjs all > /dev/null
echo "== text visibility, auto colour, sliders (3 browsers)"; QC_APP=http://127.0.0.1:8787/app/ node text-sound.pw.mjs all > /tmp/qc-ts.log 2>&1 || { cat /tmp/qc-ts.log; exit 1; }
echo "== scrubbing: frames and sound follow the playhead (3 browsers)"; QC_APP=http://127.0.0.1:8787/app/ node scrub.pw.mjs all > /tmp/qc-scrub.log 2>&1 || { cat /tmp/qc-scrub.log; exit 1; }
echo "== loading spinners (3 browsers)"; QC_APP=http://127.0.0.1:8787/app/ node loading.pw.mjs all > /tmp/qc-load.log 2>&1 || { cat /tmp/qc-load.log; exit 1; }
echo "== AI studio, simulated providers (3 browsers)"; QC_APP=http://127.0.0.1:8787/app/ node ai.pw.mjs all > /tmp/qc-ai.log 2>&1 || { cat /tmp/qc-ai.log; exit 1; }
echo "== relay"; (cd ../.. && node tests/relay.test.mjs | tail -1)
echo "== imported projects made safe"; (cd ../.. && node tests/sanitize.test.mjs | tail -1)
echo "== AWS signing"; (cd ../.. && node tests/aws-sign.test.mjs | tail -1)
echo "== phone layout"; node phone.pw.mjs all | grep -E "==|FAIL" || true; node phone.pw.mjs all > /dev/null
echo "== website (3 browsers)"; node site.pw.mjs all | tail -3
echo "== offline: network cut after one visit (3 browsers)"
for b in chrome firefox webkit; do QP_SITE=http://127.0.0.1:8787 QP_CHECK=video QP_LANGKEY=qclp.lang QP_FIXTURE="$PWD/../fixtures/count.mp4" QP_PAGES="/,/fr/,/about,/ja/privacy,/guides" node offline.mjs $b > /tmp/qc-off.log 2>&1 || { cat /tmp/qc-off.log; exit 1; }; tail -1 /tmp/qc-off.log; done
echo "all tests passed"
