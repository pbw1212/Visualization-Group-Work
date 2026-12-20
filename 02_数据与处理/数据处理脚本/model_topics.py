"""Fit the two communities in one reproducible TF-IDF/NMF topic space."""
import json
import re
from pathlib import Path
from collections import Counter
import numpy as np
import pandas as pd
from sklearn.decomposition import NMF
from sklearn.feature_extraction.text import TfidfVectorizer, ENGLISH_STOP_WORDS
import joblib

ROOT = Path(__file__).resolve().parents[1]
P = ROOT / "处理后数据"


def main():
    articles = pd.read_parquet(P / "articles.parquet")
    # The original archive includes repeated site navigation and lengthy footers.
    # Learn repeated sentences from each publisher without using political labels.
    boundaries = re.compile(r"(?<=[.!?])\s+")
    junk = re.compile(r"all rights reserved|privacy policy|cookie policy|subscribe|newsletter|"
                      r"sign in|sign up|follow us|personal information|terms of use|"
                      r"advertisement|click here|©|copyright|delivered straight to your inbox", re.I)
    domain_count = Counter(articles.domain)
    sentence_counts = Counter()
    split_texts = []
    for row in articles.itertuples():
        parts = boundaries.split(row.text[:45000])
        split_texts.append(parts)
        keys = {re.sub(r"\W+", " ", p.lower()).strip() for p in parts if 20 <= len(p) <= 600}
        sentence_counts.update((row.domain, key) for key in keys)
    filtered = []
    for domain, parts in zip(articles.domain, split_texts):
        retained = []
        for part in parts:
            key = re.sub(r"\W+", " ", part.lower()).strip()
            if junk.search(part) or sentence_counts[(domain, key)] >= max(5, .05 * domain_count[domain]):
                continue
            retained.append(part)
        filtered.append(" ".join(retained)[:14000])
    articles["text"] = filtered
    cohort = articles[articles.text.str.len() >= 150].copy()
    cohort["month"] = cohort.date.str[:7]
    # Use the same monthly cap per community; retain all smaller strata.
    sample = []
    for _, group in cohort.groupby(["community", "month"]):
        group = group.drop_duplicates("content_key")
        # Cap large publisher strata so a single site cannot dominate topic fitting.
        group = pd.concat([g.sample(min(220, len(g)), random_state=42) for _, g in group.groupby("domain")])
        sample.append(group.sample(min(1800, len(group)), random_state=42))
    training = pd.concat(sample).drop_duplicates("content_key")
    stop = set(ENGLISH_STOP_WORDS) | {"said", "says", "new", "year", "years", "people",
              "time", "would", "could", "like", "also", "just", "read", "article",
              "news", "click", "copyright", "fox", "subscribe", "sign", "newsletter",
              "according", "told", "get", "today", "related", "photo", "image", "images",
              "facebook", "twitter", "instagram", "rights", "reserved", "nexstar", "media",
              "login", "website", "email", "cookies", "user", "advertising", "manage",
              "washington times", "mr", "ms", "mrs", "amp", "http", "https", "com"}
    vectorizer = TfidfVectorizer(stop_words=sorted(stop), ngram_range=(1, 2),
                                token_pattern=r"(?u)\b[a-z][a-z'-]{2,}\b",
                                min_df=8, max_df=.55, max_features=14000, sublinear_tf=True,
                                strip_accents="unicode")
    texts = training.text.tolist()
    x = vectorizer.fit_transform(texts)
    vocabulary = vectorizer.get_feature_names_out()
    results, models = [], {}
    for k in (8, 12, 16):
        fitted = []
        keyword_sets = []
        for seed in (42, 43):
            model = NMF(n_components=k, init="nndsvdar", random_state=seed,
                        max_iter=160, tol=.0007, alpha_W=0, alpha_H=0)
            weights = model.fit_transform(x)
            words = [set(vocabulary[component.argsort()[-12:]]) for component in model.components_]
            fitted.append(model)
            keyword_sets.append(words)
        similarities = [max(len(a & b) / len(a | b) for b in keyword_sets[1]) for a in keyword_sets[0]]
        distinctness = np.mean([len(a & b) / len(a | b) for i, a in enumerate(keyword_sets[0])
                                for b in keyword_sets[0][i + 1:]])
        results.append({"k": k, "error": float(fitted[0].reconstruction_err_),
                        "mean_best_jaccard": float(np.mean(similarities)),
                        "mean_within_overlap": float(distinctness), "training_rows": len(training)})
        models[k] = fitted[0]
        print(results[-1], flush=True)
    # Prefer stability with distinct topics, subject to compact dashboard capacity.
    selected = max(results, key=lambda m: m["mean_best_jaccard"] - .5 * m["mean_within_overlap"])["k"]
    model = models[selected]
    print("selected", selected, flush=True)
    all_x = vectorizer.transform(articles.text)
    transformed = model.transform(all_x)
    scores = transformed.max(axis=1)
    proportions = scores / np.maximum(transformed.sum(axis=1), 1e-12)
    topics = transformed.argmax(axis=1) + 1
    topics[(all_x.getnnz(axis=1) == 0) | (proportions < .18) | (articles.text.str.len().to_numpy() < 150)] = 0
    articles["topic"] = topics
    articles["topic_confidence"] = proportions
    articles.to_parquet(P / "articles_topics.parquet", index=False)
    descriptions = [{"id": 0, "name": "未归类", "words": [], "representatives": []}]
    for idx, component in enumerate(model.components_, 1):
        words = list(vocabulary[component.argsort()[-14:][::-1]])
        # Representative articles from distinct contents, sorted by normalized topic weight.
        ranked = articles[articles.topic == idx].copy()
        ranked = ranked.sort_values("topic_confidence", ascending=False).drop_duplicates("content_key")
        reps = [{"article_id": r.article_id, "date": r.date, "community": r.community,
                 "excerpt": r.text[:550], "domain": r.domain} for r in ranked.head(5).itertuples()]
        descriptions.append({"id": idx, "name": " / ".join(words[:2]), "words": words,
                             "representatives": reps})
        print(idx, " | ".join(words[:10]), flush=True)
    joblib.dump({"vectorizer": vectorizer, "model": model}, P / "topic_model.joblib")
    (P / "topics.json").write_text(json.dumps(descriptions, ensure_ascii=False, indent=2), encoding="utf-8")
    (P / "topic_audit.json").write_text(json.dumps({"candidates": results, "selected": selected,
                                                 "training_size": len(training),
                                                 "sampling": "per community/month/domain cap 220; community/month cap 1800; content deduplicated",
                                                 "cleaning": "repeated publisher sentences removed, boilerplate patterns removed, 14000-character cap",
                                                 "threshold": .18}, indent=2), encoding="utf-8")


if __name__ == "__main__":
    main()
