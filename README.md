# VERSO

An offline translation bench for [Ollama](https://ollama.com): one HTML page, no build step,
no CDN, no telemetry. Paste a passage, pick the target language, read the proof.

![VERSO](docs/screen.png)

Built for a Windows machine with the network unplugged, then used on Linux too. It talks
only to the Ollama server on your own machine and keeps everything else in `localStorage`.

## What it does

- **Translate** between 188 languages and dialects, including 25 Arabic regional variants.
  Source and target pickers, auto-detect on paste, swap in one key.
- **Define** - a word or phrase explained in context, with part of speech, meaning and an
  example, in the source language.
- **Document** - drop a `.txt`, `.md`, `.srt` or `.vtt`, translate it in passages with a
  consistency tail, and export SRT/VTT with the original timings.
- **Read aloud** - Piper voices (US or UK English) for the source or the answer, one
  sentence at a time; the next sentence is synthesised while the current one plays.
- **Glossary and memory** - terms forced through every prompt, plus a translation memory
  for repeated sentences.
- **Wording variants** - after a short translation, up to six senses grouped by part of
  speech with source-language synonyms; click one to put that rendering in the answer.
- **Check** - translates the answer back and scores the round trip.
- **History and log** - the last 60 runs and every request, exportable as `.jsonl`.
- Streaming tokens, tok/s, prompt speed and load time after every run.
- Paper and ink themes, phone layout, installable PWA, 100 % offline once loaded.

## Requirements

- Python 3 (for `serve.py`) or PowerShell 5.1+ (for `serve.ps1`).
- Ollama on `http://127.0.0.1:11434` by default; change it in *Settings*.
- Any instruct model. The picker lists what is installed; the defaults point at
  `qwen-uncensored-4b-32k` and `translategemma-4b-fast`, the models this page was tuned
  against, but the prompts are plain and another model works.

## Run

```bash
python3 serve.py 8765
# open http://127.0.0.1:8765/index.html
```

`open-gui.sh` does the same and opens a browser. On Windows:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File serve.ps1
```

The page has to come from `http://127.0.0.1`, not `file://`: Ollama rejects requests whose
`Origin` is `null`. `serve.py` also sends `Cache-Control: no-store`, so a reload always shows
the files on disk instead of a stale copy from the browser cache.

## Read aloud

Piper is optional and the voice models are **not** in this repository (63 MB each). Without
them the page uses the browser voice and says so under *Settings > Read aloud*. The full
offline bundle this page was extracted from ships `tts/` with `en_US-lessac-medium`,
`en_GB-alan-low`, the Piper binaries and espeak-ng data; run the page from inside that bundle
and `serve.py` finds `../tts` on its own. To add voices here, put the same layout in `tts/`.

```
GET  /tts/info  -> {"ok": true, "engine": "piper", "voices": [...]}
POST /tts       <- {"text": "...", "voice": "us" | "gb", "rate": 1.0}
```

US/UK can be switched next to *Read* in the answer toolbar; the speed slider and the
*Automatic* / *System* fallback live in Settings.

## Privacy

No requests leave the machine except the ones to the Ollama address in Settings. No webfonts,
no analytics, no remote images. The service worker caches the page itself for offline use;
the glossary, history, memory and settings live in `localStorage` and can be wiped from
*Settings > Bench data*.

## Keyboard

`Ctrl Enter` run · `Ctrl S` swap · `Esc` stop or close a panel · `Ctrl G` glossary ·
`Ctrl H` history · `Ctrl ,` settings.

## Files

```
index.html   the bench
app.js       prompts, streaming, chunking, rendering, speech
app.css      the VERSO design system
langs.js     the language and dialect list
serve.py     no-store static server + optional TTS endpoint
serve.ps1    the same for Windows without Python
sw.js        service worker
```

## Licence

MIT for the code in this folder; see `LICENSE`. The models you run are covered by their own
licences, and Piper ships under MIT (the voice models carry the licence of their collection).
