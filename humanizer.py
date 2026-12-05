#!/usr/bin/env python3
"""
Humanizer - finds AI-sounding passages in a document and rewrites ONLY those,
using deterministic, non-AI methods. No LLM, no cloud service required.

  Humanizer.exe                         -> opens the window
  humanizer.exe report.docx             -> command line
  humanizer.exe report.docx --detect-only
  humanizer.exe learn --scholar "machine learning education" --n 400
  humanizer.exe learn --human my_old_essays/ --ai chatgpt_samples/

How it works
  detect : stylometric features (sentence-length burstiness, stock AI phrasing,
           connector density, vocabulary variety, em-dash / tricolon habits)
           + a word-bigram "predictability" model of human text
           + (optional) log-odds model learned from YOUR human/AI samples
           + (optional) real detector APIs: GPTZero, Sapling, Originality, Winston
  rewrite: phrase/word swaps, contractions, clause reordering, sentence split /
           merge, dash removal - generated N ways, the lowest-scoring candidate
           that still preserves the meaning is kept. Citations, URLs, quotes are
           locked and never altered.
  learn  : improves the detector from human text (scholarly abstracts published
           before 2021, via OpenAlex, or your own files) and optional AI samples.

No guarantees: detectors disagree and change. Read the output yourself.
"""
from __future__ import annotations
import argparse, zlib, gzip, json, math, os, queue, random, re, statistics, sys, threading, zipfile
from collections import Counter
from pathlib import Path
from types import SimpleNamespace

APP = "Humanizer"
SENT_RE = re.compile(r'(?<=[.!?])\s+(?=[A-Z"“(\[§])')
WORD_RE = re.compile(r"[A-Za-z']+")
def sentences(t): return [s for s in SENT_RE.split(t.strip()) if s]
def words(t): return WORD_RE.findall(t.lower())

def resource(p):
    return Path(getattr(sys, "_MEIPASS", Path(__file__).parent)) / p

def user_dir() -> Path:
    base = os.getenv("APPDATA") or os.getenv("XDG_CONFIG_HOME") or (Path.home() / ".config")
    d = Path(base) / APP; d.mkdir(parents=True, exist_ok=True); return d

def load_config() -> dict:
    f = user_dir() / "config.json"
    return json.loads(f.read_text()) if f.exists() else {}

def get_key(name):  # env var wins, then config.json (plain text, in your user folder)
    return os.getenv(name) or load_config().get(name)

# ======================================================================= loaders
class Doc:
    def __init__(self, path, kind, paras, handle=None, refs=None):
        self.path, self.kind, self.paras, self.handle, self.refs = path, kind, paras, handle, refs or []

def _pdf_paragraphs(path):
    from pypdf import PdfReader
    out = []
    for page in PdfReader(path).pages:
        lines = [l.rstrip() for l in (page.extract_text() or "").split("\n") if l.strip()]
        if not lines: continue
        mx = max(len(l) for l in lines); cur = ""
        for i, l in enumerate(lines):
            if cur.endswith("-") and not cur.endswith(" -"): cur = cur[:-1] + l.lstrip()
            else: cur = (cur + " " + l.strip()).strip()
            ends = re.search(r"[.!?][\"”')]?$", l)
            if ends and len(l) < 0.75 * mx:
                out.append(cur); cur = ""
        if cur: out.append(cur)
    return out

def load(path: Path) -> Doc:
    ext = path.suffix.lower()
    if ext == ".docx":
        import docx
        d = docx.Document(path)
        refs = [p for p in d.paragraphs if p.text.strip()]
        for tb in d.tables:
            for row in tb.rows:
                for c in row.cells: refs += [p for p in c.paragraphs if p.text.strip()]
        return Doc(path, "docx", [p.text for p in refs], d, refs)
    if ext == ".pptx":
        from pptx import Presentation
        pr = Presentation(path); refs = []
        for s in pr.slides:
            for sh in s.shapes:
                if sh.has_text_frame:
                    refs += [p for p in sh.text_frame.paragraphs if "".join(r.text for r in p.runs).strip()]
        return Doc(path, "pptx", ["".join(r.text for r in p.runs) for p in refs], pr, refs)
    if ext in (".xlsx", ".xlsm"):
        import openpyxl
        wb = openpyxl.load_workbook(path)
        refs = [c for ws in wb for row in ws.iter_rows() for c in row
                if isinstance(c.value, str) and len(c.value.split()) > 15 and not c.value.startswith("=")]
        return Doc(path, "xlsx", [c.value for c in refs], wb, refs)
    if ext == ".pdf":
        paras = _pdf_paragraphs(path)
        if sum(len(p) for p in paras) < 50:
            raise SystemExit("This PDF has no text layer (scanned). OCR it first, then retry.")
        return Doc(path, "pdf", paras)
    if ext in (".html", ".htm"):
        from bs4 import BeautifulSoup
        soup = BeautifulSoup(path.read_text(errors="ignore"), "html.parser")
        refs = [t for t in soup.find_all(["p", "li"]) if t.get_text(strip=True) and not t.find(["p", "li"])]
        return Doc(path, "html", [t.get_text() for t in refs], soup, refs)
    if ext == ".epub":
        from bs4 import BeautifulSoup
        paras = []
        with zipfile.ZipFile(path) as z:
            for n in sorted(z.namelist()):
                if n.endswith((".xhtml", ".html", ".htm")):
                    s = BeautifulSoup(z.read(n), "html.parser")
                    paras += [p.get_text() for p in s.find_all("p") if p.get_text(strip=True)]
        return Doc(path, "epub", paras)
    if ext == ".odt":
        with zipfile.ZipFile(path) as z: x = z.read("content.xml").decode("utf8", "ignore")
        ps = [re.sub(r"<[^>]+>", "", m) for m in re.findall(r"<text:[ph][ >].*?</text:[ph]>", x, re.S)]
        return Doc(path, "odt", [p.strip() for p in ps if p.strip()])
    if ext == ".rtf":
        t = path.read_text(errors="ignore")
        t = re.sub(r"\\par[d]?", "\n", t); t = re.sub(r"\\[a-z]+-?\d* ?|[{}]", "", t)
        return Doc(path, "rtf", [p.strip() for p in t.split("\n") if p.strip()])
    if ext == ".doc":
        raise SystemExit("Old .doc files are not supported. Open in Word and Save As .docx.")
    t = path.read_text(errors="ignore")
    return Doc(path, "txt", [p.strip() for p in re.split(r"\n\s*\n", t) if p.strip()])

def save(doc: Doc, new_paras, out: Path):
    if doc.refs and out.suffix.lower() == doc.path.suffix.lower():
        for ref, txt in zip(doc.refs, new_paras):
            if doc.kind == "docx":
                if ref.runs:
                    ref.runs[0].text = txt
                    for r in ref.runs[1:]: r.text = ""
                else: ref.text = txt
            elif doc.kind == "pptx":
                ref.runs[0].text = txt
                for r in ref.runs[1:]: r.text = ""
            elif doc.kind == "xlsx": ref.value = txt
            elif doc.kind == "html": ref.string = txt
        if doc.kind == "html": out.write_text(str(doc.handle))
        else: doc.handle.save(out)
    elif out.suffix.lower() == ".docx":
        import docx
        d = docx.Document()
        for p in new_paras: d.add_paragraph(p)
        d.save(out)
    else:
        out.write_text("\n\n".join(new_paras), encoding="utf8")

# ============================================= reference model (learned stats)
def build_counts(paras, prune=1):
    uni, bi, n = Counter(), Counter(), 0
    for p in paras:
        w = words(p); n += len(w); uni.update(w); bi.update(f"{a} {b}" for a, b in zip(w, w[1:]))
    if prune > 1: bi = Counter({k: v for k, v in bi.items() if v >= prune})
    return uni, bi, n

def log_ppl(toks, P):
    uni, bi, N = P["uni"], P["bi"], P["n"]; V = len(uni) + 1
    lp = 0.0
    for a, b in zip(toks, toks[1:]):
        pu = (uni.get(b, 0) + 0.5) / (N + 0.5 * V)
        ca = uni.get(a, 0)
        pb = bi.get(f"{a} {b}", 0) / ca if ca else 0.0
        lp += math.log(0.7 * pb + 0.3 * pu)
    return -lp / max(len(toks) - 1, 1)

def calibrate(P, held):
    vals = []
    for p in held:
        w = words(p)
        for i in range(0, len(w) - 40, 60): vals.append(log_ppl(w[i:i + 60], P))
    if len(vals) < 5: return {}
    return {"lp_mean": statistics.mean(vals), "lp_sd": statistics.pstdev(vals) or 1.0}

_PROFILE = None
def profile(reload=False):
    global _PROFILE
    if _PROFILE is not None and not reload: return _PROFILE
    P = {}
    f = resource("data/base_profile.json.gz")
    if f.exists():
        with gzip.open(f, "rt") as fh: P = json.load(fh)
    L = user_dir() / "learned.json"
    if L.exists():
        try:
            lr = json.loads(L.read_text())
            if P:
                for k in ("uni", "bi"):
                    c = Counter(P[k]); c.update(lr.get(k, {})); P[k] = dict(c)
                P["n"] += lr.get("n", 0)
            for k in ("lp_mean", "lp_sd"):
                if k in lr: P[k] = lr[k]
            if "lo" in lr: P["lo"] = lr["lo"]
        except Exception as e:
            print("warning: learned.json unreadable:", e, file=sys.stderr)
    _PROFILE = P; return P

def ngrams(toks):
    return [" ".join(toks[i:i + n]) for n in (2, 3) for i in range(len(toks) - n + 1)]

def learn_from(human, ai, log=print):
    """human, ai: lists of paragraph strings. Updates learned.json in the user folder."""
    L = user_dir() / "learned.json"
    cur = json.loads(L.read_text()) if L.exists() else {}
    human = [h for h in human if len(words(h)) >= 20]
    ai = [a for a in ai if len(words(a)) >= 20]
    if human:
        random.Random(1).shuffle(human)
        cut = max(1, int(len(human) * 0.85)); train, held = human[:cut], human[cut:]
        uni, bi, n = build_counts(train, prune=2 if len(train) > 200 else 1)
        c = Counter(cur.get("uni", {})); c.update(uni); cur["uni"] = dict(c)
        c = Counter(cur.get("bi", {})); c.update(bi); cur["bi"] = dict(c)
        cur["n"] = cur.get("n", 0) + n
        tmp = dict(profile(True)); tmp["uni"] = dict(Counter(tmp.get("uni", {})) + Counter(uni))
        tmp["bi"] = dict(Counter(tmp.get("bi", {})) + Counter(bi)); tmp["n"] = tmp.get("n", 0) + n
        cal = calibrate(tmp, held)
        cur.update(cal)
        log(f"learned from {len(human)} human passages ({n} words)" + (" - recalibrated" if cal else ""))
    if human and ai:
        H = Counter(); A = Counter()
        for p in human: H.update(ngrams(words(p)))
        for p in ai: A.update(ngrams(words(p)))
        nH, nA = sum(H.values()), sum(A.values()); a0 = 500.0; lo = {}
        for g in set(H) | set(A):
            yh, ya = H[g], A[g]
            if yh + ya < 3: continue
            aw = a0 * (yh + ya) / (nH + nA)
            d = (math.log((ya + aw) / (nA + a0 - ya - aw)) - math.log((yh + aw) / (nH + a0 - yh - aw)))
            z = d / math.sqrt(1 / (ya + aw) + 1 / (yh + aw))
            if abs(z) >= 2: lo[g] = round(d, 3)
        top = dict(sorted(lo.items(), key=lambda kv: -abs(kv[1]))[:8000])
        cur["lo"] = top
        log(f"learned {len(top)} AI-vs-human phrase weights from {len(ai)} AI and {len(human)} human passages")
    elif ai and not human:
        log("AI samples need human samples too (to compare against). Skipped AI side.")
    L.write_text(json.dumps(cur)); profile(True)

def fetch_scholar(query, n, log=print):
    """Human-written reference text: scholarly abstracts published up to mid-2021 (before
    LLM text was common) from the OpenAlex API (free, no key)."""
    import requests
    out, cursor = [], "*"
    while len(out) < n and cursor:
        r = requests.get("https://api.openalex.org/works", timeout=60, params={
            "search": query, "per-page": 100, "cursor": cursor,
            "filter": "to_publication_date:2021-06-30,has_abstract:true,language:en",
            "select": "abstract_inverted_index"})
        r.raise_for_status(); j = r.json()
        for w in j["results"]:
            inv = w.get("abstract_inverted_index") or {}
            pos = {i: word for word, idx in inv.items() for i in idx}
            txt = " ".join(pos[i] for i in sorted(pos))
            if len(words(txt)) >= 40: out.append(txt)
        cursor = j["meta"].get("next_cursor")
        log(f"  fetched {len(out)}/{n} abstracts")
        if not j["results"]: break
    return out[:n]

def read_samples(paths):
    out = []
    for p in paths:
        p = Path(p)
        files = [f for f in p.rglob("*") if f.is_file()] if p.is_dir() else [p]
        for f in files:
            try: out += load(f).paras
            except BaseException as e: print(f"  skip {f.name}: {e}", file=sys.stderr)
    return out

# =========================================================== local AI detector
AI_PHRASES = [
 "delve", "tapestry", "testament to", "in today's", "it is important to note", "it's important to note",
 "it is worth noting", "it's worth noting", "in conclusion", "moreover", "furthermore", "additionally",
 "navigate the", "navigating the", "landscape", "multifaceted", "underscore", "pivotal", "crucial",
 "leverage", "foster", "realm", "in the ever-evolving", "ever-evolving", "plays a vital role",
 "plays a crucial role", "a myriad of", "myriad", "seamless", "holistic", "comprehensive", "robust",
 "shed light", "paves the way", "not only", "embark", "intricate", "in essence", "game-changer",
 "unlock", "harness", "stands as", "serves as", "rich tapestry", "valuable insights", "underscores the",
 "highlights the importance", "it is essential", "in summary", "overall,", "a wide range of",
 "a variety of", "plethora", "paramount", "interplay", "nuanced", "cutting-edge", "transformative",
 "meticulous", "commendable", "invaluable", "vibrant", "bustling", "beacon", "elevate", "streamline",
]
CONNECTORS = {"however", "therefore", "thus", "consequently", "moreover", "furthermore",
              "additionally", "nevertheless", "hence", "overall", "ultimately", "importantly",
              "notably", "similarly", "likewise", "in", "by", "while"}
STRICT_CONN = CONNECTORS - {"in", "by", "while"}

def features(text):
    ss = sentences(text); ws = words(text); low = text.lower()
    lens = [len(words(s)) for s in ss] or [len(ws)]
    mean = statistics.mean(lens); cv = statistics.pstdev(lens) / mean if mean else 0
    f = {}
    f["burst"] = max(0.0, 1 - min(cv / 0.6, 1)) if len(ss) > 2 else 0.35
    f["phrase"] = min(sum(low.count(p) for p in AI_PHRASES) / max(len(ws) / 20, 1), 1)
    f["conn"] = min(sum(1 for s in ss if words(s)[:1] and words(s)[0] in STRICT_CONN) / max(len(ss), 1) / 0.3, 1)
    ttr = len(set(ws)) / len(ws)
    f["ttr"] = max(0.0, min((ttr - 0.45) / 0.3, 1)) if len(ws) > 60 else 0.5
    f["long"] = 1 if mean > 24 else (mean - 14) / 10 if mean > 14 else 0
    f["nocontr"] = 0 if re.search(r"\b\w+'(t|s|re|ve|ll|d|m)\b", text) else 1
    f["nofp"] = 0 if re.search(r"\b(I|my|we|our|me)\b", text) else 1
    tri = len(re.findall(r"\b\w+, \w+(?: \w+)?,? (?:and|or) \w+", text))
    f["habit"] = min((text.count("—") * 2 + text.count(" – ") * 2 + tri + low.count("not only")
                      + len(re.findall(r"\bnot (?:just|only) .{3,60}?\bbut\b", low))) / max(len(ss), 1) / 0.5, 1)
    P = profile()
    f["pred"] = 0.5
    if P.get("lp_mean") and len(ws) >= 25:
        z = (P["lp_mean"] - log_ppl(ws, P)) / P["lp_sd"]   # >0: more predictable than human text
        f["pred"] = min(max(z / 3, 0), 1)
    f["nb"] = None
    if P.get("lo") and len(ws) >= 15:
        g = ngrams(ws); s = sum(P["lo"].get(x, 0) for x in g) / max(len(g), 1)
        f["nb"] = 0.5 + 0.5 * math.tanh(s * 6)
    return f

def local_score(text):
    if len(words(text)) < 12: return 0.0
    f = features(text)
    s = (0.24 * f["burst"] + 0.24 * f["phrase"] + 0.12 * f["conn"] + 0.06 * f["ttr"] + 0.07 * f["long"]
         + 0.05 * f["nocontr"] + 0.04 * f["nofp"] + 0.06 * f["habit"] + 0.12 * f["pred"])
    if f["nb"] is not None: s = 0.75 * s + 0.25 * f["nb"]
    return round(min(max(s, 0), 1), 3)

# ======================================================== external detector APIs
def _post(url, **kw):
    import requests
    r = requests.post(url, timeout=90, **kw); r.raise_for_status(); return r.json()

def gptzero(t):
    k = get_key("GPTZERO_API_KEY")
    if k: return _post("https://api.gptzero.me/v2/predict/text", headers={"x-api-key": k},
                       json={"document": t})["documents"][0]["completely_generated_prob"]
def sapling(t):
    k = get_key("SAPLING_API_KEY")
    if k: return _post("https://api.sapling.ai/api/v1/aidetect", json={"key": k, "text": t})["score"]
def originality(t):
    k = get_key("ORIGINALITY_API_KEY")
    if k: return _post("https://api.originality.ai/api/v1/scan/ai", headers={"X-OAI-API-KEY": k},
                       json={"content": t})["score"]["ai"]
def winston(t):
    k = get_key("WINSTON_API_KEY")
    if k: return 1 - _post("https://api.gowinston.ai/v2/ai-content-detection",
                           headers={"Authorization": f"Bearer {k}"}, json={"text": t, "version": "latest"})["score"] / 100

EXTERNAL = {"gptzero": gptzero, "sapling": sapling, "originality": originality, "winston": winston}
KEYNAMES = {"gptzero": "GPTZERO_API_KEY", "sapling": "SAPLING_API_KEY",
            "originality": "ORIGINALITY_API_KEY", "winston": "WINSTON_API_KEY"}

def external_doc_scores(paras, names, log=print):
    """Score the whole document in ~1200-word chunks; return {detector: weighted mean}."""
    chunks, cur, n = [], [], 0
    for p in paras:
        cur.append(p); n += len(p.split())
        if n >= 1200: chunks.append(("\n\n".join(cur), n)); cur, n = [], 0
    if cur: chunks.append(("\n\n".join(cur), n))
    out = {}
    for name in names:
        tot = wsum = 0
        for text, w in chunks:
            try:
                v = EXTERNAL[name](text)
                if v is not None: tot += float(v) * w; wsum += w
            except Exception as e: log(f"  [warn] {name}: {e}")
        if wsum: out[name] = round(tot / wsum, 3)
    return out

# ============================================================ rewriting (no AI)
PROT = re.compile(r'https?://\S+|\b[\w.+-]+@[\w-]+\.[\w.]+|\([^()]*\b(?:19|20)\d{2}[a-z]?\)|'
                  r'\[\d+(?:\s*[,–-]\s*\d+)*\]|"[^"]{3,}"|“[^”]{3,}”')
def mask(t):
    items = []
    def r(m): items.append(m.group(0)); return f"§{len(items) - 1}§"
    return PROT.sub(r, t), items
def unmask(t, items):
    for i, s in enumerate(items): t = t.replace(f"§{i}§", s)
    return t
def intact(t, items): return all(t.count(f"§{i}§") == 1 for i in range(len(items)))

VERBS = [  # formal (base|3s|past|ing) -> alternatives
 ("utilize|utilizes|utilized|utilizing", ["use|uses|used|using"]),
 ("leverage|leverages|leveraged|leveraging", ["use|uses|used|using"]),
 ("facilitate|facilitates|facilitated|facilitating", ["help|helps|helped|helping"]),
 ("demonstrate|demonstrates|demonstrated|demonstrating", ["show|shows|showed|showing"]),
 ("indicate|indicates|indicated|indicating", ["show|shows|showed|showing", "suggest|suggests|suggested|suggesting"]),
 ("obtain|obtains|obtained|obtaining", ["get|gets|got|getting"]),
 ("require|requires|required|requiring", ["need|needs|needed|needing"]),
 ("attempt|attempts|attempted|attempting", ["try|tries|tried|trying"]),
 ("commence|commences|commenced|commencing", ["start|starts|started|starting", "begin|begins|began|beginning"]),
 ("enhance|enhances|enhanced|enhancing", ["improve|improves|improved|improving", "boost|boosts|boosted|boosting"]),
 ("ensure|ensures|ensured|ensuring", ["make sure|makes sure|made sure|making sure"]),
 ("assist|assists|assisted|assisting", ["help|helps|helped|helping"]),
 ("purchase|purchases|purchased|purchasing", ["buy|buys|bought|buying"]),
 ("foster|fosters|fostered|fostering", ["encourage|encourages|encouraged|encouraging", "build|builds|built|building"]),
 ("underscore|underscores|underscored|underscoring", ["highlight|highlights|highlighted|highlighting", "stress|stresses|stressed|stressing"]),
 ("emphasize|emphasizes|emphasized|emphasizing", ["stress|stresses|stressed|stressing"]),
 ("showcase|showcases|showcased|showcasing", ["show|shows|showed|showing"]),
 ("encompass|encompasses|encompassed|encompassing", ["cover|covers|covered|covering", "include|includes|included|including"]),
 ("necessitate|necessitates|necessitated|necessitating", ["call for|calls for|called for|calling for"]),
 ("mitigate|mitigates|mitigated|mitigating", ["reduce|reduces|reduced|reducing", "ease|eases|eased|easing"]),
 ("streamline|streamlines|streamlined|streamlining", ["simplify|simplifies|simplified|simplifying"]),
 ("delve|delves|delved|delving", ["dig|digs|dug|digging"]),
 ("elucidate|elucidates|elucidated|elucidating", ["explain|explains|explained|explaining"]),
 ("exacerbate|exacerbates|exacerbated|exacerbating", ["worsen|worsens|worsened|worsening"]),
 ("ascertain|ascertains|ascertained|ascertaining", ["find out|finds out|found out|finding out"]),
]
WORD_SWAPS = {
 "individuals": ["people"], "approximately": ["about", "around", "roughly"], "numerous": ["many", "plenty of"],
 "additional": ["more", "extra"], "sufficient": ["enough"], "typically": ["usually", "generally"],
 "primarily": ["mostly", "mainly"], "currently": ["now", "at the moment"], "regarding": ["about", "on"],
 "various": ["different", "several"], "essential": ["key", "needed"], "vital": ["key", "important"],
 "pivotal": ["key", "important"], "crucial": ["important", "key"], "paramount": ["vital", "critical"],
 "holistic": ["big-picture", "broad"], "robust": ["strong", "solid"], "comprehensive": ["thorough", "full", "broad"],
 "seamless": ["smooth"], "seamlessly": ["smoothly"], "multifaceted": ["complex", "many-sided"],
 "innovative": ["new"], "transformative": ["major", "big"], "intricate": ["detailed", "complex"],
 "meticulous": ["careful"], "meticulously": ["carefully"], "profound": ["deep", "big"], "invaluable": ["very useful"],
 "imperative": ["necessary", "vital"], "beneficial": ["helpful", "useful"], "substantial": ["large", "big"],
 "considerable": ["large", "sizable"], "subsequently": ["then", "later"], "myriad": ["many"],
 "plethora": ["lot", "range"], "endeavors": ["efforts"], "endeavor": ["effort"], "utmost": ["greatest"],
 "commendable": ["admirable", "praiseworthy"], "nuanced": ["subtle"], "vibrant": ["lively"],
 "particularly": ["especially", "in particular"],
 "demonstrable": ["clear"], "myriads": ["many"], "burgeoning": ["growing"], "ever-evolving": ["changing"],
 "cutting-edge": ["modern", "new"], "groundbreaking": ["pioneering", "new"], "thereby": ["so", "and so"],
}
PHRASES = [  # (regex, options)  - "" deletes
 (r"\bIt is (?:important|worth|essential|crucial) (?:to note|noting|to mention|to remember) that\s*", [""]),
 (r"\bIt's (?:important|worth) (?:to note|noting|to mention) that\s*", [""]),
 (r"\b(?:Notably|Importantly|Interestingly|Significantly|Crucially|Remarkably),\s+", [""]),
 (r"\bIn conclusion,?\s*", ["So, ", "All in all, ", "Overall, "]),
 (r"\bIn summary,?\s*", ["In short, ", "To sum up, "]),
 (r"\bMoreover,?\s*", ["Also, ", "On top of that, ", "Plus, "]),
 (r"\bFurthermore,?\s*", ["Also, ", "What's more, ", "And "]),
 (r"\bAdditionally,?\s*", ["Also, ", "And ", "Then there's the fact that "]),
 (r"\bIn addition,?\s*", ["Also, ", "And "]),
 (r"\bHowever,?\s*", ["But ", "Still, ", "That said, "]),
 (r"\bNevertheless,?\s*", ["Still, ", "Even so, "]),
 (r"\bConsequently,?\s*", ["So ", "As a result, "]),
 (r"\bTherefore,?\s*", ["So ", "That's why "]),
 (r"\bThus,?\s*", ["So ", ""]),
 (r"\bHence,?\s*", ["So ", ""]),
 (r"\bUltimately,?\s*", ["In the end, ", ""]),
 (r"\bSimilarly,?\s*", ["Likewise, ", "In the same way, "]),
 (r"\bFor example,?\s*", ["For instance, ", "Take this: "]),
 (r"\bdelve(s?) into\b", ["look at", "dig into", "explore"]),
 (r"\bplays? an? (?:vital|crucial|pivotal|key|important|significant) role in\b", ["matters for", "is central to"]),
 (r"\ba myriad of\b", ["many", "lots of"]), (r"\ba plethora of\b", ["lots of", "a range of"]),
 (r"\ba wide range of\b", ["many", "all sorts of"]), (r"\ba variety of\b", ["several", "different"]),
 (r"\ba number of\b", ["several", "some", "a few"]), (r"\bthe majority of\b", ["most"]),
 (r"\ba large number of\b", ["many", "lots of"]), (r"\bin order to\b", ["to"]),
 (r"\bdue to the fact that\b", ["because"]), (r"\bin spite of the fact that\b", ["although"]),
 (r"\bin the event that\b", ["if"]), (r"\bat this point in time\b", ["now"]),
 (r"\bfor the purpose of\b", ["for", "to"]), (r"\bprior to\b", ["before"]), (r"\bsubsequent to\b", ["after"]),
 (r"\bwith (?:regard|respect) to\b", ["about", "on"]), (r"\bin terms of\b", ["for", "when it comes to"]),
 (r"\b(?:is|are) able to\b", ["can"]), (r"\bhas the potential to\b", ["could", "may"]),
 (r"\bhave the potential to\b", ["could", "may"]), (r"\bon the other hand,?\s*", ["but ", "then again, "]),
 (r"\bin today's (?:[a-z-]+ ){0,3}(?:world|age|era|landscape|society)\b",
  ["today", "these days", "now"]),
 (r"\bin the ever-evolving (?:landscape|world|field) of\b", ["in"]),
 (r"\bin the realm of\b", ["in", "within"]), (r"\bthe landscape of\b", ["the world of", "the field of"]),
 (r"\bstands as a testament to\b", ["proves", "shows"]), (r"\ba testament to\b", ["proof of", "a sign of"]),
 (r"\bserves as an?\b", ["is a", "works as a"]), (r"\bnavigat(?:e|es|ing) the complexities of\b", ["dealing with", "handling"]),
 (r"\bshed(?:s)? light on\b", ["explain", "clarify", "show"]), (r"\bpaves? the way for\b", ["opens the door to", "makes room for"]),
 (r"\bvaluable insights?\b", ["useful findings", "helpful detail"]), (r"\brich tapestry\b", ["mix", "variety"]),
 (r"\bit is essential to\b", ["we need to", "you have to"]), (r"\bplays? a key role\b", ["matters"]),
 (r"\bin light of\b", ["given", "because of"]), (r"\bin the context of\b", ["in", "within"]),
 (r"\bwith that being said,?\s*", ["Still, ", "That said, "]), (r"\bneedless to say,?\s*", [""]),
]
VERB_RES = [(re.compile(rf"\b{re.escape(f)}\b", re.I), i, [a for a in (x.split('|') for x in alts)])
            for formal, alts in VERBS for i, f in enumerate(formal.split("|"))]
CONTRACT = [(r"\bdo not\b", "don't"), (r"\bdoes not\b", "doesn't"), (r"\bdid not\b", "didn't"), (r"\bis not\b", "isn't"),
            (r"\bare not\b", "aren't"), (r"\bwas not\b", "wasn't"), (r"\bcannot\b", "can't"), (r"\bwill not\b", "won't"),
            (r"\bit is\b", "it's"), (r"\bthat is\b", "that's"), (r"\bthey are\b", "they're"), (r"\bwe are\b", "we're"),
            (r"\bwould not\b", "wouldn't"), (r"\bcould not\b", "couldn't"), (r"\bshould not\b", "shouldn't"),
            (r"\bthere is\b", "there's"), (r"\bhave not\b", "haven't"), (r"\bhas not\b", "hasn't"),
            (r"\bwe have\b", "we've"), (r"\bthey have\b", "they've"), (r"\bI am\b", "I'm"), (r"\bwhat is\b", "what's")]
SAFE_LEAD = {"the", "this", "it", "they", "we", "these", "those", "there", "a", "an", "our", "its", "their",
             "he", "she", "that", "such", "some", "many", "most", "you"}
ABBR = {"e.g", "i.e", "vs", "etc", "cf", "al", "fig", "eq", "no", "dr", "mr", "mrs", "ms", "prof", "approx"}

def _case(old, new):
    return new[:1].upper() + new[1:] if old[:1].isupper() and new else new

def _swap(text, rng, strength):
    for pat, opts in PHRASES:
        def sub(m, opts=opts):
            if rng.random() > strength: return m.group(0)
            r = rng.choice(opts)
            if not r: return ""
            before = m.string[:m.start()].rstrip()
            if before and before[-1] not in ".!?:\n" and not r.startswith("I "): return r[:1].lower() + r[1:]
            return _case(m.group(0), r)
        text = re.sub(pat, sub, text, flags=re.I)
    for rx, idx, alts in VERB_RES:
        text = rx.sub(lambda m, alts=alts, idx=idx: _case(m.group(0), rng.choice(alts)[idx])
                      if rng.random() <= strength else m.group(0), text)
    def wsub(m):
        w = m.group(0); opts = WORD_SWAPS.get(w.lower())
        return _case(w, rng.choice(opts)) if opts and rng.random() <= strength else w
    return re.sub(r"\b[A-Za-z][A-Za-z-]+\b", wsub, text)

def _dashes(text, rng):
    return re.sub(r"\s*—\s*|\s+–\s+|\s+-\s+", ", ", text)

SUBS = "Because|Although|Though|While|Since|Whereas|Unless|When"
def _reorder(s, rng):
    m = re.match(rf"^({SUBS}) ([^,;]{{12,}}), ({'|'.join(SAFE_LEAD)}) ([^,;]*?)([.!?])$", s, re.I)
    if m and rng.random() < 0.6:
        return f"{m[3].capitalize()} {m[4]} {m[1].lower()} {m[2]}{m[5]}"
    m = re.match(rf"^({'|'.join(SAFE_LEAD)}) ([^,;]*?), ({SUBS.lower()}) ([^,;]{{12,}})([.!?])$", s, re.I)
    if m and rng.random() < 0.6:
        return f"{m[3].capitalize()} {m[4]}, {m[1].lower()} {m[2]}{m[5]}"
    return s

SPLIT_RE = re.compile(r",\s+(which|and|but|so|because)\s+(?=(\w+))", re.I)
SUBJ = {"the", "this", "it", "they", "we", "these", "those", "there", "he", "she", "i", "you", "our", "its",
        "their", "a", "an", "some", "many", "most", "such", "that"}
def _vary(ss, rng, strength):
    out = []; i = 0
    while i < len(ss):
        s = ss[i]; n = len(words(s))
        if n > 24 and rng.random() < strength:
            for m in SPLIT_RE.finditer(s):
                conj, nxt = m[1].lower(), m[2].lower()
                if conj != "which" and nxt not in SUBJ: continue
                head, tail = s[:m.start()].rstrip(",") + ".", s[m.end():]
                lead = {"which": "This ", "and": "", "but": "But ", "so": "So ", "because": "That's because "}[conj]
                tail = lead + (tail if lead else tail[:1].upper() + tail[1:])
                if len(words(head)) >= 6 and len(words(tail)) >= 5: out += [head, tail]; break
            else: out.append(s)
            i += 1; continue
        if ";" in s and n > 16 and rng.random() < 0.7:
            a, b = s.split(";", 1); b = b.strip()
            if b and len(words(b)) > 4: out += [a.strip() + ".", b[:1].upper() + b[1:]]; i += 1; continue
        if (n < 9 and i + 1 < len(ss) and len(words(ss[i + 1])) < 13 and rng.random() < 0.45):
            nxt = ss[i + 1]; w0 = words(nxt)[:1]
            if w0 and w0[0] in SAFE_LEAD and not s.endswith(("?", "!")):
                out.append(s.rstrip(".") + (", and " if rng.random() < 0.5 else "; ") + nxt[:1].lower() + nxt[1:])
                i += 2; continue
        out.append(s); i += 1
    return out

def _tidy(text):
    text = re.sub(r"(\b(?:Also|Plus|Still|And|But|So),)(\s+[^.!?]*[.!?]\s+)\1", lambda m: m[1] + m[2], text)
    text = re.sub(r"\s{2,}", " ", text)
    text = re.sub(r"\s+([,.;:!?])", r"\1", text)
    text = re.sub(r",\s*,", ",", text); text = re.sub(r"([.!?])\s*\.", r"\1", text)
    def cap(m):
        prev = re.search(r"(\w+(?:\.\w+)*)\.\s*$", text[:m.start(2)])
        if prev and prev[1].lower() in ABBR: return m[0]
        return m[1] + m[2].upper()
    text = re.sub(r"(^|[.!?]\s+)([a-z])", cap, text)
    return text.strip()

def rules_rewrite(text, rng, strength=0.8):
    text = _swap(text, rng, strength)
    text = _dashes(text, rng)
    for pat, rep in CONTRACT:
        text = re.sub(pat, lambda m, rep=rep: _case(m.group(0), rep) if rng.random() < 0.6 * strength + 0.2 else m.group(0),
                      text, flags=re.I if rep != "I'm" else 0)
    ss = [_reorder(s, rng) for s in sentences(_tidy(text))]
    return _tidy(" ".join(_vary(ss, rng, strength)))

STOPW = set("the a an and or but of to in on for with at by from as is are was were be been it this that these "
            "those i you he she we they not no which who whom what when where while also so such than then".split())
def _swappable():
    S = set(WORD_SWAPS)
    for formal, alts in VERBS:
        S.update(w for f in [formal] + alts for w in f.replace("|", " ").split())
    S.update(w for p in AI_PHRASES for w in words(p))
    for _, opts in PHRASES:
        S.update(w for o in opts for w in words(o))
    return S
SWAPPABLE = _swappable()
def content(t):  # words whose loss would change meaning (swappable wording is ignored)
    return {w for w in words(t) if len(w) > 3 and w not in STOPW and w not in SWAPPABLE}
def similarity(a, b):
    A, B = content(a), content(b)
    return len(A & B) / len(A | B) if A | B else 1.0

# ============================================================== orchestration
def worst(d): return max(d.values())

def humanize_paragraph(orig, cur, o):
    """Best-of-N rewrite of one paragraph. Returns (text, score_before, score_after)."""
    before = {"local": local_score(cur)}
    if before["local"] <= o.local_target: return cur, before, before
    best, best_s = cur, before["local"]
    for rnd in range(o.max_rounds):
        masked, items = mask(best); cands = []
        for k in range(o.candidates):
            rng = random.Random((o.seed or 0) * 100003 + zlib.crc32(orig.encode()) % 99991 + rnd * 131 + k)
            c = rules_rewrite(masked, rng, strength=0.55 + 0.45 * (k / max(o.candidates - 1, 1)))
            if not intact(c, items): continue
            c = unmask(c, items)
            if similarity(orig, c) < o.min_sim: continue
            if not 0.6 <= len(c) / max(len(orig), 1) <= 1.3: continue
            cands.append((local_score(c), c))
        if not cands: break
        s, c = min(cands)
        if s < best_s: best, best_s = c, s
        if best_s <= o.local_target: break
    return best, before, {"local": best_s}

def run_job(o, log=print, prog=lambda i, n: None):
    """Shared by CLI and GUI. o: namespace with input, output, detect_only, ..."""
    doc = load(Path(o.input)); n = len(doc.paras)
    log(f"Loaded {n} paragraphs ({doc.kind})")
    names = [d for d in o.detectors if get_key(KEYNAMES[d])]
    for d in o.detectors:
        if d not in names: log(f"  [skip] {d}: no API key set")
    o.local_target = o.target
    orig = list(doc.paras); cur = list(doc.paras); rep = []
    passes = 1 if o.detect_only else 1 + (o.external_passes if names else 0)
    for ps in range(passes):
        rep = []
        for i, (p0, p) in enumerate(zip(orig, cur)):
            prog(i + ps * n, n * passes)
            if len(words(p)) < o.min_words: rep.append(None); continue
            if o.detect_only:
                s = local_score(p); rep.append({"i": i, "before": s, "text": p})
                log(f"[{i:3}] {s:.2f} {'AI-like' if s > o.target else 'ok     '}  {p[:70]!r}"); continue
            new, b, a = humanize_paragraph(p0, p, o); cur[i] = new
            rep.append({"i": i, "before": b["local"], "after": a["local"], "old": p0, "new": new})
            log(f"[{i:3}] {b['local']:.2f} -> {a['local']:.2f}  {'rewritten' if new != p else 'unchanged'}")
        if names:
            ext = external_doc_scores(cur, names, log); log(f"Detector scores (pass {ps + 1}): {ext}")
            if not ext or worst(ext) <= o.target: break
            o.local_target = max(0.02, o.local_target - 0.07)
            if ps + 1 < passes: log(f"  Above target - tightening local target to {o.local_target:.2f} and re-running")
    whole = local_score("\n\n".join(cur))
    log(f"Whole-document local score: {whole:.2f} (target {o.target:.2f})")
    if o.report: Path(o.report).write_text(json.dumps([r for r in rep if r], indent=2))
    if o.detect_only: return None
    inp = Path(o.input)
    out = Path(o.output) if o.output else inp.with_name(f"{inp.stem}.humanized{inp.suffix if doc.refs or inp.suffix.lower() in ('.txt', '.md') else '.docx'}")
    save(doc, cur, out); log(f"Wrote {out}"); prog(1, 1)
    return out

def make_opts(**kw):
    d = dict(input=None, output=None, target=0.25, candidates=10, max_rounds=4, min_sim=0.55,
             detectors=[], external_passes=2, min_words=12, detect_only=False, seed=0, report=None)
    d.update(kw); return SimpleNamespace(**d)

# =================================================================== GUI
def run_gui():
    import tkinter as tk
    from tkinter import filedialog, messagebox, simpledialog, ttk
    root = tk.Tk(); root.title("Humanizer"); root.geometry("820x620")
    q = queue.Queue(); busy = threading.Event()
    v_in, v_out = tk.StringVar(), tk.StringVar()
    v_target, v_cand = tk.DoubleVar(value=0.25), tk.IntVar(value=10)
    v_det = {k: tk.BooleanVar(value=False) for k in EXTERNAL}
    f = ttk.Frame(root, padding=10); f.pack(fill="both", expand=True)
    ttk.Label(f, text="Document (docx, pdf, pptx, xlsx, html, epub, odt, rtf, txt, md...)").grid(row=0, column=0, columnspan=3, sticky="w")
    ttk.Entry(f, textvariable=v_in).grid(row=1, column=0, columnspan=2, sticky="ew")
    def pick_in():
        p = filedialog.askopenfilename()
        if p: v_in.set(p); v_out.set(str(Path(p).with_name(Path(p).stem + ".humanized" + (Path(p).suffix if Path(p).suffix.lower() in (".docx", ".pptx", ".xlsx", ".html", ".htm", ".txt", ".md") else ".docx"))))
    ttk.Button(f, text="Browse...", command=pick_in).grid(row=1, column=2, padx=4)
    ttk.Label(f, text="Save result as").grid(row=2, column=0, sticky="w", pady=(8, 0))
    ttk.Entry(f, textvariable=v_out).grid(row=3, column=0, columnspan=2, sticky="ew")
    ttk.Button(f, text="Browse...", command=lambda: v_out.set(filedialog.asksaveasfilename() or v_out.get())).grid(row=3, column=2, padx=4)
    ttk.Label(f, text="Target AI score (lower = stricter)").grid(row=4, column=0, sticky="w", pady=(8, 0))
    ttk.Scale(f, from_=0.05, to=0.6, variable=v_target, command=lambda _: lbl.config(text=f"{v_target.get():.2f}")).grid(row=5, column=0, sticky="ew")
    lbl = ttk.Label(f, text="0.25"); lbl.grid(row=5, column=1, sticky="w", padx=6)
    ttk.Label(f, text="Rewrite attempts per paragraph").grid(row=6, column=0, sticky="w", pady=(8, 0))
    ttk.Spinbox(f, from_=2, to=40, textvariable=v_cand, width=6).grid(row=7, column=0, sticky="w")
    df = ttk.LabelFrame(f, text="Also check with real detectors (needs API keys)"); df.grid(row=8, column=0, columnspan=3, sticky="ew", pady=8)
    for i, k in enumerate(EXTERNAL): ttk.Checkbutton(df, text=k, variable=v_det[k]).grid(row=0, column=i, padx=8)
    def keys():
        w = tk.Toplevel(root); w.title("Detector API keys"); cfg = load_config(); ents = {}
        for i, (k, env) in enumerate(KEYNAMES.items()):
            ttk.Label(w, text=k).grid(row=i, column=0, padx=6, pady=3); e = ttk.Entry(w, width=48, show="*"); e.insert(0, cfg.get(env, "")); e.grid(row=i, column=1); ents[env] = e
        def sv():
            cfg.update({k: e.get().strip() for k, e in ents.items() if e.get().strip()})
            (user_dir() / "config.json").write_text(json.dumps(cfg)); w.destroy()
        ttk.Label(w, text="Stored as plain text in your user profile folder.").grid(row=5, column=0, columnspan=2)
        ttk.Button(w, text="Save", command=sv).grid(row=6, column=1, sticky="e", pady=6)
    ttk.Button(df, text="API keys...", command=keys).grid(row=0, column=5, padx=12)
    bar = ttk.Progressbar(f); bar.grid(row=10, column=0, columnspan=3, sticky="ew", pady=4)
    log_t = tk.Text(f, height=16, state="disabled"); log_t.grid(row=11, column=0, columnspan=3, sticky="nsew")
    f.columnconfigure(0, weight=1); f.rowconfigure(11, weight=1)
    def log(m): q.put(("log", m))
    def work(fn):
        if busy.is_set(): return
        busy.set()
        def t():
            try: fn()
            except BaseException as e: log(f"ERROR: {e}")
            finally: busy.clear(); q.put(("done", None))
        threading.Thread(target=t, daemon=True).start()
    def go(detect_only):
        if not v_in.get(): messagebox.showinfo("Humanizer", "Choose a document first."); return
        o = make_opts(input=v_in.get(), output=v_out.get() or None, target=round(v_target.get(), 2), candidates=v_cand.get(),
                      detectors=[k for k, v in v_det.items() if v.get()], detect_only=detect_only)
        work(lambda: run_job(o, log, lambda i, n: q.put(("p", i / max(n, 1) * 100))))
    def learn():
        hd = filedialog.askdirectory(title="Folder of YOUR human-written files (cancel to skip)")
        ad = filedialog.askdirectory(title="Folder of AI-generated samples (cancel to skip)")
        sq = simpledialog.askstring("Scholar", "Optional: topic to fetch human-written scholarly abstracts for\n(e.g. 'climate economics'). Needs internet.") or ""
        def job():
            h = read_samples([hd]) if hd else []; a = read_samples([ad]) if ad else []
            if sq.strip(): h += fetch_scholar(sq.strip(), 300, log)
            if not h and not a: log("Nothing to learn from."); return
            learn_from(h, a, log); log("Done. Detector updated.")
        work(job)
    bf = ttk.Frame(f); bf.grid(row=9, column=0, columnspan=3, sticky="ew")
    ttk.Button(bf, text="Check only", command=lambda: go(True)).pack(side="left", padx=4)
    ttk.Button(bf, text="Humanize", command=lambda: go(False)).pack(side="left", padx=4)
    ttk.Button(bf, text="Learn from samples / scholar...", command=learn).pack(side="right", padx=4)
    def poll():
        try:
            while True:
                k, v = q.get_nowait()
                if k == "log":
                    log_t.config(state="normal"); log_t.insert("end", v + "\n"); log_t.see("end"); log_t.config(state="disabled")
                elif k == "p": bar["value"] = v
        except queue.Empty: pass
        root.after(100, poll)
    poll(); root.mainloop()

# =================================================================== CLI
def main(argv=None):
    if sys.stdout is None: sys.stdout = open(os.devnull, 'w')   # windowed exe has no console
    if sys.stderr is None: sys.stderr = open(os.devnull, 'w')
    argv = sys.argv[1:] if argv is None else argv
    if not argv: return run_gui()
    if argv[0] == "learn":
        ap = argparse.ArgumentParser(prog="humanizer learn")
        ap.add_argument("--human", nargs="*", default=[], help="files/folders of human-written text")
        ap.add_argument("--ai", nargs="*", default=[], help="files/folders of AI-generated text")
        ap.add_argument("--scholar", help="topic query; fetch pre-2021 scholarly abstracts (OpenAlex)")
        ap.add_argument("--n", type=int, default=300)
        a = ap.parse_args(argv[1:])
        h = read_samples(a.human); ai = read_samples(a.ai)
        if a.scholar: h += fetch_scholar(a.scholar, a.n)
        if not h and not ai: ap.error("give --human, --ai and/or --scholar")
        return learn_from(h, ai)
    ap = argparse.ArgumentParser(prog="humanizer", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("input"); ap.add_argument("-o", "--output")
    ap.add_argument("--target", type=float, default=0.25, help="max acceptable AI score 0-1 (default 0.25)")
    ap.add_argument("--candidates", type=int, default=10, help="rewrite attempts per paragraph per round")
    ap.add_argument("--max-rounds", type=int, default=4)
    ap.add_argument("--min-sim", type=float, default=0.55, help="min word overlap with the original (meaning guard)")
    ap.add_argument("--detectors", nargs="*", default=[], choices=list(EXTERNAL))
    ap.add_argument("--external-passes", type=int, default=2)
    ap.add_argument("--min-words", type=int, default=12)
    ap.add_argument("--detect-only", action="store_true")
    ap.add_argument("--seed", type=int, default=0)
    ap.add_argument("--report", help="write per-paragraph JSON report")
    o = ap.parse_args(argv)
    run_job(o)

if __name__ == "__main__":
    main()
