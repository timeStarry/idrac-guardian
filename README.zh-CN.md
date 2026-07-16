# iDRAC Guardian

[English](README.md) | [简体中文](README.zh-CN.md)

iDRAC Guardian 是一个面向 Dell PowerEdge 服务器的本地控制台与守护服务，通过 iDRAC/IPMI 读取服务器状态、记录历史数据，并在需要时执行保守的风扇控制策略。它的基本原则是：可以主动降低噪音，但一旦触发安全条件，就立即把风扇控制权交还给 iDRAC 自动热管理。

## 功能

- 通过 `ipmitool` 读取电源状态、风扇转速、温度、功耗、电源供应、FRU、状态传感器和 SEL 事件。
- 提供精简的 React 控制台，包含概览、散热、电源、硬件和事件页面。
- 将关键温度、风扇和功耗指标记录到 SQLite，并展示折线趋势图。
- 通过 `/metrics` 导出 Prometheus 指标，并附带预配置的 Prometheus 告警与 Grafana 仪表盘。
- 支持四种风扇控制模式：系统控制、夜间模式、激进静音、手动控制。
- 在受控模式下，通过 Dell iDRAC raw IPMI 命令设置风扇百分比限制。
- 当温度达到释放阈值或传感器读取失败时，自动恢复 iDRAC 原生风扇控制。
- 夜间模式参数可在 UI 中编辑，并持久化到 SQLite。

## 网络假设

容器预期运行在一台 Debian VM 上，该 VM 有第二块网卡连接到 ESXi 的 `iDRAC Network` 端口组。在当前验证过的环境中，这块网卡通过 OS-to-iDRAC USB NIC 访问 `169.254.0.1` 上的 iDRAC。

VM 上应配置类似下面的 iDRAC 专用接口：

```bash
sudo ip link set ens192 up
sudo ip addr add 169.254.0.3/24 dev ens192
```

不要在这块 iDRAC 专用网卡上配置网关或 DNS。如果部署主机运行了 Tailscale，建议将 `HOST` 设置为该主机的 Tailscale IPv4 地址，避免服务监听所有网卡。多个可信地址可以使用逗号分隔。

## 配置

创建 `.env`：

```bash
cp .env.example .env
```

然后编辑 `IDRAC_PASSWORD`。

关键环境变量：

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

Compose 默认使用适合当前国内网络的 Docker Hub 代理镜像地址。若部署环境可直接访问 Docker Hub，可通过 `PROMETHEUS_IMAGE` 和 `GRAFANA_IMAGE` 改为对应的官方镜像地址。

SQLite 数据会继续通过 Docker Compose 持久化到 `./data`。原有 `samples`、`settings`、`/api/history` 和 React 趋势图逻辑全部保留，不需要迁移旧数据。如果你是从旧项目名迁移，也可以继续保留原来的 `DATABASE_PATH`，以沿用已有历史数据。

## 使用 Docker 运行

使用 host 网络，让容器能够访问 VM 到 `169.254.0.1` 的路由：

```bash
docker compose up -d --build
```

访问：

```text
控制台:    http://<debian-vm-ip>:8730
Prometheus: http://<debian-vm-ip>:9090
Grafana:    http://<debian-vm-ip>:3000
```

默认三个服务都只监听 `127.0.0.1`。需要从可信 LAN 或 Tailscale 访问时，将 `HOST` 和 `OBSERVABILITY_HOST` 设置为对应的主机 IP。`HOST` 支持逗号分隔，例如 `192.168.177.6,100.66.0.6`；Guardian 会同时保留回环监听，供本机 Prometheus 抓取。Grafana 使用 `.env` 中的管理员账号登录；首次部署前应修改默认密码。

Prometheus 每 10 秒抓取一次 Guardian 的内存快照，抓取本身不会执行额外的 `ipmitool` 命令。指标包括采集状态与新鲜度、温度、风扇转速、DCMI 功耗、机箱电源状态、风扇策略及阈值。Prometheus 和 Grafana 分别使用独立的 Docker 卷，Prometheus 默认保留 30 天；这些数据不会取代或修改 SQLite 历史记录。

快速检查：

```bash
curl -sS http://127.0.0.1:8730/metrics | head
curl -sS http://127.0.0.1:9090/-/ready
curl -sS http://127.0.0.1:3000/api/health
```

## Agent 部署指引

如果你是 Agent 应当把本服务视为仅限内网使用的服务器管理控制面。部署前必须确认 `.env` 不会被提交，`IDRAC_PASSWORD` 只通过本地环境配置提供，`./data` 保持为私有运行时目录。不要随意改变网络设计：本服务应部署在能够访问 iDRAC 的主机附近，通常使用 Docker host 网络，并且只允许可信 LAN、VPN 或本地管理网络访问。

本服务没有设计鉴权或授权机制，却暴露了敏感服务器操作，包括电源操作和手动风扇控制。不得暴露到公网，不得放在未鉴权的反向代理后面，也不得通过公网隧道发布。如果确实需要远程访问，应放在 Tailscale、WireGuard 或其它可信私有网络之后。

## 安全说明

手动风扇控制会绕过 iDRAC 自动热管理，直到恢复自动模式。本服务的策略刻意保守：

- 温度读数不可用时，恢复 iDRAC 自动风扇控制。
- 夜间模式达到 `RELEASE_TEMP_C` 时，恢复自动风扇控制。
- 激进静音模式达到 `QUIET_RELEASE_TEMP_C` 时，立即恢复自动风扇控制。
- 夜间风扇限制只会在连续 `COOL_REQUIRED_SAMPLES` 次低温读数后启用。
- 激进静音模式只有在连续 `QUIET_RESUME_REQUIRED_SAMPLES` 次低于 `QUIET_RESUME_TEMP_C` 后，才会重新应用风扇限制。

如果需要在 UI 之外恢复 iDRAC 自动风扇控制：

```bash
ipmitool -I lanplus -H 169.254.0.1 -U root -a raw 0x30 0x30 0x01 0x01
```
