# iDRAC Guardian

Small local dashboard and guard service for a Dell PowerEdge server reachable through iDRAC/IPMI.

## Features

- Reads chassis power, fan RPM, and temperature sensors through `ipmitool`.
- Applies manual fan percentage controls using Dell iDRAC raw IPMI commands.
- Restores iDRAC automatic fan control immediately when temperatures cross safety thresholds or sensor reads fail.
- During the configured night window, applies a lower fan limit only after several cool samples.
- Offers an aggressive quiet strategy that holds a lower fan limit until a higher cooling threshold is reached.
- Records key temperature and fan metrics into SQLite and displays trend charts.
- Provides a small React dashboard using Base UI primitives.

## Network Assumption

The container is expected to run on the Debian VM that has a second NIC attached to the ESXi `iDRAC Network` port group.

The VM should have:

```bash
sudo ip link set ens192 up
sudo ip addr add 169.254.0.3/24 dev ens192
```

No gateway or DNS should be configured on this iDRAC-only NIC.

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
```

SQLite data is persisted in `./data` through Docker Compose. Existing deployments can keep the old `DATABASE_PATH` if they want to preserve an existing history database during a project rename.

## Run With Docker

Use host networking so the container can reach the VM route to `169.254.0.1`:

```bash
docker compose up -d --build
```

Open:

```text
http://<debian-vm-ip>:8730
```

## Safety Notes

Manual fan control bypasses iDRAC automatic thermal behavior until automatic mode is restored. This service is intentionally conservative:

- Missing temperature readings restore automatic control.
- `RELEASE_TEMP_C` restores automatic control.
- `CRITICAL_TEMP_C` restores automatic control.
- Night fan limiting only starts after `COOL_REQUIRED_SAMPLES` consecutive cool readings.
- Aggressive quiet mode restores automatic control immediately at `QUIET_RELEASE_TEMP_C` and only reapplies the quiet fan limit after `QUIET_RESUME_REQUIRED_SAMPLES` consecutive readings below `QUIET_RESUME_TEMP_C`.

To restore automatic control outside the UI:

```bash
ipmitool -I lanplus -H 169.254.0.1 -U root -a raw 0x30 0x30 0x01 0x01
```
