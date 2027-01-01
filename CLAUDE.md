# screed

A self-hosted dashboard for TVs and spare monitors. It has two screens: Glance
(`/`) shows a clock, weather, PC stats and git repos, and Dev wall (`/wall`)
shows a card per active repo. See `README.md` for how to run it and what each
part does.

## Ground rules

- **Bun only.** Use Bun's built-ins (`Bun.serve`, HTML imports, WebSockets,
  `$`, `bun:sqlite`, `bun test`) instead of Vite, Express, `ws` and the like.
- **Ask before installing any package**, dev dependencies included.
- **Every change goes through a pull request.** Never commit on `main` or push
  to it. Start a branch from an up-to-date `main` before editing.
- **This repo is public.** Keep the user's location, keys, home setup and the
  names of their other repos out of code, docs, commits, PRs and screenshots.
  The location comes only from `WEATHER_LOCATION`. Notes about the user's own
  setup go in `CLAUDE.local.md`, which git ignores.
- **Git checks on other repos are read-only.** Never fetch, commit, stage or
  clean from here. Keep `GIT_OPTIONAL_LOCKS=0`, so a check can't get in the way
  of a commit running in that repo.
- **Label fake or old data on screen**, as "Old forecast" does. Someone will plan
  around whatever the TV says.
- Real repo names and status are fine to show on the TV.

## How it fits together

- The code is in `src`: `server` gathers the data, `pages` is what the browser runs, and
  `cast` is `bun run cast`. The server and the pages share `types.ts`, and the server and
  `cast` share `log.ts`. Tests are next to what they test. Settings and data stay in the
  top folder, not in `src`.
- `server.ts` holds one `State` object (`types.ts`) and sends all of it to every
  page, on connect and after each refresh. To add a tile: add a field to
  `State`, refresh it on its own timer, and draw it in `render()` in `glance.ts`
  or `wall.ts`.
- `bun run dev` uses `--watch`, not `--hot`. `--hot` keeps the old refresh timers
  running after each edit to the server, so they pile up and GitHub gets asked
  too often.
- Each screen has its own `.html`, `.css` and `.ts`. What they share, such as the
  clock and the connection to the server, is in `page.ts` and `base.css`.
- `history.ts` keeps PC stats in SQLite (`bun:sqlite`). A test copy of the server
  should set `HISTORY_FILE` to `:memory:`, so it doesn't write to the real one.
- Log with `log` from `log.ts`, not `console`, or it won't be in the files. It leaves out
  an error's extra fields on purpose: a failed fetch has its address in one, and the
  weather's address has the location. A test copy of either program should set
  `LOG_FOLDER` to an empty string, so it doesn't write to the real logs.
- A test copy of `cast` should set `CAST_FOLDER` to a temporary folder. The real one,
  `.cast`, has the sessions and `status.json` of the cast that's running. Other programs
  read `status.json`, so ask before renaming it, its fields or its states.
- GitHub data comes from one read-only query through the `gh` command, which the
  user approved at every 2 minutes. Ask before sending GitHub anything else.
- `cast.ts` is a separate program (`bun run cast`) that keeps a screen on each TV in
  `cast.toml`. `keep-casting.ts` decides when to cast. It must never take over a TV
  that's in use, except with `--take-over`, and then only the first time the Chromecast
  answers. A retry must never interrupt a video. `dashcast.ts` has the Chromecast open
  the page itself, with an app called DashCast. All TVs use the one server.
- `relay.ts` passes pages on to the Chromecasts. Besides `discovery.ts`, it's the only part
  that listens on the network, which the user approved for listed Chromecasts only. Keep
  its checks: the caller's address, `GET` only, and the origin on `/ws`. The user also
  approved passing on what a page says about its video, and nothing else, which
  `player-message.ts` checks.
- Chromecasts open pages by name (`page-address.ts`), because YouTube blocks many music
  videos in a page whose address is a number. They can't look up names on a home network,
  so the user approved sslip.io for this. Tests must set `CAST_HOST`, or they'd use it too.
- Pages must work in the Chromecast's own browser. A Chromecast Ultra has Chrome 90, and
  a 1280x720 page drawn at 1.5x, so 1920x1080 pixels.
- End a cast with `closeOnChromecast`, which closes only the session it's given. Anything
  else could close a video that someone has just started.
- Starting a cast can turn the TV on, and the Chromecast's status is the same with the
  TV on or off (checked on a Chromecast Ultra). That's what `quiet` hours are for.
- Glance can play a YouTube video in place of the weather. `player.ts` holds what should be
  playing, and `video.ts` makes YouTube's player match it. Only one page plays it, the first
  on a TV, or the sound would come from every open page. Its box must not have rounded
  corners or `overflow: hidden`: with those, a Chromecast Ultra draws the video very dark.
- Phones cast to Glance through `youtube.ts`, which is off unless `YOUTUBE_NAME` is set, so
  a test copy should set it to an empty string. `discovery.ts` is how phones find this PC.
  The user approved its two ports, UDP 1900 and TCP 4400. Keep its checks: only devices on
  this PC's own networks, no websites, and only while Glance is on a TV. The user also
  approved letting those devices stop the video, which is what Chrome's stop button asks for.
- A closed YouTube tab and a phone that goes to sleep look the same: each drops off with no
  goodbye. `youtube.ts` stops the video only for the tab, so that phones can sleep.
- `yt-cast-receiver` is patched (`patches`), because YouTube has needed a secret since
  December 2026 that version 2.1.0 doesn't know about. The patch also keeps it from loading
  `youtubei.js`, which takes about 20 MB. Before updating it, see what the patch still has
  to do. Change it only with `bun patch`: the files in `node_modules` can be hard links to
  Bun's cache, so editing them directly changes every later install.
- To try a real video, use a normal Chrome window. YouTube cuts off a headless one after
  about a minute, and it can't start partway there. Tests use a stand-in for the player.
- The clock runs in the page, so it keeps going if the server stops.
- Sizes in the CSS are multiples of `--u`, 1% of the width of the largest
  16:9 box that fits the window (19.2px at 1920x1080). Don't use fixed px: a
  cast tab is shorter than 1080 unless Chrome is full screen.
- The server's pages are on 127.0.0.1 only. `/ws` rejects
  other origins, because any website can open a WebSocket to localhost. Keep
  that check, and ask before making the server reachable from the network.

## The screen it's for

- A 1080p TV with a Chromecast, seen from a few feet away, so small, data-dense
  layouts are fine.
- `bun run cast` gets the page there, by having the Chromecast open it. The page never
  gets clicks or key presses from the TV, so a screen must work without any
  input.
- Memory on the user's PC is tight, so casting mustn't need a browser there. A headless
  Chrome showing Glance took about 250 MB.

## Checking a change

- Run `bun fmt`, `bun lint`, `bun check` and `bun test`, and add or update tests
  when behavior changes. GitHub runs all four on every pull request. There,
  unformatted files and lint warnings fail too. Tests must never use a real
  location, the network, `gh` or the user's own repos.
- `pages.test.ts` opens the real pages in a hidden browser (`Bun.WebView`) with
  made-up data. It checks what they say and that the text fits, not how they look.
- Look at each screen as well as the code. Take headless Chrome screenshots at
  1920x1080 and 1920x940 (roughly a normal browser window), using a throwaway
  profile:

  ```sh
  chrome --headless=new --user-data-dir=<temp folder> --hide-scrollbars \
    --window-size=1920,1080 --virtual-time-budget=4000 --screenshot=<file> \
    http://127.0.0.1:4321/
  ```

- Another session or terminal may already be using port 4321. Set `PORT` to run
  a second copy.
