# IFL Gamecast API (v1)

A public, read-only JSON API for the league. It runs inside the normal server, so there is nothing extra to install or start. Open `http://<your-server>:3000/api/v1` to see it.

- **Read-only.** Only `GET` (and `HEAD` / `OPTIONS`). Nothing here can change the league. The admin tools are separate and still need the admin password.
- **No key needed.** CORS is open (`Access-Control-Allow-Origin: *`), so websites and apps can call it directly from a browser.
- **No spoilers.** The API never shows more than a viewer of the broadcast knows. A game that has not aired has no score and no plays. A game on air only shows the plays that have *finished airing*, with the score as of that moment.
- **Times** are ISO-8601 UTC strings (`startsAt`) with an epoch-milliseconds twin (`startsAtMs`).
- **Seasons.** Most endpoints take `?season=N` for an archived season. Leave it out for the current one.
- **Rate limit.** 120 requests per minute per IP by default (HTTP 429 with `Retry-After` beyond that). Change it with the `IFL_API_RATE` environment variable; `0` turns it off. Opening a stream counts as one request. Behind a reverse proxy every visitor shares the proxy's IP, so raise or disable it there.
- **Errors** are `{ "error": "message" }` with a normal status code: `400` bad parameter, `404` not found, `405` wrong method, `429` too many requests.

## Endpoints

| Endpoint | What it returns |
|---|---|
| `GET /api/v1/status` | Server time, season progress, the game on air, the next game, whether the schedule is paused. **Start here.** |
| `GET /api/v1/teams` | Every team in the season with division, record and overall/offence/defence rating. |
| `GET /api/v1/teams/{id}` | One team (`MIS`, `LAI`, ...): record, full roster with injuries and season stats, stadium, full schedule. |
| `GET /api/v1/standings` | Division standings, overall standings, playoff seeds and the champion. |
| `GET /api/v1/games` | Games, soonest first. Filters below. |
| `GET /api/v1/games/live` | The game on air right now, with situation, score, win probability, box score and recent plays. `{ "live": false }` when nothing is on. |
| `GET /api/v1/games/{id}` | One game (`W1G1`, `P-SF1`, `P-SF2`, `P-F` for the IFL Bowl). Content depends on its status, see below. |
| `GET /api/v1/games/{id}/plays` | Play-by-play, oldest first. Supports polling with `?since=`. |
| `GET /api/v1/games/{id}?play=N` | The game as it stood after play N: score, situation, line score, win probability, box score, that play and the next. For replay scrubbing. |
| `GET /api/v1/games/{id}/video` | The saved replay video (MP4), if one has been saved on the server. Supports `Range` (seeking) and `?download=1`. See [Videos](#videos). |
| `GET /api/v1/videos` | Every saved video, with size, quality and a link. |
| `GET /api/v1/games/{id}/timeline` | One row per play (clock, score, win probability, scoring team, when it aired) plus quarter starts and scoring plays: everything needed to draw a scrubber. |
| `GET /api/v1/games/live/stream`, `GET /api/v1/games/{id}/stream` | Live push stream (Server-Sent Events) of plays, scores and the final. See [Live streams](#live-streams-server-sent-events). |
| `GET /api/v1/players/{id}` | One player (`MIS-QB1`): team, rating, age, injury, season stats, and `career` (every season, totals, championships). Works for retired players too. |
| `GET /api/v1/records` | The record book: longest plays, best single games and seasons, drives, streaks, careers. See [Records](#records). |
| `GET /api/v1/players/former` | Retired and former players with their whole careers. See below. |
| `GET /api/v1/leaders` | Season stat leaders. |
| `GET /api/v1/seasons` | Every season with its champion and runner-up. |
| `GET /api/v1/seasons/{n}` | One season: teams, standings, playoffs, the IFL Bowl. |

### `/games` filters

| Parameter | Meaning |
|---|---|
| `season` | Season number. Default: current. |
| `week` | A week number (`1`), or `P` for the playoffs. |
| `team` | Team id, for example `MIS`. Matches home or away. |
| `status` | `scheduled`, `live` or `final`. |
| `playoff` | `true` or `false`. |
| `limit`, `offset` | Paging. `limit` defaults to 50, maximum 200. |

### `/games/{id}` by status

| Status | You get |
|---|---|
| `scheduled` | Teams, start time, venue, who is inactive (injured), pregame home win probability. |
| `live` | Everything above plus score, quarter, clock, down and distance, possession, timeouts, line score, live win probability and the box score as it stands (add `?plays=N` on `/games/live` for the last N plays). |
| `final` | Final score, line score, full box score with team and player stats, and every scoring play. |

### `/games/{id}/plays`

`?since=N` returns plays after number `N`, `?limit=N` caps the batch. The reply includes `total` (plays aired so far) and `next`. To follow a live game, call it repeatedly with `since` set to the previous `next`:

```
GET /api/v1/games/W1G1/plays?since=0      ->  { total: 17, next: 17, plays: [...] }
GET /api/v1/games/W1G1/plays?since=17     ->  { total: 21, next: 21, plays: [4 new plays] }
```

Each play has `n`, `quarter`, `clock` (before the snap), `situation` (for example `4th & 2 at MIS 22`), `text`, `kind`, `possession`, `tags`, `banner`, `scoringTeam` and the `score` after the play.

### Live streams (Server-Sent Events)

Instead of polling, open a stream and the server pushes each play the moment it finishes airing. No library is needed in a browser:

```js
const es = new EventSource('/api/v1/games/live/stream');
es.addEventListener('play',  e => console.log(JSON.parse(e.data).text));
es.addEventListener('score', e => console.log('score', JSON.parse(e.data)));
es.addEventListener('final', e => console.log('final', JSON.parse(e.data)));
```

| Endpoint | Behaviour |
|---|---|
| `GET /api/v1/games/live/stream` | Follows whichever game is on air. Between games it sits idle, and the next game is picked up from its first play. Never closes by itself. |
| `GET /api/v1/games/{id}/stream` | Follows one game. Waits if it hasn't started, closes after `final`. A game that is already over sends `state` and `final` and closes. |

Streams always follow the current season. The same no-spoiler rule applies as everywhere else.

| Event | When | Data |
|---|---|---|
| `state` | On connect, and when a new game is picked up | The same fields as `/games/{id}` without the box score: game, situation, line score, win probability. `progress.playsAired` says which play the stream continues from. |
| `play` | Each play that finishes airing | A play, exactly as in `/plays`. |
| `score` | After a play that changed the score | `{ play, home, away, scoringTeam }` |
| `idle` | Live stream only: nothing on air | `{ now, next }` where `next` is the next scheduled game. |
| `final` | The game ended | Final score, `winner`, `overtime`, line score, number of plays. |
| `end` | The server is closing the stream | `{ reason }`, for example when a new season starts. |

**Resuming.** Every `play` has an id like `W1G1:17` (game and play number). A browser's `EventSource` reconnects by itself and sends it back as `Last-Event-ID`, so any plays missed during the drop are replayed. Other clients can pass `?since=W1G1:17`, or a bare `?since=17` on a per-game stream. A fresh connection with neither starts from right now.

**Limits.** At most 5 open streams per IP and 1000 in total, with `429` beyond that (`IFL_API_STREAMS` changes the per-IP number, `0` for no limit). The server sends a `: ping` comment every 15 seconds to keep the connection alive through proxies. It sets `X-Accel-Buffering: no` so nginx streams it without extra configuration.

### Replays: `?play=N` and `/timeline`

Every game can be scrubbed play by play, the same way the site's replay slider does it.

- `GET /api/v1/games/W5G1/timeline` returns `plays` (how many can be scrubbed), `quarters` (`{ quarter, firstPlay }`), `scoringPlays` (play numbers) and `timeline`: for each play `n`, `quarter`, `clock` (before the snap), `kind`, `banner`, `possession`, `scoringTeam`, `score` after it, the home team's `winProbability` after it, and `airedAtMs` (milliseconds after kickoff when it finished airing).
- `GET /api/v1/games/W5G1?play=104` returns the game after 104 plays: `at` (`play`, `of`, `playsAvailable`, `clamped`), `score`, `situation`, `quarters`, `winProbability`, `play` (the one just run), `next` (the one coming up) and `box`. `?play=0` is kickoff.
- A game on air can only be scrubbed up to its last aired play: `plays` grows as it airs, `total` and `at.of` stay `null`, and asking for more returns the latest play with `clamped: true`. A game that hasn't started returns an empty timeline, and `?play=` returns `409`.

### Records

`GET /api/v1/records` is the league record book. Every finished game is replayed once on the server, so each play is known exactly (who carried or caught it, how far, whether it scored).

| Parameter | |
|---|---|
| `season` | `all` (default) or a season number, to see only that season's records. Streaks and careers are all-time only and are left out when a season is chosen. |
| `group` | `plays`, `playerGame`, `teamGame`, `drives`, `playerSeason`, `teamSeason`, `streaks` or `career`. |
| `category` | One category, such as `longest_td`, `g_py`, `t_margin`, `s_ry` or `c_ptd`. The keys are in every answer. |
| `limit` | Entries per category, 1 to 50 (default 10). |

The answer has `groups`, each with `categories` (`key`, `label`, `unit`, `direction`) and ranked `entries`. Every entry has `rank`, `tied` and `value` (time values are seconds), plus whatever fits the record: the `player`, the `team` and `opponent`, the `game` (with `url`, and `playUrl` for a single play, so `?play=N` opens it), the `play` itself (quarter, clock and the play-by-play line), the stat line, or the streak dates.

- **Single play:** longest touchdown (and by type: rushing, passing, kickoff return, punt return, interception return, fumble return), longest run, pass, field goal, punt and returns.
- **Single game, players:** passing, rushing and receiving yards, completions, touchdowns, sacks, tackles, interceptions, forced fumbles, field goals.
- **Single game, teams:** points, margin of victory, biggest comeback, highest and lowest scoring game, points in a quarter, yards, first downs, sacks, takeaways, penalties, time of possession, fewest yards allowed.
- **Drives:** longest by yards, plays and time.
- **Single season:** players (yards, touchdowns, sacks, tackles, interceptions, field goals) and teams (wins, points scored, fewest points allowed, point differential; finished regular seasons only).
- **Teams over time:** longest winning and losing streaks (across seasons, playoffs included), IFL Bowl titles and appearances.
- **Career:** totals for active and retired players together, games played and championships.

Ties share a rank (`tied: true`); the first to set a mark is listed first. Records update as games finish, and the answer is cached until then.

### Videos

A replay can be turned into a full-quality MP4 (1080p/60 by default, up to 4K/60), with the broadcast graphics: scoreboard, field, down markers, touchdown and penalty cards, halftime and final cards, intro. The video is **rendered in the browser** of whoever asks for it (on the site: open a replay and choose **⬇ Video**), because the server has no video software. An **admin** can tick *Also save this video on the server*; from then on the video is available to everyone, including through the API:

- `GET /api/v1/games/W5G1/video` streams the MP4 (`Content-Type: video/mp4`, `Accept-Ranges: bytes`, so players can seek). Add `?download=1` to make a browser save it instead of playing it, and `?season=N` for an archived season. `HEAD` works too and returns the size.
- If nothing is saved for that game the reply is `404` with an explanation; a game that has not finished returns `409` (no spoilers).
- `GET /api/v1/games/{id}` has a `video` field once a video exists: `{ available, url, downloadUrl, bytes, width, height, fps, seconds, codec, savedAt }`, otherwise `null`.
- `GET /api/v1/videos` lists every saved video (`?season=N`, `?limit=`), newest season first, with the teams, score, size, quality and links, plus the total size on disk.

The `video` URL works directly in a `<video src>` tag, a Discord embed, or a download link. CORS is open and responses are cached for five minutes.

### `/players/former`

Everyone who has left the league, rebuilt from the season archives. A player is `retired` when an offseason recorded the retirement, and `former` when they are simply no longer on any roster. Today players only leave by retiring.

| Parameter | Meaning |
|---|---|
| `status` | `retired`, `former` or `all` (default). |
| `team` | Team id. Matches the last team or any team they played for. |
| `position` | `QB`, `RB`, `WR`, `TE`, `OL`, `DL`, `LB`, `CB`, `S`, `K` or `P`. |
| `season` | Only players whose last season was this one. |
| `sort` | `recent` (default), `name`, `peak` or `seasons`. |
| `limit`, `offset` | Paging. `limit` defaults to 100, maximum 2000. |

Each player has `status`, `team` (last team), `teams`, `seasons`, `firstSeason`, `lastSeason`, `retired` (`afterSeason`, `age`, `finalRating`, `yearsPro`), `peakRating`, `peakSeason`, `origin` (`original`, `expansion`, or `draft` with season, round and pick), `championships` (season numbers), `gamesPlayed`, `summary` (one readable career line) and `careerStats` (totals). The reply also has `categories` with counts by status, last season, team and position. Offensive linemen have no individual stats, so their totals are empty.

### `/leaders`

`?category=` one of `passingYards`, `passingTD`, `rushingYards`, `receivingYards`, `receptions`, `totalTD`, `sacks`, `interceptions`, `tackles`, `fieldGoals`. Leave it out for all of them. `?limit=` (default 5, maximum 50).

## Example

```
GET /api/v1/games/live
```

```json
{
  "live": true,
  "game": {
    "id": "W1G1", "season": 1, "week": 1, "stage": "reg", "status": "live",
    "startsAt": "2026-11-19T00:00:00.000Z",
    "home": { "id": "KYL", "abbr": "KYL", "name": "Kyleton Polar Bears", "score": 0 },
    "away": { "id": "BRV", "abbr": "BRV", "name": "Bradyville Beavers", "score": 3 }
  },
  "situation": { "quarter": 1, "clock": "7:18", "down": 1, "toGo": 10, "possession": "KYL" },
  "winProbability": { "home": 0.801, "basis": "live" },
  "recentPlays": [ { "n": 17, "text": "G. McCrae up the middle to BRV 35 for 10 yards", "score": { "home": 0, "away": 3 } } ]
}
```

(Trimmed. Real responses also carry team colours and logos, inactive players, the line score and the box score.)

## Stat abbreviations

Player and team stat lines use short keys:

| Key | Meaning | Key | Meaning |
|---|---|---|---|
| `pa` / `pc` / `py` | pass attempts / completions / yards | `ptd` / `pint` | passing TD / interceptions thrown |
| `ra` / `ry` / `rlng` / `rtd` | rushes / yards / longest / TD | `tgt` | targets |
| `rec` / `recy` / `reclng` / `rectd` | catches / yards / longest / TD | `fum` | fumbles |
| `tk` | tackles | `sacks` | sacks made |
| `ints` / `intyds` / `deftd` | interceptions / return yards / defensive TD | `pd` / `ff` / `fr` | pass deflections / forced / recovered fumbles |
| `kr` / `kry` / `pr` / `pry` | kick and punt returns and their yards | `fga` / `fgm` / `fglng` | field goals attempted / made / longest |
| `xpa` / `xpm` | extra points attempted / made | `pn` / `pny` | punts / punt yards |

Team stat lines (`box.home.stats`, `box.away.stats`): `fd` first downs, `plays`, `yds` total yards, `py` passing yards, `ry` rushing yards, `pen` / `peny` penalties and yards, `to` turnovers, `top` time of possession in seconds, `d3a` / `d3c` third-down attempts / conversions, `d4a` / `d4c` fourth down, `sk` / `sky` sacks taken and yards lost.

## Notes for developers

- The API code is in `api.js`; `server.js` only mounts it at `/api/v1`. It never writes to the league data.
- Games are deterministic from their seed, so box scores and play-by-play are rebuilt on demand and the last 24 are kept in memory. A cold request for one game costs a few milliseconds.
- All open streams share one 500 ms timer, which only runs while someone is connected.
- `/api/state`, `/api/history` and `/api/admin/*` are what the website itself uses. They are not stable. Build on `/api/v1`.

## Conference fields from Season 5

The teams and standings endpoints include `conference` on each division.
Division IDs use names such as `OFC-West` and `RFC-West`. Team references
include a boolean `placeholder`. Playoff seeds run from 1 to 4 independently
within each conference. Use the seed's `conference` together with its number.

Game summaries expose `round` and `conference`. The Bowl has a null conference.
The broadcast timing field `stage` keeps the value `semi` for all pre-Bowl
playoff games. Use `round` to distinguish a semifinal from a conference title game.


### Game simulation versions

Game summaries include `simVersion`. All new games use version 1. Versions 2 and 3 remain supported for replays of previously started games. Value `1` identifies the original simulation, `2` identifies the original Gamecast 2.0 release and `3` identifies the balanced release. This is separate from the server-wide `engineVersion`. The per-game value governs replay, including for fixtures already underway at the time of an upgrade.
