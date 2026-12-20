"""Build anonymous analysis tables with explicit sampling and reply denominators."""
from collections import Counter
from datetime import datetime, timedelta
from pathlib import Path
import json
import re
import html
import hashlib

import pandas as pd
from sklearn.feature_extraction.text import ENGLISH_STOP_WORDS
from vaderSentiment.vaderSentiment import SentimentIntensityAnalyzer

from acquire_archive import RAW, EVENTS, EASTERN, ROOT, seconds, save, read
from history import (threads, valid_comment, candidate_edges, selected_edge, edge_probability,
                     label, pseudonym)

P = ROOT / "处理后数据"
STOP = set(ENGLISH_STOP_WORDS) | {"im", "ive", "dont", "didnt", "doesnt", "thats", "youre",
        "going", "actually", "really", "think", "know", "way", "let", "got", "make", "thing",
        "things", "say", "said", "people", "like", "time", "want", "need", "fuck", "fucking"}


def clean_body(body):
    body = html.unescape(body)
    body = "\n".join(line for line in body.splitlines() if not line.lstrip().startswith(">"))
    body = re.sub(r"https?://\S+|\[([^\]]+)\]\([^)]*\)", " ", body)
    body = re.sub(r"(?i)(?:/u/|\bu/)[a-z0-9_-]+", "[user]", body)
    return re.sub(r"\s+", " ", body).strip()


def words(body):
    lexemes = re.findall(r"[a-zA-Z][a-zA-Z'-]{1,28}", body.lower())
    tokens = {w for w in lexemes if w not in STOP and not w.startswith("'") and w != "user"}
    phrases = {a + " " + b for a, b in zip(lexemes, lexemes[1:]) if a in tokens and b in tokens}
    return sorted(tokens | phrases)


def scope(timestamp, event):
    day = datetime.fromtimestamp(int(timestamp), EASTERN).date()
    offset = (day - EVENTS[event]).days
    return str(day), offset, "pre" if offset < 0 else "day" if offset == 0 else "post"


def opaque(event, source_id, prefix):
    return prefix + hashlib.sha256((event + ":" + source_id).encode()).hexdigest()[:14]


def main():
    articles = pd.read_parquet(P / "articles_topics.parquet")
    article_map = articles.set_index("article_id").to_dict("index")
    distinct = articles.drop_duplicates(["community", "created_utc", "url_key"]).copy()
    shares = []
    for event, day in EVENTS.items():
        group = distinct[(distinct.date >= str(day - timedelta(days=7))) &
                         (distinct.date <= str(day + timedelta(days=7)))]
        for row in group.itertuples():
            _, offset, phase = scope(row.created_utc, event)
            shares.append({"event": event, "community": row.community, "date": row.date,
                           "offset": offset, "phase": phase, "topic": int(row.topic),
                           "domain": row.domain, "article_id": row.article_id,
                           "archived_comments": int(row.num_comments), "url_key": row.url_key})
    sentiment = SentimentIntensityAnalyzer()
    comments_out, edges_out, thread_out = [], [], []
    samples = read(RAW / "primary_sample.json")
    by_article = {a["article_id"]: a for a in samples}
    seen_comments = set()
    metadata, audit = {}, []
    for row, match, comments in threads():
        event, post_id = row["event"], match["post"]["id"]
        art = article_map[row["article_id"]]
        topic = int(art["topic"])
        # Source identifiers stay in the local provenance files. Analysis uses opaque IDs.
        thread_id = opaque(event, post_id, "T-")
        thread_out.append({"event": event, "community": row["community"], "article_id": row["article_id"],
                           "thread": thread_id, "topic": topic, "offset": row["offset"],
                           "domain": art["domain"], "title": match["post"].get("title") or "",
                           "probability": row["probability"], "archived_comment_count": len(comments),
                           "match_method": match["match_method"], "time_delta": match["time_delta"]})
        metadata[(event, post_id)] = (row, art, thread_id)
        for comment in comments:
            cid = (event, comment["id"])
            if cid in seen_comments or not comment.get("created_utc"):
                continue
            seen_comments.add(cid)
            day, offset, phase = scope(comment["created_utc"], event)
            if not -7 <= offset <= 7:
                continue
            if not valid_comment(comment):
                continue
            body = clean_body(comment["body"])
            if len(body) < 2:
                continue
            score = sentiment.polarity_scores(body)["compound"]
            comments_out.append({"event": event, "community": row["community"], "date": day,
                                 "offset": offset, "phase": phase, "topic": topic,
                                 "comment": opaque(event, comment["id"], "C-"), "thread": thread_id,
                                 "author": "U-" + pseudonym(event, comment["author"])[:10],
                                 "text": body, "tokens": words(body), "sentiment": score,
                                 "sentiment_class": "negative" if score <= -.05 else "positive" if score >= .05 else "neutral",
                                 "domain": art["domain"], "weight": 1 / row["probability"]})
    comment_set = {c["comment"] for c in comments_out}
    seen_edges = set()
    for row, match, child, parent in candidate_edges():
        event, community = row["event"], row["community"]
        key = opaque(event, child["id"], "C-")
        if key not in comment_set or key in seen_edges:
            continue
        seen_edges.add(key)
        _, art, thread_id = metadata[(event, match["post"]["id"])]
        _, offset, phase = scope(child["created_utc"], event)
        choose = selected_edge(event, community, child["id"])
        src, sl, sc = label(event, child["author"]) if choose else ("unsampled", 0, 0)
        dst, dl, dc = label(event, parent["author"]) if choose else ("unsampled", 0, 0)
        edges_out.append({"event": event, "community": community, "offset": offset, "phase": phase,
                          "topic": int(art["topic"]), "comment": key, "thread": thread_id,
                          "source": "U-" + pseudonym(event, child["author"])[:10],
                          "target": "U-" + pseudonym(event, parent["author"])[:10],
                          "source_group": src, "target_group": dst,
                          "source_l": sl, "source_c": sc, "target_l": dl, "target_c": dc,
                          "selected": choose, "edge_probability": edge_probability(community),
                          "weight": 1 / row["probability"] / edge_probability(community),
                          "parent_text": clean_body(parent["body"])[:1000]})
    for event in EVENTS:
        for community in ("Liberal", "Conservative"):
            for phase in ("pre", "day", "post"):
                selector = lambda r: r["event"] == event and r["community"] == community and (
                    r.get("phase") or ("pre" if r["offset"] < 0 else "day" if r["offset"] == 0 else "post")) == phase
                selected = [r for r in samples if selector(r)]
                matched = [r for r in selected if (RAW / "新闻帖匹配" / (r["article_id"] + ".json")).exists()
                           and read(RAW / "新闻帖匹配" / (r["article_id"] + ".json"))["status"] == "matched"]
                t = [r for r in thread_out if selector(r)]
                cs = [r for r in comments_out if selector(r)]
                es = [r for r in edges_out if selector(r)]
                eligible = [r for r in es if r["selected"]]
                fetched = [r for r in eligible if "unfetched" not in (r["source_group"], r["target_group"])]
                classified = [r for r in fetched if r["source_group"] in ("Liberal", "Conservative")
                              and r["target_group"] in ("Liberal", "Conservative")]
                audit.append({"event": event, "community": community, "phase": phase,
                              "shares": sum(selector(r) for r in shares), "sampled_shares": len(selected),
                              "matched": len(matched), "trees": len(t), "raw_thread_comments": sum(r["archived_comment_count"] for r in t),
                              "valid_comments": len(cs), "direct_replies": len(es), "history_sample": len(eligible),
                              "history_complete": len(fetched), "classified_replies": len(classified),
                              "cross_replies": sum(r["source_group"] != r["target_group"] for r in classified)})
    for name, values in [("shares", shares), ("comments", comments_out),
                         ("replies", edges_out), ("threads", thread_out)]:
        pd.DataFrame(values).to_parquet(P / (name + ".parquet"), index=False)
    pd.DataFrame(audit).to_csv(P / "coverage.csv", index=False, encoding="utf-8-sig")
    summary = {"shares": len(shares), "comments": len(comments_out), "threads": len(thread_out),
               "selected_shares": len(samples), "valid_direct_replies": len(edges_out),
               "coverage": audit, "source": "Reddit Ideology Database v2 + Arctic Shift",
               "scope": "随机抽取主库有评论的分享帖，获取档案完整回复树。评论按事件窗内发言日期统计。",
               "history_scope": "事件窗口前60天两社区档案评论计数，至少5条、单侧占80%。Liberal全部直接回复，Conservative按固定哈希抽取24%直接回复。"}
    save(P / "dataset_summary.json", summary)
    print(json.dumps({k: v for k, v in summary.items() if k not in ("coverage", "scope", "history_scope")}, ensure_ascii=False), flush=True)
    print(pd.DataFrame(audit).to_string(index=False), flush=True)


if __name__ == "__main__":
    main()
