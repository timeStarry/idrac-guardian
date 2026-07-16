const numberFromEnv = (name, fallback) => {
  const raw = process.env[name];
  if (raw === undefined || raw === "") {
    return fallback;
  }

  const value = Number(raw);
  if (!Number.isFinite(value)) {
    throw new Error(`${name} must be a number`);
  }

  return value;
};

const boolFromEnv = (name, fallback) => {
  const raw = process.env[name];
  if (raw === undefined || raw === "") {
    return fallback;
  }

  return ["1", "true", "yes", "on"].includes(raw.toLowerCase());
};

export const parseHosts = (raw) => {
  const hosts = [...new Set(String(raw).split(",").map((host) => host.trim()).filter(Boolean))];
  if (hosts.length === 0) {
    throw new Error("HOST must contain at least one host");
  }

  if (hosts.length > 1 && hosts.some((host) => host === "0.0.0.0" || host === "::")) {
    throw new Error("HOST cannot combine a wildcard address with specific addresses");
  }

  return hosts;
};

const hosts = parseHosts(process.env.HOST || "127.0.0.1");

export const config = {
  host: hosts.join(","),
  hosts,
  port: numberFromEnv("PORT", 8730),
  idracHost: process.env.IDRAC_HOST || "169.254.0.1",
  idracUser: process.env.IDRAC_USER || "root",
  idracPassword: process.env.IDRAC_PASSWORD || "",
  ipmitoolPath: process.env.IPMITOOL_PATH || "ipmitool",
  databasePath: process.env.DATABASE_PATH || "/data/idrac-guardian.sqlite",
  commandTimeoutMs: numberFromEnv("IPMI_TIMEOUT_MS", 15000),
  monitorIntervalMs: numberFromEnv("MONITOR_INTERVAL_MS", 30000),
  pollIntervalMs: numberFromEnv("POLL_INTERVAL_MS", 15000),
  autoStartMonitor: boolFromEnv("AUTO_START_MONITOR", true),
  nightStartHour: numberFromEnv("NIGHT_START_HOUR", 23),
  nightEndHour: numberFromEnv("NIGHT_END_HOUR", 7),
  nightFanPercent: numberFromEnv("NIGHT_FAN_PERCENT", 20),
  quietFanPercent: numberFromEnv("QUIET_FAN_PERCENT", 15),
  quietReleaseTempC: numberFromEnv("QUIET_RELEASE_TEMP_C", 70),
  quietResumeTempC: numberFromEnv("QUIET_RESUME_TEMP_C", 55),
  quietResumeRequiredSamples: numberFromEnv("QUIET_RESUME_REQUIRED_SAMPLES", 10),
  coolEntryTempC: numberFromEnv("COOL_ENTRY_TEMP_C", 45),
  releaseTempC: numberFromEnv("RELEASE_TEMP_C", 58),
  criticalTempC: numberFromEnv("CRITICAL_TEMP_C", 65),
  coolRequiredSamples: numberFromEnv("COOL_REQUIRED_SAMPLES", 10),
  timezone: process.env.TZ || "Asia/Shanghai"
};
