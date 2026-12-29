"""Build a self-contained static bundle for The Reddit Review dashboard."""
import argparse
import json
from pathlib import Path
import shutil
import sys

ROOT = Path(__file__).resolve().parent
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

    from review_data import payload_for_review
    payload = payload_for_review(EVENTS, REVIEW_MAP, SIDES, TITLE_TRANSLATIONS)
    for filename in ("explore.js", "explore.css", "linking.js", "topic-link.js"):
        shutil.copy2(WEB / filename, out_dir / filename)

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
    index_html = index_html.replace(old_script, new_script).replace("/assets/", "./")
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
