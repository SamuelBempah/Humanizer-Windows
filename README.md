# Humanizer

**Humanizer Studio** — open a document exactly as it looks, see which passages read as machine-written (ranked),
and rewrite them in one click. No AI, no cloud: your documents never leave your computer.
Design follows Samusic: warm ink & paper, ember accent (Ember / Mint / Rose / Ocean, or Auto by time of day),
Fraunces + DM Sans, in-app update card.

## Install (Windows, no admin, nothing else to install)
Download from the [latest release](../../releases/latest):
* `Humanizer-Setup-x.y.z.exe` — one-click per-user install (Start menu + desktop shortcut). Updates itself in-app.
* `Humanizer.exe` — portable single file, run it from anywhere. Also updates itself in-app (SHA-256 verified).

Existing Humanizer 2.x users: open the old app and press **Update now** — it upgrades itself into Studio.
Unsigned apps trigger Windows SmartScreen ("More info" → "Run anyway").

## What it opens — as it really looks
| Format | View | Highlights | Humanize in place | Save |
|---|---|---|---|---|
| Word `.docx` | real pages (styles, tables, images) | yes | yes | `.docx`, other formatting untouched |
| PowerPoint `.pptx` | real slides | yes | yes | `.pptx` |
| Excel `.xlsx` | sheets | yes | yes | `.xlsx`, cell formatting untouched |
| PDF | real pages | yes (overlays) | rewrites shown in the list | exports a Word file |
| HTML / Markdown / Text | rendered | yes | yes | same format |
| `.doc .rtf .odt .ppt .xls` | via free LibreOffice | yes | yes | converted to `.docx/.pptx/.xlsx` |

**Highlighted copy** opens a copy in Word with real highlights and a ranked comment on every flagged paragraph.

## Verify with a real checker — in parts
Settings → AI checker. The document is sent in chunks of whole paragraphs; the app maps the checker's per-sentence
scores back to your paragraphs, shows a final overall result, and caches by content so unchanged text is never sent
(or billed) twice. Default: **Sapling** (API free trial ≈ 50k chars/day). Also supported: GPTZero (paid API).
Your API key is stored encrypted (Windows DPAPI) and only the main process ever sees it.

## Develop
```bash
cd studio
npm install
npm test            # JS engine must match the Python reference scores; checker pipeline vs a mock server
npm start           # run the app
npm run dist        # build installer + portable exe (Windows)
```
`studio/tools/export_data.py` regenerates the engine's data tables from `humanizer.py` (single source of truth).
Releases: bump `version` in `studio/package.json`, push, then Actions → *studio-windows* → Run workflow with **release** ticked.

---
## Legacy: Humanizer 2.x (Python)

Finds AI-sounding paragraphs in a document and rewrites only those, with deterministic non-AI methods
(no LLM, no cloud, works offline). Reads docx, pdf, pptx, xlsx, html, epub, odt, rtf, txt, md.

### Get the Windows exe (no Python needed on your PC, no admin)
The exe has to be built once on a Windows machine (a Linux box cannot produce it).
- **Easiest:** put this folder in a GitHub repo -> Actions tab -> "build-windows" -> Run workflow ->
  download the `Humanizer-Windows` artifact (Humanizer.exe, humanizer-cli.exe, Humanizer-Setup.exe).
- **Or** on any Windows PC with Python: double-click `build.bat`, take the files from `dist\`.

Run `Humanizer.exe` from anywhere (Downloads, a USB stick). Settings live in `%APPDATA%\Humanizer`.
`Humanizer-Setup.exe` is an optional per-user installer (Start menu shortcut, still no admin).
Unsigned exes can trigger Windows SmartScreen ("More info" -> "Run anyway") or antivirus false positives.

### Review screen (v2.1)
Open a document: it is shown with AI-likely paragraphs highlighted (red = very likely, yellow = likely), and a list on the
right ranks them. Each row has **Humanize** and **Undo**; click a row or a paragraph to jump between them.
**Open highlighted copy in Word** writes `name.review.docx` with highlights plus a Word comment (rank + score) on each
flagged paragraph and opens it in Word. **Save humanized document** writes the final file (untouched paragraphs keep
their formatting).

### Updates
The exe checks GitHub Releases at startup and offers **Update now**. It downloads the new exe, verifies its SHA-256
against `SHA256SUMS.txt`, swaps it in place (no admin) and restarts. Turn off with `{"check_updates": false}` in
`%APPDATA%\Humanizer\config.json`. Manual: Tools > Check for updates, or `humanizer-cli.exe --update`.
To publish a release: bump `VERSION` in `humanizer.py`, push, then Actions > build-windows > Run workflow with **release** ticked (or push a `v*` tag).

### Use
Command line:

    humanizer-cli.exe essay.docx -o essay.out.docx --target 0.2
    humanizer-cli.exe essay.pdf --detect-only
    humanizer-cli.exe essay.docx --detectors gptzero sapling    # needs keys (window: "API keys...")

### Make the detector smarter (the "learn" step)
    humanizer-cli.exe learn --scholar "your subject area" --n 400   # pre-2021 scholarly abstracts, OpenAlex
    humanizer-cli.exe learn --human my_old_essays\ --ai chatgpt_samples\
Human text recalibrates the "predictability" model; human+AI samples add learned phrase weights.
Needs real volume (hundreds of passages) - a handful of samples overfits.

### Limits (read this)
* The local score is a heuristic, not Turnitin/GPTZero. Only `--detectors` talks to real ones.
* Rule-based rewriting plateaus; very AI-flavoured text may stay above target. Edit by hand after.
* Citations, URLs, emails and quoted text are locked and never changed. Always proofread output.
