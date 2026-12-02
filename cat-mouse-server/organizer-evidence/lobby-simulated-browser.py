"""Verify the WeChat preparation page and both desktop entry points using a disposable real room."""
import json
import os
import subprocess
from pathlib import Path
from uuid import uuid4
from playwright.sync_api import expect, sync_playwright

server = Path(__file__).resolve().parents[1]
boot = """
require('./v2/server').createServer({env:{NODE_ENV:'test',ENABLE_LOCAL_TEST_IDENTITIES:'true',
HOST:'127.0.0.1',DATA_DIR:'memory://'}}).then(c=>c.server.listen(0,'127.0.0.1',()=>console.log(c.server.address().port)))
.catch(e=>{console.error(e);process.exitCode=1});
"""


def run(browser, origin):
    context = browser.new_context(locale="zh-CN", viewport={"width": 1360, "height": 840})
    req = context.request
    api = origin+"/api/v2"
    def post(path, body, user=None, allowed=True):
        headers={"Origin":origin,"X-Organizer-Request":"1"}
        if user:
            headers["Authorization"]="Bearer "+user["token"]
        r=req.post(api+path, data=body, headers=headers)
        if allowed:
            assert r.ok, (path,r.status,r.text())
        else:
            assert r.status in (401,403), (path,r.status)
        return r.json()

    host = post("/session/test", {})
    guest = post("/session/test", {})
    created = post("/rooms", {"activityName":"签到联测","hostMode":"referee","nickname":"场外房主","total":4,
                          "cats":2,"mice":2,"target":1,"venue":{"mapId":"seu-sipailou-v1","lat":32.05551,
                          "lng":118.79991,"radiusM":160,"confirmed":True}}, host)
    room_id=created["roomId"]
    path="/rooms/"+room_id
    def snapshot(user):
        r=req.get(api+path,headers={"Authorization":"Bearer "+user["token"]})
        assert r.ok
        return r.json()
    assert snapshot(host)["match"] is None
    post(path+"/join",{"nickname":"现场队员"},guest)
    post(path+"/simulated-players",{"commandId":str(uuid4())},guest,allowed=False)
    subprocess.run(["node","organizer-evidence/lobby-simulated-mini.cjs"],cwd=server,check=True,
                   input=json.dumps({"origin":origin,"host":host,"roomId":room_id}),text=True,
                   creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0))
    assert "lobbySimulatedPositions" not in snapshot(guest)

    code=post(path+"/organizer/pair",{},host)["code"]
    page=context.new_page()
    page.goto(origin+"/organizer/")
    page.locator("#pair").fill(code)
    page.get_by_role("button",name="进入房间中控台").click()
    page.locator(".active-room").filter(has_text="签到联测").click()
    expect(page.locator(".phase-tag")).to_contain_text("准备入场")
    expect(page.locator(".lobby-actions")).to_contain_text("1 / 4")
    page.get_by_role("button",name="添加模拟玩家").click()
    expect(page.locator(".map-pin .pin-sim")).to_have_count(2,timeout=15000)
    expect(page.locator(".lobby-actions")).to_contain_text("2 / 4",timeout=15000)

    desk=context.new_page()
    desk.goto(origin+"/organizer/desk.html")
    expect(desk.locator("#phase")).to_have_text("准备入场")
    expect(desk.locator("#start")).to_be_disabled()
    desk.get_by_role("button",name="添加模拟玩家").dblclick()
    expect(desk.locator("#ready")).to_have_text("3 / 4",timeout=15000)
    expect(desk.locator("#roster .roster-item").filter(has_text="测试模拟")).to_have_count(3)
    expect(page.locator(".map-pin .pin-sim")).to_have_count(3,timeout=15000)
    # The human member still has to check in. The off-field host does not take a seat.
    import time
    post(path+"/location",{"lat":32.05551,"lng":118.79991,"sampledAt":int(time.time()*1000),
                            "sampleSeq":1,"accuracy":4,"coordinateSystem":"gcj02"},guest)
    post(path+"/ready",{"ready":True},guest)
    lobby=snapshot(host)
    roles=lobby["lobbyRoles"]
    cat=next(pid for pid,team in roles.items() if team=="cat")
    mouse=next(pid for pid,team in roles.items() if team=="mouse")
    post(path+"/lobby-swap",{"playerA":cat,"playerB":mouse,"expectedVersion":lobby["version"]},host)
    chosen=snapshot(host)["lobbyRoles"]
    expect(desk.locator("#start")).to_be_enabled(timeout=12000)
    desk.locator("#start").click()
    expect(desk.locator("#phase")).to_have_text("躲藏阶段",timeout=12000)
    after=snapshot(host)
    assert after["rules"]["cats"]==2 and after["rules"]["mice"]==2
    assert {p["id"]:p["role"] for p in after["roster"] if not p["isReferee"]}==chosen
    assert "lobbySimulatedPositions" not in after
    print("PASS real preparation lobby: three entry points, three marked map pins, participant denied, no leaked preparation positions, 4/4 ready, custom 2:2 swapped teams preserved at start")


if __name__=="__main__":
    proc=subprocess.Popen(["node","-e",boot],cwd=server,stdout=subprocess.PIPE,text=True,
                          creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0))
    try:
        origin="http://127.0.0.1:"+str(int(proc.stdout.readline().strip()))
        with sync_playwright() as pw:
            chrome=Path(os.environ.get("ProgramFiles",""))/"Google/Chrome/Application/chrome.exe"
            browser=pw.chromium.launch(executable_path=os.environ.get("BROWSER_EXE") or (str(chrome) if chrome.is_file() else None))
            run(browser,origin)
            browser.close()
    finally:
        proc.kill()
        proc.wait()
