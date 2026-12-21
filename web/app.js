const state = {
  demoMode: false,
  authenticated: false,
  env: "",
  apps: [],
  containers: [],
  volumes: [],
  secrets: [],
  history: [],
  activeStream: null,
  execStream: null,
  execAppId: null,
  execAppStopped: false,
  refreshTimer: null,
  presets: JSON.parse(localStorage.getItem("modal_studio_presets") || "[]"),
};

const DEMO_DATA = {
  status: {
    installed: true,
    authenticated: true,
    version: "modal 1.2.4 (Demo)",
    profile: "my-workspace",
    profiles: ["my-workspace", "prod-team"],
    environments: ["main", "staging", "dev"],
  },
  apps: [
    { app_id: "ap-9xK2mPqR1v", description: "sdxl-image-api", state: "deployed", tasks: 2, created_at: "2026-12-09 14:22" },
    { app_id: "ap-4nL8wTzB6c", description: "whisper-transcriber", state: "deployed", tasks: 1, created_at: "2026-12-08 09:15" },
    { app_id: "ap-7qP1vXeM3k", description: "llm-batch-eval", state: "ephemeral", tasks: 3, created_at: "2026-12-10 16:05" },
    { app_id: "ap-2cR5jHyD8s", description: "old-rag-indexer", state: "stopped", tasks: 0, created_at: "2026-11-29 19:40" },
  ],
  containers: [
    { container_id: "ta-01JEX9A2K8M", app_id: "ap-9xK2mPqR1v", app_name: "sdxl-image-api", start_time: "2026-12-10 16:12" },
    { container_id: "ta-01JEX9C7P4Q", app_id: "ap-7qP1vXeM3k", app_name: "llm-batch-eval", start_time: "2026-12-10 16:28" },
  ],
  volumes: [
    { name: "model-weights-cache", created_at: "2026-10-12 11:00" },
    { name: "training-datasets", created_at: "2026-11-03 08:45" },
    { name: "audio-outputs", created_at: "2026-12-01 17:30" },
  ],
  secrets: [
    { name: "huggingface-token", created_at: "2026-10-12 10:55" },
    { name: "openai-api-key", created_at: "2026-11-18 13:20" },
    { name: "postgres-prod-url", created_at: "2026-12-02 09:10" },
  ],
};

const VIEW_META = {
  dashboard: ["Overview", "Real-time summary of your Modal workspace"],
  apps: ["Modal Apps", "Inspect deployments, stream live logs, check history, or stop apps"],
  containers: ["Running Containers", "Monitor and terminate active serverless containers"],
  deploy: ["Deploy & Run", "Pick a local Python file and run deploy, run, or serve with live output"],
  volumes: ["Modal Volumes", "Browse remote files, upload local assets, and create volumes"],
  secrets: ["Modal Secrets", "Manage secret names and create encrypted key-value pairs"],
  console: ["Command Runner", "Run custom Modal CLI commands and review execution history"],
  billing: ["Usage & Billing", "Inspect workspace spend, active compute, and estimate GPU costs"],
};

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const ANSI_16 = {
  30: "#4b5563", 31: "#f87171", 32: "#4ade80", 33: "#fbbf24",
  34: "#60a5fa", 35: "#c084fc", 36: "#22d3ee", 37: "#e2e8f0",
  90: "#64748b", 91: "#fca5a5", 92: "#86efac", 93: "#fde047",
  94: "#93c5fd", 95: "#d8b4fe", 96: "#67e8f9", 97: "#ffffff",
};
const ANSI_BG_16 = {
  40: "#111827", 41: "#7f1d1d", 42: "#14532d", 43: "#78350f",
  44: "#1e3a8a", 45: "#581c87", 46: "#164e63", 47: "#334155",
  100: "#334155", 101: "#991b1b", 102: "#166534", 103: "#92400e",
  104: "#1d4ed8", 105: "#6b21a8", 106: "#155e75", 107: "#475569",
};

function ansi256ToHex(n) {
  if (n < 16) {
    const map = ["#1f2937","#ef4444","#22c55e","#eab308","#3b82f6","#a855f7","#06b6d4","#e2e8f0",
                 "#64748b","#f87171","#4ade80","#facc15","#60a5fa","#c084fc","#22d3ee","#ffffff"];
    return map[n] || "#e2e8f0";
  }
  if (n < 232) {
    const idx = n - 16;
    const r = Math.floor(idx / 36) * 51;
    const g = (Math.floor(idx / 6) % 6) * 51;
    const b = (idx % 6) * 51;
    return `rgb(${r},${g},${b})`;
  }
  const gray = 8 + (n - 232) * 10;
  return `rgb(${gray},${gray},${gray})`;
}

function stripAnsiJs(text) {
  return String(text ?? "").replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
}

function normalizeWrappedUrls(text) {
  return String(text ?? "").replace(
    /(https?:\/\/[^\s<>'"`\x1b]+-)\r?\n([a-zA-Z0-9.-]+\.[a-zA-Z]{2,}[^\s<>'"`\x1b]*)/g,
    "$1$2"
  );
}

function extractUrls(text) {
  const clean = normalizeWrappedUrls(stripAnsiJs(text));
  const matches = clean.match(/https?:\/\/[^\s<>'"`\)\]]+/g) || [];
  const seen = new Set();
  return matches
    .map(u => u.replace(/[.,;:!?]+$/, ""))
    .filter(u => {
      if (!u || seen.has(u)) return false;
      seen.add(u);
      return true;
    });
}

function linkifyPlainSegment(seg, hasAnsiColor) {
  const urlRegex = /(https?:\/\/[^\s<>'"`\)\]]+)/g;
  let out = "";
  let lastIdx = 0;
  for (const m of seg.matchAll(urlRegex)) {
    const idx = m.index ?? 0;
    out += tintPlainText(seg.slice(lastIdx, idx), hasAnsiColor);
    const rawUrl = m[0];
    const cleanUrl = rawUrl.replace(/[.,;:!?]+$/, "");
    const trailing = rawUrl.slice(cleanUrl.length);
    out += `<a class="term-link" href="${escapeHtml(cleanUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(cleanUrl)}</a>${escapeHtml(trailing)}`;
    lastIdx = idx + rawUrl.length;
  }
  out += tintPlainText(seg.slice(lastIdx), hasAnsiColor);
  return out;
}

const TAG_PALETTE = ["#38bdf8", "#4ade80", "#c084fc", "#fbbf24", "#f472b6", "#2dd4bf", "#818cf8", "#fb923c"];
function colorForTag(tag) {
  let h = 0;
  for (let i = 0; i < tag.length; i++) h = (h * 31 + tag.charCodeAt(i)) >>> 0;
  return TAG_PALETTE[h % TAG_PALETTE.length];
}

function tintPlainText(chunk, hasAnsiColor) {
  const escaped = escapeHtml(chunk);
  if (hasAnsiColor) return escaped;
  return escaped
    .replace(/^(\s*[├└│─]+\s*)/gm, '<span class="sem-dim">$1</span>')
    .replace(/^(\s*[|\/\\\-⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]\s+)(.+)$/gm, '<span class="sem-spin">$1$2</span>')
    .replace(/(\[[A-Za-z0-9_.:\- ]{2,30}\])/g, (m) => `<span style="color:${colorForTag(m)}; font-weight:600;">${m}</span>`)
    .replace(/\b(ERROR|CRITICAL|FATAL|Traceback|Exception|FAILED|Failed)\b/g, '<span class="sem-err">$1</span>')
    .replace(/\b(WARN|WARNING)\b/g, '<span class="sem-warn">$1</span>')
    .replace(/(✓|✔|⚡|\bInitialized\b|\bCreated\b|\bServing\.\.\.\b|\bWatching\b|\bReady\b|\bback up\b|\bINFO\b)/g, '<span class="sem-ok">$1</span>')
    .replace(/((?:[A-Za-z]:\\|\/[a-zA-Z0-9._-]+\/)[a-zA-Z0-9._\\/-]+)/g, '<span class="sem-path">$1</span>')
    .replace(/\b(\d+(?:\.\d+)?\s*(?:MB|GB|KB|Hz|ms|s|%|tensors|fps))\b/gi, '<span class="sem-num">$1</span>');
}

function stripNonColorAnsi(text) {
  // Remove cursor movement, erase-line, hide/show cursor sequences while keeping SGR color codes (...m)
  return String(text ?? "")
    .replace(/\x1b\[[?0-9;]*[A-LN-Za-ln-z]/g, "")
    .replace(/\x1b\][^\x07]*\x07/g, "");
}

function ansiAndLinkify(text) {
  const normalized = normalizeWrappedUrls(stripNonColorAnsi(text));
  const tokenRe = /\x1b\[([0-9;]*)m/g;
  let fg = null, bg = null, bold = false, dim = false, italic = false, underline = false;
  let out = "";
  let lastIdx = 0;

  const wrapStyled = (chunk) => {
    if (!chunk) return "";
    const styles = [];
    if (fg) styles.push(`color:${fg}`);
    if (bg) styles.push(`background:${bg}`);
    if (bold) styles.push("font-weight:700");
    if (dim) styles.push("opacity:0.65");
    if (italic) styles.push("font-style:italic");
    if (underline) styles.push("text-decoration:underline");
    const hasColor = Boolean(fg || bg);
    const inner = linkifyPlainSegment(chunk, hasColor);
    return styles.length ? `<span style="${styles.join(";")}">${inner}</span>` : inner;
  };

  for (const m of normalized.matchAll(tokenRe)) {
    const idx = m.index ?? 0;
    out += wrapStyled(normalized.slice(lastIdx, idx));
    const codes = (m[1] || "0").split(";").map(c => parseInt(c || "0", 10));
    for (let i = 0; i < codes.length; i++) {
      const c = codes[i];
      if (c === 0) { fg = bg = null; bold = dim = italic = underline = false; }
      else if (c === 1) bold = true;
      else if (c === 2) dim = true;
      else if (c === 3) italic = true;
      else if (c === 4) underline = true;
      else if (c === 22) { bold = false; dim = false; }
      else if (c === 23) italic = false;
      else if (c === 24) underline = false;
      else if (c === 39) fg = null;
      else if (c === 49) bg = null;
      else if (ANSI_16[c]) fg = ANSI_16[c];
      else if (ANSI_BG_16[c]) bg = ANSI_BG_16[c];
      else if (c === 38 && codes[i + 1] === 5 && codes[i + 2] !== undefined) {
        fg = ansi256ToHex(codes[i + 2]); i += 2;
      } else if (c === 48 && codes[i + 1] === 5 && codes[i + 2] !== undefined) {
        bg = ansi256ToHex(codes[i + 2]); i += 2;
      } else if (c === 38 && codes[i + 1] === 2 && codes[i + 4] !== undefined) {
        fg = `rgb(${codes[i+2]},${codes[i+3]},${codes[i+4]})`; i += 4;
      } else if (c === 48 && codes[i + 1] === 2 && codes[i + 4] !== undefined) {
        bg = `rgb(${codes[i+2]},${codes[i+3]},${codes[i+4]})`; i += 4;
      }
    }
    lastIdx = idx + m[0].length;
  }
  out += wrapStyled(normalized.slice(lastIdx));
  return out;
}

let autoScrollEnabled = true;
let extraLinksOpen = false;
let execTimerInterval = null;
let execStartedAt = null;

function setLiveStatus(kind, label) {
  const pill = document.getElementById("live-status-pill");
  if (!pill) return;
  pill.className = "live-status-pill" + (kind ? " " + kind : "");
  pill.textContent = label;
}

function startExecTimer() {
  stopExecTimer();
  execStartedAt = Date.now();
  const tick = () => {
    const s = Math.floor((Date.now() - execStartedAt) / 1000);
    const mm = String(Math.floor(s / 60)).padStart(2, "0");
    const ss = String(s % 60).padStart(2, "0");
    setLiveStatus("running", `● Running ${mm}:${ss}`);
  };
  tick();
  execTimerInterval = setInterval(tick, 1000);
}

function stopExecTimer() {
  if (execTimerInterval) {
    clearInterval(execTimerInterval);
    execTimerInterval = null;
  }
}

function renderExecTerminal() {
  const el = document.getElementById("exec-terminal");
  if (!el) return;
  const raw = el.dataset.raw ?? "";
  const filter = (document.getElementById("log-filter-input")?.value || "").trim().toLowerCase();
  let display = raw;
  if (filter) {
    display = raw.split(/\r?\n/).filter(line => stripAnsiJs(line).toLowerCase().includes(filter)).join("\n");
  }
  el.innerHTML = ansiAndLinkify(display);
  if (autoScrollEnabled) el.scrollTop = el.scrollHeight;
}

function setTerminalText(el, rawText) {
  if (!el) return;
  el.dataset.raw = rawText;
  if (el.id === "exec-terminal") {
    renderExecTerminal();
  } else {
    el.innerHTML = ansiAndLinkify(rawText);
  }
}

class TerminalBuffer {
  constructor(maxLines = 2000) {
    this.maxLines = maxLines;
    this.reset();
  }
  reset(initialText = "") {
    this.lines = [""];
    this.row = 0;
    this.overwriteRow = false;
    this.pendingEsc = "";
    if (initialText) this.write(initialText);
  }
  ensureRow(r) {
    while (this.lines.length <= r) this.lines.push("");
  }
  write(chunk) {
    const data = this.pendingEsc + String(chunk ?? "");
    this.pendingEsc = "";
    // Match CSI sequences, OSC sequences, CR/LF, or plain text
    let i = 0;
    while (i < data.length) {
      const ch = data[i];
      if (ch === "\x1b") {
        const rest = data.slice(i);
        // Incomplete escape sequence at chunk boundary — hold for next chunk
        if (rest.length === 1 || (rest[1] === "[" && !/^\x1b\[[?0-9;]*[A-Za-z]/.test(rest))) {
          if (rest.length < 24) {
            this.pendingEsc = rest;
            break;
          }
        }
        const csi = rest.match(/^\x1b\[([?0-9;]*)([A-Za-z])/);
        if (csi) {
          const params = csi[1];
          const cmd = csi[2];
          const num = parseInt(params.replace("?", "").split(";")[0] || "1", 10) || 1;
          if (cmd === "m") {
            // Keep SGR color code on current line
            this.ensureRow(this.row);
            if (this.overwriteRow) { this.lines[this.row] = ""; this.overwriteRow = false; }
            this.lines[this.row] += csi[0];
          } else if (cmd === "A") {
            // Cursor Up N lines
            this.row = Math.max(0, this.row - num);
          } else if (cmd === "F") {
            // Cursor Previous Line N + column 0
            this.row = Math.max(0, this.row - num);
            this.overwriteRow = true;
          } else if (cmd === "B") {
            // Cursor Down N lines
            this.row += num;
            this.ensureRow(this.row);
          } else if (cmd === "E") {
            // Cursor Next Line N + column 0
            this.row += num;
            this.ensureRow(this.row);
            this.overwriteRow = true;
          } else if (cmd === "G") {
            // Cursor Horizontal Absolute (column 1 -> overwrite)
            if (num <= 1) this.overwriteRow = true;
          } else if (cmd === "K") {
            // Erase in Line (0=to end, 2=entire line)
            this.ensureRow(this.row);
            this.lines[this.row] = "";
            this.overwriteRow = false;
          } else if (cmd === "J") {
            // Erase Display from cursor down
            this.ensureRow(this.row);
            this.lines[this.row] = "";
            this.lines.length = this.row + 1;
            this.overwriteRow = false;
          }
          i += csi[0].length;
          continue;
        }
        const osc = rest.match(/^\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/);
        if (osc) {
          i += osc[0].length;
          continue;
        }
        i += 1;
        continue;
      }
      if (ch === "\r") {
        if (i + 1 < data.length && data[i + 1] === "\n") {
          this.row += 1;
          this.ensureRow(this.row);
          this.overwriteRow = false;
          i += 2;
        } else {
          this.overwriteRow = true;
          i += 1;
        }
        continue;
      }
      if (ch === "\n") {
        this.row += 1;
        this.ensureRow(this.row);
        this.overwriteRow = false;
        i += 1;
        continue;
      }
      // Consume plain text up to next control char
      let j = i + 1;
      while (j < data.length && data[j] !== "\x1b" && data[j] !== "\r" && data[j] !== "\n") j++;
      this.ensureRow(this.row);
      if (this.overwriteRow) {
        this.lines[this.row] = "";
        this.overwriteRow = false;
      }
      this.lines[this.row] += data.slice(i, j);
      i = j;
    }
    // Trim excess scrollback
    if (this.lines.length > this.maxLines) {
      const drop = this.lines.length - this.maxLines;
      this.lines.splice(0, drop);
      this.row = Math.max(0, this.row - drop);
    }
  }
  toText() {
    let end = this.lines.length;
    while (end > 1 && this.lines[end - 1] === "") end--;
    const out = [];
    const spinnerOnlyRe = /^[├└│─\s]*[|\/\\\-⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]\s*$/;
    const spinnerTextRe = /^([├└│─\s]*)[|\/\\\-⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]\s+(.+)$/;
    for (let i = 0; i < end; i++) {
      const rawLine = this.lines[i];
      const plain = stripAnsiJs(rawLine).trim();
      // Drop orphan spinner-only lines like "└── -" or "└── \" when followed by newer output
      if (spinnerOnlyRe.test(plain) && i < end - 1) continue;
      // Collapse consecutive identical non-empty lines
      if (plain && out.length && stripAnsiJs(out[out.length - 1]).trim() === plain) continue;
      // Collapse consecutive spinner lines with the same message
      const sm = plain.match(spinnerTextRe);
      if (sm && out.length) {
        const pm = stripAnsiJs(out[out.length - 1]).trim().match(spinnerTextRe);
        if (pm && (pm[2] === sm[2] || (pm[2].startsWith("Running") && sm[2].startsWith("Running")))) {
          out[out.length - 1] = rawLine;
          continue;
        }
      }
      out.push(rawLine);
    }
    return out.join("\n");
  }
  toString() {
    return this.toText();
  }
}

const terminalBuffers = new WeakMap();
function getTerminalBuffer(el) {
  let tb = terminalBuffers.get(el);
  if (!tb) {
    tb = new TerminalBuffer(2000);
    terminalBuffers.set(el, tb);
  }
  return tb;
}

function writeStreamChunk(el, chunk) {
  if (!el) return;
  const tb = getTerminalBuffer(el);
  tb.write(chunk);
  setTerminalText(el, tb.toText());
  if (el.id !== "exec-terminal") el.scrollTop = el.scrollHeight;
}

function parseSseChunk(rawData) {
  try {
    const parsed = JSON.parse(rawData);
    if (parsed && typeof parsed.chunk === "string") return parsed.chunk;
    if (parsed && typeof parsed.text === "string") return parsed.text + "\n";
  } catch {}
  return rawData + "\n";
}

function appendTerminalText(el, chunk) {
  if (!el) return;
  const next = (el.dataset.raw ?? el.textContent ?? "") + chunk;
  setTerminalText(el, next);
  if (el.id !== "exec-terminal") el.scrollTop = el.scrollHeight;
}

function toggleAutoScroll() {
  autoScrollEnabled = !autoScrollEnabled;
  document.getElementById("btn-autoscroll").textContent = autoScrollEnabled ? "📌 Auto: ON" : "📌 Auto: OFF";
  if (autoScrollEnabled) jumpToBottom();
}

function jumpToBottom() {
  const el = document.getElementById("exec-terminal");
  if (el) el.scrollTop = el.scrollHeight;
}

function toggleExpandTerminal() {
  const el = document.getElementById("exec-terminal");
  const btn = document.getElementById("btn-expand-term");
  if (!el) return;
  const expanded = el.classList.toggle("expanded");
  btn.textContent = expanded ? "⤡ Compact" : "⤢";
}

function toggleExtraLinks() {
  extraLinksOpen = !extraLinksOpen;
  const box = document.getElementById("detected-links-extra");
  if (box) box.classList.toggle("open", extraLinksOpen);
}

function updateDetectedLinks(rawText) {
  const bar = document.getElementById("exec-detected-links");
  if (!bar) return;
  const urls = extractUrls(rawText);
  if (!urls.length) {
    bar.classList.remove("show");
    bar.innerHTML = "";
    return;
  }

  // Pick primary Modal Dashboard & unique Web Endpoint origins only (never flood with every log URL)
  let dashboardUrl = null;
  const endpointByOrigin = new Map();
  const otherUrls = [];

  for (const u of urls) {
    if (u.includes("modal.com/apps/")) {
      if (!dashboardUrl) dashboardUrl = u;
    } else if (u.includes(".modal.run") || u.includes(".modal.host")) {
      try {
        const parsed = new URL(u);
        if (!endpointByOrigin.has(parsed.origin)) {
          endpointByOrigin.set(parsed.origin, u);
        } else {
          otherUrls.push(u);
        }
      } catch {
        otherUrls.push(u);
      }
    } else {
      otherUrls.push(u);
    }
  }

  const appIdMatch = stripAnsiJs(rawText).match(/\b(ap-[A-Za-z0-9]+)\b/);
  const detectedAppId = appIdMatch ? appIdMatch[1] : null;
  if (detectedAppId && detectedAppId !== state.execAppId) {
    state.execAppId = detectedAppId;
    state.execAppStopped = false;
  } else if (!detectedAppId && !rawText) {
    state.execAppId = null;
    state.execAppStopped = false;
  }
  const primaryBtns = [];
  if (dashboardUrl) {
    primaryBtns.push(`<a class="detected-link-btn" href="${escapeHtml(dashboardUrl)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(dashboardUrl)}">📊 Modal Dashboard ↗</a>`);
  }
  if (detectedAppId) {
    if (state.execAppStopped && detectedAppId === state.execAppId) {
      primaryBtns.push(`<span class="badge badge-gray" style="padding:5px 10px;">✓ App Stopped</span>`);
    } else {
      primaryBtns.push(`<button class="btn btn-danger btn-sm" onclick="confirmStopApp('${escapeHtml(detectedAppId)}', '${escapeHtml(detectedAppId)}')">⏹️ Stop App on Modal</button>`);
    }
  }
  let epIdx = 0;
  for (const [origin, fullUrl] of endpointByOrigin.entries()) {
    epIdx++;
    const shortHost = origin.replace(/^https?:\/\//, "").split(".")[0];
    const label = endpointByOrigin.size === 1 ? "🌐 Open Web App ↗" : `🌐 Web App #${epIdx} (${shortHost.slice(-14)}) ↗`;
    primaryBtns.push(`<a class="detected-link-btn" href="${escapeHtml(fullUrl)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(fullUrl)}">${escapeHtml(label)}</a>`);
  }

  if (!primaryBtns.length && !otherUrls.length) {
    bar.classList.remove("show");
    return;
  }

  bar.classList.add("show");
  const extraToggle = otherUrls.length
    ? `<button class="btn btn-sm" onclick="toggleExtraLinks()" style="margin-left:auto;">🔗 Other Links (${otherUrls.length})</button>`
    : "";
  const extraList = otherUrls.length
    ? `<div class="detected-links-extra ${extraLinksOpen ? "open" : ""}" id="detected-links-extra">${otherUrls.map(u => `<a href="${escapeHtml(u)}" target="_blank" rel="noopener noreferrer">${escapeHtml(u)}</a>`).join("")}</div>`
    : "";

  bar.innerHTML = `<span style="font-size:12px; color:var(--text-secondary); font-weight:600;">Quick Open:</span>` +
    primaryBtns.join("") + extraToggle + extraList;
}

function clearLiveOutput() {
  const tab = getActiveDeployTab();
  if (tab) {
    tab.buf.reset("");
    tab.rawText = "";
    tab.appId = null;
    tab.appStopped = false;
    tab.statusKind = "";
    tab.statusLabel = "Idle";
    tab.logFilter = "";
  }
  const term = document.getElementById("exec-terminal");
  extraLinksOpen = false;
  getTerminalBuffer(term).reset("");
  setTerminalText(term, "");
  state.execAppId = null;
  state.execAppStopped = false;
  updateDetectedLinks("");
  setLiveStatus("", "Idle");
  renderDeployTabs();
}

function formatBytes(bytes) {
  if (bytes === null || bytes === undefined) return "";
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
  return (bytes / (1024 * 1024)).toFixed(1) + " MB";
}

function toast(msg, type = "ok") {
  const container = document.getElementById("toast-container");
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.textContent = (type === "ok" ? "✅ " : "⚠️ ") + msg;
  container.appendChild(el);
  setTimeout(() => el.remove(), 3800);
}

const histFilterState = { manualOnly: true, errorsOnly: false, query: "" };

function isAutoSyncCommand(cmd) {
  return /^modal\s+(app|container|volume|secret)\s+list\b.*--json/i.test(cmd) ||
    /^modal\s+(volume\s+ls|profile\s+(list|current)|environment\s+list|--version|token\s+info)\b/i.test(cmd);
}

function logCommand(cmd, ok, detail = "", source = null) {
  const ts = new Date().toLocaleTimeString("en-US", { hour12: false });
  const src = source || (isAutoSyncCommand(cmd) ? "auto" : "manual");
  state.history.unshift({ ts, cmd, ok, detail, source: src });
  if (state.history.length > 100) state.history.pop();
  document.getElementById("badge-history").textContent = state.history.length;
  renderHistory();
}

function toggleHistoryFilter(kind) {
  if (kind === "manual") {
    histFilterState.manualOnly = !histFilterState.manualOnly;
    document.getElementById("btn-hist-manual")?.classList.toggle("active", histFilterState.manualOnly);
  } else if (kind === "errors") {
    histFilterState.errorsOnly = !histFilterState.errorsOnly;
    document.getElementById("btn-hist-errors")?.classList.toggle("active", histFilterState.errorsOnly);
  }
  renderHistory();
}

function stripModalPrefix(cmd) {
  return String(cmd || "").replace(/^\s*modal\s+/i, "").trim();
}

function fillCliCommand(cmd) {
  const input = document.getElementById("custom-cli-input");
  if (!input) return;
  input.value = stripModalPrefix(cmd);
  input.focus();
}

function rerunCliCommand(cmd) {
  fillCliCommand(cmd);
  runCustomCli();
}

function renderHistory() {
  const box = document.getElementById("history-terminal");
  if (!box) return;
  if (!state.history.length) {
    box.textContent = "No commands executed yet.";
    return;
  }
  const q = (histFilterState.query || "").toLowerCase();
  const filtered = state.history.filter(h => {
    if (histFilterState.manualOnly && h.source === "auto") return false;
    if (histFilterState.errorsOnly && h.ok) return false;
    if (q && !h.cmd.toLowerCase().includes(q) && !(h.detail || "").toLowerCase().includes(q)) return false;
    return true;
  });
  if (!filtered.length) {
    box.innerHTML = `<div style="color:var(--text-muted); padding:8px;">No matching commands (try turning off Manual Only / Errors Only).</div>`;
    return;
  }
  box.innerHTML = filtered
    .map((h, idx) => {
      const safeCmd = escapeHtml(h.cmd);
      const statusHtml = h.ok ? `<span style="color:var(--accent);">✓</span>` : `<span class="log-err">✗ ${escapeHtml(h.detail || "error")}</span>`;
      const encoded = encodeURIComponent(h.cmd);
      return `<div class="history-row">
        <div class="history-row-main" title="Click to load into CLI Runner" onclick="fillCliCommand(decodeURIComponent('${encoded}'))">
          <span class="log-info">[${h.ts}]</span> <span class="log-cmd">$ ${safeCmd}</span> ${statusHtml}
        </div>
        <div class="history-row-actions">
          <button class="history-mini-btn" title="Load into input" onclick="fillCliCommand(decodeURIComponent('${encoded}'))">↗ Fill</button>
          <button class="history-mini-btn" title="Re-run now" onclick="rerunCliCommand(decodeURIComponent('${encoded}'))">▶ Re-run</button>
          <button class="history-mini-btn" title="Copy command" onclick="copyText(decodeURIComponent('${encoded}'), 'Copied command')">📋</button>
        </div>
      </div>`;
    })
    .join("");
}

function clearHistory() {
  state.history = [];
  document.getElementById("badge-history").textContent = "0";
  renderHistory();
}

async function api(path, opts = {}) {
  const res = await fetch(path, {
    headers: { "Content-Type": "application/json" },
    ...opts,
  });
  const data = await res.json();
  if (data.command) logCommand(data.command, data.ok !== false, data.error || "");
  return data;
}

function switchView(viewId) {
  document.querySelectorAll(".view").forEach(v => v.classList.remove("active"));
  document.querySelectorAll(".nav-item").forEach(b => b.classList.toggle("active", b.dataset.view === viewId));
  const target = document.getElementById("view-" + viewId);
  if (target) target.classList.add("active");
  const [title, sub] = VIEW_META[viewId] || ["Modal Studio", ""];
  document.getElementById("page-title").textContent = title;
  document.getElementById("page-subtitle").textContent = sub;
  if (viewId === "deploy") {
    loadLocalPyFiles();
    renderPresets();
  } else if (viewId === "dashboard" || viewId === "apps" || viewId === "containers") {
    refreshLiveFast(true);
  } else if (viewId === "billing") {
    loadBillingReport();
  }
}

function openModal(title, bodyHtml, footerHtml = "") {
  document.getElementById("modal-title").textContent = title;
  document.getElementById("modal-body").innerHTML = bodyHtml;
  document.getElementById("modal-footer").innerHTML = footerHtml || `<button class="btn" onclick="closeModal()">Close</button>`;
  document.getElementById("modal-backdrop").classList.add("open");
}

function closeModal() {
  if (state.activeStream) {
    state.activeStream.close();
    state.activeStream = null;
  }
  document.querySelector(".modal-box")?.classList.remove("wide-editor");
  document.getElementById("modal-backdrop").classList.remove("open");
}

function stateBadge(st) {
  const s = String(st || "unknown").toLowerCase();
  if (s.includes("deploy")) return `<span class="badge badge-green">● ${escapeHtml(st)}</span>`;
  if (s.includes("ephemeral") || s.includes("run") || s.includes("init")) return `<span class="badge badge-blue">● ${escapeHtml(st)}</span>`;
  if (s.includes("stop") || s.includes("terminat")) return `<span class="badge badge-gray">● ${escapeHtml(st)}</span>`;
  return `<span class="badge badge-gray">${escapeHtml(st)}</span>`;
}

function getField(obj, keys, fallback = "—") {
  for (const k of keys) {
    if (obj[k] !== undefined && obj[k] !== null && obj[k] !== "") return obj[k];
  }
  return fallback;
}

// ---- Local File Picker (Native + Built-in Folder Explorer) ----

async function pickLocalFileNative(targetInputId, pyOnly = true) {
  const res = await api(`/api/pick-file?py_only=${pyOnly ? "1" : "0"}`);
  if (res.ok && res.path) {
    document.getElementById(targetInputId).value = res.path;
    updateCmdPreview();
    toast("Selected: " + res.path);
  } else if (!res.ok) {
    toast(res.error || "Opening built-in Folder Explorer instead", "err");
    openFolderExplorer(targetInputId, pyOnly);
  }
}

let explorerTargetId = null;
let explorerPyOnly = true;

async function openFolderExplorer(targetInputId, pyOnly = true, startPath = "") {
  explorerTargetId = targetInputId;
  explorerPyOnly = pyOnly;
  openModal(
    pyOnly ? "🗂️ Local Python File Explorer" : "🗂️ Local File Explorer",
    `<div class="fs-bar">
       <button class="btn btn-sm" id="fs-btn-up">⬆️ Up</button>
       <button class="btn btn-sm" id="fs-btn-cwd">📁 Project</button>
       <button class="btn btn-sm" id="fs-btn-home">🏠 Home</button>
       <div class="fs-path" id="fs-current-path">Loading...</div>
     </div>
     <div class="fs-list" id="fs-list"><div class="empty-state">Loading directory...</div></div>`
  );
  await loadExplorerDir(startPath);
}

async function loadExplorerDir(dirPath = "") {
  const q = new URLSearchParams({ path: dirPath, py_only: explorerPyOnly ? "1" : "0" });
  const res = await api("/api/fs/browse?" + q.toString());
  const pathEl = document.getElementById("fs-current-path");
  const listEl = document.getElementById("fs-list");
  if (!res.ok) {
    listEl.innerHTML = `<div class="empty-state">${escapeHtml(res.error || "Unable to read directory")}</div>`;
    return;
  }
  pathEl.textContent = res.current;
  document.getElementById("fs-btn-up").onclick = () => res.parent && loadExplorerDir(res.parent);
  document.getElementById("fs-btn-up").disabled = !res.parent;
  document.getElementById("fs-btn-cwd").onclick = () => loadExplorerDir(res.cwd);
  document.getElementById("fs-btn-home").onclick = () => loadExplorerDir(res.home);

  if (!res.entries.length) {
    listEl.innerHTML = `<div class="empty-state">No matching files or folders here.</div>`;
    return;
  }
  listEl.innerHTML = res.entries.map(item => `
    <div class="fs-row" data-path="${escapeHtml(item.path)}" data-dir="${item.is_dir ? "1" : "0"}">
      <div class="fs-name">
        <span>${item.is_dir ? "📁" : "📄"}</span>
        <span>${escapeHtml(item.name)}</span>
      </div>
      <div class="fs-meta">${item.is_dir ? "Folder" : formatBytes(item.size)}</div>
    </div>
  `).join("");

  listEl.querySelectorAll(".fs-row").forEach(row => {
    row.addEventListener("click", () => {
      const p = row.dataset.path;
      if (row.dataset.dir === "1") {
        loadExplorerDir(p);
      } else if (explorerTargetId) {
        const el = document.getElementById(explorerTargetId);
        if (el) el.value = p;
        updateCmdPreview();
        closeModal();
        toast("Selected: " + p);
      }
    });
  });
}

// ---- Status & Loaders ----

async function loadStatus() {
  const dot = document.getElementById("cli-dot");
  const title = document.getElementById("cli-status-title");
  const sub = document.getElementById("cli-status-sub");
  const banner = document.getElementById("auth-banner");
  const bannerText = document.getElementById("auth-banner-text");

  if (state.demoMode) {
    dot.className = "dot warn";
    title.textContent = "Demo Mode Active";
    sub.textContent = DEMO_DATA.status.profile;
    banner.classList.remove("show");
    populateProfiles(DEMO_DATA.status.profiles, DEMO_DATA.status.profile);
    populateEnvs(DEMO_DATA.status.environments);
    return;
  }

  const data = await api("/api/status");
  state.authenticated = Boolean(data.installed && data.authenticated);
  if (!data.installed) {
    dot.className = "dot err";
    title.textContent = "Modal CLI Not Found";
    sub.textContent = "pip install modal";
    bannerText.innerHTML = "⚠️ <b>Modal CLI is not installed on this machine.</b> Install with <code>pip install modal</code> and run <code>modal setup</code>, or turn on Demo Mode to explore the UI.";
    banner.classList.add("show");
  } else if (!data.authenticated) {
    dot.className = "dot warn";
    title.textContent = "Not Authenticated";
    sub.textContent = data.version || "modal CLI";
    bannerText.innerHTML = "🔐 <b>Modal CLI detected, but no active token found.</b> Run <code>modal token new</code> in your terminal, or enable Demo Mode.";
    banner.classList.add("show");
  } else {
    dot.className = "dot ok";
    title.textContent = data.profile || "Connected to Modal";
    sub.textContent = data.version || "modal CLI";
    banner.classList.remove("show");
    populateProfiles(data.profiles || [], data.profile || "");
    populateEnvs(data.environments || []);
  }
}

function populateProfiles(profiles, active) {
  const sel = document.getElementById("profile-select");
  if (!profiles || profiles.length <= 1) {
    sel.style.display = "none";
    return;
  }
  sel.style.display = "inline-block";
  sel.innerHTML = profiles.map(p => `<option value="${escapeHtml(p)}">Profile: ${escapeHtml(p)}</option>`).join("");
  if (active && profiles.includes(active)) sel.value = active;
}

function populateEnvs(envs) {
  const sel = document.getElementById("env-select");
  const current = state.env;
  sel.innerHTML = `<option value="">Env: default</option>` +
    envs.map(e => `<option value="${escapeHtml(e)}">Env: ${escapeHtml(e)}</option>`).join("");
  sel.value = envs.includes(current) ? current : "";
}

async function loadApps() {
  if (state.demoMode) {
    state.apps = [...DEMO_DATA.apps];
  } else {
    const q = state.env ? `?env=${encodeURIComponent(state.env)}` : "";
    const res = await api("/api/apps" + q);
    state.apps = res.ok ? res.items : [];
  }
  document.getElementById("badge-apps").textContent = state.apps.length;
  const activeCount = state.apps.filter(a => {
    const s = String(getField(a, ["state"], "")).toLowerCase();
    return s.includes("deploy") || s.includes("ephemeral") || s.includes("run");
  }).length;
  document.getElementById("stat-apps").textContent = activeCount;
  document.getElementById("stat-apps-sub").textContent = `${state.apps.length} total apps in environment`;
  renderApps();
}

function renderApps() {
  const q = (document.getElementById("app-search").value || "").toLowerCase();
  const filter = document.getElementById("app-state-filter").value;

  const filtered = state.apps.filter(a => {
    const name = String(getField(a, ["description", "name", "app_name"], "")).toLowerCase();
    const id = String(getField(a, ["app_id", "id"], "")).toLowerCase();
    const st = String(getField(a, ["state"], "")).toLowerCase();
    const matchQ = !q || name.includes(q) || id.includes(q);
    const matchState = filter === "all" || st.includes(filter);
    return matchQ && matchState;
  });

  const buildTable = (rows) => {
    if (!rows.length) return `<div class="empty-state">No apps found matching your filter.</div>`;
    return `<table>
      <thead>
        <tr>
          <th>App Name / Description</th>
          <th>App ID</th>
          <th>State</th>
          <th>Tasks</th>
          <th>Created</th>
          <th style="text-align:right;">Actions</th>
        </tr>
      </thead>
      <tbody>
        ${rows.map(a => {
          const id = getField(a, ["app_id", "id"], "—");
          const name = getField(a, ["description", "name", "app_name"], id);
          const st = getField(a, ["state"], "unknown");
          const tasks = getField(a, ["tasks", "num_tasks"], "0");
          const created = getField(a, ["created_at", "created"], "—");
          const isStopped = String(st).toLowerCase().includes("stop");
          return `<tr>
            <td style="font-weight:600;">${escapeHtml(name)}</td>
            <td class="mono" style="color:var(--text-secondary);">${escapeHtml(id)}</td>
            <td>${stateBadge(st)}</td>
            <td class="mono">${escapeHtml(tasks)}</td>
            <td class="mono" style="color:var(--text-secondary);">${escapeHtml(created)}</td>
            <td style="text-align:right;">
              <div class="actions-row" style="justify-content:flex-end;">
                <button class="btn btn-sm" onclick="openAppLogs('${escapeHtml(id)}', '${escapeHtml(name)}')">📜 Logs</button>
                <button class="btn btn-sm" onclick="openAppInfo('${escapeHtml(id)}', '${escapeHtml(name)}')">ℹ️ Info</button>
                <button class="btn btn-sm" onclick="openAppHistory('${escapeHtml(id)}', '${escapeHtml(name)}')">🕒 History</button>
                ${!isStopped ? `<button class="btn btn-danger btn-sm" onclick="confirmStopApp('${escapeHtml(id)}', '${escapeHtml(name)}')">⏹️ Stop</button>` : ""}
              </div>
            </td>
          </tr>`;
        }).join("")}
      </tbody>
    </table>`;
  };

  document.getElementById("apps-table-wrap").innerHTML = buildTable(filtered);
  document.getElementById("dashboard-apps-table").innerHTML = buildTable(state.apps.slice(0, 6));
}

function updateAppsUI() {
  document.getElementById("badge-apps").textContent = state.apps.length;
  const activeCount = state.apps.filter(a => {
    const s = String(getField(a, ["state"], "")).toLowerCase();
    return s.includes("deploy") || s.includes("ephemeral") || s.includes("run");
  }).length;
  document.getElementById("stat-apps").textContent = activeCount;
  document.getElementById("stat-apps-sub").textContent = `${state.apps.length} total apps in environment`;
  renderApps();
}

function updateContainersUI() {
  document.getElementById("badge-containers").textContent = state.containers.length;
  document.getElementById("stat-containers").textContent = state.containers.length;
  const wrap = document.getElementById("containers-table-wrap");
  if (!state.containers.length) {
    wrap.innerHTML = `<div class="empty-state">No running containers right now.</div>`;
    return;
  }
  wrap.innerHTML = `<table>
    <thead>
      <tr><th>Container ID</th><th>App ID</th><th>App Name</th><th>Started At</th><th style="text-align:right;">Actions</th></tr>
    </thead>
    <tbody>
      ${state.containers.map(c => {
        const cid = getField(c, ["container_id", "task_id", "id"]);
        const aid = getField(c, ["app_id"]);
        const aname = getField(c, ["app_name", "description"]);
        const start = getField(c, ["start_time", "started_at", "created_at"]);
        return `<tr>
          <td class="mono" style="font-weight:600;">${escapeHtml(cid)}</td>
          <td class="mono" style="color:var(--text-secondary);">${escapeHtml(aid)}</td>
          <td>${escapeHtml(aname)}</td>
          <td class="mono" style="color:var(--text-secondary);">${escapeHtml(start)}</td>
          <td style="text-align:right;">
            <div class="actions-row" style="justify-content:flex-end;">
              <button class="btn btn-sm" onclick="openContainerLogs('${escapeHtml(cid)}')">📜 Logs</button>
              <button class="btn btn-sm" onclick="confirmStopContainer('${escapeHtml(cid)}', '${escapeHtml(aid)}', '${escapeHtml(aname)}')">⏹️ Stop Container</button>
              ${aid && aid !== "—" ? `<button class="btn btn-danger btn-sm" onclick="confirmStopApp('${escapeHtml(aid)}', '${escapeHtml(aname)}')">🛑 Stop App</button>` : ""}
            </div>
          </td>
        </tr>`;
      }).join("")}
    </tbody>
  </table>`;
}

let isLivePolling = false;
async function refreshLiveFast(silent = true) {
  if (isLivePolling) return;
  if (!state.demoMode && !state.authenticated) return;
  isLivePolling = true;
  try {
    if (state.demoMode) {
      state.apps = [...DEMO_DATA.apps];
      state.containers = [...DEMO_DATA.containers];
      updateAppsUI();
      updateContainersUI();
    } else {
      const q = state.env ? `?env=${encodeURIComponent(state.env)}` : "";
      const res = await fetch("/api/live-snapshot" + q, { cache: "no-store" });
      const data = await res.json();
      if (data.apps && data.apps.ok) {
        state.apps = data.apps.items || [];
        updateAppsUI();
      }
      if (data.containers && data.containers.ok) {
        state.containers = data.containers.items || [];
        updateContainersUI();
      }
      const refBtn = document.getElementById("btn-refresh");
      if (refBtn && data.ts) refBtn.title = `Refresh workspace data (Synced ${data.ts})`;
    }
  } catch {}
  finally {
    isLivePolling = false;
  }
}

async function loadContainers() {
  if (state.demoMode) {
    state.containers = [...DEMO_DATA.containers];
  } else {
    const q = state.env ? `?env=${encodeURIComponent(state.env)}` : "";
    const res = await api("/api/containers" + q);
    state.containers = res.ok ? res.items : [];
  }
  updateContainersUI();
}

const volFm = {
  selectedVolume: null,
  currentPath: "/",
  entries: [],
};

function fileIconFor(name, isDir) {
  if (isDir) return "📁";
  const ext = String(name).split(".").pop().toLowerCase();
  if (["safetensors", "gguf", "pt", "pth", "ckpt", "bin", "onnx"].includes(ext)) return "🧠";
  if (["wav", "mp3", "flac", "ogg", "m4a"].includes(ext)) return "🎵";
  if (["png", "jpg", "jpeg", "webp", "gif", "svg"].includes(ext)) return "🖼️";
  if (["zip", "tar", "gz", "7z", "rar"].includes(ext)) return "📦";
  if (["py", "js", "ts", "json", "yaml", "yml", "toml", "sh"].includes(ext)) return "📄";
  return "📃";
}

function formatSizeSmart(val) {
  if (val === null || val === undefined || val === "" || val === "—") return "—";
  if (typeof val === "number") {
    if (val < 1024) return val + " B";
    if (val < 1024 ** 2) return (val / 1024).toFixed(1) + " KB";
    if (val < 1024 ** 3) return (val / (1024 ** 2)).toFixed(1) + " MB";
    return (val / (1024 ** 3)).toFixed(2) + " GB";
  }
  const num = Number(val);
  if (!Number.isNaN(num) && String(val).trim() !== "") return formatSizeSmart(num);
  return String(val);
}

function renderVolumesTotalSummary() {
  const valEl = document.getElementById("vol-total-value");
  if (!valEl) return;
  if (!state.volumes.length) {
    valEl.textContent = "0 B";
    return;
  }
  if (volFm.allSizesLoading) {
    valEl.textContent = "Calculating...";
    return;
  }
  const map = volFm.allSizes || {};
  let totalBytes = 0;
  let knownCount = 0;
  state.volumes.forEach(v => {
    const name = getField(v, ["name", "volume_name"]);
    const st = map[name];
    if (st && st.ok) {
      totalBytes += Number(st.total_bytes || 0);
      knownCount += 1;
    }
  });
  valEl.textContent = knownCount > 0 ? formatSizeSmart(totalBytes) : "—";
}

function renderVolumesSidebar() {
  const listEl = document.getElementById("volumes-sidebar-list");
  const q = (document.getElementById("vol-search-input")?.value || "").toLowerCase();
  const filtered = state.volumes.filter(v => {
    const name = String(getField(v, ["name", "volume_name"], "")).toLowerCase();
    return !q || name.includes(q);
  });
  renderVolumesTotalSummary();
  if (!filtered.length) {
    listEl.innerHTML = `<div class="empty-state" style="padding:24px 10px;">No matching volumes.</div>`;
    return;
  }
  const sizeMap = volFm.allSizes || {};
  listEl.innerHTML = filtered.map(v => {
    const name = getField(v, ["name", "volume_name"]);
    const isActive = volFm.selectedVolume === name;
    const st = sizeMap[name];
    const sizeText = (st && st.ok)
      ? formatSizeSmart(st.total_bytes || 0)
      : (volFm.allSizesLoading ? "…" : "›");
    return `<div class="vol-list-item ${isActive ? "active" : ""}" role="button" tabindex="0" onclick="selectVolume('${escapeHtml(name)}')" title="${escapeHtml(name)}${st && st.ok ? ` (${st.total_files || 0} files, ${formatSizeSmart(st.total_bytes || 0)})` : ""}">
      <span style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap; min-width:0;">💾 ${escapeHtml(name)}</span>
      <span class="vol-item-right">
        <span class="vol-size-badge">${escapeHtml(sizeText)}</span>
        <button type="button" class="vol-del-btn" onclick="event.stopPropagation(); confirmDeleteVolume('${escapeHtml(name)}')" title="Delete volume ${escapeHtml(name)}">🗑️</button>
      </span>
    </div>`;
  }).join("");
}

async function loadAllVolumeSizes(force = false) {
  const names = state.volumes
    .map(v => getField(v, ["name", "volume_name"]))
    .filter(n => n && n !== "—");
  if (!names.length) {
    volFm.allSizes = {};
    volFm.allSizesLoading = false;
    renderVolumesSidebar();
    return;
  }
  if (state.demoMode) {
    volFm.allSizes = {};
    names.forEach((n, idx) => {
      volFm.allSizes[n] = { ok: true, total_bytes: (idx + 1) * 4509715660, total_files: idx + 3 };
    });
    volFm.allSizesLoading = false;
    renderVolumesSidebar();
    return;
  }
  if (!force && volFm.allSizes && names.every(n => volFm.allSizes[n] && volFm.allSizes[n].ok)) {
    renderVolumesSidebar();
    return;
  }
  volFm.allSizesLoading = true;
  renderVolumesSidebar();
  try {
    const q = new URLSearchParams({ names: names.join(","), env: state.env || "" });
    const res = await api("/api/volumes/sizes?" + q.toString());
    if (res && res.ok && res.volumes) {
      volFm.allSizes = { ...(volFm.allSizes || {}), ...res.volumes };
      if (!volFm.statsCache) volFm.statsCache = {};
      Object.entries(res.volumes).forEach(([vname, st]) => {
        if (st && st.ok) {
          volFm.statsCache[`${vname}::/`] = st;
          if (volFm.selectedVolume === vname && volFm.currentPath === "/") {
            volFm.stats = st;
            volFm.statsLoading = false;
            renderVolumeEntries();
          }
        }
      });
    }
  } catch (_) {}
  volFm.allSizesLoading = false;
  renderVolumesSidebar();
}

async function loadVolumes(forceSizes = false) {
  if (forceSizes) {
    volFm.allSizes = {};
    clearVolumeStatsCache();
  }
  if (state.demoMode) {
    state.volumes = [...DEMO_DATA.volumes];
  } else {
    const q = state.env ? `?env=${encodeURIComponent(state.env)}` : "";
    const res = await api("/api/volumes" + q);
    state.volumes = res.ok ? res.items : [];
  }
  document.getElementById("badge-volumes").textContent = state.volumes.length;
  document.getElementById("stat-volumes").textContent = state.volumes.length;
  renderVolumesSidebar();
  loadAllVolumeSizes(forceSizes);
  if (!volFm.selectedVolume && state.volumes.length > 0) {
    const firstName = getField(state.volumes[0], ["name", "volume_name"]);
    if (firstName && firstName !== "—") selectVolume(firstName);
  }
}

async function selectVolume(volName, path = "/") {
  volFm.selectedVolume = volName;
  volFm.currentPath = path.startsWith("/") ? path : "/" + path;
  renderVolumesSidebar();
  document.getElementById("vol-btn-refresh").disabled = false;
  document.getElementById("vol-btn-upload-file").disabled = false;
  document.getElementById("vol-btn-upload-dir").disabled = false;
  renderVolBreadcrumbs();
  await loadVolumeDir();
}

function renderVolBreadcrumbs() {
  const bc = document.getElementById("vol-breadcrumbs");
  const vol = volFm.selectedVolume;
  if (!vol) return;
  const parts = volFm.currentPath.split("/").filter(Boolean);
  document.getElementById("vol-btn-up").disabled = parts.length === 0;
  let html = `<span class="vol-crumb ${parts.length === 0 ? "current" : ""}" onclick="selectVolume('${escapeHtml(vol)}', '/')">💾 ${escapeHtml(vol)}</span>`;
  let acc = "";
  parts.forEach((seg, idx) => {
    acc += "/" + seg;
    const isLast = idx === parts.length - 1;
    html += `<span class="vol-crumb-sep">/</span><span class="vol-crumb ${isLast ? "current" : ""}" onclick="selectVolume('${escapeHtml(vol)}', '${escapeHtml(acc)}')">${escapeHtml(seg)}</span>`;
  });
  bc.innerHTML = html;
  document.getElementById("vol-fm-path-hint").textContent = `${vol}:${volFm.currentPath}`;
}

function volGoUp() {
  if (!volFm.selectedVolume) return;
  const parts = volFm.currentPath.split("/").filter(Boolean);
  parts.pop();
  selectVolume(volFm.selectedVolume, "/" + parts.join("/"));
}

function clearVolumeStatsCache(volName = "") {
  if (!volFm.statsCache) volFm.statsCache = {};
  if (!volName) {
    volFm.statsCache = {};
    return;
  }
  Object.keys(volFm.statsCache).forEach(k => {
    if (k.startsWith(volName + "::")) delete volFm.statsCache[k];
  });
}

function volRefreshCurrent() {
  if (volFm.selectedVolume) {
    clearVolumeStatsCache(volFm.selectedVolume);
    loadVolumeDir();
  }
}

async function loadVolumeDir() {
  const wrap = document.getElementById("volumes-table-wrap");
  wrap.innerHTML = `<div class="empty-state">Loading ${escapeHtml(volFm.selectedVolume)}:${escapeHtml(volFm.currentPath)}...</div>`;
  if (state.demoMode) {
    volFm.entries = volFm.currentPath === "/"
      ? [
          { name: "checkpoints", path: "/checkpoints", is_dir: true, size: null, modified: "2026-12-09 14:20" },
          { name: "config.json", path: "/config.json", is_dir: false, size: 2150, modified: "2026-12-09 14:22" },
          { name: "tokenizer.json", path: "/tokenizer.json", is_dir: false, size: 1843200, modified: "2026-12-08 09:10" },
        ]
      : [
          { name: "model_v2.safetensors", path: volFm.currentPath + "/model_v2.safetensors", is_dir: false, size: 4509715660, modified: "2026-12-09 14:20" },
        ];
    volFm.stats = volFm.currentPath === "/"
      ? { ok: true, total_bytes: 4511561010, total_files: 3, total_folders: 1, folders: { "/checkpoints": { files: 1, folders: 0, bytes: 4509715660 } } }
      : { ok: true, total_bytes: 4509715660, total_files: 1, total_folders: 0, folders: {} };
    volFm.statsLoading = false;
    renderVolumeEntries();
    return;
  }
  const targetVol = volFm.selectedVolume;
  const targetPath = volFm.currentPath;
  const cacheKey = `${targetVol}::${targetPath}`;
  if (!volFm.statsCache) volFm.statsCache = {};
  volFm.stats = volFm.statsCache[cacheKey] || null;
  volFm.statsLoading = !volFm.stats;

  const q = new URLSearchParams({ name: targetVol, path: targetPath, env: state.env });
  const res = await api("/api/volume/ls-json?" + q.toString());
  if (volFm.selectedVolume !== targetVol || volFm.currentPath !== targetPath) return;
  if (!res.ok) {
    wrap.innerHTML = `<div class="empty-state" style="color:var(--danger);">⚠️ ${escapeHtml(res.error || "Failed to list directory")}</div>`;
    return;
  }
  volFm.entries = res.items || [];
  renderVolumeEntries();

  if (!volFm.stats) {
    loadVolumeStats(targetVol, targetPath);
  }
}

async function loadVolumeStats(targetVol, targetPath) {
  const cacheKey = `${targetVol}::${targetPath}`;
  const q = new URLSearchParams({ name: targetVol, path: targetPath, env: state.env });
  try {
    const res = await api("/api/volume/stats?" + q.toString());
    if (res && res.ok) {
      if (!volFm.statsCache) volFm.statsCache = {};
      volFm.statsCache[cacheKey] = res;
      if (targetPath === "/") {
        if (!volFm.allSizes) volFm.allSizes = {};
        volFm.allSizes[targetVol] = res;
        renderVolumesSidebar();
      }
      if (volFm.selectedVolume === targetVol && volFm.currentPath === targetPath) {
        volFm.stats = res;
        volFm.statsLoading = false;
        renderVolumeEntries();
      }
      return;
    }
  } catch (_) {}
  if (volFm.selectedVolume === targetVol && volFm.currentPath === targetPath) {
    volFm.statsLoading = false;
    renderVolumeEntries();
  }
}

function renderVolumeEntries() {
  const wrap = document.getElementById("volumes-table-wrap");
  const q = (document.getElementById("vol-file-filter")?.value || "").toLowerCase();
  const sorted = [...volFm.entries]
    .filter(e => !q || String(e.name).toLowerCase().includes(q))
    .sort((a, b) => (b.is_dir ? 1 : 0) - (a.is_dir ? 1 : 0) || String(a.name).localeCompare(String(b.name)));

  const dirCount = sorted.filter(e => e.is_dir).length;
  const fileCount = sorted.length - dirCount;
  const directBytes = sorted.reduce((acc, e) => acc + (typeof e.size === "number" ? e.size : 0), 0);
  const st = volFm.stats && volFm.stats.ok ? volFm.stats : null;
  let statusText = `${sorted.length} items (${dirCount} folders, ${fileCount} files)`;
  if (st) {
    const scopeLabel = volFm.currentPath === "/" ? "Volume total" : "Folder total";
    statusText += ` • ${scopeLabel}: ${st.total_files} file${st.total_files === 1 ? "" : "s"} (${formatSizeSmart(st.total_bytes)})`;
  } else if (volFm.statsLoading && dirCount > 0) {
    statusText += (directBytes > 0 ? ` • ${formatSizeSmart(directBytes)}` : "") + " • Calculating total size...";
  } else if (directBytes > 0) {
    statusText += ` • ${formatSizeSmart(directBytes)}`;
  }
  document.getElementById("vol-fm-status").textContent = statusText;

  if (!sorted.length) {
    wrap.innerHTML = `<div class="empty-state">This folder is empty. Use "Upload File" or "Upload Folder" above to add files.</div>`;
    return;
  }

  wrap.innerHTML = `<table>
    <thead>
      <tr>
        <th>Name</th>
        <th>Size</th>
        <th>Modified</th>
        <th style="text-align:right;">Actions</th>
      </tr>
    </thead>
    <tbody>
      ${sorted.map(e => {
        const rawMod = String(e.modified || "—");
        const shortMod = rawMod.replace(/^(\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2})(?::\d{2})?.*$/, "$1");
        const sizeDisplay = (() => {
          if (!e.is_dir) return formatSizeSmart(e.size);
          const fMap = volFm.stats && volFm.stats.ok ? (volFm.stats.folders || {}) : null;
          const fInfo = fMap ? fMap[e.path] : null;
          if (fInfo) {
            if (fInfo.files === 0 && fInfo.folders === 0) return "Empty";
            const parts = [];
            if (fInfo.files > 0) parts.push(`${fInfo.files}f`);
            if (fInfo.folders > 0) parts.push(`${fInfo.folders}d`);
            return `${parts.join(" ")} · ${formatSizeSmart(fInfo.bytes)}`;
          }
          return volFm.statsLoading ? "…" : "Folder";
        })();
        const sizeTitle = (() => {
          if (!e.is_dir) return formatSizeSmart(e.size);
          const fMap = volFm.stats && volFm.stats.ok ? (volFm.stats.folders || {}) : null;
          const fInfo = fMap ? fMap[e.path] : null;
          if (!fInfo) return "Folder";
          return `${fInfo.files} file(s), ${fInfo.folders} subfolder(s) — ${formatSizeSmart(fInfo.bytes)}`;
        })();
        return `<tr>
        <td>
          <span class="vol-entry-link ${e.is_dir ? "is-dir" : ""}" title="${escapeHtml(e.name)}" ${e.is_dir ? `onclick="selectVolume('${escapeHtml(volFm.selectedVolume)}', '${escapeHtml(e.path)}')"` : ""}>
            <span style="flex-shrink:0;">${fileIconFor(e.name, e.is_dir)}</span>
            <span class="mono">${escapeHtml(e.name)}</span>
          </span>
        </td>
        <td class="mono" style="color:var(--text-secondary);" title="${escapeHtml(sizeTitle)}">${escapeHtml(sizeDisplay)}</td>
        <td class="mono" style="color:var(--text-secondary);" title="${escapeHtml(rawMod)}">${escapeHtml(shortMod)}</td>
        <td style="text-align:right;">
          <div class="actions-row" style="justify-content:flex-end;">
            <button class="btn btn-sm" onclick="copyText('${escapeHtml(e.path)}', 'Copied remote path')" title="Copy path">📋</button>
            <button class="btn btn-sm" onclick="volDownloadItem('${escapeHtml(e.path)}', ${e.is_dir ? "true" : "false"})" title="Download to PC">⬇️<span class="vol-dl-lbl"> Download</span></button>
            <button class="btn btn-danger btn-sm" onclick="confirmVolDelete('${escapeHtml(e.path)}', '${escapeHtml(e.name)}', ${e.is_dir ? "true" : "false"})" title="Delete">🗑️</button>
          </div>
        </td>
      </tr>`;
      }).join("")}
    </tbody>
  </table>`;
}

function copyText(txt, msg = "Copied") {
  navigator.clipboard?.writeText(txt);
  toast(msg + ": " + txt);
}

let volXferStream = null;
let volXferTimer = null;

function stopVolXferTimer() {
  if (volXferTimer) { clearInterval(volXferTimer); volXferTimer = null; }
}

let volActiveXhr = null;
let volDropCancelled = false;
let volActiveBatchId = "";

function cancelVolumeTransfer() {
  volDropCancelled = true;
  if (volActiveXhr) {
    try { volActiveXhr.abort(); } catch (_) {}
    volActiveXhr = null;
  }
  if (volXferStream) {
    volXferStream.close();
    volXferStream = null;
  }
  if (volActiveBatchId) {
    const bid = volActiveBatchId;
    volActiveBatchId = "";
    fetch("/api/volume/stage-cleanup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ batch_id: bid }),
    }).catch(() => {});
  }
  stopVolXferTimer();
  document.getElementById("vol-xfer-pct").textContent = "Cancelled";
  document.getElementById("vol-xfer-bar").classList.remove("indeterminate");
  document.getElementById("vol-xfer-detail").textContent = "Transfer stopped by user.";
  document.getElementById("vol-xfer-cancel").disabled = true;
  toast("Transfer cancelled", "err");
  setTimeout(() => {
    if (!volXferStream && !volActiveXhr) document.getElementById("vol-xfer-card").classList.remove("show");
  }, 2200);
}

function startVolumeTransferStream(streamUrl, titleText, onSuccess) {
  if (volXferStream) {
    volXferStream.close();
    volXferStream = null;
  }
  stopVolXferTimer();

  const card = document.getElementById("vol-xfer-card");
  const titleEl = document.getElementById("vol-xfer-title");
  const pctEl = document.getElementById("vol-xfer-pct");
  const elapsedEl = document.getElementById("vol-xfer-elapsed");
  const barEl = document.getElementById("vol-xfer-bar");
  const detailEl = document.getElementById("vol-xfer-detail");
  const cancelBtn = document.getElementById("vol-xfer-cancel");

  card.classList.add("show");
  titleEl.textContent = titleText;
  pctEl.textContent = "Transferring...";
  elapsedEl.textContent = "00:00";
  barEl.style.width = "";
  barEl.classList.add("indeterminate");
  detailEl.textContent = "Starting Modal transfer...";
  cancelBtn.disabled = false;

  const started = Date.now();
  volXferTimer = setInterval(() => {
    const s = Math.floor((Date.now() - started) / 1000);
    elapsedEl.textContent = `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
  }, 500);

  const es = new EventSource(streamUrl);
  volXferStream = es;
  let lastLine = "";

  es.onmessage = (ev) => {
    const chunk = parseSseChunk(ev.data);
    const plain = stripAnsiJs(stripNonColorAnsi(chunk));
    const lines = plain.split(/[\r\n]+/).map(l => l.trim()).filter(Boolean);
    for (const ln of lines) {
      lastLine = ln;
      detailEl.textContent = ln;
      // Parse percentage (e.g. "42%" or "42.5%")
      const pm = ln.match(/(\d+(?:\.\d+)?)\s*%/);
      if (pm) {
        const val = Math.min(100, Math.max(0, parseFloat(pm[1])));
        barEl.classList.remove("indeterminate");
        barEl.style.width = val.toFixed(1) + "%";
        // Also extract speed/bytes if present
        const speed = ln.match(/(\d+(?:\.\d+)?\s*(?:[KMGT]?i?B\/s))/i);
        pctEl.textContent = `${val.toFixed(0)}%` + (speed ? ` (${speed[1]})` : "");
      }
    }
  };

  es.addEventListener("done", (ev) => {
    stopVolXferTimer();
    es.close();
    volXferStream = null;
    cancelBtn.disabled = true;
    barEl.classList.remove("indeterminate");
    const ok = String(ev.data || "").includes("exit code 0");
    if (ok) {
      barEl.style.width = "100%";
      pctEl.textContent = "✓ 100% Complete";
      detailEl.textContent = lastLine || "Transfer completed successfully.";
      toast("Transfer completed!");
      if (onSuccess) onSuccess();
      setTimeout(() => {
        if (!volXferStream) card.classList.remove("show");
      }, 3500);
    } else {
      pctEl.textContent = `✗ Failed (${ev.data})`;
      detailEl.textContent = lastLine || "Transfer failed.";
      toast("Transfer failed: " + (lastLine || ev.data), "err");
    }
  });

  es.onerror = () => {
    stopVolXferTimer();
    es.close();
    volXferStream = null;
    cancelBtn.disabled = true;
    barEl.classList.remove("indeterminate");
    pctEl.textContent = "Disconnected";
  };
}

async function volUploadToCurrent(isDir = false) {
  if (!volFm.selectedVolume) return;
  if (state.demoMode) return toast("Upload simulated (Demo Mode)");
  const pickUrl = isDir ? "/api/pick-dir" : "/api/pick-file?py_only=0";
  const pick = await api(pickUrl);
  if (!pick.ok || !pick.path) {
    if (!pick.ok) toast(pick.error || "Picker unavailable", "err");
    return;
  }
  const baseName = pick.path.split(/[\\/]/).pop();
  const dest = volFm.currentPath === "/" ? "/" + baseName : volFm.currentPath.replace(/\/$/, "") + "/" + baseName;
  const params = new URLSearchParams({
    name: volFm.selectedVolume,
    local_path: pick.path,
    remote_path: dest,
    env: state.env,
  });
  logCommand(`modal volume put ${volFm.selectedVolume} "${pick.path}" "${dest}"`, true);
  startVolumeTransferStream(
    "/api/stream/volume-put?" + params.toString(),
    `⬆️ Uploading ${baseName} → ${volFm.selectedVolume}:${dest}`,
    () => loadVolumeDir()
  );
}

function runVolumeTransferStreamAsync(streamUrl, titleText) {
  return new Promise((resolve) => {
    startVolumeTransferStream(streamUrl, titleText, () => resolve(true));
    const es = volXferStream;
    if (!es) return resolve(false);
    es.addEventListener("done", (ev) => {
      const ok = String(ev.data || "").includes("exit code 0");
      if (!ok) resolve(false);
    });
    const origErr = es.onerror;
    es.onerror = (e) => {
      if (origErr) origErr(e);
      resolve(false);
    };
  });
}

async function collectDroppedEntries(dataTransfer) {
  const files = [];
  const items = dataTransfer.items ? Array.from(dataTransfer.items) : [];
  const entries = items
    .map(it => (it.webkitGetAsEntry ? it.webkitGetAsEntry() : null))
    .filter(Boolean);

  if (entries.length > 0) {
    async function walkEntry(entry, prefix = "") {
      if (entry.isFile) {
        await new Promise((res) => {
          entry.file(
            (file) => {
              files.push({ file, relPath: prefix ? `${prefix}/${file.name}` : file.name });
              res();
            },
            () => res()
          );
        });
      } else if (entry.isDirectory) {
        const reader = entry.createReader();
        const subPrefix = prefix ? `${prefix}/${entry.name}` : entry.name;
        let batch = [];
        do {
          batch = await new Promise((res) => reader.readEntries(res, () => res([])));
          for (const child of batch) {
            await walkEntry(child, subPrefix);
          }
        } while (batch.length > 0);
      }
    }
    for (const entry of entries) {
      await walkEntry(entry, "");
    }
  } else if (dataTransfer.files && dataTransfer.files.length > 0) {
    for (const file of Array.from(dataTransfer.files)) {
      const rel = file.webkitRelativePath || file.name;
      files.push({ file, relPath: rel });
    }
  }
  return files;
}

function stageSingleFileXhr(batchId, relPath, file, idx, total) {
  return new Promise((resolve, reject) => {
    const card = document.getElementById("vol-xfer-card");
    const titleEl = document.getElementById("vol-xfer-title");
    const pctEl = document.getElementById("vol-xfer-pct");
    const barEl = document.getElementById("vol-xfer-bar");
    const detailEl = document.getElementById("vol-xfer-detail");
    const cancelBtn = document.getElementById("vol-xfer-cancel");

    card.classList.add("show");
    cancelBtn.disabled = false;
    titleEl.textContent = `📦 Staging (${idx + 1}/${total}): ${relPath}`;
    detailEl.textContent = `Preparing ${formatBytes(file.size)} for Modal upload...`;

    const xhr = new XMLHttpRequest();
    volActiveXhr = xhr;
    const url = `/api/volume/stage-file?batch_id=${encodeURIComponent(batchId)}&relpath=${encodeURIComponent(relPath)}`;
    xhr.open("POST", url, true);
    xhr.setRequestHeader("Content-Type", "application/octet-stream");

    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && ev.total > 0) {
        const pct = Math.min(100, (ev.loaded / ev.total) * 100);
        barEl.classList.remove("indeterminate");
        barEl.style.width = pct.toFixed(1) + "%";
        pctEl.textContent = `Staging ${pct.toFixed(0)}% (${formatBytes(ev.loaded)} / ${formatBytes(ev.total)})`;
      }
    };

    xhr.onload = () => {
      volActiveXhr = null;
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          const data = JSON.parse(xhr.responseText);
          if (data.ok) return resolve(data);
          return reject(new Error(data.error || "Staging failed"));
        } catch (e) {
          return reject(e);
        }
      }
      reject(new Error(`Stage HTTP ${xhr.status}`));
    };
    xhr.onerror = () => { volActiveXhr = null; reject(new Error("Network error while staging file")); };
    xhr.onabort = () => { volActiveXhr = null; reject(new Error("Cancelled")); };
    xhr.send(file);
  });
}

async function handleVolumeDrop(dataTransfer) {
  if (!volFm.selectedVolume) {
    toast("Select a volume on the left before dropping files", "err");
    return;
  }
  if (state.demoMode) {
    toast("Drag & drop upload simulated (Demo Mode)");
    return;
  }
  if (volXferStream || volActiveXhr) {
    toast("A transfer is already in progress. Wait or cancel it first.", "err");
    return;
  }

  const items = await collectDroppedEntries(dataTransfer);
  if (!items.length) {
    toast("No files detected in drop", "err");
    return;
  }

  volDropCancelled = false;
  const batchId = "b_" + Date.now() + "_" + Math.random().toString(36).slice(2, 8);
  volActiveBatchId = batchId;

  const elapsedEl = document.getElementById("vol-xfer-elapsed");
  const started = Date.now();
  stopVolXferTimer();
  volXferTimer = setInterval(() => {
    const s = Math.floor((Date.now() - started) / 1000);
    elapsedEl.textContent = `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
  }, 500);

  let batchDir = "";
  const topRoots = new Set();
  try {
    for (let i = 0; i < items.length; i++) {
      if (volDropCancelled) return;
      const { file, relPath } = items[i];
      const cleanRel = relPath.replace(/^\/+/, "");
      topRoots.add(cleanRel.split("/")[0]);
      const res = await stageSingleFileXhr(batchId, cleanRel, file, i, items.length);
      batchDir = res.batch_dir;
    }
  } catch (err) {
    if (!volDropCancelled) {
      stopVolXferTimer();
      toast("Drop staging failed: " + err.message, "err");
      fetch("/api/volume/stage-cleanup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ batch_id: batchId }),
      }).catch(() => {});
    }
    volActiveBatchId = "";
    return;
  }

  if (volDropCancelled || !batchDir) return;
  stopVolXferTimer();

  const roots = Array.from(topRoots);
  let anyFailed = false;
  for (let i = 0; i < roots.length; i++) {
    if (volDropCancelled) break;
    const rootName = roots[i];
    const isLast = i === roots.length - 1;
    const sep = batchDir.includes("\\") ? "\\" : "/";
    const localPath = batchDir.replace(/[\/]+$/, "") + sep + rootName;
    const dest = volFm.currentPath === "/" ? "/" + rootName : volFm.currentPath.replace(/\/$/, "") + "/" + rootName;
    const params = new URLSearchParams({
      name: volFm.selectedVolume,
      local_path: localPath,
      remote_path: dest,
      env: state.env,
    });
    if (isLast) params.set("cleanup_batch", batchId);
    logCommand(`modal volume put ${volFm.selectedVolume} "${rootName}" "${dest}"`, true);
    const label = roots.length > 1
      ? `⬆️ Uploading (${i + 1}/${roots.length}) ${rootName} → ${volFm.selectedVolume}:${dest}`
      : `⬆️ Uploading ${rootName} → ${volFm.selectedVolume}:${dest}`;
    const ok = await runVolumeTransferStreamAsync("/api/stream/volume-put?" + params.toString(), label);
    if (!ok) anyFailed = true;
  }

  volActiveBatchId = "";
  if (!volDropCancelled) {
    loadVolumeDir();
    if (!anyFailed && roots.length > 1) {
      toast(`Uploaded ${roots.length} items to ${volFm.selectedVolume}:${volFm.currentPath}`);
    }
  }
}

function initVolumeDragDrop() {
  const zone = document.getElementById("vol-fm-dropzone");
  const titleEl = document.getElementById("vol-drop-title");
  const subEl = document.getElementById("vol-drop-sub");
  if (!zone) return;

  let dragDepth = 0;
  const hasFiles = (e) => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes("Files");

  window.addEventListener("dragover", (e) => {
    if (document.getElementById("view-volumes")?.classList.contains("active") && hasFiles(e)) {
      e.preventDefault();
    }
  });
  window.addEventListener("drop", (e) => {
    if (document.getElementById("view-volumes")?.classList.contains("active") && hasFiles(e)) {
      e.preventDefault();
    }
  });

  zone.addEventListener("dragenter", (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth++;
    if (volFm.selectedVolume) {
      titleEl.textContent = "Drop files or folders to upload";
      subEl.textContent = `${volFm.selectedVolume}:${volFm.currentPath}`;
    } else {
      titleEl.textContent = "Select a volume on the left first";
      subEl.textContent = "Choose a target volume before dropping files";
    }
    zone.classList.add("drag-over");
  });

  zone.addEventListener("dragover", (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = volFm.selectedVolume ? "copy" : "none";
  });

  zone.addEventListener("dragleave", (e) => {
    if (!hasFiles(e)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) zone.classList.remove("drag-over");
  });

  zone.addEventListener("drop", (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepth = 0;
    zone.classList.remove("drag-over");
    handleVolumeDrop(e.dataTransfer);
  });
}

async function volDownloadItem(remotePath, isDir) {
  if (!volFm.selectedVolume) return;
  if (state.demoMode) return toast(`Downloaded ${remotePath} (Demo Mode)`);
  const pick = await api("/api/pick-dir");
  if (!pick.ok || !pick.path) {
    if (!pick.ok) toast(pick.error || "Folder picker cancelled", "err");
    return;
  }
  const baseName = remotePath.split("/").filter(Boolean).pop() || remotePath;
  const params = new URLSearchParams({
    name: volFm.selectedVolume,
    remote_path: remotePath,
    local_dir: pick.path,
    env: state.env,
  });
  logCommand(`modal volume get ${volFm.selectedVolume} "${remotePath}" "${pick.path}"`, true);
  startVolumeTransferStream(
    "/api/stream/volume-get?" + params.toString(),
    `⬇️ Downloading ${baseName} → ${pick.path}`,
    null
  );
}

function confirmDeleteVolume(volName) {
  const st = (volFm.allSizes || {})[volName];
  const meta = st && st.ok
    ? ` (${st.total_files || 0} file${st.total_files === 1 ? "" : "s"}, ${formatSizeSmart(st.total_bytes || 0)})`
    : "";
  openModal(
    "🗑️ Delete Entire Volume",
    `<p style="font-size:14px;">Permanently delete volume <span class="mono"><b>${escapeHtml(volName)}</b></span>${escapeHtml(meta)} and <b>all files inside it</b>?</p>
     <p style="font-size:12px; color:var(--danger); margin-top:8px;">This action cannot be undone.</p>
     <div class="form-group" style="margin-top:14px; margin-bottom:0;">
       <label>Type <span class="mono" style="color:var(--text-primary);">${escapeHtml(volName)}</span> to confirm</label>
       <input type="text" id="confirm-del-vol-input" placeholder="${escapeHtml(volName)}" autocomplete="off" oninput="document.getElementById('btn-confirm-del-vol').disabled = (this.value.trim() !== '${escapeHtml(volName)}')" />
     </div>`,
    `<button class="btn" onclick="closeModal()">Cancel</button>
     <button class="btn btn-danger" id="btn-confirm-del-vol" disabled onclick="executeDeleteVolume('${escapeHtml(volName)}')">Delete Volume Permanently</button>`
  );
  setTimeout(() => document.getElementById("confirm-del-vol-input")?.focus(), 40);
}

async function executeDeleteVolume(volName) {
  closeModal();
  if (state.demoMode) {
    DEMO_DATA.volumes = DEMO_DATA.volumes.filter(v => getField(v, ["name", "volume_name"]) !== volName);
    if (volFm.allSizes) delete volFm.allSizes[volName];
    clearVolumeStatsCache(volName);
    if (volFm.selectedVolume === volName) volFm.selectedVolume = "";
    toast("Demo: Deleted volume " + volName);
    await loadVolumes(false);
    return;
  }
  toast("Deleting volume " + volName + "...");
  const res = await api("/api/volume/delete", {
    method: "POST",
    body: JSON.stringify({ name: volName, env: state.env }),
  });
  logCommand(`modal volume delete -y ${volName}`, res.ok);
  if (!res.ok) {
    toast("Failed to delete volume: " + (res.error || res.stderr || "unknown error"), "error");
    return;
  }
  if (volFm.allSizes) delete volFm.allSizes[volName];
  clearVolumeStatsCache(volName);
  if (volFm.selectedVolume === volName) {
    volFm.selectedVolume = "";
    volFm.currentPath = "/";
    volFm.entries = [];
  }
  toast("Deleted volume: " + volName);
  await loadVolumes(false);
}

function confirmVolDelete(remotePath, name, isDir) {
  openModal(
    "🗑️ Confirm Delete from Volume",
    `<p style="font-size:14px;">Permanently delete ${isDir ? "folder" : "file"} <span class="mono"><b>${escapeHtml(remotePath)}</b></span> from volume <b>${escapeHtml(volFm.selectedVolume)}</b>?</p>
     <p style="font-size:12px; color:var(--danger); margin-top:8px;">This action cannot be undone.</p>`,
    `<button class="btn" onclick="closeModal()">Cancel</button>
     <button class="btn btn-danger" onclick="executeVolDelete('${escapeHtml(remotePath)}', ${isDir ? "true" : "false"})">Delete Permanently</button>`
  );
}

async function executeVolDelete(remotePath, isDir) {
  closeModal();
  if (state.demoMode) {
    volFm.entries = volFm.entries.filter(e => e.path !== remotePath);
    renderVolumeEntries();
    toast(`Deleted ${remotePath} (Demo)`);
    return;
  }
  const res = await api("/api/volume/rm", {
    method: "POST",
    body: JSON.stringify({ name: volFm.selectedVolume, remote_path: remotePath, recursive: isDir, env: state.env }),
  });
  if (res.ok) {
    toast(`Deleted ${remotePath}`);
    loadVolumeDir();
  } else {
    toast(res.error || "Delete failed", "err");
  }
}

async function loadSecrets() {
  if (state.demoMode) {
    state.secrets = [...DEMO_DATA.secrets];
  } else {
    const q = state.env ? `?env=${encodeURIComponent(state.env)}` : "";
    const res = await api("/api/secrets" + q);
    state.secrets = res.ok ? res.items : [];
  }
  document.getElementById("badge-secrets").textContent = state.secrets.length;
  document.getElementById("stat-secrets").textContent = state.secrets.length;

  const wrap = document.getElementById("secrets-table-wrap");
  if (!state.secrets.length) {
    wrap.innerHTML = `<div class="empty-state">No secrets configured in this environment.</div>`;
    return;
  }
  wrap.innerHTML = `<table>
    <thead><tr><th>Secret Name</th><th>Created</th><th>Security</th><th style="text-align:right;">Actions</th></tr></thead>
    <tbody>
      ${state.secrets.map(s => {
        const name = getField(s, ["name", "secret_name"]);
        const created = getField(s, ["created_at", "created"]);
        const safeArg = escapeHtml(JSON.stringify(name));
        return `<tr>
          <td style="font-weight:600;">🔐 ${escapeHtml(name)}</td>
          <td class="mono" style="color:var(--text-secondary);">${escapeHtml(created)}</td>
          <td><span class="badge badge-gray">Values hidden by Modal</span></td>
          <td style="text-align:right;">
            <button class="btn btn-sm btn-danger" onclick="confirmDeleteSecret(${safeArg})" title="Delete secret permanently">🗑️ Delete</button>
          </td>
        </tr>`;
      }).join("")}
    </tbody>
  </table>`;
}

async function loadLocalPyFiles() {
  const res = await api("/api/local-py-files");
  const chips = document.getElementById("local-py-chips");
  if (!res.files || !res.files.length) {
    chips.innerHTML = "";
    return;
  }
  chips.innerHTML = res.files.slice(0, 8).map(f =>
    `<span class="file-chip" onclick="selectTargetFile('${escapeHtml(f)}')">📄 ${escapeHtml(f)}</span>`
  ).join("");
}

function selectTargetFile(f) {
  document.getElementById("exec-target").value = f;
  updateCmdPreview();
}

const EXEC_MODE_HINTS = {
  deploy: "Persistent production deployment on Modal",
  run: "One-off ephemeral execution (stops when finished)",
  serve: "Hot-reloading dev server with live endpoint URL"
};

function syncExecModeUI() {
  const mode = document.getElementById("exec-mode")?.value || "deploy";
  document.querySelectorAll("#exec-mode-segmented .mode-seg-btn").forEach(btn => {
    btn.classList.toggle("active", btn.dataset.mode === mode);
  });
  const hint = document.getElementById("exec-mode-hint");
  if (hint) hint.textContent = EXEC_MODE_HINTS[mode] || "";
}

function setExecMode(mode) {
  const sel = document.getElementById("exec-mode");
  if (!sel) return;
  sel.value = mode;
  syncExecModeUI();
  updateCmdPreview();
}

function updateCmdPreview() {
  syncExecModeUI();
  const mode = document.getElementById("exec-mode").value;
  const target = document.getElementById("exec-target").value.trim() || "<select a file>";
  const extra = document.getElementById("exec-extra").value.trim();
  const envFlag = state.env ? ` --env ${state.env}` : "";
  document.getElementById("exec-cmd-preview").textContent =
    `$ modal ${mode} ${target}${extra ? " " + extra : ""}${envFlag}`;
}

function renderPresets() {
  const wrap = document.getElementById("presets-wrap");
  const list = document.getElementById("presets-list");
  if (!state.presets.length) {
    wrap.style.display = "none";
    return;
  }
  wrap.style.display = "block";
  list.innerHTML = state.presets.map((p, idx) =>
    `<span class="file-chip" onclick="applyPreset(${idx})" title="Click to load preset">⭐ ${escapeHtml(p.mode)}: ${escapeHtml(p.label)} <span onclick="event.stopPropagation(); deletePreset(${idx})" style="margin-left:6px; color:var(--danger);">×</span></span>`
  ).join("");
}

function applyPreset(idx) {
  const p = state.presets[idx];
  if (!p) return;
  document.getElementById("exec-mode").value = p.mode;
  document.getElementById("exec-target").value = p.target;
  document.getElementById("exec-extra").value = p.extra || "";
  updateCmdPreview();
  toast("Loaded preset: " + p.label);
}

function deletePreset(idx) {
  state.presets.splice(idx, 1);
  localStorage.setItem("modal_studio_presets", JSON.stringify(state.presets));
  renderPresets();
}

async function refreshAll() {
  await loadStatus();
  await Promise.all([loadApps(), loadContainers(), loadVolumes(), loadSecrets()]);
}

// ---- Actions ----

function openAppLogs(appId, appName) {
  openModal(
    `📜 Live Logs — ${appName}`,
    `<div class="terminal" id="modal-logs-box" style="min-height:280px;">Connecting to log stream for ${escapeHtml(appId)}...\n</div>`,
    `<button class="btn btn-danger" onclick="closeModal()">⏹️ Close &amp; Stop Stream</button>`
  );
  const box = document.getElementById("modal-logs-box");
  if (state.demoMode) {
    setTerminalText(box, `[16:30:01] Starting container for ${appName} (${appId})\n[16:30:02] GPU A10G attached (24GB VRAM)\n[16:30:04] Model weights loaded in 1.84s\n[16:30:05] Listening on https://${appName}.modal.run\n`);
    return;
  }
  const params = new URLSearchParams({ app: appId, env: state.env });
  const es = new EventSource("/api/stream/logs?" + params.toString());
  state.activeStream = es;
  getTerminalBuffer(box).reset("");
  setTerminalText(box, "");
  es.onmessage = (ev) => {
    writeStreamChunk(box, parseSseChunk(ev.data));
  };
  es.addEventListener("done", () => {
    appendTerminalText(box, "\n--- Log stream ended ---\n");
    es.close();
  });
  es.onerror = () => {
    appendTerminalText(box, "\n[Log stream disconnected]\n");
    es.close();
  };
}

async function openAppInfo(appId, appName) {
  openModal(`ℹ️ App Info — ${appName}`, `<div class="terminal">Loading app details...</div>`);
  if (state.demoMode) {
    document.querySelector("#modal-body .terminal").textContent =
      `App ID: ${appId}\nName: ${appName}\nState: deployed\nEnvironment: ${state.env || "main"}\nFunctions: generate, healthcheck`;
    return;
  }
  const q = new URLSearchParams({ app: appId, env: state.env });
  const res = await api("/api/app/info?" + q.toString());
  setTerminalText(
    document.querySelector("#modal-body .terminal"),
    res.ok ? (res.stdout || "No details available.") : (res.error || "Failed to fetch app info.")
  );
}

async function openAppHistory(appId, appName) {
  openModal(`🕒 Deployment History — ${appName}`, `<div class="terminal">Loading deployment history...</div>`);
  if (state.demoMode) {
    document.querySelector("#modal-body .terminal").textContent =
      `Version  Time                 User\nv12      2026-12-09 14:22     dev@workspace\nv11      2026-12-07 18:05     dev@workspace\nv10      2026-12-03 10:41     dev@workspace`;
    return;
  }
  const q = new URLSearchParams({ app: appId, env: state.env });
  const res = await api("/api/app/history?" + q.toString());
  document.querySelector("#modal-body .terminal").textContent =
    res.ok ? (res.stdout || "No deployment history found.") : (res.error || "Failed to fetch history.");
}

function confirmStopApp(appId, appName) {
  openModal(
    "⚠️ Confirm Stop App",
    `<p style="font-size:14px;">Are you sure you want to stop <b>${escapeHtml(appName)}</b> (<span class="mono">${escapeHtml(appId)}</span>)?</p>
     <p style="font-size:12px; color:var(--text-secondary); margin-top:8px;">Command: <code class="mono">modal app stop ${escapeHtml(appId)}</code></p>`,
    `<button class="btn" onclick="closeModal()">Cancel</button>
     <button class="btn btn-danger" onclick="executeStopApp('${escapeHtml(appId)}')">Stop App</button>`
  );
}

async function executeStopApp(appId) {
  closeModal();
  if (state.demoMode) {
    const item = DEMO_DATA.apps.find(a => a.app_id === appId);
    if (item) { item.state = "stopped"; item.tasks = 0; }
    toast(`Stopped ${appId} (Demo)`);
    loadApps();
    return;
  }
  const res = await api("/api/app/stop", {
    method: "POST",
    body: JSON.stringify({ app_id: appId, env: state.env }),
  });
  const alreadyStopped = !res.ok && /already stopped/i.test(String(res.error || res.stderr || res.stdout || ""));
  if (res.ok || alreadyStopped) {
    toast(alreadyStopped ? `App ${appId} is already stopped` : `Stopped app ${appId}`);
    const matchingTabs = deploySessions.filter(t => t.appId === appId);
    for (const tab of matchingTabs) {
      tab.appStopped = true;
      if (tab.stream) {
        tab.stream.close();
        tab.stream = null;
      }
      if (tab.timer) { clearInterval(tab.timer); tab.timer = null; }
      tab.statusKind = "";
      tab.statusLabel = "⏹️ App Stopped";
      tab.buf.write(`\n[App ${appId} stopped on modal.com]\n`);
      tab.rawText = tab.buf.toText();
      if (tab.id === activeDeployTabId) {
        state.execAppStopped = true;
        state.execStream = null;
        renderActiveDeployTab();
      }
    }
    renderDeployTabs();
    refreshLiveFast(true);
    setTimeout(() => refreshLiveFast(true), 2000);
  } else {
    toast(res.error || "Failed to stop app", "err");
  }
}

function confirmStopContainer(cid, aid = "", aname = "") {
  const hasApp = aid && aid !== "—";
  openModal(
    "⚠️ Confirm Stop Container",
    `<p style="font-size:14px;">Terminate running container <span class="mono"><b>${escapeHtml(cid)}</b></span>?</p>
     <p style="font-size:12.5px; color:var(--amber); margin-top:10px;">Note: If this app is still <b>deployed</b> (or an open web tab keeps sending requests), Modal will automatically spawn a new replacement container. To shut it down completely, stop the entire App instead.</p>`,
    `<button class="btn" onclick="closeModal()">Cancel</button>
     <button class="btn" onclick="executeStopContainer('${escapeHtml(cid)}')">Stop Container Only</button>
     ${hasApp ? `<button class="btn btn-danger" onclick="executeStopApp('${escapeHtml(aid)}')">🛑 Stop Entire App</button>` : ""}`
  );
}

async function executeStopContainer(cid) {
  closeModal();
  if (state.demoMode) {
    DEMO_DATA.containers = DEMO_DATA.containers.filter(c => c.container_id !== cid);
    toast(`Stopped container ${cid} (Demo)`);
    loadContainers();
    return;
  }
  const res = await api("/api/container/stop", {
    method: "POST",
    body: JSON.stringify({ container_id: cid, env: state.env }),
  });
  if (res.ok) {
    toast(`Stopped container ${cid}`);
    refreshLiveFast(true);
    setTimeout(() => refreshLiveFast(true), 2000);
  } else {
    toast(res.error || "Failed to stop container", "err");
  }
}

async function inspectVolume(name) {
  openModal(`📂 Volume Files: ${name}`, `<div class="terminal">Listing files...</div>`);
  if (state.demoMode) {
    document.querySelector("#modal-body .terminal").textContent =
      `/\n├── checkpoints/\n│   └── model_v2.safetensors (4.2 GB)\n├── config.json (2.1 KB)\n└── tokenizer.json (1.8 MB)`;
    return;
  }
  const q = new URLSearchParams({ name, env: state.env });
  const res = await api("/api/volume/ls?" + q.toString());
  document.querySelector("#modal-body .terminal").textContent =
    res.ok ? (res.stdout || "(Volume is empty)") : (res.error || "Failed to list volume contents.");
}

function openVolumeUploadModal(volName) {
  openModal(
    `⬆️ Upload Local File to Volume: ${volName}`,
    `<div class="form-group">
       <label>Local File Path</label>
       <div class="input-with-btns">
         <input type="text" id="vol-local-path" placeholder="/path/to/local/file" />
         <button class="btn" onclick="pickLocalFileNative('vol-local-path', false)">📂 Browse</button>
       </div>
     </div>
     <div class="form-group">
       <label>Remote Destination Path in Volume (e.g. /data/file.bin or /)</label>
       <input type="text" id="vol-remote-path" value="/" />
     </div>`,
    `<button class="btn" onclick="closeModal()">Cancel</button>
     <button class="btn btn-primary" onclick="submitVolumeUpload('${escapeHtml(volName)}')">Upload</button>`
  );
}

async function submitVolumeUpload(volName) {
  const localPath = document.getElementById("vol-local-path").value.trim();
  const remotePath = document.getElementById("vol-remote-path").value.trim() || "/";
  if (!localPath) return toast("Please choose a local file first", "err");
  closeModal();
  if (state.demoMode) {
    toast(`Uploaded ${localPath} to ${volName}:${remotePath} (Demo)`);
    return;
  }
  toast("Uploading file to volume...");
  const res = await api("/api/volume/put", {
    method: "POST",
    body: JSON.stringify({ name: volName, local_path: localPath, remote_path: remotePath, env: state.env }),
  });
  if (res.ok) toast(`Uploaded to ${volName}`);
  else toast(res.error || "Upload failed", "err");
}

// ---- Event Bindings ----

document.querySelectorAll(".nav-item").forEach(btn => {
  btn.addEventListener("click", () => switchView(btn.dataset.view));
});

document.getElementById("btn-refresh").addEventListener("click", refreshAll);
const _moreBtn = document.getElementById("btn-topbar-more");
const _moreMenu = document.getElementById("topbar-more-menu");
if (_moreBtn && _moreMenu) {
  const closeMore = () => {
    _moreMenu.classList.remove("open");
    _moreBtn.setAttribute("aria-expanded", "false");
  };
  _moreBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    const isOpen = _moreMenu.classList.toggle("open");
    _moreBtn.setAttribute("aria-expanded", String(isOpen));
  });
  _moreMenu.addEventListener("click", closeMore);
  document.addEventListener("click", (e) => {
    if (!_moreMenu.contains(e.target) && e.target !== _moreBtn) closeMore();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeMore();
  });
}
document.getElementById("app-search").addEventListener("input", renderApps);
document.getElementById("app-state-filter").addEventListener("change", renderApps);
document.getElementById("exec-mode").addEventListener("change", updateCmdPreview);
document.getElementById("exec-target").addEventListener("input", updateCmdPreview);
document.getElementById("exec-extra").addEventListener("input", updateCmdPreview);

document.getElementById("btn-native-pick").addEventListener("click", () => pickLocalFileNative("exec-target", true));
document.getElementById("btn-folder-explorer").addEventListener("click", () => openFolderExplorer("exec-target", true));

document.getElementById("btn-copy-cmd").addEventListener("click", () => {
  const txt = document.getElementById("exec-cmd-preview").textContent.replace(/^\$\s*/, "");
  navigator.clipboard?.writeText(txt);
  toast("Copied command to clipboard");
});

document.getElementById("btn-save-preset").addEventListener("click", () => {
  const mode = document.getElementById("exec-mode").value;
  const target = document.getElementById("exec-target").value.trim();
  const extra = document.getElementById("exec-extra").value.trim();
  if (!target) return toast("Select a Python file before saving a preset", "err");
  const label = target.split(/[\\/]/).pop();
  state.presets.unshift({ mode, target, extra, label });
  state.presets = state.presets.slice(0, 10);
  localStorage.setItem("modal_studio_presets", JSON.stringify(state.presets));
  renderPresets();
  toast("Saved preset: " + label);
});

document.getElementById("profile-select").addEventListener("change", async (e) => {
  const prof = e.target.value;
  if (state.demoMode) {
    toast(`Switched profile to ${prof} (Demo)`);
    return;
  }
  const res = await api("/api/profile/activate", {
    method: "POST",
    body: JSON.stringify({ profile: prof }),
  });
  if (res.ok) {
    toast(`Switched active profile to ${prof}`);
    refreshAll();
  } else {
    toast(res.error || "Failed to switch profile", "err");
  }
});

document.getElementById("env-select").addEventListener("change", (e) => {
  state.env = e.target.value;
  updateCmdPreview();
  refreshAll();
});

function applyLivePolling(sec, notify = false) {
  if (state.refreshTimer) clearInterval(state.refreshTimer);
  state.refreshTimer = null;
  if (sec > 0) {
    state.refreshTimer = setInterval(() => {
      if (!document.hidden) refreshLiveFast(true);
    }, sec * 1000);
    if (notify) toast(`Live auto-refresh enabled (every ${sec}s)`);
  } else if (notify) {
    toast("Live auto-refresh paused");
  }
}

document.getElementById("autorefresh-select").addEventListener("change", (e) => {
  applyLivePolling(parseInt(e.target.value, 10), true);
});

document.addEventListener("visibilitychange", () => {
  if (!document.hidden) refreshLiveFast(true);
});
window.addEventListener("focus", () => refreshLiveFast(true));

function toggleDemo(forceOn = null) {
  state.demoMode = forceOn !== null ? forceOn : !state.demoMode;
  document.getElementById("demo-toggle").classList.toggle("on", state.demoMode);
  toast(state.demoMode ? "Demo Mode enabled" : "Switched back to live Modal CLI");
  refreshAll();
}

document.getElementById("demo-toggle").addEventListener("click", () => toggleDemo());
document.getElementById("btn-enable-demo").addEventListener("click", () => toggleDemo(true));
document.getElementById("modal-close").addEventListener("click", closeModal);
document.getElementById("modal-backdrop").addEventListener("click", (e) => {
  if (e.target.id === "modal-backdrop") closeModal();
});

// Create Volume
document.getElementById("btn-create-volume").addEventListener("click", async () => {
  const input = document.getElementById("new-volume-name");
  const name = input.value.trim();
  if (!name) return toast("Please enter a volume name", "err");
  if (state.demoMode) {
    DEMO_DATA.volumes.unshift({ name, created_at: "just now" });
    input.value = "";
    toast(`Created volume "${name}" (Demo)`);
    loadVolumes();
    return;
  }
  const res = await api("/api/volume/create", {
    method: "POST",
    body: JSON.stringify({ name, env: state.env }),
  });
  if (res.ok) {
    input.value = "";
    toast(`Created volume "${name}"`);
    loadVolumes();
  } else {
    toast(res.error || "Failed to create volume", "err");
  }
});

// Create Secret Modal
document.getElementById("btn-open-secret-modal").addEventListener("click", () => {
  openModal(
    "🔐 Create Modal Secret",
    `<div class="form-group">
       <label>Secret Name</label>
       <input type="text" id="sec-name" placeholder="e.g. my-api-keys" />
     </div>
     <div class="form-group">
       <label>Key-Value Pairs (one KEY=VALUE per line)</label>
       <textarea id="sec-pairs" rows="5" placeholder="API_KEY=sk-xxxx&#10;DB_HOST=127.0.0.1"></textarea>
     </div>`,
    `<button class="btn" onclick="closeModal()">Cancel</button>
     <button class="btn btn-primary" onclick="submitCreateSecret()">Create Secret</button>`
  );
});

async function submitCreateSecret() {
  const name = document.getElementById("sec-name").value.trim();
  const raw = document.getElementById("sec-pairs").value.trim();
  const pairs = raw.split(/\r?\n/).map(l => l.trim()).filter(l => l.includes("="));
  if (!name || !pairs.length) return toast("Enter a secret name and at least one KEY=VALUE line", "err");
  closeModal();
  if (state.demoMode) {
    DEMO_DATA.secrets.unshift({ name, created_at: "just now" });
    toast(`Created secret "${name}" (Demo)`);
    loadSecrets();
    return;
  }
  const res = await api("/api/secret/create", {
    method: "POST",
    body: JSON.stringify({ name, pairs, env: state.env }),
  });
  if (res.ok) {
    toast(`Created secret "${name}"`);
    loadSecrets();
  } else {
    toast(res.error || "Failed to create secret", "err");
  }
}

// =========================================================================
// Deploy & Run Multi-Session Tab Engine
// =========================================================================
let deploySessions = [];
let activeDeployTabId = null;
let deployTabUid = 0;

function nextDeploySessionNum() {
  const used = new Set(deploySessions.map(t => t.num));
  let n = 1;
  while (used.has(n)) n++;
  return n;
}

function createDeployTab(initial = {}) {
  deployTabUid++;
  const num = nextDeploySessionNum();
  const tab = {
    id: "dt_" + deployTabUid,
    num,
    mode: initial.mode || "deploy",
    target: initial.target || "",
    extra: initial.extra || "",
    stream: null,
    timer: null,
    startedAt: 0,
    statusKind: "",
    statusLabel: "Idle",
    appId: null,
    appStopped: false,
    buf: new TerminalBuffer(),
    rawText: "",
    logFilter: "",
  };
  deploySessions.push(tab);
  return tab;
}

function getActiveDeployTab() {
  return deploySessions.find(t => t.id === activeDeployTabId) || deploySessions[0] || null;
}

function saveActiveDeployFormToTab() {
  const tab = getActiveDeployTab();
  if (!tab) return;
  tab.mode = document.getElementById("exec-mode").value;
  tab.target = document.getElementById("exec-target").value.trim();
  tab.extra = document.getElementById("exec-extra").value.trim();
  tab.logFilter = document.getElementById("log-filter-input").value;
}

function getDeployTabLabel(tab) {
  if (tab.target) {
    const base = tab.target.split("::")[0].split(/[\\/]/).pop();
    return `${tab.mode}: ${base}`;
  }
  return `Session #${tab.num}`;
}

function renderDeployTabs() {
  const bar = document.getElementById("deploy-tabs-bar");
  if (!bar) return;
  let runningCount = 0;
  const tabsHtml = deploySessions.map(tab => {
    const isRunning = Boolean(tab.stream);
    if (isRunning) runningCount++;
    const dotCls = isRunning
      ? "running"
      : (tab.statusKind === "error" ? "error" : (tab.statusLabel.startsWith("✓") ? "done" : ""));
    const activeCls = tab.id === activeDeployTabId ? "active" : "";
    const hasTarget = Boolean(tab.target && tab.target.trim());
    const baseName = hasTarget ? tab.target.trim().split(/[\\/]/).pop() : `Session #${tab.num}`;
    const modeTag = hasTarget ? `<span class="deploy-tab-mode">${escapeHtml(tab.mode)}</span>` : "";
    const closeBtn = deploySessions.length > 1
      ? `<span class="deploy-tab-close" title="Close tab" onclick="event.stopPropagation(); closeDeployTab('${tab.id}')">×</span>`
      : "";
    return `<div class="deploy-tab ${activeCls}" onclick="switchDeployTab('${tab.id}')" title="${escapeHtml(tab.target || getDeployTabLabel(tab))}">
      <span class="deploy-tab-dot ${dotCls}"></span>
      ${modeTag}
      <span class="deploy-tab-label">${escapeHtml(baseName)}</span>
      ${closeBtn}
    </div>`;
  }).join("");
  const totalLabel = `${deploySessions.length} ${deploySessions.length === 1 ? "session" : "sessions"}`;
  const runLabel = runningCount > 0 ? ` · <strong>${runningCount} running</strong>` : "";
  bar.innerHTML = `<div class="deploy-tabs-list">${tabsHtml}<button class="deploy-tab-add" onclick="addNewDeployTab()" title="Open a new parallel Deploy & Run tab">+ New</button></div><div class="deploy-tabs-meta">${totalLabel}${runLabel}</div>`;

  const badge = document.getElementById("badge-deploy");
  if (badge) {
    badge.textContent = runningCount > 0 ? `${runningCount} live` : String(deploySessions.length);
  }
}

function renderActiveDeployTab() {
  const tab = getActiveDeployTab();
  if (!tab) return;
  document.getElementById("exec-mode").value = tab.mode;
  document.getElementById("exec-target").value = tab.target;
  document.getElementById("exec-extra").value = tab.extra;
  document.getElementById("log-filter-input").value = tab.logFilter || "";
  updateCmdPreview();

  state.execStream = tab.stream;
  state.execAppId = tab.appId;
  state.execAppStopped = tab.appStopped;

  const isRunning = Boolean(tab.stream);
  document.getElementById("btn-run-exec").disabled = isRunning;
  document.getElementById("btn-stop-exec").disabled = !isRunning;
  setLiveStatus(tab.statusKind, tab.statusLabel);

  const term = document.getElementById("exec-terminal");
  term.dataset.raw = tab.rawText || "";
  if (!tab.rawText) {
    term.textContent = "Ready — pick a local Python file and click \"Run Command\" to stream live output.";
  } else {
    renderExecTerminal();
  }
  updateDetectedLinks(tab.rawText || "");
}

function switchDeployTab(tabId) {
  if (tabId === activeDeployTabId) return;
  saveActiveDeployFormToTab();
  activeDeployTabId = tabId;
  const pfBox = document.getElementById("preflight-box");
  if (pfBox) pfBox.style.display = "none";
  renderDeployTabs();
  renderActiveDeployTab();
}

function addNewDeployTab() {
  saveActiveDeployFormToTab();
  const tab = createDeployTab();
  activeDeployTabId = tab.id;
  const pfBox = document.getElementById("preflight-box");
  if (pfBox) pfBox.style.display = "none";
  renderDeployTabs();
  renderActiveDeployTab();
}

function closeDeployTab(tabId) {
  if (deploySessions.length <= 1) return;
  const idx = deploySessions.findIndex(t => t.id === tabId);
  if (idx === -1) return;
  const tab = deploySessions[idx];
  if (tab.stream) {
    tab.stream.close();
    tab.stream = null;
  }
  if (tab.timer) { clearInterval(tab.timer); tab.timer = null; }
  deploySessions.splice(idx, 1);
  if (activeDeployTabId === tabId) {
    activeDeployTabId = deploySessions[Math.max(0, idx - 1)].id;
  }
  renderDeployTabs();
  renderActiveDeployTab();
}

function initDeployTabs() {
  if (!deploySessions.length) {
    const first = createDeployTab();
    activeDeployTabId = first.id;
  }
  renderDeployTabs();
  renderActiveDeployTab();
}

function startTabTimer(tab) {
  if (tab.timer) clearInterval(tab.timer);
  tab.startedAt = Date.now();
  tab.statusKind = "running";
  tab.statusLabel = "● Running 00:00";
  if (tab.id === activeDeployTabId) setLiveStatus(tab.statusKind, tab.statusLabel);
  tab.timer = setInterval(() => {
    const s = Math.floor((Date.now() - tab.startedAt) / 1000);
    const mm = String(Math.floor(s / 60)).padStart(2, "0");
    const ss = String(s % 60).padStart(2, "0");
    tab.statusKind = "running";
    tab.statusLabel = `● Running ${mm}:${ss}`;
    if (tab.id === activeDeployTabId) setLiveStatus(tab.statusKind, tab.statusLabel);
  }, 500);
}

function stopTabTimer(tab) {
  if (tab.timer) { clearInterval(tab.timer); tab.timer = null; }
}

document.getElementById("btn-run-exec").addEventListener("click", () => {
  saveActiveDeployFormToTab();
  const tab = getActiveDeployTab();
  if (!tab) return;
  const { mode, target, extra } = tab;
  if (!target) return toast("Please select or enter a Python file path", "err");

  if (tab.stream) {
    tab.stream.close();
    tab.stream = null;
  }
  stopTabTimer(tab);

  const header = `$ modal ${mode} ${target} ${extra}\n----------------------------------------\n`;
  tab.buf.reset(header);
  tab.rawText = header;
  tab.appId = null;
  tab.appStopped = false;
  tab.statusKind = "";
  tab.statusLabel = "Starting...";

  if (tab.id === activeDeployTabId) {
    state.execAppId = null;
    state.execAppStopped = false;
    renderActiveDeployTab();
  }

  if (state.demoMode) {
    tab.buf.write(`✓ Initialized. View run at https://modal.com/apps/demo\n✓ Created objects.\n✓ Web endpoint => https://demo-app.modal.run\n`);
    tab.rawText = tab.buf.toText();
    tab.statusLabel = "✓ Finished (0)";
    if (tab.id === activeDeployTabId) renderActiveDeployTab();
    renderDeployTabs();
    toast(`modal ${mode} succeeded (Demo)`);
    return;
  }

  startTabTimer(tab);
  const params = new URLSearchParams({ mode, target, extra, env: state.env });
  const es = new EventSource("/api/stream/exec?" + params.toString());
  tab.stream = es;
  if (tab.id === activeDeployTabId) {
    state.execStream = es;
    document.getElementById("btn-run-exec").disabled = true;
    document.getElementById("btn-stop-exec").disabled = false;
  }
  renderDeployTabs();
  logCommand(`modal ${mode} ${target} ${extra}`.trim(), true, "", "manual");
  setTimeout(() => refreshLiveFast(true), 3000);

  es.onmessage = (ev) => {
    const ch = parseSseChunk(ev.data);
    tab.buf.write(ch);
    tab.rawText = tab.buf.toText();
    const apMatch = stripAnsiJs(tab.rawText).match(/\b(ap-[A-Za-z0-9]+)\b/);
    if (apMatch && apMatch[1] !== tab.appId) {
      tab.appId = apMatch[1];
      tab.appStopped = false;
    }
    if (tab.id === activeDeployTabId) {
      state.execAppId = tab.appId;
      state.execAppStopped = tab.appStopped;
      const term = document.getElementById("exec-terminal");
      term.dataset.raw = tab.rawText;
      renderExecTerminal();
      if (ch.includes("http") || ch.includes("modal.run") || ch.includes("modal.com") || ch.includes("ap-")) {
        updateDetectedLinks(tab.rawText);
      }
    }
  };
  es.addEventListener("done", (ev) => {
    stopTabTimer(tab);
    const isOk = String(ev.data || "").includes("exit code 0");
    tab.statusKind = isOk ? "" : "error";
    tab.statusLabel = isOk ? "✓ Finished (0)" : `✗ ${ev.data}`;
    tab.buf.write(`\n--- Finished (${ev.data}) ---\n`);
    tab.rawText = tab.buf.toText();
    es.close();
    tab.stream = null;
    if (tab.id === activeDeployTabId) renderActiveDeployTab();
    renderDeployTabs();
    refreshLiveFast(true);
  });
  es.onerror = () => {
    stopTabTimer(tab);
    es.close();
    tab.stream = null;
    if (tab.statusKind === "running") {
      tab.statusKind = "error";
      tab.statusLabel = "Disconnected";
    }
    if (tab.id === activeDeployTabId) renderActiveDeployTab();
    renderDeployTabs();
  };
});

document.getElementById("btn-stop-exec").addEventListener("click", async () => {
  const tab = getActiveDeployTab();
  if (!tab) return;
  if (tab.stream) {
    tab.stream.close();
    tab.stream = null;
    stopTabTimer(tab);
    tab.buf.write("\n[Stream stopped by user]\n");
    tab.rawText = tab.buf.toText();
  }
  const appId = tab.appId;
  if (appId && !tab.appStopped && !state.demoMode) {
    tab.statusKind = "running";
    tab.statusLabel = "Stopping app on Modal...";
    tab.buf.write(`[Stopping app ${appId} on modal.com...]\n`);
    tab.rawText = tab.buf.toText();
    if (tab.id === activeDeployTabId) renderActiveDeployTab();
    renderDeployTabs();

    const res = await api("/api/app/stop", {
      method: "POST",
      body: JSON.stringify({ app_id: appId, env: state.env }),
    });
    const alreadyStopped = !res.ok && /already stopped/i.test(String(res.error || res.stderr || res.stdout || ""));
    if (res.ok || alreadyStopped) {
      tab.appStopped = true;
      tab.statusKind = "";
      tab.statusLabel = "⏹️ App Stopped";
      tab.buf.write(`[App ${appId} stopped on modal.com]\n`);
      tab.rawText = tab.buf.toText();
      toast(`Stopped app ${appId} on Modal`);
    } else {
      tab.statusKind = "error";
      tab.statusLabel = "Stream Stopped (App still running)";
      tab.buf.write(`[Warning: Could not stop ${appId}: ${res.error || "unknown error"}]\n`);
      tab.rawText = tab.buf.toText();
      toast("Stream stopped, but remote app stop failed: " + (res.error || ""), "err");
    }
    if (tab.id === activeDeployTabId) renderActiveDeployTab();
    renderDeployTabs();
    refreshLiveFast(true);
    setTimeout(() => refreshLiveFast(true), 2000);
  } else {
    tab.statusKind = "";
    tab.statusLabel = "Stopped";
    if (tab.id === activeDeployTabId) renderActiveDeployTab();
    renderDeployTabs();
  }
});

// =========================================================================
// Usage & Billing + GPU Cost Estimator
// =========================================================================
function updateGpuCostCalc() {
  const ratePerSec = parseFloat(document.getElementById("calc-gpu")?.value || "0");
  const count = Math.max(1, parseInt(document.getElementById("calc-count")?.value || "1", 10) || 1);
  const mins = Math.max(1, parseFloat(document.getElementById("calc-mins")?.value || "60") || 60);
  const totalUsd = ratePerSec * count * mins * 60;
  const perHr = ratePerSec * count * 3600;
  const totalEl = document.getElementById("calc-total-usd");
  const rateEl = document.getElementById("calc-rate-note");
  if (totalEl) totalEl.textContent = "$" + totalUsd.toFixed(totalUsd < 0.1 ? 4 : 2);
  if (rateEl) rateEl.textContent = `$${perHr.toFixed(2)}/hr (${count}x GPU)`;
}

let monthlySpendCache = null;

function getBillingBudget() {
  const saved = parseFloat(localStorage.getItem("modal_studio_monthly_budget") || "30");
  return Number.isFinite(saved) && saved > 0 ? saved : 30;
}

function updateGlobalBillingIndicators(spentUsd, available = true) {
  const budget = getBillingBudget();
  const card = document.getElementById("sidebar-credit-card");
  const navBadge = document.getElementById("badge-billing");
  const remEl = document.getElementById("billing-kpi-remaining");
  const remNote = document.getElementById("billing-kpi-rem-note");
  const sumEl = document.getElementById("billing-credit-summary");
  const fillEl = document.getElementById("billing-credit-fill");

  const cardPct = document.getElementById("sidebar-credit-pct");
  const cardLeft = document.getElementById("sidebar-credit-left");
  const cardUsed = document.getElementById("sidebar-credit-used");
  const cardFill = document.getElementById("sidebar-credit-fill");

  if (!available || spentUsd === null || spentUsd === undefined) {
    if (card) card.className = "sidebar-credit-card";
    if (cardPct) cardPct.textContent = "—";
    if (cardLeft) cardLeft.innerHTML = "Billing";
    if (cardUsed) cardUsed.textContent = "Open report";
    if (cardFill) cardFill.style.width = "0%";
    if (navBadge) navBadge.textContent = "—";
    if (remEl) remEl.textContent = "—";
    if (sumEl) sumEl.textContent = "CLI billing data unavailable";
    if (fillEl) fillEl.style.width = "0%";
    return;
  }

  const spent = Math.max(0, Number(spentUsd) || 0);
  const remaining = Math.max(0, budget - spent);
  const pct = Math.min(100, (spent / budget) * 100);
  const level = pct >= 90 ? "danger" : (pct >= 70 ? "warn" : "");

  if (card) {
    card.className = "sidebar-credit-card" + (level ? " " + level : "");
    card.title = `Used $${spent.toFixed(2)} of $${budget.toFixed(2)} (${pct.toFixed(1)}%) — $${remaining.toFixed(2)} remaining`;
  }
  if (cardPct) cardPct.textContent = `${pct.toFixed(1)}%`;
  if (cardLeft) cardLeft.innerHTML = `$${remaining.toFixed(2)}<small>left</small>`;
  if (cardUsed) cardUsed.textContent = `$${spent.toFixed(2)} / $${budget.toFixed(0)}`;
  if (cardFill) cardFill.style.width = `${Math.max(pct > 0 ? 3 : 0, pct).toFixed(1)}%`;
  if (navBadge) {
    navBadge.textContent = `$${spent.toFixed(2)}`;
  }
  if (remEl) {
    remEl.textContent = `$${remaining.toFixed(2)}`;
    remEl.style.color = level === "danger" ? "var(--danger)" : (level === "warn" ? "#fbbf24" : "var(--accent)");
  }
  if (remNote) {
    remNote.textContent = `${pct.toFixed(1)}% used of $${budget.toFixed(2)} allowance`;
  }
  if (sumEl) {
    sumEl.textContent = `$${spent.toFixed(2)} used · $${remaining.toFixed(2)} remaining (${pct.toFixed(1)}% of $${budget.toFixed(2)})`;
  }
  if (fillEl) {
    fillEl.className = "billing-credit-fill" + (level ? " " + level : "");
    fillEl.style.width = `${Math.max(pct > 0 ? 1.5 : 0, pct).toFixed(1)}%`;
  }
}

async function refreshGlobalBillingSummary() {
  if (state.demoMode) {
    monthlySpendCache = 12.48;
    updateGlobalBillingIndicators(12.48, true);
    return;
  }
  try {
    const res = await fetch(`/api/billing/report?range=month&env=${encodeURIComponent(state.env)}`);
    const data = await res.json();
    if (data && data.available) {
      monthlySpendCache = Number(data.total_cost || 0);
      updateGlobalBillingIndicators(monthlySpendCache, true);
    } else {
      updateGlobalBillingIndicators(null, false);
    }
  } catch (_) {}
}

async function loadBillingReport() {
  const budgetInput = document.getElementById("billing-budget-input");
  if (budgetInput) budgetInput.value = String(getBillingBudget());

  const rng = document.getElementById("billing-range-select")?.value || "month";
  const body = document.getElementById("billing-report-body");
  const totalEl = document.getElementById("billing-kpi-total");
  const noteEl = document.getElementById("billing-kpi-note");
  const periodEl = document.getElementById("billing-period-label");
  const contEl = document.getElementById("billing-kpi-containers");
  const resEl = document.getElementById("billing-kpi-resources");

  if (contEl) contEl.textContent = String(state.containers.length || 0);
  const deployedApps = state.apps.filter(a => String(getField(a, ["state"], "")).toLowerCase() === "deployed").length;
  if (resEl) resEl.textContent = `${deployedApps} / ${state.volumes.length || 0}`;

  if (state.demoMode) {
    if (periodEl) periodEl.textContent = rng;
    if (totalEl) totalEl.textContent = "$12.48";
    if (noteEl) noteEl.textContent = "Sample Demo Mode billing report";
    monthlySpendCache = 12.48;
    updateGlobalBillingIndicators(12.48, true);
    if (body) {
      body.innerHTML = `<div class="billing-bar-row"><span class="mono" style="width:180px;">sdxl-image-api</span><div class="billing-bar-track"><div class="billing-bar-fill" style="width:68%;"></div></div><span class="mono" style="width:120px; text-align:right;">$8.50 (68%)</span></div>
        <div class="billing-bar-row"><span class="mono" style="width:180px;">llm-batch-eval</span><div class="billing-bar-track"><div class="billing-bar-fill" style="width:24%;"></div></div><span class="mono" style="width:120px; text-align:right;">$2.98 (24%)</span></div>
        <div class="billing-bar-row"><span class="mono" style="width:180px;">whisper-transcriber</span><div class="billing-bar-track"><div class="billing-bar-fill" style="width:8%;"></div></div><span class="mono" style="width:120px; text-align:right;">$1.00 (8%)</span></div>`;
    }
    return;
  }

  if (body) body.innerHTML = `<div class="empty-state">Fetching billing report from Modal...</div>`;
  const data = await api(`/api/billing/report?range=${encodeURIComponent(rng)}&env=${encodeURIComponent(state.env)}`);
  if (periodEl) periodEl.textContent = data.period || rng;

  if (data.available) {
    const totalCost = Number(data.total_cost || 0);
    if (totalEl) totalEl.textContent = "$" + totalCost.toFixed(2);
    if (noteEl) noteEl.textContent = `${(data.items || []).length} billing record(s) from Modal CLI`;
    if (rng === "month") {
      monthlySpendCache = totalCost;
      updateGlobalBillingIndicators(totalCost, true);
    } else if (monthlySpendCache !== null) {
      updateGlobalBillingIndicators(monthlySpendCache, true);
    } else {
      refreshGlobalBillingSummary();
    }

    const items = data.items || [];
    if (!items.length) {
      body.innerHTML = `<div class="empty-state">No billable usage recorded for "${escapeHtml(data.period || rng)}".</div>`;
      return;
    }
    const byApp = new Map();
    for (const it of items) {
      const label = getField(it, ["app_name", "description", "object_id", "interval_start"], "Workspace");
      const costVal = parseFloat(String(getField(it, ["cost", "total_cost", "usd", "amount"], "0")).replace(/[^0-9.\-]/g, "")) || 0;
      byApp.set(label, (byApp.get(label) || 0) + costVal);
    }
    const sorted = Array.from(byApp.entries()).sort((a, b) => b[1] - a[1]);
    const grandTotal = Math.max(0.00001, sorted.reduce((acc, x) => acc + x[1], 0));
    const maxCost = Math.max(0.00001, ...sorted.map(x => x[1]));
    const barsHtml = sorted.slice(0, 12).map(([label, cost]) => {
      const barPct = Math.max(2, (cost / maxCost) * 100);
      const sharePct = (cost / grandTotal) * 100;
      return `<div class="billing-bar-row">
        <span class="mono" style="width:200px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;" title="${escapeHtml(label)}">${escapeHtml(label)}</span>
        <div class="billing-bar-track"><div class="billing-bar-fill" style="width:${barPct.toFixed(1)}%;"></div></div>
        <span class="mono" style="width:130px; text-align:right;">$${cost.toFixed(4)} <span style="color:var(--text-muted);">(${sharePct.toFixed(0)}%)</span></span>
      </div>`;
    }).join("");
    body.innerHTML = barsHtml;
  } else {
    if (totalEl) totalEl.textContent = "Web Only";
    if (noteEl) noteEl.textContent = data.cli_version ? `CLI: ${data.cli_version}` : "Billing CLI unavailable";
    updateGlobalBillingIndicators(null, false);
    body.innerHTML = `<div class="billing-notice">
      <div style="font-weight:600; color:var(--text-primary); margin-bottom:6px;">ℹ️ CLI Billing Report is not available on this CLI version or plan</div>
      <div style="color:var(--text-secondary); margin-bottom:10px;">
        <code>modal billing report</code> requires <b>Modal CLI &gt;= 1.5.5</b> (your current CLI: <span class="mono">${escapeHtml(data.cli_version || "unknown")}</span>) and a Team/Enterprise workspace plan.
      </div>
      <div class="mono" style="font-size:11.5px; color:var(--text-muted); background:var(--bg-surface); padding:8px 10px; border-radius:6px; margin-bottom:12px;">${escapeHtml(data.reason || "")}</div>
      <div class="actions-row">
        <a class="btn btn-primary btn-sm" href="https://modal.com/settings/billing" target="_blank" rel="noopener noreferrer">📊 Open Modal Billing Dashboard ↗</a>
        <button class="btn btn-sm" onclick="copyText('pip install -U modal', 'Copied upgrade command')">📋 Copy: pip install -U modal</button>
      </div>
    </div>`;
  }
}

document.getElementById("billing-budget-input")?.addEventListener("change", (e) => {
  const v = Math.max(1, parseFloat(e.target.value) || 30);
  e.target.value = String(v);
  localStorage.setItem("modal_studio_monthly_budget", String(v));
  if (monthlySpendCache !== null) updateGlobalBillingIndicators(monthlySpendCache, true);
});
document.getElementById("billing-range-select")?.addEventListener("change", loadBillingReport);
["calc-gpu", "calc-count", "calc-mins"].forEach(id => {
  document.getElementById(id)?.addEventListener("input", updateGpuCostCalc);
  document.getElementById(id)?.addEventListener("change", updateGpuCostCalc);
});
document.getElementById("log-filter-input").addEventListener("input", renderExecTerminal);
document.getElementById("vol-search-input").addEventListener("input", renderVolumesSidebar);
document.getElementById("vol-file-filter").addEventListener("input", renderVolumeEntries);

// Custom CLI Runner (Streaming + Snippets + Up/Down History)
const DEFAULT_CLI_SNIPPETS = [
  "app list",
  "container list",
  "billing report",
  "environment list",
  "profile list",
  "volume list",
  "dict list",
  "queue list",
  "token info",
];
let cliStream = null;
let cliCmdHistory = [];
let cliHistCursor = -1;
let savedCliSnippets = [];
try {
  savedCliSnippets = JSON.parse(localStorage.getItem("modal_studio_cli_snippets") || "[]");
  if (!Array.isArray(savedCliSnippets)) savedCliSnippets = [];
} catch (_) { savedCliSnippets = []; }

function setCliStatus(kind, label) {
  const pill = document.getElementById("runner-status-pill");
  if (!pill) return;
  pill.className = "live-status-pill" + (kind ? " " + kind : "");
  pill.textContent = label;
}

function renderCliSnippets() {
  const bar = document.getElementById("cli-snippets-bar");
  if (!bar) return;
  const builtIn = DEFAULT_CLI_SNIPPETS.map(cmd => {
    const enc = encodeURIComponent(cmd);
    return `<button class="cli-snippet-chip" onclick="rerunCliCommand(decodeURIComponent('${enc}'))" title="Run: modal ${escapeHtml(cmd)}">⚡ ${escapeHtml(cmd)}</button>`;
  });
  const custom = savedCliSnippets.map((cmd, i) => {
    const enc = encodeURIComponent(cmd);
    return `<span class="cli-snippet-chip saved" title="Run saved: modal ${escapeHtml(cmd)}">
      <span onclick="rerunCliCommand(decodeURIComponent('${enc}'))">⭐ ${escapeHtml(cmd)}</span>
      <span class="cli-snippet-del" title="Remove snippet" onclick="deleteCliSnippet(${i})">×</span>
    </span>`;
  });
  bar.innerHTML = builtIn.concat(custom).join("");
}

function saveCliSnippet() {
  const raw = stripModalPrefix(document.getElementById("custom-cli-input").value);
  if (!raw) return toast("Type a command first to save it", "err");
  if (!savedCliSnippets.includes(raw)) {
    savedCliSnippets.unshift(raw);
    if (savedCliSnippets.length > 20) savedCliSnippets.pop();
    localStorage.setItem("modal_studio_cli_snippets", JSON.stringify(savedCliSnippets));
    renderCliSnippets();
    toast(`Saved snippet: ${raw}`);
  } else {
    toast("Snippet already saved");
  }
}

function deleteCliSnippet(idx) {
  savedCliSnippets.splice(idx, 1);
  localStorage.setItem("modal_studio_cli_snippets", JSON.stringify(savedCliSnippets));
  renderCliSnippets();
}

function copyCliOutput() {
  const out = document.getElementById("custom-cli-output");
  const txt = stripAnsiJs(out.dataset.raw || out.textContent || "");
  navigator.clipboard?.writeText(txt);
  toast("Copied CLI Output to clipboard");
}

function clearCliOutput() {
  const out = document.getElementById("custom-cli-output");
  getTerminalBuffer(out).reset("");
  out.dataset.raw = "";
  out.textContent = "Run any Modal CLI subcommand here without leaving the dashboard.";
  setCliStatus("", "Idle");
}

function toggleExpandCliOutput() {
  const out = document.getElementById("custom-cli-output");
  const btn = document.getElementById("btn-expand-cli");
  const isExp = out.classList.toggle("expanded");
  if (btn) btn.textContent = isExp ? "⤡" : "⤢";
}

function stopCustomCli() {
  if (!cliStream) return;
  cliStream.close();
  cliStream = null;
  document.getElementById("btn-run-custom-cli").disabled = false;
  document.getElementById("btn-stop-custom-cli").disabled = true;
  setCliStatus("", "Stopped");
  appendTerminalText(document.getElementById("custom-cli-output"), "\n[Command stopped by user]\n");
}

function runCustomCli() {
  const input = document.getElementById("custom-cli-input");
  const raw = stripModalPrefix(input.value);
  if (!raw) return;
  input.value = raw;

  // Record in local Up/Down history
  if (cliCmdHistory[0] !== raw) {
    cliCmdHistory.unshift(raw);
    if (cliCmdHistory.length > 50) cliCmdHistory.pop();
  }
  cliHistCursor = -1;

  const out = document.getElementById("custom-cli-output");
  if (cliStream) {
    cliStream.close();
    cliStream = null;
  }

  const header = `$ modal ${raw}\n----------------------------------------\n`;
  getTerminalBuffer(out).reset(header);
  setTerminalText(out, header);

  if (state.demoMode) {
    writeStreamChunk(out, "(Demo Mode — switch off Demo Mode to run live CLI commands)\n");
    logCommand(`modal ${raw}`, true, "", "manual");
    return;
  }

  document.getElementById("btn-run-custom-cli").disabled = true;
  document.getElementById("btn-stop-custom-cli").disabled = false;
  setCliStatus("running", "Running...");

  const params = new URLSearchParams({ args: raw, env: state.env });
  const es = new EventSource("/api/stream/cli?" + params.toString());
  cliStream = es;

  es.onmessage = (ev) => {
    const ch = parseSseChunk(ev.data);
    writeStreamChunk(out, ch);
  };
  es.addEventListener("done", (ev) => {
    const isOk = String(ev.data || "").includes("exit code 0");
    setCliStatus(isOk ? "" : "error", isOk ? "✓ Done (0)" : `✗ ${ev.data}`);
    appendTerminalText(out, `\n--- Finished (${ev.data}) ---\n`);
    document.getElementById("btn-run-custom-cli").disabled = false;
    document.getElementById("btn-stop-custom-cli").disabled = true;
    es.close();
    cliStream = null;
    logCommand(`modal ${raw}`, isOk, isOk ? "" : String(ev.data || "failed"), "manual");
  });
  es.onerror = () => {
    setCliStatus("error", "Disconnected");
    document.getElementById("btn-run-custom-cli").disabled = false;
    document.getElementById("btn-stop-custom-cli").disabled = true;
    es.close();
    cliStream = null;
  };
}

document.getElementById("btn-run-custom-cli").addEventListener("click", runCustomCli);
document.getElementById("btn-stop-custom-cli").addEventListener("click", stopCustomCli);
document.getElementById("btn-save-cli-snippet").addEventListener("click", saveCliSnippet);
document.getElementById("history-filter-input").addEventListener("input", (e) => {
  histFilterState.query = e.target.value.trim();
  renderHistory();
});
document.getElementById("custom-cli-input").addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    runCustomCli();
  } else if (e.key === "ArrowUp") {
    if (!cliCmdHistory.length) return;
    e.preventDefault();
    cliHistCursor = Math.min(cliCmdHistory.length - 1, cliHistCursor + 1);
    e.target.value = cliCmdHistory[cliHistCursor];
  } else if (e.key === "ArrowDown") {
    if (!cliCmdHistory.length) return;
    e.preventDefault();
    cliHistCursor = Math.max(-1, cliHistCursor - 1);
    e.target.value = cliHistCursor === -1 ? "" : cliCmdHistory[cliHistCursor];
  }
});

function copyLiveOutput() {
  const txt = stripAnsiJs(document.getElementById("exec-terminal").dataset.raw || document.getElementById("exec-terminal").textContent || "");
  navigator.clipboard?.writeText(txt);
  toast("Copied Live Output to clipboard");
}

async function exportDiagnosticLog(saveToDiskOnly = false) {
  const liveOutput = stripAnsiJs(document.getElementById("exec-terminal")?.dataset.raw || document.getElementById("exec-terminal")?.textContent || "");
  const res = await api("/api/logs/save", {
    method: "POST",
    body: JSON.stringify({ live_output: liveOutput, history: state.history }),
  });
  if (!res.ok) {
    toast(res.error || "Failed to export log", "err");
    return;
  }
  if (saveToDiskOnly) {
    toast("Saved log to: " + res.file_path);
    return;
  }
  const blob = new Blob([res.report || ""], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = res.filename || "modal_studio_diagnostic.log";
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  toast("Exported & saved log to: " + res.file_path);
}

function openContainerLogs(cid) {
  openModal(
    `📜 Container Logs — ${cid}`,
    `<div class="terminal" id="modal-logs-box" style="min-height:280px;">Connecting to container logs for ${escapeHtml(cid)}...\n</div>`,
    `<button class="btn btn-danger" onclick="closeModal()">⏹️ Close &amp; Stop Stream</button>`
  );
  const box = document.getElementById("modal-logs-box");
  if (state.demoMode) {
    setTerminalText(box, `[16:30:01] Container ${cid} ready\n[16:30:03] Waiting for requests...\n`);
    return;
  }
  const params = new URLSearchParams({ cid, env: state.env });
  const es = new EventSource("/api/stream/container-logs?" + params.toString());
  state.activeStream = es;
  getTerminalBuffer(box).reset("");
  setTerminalText(box, "");
  es.onmessage = (ev) => writeStreamChunk(box, parseSseChunk(ev.data));
  es.addEventListener("done", () => {
    writeStreamChunk(box, "\n--- Log stream ended ---\n");
    es.close();
  });
  es.onerror = () => {
    writeStreamChunk(box, "\n[Log stream disconnected]\n");
    es.close();
  };
}

async function runHealthCheckModal() {
  openModal("🩺 Workspace Health Check", `<div class="empty-state">Running diagnostics...</div>`);
  if (state.demoMode) {
    document.getElementById("modal-body").innerHTML = `
      <div style="display:flex; flex-direction:column; gap:10px;">
        <div class="status-pill"><span class="dot ok"></span><div><b>Modal CLI Binary</b><div class="mono" style="color:var(--text-secondary);">modal (Demo)</div></div></div>
        <div class="status-pill"><span class="dot ok"></span><div><b>Authentication Token</b><div class="mono" style="color:var(--text-secondary);">Active token verified</div></div></div>
        <div class="status-pill"><span class="dot warn"></span><div><b>Running Containers (Billing Check)</b><div class="mono" style="color:var(--text-secondary);">2 container(s) currently active</div></div></div>
      </div>`;
    return;
  }
  const q = state.env ? `?env=${encodeURIComponent(state.env)}` : "";
  const res = await api("/api/health" + q);
  if (!res.ok) {
    document.getElementById("modal-body").innerHTML = `<div class="empty-state">${escapeHtml(res.error || "Health check failed")}</div>`;
    return;
  }
  document.getElementById("modal-body").innerHTML = `<div style="display:flex; flex-direction:column; gap:10px;">` +
    (res.checks || []).map(c => {
      const dotCls = !c.ok ? "err" : (c.warn ? "warn" : "ok");
      return `<div class="status-pill">
        <span class="dot ${dotCls}"></span>
        <div style="min-width:0;">
          <div style="font-weight:600;">${escapeHtml(c.name)}</div>
          <div class="mono" style="color:var(--text-secondary); word-break:break-word;">${escapeHtml(c.detail)}</div>
        </div>
      </div>`;
    }).join("") + `</div>`;
}

async function runPreflightCheck() {
  const target = document.getElementById("exec-target").value.trim();
  const box = document.getElementById("preflight-box");
  if (!target) return toast("Select a Python file first", "err");
  box.style.display = "block";
  box.innerHTML = "🔍 Checking file syntax &amp; Modal resources...";
  const res = await api("/api/preflight", {
    method: "POST",
    body: JSON.stringify({ target, env: state.env }),
  });
  if (!res.ok) {
    box.innerHTML = `<span style="color:var(--danger);">⚠️ ${escapeHtml(res.error)}</span>`;
    return;
  }
  const synBadge = res.syntax_ok
    ? `<span class="badge badge-green">✓ Syntax OK</span>`
    : `<span class="badge badge-red">✗ Syntax Error: ${escapeHtml(res.syntax_error)}</span>`;
  const gpuHtml = res.gpus.length ? `<span class="badge badge-blue">GPU: ${escapeHtml(res.gpus.join(", "))}</span>` : "";
  const secWarn = res.missing_secrets.length
    ? `<div style="color:var(--danger); margin-top:6px;">⚠️ Missing Secrets in this env: <span class="mono">${escapeHtml(res.missing_secrets.join(", "))}</span></div>`
    : (res.secrets_used.length ? `<div style="color:var(--accent); margin-top:6px;">✓ All Secrets found: <span class="mono">${escapeHtml(res.secrets_used.join(", "))}</span></div>` : "");
  const volWarn = res.missing_volumes.length
    ? `<div style="color:var(--danger); margin-top:4px;">⚠️ Missing Volumes in this env: <span class="mono">${escapeHtml(res.missing_volumes.join(", "))}</span></div>`
    : (res.volumes_used.length ? `<div style="color:var(--accent); margin-top:4px;">✓ All Volumes found: <span class="mono">${escapeHtml(res.volumes_used.join(", "))}</span></div>` : "");
  box.innerHTML = `<div class="actions-row">${synBadge} ${gpuHtml} <span class="mono" style="color:var(--text-muted);">${formatBytes(res.size_bytes)}</span></div>${secWarn}${volWarn}`;
}

document.getElementById("btn-health-check").addEventListener("click", runHealthCheckModal);
document.getElementById("btn-preflight").addEventListener("click", runPreflightCheck);
document.getElementById("btn-export-log").addEventListener("click", () => exportDiagnosticLog(false));


function initDeployDragDrop() {
  const zone = document.getElementById("deploy-dropzone");
  if (!zone) return;

  let dragDepth = 0;
  const hasFiles = (e) => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes("Files");

  window.addEventListener("dragover", (e) => {
    if (document.getElementById("view-deploy")?.classList.contains("active") && hasFiles(e)) {
      e.preventDefault();
    }
  });
  window.addEventListener("drop", (e) => {
    if (document.getElementById("view-deploy")?.classList.contains("active") && hasFiles(e)) {
      e.preventDefault();
    }
  });

  zone.addEventListener("dragenter", (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth++;
    zone.classList.add("drag-over");
  });

  zone.addEventListener("dragover", (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  });

  zone.addEventListener("dragleave", (e) => {
    if (!hasFiles(e)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) zone.classList.remove("drag-over");
  });

  zone.addEventListener("drop", async (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepth = 0;
    zone.classList.remove("drag-over");

    const dropped = Array.from(e.dataTransfer.files || []);
    const pyFile = dropped.find((f) => f.name.toLowerCase().endsWith(".py"));
    if (!pyFile) {
      toast("Please drop a Python (.py) file", "err");
      return;
    }

    try {
      const content = await pyFile.text();
      const hintDirs = [];
      const curTarget = document.getElementById("exec-target").value.trim().split("::")[0];
      if (curTarget) hintDirs.push(curTarget);
      if (Array.isArray(state.presets)) {
        for (const p of state.presets) {
          if (p.target) hintDirs.push(String(p.target).split("::")[0]);
        }
      }
      const res = await api("/api/deploy/drop-file", {
        method: "POST",
        body: JSON.stringify({
          filename: pyFile.name,
          content,
          hint_dirs: hintDirs,
        }),
      });
      if (!res.ok) {
        toast(res.error || "Could not load dropped file", "err");
        return;
      }
      document.getElementById("exec-target").value = res.path;
      updateCmdPreview();
      const pfBox = document.getElementById("preflight-box");
      if (pfBox) pfBox.style.display = "none";
      if (res.resolved) {
        toast(`Loaded ${res.path}`);
      } else {
        toast(`Loaded staged ${pyFile.name} (use Browse if it needs local relative imports)`);
      }
    } catch (err) {
      toast("Drop failed: " + err.message, "err");
    }
  });
}

// Boot
initVolumeDragDrop();
initDeployDragDrop();
initDeployTabs();
renderCliSnippets();
updateGpuCostCalc();
updateCmdPreview();
refreshGlobalBillingSummary();
setInterval(refreshGlobalBillingSummary, 60000);
refreshAll();
applyLivePolling(parseInt(document.getElementById("autorefresh-select").value, 10) || 5, false);

// ---- In-App Modal.com Authentication ----
let authLoginStream = null;

function stopAuthLoginStream() {
  if (authLoginStream) {
    authLoginStream.close();
    authLoginStream = null;
  }
}

function switchAuthTab(mode) {
  const bTab = document.getElementById("auth-tab-browser");
  const tTab = document.getElementById("auth-tab-token");
  const bPane = document.getElementById("auth-pane-browser");
  const tPane = document.getElementById("auth-pane-token");
  if (!bTab || !tTab || !bPane || !tPane) return;
  const isBrowser = mode === "browser";
  bTab.classList.toggle("active", isBrowser);
  tTab.classList.toggle("active", !isBrowser);
  bPane.style.display = isBrowser ? "block" : "none";
  tPane.style.display = isBrowser ? "none" : "block";
}

function openAuthModal() {
  stopAuthLoginStream();
  openModal(
    "🔐 Sign in to Modal.com",
    `<div class="auth-tabs">
       <button type="button" class="auth-tab-btn active" id="auth-tab-browser" onclick="switchAuthTab('browser')">🌐 Browser Login</button>
       <button type="button" class="auth-tab-btn" id="auth-tab-token" onclick="switchAuthTab('token')">🔑 Token ID &amp; Secret</button>
     </div>

     <div id="auth-pane-browser">
       <p style="font-size:12.5px; color:var(--text-secondary); margin:0 0 12px; line-height:1.5;">
         Start an official Modal browser login flow. Once you approve in your browser, Modal Studio saves your token automatically and refreshes your workspace.
       </p>
       <div class="form-group">
         <label>Profile Name <span class="label-hint">(optional, leave blank for default)</span></label>
         <input type="text" id="auth-browser-profile" placeholder="default" />
       </div>
       <div class="actions-row" style="margin-top:10px;">
         <button type="button" class="btn btn-primary" id="btn-start-browser-login" onclick="startBrowserLoginFlow()">🌐 Start Browser Login</button>
         <button type="button" class="btn btn-danger" id="btn-cancel-browser-login" onclick="cancelBrowserLoginFlow()" style="display:none;">Cancel</button>
       </div>
       <div class="auth-url-box" id="auth-url-box">
         <div style="font-size:12px; color:var(--text-secondary); margin-bottom:8px;">Click below to approve this device on Modal:</div>
         <a id="auth-approve-link" href="#" target="_blank" rel="noopener noreferrer" class="btn btn-primary" style="display:inline-flex;">🌐 Open Modal Approval Page ↗</a>
       </div>
       <div class="terminal" id="auth-login-log" style="margin-top:12px; min-height:100px; max-height:180px; display:none;"></div>
     </div>

     <div id="auth-pane-token" style="display:none;">
       <p style="font-size:12.5px; color:var(--text-secondary); margin:0 0 12px; line-height:1.5;">
         Paste a Modal Token ID and Secret from <a href="https://modal.com/settings/tokens" target="_blank" rel="noopener noreferrer" style="color:var(--accent);">modal.com/settings/tokens ↗</a>.
       </p>
       <div class="form-group">
         <label>Token ID</label>
         <input type="text" id="auth-token-id" placeholder="ak-xxxxxxxxxxxxxxxxxxxxxxxx" autocomplete="off" />
       </div>
       <div class="form-group">
         <label>Token Secret</label>
         <input type="password" id="auth-token-secret" placeholder="as-xxxxxxxxxxxxxxxxxxxxxxxx" autocomplete="off" />
       </div>
       <div class="form-group">
         <label>Profile Name <span class="label-hint">(optional)</span></label>
         <input type="text" id="auth-token-profile" placeholder="default" />
       </div>
       <div class="actions-row" style="margin-top:12px;">
         <button type="button" class="btn btn-primary" id="btn-save-token-login" onclick="submitTokenLogin()">🔑 Save Token &amp; Sign In</button>
       </div>
     </div>`,
    `<button class="btn" onclick="stopAuthLoginStream(); closeModal();">Close</button>`
  );
}

function startBrowserLoginFlow() {
  stopAuthLoginStream();
  const profile = (document.getElementById("auth-browser-profile")?.value || "").trim();
  const startBtn = document.getElementById("btn-start-browser-login");
  const cancelBtn = document.getElementById("btn-cancel-browser-login");
  const logEl = document.getElementById("auth-login-log");
  const urlBox = document.getElementById("auth-url-box");
  const linkEl = document.getElementById("auth-approve-link");

  if (startBtn) startBtn.disabled = true;
  if (cancelBtn) cancelBtn.style.display = "inline-flex";
  if (urlBox) urlBox.style.display = "none";
  if (logEl) {
    logEl.style.display = "block";
    logEl.textContent = "Starting modal token new...\n";
  }

  let acc = "";
  let openedUrl = false;
  const qs = profile ? `?profile=${encodeURIComponent(profile)}` : "";
  authLoginStream = new EventSource("/api/stream/auth-login" + qs);

  authLoginStream.onmessage = (ev) => {
    const chunk = parseSseChunk(ev.data);
    acc += chunk;
    if (logEl) {
      logEl.textContent = acc;
      logEl.scrollTop = logEl.scrollHeight;
    }
    const m = acc.match(/https:\/\/modal\.com\/[^\s"'<>\)]+/);
    if (m && urlBox && linkEl) {
      linkEl.href = m[0];
      urlBox.style.display = "block";
      const isLocalHost = ["127.0.0.1", "localhost", "::1"].includes(window.location.hostname);
      if (!openedUrl && !isLocalHost) {
        openedUrl = true;
        window.open(m[0], "_blank", "noopener,noreferrer");
      }
    }
  };

  authLoginStream.addEventListener("done", async (ev) => {
    stopAuthLoginStream();
    if (startBtn) startBtn.disabled = false;
    if (cancelBtn) cancelBtn.style.display = "none";
    const ok = String(ev.data || "").includes("exit code 0");
    if (ok) {
      toast("Signed in to Modal successfully!", "ok");
      closeModal();
      state.demoMode = false;
      await refreshAll();
    } else {
      toast("Browser login did not complete. Check the log.", "err");
    }
  });

  authLoginStream.onerror = () => {
    stopAuthLoginStream();
    if (startBtn) startBtn.disabled = false;
    if (cancelBtn) cancelBtn.style.display = "none";
  };
}

function cancelBrowserLoginFlow() {
  stopAuthLoginStream();
  const startBtn = document.getElementById("btn-start-browser-login");
  const cancelBtn = document.getElementById("btn-cancel-browser-login");
  if (startBtn) startBtn.disabled = false;
  if (cancelBtn) cancelBtn.style.display = "none";
  toast("Login flow cancelled", "ok");
}

async function submitTokenLogin() {
  const tokenId = (document.getElementById("auth-token-id")?.value || "").trim();
  const tokenSecret = (document.getElementById("auth-token-secret")?.value || "").trim();
  const profile = (document.getElementById("auth-token-profile")?.value || "").trim();
  const btn = document.getElementById("btn-save-token-login");
  if (!tokenId || !tokenSecret) {
    toast("Please enter both Token ID and Token Secret.", "err");
    return;
  }
  if (btn) btn.disabled = true;
  const res = await api("/api/auth/token-set", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token_id: tokenId, token_secret: tokenSecret, profile }),
  });
  if (btn) btn.disabled = false;
  if (res.ok) {
    toast("Modal token saved! Connecting workspace...", "ok");
    closeModal();
    state.demoMode = false;
    await refreshAll();
  } else {
    toast(res.error || "Failed to save Modal token.", "err");
  }
}

function confirmDeleteSecret(secretName) {
  openModal(
    `🗑️ Delete Secret: ${secretName}`,
    `<div style="display:flex; flex-direction:column; gap:14px;">
      <div style="padding:12px 14px; border-radius:10px; background:rgba(248,113,113,0.1); border:1px solid rgba(248,113,113,0.32); color:#fecaca; font-size:13px; line-height:1.5;">
        <strong>Permanent Action:</strong> Deleting secret <span class="mono" style="color:#fff;">${escapeHtml(secretName)}</span> will permanently remove all its environment variables. Apps depending on it may fail until updated.
      </div>
      <div class="form-group" style="margin-bottom:0;">
        <label for="confirm-del-sec-input">Type <strong class="mono" style="color:var(--text-primary);">${escapeHtml(secretName)}</strong> to confirm:</label>
        <input type="text" id="confirm-del-sec-input" placeholder="${escapeHtml(secretName)}" autocomplete="off" />
      </div>
    </div>`,
    `<button class="btn" onclick="closeModal()">Cancel</button>
     <button class="btn btn-danger" id="btn-confirm-del-sec" disabled>🗑️ Delete Secret Permanently</button>`
  );
  const input = document.getElementById("confirm-del-sec-input");
  const btn = document.getElementById("btn-confirm-del-sec");
  if (input && btn) {
    input.focus();
    input.addEventListener("input", () => {
      btn.disabled = input.value.trim() !== secretName;
    });
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !btn.disabled) btn.click();
    });
    btn.addEventListener("click", () => executeDeleteSecret(secretName, btn));
  }
}

async function executeDeleteSecret(secretName, btn) {
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Deleting...";
  }
  if (state.demoMode) {
    DEMO_DATA.secrets = DEMO_DATA.secrets.filter(s => getField(s, ["name", "secret_name"]) !== secretName);
    closeModal();
    toast(`Deleted secret "${secretName}" (Demo Mode)`, "ok");
    await loadSecrets();
    return;
  }
  const res = await api("/api/secret/delete", {
    method: "POST",
    body: JSON.stringify({ name: secretName, env: state.env }),
  });
  if (res.ok) {
    closeModal();
    toast(`Deleted secret "${secretName}"`, "ok");
    await loadSecrets();
  } else {
    toast(res.error || `Failed to delete secret "${secretName}"`, "err");
    if (btn) {
      btn.disabled = false;
      btn.textContent = "🗑️ Delete Secret Permanently";
    }
  }
}

// Global Keyboard Shortcuts (Ctrl/Cmd+R refresh, Ctrl/Cmd+1..8 switch tabs, / search)
document.addEventListener("keydown", (e) => {
  const modalOpen = document.getElementById("modal-backdrop")?.classList.contains("open");
  if (modalOpen) return;
  const isMod = e.ctrlKey || e.metaKey;
  if (isMod && !e.shiftKey && !e.altKey) {
    const k = e.key.toLowerCase();
    if (k === "r") {
      e.preventDefault();
      refreshAll();
      toast("Refreshing workspace...", "ok");
      return;
    }
    const viewOrder = ["dashboard", "apps", "containers", "deploy", "billing", "volumes", "secrets", "console"];
    const idx = parseInt(e.key, 10);
    if (idx >= 1 && idx <= viewOrder.length) {
      e.preventDefault();
      switchView(viewOrder[idx - 1]);
      return;
    }
  }
  const tag = (document.activeElement?.tagName || "").toLowerCase();
  const isTyping = tag === "input" || tag === "textarea" || tag === "select" || document.activeElement?.isContentEditable;
  if (!isTyping && !isMod && !e.altKey && e.key === "/") {
    const activeView = document.querySelector(".view.active")?.id || "";
    const searchMap = {
      "view-apps": "app-search",
      "view-volumes": "vol-file-filter",
      "view-console": "history-search",
      "view-deploy": "live-filter-input",
    };
    const targetId = searchMap[activeView];
    const el = targetId ? document.getElementById(targetId) : null;
    if (el) {
      e.preventDefault();
      el.focus();
      el.select();
    }
  }
});

let _pyEditorState = { path: "", original: "", dirty: false };

function _updateCodeGutter(ta, gutter, metaEl) {
  if (!ta || !gutter) return;
  const lines = ta.value.split("\n").length;
  let nums = "";
  for (let i = 1; i <= lines; i++) nums += i + "\n";
  gutter.textContent = nums;
  gutter.scrollTop = ta.scrollTop;
  if (metaEl) {
    const pos = ta.selectionStart || 0;
    const before = ta.value.slice(0, pos);
    const curLine = before.split("\n").length;
    const curCol = pos - before.lastIndexOf("\n");
    metaEl.textContent = `Ln ${curLine}, Col ${curCol} • ${lines} lines • UTF-8 • Ctrl+S to save`;
  }
}

function _setEditorDirtyBadge(dirty, syntaxMsg = "", syntaxOk = true) {
  const badge = document.getElementById("py-editor-badge");
  if (!badge) return;
  if (!syntaxOk && syntaxMsg) {
    badge.className = "badge badge-red";
    badge.textContent = `⚠ ${syntaxMsg}`;
  } else if (dirty) {
    badge.className = "badge badge-amber";
    badge.textContent = "● Unsaved changes";
  } else {
    badge.className = "badge badge-green";
    badge.textContent = "✓ Saved";
  }
}

function closePyEditorSafe() {
  if (_pyEditorState.dirty) {
    if (!confirm("You have unsaved changes. Discard and close?")) return;
  }
  _pyEditorState = { path: "", original: "", dirty: false };
  closeModal();
}

async function openExternalPyFile(filePath) {
  const target = (filePath || document.getElementById("exec-target")?.value || "").trim();
  if (!target) return toast("Select a Python file first", "err");
  if (state.demoMode) return toast("External editor disabled in Demo Mode", "err");
  const res = await api("/api/fs/open-external", {
    method: "POST",
    body: JSON.stringify({ path: target }),
  });
  if (res.ok) toast("Opened in system editor", "ok");
  else toast(res.error || "Could not open external editor", "err");
}

async function openPyEditor() {
  const rawTarget = (document.getElementById("exec-target")?.value || "").trim();
  if (!rawTarget) return toast("Select a Python file first", "err");
  let fileData;
  if (state.demoMode) {
    fileData = {
      ok: true,
      path: rawTarget,
      name: rawTarget.split(/[\\/]/).pop() || "demo_app.py",
      content: `import modal\n\napp = modal.App("demo-app")\n\n@app.function(gpu="L40S")\ndef run():\n    print("Hello from Modal Studio Demo!")\n`,
    };
  } else {
    fileData = await api("/api/fs/read?path=" + encodeURIComponent(rawTarget));
    if (!fileData.ok) return toast(fileData.error || "Could not read file", "err");
  }
  _pyEditorState = { path: fileData.path, original: fileData.content, dirty: false };
  document.querySelector(".modal-box")?.classList.add("wide-editor");
  openModal(
    `✏️ Edit: ${fileData.name}`,
    `<div class="code-editor-toolbar">
      <div class="code-editor-path" title="${escapeHtml(fileData.path)}">${escapeHtml(fileData.path)}</div>
      <div class="actions-row">
        <span class="badge badge-green" id="py-editor-badge">✓ Loaded</span>
        <button class="btn btn-sm" type="button" onclick="openExternalPyFile(${escapeHtml(JSON.stringify(fileData.path))})" title="Open in system default editor">↗️ External</button>
      </div>
    </div>
    <div class="code-editor-shell">
      <div class="code-gutter" id="py-editor-gutter">1</div>
      <textarea class="code-textarea" id="py-editor-textarea" spellcheck="false" wrap="off"></textarea>
    </div>
    <div class="code-editor-meta">
      <span id="py-editor-cursor">Ln 1, Col 1</span>
      <span id="py-editor-syntax-hint"></span>
    </div>`,
    `<button class="btn" type="button" onclick="closePyEditorSafe()">Cancel</button>
     <button class="btn" type="button" id="btn-py-save">💾 Save</button>
     <button class="btn btn-primary" type="button" id="btn-py-save-close">💾 Save &amp; Close</button>`
  );
  const ta = document.getElementById("py-editor-textarea");
  const gutter = document.getElementById("py-editor-gutter");
  const cursorEl = document.getElementById("py-editor-cursor");
  if (!ta) return;
  ta.value = fileData.content;
  _updateCodeGutter(ta, gutter, cursorEl);
  ta.focus();
  ta.addEventListener("scroll", () => { if (gutter) gutter.scrollTop = ta.scrollTop; });
  ta.addEventListener("input", () => {
    _pyEditorState.dirty = ta.value !== _pyEditorState.original;
    _setEditorDirtyBadge(_pyEditorState.dirty);
    _updateCodeGutter(ta, gutter, cursorEl);
  });
  ta.addEventListener("keyup", () => _updateCodeGutter(ta, gutter, cursorEl));
  ta.addEventListener("click", () => _updateCodeGutter(ta, gutter, cursorEl));
  ta.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      savePyEditor(false);
      return;
    }
    if (e.key === "Tab") {
      e.preventDefault();
      const start = ta.selectionStart;
      const end = ta.selectionEnd;
      ta.value = ta.value.slice(0, start) + "    " + ta.value.slice(end);
      ta.selectionStart = ta.selectionEnd = start + 4;
      _pyEditorState.dirty = ta.value !== _pyEditorState.original;
      _setEditorDirtyBadge(_pyEditorState.dirty);
      _updateCodeGutter(ta, gutter, cursorEl);
    }
  });
  document.getElementById("btn-py-save")?.addEventListener("click", () => savePyEditor(false));
  document.getElementById("btn-py-save-close")?.addEventListener("click", () => savePyEditor(true));
}

async function savePyEditor(closeAfter = false) {
  const ta = document.getElementById("py-editor-textarea");
  if (!ta || !_pyEditorState.path) return;
  const content = ta.value;
  if (state.demoMode) {
    _pyEditorState.original = content;
    _pyEditorState.dirty = false;
    _setEditorDirtyBadge(false);
    toast("Saved (Demo Mode)", "ok");
    if (closeAfter) closeModal();
    return;
  }
  const saveBtn = document.getElementById("btn-py-save");
  const saveCloseBtn = document.getElementById("btn-py-save-close");
  if (saveBtn) saveBtn.disabled = true;
  if (saveCloseBtn) saveCloseBtn.disabled = true;
  const res = await api("/api/fs/write", {
    method: "POST",
    body: JSON.stringify({ path: _pyEditorState.path, content }),
  });
  if (saveBtn) saveBtn.disabled = false;
  if (saveCloseBtn) saveCloseBtn.disabled = false;
  if (!res.ok) return toast(res.error || "Failed to save file", "err");
  _pyEditorState.original = content;
  _pyEditorState.dirty = false;
  if (res.syntax_ok === false) {
    _setEditorDirtyBadge(false, res.syntax_error || "Syntax error", false);
    toast(`Saved with syntax error: ${res.syntax_error}`, "err");
  } else {
    _setEditorDirtyBadge(false, "", true);
    toast("File saved & syntax OK", "ok");
    if (closeAfter) closeModal();
  }
  runPreflightCheck();
}

document.getElementById("btn-edit-py")?.addEventListener("click", openPyEditor);
