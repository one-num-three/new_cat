"""Run against a fresh loopback rehearsal, then save screenshots and its exported report."""
import json
import os
import socket
import subprocess
import time
from pathlib import Path
from urllib.request import urlopen

from playwright.sync_api import expect, sync_playwright

OUT = Path(__file__).resolve().parent
BACKEND = OUT.parent
with socket.socket() as listener:
    listener.bind(("127.0.0.1", 0))
    port = listener.getsockname()[1]
origin = f"http://127.0.0.1:{port}"
service = subprocess.Popen(["node", "v2/organizer/rehearsal.cjs", str(port)], cwd=BACKEND,
                           creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
try:
    for attempt in range(100):
        try:
            with urlopen(origin + "/rehearsal/status", timeout=1) as response:
                if json.load(response)["ready"]:
                    break
        except OSError:
            pass
        time.sleep(.15)
    else:
        raise RuntimeError("Local rehearsal did not become ready")
    with sync_playwright() as pw:
        executable = os.environ.get("BROWSER_EXE")
        chrome = Path(os.environ.get("ProgramFiles", "")) / "Google/Chrome/Application/chrome.exe"
        browser = pw.chromium.launch(executable_path=executable or (str(chrome) if chrome.is_file() else None), headless=True)
        host = browser.new_context(viewport={"width": 1440, "height": 1000}, locale="zh-CN")
        judge = browser.new_context(viewport={"width": 1100, "height": 900}, locale="zh-CN")
        public = browser.new_context(viewport={"width": 1600, "height": 900}, locale="zh-CN")
        page, ref, screen = host.new_page(), judge.new_page(), public.new_page()
        errors = []
        for tab in (page, ref, screen):
            tab.on("pageerror", lambda error: errors.append(str(error)))
        page.on("dialog", lambda dialog: dialog.accept())
        page.goto(origin + "/organizer/desk.html")
        ticket = host.request.post(origin + "/rehearsal/pair", data={"role":"host"}, headers={"X-Organizer-Request":"1"}).json()
        page.locator("#pair").fill(ticket["code"])
        page.get_by_role("button", name="进入工作台").click()
        expect(page.locator("#start")).to_be_enabled()
        page.locator("#issue").click()
        expect(page.locator("#launch")).to_be_visible()
        screen.goto(page.locator("#launch").get_attribute("href"))
        expect(screen.locator("#phase")).to_have_text("准备入场")
        assert public.cookies() == []
        public.set_offline(True)
        expect(screen.locator("#public-board")).to_be_hidden()
        public.set_offline(False)
        expect(screen.locator("#public-board")).to_be_visible()
        page.locator("#officials").get_by_role("button",name="撤销").click()
        expect(page.locator("#officials")).not_to_contain_text("场边裁判")
        ref.goto(origin + "/rehearsal/")
        ref.get_by_role("button", name="以裁判进入").click()
        expect(ref.locator("#message")).to_contain_text("已提交场外裁判申请")
        page.locator("#officials").get_by_role("button",name="同意").click()
        expect(page.locator("#officials")).to_contain_text("已授权")
        ref.get_by_role("button", name="以裁判进入").click()
        expect(ref.locator("#role")).to_have_text("裁判")
        expect(ref.locator("#go-screen")).to_be_hidden()
        expect(ref.locator('[data-tab="reports"]')).to_be_hidden()
        page.locator("#start").click()
        expect(page.locator("#phase")).to_have_text("躲藏阶段")
        page.locator("#pause").click()
        expect(screen.locator("#phase")).to_have_text("活动暂停")
        page.locator("#resume").click()
        expect(screen.locator("#phase")).to_have_text("躲藏阶段")
        ref.locator('[data-tab="judge"]').click()
        expect(ref.locator("#ledger")).to_contain_text("恢复活动")
        expect(ref.locator("#rule-form")).to_be_hidden()
        ref.locator('#ruling-form [name="team"]').select_option("mouse")
        ref.locator('#ruling-form [name="delta"]').fill("2")
        ref.locator('#ruling-form [name="reason"]').fill("接力任务完成")
        ref.get_by_role("button", name="记录裁决").click()
        expect(ref.locator("#feedback")).to_contain_text("裁决已入账")
        expect(screen.locator("#mouse")).to_have_text("2")
        page.locator('[data-tab="judge"]').click()
        expect(page.locator("#ledger")).to_contain_text("接力任务完成")
        page.locator('#rule-form [name="capturePoints"]').select_option("3")
        page.locator('#rule-form [name="reason"]').fill("第二阶段提高经核验的抓捕分值")
        page.get_by_role("button", name="发布规则变更").click()
        expect(screen.locator("#points")).to_contain_text("3 分")
        page.screenshot(path=str(OUT / "referee.png"), full_page=True)
        page.locator('[data-tab="overview"]').click()
        page.set_viewport_size({"width":390,"height":844})
        assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")
        page.set_viewport_size({"width":1440,"height":1000})
        page.screenshot(path=str(OUT / "console.png"), full_page=True)
        expect(screen.locator("#phase")).to_have_text("追逐阶段", timeout=75000)
        practice = host.new_page()
        practice.goto(origin + "/rehearsal/")
        practice.locator("#capture").click()
        expect(screen.locator("#cat")).to_have_text("3")
        expect(screen.locator("#captures")).to_have_text("1 / 2")
        screen.screenshot(path=str(OUT / "screen.png"))
        assert "接力任务" not in screen.locator("body").inner_text()
        practice.locator("#capture").click()
        expect(screen.locator("#phase")).to_have_text("猫队达成目标")
        page.locator('[data-tab="reports"]').click()
        expect(page.locator("#reconcile")).to_contain_text("一致")
        expect(page.locator("#report-ledger")).to_contain_text("接力任务完成")
        page.screenshot(path=str(OUT / "report.png"),full_page=True)
        with page.expect_download() as download:
            page.locator("#download").click()
        download.value.save_as(str(OUT / "sample-report.json"))
        report = json.loads((OUT / "sample-report.json").read_text(encoding="utf8"))
        assert report["score"] == {"cat":6,"mouse":2}
        assert report["captured"] == 2 and report["reconciled"]
        page.locator('[data-tab="overview"]').click()
        page.locator("#revoke").click()
        expect(screen.locator("#public-board")).to_be_hidden()
        expect(screen.locator("#screen-message")).to_contain_text("已关闭")
        assert not errors, errors
        print(json.dumps({"browser":browser.version,"viewports":[[1440,1000],[390,844],[1600,900]],"roles":["host","referee","display"],
                          "captures":report["captured"],"finalScore":report["score"],"ledgerRows":len(report["timeline"]),
                          "projectorCookies":len(public.cookies()),"revokedScreenHidden":True,"offlineScreenRecovered":True,
                          "offFieldRefereeApproved":True,"pageErrors":errors},ensure_ascii=False,indent=2))
        browser.close()
finally:
    service.terminate()
    service.wait(timeout=15)
