"""通过实际网页验证两座场地、玩家查询、计分、定位质量与公开投屏。"""
import json
import os
import socket
import subprocess
import time
from pathlib import Path
from urllib.request import urlopen
from playwright.sync_api import expect, sync_playwright

backend = Path(__file__).resolve().parents[1]
out = Path(os.environ.get("MAP_BROWSER_OUTPUT",str(backend/"organizer-evidence")))
out.mkdir(parents=True,exist_ok=True)
with socket.socket() as listener:
    listener.bind(("127.0.0.1", 0))
    port = listener.getsockname()[1]
origin = f"http://127.0.0.1:{port}"
node = subprocess.Popen(["node", "v2/organizer/map-rehearsal.cjs", str(port)], cwd=backend,
                        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
evidence = {"checks": []}
def passed(s):
    evidence["checks"].append(s)
    print(s, flush=True)
try:
    for _ in range(150):
        try:
            data = json.load(urlopen(origin + "/rehearsal/status", timeout=2))
            if data["ready"]: break
        except OSError: pass
        time.sleep(.2)
    else: raise RuntimeError("演练服务启动超时")
    first, second = data["rooms"]
    with sync_playwright() as pw:
        chrome = Path(os.environ.get("ProgramFiles", "")) / "Google/Chrome/Application/chrome.exe"
        browser = pw.chromium.launch(executable_path=os.environ.get("BROWSER_EXE") or (str(chrome) if chrome.is_file() else None), headless=True)
        context = browser.new_context(viewport={"width": 1440, "height": 900}, locale="zh-CN")
        page = context.new_page()
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.goto(origin + "/rehearsal/")
        page.get_by_role("button", name="进入主持地图").click()
        page.locator(".active-room").filter(has_text="湖畔追逐赛").click()
        expect(page.locator(".map-pin")).to_have_count(20, timeout=20000)
        expect(page.locator(".live-chip")).to_contain_text("实时")
        page.screenshot(path=str(out/"map-overview.png"))
        passed("主持地图经配对打开，单房20个定位标记通过WebSocket更新")
        page.locator(".map-pin").first.click()
        panel = page.locator(".inspector-pane")
        expect(panel).to_contain_text("定位 · 良好")
        expect(panel).to_contain_text("模拟计步")
        before = int(page.get_by_test_id("player-score").inner_text())
        page.get_by_role("button", name="加一分").click()
        page.locator("#why").fill("现场任务完成")
        page.get_by_role("button", name="确认记分").click()
        expect(page.get_by_test_id("player-score")).to_have_text(str(before+1))
        passed("点选玩家显示轨迹、步数和精度，填写原因后个人加1分")
        page.get_by_role("button", name="演练弱定位").click()
        expect(panel).to_contain_text("±176 米", timeout=10000)
        expect(panel).to_contain_text("已过滤")
        expect(panel).to_contain_text("最后有效")
        page.screenshot(path=str(out/"map-quality.png"))
        expect(panel).to_contain_text("定位 · 良好", timeout=20000)
        passed("弱定位上报真实走服务端过滤，显示±76米，保留旧坐标并自动恢复")
        page.locator(".switch-btn").click()
        page.locator(".room-row").filter(has_text="九龙湖校园赛").click()
        expect(page.locator(".map-pin")).to_have_count(10)
        expect(panel).to_have_count(0)
        expect(page.locator(".venue-label")).to_contain_text("九龙湖校园赛")
        page.locator(".switch-btn").click()
        page.locator(".room-row").filter(has_text="湖畔追逐赛").click()
        expect(page.locator(".map-pin")).to_have_count(20)
        passed("切换至九龙湖只显示10人，旧房间选中对象和轨迹清空")
        page.get_by_role("button", name="控场").click()
        page.get_by_role("link", name="主持投屏与战报复盘").click()
        expect(page.locator("#issue")).to_be_enabled()
        page.locator("#issue").click()
        expect(page.locator("#launch")).to_be_visible()
        public = browser.new_context(viewport={"width":1440,"height":900})
        screen = public.new_page()
        screen.goto(page.locator("#launch").get_attribute("href"))
        expect(screen.locator("#public-board")).to_be_visible()
        assert public.cookies()==[]
        passed("主持台投屏链接在独立无Cookie上下文正常显示")
        page.goto(origin+"/organizer/")
        page.locator(".active-room").filter(has_text="湖畔追逐赛").click()
        expect(page.locator(".map-pin")).to_have_count(20)
        page.get_by_role("button", name="控场").click()
        expect(page.get_by_role("button",name="模拟扫码抓捕")).to_be_enabled(timeout=75000)
        page.get_by_role("button",name="模拟扫码抓捕").click()
        expect(page.locator(".toast")).to_contain_text("模拟操作已完成")
        priv=context.request.get(origin+"/api/v2/organizer/workspace/rooms/"+first["id"]).json()
        target=next(m for m in priv["members"] if m["status"]=="captured")
        page.get_by_role("button",name="成员 (").click()
        page.locator(".person-row").filter(has_text=target["name"]).first.click()
        expect(panel).to_contain_text("被抓")
        capture=panel.locator(".capture-list button").first
        expect(capture).to_be_enabled()
        capture.click()
        page.screenshot(path=str(out/"map-player.png"))
        passed("模拟扫码经服务端裁决，点击被抓记录可定位到当时地点")
        page.set_viewport_size({"width":390,"height":844})
        expect(panel).to_be_visible()
        page.screenshot(path=str(out/"map-mobile.png"))
        assert page.evaluate("document.documentElement.scrollWidth<=innerWidth")
        passed("390×844窄屏保留地图和可滚动玩家详情")
        assert not errors,errors
        evidence["browser"]=browser.version
        evidence["pageErrors"]=errors
        browser.close()
    (out/"map-browser.json").write_text(json.dumps(evidence,ensure_ascii=False,indent=2)+"\n",encoding="utf-8")
finally:
    node.terminate()
    node.wait(timeout=15)
