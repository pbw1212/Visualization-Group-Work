"""Serve The Reddit Review dashboard using the processed Parquet files."""
import csv
from datetime import date, timedelta
from functools import lru_cache
import json
import os
from pathlib import Path
import re

import duckdb
from analytics import (classify, cross_history_summary, domain_metrics, emotion_divergence,
                       extract_bigrams, filter_comments, loto_analysis, overview_peaks,
                       phase_robustness, select_edges, word_metrics, sentiments,
                       sentiments_daily, concordance, network_metrics, DIRECTIONS, SENTIMENTS)
from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

ROOT = Path(__file__).resolve().parent
DATA = ROOT.parent / "02_数据与处理" / "处理后数据"
WEB = ROOT / "前端界面"
SIDES = ("Liberal", "Conservative")
EVENTS = {
    "election": {"name": "美国大选", "label": "美国大选投票日", "day": "2020-11-03"},
    "capitol": {"name": "国会大厦事件", "label": "国会大厦冲击事件", "day": "2021-01-06"},
}
TITLE_TRANSLATIONS = {
    "Democrats Despise the Electoral College Because It Empowers Small States and Rural Voters":
        "民主党人厌恶选举人团，因为它让小州和乡村选民更有影响力",
    "Washington Post Reports Trump ‘Pressured’ Georgia Secretary Of State To ‘Find’ Votes":
        "《华盛顿邮报》称特朗普曾向佐治亚州州务卿施压要求“找出”选票",
    "It's Time For Mitch McConnell To Go":
        "米奇·麦康奈尔该下台了",
    "Socialism: U.S. government checks constituted 40% of farmers’ income in 2020: USDA":
        "美国农业部：2020 年政府补贴占美国农场主收入的 40%",
    "Rudy Giuliani says his 'trial by combat' comment during Trump's January 6 rally was a 'Game of Thrones' reference, not a call to violence":
        "朱利安尼称 1 月 6 日集会上“比武审判”言论出自《权力的游戏》，并非煽动暴力",
    "A Trump supporter called C-SPAN in tears to ask if her president had lied to her":
        "一名特朗普支持者哭着致电 C-SPAN，询问她的总统是否骗了她",
    "Actress Emily Ratajkowski: If Mark Zuckerberg Can Shut the President Off Facebook, He Can Shut Any of Us Off":
        "演员拉塔科夫斯基：如果扎克伯格能封禁总统账号，他也能封禁我们任何人",
    "Pence refused to sign on to plan to overturn election, lawyers say":
        "律师称彭斯拒绝签署推翻大选结果的计划",
}

with duckdb.connect() as db:
    COMMENTS = db.read_parquet(str(DATA / "comments.parquet")).df()
    SHARES = db.read_parquet(str(DATA / "shares.parquet")).df()
    THREADS = db.read_parquet(str(DATA / "threads.parquet")).df()
    REPLIES = db.read_parquet(str(DATA / "replies.parquet")).df()

COMMENTS["token_set"] = COMMENTS.tokens.map(set)
if "bigrams" in COMMENTS.columns:
    COMMENTS["bigram_set"] = COMMENTS.bigrams.map(set)
else:
    COMMENTS["bigram_set"] = COMMENTS.text.map(lambda s: set(extract_bigrams(s)))
COMMENT_INDEX = COMMENTS.set_index("comment").to_dict("index")

topic_metadata = json.loads((DATA / "topics.json").read_text(encoding="utf-8"))
TOPICS = {int(t["id"]): t["name"] for t in topic_metadata}
TOPIC_TERMS = {int(t["id"]): set(t["words"][:12]) for t in topic_metadata}
THREAD_INDEX = THREADS.set_index("thread").to_dict("index")

sentiment_audit_path = DATA / "sentiment_audit.json"
SENTIMENT_AUDIT = json.loads(sentiment_audit_path.read_text(encoding="utf-8")) if sentiment_audit_path.exists() else None
topic_audit_path = DATA / "topic_audit.json"
TOPIC_AUDIT = json.loads(topic_audit_path.read_text(encoding="utf-8")) if topic_audit_path.exists() else None
topic_val_path = DATA / "topic_validation.json"
TOPIC_VALIDATION = json.loads(topic_val_path.read_text(encoding="utf-8")) if topic_val_path.exists() else None
review_csv_path = DATA / "sentiment_review.csv"
REVIEW_MAP = {}
if review_csv_path.exists():
    with review_csv_path.open(encoding="utf-8-sig", newline="") as _fh:
        for _row in csv.DictReader(_fh):
            _hc = str(_row.get("human_class") or "").strip()
            if _hc:
                REVIEW_MAP[str(_row["comment"])] = [_hc, str(_row.get("note") or "").strip()]
topic_proj_path = DATA / "topic_projection.json"
TOPIC_PROJECTION = json.loads(topic_proj_path.read_text(encoding="utf-8"))
TOPIC_SPACE_META = {
    "method": TOPIC_PROJECTION["method"],
    "silhouette": TOPIC_PROJECTION["silhouette"],
    "topic_terms": TOPIC_PROJECTION["topic_terms"],
    "topic_similarity": TOPIC_PROJECTION["topic_similarity"],
}
THREAD_PROJECTION = TOPIC_PROJECTION["threads"]
sentiment_cmp_path = DATA / "sentiment_model_comparison.json"
SENTIMENT_COMPARISON = json.loads(sentiment_cmp_path.read_text(encoding="utf-8")) if sentiment_cmp_path.exists() else None
media_rob_path = DATA / "media_robustness.json"
MEDIA_ROBUSTNESS = json.loads(media_rob_path.read_text(encoding="utf-8")) if media_rob_path.exists() else None
sampling_sens_path = DATA / "sampling_sensitivity.json"
SAMPLING_SENSITIVITY = json.loads(sampling_sens_path.read_text(encoding="utf-8")) if sampling_sens_path.exists() else None
PHASE_ROBUSTNESS = phase_robustness(SHARES)

app = FastAPI(title="The Reddit Review")


def topic_filter(records, topic):
    return records if topic == -1 else records[records.topic == topic]


def counts(records):
    return {"comments": len(records), "authors": int(records.author.nunique()), "threads": int(records.thread.nunique())}


def daily(records, metric, missing):
    values = {}
    for side in SIDES:
        grouped = records[records.community == side].groupby("offset")
        if metric == "authors":
            series = grouped.author.nunique()
            values[side] = [None if d in missing else int(series.get(d, 0)) for d in range(-7, 8)]
        elif metric == "weighted":
            series = grouped.weight.sum()
            values[side] = [None if d in missing else int(round(float(series.get(d, 0.0)))) for d in range(-7, 8)]
        else:
            series = grouped.size()
            values[side] = [None if d in missing else int(series.get(d, 0)) for d in range(-7, 8)]
    return values


def thread_info(thread, count):
    row = THREAD_INDEX[thread]
    title = str(row["title"])
    return {
        "id": thread, "count": int(count), "title": title,
        "translation": TITLE_TRANSLATIONS.get(title, ""),
        "side": row["community"], "topic": int(row["topic"]),
        "domain": row["domain"],
    }


def groups(records):
    sizes = records.groupby("thread").size()
    return [thread_info(thread, n) for thread, n in sorted(sizes.items(), key=lambda x: (-x[1], x[0]))]


def samples(records, side, sent_col="sentiment_class"):
    records = records[records.community == side].copy()
    if records.empty:
        return []
    records["length"] = records.text.str.len()
    records["priority"] = (records.length - 125).abs()
    records["long"] = ~records.length.between(25, 220)
    records["vulgar"] = records.text.str.contains(
        r"\b(?:fuck(?:ing|ed|s)?|shit(?:ty)?|bitch|cunt|asshole)\b", case=False, regex=True
    )
    records["relevance"] = [
        len(set(row.tokens) & TOPIC_TERMS[int(row.topic)])
        for row in records.itertuples()
    ]
    records = records.sort_values(["vulgar", "long", "relevance", "priority", "comment"],
                                  ascending=[True, True, False, True, True])
    selected = records.head(12)
    result = []
    for row in selected.itertuples():
        clean = re.sub(r"\s+", " ", str(row.text)).strip()
        excerpt = clean if len(clean) <= 165 else clean[:162].rsplit(" ", 1)[0] + "…"
        result.append({
            "text": excerpt, "full": clean, "topic": int(row.topic),
            "date": row.date, "thread": row.thread,
            "sentiment": str(getattr(row, sent_col)),
            "highlight": "",
        })
    return result[:12]


@app.get("/api/meta")
def meta():
    return {
        "events": EVENTS,
        "topics": TOPICS,
        "sides": SIDES,
        "sentiment_audit": SENTIMENT_AUDIT,
        "sentiment_comparison": SENTIMENT_COMPARISON,
        "topic_audit": TOPIC_AUDIT,
        "topic_validation": TOPIC_VALIDATION,
        "topic_space": TOPIC_SPACE_META,
        "media_robustness": MEDIA_ROBUSTNESS,
        "sampling_sensitivity": SAMPLING_SENSITIVITY,
    }


@app.get("/api/view")
@lru_cache(maxsize=256)
def view(event="election", lo: int = 0, hi: int = 0, metric="comments",
         topic: int = -1, side="Conservative", exclude="", inspect="",
         token="", compare="", wmode="comment", pwin: int = 7,
         sentiment="", direction="", author="", target="", user="",
         location="", domain="", threshold: float = .8, min_history: int = 5,
         sm="vader", emotion_scope="all", threads="", flow: int = 0, scope=""):
    if (event not in EVENTS or not -7 <= lo <= hi <= 7
            or metric not in ("comments", "weighted", "shares", "authors")
            or pwin not in (3, 5, 7)
            or topic not in (-1, *TOPICS) or side not in SIDES):
        raise HTTPException(400, "筛选条件不合法")
    if (len(domain) > 80 or (domain and not re.fullmatch(r"[a-z0-9.-]+", domain))):
        raise HTTPException(400, "来源域名不合法")
    if (direction not in DIRECTIONS or sentiment not in ("", *SENTIMENTS) or location not in ("", *SIDES)
            or threshold not in (.7, .8, .9) or min_history not in (3, 5, 6, 10, 20)
            or wmode not in ("comment", "author", "thread")
            or sm not in ("vader", "roberta")
            or emotion_scope not in ("all", "word")
            or len(token) > 80 or (token and not re.fullmatch(r"[\w' -]+", token))
            or len(compare) > 80 or (compare and not re.fullmatch(r"[\w' -]+", compare))):
        raise HTTPException(400, "分析条件不合法")
    sent_col = "roberta_class" if (sm == "roberta" and "roberta_class" in COMMENTS.columns) else "sentiment_class"
    excluded_ids = list(dict.fromkeys(t.strip() for t in exclude.split(",") if t.strip()))
    if scope not in ("", *SIDES) or not 0 <= flow <= 9:
        raise HTTPException(400, "无效的社区或模型流向")
    brushed_ids = list(dict.fromkeys(t.strip() for t in threads.split(",") if t.strip()))
    for thread in (*excluded_ids, *brushed_ids, inspect):
        if thread and (thread not in THREAD_INDEX or THREAD_INDEX[thread]["event"] != event):
            raise HTTPException(400, "帖子不属于当前事件")
    exclude_norm = ",".join(excluded_ids)
    threads_norm = ",".join(brushed_ids)
    brushed_set = set(brushed_ids)
    original = COMMENTS[COMMENTS.event == event]
    if scope:
        original = original[original.community == scope]
    if flow:
        labels = ("positive", "neutral", "negative")
        left, right = divmod(flow - 1, 3)
        original = original[(original.sentiment_class == labels[left]) &
                            (original.roberta_class == labels[right])]
    shares = SHARES[SHARES.event == event]
    edges = classify(REPLIES[REPLIES.event == event], threshold, min_history)
    all_edge_users = set(edges["source"]) | set(edges["target"])
    for uid, pool in ((author, set(edges["source"])), (target, set(edges["target"])), (user, all_edge_users)):
        if uid and uid not in pool:
            raise HTTPException(400, "匿名用户不属于当前事件")

    has_comment_facet = bool(token or sentiment or direction or author or target or user or location)
    if has_comment_facet and metric not in ("comments", "weighted"):
        metric = "comments"

    remaining = original[~original.thread.isin(excluded_ids)] if excluded_ids else original
    original_base = original[original.thread.isin(brushed_set)] if brushed_set else original
    remaining_base = remaining[remaining.thread.isin(brushed_set)] if brushed_set else remaining
    original_focus = topic_filter(original_base, topic)
    current_focus = topic_filter(remaining_base, topic)
    facet = dict(token=token, sentiment=sentiment, location=location,
                 direction=direction, author=author, target=target, user=user, domain=domain, sent_col=sent_col)
    original_hits = filter_comments(original_focus, edges, **facet)
    current_hits = filter_comments(current_focus, edges, **facet)
    original_period = original_hits[original_hits.offset.between(lo, hi)]
    current_period = current_hits[current_hits.offset.between(lo, hi)]
    context_period = current_focus[current_focus.offset.between(lo, hi)]
    before_context_period = original_focus[original_focus.offset.between(lo, hi)]
    original_side = original_period[original_period.community == side]
    current_side = current_period[current_period.community == side]
    base_groups = groups(original_side)
    current_groups = groups(current_side)
    if inspect and inspect not in {g["id"] for g in current_groups}:
        inspect = ""
    selected = next((g for g in current_groups if g["id"] == inspect), current_groups[0] if current_groups else None)
    excluded_list = [thread_info(tid, len(original_period[original_period.thread == tid])) for tid in excluded_ids]
    excluded = excluded_list[-1] if excluded_list else None
    removed_here_list = [g for g in base_groups if g["id"] in excluded_ids]
    removed_here = removed_here_list[0] if removed_here_list else None
    chart_thread = selected if inspect else None

    missing = set(range(-7, 8)) - set(shares.offset.unique()) if metric == "shares" else set()
    baseline = shares if metric == "shares" else original
    before = topic_filter(shares, topic) if metric == "shares" else original_focus
    context = before if metric == "shares" else current_focus
    if metric == "shares":
        current = before[before.domain == domain] if domain else before
    else:
        current = current_hits
    contribution = None
    if inspect and metric != "shares":
        contribution = daily(current_hits[current_hits.thread == inspect], metric, set())

    all_period = filter_comments(remaining_base[remaining_base.offset.between(lo, hi)], edges, **facet)
    all_original_period = filter_comments(original_base[original_base.offset.between(lo, hi)], edges, **facet)
    topic_rows = []
    for topic_id, name in TOPICS.items():
        item = {"id": topic_id, "name": name}
        for community in SIDES:
            item[community] = int(((all_period.community == community) & (all_period.topic == topic_id)).sum())
            item[community + "_before"] = int(((all_original_period.community == community) & (all_original_period.topic == topic_id)).sum())
        topic_rows.append(item)
    topic_rows.sort(key=lambda t: (-(t["Liberal_before"] + t["Conservative_before"]), t["id"]))

    example_records = current_period
    if inspect:
        example_records = current_period[(current_period.community != side) | (current_period.thread == inspect)]
    word_facets = {k: v for k, v in facet.items() if k != "token"}
    word_current = filter_comments(context_period, edges, **word_facets)
    word_before = filter_comments(before_context_period, edges, **word_facets)
    text_analysis = word_metrics(word_current, word_before, token, wmode=wmode)
    emotion_facets = {k: v for k, v in facet.items() if k not in ("token", "sentiment")}
    emotion_token = token if emotion_scope == "word" else ""
    em_cur = filter_comments(context_period, edges, token=emotion_token, **emotion_facets)
    em_bef = filter_comments(before_context_period, edges, token=emotion_token, **emotion_facets)
    text_analysis["emotion"] = sentiments(em_cur, em_bef, sent_col=sent_col)
    text_analysis["emotion_divergence"] = emotion_divergence(em_cur, em_bef, REVIEW_MAP)
    text_analysis["emotion_daily"] = sentiments_daily(
        filter_comments(current_focus, edges, token=emotion_token, **emotion_facets),
        sent_col=sent_col,
    )
    text_analysis["examples"] = {
        c: concordance(example_records, c, token, sent_col=sent_col) if token else samples(example_records, c, sent_col=sent_col)
        for c in SIDES
    }
    word_a = token or ("term" if (event == "capitol" and topic == 2) else (text_analysis["rows"][0]["word"] if text_analysis["rows"] else ""))
    if compare:
        word_b = compare
    elif word_a == "term" and event == "capitol" and topic == 2:
        word_b = "election"
    else:
        word_b = next((r["word"] for r in text_analysis["rows"] if r["word"] != word_a), "")
    excluded_set = set(excluded_ids)
    text_analysis["loto"] = loto_analysis(
        before_context_period[before_context_period.community == side],
        context_period[context_period.community == side],
        side, word_a, word_b, THREAD_INDEX, TITLE_TRANSLATIONS, excluded_set,
    )

    edge_period = edges[edges.comment.isin(filter_comments(context_period, edges, token=token, sentiment=sentiment, domain=domain, sent_col=sent_col).comment)]
    edge_topics = edges[edges.comment.isin(filter_comments(remaining_base[remaining_base.offset.between(lo, hi)], edges, token=token, sentiment=sentiment, domain=domain, sent_col=sent_col).comment)]
    eligible_topics = select_edges(edge_topics, location)
    net_topics = []
    for t, name in TOPICS.items():
        er = eligible_topics[eligible_topics.topic == t]
        net_topics.append({"id": t, "name": name, "n": len(er), "cross": int(er.cross.sum()), "threads": int(er.thread.nunique())})
    network = network_metrics(edge_period, location, direction, author, target, COMMENT_INDEX, net_topics, user=user, threshold=threshold, min_history=min_history)
    mh_matrix, cross_dyads = cross_history_summary(REPLIES, threshold, min_history)
    network["min_history_matrix"] = mh_matrix
    network["cross_event_dyads"] = cross_dyads

    shares_period = topic_filter(shares, topic)
    shares_period = shares_period[shares_period.offset.between(lo, hi)]
    domains = domain_metrics(shares_period, context_period)

    event_threads = THREADS[THREADS.event == event]
    total_by_thread = original.groupby("thread").size().to_dict()
    period_by_thread = current_period.groupby("thread").size().to_dict()
    excluded_set = set(excluded_ids)
    ts_points = []
    centroid_acc = {}
    for row in event_threads.itertuples():
        tid = str(row.thread)
        proj = THREAD_PROJECTION[tid]
        t_id = int(row.topic)
        p_cnt = int(period_by_thread.get(tid, 0))
        c_cnt = int(total_by_thread.get(tid, 0))
        active = p_cnt > 0
        title = str(row.title)
        ts_points.append({
            "id": tid,
            "title": title,
            "translation": TITLE_TRANSLATIONS.get(title, ""),
            "side": str(row.community),
            "topic": t_id,
            "domain": str(row.domain or ""),
            "offset": int(row.offset),
            "x": float(proj["x"]),
            "y": float(proj["y"]),
            "confidence": float(proj["confidence"]),
            "top2": proj["top2"],
            "comments": c_cnt,
            "period_comments": p_cnt,
            "excluded": tid in excluded_set,
            "in_brush": (tid in brushed_set) if brushed_set else False,
            "active": active,
        })
        if t_id > 0:
            acc = centroid_acc.setdefault(t_id, [0.0, 0.0, 0, 0])
            acc[0] += float(proj["x"])
            acc[1] += float(proj["y"])
            acc[2] += 1
            if active:
                acc[3] += 1
    ts_points.sort(key=lambda p: (-p["period_comments"], -p["comments"], p["id"]))
    ts_centroids = [
        {"id": t_id, "name": TOPICS[t_id], "x": acc[0] / acc[2], "y": acc[1] / acc[2], "n": acc[2], "active_n": acc[3]}
        for t_id, acc in sorted(centroid_acc.items())
    ]
    topic_space = {"points": ts_points, "centroids": ts_centroids}

    missing_days = set(range(-pwin, pwin + 1)) - set(shares.offset)
    symmetric_days = {day for d in missing_days if d != 0 for day in (d, -d)}

    def phase_summary(skip):
        result = {"days": pwin - len({d for d in skip if -pwin <= d < 0})}
        for phase_name, predicate in (
            ("pre", lambda d: d.offset.between(-pwin, -1)),
            ("post", lambda d: d.offset.between(1, pwin)),
        ):
            result[phase_name] = {}
            for c in SIDES:
                share_phase = shares[(shares.community == c) & predicate(shares) & ~shares.offset.isin(skip)]
                comment_phase = remaining[(remaining.community == c) & predicate(remaining) & ~remaining.offset.isin(skip)]
                result[phase_name][c] = {
                    "shares": len(share_phase), "comments": len(comment_phase),
                    "weighted_comments": int(round(float(comment_phase.weight.sum()))),
                    "authors": int(comment_phase.author.nunique()),
                    "topics": {t: int((share_phase.topic == t).sum()) for t in TOPICS},
                    "missing_dates": sorted(set(range(-pwin, 0) if phase_name == "pre" else range(1, pwin + 1)) - set(shares[predicate(shares)].offset)),
                }
        return result

    peaks = overview_peaks(original_focus, current_focus, side)
    event_date = date.fromisoformat(EVENTS[event]["day"])
    return {
        "state": {"event": event, "lo": lo, "hi": hi, "metric": metric, "topic": topic,
                  "side": side, "exclude": exclude_norm, "inspect": inspect,
                  "token": token, "compare": compare, "wmode": wmode, "pwin": pwin,
                  "sentiment": sentiment, "direction": direction,
                  "author": author, "target": target, "user": user,
                  "location": location, "domain": domain, "threshold": threshold,
                  "min_history": min_history, "sm": sm, "emotion_scope": emotion_scope,
                  "threads": threads_norm, "scope": scope, "flow": flow},
        "event": EVENTS[event],
        "dates": [(event_date + timedelta(days=d)).isoformat() for d in range(-7, 8)],
        "timeline": {"base": daily(baseline, metric, set(range(-7, 8)) - set(shares.offset.unique()) if metric == "shares" else set()),
                     "before": daily(before, metric, set(range(-7, 8)) - set(shares.offset.unique()) if metric == "shares" else set()),
                     "context": daily(context, metric, set(range(-7, 8)) - set(shares.offset.unique()) if metric == "shares" else set()),
                     "current": daily(current, metric, set(range(-7, 8)) - set(shares.offset.unique()) if metric == "shares" else set()),
                     "contribution": contribution},
        "overview_peaks": peaks,
        "counts": {c: counts(current_period[current_period.community == c]) for c in SIDES},
        "weighted_counts": {c: int(round(float(current_period[current_period.community == c].weight.sum()))) for c in SIDES},
        "topic_totals": {c: int((all_period.community == c).sum()) for c in SIDES},
        "topics": topic_rows, "groups": current_groups, "base_groups": base_groups,
        "selected": selected, "inspected": chart_thread, "excluded": excluded,
        "excluded_list": excluded_list, "removed_here": removed_here,
        "removed_here_list": removed_here_list, "before_total": len(original_side),
        "examples": {c: concordance(example_records, c, token, sent_col=sent_col) if token else samples(example_records, c, sent_col=sent_col) for c in SIDES},
        "text_analysis": text_analysis, "network": network, "domains": domains, "topic_space": topic_space,
        "phase": phase_summary(set()),
        "phase_symmetric": phase_summary(symmetric_days) if symmetric_days else None,
        "phase_robustness": PHASE_ROBUSTNESS,
        "missing_days": sorted(set(range(-7, 8)) - set(shares.offset)),
    }


@app.get("/data.json")
@lru_cache(maxsize=1)
def review_data():
    from fastapi.responses import JSONResponse
    from review_data import payload_for_review
    return JSONResponse(payload_for_review(EVENTS, REVIEW_MAP, SIDES, TITLE_TRANSLATIONS))


@app.get("/")
def index():
    return FileResponse(WEB / "index.html")


app.mount("/assets", StaticFiles(directory=WEB), name="assets")


if __name__ == "__main__":
    import uvicorn
    host = os.environ.get("HOST", "127.0.0.1")
    port = int(os.environ.get("PORT", "8768"))
    uvicorn.run(app, host=host, port=port)
