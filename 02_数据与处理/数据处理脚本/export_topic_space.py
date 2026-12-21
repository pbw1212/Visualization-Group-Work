"""Export canonical NMF term weights, topic similarity, and 2D t-SNE thread coordinates."""
import json
from pathlib import Path

import duckdb
import joblib
import numpy as np
from sklearn.manifold import TSNE
from sklearn.metrics import silhouette_score

P = Path(__file__).resolve().parents[1] / "处理后数据"


def main():
    bundle = joblib.load(P / "topic_model.joblib")
    vectorizer = bundle["vectorizer"]
    nmf = bundle["model"]
    vocab = vectorizer.get_feature_names_out()

    review = json.loads((P / "topic_review.json").read_text(encoding="utf-8"))
    raw_to_can = {int(k): int(v) for k, v in review["raw_to_canonical_map"].items() if int(k) != 0}
    can_to_raw = {v: k for k, v in raw_to_can.items()}
    if sorted(can_to_raw) != list(range(1, 11)):
        raise RuntimeError(f"Expected canonical topic IDs 1..10, got {sorted(can_to_raw)}")

    H_can = np.vstack([nmf.components_[can_to_raw[cid] - 1] for cid in range(1, 11)])
    topic_terms = {}
    for idx, cid in enumerate(range(1, 11)):
        comp = H_can[idx]
        top_idx = comp.argsort()[-12:][::-1]
        max_w = float(comp[top_idx[0]]) or 1.0
        topic_terms[str(cid)] = [
            {"word": str(vocab[i]), "weight": round(float(comp[i] / max_w), 4)}
            for i in top_idx
        ]

    H_norm = H_can / np.maximum(np.linalg.norm(H_can, axis=1, keepdims=True), 1e-12)
    sim_mat = H_norm @ H_norm.T
    topic_similarity = [[round(float(v), 4) for v in row] for row in sim_mat]

    with duckdb.connect() as db:
        articles = db.read_parquet(str(P / "articles_topics.parquet")).df()
        threads = db.read_parquet(str(P / "threads.parquet")).df()

    merged = threads.merge(
        articles[["article_id", "text", "topic", "topic_confidence"]],
        on="article_id",
        suffixes=("", "_art"),
    )
    if len(merged) != len(threads):
        raise RuntimeError(f"Thread-article join mismatch: {len(merged)} vs {len(threads)}")

    X = vectorizer.transform(merged["text"].fillna(""))
    W_raw = nmf.transform(X)
    W_can = np.column_stack([W_raw[:, can_to_raw[cid] - 1] for cid in range(1, 11)])
    row_sums = np.maximum(W_can.sum(axis=1, keepdims=True), 1e-12)
    W_prob = W_can / row_sums
    max_scores = W_can.max(axis=1)
    confidences = max_scores / row_sums.ravel()

    pred_topic = W_can.argmax(axis=1) + 1
    pred_topic[(X.getnnz(axis=1) == 0) | (confidences < 0.18) | (merged["text"].str.len().to_numpy() < 150)] = 0
    matched = int((pred_topic == merged["topic"].to_numpy()).sum())
    max_conf_diff = float(np.max(np.abs(confidences - merged["topic_confidence"].to_numpy())))
    if matched != len(merged) or max_conf_diff > 1e-4:
        raise RuntimeError(f"NMF reproduction drift: {matched}/{len(merged)}, max_conf_diff={max_conf_diff}")

    coords = TSNE(
        n_components=2,
        perplexity=35,
        init="pca",
        learning_rate="auto",
        random_state=42,
        metric="cosine",
    ).fit_transform(W_prob + 1e-6)

    mask = merged["topic"].to_numpy() > 0
    sil = float(silhouette_score(coords[mask], merged["topic"].to_numpy()[mask]))

    max_x = float(np.max(np.abs(coords[:, 0]))) or 1.0
    max_y = float(np.max(np.abs(coords[:, 1]))) or 1.0
    nx = coords[:, 0] / max_x
    ny = coords[:, 1] / max_y

    thread_entries = {}
    for i, row in enumerate(merged.itertuples()):
        probs = W_prob[i]
        top2_idx = probs.argsort()[-2:][::-1]
        top2 = [[int(t + 1), round(float(probs[t]), 4)] for t in top2_idx]
        thread_entries[str(row.thread)] = {
            "x": round(float(nx[i]), 4),
            "y": round(float(ny[i]), 4),
            "confidence": round(float(confidences[i]), 4),
            "top2": top2,
        }

    payload = {
        "method": "t-SNE (cosine, perplexity=35, init=pca, seed=42)",
        "silhouette": round(sil, 3),
        "thread_count": len(thread_entries),
        "topic_terms": topic_terms,
        "topic_similarity": topic_similarity,
        "threads": thread_entries,
    }
    out_path = P / "topic_projection.json"
    out_path.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(
        f"Exported {out_path.name}: {len(thread_entries)} threads, "
        f"reproduction={matched}/{len(merged)}, max_conf_diff={max_conf_diff:.6f}, "
        f"silhouette={sil:.3f}, size={out_path.stat().st_size} bytes"
    )


if __name__ == "__main__":
    main()
