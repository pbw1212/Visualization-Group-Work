"""Export media overlap robustness bounds, within-(date×topic) permutation, near-duplicates, and paired article summaries."""
from collections import Counter
from datetime import date, timedelta
import json
from pathlib import Path
import re

import numpy as np
import pandas as pd
from sklearn.feature_extraction.text import TfidfVectorizer

P = Path(__file__).resolve().parents[1] / "处理后数据"
L, C = "Liberal", "Conservative"
EVENTS = {"election": date(2020, 11, 3), "capitol": date(2021, 1, 6)}


def compute_media_stats(shares_ev: pd.DataFrame, repeats: int = 3000):
    left = shares_ev[shares_ev.community == L]
    right = shares_ev[shares_ev.community == C]
    u = set(left.domain)
    v = set(right.domain)
    shared = u & v
    union = u | v
    obs_jaccard = len(shared) / len(union) if union else 0.0
    upper_bound = min(len(u), len(v)) / max(len(u), len(v)) if (u and v) else 0.0

    # Equal-count random subsample from the larger community (seed=42)
    rng = np.random.default_rng(42)
    right_domains = right.domain.to_numpy()
    eq_samples = []
    for _ in range(repeats):
        q = set(rng.choice(right_domains, len(left), replace=False))
        eq_samples.append(len(q & u) / len(q | u))
    eq_pct = [round(float(x), 5) for x in np.percentile(eq_samples, [2.5, 50, 97.5])]

    # Within-day shuffle preserving daily community share counts (seed=42)
    rng = np.random.default_rng(42)
    blocks = [(day.domain.to_numpy(), int((day.community == L).sum())) for _, day in shares_ev.groupby("date")]
    null_samples = []
    for _ in range(repeats):
        x, y = set(), set()
        for values, n_l in blocks:
            perm = rng.permutation(values)
            x.update(perm[:n_l])
            y.update(perm[n_l:])
        null_samples.append(len(x & y) / len(x | y))
    null_pct = [round(float(x), 5) for x in np.percentile(null_samples, [2.5, 50, 97.5])]

    # Within-(date × topic) shuffle controlling for both date and news topic (seed=42)
    rng = np.random.default_rng(42)
    dt_blocks = [
        (grp.domain.to_numpy(), int((grp.community == L).sum()))
        for _, grp in shares_ev.groupby(["date", "topic"])
    ]
    dt_samples = []
    for _ in range(repeats):
        x, y = set(), set()
        for values, n_l in dt_blocks:
            if n_l == 0:
                y.update(values)
            elif n_l == len(values):
                x.update(values)
            else:
                perm = rng.permutation(values)
                x.update(perm[:n_l])
                y.update(perm[n_l:])
        dt_samples.append(len(x & y) / len(x | y))
    dt_pct = [round(float(x), 5) for x in np.percentile(dt_samples, [2.5, 50, 97.5])]

    return {
        "liberal_shares": int(len(left)),
        "conservative_shares": int(len(right)),
        "liberal_domains": int(len(u)),
        "conservative_domains": int(len(v)),
        "shared_domains": int(len(shared)),
        "liberal_shared_posts": int(left.domain.isin(shared).sum()),
        "conservative_shared_posts": int(right.domain.isin(shared).sum()),
        "observed_jaccard": round(float(obs_jaccard), 5),
        "jaccard_upper_bound": round(float(upper_bound), 5),
        "repeats": repeats,
        "equal_count_jaccard_pct": {"p2_5": eq_pct[0], "p50": eq_pct[1], "p97_5": eq_pct[2]},
        "within_day_shuffle_jaccard_pct": {"p2_5": null_pct[0], "p50": null_pct[1], "p97_5": null_pct[2]},
        "within_day_topic_shuffle_jaccard_pct": {"p2_5": dt_pct[0], "p50": dt_pct[1], "p97_5": dt_pct[2]},
    }


def detect_near_duplicates(articles: pd.DataFrame, event: str, threshold: float = 0.85) -> dict:
    """Detect syndicated / near-duplicate articles across distinct url_keys between L and C."""
    day = EVENTS[event]
    lo, hi = str(day - timedelta(days=7)), str(day + timedelta(days=7))
    sub = articles[
        (articles.date >= lo)
        & (articles.date <= hi)
        & (articles.url_key.fillna("") != "")
        & (articles.text.str.len() >= 150)
    ].copy()
    sub["tlen"] = sub["text"].str.len()
    sub = sub.sort_values("tlen", ascending=False).drop_duplicates(["community", "url_key"])

    lib = sub[sub.community == L].reset_index(drop=True)
    con = sub[sub.community == C].reset_index(drop=True)
    if lib.empty or con.empty:
        return {"threshold": threshold, "pair_count": 0, "unique_l_urls": 0, "unique_c_urls": 0, "examples": []}

    vec = TfidfVectorizer(stop_words="english", max_features=20000, sublinear_tf=True, min_df=2)
    all_texts = lib["text"].tolist() + con["text"].tolist()
    x = vec.fit_transform(all_texts)
    xl = x[:len(lib)]
    xc = x[len(lib):]
    sim = (xl @ xc.T).tocoo()

    hits = []
    l_urls, c_urls = set(), set()
    for i, j, val in zip(sim.row, sim.col, sim.data):
        if val < threshold:
            continue
        uk_l = str(lib.at[i, "url_key"])
        uk_c = str(con.at[j, "url_key"])
        if uk_l == uk_c:
            continue
        l_urls.add(uk_l)
        c_urls.add(uk_c)
        hits.append({
            "cosine": round(float(val), 3),
            "l_domain": str(lib.at[i, "domain"]),
            "c_domain": str(con.at[j, "domain"]),
            "l_date": str(lib.at[i, "date"]),
            "c_date": str(con.at[j, "date"]),
            "same_domain": str(lib.at[i, "domain"]) == str(con.at[j, "domain"]),
            "snippet": re.sub(r"\s+", " ", str(lib.at[i, "text"])).strip()[:120],
        })
    hits.sort(key=lambda r: (-r["cosine"], r["l_date"], r["l_domain"]))
    return {
        "threshold": threshold,
        "pair_count": len(hits),
        "unique_l_urls": len(l_urls),
        "unique_c_urls": len(c_urls),
        "same_domain_pairs": sum(1 for h in hits if h["same_domain"]),
        "examples": hits[:5],
    }


def _sentiment_summary(df: pd.DataFrame, col: str) -> dict:
    n = len(df)
    if not n or col not in df.columns:
        return {"n": 0, "negative": 0, "neutral": 0, "positive": 0, "negative_pct": 0.0, "neutral_pct": 0.0, "positive_pct": 0.0}
    vc = df[col].value_counts()
    neg = int(vc.get("negative", 0))
    neu = int(vc.get("neutral", 0))
    pos = int(vc.get("positive", 0))
    return {
        "n": int(n),
        "negative": neg,
        "neutral": neu,
        "positive": pos,
        "negative_pct": round(100.0 * neg / n, 1),
        "neutral_pct": round(100.0 * neu / n, 1),
        "positive_pct": round(100.0 * pos / n, 1),
    }


def _macro_article_sentiment(paired_items: list[dict], side: str, model_key: str) -> dict | None:
    vals = [x["sentiment"][side][model_key] for x in paired_items if x["sentiment"][side][model_key]["n"] > 0]
    if not vals:
        return None
    return {
        "n_articles": len(vals),
        "negative_pct": round(float(np.mean([v["negative_pct"] for v in vals])), 1),
        "neutral_pct": round(float(np.mean([v["neutral_pct"] for v in vals])), 1),
        "positive_pct": round(float(np.mean([v["positive_pct"] for v in vals])), 1),
    }


def _weighted_paired_sentiment(paired_items: list[dict], side: str, model_key: str) -> dict | None:
    tot_n = sum(x["sentiment"][side][model_key]["n"] for x in paired_items)
    if tot_n == 0:
        return None
    neg = sum(x["sentiment"][side][model_key]["negative"] for x in paired_items)
    neu = sum(x["sentiment"][side][model_key]["neutral"] for x in paired_items)
    pos = sum(x["sentiment"][side][model_key]["positive"] for x in paired_items)
    return {
        "n": int(tot_n),
        "negative": int(neg),
        "neutral": int(neu),
        "positive": int(pos),
        "negative_pct": round(100.0 * neg / tot_n, 1),
        "neutral_pct": round(100.0 * neu / tot_n, 1),
        "positive_pct": round(100.0 * pos / tot_n, 1),
    }


def _top_tokens(lc: pd.DataFrame, cc: pd.DataFrame, limit: int = 5) -> dict:
    out = {L: [], C: []}
    if "tokens" not in lc.columns or "tokens" not in cc.columns:
        return out
    nl, nc = len(lc), len(cc)
    if nl < 5 or nc < 5:
        return out
    l_cnt = Counter(w for ts in lc["tokens"] for w in set(ts))
    c_cnt = Counter(w for ts in cc["tokens"] for w in set(ts))
    scored = []
    for w in l_cnt.keys() | c_cnt.keys():
        a, b = l_cnt[w], c_cnt[w]
        if a + b < 4:
            continue
        z = (np.log((a + 0.5) / (nl - a + 0.5)) - np.log((b + 0.5) / (nc - b + 0.5))) / np.sqrt(
            1 / (a + 0.5) + 1 / (nl - a + 0.5) + 1 / (b + 0.5) + 1 / (nc - b + 0.5)
        )
        scored.append((float(z), w, int(a), int(b)))
    out[L] = [{"word": w, "l": a, "c": b} for z, w, a, b in sorted(scored, key=lambda x: -x[0]) if z > 0 and a >= 2][:limit]
    out[C] = [{"word": w, "l": a, "c": b} for z, w, a, b in sorted(scored, key=lambda x: x[0]) if z < 0 and b >= 2][:limit]
    return out


def extract_shared_urls(
    event: str,
    shares_ev: pd.DataFrame,
    threads: pd.DataFrame,
    comments: pd.DataFrame,
    paired_df: pd.DataFrame | None,
    art_map: dict,
):
    left = shares_ev[shares_ev.community == L]
    right = shares_ev[shares_ev.community == C]
    shared_keys = sorted((set(left.url_key) & set(right.url_key)) - {""})
    items = []
    for uk in shared_keys:
        ls = left[left.url_key == uk]
        cs = right[right.url_key == uk]
        lt = threads[(threads.event == event) & (threads.article_id.isin(ls.article_id))]
        ct = threads[(threads.event == event) & (threads.article_id.isin(cs.article_id))]

        source = "main_sample"
        if paired_df is not None and not paired_df.empty:
            p_sub = paired_df[(paired_df.event == event) & (paired_df.url_key == uk)]
            if not p_sub.empty:
                lc = p_sub[p_sub.community == L]
                cc = p_sub[p_sub.community == C]
                source = "archive_paired"
            else:
                lc = comments[comments.thread.isin(lt.thread)] if len(lt) else comments.iloc[0:0]
                cc = comments[comments.thread.isin(ct.thread)] if len(ct) else comments.iloc[0:0]
        else:
            lc = comments[comments.thread.isin(lt.thread)] if len(lt) else comments.iloc[0:0]
            cc = comments[comments.thread.isin(ct.thread)] if len(ct) else comments.iloc[0:0]

        title = ""
        if paired_df is not None and not paired_df.empty:
            p_sub = paired_df[(paired_df.event == event) & (paired_df.url_key == uk)]
            if not p_sub.empty:
                c_titles = p_sub[p_sub.community == C]["thread_title"].dropna()
                l_titles = p_sub[p_sub.community == L]["thread_title"].dropna()
                title = str(c_titles.iloc[0] if len(c_titles) and str(c_titles.iloc[0]).strip() else (l_titles.iloc[0] if len(l_titles) else ""))
        if not title:
            if len(ct):
                title = str(ct.title.iloc[0])
            elif len(lt):
                title = str(lt.title.iloc[0])
            else:
                aid = str(ls.article_id.iloc[0])
                raw_txt = re.sub(r"\s+", " ", str(art_map.get(aid, ""))).strip()
                title = raw_txt[:120] + ("…" if len(raw_txt) > 120 else "")

        has_paired = bool(len(lc) > 0 and len(cc) > 0)
        sample_comments = {}
        sentiment_cmp = {}
        top_words = {}
        if has_paired:
            for side, df_c in [(L, lc), (C, cc)]:
                chosen = df_c.assign(d=(df_c.text.str.len() - 120).abs()).sort_values(["d", "comment"]).head(3)
                sample_comments[side] = [
                    {
                        "date": str(r.date),
                        "text": re.sub(r"\s+", " ", str(r.text)).strip()[:240],
                        "sentiment_class": str(r.sentiment_class),
                        "roberta_class": str(getattr(r, "roberta_class", "") or ""),
                    }
                    for r in chosen.itertuples()
                ]
                sentiment_cmp[side] = {
                    "vader": _sentiment_summary(df_c, "sentiment_class"),
                    "roberta": _sentiment_summary(df_c, "roberta_class"),
                }
            top_words = _top_tokens(lc, cc, limit=5)

        items.append({
            "url_key": uk,
            "domain": str(ls.domain.iloc[0]),
            "topic": int(ls.topic.iloc[0]),
            "l_shares": int(len(ls)),
            "c_shares": int(len(cs)),
            "l_comments": int(len(lc)),
            "c_comments": int(len(cc)),
            "source": source,
            "title": title,
            "has_paired_comments": has_paired,
            "sentiment": sentiment_cmp,
            "top_words": top_words,
            "sample_comments": sample_comments,
        })
    items.sort(
        key=lambda x: (
            -int(x["has_paired_comments"]),
            -(x["l_comments"] + x["c_comments"]),
            -(x["l_shares"] + x["c_shares"]),
            x["domain"],
            x["url_key"],
        )
    )
    return items


def build_paired_summary(stats: dict, shared_urls: list[dict]) -> dict:
    l_exact_shares = sum(x["l_shares"] for x in shared_urls)
    c_exact_shares = sum(x["c_shares"] for x in shared_urls)
    l_dom_pct = round(100.0 * stats["liberal_shared_posts"] / max(1, stats["liberal_shares"]), 1)
    c_dom_pct = round(100.0 * stats["conservative_shared_posts"] / max(1, stats["conservative_shares"]), 1)
    l_url_pct = round(100.0 * l_exact_shares / max(1, stats["liberal_shares"]), 1)
    c_url_pct = round(100.0 * c_exact_shares / max(1, stats["conservative_shares"]), 1)

    paired = [x for x in shared_urls if x["has_paired_comments"]]
    summary = {
        "same_outlet_vs_same_article": {
            "liberal_shared_domain_pct": l_dom_pct,
            "liberal_exact_url_pct": l_url_pct,
            "liberal_same_outlet_diff_article_pct": round(l_dom_pct - l_url_pct, 1),
            "conservative_shared_domain_pct": c_dom_pct,
            "conservative_exact_url_pct": c_url_pct,
            "conservative_same_outlet_diff_article_pct": round(c_dom_pct - c_url_pct, 1),
            "liberal_exact_url_shares": int(l_exact_shares),
            "conservative_exact_url_shares": int(c_exact_shares),
        },
        "paired_articles": len(paired),
        "comment_weighted": None,
        "article_equal_weighted": None,
        "excluding_largest_article": None,
    }
    if paired:
        summary["comment_weighted"] = {
            side: {m: _weighted_paired_sentiment(paired, side, m) for m in ("vader", "roberta")}
            for side in (L, C)
        }
        summary["article_equal_weighted"] = {
            side: {m: _macro_article_sentiment(paired, side, m) for m in ("vader", "roberta")}
            for side in (L, C)
        }
        largest = paired[0]  # sorted descending by total comments
        rest = paired[1:]
        tot_all = sum(x["l_comments"] + x["c_comments"] for x in paired)
        largest_n = largest["l_comments"] + largest["c_comments"]
        summary["excluding_largest_article"] = {
            "excluded_domain": largest["domain"],
            "excluded_title": largest["title"][:120],
            "excluded_comments": largest_n,
            "excluded_share_pct": round(100.0 * largest_n / max(1, tot_all), 1),
            "remaining_articles": len(rest),
            "remaining_comments": sum(x["l_comments"] + x["c_comments"] for x in rest),
            "comment_weighted": {
                side: {m: _weighted_paired_sentiment(rest, side, m) for m in ("vader", "roberta")}
                for side in (L, C)
            } if rest else None,
            "article_equal_weighted": {
                side: {m: _macro_article_sentiment(rest, side, m) for m in ("vader", "roberta")}
                for side in (L, C)
            } if rest else None,
        }
    return summary


def main():
    shares = pd.read_parquet(P / "shares.parquet")
    threads = pd.read_parquet(P / "threads.parquet")
    comments = pd.read_parquet(P / "comments.parquet")
    paired_path = P / "paired_shared_comments.parquet"
    paired_df = pd.read_parquet(paired_path) if paired_path.exists() else None
    articles = pd.read_parquet(P / "articles_topics.parquet", columns=["article_id", "community", "date", "url_key", "domain", "text"])
    art_map = dict(zip(articles.article_id.astype(str), articles.text.astype(str)))

    payload = {"events": {}}
    for event in ("election", "capitol"):
        sev = shares[shares.event == event]
        stats = compute_media_stats(sev, repeats=3000)
        near_dup = detect_near_duplicates(articles, event, threshold=0.85)
        shared_urls = extract_shared_urls(event, sev, threads, comments, paired_df, art_map)
        stats["exact_shared_urls"] = len(shared_urls)
        stats["paired_comment_urls"] = sum(1 for x in shared_urls if x["has_paired_comments"])
        stats["paired_comments_total"] = sum(
            x["l_comments"] + x["c_comments"] for x in shared_urls if x["has_paired_comments"]
        )
        paired_summary = build_paired_summary(stats, shared_urls)
        payload["events"][event] = {
            "stats": stats,
            "near_duplicate_check": near_dup,
            "paired_summary": paired_summary,
            "shared_urls": shared_urls,
        }
        print(
            f"{event}: jac={stats['observed_jaccard']:.4f} "
            f"eq={stats['equal_count_jaccard_pct']['p50']:.4f} "
            f"day={stats['within_day_shuffle_jaccard_pct']['p50']:.4f} "
            f"day_topic={stats['within_day_topic_shuffle_jaccard_pct']['p50']:.4f} "
            f"near_dup={near_dup['pair_count']} "
            f"paired={stats['paired_comment_urls']} ({stats['paired_comments_total']} comments)"
        )
        if paired_summary["excluding_largest_article"]:
            ex = paired_summary["excluding_largest_article"]
            print(f"  ex-largest: {ex['excluded_domain']} ({ex['excluded_comments']}/{ex['excluded_share_pct']}%) -> rem {ex['remaining_articles']} arts / {ex['remaining_comments']} comments")

    out_path = P / "media_robustness.json"
    out_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"Saved {out_path.name} ({out_path.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
