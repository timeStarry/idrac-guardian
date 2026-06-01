import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export class SampleStore {
  constructor(databasePath) {
    this.databasePath = databasePath;
    fs.mkdirSync(path.dirname(databasePath), { recursive: true });
    this.db = new DatabaseSync(databasePath);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS samples (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        captured_at TEXT NOT NULL,
        power_state TEXT NOT NULL,
        mode TEXT NOT NULL,
        applied_fan_percent INTEGER,
        max_temp_c REAL,
        inlet_temp_c REAL,
        exhaust_temp_c REAL,
        avg_fan_rpm REAL,
        min_fan_rpm REAL,
        max_fan_rpm REAL,
        power_watts REAL
      );
      CREATE INDEX IF NOT EXISTS idx_samples_captured_at ON samples (captured_at);
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
    this.ensureColumn("samples", "power_watts", "REAL");

    this.insertSample = this.db.prepare(`
      INSERT INTO samples (
        captured_at,
        power_state,
        mode,
        applied_fan_percent,
        max_temp_c,
        inlet_temp_c,
        exhaust_temp_c,
        avg_fan_rpm,
        min_fan_rpm,
        max_fan_rpm,
        power_watts
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    this.selectSince = this.db.prepare(`
      SELECT
        captured_at AS capturedAt,
        power_state AS powerState,
        mode,
        applied_fan_percent AS appliedFanPercent,
        max_temp_c AS maxTempC,
        inlet_temp_c AS inletTempC,
        exhaust_temp_c AS exhaustTempC,
        avg_fan_rpm AS avgFanRpm,
        min_fan_rpm AS minFanRpm,
        max_fan_rpm AS maxFanRpm,
        power_watts AS powerWatts
      FROM samples
      WHERE captured_at >= ?
      ORDER BY captured_at ASC
    `);

    this.deleteBefore = this.db.prepare("DELETE FROM samples WHERE captured_at < ?");
    this.selectSettings = this.db.prepare("SELECT key, value FROM settings");
    this.upsertSetting = this.db.prepare(`
      INSERT INTO settings (key, value, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET
        value = excluded.value,
        updated_at = excluded.updated_at
    `);
  }

  record({ snapshot, mode, appliedFanPercent, capturedAt = new Date().toISOString() }) {
    const temperatures = snapshot.temperatures || [];
    const fanRpms = (snapshot.fans || [])
      .map((fan) => fan.value)
      .filter((value) => Number.isFinite(value));

    const maxTempC = maxValue(temperatures.map((temp) => temp.value));
    const inletTempC = findTemperature(temperatures, "inlet");
    const exhaustTempC = findTemperature(temperatures, "exhaust");

    this.insertSample.run(
      capturedAt,
      snapshot.power?.state || "unknown",
      mode || "unknown",
      Number.isFinite(appliedFanPercent) ? appliedFanPercent : null,
      maxTempC,
      inletTempC,
      exhaustTempC,
      average(fanRpms),
      minValue(fanRpms),
      maxValue(fanRpms),
      snapshot.dcmiPower?.instantWatts ?? findPowerConsumption(normalizeReadings(snapshot.currentSensors))
    );
  }

  history({ hours = 24 } = {}) {
    const since = new Date(Date.now() - Number(hours) * 60 * 60 * 1000).toISOString();
    return this.selectSince.all(since).map(normalizeRow);
  }

  prune({ days = 30 } = {}) {
    const before = new Date(Date.now() - Number(days) * 24 * 60 * 60 * 1000).toISOString();
    this.deleteBefore.run(before);
  }

  settings() {
    return Object.fromEntries(this.selectSettings.all().map((row) => [row.key, row.value]));
  }

  saveSettings(values) {
    const updatedAt = new Date().toISOString();
    const entries = Object.entries(values);
    this.db.exec("BEGIN");
    try {
      for (const [key, value] of entries) {
        this.upsertSetting.run(key, String(value), updatedAt);
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  ensureColumn(table, column, definition) {
    const columns = this.db.prepare(`PRAGMA table_info(${table})`).all();
    if (!columns.some((item) => item.name === column)) {
      this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  }
}

function normalizeRow(row) {
  return {
    capturedAt: row.capturedAt,
    powerState: row.powerState,
    mode: row.mode,
    appliedFanPercent: row.appliedFanPercent,
    maxTempC: row.maxTempC,
    inletTempC: row.inletTempC,
    exhaustTempC: row.exhaustTempC,
    avgFanRpm: row.avgFanRpm,
    minFanRpm: row.minFanRpm,
    maxFanRpm: row.maxFanRpm,
    powerWatts: row.powerWatts
  };
}

function findTemperature(temperatures, namePart) {
  const reading = temperatures.find((temp) => temp.name.toLowerCase().includes(namePart));
  return reading && Number.isFinite(reading.value) ? reading.value : null;
}

function average(values) {
  const filtered = values.filter(Number.isFinite);
  if (filtered.length === 0) {
    return null;
  }

  return Math.round(filtered.reduce((sum, value) => sum + value, 0) / filtered.length);
}

function maxValue(values) {
  const filtered = values.filter(Number.isFinite);
  return filtered.length ? Math.max(...filtered) : null;
}

function minValue(values) {
  const filtered = values.filter(Number.isFinite);
  return filtered.length ? Math.min(...filtered) : null;
}

function findPowerConsumption(currentSensors) {
  const reading = currentSensors.find((sensor) => /pwr consumption/i.test(sensor.name));
  return reading && Number.isFinite(reading.value) ? reading.value : null;
}

function normalizeReadings(value) {
  if (Array.isArray(value)) {
    return value;
  }

  if (Array.isArray(value?.value)) {
    return value.value;
  }

  return [];
}
