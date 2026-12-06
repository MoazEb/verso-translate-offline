#!/usr/bin/env python3
"""Static server for the Verso page, on 127.0.0.1 only.

python3 -m http.server would do, except it lets the browser keep app.js, app.css
and index.html in its HTTP cache - so after the package is updated from a USB stick
the page keeps running the old code until a hard reload. This sends
Cache-Control: no-store for every file instead: a plain reload always shows what is
on disk. The service worker keeps its own offline copies, which are unaffected.

It also exposes POST /tts, which runs Piper (tts/, optional) and returns a WAV, so
read-aloud is a neural voice and needs no network. GET /tts/info tells the page which
voices are installed; without them the page falls back to the browser voice.
"""
import functools
import http.server
import json
import os
import shutil
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
# The voices are optional and not committed: look next to the app first, then one
# level up, so the same folder also works inside the full offline bundle.
TTS = os.path.join(HERE, "tts")
if not os.path.isdir(TTS):
    TTS = os.path.join(os.path.dirname(HERE), "tts")
PIPER = os.path.join(TTS, "linux", "piper")
VOICES_DIR = os.path.join(TTS, "voices")

# id -> (file, label, language). Both are English; the page picks between them and
# hands every other language to the browser voice.
VOICES = {
    "us": ("en_US-lessac-medium.onnx", "US - lessac (female)", "en"),
    "gb": ("en_GB-alan-low.onnx", "UK - alan (male)", "en"),
}
MAX_CHARS = 800

# Piper writes close to full scale; -6% headroom keeps laptop speakers from clipping.
HEADROOM = 29000


def voice_exists(voice):
    name = VOICES.get(voice, (None,))[0]
    if not name:
        return False
    base = os.path.join(VOICES_DIR, name)
    return os.path.isfile(base) and os.path.isfile(base + ".json")


def tame_wav(data):
    """Pull the peak down a little when Piper has pushed samples into the ceiling."""
    if len(data) < 44 or data[:4] != b"RIFF":
        return data
    pos, start, size = 12, None, 0
    while pos + 8 <= len(data):
        cid = data[pos:pos + 4]
        n = int.from_bytes(data[pos + 4:pos + 8], "little")
        if cid == b"data":
            start = pos + 8
            size = min(n, len(data) - start)
            break
        pos += 8 + n + (n & 1)
    if start is None or size < 4:
        return data
    raw = data[start:start + size]
    count = len(raw) // 2
    if count <= 0:
        return data
    samples = memoryview(raw[:count * 2]).cast("h")
    peak = max(max(samples), -min(samples))
    if peak <= HEADROOM:
        return data
    gain = HEADROOM / float(peak)
    out = bytearray(count * 2)
    mv = memoryview(out).cast("h")
    for i in range(count):
        mv[i] = int(samples[i] * gain)
    return data[:start] + bytes(out) + data[start + count * 2:]


def synth(text, voice, rate):
    """Run Piper once and return WAV bytes, or raise RuntimeError."""
    if not os.path.isfile(PIPER):
        raise RuntimeError("piper binary missing")
    name = VOICES[voice][0]
    model = os.path.join(VOICES_DIR, name)
    if not voice_exists(voice):
        raise RuntimeError("voice model missing")
    rate = max(0.6, min(1.4, rate))
    fd, out = tempfile.mkstemp(suffix=".wav")
    os.close(fd)
    cmd = [
        PIPER,
        "--model", model,
        "--output_file", out,
        "--length_scale", "%.3f" % (1.0 / rate),
        "--sentence_silence", "0.12",
        "--espeak_data", os.path.join(TTS, "linux", "espeak-ng-data"),
        "--quiet",
    ]
    try:
        proc = subprocess.run(
            cmd, input=text.encode("utf-8"), stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE, timeout=60,
        )
        if proc.returncode != 0:
            err = (proc.stderr or b"").decode("utf-8", "replace").strip().splitlines()
            raise RuntimeError(err[-1] if err else "piper failed")
        with open(out, "rb") as fh:
            data = fh.read()
        if len(data) < 100:
            raise RuntimeError("piper produced no audio")
        return tame_wav(data)
    finally:
        try:
            os.unlink(out)
        except OSError:
            pass


class Handler(http.server.SimpleHTTPRequestHandler):
    def translate_path(self, path):
        # "/?theme=paper" must mean "/index.html", not a 404 on a file named "?theme=paper"
        path = path.split("?", 1)[0].split("#", 1)[0]
        return super().translate_path(path)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store, must-revalidate")
        self.send_header("Pragma", "no-cache")
        super().end_headers()

    def log_message(self, fmt, *args):  # quiet: keep the terminal readable
        if args and str(args[1]) not in ("200", "304"):
            sys.stderr.write("  %s %s %s\n" % (self.command, args[0], args[1] if len(args) > 1 else ""))

    def _json(self, code, payload):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = self.path.split("?", 1)[0]
        if path == "/tts/info":
            voices = [{"id": k, "label": v[1], "lang": v[2]} for k, v in VOICES.items() if voice_exists(k)]
            self._json(200, {"ok": bool(voices) and os.path.isfile(PIPER), "engine": "piper",
                             "voices": voices})
            return
        super().do_GET()

    def do_POST(self):
        path = self.path.split("?", 1)[0]
        if path != "/tts":
            self.send_error(404)
            return
        try:
            length = int(self.headers.get("Content-Length") or 0)
            if length <= 0 or length > 64 * 1024:
                raise ValueError("bad body")
            body = json.loads(self.rfile.read(length).decode("utf-8"))
            text = " ".join(str(body.get("text") or "").split())[:MAX_CHARS]
            voice = str(body.get("voice") or "us")
            rate = float(body.get("rate") or 1.0)
            if voice not in VOICES:
                voice = "us"
            if not text:
                raise ValueError("empty text")
            wav = synth(text, voice, rate)
        except Exception as exc:  # missing binary, bad json, piper failure
            self._json(503, {"ok": False, "error": str(exc)[:200]})
            return
        self.send_response(200)
        self.send_header("Content-Type", "audio/wav")
        self.send_header("Content-Length", str(len(wav)))
        self.end_headers()
        self.wfile.write(wav)


def main():
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8765
    if os.name == "posix":
        try:
            os.chmod(PIPER, 0o755)
        except OSError:
            pass
    handler = functools.partial(Handler, directory=HERE)
    http.server.ThreadingHTTPServer.allow_reuse_address = True
    with http.server.ThreadingHTTPServer(("127.0.0.1", port), handler) as httpd:
        print("serving %s on http://127.0.0.1:%d/index.html" % (HERE, port), flush=True)
        if os.path.isfile(PIPER):
            print("read aloud: piper (%s)" % ", ".join(k for k in VOICES if voice_exists(k)), flush=True)
        else:
            print("read aloud: piper not found, the page falls back to the browser voice", flush=True)
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            print("\nstopped")


if __name__ == "__main__":
    main()
