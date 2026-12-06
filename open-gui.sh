#!/usr/bin/env bash
# Serve this folder on http://127.0.0.1:8765 and open the translation page in a browser.
# Needed because Ollama rejects file:// pages (Origin: null -> 403), and a page on
# 127.0.0.1:* is allowed by its default settings. No internet access is used.
# serve.py sends Cache-Control: no-store, so a reload always shows the files on disk.
#
#   ./open-gui.sh                 port 8765
#   GUI_PORT=8800 ./open-gui.sh   another port
set -euo pipefail
cd "$(dirname "$0")"
PORT="${GUI_PORT:-8765}"
URL="http://127.0.0.1:$PORT/index.html"
if command -v xdg-open >/dev/null 2>&1; then
  ( sleep 1.5; xdg-open "$URL" >/dev/null 2>&1 || true ) &
elif command -v open >/dev/null 2>&1; then
  ( sleep 1.5; open "$URL" >/dev/null 2>&1 || true ) &
fi
echo "Translation GUI: $URL   (Ctrl+C here stops the server)"
exec python3 serve.py "$PORT"
