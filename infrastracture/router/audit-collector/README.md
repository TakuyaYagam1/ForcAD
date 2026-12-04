# Router audit collector

Run from the rendered `router/` bundle on a Debian 12/13 router **after** installing
its nftables rules. The rules must accept TCP/6514 only from each team subnet on
its corresponding team interface; do not allow WAN, participant/admin VPN, or
other team interfaces. The collector binds only the listed team-gateway IPv4
addresses, never an unauthenticated or plaintext listener. The operator must
confirm the firewall rule before invoking this standalone installer.

```sh
sudo bash audit-collector/install.sh --gateway-list audit-collector/gateway-ips.txt
# Alternatively: --gateway-ip 10.1.1.1 --gateway-ip 10.2.1.1 ...
sudo bash audit-collector/issue-client.sh vulnbox-01
```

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
gateways change. The server certificate is signed by a locally generated CA and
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
each VM, run `issue-client.sh <name>` once; stage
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
The server accepts any `*.audit.forcad` certificate issued by its private CA:
it does **not** bind certificates to source IPs or specific teams. Firewall source
scope is separate; a stolen client key can send logs under its own name from any
permitted team IP. Client certificates must have clientAuth EKU, server certificates
serverAuth EKU.

Accepted events are selected by `local6` / `authpriv` / `auth`, timestamped using
router receive time in UTC, JSON-encoded, and stored under
`/var/log/forcad/audit/<source-ip>/events.log`; syslog-supplied hostname is
included as a **claim**, never used for identity or path routing. Source IP
is the VLAN connection address, so hosts sharing an address share a file.
Local rsyslog and other facilities retain their existing handling. Files are
synced per write by rsyslog and rotated hourly (also at ~20 MiB/file) with
7-day retention, maximum 168 archived files per source; this is a retention bound,
not an exact disk quota against a very high-volume sender within one hour.
Monitor available disk space and rsyslog failures. `health.py probe` makes an
actual mTLS connection from a VLAN host with an issued identity, sends unique
audit and SSH probes, and tries a no-certificate event. `health.py check` verifies
the events were actually written and the no-certificate event was not. Run
against every gateway IP using an appropriately issued client identity.

The installer also starts `forcad-ssh-flows.service`. It records conntrack
`NEW`/`DESTROY` events for participant→vulnbox TCP/22 into root-only
`/var/log/forcad/audit/ssh-flows.jsonl`, including both the original VPN tuple
and translated reply tuple with UTC receipt time. The rendered
`participants.txt` and `targets.txt` restrict collection to participant SSH.
Join the VPN pcap's source address, source port, target and destination port to
the original tuple, then associate the translated tuple and VM audit timestamp.
Router or conntrack restarts, netlink buffer overflow and downtime can leave
missing events; inspect `journalctl -u forcad-ssh-flows.service` and save a
`conntrack -L` snapshot while a disputed flow is live. Logs rotate hourly and
expire after seven days. The source IP and hostname in syslog are not proof
of client certificate identity; certificate-to-source binding is not enforced.

To stop/removal without deleting logs or credentials:

```sh
sudo systemctl disable --now forcad-audit-rotate.timer
sudo systemctl disable --now forcad-ssh-flows.service
sudo rm /etc/rsyslog.d/30-forcad-audit-collector.conf
sudo rm /etc/systemd/system/forcad-audit-rotate.{service,timer}
sudo rm /etc/systemd/system/forcad-ssh-flows.service
sudo rm /etc/forcad/audit-collector/logrotate.conf
sudo systemctl daemon-reload
sudo systemctl restart rsyslog
```

Also remove the router's collector TCP/6514 nft input exception during router
firewall update. Preserve `/etc/forcad/audit-collector/` and
`/var/log/forcad/audit/` by default; remove these manually **only after**
exporting or intentionally destroying sensitive credentials and event history.
