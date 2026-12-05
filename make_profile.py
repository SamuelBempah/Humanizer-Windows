"""Build data/base_profile.json.gz from the Brown corpus (human-written, 500 samples).
Run once by the developer; the output ships inside the exe.
usage: python make_profile.py /path/to/brown_dir"""
import gzip, json, math, random, re, sys
from collections import Counter
from pathlib import Path
sys.path.insert(0, str(Path(__file__).parent))
from humanizer import words, build_counts, calibrate

src = Path(sys.argv[1])
paras = []
for f in sorted(src.glob("c[a-r][0-9][0-9]")):
    txt = f.read_text(errors="ignore")
    for block in re.split(r"\n\s*\n", txt):
        toks = [t.rsplit("/", 1)[0] for t in block.split() if "/" in t]
        s = " ".join(toks)
        s = re.sub(r" (n't|'s|'re|'ve|'ll|'d|'m)\b", r"\1", s)
        s = re.sub(r"``|''", '"', s)
        if len(words(s)) >= 40: paras.append(s)
random.Random(7).shuffle(paras)
cut = int(len(paras) * 0.9)
train, held = paras[:cut], paras[cut:]
uni, bi, n = build_counts(train, prune=2)
prof = {"uni": {k: v for k, v in uni.items() if v >= 2}, "bi": bi, "n": n}
prof.update(calibrate(prof, held))
out = Path(__file__).parent / "data" / "base_profile.json.gz"
out.parent.mkdir(exist_ok=True)
with gzip.open(out, "wt") as f: json.dump(prof, f, separators=(",", ":"))
print(f"paragraphs {len(paras)}  tokens {n}  uni {len(prof['uni'])}  bi {len(bi)}  -> {out} ({out.stat().st_size/1e6:.1f} MB)")
print("calibration", {k: prof[k] for k in ('lp_mean', 'lp_sd')})
