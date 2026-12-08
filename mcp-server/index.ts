import { MCPServer } from "mcp-use";
import { z } from "zod";

import { findPlayers, resolvePlayer } from "./src/es.js";
import {
  compareCareers,
  gameSplits,
  headToHead,
  leagueLeaders,
  milestones,
  newsComparison,
  playerSeasons,
  searchArticles,
} from "./src/queries.js";
import {
  currentTeam,
  defenseTable,
  gamesVsTeam,
  playerVsTeam,
  probabilityAOverB,
  projectNextGame,
  upcomingGames,
} from "./src/predict.js";
import { mountAgentBuilderTools } from "./src/agentBuilder.js";
import { couldPop, trending } from "./src/fantasy.js";
import { mountWebsite } from "./src/web.js";

const server = new MCPServer({
  name: "nba-player-compare",
  title: "NBA Player Compare (Elastic × Manufact)",
  version: "1.0.0",
  description:
    "Compare NBA players with stats and news stored in Elasticsearch: career aggregations, game splits, head-to-head matchups and hybrid search over recent articles.",
  instructions: [
    "Use these tools to compare NBA players with data stored in Elasticsearch.",
    "Start with compare_players for a side-by-side view, then drill in with game_splits, milestone_games, head_to_head, player_seasons and league_leaders.",
    "Use compare_player_news or search_nba_news for recent storylines (injuries, trades, form); cite article titles and URLs.",
    "Season averages cover 1996-97 onward; box scores cover the most recent seasons loaded.",
    "Seasons are identified by start year (2024 = the 2024-25 season).",
    "For 'who will score more next game' questions use predict_next_game; present projections as estimates, not guarantees or betting advice.",
    "For fantasy basketball (waiver pickups, streamers, sleepers, who could break out tonight) use could_pop, which ranks players whose role grows because a teammate is out or they are projected to start, and fantasy_trending for ESPN roster-percentage movers. Fantasy points use ESPN default points scoring.",
  ].join(" "),
  websiteUrl: "https://www.elastic.co",
  icons: [{ src: "icon.svg", mimeType: "image/svg+xml", sizes: ["512x512"] }],
});

const readOnly = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };

const json = (data: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(data) }] });
const fail = (err: unknown) => ({
  isError: true as const,
  content: [{ type: "text" as const, text: err instanceof Error ? err.message : String(err) }],
});

const playerArg = (which: string) => z.string().min(2).describe(`${which} player's name (fuzzy, e.g. "Steph Curry") or balldontlie player id`);
const seasonType = z.enum(["regular", "playoffs"]).default("regular").describe("Regular season or playoffs");
const fromSeason = z.number().int().min(1946).optional().describe("First season start year to include, e.g. 2015 for 2015-16");
const toSeason = z.number().int().min(1946).optional().describe("Last season start year to include");

// ---------------------------------------------------------------- find_player

export const findPlayer = server.tool(
  {
    name: "find_player",
    title: "Find player",
    description: "Fuzzy-search NBA players by name. Use to disambiguate names before comparing.",
    inputSchema: z.object({
      name: z.string().min(2).describe("Full or partial player name; typos are tolerated"),
      limit: z.number().int().min(1).max(10).default(5),
    }),
    annotations: readOnly,
  },
  async ({ name, limit }) => {
    try {
      return json(await findPlayers(name, limit));
    } catch (err) {
      return fail(err);
    }
  },
);

// ------------------------------------------------------------- compare_players

const careerLine = z
  .object({
    gp: z.number(),
    seasons: z.number(),
    span: z.string().nullable(),
    mpg: z.number().nullable(),
    ppg: z.number().nullable(),
    rpg: z.number().nullable(),
    apg: z.number().nullable(),
    spg: z.number().nullable(),
    bpg: z.number().nullable(),
    tpg: z.number().nullable(),
    fg_pct: z.number().nullable(),
    fg3_pct: z.number().nullable(),
    ft_pct: z.number().nullable(),
    ts_pct: z.number().nullable(),
    usg_pct: z.number().nullable(),
    net_rating: z.number().nullable(),
    off_rating: z.number().nullable(),
    def_rating: z.number().nullable(),
    pie: z.number().nullable(),
    total_pts: z.number().nullable(),
    total_reb: z.number().nullable(),
    total_ast: z.number().nullable(),
    best_season: z
      .object({
        season_label: z.string(),
        team: z.string().nullable(),
        ppg: z.number().nullable(),
        rpg: z.number().nullable(),
        apg: z.number().nullable(),
      })
      .nullable(),
  })
  .nullable();

const comparisonSide = z.object({
  profile: z.object({
    player_id: z.number(),
    full_name: z.string(),
    position: z.string().nullish(),
    height: z.string().nullish(),
    team_abbreviation: z.string().nullish(),
    team_name: z.string().nullish(),
    draft_year: z.number().nullish(),
    draft_number: z.number().nullish(),
    is_active: z.boolean().nullish(),
  }).passthrough(),
  career: careerLine,
  series: z.array(
    z.object({
      season: z.number(),
      season_label: z.string(),
      team: z.string().nullable(),
      gp: z.number().nullable(),
      pts: z.number().nullable(),
      reb: z.number().nullable(),
      ast: z.number().nullable(),
      ts_pct: z.number().nullable(),
    }),
  ),
});

export const comparePlayers = server.tool(
  {
    name: "compare_players",
    title: "Compare two players",
    description:
      "Side-by-side comparison of two NBA players using Elasticsearch aggregations over season averages: per-game averages, shooting splits, true shooting, advanced metrics, best season, and a season-by-season scoring trend. Renders an interactive comparison card.",
    inputSchema: z.object({
      player_a: playerArg("First"),
      player_b: playerArg("Second"),
      season_type: seasonType,
      from_season: fromSeason,
      to_season: toSeason,
    }),
    outputSchema: z.object({
      season_type: z.string(),
      window: z.string(),
      a: comparisonSide,
      b: comparisonSide,
      edges: z.record(z.string(), z.enum(["a", "b", "tie"])).describe("Which player leads each category"),
    }),
    view: {
      name: "player-comparison",
      description: "Head-to-head stat comparison card",
      prefersBorder: false,
      csp: { resourceDomains: ["https://fonts.googleapis.com", "https://fonts.gstatic.com"] },
    },
    annotations: readOnly,
  },
  async ({ player_a, player_b, season_type, from_season, to_season }) => {
    try {
      const [a, b] = await Promise.all([resolvePlayer(player_a), resolvePlayer(player_b)]);
      const result = await compareCareers(a, b, season_type, from_season, to_season);
      const window =
        from_season || to_season ? `${from_season ?? "start"}–${to_season ?? "latest"}` : "career (1996-97+ data)";
      const data = { season_type, window, ...result };

      const line = (n: string, c: typeof result.a.career) =>
        c
          ? `${n}: ${c.ppg} pts / ${c.rpg} reb / ${c.apg} ast, TS% ${c.ts_pct}, ${c.gp} games (${c.span})`
          : `${n}: no ${season_type} season data in this window`;
      const summary = [
        `${a.full_name} vs ${b.full_name} — ${season_type}, ${window}`,
        line(a.full_name, result.a.career),
        line(b.full_name, result.b.career),
      ].join("\n");

      return {
        content: [{ type: "text", text: `${summary}\n\n${JSON.stringify(data)}` }],
        structuredContent: data,
      };
    } catch (err) {
      return fail(err);
    }
  },
);

// ------------------------------------------------------------- player_seasons

export const playerSeasonsTool = server.tool(
  {
    name: "player_seasons",
    title: "Season-by-season stats",
    description: "Season-by-season per-game and advanced stats for one player (1996-97 onward).",
    inputSchema: z.object({ player: playerArg("The"), season_type: seasonType }),
    annotations: readOnly,
  },
  async ({ player, season_type }) => {
    try {
      const p = await resolvePlayer(player);
      return json({ player: p.full_name, season_type, seasons: await playerSeasons(p, season_type) });
    } catch (err) {
      return fail(err);
    }
  },
);

// ---------------------------------------------------------------- game_splits

export const gameSplitsTool = server.tool(
  {
    name: "game_splits",
    title: "Compare game splits",
    description:
      "Aggregate box scores for one or two players, split by home/away, win/loss result, opponent, calendar month, or season. Returns per-game averages, shooting %, and team record per split.",
    inputSchema: z.object({
      player_a: playerArg("First"),
      player_b: playerArg("Second").optional(),
      split_by: z.enum(["home_away", "result", "opponent", "month", "season"]).default("home_away"),
      season_type: z.enum(["regular", "playoffs"]).optional().describe("Omit to include both"),
      from_season: fromSeason,
      to_season: toSeason,
      opponent: z.string().length(3).optional().describe("Only games vs this team abbreviation, e.g. BOS"),
    }),
    annotations: readOnly,
  },
  async ({ player_a, player_b, split_by, season_type, from_season, to_season, opponent }) => {
    try {
      const players = await Promise.all([player_a, player_b].filter(Boolean).map((p) => resolvePlayer(p!)));
      return json({
        split_by,
        results: await gameSplits(players, split_by, { seasonType: season_type, from: from_season, to: to_season, opponent }),
      });
    } catch (err) {
      return fail(err);
    }
  },
);

// ------------------------------------------------------------ milestone_games

export const milestoneGames = server.tool(
  {
    name: "milestone_games",
    title: "Milestone games",
    description:
      "Count games where players hit a threshold (e.g. 40+ points, 15+ assists, 8+ threes) plus triple-doubles and double-doubles, with their top games. Great for 'who has more 50-point games' questions.",
    inputSchema: z.object({
      player_a: playerArg("First"),
      player_b: playerArg("Second").optional(),
      stat: z.enum(["pts", "reb", "ast", "stl", "blk", "fg3m", "game_score", "plus_minus"]).default("pts"),
      threshold: z.number().default(40).describe("Minimum value of the stat, inclusive"),
      season_type: z.enum(["regular", "playoffs"]).optional().describe("Omit to include both"),
      from_season: fromSeason,
      to_season: toSeason,
    }),
    annotations: readOnly,
  },
  async ({ player_a, player_b, stat, threshold, season_type, from_season, to_season }) => {
    try {
      const players = await Promise.all([player_a, player_b].filter(Boolean).map((p) => resolvePlayer(p!)));
      return json({
        stat,
        threshold,
        results: await milestones(players, stat, threshold, { seasonType: season_type, from: from_season, to: to_season }),
      });
    } catch (err) {
      return fail(err);
    }
  },
);

// ---------------------------------------------------------------- head_to_head

export const headToHeadTool = server.tool(
  {
    name: "head_to_head",
    title: "Head-to-head matchups",
    description:
      "Find every game where the two players faced each other (on opposing teams) and compare their production and win record in those matchups.",
    inputSchema: z.object({
      player_a: playerArg("First"),
      player_b: playerArg("Second"),
      season_type: z.enum(["regular", "playoffs"]).optional().describe("Omit to include both"),
      recent: z.number().int().min(1).max(25).default(10).describe("How many recent meetings to list"),
    }),
    annotations: readOnly,
  },
  async ({ player_a, player_b, season_type, recent }) => {
    try {
      const [a, b] = await Promise.all([resolvePlayer(player_a), resolvePlayer(player_b)]);
      return json(await headToHead(a, b, season_type, recent));
    } catch (err) {
      return fail(err);
    }
  },
);

// -------------------------------------------------------------- league_leaders

export const leagueLeadersTool = server.tool(
  {
    name: "league_leaders",
    title: "League leaders",
    description: "Top players in a season for a stat (per-game or advanced), to put a comparison in league context.",
    inputSchema: z.object({
      stat: z
        .enum(["pts", "reb", "ast", "stl", "blk", "tov", "min", "fg3m", "fg_pct", "fg3_pct", "ft_pct", "ts_pct", "efg_pct", "usg_pct", "net_rating", "off_rating", "def_rating", "pie", "plus_minus", "dd2", "td3"])
        .default("pts"),
      season: z.number().int().min(1996).describe("Season start year, e.g. 2024 for 2024-25"),
      season_type: seasonType,
      min_games: z.number().int().min(0).default(40),
      min_minutes: z.number().min(0).default(20).describe("Minimum minutes per game"),
      limit: z.number().int().min(1).max(25).default(10),
    }),
    annotations: readOnly,
  },
  async ({ stat, season, season_type, min_games, min_minutes, limit }) => {
    try {
      const games = season_type === "playoffs" ? Math.min(min_games, 4) : min_games;
      return json(await leagueLeaders(stat, season, season_type, games, min_minutes, limit));
    } catch (err) {
      return fail(err);
    }
  },
);

// ------------------------------------------------------------- search_nba_news

export const searchNews = server.tool(
  {
    name: "search_nba_news",
    title: "Search NBA news",
    description:
      "Hybrid search (BM25 keyword + semantic_text vector search, fused with RRF) over recent NBA articles. Optionally filter to articles mentioning given players or a team.",
    inputSchema: z.object({
      query: z.string().min(2).describe("Natural-language question or keywords, e.g. 'injury update', 'trade rumors'"),
      players: z.array(z.string()).max(4).optional().describe("Only articles mentioning any of these players"),
      team: z.string().length(3).optional().describe("Only articles mentioning this team abbreviation, e.g. LAL"),
      days: z.number().int().min(1).max(365).optional().describe("Only articles from the last N days"),
      limit: z.number().int().min(1).max(15).default(6),
    }),
    annotations: readOnly,
  },
  async ({ query, players, team, days, limit }) => {
    try {
      const names = players?.length ? (await Promise.all(players.map(resolvePlayer))).map((p) => p.full_name) : undefined;
      return json({ query, players: names, results: await searchArticles({ query, players: names, team, days, size: limit }) });
    } catch (err) {
      return fail(err);
    }
  },
);

// --------------------------------------------------------- compare_player_news

export const comparePlayerNews = server.tool(
  {
    name: "compare_player_news",
    title: "Compare player news",
    description:
      "Compare recent media coverage of two players: article counts by source, the most relevant articles for each (hybrid search), and articles mentioning both. Pass a topic like 'defense', 'injury', 'MVP case' to focus the search.",
    inputSchema: z.object({
      player_a: playerArg("First"),
      player_b: playerArg("Second"),
      topic: z.string().optional().describe("Optional focus, e.g. 'playoff performance' or 'contract'"),
      days: z.number().int().min(1).max(365).optional(),
      limit: z.number().int().min(1).max(10).default(4),
    }),
    annotations: readOnly,
  },
  async ({ player_a, player_b, topic, days, limit }) => {
    try {
      const [a, b] = await Promise.all([resolvePlayer(player_a), resolvePlayer(player_b)]);
      return json(await newsComparison(a, b, topic, days, limit));
    } catch (err) {
      return fail(err);
    }
  },
);

// ------------------------------------------------------------- predictions

const projStat = z
  .enum(["pts", "reb", "ast", "fg3m", "stl", "blk", "pra"])
  .default("pts")
  .describe("Stat to project: pts, reb, ast, fg3m (threes), stl, blk, or pra (points+rebounds+assists)");

const projection = z.object({
  player: z.string(),
  team: z.string().nullable(),
  stat: z.string(),
  next_game: z
    .object({
      game_id: z.number(),
      date: z.string(),
      datetime: z.string().nullable(),
      home: z.boolean(),
      opponent: z.string(),
      opponent_name: z.string().nullable(),
      postseason: z.boolean(),
      days_rest: z.number().nullable(),
    })
    .nullable(),
  injury: z.object({ status: z.string(), return_date: z.string().nullable(), note: z.string() }).nullable(),
  likely_out: z.boolean(),
  projection: z.number().nullable(),
  range: z.tuple([z.number(), z.number()]).nullable(),
  components: z.object({
    last_10_avg: z.number().nullable(),
    season_avg: z.number().nullable(),
    season_games: z.number(),
    vs_opponent_avg: z.number().nullable(),
    vs_opponent_games: z.number(),
    opponent_defense_rank: z.number().nullable(),
    opponent_allowed_factor: z.number().nullable(),
    venue_avg: z.number().nullable(),
    back_to_back: z.boolean(),
  }),
  recent_games: z.array(z.object({ date: z.string(), opponent: z.string(), value: z.number() })),
  note: z.string().optional(),
});

export const predictNextGame = server.tool(
  {
    name: "predict_next_game",
    title: "Predict next game",
    description:
      "Project a stat (points by default) for one or two players' NEXT scheduled game and estimate who will produce more. Uses the upcoming schedule, last-10 form, season average, history vs that opponent, the opponent's defense (stat allowed per game), home/away and rest, plus the injury report. Answers questions like 'who will score more in their next game, LeBron or Steph?'. Renders a projection card. Statistical estimate for fun, not betting advice.",
    inputSchema: z.object({
      player_a: playerArg("First"),
      player_b: playerArg("Second").optional(),
      stat: projStat,
    }),
    outputSchema: z.object({
      stat: z.string(),
      a: projection,
      b: projection.nullable(),
      probability_a_higher: z.number().nullable().describe("Estimated probability player A out-produces player B"),
      method: z.string(),
    }),
    view: {
      name: "next-game-prediction",
      description: "Next-game projection card",
      prefersBorder: false,
      csp: { resourceDomains: ["https://fonts.googleapis.com", "https://fonts.gstatic.com"] },
    },
    annotations: readOnly,
  },
  async ({ player_a, player_b, stat }) => {
    try {
      const players = await Promise.all([player_a, player_b].filter(Boolean).map((p) => resolvePlayer(p!)));
      const [a, b] = await Promise.all(players.map((p) => projectNextGame(p, stat)));
      const prob = b && !a.likely_out && !b.likely_out ? probabilityAOverB(a, b) : null;
      const data = {
        stat,
        a,
        b: b ?? null,
        probability_a_higher: prob,
        method:
          "projection = (45% last-10 avg + 55% season avg, early-season shrunk toward last season) blended with up to 20% history vs opponent, × half the opponent's allowed-vs-league factor, × half the home/away split, × 0.97 on a back-to-back. Range ≈ ±1 standard deviation of recent games.",
      };
      const line = (x: typeof a) => {
        if (!x.next_game) return `${x.player}: ${x.note ?? "no upcoming game"}`;
        const game = `${x.next_game.home ? "vs" : "@"} ${x.next_game.opponent} on ${x.next_game.date}`;
        if (x.likely_out) return `${x.player}: listed ${x.injury?.status} for next game ${game} (projection if they play: ${x.projection ?? "n/a"} ${stat})`;
        return `${x.player}: ${x.projection ?? "n/a"} ${stat} projected ${game}${x.injury ? ` (injury report: ${x.injury.status})` : ""}`;
      };
      const summary = [line(a), b ? line(b) : null, prob != null ? `P(${a.player} higher) ≈ ${Math.round(prob * 100)}%` : null]
        .filter(Boolean)
        .join("\n");
      return { content: [{ type: "text", text: `${summary}\n\n${JSON.stringify(data)}` }], structuredContent: data };
    } catch (err) {
      return fail(err);
    }
  },
);

export const upcomingScheduleTool = server.tool(
  {
    name: "upcoming_schedule",
    title: "Upcoming schedule",
    description:
      "A player's next N games with opponent, home/away, the player's historical averages vs each opponent, and each opponent's defensive rank for points (1 = allows the fewest). Useful for 'what's a good upcoming matchup' questions.",
    inputSchema: z.object({
      player: playerArg("The"),
      games: z.number().int().min(1).max(15).default(5),
    }),
    annotations: readOnly,
  },
  async ({ player, games }) => {
    try {
      const p = await resolvePlayer(player);
      const team = await currentTeam(p);
      if (!team) return fail(`Could not determine ${p.full_name}'s current team.`);
      const [schedule, defense] = await Promise.all([upcomingGames(team, games), defenseTable()]);
      const rows = await Promise.all(
        schedule.map(async (g) => {
          const hist = await gamesVsTeam(p, g.opponent, 4, 20);
          const avg = (f: string) => (hist.length ? Math.round((hist.reduce((a, x) => a + x[f], 0) / hist.length) * 10) / 10 : null);
          const d = defense.get(g.opponent);
          return {
            ...g,
            vs_opponent_last_4_seasons: { games: hist.length, pts: avg("pts"), reb: avg("reb"), ast: avg("ast") },
            opponent_pts_defense_rank: d?.rank.pts ?? null,
            opponent_pts_allowed_per_game: d?.allowed_per_game.pts ?? null,
          };
        }),
      );
      return json({ player: p.full_name, team, upcoming: rows });
    } catch (err) {
      return fail(err);
    }
  },
);

export const playerVsTeamTool = server.tool(
  {
    name: "player_vs_team",
    title: "Player vs team",
    description: "A player's averages, record, best game and game log against a specific team (box-score window, default last 5 seasons).",
    inputSchema: z.object({
      player: playerArg("The"),
      team: z.string().length(3).describe("Opponent team abbreviation, e.g. BOS, LAL, GSW"),
      seasons_back: z.number().int().min(1).max(10).default(5),
      log_games: z.number().int().min(0).max(25).default(5).describe("How many recent games to list"),
    }),
    annotations: readOnly,
  },
  async ({ player, team, seasons_back, log_games }) => {
    try {
      const p = await resolvePlayer(player);
      return json(await playerVsTeam(p, team, seasons_back, log_games));
    } catch (err) {
      return fail(err);
    }
  },
);

// ---------------------------------------------------------------- fantasy

const ownedArg = (which: string) => z.number().min(0).max(100).optional().describe(`${which} ESPN % rostered`);

export const couldPopTool = server.tool(
  {
    name: "could_pop",
    title: "Could pop (fantasy)",
    description:
      "Fantasy basketball breakout candidates for a slate: players whose role should grow because a teammate is out or questionable (injury report, ESPN status, or missing from a projected lineup) or because they are projected to start. Each pick is scored from this season's box scores in Elasticsearch: how the player produced in games without the absent teammate (shrunk for small samples), minutes redistributed by position when there is no history, the opponent's fantasy points allowed, and the player's history vs that opponent. Filter by ESPN % rostered to find waiver-wire options. Fantasy points use ESPN default points scoring.",
    inputSchema: z.object({
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("Slate date YYYY-MM-DD (US Eastern). Defaults to the next date with games."),
      min_owned: ownedArg("Minimum"),
      max_owned: ownedArg("Maximum").describe("Maximum ESPN % rostered, e.g. 50 for waiver-wire options"),
      position: z.enum(["PG", "SG", "SF", "PF", "C"]).optional(),
      team: z.string().length(3).optional().describe("Team abbreviation, e.g. OKC"),
      limit: z.number().int().min(1).max(50).default(15),
    }),
    annotations: readOnly,
  },
  async ({ date, min_owned, max_owned, position, team, limit }) => {
    try {
      const r = await couldPop({ date, minOwned: min_owned, maxOwned: max_owned, position, team, limit });
      const lines = r.candidates.map(
        (c, i) =>
          `${i + 1}. ${c.player_name} (${c.team} ${c.home ? "vs" : "@"} ${c.opponent}, ${c.percent_owned ?? "?"}% rostered): ${c.projected_fpts} FP projected vs ${c.season_fpts} season avg (+${c.gain}). ${c.reason}`,
      );
      const head = `Could-pop candidates for ${r.date ?? "no upcoming slate"} (${r.games.length} games, ${r.total_candidates} candidates before filters):`;
      return { content: [{ type: "text", text: `${head}\n${lines.join("\n")}\n\n${JSON.stringify(r)}` }] };
    } catch (err) {
      return fail(err);
    }
  },
);

export const fantasyTrending = server.tool(
  {
    name: "fantasy_trending",
    title: "Fantasy trending adds/drops",
    description:
      "ESPN fantasy basketball ownership movers: biggest 7-day changes in % rostered (adds or drops), with each player's season and last-5 fantasy points from Elasticsearch box scores.",
    inputSchema: z.object({
      direction: z.enum(["adds", "drops"]).default("adds"),
      min_owned: ownedArg("Minimum"),
      max_owned: ownedArg("Maximum"),
      position: z.enum(["PG", "SG", "SF", "PF", "C"]).optional(),
      limit: z.number().int().min(1).max(50).default(15),
    }),
    annotations: readOnly,
  },
  async ({ direction, min_owned, max_owned, position, limit }) => {
    try {
      return json(await trending({ direction, minOwned: min_owned, maxOwned: max_owned, position, limit }));
    } catch (err) {
      return fail(err);
    }
  },
);

// ------------------------------------------------------------------- prompts

server.prompt(
  {
    name: "scouting_report",
    description: "Full scouting-style comparison of two players using every tool",
    schema: z.object({
      player_a: z.string().describe("First player"),
      player_b: z.string().describe("Second player"),
    }),
  },
  async ({ player_a, player_b }) => ({
    messages: [
      {
        role: "user",
        content: {
          type: "text",
          text: `Build a scouting report comparing ${player_a} and ${player_b}. Use compare_players for the overview, head_to_head for direct matchups, milestone_games for 40-point games and triple-doubles, game_splits by home_away, and compare_player_news for current storylines. Finish with a verdict and cite article URLs.`,
        },
      },
    ],
  }),
);

// Elastic Agent Builder ES|QL tools, proxied from Kibana's built-in MCP endpoint.
await mountAgentBuilderTools(server);

// Public fantasy website + JSON API on the same deployment.
mountWebsite(server);

export default server;
