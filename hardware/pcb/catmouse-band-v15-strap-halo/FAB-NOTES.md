# CatMouse Band EVT-A 主板工程打样

裸板上传 `Strap-Halo-EVT-A-Gerber.zip`。单面贴装上传同目录的 `Strap-Halo-EVT-A-BOM.csv` 和 `Strap-Halo-EVT-A-CPL.csv`。Gerber、钻孔和贴装坐标使用同一原点，单位为毫米。`Strap-Halo-EVT-A-Assembly-Top.pdf` 用于核对方向与位号。

| 项目 | 要求 |
|---|---|
| 裸板 | FR-4，四层，完成板厚 1.00 mm，ENIG，28.40 × 35.40 mm 外包络 |
| 层序 | L1 元件及信号，L2 GND 参考面，L3 3V3 电源面及受限换层走线，L4 底面信号和焊盘 |
| 机械 | 天线缺口与两处 M2 边缘铣缺均随 Edge.Cuts 锣切，四层铜保留天线净空 |
| 钢网及贴装 | 顶面 76 个 SMT 位号。FH19C 使用 0.10 mm 钢网厚度基准，核对翻盖朝向及第 1 脚 |
| 人工装配 | J1 接磁吸四线 FPC，J2 接保护电池包，J4 接马达。J3 的两个调谐线圈触点留给后装。TP1–TP3 是裸测试焊盘 |
| 工艺 | 默认选择标准 PCBA。U1 `C9900263492` 按料库要求预购，选 X-ray 检查。Si512 露铜焊盘内的四颗 Ø0.20 mm 通孔避开锡膏开口 |

J3 第 1 脚位于 +X，接 `NFC_ANT1`。第 2 脚位于 −X，接 `NFC_ANT2`。两枚弹片的具体型号、压缩量及安装配合随装机线圈验证。底面 TP2 和 TP3 靠近模组，仍为无器件的平面探针焊盘。

下单预览时用顶面装配图核对 U1、U2、U3、Q1、D13–D15、SW1、J5/J6 的本体中心、极性和第 1 脚。供应及贴装库方向以订单预览为准。U1 的 CPL 已以模组外形中心对齐。 [嘉立创 KiCad 10 输出格式](https://jlcpcb.com/help/article/how-to-generate-the-bom-and-centroid-file-from-kicad) · [U1 标准贴装与预购说明](https://jlcpcb.com/partdetail/57569365-ESP32_C3_MINI_1N4X/C9900263492)

## PCB37 旧料复用

基于 `PCB37_BOM.xlsx` 的 `BOM导入` 表，使用有明确采购编号、适配现有焊盘且满足本板电气要求的旧料。共替换 7 组料号，覆盖 29 个 SMT 位号。

| 位号 | 原料号 | PCB37 料号 | 规格和兼容性 |
|---|---|---|---|
| C2、C6、C23 | `C193747` | `C85713` | 三星 10 µF、10 V、X5R、0603 |
| C3、C7、C8、C10–C13、C21、C22、C24–C26、C29–C31 | `C387958` | `C5137468` | FOJAN 100 nF、16 V、X7R、0402 |
| C4、C5、C9 | `C7419425` | `C19666` | 三星 4.7 µF、16 V、X5R、0603 |
| C20 | `C599568` | `C307441` | 三星 1 nF、50 V、C0G、0402，NFC 接收耦合 |
| C28 | `C669099` | `C32635` | 三星 10 µF、10 V、X7R、0805，NFC 3.3 V 供电域储能与去耦 |
| Q1 | `C15127` | `C110499` | Diodes `DMP2035U-7`，SOT-23，焊盘 1/2/3 对应 G/S/D，适用单节锂电高边开关。 [Diodes 数据手册](https://www.diodes.com/datasheet/download/DMP2035U.pdf) |
| R1、R2、R7、R19、R20 | `C25744` | `C191123` | Panasonic 10 kΩ、1%、0402。 [Panasonic 规格](https://industrial.panasonic.com/ww/products/pt/general-purpose-chip-resistors/models/ERJ2RKF1002X) |

D13 延用 `C2286`。PCB37 红灯 `C2986060` 的原厂 2 脚为阴极，现板 1 号焊盘接阴极。 [Everlight 数据手册](https://xonstorage.z8.web.core.windows.net/pdf/everlight_19217r6cal1m2vy6t_apr22_xonlink.pdf)

旧表里 47 kΩ 电阻使用 0603，主板的 R22 使用 0402。22 Ω、1 kΩ 等电阻的旧表采购编号缺失，这些位号沿用 EVT-A 原料号。D15 已采用旧表相同的 `USBLC6-2SC6`。

## 国产器件替代

| 位号 | 原料号 | 国产料号 | 与现板的匹配 |
|---|---|---|---|
| U2 | `PN5321A3HN/C106,55`，`C28925` | 南京中科微 `Si512`，`C2916909` | QFN-32，5 × 5 mm。使用 `evt_strap_halo_si512` 固件，I²C 地址为 `0x28`，GPIO0 接 IRQ，GPIO10 接复位。 [Si512 数据手册](https://datasheet.lcsc.com/datasheet/pdf/4eab05c4e487c7311eaf475879be20a8.pdf?productCode=C2916909) · [嘉立创料号](https://jlcpcb.com/partdetail/Si512/C2916909) |
| U4 | `MCP73831T-2ACI/OT`，`C424093` | 钰泰 `ETA4054S2F`，`C7435194` | SOT-23-5，1/2/3/4/5 对应 STAT/GND/BAT/VIN/ISET。单节锂电 4.2 V，10 kΩ ISET 电阻设定典型 100 mA，充电时拉低 STAT 点亮 D13。 [钰泰规格书](https://www.eta-semi.com/wp-content/uploads/2022/03/ETA4054-_V2.7.pdf) · [嘉立创料号](https://jlcpcb.com/partdetail/etasolution-ETA4054S2F/C7435194) |
| U6 | `SN74LVC1G07DCKR`，`C7830` | 无锡中微爱芯 `AiP74LVC1G07GC353.TR`，`C5138996` | SOT-353，1/2/3/4/5 对应 NC/A/GND/Y/VCC。同相开漏输出耐 5.5 V，支持掉电隔离，适配 3.3 V 供电及电池域栅极上拉。 [中微爱芯规格书](https://xonstorage.blob.core.windows.net/pdf/icore_74lvc1g07_apr22_xonlink.pdf) · [嘉立创料号](https://jlcpcb.com/partdetail/Wuxi_I_coreElec-74LVC1G07/C5138996) |

USB 在 L3 共享约 16 mm 并行段，线宽 0.14 mm、线间距 0.16 mm。J1 到 U1 的 D− 与 D+ 板面路径分别为约 31.42 mm 和 38.84 mm，统计不含通孔垂直段和串联电阻内部。板厂回签实际 1.00 mm 叠层后核对 90 Ω ±10% 的目标，整机 USB 烧录需要实测。 [Espressif USB 布局指南](https://docs.espressif.com/projects/esp-hardware-design-guidelines/en/latest/esp32c3/pcb-layout-design.html#usb)

本包用于 EVT 工程打样。装机后调谐 13.56 MHz 线圈，验证两只手环互碰、Android／iPhone 读取绑定链接、J4 的 1027 马达振动、整机 BLE 及充电终止和温升。保留的 AP2112 典型静态电流为 55 µA，整机 25 µA 深睡目标尚待重新验证。 [Diodes AP2112 资料](https://www.diodes.com/datasheet/download/AP2112.pdf)
