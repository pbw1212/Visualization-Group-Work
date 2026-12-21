"""Fit the two communities in one reproducible TF-IDF/NMF topic space.

Includes generic domain-level repeated-sentence and 10-word shingle sidebar
filtering plus conversational stop-word expansion so late-crawled publisher
recommendations and generic commentary words do not degenerate topic quality.
"""
from collections import Counter
import json
from pathlib import Path
import re

import joblib
import numpy as np
import pandas as pd
from sklearn.decomposition import NMF
from sklearn.feature_extraction.text import ENGLISH_STOP_WORDS, TfidfVectorizer

ROOT = Path(__file__).resolve().parents[1]
P = ROOT / "处理后数据"

TRAILING_RECOMMEND_RE = re.compile(r"\bTOP STORIES\b.*$", re.DOTALL)
INLINE_BOILERPLATE_RE = re.compile(
    r"(?:SEE ALSO:|READ MORE:|MORE STORIES:|TRENDING NOW:|SUGGESTED FOR YOU:)\s+[^.!?\n]{0,260}",
    re.IGNORECASE,
)
SENTENCE_BOUNDARY_RE = re.compile(r"(?<=[.!?])\s+")
JUNK_RE = re.compile(
    r"all rights reserved|privacy policy|cookie policy|subscribe|newsletter|"
    r"sign in|sign up|follow us|personal information|terms of use|"
    r"advertisement|click here|©|copyright|delivered straight to your inbox|"
    r"your account has been created|find your bookmarks|discover thomson",
    re.IGNORECASE,
)

EXTRA_STOP = {
    "said", "says", "new", "year", "years", "people", "time", "would", "could", "like", "also",
    "just", "read", "article", "news", "click", "copyright", "fox", "subscribe", "sign",
    "newsletter", "according", "told", "get", "today", "related", "photo", "image", "images",
    "facebook", "twitter", "instagram", "rights", "reserved", "nexstar", "media", "login",
    "website", "email", "cookies", "user", "advertising", "manage", "mr", "ms", "mrs", "amp",
    "http", "https", "com",
    "think", "know", "don", "didn", "doesn", "isn", "wasn", "weren", "won", "wouldn", "couldn",
    "shouldn", "hasn", "haven", "does", "did", "doing", "done", "really", "want", "wanted",
    "wants", "going", "gonna", "way", "ways", "good", "things", "thing", "say", "saying",
    "make", "making", "made", "come", "comes", "came", "coming", "let", "got", "getting",
    "lot", "lots", "sure", "look", "looking", "looks", "looked", "actually", "need", "needs",
    "needed", "feel", "feels", "feeling", "trying", "try", "tried", "tell", "telling", "ask",
    "asked", "mean", "means", "pretty", "maybe", "probably", "right", "day", "days", "big",
    "little", "great", "better", "best", "long", "old", "man", "kind", "bit", "yes", "yeah",
    "okay", "use", "used", "using", "work", "working", "works", "went", "take", "taking",
    "took", "give", "giving", "gave", "keep", "keeping", "kept", "believe", "thought",
    "point", "fact", "away", "far", "simply", "certainly", "clearly", "course", "case",
    "place", "part", "times", "week", "weeks", "month", "months", "ago", "recent", "recently",
    "story", "stories", "report", "reported", "reports", "video", "watch", "share", "comment",
    "comments", "post", "posted", "posts", "page", "site", "link", "source", "photos",
    "getty", "reuters", "cnn", "breitbart", "america", "american", "americans", "political",
    "politics", "country", "nation",
}


def clean_article_texts(articles):
    domain_count = Counter(articles.domain)
    sentence_counts = Counter()
    shingle_counts = Counter()
    split_texts = []
    truncated_blocks = 0

    for row in articles.itertuples():
        raw = str(row.text)[:45000]
        if row.domain == "washingtontimes":
            trimmed = TRAILING_RECOMMEND_RE.sub("", raw)
            if len(trimmed) < len(raw):
                truncated_blocks += 1
            raw = trimmed
        raw = INLINE_BOILERPLATE_RE.sub(" ", raw)
        parts = SENTENCE_BOUNDARY_RE.split(raw)
        split_texts.append(parts)

        keys = {re.sub(r"\W+", " ", p.lower()).strip() for p in parts if 20 <= len(p) <= 2500}
        sentence_counts.update((row.domain, k) for k in keys)

        # Generic 10-word sliding window check catches unpunctuated late-crawled sidebars.
        if domain_count[row.domain] >= 30:
            toks = raw.lower().split()
            shingles = {" ".join(toks[i:i + 10]) for i in range(0, max(0, len(toks) - 9), 5)}
            shingle_counts.update((row.domain, s) for s in shingles)

    bad_shingles = {
        (d, s) for (d, s), c in shingle_counts.items()
        if c >= max(8, 0.08 * domain_count[d])
    }

    filtered = []
    dropped_sentences = 0
    for domain, parts in zip(articles.domain, split_texts):
        thresh = max(4, 0.03 * domain_count[domain])
        retained = []
        for part in parts:
            key = re.sub(r"\W+", " ", part.lower()).strip()
            if JUNK_RE.search(part):
                continue
            if 20 <= len(part) <= 2500 and sentence_counts[(domain, key)] >= thresh:
                dropped_sentences += 1
                continue
            ptoks = part.lower().split()
            if len(ptoks) >= 10 and any(
                (domain, " ".join(ptoks[i:i + 10])) in bad_shingles
                for i in range(0, len(ptoks) - 9, 5)
            ):
                dropped_sentences += 1
                continue
            retained.append(part)
        filtered.append(" ".join(retained)[:14000])

    meta = {
        "truncated_blocks": truncated_blocks,
        "repeated_10word_shingles": len(bad_shingles),
        "dropped_sentences": dropped_sentences,
    }
    print("Cleaning stats:", json.dumps(meta), flush=True)
    return filtered, meta


def main():
    articles = pd.read_parquet(P / "articles.parquet")
    filtered, clean_meta = clean_article_texts(articles)
    articles["text"] = filtered

    cohort = articles[articles.text.str.len() >= 150].copy()
    cohort["month"] = cohort.date.str[:7]

    # Balanced community/month/domain sampling so one prolific publisher cannot dominate fitting.
    sample = []
    for _, group in cohort.groupby(["community", "month"]):
        group = group.drop_duplicates("content_key")
        group = pd.concat([g.sample(min(220, len(g)), random_state=42) for _, g in group.groupby("domain")])
        sample.append(group.sample(min(1800, len(group)), random_state=42))
    training = pd.concat(sample).drop_duplicates("content_key")

    tok_re = re.compile(r"^[a-z]{3,}$")
    stop = sorted(w for w in ((set(ENGLISH_STOP_WORDS) | EXTRA_STOP) - {"not"}) if tok_re.match(w))

    vectorizer = TfidfVectorizer(
        stop_words=stop,
        ngram_range=(1, 2),
        token_pattern=r"(?u)\b[a-z]{3,}(?:['-][a-z]+)*\b",
        min_df=8,
        max_df=0.55,
        max_features=14000,
        sublinear_tf=True,
        strip_accents="unicode",
    )
    x = vectorizer.fit_transform(training.text.tolist())
    vocabulary = vectorizer.get_feature_names_out()

    results, models = [], {}
    for k in (8, 10, 12, 16):
        fitted = []
        keyword_sets = []
        for seed in (42, 43):
            model = NMF(
                n_components=k, init="nndsvdar", random_state=seed,
                max_iter=200, tol=0.0005, alpha_W=0, alpha_H=0,
            )
            model.fit_transform(x)
            words = [set(vocabulary[component.argsort()[-12:]]) for component in model.components_]
            fitted.append(model)
            keyword_sets.append(words)
        similarities = [max(len(a & b) / len(a | b) for b in keyword_sets[1]) for a in keyword_sets[0]]
        distinctness = float(np.mean([
            len(a & b) / len(a | b)
            for i, a in enumerate(keyword_sets[0])
            for b in keyword_sets[0][i + 1:]
        ]))
        results.append({
            "k": k,
            "error": float(fitted[0].reconstruction_err_),
            "mean_best_jaccard": float(np.mean(similarities)),
            "mean_within_overlap": distinctness,
            "training_rows": len(training),
        })
        models[k] = fitted[0]
        print(results[-1], flush=True)

    selected = max(results, key=lambda m: m["mean_best_jaccard"] - 0.5 * m["mean_within_overlap"])["k"]
    model = models[selected]
    print("selected", selected, flush=True)

    all_x = vectorizer.transform(articles.text)
    transformed = model.transform(all_x)
    scores = transformed.max(axis=1)
    proportions = scores / np.maximum(transformed.sum(axis=1), 1e-12)
    topics = transformed.argmax(axis=1) + 1
    topics[(all_x.getnnz(axis=1) == 0) | (proportions < 0.18) | (articles.text.str.len().to_numpy() < 150)] = 0

    articles["topic"] = topics
    articles["topic_confidence"] = proportions
    articles.to_parquet(P / "articles_topics.parquet", index=False)

    descriptions = [{"id": 0, "name": "未归类", "words": [], "representatives": []}]
    for idx, component in enumerate(model.components_, 1):
        words = list(vocabulary[component.argsort()[-14:][::-1]])
        ranked = articles[articles.topic == idx].sort_values("topic_confidence", ascending=False).drop_duplicates("content_key")
        reps = [
            {
                "article_id": r.article_id,
                "date": r.date,
                "community": r.community,
                "excerpt": r.text[:550],
                "domain": r.domain,
            }
            for r in ranked.head(5).itertuples()
        ]
        descriptions.append({"id": idx, "name": " / ".join(words[:2]), "words": words, "representatives": reps})
        print(idx, int((topics == idx).sum()), " | ".join(words[:10]), flush=True)

    joblib.dump({"vectorizer": vectorizer, "model": model}, P / "topic_model.joblib")
    (P / "topics.json").write_text(json.dumps(descriptions, ensure_ascii=False, indent=2), encoding="utf-8")
    (P / "topic_audit.json").write_text(json.dumps({
        "candidates": results,
        "selected": selected,
        "training_size": len(training),
        "sampling": "per community/month/domain cap 220; community/month cap 1800; content deduplicated",
        "cleaning": "Washington Times TOP STORIES truncated; inline promo markers stripped; "
                    "domain repeated sentences (>=max(4,3%), 20-2500 chars) and 10-word shingles "
                    "(>=max(8,8%)) removed; conversational/boilerplate stop words expanded; "
                    "token_pattern avoids trailing hyphens; 14000-character cap",
        "cleaning_stats": clean_meta,
        "threshold": 0.18,
    }, ensure_ascii=False, indent=2), encoding="utf-8")


if __name__ == "__main__":
    main()
