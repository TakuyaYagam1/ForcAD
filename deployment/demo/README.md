# Local Skills game

This isolated Compose project runs ForcAD, WireGuard, the router, Zeek, Prometheus and Grafana with **10 teams and one real service**, [Skills](../../example_game_service/README.md). Each team has its own routed namespace, VPN player, nginx, Go API, PostgreSQL and preview worker. Only nginx is on the game network, at TCP/8081. Each team has a private nginx-to-API bridge and a separate internal API-to-PostgreSQL bridge. Database credentials are identical, but networks and volumes are separate. Preview uses a Unix socket and has no network.

The board runs the actual PFR checker with two flag locations. Scores and verdicts come from the game. There is no automatic flag submission. The standalone Skills stack is not needed.

## Start

Use Linux Docker Engine with kernel WireGuard, `wg`, `iproute2`, Compose 2.36+, Go, Make, Python 3.11+, Node.js and pnpm. See [toolchain versions](../../docs/DEVELOPMENT.md#toolchain). The default inventory starts 60 team containers in addition to the board and network services. For a smaller machine, keep at least two player teams in [settings.toml](settings.toml) before the first start.

From the repository root:

```sh
make -C backend sync-codegen
bash deployment/docker/scripts/demo.sh up
bash deployment/docker/scripts/demo.sh test
```

Use a fresh `.demo/` and matching volumes. Startup rejects incompatible saved settings before restarting containers. To extend an existing game, append teams only (up to 32); keep the original team order, network and game parameters. `up` checks host routes for overlap, builds the images, recreates the containers, and preserves volumes. It does not start the game. Start practice or a final in the admin panel.

| Access | Location |
| --- | --- |
| Board and admin | [Board](http://127.0.0.1:18080/) and [admin](http://127.0.0.1:18080/admin/); credentials in `.demo/config/runtime/admin.env` |
| Grafana | [Grafana](http://127.0.0.1:13000/); user `admin`, password in `.demo/compose.env` |
| Prometheus | [Targets](http://127.0.0.1:19090/targets) |
| First Skills instance | `http://10.183.101.2:8081/` inside the game network |
| Player and admin VPN | `.demo/network/players/team1.conf` and `.demo/network/wireguard/admins/admin-01.conf` |

Keep `.demo/` private. `compose.env` holds Grafana credentials, not team service settings. Do not share resolved Compose output. The board and monitoring ports bind to loopback. Override them with `FORCAD_DEMO_HTTP_PORT`, `FORCAD_DEMO_GRAFANA_PORT` and `FORCAD_DEMO_PROMETHEUS_PORT` in `.demo/compose.env`.

## Check the network and game

`test` checks real `/healthz` responses, VPN routing, team isolation, board access and metrics. It switches routing phases and restores the original phase on exit. It also runs CHECK and both PUT/GET scenarios from the worker on the first team, creating disposable records. Run it before starting a scored game.

```sh
bash deployment/docker/scripts/demo.sh phase pre-game
bash deployment/docker/scripts/demo.sh phase game
bash deployment/docker/scripts/demo.sh exec -T demo-player1 wget -qO- http://10.183.102.2:8081/healthz
bash deployment/docker/scripts/demo.sh logs -f demo-team1-backend demo-team1-frontend
bash deployment/docker/scripts/demo.sh ps
bash deployment/docker/scripts/demo.sh down
```

In `pre-game` players can reach their own service only. `game` opens all team services. Routing does not start or pause scoring. `stop` and `start` retain containers. `down` keeps volumes. Keep `.demo/compose.env` with the corresponding volumes.

During practice, `api/.venv/bin/python deployment/demo/timing.py --rounds 5` reports dispatch offsets and completion times for finished jobs. It does not time individual HTTP requests.

For the optional availability experiment set `extra_checks = 2` **before** creating a fresh game. Run `api/.venv/bin/python deployment/demo/availability.py healthy --rounds 3` in a running 60-second practice. `pause` tests restart and resume. `fault` requires at least three teams and temporarily interrupts team 3's Skills port. Use it only on a disposable local practice. Reports go to `.demo/network/`. Extra checks increase worker load and do not guarantee continuous availability.
