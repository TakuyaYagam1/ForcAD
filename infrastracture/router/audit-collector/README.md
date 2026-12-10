# Router audit collector

Run from the rendered `router/` bundle on a Debian 12/13 router **after** installing
its nftables rules. The rules must accept TCP/6514 only from each team subnet on
its corresponding team interface; do not allow WAN, participant/admin VPN, or
other team interfaces. The collector binds only the listed team-gateway IPv4
addresses, never an unauthenticated or plaintext listener. The operator must
confirm the firewall rule before invoking this standalone installer.
The collector expects the Debian default rsyslog service to run as root. Its
configuration and TLS files are root-owned; audit logs are owned by root:adm.
Custom rsyslog privilege-dropping configurations require separate adjustment.

```sh
sudo bash audit-collector/install.sh --gateway-list audit-collector/gateway-ips.txt \
  --identity-map /root/private-vm-inventory.csv
# Alternatively: --gateway-ip 10.1.1.1 --gateway-ip 10.2.1.1 ... --identity-map FILE
```

The installer issues a client certificate for every inventory row. On reruns it
validates and preserves existing identities; an incomplete, expired, mismatched,
or untrusted pair stops the installation and requires operator intervention.
It never overwrites or automatically rotates a client key.

The normal router installer can do this automatically when `[audit_collector]`
is enabled. It uses `audit-collector/network.csv` from the rendered bundle and
exports `ca.pem` plus `clients/<name>/client.crt` and `client.key` to the
configured router-local `export_dir`. The export is root-only; copy it securely
to Proxmox and configure `AUDIT_CA_FILE` and `AUDIT_CLIENT_CERT_DIR` there.
Existing differing exported files cause an error and must be inspected manually.
Export does not contain the CA private key or the server key. Old client files
in the export directory are retained for the operator to manage.

`private-vm-inventory.csv` is a semicolon-separated file with this exact header:

```csv
vmid;name;ip_cidr;gateway;bridge;vlan;cores;memory;apt_mirror;docker_mirror;disk
410;team1;10.183.101.2/24;10.183.101.1;vmbr42;101;;;;;
411;team2;10.183.102.2/24;10.183.102.1;vmbr42;102;;;;;
```

`render.py` generates `vulnboxes/network.csv` in this format, with lowercase
client IDs and network fields filled in. Copy it to a private inventory file,
then fill in the unique Proxmox `vmid` and `bridge` for every VM. The remaining
empty fields use the Proxmox deployer's defaults. Review names and network values
before issuing certificates; use the same inventory on the router and Proxmox.
Keep the generated network file separately for deploy-time network validation.

For health checks, copy `health.py` (not any router private key) onto a vulnbox
or other host on the **team VLAN**. Run with that host's issued mTLS identity:

```sh
sudo python3 health.py probe 10.1.1.1 \
  --ca /etc/rsyslog.d/forcad-collector-ca.pem \
  --cert /etc/rsyslog.d/forcad-client.crt \
  --key /etc/rsyslog.d/forcad-client.key
# Note the emitted source_ip, markers, and no_cert_marker values.
```

On the router, paste the values (without the `source_ip=` labels):

```sh
sudo python3 audit-collector/health.py check <source_ip> <markers> <no_cert_marker>
```

`gateway-ips.txt` is a newline-delimited public list of **local team gateway
IPv4 addresses** (maximum 32); one entry per team. Re-run the installer if team
gateways or VM identities change. `--identity-map` is the operator's trusted
`inventory.csv` used for VM deployment, copied to the router by an administrator.
It binds each unique VM name and IP to one configured team gateway; only gateways
represented in the inventory receive a listener. The inventory must agree with
the deployed network and firewall. Never allow participants to modify it.
The server certificate is signed by a locally generated CA and
contains DNS SAN `router.audit.forcad` plus every gateway IP as IP SAN. The
private CA key stays root-only at `/etc/forcad/audit-collector/ca.key`.
Importing an externally supplied CA/server certificate is not supported: the
installer generates its own CA on first install and validates existing keys,
chain, usages, certificate expiry, and server IP SANs on reruns. Reruns preserve
CA and issued client identities; a changed gateway set rotates the server leaf.
Keep the CA key offline/guarded after issuing identities as required by your
threat model; compromise lets attackers issue accepted client certificates.

Copy **only** the public `/etc/forcad/audit-collector/ca.pem` securely to the
Proxmox provisioning machine and set `AUDIT_CA_FILE` to that local path. For
each VM, the installer creates its identity; stage
`/etc/forcad/audit-collector/clients/<name>/client.crt` and `client.key` under
`AUDIT_CLIENT_CERT_DIR/<name>/client.crt` and `client.key` on the provisioning
machine. These files are **secrets** (especially `.key`); never put them into
the rendered router bundle, repository, or general-purpose shared storage.
Protect the staged directory and deployment snippets (mode 0600), transfer
credentials to their named VM only, and securely remove temporary copies when
provisioning is complete. Names are lowercase alphanumeric/dashes, without
adjacent/leading/trailing dashes. Reissue/revocation is intentionally manual:
to revoke a compromised identity you must replace the CA and reissue all clients
(or deploy an explicit CRL policy); deleting a local certificate does **not**
revoke one already deployed. Both client and server require GnuTLS `x509/name`
with CA chain verification, client SAN `<name>.audit.forcad`, and server
`PermittedPeer=router.audit.forcad`. The client's TLS target is its team's
gateway IP, port 6514; client certificate/key and public CA configure rsyslog
`omfwd` TLS-only, forwarding `local6` audit and `auth` / `authpriv` SSH events.
Each gateway listener accepts only the client certificate named for its mapped
VM and rejects events whose TCP source IP differs from the mapped VM address.
Client certificates must have clientAuth EKU, server certificates serverAuth EKU.
The firewall and VM/VLAN isolation must also enforce the rendered source-IP to
team-interface mapping. Participants must not obtain another VM's private key or
modify the CA, inventory, router or hypervisor. These checks isolate the reported
VM identity; they cannot establish that the event contents from a root-controlled
VM are genuine or complete.

Accepted events are selected by `local6` / `authpriv` / `auth`, timestamped using
router receive time in UTC, JSON-encoded, and stored under
`/var/log/forcad/audit/<source-ip>/events.jsonl.gz`; syslog-supplied hostname is
included as a **claim**, never used for identity or path routing. The `vm_id`
field is set by the collector from its trusted inventory after certificate and
source-IP checks; message contents and the hostname claim are untrusted.
Local rsyslog and other facilities retain their existing handling. The collector
uses rsyslog gzip compression (level 6) with crash-recovery headers and flushes
buffered data every second. A crash can lose data still in memory. Files are
not rotated or automatically deleted by the collector. They grow without a
retention or size limit, even when compressed. Monitor available disk space and
rsyslog failures: a full disk
can prevent further events from being recorded. `health.py probe` makes an
actual mTLS connection from a VLAN host with an issued identity, sends unique
audit and SSH probes, and tries a no-certificate event. `health.py check` verifies
the events were actually written and the no-certificate event was not. Run
against every gateway IP using an appropriately issued client identity.

Each JSON line carries its own source metadata. Repeated keys and values
compress well together. To read the compressed file without repeating the source
fields on screen, use the installed viewer:

```sh
sudo python3 /etc/forcad/audit-collector/view-events.py \
  /var/log/forcad/audit/10.183.103.2/events.jsonl.gz
```

The viewer also reads legacy `events.log` and `events.log.gz`. On upgrade, the
installer compresses existing plain `events.log` files after restarting rsyslog;
it never overwrites an existing `events.log.gz`. The viewer skips malformed
historical records with a warning and does not edit the underlying log.

The installer also starts `forcad-ssh-flows.service`. It records conntrack
`NEW`/`DESTROY` events for participant->vulnbox TCP/22 into root-only
`/var/log/forcad/audit/ssh-flows.jsonl`, including both the original VPN tuple
and translated reply tuple with UTC receipt time. The rendered unit's
`--participants` network and `targets.txt` restrict collection to participant SSH.
Join the VPN pcap's source address, source port, target and destination port to
the original tuple, then associate the translated tuple and VM audit timestamp.
Router or conntrack restarts, netlink buffer overflow and downtime can leave
missing events; inspect `journalctl -u forcad-ssh-flows.service` and save a
`conntrack -L` snapshot while a disputed flow is live. The flow log also grows
without rotation or automatic deletion. The listener binds each accepted client
certificate to its expected source IP; the syslog hostname remains an untrusted
claim and does not establish that the message contents are genuine.

The SSH flow collector requests an 8 MiB netlink receive buffer to reduce
`ENOBUFS` event loss during bursts. This does not recover events already lost
or guarantee loss-free capture. If warnings continue after reinstalling the
collector, check the service journal and the router's conntrack event rate.

For an existing collector, rerun the updated installer with `--identity-map` to
enable the identity binding, disable its old `forcad-audit-rotate.timer` and
stop any running rotation. Events written before the upgrade do not have a
verified `vm_id`; earlier versions also emitted malformed JSON, which remains
in the existing files unchanged. Previously deleted events cannot be recovered by this change.
Check separately for other rotation or cleanup policies affecting these paths.

To stop/removal without deleting logs or credentials:

```sh
sudo systemctl disable --now forcad-ssh-flows.service
sudo rm /etc/rsyslog.d/30-forcad-audit-collector.conf
sudo rm /etc/systemd/system/forcad-ssh-flows.service
sudo systemctl daemon-reload
sudo systemctl restart rsyslog
```

Also remove the router's collector TCP/6514 nft input exception during router
firewall update. Preserve `/etc/forcad/audit-collector/` and
`/var/log/forcad/audit/` by default; remove these manually **only after**
exporting or intentionally destroying sensitive credentials and event history.

To explicitly destroy the router's collector credentials after stopping the
collector and removing its rsyslog configuration, run
`sudo bash audit-collector/purge-credentials.sh --purge-credentials`.
This invalidates existing VM credentials on the next CA creation; it does not
remove audit logs or exported copies. Ordinary router uninstall preserves them.
