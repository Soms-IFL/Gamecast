# IFL Gamecast 2.0 — International Football League

A broadcast-style American football simulator for the IFL. The server runs the season on its own schedule, and everyone who opens the site watches the same game, play by play, at the same moment. Regular-season games average about 8 minutes. Longer games can delay the next kickoff.

**Updating an existing league?** Read [UPDATE.txt](UPDATE.txt) before starting the server. Run `node server.js --check-upgrade` against a copy of the hosted save.

## What's new in 2.0

- **Season 5 and the conference split:** the league doubles to 24 clubs in two conferences, the **Original Football Conference (OFC)** and the **Renegade Football Conference (RFC)**, each with West, Central and East divisions of four. Eight clubs make the playoffs (four per conference), conference semifinals and title games lead to the IFL Bowl, and the default calendar grows to nine broadcast days.
- **3D Gamecast:** a 3D broadcast view of the field (Three.js, WebGL 2) with Auto, Sideline, Chase and High cameras and a day/night switch. Browsers without WebGL 2 keep the 2D tactical view.
- **League timeline:** the IFL's story from the founding eight through every championship to the split, with any game a click from its replay.
- **New front page:** auto-written headlines, conference panels with every club's crest, and the featured game.
- **IFL Bowl celebrations:** a 3D trophy presentation for the champion, plus new kickoff intros and winner graphics.
- **New and redesigned club crests** for all 24 clubs (SVG), conference marks, and the league film *The Split*.
- **Records, replay videos and careers:** the league record book, downloadable MP4 replays (rendered in the browser, about 2.3× faster than before), the Retired tab with careers, and replay scrubbing.
- **Per-game rules versions:** every game stores the simulation revision it was played under (`simVersion`), so replays always match their recorded results.
- **API:** conference fields on teams, standings and playoff seeds, playoff `round` and `conference` on games, and `simVersion` on game summaries. See [API.md](API.md).

There is also a native Android app, [IFL Gamecast for Android](https://github.com/Soms-IFL/Gamecast-Android): live scores, the game viewer, standings and the bracket, records, notifications that follow the live stream, and in-app updates. Download it from its [releases](https://github.com/Soms-IFL/Gamecast-Android/releases/latest).

## Quick start (for the host)

Copy this whole folder to the computer or server that will host the league, then run the setup script for that system. It installs Node.js if it's missing, asks for a port and an admin password, and gets everything running.

### Windows

1. Double-click **`setup.bat`**.
2. Answer the questions. Pressing Enter accepts the suggested answer.
   - **Node.js:** if it's missing, the script offers to install it with winget.
   - **Port:** 3000 unless you pick another.
   - **Admin password:** type one, or leave it empty to get a generated one.
   - **Firewall rule:** lets other devices on your network connect. Windows asks for admin approval.
   - **Start automatically when you log in:** optional.
3. To start the league later, double-click **`start-ifl.bat`** and keep that window open.

### Linux (VPS, home server, Minecraft box)

```
cd /path/to/ifl
bash setup.sh
```

The script:
- installs Node.js LTS if needed (it may ask for your sudo password)
- asks for the port and admin password
- offers to run the league as a **background service** that starts on boot and restarts if it crashes
- offers to open the port in `ufw` or `firewalld`

Useful commands afterwards:
- Status: `sudo systemctl status ifl`
- Live log: `sudo journalctl -u ifl -f`
- Restart: `sudo systemctl restart ifl`

Without the service, run `./start.sh`, inside `screen` or `tmux` so it keeps running after you log out.

### After setup

- Open `http://localhost:3000` (or the port you chose). The setup script and the server both print the addresses friends on the same network can use.
- **Friends over the internet:**
  - Home PC: forward the port on your router to the host computer.
  - VPS: allow the port in the provider's firewall or security group.
- Sign in on the **Admin** tab with the password from setup. It's saved in `data/config.json`.
- You can run the setup script again at any time to change the port or password. Restart the league afterwards (`sudo systemctl restart ifl`, or close and reopen `start-ifl.bat`).

### Updating to a new version

Stop the league, copy the new files over the old ones, and leave the `data/` folder alone. That folder holds your league and settings. Then start it again.

**Updating to 2.0 from Seasons 1–4:** follow [UPDATE.txt](UPDATE.txt). In short: pause the schedule, back up the whole installation and its `data/` folder, and run `node server.js --check-upgrade` on a copy. A league that is still in Seasons 1–4 needs no conversion: the new alignment starts when Season 5 is created. A paused, unplayed twelve-club Season 5 can be converted once with `node server.js --expand-season5`.

## What's in the folder

| Path | What it is |
|---|---|
| `setup.bat` / `setup-windows.ps1` | Windows setup. Double-click `setup.bat`. |
| `setup.sh` | Linux setup: `bash setup.sh`. |
| `UPDATE.txt` | How to move an existing league to this version safely. |
| `server.js` | The league server: schedule, broadcasts, saving, admin API. No extra packages needed. |
| `postseason.js` | Builds each playoff round (semifinals, conference titles, the IFL Bowl). |
| `api.js` / `API.md` | The public read-only data API (`/api/v1`) and its reference. |
| `records.js` | Builds the record book by replaying finished games (cached, so a new game only adds its own plays). |
| `videos.js` | Stores and serves the replay videos an admin has saved (in `data/videos/`). |
| `thumbs.js` | Makes smaller copies of big PNG logos so pages load fast (cached in `data/thumbs/`). |
| `*.test.js`, `balance.cjs`, `careers.cjs` | Tests (`node --test`) and read-only balance and career benchmarks. |
| `public/` | The website. `index.html` and `app.js` (interface), `engine.js` (game simulation), `arena.js` and `vendor/` (3D broadcast, Three.js), `timeline.js`, `headlines.js`, `bowl.js` (Bowl celebration), `video.js` (replay video exporter, loaded only when used), `logos/` and `conferences/` (crests), `media/` (the league film). |
| `data/` | Created on first run. `league.json` holds the current season and all history; `config.json` holds the port and admin password. **Back this folder up.** |

## Running it by hand

If you'd rather not use the setup scripts:

1. Install **Node.js 18 or newer** from https://nodejs.org (any LTS version).
2. Open a terminal in this folder and run:

   ```
   node server.js
   ```

3. The first time it starts, it prints a generated **admin password** and saves it to `data/config.json`. To change the port or password, edit `port` / `adminPassword` in that file and restart.

### Settings

`data/config.json` holds `port`, `host` and `adminPassword`. Environment variables override the file:

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `3000` | Port the site runs on. |
| `HOST` | `0.0.0.0` | Network interface. Use `127.0.0.1` if you only serve it through a reverse proxy. |
| `IFL_ADMIN_PASSWORD` | from `data/config.json` | Admin password. |
| `IFL_DATA_DIR` | `./data` | Where the league is saved. |
| `IFL_VIDEO_MAX_MB` | `3072` | Largest replay video an admin can save on the server. |

### Letting friends in

- **Same network:** share `http://<host's local IP>:3000`.
- **Over the internet:** forward the port on the router (TCP 3000 by default), or put it behind a reverse proxy (nginx, Caddy) with a domain. If it's on a VPS or the Minecraft box, open the port in its firewall (for example `sudo ufw allow 3000/tcp`).
- If you expose it publicly, use HTTPS through a reverse proxy so the admin password isn't sent in plain text.

### Keeping it running

The server must stay running for the season to advance. If it's off, games that should have aired are recorded as soon as it comes back.

- **Linux:** `setup.sh` can install it as the `ifl` systemd service, which starts on boot and restarts after crashes.
- **Windows:** `setup.bat` can add it to your Startup folder so it starts when you log in. Otherwise keep `start-ifl.bat` open.

## Running the season (admin)

Open the **Admin** tab and sign in with the admin password.

- **League format:**
  - **Season 1:** 8 teams in two divisions. **IFL West** (Miskauga, Laiyford, Ashford, Argiroupolis) and **IFL East** (Greene Hill, Dennison, Parikia, Kyleton). Each team plays 10 games: division rivals home and away, and every team in the other division once.
  - **Seasons 2–4:** 12 teams in three divisions of four. **IFL West:** Miskauga, New Southington, Laiyford, Ashford. **IFL Central:** Bradyville, Argiroupolis, Kyleton, Parikia. **IFL East:** Dennison, Greene Hill, Montford, Newtown. Each team plays 14 games (division rivals twice, everyone else once) and has 7 home games. Four teams make the playoffs: the three division winners plus one wild card. Semifinals are 1 vs 4 and 2 vs 3, then the IFL Bowl.
  - **Season 5 onward:** 24 teams in two conferences (OFC and RFC), each with West, Central and East divisions of four. Each team plays six division games, eight other conference games and two rotating crossovers, with eight home games. Each conference seeds its three division winners ahead of one wild card. Semifinals are 1 vs 4 and 2 vs 3 within each conference, the winners meet for the conference title, and the two champions play in the IFL Bowl. That is 192 regular-season games and seven playoff games.
  - **When they join:** expansion teams get newly generated rosters, slightly boosted so they are competitive, when their first season is created. Season 1 always shows with its original West/East divisions.
  - **Season length:** when the league grows, the season is lengthened once to fit (6 days for 12 clubs, 9 days for 24). The admin can change it back.
- **Stadiums (Admin → Stadiums):**
  - **Teams with a stadium:** each has a stadium name and town, and plays its home games there.
  - **Teams without one:** their home games are played at a neutral stadium the admin picks, with no home advantage unless that stadium's team is playing.
  - **The IFL Bowl:** Season 1 is hosted by Miskauga, the founding team. After that, the previous champion hosts, falling back to Miskauga if the champion has no stadium.
  - **No stadiums entered:** every team hosts in its own city.
  - **Export / Import:** **Export…** downloads the stadiums as a small file (`ifl-stadiums.json`) that you can keep, share or copy to another league. **Import…** loads such a file into the table so you can look it over; nothing changes until you press **Save stadiums**. Teams that are not in this league are skipped, and a missing town falls back to the team's city.
  - **Starting stadiums:** a brand-new league begins with the IFL's stadiums already entered (for example Alloy Field in Miskauga). Parikia plays its home games at Spearhead-Camdyn Field, Montford at Unicellular Stadium and Bradyville at Skyline Stadium. The list lives in `DEFAULT_VENUES` in `server.js`. Once a league exists, this panel owns the list, so editing it (or clearing it) is never undone by a restart, and resetting the league keeps your stadiums.
  - **When changes take effect:** they only affect games that haven't started.
- **Season length (days):** how many real days a season takes from the first kickoff to the IFL Bowl. The regular season is spread over every day except the last, and the last day holds all the playoff rounds. With 24 clubs the default is 9 days:

  | Day | What airs |
  |---|---|
  | 1–8 | Two IFL weeks a day (24 games from 19:00, one broadcast at a time) |
  | 9 | Playoffs: the four conference semifinals, the two conference title games, then the IFL Bowl |
  | 10 | Next season's Week 1 |

  The admin panel previews the day-by-day plan for whatever you enter. Longer games push the next kickoff back, and upcoming broadcast lengths are recalculated on startup.
- **First game each day / Minutes between game starts:** when each day's games begin and how far apart they are. Times use the **server's** time zone. Viewers see times converted to their own clock.
- **Break between seasons (days)** and **Start the next season automatically:** with the defaults, the next season starts the day after the IFL Bowl.
- **Saved videos (Admin → Saved videos):** replay videos are made in the browser, so the server cannot make them itself. When you render one (⬇ Video under any replay) while signed in as admin, tick *Also save this video on the server*: it is uploaded to `data/videos/` and from then on every visitor can download it instantly and `/api/v1/games/{id}/video` serves it. The card lists what is saved, with download and delete. Videos can be large (a 1080p/60 game is roughly 100 to 200 MB), so delete what you do not need; `IFL_VIDEO_MAX_MB` caps one upload.
- **Season start (Admin → Season start):** move the start of a season that hasn't begun yet. It works when the previous season has ended and the new one is created or waiting to be created. Pick a date and the whole calendar shifts: Week 1 starts that day at "First game each day". Once the season's first game has begun, the date is locked (use **Start new season** instead).
- **Pause / Resume schedule:** stops new games from airing. A game already on air finishes. While paused, a new season is not created automatically. **Resume schedule…** never starts a game by itself: you choose when the next round starts (the next daily start time, in 15 minutes, right now, or any date and time). The games of that day follow it one after another, and every later day carries on at the usual daily start time. While the schedule is running, **Set next round start…** moves the next round the same way. Through the admin API, `resume` takes `startAt` (milliseconds) and `pause` with `paused: false` resumes at the next daily start.
- **Start next game now:** airs the next scheduled game right away, then the rest follow the schedule.
- **Sim next game instantly / Finish season instantly:** records results without broadcasting them. Useful for catching up or testing.
- **Start new season:** archives the current season in History (even if it's unfinished) and creates a new schedule. You can choose the date and time of the first game.
- **Reset league to Season 1:** erases every season, all history and records, injuries and roster changes, and starts over with the original Season 1 rosters. Schedule settings and the admin password are kept. You have to type `RESET` to confirm. Before wiping anything, the server saves the old league to `data/backup-<date>.json`. To undo a reset, stop the server, rename that backup to `league.json` (replacing the current one), and start the server again. Avoid this and the new-season button while updating a league.

## Team logos

Put logo images in **`public/logos/`**, named after the team: for example `boulders.png`, `miskauga.png`, `Miskauga Boulders.png` or `MIS.png`. Capitals, spaces and dashes don't matter. They show up the next time a page is opened or refreshed, with no restart needed, in these places:
- the scoreboard
- the scores ticker
- standings and the schedule
- team pages
- the end zones, and midfield for the home team

Big files are fine: the server automatically makes smaller copies of large PNG logos (kept in `data/thumbs/`, your originals are never changed) and the browser remembers them, so pages load fast and repeat visits download nothing. Transparent PNGs look best. `.webp`, `.svg` and `.jpg` also work (those are sent as they are, so keep them small). Teams without a logo keep their coloured badge. See `public/logos/README.txt` for every accepted name.

## Players, injuries and the offseason

Rosters change over time on their own. Each team carries 38 fictional players: starters plus backups.

- **Injuries:** about 1–2 per game, at NFL rates. An injured player leaves the game, the best healthy backup takes over, and he then misses his team's next few games. Most injuries last 1–2 games, some 3–8, and about 1 in 14 ends his season. Live games list each team's inactive players, and every team page has an injury report.
- **Aging and development:** every offseason players get a year older. Young players usually improve, players in their prime hold steady, and veterans decline. QBs and kickers last longer and running backs fade earliest. There's some randomness, so expect breakouts and busts.
- **Retirements:** older and declining players retire, usually 15–30 a year across the league.
- **Draft:** every opening is filled with a made-up rookie. The worst team picks first and the IFL Bowl champion picks last. The **Offseason report** on the Season tab (and in History) lists every pick, every retirement, and the biggest rating jumps and drops.
- **Rating history:** each team page shows the team's overall rating for every season.

Over a long run the league average stays about the same, but individual teams rise and fall.

## Broadcast length

- **Regular-season games:** about 8 minutes.
- **Semifinals:** about 10 minutes.
- **IFL Bowl:** about 15 minutes, with slower pacing, longer celebrations and a longer halftime.

The Bowl also gets a short pregame break after the preceding round on finals day. While a playoff game or the Bowl is on (or starting within 90 minutes), every page shows a banner linking to it.

## Everyone else

- **Timeline** follows the founding eight, championship runs, Kyleton’s rivalry with Argiroupolis and the conference split. Open a season to see its results or replay a game.
- **Home:** the front page, with the featured game (live, next up or latest final), auto-written headlines (results, upsets, injuries, streaks, clinches), this week's scoreboard, standings, leaders and the playoff bracket.
- **Live:** the game on air, ESPN Gamecast style.
  - **Joining:** viewers who join late land on the current play. When nothing is on air, a pregame card counts down to kickoff.
  - **Tabs:** Gamecast (field, drive tracker, win probability, scoring summary, game leaders, line score), Box Score, Play-by-Play grouped by drive, and Team Stats.
  - **Fullscreen:** the ⛶ button on the field, pressing F, or double-clicking / double-tapping the field shows just the scoreboard and field. It is sized to the real screen (phones, tablets in either orientation, TVs): the field fills the full width of the screen, and the scoreboard, play text and slider use the height that is left (only very wide or very short screens leave bars at the sides). The buttons and cursor hide after a few seconds (touch or move to bring them back), and the screen is kept awake where the browser allows it (needs HTTPS or `localhost`). Esc leaves it.
  - **Kickoff intro:** team crests and home and away names lead into a countdown. A winner graphic shows the final score, with a separate tie layout.
  - **IFL Bowl** adds an eight-second 3D trophy celebration with the winning club and final score. Choose Live → Exhibition → Preview IFL Bowl finish to try it locally. The championship summary lets you replay the celebration. Reduced motion skips the animated presentation.
- **Season:** division standings with conference filters from Season 5, the playoff picture, the schedule with air times, results and league leaders. Any finished game can be **replayed** at your own pace (1×–10×), and scrubbed: drag the slider under the field (quarter marks and scoring plays are shown on it), use **◀ Prev Play** / **Next Play ▶** or the ← → keys, or click any play in the Play-by-Play to jump there. The slider also appears in fullscreen.
  - **Download video:** the **⬇ Video** button under the replay turns the game into an MP4 you keep: the full broadcast with graphics, at 720p up to 4K and 30 or 60 fps (1080p/60 by default). It is made in your browser, on your own computer, using the graphics card's video encoder when there is one (NVIDIA NVENC, Intel Quick Sync, AMD AMF; the dialog names the one in use and lets you pick the processor instead), much faster than real time (a normal game takes under a minute on a typical computer: several encoders work on different parts of the game at once, and a picture that does not change is stored once and held, which looks identical but gives the file a variable frame rate; tick *Constant frame rate* in the dialog if your video editor needs a fixed one), so it needs a current Chrome, Edge, Safari or Firefox on `https://` or `localhost`. You can cancel at any time. If the admin has saved a copy on the server, the dialog offers it as an instant download instead.
- **History:** champions, all-time standings, league records, and every past season's standings, leaders and results, all replayable.
- **Records:** the league record book. Pick all time or a single season, then browse single plays (longest touchdown, run, pass, field goal, punt, returns), single games for players and for teams (most passing yards, biggest comeback, most points in a quarter…), drives, single seasons, streaks and titles, and careers. Each record shows who set it, against whom and when, with the play, and **▶ Watch** opens the replay of that game just before the play. Every category has a top 10.
- **Retired:** every player who has left the league, grouped by the season they left, their team or their position, with filters and a name search. Click a player for their season-by-season career, ratings and IFL Bowl titles.
- **Exhibition** (top of the Live tab): play any matchup on your own screen. It's not saved and doesn't affect the league.

## 3D broadcast

Start the local server and open `/?demo=kyl-arg#/game` for the Kyleton vs Argiroupolis
exhibition (seed 2, using the current rosters). The same matchup is available under
**Live → Exhibition game → KYL vs ARG · 3D demo**. Select the camera label to cycle
Auto, Sideline, Chase and High. Switching between 3D Broadcast and 2D Tactical
keeps the current play and time. Browsers without WebGL 2 fall back to 2D.

The stadium is shared. Player motion is choreographed from event paths and the
depth chart. It does not feed back into the simulation. Only exhibition playback
extends the action segment (1.56× duration), in both views. Live games, archived
replays and 2D video exports use the shared timeline. Active plays are now
16% longer and ordinary plays hold the finish for about 0.64 seconds.
Start the exhibition at a deep completion with a run after the catch
using `/?demo=kyl-arg&play=contact#/game`. The player opens paused.
Three.js r170 is bundled in `public/vendor` with its MIT license.

The Day/Night control changes the lighting locally. Half-speed playback is
available on exhibitions and replays. The on-field label follows the current
carrier. The 3D routes use the recorded ball path and named participants, with
approximated assignments where game events omit individual players.

## Game simulation

All seasons, playoffs and exhibitions use the original Seasons 1–4 simulation. The Season 5 conference split changes the schedule and postseason bracket. Players continue to develop, age, retire and enter through the draft using the original offseason rules. **Teams → Roster progress** shows actual changes in healthy ratings, draft additions and championships.

The server stores `simVersion` on each game. At startup it restores unplayed fixtures to version 1 and recalculates their duration. Games already in progress or completed retain their saved rules, including Gamecast 2.0 revisions 2 and 3. Unversioned replays use version 1.

The [Kyleton vs Argiroupolis demo](http://127.0.0.1:3055/?demo=kyl-arg#/game) uses seed 2 and the current roster. Run `node --test` for replay and rollover checks. To benchmark the original rules on a Season 5 snapshot, use `node balance.cjs 1 80 data/league.json` or `node careers.cjs data/league.json 12 12`. These read the snapshot and print JSON without changing the league.

## Season 5 preview and expansion clubs (developers)

Run `node server.js --preview` and open [Gamecast](http://127.0.0.1:3055/#/home).
The preview binds to localhost and uses its own `.preview/` directory, including
`.preview/config.json` for the generated admin password. It starts paused with
fresh rosters, no historical results and automatic advancement off. Changes made
through the preview admin panel persist in this folder. Run `node --test league.test.js`
to check schedules, playoff progression and an isolated Season 4 rollover.

A normal installation uses the existing league database. A new database starts
in Season 1. Back up the hosted data directory before updating. Starting a new season archives the current one. The new alignment
applies at Season 5 creation. To convert a paused twelve-club Season 5 before kickoff, stop the server and run `node server.js --expand-season5` on a copy. This creates a pre-split backup and rebuilds the schedule while retaining the existing draft, rosters and archives.

### Expansion roster

The `expansion` array in `public/engine.js` lists each slot in order. New
franchise colours and abbreviations are provisional. Westfield joins RFC West. Capitalopolis and Brewstown join OFC West. All three are awaiting coordinates.
Each franchise uses the following field order.

```js
[id, conference, region, city, nickname, primaryHex, secondaryHex, x, z, displayAbbreviation]
```

Keep IDs and array order stable because saves reference them. The optional
display abbreviation defaults to the ID. Bordenville (BOR), Syndicate (SYN)
and Mt. Lebanon (MTL) retain save IDs OE1, OE2 and RE2 respectively.
Fillmore Park (FPF) retains OC1 in OFC Central. All 24 franchises are confirmed.
Add a matching `City Nickname.svg` under `public/logos/`. SVG files take
priority over older PNGs. Restart the server after changing the team definitions.
Missing coordinates stay off the map and cause no distance penalty for unknown
routes. Stadiums are optional and can be assigned later in Admin.

The four newly named clubs retain their existing Season 5 rosters and fixtures.
The preview does not import the hosted league.

## Public API

The server also exposes a read-only JSON API for bots, overlays, stats sites, apps and other tools: standings, schedules, live scores, play-by-play, box scores, rosters, leaders, records and replay videos. No key is needed and it never shows anything before it has aired. It includes live streams (Server-Sent Events) that push each play as it airs. Try `http://localhost:3000/api/v1/status`. Full reference in [API.md](API.md). Environment variable `IFL_API_RATE` sets the per-IP limit (default 120 requests a minute, `0` for no limit).

The [Android app](https://github.com/Soms-IFL/Gamecast-Android) is built on this API.

## Notes

- Games are generated from a seed, so a game always replays exactly the same way. Don't change `engine.js` in the middle of a season, or replays of that season's games won't match their recorded results. Each game's `simVersion` keeps older games on the rules they were played under.
- To move the league to another machine, copy the `data/` folder along with everything else.
- Opening `public/index.html` directly (without the server) still works, but only for exhibition games.
