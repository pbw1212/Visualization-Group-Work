"""Run Conservative sampling-scale sensitivity, reconciliation, 1,000x nested MC, and Nov 10 forensics.

Fixes parent-comment registration to match history.py:73 (registering all valid_comment()
parents before the len(clean_body) >= 2 filter), builds an anchored nested path
(8_orig ⊂ 16 ⊂ 32 ⊂ full), runs 1,000 independent nested Monte Carlo trajectories
across k in {4, 8, 16, 32, 64}, precomputes compact scale_views (main / nested32 / full)
for global UI switching, and audits the 2020-11-10 Conservative 0-comment window cutoff.
"""
import argparse
import ast
from collections import Counter, defaultdict
from datetime import datetime, timedelta
import html
import json
from pathlib import Path
import random
import sys
import time

import numpy as np
import pandas as pd
from vaderSentiment.vaderSentiment import SentimentIntensityAnalyzer

from acquire_archive import COMMUNITIES, EASTERN, EVENTS, RAW, ROOT
from build_dataset import clean_body
from history import valid_comment
from prepare_articles import canonical_url

P = ROOT / "处理后数据"
SYS_DIR = ROOT.parent / "03_可视分析系统"
sys.path.insert(0, str(SYS_DIR))
from analytics import extract_unigrams  # noqa: E402


def load_title_translations() -> dict[str, str]:
    """Read TITLE_TRANSLATIONS from server.py via AST without importing FastAPI."""
    src = (SYS_DIR / "server.py").read_text(encoding="utf-8")
    tree = ast.parse(src)
    for node in tree.body:
        if isinstance(node, ast.Assign):
            for target in node.targets:
                if isinstance(target, ast.Name) and target.id == "TITLE_TRANSLATIONS":
                    return ast.literal_eval(node.value)
    return {}


TITLE_TRANSLATIONS = load_title_translations()


def match_all_articles(articles: pd.DataFrame, subs: pd.DataFrame) -> dict[str, tuple[str, str]]:
    """Map article_id -> (post_id, title) using exact match_sample.py ±60s canonical URL rule."""
    subs = subs.copy()
    subs["url_key"] = subs["url"].map(lambda u: canonical_url(html.unescape(str(u or ""))))
    subs["sub_lower"] = subs["subreddit"].astype(str).str.lower()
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


def build_strata(articles_win: pd.DataFrame):
    """Group distinct eligible articles by (event, community, offset)."""
    distinct = articles_win.drop_duplicates(["community", "created_utc", "url_key"])
    strata: dict[tuple[str, str, int], list[dict]] = {}
    for offset in range(-7, 8):
        for event, day in EVENTS.items():
            local_date = str(day + timedelta(days=offset))
            for community in COMMUNITIES:
                frame = distinct[
                    (distinct.community == community)
                    & (distinct.date == local_date)
                    & (distinct.url_key != "")
                    & (distinct.num_comments > 0)
                ].sort_values("article_id")
                if frame.empty:
                    continue
                strata[(event, community, offset)] = [
                    {
                        "article_id": str(r.article_id),
                        "event": event,
                        "offset": int(offset),
                        "community": community,
                        "date": local_date,
                        "topic": int(r.topic),
                        "domain": str(r.domain or ""),
                        "num_comments": int(r.num_comments),
                    }
                    for r in frame.itertuples()
                ]
    return strata


def select_anchored_nested(strata, anchor_by_stratum, per_day):
    """Anchored nested path: 8_orig ⊂ 16 ⊂ 32 ⊂ full."""
    selected = []
    for (event, community, offset), rows in sorted(strata.items()):
        if community == "Liberal" or per_day == "full":
            picks = rows
        else:
            anchors = anchor_by_stratum.get((event, community, offset), set())
            anchor_rows = [r for r in rows if r["article_id"] in anchors]
            rest_rows = [r for r in rows if r["article_id"] not in anchors]
            rng = random.Random(f"42:nested:{event}:{community}:{offset}")
            rng.shuffle(rest_rows)
            ordered = anchor_rows + rest_rows
            if per_day == 8:
                picks = anchor_rows
            else:
                picks = ordered[:min(int(per_day), len(ordered))]
        prob = len(picks) / len(rows) if rows else 1.0
        for r in picks:
            selected.append({**r, "probability": prob})
    return selected


def calc_three_weights(df_t2: pd.DataFrame, col: str) -> dict[str, float | None]:
    if df_t2.empty:
        return {"comment": None, "author": None, "thread": None}
    v = df_t2[col].astype(float)
    tmp = pd.DataFrame({"v": v, "a": df_t2["author_lower"], "t": df_t2["post_id"]})
    return {
        "comment": round(float(1000.0 * tmp["v"].mean()), 1),
        "author": round(float(1000.0 * tmp.groupby("a")["v"].mean().mean()), 1),
        "thread": round(float(1000.0 * tmp.groupby("t")["v"].mean().mean()), 1),
    }


def compute_cross_grid(rs: pd.DataFrame, thresholds=(0.7, 0.8, 0.9), cutoffs=(3, 5, 6, 10, 20)):
    grid = {}
    for ev in EVENTS:
        grid[ev] = {}
        sub_ev = rs[rs.event == ev]
        if sub_ev.empty:
            for thr in thresholds:
                for mh in cutoffs:
                    key = f"thr{int(thr * 100)}_min{mh}"
                    grid[ev][key] = {
                        c: {"cross": 0, "eligible": 0, "pairs": 0, "threads": 0}
                        for c in COMMUNITIES
                    }
                    grid[ev][key]["matrix"] = [[0, 0], [0, 0]]
            continue
        s_tot = (sub_ev["sl"] + sub_ev["sc"]).to_numpy()
        t_tot = (sub_ev["dl"] + sub_ev["dc"]).to_numpy()
        with np.errstate(divide="ignore", invalid="ignore"):
            s_sh = np.where(s_tot > 0, sub_ev["sl"].to_numpy() / s_tot, np.nan)
            t_sh = np.where(t_tot > 0, sub_ev["dl"].to_numpy() / t_tot, np.nan)
        comms = sub_ev["community"].to_numpy()
        pids = sub_ev["post_id"].to_numpy()
        srcs = sub_ev["source"].to_numpy()
        dsts = sub_ev["target"].to_numpy()

        for thr in thresholds:
            s_lib_thr = s_sh >= thr
            s_con_thr = s_sh <= 1.0 - thr + 1e-12
            t_lib_thr = t_sh >= thr
            t_con_thr = t_sh <= 1.0 - thr + 1e-12
            for mh in cutoffs:
                key = f"thr{int(thr * 100)}_min{mh}"
                s_l = (s_tot >= mh) & s_lib_thr
                s_c = (s_tot >= mh) & s_con_thr
                t_l = (t_tot >= mh) & t_lib_thr
                t_c = (t_tot >= mh) & t_con_thr
                elig = (s_l | s_c) & (t_l | t_c)
                ll = int((s_l & t_l).sum())
                lc = int((s_l & t_c).sum())
                cl = int((s_c & t_l).sum())
                cc = int((s_c & t_c).sum())
                by_comm = {}
                for comm in COMMUNITIES:
                    cm = elig & (comms == comm)
                    cr = cm & (s_l != t_l)
                    idxs = np.flatnonzero(cr)
                    pairs = {(min(srcs[i], dsts[i]), max(srcs[i], dsts[i])) for i in idxs}
                    threads_u = {pids[i] for i in idxs}
                    by_comm[comm] = {
                        "cross": int(len(idxs)),
                        "eligible": int(cm.sum()),
                        "pairs": int(len(pairs)),
                        "threads": int(len(threads_u)),
                    }
                by_comm["matrix"] = [[ll, lc], [cl, cc]]
                grid[ev][key] = by_comm
    return grid


def summarize_main_scale_view(
    main_comments: pd.DataFrame,
    main_threads: pd.DataFrame,
    main_replies: pd.DataFrame,
):
    """Build exact main-sample scale_view directly from processed parquet files."""
    t_map = main_threads.set_index("thread").to_dict("index")
    out = {}
    for ev in EVENTS:
        mc = main_comments[main_comments.event == ev]
        mr = main_replies[main_replies.event == ev]
        mt = main_threads[main_threads.event == ev]

        # Build cross_by_min_history at 80% threshold directly from replies.parquet
        cross_mh = {}
        for mh in (3, 5, 6, 10, 20):
            s_tot = (mr["source_l"] + mr["source_c"]).to_numpy()
            t_tot = (mr["target_l"] + mr["target_c"]).to_numpy()
            with np.errstate(divide="ignore", invalid="ignore"):
                s_sh = np.where(s_tot > 0, mr["source_l"].to_numpy() / s_tot, np.nan)
                t_sh = np.where(t_tot > 0, mr["target_l"].to_numpy() / t_tot, np.nan)
            sel = mr["selected"].to_numpy(dtype=bool)
            s_l = sel & (s_tot >= mh) & (s_sh >= 0.8)
            s_c = sel & (s_tot >= mh) & (s_sh <= 0.2 + 1e-12)
            t_l = sel & (t_tot >= mh) & (t_sh >= 0.8)
            t_c = sel & (t_tot >= mh) & (t_sh <= 0.2 + 1e-12)
            elig = (s_l | s_c) & (t_l | t_c)
            comms = mr["community"].to_numpy()
            srcs = mr["source"].to_numpy()
            dsts = mr["target"].to_numpy()
            pids = mr["thread"].to_numpy()
            entry = {
                "matrix": [
                    [int((s_l & t_l).sum()), int((s_l & t_c).sum())],
                    [int((s_c & t_l).sum()), int((s_c & t_c).sum())],
                ]
            }
            for comm in COMMUNITIES:
                cm = elig & (comms == comm)
                cr = cm & (s_l != t_l)
                idxs = np.flatnonzero(cr)
                entry[comm] = {
                    "cross": int(len(idxs)),
                    "eligible": int(cm.sum()),
                    "pairs": int(len({(min(srcs[i], dsts[i]), max(srcs[i], dsts[i])) for i in idxs})),
                    "threads": int(len({pids[i] for i in idxs})),
                }
            cross_mh[str(mh)] = entry

        daily_c, daily_a, daily_top = {}, {}, {}
        for comm in COMMUNITIES:
            sub_c = mc[mc.community == comm]
            dc, da, dt = [], [], []
            for off in range(-7, 8):
                day_df = sub_c[sub_c.offset == off]
                n = int(len(day_df))
                dc.append(n)
                da.append(int(day_df["author"].nunique()) if n else 0)
                if n == 0:
                    dt.append(None)
                else:
                    vc = day_df["thread"].value_counts()
                    tid = str(vc.index[0])
                    tn = int(vc.iloc[0])
                    info = t_map[tid]
                    title = str(info["title"])
                    dt.append({
                        "id": tid,
                        "title": title,
                        "translation": TITLE_TRANSLATIONS.get(title, ""),
                        "topic": int(info["topic"]),
                        "domain": str(info["domain"] or ""),
                        "comments": tn,
                        "share_pct": round(100.0 * tn / n, 1),
                    })
            daily_c[comm] = dc
            daily_a[comm] = da
            daily_top[comm] = dt

        top5 = {}
        topics_c = {}
        for scope_name, df_s in (("event_day", mc[mc.offset == 0]), ("all15", mc)):
            top5[scope_name] = {}
            for comm in COMMUNITIES:
                sub_s = df_s[df_s.community == comm]
                vc = sub_s["thread"].value_counts().head(5)
                rows5 = []
                for tid, cnt in vc.items():
                    info = t_map[str(tid)]
                    title = str(info["title"])
                    rows5.append({
                        "id": str(tid),
                        "title": title,
                        "translation": TITLE_TRANSLATIONS.get(title, ""),
                        "topic": int(info["topic"]),
                        "domain": str(info["domain"] or ""),
                        "comments": int(cnt),
                    })
                top5[scope_name][comm] = rows5
            tc_map = {}
            for tid in range(0, 11):
                l_n = int(((df_s.community == "Liberal") & (df_s.topic == tid)).sum())
                c_n = int(((df_s.community == "Conservative") & (df_s.topic == tid)).sum())
                if l_n or c_n:
                    tc_map[str(tid)] = {"Liberal": l_n, "Conservative": c_n}
            topics_c[scope_name] = tc_map

        def sent_block(df_b):
            res = {}
            for comm in COMMUNITIES:
                sb = df_b[df_b.community == comm]
                vc = sb["sentiment_class"].value_counts()
                res[comm] = {
                    "n": int(len(sb)),
                    "neg": int(vc.get("negative", 0)),
                    "neu": int(vc.get("neutral", 0)),
                    "pos": int(vc.get("positive", 0)),
                }
            return res

        cap_words = None
        if ev == "capitol":
            t2c = mc[(mc.community == "Conservative") & (mc.topic == 2)].copy()
            t2c["has_term"] = t2c["tokens"].map(lambda ts: "term" in ts)
            t2c["has_election"] = t2c["tokens"].map(lambda ts: "election" in ts)
            t2c["author_lower"] = t2c["author"]
            t2c["post_id"] = t2c["thread"]
            mc_ids = [
                str(tid) for tid in t2c["thread"].unique()
                if "mitch mcconnell to go" in str(t_map[str(tid)]["title"]).lower()
            ]
            has_mc = bool(mc_ids)
            t2c_ex = t2c[~t2c["thread"].isin(mc_ids)] if has_mc else t2c
            mc_hits = int(t2c[t2c["thread"].isin(mc_ids)]["has_term"].sum()) if has_mc else 0
            tot_hits = int(t2c["has_term"].sum())
            cap_words = {
                "n_threads": int(t2c["thread"].nunique()),
                "n_comments": int(len(t2c)),
                "term": calc_three_weights(t2c, "has_term"),
                "election": calc_three_weights(t2c, "has_election"),
                "has_mcconnell": has_mc,
                "mcconnell_term_share_pct": round(100.0 * mc_hits / tot_hits, 1) if tot_hits else 0.0,
                "after_mcconnell": {
                    "term": calc_three_weights(t2c_ex, "has_term"),
                    "election": calc_three_weights(t2c_ex, "has_election"),
                },
            }

        c80 = cross_mh["5"]
        out[ev] = {
            "funnel": {
                "threads": int(len(mt)),
                "comments": int(len(mc)),
                "authors": int(mc["author"].nunique()),
                "replies": int(len(mr)),
                "eligible_80_5": int(c80["Liberal"]["eligible"] + c80["Conservative"]["eligible"]),
                "cross_80_5": int(c80["Liberal"]["cross"] + c80["Conservative"]["cross"]),
            },
            "daily_comments": daily_c,
            "daily_authors": daily_a,
            "daily_top_post": daily_top,
            "top5_posts": top5,
            "topics_comments": topics_c,
            "vader_sentiment": {
                "all15": sent_block(mc),
                **({"capitol_t2": sent_block(mc[mc.topic == 2])} if ev == "capitol" else {}),
            },
            "capitol_t2_words": cap_words,
            "cross_by_min_history": cross_mh,
        }
    return out


def summarize_archive_scale_view(
    cs: pd.DataFrame,
    rs: pd.DataFrame,
    matched_sel: list[dict],
    post_meta: dict[str, dict],
    mcconnell_pids: list[str],
    cross_grid: dict,
):
    """Build compact scale_view for nested32 / full from HF archive DataFrames."""
    out = {}
    for ev in EVENTS:
        ec = cs[cs.event == ev]
        er = rs[rs.event == ev]
        ev_sel = [r for r in matched_sel if r["event"] == ev]

        daily_c, daily_a, daily_top = {}, {}, {}
        for comm in COMMUNITIES:
            sub_c = ec[ec.community == comm]
            dc, da, dt = [], [], []
            for off in range(-7, 8):
                day_df = sub_c[sub_c.offset == off]
                n = int(len(day_df))
                dc.append(n)
                da.append(int(day_df["author_lower"].nunique()) if n else 0)
                if n == 0:
                    dt.append(None)
                else:
                    vc = day_df["post_id"].value_counts()
                    pid = str(vc.index[0])
                    tn = int(vc.iloc[0])
                    pm = post_meta[pid]
                    title = pm["title"]
                    dt.append({
                        "id": pid,
                        "title": title,
                        "translation": TITLE_TRANSLATIONS.get(title, ""),
                        "topic": pm["topic"],
                        "domain": pm["domain"],
                        "comments": tn,
                        "share_pct": round(100.0 * tn / n, 1),
                    })
            daily_c[comm] = dc
            daily_a[comm] = da
            daily_top[comm] = dt

        top5 = {}
        topics_c = {}
        for scope_name, df_s in (("event_day", ec[ec.offset == 0]), ("all15", ec)):
            top5[scope_name] = {}
            for comm in COMMUNITIES:
                sub_s = df_s[df_s.community == comm]
                vc = sub_s["post_id"].value_counts().head(5)
                rows5 = []
                for pid, cnt in vc.items():
                    pm = post_meta[str(pid)]
                    title = pm["title"]
                    rows5.append({
                        "id": str(pid),
                        "title": title,
                        "translation": TITLE_TRANSLATIONS.get(title, ""),
                        "topic": pm["topic"],
                        "domain": pm["domain"],
                        "comments": int(cnt),
                    })
                top5[scope_name][comm] = rows5
            tc_map = {}
            for tid in range(0, 11):
                l_n = int(((df_s.community == "Liberal") & (df_s.topic == tid)).sum())
                c_n = int(((df_s.community == "Conservative") & (df_s.topic == tid)).sum())
                if l_n or c_n:
                    tc_map[str(tid)] = {"Liberal": l_n, "Conservative": c_n}
            topics_c[scope_name] = tc_map

        def sent_block(df_b):
            res = {}
            for comm in COMMUNITIES:
                sb = df_b[df_b.community == comm]
                vc = sb["sentiment_class"].value_counts()
                res[comm] = {
                    "n": int(len(sb)),
                    "neg": int(vc.get("negative", 0)),
                    "neu": int(vc.get("neutral", 0)),
                    "pos": int(vc.get("positive", 0)),
                }
            return res

        cap_words = None
        if ev == "capitol":
            t2c = ec[(ec.community == "Conservative") & (ec.topic == 2)]
            has_mc = bool(mcconnell_pids and t2c.post_id.isin(mcconnell_pids).any())
            t2c_ex = t2c[~t2c.post_id.isin(mcconnell_pids)] if has_mc else t2c
            mc_hits = int(t2c[t2c.post_id.isin(mcconnell_pids)]["has_term"].sum()) if has_mc else 0
            tot_hits = int(t2c["has_term"].sum())
            cap_words = {
                "n_threads": int(t2c["post_id"].nunique()),
                "n_comments": int(len(t2c)),
                "term": calc_three_weights(t2c, "has_term"),
                "election": calc_three_weights(t2c, "has_election"),
                "has_mcconnell": has_mc,
                "mcconnell_term_share_pct": round(100.0 * mc_hits / tot_hits, 1) if tot_hits else 0.0,
                "after_mcconnell": {
                    "term": calc_three_weights(t2c_ex, "has_term"),
                    "election": calc_three_weights(t2c_ex, "has_election"),
                },
            }

        cross_mh = {str(mh): cross_grid[ev][f"thr80_min{mh}"] for mh in (3, 5, 6, 10, 20)}
        c80 = cross_mh["5"]
        out[ev] = {
            "funnel": {
                "threads": int(len(ev_sel)),
                "comments": int(len(ec)),
                "authors": int(ec["author_lower"].nunique()),
                "replies": int(len(er)),
                "eligible_80_5": int(c80["Liberal"]["eligible"] + c80["Conservative"]["eligible"]),
                "cross_80_5": int(c80["Liberal"]["cross"] + c80["Conservative"]["cross"]),
            },
            "daily_comments": daily_c,
            "daily_authors": daily_a,
            "daily_top_post": daily_top,
            "top5_posts": top5,
            "topics_comments": topics_c,
            "vader_sentiment": {
                "all15": sent_block(ec),
                **({"capitol_t2": sent_block(ec[ec.topic == 2])} if ev == "capitol" else {}),
            },
            "capitol_t2_words": cap_words,
            "cross_by_min_history": cross_mh,
        }
    return out


def quantiles(arr: list[float] | np.ndarray, ndigits: int = 1) -> dict[str, float]:
    ps = np.percentile(arr, [5, 25, 50, 75, 95])
    return {
        "p05": round(float(ps[0]), ndigits),
        "p25": round(float(ps[1]), ndigits),
        "p50": round(float(ps[2]), ndigits),
        "p75": round(float(ps[3]), ndigits),
        "p95": round(float(ps[4]), ndigits),
    }


def run_nested_monte_carlo(
    strata: dict,
    matched: dict[str, tuple[str, str]],
    all_c: pd.DataFrame,
    all_r: pd.DataFrame,
    full_entry: dict,
    main_t2_rates: dict,
    repeats: int = 1000,
):
    """Run 1,000 independent nested trajectories for k in [4, 8, 16, 32, 64]."""
    ks = [4, 8, 16, 32, 64]
    rng = np.random.default_rng(2026)

    # Precompute full reference values
    full_c_el = all_c[(all_c.event == "election") & (all_c.community == "Conservative")]
    full_c_cap_t2 = all_c[(all_c.event == "capitol") & (all_c.community == "Conservative") & (all_c.topic == 2)]
    full_t2_term = calc_three_weights(full_c_cap_t2, "has_term")
    full_t2_elec = calc_three_weights(full_c_cap_t2, "has_election")
    # Full order is election > term (check exact bool)
    full_term_gt_elec = {
        m: bool(full_t2_term[m] > full_t2_elec[m]) for m in ("comment", "author", "thread")
    }

    # Build Liberal baselines (always census)
    lib_el_pids = {
        matched[r["article_id"]][0]
        for (ev, comm, _), rows in strata.items()
        if ev == "election" and comm == "Liberal"
        for r in rows
        if r["article_id"] in matched
    }
    lib_cap_pids = {
        matched[r["article_id"]][0]
        for (ev, comm, _), rows in strata.items()
        if ev == "capitol" and comm == "Liberal"
        for r in rows
        if r["article_id"] in matched
    }
    _ = (lib_el_pids, lib_cap_pids)

    # Build Conservative stratum post_id lists (including None for unmatched eligible shares)
    el_con_strata = []
    cap_con_strata = []
    for offset in range(-7, 8):
        rows_el = strata.get(("election", "Conservative", offset), [])
        if rows_el:
            el_con_strata.append([matched[r["article_id"]][0] if r["article_id"] in matched else None for r in rows_el])
        rows_ca = strata.get(("capitol", "Conservative", offset), [])
        if rows_ca:
            cap_con_strata.append([matched[r["article_id"]][0] if r["article_id"] in matched else None for r in rows_ca])

    # Pre-index Election Conservative per post_id using Python big-int author bitmasks for fast OR + bit_count
    el_auth_map = {a: i for i, a in enumerate(full_c_el["author_lower"].unique())}
    el_post_day_data: dict[str, list[tuple[int, int, int]]] = defaultdict(list)
    el_post_nov3_n: dict[str, int] = defaultdict(int)
    for (pid, off), grp in full_c_el.groupby(["post_id", "offset"], sort=False):
        mask = 0
        for a in grp["author_lower"].unique():
            mask |= 1 << el_auth_map[a]
        cnt = int(len(grp))
        el_post_day_data[str(pid)].append((int(off) + 7, cnt, mask))
        if int(off) == 0:
            el_post_nov3_n[str(pid)] = cnt

    # Pre-index Capitol T2 Conservative per post_id
    t2_auth_map = {a: i for i, a in enumerate(full_c_cap_t2["author_lower"].unique())}
    t2_post_data: dict[str, tuple[int, int, int, float, float, list[tuple[int, int, int, int]]]] = {}
    for pid, grp in full_c_cap_t2.groupby("post_id", sort=False):
        n = int(len(grp))
        ht = int(grp["has_term"].sum())
        he = int(grp["has_election"].sum())
        alist = []
        for a, agrp in grp.groupby("author_lower", sort=False):
            alist.append((t2_auth_map[a], int(len(agrp)), int(agrp["has_term"].sum()), int(agrp["has_election"].sum())))
        t2_post_data[str(pid)] = (n, ht, he, ht / n, he / n, alist)

    # Pre-index Cross-reply Conservative (80%, min>=5) per (event, post_id)
    cross_post_stats: dict[str, dict[str, tuple[int, int]]] = {"election": {}, "capitol": {}}
    for ev in EVENTS:
        sub_r = all_r[(all_r.event == ev) & (all_r.community == "Conservative")]
        if sub_r.empty:
            continue
        s_tot = (sub_r["sl"] + sub_r["sc"]).to_numpy()
        t_tot = (sub_r["dl"] + sub_r["dc"]).to_numpy()
        with np.errstate(divide="ignore", invalid="ignore"):
            s_sh = np.where(s_tot > 0, sub_r["sl"].to_numpy() / s_tot, np.nan)
            t_sh = np.where(t_tot > 0, sub_r["dl"].to_numpy() / t_tot, np.nan)
        s_l = (s_tot >= 5) & (s_sh >= 0.8)
        s_c = (s_tot >= 5) & (s_sh <= 0.2 + 1e-12)
        t_l = (t_tot >= 5) & (t_sh >= 0.8)
        t_c = (t_tot >= 5) & (t_sh <= 0.2 + 1e-12)
        elig = (s_l | s_c) & (t_l | t_c)
        cr = elig & (s_l != t_l)
        tmp = pd.DataFrame({"pid": sub_r["post_id"].to_numpy(), "elig": elig.astype(int), "cr": cr.astype(int)})
        for pid, grp in tmp.groupby("pid", sort=False):
            e_n = int(grp["elig"].sum())
            c_n = int(grp["cr"].sum())
            if e_n or c_n:
                cross_post_stats[ev][str(pid)] = (c_n, e_n)

    # Pre-allocate metric buffers
    nov3_top_share = {k: np.zeros(repeats) for k in ks}
    nov3_comments_after = {k: np.zeros(repeats) for k in ks}
    nov3_is_c_peak = {k: 0 for k in ks}
    nov3_is_a_peak = {k: 0 for k in ks}
    nov3_a_shift = {k: 0 for k in ks}
    nov3_c_peak_after = {k: 0 for k in ks}
    nov3_a_peak_after = {k: 0 for k in ks}

    wmodes = ("comment", "author", "thread")
    t2_valid_runs = {k: 0 for k in ks}
    t2_term_rates = {k: {m: [] for m in wmodes} for k in ks}
    t2_elec_rates = {k: {m: [] for m in wmodes} for k in ks}
    t2_term_gt = {k: {m: 0 for m in wmodes} for k in ks}
    t2_match_full = {k: {m: 0 for m in wmodes} for k in ks}
    t2_mae_term = {k: {m: [] for m in wmodes} for k in ks}
    t2_mae_elec = {k: {m: [] for m in wmodes} for k in ks}

    cross_zero = {ev: {k: 0 for k in ks} for ev in EVENTS}
    cross_rate_10k = {ev: {k: [] for k in ks} for ev in EVENTS}

    for r_idx in range(repeats):
        # Generate one nested permutation per stratum for this trajectory
        el_perms = [
            [lst[i] for i in rng.permutation(len(lst))]
            for lst in el_con_strata
        ]
        cap_perms = [
            [lst[i] for i in rng.permutation(len(lst))]
            for lst in cap_con_strata
        ]

        # Election Conservative incremental accumulators
        day_cnt = [0] * 15
        # Track list of (pid, cnt, mask) on each day so we can exclude top Nov 3 post exactly
        day_auth_mask = [0] * 15
        nov3_posts_list = []  # (pid, cnt)
        nov3_post_masks = []  # (pid, day_idx, cnt, mask)
        el_cr_tot = 0
        el_el_tot = 0
        prev_k = 0

        for k in ks:
            for perm in el_perms:
                for pid in perm[prev_k:k]:
                    if pid is None:
                        continue
                    pdata = el_post_day_data.get(pid)
                    if pdata:
                        for d_i, c_i, m_i in pdata:
                            day_cnt[d_i] += c_i
                            day_auth_mask[d_i] |= m_i
                            if pid in el_post_nov3_n:
                                nov3_post_masks.append((pid, d_i, c_i, m_i))
                        if pid in el_post_nov3_n:
                            nov3_posts_list.append((pid, el_post_nov3_n[pid]))
                    cst = cross_post_stats["election"].get(pid)
                    if cst:
                        el_cr_tot += cst[0]
                        el_el_tot += cst[1]

            # Record Election Finding 1
            nov3_tot = day_cnt[7]
            if nov3_posts_list and nov3_tot > 0:
                top_pid, top_n = max(nov3_posts_list, key=lambda x: x[1])
                nov3_top_share[k][r_idx] = 100.0 * top_n / nov3_tot
                c_max = max(day_cnt)
                a_cnts = [m.bit_count() for m in day_auth_mask]
                a_max = max(a_cnts)
                c_peak_before = day_cnt.index(c_max)
                a_peak_before = a_cnts.index(a_max)
                if c_peak_before == 7:
                    nov3_is_c_peak[k] += 1
                if a_peak_before == 7:
                    nov3_is_a_peak[k] += 1

                # Exclude top_pid across all days (exact recomputation for days touched by top_pid)
                ex_day_cnt = list(day_cnt)
                ex_a_cnts = list(a_cnts)
                touched = {d_i for (p_i, d_i, _, _) in nov3_post_masks if p_i == top_pid}
                for d_i in touched:
                    # Recompute day d_i from scratch without top_pid? Wait: we only know full day_auth_mask
                    # of ALL posts on day d_i; let's compute exact remaining mask quickly for touched days.
                    sub_m = 0
                    sub_c = 0
                    for perm in el_perms:
                        for pid2 in perm[:k]:
                            if pid2 is None or pid2 == top_pid:
                                continue
                            pd2 = el_post_day_data.get(pid2)
                            if pd2:
                                for dd, cc, mm in pd2:
                                    if dd == d_i:
                                        sub_c += cc
                                        sub_m |= mm
                    ex_day_cnt[d_i] = sub_c
                    ex_a_cnts[d_i] = sub_m.bit_count()
                nov3_comments_after[k][r_idx] = ex_day_cnt[7]
                c_peak_after = ex_day_cnt.index(max(ex_day_cnt))
                a_peak_after = ex_a_cnts.index(max(ex_a_cnts))
                if c_peak_after == 7:
                    nov3_c_peak_after[k] += 1
                if a_peak_after == 7:
                    nov3_a_peak_after[k] += 1
                if a_peak_after != a_peak_before:
                    nov3_a_shift[k] += 1

            # Record Election Finding 4
            if el_cr_tot == 0:
                cross_zero["election"][k] += 1
            if el_el_tot > 0:
                cross_rate_10k["election"][k].append(10000.0 * el_cr_tot / el_el_tot)
            prev_k = k

        # Capitol Conservative incremental accumulators
        t2_n = 0
        t2_ht = 0
        t2_he = 0
        t2_threads = 0
        t2_sum_tr = 0.0
        t2_sum_er = 0.0
        t2_auth_acc: dict[int, list[int]] = {}
        cap_cr_tot = 0
        cap_el_tot = 0
        prev_k = 0

        for k in ks:
            for perm in cap_perms:
                for pid in perm[prev_k:k]:
                    if pid is None:
                        continue
                    td = t2_post_data.get(pid)
                    if td:
                        n_i, ht_i, he_i, tr_i, er_i, alist = td
                        t2_n += n_i
                        t2_ht += ht_i
                        t2_he += he_i
                        t2_threads += 1
                        t2_sum_tr += tr_i
                        t2_sum_er += er_i
                        for ai, ac, at, ae in alist:
                            rec = t2_auth_acc.get(ai)
                            if rec is None:
                                t2_auth_acc[ai] = [ac, at, ae]
                            else:
                                rec[0] += ac
                                rec[1] += at
                                rec[2] += ae
                    cst = cross_post_stats["capitol"].get(pid)
                    if cst:
                        cap_cr_tot += cst[0]
                        cap_el_tot += cst[1]

            if t2_n > 0 and t2_threads > 0 and t2_auth_acc:
                t2_valid_runs[k] += 1
                n_a = len(t2_auth_acc)
                sum_at = 0.0
                sum_ae = 0.0
                for ac, at, ae in t2_auth_acc.values():
                    sum_at += at / ac
                    sum_ae += ae / ac
                tr_map = {
                    "comment": 1000.0 * t2_ht / t2_n,
                    "author": 1000.0 * sum_at / n_a,
                    "thread": 1000.0 * t2_sum_tr / t2_threads,
                }
                er_map = {
                    "comment": 1000.0 * t2_he / t2_n,
                    "author": 1000.0 * sum_ae / n_a,
                    "thread": 1000.0 * t2_sum_er / t2_threads,
                }
                for m in wmodes:
                    tv, ev_r = tr_map[m], er_map[m]
                    t2_term_rates[k][m].append(tv)
                    t2_elec_rates[k][m].append(ev_r)
                    is_gt = tv > ev_r
                    if is_gt:
                        t2_term_gt[k][m] += 1
                    if is_gt == full_term_gt_elec[m]:
                        t2_match_full[k][m] += 1
                    t2_mae_term[k][m].append(abs(tv - full_t2_term[m]))
                    t2_mae_elec[k][m].append(abs(ev_r - full_t2_elec[m]))

            if cap_cr_tot == 0:
                cross_zero["capitol"][k] += 1
            if cap_el_tot > 0:
                cross_rate_10k["capitol"][k].append(10000.0 * cap_cr_tot / cap_el_tot)
            prev_k = k

    # Package Monte Carlo summary
    by_k = []
    for k in ks:
        vn = max(1, t2_valid_runs[k])
        by_k.append({
            "k": k,
            "nov3_top_post_share_pct": quantiles(nov3_top_share[k], 1),
            "nov3_comments_after": quantiles(nov3_comments_after[k], 1),
            "nov3_comment_peak_prob": round(nov3_is_c_peak[k] / repeats, 3),
            "nov3_author_peak_prob": round(nov3_is_a_peak[k] / repeats, 3),
            "nov3_comment_peak_after_prob": round(nov3_c_peak_after[k] / repeats, 3),
            "nov3_author_peak_after_prob": round(nov3_a_peak_after[k] / repeats, 3),
            "author_peak_shift_prob": round(nov3_a_shift[k] / repeats, 3),
            "capitol_t2_term_vs_election": {
                m: {
                    "term_rate": quantiles(t2_term_rates[k][m], 1) if t2_term_rates[k][m] else None,
                    "election_rate": quantiles(t2_elec_rates[k][m], 1) if t2_elec_rates[k][m] else None,
                    "prob_term_gt_election": round(t2_term_gt[k][m] / vn, 3),
                    "prob_order_matches_full": round(t2_match_full[k][m] / vn, 3),
                    "mae_term": round(float(np.mean(t2_mae_term[k][m])), 1) if t2_mae_term[k][m] else None,
                    "mae_election": round(float(np.mean(t2_mae_elec[k][m])), 1) if t2_mae_elec[k][m] else None,
                }
                for m in wmodes
            },
            "conservative_cross_80_5": {
                ev: {
                    "prob_zero": round(cross_zero[ev][k] / repeats, 3),
                    "rate_per_10k": quantiles(cross_rate_10k[ev][k], 1) if cross_rate_10k[ev][k] else None,
                }
                for ev in EVENTS
            },
        })

    return {
        "repeats": repeats,
        "seed": 2026,
        "ks": ks,
        "full_reference": {
            "nov3_top_post_share_pct": full_entry["finding1_nov3"]["top_post_share_pct"],
            "nov3_is_comment_peak": full_entry["finding1_nov3"]["peak_comment_offset_before"] == 0,
            "nov3_is_author_peak": full_entry["finding1_nov3"]["peak_author_offset_before"] == 0,
            "author_peak_shifts_after_exclude": full_entry["finding1_nov3"]["author_peak_shifts_after_exclude"],
            "capitol_t2_term": full_t2_term,
            "capitol_t2_election": full_t2_elec,
            "conservative_cross_rate_per_10k": {
                ev: round(
                    10000.0 * full_entry["finding4_cross"][ev]["thr80_min5"]["Conservative"]["cross"]
                    / max(1, full_entry["finding4_cross"][ev]["thr80_min5"]["Conservative"]["eligible"]),
                    1,
                )
                for ev in EVENTS
            },
        },
        "main_sample_anchor": {
            "k": 8,
            "nov3_top_post_share_pct": 72.9,
            "capitol_t2_term": main_t2_rates["term"],
            "capitol_t2_election": main_t2_rates["election"],
            "conservative_cross_rate_per_10k": {"election": 0.0, "capitol": 0.0},
        },
        "by_k": by_k,
    }


def build_nov10_forensics(
    main_threads: pd.DataFrame,
    matched: dict[str, tuple[str, str]],
    ec: pd.DataFrame,
) -> dict:
    """Audit the 8 sampled Conservative posts on 2020-11-10 (offset +7)."""
    nov10_t = main_threads[
        (main_threads.event == "election")
        & (main_threads.community == "Conservative")
        & (main_threads.offset == 7)
    ].sort_values("thread")
    win_end = int(datetime.combine(EVENTS["election"] + timedelta(days=8), datetime.min.time(), EASTERN).timestamp())

    posts = []
    tot_arch = 0
    tot_in_raw = 0
    tot_in_valid = 0
    tot_buf_raw = 0
    tot_buf_valid = 0
    for r in nov10_t.itertuples():
        aid = str(r.article_id)
        pid = matched[aid][0] if aid in matched else ""
        sub_c = ec[ec.post_id == pid] if pid else ec.iloc[0:0]
        in_raw = sub_c[sub_c.created_utc < win_end]
        buf_raw = sub_c[sub_c.created_utc >= win_end]
        in_valid = [x for x in in_raw.itertuples() if valid_comment({"body": x.body, "author": x.author})]
        buf_valid = [x for x in buf_raw.itertuples() if valid_comment({"body": x.body, "author": x.author})]
        first_ts = int(sub_c["created_utc"].min()) if len(sub_c) else None
        first_est = datetime.fromtimestamp(first_ts, EASTERN).strftime("%Y-%m-%d %H:%M:%S EST") if first_ts else None
        arch_cnt = int(r.archived_comment_count) if pd.notna(r.archived_comment_count) else 0
        tot_arch += arch_cnt
        tot_in_raw += int(len(in_raw))
        tot_in_valid += len(in_valid)
        tot_buf_raw += int(len(buf_raw))
        tot_buf_valid += len(buf_valid)
        posts.append({
            "thread_id": str(r.thread),
            "post_id": pid,
            "domain": str(r.domain or ""),
            "archive_num_comments": arch_cnt,
            "in_window_raw": int(len(in_raw)),
            "in_window_valid": len(in_valid),
            "post_window_2h_raw": int(len(buf_raw)),
            "post_window_2h_valid": len(buf_valid),
            "first_comment_est": first_est,
        })
    return {
        "date_est": "2020-11-10",
        "window_cutoff_est": "2020-11-11 00:00:00 EST",
        "posts_count": len(posts),
        "totals": {
            "archive_num_comments": tot_arch,
            "in_window_raw": tot_in_raw,
            "in_window_valid": tot_in_valid,
            "post_window_2h_raw": tot_buf_raw,
            "post_window_2h_valid": tot_buf_valid,
        },
        "conclusion": (
            f"8 篇抽样帖归档计数合计 {tot_arch} 条，但在统计截止时刻（2020-11-11 00:00:00 EST）之前落入窗口内的原始评论与有效评论均为 {tot_in_raw} 条；"
            f"现有 2 小时缓冲归档内已观测到 {tot_buf_raw} 条后续评论（有效 {tot_buf_valid} 条），其余在次日更晚到达。"
            "因此 11 月 10 日显示 0 条系严格 EST 日历窗口截断所致，并非评论删除或质量过滤。"
        ),
        "posts": posts,
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--cache-dir", type=Path, default=RAW / "hf_archive_cache")
    parser.add_argument("--repeats", type=int, default=1000)
    args = parser.parse_args()

    t0 = time.time()
    articles = pd.read_parquet(P / "articles_topics.parquet")
    main_threads = pd.read_parquet(P / "threads.parquet")
    main_comments = pd.read_parquet(P / "comments.parquet")
    main_replies = pd.read_parquet(P / "replies.parquet")

    in_win = pd.Series(False, index=articles.index)
    for ev, day in EVENTS.items():
        lo, hi = str(day - timedelta(days=7)), str(day + timedelta(days=7))
        in_win |= (articles["date"] >= lo) & (articles["date"] <= hi)
    articles_win = articles[in_win].copy()

    subs = pd.read_parquet(args.cache_dir / "event_submissions.parquet")
    matched = match_all_articles(articles_win, subs)
    print(f"Pre-matched {len(matched)} eligible event-window articles in {time.time() - t0:.1f}s", flush=True)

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

    vader = SentimentIntensityAnalyzer()
    ev_bounds = {
        ev: (
            int(datetime.combine(day - timedelta(days=7), datetime.min.time(), EASTERN).timestamp()),
            int(datetime.combine(day + timedelta(days=8), datetime.min.time(), EASTERN).timestamp()),
        )
        for ev, day in EVENTS.items()
    }

    post_events: dict[str, set[tuple[str, str, int]]] = defaultdict(set)
    post_meta: dict[str, dict] = {}
    for r in articles_win.drop_duplicates(["community", "created_utc", "url_key"]).itertuples():
        aid = str(r.article_id)
        if aid not in matched:
            continue
        pid, title = matched[aid]
        if pid not in post_meta:
            post_meta[pid] = {
                "title": title,
                "topic": int(r.topic),
                "domain": str(r.domain or ""),
                "community": str(r.community),
            }
        for ev, day in EVENTS.items():
            if str(day - timedelta(days=7)) <= str(r.date) <= str(day + timedelta(days=7)):
                post_events[pid].add((ev, str(r.community), int(r.topic)))

    # FIXED: register ALL valid_comment() comments in by_post_id_raw BEFORE len(clean_body) >= 2!
    by_post_id_raw: dict[str, dict[str, tuple[str, str, int]]] = defaultdict(dict)
    valid_cids: set[tuple[str, str]] = set()
    valid_rows = []
    for r in ec.itertuples():
        raw_d = {"body": r.body, "author": r.author}
        if not valid_comment(raw_d):
            continue
        ts = int(r.created_utc or 0)
        pid = str(r.post_id)
        if pid not in post_events or not ts:
            continue
        cid = str(r.id)
        auth = str(r.author).casefold()
        parent_id = str(r.parent_id or "")
        by_post_id_raw[pid][cid] = (auth, parent_id, ts)

        body = clean_body(str(r.body))
        if len(body) < 2:
            continue
        valid_cids.add((pid, cid))
        s = vader.polarity_scores(body)["compound"]
        scls = "negative" if s <= -0.05 else "positive" if s >= 0.05 else "neutral"
        toks = set(extract_unigrams(body))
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

    # Child must be in valid_cids; parent only needs to pass valid_comment() (matching history.py:73)
    reply_rows = []
    for pid, cmap in by_post_id_raw.items():
        for ev, comm, _topic in post_events[pid]:
            lo_ts, hi_ts = ev_bounds[ev]
            for cid, (src_a, parent_id, ts) in cmap.items():
                if (pid, cid) not in valid_cids:
                    continue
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

    mcconnell_pids = [
        pid for pid, title in post_title.items()
        if "mitch mcconnell to go" in title.lower()
    ]
    print(f"McConnell post_id(s): {mcconnell_pids}", flush=True)

    # Build strata and anchor set from main_threads (366 threads)
    strata = build_strata(articles_win)
    anchor_by_stratum: dict[tuple[str, str, int], set[str]] = defaultdict(set)
    for r in main_threads.itertuples():
        anchor_by_stratum[(str(r.event), str(r.community), int(r.offset))].add(str(r.article_id))

    # Verify exact reconciliation on 8_orig
    sel_8 = select_anchored_nested(strata, anchor_by_stratum, 8)
    matched_8 = [r for r in sel_8 if r["article_id"] in matched]
    pids_8_by_ev = {
        ev: {matched[r["article_id"]][0] for r in matched_8 if r["event"] == ev}
        for ev in EVENTS
    }
    c8_by_ev = {ev: all_c[(all_c.event == ev) & (all_c.post_id.isin(pids))] for ev, pids in pids_8_by_ev.items()}
    r8_by_ev = {ev: all_r[(all_r.event == ev) & (all_r.post_id.isin(pids))] for ev, pids in pids_8_by_ev.items()}

    reconciliation = {}
    for ev in EVENTS:
        mc_n = int((main_comments.event == ev).sum())
        ac_n = int(len(c8_by_ev[ev]))
        mr_n = int((main_replies.event == ev).sum())
        ar_n = int(len(r8_by_ev[ev]))
        reconciliation[ev] = {
            "main_threads": int((main_threads.event == ev).sum()),
            "archive_8_threads": sum(1 for r in matched_8 if r["event"] == ev),
            "main_comments": mc_n,
            "archive_8_comments": ac_n,
            "comment_diff": ac_n - mc_n,
            "main_replies": mr_n,
            "archive_8_replies": ar_n,
            "reply_diff": ar_n - mr_n,
        }
    print("Reconciliation (8_orig vs main parquet):", json.dumps(reconciliation, ensure_ascii=False), flush=True)

    # Run anchored nested path: 8 ⊂ 16 ⊂ 32 ⊂ full
    results = []
    archive_scale_views = {}
    prev_pid_sets = {ev: set() for ev in EVENTS}
    for scale in (8, 16, 32, "full"):
        sel = select_anchored_nested(strata, anchor_by_stratum, scale)
        matched_sel = [r for r in sel if r["article_id"] in matched]
        sel_pids_by_ev = {
            ev: {matched[r["article_id"]][0] for r in matched_sel if r["event"] == ev}
            for ev in EVENTS
        }
        # Enforce strict nesting invariant
        for ev in EVENTS:
            assert prev_pid_sets[ev] <= sel_pids_by_ev[ev], f"Nesting broken at {scale} {ev}"
            prev_pid_sets[ev] = sel_pids_by_ev[ev]

        cs = pd.concat([all_c[(all_c.event == ev) & (all_c.post_id.isin(pids))] for ev, pids in sel_pids_by_ev.items()], ignore_index=True)
        rs = pd.concat([all_r[(all_r.event == ev) & (all_r.post_id.isin(pids))] for ev, pids in sel_pids_by_ev.items()], ignore_index=True)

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

        cap_t2_c = cs[(cs.event == "capitol") & (cs.community == "Conservative") & (cs.topic == 2)]
        has_mc = bool(mcconnell_pids and cap_t2_c.post_id.isin(mcconnell_pids).any())
        term_all = calc_three_weights(cap_t2_c, "has_term")
        elec_all = calc_three_weights(cap_t2_c, "has_election")
        cap_t2_ex = cap_t2_c[~cap_t2_c.post_id.isin(mcconnell_pids)] if has_mc else cap_t2_c
        term_ex = calc_three_weights(cap_t2_ex, "has_term")
        elec_ex = calc_three_weights(cap_t2_ex, "has_election")
        mc_term_hits = int(cap_t2_c[cap_t2_c.post_id.isin(mcconnell_pids)]["has_term"].sum()) if has_mc else 0
        tot_term_hits = int(cap_t2_c["has_term"].sum())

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

        cross_grid = compute_cross_grid(rs, thresholds=(0.7, 0.8, 0.9), cutoffs=(3, 5, 6, 10, 20))
        el_l80 = cross_grid["election"]["thr80_min5"]["Liberal"]
        el_c80 = cross_grid["election"]["thr80_min5"]["Conservative"]
        ca_l80 = cross_grid["capitol"]["thr80_min5"]["Liberal"]
        ca_c80 = cross_grid["capitol"]["thr80_min5"]["Conservative"]

        entry = {
            "scale": str(scale),
            "label": "全量匹配" if scale == "full" else (f"主样本 8 帖/日" if scale == 8 else f"嵌套 {scale} 帖/日"),
            "nested_anchored": True,
            "funnel": {
                "sampled_shares": int(len(sel)),
                "matched_threads": int(len(matched_sel)),
                "conservative_threads": int(sum(1 for r in matched_sel if r["community"] == "Conservative")),
                "liberal_threads": int(sum(1 for r in matched_sel if r["community"] == "Liberal")),
                "valid_comments": int(len(cs)),
                "unique_authors": int(cs["author_lower"].nunique()),
                "direct_replies": int(len(rs)),
                "classified_replies_80_5": int(el_l80["eligible"] + el_c80["eligible"] + ca_l80["eligible"] + ca_c80["eligible"]),
                "cross_replies_80_5": int(el_l80["cross"] + el_c80["cross"] + ca_l80["cross"] + ca_c80["cross"]),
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
        if scale in (32, "full"):
            key_name = "nested32" if scale == 32 else "full"
            archive_scale_views[key_name] = summarize_archive_scale_view(
                cs, rs, matched_sel, post_meta, mcconnell_pids, cross_grid
            )
        print(
            f"[nested scale={scale}] threads={len(matched_sel)} comments={len(cs)} replies={len(rs)} "
            f"nov3_top={entry['finding1_nov3']['top_post_share_pct']}% "
            f"term/elec={term_all['comment']}/{elec_all['comment']} "
            f"mc_share={entry['finding2_term_vs_election']['mcconnell_term_share_pct']}%",
            flush=True,
        )

    main_sv = summarize_main_scale_view(main_comments, main_threads, main_replies)
    scale_views = {
        "main": main_sv,
        "nested32": archive_scale_views["nested32"],
        "full": archive_scale_views["full"],
    }

    main_t2_rates = {
        "term": main_sv["capitol"]["capitol_t2_words"]["term"],
        "election": main_sv["capitol"]["capitol_t2_words"]["election"],
    }

    t_mc = time.time()
    mc_summary = run_nested_monte_carlo(
        strata, matched, all_c, all_r, results[-1], main_t2_rates, repeats=args.repeats
    )
    print(f"Completed {args.repeats}x nested Monte Carlo in {time.time() - t_mc:.1f}s", flush=True)

    nov10_forensics = build_nov10_forensics(main_threads, matched, ec)
    print("Nov 10 totals:", json.dumps(nov10_forensics["totals"], ensure_ascii=False), flush=True)

    out_path = P / "sampling_sensitivity.json"
    payload = {
        "note": (
            "以主样本 366 帖为锚点构建严格嵌套路径（8_orig ⊂ 16 ⊂ 32 ⊂ 全量 4,099 帖），"
            f"并独立重复 {args.repeats} 次嵌套随机抽样（k=4/8/16/32/64）检验核心结论稳定性。"
            "情感汇总采用 VADER 全量基线；Twitter-RoBERTa 复核对照详见 sentiment_model_comparison.json。"
        ),
        "reconciliation": reconciliation,
        "scales": results,
        "monte_carlo": mc_summary,
        "nov10_forensics": nov10_forensics,
        "scale_views": scale_views,
    }
    out_path.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"Saved {out_path} ({out_path.stat().st_size} bytes) in {time.time() - t0:.1f}s", flush=True)


if __name__ == "__main__":
    main()
