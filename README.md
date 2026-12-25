# screed

A dashboard for TVs and spare monitors, built on Bun. Running it needs no
other packages.

    bun start      # Glance at http://127.0.0.1:4321, Dev wall at /wall
    bun run dev    # same, updating open pages and the server as you edit

To work on it, run `bun install` once for the type definitions. Then `bun fmt`
formats the files, `bun lint` looks for likely mistakes, `bun check` checks the
types and `bun test` runs the tests. Some of the tests open the pages in a hidden
browser, so they need Chrome or Edge.

To put a screen on the TV, open it in Chrome and cast that tab. To switch
screens, change the address in that tab.

## Glance screen

- **Clock:** runs in the page.
- **Weather:** current conditions and the next 10 hours from
  [Open-Meteo](https://open-meteo.com/), refreshed every 15 minutes. It is free
  for non-commercial use, needs no key, and asks to be credited on screen. If
  refreshes fail, the last forecast stays up and is marked old after 35 minutes.
  In the mainland US it is the National Weather Service's blend of many models
  (NBM), and elsewhere it is whichever model Open-Meteo picks.
- **PC stats:** CPU, RAM and free space on the Windows drive, every 5 seconds. The
  charts show the last 24 hours, from 0 to 100%, with gaps for when the server was
  off. They come from `history.sqlite` in this folder, which git ignores and which
  keeps 7 days. It's safe to delete while the server is stopped.
- **Repos:** every git repo next to this folder, checked every 30 seconds. Ones
  with changes or unpushed commits (↑) are listed first. Read-only, and it never
  fetches, so ↑ and ↓ are as of each repo's last fetch. A branch with no
  upstream is not counted as ahead.

## Dev wall

- **Cards:** repos with a commit in the last 14 days, newest first, with their
  branch, changes and last commit. Ones with changes are tinted. The rest are
  listed underneath, along with any past the 14 cards that fit.
- **Checks and open pull requests** come from GitHub every 2 minutes, for repos
  whose `origin` is there. "Passing" is about the newest commit on GitHub's
  default branch, not about what's on this PC. This is read-only, and uses the
  login of the [GitHub CLI](https://cli.github.com/). Without `gh`, the cards
  show only what git knows. Old data is marked after 7 minutes.
- **Clock and weather** are the same as on Glance.

The server listens on this PC only.

## Settings

Environment variables. Bun also reads them from a `.env` file in this folder,
which git ignores.

- `WEATHER_LOCATION`: latitude and longitude, such as `40.71,-74.01` for New
  York. There is no weather without it. It is sent to Open-Meteo, so round it to
  two decimals.
- `PORT`: 4321 unless set.
- `HISTORY_FILE`: where to keep the PC stats. `history.sqlite` in this folder unless
  set.
- `REPOS_ROOT`: the folder to scan for repos. The parent of this one unless set.
