"""Test custom-venue geography on loopback. --live fetches only one real map viewport."""
import argparse
import json
import math
import os
from pathlib import Path
import socket
import subprocess
import time
from urllib.request import urlopen

from playwright.sync_api import expect, sync_playwright

parser = argparse.ArgumentParser()
parser.add_argument("--live", action="store_true")
parser.add_argument("--out", type=Path, required=True)
args = parser.parse_args()
args.out.mkdir(parents=True, exist_ok=True)
backend = Path(__file__).resolve().parents[1]
lng, lat = 121.4939, 31.2416  # Known WGS84 point on land in Shanghai Lujiazui.
shanghai_gcj = {"lng": 121.49835419344727, "lat": 31.239604575789116}


def varint(value):
    out = bytearray()
    while value >= 128:
        out.append(128 | (value & 127))
        value >>= 7
    out.append(value)
    return bytes(out)


def block(field, payload):
    return varint(field * 8 + 2) + varint(len(payload)) + payload


def water_fixture(z, x, y):
    """Encode a 12-unit square exactly at the independently projected reference point."""
    n = 2 ** z
    u = (lng + 180) / 360
    v = (1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2
    px, py = round((u * n - x) * 4096), round((v * n - y) * 4096)
    layer = block(1, b"water")
    if 0 <= px < 4096 and 0 <= py < 4096:
        zz = lambda n: 2 * n if n >= 0 else -2 * n - 1
        geom = [9, zz(px-6), zz(py-6), 26, zz(12), 0, 0, zz(12), zz(-12), 0, 15]
        feature = bytes([24, 3]) + block(4, b"".join(map(varint, geom)))
        layer += block(2, feature)
    return block(3, layer + bytes([40]) + varint(4096) + bytes([120, 2]))


with socket.socket() as probe:
    probe.bind(("127.0.0.1", 0))
    port = probe.getsockname()[1]
origin = f"http://127.0.0.1:{port}"
launcher = "require('./v2/server').createServer({env:{NODE_ENV:'test',HOST:'127.0.0.1',ENABLE_LOCAL_TEST_IDENTITIES:'true',DATA_DIR:'memory://'}}).then(ctx=>ctx.server.listen("+str(port)+",'127.0.0.1'))"
node = subprocess.Popen(["node", "-e", launcher], cwd=backend, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
try:
    for _ in range(120):
        try:
            if urlopen(origin+"/ready", timeout=1).status == 200:
                break
        except OSError:
            pass
        time.sleep(.2)
    else:
        raise TimeoutError("local fixture")
    with sync_playwright() as pw:
        chrome = Path(os.environ.get("ProgramFiles", ""))/"Google/Chrome/Application/chrome.exe"
        browser = pw.chromium.launch(executable_path=os.environ.get("BROWSER_EXE") or
                                     (str(chrome) if chrome.is_file() else None), headless=True,
                                     args=["--no-proxy-server"])
        context = browser.new_context(viewport={"width": 1000, "height": 690}, locale="zh-CN")
        page = context.new_page()

        def post(path, data, token=None):
            headers = {"X-Organizer-Request": "1", "Origin": origin}
            if token:
                headers["Authorization"] = "Bearer " + token
            res = page.request.post(origin+path, data=data, headers=headers)
            assert res.ok, (path, res.status, res.text())
            return res.json()

        host = post("/api/v2/session/test", {})

        def venue(name, point, map_id):
            ring = [{"lng": point["lng"]+dx, "lat": point["lat"]+dy} for dx,dy in
                    [(-.0021,-.0017),(.0021,-.0017),(.0021,.0017),(-.0021,.0017)]]
            room = post("/api/v2/rooms", {"mapId":map_id, "venueFormat":"polygon-v1", "activityName":name,
                        "nickname":"现场测试点", "total":4, "cats":1, "mice":3,
                        "venue":{**point,"boundary":ring,"confirmed":True}}, host["token"])
            post("/api/v2/rooms/"+room["roomId"]+"/location", {**point, "accuracy":5, "coordinateSystem":"gcj02",
                       "sampledAt":round(time.time()*1000), "sampleSeq":1}, host["token"])
            return room

        shanghai = venue("上海陆家嘴自定义场", shanghai_gcj, "native-gcj02-v1")
        if not args.live:
            xuanwu = {"lat":32.0715232, "lng":118.793971}
            venue("玄武湖自定义场", xuanwu, "native-gcj02-v1")
            venue("内置场", xuanwu, "xuanwu-v4")
        ticket = post("/api/v2/rooms/"+shanghai["roomId"]+"/organizer/pair", {}, host["token"])
        post("/api/v2/organizer/login", {"code":ticket["code"]})
        responses, external, errors = [], [], []
        page.on("response", lambda res: responses.append(res) if "/basemap/" in res.url else None)
        page.on("request", lambda req: external.append(req.url) if not req.url.startswith(origin+"/") else None)
        page.on("pageerror", lambda err: errors.append(str(err)))
        if not args.live:
            failed, delayed, partial, held = False, False, False, []
            missed = set()

            def fake_tile(route):
                if delayed:
                    held.append(route)
                elif failed:
                    route.abort()
                elif partial and not missed:
                    missed.add(route.request.url)
                    route.abort()
                else:
                    coords = map(int, route.request.url.removesuffix(".pbf").split("/")[-3:])
                    route.fulfill(content_type="application/vnd.mapbox-vector-tile",
                                  headers={"Cache-Control":"no-store"}, body=water_fixture(*coords))

            page.route("**/basemap/*/*/*.pbf", fake_tile)
        page.goto(origin+"/organizer/")
        page.locator(".active-room").filter(has_text="上海陆家嘴自定义场").click()
        expect(page.locator(".live-chip")).to_contain_text("实时", timeout=18000)
        expect(page.get_by_role("link", name="© OpenStreetMap contributors")).to_be_visible()

        def tiles_ready():
            page.wait_for_function("""() => {const c=document.querySelector('canvas.native-tiles');
              return c&&Number(c.dataset.visible)>0&&c.dataset.visible===c.dataset.ready}""", timeout=45000)

        def alignment():
            expected = page.locator("canvas.native-tiles").evaluate("""c => {
              const d=c.getContext('2d').getImageData(0,0,c.width,c.height).data;
              let x=0,y=0,n=0;for(let i=0;i<d.length;i+=4){
                if(d[i]===173&&d[i+1]===215&&d[i+2]===226&&d[i+3]===255){
                  x+=(i/4)%c.width+.5;y+=Math.floor(i/4/c.width)+.5;n++;
                }}return n?[x/n,y/n]:null}""")
            assert expected, "independent reference geometry was not painted"
            pin = page.locator(".map-pin").first.evaluate("p=>[parseFloat(p.style.left),parseFloat(p.style.top)]")
            error = math.dist(pin, expected)
            assert error < 3, (error, pin, expected)
            return round(error, 3)

        try:
            tiles_ready()
        except Exception:
            page.screenshot(path=str(args.out/"tiles-unavailable.png"))
            print(json.dumps({"tileResponses":[r.status for r in responses], "pageErrors":errors,
                              "status":page.locator(".map-credit").inner_text()}, ensure_ascii=False), flush=True)
            raise
        result = {"browser":browser.version, "realNetwork":args.live, "browserProxy":False, "venue":"Shanghai Lujiazui",
                  "visibleTiles":int(page.locator("canvas.native-tiles").get_attribute("data-ready"))}
        if args.live:
            # Inspect the same bytes already downloaded for this one viewport; no other source requests.
            decoder = """import {VectorTile} from '@mapbox/vector-tile';import Pbf from 'pbf';
            let chunks=[];for await(const chunk of process.stdin)chunks.push(chunk);
            const t=new VectorTile(new Pbf(Buffer.concat(chunks))),layers={},names=[];
            for(const [k,l] of Object.entries(t.layers)){layers[k]=l.length;
              if(['transportation_name','poi','place','water_name'].includes(k)){
                for(let j=0;j<l.length&&names.length<30;j++){let f=l.feature(j).properties;
                  if(f.name&&!names.includes(f.name))names.push(f.name);}}}
            console.log(JSON.stringify({layers,names}))"""
            counts, names = {}, []
            for res in responses:
                assert res.ok and res.headers["content-type"].startswith("application/vnd.mapbox-vector-tile")
                assert "/basemap/14/" in res.url
                info = json.loads(subprocess.check_output(["node","--input-type=module","-e",decoder],
                                         input=res.body(), cwd=backend/"organizer-ui"))
                for k,v in info["layers"].items():
                    counts[k] = counts.get(k, 0)+v
                names.extend(info["names"])
            assert all(counts.get(k,0)>0 for k in ["building","water","transportation","transportation_name"])
            result["mapFeatures"] = {k:counts[k] for k in ["building","water","transportation","transportation_name"]}
            result["sampleLabels"] = list(dict.fromkeys(names))[:12]
            colors = page.locator("canvas.native-tiles").evaluate("""c=>{
              const a=c.getContext('2d').getImageData(0,0,c.width,c.height).data, counts={};
              for(let i=0;i<a.length;i+=4){const k=(a[i]<<16)+(a[i+1]<<8)+a[i+2];counts[k]=(counts[k]||0)+1}
              return ['d7d1c3','add7e2','fffdf5','f9d6a1'].map(hex=>counts[parseInt(hex,16)]||0)}""")
            assert colors[0]>1000 and colors[2]+colors[3]>500, colors
            result["renderedPixels"] = dict(zip(["building","water","road","mainRoad"], colors))
            page.get_by_role("button", name="添加模拟玩家", exact=True).click()
            expect(page.locator(".map-pin .pin-sim").first).to_have_text("测试模拟", timeout=18000)
            if page.get_by_label("关闭玩家详情").is_visible():
                page.get_by_label("关闭玩家详情").click()
            expect(page.locator(".lobby-actions")).to_contain_text("人已准备")
            page.screenshot(path=str(args.out/"shanghai-custom-map.png"))
            result.update({"lobbyAdd":True, "simulatedMapPin":True})
        else:
            result["alignmentPx"] = alignment()
            page.mouse.move(533,315)
            page.mouse.down()
            page.mouse.move(413,374,steps=6)
            page.mouse.up()
            tiles_ready()
            result["panErrorPx"] = alignment()
            page.get_by_role("button",name="放大地图").click()
            page.get_by_role("button",name="放大地图").click()
            tiles_ready()
            result["zoomErrorPx"] = alignment()

            def switch(name):
                page.locator(".switch-btn").click()
                page.locator(".room-row").filter(has_text=name).click()
                expect(page.locator(".live-chip")).to_contain_text("实时")

            delayed = True
            switch("玄武湖自定义场")
            page.wait_for_function("""() => {const c=document.querySelector('.field-map canvas');if(!c)return false;
              const v=c.getContext('2d').getImageData(0,0,c.width,c.height).data,colors=new Set();
              for(let i=0;i<v.length;i+=100){colors.add(v[i]);if(colors.size>15)return true}return false}""")
            assert held
            delayed, failed = False, True
            for req in held:
                req.abort()
            expect(page.locator(".tile-notice")).to_contain_text("本地场地资料")
            page.screenshot(path=str(args.out/"covered-offline.png"))
            switch("上海陆家嘴自定义场")
            expect(page.locator(".tile-notice")).to_contain_text("底图加载失败")
            expect(page.locator(".tile-notice")).not_to_contain_text("本地场地资料")
            failed = False
            page.get_by_role("button",name="重试").click()
            tiles_ready()
            switch("内置场")
            expect(page.locator("canvas.native-tiles")).to_have_count(0)
            partial = True
            switch("上海陆家嘴自定义场")
            expect(page.locator(".tile-notice")).to_contain_text("部分底图加载失败")
            canvas = page.locator("canvas.native-tiles")
            assert 0 < int(canvas.get_attribute("data-ready")) < int(canvas.get_attribute("data-visible"))
            partial = False
            page.get_by_role("button",name="重试").click()
            tiles_ready()
            assert not external, external
            # The default vector layer is private. Only an explicit basemap switch may request raster tiles.
            from base64 import b64decode
            from urllib.parse import urlparse, parse_qs
            raster_requests=[]
            def raster(route):
                parts=urlparse(route.request.url)
                assert parts.hostname in {"webrd0"+str(i)+".is.autonavi.com" for i in range(1,5)}
                assert set(parse_qs(parts.query))=={"lang","size","scale","style","x","y","z"}
                assert route.request.headers.get("referer") is None
                raster_requests.append(parts.hostname)
                route.fulfill(content_type="image/png",body=b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+lmXsAAAAASUVORK5CYII="))
            page.route("https://*.is.autonavi.com/**",raster)
            page.get_by_role("button",name="切换高德底图").click()
            expect(page.locator(".map-credit")).to_contain_text("高德地图")
            page.wait_for_function("performance.getEntriesByType('resource').some(r=>r.name.includes('.is.autonavi.com/appmaptile'))")
            assert raster_requests
            assert all(urlparse(u).hostname in raster_requests for u in external)
            result["optionalRasterHosts"]=sorted(set(raster_requests))
            result["optionalRasterRequests"]=len(raster_requests)
            external.clear()
            page.get_by_role("button",name="切换矢量底图").click()
            tiles_ready()
            page.screenshot(path=str(args.out/"custom-field.png"))
            result.update({"coveredWhileLoading":True, "coveredOffline":True, "uncoveredOffline":True,
                           "partialFailureKeepsMap":True, "retry":True, "builtInVector":True})
        assert not external, external
        assert not errors, errors
        result.update({"thirdPartyBrowserRequests":0, "pageErrors":errors})
        (args.out/"browser-check.json").write_text(json.dumps(result, ensure_ascii=False, indent=2)+"\n", encoding="utf-8")
        print(json.dumps(result), flush=True)
        browser.close()
finally:
    node.terminate()
    node.wait(timeout=15)
