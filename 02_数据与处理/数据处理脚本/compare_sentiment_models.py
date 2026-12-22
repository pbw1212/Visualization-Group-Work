"""Compare VADER baseline vs Twitter-RoBERTa sentiment model against the stratified blind audit."""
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
    id2label = {int(k): str(v).lower() for k, v in model.config.id2label.items()}
    preds = []
    scores = []
    model.eval()
    with torch.no_grad():
        for i in range(0, len(texts), batch_size):
            batch = [preprocess_for_roberta(t) for t in texts[i:i + batch_size]]
            enc = tokenizer(
                batch,
                padding=True,
                truncation=True,
                max_length=256,
                return_tensors="pt",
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


def evaluate_model(df_eval: pd.DataFrame, pred_col: str, strata_weights: dict):
    total = len(df_eval)
    exact_hits = (df_eval[pred_col] == df_eval["human_class"]).to_numpy()
    exact_agree = int(exact_hits.sum())

    w = df_eval["stratum_weight"].to_numpy()
    weighted_exact = float(np.sum(w * exact_hits) / np.sum(w))

    clear = df_eval[df_eval["human_class"].isin(CLASSES)].copy()
    clear_hits = (clear[pred_col] == clear["human_class"]).to_numpy()
    clear_agree = int(clear_hits.sum())
    wc = clear["stratum_weight"].to_numpy()
    weighted_clear = float(np.sum(wc * clear_hits) / np.sum(wc))

    by_class = {}
    confusion = {}
    f1s = []
    for cls in CLASSES:
        sub_all = df_eval[df_eval[pred_col] == cls]
        hit_all = int((sub_all["human_class"] == cls).sum())
        prec_all = float(hit_all / len(sub_all)) if len(sub_all) else 0.0

        # Stratified HT estimate of precision among comments predicted as cls
        w_sub = sub_all["stratum_weight"].to_numpy()
        w_hit = (sub_all["human_class"] == cls).to_numpy()
        w_prec = float(np.sum(w_sub * w_hit) / np.sum(w_sub)) if len(sub_all) else 0.0

        # 3-class clear subset Precision / Recall / F1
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
            "weighted_precision_all": round(w_prec, 4),
            "clear_tp": tp,
            "clear_fp": fp,
            "clear_fn": fn,
            "clear_precision": round(p_c, 4),
            "clear_recall": round(r_c, 4),
            "clear_f1": round(f1_c, 4),
        }
        cnt = Counter(sub_all["human_class"])
        confusion[cls] = {h: int(cnt[h]) for h in ALL_HUMAN_COLS}

    # Error counts by context flag / error tag among disagreements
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
        "weighted_exact_agreement_rate": round(weighted_exact, 4),
        "clear_total": int(len(clear)),
        "clear_agreement": clear_agree,
        "clear_agreement_rate": round(clear_agree / len(clear), 4),
        "weighted_clear_agreement_rate": round(weighted_clear, 4),
        "macro_f1_clear": round(float(np.mean(f1s)), 4),
        "by_class": by_class,
        "confusion_matrix": confusion,
        "error_types_on_disagreement": dict(err_cnt.most_common()),
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--repredict",
        action="store_true",
        help="Re-run Twitter-RoBERTa inference even if roberta_class/roberta_score already exist.",
    )
    args = parser.parse_args()

    t0 = time.time()
    comments = pd.read_parquet(P / "comments.parquet")
    review = pd.read_csv(P / "sentiment_review.csv", dtype=str).fillna("")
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

    # Stratum population counts for HT inverse-probability weights (stratified by event × community × vader_class)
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
        strata_weights[(r.event, r.community, r.vader_class)]
        for r in merged.itertuples()
    ]

    vader_eval = evaluate_model(merged, "vader_class", strata_weights)
    roberta_eval = evaluate_model(merged, "roberta_class", strata_weights)

    # Collect curated review disagreement cases for UI inspection drawer
    cases = []
    for bucket, pred in [
        ("roberta_fixed_vader", lambda r: r.vader_class != r.human_class and r.roberta_class == r.human_class),
        ("vader_fixed_roberta", lambda r: r.vader_class == r.human_class and r.roberta_class != r.human_class),
        ("both_wrong", lambda r: r.vader_class != r.human_class and r.roberta_class != r.human_class),
    ]:
        rows = [r for r in merged.itertuples() if pred(r)]
        # Prefer shorter readable examples first, ensuring deterministic ordering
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

    # Corpus-level distribution agreement between VADER and RoBERTa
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

    payload = {
        "model_name": MODEL_NAME,
        "corpus_size": int(len(comments)),
        "corpus_vader_roberta_agreement": round(float((comments.sentiment_class == comments.roberta_class).mean()), 4),
        "sampling_note": (
            f"复核集按 event × community × vader_class 12 层每层按帖轮询分散抽取 "
            f"{n_rev // 12} 条（共 {n_rev} 条，单人盲标隐藏算法标签与社区来源）；"
            "加权指标按各层总体规模 / 层内样本数逆概率还原。RoBERTa 的加权指标系基于同一 VADER 分层样本的 HT 估计，供相对比较参考。"
        ),
        "models": {
            "vader": vader_eval,
            "roberta": roberta_eval,
        },
        "corpus_distributions": dist,
        "review_cases": cases,
    }
    out_path = P / "sentiment_model_comparison.json"
    out_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")

    print("\n=== SUMMARY ===")
    for name, res in [("VADER", vader_eval), ("RoBERTa", roberta_eval)]:
        print(
            f"{name:8s} exact={res['exact_agreement']}/{n_rev} ({res['exact_agreement_rate']*100:.1f}%) "
            f"w_exact={res['weighted_exact_agreement_rate']*100:.1f}% "
            f"clear={res['clear_agreement']}/{res['clear_total']} ({res['clear_agreement_rate']*100:.1f}%) "
            f"macro_f1={res['macro_f1_clear']:.3f} "
            f"pos_prec={res['by_class']['positive']['precision_all']*100:.1f}% "
            f"neg_prec={res['by_class']['negative']['precision_all']*100:.1f}%"
        )
    print(f"Saved {out_path.name} ({out_path.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
