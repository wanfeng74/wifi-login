#!/usr/bin/env python3
"""把平台包按 cfg.json 的系列/机型展开成逐机型 AMR（发布用）。"""
import json, pathlib, re, sys

root = pathlib.Path(".")
cfg = json.loads((root / ".github/devices/cfg.json").read_text())
pkg = json.loads((root / "ui/package.json").read_text())
appid, ver = pkg["appid"], pkg["version"]
vn = ver.replace(".", "_")
out = root / "out"
models_dir = out / "models"
models_dir.mkdir(parents=True, exist_ok=True)

def safe(name):
    return re.sub(r"[\\/:*?\"<>|]", "_", name).strip()

pairs = []
for key, entry in cfg.items():
    artifact = entry["artifact"]
    groups = entry.get("groups") or [{"series": entry.get("series"), "models": entry.get("models", [])}]
    for g in groups:
        for m in g["models"]:
            pairs.append((key, artifact, g["series"], m))

missing, made = [], []
for key, artifact, series, model in pairs:
    src = out / f"{appid}.{vn}-{artifact}.amr"
    if not src.exists():
        missing.append(str(src))
        continue
    dst = models_dir / f"{safe(series)}-{safe(model)}.amr"
    dst.write_bytes(src.read_bytes())
    made.append(dst.name)

if missing:
    print("缺少平台包:", missing)
    sys.exit(1)
print(f"逐机型资产 {len(made)} 个:")
for n in sorted(made):
    print("  " + n)
with open(out / "models-index.json", "w") as f:
    json.dump([{"series": s, "model": m, "platform": k} for k, _, s, m in pairs], f, ensure_ascii=False, indent=2)
