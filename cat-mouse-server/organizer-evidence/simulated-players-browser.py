"""Add one marked simulated participant to an explicitly selected loopback rehearsal."""
import json
import os
import re
import sys
import time
from pathlib import Path
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright

origin = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:4178"
assert urlparse(origin).hostname == "127.0.0.1"
output = Path(sys.argv[2]) if len(sys.argv) > 2 else Path(__file__).resolve().parent
output.mkdir(exist_ok=True, parents=True)
with sync_playwright() as pw:
    chrome = Path(os.environ.get("ProgramFiles", "")) / "Google/Chrome/Application/chrome.exe"
    browser = pw.chromium.launch(executable_path=os.environ.get("BROWSER_EXE") or (str(chrome) if chrome.is_file() else None), headless=True)
    page = browser.new_page(viewport={"width":1440, "height":900}, locale="zh-CN")
    state = page.request.get(origin+"/rehearsal/status").json()
    assert state["ready"] and len(state["rooms"]) == 2
    page.goto(origin+"/rehearsal/")
    page.get_by_role("button", name="进入主持地图").click()
    expect(page.locator(".live-pill")).to_contain_text("实时")
    api = origin+"/api/v2/organizer/workspace/rooms/"
    first, second = state["rooms"]
    def people(room):
        return page.request.get(api+room["id"]).json()["members"]
    before, other = people(first), people(second)
    page.get_by_role("button", name="控场").click()
    with page.expect_response(lambda r:r.url.endswith("/simulated-players") and r.request.method=="POST") as wait:
        page.get_by_role("button", name=re.compile("添加.*模拟")).click()
    response=wait.value
    assert response.ok, response.text()
    result=response.json()
    for _ in range(30):
        players=people(first)
        p=next((m for m in players if m["id"]==result["playerId"]), None)
        if p and p["simulated"] and p["position"] and p["status"]=="active":break
        time.sleep(.4)
    else: raise AssertionError("new player did not automatically report location")
    assert len(players)==len(before)+1 and len(people(second))==len(other)
    assert all(m["simulated"] for m in before)
    page.get_by_role("button",name="找人").click()
    row=page.locator(".person-row").filter(has_text=result["name"])
    expect(row).to_contain_text("测试模拟")
    row.click()
    expect(page.locator(".inspector")).to_contain_text("测试模拟")
    pin=page.locator('[data-player="'+result["playerId"]+'"]')
    expect(pin).to_be_visible()
    assert "测试模拟" in (pin.get_attribute("aria-label") or "") or "测试模拟" in pin.inner_text()
    expect(page.locator(".inspector .metrics strong").first).to_have_text(re.compile(r"^[1-9][\d,]*$"), timeout=30000)
    current_room = page.request.get(api+first["id"]).json()
    detail = page.request.get(api+first["id"]+"/players/"+p["id"], params={"match": current_room["matchId"]}).json()
    fixes = {(point["lng"],point["lat"]) for point in detail["points"]}
    assert len(fixes) >= 2 and detail["steps"]["source"] == "simulation"
    page.screenshot(path=str(output/"simulated-player.png"))
    print(json.dumps({"added":result["name"],"firstBefore":len(before),"firstAfter":len(players),"second":len(other),
                      "marked":p["simulated"],"status":p["status"],"map":True,"list":True,"inspector":True,
                      "steps":detail["steps"]["count"],"distinctTrackPoints":len(fixes)},ensure_ascii=False))
    browser.close()
