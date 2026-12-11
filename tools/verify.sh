#!/data/user/0/cc.codroid/files/usr/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
node tools/verify-ui.mjs
env -u ANTHROPIC_BASE_URL -u ANTHROPIC_API_KEY -u ANTHROPIC_AUTH_TOKEN node tools/verify-permission.mjs
node --check assets/app.js
echo "all gates OK"
