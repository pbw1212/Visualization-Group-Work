"""Analyst review of the 12-component model's five representative articles per topic."""
import json
from pathlib import Path
import pandas as pd

P = Path(__file__).resolve().parents[1] / "处理后数据"
NAMES = {
    0: "未归类", 1: "社会文化与评论", 2: "国会与弹劾", 3: "警务与抗议",
    4: "选举与计票", 5: "拜登家庭争议", 6: "新冠与公共卫生",
    7: "国际关系与外交", 8: "法院与司法", 9: "经济与财政",
    10: "科技平台与内容治理",
}

topics = json.loads((P / "topics.json").read_text(encoding="utf-8"))
if len(topics) != 13:
    raise RuntimeError("Topic model changed. Review representatives before applying labels.")
rejected = [t for t in topics if t["id"] in (11, 12)]
(P / "topic_review.json").write_text(json.dumps({
    "review": "Five high-weight representative article excerpts per component inspected by AI assistant. "
              "Topics 11 and 12 were dominated by later site recommendations and repeated publisher snippets. "
              "Assignments are conservatively mapped to unclassified. Topic 1 is broad commentary.",
    "rejected": rejected, "accepted": NAMES,
    "group_review_pending": True
}, ensure_ascii=False, indent=2), encoding="utf-8")
articles = pd.read_parquet(P / "articles_topics.parquet")
articles["topic"] = articles.topic.replace({11: 0, 12: 0})
articles.to_parquet(P / "articles_topics.parquet", index=False)
topics = [{**t, "name": NAMES[t["id"]]} for t in topics if t["id"] in NAMES]
(P / "topics.json").write_text(json.dumps(topics, ensure_ascii=False, indent=2), encoding="utf-8")
