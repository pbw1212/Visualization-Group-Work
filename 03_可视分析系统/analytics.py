"""Text, phrase, and reply network analysis for the coordinated dashboard."""
from collections import Counter, defaultdict
import math
import re
import numpy as np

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


def classified_group(liberal, conservative, threshold, prior, min_history=5):
    if prior in ("unfetched", "unsampled"):
        return prior
    total = liberal + conservative
    if total < min_history:
        return "insufficient"
    if liberal / total >= threshold:
        return "Liberal"
    if conservative / total >= threshold:
        return "Conservative"
    return "mixed"


def classify(edges, threshold, min_history=5):
    result = edges.copy()
    if threshold != .8 or min_history != 5:
        for role in ("source", "target"):
            result[role + "_group"] = [
                classified_group(l, c, threshold, g, min_history)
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


def filter_comments(records, edges, token="", sentiment="", location="", direction="", author="", target="", user="", domain="", sent_col="sentiment_class"):
    result = records
    if location or direction or author or target or user:
        permitted = select_edges(edges, location, direction, author, target, user)
        result = result[result.comment.isin(permitted.comment)]
    if domain:
        result = result[result.domain == domain]
    if sentiment:
        result = result[result[sent_col] == sentiment]
    if token:
        result = result.loc[token_mask(result, token)]
    return result


def _balanced_rate(group, hit_mask, wmode):
    n = len(group)
    if n == 0:
        return None
    if wmode == "comment":
        return float(1000 * hit_mask.sum() / n)
    key = "author" if wmode == "author" else "thread"
    tmp = {}
    for k, h in zip(group[key], hit_mask):
        prev = tmp.get(k)
        if prev is None:
            tmp[k] = [1 if h else 0, 1]
        else:
            prev[0] += 1 if h else 0
            prev[1] += 1
    return float(1000 * sum(a / b for a, b in tmp.values()) / len(tmp)) if tmp else None


def _rank_terms(records, before, col_name, min_total, min_authors, pin_match, wmode="comment"):
    counters, old_counters, sizes, old_sizes = {}, {}, {}, {}
    author_totals, old_author_totals = {}, {}
    thread_totals, old_thread_totals = {}, {}
    author_hits, old_author_hits = {}, {}
    thread_hits, old_thread_hits = {}, {}
    authors = defaultdict(set)
    for side in SIDES:
        for cohort, destination, totals, at, tt, ah, th in (
            (records, counters, sizes, author_totals, thread_totals, author_hits, thread_hits),
            (before, old_counters, old_sizes, old_author_totals, old_thread_totals, old_author_hits, old_thread_hits),
        ):
            group = cohort[cohort.community == side]
            totals[side] = len(group)
            counter = Counter()
            ac = Counter()
            tc = Counter()
            amap = defaultdict(Counter)
            tmap = defaultdict(Counter)
            for row in group.itertuples():
                ac[row.author] += 1
                tc[row.thread] += 1
                terms = getattr(row, col_name)
                counter.update(terms)
                for term in terms:
                    if destination is counters:
                        authors[term].add(row.author)
                    if wmode != "comment":
                        if wmode == "author":
                            amap[term][row.author] += 1
                        else:
                            tmap[term][row.thread] += 1
            destination[side] = counter
            at[side] = ac
            tt[side] = tc
            ah[side] = amap
            th[side] = tmap

    def calc_balanced(side_key, word, is_before):
        ac = old_author_totals[side_key] if is_before else author_totals[side_key]
        tc = old_thread_totals[side_key] if is_before else thread_totals[side_key]
        if wmode == "author":
            if not ac:
                return None
            hits = (old_author_hits if is_before else author_hits)[side_key].get(word)
            if not hits:
                return 0.0
            return float(1000 * sum(hits[u] / tot for u, tot in ac.items() if u in hits) / len(ac))
        if wmode == "thread":
            if not tc:
                return None
            hits = (old_thread_hits if is_before else thread_hits)[side_key].get(word)
            if not hits:
                return 0.0
            return float(1000 * sum(hits[t] / tot for t, tot in tc.items() if t in hits) / len(tc))
        return None

    def item(word, override_counts=None, override_old=None, override_rates=None, override_old_rates=None):
        n = override_counts if override_counts is not None else [int(counters[c][word]) for c in SIDES]
        old_n = override_old if override_old is not None else [int(old_counters[c][word]) for c in SIDES]
        ns = [sizes[c] for c in SIDES]
        old_ns = [old_sizes[c] for c in SIDES]
        c_rate = [1000 * x / y if y else None for x, y in zip(n, ns)]
        old_c_rate = [1000 * x / y if y else None for x, y in zip(old_n, old_ns)]
        if wmode == "comment":
            rate = c_rate
            old_rate = old_c_rate
        else:
            rate = override_rates if override_rates is not None else [calc_balanced(c, word, False) for c in SIDES]
            old_rate = override_old_rates if override_old_rates is not None else [calc_balanced(c, word, True) for c in SIDES]
        a, b = n
        n1, n2 = ns
        valid = bool(n1 and n2 and a + b >= min_total and len(authors[word]) >= min_authors)
        z = None
        if valid:
            variance = 1 / (a + .5) + 1 / (n1 - a + .5) + 1 / (b + .5) + 1 / (n2 - b + .5)
            z = (math.log((a + .5) / (n1 - a + .5)) - math.log((b + .5) / (n2 - b + .5))) / math.sqrt(variance)
        return {
            "word": word, "counts": n, "rates": rate, "comment_rates": c_rate,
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
            cur_c, old_c, cur_r, old_r = [], [], [], []
            for s in SIDES:
                gc = records[records.community == s]
                go = before[before.community == s]
                mc = token_mask(gc, pin_match)
                mo = token_mask(go, pin_match)
                cur_c.append(int(mc.sum()))
                old_c.append(int(mo.sum()))
                cur_r.append(_balanced_rate(gc, mc, wmode))
                old_r.append(_balanced_rate(go, mo, wmode))
            selected = item(pin_match, cur_c, old_c, cur_r, old_r)
        display = [selected] + [r for r in rows if r["word"] != pin_match][:9]
    else:
        display = rows[:10]
    return display, selected, sizes, old_sizes, len(rows)


def word_metrics(records, before, pin, wmode="comment"):
    is_phrase = bool(pin and " " in pin)
    rows, pinned_word, sizes, old_sizes, eligible_words = _rank_terms(
        records, before, "token_set", 20, 5, "" if is_phrase else pin, wmode=wmode
    )
    phrases, pinned_phrase, _, _, eligible_phrases = _rank_terms(
        records, before, "bigram_set", 6, 4, pin if is_phrase else "", wmode=wmode
    )
    return {
        "rows": rows,
        "phrases": phrases,
        "pinned": pinned_phrase if is_phrase else pinned_word,
        "sizes": sizes,
        "before_sizes": old_sizes,
        "eligible_words": eligible_words,
        "eligible_phrases": eligible_phrases,
        "wmode": wmode,
    }


def loto_analysis(base_side_df, cur_side_df, side, word_a, word_b, thread_index, title_translations, excluded_set):
    if not word_a or not word_b or base_side_df.empty:
        return None
    ma = token_mask(base_side_df, word_a).to_numpy()
    mb = token_mask(base_side_df, word_b).to_numpy()
    m_bi = (
        base_side_df.bigram_set.map(lambda bgs: "term limits" in bgs).to_numpy()
        if word_a == "term" and "bigram_set" in base_side_df.columns
        else None
    )
    base_n = len(base_side_df)
    sum_a = int(ma.sum())
    sum_b = int(mb.sum())
    base_rates = [float(1000 * sum_a / base_n), float(1000 * sum_b / base_n)]

    cm_a = token_mask(cur_side_df, word_a).to_numpy() if not cur_side_df.empty else np.zeros(0, dtype=bool)
    cm_b = token_mask(cur_side_df, word_b).to_numpy() if not cur_side_df.empty else np.zeros(0, dtype=bool)
    after_n = len(cur_side_df)
    cur_a = int(cm_a.sum())
    cur_b = int(cm_b.sum())
    after_rates = [
        float(1000 * cur_a / after_n) if after_n else None,
        float(1000 * cur_b / after_n) if after_n else None,
    ]

    weighted_modes = {
        mode: [_balanced_rate(base_side_df, ma, mode), _balanced_rate(base_side_df, mb, mode)]
        for mode in ("comment", "author", "thread")
    }
    after_weighted_modes = {
        mode: [_balanced_rate(cur_side_df, cm_a, mode), _balanced_rate(cur_side_df, cm_b, mode)]
        for mode in ("comment", "author", "thread")
    }

    by_thread = defaultdict(lambda: [0, 0, 0, 0, set()])
    for i, row in enumerate(base_side_df.itertuples()):
        st = by_thread[str(row.thread)]
        st[0] += 1
        if ma[i]:
            st[1] += 1
            st[4].add(str(row.author))
        if mb[i]:
            st[2] += 1
        if m_bi is not None and m_bi[i]:
            st[3] += 1

    thread_rows = []
    for tid, (tn, ha, hb, h_bi, auth_a) in by_thread.items():
        rem_n = base_n - tn
        ra = float(1000 * (sum_a - ha) / rem_n) if rem_n else None
        rb = float(1000 * (sum_b - hb) / rem_n) if rem_n else None
        flipped = False
        if rem_n:
            if sum_a > sum_b:
                flipped = rb > ra
            elif sum_b > sum_a:
                flipped = ra > rb
        info = thread_index[tid]
        title = str(info["title"])
        thread_rows.append({
            "id": tid,
            "title": title,
            "translation": title_translations.get(title, ""),
            "n": tn,
            "hits_a": ha,
            "hits_b": hb,
            "hits_bigram": h_bi,
            "authors_a": len(auth_a),
            "rate_a_after": ra,
            "rate_b_after": rb,
            "flipped": flipped,
            "impact": abs(ra - base_rates[0]) if ra is not None else 0.0,
            "excluded": tid in excluded_set,
        })
    thread_rows.sort(key=lambda r: (-r["n"], r["id"]))
    return {
        "side": side,
        "word_a": word_a,
        "word_b": word_b,
        "bigram_label": "term limits" if word_a == "term" else "",
        "base_n": base_n,
        "base_hits": [sum_a, sum_b],
        "base_rates": base_rates,
        "after_n": after_n,
        "after_hits": [cur_a, cur_b],
        "after_rates": after_rates,
        "weighted_modes": weighted_modes,
        "after_weighted_modes": after_weighted_modes,
        "flip_count": sum(1 for t in thread_rows if t["flipped"]),
        "total_threads": len(thread_rows),
        "threads": thread_rows,
    }


def overview_peaks(orig_df, cur_df, side):
    def top2(df, metric):
        sub = df[df.community == side]
        arr = []
        for d in range(-7, 8):
            day = sub[sub.offset == d]
            val = int(day.author.nunique()) if metric == "authors" else int(len(day))
            arr.append((d, val))
        arr.sort(key=lambda kv: (-kv[1], kv[0]))
        return {
            "top_day": arr[0][0],
            "top_val": arr[0][1],
            "second_day": arr[1][0],
            "second_val": arr[1][1],
        }

    before = {"comments": top2(orig_df, "comments"), "authors": top2(orig_df, "authors")}
    after = {"comments": top2(cur_df, "comments"), "authors": top2(cur_df, "authors")}
    return {
        "before": before,
        "after": after,
        "shifted_comments": before["comments"]["top_day"] != after["comments"]["top_day"],
        "shifted_authors": before["authors"]["top_day"] != after["authors"]["top_day"],
    }


def phase_robustness(all_shares):
    out = []
    for ev, tid in (("election", 4), ("capitol", 10)):
        sev = all_shares[all_shares.event == ev]
        avail = set(sev.offset.unique())
        entry = {"event": ev, "topic": tid, "sides": {}}
        for side in SIDES:
            grp = sev[sev.community == side]
            wins = []
            max_info = None
            for w in (3, 5, 7):
                use = sorted(i for i in range(1, w + 1) if i in avail and -i in avail)
                pre = grp[grp.offset.isin([-i for i in use])]
                post = grp[grp.offset.isin(use)]
                pre_n = int((pre.topic == tid).sum())
                post_n = int((post.topic == tid).sum())
                pre_tot = len(pre)
                post_tot = len(post)
                pp = (100 * (post_n / post_tot - pre_n / pre_tot)) if (pre_tot and post_tot) else None
                wins.append({
                    "half_window": w,
                    "days": len(use),
                    "pre_n": pre_n,
                    "pre_tot": pre_tot,
                    "post_n": post_n,
                    "post_tot": post_tot,
                    "pp": pp,
                })
                if w == 7:
                    max_info = (use, pre, post, pre_n, pre_tot, post_n, post_tot, pp)
            use, pre, post, pre_n, pre_tot, post_n, post_tot, base_pp = max_info
            # Leave-one-source-out
            doms = set(pre.domain.astype(str)) | set(post.domain.astype(str))
            pre_d = pre.groupby("domain").topic.agg(tot="size", hit=lambda s: int((s == tid).sum()))
            post_d = post.groupby("domain").topic.agg(tot="size", hit=lambda s: int((s == tid).sum()))
            src_pps = []
            for d in doms:
                pn = pre_n - (int(pre_d.loc[d, "hit"]) if d in pre_d.index else 0)
                pt = pre_tot - (int(pre_d.loc[d, "tot"]) if d in pre_d.index else 0)
                qn = post_n - (int(post_d.loc[d, "hit"]) if d in post_d.index else 0)
                qt = post_tot - (int(post_d.loc[d, "tot"]) if d in post_d.index else 0)
                if pt > 0 and qt > 0:
                    src_pps.append(float(100 * (qn / qt - pn / pt)))
            day_pps = []
            for i in use:
                p2 = pre[pre.offset != -i]
                q2 = post[post.offset != i]
                if len(p2) > 0 and len(q2) > 0:
                    day_pps.append(float(100 * ((q2.topic == tid).mean() - (p2.topic == tid).mean())))
            entry["sides"][side] = {
                "windows": wins,
                "source_range": [min(src_pps), max(src_pps)] if src_pps else [base_pp, base_pp],
                "day_pair_range": [min(day_pps), max(day_pps)] if day_pps else [base_pp, base_pp],
            }
        out.append(entry)
    return out


def sentiments(records, before, sent_col="sentiment_class"):
    result = {}
    for side in SIDES:
        group = records[records.community == side]
        original = before[before.community == side]
        result[side] = {
            "n": len(group), "before_n": len(original),
            "counts": [int((group[sent_col] == s).sum()) for s in SENTIMENTS],
            "before_counts": [int((original[sent_col] == s).sum()) for s in SENTIMENTS],
        }
    return result


def emotion_divergence(records, before, review_map=None):
    """Compare VADER vs Twitter-RoBERTa negative-rate gap (Conservative - Liberal, pp) dynamically."""
    rmap = review_map or {}
    r_col = "roberta_class" if "roberta_class" in records.columns else "sentiment_class"
    models = {}
    for key, col in (("vader", "sentiment_class"), ("roberta", r_col)):
        cur_stats = {}
        bef_stats = {}
        for side in SIDES:
            gc = records[records.community == side]
            gb = before[before.community == side]
            nc, nb = len(gc), len(gb)
            cur_stats[side] = (nc, (100.0 * int((gc[col] == "negative").sum()) / nc) if nc else None)
            bef_stats[side] = (nb, (100.0 * int((gb[col] == "negative").sum()) / nb) if nb else None)
        ln, lp = cur_stats["Liberal"]
        cn, cp = cur_stats["Conservative"]
        bln, blp = bef_stats["Liberal"]
        bcn, bcp = bef_stats["Conservative"]
        diff_pp = (cp - lp) if (cp is not None and lp is not None) else None
        bef_diff_pp = (bcp - blp) if (bcp is not None and blp is not None) else None
        models[key] = {
            "lib_n": int(ln),
            "con_n": int(cn),
            "lib_neg_pct": lp,
            "con_neg_pct": cp,
            "diff_pp": diff_pp,
            "before_lib_neg_pct": blp,
            "before_con_neg_pct": bcp,
            "before_diff_pp": bef_diff_pp,
        }
    vd = models["vader"]["diff_pp"]
    rd = models["roberta"]["diff_pp"]
    opposite = bool(vd is not None and rd is not None and ((vd > 0 and rd < 0) or (vd < 0 and rd > 0)))

    dis_df = records[records["sentiment_class"] != records[r_col]]
    items = []
    for row in dis_df.itertuples():
        cid = str(row.comment)
        full = re.sub(r"\s+", " ", str(row.text)).strip()
        rev = rmap.get(cid)
        h_cls, h_note = (rev[0], rev[1]) if rev else ("", "")
        vulgar = 1 if VULGAR_RE.search(full) else 0
        excerpt = full[:280] + ("…" if len(full) > 280 else "")
        items.append((0 if rev else 1, vulgar, abs(len(full) - 135), cid, {
            "comment": cid,
            "side": str(row.community),
            "date": str(row.date),
            "topic": int(row.topic),
            "thread": str(row.thread),
            "vader": str(row.sentiment_class),
            "roberta": str(getattr(row, r_col)),
            "human_class": h_cls,
            "note": h_note,
            "text": excerpt,
        }))
    items.sort(key=lambda x: x[:4])
    return {
        "models": models,
        "opposite_sign": opposite,
        "disagreement_count": int(len(dis_df)),
        "total_comments": int(len(records)),
        "disagreements": [x[-1] for x in items[:12]],
    }


def concordance(records, side, token, sent_col="sentiment_class"):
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
            "topic": int(row.topic), "sentiment": str(getattr(row, sent_col)),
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


def sentiments_daily(records, sent_col="sentiment_class"):
    result = {}
    for side in SIDES:
        group = records[records.community == side]
        rows = []
        for d in range(-7, 8):
            day = group[group.offset == d]
            rows.append({
                "n": int(len(day)),
                "neg": int((day[sent_col] == "negative").sum()),
                "neu": int((day[sent_col] == "neutral").sum()),
                "pos": int((day[sent_col] == "positive").sum()),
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
            "liberal_shared_posts": sum(lib_s[d] for d in overlap),
            "conservative_shared_posts": sum(con_s[d] for d in overlap),
            "jaccard": float(len(overlap) / len(union)) if union else 0.0,
            "jaccard_upper_bound": float(min(len(lib_set), len(con_set)) / max(len(lib_set), len(con_set))) if (lib_set and con_set) else 0.0,
            "exact_shared_urls": int(len((set(s_clean[s_clean.community == "Liberal"].url_key.fillna("").astype(str)) & set(s_clean[s_clean.community == "Conservative"].url_key.fillna("").astype(str))) - {""})) if "url_key" in s_clean.columns else 0,
        },
    }


def cross_history_summary(all_replies, threshold, min_history):
    matrix = []
    for cutoff in (3, 5, 6, 10, 20):
        row = {"cutoff": cutoff}
        for ev in ("election", "capitol"):
            sub = classify(all_replies[(all_replies.event == ev) & (all_replies.community == "Liberal")], threshold, cutoff)
            elig = sub[sub.eligible]
            cross = elig[elig.cross]
            pairs = Counter(tuple(sorted((r.source, r.target))) for r in cross.itertuples())
            row[ev] = {
                "cross": int(len(cross)),
                "eligible": int(len(elig)),
                "pairs": int(len(pairs)),
                "threads": int(cross.thread.nunique()) if len(cross) else 0,
                "top_pair": int(max(pairs.values())) if pairs else 0,
            }
        matrix.append(row)

    dyads = {}
    for ev in ("election", "capitol"):
        sub = classify(all_replies[(all_replies.event == ev) & (all_replies.community == "Liberal")], threshold, min_history)
        elig = sub[sub.eligible]
        cross = elig[elig.cross]
        p_map = defaultdict(list)
        for r in cross.itertuples():
            p_map[tuple(sorted((str(r.source), str(r.target))))].append(r)
        ordered = sorted(p_map.items(), key=lambda kv: (-len(kv[1]), kv[0]))
        pair_sizes = [len(v) for _, v in ordered]
        top_info = None
        if ordered:
            (ua, ub), rows = ordered[0]
            r0 = rows[0]
            ha = [int(r0.source_l), int(r0.source_c)] if str(r0.source) == ua else [int(r0.target_l), int(r0.target_c)]
            hb = [int(r0.source_l), int(r0.source_c)] if str(r0.source) == ub else [int(r0.target_l), int(r0.target_c)]
            top_info = {"users": [ua, ub], "n": len(rows), "topic": int(r0.topic), "history": [ha, hb]}
        dyads[ev] = {
            "cross": int(len(cross)),
            "eligible": int(len(elig)),
            "people_pairs": int(len(ordered)),
            "threads": int(cross.thread.nunique()) if len(cross) else 0,
            "pair_sizes": pair_sizes,
            "top_pair": top_info,
        }
    return matrix, dyads


def _build_stance_users(scoped_all, cross, threshold, min_history=5):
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
                    "group": classified_group(l_val, c_val, threshold, "", min_history),
                    "in_cross": uid in cross_users,
                    "replies": 0,
                }
            users[uid]["replies"] += 1
    return sorted(users.values(), key=lambda u: (-u["total"], u["id"]))


def network_metrics(edges, location, direction, author, target, comment_index, topic_rows, user="", threshold=0.8, min_history=5):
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
        "cross_people_pairs": len({tuple(sorted((r.source, r.target))) for r in cross.itertuples()}),
        "cross_threads": int(cross.thread.nunique()),
        "unique_cross_pairs": len({(r.thread, *sorted((r.source, r.target))) for r in cross.itertuples()}),
        "topics": topic_rows,
        "stance_users": _build_stance_users(scoped_all, cross, threshold, min_history),
        "reply_terms": [{"word": w, "count": n} for w, n in sorted(terms.items(), key=lambda kv: (-kv[1], kv[0]))[:12] if n >= 2]
    }
