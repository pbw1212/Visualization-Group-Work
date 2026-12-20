"""Serve the working first screen using the original processed Parquet files."""
from datetime import date, timedelta
from functools import lru_cache
from pathlib import Path
import json
import re

import duckdb
from analytics import (classify, extract_bigrams, filter_comments, select_edges, word_metrics, sentiments,
                       concordance, network_metrics, DIRECTIONS, SENTIMENTS)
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
COMMENTS["bigram_set"] = COMMENTS.text.map(extract_bigrams)
COMMENT_INDEX = COMMENTS.set_index("comment").to_dict("index")
topic_metadata = json.loads((DATA / "topics.json").read_text(encoding="utf-8"))
TOPICS = {int(t["id"]): t["name"] for t in topic_metadata}
TOPIC_TERMS = {int(t["id"]): set(t["words"][:12]) for t in topic_metadata}
THREAD_INDEX = THREADS.set_index("thread").to_dict("index")

app = FastAPI(title="Reddit 讨论观察")


def topic_filter(records, topic):
    return records if topic == -1 else records[records.topic == topic]


def counts(records):
    return {"comments": len(records), "authors": int(records.author.nunique()), "threads": int(records.thread.nunique())}


def daily(records, metric, missing):
    values = {}
    for side in SIDES:
        grouped = records[records.community == side].groupby("offset")
        series = grouped.author.nunique() if metric == "authors" else grouped.size()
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


def samples(records, side, prefer_mask=False):
    records = records[records.community == side].copy()
    if records.empty:
        return []
    records["length"] = records.text.str.len()
    # Prefer clear, topical, civil comments for display. These are
    # examples of the selected sample, not a statistical representation.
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
            "sentiment": str(row.sentiment_class),
            "highlight": "",
        })
    return result[:12]


@app.get("/api/meta")
def meta():
    return {"events": EVENTS, "topics": TOPICS, "sides": SIDES}


@app.get("/api/view")
@lru_cache(maxsize=256)
def view(event="election", lo: int = 0, hi: int = 0, metric="comments",
         topic: int = -1, side="Conservative", exclude="", inspect="",
         token="", sentiment="", direction="", author="", target="", location="",
         threshold: float = .8, emotion_scope="all"):
    if event not in EVENTS or not -7 <= lo <= hi <= 7 or metric not in ("comments", "shares", "authors") or topic not in (-1, *TOPICS) or side not in SIDES:
        raise HTTPException(400, "筛选条件不合法")
    if (direction not in DIRECTIONS or sentiment not in ("",*SENTIMENTS) or location not in ("",*SIDES)
            or threshold not in (.7,.8,.9) or emotion_scope not in ("all","word")
            or len(token)>80 or (token and not re.fullmatch(r"[\w' -]+",token))):
        raise HTTPException(400, "分析条件不合法")
    excluded_ids = list(dict.fromkeys(t.strip() for t in exclude.split(",") if t.strip()))
    if len(excluded_ids) > 10:
        raise HTTPException(400, "单次最多移掉 10 篇帖子")
    for thread in (*excluded_ids, inspect):
        if thread and (thread not in THREAD_INDEX or THREAD_INDEX[thread]["event"] != event):
            raise HTTPException(400, "帖子不属于当前事件")
    exclude_norm = ",".join(excluded_ids)
    original = COMMENTS[COMMENTS.event == event]
    shares = SHARES[SHARES.event == event]
    edges = classify(REPLIES[REPLIES.event == event], threshold)
    for uid, role in ((author,"source"),(target,"target")):
        if uid and uid not in set(edges[role]):
            raise HTTPException(400, "匿名用户不属于当前事件")
    if (token or sentiment or direction or author or target or location) and metric != "comments":
        metric = "comments"
    remaining = original[~original.thread.isin(excluded_ids)] if excluded_ids else original
    original_focus = topic_filter(original, topic)
    current_focus = topic_filter(remaining, topic)
    # Facets share one state. The word chart omits the selected word from
    # its own denominator; the reply matrix omits direction and sender.
    facet = dict(token=token,sentiment=sentiment,location=location,direction=direction,author=author,target=target)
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
    current = before if metric == "shares" else current_hits
    contribution = None
    if inspect and metric != "shares":
        contribution = daily(current_hits[current_hits.thread == inspect], metric, set())

    # The topic overview keeps all rows available, while the selected topic
    # filters time, posts and examples. This avoids collapsing the navigation.
    all_period = filter_comments(remaining[remaining.offset.between(lo, hi)],edges,**facet)
    all_original_period = filter_comments(original[original.offset.between(lo, hi)],edges,**facet)
    topic_rows = []
    for topic_id, name in TOPICS.items():
        item = {"id": topic_id, "name": name}
        for community in SIDES:
            item[community] = int(((all_period.community == community) & (all_period.topic == topic_id)).sum())
            item[community + "_before"] = int(((all_original_period.community == community) & (all_original_period.topic == topic_id)).sum())
        topic_rows.append(item)
    topic_rows.sort(key=lambda t: (-(t["Liberal_before"] + t["Conservative_before"]), t["id"]))

    # Inspecting a post focuses its community's excerpts. The other community
    # remains visible as a comparison under the same time and topic filters.
    example_records = current_period
    if inspect:
        example_records = current_period[(current_period.community != side) | (current_period.thread == inspect)]
    word_facets = {k:v for k,v in facet.items() if k != "token"}
    word_current = filter_comments(context_period,edges,**word_facets)
    word_before = filter_comments(before_context_period,edges,**word_facets)
    text_analysis = word_metrics(word_current,word_before,token)
    emotion_facets = {k:v for k,v in facet.items() if k not in ("token","sentiment")}
    emotion_token = token if emotion_scope=="word" else ""
    text_analysis["emotion"] = sentiments(
        filter_comments(context_period,edges,token=emotion_token,**emotion_facets),
        filter_comments(before_context_period,edges,token=emotion_token,**emotion_facets)
    )
    text_analysis["examples"] = {
        c: concordance(example_records,c,token) if token else samples(example_records,c,False)
        for c in SIDES
    }
    # Reply denominator uses time, topic, exclusion, word and sentiment but
    # intentionally stays independent of direction, sender and recipient.
    edge_period = edges[edges.comment.isin(filter_comments(context_period,edges,token=token,sentiment=sentiment).comment)]
    edge_topics = edges[edges.comment.isin(filter_comments(remaining[remaining.offset.between(lo,hi)],edges,token=token,sentiment=sentiment).comment)]
    eligible_topics=select_edges(edge_topics,location)
    net_topics=[]
    for t,name in TOPICS.items():
        er=eligible_topics[eligible_topics.topic==t]
        net_topics.append({"id":t,"name":name,"n":len(er),"cross":int(er.cross.sum()),"threads":int(er.thread.nunique())})
    network=network_metrics(edge_period,location,direction,author,target,COMMENT_INDEX,net_topics)
    missing_days = set(range(-7,8)) - set(shares.offset)
    symmetric_days = {day for d in missing_days if d != 0 for day in (d,-d)}
    def phase_summary(skip):
        result={"days":7-len({d for d in skip if d<0})}
        for phase_name, predicate in (("pre",lambda d:d.offset<0),("post",lambda d:d.offset>0)):
            result[phase_name]={}
            for c in SIDES:
                share_phase=shares[(shares.community==c)&predicate(shares)&~shares.offset.isin(skip)]
                comment_phase=remaining[(remaining.community==c)&predicate(remaining)&~remaining.offset.isin(skip)]
                result[phase_name][c]={
                    "shares":len(share_phase),"comments":len(comment_phase),"authors":int(comment_phase.author.nunique()),
                    "topics":{t:int((share_phase.topic==t).sum()) for t in TOPICS},
                    "missing_dates":sorted(set(range(-7,0) if phase_name=="pre" else range(1,8))-set(shares[predicate(shares)].offset)),
                }
        return result
    event_date = date.fromisoformat(EVENTS[event]["day"])
    return {
        "state": {"event": event, "lo": lo, "hi": hi, "metric": metric, "topic": topic,
                  "side": side, "exclude": exclude_norm, "inspect": inspect,
                  "token":token,"sentiment":sentiment,"direction":direction,"author":author,
                  "target":target,"location":location,"threshold":threshold,"emotion_scope":emotion_scope},
        "event": EVENTS[event],
        "dates": [(event_date + timedelta(days=d)).isoformat() for d in range(-7, 8)],
        "timeline": {"base": daily(baseline, metric, missing), "before": daily(before, metric, missing),
                     "context":daily(context,metric,missing),
                     "current": daily(current, metric, missing), "contribution": contribution},
        "counts": {c: counts(current_period[current_period.community == c]) for c in SIDES},
        "topic_totals": {c: int((all_period.community == c).sum()) for c in SIDES},
        "topics": topic_rows, "groups": current_groups, "base_groups": base_groups,
        "selected": selected, "inspected": chart_thread, "excluded": excluded,
        "excluded_list": excluded_list, "removed_here": removed_here,
        "removed_here_list": removed_here_list, "before_total": len(original_side),
        "examples": {c: concordance(example_records,c,token) if token else samples(example_records, c, event == "election" and lo == hi == 0 and topic == -1 and not inspect and not any(facet.values())) for c in SIDES},
        "text_analysis":text_analysis,"network":network,"phase":phase_summary(set()),
        "phase_symmetric":phase_summary(symmetric_days) if symmetric_days else None,
    }


@app.get("/")
def index():
    return FileResponse(WEB / "index.html")


app.mount("/assets", StaticFiles(directory=WEB), name="assets")


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="127.0.0.1", port=8768)
