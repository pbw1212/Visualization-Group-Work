"""Text, phrase, and reply network analysis for the coordinated dashboard."""
from collections import Counter, defaultdict
import math
import re

SIDES = ("Liberal", "Conservative")
SENTIMENTS = ("negative", "neutral", "positive")
DIRECTIONS = ("", "cross", "Liberal>Conservative", "Conservative>Liberal",
              "Liberal>Liberal", "Conservative>Conservative")

BIGRAM_STOP = frozenset({
    "the","and","for","that","this","with","you","are","not","have","they","was","but","from",
    "your","their","what","about","just","all","can","will","would","there","when","who","how",
    "why","out","get","like","one","has","been","more","than","them","some","into","only","also",
    "very","even","much","then","now","too","any","our","his","her","its","had","were","did",
    "does","don","doesn","didn","isn","aren","wasn","weren","won","can't","don't","it's","that's",
    "they're","we're","you're","i'm","i've","he's","she's","there's","what's","aren't","isn't",
    "wouldn't","shouldn't","couldn't","didn't","doesn't","haven't","hasn't","wasn't","weren't",
    "going","think","know","people","make","want","see","really","say","said","because","being",
    "those","these","which","where","while","could","should","still","never","always","actually",
    "something","anything","everything","nothing","someone","everyone","anyone","right","good","way",
    "time","back","well","most","many","over","such","here","after","before","other","same","each",
    "take","come","look","give","need","keep","mean","sure","doing","done","made","got","lot","try",
    "trying","let","put","though","through","down","around","every","since","without","another",
    "better","hour","long","thing","things","yeah","yes","isn","aren","wasn","weren","didn"
})
WORD_RE = re.compile(r"[a-z]+(?:'[a-z]+)?")


def extract_bigrams(text):
    words = WORD_RE.findall(str(text).lower())
    return {
        f"{words[i]} {words[i+1]}"
        for i in range(len(words) - 1)
        if len(words[i]) >= 3 and len(words[i+1]) >= 3
        and words[i] not in BIGRAM_STOP and words[i+1] not in BIGRAM_STOP
    }


def phrase_pattern(token):
    return re.compile(r"(?<!\w)" + r"\s+".join(re.escape(w) for w in token.split()) + r"(?!\w)", re.I)


def token_mask(records, token):
    if " " not in token:
        return records.token_set.map(lambda words: token in words).astype(bool)
    pat = phrase_pattern(token)
    return records.text.map(lambda s: bool(pat.search(str(s)))).astype(bool)


def classified_group(liberal, conservative, threshold, prior):
    if prior in ("unfetched", "unsampled"):
        return prior
    total = liberal + conservative
    if total < 5:
        return "insufficient"
    if liberal / total >= threshold:
        return "Liberal"
    if conservative / total >= threshold:
        return "Conservative"
    return "mixed"


def classify(edges, threshold):
    result = edges.copy()
    if threshold != .8:
        for role in ("source", "target"):
            result[role + "_group"] = [
                classified_group(l, c, threshold, g)
                for l, c, g in zip(result[role+"_l"], result[role+"_c"], result[role+"_group"])
            ]
    result["eligible"] = result.selected & result.source_group.isin(SIDES) & result.target_group.isin(SIDES)
    result["cross"] = result.eligible & (result.source_group != result.target_group)
    return result


def select_edges(edges, location="", direction="", author="", target=""):
    result = edges[edges.eligible]
    if location:
        result = result[result.community == location]
    if direction == "cross":
        result = result[result.cross]
    elif direction:
        source, destination = direction.split(">")
        result = result[(result.source_group == source) & (result.target_group == destination)]
    if author:
        result = result[result.source == author]
    if target:
        result = result[result.target == target]
    return result


def filter_comments(records, edges, token="", sentiment="", location="", direction="", author="", target=""):
    result = records
    if location or direction or author or target:
        permitted = select_edges(edges, location, direction, author, target)
        result = result[result.comment.isin(permitted.comment)]
    if sentiment:
        result = result[result.sentiment_class == sentiment]
    if token:
        result = result.loc[token_mask(result, token)]
    return result


def _rank_terms(records, before, col_name, min_total, min_authors, pin_match):
    counters, old_counters, sizes, old_sizes = {}, {}, {}, {}
    authors = defaultdict(set)
    for side in SIDES:
        for cohort, destination, totals in ((records, counters, sizes), (before, old_counters, old_sizes)):
            group = cohort[cohort.community == side]
            totals[side] = len(group)
            counter = Counter()
            for row in group.itertuples():
                terms = getattr(row, col_name)
                counter.update(terms)
                if destination is counters:
                    for term in terms:
                        authors[term].add(row.author)
            destination[side] = counter

    def item(word, override_counts=None, override_old=None):
        n = override_counts if override_counts is not None else [int(counters[c][word]) for c in SIDES]
        old_n = override_old if override_old is not None else [int(old_counters[c][word]) for c in SIDES]
        ns = [sizes[c] for c in SIDES]
        old_ns = [old_sizes[c] for c in SIDES]
        rate = [1000 * x / y if y else None for x, y in zip(n, ns)]
        old_rate = [1000 * x / y if y else None for x, y in zip(old_n, old_ns)]
        a, b = n
        n1, n2 = ns
        valid = bool(n1 and n2 and a + b >= min_total and len(authors[word]) >= min_authors)
        z = None
        if valid:
            variance = 1 / (a + .5) + 1 / (n1 - a + .5) + 1 / (b + .5) + 1 / (n2 - b + .5)
            z = (math.log((a + .5) / (n1 - a + .5)) - math.log((b + .5) / (n2 - b + .5))) / math.sqrt(variance)
        return {
            "word": word, "counts": n, "rates": rate,
            "before_counts": old_n, "before_rates": old_rate,
            "qualified": valid, "z": z
        }

    rows = [item(w) for w in authors]
    rows = sorted((r for r in rows if r["qualified"]), key=lambda r: (-abs(r["z"]), r["word"]))
    selected = None
    if pin_match:
        if " " in pin_match:
            cur_c = [int(token_mask(records[records.community == s], pin_match).sum()) for s in SIDES]
            old_c = [int(token_mask(before[before.community == s], pin_match).sum()) for s in SIDES]
            selected = item(pin_match, cur_c, old_c)
        else:
            selected = item(pin_match)
        display = [selected] + [r for r in rows if r["word"] != pin_match][:9]
    else:
        display = rows[:10]
    return display, selected, sizes, old_sizes, len(rows)


def word_metrics(records, before, pin):
    is_phrase = bool(pin and " " in pin)
    rows, pinned_word, sizes, old_sizes, eligible_words = _rank_terms(
        records, before, "token_set", 20, 5, "" if is_phrase else pin
    )
    phrases, pinned_phrase, _, _, eligible_phrases = _rank_terms(
        records, before, "bigram_set", 6, 4, pin if is_phrase else ""
    )
    return {
        "rows": rows,
        "phrases": phrases,
        "pinned": pinned_phrase if is_phrase else pinned_word,
        "sizes": sizes,
        "before_sizes": old_sizes,
        "eligible_words": eligible_words,
        "eligible_phrases": eligible_phrases,
    }


def sentiments(records, before):
    result = {}
    for side in SIDES:
        group = records[records.community == side]
        original = before[before.community == side]
        result[side] = {
            "n": len(group), "before_n": len(original),
            "counts": [int((group.sentiment_class == s).sum()) for s in SENTIMENTS],
            "before_counts": [int((original.sentiment_class == s).sum()) for s in SENTIMENTS],
        }
    return result


def concordance(records, side, token):
    """Read true snippets containing the selected token or phrase, preserving full text."""
    cohort = records.loc[(records.community == side) & token_mask(records, token)]
    pattern = phrase_pattern(token)
    matches = []
    for row in cohort.itertuples():
        full = re.sub(r"\s+", " ", str(row.text)).strip()
        m = pattern.search(full)
        if m:
            start = max(0, m.start() - 75)
            end = min(len(full), m.end() + 95)
            snippet = ("…" if start else "") + full[start:end] + ("…" if end < len(full) else "")
        else:
            snippet = full[:165] + ("…" if len(full) > 165 else "")
        preferred = 0 if token == "term" and "term limits" in full.lower() else 1
        matches.append((preferred, abs(len(full) - 135), row.comment, {
            "text": snippet, "full": full, "date": row.date, "thread": row.thread,
            "topic": int(row.topic), "sentiment": str(row.sentiment_class),
            "highlight": token if m else "",
        }))
    return [r[-1] for r in sorted(matches, key=lambda r: r[:3])[:12]]


def network_metrics(edges, location, direction, author, target, comment_index, topic_rows):
    eligible = edges[edges.eligible]
    scoped = eligible if not location else eligible[eligible.community == location]
    scoped_all = edges if not location else edges[edges.community == location]
    cross = scoped[scoped.cross]
    matrix = [[int(((scoped.source_group == a) & (scoped.target_group == b)).sum()) for b in SIDES] for a in SIDES]
    grouped = {side: {
        "eligible": int((eligible.community == side).sum()),
        "cross": int((eligible.cross & (eligible.community == side)).sum()),
        "all": int((edges.community == side).sum()),
        "sampled": int((edges.selected & (edges.community == side)).sum()),
    } for side in SIDES}
    chosen = select_edges(edges, location, direction or "cross", author, target)
    ranking = sorted([
        {"id": str(uid), "n": len(g), "others": int(g.target.nunique()), "threads": int(g.thread.nunique()),
         "group": str(g.source_group.iloc[0])}
        for uid, g in chosen.groupby("source")
    ], key=lambda r: (-r["n"], r["id"]))
    for i, row in enumerate(ranking):
        row["rank"] = i + 1 if i == 0 or row["n"] != ranking[i - 1]["n"] else ranking[i - 1]["rank"]

    # Build user nodes with history metadata for the interactive network visualization
    node_map = {}
    for row in chosen.itertuples():
        if row.source not in node_map:
            node_map[row.source] = {
                "id": str(row.source), "group": str(row.source_group),
                "sent": 0, "received": 0, "history": [int(row.source_l), int(row.source_c)]
            }
        if row.target not in node_map:
            node_map[row.target] = {
                "id": str(row.target), "group": str(row.target_group),
                "sent": 0, "received": 0, "history": [int(row.target_l), int(row.target_c)]
            }
        node_map[row.source]["sent"] += 1
        node_map[row.target]["received"] += 1
    nodes = sorted(node_map.values(), key=lambda u: (-(u["sent"] + u["received"]), -u["sent"], u["id"]))

    pairs = defaultdict(list)
    for row in chosen.itertuples():
        key = (row.thread, *sorted((row.source, row.target)))
        pairs[key].append(row)
    ordered = sorted(pairs.items(), key=lambda kv: (-len(kv[1]), kv[0]))
    pair_rows = []
    for (thread, a, b), rows in ordered:
        first = rows[0]
        group_a = first.source_group if first.source == a else first.target_group
        group_b = first.source_group if first.source == b else first.target_group
        pair_rows.append({
            "thread": thread, "a": a, "b": b, "group_a": group_a, "group_b": group_b,
            "ab": sum(r.source == a for r in rows), "ba": sum(r.source == b for r in rows),
            "n": len(rows), "community": first.community, "topic": int(first.topic),
            "replies": [{
                "source": r.source, "target": r.target, "source_group": r.source_group, "target_group": r.target_group,
                "parent": str(r.parent_text), "child": str(comment_index[r.comment]["text"]),
                "date": str(comment_index[r.comment]["date"]),
                "source_history": [int(r.source_l), int(r.source_c)], "target_history": [int(r.target_l), int(r.target_c)]
            } for r in sorted(rows, key=lambda r: (r.offset, r.comment))],
        })
    dedup = scoped.drop_duplicates(["thread", "source", "target"])
    terms = Counter()
    for row in chosen.itertuples():
        terms.update(comment_index[row.comment]["token_set"])
    return {
        "matrix": matrix, "eligible": len(scoped), "cross": len(cross), "all": len(scoped_all),
        "sampled": int(scoped_all.selected.sum()), "communities": grouped, "ranking": ranking,
        "nodes": nodes, "pairs": pair_rows, "selected": len(chosen),
        "unique_directions": len(dedup), "unique_cross_directions": int(dedup.cross.sum()),
        "unique_cross_pairs": len({(r.thread, *sorted((r.source, r.target))) for r in cross.itertuples()}),
        "topics": topic_rows,
        "reply_terms": [{"word": w, "count": n} for w, n in sorted(terms.items(), key=lambda kv: (-kv[1], kv[0]))[:12] if n >= 2]
    }
