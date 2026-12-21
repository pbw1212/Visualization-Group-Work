"""Text, phrase, and reply network analysis for the coordinated dashboard."""
from collections import Counter, defaultdict
import math
import re

SIDES = ("Liberal", "Conservative")
SENTIMENTS = ("negative", "neutral", "positive")
DIRECTIONS = ("", "cross", "Liberal>Conservative", "Conservative>Liberal",
              "Liberal>Liberal", "Conservative>Conservative")

# Embedded standard English stop words (mirrors sklearn ENGLISH_STOP_WORDS)
# so the serving runtime has zero scikit-learn dependency.
ENGLISH_STOP_BASE = frozenset({
    "a", "about", "above", "across", "after", "afterwards", "again", "against", "all",
    "almost", "alone", "along", "already", "also", "although", "always", "am", "among",
    "amongst", "amoungst", "amount", "an", "and", "another", "any", "anyhow", "anyone",
    "anything", "anyway", "anywhere", "are", "around", "as", "at", "back", "be", "became",
    "because", "become", "becomes", "becoming", "been", "before", "beforehand", "behind",
    "being", "below", "beside", "besides", "between", "beyond", "bill", "both", "bottom",
    "but", "by", "call", "can", "cannot", "cant", "co", "con", "could", "couldnt", "cry",
    "de", "describe", "detail", "do", "done", "down", "due", "during", "each", "eg", "eight",
    "either", "eleven", "else", "elsewhere", "empty", "enough", "etc", "even", "ever",
    "every", "everyone", "everything", "everywhere", "except", "few", "fifteen", "fifty",
    "fill", "find", "fire", "first", "five", "for", "former", "formerly", "forty", "found",
    "four", "from", "front", "full", "further", "get", "give", "go", "had", "has", "hasnt",
    "have", "he", "hence", "her", "here", "hereafter", "hereby", "herein", "hereupon", "hers",
    "herself", "him", "himself", "his", "how", "however", "hundred", "i", "ie", "if", "in",
    "inc", "indeed", "interest", "into", "is", "it", "its", "itself", "keep", "last",
    "latter", "latterly", "least", "less", "ltd", "made", "many", "may", "me", "meanwhile",
    "might", "mill", "mine", "more", "moreover", "most", "mostly", "move", "much", "must",
    "my", "myself", "name", "namely", "neither", "never", "nevertheless", "next", "nine",
    "no", "nobody", "none", "noone", "nor", "not", "nothing", "now", "nowhere", "of", "off",
    "often", "on", "once", "one", "only", "onto", "or", "other", "others", "otherwise", "our",
    "ours", "ourselves", "out", "over", "own", "part", "per", "perhaps", "please", "put",
    "rather", "re", "same", "see", "seem", "seemed", "seeming", "seems", "serious", "several",
    "she", "should", "show", "side", "since", "sincere", "six", "sixty", "so", "some",
    "somehow", "someone", "something", "sometime", "sometimes", "somewhere", "still", "such",
    "system", "take", "ten", "than", "that", "the", "their", "them", "themselves", "then",
    "thence", "there", "thereafter", "thereby", "therefore", "therein", "thereupon", "these",
    "they", "thick", "thin", "third", "this", "those", "though", "three", "through",
    "throughout", "thru", "thus", "to", "together", "too", "top", "toward", "towards",
    "twelve", "twenty", "two", "un", "under", "until", "up", "upon", "us", "very", "via",
    "was", "we", "well", "were", "what", "whatever", "when", "whence", "whenever", "where",
    "whereafter", "whereas", "whereby", "wherein", "whereupon", "wherever", "whether",
    "which", "while", "whither", "who", "whoever", "whole", "whom", "whose", "why", "will",
    "with", "within", "without", "would", "yet", "you", "your", "yours", "yourself",
    "yourselves",
})

EXTRA_COMMENT_STOP = frozenset({
    # Contractions (with and without apostrophes)
    "don't", "dont", "don", "doesn't", "doesnt", "doesn", "didn't", "didnt", "didn",
    "can't", "cant", "won't", "wont", "isn't", "isnt", "isn", "aren't", "arent", "aren",
    "wasn't", "wasnt", "wasn", "weren't", "werent", "weren", "wouldn't", "wouldnt", "wouldn",
    "shouldn't", "shouldnt", "shouldn", "couldn't", "couldnt", "couldn", "haven't", "havent",
    "haven", "hasn't", "hasnt", "hasn", "it's", "that's", "thats", "there's", "what's",
    "who's", "he's", "she's", "i'm", "i've", "ive", "i'll", "i'd", "you're", "youre",
    "you've", "you'll", "they're", "they've", "we're", "we've", "let's",
    # High-frequency conversational / auxiliary / filler tokens
    "does", "did", "just", "really", "actually", "going", "gonna", "think", "know",
    "people", "make", "made", "want", "say", "said", "like", "time", "way", "thing",
    "things", "good", "right", "got", "get", "let", "look", "come", "need", "sure",
    "lot", "try", "trying", "doing", "done", "yeah", "yes", "pretty", "maybe",
    "probably", "mean", "better", "long", "hour", "fuck", "fucking", "fucked",
    "shit", "shitty", "user",
})

UNIGRAM_STOP = ENGLISH_STOP_BASE | EXTRA_COMMENT_STOP
TOKEN_RE = re.compile(r"[a-z]{3,}(?:'[a-z]+)?")
VULGAR_RE = re.compile(r"\b(?:fuck(?:ing|ed|s)?|shit(?:ty)?|bitch|cunt|asshole)\b", re.I)


def _content_words(text):
    return [w for w in TOKEN_RE.findall(str(text).lower()) if w not in UNIGRAM_STOP]


def extract_unigrams(text):
    """Canonical unigram tokenizer shared by dataset build and serving."""
    return sorted(set(_content_words(text)))


def extract_bigrams(text):
    """Canonical contiguous bigram extractor shared by dataset build and serving."""
    raw = TOKEN_RE.findall(str(text).lower())
    return sorted({
        f"{raw[i]} {raw[i + 1]}"
        for i in range(len(raw) - 1)
        if raw[i] not in UNIGRAM_STOP and raw[i + 1] not in UNIGRAM_STOP
    })


def is_canonical_unigram(token):
    return bool(" " not in token and TOKEN_RE.fullmatch(token) and token not in UNIGRAM_STOP)


def is_canonical_bigram(token):
    parts = token.split(" ")
    return len(parts) == 2 and all(is_canonical_unigram(p) for p in parts)


def phrase_pattern(token):
    return re.compile(r"(?<!\w)" + r"\s+".join(re.escape(w) for w in token.split()) + r"(?!\w)", re.I)


def token_mask(records, token):
    if " " not in token:
        if is_canonical_unigram(token):
            return records.token_set.map(lambda words: token in words).astype(bool)
        pat = phrase_pattern(token)
        return records.text.map(lambda s: bool(pat.search(str(s)))).astype(bool)
    if is_canonical_bigram(token) and "bigram_set" in records.columns:
        return records.bigram_set.map(lambda bgs: token in bgs).astype(bool)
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
                for l, c, g in zip(result[role + "_l"], result[role + "_c"], result[role + "_group"])
            ]
    result["eligible"] = result.selected & result.source_group.isin(SIDES) & result.target_group.isin(SIDES)
    result["cross"] = result.eligible & (result.source_group != result.target_group)
    return result


def select_edges(edges, location="", direction="", author="", target="", user=""):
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
    if user:
        result = result[(result.source == user) | (result.target == user)]
    return result


def filter_comments(records, edges, token="", sentiment="", location="", direction="", author="", target="", user="", domain=""):
    result = records
    if location or direction or author or target or user:
        permitted = select_edges(edges, location, direction, author, target, user)
        result = result[result.comment.isin(permitted.comment)]
    if domain:
        result = result[result.domain == domain]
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
        canonical = is_canonical_bigram(pin_match) if " " in pin_match else is_canonical_unigram(pin_match)
        if canonical and pin_match in authors:
            selected = item(pin_match)
        else:
            cur_c = [int(token_mask(records[records.community == s], pin_match).sum()) for s in SIDES]
            old_c = [int(token_mask(before[before.community == s], pin_match).sum()) for s in SIDES]
            selected = item(pin_match, cur_c, old_c)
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
    """Read true snippets containing the selected token or phrase with unbiased ordering."""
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
        vulgar = 1 if VULGAR_RE.search(full) else 0
        matches.append((vulgar, abs(len(full) - 135), row.comment, {
            "text": snippet, "full": full, "date": row.date, "thread": row.thread,
            "topic": int(row.topic), "sentiment": str(row.sentiment_class),
            "highlight": token if m else "",
        }))
    return [r[-1] for r in sorted(matches, key=lambda r: r[:3])[:12]]


def _funnel_stats(frame):
    total = len(frame)
    sampled = frame[frame.selected]
    unsampled = total - len(sampled)
    unfetched = int((sampled.source_group.isin(["unfetched"]) | sampled.target_group.isin(["unfetched"])).sum())
    eligible = int((sampled.eligible).sum())
    rem = sampled[~sampled.eligible & ~sampled.source_group.isin(["unfetched"]) & ~sampled.target_group.isin(["unfetched"])]
    insufficient = int((rem.source_group.eq("insufficient") | rem.target_group.eq("insufficient")).sum())
    mixed = int(len(rem) - insufficient)
    return {
        "all": total,
        "sampled": int(len(sampled)),
        "unsampled": int(unsampled),
        "unfetched": unfetched,
        "eligible": eligible,
        "insufficient": insufficient,
        "mixed": mixed,
    }


def sentiments_daily(records):
    result = {}
    for side in SIDES:
        group = records[records.community == side]
        rows = []
        for d in range(-7, 8):
            day = group[group.offset == d]
            rows.append({
                "n": int(len(day)),
                "neg": int((day.sentiment_class == "negative").sum()),
                "neu": int((day.sentiment_class == "neutral").sum()),
                "pos": int((day.sentiment_class == "positive").sum()),
            })
        result[side] = rows
    return result


def domain_metrics(shares_period, comments_period):
    s_clean = shares_period[shares_period.domain.fillna("").astype(str) != ""]
    lib_s = Counter(s_clean[s_clean.community == "Liberal"].domain.astype(str))
    con_s = Counter(s_clean[s_clean.community == "Conservative"].domain.astype(str))
    c_clean = comments_period[comments_period.domain.fillna("").astype(str) != ""]
    lib_c = Counter(c_clean[c_clean.community == "Liberal"].domain.astype(str))
    con_c = Counter(c_clean[c_clean.community == "Conservative"].domain.astype(str))
    lib_set, con_set = set(lib_s), set(con_s)
    overlap = lib_set & con_set
    union = lib_set | con_set
    top_lib = [
        {"domain": d, "shares": int(n), "comments": int(lib_c[d]), "shared": d in overlap}
        for d, n in sorted(lib_s.items(), key=lambda kv: (-kv[1], kv[0]))[:10]
    ]
    top_con = [
        {"domain": d, "shares": int(n), "comments": int(con_c[d]), "shared": d in overlap}
        for d, n in sorted(con_s.items(), key=lambda kv: (-kv[1], kv[0]))[:10]
    ]
    all_rows = [
        {"domain": d, "Liberal": int(lib_s[d]), "Conservative": int(con_s[d]), "shared": d in overlap}
        for d in sorted(union, key=lambda k: (-(lib_s[k] + con_s[k]), k))[:60]
    ]
    return {
        "Liberal": top_lib,
        "Conservative": top_con,
        "all_rows": all_rows,
        "stats": {
            "liberal_shares": int(sum(lib_s.values())),
            "conservative_shares": int(sum(con_s.values())),
            "liberal_domains": len(lib_set),
            "conservative_domains": len(con_set),
            "overlap_domains": len(overlap),
            "jaccard": float(len(overlap) / len(union)) if union else 0.0,
        },
    }


def _build_stance_users(scoped_all, cross, threshold):
    cross_users = set(cross["source"].astype(str)) | set(cross["target"].astype(str))
    users = {}
    for row in scoped_all[scoped_all.selected].itertuples():
        for role in ("source", "target"):
            grp = getattr(row, role + "_group")
            if grp in ("unfetched", "unsampled"):
                continue
            uid = str(getattr(row, role))
            l_val = int(getattr(row, role + "_l"))
            c_val = int(getattr(row, role + "_c"))
            if uid not in users:
                total = l_val + c_val
                users[uid] = {
                    "id": uid,
                    "l": l_val,
                    "c": c_val,
                    "total": total,
                    "c_share": float(c_val / total) if total > 0 else None,
                    "group": classified_group(l_val, c_val, threshold, ""),
                    "in_cross": uid in cross_users,
                    "replies": 0,
                }
            users[uid]["replies"] += 1
    return sorted(users.values(), key=lambda u: (-u["total"], u["id"]))


def network_metrics(edges, location, direction, author, target, comment_index, topic_rows, user="", threshold=0.8):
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
    funnel = {
        "total": _funnel_stats(scoped_all),
        "communities": {side: _funnel_stats(edges[edges.community == side]) for side in SIDES},
    }
    chosen = select_edges(edges, location, direction or "cross", author, target, user)
    ranking = sorted([
        {"id": str(uid), "n": len(g), "others": int(g.target.nunique()), "threads": int(g.thread.nunique()),
         "group": str(g.source_group.iloc[0])}
        for uid, g in chosen.groupby("source")
    ], key=lambda r: (-r["n"], r["id"]))
    for i, row in enumerate(ranking):
        row["rank"] = i + 1 if i == 0 or row["n"] != ranking[i - 1]["n"] else ranking[i - 1]["rank"]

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
        "sampled": int(scoped_all.selected.sum()), "communities": grouped, "funnel": funnel,
        "ranking": ranking, "nodes": nodes, "pairs": pair_rows, "selected": len(chosen),
        "unique_directions": len(dedup), "unique_cross_directions": int(dedup.cross.sum()),
        "unique_cross_pairs": len({(r.thread, *sorted((r.source, r.target))) for r in cross.itertuples()}),
        "topics": topic_rows,
        "stance_users": _build_stance_users(scoped_all, cross, threshold),
        "reply_terms": [{"word": w, "count": n} for w, n in sorted(terms.items(), key=lambda kv: (-kv[1], kv[0]))[:12] if n >= 2]
    }
