"""Select a reproducible probability sample of the primary news-share corpus.

Complete archived comment threads are fetched for each selected, matched share.
The primary frame is the news-share database, with no engagement-based ranking.
"""
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import timedelta
from pathlib import Path
import argparse
import json
import random
import pandas as pd

from acquire_archive import RAW, ROOT, EVENTS, COMMUNITIES, POST_FIELDS, query, tree, save, read
from prepare_articles import canonical_url


def make_sample(n):
    articles = pd.read_parquet(ROOT / "处理后数据/articles.parquet")
    articles = articles.drop_duplicates(["community", "created_utc", "url_key"])
    selected = []
    for offset in [-1, 0, 1] + [d for d in range(-7, 8) if d not in (-1, 0, 1)]:
        for event, day in EVENTS.items():
            for community in COMMUNITIES:
                local_date = str(day + timedelta(days=offset))
                frame = articles[(articles.community == community) & (articles.date == local_date)
                                 & (articles.url_key != "") & (articles.num_comments > 0)]
                frame = frame.sort_values("article_id")
                # The smaller community has only 134 eligible shares across
                # both windows. Census it to improve cross-reply coverage.
                count = len(frame) if community == "Liberal" else min(n, len(frame))
                rng = random.Random(f"42:primary:{event}:{community}:{offset}")
                for idx in rng.sample(list(frame.index), count):
                    r = frame.loc[idx]
                    selected.append({"article_id": r.article_id, "event": event, "offset": offset,
                                     "community": community, "date": local_date, "created_utc": int(r.created_utc),
                                     "url": r.url, "url_key": r.url_key, "frame_n": len(frame),
                                     "stratum_n": count, "probability": count / len(frame)})
    save(RAW / "primary_sample.json", selected)
    return selected


def match(row):
    aid = row["article_id"]
    cache = RAW / "新闻帖匹配" / (aid + ".json")
    if cache.exists():
        record = read(cache)
    else:
        timestamp = row["created_utc"]
        path = RAW / "历史帖子索引" / f'{row["event"]}_{row["community"]}_{row["offset"]:+03}.json'
        # A previously complete daily post frame can eliminate an API call.
        rows = read(path) if path.exists() else query("/posts/search", {
            "subreddit": row["community"], "after": timestamp - 61,
            "before": timestamp + 61, "limit": 100, "fields": POST_FIELDS})
        candidates = [p for p in rows if canonical_url(p.get("url")) == row["url_key"]
                      and abs(p["created_utc"] - timestamp) <= 60]
        exact = [p for p in candidates if p["created_utc"] == timestamp]
        choices = exact or candidates
        record = {"article_id": aid, "status": "ambiguous" if len(choices) > 1 else "not_found"}
        if len(choices) == 1:
            record.update({"status": "matched", "post": choices[0],
                           "time_delta": choices[0]["created_utc"] - timestamp,
                           "match_method": "exact" if exact else "within_60s"})
        save(cache, record)
    if record["status"] == "matched":
        path, count = tree(record["post"]["id"])
        return aid, record["status"], count
    return aid, record["status"], 0


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--per-day", type=int, default=6)
    parser.add_argument("--workers", type=int, default=3)
    args = parser.parse_args()
    selected = make_sample(args.per_day)
    print("sample selected", len(selected), flush=True)
    errors = []
    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        jobs = {pool.submit(match, row): row["article_id"] for row in selected}
        for job in as_completed(jobs):
            try:
                print(*job.result(), flush=True)
            except Exception as error:
                errors.append(jobs[job])
                print("FAILED", jobs[job], str(error), flush=True)
    print("Failed article jobs", errors, flush=True)


if __name__ == "__main__":
    main()
