const express = require("express");
const WebSocket = require("ws");
const path = require("path");

const PORT = process.env.PORT || 3000;
const PANEL_PASSWORD = process.env.PANEL_PASSWORD || ""; // önerilir
const APP_ID = process.env.APP_ID || "1581354295159296183"; // logo için Discord Application ID
const SELF_URL = process.env.RENDER_EXTERNAL_URL || process.env.SELF_URL || "";

let config = {
  token: process.env.DISCORD_TOKEN || "",
  title: "",
  d1: "",
  d2: "",
  d3: "",
  d4: "",
  d5: "",
  logo: "",
};
let status = { state: "stopped", message: "Kapalı", user: null };

let ws = null;
let hbTimer = null;
let seq = null;
let wantRun = false;
let reconnectTimer = null;
let imageKey = null;

const log = (...a) => console.log(new Date().toISOString(), ...a);

async function resolveImage() {
  imageKey = null;
  if (!config.logo || !APP_ID || !config.token) return;
  try {
    const r = await fetch(
      `https://discord.com/api/v9/applications/${APP_ID}/external-assets`,
      {
        method: "POST",
        headers: { Authorization: config.token, "Content-Type": "application/json" },
        body: JSON.stringify({ urls: [config.logo] }),
      }
    );
    const j = await r.json();
    if (Array.isArray(j) && j[0] && j[0].external_asset_path) {
      imageKey = "mp:" + j[0].external_asset_path;
    }
  } catch (e) {
    log("logo hatası:", e.message);
  }
}

function buildActivity() {
  const a = {
    name: config.title || "Discord RPC",
    type: 0,
    details: config.d1 || undefined,
    state: config.d2 || undefined,
  };
  if (APP_ID) a.application_id = APP_ID;
  if (imageKey) {
    a.assets = { large_image: imageKey, large_text: config.title || "" };
  }
  return a;
}

function presencePayload() {
  const extras = [config.d3, config.d4, config.d5]
    .filter(Boolean)
    .map((t) => ({ name: t, type: 0 }));
  return { since: null, activities: [buildActivity(), ...extras], status: "online", afk: false };
}

function cleanup() {
  clearInterval(hbTimer);
  hbTimer = null;
  if (ws) {
    ws.removeAllListeners();
    try { ws.close(); } catch {}
    ws = null;
  }
}

function scheduleReconnect(ms = 5000) {
  if (!wantRun) return;
  clearTimeout(reconnectTimer);
  reconnectTimer = setTimeout(connect, ms);
}

async function connect() {
  cleanup();
  if (!config.token) {
    status = { state: "error", message: "Token yok", user: null };
    return;
  }
  status = { state: "connecting", message: "Bağlanıyor...", user: null };
  await resolveImage();

  ws = new WebSocket("wss://gateway.discord.gg/?v=10&encoding=json");

  ws.on("message", (raw) => {
    const p = JSON.parse(raw.toString());
    if (p.s) seq = p.s;

    switch (p.op) {
      case 10: {
        const interval = p.d.heartbeat_interval;
        hbTimer = setInterval(() => ws.send(JSON.stringify({ op: 1, d: seq })), interval);
        ws.send(
          JSON.stringify({
            op: 2,
            d: {
              token: config.token,
              properties: { os: "Windows", browser: "Chrome", device: "" },
              presence: presencePayload(),
            },
          })
        );
        break;
      }
      case 1:
        ws.send(JSON.stringify({ op: 1, d: seq }));
        break;
      case 7:
      case 9:
        scheduleReconnect(3000);
        break;
      case 0:
        if (p.t === "READY") {
          const u = p.d.user;
          status = { state: "running", message: "Aktif", user: u.global_name || u.username };
          log("Hazır:", u.username);
        }
        break;
    }
  });

  ws.on("close", (code) => {
    clearInterval(hbTimer);
    if (code === 4004) {
      wantRun = false;
      status = { state: "error", message: "Geçersiz token", user: null };
      return;
    }
    if (wantRun) {
      status = { state: "connecting", message: "Yeniden bağlanıyor...", user: status.user };
      scheduleReconnect();
    }
  });

  ws.on("error", (e) => log("ws hata:", e.message));
}

function start() {
  wantRun = true;
  connect();
}

function stop() {
  wantRun = false;
  clearTimeout(reconnectTimer);
  cleanup();
  status = { state: "stopped", message: "Kapalı", user: null };
}

// ---------- Web paneli ----------
const app = express();
app.use(express.json({ limit: "5mb" }));
app.set("trust proxy", true);

let logoBuf = null;
let logoMime = "image/png";
let logoVer = 0;
const fs = require("fs");
app.use(express.static(path.join(__dirname, "public")));
app.get("/", (req, res) => {
  const candidates = [
    path.join(__dirname, "public", "index.html"),
    path.join(__dirname, "index.html"),
  ];
  const f = candidates.find((p) => fs.existsSync(p));
  if (f) return res.sendFile(f);
  res.status(500).send("index.html bulunamadı. Dosyayı public/index.html olarak yükle.");
});

function auth(req, res, next) {
  if (!PANEL_PASSWORD) return next();
  if (req.get("x-panel-pass") === PANEL_PASSWORD) return next();
  res.status(401).json({ error: "Şifre yanlış" });
}

app.get("/ping", (_, res) => res.send("ok"));

app.get("/logo", (_, res) => {
  if (!logoBuf) return res.status(404).end();
  res.set("Content-Type", logoMime).send(logoBuf);
});

app.post("/api/logo", auth, (req, res) => {
  const m = /^data:(image\/(png|jpeg|webp));base64,(.+)$/.exec((req.body && req.body.data) || "");
  if (!m) return res.status(400).json({ error: "Geçersiz resim" });
  logoMime = m[1];
  logoBuf = Buffer.from(m[3], "base64");
  logoVer++;
  const base = SELF_URL || `${req.protocol}://${req.get("host")}`;
  config.logo = `${base}/logo?v=${logoVer}`;
  res.json({ ok: true, url: config.logo });
});

app.get("/api/state", auth, (_, res) => {
  res.json({
    status,
    config: { ...config, token: config.token ? "••••••••" : "" },
    hasToken: !!config.token,
  });
});

app.post("/api/start", auth, async (req, res) => {
  const b = req.body || {};
  if (b.token && !b.token.startsWith("•")) config.token = b.token.trim();
  for (const k of ["title", "d1", "d2", "d3", "d4", "d5", "logo"]) {
    if (typeof b[k] === "string") config[k] = b[k].trim();
  }
  if (!config.token) return res.status(400).json({ error: "Token gerekli" });

  if (wantRun && ws && ws.readyState === WebSocket.OPEN) {
    await resolveImage();
    ws.send(JSON.stringify({ op: 3, d: presencePayload() }));
  } else {
    start();
  }
  res.json({ ok: true });
});

app.post("/api/stop", auth, (_, res) => {
  stop();
  res.json({ ok: true });
});

app.listen(PORT, () => {
  log("Panel port:", PORT);
  if (config.token) start(); // DISCORD_TOKEN env varsa otomatik başlar
});

// ---------- Keep-alive ----------
if (SELF_URL) {
  setInterval(() => {
    fetch(SELF_URL + "/ping").catch(() => {});
  }, 4 * 60 * 1000);
}
