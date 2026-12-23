# Router

Event operators install the Router bundle on a dedicated Debian 12 or 13 host
to route team and admin VPN traffic. See the [command reference](../COMMANDS.md#router)
for options and removal.

## Host requirements

Configure static IPv4 with ifupdown, interfaces, VLAN trunk and address plan
from `settings.toml` before installation. Resolve DHCP, active IPv6 and existing
firewall ownership first; do not flush rules to bypass installer checks.
Packages are installed as needed. Keep console access because network changes
can interrupt SSH.

From the extracted `router/` directory:

```sh
sudo bash install.sh
sudo bash test.sh
```

## Docker Hub mirror

With `router.registry.enabled = true` (the default), the installer installs
Debian's `docker-registry` package, writes `/etc/docker/registry/config.yml`
and enables `docker-registry.service`.
It serves a Docker Hub pull-through cache on TCP/5000 for team VLAN sources
only; the WAN and participant VPN cannot reach it. Team clients must explicitly
configure the router's team-gateway address as their registry mirror. The
registry uses plain HTTP: configure Docker's `insecure-registries` for that
address, or deploy TLS separately before using it.

`router.registry.max_size_gb` defaults to 10 GB. The installer creates a sparse
ext4 image at `/var/lib/forcad-registry/cache.raw`. The host needs loop device
support. Systemd mounts the image at `/var/lib/docker-registry` only inside
the service. Registry must not start without that mount. To see its disk use:

```sh
sudo nsenter --target "$(systemctl show docker-registry.service -p MainPID --value)" --mount -- df -h /var/lib/docker-registry
```

The image survives uninstall. The limit covers the image, not old host files
or logs. It does not reserve free space or automatically evict layers when full.

See [client setup and updates](../COMMANDS.md#docker-hub-mirror). With the
mirror disabled, a fresh install skips the package, configuration and VLAN
access rule and leaves any independently installed registry alone. Switching
off a previously managed mirror stops and disables its service on the next
live install. It keeps the package, configuration and cached layers on disk.

## Exporters

The bundle includes the network exporter; the Router does not need Go.
`--network-metrics` enables it on TCP/9109 facing ForcAD.
`--game-metrics` enables passive Zeek on TCP/9911. It requires Zeek 9 or newer
at `/opt/zeek`; the installer bootstraps it when needed and creates the
`forcad-sensor` account. Zeek captures on the VPN-facing interface before
team-destination SNAT.

`/etc/forcad/monitoring/network.json` contains team addresses, not credentials.
It uses mode `0644` so the capability-restricted exporter can read it. Both
flags enable both exporters; reinstalling without flags retains selected
exporters.

On an existing Router, `sudo bash install.sh --monitoring` installs or refreshes
both exporters and manages the monitoring table. It does not reapply base
networking, WireGuard keys, game phase or base firewall/NAT. Repeat runs are
safe. Prometheus on ForcAD also needs matching scrape targets; see
[monitoring](../../docs/MONITORING.md).

The Zeek bootstrap accepts only these OBS `Release.key` SHA-256 values:

- Debian 12: `b67ae73b8543af4195c930b52a07c208611253fdc519873adcf1190ffcfc1377`
  or `909acf470dcfc539f362af9a4b565bb803702d579976a238fbe2eef284a78a1e`.
- Debian 13: `909acf470dcfc539f362af9a4b565bb803702d579976a238fbe2eef284a78a1e`.

Both contain RSA primary-key fingerprint
`F9FA0223B56B116C363737EF5DA57BDD6DD785CA`. See the
[OBS signing-key page](https://build.opensuse.org/projects/security:zeek/signing_keys)
and [Zeek installation guide](https://docs.zeek.org/en/current/install.html).
Do not bypass the artifact pin or APT signature checks.

## Firewall and removal

The firewall starts in `pre-game` (self-pentest): participants reach only their
own vulnbox, on the configured game ports and ICMP echo. `npc-attack` adds
management ports on their own vulnbox and the NPC vulnbox's game ports and ICMP
echo. `game` permits configured game ports and ICMP echo to all vulnboxes, and
management ports only from each player team's VPN block. Other player ICMP
traffic to vulnboxes is blocked except for related diagnostics on a team VLAN
whose tracked original flow belongs to the participant or Router and targets a
vulnbox. All phases block
inter-team VLAN traffic and direct vulnbox relays. See
[COMMANDS.md](../COMMANDS.md#router) for switching.

WAN ingress forwards only configured WireGuard UDP ports. Vulnboxes, ForcAD and
the VPN host may initiate public WAN connections; forwarded traffic to
non-public ranges is blocked. Admin VPN clients have general Router forwarding;
participants have no general WAN egress.

WAN SSH is disabled by default. `router.wan_ssh_sources` allows TCP/22 only from
listed management IPv4 addresses; `router.wan_ssh_public = true` allows it from
any public IP. Other WAN input is dropped. Before enabling public SSH, require
key-only authentication and disable password authentication.

Owned nftables tables are `inet forcad_router` and `ip forcad_nat`, under
`/etc/forcad/router/`. Preview or run removal using
[COMMANDS.md#router](../COMMANDS.md#router).
