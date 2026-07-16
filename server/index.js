import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "./config.js";
import { IpmiClient } from "./ipmi.js";
import { createMetrics } from "./metrics.js";
import { FanMonitor } from "./monitor.js";
import { SampleStore } from "./store.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.resolve(__dirname, "../dist");

if (!config.idracPassword) {
  console.warn("IDRAC_PASSWORD is empty. API calls will fail unless iDRAC accepts an empty password.");
}

const ipmi = new IpmiClient({
  host: config.idracHost,
  user: config.idracUser,
  password: config.idracPassword,
  ipmitoolPath: config.ipmitoolPath,
  timeoutMs: config.commandTimeoutMs
});

const store = new SampleStore(config.databasePath);
const runtimeConfig = {
  ...config,
  ...readPersistedPolicy(store)
};
const monitor = new FanMonitor({ ipmi, config: runtimeConfig, store });
const metrics = createMetrics({ monitor });
if (runtimeConfig.autoStartMonitor) {
  monitor.start();
}

const extendedCache = {
  data: null,
  updatedAt: null,
  error: null,
  inFlight: null
};

const app = express();
app.use(express.json());

app.get("/metrics", asyncHandler(async (req, res) => {
  res.set("Content-Type", metrics.contentType);
  res.set("Cache-Control", "no-store");
  res.send(await metrics.render());
}));

app.get("/api/config", (req, res) => {
  res.json(publicConfig(runtimeConfig));
});

app.get("/api/status", asyncHandler(async (req, res) => {
  const state = monitor.getState();
  if (!state.snapshot) {
    monitor.tick().catch((error) => {
      console.error(error);
    });
  }

  res.json(state);
}));

app.get("/api/extended", asyncHandler(async (req, res) => {
  const data = await getExtendedData();
  res.json(data);
}));

app.get("/api/history", (req, res) => {
  const hours = Math.min(Math.max(Number(req.query.hours || 24), 1), 168);
  res.json({
    hours,
    samples: store.history({ hours })
  });
});

app.post("/api/monitor", asyncHandler(async (req, res) => {
  await monitor.setEnabled(Boolean(req.body.enabled));
  res.json(monitor.getState());
}));

app.post("/api/strategy", asyncHandler(async (req, res) => {
  await monitor.setStrategy(String(req.body.strategy || ""));
  res.json(monitor.getState());
}));

app.post("/api/policy/night", asyncHandler(async (req, res) => {
  const nextPolicy = validateNightPolicy(req.body || {});
  Object.assign(runtimeConfig, nextPolicy);
  store.saveSettings(nextPolicy);
  monitor.setConfig(runtimeConfig);
  res.json(publicConfig(runtimeConfig));
}));

app.post("/api/refresh", asyncHandler(async (req, res) => {
  await monitor.tick();
  res.json(monitor.getState());
}));

app.post("/api/fans/manual", asyncHandler(async (req, res) => {
  await monitor.applyManual(Number(req.body.percent), "Manual request");
  res.json(monitor.getState());
}));

app.post("/api/fans/auto", asyncHandler(async (req, res) => {
  await monitor.releaseToAuto("Manual request returned fan control to auto");
  res.json(monitor.getState());
}));

app.post("/api/power", asyncHandler(async (req, res) => {
  const action = String(req.body.action || "");
  const output = await ipmi.powerAction(action);
  res.json({ output });
}));

app.use(express.static(distDir));
app.use((req, res, next) => {
  if (req.path.startsWith("/api/")) {
    next();
    return;
  }

  res.sendFile(path.join(distDir, "index.html"));
});

app.use((error, req, res, next) => {
  console.error(error);
  res.status(500).json({ error: error.message });
});

const listenHosts = hostsWithLoopback(config.hosts);
for (const host of listenHosts) {
  app.listen(config.port, host, () => {
    console.log(`iDRAC Guardian listening on http://${formatHostForUrl(host)}:${config.port}`);
  });
}

function asyncHandler(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function hostsWithLoopback(hosts) {
  const loopbackCovered = hosts.some((host) => host === "127.0.0.1" || host === "0.0.0.0" || host === "::");
  return loopbackCovered ? hosts : [...hosts, "127.0.0.1"];
}

function formatHostForUrl(host) {
  return host.includes(":") ? `[${host}]` : host;
}

function publicConfig(source) {
  return {
    host: source.host,
    idracHost: source.idracHost,
    idracUser: source.idracUser,
    monitorIntervalMs: source.monitorIntervalMs,
    nightStartHour: source.nightStartHour,
    nightEndHour: source.nightEndHour,
    nightFanPercent: source.nightFanPercent,
    quietFanPercent: source.quietFanPercent,
    quietReleaseTempC: source.quietReleaseTempC,
    quietResumeTempC: source.quietResumeTempC,
    quietResumeRequiredSamples: source.quietResumeRequiredSamples,
    coolEntryTempC: source.coolEntryTempC,
    releaseTempC: source.releaseTempC,
    criticalTempC: source.criticalTempC,
    coolRequiredSamples: source.coolRequiredSamples,
    timezone: source.timezone
  };
}

function readPersistedPolicy(store) {
  const settings = store.settings();
  const keys = [
    "nightStartHour",
    "nightEndHour",
    "nightFanPercent",
    "coolEntryTempC",
    "releaseTempC",
    "coolRequiredSamples"
  ];
  const values = {};

  for (const key of keys) {
    if (settings[key] !== undefined) {
      const value = Number(settings[key]);
      if (Number.isFinite(value)) {
        values[key] = value;
      }
    }
  }

  return values;
}

function validateNightPolicy(body) {
  const policy = {
    nightStartHour: integerInRange(body.nightStartHour, 0, 23, "nightStartHour"),
    nightEndHour: integerInRange(body.nightEndHour, 0, 23, "nightEndHour"),
    nightFanPercent: integerInRange(body.nightFanPercent, 10, 60, "nightFanPercent"),
    coolEntryTempC: integerInRange(body.coolEntryTempC, 20, 70, "coolEntryTempC"),
    releaseTempC: integerInRange(body.releaseTempC, 30, 85, "releaseTempC"),
    coolRequiredSamples: integerInRange(body.coolRequiredSamples, 1, 30, "coolRequiredSamples")
  };

  if (policy.coolEntryTempC >= policy.releaseTempC) {
    throw new Error("coolEntryTempC must be lower than releaseTempC");
  }

  return policy;
}

function integerInRange(value, min, max, name) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < min || number > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}`);
  }

  return number;
}

async function getExtendedData() {
  if (extendedCache.data) {
    refreshExtendedData().catch((error) => {
      extendedCache.error = error.message;
    });
    return {
      ...extendedCache.data,
      updatedAt: extendedCache.updatedAt,
      error: extendedCache.error,
      stale: true
    };
  }

  return refreshExtendedData();
}

async function refreshExtendedData() {
  if (!extendedCache.inFlight) {
    extendedCache.inFlight = ipmi.getExtendedSnapshot()
      .then((data) => {
        extendedCache.data = data;
        extendedCache.updatedAt = new Date().toISOString();
        extendedCache.error = null;
        return {
          ...data,
          updatedAt: extendedCache.updatedAt,
          error: null,
          stale: false
        };
      })
      .catch((error) => {
        extendedCache.error = error.message;
        if (extendedCache.data) {
          return {
            ...extendedCache.data,
            updatedAt: extendedCache.updatedAt,
            error: error.message,
            stale: true
          };
        }

        throw error;
      })
      .finally(() => {
        extendedCache.inFlight = null;
      });
  }

  return extendedCache.inFlight;
}
