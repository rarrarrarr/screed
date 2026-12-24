# screens-dashboard

A dashboard for TVs and spare monitors, built on Bun. Running it needs no
other packages.

    bun start      # http://127.0.0.1:4321
    bun run dev    # same, reloading as you edit

To work on it, run `bun install` once for the type definitions. Then `bun check`
checks the types and `bun test` runs the tests.

To put it on the TV, open the page in Chrome and cast that tab.

## Glance screen

- **Clock:** runs in the page.
- **Weather:** current conditions and the next 10 hours from
  [Open-Meteo](https://open-meteo.com/), refreshed every 15 minutes. It is free
  for non-commercial use, needs no key, and asks to be credited on screen. If
  refreshes fail, the last forecast stays up and is marked old after 35 minutes.
- **PC stats:** CPU, RAM and free space on the Windows drive, every 5 seconds.
- **Repos:** every git repo next to this folder, checked every 30 seconds. Ones
  with changes or unpushed commits (↑) are listed first. Read-only, and it never
  fetches, so ↑ and ↓ are as of each repo's last fetch. A branch with no
  upstream is not counted as ahead.

The server listens on this PC only.

## Settings

Environment variables. Bun also reads them from a `.env` file in this folder,
which git ignores.

- `WEATHER_LOCATION`: latitude and longitude, such as `40.71,-74.01` for New
  York. There is no weather without it. It is sent to Open-Meteo, so round it to
  two decimals.
- `PORT`: 4321 unless set.
- `REPOS_ROOT`: the folder to scan for repos. The parent of this one unless set.
