"""Render the experiment tables and a static figure from the saved aggregates."""
import json
from decimal import Decimal, ROUND_HALF_UP
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib import font_manager
from matplotlib.ticker import PercentFormatter

ROOT = Path(__file__).resolve().parent
DATA = json.loads((ROOT / "results.json").read_text(encoding="utf-8"))
GUARD = json.loads((ROOT / "guard-results.json").read_text(encoding="utf-8"))
NAMES = {"standard": "300 米混速", "compact": "168 米紧凑场", "wide": "520 米宽场", "bridges": "两处通桥",
         "six": "6 人，2 猫 4 鼠", "twelve": "12 人，3 猫 9 鼠", "equal": "同一中速档",
         "fastCats": "两猫均快速", "slowCats": "两猫均慢速", "draw": "同一人群随机分队",
         "slowUse": "慢速组较少看道具", "distracted": "较少看地图", "lowUse": "全员较少看道具",
         "slowScan": "停步扫码 8 秒", "noisyFix": "定位误差及丢样", "target3": "300 米目标改为 3",
         "compactTarget3": "168 米目标改为 3"}


def pct(value):
    number = (Decimal(str(value)) * 100).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    return f"{number}%"


def diff(metric, scale=1):
    if metric is None:
        return "—"
    lo, hi = metric["ci95"]
    return f"{scale*metric['delta']:+.2f}〔{scale*lo:+.2f}, {scale*hi:+.2f}〕"


def table(titles, rows):
    def row(values):
        return "| " + " | ".join(str(v) for v in values) + " |"
    return "\n".join([row(titles), row(["---"] * len(titles)), *[row(r) for r in rows]])


def render_report():
    blocks = ["# 道具平衡模拟 · 方法及数值明细",
              f"共 {DATA['simulatedMatches'] + GUARD['simulatedMatches']:,} 次规则与种子的对局组合。主研究及预算交叉复验合计 {DATA['simulatedMatches']:,} 次，限额金身研究 {GUARD['simulatedMatches']:,} 次。同一初始人群被用于多种规则比较，样本量按每项比较单列。实验没有采集真人位置。[产品策划与现场流程](README.md) · [事先约定的判定标准和追加研究](protocol.md)",
              "## 模型如何追逐",
              "主场有 7×7 个路口，相邻 50 米，边长 300 米。紧凑场有 5×5 个路口，相邻 42 米，边长 168 米。宽场有 9×9 个路口，相邻 65 米，边长 520 米。两桥组只保留跨越中线的两条通路。沿街可双向移动。所有人从中心出发，鼠先走 60 秒，猫留在原地。足以判断胜负时立即收局。",
              "慢、中、快三档的模型移动速度为 1.4／2.0／2.7 米每秒，每人另乘 0.9–1.1 的固定随机系数。8 人混速组为一慢猫、一快猫和各两只慢中快鼠。随机分队组把三慢、两中、三快在八个位置中打乱。极端组只改变猫的配速构成。模型中的分档没有任何临床或运动能力含义，产品发点无需读取速度。",
              "每 2 秒推进一次。猫在路口优先追较近的已知点，略避开已有队友接近的目标，远距匿名圆只用圆心来选路。鼠在 125 米内优先增大与已知猫的距离，远处的猫只影响选岔路的倾向。没看地图时按自己的路标行走。路口读图概率为 0.78，分心组为 0.55。同一路段 18 米内可以肉眼见到对手，记住最后看到的坐标最多 12 秒。代理不会从隐藏目标读取真实速度或下一步路线。",
              "定位每人每 4 秒错峰采样，样本误差在半径 6 米圆盘内，超过 5 秒视为过期。压力组改为 15 米和独立 22% 丢样。观察半径取自服务端规则。远距圈 30 秒换窗，离开原圈也重新采样。测试的两人须在同路段约 6 米内才停下模拟扫码，正常需要 4 秒，另测 8 秒。结算时两端须有有效位置且测得间距不超过 50 米，截止秒优先。6 米是相遇模型参数，线上 50 米仅是扫码的 GPS 辅助校验。",
              "四道具组合在阵营内均分（奇数时相差一人）。装备分配独立于配速和消费计划。每人每 10 秒有一次检查时机，通常有 90% 概率操作，低使用组为 35%，慢速低使用组只把慢速成员降为 30%。静步、隐身、金身分别在自己已获得的对手信息进入 150／120／32 米时尝试。鹰眼需要地图上有远圈且 160 米内无精准点，听风铃在 140 米内无精准点时尝试。每次施放用前一张快照判断，新效果在下个 2 秒步长反映到移动决策。操作者可以记住已看到的信息。",
              "每个种子固定速度、路口抉择噪声、装备和读图时机。三种买法 I＋I＋I、II＋II、III＋I 随机等概率预选，有钱且遇到时机才发动。等级消融固定其中一种顺序。模型没有搜索玩家所有购买策略，也没有假设人人都能完美预判。",
              "胜率区间用 Wilson 95% 区间。差值以同种子对局为单位计算，速度组内多人先求每局均值，再报告均值 ±1.96 个配对标准误。差值列的方括号给出模型抽样区间。没有成员的分组记为缺测。多场景比较用于筛选，未经多重比较校正。",
              "## 首场组合与独立复核"]
    rows = []
    for phase, label in [("wallet", "主样本"), ("walletConfirmation", "独立复核")]:
        for key in ["compact", "standard"]:
            s = DATA[phase][key]["results"]
            r = s["twoUpfront"]
            rows.append([label, NAMES[key], r["n"], pct(s["base"]["catWin"]), pct(r["catWin"]),
                         "–".join(pct(x) for x in r["ci95"]), diff(r["delta"]["slowTime"]),
                         diff(r["delta"]["riskGap"], 100), diff(r["delta"]["slowCatSuccess"], 100)])
    blocks.append(table(["种子", "场地", "每格局数", "无道具猫胜", "两件＋6 点猫胜", "候选胜率区间",
                         "慢鼠参与差，秒", "慢减快被捕差的变化，百分点", "慢猫成功率差，百分点"], rows))
    blocks.extend(["## 获取方式与等级", "下表只改变钱包。猫都配静步、鼠都配隐身，168 米场，2,000 局／格。慢鼠与快鼠实得预算含提前出局者。同一人的初始预算、累计收入上限和实际拿到的点数分别统计。"])
    s = DATA["wallet"]["compact"]["results"]
    arms = [("quiet+cloak", "4 点起步，第 120／240 秒各加 1"), ("twoDistance", "4 点起步，每 250 米加 1，最多 2"),
            ("twoUpfront", "6 点开局一次到账")]
    rows = []
    for arm, label in arms:
        r = s[arm]; a, b = r["cohorts"]["mouse0"], r["cohorts"]["mouse2"]
        rows.append([label, f"{a['income']:.2f}／{b['income']:.2f}", f"{a['spend']:.2f}／{b['spend']:.2f}",
                     pct(r["catWin"]), diff(r["vsFixedWallet"]["catWin"],100), diff(r["vsFixedWallet"]["slowTime"])])
    blocks.append(table(["获取方式", "慢／快鼠人均到手", "慢／快鼠人均花掉", "猫胜率", "对定时补给的猫胜差，百分点", "对定时补给的慢鼠参与差，秒"], rows))
    blocks.append("下表只改变买法。采用四道具均分、4 点定时补给和 300 米场，2,000 局／格。相同玩家按顺序尝试购买，可能在能买第二件前出局。")
    base = DATA["study"]["standard"]["results"]
    rows = []
    for arm, label in [("base","无道具"),("tier1","全员 I＋I＋I"),("tier2","全员 II＋II"),("tier3","全员 III＋I"),("fixed","三种买法混合")]:
        r=base[arm]; a=r["cohorts"]["mouse0"]
        rows.append([label,pct(r["catWin"]),pct(a["risk"]),f"{a['time']:.1f}",f"{a['uses']:.2f}",diff(r["delta"]["slowTime"])])
    blocks.extend([table(["买法", "猫胜", "慢鼠被捕", "慢鼠参与秒数", "慢鼠人均发动", "慢鼠对无道具的参与差，秒"], rows),
                   "## 各道具真正改变了什么",
                   "300 米场单独开放一种技能给相应阵营，对方无装备。均为 2,000 局。新增或遮蔽 1 个敌方目标持续 1 秒算 1 目标秒。全队共享只记一次，多个施放者同时看见同一人也只记一次。金身单列成功挡下至少一次模拟接触的发动数。"])
    rows=[]
    for arm,label in [("eagle","鹰眼"),("quiet","静步"),("cloak","隐身"),("listen","听风铃"),("gold","金身")]:
        r=base[arm]; k=r["kits"][arm]
        effect = f"{r['protectedMice']:,} 次挡住接触" if arm=="gold" else f"{k['changedTeamTargetSecondsPerCast']:.2f} 目标秒／次"
        rows.append([label,f"{k['uses']:,}",effect,pct(r["catWin"]),diff(r["delta"]["slowTime"]),diff(r["delta"]["slowCatSuccess"],100)])
    blocks.append(table(["道具", "实际发动", "直接效果", "猫胜", "慢鼠参与差，秒", "慢猫成功率差，百分点"], rows))
    blocks.append("紧凑场的四道具组合中，2,000 名带鹰眼的猫共发动 0 次，听风铃发动 2,875 次，新增可见目标共 0 秒。520 米宽场中，鹰眼共发动 1,056 次，每次平均增加 15.84 目标秒。这是队友共享视野、场地大小和机器使用策略共同造成的差异。")
    blocks.extend(["## 金身限额与领用偏差", "先给全体猫静步、全体鼠隐身，在同一位置、同一种子上只将一只鼠的隐身换成金身。持有人参与差与同一个人的隐身结果相比。表中其他慢鼠排除持有人。"])
    rows=[]
    for phase,label in [("main","主样本"),("confirmation","独立复核")]:
        for key in ["compact","standard"]:
            arms=GUARD[phase][key]
            for mode,name in [("random","随机领"),("slow","慢鼠领"),("fast","快鼠领")]:
                r=arms[mode]; d=r["seatDelta"]
                rows.append([label,NAMES[key],name,r["n"],pct(arms["two"]["catWin"]),pct(r["catWin"]),
                             diff(d["holderTime"]),diff(d["otherSlowTime"])])
    blocks.append(table(["种子","场地","领用人","每格局数","全鼠隐身猫胜","一枚金身猫胜","持有人参与差，秒","其他慢鼠参与差，秒"], rows))
    blocks.extend(["## 对场地和人员的敏感性",
                   "每行 2,000 局／格，比较无道具与四道具均分、4 点定时补给。每个对照只改变列出的条件。常规 2 猫 6 鼠抓 4 只，6 人组抓 3 只，12 人组抓 6 只。"])
    rows=[]
    for key,case in DATA["study"].items():
        b,r=case["results"]["base"],case["results"]["fixed"]
        rows.append([NAMES[key],pct(b["catWin"]),pct(r["catWin"]),diff(r["delta"]["catWin"],100),
                     f"{r['meanCaptures']:.2f}",diff(r["delta"]["slowTime"])])
    blocks.extend([table(["场景","无道具猫胜","四道具猫胜","配对差，百分点","四道具平均捕获数","慢鼠参与差，秒"],rows),
                   "## 怎么复跑",
                   "在本目录执行以下命令。模拟器只用 Node 内置模块和仓库现行规则。重绘本表与图片需要 Python、Matplotlib 和中文字体。",
                   "~~~powershell\nnode --test --test-reporter=spec model.test.cjs\nnode study.cjs\nnode guard-seat.cjs\npython render_results.py\n~~~",
                   "主实验种子起点为 30112026 和 90112026，钱包复验为 51113026 和 71113026，限额金身为 41113026 和 81113026。每对编号的后者用于独立复核，每格使用连续编号。1,000–2,179 范围只用于早期调试，未进入正式结果。金额、持续时间、GPS 输入和目标均可从代码核对。[对局模拟](model.cjs) · [主实验](study.cjs) · [限额金身实验](guard-seat.cjs) · [完整主结果](results.json) · [限额金身原始汇总](guard-results.json)",
                   "## 到现场才能知道什么",
                   "这里没有导入真实校区路网、实时 GPS、真实玩家轨迹或胜负数据。模型采用固定配速、规则化读图策略和简单分头追击，省略疲劳、语音指挥、预判包抄、遮挡差异、使用手机实际花费的停步时间以及拒绝出码。模拟扫码用近距离停步和计时表示。整场掉线暂停、迟到补位、退出、取消、真机扫码和线上并发也不在胜率样本中。相同代码的更多重复只能缩小模型内的抽样误差。"])
    (ROOT/"EXPERIMENTS.md").write_text("\n\n".join(blocks)+"\n",encoding="utf-8")


def render_figure():
    fonts = {f.name for f in font_manager.fontManager.ttflist}
    face = next((f for f in ["Microsoft YaHei","Noto Sans CJK SC","SimHei","PingFang SC"] if f in fonts),None)
    if not face:
        raise RuntimeError("A CJK font is needed to render the Chinese figure.")
    plt.rcParams.update({"font.family":face,"axes.unicode_minus":False,"font.size":11})
    figure, (a,b) = plt.subplots(1,2,figsize=(12,5.4),gridspec_kw={"width_ratios":[1,1.1]})
    figure.subplots_adjust(left=.12,right=.97,bottom=.26,top=.72,wspace=.36)
    dark,green,grey = "#193c39","#167c66","#6d7784"
    figure.patch.set_facecolor("#fffefa")
    figure.text(.04,.92,"紧凑场两队胜率接近，慢鼠仍容易先出局",fontsize=23,color=dark,weight="bold")
    figure.text(.04,.842,"2 猫 6 鼠  ·  抓 4 只即终局  ·  每种条件 2,000 个配对种子",color=grey,fontsize=12)
    for ax in [a,b]:
        ax.set_facecolor("#fffefa"); ax.spines[["top","right","left"]].set_visible(False)
        ax.spines["bottom"].set_color("#bbc9c4"); ax.grid(axis="x",color="#e1e8e4",linewidth=.8)
        ax.set_axisbelow(True); ax.tick_params(length=0,pad=7); ax.set_xlim(0,1)
        ax.set_xticks([0,.25,.5,.75,1]); ax.xaxis.set_major_formatter(PercentFormatter(1,decimals=0))
    a.set_title("猫队胜率随场地变化",loc="left",color=dark,pad=14)
    a.axvspan(.40,.60,color="#e2efe8",zorder=0); a.set_yticks([1,0],["168 米紧凑场","300 米场"])
    a.set_ylim(-.65,1.65)
    for y,key in [(1,"compact"),(0,"standard")]:
        r=DATA["wallet"][key]["results"]
        for arm,off,color in [("base",.16,grey),("twoUpfront",-.16,green)]:
            row=r[arm]; x=row["catWin"]; lo,hi=row["ci95"]
            a.errorbar(x,y+off,xerr=[[x-lo],[hi-x]],fmt="o",color=color,capsize=3,ms=7)
            a.text(hi+.02,y+off,pct(x),va="center",fontsize=10,color=color)
    b.set_title("紧凑场内，各配速鼠的被捕率",loc="left",color=dark,pad=14)
    b.set_yticks([2,1,0],["慢速鼠","中速鼠","快速鼠"]); b.set_ylim(-.65,2.65)
    r=DATA["wallet"]["compact"]["results"]
    for y,cohort in [(2,"mouse0"),(1,"mouse1"),(0,"mouse2")]:
        for arm,off,color in [("base",.17,grey),("twoUpfront",-.17,green)]:
            x=r[arm]["cohorts"][cohort]["risk"]
            b.barh(y+off,x,height=.23,color=color)
            b.text(x+.016,y+off,pct(x),va="center",fontsize=10,color=color)
    figure.text(.12,.13,"●  无道具",color=grey); figure.text(.265,.13,"●  猫静步＋鼠隐身，开局 6 点",color=green)
    figure.text(.04,.045,"离线模拟。左图误差线为胜率 95% 区间，浅绿带为预设 40%–60% 目标。真实校区与真人表现待实测。",fontsize=10,color=grey)
    figure.savefig(ROOT/"comparison.png",dpi=145,facecolor=figure.get_facecolor())
    plt.close(figure)


if __name__ == "__main__":
    render_report()
    render_figure()
