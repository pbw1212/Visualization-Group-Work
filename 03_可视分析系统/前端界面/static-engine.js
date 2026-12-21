/* Pure client-side analysis engine mirroring analytics.py and server.py. */
(() => {
  "use strict";

  const ENGINE_BASE = (document.currentScript && document.currentScript.src) || location.href;
  const DATA_URL = new URL("./data.json", ENGINE_BASE).href;

  const SIDES = ["Liberal", "Conservative"];
  const SIDE_SET = new Set(SIDES);
  const SENTIMENTS = ["negative", "neutral", "positive"];
  const SENTIMENT_SET = new Set(SENTIMENTS);
  const METRICS = new Set(["comments", "weighted", "shares", "authors"]);
  const DIRECTIONS = new Set([
    "", "cross", "Liberal>Conservative", "Conservative>Liberal",
    "Liberal>Liberal", "Conservative>Conservative",
  ]);
  const THRESHOLDS = new Set([0.7, 0.8, 0.9]);
  const OFFSETS = Array.from({ length: 15 }, (_, i) => i - 7);
  const PRE_OFFSETS = [-7, -6, -5, -4, -3, -2, -1];
  const POST_OFFSETS = [1, 2, 3, 4, 5, 6, 7];

  const ENGLISH_STOP_BASE = [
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
  ];

  const EXTRA_COMMENT_STOP = [
    "don't", "dont", "don", "doesn't", "doesnt", "doesn", "didn't", "didnt", "didn",
    "can't", "cant", "won't", "wont", "isn't", "isnt", "isn", "aren't", "arent", "aren",
    "wasn't", "wasnt", "wasn", "weren't", "werent", "weren", "wouldn't", "wouldnt", "wouldn",
    "shouldn't", "shouldnt", "shouldn", "couldn't", "couldnt", "couldn", "haven't", "havent",
    "haven", "hasn't", "hasnt", "hasn", "it's", "that's", "thats", "there's", "what's",
    "who's", "he's", "she's", "i'm", "i've", "ive", "i'll", "i'd", "you're", "youre",
    "you've", "you'll", "they're", "they've", "we're", "we've", "let's",
    "does", "did", "just", "really", "actually", "going", "gonna", "think", "know",
    "people", "make", "made", "want", "say", "said", "like", "time", "way", "thing",
    "things", "good", "right", "got", "get", "let", "look", "come", "need", "sure",
    "lot", "try", "trying", "doing", "done", "yeah", "yes", "pretty", "maybe",
    "probably", "mean", "better", "long", "hour", "fuck", "fucking", "fucked",
    "shit", "shitty", "user",
  ];

  const UNIGRAM_STOP = new Set([...ENGLISH_STOP_BASE, ...EXTRA_COMMENT_STOP]);
  const TOKEN_RE_G = /[a-z]{3,}(?:'[a-z]+)?/g;
  const TOKEN_RE_FULL = /^[a-z]{3,}(?:'[a-z]+)?$/;
  const VALID_TOKEN_PARAM_RE = /^[\w' -]+$/;
  const VALID_DOMAIN_PARAM_RE = /^[a-z0-9.-]+$/;
  const VULGAR_RE = /\b(?:fuck(?:ing|ed|s)?|shit(?:ty)?|bitch|cunt|asshole)\b/i;
  const INT_RE = /^[+-]?\d+$/;

  function cmpStr(a, b) {
    return a < b ? -1 : (a > b ? 1 : 0);
  }

  function pyLen(str) {
    let n = 0;
    for (let i = 0; i < str.length; i++) {
      const code = str.charCodeAt(i);
      if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
        const next = str.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) i += 1;
      }
      n += 1;
    }
    return n;
  }

  function pyRound(x) {
    const n = Math.floor(x);
    const r = x - n;
    if (r > 0.5) return n + 1;
    if (r < 0.5) return n;
    return (n % 2 === 0) ? n : n + 1;
  }

  function escRegex(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  function rawTokens(text) {
    return String(text).toLowerCase().match(TOKEN_RE_G) || [];
  }

  function extractUnigramsSet(text) {
    const s = new Set();
    const raw = rawTokens(text);
    for (let i = 0; i < raw.length; i++) {
      if (!UNIGRAM_STOP.has(raw[i])) s.add(raw[i]);
    }
    return s;
  }

  function extractBigramsSet(text) {
    const s = new Set();
    const raw = rawTokens(text);
    for (let i = 0; i < raw.length - 1; i++) {
      const a = raw[i];
      const b = raw[i + 1];
      if (!UNIGRAM_STOP.has(a) && !UNIGRAM_STOP.has(b)) {
        s.add(a + " " + b);
      }
    }
    return s;
  }

  function isCanonicalUnigram(token) {
    return !token.includes(" ") && TOKEN_RE_FULL.test(token) && !UNIGRAM_STOP.has(token);
  }

  function isCanonicalBigram(token) {
    const parts = token.split(" ");
    return parts.length === 2 && isCanonicalUnigram(parts[0]) && isCanonicalUnigram(parts[1]);
  }

  function phrasePattern(token) {
    const parts = token.trim().split(/\s+/).filter(Boolean);
    return new RegExp("(?<!\\w)" + parts.map(escRegex).join("\\s+") + "(?!\\w)", "i");
  }

  function matchesToken(row, token, compiledPattern) {
    if (!token.includes(" ")) {
      if (isCanonicalUnigram(token)) return row.token_set.has(token);
      return compiledPattern.test(row.text);
    }
    if (isCanonicalBigram(token)) return row.bigram_set.has(token);
    return compiledPattern.test(row.text);
  }

  function classifiedGroup(liberal, conservative, threshold, prior) {
    if (prior === "unfetched" || prior === "unsampled") return prior;
    const total = liberal + conservative;
    if (total < 5) return "insufficient";
    if (liberal / total >= threshold) return "Liberal";
    if (conservative / total >= threshold) return "Conservative";
    return "mixed";
  }

  function classifyEdges(edges, threshold) {
    const out = new Array(edges.length);
    for (let i = 0; i < edges.length; i++) {
      const e = edges[i];
      let sg = e.source_group;
      let tg = e.target_group;
      if (threshold !== 0.8) {
        sg = classifiedGroup(e.source_l, e.source_c, threshold, sg);
        tg = classifiedGroup(e.target_l, e.target_c, threshold, tg);
      }
      const eligible = e.selected && SIDE_SET.has(sg) && SIDE_SET.has(tg);
      const cross = eligible && sg !== tg;
      out[i] = {
        event: e.event,
        offset: e.offset,
        community: e.community,
        thread: e.thread,
        comment: e.comment,
        topic: e.topic,
        selected: e.selected,
        source: e.source,
        target: e.target,
        source_group: sg,
        target_group: tg,
        source_l: e.source_l,
        source_c: e.source_c,
        target_l: e.target_l,
        target_c: e.target_c,
        parent_text: e.parent_text,
        eligible,
        cross,
      };
    }
    return out;
  }

  function selectEdges(edges, location = "", direction = "", author = "", target = "", user = "") {
    let srcGroup = "";
    let dstGroup = "";
    if (direction && direction !== "cross") {
      const parts = direction.split(">");
      srcGroup = parts[0];
      dstGroup = parts[1];
    }
    const out = [];
    for (let i = 0; i < edges.length; i++) {
      const e = edges[i];
      if (!e.eligible) continue;
      if (location && e.community !== location) continue;
      if (direction === "cross") {
        if (!e.cross) continue;
      } else if (direction) {
        if (e.source_group !== srcGroup || e.target_group !== dstGroup) continue;
      }
      if (author && e.source !== author) continue;
      if (target && e.target !== target) continue;
      if (user && e.source !== user && e.target !== user) continue;
      out.push(e);
    }
    return out;
  }

  function filterComments(records, edges, opts) {
    const token = opts.token || "";
    const sentiment = opts.sentiment || "";
    const location = opts.location || "";
    const direction = opts.direction || "";
    const author = opts.author || "";
    const target = opts.target || "";
    const user = opts.user || "";
    const domain = opts.domain || "";
    let permitted = null;
    if (location || direction || author || target || user) {
      const chosen = selectEdges(edges, location, direction, author, target, user);
      permitted = new Set();
      for (let i = 0; i < chosen.length; i++) permitted.add(chosen[i].comment);
    }
    const pat = token ? phrasePattern(token) : null;
    const out = [];
    for (let i = 0; i < records.length; i++) {
      const r = records[i];
      if (permitted && !permitted.has(r.comment)) continue;
      if (domain && r.domain !== domain) continue;
      if (sentiment && r.sentiment_class !== sentiment) continue;
      if (token && !matchesToken(r, token, pat)) continue;
      out.push(r);
    }
    return out;
  }

  function topicFilter(records, topic) {
    if (topic === -1) return records;
    const out = [];
    for (let i = 0; i < records.length; i++) {
      if (records[i].topic === topic) out.push(records[i]);
    }
    return out;
  }

  function countStats(records) {
    const authors = new Set();
    const threads = new Set();
    for (let i = 0; i < records.length; i++) {
      authors.add(records[i].author);
      threads.add(records[i].thread);
    }
    return { comments: records.length, authors: authors.size, threads: threads.size };
  }

  function dailySeries(records, metric, missingSet) {
    const values = {};
    for (let si = 0; si < SIDES.length; si++) {
      const side = SIDES[si];
      if (metric === "authors") {
        const sets = new Map();
        for (let i = 0; i < records.length; i++) {
          const r = records[i];
          if (r.community !== side) continue;
          let st = sets.get(r.offset);
          if (!st) { st = new Set(); sets.set(r.offset, st); }
          st.add(r.author);
        }
        values[side] = OFFSETS.map(d => missingSet.has(d) ? null : (sets.has(d) ? sets.get(d).size : 0));
      } else if (metric === "weighted") {
        const sums = new Map();
        for (let i = 0; i < records.length; i++) {
          const r = records[i];
          if (r.community !== side) continue;
          sums.set(r.offset, (sums.get(r.offset) || 0) + r.weight);
        }
        values[side] = OFFSETS.map(d => missingSet.has(d) ? null : (sums.has(d) ? pyRound(sums.get(d)) : 0));
      } else {
        const cnts = new Map();
        for (let i = 0; i < records.length; i++) {
          const r = records[i];
          if (r.community !== side) continue;
          cnts.set(r.offset, (cnts.get(r.offset) || 0) + 1);
        }
        values[side] = OFFSETS.map(d => missingSet.has(d) ? null : (cnts.has(d) ? cnts.get(d) : 0));
      }
    }
    return values;
  }

  function rankTerms(records, before, fieldName, minTotal, minAuthors, pinMatch) {
    const counters = { Liberal: new Map(), Conservative: new Map() };
    const oldCounters = { Liberal: new Map(), Conservative: new Map() };
    const sizes = { Liberal: 0, Conservative: 0 };
    const oldSizes = { Liberal: 0, Conservative: 0 };
    const authors = new Map();

    for (let i = 0; i < records.length; i++) {
      const r = records[i];
      if (!SIDE_SET.has(r.community)) continue;
      sizes[r.community] += 1;
      const counter = counters[r.community];
      for (const term of r[fieldName]) {
        counter.set(term, (counter.get(term) || 0) + 1);
        let au = authors.get(term);
        if (!au) { au = new Set(); authors.set(term, au); }
        au.add(r.author);
      }
    }
    for (let i = 0; i < before.length; i++) {
      const r = before[i];
      if (!SIDE_SET.has(r.community)) continue;
      oldSizes[r.community] += 1;
      const counter = oldCounters[r.community];
      for (const term of r[fieldName]) {
        counter.set(term, (counter.get(term) || 0) + 1);
      }
    }

    function item(word, overrideCounts = null, overrideOld = null) {
      const n = overrideCounts || [counters.Liberal.get(word) || 0, counters.Conservative.get(word) || 0];
      const oldN = overrideOld || [oldCounters.Liberal.get(word) || 0, oldCounters.Conservative.get(word) || 0];
      const ns = [sizes.Liberal, sizes.Conservative];
      const oldNs = [oldSizes.Liberal, oldSizes.Conservative];
      const rate = n.map((x, idx) => (ns[idx] ? (1000 * x / ns[idx]) : null));
      const oldRate = oldN.map((x, idx) => (oldNs[idx] ? (1000 * x / oldNs[idx]) : null));
      const [a, b] = n;
      const [n1, n2] = ns;
      const auSet = authors.get(word);
      const valid = Boolean(n1 && n2 && (a + b >= minTotal) && auSet && auSet.size >= minAuthors);
      let z = null;
      if (valid) {
        const variance = 1 / (a + 0.5) + 1 / (n1 - a + 0.5) + 1 / (b + 0.5) + 1 / (n2 - b + 0.5);
        z = (Math.log((a + 0.5) / (n1 - a + 0.5)) - Math.log((b + 0.5) / (n2 - b + 0.5))) / Math.sqrt(variance);
      }
      return {
        word,
        counts: n,
        rates: rate,
        before_counts: oldN,
        before_rates: oldRate,
        qualified: valid,
        z,
      };
    }

    const qualified = [];
    for (const word of authors.keys()) {
      const r = item(word);
      if (r.qualified) qualified.push(r);
    }
    qualified.sort((a, b) => {
      const dz = Math.abs(b.z) - Math.abs(a.z);
      if (dz !== 0) return dz;
      return cmpStr(a.word, b.word);
    });

    let selected = null;
    let display;
    if (pinMatch) {
      const canonical = pinMatch.includes(" ") ? isCanonicalBigram(pinMatch) : isCanonicalUnigram(pinMatch);
      if (canonical && authors.has(pinMatch)) {
        selected = item(pinMatch);
      } else {
        const pat = phrasePattern(pinMatch);
        const curC = [0, 0];
        const oldC = [0, 0];
        for (let i = 0; i < records.length; i++) {
          const r = records[i];
          const idx = r.community === "Liberal" ? 0 : (r.community === "Conservative" ? 1 : -1);
          if (idx >= 0 && matchesToken(r, pinMatch, pat)) curC[idx] += 1;
        }
        for (let i = 0; i < before.length; i++) {
          const r = before[i];
          const idx = r.community === "Liberal" ? 0 : (r.community === "Conservative" ? 1 : -1);
          if (idx >= 0 && matchesToken(r, pinMatch, pat)) oldC[idx] += 1;
        }
        selected = item(pinMatch, curC, oldC);
      }
      display = [selected];
      for (let i = 0; i < qualified.length && display.length < 10; i++) {
        if (qualified[i].word !== pinMatch) display.push(qualified[i]);
      }
    } else {
      display = qualified.slice(0, 10);
    }
    return { display, selected, sizes, oldSizes, eligible: qualified.length };
  }

  function wordMetrics(records, before, pin) {
    const isPhrase = Boolean(pin && pin.includes(" "));
    const w = rankTerms(records, before, "token_set", 20, 5, isPhrase ? "" : pin);
    const p = rankTerms(records, before, "bigram_set", 6, 4, isPhrase ? pin : "");
    return {
      rows: w.display,
      phrases: p.display,
      pinned: isPhrase ? p.selected : w.selected,
      sizes: w.sizes,
      before_sizes: w.oldSizes,
      eligible_words: w.eligible,
      eligible_phrases: p.eligible,
    };
  }

  function sentimentMetrics(records, before) {
    const result = {};
    for (let si = 0; si < SIDES.length; si++) {
      const side = SIDES[si];
      const counts = [0, 0, 0];
      const beforeCounts = [0, 0, 0];
      let n = 0;
      let bn = 0;
      for (let i = 0; i < records.length; i++) {
        const r = records[i];
        if (r.community !== side) continue;
        n += 1;
        const idx = SENTIMENTS.indexOf(r.sentiment_class);
        if (idx >= 0) counts[idx] += 1;
      }
      for (let i = 0; i < before.length; i++) {
        const r = before[i];
        if (r.community !== side) continue;
        bn += 1;
        const idx = SENTIMENTS.indexOf(r.sentiment_class);
        if (idx >= 0) beforeCounts[idx] += 1;
      }
      result[side] = { n, before_n: bn, counts, before_counts: beforeCounts };
    }
    return result;
  }

  function sentimentDailyMetrics(records) {
    const result = {};
    for (let si = 0; si < SIDES.length; si++) {
      const side = SIDES[si];
      const buckets = OFFSETS.map(() => ({ n: 0, neg: 0, neu: 0, pos: 0 }));
      for (let i = 0; i < records.length; i++) {
        const r = records[i];
        if (r.community !== side) continue;
        const b = buckets[r.offset + 7];
        b.n += 1;
        if (r.sentiment_class === "negative") b.neg += 1;
        else if (r.sentiment_class === "neutral") b.neu += 1;
        else if (r.sentiment_class === "positive") b.pos += 1;
      }
      result[side] = buckets;
    }
    return result;
  }

  function domainMetrics(sharesPeriod, commentsPeriod) {
    const libS = new Map();
    const conS = new Map();
    for (let i = 0; i < sharesPeriod.length; i++) {
      const s = sharesPeriod[i];
      if (!s.domain) continue;
      const target = s.community === "Liberal" ? libS : (s.community === "Conservative" ? conS : null);
      if (target) target.set(s.domain, (target.get(s.domain) || 0) + 1);
    }
    const libC = new Map();
    const conC = new Map();
    for (let i = 0; i < commentsPeriod.length; i++) {
      const c = commentsPeriod[i];
      if (!c.domain) continue;
      const target = c.community === "Liberal" ? libC : (c.community === "Conservative" ? conC : null);
      if (target) target.set(c.domain, (target.get(c.domain) || 0) + 1);
    }
    const overlap = new Set();
    const union = new Set();
    let libTotal = 0;
    let conTotal = 0;
    for (const [d, n] of libS.entries()) {
      union.add(d);
      libTotal += n;
      if (conS.has(d)) overlap.add(d);
    }
    for (const [d, n] of conS.entries()) {
      union.add(d);
      conTotal += n;
    }
    const topLib = Array.from(libS.entries())
      .sort((a, b) => (b[1] - a[1]) || cmpStr(a[0], b[0]))
      .slice(0, 10)
      .map(([domain, shares]) => ({ domain, shares, comments: libC.get(domain) || 0, shared: overlap.has(domain) }));
    const topCon = Array.from(conS.entries())
      .sort((a, b) => (b[1] - a[1]) || cmpStr(a[0], b[0]))
      .slice(0, 10)
      .map(([domain, shares]) => ({ domain, shares, comments: conC.get(domain) || 0, shared: overlap.has(domain) }));
    const allRows = Array.from(union)
      .sort((a, b) => (((libS.get(b) || 0) + (conS.get(b) || 0)) - ((libS.get(a) || 0) + (conS.get(a) || 0))) || cmpStr(a, b))
      .slice(0, 60)
      .map(domain => ({ domain, Liberal: libS.get(domain) || 0, Conservative: conS.get(domain) || 0, shared: overlap.has(domain) }));
    return {
      Liberal: topLib,
      Conservative: topCon,
      all_rows: allRows,
      stats: {
        liberal_shares: libTotal,
        conservative_shares: conTotal,
        liberal_domains: libS.size,
        conservative_domains: conS.size,
        overlap_domains: overlap.size,
        jaccard: union.size ? (overlap.size / union.size) : 0.0,
      },
    };
  }

  function buildStanceUsers(scopedAll, cross, threshold) {
    const crossUsers = new Set();
    for (let i = 0; i < cross.length; i++) {
      crossUsers.add(cross[i].source);
      crossUsers.add(cross[i].target);
    }
    const users = new Map();
    for (let i = 0; i < scopedAll.length; i++) {
      const e = scopedAll[i];
      if (!e.selected) continue;
      for (const role of ["source", "target"]) {
        const grp = e[role + "_group"];
        if (grp === "unfetched" || grp === "unsampled") continue;
        const uid = String(e[role]);
        let u = users.get(uid);
        if (!u) {
          const lVal = e[role + "_l"];
          const cVal = e[role + "_c"];
          const total = lVal + cVal;
          u = {
            id: uid,
            l: lVal,
            c: cVal,
            total,
            c_share: total > 0 ? (cVal / total) : null,
            group: classifiedGroup(lVal, cVal, threshold, ""),
            in_cross: crossUsers.has(uid),
            replies: 0,
          };
          users.set(uid, u);
        }
        u.replies += 1;
      }
    }
    return Array.from(users.values()).sort((a, b) => (b.total - a.total) || cmpStr(a.id, b.id));
  }

  function cleanWhitespace(text) {
    return String(text).replace(/\s+/g, " ").trim();
  }

  function sampleExamples(records, side, topicTerms) {
    const items = [];
    for (let i = 0; i < records.length; i++) {
      const r = records[i];
      if (r.community !== side) continue;
      const len = pyLen(r.text);
      const isLong = (len < 25 || len > 220) ? 1 : 0;
      const vulgar = VULGAR_RE.test(r.text) ? 1 : 0;
      const terms = topicTerms.get(r.topic);
      let relevance = 0;
      if (terms) {
        for (const tok of r.token_set) {
          if (terms.has(tok)) relevance += 1;
        }
      }
      const priority = Math.abs(len - 125);
      items.push({ r, vulgar, isLong, relevance, priority });
    }
    if (!items.length) return [];
    items.sort((a, b) => (
      (a.vulgar - b.vulgar) ||
      (a.isLong - b.isLong) ||
      (b.relevance - a.relevance) ||
      (a.priority - b.priority) ||
      cmpStr(a.r.comment, b.r.comment)
    ));
    const out = [];
    const limit = Math.min(12, items.length);
    for (let i = 0; i < limit; i++) {
      const r = items[i].r;
      const clean = cleanWhitespace(r.text);
      let excerpt = clean;
      if (pyLen(clean) > 165) {
        const head = Array.from(clean).slice(0, 162).join("");
        const sp = head.lastIndexOf(" ");
        excerpt = (sp >= 0 ? head.slice(0, sp) : head) + "…";
      }
      out.push({
        text: excerpt,
        full: clean,
        topic: r.topic,
        date: r.date,
        thread: r.thread,
        sentiment: r.sentiment_class,
        highlight: "",
      });
    }
    return out;
  }

  function concordanceExamples(records, side, token) {
    const pat = phrasePattern(token);
    const items = [];
    for (let i = 0; i < records.length; i++) {
      const r = records[i];
      if (r.community !== side) continue;
      if (!matchesToken(r, token, pat)) continue;
      const full = cleanWhitespace(r.text);
      const m = pat.exec(full);
      let snippet;
      let highlight = "";
      if (m) {
        const fullChars = Array.from(full);
        const mStart = pyLen(full.slice(0, m.index));
        const mEnd = mStart + pyLen(m[0]);
        const start = Math.max(0, mStart - 75);
        const end = Math.min(fullChars.length, mEnd + 95);
        snippet = (start ? "…" : "") + fullChars.slice(start, end).join("") + (end < fullChars.length ? "…" : "");
        highlight = token;
      } else {
        const fullChars = Array.from(full);
        snippet = fullChars.slice(0, 165).join("") + (fullChars.length > 165 ? "…" : "");
      }
      const vulgar = VULGAR_RE.test(full) ? 1 : 0;
      const dist = Math.abs(pyLen(full) - 135);
      items.push({
        vulgar,
        dist,
        comment: r.comment,
        payload: {
          text: snippet,
          full,
          date: r.date,
          thread: r.thread,
          topic: r.topic,
          sentiment: r.sentiment_class,
          highlight,
        },
      });
    }
    items.sort((a, b) => (
      (a.vulgar - b.vulgar) ||
      (a.dist - b.dist) ||
      cmpStr(a.comment, b.comment)
    ));
    return items.slice(0, 12).map(x => x.payload);
  }

  function funnelStats(frame) {
    const total = frame.length;
    let sampled = 0;
    let unfetched = 0;
    let eligible = 0;
    let insufficient = 0;
    let mixed = 0;
    for (let i = 0; i < total; i++) {
      const e = frame[i];
      if (!e.selected) continue;
      sampled += 1;
      const sg = e.source_group;
      const tg = e.target_group;
      if (sg === "unfetched" || tg === "unfetched") {
        unfetched += 1;
      } else if (e.eligible) {
        eligible += 1;
      } else if (sg === "insufficient" || tg === "insufficient") {
        insufficient += 1;
      } else {
        mixed += 1;
      }
    }
    return {
      all: total,
      sampled,
      unsampled: total - sampled,
      unfetched,
      eligible,
      insufficient,
      mixed,
    };
  }

  function networkMetrics(edges, location, direction, author, target, commentIndex, topicRows, user = "", threshold = 0.8) {
    const eligible = [];
    const scoped = [];
    const scopedAll = [];
    const cross = [];
    let sampledAll = 0;

    const matrix = [[0, 0], [0, 0]];
    const grouped = {
      Liberal: { eligible: 0, cross: 0, all: 0, sampled: 0 },
      Conservative: { eligible: 0, cross: 0, all: 0, sampled: 0 },
    };
    const commEdges = { Liberal: [], Conservative: [] };

    for (let i = 0; i < edges.length; i++) {
      const e = edges[i];
      if (SIDE_SET.has(e.community)) {
        commEdges[e.community].push(e);
        grouped[e.community].all += 1;
        if (e.selected) grouped[e.community].sampled += 1;
        if (e.eligible) {
          grouped[e.community].eligible += 1;
          if (e.cross) grouped[e.community].cross += 1;
        }
      }
      if (e.eligible) eligible.push(e);
      if (!location || e.community === location) {
        scopedAll.push(e);
        if (e.selected) sampledAll += 1;
        if (e.eligible) {
          scoped.push(e);
          if (e.cross) cross.push(e);
          const ai = e.source_group === "Liberal" ? 0 : 1;
          const bi = e.target_group === "Liberal" ? 0 : 1;
          matrix[ai][bi] += 1;
        }
      }
    }

    const funnel = {
      total: funnelStats(scopedAll),
      communities: {
        Liberal: funnelStats(commEdges.Liberal),
        Conservative: funnelStats(commEdges.Conservative),
      },
    };

    const chosen = selectEdges(edges, location, direction || "cross", author, target, user);

    const bySource = new Map();
    for (let i = 0; i < chosen.length; i++) {
      const e = chosen[i];
      let g = bySource.get(e.source);
      if (!g) {
        g = { n: 0, targets: new Set(), threads: new Set(), group: e.source_group };
        bySource.set(e.source, g);
      }
      g.n += 1;
      g.targets.add(e.target);
      g.threads.add(e.thread);
    }
    const ranking = [];
    for (const [uid, g] of bySource.entries()) {
      ranking.push({ id: String(uid), n: g.n, others: g.targets.size, threads: g.threads.size, group: String(g.group) });
    }
    ranking.sort((a, b) => (b.n - a.n) || cmpStr(a.id, b.id));
    for (let i = 0; i < ranking.length; i++) {
      ranking[i].rank = (i === 0 || ranking[i].n !== ranking[i - 1].n) ? (i + 1) : ranking[i - 1].rank;
    }

    const nodeMap = new Map();
    for (let i = 0; i < chosen.length; i++) {
      const e = chosen[i];
      if (!nodeMap.has(e.source)) {
        nodeMap.set(e.source, {
          id: String(e.source),
          group: String(e.source_group),
          sent: 0,
          received: 0,
          history: [e.source_l, e.source_c],
        });
      }
      if (!nodeMap.has(e.target)) {
        nodeMap.set(e.target, {
          id: String(e.target),
          group: String(e.target_group),
          sent: 0,
          received: 0,
          history: [e.target_l, e.target_c],
        });
      }
      nodeMap.get(e.source).sent += 1;
      nodeMap.get(e.target).received += 1;
    }
    const nodes = Array.from(nodeMap.values());
    nodes.sort((a, b) => (
      ((b.sent + b.received) - (a.sent + a.received)) ||
      (b.sent - a.sent) ||
      cmpStr(a.id, b.id)
    ));

    const pairMap = new Map();
    for (let i = 0; i < chosen.length; i++) {
      const e = chosen[i];
      const a = e.source <= e.target ? e.source : e.target;
      const b = e.source <= e.target ? e.target : e.source;
      const key = e.thread + "\0" + a + "\0" + b;
      let entry = pairMap.get(key);
      if (!entry) {
        entry = { thread: e.thread, a, b, rows: [] };
        pairMap.set(key, entry);
      }
      entry.rows.push(e);
    }
    const orderedPairs = Array.from(pairMap.values());
    orderedPairs.sort((x, y) => (
      (y.rows.length - x.rows.length) ||
      cmpStr(x.thread, y.thread) ||
      cmpStr(x.a, y.a) ||
      cmpStr(x.b, y.b)
    ));
    const pairRows = orderedPairs.map(({ thread, a, b, rows }) => {
      const first = rows[0];
      const groupA = first.source === a ? first.source_group : first.target_group;
      const groupB = first.source === a ? first.target_group : first.source_group;
      let ab = 0;
      let ba = 0;
      for (let i = 0; i < rows.length; i++) {
        if (rows[i].source === a) ab += 1;
        else ba += 1;
      }
      const sortedRows = rows.slice().sort((x, y) => (x.offset - y.offset) || cmpStr(x.comment, y.comment));
      return {
        thread,
        a,
        b,
        group_a: groupA,
        group_b: groupB,
        ab,
        ba,
        n: rows.length,
        community: first.community,
        topic: first.topic,
        replies: sortedRows.map(r => {
          const cm = commentIndex.get(r.comment);
          return {
            source: r.source,
            target: r.target,
            source_group: r.source_group,
            target_group: r.target_group,
            parent: String(r.parent_text),
            child: String(cm.text),
            date: String(cm.date),
            source_history: [r.source_l, r.source_c],
            target_history: [r.target_l, r.target_c],
          };
        }),
      };
    });

    const dedupDir = new Set();
    let uniqueCrossDirs = 0;
    for (let i = 0; i < scoped.length; i++) {
      const e = scoped[i];
      const dk = e.thread + "\0" + e.source + "\0" + e.target;
      if (!dedupDir.has(dk)) {
        dedupDir.add(dk);
        if (e.cross) uniqueCrossDirs += 1;
      }
    }
    const crossPairs = new Set();
    for (let i = 0; i < cross.length; i++) {
      const e = cross[i];
      const a = e.source <= e.target ? e.source : e.target;
      const b = e.source <= e.target ? e.target : e.source;
      crossPairs.add(e.thread + "\0" + a + "\0" + b);
    }

    const termCounts = new Map();
    for (let i = 0; i < chosen.length; i++) {
      const cm = commentIndex.get(chosen[i].comment);
      for (const tok of cm.token_set) {
        termCounts.set(tok, (termCounts.get(tok) || 0) + 1);
      }
    }
    const replyTerms = Array.from(termCounts.entries())
      .sort((a, b) => (b[1] - a[1]) || cmpStr(a[0], b[0]))
      .slice(0, 12)
      .filter(([, n]) => n >= 2)
      .map(([word, count]) => ({ word, count }));

    return {
      matrix,
      eligible: scoped.length,
      cross: cross.length,
      all: scopedAll.length,
      sampled: sampledAll,
      communities: grouped,
      funnel,
      ranking,
      nodes,
      pairs: pairRows,
      selected: chosen.length,
      unique_directions: dedupDir.size,
      unique_cross_directions: uniqueCrossDirs,
      unique_cross_pairs: crossPairs.size,
      topics: topicRows,
      stance_users: buildStanceUsers(scopedAll, cross, threshold),
      reply_terms: replyTerms,
    };
  }

  function makeResponse(status, payload) {
    const body = JSON.stringify(payload);
    return {
      ok: status >= 200 && status < 300,
      status,
      async json() {
        return JSON.parse(body);
      },
      async text() {
        return body;
      },
    };
  }

  function parseIntParam(params, key, fallback) {
    if (!params.has(key)) return { ok: true, value: fallback };
    const raw = params.get(key);
    if (!INT_RE.test(raw)) return { ok: false, value: null };
    return { ok: true, value: parseInt(raw, 10) };
  }

  function parseFloatParam(params, key, fallback) {
    if (!params.has(key)) return { ok: true, value: fallback };
    const raw = params.get(key);
    if (raw === "") return { ok: false, value: null };
    const num = Number(raw);
    if (!Number.isFinite(num)) return { ok: false, value: null };
    return { ok: true, value: num };
  }

  let datasetPromise = null;
  const viewCache = new Map();
  const MAX_CACHE = 256;

  async function loadData() {
    if (!datasetPromise) {
      datasetPromise = fetch(DATA_URL).then(async res => {
        if (!res.ok) throw new Error("Failed to load data.json (" + res.status + ")");
        const raw = await res.json();
        const topicTerms = new Map();
        const topicIds = [];
        for (const [k, words] of Object.entries(raw.topic_terms)) {
          const tid = parseInt(k, 10);
          topicIds.push(tid);
          topicTerms.set(tid, new Set(words));
        }
        topicIds.sort((a, b) => a - b);
        const topicIdSet = new Set(topicIds);

        const threadIndex = new Map();
        const threadsByEvent = new Map();
        for (let i = 0; i < raw.threads.length; i++) {
          const row = raw.threads[i];
          const tObj = {
            thread: row[0],
            event: row[1],
            community: row[2],
            topic: row[3],
            title: String(row[4]),
            domain: String(row[5]),
            offset: row[6],
          };
          threadIndex.set(row[0], tObj);
          let tArr = threadsByEvent.get(tObj.event);
          if (!tArr) { tArr = []; threadsByEvent.set(tObj.event, tArr); }
          tArr.push(tObj);
        }

        const commentsByEvent = new Map();
        const commentIndex = new Map();
        for (let i = 0; i < raw.comments.length; i++) {
          const row = raw.comments[i];
          const text = String(row[10]);
          const tInfo = threadIndex.get(row[3]);
          const obj = {
            event: row[0],
            offset: row[1],
            community: row[2],
            thread: row[3],
            comment: row[4],
            author: row[5],
            topic: row[6],
            weight: row[7],
            date: String(row[8]),
            sentiment_class: String(row[9]),
            text,
            domain: tInfo ? tInfo.domain : "",
            token_set: extractUnigramsSet(text),
            bigram_set: extractBigramsSet(text),
          };
          commentIndex.set(obj.comment, obj);
          let arr = commentsByEvent.get(obj.event);
          if (!arr) { arr = []; commentsByEvent.set(obj.event, arr); }
          arr.push(obj);
        }

        const sharesByEvent = new Map();
        for (let i = 0; i < raw.shares.length; i++) {
          const row = raw.shares[i];
          const obj = { event: row[0], offset: row[1], community: row[2], topic: row[3], domain: String(row[4] || "") };
          let arr = sharesByEvent.get(obj.event);
          if (!arr) { arr = []; sharesByEvent.set(obj.event, arr); }
          arr.push(obj);
        }

        const repliesByEvent = new Map();
        for (let i = 0; i < raw.replies.length; i++) {
          const row = raw.replies[i];
          const obj = {
            event: row[0],
            offset: row[1],
            community: row[2],
            thread: row[3],
            comment: row[4],
            topic: row[5],
            selected: Boolean(row[6]),
            source: row[7],
            target: row[8],
            source_group: row[9],
            target_group: row[10],
            source_l: row[11],
            source_c: row[12],
            target_l: row[13],
            target_c: row[14],
            parent_text: String(row[15]),
          };
          let arr = repliesByEvent.get(obj.event);
          if (!arr) { arr = []; repliesByEvent.set(obj.event, arr); }
          arr.push(obj);
        }

        return {
          meta: raw.meta,
          events: raw.meta.events,
          topics: raw.meta.topics,
          topicIds,
          topicIdSet,
          topicTerms,
          titleTranslations: raw.title_translations || {},
          commentsByEvent,
          commentIndex,
          sharesByEvent,
          threadIndex,
          threadsByEvent,
          threadProjection: raw.topic_projection ? raw.topic_projection.threads : {},
          repliesByEvent,
        };
      });
    }
    return datasetPromise;
  }

  function threadInfo(ds, threadId, count) {
    const row = ds.threadIndex.get(threadId);
    const title = String(row.title);
    return {
      id: threadId,
      count,
      title,
      translation: ds.titleTranslations[title] || "",
      side: row.community,
      topic: row.topic,
      domain: row.domain,
    };
  }

  function groupThreads(ds, records) {
    const counts = new Map();
    for (let i = 0; i < records.length; i++) {
      const tid = records[i].thread;
      counts.set(tid, (counts.get(tid) || 0) + 1);
    }
    return Array.from(counts.entries())
      .sort((a, b) => (b[1] - a[1]) || cmpStr(a[0], b[0]))
      .map(([tid, n]) => threadInfo(ds, tid, n));
  }

  function addDaysISO(iso, delta) {
    const [y, m, d] = iso.split("-").map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d + delta));
    const yy = dt.getUTCFullYear();
    const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
    const dd = String(dt.getUTCDate()).padStart(2, "0");
    return `${yy}-${mm}-${dd}`;
  }

  function computeView(ds, params) {
    const event = params.has("event") ? params.get("event") : "election";
    const loP = parseIntParam(params, "lo", 0);
    const hiP = parseIntParam(params, "hi", 0);
    let metric = params.has("metric") ? params.get("metric") : "comments";
    const topicP = parseIntParam(params, "topic", -1);
    const side = params.has("side") ? params.get("side") : "Conservative";
    const exclude = params.has("exclude") ? params.get("exclude") : "";
    let inspect = params.has("inspect") ? params.get("inspect") : "";
    const token = params.has("token") ? params.get("token") : "";
    const sentiment = params.has("sentiment") ? params.get("sentiment") : "";
    const direction = params.has("direction") ? params.get("direction") : "";
    const author = params.has("author") ? params.get("author") : "";
    const target = params.has("target") ? params.get("target") : "";
    const user = params.has("user") ? params.get("user") : "";
    const location = params.has("location") ? params.get("location") : "";
    const domain = params.has("domain") ? params.get("domain") : "";
    const thresholdP = parseFloatParam(params, "threshold", 0.8);
    const emotionScope = params.has("emotion_scope") ? params.get("emotion_scope") : "all";

    if (!loP.ok || !hiP.ok || !topicP.ok || !thresholdP.ok) {
      return { status: 400, payload: { detail: "筛选条件不合法" } };
    }
    const lo = loP.value;
    const hi = hiP.value;
    const topic = topicP.value;
    const threshold = thresholdP.value;

    if (
      !Object.prototype.hasOwnProperty.call(ds.events, event) ||
      !(lo >= -7 && lo <= hi && hi <= 7) ||
      !METRICS.has(metric) ||
      !(topic === -1 || ds.topicIdSet.has(topic)) ||
      !SIDE_SET.has(side)
    ) {
      return { status: 400, payload: { detail: "筛选条件不合法" } };
    }

    if (domain.length > 80 || (domain && !VALID_DOMAIN_PARAM_RE.test(domain))) {
      return { status: 400, payload: { detail: "来源域名不合法" } };
    }

    if (
      !DIRECTIONS.has(direction) ||
      !(sentiment === "" || SENTIMENT_SET.has(sentiment)) ||
      !(location === "" || SIDE_SET.has(location)) ||
      !THRESHOLDS.has(threshold) ||
      !(emotionScope === "all" || emotionScope === "word") ||
      token.length > 80 ||
      (token && !VALID_TOKEN_PARAM_RE.test(token))
    ) {
      return { status: 400, payload: { detail: "分析条件不合法" } };
    }

    const excludedIds = [];
    const seenExclude = new Set();
    const parts = exclude.split(",");
    for (let i = 0; i < parts.length; i++) {
      const tid = parts[i].trim();
      if (tid && !seenExclude.has(tid)) {
        seenExclude.add(tid);
        excludedIds.push(tid);
      }
    }
    if (excludedIds.length > 10) {
      return { status: 400, payload: { detail: "单次最多移掉 10 篇帖子" } };
    }
    for (const tid of [...excludedIds, inspect]) {
      if (tid && (!ds.threadIndex.has(tid) || ds.threadIndex.get(tid).event !== event)) {
        return { status: 400, payload: { detail: "帖子不属于当前事件" } };
      }
    }
    const excludeNorm = excludedIds.join(",");

    const original = ds.commentsByEvent.get(event) || [];
    const shares = ds.sharesByEvent.get(event) || [];
    const edges = classifyEdges(ds.repliesByEvent.get(event) || [], threshold);

    const sources = new Set();
    const targets = new Set();
    const allUsers = new Set();
    for (let i = 0; i < edges.length; i++) {
      sources.add(edges[i].source);
      targets.add(edges[i].target);
      allUsers.add(edges[i].source);
      allUsers.add(edges[i].target);
    }
    if ((author && !sources.has(author)) || (target && !targets.has(target)) || (user && !allUsers.has(user))) {
      return { status: 400, payload: { detail: "匿名用户不属于当前事件" } };
    }

    const hasCommentFacet = Boolean(token || sentiment || direction || author || target || user || location);
    if (hasCommentFacet && metric !== "comments" && metric !== "weighted") {
      metric = "comments";
    }

    const remaining = excludedIds.length ? original.filter(r => !seenExclude.has(r.thread)) : original;
    const originalFocus = topicFilter(original, topic);
    const currentFocus = topicFilter(remaining, topic);
    const facet = { token, sentiment, location, direction, author, target, user, domain };

    const originalHits = filterComments(originalFocus, edges, facet);
    const currentHits = filterComments(currentFocus, edges, facet);
    const inPeriod = r => r.offset >= lo && r.offset <= hi;
    const originalPeriod = originalHits.filter(inPeriod);
    const currentPeriod = currentHits.filter(inPeriod);
    const contextPeriod = currentFocus.filter(inPeriod);
    const beforeContextPeriod = originalFocus.filter(inPeriod);
    const originalSide = originalPeriod.filter(r => r.community === side);
    const currentSide = currentPeriod.filter(r => r.community === side);

    const baseGroups = groupThreads(ds, originalSide);
    const currentGroups = groupThreads(ds, currentSide);
    if (inspect && !currentGroups.some(g => g.id === inspect)) {
      inspect = "";
    }
    const selected = inspect
      ? (currentGroups.find(g => g.id === inspect) || (currentGroups[0] || null))
      : (currentGroups[0] || null);

    const excludedList = excludedIds.map(tid => {
      let c = 0;
      for (let i = 0; i < originalPeriod.length; i++) {
        if (originalPeriod[i].thread === tid) c += 1;
      }
      return threadInfo(ds, tid, c);
    });
    const excluded = excludedList.length ? excludedList[excludedList.length - 1] : null;
    const removedHereList = baseGroups.filter(g => seenExclude.has(g.id));
    const removedHere = removedHereList.length ? removedHereList[0] : null;
    const chartThread = inspect ? selected : null;

    const shareOffsets = new Set();
    for (let i = 0; i < shares.length; i++) shareOffsets.add(shares[i].offset);
    const missingDays = OFFSETS.filter(d => !shareOffsets.has(d));
    const missing = metric === "shares" ? new Set(missingDays) : new Set();

    const baseline = metric === "shares" ? shares : original;
    const before = metric === "shares" ? topicFilter(shares, topic) : originalFocus;
    const context = metric === "shares" ? before : currentFocus;
    const current = metric === "shares"
      ? (domain ? before.filter(s => s.domain === domain) : before)
      : currentHits;
    const contribution = (inspect && metric !== "shares")
      ? dailySeries(currentHits.filter(r => r.thread === inspect), metric, new Set())
      : null;

    const remPeriod = remaining.filter(inPeriod);
    const allPeriod = filterComments(remPeriod, edges, facet);
    const allOriginalPeriod = filterComments(original.filter(inPeriod), edges, facet);

    const topicRows = ds.topicIds.map(tid => {
      const item = { id: tid, name: ds.topics[String(tid)] };
      for (const community of SIDES) {
        let cur = 0;
        let prev = 0;
        for (let i = 0; i < allPeriod.length; i++) {
          const r = allPeriod[i];
          if (r.community === community && r.topic === tid) cur += 1;
        }
        for (let i = 0; i < allOriginalPeriod.length; i++) {
          const r = allOriginalPeriod[i];
          if (r.community === community && r.topic === tid) prev += 1;
        }
        item[community] = cur;
        item[community + "_before"] = prev;
      }
      return item;
    });
    topicRows.sort((a, b) => (
      ((b.Liberal_before + b.Conservative_before) - (a.Liberal_before + a.Conservative_before)) ||
      (a.id - b.id)
    ));

    const exampleRecords = inspect
      ? currentPeriod.filter(r => r.community !== side || r.thread === inspect)
      : currentPeriod;

    const wordFacets = { sentiment, location, direction, author, target, user, domain };
    const wordCurrent = filterComments(contextPeriod, edges, wordFacets);
    const wordBefore = filterComments(beforeContextPeriod, edges, wordFacets);
    const textAnalysis = wordMetrics(wordCurrent, wordBefore, token);

    const emotionFacets = {
      token: emotionScope === "word" ? token : "",
      location,
      direction,
      author,
      target,
      user,
      domain,
    };
    textAnalysis.emotion = sentimentMetrics(
      filterComments(contextPeriod, edges, emotionFacets),
      filterComments(beforeContextPeriod, edges, emotionFacets)
    );
    textAnalysis.emotion_daily = sentimentDailyMetrics(
      filterComments(currentFocus, edges, emotionFacets)
    );
    const exObj = {};
    for (const c of SIDES) {
      exObj[c] = token
        ? concordanceExamples(exampleRecords, c, token)
        : sampleExamples(exampleRecords, c, ds.topicTerms);
    }
    textAnalysis.examples = exObj;

    const edgeCtxComments = new Set(filterComments(contextPeriod, edges, { token, sentiment, domain }).map(r => r.comment));
    const edgeTopicComments = new Set(filterComments(remPeriod, edges, { token, sentiment, domain }).map(r => r.comment));
    const edgePeriod = edges.filter(e => edgeCtxComments.has(e.comment));
    const edgeTopics = edges.filter(e => edgeTopicComments.has(e.comment));
    const eligibleTopics = selectEdges(edgeTopics, location);
    const netTopics = ds.topicIds.map(tid => {
      const er = eligibleTopics.filter(e => e.topic === tid);
      let crossCnt = 0;
      const tSet = new Set();
      for (let i = 0; i < er.length; i++) {
        if (er[i].cross) crossCnt += 1;
        tSet.add(er[i].thread);
      }
      return { id: tid, name: ds.topics[String(tid)], n: er.length, cross: crossCnt, threads: tSet.size };
    });
    const network = networkMetrics(edgePeriod, location, direction, author, target, ds.commentIndex, netTopics, user, threshold);

    const sharesPeriod = topicFilter(shares, topic).filter(inPeriod);
    const domains = domainMetrics(sharesPeriod, contextPeriod);

    const eventThreads = ds.threadsByEvent.get(event) || [];
    const totalByThread = new Map();
    for (let i = 0; i < original.length; i++) {
      const tid = original[i].thread;
      totalByThread.set(tid, (totalByThread.get(tid) || 0) + 1);
    }
    const periodByThread = new Map();
    for (let i = 0; i < currentPeriod.length; i++) {
      const tid = currentPeriod[i].thread;
      periodByThread.set(tid, (periodByThread.get(tid) || 0) + 1);
    }
    const centroidAcc = new Map();
    const tsPoints = eventThreads.map(row => {
      const tid = row.thread;
      const proj = ds.threadProjection[tid];
      const pCnt = periodByThread.get(tid) || 0;
      const cCnt = totalByThread.get(tid) || 0;
      const active = pCnt > 0;
      if (row.topic > 0) {
        let acc = centroidAcc.get(row.topic);
        if (!acc) { acc = [0, 0, 0, 0]; centroidAcc.set(row.topic, acc); }
        acc[0] += proj.x;
        acc[1] += proj.y;
        acc[2] += 1;
        if (active) acc[3] += 1;
      }
      return {
        id: tid,
        title: row.title,
        translation: ds.titleTranslations[row.title] || "",
        side: row.community,
        topic: row.topic,
        domain: row.domain,
        offset: row.offset,
        x: proj.x,
        y: proj.y,
        confidence: proj.confidence,
        top2: proj.top2,
        comments: cCnt,
        period_comments: pCnt,
        excluded: seenExclude.has(tid),
        active,
      };
    });
    tsPoints.sort((a, b) => (b.period_comments - a.period_comments) || (b.comments - a.comments) || cmpStr(a.id, b.id));
    const tsCentroids = Array.from(centroidAcc.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([tid, acc]) => ({
        id: tid,
        name: ds.topics[String(tid)],
        x: acc[0] / acc[2],
        y: acc[1] / acc[2],
        n: acc[2],
        active_n: acc[3],
      }));
    const topicSpace = { points: tsPoints, centroids: tsCentroids };

    const symmetricDays = new Set();
    for (const d of missingDays) {
      if (d !== 0) {
        symmetricDays.add(d);
        symmetricDays.add(-d);
      }
    }

    function phaseSummary(skip) {
      let negSkipped = 0;
      for (const d of skip) if (d < 0) negSkipped += 1;
      const result = { days: 7 - negSkipped };
      for (const [phaseName, rangeOffsets, pred] of [
        ["pre", PRE_OFFSETS, d => d < 0],
        ["post", POST_OFFSETS, d => d > 0],
      ]) {
        const presentOffsets = new Set();
        for (let i = 0; i < shares.length; i++) {
          if (pred(shares[i].offset)) presentOffsets.add(shares[i].offset);
        }
        const missingDates = rangeOffsets.filter(d => !presentOffsets.has(d));
        result[phaseName] = {};
        for (const c of SIDES) {
          let shareCount = 0;
          const topicsCount = {};
          for (const tid of ds.topicIds) topicsCount[String(tid)] = 0;
          for (let i = 0; i < shares.length; i++) {
            const s = shares[i];
            if (s.community === c && pred(s.offset) && !skip.has(s.offset)) {
              shareCount += 1;
              topicsCount[String(s.topic)] += 1;
            }
          }
          let commentCount = 0;
          let weightSum = 0;
          const authSet = new Set();
          for (let i = 0; i < remaining.length; i++) {
            const r = remaining[i];
            if (r.community === c && pred(r.offset) && !skip.has(r.offset)) {
              commentCount += 1;
              weightSum += r.weight;
              authSet.add(r.author);
            }
          }
          result[phaseName][c] = {
            shares: shareCount,
            comments: commentCount,
            weighted_comments: pyRound(weightSum),
            authors: authSet.size,
            topics: topicsCount,
            missing_dates: missingDates,
          };
        }
      }
      return result;
    }

    const countsOut = {};
    const weightedOut = {};
    const topicTotalsOut = {};
    for (const c of SIDES) {
      const grp = currentPeriod.filter(r => r.community === c);
      countsOut[c] = countStats(grp);
      let wSum = 0;
      for (let i = 0; i < grp.length; i++) wSum += grp[i].weight;
      weightedOut[c] = pyRound(wSum);
      let tSum = 0;
      for (let i = 0; i < allPeriod.length; i++) if (allPeriod[i].community === c) tSum += 1;
      topicTotalsOut[c] = tSum;
    }

    const eventInfo = ds.events[event];
    const dates = OFFSETS.map(d => addDaysISO(eventInfo.day, d));

    return {
      status: 200,
      payload: {
        state: {
          event, lo, hi, metric, topic, side, exclude: excludeNorm, inspect,
          token, sentiment, direction, author, target, user, location, domain,
          threshold, emotion_scope: emotionScope,
        },
        event: eventInfo,
        dates,
        timeline: {
          base: dailySeries(baseline, metric, missing),
          before: dailySeries(before, metric, missing),
          context: dailySeries(context, metric, missing),
          current: dailySeries(current, metric, missing),
          contribution,
        },
        counts: countsOut,
        weighted_counts: weightedOut,
        topic_totals: topicTotalsOut,
        topics: topicRows,
        groups: currentGroups,
        base_groups: baseGroups,
        selected,
        inspected: chartThread,
        excluded,
        excluded_list: excludedList,
        removed_here: removedHere,
        removed_here_list: removedHereList,
        before_total: originalSide.length,
        examples: exObj,
        text_analysis: textAnalysis,
        network,
        domains,
        topic_space: topicSpace,
        phase: phaseSummary(new Set()),
        phase_symmetric: symmetricDays.size ? phaseSummary(symmetricDays) : null,
        missing_days: missingDays,
      },
    };
  }

  function cacheGet(key) {
    if (!viewCache.has(key)) return null;
    const val = viewCache.get(key);
    viewCache.delete(key);
    viewCache.set(key, val);
    return val;
  }

  function cacheSet(key, val) {
    if (viewCache.has(key)) viewCache.delete(key);
    viewCache.set(key, val);
    if (viewCache.size > MAX_CACHE) {
      const oldest = viewCache.keys().next().value;
      viewCache.delete(oldest);
    }
  }

  window.STATIC_API = {
    async get(path, options = {}) {
      if (options.signal && options.signal.aborted) {
        throw new DOMException("Aborted", "AbortError");
      }
      const ds = await loadData();
      if (options.signal && options.signal.aborted) {
        throw new DOMException("Aborted", "AbortError");
      }
      const url = new URL(path, "http://static.local");
      if (url.pathname === "/api/meta") {
        return makeResponse(200, ds.meta);
      }
      if (url.pathname === "/api/view") {
        const keys = [
          "event", "lo", "hi", "metric", "topic", "side", "exclude", "inspect",
          "token", "sentiment", "direction", "author", "target", "user",
          "location", "domain", "threshold", "emotion_scope",
        ];
        const normKey = keys.map(k => (url.searchParams.has(k) ? k + "=" + url.searchParams.get(k) : "")).join("&");
        let cached = cacheGet(normKey);
        if (!cached) {
          cached = computeView(ds, url.searchParams);
          if (cached.status === 200) cacheSet(normKey, cached);
        }
        return makeResponse(cached.status, cached.payload);
      }
      return makeResponse(404, { detail: "Not Found" });
    },
  };
})();
