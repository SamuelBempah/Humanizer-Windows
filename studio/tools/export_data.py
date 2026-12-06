"""Export the Python engine's data tables + reference profile to JSON for the JS engine (single source of truth)."""
import gzip, json, sys
from pathlib import Path
root = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(root))
import humanizer as h
out = Path(__file__).resolve().parents[1] / "renderer" / "engine"
data = {
  "AI_PHRASES": h.AI_PHRASES, "STRICT_CONN": sorted(h.STRICT_CONN),
  "PHRASES": [[p, o] for p, o in h.PHRASES], "VERBS": [[f, a] for f, a in h.VERBS],
  "WORD_SWAPS": h.WORD_SWAPS, "CONTRACT": [[p, r] for p, r in h.CONTRACT],
  "SAFE_LEAD": sorted(h.SAFE_LEAD), "SUBJ": sorted(h.SUBJ), "ABBR": sorted(h.ABBR), "STOPW": sorted(h.STOPW),
}
(out / "data.json").write_text(json.dumps(data, ensure_ascii=False))
with gzip.open(root / "data" / "base_profile.json.gz", "rt") as f: prof = json.load(f)
(out / "profile.json").write_text(json.dumps(prof, separators=(",", ":")))
print({k: len(v) for k, v in data.items()}, "profile", len(prof["uni"]), len(prof["bi"]))
