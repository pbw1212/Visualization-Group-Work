"""Acquire and cache the Arctic Shift post frame and complete sampled trees.

All times are UTC seconds. Local dates are Eastern Time. We do not request
personal profiles, and only retain history counts for anonymous analysis.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import date, datetime, timedelta
import hashlib
import json
from pathlib import Path
import random
import time
from zoneinfo import ZoneInfo

import requests

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / "原始数据与档案"
BASE = "https://arctic-shift.photon-reddit.com/api"
EASTERN = ZoneInfo("America/New_York")
EVENTS = {"election": date(2020, 11, 3), "capitol": date(2021, 1, 6)}
COMMUNITIES = ["Liberal", "Conservative"]
POST_FIELDS = "id,url,created_utc,title,num_comments,subreddit"


def seconds(day):
    return int(datetime.combine(day, datetime.min.time(), EASTERN).timestamp())


def save(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(".tmp")
    temporary.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    temporary.replace(path)


def read(path):
    return json.loads(path.read_text(encoding="utf-8"))


def query(endpoint, params, attempts=7):
    for attempt in range(attempts):
        try:
            response = requests.get(BASE + endpoint, params=params, timeout=(12, 25))
            if response.status_code == 429:
                time.sleep(min(120, int(response.headers.get("X-RateLimit-Reset", 25)) + 1))
                continue
            response.raise_for_status()
            payload = response.json()
            if payload.get("data") is None:
                raise ValueError(payload.get("error", "missing data"))
            return payload["data"]
        except (requests.RequestException, ValueError) as error:
            if attempt == attempts - 1:
                raise RuntimeError(f"{endpoint}: {error}") from error
            time.sleep(min(20, 1.5 ** (attempt + 1)))
    raise RuntimeError(f"{endpoint}: rate limit")


def post_day(job):
    event, community, offset = job
    path = RAW / "历史帖子索引" / f"{event}_{community}_{offset:+03}.json"
    if path.exists():
        return path, len(read(path))
    day = EVENTS[event] + timedelta(days=offset)
    start, stop = seconds(day), seconds(day + timedelta(days=1))
    cursor = start - 1
    posts = {}
    while cursor < stop:
        result = query("/posts/search", {"subreddit": community, "after": cursor,
                       "before": stop, "limit": "auto", "sort": "asc", "fields": POST_FIELDS})
        if not result:
            break
        for row in result:
            if start <= row["created_utc"] < stop:
                posts[row["id"]] = row
        last = max(row["created_utc"] for row in result)
        if last <= cursor:
            raise RuntimeError("Pagination did not advance")
        # Fetch a boundary second independently to preserve ties.
        if len(result) >= 100:
            tie = query("/posts/search", {"subreddit": community, "after": last - 1,
                        "before": last + 1, "limit": 100, "fields": POST_FIELDS})
            for row in tie:
                if start <= row["created_utc"] < stop:
                    posts[row["id"]] = row
        cursor = last
        if len(result) < 100:
            break
    save(path, list(posts.values()))
    return path, len(posts)


def flatten_tree(node, result):
    if isinstance(node, list):
        for child in node:
            flatten_tree(child, result)
    elif isinstance(node, dict):
        if node.get("kind") == "more":
            raise ValueError("Truncated tree")
        if "id" in node and "body" in node:
            result[node["id"]] = {key: node.get(key) for key in (
                "id", "author", "body", "link_id", "parent_id", "created_utc", "subreddit")}
        for key in ("data", "replies", "children"):
            if key in node:
                flatten_tree(node[key], result)


def tree(post_id):
    path = RAW / "帖子评论树" / (post_id + ".json")
    if path.exists():
        return path, len(read(path))
    response = query("/comments/tree", {"link_id": "t3_" + post_id, "limit": 9999,
                     "start_breadth": 100, "start_depth": 100})
    comments = {}
    try:
        flatten_tree(response, comments)
    except ValueError:
        # Large branches can be collapsed even with a generous tree limit.
        # Paginate the full flat thread to recover them.
        cursor = 0
        while True:
            rows = query("/comments/search", {"link_id": "t3_" + post_id, "after": cursor,
                         "limit": "auto", "sort": "asc",
                         "fields": "id,author,body,link_id,parent_id,created_utc,subreddit"})
            if not rows:
                break
            for row in rows:
                comments[row["id"]] = row
            last = max(row["created_utc"] for row in rows)
            if last <= cursor:
                raise RuntimeError("Comment pagination did not advance")
            cursor = last
            if len(rows) < 100:
                break
    save(path, list(comments.values()))
    return path, len(comments)


def run_jobs(method, jobs, workers=2):
    errors = []
    with ThreadPoolExecutor(max_workers=workers) as pool:
        futures = {pool.submit(method, job): job for job in jobs}
        for job in as_completed(futures):
            try:
                print(*job.result(), flush=True)
            except Exception as error:
                errors.append(str(futures[job]))
                print("FAILED", futures[job], str(error), flush=True)
    return errors


def load_frame():
    result = []
    for event in EVENTS:
        for community in COMMUNITIES:
            for offset in range(-7, 8):
                path = RAW / "历史帖子索引" / f"{event}_{community}_{offset:+03}.json"
                if not path.exists():
                    continue
                for row in read(path):
                    result.append({**row, "event": event, "offset": offset})
    return result


def sample_frame(frame, per_stratum):
    # Randomly sample posts with archived comment_count > 0. Inclusion
    # probabilities are retained independently of comment volume.
    selection = []
    for event in EVENTS:
        for community in COMMUNITIES:
            for offset in range(-7, 8):
                rows = sorted([r for r in frame if r["event"] == event
                              and r["subreddit"].lower() == community.lower()
                              and r["offset"] == offset and (r.get("num_comments") or 0) > 0],
                              key=lambda r: r["id"])
                rng = random.Random(f"42:{event}:{community}:{offset}")
                count = min(per_stratum, len(rows))
                if count:
                    for row in rng.sample(rows, count):
                        selection.append({**row, "frame_n": len(rows),
                                          "stratum_n": count, "probability": count / len(rows)})
    save(RAW / "sample.json", selection)
    return selection


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("stage", choices=["posts", "trees"])
    parser.add_argument("--per-stratum", type=int, default=8)
    args = parser.parse_args()
    if args.stage == "posts":
        # Prioritize the event-aligned pilot days, then fill the complete windows.
        offsets = [-1, 0, 1] + [n for n in range(-7, 8) if n not in (-1, 0, 1)]
        jobs = [(e, c, o) for o in offsets for e in EVENTS for c in COMMUNITIES]
        failures = run_jobs(post_day, jobs)
    else:
        frame = load_frame()
        selection = sample_frame(frame, args.per_stratum)
        failures = run_jobs(tree, [r["id"] for r in selection])
    print("failed jobs:", failures, flush=True)
