const ReviewLink = (() => {
  const sides = ["Liberal", "Conservative"],
    moods = ["positive", "neutral", "negative"];
  const flowLabel = (n) =>
    n
      ? `模型：${["正", "中", "负"][Math.floor((n - 1) / 3)]} → ${["正", "中", "负"][(n - 1) % 3]}`
      : "";
  const keys = [
    "topic",
    "token",
    "sentiment",
    "domain",
    "location",
    "direction",
    "user",
    "author",
    "target",
    "threshold",
    "min_history",
    "sm",
    "wmode",
    "pwin",
    "sym",
    "same",
    "mode",
    "metric",
    "scale",
    "emotion_scope",
    "compare",
    "inspect",
    "colors",
    "sortBy",
    "pair",
    "stab",
  ];
  const facets = {
    topic: "话题",
    token: "词语",
    domain: "来源",
    sentiment: "情绪",
    location: "回复社区",
    direction: "回复方向",
    user: "用户",
    author: "回复人",
    target: "回复对象",
  };
  const choices = {
    sentiment: ["positive", "neutral", "negative"],
    location: sides,
    direction: ["cross", ...sides.flatMap(a => sides.map(b => a + ">" + b))],
    threshold: ["0.7", "0.8", "0.9"],
    min_history: ["3", "5", "6", "10", "20"],
    sm: ["vader", "roberta"],
    wmode: ["comment", "author", "thread"],
    pwin: ["3", "5", "7"],
    sym: ["1"], same: ["1"],
    mode: ["words", "phrases"],
    metric: ["comments", "weighted", "shares", "authors"],
    scale: ["main", "nested32", "full"],
    emotion_scope: ["all", "word"],
    colors: ["side", "topic"], sortBy: ["count", "impact"],
    stab: ["top_share", "order_match", "peak_prob", "cross_zero"],
  };
  const patterns = {
    token: /^[\w' -]{1,80}$/, compare: /^[\w' -]{1,80}$/,
    domain: /^[a-z0-9.-]{1,80}$/,
    user: /^U-[a-f0-9]+$/, author: /^U-[a-f0-9]+$/, target: /^U-[a-f0-9]+$/,
    inspect: /^T-[a-f0-9]+$/, pair: /^\d{1,9}$/,
  };
  let topics = {};
  function carry(q) {
    const out = {};
    for (const k of keys) {
      const value = q.get(k);
      if (!value) continue;
      const valid = k === "topic" ? Object.hasOwn(topics, value)
        : choices[k] ? choices[k].includes(value) : patterns[k]?.test(value);
      if (valid) out[k] = ["token", "compare"].includes(k) ? value.toLowerCase() : value;
    }
    if (out.token?.includes(" ") && !out.mode) out.mode = "phrases";
    return out;
  }
  function put(q, obj) {
    for (const k of keys)
      if (
        obj[k] !== undefined &&
        obj[k] !== "" &&
        obj[k] !== false &&
        obj[k] !== null
      )
        q.set(k, obj[k] === true ? 1 : obj[k]);
  }
  let stop = new Set(),
    search = "",
    pattern;
  function configure(raw) {
    stop = new Set(raw.stop_words || []);
    topics = raw.meta?.topics || {};
  }
  function tokenHit(x, token) {
    if (search !== token) {
      search = token;
      const parts = token.split(" ");
      const canonical =
        parts.length <= 2 &&
        parts.every((w) => /^[a-z]{3,}(?:'[a-z]+)?$/.test(w) && !stop.has(w));
      pattern = canonical
        ? null
        : new RegExp(
            "(?<!\\w)" +
              parts
                .filter(Boolean)
                .map((w) => w.replace(/[.*+?^$()|[\]\\]/g, "\\$&"))
                .join("\\s+") +
              "(?!\\w)",
            "i",
          );
    }
    return pattern
      ? pattern.test(x.text)
      : x.words.includes(token) || x.pairs.includes(token);
  }
  function matches(x, s) {
    if (s.topic != null && +s.topic >= 0 && x.t !== +s.topic) return false;
    if (s.domain && s.domain !== x.domain) return false;
    if (s.token && !tokenHit(x, s.token)) return false;
    if (s.sentiment && s.sentiment !== moods[s.sm === "roberta" ? x.r : x.v])
      return false;
    if (s.location || s.direction || s.author || s.target || s.user) {
      const a = x.reply;
      if (!a?.[6] || (s.location && a[2] !== s.location)) return false;
      if (
        (s.author && a[7] !== s.author) ||
        (s.target && a[8] !== s.target) ||
        (s.user && a[7] !== s.user && a[8] !== s.user)
      )
        return false;
      const [src, dst] = groups(a, s);
      if (!src || !dst) return false;
      if (
        s.direction === "cross"
          ? src === dst
          : s.direction && s.direction !== src + ">" + dst
      )
        return false;
    }
    return true;
  }
  function groups(a, s) {
    return [0, 1].map((i) => {
      const l = a[11 + i * 2],
        c = a[12 + i * 2],
        n = l + c;
      if (
        n < +(s.min_history || 5) ||
        ["unfetched", "unsampled"].includes(a[9 + i])
      )
        return "";
      const t = +(s.threshold || 0.8);
      return l / n >= t ? sides[0] : c / n >= t ? sides[1] : "";
    });
  }
  function samples(raw) {
    configure(raw);
    const posts = new Map(raw.threads.map((p) => [p[0], p[5]])),
      replies = new Map(raw.replies.map((r) => [r[4], r]));
    return raw.comments.map(
      ([event, d, side, id, c, u, t, w, date, v, text, r, words, pairs]) => ({
        event,
        d,
        side,
        id,
        c,
        t,
        text,
        v: moods.indexOf(v),
        r: moods.indexOf(r),
        words,
        pairs,
        domain: posts.get(id),
        reply: replies.get(c),
      }),
    );
  }
  function filtered(rows, s) {
    const ids = new Set(s.threads.split(",")),
      out = new Set(s.exclude.split(","));
    return rows.filter(
      (x) =>
        x.event === s.event &&
        (!s.scope || x.side === s.scope) &&
        (!s.flow || x.v * 3 + x.r + 1 === s.flow) &&
        (!s.threads || ids.has(x.id)) &&
        !out.has(x.id) &&
        matches(x, s),
    );
  }
  return {
    configure,
    carry,
    put,
    facets,
    flowLabel,
    matches,
    groups,
    samples,
    filtered,
    moods,
  };
})();
