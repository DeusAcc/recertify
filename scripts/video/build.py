# build.py — assembles docs/video/recertify-demo.mp4 (1920x1080, 2:10-2:15) from ONE real screen recording of the
# production install (scripts/video/take.cjs: frames in ~/.recertify-video/raw/t/<epoch-ms>.jpg, 1920x960; the app
# goes on top and the caption sits in a 120 px band below it, so it never covers a row;
# marks in raw/marks.tsv) plus title/end cards and the voice-over of the "Video script" table in
# docs/devpost/DEVPOST.md (edge-tts, synthetic voice, no faces). Cuts follow the marks (as Pullcord's build.py);
# a shot is lengthened with more real footage when its voice line is longer than the window.
# Run: <python with edge-tts> scripts/video/build.py   (voice cached in docs/video/voce; delete a clip to regenerate it)
#      scripts/video/build.py --frames   (key frames for review in ~/.recertify-video/frames)
import asyncio, collections, os, pathlib, re, subprocess, sys
from PIL import Image, ImageDraw, ImageFont
ROOT = pathlib.Path(__file__).resolve().parents[2]
RAW = pathlib.Path(os.environ.get("RCV_RAW", pathlib.Path.home() / ".recertify-video/raw"))
TMP = RAW / "_build"
VOCE = ROOT / "docs/video/voce"
OUT = ROOT / "docs/video/recertify-demo.mp4"
W, H, FPS = 1920, 1080, 30
AH = 960  # app frame height; H - AH = caption band
VOICE = "en-US-AndrewNeural"
BOLD = "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf"
F = lambda s: ImageFont.truetype(BOLD, s)
FR = lambda s: ImageFont.truetype("/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf", s)
NICE = ["nice", "-n", "19"]
ENC = ["-c:v", "libx264", "-preset", "medium", "-crf", "18", "-pix_fmt", "yuv420p", "-r", str(FPS), "-threads", "4"]
BG = (12, 16, 28)

marks = collections.defaultdict(dict)
for line in (RAW / "marks.tsv").read_text().splitlines():
    take, label, ms = line.split("\t")
    marks[take][label] = int(ms)  # last run wins
def M(label, off=0.0):
    return marks["t"][label] + int(off * 1000)

# One row of the video script per segment. p = pieces [(a, b)] on the capture clock, joined with jump cuts (the
# demo-data load and the Rovo wait are cut); the last piece is lengthened with more real footage when the voice line
# (v = row of the table) needs it. cap = caption in the band below the app, whole scene (ASCII, <= 34 chars).
CAP2 = os.environ.get("CAP2", "Broad grants, reported once")  # the banner as it reads in the take
SEGS = [
    dict(card="Who has access to Payments?|Who approved it?|What did you remove last quarter?", dur=7.0, v=0),
    dict(p=[(M("start", 0.5), M("load", 2.5)), (M("loaded", -1.0), M("loaded", 2.0))], v=1, cap="One click: Load demo data"),
    dict(p=[(M("campaign", -0.3), M("banner", 4.0))], v=2, cap=CAP2),
    dict(p=[(M("review", -0.6), M("file", -0.4), "Access path, last activity, risks"), (M("file", -0.4), M("filed", 0.0), "One admin ticket for the grant")], v=3),
    dict(p=[(M("filter", -0.6), M("filter", 2.4)), (M("dialog", -0.8), M("revoked-ui", 1.0)), (M("ticket", -0.5), M("ticket", 2.0))], v=4, cap="Revoking needs a reason"),
    dict(p=[(M("rovo", -0.8), M("rovo", 2.5)), (M("agent", -2.0), M("agent", 1.0)), (M("type", -0.3), M("type", 3.0)), (M("sent", -1.0), M("sent", 0.8))],
         v=5, cap="Ask Rovo, beside the review"),
    # the row turns REVOKED by itself beside the chat (live refresh, a few seconds after Confirm), then Rovo answers.
    # Older takes without the "live" mark re-opened the review ("row").
    *([dict(p=[(M("card", -0.3), M("confirm", 1.0))], v=6, cap="Native Rovo confirmation card"),
       dict(p=[(M("live", -1.0), M("live", 7.0), "The review updates by itself"), (M("answered", -1.0), M("answered", 3.0), "Removed and verified gone")], v=7)]
      if marks["t"].get("live", 0) > marks["t"]["start"] else
      [dict(p=[(M("card", -0.3), M("confirm", 1.0), "Native Rovo confirmation card"), (M("answered", -3.0), M("answered", 3.0), "Removed and verified gone")], v=6),
       dict(p=[(M("row", -0.5), M("row", 6.0))], v=7, cap="Decided in chat, in the review")]),
    dict(p=[(M("q3", -0.3), M("q3", 5.0), "Last quarter: closed, 4/4"), (M("panel", -0.3), M("panel", 5.5), "Evidence for the auditor"),
            (M("broad", -1.5), M("broad", 3.5), "Evidence for the auditor"), (M("tree", -0.5), M("tree", 3.0), "Evidence for the auditor")], v=8),
    dict(card="Recertify|Access reviews, done where the access lives.|Forge app \u00b7 Runs on Atlassian", dur=6.0, v=9),
]

def voice_rows():
    md = (ROOT / "docs/devpost/DEVPOST.md").read_text().split("## Video script", 1)[1]
    return [r.strip("|").split("|")[2].strip().strip('"“”') for r in md.splitlines() if re.match(r"^\| \d+:\d\d", r)]

async def make_voice(rows):
    import edge_tts
    VOCE.mkdir(parents=True, exist_ok=True)
    for i, t in enumerate(rows):
        f = VOCE / f"{i:02d}.mp3"
        for _ in range(5):  # the service sometimes answers with no audio: retry
            if f.exists() and f.stat().st_size > 1000: break
            try: await edge_tts.Communicate(t, VOICE).save(str(f))
            except edge_tts.exceptions.NoAudioReceived: await asyncio.sleep(3)

def run(cmd):
    r = subprocess.run(NICE + cmd, capture_output=True, text=True)
    if r.returncode: raise SystemExit("ffmpeg failed: " + " ".join(cmd) + "\n" + r.stderr[-2000:])

def dur(p):
    return float(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(p)], capture_output=True, text=True).stdout)

FRAMES = None
def frames():
    global FRAMES
    if FRAMES is None: FRAMES = sorted((int(f.stem), f) for f in (RAW / "t").glob("*.jpg"))
    return FRAMES

def concat_list(a, b, name):
    fs = frames()
    start = max([i for i, (t, _) in enumerate(fs) if t <= a] or [0])
    sel = [fs[start]] + [x for x in fs[start + 1:] if x[0] < b]
    lines = ["ffconcat version 1.0"]
    for i, (t, f) in enumerate(sel):
        t0 = max(t, a); t1 = sel[i + 1][0] if i + 1 < len(sel) else b
        lines += [f"file '{f}'", f"duration {max(t1 - t0, 1) / 1000:.3f}"]
    lines.append(f"file '{sel[-1][1]}'")
    p = TMP / f"{name}.ffconcat"; p.write_text("\n".join(lines) + "\n")
    return p

def card_png(text, name):
    img = Image.new("RGB", (W, H), BG); d = ImageDraw.Draw(img); lines = text.split("|")
    big = lines[0] == "Recertify"
    fonts = [F(120), F(54), FR(36)] if big else [F(70)] * len(lines)
    cols = [(255, 255, 255), (122, 162, 255), (170, 178, 196)] if big else [(255, 255, 255)] * len(lines)
    y = H / 2 - sum(f.size * 1.5 for f in fonts) / 2
    for ln, f, c in zip(lines, fonts, cols):
        d.text(((W - d.textlength(ln, font=f)) / 2, y), ln, font=f, fill=c); y += f.size * 1.5
    p = TMP / f"{name}.png"; img.save(p); return p

def esc(s):
    # ASCII only and short: a multi-byte char (the old curly apostrophe) made drawtext drop the last letters.
    assert s.isascii() and len(s) <= 34 and "'" not in s, f"caption must be ASCII, <= 34 chars, no apostrophe: {s!r}"
    return s.replace("\\", "\\\\").replace(":", r"\:").replace(",", r"\,")

def caption(text):  # centred in the band below the app frame
    return (f",drawtext=fontfile={BOLD}:text='{esc(text)}':fontsize=44:fontcolor=white:"
            f"x=(w-text_w)/2:y={AH}+({H - AH}-text_h)/2")

def segment(i, s, vlen):
    out = TMP / f"seg{i:02d}.mp4"
    if "card" in s:
        d = max(s["dur"], vlen + 1.2)
        png = card_png(s["card"], f"card{i:02d}")
        run(["ffmpeg", "-y", "-loop", "1", "-t", f"{d}", "-i", str(png), "-vf", f"fps={FPS},format=yuv420p,fade=t=in:st=0:d=0.4,fade=t=out:st={d - 0.4}:d=0.4", *ENC, "-t", f"{d}", str(out)])
        return out
    # a piece is (a, b) or (a, b, caption): a caption of its own replaces the scene caption for that piece
    pieces = [tuple(x) + (s.get("cap"),) if len(x) == 2 else tuple(x) for x in s["p"]]
    have = sum(x[1] - x[0] for x in pieces) / 1000
    if have < vlen + 1.2:  # more real footage at the end of the last piece
        a, b, c = pieces[-1]; pieces[-1] = (a, b + int((vlen + 1.2 - have) * 1000), c)
    outs = []
    for k, (p0, p1, ctext) in enumerate(pieces):
        lst = concat_list(p0, p1, f"seg{i:02d}-{k}")
        o = TMP / f"seg{i:02d}-{k}.mp4"
        cap = caption(ctext) if ctext else ""
        bg = "0x%02X%02X%02X" % BG
        run(["ffmpeg", "-y", "-f", "concat", "-safe", "0", "-i", str(lst), "-vf", f"scale={W}:{AH}:flags=lanczos,pad={W}:{H}:0:0:color={bg},fps={FPS}{cap}", *ENC, "-t", f"{(p1 - p0) / 1000:.3f}", str(o)])
        outs.append(o)
    if len(outs) == 1: outs[0].rename(out)
    else:
        (TMP / f"seg{i:02d}.txt").write_text("".join(f"file '{o}'\n" for o in outs))
        run(["ffmpeg", "-y", "-f", "concat", "-safe", "0", "-i", str(TMP / f"seg{i:02d}.txt"), "-c", "copy", str(out)])
    return out

def main():
    TMP.mkdir(parents=True, exist_ok=True)
    rows = voice_rows(); asyncio.run(make_voice(rows))
    parts, voices, t, plan = [], [], 0.0, []
    for i, s in enumerate(SEGS):
        vlen = dur(VOCE / f"{s['v']:02d}.mp3") if "v" in s else 0.0
        out = segment(i, s, vlen); d = dur(out)
        if "v" in s: voices.append((s["v"], t + 0.4))
        plan.append(f"{i:02d}\t{t:6.2f}\t{d:5.2f}\tvoice {s.get('v')}\t{vlen:4.1f}")
        parts.append(out); t += d
    (TMP / "concat.txt").write_text("".join(f"file '{p}'\n" for p in parts))
    run(["ffmpeg", "-y", "-f", "concat", "-safe", "0", "-i", str(TMP / "concat.txt"), "-c", "copy", str(TMP / "video.mp4")])
    ins, fl = [], []
    for k, (v, at) in enumerate(voices):
        ins += ["-i", str(VOCE / f"{v:02d}.mp3")]; ms = int(at * 1000)
        fl.append(f"[{k}:a]aresample=48000,adelay={ms}|{ms}[a{k}]")
    fc = ";".join(fl) + ";" + "".join(f"[a{k}]" for k in range(len(voices))) + f"amix=inputs={len(voices)}:normalize=0,apad,atrim=0:{t:.3f}[a]"
    run(["ffmpeg", "-y", *ins, "-filter_complex", fc, "-map", "[a]", "-ac", "2", "-c:a", "pcm_s16le", str(TMP / "voice.wav")])
    OUT.parent.mkdir(parents=True, exist_ok=True)
    run(["ffmpeg", "-y", "-i", str(TMP / "video.mp4"), "-i", str(TMP / "voice.wav"), "-map", "0:v", "-map", "1:a", "-c:v", "copy",
         "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", "-shortest", str(OUT)])
    (TMP / "plan.tsv").write_text("\n".join(plan) + "\n")
    print("\n".join(plan)); print(f"{OUT} {dur(OUT):.2f}s")
    key_frames(plan)

def key_frames(plan=None):
    plan = plan or (TMP / "plan.tsv").read_text().splitlines()
    d = RAW.parent / "frames"; d.mkdir(parents=True, exist_ok=True)
    for row in plan:
        i, t0, ln = row.split("\t")[:3]
        for k, u in enumerate((0.3, 0.75)):
            subprocess.run(NICE + ["ffmpeg", "-v", "error", "-y", "-ss", f"{float(t0) + float(ln) * u:.2f}", "-i", str(OUT), "-frames:v", "1", str(d / f"{i}-{k}.jpg")], check=True)
    print("frames in", d)

if __name__ == "__main__":
    key_frames() if sys.argv[1:] == ["--frames"] else main()
