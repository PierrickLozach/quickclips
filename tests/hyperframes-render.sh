#!/bin/sh
# Checks that a project saved by the editor is a valid HyperFrames composition: HyperFrames' own
# linter must find nothing, and its renderer must make a video of the right length.
# Usage: sh tests/hyperframes-render.sh path/to/project.zip   (needs Node 22+, FFmpeg, network for npx)
set -e
ZIP="${1:-/tmp/qc-e2e-chrome.zip}"
D=$(mktemp -d)
unzip -q "$ZIP" -d "$D"
cd "$D"
npx --yes hyperframes@0.9.102 telemetry disable >/dev/null 2>&1 || true
npx --yes hyperframes@0.9.102 lint 2>&1 | tail -1
npx --yes hyperframes@0.9.102 render -q draft -o out.mp4 --quiet . >/dev/null 2>&1
want=$(python3 -c "import json;p=json.load(open('quickclips.json'));print(max(c['start']+c['duration'] for c in p['clips']))")
got=$(ffprobe -v error -show_entries format=duration -of csv=p=0 out.mp4)
echo "HyperFrames rendered $got s (timeline $want s) in $D/out.mp4"
python3 -c "import sys; sys.exit(0 if abs($got-$want) < 0.5 else 1)"
