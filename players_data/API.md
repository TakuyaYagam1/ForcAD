# ForcAD API

## 0. Export `FORCAD_URL` and `FORCAD_TEAM_TOKEN`

```sh
export FORCAD_URL='http://<forcad-host>'
export FORCAD_TEAM_TOKEN='<your-team-token>'
```

## 1. Game rules

Open `$FORCAD_URL/api/v1/rules` in a browser, or fetch the rules as JSON:

```sh
curl -fsS -H 'Accept: application/json' "$FORCAD_URL/api/v1/rules"
```

## 2. Checker data

```sh
curl -fsS "$FORCAD_URL/api/v1/client/attack_data/"
curl -fsS "$FORCAD_URL/api/v1/client/teams/"
```

The team list marks the practice team with `"kind": "npc"`. Its flags are accepted but earn no points.

## 3. Flag submission

```sh
curl -sS -i -X PUT "$FORCAD_URL/flags" \
  -H "X-Team-Token: $FORCAD_TEAM_TOKEN" \
  -H 'Content-Type: application/json' \
  --data '["AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="]'
```

A flag consists of 31 uppercase ASCII letters or digits followed by `=`. On `200`, the response contains `flag` and `msg` for each flag, in submission order. The board accepts flags only while the game is running.

## 4. API limits

| Scope | Default limit | How a batch counts |
| --- | ---: | --- |
| One `PUT /flags` | Up to 100 flags | A batch of 101 flags is rejected in full |
| One team across all its IPs | 200 flags/s, burst 500 | A batch of 100 uses 100 units, including duplicate or expired flags |
| `/flags` from one IP | 400 HTTP requests/s, burst 400 | One request regardless of batch size; teams behind the same NAT share the limit |
| `/flags` across the board | 2,000 HTTP requests/s, burst 2,000 | One request |
| Public `/api/` reads from one IP | 150 HTTP requests/s, burst 60 | Separate from `/flags` |

**Each team has a burst allowance of 500 flags.** With the full allowance, you can send five batches of 100 at once. From empty, it refills to 100 in 0.5 s and to 500 in 2.5 s. If you keep submitting, you can spend another 1,000 units over five seconds on top of your starting allowance. On `429`, wait at least as long as `Retry-After` specifies before retrying.

## 5. Game statistics

```sh
curl -fsS "$FORCAD_URL/api/v1/client/status/"      # game phase and round
curl -fsS "$FORCAD_URL/api/v1/client/scoreboard/"  # team stats by service
curl -fsS "$FORCAD_URL/api/v1/client/ctftime/"     # standings
curl -fsS "$FORCAD_URL/api/v1/client/events/"      # captures and announcements
```

**SLA:** A team's score is the sum of `service FP × service SLA` across its services, with SLA expressed as a fraction. Until the first counted check result, a service has 100% SLA and its current FP count in full.

**Flags and FP:** Each accepted flag from a non-NPC opponent counts as one capture for the attacker and one loss for the flag owner on that service. A team cannot score twice for the same flag. First Blood marks the first capture on each service and gives no bonus. Even within a batch, each flag's price uses the balances **after** the previous flag.

`A` and `V` are the attacker's and flag owner's FP on that service before submission. `H` is the game difficulty; `ln` is the natural logarithm:

```text
price = 50 × √H / (1 + exp((√A − √V) × ln(ln(H)) / 12))
loss  = min(V, price)
gain with inflation off = loss
gain with inflation on  = price
```

Examples for `H = 10`. Each row is a separate submission. Only the table values are rounded. New games default to 2,500 FP per service with inflation off. See `/rules` for your game's settings. The JSON from `GET /api/v1/rules` lists each service's starting FP.

| Attacker / owner before | Inflation | Attacker gains | Owner loses | Attacker / owner after |
| --- | --- | ---: | ---: | --- |
| 2,500 / 2,500 | Either | 79.06 | 79.06 | 2,579.06 / 2,420.94 |
| 10 / 10 | Off | 10 | 10 | 20 / 0 |
| 10 / 10 | On | 79.06 | 10 | 89.06 / 0 |
