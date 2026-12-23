"""Validate NMF topic stability (25x 80% bootstrap), confidence tails, and comment-topic drift.

Outputs 02_数据与处理/处理后数据/topic_validation.json.
"""
import json
from pathlib import Path
import re
import time

import joblib
import numpy as np
import pandas as pd
from scipy.optimize import linear_sum_assignment
from sklearn.decomposition import NMF
from sklearn.feature_extraction.text import ENGLISH_STOP_WORDS, TfidfVectorizer

from model_topics import EXTRA_STOP

ROOT = Path(__file__).resolve().parents[1]
P = ROOT / "处理后数据"
EVENTS = ("election", "capitol")


def build_training_corpus(articles_topics: pd.DataFrame) -> pd.DataFrame:
    """Reproduce model_topics.py balanced community/month/domain training corpus."""
    cohort = articles_topics[articles_topics.text.str.len() >= 150].copy()
    cohort["month"] = cohort.date.str[:7]
    sample = []
    for _, group in cohort.groupby(["community", "month"]):
        group = group.drop_duplicates("content_key")
        group = pd.concat([g.sample(min(220, len(g)), random_state=42) for _, g in group.groupby("domain")])
        sample.append(group.sample(min(1800, len(group)), random_state=42))
    return pd.concat(sample).drop_duplicates("content_key")


def compute_shift_pp(df_shares: pd.DataFrame, topic_id: int) -> float | None:
    """Symmetric ±7-day Conservative share shift (percentage points)."""
    avail = set(df_shares.offset.unique())
    use = [i for i in range(1, 8) if i in avail and -i in avail]
    grp = df_shares[df_shares.community == "Conservative"]
    pre = grp[grp.offset.isin([-i for i in use])]
    post = grp[grp.offset.isin(use)]
    if len(pre) == 0 or len(post) == 0:
        return None
    return float(100.0 * ((post["topic_pred"] == topic_id).mean() - (pre["topic_pred"] == topic_id).mean()))


def main():
    t0 = time.time()
    articles = pd.read_parquet(P / "articles_topics.parquet")
    shares = pd.read_parquet(P / "shares.parquet")
    comments = pd.read_parquet(P / "comments.parquet")
    topics_meta = json.loads((P / "topics.json").read_text(encoding="utf-8"))
    topic_names = {int(t["id"]): str(t["name"]) for t in topics_meta if int(t["id"]) > 0}
    topic_words14 = {int(t["id"]): set(t["words"][:14]) for t in topics_meta if int(t["id"]) > 0}
    topic_words12 = {int(t["id"]): set(t["words"][:12]) for t in topics_meta if int(t["id"]) > 0}

    bundle = joblib.load(P / "topic_model.joblib")
    base_vec = bundle["vectorizer"]
    base_model = bundle["model"]
    base_vocab = base_vec.get_feature_names_out()
    base_vocab_idx = {w: i for i, w in enumerate(base_vocab)}
    k = base_model.n_components

    training = build_training_corpus(articles)
    print(f"Reconstructed training corpus: {len(training)} rows (k={k})", flush=True)

    # Prepare shares joined with cleaned article text
    art_text = articles[["article_id", "text"]].drop_duplicates("article_id")
    shares_txt = shares.merge(art_text, on="article_id", how="left")
    shares_txt["text"] = shares_txt["text"].fillna("")
    el_shares = shares_txt[shares_txt.event == "election"].copy()
    ca_shares = shares_txt[shares_txt.event == "capitol"].copy()
    unique_share_texts = shares_txt[["article_id", "text"]].drop_duplicates("article_id").reset_index(drop=True)
    aid_to_u = {str(r.article_id): i for i, r in unique_share_texts.iterrows()}
    u_lens = unique_share_texts["text"].str.len().to_numpy()
    el_idx = np.array([aid_to_u[str(a)] for a in el_shares["article_id"]])
    ca_idx = np.array([aid_to_u[str(a)] for a in ca_shares["article_id"]])

    # Canonical shifts on original model
    el_shares["topic_pred"] = el_shares["topic"]
    ca_shares["topic_pred"] = ca_shares["topic"]
    canon_el_t4 = compute_shift_pp(el_shares, 4)
    canon_ca_t10 = compute_shift_pp(ca_shares, 10)

    # 1) 25x 80% subsample bootstrap NMF retrains
    tok_re = re.compile(r"^[a-z]{3,}$")
    stop = sorted(w for w in ((set(ENGLISH_STOP_WORDS) | EXTRA_STOP) - {"not"}) if tok_re.match(w))
    rng = np.random.default_rng(2026)
    n_runs = 25
    subsample_n = int(round(0.8 * len(training)))

    # Normalize canonical topic vectors for cosine similarity matching across differing vocabularies
    base_h_norm = np.linalg.norm(base_model.components_, axis=1)
    cos_by_topic = {tid: [] for tid in range(1, k + 1)}
    jac_by_topic = {tid: [] for tid in range(1, k + 1)}
    el_t4_shifts = []
    ca_t10_shifts = []

    train_texts = training["text"].tolist()
    u_texts = unique_share_texts["text"].tolist()

    for run_i in range(n_runs):
        pick = rng.choice(len(train_texts), size=subsample_n, replace=False)
        sub_texts = [train_texts[idx] for idx in pick]
        vec = TfidfVectorizer(
            stop_words=stop,
            ngram_range=(1, 2),
            token_pattern=r"(?u)\b[a-z]{3,}(?:['-][a-z]+)*\b",
            min_df=8,
            max_df=0.55,
            max_features=14000,
            sublinear_tf=True,
            strip_accents="unicode",
        )
        x_sub = vec.fit_transform(sub_texts)
        nmf = NMF(
            n_components=k, init="nndsvdar", random_state=100 + run_i,
            max_iter=200, tol=0.0005, alpha_W=0, alpha_H=0,
        )
        nmf.fit_transform(x_sub)

        cur_vocab = vec.get_feature_names_out()
        # Shared-vocabulary cosine similarity matrix (k x k)
        shared_pairs = [(base_vocab_idx[w], j) for j, w in enumerate(cur_vocab) if w in base_vocab_idx]
        b_idx = np.array([p[0] for p in shared_pairs])
        c_idx = np.array([p[1] for p in shared_pairs])
        cur_h_norm = np.linalg.norm(nmf.components_, axis=1)
        dot_mat = base_model.components_[:, b_idx] @ nmf.components_[:, c_idx].T
        cos_mat = dot_mat / np.maximum(np.outer(base_h_norm, cur_h_norm), 1e-12)

        row_ind, col_ind = linear_sum_assignment(-cos_mat)
        inv_map = {}
        for r_i, c_i in zip(row_ind, col_ind):
            tid = int(r_i + 1)
            inv_map[int(c_i + 1)] = tid
            cos_by_topic[tid].append(float(cos_mat[r_i, c_i]))
            cur_w12 = set(cur_vocab[nmf.components_[c_i].argsort()[-12:]])
            bw = topic_words12[tid]
            jac_by_topic[tid].append(float(len(bw & cur_w12) / len(bw | cur_w12)))

        # Project event shares and compute Election T4 & Capitol T10 shifts
        ux = vec.transform(u_texts)
        uw = nmf.transform(ux)
        scores = uw.max(axis=1)
        props = scores / np.maximum(uw.sum(axis=1), 1e-12)
        raw_pred = uw.argmax(axis=1) + 1
        raw_pred[(ux.getnnz(axis=1) == 0) | (props < 0.18) | (u_lens < 150)] = 0
        mapped_pred = np.array([0 if p == 0 else inv_map[int(p)] for p in raw_pred])

        el_shares["topic_pred"] = mapped_pred[el_idx]
        ca_shares["topic_pred"] = mapped_pred[ca_idx]
        el_t4_shifts.append(compute_shift_pp(el_shares, 4))
        ca_t10_shifts.append(compute_shift_pp(ca_shares, 10))
        if (run_i + 1) % 5 == 0:
            print(f"Bootstrap {run_i + 1}/{n_runs} done ({time.time() - t0:.1f}s)", flush=True)

    per_topic_boot = []
    for tid in range(1, k + 1):
        cs = cos_by_topic[tid]
        js = jac_by_topic[tid]
        per_topic_boot.append({
            "id": tid,
            "name": topic_names[tid],
            "cosine_mean": round(float(np.mean(cs)), 3),
            "cosine_min": round(float(np.min(cs)), 3),
            "jaccard12_mean": round(float(np.mean(js)), 3),
            "jaccard12_min": round(float(np.min(js)), 3),
        })

    def shift_dist(vals, canon):
        arr = np.array([v for v in vals if v is not None], dtype=float)
        ps = np.percentile(arr, [25, 50, 75])
        sign_dir = 1 if canon >= 0 else -1
        return {
            "canonical_pp": round(float(canon), 1),
            "min_pp": round(float(arr.min()), 1),
            "p25_pp": round(float(ps[0]), 1),
            "p50_pp": round(float(ps[1]), 1),
            "p75_pp": round(float(ps[2]), 1),
            "max_pp": round(float(arr.max()), 1),
            "same_sign_runs": int(sum(1 for v in arr if v * sign_dir > 0)),
            "total_runs": int(len(arr)),
        }

    bootstrap_stability = {
        "n_runs": n_runs,
        "subsample_fraction": 0.8,
        "training_size_full": int(len(training)),
        "training_size_subsample": subsample_n,
        "seed": 2026,
        "mean_cosine_all_topics": round(float(np.mean([x["cosine_mean"] for x in per_topic_boot])), 3),
        "min_cosine_all_topics": round(float(np.min([x["cosine_min"] for x in per_topic_boot])), 3),
        "mean_jaccard12_all_topics": round(float(np.mean([x["jaccard12_mean"] for x in per_topic_boot])), 3),
        "per_topic": per_topic_boot,
        "key_shifts_conservative_sym7": {
            "election_t4": shift_dist(el_t4_shifts, canon_el_t4),
            "capitol_t10": shift_dist(ca_t10_shifts, canon_ca_t10),
        },
    }

    # 2) High vs low confidence article audit (10 high + 10 low per topic)
    art_dedup = articles[articles.topic > 0].drop_duplicates("content_key").copy()
    x_art = base_vec.transform(art_dedup["text"].tolist())
    w_art = base_model.transform(x_art)
    w_sum = np.maximum(w_art.sum(axis=1), 1e-12)
    w_prop = w_art / w_sum[:, None]
    part = np.sort(w_prop, axis=1)
    art_dedup["top1_share"] = part[:, -1]
    art_dedup["top1_minus_top2"] = part[:, -1] - part[:, -2]

    word_pat_re = re.compile(r"(?u)\b[a-z]{3,}(?:['-][a-z]+)*\b")
    conf_audit_topics = []
    for tid in range(1, k + 1):
        sub = art_dedup[art_dedup.topic == tid].sort_values("top1_share", ascending=False)
        q10, q50, q90 = np.percentile(sub["top1_share"], [10, 50, 90])
        kws = topic_words14[tid]
        hi10 = sub.head(10)
        lo10 = sub.tail(10)

        def group_stats(df_g):
            kw_hits = []
            for txt in df_g["text"].tolist():
                toks = set(word_pat_re.findall(str(txt).lower()))
                kw_hits.append(len(toks & kws) >= 2)
            return {
                "n": int(len(df_g)),
                "mean_top1_share": round(float(df_g["top1_share"].mean()), 3),
                "mean_margin_top1_top2": round(float(df_g["top1_minus_top2"].mean()), 3),
                "kw_ge2_hit_rate": round(float(np.mean(kw_hits)), 3) if kw_hits else 0.0,
                "examples": [
                    {
                        "date": str(r.date),
                        "domain": str(r.domain),
                        "confidence": round(float(r.top1_share), 3),
                        "snippet": re.sub(r"\s+", " ", str(r.text)).strip()[:120],
                    }
                    for r in df_g.head(2).itertuples()
                ],
            }

        conf_audit_topics.append({
            "id": tid,
            "name": topic_names[tid],
            "n_unique_articles": int(len(sub)),
            "conf_p10": round(float(q10), 3),
            "conf_p50": round(float(q50), 3),
            "conf_p90": round(float(q90), 3),
            "high10": group_stats(hi10),
            "low10": group_stats(lo10),
        })

    confidence_audit = {
        "overall_high_kw_ge2_rate": round(float(np.mean([x["high10"]["kw_ge2_hit_rate"] for x in conf_audit_topics])), 3),
        "overall_low_kw_ge2_rate": round(float(np.mean([x["low10"]["kw_ge2_hit_rate"] for x in conf_audit_topics])), 3),
        "overall_high_margin": round(float(np.mean([x["high10"]["mean_margin_top1_top2"] for x in conf_audit_topics])), 3),
        "overall_low_margin": round(float(np.mean([x["low10"]["mean_margin_top1_top2"] for x in conf_audit_topics])), 3),
        "per_topic": conf_audit_topics,
    }

    # 3) Article-vs-comment topic alignment / drift on all 5,777 comments
    xc = base_vec.transform(comments["text"].tolist())
    wc = base_model.transform(xc)
    nnz_c = xc.getnnz(axis=1)
    # Also project assigned thread articles to get true article NMF vectors for cosine similarity
    threads = pd.read_parquet(P / "threads.parquet")
    t_art = threads.merge(art_text, on="article_id", how="left")
    t_art["text"] = t_art["text"].fillna("")
    xt = base_vec.transform(t_art["text"].tolist())
    wt = base_model.transform(xt)
    wt_norm = wt / np.maximum(np.linalg.norm(wt, axis=1, keepdims=True), 1e-12)
    thread_vec_map = {str(tid): wt_norm[i] for i, tid in enumerate(t_art["thread"].tolist())}

    assigned = comments["topic"].to_numpy(dtype=int)
    text_lens = comments["text"].str.len().to_numpy()
    wc_norm = wc / np.maximum(np.linalg.norm(wc, axis=1, keepdims=True), 1e-12)
    ranks = np.argsort(-wc, axis=1) + 1  # descending 1..10

    kw_hit = np.zeros(len(comments), dtype=bool)
    cos_art = np.zeros(len(comments), dtype=float)
    for i, r in enumerate(comments.itertuples()):
        tid = int(r.topic)
        if tid > 0:
            kw_hit[i] = bool(set(r.tokens) & topic_words14[tid])
        if nnz_c[i] > 0 and str(r.thread) in thread_vec_map:
            cos_art[i] = float(np.dot(wc_norm[i], thread_vec_map[str(r.thread)]))

    def align_stats(mask: np.ndarray) -> dict:
        m_valid = mask & (assigned > 0)
        n_tot = int(m_valid.sum())
        if n_tot == 0:
            return {"n": 0}
        m_cov = m_valid & (nnz_c > 0)
        n_cov = int(m_cov.sum())
        top1_eq = (ranks[:, 0] == assigned) & m_cov
        top2_eq = ((ranks[:, 0] == assigned) | (ranks[:, 1] == assigned)) & m_cov
        top3_eq = ((ranks[:, 0] == assigned) | (ranks[:, 1] == assigned) | (ranks[:, 2] == assigned)) & m_cov
        return {
            "n": n_tot,
            "nonzero_vocab_n": n_cov,
            "nonzero_vocab_rate": round(n_cov / n_tot, 3),
            "argmax_match_rate_among_nonzero": round(float(top1_eq.sum() / n_cov), 3) if n_cov else None,
            "top2_match_rate_among_nonzero": round(float(top2_eq.sum() / n_cov), 3) if n_cov else None,
            "top3_match_rate_among_nonzero": round(float(top3_eq.sum() / n_cov), 3) if n_cov else None,
            "kw14_hit_rate": round(float(kw_hit[m_valid].mean()), 3),
            "mean_cosine_to_article": round(float(cos_art[m_cov].mean()), 3) if n_cov else None,
        }

    is_sub = (text_lens >= 80) & (nnz_c >= 3)
    by_topic_align = []
    for tid in range(1, k + 1):
        mt = assigned == tid
        by_topic_align.append({
            "id": tid,
            "name": topic_names[tid],
            "all_comments": align_stats(mt),
            "substantive_comments": align_stats(mt & is_sub),
        })

    comment_topic_alignment = {
        "note": (
            "评论默认继承所属新闻主题。此处直接用同一 TF-IDF+NMF 模型投影评论并核查 Top-14 关键词命中率；"
            "因短评论（如 'lol'、'source?'）缺少主题实词，同时报告全部评论与长实词评论（≥80 字符且命中词表 ≥3 词）两套口径。"
        ),
        "all_comments": align_stats(np.ones(len(comments), dtype=bool)),
        "short_comments": align_stats(text_lens < 80),
        "substantive_comments": align_stats(is_sub),
        "by_topic": by_topic_align,
    }

    payload = {
        "bootstrap_stability": bootstrap_stability,
        "confidence_audit": confidence_audit,
        "comment_topic_alignment": comment_topic_alignment,
    }
    out_path = P / "topic_validation.json"
    out_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")

    print("\n=== TOPIC VALIDATION SUMMARY ===")
    print(f"25x Bootstrap: mean_cos={bootstrap_stability['mean_cosine_all_topics']} "
          f"min_cos={bootstrap_stability['min_cosine_all_topics']} "
          f"mean_jac12={bootstrap_stability['mean_jaccard12_all_topics']}")
    print("Key shifts:", json.dumps(bootstrap_stability["key_shifts_conservative_sym7"], ensure_ascii=False))
    print(f"Confidence audit: high kw>=2 {confidence_audit['overall_high_kw_ge2_rate']} vs low {confidence_audit['overall_low_kw_ge2_rate']}")
    print("Comment alignment (all):", json.dumps(comment_topic_alignment["all_comments"], ensure_ascii=False))
    print("Comment alignment (substantive):", json.dumps(comment_topic_alignment["substantive_comments"], ensure_ascii=False))
    print(f"Saved {out_path.name} ({out_path.stat().st_size} bytes) in {time.time() - t0:.1f}s")


if __name__ == "__main__":
    main()
