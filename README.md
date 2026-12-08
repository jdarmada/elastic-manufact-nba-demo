# NBA Player Compare — Elastic × Manufact (mcp-use)

Compare any two NBA players from an AI assistant. Stats and news live in **Elasticsearch Serverless**; custom tools run aggregations and hybrid search; the tools are exposed as an **MCP server built with mcp-use and hosted on Manufact Cloud**, so event attendees can plug it into Claude, ChatGPT, Cursor, VS Code, etc.

```
balldontlie API ─┐                                    ┌─ compare_players (+ React card)
                 ├─ ingest/ (Python) ─► Elasticsearch ─┤  game_splits · milestone_games · head_to_head
NBA RSS feeds ───┘   semantic_text        Serverless   │  player_seasons · league_leaders · find_player
                                                        ├─ search_nba_news · compare_player_news (hybrid RRF)
                                                        ├─ predict_next_game (+ card) · upcoming_schedule · player_vs_team
ESPN fantasy (ownership) ─► ingest/ ─► Elasticsearch ─────└─ could_pop · fantasy_trending  +  public website at /
                                                               ▲
                                    mcp-server/ (mcp-use, TypeScript) ── deployed on Manufact ── attendees
```

## What's in Elasticsearch

| Index | Source | Docs | Used for |
|---|---|---|---|
| `nba-players` | balldontlie `/players` | ~7.5k | fuzzy name resolution (`search_as_you_type`, fuzzy + prefix) |
| `nba-season-stats` | balldontlie `/season_averages/general` base + advanced, 1996-97 → now, regular + playoffs | ~20k | career aggregations (`sum`, `weighted_avg`, `top_hits`), leaderboards |
| `nba-game-stats` | balldontlie `/stats` box scores, last 10 seasons | ~280k | splits (terms / runtime-field month), milestones (`filter` aggs), head-to-head (`terms` on `game_id` with `min_doc_count: 2`) |
| `nba-schedule` | balldontlie `/games`, current season | ~1.2k | next game per team, opponent, home/away, rest days |
| `nba-injuries` | balldontlie `/player_injuries` | current report | flags players listed Out / Day-To-Day in projections |
| `nba-projected-lineups` | balldontlie `/projected_lineups` (expected / confirmed starters) | yesterday → +2 days | who starts tonight; regular starters missing from a lineup count as absences |
| `nba-fantasy-ownership` | ESPN public fantasy API (`kona_player_info`), matched to balldontlie ids by name + team | ~1.1k | % rostered / started / 7-day change, ESPN injury status |
| `nba-articles` | ESPN, CBS, Yahoo, RealGM, Sporting News, SB Nation + 19 team blogs (RSS + full text) | grows on each run | hybrid search: BM25 `multi_match` + `semantic` on a `semantic_text` field, fused with an `rrf` retriever; semantic highlighting |

Articles are tagged at ingest with `players_mentioned` / `teams_mentioned` so searches can be filtered to a player and coverage can be aggregated. `semantic_text` uses the project's default inference endpoint (currently `.jina-embeddings-v5-text-small` via EIS); set `SEMANTIC_INFERENCE_ID` to pin another (e.g. `.elser-2-elastic`).

Career numbers are computed correctly from per-season data: per-game averages × games are stored as `*_total`, and the tools compute `sum(total) / sum(gp)` and shooting % from makes/attempts rather than averaging averages.

## Setup

```bash
cp .env.example .env   # ES_URL, ES_API_KEY (ingest key), BALLDONTLIE_API_KEY (GOAT tier)
cd ingest && uv sync
uv run nba-ingest setup                 # create indices (--recreate to rebuild)
uv run nba-ingest players               # ~20s
uv run nba-ingest season-stats          # ~5 min
uv run nba-ingest game-stats            # last 10 seasons, ~60-90 min; backfills season teams at the end
uv run nba-ingest articles              # re-run any time; only new URLs are fetched + embedded
```

Keep it current during the season with `uv run nba-ingest daily` (rosters, schedule, injuries, current-season averages, new box scores, articles).

Other commands: `nba-ingest schedule`, `nba-ingest injuries`, `nba-ingest probe` (print a raw balldontlie row), `nba-ingest backfill-teams`, `nba-ingest all`.

### Read-only key for the public MCP server

The MCP server is public, so give it a key that can only read `nba-*`. An API key can't mint a privileged child key, so create it in Kibana (**Stack Management → API keys → Create**, enable *Control security privileges*):

```json
{ "nba_readonly": { "indices": [ { "names": ["nba-*"], "privileges": ["read", "view_index_metadata"] } ] } }
```

## Elastic Agent Builder (ES|QL tools + built-in MCP endpoint)

The same data is also exposed natively through **Agent Builder** in Kibana, defined as code in `ingest/nba_ingest/agent_builder.py`:

```bash
cd ingest && uv run nba-ingest agent-builder   # create/update tools + agent (idempotent)
```

| Tool | Type | What it does |
|---|---|---|
| `nba.season_scoring_leaders` | ES\|QL | Top-10 scorers for a season |
| `nba.player_career_averages` | ES\|QL | Career per-game numbers via `STATS … BY` over season totals |
| `nba.player_vs_team` | ES\|QL | Season-by-season splits vs one opponent |
| `nba.big_scoring_games` | ES\|QL | Most N-point games since a season |
| `nba.team_defense_rankings` | ES\|QL | Points allowed per game, `COUNT_DISTINCT(game_id)` |
| `nba.team_upcoming_games` | ES\|QL | Next 5 games from `nba-schedule` |
| `nba.team_injury_report` | ES\|QL | Current injuries from `nba-injuries` |
| `nba.news_search` | index search | Semantic search over `nba-articles` |

An **NBA Analyst** agent uses all eight. Chat with it in Kibana under **Agent Builder**, or connect any MCP client to Agent Builder's built-in endpoint `https://<project>.kb.<region>.elastic.cloud/api/agent_builder/mcp` (header `Authorization: ApiKey <key>`). The tools appear there as `nba_season_scoring_leaders`, and so on.

### Agent Builder tools on the public endpoint

The mcp-use server proxies Agent Builder's MCP endpoint with `server.proxy()` (`mcp-server/src/agentBuilder.ts`), so a curated set of Agent Builder tools is served publicly through Manufact as `elastic_nba_team_defense_rankings`, `elastic_nba_big_scoring_games`, `elastic_nba_team_injury_report` and `elastic_nba_team_upcoming_games`. Edit those tools in Kibana and the public endpoint picks up the change; no redeploy is needed.

The upstream connection is wrapped in an allow-list: Agent Builder's built-in platform tools (connectors, workflows, …) are never listed or callable, and resources and prompts aren't forwarded. Configure it with these server env vars:

```
AGENT_BUILDER_MCP_URL=https://<project>.kb.<region>.elastic.cloud/api/agent_builder/mcp
AGENT_BUILDER_API_KEY=<key with read on nba-* + Kibana feature_agentBuilder.read>
AGENT_BUILDER_TOOLS=nba_team_defense_rankings,nba_big_scoring_games,...   # optional override
```

If they're unset, or Kibana is unreachable at startup, the proxy is skipped and the native tools keep working.

In the mcp-use server, `league_leaders` and `player_vs_team` also run on ES|QL (`esql()` helper in `mcp-server/src/es.ts`). The other tools use Query DSL aggregations and retrievers.

## Run the MCP server locally

```bash
cd mcp-server
printf 'ES_URL=...\nES_API_KEY=<read-only key>\n' > .env
npm install
npm run dev          # MCP: http://localhost:3000/mcp   Inspector: http://localhost:3000/mcp/inspector
```

## Deploy to Manufact Cloud

```bash
cd mcp-server
npx mcp-use login --api-key "$MCP_USE_API_KEY" --org <your-org>
npx mcp-use deploy --name nba-player-compare \
  --env ES_URL=https://<project>.es.<region>.elastic.cloud:443 \
  --env ES_API_KEY=<read-only key>
```

Deploys from the GitHub repo set as `origin` (install the Manufact GitHub App on it; use `--root-dir mcp-server` if the repo root is this folder) or pass `--no-github` to upload directly. Copy the public MCP URL from the Manufact dashboard.

## For attendees: connect & try it

**MCP URL:** `https://fast-steel-cod8z.run.mcp-use.com/mcp`

**Claude (web/desktop):** Settings → Connectors → Add custom connector → paste the MCP URL.
**ChatGPT:** Settings → Apps & Connectors → Advanced → Developer mode → Create → paste the MCP URL.
**Cursor / VS Code / Claude Code:**

```json
{ "mcpServers": { "nba-compare": { "url": "https://fast-steel-cod8z.run.mcp-use.com/mcp" } } }
```

Prompts to try:

- *Compare Steph Curry and Damian Lillard.* (renders the comparison card)
- *Who has more 40-point games, Harden or Westbrook? Show their best ones.*
- *LeBron vs Steph head-to-head — who won more of their matchups?*
- *Compare Jokic and Embiid in the playoffs since 2020.*
- *How does Luka play at home vs on the road? Compare to SGA.*
- *What's the latest injury news on Joel Embiid?*
- *Which players are getting more media buzz right now, Wembanyama or Cooper Flagg? Any trade rumors?*
- *Who will score more in their next game, LeBron or Steph?* (renders the projection card)
- *Who'll have more rebounds next game, Jokic or Wemby?*
- *What does Jokic's upcoming schedule look like? Any soft matchups?*
- *How does Steph play against Memphis?*
- *Who could pop tonight that's rostered in under 30% of ESPN leagues?*
- *Any streaming centers for Thursday's slate?*
- *Who's being added the most on ESPN this week, and are they worth it?*
- Use the **scouting_report** prompt for a full multi-tool breakdown.

## Next-game projections

`predict_next_game` is a transparent heuristic, not a trained model:

- **Base:** 45% last-10 average + 55% season average (early in the season the small current sample is shrunk toward last season), blended with up to 20% history vs the opponent (last 4 seasons).
- **Opponent:** × half of the opponent's stat-allowed-per-game vs league average (current + previous regular season, via a `terms` + `cardinality` aggregation over box scores).
- **Venue & rest:** × half the player's home/away split; × 0.97 on a back-to-back.
- **Range & odds:** ±1 standard deviation of the last 30 games; P(A > B) from a normal approximation.
- **Injuries:** players listed Out are flagged and excluded from the head-to-head probability.

## Fantasy website & "could pop"

The same Manufact deployment serves a public website at `/` (Hono routes on the mcp-use server) next to the MCP endpoint at `/mcp`:

- **Could pop:** breakout candidates for a slate, with a dual slider to filter by ESPN % rostered, position chips and sort.
- **Trending:** biggest 7-day ESPN roster-% moves, with season and last-5 fantasy points.
- **Next game:** projections for two players (`predict_next_game` logic) with a win-probability bar.
- **Use with AI:** the MCP URL and connect instructions.

JSON endpoints (read-only key, cached in memory, 60 requests/min per IP): `/api/slates`, `/api/could-pop?date=`, `/api/trending?direction=&min_owned=&max_owned=&position=`, `/api/players?q=`, `/api/predict?a=&b=&stat=`.

How `could_pop` scores a player (all from Elasticsearch aggregations over this season's box scores, fantasy points as a painless runtime field with ESPN default points scoring):

1. **Absences** on the slate's teams: balldontlie injury report (Out / Suspension = out, Day-To-Day / Questionable = 0.4 weight), ESPN injury status, and regular starters (28+ min) missing from a published projected lineup. Only rotation players (18+ min) count.
2. **With/without split:** for each absence, a `filters` aggregation splits every teammate's games into with/without the absent player; gain = (without avg − season avg) × n/(n+3) × absence weight. Overlapping absences: full credit for the biggest, half for the rest.
3. **No history yet:** the absent player's minutes go to same-position rotation players (projected starters first) at their fantasy points per minute.
4. **Projected starters** who usually play under 22 minutes get a promotion bump.
5. **Matchup:** × half of the opponent's fantasy-points-allowed vs league; up to 20% weight on the player's average vs that opponent (last 3 seasons).

ESPN data comes from an unofficial public endpoint (no key); it can change without notice. Ownership is refreshed hourly on game days.

## Keep data fresh

`.github/workflows/refresh-articles.yml` runs `nba-ingest articles` every 2 hours, `nba-ingest live` (schedule, injuries, projected lineups, ESPN ownership) hourly from 15:00 to 05:00 UTC, and `nba-ingest daily --no-articles` every morning (add `ES_URL`, `ES_API_KEY` and `BALLDONTLIE_API_KEY` repo secrets). Or run them from cron on any machine.

## Notes & limits

- balldontlie season averages start in 1996-97, so pre-1996 careers (Jordan, Magic, Bird) are partial. Box scores cover the last 10 seasons.
- Season teams come from box scores (team with most games), so seasons before the box-score window show no team.
- Articles are indexed for search; tools return title, summary, URL and short highlights, not full article text.
