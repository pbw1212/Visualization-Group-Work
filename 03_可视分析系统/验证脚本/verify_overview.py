"""Independent API and real-browser checks for the overview and weighted metrics."""
from pathlib import Path
from urllib.parse import parse_qs, urlparse, urlencode
from itertools import product
import json
import random

import duckdb
import requests
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent
DATA = ROOT.parents[1] / "02_数据与处理" / "处理后数据"
OUT = ROOT.parents[1] / "04_分析结果与验证" / "实测截图"
RECORDS = ROOT.parents[1] / "04_分析结果与验证" / "验证记录"
URL = "http://127.0.0.1:8768"
SIDES = ("Liberal", "Conservative")
session = requests.Session()
meta = session.get(URL + "/api/meta", timeout=10).json()
topic_ids = list(map(int, meta["topics"]))
with duckdb.connect() as db:
    comments = db.read_parquet(str(DATA / "comments.parquet")).df()
    shares = db.read_parquet(str(DATA / "shares.parquet")).df()


def launch_browser(p):
    """Cross-platform Playwright launch: msedge -> chrome -> bundled chromium."""
    for channel in ("msedge", "chrome"):
        try:
            return p.chromium.launch(channel=channel, headless=True)
        except Exception:
            continue
    return p.chromium.launch(headless=True)


def query(**params):
    response = session.get(URL + "/api/view", params=params, timeout=10)
    response.raise_for_status()
    return response.json()


initial = query()
hot = initial["selected"]["id"]
assert initial["counts"]["Conservative"] == {"comments": 579, "authors": 280, "threads": 12}
assert initial["selected"]["count"] == 422
removed = query(exclude=hot)
assert removed["counts"]["Conservative"] == {"comments": 157, "authors": 90, "threads": 11}
assert removed["timeline"]["current"]["Conservative"][8] == 105
assert next(t for t in removed["topics"] if t["id"] == 4)["Conservative"] == 74
assert query(metric="shares")["timeline"] == query(metric="shares", exclude=hot)["timeline"]
# Weighted metric must drop strictly when a hot Conservative post is removed.
w_before = query(metric="weighted")["timeline"]["current"]["Conservative"][7]
w_after = query(metric="weighted", exclude=hot)["timeline"]["current"]["Conservative"][7]
assert w_before > w_after > 0, (w_before, w_after)


def check_case(event, lo, hi, topic, metric, side, exclude):
    result = query(event=event, lo=lo, hi=hi, topic=topic, metric=metric, side=side, exclude=exclude)
    all_event = comments[comments.event == event]
    original = all_event if topic == -1 else all_event[all_event.topic == topic]
    filtered = original[original.thread != exclude]
    current = filtered[filtered.offset.between(lo, hi)]
    source_shares = shares[shares.event == event]
    if metric == "shares":
        timeline = source_shares if topic == -1 else source_shares[source_shares.topic == topic]
    else:
        timeline = filtered
    for community in SIDES:
        cohort = current[current.community == community]
        assert result["counts"][community] == {
            "comments": len(cohort), "authors": cohort.author.nunique(), "threads": cohort.thread.nunique()
        }
        assert result["weighted_counts"][community] == int(round(float(cohort.weight.sum())))
        expected = []
        for day in range(-7, 8):
            day_data = timeline[(timeline.community == community) & (timeline.offset == day)]
            if metric == "shares" and day not in set(source_shares.offset):
                expected.append(None)
            elif metric == "authors":
                expected.append(int(day_data.author.nunique()))
            elif metric == "weighted":
                expected.append(int(round(float(day_data.weight.sum()))))
            else:
                expected.append(len(day_data))
        assert result["timeline"]["current"][community] == expected, (event, lo, hi, topic, metric, community)
        total = sum(t[community] for t in result["topics"])
        assert total == result["topic_totals"][community]
        for sample in result["examples"][community]:
            assert sample["thread"] != exclude and (topic == -1 or sample["topic"] == topic)
            assert sample["thread"] in set(cohort.thread)
    assert sum(g["count"] for g in result["groups"]) == result["counts"][side]["comments"]
    assert len(result["groups"]) == result["counts"][side]["threads"]
    assert result["state"]["exclude"] == exclude
    return result


randomizer = random.Random(42)
api_cases = 0
for event in meta["events"]:
    event_hot = query(event=event)["selected"]["id"]
    for metric in ["comments", "weighted", "shares", "authors"]:
        for lo, hi in [(0, 0), (-7, 7), (-7, -7), (7, 7), (-2, 3)]:
            for exclude in ["", event_hot]:
                check_case(event, lo, hi, randomizer.choice([-1, *topic_ids]), metric,
                           randomizer.choice(SIDES), exclude)
                api_cases += 1
    for topic in topic_ids:
        check_case(event, 0, 0, topic, "comments", "Liberal", "")
        api_cases += 1

assert session.get(URL + "/api/view", params={"lo": 8}).status_code == 400
assert session.get(URL + "/api/view", params={"event": "capitol", "exclude": hot}).status_code == 400
assert session.get(URL + "/api/view", params={"topic": 99}).status_code == 400


def browser_state(page):
    params = parse_qs(urlparse(page.url).query)
    return {key: vals[0] for key, vals in params.items()}


def ready(page):
    page.wait_for_function("document.querySelectorAll('.topic-row').length>=1 && !document.querySelector('#status').textContent.includes('正在更新')")


def changed(page, **expected):
    page.wait_for_function(
        """expected=>Object.entries(expected).every(([k,v])=>(new URLSearchParams(location.search).get(k)||'')===v) && !document.querySelector('#status').textContent.includes('正在更新')""",
        arg={k: str(v) for k, v in expected.items()},
    )
    ready(page)


def count(page, expected):
    assert page.locator("#comment-total").inner_text().replace(",", "") == str(expected)


def dates(page, lo, hi, side="Conservative"):
    box = page.locator("#timeline-chart").bounding_box()
    step = (box["width"] - 60) / 15
    y = box["y"] + 24 + (box["height"] - 52) * (.72 if side == "Conservative" else .25)
    x1 = box["x"] + 50 + step * (lo + 7.5)
    x2 = box["x"] + 50 + step * (hi + 7.5)
    page.mouse.move(x1, y)
    page.mouse.down()
    page.mouse.move(x2, y, steps=7)
    page.mouse.up()


def bounds(page, w, h):
    size = page.evaluate("({w:document.documentElement.scrollWidth,h:document.documentElement.scrollHeight})")
    assert size["w"] <= w, size
    assert page.locator("#toggle").bounding_box()["y"] + page.locator("#toggle").bounding_box()["height"] < page.locator("#overview-panel").bounding_box()["y"]


browser_checks = []
with sync_playwright() as p:
    browser = launch_browser(p)
    for w, h in [(1366, 768), (1440, 900)]:
        page = browser.new_page(viewport={"width": w, "height": h})
        errors = []
        page.on("pageerror", lambda err: errors.append(str(err)))
        page.goto(URL + "/?panel=overview")
        ready(page)
        count(page, 579); bounds(page, w, h)
        if w == 1440: page.screenshot(path=str(OUT / "01_讨论概览.png"), full_page=True)
        page.locator("#toggle").click()
        changed(page, exclude=hot); count(page, 157); bounds(page, w, h)
        if w == 1440: page.screenshot(path=str(OUT / "02_概览移除热帖.png"), full_page=True)
        page.locator("#restore-excluded").click(); changed(page, exclude="")
        # Test stability ribbon chart 4 tabs
        assert page.locator("#stability-chart-wrap svg.stability-svg").is_visible()
        for stab_key, expected_word in [
            ("order_match", "帖子等权"),
            ("peak_prob", "10 月 29 日"),
            ("cross_zero", "归零"),
            ("top_share", "31.2%"),
        ]:
            page.locator(f'.stab-metric-btn[data-stab="{stab_key}"]').click()
            page.wait_for_function(
                "w => document.querySelector('#stability-lead').textContent.includes(w)",
                arg=expected_word,
            )
            assert page.locator("#stability-chart-wrap svg.stability-svg").is_visible()
        # Test global 3-scale switcher
        page.locator('.scale-sw-btn[data-scale="full"]').click()
        changed(page, scale="full")
        assert page.locator("#scale-banner").is_visible()
        assert page.locator("#toggle").is_disabled()
        assert "1,980" in page.locator("#scale-banner").inner_text() and "41,695" in page.locator("#scale-banner").inner_text()
        if w == 1440: page.screenshot(path=str(OUT / "13_全量规模对照.png"), full_page=False)
        page.locator('.scale-sw-btn[data-scale="nested32"]').click()
        changed(page, scale="nested32")
        assert "474" in page.locator("#scale-banner").inner_text() and "9,442" in page.locator("#scale-banner").inner_text()
        page.locator('.scale-sw-btn[data-scale="main"]').click()
        changed(page, scale="")
        assert not page.locator("#scale-banner").is_visible()
        # Re-exclude hot for subsequent date checks
        page.locator("#toggle").click()
        changed(page, exclude=hot); count(page, 157); bounds(page, w, h)
        dates(page, 1, 1)
        changed(page, lo="1", hi="1", exclude=hot)
        count(page, 105)
        dates(page, -2, 2)
        changed(page, lo="-2", hi="2", exclude=hot)
        expected = query(lo=-2, hi=2, exclude=hot)["counts"]["Conservative"]["comments"]
        count(page, expected); bounds(page, w, h)
        page.locator("#all-dates").click()
        changed(page, lo="-7", hi="7", exclude=hot)
        count(page, query(lo=-7, hi=7, exclude=hot)["counts"]["Conservative"]["comments"])
        page.locator('[data-metric="weighted"]').click()
        changed(page, metric="weighted", exclude=hot)
        assert "加权估算" in page.locator("#timeline-note").inner_text()
        page.locator('[data-metric="shares"]').click()
        changed(page, metric="shares", exclude=hot)
        assert "缺失日" in page.locator("#timeline-note").inner_text()
        page.locator('[data-metric="authors"]').click()
        changed(page, metric="authors", exclude=hot)
        page.locator("#scale-toggle").click(); changed(page, same="1")
        page.locator("#all-topics").click()
        page.locator("#drawer-content .detail-row").filter(has_text="选举与计票").click()
        changed(page, topic="4", exclude=hot)
        count(page, query(lo=-7, hi=7, topic=4, exclude=hot)["counts"]["Conservative"]["comments"])
        page.locator('.concentration .side-btn[data-side="Liberal"]').click(); changed(page, side="Liberal")
        page.locator("#restore-excluded").click(); changed(page, exclude="")
        page.locator("#undo").click(); changed(page, exclude=hot)
        page.locator("#reset").click(); changed(page, event="", exclude="", metric="", same="", side="", topic="", inspect="")
        page.locator("#toggle").click(); changed(page, exclude=hot); count(page, 157)
        second_hot = query(exclude=hot)["selected"]["id"]
        page.locator("#toggle").click(); changed(page, exclude=f"{hot},{second_hot}")
        assert int(page.locator("#comment-total").inner_text().replace(",", "")) == query(exclude=f"{hot},{second_hot}")["counts"]["Conservative"]["comments"]
        page.locator("#restore-excluded").click(); changed(page, exclude="")
        page.locator("#toggle").click(); changed(page, exclude=hot)
        page.reload(); ready(page); assert browser_state(page)["exclude"] == hot
        page.context.grant_permissions(["clipboard-read", "clipboard-write"], origin=URL)
        page.locator("#copy-link").click()
        page.wait_for_function("document.querySelector('#status').textContent==='当前页面链接已复制'")
        assert page.evaluate("navigator.clipboard.readText()") == page.url
        page.locator('[data-event="capitol"]').click()
        changed(page, event="capitol", exclude="", topic="", lo="", hi="")
        page.locator("#show-posts").click()
        post = page.locator("#drawer-content .detail-row").first
        post.click(); ready(page)
        page.wait_for_function("new URLSearchParams(location.search).has('inspect')")
        assert "正在查看的帖子" in page.locator("#lead-post-status").inner_text()
        page.locator("#more-comments").click()
        assert page.locator("#drawer").is_visible()
        page.locator("#close-drawer").click()
        page.locator("#reset").click()
        changed(page, event="", exclude="", metric="", same="", side="", topic="", inspect="")
        count(page, 579)
        page.locator("#timeline-chart").focus()
        page.keyboard.press("Shift+ArrowLeft")
        changed(page, lo="-1")
        page.keyboard.press("Shift+ArrowLeft")
        changed(page, lo="-2")
        page.locator("#reset").click(); changed(page, lo="", hi="")
        page.locator("#groups-strip .strip-seg").first.click()
        changed(page, inspect=hot)
        assert "正在查看的帖子" in page.locator("#lead-post-status").inner_text()
        page.locator("#reset").click(); changed(page, inspect="")
        dates(page, 7, 7); changed(page, lo="7", hi="7"); count(page, 0)
        assert page.locator("#toggle").is_disabled()
        bounds(page, w, h)
        page.locator("#reset").click(); changed(page, lo="", hi="")
        for event, side, span, topic in product(meta["events"], SIDES, [(0, 0), (-7, 7), (7, 7)], [-1, 2]):
            page.goto(URL + "/?" + urlencode(dict(event=event, side=side, lo=span[0], hi=span[1], topic=topic)))
            ready(page)
            bounds(page, w, h)
        assert not errors, errors
        browser_checks.append(f"{w}x{h}: 日期选择、拖选、多帖移除、恢复、话题、社区、四指标(含加权)、稳定性带状图4指标、全站3规模切换、同轴、撤销、URL恢复、复制链接、事件切换、帖子点选、原句、键盘、空样本全部通过；24 种组合布局无横向溢出")
        page.close()
    browser.close()

report = {
    "api_cases": api_cases,
    "invalid_parameter_checks": 3,
    "browser": browser_checks,
    "default": {"comments": 579, "authors": 280, "threads": 12},
    "removed": {"comments": 157, "authors": 90, "threads": 11},
    "weighted_election_day_conservative": {"before": w_before, "after": w_after},
}
(RECORDS / "概览回归.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
print(json.dumps(report, ensure_ascii=False, indent=2))
