# screed

A dashboard for TVs and spare monitors, built on Bun. Running it needs no
other packages, except to [cast YouTube to Glance](#casting-youtube-to-glance).

    bun start      # Glance at http://127.0.0.1:4321, Dev wall at /wall
    bun run dev    # same, updating open pages and the server as you edit

To work on it, run `bun install` once for the type definitions. Then `bun fmt`
formats the files, `bun lint` looks for likely mistakes, `bun check` checks the
types and `bun test` runs the tests. Some of the tests open the pages in a hidden
browser, so they need Chrome or Edge.

To put a screen on a TV, use `bun run cast`. For a quick look, you can also open it
in Chrome and cast that tab.

## Casting to TVs

    bun run cast   # with the server already running in another terminal

This keeps a screen on each TV listed in `cast.toml`, with no window or tab to keep
open. Copy `cast.example.toml` to start one. Each TV has its own screen, and they all
share one server.

- It starts straight away on a TV whose Chromecast is idle. If something else is on, such
  as a video, it waits until the Chromecast has been idle for a minute. Only
  `--take-over` changes that, and only once (see below).
- If a cast drops, it starts again after the same minute. If casts keep failing, it
  waits longer each time, up to 16 minutes.
- **To get the TV back**, press Ctrl+C. Stopping the cast from a phone works only for
  a minute.
- **Casting can turn a TV on,** and a Chromecast doesn't say whether its TV is off.
  To keep a dropped cast from turning yours on at night, set `quiet` hours for it.
  A cast that's already running carries on. One that dropped starts again when the
  quiet hours end.
- **Running it in quiet hours** still casts, because you've just asked for it. If the
  Chromecast can't be found yet, or a try fails, it keeps trying. Once the first cast
  has started, or the TV turns out to be in use, quiet hours apply.
- It keeps its files in `.cast`, which git ignores. It's safe to delete while this is
  stopped.

To replace whatever is on the TVs, even a video, add `--take-over`:

    bun run cast --take-over

It's for when someone has just asked for the TV. It applies to every TV in `cast.toml`,
once for each: the first time its Chromecast answers, even if that cast then fails, or
the Chromecast takes a long time to be found. After that, `cast` gives way to anything
else as usual, and a later try never interrupts a video.

To run it from another program, with no terminal, add `--stop-with-stdin` and give it a
pipe as its standard input:

    bun run cast --stop-with-stdin

Closing the pipe then stops it just as Ctrl+C does, and takes the page off the TV. That
also happens if the other program crashes. Killing `cast` instead leaves the page on the
TV. Without `--stop-with-stdin`, it ignores standard input.

### Is it on the TV?

While `cast` runs, `.cast/status.json` says how each TV is doing, for other programs
to read:

    { "tvs": [{ "name": "Office TV", "state": "casting", "text": "Casting." }] }

`text` is for people, and can change. `state` is one of these:

- **`starting`**: it's looking for the Chromecast for the first time, or starting a cast.
- **`casting`**: the page is up, as far as `cast` can tell.
- **`waiting`**: nothing is wrong. Something else is on the TV, it's quiet hours, or
  the Chromecast hasn't been idle for long enough.
- **`failed`**: it can't find the Chromecast, couldn't cast, or the page stopped. It
  keeps trying, and this stays until the next try, unless something else is on the TV
  or quiet hours begin to hold it up.

`casting` can't promise that someone can see the page:

- A Chromecast doesn't say whether its TV is on.
- It can take about a minute to notice that a page has stopped.
- For a page that isn't screed's, the Chromecast says only that DashCast is open.

The file is replaced whole, and only when something changes. It's deleted as soon as
`cast` is told to stop. If `cast` is killed or crashes, an old one stays, so trust it
only while `cast` is running.

### DashCast

The Chromecast opens the page itself, so this PC needs no browser. It uses
[DashCast](https://github.com/madmod/dashcast), a free, open source Chromecast app that
someone else runs, and needs the internet to start. The page has to work in the
Chromecast's browser, which can be old. It can be one of screed's or on the web. Any other
`localhost` page is refused, because to the Chromecast that address means itself.

### The page's address

The Chromecast opens the page by name, because many music videos won't play in a page whose
address is a number. It can't look up the names on a home network, so this uses
[sslip.io](https://sslip.io), a free public service where `192-0-2-1.sslip.io` means
192.0.2.1. Nothing needs setting up. The service sees this PC's address on your network,
which can't be reached from the internet, but never the page.

If the page doesn't open by name within 15 seconds, `cast` uses the number. To use a name
of your own, set `CAST_HOST`.

### Firewall

The Chromecast has to reach this PC, on port 4399. `cast.ts` answers only the
Chromecasts it's casting to, and refuses everyone else. The server itself still accepts
only this PC.

If it says "the Chromecast can't reach this PC", a firewall is the likely reason.
Windows asks about this the first time. If that was closed or cancelled, Windows
blocks Bun from then on, until you turn off its "Block" rules for `bun.exe` in Windows
Defender Firewall. This, in PowerShell as administrator, lets in one Chromecast:

    New-NetFirewallRule -DisplayName 'screed' -Direction Inbound -Action Allow `
      -Protocol TCP -LocalPort 4399 -Profile Private -RemoteAddress <its address>

## Casting YouTube to Glance

While `bun run cast` has Glance on a TV, a phone can cast YouTube videos to it, as it
would to a Chromecast. The video takes the place of the clock and weather, and the rest of
the dashboard stays up. To set it up:

1. Run `bun install`, for the one package this needs.
2. Set `YOUTUBE_NAME` to what phones should call it, such as `Glance`, and restart the
   server.
3. Let phones through the firewall. On Windows, in PowerShell as administrator:

       New-NetFirewallRule -DisplayName 'screed: phones find Glance' -Direction Inbound `
         -Action Allow -Protocol UDP -LocalPort 1900 -Profile Private -RemoteAddress LocalSubnet
       New-NetFirewallRule -DisplayName 'screed: phones connect' -Direction Inbound `
         -Action Allow -Protocol TCP -LocalPort 4400 -Profile Private -RemoteAddress LocalSubnet

   As above, "Block" rules for `bun.exe` win over these.

Then tap the cast button in the YouTube app, with the phone on the same network, and pick
that name. Your Chromecast is in the list too, and picking that replaces the dashboard.

- **Pausing, jumping, volume and the queue** work from the phone. The music goes on when
  the phone sleeps. Disconnecting in the app brings the clock and weather back.
- **From YouTube's website in Chrome**, use the cast button in the video player, both to
  start and to stop. Closing the tab doesn't stop the video. To stop it after that, open
  YouTube again and use the same button.
- **Some videos can't play here**, because their owners don't allow it outside YouTube.
  Glance says so, and goes on to the next one after 8 seconds.
- **There may be ads.** The video plays in YouTube's own player, without your account.
- **Glance is in the phone's list only while it's on a TV.** With several TVs, the first
  one plays the video.
- **After the server restarts**, pick Glance on the phone again.
- **Anyone on your network can cast to it**, as with a Chromecast. Only devices on this PC's
  own networks get an answer, and websites never do.

This isn't an official way in, so a change at YouTube can break it. The phone and the
server talk through YouTube, with
[yt-cast-receiver](https://github.com/patrickkfkan/yt-cast-receiver). It adds about 15 MB
to the server's memory while it's in use.

## Logs

Both programs write what they show in the terminal to `logs` in this folder too, in a
file for each day: `server-<date>.log` and `cast-<date>.log`. To follow one in
PowerShell:

    Get-Content logs\cast-2026-01-31.log -Wait -Tail 50

Each program deletes its own files after 7 days. Git ignores the folder, and it's safe
to delete. The logs can name your repos, folders and TVs, so read them before
sharing them.

## Glance screen

- **Clock:** runs in the page.
- **Weather:** current conditions and the next 10 hours from
  [Open-Meteo](https://open-meteo.com/), refreshed every 15 minutes. It is free
  for non-commercial use, needs no key, and asks to be credited on screen. If
  refreshes fail, the last forecast stays up and is marked old after 35 minutes.
  In the mainland US it is the National Weather Service's blend of many models
  (NBM), and elsewhere it is whichever model Open-Meteo picks.
- **PC stats:** CPU, RAM, network speed, GPU, free space on the Windows drive and how
  long the PC has been on, every 5 seconds. The network and GPU are read only on
  Windows, and show a dash elsewhere.
  - The network is everything this PC downloads and uploads, including to other devices
    at home. VPNs and virtual machines aren't counted twice.
  - The GPU is its busiest part, as in Task Manager. With two GPUs, it's the busier one.
  - The charts show the last 24 hours, with gaps for when the server was off. CPU and
    RAM go from 0 to 100%. The network goes up to its busiest 10 minutes, and "peak avg"
    is the average speed then.

  The charts come from `history.sqlite` in this folder, which git ignores and which
  keeps 7 days. It's safe to delete while the server is stopped.

- **Repos:** every git repo next to this folder, checked every 30 seconds. Ones
  with changes, unpushed commits (↑) or a pull needed are listed first. Read-only, and it
  never fetches, so ↑ and ↓ are as of each repo's last fetch. A branch with no
  upstream is not counted as ahead. A repo that takes over 15 seconds is listed as
  "can't read", so it can't hold up the others. If the checks stop working altogether,
  the last data stays up, and after 2 minutes it's marked old in place of the totals.
- **Pull needed:** shown when GitHub's default branch has a commit that the same branch
  here doesn't, even if another branch is checked out. It needs no fetch, because
  the newest commit comes with the rest of GitHub's data, so it can take about 2½ minutes to
  appear. It goes within 30 seconds of a pull. It's only for repos you can push to, since a
  clone of someone else's project would nearly always have it.
- **Pull requests:** listed above the repos when there are any to show, up to 8, with
  the most pressing first. Each says what it needs:
  - **has conflicts** or **checks failing**
  - **changes requested**, on one of yours
  - **needs review**, when the repo requires one and it isn't yours
  - **needs updating**, when it must catch up with the default branch first
  - **ready to merge**
  - **checks running**, when it needs nothing until they finish

  Drafts are left out, and so are ones waiting for someone else. Only the 20 most
  recently updated in each repo are looked at, and only in repos you can push to. The
  data is the same as Dev wall's, and it's marked when it's more than 7 minutes old.

## Dev wall

- **Cards:** repos with a commit in the last 14 days, newest first, with their
  branch, changes and last commit, and "pull needed" as on Glance. Ones with changes are
  tinted. The rest are listed underneath, along with any past the 14 cards that fit.
- **Checks and open pull requests** come from GitHub every 2 minutes, for repos
  whose `origin` is there. "Passing" is about the newest commit on GitHub's
  default branch, not about what's on this PC. This is read-only, and uses the
  login of the [GitHub CLI](https://cli.github.com/). Without `gh`, the cards
  show only what git knows. Old data is marked after 7 minutes, and what git knows after 2.
- **The most pressing pull request** in each repo is shown too, with what it needs, as
  on Glance. "+2" after it means there are two more like that. "3 PRs" counts every open
  one, drafts included.
- **Clock and weather** are the same as on Glance.

If a screen loses the server, or hears nothing from it for 20 seconds, it says so and keeps
trying to reconnect. The last data stays up until then.

The pages are for this PC only. `bun run cast` passes them on to your Chromecasts.

## Settings

Environment variables. Bun also reads them from a `.env` file in this folder,
which git ignores.

- `WEATHER_LOCATION`: latitude and longitude, such as `40.71,-74.01` for New
  York. There is no weather without it. It is sent to Open-Meteo, so round it to
  two decimals.
- `PORT`: 4321 unless set.
- `YOUTUBE_NAME`: what phones call Glance when they cast YouTube to it. They can't unless
  it's set.
- `YOUTUBE_PORT`: where those phones connect. 4400 unless set.
- `HISTORY_FILE`: where to keep the PC stats. `history.sqlite` in this folder unless
  set.
- `LOG_FOLDER`: where to keep the logs. `logs` in this folder unless set. If it's set to
  nothing (`LOG_FOLDER=`), there are no files.
- `CAST_FILE`: the list of TVs for `bun run cast`. `cast.toml` in this folder unless
  set.
- `CAST_FOLDER`: where `bun run cast` keeps its files. `.cast` in this folder unless
  set.
- `CAST_HOST`: a name for this PC that Chromecasts can look up, such as
  `screed.example.com`. It must point to this PC's address on your network. A name from
  sslip.io unless set. If it's set to nothing (`CAST_HOST=`), `cast` uses the number.
- `CAST_PORT`: where Chromecasts connect to `bun run cast`. 4399 unless set.
- `REPOS_ROOT`: the folder to scan for repos. The parent of this one unless set.
