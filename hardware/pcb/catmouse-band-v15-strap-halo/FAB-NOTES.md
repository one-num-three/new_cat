# CatMouse Band EVT-A 主板工程打样

裸板上传 `Strap-Halo-EVT-A-Gerber.zip`。单面贴装上传同目录的 `Strap-Halo-EVT-A-BOM.csv` 和 `Strap-Halo-EVT-A-CPL.csv`。Gerber、钻孔和贴装坐标使用同一原点，单位为毫米。`Strap-Halo-EVT-A-Assembly-Top.pdf` 用于核对方向与位号。

| 项目 | 要求 |
|---|---|
| 裸板 | FR-4，四层，完成板厚 1.00 mm，ENIG，28.40 × 35.40 mm 外包络 |
| 层序 | L1 元件及信号，L2 GND 参考面，L3 3V3 电源面及受限换层走线，L4 底面信号和焊盘 |
| 机械 | 天线缺口与两处 M2 边缘铣缺均随 Edge.Cuts 锣切，四层铜保留天线净空 |
| 钢网及贴装 | 顶面 74 个 SMT 位号。FH19C 使用 0.10 mm 钢网厚度基准，核对翻盖朝向及第 1 脚 |
| 人工装配 | J1 接磁吸四线 FPC，J2 接保护电池包，J4 接马达。J3 的两个调谐线圈触点留给后装。TP1–TP3 是裸测试焊盘 |
| 工艺 | 默认选择标准 PCBA。U1 `C9900263492` 按料库要求预购，选 X-ray 检查。PN532 露铜热焊盘内的四颗 Ø0.20 mm 通孔避开锡膏开口 |

J3 第 1 脚位于 +X，接 `NFC_ANT1`。第 2 脚位于 −X，接 `NFC_ANT2`。两枚弹片的具体型号、压缩量及安装配合随装机线圈验证。底面 TP2 和 TP3 靠近模组，仍为无器件的平面探针焊盘。

下单预览时用顶面装配图核对 U1、U2、U3、D13–D15、SW1、J5/J6 的本体中心、极性和第 1 脚。供应及贴装库方向以订单预览为准。U1 的 CPL 已以模组外形中心对齐。 [嘉立创 KiCad 10 输出格式](https://jlcpcb.com/help/article/how-to-generate-the-bom-and-centroid-file-from-kicad) · [U1 标准贴装与预购说明](https://jlcpcb.com/partdetail/57569365-ESP32_C3_MINI_1N4X/C9900263492)

USB 在 L3 共享约 16 mm 并行段，线宽 0.14 mm、线间距 0.16 mm。J1 到 U1 的 D− 与 D+ 板面路径分别为约 31.42 mm 和 38.84 mm，统计不含通孔垂直段和串联电阻内部。板厂回签实际 1.00 mm 叠层后核对 90 Ω ±10% 的目标，整机 USB 烧录需要实测。 [Espressif USB 布局指南](https://docs.espressif.com/projects/esp-hardware-design-guidelines/en/latest/esp32c3/pcb-layout-design.html#usb)

本包用于 EVT 工程打样。装机后验证整机 BLE、NFC 线圈调谐、充电终止与温升。保留的 AP2112 典型静态电流为 55 µA，整机 25 µA 深睡目标尚待重新验证。 [Diodes AP2112 资料](https://www.diodes.com/datasheet/download/AP2112.pdf)
