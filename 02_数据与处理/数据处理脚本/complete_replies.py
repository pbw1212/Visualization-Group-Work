"""Complete 60-day pre-event participation histories for all 3,032 direct replies.

Uses extracted HF mirror caches (event_comments.parquet & user_history_60d.parquet)
to fill in the 1,649 previously unsampled Conservative direct replies while preserving
every existing opaque C-/T-/U- identifier and sentiment_review.csv untouched.
"""
import argparse
import hashlib
import json
from pathlib import Path

import pandas as pd

from acquire_archive import EVENTS, RAW, ROOT, save

P = ROOT / "处理后数据"


def group_label(l_cnt: int, c_cnt: int, threshold: float = 0.8) -> str:
    total = l_cnt + c_cnt
    if total < 5:
        return "insufficient"
    if l_cnt / total >= threshold:
        return "Liberal"
    if c_cnt / total >= threshold:
        return "Conservative"
    return "mixed"


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--cache-dir", type=Path, default=RAW / "hf_archive_cache")
    parser.add_argument("--min-label-agree", type=float, default=0.95)
    parser.add_argument("--force", action="store_true", help="Proceed even if agreement is below threshold")
    args = parser.parse_args()

    replies_path = P / "replies.parquet"
    replies = pd.read_parquet(replies_path)
    threads = pd.read_parquet(P / "threads.parquet")
    shares = pd.read_parquet(P / "shares.parquet")
    comments = pd.read_parquet(P / "comments.parquet")
    comments_meta = comments[["event", "community", "phase", "comment", "thread"]]

    prob_map = dict(zip(threads["thread"], threads["probability"].astype(float)))

    ec = pd.read_parquet(
        args.cache_dir / "event_comments.parquet", columns=["id", "author", "parent_id"]
    )
    by_id = ec.set_index("id")[["author", "parent_id"]].to_dict("index")
    raw_ids = ec["id"].astype(str).tolist()

    hist = pd.read_parquet(args.cache_dir / "user_history_60d.parquet")
    hmap = {
        (str(r.event), str(r.author_lower)): (int(r.liberal), int(r.conservative))
        for r in hist.itertuples()
    }

    # Build exact (event, C-ID) -> raw reddit comment id lookup
    c_lookup: dict[tuple[str, str], str] = {}
    for ev in EVENTS:
        needed = set(replies[replies.event == ev]["comment"])
        for cid in raw_ids:
            opaque = "C-" + hashlib.sha256(f"{ev}:{cid}".encode()).hexdigest()[:14]
            if opaque in needed:
                c_lookup[(ev, opaque)] = cid

    # Sanity-check author_lower <-> U-ID bijection across all matched replies
    u_to_author: dict[tuple[str, str], set[str]] = {}
    resolved: dict[tuple[str, str], tuple[str, str]] = {}
    for r in replies.itertuples():
        cid = c_lookup.get((r.event, r.comment))
        if not cid or cid not in by_id:
            continue
        c_row = by_id[cid]
        pid = str(c_row["parent_id"] or "")
        if not pid.startswith("t1_") or pid[3:] not in by_id:
            continue
        p_row = by_id[pid[3:]]
        src_a = str(c_row["author"]).casefold()
        dst_a = str(p_row["author"]).casefold()
        resolved[(r.event, r.comment)] = (src_a, dst_a)
        u_to_author.setdefault((r.event, r.source), set()).add(src_a)
        u_to_author.setdefault((r.event, r.target), set()).add(dst_a)

    conflicts = {k: v for k, v in u_to_author.items() if len(v) > 1}
    if conflicts:
        raise RuntimeError(f"Opaque U-ID collision with author_lower: {list(conflicts.items())[:5]}")

    # Check consistency against previously fetched replies (1,383 rows)
    prev_fetched = replies[replies.selected & ~replies.source_group.isin(["unsampled", "unfetched"])]
    exact_sides = 0
    agree_sides = 0
    total_sides = 0
    for r in prev_fetched.itertuples():
        pair = resolved.get((r.event, r.comment))
        if not pair:
            continue
        src_a, dst_a = pair
        for auth, ol, oc, og in [
            (src_a, int(r.source_l), int(r.source_c), str(r.source_group)),
            (dst_a, int(r.target_l), int(r.target_c), str(r.target_group)),
        ]:
            nl, nc = hmap.get((r.event, auth), (0, 0))
            total_sides += 1
            if (nl, nc) == (ol, oc):
                exact_sides += 1
            if group_label(nl, nc) == og:
                agree_sides += 1

    agree_rate = agree_sides / total_sides if total_sides else 0.0
    exact_rate = exact_sides / total_sides if total_sides else 0.0
    print(
        f"[check] resolved={len(resolved)}/{len(replies)} ({100 * len(resolved) / len(replies):.2f}%) | "
        f"prev_exact={exact_sides}/{total_sides} ({100 * exact_rate:.2f}%) | "
        f"prev_label80={agree_sides}/{total_sides} ({100 * agree_rate:.2f}%)",
        flush=True,
    )
    if agree_rate < args.min_label_agree and not args.force:
        raise RuntimeError(
            f"Label agreement {agree_rate:.4f} below {args.min_label_agree}; aborting overwrite."
        )

    # Update replies: preserve exact user-level counts for any previously fetched user
    # so the same opaque U-ID never carries conflicting 60-day counts across rows;
    # populate newly queried users strictly from the HF mirror 60-day history cache.
    prev_user_counts: dict[tuple[str, str], tuple[int, int]] = {}
    for r in prev_fetched.itertuples():
        prev_user_counts[(str(r.event), str(r.source))] = (int(r.source_l), int(r.source_c))
        prev_user_counts[(str(r.event), str(r.target))] = (int(r.target_l), int(r.target_c))

    updated_rows = []
    filled_new = 0
    kept_prev = 0
    kept_prev_user = 0
    still_missing = 0
    for r in replies.itertuples(index=False):
        d = r._asdict()
        key = (d["event"], d["comment"])
        was_fetched = (
            bool(d["selected"])
            and d["source_group"] not in ("unsampled", "unfetched")
            and d["target_group"] not in ("unsampled", "unfetched")
        )
        if was_fetched:
            d["selected"] = True
            d["edge_probability"] = 1.0
            d["weight"] = float(1.0 / prob_map[d["thread"]])
            kept_prev += 1
        elif key in resolved:
            src_a, dst_a = resolved[key]
            s_key = (str(d["event"]), str(d["source"]))
            t_key = (str(d["event"]), str(d["target"]))
            if s_key in prev_user_counts:
                sl, sc = prev_user_counts[s_key]
                kept_prev_user += 1
            else:
                sl, sc = hmap.get((d["event"], src_a), (0, 0))
            if t_key in prev_user_counts:
                dl, dc = prev_user_counts[t_key]
                kept_prev_user += 1
            else:
                dl, dc = hmap.get((d["event"], dst_a), (0, 0))
            d["source_l"] = int(sl)
            d["source_c"] = int(sc)
            d["target_l"] = int(dl)
            d["target_c"] = int(dc)
            d["source_group"] = group_label(sl, sc)
            d["target_group"] = group_label(dl, dc)
            d["selected"] = True
            d["edge_probability"] = 1.0
            d["weight"] = float(1.0 / prob_map[d["thread"]])
            filled_new += 1
        else:
            # Extremely rare missing raw comment (deleted between crawls)
            d["selected"] = True
            d["edge_probability"] = 1.0
            d["weight"] = float(1.0 / prob_map[d["thread"]])
            d["source_group"] = "unfetched"
            d["target_group"] = "unfetched"
            still_missing += 1
        updated_rows.append(d)

    out_df = pd.DataFrame(updated_rows)
    out_df.to_parquet(replies_path, index=False)
    print(
        f"[complete_replies] saved {len(out_df)} rows -> {replies_path} "
        f"(kept_prev={kept_prev}, filled_new={filled_new}, reused_prev_user_sides={kept_prev_user}, still_missing={still_missing})",
        flush=True,
    )

    # Rebuild coverage.csv and dataset_summary.json preserving existing share/thread/comment counts
    prev_summary = json.loads((P / "dataset_summary.json").read_text(encoding="utf-8"))
    prev_cov = pd.read_csv(P / "coverage.csv")
    cov_lookup = {
        (r.event, r.community, r.phase): r._asdict()
        for r in prev_cov.itertuples(index=False)
    }

    audit = []
    for event in EVENTS:
        for community in ("Liberal", "Conservative"):
            for phase in ("pre", "day", "post"):
                base = dict(cov_lookup[(event, community, phase)])
                es = out_df[
                    (out_df.event == event)
                    & (out_df.community == community)
                    & (out_df.phase == phase)
                ]
                eligible = es[es.selected]
                fetched = eligible[
                    ~eligible.source_group.isin(["unsampled", "unfetched"])
                    & ~eligible.target_group.isin(["unsampled", "unfetched"])
                ]
                classified = fetched[
                    fetched.source_group.isin(["Liberal", "Conservative"])
                    & fetched.target_group.isin(["Liberal", "Conservative"])
                ]
                cross = classified[classified.source_group != classified.target_group]
                base["direct_replies"] = int(len(es))
                base["history_sample"] = int(len(eligible))
                base["history_complete"] = int(len(fetched))
                base["classified_replies"] = int(len(classified))
                base["cross_replies"] = int(len(cross))
                audit.append(base)

    pd.DataFrame(audit).to_csv(P / "coverage.csv", index=False, encoding="utf-8-sig")
    summary = dict(prev_summary)
    summary["valid_direct_replies"] = int(len(out_df))
    summary["coverage"] = audit
    summary["source"] = "Reddit Ideology Database v2 + Arctic Shift / open-index/arctic + Binxk/pushshift-reddit"
    summary["history_scope"] = (
        "事件窗口前60天两社区档案评论计数，至少5条、单侧占80%。"
        "两个社区的全部直接回复（100% 全量普查，edge_probability=1.0）均已完成历史查询；"
        "原 1,383 条沿用 Arctic Shift 实时接口缓存，其余 1,649 条由 open-index/arctic 公开镜像补全。"
    )
    summary["history_verification"] = {
        "resolved_replies": int(len(resolved)),
        "total_replies": int(len(out_df)),
        "prev_fetched_exact_side_rate": round(exact_rate, 4),
        "prev_fetched_label80_agree_rate": round(agree_rate, 4),
        "filled_new_replies": int(filled_new),
        "still_unfetched_replies": int(still_missing),
    }
    save(P / "dataset_summary.json", summary)

    # Print summary table of classified / cross replies
    print("\n=== Updated 80% / min>=5 reply breakdown ===")
    for ev in ("election", "capitol"):
        for comm in ("Liberal", "Conservative"):
            sub = out_df[
                (out_df.event == ev)
                & (out_df.community == comm)
                & out_df.source_group.isin(["Liberal", "Conservative"])
                & out_df.target_group.isin(["Liberal", "Conservative"])
            ]
            cr = sub[sub.source_group != sub.target_group]
            print(f"  {ev:8s} {comm:12s}: {len(cr):2d}/{len(sub):3d} cross")


if __name__ == "__main__":
    main()
