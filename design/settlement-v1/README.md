# 结算页插画素材

两张透明场景图保存在 `assets/sdv-v1/`，保留原始尺寸和透明通道。v0.7.0 从主包排除这两张图和结算横幅，运行时按 `utils/config.js` 的 `settlementAssetBase` 加载。发布静态素材时按 `scripts/settlement-assets-manifest.json` 校验。

2026-12-03：首页主视觉和标题左侧双角色徽章共同引用鼠队结算原图 `result-mouse-scene.png`，原图随主包提供。首页展示整幅，徽章只取双角色脸部。旧首页横幅从主包排除。

| 用途 | 运行素材 | 原素材 | SHA-256 |
| --- | --- | --- | --- |
| 猫队获胜 | `assets/sdv-v1/result-cat-scene.png` | `assets/replica-v1/cat-win-scene.png` | `881f4237edc723ee90aa33636e2e3309e23067fe66e0a1a1c7997d327cd9346e` |
| 鼠队获胜 | `assets/sdv-v1/result-mouse-scene.png` | `assets/replica-v1/mouse-win-scene.png` | `608d659835380f7ed1994173739f5cfd4494b1da2753d40f369127ec5386b5b6` |
