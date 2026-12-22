"""Extract event-window submissions, comments, and 60-day history counts from public HF mirrors.

Replaces live queries against Arctic Shift (upstream HTTP 500) and PullPush (timeouts) with:
- open-index/arctic (monthly Parquet shards; submissions 2020-08..2021-01 complete,
  comments 2020-08..2020-12 complete and 2021-01 through 2021-01-10 22:56 UTC)
- Binxk/pushshift-reddit (RC_2021-01.zst streamed via HTTP Range + zstandard to fill
  2021-01-10 22:56 UTC through 2021-01-14 06:00 UTC without saving the 20 GB raw file)

All intermediate files are stored under --cache-dir (kept outside Git when run as scratch).
"""
import argparse
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timedelta, timezone
import hashlib
import io
import json
import os
from pathlib import Path
import queue
import threading
import time

import duckdb
import pandas as pd
import pyarrow as pa
import pyarrow.parquet as pq
import requests
import zstandard as zstd

from acquire_archive import EVENTS, RAW, ROOT, seconds

HF_API_BASE = "https://huggingface.co/api/datasets"
ARCTIC_RESOLVE = "https://huggingface.co/datasets/open-index/arctic/resolve/main"
BINXK_RC_2021_01 = (
    "https://huggingface.co/datasets/Binxk/pushshift-reddit/resolve/main/"
    "original_dump/comments/RC_2021-01.zst"
)

P = ROOT / "处理后数据"

# Event window bounds in UTC seconds (with ±2h buffer around Eastern Time midnight boundaries)
EVENT_WINDOWS = {
    "election": (
        seconds(EVENTS["election"] - timedelta(days=7)) - 7200,
        seconds(EVENTS["election"] + timedelta(days=8)) + 7200,
    ),
    "capitol": (
        seconds(EVENTS["capitol"] - timedelta(days=7)) - 7200,
        seconds(EVENTS["capitol"] + timedelta(days=8)) + 7200,
    ),
}

# Exact 60-day pre-event participation windows matching history.py:
# low = seconds(start - 60d) - 1, high = seconds(start), strict inequality low < ts < high
HISTORY_WINDOWS = {
    ev: (
        seconds(day - timedelta(days=67)),
        seconds(day - timedelta(days=7)),
    )
    for ev, day in EVENTS.items()
}

# Cutoff after which open-index/arctic 2021/01 ends (2021-01-10 22:56:18 UTC)
JAN11_START_TS = 1610318000  # small overlap before 1610319378 for safe deduplication
JAN11_STOP_TS = EVENT_WINDOWS["capitol"][1]  # 2021-01-14 ~07:00 UTC


def make_session(no_proxy: bool) -> requests.Session:
    sess = requests.Session()
    sess.trust_env = not no_proxy
    sess.headers.update({"User-Agent": "vis-group-archive-extractor/1.0"})
    return sess


def list_shards(kind: str, ym: str, sess: requests.Session) -> list[str]:
    url = f"{HF_API_BASE}/open-index/arctic/tree/main/data/{kind}/{ym}"
    for attempt in range(5):
        try:
            r = sess.get(url, timeout=30)
            r.raise_for_status()
            files = sorted(x["path"] for x in r.json() if x.get("path", "").endswith(".parquet"))
            return files
        except Exception as exc:
            if attempt == 4:
                raise
            print(f"[retry list {kind}/{ym}] {exc}", flush=True)
            time.sleep(2 ** attempt)
    return []


def shard_bounds(path: str, cache_meta: dict, no_proxy: bool) -> tuple[int, int]:
    if path in cache_meta:
        return tuple(cache_meta[path])
    url = f"{ARCTIC_RESOLVE}/{path}"
    for attempt in range(5):
        con = duckdb.connect()
        try:
            con.execute("LOAD httpfs; SET enable_progress_bar=false; SET http_timeout=45;")
            if no_proxy:
                con.execute("SET http_proxy='';")
            mn, mx = con.execute(
                f"SELECT min(created_utc), max(created_utc) FROM read_parquet('{url}')"
            ).fetchone()
            con.close()
            cache_meta[path] = [int(mn), int(mx)]
            print(
                f"  [bound] {path}: {datetime.fromtimestamp(mn, timezone.utc).strftime('%Y-%m-%d %H:%M')}"
                f" .. {datetime.fromtimestamp(mx, timezone.utc).strftime('%Y-%m-%d %H:%M')}",
                flush=True,
            )
            return int(mn), int(mx)
        except Exception as exc:
            con.close()
            if attempt == 4:
                raise RuntimeError(f"Failed bounds {path}: {exc}") from exc
            time.sleep(1.5 * (attempt + 1))
    raise RuntimeError(f"Failed bounds {path}")


def select_shards_for_ranges(
    kind: str,
    months: list[str],
    ranges: list[tuple[int, int]],
    cache_dir: Path,
    no_proxy: bool,
) -> list[str]:
    """Use binary search per month to locate exact shards overlapping target timestamp ranges."""
    sess = make_session(no_proxy)
    meta_file = cache_dir / f"shard_bounds_{kind}.json"
    cache_meta = json.loads(meta_file.read_text(encoding="utf-8")) if meta_file.exists() else {}
    selected: list[str] = []

    for ym in months:
        files = list_shards(kind, ym, sess)
        if not files:
            continue
        # Fetch first and last shard bounds concurrently
        with ThreadPoolExecutor(max_workers=2) as pool:
            f0 = pool.submit(shard_bounds, files[0], cache_meta, no_proxy)
            f1 = pool.submit(shard_bounds, files[-1], cache_meta, no_proxy)
            first_lo, _ = f0.result()
            _, last_hi = f1.result()
        meta_file.parent.mkdir(parents=True, exist_ok=True)
        meta_file.write_text(json.dumps(cache_meta, indent=2), encoding="utf-8")
        for r_lo, r_hi in ranges:
            if r_hi <= first_lo or r_lo > last_hi:
                continue
            # If the entire month fits inside [r_lo, r_hi), take all shards directly.
            if first_lo >= r_lo and last_hi < r_hi:
                selected.extend(files)
                continue
            # Check bounds using binary search only when endpoint lies inside the month
            if r_lo <= first_lo:
                start_idx = 0
            else:
                lo, hi = 0, len(files) - 1
                start_idx = 0
                while lo <= hi:
                    mid = (lo + hi) // 2
                    _, m_hi = shard_bounds(files[mid], cache_meta, no_proxy)
                    if m_hi < r_lo:
                        lo = mid + 1
                    else:
                        start_idx = mid
                        hi = mid - 1
            if r_hi >= last_hi:
                end_idx = len(files) - 1
            else:
                lo, hi = start_idx, len(files) - 1
                end_idx = len(files) - 1
                while lo <= hi:
                    mid = (lo + hi) // 2
                    m_lo, _ = shard_bounds(files[mid], cache_meta, no_proxy)
                    if m_lo > r_hi:
                        hi = mid - 1
                    else:
                        end_idx = mid
                        lo = mid + 1
            # Pad ±1 shard to handle any minor cross-shard timestamp overlap
            s = max(0, start_idx - 1)
            e = min(len(files) - 1, end_idx + 1)
            selected.extend(files[s : e + 1])
        meta_file.write_text(json.dumps(cache_meta, indent=2), encoding="utf-8")

    meta_file.parent.mkdir(parents=True, exist_ok=True)
    meta_file.write_text(json.dumps(cache_meta, indent=2), encoding="utf-8")
    return sorted(set(selected))


def _duck_connect(no_proxy: bool) -> duckdb.DuckDBPyConnection:
    con = duckdb.connect()
    con.execute("LOAD httpfs; SET enable_progress_bar=false; SET http_timeout=120;")
    if no_proxy:
        con.execute("SET http_proxy='';")
    return con


def _fetch_submission_shard(path: str, ranges: list[tuple[int, int]], no_proxy: bool) -> pd.DataFrame:
    url = f"{ARCTIC_RESOLVE}/{path}"
    cond = " OR ".join(f"(created_utc >= {lo} AND created_utc <= {hi})" for lo, hi in ranges)
    sql = f"""
        SELECT id, author, subreddit, title, url, created_utc, num_comments, score
        FROM read_parquet('{url}')
        WHERE lower(subreddit) IN ('conservative', 'liberal')
          AND ({cond})
    """
    for attempt in range(5):
        con = _duck_connect(no_proxy)
        try:
            df = con.execute(sql).df()
            con.close()
            return df
        except Exception as exc:
            con.close()
            if attempt == 4:
                raise RuntimeError(f"sub shard failed {path}: {exc}") from exc
            time.sleep(2 * (attempt + 1))
    return pd.DataFrame()


def stage_submissions(cache_dir: Path, workers: int, no_proxy: bool) -> None:
    out_path = cache_dir / "event_submissions.parquet"
    ranges = list(EVENT_WINDOWS.values())
    shards = select_shards_for_ranges(
        "submissions", ["2020/10", "2020/11", "2020/12", "2021/01"], ranges, cache_dir, no_proxy
    )
    print(f"[submissions] scanning {len(shards)} shards with {workers} workers (no_proxy={no_proxy})", flush=True)
    t0 = time.time()
    frames = []
    done = 0
    with ThreadPoolExecutor(max_workers=workers) as pool:
        futs = {pool.submit(_fetch_submission_shard, s, ranges, no_proxy): s for s in shards}
        for fut in as_completed(futs):
            df = fut.result()
            if len(df):
                frames.append(df)
            done += 1
            if done % 15 == 0 or done == len(shards):
                print(f"  [submissions] {done}/{len(shards)} ({time.time() - t0:.1f}s)", flush=True)
    full = pd.concat(frames, ignore_index=True).drop_duplicates(subset=["id"])
    full.to_parquet(out_path, index=False)
    print(f"[submissions] saved {len(full)} unique rows -> {out_path} in {time.time() - t0:.1f}s", flush=True)

    # Verify exact SHA-256 T-ID hit rate against local threads.parquet
    threads = pd.read_parquet(P / "threads.parquet")
    sub_ids = set(full["id"].astype(str))
    for ev in ("election", "capitol"):
        existing_t = set(threads[threads.event == ev]["thread"])
        found_t = {
            "T-" + hashlib.sha256(f"{ev}:{pid}".encode()).hexdigest()[:14] for pid in sub_ids
        }
        hits = len(existing_t & found_t)
        print(f"  [verify T-ID] {ev}: {hits}/{len(existing_t)} ({100 * hits / len(existing_t):.2f}%)", flush=True)


def _fetch_comment_shard(path: str, ranges: list[tuple[int, int]], no_proxy: bool) -> pd.DataFrame:
    url = f"{ARCTIC_RESOLVE}/{path}"
    cond = " OR ".join(f"(created_utc >= {lo} AND created_utc <= {hi})" for lo, hi in ranges)
    sql = f"""
        SELECT id, author, subreddit, body, link_id, parent_id, created_utc, score
        FROM read_parquet('{url}')
        WHERE lower(subreddit) IN ('conservative', 'liberal')
          AND ({cond})
    """
    for attempt in range(6):
        con = _duck_connect(no_proxy)
        try:
            df = con.execute(sql).df()
            con.close()
            return df
        except Exception as exc:
            con.close()
            if attempt == 5:
                raise RuntimeError(f"comment shard failed {path}: {exc}") from exc
            time.sleep(min(20, 2 * (attempt + 1)))
    return pd.DataFrame()


def stage_event_comments_arctic(cache_dir: Path, workers: int, no_proxy: bool, chunk_size: int = 20) -> None:
    ranges = list(EVENT_WINDOWS.values())
    shards = select_shards_for_ranges(
        "comments", ["2020/10", "2020/11", "2020/12", "2021/01"], ranges, cache_dir, no_proxy
    )
    chunk_dir = cache_dir / "chunks_event_comments"
    chunk_dir.mkdir(parents=True, exist_ok=True)
    batches = [shards[i : i + chunk_size] for i in range(0, len(shards), chunk_size)]
    print(
        f"[event_comments_arctic] {len(shards)} shards in {len(batches)} batches "
        f"(workers={workers}, no_proxy={no_proxy})",
        flush=True,
    )
    t0 = time.time()
    for bi, batch in enumerate(batches):
        cfile = chunk_dir / f"batch_{bi:03d}.parquet"
        if cfile.exists():
            print(f"  [batch {bi + 1}/{len(batches)}] cached -> {cfile.name}", flush=True)
            continue
        tb = time.time()
        frames = []
        with ThreadPoolExecutor(max_workers=workers) as pool:
            futs = {pool.submit(_fetch_comment_shard, s, ranges, no_proxy): s for s in batch}
            for fut in as_completed(futs):
                df = fut.result()
                if len(df):
                    frames.append(df)
        merged = (
            pd.concat(frames, ignore_index=True)
            if frames
            else pd.DataFrame(
                columns=["id", "author", "subreddit", "body", "link_id", "parent_id", "created_utc", "score"]
            )
        )
        tmp = cfile.with_suffix(".parquet.tmp")
        merged.to_parquet(tmp, index=False)
        tmp.replace(cfile)
        print(
            f"  [batch {bi + 1}/{len(batches)}] {len(batch)} shards -> {len(merged)} rows "
            f"({time.time() - tb:.1f}s, elapsed {time.time() - t0:.1f}s)",
            flush=True,
        )

    out_path = cache_dir / "event_comments_arctic.parquet"
    all_parts = sorted(chunk_dir.glob("batch_*.parquet"))
    con = duckdb.connect()
    con.execute(
        f"""
        COPY (
            SELECT DISTINCT ON (id)
                id, author, subreddit, body, link_id, parent_id, created_utc, score
            FROM read_parquet('{chunk_dir}/batch_*.parquet')
        ) TO '{out_path}' (FORMAT PARQUET, COMPRESSION ZSTD)
        """
    )
    cnt, mn, mx = con.execute(
        f"SELECT count(*), min(created_utc), max(created_utc) FROM read_parquet('{out_path}')"
    ).fetchone()
    con.close()
    print(
        f"[event_comments_arctic] merged {len(all_parts)} batches -> {cnt} unique rows "
        f"({datetime.fromtimestamp(mn, timezone.utc)} .. {datetime.fromtimestamp(mx, timezone.utc)})",
        flush=True,
    )


class PrefetchRangeReader(io.RawIOBase):
    """Multi-connection HTTP Range reader streaming sequentially in bounded memory."""

    def __init__(self, url: str, total_size: int, chunk_size: int = 4 * 1024 * 1024,
                 workers: int = 8, prefetch: int = 12, no_proxy: bool = True):
        self.url = url
        self.total_size = total_size
        self.chunk_size = chunk_size
        self.workers = workers
        self.prefetch = prefetch
        self.no_proxy = no_proxy
        self._stop = threading.Event()
        self._error: Exception | None = None
        self._q: queue.Queue = queue.Queue(maxsize=prefetch)
        self._buf = b""
        self._pos = 0
        self.bytes_downloaded = 0
        self._lock = threading.Lock()
        self._thread = threading.Thread(target=self._producer, daemon=True)
        self._thread.start()

    def _download_one(self, idx: int) -> bytes:
        start = idx * self.chunk_size
        end = min(self.total_size - 1, start + self.chunk_size - 1)
        sess = make_session(self.no_proxy)
        try:
            for attempt in range(8):
                if self._stop.is_set():
                    return b""
                try:
                    r = sess.get(
                        self.url,
                        headers={"Range": f"bytes={start}-{end}"},
                        timeout=(15, 60),
                    )
                    if r.status_code not in (200, 206):
                        raise RuntimeError(f"HTTP {r.status_code}")
                    data = r.content
                    expected = end - start + 1
                    if len(data) != expected:
                        raise RuntimeError(f"Short read {len(data)} != {expected}")
                    with self._lock:
                        self.bytes_downloaded += len(data)
                    return data
                except Exception as exc:
                    if attempt == 7 or self._stop.is_set():
                        raise
                    time.sleep(min(20, 1.5 * (attempt + 1)))
        finally:
            sess.close()
        return b""

    def _producer(self) -> None:
        total_chunks = (self.total_size + self.chunk_size - 1) // self.chunk_size
        next_submit = 0
        pending = {}
        next_emit = 0
        try:
            with ThreadPoolExecutor(max_workers=self.workers) as pool:
                while not self._stop.is_set() and next_emit < total_chunks:
                    while (
                        not self._stop.is_set()
                        and next_submit < total_chunks
                        and len(pending) < self.prefetch
                    ):
                        pending[next_submit] = pool.submit(self._download_one, next_submit)
                        next_submit += 1
                    fut = pending.pop(next_emit)
                    data = fut.result()
                    if self._stop.is_set():
                        break
                    while not self._stop.is_set():
                        try:
                            self._q.put(data, timeout=0.5)
                            break
                        except queue.Full:
                            continue
                    next_emit += 1
        except Exception as exc:
            self._error = exc
        finally:
            try:
                self._q.put(None, timeout=1.0)
            except Exception:
                pass

    def readable(self) -> bool:
        return True

    def read(self, n: int = -1) -> bytes:
        if self._stop.is_set():
            return b""
        if n is None or n < 0:
            n = 1024 * 1024
        while self._pos >= len(self._buf):
            if self._error is not None:
                raise self._error
            item = self._q.get()
            if item is None:
                if self._error is not None:
                    raise self._error
                return b""
            self._buf = item
            self._pos = 0
        end = min(len(self._buf), self._pos + n)
        out = self._buf[self._pos : end]
        self._pos = end
        return out

    def readinto(self, b) -> int:
        data = self.read(len(b))
        k = len(data)
        b[:k] = data
        return k

    def stop(self) -> None:
        self._stop.set()
        # Drain queue so producer exits cleanly
        while True:
            try:
                item = self._q.get_nowait()
                if item is None:
                    break
            except queue.Empty:
                break
        self._thread.join(timeout=3.0)


def stage_event_comments_jan11_14(cache_dir: Path, workers: int, no_proxy: bool) -> None:
    out_jan = cache_dir / "event_comments_jan11_14.parquet"
    if not out_jan.exists():
        sess = make_session(no_proxy)
        head = sess.head(BINXK_RC_2021_01, allow_redirects=True, timeout=20)
        head.raise_for_status()
        total_size = int(head.headers["Content-Length"])
        resolved_url = head.url
        sess.close()
        print(
            f"[jan11_14] streaming Binxk RC_2021-01.zst ({total_size / (1024**3):.2f} GB) "
            f"with {workers} workers (no_proxy={no_proxy})",
            flush=True,
        )
        t0 = time.time()
        reader = PrefetchRangeReader(
            resolved_url,
            total_size=total_size,
            chunk_size=4 * 1024 * 1024,
            workers=workers,
            prefetch=max(workers + 4, 12),
            no_proxy=no_proxy,
        )
        dctx = zstd.ZstdDecompressor(max_window_size=2**31)
        rows = []
        lines = 0
        past_count = 0
        last_log = t0
        last_ts = 0
        try:
            with dctx.stream_reader(reader, read_size=1024 * 1024) as zstream:
                text_stream = io.TextIOWrapper(zstream, encoding="utf-8", errors="replace")
                for line in text_stream:
                    lines += 1
                    # Fast substring prefilter before json.loads
                    if lines % 250000 == 0:
                        now = time.time()
                        if now - last_log >= 20:
                            mb = reader.bytes_downloaded / (1024 * 1024)
                            rate = mb / max(1e-3, now - t0)
                            dt_str = (
                                datetime.fromtimestamp(last_ts, timezone.utc).strftime("%Y-%m-%d %H:%M")
                                if last_ts
                                else "?"
                            )
                            print(
                                f"  [jan11_14] lines={lines:,} dl={mb:.0f} MB ({rate:.2f} MB/s) "
                                f"kept={len(rows)} ts={dt_str}",
                                flush=True,
                            )
                            last_log = now
                    is_target = ('"Conservative"' in line or '"Liberal"' in line
                                 or '"conservative"' in line or '"liberal"' in line)
                    if not is_target:
                        # Still sample timestamp periodically to detect stop boundary cleanly
                        if lines % 5000 != 0:
                            continue
                    try:
                        obj = json.loads(line)
                    except json.JSONDecodeError:
                        continue
                    ts = int(obj.get("created_utc") or 0)
                    if ts:
                        last_ts = ts
                    if ts > JAN11_STOP_TS:
                        past_count += 1
                        if past_count >= 200:
                            print(
                                f"  [jan11_14] reached stop boundary ts={ts} "
                                f"({datetime.fromtimestamp(ts, timezone.utc)}) at line {lines:,}",
                                flush=True,
                            )
                            break
                        continue
                    else:
                        past_count = 0
                    if ts < JAN11_START_TS or not is_target:
                        continue
                    sub = str(obj.get("subreddit") or "")
                    if sub.lower() not in ("conservative", "liberal"):
                        continue
                    rows.append(
                        {
                            "id": str(obj.get("id") or ""),
                            "author": str(obj.get("author") or ""),
                            "subreddit": sub,
                            "body": str(obj.get("body") or ""),
                            "link_id": str(obj.get("link_id") or ""),
                            "parent_id": str(obj.get("parent_id") or ""),
                            "created_utc": ts,
                            "score": int(obj.get("score") or 0),
                        }
                    )
        finally:
            reader.stop()
        df_jan = pd.DataFrame(rows).drop_duplicates(subset=["id"])
        df_jan.to_parquet(out_jan, index=False)
        mb = reader.bytes_downloaded / (1024 * 1024)
        print(
            f"[jan11_14] saved {len(df_jan)} rows -> {out_jan} "
            f"(downloaded {mb:.0f} MB in {time.time() - t0:.1f}s)",
            flush=True,
        )
    else:
        print(f"[jan11_14] cached -> {out_jan}", flush=True)

    # Merge arctic + jan11_14 into event_comments.parquet
    arctic_path = cache_dir / "event_comments_arctic.parquet"
    merged_path = cache_dir / "event_comments.parquet"
    if not arctic_path.exists():
        print("[merge] event_comments_arctic.parquet not found yet; skipping merge", flush=True)
        return
    con = duckdb.connect()
    con.execute(
        f"""
        COPY (
            SELECT DISTINCT ON (id)
                id, author, subreddit, body, link_id, parent_id, created_utc, score
            FROM (
                SELECT id, author, subreddit, body, link_id, parent_id, created_utc, score, 1 AS prio
                FROM read_parquet('{arctic_path}')
                UNION ALL
                SELECT id, author, subreddit, body, link_id, parent_id, created_utc, score, 2 AS prio
                FROM read_parquet('{out_jan}')
            )
            ORDER BY id, prio
        ) TO '{merged_path}' (FORMAT PARQUET, COMPRESSION ZSTD)
        """
    )
    cnt = con.execute(f"SELECT count(*) FROM read_parquet('{merged_path}')").fetchone()[0]
    cids = con.execute(f"SELECT id FROM read_parquet('{merged_path}')").fetchall()
    con.close()
    print(f"[merge] saved {cnt} unique rows -> {merged_path}", flush=True)

    # Mandatory SHA-256 verification against existing comments.parquet & replies.parquet
    raw_ids = [r[0] for r in cids]
    comments_df = pd.read_parquet(P / "comments.parquet", columns=["event", "comment"])
    replies_df = pd.read_parquet(P / "replies.parquet", columns=["event", "comment"])
    for ev in ("election", "capitol"):
        found_c = {
            "C-" + hashlib.sha256(f"{ev}:{cid}".encode()).hexdigest()[:14] for cid in raw_ids
        }
        ec = set(comments_df[comments_df.event == ev]["comment"])
        er = set(replies_df[replies_df.event == ev]["comment"])
        hc = len(ec & found_c)
        hr = len(er & found_c)
        print(
            f"  [verify C-ID] {ev}: comments {hc}/{len(ec)} ({100 * hc / len(ec):.2f}%), "
            f"replies {hr}/{len(er)} ({100 * hr / len(er):.2f}%)",
            flush=True,
        )


def _fetch_history_shard(path: str, no_proxy: bool) -> pd.DataFrame:
    url = f"{ARCTIC_RESOLVE}/{path}"
    el_lo, el_hi = HISTORY_WINDOWS["election"]
    ca_lo, ca_hi = HISTORY_WINDOWS["capitol"]
    sql = f"""
        SELECT lower(author) AS author_lower,
               lower(subreddit) AS sub,
               created_utc
        FROM read_parquet('{url}')
        WHERE lower(subreddit) IN ('conservative', 'liberal')
          AND author IS NOT NULL
          AND ((created_utc > {el_lo - 1} AND created_utc < {el_hi})
               OR (created_utc > {ca_lo - 1} AND created_utc < {ca_hi}))
    """
    for attempt in range(6):
        con = _duck_connect(no_proxy)
        try:
            df = con.execute(
                f"""
                WITH raw AS ({sql})
                SELECT 'election' AS event, author_lower,
                       count(*) FILTER (WHERE sub = 'liberal') AS liberal,
                       count(*) FILTER (WHERE sub = 'conservative') AS conservative
                FROM raw
                WHERE created_utc > {el_lo - 1} AND created_utc < {el_hi}
                GROUP BY author_lower
                UNION ALL
                SELECT 'capitol' AS event, author_lower,
                       count(*) FILTER (WHERE sub = 'liberal') AS liberal,
                       count(*) FILTER (WHERE sub = 'conservative') AS conservative
                FROM raw
                WHERE created_utc > {ca_lo - 1} AND created_utc < {ca_hi}
                GROUP BY author_lower
                """
            ).df()
            con.close()
            return df
        except Exception as exc:
            con.close()
            if attempt == 5:
                raise RuntimeError(f"history shard failed {path}: {exc}") from exc
            time.sleep(min(20, 2 * (attempt + 1)))
    return pd.DataFrame()


def stage_history_counts(cache_dir: Path, workers: int, no_proxy: bool, chunk_size: int = 25) -> None:
    ranges = list(HISTORY_WINDOWS.values())
    shards = select_shards_for_ranges(
        "comments", ["2020/08", "2020/09", "2020/10", "2020/11", "2020/12"], ranges, cache_dir, no_proxy
    )
    chunk_dir = cache_dir / "chunks_history"
    chunk_dir.mkdir(parents=True, exist_ok=True)
    batches = [shards[i : i + chunk_size] for i in range(0, len(shards), chunk_size)]
    print(
        f"[history_counts] {len(shards)} shards in {len(batches)} batches "
        f"(workers={workers}, no_proxy={no_proxy})",
        flush=True,
    )
    t0 = time.time()
    for bi, batch in enumerate(batches):
        cfile = chunk_dir / f"batch_{bi:03d}.parquet"
        if cfile.exists():
            continue
        tb = time.time()
        frames = []
        with ThreadPoolExecutor(max_workers=workers) as pool:
            futs = {pool.submit(_fetch_history_shard, s, no_proxy): s for s in batch}
            for fut in as_completed(futs):
                df = fut.result()
                if len(df):
                    frames.append(df)
        if frames:
            agg = (
                pd.concat(frames, ignore_index=True)
                .groupby(["event", "author_lower"], as_index=False)[["liberal", "conservative"]]
                .sum()
            )
        else:
            agg = pd.DataFrame(columns=["event", "author_lower", "liberal", "conservative"])
        tmp = cfile.with_suffix(".parquet.tmp")
        agg.to_parquet(tmp, index=False)
        tmp.replace(cfile)
        print(
            f"  [hist batch {bi + 1}/{len(batches)}] {len(batch)} shards -> {len(agg)} author-event rows "
            f"({time.time() - tb:.1f}s, elapsed {time.time() - t0:.1f}s)",
            flush=True,
        )

    out_path = cache_dir / "user_history_60d.parquet"
    con = duckdb.connect()
    con.execute(
        f"""
        COPY (
            SELECT event, author_lower,
                   CAST(sum(liberal) AS BIGINT) AS liberal,
                   CAST(sum(conservative) AS BIGINT) AS conservative
            FROM read_parquet('{chunk_dir}/batch_*.parquet')
            GROUP BY event, author_lower
        ) TO '{out_path}' (FORMAT PARQUET, COMPRESSION ZSTD)
        """
    )
    stats = con.execute(
        f"SELECT event, count(*), sum(liberal), sum(conservative) FROM read_parquet('{out_path}') GROUP BY 1 ORDER BY 1"
    ).fetchall()
    con.close()
    print(f"[history_counts] saved -> {out_path}: {stats}", flush=True)

    # Mandatory consistency check against the 1,383 previously fetched replies if event_comments.parquet exists
    ev_comments = cache_dir / "event_comments.parquet"
    if ev_comments.exists():
        verify_history_consistency(cache_dir)


def verify_history_consistency(cache_dir: Path) -> None:
    ec = pd.read_parquet(
        cache_dir / "event_comments.parquet", columns=["id", "author", "parent_id"]
    )
    by_id = ec.set_index("id")[["author", "parent_id"]].to_dict("index")
    hist = pd.read_parquet(cache_dir / "user_history_60d.parquet")
    hmap = {
        (r.event, r.author_lower): (int(r.liberal), int(r.conservative))
        for r in hist.itertuples()
    }
    replies = pd.read_parquet(P / "replies.parquet")
    fetched = replies[replies.selected & ~replies.source_group.isin(["unsampled", "unfetched"])]

    # Map (event, C-ID) -> raw comment id
    raw_ids = ec["id"].astype(str).tolist()
    c_lookup = {}
    for ev in ("election", "capitol"):
        need = set(fetched[fetched.event == ev]["comment"])
        for cid in raw_ids:
            opaque = "C-" + hashlib.sha256(f"{ev}:{cid}".encode()).hexdigest()[:14]
            if opaque in need:
                c_lookup[(ev, opaque)] = cid

    def grp(l, c, thr=0.8):
        if l + c < 5:
            return "insufficient"
        if l / (l + c) >= thr:
            return "Liberal"
        if c / (l + c) >= thr:
            return "Conservative"
        return "mixed"

    exact_sides = 0
    label_sides = 0
    total_sides = 0
    matched_rows = 0
    diffs = []
    for r in fetched.itertuples():
        cid = c_lookup.get((r.event, r.comment))
        if not cid:
            continue
        c_row = by_id.get(cid)
        if not c_row:
            continue
        pid = str(c_row["parent_id"] or "")
        if not pid.startswith("t1_"):
            continue
        p_row = by_id.get(pid[3:])
        if not p_row:
            continue
        matched_rows += 1
        src_a = str(c_row["author"]).casefold()
        dst_a = str(p_row["author"]).casefold()
        for role, auth, old_l, old_c, old_g in [
            ("source", src_a, int(r.source_l), int(r.source_c), str(r.source_group)),
            ("target", dst_a, int(r.target_l), int(r.target_c), str(r.target_group)),
        ]:
            nl, nc = hmap.get((r.event, auth), (0, 0))
            ng = grp(nl, nc)
            total_sides += 1
            if (nl, nc) == (old_l, old_c):
                exact_sides += 1
            if ng == old_g:
                label_sides += 1
            elif len(diffs) < 10:
                diffs.append((r.event, r.comment, role, (old_l, old_c, old_g), (nl, nc, ng)))

    print(
        f"[verify history] matched_rows={matched_rows}/{len(fetched)} | "
        f"exact_counts={exact_sides}/{total_sides} ({100 * exact_sides / max(1, total_sides):.2f}%) | "
        f"label_80_agree={label_sides}/{total_sides} ({100 * label_sides / max(1, total_sides):.2f}%)",
        flush=True,
    )
    if diffs:
        print("  sample diffs:", diffs[:5], flush=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "stage",
        choices=["submissions", "event_comments_arctic", "event_comments_jan11_14", "history_counts", "verify"],
    )
    parser.add_argument("--cache-dir", type=Path, default=RAW / "hf_archive_cache")
    parser.add_argument("--workers", type=int, default=8)
    parser.add_argument("--no-proxy", action="store_true", help="Bypass HTTP/HTTPS proxy env vars")
    args = parser.parse_args()
    args.cache_dir.mkdir(parents=True, exist_ok=True)
    if args.stage == "submissions":
        stage_submissions(args.cache_dir, args.workers, args.no_proxy)
    elif args.stage == "event_comments_arctic":
        stage_event_comments_arctic(args.cache_dir, args.workers, args.no_proxy)
    elif args.stage == "event_comments_jan11_14":
        stage_event_comments_jan11_14(args.cache_dir, args.workers, args.no_proxy)
    elif args.stage == "history_counts":
        stage_history_counts(args.cache_dir, args.workers, args.no_proxy)
    elif args.stage == "verify":
        verify_history_consistency(args.cache_dir)


if __name__ == "__main__":
    main()
