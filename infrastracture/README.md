# Infrastructure

For event operators provisioning Debian 12 or 13 hosts: render Router, VPN
and ForcAD bundles from `settings.toml`, then install them in that order.

[Commands](COMMANDS.md#workstation) | [Router](router/README.md) |
[VPN](vpn/README.md) | [ForcAD](forcad/README.md)

For new VMs on a Proxmox node, see [VM provisioning](COMMANDS.md#vm-provisioning-optional).
It reuses the same settings, VLANs and installation archives. Leave
`proxmox.enabled = false` for manual deployment on existing hosts.

### Packages on new VMs

- [Common Debian packages](provisioning/templates/customize-guest.sh) go into
  the base image for Router, VPN, ForcAD, player VMs and NPCs. They include
  OpenSSH server and client, Python 3 and venv, Git, Make, Neovim (`nvim`), tmux, and
  `kitty-terminfo` for SSH sessions using `TERM=xterm-kitty`. The graphical
  terminal is not needed on the server.
- [Go](provisioning/templates/install-go.sh) is downloaded and verified once
  per template build. `go` and `gofmt` are available in `/usr/local/bin`.
- [Vulnbox packages](provisioning/profiles.py) add Docker, Compose and Buildx
  on player and NPC guests. Other roles use their existing role installers.

Changes to the image or its customization files require a new template.
Provisioning does not retrofit packages onto existing VMs.

Before provisioning, [size the ForcAD host](../docs/OPERATIONS.md#sizing-the-forcad-host).
Budget Router, VPN and each team's vulnbox separately.

## How teams reach the board

```mermaid
flowchart LR
    Players[Team members] -->|WireGuard UDP| Router
    Router -->|Forward tunnel| VPN[VPN server]
    VPN -->|Participant traffic| Router
    Router -->|Rules, scoreboard and flag submissions| Board[ForcAD]
    Board -->|Service checks| Router
    Router -->|Configured game ports| Services[Services on team VLANs]
```

The board and team services are on separate networks. Pre-game firewall
rules restrict access to team services, not access to the board's public
rules. The game phase controls flag acceptance independently of routing.

## Configure and render

From the repository root:

```sh
cd infrastracture
cp -n settings.example.toml settings.toml
# Edit settings.toml first. The default output directory, runtime/, must not exist.
python3 render.py
```

Use [settings.example.toml](settings.example.toml) for field descriptions.
Configure 1-32 entries, with at least one player team and at most one NPC.
Team order assigns consecutive VLANs and one /24 per entry. Player teams get a
/29 VPN block for up to five members or a /28 for six to thirteen. An NPC gets a
VLAN and vulnbox address, but no participant VPN block or client identities.
Size the participant pool for player teams only, separate from the admin VPN.
Put logos under `public/teams/` or `public/brand/`; leave a logo value empty when unused.
The example uses [Skills](../example_game_service/README.md) from
`tasks.source = "example_game_service/checker"`. For your own game remove
`source` and put each checker in a private `checkers/<service>/` directory.
Use `<service>/checker.py` as the task path. The bundle includes each selected
checker directory and `deployment/docker/worker/requirements.txt`, not the
team service. Deploy the service separately.

The Router's Docker Hub mirror is on by default with a 10 GB cache, including
for settings files without `[router.registry]`. In that section, use
`max_size_gb` to set the filesystem size or `enabled = false` to opt out.
The Router installer does not configure Docker on the team VMs. Follow the
[mirror setup](COMMANDS.md#docker-hub-mirror) on each vulnbox, including the
NPC, before deploying services.

`env.public_host` is the private ForcAD bind address. `PUBLIC_ORIGIN` remains
the external browser origin, derived from the Router WAN address or from
`board_tls.domain` when TLS is enabled with an external domain. The generated
comma-separated `PUBLIC_ORIGINS` list contains that public origin and the private
`http://<ForcAD IP>` origin so exact-origin CSRF checks accept administrator
requests through either path without broadening the public origin.
Set `[board_tls] enabled = true` to
serve the board over HTTPS as well. Choose the certificate with `mode`
(`self-signed` for the Router WAN IP and the ForcAD IP, or `files` for your own
PEM pair under `public/tls/`; `acme` is planned). `public_ports` (80 and/or 443)
are forwarded from the Router WAN address to ForcAD, so participants can open
`https://<router WAN IP>/` without the VPN; use `[]` to keep the board internal.
An `https` public scheme requires enabled TLS and port 443 in `public_ports`.
Admin routes remain limited to the admin VPN, and the private
`http://<ForcAD IP>/` endpoint through WireGuard keeps working. The certificate
and key reach nginx as base64 values in the private `deployment/docker/.env`.

Rendering needs Python 3.11+, Go at the version in `backend/go.mod` and
`wireguard-tools`. The Router exporter defaults to Linux/amd64; use
`--router-arch arm64` for ARM64. Rendering does not change a host. Normal
renders create new WireGuard keys and require an output directory that does
not exist.

For an existing runtime, use:

- `python3 render.py --monitoring --config settings.toml --output monitoring-update`
  creates three add-on archives in a new directory, without keys, game secrets
  or changes to the original runtime.
- `python3 render.py --extend-admins --config settings.toml --output runtime`
  adds admin peers to the existing runtime. Increase only top-level `admins`;
  retain matching snapshot, server config and old peer files. Keys are not
  rotated, only `vpn.tar.gz` is rebuilt, and live hosts are unchanged.
- `python3 render.py --refresh-router` updates Router WAN SSH and mirror settings
  in an existing runtime. Only `router.wan_ssh_sources`, `router.wan_ssh_public`
  and `[router.registry]` may change; keys and other archives are unchanged.
  Apply the updated Router archive on the Router host.

See the [command reference](COMMANDS.md#workstation) for exact render options.
The output contains three role archives, a settings snapshot, team allocations
and `runtime/wireguard/` with server and individual client configs.
`assignments.csv` maps teams, members and VPN addresses. Each archive extracts
into its role directory and includes `COMMANDS.md`, `APPLY.txt` and
`UNINSTALL.txt`. Keep archives and keys private; give each client only its own
VPN config. The VPN archive contains server configs, not client configs.

Give all teams the two handouts from `runtime/players_data/`:
`API.md` (English) and `API.ru.md` (Russian). They contain the configured
board address but no tokens or VPN keys. Give each team its token separately;
do not distribute the runtime directory.

## Deploy

Copy and extract the archives to their hosts. Use the
[installation steps](COMMANDS.md#extract-and-install), keeping console access while
Router/VPN networking changes are applied. ForcAD needs an unused install path,
no existing `forcad` Docker resources and a live address/gateway matching the
rendered settings; its installer does not restart networking.

Run `sudo` from the account that manages the host. Managed files belong to
`SUDO_USER`; direct root installs remain root-owned. Secrets use mode `0600`
and `/etc/wireguard` uses `0700`. See [ForcAD monitoring access](../docs/MONITORING.md#start).

## Update and remove

For monitoring, set `[env] monitoring = true`. `router_metrics` and
`game_metrics` add ForcAD scrape targets; they do not install Router exporters.
See [monitoring](../docs/MONITORING.md) and the
[ForcAD](forcad/README.md#install-and-test) and
[Router exporter](router/README.md#exporters) instructions.

To reinstall the same VPN deployment, preserve deployed server configs and
pass their directory with `install.sh --wireguard-dir PATH`. VPN uninstall
removes those configs even when adopted from `/etc/wireguard`; keep private
copies. ForcAD removal requires `--confirm`, has no dry-run and permanently
deletes the managed checkout, database and Compose volumes. See
[COMMANDS.md](COMMANDS.md) for cleanup options.
