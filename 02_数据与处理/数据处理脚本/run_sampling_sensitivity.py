"""Run Conservative sampling-scale sensitivity experiment (8 / 16 / 32 / full posts/day).

Uses the exact same stratified random seed as match_sample.py (Liberal always census)
against the extracted HF archive cache (event_submissions, event_comments, user_history_60d).
Outputs sampling_sensitivity.json summarizing sample funnel, Finding 1 (Nov 3 concentration),
Finding 2 (Capitol topic 2 term vs election rank reversal & equal weighting), VADER sentiment,
and Finding 4 (cross-group replies across 70/80/90% and min_history=5/6/10).
"""
import argparse
from collections import Counter, defaultdict
from datetime import datetime, timedelta
import html
import json
from pathlib import Path
import random
import time

import numpy as np
import pandas as pd
from vaderSentiment.vaderSentiment import SentimentIntensityAnalyzer

from acquire_archive import COMMUNITIES, EASTERN, EVENTS, RAW, ROOT
from build_dataset import clean_body
from history import valid_comment
from prepare_articles import canonical_url

P = ROOT / "处理后数据"

import sys
sys.path.insert(0, str(ROOT.parent / "03_可视分析系统"))
from analytics import extract_unigrams  # noqa: E402


def select_sample(articles: pd.DataFrame, per_day):
    distinct = articles.drop_duplicates(["community", "created_utc", "url_key"])
    selected = []
    for offset in range(-7, 8):
        for event, day in EVENTS.items():
            for community in COMMUNITIES:
                local_date = str(day + timedelta(days=offset))
                frame = distinct[
                    (distinct.community == community)
                    & (distinct.date == local_date)
                    & (distinct.url_key != "")
                    & (distinct.num_comments > 0)
                ].sort_values("article_id")
                if frame.empty:
                    continue
                if community == "Liberal" or per_day == "full":
                    count = len(frame)
                else:
                    count = min(int(per_day), len(frame))
                rng = random.Random(f"42:primary:{event}:{community}:{offset}")
                picks = frame.index.tolist() if count == len(frame) else rng.sample(list(frame.index), count)
                for idx in picks:
                    r = frame.loc[idx]
                    selected.append({
                        "article_id": str(r.article_id),
                        "event": event,
                        "offset": int(offset),
                        "community": community,
                        "date": local_date,
                        "created_utc": int(r.created_utc),
                        "url_key": str(r.url_key),
                        "topic": int(r.topic),
                        "probability": count / len(frame),
                    })
    return selected


def match_all_articles(articles: pd.DataFrame, subs: pd.DataFrame) -> dict[str, tuple[str, str]]:
    """Map article_id -> (post_id, title) using exact match_sample.py ±60s canonical URL rule."""
    subs = subs.copy()
    subs["url_key"] = subs["url"].map(lambda u: canonical_url(html.unescape(str(u or ""))))
    subs["sub_lower"] = subs["subreddit"].astype(str).str.lower()
    # Index by (sub_lower, url_key) for O(1) lookup
    idx: dict[tuple[str, str], list[tuple[int, str, str]]] = defaultdict(list)
    for r in subs.itertuples():
        if r.url_key:
            idx[(r.sub_lower, r.url_key)].append((int(r.created_utc), str(r.id), str(r.title or "")))

    matched: dict[str, tuple[str, str]] = {}
    distinct = articles.drop_duplicates(["community", "created_utc", "url_key"])
    for r in distinct.itertuples():
        cands = [
            x for x in idx.get((str(r.community).lower(), str(r.url_key)), [])
            if abs(x[0] - int(r.created_utc)) <= 60
        ]
        exact = [x for x in cands if x[0] == int(r.created_utc)]
        choices = exact or cands
        if len(choices) == 1:
            matched[str(r.article_id)] = (choices[0][1], choices[0][2])
    return matched


def three_weights_rates(df_sub: pd.DataFrame, term: str) -> dict[str, float | None]:
    if df_sub.empty:
        return {"comment": None, "author": None, "thread": None}
    hit = df_sub["tokens"].map(lambda ts: 1.0 if term in ts else 0.0)
    tmp = pd.DataFrame({"hit": hit, "author": df_sub["author_lower"], "thread": df_sub["post_id"]})
    c_rate = float(1000.0 * tmp["hit"].mean())
    a_rate = float(1000.0 * tmp.groupby("author")["hit"].mean().mean())
    t_rate = float(1000.0 * tmp.groupby("thread")["hit"].mean().mean())
    return {"comment": round(c_rate, 1), "author": round(a_rate, 1), "thread": round(t_rate, 1)}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--cache-dir", type=Path, default=RAW / "hf_archive_cache")
    args = parser.parse_args()

    t0 = time.time()
    articles = pd.read_parquet(P / "articles_topics.parquet")
    # Restrict articles to the two 15-day event windows to speed up matching
    in_win = pd.Series(False, index=articles.index)
    for ev, day in EVENTS.items():
        lo, hi = str(day - timedelta(days=7)), str(day + timedelta(days=7))
        in_win |= (articles["date"] >= lo) & (articles["date"] <= hi)
    articles_win = articles[in_win].copy()

    subs = pd.read_parquet(args.cache_dir / "event_submissions.parquet")
    matched = match_all_articles(articles_win, subs)
    print(f"Pre-matched {len(matched)} eligible event-window articles in {time.time() - t0:.1f}s", flush=True)

    # Pre-clean all comments belonging to matched posts in one pass
    matched_posts = {pid for pid, _ in matched.values()}
    post_title = {pid: title for pid, title in matched.values()}

    ec = pd.read_parquet(args.cache_dir / "event_comments.parquet")
    ec["post_id"] = ec["link_id"].astype(str).str.replace(r"^t3_", "", regex=True)
    ec = ec[ec["post_id"].isin(matched_posts)].copy()
    print(f"Comments on matched posts: {len(ec)} ({time.time() - t0:.1f}s)", flush=True)

    hist = pd.read_parquet(args.cache_dir / "user_history_60d.parquet")
    hmap = {
        (str(r.event), str(r.author_lower)): (int(r.liberal), int(r.conservative))
        for r in hist.itertuples()
    }

    # Build lightweight cleaned comment table per (event, post_id) and precompute tokens + VADER
    vader = SentimentIntensityAnalyzer()
    ev_bounds = {
        ev: (
            int(datetime.combine(day - timedelta(days=7), datetime.min.time(), EASTERN).timestamp()),
            int(datetime.combine(day + timedelta(days=8), datetime.min.time(), EASTERN).timestamp()),
        )
        for ev, day in EVENTS.items()
    }

    # Group raw valid comments by post_id for fast reply lookup
    valid_rows = []
    # Map article_id -> event, topic, community
    post_events: dict[str, set[tuple[str, str, int]]] = defaultdict(set)
    for r in articles_win.drop_duplicates(["community", "created_utc", "url_key"]).itertuples():
        aid = str(r.article_id)
        if aid not in matched:
            continue
        pid = matched[aid][0]
        for ev, day in EVENTS.items():
            if str(day - timedelta(days=7)) <= str(r.date) <= str(day + timedelta(days=7)):
                post_events[pid].add((ev, str(r.community), int(r.topic)))

    # Score unique (comment_id, body) once
    by_post_id_raw: dict[str, dict[str, tuple[str, str, int]]] = defaultdict(dict)
    for r in ec.itertuples():
        raw_d = {"body": r.body, "author": r.author}
        if not valid_comment(raw_d):
            continue
        ts = int(r.created_utc or 0)
        pid = str(r.post_id)
        if pid not in post_events or not ts:
            continue
        body = clean_body(str(r.body))
        if len(body) < 2:
            continue
        cid = str(r.id)
        auth = str(r.author).casefold()
        parent_id = str(r.parent_id or "")
        by_post_id_raw[pid][cid] = (auth, parent_id, ts)
        s = vader.polarity_scores(body)["compound"]
        scls = "negative" if s <= -0.05 else "positive" if s >= 0.05 else "neutral"
        toks = set(extract_unigrams(body))
        # Store compact token flags for fast sensitivity checks + full sentiment
        for ev, comm, topic in post_events[pid]:
            lo_ts, hi_ts = ev_bounds[ev]
            if not (lo_ts <= ts < hi_ts):
                continue
            day_d = datetime.fromtimestamp(ts, EASTERN).date()
            off = (day_d - EVENTS[ev]).days
            if not -7 <= off <= 7:
                continue
            valid_rows.append({
                "event": ev,
                "community": comm,
                "topic": topic,
                "post_id": pid,
                "comment_id": cid,
                "author_lower": auth,
                "date": str(day_d),
                "offset": off,
                "sentiment_class": scls,
                "has_term": "term" in toks,
                "has_election": "election" in toks,
                "has_senate": "senate" in toks,
                "has_vote": "vote" in toks,
            })

    all_c = pd.DataFrame(valid_rows).drop_duplicates(subset=["event", "comment_id"])
    print(f"Cleaned & VADER-scored {len(all_c)} event-comment rows in {time.time() - t0:.1f}s", flush=True)

    # Precompute all direct reply edges across matched posts with 60-day history counts
    reply_rows = []
    for pid, cmap in by_post_id_raw.items():
        for ev, comm, _topic in post_events[pid]:
            lo_ts, hi_ts = ev_bounds[ev]
            for cid, (src_a, parent_id, ts) in cmap.items():
                if not parent_id.startswith("t1_") or not (lo_ts <= ts < hi_ts):
                    continue
                p_cid = parent_id[3:]
                if p_cid not in cmap:
                    continue
                dst_a, _, p_ts = cmap[p_cid]
                if src_a == dst_a or p_ts > ts:
                    continue
                sl, sc = hmap.get((ev, src_a), (0, 0))
                dl, dc = hmap.get((ev, dst_a), (0, 0))
                reply_rows.append({
                    "event": ev,
                    "community": comm,
                    "post_id": pid,
                    "comment_id": cid,
                    "source": src_a,
                    "target": dst_a,
                    "sl": sl, "sc": sc,
                    "dl": dl, "dc": dc,
                })
    all_r = pd.DataFrame(reply_rows).drop_duplicates(subset=["event", "comment_id"])
    print(f"Built {len(all_r)} direct reply edges in {time.time() - t0:.1f}s", flush=True)

    # Find McConnell thread post_id for Finding 2 robustness check
    mcconnell_pids = [
        pid for pid, title in post_title.items()
        if "mitch mcconnell to go" in title.lower()
    ]
    print(f"McConnell post_id(s): {mcconnell_pids}", flush=True)

    scales = [8, 16, 32, "full"]
    results = []
    for scale in scales:
        sel = select_sample(articles_win, scale)
        matched_sel = [r for r in sel if r["article_id"] in matched]
        sel_pids_by_ev = {
            ev: {matched[r["article_id"]][0] for r in matched_sel if r["event"] == ev}
            for ev in EVENTS
        }
        c_parts = [all_c[(all_c.event == ev) & (all_c.post_id.isin(pids))] for ev, pids in sel_pids_by_ev.items()]
        cs = pd.concat(c_parts, ignore_index=True)
        r_parts = [all_r[(all_r.event == ev) & (all_r.post_id.isin(pids))] for ev, pids in sel_pids_by_ev.items()]
        rs = pd.concat(r_parts, ignore_index=True)

        # Finding 1: Election Conservative Nov 3 (offset=0) vs peak day before/after removing top post
        el_c = cs[(cs.event == "election") & (cs.community == "Conservative")]
        daily_c = el_c.groupby("offset").size()
        daily_a = el_c.groupby("offset")["author_lower"].nunique()
        nov3_posts = el_c[el_c.offset == 0].groupby("post_id").size().sort_values(ascending=False)
        top_pid = str(nov3_posts.index[0]) if len(nov3_posts) else ""
        top_n = int(nov3_posts.iloc[0]) if len(nov3_posts) else 0
        nov3_tot = int(daily_c.get(0, 0))
        nov3_auth = int(daily_a.get(0, 0))
        el_c_ex = el_c[el_c.post_id != top_pid]
        daily_c_ex = el_c_ex.groupby("offset").size()
        daily_a_ex = el_c_ex.groupby("offset")["author_lower"].nunique()

        peak_c_before = int(daily_c.idxmax()) if len(daily_c) else None
        peak_a_before = int(daily_a.idxmax()) if len(daily_a) else None
        peak_c_after = int(daily_c_ex.idxmax()) if len(daily_c_ex) else None
        peak_a_after = int(daily_a_ex.idxmax()) if len(daily_a_ex) else None

        # Finding 2: Capitol topic 2 Conservative term vs election
        cap_t2_c = cs[(cs.event == "capitol") & (cs.community == "Conservative") & (cs.topic == 2)]
        has_mc = bool(mcconnell_pids and cap_t2_c.post_id.isin(mcconnell_pids).any())
        def calc_w(df_t2, col):
            if df_t2.empty:
                return {"comment": None, "author": None, "thread": None}
            v = df_t2[col].astype(float)
            tmp = pd.DataFrame({"v": v, "a": df_t2["author_lower"], "t": df_t2["post_id"]})
            return {
                "comment": round(float(1000.0 * tmp["v"].mean()), 1),
                "author": round(float(1000.0 * tmp.groupby("a")["v"].mean().mean()), 1),
                "thread": round(float(1000.0 * tmp.groupby("t")["v"].mean().mean()), 1),
            }
        term_all = calc_w(cap_t2_c, "has_term")
        elec_all = calc_w(cap_t2_c, "has_election")
        cap_t2_ex = cap_t2_c[~cap_t2_c.post_id.isin(mcconnell_pids)] if has_mc else cap_t2_c
        term_ex = calc_w(cap_t2_ex, "has_term")
        elec_ex = calc_w(cap_t2_ex, "has_election")
        mc_term_hits = int(cap_t2_c[cap_t2_c.post_id.isin(mcconnell_pids)]["has_term"].sum()) if has_mc else 0
        tot_term_hits = int(cap_t2_c["has_term"].sum())

        # Sentiment (VADER) distribution by event x community
        sent_dist = {}
        for ev in EVENTS:
            sent_dist[ev] = {}
            for comm in COMMUNITIES:
                sub = cs[(cs.event == ev) & (cs.community == comm)]
                n = len(sub)
                if n:
                    vc = sub["sentiment_class"].value_counts()
                    sent_dist[ev][comm] = {
                        "n": int(n),
                        "negative_pct": round(100.0 * vc.get("negative", 0) / n, 1),
                        "neutral_pct": round(100.0 * vc.get("neutral", 0) / n, 1),
                        "positive_pct": round(100.0 * vc.get("positive", 0) / n, 1),
                    }

        # Finding 4: Cross-group replies grid
        cross_grid = {}
        for ev in EVENTS:
            cross_grid[ev] = {}
            for thr in (0.7, 0.8, 0.9):
                for mh in (5, 6, 10):
                    key = f"thr{int(thr * 100)}_min{mh}"
                    sub_r = rs[rs.event == ev]
                    if sub_r.empty:
                        cross_grid[ev][key] = {"cross": 0, "eligible": 0}
                        continue
                    s_tot = sub_r["sl"] + sub_r["sc"]
                    t_tot = sub_r["dl"] + sub_r["dc"]
                    s_sh = sub_r["sl"] / s_tot.replace(0, np.nan)
                    t_sh = sub_r["dl"] / t_tot.replace(0, np.nan)
                    sg = np.select(
                        [(s_tot >= mh) & (s_sh >= thr), (s_tot >= mh) & (s_sh <= 1 - thr + 1e-12)],
                        ["Liberal", "Conservative"],
                        default="other",
                    )
                    tg = np.select(
                        [(t_tot >= mh) & (t_sh >= thr), (t_tot >= mh) & (t_sh <= 1 - thr + 1e-12)],
                        ["Liberal", "Conservative"],
                        default="other",
                    )
                    mask = (sg != "other") & (tg != "other")
                    elig_df = sub_r[mask].copy()
                    elig_df["sg"] = sg[mask]
                    elig_df["tg"] = tg[mask]
                    elig_df["cross"] = elig_df["sg"] != elig_df["tg"]
                    by_comm = {}
                    for comm in COMMUNITIES:
                        cg = elig_df[elig_df.community == comm]
                        cr = cg[cg.cross]
                        pairs = set(
                            tuple(sorted((x.source, x.target))) for x in cr.itertuples()
                        )
                        by_comm[comm] = {
                            "cross": int(len(cr)),
                            "eligible": int(len(cg)),
                            "pairs": int(len(pairs)),
                            "threads": int(cr["post_id"].nunique()),
                        }
                    cross_grid[ev][key] = by_comm

        # Default (80%, min>=5) summary counts
        el_lib_80 = cross_grid["election"]["thr80_min5"]["Liberal"]
        el_con_80 = cross_grid["election"]["thr80_min5"]["Conservative"]
        ca_lib_80 = cross_grid["capitol"]["thr80_min5"]["Liberal"]
        ca_con_80 = cross_grid["capitol"]["thr80_min5"]["Conservative"]

        entry = {
            "scale": str(scale),
            "label": "全量匹配" if scale == "full" else f"每日 {scale} 帖",
            "funnel": {
                "sampled_shares": int(len(sel)),
                "matched_threads": int(len(matched_sel)),
                "conservative_threads": int(sum(1 for r in matched_sel if r["community"] == "Conservative")),
                "liberal_threads": int(sum(1 for r in matched_sel if r["community"] == "Liberal")),
                "valid_comments": int(len(cs)),
                "unique_authors": int(cs["author_lower"].nunique()),
                "direct_replies": int(len(rs)),
                "classified_replies_80_5": int(
                    el_lib_80["eligible"] + el_con_80["eligible"] + ca_lib_80["eligible"] + ca_con_80["eligible"]
                ),
                "cross_replies_80_5": int(
                    el_lib_80["cross"] + el_con_80["cross"] + ca_lib_80["cross"] + ca_con_80["cross"]
                ),
            },
            "finding1_nov3": {
                "nov3_comments": nov3_tot,
                "nov3_authors": nov3_auth,
                "top_post_comments": top_n,
                "top_post_share_pct": round(100.0 * top_n / nov3_tot, 1) if nov3_tot else 0.0,
                "nov3_comments_after": int(daily_c_ex.get(0, 0)),
                "nov3_authors_after": int(daily_a_ex.get(0, 0)),
                "peak_comment_offset_before": peak_c_before,
                "peak_author_offset_before": peak_a_before,
                "peak_comment_offset_after": peak_c_after,
                "peak_author_offset_after": peak_a_after,
                "peak_comment_after_value": int(daily_c_ex.max()) if len(daily_c_ex) else 0,
                "peak_author_after_value": int(daily_a_ex.max()) if len(daily_a_ex) else 0,
                "author_peak_shifts_after_exclude": bool(peak_a_before != peak_a_after),
            },
            "finding2_term_vs_election": {
                "capitol_t2_conservative_threads": int(cap_t2_c["post_id"].nunique()),
                "capitol_t2_conservative_comments": int(len(cap_t2_c)),
                "has_mcconnell_post": has_mc,
                "mcconnell_term_share_pct": round(100.0 * mc_term_hits / tot_term_hits, 1) if tot_term_hits else 0.0,
                "term_hits": tot_term_hits,
                "term_rates_before": term_all,
                "election_rates_before": elec_all,
                "term_rates_after_mcconnell": term_ex,
                "election_rates_after_mcconnell": elec_ex,
                "reversal_on_exclude": bool(
                    term_all["comment"] is not None and elec_all["comment"] is not None
                    and term_ex["comment"] is not None and elec_ex["comment"] is not None
                    and (term_all["comment"] > elec_all["comment"]) != (term_ex["comment"] > elec_ex["comment"])
                ),
            },
            "sentiment_vader": sent_dist,
            "finding4_cross": cross_grid,
        }
        results.append(entry)
        print(
            f"[scale={scale}] threads={len(matched_sel)} comments={len(cs)} replies={len(rs)} "
            f"cross80={entry['funnel']['cross_replies_80_5']}/{entry['funnel']['classified_replies_80_5']} "
            f"nov3_top={entry['finding1_nov3']['top_post_share_pct']}% "
            f"mc_term_share={entry['finding2_term_vs_election']['mcconnell_term_share_pct']}%",
            flush=True,
        )

    out_path = P / "sampling_sensitivity.json"
    payload = {
        "note": (
            "固定随机种子 42（同主样本 match_sample.py），自由派保持全量普查，"
            "保守派按每日 8 / 16 / 32 帖及全量匹配四个规模比较。情感列采用 VADER 全量基线；"
            "Twitter-RoBERTa 复核对照详见主样本 sentiment_model_comparison.json。"
        ),
        "scales": results,
    }
    out_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"Saved {out_path} ({out_path.stat().st_size} bytes) in {time.time() - t0:.1f}s", flush=True)


if __name__ == "__main__":
    main()
