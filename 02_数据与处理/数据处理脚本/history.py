"""Retrieve pre-event participation counts for a reproducible reply subsample.

The endpoint provides archived comment counts by subreddit, not body validity.
Only counts for the two study communities are stored under local HMAC IDs.
"""
import argparse
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import timedelta
import hashlib
import hmac
import os
import re
import time

from acquire_archive import RAW, EVENTS, seconds, save, read, query

KEYFILE = RAW / "local_hmac.key"


def secret():
    if not KEYFILE.exists():
        try:
            with KEYFILE.open("xb") as file:
                file.write(os.urandom(32))
        except FileExistsError:
            pass
    return KEYFILE.read_bytes()


def pseudonym(event, username):
    return hmac.new(secret(), (event + ":" + username.casefold()).encode(), hashlib.sha256).hexdigest()[:16]


def valid_comment(row):
    body = (row.get("body") or "").strip()
    author = (row.get("author") or "").strip().casefold()
    return (author not in {"", "[deleted]", "[removed]", "automoderator"}
            and not author.endswith("bot") and body not in {"", "[removed]", "[deleted]"})


def edge_probability(community):
    return 1.0 if community.lower() == "liberal" else .24


def selected_edge(event, community, comment_id):
    value = int(hashlib.sha256(f"42:reply:{event}:{comment_id}".encode()).hexdigest()[:12], 16)
    return value / (16 ** 12) < edge_probability(community)


def threads():
    path = RAW / "primary_sample.json"
    if not path.exists():
        return
    for row in read(path):
        match_path = RAW / "新闻帖匹配" / (row["article_id"] + ".json")
        if not match_path.exists():
            continue
        match = read(match_path)
        if match["status"] != "matched":
            continue
        post_id = match["post"]["id"]
        path = RAW / "帖子评论树" / (post_id + ".json")
        if path.exists():
            yield row, match, read(path)


def candidate_edges():
    for row, match, comments in threads():
        event, community = row["event"], row["community"]
        start = seconds(EVENTS[event] - timedelta(days=7))
        stop = seconds(EVENTS[event] + timedelta(days=8))
        by_id = {c["id"]: c for c in comments if valid_comment(c)}
        for child in by_id.values():
            parent_key = str(child.get("parent_id") or "")
            if not parent_key.startswith("t1_"):
                continue
            parent = by_id.get(parent_key[3:])
            if not parent or child["author"].casefold() == parent["author"].casefold():
                continue
            if child["link_id"] != parent["link_id"] or not start <= child["created_utc"] < stop:
                continue
            if parent["created_utc"] > child["created_utc"]:
                continue
            yield row, match, child, parent


def history_path(event, author):
    return RAW / "用户历史记录" / f"{event}_{pseudonym(event, author)}.json"


def fetch(job):
    event, author = job
    path = history_path(event, author)
    if path.exists():
        return event, "cached"
    start = EVENTS[event] - timedelta(days=7)
    counts = {"liberal": 0, "conservative": 0}
    low, high = seconds(start - timedelta(days=60)) - 1, seconds(start)
    try:
        rows = query("/users/interactions/subreddits", {"author": author,
                     "after": low, "before": high, "weight_posts": 0, "weight_comments": 1, "limit": ""}, attempts=2)
        for row in rows:
            key = str(row.get("subreddit", "")).lower()
            if key in counts:
                counts[key] = int(row["count"])
    except RuntimeError:
        # The combined aggregation can time out for exceptionally active users.
        # Recover only the two specified subreddits with paginated comments.
        for community in counts:
            cursor = low
            ids = set()
            while cursor < high:
                data = query("/comments/search", {"author": author, "subreddit": community,
                             "after": cursor, "before": high, "limit": "auto", "sort": "asc",
                             "fields": "id,created_utc"})
                if not data:
                    break
                ids.update(row["id"] for row in data if low < row["created_utc"] < high)
                last = max(row["created_utc"] for row in data)
                if last <= cursor:
                    raise RuntimeError("History fallback pagination did not advance")
                if len(data) >= 100:
                    ties = query("/comments/search", {"author": author, "subreddit": community,
                                 "after": last - 1, "before": last + 1,
                                 "limit": 100, "fields": "id,created_utc"})
                    ids.update(row["id"] for row in ties if low < row["created_utc"] < high)
                cursor = last
                if len(data) < 100:
                    break
            counts[community] = len(ids)
    save(path, counts)
    return event, "queried"


def label(event, author, threshold=.8):
    path = history_path(event, author)
    if not path.exists():
        return "unfetched", 0, 0
    counts = read(path)
    l, c = counts["liberal"], counts["conservative"]
    if l + c < 5:
        return "insufficient", l, c
    if l / (l + c) >= threshold:
        return "Liberal", l, c
    if c / (l + c) >= threshold:
        return "Conservative", l, c
    return "mixed", l, c


def run(watch, workers):
    secret()
    while True:
        jobs = {}
        count = 0
        for row, _, child, parent in candidate_edges():
            event, community = row["event"], row["community"]
            if not selected_edge(event, community, child["id"]):
                continue
            count += 1
            for author in (child["author"], parent["author"]):
                path = history_path(event, author)
                if not path.exists():
                    jobs[(event, author.casefold())] = (event, author)
        print("edges selected", count, "missing histories", len(jobs), flush=True)
        if jobs:
            failures, complete = 0, 0
            with ThreadPoolExecutor(max_workers=workers) as pool:
                futures = [pool.submit(fetch, j) for j in jobs.values()]
                for future in as_completed(futures):
                    try:
                        future.result()
                        complete += 1
                    except Exception:
                        failures += 1
                    if (complete + failures) % 25 == 0:
                        print("history", complete, "successful", failures, "failed", flush=True)
            print("batch", complete, failures, flush=True)
        if not watch:
            break
        time.sleep(15)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--watch", action="store_true")
    parser.add_argument("--workers", type=int, default=3)
    args = parser.parse_args()
    run(args.watch, args.workers)
