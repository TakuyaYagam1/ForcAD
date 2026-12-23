# Commands

Run workstation commands from `infrastracture/` in the source tree and host
commands from the extracted role directory. Each archive contains this
reference, `APPLY.txt` and `UNINSTALL.txt`.

## Workstation

| Action | Command |
| --- | --- |
| Copy settings without overwriting | `cp -n settings.example.toml settings.toml` |
| Render a new deployment to `runtime/` | `python3 render.py` |
| Build ARM64 Router exporter | `python3 render.py --router-arch arm64` |
| Render monitoring add-on to a new directory | `python3 render.py --monitoring --config settings.toml --output monitoring-update` |
| Extend admins in an existing runtime | `python3 render.py --extend-admins --config settings.toml --output runtime` |
| Refresh Router WAN SSH or Docker Hub mirror settings | `python3 render.py --refresh-router` |
| Run unit tests | `make test` |
| Run isolated checks | `make test-network`, `make test-game`, `make test-dashboards`, `make test-dependencies` |

Normal and `--monitoring` renders require a new output directory. Normal
rendering creates fresh keys; `--monitoring` uses deployed inventory and adds
no keys, game secrets or changes to the original runtime. For
`--extend-admins`, increase only top-level `admins` in `settings.toml` and use
the matching existing snapshot, admin server config and peer files. It adds
peers without rotating keys, updates `host.json` and the snapshot, and rebuilds
only `vpn.tar.gz`; it does not change live hosts. `--refresh-router` changes
only `router.wan_ssh_sources`, `router.wan_ssh_public` or
`[router.registry]`. It updates the Router bundle, archive and settings
snapshot without rotating keys. Both update modes require the existing
runtime directory. Like `provisioning apply`, they allow changes to
`proxmox.clone_mode`, `proxmox.vulnbox.clone_mode` and
`proxmox.vulnbox.clone_modes` because these options do not affect role
archives. Other unrelated changes are rejected.

`make test` uses the API virtualenv when
present, otherwise `python3`; set `PYTHON` to select another interpreter with
PyYAML.

## VM provisioning (optional)

This is for **new Debian 13 amd64 guests on one Proxmox VE node**, not
for adopting existing VMs. Omit `[proxmox]` or keep `enabled = false` to
use the manual installation below. The provisioner never edits host bridges.

1. On the workstation, fill in `settings.toml` as usual, including real WAN,
   VPN endpoint and DNS settings. Set `enabled = true` under `[proxmox]`.
   Choose a unique `deployment` name, free VMIDs and sufficient disk/RAM.
   Reserve space on Router for the OS **and** `[router.registry]` storage.
   Set `forcad.revision` to the full 40-character commit SHA of the release you
   intend to run. Branch names and tags are rejected; the installer verifies the
   checked-out commit before running it. The defaults are examples, not capacity
   recommendations.
2. On the node, prepare four existing Linux bridges: WAN, isolated VPN
   transit, isolated ForcAD LAN, and a private VLAN-aware bridge permitting
   all team VLANs. Only Router gets a trunk. The team order determines the
   VLAN, IP and consecutive VMID, including the NPC. Do not reorder after
   provisioning. The example uses full infrastructure clones and linked team
   clones on `SSD-NVME`. Replace that storage name and the bridge names with
   your node's actual values. Set `proxmox.vulnbox.clone_mode = "full"` for
   independent disks or omit it to inherit `proxmox.clone_mode`. Keep the
   template while linked clones exist. Enable **Snippets** on the configured
   directory storage without removing its existing content types.
3. On the workstation, check the plan and render once:

   ```sh
   make provision-plan
   make render
   ```

   `python3 -m provisioning plan --json` prints the VM inventory without
   team tokens or private keys. Planning needs no Proxmox access. Rendering
   still uses the workstation prerequisites above. Keep the original runtime
   private: rendering a new one generates new keys.
4. Use a protected, root-owned working directory on the node. Copy
   `Makefile`, `render.py`, `provisioning/`, `settings.toml` and just
   `runtime/{settings.toml,router.tar.gz,vpn.tar.gz,forcad.tar.gz}` there,
   retaining that layout. Do not copy participant WireGuard configs.
   Install `make python3 libguestfs-tools openssh-client openssl curl` on the node.
   Put organizer **public** keys (one bare OpenSSH key per line) at
   `proxmox.operator_keys_file`. Never copy private SSH keys to the node.
   The node needs the pinned Debian image and package repositories; guests
   need DNS and Internet access for installation. A local image still
   requires the matching SHA512.
5. On the node as root, run:

   ```sh
   make provision
   make provision-status
   ```

   `make provision` builds or reuses the template, then starts and configures
   Router, VPN, ForcAD and finally up to `parallel` vulnboxes at once (five by
   default). For staged installation use `make template`, `make deploy-router`,
   `make deploy-vpn`, `make deploy-forcad`, `make deploy-vulnboxes` in order.
   Single-role targets assume their network dependencies already work.
   `qm` and the guest agent handle bootstrap; no initial SSH route is needed.
   Only the matching infrastructure guest gets each private role archive.
   Use the existing role `test.sh` checks after all hosts are up: status
   reports VM state and installation receipts, not live service health.

The `organizator` account uses SSH keys. Only player VMs get a `user` login
with a generated password. Keep `/var/lib/forcad-provisioning/<deployment>/`
private and backed up on the node: `<VMID>.password` contains that team's
password, and the JSON receipts bind VM ownership to Proxmox descriptions.
Distribute each password separately. Players have administrative access to
their own guest. Keep snippets private too: they contain password hashes.
Every VM includes the [common tools](README.md#packages-on-new-vms), including
Go on PATH and `xterm-kitty` terminfo. Vulnboxes also include Docker, Compose,
Buildx and the Docker Hub mirror when enabled. Deploy game services separately.
When `[audit_collector].enabled = true`, Router installs the mTLS collector from
the rendered `audit-collector/` bundle. It derives the gateway and VM identity
map from the same `teams.entries` and Proxmox plan; do not maintain a second
authoritative CSV. After Router is ready, provisioning reads only the public CA
and the matching client certificate/key through QEMU Guest Agent and places
them in that Vulnbox or NPC's cloud-init snippets. The Router CA private key
never leaves the Router guest and credentials are never put in command argv or
logs. TCP/6514 is admitted only on the matching team VLAN/source rule.

`audit_collector.max_size_gb` and `retention_days` are rendered into the
collector policy. Once either bound is reached, the 15-minute archive service stops
`forcad-ssh-flows.service` and rsyslog, writes a root-only compressed archive
under `audit_collector.export_dir/audit-archive`, writes and fsyncs a SHA-256
sidecar, prunes the oldest managed archive artifacts to the configured size
bound, then removes only the archived event files. Managed artifacts include
`audit-*.tar.gz` files and their `.sha256` sidecars; orphan or malformed managed
artifacts count toward the bound and can be removed, while unrelated files are
left untouched. Existing over-limit artifacts are pruned on every timer run, even
when no new rotation is due. If the new archive and sidecar alone exceed
`max_size_bytes`, the run fails explicitly and live event files remain intact;
the service reports the failure for operator recovery. Collector services are
started on runs with no event files so a prior restart failure can recover.
Local archives are not external backups. Run the bundled `health.py probe` from a
team VLAN client and `health.py check` on the Router after the first deployment.

No audit collector or forwarding is installed when the feature is disabled.

For a **new deployment** with changed template packages, use a free
`template_id` and new guest VMIDs. Keep the previous deployment's settings
and provisioning files for managing its guests. `make template` does not
replace an existing template or update running guests.

Re-run the same command with the **same inputs** after interruption. For a
stopped, managed template the provisioner checks the attached disks and
continues from the last completed step. It refuses unexpected disks, locks,
unknown VMIDs or changed ownership. Do not delete receipts or edit descriptions.
If Proxmox marked the VM as a template before converting `scsi0`, a retry
finishes just that disk. The configured volume must still exist in storage.
If the volume was renamed but the configuration was not updated, stop and
inspect the storage and VM configuration instead of importing another disk.
Classic LVM keeps the original volume name and supports full copies only.

Before cloning any guests, provisioning checks whether the template supports
all requested clone modes. If linked clones are unavailable, switch the affected
uncreated guests to `full` in `settings.toml` and retry without regenerating
the runtime or WireGuard keys. Existing guests keep their original clone mode;
a changed mode for an existing guest is rejected. Removal can also release a
reservation that never created a VM, without running `qm destroy` for it.

If only one team VM failed before creation, keep the fleet defaults and add
its VMID to `settings.toml` on the node and in the workstation configuration:

```toml
[proxmox.vulnbox.clone_modes]
"411" = "full"
```

```sh
make provision-plan VMID=411
make deploy-vulnboxes VMID=411
make provision-status VMID=411
```

Only `VMID` passed on the Make command line selects a guest. An inherited
environment variable does not narrow the plan, deployment or status check.
An empty explicit `VMID=` is an error. For safety, `provision-destroy` also
refuses a nonempty `VMID` inherited from the environment.

`plan`, `apply` and `status` also accept `--vmid 411` directly via
`python3 -m provisioning`. A role filter must match the selected guest.
Keep the override for subsequent full runs. This does not convert an existing
VM. `destroy` does not accept a VMID filter.

Completed VMs are not reinstalled and stopped guests are not silently replaced.
Check `cloud-init status --long` and
`/var/log/cloud-init-output.log` in a failed guest; cloud-init first boot is
not replayed by rerunning the provisioner. Role installation logs and extracted
archives are private to root under `/var/lib/forcad-provisioning/` **inside**
the corresponding guest. Inspect an interrupted installer before taking any
action; the provisioner does not automatically repeat an incomplete install.
Use the existing role-specific update procedures for installed hosts.

**Removal destroys guest disks.** Back up first and stop the managed guests
yourself. `make provision-destroy CONFIRM=forcad` (replace `forcad` with
`proxmox.deployment`) removes the configured managed guests and their local
passwords/snippets, retaining the template. For a single role use
`python3 -m provisioning destroy --role vpn --confirm forcad`. To include
the managed template, use `python3 -m provisioning destroy --include-template
--confirm forcad` without a role. No force, adoption or automatic shutdown.

## Extract and install

On each host, validate and extract its archive, then install and test from the
role directory. For Router:

```sh
gzip -t router.tar.gz
tar -xzf router.tar.gz
cd router
sudo bash install.sh
sudo bash test.sh
```

Repeat in order for `vpn.tar.gz`, then `forcad.tar.gz`. Run `sudo` from the
managing account. Managed files belong to `SUDO_USER`; direct root installs
remain root-owned. Secret files use mode `0600`; `/etc/wireguard` uses `0700`.
Keep console access during Router/VPN changes.

## Docker Hub mirror

The Router serves a shared pull-through cache for public Docker Hub images.
These defaults also apply when the section is absent from `settings.toml`:

```toml
[router.registry]
enabled = true
max_size_gb = 10
```

Set `enabled = false` to disable the mirror. `max_size_gb` caps its private
ext4 filesystem in decimal GB, including filesystem overhead. The backing
file is sparse: the limit is not a disk reservation. Leave space for the OS
and other files on the filesystem holding `/var/lib/forcad-registry/`.

For an existing deployment, run `python3 render.py --refresh-router` on the
workstation, extract the new `router.tar.gz` into a fresh directory on the
Router and run `sudo bash install.sh` followed by `sudo bash test.sh`. The
monitoring-only installer does not apply mirror changes.

The installer never resizes or reformats an existing image. To change the
size, first disable the mirror and apply the update. With the managed service
stopped, move `/var/lib/forcad-registry/cache.raw` to storage outside the
cache directory. Set the new size, enable the mirror, then refresh and install
again. The new cache starts empty. Previous installs that wrote directly to
`/var/lib/docker-registry` keep that data on the host; it is not copied into
the image.

Before the first parallel rollout, configure Docker Engine on each team VM,
including the NPC. Use that VM's `gateway` from `teams.json`, not its own
`vulnbox` IP. For a deployment script, get the VM and mirror pairs on the
workstation with:

```sh
jq -r '.[] | [.vulnbox, ("http://" + .gateway + ":5000")] | @tsv' runtime/teams.json
```

For example, on the first default VLAN, merge these entries into
`/etc/docker/daemon.json` without replacing other settings:

```json
{
  "registry-mirrors": ["http://10.183.101.1:5000"],
  "insecure-registries": ["10.183.101.1:5000"]
}
```

The example uses plain HTTP on the isolated team network. Validate the file
with `sudo dockerd --validate --config-file=/etc/docker/daemon.json`, restart
Docker before starting the game services and check `docker info` under
`Registry Mirrors`. A separate `docker-container` Buildx builder needs its
own [BuildKit mirror configuration](https://docs.docker.com/build/buildkit/configure/#registry-mirror).
Remove the mirror entries from clients before disabling it.

Run `docker compose up -d --build` on one VM first, then deploy the remaining
VMs in parallel. The cache can reuse Docker Hub layers across teams. It does
not cache other registries, package downloads or local compilation, and Docker
Hub can still return 429 on upstream requests.

## Router

| Action | Command |
| --- | --- |
| Install/update | `sudo bash install.sh` |
| Enable network exporter (9109) | `sudo bash install.sh --network-metrics` |
| Enable Zeek exporter (9911) | `sudo bash install.sh --game-metrics` |
| Enable both exporters | `sudo bash install.sh --network-metrics --game-metrics` |
| Refresh exporters only | `sudo bash install.sh --monitoring` |
| Stage files only | `sudo bash install.sh --files-only` |
| Test live / files only | `sudo bash test.sh` / `sudo bash test.sh --files-only` |
| Preview / run removal | `sudo bash uninstall.sh --dry-run` / `sudo bash uninstall.sh` |
| Resume interrupted removal | `sudo bash uninstall.sh --resume --dry-run` / `sudo bash uninstall.sh --resume` |

`--game-metrics` ensures Zeek 9 or newer at `/opt/zeek` and creates
`forcad-sensor`. `--monitoring` manages only the monitoring table and exporter
services; it does not reapply base networking, keys, game phase or base
firewall/NAT. Reinstalling without flags retains selected exporters.

The Router has three firewall phases. All of them block inter-VLAN traffic and
direct vulnbox relays; admin VPN keeps general Router forwarding and
participants have no general WAN egress. WAN forwards only configured
WireGuard UDP ports; non-public forwarded ranges are blocked.

| Phase file | Participants may reach |
| --- | --- |
| `pre-game.nft` (self-pentest, initial) | Their own vulnbox only: configured game ports (service web UIs) and ICMP echo. No SSH. |
| `npc-attack.nft` | Their own vulnbox (management ports such as SSH, game ports, ICMP echo) and the NPC vulnbox (game ports, ICMP echo). Other teams stay closed. |
| `game.nft` | Configured game ports and ICMP echo on every vulnbox, and management ports only on their own vulnbox. |

In `game`, participants can ping vulnboxes. Other ICMP traffic on this path is
limited to related Destination Unreachable (including Fragmentation Needed for
path MTU discovery), Time Exceeded and Parameter Problem messages. These
diagnostics are accepted only from a team VLAN for a tracked participant or
Router flow whose original destination is a vulnbox.

To switch phase, validate the file, change the active include and reload the
firewall (replace `game` with `pre-game` or `npc-attack`):

```sh
sudo nft -c -f /etc/forcad/router/game.nft
printf 'include "/etc/forcad/router/game.nft"\n' | sudo tee /etc/forcad/router/active.nft >/dev/null
sudo systemctl reload forcad-router-firewall.service
```

### Temporary internet for VPN and ForcAD installation

On a fresh Router, check that `nft list tables` shows no active firewall
other than `ip forcad_bootstrap`, if already loaded. Configure WAN and the
two Router-facing link addresses from the generated `router/interfaces`.
Set each guest's address and gateway from its own `interfaces` file.

From the Router console, as root, run from the extracted `router/` directory:

```sh
nft -c -f first_step_installation.nft &&
    nft -f first_step_installation.nft &&
    sysctl -w net.ipv4.ip_forward=1
```

This forwards DNS and HTTP(S) from the two host IPs to WAN and masquerades
them. No new inbound connections or team traffic are forwarded. The rules
do not change Router input or SSH settings and do not persist across reboot.
Use `nft list table ip forcad_bootstrap` to check packet counters.

Before running the normal Router installer, remove the temporary filter so
it does not block the permanent firewall's allowed traffic:

```sh
sysctl -w net.ipv4.ip_forward=0 && nft delete table ip forcad_bootstrap
```

## VPN

Keep server configs private; client configs and `assignments.csv` stay on the
workstation. Give each client only its own config. For the same deployment,
preserve `wg-attack.conf` and `wg-admin.conf` and pass their directory with
`--wireguard-dir`; peer allocations must match. The installer may adopt
matching `/etc/wireguard` configs if none are selected, but refuses different
keys. Uninstall removes both managed server configs even when adopted.

| Action | Command |
| --- | --- |
| Install and start tunnels | `sudo bash install.sh` |
| Reuse server configs | `sudo bash install.sh --wireguard-dir /path/to/server` |
| Stage files only | `sudo bash install.sh --files-only` |
| Install stopped pcap / endpoint observer | `sudo bash install.sh --pcap` / `sudo bash install.sh --wg-endpoints` |
| Test files / live state | `sudo bash test.sh` / `sudo bash test.sh --live` |
| Test staged files only | `sudo bash test.sh --files-only` |
| Check status / preview removal | `sudo wg show` / `sudo bash uninstall.sh --dry-run` |
| Remove tunnels and server configs | `sudo bash uninstall.sh` |
| Start/stop installed pcap | `sudo systemctl start forcad-vpn-pcap.service` / `sudo systemctl stop forcad-vpn-pcap.service` |
| Start/stop installed endpoint history | `sudo systemctl start forcad-wg-endpoints.service` / `sudo systemctl stop forcad-wg-endpoints.service` |
| Check pcap status | `sudo python3 /usr/lib/forcad/vpn/vpnlib/observers.py pcap-status` |
| Forward private history viewer | `ssh -N -L 127.0.0.1:9837:/run/forcad-wg-history.sock operator@vpn-host` |

Observer flags stage stopped units and reload systemd only; they do not start
services, restart WireGuard, regenerate keys or apply networking. Pcap captures
both directions on `wg-attack` only between known peers and exact inventory
vulnboxes. The root-only ring in `/var/lib/forcad-vpn-pcap/` keeps up to 96
current and 96 prior files; it rotates every 300 seconds or at 4,000,000 kB per file. At 100 Mbit/s
it can store 3.75 GB per five minutes; total use can reach 786.5 GB / 732 GiB,
including file overshoot. Startup requires about 377 GiB / 405 GB for a new
ring, including 512 MiB for exports and a 10 GiB reserve. On restart, the
initial space check counts reclaimable blocks from expired segments and
keeps the newest 96 files. If that still falls short, nothing is deleted.
Exports and restart cleanup use the same lock, so cleanup waits for an active
export to close its readers. After rotation the service checks actual free
space again. If it still falls short, capture stays stopped; expired files
already removed are not restored.

Export one TCP/UDP 5-tuple using inclusive UTC epoch milliseconds (six hours maximum):

```sh
sudo python3 /usr/lib/forcad/vpn/vpnlib/observers.py pcap-extract \
  --protocol tcp --source "$PEER_IP" --source-port "$PEER_PORT" \
  --destination "$BOX_IP" --destination-port "$SERVICE_PORT" \
  --from-ms "$FROM_MS" --to-ms "$TO_MS" --name incident-01
```

Exports allow 64 MiB each and eight files / 512 MiB total; existing exports
are not auto-deleted. No match is an error, not an empty file. Non-initial
fragments cannot match ports; packets above the 262,144-byte snap length are
truncated. A live segment may lack trailing frames; check completed segments
and drop counters.

Endpoint history polls every five seconds and records only inventory `/32`
peers with a valid endpoint and handshake no older than 180 seconds. `baseline`
records a snapshot, `first` a newly seen endpoint and `change` an IP change;
same-IP port rebinding is not a change. Stable peers refresh daily. Venue CIDRs
come from `/etc/forcad/vpn/endpoint-venues.txt`; missing, empty or invalid data
is `unknown`, and an IP outside valid venue ranges is `outside`. This is not
geolocation. It stores endpoint IP only, not port or keys. The root-only
database retains 30 days / 100,000 rows and 64 MiB; external IPs are absent
from stdout and metrics. The private viewer socket is `root:adm`, mode `0660`;
forward it as a member of remote `adm`, then open <http://127.0.0.1:9837/>.
Uninstall preserves captures and `/var/lib/forcad-wg-endpoints/history.sqlite3`.

## ForcAD

| Action | Command |
| --- | --- |
| Fresh install (no options) | `sudo bash install.sh` |
| Update monitoring on existing managed host | `sudo bash install.sh --monitoring` |
| Test install | `sudo bash test.sh` |
| Remove deployment | `sudo bash uninstall.sh --confirm` |
| Remove but keep packages/cache | `sudo bash uninstall.sh --confirm --keep-packages` |
| Remove and purge owned packages/data | `sudo bash uninstall.sh --confirm --purge-packages` |

The install path must be unused; Docker must have no `forcad` project
resources. The live address and gateway must match settings; installation does
not restart networking. Fresh `[env] monitoring = true` starts Prometheus and
Grafana and requires them in the live check. Router metrics settings select
scrape targets independently; they do not enable the monitoring stack.
The installed `.forcad-monitoring` record takes precedence. Only older
checkouts without this record infer the mode from a nonempty
`GRAFANA_ADMIN_PASSWORD` in `deployment/docker/.env`.
An unquoted value beginning immediately after `=` with `#` is literal.
Whitespace before an unquoted `#` starts a comment.

The monitoring add-on preserves passwords and does not restart game services.
It requires a compatible managed checkout and does not migrate the game schema
or upgrade its binary. If Compose fails after staging, fix the error and rerun
`--monitoring`; staged passwords and targets are reused.

ForcAD removal has no dry-run and permanently deletes the checkout, database
and Compose volumes. Pre-existing packages are kept; purge stops if unrelated
Docker resources make ownership unclear. Do not prune the host.

## Router/VPN uninstall options

| Option | Effect |
| --- | --- |
| `--dry-run` | Preview Router/VPN removal. |
| `--files-only` | Stage/test files only; uninstall files without reverting manual live changes. |
| `--force` | Back up later edits to pre-existing shared files and restore originals. |
| `--discard-backups` | Remove rollback backups after forced uninstall. |
| `--resume` | Continue interrupted live Router uninstall with valid journal and manifest. |
| `--keep-packages` | Keep installer-added packages without prompting. |
| `--purge-packages` | Remove installer-added data; refuse unowned APT removals. |

Normal removal deletes newly created Router/VPN files, including edited copies,
and restores shared files from backup. Package prompts default to keep; failed
setup or purge retains ownership records. Keep records until cleanup succeeds.
