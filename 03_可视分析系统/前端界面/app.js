const BLUE = "#2f5275", RED = "#9e3834", ACCENT = "#9a1b22", INK = "#111110", MUTED = "#6e6d68";
const SHIFT_UP = "#2d6a5f", SHIFT_DOWN = "#9a6b2f";
const SIDES = ["Liberal", "Conservative"];
const SIDE_CN = { Liberal: "自由派", Conservative: "保守派" };
const COL = { Liberal: BLUE, Conservative: RED };
const FAINT = { Liberal: "#d4dde6", Conservative: "#e7d5d3" };
const SANS = '"Franklin Gothic Book", "PingFang SC", "Hiragino Sans GB", "Noto Sans SC", "Microsoft YaHei", sans-serif';
const DEFAULT = {
  event: "election", lo: 0, hi: 0, metric: "comments", topic: -1,
  side: "Conservative", exclude: "", inspect: "", same: false, panel: "overview",
  token: "", sentiment: "", direction: "", author: "", target: "", user: "",
  location: "", domain: "", threshold: 0.8, emotion_scope: "all", sym: false, mode: "words"
};
const METRICS = { comments: "评论数", weighted: "加权估算评论", shares: "新闻分享帖", authors: "发言人数" };
const EMOTION_CN = { negative: "负面", neutral: "中性", positive: "正面" };
const EMOTION_KEYS = ["negative", "neutral", "positive"];
const FACET_KEYS = ["token", "sentiment", "direction", "author", "target", "user", "location", "domain"];
const CLEAR_FACETS = { token: "", sentiment: "", direction: "", author: "", target: "", user: "", location: "", domain: "" };
const TOPIC_COLORS = {
  0: "#9a9891",
  1: "#6b5b7b",
  2: "#3c546a",
  3: "#8c4a32",
  4: "#9e3834",
  5: "#4c6a6b",
  6: "#2d6a5f",
  7: "#7c6848",
  8: "#2f5275",
  9: "#9a6b2f",
  10: "#545863",
};
const TOPIC_SHORT = {
  1: "社会文化", 2: "国会弹劾", 3: "警务抗议", 4: "选举计票", 5: "对外安全",
  6: "新冠卫生", 7: "法院司法", 8: "竞选交接", 9: "经济财政", 10: "科技治理",
};
const FINDINGS = {
  spike: { event: "election", lo: 0, hi: 0, topic: -1, side: "Conservative", panel: "overview", metric: "comments", exclude: "", inspect: "", ...CLEAR_FACETS, sym: false },
  agenda: { event: "capitol", lo: -7, hi: 7, topic: -1, side: "Conservative", panel: "phase", metric: "shares", exclude: "", inspect: "", ...CLEAR_FACETS, sym: false },
  term: { event: "capitol", lo: -7, hi: 7, topic: 2, side: "Conservative", panel: "words", metric: "comments", exclude: "", inspect: "", ...CLEAR_FACETS, token: "term", mode: "words" },
  dyad: { event: "election", lo: -7, hi: 7, topic: -1, side: "Conservative", panel: "replies", metric: "comments", exclude: "", inspect: "", ...CLEAR_FACETS },
  echo: { event: "election", lo: -7, hi: 7, topic: -1, side: "Conservative", panel: "model", metric: "shares", exclude: "", inspect: "", ...CLEAR_FACETS, sym: false }
};

const byId = id => document.getElementById(id);
const fmt = n => Number(n).toLocaleString("en-US");
const hasFacets = () => FACET_KEYS.some(k => state[k]);
const excludedIds = () => (state.exclude ? state.exclude.split(",").filter(Boolean) : []);

let meta, data, state = { ...DEFAULT }, undoStack = [], request, serial = 0, loading = false;
let drag = null, detailPost = null, keyAnchor = null, keyCursor = null;
let hoverTimeline = null, activePairIdx = 0;
let topicColorMode = "side", mapBrushIds = null, mapDrag = null;

function vaderTooltip() {
  const audit = meta?.sentiment_audit;
  if (!audit) return "VADER 英文情感词典自动判定（反讽或反话可能存在误差）";
  const allPct = (audit.exact_agreement_rate * 100).toFixed(1);
  const posPct = audit.by_vader_class?.positive?.precision != null
    ? (audit.by_vader_class.positive.precision * 100).toFixed(1) : "—";
  const negPct = audit.by_vader_class?.negative?.precision != null
    ? (audit.by_vader_class.negative.precision * 100).toFixed(1) : "—";
  return `VADER 英文情感词典自动判定\n120 条分层复核总一致率 ${allPct}%（负面精确率 ${negPct}%、正面精确率 ${posPct}%），反讽与制度陈述易误判`;
}

function readState() {
  const q = new URLSearchParams(location.search);
  const s = { ...DEFAULT };
  if (q.has("event") && meta.events[q.get("event")]) s.event = q.get("event");
  if (q.has("metric") && METRICS[q.get("metric")]) s.metric = q.get("metric");
  if (SIDES.includes(q.get("side"))) s.side = q.get("side");
  if (["overview", "phase", "words", "replies", "model"].includes(q.get("panel"))) s.panel = q.get("panel");
  if (q.get("token") && /^[\w' -]{1,80}$/.test(q.get("token"))) s.token = q.get("token").toLowerCase();
  if (EMOTION_KEYS.includes(q.get("sentiment"))) s.sentiment = q.get("sentiment");
  if (["cross", ...SIDES.flatMap(a => SIDES.map(b => a + ">" + b))].includes(q.get("direction"))) s.direction = q.get("direction");
  for (const k of ["author", "target", "user"]) if (/^U-[a-f0-9]+$/.test(q.get(k) || "")) s[k] = q.get(k);
  if (SIDES.includes(q.get("location"))) s.location = q.get("location");
  if (q.get("domain") && /^[a-z0-9.-]{1,80}$/.test(q.get("domain"))) s.domain = q.get("domain");
  if ([0.7, 0.8, 0.9].includes(Number(q.get("threshold")))) s.threshold = Number(q.get("threshold"));
  if (q.get("emotion_scope") === "word") s.emotion_scope = "word";
  for (const k of ["lo", "hi", "topic"]) {
    if (q.has(k) && /^-?\d+$/.test(q.get(k))) s[k] = Number(q.get(k));
  }
  if (s.lo < -7 || s.hi > 7 || s.lo > s.hi) s.lo = s.hi = 0;
  if (s.topic !== -1 && !(s.topic in meta.topics)) s.topic = -1;
  if (/^T-[a-f0-9]+(?:,T-[a-f0-9]+)*$/.test(q.get("exclude") || "")) s.exclude = q.get("exclude");
  if (/^T-[a-f0-9]+$/.test(q.get("inspect") || "")) s.inspect = q.get("inspect");
  s.same = q.get("same") === "1";
  s.sym = q.get("sym") === "1";
  if (q.get("mode") === "phrases" || q.get("mode") === "words") s.mode = q.get("mode");
  else if (s.token && s.token.includes(" ")) s.mode = "phrases";
  return s;
}

function saveURL() {
  const q = new URLSearchParams();
  for (const [key, value] of Object.entries(state)) {
    if (value !== DEFAULT[key]) {
      if (key === "same" || key === "sym") q.set(key, "1");
      else q.set(key, String(value));
    }
  }
  try {
    history.replaceState(null, "", location.pathname + (q.size ? "?" + q : ""));
  } catch {}
}

function commit(change, options = {}) {
  const next = { ...state, ...change };
  if ("event" in change && change.event !== state.event && !("sym" in change)) {
    next.sym = false;
  }
  if ("token" in change && change.token && !("mode" in change)) {
    next.mode = change.token.includes(" ") ? "phrases" : "words";
  }
  if (JSON.stringify(next) === JSON.stringify(state)) return;
  if (!options.skipUndo) undoStack.push({ ...state });
  if (!options.keyboard) keyAnchor = keyCursor = null;
  if ("event" in change && change.event !== state.event) {
    activePairIdx = 0;
    mapBrushIds = null;
  }
  if ("direction" in change || "author" in change || "target" in change || "user" in change || "location" in change || "topic" in change) {
    activePairIdx = 0;
  }
  // Client-only UI flags (same / panel / sym / mode) do not require re-fetching identical API data.
  const serverKeys = Object.keys(state).filter(k => !["same", "panel", "sym", "mode"].includes(k));
  const needsFetch = !data || serverKeys.some(k => next[k] !== state[k]);
  state = next;
  if (needsFetch) {
    refresh();
  } else {
    saveURL();
    render();
  }
}

async function apiGet(path, options) {
  if (window.STATIC_API) return window.STATIC_API.get(path, options);
  return fetch(path, options);
}

async function refresh(recover = true) {
  const token = ++serial;
  request?.abort();
  request = new AbortController();
  loading = true;
  byId("toggle").disabled = true;
  byId("copy-link").disabled = true;
  byId("status").textContent = "正在更新数据…";
  const q = new URLSearchParams(Object.entries(state).filter(([k]) => !["same", "panel", "sym", "mode"].includes(k)));
  try {
    const response = await apiGet("/api/view?" + q, { signal: request.signal });
    if (!response.ok) {
      if (response.status === 400 && recover && (state.inspect || state.exclude || state.author || state.target || state.user)) {
        Object.assign(state, { inspect: "", exclude: "", author: "", target: "", user: "" });
        return refresh(false);
      }
      throw Error("查询失败 (" + response.status + ")");
    }
    const result = await response.json();
    if (token !== serial) return;
    data = result;
    state = { ...result.state, same: state.same, panel: state.panel, sym: state.sym, mode: state.mode };
    loading = false;
    byId("copy-link").disabled = false;
    saveURL();
    render();
  } catch (error) {
    if (error.name === "AbortError" || token !== serial) return;
    loading = false;
    byId("copy-link").disabled = false;
    byId("status").textContent = "数据加载失败，请重置重试";
    byId("reset").disabled = false;
    console.error(error);
  }
}

function dayLabel(iso, year = false) {
  const [y, m, d] = iso.split("-").map(Number);
  return (year ? y + " 年 " : "") + m + " 月 " + d + " 日";
}
function rangeLabel() {
  const first = data.dates[state.lo + 7], last = data.dates[state.hi + 7];
  return first === last ? dayLabel(first) : dayLabel(first) + " — " + dayLabel(last);
}
function topicName(id) { return meta.topics[id] || "未归类"; }
function text(id, value) { byId(id).textContent = value; }
function element(tag, cls, value) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (value !== undefined) e.textContent = value;
  return e;
}
function pct(n, d) { return d ? (100 * n / d).toFixed(1) + "%" : "—"; }
function rate(n) { return n === null ? "—" : Number(n).toFixed(1); }
function sideFull(side) { return SIDE_CN[side] + " r/" + side; }
function directionName(d) {
  if (d === "cross") return "只看跨派回复";
  if (!d) return "全部方向";
  const [a, b] = d.split(">");
  return SIDE_CN[a] + " → " + SIDE_CN[b];
}
function facetCommit(change) {
  const metric = state.metric === "weighted" ? "weighted" : "comments";
  commit({ ...change, metric, inspect: "" });
}

/* Safe Reddit text formatter: renders __emphasis__ / **bold** cleanly without innerHTML */
function appendFormattedText(container, rawText, highlightWord = "") {
  const cleaned = String(rawText || "")
    .replace(/&amp;/g, "&")
    .replace(/&gt;/g, ">")
    .replace(/&lt;/g, "<")
    .replace(/&quot;/g, '"');
  const mdRegex = /(\*\*[^*]+\*\*|__[^_]+__)/g;
  const parts = cleaned.split(mdRegex);
  const hl = highlightWord ? highlightWord.toLowerCase() : "";

  function appendWithHighlight(parent, str) {
    if (!hl) { parent.append(str); return; }
    const lower = str.toLowerCase();
    let pos = 0, idx;
    while ((idx = lower.indexOf(hl, pos)) !== -1) {
      if (idx > pos) parent.append(str.slice(pos, idx));
      parent.append(element("mark", "", str.slice(idx, idx + hl.length)));
      pos = idx + hl.length;
    }
    if (pos < str.length) parent.append(str.slice(pos));
  }

  for (const part of parts) {
    if (!part) continue;
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      const strong = element("strong", "");
      appendWithHighlight(strong, part.slice(2, -2));
      container.append(strong);
    } else if (part.startsWith("__") && part.endsWith("__") && part.length > 4) {
      const em = element("em", "");
      appendWithHighlight(em, part.slice(2, -2));
      container.append(em);
    } else {
      appendWithHighlight(container, part);
    }
  }
}

/* ─── EDITORIAL CANVAS TIMELINE ─── */
function canvasContext(canvas) {
  const rect = canvas.getBoundingClientRect();
  const width = Math.max(300, rect.width);
  const height = Math.max(170, rect.height);
  const ratio = window.devicePixelRatio || 1;
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  const ctx = canvas.getContext("2d");
  ctx.scale(ratio, ratio);
  return { ctx, width, height };
}
function label(ctx, val, x, y, color = MUTED, size = 12, align = "left", bold = false) {
  ctx.fillStyle = color;
  ctx.font = (bold ? "700 " : "400 ") + size + "px " + SANS;
  ctx.textAlign = align;
  ctx.textBaseline = "alphabetic";
  ctx.fillText(val, x, y);
}
function line(ctx, x1, y1, x2, y2, color, dash = [], lw = 1) {
  ctx.beginPath();
  ctx.lineWidth = lw;
  ctx.strokeStyle = color;
  ctx.setLineDash(dash);
  ctx.moveTo(Math.round(x1) + 0.5, Math.round(y1) + 0.5);
  ctx.lineTo(Math.round(x2) + 0.5, Math.round(y2) + 0.5);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.lineWidth = 1;
}
function outline(ctx, x, y, w, h, color, dash = [3, 2]) {
  ctx.strokeStyle = color;
  ctx.setLineDash(dash);
  ctx.strokeRect(Math.round(x) + 0.5, Math.round(y) + 0.5, Math.max(1, Math.round(w)), Math.max(1, Math.round(h)));
  ctx.setLineDash([]);
}
function axisMax(values) {
  const nums = values.filter(v => v !== null);
  const max = Math.max(1, ...nums);
  const pow = 10 ** Math.floor(Math.log10(max));
  return Math.ceil(max / (pow / 2)) * (pow / 2);
}
function timelineGeometry(width, height) {
  const compact = height < 230;
  const left = 50, right = 10, topPad = compact ? 18 : 24, bottomPad = compact ? 20 : 28;
  const step = (width - left - right) / 15;
  return { left, right, topPad, bottomPad, step, compact, rowHeight: (height - topPad - bottomPad) / 2, x: i => left + step * (i + 0.5) };
}

function drawHatchedRect(ctx, x, y, w, h, strokeColor, alpha = 0.24) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  ctx.strokeStyle = strokeColor;
  ctx.globalAlpha = alpha;
  ctx.lineWidth = 1;
  const step = 5;
  for (let d = -h; d < w + h; d += step) {
    ctx.beginPath();
    ctx.moveTo(x + d, y);
    ctx.lineTo(x + d - h, y + h);
    ctx.stroke();
  }
  ctx.restore();
}

function drawTimeline() {
  if (!data) return;
  const canvas = byId("timeline-chart");
  if (!canvas.offsetWidth) return;
  const { ctx, width, height } = canvasContext(canvas);
  const { left, right, topPad, bottomPad, step, compact, rowHeight, x } = timelineGeometry(width, height);
  const { base, before, context, current, contribution } = data.timeline;
  const lo = (drag ? Math.min(drag.start, drag.end) : state.lo) + 7;
  const hi = (drag ? Math.max(drag.start, drag.end) : state.hi) + 7;
  const barWidth = Math.min(compact ? 30 : 25, Math.max(8, step * (compact ? 0.44 : 0.56)));
  const all = lo === 0 && hi === 14;
  const plotBottom = height - bottomPad;

  // In Before/After phase panel, tint pre/post halves and hatch symmetrically excluded days.
  const isPhase = state.panel === "phase";
  const missingDays = data.missing_days || [];
  const symSkip = (isPhase && state.sym && data.phase_symmetric)
    ? new Set(missingDays.filter(d => d !== 0).flatMap(d => [d, -d]))
    : new Set();

  if (isPhase) {
    const preW = x(6) + step * 0.5 - left;
    const postX = x(8) - step * 0.5;
    const postW = (width - right) - postX;
    ctx.fillStyle = "rgba(154, 107, 47, 0.032)";
    ctx.fillRect(left, topPad, preW, plotBottom - topPad);
    ctx.fillStyle = "rgba(45, 106, 95, 0.042)";
    ctx.fillRect(postX, topPad, postW, plotBottom - topPad);

    symSkip.forEach(d => {
      const idx = d + 7;
      const sx = x(idx) - step * 0.44;
      const sw = step * 0.88;
      drawHatchedRect(ctx, sx, topPad, sw, plotBottom - topPad, "#9a6b2f", 0.25);
      outline(ctx, sx, topPad, sw, plotBottom - topPad, "#9a6b2f", [3, 2]);
      label(ctx, "已剔除", x(idx), topPad + 11, SHIFT_DOWN, 9.5, "center", true);
    });
  }

  // Subtle hover guide
  if (hoverTimeline && !drag) {
    const hx = x(hoverTimeline.day + 7) - step * 0.45;
    ctx.fillStyle = "rgba(17, 17, 16, 0.022)";
    ctx.fillRect(hx, topPad, step * 0.9, plotBottom - topPad);
  }

  // Selected day/range whisper editorial band
  if (!all && !isPhase) {
    const sx = x(lo) - step * 0.44;
    const sw = x(hi) - x(lo) + step * 0.88;
    ctx.fillStyle = "rgba(17, 17, 16, 0.036)";
    ctx.fillRect(sx, topPad, sw, plotBottom - topPad);
    outline(ctx, sx, topPad, sw, plotBottom - topPad, "#c4c1b9", []);
  }

  // Event-Day Milestone Hairline + Typographic Callout
  const eventX = x(7);
  line(ctx, eventX, topPad - 3, eventX, plotBottom, "rgba(17, 17, 16, 0.34)", [2, 3], 1);
  ctx.save();
  ctx.translate(eventX, topPad - 4);
  ctx.rotate(Math.PI / 4);
  ctx.fillStyle = ACCENT;
  ctx.fillRect(-2.5, -2.5, 5, 5);
  ctx.restore();
  const flagLabel = state.event === "election" ? "11/3 大选投票日" : "1/6 国会事件日";
  label(ctx, flagLabel, eventX, compact ? 10 : 11, INK, compact ? 10.5 : 11, "center", true);

  const common = axisMax(SIDES.flatMap(c => base[c]));
  SIDES.forEach((side, row) => {
    const color = COL[side];
    const rowTop = topPad + rowHeight * row;
    const plotTop = rowTop + (compact ? 20 : 26);
    const baseline = rowTop + rowHeight - (compact ? 6 : 9);
    const max = state.same ? common : axisMax(base[side]);
    const y = v => baseline - (baseline - plotTop) * (v / max);

    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(5.5, rowTop + (compact ? 9 : 12), 3.2, 0, Math.PI * 2);
    ctx.fill();
    label(ctx, SIDE_CN[side] + " r/" + side, 13, rowTop + (compact ? 12.5 : 16), INK, compact ? 11 : 12, "left", true);

    const ticks = compact ? [max, 0] : [max, max / 2, 0];
    ticks.forEach(t => {
      line(ctx, left, y(t), width - right, y(t), t === 0 ? "#8d8b84" : "#eceae4");
      label(ctx, Number.isInteger(t) ? fmt(t) : t.toFixed(1), left - 7, y(t) + 3.5, MUTED, compact ? 10 : 11, "right");
    });

    const maxCur = Math.max(...current[side].filter(v => v !== null));
    const peakIdx = current[side].indexOf(maxCur);

    current[side].forEach((n, i) => {
      const bx = x(i) - barWidth / 2;
      const isSymSkipped = symSkip.has(i - 7);
      if (n === null) {
        label(ctx, "无记录", x(i), baseline - 4, "#9a9891", 9.5, "center");
        return;
      }
      if (state.topic !== -1 && base[side][i] !== null && base[side][i] > before[side][i]) {
        outline(ctx, bx, y(base[side][i]), barWidth, baseline - y(base[side][i]), "#dcdad3", []);
      }
      if (before[side][i] !== context[side][i]) {
        const gy = y(before[side][i]);
        const gh = baseline - gy;
        drawHatchedRect(ctx, bx, gy, barWidth, gh, color);
        outline(ctx, bx, gy, barWidth, gh, color, [3, 2]);
      }
      if (hasFacets() && context[side][i] > n) {
        ctx.fillStyle = FAINT[side];
        ctx.fillRect(Math.round(bx), y(context[side][i]), Math.round(barWidth), baseline - y(context[side][i]));
      }
      if (n > 0) {
        const bh = Math.max(2, baseline - y(n));
        const activeBar = isPhase ? (!isSymSkipped && i !== 7) : (hasFacets() || (i >= lo && i <= hi));
        ctx.fillStyle = activeBar ? color : FAINT[side];
        ctx.fillRect(Math.round(bx), baseline - bh, Math.round(barWidth), bh);
      }
      if (contribution?.[side][i] > 0) {
        const bh = Math.max(2, baseline - y(contribution[side][i]));
        ctx.fillStyle = INK;
        ctx.fillRect(x(i) - barWidth * 0.15, baseline - bh, barWidth * 0.3, bh);
      }

      const isSelectedSingle = !isPhase && lo === hi && i === lo;
      const isPeak = n > 0 && i === peakIdx && !isSymSkipped;
      const isZeroEnd = !compact && i === 14 && n === 0 && !hasFacets();
      if (isSelectedSingle || isPeak || isZeroEnd) {
        const lblSize = compact ? 10 : (isSelectedSingle ? 13.5 : 11);
        const lblY = Math.max(rowTop + (compact ? 11 : 12), y(n) - (compact ? 3 : 6));
        label(ctx, fmt(n), x(i), lblY, isSelectedSingle ? INK : MUTED, lblSize, "center", isSelectedSingle || isPeak);
        if (isSelectedSingle && before[side][i] !== context[side][i]) {
          label(ctx, "原 " + fmt(before[side][i]), x(i), y(before[side][i]) - 5, MUTED, 10.5, "center");
        }
      }
    });
  });

  data.dates.forEach((iso, i) => {
    const [, m, d] = iso.split("-").map(Number);
    const showMonth = i === 0 || i === 7 || i === 14 || d === 1;
    const emphasized = i === 7 || (!all && !isPhase && i >= lo && i <= hi);
    label(ctx, showMonth ? m + "/" + d : String(d), x(i), height - (compact ? 6 : 9), emphasized ? INK : MUTED, compact ? 10.5 : 11.5, "center", emphasized);
  });
}

/* ─── DYNAMIC CONCENTRATION STRIP + REAL-HEADLINE THREAD LEDGER ─── */
function renderConcentration() {
  const counts = data.counts[state.side];
  const selected = data.selected;
  const exList = data.excluded_list || (data.excluded ? [data.excluded] : []);
  const rmHereList = data.removed_here_list || (data.removed_here ? [data.removed_here] : []);
  const rmHereTotal = rmHereList.reduce((s, g) => s + g.count, 0);
  detailPost = selected || exList[exList.length - 1] || null;

  document.querySelectorAll(".side-btn").forEach(b => {
    const on = b.dataset.side === state.side;
    b.classList.toggle("active", on);
    b.setAttribute("aria-pressed", String(on));
  });

  text("comment-total", fmt(counts.comments));
  text("thread-total", fmt(counts.threads));
  text("author-total", fmt(counts.authors));

  const denominator = rmHereList.length ? data.before_total : counts.comments;
  const deltaPill = byId("removed-delta");
  if (rmHereList.length && denominator > 0 && rmHereTotal > 0) {
    deltaPill.textContent = "已扣除 " + rmHereList.length + " 帖（−" + (100 * rmHereTotal / denominator).toFixed(1) + "%）";
    deltaPill.hidden = false;
  } else {
    deltaPill.hidden = true;
  }

  const strip = byId("groups-strip");
  const groups = data.groups;
  const segs = [];
  const totalForStrip = rmHereList.length ? data.before_total : counts.comments;
  const sideCls = state.side.toLowerCase();

  if (totalForStrip <= 0) {
    strip.replaceChildren(element("span", "strip-empty", "当前范围暂无评论"));
  } else {
    if (rmHereTotal > 0) {
      const rm = element("button", "strip-seg removed-seg " + sideCls);
      rm.type = "button";
      rm.style.flexGrow = String(rmHereTotal);
      rm.addEventListener("pointermove", e => tooltip(e, "已移掉 " + rmHereList.length + " 篇热帖 · 原共 " + fmt(rmHereTotal) + " 条评论（占 " + pct(rmHereTotal, totalForStrip) + "）\n点击恢复全部已移掉帖子"));
      rm.addEventListener("pointerleave", hideTip);
      rm.onclick = () => { hideTip(); commit({ exclude: "", inspect: "" }); };
      segs.push(rm);
    }

    const topN = groups.slice(0, 4);
    const topSum = topN.reduce((s, g) => s + g.count, 0);
    const restCount = Math.max(0, counts.comments - topSum);

    topN.forEach((g, idx) => {
      const isFocus = g.id === selected?.id;
      const cls = isFocus ? "primary " + sideCls : "secondary-" + Math.min(3, idx + 1);
      const seg = element("button", "strip-seg " + cls + (g.id === state.inspect ? " selected-seg" : ""));
      seg.type = "button";
      seg.style.flexGrow = String(g.count);
      const tipTitle = g.translation ? g.translation + "\n" + g.title : g.title;
      seg.addEventListener("pointermove", e => tooltip(e, fmt(g.count) + " 条评论（占 " + pct(g.count, totalForStrip) + "）\n" + tipTitle));
      seg.addEventListener("pointerleave", hideTip);
      seg.onclick = () => { hideTip(); commit({ inspect: state.inspect === g.id ? "" : g.id }); };
      segs.push(seg);
    });

    if (restCount > 0) {
      const rest = element("button", "strip-seg rest");
      rest.type = "button";
      rest.style.flexGrow = String(restCount);
      rest.addEventListener("pointermove", e => tooltip(e, "其余 " + (groups.length - topN.length) + " 篇帖 · 共 " + fmt(restCount) + " 条评论\n点击查看全部帖子列表"));
      rest.addEventListener("pointerleave", hideTip);
      rest.onclick = () => { hideTip(); showPosts(); };
      segs.push(rest);
    }
    strip.replaceChildren(...segs);
  }

  const ledger = byId("thread-ledger");
  const ledgerRows = [];
  const maxThreadCount = Math.max(1, ...rmHereList.map(g => g.count), ...groups.map(g => g.count));

  rmHereList.slice(0, 2).forEach(rg => {
    const r = element("button", "ledger-row is-removed");
    r.type = "button";
    r.append(
      element("span", "ledger-rank", "×"),
      element("span", "ledger-title", "（已移掉）" + (rg.translation || rg.title)),
      element("span", "ledger-bar", ""),
      element("span", "ledger-count", "−" + fmt(rg.count))
    );
    r.title = "点击恢复这篇热帖\n" + rg.title;
    r.onclick = () => {
      const nextEx = excludedIds().filter(id => id !== rg.id).join(",");
      commit({ exclude: nextEx, inspect: "" });
    };
    ledgerRows.push(r);
  });

  const maxActiveRows = Math.max(2, 4 - Math.min(2, rmHereList.length));
  const displayList = groups.slice(0, maxActiveRows);
  if (state.inspect && !displayList.some(g => g.id === state.inspect) && selected) {
    displayList[displayList.length - 1] = selected;
  }
  displayList.forEach(g => {
    const isActive = g.id === selected?.id;
    const row = element("button", "ledger-row" + (isActive ? " active" : ""));
    row.type = "button";
    const bar = element("span", "ledger-bar");
    const fill = element("i", sideCls);
    fill.style.width = Math.max(4, (100 * g.count / maxThreadCount)) + "%";
    bar.append(fill);
    row.append(
      element("span", "ledger-rank", String(groups.findIndex(x => x.id === g.id) + 1)),
      element("span", "ledger-title", g.translation || g.title),
      bar,
      element("span", "ledger-count", fmt(g.count))
    );
    row.title = fmt(g.count) + " 条评论 · " + topicName(g.topic) + "\n" + g.title;
    row.onclick = () => commit({ inspect: state.inspect === g.id ? "" : g.id });
    ledgerRows.push(row);
  });
  ledger.replaceChildren(...ledgerRows);
  ledger.hidden = !ledgerRows.length;

  const card = byId("lead-post");
  card.classList.toggle("liberal-accent", (detailPost?.side || state.side) === "Liberal");
  const isShowingLastRemoved = !selected && exList.length > 0;
  text("lead-post-status", isShowingLastRemoved ? "已移掉热帖" : data.inspected ? "正在查看的帖子" : selected ? (exList.length ? "下一篇最热帖" : "最热帖") : "暂无帖子");
  text("hot-topic", detailPost ? topicName(detailPost.topic) : "当前无样本");
  text("lead-post-origin", detailPost?.domain ? detailPost.domain : "");

  const titleBtn = byId("lead-post-title");
  const cnLine = byId("lead-post-cn");
  const alreadyTranslatedInLedger = !!(detailPost?.translation && (
    displayList.some(g => g.id === detailPost.id) || rmHereList.slice(0, 2).some(g => g.id === detailPost.id)
  ));
  if (detailPost) {
    titleBtn.textContent = "“" + detailPost.title + "”";
    titleBtn.title = detailPost.title;
    titleBtn.disabled = false;
    if (detailPost.translation && !alreadyTranslatedInLedger) {
      cnLine.textContent = detailPost.translation;
      cnLine.hidden = false;
    } else {
      cnLine.hidden = true;
    }
  } else {
    titleBtn.textContent = "当前条件下无匹配帖子";
    titleBtn.disabled = true;
    cnLine.hidden = true;
  }

  const canRemoveAnother = !!(selected && excludedIds().length < 10);
  const toggleBtn = byId("toggle");
  const restoreBtn = byId("restore-excluded");
  if (canRemoveAnother) {
    toggleBtn.textContent = exList.length ? "再移掉此帖 →" : "移掉此帖对照 →";
    toggleBtn.disabled = false;
  } else if (exList.length) {
    toggleBtn.textContent = "恢复已移掉帖 ↶";
    toggleBtn.disabled = false;
  } else {
    toggleBtn.textContent = "移掉此帖对照 →";
    toggleBtn.disabled = true;
  }
  restoreBtn.hidden = !(exList.length && canRemoveAnother);
  restoreBtn.textContent = exList.length > 1 ? "恢复全部 (" + exList.length + ")" : "放回已移掉帖";
  text("show-posts", counts.threads ? "全部 " + fmt(counts.threads) + " 篇帖" : "全部帖子");
}

/* ─── DYNAMIC HEADLINES (No hardcoded Conservative-only claims!) ─── */
function renderLeadCopy() {
  const single = state.lo === state.hi;
  const dateStr = rangeLabel();
  const sideCN = SIDE_CN[state.side];
  const counts = data.counts[state.side];
  const rmHereList = data.removed_here_list || (data.removed_here ? [data.removed_here] : []);
  const rmHereTotal = rmHereList.reduce((s, g) => s + g.count, 0);
  const showRemoved = !!(rmHereList.length && !data.inspected);
  const eventName = data.event.name;
  const when = single && state.lo === 0
    ? (state.event === "election" ? "大选当天" : "国会事件当天")
    : (state.lo === -7 && state.hi === 7 ? eventName + "前后 15 天" : dateStr);

  let kicker = "", headline = "", standfirst = "", heroFig = "—", heroNote = "";

  if (state.panel === "phase") {
    const p = state.sym && data.phase_symmetric ? data.phase_symmetric : data.phase;
    const robust = {
      Liberal: Math.min(p.pre.Liberal.shares, p.post.Liberal.shares) >= 50,
      Conservative: Math.min(p.pre.Conservative.shares, p.post.Conservative.shares) >= 50,
    };
    const shifts = Object.keys(meta.topics).map(Number).map(tid => {
      const lPre = p.pre.Liberal.shares ? 100 * p.pre.Liberal.topics[tid] / p.pre.Liberal.shares : 0;
      const lPost = p.post.Liberal.shares ? 100 * p.post.Liberal.topics[tid] / p.post.Liberal.shares : 0;
      const cPre = p.pre.Conservative.shares ? 100 * p.pre.Conservative.topics[tid] / p.pre.Conservative.shares : 0;
      const cPost = p.post.Conservative.shares ? 100 * p.post.Conservative.topics[tid] / p.post.Conservative.shares : 0;
      const ld = lPost - lPre, cd = cPost - cPre;
      const robustMax = Math.max(robust.Liberal ? Math.abs(ld) : -1, robust.Conservative ? Math.abs(cd) : -1);
      const anyMax = Math.max(Math.abs(ld), Math.abs(cd));
      return {
        id: tid, name: topicName(tid), ld, cd,
        rankKey: robustMax >= 0 ? robustMax : anyMax,
        mainDelta: robustMax >= 0
          ? ((robust.Conservative && (!robust.Liberal || Math.abs(cd) >= Math.abs(ld))) ? cd : ld)
          : (Math.abs(cd) >= Math.abs(ld) ? cd : ld),
        mainSide: robustMax >= 0
          ? ((robust.Conservative && (!robust.Liberal || Math.abs(cd) >= Math.abs(ld))) ? "Conservative" : "Liberal")
          : (Math.abs(cd) >= Math.abs(ld) ? "Conservative" : "Liberal"),
      };
    }).sort((a, b) => b.rankKey - a.rankKey || a.id - b.id);

    const top = shifts[0], second = shifts[1];
    const fmtPP = v => (v >= 0 ? "+" : "") + v.toFixed(1);
    const hasSmall = !robust.Liberal || !robust.Conservative;
    kicker = (state.event === "election" ? "2020 U.S. ELECTION" : "2021 CAPITOL ATTACK") + " · BEFORE & AFTER";
    headline = eventName + "后，“" + top.name + "”与“" + second.name + "”占比变动最显著";
    const smallNote = !robust.Liberal
      ? `（注：自由派分享总量仅 ${p.pre.Liberal.shares}→${p.post.Liberal.shares} 篇，属小样本波动，排序优先依据保守派）`
      : !robust.Conservative
        ? `（注：保守派分享总量仅 ${p.pre.Conservative.shares}→${p.post.Conservative.shares} 篇，属小样本波动）`
        : "";
    standfirst = "对比事件前、后各 " + p.days + " 天新闻分享帖：“" + top.name + "”在保守派变动 "
      + fmtPP(top.cd) + "pp（" + p.pre.Conservative.topics[top.id] + "/" + p.pre.Conservative.shares
      + " → " + p.post.Conservative.topics[top.id] + "/" + p.post.Conservative.shares + "），自由派变动 "
      + fmtPP(top.ld) + "pp（" + p.pre.Liberal.topics[top.id] + "/" + p.pre.Liberal.shares
      + " → " + p.post.Liberal.topics[top.id] + "/" + p.post.Liberal.shares + "）" + smallNote;
    heroFig = fmtPP(top.mainDelta) + "pp";
    heroNote = SIDE_CN[top.mainSide] + (hasSmall && !robust[top.mainSide] ? "（小样本）" : "")
      + "在“" + top.name + "”上的最大占比变动（前后各 " + p.days + " 天）";
  } else if (state.panel === "words") {
    const info = data.text_analysis;
    const pin = info.pinned;
    const scopeTopic = state.topic >= 0 ? "“" + topicName(state.topic) + "”" : "全部话题";
    kicker = "LANGUAGE & TONE · " + (state.topic >= 0 ? topicName(state.topic) : "全话题");
    if (pin) {
      const [lr, cr] = pin.rates;
      const [bl, bc] = pin.before_rates;
      const changedIdx = [0, 1].filter(i =>
        state.exclude && pin.before_rates[i] !== null && pin.rates[i] !== null && pin.before_rates[i] !== pin.rates[i]
      );
      if (changedIdx.length === 1) {
        const idx = changedIdx[0];
        const other = 1 - idx;
        const cName = SIDE_CN[SIDES[idx]], oName = SIDE_CN[SIDES[other]];
        const dir = pin.rates[idx] < pin.before_rates[idx] ? "降到" : "升至";
        headline = "移掉热帖后，“" + pin.word + "” 在" + cName + "的频率从 " + rate(pin.before_rates[idx]) + " " + dir + " " + rate(pin.rates[idx]);
        standfirst = "在" + scopeTopic + "中，" + cName + "含“" + pin.word + "”的评论由 "
          + pin.before_counts[idx] + " 条变为 " + pin.counts[idx] + " 条（每千条 " + rate(pin.rates[idx])
          + " 次）；" + oName + "保持每千条 " + rate(pin.rates[other]) + " 次（" + pin.counts[other] + "/" + fmt(info.sizes[SIDES[other]]) + "）。";
        heroFig = rate(pin.before_rates[idx]) + " → " + rate(pin.rates[idx]);
        heroNote = "移掉热帖后，" + cName + "每千条含“" + pin.word + "”的变化";
      } else if (changedIdx.length === 2) {
        headline = "移掉热帖后，“" + pin.word + "” 在两社区的词频同步变化";
        standfirst = "在" + scopeTopic + "中，自由派每千条 " + rate(bl) + " → " + rate(lr)
          + "（" + pin.before_counts[0] + " → " + pin.counts[0] + " 条）；保守派 "
          + rate(bc) + " → " + rate(cr) + "（" + pin.before_counts[1] + " → " + pin.counts[1] + " 条）。";
        const deltaL = Math.abs((lr ?? 0) - (bl ?? 0)), deltaC = Math.abs((cr ?? 0) - (bc ?? 0));
        const lead = deltaC >= deltaL ? 1 : 0;
        heroFig = rate(pin.before_rates[lead]) + " → " + rate(pin.rates[lead]);
        heroNote = SIDE_CN[SIDES[lead]] + "变化幅度最大（每千条含“" + pin.word + "”）";
      } else if (lr !== null && cr !== null) {
        const higher = cr >= lr ? "保守派" : "自由派";
        const hiR = Math.max(lr, cr), loR = Math.min(lr, cr);
        headline = "聊" + scopeTopic + "时，" + higher + "用“" + pin.word + "”更频繁（" + rate(hiR) + " vs " + rate(loR) + "）";
        standfirst = "自由派命中 " + pin.counts[0] + "/" + fmt(info.sizes.Liberal) + " 条，保守派命中 "
          + pin.counts[1] + "/" + fmt(info.sizes.Conservative) + " 条。";
        heroFig = loR > 0 ? (hiR / loR).toFixed(1) + "×" : rate(hiR);
        heroNote = higher + "每千条含“" + pin.word + "”的频率倍差（" + rate(hiR) + " vs " + rate(loR) + "）";
      } else {
        headline = "在" + scopeTopic + "中查看关键词“" + pin.word + "”的语境";
        standfirst = "自由派命中 " + pin.counts[0] + " 条，保守派命中 " + pin.counts[1] + " 条。";
        heroFig = fmt(pin.counts[0] + pin.counts[1]) + " 条";
        heroNote = "当前范围内含“" + pin.word + "”的样本评论总数";
      }
    } else if (info.rows.length) {
      const topW = info.rows[0];
      headline = "聊" + scopeTopic + "时，两派用词差异最大的是“" + topW.word + "”等词";
      standfirst = "基于自由派 " + fmt(info.sizes.Liberal) + " 条、保守派 " + fmt(info.sizes.Conservative) + " 条样本评论。";
      heroFig = fmt(info.eligible_words) + " 词";
      heroNote = "达到差异对比门槛的英文词数量（样本 " + fmt(info.sizes.Liberal) + " / " + fmt(info.sizes.Conservative) + " 条）";
    } else {
      headline = "当前范围样本偏少，暂未形成特征词对比榜";
      standfirst = "可点击上方「看满 15 天」扩大时间范围，或在搜索框直接输入想查的英文词。";
      heroFig = fmt(info.sizes.Liberal + info.sizes.Conservative) + " 条";
      heroNote = "当前范围两社区合计评论数";
    }
  } else if (state.panel === "replies") {
    const n = data.network;
    kicker = "CROSS-TALK · DIRECT REPLIES";
    if (n.cross > 0 && n.pairs.length) {
      const p0 = n.pairs[0];
      if (p0.n >= 3 && p0.n / n.cross >= 0.4) {
        headline = "观察到的 " + n.cross + " 条跨派别回复中，有 " + p0.n + " 条来自同一对用户的来回争论";
        heroFig = p0.n + " / " + n.cross;
        heroNote = "最活跃的一对匿名用户贡献了跨派直接回复的 " + pct(p0.n, n.cross);
      } else {
        headline = when + "共观察到 " + n.cross + " 条跨派别直接回复（占可判定样本 " + pct(n.cross, n.eligible) + "）";
        heroFig = n.cross + " / " + n.eligible;
        heroNote = "跨派回复占能判断双方立场回复总数的 " + pct(n.cross, n.eligible);
      }
      standfirst = "自由派社区 " + n.communities.Liberal.cross + "/" + n.communities.Liberal.eligible
        + " 条，保守派社区 " + n.communities.Conservative.cross + "/" + n.communities.Conservative.eligible
        + " 条（保守派为 0 受抽样率、版规准入与狭窄历史检索共同影响）。";
    } else {
      headline = "当前筛选范围内，没有观察到跨派别直接回复";
      standfirst = "当前能判断双方立场的直接回复共 " + n.eligible + " 条，其中跨派回复 0 条；可放宽时间到全 15 天或调整立场门槛查看。";
      heroFig = "0 / " + n.eligible;
      heroNote = "当前筛选范围内的跨派直接回复 / 可判定立场总数";
    }
  } else if (state.panel === "model") {
    const ds = data.domains?.stats || {};
    const jPct = ds.jaccard != null ? (ds.jaccard * 100).toFixed(1) + "%" : "—";
    kicker = "TOPICS & MEDIA SOURCES · " + (state.event === "election" ? "2020 U.S. ELECTION" : "2021 CAPITOL ATTACK");
    if (state.domain) {
      headline = "已锁定媒体来源 " + state.domain + "，全站联动追踪其议题与评论";
      standfirst = when + "，自由派与保守派共有媒体域名 " + fmt(ds.overlap_domains || 0) + " 个（Jaccard " + jPct + "）；再次点击该域名或点清除按钮即可返回全部来源。";
      heroFig = state.domain;
      heroNote = "当前筛选的新闻媒体域名（支持分享帖、时间线与语义图联动）";
    } else {
      headline = when + "，两派分享的新闻媒体源重合度仅 " + jPct;
      standfirst = "自由派涉及 " + fmt(ds.liberal_domains || 0) + " 个域名（" + fmt(ds.liberal_shares || 0)
        + " 篇），保守派涉及 " + fmt(ds.conservative_domains || 0) + " 个域名（" + fmt(ds.conservative_shares || 0)
        + " 篇），共有仅 " + fmt(ds.overlap_domains || 0) + " 个；左侧展示 NMF k=10 主题 2D 语义投影与词权重。";
      heroFig = jPct;
      heroNote = "两社区分享域名重合度（" + fmt(ds.overlap_domains || 0) + " 个共有）";
    }
  } else {
    kicker = (state.event === "election" ? "2020 U.S. ELECTION" : "2021 CAPITOL ATTACK") + " · " + (single ? data.dates[state.lo + 7].replaceAll("-", ".") : "15-DAY WINDOW");
    if (showRemoved && rmHereTotal > 0 && data.before_total > 0) {
      const drop = (100 * rmHereTotal / data.before_total).toFixed(1);
      const nRm = rmHereList.length;
      headline = (nRm > 1 ? "移掉 " + nRm + " 篇热帖后，" : "移掉最热帖后，") + when + sideCN + "评论从 " + fmt(data.before_total) + " 条降到 " + fmt(counts.comments) + " 条";
      standfirst = "累计扣除 " + fmt(rmHereTotal) + " 条评论（原占 " + drop + "%），剩余 " + fmt(counts.threads) + " 篇帖、" + fmt(counts.authors) + " 人发言；时间线斜纹区标示移掉前高度。";
      heroFig = "−" + drop + "%";
      heroNote = "扣除 " + nRm + " 篇热帖后的评论回落（" + fmt(data.before_total) + " → " + fmt(counts.comments) + " 条）";
    } else if (counts.comments === 0) {
      headline = when + "，" + sideCN + "在当前条件下没有样本评论";
      standfirst = "你可以拖拽左侧时间线扩大日期范围、取消已选话题，或切换查看另一社区。";
      heroFig = "0";
      heroNote = "当前筛选条件下" + sideCN + "暂无样本评论";
    } else if (data.selected && counts.comments > 0 && data.selected.count / counts.comments >= 0.4) {
      const share = (100 * data.selected.count / counts.comments).toFixed(1);
      headline = when + sideCN + " " + share + "% 的评论，几乎全挤在同一篇帖子里";
      standfirst = sideCN + "抽样共 " + fmt(counts.comments) + " 条评论（" + fmt(counts.threads)
        + " 篇帖），其中最热一帖占 " + fmt(data.selected.count) + " 条。";
      heroFig = share + "%";
      heroNote = "最热单帖占" + sideCN + "全部评论（" + fmt(data.selected.count) + " / " + fmt(counts.comments) + " 条）";
    } else {
      const topShare = data.selected ? pct(data.selected.count, counts.comments) : "0%";
      headline = when + "，" + sideCN + "共有 " + fmt(counts.comments) + " 条评论分布在 " + fmt(counts.threads) + " 篇帖子里";
      standfirst = "最热单帖占 " + topShare + "；点选日期、话题或帖子即可全页联动。";
      heroFig = fmt(counts.comments);
      heroNote = sideCN + "当前范围抽样评论总数（" + fmt(counts.threads) + " 篇帖 · 最热帖占 " + topShare + "）";
    }
  }

  text("lead-kicker", kicker);
  text("headline", headline);
  text("standfirst", standfirst);
  text("lead-figure", heroFig);
  text("lead-figure-note", heroNote);
}

/* ─── TOPICS (OVERVIEW TABLE + HORIZONTAL STRIP FOR WORDS/REPLIES) ─── */
function topicBar(value, original, side, max) {
  const cell = element("span", "topic-bar-cell " + side.toLowerCase());
  cell.setAttribute("role", "cell");
  const bar = element("span", "topic-bar");
  const fill = element("span", "fill");
  fill.style.width = value ? "max(2px, " + (value / max * 100) + "%)" : "0";
  bar.append(fill);
  if (original !== value) {
    const past = element("span", "original");
    past.style.width = (original / max * 100) + "%";
    bar.append(past);
  }
  cell.append(bar, element("b", "", fmt(value)));
  return cell;
}

function renderTopics() {
  const activeTopics = data.topics.filter(t => t.Liberal_before + t.Conservative_before > 0);
  const baseRows = activeTopics.length ? activeTopics : data.topics;
  const rows = baseRows.slice(0, 6);
  if (state.topic >= 0 && !rows.some(t => t.id === state.topic)) {
    const found = data.topics.find(t => t.id === state.topic);
    if (found) rows[rows.length - 1] = found;
  }
  const max = axisMax(data.topics.flatMap(t => SIDES.map(c => t[c + "_before"])));
  byId("topic-rows").replaceChildren(...rows.map(t => {
    const row = element("div", "topic-row" + (t.id === state.topic ? " selected" : ""));
    row.setAttribute("role", "row");
    const name = element("button", "topic-name", t.name);
    name.type = "button";
    name.setAttribute("aria-pressed", String(t.id === state.topic));
    name.onclick = () => commit({ topic: state.topic === t.id ? -1 : t.id, inspect: "" });
    row.onclick = e => { if (e.target !== name) name.click(); };
    row.append(name, topicBar(t.Liberal, t.Liberal_before, "Liberal", max), topicBar(t.Conservative, t.Conservative_before, "Conservative", max));
    return row;
  }));
  SIDES.forEach(c => text(c.toLowerCase() + "-sample", fmt(data.topic_totals[c]) + " 条"));
  text("topic-note", (state.topic >= 0 ? "已选：" + topicName(state.topic) + " · " : "点击话题筛选 · ")
    + (state.exclude ? "虚线为移掉前" : "两列同尺度"));

  for (const stripId of ["words-topic-strip", "replies-topic-strip"]) {
    const box = byId(stripId);
    const pills = [];
    const allBtn = element("button", "topic-pill" + (state.topic === -1 ? " active" : ""), "全部话题");
    allBtn.type = "button";
    allBtn.onclick = () => commit({ topic: -1, inspect: "" });
    pills.push(allBtn);
    const topPills = data.topics.slice(0, 6);
    if (state.topic >= 0 && !topPills.some(t => t.id === state.topic)) {
      const cur = data.topics.find(t => t.id === state.topic);
      if (cur) topPills[topPills.length - 1] = cur;
    }
    topPills.forEach(t => {
      const total = t.Liberal + t.Conservative;
      const b = element("button", "topic-pill" + (state.topic === t.id ? " active" : ""));
      b.type = "button";
      b.append(element("span", "", t.name), element("small", "", fmt(total)));
      b.onclick = () => commit({ topic: state.topic === t.id ? -1 : t.id, inspect: "" });
      pills.push(b);
    });
    box.replaceChildren(...pills);
  }
}

/* ─── REAL CONTEXTUAL COMMENTS ─── */
function renderExamples() {
  const reading = data.inspected;
  const noteEl = byId("context-note");
  if (reading) {
    noteEl.textContent = SIDE_CN[state.side] + "优先展示所选帖子原句，另一派为同期对照。";
    noteEl.hidden = false;
  } else {
    noteEl.hidden = true;
  }

  SIDES.forEach(c => {
    const item = data.examples[c][0], key = c.toLowerCase();
    const quote = byId(key + "-excerpt"), tone = byId(key + "-tone");
    text(key + "-topic", item ? item.date + " · " + topicName(item.topic) : "暂无样本");
    if (!item) {
      quote.textContent = "当前筛选条件下暂无评论。";
      quote.title = "";
      tone.hidden = true;
      return;
    }
    if (item.sentiment && EMOTION_CN[item.sentiment]) {
      tone.textContent = "VADER 自动：" + EMOTION_CN[item.sentiment];
      tone.title = vaderTooltip();
      tone.className = "tone-meta";
      tone.hidden = false;
    } else {
      tone.hidden = true;
    }
    quote.replaceChildren();
    appendFormattedText(quote, item.text, item.highlight || "");
    quote.title = item.full;
  });
}

/* ─── DESK II: BEFORE VS AFTER AGENDA SHIFT ─── */
function renderPhase() {
  const p = state.sym && data.phase_symmetric ? data.phase_symmetric : data.phase;
  const missing = [...new Set(SIDES.flatMap(s => [...p.pre[s].missing_dates, ...p.post[s].missing_dates]))];
  const symBtn = byId("phase-symmetric-toggle");
  symBtn.hidden = !data.phase_symmetric;
  symBtn.classList.toggle("active", state.sym);
  symBtn.textContent = state.sym ? "恢复前后各 7 天原始对比" : "去掉缺失日期再比（前后各 6 天）";

  text("phase-heading", data.event.name + "前后各 " + p.days + " 日话题占比对照");
  const notice = byId("phase-notice");
  notice.classList.toggle("warn", missing.length > 0 && !state.sym);
  if (missing.length && !state.sym) {
    notice.textContent = "新闻库缺少 " + missing.map(d => dayLabel(data.dates[d + 7])).join("、")
      + " 记录，可点右上按钮去掉缺失日与对称日再比（支持 URL 复现与撤销）。";
    notice.hidden = false;
  } else if (state.sym) {
    notice.textContent = "已剔除缺失日及其事件对称日（上方时间线斜纹标出），两侧各按 " + p.days + " 个完整自然日对比。";
    notice.hidden = false;
  } else {
    notice.hidden = true;
  }

  const deltaMax = Math.max(1, ...SIDES.flatMap(side => {
    const a = p.pre[side], b = p.post[side];
    return Object.keys(meta.topics).map(t => a.shares && b.shares ? Math.abs(100 * (b.topics[t] / b.shares - a.topics[t] / a.shares)) : 0);
  }));
  const topicOrder = Object.keys(meta.topics).map(Number).sort((x, y) => {
    const big = t => Math.max(...SIDES.map(s => p.pre[s].shares && p.post[s].shares
      ? Math.abs(p.post[s].topics[t] / p.post[s].shares - p.pre[s].topics[t] / p.pre[s].shares) : 0));
    return big(y) - big(x) || x - y;
  });

  const grid = byId("phase-grid");
  grid.replaceChildren(...SIDES.map(side => {
    const a = p.pre[side], b = p.post[side];
    const sec = element("section", "phase-side");
    const head = element("div", "phase-side-head");
    const h3 = element("h3", "");
    h3.append(element("i", "legend-dot " + side.toLowerCase()), sideFull(side));
    if (a.shares < 50 || b.shares < 50) {
      h3.append(element("span", "small-sample-badge", "样本较少"));
    }
    head.append(
      h3,
      element("span", "phase-kpis", "分享帖 " + fmt(a.shares) + " → " + fmt(b.shares) + " · 评论 " + fmt(a.comments) + " → " + fmt(b.comments) + " · 发言人 " + fmt(a.authors) + " → " + fmt(b.authors))
    );
    sec.append(head);

    const table = element("table", "phase-table");
    const thead = element("thead"), hrow = element("tr");
    ["新闻话题", "事前 " + p.days + " 天", "事后 " + p.days + " 天", "占比变化"].forEach(t => hrow.append(element("th", "", t)));
    thead.append(hrow);
    table.append(thead);

    const tbody = element("tbody");
    topicOrder.forEach(t => {
      const tr = element("tr", t === state.topic ? "selected" : "");
      const btn = element("button", "phase-topic-btn", topicName(t));
      btn.type = "button";
      btn.onclick = () => commit({ panel: "overview", topic: t, lo: -7, hi: 7, inspect: "" });
      const tdName = element("td"); tdName.append(btn);

      const delta = a.shares && b.shares ? 100 * (b.topics[t] / b.shares - a.topics[t] / a.shares) : null;
      const tdDelta = element("td");
      const wrap = element("div", "phase-delta");
      const track = element("span", "delta-track");
      if (delta !== null && Math.abs(delta) >= 0.05) {
        const mark = element("i", delta >= 0 ? "increase" : "decrease");
        const w = Math.max(2, 48 * Math.abs(delta) / deltaMax);
        mark.style.width = w + "%";
        mark.style.left = (delta >= 0 ? 50 : 50 - w) + "%";
        track.append(mark);
      }
      const cls = delta === null || Math.abs(delta) < 0.05 ? "flat" : delta > 0 ? "up" : "down";
      wrap.append(track, element("b", cls, delta === null ? "—" : (delta >= 0 ? "+" : "") + delta.toFixed(1) + "pp"));
      tdDelta.append(wrap);

      tr.append(
        tdName,
        element("td", "phase-frac", a.topics[t] + "/" + a.shares + " · " + pct(a.topics[t], a.shares)),
        element("td", "phase-frac", b.topics[t] + "/" + b.shares + " · " + pct(b.topics[t], b.shares)),
        tdDelta
      );
      tbody.append(tr);
    });
    table.append(tbody);
    sec.append(table);
    return sec;
  }));
}

/* ─── DESK III: LEXICON & TONE ─── */
function renderEmotion() {
  const emotion = data.text_analysis.emotion;
  byId("emotion-rows").replaceChildren(...SIDES.map(side => {
    const e = emotion[side], row = element("div", "emotion-row");
    const sideTag = element("span", "emotion-side");
    sideTag.append(element("i", "legend-dot " + side.toLowerCase()), sideFull(side));
    row.append(sideTag);
    const bar = element("div", "emotion-bar");
    e.counts.forEach((n, i) => {
      const b = element("button", "emotion-segment " + EMOTION_KEYS[i], e.n && n / e.n >= 0.14 ? pct(n, e.n) : "");
      b.type = "button";
      b.style.flexGrow = String(n);
      b.style.display = n ? "" : "none";
      b.title = sideFull(side) + " · " + EMOTION_CN[EMOTION_KEYS[i]] + " " + n + "/" + e.n + "（" + pct(n, e.n) + "）\n" + vaderTooltip();
      b.setAttribute("aria-label", b.title);
      b.classList.toggle("selected", state.sentiment === EMOTION_KEYS[i]);
      b.onclick = () => facetCommit({ sentiment: state.sentiment === EMOTION_KEYS[i] ? "" : EMOTION_KEYS[i] });
      bar.append(b);
    });
    if (!e.n) bar.append(element("span", "dim", "暂无样本"));
    row.append(bar, element("span", "emotion-n", fmt(e.n) + " 条"));
    return row;
  }));

  byId("emotion-legend").replaceChildren(...EMOTION_KEYS.map(key => {
    const b = element("button", "emotion-key " + key, EMOTION_CN[key]);
    b.type = "button";
    b.classList.toggle("selected", state.sentiment === key);
    b.onclick = () => facetCommit({ sentiment: state.sentiment === key ? "" : key });
    return b;
  }));

  text("emotion-scope", state.emotion_scope === "word" && state.token ? "仅含选定词" : "该话题全部评论");
  byId("emotion-scope").disabled = !state.token;
  renderEmotionTrend();
}

function renderEmotionTrend() {
  const host = byId("emotion-trend");
  const daily = data.text_analysis?.emotion_daily;
  if (!daily) { host.replaceChildren(); return; }
  const W = 540, H = 128;
  const padL = 34, padR = 12, padT = 16, padB = 22;
  const plotW = W - padL - padR, plotH = H - padT - padB;
  const step = plotW / 15;
  const xAt = i => padL + step * (i + 0.5);
  const yAt = ratio => padT + plotH * (1 - ratio);
  const svg = svgEl("svg", { class: "trend-svg", viewBox: `0 0 ${W} ${H}` });

  const loIdx = state.lo + 7, hiIdx = state.hi + 7;
  if (loIdx > 0 || hiIdx < 14) {
    const sx = xAt(loIdx) - step * 0.45;
    const sw = (hiIdx - loIdx + 0.9) * step;
    svg.append(svgEl("rect", { x: sx, y: padT, width: sw, height: plotH, fill: "rgba(17,17,16,0.045)", stroke: "#c4c1b9", "stroke-width": 0.8 }));
  }

  [0, 0.5, 1].forEach(tick => {
    const yy = yAt(tick);
    svg.append(
      svgEl("line", { x1: padL, y1: yy, x2: W - padR, y2: yy, stroke: tick === 0 ? "#8d8b84" : "#eceae4", "stroke-width": 1 }),
      svgEl("text", { x: padL - 5, y: yy + 3.5, "text-anchor": "end", fill: MUTED, "font-size": 9.5 }, Math.round(tick * 100) + "%")
    );
  });

  const evX = xAt(7);
  svg.append(svgEl("line", { x1: evX, y1: padT - 4, x2: evX, y2: padT + plotH, stroke: "rgba(17,17,16,0.34)", "stroke-dasharray": "2,3", "stroke-width": 1 }));

  SIDES.forEach(side => {
    const series = daily[side] || [];
    const color = COL[side];
    let seg = [];
    const flush = () => {
      if (seg.length >= 2) {
        svg.append(svgEl("path", {
          d: seg.map((p, k) => (k === 0 ? "M" : "L") + p.x.toFixed(1) + " " + p.y.toFixed(1)).join(" "),
          fill: "none", stroke: color, "stroke-width": 1.65, "stroke-linejoin": "round", "stroke-linecap": "round"
        }));
      }
      seg = [];
    };
    series.forEach((b, i) => {
      if (!b.n) { flush(); return; }
      const ratio = b.neg / b.n;
      seg.push({ x: xAt(i), y: yAt(ratio) });
    });
    flush();
    series.forEach((b, i) => {
      if (!b.n) return;
      const small = b.n < 5;
      svg.append(svgEl("circle", {
        cx: xAt(i).toFixed(1),
        cy: yAt(b.neg / b.n).toFixed(1),
        r: (i >= loIdx && i <= hiIdx) ? 3.2 : 2.6,
        fill: small ? "#ffffff" : color,
        stroke: color,
        "stroke-width": small ? 1.4 : 0.8,
        "pointer-events": "none"
      }));
    });
  });

  for (let i = 0; i < 15; i++) {
    const iso = data.dates[i];
    const lbl = i === 0 || i === 7 || i === 14 ? iso.slice(5).replace("-", "/") : String(Number(iso.slice(8)));
    svg.append(svgEl("text", {
      x: xAt(i), y: H - 6, "text-anchor": "middle",
      fill: (i === 7 || (i >= loIdx && i <= hiIdx)) ? INK : MUTED,
      "font-size": 9.5, "font-weight": i === 7 ? 700 : 400
    }, lbl));
    const hit = svgEl("rect", { class: "trend-hit", x: xAt(i) - step / 2, y: padT - 4, width: step, height: plotH + 10 });
    const lb = daily.Liberal[i], cb = daily.Conservative[i];
    const fmtRow = (s, b) => SIDE_CN[s] + " 负面 " + (b.n ? `${b.neg}/${b.n}（${pct(b.neg, b.n)}）${b.n < 5 ? " · 样本较少" : ""}` : "无样本");
    hit.addEventListener("pointermove", ev => tooltip(ev, `${dayLabel(iso)}${i === 7 ? "（事件日）" : ""}\n${fmtRow("Liberal", lb)}\n${fmtRow("Conservative", cb)}\n点击下钻该日`));
    hit.addEventListener("pointerleave", hideTip);
    hit.onclick = () => { hideTip(); commit({ lo: i - 7, hi: i - 7, inspect: "" }); };
    svg.append(hit);
  }
  host.replaceChildren(svg);
}

function renderWordPlot() {
  const info = data.text_analysis;
  const isPhrases = state.mode === "phrases";
  document.querySelectorAll(".mode-btn").forEach(b => {
    const on = b.dataset.termMode === state.mode;
    b.classList.toggle("active", on);
    b.setAttribute("aria-pressed", String(on));
  });
  text("word-col-label", isPhrases ? "政治短语" : "词");

  const sourceRows = isPhrases ? (info.phrases || []) : info.rows;
  const rows = sourceRows.slice(0, 10);
  const top = Math.max(1, ...rows.flatMap(r => [...r.rates, ...r.before_rates]).filter(x => x !== null));
  const unit = 10 ** Math.floor(Math.log10(top));
  const max = [1, 2, 2.5, 5, 10].map(x => x * unit).find(x => x >= top) || top;
  byId("word-axis").replaceChildren(element("span", "", "0"), element("span", "", rate(max / 2)), element("span", "", rate(max)));

  const nodes = rows.map(r => {
    const b = element("button", "word-row" + (r.word === state.token ? " selected" : ""));
    b.type = "button";
    b.dataset.word = r.word;
    b.setAttribute("aria-pressed", String(r.word === state.token));
    b.title = r.word + " · " + SIDES.map((s, i) => SIDE_CN[s] + " " + r.counts[i] + "/" + info.sizes[s] + "（每千条 " + rate(r.rates[i]) + " 次）").join(" · ");
    const graph = element("span", "word-dotplot");
    if (r.rates.every(x => x !== null)) {
      const conn = element("span", "word-connector");
      conn.style.left = (Math.min(...r.rates) / max * 100) + "%";
      conn.style.width = (Math.abs(r.rates[0] - r.rates[1]) / max * 100) + "%";
      graph.append(conn);
    }
    SIDES.forEach((side, i) => {
      const value = r.rates[i], old = r.before_rates[i];
      if (state.exclude && old !== null && old !== value) {
        const dot = element("i", "word-dot old " + side.toLowerCase());
        dot.style.left = (old / max * 100) + "%";
        graph.append(dot);
      }
      if (value !== null) {
        const dot = element("i", "word-dot " + side.toLowerCase());
        dot.style.left = (value / max * 100) + "%";
        graph.append(dot);
      }
    });
    b.append(element("span", "word-name", r.word), graph, element("b", "liberal", rate(r.rates[0])), element("b", "conservative", rate(r.rates[1])));
    b.onclick = () => facetCommit({ token: state.token === r.word ? "" : r.word, mode: state.mode });
    return b;
  });

  if (!nodes.length) {
    nodes.push(element("p", "empty-analysis", isPhrases
      ? "当前范围暂未达到双词政治短语对比门槛，可点击「看满 15 天」或切回单词榜。"
      : "当前样本较少，不足以生成高频差异榜。可点击「看满 15 天」或在右上搜索任意英文词。"));
  }
  byId("word-rows").replaceChildren(...nodes);
  text("word-foot", "样本基数：自由派 " + fmt(info.sizes.Liberal) + " / 保守派 " + fmt(info.sizes.Conservative) + " 条 · "
    + (info.pinned && !info.pinned.qualified ? "选定项移掉热帖后低于门槛，仍保留真实计数"
      : state.exclude ? "空心虚线圆为移掉热帖前频率"
      : isPhrases ? "连续双词短语（≥6 条且 ≥4 人）按差距排序" : "按两边用词差距从大到小排"));
}

function renderWordContext() {
  const info = data.text_analysis, pin = info.pinned, summary = byId("pinned-summary");
  text("word-context-title", pin ? "“" + pin.word + "”的语境原句" : "点左侧任意词看原句");
  byId("word-input").value = state.token;
  byId("clear-word").disabled = !state.token;

  if (pin) {
    const header = element("p", "panel-note", "每千条频率 · 命中数 / 样本数");
    const cards = element("div", "pin-cards");
    SIDES.forEach((s, i) => {
      const box = element("div", "pin-stat");
      const labelSpan = element("span", "");
      labelSpan.append(element("i", "legend-dot " + s.toLowerCase()), sideFull(s));
      box.append(
        labelSpan,
        element("strong", "", rate(pin.rates[i])),
        element("span", "pin-frac", pin.counts[i] + " / " + fmt(info.sizes[s]) + " 条")
      );
      if (state.exclude && pin.before_rates[i] !== pin.rates[i]) {
        box.append(element("small", "", "移掉前 " + rate(pin.before_rates[i]) + " → 现 " + rate(pin.rates[i])));
      }
      cards.append(box);
    });
    summary.replaceChildren(header, cards);

    if (state.exclude) {
      const changes = SIDES.map(side => {
        const em = info.emotion[side];
        if (!em || !em.before_n || !em.n) return "";
        const beforePct = (100 * em.before_counts[0] / em.before_n).toFixed(1);
        const afterPct = (100 * em.counts[0] / em.n).toFixed(1);
        if (em.before_n === em.n && beforePct === afterPct) return "";
        return SIDE_CN[side] + "负面情绪由 " + beforePct + "% 变为 " + afterPct + "%";
      }).filter(Boolean);
      if (changes.length) {
        summary.append(element("p", "panel-note foot-note", "移掉热帖后，" + changes.join("；") + "。"));
      }
    }
  } else {
    summary.replaceChildren(element("p", "panel-note", "按各自样本量折算为每千条频率；点左侧任意词即可锁定并对照原句。"));
  }

  byId("concordance-rows").replaceChildren(...SIDES.map(side => {
    const item = info.examples[side][0];
    const art = element("article", "concordance " + side.toLowerCase());
    const metaRow = element("div", "quote-source");
    metaRow.append(element("i", "legend-dot " + side.toLowerCase()), element("b", "", sideFull(side)), element("span", "", item ? item.date + " · " + topicName(item.topic) : "暂无命中"));
    if (item?.sentiment && EMOTION_CN[item.sentiment]) {
      const tp = element("span", "tone-meta", "VADER 自动：" + EMOTION_CN[item.sentiment]);
      tp.title = vaderTooltip();
      metaRow.append(tp);
    }
    const bq = element("blockquote", "");
    if (item) {
      appendFormattedText(bq, item.text, item.highlight || "");
      bq.title = item.full;
    } else {
      bq.textContent = "当前条件下暂无含该词的评论。";
    }
    art.append(metaRow, bq);
    return art;
  }));
}

function svgEl(tag, attrs = {}, textContent) {
  const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  if (textContent !== undefined) el.textContent = textContent;
  return el;
}

function renderNetworkGraph() {
  const n = data.network;
  const host = byId("reply-network-graph");
  const pairs = n.pairs || [];
  if (!pairs.length) {
    host.replaceChildren(element("p", "empty-analysis", "当前范围内没有可绘制的直接回复关系。"));
    return;
  }

  const nodeLookup = Object.fromEntries((n.nodes || []).map(u => [u.id, u]));
  const isCrossMode = !state.direction || state.direction === "cross" || state.direction === "Liberal>Conservative" || state.direction === "Conservative>Liberal";

  let leftUsers = [], rightUsers = [], leftTitle = "自由派用户", rightTitle = "保守派用户";
  let edgesToDraw = [];

  if (isCrossMode) {
    const topPairs = pairs.slice(0, 8);
    const lSet = new Map(), rSet = new Map();
    topPairs.forEach((p, idx) => {
      const lId = p.group_a === "Liberal" ? p.a : p.b;
      const rId = p.group_a === "Conservative" ? p.a : p.b;
      lSet.set(lId, (lSet.get(lId) || 0) + p.n);
      rSet.set(rId, (rSet.get(rId) || 0) + p.n);
      const lToR = p.group_a === "Liberal" ? p.ab : p.ba;
      const rToL = p.group_a === "Liberal" ? p.ba : p.ab;
      const edgeText = lToR && rToL ? `${lToR}⇄${rToL}` : lToR ? `${lToR}→` : `←${rToL}`;
      edgesToDraw.push({ leftId: lId, rightId: rId, n: p.n, edgeText, pair: p, pairIdx: idx });
    });
    leftUsers = [...lSet.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([id, w]) => ({ id, w, group: "Liberal" }));
    rightUsers = [...rSet.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([id, w]) => ({ id, w, group: "Conservative" }));
  } else {
    leftTitle = "发出回复";
    rightTitle = "被回复对象";
    // Build true directed edges first so counts never merge reverse directions or dangle endpoints.
    const dirMap = new Map();
    pairs.forEach((p, idx) => {
      p.replies.forEach(r => {
        const key = `${r.source}>${r.target}`;
        const prev = dirMap.get(key);
        if (prev) prev.n += 1;
        else dirMap.set(key, {
          leftId: r.source, rightId: r.target,
          leftGroup: r.source_group, rightGroup: r.target_group,
          n: 1, pair: p, pairIdx: idx,
        });
      });
    });
    edgesToDraw = [...dirMap.values()]
      .sort((a, b) => b.n - a.n || a.leftId.localeCompare(b.leftId) || a.rightId.localeCompare(b.rightId))
      .slice(0, 8)
      .map(e => ({ ...e, edgeText: `${e.n}→` }));
    const lSet = new Map(), rSet = new Map();
    edgesToDraw.forEach(e => {
      lSet.set(e.leftId, { id: e.leftId, w: (lSet.get(e.leftId)?.w || 0) + e.n, group: e.leftGroup });
      rSet.set(e.rightId, { id: e.rightId, w: (rSet.get(e.rightId)?.w || 0) + e.n, group: e.rightGroup });
    });
    leftUsers = [...lSet.values()].sort((a, b) => b.w - a.w || a.id.localeCompare(b.id));
    rightUsers = [...rSet.values()].sort((a, b) => b.w - a.w || a.id.localeCompare(b.id));
  }

  const maxRows = Math.max(leftUsers.length, rightUsers.length, 1);
  const rowGap = 38;
  const topY = 34;
  const W = 480;
  const H = Math.max(118, topY + (maxRows - 1) * rowGap + 28);
  const lx = 148, rx = 332;

  const posL = new Map(), posR = new Map();
  const span = (maxRows - 1) * rowGap;
  leftUsers.forEach((u, i) => {
    const y = leftUsers.length === 1 ? topY + span / 2 : topY + (i / (leftUsers.length - 1)) * span;
    posL.set(u.id, { x: lx, y, ...u });
  });
  rightUsers.forEach((u, i) => {
    const y = rightUsers.length === 1 ? topY + span / 2 : topY + (i / (rightUsers.length - 1)) * span;
    posR.set(u.id, { x: rx, y, ...u });
  });

  const svg = svgEl("svg", { class: "network-svg", viewBox: `0 0 ${W} ${H}` });
  svg.append(
    svgEl("text", { class: "net-col-title", x: lx, y: 14, "text-anchor": "end" }, leftTitle),
    svgEl("text", { class: "net-col-title", x: rx, y: 14, "text-anchor": "start" }, rightTitle),
    svgEl("line", { x1: lx, y1: 22, x2: lx, y2: H - 12, stroke: "#eceae4", "stroke-width": 1 }),
    svgEl("line", { x1: rx, y1: 22, x2: rx, y2: H - 12, stroke: "#eceae4", "stroke-width": 1 })
  );

  const maxN = Math.max(1, ...edgesToDraw.map(e => e.n));
  edgesToDraw.forEach(e => {
    const p1 = posL.get(e.leftId), p2 = posR.get(e.rightId);
    if (!p1 || !p2) return;
    const midX = (p1.x + p2.x) / 2;
    const d = `M ${p1.x} ${p1.y} C ${midX} ${p1.y}, ${midX} ${p2.y}, ${p2.x} ${p2.y}`;
    const sw = 1.2 + (e.n / maxN) * 3.0;
    const isAct = e.pairIdx === activePairIdx;
    const path = svgEl("path", {
      d,
      class: "net-edge" + (isCrossMode ? " cross" : "") + (isAct ? " active-edge" : ""),
      "stroke-width": sw.toFixed(2),
      opacity: isAct ? 0.92 : 0.48
    });
    path.addEventListener("pointermove", ev => tooltip(ev, `${e.leftId} ${isCrossMode ? "⇄" : "→"} ${e.rightId}\n共 ${e.n} 条直接回复 · ${topicName(e.pair.topic)}\n点击在右侧阅读对应对话`));
    path.addEventListener("pointerleave", hideTip);
    path.onclick = () => { hideTip(); activePairIdx = e.pairIdx; renderPair(); renderNetworkGraph(); };
    svg.append(path);

    if (isAct || e.n >= 2) {
      const my = (p1.y + p2.y) / 2;
      const pillW = Math.max(24, e.edgeText.length * 7.5 + 8);
      svg.append(
        svgEl("rect", { x: midX - pillW / 2, y: my - 8.5, width: pillW, height: 17, fill: "#ffffff", stroke: isAct ? ACCENT : "#dcdad3", "stroke-width": 1 }),
        svgEl("text", { class: "net-edge-label", x: midX, y: my + 3.5, "text-anchor": "middle" }, e.edgeText)
      );
    }
  });

  const drawNode = (pt, sideAlign) => {
    const info = nodeLookup[pt.id];
    const r = 4.5 + Math.min(6, Math.sqrt(pt.w) * 2.2);
    const isSel = state.user === pt.id || state.author === pt.id || state.target === pt.id;
    const g = svgEl("g", { class: "net-node" + (isSel ? " selected" : ""), "data-uid": pt.id, tabindex: "0", role: "button" });
    g.append(svgEl("circle", {
      cx: pt.x, cy: pt.y, r: r.toFixed(1),
      fill: COL[pt.group] || INK, stroke: "#ffffff", "stroke-width": 1.8
    }));
    const tx = sideAlign === "left" ? pt.x - r - 8 : pt.x + r + 8;
    const anchor = sideAlign === "left" ? "end" : "start";
    const shortId = pt.id.length > 12 ? pt.id.slice(0, 12) : pt.id;
    g.append(
      svgEl("text", { class: "net-uid", x: tx, y: pt.y + 1, "text-anchor": anchor }, shortId),
      svgEl("text", { class: "net-sub", x: tx, y: pt.y + 13, "text-anchor": anchor },
        info ? `发 ${info.sent} · 收 ${info.received}` : `${pt.w} 条`)
    );
    const tipText = info
      ? `${pt.id}（${SIDE_CN[pt.group]}）\n发出 ${info.sent} 条 · 收到 ${info.received} 条\n事件前 60 天历史发帖 自由/保守：${info.history[0]}/${info.history[1]}\n点击筛选与该用户相关的全部回复`
      : `${pt.id}（${SIDE_CN[pt.group]}）· 点击筛选相关回复`;
    g.addEventListener("pointermove", e => tooltip(e, tipText));
    g.addEventListener("pointerleave", hideTip);
    g.onclick = () => {
      hideTip();
      facetCommit({ user: state.user === pt.id ? "" : pt.id, author: "", target: "", direction: state.direction || "cross" });
    };
    g.addEventListener("keydown", e => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); g.onclick(); }
    });
    svg.append(g);
  };

  leftUsers.forEach(u => drawNode(posL.get(u.id), "left"));
  rightUsers.forEach(u => drawNode(posR.get(u.id), "right"));

  host.replaceChildren(svg);
}

/* ─── DESK IV: CROSS-IDEOLOGY REPLIES & TRANSCRIPT ─── */
function renderNetwork() {
  const n = data.network;
  byId("threshold").value = String(state.threshold);

  byId("network-communities").replaceChildren(...SIDES.map(side => {
    const c = n.communities[side];
    const isSel = state.location === side;
    const b = element("button", "network-community" + (isSel ? " selected" : ""));
    b.type = "button";
    b.dataset.location = side;
    const ratio = c.eligible ? c.cross + " / " + c.eligible : "—";
    const labelSpan = element("span", "");
    labelSpan.append(element("i", "legend-dot " + side.toLowerCase()), "发生在" + sideFull(side) + (isSel ? "（已选）" : ""));
    b.append(
      labelSpan,
      element("strong", "", ratio),
      element("small", "", "跨派占比 " + pct(c.cross, c.eligible) + (c.eligible > 0 && c.eligible < 50 ? " · 样本较少" : ""))
    );
    b.title = "点击筛选发生在该社区的直接回复（再次点击取消）\n跨派 " + c.cross + " / 可判定 " + c.eligible + "（历史抽样 " + c.sampled + "/" + c.all + "）";
    b.onclick = () => facetCommit({ location: isSel ? "" : side, side, author: "", target: "", user: "" });
    return b;
  }));

  const grid = element("div", "reply-matrix");
  const mkSideLabel = side => {
    const s = element("span", "matrix-label");
    s.append(element("i", "legend-dot " + side.toLowerCase()), SIDE_CN[side]);
    return s;
  };
  grid.append(
    element("span", "matrix-axis", "发出方 ↓ / 被回复 →"),
    mkSideLabel("Liberal"),
    mkSideLabel("Conservative")
  );
  SIDES.forEach((a, i) => {
    grid.append(mkSideLabel(a));
    SIDES.forEach((b, j) => {
      const dir = a + ">" + b;
      const btn = element("button", "matrix-cell" + (i !== j ? " cross" : "") + (state.direction === dir ? " selected" : ""), String(n.matrix[i][j]));
      btn.type = "button";
      btn.title = directionName(dir) + " · " + n.matrix[i][j] + " 条";
      btn.setAttribute("aria-label", btn.title);
      btn.onclick = () => facetCommit({ direction: state.direction === dir ? "" : dir, author: "", target: "", user: "" });
      grid.append(btn);
    });
  });
  byId("reply-matrix").replaceChildren(grid);

  text("cross-filter", state.direction === "cross" ? "全部方向" : "只看跨派");
  const fn = n.funnel?.total;
  text("network-coverage", n.eligible
    ? "可判定双方立场共 " + fmt(n.eligible) + " 条（抽查 " + fmt(n.sampled) + "/" + fmt(n.all)
      + (fn ? "；因历史<5条剔除 " + fmt(fn.insufficient) + " 条，混合立场 " + fmt(fn.mixed) + " 条" : "") + "）"
    : "没有双方均能判定立场的直接回复");
  text("ranking-title", state.direction && state.direction !== "cross" ? "所选方向互动关系图" : "跨派互动关系图");
  byId("clear-author").disabled = !state.author && !state.target && !state.user;

  renderStanceDist();
  renderNetworkGraph();

  if (n.reply_terms.length) {
    byId("reply-terms").replaceChildren(
      element("span", "", "这些回复里常提到："),
      ...n.reply_terms.slice(0, 6).map(r => {
        const b = element("button", "", r.word + " (" + r.count + ")");
        b.type = "button";
        b.onclick = () => facetCommit({ panel: "words", token: r.word, direction: state.direction || "cross", mode: "words" });
        return b;
      })
    );
    byId("reply-terms").hidden = false;
  } else {
    byId("reply-terms").hidden = true;
  }

  renderPair();
}

function hashUnit(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 10000) / 10000;
}

function renderStanceDist() {
  const host = byId("stance-dist");
  const summaryEl = byId("stance-summary");
  const users = data.network?.stance_users || [];
  if (!users.length) {
    summaryEl.textContent = "";
    host.replaceChildren(element("p", "empty-analysis", "当前筛选范围内无已查询历史立场的抽样用户。"));
    return;
  }

  let nLib = 0, nCon = 0, nMix = 0, nInsuff = 0, nZero = 0;
  let maxTotal = 5;
  users.forEach(u => {
    if (u.group === "Liberal") nLib++;
    else if (u.group === "Conservative") nCon++;
    else if (u.group === "mixed") nMix++;
    else nInsuff++;
    if (u.total === 0) nZero++;
    if (u.total > maxTotal) maxTotal = u.total;
  });
  summaryEl.textContent = `自由 ${nLib} · 混合 ${nMix} · 保守 ${nCon} · 不足 ${nInsuff}（含无记录 ${nZero}）`;

  const W = 490, H = 180;
  const zeroX = 14, zeroW = 52;
  const pL = 94, pR = 474, pT = 20, pB = 146;
  const pW = pR - pL, pH = pB - pT;
  const yMaxLog = Math.max(2, Math.ceil(Math.log10(Math.max(10, maxTotal))));
  const xOf = share => pL + share * pW;
  const yOf = total => pB - (Math.log10(Math.max(1, total)) / yMaxLog) * pH;
  const th = state.threshold;
  const xLo = xOf(1 - th), xHi = xOf(th), y5 = yOf(5);

  const svg = svgEl("svg", { class: "stance-svg", viewBox: `0 0 ${W} ${H}` });

  // Zero-history inset bar on left
  const zeroRatio = users.length ? nZero / users.length : 0;
  const zeroBarH = Math.max(nZero ? 4 : 0, zeroRatio * (pH - 22));
  svg.append(
    svgEl("rect", { x: zeroX, y: pT, width: zeroW, height: pB - pT, fill: "#f7f6f3", stroke: "#e5e3dd", "stroke-width": 0.8 }),
    svgEl("rect", { x: zeroX + 12, y: pB - zeroBarH, width: zeroW - 24, height: zeroBarH, fill: "#b4b1a9" }),
    svgEl("text", { x: zeroX + zeroW / 2, y: Math.max(pT + 14, pB - zeroBarH - 6), "text-anchor": "middle", fill: INK, "font-size": 10.5, "font-weight": 700 }, String(nZero)),
    svgEl("text", { x: zeroX + zeroW / 2, y: pB + 14, "text-anchor": "middle", fill: MUTED, "font-size": 9.5 }, "无记录"),
    svgEl("text", { x: zeroX + zeroW / 2, y: pB + 26, "text-anchor": "middle", fill: MUTED, "font-size": 9 }, "(0 条)"),
    svgEl("line", { x1: 76, y1: pT, x2: 76, y2: pB + 2, stroke: "#dcdad3", "stroke-width": 1 })
  );

  // Shaded exclusion zones
  svg.append(
    svgEl("rect", { x: pL, y: y5, width: pW, height: pB - y5, fill: "rgba(17,17,16,0.032)" }),
    svgEl("rect", { x: xLo, y: pT, width: xHi - xLo, height: y5 - pT, fill: "rgba(154,107,47,0.075)" }),
    svgEl("text", { x: (xLo + xHi) / 2, y: pT + 12, "text-anchor": "middle", fill: SHIFT_DOWN, "font-size": 9.5, "font-weight": 600 }, "混合剔除区"),
    svgEl("rect", { x: (pL + pR) / 2 - 44, y: pB - 14, width: 88, height: 12, fill: "rgba(255,255,255,0.86)" }),
    svgEl("text", { x: (pL + pR) / 2, y: pB - 5, "text-anchor": "middle", fill: MUTED, "font-size": 9 }, "历史 <5 条剔除区")
  );

  // Log Y ticks
  [1, 5, 20, 100, 1000, 5000].filter(v => Math.log10(v) <= yMaxLog + 0.01).forEach(tick => {
    const yy = yOf(tick);
    const isMin = tick === 5;
    svg.append(
      svgEl("line", {
        x1: pL, y1: yy, x2: pR, y2: yy,
        stroke: isMin ? "#6e6d68" : "#eceae4",
        "stroke-dasharray": isMin ? "3,2" : "",
        "stroke-width": isMin ? 1 : 0.8
      }),
      svgEl("text", { x: pL - 5, y: yy + 3.2, "text-anchor": "end", fill: isMin ? INK : MUTED, "font-size": 9, "font-weight": isMin ? 700 : 400 }, fmt(tick))
    );
  });

  // Dynamic threshold vertical lines
  [[xLo, Math.round((1 - th) * 100) + "%"], [xHi, Math.round(th * 100) + "%"]].forEach(([xx, lbl]) => {
    svg.append(
      svgEl("line", { x1: xx, y1: pT, x2: xx, y2: pB, stroke: SHIFT_DOWN, "stroke-dasharray": "3,2", "stroke-width": 1.1 }),
      svgEl("text", { x: xx, y: pT - 5, "text-anchor": "middle", fill: SHIFT_DOWN, "font-size": 9.5, "font-weight": 700 }, lbl)
    );
  });

  // X axis labels
  [[0, "0% 极偏自由"], [0.5, "50%"], [1, "100% 极偏保守"]].forEach(([v, lbl], idx) => {
    svg.append(svgEl("text", {
      x: xOf(v), y: pB + 14,
      "text-anchor": idx === 0 ? "start" : idx === 2 ? "end" : "middle",
      fill: MUTED, "font-size": 9.5
    }, lbl));
  });
  svg.append(svgEl("text", { x: (pL + pR) / 2, y: pB + 28, "text-anchor": "middle", fill: MUTED, "font-size": 9 }, "保守派历史发言占比 c / (l + c)　·　纵轴：60 天历史发言总数（对数）"));

  // Dots: draw non-cross first, cross-talk and selected on top
  const grpCol = { Liberal: BLUE, Conservative: RED, mixed: SHIFT_DOWN, insufficient: "#b4b1a9" };
  const grpCn = { Liberal: "自由派", Conservative: "保守派", mixed: "混合立场", insufficient: "历史不足" };
  const nonzero = users.filter(u => u.total > 0).sort((a, b) => Number(a.in_cross) - Number(b.in_cross));
  nonzero.forEach(u => {
    const jx = (hashUnit(u.id + "x") - 0.5) * 9;
    const jy = (hashUnit(u.id + "y") - 0.5) * 5;
    const cx = Math.max(pL + 2.5, Math.min(pR - 2.5, xOf(u.c_share) + jx));
    const cy = Math.max(pT + 2.5, Math.min(pB - 2.5, yOf(u.total) + jy));
    const isSel = state.user === u.id;
    const r = isSel ? 5.2 : (u.in_cross ? 4.1 : (u.group === "insufficient" ? 2.2 : 2.7));
    const dot = svgEl("circle", {
      cx: cx.toFixed(1), cy: cy.toFixed(1), r,
      fill: grpCol[u.group] || "#b4b1a9",
      opacity: u.in_cross || isSel ? 0.96 : (u.group === "insufficient" ? 0.55 : 0.72),
      class: "stance-dot" + (u.in_cross ? " cross-ring" : "") + (isSel ? " selected-user" : "")
    });
    const shareTxt = (u.c_share * 100).toFixed(1) + "%";
    dot.addEventListener("pointermove", ev => tooltip(ev,
      `${u.id}（${grpCn[u.group]}）${u.in_cross ? " · 含跨派回复" : ""}\n事件前 60 天：自由 ${u.l} / 保守 ${u.c}（共 ${u.total} 条，保守占比 ${shareTxt}）\n当前范围内涉及抽样回复 ${u.replies} 条${(u.group === "Liberal" || u.group === "Conservative") ? "\n点击筛选该用户" : ""}`
    ));
    dot.addEventListener("pointerleave", hideTip);
    if (u.group === "Liberal" || u.group === "Conservative") {
      dot.onclick = () => {
        hideTip();
        facetCommit({ user: state.user === u.id ? "" : u.id, author: "", target: "", direction: state.direction || (u.in_cross ? "cross" : "") });
      };
    }
    svg.append(dot);
  });

  host.replaceChildren(svg);
}

/* ─── DESK V: NMF TOPIC SEMANTIC SPACE & MEDIA ECHO CHAMBER ─── */
function activeWeightTopicId() {
  if (state.topic > 0) return state.topic;
  const top = (data.topics || []).find(t => t.id > 0);
  return top ? top.id : 1;
}

function renderModelPanel() {
  renderTopicMap();
  renderTopicWeights();
  renderDomainPanel();
}

function renderTopicMap() {
  const host = byId("topic-map");
  const space = data.topic_space;
  const brushBox = byId("topic-brush-summary");
  const clearBtn = byId("topic-brush-clear");
  if (!space || !space.points?.length) {
    host.replaceChildren(element("p", "empty-analysis", "当前事件暂无主题语义投影数据。"));
    return;
  }

  document.querySelectorAll(".color-mode-btn").forEach(b => {
    const on = b.dataset.colorMode === topicColorMode;
    b.classList.toggle("active", on);
    b.setAttribute("aria-pressed", String(on));
  });

  const W = 600, H = 370, padX = 48, padY = 34;
  const plotW = W - padX * 2, plotH = H - padY * 2;
  const xOf = nx => padX + ((nx + 1) / 2) * plotW;
  const yOf = ny => padY + ((1 - ny) / 2) * plotH;
  const svg = svgEl("svg", { class: "topic-map-svg", viewBox: `0 0 ${W} ${H}` });

  // Faint archival grid crosshairs
  svg.append(
    svgEl("line", { x1: padX - 18, y1: H / 2, x2: W - padX + 18, y2: H / 2, stroke: "#eceae4", "stroke-width": 0.8 }),
    svgEl("line", { x1: W / 2, y1: padY - 12, x2: W / 2, y2: H - padY + 12, stroke: "#eceae4", "stroke-width": 0.8 })
  );

  // Brush drag layer (background capture)
  const bg = svgEl("rect", { x: 0, y: 0, width: W, height: H, fill: "transparent", cursor: "crosshair" });
  const brushRect = svgEl("rect", { fill: "rgba(17,17,16,0.06)", stroke: INK, "stroke-dasharray": "4,3", "stroke-width": 1, hidden: "true", "pointer-events": "none" });
  svg.append(bg);

  const pts = space.points;
  const brushSet = mapBrushIds ? new Set(mapBrushIds) : null;
  const ordered = pts.slice().sort((a, b) => Number(a.active) - Number(b.active) || a.period_comments - b.period_comments);
  let activeCount = 0;

  ordered.forEach(p => {
    const isHit = p.active && !p.excluded;
    if (isHit) activeCount++;
    const inBrush = !brushSet || brushSet.has(p.id);
    const isSel = state.inspect === p.id;
    const fill = isHit
      ? (topicColorMode === "topic" ? (TOPIC_COLORS[p.topic] || "#6e6d68") : (COL[p.side] || INK))
      : "#d4d2cb";
    const r = isHit ? (3.2 + Math.min(10.5, Math.sqrt(Math.max(1, p.period_comments)) * 0.7)) : 2.3;
    const opacity = isSel ? 1 : (isHit ? (inBrush ? 0.82 : 0.18) : 0.36);

    const dot = svgEl("circle", {
      cx: xOf(p.x).toFixed(1),
      cy: yOf(p.y).toFixed(1),
      r: (isSel ? r + 1.5 : r).toFixed(1),
      fill,
      opacity,
      stroke: isSel ? INK : "#ffffff",
      "stroke-width": isSel ? 2.0 : 0.8,
      class: "map-dot" + (isSel ? " selected-thread" : "")
    });
    const tLabel = p.translation ? `${p.translation}\n` : "";
    const top2Txt = (p.top2 || []).map(([tid, sh]) => `${TOPIC_SHORT[tid] || topicName(tid)} ${(sh * 100).toFixed(0)}%`).join(" / ");
    dot.addEventListener("pointermove", ev => tooltip(ev,
      `${tLabel}${p.title.slice(0, 88)}\n${SIDE_CN[p.side]} · ${topicName(p.topic)} · ${p.domain || "无域名"}\n窗口命中 ${p.period_comments} 条 / 全窗 ${p.comments} 条 · 置信度 ${(p.confidence * 100).toFixed(1)}%\n主分布：${top2Txt}\n点击锁定该帖时间线贡献`
    ));
    dot.addEventListener("pointerleave", hideTip);
    dot.onclick = ev => {
      ev.stopPropagation();
      hideTip();
      commit({ inspect: state.inspect === p.id ? "" : p.id, side: p.side });
    };
    svg.append(dot);
  });

  // Centroid labels with lightweight collision nudging
  const centroids = (space.centroids || []).map(c => ({
    ...c,
    sx: xOf(c.x),
    sy: yOf(c.y),
    label: `T${c.id} ${TOPIC_SHORT[c.id] || c.name.slice(0, 4)}`,
  }));
  centroids.sort((a, b) => a.sy - b.sy);
  for (let i = 0; i < centroids.length; i++) {
    for (let j = 0; j < i; j++) {
      if (Math.abs(centroids[i].sx - centroids[j].sx) < 72 && Math.abs(centroids[i].sy - centroids[j].sy) < 19) {
        centroids[i].sy = Math.min(H - 18, centroids[j].sy + 19);
      }
    }
  }
  centroids.forEach(c => {
    const isAct = state.topic === c.id;
    const lw = Math.max(58, c.label.length * 10.5 + 8);
    const lx = Math.max(lw / 2 + 4, Math.min(W - lw / 2 - 4, c.sx));
    const ly = Math.max(14, Math.min(H - 14, c.sy));
    const g = svgEl("g", { class: "map-centroid" + (isAct ? " active" : ""), role: "button", tabindex: "0" });
    g.append(
      svgEl("rect", { x: (lx - lw / 2).toFixed(1), y: (ly - 9).toFixed(1), width: lw, height: 17, fill: isAct ? INK : "rgba(255,255,255,0.92)", stroke: isAct ? INK : "#c9c6be", "stroke-width": 0.9 }),
      svgEl("text", { x: lx.toFixed(1), y: (ly + 3.2).toFixed(1), "text-anchor": "middle" }, c.label)
    );
    g.addEventListener("pointermove", ev => tooltip(ev, `T${c.id} ${c.name}\n该事件抽样帖 ${c.n} 篇（当前命中 ${c.active_n} 篇）\n点击按该话题筛选`));
    g.addEventListener("pointerleave", hideTip);
    g.onclick = ev => {
      ev.stopPropagation();
      hideTip();
      commit({ topic: state.topic === c.id ? -1 : c.id, inspect: "" });
    };
    g.addEventListener("keydown", ev => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); g.onclick(ev); } });
    svg.append(g);
  });

  svg.append(brushRect);

  // Pointer brushing on empty map area
  const svgPoint = ev => {
    const rect = svg.getBoundingClientRect();
    return {
      x: ((ev.clientX - rect.left) / rect.width) * W,
      y: ((ev.clientY - rect.top) / rect.height) * H,
    };
  };
  bg.addEventListener("pointerdown", ev => {
    if (ev.button !== 0) return;
    const pt = svgPoint(ev);
    mapDrag = { x0: pt.x, y0: pt.y, x1: pt.x, y1: pt.y };
    bg.setPointerCapture(ev.pointerId);
    brushRect.removeAttribute("hidden");
    brushRect.setAttribute("x", String(pt.x));
    brushRect.setAttribute("y", String(pt.y));
    brushRect.setAttribute("width", "0");
    brushRect.setAttribute("height", "0");
  });
  bg.addEventListener("pointermove", ev => {
    if (!mapDrag) return;
    const pt = svgPoint(ev);
    mapDrag.x1 = Math.max(0, Math.min(W, pt.x));
    mapDrag.y1 = Math.max(0, Math.min(H, pt.y));
    brushRect.setAttribute("x", String(Math.min(mapDrag.x0, mapDrag.x1)));
    brushRect.setAttribute("y", String(Math.min(mapDrag.y0, mapDrag.y1)));
    brushRect.setAttribute("width", String(Math.abs(mapDrag.x1 - mapDrag.x0)));
    brushRect.setAttribute("height", String(Math.abs(mapDrag.y1 - mapDrag.y0)));
  });
  bg.addEventListener("pointerup", () => {
    if (!mapDrag) return;
    const bx0 = Math.min(mapDrag.x0, mapDrag.x1), bx1 = Math.max(mapDrag.x0, mapDrag.x1);
    const by0 = Math.min(mapDrag.y0, mapDrag.y1), by1 = Math.max(mapDrag.y0, mapDrag.y1);
    mapDrag = null;
    brushRect.setAttribute("hidden", "true");
    if (bx1 - bx0 < 8 && by1 - by0 < 8) {
      if (mapBrushIds) { mapBrushIds = null; renderTopicMap(); }
      return;
    }
    const hits = pts.filter(p => {
      const px = xOf(p.x), py = yOf(p.y);
      return p.active && !p.excluded && px >= bx0 && px <= bx1 && py >= by0 && py <= by1;
    });
    mapBrushIds = hits.map(p => p.id);
    renderTopicMap();
  });

  host.replaceChildren(svg);

  // Brush summary bar
  clearBtn.hidden = !mapBrushIds;
  if (mapBrushIds) {
    const selectedPts = pts.filter(p => brushSet.has(p.id));
    const libN = selectedPts.filter(p => p.side === "Liberal").length;
    const conN = selectedPts.filter(p => p.side === "Conservative").length;
    const comSum = selectedPts.reduce((acc, p) => acc + p.period_comments, 0);
    const topicCnt = {};
    selectedPts.forEach(p => { topicCnt[p.topic] = (topicCnt[p.topic] || 0) + 1; });
    const topT = Object.entries(topicCnt).sort((a, b) => b[1] - a[1])[0];
    const hottest = selectedPts.slice().sort((a, b) => b.period_comments - a.period_comments)[0];
    const infoSpan = element("span", "", selectedPts.length
      ? `已框选 ${selectedPts.length} 篇帖（自由 ${libN} / 保守 ${conN} · 合计 ${fmt(comSum)} 条评论${topT ? ` · 主议题：${topicName(Number(topT[0]))}` : ""}）`
      : "框选区域内没有当前筛选命中的帖子。");
    const acts = element("span", "brush-summary-actions");
    if (hottest) {
      const lockBtn = element("button", "editorial-link", "锁定框内最热帖");
      lockBtn.type = "button";
      lockBtn.onclick = () => commit({ inspect: hottest.id, side: hottest.side });
      acts.append(lockBtn);
    }
    const clr = element("button", "editorial-link", "清除");
    clr.type = "button";
    clr.onclick = () => { mapBrushIds = null; renderTopicMap(); };
    acts.append(clr);
    brushBox.replaceChildren(infoSpan, acts);
    brushBox.hidden = false;
  } else {
    brushBox.hidden = true;
  }

  const tsMeta = meta?.topic_space;
  text("topic-map-note", `当前事件共 ${pts.length} 篇抽样帖（活跃命中 ${activeCount} 篇，灰点为未命中或已移掉）· 拖拽空白处框选 · 投影：${tsMeta?.method || "t-SNE"}`);
}

function renderTopicWeights() {
  const tsMeta = meta?.topic_space;
  const ta = meta?.topic_audit;
  if (!tsMeta) return;
  const activeTid = activeWeightTopicId();
  text("weight-heading", `T${activeTid} ${topicName(activeTid)} · 特征词权重`);
  text("model-quality-badge", `k=${ta?.selected || 10} · 双种子 Jaccard 1.000 · 轮廓系数 ${Number(tsMeta.silhouette).toFixed(3)}`);

  byId("weight-topic-tabs").replaceChildren(...Object.keys(tsMeta.topic_terms).map(Number).sort((a, b) => a - b).map(tid => {
    const b = element("button", "wt-tab" + (tid === activeTid ? " active" : ""), `T${tid} ${TOPIC_SHORT[tid] || topicName(tid)}`);
    b.type = "button";
    b.onclick = () => commit({ topic: tid, inspect: "" });
    return b;
  }));

  const terms = tsMeta.topic_terms[String(activeTid)] || [];
  byId("topic-weights").replaceChildren(...terms.map(item => {
    const b = element("button", "weight-row");
    b.type = "button";
    b.title = `NMF 归一化权重 ${item.weight.toFixed(3)} · 点击跳转「03 同题用词与情绪」查语境`;
    const track = element("span", "weight-track");
    const fill = element("span", "weight-fill");
    fill.style.width = Math.max(2, item.weight * 100) + "%";
    fill.style.background = topicColorMode === "topic" ? (TOPIC_COLORS[activeTid] || "#3d3c39") : "#3d3c39";
    track.append(fill);
    b.append(element("span", "weight-word", item.word), track, element("span", "weight-val", item.weight.toFixed(2)));
    b.onclick = () => facetCommit({
      panel: "words",
      topic: activeTid,
      token: item.word,
      mode: item.word.includes(" ") ? "phrases" : "words",
      lo: -7,
      hi: 7
    });
    return b;
  }));

  const simRow = (tsMeta.topic_similarity || [])[activeTid - 1] || [];
  const nearest = simRow
    .map((v, idx) => ({ tid: idx + 1, sim: v }))
    .filter(x => x.tid !== activeTid)
    .sort((a, b) => b.sim - a.sim)
    .slice(0, 3);
  byId("topic-neighbors").replaceChildren(
    element("span", "", "词空间最近邻："),
    ...nearest.map(x => {
      const nb = element("button", "", `T${x.tid} ${TOPIC_SHORT[x.tid]} (${x.sim.toFixed(2)})`);
      nb.type = "button";
      nb.onclick = () => commit({ topic: x.tid, inspect: "" });
      return nb;
    })
  );
}

function renderDomainPanel() {
  const dom = data.domains;
  if (!dom) return;
  const st = dom.stats;
  byId("domain-stats").replaceChildren(
    (() => { const d = element("div", "dom-stat"); d.append(element("span", "", "自由派域名"), element("strong", "", fmt(st.liberal_domains))); return d; })(),
    (() => { const d = element("div", "dom-stat"); d.append(element("span", "", "保守派域名"), element("strong", "", fmt(st.conservative_domains))); return d; })(),
    (() => { const d = element("div", "dom-stat"); d.append(element("span", "", "双方共有"), element("strong", "", fmt(st.overlap_domains))); return d; })(),
    (() => { const d = element("div", "dom-stat highlight"); d.append(element("span", "", "Jaccard 重合"), element("strong", "", (st.jaccard * 100).toFixed(1) + "%")); return d; })()
  );

  const chart = byId("domain-chart");
  const groups = SIDES.map(side => {
    const rows = dom[side] || [];
    const total = side === "Liberal" ? st.liberal_shares : st.conservative_shares;
    const maxS = Math.max(1, ...rows.map(r => r.shares));
    const sec = element("div", "domain-group");
    const hd = element("div", "domain-group-head");
    const titleSpan = element("span", "");
    titleSpan.append(element("i", "legend-dot " + side.toLowerCase()), sideFull(side) + " Top 10");
    hd.append(titleSpan, element("small", "", `共 ${fmt(total)} 篇分享帖`));
    sec.append(hd);

    if (!rows.length) {
      sec.append(element("p", "empty-analysis", "当前筛选范围内无该社区分享记录。"));
    } else {
      rows.forEach(item => {
        const isSel = state.domain === item.domain;
        const b = element("button", "domain-row " + side.toLowerCase() + (isSel ? " selected" : ""));
        b.type = "button";
        b.title = `${item.domain} · 分享 ${item.shares} 篇（${pct(item.shares, total)}）· 样本评论 ${item.comments} 条${item.shared ? " · 双方共有媒体源" : ""}\n点击按该媒体源联动筛选全站`;
        const nw = element("span", "domain-name-wrap");
        nw.append(element("span", "domain-name", item.domain));
        if (item.shared) nw.append(element("span", "shared-badge", "共有"));
        const bar = element("span", "domain-bar");
        const fill = element("span", "domain-fill");
        fill.style.width = Math.max(2, (item.shares / maxS) * 100) + "%";
        bar.append(fill);
        b.append(nw, bar, element("span", "domain-val", `${item.shares} · ${pct(item.shares, total)}`));
        b.onclick = () => commit({ domain: state.domain === item.domain ? "" : item.domain, inspect: "" });
        sec.append(b);
      });
    }
    return sec;
  });
  chart.replaceChildren(...groups);
  text("domain-note", "基于事件窗完整新闻分享库（非仅抽样评论帖）计算；点击任意域名可联动筛选时间线、语义散点图、用词与回复。注：自由派分享总量较小，跨组对比须同时关注绝对篇数。");
}

function showDomains() {
  const dom = data.domains;
  if (!dom) return;
  const rows = (dom.all_rows || []).map(r => {
    const isSel = state.domain === r.domain;
    const b = element("button", "detail-row" + (isSel ? " selected" : ""));
    b.type = "button";
    b.append(
      element("strong", "", r.domain + (r.shared ? "（双方共有）" : "")),
      element("span", "", `自由派分享 ${fmt(r.Liberal)} 篇 · 保守派分享 ${fmt(r.Conservative)} 篇`)
    );
    b.onclick = () => { closeDrawer(); commit({ domain: state.domain === r.domain ? "" : r.domain, inspect: "" }); };
    return b;
  });
  const intro = element("p", "", `当前范围内自由派共有 ${fmt(dom.stats.liberal_domains)} 个域名、保守派 ${fmt(dom.stats.conservative_domains)} 个域名，交集 ${fmt(dom.stats.overlap_domains)} 个（Jaccard ${(dom.stats.jaccard * 100).toFixed(1)}%）。以下按双派合计分享量展示前 60 个域名。`);
  openDrawer("MEDIA SOURCES", "全部新闻媒体源与重合列表", [intro, ...rows]);
}

function renderPair() {
  const pairs = data.network.pairs;
  const tabsBox = byId("pair-tabs"), box = byId("pair-preview");
  if (activePairIdx >= pairs.length) activePairIdx = 0;
  const pair = pairs[activePairIdx];
  byId("pair-more").disabled = !pair;

  if (!pair) {
    tabsBox.hidden = true;
    box.replaceChildren(element("p", "empty-analysis", "当前范围暂无符合条件的直接父子回复对话。可切换时间到全 15 天或调整筛选条件。"));
    return;
  }

  if (pairs.length > 1) {
    tabsBox.hidden = false;
    tabsBox.replaceChildren(...pairs.slice(0, 4).map((p, idx) => {
      const t = element("button", "pair-tab" + (idx === activePairIdx ? " active" : ""), "对话 " + (idx + 1) + " · " + p.n + " 条");
      t.type = "button";
      t.onclick = () => { activePairIdx = idx; renderPair(); renderNetworkGraph(); };
      return t;
    }));
  } else {
    tabsBox.hidden = true;
  }

  const head = element("div", "dyad-header");
  const left = element("div", "dyad-user");
  const r0 = pair.replies[0];
  const histA = r0.source === pair.a ? r0.source_history : r0.target_history;
  const histB = r0.source === pair.b ? r0.source_history : r0.target_history;
  const codeA = element("code", ""); codeA.append(element("i", "legend-dot " + pair.group_a.toLowerCase()), pair.a);
  left.append(
    codeA,
    element("span", "", SIDE_CN[pair.group_a] + " · 历史发帖 自由/保守 " + histA[0] + "/" + histA[1])
  );
  const arrows = element("div", "dyad-arrows");
  arrows.append(
    element("span", "", pair.ab + " 次 →"),
    element("span", "", "← " + pair.ba + " 次")
  );
  const right = element("div", "dyad-user right");
  const codeB = element("code", ""); codeB.append(element("i", "legend-dot " + pair.group_b.toLowerCase()), pair.b);
  right.append(
    codeB,
    element("span", "", SIDE_CN[pair.group_b] + " · 历史发帖 自由/保守 " + histB[0] + "/" + histB[1])
  );
  head.append(left, arrows, right);

  const metaNote = element("p", "panel-note", "发生于 " + sideFull(pair.community) + " · 原帖话题：" + topicName(pair.topic) + " · 两人共往返 " + pair.n + " 条直接回复");
  metaNote.style.marginBottom = "10px";

  const shorten = s => {
    const clean = String(s || "").replace(/\s+/g, " ").trim();
    return clean.length > 260 ? clean.slice(0, 256).replace(/\s+\S*$/, "") + "…" : clean;
  };

  const cards = pair.replies.slice(0, 2).map(turn => {
    const card = element("article", "transcript-card");
    const parentMeta = element("div", "turn-meta");
    parentMeta.append(turn.date + " · 原评论 · ", element("b", turn.target_group.toLowerCase(), turn.target + "（" + SIDE_CN[turn.target_group] + "）"));
    const parentBody = element("p", "turn-body");
    appendFormattedText(parentBody, shorten(turn.parent));
    parentBody.title = turn.parent;

    const replyBox = element("div", "turn-reply " + turn.source_group.toLowerCase());
    const childMeta = element("div", "turn-meta");
    childMeta.append("直接回复 · ", element("b", turn.source_group.toLowerCase(), turn.source + "（" + SIDE_CN[turn.source_group] + "）"));
    const childBody = element("p", "turn-body");
    appendFormattedText(childBody, shorten(turn.child));
    childBody.title = turn.child;
    replyBox.append(childMeta, childBody);

    card.append(parentMeta, parentBody, replyBox);
    return card;
  });

  box.replaceChildren(metaNote, head, ...cards);
}

/* ─── ACTIVE FILTER CHIPS ─── */
function renderFilters() {
  const box = byId("active-filters");
  const labels = {
    token: "词：" + state.token,
    sentiment: "情绪：" + EMOTION_CN[state.sentiment],
    direction: directionName(state.direction),
    author: "回复人：" + state.author,
    target: "对象：" + state.target,
    user: "相关用户：" + state.user,
    location: "社区：" + (SIDE_CN[state.location] || ""),
    domain: "来源：" + state.domain
  };
  const chips = [];
  const exList = data.excluded_list || (data.excluded ? [data.excluded] : []);
  exList.forEach(item => {
    const shortTitle = (item.translation || item.title || item.id).slice(0, 14) + ((item.translation || item.title || "").length > 14 ? "…" : "");
    const rm = element("button", "filter-chip exclude-chip", "已移掉：" + shortTitle + " ×");
    rm.type = "button";
    rm.title = "点击放回该帖：" + item.title;
    rm.onclick = () => {
      const next = excludedIds().filter(id => id !== item.id).join(",");
      commit({ exclude: next, inspect: "" });
    };
    chips.push(rm);
  });
  FACET_KEYS.filter(k => state[k]).forEach(k => {
    const b = element("button", "filter-chip", labels[k] + " ×");
    b.type = "button";
    b.onclick = () => commit({ [k]: "", ...(k === "author" ? { target: "" } : {}), inspect: "" });
    chips.push(b);
  });
  if (state.inspect) {
    const post = element("button", "filter-chip", "已锁定单篇帖子 ×");
    post.type = "button";
    post.onclick = () => commit({ inspect: "" });
    chips.push(post);
  }
  if (hasFacets() || state.inspect) {
    const clear = element("button", "editorial-link", "清除分析筛选");
    clear.type = "button";
    clear.onclick = () => commit({ ...CLEAR_FACETS, inspect: "" });
    chips.push(clear);
  }
  box.replaceChildren(...chips);
  box.hidden = !chips.length;
}

function renderFindings() {
  document.querySelectorAll(".finding-btn").forEach(b => {
    const f = FINDINGS[b.dataset.finding];
    if (!f) return;
    const match = state.panel === f.panel && state.event === f.event
      && (f.panel === "phase" || (state.lo === f.lo && state.hi === f.hi))
      && state.topic === f.topic && (f.token ? state.token === f.token : !state.token)
      && !state.domain;
    b.classList.toggle("active", match);
  });
}

/* ─── MASTER RENDER ─── */
function render() {
  if (!data) return;
  const single = state.lo === state.hi, dateRange = rangeLabel();
  const exList = data.excluded_list || (data.excluded ? [data.excluded] : []);
  const rmHereList = data.removed_here_list || (data.removed_here ? [data.removed_here] : []);
  const removed = exList.length > 0;
  const showRemoved = !!(rmHereList.length && !data.inspected);

  document.body.dataset.activePanel = state.panel;
  document.body.classList.toggle("removed", !!removed);
  document.body.classList.toggle("removed-current", showRemoved);

  document.querySelectorAll(".events [data-event]").forEach(b => {
    const on = b.dataset.event === state.event;
    b.classList.toggle("active", on);
    b.setAttribute("aria-pressed", String(on));
  });
  document.querySelectorAll(".analysis-tabs [data-panel]").forEach(b => {
    const on = b.dataset.panel === state.panel;
    b.classList.toggle("active", on);
    b.setAttribute("aria-pressed", String(on));
  });
  document.querySelectorAll("[data-metric]").forEach(b => {
    const on = b.dataset.metric === state.metric;
    b.classList.toggle("chosen", on);
    b.setAttribute("aria-pressed", String(on));
  });

  // Upper timeline stays visible across ALL 4 panels (compact full-width mode on phase desk).
  byId("upper-views").hidden = false;
  byId("overview-panel").hidden = state.panel !== "overview";
  byId("phase-panel").hidden = state.panel !== "phase";
  byId("words-panel").hidden = state.panel !== "words";
  byId("replies-panel").hidden = state.panel !== "replies";
  byId("model-panel").hidden = state.panel !== "model";

  const timeEl = byId("edition-date");
  timeEl.dateTime = data.dates[state.lo + 7];
  timeEl.textContent = single
    ? dayLabel(data.dates[state.lo + 7], true) + "　星期" + "日一二三四五六"[new Date(data.dates[state.lo + 7] + "T12:00:00").getDay()]
    : data.dates[state.lo + 7].replaceAll("-", "/") + " — " + data.dates[state.hi + 7].replaceAll("-", "/");

  text("selected-date", single && state.lo === 0 ? data.event.label : dateRange);
  text("scope-note", state.topic >= 0 ? "话题：" + topicName(state.topic) : "全部新闻话题");

  text("timeline-heading", data.event.name + "前后 15 日" + METRICS[state.metric]);
  text("scale-toggle", state.same ? "统一刻度" : "独立刻度");
  byId("scale-toggle").setAttribute("aria-pressed", String(state.same));
  text("range-label", state.panel === "phase"
    ? (state.sym && data.phase_symmetric ? "对称前后各 6 日" : "事前 7 日 vs 事后 7 日")
    : dateRange);
  byId("all-dates").disabled = state.lo === -7 && state.hi === 7;
  text("timeline-note", state.panel === "phase"
    ? (state.sym && data.phase_symmetric ? "斜纹为对称剔除日 · 与下方对比表共享事件与剔除状态" : "淡赭为事前、淡绿为事后 · 点选或拖选日期可切换下钻")
    : state.metric === "shares"
      ? "全库分享帖 · 无记录为原库缺失日"
      : state.metric === "weighted"
        ? "按抽样概率倒数（1/p）加权估算 · 仅供宏观量级参考"
        : hasFacets()
          ? "深色为命中 · 浅色为同题背景" + (removed ? " · 虚线为移掉前" : "")
          : data.inspected
            ? "黑条为所选单帖每日贡献"
            : removed
              ? "斜纹虚线为移掉前原始数量"
              : state.topic >= 0
                ? "灰框为全话题背景 · 点选或拖选日期"
                : "点选或拖选日期 · 上为自由派，下为保守派");

  text("concentration-heading", hasFacets() ? "命中评论的帖子占比" : "单帖评论占比");
  text("topics-heading", "新闻话题分布");
  text("context-heading", data.inspected ? "所选帖子原句" : "评论原句");

  byId("undo").disabled = !undoStack.length;
  byId("reset").disabled = JSON.stringify(state) === JSON.stringify(DEFAULT);
  const panelNames = { overview: "讨论概览", phase: "事件前后变化", words: "同题用词与情绪", replies: "跨派别回复", model: "主题与媒体源" };
  text("status", exList.length ? "已移掉 " + exList.length + " 篇热帖 · " + panelNames[state.panel] : panelNames[state.panel]);

  renderFindings();
  renderLeadCopy();
  renderFilters();
  renderConcentration();
  renderTopics();
  renderExamples();
  if (state.panel === "phase") renderPhase();
  if (state.panel === "words") { renderEmotion(); renderWordPlot(); renderWordContext(); }
  if (state.panel === "replies") renderNetwork();
  if (state.panel === "model") renderModelPanel();
  drawTimeline();
}

/* ─── SLIDE-OVER EDITORIAL DOSSIER DRAWER ─── */
function openDrawer(kicker, title, children) {
  text("drawer-kicker", kicker);
  text("drawer-title", title);
  byId("drawer-content").replaceChildren(...children);
  byId("drawer-backdrop").hidden = false;
  byId("drawer").hidden = false;
  document.body.style.overflow = "hidden";
  byId("close-drawer").focus();
}
function closeDrawer() {
  byId("drawer-backdrop").hidden = true;
  byId("drawer").hidden = true;
  document.body.style.overflow = "";
}

function showMethodology() {
  const sa = meta?.sentiment_audit;
  const ta = meta?.topic_audit;
  const vText = sa
    ? `120 条分层样本复核结果：总体精确一致率 ${(sa.exact_agreement_rate * 100).toFixed(1)}%（${sa.exact_agreement}/${sa.total}），排除混合/语境不足后的三类一致率 ${(sa.clear_agreement_rate * 100).toFixed(1)}%（${sa.clear_agreement}/${sa.clear_total}）。其中 VADER 负面精确率 ${(sa.by_vader_class.negative.precision * 100).toFixed(1)}%、中性 ${(sa.by_vader_class.neutral.precision * 100).toFixed(1)}%、正面仅 ${(sa.by_vader_class.positive.precision * 100).toFixed(1)}%。反讽辱骂（如 “brainwashed clown” 被判正面）及制度陈述均存在显著误差，因此界面将情绪标注显式标为「VADER 自动」。`
    : "情绪由 VADER 按 ±0.05 阈值自动判定，因政治评论常见反讽与引用，存在显著误差。";
  const tText = ta
    ? `采用改进版 TF-IDF + NMF（k=${ta.selected}，双随机种子 Jaccard=1.0000，簇间平均重叠 0.0019），通过域名级 10-word 滑动窗口去重消除晚抓取网站推荐侧栏噪声，并补充口语泛词停用词消除泛词退化簇，得到 10 个命名议题及未归类项。`
    : "10 个新闻话题及未归类项由 NMF 主题模型基于原新闻正文训练得到。";

  openDrawer("METHODOLOGY & DATA NOTES", "数据来源与统计口径说明", [
    element("p", "", "本系统对比美国 Reddit 自由派社区（r/Liberal）与保守派社区（r/Conservative）在 2020 年美国大选（10/27–11/10）与 2021 年国会大厦事件（12/30–1/13）两个 15 天窗口内的讨论变化，所有日期按美国东部自然日统计。"),
    element("h3", "", "1. 数据集版本与逆概率加权"),
    element("p", "", "课程题库链接指向 Reddit Ideology Database v1，本项目实际采用同源官方更新版 v2（SHA-256: 034ccf05…a14，226,010 条新闻分享记录），并与 Arctic Shift 历史档案联合匹配真实父子评论树。评论抓取方面，r/Liberal 有评论的匹配帖全取；r/Conservative 每天最多随机抽取 8 篇，原始条数不可直接比较。时间线提供「加权估算」口径（按 1/p 逆抽样概率加权），仅供宏观量级参考。"),
    element("h3", "", "2. 主题建模与词频统一口径"),
    element("p", "", tText + " 评论继承所在新闻帖的主话题（存在跨题跑题误差，已在分析路径中核实说明）。单词与连续双词政治短语使用前后端完全统一的停用词与正则抽取，均按每 1,000 条评论的命中率折算并按平滑对数优势比排序（单词 ≥20 条且 ≥5 人；双词短语 ≥6 条且 ≥4 人）。"),
    element("h3", "", "3. VADER 情感误差实测"),
    element("p", "", vText),
    element("h3", "", "4. 跨派别直接回复与 0 跨派三重混杂"),
    element("p", "", "仅统计同帖内真实父子直接回复，并回查双方事件前 60 天在这两个社区的历史发言（合计 ≥5 条且单侧占比达到设定门槛，默认 ≥80%，可切换 ≥70%/≥90%）。观察到 r/Conservative 跨派为 0/356 条，受三重结构混杂影响：① 保守派联合抽样率极低（每日抽 8 篇 × 回复再抽 24%，不足 1%）；② 大选与国会期间大量帖子开启 Flaired Users Only 准入限制；③ 历史立场仅检索 r/Liberal 与 r/Conservative，未纳入 r/politics、r/democrats，致使大批用户因历史 <5 条被剔除。因此该 0 值不可简单解读为社区封闭程度。"),
    element("h3", "", "5. 「移掉此帖对照」"),
    element("p", "", "支持连续移掉 1 至 10 篇热帖，按帖子唯一编号固定扣除它在全部日期产生的评论，检验宏观峰值或高频用词差距是否仅由少数爆款驱动。新闻分享帖总量保持原库口径不变。"),
    element("p", "", "原始资料来源：Reddit Ideology Database v2（Ravi & Vela, 2023）与 Arctic Shift 历史档案。")
  ]);
}

function showPosts() {
  const rows = data.groups.map(g => {
    const b = element("button", "detail-row" + (g.id === state.inspect ? " selected" : ""));
    b.type = "button";
    b.append(
      element("strong", "", fmt(g.count) + " 条评论 · " + topicName(g.topic) + (g.domain ? " · " + g.domain : "")),
      element("span", "", g.translation ? g.translation + "（" + g.title + "）" : g.title)
    );
    b.onclick = () => { closeDrawer(); commit({ inspect: g.id }); };
    return b;
  });
  if (!rows.length) rows.push(element("p", "", "当前范围内没有样本帖子。"));
  if (state.inspect) {
    const clear = element("button", "editorial-link", "取消选中单篇帖子");
    clear.type = "button";
    clear.onclick = () => { closeDrawer(); commit({ inspect: "" }); };
    rows.unshift(clear);
  }
  openDrawer("THREAD LIST", sideFull(state.side) + " · " + rangeLabel() + " 的全部帖子", rows);
}

function showTopics() {
  const rows = data.topics.map(t => {
    const b = element("button", "detail-row" + (t.id === state.topic ? " selected" : ""));
    b.type = "button";
    b.append(
      element("strong", "", t.name),
      element("span", "", "自由派 " + fmt(t.Liberal) + " 条 · 保守派 " + fmt(t.Conservative) + " 条")
    );
    b.onclick = () => { closeDrawer(); commit({ topic: t.id, inspect: "" }); };
    return b;
  });
  const clear = element("button", "detail-row" + (state.topic === -1 ? " selected" : ""));
  clear.type = "button";
  clear.append(element("strong", "", "查看全部新闻话题"), element("span", "", "取消话题筛选，回到完整范围"));
  clear.onclick = () => { closeDrawer(); commit({ topic: -1, inspect: "" }); };
  openDrawer("ALL TOPICS", "选择新闻话题", [clear, ...rows]);
}

function showExamples(fromWords = false) {
  const source = fromWords ? data.text_analysis.examples : data.examples;
  const nodes = [];
  SIDES.forEach(c => {
    nodes.push(element("h3", c.toLowerCase(), sideFull(c) + (fromWords && state.token ? " · 含“" + state.token + "”" : "")));
    if (!source[c].length) nodes.push(element("p", "", "当前条件下暂无评论。"));
    source[c].forEach(item => {
      const q = element("div", "detail-quote " + c.toLowerCase());
      const metaLine = item.date + " · " + topicName(item.topic) + (item.sentiment && EMOTION_CN[item.sentiment] ? " · VADER 自动：" + EMOTION_CN[item.sentiment] : "");
      const body = element("p", "");
      appendFormattedText(body, item.full, item.highlight || "");
      q.append(element("small", "", metaLine), body);
      nodes.push(q);
    });
  });
  openDrawer("VERBATIM COMMENTS", fromWords && state.token ? "含关键词“" + state.token + "”的真实评论" : "当前范围的真实评论原句", nodes);
}

function showLead() {
  if (!detailPost) return;
  const g = detailPost;
  const nodes = [];
  if (g.translation) nodes.push(element("p", "", "中文译题：" + g.translation));
  nodes.push(element("p", "", "英文原标题：" + g.title));
  nodes.push(element("p", "", "社区：" + sideFull(g.side) + " · 所属话题：" + topicName(g.topic) + " · 报道来源：" + (g.domain || "未记录")));
  openDrawer("THREAD DETAIL", "帖子原文信息", nodes);
}

function showPair(pair) {
  if (!pair) return;
  const nodes = [element("p", "", "发生于 " + sideFull(pair.community) + " · 原帖话题：" + topicName(pair.topic) + " · 两人共往返 " + pair.n + " 条直接回复")];
  const actions = element("div", "dialog-actions");
  [[pair.a, pair.b, pair.ab], [pair.b, pair.a, pair.ba]].forEach(([source, target, n]) => {
    if (!n) return;
    const btn = element("button", "editorial-link", "只看 " + source + " → " + target + "（" + n + " 条）");
    btn.type = "button";
    btn.onclick = () => {
      closeDrawer();
      facetCommit({ author: source, target, user: "", direction: state.direction || "", location: pair.community, side: pair.community });
    };
    actions.append(btn);
  });
  nodes.push(actions);
  for (const r of pair.replies) {
    const card = element("div", "detail-quote " + r.source_group.toLowerCase());
    const p1 = element("p", ""); appendFormattedText(p1, r.parent);
    const p2 = element("p", ""); appendFormattedText(p2, r.child);
    card.append(
      element("small", "", r.date + " · 原评论：" + r.target + "（" + SIDE_CN[r.target_group] + "，历史 自由/保守 " + r.target_history.join("/") + "）"),
      p1,
      element("small", "", "直接回复：" + r.source + "（" + SIDE_CN[r.source_group] + "，历史 自由/保守 " + r.source_history.join("/") + "）"),
      p2
    );
    nodes.push(card);
  }
  openDrawer("FULL TRANSCRIPT", "完整来回对话 · " + pair.a + " 与 " + pair.b, nodes);
}

function showNetwork() {
  const n = data.network, nodes = [];
  nodes.push(element("p", "", "当前范围能判断双方立场的直接回复共 " + n.eligible + " 条，其中跨派回复 " + n.cross + " 条（" + pct(n.cross, n.eligible)
    + "）。按同帖内有向用户对去重后为 " + n.unique_cross_directions + "/" + n.unique_directions + "；跨派无向用户对共 " + n.unique_cross_pairs + " 对。"));
  if (n.funnel?.total) {
    const f = n.funnel.total;
    nodes.push(element("p", "", `样本漏斗：全部直接回复 ${fmt(f.all)} 条 → 抽取查询历史 ${fmt(f.sampled)} 条（未抽样 ${fmt(f.unsampled)} 条）→ 历史不足 <5 条剔除 ${fmt(f.insufficient)} 条、混合立场 ${fmt(f.mixed)} 条 → 最终可判定双方立场 ${fmt(f.eligible)} 条。`));
  }
  const dirs = element("div", "dialog-actions");
  ["cross", ...SIDES.flatMap(a => SIDES.map(b => a + ">" + b))].forEach(d => {
    const btn = element("button", "editorial-link", directionName(d));
    btn.type = "button";
    btn.onclick = () => { closeDrawer(); facetCommit({ direction: d, author: "", target: "", user: "" }); };
    dirs.append(btn);
  });
  nodes.push(dirs);
  if (n.ranking.length) {
    nodes.push(element("h3", "", "匿名用户完整排名（按发出回复数）"));
    n.ranking.forEach(r => {
      const b = element("button", "detail-row");
      b.type = "button";
      b.append(element("strong", "", "第 " + r.rank + " 名 · " + r.id + "（" + SIDE_CN[r.group] + "）"),
        element("span", "", "发出 " + r.n + " 次回复 · 涉及 " + r.others + " 位对象"));
      b.onclick = () => { closeDrawer(); facetCommit({ author: r.id, target: "", user: "", direction: state.direction || "cross" }); };
      nodes.push(b);
    });
  }
  nodes.push(element("h3", "", "所有直接来回对话"));
  if (!n.pairs.length) nodes.push(element("p", "", "当前范围内没有符合条件的回复对话。"));
  n.pairs.forEach(pair => {
    const b = element("button", "detail-row");
    b.type = "button";
    b.append(element("strong", "", pair.a + " 与 " + pair.b + " · 共 " + pair.n + " 条"),
      element("span", "", topicName(pair.topic) + " · 发生于 " + sideFull(pair.community)));
    b.onclick = () => showPair(pair);
    nodes.push(b);
  });
  openDrawer("REPLY AUDIT", "全部回复与去重核查", nodes);
}

function showNetworkTopics(sort = "count") {
  const qualified = r => r.n >= 50 && r.threads >= 5;
  const rows = [...data.network.topics].sort((a, b) => sort === "rate"
    ? (Number(qualified(b)) - Number(qualified(a)) || (qualified(a) && qualified(b) ? b.cross / b.n - a.cross / a.n : b.cross - a.cross) || b.n - a.n)
    : b.cross - a.cross || b.n - a.n);
  const controls = element("div", "dialog-actions");
  [["count", "按跨派回复条数排序"], ["rate", "按跨派占比排序"]].forEach(([key, name]) => {
    const btn = element("button", "editorial-link", name);
    btn.type = "button";
    btn.onclick = () => showNetworkTopics(key);
    controls.append(btn);
  });
  const nodes = [
    controls,
    element("p", "", "分母为双方均能判定立场的直接回复。少于 50 条或来自少于 5 篇帖的话题只作为小样本观察，不参与正式占比排名。"
      + (sort === "rate" && !rows.some(qualified) ? "（当前没有话题满足正式比例排序门槛。）" : ""))
  ];
  rows.forEach(r => {
    const b = element("button", "detail-row");
    b.type = "button";
    b.append(
      element("strong", "", r.name + " · 跨派 " + r.cross + " / " + r.n + "（" + pct(r.cross, r.n) + "）"),
      element("span", "", "来自 " + r.threads + " 篇帖" + (r.n < 50 || r.threads < 5 ? " · 样本较少" : ""))
    );
    b.onclick = () => { closeDrawer(); facetCommit({ topic: r.id, author: "", target: "", user: "" }); };
    nodes.push(b);
  });
  openDrawer("TOPICS × CROSS-TALK", "各新闻话题的跨派回复情况", nodes);
}

/* ─── TOOLTIP & TIMELINE POINTER / KEYBOARD INTERACTION ─── */
function tooltip(event, message) {
  const t = byId("tooltip");
  t.textContent = message;
  t.hidden = false;
  t.style.left = Math.min(event.clientX + 14, window.innerWidth - t.offsetWidth - 14) + "px";
  t.style.top = Math.min(event.clientY + 14, window.innerHeight - t.offsetHeight - 14) + "px";
}
function hideTip() { byId("tooltip").hidden = true; }

const timeline = byId("timeline-chart");
function timelineHit(e) {
  const r = timeline.getBoundingClientRect(), g = timelineGeometry(r.width, r.height);
  const day = Math.max(-7, Math.min(7, Math.floor((e.clientX - r.left - g.left) / g.step) - 7));
  const side = (e.clientY - r.top - g.topPad) < g.rowHeight ? "Liberal" : "Conservative";
  return { day, side };
}
timeline.addEventListener("pointerdown", e => {
  if (!data || e.button !== 0 || loading) return;
  const hit = timelineHit(e);
  drag = { start: hit.day, end: hit.day, side: hit.side };
  timeline.setPointerCapture(e.pointerId);
  hideTip();
  drawTimeline();
});
timeline.addEventListener("pointermove", e => {
  if (!data) return;
  const hit = timelineHit(e);
  hoverTimeline = hit;
  if (drag) { drag.end = hit.day; drawTimeline(); return; }
  drawTimeline();
  const cur = data.timeline.current[hit.side][hit.day + 7];
  const bef = data.timeline.before[hit.side][hit.day + 7];
  const unit = state.metric === "authors" ? " 人" : " 条";
  let msg = dayLabel(data.dates[hit.day + 7]) + " · " + sideFull(hit.side) + "\n";
  if (cur === null) msg += "原新闻库该日无记录";
  else {
    msg += METRICS[state.metric] + "：" + fmt(cur) + unit;
    if (bef !== null && bef !== cur && state.exclude) msg += "\n移掉热帖前：" + fmt(bef) + unit;
  }
  tooltip(e, msg);
});
timeline.addEventListener("pointerup", () => {
  if (!drag) return;
  const ended = drag;
  drag = null;
  hideTip();
  const next = { lo: Math.min(ended.start, ended.end), hi: Math.max(ended.start, ended.end), side: ended.side, inspect: "" };
  if (state.panel === "phase") next.panel = "overview";
  commit(next);
  drawTimeline();
});
timeline.addEventListener("pointercancel", () => { drag = null; drawTimeline(); });
timeline.addEventListener("pointerleave", () => { hoverTimeline = null; hideTip(); drawTimeline(); });
timeline.addEventListener("keydown", e => {
  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
  e.preventDefault();
  if (e.key === "Home" || e.key === "End") { const d = e.key === "Home" ? -7 : 7; commit({ lo: d, hi: d, inspect: "" }); return; }
  const d = e.key === "ArrowLeft" ? -1 : 1;
  if (e.shiftKey) {
    if (keyAnchor === null) { keyAnchor = state.lo; keyCursor = state.hi; }
    keyCursor = Math.max(-7, Math.min(7, keyCursor + d));
    commit({ lo: Math.min(keyAnchor, keyCursor), hi: Math.max(keyAnchor, keyCursor), inspect: "" }, { keyboard: true });
  } else {
    const day = Math.max(-7, Math.min(7, state.hi + d));
    commit({ lo: day, hi: day, inspect: "" });
  }
});

/* ─── GLOBAL CONTROL BINDINGS ─── */
document.querySelectorAll(".events [data-event]").forEach(b => b.onclick = () => {
  if (b.dataset.event !== state.event) {
    commit({ event: b.dataset.event, lo: 0, hi: 0, topic: -1, exclude: "", inspect: "", sym: false, ...CLEAR_FACETS });
  }
});
document.querySelectorAll(".metrics [data-metric]").forEach(b => b.onclick = () => {
  const m = b.dataset.metric;
  commit({ metric: m, ...(m !== "comments" && m !== "weighted" ? CLEAR_FACETS : {}) });
});
document.querySelectorAll(".analysis-tabs [data-panel]").forEach(b => b.onclick = () => commit({ panel: b.dataset.panel }));
document.querySelectorAll(".side-btn").forEach(b => b.onclick = () => commit({ side: b.dataset.side, inspect: "" }));

byId("scale-toggle").onclick = () => commit({ same: !state.same });
byId("all-dates").onclick = () => commit({ lo: -7, hi: 7, inspect: "" });
byId("toggle").onclick = () => {
  if (loading) return;
  const ids = excludedIds();
  if (data.selected && ids.length < 10) {
    commit({ exclude: [...ids, data.selected.id].join(","), inspect: "" });
  } else if (ids.length) {
    commit({ exclude: "", inspect: "" });
  }
};
byId("restore-excluded").onclick = () => { if (!loading) commit({ exclude: "", inspect: "" }); };
document.querySelectorAll(".finding-btn").forEach(b => b.onclick = () => {
  const f = FINDINGS[b.dataset.finding];
  if (f) { activePairIdx = 0; commit(f); }
});
document.querySelectorAll(".mode-btn").forEach(b => b.onclick = () => {
  commit({ mode: b.dataset.termMode });
});
byId("undo").onclick = () => {
  if (!undoStack.length) return;
  keyAnchor = keyCursor = null;
  const prev = undoStack.pop();
  const serverKeys = Object.keys(state).filter(k => !["same", "panel", "sym", "mode"].includes(k));
  const needsFetch = serverKeys.some(k => prev[k] !== state[k]);
  state = prev;
  if (needsFetch) refresh();
  else { saveURL(); render(); }
};
byId("reset").onclick = () => { activePairIdx = 0; commit(DEFAULT); };
byId("copy-link").onclick = async () => {
  try { await navigator.clipboard.writeText(location.href); text("status", "当前页面链接已复制"); }
  catch { window.prompt("复制当前分析链接", location.href); }
};
byId("show-posts").onclick = () => data && showPosts();
byId("all-topics").onclick = () => data && showTopics();
byId("words-all-topics").onclick = () => data && showTopics();
byId("phase-compare").onclick = () => commit({ panel: "phase" });
byId("phase-symmetric-toggle").onclick = () => commit({ sym: !state.sym });
byId("more-comments").onclick = () => data && showExamples(false);
byId("lead-post-title").onclick = () => showLead();
byId("word-search").onsubmit = e => {
  e.preventDefault();
  const word = byId("word-input").value.trim().toLowerCase().replace(/\s+/g, " ");
  if (word && !/^[\w' -]{1,80}$/.test(word)) { text("status", "请输入英文词或短语"); return; }
  facetCommit({ token: word, ...(word ? { mode: word.includes(" ") ? "phrases" : "words" } : {}) });
};
byId("clear-word").onclick = () => commit({ token: "", inspect: "" });
byId("emotion-scope").onclick = () => commit({ emotion_scope: state.emotion_scope === "all" ? "word" : "all" });
byId("word-more").onclick = () => data && showExamples(true);
byId("threshold").onchange = e => commit({ threshold: Number(e.target.value), author: "", target: "", user: "", inspect: "" });
byId("cross-filter").onclick = () => facetCommit({ direction: state.direction === "cross" ? "" : "cross", author: "", target: "", user: "" });
byId("clear-author").onclick = () => commit({ author: "", target: "", user: "", inspect: "" });
byId("network-more").onclick = () => data && showNetwork();
byId("network-topics").onclick = () => data && showNetworkTopics();
byId("pair-more").onclick = () => data && showPair(data.network.pairs[activePairIdx]);
byId("domains-more").onclick = () => data && showDomains();
byId("topic-brush-clear").onclick = () => { mapBrushIds = null; data && renderTopicMap(); };
document.querySelectorAll(".color-mode-btn").forEach(b => b.onclick = () => {
  topicColorMode = b.dataset.colorMode;
  if (data && state.panel === "model") renderModelPanel();
});
byId("data-help").onclick = () => showMethodology();
byId("close-drawer").onclick = closeDrawer;
byId("drawer-backdrop").onclick = closeDrawer;
document.addEventListener("keydown", e => { if (e.key === "Escape" && !byId("drawer").hidden) closeDrawer(); });
window.addEventListener("resize", drawTimeline);

document.fonts.ready.then(async () => {
  try {
    const response = await apiGet("/api/meta");
    if (!response.ok) throw Error(response.status);
    meta = await response.json();
    state = readState();
    refresh();
  } catch (error) {
    text("status", "无法连接本地数据服务");
    console.error(error);
  }
});
