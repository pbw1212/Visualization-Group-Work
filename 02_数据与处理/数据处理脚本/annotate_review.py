"""Record a limited AI-assisted reading of the stratified VADER review set.

These are review suggestions for students, not human-labeled ground truth.
"""
from pathlib import Path
import pandas as pd

P = Path(__file__).resolve().parents[1] / "处理后数据"
review = pd.read_csv(P / "sentiment_review.csv").fillna("")
notes = {
    "C-bc91057b620874": ("negative", "批评抱怨行为，同时认可接受结果，混合态度。"),
    "C-053e06557e83df": ("negative", "反讽地批评多元化宣传。"),
    "C-13f5418b3241b5": ("uncertain", "带引号的短句可能反讽，需要父评论。"),
    "C-de845b77199cd3": ("neutral", "报告负面事件，文字语气本身接近中性。"),
    "C-bb93d80192f58b": ("positive", "认可设备，却指出成本和平台顾虑。"),
    "C-a68896418c6d52": ("positive", "明确表达乐观和希望，另有保留。"),
    "C-5cf88961066a15": ("uncertain", "引号中有攻击性词汇，可能是模拟、转述或讽刺。"),
    "C-c6b8e9b3be4fef": ("negative", "追问并批评议员的沉默。"),
    "C-7f7a2ee9b814dd": ("mixed", "同时表达感谢与负面批评，单一中性标签丢失对象信息。"),
    "C-348ce50129b541": ("uncertain", "短语可能戏谑，无法脱离上下文定性。"),
    "C-e2bc11ccf96c0a": ("negative", "LOL 在该句明显可能是嘲讽，正向标签需复核。"),
    "C-3ea060e4e4cf60": ("mixed", "对两位人物评价方向不同。"),
    "C-a6f7900e1e52c4": ("negative", "对投票反馈表达失望。"),
    "C-d673cf38a58a38": ("negative", "连续侮辱和贬低式表达。"),
    "C-8c34d13d60b6bc": ("negative", "简短的反驳有不耐烦语气，模型词面中性。"),
    "C-e8e10860c1e933": ("neutral", "解释选举人票的制度和人口关系。"),
    "C-8ac35a12f0b71e": ("uncertain", "love 可能是讽刺对手的双重标准。"),
    "C-a4aeae1d34d38d": ("neutral", "制度性描述，无明显正向情绪。"),
    "C-dce08ad7b1b809": ("mixed", "讨论隐私顾虑，否定词密集，口吻偏解释。"),
    "C-4275174fcf2d32": ("negative", "直接批评攻击和欺凌行为。"),
    "C-89cbc016fec0f0": ("positive", "欢呼的非标准拼写，词典未识别。"),
    "C-a57494fa1b44da": ("negative", "以负面人格标签贬低他人，词典未识别。"),
    "C-ea84efaf966f12": ("uncertain", "可能引用或讽刺政治口号，需要线程语境。"),
    "C-375575d0ccc8af": ("mixed", "表达告别某人的庆幸，同时对对象持负面评价。"),
}
review["assistant_review"] = review.comment.map(lambda c: notes.get(c, ("", ""))[0])
review["assistant_note"] = review.comment.map(lambda c: notes.get(c, ("", ""))[1])
review.to_csv(P / "sentiment_review.csv", index=False, encoding="utf-8-sig")
print("AI-assisted notes:", int((review.assistant_review != "").sum()), "of", len(review))
