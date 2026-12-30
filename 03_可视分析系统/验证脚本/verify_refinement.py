"""Run python 验证脚本/verify_refinement.py http://127.0.0.1:8974/ with the local service running."""

import hashlib
import json
import re
import sys
import threading
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import parse_qsl, urlencode, urlsplit

from playwright.sync_api import expect, sync_playwright
from verify_linking import verify

root = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(root))
from build_static import build_bundle

out = root.parent / "04_分析结果与验证"
shots = out / "实测截图" / "交互精修"
shots.mkdir(exist_ok=True)
report = out / "验证记录" / "交互精修.json"


class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def run(t, url, tag):
    print(tag, flush=True)
    t.set_default_timeout(9000)
    errors = []
    t.on("pageerror", lambda e: errors.append(str(e)))
    L = t.locator
    click = t.click
    q = lambda: dict(parse_qsl(urlsplit(t.url).query))
    result = {"case": tag, "captures": [], "layout": []}

    def snap(name, full=False):
        t.mouse.move(2, 2)
        t.wait_for_timeout(550)
        issues = t.evaluate(
            """()=>{
        const issues=[];
        if(document.documentElement.scrollWidth>innerWidth+2)issues.push("page overflow");
        for(const sel of ["#time [data-day] text","#map g:first-of-type text","#desk nav>*","#linked-days span",".cases>*",".metrics strong",".edition-nav button","#desk .selectionRow>*"]){
          const nodes=[...document.querySelectorAll(sel)].filter(e=>e.checkVisibility({visibilityProperty:true}));
          nodes.forEach((e,i)=>{
            const a=e.getBoundingClientRect();
            if(a.left< -1||a.right>innerWidth+1) issues.push(sel+" clipped "+e.textContent.slice(0,18));
            if(e.closest("svg")){const box=e.closest("svg").getBoundingClientRect();if(a.left<box.left-1||a.right>box.right+1||a.top<box.top-2||a.bottom>box.bottom+2)issues.push(sel+" svg "+e.textContent)}
            for(const other of nodes.slice(i+1)){
              const b=other.getBoundingClientRect();
              if(Math.min(a.right,b.right)-Math.max(a.left,b.left)>1&&Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)>1)issues.push(sel+" overlap "+e.textContent.slice(0,18));
            }
          })
        }
        return issues}"""
        )
        result["layout"].append([name, issues])
        if issues:
            print(name, issues, flush=True)
        assert not re.search(r"\b(NaN|Infinity|undefined)\b", L("body").inner_text())
        file = f"{tag}-{name}.png"
        if L("#time").is_visible():
            delta = t.evaluate(
                """()=>{
              const hi=Number(new URLSearchParams(location.search).get("hi"));
              const node=document.querySelectorAll("#trend0 circle")[hi+7];
              const a=node.getBoundingClientRect(), b=document.querySelector("#cursor").getBoundingClientRect();
              return Math.abs(a.x+a.width/2-b.x);
            }"""
            )
            assert delta < 1, (name, delta)
        t.screenshot(path=shots / file)
        if full:
            L("#bench").evaluate("e=>e.scrollIntoView({block:'center'})")
            t.wait_for_timeout(220)
            second = f"{tag}-{name}-details.png"
            t.screenshot(path=shots / second)
            result["captures"].append(second)
            t.evaluate("window.scrollTo(0,0)")
        result["captures"].append(file)

    t.goto(url)
    expect(L("#stats")).to_contain_text("2199 条")
    expect(L("#only")).to_be_hidden()
    click('#bars [data-topic="4"]')
    picked = q()["pickedBits"]
    expect(L("#selection")).to_contain_text("已选 39 帖 · 命中 39 帖")
    result["metrics"] = L("#bench").inner_text()
    snap("selection", True)
    click("#play")
    t.wait_for_timeout(1150)
    click("#play")
    assert q()["pickedBits"] == picked and q()["hi"] == "-6", q()
    result["pause"] = L("#selection").inner_text()
    click("#options summary")
    for key, val in [
        ("color", "2"),
        ("size", "1"),
        ("shape", "1"),
        ("speed", "2"),
        ("mode", "2"),
    ]:
        t.select_option("#" + key, val)
    click("#options summary")
    for mode in ["1", "2", "0", "1"]:
        t.select_option("#scaleTime", mode)
        assert q()["pickedBits"] == picked
    click('[data-range="5"]')
    t.evaluate("()=>{for(let i=0;i<18;i++)document.querySelector('#next').click()}")
    assert q()["hi"] == "-5" and q()["pickedBits"] == picked
    snap("normalized")
    click('[data-range="5"]')
    box = L("#strip").bounding_box()
    t.mouse.move(box["x"] + 4, box["y"] + 8)
    t.mouse.down()
    t.mouse.move(box["x"] + box["width"] * 0.31, box["y"] + 8, steps=9)
    t.mouse.up()
    assert int(q()["lo"]) > -7 and q()["pickedBits"] == picked
    click("#back")
    assert q()["pickedBits"] == picked and q()["lo"] == "-7"
    t.select_option("#scaleTime", "2")
    L('#time [data-day="0"] rect').hover()
    expect(L("#selection")).to_contain_text("预览")
    t.mouse.move(5, 1)
    click("#capture")
    click("#experiment")
    for n in [1, 4, 2, 3]:
        L("#top").fill(str(n))
        expect(L("#number")).to_have_text(f"{n} 帖")
    result["experiment"] = L("#result").inner_text()[:540]
    snap("experiment")
    click("#apply")
    assert q()["pickedBits"] == picked and q()["exclude"]
    click("#capture")
    click("#archive")
    expect(L("#columns article")).to_have_count(2)
    assert (
        L("#columns article").first.inner_text()
        != L("#columns article").last.inner_text()
    )
    snap("states")
    assert "1534" in L("#columns article").last.inner_text()
    assert "11-03 · 584 条" in L("#columns article").first.inner_text()
    assert "11-07 · 177 条" in L("#columns article").last.inner_text()
    L("#columns a").first.click()
    expect(L("#selection")).to_contain_text("命中 39 帖")
    assert "exclude" not in q() and q()["ui_scaleTime"] == "2"
    click("#weights")
    expect(L("#columns article")).to_have_count(2)
    assert "帖子等权" in L("#stateB option:checked").inner_text()
    t.select_option("#stateB", "1")
    assert "作者等权" in L("#stateB option:checked").inner_text()
    assert "评论等权" in L("#stateA option:checked").inner_text()
    snap("weights")
    t.keyboard.press("Escape")
    t.wait_for_timeout(150)
    click('#bars [data-topic="3"]', modifiers=["Shift"])
    assert q()["pickedBits"] != picked
    click("#clear")
    L("#map").scroll_into_view_if_needed()
    box = L("#map").bounding_box()
    t.mouse.move(box["x"] + 2, box["y"] + 3)
    t.mouse.down()
    t.mouse.move(box["x"] + box["width"] - 2, box["y"] + box["height"] - 3, steps=15)
    t.mouse.up()
    result["brush"] = L("#selection").inner_text()
    assert int(re.search(r"\d+", result["brush"])[0]) >= 110, result
    snap("brush", True)
    click("#remove")
    expect(L("#stats")).to_contain_text(" 0 条评论")
    expect(L("#selection")).to_contain_text("命中 0 帖")
    snap("empty", True)
    click("#back")
    click("#clear")
    click('#bars [data-topic="4"]')
    click('[data-page="overview"]')
    for panel, sel in [
        ("overview", "[data-issue]"),
        ("words", "[data-keyword]"),
        ("phase", "[data-issue]"),
        ("replies", "[data-dir],[data-uid],[data-relation]"),
        ("model", "[data-source-name]"),
    ]:
        if panel != "overview":
            click(f'[data-panel="{panel}"]')
        expect(L(f"#{panel}-panel")).to_be_visible()
        expect(L("#linked-summary")).to_contain_text("条评论")
        expect(L("#linked-title")).to_contain_text("39 帖")
        target = L(f"#{panel}-panel :is({sel}):visible").first
        target.evaluate("e=>e.scrollIntoView({block:'center'})")
        target.hover()
        expect(L("#linked-title")).to_contain_text("预览")
        result[panel] = L("#linked-summary").inner_text()
        snap(panel)
        assert len(q()["picked"].split(",")) == 39
    dot = L('.map-dot[tabindex="0"]').first
    dot.focus()
    first = dot.get_attribute("data-post-id")
    t.keyboard.press("ArrowRight")
    expect(L(".map-dot:focus")).not_to_have_attribute("data-post-id", first)
    expect(L("#linked-title")).to_contain_text("预览")
    click("#link-exclude")
    expect(L("#linked-title")).to_contain_text("39 帖")
    expect(L("#linked-summary")).to_contain_text("0 帖 · 0 条评论")
    click("#undo")
    expect(L("#linked-summary")).to_contain_text("1171 条评论")
    click("#return-desk")
    expect(L("#selection")).to_contain_text("命中 39 帖")
    assert q()["pickedBits"] == picked and q()["ui_scaleTime"] == "2"
    click('.cases a[href*="flow"]')
    expect(L("#filters")).to_contain_text("正 → 负")
    assert q()["flow"] == "3"
    click('.cases a[href*="replies"]')
    expect(L("#linked-summary")).to_contain_text("条评论")
    assert q()["direction"] == "cross"
    result["errors"] = errors
    assert not errors, errors
    return result



def verify_edges(browser, base):
    """Check malformed share links, saved-state recovery and narrow layouts."""
    checks = []
    for width in (320, 360, 390):
        page = browser.new_page(viewport={"width": width, "height": 844})
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        for panel in ("", "overview", "words", "phase", "replies", "model"):
            page.goto(base + ("?panel=" + panel if panel else ""))
            if panel:
                expect(page.locator(f"#{panel}-panel")).to_be_visible()
                expect(page.locator("#linked-summary")).to_contain_text("条评论")
            else:
                expect(page.locator("#stats")).to_contain_text("2199 条")
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth + 1"), (width, panel, page.evaluate("document.documentElement.scrollWidth"))
        page.goto(base + "?explore=election&topic=999&focusSide=bad&ui_color=invalid&keep=f&threads=unknown")
        expect(page.locator("#stats")).to_contain_text("2199 条")
        assert "topic" not in dict(parse_qsl(urlsplit(page.url).query))
        page.evaluate("localStorage.setItem('review:states:1', JSON.stringify({invalid:true}))")
        page.reload()
        expect(page.locator("#stats")).to_contain_text("2199 条")
        page.locator("#capture").click()
        page.locator("#archive").click()
        expect(page.locator("#columns article").first).to_contain_text("11-03 · 584 条")
        page.evaluate("""() => {
            const key = 'review:states:1';
            const items = JSON.parse(localStorage.getItem(key));
            delete items[0].version;
            items[0].values[5] = '11-10 · 584 条';
            localStorage.setItem(key, JSON.stringify(items));
        }""")
        page.reload()
        expect(page.locator("#stats")).to_contain_text("2199 条")
        page.locator("#archive").click()
        expect(page.locator("#columns article").first).to_contain_text("11-03 · 584 条")
        page.keyboard.press("Escape")
        page.click('[data-range="2"]')
        expect(page.locator('#time [data-day="0"] text')).to_have_css("opacity", "1")
        expect(page.locator('#time [data-day="0"] text')).to_be_visible()
        assert page.evaluate("""() => {
            for (let i = 0; i < 15; i++) {
                document.querySelector('#next').click();
                const ticks = [...document.querySelectorAll('#time [data-day] text')]
                  .filter(el => el.checkVisibility({opacityProperty:true,visibilityProperty:true}));
                if (ticks.length !== 1 || ticks[0].textContent !== document.querySelector('#period').textContent.slice(0,5)) return false;
            }
            return true;
        }""")
        page.goto(base + "?panel=words&event=toString&metric=constructor")
        expect(page.locator("#linked-summary")).to_contain_text("584 条评论")
        assert not errors, errors
        checks.append(f"{width}px: six routes, malformed URL, saved-state recovery, legacy snapshot migration, peak date and 15 single-day labels")
        page.close()
    return checks


def verify_interruptions(browser, base, static):
    """Check cancellations, URL persistence, loading recovery and animation in progress."""
    page = browser.new_page(viewport={"width": 1366, "height": 768})
    errors, requests = [], []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("request", lambda req: requests.append(urlsplit(req.url).path))
    page.goto(base)
    expect(page.locator("#stats")).to_contain_text("2199 条")
    drift = page.evaluate("""async () => {
        let worst = 0;
        for (const range of [2, 4, 5]) {
            document.querySelector('[data-range="' + range + '"]').click();
            const hi = Number(new URLSearchParams(location.search).get("hi"));
            for (let i = 0; i < 10; i++) {
                await new Promise(requestAnimationFrame);
                const dot = document.querySelectorAll("#trend0 circle")[hi + 7].getBoundingClientRect();
                const marker = document.querySelector("#cursor").getBoundingClientRect();
                worst = Math.max(worst, Math.abs(dot.x + dot.width / 2 - marker.x));
            }
        }
        return worst;
    }""")
    assert drift < 1, drift
    page.click('#bars [data-topic="4"]')
    for selector in ("#map", "#strip"):
        page.locator(selector).scroll_into_view_if_needed()
        box = page.locator(selector).bounding_box()
        page.mouse.move(box["x"] + 2, box["y"] + 4)
        page.mouse.down()
        page.mouse.move(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2, steps=6)
        page.keyboard.press("Escape")
        page.mouse.up()
        expect(page.locator("#selection")).to_contain_text("已选 39 帖")
        expect(page.locator("#stats")).to_contain_text("2199 条")
    page.click("#options summary")
    page.select_option("#weight", "1")
    page.click("#options summary")
    page.locator("#words button").first.click()
    saved = dict(parse_qsl(urlsplit(page.url).query))
    assert saved.get("pin") and saved["wmode"] == "author"
    page.click("#deskReset")
    page.click("#back")
    assert dict(parse_qsl(urlsplit(page.url).query)) == saved
    requests.clear()
    if not static:
        page.route("**/api/view?*", lambda route: route.fulfill(status=503), times=1)
    page.goto(base + "?panel=overview")
    if not static:
        expect(page.locator("#status")).to_contain_text("加载失败")
        page.click("#reset")
    expect(page.locator("#linked-summary")).to_contain_text("584 条评论")
    assert requests.count("/data.json") == 1, requests
    assert not errors, errors
    page.close()
    return {"maxCursorDriftPx": drift, "dataRequests": 1, "resetRetry": "static" if static else "passed"}


def verify_static_filters(browser, static, local):
    """The static cache must distinguish each combination of scope and flow."""
    page = browser.new_page()
    page.goto(static + "?panel=overview")
    expect(page.locator("#linked-summary")).to_contain_text("条评论")
    cases = 0
    for event in ("election", "capitol"):
        for scope, flow in [("", 0), ("Liberal", 0), ("Conservative", 0),
                            ("", 3), ("Liberal", 3), ("Conservative", 3), ("", 0)]:
            path = "/api/view?" + urlencode(dict(event=event, lo=-7, hi=7, scope=scope, flow=flow))
            response = page.request.get(local.rstrip("/") + path)
            assert response.ok, path
            expected = response.json()
            actual = page.evaluate("async path => (await STATIC_API.get(path)).json()", path)
            for key in ("counts", "weighted_counts", "overview_peaks", "timeline"):
                assert actual[key] == expected[key], (event, scope, flow, key)
            cases += 1
    page.close()
    return cases

if __name__ == "__main__":
    with TemporaryDirectory() as tmp, sync_playwright() as driver:
        build_bundle(Path(tmp), hf_readme=False)
        http = ThreadingHTTPServer(("127.0.0.1", 0), partial(Quiet, directory=tmp))
        threading.Thread(target=http.serve_forever, daemon=True).start()
        browser = driver.chromium.launch(channel="msedge")
        results = {"browser": browser.version, "tests": []}
        for tag, base in [
            ("local", sys.argv[1].rstrip("/") + "/"),
            ("static", f"http://127.0.0.1:{http.server_port}/"),
        ]:
            raw = driver.request.new_context().get(base + "data.json").json()
            digest = hashlib.sha256(
                json.dumps(raw, sort_keys=True).encode()
            ).hexdigest()
            assert results.setdefault("dataSHA256", digest) == digest
            results["counts"] = {
                k: len(raw[k]) for k in ("threads", "comments", "replies")
            }
            for w, h in [(1366, 768), (1440, 900), (1920, 1080)]:
                page = browser.new_page(viewport={"width": w, "height": h})
                results["tests"].append(run(page, base, f"{tag}-{w}x{h}"))
                page.close()
            page = browser.new_page(viewport={"width": 1440, "height": 900})
            verify(page, base)
            results[tag + "Linking"] = "passed"
            page.close()
            results[tag + "EdgeCases"] = verify_edges(browser, base)
            results[tag + "Interruptions"] = verify_interruptions(browser, base, tag == "static")
            if tag == "static":
                results["staticFilterParity"] = verify_static_filters(browser, base, sys.argv[1])
        browser.close()
        http.shutdown()
        report.write_text(
            json.dumps(results, ensure_ascii=False, indent=2), encoding="utf8"
        )
        assert not any(f for case in results["tests"] for _, f in case["layout"])
        print("PASS", report)
