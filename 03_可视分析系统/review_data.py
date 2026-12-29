"""Shared sample for the interactive workbench and the static dashboard."""

import json
from pathlib import Path

import duckdb
from analytics import UNIGRAM_STOP

DATA = Path(__file__).resolve().parent.parent / "02_数据与处理" / "处理后数据"


def payload_for_review(EVENTS, REVIEW_MAP, SIDES, TITLE_TRANSLATIONS):
    with duckdb.connect() as db:
        comments = db.read_parquet(str(DATA / "comments.parquet")).df()
        shares = db.read_parquet(str(DATA / "shares.parquet")).df()
        threads = db.read_parquet(str(DATA / "threads.parquet")).df()
        replies = db.read_parquet(str(DATA / "replies.parquet")).df()

    topic_metadata = json.loads((DATA / "topics.json").read_text(encoding="utf-8"))
    topics = {str(int(t["id"])): t["name"] for t in topic_metadata}
    topic_terms = {str(int(t["id"])): list(t["words"][:12]) for t in topic_metadata}

    sentiment_audit_path = DATA / "sentiment_audit.json"
    sentiment_audit = json.loads(sentiment_audit_path.read_text(encoding="utf-8")) if sentiment_audit_path.exists() else None
    sentiment_cmp_path = DATA / "sentiment_model_comparison.json"
    sentiment_comparison = json.loads(sentiment_cmp_path.read_text(encoding="utf-8")) if sentiment_cmp_path.exists() else None
    topic_audit_path = DATA / "topic_audit.json"
    topic_audit = json.loads(topic_audit_path.read_text(encoding="utf-8")) if topic_audit_path.exists() else None
    topic_val_path = DATA / "topic_validation.json"
    topic_validation = json.loads(topic_val_path.read_text(encoding="utf-8")) if topic_val_path.exists() else None
    media_rob_path = DATA / "media_robustness.json"
    media_robustness = json.loads(media_rob_path.read_text(encoding="utf-8")) if media_rob_path.exists() else None
    sampling_sens_path = DATA / "sampling_sensitivity.json"
    sampling_sensitivity = json.loads(sampling_sens_path.read_text(encoding="utf-8")) if sampling_sens_path.exists() else None
    topic_proj = json.loads((DATA / "topic_projection.json").read_text(encoding="utf-8"))
    topic_space_meta = {
        "method": topic_proj["method"],
        "silhouette": topic_proj["silhouette"],
        "topic_terms": topic_proj["topic_terms"],
        "topic_similarity": topic_proj["topic_similarity"],
    }

    has_roberta = "roberta_class" in comments.columns
    payload = {
        "stop_words": sorted(UNIGRAM_STOP),
        "meta": {
            "events": EVENTS,
            "topics": topics,
            "sides": list(SIDES),
            "sentiment_audit": sentiment_audit,
            "sentiment_comparison": sentiment_comparison,
            "topic_audit": topic_audit,
            "topic_validation": topic_validation,
            "topic_space": topic_space_meta,
            "media_robustness": media_robustness,
            "sampling_sensitivity": sampling_sensitivity,
        },
        "review_map": REVIEW_MAP,
        "topic_projection": {
            **topic_space_meta,
            "threads": topic_proj["threads"],
        },
        "topic_terms": topic_terms,
        "title_translations": TITLE_TRANSLATIONS,
        "comments": [
            [
                str(r.event),
                int(r.offset),
                str(r.community),
                str(r.thread),
                str(r.comment),
                str(r.author),
                int(r.topic),
                float(r.weight),
                str(r.date),
                str(r.sentiment_class),
                str(r.text),
                str(r.roberta_class) if has_roberta else str(r.sentiment_class),
                list(r.tokens), list(r.bigrams),
            ]
            for r in comments.itertuples()
        ],
        "shares": [
            [str(r.event), int(r.offset), str(r.community), int(r.topic), str(r.domain or ""), str(r.url_key or "")]
            for r in shares.itertuples()
        ],
        "threads": [
            [str(r.thread), str(r.event), str(r.community), int(r.topic), str(r.title), str(r.domain), int(r.offset)]
            for r in threads.itertuples()
        ],
        "replies": [
            [
                str(r.event),
                int(r.offset),
                str(r.community),
                str(r.thread),
                str(r.comment),
                int(r.topic),
                bool(r.selected),
                str(r.source),
                str(r.target),
                str(r.source_group),
                str(r.target_group),
                int(r.source_l),
                int(r.source_c),
                int(r.target_l),
                int(r.target_c),
                str(r.parent_text),
            ]
            for r in replies.itertuples()
        ],
    }

    return payload
