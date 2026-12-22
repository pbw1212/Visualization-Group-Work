"""Independent calculations for the written analysis, sentiment audit, and regression checks."""
from collections import Counter
import json
from pathlib import Path
import numpy as np
import pandas as pd

P = Path(__file__).resolve().parents[1] / "处理后数据"
shares = pd.read_parquet(P / "shares.parquet")
comments = pd.read_parquet(P / "comments.parquet")
replies = pd.read_parquet(P / "replies.parquet")
threads = pd.read_parquet(P / "threads.parquet")
names = {t["id"]: t["name"] for t in json.loads((P / "topics.json").read_text(encoding="utf-8"))}
assert not comments.duplicated(["event", "comment"]).any()
assert not replies.duplicated(["event", "comment"]).any()
assert set(replies.comment) <= set(comments.comment)
assert (shares.offset.abs() <= 7).all() and (comments.offset.abs() <= 7).all()
assert set(shares.topic) <= set(names)
assert all(replies.source != replies.target)


def classify(data, threshold=.8):
    data = data[data.selected & ~data.source_group.isin(["unsampled", "unfetched"])
                & ~data.target_group.isin(["unsampled", "unfetched"])].copy()
    for side in ("source", "target"):
        total = data[side + "_l"] + data[side + "_c"]
        share = data[side + "_l"] / total.replace(0, np.nan)
        data[side + "_label"] = np.select(
            [(total >= 5) & (share >= threshold), (total >= 5) & (share <= 1 - threshold + 1e-12)],
            ["Liberal", "Conservative"], default="unknown")
    data = data[(data.source_label != "unknown") & (data.target_label != "unknown")].copy()
    data["cross"] = data.source_label != data.target_label
    return data


print("Data counts:", len(shares), len(comments), len(replies), len(threads))
raw = []
for (event, community), g in shares.groupby(["event", "community"]):
    c = comments[(comments.event == event) & (comments.community == community)]
    print("\n", event, community)
    for phase in ("pre", "day", "post"):
        gp, cp = g[g.phase == phase], c[c.phase == phase]
        days = 1 if phase == "day" else 7
        row = {"event": event, "community": community, "phase": phase,
               "shares": len(gp), "comments": len(cp), "authors": int(cp.author.nunique()),
               "daily_shares": len(gp) / days, "daily_comments": len(cp) / days,
               "daily_authors": cp.groupby("offset").author.nunique().sum() / days,
               "weighted_daily_comments": cp.weight.sum() / days}
        raw.append(row)
        print(phase, row)
    pre, post = g[g.phase == "pre"], g[g.phase == "post"]
    for topic in names:
        a, b = (pre.topic == topic).mean(), (post.topic == topic).mean()
        if abs(b - a) >= .035:
            print(names[topic], "share before/after", round(a * 100, 2), round(b * 100, 2),
                  "pp", round((b - a) * 100, 2))
activity = pd.DataFrame(raw)
activity.to_csv(P / "activity_audit.csv", index=False, encoding="utf-8-sig")

print("\nQ1 by event and topic; only pairs with >=20 comments in each group")
for event in shares.event.unique():
    for topic in names:
        sub = comments[(comments.event == event) & (comments.topic == topic)]
        groups = [sub[sub.community == s] for s in ("Liberal", "Conservative")]
        if min(map(len, groups)) < 20:
            continue
        counts = [Counter(w for ts in g.tokens for w in set(ts)) for g in groups]
        words = []
        for word in counts[0].keys() | counts[1].keys():
            a, b = [counts[i][word] for i in (0, 1)]
            if a + b < 20:
                continue
            n1, n2 = map(len, groups)
            z = (np.log((a + .5) / (n1 - a + .5)) - np.log((b + .5) / (n2 - b + .5))) / np.sqrt(
                1 / (a + .5) + 1 / (n1 - a + .5) + 1 / (b + .5) + 1 / (n2 - b + .5))
            words.append((round(float(z), 2), word, a, b, round(1000 * a / n1, 1), round(1000 * b / n2, 1)))
        words.sort(key=lambda r: -abs(r[0]))
        print(event, topic, names[topic], [(len(g), round(g.sentiment.mean(), 3),
              round((g.sentiment_class == "negative").mean() * 100, 1)) for g in groups], words[:6])

print("\nQ3-Q4")
for threshold in (.7, .8, .9):
    data = classify(replies, threshold)
    for (event, community), group in data.groupby(["event", "community"]):
        cross = group[group.cross]
        print(threshold, event, community, "C/D", len(cross), len(group),
              "weighted", round(cross.weight.sum(), 1), round(group.weight.sum(), 1))
        if threshold != .8:
            continue
        print(group.groupby("topic").cross.agg(["sum", "count"]).to_string())
        print("cross users", cross.groupby("source").size().sort_values(ascending=False).head(5).to_dict())
        print("cross topics", cross.topic.value_counts().to_dict())
        largest = group.thread.value_counts().idxmax()
        rest = group[group.thread != largest]
        print("largest", largest, "without it C/D", int(rest.cross.sum()), len(rest))
        pair = group.drop_duplicates(["thread", "source", "target"])
        print("unique directed pairs", int(pair.cross.sum()), len(pair))
    data[["event", "community", "topic", "offset", "thread", "source", "target", "source_label", "target_label", "cross", "weight"]].to_parquet(
        P / f"classified_{int(threshold * 100)}.parquet", index=False
    )

# Preserve existing review columns when regenerating the 360-row stratified blind review list.
FLAG_LABELS = {
    "missing_context": "缺语境",
    "sarcasm": "反讽",
    "missing_context; sarcasm": "缺语境+反讽",
}

review_path = P / "sentiment_review.csv"
existing = {}
if review_path.exists():
    prev = pd.read_csv(review_path, dtype=str).fillna("")
    for r in prev.itertuples():
        existing[r.comment] = {
            "human_class": getattr(r, "human_class", ""),
            "context_flag": getattr(r, "context_flag", ""),
            "note": getattr(r, "note", ""),
        }

# Round-robin sampling across threads per stratum (event x community x vader_class, 30 per stratum = 360)
rng = np.random.default_rng(42)
picked = []
for (_, _, _), g in comments.groupby(["event", "community", "sentiment_class"]):
    by_thread = {}
    for tid, tg in g.groupby("thread"):
        idx = tg.index.to_numpy().copy()
        rng.shuffle(idx)
        by_thread[tid] = list(idx)
    tids = list(by_thread.keys())
    rng.shuffle(tids)

    chosen_idx = []
    while len(chosen_idx) < 30:
        progressed = False
        for tid in tids:
            if by_thread[tid] and len(chosen_idx) < 30:
                chosen_idx.append(by_thread[tid].pop())
                progressed = True
        if not progressed:
            break

    sub = comments.loc[chosen_idx].copy()
    sub["stratum_N"] = len(g)
    sub["stratum_n"] = len(sub)
    sub["stratum_weight"] = len(g) / len(sub)
    picked.append(sub)

master = pd.concat(picked, ignore_index=True).sample(frac=1.0, random_state=42).reset_index(drop=True)
samples = []
for idx, r in enumerate(master.itertuples(), start=1):
    kept = existing.get(r.comment, {})
    flag = str(kept.get("context_flag", "")).strip()
    note = str(kept.get("note", "")).strip()
    if not note:
        note = FLAG_LABELS.get(flag, flag) if flag else ("常规语境" if kept.get("human_class", "").strip() else "")
    samples.append({
        "sample_id": f"S{idx:03d}",
        "event": r.event,
        "community": r.community,
        "thread": r.thread,
        "comment": r.comment,
        "text": r.text,
        "vader_score": r.sentiment,
        "vader_class": r.sentiment_class,
        "human_class": kept.get("human_class", ""),
        "context_flag": flag,
        "note": note,
        "stratum_N": int(r.stratum_N),
        "stratum_n": int(r.stratum_n),
        "stratum_weight": round(float(r.stratum_weight), 6),
    })

review_df = pd.DataFrame(samples)
review_df.to_csv(review_path, index=False, encoding="utf-8-sig")

# Emit sentiment_audit.json when all rows are reviewed.
reviewed = review_df[review_df.human_class.astype(str).str.strip() != ""]
if len(reviewed) == len(review_df) and len(review_df) > 0:
    total = len(reviewed)
    agree_all = int((reviewed.human_class == reviewed.vader_class).sum())
    clear_classes = ["negative", "neutral", "positive"]
    clear_df = reviewed[reviewed.human_class.isin(clear_classes)]
    agree_clear = int((clear_df.human_class == clear_df.vader_class).sum())

    by_vader = {}
    confusion = {}
    all_cols = ["negative", "neutral", "positive", "mixed", "uncertain"]
    for vc in clear_classes:
        sub = reviewed[reviewed.vader_class == vc]
        sub_clear = sub[sub.human_class.isin(clear_classes)]
        hit = int((sub.human_class == vc).sum())
        hit_c = int((sub_clear.human_class == vc).sum())
        by_vader[vc] = {
            "n": int(len(sub)),
            "agree": hit,
            "precision": round(hit / len(sub), 4) if len(sub) else None,
            "clear_n": int(len(sub_clear)),
            "clear_precision": round(hit_c / len(sub_clear), 4) if len(sub_clear) else None,
        }
        cnt = Counter(sub.human_class)
        confusion[vc] = {col: int(cnt[col]) for col in all_cols}

    err_types = Counter()
    for r in reviewed.itertuples():
        flag = str(r.context_flag).strip()
        if r.human_class == r.vader_class:
            err_types["一致"] += 1
        elif flag:
            err_types[FLAG_LABELS.get(flag, flag)] += 1
        else:
            err_types["常规语境分歧"] += 1

    showcase = []
    # Pick representative VADER positive -> human negative misclassifications (sarcasm & polarity mismatch)
    sarc_hits = reviewed[(reviewed.vader_class == "positive") & (reviewed.human_class == "negative") & (reviewed.context_flag.str.contains("sarcasm", na=False))]
    sarc_hits = sarc_hits.assign(d=(sarc_hits.text.str.len() - 120).abs()).sort_values(["d", "comment"])
    if not sarc_hits.empty:
        r = sarc_hits.iloc[0]
        showcase.append({
            "comment": str(r.comment),
            "case_type": "典型反讽误判",
            "community": str(r.community),
            "vader_score": float(r.vader_score),
            "vader_class": str(r.vader_class),
            "human_class": str(r.human_class),
            "note": str(r.note),
            "text": str(r.text),
        })
    plain_hits = reviewed[(reviewed.vader_class == "positive") & (reviewed.human_class == "negative") & (reviewed.context_flag == "")]
    plain_hits = plain_hits.assign(d=(plain_hits.text.str.len() - 120).abs()).sort_values(["d", "comment"])
    if not plain_hits.empty:
        r = plain_hits.iloc[0]
        showcase.append({
            "comment": str(r.comment),
            "case_type": "典型极性反转误判",
            "community": str(r.community),
            "vader_score": float(r.vader_score),
            "vader_class": str(r.vader_class),
            "human_class": str(r.human_class),
            "note": str(r.note),
            "text": str(r.text),
        })

    sentiment_audit = {
        "total": int(total),
        "reviewed": int(len(reviewed)),
        "exact_agreement": agree_all,
        "exact_agreement_rate": round(agree_all / total, 4),
        "clear_total": int(len(clear_df)),
        "clear_agreement": agree_clear,
        "clear_agreement_rate": round(agree_clear / len(clear_df), 4),
        "by_vader_class": by_vader,
        "confusion_matrix": confusion,
        "error_types": dict(err_types.most_common()),
        "showcase_cases": showcase,
    }
    (P / "sentiment_audit.json").write_text(
        json.dumps(sentiment_audit, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    print("\nSentiment audit summary:", json.dumps({
        k: sentiment_audit[k] for k in ("total", "exact_agreement", "exact_agreement_rate", "clear_agreement_rate", "error_types")
    }, ensure_ascii=False))
