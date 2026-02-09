alert("app.js loaded")
// ====== CONFIG ======
const API_URL = "https://script.google.com/macros/s/AKfycbxrzkwHTBzLen7SmiKQmZf6uPch00Q7tP5dJlp7BhZG-rncDMYhv57XspKK6Vf7kTK5/exec"; // <- wklej URL z Deploy

// ====== DOM ======
const el = (id) => document.getElementById(id);

const viewLogin = el("viewLogin");
const viewWarehouse = el("viewWarehouse");
const viewLeader = el("viewLeader");

const pinInput = el("pinInput");
const btnLogin = el("btnLogin");
const loginMsg = el("loginMsg");

const btnLogout1 = el("btnLogout1");
const btnLogout2 = el("btnLogout2");

const netStatus = el("netStatus");

// Warehouse UI
const video = el("video");
const btnStartScan = el("btnStartScan");
const btnStopScan = el("btnStopScan");
const lastGb = el("lastGb");
const lastRoute = el("lastRoute");
const lastResult = el("lastResult");
const routeLine = el("routeLine");
const countLine = el("countLine");
const barFill = el("barFill");
const scanMsg = el("scanMsg");

// Leader UI
const shiftId = el("shiftId");
const btnRefresh = el("btnRefresh");
const btnReset = el("btnReset");
const routesTableBody = el("routesTable").querySelector("tbody");
const unknownCount = el("unknownCount");
const dupCount = el("dupCount");
const leaderMsg = el("leaderMsg");

// ====== STATE ======
let SESSION = {
  pin: "",
  role: "",
  shiftId: "",
  routes: {},     // {R01: target}
  counters: {},   // {R01: count}
  masterLoaded: false
};

let scanner = null;
let scanning = false;

// ====== PWA SW ======
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("./sw.js").catch(() => {});
}

// ====== Network indicator ======
function updateNet() {
  const online = navigator.onLine;
  netStatus.textContent = online ? "● online" : "● offline";
  netStatus.style.color = online ? "#9aa7b6" : "#b14040";
}
window.addEventListener("online", updateNet);
window.addEventListener("offline", updateNet);
updateNet();

// ====== Helpers ======
function show(view) {
  viewLogin.classList.add("hidden");
  viewWarehouse.classList.add("hidden");
  viewLeader.classList.add("hidden");
  view.classList.remove("hidden");
}

function setMsg(node, text, isErr=false) {
  node.textContent = text || "";
  node.style.color = isErr ? "#ffb4b4" : "#9aa7b6";
}

function beep(ok=true) {
  // WebAudio beep (works after user gesture)
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = "sine";
    o.frequency.value = ok ? 880 : 220;
    g.gain.value = 0.06;
    o.connect(g); g.connect(ctx.destination);
    o.start();
    setTimeout(() => { o.stop(); ctx.close(); }, 120);
  } catch {}
}

function pct(count, target) {
  if (!target || target <= 0) return 0;
  return Math.round((count / target) * 100);
}

function statusClass(p) {
  if (p >= 100) return "bad";
  if (p >= 80) return "warn";
  return "good";
}

function makeShiftIdNow() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${pad(d.getMonth()+1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
}

// ====== API ======
async function apiBootstrap(pin) {
  const url = `${API_URL}?action=bootstrap&pin=${encodeURIComponent(pin)}`;
  const r = await fetch(url, { method: "GET" });
  return r.json();
}

async function apiScan(pin, gb) {
  const r = await fetch(API_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "scan", pin, gb })
  });
  return r.json();
}

async function apiReset(pin, shiftId) {
  const r = await fetch(API_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "reset", pin, shiftId })
  });
  return r.json();
}

// ====== Login flow ======
btnLogin.addEventListener("click", async () => {
  const pin = (pinInput.value || "").trim();
  if (!pin) return setMsg(loginMsg, "Enter PIN.", true);

  setMsg(loginMsg, "Loading…");
  try {
    const data = await apiBootstrap(pin);
    if (!data.ok) return setMsg(loginMsg, `Error: ${data.error}`, true);

    SESSION.pin = pin;
    SESSION.role = data.role;
    SESSION.shiftId = data.shiftId;
    SESSION.routes = data.routes || {};
    SESSION.counters = data.counters || {};
    SESSION.masterLoaded = !!data.master;

    // Store minimal session locally
    localStorage.setItem("rbc_pin", pin);

    if (SESSION.role === "LEADER") {
      renderLeader(data);
      show(viewLeader);
    } else {
      prepareWarehouseUI();
      show(viewWarehouse);
    }
    setMsg(loginMsg, "");
  } catch (e) {
    setMsg(loginMsg, "Network/API error. Check URL & deploy settings.", true);
  }
});

pinInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") btnLogin.click();
});

// Auto-login if pin saved
(function autoLogin() {
  const saved = localStorage.getItem("rbc_pin") || "";
  if (saved) pinInput.value = saved;
})();

// ====== Logout ======
async function logout() {
  await stopScan();
  SESSION = { pin:"", role:"", shiftId:"", routes:{}, counters:{}, masterLoaded:false };
  localStorage.removeItem("rbc_pin");
  pinInput.value = "";
  show(viewLogin);
}
btnLogout1.addEventListener("click", logout);
btnLogout2.addEventListener("click", logout);

// ====== Warehouse view ======
function prepareWarehouseUI() {
  setMsg(scanMsg, "");
  lastGb.textContent = "—";
  lastRoute.textContent = "—";
  lastResult.textContent = "READY";
  lastResult.style.borderColor = "#253045";
  routeLine.textContent = "—";
  countLine.textContent = "—";
  barFill.style.width = "0%";
}

// Start scanning (iOS requires user gesture)
btnStartScan.addEventListener("click", async () => {
  setMsg(scanMsg, "");
  try {
    await startScan();
  } catch (e) {
    setMsg(scanMsg, "Camera start failed. Check Safari permissions.", true);
  }
});

btnStopScan.addEventListener("click", stopScan);

async function startScan() {
  if (!window.ZXing) throw new Error("ZXing not loaded");
  if (scanning) return;

  // Wake Lock (best effort)
  try {
    if ("wakeLock" in navigator) await navigator.wakeLock.request("screen");
  } catch {}

  scanner = new window.ZXing.BrowserMultiFormatReader();
  scanning = true;

  // iOS: ask for back camera if possible
  const hints = new Map();
  hints.set(window.ZXing.DecodeHintType.POSSIBLE_FORMATS, [
    window.ZXing.BarcodeFormat.CODE_128,
    window.ZXing.BarcodeFormat.EAN_13,
    window.ZXing.BarcodeFormat.EAN_8
  ]);

  // Use decodeFromVideoDevice: null picks default camera
  await scanner.decodeFromVideoDevice(null, video, async (result, err) => {
    if (!scanning) return;

    if (result) {
      const text = (result.getText ? result.getText() : String(result)) || "";
      // Basic filter: only GB… (you can loosen later)
      if (!text.startsWith("GB")) return;

      // Temporarily pause to avoid double reads
      scanning = false;

      await handleScan(text);
      // resume after short delay
      setTimeout(() => { scanning = true; }, 450);
    }
  }, hints);
}

async function stopScan() {
  try {
    if (scanner) {
      scanner.reset();
      scanner = null;
    }
  } catch {}
  scanning = false;
}

async function handleScan(gb) {
  lastGb.textContent = gb;
  setMsg(scanMsg, "Saving…");

  try {
    const data = await apiScan(SESSION.pin, gb);
    if (!data.ok) {
      beep(false);
      lastResult.textContent = "ERROR";
      lastResult.style.borderColor = "#b14040";
      setMsg(scanMsg, `Error: ${data.error}`, true);
      return;
    }

    SESSION.shiftId = data.shiftId;
    SESSION.counters = data.counters || SESSION.counters;

    const route = data.route || "—";
    const result = data.result || "—";
    lastRoute.textContent = route === "—" ? "—" : `Route: ${route}`;
    lastResult.textContent = result;

    if (result === "OK") {
      beep(true);
      lastResult.style.borderColor = "#1f8a4c";
      renderRouteProgress(route);
      setMsg(scanMsg, "");
    } else if (result === "UNKNOWN") {
      beep(false);
      lastResult.style.borderColor = "#b14040";
      routeLine.textContent = "EXCEPTION";
      countLine.textContent = "UNKNOWN GB";
      barFill.style.width = "0%";
      setMsg(scanMsg, "Not in list → exception lane.", true);
    } else if (result === "DUPLICATE") {
      beep(false);
      lastResult.style.borderColor = "#b28704";
      renderRouteProgress(route);
      setMsg(scanMsg, "Already counted (duplicate).", true);
    } else {
      beep(false);
      lastResult.style.borderColor = "#b14040";
      setMsg(scanMsg, "Unexpected result.", true);
    }
  } catch (e) {
    beep(false);
    lastResult.textContent = "OFFLINE?";
    lastResult.style.borderColor = "#b14040";
    setMsg(scanMsg, "Network error while saving scan.", true);
  }
}

function renderRouteProgress(route) {
  const target = Number(SESSION.routes[route] || 0);
  const count = Number(SESSION.counters[route] || 0);

  routeLine.textContent = `${route}`;
  countLine.textContent = `${count} / ${target || "—"}`;

  const p = pct(count, target);
  barFill.style.width = `${Math.max(0, Math.min(100, p))}%`;

  // Change bar color via simple thresholds (using border colors only)
  // (kept minimal; can be improved later)
}

// ====== Leader view ======
btnRefresh.addEventListener("click", async () => {
  await leaderRefresh();
});

btnReset.addEventListener("click", async () => {
  const ok = confirm("Start new shift?\n\nThis will reset counters and use a new Shift_ID.");
  if (!ok) return;

  const newShiftId = makeShiftIdNow();
  setMsg(leaderMsg, "Resetting…");
  try {
    const data = await apiReset(SESSION.pin, newShiftId);
    if (!data.ok) return setMsg(leaderMsg, `Error: ${data.error}`, true);

    SESSION.shiftId = data.shiftId;
    SESSION.routes = data.routes || SESSION.routes;
    SESSION.counters = data.counters || {};
    renderLeader({ ...data, role: "LEADER" });

    setMsg(leaderMsg, "New shift loaded.");
  } catch {
    setMsg(leaderMsg, "Network/API error during reset.", true);
  }
});

async function leaderRefresh() {
  setMsg(leaderMsg, "Refreshing…");
  try {
    const data = await apiBootstrap(SESSION.pin);
    if (!data.ok) return setMsg(leaderMsg, `Error: ${data.error}`, true);

    SESSION.shiftId = data.shiftId;
    SESSION.routes = data.routes || SESSION.routes;
    SESSION.counters = data.counters || SESSION.counters;
    renderLeader(data);

    setMsg(leaderMsg, "");
  } catch {
    setMsg(leaderMsg, "Network/API error.", true);
  }
}

function renderLeader(data) {
  shiftId.textContent = data.shiftId || "—";

  // Build table
  routesTableBody.innerHTML = "";

  const routes = data.routes || {};
  const counters = data.counters || {};

  // sort routes
  const routeKeys = Object.keys(routes).sort((a,b) => a.localeCompare(b, undefined, {numeric:true}));

  for (const r of routeKeys) {
    const target = Number(routes[r] || 0);
    const count = Number(counters[r] || 0);
    const p = pct(count, target);

    const tr = document.createElement("tr");
    tr.className = statusClass(p);

    tr.innerHTML = `
      <td><b>${r}</b></td>
      <td>${count}</td>
      <td>${target}</td>
      <td>${p}%</td>
    `;
    routesTableBody.appendChild(tr);
  }

  // UNKNOWN/DUP counts: on MVP we don’t compute from sheet (fast path).
  // Later we’ll add a lightweight endpoint to return counts from last shift.
  unknownCount.textContent = "—";
  dupCount.textContent = "—";
}

