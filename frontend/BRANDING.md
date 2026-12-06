# GCC scoreboard configuration

## Countries and services

For GCC, put only the public country name in the ForcAD team `name` field.
Use `teams[].name` in the initial game YAML or pick a country in **Admin -> Teams**
after setup. Standings, profiles, events and the public API all use that field.
Keep internal team names in the organizer's separate roster. Renaming a country
keeps the team's ID, results, access and checker target.

Leave `logo_path` blank to use the flag matching the country name. Names are
exact, case-insensitive matches against the bundled country and territory
catalog independently of the browser. For an explicit override, set a path such as `/brand/flags/np.svg`,
or put a custom image in `public/teams/` and set
`logo_path: /team-logos/delegation.svg`. Clear the override to have the flag
follow country changes again. Restored logos keep their override after backup import.
External logos use the ordinary image presentation. IP addresses and name substrings play no role
in choosing a flag.

Set service names and their inventory through the ForcAD service editor or
the initial `tasks` config. The standings and profile use the same service
IDs and current names from the public API. The monitor renders a procedural
shape for every service, including when there are more than five.

## Branding options

Edit the public settings in [the Compose sample](../deployment/docker/.env.example)
and copy them to `deployment/docker/.env`. They are passed to the nginx image
build. Rebuild only the frontend to apply changes:

```sh
./control.sh compose up -d --no-deps --build nginx
```

For `pnpm dev` without Docker, export the settings you want to override before
starting Vite. These options are public and must never contain credentials.

| Variable | Effect |
| --- | --- |
| `VITE_BRAND_NAME` | Name in the header, admin login, and browser title. |
| `VITE_BRAND_SUBTITLE` | Header subtitle. The GCC default is `Cybersecurity 2026`. |
| `VITE_BRAND_LOGO` | Root-relative asset URL under `public/`. Used in the header, favicon, and loader. |
| `VITE_BRAND_PRIMARY` | Main color, in `#RRGGBB` format. |
| `VITE_BRAND_ACCENT` | Accent color, in `#RRGGBB` format. |
| `VITE_COUNTRY_NAMES_AS_TEAMS` | Interpret public player names as countries and suggest country names in the team editor. Defaults to `true` for GCC. |

Defaults on the GCC branch are `GCC`, `/brand/gcc-mark.svg`, `#E4FA48`,
and `#697EF6`. To use conventional team identities with this layout, set
`VITE_COUNTRY_NAMES_AS_TEAMS=false`. For ForcAD branding, set the name to
`ForcAD`, logo to `/brand/forcad-mark.svg`, primary to `#5B8DEF`, and accent to
`#38B7B0`. Quote hex values in `.env` files because `#` starts a comment.

See the [team logo guide](../public/teams/README.md) for supported formats.

The deployment builds in live mode by default. To run the fixture board, use
`pnpm --dir frontend dev:demo` or set `FORCAD_FRONTEND_MODE=demo` for a dedicated
rehearsal frontend.
