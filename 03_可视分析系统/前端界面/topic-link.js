// Transient previews use the same comment and reply identities as the workbench.
function createTopicLink({
  stateOf,
  select,
  filterDays,
  lookup,
  selection,
  drawOverlay,
  phaseSkip,
}) {
  const strip = document.getElementById("linked-strip"),
    summary = document.getElementById("linked-summary");
  const days = document.getElementById("linked-days"),
    title = document.getElementById("linked-title");
  const only = document.getElementById("link-only"),
    clear = document.getElementById("link-clear");
  let rows = [],
    base = [],
    visible = [],
    targets = [],
    focus,
    drawFrame,
    previousPanel,
    previousPositions = new Map();
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  (window.STATIC_API ? window.STATIC_API.loadRaw() : fetch("./data.json").then(r => r.json()))
    .then((raw) => {
      rows = ReviewLink.samples(raw);
      if (stateOf()) refresh();
    })
    .catch(() => {
      title.textContent = "联动样本加载失败";
    });
  for (let i = -7; i <= 7; i++) {
    const b = document.createElement("button");
    b.innerHTML = "<i></i><i></i><span>" + (i > 0 ? "+" : "") + i + "</span>";
    b.dataset.offset = i;
    b.onclick = () => filterDays(i, i);
    days.append(b);
  }
  function values(a, key) {
    return new Set(a.map((x) => x[key]));
  }
  function activeSelection() {
    const s = stateOf();
    return selection()?.length ? selection() : s.inspect ? [s.inspect] : [];
  }
  const exclude = document.createElement("button");
  exclude.textContent = "排除选区";
  exclude.id = "link-exclude";
  only.after(exclude);
  exclude.onclick = () => select(activeSelection(), "exclude");
  only.onclick = () => select(activeSelection(), true);
  clear.onclick = () => select([], false);
  function render(batch, label, matched) {
    const s = stateOf(),
      ids = values(batch, "id"),
      topics = values(batch, "t"),
      domains = values(batch, "domain");
    const users = new Set(),
      dirs = new Set(),
      tokens = new Set(),
      emotions = new Set();
    const totals = Array.from({ length: 15 }, () => [0, 0]);
    let liberal = 0,
      negative = 0;
    for (const x of batch) {
      const g = Number(x.side === "Conservative");
      totals[x.d + 7][g]++;
      if (!g) liberal++;
      const mood = ReviewLink.moods[s.sm === "roberta" ? x.r : x.v];
      if (mood === "negative") negative++;
      emotions.add(x.side + ":" + mood);
      if (matched) {
        for (const w of x.words) tokens.add(w);
        for (const w of x.pairs) tokens.add(w);
        if (x.reply) {
          users.add(x.reply[7]);
          users.add(x.reply[8]);
          dirs.add(ReviewLink.groups(x.reply, s).join(">"));
        }
      }
    }
    drawOverlay(matched ? totals : null);
    const picks = activeSelection();
    title.textContent =
      (picks.length ? `已选 ${picks.length} 帖 · ` : "") + label;
    summary.textContent = `${ids.size} 帖 · ${batch.length} 条评论　自由 ${liberal} / 保守 ${batch.length - liberal}　负面 ${batch.length ? ((negative * 100) / batch.length).toFixed(1) + "%" : "—"}`;
    only.hidden = exclude.hidden = clear.hidden = !picks.length;
    document.body.dataset.linkMode = focus
      ? "preview"
      : picks.length
        ? "locked"
        : "idle";
    clear.title = "清除临时选区，保留已应用的筛选";
    only.title = "用选中帖子限定分析范围";
    if (!picks.length && !matched) title.textContent += "　·　Shift 点击多选";
    const max = Math.max(1, ...totals.flat());
    Array.from(days.children).forEach((b, i) => {
      b.classList.toggle("inside", i - 7 >= s.lo && i - 7 <= s.hi);
      b.title = `第 ${i - 7} 天 · 自由 ${totals[i][0]} / 保守 ${totals[i][1]} 条 · 点击查看当天`;
      totals[i].forEach(
        (n, j) =>
          (b.children[j].style.height =
            `${n ? Math.max(2, (n / max) * 20) : 0}px`),
      );
    });
    const pairs = new Set();
    if (matched)
      for (const x of batch)
        if (x.reply) {
          pairs.add(x.reply[7] + "," + x.reply[8]);
          pairs.add(x.reply[8] + "," + x.reply[7]);
        }
    for (const el of targets) {
      const v = el.dataset;
      let hit = false;
      if (matched) {
        if (v.postId)
          hit = ids.has(v.postId) || (!focus && picks.includes(v.postId));
        else if (v.uid) hit = users.has(v.uid);
        else if (v.relation) hit = pairs.has(v.relation);
        else if (v.dir) hit = dirs.has(v.dir);
        else if (v.keyword)
          hit = focus?.dataset.keyword
            ? v.keyword === focus.dataset.keyword
            : tokens.has(v.keyword);
        else if (v.sourceName)
          hit =
            domains.has(v.sourceName) ||
            v.sourceName === focus?.dataset.sourceName;
        else if (v.mood) hit = emotions.has(v.mood);
        else if (v.issue) hit = topics.has(+v.issue);
        else if (v.offset) hit = totals[+v.offset + 7].some(Boolean);
        if (el === focus) hit = true;
      }
      el.classList.toggle("co-hit", hit);
      el.classList.toggle("co-dim", matched && !hit);
    }
  }
  function restore() {
    focus = null;
    const set = new Set(activeSelection());
    render(
      set.size ? visible.filter((x) => set.has(x.id)) : visible,
      set.size ? "窗口内命中" : "主样本 · 当前窗口",
      !!set.size,
    );
  }
  function resolve(el) {
    const s = stateOf(),
      v = el.dataset;
    if (v.postId) return [visible.filter((x) => x.id === v.postId), "帖子"];
    if (v.issue) {
      const phase = el.closest(".phase-table");
      const skip = phaseSkip();
      const relevant = phase
        ? base.filter(
            (x) => x.d !== 0 && Math.abs(x.d) <= s.pwin && !skip.has(x.d),
          )
        : visible;
      return [
        relevant.filter((x) => x.t === +v.issue),
        lookup(+v.issue) +
          (phase
            ? " · 前后各 " +
              (s.pwin - [...skip].filter((d) => d > 0 && d <= s.pwin).length) +
              " 天"
            : ""),
      ];
    }
    if (v.keyword) {
      const source =
        s.token && s.token !== v.keyword
          ? ReviewLink.filtered(rows, { ...s, token: "" }).filter(
              (x) => x.d >= s.lo && x.d <= s.hi,
            )
          : visible;
      return [
        source.filter(
          (x) => x.words.includes(v.keyword) || x.pairs.includes(v.keyword),
        ),
        v.keyword,
      ];
    }
    if (v.sourceName)
      return [
        visible.filter((x) => x.domain === v.sourceName),
        v.sourceName + " · " + el.dataset.shares + " 篇分享",
      ];
    if (v.mood)
      return [
        visible.filter(
          (x) =>
            x.side + ":" + ReviewLink.moods[s.sm === "roberta" ? x.r : x.v] ===
            v.mood,
        ),
        "情绪",
      ];
    if (v.uid)
      return [
        visible.filter((x) => {
          if (!x.reply || ![x.reply[7], x.reply[8]].includes(v.uid))
            return false;
          if (!el.classList.contains("net-node")) return true;
          const [a, b] = ReviewLink.groups(x.reply, s);
          return (
            a &&
            b &&
            (s.direction ? a !== b || s.direction === a + ">" + b : a !== b)
          );
        }),
        v.uid,
      ];
    if (v.dir)
      return [
        visible.filter(
          (x) => x.reply && ReviewLink.groups(x.reply, s).join(">") === v.dir,
        ),
        "回复方向",
      ];
    if (v.relation)
      return [
        visible.filter(
          (x) =>
            x.reply &&
            v.relation
              .split(",")
              .every((u) => x.reply[7] === u || x.reply[8] === u),
        ),
        "对话",
      ];
    if (v.offset)
      return [base.filter((x) => x.d === +v.offset), "第 " + v.offset + " 天"];
    return [visible, "当前窗口"];
  }
  function hover(el) {
    cancelAnimationFrame(drawFrame);
    drawFrame = requestAnimationFrame(() => {
      if (!el || !el.isConnected) return restore();
      focus = el;
      const [batch, label] = resolve(el);
      render(batch, "预览 · " + label, true);
    });
  }
  const selector =
    ".page :is([data-post-id],[data-issue],[data-keyword],[data-source-name],[data-mood],[data-uid],[data-dir],[data-relation],[data-offset])";
  document.addEventListener("focusin", (e) => {
    if (e.target.matches(".map-dot")) hover(e.target);
  });
  document.addEventListener("focusout", (e) => {
    if (e.target.matches(".map-dot")) hover(null);
  });
  document.addEventListener("pointerover", (e) => {
    const el = e.target.closest(selector);
    if (el && !el.contains(e.relatedTarget)) hover(el);
  });
  document.addEventListener("pointerout", (e) => {
    const el = e.target.closest(selector);
    if (el && !el.contains(e.relatedTarget)) hover(null);
  });
  document.addEventListener(
    "click",
    (e) => {
      const el = e.target.closest(selector);
      if (!el || !e.shiftKey || !stateOf() || !rows.length) return;
      e.preventDefault();
      e.stopPropagation();
      const set = new Set(selection() || []),
        ids = values(resolve(el)[0], "id");
      for (const id of ids)
        if (set.has(id)) set.delete(id);
        else set.add(id);
      select([...set], false);
    },
    true,
  );
  function refresh() {
    const s = stateOf();
    if (!s || !rows.length) return;
    cancelAnimationFrame(drawFrame);
    base = ReviewLink.filtered(rows, s);
    visible = base.filter((x) => x.d >= s.lo && x.d <= s.hi);
    targets = [...document.querySelectorAll(selector)].filter(
      (el) => !el.closest("[hidden]"),
    );
    const panel = document.getElementById(s.panel + "-panel");
    if (!reduced.matches && previousPanel && previousPanel !== panel) {
      panel.getAnimations().forEach((a) => a.cancel());
      panel.animate(
        [
          { opacity: 0.62, transform: "translateY(7px)" },
          { opacity: 1, transform: "none" },
        ],
        { duration: 235, easing: "ease-out" },
      );
    }
    previousPanel = panel;
    const next = new Map();
    // Animate quantitative marks from the previous value of the same item.
    const marks = document.querySelectorAll(
      ".ledger-row .ledger-bar i,.topic-row .fill,.phase-table .delta-track i,.domain-fill,.word-row .word-dot:not(.old),.word-connector,.map-dot,.net-node",
    );
    for (const el of marks) {
      if (el.closest("[hidden]")) continue;
      const owner = el.closest(selector);
      if (!owner) continue;
      const key = JSON.stringify([
        s.panel,
        owner.dataset,
        owner.classList.contains("liberal"),
        el
          .getAttribute("class")
          .replace(/co-hit|co-dim/g, "")
          .trim(),
        el.closest(".topic-bar-cell")?.className,
        el.closest(".phase-side")?.querySelector("h3")?.innerText,
      ]);
      const props = {};
      for (const prop of ["left", "width"])
        if (el.style[prop]) props[prop] = el.style[prop];
      if (el.matches(".map-dot")) {
        props.fill = el.getAttribute("fill");
        props.r = el.getAttribute("r") + "px";
      }
      const old = previousPositions.get(key);
      next.set(key, props);
      if (
        !reduced.matches &&
        old &&
        JSON.stringify(old) !== JSON.stringify(props)
      )
        el.animate([old, props], {
          duration: 340,
          easing: "cubic-bezier(.2,.65,.25,1)",
        });
    }
    for (const el of targets) {
      if (
        !el.matches(
          ".ledger-row,.word-row,.topic-row,.phase-table tr,.domain-row,.emotion-segment,.matrix-cell,.map-dot,.net-node",
        )
      )
        continue;
      const key =
        s.panel +
        ":" +
        (el.classList[0] || el.tagName) +
        ":" +
        JSON.stringify(el.dataset) +
        ":" +
        el.closest(".phase-side,.domain-col")?.querySelector("h3")?.textContent;
      if (el instanceof SVGElement) continue;
      const rect = el.getBoundingClientRect(),
        old = previousPositions.get(key);
      // Viewport coordinates include page scrolling, which isn't a change in rank.
      const top = rect.top + window.scrollY;
      next.set(key, { top, width: rect.width });
      if (!old || reduced.matches || rect.width === 0) continue;
      const delta = old.top - top;
      if (Math.abs(delta) > 1 && Math.abs(delta) < 400)
        el.animate(
          [{ transform: `translateY(${delta}px)` }, { transform: "none" }],
          { duration: 390, easing: "cubic-bezier(.2,.65,.25,1)" },
        );
      if (el.matches(".emotion-segment") && old.width !== rect.width)
        el.animate(
          [
            { transform: `scaleX(${old.width / rect.width})` },
            { transform: "none" },
          ],
          300,
        );
    }
    previousPositions = next;
    restore();
  }
  function range(lo, hi, side) {
    cancelAnimationFrame(drawFrame);
    drawFrame = requestAnimationFrame(() =>
      render(
        base.filter(
          (x) => x.d >= lo && x.d <= hi && (!side || x.side === side),
        ),
        `预览 · ${lo} 至 ${hi} 天`,
        true,
      ),
    );
  }
  function brush(ids) {
    const set = new Set(ids);
    render(
      visible.filter((x) => set.has(x.id)),
      "框选预览",
      true,
    );
  }
  return { refresh, range, brush, restore: () => hover(null) };
}
