#!/usr/bin/env python3
"""应用市场按系列分发：同一平台只发一个包，不重复、不按机型拆分。

.github/devices/series.json 声明 系列 -> 平台；本脚本把共享平台的系列合并成一个资产，
文件名用共享该包的系列名连接（如 S系列-X5系列.amr）。
"""
import json
import pathlib
import re
import sys

root = pathlib.Path(".")
cfg = json.loads((root / ".github/devices/cfg.json").read_text())
series = json.loads((root / ".github/devices/series.json").read_text())["series"]
pkg = json.loads((root / "ui/package.json").read_text())
appid = pkg["appid"]
ver = pkg["version"]
vn = ver.replace(".", "_")
out = root / "out"
dst_dir = out / "series"
dst_dir.mkdir(parents=True, exist_ok=True)


def safe(name):
    return re.sub(r"[\\/:*?\"<>|]", "_", name).strip()


groups = {}
for item in series:
    groups.setdefault(item["platform"], []).append(item["name"])

missing = []
made = []
for platform, names in groups.items():
    if platform not in cfg:
        missing.append(platform + ": cfg.json 中没有该平台")
        continue
    src = out / (appid + "." + vn + "-" + cfg[platform]["artifact"] + ".amr")
    if not src.exists():
        missing.append(platform + ": 缺少 " + src.name)
        continue
    # 资产名必须是 ASCII：GitHub 上传会把非 ASCII 文件名截断成 "."，
    # 因此显式使用 cfg.json 里每个平台的 asset 字段。
    label = cfg[platform]["asset"]
    dst = dst_dir / (safe(label) + ".amr")
    dst.write_bytes(src.read_bytes())
    made.append({"asset": dst.name, "series": names, "platform": platform})

if missing:
    print("系列包生成失败:")
    for m in missing:
        print("  " + m)
    sys.exit(1)

print("按平台合并后 " + str(len(made)) + " 个包:")
for item in made:
    print("  " + item["asset"] + "  <- " + item["platform"] + " (" + ", ".join(item["series"]) + ")")

report = out / "series-index.json"
report.write_text(json.dumps(made, ensure_ascii=False, indent=2))
