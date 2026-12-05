# Humanizer

Finds AI-sounding paragraphs in a document and rewrites only those, with deterministic non-AI methods
(no LLM, no cloud, works offline). Reads docx, pdf, pptx, xlsx, html, epub, odt, rtf, txt, md.

## Get the Windows exe (no Python needed on your PC, no admin)
The exe has to be built once on a Windows machine (a Linux box cannot produce it).
- **Easiest:** put this folder in a GitHub repo -> Actions tab -> "build-windows" -> Run workflow ->
  download the `Humanizer-Windows` artifact (Humanizer.exe, humanizer-cli.exe, Humanizer-Setup.exe).
- **Or** on any Windows PC with Python: double-click `build.bat`, take the files from `dist\`.

Run `Humanizer.exe` from anywhere (Downloads, a USB stick). Settings live in `%APPDATA%\Humanizer`.
`Humanizer-Setup.exe` is an optional per-user installer (Start menu shortcut, still no admin).
Unsigned exes can trigger Windows SmartScreen ("More info" -> "Run anyway") or antivirus false positives.

## Review screen (v2.1)
Open a document: it is shown with AI-likely paragraphs highlighted (red = very likely, yellow = likely), and a list on the
right ranks them. Each row has **Humanize** and **Undo**; click a row or a paragraph to jump between them.
**Open highlighted copy in Word** writes `name.review.docx` with highlights plus a Word comment (rank + score) on each
flagged paragraph and opens it in Word. **Save humanized document** writes the final file (untouched paragraphs keep
their formatting).

## Updates
The exe checks GitHub Releases at startup and offers **Update now**. It downloads the new exe, verifies its SHA-256
against `SHA256SUMS.txt`, swaps it in place (no admin) and restarts. Turn off with `{"check_updates": false}` in
`%APPDATA%\Humanizer\config.json`. Manual: Tools > Check for updates, or `humanizer-cli.exe --update`.
To publish a release: bump `VERSION` in `humanizer.py`, push, then Actions > build-windows > Run workflow with **release** ticked (or push a `v*` tag).

## Use
Command line:

    humanizer-cli.exe essay.docx -o essay.out.docx --target 0.2
    humanizer-cli.exe essay.pdf --detect-only
    humanizer-cli.exe essay.docx --detectors gptzero sapling    # needs keys (window: "API keys...")

## Make the detector smarter (the "learn" step)
    humanizer-cli.exe learn --scholar "your subject area" --n 400   # pre-2021 scholarly abstracts, OpenAlex
    humanizer-cli.exe learn --human my_old_essays\ --ai chatgpt_samples\
Human text recalibrates the "predictability" model; human+AI samples add learned phrase weights.
Needs real volume (hundreds of passages) - a handful of samples overfits.

## Limits (read this)
* The local score is a heuristic, not Turnitin/GPTZero. Only `--detectors` talks to real ones.
* Rule-based rewriting plateaus; very AI-flavoured text may stay above target. Edit by hand after.
* Citations, URLs, emails and quoted text are locked and never changed. Always proofread output.
