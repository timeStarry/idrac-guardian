import {
  Gauge,
  Registry,
  collectDefaultMetrics
} from "prom-client";

export function createMetrics({ monitor }) {
  const register = new Registry();
  register.setDefaultLabels({ application: "idrac-guardian" });
  collectDefaultMetrics({ register, prefix: "idrac_guardian_" });

  const snapshotAvailable = gauge({
    name: "idrac_guardian_snapshot_available",
    help: "Whether an iDRAC snapshot is currently available",
    registers: [register]
  });
  const collectionSuccess = gauge({
    name: "idrac_guardian_collection_success",
    help: "Whether the most recent iDRAC collection completed successfully",
    registers: [register]
  });
  const collectionError = gauge({
    name: "idrac_guardian_collection_error",
    help: "Whether the monitor currently reports a collection error",
    registers: [register]
  });
  const lastCollectionTimestamp = gauge({
    name: "idrac_guardian_last_collection_timestamp_seconds",
    help: "Unix timestamp of the most recent iDRAC collection",
    registers: [register]
  });
  const lastSafetyActionTimestamp = gauge({
    name: "idrac_guardian_last_safety_action_timestamp_seconds",
    help: "Unix timestamp of the most recent fan safety action",
    registers: [register]
  });
  const monitorEnabled = gauge({
    name: "idrac_guardian_monitor_enabled",
    help: "Whether an automatic fan strategy is enabled",
    registers: [register]
  });
  const monitorInterval = gauge({
    name: "idrac_guardian_monitor_interval_seconds",
    help: "Configured iDRAC monitor interval in seconds",
    registers: [register]
  });
  const controlInfo = gauge({
    name: "idrac_guardian_fan_control_info",
    help: "Current fan control strategy and mode",
    labelNames: ["strategy", "mode"],
    registers: [register]
  });
  const fanLimit = gauge({
    name: "idrac_guardian_fan_limit_percent",
    help: "Currently applied manual fan limit percentage",
    registers: [register]
  });
  const coolSamples = gauge({
    name: "idrac_guardian_cool_samples",
    help: "Number of consecutive cool samples collected by the night strategy",
    registers: [register]
  });
  const quietResumeSamples = gauge({
    name: "idrac_guardian_quiet_resume_samples",
    help: "Number of consecutive cool samples collected before quiet mode resumes",
    registers: [register]
  });
  const quietCooling = gauge({
    name: "idrac_guardian_quiet_cooling",
    help: "Whether the quiet strategy is temporarily cooling in automatic mode",
    registers: [register]
  });
  const powerState = gauge({
    name: "idrac_guardian_power_state",
    help: "Current chassis power state",
    labelNames: ["state"],
    registers: [register]
  });
  const temperature = gauge({
    name: "idrac_guardian_temperature_celsius",
    help: "Temperature sensor reading in degrees Celsius",
    labelNames: ["name", "entity", "status"],
    registers: [register]
  });
  const temperatureThreshold = gauge({
    name: "idrac_guardian_temperature_threshold_celsius",
    help: "Configured temperature thresholds in degrees Celsius",
    labelNames: ["threshold"],
    registers: [register]
  });
  const fanSpeed = gauge({
    name: "idrac_guardian_fan_speed_rpm",
    help: "Fan speed sensor reading in revolutions per minute",
    labelNames: ["name", "entity", "status"],
    registers: [register]
  });
  const power = gauge({
    name: "idrac_guardian_power_watts",
    help: "DCMI power reading in watts",
    labelNames: ["reading"],
    registers: [register]
  });
  const sensorReading = gauge({
    name: "idrac_guardian_sensor_reading",
    help: "Numeric reading from current and power supply sensors",
    labelNames: ["group", "name", "unit", "entity", "status"],
    registers: [register]
  });

  return {
    contentType: register.contentType,
    async render() {
      update(monitor.getState());
      return register.metrics();
    }
  };

  function update(state) {
    const snapshot = state.snapshot || null;
    const hasSnapshot = Boolean(snapshot);
    const lastUpdatedSeconds = toUnixSeconds(state.lastSuccessfulAt || (!state.lastError ? state.lastUpdatedAt : null));
    const lastSafetyActionSeconds = toUnixSeconds(state.lastSafetyActionAt);

    snapshotAvailable.set(hasSnapshot ? 1 : 0);
    collectionSuccess.set(hasSnapshot && !state.lastError ? 1 : 0);
    collectionError.set(state.lastError ? 1 : 0);
    monitorEnabled.set(state.enabled ? 1 : 0);
    monitorInterval.set(finiteOrZero(monitor.config.monitorIntervalMs) / 1000);
    coolSamples.set(finiteOrZero(state.coolSamples));
    quietResumeSamples.set(finiteOrZero(state.quietResumeSamples));
    quietCooling.set(state.quietCooling ? 1 : 0);

    lastCollectionTimestamp.reset();
    if (lastUpdatedSeconds !== null) {
      lastCollectionTimestamp.set(lastUpdatedSeconds);
    }

    lastSafetyActionTimestamp.reset();
    if (lastSafetyActionSeconds !== null) {
      lastSafetyActionTimestamp.set(lastSafetyActionSeconds);
    }

    controlInfo.reset();
    controlInfo.set({
      strategy: state.strategy || "unknown",
      mode: state.mode || "unknown"
    }, 1);

    fanLimit.reset();
    if (Number.isFinite(state.appliedFanPercent)) {
      fanLimit.set(state.appliedFanPercent);
    }

    powerState.reset();
    powerState.set({ state: snapshot?.power?.state || "unknown" }, 1);

    temperature.reset();
    for (const reading of normalizeReadings(snapshot?.temperatures)) {
      setSensor(temperature, reading);
    }

    temperatureThreshold.reset();
    setValue(temperatureThreshold, { threshold: "cool_entry" }, monitor.config.coolEntryTempC);
    setValue(temperatureThreshold, { threshold: "release" }, monitor.config.releaseTempC);
    setValue(temperatureThreshold, { threshold: "critical" }, monitor.config.criticalTempC);
    setValue(temperatureThreshold, { threshold: "quiet_release" }, monitor.config.quietReleaseTempC);
    setValue(temperatureThreshold, { threshold: "quiet_resume" }, monitor.config.quietResumeTempC);

    fanSpeed.reset();
    for (const reading of normalizeReadings(snapshot?.fans)) {
      setSensor(fanSpeed, reading);
    }

    power.reset();
    const dcmiPower = snapshot?.dcmiPower;
    if (dcmiPower && !dcmiPower.error) {
      setValue(power, { reading: "instant" }, dcmiPower.instantWatts);
      setValue(power, { reading: "minimum" }, dcmiPower.minWatts);
      setValue(power, { reading: "maximum" }, dcmiPower.maxWatts);
      setValue(power, { reading: "average" }, dcmiPower.averageWatts);
    }

    sensorReading.reset();
    setGenericSensors("current", snapshot?.currentSensors);
    setGenericSensors("power_supply", snapshot?.powerSupplies);
  }

  function setGenericSensors(group, readings) {
    for (const reading of normalizeReadings(readings)) {
      setValue(sensorReading, {
        group,
        name: reading.name || "unknown",
        unit: reading.units || "",
        entity: reading.entity || "",
        status: reading.status || "unknown"
      }, reading.value);
    }
  }
}

function gauge(options) {
  return new Gauge(options);
}

function setSensor(metric, reading) {
  setValue(metric, {
    name: reading.name || "unknown",
    entity: reading.entity || "",
    status: reading.status || "unknown"
  }, reading.value);
}

function setValue(metric, labels, value) {
  if (Number.isFinite(value)) {
    metric.set(labels, value);
  }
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

function finiteOrZero(value) {
  return Number.isFinite(value) ? value : 0;
}

function toUnixSeconds(value) {
  if (!value) {
    return null;
  }

  const milliseconds = Date.parse(value);
  return Number.isFinite(milliseconds) ? milliseconds / 1000 : null;
}
