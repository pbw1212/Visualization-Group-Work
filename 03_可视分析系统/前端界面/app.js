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
  token: "", compare: "", wmode: "comment", pwin: 7,
  sentiment: "", direction: "", author: "", target: "", user: "",
  location: "", domain: "", threshold: 0.8, min_history: 5, sm: "vader",
  emotion_scope: "all", sym: false, mode: "words"
};
const CLIENT_ONLY_KEYS = ["same", "panel", "sym", "mode"];
const METRICS = { comments: "评论数", weighted: "加权估算评论", shares: "新闻分享帖", authors: "发言人数" };
const WMODE_LABEL = { comment: "评论等权", author: "作者等权", thread: "帖子等权" };
const WMODE_UNIT = { comment: "每千条评论", author: "作者均‰", thread: "帖子均‰" };
const EMOTION_CN = { negative: "负面", neutral: "中性", positive: "正面" };
const EMOTION_KEYS = ["negative", "neutral", "positive"];
const FACET_KEYS = ["token", "sentiment", "direction", "author", "target", "user", "location", "domain"];
const CLEAR_FACETS = { token: "", sentiment: "", direction: "", author: "", target: "", user: "", location: "", domain: "" };
const TOPIC_COLORS = {
  0: "#9a9891", 1: "#6b5b7b", 2: "#3c546a", 3: "#8c4a32", 4: "#9e3834",
  5: "#4c6a6b", 6: "#2d6a5f", 7: "#7c6848", 8: "#2f5275", 9: "#9a6b2f", 10: "#545863",
};
const TOPIC_SHORT = {
  1: "社会文化", 2: "国会弹劾", 3: "警务抗议", 4: "选举计票", 5: "对外安全",
  6: "新冠卫生", 7: "法院司法", 8: "竞选交接", 9: "经济财政", 10: "科技治理",
};
const FINDINGS = {
  spike: { event: "election", lo: 0, hi: 0, topic: -1, side: "Conservative", panel: "overview", metric: "comments", exclude: "", inspect: "", ...CLEAR_FACETS, sym: false },
  term: { event: "capitol", lo: -7, hi: 7, topic: 2, side: "Conservative", panel: "words", metric: "comments", exclude: "", inspect: "", ...CLEAR_FACETS, token: "term", compare: "election", mode: "words", wmode: "comment" },
  agenda: { event: "capitol", lo: -7, hi: 7, topic: -1, side: "Conservative", panel: "phase", metric: "shares", exclude: "", inspect: "", ...CLEAR_FACETS, sym: false, pwin: 7 },
  dyad: { event: "election", lo: -7, hi: 7, topic: -1, side: "Conservative", panel: "replies", metric: "comments", exclude: "", inspect: "", ...CLEAR_FACETS, min_history: 5, threshold: 0.8 },
  echo: { event: "election", lo: -7, hi: 7, topic: -1, side: "Conservative", panel: "model", metric: "shares", exclude: "", inspect: "", ...CLEAR_FACETS, sym: false }
};

const byId = id => document.getElementById(id);
const fmt = n => Number(n).toLocaleString("en-US");
const hasFacets = () => FACET_KEYS.some(k => state[k]);
const excludedIds = () => (state.exclude ? state.exclude.split(",").filter(Boolean) : []);
const smLabel = () => (state.sm === "roberta" ? "Twitter-RoBERTa" : "VADER 自动");
const cmpStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

let meta, data, state = { ...DEFAULT }, undoStack = [], request, serial = 0, loading = false;
let drag = null, detailPost = null, keyAnchor = null, keyCursor = null;
let hoverTimeline = null, activePairIdx = 0;
let topicColorMode = "side", mapBrushIds = null, mapDrag = null;
let lotoHoverId = null, lotoSort = "count";

function modelTooltip() {
  const cmp = meta?.sentiment_comparison?.models?.[state.sm];
  if (cmp) {
    const posP = (cmp.by_class.positive.precision_all * 100).toFixed(1);
    const negP = (cmp.by_class.negative.precision_all * 100).toFixed(1);
    const exP = (cmp.exact_agreement_rate * 100).toFixed(1);
    const wP = (cmp.weighted_exact_agreement_rate * 100).toFixed(1);
    const name = state.sm === "roberta" ? "Twitter-RoBERTa 预训练分类" : "VADER 情感词典自动判定";
    return `${name}\n${cmp.total} 条盲标分层复核精确一致率 ${exP}%（加权 ${wP}%）\n负面精确率 ${negP}% · 正面精确率 ${posP}%`;
  }
  const audit = meta?.sentiment_audit;
  if (!audit) return "VADER 英文情感词典自动判定（反讽或反话可能存在误差）";
  const allPct = (audit.exact_agreement_rate * 100).toFixed(1);
  const posPct = audit.by_vader_class?.positive?.precision != null
    ? (audit.by_vader_class.positive.precision * 100).toFixed(1) : "—";
  const negPct = audit.by_vader_class?.negative?.precision != null
    ? (audit.by_vader_class.negative.precision * 100).toFixed(1) : "—";
  return `VADER 英文情感词典自动判定\n${audit.total} 条盲标分层复核总一致率 ${allPct}%（负面精确率 ${negPct}%、正面精确率 ${posPct}%）`;
}

function readState() {
  const q = new URLSearchParams(location.search);
  const s = { ...DEFAULT };
  if (q.has("event") && meta.events[q.get("event")]) s.event = q.get("event");
  if (q.has("metric") && METRICS[q.get("metric")]) s.metric = q.get("metric");
  if (SIDES.includes(q.get("side"))) s.side = q.get("side");
  if (["overview", "phase", "words", "replies", "model"].includes(q.get("panel"))) s.panel = q.get("panel");
  if (q.get("token") && /^[\w' -]{1,80}$/.test(q.get("token"))) s.token = q.get("token").toLowerCase();
  if (q.get("compare") && /^[\w' -]{1,80}$/.test(q.get("compare"))) s.compare = q.get("compare").toLowerCase();
  if (["comment", "author", "thread"].includes(q.get("wmode"))) s.wmode = q.get("wmode");
  if ([3, 5, 7].includes(Number(q.get("pwin")))) s.pwin = Number(q.get("pwin"));
  if ([3, 5, 6, 10, 20].includes(Number(q.get("min_history")))) s.min_history = Number(q.get("min_history"));
  if (["vader", "roberta"].includes(q.get("sm"))) s.sm = q.get("sm");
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
  if ("event" in change && change.event !== state.event) {
    if (!("sym" in change)) next.sym = false;
    if (!("compare" in change)) next.compare = "";
  }
  if ("token" in change && change.token && !("mode" in change)) {
    next.mode = change.token.includes(" ") ? "phrases" : "words";
  }
  if ("token" in change && !change.token && !("compare" in change)) {
    next.compare = "";
  }
  if (JSON.stringify(next) === JSON.stringify(state)) return;
  if (!options.skipUndo) undoStack.push({ ...state });
  if (!options.keyboard) keyAnchor = keyCursor = null;
  if ("event" in change && change.event !== state.event) {
    activePairIdx = 0;
    mapBrushIds = null;
    lotoHoverId = null;
  }
  if (["topic", "token", "compare", "side", "lo", "hi", "wmode"].some(k => k in change)) {
    lotoHoverId = null;
  }
  if (["direction", "author", "target", "user", "location", "topic", "min_history", "threshold"].some(k => k in change)) {
    activePairIdx = 0;
  }
  const serverKeys = Object.keys(state).filter(k => !CLIENT_ONLY_KEYS.includes(k));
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
  const reqToken = ++serial;
  request?.abort();
  request = new AbortController();
  loading = true;
  byId("toggle").disabled = true;
  byId("copy-link").disabled = true;
  byId("status").textContent = "正在更新数据…";
  const q = new URLSearchParams(Object.entries(state).filter(([k]) => !CLIENT_ONLY_KEYS.includes(k)));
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
    if (reqToken !== serial) return;
    data = result;
    state = { ...result.state, same: state.same, panel: state.panel, sym: state.sym, mode: state.mode };
    loading = false;
    byId("copy-link").disabled = false;
    saveURL();
    render();
  } catch (error) {
    if (error.name === "AbortError" || reqToken !== serial) return;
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
function shortDate(offset) {
  const iso = data.dates[offset + 7];
  const [, m, d] = iso.split("-").map(Number);
  return m + "/" + d;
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
function rate(n) { return n === null || n === undefined ? "—" : Number(n).toFixed(1); }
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
function svgEl(tag, attrs = {}, textContent) {
  const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  if (textContent !== undefined) el.textContent = textContent;
  return el;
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
  const height = Math.max(72, rect.height);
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
  const ultraCompact = height < 140;
  const compact = height < 230;
  const left = ultraCompact ? 48 : 50;
  const right = 10;
  const topPad = ultraCompact ? 11 : (compact ? 18 : 24);
  const bottomPad = ultraCompact ? 13 : (compact ? 20 : 28);
  const step = (width - left - right) / 15;
  return { left, right, topPad, bottomPad, step, compact, ultraCompact, rowHeight: (height - topPad - bottomPad) / 2, x: i => left + step * (i + 0.5) };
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
  const { left, right, topPad, bottomPad, step, compact, ultraCompact, rowHeight, x } = timelineGeometry(width, height);
  const { base, before, context, current, contribution } = data.timeline;
  const lo = (drag ? Math.min(drag.start, drag.end) : state.lo) + 7;
  const hi = (drag ? Math.max(drag.start, drag.end) : state.hi) + 7;
  const barWidth = Math.min(compact ? 32 : 25, Math.max(8, step * (ultraCompact ? 0.42 : (compact ? 0.44 : 0.56))));
  const all = lo === 0 && hi === 14;
  const plotBottom = height - bottomPad;

  const isPhase = state.panel === "phase";
  const missingDays = data.missing_days || [];
  const symSkip = (isPhase && state.sym && data.phase_symmetric)
    ? new Set(missingDays.filter(d => d !== 0 && Math.abs(d) <= state.pwin).flatMap(d => [d, -d]))
    : new Set();

  if (isPhase) {
    const preL = x(7 - state.pwin) - step * 0.45;
    const preR = x(6) + step * 0.45;
    const postL = x(8) - step * 0.45;
    const postR = x(7 + state.pwin) + step * 0.45;
    ctx.fillStyle = "rgba(154, 107, 47, 0.05)";
    ctx.fillRect(preL, topPad, preR - preL, plotBottom - topPad);
    ctx.fillStyle = "rgba(45, 106, 95, 0.06)";
    ctx.fillRect(postL, topPad, postR - postL, plotBottom - topPad);

    symSkip.forEach(d => {
      const idx = d + 7;
      const sx = x(idx) - step * 0.42;
      const sw = step * 0.84;
      drawHatchedRect(ctx, sx, topPad, sw, plotBottom - topPad, "#9a6b2f", 0.25);
      outline(ctx, sx, topPad, sw, plotBottom - topPad, "#9a6b2f", [3, 2]);
      if (!ultraCompact) label(ctx, "已剔除", x(idx), topPad + 11, SHIFT_DOWN, 9.5, "center", true);
    });
  }

  if (hoverTimeline && !drag) {
    const hx = x(hoverTimeline.day + 7) - step * 0.45;
    ctx.fillStyle = "rgba(17, 17, 16, 0.025)";
    ctx.fillRect(hx, topPad, step * 0.9, plotBottom - topPad);
  }

  if (!all && !isPhase) {
    const sx = x(lo) - step * 0.44;
    const sw = x(hi) - x(lo) + step * 0.88;
    ctx.fillStyle = "rgba(17, 17, 16, 0.045)";
    ctx.fillRect(sx, topPad, sw, plotBottom - topPad);
    outline(ctx, sx, topPad, sw, plotBottom - topPad, "#c4c1b9", []);
  }

  const eventX = x(7);
  line(ctx, eventX, topPad - (ultraCompact ? 0 : 2), eventX, plotBottom, "rgba(17, 17, 16, 0.34)", [2, 3], 1);
  if (!ultraCompact) {
    ctx.save();
    ctx.translate(eventX, topPad - 3);
    ctx.rotate(Math.PI / 4);
    ctx.fillStyle = ACCENT;
    ctx.fillRect(-2.2, -2.2, 4.4, 4.4);
    ctx.restore();
  }
  const flagLabel = state.event === "election" ? "11/3 投票日" : "1/6 事件日";
  label(ctx, ultraCompact ? flagLabel : (state.event === "election" ? "11/3 大选投票日" : "1/6 国会事件日"), eventX, ultraCompact ? 8.5 : 11, ultraCompact ? ACCENT : INK, ultraCompact ? 9.5 : 11, "center", true);

  const common = axisMax(SIDES.flatMap(c => base[c]));
  SIDES.forEach((side, row) => {
    const color = COL[side];
    const rowTop = topPad + rowHeight * row;
    const plotTop = rowTop + (ultraCompact ? 4 : (compact ? 20 : 26));
    const baseline = rowTop + rowHeight - (ultraCompact ? 2 : (compact ? 6 : 9));
    const max = state.same ? common : axisMax(base[side]);
    const y = v => baseline - (baseline - plotTop) * (v / max);

    if (ultraCompact) {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(5, rowTop + rowHeight * 0.52, 2.8, 0, Math.PI * 2);
      ctx.fill();
      label(ctx, SIDE_CN[side], 11, rowTop + rowHeight * 0.52 + 3.5, INK, 10, "left", true);
    } else {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(5.5, rowTop + (compact ? 9 : 12), 3.2, 0, Math.PI * 2);
      ctx.fill();
      label(ctx, SIDE_CN[side] + " r/" + side, 13, rowTop + (compact ? 12.5 : 16), INK, compact ? 11 : 12, "left", true);
    }

    const ticks = ultraCompact ? [0] : (compact ? [max, 0] : [max, max / 2, 0]);
    ticks.forEach(t => {
      line(ctx, left, y(t), width - right, y(t), t === 0 ? "#8d8b84" : "#eceae4");
      if (!ultraCompact) label(ctx, Number.isInteger(t) ? fmt(t) : t.toFixed(1), left - 7, y(t) + 3.5, MUTED, compact ? 10 : 11, "right");
    });

    const maxCur = Math.max(...current[side].filter(v => v !== null));
    const peakIdx = current[side].indexOf(maxCur);

    current[side].forEach((n, i) => {
      const bx = x(i) - barWidth / 2;
      const dOff = i - 7;
      const isSymSkipped = symSkip.has(dOff);
      const inPwin = Math.abs(dOff) <= state.pwin && dOff !== 0;
      if (n === null) {
        label(ctx, ultraCompact ? "缺" : "无记录", x(i), baseline - 3, "#9a9891", ultraCompact ? 8.5 : 9.5, "center");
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
        const activeBar = isPhase ? (inPwin && !isSymSkipped) : (hasFacets() || (i >= lo && i <= hi));
        ctx.fillStyle = activeBar ? color : FAINT[side];
        ctx.fillRect(Math.round(bx), baseline - bh, Math.round(barWidth), bh);
      }
      if (contribution?.[side][i] > 0) {
        const bh = Math.max(2, baseline - y(contribution[side][i]));
        ctx.fillStyle = INK;
        ctx.fillRect(x(i) - barWidth * 0.15, baseline - bh, barWidth * 0.3, bh);
      }

      if (!ultraCompact) {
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
      }
    });
  });

  data.dates.forEach((iso, i) => {
    const [, m, d] = iso.split("-").map(Number);
    const showMonth = i === 0 || i === 7 || i === 14 || d === 1;
    const emphasized = i === 7 || (!all && !isPhase && i >= lo && i <= hi);
    label(ctx, showMonth ? m + "/" + d : String(d), x(i), height - (ultraCompact ? 2.5 : (compact ? 6 : 9)), emphasized ? INK : MUTED, ultraCompact ? 9 : (compact ? 10.5 : 11.5), "center", emphasized);
  });
}

/* ─── PEAK SHIFT CALLOUT STRIP (DESK 01) ─── */
function renderPeakShift() {
  const card = byId("peak-shift-card");
  const pk = data.overview_peaks;
  if (!pk) { card.hidden = true; return; }
  card.hidden = false;

  const sideName = SIDE_CN[state.side];
  const bc = pk.before.comments, ac = pk.after.comments;
  const ba = pk.before.authors, aa = pk.after.authors;
  const hasEx = Boolean(state.exclude);

  const tag = element("span", "callout-tag", hasEx ? "峰值变化" : "对照范围");
  const body = element("div", "callout-body");
  const metrics = element("div", "peak-metrics");

  const cItem = element("span", "peak-item" + (pk.shifted_comments ? " shifted" : ""));
  cItem.append(
    element("span", "", sideName + "评论最多日："),
    element("strong", "", hasEx
      ? `${shortDate(bc.top_day)}（${fmt(bc.top_val)}）→ ${shortDate(ac.top_day)}（${fmt(ac.top_val)}，次高 ${shortDate(ac.second_day)}: ${fmt(ac.second_val)}）`
      : `${shortDate(bc.top_day)}（${fmt(bc.top_val)} 条，次高 ${shortDate(bc.second_day)}: ${fmt(bc.second_val)}）`)
  );

  const aItem = element("span", "peak-item" + (pk.shifted_authors ? " shifted" : ""));
  aItem.append(
    element("span", "", "发言人数最多日："),
    element("strong", "", hasEx
      ? `${shortDate(ba.top_day)}（${fmt(ba.top_val)}）→ ${shortDate(aa.top_day)}（${fmt(aa.top_val)}，次高 ${shortDate(aa.second_day)}: ${fmt(aa.second_val)}）`
      : `${shortDate(ba.top_day)}（${fmt(ba.top_val)} 人，次高 ${shortDate(ba.second_day)}: ${fmt(ba.second_val)}）`)
  );
  metrics.append(cItem, aItem);
  body.append(metrics);

  const notes = [];
  if (state.event === "election" && state.side === "Conservative") {
    if (excludedIds().includes("T-437578cf633627")) {
      notes.push("该帖同时包含 11/3 与 11/4 的评论，排除时两天同步更新。11/5 缺新闻分享记录，但仍有 1 条样本评论。");
    } else if (state.lo === 0 && state.hi === 0 && !hasEx) {
      notes.push("讨论最热的一天，是否也是参与人数最多的一天？排除选举人团热帖后，11/3 仍为评论最多日（157 vs 128），但发言人数最高日移至 11/1（99 vs 90）。");
    }
  }
  if (notes.length) {
    const p = element("div", "panel-note", notes.join(" "));
    p.style.marginTop = "4px";
    body.append(p);
  }

  const acts = element("div", "peak-actions callout-action");
  const mBtn = element("button", "editorial-link", state.metric === "authors" ? "切回评论数" : "切到发言人数");
  mBtn.type = "button";
  mBtn.onclick = () => commit({ metric: state.metric === "authors" ? "comments" : "authors" });
  acts.append(mBtn);
  if (!hasEx && state.event === "election" && state.side === "Conservative" && data.selected?.id === "T-437578cf633627") {
    const exBtn = element("button", "editorial-link", "排除最热帖试看 →");
    exBtn.type = "button";
    exBtn.onclick = () => commit({ exclude: "T-437578cf633627", inspect: "" });
    acts.append(exBtn);
  } else if (hasEx) {
    const rsBtn = element("button", "editorial-link", "恢复该帖");
    rsBtn.type = "button";
    rsBtn.onclick = () => commit({ exclude: "", inspect: "" });
    acts.append(rsBtn);
  }
  card.replaceChildren(tag, body, acts);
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
      rm.addEventListener("pointermove", e => tooltip(e, "已排除 " + rmHereList.length + " 篇热帖 · 原共 " + fmt(rmHereTotal) + " 条评论（占 " + pct(rmHereTotal, totalForStrip) + "）\n点击恢复全部已排除帖子"));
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
      element("span", "ledger-title", "（已排除）" + (rg.translation || rg.title)),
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
  text("lead-post-status", isShowingLastRemoved ? "已排除热帖" : data.inspected ? "正在查看的帖子" : selected ? (exList.length ? "下一篇最热帖" : "最热帖") : "暂无帖子");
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
    toggleBtn.textContent = exList.length ? "继续排除 →" : "排除该帖 →";
    toggleBtn.disabled = false;
  } else if (exList.length) {
    toggleBtn.textContent = "恢复已排除帖 ↶";
    toggleBtn.disabled = false;
  } else {
    toggleBtn.textContent = "排除该帖 →";
    toggleBtn.disabled = true;
  }
  restoreBtn.hidden = !(exList.length && canRemoveAnother);
  restoreBtn.textContent = exList.length > 1 ? "恢复全部 (" + exList.length + ")" : "放回已排除帖";
  text("show-posts", counts.threads ? "全部 " + fmt(counts.threads) + " 篇帖" : "全部帖子");
}

/* ─── DYNAMIC HEADLINES ─── */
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

  if (state.panel === "words") {
    const loto = data.text_analysis?.loto;
    const scopeTopic = state.topic >= 0 ? "“" + topicName(state.topic) + "”" : "全部话题";
    kicker = "LANGUAGE & SENSITIVITY · " + (state.topic >= 0 ? topicName(state.topic) : "全话题");
    if (loto && loto.flip_count === 1 && !state.exclude && state.wmode === "comment") {
      const f = loto.threads.find(t => t.flipped);
      headline = `一篇帖子改变了 ${loto.word_a} 与 ${loto.word_b} 的排名`;
      standfirst = `在${SIDE_CN[loto.side]}社区${scopeTopic}的 ${loto.total_threads} 篇样本帖中，逐帖排除后只有 ${f.translation || f.title.slice(0, 28)} 会令 ${loto.word_b} 超过 ${loto.word_a}。`;
      heroFig = `${loto.flip_count} / ${loto.total_threads}`;
      heroNote = "仅 1 篇帖子单独排除会导致两词排名反转";
    } else if (loto && state.wmode !== "comment" && !state.exclude) {
      const [ca, cb] = loto.weighted_modes.comment;
      const [wa, wb] = loto.weighted_modes[state.wmode];
      const flipped = (ca > cb && wb > wa) || (cb > ca && wa > wb);
      headline = flipped ? `改用${WMODE_LABEL[state.wmode]}后，${loto.word_a} 与 ${loto.word_b} 排名反转`
        : `${WMODE_LABEL[state.wmode]}下，${loto.word_a} 与 ${loto.word_b} 的频率对照`;
      standfirst = `${SIDE_CN[loto.side]}社区：评论等权 ${rate(ca)} vs ${rate(cb)}；${WMODE_LABEL[state.wmode]} ${rate(wa)} vs ${rate(wb)}。`;
      heroFig = `${rate(wa)} / ${rate(wb)}`;
      heroNote = `${loto.word_a} 与 ${loto.word_b} 的${WMODE_LABEL[state.wmode]}频率`;
    } else if (data.text_analysis?.pinned) {
      const pin = data.text_analysis.pinned;
      const [lr, cr] = pin.rates;
      const changedIdx = [0, 1].filter(i =>
        state.exclude && pin.before_rates[i] !== null && pin.rates[i] !== null && pin.before_rates[i] !== pin.rates[i]
      );
      if (changedIdx.length === 1) {
        const idx = changedIdx[0];
        const cName = SIDE_CN[SIDES[idx]];
        headline = `排除热帖后，“${pin.word}” 在${cName}由 ${rate(pin.before_rates[idx])} 变为 ${rate(pin.rates[idx])}`;
        standfirst = `${scopeTopic}中，${cName}命中由 ${pin.before_counts[idx]} 条变为 ${pin.counts[idx]} 条（${WMODE_UNIT[state.wmode]} ${rate(pin.rates[idx])}）。`;
        heroFig = `${rate(pin.before_rates[idx])} → ${rate(pin.rates[idx])}`;
        heroNote = `排除热帖后${cName}${WMODE_UNIT[state.wmode]}变化`;
      } else {
        headline = `“${pin.word}”在${(cr ?? 0) >= (lr ?? 0) ? "保守派" : "自由派"}社区更常见`;
        standfirst = `按${WMODE_LABEL[state.wmode]}统计，自由派 ${rate(lr)}，保守派 ${rate(cr)}（${scopeTopic}）。`;
        const hiR = Math.max(lr ?? 0, cr ?? 0), loR = Math.min(lr ?? 0, cr ?? 0);
        heroFig = loR > 0 ? (hiR / loR).toFixed(1) + "×" : rate(hiR - loR);
        heroNote = loR > 0 ? "较高与较低频率之比" : "频率差值";
      }
    } else {
      headline = scopeTopic + "用词频率与情感对照";
      standfirst = `自由派 ${fmt(data.text_analysis.sizes.Liberal)} 条评论，保守派 ${fmt(data.text_analysis.sizes.Conservative)} 条评论。`;
      heroFig = fmt(data.text_analysis.eligible_words);
      heroNote = "达到入榜门槛的单词数";
    }
  } else if (state.panel === "phase") {
    kicker = "BEFORE & AFTER · ALIGNED EVENTS";
    const rob = data.phase_robustness || [];
    const el = rob.find(r => r.event === "election")?.sides?.[state.side];
    const cap = rob.find(r => r.event === "capitol")?.sides?.[state.side];
    const elW = el?.windows?.find(w => w.half_window === state.pwin);
    const capW = cap?.windows?.find(w => w.half_window === state.pwin);
    headline = "议题占比上升时，总分享量也增加了吗？";
    if (elW && capW) {
      const dShareEl = elW.post_tot - elW.pre_tot;
      const dTopicEl = elW.post_n - elW.pre_n;
      standfirst = `${SIDE_CN[state.side]}社区（各 ${elW.days}/${capW.days} 天）：大选前后分享总量 ${fmt(elW.pre_tot)} → ${fmt(elW.post_tot)}（${dShareEl >= 0 ? "+" : ""}${dShareEl}），计票议题 ${dTopicEl >= 0 ? "+" : ""}${dTopicEl} 篇；国会事件后总量 ${fmt(capW.pre_tot)} → ${fmt(capW.post_tot)}，平台治理 ${capW.pre_n} → ${capW.post_n} 篇。`;
      heroFig = (elW.pp >= 0 ? "+" : "") + elW.pp.toFixed(1) + "pp";
      heroNote = `大选后“选举与计票”占比变化（±${state.pwin} 天对称窗口）`;
    } else {
      standfirst = "对比两次重大事件前后各议题的分享占比与总量变化。";
      heroFig = "±" + state.pwin + " 天";
      heroNote = "当前对照窗口";
    }
  } else if (state.panel === "replies") {
    const d = data.network?.cross_event_dyads;
    kicker = "CROSS-TALK · DIRECT REPLIES";
    if (d?.election && d?.capitol) {
      headline = "两次事件的跨组回复数相近，参与范围却不同";
      standfirst = `自由派社区（占比 ≥${Math.round(state.threshold * 100)}%，历史 ≥${state.min_history} 条）：大选 ${d.election.cross} 条来自 ${d.election.people_pairs} 对用户/${d.election.threads} 帖，国会事件 ${d.capitol.cross} 条来自 ${d.capitol.people_pairs} 对用户/${d.capitol.threads} 帖。`;
      heroFig = `${d.election.people_pairs} vs ${d.capitol.people_pairs}`;
      heroNote = "大选与国会事件的跨组用户对数（自由派社区）";
    } else {
      const n = data.network;
      headline = when + "跨组直接回复核查";
      standfirst = "可切换阈值与历史下限检查结果稳健性。";
      heroFig = n.eligible ? `${n.cross} / ${n.eligible}` : "—";
      heroNote = "跨组回复数 / 可分组回复数";
    }
  } else if (state.panel === "model") {
    const ds = data.domains?.stats || {};
    const diffPP = (ds.liberal_shares && ds.conservative_shares)
      ? Math.abs(100 * ds.liberal_shared_posts / ds.liberal_shares - 100 * ds.conservative_shared_posts / ds.conservative_shares)
      : null;
    kicker = "MEDIA SOURCES & TOPIC SPACE · " + (state.event === "election" ? "2020 U.S. ELECTION" : "2021 CAPITOL ATTACK");
    const both = ds.liberal_shares > 0 && ds.conservative_shares > 0;
    headline = state.domain ? "查看来自 " + state.domain + " 的讨论"
      : both ? `两边都分享的 ${fmt(ds.overlap_domains)} 个来源，各占多少？` : "当前范围缺少双边分享记录";
    standfirst = both
      ? `两社区合计出现 ${fmt(ds.liberal_domains + ds.conservative_domains - ds.overlap_domains)} 个不同来源，其中 ${fmt(ds.overlap_domains)} 个共有${diffPP !== null ? `；按分享次数计算，共有来源在两社区占比相差 ${diffPP.toFixed(1)} 个百分点` : ""}。`
      : `自由派社区分享 ${fmt(ds.liberal_shares)} 篇，保守派社区分享 ${fmt(ds.conservative_shares)} 篇。`;
    heroFig = both ? `${(ds.jaccard * 100).toFixed(1)}%` : "—";
    heroNote = both ? `集合重合度（理论上限 ${(ds.jaccard_upper_bound * 100).toFixed(1)}%）` : "双边分享不足";
  } else {
    const pk = data.overview_peaks;
    kicker = (state.event === "election" ? "2020 U.S. ELECTION" : "2021 CAPITOL ATTACK") + " · " + (single ? data.dates[state.lo + 7].replaceAll("-", ".") : "15-DAY WINDOW");
    if (showRemoved && rmHereTotal > 0 && data.before_total > 0) {
      const drop = (100 * rmHereTotal / data.before_total).toFixed(1);
      if (state.event === "election" && state.side === "Conservative" && excludedIds().includes("T-437578cf633627") && pk?.shifted_authors) {
        headline = "排除最热帖后，投票日仍是评论最多的一天";
        standfirst = `保守派当天由 ${fmt(data.before_total)} 条降至 ${fmt(counts.comments)} 条，仍高于次高日 ${shortDate(pk.after.comments.second_day)}（${fmt(pk.after.comments.second_val)} 条）；但发言人数最高日移至 ${shortDate(pk.after.authors.top_day)}（${fmt(pk.after.authors.top_val)} 人），${shortDate(pk.after.authors.second_day)} 次高（${fmt(pk.after.authors.second_val)} 人），投票日降至 ${fmt(counts.authors)} 人。`;
      } else {
        const nRm = rmHereList.length;
        headline = (nRm > 1 ? "排除 " + nRm + " 篇热帖后，" : "排除一篇帖子后，") + when + sideCN + "评论从 " + fmt(data.before_total) + " 条降到 " + fmt(counts.comments) + " 条";
        standfirst = "累计扣除 " + fmt(rmHereTotal) + " 条评论（原占 " + drop + "%），剩余 " + fmt(counts.threads) + " 篇帖、" + fmt(counts.authors) + " 人发言；时间线斜纹区标示排除前高度。";
      }
      heroFig = `${fmt(data.before_total)} → ${fmt(counts.comments)}`;
      heroNote = `扣除热帖后${sideCN}样本评论数（−${drop}%）`;
    } else if (counts.comments === 0) {
      headline = when + "，" + sideCN + "在当前条件下没有样本评论";
      standfirst = "可拖拽时间线扩大日期范围、取消已选话题，或切换查看另一社区。";
      heroFig = "0";
      heroNote = "当前筛选条件下" + sideCN + "暂无样本评论";
    } else if (data.selected && counts.comments > 0 && (data.inspected || data.selected.count / counts.comments >= 0.4)) {
      const share = (100 * data.selected.count / counts.comments).toFixed(1);
      const labelTxt = data.inspected ? "所选帖子" : "同一篇帖子";
      headline = when + "，" + sideCN + "社区 " + share + "% 的样本评论来自" + labelTxt;
      standfirst = `共 ${fmt(counts.threads)} 篇帖子，${fmt(counts.authors)} 位作者。点击「排除该帖」观察评论峰值与人数峰值是否同步变化。`;
      heroFig = share + "%";
      heroNote = `${labelTxt}占${sideCN}样本评论的比例（${fmt(data.selected.count)} / ${fmt(counts.comments)} 条）`;
    } else {
      const topShare = data.selected ? pct(data.selected.count, counts.comments) : "0%";
      headline = when + "，" + sideCN + "共有 " + fmt(counts.comments) + " 条样本评论分布在 " + fmt(counts.threads) + " 篇帖子里";
      standfirst = "最热单帖占 " + topShare + "；点选日期、话题或帖子即可全页联动。";
      heroFig = fmt(counts.comments);
      heroNote = sideCN + "社区样本评论总数（" + fmt(counts.threads) + " 篇帖 · " + (data.inspected ? "所选帖子占 " : "最热帖占 ") + topShare + "）";
    }
  }

  text("lead-kicker", kicker);
  text("headline", headline);
  text("standfirst", standfirst);
  text("lead-figure", heroFig);
  text("lead-figure-note", heroNote);
}

/* ─── DESK 02: DUAL-WORD SLOPE + LOTO DOT GRID ─── */
function renderLoto() {
  const loto = data.text_analysis?.loto;
  const slopeHost = byId("loto-slope");
  const wmStrip = byId("loto-weight-summary");
  const gridHost = byId("loto-dot-grid");
  const detailHost = byId("loto-detail");
  const ctxStrip = byId("loto-context-strip");
  const subEl = byId("loto-grid-sub");

  document.querySelectorAll(".wmode-btn").forEach(b => {
    const on = b.dataset.wmode === state.wmode;
    b.classList.toggle("active", on);
    b.setAttribute("aria-pressed", String(on));
  });
  document.querySelectorAll(".loto-sort-btn").forEach(b => {
    const on = b.dataset.lotoSort === lotoSort;
    b.classList.toggle("active", on);
    b.setAttribute("aria-pressed", String(on));
  });

  if (!loto || !loto.threads?.length) {
    slopeHost.replaceChildren(element("p", "empty-analysis", "当前筛选范围暂无可比较的双词样本。"));
    wmStrip.replaceChildren();
    gridHost.replaceChildren();
    detailHost.replaceChildren();
    ctxStrip.hidden = true;
    subEl.textContent = "";
    return;
  }

  // Decide focus thread for dot detail & preview
  const sortedThreads = loto.threads.slice().sort((a, b) =>
    lotoSort === "impact" ? (b.impact - a.impact || b.n - a.n || cmpStr(a.id, b.id)) : (b.n - a.n || cmpStr(a.id, b.id))
  );
  const firstFlipped = sortedThreads.find(t => t.flipped);
  const firstExcluded = sortedThreads.find(t => t.excluded);
  const hovered = lotoHoverId ? sortedThreads.find(t => t.id === lotoHoverId) : null;
  const focusThread = hovered || firstExcluded || firstFlipped || sortedThreads[0];

  // Decide left/right values for slope chart
  let leftLabel, rightLabel, la, lb, ra, rb, previewNote = "";
  const isActuallyExcluded = state.exclude && loto.after_n < loto.base_n;
  if (hovered) {
    leftLabel = `原样本 / ${fmt(loto.base_n)} 条`;
    rightLabel = `若排除该帖 / ${fmt(loto.base_n - hovered.n)} 条`;
    [la, lb] = loto.base_rates;
    ra = hovered.rate_a_after;
    rb = hovered.rate_b_after;
    previewNote = "评论等权预览";
  } else if (isActuallyExcluded) {
    leftLabel = `原样本 / ${fmt(loto.base_n)} 条`;
    rightLabel = `排除后 / ${fmt(loto.after_n)} 条`;
    [la, lb] = loto.weighted_modes[state.wmode];
    [ra, rb] = loto.after_weighted_modes[state.wmode];
    previewNote = WMODE_LABEL[state.wmode];
  } else if (state.wmode !== "comment") {
    leftLabel = "评论等权";
    rightLabel = WMODE_LABEL[state.wmode];
    [la, lb] = loto.weighted_modes.comment;
    [ra, rb] = loto.weighted_modes[state.wmode];
    previewNote = "切换统计口径对照";
  } else if (firstFlipped) {
    leftLabel = `原样本 / ${fmt(loto.base_n)} 条`;
    rightLabel = `若排除标红帖 / ${fmt(loto.base_n - firstFlipped.n)} 条`;
    [la, lb] = loto.base_rates;
    ra = firstFlipped.rate_a_after;
    rb = firstFlipped.rate_b_after;
    previewNote = "点击右侧圆点执行排除";
  } else {
    leftLabel = `原样本 / ${fmt(loto.base_n)} 条`;
    rightLabel = `若排除影响最大帖 / ${fmt(loto.base_n - focusThread.n)} 条`;
    [la, lb] = loto.base_rates;
    ra = focusThread.rate_a_after;
    rb = focusThread.rate_b_after;
    previewNote = "点击右侧圆点执行排除";
  }

  // Render Slope Chart SVG (decoupled non-party colors: oxblood vs pine-teal)
  const W = 540, H = 196;
  const xL = 175, xR = 365, yTop = 28, yBot = 152;
  const vals = [la, lb, ra, rb].filter(v => v !== null && v !== undefined);
  const rawMax = Math.max(10, ...vals);
  const yMax = Math.ceil(rawMax / 10) * 10;
  const yOf = v => yBot - ((v ?? 0) / yMax) * (yBot - yTop);
  const colA = "#9e3834", colB = "#2d6a5f";

  const svg = svgEl("svg", { class: "loto-svg", viewBox: `0 0 ${W} ${H}` });
  // Subtle grid lines
  [0, yMax / 2, yMax].forEach(t => {
    const yy = yOf(t);
    svg.append(svgEl("line", { x1: xL - 10, y1: yy, x2: xR + 10, y2: yy, stroke: t === 0 ? "#dcdad3" : "#f1efe9", "stroke-width": 1 }));
  });
  svg.append(
    svgEl("line", { x1: xL, y1: yTop - 6, x2: xL, y2: yBot + 6, stroke: "#eceae4", "stroke-width": 1 }),
    svgEl("line", { x1: xR, y1: yTop - 6, x2: xR, y2: yBot + 6, stroke: "#eceae4", "stroke-width": 1 })
  );

  // Slopes
  if (la !== null && ra !== null) {
    svg.append(svgEl("line", { x1: xL, y1: yOf(la), x2: xR, y2: yOf(ra), stroke: colA, "stroke-width": 2.6, "stroke-linecap": "round" }));
  }
  if (lb !== null && rb !== null) {
    svg.append(svgEl("line", { x1: xL, y1: yOf(lb), x2: xR, y2: yOf(rb), stroke: colB, "stroke-width": 2.6, "stroke-linecap": "round" }));
  }

  // Endpoints + anti-collision labels
  const nudgePair = (y1, y2, gap = 22) => {
    let a = y1, b = y2;
    if (Math.abs(a - b) < gap) {
      const mid = (a + b) / 2;
      if (a <= b) { a = mid - gap / 2; b = mid + gap / 2; }
      else { b = mid - gap / 2; a = mid + gap / 2; }
    }
    return [a, b];
  };
  const [lyA, lyB] = nudgePair(yOf(la), yOf(lb));
  const [ryA, ryB] = nudgePair(yOf(ra), yOf(rb));

  const drawSide = (cx, vA, vB, lblYA, lblYB, align, dx) => {
    if (vA !== null) {
      svg.append(
        svgEl("circle", { cx, cy: yOf(vA), r: 5, fill: colA, stroke: "#fff", "stroke-width": 1.2 }),
        svgEl("text", { x: cx + dx, y: lblYA + 4.5, "text-anchor": align, fill: colA, "font-size": 14, "font-weight": 700 },
          align === "end" ? `${loto.word_a}　${rate(vA)}` : `${rate(vA)}　${loto.word_a}`)
      );
    }
    if (vB !== null) {
      svg.append(
        svgEl("circle", { cx, cy: yOf(vB), r: 5, fill: colB, stroke: "#fff", "stroke-width": 1.2 }),
        svgEl("text", { x: cx + dx, y: lblYB + 4.5, "text-anchor": align, fill: colB, "font-size": 14, "font-weight": 700 },
          align === "end" ? `${loto.word_b}　${rate(vB)}` : `${rate(vB)}　${loto.word_b}`)
      );
    }
  };
  drawSide(xL, la, lb, lyA, lyB, "end", -12);
  drawSide(xR, ra, rb, ryA, ryB, "start", 12);

  svg.append(
    svgEl("text", { x: xL, y: H - 16, "text-anchor": "middle", fill: INK, "font-size": 12.5, "font-weight": 700 }, leftLabel),
    svgEl("text", { x: xR, y: H - 16, "text-anchor": "middle", fill: INK, "font-size": 12.5, "font-weight": 700 }, rightLabel)
  );
  if (previewNote) {
    svg.append(svgEl("text", { x: W / 2, y: 14, "text-anchor": "middle", fill: MUTED, "font-size": 11 }, `${SIDE_CN[loto.side]}社区 · ${previewNote}`));
  }
  slopeHost.replaceChildren(svg);

  // 3-mode weighting summary strip
  const [baseCA, baseCB] = loto.weighted_modes.comment;
  const baseOrder = baseCA > baseCB ? 1 : (baseCB > baseCA ? -1 : 0);
  wmStrip.replaceChildren(
    element("span", "dim", "三种等权口径："),
    ...["comment", "author", "thread"].map(m => {
      const pair = isActuallyExcluded ? loto.after_weighted_modes[m] : loto.weighted_modes[m];
      const ord = pair[0] > pair[1] ? 1 : (pair[1] > pair[0] ? -1 : 0);
      const flipped = baseOrder !== 0 && ord !== 0 && ord !== baseOrder && !isActuallyExcluded;
      const b = element("button", "wm-item" + (state.wmode === m ? " active" : "") + (flipped ? " flipped" : ""));
      b.type = "button";
      b.append(element("span", "", `${WMODE_LABEL[m]} ${rate(pair[0])} / ${rate(pair[1])}`));
      if (flipped) b.append(element("em", "", "反转"));
      b.onclick = () => commit({ wmode: m });
      return b;
    })
  );

  // Dot grid
  text("loto-grid-title", `${loto.total_threads} 次单帖排除的结果`);
  subEl.textContent = loto.flip_count
    ? `实心红点表示单独排除该帖会反转 ${loto.word_a} 与 ${loto.word_b} 的排名（${loto.flip_count}/${loto.total_threads}）。`
    : `当前 ${loto.total_threads} 篇样本帖中，单独排除任一篇均未反转两词排名。`;

  gridHost.replaceChildren(...sortedThreads.map(t => {
    const d = element("button", "loto-dot" + (t.flipped ? " flipped" : "") + (t.excluded ? " excluded" : "") + (hovered?.id === t.id ? " previewed" : ""));
    d.type = "button";
    const tLabel = t.translation || t.title.slice(0, 48);
    d.setAttribute("aria-label", `${tLabel}（${t.n} 条评论）`);
    d.addEventListener("pointerenter", () => { lotoHoverId = t.id; renderLoto(); });
    d.addEventListener("pointerleave", () => { lotoHoverId = null; renderLoto(); });
    d.addEventListener("pointermove", ev => tooltip(ev,
      `${tLabel}\n评论 ${t.n} 条 · ${loto.word_a} 命中 ${t.hits_a} 条（${t.authors_a} 位作者） · ${loto.word_b} 命中 ${t.hits_b} 条\n排除后：${loto.word_a} ${rate(t.rate_a_after)} / ${loto.word_b} ${rate(t.rate_b_after)}${t.flipped ? "（排名反转）" : ""}\n点击${t.excluded ? "恢复" : "排除"}该帖`
    ));
    d.onclick = () => {
      hideTip();
      lotoHoverId = null;
      const ids = excludedIds();
      const next = t.excluded ? ids.filter(id => id !== t.id) : (ids.length < 10 ? [...ids, t.id] : ids);
      commit({ exclude: next.join(","), inspect: "" });
    };
    return d;
  }));

  // Focused thread detail
  const dHead = element("div", "loto-detail-head");
  dHead.append(
    element("span", "loto-dot-key" + (focusThread.flipped ? "" : " hollow")),
    element("strong", "", `${focusThread.translation || focusThread.title.slice(0, 44)}，${focusThread.n} 条评论`)
  );
  const hitTxt = `${loto.word_a} 的 ${loto.base_hits[0]} 条命中里，有 ${focusThread.hits_a} 条来自该帖，涉及 ${focusThread.authors_a} 位作者。`
    + (loto.bigram_label && focusThread.hits_bigram > 0 ? `其中 ${focusThread.hits_bigram} 条含 ${loto.bigram_label}。` : "");
  const dAct = element("div", "loto-detail-actions");
  const tog = element("button", "editorial-link", focusThread.excluded ? "恢复该帖" : "排除该帖实验");
  tog.type = "button";
  tog.onclick = () => {
    const ids = excludedIds();
    const next = focusThread.excluded ? ids.filter(id => id !== focusThread.id) : (ids.length < 10 ? [...ids, focusThread.id] : ids);
    commit({ exclude: next.join(","), inspect: "" });
  };
  const qBtn = element("button", "editorial-link", "查看原句与上下文 →");
  qBtn.type = "button";
  qBtn.onclick = () => showExamples(true);
  dAct.append(tog, qBtn);
  detailHost.replaceChildren(dHead, element("p", "", hitTxt), dAct);

  // Opposite-community context strip ("同题参照")
  const otherSide = loto.side === "Conservative" ? "Liberal" : "Conservative";
  const otherIdx = otherSide === "Liberal" ? 0 : 1;
  const info = data.text_analysis;
  const otherN = info.sizes[otherSide];
  let ctxText = "";
  if (state.event === "capitol" && state.topic === 2 && loto.word_a === "term" && loto.side === "Conservative") {
    const pinCount = (info.pinned?.word === "term" ? info.pinned.counts[0] : (info.rows.find(r => r.word === "term")?.counts[0] ?? 3));
    ctxText = `自由派社区的 ${fmt(otherN)} 条评论中，term 仅命中 ${pinCount} 条，分别出现在 long-term、the term parent 和 second Trump term 中。`;
  } else {
    const rowA = (info.pinned?.word === loto.word_a ? info.pinned : info.rows.find(r => r.word === loto.word_a));
    const rowB = info.rows.find(r => r.word === loto.word_b);
    ctxText = `${SIDE_CN[otherSide]}社区（${fmt(otherN)} 条评论）中，${loto.word_a} 命中 ${rowA ? rowA.counts[otherIdx] : "—"} 条`
      + (rowB ? `，${loto.word_b} 命中 ${rowB.counts[otherIdx]} 条。` : "。");
  }
  const swBtn = element("button", "editorial-link callout-action", `切换到${SIDE_CN[otherSide]}社区`);
  swBtn.type = "button";
  swBtn.onclick = () => commit({ side: otherSide, inspect: "" });
  ctxStrip.hidden = false;
  ctxStrip.replaceChildren(element("span", "callout-tag", "同题参照"), element("span", "callout-body", ctxText), swBtn);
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
    + (state.exclude ? "虚线为排除前" : "两列同尺度"));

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
      tone.textContent = smLabel() + "：" + EMOTION_CN[item.sentiment];
      tone.title = modelTooltip();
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

/* ─── DESK 03: ALIGNED DUAL-EVENT SHIFT + FULL BREAKDOWN ─── */
function renderPhase() {
  const side = state.side;
  text("phase-hero-title", `${SIDE_CN[side]}社区 / 事前与事后对照`);
  document.querySelectorAll(".pwin-btn").forEach(b => {
    const on = Number(b.dataset.pwin) === state.pwin;
    b.classList.toggle("active", on);
    b.setAttribute("aria-pressed", String(on));
  });

  // 1) Aligned dual-event table
  const rob = data.phase_robustness || [];
  const tbl = element("table", "aligned-table");
  const maxPct = Math.max(50, ...rob.flatMap(entry => {
    const w = entry.sides[side].windows.find(x => x.half_window === state.pwin);
    if (!w) return [0];
    return [w.pre_tot ? 100 * w.pre_n / w.pre_tot : 0, w.post_tot ? 100 * w.post_n / w.post_tot : 0];
  }));
  const axisCap = maxPct > 50 ? Math.ceil(maxPct / 10) * 10 : 50;

  const thead = element("thead"), hr = element("tr");
  ["议题", "新闻分享总数", "该议题篇数", `占比（0–${axisCap}%）`, "增幅"].forEach((t, idx) => {
    hr.append(element("th", idx === 4 ? "num" : (idx === 3 ? "center" : ""), t));
  });
  thead.append(hr);
  tbl.append(thead);

  const tbody = element("tbody");
  rob.forEach(entry => {
    const sObj = entry.sides[side];
    const w = sObj.windows.find(x => x.half_window === state.pwin);
    if (!w) return;
    const preP = w.pre_tot ? 100 * w.pre_n / w.pre_tot : 0;
    const postP = w.post_tot ? 100 * w.post_n / w.post_tot : 0;
    const tr = element("tr");

    const nameTd = element("td");
    const btn = element("button", "aligned-event-btn");
    btn.type = "button";
    const evShort = entry.event === "election" ? "美国大选" : "国会事件";
    const st = element("strong", "", topicName(entry.topic));
    if (w.pre_tot < 50 || w.post_tot < 50) st.append(element("span", "small-sample-badge", "样本较少"));
    btn.append(st, element("small", "", `${evShort} / 各 ${w.days} 天`));
    btn.onclick = () => commit({ event: entry.event, topic: entry.topic, lo: -7, hi: 7, panel: "overview", inspect: "" });
    nameTd.append(btn);

    const dbTd = element("td", "aligned-dumbbell-cell");
    const svg = svgEl("svg", { viewBox: "0 0 260 36", width: "100%", height: "36" });
    const xOf = pVal => 10 + (Math.min(axisCap, Math.max(0, pVal)) / axisCap) * 236;
    const xPre = xOf(preP), xPost = xOf(postP);
    const clr = w.pp >= 0 ? SHIFT_UP : SHIFT_DOWN;
    svg.append(
      svgEl("rect", { x: 10, y: 15, width: 236, height: 6, fill: "#f1efe9" }),
      svgEl("line", { x1: xPre, y1: 18, x2: xPost, y2: 18, stroke: clr, "stroke-width": 2.4 }),
      svgEl("circle", { cx: xPre, cy: 18, r: 4.5, fill: "#ffffff", stroke: clr, "stroke-width": 1.8 }),
      svgEl("circle", { cx: xPost, cy: 18, r: 4.8, fill: clr }),
      svgEl("text", { x: xPre, y: 33, "text-anchor": xPre < 30 ? "start" : "middle", fill: MUTED, "font-size": 10 }, preP.toFixed(1) + "%"),
      svgEl("text", { x: xPost, y: 10, "text-anchor": xPost > 225 ? "end" : "middle", fill: clr, "font-size": 10.5, "font-weight": 700 }, postP.toFixed(1) + "%")
    );
    dbTd.append(svg);

    const deltaTd = element("td", "num");
    const cls = w.pp === null ? "flat" : (w.pp >= 0 ? "up" : "down");
    deltaTd.append(element("span", "aligned-delta " + cls, w.pp === null ? "—" : `${w.pp >= 0 ? "+" : ""}${w.pp.toFixed(1)} 个百分点`));

    tr.append(
      nameTd,
      element("td", "aligned-count", `${fmt(w.pre_tot)} → ${fmt(w.post_tot)}`),
      element("td", "aligned-count", `${fmt(w.pre_n)} → ${fmt(w.post_n)}`),
      dbTd,
      deltaTd
    );
    tbody.append(tr);
  });
  tbl.append(tbody);
  byId("phase-aligned-wrap").replaceChildren(tbl);

  text("phase-aligned-note", "大选窗口缺少 11 月 5 日分享记录，对称窗口同步去掉 11 月 1 日；两行均以社区同期分享总量为分母，点击议题可查看全窗口帖子与评论。");

  // Robustness strip
  const rStrip = byId("phase-robust-strip");
  const rParts = rob.map(entry => {
    const sObj = entry.sides[side];
    const [sl, sh] = sObj.source_range;
    const [dl, dh] = sObj.day_pair_range;
    const lbl = entry.topic === 4 ? "计票占比" : "平台治理";
    return `${lbl}增幅：逐来源排除 ${sl.toFixed(1)}–${sh.toFixed(1)}pp，逐日对排除 ${dl.toFixed(1)}–${dh.toFixed(1)}pp`;
  });
  rStrip.replaceChildren(
    element("span", "callout-tag", "稳健性范围"),
    element("span", "callout-body", `${SIDE_CN[side]}社区（±7 天基准）· ` + rParts.join("；") + "。"),
    element("span", "callout-action dim", "单源与单日对难以撼动结论")
  );

  // 2) Full 11-topic dual-community table (below fold)
  const p = state.sym && data.phase_symmetric ? data.phase_symmetric : data.phase;
  const missing = [...new Set(SIDES.flatMap(s => [...p.pre[s].missing_dates, ...p.post[s].missing_dates]))];
  const symBtn = byId("phase-symmetric-toggle");
  symBtn.hidden = !data.phase_symmetric;
  symBtn.classList.toggle("active", state.sym);
  symBtn.textContent = state.sym ? `已对称（各 ${p.days} 天）` : `对称日期（去缺失日）`;

  text("phase-heading", `${data.event.name}前后各 ${p.days} 日全话题占比对照（±${state.pwin} 天）`);
  const notice = byId("phase-notice");
  notice.classList.toggle("warn", missing.length > 0 && !state.sym);
  if (missing.length && !state.sym) {
    notice.textContent = "新闻库缺少 " + missing.map(d => dayLabel(data.dates[d + 7])).join("、") + " 的分享记录，可点击上方「对称日期」剔除对应日。";
    notice.hidden = false;
  } else if (state.sym && data.phase_symmetric) {
    notice.textContent = `已剔除缺失日及其事件对称日（上方时间线斜纹标出），两侧各按 ${p.days} 个完整自然日对比。`;
    notice.hidden = false;
  } else {
    notice.hidden = true;
  }

  const deltaMax = Math.max(1, ...SIDES.flatMap(s => {
    const a = p.pre[s], b = p.post[s];
    return Object.keys(meta.topics).map(t => a.shares && b.shares ? Math.abs(100 * (b.topics[t] / b.shares - a.topics[t] / a.shares)) : 0);
  }));
  const topicOrder = Object.keys(meta.topics).map(Number).sort((x, y) => {
    const big = t => Math.max(...SIDES.map(s => p.pre[s].shares && p.post[s].shares
      ? Math.abs(p.post[s].topics[t] / p.post[s].shares - p.pre[s].topics[t] / p.pre[s].shares) : 0));
    return big(y) - big(x) || x - y;
  });

  byId("phase-grid").replaceChildren(...SIDES.map(s => {
    const a = p.pre[s], b = p.post[s];
    const sec = element("section", "phase-side");
    const head = element("div", "phase-side-head");
    const h3 = element("h3", "");
    h3.append(element("i", "legend-dot " + s.toLowerCase()), sideFull(s));
    if (a.shares < 50 || b.shares < 50) h3.append(element("span", "small-sample-badge", "样本较少"));
    head.append(h3, element("span", "phase-kpis", `分享帖 ${fmt(a.shares)} → ${fmt(b.shares)} · 评论 ${fmt(a.comments)} → ${fmt(b.comments)} · 发言人 ${fmt(a.authors)} → ${fmt(b.authors)}`));
    sec.append(head);

    const table = element("table", "phase-table");
    const thd = element("thead"), hrow = element("tr");
    ["新闻话题", `事前 ${p.days} 天`, `事后 ${p.days} 天`, "占比变化"].forEach(t => hrow.append(element("th", "", t)));
    thd.append(hrow);
    table.append(thd);

    const tbd = element("tbody");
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
        element("td", "phase-frac", `${a.topics[t]}/${a.shares} · ${pct(a.topics[t], a.shares)}`),
        element("td", "phase-frac", `${b.topics[t]}/${b.shares} · ${pct(b.topics[t], b.shares)}`),
        tdDelta
      );
      tbd.append(tr);
    });
    table.append(tbd);
    sec.append(table);
    return sec;
  }));
}

/* ─── DESK 02 SECONDARY: EMOTION & DUMBBELL ─── */
function renderEmotion() {
  document.querySelectorAll(".sm-btn").forEach(b => {
    const on = b.dataset.sm === state.sm;
    b.classList.toggle("active", on);
    b.setAttribute("aria-pressed", String(on));
  });
  const cmpAll = meta?.sentiment_comparison?.models;
  const activeM = cmpAll?.[state.sm];
  const otherKey = state.sm === "roberta" ? "vader" : "roberta";
  const otherM = cmpAll?.[otherKey];
  if (activeM) {
    const ex = (activeM.exact_agreement_rate * 100).toFixed(1);
    const wex = (activeM.weighted_exact_agreement_rate * 100).toFixed(1);
    const posP = (activeM.by_class.positive.precision_all * 100).toFixed(1);
    const mf1 = activeM.macro_f1_clear.toFixed(3);
    const extra = otherM ? `（对照 ${otherKey === "roberta" ? "RoBERTa" : "VADER"} 一致率 ${(otherM.exact_agreement_rate * 100).toFixed(1)}%、Macro-F1 ${otherM.macro_f1_clear.toFixed(3)}）` : "";
    text("tone-audit", `${activeM.total} 条盲标分层复核 · ${smLabel()} 精确一致率 ${ex}%（加权 ${wex}%）、清晰三类 Macro-F1 ${mf1}、自动正面精确率 ${posP}%${extra}。`);
  } else {
    const reviewed = meta?.sentiment_audit?.by_vader_class?.positive;
    text("tone-audit", reviewed?.n
      ? `分层复核的 ${reviewed.n} 条自动正面评论中，${reviewed.agree} 条与复核结果一致。选择色块可核对原句。`
      : "选择色块可核对原句。");
  }
  byId("tone-disagree-btn").hidden = !(meta?.sentiment_comparison?.review_cases?.length);
  text("emotion-trend-title", `15 日逐日负面情绪占比（${smLabel()}）`);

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
      b.title = sideFull(side) + " · " + EMOTION_CN[EMOTION_KEYS[i]] + " " + n + "/" + e.n + "（" + pct(n, e.n) + "）\n" + modelTooltip();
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
      seg.push({ x: xAt(i), y: yAt(b.neg / b.n) });
    });
    flush();
    series.forEach((b, i) => {
      if (!b.n) return;
      const small = b.n < 5;
      svg.append(svgEl("circle", {
        cx: xAt(i).toFixed(1), cy: yAt(b.neg / b.n).toFixed(1),
        r: (i >= loIdx && i <= hiIdx) ? 3.2 : 2.6,
        fill: small ? "#ffffff" : color, stroke: color,
        "stroke-width": small ? 1.4 : 0.8, "pointer-events": "none"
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
  text("word-col-label", isPhrases ? "双词短语" : "词");
  text("word-wmode-label", WMODE_UNIT[state.wmode]);

  const sourceRows = isPhrases ? (info.phrases || []) : info.rows;
  const rows = sourceRows.slice(0, 10);
  const top = Math.max(1, ...rows.flatMap(r => [...r.rates, ...r.before_rates]).filter(x => x !== null));
  const unit = 10 ** Math.floor(Math.log10(top));
  const max = [1, 2, 2.5, 5, 10].map(x => x * unit).find(x => x >= top) || top;
  byId("word-axis").replaceChildren(element("span", "", "0"), element("span", "", rate(max / 2)), element("span", "", rate(max)));

  const activeWordA = info.loto?.word_a || state.token;
  const activeWordB = info.loto?.word_b || state.compare;
  const nodes = rows.map(r => {
    const wrap = element("div", "word-row-wrap" + (r.word === state.token ? " selected" : ""));
    const b = element("button", "word-row");
    b.type = "button";
    b.dataset.word = r.word;
    b.setAttribute("aria-pressed", String(r.word === state.token));
    b.title = r.word + " · " + SIDES.map((s, i) => SIDE_CN[s] + " " + r.counts[i] + "/" + info.sizes[s] + "（" + WMODE_UNIT[state.wmode] + " " + rate(r.rates[i]) + "）").join(" · ");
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

    const cmpBtn = element("button", "word-cmp-btn" + (r.word === activeWordB ? " active" : ""), r.word === activeWordB ? "已选" : "对比");
    cmpBtn.type = "button";
    cmpBtn.disabled = r.word === activeWordA;
    cmpBtn.title = r.word === activeWordA ? "当前为主词" : `在上方斜率图中与“${activeWordA}”对比`;
    cmpBtn.onclick = () => commit({ compare: r.word === state.compare ? "" : r.word, ...(state.token ? {} : { token: activeWordA }) });
    wrap.append(b, cmpBtn);
    return wrap;
  });

  if (!nodes.length) {
    nodes.push(element("p", "empty-analysis", isPhrases
      ? "当前范围暂未达到双词短语对比门槛，可点击「看满 15 天」或切回单词榜。"
      : "当前样本较少，不足以生成高频差异榜。可点击「看满 15 天」或在右上搜索任意英文词。"));
  }
  byId("word-rows").replaceChildren(...nodes);
  text("word-foot", "样本基数：自由派 " + fmt(info.sizes.Liberal) + " / 保守派 " + fmt(info.sizes.Conservative) + " 条 · "
    + (info.pinned && !info.pinned.qualified ? "所选词未达到入榜门槛"
      : state.exclude ? "空心虚线圆为排除热帖前频率"
      : isPhrases ? "连续双词短语（≥6 条且 ≥4 人）按差距排序" : `当前按${WMODE_LABEL[state.wmode]}展示`));
}

function renderWordContext() {
  const info = data.text_analysis, pin = info.pinned, summary = byId("pinned-summary");
  text("word-context-title", pin ? "“" + pin.word + "”的语境原句" : "点左侧任意词看原句");
  byId("word-input").value = state.token;
  byId("clear-word").disabled = !state.token;

  if (pin) {
    const header = element("p", "panel-note", `${WMODE_UNIT[state.wmode]} · 命中评论数 / 样本评论数`);
    const cards = element("div", "pin-cards");
    SIDES.forEach((s, i) => {
      const box = element("div", "pin-stat");
      const labelSpan = element("span", "");
      labelSpan.append(element("i", "legend-dot " + s.toLowerCase()), sideFull(s));
      box.append(
        labelSpan,
        element("strong", "", rate(pin.rates[i])),
        element("span", "pin-frac", `${pin.counts[i]} / ${fmt(info.sizes[s])} 条`)
      );
      if (state.exclude && pin.before_rates[i] !== pin.rates[i]) {
        box.append(element("small", "", `排除前 ${rate(pin.before_rates[i])} → 现 ${rate(pin.rates[i])}`));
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
        summary.append(element("p", "panel-note foot-note", "排除热帖后，" + changes.join("；") + "。"));
      }
    }
  } else {
    summary.replaceChildren(element("p", "panel-note", "按各自样本量折算；点左侧任意词即可锁定并对照原句。"));
  }

  byId("concordance-rows").replaceChildren(...SIDES.map(side => {
    const item = info.examples[side][0];
    const art = element("article", "concordance " + side.toLowerCase());
    const metaRow = element("div", "quote-source");
    metaRow.append(element("i", "legend-dot " + side.toLowerCase()), element("b", "", sideFull(side)), element("span", "", item ? item.date + " · " + topicName(item.topic) : "暂无命中"));
    if (item?.sentiment && EMOTION_CN[item.sentiment]) {
      const tp = element("span", "tone-meta", smLabel() + "：" + EMOTION_CN[item.sentiment]);
      tp.title = modelTooltip();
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

/* ─── DESK 04: CROSS-TALK DOT STRIP, SENSITIVITY, GRAPH & TRANSCRIPT ─── */
function renderCrossHero() {
  const dyads = data.network?.cross_event_dyads;
  const mat = data.network?.min_history_matrix || [];
  const stripHost = byId("cross-dot-strip");
  const tblHost = byId("min-history-table");
  const reasonStrip = byId("cross-reason-strip");

  if (!dyads) {
    stripHost.replaceChildren();
    tblHost.replaceChildren();
    reasonStrip.hidden = true;
    return;
  }

  stripHost.replaceChildren(...[["election", "大选"], ["capitol", "国会事件"]].map(([evKey, evName]) => {
    const d = dyads[evKey];
    const row = element("div", "cross-event-row");
    const lbl = element("button", "cross-event-label" + (state.event === evKey ? " active" : ""), evName);
    lbl.type = "button";
    lbl.onclick = () => commit({ event: evKey, lo: -7, hi: 7, topic: -1, inspect: "" });

    const right = element("div");
    const dots = element("div", "cross-dots-wrap");
    if (!d.pair_sizes.length) {
      dots.append(element("span", "dim", "当前阈值下无跨组回复"));
    } else {
      d.pair_sizes.forEach((sz, idx) => {
        for (let k = 0; k < sz; k++) {
          const dot = element("span", "cross-dot" + (idx === 0 ? " top-pair" : ""));
          dot.title = idx === 0
            ? `最活跃的一对用户：共 ${sz} 条直接回复`
            : `第 ${idx + 1} 对用户：${sz} 条直接回复`;
          dots.append(dot);
        }
        if (idx < d.pair_sizes.length - 1) dots.append(element("span", "cross-dot-gap"));
      });
    }
    const tp = d.top_pair;
    let cap;
    if (!d.cross) {
      cap = `0 / ${d.eligible} 条跨组回复（当前历史下限 ≥${state.min_history} 条）。`;
    } else if (evKey === "election" && tp && tp.n >= 3) {
      const ha = tp.history[0][0] + tp.history[0][1];
      const hb = tp.history[1][0] + tp.history[1][1];
      cap = `${d.cross} 条来自 ${d.people_pairs} 对用户 / ${d.threads} 帖；最活跃一对贡献 ${tp.n} 条（双方历史 ${ha} / ${hb} 条）。`;
    } else if (d.pair_sizes.slice(1).every(x => x === 1) && d.people_pairs > 1) {
      cap = `${d.cross} 条来自 ${d.people_pairs} 对用户 / ${d.threads} 帖；最活跃一对贡献 ${tp.n} 条，其余 ${d.people_pairs - 1} 对各 1 条。`;
    } else {
      cap = `${d.cross} 条来自 ${d.people_pairs} 对用户 / ${d.threads} 帖；最活跃一对贡献 ${tp?.n || 0} 条。`;
    }
    right.append(dots, element("p", "cross-dot-cap", cap));
    row.append(lbl, right);
    return row;
  }));

  const tbl = element("table", "mh-table");
  const thd = element("thead"), hr = element("tr");
  ["最低条数", "大选", "国会事件"].forEach((t, idx) => hr.append(element("th", idx ? "num" : "", t)));
  thd.append(hr);
  tbl.append(thd);
  const tbd = element("tbody");
  mat.forEach(r => {
    const tr = element("tr", "mh-row" + (r.cutoff === state.min_history ? " active" : ""));
    tr.append(
      element("td", "", String(r.cutoff)),
      element("td", "num", `${r.election.cross} / ${r.election.eligible}`),
      element("td", "num", `${r.capitol.cross} / ${r.capitol.eligible}`)
    );
    tr.title = `点击切换双方最低历史发言数为 ≥${r.cutoff} 条`;
    tr.onclick = () => commit({ min_history: r.cutoff, author: "", target: "", user: "", inspect: "" });
    tbd.append(tr);
  });
  tbl.append(tbd);
  tblHost.replaceChildren(tbl);

  // Reason strip
  const r5 = mat.find(r => r.cutoff === 5);
  const r6 = mat.find(r => r.cutoff === 6);
  let reasonTxt = "";
  if (r5 && r6 && r5.election.cross - r6.election.cross >= 5) {
    reasonTxt = `大选中最活跃的一对用户，有一人只有 5 条历史发言。最低要求从 5 条调至 6 条后，这对用户的 ${r5.election.cross - r6.election.cross} 条回复一起退出统计。`;
  } else {
    reasonTxt = `当前阈值：历史占比 ≥${Math.round(state.threshold * 100)}%，双方最低历史发言 ≥${state.min_history} 条。点击右侧表格任意行即可实时重算。`;
  }
  const jumpBtn = element("button", "editorial-link callout-action", state.min_history === 6 ? "切回 ≥5 条" : "试看 ≥6 条 →");
  jumpBtn.type = "button";
  jumpBtn.onclick = () => commit({ min_history: state.min_history === 6 ? 5 : 6, author: "", target: "", user: "", inspect: "" });
  reasonStrip.hidden = false;
  reasonStrip.replaceChildren(element("span", "callout-tag", "变化原因"), element("span", "callout-body", reasonTxt), jumpBtn);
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
  const rowGap = 38, topY = 34, W = 480;
  const H = Math.max(118, topY + (maxRows - 1) * rowGap + 28);
  const lx = 148, rx = 332;
  const posL = new Map(), posR = new Map();
  const span = (maxRows - 1) * rowGap;
  leftUsers.forEach((u, i) => posL.set(u.id, { x: lx, y: leftUsers.length === 1 ? topY + span / 2 : topY + (i / (leftUsers.length - 1)) * span, ...u }));
  rightUsers.forEach((u, i) => posR.set(u.id, { x: rx, y: rightUsers.length === 1 ? topY + span / 2 : topY + (i / (rightUsers.length - 1)) * span, ...u }));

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
      d, class: "net-edge" + (isCrossMode ? " cross" : "") + (isAct ? " active-edge" : ""),
      "stroke-width": sw.toFixed(2), opacity: isAct ? 0.92 : 0.48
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
    g.append(svgEl("circle", { cx: pt.x, cy: pt.y, r: r.toFixed(1), fill: COL[pt.group] || INK, stroke: "#ffffff", "stroke-width": 1.8 }));
    const tx = sideAlign === "left" ? pt.x - r - 8 : pt.x + r + 8;
    const anchor = sideAlign === "left" ? "end" : "start";
    const shortId = pt.id.length > 12 ? pt.id.slice(0, 12) : pt.id;
    g.append(
      svgEl("text", { class: "net-uid", x: tx, y: pt.y + 1, "text-anchor": anchor }, shortId),
      svgEl("text", { class: "net-sub", x: tx, y: pt.y + 13, "text-anchor": anchor }, info ? `发 ${info.sent} · 收 ${info.received}` : `${pt.w} 条`)
    );
    const tipText = info
      ? `${pt.id}（${SIDE_CN[pt.group]}）\n发出 ${info.sent} 条 · 收到 ${info.received} 条\n观察窗前 60 天发言 自由/保守：${info.history[0]}/${info.history[1]}\n点击筛选与该用户相关的全部回复`
      : `${pt.id}（${SIDE_CN[pt.group]}）· 点击筛选相关回复`;
    g.addEventListener("pointermove", e => tooltip(e, tipText));
    g.addEventListener("pointerleave", hideTip);
    g.onclick = () => {
      hideTip();
      facetCommit({ user: state.user === pt.id ? "" : pt.id, author: "", target: "", direction: state.direction || "cross" });
    };
    g.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); g.onclick(); } });
    svg.append(g);
  };
  leftUsers.forEach(u => drawNode(posL.get(u.id), "left"));
  rightUsers.forEach(u => drawNode(posR.get(u.id), "right"));
  host.replaceChildren(svg);
}

function renderNetwork() {
  const n = data.network;
  byId("threshold").value = String(state.threshold);
  byId("min-history").value = String(state.min_history);
  renderCrossHero();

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
  grid.append(element("span", "matrix-axis", "发出方 ↓ / 被回复 →"), mkSideLabel("Liberal"), mkSideLabel("Conservative"));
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
    ? `双方均可分组的回复共 ${fmt(n.eligible)} 条（已查询历史 ${fmt(n.sampled)}/${fmt(n.all)}`
      + (fn ? `；因历史 <${state.min_history} 条剔除 ${fmt(fn.insufficient)} 条，混合立场 ${fmt(fn.mixed)} 条` : "") + "）"
    : "没有双方均可分组的直接回复");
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
  let maxTotal = Math.max(5, state.min_history);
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
  const mh = state.min_history;
  const xLo = xOf(1 - th), xHi = xOf(th), yMin = yOf(mh);

  const svg = svgEl("svg", { class: "stance-svg", viewBox: `0 0 ${W} ${H}` });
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

  svg.append(
    svgEl("rect", { x: pL, y: yMin, width: pW, height: pB - yMin, fill: "rgba(17,17,16,0.036)" }),
    svgEl("rect", { x: xLo, y: pT, width: xHi - xLo, height: yMin - pT, fill: "rgba(154,107,47,0.075)" }),
    svgEl("text", { x: (xLo + xHi) / 2, y: pT + 12, "text-anchor": "middle", fill: SHIFT_DOWN, "font-size": 9.5, "font-weight": 600 }, "混合剔除区"),
    svgEl("rect", { x: (pL + pR) / 2 - 48, y: pB - 14, width: 96, height: 12, fill: "rgba(255,255,255,0.88)" }),
    svgEl("text", { x: (pL + pR) / 2, y: pB - 5, "text-anchor": "middle", fill: MUTED, "font-size": 9 }, `历史 <${mh} 条剔除区`)
  );

  [...new Set([1, mh, 20, 100, 1000, 5000])].sort((a, b) => a - b).filter(v => Math.log10(v) <= yMaxLog + 0.01).forEach(tick => {
    const yy = yOf(tick);
    const isMin = tick === mh;
    svg.append(
      svgEl("line", {
        x1: pL, y1: yy, x2: pR, y2: yy,
        stroke: isMin ? "#6e6d68" : "#eceae4",
        "stroke-dasharray": isMin ? "3,2" : "", "stroke-width": isMin ? 1.1 : 0.8
      }),
      svgEl("text", { x: pL - 5, y: yy + 3.2, "text-anchor": "end", fill: isMin ? INK : MUTED, "font-size": 9, "font-weight": isMin ? 700 : 400 }, fmt(tick))
    );
  });

  [[xLo, Math.round((1 - th) * 100) + "%"], [xHi, Math.round(th * 100) + "%"]].forEach(([xx, lbl]) => {
    svg.append(
      svgEl("line", { x1: xx, y1: pT, x2: xx, y2: pB, stroke: SHIFT_DOWN, "stroke-dasharray": "3,2", "stroke-width": 1.1 }),
      svgEl("text", { x: xx, y: pT - 5, "text-anchor": "middle", fill: SHIFT_DOWN, "font-size": 9.5, "font-weight": 700 }, lbl)
    );
  });

  [[0, "0% 仅自由派社区"], [0.5, "50%"], [1, "100% 仅保守派社区"]].forEach(([v, lbl], idx) => {
    svg.append(svgEl("text", { x: xOf(v), y: pB + 14, "text-anchor": idx === 0 ? "start" : idx === 2 ? "end" : "middle", fill: MUTED, "font-size": 9.5 }, lbl));
  });
  svg.append(svgEl("text", { x: (pL + pR) / 2, y: pB + 28, "text-anchor": "middle", fill: MUTED, "font-size": 9 }, "保守派历史发言占比 c / (l + c)　·　纵轴：60 天历史发言总数（对数）"));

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
      `${u.id}（${grpCn[u.group]}）${u.in_cross ? " · 含跨派回复" : ""}\n事件前 60 天：自由 ${u.l} / 保守 ${u.c}（共 ${u.total} 条，保守占比 ${shareTxt}）\n当前范围内涉及直接回复 ${u.replies} 条${(u.group === "Liberal" || u.group === "Conservative") ? "\n点击筛选该用户" : ""}`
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

/* ─── DESK 05: MEDIA SOURCE COVERAGE, SHARED URLS, TOPIC SPACE ─── */
function renderMediaHero() {
  const st = data.domains?.stats;
  if (!st) return;
  const makeBar = (side, num, den, unitTxt) => {
    const ratio = den ? num / den : 0;
    const item = element("div", "msb-item");
    const head = element("div", "msb-head");
    const cls = side.toLowerCase();
    head.append(
      element("span", "msb-side " + cls, SIDE_CN[side] + "社区"),
      element("span", "msb-pct " + cls, den ? (ratio * 100).toFixed(1) + "%" : "—")
    );
    const track = element("div", "msb-track");
    const fill = element("span", "msb-fill " + cls);
    fill.style.width = (ratio * 100) + "%";
    track.append(fill);
    item.append(head, track, element("span", "msb-sub", `${fmt(num)} / ${fmt(den)} ${unitTxt}`));
    return item;
  };
  byId("media-unique-bars").replaceChildren(
    makeBar("Liberal", st.overlap_domains, st.liberal_domains, "个来源"),
    makeBar("Conservative", st.overlap_domains, st.conservative_domains, "个来源")
  );
  byId("media-post-bars").replaceChildren(
    makeBar("Liberal", st.liberal_shared_posts, st.liberal_shares, "篇分享"),
    makeBar("Conservative", st.conservative_shared_posts, st.conservative_shares, "篇分享")
  );

  const mr = meta?.media_robustness?.events?.[state.event];
  const fullWindow = state.lo === -7 && state.hi === 7 && state.topic === -1;
  let permTxt = `Jaccard 集合重合度 ${(st.jaccard * 100).toFixed(1)}%（按两边来源数量算，理论上限仅 ${(st.jaccard_upper_bound * 100).toFixed(1)}%）。`;
  if (fullWindow && mr?.stats) {
    const eq = mr.stats.equal_count_jaccard_pct;
    const sh = mr.stats.within_day_shuffle_jaccard_pct;
    permTxt += ` 3,000 次对照：等量抽样中位数 ${(eq.p50 * 100).toFixed(1)}%（P2.5–P97.5: ${(eq.p2_5 * 100).toFixed(1)}%–${(eq.p97_5 * 100).toFixed(1)}%）；日内打乱中位数 ${(sh.p50 * 100).toFixed(1)}%（${(sh.p2_5 * 100).toFixed(1)}%–${(sh.p97_5 * 100).toFixed(1)}%）。`;
  }
  text("media-perm-note", permTxt);

  const pairedN = mr?.stats?.paired_comment_urls || 0;
  const pairedComments = mr?.stats?.paired_comments_total || 0;
  const uStrip = byId("shared-url-strip");
  const uText = fullWindow && pairedN > 0
    ? `若进一步要求新闻链接完全相同，两个社区共有 ${fmt(st.exact_shared_urls)} 个规范化链接；回查完整归档后，其中 ${pairedN} 条报道在两社区均有评论（合计 ${fmt(pairedComments)} 条），可同篇对比情绪与用词。`
    : fullWindow
      ? `若进一步要求新闻链接完全相同，两个社区共有 ${fmt(st.exact_shared_urls)} 个规范化链接；两社区帖子均已匹配，但暂无双边都有评论的配对报道。`
      : `若进一步要求新闻链接完全相同，当前范围共有 ${fmt(st.exact_shared_urls)} 个规范化链接。分享来自同一家媒体和分享同一篇报道是两个不同问题。`;
  const uBtn = element("button", "editorial-link callout-action", pairedN > 0 && fullWindow ? "查看配对报道与情绪 →" : "查看共有链接 →");
  uBtn.type = "button";
  uBtn.onclick = () => showSharedUrls();
  uStrip.replaceChildren(element("span", "callout-tag", "同一条新闻"), element("span", "callout-body", uText), uBtn);
}

function activeWeightTopicId() {
  if (state.topic > 0) return state.topic;
  const top = (data.topics || []).find(t => t.id > 0);
  return top ? top.id : 1;
}

function renderModelPanel() {
  renderMediaHero();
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
    host.replaceChildren(element("p", "empty-analysis", "当前事件没有可展示的帖子。"));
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
  svg.append(
    svgEl("line", { x1: padX - 18, y1: H / 2, x2: W - padX + 18, y2: H / 2, stroke: "#eceae4", "stroke-width": 0.8 }),
    svgEl("line", { x1: W / 2, y1: padY - 12, x2: W / 2, y2: H - padY + 12, stroke: "#eceae4", "stroke-width": 0.8 })
  );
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
    const fill = isHit ? (topicColorMode === "topic" ? (TOPIC_COLORS[p.topic] || "#6e6d68") : (COL[p.side] || INK)) : "#d4d2cb";
    const r = isHit ? (3.2 + Math.min(10.5, Math.sqrt(Math.max(1, p.period_comments)) * 0.7)) : 2.3;
    const opacity = isSel ? 1 : (isHit ? (inBrush ? 0.82 : 0.18) : 0.36);

    const dot = svgEl("circle", {
      cx: xOf(p.x).toFixed(1), cy: yOf(p.y).toFixed(1),
      r: (isSel ? r + 1.5 : r).toFixed(1),
      fill, opacity, stroke: isSel ? INK : "#ffffff", "stroke-width": isSel ? 2.0 : 0.8,
      class: "map-dot" + (isSel ? " selected-thread" : "")
    });
    const tLabel = p.translation ? `${p.translation}\n` : "";
    const top2Txt = (p.top2 || []).map(([tid, sh]) => `${TOPIC_SHORT[tid] || topicName(tid)} ${(sh * 100).toFixed(0)}%`).join(" / ");
    dot.addEventListener("pointermove", ev => tooltip(ev,
      `${tLabel}${p.title.slice(0, 88)}\n${SIDE_CN[p.side]} · ${topicName(p.topic)} · ${p.domain || "无域名"}\n窗口命中 ${p.period_comments} 条 / 全窗 ${p.comments} 条 · 置信度 ${(p.confidence * 100).toFixed(1)}%\n主分布：${top2Txt}\n查看这篇帖子的评论`
    ));
    dot.addEventListener("pointerleave", hideTip);
    dot.onclick = ev => { ev.stopPropagation(); hideTip(); commit({ inspect: state.inspect === p.id ? "" : p.id, side: p.side }); };
    svg.append(dot);
  });

  const centroids = (space.centroids || []).map(c => ({
    ...c, sx: xOf(c.x), sy: yOf(c.y), label: `T${c.id} ${TOPIC_SHORT[c.id] || c.name.slice(0, 4)}`,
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
    g.onclick = ev => { ev.stopPropagation(); hideTip(); commit({ topic: state.topic === c.id ? -1 : c.id, inspect: "" }); };
    g.addEventListener("keydown", ev => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); g.onclick(ev); } });
    svg.append(g);
  });
  svg.append(brushRect);

  const svgPoint = ev => {
    const rect = svg.getBoundingClientRect();
    return { x: ((ev.clientX - rect.left) / rect.width) * W, y: ((ev.clientY - rect.top) / rect.height) * H };
  };
  bg.addEventListener("pointerdown", ev => {
    if (ev.button !== 0) return;
    const pt = svgPoint(ev);
    mapDrag = { x0: pt.x, y0: pt.y, x1: pt.x, y1: pt.y };
    bg.setPointerCapture(ev.pointerId);
    brushRect.removeAttribute("hidden");
    brushRect.setAttribute("x", String(pt.x)); brushRect.setAttribute("y", String(pt.y));
    brushRect.setAttribute("width", "0"); brushRect.setAttribute("height", "0");
  });
  bg.addEventListener("pointermove", ev => {
    if (!mapDrag) return;
    const pt = svgPoint(ev);
    mapDrag.x1 = Math.max(0, Math.min(W, pt.x)); mapDrag.y1 = Math.max(0, Math.min(H, pt.y));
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
    if (bx1 - bx0 < 8 && by1 - by0 < 8) { if (mapBrushIds) { mapBrushIds = null; renderTopicMap(); } return; }
    const hits = pts.filter(p => {
      const px = xOf(p.x), py = yOf(p.y);
      return p.active && !p.excluded && px >= bx0 && px <= bx1 && py >= by0 && py <= by1;
    });
    mapBrushIds = hits.map(p => p.id);
    renderTopicMap();
  });
  host.replaceChildren(svg);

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
    if (topT && Number(topT[0]) >= 0) {
      const tBtn = element("button", "editorial-link", "按框内主议题筛选");
      tBtn.type = "button";
      tBtn.onclick = () => { mapBrushIds = null; commit({ topic: Number(topT[0]), inspect: "" }); };
      acts.append(tBtn);
    }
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
  text("topic-map-note", `共 ${pts.length} 篇抽样帖，当前有评论命中的帖子为 ${activeCount} 篇。拖动框选一组帖子。`);
}

function renderTopicWeights() {
  const tsMeta = meta?.topic_space;
  if (!tsMeta) return;
  const activeTid = activeWeightTopicId();
  text("weight-heading", `T${activeTid} ${topicName(activeTid)} · 特征词权重`);
  text("model-quality-badge", "按词语对主题的贡献排序");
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
    b.title = `权重 ${item.weight.toFixed(3)} · 点击跳转「02 同题用词」查语境`;
    const track = element("span", "weight-track");
    const fill = element("span", "weight-fill");
    fill.style.width = Math.max(2, item.weight * 100) + "%";
    fill.style.background = topicColorMode === "topic" ? (TOPIC_COLORS[activeTid] || "#3d3c39") : "#3d3c39";
    track.append(fill);
    b.append(element("span", "weight-word", item.word), track, element("span", "weight-val", item.weight.toFixed(2)));
    b.onclick = () => facetCommit({ panel: "words", topic: activeTid, token: item.word, mode: item.word.includes(" ") ? "phrases" : "words", lo: -7, hi: 7 });
    return b;
  }));
  const simRow = (tsMeta.topic_similarity || [])[activeTid - 1] || [];
  const nearest = simRow.map((v, idx) => ({ tid: idx + 1, sim: v })).filter(x => x.tid !== activeTid).sort((a, b) => b.sim - a.sim).slice(0, 3);
  byId("topic-neighbors").replaceChildren(
    element("span", "", "相关议题　"),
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
    (() => { const d = element("div", "dom-stat highlight"); d.append(element("span", "", "共有链接"), element("strong", "", fmt(st.exact_shared_urls || 0))); return d; })()
  );
  const maxRate = Math.max(0.001, ...SIDES.flatMap(key => {
    const size = key === "Liberal" ? st.liberal_shares : st.conservative_shares;
    return (dom[key] || []).map(row => row.shares / Math.max(1, size));
  }));
  byId("domain-chart").replaceChildren(...SIDES.map(side => {
    const rows = dom[side] || [];
    const total = side === "Liberal" ? st.liberal_shares : st.conservative_shares;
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
        b.title = `${item.domain} · 分享 ${item.shares} 篇（${pct(item.shares, total)}）· 样本评论 ${item.comments} 条${item.shared ? " · 双方共有媒体源" : ""}\n查看该来源的讨论`;
        const nw = element("span", "domain-name-wrap");
        nw.append(element("span", "domain-name", item.domain));
        if (item.shared) nw.append(element("span", "shared-badge", "共有"));
        const bar = element("span", "domain-bar");
        const fill = element("span", "domain-fill");
        fill.style.width = (item.shares / total / maxRate) * 100 + "%";
        bar.append(fill);
        b.append(nw, bar, element("span", "domain-val", `${item.shares} · ${pct(item.shares, total)}`));
        b.onclick = () => commit({ domain: state.domain === item.domain ? "" : item.domain, inspect: "" });
        sec.append(b);
      });
    }
    return sec;
  }));
  text("domain-note", "条长表示该来源占本社区分享的比例，两边共用刻度。点击来源查看相关讨论。");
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
  left.append(codeA, element("span", "", SIDE_CN[pair.group_a] + " · 历史发言 自由/保守 " + histA[0] + "/" + histA[1]));
  const arrows = element("div", "dyad-arrows");
  arrows.append(element("span", "", pair.ab + " 次 →"), element("span", "", "← " + pair.ba + " 次"));
  const right = element("div", "dyad-user right");
  const codeB = element("code", ""); codeB.append(element("i", "legend-dot " + pair.group_b.toLowerCase()), pair.b);
  right.append(codeB, element("span", "", SIDE_CN[pair.group_b] + " · 历史发言 自由/保守 " + histB[0] + "/" + histB[1]));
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

/* ─── ACTIVE FILTER CHIPS & FINDINGS ─── */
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
    const rm = element("button", "filter-chip exclude-chip", "已排除：" + shortTitle + " ×");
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
      && !state.domain && !state.exclude && !state.inspect && !state.sentiment && !state.direction
      && !state.user && !state.author && !state.target && !state.location
      && state.threshold === DEFAULT.threshold
      && (f.min_history === undefined || state.min_history === f.min_history);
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
    ? (state.sym && data.phase_symmetric ? `对称前后各 ${data.phase_symmetric.days} 日` : `前后各 ${state.pwin} 日`)
    : dateRange);
  byId("all-dates").disabled = state.lo === -7 && state.hi === 7;
  text("timeline-note", state.panel === "phase"
    ? (state.sym && data.phase_symmetric ? "斜纹标出两侧剔除的日期" : "点选或拖选日期查看样本评论")
    : state.metric === "shares" ? "全库分享帖 · 缺表示原库缺失日"
      : state.metric === "weighted" ? "按抽样概率倒数加权估算"
        : removed ? "斜纹虚线为排除前数量" : "点击或拖选日期 · 上自由派，下保守派");

  const cWrap = byId("compact-exclude-wrap");
  if (removed && state.panel !== "overview") {
    cWrap.hidden = false;
    text("compact-exclude-label", `已排除 ${exList.length} 帖`);
  } else {
    cWrap.hidden = true;
  }

  text("concentration-heading", hasFacets() ? "命中评论的帖子占比" : "单帖评论占比");
  text("topics-heading", "新闻话题分布");
  text("context-heading", data.inspected ? "所选帖子原句" : "评论原句");

  byId("undo").disabled = !undoStack.length;
  byId("reset").disabled = JSON.stringify(state) === JSON.stringify(DEFAULT);
  const panelNames = { overview: "讨论概览", words: "同题用词", phase: "事件前后", replies: "跨社区回复", model: "新闻来源" };
  text("status", exList.length ? "已排除 " + exList.length + " 篇热帖 · " + panelNames[state.panel] : panelNames[state.panel]);

  renderFindings();
  renderLeadCopy();
  renderFilters();
  renderConcentration();
  if (state.panel === "overview") {
    renderPeakShift();
    renderTopics();
    renderExamples();
    renderSamplingSensitivity();
  } else {
    renderTopics();
  }
  if (state.panel === "words") { renderLoto(); renderEmotion(); renderWordPlot(); renderWordContext(); }
  if (state.panel === "phase") renderPhase();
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

function showToneDisagreements() {
  const cases = meta?.sentiment_comparison?.review_cases || [];
  const buckets = [
    ["roberta_fixed_vader", "Twitter-RoBERTa 修正 VADER"],
    ["vader_fixed_roberta", "VADER 修正 Twitter-RoBERTa"],
    ["both_wrong", "两模型均与人工复核不一致"],
  ];
  const nAudit = meta?.sentiment_comparison?.models?.vader?.total || meta?.sentiment_audit?.total || 0;
  const nodes = [element("p", "", `以下样例来自 ${nAudit} 条单人盲标分层复核集，用于展示自动分类与人工复核不一致的典型语境（反讽、缺语境、极性反转等）。`)];
  buckets.forEach(([key, heading]) => {
    const items = cases.filter(c => c.bucket === key);
    if (!items.length) return;
    nodes.push(element("h3", "", `${heading}（展示 ${items.length} 条）`));
    items.forEach(c => {
      const q = element("div", "detail-quote " + c.community.toLowerCase());
      q.append(element("small", "", `${c.event === "election" ? "大选" : "国会"} · ${SIDE_CN[c.community]} · 复核：${EMOTION_CN[c.human_class] || c.human_class} · VADER：${EMOTION_CN[c.vader_class]}（${c.vader_score.toFixed(2)}）· RoBERTa：${EMOTION_CN[c.roberta_class]}（${c.roberta_score.toFixed(2)}）`));
      const body = element("p", "");
      appendFormattedText(body, c.text);
      q.append(body);
      if (c.note) q.append(element("small", "", "备注：" + c.note));
      nodes.push(q);
    });
  });
  openDrawer("SENTIMENT AUDIT CASES", "模型与人工复核不一致原句", nodes);
}

function renderSamplingSensitivity() {
  const sec = byId("sensitivity-section");
  const wrap = byId("sensitivity-table-wrap");
  const noteEl = byId("sensitivity-note");
  const ss = meta?.sampling_sensitivity;
  if (!sec || !wrap || !ss?.scales?.length) {
    if (sec) sec.hidden = true;
    return;
  }
  sec.hidden = false;
  const tbl = element("table", "sens-table");
  const thead = element("thead"), hr = element("tr");
  ["抽样规模", "匹配帖", "有效评论", "11/3 最热帖占比", "11/3 移除后人数峰", "term / election（评论）", "麦康奈尔 term 占比", "跨组：自由派", "跨组：保守派"].forEach((h, i) => {
    hr.append(element("th", i >= 1 ? "num" : "", h));
  });
  thead.append(hr);
  tbl.append(thead);
  const tbody = element("tbody");
  ss.scales.forEach(s => {
    const tr = element("tr", s.scale === "8" ? "current-scale" : (s.scale === "full" ? "full-scale" : ""));
    const f = s.funnel;
    const f1 = s.finding1_nov3;
    const f2 = s.finding2_term_vs_election;
    const elL = s.finding4_cross.election.thr80_min5.Liberal;
    const elC = s.finding4_cross.election.thr80_min5.Conservative;
    const caL = s.finding4_cross.capitol.thr80_min5.Liberal;
    const caC = s.finding4_cross.capitol.thr80_min5.Conservative;
    const peakTxt = (() => {
      const d = new Date("2020-11-03T12:00:00Z");
      d.setUTCDate(d.getUTCDate() + f1.peak_author_offset_after);
      return `${d.getUTCMonth() + 1}/${d.getUTCDate()}${f1.author_peak_shifts_after_exclude ? "（转移）" : ""}`;
    })();
    const cells = [
      s.scale === "8" ? `${s.label}（归档复算）` : s.label,
      fmt(f.matched_threads),
      fmt(f.valid_comments),
      `${f1.top_post_share_pct.toFixed(1)}%`,
      peakTxt,
      `${f2.term_rates_before.comment.toFixed(1)} / ${f2.election_rates_before.comment.toFixed(1)}${f2.reversal_on_exclude ? "（反转）" : ""}`,
      `${f2.mcconnell_term_share_pct.toFixed(1)}%`,
      `${elL.cross}/${elL.eligible} · ${caL.cross}/${caL.eligible}`,
      `${elC.cross}/${fmt(elC.eligible)} · ${caC.cross}/${fmt(caC.eligible)}`,
    ];
    cells.forEach((val, i) => tr.append(element("td", i >= 1 ? "num" : "", val)));
    tbody.append(tr);
  });
  tbl.append(tbody);
  wrap.replaceChildren(tbl);
  noteEl.textContent = "说明：各规模均以固定种子 42 独立分层抽样（非嵌套抽样，故每日 32 帖未抽中投票日 422 条爆款帖）；公开归档复算 8 帖与主样本相差 ≤2 条评论 / ≤3 条可分组回复。跨组列格式为“大选 · 国会”（阈值 ≥80%、历史 ≥5 条）；全量 4,099 帖下保守派跨组回复在历史 ≥10 条时均为 0。";
}

function showSharedUrls() {
  const mr = meta?.media_robustness?.events?.[state.event];
  const list = mr?.shared_urls || [];
  const pairedN = mr?.stats?.paired_comment_urls || 0;
  const pairedTot = mr?.stats?.paired_comments_total || 0;
  const nodes = [element("p", "", `${data.event.name}窗口内，按规范化新闻链接匹配，两社区共有 ${list.length} 条完全相同的报道链接；回查完整归档后，其中 ${pairedN} 条在两社区均有评论（合计 ${fmt(pairedTot)} 条）。以下优先展示双边均有评论的配对报道。`)];
  const mkSentRow = (modelLabel, obj) => {
    const row = element("div", "paired-sent-row");
    row.append(element("span", "ps-label", modelLabel));
    const bar = element("span", "ps-bar");
    if (obj && obj.n > 0) {
      [["neg", obj.negative_pct], ["neu", obj.neutral_pct], ["pos", obj.positive_pct]].forEach(([cls, pctVal]) => {
        if (pctVal > 0) {
          const seg = element("i", "ps-seg " + cls);
          seg.style.width = pctVal + "%";
          bar.append(seg);
        }
      });
      row.append(bar, element("span", "ps-val", `负${obj.negative_pct.toFixed(0)}% 中${obj.neutral_pct.toFixed(0)}% 正${obj.positive_pct.toFixed(0)}%`));
    } else {
      row.append(element("span", "ps-val", "—"));
    }
    return row;
  };
  list.forEach(item => {
    const box = element("div", "detail-quote" + (item.has_paired_comments ? " paired-hit" : ""));
    box.append(
      element("small", "", `${item.domain} · ${topicName(item.topic)} · 自由 ${item.l_shares} 分享 / ${item.l_comments} 评论 · 保守 ${item.c_shares} 分享 / ${item.c_comments} 评论${item.has_paired_comments ? "（双边有配对评论）" : ""}`),
      element("p", "", item.title)
    );
    if (item.has_paired_comments && item.sentiment) {
      const sGrid = element("div", "paired-sent-grid");
      SIDES.forEach(s => {
        const col = element("div", "paired-sent-col " + s.toLowerCase());
        const st = item.sentiment[s];
        col.append(
          element("strong", "", `${SIDE_CN[s]}（${st?.vader?.n || 0} 条）`),
          mkSentRow("VADER", st?.vader),
          mkSentRow("RoBERTa", st?.roberta)
        );
        sGrid.append(col);
      });
      box.append(sGrid);
    }
    if (item.has_paired_comments && item.top_words && (item.top_words.Liberal?.length || item.top_words.Conservative?.length)) {
      const wRow = element("div", "paired-words-row");
      [["Liberal", "自由派特征词"], ["Conservative", "保守派特征词"]].forEach(([s, lbl]) => {
        const ws = (item.top_words[s] || []).map(w => `${w.word} (${w.l}/${w.c})`).join("、");
        if (ws) {
          const sp = element("small", s.toLowerCase(), `${lbl}：${ws}`);
          wRow.append(sp);
        }
      });
      box.append(wRow);
    }
    if (item.has_paired_comments && item.sample_comments) {
      SIDES.forEach(s => {
        const sc = item.sample_comments[s] || [];
        sc.forEach(cm => {
          const tag = cm.roberta_class ? ` · VADER ${EMOTION_CN[cm.sentiment_class]} / RoBERTa ${EMOTION_CN[cm.roberta_class]}` : "";
          const p = element("small", "", `［${SIDE_CN[s]} ${cm.date}${tag}］ ${cm.text}`);
          p.style.color = s === "Liberal" ? BLUE : RED;
          box.append(p);
        });
      });
    }
    nodes.push(box);
  });
  if (!list.length) nodes.push(element("p", "", "当前事件未检测到完全相同的规范化新闻链接。"));
  openDrawer("SHARED ARTICLES", `${data.event.name} · 两社区共同分享的报道链接`, nodes);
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
  const intro = element("p", "", `当前范围内自由派共有 ${fmt(dom.stats.liberal_domains)} 个域名、保守派 ${fmt(dom.stats.conservative_domains)} 个域名，交集 ${fmt(dom.stats.overlap_domains)} 个（Jaccard ${(dom.stats.jaccard * 100).toFixed(1)}%，理论上限 ${(dom.stats.jaccard_upper_bound * 100).toFixed(1)}%）。以下按双派合计分享量展示前 60 个域名。`);
  openDrawer("MEDIA SOURCES", "按分享量排列的前 60 个来源", [intro, ...rows]);
}

function showMethodology() {
  const cmp = meta?.sentiment_comparison?.models;
  const ta = meta?.topic_audit;
  let vText;
  if (cmp) {
    vText = `${cmp.vader.total} 条单人盲标分层复核结果：VADER 精确一致率 ${(cmp.vader.exact_agreement_rate * 100).toFixed(1)}%（加权 ${(cmp.vader.weighted_exact_agreement_rate * 100).toFixed(1)}%，Macro-F1 ${cmp.vader.macro_f1_clear.toFixed(3)}，自动正面精确率 ${(cmp.vader.by_class.positive.precision_all * 100).toFixed(1)}%）；Twitter-RoBERTa 精确一致率 ${(cmp.roberta.exact_agreement_rate * 100).toFixed(1)}%（加权 ${(cmp.roberta.weighted_exact_agreement_rate * 100).toFixed(1)}%，Macro-F1 ${cmp.roberta.macro_f1_clear.toFixed(3)}，自动正面精确率 ${(cmp.roberta.by_class.positive.precision_all * 100).toFixed(1)}%）。`;
  } else {
    vText = "情绪由 VADER 按 ±0.05 阈值自动判定，因政治评论常见反讽与引用，存在显著误差。";
  }
  const tText = ta
    ? `清除新闻正文模板噪声后，用 TF-IDF + NMF 提取 ${ta.selected} 个主题（双种子主题词 Jaccard 1.000）；散点图采用余弦距离 t-SNE 投影（perplexity=35, init=pca, seed=42，轮廓系数 ${meta?.topic_space?.silhouette?.toFixed(3) ?? "—"}）。`
    : "10 个新闻话题及未归类项由 NMF 主题模型基于原新闻正文训练得到。";

  openDrawer("METHODOLOGY & DATA NOTES", "数据来源与统计口径说明", [
    element("p", "", "本系统对比美国 Reddit 自由派社区（r/Liberal）与保守派社区（r/Conservative）在 2020 年美国大选（10/27–11/10）与 2021 年国会大厦事件（12/30–1/13）两个 15 天窗口内的讨论变化，所有日期按美国东部自然日统计。"),
    element("h3", "", "1. 数据集版本与逆概率加权"),
    element("p", "", "新闻分享取自 Reddit Ideology Database v2（Mendeley Data v1 与 v2 发布页均标注 226,010 篇原始记录，项目固定使用 v2 快照），帖子与评论来自 Arctic Shift。在有评论且链接可用的新闻中，自由派社区全取，保守派社区每天最多随机抽取 8 篇。加权评论量按每帖抽取概率的倒数估算。11 月 10 日保守派 8 篇抽样帖归档计数虽非零，但落入统计窗口内的有效评论为 0。"),
    element("h3", "", "2. 主题建模与三种词频等权口径"),
    element("p", "", tText + " 评论继承所属新闻主题。差异榜按标准化对数优势比排序（单词 ≥20 条且 ≥5 人，双词 ≥6 条且 ≥4 人），支持评论等权、作者等权与帖子等权三种汇总。"),
    element("h3", "", "3. 情感模型对照与误差说明"),
    element("p", "", vText + " 加权指标按 event × community × vader_class 12 层逆概率还原，供相对比较参考。"),
    element("h3", "", "4. 直接回复与用户分组"),
    element("p", "", "主样本两个社区的全部 3,032 条直接回复均已完成事件前 60 天两社区发言历史查询（100% 普查，无回复抽样；原 1,383 条沿用 Arctic Shift 实时接口缓存，其余 1,649 条由 open-index/arctic 公开归档镜像补全，重合部分计数精确一致率 100.0%）。支持调整最低历史发言占比（70%/80%/90%）与最低历史条数（3/5/6/10/20 条）。"),
    element("h3", "", "5. 排除帖子、抽样规模敏感性与零假设对照"),
    element("p", "", "排除一篇帖子后，所有日期都会扣除该帖下的评论和回复；新闻分享总量不变。保守派抽样规模敏感性对照基于同一公开归档对比每日 8 / 16 / 32 帖及全量 4,099 帖（79,391 条评论、42,300 条直接回复）。媒体来源重合度采用 3,000 次等量抽样与日内置换作为随机基线。"),
    element("p", "", "原始资料来源：Reddit Ideology Database v2（Ravi & Vela, 2023）、Arctic Shift、open-index/arctic 与 Binxk/pushshift-reddit 公开历史归档。")
  ]);
}

function showPosts() {
  const rows = data.groups.map(g => {
    const b = element("button", "detail-row" + (g.id === state.inspect ? " selected" : ""));
    b.type = "button";
    b.append(element("strong", "", fmt(g.count) + " 条评论 · " + topicName(g.topic) + (g.domain ? " · " + g.domain : "")), element("span", "", g.translation ? g.translation + "（" + g.title + "）" : g.title));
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
    b.append(element("strong", "", t.name), element("span", "", "自由派 " + fmt(t.Liberal) + " 条 · 保守派 " + fmt(t.Conservative) + " 条"));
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
      const metaLine = item.date + " · " + topicName(item.topic) + (item.sentiment && EMOTION_CN[item.sentiment] ? ` · ${smLabel()}：${EMOTION_CN[item.sentiment]}` : "");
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
    btn.onclick = () => { closeDrawer(); facetCommit({ author: source, target, user: "", direction: state.direction || "", location: pair.community, side: pair.community }); };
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
  nodes.push(element("p", "", `当前范围双方均可分组的直接回复共 ${n.eligible} 条，其中跨派回复 ${n.cross} 条（${pct(n.cross, n.eligible)}）。按同帖内有向用户对去重后为 ${n.unique_cross_directions}/${n.unique_directions}；按帖子分别统计，跨组用户对共 ${n.unique_cross_pairs} 对。`));
  if (n.funnel?.total) {
    const f = n.funnel.total;
    const sampleStep = f.unsampled > 0
      ? `→ 查询历史 ${fmt(f.sampled)} 条（未查询 ${fmt(f.unsampled)} 条）`
      : `→ 已全量查询历史 ${fmt(f.sampled)} 条（100% 普查）`;
    nodes.push(element("p", "", `样本漏斗：全部直接回复 ${fmt(f.all)} 条 ${sampleStep} → 历史不足 <${state.min_history} 条剔除 ${fmt(f.insufficient)} 条、混合立场 ${fmt(f.mixed)} 条 → 最终双方可分组 ${fmt(f.eligible)} 条。`));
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
      b.append(element("strong", "", "第 " + r.rank + " 名 · " + r.id + "（" + SIDE_CN[r.group] + "）"), element("span", "", "发出 " + r.n + " 次回复 · 涉及 " + r.others + " 位对象"));
      b.onclick = () => { closeDrawer(); facetCommit({ author: r.id, target: "", user: "", direction: state.direction || "cross" }); };
      nodes.push(b);
    });
  }
  nodes.push(element("h3", "", "所有直接来回对话"));
  if (!n.pairs.length) nodes.push(element("p", "", "当前范围内没有符合条件的回复对话。"));
  n.pairs.forEach(pair => {
    const b = element("button", "detail-row");
    b.type = "button";
    b.append(element("strong", "", pair.a + " 与 " + pair.b + " · 共 " + pair.n + " 条"), element("span", "", topicName(pair.topic) + " · 发生于 " + sideFull(pair.community)));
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
    element("p", "", "分母为双方均可分组的直接回复。少于 50 条或来自少于 5 篇帖的话题只作为小样本观察，不参与正式占比排名。"
      + (sort === "rate" && !rows.some(qualified) ? "（当前没有话题满足正式比例排序门槛。）" : ""))
  ];
  rows.forEach(r => {
    const b = element("button", "detail-row");
    b.type = "button";
    b.append(element("strong", "", r.name + " · 跨派 " + r.cross + " / " + r.n + "（" + pct(r.cross, r.n) + "）"), element("span", "", "来自 " + r.threads + " 篇帖" + (r.n < 50 || r.threads < 5 ? " · 样本较少" : "")));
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
    if (bef !== null && bef !== cur && state.exclude) msg += "\n排除热帖前：" + fmt(bef) + unit;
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
    commit({ event: b.dataset.event, lo: 0, hi: 0, topic: -1, exclude: "", inspect: "", sym: false, compare: "", ...CLEAR_FACETS });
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
  if (data.selected && ids.length < 10) commit({ exclude: [...ids, data.selected.id].join(","), inspect: "" });
  else if (ids.length) commit({ exclude: "", inspect: "" });
};
byId("restore-excluded").onclick = () => { if (!loading) commit({ exclude: "", inspect: "" }); };
byId("compact-restore").onclick = () => { if (!loading) commit({ exclude: "", inspect: "" }); };
document.querySelectorAll(".finding-btn").forEach(b => b.onclick = () => {
  const f = FINDINGS[b.dataset.finding];
  if (f) { activePairIdx = 0; lotoHoverId = null; commit({ ...DEFAULT, ...f }); }
});
document.querySelectorAll(".mode-btn").forEach(b => b.onclick = () => commit({ mode: b.dataset.termMode }));
document.querySelectorAll(".wmode-btn").forEach(b => b.onclick = () => commit({ wmode: b.dataset.wmode }));
document.querySelectorAll(".loto-sort-btn").forEach(b => b.onclick = () => {
  lotoSort = b.dataset.lotoSort;
  if (data && state.panel === "words") renderLoto();
});
document.querySelectorAll(".pwin-btn").forEach(b => b.onclick = () => commit({ pwin: Number(b.dataset.pwin) }));
document.querySelectorAll(".sm-btn").forEach(b => b.onclick = () => commit({ sm: b.dataset.sm }));
byId("undo").onclick = () => {
  if (!undoStack.length) return;
  keyAnchor = keyCursor = null;
  const prev = undoStack.pop();
  const serverKeys = Object.keys(state).filter(k => !CLIENT_ONLY_KEYS.includes(k));
  const needsFetch = serverKeys.some(k => prev[k] !== state[k]);
  state = prev;
  if (needsFetch) refresh();
  else { saveURL(); render(); }
};
byId("reset").onclick = () => { activePairIdx = 0; lotoHoverId = null; commit(DEFAULT); };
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
byId("clear-word").onclick = () => commit({ token: "", compare: "", inspect: "" });
byId("emotion-scope").onclick = () => commit({ emotion_scope: state.emotion_scope === "all" ? "word" : "all" });
byId("tone-disagree-btn").onclick = () => showToneDisagreements();
byId("word-more").onclick = () => data && showExamples(true);
byId("threshold").onchange = e => commit({ threshold: Number(e.target.value), author: "", target: "", user: "", inspect: "" });
byId("min-history").onchange = e => commit({ min_history: Number(e.target.value), author: "", target: "", user: "", inspect: "" });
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
    text("status", "暂时无法加载数据，请刷新页面");
    console.error(error);
  }
});
