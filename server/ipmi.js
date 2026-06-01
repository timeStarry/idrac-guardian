import { spawn } from "node:child_process";

const FAN_COMMAND = ["raw", "0x30", "0x30"];

export class IpmiClient {
  constructor(options) {
    this.host = options.host;
    this.user = options.user;
    this.password = options.password;
    this.ipmitoolPath = options.ipmitoolPath || "ipmitool";
    this.timeoutMs = options.timeoutMs || 15000;
    this.queue = Promise.resolve();
  }

  run(args, { timeoutMs = this.timeoutMs } = {}) {
    const job = this.queue.then(() => this.spawnIpmitool(args, { timeoutMs }));
    this.queue = job.catch(() => {});
    return job;
  }

  spawnIpmitool(args, { timeoutMs = this.timeoutMs } = {}) {
    return new Promise((resolve, reject) => {
      const fullArgs = [
        "-I",
        "lanplus",
        "-H",
        this.host,
        "-U",
        this.user,
        "-E",
        ...args
      ];

      const child = spawn(this.ipmitoolPath, fullArgs, {
        env: {
          ...process.env,
          IPMI_PASSWORD: this.password
        },
        stdio: ["ignore", "pipe", "pipe"]
      });

      let stdout = "";
      let stderr = "";

      const timer = setTimeout(() => {
        child.kill("SIGTERM");
        reject(new Error(`ipmitool timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      child.stdout.on("data", (chunk) => {
        stdout += chunk.toString();
      });

      child.stderr.on("data", (chunk) => {
        stderr += chunk.toString();
      });

      child.on("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });

      child.on("close", (code) => {
        clearTimeout(timer);
        if (code === 0) {
          resolve(stdout.trim());
          return;
        }

        const message = stderr.trim() || stdout.trim() || `ipmitool exited with ${code}`;
        reject(new Error(message));
      });
    });
  }

  async getPower() {
    const output = await this.run(["chassis", "power", "status"]);
    const isOn = /is on/i.test(output);
    const isOff = /is off/i.test(output);
    return {
      state: isOn ? "on" : isOff ? "off" : "unknown",
      raw: output
    };
  }

  powerAction(action) {
    const allowed = new Set(["on", "off", "cycle", "reset", "soft"]);
    if (!allowed.has(action)) {
      throw new Error(`unsupported power action: ${action}`);
    }

    return this.run(["chassis", "power", action]);
  }

  setFanManual() {
    return this.run([...FAN_COMMAND, "0x01", "0x00"]);
  }

  setFanAuto() {
    return this.run([...FAN_COMMAND, "0x01", "0x01"]);
  }

  async setFanPercent(percent) {
    const normalized = Number(percent);
    if (!Number.isInteger(normalized) || normalized < 10 || normalized > 100) {
      throw new Error("fan percent must be an integer between 10 and 100");
    }

    await this.setFanManual();
    return this.run([...FAN_COMMAND, "0x02", "0xff", `0x${normalized.toString(16).padStart(2, "0")}`]);
  }

  async getFans() {
    const output = await this.run(["sdr", "type", "Fan"]);
    return output
      .split("\n")
      .map(parseSdrLine)
      .filter((reading) => reading && /fan/i.test(reading.name))
      .filter((reading) => /rpm/i.test(reading.units) || /redund/i.test(reading.name));
  }

  async getTemperatures() {
    const output = await this.run(["sdr", "type", "Temperature"]);
    return output
      .split("\n")
      .map(parseSdrLine)
      .filter((reading) => reading && reading.units === "degrees C");
  }

  async getDcmiPower() {
    const output = await this.run(["dcmi", "power", "reading"]);
    return parseDcmiPower(output);
  }

  async getCurrentSensors() {
    const output = await this.run(["sdr", "type", "Current"]);
    return output
      .split("\n")
      .map(parseSdrLine)
      .filter(Boolean);
  }

  async getPowerSupplies() {
    const output = await this.run(["sdr", "type", "Power Supply"]);
    return output
      .split("\n")
      .map(parseSdrLine)
      .filter(Boolean);
  }

  async getCompactStatus() {
    const output = await this.run(["sdr", "elist", "compact"]);
    return output
      .split("\n")
      .map(parseSdrLine)
      .filter(Boolean);
  }

  async getFru() {
    const output = await this.run(["fru", "print", "0"]);
    return parseFru(output);
  }

  async getSelEntries() {
    const output = await this.run(["sel", "elist", "last", "20"], { timeoutMs: this.timeoutMs * 2 });
    return output
      .split("\n")
      .map(parseSelLine)
      .filter(Boolean);
  }

  async getExtendedSnapshot() {
    const [fru, statusSensors, selEntries] = await Promise.all([
      safeRead(() => this.getFru()),
      safeRead(() => this.getCompactStatus(), []),
      safeRead(() => this.getSelEntries(), [])
    ]);

    return {
      fru,
      statusSensors,
      selEntries
    };
  }

  async getSnapshot({ extended = false } = {}) {
    const power = await this.getPower();
    const fans = await this.getFans();
    const temperatures = await this.getTemperatures();
    const dcmiPower = await safeRead(() => this.getDcmiPower());
    const currentSensors = await safeRead(() => this.getCurrentSensors(), []);
    const powerSupplies = await safeRead(() => this.getPowerSupplies(), []);

    const snapshot = {
      power,
      fans,
      temperatures,
      dcmiPower,
      currentSensors,
      powerSupplies
    };

    if (extended) {
      Object.assign(snapshot, await this.getExtendedSnapshot());
    }

    return snapshot;
  }
}

function parseSdrLine(line) {
  const parts = line.split("|").map((part) => part.trim());
  if (parts.length < 5) {
    return null;
  }

  const name = parts[0];
  const status = parts[2] || "unknown";
  const rawValue = parts.slice(4).join(" | ");
  const match = rawValue.match(/^(-?\d+(?:\.\d+)?)\s*(.*)$/);

  return {
    name,
    status,
    value: match ? Number(match[1]) : null,
    units: match ? match[2].trim() : rawValue,
    entity: parts[3] || "",
    raw: line
  };
}

async function safeRead(fn, fallback = null) {
  try {
    return await fn();
  } catch (error) {
    return {
      error: error.message,
      value: fallback
    };
  }
}

function parseDcmiPower(output) {
  const read = (label) => {
    const pattern = new RegExp(`${label}:\\s+([0-9.]+)\\s+Watts`, "i");
    const match = output.match(pattern);
    return match ? Number(match[1]) : null;
  };

  const state = output.match(/Power reading state is:\s+(.+)/i);
  const timestamp = output.match(/IPMI timestamp:\s+(.+?)\s+Sampling period:/i);

  return {
    instantWatts: read("Instantaneous power reading"),
    minWatts: read("Minimum during sampling period"),
    maxWatts: read("Maximum during sampling period"),
    averageWatts: read("Average power reading over sample period"),
    state: state ? state[1].trim() : "unknown",
    timestamp: timestamp ? timestamp[1].trim() : null,
    raw: output
  };
}

function parseFru(output) {
  const fields = {};
  for (const line of output.split("\n")) {
    const match = line.match(/^([^:]+):\s*(.*)$/);
    if (match) {
      fields[toCamelCase(match[1].trim())] = match[2].trim();
    }
  }

  return fields;
}

function parseSelLine(line) {
  const parts = line.split("|").map((part) => part.trim());
  if (parts.length < 4) {
    return null;
  }

  return {
    id: parts[0],
    date: parts[1],
    time: parts[2],
    sensor: parts[3] || "",
    message: parts.slice(4).join(" | "),
    raw: line
  };
}

function toCamelCase(value) {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+(.)/g, (_, character) => character.toUpperCase());
}
