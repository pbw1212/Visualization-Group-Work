"""Stream both full raw article files; preserve all event-relevant records."""
from collections import Counter
from datetime import datetime
import hashlib
import json
from pathlib import Path
import re
from urllib.parse import urlsplit, urlunsplit, parse_qsl, urlencode
import zipfile
from zoneinfo import ZoneInfo

import ijson
import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / "原始数据与档案"
PROCESSED = ROOT / "处理后数据"
EASTERN = ZoneInfo("America/New_York")


def canonical_url(url):
    try:
        parsed = urlsplit(str(url))
        if not parsed.hostname:
            return ""
        # Remove known tracking parameters while retaining semantic queries.
        fields = sorted((key, value) for key, value in parse_qsl(parsed.query, keep_blank_values=True)
                        if not key.lower().startswith("utm_")
                        and key.lower() not in {"fbclid", "gclid", "mc_cid", "mc_eid", "igshid"})
        host = parsed.netloc.lower()
        return urlunsplit(("", host, parsed.path or "/", urlencode(fields), ""))
    except ValueError:
        return ""


def clean_article(text):
    lines = []
    seen = set()
    for paragraph in re.split(r"[\r\n]+", str(text or "")):
        line = re.sub(r"\s+", " ", paragraph).strip()
        if len(line) < 20 or line.lower() in seen:
            continue
        if re.match(r"^(copyright|all rights reserved|subscribe to|sign up for|advertisement|read more:)", line, re.I):
            continue
        seen.add(line.lower())
        lines.append(line)
    return " ".join(lines)


def main():
    PROCESSED.mkdir(parents=True, exist_ok=True)
    path = RAW / "Reddit_Ideology_v2.zip"
    records, audit = [], {}
    with zipfile.ZipFile(path) as archive:
        for community in ("Liberal", "Conservative"):
            member = next(n for n in archive.namelist() if n.endswith(f"/All articles/{community}.json"))
            counts, years, fields = Counter(), Counter(), Counter()
            with archive.open(member) as stream:
                for index, item in enumerate(ijson.items(stream, "item"), 1):
                    counts["raw"] += 1
                    fields.update(item.keys())
                    timestamp = item.get("created_utc")
                    try:
                        date = datetime.fromtimestamp(int(timestamp), EASTERN).date()
                    except (TypeError, ValueError, OSError, OverflowError):
                        counts["invalid_timestamp"] += 1
                        continue
                    years[str(date.year)] += 1
                    text, url = item.get("articles"), item.get("urls")
                    if not text:
                        counts["missing_text"] += 1
                    if not url:
                        counts["missing_url"] += 1
                    if "2020-09-01" <= str(date) <= "2021-02-28":
                        cleaned = clean_article(text)
                        records.append({"article_id": f"{community[0]}-{index}", "community": community,
                                        "date": str(date), "created_utc": int(timestamp), "url": str(url or ""),
                                        "url_key": canonical_url(url), "domain": str(item.get("url_domain") or ""),
                                        "text": cleaned, "content_key": hashlib.sha256(cleaned.lower().encode()).hexdigest(),
                                        "num_comments": int(item.get("num_comments") or 0),
                                        "source_member": member, "source_row": index})
            audit[community] = {"counts": dict(counts), "years": dict(years), "fields": dict(fields)}
            print(community, dict(counts), dict(years), flush=True)
    articles = pd.DataFrame(records)
    articles.to_parquet(PROCESSED / "articles.parquet", index=False)
    audit["retained"] = len(articles)
    audit["archive_sha256"] = hashlib.file_digest(path.open("rb"), "sha256").hexdigest()
    (PROCESSED / "article_audit.json").write_text(json.dumps(audit, ensure_ascii=False, indent=2), encoding="utf-8")
    print("retained", len(articles), flush=True)


if __name__ == "__main__":
    main()
