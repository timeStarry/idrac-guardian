# Agent Notes

## Project Overview

`idrac-guardian` is a local dashboard and guard service for a Dell PowerEdge R730xd iDRAC8. It talks to iDRAC through the OS-to-iDRAC USB NIC at `169.254.0.1`, uses `ipmitool` for IPMI commands, stores time-series samples in SQLite, and serves a React dashboard from a Docker container.

The service is intentionally conservative: any sensor failure or configured high-temperature condition should return fan control to iDRAC automatic mode instead of keeping a manual fan limit.

## Important Runtime Assumptions

- The Docker service uses `network_mode: host`.
- The Debian VM must have the iDRAC USB NIC configured as `ens192` with `169.254.0.3/24`.
- `ens192` must not have a gateway or DNS. It is only for the link-local iDRAC path.
- Expected route check:

```bash
ip -br addr show ens192
ip route get 169.254.0.1
```

Expected route should use `dev ens192`, not the normal LAN gateway.

If the VM was rebooted and iDRAC data disappears, first suspect that `ens192` is down or lost its static address.

## Key Files

- `server/config.js`: environment configuration and defaults.
- `server/ipmi.js`: serialized `ipmitool` wrapper and sensor parsers.
- `server/monitor.js`: fan strategy state machine and safety behavior.
- `server/store.js`: SQLite sample storage and history query.
- `server/index.js`: Express API and static app server.
- `src/main.jsx`: React dashboard and API polling.
- `src/styles.css`: dashboard styling.
- `compose.yaml`: production container configuration.
- `data/`: persisted SQLite database; do not delete casually.

## Commands

Build frontend:

```bash
npm run build
```

Run/rebuild service:

```bash
docker compose up -d --build
```

Check service:

```bash
docker compose ps
docker compose logs --tail=80
curl -sS --connect-timeout 5 http://127.0.0.1:8730/api/config
curl -sS --connect-timeout 5 http://127.0.0.1:8730/api/status
curl -sS --connect-timeout 5 'http://127.0.0.1:8730/api/history?hours=6'
```

Check iDRAC connectivity from the host:

```bash
curl -kI --connect-timeout 5 https://169.254.0.1/
ipmitool -I lanplus -H 169.254.0.1 -U root -a chassis power status
```

## API Shape

- `GET /api/config`: runtime configuration.
- `GET /api/status`: fast status path; should not block on extended FRU/SEL reads.
- `GET /api/extended`: slower FRU, status sensor, and SEL data.
- `GET /api/history?hours=24`: SQLite history.
- `POST /api/strategy`: `{ "strategy": "off" | "night" | "quiet" | "manual" }`.
- `POST /api/policy/night`: persist editable night policy fields.
- `POST /api/fans/manual`: `{ "percent": 10..100 }`.
- `POST /api/fans/auto`: return iDRAC fan control to automatic mode.
- `POST /api/power`: chassis power action.

## Fan Strategy Rules

Do not weaken these without explicitly discussing the safety tradeoff.

- Night strategy:
  - Applies `NIGHT_FAN_PERCENT` only during the configured night window.
  - Requires `COOL_REQUIRED_SAMPLES` consecutive readings at or below `COOL_ENTRY_TEMP_C`.
  - Releases to auto at `RELEASE_TEMP_C`.

- Aggressive quiet strategy:
  - Applies `QUIET_FAN_PERCENT` during normal quiet operation.
  - Releases to iDRAC auto immediately at `QUIET_RELEASE_TEMP_C`.
  - Reapplies quiet mode only after `QUIET_RESUME_REQUIRED_SAMPLES` consecutive readings at or below `QUIET_RESUME_TEMP_C`.

- Missing temperature readings must release to auto.
- Manual user controls bypass iDRAC automatic behavior until restored; expose this carefully.

## iDRAC/IPMI Constraints

- iDRAC8 IPMI sessions can be slow and fragile.
- `IpmiClient` serializes commands intentionally to avoid RMCP+ session exhaustion.
- Avoid adding parallel `ipmitool` calls unless you have a very clear reason.
- Do not make first page load depend on full extended iDRAC reads; keep the dashboard usable with cached/basic data.
- If `ipmitool` starts timing out repeatedly, check `ens192` and the route before changing code.

## Frontend Notes

- UI text is Chinese.
- Dark mode follows `prefers-color-scheme`.
- Temperature values should display with `℃`.
- Base UI primitives are used for tabs and sliders.
- Vite may warn that Base UI `"use client"` directives are ignored; this has been observed and is not a build failure.

## Editing Guidance

- Keep changes small and safety-oriented.
- Avoid deleting `data/*.sqlite*`.
- Do not commit `.env` or reveal `IDRAC_PASSWORD`.
- Prefer adding new config knobs through `server/config.js`, `compose.yaml`, and `/api/config` together.
- After changing backend state machine behavior, verify with a small fake `FanMonitor` script or API behavior before deploying.
- After deploying, check both `/api/status` and `docker compose logs --tail=80`.
