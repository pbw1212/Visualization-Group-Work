"""Extract paired comments for all exact shared news URLs across both communities.

Matches every shared canonical url_key in shares.parquet against the HF archive cache
(event_submissions.parquet + event_comments.parquet), anonymizes IDs consistently,
scores comments with VADER and Twitter-RoBERTa (MPS), and writes paired_shared_comments.parquet.
"""
import argparse
from datetime import datetime
import hashlib
import html
from pathlib import Path
import sys
import time

import pandas as pd
import torch
from transformers import AutoModelForSequenceClassification, AutoTokenizer
from vaderSentiment.vaderSentiment import SentimentIntensityAnalyzer

from acquire_archive import EVENTS, EASTERN, RAW, ROOT
from build_dataset import clean_body, opaque
from compare_sentiment_models import MODEL_NAME, predict_all
from history import valid_comment
from prepare_articles import canonical_url

P = ROOT / "处理后数据"

sys.path.insert(0, str(ROOT.parent / "03_可视分析系统"))
from analytics import extract_bigrams, extract_unigrams  # noqa: E402


def match_submission(art_row, subs_by_sub: dict[str, pd.DataFrame]):
    sub_key = str(art_row.community).lower()
    df_s = subs_by_sub.get(sub_key)
    if df_s is None or df_s.empty:
        return None
    ts = int(art_row.created_utc)
    cand = df_s[(df_s["created_utc"] >= ts - 60) & (df_s["created_utc"] <= ts + 60)]
    if cand.empty:
        return None
    hits = cand[cand["url_key"] == art_row.url_key]
    if hits.empty:
        return None
    exact = hits[hits["created_utc"] == ts]
    choices = exact if len(exact) else hits
    if len(choices) != 1:
        # Prefer closest timestamp if multiple exact URL posts occur within 60s
        choices = choices.assign(dt=(choices["created_utc"] - ts).abs()).sort_values(["dt", "num_comments"], ascending=[True, False])
    return choices.iloc[0]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--cache-dir", type=Path, default=RAW / "hf_archive_cache")
    args = parser.parse_args()

    t0 = time.time()
    shares = pd.read_parquet(P / "shares.parquet")
    articles = pd.read_parquet(P / "articles_topics.parquet")
    art_map = articles.set_index("article_id")

    subs = pd.read_parquet(args.cache_dir / "event_submissions.parquet")
    subs["url_key"] = subs["url"].map(lambda u: canonical_url(html.unescape(str(u or ""))))
    subs["sub_lower"] = subs["subreddit"].astype(str).str.lower()
    subs_by_sub = {k: g for k, g in subs.groupby("sub_lower")}

    comments_raw = pd.read_parquet(args.cache_dir / "event_comments.parquet")
    comments_raw["post_id"] = comments_raw["link_id"].astype(str).str.replace(r"^t3_", "", regex=True)
    comments_by_post = {k: g for k, g in comments_raw.groupby("post_id")}

    # Check existing main-corpus comments so we reuse exact VADER/RoBERTa scores and opaque IDs
    main_comments = pd.read_parquet(P / "comments.parquet")
    main_threads = pd.read_parquet(P / "threads.parquet")
    main_t_by_art = dict(zip(main_threads["article_id"], main_threads["thread"]))
    main_c_map = main_comments.set_index(["event", "comment"]).to_dict("index")

    vader = SentimentIntensityAnalyzer()
    records = []
    meta_rows = []
    seen_key = set()

    for event, ev_day in EVENTS.items():
        sev = shares[shares.event == event]
        l_urls = set(sev[sev.community == "Liberal"]["url_key"]) - {""}
        c_urls = set(sev[sev.community == "Conservative"]["url_key"]) - {""}
        shared_urls = sorted(l_urls & c_urls)
        print(f"[{event}] shared url_keys: {len(shared_urls)}", flush=True)
        for uk in shared_urls:
            sub_shares = sev[sev.url_key == uk]
            for srow in sub_shares.itertuples():
                aid = str(srow.article_id)
                if aid not in art_map.index:
                    continue
                arow = art_map.loc[aid]
                matched = match_submission(arow, subs_by_sub)
                if matched is None:
                    meta_rows.append(
                        {"event": event, "url_key": uk, "community": srow.community,
                         "article_id": aid, "matched": False, "title": "", "n_comments": 0}
                    )
                    continue
                post_id = str(matched["id"])
                tid = opaque(event, post_id, "T-")
                c_df = comments_by_post.get(post_id)
                n_valid = 0
                if c_df is not None and not c_df.empty:
                    for crow in c_df.itertuples():
                        raw_dict = {"body": crow.body, "author": crow.author}
                        if not valid_comment(raw_dict):
                            continue
                        ts = int(crow.created_utc or 0)
                        if not ts:
                            continue
                        day = datetime.fromtimestamp(ts, EASTERN).date()
                        offset = (day - ev_day).days
                        if not -7 <= offset <= 7:
                            continue
                        body = clean_body(str(crow.body))
                        if len(body) < 2:
                            continue
                        cid = opaque(event, str(crow.id), "C-")
                        key = (event, uk, srow.community, cid)
                        if key in seen_key:
                            continue
                        seen_key.add(key)
                        n_valid += 1
                        # Reuse existing anonymous author/scores if already in main corpus
                        if (event, cid) in main_c_map:
                            mc = main_c_map[(event, cid)]
                            records.append({
                                "event": event,
                                "url_key": uk,
                                "domain": str(srow.domain),
                                "topic": int(srow.topic),
                                "community": str(srow.community),
                                "article_id": aid,
                                "thread": str(mc["thread"]),
                                "thread_title": str(matched["title"] or ""),
                                "comment": cid,
                                "author": str(mc["author"]),
                                "date": str(mc["date"]),
                                "offset": int(mc["offset"]),
                                "text": str(mc["text"]),
                                "tokens": list(mc["tokens"]),
                                "bigrams": list(mc["bigrams"]) if "bigrams" in mc else extract_bigrams(str(mc["text"])),
                                "sentiment": float(mc["sentiment"]),
                                "sentiment_class": str(mc["sentiment_class"]),
                                "roberta_class": str(mc["roberta_class"]),
                                "roberta_score": float(mc["roberta_score"]),
                                "in_main_sample": True,
                            })
                        else:
                            score = vader.polarity_scores(body)["compound"]
                            scls = "negative" if score <= -0.05 else "positive" if score >= 0.05 else "neutral"
                            # Deterministic opaque author pseudonym (separate namespace, no PII)
                            anon_u = "P-" + hashlib.sha256(
                                f"paired:{event}:{str(crow.author).casefold()}".encode()
                            ).hexdigest()[:10]
                            records.append({
                                "event": event,
                                "url_key": uk,
                                "domain": str(srow.domain),
                                "topic": int(srow.topic),
                                "community": str(srow.community),
                                "article_id": aid,
                                "thread": tid,
                                "thread_title": str(matched["title"] or ""),
                                "comment": cid,
                                "author": anon_u,
                                "date": str(day),
                                "offset": int(offset),
                                "text": body,
                                "tokens": extract_unigrams(body),
                                "bigrams": extract_bigrams(body),
                                "sentiment": float(score),
                                "sentiment_class": scls,
                                "roberta_class": "",
                                "roberta_score": 0.0,
                                "in_main_sample": False,
                            })
                meta_rows.append(
                    {"event": event, "url_key": uk, "community": srow.community,
                     "article_id": aid, "matched": True, "title": str(matched["title"] or ""), "n_comments": n_valid}
                )

    out_df = pd.DataFrame(records)
    # Run Twitter-RoBERTa on newly fetched paired comments only
    need_idx = out_df.index[~out_df["in_main_sample"]].tolist() if len(out_df) else []
    if need_idx:
        device = torch.device("mps" if torch.backends.mps.is_available() else "cpu")
        print(f"Running {MODEL_NAME} on {len(need_idx)} new paired comments ({device})...", flush=True)
        tokenizer = AutoTokenizer.from_pretrained(MODEL_NAME)
        model = AutoModelForSequenceClassification.from_pretrained(MODEL_NAME).to(device)
        preds, scores = predict_all(
            out_df.loc[need_idx, "text"].tolist(), tokenizer, model, device, batch_size=64
        )
        out_df.loc[need_idx, "roberta_class"] = preds
        out_df.loc[need_idx, "roberta_score"] = scores

    out_path = P / "paired_shared_comments.parquet"
    out_df.to_parquet(out_path, index=False)
    print(f"Saved {len(out_df)} paired comments -> {out_path} in {time.time() - t0:.1f}s", flush=True)

    meta_df = pd.DataFrame(meta_rows)
    for ev in EVENTS:
        sub = meta_df[meta_df.event == ev]
        paired = 0
        for uk, g in sub.groupby("url_key"):
            lc = g[g.community == "Liberal"]["n_comments"].sum()
            cc = g[g.community == "Conservative"]["n_comments"].sum()
            if lc > 0 and cc > 0:
                paired += 1
        print(f"  [{ev}] total_shared_urls={sub.url_key.nunique()}, matched_both_comments={paired}", flush=True)
        summary = (
            sub.groupby(["url_key", "community"])[["matched", "n_comments"]]
            .agg({"matched": "max", "n_comments": "sum"})
            .unstack(fill_value=0)
        )
        print(summary.to_string(), flush=True)


if __name__ == "__main__":
    main()
