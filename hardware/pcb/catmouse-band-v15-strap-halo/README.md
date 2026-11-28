# CatMouse Band V1.5 Strap-Halo / Velcro Lite 主板

本目录包含 EVT-A 主板工程与打样资料。用 KiCad 10 打开 `catmouse-band-v15-strap-halo.kicad_pro` 查看原理图、四层 1.00 mm 裸板设计、本地封装和 RF 规则区。机械结构基准与接口见 [EVT-A 机电变更](../../docs/Strap-Halo-EVT-A-机电变更.md)。`catmouse-band-v15` 是 40 × 46 mm 基线参考。

前翼使用主板 J5，后翼使用 J6。沿编号方向分别为 VLED、GND、DIN、DOUT。J5 的 DOUT 经 330 Ω 回到 J6 的 DIN，J6 的 4 脚悬空。座子使用 Hirose FH19C-4S-0.5SH(10)，底面为插舌接触面。磁吸、马达、电池仅在主板底面保留平焊盘。磁吸四线通过 [独立柔性转接](../catmouse-band-v15-pogo-flex/README.md) 接到底壳。

## 验证与投板状态

在 `hardware/firmware` 中运行 `pio run -e evt_strap_halo_si512` 构建 Si512 主板固件。手环互碰继续使用原有游戏握手，手机使用 Type 4 NDEF 读取绑定链接。J4 接后装 1027 振动马达，由 GPIO5 和 Q2 驱动。 [固件编译记录](review/firmware-build.json)

使用 KiCad 自带的 Python 和 `../verify_strap_halo.py` 可复跑 ERC、DRC、原理图一致性和固件物理引脚校验。KiCad 10.0.8 的记录为 ERC 0、DRC 0、未连接 0、原理图一致性差异 0，含新加的 GPIO0 IRQ 在内的固件物理引脚 14/14 一致。L2 GND 和 L3 3V3 的填铜各为一个连通区域。Si512 的四颗 Ø0.20 mm 接地通孔避开钢网开口。 [审查汇总](review/audit.json) · [DRC 报告](review/drc.json)

`fab/` 内的生产文件和检查报告来自同一个保存版。BOM 共 37 组，76 个 SMT 位号均有明确料号，全部位于顶面。 [Gerber 与钻孔](fab/Strap-Halo-EVT-A-Gerber.zip) · [BOM](fab/Strap-Halo-EVT-A-BOM.csv) · [CPL](fab/Strap-Halo-EVT-A-CPL.csv) · [装配图](fab/Strap-Halo-EVT-A-Assembly-Top.pdf) · [工艺说明](fab/FAB-NOTES.md)

装机后调谐顶盖线圈，并用两只手环、Android 和 iPhone 验证互碰、绑定和振动。现有 STEP 用作整机外形参考，Si512 封装与晶振位置以本版 KiCad 文件为准。

使用 KiCad 自带的 Python 运行 `../export_strap_halo_fab.py --cli <kicad-cli> --out <导出目录> --review <检查目录>` 可复验并导出。生成器用于重建布局基线，后续布线从已提交的 KiCad 工程开始。
