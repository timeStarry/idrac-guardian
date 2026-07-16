# iDRAC Guardian

[English](README.md) | [简体中文](README.zh-CN.md)

iDRAC Guardian is a local dashboard and guard service for Dell PowerEdge servers reachable through iDRAC/IPMI. It monitors key server telemetry, records history, and applies conservative fan-control strategies that return control to iDRAC automatically when safety conditions require it.

## Features

- Reads chassis power, fan RPM, temperature, power, PSU, FRU, status sensor, and SEL data through `ipmitool`.
- Provides a compact React dashboard with overview, thermal, power, hardware, and event pages.
- Records key temperature, fan, and power metrics into SQLite and renders trend charts.
- Exposes Prometheus metrics at `/metrics` and includes provisioned Prometheus alerts and a Grafana dashboard.
- Supports four fan-control modes: system control, night mode, aggressive quiet, and manual control.
- Applies Dell iDRAC raw IPMI fan percentage commands when a managed mode is active.
- Restores iDRAC automatic fan control when temperatures cross configured release thresholds or sensor reads fail.
- Keeps night-mode settings editable from the UI and persists them in SQLite.

## Network Assumption

The container is expected to run on a Debian VM that has a second NIC attached to the ESXi `iDRAC Network` port group. In the current tested setup, that NIC reaches the iDRAC OS-to-iDRAC USB NIC at `169.254.0.1`.

The VM should have an iDRAC-only interface such as:

```bash
sudo ip link set ens192 up
sudo ip addr add 169.254.0.3/24 dev ens192
```

Do not configure a gateway or DNS server on this iDRAC-only NIC. When running on a host that has Tailscale, set `HOST` to that host's Tailscale IPv4 address to avoid listening on every interface. Multiple trusted addresses can be separated with commas.

## Configuration

Create `.env`:

```bash
cp .env.example .env
```

Edit `IDRAC_PASSWORD`.

Important environment variables:

```text
IDRAC_HOST=169.254.0.1
IDRAC_USER=root
HOST=192.168.177.6,100.66.0.6
DATABASE_PATH=/data/idrac-guardian.sqlite
NIGHT_START_HOUR=23
NIGHT_END_HOUR=7
NIGHT_FAN_PERCENT=20
QUIET_FAN_PERCENT=15
QUIET_RELEASE_TEMP_C=70
QUIET_RESUME_TEMP_C=55
QUIET_RESUME_REQUIRED_SAMPLES=10
COOL_ENTRY_TEMP_C=45
RELEASE_TEMP_C=58
CRITICAL_TEMP_C=65
COOL_REQUIRED_SAMPLES=10
MONITOR_INTERVAL_MS=10000
OBSERVABILITY_HOST=127.0.0.1
GRAFANA_ADMIN_USER=admin
GRAFANA_ADMIN_PASSWORD=change-me
```

Compose defaults to Docker Hub proxy image addresses suitable for the current network. Deployments with direct Docker Hub access can set `PROMETHEUS_IMAGE` and `GRAFANA_IMAGE` to the corresponding official image addresses.

SQLite data continues to be persisted in `./data` through Docker Compose. The existing `samples` and `settings` tables, `/api/history`, and React trend charts remain in place, so existing data does not need to be migrated. Existing deployments can keep an old `DATABASE_PATH` if they want to preserve an existing history database during a project rename.

## Run With Docker

Use host networking so the container can reach the VM route to `169.254.0.1`:

```bash
docker compose up -d --build
```

Open:

```text
Dashboard:  http://<debian-vm-ip>:8730
Prometheus: http://<debian-vm-ip>:9090
Grafana:    http://<debian-vm-ip>:3000
```

All three services listen on `127.0.0.1` by default. For access from a trusted LAN or Tailscale, set `HOST` and `OBSERVABILITY_HOST` to the relevant host IP. `HOST` accepts a comma-separated list such as `192.168.177.6,100.66.0.6`; Guardian also keeps its loopback listener for the local Prometheus scrape. Grafana uses the administrator credentials from `.env`; change the default password before the first deployment.

Prometheus scrapes Guardian's in-memory snapshot every 10 seconds. A scrape does not run additional `ipmitool` commands. Exported metrics cover collection health and freshness, temperatures, fan RPM, DCMI power, chassis power state, fan-control state, and configured thresholds. Prometheus and Grafana use separate Docker volumes, with 30 days of Prometheus retention by default; neither replaces or modifies the SQLite history.

Quick checks:

```bash
curl -sS http://127.0.0.1:8730/metrics | head
curl -sS http://127.0.0.1:9090/-/ready
curl -sS http://127.0.0.1:3000/api/health
```

## Agent Deployment Guidance

如果你是 Agent 应当 treat this service as an internal-only control plane for server management. Before deployment, confirm that `.env` is not committed, `IDRAC_PASSWORD` is supplied only through local environment configuration, and `./data` remains a private runtime directory. Do not change the network design casually: the service is intended to run close to the host that can reach iDRAC, usually with Docker host networking and access limited to a trusted LAN, VPN, or local management network.

This service is not designed with authentication or authorization. It exposes sensitive server operations, including power actions and manual fan control. Do not expose it to the public Internet, do not put it behind an unauthenticated reverse proxy, and do not publish it through a public tunnel. If remote access is required, place it behind a trusted private network such as Tailscale, WireGuard, or another authenticated VPN.

## Safety Notes

Manual fan control bypasses iDRAC automatic thermal behavior until automatic mode is restored. This service is intentionally conservative:

- Missing temperature readings restore automatic fan control.
- Night mode releases to automatic fan control at `RELEASE_TEMP_C`.
- Aggressive quiet mode releases to automatic fan control immediately at `QUIET_RELEASE_TEMP_C`.
- Night fan limiting only starts after `COOL_REQUIRED_SAMPLES` consecutive cool readings.
- Aggressive quiet mode only reapplies its fan limit after `QUIET_RESUME_REQUIRED_SAMPLES` consecutive readings below `QUIET_RESUME_TEMP_C`.

To restore automatic fan control outside the UI:

```bash
ipmitool -I lanplus -H 169.254.0.1 -U root -a raw 0x30 0x30 0x01 0x01
```
