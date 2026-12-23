"""Compare VADER baseline vs Twitter-RoBERTa sentiment model against the 360-row blind audit.

Upgrades:
- Computes exact Rao-Blackwell Monte Carlo inclusion probabilities pi_hat (10,000 runs)
  for the thread round-robin sampler used in audit_results.py, reporting both exact HT
  weights (1/pi_hat) and simple stratum-size weights (N_h/n_h) transparently.
- Computes model_divergence across all 13 eligible event x topic pairs (min(L,C)>=20)
  plus Capitol T2 3-weight modes, 18-thread LOTO C-L ranges, the 38-row Capitol T2
  audit subset, and curated disagreement examples labeled with human_class where reviewed.
"""
import argparse
from collections import Counter
import json
from pathlib import Path
import time

import numpy as np
import pandas as pd

P = Path(__file__).resolve().parents[1] / "处理后数据"
MODEL_NAME = "cardiffnlp/twitter-roberta-base-sentiment-latest"
CLASSES = ["negative", "neutral", "positive"]
ALL_HUMAN_COLS = ["negative", "neutral", "positive", "mixed", "uncertain"]
FLAG_LABELS = {
    "missing_context": "缺语境",
    "sarcasm": "反讽",
    "missing_context; sarcasm": "缺语境+反讽",
}


def preprocess_for_roberta(text: str) -> str:
    return str(text).replace("[user]", "@user")


def predict_all(texts, tokenizer, model, device, batch_size=64):
    import torch
    id2label = {int(k): str(v).lower() for k, v in model.config.id2label.items()}
    preds = []
    scores = []
    model.eval()
    with torch.no_grad():
        for i in range(0, len(texts), batch_size):
            batch = [preprocess_for_roberta(t) for t in texts[i:i + batch_size]]
            enc = tokenizer(
                batch, padding=True, truncation=True, max_length=256, return_tensors="pt"
            )
            enc = {k: v.to(device) for k, v in enc.items()}
            logits = model(**enc).logits
            probs = torch.softmax(logits, dim=-1).cpu().numpy()
            for row in probs:
                idx = int(np.argmax(row))
                label = id2label[idx]
                p_neg = float(row[[k for k, v in id2label.items() if v == "negative"][0]])
                p_pos = float(row[[k for k, v in id2label.items() if v == "positive"][0]])
                preds.append(label)
                scores.append(round(p_pos - p_neg, 4))
    return preds, scores


def estimate_round_robin_pi(comments: pd.DataFrame, target_n: int = 30, runs: int = 10000, seed: int = 2026) -> dict[tuple[str, str, str, str], float]:
    """Rao-Blackwell Monte Carlo inclusion probabilities pi_hat for thread round-robin sampling."""
    rng = np.random.default_rng(seed)
    pi_map: dict[tuple[str, str, str, str], float] = {}
    for (ev, comm, scls), g in comments.groupby(["event", "community", "sentiment_class"]):
        t_counts = g.groupby("thread").size().to_dict()
        tids = list(t_counts.keys())
        sizes = np.array([int(t_counts[t]) for t in tids], dtype=np.int32)
        n_t = len(sizes)
        n_draw = min(target_n, int(sizes.sum()))
        acc = np.zeros(n_t, dtype=np.float64)

        for _ in range(runs):
            order = rng.permutation(n_t)
            rem = sizes[order].copy()
            drawn = np.zeros(n_t, dtype=np.int32)
            left = n_draw
            while left > 0:
                pos_idx = np.flatnonzero(rem > 0)
                if len(pos_idx) == 0:
                    break
                if len(pos_idx) <= left:
                    drawn[pos_idx] += 1
                    rem[pos_idx] -= 1
                    left -= len(pos_idx)
                else:
                    take = pos_idx[:left]
                    drawn[take] += 1
                    rem[take] -= 1
                    left = 0
            # Map back to original thread indices and accumulate conditional inclusion prob k_t / m_t
            acc[order] += drawn / sizes[order]

        pis = acc / runs
        for t, p_val in zip(tids, pis):
            pi_map[(str(ev), str(comm), str(scls), str(t))] = float(p_val)
    return pi_map


def evaluate_model(df_eval: pd.DataFrame, pred_col: str):
    total = len(df_eval)
    exact_hits = (df_eval[pred_col] == df_eval["human_class"]).to_numpy()
    exact_agree = int(exact_hits.sum())

    w_ht = df_eval["mc_ht_weight"].to_numpy()
    w_st = df_eval["stratum_weight"].to_numpy()
    weighted_exact_ht = float(np.sum(w_ht * exact_hits) / np.sum(w_ht))
    weighted_exact_st = float(np.sum(w_st * exact_hits) / np.sum(w_st))

    clear = df_eval[df_eval["human_class"].isin(CLASSES)].copy()
    clear_hits = (clear[pred_col] == clear["human_class"]).to_numpy()
    clear_agree = int(clear_hits.sum())
    wc_ht = clear["mc_ht_weight"].to_numpy()
    wc_st = clear["stratum_weight"].to_numpy()
    weighted_clear_ht = float(np.sum(wc_ht * clear_hits) / np.sum(wc_ht))
    weighted_clear_st = float(np.sum(wc_st * clear_hits) / np.sum(wc_st))

    by_class = {}
    confusion = {}
    f1s = []
    for cls in CLASSES:
        sub_all = df_eval[df_eval[pred_col] == cls]
        hit_all = int((sub_all["human_class"] == cls).sum())
        prec_all = float(hit_all / len(sub_all)) if len(sub_all) else 0.0

        w_sub_ht = sub_all["mc_ht_weight"].to_numpy()
        w_sub_st = sub_all["stratum_weight"].to_numpy()
        w_hit = (sub_all["human_class"] == cls).to_numpy()
        w_prec_ht = float(np.sum(w_sub_ht * w_hit) / np.sum(w_sub_ht)) if len(sub_all) else 0.0
        w_prec_st = float(np.sum(w_sub_st * w_hit) / np.sum(w_sub_st)) if len(sub_all) else 0.0

        tp = int(((clear[pred_col] == cls) & (clear["human_class"] == cls)).sum())
        fp = int(((clear[pred_col] == cls) & (clear["human_class"] != cls)).sum())
        fn = int(((clear[pred_col] != cls) & (clear["human_class"] == cls)).sum())
        p_c = tp / (tp + fp) if (tp + fp) else 0.0
        r_c = tp / (tp + fn) if (tp + fn) else 0.0
        f1_c = (2 * p_c * r_c / (p_c + r_c)) if (p_c + r_c) else 0.0
        f1s.append(f1_c)

        by_class[cls] = {
            "n_pred": int(len(sub_all)),
            "agree": hit_all,
            "precision_all": round(prec_all, 4),
            "weighted_precision_all": round(w_prec_ht, 4),
            "stratum_weighted_precision_all": round(w_prec_st, 4),
            "clear_tp": tp,
            "clear_fp": fp,
            "clear_fn": fn,
            "clear_precision": round(p_c, 4),
            "clear_recall": round(r_c, 4),
            "clear_f1": round(f1_c, 4),
        }
        cnt = Counter(sub_all["human_class"])
        confusion[cls] = {h: int(cnt[h]) for h in ALL_HUMAN_COLS}

    err_cnt = Counter()
    for r in df_eval.itertuples():
        if getattr(r, pred_col) != r.human_class:
            flag = str(getattr(r, "context_flag", "")).strip()
            if flag:
                tag = FLAG_LABELS.get(flag, flag)
            else:
                raw_note = str(getattr(r, "note", "")).split("：", 1)[0].split(":", 1)[0].strip()
                tag = raw_note if raw_note and raw_note not in ("一致", "常规语境") else "常规语境分歧"
            err_cnt[tag] += 1

    return {
        "total": int(total),
        "exact_agreement": exact_agree,
        "exact_agreement_rate": round(exact_agree / total, 4),
        "weighted_exact_agreement_rate": round(weighted_exact_ht, 4),
        "stratum_weighted_exact_agreement_rate": round(weighted_exact_st, 4),
        "clear_total": int(len(clear)),
        "clear_agreement": clear_agree,
        "clear_agreement_rate": round(clear_agree / len(clear), 4),
        "weighted_clear_agreement_rate": round(weighted_clear_ht, 4),
        "stratum_weighted_clear_agreement_rate": round(weighted_clear_st, 4),
        "macro_f1_clear": round(float(np.mean(f1s)), 4),
        "by_class": by_class,
        "confusion_matrix": confusion,
        "error_types_on_disagreement": dict(err_cnt.most_common()),
    }


def neg_rate_wmode(df_sub: pd.DataFrame, col: str, mode: str) -> float:
    if df_sub.empty:
        return 0.0
    is_neg = (df_sub[col] == "negative").astype(float)
    if mode == "comment":
        return float(100.0 * is_neg.mean())
    key = "author" if mode == "author" else "thread"
    tmp = pd.DataFrame({"neg": is_neg, "k": df_sub[key]})
    return float(100.0 * tmp.groupby("k")["neg"].mean().mean())


def build_model_divergence(comments: pd.DataFrame, review: pd.DataFrame, topics_map: dict[int, str]) -> dict:
    """Quantify VADER vs Twitter-RoBERTa sign reversals across all eligible event×topic pairs."""
    pairs = []
    for ev in ("election", "capitol"):
        for tid in sorted(topics_map):
            sub = comments[(comments.event == ev) & (comments.topic == tid)]
            lb = sub[sub.community == "Liberal"]
            cb = sub[sub.community == "Conservative"]
            if min(len(lb), len(cb)) < 20:
                continue
            vl = round(neg_rate_wmode(lb, "sentiment_class", "comment"), 2)
            vc = round(neg_rate_wmode(cb, "sentiment_class", "comment"), 2)
            rl = round(neg_rate_wmode(lb, "roberta_class", "comment"), 2)
            rc = round(neg_rate_wmode(cb, "roberta_class", "comment"), 2)
            vd = round(vc - vl, 2)
            rd = round(rc - rl, 2)
            opp = bool((vd > 0 and rd < 0) or (vd < 0 and rd > 0))
            pairs.append({
                "event": ev,
                "topic": int(tid),
                "topic_name": topics_map[tid],
                "n_L": int(len(lb)),
                "n_C": int(len(cb)),
                "vader_neg_L": vl,
                "vader_neg_C": vc,
                "vader_diff_pp": vd,
                "roberta_neg_L": rl,
                "roberta_neg_C": rc,
                "roberta_diff_pp": rd,
                "opposite_sign": opp,
            })

    # Capitol T2 detailed divergence (3 weighting modes, before/after McConnell, 18-thread LOTO, 38-row audit)
    threads = pd.read_parquet(P / "threads.parquet")
    mc_ids = [
        str(r.thread) for r in threads.itertuples()
        if r.event == "capitol" and r.topic == 2 and "mitch mcconnell to go" in str(r.title).lower()
    ]
    cap_t2 = comments[(comments.event == "capitol") & (comments.topic == 2)].copy()
    cap_t2_l = cap_t2[cap_t2.community == "Liberal"]
    cap_t2_c = cap_t2[cap_t2.community == "Conservative"]
    cap_t2_c_ex = cap_t2_c[~cap_t2_c.thread.isin(mc_ids)] if mc_ids else cap_t2_c

    by_mode = {}
    for m in ("comment", "author", "thread"):
        by_mode[m] = {}
        for model_key, col in (("vader", "sentiment_class"), ("roberta", "roberta_class")):
            vl = neg_rate_wmode(cap_t2_l, col, m)
            vc = neg_rate_wmode(cap_t2_c, col, m)
            vc_ex = neg_rate_wmode(cap_t2_c_ex, col, m)
            by_mode[m][model_key] = {
                "lib_neg_pct": round(vl, 1),
                "con_neg_pct": round(vc, 1),
                "diff_pp": round(vc - vl, 2),
                "con_neg_pct_after_exclude": round(vc_ex, 1),
                "diff_pp_after_exclude": round(vc_ex - vl, 2),
            }

    # 18-thread Conservative LOTO
    loto_diffs = {"vader": [], "roberta": []}
    vl_base = neg_rate_wmode(cap_t2_l, "sentiment_class", "comment")
    rl_base = neg_rate_wmode(cap_t2_l, "roberta_class", "comment")
    for tid in sorted(cap_t2_c["thread"].unique()):
        sub_ex = cap_t2_c[cap_t2_c.thread != tid]
        loto_diffs["vader"].append(round(neg_rate_wmode(sub_ex, "sentiment_class", "comment") - vl_base, 2))
        loto_diffs["roberta"].append(round(neg_rate_wmode(sub_ex, "roberta_class", "comment") - rl_base, 2))

    loto_summary = {
        k: {
            "n_threads": len(vals),
            "min_diff_pp": min(vals),
            "max_diff_pp": max(vals),
            "n_negative": sum(1 for v in vals if v < 0),
            "n_positive": sum(1 for v in vals if v > 0),
        }
        for k, vals in loto_diffs.items()
    }

    # Capitol T2 subset in 360-row blind audit
    rev_map = {str(r.comment): (str(r.human_class), str(r.note)) for r in review.itertuples()}
    cap_t2_rev = cap_t2[cap_t2.comment.isin(rev_map)].copy()
    cap_t2_rev["human_class"] = cap_t2_rev["comment"].map(lambda c: rev_map[str(c)][0])
    rev_l = cap_t2_rev[cap_t2_rev.community == "Liberal"]
    rev_c = cap_t2_rev[cap_t2_rev.community == "Conservative"]
    audit_subset = {
        "n_total": int(len(cap_t2_rev)),
        "n_L": int(len(rev_l)),
        "n_C": int(len(rev_c)),
        "human_neg_L": round(100.0 * (rev_l["human_class"] == "negative").mean(), 1) if len(rev_l) else None,
        "human_neg_C": round(100.0 * (rev_c["human_class"] == "negative").mean(), 1) if len(rev_c) else None,
        "vader_exact_agree": round(float((cap_t2_rev["sentiment_class"] == cap_t2_rev["human_class"]).mean()), 3) if len(cap_t2_rev) else None,
        "roberta_exact_agree": round(float((cap_t2_rev["roberta_class"] == cap_t2_rev["human_class"]).mean()), 3) if len(cap_t2_rev) else None,
    }

    # Curated Capitol T2 disagreement examples (reviewed rows first, never label unreviewed as "误判")
    dis_df = cap_t2[cap_t2["sentiment_class"] != cap_t2["roberta_class"]].copy()
    dis_df["reviewed"] = dis_df["comment"].isin(rev_map)
    dis_df["dist"] = (dis_df["text"].str.len() - 135).abs()
    dis_df = dis_df.sort_values(["reviewed", "dist", "comment"], ascending=[False, True, True]).head(16)
    dis_examples = []
    for r in dis_df.itertuples():
        h_cls, h_note = rev_map.get(str(r.comment), ("", ""))
        dis_examples.append({
            "comment": str(r.comment),
            "community": str(r.community),
            "date": str(r.date),
            "vader_class": str(r.sentiment_class),
            "roberta_class": str(r.roberta_class),
            "reviewed": bool(r.comment in rev_map),
            "human_class": h_cls,
            "note": h_note,
            "text": str(r.text)[:300],
        })

    return {
        "eligible_pairs_count": len(pairs),
        "opposite_sign_count": sum(1 for x in pairs if x["opposite_sign"]),
        "all_eligible_pairs": pairs,
        "capitol_t2_detail": {
            "n_L": int(len(cap_t2_l)),
            "n_C": int(len(cap_t2_c)),
            "n_C_after_exclude": int(len(cap_t2_c_ex)),
            "mcconnell_thread_ids": mc_ids,
            "by_wmode": by_mode,
            "loto_conservative": loto_summary,
            "audit_subset": audit_subset,
            "disagreements": dis_examples,
        },
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--repredict",
        action="store_true",
        help="Re-run Twitter-RoBERTa inference even if roberta_class/roberta_score already exist.",
    )
    parser.add_argument("--mc-runs", type=int, default=10000)
    args = parser.parse_args()

    t0 = time.time()
    comments = pd.read_parquet(P / "comments.parquet")
    review = pd.read_csv(P / "sentiment_review.csv", dtype=str).fillna("")
    topics_map = {int(t["id"]): str(t["name"]) for t in json.loads((P / "topics.json").read_text(encoding="utf-8"))}
    n_rev = len(review)

    has_cached = (
        "roberta_class" in comments.columns
        and "roberta_score" in comments.columns
        and comments["roberta_class"].notna().all()
        and (comments["roberta_class"].astype(str).str.strip() != "").all()
        and comments["roberta_score"].notna().all()
    )
    if args.repredict or not has_cached:
        import torch
        from transformers import AutoModelForSequenceClassification, AutoTokenizer

        device = torch.device("mps" if torch.backends.mps.is_available() else "cpu")
        print(f"Loading {MODEL_NAME} on {device}...", flush=True)
        tokenizer = AutoTokenizer.from_pretrained(MODEL_NAME)
        model = AutoModelForSequenceClassification.from_pretrained(MODEL_NAME).to(device)
        preds, scores = predict_all(comments["text"].tolist(), tokenizer, model, device, batch_size=64)
        comments["roberta_class"] = preds
        comments["roberta_score"] = scores
        comments.to_parquet(P / "comments.parquet", index=False)
        print(f"Predicted {len(comments)} comments in {time.time() - t0:.1f}s", flush=True)
    else:
        print(f"Reusing cached RoBERTa predictions for {len(comments)} comments.", flush=True)

    # Exact Monte Carlo inclusion probabilities for thread round-robin sampling
    pi_map = estimate_round_robin_pi(comments, target_n=n_rev // 12, runs=args.mc_runs, seed=2026)
    print(f"Computed {args.mc_runs}x Rao-Blackwell round-robin pi_hat in {time.time() - t0:.1f}s", flush=True)

    pop_counts = comments.groupby(["event", "community", "sentiment_class"]).size().to_dict()
    rev_counts = review.groupby(["event", "community", "vader_class"]).size().to_dict()
    strata_weights = {k: pop_counts[k] / rev_counts[k] for k in rev_counts}

    merged = review.merge(
        comments[["comment", "sentiment", "sentiment_class", "roberta_class", "roberta_score"]],
        on="comment",
        how="left",
    )
    if merged["roberta_class"].isna().any():
        raise RuntimeError("Missing RoBERTa predictions for reviewed comments")

    merged["stratum_weight"] = [
        strata_weights[(r.event, r.community, r.vader_class)] for r in merged.itertuples()
    ]
    merged["pi_hat"] = [
        pi_map[(str(r.event), str(r.community), str(r.vader_class), str(r.thread))]
        for r in merged.itertuples()
    ]
    merged["mc_ht_weight"] = 1.0 / merged["pi_hat"]

    vader_eval = evaluate_model(merged, "vader_class")
    roberta_eval = evaluate_model(merged, "roberta_class")

    weight_diagnostics = {
        "mc_runs": args.mc_runs,
        "method": "Rao-Blackwell conditional expectation (k_t / m_t) over thread-order permutations",
        "min_pi_hat": round(float(merged["pi_hat"].min()), 5),
        "max_pi_hat": round(float(merged["pi_hat"].max()), 5),
        "max_weight_ratio": round(float(merged["mc_ht_weight"].max() / merged["mc_ht_weight"].min()), 2),
        "vader_diff_ht_minus_stratum_pp": round(
            100.0 * (vader_eval["weighted_exact_agreement_rate"] - vader_eval["stratum_weighted_exact_agreement_rate"]), 2
        ),
        "roberta_diff_ht_minus_stratum_pp": round(
            100.0 * (roberta_eval["weighted_exact_agreement_rate"] - roberta_eval["stratum_weighted_exact_agreement_rate"]), 2
        ),
    }

    cases = []
    for bucket, pred in [
        ("roberta_fixed_vader", lambda r: r.vader_class != r.human_class and r.roberta_class == r.human_class),
        ("vader_fixed_roberta", lambda r: r.vader_class == r.human_class and r.roberta_class != r.human_class),
        ("both_wrong", lambda r: r.vader_class != r.human_class and r.roberta_class != r.human_class),
    ]:
        rows = [r for r in merged.itertuples() if pred(r)]
        rows.sort(key=lambda r: (abs(len(str(r.text)) - 135), str(r.comment)))
        for r in rows[:8]:
            cases.append({
                "bucket": bucket,
                "comment": str(r.comment),
                "event": str(r.event),
                "community": str(r.community),
                "vader_class": str(r.vader_class),
                "vader_score": float(r.sentiment),
                "roberta_class": str(r.roberta_class),
                "roberta_score": float(r.roberta_score),
                "human_class": str(r.human_class),
                "note": str(r.note),
                "text": str(r.text)[:360],
            })

    dist = {}
    for ev in ("election", "capitol"):
        dist[ev] = {}
        for side in ("Liberal", "Conservative"):
            sub = comments[(comments.event == ev) & (comments.community == side)]
            dist[ev][side] = {
                "n": int(len(sub)),
                "vader": {c: int((sub.sentiment_class == c).sum()) for c in CLASSES},
                "roberta": {c: int((sub.roberta_class == c).sum()) for c in CLASSES},
                "model_agreement_rate": round(float((sub.sentiment_class == sub.roberta_class).mean()), 4),
            }

    model_divergence = build_model_divergence(comments, review, topics_map)

    payload = {
        "model_name": MODEL_NAME,
        "corpus_size": int(len(comments)),
        "corpus_vader_roberta_agreement": round(float((comments.sentiment_class == comments.roberta_class).mean()), 4),
        "sampling_note": (
            f"复核集按 event × community × vader_class 12 层每层按帖轮询分散抽取 "
            f"{n_rev // 12} 条（共 {n_rev} 条，单人盲标隐藏算法标签与社区来源）。"
            f"精确轮询抽样导致小帖评论入样概率高于大帖，故采用 {args.mc_runs:,} 次蒙特卡洛 Rao-Blackwell 估计入样概率 π̂ 计算 Horvitz-Thompson 权重（1/π̂），"
            "并同时保留简化层权重（N_h/n_h）作对照。"
        ),
        "weight_diagnostics": weight_diagnostics,
        "models": {
            "vader": vader_eval,
            "roberta": roberta_eval,
        },
        "corpus_distributions": dist,
        "model_divergence": model_divergence,
        "review_cases": cases,
    }
    out_path = P / "sentiment_model_comparison.json"
    out_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")

    print("\n=== SUMMARY ===")
    for name, res in [("VADER", vader_eval), ("RoBERTa", roberta_eval)]:
        print(
            f"{name:8s} exact={res['exact_agreement']}/{n_rev} ({res['exact_agreement_rate']*100:.1f}%) "
            f"ht_w={res['weighted_exact_agreement_rate']*100:.1f}% "
            f"st_w={res['stratum_weighted_exact_agreement_rate']*100:.1f}% "
            f"macro_f1={res['macro_f1_clear']:.3f} "
            f"pos_prec={res['by_class']['positive']['precision_all']*100:.1f}%"
        )
    print("Weight diagnostics:", json.dumps(weight_diagnostics, ensure_ascii=False))
    print(f"Model divergence: {model_divergence['opposite_sign_count']}/{model_divergence['eligible_pairs_count']} opposite sign pairs")
    print(f"Capitol T2 LOTO: {json.dumps(model_divergence['capitol_t2_detail']['loto_conservative'])}")
    print(f"Capitol T2 audit subset (38): {json.dumps(model_divergence['capitol_t2_detail']['audit_subset'])}")
    print(f"Saved {out_path.name} ({out_path.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
