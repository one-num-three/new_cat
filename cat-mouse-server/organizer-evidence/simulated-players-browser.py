"""Verify direct entry, existing desk roles and a new participant in a loopback rehearsal."""
import json
import os
import re
import sys
import time
from pathlib import Path
from urllib.parse import urlparse
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright

origin = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:4178"
assert urlparse(origin).hostname == "127.0.0.1"
output = Path(sys.argv[2]) if len(sys.argv) > 2 else Path(__file__).resolve().parents[2]/".local-test-tmp"/"direct-entry"/"local-browser"
output.mkdir(exist_ok=True, parents=True)
with sync_playwright() as pw:
    chrome = Path(os.environ.get("ProgramFiles", "")) / "Google/Chrome/Application/chrome.exe"
    browser = pw.chromium.launch(executable_path=os.environ.get("BROWSER_EXE") or (str(chrome) if chrome.is_file() else None), headless=True)
    options = {"viewport":{"width":1440, "height":900}, "locale":"zh-CN"}
    desk = origin+"/api/v2/organizer"
    headers = {"X-Organizer-Request":"1", "Origin":origin}
    entry = origin+"/organizer/"
    def session(context):
        matches = [c for c in context.cookies(desk+"/state") if c["name"]=="catmouse_desk"]
        assert len(matches)==1 and matches[0]["httpOnly"] and matches[0]["sameSite"]=="Strict"
        return matches[0]["value"]

    def open_host(context, count):
        assert not context.cookies()
        tab=context.new_page()
        # URL navigation is the first authenticated workflow. No form input or button clicks.
        tab.goto(entry)
        tab.locator(".active-room").filter(has_text="湖畔追逐赛").click()
        expect(tab.locator(".live-chip")).to_contain_text("实时",timeout=20000)
        expect(tab.locator(".map-pin")).to_have_count(count,timeout=10000)
        expect(tab.locator("#pair")).not_to_be_visible()
        assert tab.request.get(desk+"/state").json()["role"]=="host"
        return tab

    host=browser.new_context(**options)
    state = host.request.get(origin+"/rehearsal/status").json()
    assert state["ready"] and len(state["rooms"]) == 2
    first, second = state["rooms"]
    page = open_host(host,first["count"])
    original=session(host)
    page.reload()
    page.locator(".active-room").filter(has_text="湖畔追逐赛").click()
    expect(page.locator(".live-chip")).to_contain_text("实时",timeout=15000)
    assert session(host)==original
    page.screenshot(path=str(output/"direct-map.png"))

    guest=browser.new_context(**options)
    open_host(guest,first["count"])
    assert session(guest)!=original
    guest.close()

    official=browser.new_context(**options)
    pair=official.request.post(origin+"/rehearsal/pair",data={"room":first["id"],"role":"referee"},headers=headers)
    assert pair.ok and pair.json()["role"]=="referee"
    signin=official.request.post(desk+"/login",data={"code":pair.json()["code"]},headers=headers)
    assert signin.ok and signin.json()["role"]=="referee"
    referee_session=session(official)
    ref_page=official.new_page()
    ref_page.goto(entry)
    expect(ref_page.locator("#role")).to_have_text("裁判",timeout=15000)
    assert session(official)==referee_session and official.request.get(desk+"/state").json()["role"]=="referee"
    bootstrap=official.request.post(desk+"/rehearsal-session",data={},headers=headers)
    assert bootstrap.status==403 and "set-cookie" not in bootstrap.headers
    assert session(official)==referee_session
    assert official.request.get(desk+"/workspace").status==403
    forbidden=official.request.post(desk+"/workspace/rooms/"+first["id"]+"/simulated-players",data={"commandId":str(uuid4())},headers=headers)
    assert forbidden.status==403
    ref_page.screenshot(path=str(output/"existing-referee.png"))
    official.close()
    api = origin+"/api/v2/organizer/workspace/rooms/"
    def people(room):
        return page.request.get(api+room["id"]).json()["members"]
    before, other = people(first), people(second)
    page.get_by_role("button", name="控场").click()
    with page.expect_response(lambda r:r.url.endswith("/simulated-players") and r.request.method=="POST") as wait:
        page.get_by_role("button", name="+1 模拟玩家",exact=True).click()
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
    page.get_by_role("button",name="成员 (").click()
    row=page.locator(".person-row").filter(has_text=result["name"])
    expect(row).to_contain_text("测试模拟")
    row.click()
    expect(page.locator(".inspector-pane")).to_contain_text("测试模拟")
    pin=page.locator('[data-player="'+result["playerId"]+'"]')
    expect(pin).to_be_visible()
    assert "测试模拟" in (pin.get_attribute("aria-label") or "") or "测试模拟" in pin.inner_text()
    expect(page.locator(".inspector-pane .metrics strong").first).to_have_text(re.compile(r"^[1-9][\d,]*$"), timeout=30000)
    current_room = page.request.get(api+first["id"]).json()
    detail = page.request.get(api+first["id"]+"/players/"+p["id"], params={"match": current_room["matchId"]}).json()
    fixes = {(point["lng"],point["lat"]) for point in detail["points"]}
    assert len(fixes) >= 2 and detail["steps"]["source"] == "simulation"
    page.screenshot(path=str(output/"simulated-player.png"))
    evidence={"browser":browser.version,"directEntry":True,"reusedOnReload":True,"independentSessions":2,
              "existingRole":"referee","refereeEntryStatus":bootstrap.status,"refereeAddStatus":forbidden.status,
              "added":result["name"],"firstBefore":len(before),"firstAfter":len(players),"second":len(other),
              "marked":p["simulated"],"status":p["status"],"map":True,"list":True,"inspector":True,
              "steps":detail["steps"]["count"],"distinctTrackPoints":len(fixes)}
    report=json.dumps(evidence,ensure_ascii=False,indent=2)
    (output/"browser-check.json").write_text(report+"\n",encoding="utf-8")
    print(report)
    browser.close()
