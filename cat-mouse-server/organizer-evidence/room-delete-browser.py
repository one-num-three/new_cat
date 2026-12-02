"""Exercise room deletion in two real Chromium tabs on a private, disposable loopback server."""
import base64
import hashlib
import os
import secrets
import subprocess
import time
from pathlib import Path
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright

server_dir = Path(__file__).resolve().parents[1]
node_boot = """
const {createServer}=require('./v2/server');
createServer({env:{NODE_ENV:'test',ENABLE_LOCAL_TEST_IDENTITIES:'true',DATA_DIR:'memory://',
  HOST:'127.0.0.1',ORGANIZER_PASSWORD_ACTOR:process.env.FIXTURE_ACTOR,
  ORGANIZER_PASSWORD_HASH:process.env.FIXTURE_HASH}}).then(ctx=>{
  ctx.server.listen(0,'127.0.0.1',()=>console.log(ctx.server.address().port));
}).catch(e=>{console.error(e);process.exitCode=1});
"""


def run(browser, origin, password):
    context = browser.new_context(locale="zh-CN", viewport={"width": 1280, "height": 800})
    request = context.request
    headers = {"Origin": origin, "X-Organizer-Request": "1"}
    api = origin + "/api/v2"

    def post(path, data, user=None):
        auth = {"Authorization": "Bearer " + user["token"]} if user else {}
        response = request.post(api + path, data=data, headers={**headers, **auth})
        assert response.ok, (path, response.status, response.text())
        return response.json()

    def open_controls(tab):
        tab.get_by_role("button", name="控场").click()
        tab.get_by_role("button", name="删除当前房间").click()

    def choose(tab, name):
        if name not in tab.locator(".venue-label").inner_text():
            tab.locator(".switch-btn").click()
            tab.locator(".room-row").filter(has_text=name).click()
        expect(tab.locator(".venue-label")).to_contain_text(name)

    venue = {"lat": 32.05551, "lng": 118.79991, "radiusM": 400, "confirmed": True}
    users = [post("/session/test", {}) for _ in range(4)]
    def create_room(name):
        return post("/rooms", {"total": 4, "cats": 1, "mice": 3, "target": 3, "nickname": "现场房主",
                               "activityName": name, "venue": venue}, users[0])

    first = create_room("删除演练甲")
    second = create_room("删除演练乙")
    first_path = "/rooms/" + first["roomId"]
    for index, user in enumerate(users):
        if index:
            post(first_path + "/join", {"nickname": "队员" + str(index)}, user)
        post(first_path + "/location", {"lat": venue["lat"] + index * .00001, "lng": venue["lng"], "accuracy": 3,
                                       "sampledAt": int(time.time()*1000), "sampleSeq": 1, "coordinateSystem": "gcj02"}, user)
        post(first_path + "/ready", {"ready": True}, user)
    match = post(first_path + "/start", {}, users[0])["match"]["id"]

    main = context.new_page()
    main.goto(origin + "/organizer/")
    main.get_by_role("button",name="使用运营密码登录").click()
    main.get_by_label("运营密码").fill(password)
    main.get_by_role("button", name="进入房间中控台").click()
    expect(main.get_by_role("heading", name="选择房间")).to_be_visible()
    expect(main.locator(".active-room")).to_have_count(2)
    evidence = os.environ.get("ROOM_DIRECTORY_EVIDENCE")
    if evidence:
        Path(evidence).mkdir(parents=True, exist_ok=True)
        main.screenshot(path=str(Path(evidence)/"01-选择房间.png"))
    main.locator(".active-room").filter(has_text="删除演练甲").click()
    expect(main.locator(".live-chip")).to_contain_text("实时")
    observer = context.new_page()
    observer.goto(origin + "/organizer/")
    observer.locator(".active-room").filter(has_text="删除演练甲").click()
    expect(observer.locator(".live-chip")).to_contain_text("实时")
    choose(main, "删除演练甲")
    choose(observer, "删除演练甲")

    deleted_ids = []
    main.on("request", lambda r: deleted_ids.append(r.url.rsplit("/", 1)[-1]) if r.method == "DELETE" else None)
    open_controls(main)
    confirmation = main.locator(".remove-room")
    for text in ["删除演练甲", first["code"], "当前活动将立即结束", "历史报告会保留"]:
        expect(confirmation).to_contain_text(text)
    confirmation.get_by_role("button", name="取消").click()
    assert not deleted_ids
    main.get_by_role("button", name="删除当前房间").click()
    choose(main, "删除演练乙")
    expect(main.get_by_role("button", name="确认删除",exact=True)).to_have_count(0)
    assert not deleted_ids
    choose(main, "删除演练甲")
    open_controls(main)
    confirm = main.get_by_role("button", name="确认删除",exact=True)
    def delete_response(response):
        return response.request.method == "DELETE" and response.url.endswith(first_path)
    with main.expect_response(delete_response) as pending:
        confirm.dblclick()
    assert pending.value.ok and deleted_ids == [first["roomId"]]
    for page in [main, observer]:
        expect(page.get_by_role("heading",name="选择房间")).to_be_visible(timeout=25000)
        expect(page.locator(".active-room")).to_have_count(1)
        expect(page.locator(".archived-round")).to_contain_text("删除演练甲")
        page.locator(".active-room").filter(has_text="删除演练乙").click()
    archived = request.get(api + "/organizer/workspace"+first_path+"/reports/"+match)
    assert archived.ok and archived.json()["matchId"] == match
    open_controls(main)
    # A membership change between opening and confirming must require a new confirmation.
    post("/rooms/"+second["roomId"]+"/join", {"nickname":"迟到的队员"}, users[1])
    main.get_by_role("button", name="确认删除",exact=True).click()
    expect(main.locator(".toast")).to_contain_text("重新确认删除")
    expect(main.get_by_role("button", name="确认删除",exact=True)).to_have_count(0)
    main.get_by_role("button", name="删除当前房间").click()
    main.get_by_role("button", name="确认删除",exact=True).click()
    for page in [main, observer]:
        expect(page.get_by_role("heading",name="选择房间")).to_be_visible(timeout=25000)
        expect(page.locator(".active-room")).to_have_count(0)
        expect(page.locator(".archived-round")).to_have_count(1)
        expect(page.locator(".map-pin")).to_have_count(0)
    main.set_viewport_size({"width":390,"height":844})
    if evidence:
        main.screenshot(path=str(Path(evidence)/"02-无当前房间与历史.png"))
    main.locator(".archived-round").click()
    expect(main.locator(".report-score")).to_contain_text("猫队")
    expect(main.get_by_text("现场房主",exact=True)).to_be_visible()
    assert main.evaluate("document.documentElement.scrollWidth <= innerWidth")
    if evidence:
        main.screenshot(path=str(Path(evidence)/"03-场次复盘.png"))
    main.get_by_role("button",name="返回房间列表").click()
    expect(main.locator(".archived-round")).to_have_count(1)
    context.close()
    print("PASS real Chromium: cancel, switch-room guard, duplicate click, two-tab deletion, archived report, stale version, last-room empty state")


if __name__ == "__main__":
    secret = secrets.token_urlsafe(24)
    salt = secrets.token_bytes(16)
    encode = lambda b: base64.urlsafe_b64encode(b).decode().rstrip("=")
    key = hashlib.scrypt(secret.encode(), salt=salt, n=32768, r=8, p=1, dklen=32, maxmem=64*1024*1024)
    env = {**os.environ, "FIXTURE_ACTOR":str(uuid4()), "FIXTURE_HASH":"scrypt:v1:"+encode(salt)+":"+encode(key)}
    proc = subprocess.Popen(["node", "-e", node_boot], cwd=server_dir, env=env, stdout=subprocess.PIPE, text=True,
                            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    try:
        port = int(proc.stdout.readline().strip())
        chrome = Path(os.environ.get("ProgramFiles", ""))/"Google/Chrome/Application/chrome.exe"
        with sync_playwright() as pw:
            browser = pw.chromium.launch(executable_path=os.environ.get("BROWSER_EXE") or (str(chrome) if chrome.is_file() else None))
            run(browser, "http://127.0.0.1:"+str(port), secret)
            browser.close()
    finally:
        proc.kill()
        proc.wait()
