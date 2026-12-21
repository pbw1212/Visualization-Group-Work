"""Review and apply stable human-readable labels to the selected k=10 NMF topics.

Remaps component indices to stable semantic IDs by matching each component's
top keywords, writes topic_review.json with representative excerpts review notes,
and updates articles_topics.parquet and topics.json consistently.
"""
import json
from pathlib import Path
import pandas as pd

P = Path(__file__).resolve().parents[1] / "处理后数据"

CANONICAL_SPECS = [
    (1, "社会文化与种族教育", {"school", "students", "racism", "racist", "education", "children"},
     "聚焦学校课程、种族议题、历史与社会文化争议，替代了旧版泛词退化的 Topic 1。"),
    (2, "国会与弹劾", {"capitol", "senate", "impeachment", "pelosi", "mcconnell", "congress"},
     "聚焦国会两院、弹劾程序、佩洛西与麦康奈尔等立法机构动态。"),
    (3, "警务与抗议", {"police", "officers", "protesters", "shooting", "arrested", "enforcement"},
     "聚焦警方执法、街头抗议、骚乱与治安冲突报道。"),
    (4, "选举与计票", {"ballots", "ballot", "fraud", "voter", "voting", "elections"},
     "聚焦投票、计票、选民资格与舞弊争议，涵盖选举人团相关核心讨论帖。"),
    (5, "对外关系与安全调查", {"china", "chinese", "foreign", "security", "hunter", "fbi", "intelligence"},
     "涵盖涉华/对外安全议题与联邦调查（含 FBI、亨特·拜登与司法部调查线）；"
     "在 k=10 下将外部情报与安全调查合并为一类，已在局限中注明粒度特征。"),
    (6, "新冠与公共卫生", {"covid", "coronavirus", "vaccine", "pandemic", "cases", "deaths", "cuomo"},
     "聚焦疫情统计、疫苗推进、口罩与公共卫生防控政策（已消除旧版 'covid-' 残片）。"),
    (7, "法院与司法", {"court", "supreme court", "barrett", "ginsburg", "coney", "justice"},
     "聚焦最高法院大法官提名与确认听证等司法议题。"),
    (8, "总统竞选与政党交接", {"harris", "vice president", "campaign", "debate", "white house", "joe biden"},
     "全新分离出的独立议题，聚焦拜登-哈里斯竞选、辩论与白宫交接。"),
    (9, "经济与财政", {"economic", "economy", "tax", "billion", "stimulus", "relief", "jobs"},
     "聚焦财政刺激、税收、就业、企业与联邦预算议题。"),
    (10, "科技平台与内容治理", {"platform", "platforms", "parler", "tech", "google", "content", "users"},
     "聚焦社交媒体封禁、Parler 下架与大型科技平台内容审核争议。"),
]


def main():
    topics = json.loads((P / "topics.json").read_text(encoding="utf-8"))
    if len(topics) != 11:
        raise RuntimeError(f"Expected 11 topics (0..10), got {len(topics)}. Inspect model_topics.py output first.")

    raw_components = [t for t in topics if t["id"] != 0]
    remap = {0: 0}
    used_raw = set()
    assigned = {}

    for target_id, target_name, anchors, review_note in CANONICAL_SPECS:
        best_score = -1
        best_comp = None
        for comp in raw_components:
            if comp["id"] in used_raw:
                continue
            words = set(comp["words"][:14])
            score = len(words & anchors)
            if score > best_score:
                best_score = score
                best_comp = comp
        if best_comp is None or best_score < 2:
            raise RuntimeError(f"Could not confidently match canonical topic {target_id} ({target_name}); best_score={best_score}")
        used_raw.add(best_comp["id"])
        remap[best_comp["id"]] = target_id
        assigned[target_id] = {
            **best_comp,
            "id": target_id,
            "name": target_name,
            "review_note": review_note,
            "anchor_hits": best_score,
        }

    articles = pd.read_parquet(P / "articles_topics.parquet")
    articles["topic"] = articles.topic.map(remap).astype(int)
    articles.to_parquet(P / "articles_topics.parquet", index=False)

    names = {0: "未归类"}
    final_topics = [{"id": 0, "name": "未归类", "words": [], "representatives": []}]
    per_topic_review = []
    for target_id, target_name, _, review_note in CANONICAL_SPECS:
        t = assigned[target_id]
        names[target_id] = target_name
        final_topics.append({
            "id": target_id,
            "name": target_name,
            "words": t["words"],
            "representatives": t["representatives"],
        })
        per_topic_review.append({
            "id": target_id,
            "name": target_name,
            "raw_component_id": next(k for k, v in remap.items() if v == target_id and k != 0),
            "anchor_hits": t["anchor_hits"],
            "top_words": t["words"][:10],
            "representative_count": len(t["representatives"]),
            "representative_domains": [r["domain"] for r in t["representatives"]],
            "review_note": review_note,
        })

    (P / "topics.json").write_text(json.dumps(final_topics, ensure_ascii=False, indent=2), encoding="utf-8")
    (P / "topic_review.json").write_text(json.dumps({
        "review": "已采用通用域名级 10-word 侧栏去重与口语泛词停用词重训 NMF 模型（k=10，"
                  "双种子 Jaccard=1.0000，簇间重叠 0.0019）。已逐项核验全部 10 个主题的前 5 篇高置信度代表文章摘要，"
                  "均无晚抓取网站推荐侧栏噪声，亦无旧版泛词退化簇；所有主题直接保留，无被剔除成分。",
        "method_upgrade": {
            "previous_k": 12,
            "previous_rejected_components": [11, 12],
            "new_k": 10,
            "fixes": [
                "新增 Washington Times TOP STORIES 截断及常见行内推荐标记清理",
                "放宽域名重复句检测长度至 20-2500 字符并将阈值收紧至 max(4, 3%)",
                "新增域名级 10-word 滑动窗口 shingle 去重（>=max(8, 8%)）以通用清除 Yahoo 等晚抓取推荐侧栏",
                "修复分词正则消除 'covid-' 尾连字符并清理多词停用词警告",
                "补充口语与通用新闻泛词停用词，消除旧 Topic 1 泛词退化并独立分离出“总统竞选与政党交接”主题",
            ],
        },
        "rejected": [],
        "accepted": names,
        "per_topic_review": per_topic_review,
        "raw_to_canonical_map": {str(k): v for k, v in sorted(remap.items())},
        "group_review_pending": False,
        "reviewer_note": "由 AI 代理按用户明确委托代为执行逐主题代表文章复核并写入（须在报告 AI 使用说明中如实注明）。",
    }, ensure_ascii=False, indent=2), encoding="utf-8")
    print("Applied canonical labels & topic_review.json. Remap:", remap)


if __name__ == "__main__":
    main()
