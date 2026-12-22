"""Export media overlap robustness bounds and exact shared URL pairs."""
import json
from pathlib import Path
import re

import numpy as np
import pandas as pd

P = Path(__file__).resolve().parents[1] / "处理后数据"
L, C = "Liberal", "Conservative"


def compute_media_stats(shares_ev: pd.DataFrame, repeats: int = 3000):
    left = shares_ev[shares_ev.community == L]
    right = shares_ev[shares_ev.community == C]
    u = set(left.domain)
    v = set(right.domain)
    shared = u & v
    union = u | v
    obs_jaccard = len(shared) / len(union) if union else 0.0
    upper_bound = min(len(u), len(v)) / max(len(u), len(v)) if (u and v) else 0.0

    # Equal-count random subsample from the larger community (seed=42, mirrors reddit_checks.py)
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
    }


def extract_shared_urls(event: str, shares_ev: pd.DataFrame, threads: pd.DataFrame, comments: pd.DataFrame, art_map: dict):
    left = shares_ev[shares_ev.community == L]
    right = shares_ev[shares_ev.community == C]
    shared_keys = sorted((set(left.url_key) & set(right.url_key)) - {""})
    items = []
    for uk in shared_keys:
        ls = left[left.url_key == uk]
        cs = right[right.url_key == uk]
        lt = threads[(threads.event == event) & (threads.article_id.isin(ls.article_id))]
        ct = threads[(threads.event == event) & (threads.article_id.isin(cs.article_id))]
        lc = comments[comments.thread.isin(lt.thread)] if len(lt) else comments.iloc[0:0]
        cc = comments[comments.thread.isin(ct.thread)] if len(ct) else comments.iloc[0:0]

        if len(ct):
            title = str(ct.title.iloc[0])
        elif len(lt):
            title = str(lt.title.iloc[0])
        else:
            aid = str(ls.article_id.iloc[0])
            raw_txt = re.sub(r"\s+", " ", str(art_map.get(aid, ""))).strip()
            title = raw_txt[:120] + ("…" if len(raw_txt) > 120 else "")

        has_paired = bool(len(lt) > 0 and len(ct) > 0 and len(lc) > 0 and len(cc) > 0)
        sample_comments = {}
        if has_paired:
            for side, df_c in [(L, lc), (C, cc)]:
                chosen = df_c.assign(d=(df_c.text.str.len() - 120).abs()).sort_values(["d", "comment"]).head(3)
                sample_comments[side] = [
                    {
                        "date": str(r.date),
                        "text": re.sub(r"\s+", " ", str(r.text)).strip()[:260],
                        "sentiment_class": str(r.sentiment_class),
                    }
                    for r in chosen.itertuples()
                ]

        items.append({
            "url_key": uk,
            "domain": str(ls.domain.iloc[0]),
            "topic": int(ls.topic.iloc[0]),
            "l_shares": int(len(ls)),
            "c_shares": int(len(cs)),
            "l_comments": int(len(lc)),
            "c_comments": int(len(cc)),
            "title": title,
            "has_paired_comments": has_paired,
            "sample_comments": sample_comments,
        })
    items.sort(key=lambda x: (-int(x["has_paired_comments"]), -(x["l_comments"] + x["c_comments"]), -(x["l_shares"] + x["c_shares"]), x["domain"], x["url_key"]))
    return items


def main():
    shares = pd.read_parquet(P / "shares.parquet")
    threads = pd.read_parquet(P / "threads.parquet")
    comments = pd.read_parquet(P / "comments.parquet")
    articles = pd.read_parquet(P / "articles_topics.parquet", columns=["article_id", "text"])
    art_map = dict(zip(articles.article_id.astype(str), articles.text.astype(str)))

    payload = {"events": {}}
    for event in ("election", "capitol"):
        sev = shares[shares.event == event]
        stats = compute_media_stats(sev, repeats=3000)
        shared_urls = extract_shared_urls(event, sev, threads, comments, art_map)
        stats["exact_shared_urls"] = len(shared_urls)
        stats["paired_comment_urls"] = sum(1 for x in shared_urls if x["has_paired_comments"])
        payload["events"][event] = {
            "stats": stats,
            "shared_urls": shared_urls,
        }
        print(
            f"{event}: domains L={stats['liberal_domains']} C={stats['conservative_domains']} "
            f"shared={stats['shared_domains']} jaccard={stats['observed_jaccard']:.4f} "
            f"upper={stats['jaccard_upper_bound']:.4f} shared_urls={stats['exact_shared_urls']} "
            f"paired={stats['paired_comment_urls']}"
        )

    out_path = P / "media_robustness.json"
    out_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"Saved {out_path.name} ({out_path.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
