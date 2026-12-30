if (document.documentElement.classList.contains("exploring")) {
  const desk = document.querySelector("#desk");
  try {
    const data = await fetch("./data.json").then((r) => r.json());
    start(desk, data);
  } catch (error) {
    desk.textContent = "探索页加载失败 · " + error.message;
    console.error(error);
  }
}
function start(root, data) {
  ReviewLink.configure(data);
  const $ = (id) => root.querySelector("#" + id),
    all = (q) => [...root.querySelectorAll(q)];
  const esc = (x) =>
    String(x)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
  const theme = getComputedStyle(document.documentElement);
  const themeColor = name => theme.getPropertyValue(`--${name}`).trim();
  const colors = [themeColor("liberal"), themeColor("conservative")],
    moods = ["positive", "neutral", "negative"],
    tone = [themeColor("pos"), themeColor("neu"), themeColor("neg")],
    names = ["正", "中", "负"];
  const topics = data.meta.topics,
    events = data.meta.events,
    days = Array.from({ length: 15 }, (_, i) => i - 7);
  const posts = new Map(
    data.threads.map(([id, event, side, t, title, domain, d]) => [
      id,
      {
        id,
        event,
        g: +(side === "Conservative"),
        t,
        title,
        domain,
        d,
        ...data.topic_projection.threads[id],
      },
    ]),
  );
  const rows = data.comments.map(
    ([event, d, side, id, c, u, t, w, date, v, text, r, words, pairs]) => ({
      event,
      d,
      g: +(side === "Conservative"),
      id,
      c,
      u,
      t,
      date,
      v: moods.indexOf(v),
      r: moods.indexOf(r),
      text,
      words,
      pairs,
    }),
  );
  const replies = new Map(data.replies.map((a) => [a[4], a]));
  for (const x of rows) {
    x.domain = posts.get(x.id).domain;
    x.reply = replies.get(x.c);
  }
  const pct = (a, b) => (b ? ((100 * a) / b).toFixed(1) + "%" : "—"),
    unique = (a, k) => new Set(a.map((x) => x[k])),
    count = (a, f) => a.filter(f).length;
  function groups(a, key) {
    const m = new Map();
    for (const x of a) {
      const k = key(x);
      if (!m.has(k)) m.set(k, []);
      m.get(k).push(x);
    }
    return m;
  }
  const rank = (a, key) =>
    [...groups(a, key)].sort((a, b) => b[1].length - a[1].length);
  const options = (a) =>
    a.map((x, i) => `<option value="${i}">${x}</option>`).join("");
  const select = (id, a) => `<select id="${id}">${options(a)}</select>`;
  const tabs = ["讨论概览", "同题用词", "事件前后", "跨社区回复", "新闻来源"];
  root.innerHTML = `<header><strong>The Reddit Review</strong><nav><b>综合探索</b>${tabs.map((x, i) => `<a data-page="${["overview", "words", "phase", "replies", "model"][i]}">${x}</a>`).join("")}</nav></header>
<div class="tools cases"><b>研究案例</b><button id="experiment">热帖影响 ↗</button><button id="weights">统计口径变化 ↗</button><a href="?explore=capitol&flow=3&lo=-7&hi=7#flow">情感模型分歧 ↗</a><a href="?panel=replies&event=election&direction=cross&lo=-7&hi=7">跨派回复 ↗</a>
<button id="capture">保存状态</button><button id="archive">并排比较</button><details id="options"><summary>视图与统计设置</summary><div></div></details></div>
 <div class="tools">${select("event", ["2020 美国大选", "2021 国会大厦事件"])}${select("side", ["双社区", "自由派", "保守派"])}
 <span id="stats"></span><button id="back">撤销</button><button id="forward">恢复</button><button id="deskReset">重置</button></div>
 <section><div class="tools"><button id="play">▶ 播放</button><button id="prev">‹</button><button id="next">›</button>${select("mode", ["单日", "累计", "近三天"])}${select("speed", ["1×", "0.5×", "2×"])}
 ${["前7天", "前3天", "事件日", "后3天", "后7天", "完整窗口"].map((v, i) => `<button data-range="${i}">${v}</button>`).join("")}
 ${select("scaleTime", ["原始数量", "社区内归一化", "上下分面"])}<b id="period"></b><span class="legend">● 自由派　<i>● 保守派</i></span></div>
 <small id="timeKey"></small><svg id="time"></svg><svg id="strip" aria-label="拖动边界调整日期，拖动中间移动窗口"></svg></section>
 <div class="tools selectionRow"><b id="selection"></b><button id="jumpBench">选区对照 ↓</button><button id="only">仅查看选中项</button><button id="remove">排除选中项</button><button id="clear">清除 Esc</button><span id="filters"></span><span id="sample"></span></div>
 <div class="grid"><section><h3>话题分布 <small>评论数 · Shift 多选</small></h3><div id="bars"></div></section>
 <section><div class="tools"><b>t-SNE</b>${select("tool", ["矩形", "套索", "平移"])}${select("color", ["社区色", "话题色", "情绪色"])}${select("size", ["评论量", "参与人数", "等大"])}${select("shape", ["圆形", "社区形状"])}<button id="home">1×</button></div>
 <svg id="map"></svg><small id="hint">滚轮缩放 · 灰点为窗口外或无评论帖 · 只解读局部邻域</small></section>
 <section><div class="tools"><b>用词</b>${select("unit", ["单词", "双词"])}${select("weight", ["评论等权", "作者等权", "帖子等权"])}${select("sort", ["频率差", "高频"])}</div><small id="den"></small><div id="words"></div></section></div>
 <section id="bench" hidden></section><div class="lower"><section><h3>VADER → RoBERTa <small>点击筛选 · Shift 追加帖子 · 分歧仅表示分类不同</small></h3><div id="flow"></div><div id="emotion"></div></section>
 <section><div class="tools"><b>热门帖子与原文</b><button id="network">词语共现 ↗</button><button id="social">回复关系 ↗</button><button id="compare">双事件 ↗</button></div><div id="list"></div></section></div>
 <dialog id="detail"><button id="close">关闭 ×</button><article id="inside"></article></dialog>`;
  const initial = () => ({
    carry: {},
    focusSide: "",
    event: "election",
    side: 0,
    lo: -7,
    hi: 7,
    keep: null,
    exclude: [],
    flow: null,
  });
  let state = initial(),
    selected = new Set(),
    hover = null,
    undo = [],
    redo = [],
    timer,
    base,
    current,
    byPost,
    active,
    zoom = 1,
    dx = 0,
    dy = 0,
    drag,
    pin = "";
  // Encode post filters against a deterministic ordering of the published sample.
  const ordered = [...posts.keys()].sort();
  function pack(ids) {
    const set = new Set(ids);
    return Array.from({ length: Math.ceil(ordered.length / 4) }, (_, i) =>
      ordered
        .slice(i * 4, i * 4 + 4)
        .reduce((n, id, j) => n + (set.has(id) ? 1 << j : 0), 0)
        .toString(16),
    ).join("");
  }
  const unpack = (bits) =>
    ordered.filter(
      (id, i) => parseInt(bits[Math.floor(i / 4)], 16) & (1 << (i % 4)),
    );
  const query = new URLSearchParams(location.search);
  if (query.has("explore")) {
    const event = query.get("explore");
    if (Object.hasOwn(events, event)) state.event = event;
    for (const [k, min, max] of [
      ["lo", -7, 7],
      ["hi", -7, 7],
      ["flow", 1, 9],
      ["side", 0, 2],
    ]) {
      const n = Number(query.get(k));
      if (query.has(k) && Number.isInteger(n) && n >= min && n <= max)
        state[k] = n;
    }
    if (state.lo > state.hi) {
      state.lo = -7;
      state.hi = 7;
    }
    for (const k of ["keep", "exclude"]) {
      const bits = query.get(k) || "";
      if (bits.length !== Math.ceil(ordered.length / 4) || !/^[a-f0-9]+$/.test(bits)) continue;
      const ids = unpack(bits).filter(id => posts.get(id)?.event === state.event);
      if (ids.length) state[k] = ids;
    }
  }
  state.carry = ReviewLink.carry(query);
  state.focusSide = ["Liberal", "Conservative"].includes(query.get("focusSide"))
    ? query.get("focusSide") : "";
  if (state.carry.inspect && posts.get(state.carry.inspect)?.event !== state.event) delete state.carry.inspect;
  for (const [param, key] of [["threads", "keep"], ["removed", "exclude"]]) {
    const ids = (query.get(param) || "").split(",").filter(id => posts.get(id)?.event === state.event);
    if (ids.length) state[key] = [...new Set(ids)];
  }
  selected = new Set(
    (query.get("picked") || "")
      .split(",")
      .filter((id) => posts.get(id)?.event === state.event),
  );
  if (query.has("pickedBits"))
    selected = new Set(unpack(query.get("pickedBits")).filter(id => posts.get(id)?.event === state.event));
  $("weight").selectedIndex = Math.max(
    0,
    ["comment", "author", "thread"].indexOf(state.carry.wmode),
  );
  $("unit").selectedIndex = Number(state.carry.mode === "phrases");
  pin = /^[\w' -]{1,80}$/.test(query.get("pin") || "") ? query.get("pin") : "";
  const prefs = [
    "mode",
    "speed",
    "color",
    "size",
    "shape",
    "sort",
    "scaleTime",
    "tool",
  ];
  for (const id of prefs) {
    const n = Number(query.get("ui_" + id));
    if ($(id).options[n]) $(id).selectedIndex = n;
  }
  const settings = $("options");
  for (const [label, ids] of [
    ["播放", ["mode", "speed"]],
    ["散点", ["color", "size", "shape"]],
    ["用词", ["unit", "weight", "sort"]],
  ]) {
    const row = document.createElement("div");
    row.className = "tools";
    row.append(label, ...ids.map($));
    settings.lastChild.append(row);
  }
  document.addEventListener("pointerdown", (e) => {
    if (!settings.contains(e.target)) settings.open = false;
  });
  root.addEventListener("change", (e) => {
    if (prefs.includes(e.target.id)) save();
  });
  $("scaleTime").onchange = () => link();
  function save() {
    const q = new URLSearchParams({
      explore: state.event,
      lo: state.lo,
      hi: state.hi,
      side: state.side,
    });
    for (const id of prefs)
      if ($(id).selectedIndex) q.set("ui_" + id, $(id).value);
    if (state.flow) q.set("flow", state.flow);
    if (state.keep) q.set("keep", pack(state.keep));
    if (state.exclude.length) q.set("exclude", pack(state.exclude));
    if (selected.size) q.set("pickedBits", pack(selected));
    if (state.focusSide) q.set("focusSide", state.focusSide);
    if (pin) q.set("pin", pin);
    const carry = {
      ...state.carry,
      wmode: ["comment", "author", "thread"][$("weight").value],
      mode: $("unit").value === "1" ? "phrases" : "words",
    };
    ReviewLink.put(q, carry);
    if (location.search !== "?" + q) history.replaceState(null, "", "?" + q);
    for (const a of all("[data-page]")) {
      const dest = new URLSearchParams({
        panel: a.dataset.page,
        event: state.event,
        lo: state.lo,
        hi: state.hi,
      });
      for (const id of prefs)
        if ($(id).selectedIndex) dest.set("ui_" + id, $(id).value);
      ReviewLink.put(dest, carry);
      const side = ["", "Liberal", "Conservative"][state.side];
      if (side) dest.set("scope", side);
      if (state.focusSide || side) dest.set("side", side || state.focusSide);
      if (state.flow) dest.set("flow", state.flow);
      if (state.keep?.length) dest.set("threads", state.keep.join(","));
      if (state.exclude.length) dest.set("exclude", state.exclude.join(","));
      if (selected.size) dest.set("picked", [...selected].join(","));
      if (pin) dest.set("pin", pin);
      a.href = "?" + dest;
    }
  }
  const date = (d) =>
    new Date(Date.parse(events[state.event].day) + d * 86400000)
      .toISOString()
      .slice(5, 10);
  const inRange = (x) => x.d >= state.lo && x.d <= state.hi;
  const sideMatch = (x) => !state.side || x.g === state.side - 1;
  function stop() {
    clearInterval(timer);
    timer = null;
    $("play").textContent = "▶ 播放";
  }
  function historyEntry() {
    return { ...state, picked: [...selected], pin, settings: Object.fromEntries(
      [...prefs, "unit", "weight"].map(id => [id, $(id).selectedIndex])
    ) };
  }
  function commit(patch, playing = false, previous = historyEntry()) {
    if (!playing) stop();
    undo.push(previous);
    redo = [];
    previewDay = null;
    state = { ...state, ...patch };
    if ("event" in patch) selected.clear();
    previewRows = null;
    hover = null;
    render();
  }
  function restore(a, b) {
    if (a.length) {
      stop();
      b.push(historyEntry());
      const { picked, pin: savedPin, settings, ...previous } = a.pop();
      if (state.event !== previous.event) resetMap();
      state = previous;
      selected = new Set(picked);
      pin = savedPin;
      for (const [id, index] of Object.entries(settings)) $(id).selectedIndex = index;
      previewDay = null;
      previewRows = null;
      hover = null;
      render();
    }
  }
  $("back").onclick = () => restore(undo, redo);
  $("forward").onclick = () => restore(redo, undo);
  $("event").onchange = (e) => {
    resetMap();
    const carry = { ...state.carry };
    for (const k of [
      "inspect",
      "author",
      "target",
      "user",
      "domain",
      "pair",
      "compare",
    ])
      delete carry[k];
    commit({
      event: Object.keys(events)[+e.target.value],
      carry,
      keep: null,
      exclude: [],
    });
  };
  $("side").onchange = (e) =>
    commit({
      side: +e.target.value,
      focusSide: ["", "Liberal", "Conservative"][+e.target.value],
    });
  $("deskReset").onclick = () => {
    const previous = historyEntry();
    resetMap();
    pin = "";
    all("select").forEach((x) => (x.selectedIndex = 0));
    commit(initial(), false, previous);
  };
  $("jumpBench").onclick = () =>
    $("bench").scrollIntoView({
      behavior: motion.matches ? "instant" : "smooth",
      block: "center",
    });
  $("only").onclick = () => commit({ keep: [...selected] });
  $("remove").onclick = () =>
    commit({ exclude: [...new Set([...state.exclude, ...selected])] });
  function clear() {
    previewRows = null;
    hover = null;
    selected.clear();
    if (state.carry.inspect) {
      state.carry = { ...state.carry };
      delete state.carry.inspect;
      render();
      return;
    }
    link();
  }
  $("clear").onclick = clear;
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !$("detail").open) {
      if (brush) return strip.onpointercancel();
      if (drag) return map.onpointercancel();
      cancelAnimationFrame(frame);
      drag = null;
      clear();
    }
  });
  function choose(ids, add) {
    stop();
    if (!add) selected.clear();
    for (const id of ids)
      if (add && selected.has(id)) selected.delete(id);
      else selected.add(id);
    previewRows = null;
    hover = null;
    link();
  }
  function range(lo, hi) {
    commit({ lo, hi });
  }
  all("[data-range]").forEach(
    (b) =>
      (b.onclick = () =>
        range(
          ...[
            [-7, -1],
            [-3, -1],
            [0, 0],
            [1, 3],
            [1, 7],
            [-7, 7],
          ][b.dataset.range],
        )),
  );
  function step(n, playing = false) {
    const hi = state.hi + n > 7 ? -7 : Math.max(-7, state.hi + n);
    commit(
      { hi, lo: [hi, -7, Math.max(-7, hi - 2)][$("mode").value] },
      playing,
    );
    if (hi === 7) stop();
  }
  $("prev").onclick = () => step(-1);
  $("next").onclick = () => step(1);
  function play() {
    timer = setInterval(
      () => step(1, true),
      [1000, 2000, 500][$("speed").value],
    );
    $("play").textContent = "Ⅱ 暂停";
  }
  $("play").onclick = () => {
    if (timer) return stop();
    step(1, true);
    if (state.hi < 7) play();
  };
  $("speed").onchange = () => {
    if (timer) {
      stop();
      play();
    }
  };
  function render() {
    const keep = state.keep && new Set(state.keep),
      excluded = new Set(state.exclude);
    base = rows.filter(
      (x) =>
        x.event === state.event &&
        ReviewLink.matches(x, state.carry) &&
        sideMatch(x) &&
        (!keep || keep.has(x.id)) &&
        !excluded.has(x.id) &&
        (!state.flow || x.v * 3 + x.r === state.flow - 1),
    );
    current = base.filter(inRange);
    byPost = groups(current, (x) => x.id);
    $("event").value = Object.keys(events).indexOf(state.event);
    $("side").value = state.side;
    $("back").disabled = !undo.length;
    $("forward").disabled = !redo.length;
    $("stats").textContent =
      `主样本　${byPost.size} 篇有评论帖子　${current.length} 条评论　自由 ${count(current, (x) => !x.g)} / 保守 ${count(current, (x) => x.g)}　${unique(current, "u").size} 人`;
    $("period").textContent =
      date(state.lo) +
      " — " +
      date(state.hi) +
      (state.lo <= 0 && state.hi >= 0 ? " · " + events[state.event].label : "");
    $("filters").innerHTML = [
      state.keep && ["keep", "限定 " + state.keep.length + " 帖"],
      excluded.size && ["exclude", "排除 " + excluded.size + " 帖"],
      state.flow && [
        "flow",
        names[Math.floor((state.flow - 1) / 3)] +
          " → " +
          names[(state.flow - 1) % 3],
      ],
    ]
      .filter(Boolean)
      .map(([k, v]) => `<button data-drop="${k}">${v} ×</button>`)
      .join("");
    all("[data-drop]").forEach(
      (b) =>
        (b.onclick = () =>
          commit({
            [b.dataset.drop]: b.dataset.drop === "exclude" ? [] : null,
          })),
    );
    for (const [key, name] of Object.entries({
      ...ReviewLink.facets,
      inspect: "定位帖",
    })) {
      const value = state.carry[key];
      if (!value) continue;
      const b = document.createElement("button");
      const text =
        key === "topic"
          ? topics[value]
          : key === "sentiment"
            ? (state.carry.sm === "roberta" ? "RoBERTa" : "VADER") +
              " " +
              names[moods.indexOf(value)]
            : String(value)
                .replaceAll("Conservative", "保守派")
                .replaceAll("Liberal", "自由派")
                .replace(">", " → ")
                .replace("cross", "跨派");
      b.textContent = name + " · " + text + " ×";
      b.onclick = () => {
        const carry = { ...state.carry };
        delete carry[key];
        if (key === "token") delete carry.compare;
        commit({ carry });
      };
      $("filters").append(b);
    }
    drawBars();
    drawWords();
    drawFlow();
    drawList();
    link(true);
  }
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  let previewRows = null;
  // A brush usually crosses only a few new posts per frame.
  let membership = new Set(),
    cachedPosts,
    cachedField;
  const countsByWord = new Map();
  let wholeRows, wholeMetrics;
  function compareSelection(a) {
    const metrics = (r) => {
      const n = unique(r, "id").size;
      return [
        n / byPost.size,
        r.length / current.length,
        count(r, (x) => !x.g) / r.length,
        r.length / n,
        count(r, (x) => x.v === 2) / r.length,
        rank(r, (x) => x.id)[0]?.[1].length / r.length,
        count(r, (x) => x.g === 1) / r.length,
      ];
    };
    const left = metrics(a);
    if (wholeRows !== current) {
      wholeRows = current;
      wholeMetrics = metrics(current);
    }
    const right = wholeMetrics;
    if (!$("bench").firstChild)
      $("bench").innerHTML =
        '<b>选区与窗口整体</b>　<small>深色为命中，浅色为当前筛选整体。帖数仅计有评论帖，社区、负面和首帖占比均以各组评论数为分母。</small><div class="metrics">' +
        [
          "帖子占比",
          "评论占比",
          "自由派占比",
          "篇均评论",
          "负面 · VADER",
          "首位热帖占比",
          "保守派占比",
        ]
          .map((n) => `<div>${n}<strong></strong><i></i><i></i></div>`)
          .join("") +
        "</div>";
    all(".metrics>div").forEach((el, i) => {
      const fmt = (n) =>
        !Number.isFinite(n) ? "—" : i === 3 ? n.toFixed(1) : pct(n, 1);
      el.querySelector("strong").textContent =
        fmt(left[i]) + " / " + fmt(right[i]);
      el.querySelectorAll("i").forEach(
        (b, j) =>
          (b.style.width =
            (100 * ((j ? right[i] : left[i]) || 0)) /
              (i === 3 ? Math.max(left[i] || 0, right[i] || 0, 1) : 1) +
            "%"),
      );
    });
  }
  function representativeWords(subset, ids) {
    const k = field();
    if (cachedPosts !== byPost || cachedField !== k || previewRows) {
      countsByWord.clear();
      membership = new Set();
      cachedPosts = previewRows ? null : byPost;
      cachedField = k;
    }
    function update(batch, delta) {
      for (const x of batch)
        for (const word of x[k]) {
          const n = (countsByWord.get(word) || 0) + delta;
          if (n) countsByWord.set(word, n);
          else countsByWord.delete(word);
        }
    }
    if (previewRows) update(subset, 1);
    else {
      for (const id of membership) if (!ids.has(id)) update(byPost.get(id), -1);
      for (const id of ids) if (!membership.has(id)) update(byPost.get(id), 1);
      membership = ids;
    }
    const best = [];
    for (const [word, n] of countsByWord) {
      if (best.length === 15 && n <= best[14].n) continue;
      let i = best.length;
      while (i && best[i - 1].n < n) i--;
      best.splice(i, 0, { word, n });
      if (best.length > 15) best.pop();
    }
    return best.map((x) => x.word);
  }
  function preview(a) {
    previewRows = a;
    hover = a ? unique(a, "id") : null;
    link(false, false);
  }
  function link(layout = false, persist = true) {
    if (persist && !drag && !brush && (!hover || layout)) save();
    active =
      hover ||
      (selected.size
        ? selected
        : state.carry.inspect
          ? new Set([state.carry.inspect])
          : selected);
    const subset =
        (hover && previewRows) ||
        (active.size ? current.filter((x) => active.has(x.id)) : []),
      ids = unique(subset, "id");
    const locked = current.filter((x) => selected.has(x.id));
    root.dataset.interaction = drag
      ? "brush"
      : hover
        ? "preview"
        : selected.size
          ? "locked"
          : "idle";
    for (const id of ["jumpBench", "only", "remove", "clear"])
      $(id).hidden = !selected.size && !(id === "clear" && state.carry.inspect);
    $("bench").hidden = !selected.size;
    if (selected.size && (!hover || layout)) compareSelection(locked);
    $("selection").textContent =
      (selected.size
        ? `已选 ${selected.size} 帖 · 命中 ${unique(locked, "id").size} 帖`
        : "点击锁定 · Shift 追加") + (hover ? ` · 预览 ${ids.size} 帖` : "");
    const frequent = representativeWords(subset, ids);
    const sample = $("sample");
    sample.replaceChildren();
    if (subset.length) {
      const hot = rank(subset, (x) => x.id)[0];
      const top = frequent.slice(0, 4).join(" · ");
      sample.textContent = `${subset.length} 条（${pct(subset.length, current.length)}）　${top}　`;
      const btn = document.createElement("button");
      btn.textContent = `选区热帖 · ${hot[1].length} 条 ↗`;
      btn.onclick = () => thread(hot[0]);
      sample.append(btn);
    }
    $("hint").textContent = ids.size
      ? `${ids.size} 帖 · 自由 ${pct(
          count([...ids], (id) => !posts.get(id).g),
          ids.size,
        )} · 篇均 ${(subset.length / ids.size).toFixed(1)} 条 · ${rank(
          subset,
          (x) => topics[x.t],
        )
          .slice(0, 3)
          .map((x) => x[0])
          .join(" / ")} · ${rank(subset, (x) => posts.get(x.id).domain)[0][0]}`
      : "滚轮缩放 · 灰点为窗口外或无评论帖 · 只解读局部邻域";
    const topicCounts = new Map();
    for (const x of subset) topicCounts.set(x.t, (topicCounts.get(x.t) || 0) + 1);
    all("[data-topic]").forEach((b) => {
      const n = topicCounts.get(+b.dataset.topic) || 0;
      b.classList.toggle("lit", n > 0);
      b.querySelector("em").style.width =
        pct(n, current.length) === "—" ? "0" : pct(n, current.length);
    });
    all("[data-post]").forEach((b) =>
      b.classList.toggle("lit", active.has(b.dataset.post)),
    );
    const flows = Array(9).fill(0);
    for (const x of subset) flows[3 * x.v + x.r]++;
    all("[data-flow]").forEach((el) => {
      const n = flows[el.dataset.flow];
      el.classList.toggle("muted", !!subset.length && !n);
      if (el.tagName === "BUTTON") {
        el.classList.toggle("linked", n > 0);
        el.textContent = subset.length
          ? `${n}/${el.dataset.total}`
          : el.dataset.total;
      }
    });
    all("[data-word]").forEach((b) =>
      b.classList.toggle("lit", countsByWord.has(b.dataset.word)),
    );
    $("emotion").innerHTML = [current, ...(ids.size ? [subset] : [])]
      .map(
        (a, i) =>
          `<div>${i ? (hover ? "预览" : "选区") : "全部"}　${names
            .map(
              (n, j) =>
                `<span style="border-bottom:4px solid ${tone[j]}">${n} ${pct(
                  count(a, (x) => x.v === j),
                  a.length,
                )}</span>`,
            )
            .join("　")}　分歧 ${pct(
            count(a, (x) => x.v !== x.r),
            a.length,
          )}</div>`,
      )
      .join("");
    drawTime(subset);
    if (layout) drawMap();
    else highlightMap();
  }
  function bind(b, ids) {
    b.onmouseenter = () => {
      previewRows = null;
      hover = ids;
      link(false, false);
    };
    b.onmouseleave = () => {
      previewRows = null;
      hover = null;
      link(false, false);
    };
    b.onclick = (e) => choose(ids, e.shiftKey);
  }
  function drawBars() {
    const byTopic = groups(current, x => x.t);
    if (!$("bars").children.length)
      $("bars").innerHTML = Object.entries(topics)
        .map(
          ([t, n]) =>
            `<button data-topic="${t}"><span>${n}</span><strong></strong><div><i></i><i></i></div><em></em></button>`,
        )
        .join("");
    all("[data-topic]").forEach((b) => {
      const a = byTopic.get(+b.dataset.topic) || [];
      b.querySelector("strong").textContent = a.length;
      b.querySelectorAll("i").forEach((el, i) => {
        el.style.width =
          (100 * count(a, (x) => x.g === i)) / (current.length || 1) + "%";
        el.style.background = colors[i];
      });
      b.disabled = !a.length;
      bind(b, unique(a, "id"));
    });
  }

  const line = (pts, color, dash = "", width = 2) =>
    `<polyline points="${pts.join(" ")}" fill="none" stroke="${color}" stroke-width="${width}" stroke-dasharray="${dash}"/>`;
  const label = (x, y, text, anchor = "middle") =>
    `<text x="${x}" y="${y}" text-anchor="${anchor}">${esc(text)}</text>`;
  const series = (a, metric = "comments") =>
    days.map((d) => {
      const r = a.filter((x) => x.d === d);
      return metric === "comments" ? r.length : unique(r, "u").size;
    });
  // Keep all fifteen coordinates so transitions interpolate matching days.
  function drawTime(subset = []) {
    const time = $("time"),
      w = strip.clientWidth,
      u = w / 15;
    const length = state.hi - state.lo + 1;
    const right = w < 600 ? 16 : 0;
    const plotWidth = w - 46 - right;
    const x = (d) =>
      46 +
      ((clamp(d, state.lo, state.hi) - state.lo + 0.5) * plotWidth) / length;
    const counts = (a) => {
      const out = [Array(15).fill(0), Array(15).fill(0)];
      for (const row of a) out[row.g][row.d + 7]++;
      return out;
    };
    const curves = counts(base),
      focus = counts(subset);
    const max = Math.max(1, ...curves.flat()),
      mode = +$("scaleTime").value,
      split = mode === 2,
      peaks = curves.map((c) =>
        Math.max(...c.slice(state.lo + 7, state.hi + 8)),
      ),
      ceiling = (g) => Math.max(1, mode ? peaks[g] : Math.max(...peaks)),
      floor = (g) => (split ? 60 + g * 64 : 124),
      y = (n, g) => floor(g) - ((split ? 46 : 106) * n) / ceiling(g);
    $("timeKey").textContent =
      [
        "评论条数 · 共同纵轴",
        "各社区窗口内单日峰值为 100%",
        "上方自由派 / 下方保守派 · 独立纵轴（条）",
      ][mode] +
      "　实线为整体 · 虚线为选区或预览 · 红线为窗口末日" +
      (previewDay == null
        ? ""
        : `　${date(previewDay)} · 自由 ${curves[0][previewDay + 7]} / 保守 ${curves[1][previewDay + 7]} 条`);
    if (!time.firstChild) {
      time.innerHTML =
        `<g id="ruler"></g><g id="eventMark"><line y1="15" y2="125" stroke="#898780" stroke-dasharray="3 3"/><text y="11" text-anchor="middle">事件日</text></g><g id="cursors" fill="${colors[1]}">${days.map(() => '<rect y="15" height="110" width="1"/>').join("")}</g><line id="guide" y1="15" y2="125" stroke="#111"/>` +
        colors
          .map(
            (c, g) =>
              `<g id="trend${g}" fill="${c}"><path stroke="${c}" fill="none" stroke-width="2"/><path stroke="${c}" fill="none" stroke-width="3" stroke-dasharray="5 3"/>${days.map(() => '<circle r="3.5"/>').join("")}</g>`,
          )
          .join("") +
        days
          .map(
            (d) =>
              `<g data-day="${d}"><text y="140" text-anchor="middle"></text><rect y="0" height="144" fill="transparent"><title/></rect></g>`,
          )
          .join("");
      strip.innerHTML =
        days.map(() => "<rect/>").join("") +
        '<rect height="26" stroke="#222" fill="#2221"/><rect width="7" height="27" rx="2"/><rect width="7" height="27" rx="2"/>';
    }
    const day = previewDay ?? state.hi;
    $("guide").setAttribute("x1", x(day));
    $("guide").setAttribute("x2", x(day));
    $("guide").style.opacity = previewDay == null ? 0 : 1;
    const grid = (split ? [0, 1] : [0])
      .map((g) => {
        const n = mode === 1 ? 100 : ceiling(g);
        return [
          ...new Set(
            Array.from({ length: split ? 3 : 5 }, (_, i) =>
              Math.round((n * i) / (split ? 2 : 4)),
            ),
          ),
        ]
          .map((t) => {
            const pos = y((t * ceiling(g)) / n, g);
            return `<line x1="46" x2="100%" y1="${pos}" y2="${pos}" stroke="#e6ece9"/><text x="39" y="${pos + 4}" text-anchor="end" style="fill:${split ? colors[g] : "#555"}">${t}${mode === 1 ? "%" : ""}</text>`;
          })
          .join("");
      })
      .join("");
    if ($("ruler").dataset.key !== grid) {
      $("ruler").innerHTML = grid;
      $("ruler").dataset.key = grid;
    }
    const marker = $("eventMark");
    marker.style.opacity = Number(state.lo <= 0 && state.hi >= 0);
    marker.style.transform = `translateX(${x(0)}px)`;

    colors.forEach((c, g) => {
      const trend = $("trend" + g);
      trend.style.opacity = state.side && state.side !== g + 1 ? 0 : 1;
      trend.querySelectorAll("path").forEach((el, k) => {
        const values = k ? focus[g] : curves[g];
        el.setAttribute(
          "d",
          "M" +
            days
              .map((d) => [
                x(d),
                y(values[clamp(d, state.lo, state.hi) + 7], g),
              ])
              .join(" L"),
        );
        el.style.opacity = k
          ? subset.length
            ? 1
            : 0
          : subset.length
            ? 0.32
            : 1;
      });
      trend.querySelectorAll("circle").forEach((el, i) => {
        el.setAttribute("cx", x(i - 7));
        el.setAttribute("cy", y(curves[g][clamp(i, state.lo + 7, state.hi + 7)], g));
        el.style.opacity = inRange({ d: i - 7 })
          ? subset.length
            ? 0.25
            : 1
          : 0;
      });
    });
    const bars = strip.children;
    // Keep the end marker on its own day's point throughout interrupted transitions.
    const cursors = $("cursors").children;
    const stride = Math.ceil(38 * length / plotWidth);
    time.querySelectorAll("[data-day]").forEach((el, i) => {
      const d = i - 7,
        visible = inRange({ d }),
        bar = bars[i];
      cursors[i].setAttribute("x", x(d));
      cursors[i].id = d === state.hi ? "cursor" : "";
      el.style.visibility = visible ? "visible" : "hidden";
      el.style.transform = `translateX(${x(d)}px)`;
      el.firstChild.textContent = date(d);
      // Always show the first and last day, even in a single-day window.
      el.firstChild.style.display =
        d === state.hi || ((d - state.lo) % stride === 0 && state.hi - d >= stride) ? "" : "none";
      const rect = el.lastChild;
      rect.setAttribute("x", -plotWidth / length / 2);
      rect.setAttribute("width", plotWidth / length);
      rect.firstChild.textContent = `${date(d)} · 自由 ${curves[0][i]} / 保守 ${curves[1][i]} 条`;
      const height = 2 + (23 * Math.max(curves[0][i], curves[1][i])) / max;
      bar.setAttribute("x", i * u + 1);
      bar.setAttribute("width", Math.max(0, u - 2));
      bar.setAttribute("y", 26 - height);
      bar.setAttribute("height", height);
      bar.style.fill =
        d === previewDay
          ? "#111"
          : d === state.hi
            ? colors[1]
            : visible
              ? "#91aebc"
              : "#d5dfdb";
    });
    bars[15].setAttribute("x", (state.lo + 7) * u + 1);
    bars[15].setAttribute("width", length * u - 2);
    [state.lo + 7, state.hi + 8].forEach((n, i) =>
      bars[16 + i].setAttribute("x", clamp(n * u - 3, 0, w - 7)),
    );
  }
  let previewDay = null;
  $("time").onpointerover = (e) => {
    const el = e.target.closest("[data-day]");
    if (el && !timer) previewDay = +el.dataset.day;
    if (el && !timer) preview(current.filter((x) => x.d === +el.dataset.day));
  };
  $("time").onpointerleave = () => {
    previewDay = null;
    preview(null);
  };
  $("time").onclick = (e) => {
    const el = e.target.closest("[data-day]");
    if (el && e.shiftKey)
      return choose(
        unique(
          current.filter((x) => x.d === +el.dataset.day),
          "id",
        ),
        true,
      );
    if (el) range(+el.dataset.day, +el.dataset.day);
  };
  const local = (e, el) => [
    e.clientX - el.getBoundingClientRect().left,
    e.clientY - el.getBoundingClientRect().top,
  ];
  const strip = $("strip"),
    clamp = (x, a, b) => Math.max(a, Math.min(b, x));
  let brush, frame;
  strip.onpointerdown = (e) => {
    if (e.button !== 0 || brush || drag) return;
    stop();
    strip.setPointerCapture(e.pointerId);
    const u = strip.clientWidth / 15,
      x = local(e, strip)[0] / u - 7;
    root.classList.add("scrubbing");
    brush = {
      old: state,
      previous: historyEntry(),
      pointerId: e.pointerId,
      x,
      mode:
        Math.abs(x - state.lo) < 0.23
          ? "left"
          : Math.abs(x - state.hi - 1) < 0.23
            ? "right"
            : x >= state.lo && x < state.hi + 1
              ? "move"
              : "new",
    };
    previewRows = null;
    hover = null;
  };
  function adjust(e) {
    const { old, x, mode } = brush,
      v = (local(e, strip)[0] * 15) / strip.clientWidth - 7,
      d = clamp(Math.floor(v), -7, 7);
    let { lo, hi } = old;
    if (mode === "left") lo = clamp(Math.round(v), -7, hi);
    if (mode === "right") hi = clamp(Math.round(v) - 1, lo, 7);
    if (mode === "move") {
      const n = clamp(Math.round(v - x), -7 - lo, 7 - hi);
      lo += n;
      hi += n;
    }
    if (mode === "new") {
      const start = clamp(Math.floor(x), -7, 7);
      lo = Math.min(start, d);
      hi = Math.max(start, d);
    }
    if (state.lo === lo && state.hi === hi) return;
    state = { ...old, lo, hi };
    render();
  }
  strip.onpointermove = (e) => {
    if (brush?.pointerId === e.pointerId) {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (brush) adjust(e);
      });
    }
  };
  strip.onpointerup = (e) => {
    if (brush?.pointerId !== e.pointerId) return;
    cancelAnimationFrame(frame);
    adjust(e);
    if (state.lo !== brush.old.lo || state.hi !== brush.old.hi) {
      undo.push(brush.previous);
      redo = [];
    }
    root.classList.remove("scrubbing");
    brush = null;
    render();
  };
  strip.onpointercancel = (e) => {
    if (e && brush?.pointerId !== e.pointerId) return;
    cancelAnimationFrame(frame);
    if (brush) state = brush.old;
    root.classList.remove("scrubbing");
    brush = null;
    render();
  };
  const map = $("map"),
    palette = Array.from({ length: 11 }, (_, id) => themeColor(`topic-${id}`));
  let points = [];
  function resetMap() {
    stopZoom();
    zoom = 1;
    dx = dy = 0;
  }
  $("home").onclick = () => {
    resetMap();
    drawMap();
  };
  for (const id of ["color", "size", "shape"])
    $(id).onchange = () => {
      drawMap();
    };
  function highlightMap() {
    for (const p of points) {
      const el = p.el,
        lit = active.has(p.id);
      el.style.opacity = !p.a.length ? 0.26 : active.size && !lit ? 0.15 : 0.86;
      el.style.strokeDasharray = hover && lit ? "3 2" : "";
      el.style.stroke = selected.has(p.id)
        ? "#111"
        : lit
          ? "#a56514"
          : p.a.length >= 50
            ? "#555"
            : "white";
      el.style.strokeWidth = selected.has(p.id) || lit ? 2 : 1;
    }
    map
      .querySelector(".brushShape")
      .setAttribute("points", drag ? drag.path.join(" ") : "");
    map.querySelector(".callouts").replaceChildren();
  }
  function callouts(p) {
    const near = points
      .filter((q) => q.a.length && Math.hypot(q.X - p.X, q.Y - p.Y) < 30)
      .sort(
        (a, b) =>
          Math.hypot(a.X - p.X, a.Y - p.Y) - Math.hypot(b.X - p.X, b.Y - p.Y),
      )
      .slice(0, 6)
      .sort((a, b) => a.Y - b.Y);
    if (near.length < 2) return;
    const sign = p.X > map.clientWidth / 2 ? -1 : 1,
      x = p.X + sign * 45;
    const top = clamp(
      p.Y - near.length * 10,
      15,
      map.clientHeight - near.length * 20,
    );
    const chars = Math.max(
      10,
      Math.floor(((sign > 0 ? map.clientWidth - x : x) - 24) / 7.8),
    );
    map.querySelector(".callouts").innerHTML = near
      .map((q, i) => {
        const y = top + i * 20;
        return (
          line(
            [
              [q.X, q.Y],
              [x, y - 4],
            ],
            colors[q.g],
            "",
            1,
          ) +
          label(
            x + sign * 3,
            y,
            q.title.slice(0, chars) + (q.title.length > chars ? "…" : ""),
            sign > 0 ? "start" : "end",
          )
        );
      })
      .join("");
  }
  let geometryKey, geometryPosts;
  function drawMap() {
    const w = map.clientWidth,
      h = map.clientHeight;
    $("home").title = "复位缩放和平移";
    $("home").textContent = zoom.toFixed(1) + "×";
    const key = [$("color").value, $("size").value, $("shape").value].join();
    const changed = geometryKey !== key || geometryPosts !== byPost;
    geometryKey = key;
    geometryPosts = byPost;
    if (changed)
      points = [...posts.values()]
        .filter((p) => p.event === state.event)
        .map((p) => {
          const a = byPost.get(p.id) || [],
            n = [$("size").value === "1" ? unique(a, "u").size : a.length, 4][
              +($("size").value === "2")
            ];
          return {
            ...p,
            a,
            r: Math.min(15, 2 + Math.sqrt(n) * 0.95),
          };
        });
    if (map.dataset.event !== state.event || !map.firstChild) {
      map.dataset.event = state.event;
      map.innerHTML =
        points.map((p) => `<path id="dot${p.id}"></path>`).join("") +
        '<g></g><polygon class="brushShape" stroke="#222" fill="#32678922"/><g class="callouts"></g>';
    }
    for (const p of points) {
      p.X = w / 2 + p.x * (w / 2 - 18) * zoom + dx;
      p.Y = h / 2 + p.y * (h / 2 - 16) * zoom + dy;
      const el = p.el || (p.el = $("dot" + p.id)),
        r = p.r;
      el.setAttribute("transform", `translate(${p.X} ${p.Y})`);
      if (!changed) continue;
      el.setAttribute(
        "d",
        $("shape").value === "1" && p.g
          ? `M-${r},-${r}h${2 * r}v${2 * r}h-${2 * r}Z`
          : `M-${r},0a${r},${r} 0 1,0 ${2 * r},0a${r},${r} 0 1,0 -${2 * r},0`,
      );
      el.style.fill = p.a.length
        ? [colors[p.g], palette[p.t], tone[rank(p.a, (x) => x.v)[0][0]]][
            $("color").value
          ]
        : "#bbb";
    }
    highlightMap();
    const used = [],
      seen = new Set();
    let html = "";
    all("[data-topic]").forEach((b) => {
      b.style.borderLeft =
        $("color").value === "1" ? "5px solid " + palette[b.dataset.topic] : "";
    });
    hitContext.font = "13px " + getComputedStyle(map).fontFamily;
    for (const p of points
      .filter((p) => p.a.length)
      .sort((a, b) => b.a.length - a.a.length)) {
      if (zoom < 1.5 && seen.has(p.t)) continue;
      const text =
        zoom < 1.5
          ? topics[p.t]
          : zoom < 2
            ? rank(
                p.a.flatMap((x) => x.words),
                (x) => x,
              )[0]?.[0]
            : p.title.slice(0, zoom < 3 ? 21 : 38) +
              (zoom >= 3 ? ` · ${date(p.d)} · ${p.a.length}条` : "");
      if (!text) continue;
      const width = Math.ceil(hitContext.measureText(text).width) + 10,
        x = p.X + 6,
        y = p.Y - 6;
      if (
        x < 0 ||
        x + width > w ||
        y < 12 ||
        y > h ||
        used.some(
          ([a, b, c]) => Math.abs(y - b) < 17 && a < x + width && x < a + c,
        )
      )
        continue;
      used.push([x, y, width]);
      seen.add(p.t);
      html += label(x, y, text, "start");
    }
    map.querySelector("g").innerHTML = html;
  }
  function nearest([x, y]) {
    let best = Infinity,
      hit;
    for (const p of points) {
      const d = Math.hypot(p.X - x, p.Y - y);
      if (p.a.length && d < p.r + 4 && d < best) {
        best = d;
        hit = p;
      }
    }
    return hit;
  }
  let zoomFrame,
    targetZoom = 1;
  function stopZoom() {
    cancelAnimationFrame(zoomFrame);
    zoomFrame = null;
    targetZoom = zoom;
  }
  map.onwheel = (e) => {
    if (e.ctrlKey || (zoom === 1 && !zoomFrame && e.deltaY >= 0)) return;
    e.preventDefault();
    if (drag) return;
    const [x, y] = local(e, map),
      cx = map.clientWidth / 2,
      cy = map.clientHeight / 2;
    targetZoom = clamp(
      (zoomFrame ? targetZoom : zoom) * Math.exp(-e.deltaY * 0.0015),
      1,
      8,
    );
    cancelAnimationFrame(zoomFrame);
    const start = performance.now(),
      initialZoom = zoom,
      initialX = dx,
      initialY = dy;
    function tick(t) {
      const progress = motion.matches ? 1 : clamp((t - start) / 185, 0, 1);
      const ease = 1 - (1 - progress) ** 3;
      zoom = initialZoom + (targetZoom - initialZoom) * ease;
      dx =
        targetZoom === 1
          ? initialX * (1 - ease)
          : ((initialX + cx - x) * zoom) / initialZoom + x - cx;
      dy =
        targetZoom === 1
          ? initialY * (1 - ease)
          : ((initialY + cy - y) * zoom) / initialZoom + y - cy;
      drawMap();
      zoomFrame = progress < 1 ? requestAnimationFrame(tick) : null;
    }
    zoomFrame = requestAnimationFrame(tick);
  };
  map.onpointerdown = (e) => {
    if (e.button !== 0 || drag || brush) return;
    stopZoom();
    stop();
    map.setPointerCapture(e.pointerId);
    previewRows = null;
    hover = null;
    drag = {
      pointerId: e.pointerId,
      start: local(e, map),
      path: [local(e, map)],
      old: new Set(selected),
      dx,
      dy,
      add: e.shiftKey,
    };
  };
  let lastLinked = 0;
  const hitContext = document.createElement("canvas").getContext("2d");
  function move(e) {
    const [x, y] = local(e, map),
      [a, b] = drag.start;
    if ($("tool").value === "2") {
      dx = drag.dx + x - a;
      dy = drag.dy + y - b;
      return drawMap();
    }
    if ($("tool").value === "0")
      drag.path = [
        [a, b],
        [x, b],
        [x, y],
        [a, y],
      ];
    else if (!drag.path.length) drag.path.push([a, b], [x, y]);
    map
      .querySelector(".brushShape")
      .setAttribute("points", drag.path.join(" "));
    // Pointer geometry is frame-synchronous. Coalesce expensive linked statistics.
    if (e.type === "pointermove" && performance.now() - lastLinked < 48) return;
    lastLinked = performance.now();
    const polygon = new Path2D();
    polygon.moveTo(a, b);
    drag.path.forEach((pt) => polygon.lineTo(...pt));
    polygon.closePath();
    const ctx = hitContext;
    const previous = selected;
    selected = drag.add ? new Set(drag.old) : new Set();
    for (const p of points)
      if (p.a.length && ctx.isPointInPath(polygon, p.X, p.Y))
        selected.add(p.id);
    if (
      previous.size !== selected.size ||
      [...selected].some((id) => !previous.has(id))
    )
      link();
  }
  map.onpointermove = (e) => {
    if (drag) {
      if (drag.pointerId !== e.pointerId) return;
      if ($("tool").value === "1") drag.path.push(local(e, map));
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (drag) move(e);
      });
      return;
    }
    const p = nearest(local(e, map));
    if ((p && hover?.has(p.id)) || (!p && !hover)) return;
    hover = p ? new Set([p.id]) : null;
    link(false, false);
    if (p) callouts(p);
    if (p)
      $("hint").textContent =
        `${p.g ? "保守" : "自由"} · ${topics[p.t]} · ${p.domain} · ${p.a.length} 条 · ${p.title}`;
  };
  map.onpointerleave = () => {
    if (!drag) {
      previewRows = null;
      hover = null;
      link(false, false);
    }
  };
  map.onpointerup = (e) => {
    if (drag?.pointerId !== e.pointerId) return;
    cancelAnimationFrame(frame);
    const [x, y] = local(e, map),
      [a, b] = drag.start;
    if (Math.hypot(x - a, y - b) < 4 && drag.path.length <= 5) {
      const p = nearest([x, y]);
      selected = drag.old;
      choose(p ? [p.id] : [], drag.add);
    } else move(e);
    drag = null;
    link();
  };
  map.onpointercancel = (e) => {
    if (!drag || (e && drag.pointerId !== e.pointerId)) return;
    cancelAnimationFrame(frame);
    selected = drag.old;
    dx = drag.dx;
    dy = drag.dy;
    drag = null;
    link(true);
  };

  const field = () => ($("unit").value === "0" ? "words" : "pairs");
  function vocab(a, weight = $("weight").value) {
    const tokenField = field(),
      key = ["c", "u", "id"][weight],
      m = new Map(),
      den = [];
    for (let g = 0; g < 2; g++) {
      const units = groups(
        a.filter((x) => x.g === g),
        (x) => x[key],
      );
      den.push(units.size);
      for (const batch of units.values())
        for (const word of batch.length === 1
          ? batch[0][tokenField]
          : new Set(batch.flatMap((x) => x[tokenField]))) {
          if (!m.has(word)) m.set(word, [0, 0]);
          m.get(word)[g]++;
        }
    }
    const list = [...m].map(([word, nums]) => {
      const rates = nums.map((n, i) => n / (den[i] || 1));
      return {
        word,
        nums,
        rates,
        diff: rates[1] - rates[0],
        total: nums[0] + nums[1],
      };
    });
    const byFrequency = $("sort").value === "1" || den.includes(0);
    list.sort((a, b) =>
      byFrequency
        ? b.total - a.total
        : Math.abs(b.diff) - Math.abs(a.diff),
    );
    return { list, den };
  }
  function drawWords() {
    const { list, den } = vocab(current),
      box = $("words");
    $("den").textContent =
      `${$("weight").selectedOptions[0].text} · 自由 / 保守 ${den.join(" / ")}　☆ 固定 · 双击语境`;
    const shown = list.slice(0, 10);
    if (pin && !shown.some((x) => x.word === pin))
      shown.unshift(
        list.find((x) => x.word === pin) || {
          word: pin,
          nums: [0, 0],
          rates: [0, 0],
        },
      );
    const old = new Map(all("[data-word]").map((b) => [b.dataset.word, b]));
    for (const [i, { word, nums, rates }] of shown.entries()) {
      const b = old.get(word) || document.createElement("div");
      old.delete(word);
      b.dataset.word = word;
      b.title =
        `自由 ${nums[0]}/${den[0]} · 保守 ${nums[1]}/${den[1]}` +
        (den.includes(0)
          ? ""
          : ` · 保守减自由 ${((rates[1] - rates[0]) * 100).toFixed(2)} 个百分点`);
      b.style.transform = `translateY(${i * 27}px)`;
      b.innerHTML = `<button>${word === pin ? "★" : "☆"}</button><b>${esc(word)}</b>${nums.map((n, j) => `<span style="color:${colors[j]};background:linear-gradient(to right,${colors[j]}24 ${rates[j] * 100}%,transparent 0)">${pct(n, den[j])}</span>`).join("")}`;
      if (!b.parentNode) box.append(b);
      if (!brush && box.children.length && old.size) {
        if (
          !b.dataset.seen &&
          !matchMedia("(prefers-reduced-motion: reduce)").matches
        )
          b.animate(
            [{ background: "#f7edda" }, { background: "transparent" }],
            500,
          );
      }
      b.dataset.seen = "1";
      b.title += "\n点击锁定包含此词的帖子 · 双击查看语境";
      b.onclick = (e) =>
        choose(
          unique(
            current.filter((x) => x[field()].includes(word)),
            "id",
          ),
          e.shiftKey,
        );
      b.ondblclick = () => kwic([word]);
      b.querySelector("button").onclick = (e) => {
        e.stopPropagation();
        pin = pin === word ? "" : word;
        drawWords();
        save();
        link(false, false);
      };
      b.onmouseenter = () => {
        const k = field();
        preview(current.filter((x) => x[k].includes(word)));
      };
      b.onmouseleave = () => preview(null);
    }
    old.forEach((b) => b.remove());
  }
  for (const id of ["unit", "weight", "sort"])
    $(id).onchange = () => {
      if (id === "unit") pin = "";
      drawWords();
      link();
    };
  function drawFlow() {
    const n = Array.from({ length: 9 }, (_, i) =>
        count(current, (x) => 3 * x.v + x.r === i),
      ),
      unit = 112 / (current.length || 1);
    const start = (k, right) =>
      k * 15 +
      8 +
      unit *
        n.reduce(
          (s, v, i) => s + ((right ? i % 3 : Math.floor(i / 3)) < k ? v : 0),
          0,
        );
    const left = names.map((_, i) => start(i, false)),
      right = names.map((_, i) => start(i, true));
    let html = names
      .map((v, i) => label(9, left[i] + 9, v) + label(261, right[i] + 9, v))
      .join("");
    n.forEach((v, i) => {
      const a = Math.floor(i / 3),
        b = i % 3,
        t = v * unit,
        y = left[a] + t / 2,
        z = right[b] + t / 2;
      html += `<path data-flow="${i}" d="M22 ${y} C130 ${y} 140 ${z} 248 ${z}" stroke="${tone[a]}" stroke-width="${t}" fill="none" opacity=".67"><title>${names[a]} → ${names[b]} · ${v} 条</title></path>`;
      left[a] += t;
      right[b] += t;
    });
    const flowMarkup = `<svg viewBox="0 0 270 160">${html}</svg><div class="matrix"><b>↘</b>${names.map((v) => `<b>${v}</b>`).join("")}${n
      .map(
        (v, i) =>
          `${i % 3 ? "" : "<b>" + names[i / 3] + "</b>"}<button data-flow="${i}" style="background:${tone[i % 3]}${Math.round(
            25 + (110 * v) / Math.max(...n, 1),
          )
            .toString(16)
            .padStart(2, "0")}" ${v ? "" : "disabled"}>${v}</button>`,
      )
      .join("")}</div>`;
    const box = $("flow");
    const template = document.createElement("template");
    template.innerHTML = flowMarkup;
    if (!box.firstChild) box.append(template.content);
    else {
      for (const node of template.content.querySelectorAll("[data-flow]")) {
        const existing = box.querySelector(
          `${node.localName}[data-flow="${node.dataset.flow}"]`,
        );
        for (const attr of node.attributes)
          existing.setAttribute(attr.name, attr.value);
        if (node.localName === "button") existing.disabled = node.disabled;
        existing.innerHTML = node.innerHTML;
      }
      template.content
        .querySelectorAll("text")
        .forEach((t, i) =>
          box
            .querySelectorAll("text")
            [i].setAttribute("y", t.getAttribute("y")),
        );
    }
    all("[data-flow]").forEach((b) => {
      const i = +b.dataset.flow;
      b.dataset.total = n[i];
      b.onmouseenter = () => {
        if (n[i]) preview(current.filter((x) => 3 * x.v + x.r === i));
      };
      b.onmouseleave = () => preview(null);
      b.onclick = (e) => {
        if (e.shiftKey)
          return choose(
            unique(
              current.filter((x) => 3 * x.v + x.r === i),
              "id",
            ),
            true,
          );
        if (n[i]) commit({ flow: state.flow === i + 1 ? null : i + 1 });
      };
    });
  }
  function drawList() {
    const list = $("list");
    const oldPositions = new Map(
      [...list.children]
        .slice(0, 8)
        .map((el) => [el.dataset.post, el.getBoundingClientRect().top]),
    );
    list.scrollTop = 0;
    $("list").innerHTML =
      rank(current, (x) => x.id)
        .slice(0, brush ? 8 : Infinity)
        .map(
          ([id, a]) =>
            `<div data-post="${id}" style="border-left:4px solid ${colors[a[0].g]}"><strong>${a.length}</strong><div><b>${esc(posts.get(id).title)}</b><small>${esc(a[0].text)}</small></div><button>原文 ↗</button></div>`,
        )
        .join("") || "当前条件下没有评论";
    if (!brush && !motion.matches)
      for (const el of [...list.children].slice(0, 7)) {
        const old = oldPositions.get(el.dataset.post);
        const delta = old == null ? 12 : old - el.getBoundingClientRect().top;
        if (delta)
          el.animate(
            [
              {
                transform: `translateY(${delta}px)`,
                opacity: old == null ? 0 : 1,
              },
              { transform: "none", opacity: 1 },
            ],
            { duration: 330, easing: "ease-out" },
          );
      }
    all("[data-post]").forEach((b) => {
      const id = b.dataset.post;
      bind(b, new Set([id]));
      b.querySelector("button").onclick = (e) => {
        e.stopPropagation();
        thread(id);
      };
    });
  }
  const dialog = $("detail");
  const trail = [];
  function cancelMotion(container) {
    for (const animation of container.getAnimations({ subtree: true }))
      animation.cancel();
  }
  motion.addEventListener("change", () => {
    if (motion.matches) {
      stopZoom();
      cancelMotion(root);
    }
  });
  dialog.onclose = () => {
    cancelMotion(dialog);
    trail.length = 0;
  };
  function open(title, content) {
    stop();
    if (dialog.open)
      trail.push({
        nodes: [...$("inside").childNodes],
        scroll: dialog.scrollTop,
      });
    $("inside").innerHTML = `<h2>${esc(title)}</h2>${content}`;
    if (trail.length) {
      const back = document.createElement("button");
      back.textContent = "‹ 返回上一视图";
      back.onclick = () => {
        const last = trail.pop();
        $("inside").replaceChildren(...last.nodes);
        dialog.scrollTop = last.scroll;
      };
      $("inside").prepend(back);
    }
    if (!dialog.open) dialog.showModal();
    dialog.scrollTop = 0;
  }
  $("close").onclick = () => dialog.close();
  function thread(id, c) {
    const p = posts.get(id);
    open(
      p.title,
      `<p>${esc(p.domain)} · ${topics[p.t]} · ${id} · 当前窗口原文</p>` +
        current
          .filter((x) => x.id === id)
          .sort((a, b) => (b.c === c) - (a.c === c) || a.d - b.d)
          .map(
            (x) =>
              `<section class="${x.c === c ? "lit" : ""}">${x.date}　${x.u}　${names[x.v]} → ${names[x.r]}${replies.has(x.c) ? `<blockquote>${esc(replies.get(x.c)[15])}</blockquote>` : ""}<p>${esc(x.text)}</p></section>`,
          )
          .join(""),
    );
  }
  const contains = (x, w) => x.words.includes(w) || x.pairs.includes(w);
  function kwic(terms) {
    open(
      terms.join(" + ") + " · 评论语境",
      `<div class="tools">${select("kg", ["双社区", "自由派", "保守派"])}${select("km", ["VADER 全部", "正面", "中性", "负面"])}${select("kd", ["窗口内全部", ...days.filter((d) => inRange({ d })).map(date)])}前后词数 <input id="window" type="range" min="3" max="24" value="10"><b id="hits"></b></div><div id="contexts"></div>`,
    );
    function update() {
      const a = current.filter(
        (x) =>
          terms.every((w) => contains(x, w)) &&
          (!$("kg").selectedIndex || x.g + 1 == $("kg").value) &&
          (!$("km").selectedIndex || x.v + 1 == $("km").value) &&
          (!$("kd").selectedIndex ||
            x.d === state.lo + $("kd").selectedIndex - 1),
      );
      $("hits").textContent =
        `自由 ${count(a, (x) => !x.g)} / 保守 ${count(a, (x) => x.g)} 条`;
      const k = +$("window").value,
        pattern = new RegExp(
          "\\b" +
            terms[0]
              .split(" ")
              .map((w) => w.replace(/[.*+?^$()|[\]\\]/g, "\\$&"))
              .join("\\W+") +
            "\\b",
          "i",
        );
      const common = new Set(
        rank(
          a.flatMap((x) => x.words),
          (w) => w,
        )
          .filter((x) => x[1].length > 1)
          .slice(0, 12)
          .map((x) => x[0])
          .concat(terms),
      );
      const highlight = (s) =>
        s
          .split(/\b/)
          .map((w) =>
            common.has(w.toLowerCase())
              ? "<mark>" + esc(w) + "</mark>"
              : esc(w),
          )
          .join("");
      $("contexts").innerHTML = a
        .sort((x, y) => x.g - y.g)
        .map((x) => {
          const m = pattern.exec(x.text),
            l = m
              ? x.text.slice(0, m.index).trim().split(/\s+/).slice(-k).join(" ")
              : "",
            r = m
              ? x.text
                  .slice(m.index + m[0].length)
                  .trim()
                  .split(/\s+/)
                  .slice(0, k)
                  .join(" ")
              : x.text;
          return `<details><summary style="border-left:4px solid ${colors[x.g]}"><span>${date(x.d)}　${x.g ? "保守" : "自由"}</span><span>${highlight(l)}</span><b>${esc(m ? m[0] : "预处理匹配")}</b><span>${highlight(r)}</span></summary><p>${highlight(x.text)}</p><button data-comment="${x.c}">查看新闻与父回复 ↗</button></details>`;
        })
        .join("");
      all("[data-comment]").forEach(
        (b) =>
          (b.onclick = () => {
            const x = a.find((x) => x.c === b.dataset.comment);
            thread(x.id, x.c);
          }),
      );
    }
    all("#inside select,#inside input").forEach((el) => (el.oninput = update));
    update();
  }
  $("experiment").onclick = () => {
    const source = rows.filter(
      (x) =>
        x.event === state.event &&
        ReviewLink.matches(x, state.carry) &&
        sideMatch(x) &&
        inRange(x) &&
        (!state.keep || state.keep.includes(x.id)) &&
        (!state.flow || x.v * 3 + x.r === state.flow - 1),
    );
    const shortWord = (w) => (w.length > 18 ? w.slice(0, 17) + "…" : w);
    const sorted = rank(source, (x) => x.id),
      removed = new Set(state.exclude);
    open(
      "热帖影响 · 按窗口内评论量降序排除",
      `<div class="tools">排除前 <input id="top" type="range" min="0" max="${sorted.length}" value="0"><b id="number"></b><button id="apply">应用到工作台</button>灰虚线为排除前 · 悬停试算，勾选锁定 · 峰值按评论日计算</div><div class="split"><div id="check">${sorted.map(([id, a]) => `<label><input type="checkbox" value="${id}" ${removed.has(id) ? "checked" : ""}> ${a.length} · ${esc(posts.get(id).title)}</label>`).join("")}</div><div id="result"></div></div>`,
    );
    const original = vocab(source).list;
    let previousLines = [],
      lastExclusion;
    function transitionResults() {
      const lines = all("#result polyline");
      if (!motion.matches)
        lines.forEach((el, i) => {
          const target = el.getAttribute("points"),
            from = previousLines[i];
          if (!from || from === target) return;
          const path = (pts) => `path("M ${pts.split(" ").join(" L ")}")`;
          const next = document.createElementNS(
            "http://www.w3.org/2000/svg",
            "path",
          );
          for (const attr of el.attributes)
            if (attr.name !== "points")
              next.setAttribute(attr.name, attr.value);
          next.style.d = path(target);
          el.replaceWith(next);
          next.animate([{ d: path(from) }, { d: path(target) }], {
            duration: 320,
            easing: "ease-out",
          });
        });
      previousLines = lines.map((el) => el.getAttribute("points"));
    }
    function test(extra) {
      const exclusion = [...removed, ...(extra ? [extra] : [])]
        .sort()
        .join(",");
      if (exclusion === lastExclusion) {
        const tag = $("result").querySelectorAll("p")[1];
        if (tag)
          tag.firstChild.textContent = tag.firstChild.textContent.replace(
            /^(预览|当前)/,
            extra ? "预览" : "当前",
          );
        $("number").textContent = removed.size + " 帖";
        return;
      }
      lastExclusion = exclusion;
      const a = source.filter((x) => !removed.has(x.id) && x.id !== extra),
        after = vocab(a).list;
      const peakRows = colors
        .map((color, g) => {
          if (state.side && state.side !== g + 1) return "";
          const result = ["comments", "authors"].map((metric, i) => {
            const values = [source, a].map((batch) =>
              series(
                batch.filter((x) => x.g === g),
                metric,
              ),
            );
            const describe = (v) =>
              Math.max(...v)
                ? days
                    .filter((d) => v[d + 7] === Math.max(...v))
                    .map(date)
                    .join("/") +
                  " (" +
                  Math.max(...v) +
                  ")"
                : "—";
            return `<div>${i ? "人数" : "评论"}峰值　${values.map(describe).join(" → ")}</div>`;
          });
          return `<div style="border-left:3px solid ${color};padding-left:8px"><b>${g ? "保守派" : "自由派"}</b>${result.join("")}</div>`;
        })
        .join("");
      const summary = (r) =>
        `${r.length} 条 · 负面 ${pct(
          count(r, (x) => x.v === 2),
          r.length,
        )} · ${unique(r, "u").size} 人 · 前十作者 ${pct(
          rank(r, (x) => x.u)
            .slice(0, 10)
            .reduce((s, x) => s + x[1].length, 0),
          r.length,
        )}`;
      $("number").textContent = removed.size + " 帖";
      $("result").innerHTML =
        `<div class="split">${[source, a]
          .map(
            (r, i) =>
              `<div><b>${i ? "排除后" : "原始"} · VADER</b><div class="moodbar">${names
                .map(
                  (_, k) =>
                    `<i style="background:${tone[k]};width:${
                      r.length
                        ? pct(
                            count(r, (x) => x.v === k),
                            r.length,
                          )
                        : "0%"
                    }"></i>`,
                )
                .join("")}</div>${names
                .map(
                  (n, k) =>
                    n +
                    " " +
                    pct(
                      count(r, (x) => x.v === k),
                      r.length,
                    ),
                )
                .join("　")}</div>`,
          )
          .join(
            "",
          )}</div><hr><div class="split">${peakRows}</div><p><b>${["双社区合计", "自由派", "保守派"][state.side]}</b>　原始　${summary(source)}</p><p>${extra ? "预览" : "当前"}　${summary(a)}</p>` +
        ["comments", "authors"]
          .map((k, i) => {
            const curves = [source, a].map((r) => series(r, k)),
              max = Math.max(1, ...curves[0]);
            return `<b>${i ? "发言人数" : "评论量"}峰值　${curves
              .map((r) =>
                Math.max(...r)
                  ? days
                      .filter((d) => r[d + 7] === Math.max(...r))
                      .map(date)
                      .join("/") +
                    " (" +
                    Math.max(...r) +
                    ")"
                  : "—",
              )
              .join(" → ")}</b><svg viewBox="0 0 550 100">${curves
              .map((r, j) =>
                line(
                  r.map((n, i) => [20 + i * 36, 78 - (70 * n) / max]),
                  j ? colors[0] : "#aaa",
                  j ? "" : "5 3",
                  3,
                ),
              )
              .join(
                "",
              )}${days.map((d, i) => label(20 + i * 36, 96, d)).join("")}</svg>`;
          })
          .join("") +
        `<b>用词排名变化 · ${$("weight").selectedOptions[0].text} / ${$("sort").selectedOptions[0].text}</b><svg viewBox="0 0 550 216">${original
          .slice(0, 10)
          .map(({ word }, i) => {
            const j = after.findIndex((x) => x.word === word);
            return (
              label(4, 16 + i * 21, i + 1 + " " + shortWord(word), "start") +
              (j >= 0 && j < 10
                ? line(
                    [
                      [190, 12 + i * 21],
                      [345, 12 + j * 21],
                    ],
                    colors[1],
                  )
                : label(
                    200,
                    16 + i * 21,
                    "→ " + (j < 0 ? "—" : j + 1),
                    "start",
                  )) +
              (after[i]
                ? label(
                    540,
                    16 + i * 21,
                    shortWord(after[i].word) + " " + (i + 1),
                    "end",
                  )
                : "")
            );
          })
          .join("")}</svg>`;
      transitionResults();
    }
    all("#check label").forEach((l) => {
      const b = l.firstChild;
      l.onmouseenter = () => test(b.checked ? null : b.value);
      l.onmouseleave = (e) => {
        if (!e.relatedTarget?.closest?.("#check label")) test();
      };
      b.onchange = () => {
        if (b.checked) removed.add(b.value);
        else removed.delete(b.value);
        syncTop();
        test();
      };
    });
    function syncTop() {
      const n = sorted.filter(([id]) => removed.has(id)).length;
      $("top").value = sorted.slice(0, n).every(([id]) => removed.has(id))
        ? n
        : 0;
    }
    syncTop();
    $("top").oninput = (e) => {
      sorted.forEach(([id]) => removed.delete(id));
      all("#check input").forEach((b, i) => {
        b.checked = i < +e.target.value;
        if (b.checked) removed.add(b.value);
      });
      test();
    };
    $("apply").onclick = () => {
      dialog.close();
      commit({ exclude: [...removed] });
    };
    test();
  };

  $("network").onclick = () => {
    open(
      "同一条评论里的词",
      `<div class="tools">最低评论数 <input id="freq" type="number" min="1" value="2">最低共现 <input id="edge" type="range" min="1" max="30" value="3"><b id="cut"></b>${select("strength", ["共现次数", "余弦关联"])}点击两个词查看共同语境</div><div class="split"><svg id="net" viewBox="0 0 600 580"></svg><div id="near"></div></div>`,
    );
    const words = rank(
      current.flatMap((x) => x.words),
      (x) => x,
    )
      .slice(0, 36)
      .map((x) => x[0]);
    const nodes = words.map((w, i) => {
      const a = current.filter((x) => x.words.includes(w)),
        angle = i * 2.4,
        r = 40 + 6.4 * i;
      return {
        w,
        a,
        x: 300 + r * Math.cos(angle),
        y: 285 + r * Math.sin(angle),
      };
    });
    const edges = [];
    for (const [i, p] of nodes.entries())
      for (const q of nodes.slice(i + 1)) {
        const n = count(p.a, (x) => x.words.includes(q.w));
        if (n)
          edges.push({
            p,
            q,
            n,
            score: n / Math.sqrt(p.a.length * q.a.length),
          });
      }
    let fixed, dragNode, moved;
    const net = $("net"),
      den = colors.map((_, g) => count(current, (x) => x.g === g));
    function paint(focus) {
      const enabled = nodes.filter((p) => p.a.length >= +$("freq").value),
        weight = (e) => ($("strength").value === "0" ? e.n : e.score);
      const links = edges
        .filter(
          (e) =>
            enabled.includes(e.p) &&
            enabled.includes(e.q) &&
            e.n >= +$("edge").value,
        )
        .sort((a, b) => weight(b) - weight(a));
      if (focus && !enabled.includes(focus)) focus = null;
      if (fixed && !enabled.includes(fixed)) fixed = null;
      const related = links.filter((e) => e.p === focus || e.q === focus),
        near = new Set(related.flatMap((e) => [e.p, e.q]));
      $("cut").textContent = $("edge").value;
      net.innerHTML =
        links
          .map((e) =>
            line(
              [
                [e.p.x, e.p.y],
                [e.q.x, e.q.y],
              ],
              related.includes(e) ? "#333" : focus ? "#eee" : "#ccc",
              "",
              0.6 + (5 * weight(e)) / weight(links[0]),
            ),
          )
          .join("") +
        enabled
          .map((p) => {
            const delta =
              count(p.a, (x) => x.g) / (den[1] || 1) -
              count(p.a, (x) => !x.g) / (den[0] || 1);
            return `<g data-node="${nodes.indexOf(p)}" opacity="${focus && p !== focus && !near.has(p) ? 0.3 : 1}"><circle cx="${p.x}" cy="${p.y}" r="${4 + Math.sqrt(p.a.length)}" fill="${Math.abs(delta) < 0.005 ? "#859193" : colors[+(delta > 0)]}" stroke="${fixed === p ? "#111" : "white"}" stroke-width="3"/>${label(p.x, p.y - 10, p.w)}</g>`;
          })
          .join("");
      if (!focus) {
        $("near").textContent =
          "节点面积随评论数增加，颜色表示覆盖率偏高的社区。拖动节点调整位置。";
        return;
      }
      $("near").innerHTML =
        `<h3>${esc(focus.w)} · ${focus.a.length} 条评论</h3><button id="context">查看上下文 ↗</button><svg viewBox="0 0 460 95">${colors
          .map((c, i) => {
            const s = series(focus.a.filter((x) => x.g === i));
            return line(
              s.map((n, j) => [
                14 + j * 30,
                72 - (65 * n) / Math.max(1, ...series(focus.a)),
              ]),
              c,
            );
          })
          .join(
            "",
          )}${days.map((d, i) => label(14 + i * 30, 90, d)).join("")}</svg>` +
        related
          .slice(0, 10)
          .map(
            (e) =>
              `<button data-near="${nodes.indexOf(e.p === focus ? e.q : e.p)}">${esc((e.p === focus ? e.q : e.p).w)} · ${+weight(e).toFixed(3)}</button>`,
          )
          .join("") +
        focus.a
          .slice(0, 4)
          .map(
            (x) =>
              "<p>" +
              x.text
                .split(/\b/)
                .map((w) =>
                  w.toLowerCase() === focus.w
                    ? "<mark>" + esc(w) + "</mark>"
                    : esc(w),
                )
                .join("") +
              "</p>",
          )
          .join("");
      $("context").onclick = () => kwic([focus.w]);
      all("[data-near]").forEach(
        (b) => (b.onclick = () => kwic([focus.w, nodes[b.dataset.near].w])),
      );
    }
    const node = (e) => nodes[e.target.closest("[data-node]")?.dataset.node];
    let lastNode;
    net.onpointermove = (e) => {
      if (dragNode) {
        const pt = new DOMPoint(e.clientX, e.clientY).matrixTransform(
          net.getScreenCTM().inverse(),
        );
        dragNode.x = clamp(pt.x, 35, 565);
        dragNode.y = clamp(pt.y, 30, 550);
        moved = true;
        paint(dragNode);
      } else if (node(e) && lastNode !== node(e)) {
        lastNode = node(e);
        paint(lastNode);
      }
    };
    net.onpointerdown = (e) => {
      dragNode = node(e);
      moved = false;
      net.setPointerCapture(e.pointerId);
    };
    net.onpointercancel = () => {
      dragNode = null;
    };
    net.onpointerup = () => {
      const p = dragNode;
      dragNode = null;
      if (!p || moved) return;
      if (fixed && fixed !== p) return kwic([fixed.w, p.w]);
      fixed = fixed ? null : p;
      paint(p);
    };
    all("#inside input,#inside select").forEach(
      (el) => (el.oninput = () => paint(fixed)),
    );
    paint(nodes.find((p) => p.a.length >= +$("freq").value));
  };
  $("compare").onclick = () => {
    open(
      "双事件 · 相对日对齐",
      `<div class="tools">${select("ct", ["全部话题", ...Object.values(topics)])}${select("cg", ["双社区", "自由派", "保守派"])}${select("cy", ["统一纵轴", "独立纵轴"])}${select("cp", ["评论数", "占社区当日评论比"])}<button id="full">完整窗口</button>拖动选择日期</div><div class="split" id="plots"></div><p id="read"></p>`,
    );
    let lo = state.lo,
      hi = state.hi,
      anchor,
      originRect,
      lastDay;
    $("cg").value = state.side;
    const plot = $("plots");
    function paint(day) {
      const sets = Object.keys(events).map((event) => {
        const a = rows.filter((x) => x.event === event),
          b = a.filter((x) => !+$("ct").value || x.t === +$("ct").value - 1);
        const values = colors.map((_, g) => {
          const den = series(a.filter((x) => x.g === g));
          return series(b.filter((x) => x.g === g)).map((n, i) =>
            !den[i] ? null : +$("cp").value ? (100 * n) / den[i] : n,
          );
        });
        return { event, b, values };
      });
      const visible = (g) => !+$("cg").value || +$("cg").value === g + 1;
      const peak = (s) =>
        Math.max(1, ...s.values.filter((_, i) => visible(i)).flat());
      const max = Math.max(...sets.map(peak)),
        x = (i) => 32 + i * 38;
      function curve(a, c, y) {
        return a
          .map((v, i) =>
            v === null
              ? label(x(i), y(0), "×")
              : (i && a[i - 1] !== null
                  ? line(
                      [
                        [x(i - 1), y(a[i - 1])],
                        [x(i), y(v)],
                      ],
                      c,
                    )
                  : "") +
                `<circle cx="${x(i)}" cy="${y(v)}" r="3" fill="${c}"/>`,
          )
          .join("");
      }
      plot.innerHTML = sets
        .map((s) => {
          const m = +$("cy").value ? peak(s) : max,
            diff = s.values[1].map((v, i) =>
              v === null || s.values[0][i] === null ? null : v - s.values[0][i],
            );
          return `<div><h3>${events[s.event].name} · ${count(s.b, (x) => visible(x.g) && x.d >= lo && x.d <= hi)} 条</h3><svg viewBox="0 0 600 365"><rect x="${x(lo + 7) - 18}" y="0" width="${(hi - lo + 1) * 38}" height="365" fill="#32678910"/>${line(
            [
              [298, 0],
              [298, 365],
            ],
            "#bbb",
            "4 3",
          )}${label(0, 16, +m.toFixed(1), "start")}${s.values.map((a, g) => (visible(g) ? curve(a, colors[g], (v) => 180 - (v * 156) / m) : "")).join("")}${days.map((d, i) => label(x(i), 202, d)).join("")}${
            !+$("cg").value
              ? label(
                  4,
                  232,
                  "保守 − 自由" + (+$("cp").value ? "（百分点）" : "（条）"),
                  "start",
                ) +
                line(
                  [
                    [20, 297],
                    [580, 297],
                  ],
                  "#999",
                ) +
                curve(diff, "#333", (v) => 297 - (v * 60) / m)
              : ""
          }${
            day != null
              ? line(
                  [
                    [x(day + 7), 0],
                    [x(day + 7), 365],
                  ],
                  "#111",
                )
              : ""
          }</svg></div>`;
        })
        .join("");
      $("read").textContent =
        `窗口 ${lo} 至 ${hi} 天 · × 表示当日无样本　` +
        (day == null
          ? ""
          : `第 ${day} 天　` +
            sets
              .map(
                (s) =>
                  events[s.event].name +
                  " " +
                  s.values
                    .map((a, g) =>
                      visible(g)
                        ? ["自由", "保守"][g] + (a[day + 7]?.toFixed(1) ?? "—")
                        : "",
                    )
                    .join(" "),
              )
              .join("　"));
    }
    function rectAt(e) {
      const [left, right] = [...plot.querySelectorAll("svg")].map((s) =>
        s.getBoundingClientRect(),
      );
      return e.clientX < (left.right + right.left) / 2 ? left : right;
    }
    function dayAt(e) {
      const rect = originRect || rectAt(e);
      return clamp(
        Math.round((((e.clientX - rect.left) / rect.width) * 600 - 32) / 38) -
          7,
        -7,
        7,
      );
    }
    plot.onpointerdown = (e) => {
      originRect = rectAt(e);
      anchor = dayAt(e);
      plot.setPointerCapture(e.pointerId);
    };
    plot.onpointermove = (e) => {
      const d = dayAt(e);
      if (d === lastDay) return;
      lastDay = d;
      if (anchor != null) {
        lo = Math.min(anchor, d);
        hi = Math.max(anchor, d);
      }
      paint(d);
    };
    plot.onpointerup = (e) => {
      if (anchor == null) return;
      const d = dayAt(e);
      lo = Math.min(anchor, d);
      hi = Math.max(anchor, d);
      anchor = null;
      originRect = null;
      paint(d);
    };
    plot.onpointercancel = () => {
      anchor = null;
      originRect = null;
      lastDay = null;
      paint();
    };
    plot.onpointerleave = () => {
      if (anchor == null) {
        lastDay = null;
        paint();
      }
    };
    $("full").onclick = () => {
      lo = -7;
      hi = 7;
      paint();
    };
    all("#inside select").forEach((b) => (b.onchange = () => paint()));
    paint();
  };

  $("social").onclick = () => {
    const users = new Map(),
      edges = [];
    for (const x of current) {
      const r = replies.get(x.c);
      if (!r) continue;
      for (let i = 0; i < 2; i++) {
        const id = r[7 + i],
          l = r[11 + 2 * i],
          c = r[12 + 2 * i];
        if (!users.has(id))
          users.set(id, {
            id,
            g: ["Liberal", "Conservative"].indexOf(r[9 + i]),
            share: c / (l + c || 1),
            n: 0,
          });
        users.get(id).n++;
      }
      edges.push({ x, a: users.get(r[7]), b: users.get(r[8]), parent: r[15] });
    }
    open(
      "谁在回复谁？",
      `<div class="tools">${select("view", ["回复网络", "用户邻接矩阵"])}${select("order", ["按活跃度", "按派别", "按连通分量"])}<button id="resetGraph">全部回复</button><span id="coverage"></span></div><div class="split"><div><h3>保守派历史发言占比 × 回复参与次数 · 拖框选择</h3><svg id="scatter" viewBox="0 0 560 135"></svg><div id="directions"></div><svg id="graph" viewBox="0 0 560 430"></svg></div><div><div id="profile"></div><div id="talk"></div></div></div>`,
    );
    const list = [...users.values()].sort((a, b) => b.n - a.n),
      color = (u) => colors[u.g] || "#888";
    const neighbors = new Map(list.map((u) => [u, new Set()]));
    edges.forEach(({ a, b }) => {
      neighbors.get(a).add(b);
      neighbors.get(b).add(a);
    });
    list.forEach((u, i) => {
      if (u.cluster != null) return;
      const component = new Set([u]);
      for (const v of component) {
        v.cluster = i;
        neighbors.get(v).forEach((n) => component.add(n));
      }
    });
    let subset = edges,
      focus = new Set(),
      chosen = null;
    const graph = $("graph"),
      scatter = $("scatter");
    const xy = (u) => [
      14 + 530 * u.share,
      111 - (100 * Math.log1p(u.n)) / Math.log1p(list[0].n),
    ];
    function chooseUser(u) {
      focus = new Set([u]);
      chosen = null;
      subset = edges.filter((e) => e.a === u || e.b === u);
      paint();
    }
    let talkLimit = 40;
    function paint(append = false) {
      if (append !== true) talkLimit = 40;
      const involved = new Set(subset.flatMap((e) => [e.a, e.b]));
      const prioritized = [...focus];
      for (const e of [...subset].sort((a, b) => b.a.n + b.b.n - a.a.n - a.b.n))
        prioritized.push(e.a, e.b);
      const show = [...new Set([...prioritized, ...list])].slice(0, 36);
      show.sort(
        (a, b) =>
          [b.n - a.n, a.g - b.g, a.cluster - b.cluster][$("order").value],
      );
      $("coverage").textContent =
        `图中 ${show.length} / ${users.size} 人 · 灰色为混合或历史不足 · 行回复列`;
      scatter.innerHTML =
        label(16, 132, "0%") +
        label(540, 132, "100%") +
        list
          .map((u, i) => {
            const [x, y] = xy(u);
            return `<circle data-user="${i}" cx="${x}" cy="${y}" r="${focus.has(u) ? 6 : 3}" fill="${color(u)}" stroke="${focus.has(u) ? "#111" : "none"}" opacity="${involved.has(u) ? 0.8 : 0.12}"><title>${u.id} · ${u.n} 次</title></circle>`;
          })
          .join("");
      $("directions").innerHTML = [0, 1, 2, 3]
        .map((i) => {
          const match = (e) => e.a.g === Math.floor(i / 2) && e.b.g === i % 2;
          return `<button data-dir="${i}" class="${count(subset, match) ? "lit" : ""}">${["自由", "保守"][Math.floor(i / 2)]}→${["自由", "保守"][i % 2]} ${count(subset, match)}/${count(edges, match)}</button>`;
        })
        .join("");
      all("[data-dir]").forEach(
        (b) =>
          (b.onclick = () => {
            focus.clear();
            chosen = null;
            subset = edges.filter(
              (e) =>
                e.a.g === Math.floor(b.dataset.dir / 2) &&
                e.b.g === b.dataset.dir % 2,
            );
            paint();
          }),
      );
      const pairs = groups(
        edges.filter((e) => show.includes(e.a) && show.includes(e.b)),
        (e) => show.indexOf(e.a) + "," + show.indexOf(e.b),
      );
      const pos = (i) => [
        280 + 226 * Math.cos((i * 6.283) / show.length),
        215 + 183 * Math.sin((i * 6.283) / show.length),
      ];
      function edgePath(i, j, c, width) {
        const [x, y] = pos(i),
          [u, v] = pos(j);
        const len = Math.hypot(u - x, v - y);
        const shift = 8 + Math.sqrt(show[j].n);
        const d =
          i === j
            ? `M${x - 4},${y - 5} c-32,-34 32,-34 10,0`
            : `M${x},${y} Q${(x + u) / 2 + (v - y) * 0.05},${(y + v) / 2 - (u - x) * 0.05} ${u - ((u - x) * shift) / len},${v - ((v - y) * shift) / len}`;
        return `<path d="${d}" fill="none" stroke="${c}" stroke-width="${width}" marker-end="url(#replyTip)"/>`;
      }
      const matrix = +$("view").value,
        step = 380 / (show.length || 1);
      let html = matrix
        ? show
            .map(
              (u, i) =>
                `<rect x="80" y="${26 + i * step}" width="380" height="${step}" fill="${color(u)}" opacity=".07"/>${label(74, 34 + i * step, u.id.slice(-4), "end")}<text transform="translate(${88 + i * step} 22) rotate(-65)">${u.id.slice(-4)}</text>`,
            )
            .join("")
        : "";
      for (const [key, batch] of pairs) {
        const [i, j] = key.split(",").map(Number),
          on = batch.some((e) => subset.includes(e)),
          c = on ? color(show[i]) : "#d7d7d7";
        html += `<g data-pair="${key}" data-link="${show[i].id}-${show[j].id}"><title>${show[i].id} → ${show[j].id} · ${batch.length} 次</title>${matrix ? `<rect x="${80 + j * step}" y="${26 + i * step}" width="${step}" height="${step}" fill="${c}" opacity="${Math.min(1, 0.4 + batch.length * 0.14)}"/>` : edgePath(i, j, c, on ? 1 + Math.sqrt(batch.length) : 1)}</g>`;
      }
      if (!matrix)
        html += show
          .map((u, i) => {
            const [x, y] = pos(i);
            return `<g data-user="${list.indexOf(u)}" opacity="${involved.has(u) ? 1 : 0.3}"><title>${u.id}</title><circle cx="${x}" cy="${y}" r="${5 + Math.sqrt(u.n)}" fill="${color(u)}" stroke="${focus.has(u) ? "#111" : "white"}" stroke-width="2"/>${label(x, y - 10, u.id.slice(-4))}</g>`;
          })
          .join("");
      const previous = new Map(
        all("#graph [data-user], #graph [data-link] rect").map((el) => [
          el.dataset.user || el.parentNode.dataset.link,
          el.getBoundingClientRect(),
        ]),
      );
      graph.innerHTML =
        '<defs><marker id="replyTip" markerUnits="userSpaceOnUse" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto"><path d="M0 0L8 4L0 8Z" fill="context-stroke"/></marker></defs>' +
        html +
        '<g id="cross" pointer-events="none"></g>';
      if (!matchMedia("(prefers-reduced-motion: reduce)").matches)
        all("#graph [data-user], #graph [data-link] rect").forEach((el) => {
          const old = previous.get(
              el.dataset.user || el.parentNode.dataset.link,
            ),
            rect = el.getBoundingClientRect(),
            scale = 560 / graph.clientWidth;
          if (old && (old.x !== rect.x || old.y !== rect.y))
            el.animate(
              [
                {
                  transform: `translate(${(old.x - rect.x) * scale}px,${(old.y - rect.y) * scale}px)`,
                },
                { transform: "none" },
              ],
              550,
            );
        });
      all("#graph [data-user]").forEach(
        (el) => (el.onclick = () => chooseUser(list[el.dataset.user])),
      );
      all("[data-pair]").forEach((el) => {
        const [i, j] = el.dataset.pair.split(",").map(Number);
        el.onclick = () => {
          focus = new Set([show[i], show[j]]);
          subset = pairs.get(el.dataset.pair);
          chosen = null;
          paint();
        };
        if (matrix) {
          el.onmouseenter = () => {
            $("cross").innerHTML =
              line(
                [
                  [80, 26 + (i + 0.5) * step],
                  [460, 26 + (i + 0.5) * step],
                ],
                "#1116",
                "",
                step,
              ) +
              line(
                [
                  [80 + (j + 0.5) * step, 26],
                  [80 + (j + 0.5) * step, 406],
                ],
                "#1116",
                "",
                step,
              );
          };
          el.onmouseleave = () => $("cross").replaceChildren();
        }
      });
      const a = subset.map((e) => e.x),
        s = series(a);
      $("profile").innerHTML = `<h3>${subset.length} 条回复 · VADER 负面 ${pct(
        count(a, (x) => x.v === 2),
        a.length,
      )}</h3>${rank(a, (x) => topics[x.t])
        .slice(0, 4)
        .map(([t, r]) => esc(t) + " " + r.length)
        .join("　")}<svg viewBox="0 0 480 95">${line(
        s.map((n, i) => [16 + i * 32, 70 - (60 * n) / Math.max(1, ...s)]),
        colors[0],
      )}${days.map((d, i) => label(16 + i * 32, 90, d)).join("")}</svg>`;
      const scroll = append === true ? $("talk").scrollTop : 0;
      $("talk").innerHTML = subset
        .slice(0, talkLimit)
        .map(
          ({ x, a, b, parent }, i) =>
            `<section data-talk="${i}" class="${chosen === x ? "lit" : ""}">${a.id} → ${b.id} · ${x.date}<blockquote>${esc(parent)}</blockquote>${esc(x.text)}<p><button>${esc(posts.get(x.id).title)}</button></p></section>`,
        )
        .join("");
      if (talkLimit < subset.length) {
        const more = document.createElement("button");
        more.textContent = `继续查看 · 已显示 ${talkLimit} / ${subset.length} 条`;
        more.onclick = () => {
          talkLimit += 40;
          paint(true);
        };
        $("talk").append(more);
      }
      $("talk").scrollTop = scroll;
      all("[data-talk]").forEach((el, i) => {
        const e = subset[i];
        el.onclick = () => {
          chosen = e.x;
          focus = new Set([e.a, e.b]);
          subset = [e];
          paint();
        };
        el.querySelector("button").onclick = (ev) => {
          ev.stopPropagation();
          thread(e.x.id, e.x.c);
        };
      });
    }
    let origin, user;
    scatter.onpointerdown = (e) => {
      origin = [e.clientX, e.clientY];
      user = list[e.target.dataset.user];
      scatter.setPointerCapture(e.pointerId);
    };
    let lastScatter = 0;
    scatter.onpointermove = (e) => {
      if (!origin) return;
      const [a, b] = origin;
      if (Math.hypot(e.clientX - a, e.clientY - b) < 4) return;
      const matrix = scatter.getScreenCTM();
      if (e.type === "pointermove" && performance.now() - lastScatter < 60) {
        const r = scatter.querySelector("rect");
        if (r) {
          const p = new DOMPoint(a, b).matrixTransform(matrix.inverse()),
            q = new DOMPoint(e.clientX, e.clientY).matrixTransform(
              matrix.inverse(),
            );
          r.setAttribute("x", Math.min(p.x, q.x));
          r.setAttribute("y", Math.min(p.y, q.y));
          r.setAttribute("width", Math.abs(p.x - q.x));
          r.setAttribute("height", Math.abs(p.y - q.y));
        }
        return;
      }
      lastScatter = performance.now();
      focus = new Set(
        list.filter((u) => {
          const p = new DOMPoint(...xy(u)).matrixTransform(matrix);
          return (
            (p.x - a) * (p.x - e.clientX) <= 0 &&
            (p.y - b) * (p.y - e.clientY) <= 0
          );
        }),
      );
      subset = edges.filter((e) => focus.has(e.a) || focus.has(e.b));
      chosen = null;
      paint();
      const inverse = scatter.getScreenCTM().inverse();
      const p = new DOMPoint(a, b).matrixTransform(inverse),
        q = new DOMPoint(e.clientX, e.clientY).matrixTransform(inverse);
      scatter.insertAdjacentHTML(
        "beforeend",
        `<rect x="${Math.min(p.x, q.x)}" y="${Math.min(p.y, q.y)}" width="${Math.abs(p.x - q.x)}" height="${Math.abs(p.y - q.y)}" stroke="#222" fill="#3267891a"/>`,
      );
    };
    scatter.onpointercancel = () => {
      origin = null;
      scatter.querySelector("rect")?.remove();
    };
    scatter.onpointerup = (e) => {
      if (!origin) return;
      scatter.onpointermove(e);
      if (user && Math.hypot(e.clientX - origin[0], e.clientY - origin[1]) < 4)
        chooseUser(user);
      origin = null;
      scatter.querySelector("rect")?.remove();
    };
    $("resetGraph").onclick = () => {
      focus.clear();
      chosen = null;
      subset = edges;
      paint();
    };
    $("view").onchange = $("order").onchange = paint;
    paint();
  };
  const startFlow = location.hash === "#flow";
  const storageKey = "review:states:1";
  function readShelf() {
    try {
      const items = JSON.parse(localStorage.getItem(storageKey));
      if (!Array.isArray(items)) return [];
      return items.filter(item => item &&
        typeof item.title === "string" && typeof item.query === "string" &&
        typeof item.filter === "string" && typeof item.key === "string" &&
        Array.isArray(item.values) && item.values.length === 6 &&
        Array.isArray(item.words) && item.words.every(word => Array.isArray(word) && word.length === 3)
      ).map(item => {
        if (item.version === 2) return item;
        // Older snapshots formatted the peak with its array index instead of relative day.
        const event = new URLSearchParams(item.query).get("explore");
        const year = Object.hasOwn(events, event) ? Number(events[event].day.slice(0, 4)) : null;
        const values = [...item.values];
        if (year && typeof values[5] === "string") {
          values[5] = values[5].replace(/\b(\d{2})-(\d{2})\b/g, (_, month, day) =>
            new Date(Date.UTC(year, Number(month) - 1, Number(day)) - 7 * 86400000).toISOString().slice(5, 10));
        }
        return { ...item, version: 2, values };
      });
    } catch {
      return [];
    }
  }
  function snapshot(weight = $("weight").value) {
    const q = new URLSearchParams(location.search);
    q.set("wmode", ["comment", "author", "thread"][weight]);
    const daily = days.map((d) => count(current, (x) => x.d === d)),
      peak = Math.max(...daily);
    const { list, den } = vocab(current, weight);
    return {
      version: 2,
      title:
        events[state.event].name +
        " · " +
        date(state.lo) +
        " 至 " +
        date(state.hi) +
        " · " +
        $("weight").options[weight].text +
        " · 排除 " +
        state.exclude.length +
        " 帖",
      filter: [
        $("side").selectedOptions[0].text,
        $("filters").textContent.replaceAll("×", ""),
        $("selection").textContent.split(" · 预览")[0],
      ].join("　"),
      query: q.toString(),
      values: [
        byPost.size,
        current.length,
        unique(current, "u").size,
        pct(
          count(current, (x) => x.v === 2),
          current.length,
        ),
        pct(
          count(current, (x) => x.v !== x.r),
          current.length,
        ),
        peak
          ? daily.flatMap((n, i) => (n === peak ? [date(days[i])] : [])).join(" / ") +
            " · " +
            peak +
            " 条"
          : "—",
      ],
      key: [
        $("unit").selectedOptions[0].text,
        $("sort").selectedOptions[0].text,
        "自由 / 保守分母 " + den.join(" / "),
      ].join(" · "),
      words: list
        .slice(0, 10)
        .map(({ word, nums }) => [
          word,
          pct(nums[0], den[0]),
          pct(nums[1], den[1]),
        ]),
    };
  }
  function compareStates(items) {
    open(
      "分析状态对照",
      '<p>两栏均统计各自筛选窗口的全部评论。选中帖子只做标记，使用「仅查看选中项」可限定统计范围。</p><div class="split" id="columns"></div>',
    );
    for (const [i, name] of ["A", "B"].entries()) {
      const col = document.createElement("div");
      col.innerHTML = `<div class="tools"><b>${name}</b>${select(
        "state" + name,
        items.map((v, j) => j + 1 + " · " + esc(v.title)),
      )}</div><article></article>`;
      $("columns").append(col);
      const pick = $("state" + name);
      pick.selectedIndex = i ? items.length - 1 : Math.max(0, items.length - 2);
      const display = () => {
        const v = items[pick.selectedIndex];
        col.lastChild.innerHTML = `<p>${esc(v.filter)}</p>${["有评论帖子", "评论", "参与人数", "负面 / 全部评论 · VADER", "模型分歧 / 全部评论", "单日峰值"].map((label, k) => `<div class="statline">${label}<b>${esc(v.values[k])}</b></div>`).join("")}<h3>${esc(v.key)}</h3>${v.words.map(([w, a, b], j) => `<div class="statline">${j + 1}　${esc(w)}<b>${a} / ${b}</b></div>`).join("") || "当前窗口无词项"}<p><a href="?${esc(v.query)}">恢复此状态 ↗</a></p>`;
      };
      pick.onchange = display;
      display();
    }
  }
  $("weights").onclick = () => {
    stop();
    save();
    compareStates([snapshot("0"), snapshot("1"), snapshot("2")]);
    $("stateA").selectedIndex = 0;
    $("stateA").onchange();
  };
  $("capture").onclick = () => {
    stop();
    save();
    const items = readShelf();
    items.push(snapshot());
    try {
      localStorage.setItem(storageKey, JSON.stringify(items));
      $("archive").textContent = "并排比较 · 已存 " + items.length;
    } catch {
      open("保存失败", "浏览器存储不可用或已满，请复制地址栏链接。");
    }
  };
  $("archive").onclick = () => {
    stop();
    save();
    const items = readShelf();
    if (!items.length)
      return open(
        "并排比较",
        "先保存一组状态，再改变日期、用词权重或排除热帖，打开此处与当前窗口对照。",
      );
    const now = snapshot();
    now.title = "当前 · " + now.title;
    if (items.length === 1 || items.at(-1).query !== now.query) items.push(now);
    compareStates(items);
  };
  if (readShelf().length)
    $("archive").textContent = "并排比较 · 已存 " + readShelf().length;
  root.classList.add("scrubbing");
  render();
  root.getBoundingClientRect();
  root.classList.remove("scrubbing");
  if (startFlow) $("flow").scrollIntoView({ block: "center" });
  let resizeFrame;
  window.addEventListener("resize", () => {
    cancelAnimationFrame(resizeFrame);
    resizeFrame = requestAnimationFrame(() => link(true, false));
  });
}
