# Debian 13 Proxmox vulnboxes with audit forwarding

Build the Debian 13 genericcloud template on a Proxmox node, then clone VMs from a private operator inventory. The original template workflow preserves Docker (docker-ce or docker.io), sudo, qemu guest agent, local APT/Docker mirrors, static network, the per-VM `user` password, and the organizer's SSH-key-only login with password-based console access. Both users are Docker-group members with passwordless sudo: **neither is restricted or a tamper-resistant audit subject**.

## Prepare the Proxmox node

Shell scripts must use LF line endings. If a copy transferred from Windows has
CRLF endings, run `sed -i 's/\r$//' ./*.sh lib/*.sh` in this directory before
building the template. The repository enforces LF for future Git checkouts.

```sh
apt install -y libguestfs-tools python3 openssl
# Enable snippets on the configured SNIPPET_STORAGE without removing existing content types.
cp config.example.env config.env
# Copy runtime/vulnboxes/network.csv to inventory.csv, then complete VMIDs and bridges.
# Edit config.env privately: storage/bridges, DNS/mirrors, strong ORG_PASSWORD,
# AUDIT_CA_FILE and AUDIT_CLIENT_CERT_DIR. Edit inventory.csv with real VMIDs,
# safe unique VM hostnames/client IDs, addresses, bridges and VLANs.
# Write real organizer SSH public keys to organizator.pub (one per line).
./build-template.sh                 # --force replaces template; --refresh redownloads image
```

`config.env`, `inventory.csv`, `organizator.pub`, `out/`, private client keys and PEM files are gitignored. Do not copy the external `ad-image.tar.gz` archive into this repository. Do not commit credentials, snippets, keys or CA private material. `config.example.env` contains no password or key. Build obtains Debian genericcloud by `IMAGE_URL`, or use a local `IMAGE_FILE`; SHA512 is checked using `IMAGE_SHA512`, neighboring `SHA512SUMS`, or downloaded checksums. `SKIP_CHECKSUM=yes` is an explicit unsafe override. The build host must reach its `*_BUILD` mirrors; guests must reach their deployment mirrors. `DOCKER_APT_REPO=""` removes the docker-ce repository after install; container logs retain the upstream 10m × 3 cap.

## Router certificates and deploy

The router audit collector listens on each team gateway TCP 6514, presents a server certificate signed by its CA containing `router.audit.forcad` DNS SAN (and team-gateway IP SANs), and requires a distinct client cert per VM. Its installer issues missing identities from the inventory. Stage **only** the public CA `/etc/forcad/audit-collector/ca.pem` and that VM's `/etc/forcad/audit-collector/clients/<name>/client.crt` and `client.key` securely onto the Proxmox node outside the checkout. Point `AUDIT_CA_FILE` to the CA PEM and `AUDIT_CLIENT_CERT_DIR` to the parent of `<name>/client.crt` + `<name>/client.key`. Preserve access limited to root. The deployer checks the certificate CA, SSL-client purpose, `<name>.audit.forcad` certificate identity, and matching private key; it pins the router TLS peer to `router.audit.forcad`. `AUDIT_COLLECTOR_HOST` defaults to each inventory gateway; override only to a collector address reachable from every VM, with the same certified router peer. No private CA key is needed on Proxmox.

The renderer emits `vulnboxes/network.csv` with the full `inventory.example.csv` header, lowercase DNS-safe client IDs and network fields. Copy it to `inventory.csv` and fill in unique Proxmox VMIDs and bridges; other empty fields use `config.env` defaults. Review network settings and generated names before issuing certificates: punctuation is replaced with dashes, and collisions receive a VLAN-based name. Deployment validates the inventory itself; it does not compare it with a separate rendered network file. The VM's `<name>` must match its certificate and staging directory. Copy the same trusted inventory to the router and pass it to the collector installer as `--identity-map`; rerun when VM identities change.

```sh
./deploy.sh --dry-run
./deploy.sh --start
# Optionally: -i /root/private-vm-inventory.csv for a different operator inventory
```

Dry-run validates inputs and prints `qm` commands **without outputting passwords, client keys or snippets**. Real deploy writes one mode-0600 Proxmox user-data snippet per VM on configured snippet storage and mode-0600 `out/credentials-*.csv` (VM passwords); keep both storage locations restricted and backed up appropriately, and delete retired snippets only after VM lifecycle permits. Proxmox cloud-init ISO and guest cloud-init cache also contain the per-VM private client key and password hashes: **the guest and Proxmox administrators can extract them**. Never reuse client certs across guests. The script skips existing VMIDs rather than overwriting them. Running `--start` starts created VMs; without it, start them manually. `cloud-init` applies user-data once per instance ID: changing a snippet does not reconfigure a booted VM; recreate it or use `cloud-init clean` deliberately.

## Audit pipeline and checks

The template installs `auditd`, `rsyslog`, `rsyslog-gnutls`. Cloud-init writes x86_64 `b64` and compat `b32` syscall audit rules for **both** `execve` and `execveat` (success and failure; including SSH remote commands with no interactive TTY), enables `/etc/audit/plugins.d/syslog.conf` to emit each raw audit record to local6, and forwards local6 plus auth/authpriv (SSHD authentication) via rsyslog mutual TLS to gateway:6514. Audit records include the kernel's `msg=audit(<Unix epoch seconds>.<fraction>:<serial>)`, intrinsically UTC; the guest timezone only changes display timestamps. The rsyslog syslog header identifies the guest by hostname. It does not duplicate audit records by additionally forwarding audit.log/journal files.

The forwarding action has a bounded 1 GiB disk-assisted queue under `/var/spool/rsyslog`, retries indefinitely and saves queued messages on graceful shutdown. **Not guaranteed delivery:** prolonged outages, full disks, queue overflow, crashes before persistence, compromised/root-controlled VMs, audit backlog loss, or unavailable TLS credentials can lose events; standard syslog TCP/TLS does not offer end-to-end acknowledgments. Audit traces can include command arguments, process metadata and paths, but do not inherently include shell builtins, complete command output, or keystrokes. Attackers with root/Docker/sudo privileges can disable or alter guest audit collection and spoof host data: these logs are telemetry, not trusted evidence. Keep system clocks synchronized; audit timestamps use the kernel clock.

After first boot, inspect:

```sh
sudo cloud-init status --wait
sudo rsyslogd -N1
sudo systemctl status auditd rsyslog
sudo auditctl -l | grep forcad-exec
sudo auditctl -s                     # watch lost, backlog, enabled
sudo date -u; timedatectl status     # UTC clock / time synchronization
ssh user@BOX_IP 'printf hello; true'  # no PTY; then run on VM:
sudo ausearch -k forcad-exec -ts recent -i | grep -E 'type=(EXECVE|PROCTITLE)'
sudo ls -lh /var/spool/rsyslog/      # queued data when router unreachable
```

Confirm the router collector receives the corresponding audit event and an SSH auth/authpriv record tagged with that VM hostname. Check the router collector's logs if TLS fails. The snippet runs `rsyslogd -N1`, restarts rsyslog/auditd, loads rules with `augenrules --load`, verifies `auditctl -l`, and prints `auditctl -s`; check `/var/log/cloud-init-output.log` if boot provisioning fails. `auditctl -s lost` increasing is actual kernel-side loss regardless of rsyslog queue status.

## Auxiliary tools

`./rotate-org-password.sh [-i inventory.csv]` changes the organizer's password on existing VMs after updating private `ORG_PASSWORD` (requires organizer SSH key). `./push-file.sh -n 'flags/{NAME}.txt' '/root/flag.txt'` previews distributing files by organizer SSH key; remove `-n` to upload. Both scripts consume the same operator inventory and must only be run with trusted paths and hosts.
