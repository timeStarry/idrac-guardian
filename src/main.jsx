import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Slider } from "@base-ui/react/slider";
import { Tabs } from "@base-ui/react/tabs";
import "./styles.css";

const fanStrategies = [
  {
    value: "off",
    label: "系统控制",
    eyebrow: "iDRAC Auto",
    summary: "由 iDRAC 原生热管理接管风扇曲线。"
  },
  {
    value: "night",
    label: "夜间模式",
    eyebrow: "Scheduled Quiet",
    summary: "在夜间窗口和低温条件同时满足后，自动限制风扇转速。"
  },
  {
    value: "quiet",
    label: "激进静音",
    eyebrow: "Aggressive Quiet",
    summary: "优先降低噪音，温度达到阈值后立即交还 iDRAC 自动降温。"
  },
  {
    value: "manual",
    label: "手动控制",
    eyebrow: "Manual Override",
    summary: "由你指定固定风扇限制，适合短时调试和验证。"
  }
];

const api = async (path, options = {}) => {
  const response = await fetch(path, {
    headers: { "Content-Type": "application/json" },
    ...options
  });

  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.error || response.statusText);
  }

  return response.json();
};

function App() {
  const [status, setStatus] = useState(null);
  const [config, setConfig] = useState(null);
  const [fanPercent, setFanPercent] = useState(20);
  const [history, setHistory] = useState([]);
  const [historyHours, setHistoryHours] = useState(24);
  const [activeTab, setActiveTab] = useState("overview");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const load = async () => {
    const [nextConfig, nextStatus, nextHistory] = await Promise.all([
      api("/api/config"),
      api("/api/status"),
      api(`/api/history?hours=${historyHours}`)
    ]);
    setConfig(nextConfig);
    setStatus(nextStatus);
    setHistory(nextHistory.samples || []);
    setFanPercent(nextStatus.appliedFanPercent || nextConfig.nightFanPercent);
  };

  const loadExtended = async () => {
    const extended = await api("/api/extended");
    setStatus((current) => {
      if (!current) {
        return current;
      }

      return {
        ...current,
        snapshot: {
          ...(current.snapshot || {}),
          fru: extended.fru,
          statusSensors: extended.statusSensors,
          selEntries: extended.selEntries,
          extendedUpdatedAt: extended.updatedAt,
          extendedError: extended.error,
          extendedStale: extended.stale
        }
      };
    });
  };

  useEffect(() => {
    load()
      .then(() => loadExtended().catch((err) => setError(`扩展信息读取失败：${err.message}`)))
      .catch((err) => setError(err.message));
    const id = setInterval(() => {
      Promise.all([
        api("/api/status"),
        api(`/api/history?hours=${historyHours}`)
      ])
        .then(([nextStatus, nextHistory]) => {
          setStatus((current) => mergeStatus(current, nextStatus));
          setHistory(nextHistory.samples || []);
        })
        .catch((err) => setError(err.message));
    }, config?.monitorIntervalMs || 10000);

    return () => clearInterval(id);
  }, [historyHours, config?.monitorIntervalMs]);

  const run = async (fn) => {
    setBusy(true);
    setError("");
    try {
      const next = await fn();
      if (next && next.mode !== undefined) {
        setStatus((current) => mergeStatus(current, next));
      } else if (next !== undefined) {
        await load();
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const updateConfig = (nextConfig) => {
    setConfig(nextConfig);
    setFanPercent((current) => status?.appliedFanPercent || current || nextConfig.nightFanPercent);
  };

  if (!status || !config) {
    return <main className="shell loading">正在读取 iDRAC 状态...</main>;
  }

  const snapshot = status.snapshot || {};
  const maxTemp = maxTemperature(snapshot.temperatures || []);
  const hottest = hottestTemperature(snapshot.temperatures || []);
  const powerState = snapshot.power?.state || "unknown";
  const currentWatts = currentPowerWatts(snapshot);
  const fans = snapshot.fans || [];
  const temps = snapshot.temperatures || [];
  const avgFan = average(fans.map((fan) => fan.value));
  const fru = snapshot.fru || {};
  const extendedStatus = snapshot.extendedError
    ? `扩展信息读取失败：${snapshot.extendedError}`
    : snapshot.extendedUpdatedAt
      ? `扩展信息 ${formatTime(snapshot.extendedUpdatedAt)}`
      : "扩展信息后台读取中";
  const activeReleaseTemp = status.strategy === "quiet" ? config.quietReleaseTempC : config.releaseTempC;

  return (
    <main className="shell">
      <header className="topbar">
        <div>
          <p className="eyebrow">{fru.productSerial || "Dell R730xd"}</p>
          <h1>服务器控制台</h1>
        </div>
        <div className={`status-pill ${status.mode}`}>
          <span />
          {modeLabel(status.mode)}
        </div>
      </header>

      {error && <div className="alert">{error}</div>}

      <section className="overview">
        <Metric label="电源" value={powerLabel(powerState)} detail={snapshot.power?.raw} />
        <Metric label="功耗" value={currentWatts === null ? "无数据" : `${currentWatts} W`} detail={snapshot.dcmiPower?.state ? `DCMI ${snapshot.dcmiPower.state}` : "Pwr Consumption"} />
        <Metric label="最高温度" value={maxTemp === null ? "无数据" : `${maxTemp}℃`} detail={hottest?.name || "无读数"} tone={maxTemp >= activeReleaseTemp ? "hot" : "ok"} />
        <Metric label="平均风扇" value={avgFan === null ? "无数据" : `${avgFan} RPM`} detail={status.appliedFanPercent ? `限制 ${status.appliedFanPercent}%` : strategySummary(status.strategy, config)} />
      </section>

      <Tabs.Root value={activeTab} onValueChange={setActiveTab} className="tabs-root">
        <Tabs.List className="tabs-list">
          <Tabs.Tab value="overview" className="tab">概览</Tabs.Tab>
          <Tabs.Tab value="thermal" className="tab">散热</Tabs.Tab>
          <Tabs.Tab value="power" className="tab">电源</Tabs.Tab>
          <Tabs.Tab value="hardware" className="tab">硬件</Tabs.Tab>
          <Tabs.Tab value="events" className="tab">事件</Tabs.Tab>
        </Tabs.List>

        <Tabs.Panel value="overview">
          <section className="panel">
            <div className="section-title">
              <h2>趋势记录</h2>
              <HistoryRange value={historyHours} onChange={setHistoryHours} />
            </div>
            <div className="chart-grid">
              <LineChart
                title="温度"
                unit="℃"
                rows={history}
                series={[
                  { key: "maxTempC", label: "最高", color: "#d14b4b" },
                  { key: "inletTempC", label: "进风", color: "#1f7a5a" },
                  { key: "exhaustTempC", label: "排风", color: "#b96b16" }
                ]}
              />
              <LineChart
                title="功耗"
                unit="W"
                rows={history}
                series={[
                  { key: "powerWatts", label: "实时", color: "#5a7cbe" }
                ]}
              />
            </div>
          </section>

          <section className="panel">
            <div className="section-title">
              <h2>当前状态</h2>
              <span className="muted">{formatTime(status.lastUpdatedAt)}</span>
            </div>
            <div className="facts-grid">
              <PolicyRow label="型号" value={fru.productName || "PowerEdge R730xd"} />
              <PolicyRow label="序列号" value={fru.productSerial || "-"} />
              <PolicyRow label="自动策略" value={strategyLabel(status.strategy)} />
              <PolicyRow label="最近动作" value={reasonLabel(status.lastReason)} />
              <PolicyRow label="iDRAC 目标" value={`${config.idracUser}@${config.idracHost}`} />
            </div>
          </section>
        </Tabs.Panel>

        <Tabs.Panel value="thermal">
          <section className="panel grid-two">
            <FanControl status={status} config={config} fanPercent={fanPercent} setFanPercent={setFanPercent} busy={busy} run={run} updateConfig={updateConfig} />
            <div className="policy">
              <h2>保护策略</h2>
              <div className="policy-group">
                <h3>夜间策略</h3>
                <PolicyRow label="夜间窗口" value={`${hour(config.nightStartHour)} - ${hour(config.nightEndHour)}`} />
                <PolicyRow label="风扇限制" value={`${config.nightFanPercent}%`} />
                <PolicyRow label="进入温度" value={`连续 ${config.coolRequiredSamples} 次 <= ${config.coolEntryTempC}℃`} />
                <PolicyRow label="释放阈值" value={`>= ${config.releaseTempC}℃`} />
              </div>
              <div className="policy-group">
                <h3>激进静音策略</h3>
                <PolicyRow label="日常风扇限制" value={`${config.quietFanPercent}%`} />
                <PolicyRow label="恢复降温" value={`>= ${config.quietReleaseTempC}℃`} />
                <PolicyRow label="继续静音" value={`连续 ${config.quietResumeRequiredSamples} 次 <= ${config.quietResumeTempC}℃`} />
              </div>
            </div>
          </section>

          <section className="panel">
            <div className="section-title">
              <h2>散热趋势</h2>
              <HistoryRange value={historyHours} onChange={setHistoryHours} />
            </div>
            <div className="chart-grid">
              <LineChart
                title="温度"
                unit="℃"
                rows={history}
                series={[
                  { key: "maxTempC", label: "最高", color: "#d14b4b" },
                  { key: "inletTempC", label: "进风", color: "#1f7a5a" },
                  { key: "exhaustTempC", label: "排风", color: "#b96b16" }
                ]}
              />
              <LineChart
                title="风扇"
                unit="RPM"
                rows={history}
                series={[
                  { key: "avgFanRpm", label: "平均", color: "#1f7a5a" },
                  { key: "minFanRpm", label: "最低", color: "#5a7cbe" },
                  { key: "maxFanRpm", label: "最高", color: "#b96b16" }
                ]}
              />
            </div>
          </section>

          <section className="tables">
            <ReadingTable title="风扇" rows={fans} />
            <ReadingTable title="温度" rows={temps} />
          </section>
        </Tabs.Panel>

        <Tabs.Panel value="power">
          <section className="panel grid-two">
            <div>
              <div className="section-title">
                <h2>电源操作</h2>
                <span className="muted">谨慎操作</span>
              </div>
              <div className="button-row">
                <button disabled={busy} className="secondary" onClick={() => run(() => api("/api/power", {
                  method: "POST",
                  body: JSON.stringify({ action: "on" })
                }))}>开机</button>
                <button disabled={busy} className="secondary" onClick={() => run(() => api("/api/power", {
                  method: "POST",
                  body: JSON.stringify({ action: "soft" })
                }))}>软关机</button>
                <button disabled={busy} className="danger" onClick={() => run(() => api("/api/power", {
                  method: "POST",
                  body: JSON.stringify({ action: "reset" })
                }))}>重启</button>
              </div>
            </div>
            <div className="policy">
              <h2>功耗读数</h2>
              <PolicyRow label="实时功耗" value={currentWatts === null ? "无数据" : `${currentWatts} W`} />
              <PolicyRow label="采样最小" value={formatWatts(snapshot.dcmiPower?.minWatts)} />
              <PolicyRow label="采样最大" value={formatWatts(snapshot.dcmiPower?.maxWatts)} />
              <PolicyRow label="采样平均" value={formatWatts(snapshot.dcmiPower?.averageWatts)} />
              <PolicyRow label="读数状态" value={snapshot.dcmiPower?.state || "-"} />
            </div>
          </section>

          <section className="tables">
            <ReadingTable title="电源供应" rows={snapshot.powerSupplies || []} />
            <ReadingTable title="电流与功耗" rows={snapshot.currentSensors || []} />
          </section>
        </Tabs.Panel>

        <Tabs.Panel value="hardware">
          <section className="panel">
            <div className="section-title">
              <h2>设备信息</h2>
              <div className="title-actions">
                <span className="muted">{extendedStatus}</span>
                <button disabled={busy} className="secondary" onClick={() => run(() => loadExtended())}>刷新详情</button>
              </div>
            </div>
            <div className="facts-grid">
              <PolicyRow label="产品" value={fru.productName || "-"} />
              <PolicyRow label="厂商" value={fru.productManufacturer || fru.boardMfg || "-"} />
              <PolicyRow label="序列号" value={fru.productSerial || "-"} />
              <PolicyRow label="主板序列号" value={fru.boardSerial || "-"} />
              <PolicyRow label="主板料号" value={fru.boardPartNumber || "-"} />
              <PolicyRow label="制造日期" value={fru.boardMfgDate || "-"} />
            </div>
          </section>

          <section className="tables">
            <ReadingTable title="处理器与内存状态" rows={pickStatusRows(snapshot.statusSensors, [/Presence/i, /Status/i, /ECC/i, /Memory/i, /CPU/i])} />
            <ReadingTable title="背板、线缆与外设" rows={pickStatusRows(snapshot.statusSensors, [/BP/i, /Cable/i, /Drive/i, /NIC/i, /Battery/i, /Riser/i])} />
          </section>
        </Tabs.Panel>

        <Tabs.Panel value="events">
          <section className="panel">
            <div className="section-title">
              <h2>最近 SEL 事件</h2>
              <div className="title-actions">
                <span className="muted">{extendedStatus}</span>
                <button disabled={busy} className="secondary" onClick={() => run(() => loadExtended())}>刷新事件</button>
              </div>
            </div>
            <EventList rows={snapshot.selEntries || []} />
          </section>
        </Tabs.Panel>
      </Tabs.Root>
    </main>
  );
}

function FanControl({ status, config, fanPercent, setFanPercent, busy, run, updateConfig }) {
  const strategy = status.strategy || (status.enabled ? "night" : "off");
  const [editingNight, setEditingNight] = useState(false);
  const [nightDraft, setNightDraft] = useState(() => nightPolicyFromConfig(config));

  useEffect(() => {
    if (!editingNight) {
      setNightDraft(nightPolicyFromConfig(config));
    }
  }, [config, editingNight]);

  const saveNightPolicy = async () => {
    const nextConfig = await api("/api/policy/night", {
      method: "POST",
      body: JSON.stringify(nightDraft)
    });
    updateConfig(nextConfig);
    setEditingNight(false);
  };

  return (
    <div>
      <div className="section-title">
        <h2>风扇控制</h2>
        <span className="muted">{strategyLabel(strategy)}</span>
      </div>

      <div className="strategy-grid" aria-label="风扇控制模式">
        {fanStrategies.map((item) => (
          <button
            key={item.value}
            disabled={busy}
            className={`strategy-card ${strategy === item.value ? "active" : ""}`}
            onClick={() => run(() => api("/api/strategy", {
              method: "POST",
              body: JSON.stringify({ strategy: item.value })
            }))}
          >
            <span>{item.eyebrow}</span>
            <strong>{item.label}</strong>
            <em>{item.summary}</em>
          </button>
        ))}
      </div>

      <div className="mode-panel">
        <div className="mode-copy">
          <span>当前模式</span>
          <strong>{strategyLabel(strategy)}</strong>
          <p>{strategyDescription(strategy, config)}</p>
        </div>

        {strategy === "night" && (
          <NightPolicyEditor
            config={config}
            draft={nightDraft}
            setDraft={setNightDraft}
            editing={editingNight}
            setEditing={setEditingNight}
            busy={busy}
            run={run}
            onSave={saveNightPolicy}
          />
        )}

        {strategy === "quiet" && (
          <div className="policy-list compact">
            <PolicyRow label="静音风扇限制" value={`${config.quietFanPercent}%`} />
            <PolicyRow label="保护释放温度" value={`>= ${config.quietReleaseTempC}℃`} />
            <PolicyRow label="恢复静音条件" value={`连续 ${config.quietResumeRequiredSamples} 次 <= ${config.quietResumeTempC}℃`} />
          </div>
        )}

        {strategy === "off" && (
          <div className="policy-list compact">
            <PolicyRow label="控制权" value="iDRAC 自动热管理" />
            <PolicyRow label="服务动作" value="仅监控并记录，不主动压低风扇" />
          </div>
        )}

        {strategy === "manual" && (
          <ManualFanControl
            fanPercent={fanPercent}
            setFanPercent={setFanPercent}
            busy={busy}
            run={run}
          />
        )}

        <div className="button-row">
          <button disabled={busy} className="secondary" onClick={() => run(() => api("/api/fans/auto", { method: "POST" }))}>恢复自动风扇</button>
          <button disabled={busy} className="secondary" onClick={() => run(() => api("/api/refresh", { method: "POST" }))}>立即刷新</button>
        </div>
      </div>
    </div>
  );
}

function NightPolicyEditor({ config, draft, setDraft, editing, setEditing, busy, run, onSave }) {
  const update = (key, value) => {
    setDraft((current) => ({
      ...current,
      [key]: Number(value)
    }));
  };

  return (
    <div className="policy-editor">
      <div className="editor-head">
        <div>
          <span>夜间策略参数</span>
          <strong>{hour(config.nightStartHour)} - {hour(config.nightEndHour)}</strong>
        </div>
        <div className="button-row">
          {!editing && (
            <button disabled={busy} className="secondary" onClick={() => setEditing(true)}>编辑参数</button>
          )}
          {editing && (
            <>
              <button disabled={busy} className="secondary" onClick={() => {
                setDraft(nightPolicyFromConfig(config));
                setEditing(false);
              }}>取消</button>
              <button disabled={busy} onClick={() => run(onSave)}>保存参数</button>
            </>
          )}
        </div>
      </div>

      <div className="form-grid">
        <NumberField label="开始时间" suffix="时" min={0} max={23} value={draft.nightStartHour} disabled={!editing || busy} onChange={(value) => update("nightStartHour", value)} />
        <NumberField label="结束时间" suffix="时" min={0} max={23} value={draft.nightEndHour} disabled={!editing || busy} onChange={(value) => update("nightEndHour", value)} />
        <NumberField label="进入温度" suffix="℃" min={20} max={70} value={draft.coolEntryTempC} disabled={!editing || busy} onChange={(value) => update("coolEntryTempC", value)} />
        <NumberField label="释放温度" suffix="℃" min={30} max={85} value={draft.releaseTempC} disabled={!editing || busy} onChange={(value) => update("releaseTempC", value)} />
        <NumberField label="风扇限制" suffix="%" min={10} max={60} value={draft.nightFanPercent} disabled={!editing || busy} onChange={(value) => update("nightFanPercent", value)} />
        <NumberField label="进入防抖" suffix="次" min={1} max={30} value={draft.coolRequiredSamples} disabled={!editing || busy} onChange={(value) => update("coolRequiredSamples", value)} />
      </div>

      <p className="editor-note">夜间模式仅在时间窗口内生效；达到进入温度并满足连续样本数后才会限制风扇，达到释放温度会立即交还 iDRAC 自动控制。</p>
    </div>
  );
}

function ManualFanControl({ fanPercent, setFanPercent, busy, run }) {
  return (
    <div className="manual-control">
      <div className="slider-head">
        <span>目标风扇限制</span>
        <strong>{fanPercent}%</strong>
      </div>
      <Slider.Root
        value={fanPercent}
        min={10}
        max={60}
        step={5}
        onValueChange={(value) => setFanPercent(Array.isArray(value) ? value[0] : value)}
        className="slider"
      >
        <Slider.Control className="slider-control">
          <Slider.Track className="slider-track">
            <Slider.Indicator className="slider-indicator" />
            <Slider.Thumb aria-label="Fan percent" className="slider-thumb" />
          </Slider.Track>
        </Slider.Control>
      </Slider.Root>

      <div className="button-row">
        <button disabled={busy} onClick={() => run(() => api("/api/fans/manual", {
          method: "POST",
          body: JSON.stringify({ percent: fanPercent })
        }))}>应用手动限制</button>
      </div>
    </div>
  );
}

function NumberField({ label, suffix, value, min, max, disabled, onChange }) {
  return (
    <label className="field">
      <span>{label}</span>
      <div>
        <input
          type="number"
          min={min}
          max={max}
          value={value}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value)}
        />
        <em>{suffix}</em>
      </div>
    </label>
  );
}

function Metric({ label, value, detail, tone }) {
  return (
    <article className={`metric ${tone || ""}`}>
      <span>{label}</span>
      <strong>{value}</strong>
      <p>{detail || "-"}</p>
    </article>
  );
}

function PolicyRow({ label, value }) {
  return (
    <div className="policy-row">
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

function ReadingTable({ title, rows }) {
  const safeRows = normalizeMaybeRows(rows);
  return (
    <section className="panel">
      <div className="section-title">
        <h2>{title}</h2>
        <span className="muted">{safeRows.length} 项读数</span>
      </div>
      <div className="reading-list">
        {safeRows.map((row, index) => (
          <div className="reading" key={`${title}-${row.name}-${row.entity}-${index}`}>
            <span>{row.name}</span>
            <strong>{formatReading(row)}</strong>
            <em>{row.status}</em>
          </div>
        ))}
        {safeRows.length === 0 && <p className="empty">暂无读数。</p>}
      </div>
    </section>
  );
}

function EventList({ rows }) {
  const safeRows = Array.isArray(rows) ? rows : rows?.value || [];
  if (safeRows.length === 0) {
    return <p className="empty">暂无事件。</p>;
  }

  return (
    <div className="event-list">
      {safeRows.map((row, index) => (
        <div className="event-row" key={`${row.id}-${index}`}>
          <span>{row.date} {row.time}</span>
          <strong>{row.sensor}</strong>
          <p>{row.message || row.raw}</p>
        </div>
      ))}
    </div>
  );
}

function HistoryRange({ value, onChange }) {
  return (
    <div className="segmented" aria-label="历史时间范围">
      {[6, 24, 72].map((hours) => (
        <button key={hours} className={value === hours ? "active" : ""} onClick={() => onChange(hours)}>
          {hours}小时
        </button>
      ))}
    </div>
  );
}

function maxTemperature(temperatures) {
  const values = temperatures.map((temp) => temp.value).filter(Number.isFinite);
  return values.length ? Math.max(...values) : null;
}

function hottestTemperature(temperatures) {
  return temperatures
    .filter((temp) => Number.isFinite(temp.value))
    .sort((a, b) => b.value - a.value)[0] || null;
}

function currentPowerWatts(snapshot) {
  if (Number.isFinite(snapshot.dcmiPower?.instantWatts)) {
    return snapshot.dcmiPower.instantWatts;
  }

  const reading = normalizeMaybeRows(snapshot.currentSensors).find((item) => /pwr consumption/i.test(item.name));
  return Number.isFinite(reading?.value) ? reading.value : null;
}

function formatReading(row) {
  if (row.value === null || row.value === undefined) {
    return row.units || row.raw;
  }

  if (row.units === "degrees C") {
    return `${row.value} ℃`;
  }

  return `${row.value} ${row.units}`;
}

function formatWatts(value) {
  return Number.isFinite(value) ? `${value} W` : "-";
}

function formatTime(value) {
  if (!value) {
    return "从未";
  }

  return new Date(value).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit"
  });
}

function hour(value) {
  return `${String(value).padStart(2, "0")}:00`;
}

function nightPolicyFromConfig(config) {
  return {
    nightStartHour: config.nightStartHour,
    nightEndHour: config.nightEndHour,
    nightFanPercent: config.nightFanPercent,
    coolEntryTempC: config.coolEntryTempC,
    releaseTempC: config.releaseTempC,
    coolRequiredSamples: config.coolRequiredSamples
  };
}

function powerLabel(value) {
  if (value === "on") {
    return "已开机";
  }

  if (value === "off") {
    return "已关机";
  }

  return "未知";
}

function strategyLabel(value) {
  const labels = {
    off: "系统控制",
    night: "夜间模式",
    quiet: "激进静音",
    manual: "手动控制"
  };

  return labels[value] || "未知";
}

function strategySummary(value, config) {
  if (value === "quiet") {
    return `激进静音 ${config.quietFanPercent}% / ${config.quietReleaseTempC}℃→${config.quietResumeTempC}℃`;
  }

  if (value === "night") {
    return `夜间模式 ${config.nightFanPercent}%`;
  }

  return "iDRAC 自动控制";
}

function strategyDescription(value, config) {
  if (value === "quiet") {
    return `持续尝试维持 ${config.quietFanPercent}% 风扇；最高温度达到 ${config.quietReleaseTempC}℃ 后立即恢复自动降温，连续 ${config.quietResumeRequiredSamples} 次低于 ${config.quietResumeTempC}℃ 后继续静音。`;
  }

  if (value === "night") {
    return `在 ${hour(config.nightStartHour)} - ${hour(config.nightEndHour)} 内，当温度连续 ${config.coolRequiredSamples} 次不高于 ${config.coolEntryTempC}℃ 时，将风扇限制到 ${config.nightFanPercent}%；达到 ${config.releaseTempC}℃ 会立即恢复 iDRAC 自动控制。`;
  }

  if (value === "manual") {
    return "手动控制会保持你指定的风扇限制，适合短时调试；退出该模式时会恢复 iDRAC 自动控制。";
  }

  return "系统控制模式不主动压低风扇，由 iDRAC 根据硬件温度自行调节。服务仍会持续采样和记录趋势。";
}

function modeLabel(value) {
  const labels = {
    auto: "自动",
    manual: "手动",
    "manual-night": "夜间限制",
    "manual-quiet": "激进静音",
    unknown: "未知"
  };

  return labels[value] || value;
}

function reasonLabel(value) {
  if (!value) {
    return "-";
  }

  const replacements = [
    [/Starting monitor/i, "监控启动中"],
    [/Monitor enabled/i, "夜间自动化已启用"],
    [/Monitor disabled/i, "夜间自动化已关闭"],
    [/Strategy changed to off; fan control returned to auto/i, "已关闭自动策略，并恢复 iDRAC 自动风扇"],
    [/Strategy changed to night; fan control returned to auto/i, "已切换到夜间策略，并恢复 iDRAC 自动风扇"],
    [/Strategy changed to quiet; fan control returned to auto/i, "已切换到激进静音策略，并恢复 iDRAC 自动风扇"],
    [/Strategy changed to manual; fan control returned to auto/i, "已切换到手动控制，并恢复 iDRAC 自动风扇"],
    [/Strategy changed to off/i, "已切换到系统控制"],
    [/Strategy changed to night/i, "已切换到夜间模式"],
    [/Strategy changed to quiet/i, "已切换到激进静音策略"],
    [/Strategy changed to manual/i, "已切换到手动控制"],
    [/Night automation disabled; safety monitoring active/i, "夜间自动化已关闭，温度保护仍在运行"],
    [/No temperature readings available/i, "温度读数不可用，已恢复自动风扇"],
    [/Critical temperature (\d+)C/i, "达到临界温度 $1℃，已恢复自动风扇"],
    [/Temperature (\d+)C reached release threshold/i, "温度 $1℃ 达到释放阈值，已恢复自动风扇"],
    [/Outside night window/i, "不在夜间窗口，已恢复自动风扇"],
    [/Monitoring in daytime window/i, "白天窗口监控中"],
    [/Night window active, waiting for cooler temperatures \((\d+)C\)/i, "夜间窗口中，等待温度降低（当前 $1℃）"],
    [/Night window active, collecting cool samples (\d+)\/(\d+)/i, "夜间窗口中，收集低温样本 $1/$2"],
    [/Night fan limit applied at (\d+)%/i, "已应用夜间风扇限制 $1%"],
    [/Night fan limit active at (\d+)%/i, "夜间风扇限制运行中：$1%"],
    [/Quiet strategy cooling at (\d+)C/i, "激进静音达到 $1℃，已恢复自动风扇降温"],
    [/Quiet strategy cooling, waiting below (\d+)C \((\d+)C\)/i, "自动降温中，等待低于 $1℃（当前 $2℃）"],
    [/Quiet strategy cooling, collecting resume samples (\d+)\/(\d+)/i, "自动降温后收集恢复静音样本 $1/$2"],
    [/Quiet fan limit applied at (\d+)%/i, "已应用激进静音风扇限制 $1%"],
    [/Quiet fan limit active at (\d+)%/i, "激进静音运行中：$1%"],
    [/Manual request: (\d+)%/i, "已手动限制风扇：$1%"],
    [/Manual fan limit active at (\d+)%/i, "手动风扇限制运行中：$1%"],
    [/Manual control selected/i, "手动控制已选中，等待应用风扇限制"],
    [/Manual request returned fan control to auto/i, "已手动恢复 iDRAC 自动风扇"]
  ];

  return replacements.reduce((text, [pattern, replacement]) => text.replace(pattern, replacement), value);
}

function pickStatusRows(rows, patterns) {
  return normalizeMaybeRows(rows)
    .filter((row) => patterns.some((pattern) => pattern.test(row.name) || pattern.test(row.raw)))
    .filter((row) => !/No Reading/i.test(row.units));
}

function normalizeMaybeRows(value) {
  if (Array.isArray(value)) {
    return value;
  }

  if (Array.isArray(value?.value)) {
    return value.value;
  }

  return [];
}

function mergeStatus(current, next) {
  if (!current?.snapshot || !next?.snapshot) {
    return next;
  }

  return {
    ...next,
    snapshot: {
      ...current.snapshot,
      ...next.snapshot
    }
  };
}

function average(values) {
  const filtered = values.filter(Number.isFinite);
  if (filtered.length === 0) {
    return null;
  }

  return Math.round(filtered.reduce((sum, value) => sum + value, 0) / filtered.length);
}

function LineChart({ title, unit, rows, series }) {
  const width = 720;
  const height = 230;
  const padding = { top: 22, right: 24, bottom: 32, left: 48 };
  const points = rows.map((row) => ({
    ...row,
    time: new Date(row.capturedAt).getTime()
  })).filter((row) => Number.isFinite(row.time));

  const values = points.flatMap((row) =>
    series.map((item) => row[item.key]).filter(Number.isFinite)
  );

  if (points.length < 2 || values.length === 0) {
    return (
      <article className="chart-card">
        <div className="chart-head">
          <h3>{title}</h3>
          <span>等待采样</span>
        </div>
        <div className="chart-empty">至少需要两条记录。</div>
      </article>
    );
  }

  const minTime = Math.min(...points.map((row) => row.time));
  const maxTime = Math.max(...points.map((row) => row.time));
  const minValue = Math.floor(Math.min(...values) * 0.95);
  const maxValue = Math.ceil(Math.max(...values) * 1.05);
  const valueSpan = Math.max(maxValue - minValue, 1);
  const timeSpan = Math.max(maxTime - minTime, 1);

  const x = (time) => padding.left + ((time - minTime) / timeSpan) * (width - padding.left - padding.right);
  const y = (value) => padding.top + (1 - (value - minValue) / valueSpan) * (height - padding.top - padding.bottom);

  return (
    <article className="chart-card">
      <div className="chart-head">
        <h3>{title}</h3>
        <span>{points.length} 条记录</span>
      </div>
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`${title}趋势`}>
        {[0, 0.5, 1].map((ratio) => {
          const gridY = padding.top + ratio * (height - padding.top - padding.bottom);
          const label = Math.round(maxValue - ratio * valueSpan);
          return (
            <g key={ratio}>
              <line className="grid-line" x1={padding.left} x2={width - padding.right} y1={gridY} y2={gridY} />
              <text className="axis-label" x={12} y={gridY + 4}>{label}</text>
            </g>
          );
        })}
        {series.map((item) => {
          const path = buildPath(points, item.key, x, y);
          return path ? <path key={item.key} d={path} fill="none" stroke={item.color} strokeWidth="3" strokeLinecap="round" /> : null;
        })}
        <text className="time-label" x={padding.left} y={height - 8}>{formatShortTime(minTime)}</text>
        <text className="time-label end" x={width - padding.right} y={height - 8}>{formatShortTime(maxTime)}</text>
      </svg>
      <div className="legend">
        {series.map((item) => (
          <span key={item.key}>
            <i style={{ background: item.color }} />
            {item.label}
          </span>
        ))}
        <strong>{unit}</strong>
      </div>
    </article>
  );
}

function buildPath(rows, key, x, y) {
  const parts = rows
    .filter((row) => Number.isFinite(row[key]))
    .map((row, index) => `${index === 0 ? "M" : "L"} ${x(row.time).toFixed(1)} ${y(row[key]).toFixed(1)}`);

  return parts.length > 1 ? parts.join(" ") : "";
}

function formatShortTime(value) {
  return new Date(value).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit"
  });
}

createRoot(document.getElementById("root")).render(<App />);
