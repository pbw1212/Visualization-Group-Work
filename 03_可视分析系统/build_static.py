"""Build a self-contained static bundle for The Reddit Review dashboard."""
import argparse
import json
from pathlib import Path
import shutil
import sys

import duckdb

ROOT = Path(__file__).resolve().parent
DATA = ROOT.parent / "02_数据与处理" / "处理后数据"
WEB = ROOT / "前端界面"

if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from server import EVENTS, REVIEW_MAP, SIDES, TITLE_TRANSLATIONS  # noqa: E402

HF_README = """---
title: The Reddit Review
emoji: 📰
colorFrom: gray
colorTo: red
sdk: static
pinned: false
---

# The Reddit Review

静态托管版交互式可视分析仪表盘（全部筛选、分词统计、情绪汇总与跨派回复网络计算均在浏览器端完成）。
"""


def build_bundle(out_dir: Path, hf_readme: bool = False) -> None:
    out_dir.mkdir(parents=True, exist_ok=True)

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

    data_path = out_dir / "data.json"
    data_text = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    data_path.write_text(data_text, encoding="utf-8")

    shutil.copy2(WEB / "style.css", out_dir / "style.css")
    shutil.copy2(WEB / "app.js", out_dir / "app.js")
    shutil.copy2(WEB / "static-engine.js", out_dir / "static-engine.js")

    index_html = (WEB / "index.html").read_text(encoding="utf-8")
    index_html = index_html.replace('href="/assets/style.css"', 'href="./style.css"')
    old_script = '<script defer src="/assets/app.js"></script>'
    new_script = '<script defer src="./static-engine.js"></script>\n  <script defer src="./app.js"></script>'
    if old_script not in index_html:
        raise RuntimeError(f"Expected script tag not found in index.html: {old_script}")
    index_html = index_html.replace(old_script, new_script)
    (out_dir / "index.html").write_text(index_html, encoding="utf-8")

    if hf_readme:
        (out_dir / "README.md").write_text(HF_README, encoding="utf-8")

    size_mb = data_path.stat().st_size / 1_000_000
    print(f"Built static bundle at {out_dir} (data.json: {size_mb:.2f} MB)")


def main() -> None:
    parser = argparse.ArgumentParser(description="Export static dashboard bundle.")
    parser.add_argument("--out", required=True, help="Output directory for static files.")
    parser.add_argument("--hf-readme", action="store_true", help="Include Hugging Face Static Space README.md.")
    args = parser.parse_args()
    build_bundle(Path(args.out).resolve(), hf_readme=args.hf_readme)


if __name__ == "__main__":
    main()
