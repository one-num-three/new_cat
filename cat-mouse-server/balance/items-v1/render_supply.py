"""Render the two saved supply trials. No Monte Carlo rerun is needed."""
import json
from pathlib import Path
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib import font_manager

folder = Path(__file__).resolve().parent
for family in ("Microsoft YaHei", "Noto Sans CJK SC", "SimHei"):
    if family in {font.name for font in font_manager.fontManager.ttflist}:
        plt.rcParams["font.family"] = family
        break
plt.rcParams["axes.unicode_minus"] = False
fig, (left, right) = plt.subplots(1, 2, figsize=(10, 3.8), layout="constrained")
for ax in (left, right):
    ax.spines[["top", "left", "right"]].set_visible(False)
    ax.grid(axis="x", alpha=.18)
    ax.tick_params(axis="y", length=0)
    ax.set_ylim(2.65, -.7)
for filename, label, color, shift in [
    ("supply-results.json", "主样本", "#17695e", -.11),
    ("supply-holdout.json", "独立复核", "#975318", .11),
]:
    data = json.loads((folder / filename).read_text(encoding="utf-8"))["results"]
    for y, variant in enumerate(["off", "walking", "encounter"]):
        value = 100 * data["compact"][variant]["catWin"]["mean"]
        left.plot(value, y + shift, "o", color=color, label=label if y == 0 else None)
        left.text(value + 2, y + shift, f"{value:.1f}%", va="center", fontsize=9, color=color)
    for y, scenario in enumerate(["compact", "wideBridges", "uncertainGps"]):
        metric = data[scenario]["encounter"]["slowMouseSeconds"]["pairedVsOff"]
        mean, (low, high) = metric["mean"], metric["ci95"]
        right.errorbar(mean, y + shift, xerr=[[mean-low], [high-mean]],
                       fmt="o", color=color, capsize=3)
left.set_yticks(range(3), ["无道具", "公开补给圈", "途经发现"])
left.set_xlim(0, 104)
left.set_title("168 米紧凑场 · 猫队胜率")
left.set_xlabel("模拟猫胜率（%）")
left.legend(loc="lower left", ncol=2, frameon=False)
right.set_yticks(range(3), ["紧凑场", "300 米双桥", "定位抖动"])
right.set_title("途经发现 · 慢鼠的额外参与时间")
right.set_xlabel("相对同种子无道具局的秒数（95% 区间）")
right.axvline(0, color="#747774", lw=.9)
right.axvline(15, color="#747774", lw=1, ls="--")
right.text(15, 2.55, " 试点目标 +15 秒", ha="left", va="center", fontsize=9)
fig.savefig(folder / "supply-comparison.png", dpi=160)
plt.close(fig)
