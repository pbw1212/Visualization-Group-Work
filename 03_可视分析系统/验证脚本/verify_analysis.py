"""Independent checks of text, bigrams, reply network, phase timeline, and shared state."""
from pathlib import Path
from urllib.parse import urlencode
from itertools import product
import json
import math

import duckdb
import requests
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent
DATA = ROOT.parents[1] / "02_数据与处理" / "处理后数据"
OUT = ROOT.parents[1] / "04_分析结果与验证" / "实测截图"
RECORDS = ROOT.parents[1] / "04_分析结果与验证" / "验证记录"
URL = "http://127.0.0.1:8768"
SIDES = ("Liberal", "Conservative")
db = duckdb.connect()
for table in ("comments", "shares", "replies"):
    db.read_parquet(str(DATA / (table + ".parquet"))).create_view(table)
session = requests.Session()
meta = session.get(URL + "/api/meta", timeout=10).json()


def launch_browser(p):
    """Cross-platform Playwright launch: msedge -> chrome -> bundled chromium."""
    for channel in ("msedge", "chrome"):
        try:
            return p.chromium.launch(channel=channel, headless=True)
        except Exception:
            continue
    return p.chromium.launch(headless=True)


def query(**p):
    response = session.get(URL + "/api/view", params=p, timeout=15)
    response.raise_for_status()
    return response.json()


def pinned(result, expected_n, expected_size, expected_neg):
    text = result["text_analysis"]
    assert text["pinned"]["counts"] == expected_n, (text["pinned"]["counts"], expected_n)
    assert [text["sizes"][s] for s in SIDES] == expected_size, (text["sizes"], expected_size)
    for index, side in enumerate(SIDES):
        assert text["emotion"][side]["counts"][0] == expected_neg[index], (side, text["emotion"][side]["counts"][0], expected_neg[index])
        assert math.isclose(text["pinned"]["rates"][index], 1000 * expected_n[index] / expected_size[index])


params = dict(event="capitol", lo=-7, hi=7, topic=2, token="term")
before = query(**params)
hot = before["selected"]["id"]
pinned(before, [3, 51], [465, 610], [168, 196])
after = query(**params, exclude=hot)
pinned(after, [3, 4], [465, 231], [168, 82])
assert after["text_analysis"]["pinned"]["before_counts"] == [3, 51]
assert not after["text_analysis"]["pinned"]["qualified"]
assert before["counts"]["Conservative"]["comments"] == 51 and after["counts"]["Conservative"]["comments"] == 4
# Dual sentiment model divergence check on Capitol T2
div_t2 = before["text_analysis"]["emotion_divergence"]
assert div_t2["opposite_sign"] is True, div_t2["models"]
assert div_t2["models"]["vader"]["diff_pp"] < 0 < div_t2["models"]["roberta"]["diff_pp"], div_t2["models"]
assert len(div_t2["disagreements"]) > 0
# Exact threads= brush filtering API checks
th_only = query(event="capitol", lo=-7, hi=7, threads=hot)
assert th_only["counts"]["Conservative"]["threads"] == 1
assert th_only["state"]["threads"] == hot
assert all(p["in_brush"] == (p["id"] == hot) for p in th_only["topic_space"]["points"])
assert session.get(URL + "/api/view", params={"event": "capitol", "threads": "T-nonexistent"}).status_code == 400
assert session.get(URL + "/api/view", params={"event": "capitol", "threads": ",".join(["T-deadbeef"] * 101)}).status_code == 400
senate = query(event="capitol", lo=-7, hi=7, topic=2, token="senate", exclude=hot)
assert senate["text_analysis"]["pinned"]["counts"] == [6, 5]
assert senate["text_analysis"]["pinned"]["before_counts"] == [6, 44]
emotion_word = query(**params, exclude=hot, emotion_scope="word")
assert [emotion_word["text_analysis"]["emotion"][s]["n"] for s in SIDES] == [3, 4]
for result, expected in [(before, [3, 51]), (after, [3, 4])]:
    for i, side in enumerate(SIDES):
        n = db.execute(
            """SELECT count(*) FROM comments WHERE event='capitol' AND topic=2
               AND community=? AND list_contains(tokens,'term') AND thread<>?""",
            [side, hot if result is after else ""]
        ).fetchone()[0]
        assert n == expected[i]

# Independent DuckDB verification for canonical bigrams column.
bigram_cases = 0
for ev, topic, bg in [
    ("capitol", 2, "term limits"),
    ("election", 4, "electoral college"),
    ("election", 4, "popular vote"),
    ("capitol", -1, "social media"),
    ("capitol", -1, "supreme court"),
]:
    for exc in ("", query(event=ev, lo=-7, hi=7, topic=topic, token=bg)["selected"]["id"] if query(event=ev, lo=-7, hi=7, topic=topic, token=bg)["selected"] else ""):
        res = query(event=ev, lo=-7, hi=7, topic=topic, token=bg, exclude=exc)
        for i, side in enumerate(SIDES):
            n, hit = db.execute(
                """SELECT count(*), countif(list_contains(bigrams, ?)) FROM comments
                   WHERE event=? AND community=? AND (?=-1 OR topic=?) AND thread<>?""",
                [bg, ev, side, topic, topic, exc]
            ).fetchone()
            hit = hit or 0
            assert res["text_analysis"]["sizes"][side] == n
            assert res["text_analysis"]["pinned"]["counts"][i] == hit, (bg, ev, side, exc, res["text_analysis"]["pinned"]["counts"][i], hit)
            assert res["counts"][side]["comments"] == hit
        bigram_cases += 1


def classified_sql(threshold):
    def clause(role):
        a, b = role + "_l", role + "_c"
        return f"""CASE WHEN {role}_group IN ('unfetched','unsampled') THEN {role}_group
               WHEN {a}+{b}<5 THEN 'insufficient'
               WHEN {a}>=({a}+{b})*{threshold} THEN 'Liberal'
               WHEN {b}>=({a}+{b})*{threshold} THEN 'Conservative'
               ELSE 'mixed' END"""
    return f"SELECT *, {clause('source')} AS sg, {clause('target')} AS tg FROM replies"


def check_network(event, lo, hi, topic, threshold, location, exclude, token, sentiment, direction, author="", target="", user=""):
    params = dict(event=event, lo=lo, hi=hi, topic=topic, threshold=threshold, location=location,
                  exclude=exclude, token=token, sentiment=sentiment, direction=direction, author=author, target=target, user=user)
    result = query(**params)
    sql = f"""WITH labeled AS ({classified_sql(threshold)})
    SELECT r.*, c.tokens, c.sentiment_class FROM labeled r JOIN comments c USING(comment)
    WHERE r.event=? AND r.offset BETWEEN ? AND ? AND (?=-1 OR r.topic=?)
    AND r.thread<>? AND (?='' OR list_contains(c.tokens,?))
    AND (?='' OR c.sentiment_class=?)"""
    records = db.execute(sql, [event, lo, hi, topic, topic, exclude, token, token, sentiment, sentiment]).df()
    eligible = records[records.selected & records.sg.isin(SIDES) & records.tg.isin(SIDES)]
    scope = eligible[eligible.community == location] if location else eligible
    network = result["network"]
    expected = [[int(((scope.sg == a) & (scope.tg == b)).sum()) for b in SIDES] for a in SIDES]
    assert network["matrix"] == expected, (params, network["matrix"], expected)
    assert network["eligible"] == len(scope)
    assert network["cross"] == int((scope.sg != scope.tg).sum())
    scoped_all = records[records.community == location] if location else records
    assert network["sampled"] == int(scoped_all.selected.sum()) and network["all"] == len(scoped_all)
    chosen = scope
    if direction in ("", "cross"):
        chosen = chosen[chosen.sg != chosen.tg]
    else:
        a, b = direction.split(">")
        chosen = chosen[(chosen.sg == a) & (chosen.tg == b)]
    if author:
        chosen = chosen[chosen.source == author]
    if target:
        chosen = chosen[chosen.target == target]
    if user:
        chosen = chosen[(chosen.source == user) | (chosen.target == user)]
    expected_rank = sorted(chosen.groupby("source").size().items(), key=lambda t: (-t[1], t[0]))
    assert [(r["id"], r["n"]) for r in network["ranking"]] == expected_rank
    assert sum(p["n"] for p in network["pairs"]) == len(chosen)
    for pair in network["pairs"]:
        assert pair["ab"] + pair["ba"] == pair["n"]
        assert all(r["source"] in (pair["a"], pair["b"]) and r["source"] != r["target"] for r in pair["replies"])
    if direction or author or target or user or location:
        hit = scope
        if direction == "cross":
            hit = hit[hit.sg != hit.tg]
        elif direction:
            a, b = direction.split(">")
            hit = hit[(hit.sg == a) & (hit.tg == b)]
        if author:
            hit = hit[hit.source == author]
        if target:
            hit = hit[hit.target == target]
        if user:
            hit = hit[(hit.source == user) | (hit.target == user)]
        for side in SIDES:
            assert result["counts"][side]["comments"] == len(hit[hit.community == side])
    # Verify funnel adds up cleanly
    fn = network["funnel"]["total"]
    assert fn["sampled"] + fn["unsampled"] == fn["all"]
    assert fn["eligible"] + fn["insufficient"] + fn["mixed"] + fn["unfetched"] == fn["sampled"]
    return result


cases = 0
for event in meta["events"]:
    expected = {"election": {"Liberal": (9, 18), "Conservative": (0, 512)},
                "capitol": {"Liberal": (10, 72), "Conservative": (0, 953)}}[event]
    default = query(event=event, lo=-7, hi=7)
    for side in SIDES:
        info = default["network"]["communities"][side]
        assert (info["cross"], info["eligible"]) == expected[side]
    for threshold, location, direction in product([.7, .8, .9], ["", "Liberal", "Conservative"],
                                                  ["", "cross", "Liberal>Conservative", "Conservative>Liberal", "Conservative>Conservative"]):
        check_network(event, -7, 7, -1, threshold, location, "", "", "", direction)
        cases += 1
    for topic in [0, 2, 4, 9, 10]:
        check_network(event, -7, 7, topic, .8, "", "", "", "", "cross")
        cases += 1
    first = default["network"]["ranking"][0]["id"]
    chosen = check_network(event, -7, 7, -1, .8, "", "", "", "", "cross", first)
    assert chosen["network"]["eligible"] == default["network"]["eligible"]
    cases += 1

election = query(event="election", lo=-7, hi=7)
assert election["network"]["ranking"][0]["n"] == election["network"]["ranking"][1]["n"] == 3
assert election["network"]["ranking"][0]["rank"] == election["network"]["ranking"][1]["rank"] == 1
pair = election["network"]["pairs"][0]
assert (pair["ab"], pair["ba"], pair["n"]) == (3, 3, 6)
# Find a receive-only node (sent == 0) and verify user= query keeps its pair intact.
recv_only = next(u["id"] for u in election["network"]["nodes"] if u["sent"] == 0 and u["received"] > 0)
recv_res = check_network("election", -7, 7, -1, .8, "", "", "", "", "cross", user=recv_only)
assert recv_res["network"]["selected"] > 0 and len(recv_res["network"]["pairs"]) > 0
cases += 1

check_network("election", -7, 7, -1, .8, "Liberal", "", "", "", "cross", pair["a"], pair["b"]); cases += 1
check_network("capitol", -7, 7, 2, .8, "", hot, "term", "negative", "cross"); cases += 1

for event, expected in [("election", (45, 23, 1243, 1102)), ("capitol", (43, 107, 974, 1640))]:
    phase = query(event=event)["phase"]
    assert tuple(phase[k][s]["shares"] for s in SIDES for k in ("pre", "post")) == expected
    for side in SIDES:
        for k in ("pre", "post"):
            assert sum(phase[k][side]["topics"].values()) == phase[k][side]["shares"]
assert election["phase_symmetric"]["days"] == 6
assert election["phase_symmetric"]["pre"]["Conservative"]["shares"] == 1103
assert election["phase_symmetric"]["post"]["Conservative"]["shares"] == 1102

small_params = dict(event="capitol", lo=-7, hi=7, topic=9, side="Liberal", location="Liberal", direction="cross")
small = query(**small_params)
assert small["network"]["cross"] == small["network"]["eligible"] == 3
small_thread = small["selected"]["id"]
small_removed = query(**small_params, exclude=small_thread)
assert small_removed["network"]["cross"] == small_removed["network"]["eligible"] == 0
assert query(token="zzzzzzzzzzzz")["counts"]["Conservative"]["comments"] == 0

word_cases = 0
for event, span, topic, token in product(meta["events"], [(-7, 7), (0, 0), (7, 7)], [-1, 2], ["term", "senate", "vote"]):
    for exclude in ["", query(event=event, lo=-7, hi=7)["selected"]["id"]]:
        sentiment = "negative" if word_cases % 2 else ""
        result = query(event=event, lo=span[0], hi=span[1], topic=topic, token=token, exclude=exclude, sentiment=sentiment)
        text_result = result["text_analysis"]
        for index, side in enumerate(SIDES):
            n, hit = db.execute(
                """SELECT count(*), countif(list_contains(tokens,?)) FROM comments
                   WHERE event=? AND community=? AND "offset" BETWEEN ? AND ?
                   AND (?=-1 OR topic=?) AND thread<>? AND (?='' OR sentiment_class=?)""",
                [token, event, side, *span, topic, topic, exclude, sentiment, sentiment]
            ).fetchone()
            hit = hit or 0
            assert text_result["sizes"][side] == n and text_result["pinned"]["counts"][index] == hit
            assert result["counts"][side]["comments"] == hit
            rate_value = text_result["pinned"]["rates"][index]
            assert rate_value is None if not n else math.isclose(rate_value, 1000 * hit / n)
        word_cases += 1

for p in ({"threshold": .4}, {"direction": "bad"}, {"token": "<script>"}, {"author": "U-nonexistent"}, {"user": "U-nonexistent"}, {"sentiment": "bad"}):
    assert session.get(URL + "/api/view", params=p).status_code == 400


def wait(page, **values):
    page.wait_for_function(
        """wanted=>Object.entries(wanted).every(([key,value])=>(new URLSearchParams(location.search).get(key)||'')===value)
        && !document.querySelector('#status').textContent.includes('正在更新')""",
        arg={k: str(v) for k, v in values.items()}, timeout=12000)


def bounds(page, w, h):
    size = page.evaluate("({w:document.documentElement.scrollWidth,h:document.documentElement.scrollHeight})")
    assert size["w"] <= w, size


def save(page, name, w):
    if w == 1440:
        page.screenshot(path=str(OUT / name), full_page=True)


validated = []
with sync_playwright() as p:
    browser = launch_browser(p)
    for w, h in [(1366, 768), (1440, 900)]:
        page = browser.new_page(viewport={"width": w, "height": h})
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(URL + "/?panel=overview"); wait(page)

        # Build a text analysis through actual interface controls.
        page.locator('[data-event="capitol"]').click(); wait(page, event="capitol")
        page.locator("#all-dates").click(); wait(page, lo="-7", hi="7")
        page.locator('[data-panel="words"]').click(); wait(page, panel="words")
        page.locator("#words-all-topics").click()
        page.locator("#drawer-content .detail-row").filter(has_text="国会与弹劾").click()
        wait(page, topic="2")
        page.locator('.word-row[data-word="senate"]').click(); wait(page, token="senate")
        assert "72.1" in page.locator("#pinned-summary").inner_text()
        page.locator("#word-input").fill("term"); page.locator('#word-search button[type="submit"]').click()
        wait(page, token="term")
        assert "83.6" in page.locator("#pinned-summary").inner_text()
        assert "36.1%" in page.locator("#emotion-rows").inner_text()

        # Verify political phrase (bigram) mode URL persistence & "term limits".
        page.locator('.mode-btn[data-term-mode="phrases"]').click()
        wait(page, mode="phrases")
        assert "term limits" in page.locator("#word-rows").inner_text()
        page.reload(); wait(page, mode="phrases", token="term")
        page.wait_for_function("document.querySelector('#word-rows').textContent.includes('term limits')", timeout=12000)
        assert "term limits" in page.locator("#word-rows").inner_text()
        page.locator('.mode-btn[data-term-mode="words"]').click()
        wait(page, mode="")
        # Verify dual-model divergence SVG and opposite-sign badge
        assert page.locator("#emotion-divergence-wrap svg.emotion-div-svg").is_visible()
        assert "两模型结论方向相反" in page.locator("#emotion-divergence-wrap").inner_text()
        assert "long-term" in page.locator("#loto-context-strip").inner_text()
        bounds(page, w, h); save(page, "03_同题用词与语气.png", w)

        page.locator("#loto-detail button").filter(has_text="排除该帖实验").click(); wait(page, exclude=hot)
        assert "17.3" in page.locator("#pinned-summary").inner_text()
        assert "83.6" in page.locator("#pinned-summary").inner_text()
        assert "35.5%" in page.locator("#emotion-rows").inner_text()
        assert "分别出现在 long-term" not in page.locator("#loto-context-strip").inner_text()
        bounds(page, w, h); save(page, "04_固定词移除热帖.png", w)

        # Verify Liberal post-removal updates headline dynamically (never hardcodes Conservative).
        page.locator("#compact-restore").click(); wait(page, exclude="")
        page.locator("#clear-word").click(); wait(page, token="")
        page.locator('#words-panel .side-btn[data-side="Liberal"]').click(); wait(page, side="Liberal")
        lib_top = page.locator("#word-rows .word-row").first.get_attribute("data-word")
        page.locator(f'.word-row[data-word="{lib_top}"]').click(); wait(page, token=lib_top)
        page.locator('[data-panel="overview"]').click(); wait(page, panel="overview")
        page.locator("#toggle").click(); wait(page)
        assert "排除" in page.locator("#headline").inner_text()
        assert "自由派" in page.locator("#headline").inner_text()
        page.locator('[data-panel="words"]').click(); wait(page, panel="words")
        page.locator("#compact-restore").click(); wait(page, exclude="")
        page.locator("#clear-word").click(); wait(page, token="")
        page.locator('#words-panel .side-btn[data-side="Conservative"]').click(); wait(page, side="")

        # Re-establish Capitol T2 term + excluded hot post for timeline click + undo checks.
        page.locator("#word-input").fill("term"); page.locator('#word-search button[type="submit"]').click()
        wait(page, token="term")
        page.locator("#loto-detail button").filter(has_text="排除该帖实验").click(); wait(page, exclude=hot)
        chart = page.locator("#timeline-chart").bounding_box()
        step = (chart["width"] - 58) / 15
        page.mouse.click(chart["x"] + 48 + step * 8.5, chart["y"] + 11 + (chart["height"] - 24) * .72)
        wait(page, lo="1", hi="1", token="term", exclude=hot)
        assert page.locator("#comment-total").inner_text().replace(",", "") == str(
            query(event="capitol", lo=1, hi=1, topic=2, token="term", exclude=hot)["counts"]["Conservative"]["comments"]
        )
        page.locator("#undo").click(); wait(page, lo="-7", hi="7", exclude=hot)
        page.locator("#emotion-scope").click(); wait(page, emotion_scope="word")
        assert "4 条" in page.locator("#emotion-rows").inner_text()
        page.locator("#emotion-legend .negative").click(); wait(page, sentiment="negative")
        assert "词：term" in page.locator("#active-filters").inner_text()
        page.locator("#word-more").click()
        assert page.locator("#drawer").is_visible()
        page.locator("#close-drawer").click()
        page.locator("#active-filters button").filter(has_text="清除分析筛选").click(); wait(page, token="", sentiment="")
        page.locator("#compact-restore").click(); wait(page, exclude="")

        # Phase panel with compact coordinated timeline visible!
        page.locator('[data-finding="agenda"]').click(); wait(page, panel="phase", event="capitol")
        assert page.locator("#timeline-chart").is_visible()
        assert "361/1640" in page.locator("#phase-grid").inner_text()
        bounds(page, w, h); save(page, "06_国会事件前后对比.png", w)

        # Reply analysis via key-finding jump, interactive SVG network node (including receive-only!).
        page.locator('[data-finding="dyad"]').click(); wait(page, panel="replies", lo="-7", hi="7")
        assert "9 / 18" in page.locator("#network-communities").inner_text()
        assert "0 / 512" in page.locator("#network-communities").inner_text()
        assert "相近" in page.locator("#headline").inner_text()
        assert "3 次 →" in page.locator("#pair-preview").inner_text()
        assert page.locator("#reply-network-graph .net-node").count() >= 2
        # Confirm reply_terms has no 'does' or 'ag' noise.
        rt = page.locator("#reply-terms").inner_text().lower()
        assert "does (" not in rt and " ag (" not in rt, rt
        bounds(page, w, h); save(page, "05_跨组回复与实际对话.png", w)
        # Dynamic headline check for min_history=6 and 10
        page.locator("#min-history").select_option("6"); wait(page, min_history="6")
        hl6 = page.locator("#headline").inner_text()
        assert "相近" not in hl6 and "3 条" in hl6 and "9 条" in hl6, hl6
        page.locator("#min-history").select_option("10"); wait(page, min_history="10")
        hl10 = page.locator("#headline").inner_text()
        assert "归零" in hl10 and "6 条" in hl10, hl10
        page.locator("#min-history").select_option("5"); wait(page, min_history="")

        page.locator("#pair-more").click(); assert pair["a"] in page.locator("#drawer-title").inner_text()
        assert len(page.locator("#drawer-content .detail-quote").all()) == 6
        if w == 1440: page.screenshot(path=str(OUT / "08_匿名对话详情.png"), full_page=False)
        page.locator("#close-drawer").click()

        page.locator("#cross-filter").click(); wait(page, direction="cross")
        assert "530 条" in page.locator("#network-coverage").inner_text()
        # Click receive-only node and verify view does NOT go empty.
        page.locator(f'#reply-network-graph .net-node[data-uid="{recv_only}"]').click()
        wait(page, user=recv_only)
        assert "暂无符合条件" not in page.locator("#pair-preview").inner_text()
        assert "相关用户：" in page.locator("#active-filters").inner_text()
        page.reload(); wait(page, user=recv_only, direction="cross")
        page.wait_for_function("document.querySelector('#active-filters').textContent.includes('相关用户：')", timeout=12000)
        page.locator("#clear-author").click(); wait(page, user="")

        page.locator("#reply-matrix .matrix-cell").nth(1).click(); wait(page, direction="Liberal>Conservative")
        assert "530 条" in page.locator("#network-coverage").inner_text()
        page.locator('#network-communities [data-location="Liberal"]').click(); wait(page, location="Liberal", side="Liberal")
        assert "18 条" in page.locator("#network-coverage").inner_text()
        page.locator("#threshold").select_option("0.9"); wait(page, threshold="0.9")
        page.locator("#network-topics").click(); assert page.locator("#drawer").is_visible()
        page.get_by_text("按跨派占比排序", exact=True).click(); assert "样本较少" in page.locator("#drawer-content").inner_text()
        page.locator("#close-drawer").click()
        page.locator("#active-filters button").filter(has_text="清除分析筛选").click(); wait(page, direction="", location="")
        page.locator("#threshold").select_option("0.8"); wait(page, threshold="")
        page.locator("#reply-terms button").filter(has_text="barr").click()
        wait(page, panel="words", token="barr", direction="cross")
        assert "barr" in page.locator("#word-context-title").inner_text().lower()
        page.locator("#active-filters button").filter(has_text="清除分析筛选").click(); wait(page, token="", direction="")

        # Election phase panel + sym=1 URL persistence & reload recovery.
        page.locator('[data-panel="phase"]').click(); wait(page, panel="phase")
        assert page.locator("#timeline-chart").is_visible()
        assert "11/45" in page.locator("#phase-grid").inner_text()
        assert "样本较少" in page.locator("#phase-grid").inner_text()
        bounds(page, w, h); save(page, "07_大选前后对比.png", w)
        page.locator("#phase-symmetric-toggle").click(); wait(page, sym="1")
        assert "1,103" in page.locator("#phase-grid").inner_text()
        assert "1,102" in page.locator("#phase-grid").inner_text()
        page.reload(); wait(page, panel="phase", sym="1")
        page.wait_for_function("document.querySelector('#phase-grid').textContent.includes('1,103')", timeout=12000)
        assert "1,103" in page.locator("#phase-grid").inner_text()
        bounds(page, w, h); save(page, "09_大选对称日期复查.png", w)

        page.locator('[data-finding="echo"]').click(); wait(page, panel="model", event="")
        assert page.locator("#topic-map svg.topic-map-svg").is_visible()
        # Programmatic brush across map from blank corner to confirm exact threads= filter button
        page.locator("#topic-map").scroll_into_view_if_needed()
        tmap_box = page.locator("#topic-map svg.topic-map-svg").bounding_box()
        page.mouse.move(tmap_box["x"] + tmap_box["width"] * 0.05, tmap_box["y"] + tmap_box["height"] * 0.05)
        page.mouse.down()
        page.mouse.move(tmap_box["x"] + tmap_box["width"] * 0.95, tmap_box["y"] + tmap_box["height"] * 0.95, steps=6)
        page.mouse.up()
        page.wait_for_function("document.querySelector('#topic-brush-summary .brush-btn-primary') !== null", timeout=5000)
        page.locator("#topic-brush-summary .brush-btn-primary").click()
        page.wait_for_function("new URLSearchParams(location.search).has('threads') && !document.querySelector('#status').textContent.includes('正在更新')", timeout=12000)
        assert "框选帖子：" in page.locator("#active-filters").inner_text()
        page.locator("#active-filters button").filter(has_text="清除分析筛选").click()
        wait(page, threads="")
        bounds(page, w, h); save(page, "12_主题模型与媒体源.png", w)

        page.locator("#reset").click(); wait(page, panel="overview", event="", lo="", hi="", threshold="", sym="", mode="")
        for e, side, topic, panel in product(meta["events"], SIDES, [0, 2], ["words", "replies"]):
            page.goto(URL + "/?" + urlencode(dict(event=e, lo=7, hi=7, topic=topic, side=side, panel=panel)))
            wait(page, panel=panel)
            bounds(page, w, h)
        page.goto(URL + "/?" + urlencode(dict(**small_params, panel="replies")))
        wait(page, panel="replies", topic="9", location="Liberal")
        page.wait_for_function("document.querySelector('#network-communities').textContent.includes('3 / 3')", timeout=12000)
        assert "3 / 3" in page.locator("#network-communities").inner_text()
        save(page, "10_小样本比例.png", w)
        page.locator('[data-panel="overview"]').click(); wait(page, panel="overview")
        page.locator("#toggle").click(); wait(page, exclude=small_thread)
        page.locator('[data-panel="replies"]').click(); wait(page, panel="replies")
        assert "没有双方均可分组的直接回复" in page.locator("#network-coverage").inner_text()
        bounds(page, w, h); save(page, "11_小样本移除后.png", w)
        assert not errors, errors
        validated.append(
            f"{w}×{h}：文本/双词短语(URL持久化)、双情感模型分歧反转图、dynamic term语境、双派移除动态标题、紧凑时间线+sym=1持久化、min_history动态标题、接收者节点user筛选、t-SNE精确threads框选、无停用词噪声、阈值、空样本、重置与16组边界版面全部通过"
        )
        page.close()
    browser.close()

report = {
    "reply_api_cases": cases,
    "word_api_cases": word_cases,
    "bigram_api_cases": bigram_cases,
    "invalid_conditions": 8,
    "browser": validated,
    "term": {
        "before": [3, 51],
        "after": [3, 4],
        "sizes_before": [465, 610],
        "sizes_after": [465, 231],
        "rate_before": round(before["text_analysis"]["pinned"]["rates"][1], 1),
        "rate_after": round(after["text_analysis"]["pinned"]["rates"][1], 1),
    },
    "election_cross": {"Liberal": "9/18", "Conservative": "0/512", "top_pair_replies": 6},
    "capitol_cross": {"Liberal": "10/72", "Conservative": "0/953"},
    "receive_only_node_verified": recv_only,
    "small_denominator": {"topic": 9, "before": "3/3", "after": "0/0", "thread": small_thread},
}
(RECORDS / "分析联动验证.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
print(json.dumps(report, ensure_ascii=False, indent=2))
