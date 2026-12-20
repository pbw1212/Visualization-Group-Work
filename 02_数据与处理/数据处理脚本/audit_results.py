"""Independent calculations for the written analysis and regression checks."""
from collections import Counter
import json
from pathlib import Path
import numpy as np
import pandas as pd

P = Path(__file__).resolve().parents[1] / "处理后数据"
shares = pd.read_parquet(P / "shares.parquet")
comments = pd.read_parquet(P / "comments.parquet")
replies = pd.read_parquet(P / "replies.parquet")
threads = pd.read_parquet(P / "threads.parquet")
names = {t["id"]: t["name"] for t in json.loads((P / "topics.json").read_text(encoding="utf-8"))}
assert not comments.duplicated(["event", "comment"]).any()
assert not replies.duplicated(["event", "comment"]).any()
assert set(replies.comment) <= set(comments.comment)
assert (shares.offset.abs() <= 7).all() and (comments.offset.abs() <= 7).all()
assert set(shares.topic) <= set(names)
assert all(replies.source != replies.target)


def classify(data, threshold=.8):
    data = data[data.selected & ~data.source_group.isin(["unsampled", "unfetched"])
                & ~data.target_group.isin(["unsampled", "unfetched"])].copy()
    for side in ("source", "target"):
        total = data[side + "_l"] + data[side + "_c"]
        share = data[side + "_l"] / total.replace(0, np.nan)
        data[side + "_label"] = np.select(
            [(total >= 5) & (share >= threshold), (total >= 5) & (share <= 1 - threshold + 1e-12)],
            ["Liberal", "Conservative"], default="unknown")
    data = data[(data.source_label != "unknown") & (data.target_label != "unknown")].copy()
    data["cross"] = data.source_label != data.target_label
    return data


print("Data counts:", len(shares), len(comments), len(replies), len(threads))
raw = []
for (event, community), g in shares.groupby(["event", "community"]):
    c = comments[(comments.event == event) & (comments.community == community)]
    print("\n", event, community)
    for phase in ("pre", "day", "post"):
        gp, cp = g[g.phase == phase], c[c.phase == phase]
        # Unique authors per natural day; zero-comment days contribute zero.
        days = 1 if phase == "day" else 7
        row = {"event": event, "community": community, "phase": phase,
               "shares": len(gp), "comments": len(cp), "authors": int(cp.author.nunique()),
               "daily_shares": len(gp)/days, "daily_comments": len(cp)/days,
               "daily_authors": cp.groupby("offset").author.nunique().sum()/days,
               "weighted_daily_comments": cp.weight.sum()/days}
        raw.append(row)
        print(phase, row)
    pre, post = g[g.phase=="pre"], g[g.phase=="post"]
    for topic in names:
        a, b = (pre.topic==topic).mean(), (post.topic==topic).mean()
        if abs(b-a) >= .035:
            print(names[topic], "share before/after", round(a*100,2), round(b*100,2),
                  "pp", round((b-a)*100,2))
activity = pd.DataFrame(raw)
activity.to_csv(P / "activity_audit.csv", index=False, encoding="utf-8-sig")
print("\nQ1 by event and topic; only pairs with >=20 comments in each group")
for event in shares.event.unique():
    for topic in names:
        sub = comments[(comments.event==event) & (comments.topic==topic)]
        groups = [sub[sub.community==s] for s in ("Liberal","Conservative")]
        if min(map(len,groups)) < 20:
            continue
        counts = [Counter(w for ts in g.tokens for w in set(ts)) for g in groups]
        words = []
        for word in counts[0].keys() | counts[1].keys():
            a,b=[counts[i][word] for i in (0,1)]
            if a+b<20: continue
            n1,n2=map(len,groups)
            z=(np.log((a+.5)/(n1-a+.5))-np.log((b+.5)/(n2-b+.5)))/np.sqrt(
                1/(a+.5)+1/(n1-a+.5)+1/(b+.5)+1/(n2-b+.5))
            words.append((round(float(z),2),word,a,b,round(1000*a/n1,1),round(1000*b/n2,1)))
        words.sort(key=lambda r:-abs(r[0]))
        print(event,topic,names[topic],[(len(g),round(g.sentiment.mean(),3),
              round((g.sentiment_class=="negative").mean()*100,1)) for g in groups],words[:6])
print("\nQ3-Q4")
for threshold in (.7,.8,.9):
    data = classify(replies, threshold)
    for (event, community), group in data.groupby(["event","community"]):
        cross = group[group.cross]
        print(threshold,event,community,"C/D",len(cross),len(group),
              "weighted",round(cross.weight.sum(),1),round(group.weight.sum(),1))
        if threshold != .8:
            continue
        print(group.groupby("topic").cross.agg(["sum","count"]).to_string())
        print("cross users",cross.groupby("source").size().sort_values(ascending=False).head(5).to_dict())
        print("cross topics",cross.topic.value_counts().to_dict())
        largest = group.thread.value_counts().idxmax()
        rest=group[group.thread!=largest]
        print("largest",largest,"without it C/D",int(rest.cross.sum()),len(rest))
        pair=group.drop_duplicates(["thread","source","target"])
        print("unique directed pairs",int(pair.cross.sum()),len(pair))
    data[["event","community","topic","offset","thread","source","target","source_label","target_label","cross","weight"]].to_parquet(P/f"classified_{int(threshold*100)}.parquet",index=False)

# Prepare a deterministic blind-review list for a member to check tone.
samples=[]
for (event, community, sentiment), g in comments.groupby(["event","community","sentiment_class"]):
    sample=g.sample(min(10,len(g)),random_state=42)
    for r in sample.itertuples():
        samples.append({"event":event,"community":community,"comment":r.comment,"text":r.text,
                        "vader_score":r.sentiment,"vader_class":sentiment,"human_class":"","note":""})
pd.DataFrame(samples).to_csv(P/"sentiment_review.csv",index=False,encoding="utf-8-sig")
