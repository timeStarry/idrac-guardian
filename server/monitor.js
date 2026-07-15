export class FanMonitor {
  constructor({ ipmi, config, store }) {
    this.ipmi = ipmi;
    this.config = config;
    this.store = store;
    this.timer = null;
    this.tickInFlight = null;
    this.state = {
      enabled: config.autoStartMonitor,
      strategy: config.autoStartMonitor ? "night" : "off",
      mode: "unknown",
      appliedFanPercent: null,
      lastReason: "Starting monitor",
      lastError: null,
      lastUpdatedAt: null,
      lastSuccessfulAt: null,
      lastSafetyActionAt: null,
      coolSamples: 0,
      quietResumeSamples: 0,
      quietCooling: false,
      snapshot: null
    };
  }

  start() {
    if (this.timer) {
      return;
    }

    this.timer = setInterval(() => {
      this.tick().catch((error) => {
        this.state.lastError = error.message;
        this.state.lastUpdatedAt = new Date().toISOString();
      });
    }, this.config.monitorIntervalMs);

    this.tick().catch((error) => {
      this.state.lastError = error.message;
      this.state.lastUpdatedAt = new Date().toISOString();
    });
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async setEnabled(enabled) {
    await this.setStrategy(Boolean(enabled) ? "night" : "off");
  }

  setConfig(config) {
    this.config = config;
  }

  async setStrategy(strategy) {
    const allowed = new Set(["off", "night", "quiet", "manual"]);
    if (!allowed.has(strategy)) {
      throw new Error(`unsupported strategy: ${strategy}`);
    }

    const previousMode = this.state.mode;
    const leavingManagedMode =
      (previousMode === "manual-night" && strategy !== "night") ||
      (previousMode === "manual-quiet" && strategy !== "quiet") ||
      (previousMode === "manual" && strategy !== "manual");
    const shouldRelease =
      strategy === "off"
        ? previousMode !== "auto"
        : leavingManagedMode;
    const reason = shouldRelease
      ? `Strategy changed to ${strategy}; fan control returned to auto`
      : `Strategy changed to ${strategy}`;

    if (shouldRelease) {
      await this.releaseToAuto(reason);
    }

    this.state.strategy = strategy;
    this.state.enabled = strategy === "night" || strategy === "quiet";
    this.state.coolSamples = 0;
    this.state.quietResumeSamples = 0;
    this.state.quietCooling = false;
    this.state.lastReason = reason;
    if (this.state.enabled) {
      this.start();
    }
  }

  getState() {
    return structuredClone(this.state);
  }

  async tick() {
    if (this.tickInFlight) {
      return this.tickInFlight;
    }

    this.tickInFlight = this.collect().finally(() => {
      this.tickInFlight = null;
    });

    return this.tickInFlight;
  }

  async collect() {
    const snapshot = await this.ipmi.getSnapshot();
    const maxTemp = maxTemperature(snapshot.temperatures);
    const now = new Date();
    const isNight = isWithinNightWindow(now, this.config.nightStartHour, this.config.nightEndHour);

    this.state.snapshot = snapshot;
    this.state.lastUpdatedAt = now.toISOString();
    this.state.lastSuccessfulAt = this.state.lastUpdatedAt;
    this.state.lastError = null;
    this.store.record({
      snapshot,
      mode: this.state.mode,
      appliedFanPercent: this.state.appliedFanPercent,
      capturedAt: this.state.lastUpdatedAt
    });
    this.store.prune({ days: 30 });

    if (maxTemp === null) {
      await this.releaseToAuto("No temperature readings available");
      return;
    }

    if (this.state.strategy === "manual") {
      this.state.coolSamples = 0;
      this.state.lastReason = this.state.appliedFanPercent
        ? `Manual fan limit active at ${this.state.appliedFanPercent}%`
        : "Manual control selected";
      return;
    }

    if (this.state.strategy === "quiet") {
      await this.applyQuietStrategy(maxTemp);
      return;
    }

    if (maxTemp >= this.config.releaseTempC) {
      await this.releaseToAuto(`Temperature ${maxTemp}C reached release threshold`);
      return;
    }

    if (!this.state.enabled) {
      this.state.coolSamples = 0;
      this.state.lastReason = "Night automation disabled; safety monitoring active";
      return;
    }

    if (!isNight) {
      this.state.coolSamples = 0;
      if (this.state.mode === "manual-night" || this.state.mode === "manual-quiet" || this.state.mode === "unknown") {
        await this.releaseToAuto("Outside night window");
        return;
      }

      this.state.lastReason = "Monitoring in daytime window";
      return;
    }

    if (maxTemp <= this.config.coolEntryTempC) {
      this.state.coolSamples += 1;
    } else {
      this.state.coolSamples = 0;
      this.state.lastReason = `Night window active, waiting for cooler temperatures (${maxTemp}C)`;
      return;
    }

    if (this.state.coolSamples < this.config.coolRequiredSamples) {
      this.state.lastReason = `Night window active, collecting cool samples ${this.state.coolSamples}/${this.config.coolRequiredSamples}`;
      return;
    }

    if (this.state.mode !== "manual-night" || this.state.appliedFanPercent !== this.config.nightFanPercent) {
      await this.ipmi.setFanPercent(this.config.nightFanPercent);
      this.state.mode = "manual-night";
      this.state.appliedFanPercent = this.config.nightFanPercent;
      this.state.lastReason = `Night fan limit applied at ${this.config.nightFanPercent}%`;
      return;
    }

    this.state.lastReason = `Night fan limit active at ${this.config.nightFanPercent}%`;
  }

  async applyQuietStrategy(maxTemp) {
    if (maxTemp >= this.config.quietReleaseTempC) {
      this.state.quietCooling = true;
      this.state.quietResumeSamples = 0;
      if (this.state.mode !== "auto") {
        await this.releaseToAuto(`Quiet strategy cooling at ${maxTemp}C`);
        this.state.quietCooling = true;
        return;
      }

      this.state.coolSamples = 0;
      this.state.lastReason = `Quiet strategy cooling, waiting below ${this.config.quietResumeTempC}C (${maxTemp}C)`;
      return;
    }

    if (this.state.quietCooling) {
      if (maxTemp <= this.config.quietResumeTempC) {
        this.state.quietResumeSamples += 1;
      } else {
        this.state.quietResumeSamples = 0;
        this.state.lastReason = `Quiet strategy cooling, waiting below ${this.config.quietResumeTempC}C (${maxTemp}C)`;
        return;
      }

      if (this.state.quietResumeSamples < this.config.quietResumeRequiredSamples) {
        this.state.lastReason = `Quiet strategy cooling, collecting resume samples ${this.state.quietResumeSamples}/${this.config.quietResumeRequiredSamples}`;
        return;
      }
    }

    this.state.quietCooling = false;
    this.state.quietResumeSamples = 0;

    if (this.state.mode !== "manual-quiet" || this.state.appliedFanPercent !== this.config.quietFanPercent) {
      await this.ipmi.setFanPercent(this.config.quietFanPercent);
      this.state.mode = "manual-quiet";
      this.state.appliedFanPercent = this.config.quietFanPercent;
      this.state.lastReason = `Quiet fan limit applied at ${this.config.quietFanPercent}%`;
      return;
    }

    this.state.lastReason = `Quiet fan limit active at ${this.config.quietFanPercent}%`;
  }

  async applyManual(percent, reason = "Manual fan limit applied") {
    await this.ipmi.setFanPercent(percent);
    this.state.strategy = "manual";
    this.state.enabled = false;
    this.state.mode = "manual";
    this.state.appliedFanPercent = percent;
    this.state.lastReason = `${reason}: ${percent}%`;
    this.state.lastSafetyActionAt = new Date().toISOString();
  }

  async releaseToAuto(reason = "Fan control returned to automatic mode") {
    await this.ipmi.setFanAuto();
    this.state.mode = "auto";
    this.state.appliedFanPercent = null;
    this.state.coolSamples = 0;
    this.state.quietResumeSamples = 0;
    this.state.lastReason = reason;
    this.state.lastSafetyActionAt = new Date().toISOString();
  }
}

function maxTemperature(temperatures) {
  const values = temperatures
    .map((reading) => reading.value)
    .filter((value) => Number.isFinite(value));

  if (values.length === 0) {
    return null;
  }

  return Math.max(...values);
}

function isWithinNightWindow(date, startHour, endHour) {
  const hour = date.getHours();
  if (startHour === endHour) {
    return true;
  }

  if (startHour < endHour) {
    return hour >= startHour && hour < endHour;
  }

  return hour >= startHour || hour < endHour;
}
