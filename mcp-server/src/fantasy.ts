/**
 * Fantasy helpers: "could pop" candidates driven by injuries and projected lineups,
 * plus ESPN ownership trends. Everything is computed from Elasticsearch aggregations
 * over this season's box scores, so every number can be explained.
 *
 * Fantasy points use ESPN's default points-league scoring:
 *   PTS +1, REB +1, AST +2, STL +4, BLK +4, TOV -2, 3PM +1, FGM +2, FGA -1, FTM +1, FTA -1
 */
import { es, INDEX } from "./es.js";
import { currentSeason } from "./predict.js";

type Any = any;

const round = (v: number | null | undefined, d = 1) =>
  v == null || !Number.isFinite(v) ? null : Math.round(v * 10 ** d) / 10 ** d;

const F = (f: string) => `(doc['${f}'].size() == 0 ? 0 : doc['${f}'].value)`;
export const FPTS_RUNTIME = {
  fpts: {
    type: "double",
    script: {
      source: `emit(${F("pts")} + ${F("reb")} + 2*${F("ast")} + 4*${F("stl")} + 4*${F("blk")} - 2*${F("tov")} + ${F("fg3m")} + 2*${F("fgm")} - ${F("fga")} + ${F("ftm")} - ${F("fta")});`,
    },
  },
} as Any;

export const SCORING_NOTE =
  "Fantasy points = ESPN default points scoring (PTS+1, REB+1, AST+2, STL+4, BLK+4, TOV-2, 3PM+1, FGM+2, FGA-1, FTM+1, FTA-1).";

// ------------------------------------------------------------------ slate

/** Today's date in US Eastern time (NBA schedule dates are ET). */
export function todayET(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());
}

export interface SlateGame {
  game_id: number;
  date: string;
  datetime: string | null;
  home_team: string;
  visitor_team: string;
  status_state: string | null;
}

/** Games on `date` (ET), or on the next date from today that still has unplayed games. */
export async function slate(date?: string): Promise<{ date: string | null; games: SlateGame[] }> {
  let target = date;
  if (!target) {
    const res = await es().search({
      index: INDEX.schedule,
      size: 1,
      sort: [{ date: "asc" }, { datetime: "asc" }],
      _source: ["date"],
      query: {
        bool: {
          filter: [{ range: { date: { gte: todayET() } } }],
          must_not: [{ term: { status_state: "final" } }, { term: { postponed: true } }],
        },
      },
    });
    target = (res.hits.hits[0]?._source as Any)?.date;
    if (!target) return { date: null, games: [] };
  }
  const res = await es().search({
    index: INDEX.schedule,
    size: 20,
    sort: [{ datetime: "asc" }],
    query: { bool: { filter: [{ term: { date: target } }], must_not: [{ term: { postponed: true } }] } },
  });
  return {
    date: target,
    games: res.hits.hits.map((h) => {
      const g = h._source as Any;
      return {
        game_id: g.game_id,
        date: g.date,
        datetime: g.datetime ?? null,
        home_team: g.home_team,
        visitor_team: g.visitor_team,
        status_state: g.status_state ?? null,
      };
    }),
  };
}

// --------------------------------------------------------- team baselines

interface PlayerLine {
  player_id: number;
  player_name: string;
  team: string;
  games: number;
  min: number;
  fpts: number;
  fpts_per_min: number;
  last_game: string;
}

const seasonFilter = () => [
  { term: { season: currentSeason() } },
  { term: { season_type: "regular" } },
];

/** Per-player season averages (minutes, fantasy points) for each team, from box scores. */
async function teamBaselines(teams: string[]): Promise<Map<string, PlayerLine[]>> {
  const res = await es().search({
    index: INDEX.games,
    size: 0,
    runtime_mappings: FPTS_RUNTIME,
    query: { bool: { filter: [...seasonFilter(), { terms: { team_abbreviation: teams } }] } },
    aggs: {
      teams: {
        terms: { field: "team_abbreviation", size: 40 },
        aggs: {
          players: {
            terms: { field: "player_id", size: 40 },
            aggs: {
              min: { avg: { field: "min" } },
              fpts: { avg: { field: "fpts" } },
              last: { max: { field: "game_date" } },
              name: { top_hits: { size: 1, _source: ["player_name"], sort: [{ game_date: "desc" }] } },
            },
          },
        },
      },
    } as Any,
  });
  const out = new Map<string, PlayerLine[]>();
  for (const t of (res.aggregations as Any).teams.buckets) {
    out.set(
      t.key,
      t.players.buckets.map((b: Any) => ({
        player_id: b.key,
        player_name: b.name.hits.hits[0]?._source?.player_name ?? String(b.key),
        team: t.key,
        games: b.doc_count,
        min: b.min.value ?? 0,
        fpts: b.fpts.value ?? 0,
        fpts_per_min: b.min.value ? (b.fpts.value ?? 0) / b.min.value : 0,
        last_game: b.last.value_as_string?.slice(0, 10) ?? "",
      })),
    );
  }
  return out;
}

/** Fantasy points allowed per game by each defense vs league average (current season). */
let oppCache: { at: number; factor: Map<string, { allowed: number; factor: number; rank: number }> } | undefined;
export async function fptsAllowed() {
  if (oppCache && Date.now() - oppCache.at < 30 * 60_000) return oppCache.factor;
  const res = await es().search({
    index: INDEX.games,
    size: 0,
    runtime_mappings: FPTS_RUNTIME,
    query: { bool: { filter: seasonFilter() } },
    aggs: {
      teams: {
        terms: { field: "opponent_abbreviation", size: 40 },
        aggs: {
          total: { sum: { field: "fpts" } },
          games: { cardinality: { field: "game_id", precision_threshold: 10000 } },
        },
      },
    } as Any,
  });
  const rows = (res.aggregations as Any).teams.buckets.map((b: Any) => ({
    team: b.key as string,
    allowed: b.total.value / Math.max(1, b.games.value),
  }));
  const league = rows.reduce((a: number, r: Any) => a + r.allowed, 0) / Math.max(1, rows.length);
  const factor = new Map<string, { allowed: number; factor: number; rank: number }>();
  for (const r of rows) {
    factor.set(r.team, {
      allowed: r.allowed,
      factor: r.allowed / league,
      // 1 = gives up the most fantasy points (best matchup)
      rank: 1 + rows.filter((o: Any) => o.allowed > r.allowed).length,
    });
  }
  oppCache = { at: Date.now(), factor };
  return factor;
}

// -------------------------------------------------------------- absences

export type AbsenceLevel = "out" | "questionable";
interface Absence {
  player_id: number;
  player_name: string;
  team: string;
  level: AbsenceLevel;
  status: string; // human readable
  source: "injury report" | "ESPN" | "projected lineup";
  description?: string;
  weight: number;
}

const BDL_LEVEL: Record<string, AbsenceLevel> = {
  Out: "out",
  Suspension: "out",
  "Day-To-Day": "questionable",
  Questionable: "questionable",
  Doubtful: "out",
};
const ESPN_LEVEL: Record<string, AbsenceLevel> = {
  OUT: "out",
  SUSPENSION: "out",
  DAY_TO_DAY: "questionable",
  QUESTIONABLE: "questionable",
  DOUBTFUL: "out",
};
const WEIGHT: Record<AbsenceLevel, number> = { out: 1, questionable: 0.4 };

interface Ownership {
  player_id: number;
  player_name: string;
  team_abbreviation: string | null;
  position: string | null;
  eligible_positions: string[];
  percent_owned: number;
  percent_started: number;
  percent_change: number;
  espn_injury_status: string | null;
}

async function ownershipFor(ids: number[]): Promise<Map<number, Ownership>> {
  const map = new Map<number, Ownership>();
  if (!ids.length) return map;
  const res = await es().search({
    index: INDEX.ownership,
    size: ids.length,
    query: { terms: { player_id: ids } },
  });
  for (const h of res.hits.hits) {
    const o = h._source as Ownership;
    if (o.player_id != null) map.set(o.player_id, o);
  }
  return map;
}

async function lineupsFor(gameIds: number[]) {
  const res = await es().search({
    index: INDEX.lineups,
    size: 500,
    query: { terms: { game_id: gameIds } },
  });
  // team -> { status, players: Map<player_id, slot> }
  const out = new Map<string, { status: string; players: Map<number, string> }>();
  for (const h of res.hits.hits) {
    const l = h._source as Any;
    const t = out.get(l.team_abbreviation) ?? { status: l.lineup_status, players: new Map() };
    t.players.set(l.player_id, l.slot);
    if (l.lineup_status === "confirmed") t.status = "confirmed";
    out.set(l.team_abbreviation, t);
  }
  return out;
}

async function injuriesFor(teams: string[]) {
  const res = await es().search({
    index: INDEX.injuries,
    size: 500,
    query: { terms: { team_abbreviation: teams } },
  });
  return res.hits.hits.map((h) => h._source as Any);
}

// ------------------------------------------------------ with/without split

interface Split {
  player_id: number;
  with_n: number;
  without_n: number;
  with_fpts: number | null;
  without_fpts: number | null;
  with_min: number | null;
  without_min: number | null;
}

/** How each teammate produced with vs without `absentId` on the floor this season. */
async function withWithout(team: string, absentId: number) {
  const absentGames = await es().search({
    index: INDEX.games,
    size: 0,
    query: { bool: { filter: [...seasonFilter(), { term: { team_abbreviation: team } }, { term: { player_id: absentId } }] } },
    aggs: {
      games: { terms: { field: "game_id", size: 200 } },
      last: { max: { field: "game_date" } },
    } as Any,
  });
  const ids: number[] = (absentGames.aggregations as Any).games.buckets.map((b: Any) => b.key);
  const lastPlayed: string | null = (absentGames.aggregations as Any).last.value_as_string?.slice(0, 10) ?? null;

  const res = await es().search({
    index: INDEX.games,
    size: 0,
    runtime_mappings: FPTS_RUNTIME,
    query: { bool: { filter: [...seasonFilter(), { term: { team_abbreviation: team } }] } },
    aggs: {
      missed_since: lastPlayed
        ? { filter: { range: { game_date: { gt: lastPlayed } } }, aggs: { n: { cardinality: { field: "game_id" } } } }
        : { filter: { match_all: {} }, aggs: { n: { cardinality: { field: "game_id" } } } },
      players: {
        terms: { field: "player_id", size: 40 },
        aggs: {
          split: {
            filters: {
              filters: {
                with: { terms: { game_id: ids } },
                without: { bool: { must_not: [{ terms: { game_id: ids } }] } },
              },
            },
            aggs: { fpts: { avg: { field: "fpts" } }, min: { avg: { field: "min" } } },
          },
        },
      },
    } as Any,
  });
  const splits = new Map<number, Split>();
  for (const b of (res.aggregations as Any).players.buckets) {
    const w = b.split.buckets.with;
    const wo = b.split.buckets.without;
    splits.set(b.key, {
      player_id: b.key,
      with_n: w.doc_count,
      without_n: wo.doc_count,
      with_fpts: w.fpts.value,
      without_fpts: wo.fpts.value,
      with_min: w.min.value,
      without_min: wo.min.value,
    });
  }
  return { splits, gamesMissedInARow: (res.aggregations as Any).missed_since.n.value as number, lastPlayed };
}

// ------------------------------------------------------- vs-opponent history

async function vsOpponent(pairs: { player_id: number; opponent: string }[]) {
  const out = new Map<number, { games: number; avg: number; baseline: number }>();
  if (!pairs.length) return out;
  const cur = currentSeason();
  const res = await es().search({
    index: INDEX.games,
    size: 0,
    runtime_mappings: FPTS_RUNTIME,
    query: {
      bool: {
        filter: [
          { range: { season: { gte: cur - 2 } } },
          { term: { season_type: "regular" } },
          { terms: { player_id: pairs.map((p) => p.player_id) } },
        ],
      },
    },
    aggs: {
      all: { terms: { field: "player_id", size: pairs.length }, aggs: { fpts: { avg: { field: "fpts" } } } },
      vs: {
        filter: {
          bool: {
            should: pairs.map((p) => ({
              bool: { filter: [{ term: { player_id: p.player_id } }, { term: { opponent_abbreviation: p.opponent } }] },
            })),
            minimum_should_match: 1,
          },
        },
        aggs: { players: { terms: { field: "player_id", size: pairs.length }, aggs: { fpts: { avg: { field: "fpts" } } } } },
      },
    } as Any,
  });
  const base = new Map<number, number>();
  for (const b of (res.aggregations as Any).all.buckets) base.set(b.key, b.fpts.value);
  for (const b of (res.aggregations as Any).vs.players.buckets) {
    out.set(b.key, { games: b.doc_count, avg: b.fpts.value, baseline: base.get(b.key) ?? b.fpts.value });
  }
  return out;
}

// ------------------------------------------------------------- could pop

export interface PopTrigger {
  player_name: string;
  status: string;
  source: string;
  games_missed_in_a_row: number | null;
  description?: string;
}

export interface PopCandidate {
  player_id: number;
  player_name: string;
  team: string;
  opponent: string;
  home: boolean;
  game_time: string | null;
  position: string | null;
  eligible_positions: string[];
  percent_owned: number | null;
  percent_started: number | null;
  percent_change: number | null;
  own_status: string | null;
  season_fpts: number;
  season_min: number;
  projected_fpts: number;
  gain: number;
  method: "with/without split" | "minutes share" | "projected starter";
  sample: { with_games: number; without_games: number } | null;
  projected_starter: boolean;
  opponent_fpts_rank: number | null;
  opponent_factor: number | null;
  vs_opponent: { games: number; avg_fpts: number } | null;
  triggers: PopTrigger[];
  reason: string;
}

export interface CouldPopOptions {
  date?: string;
  minOwned?: number;
  maxOwned?: number;
  position?: string;
  team?: string;
  minProjected?: number;
  limit?: number;
}

const KEY_MIN = 18; // absences only matter if the player plays real minutes
const ROTATION_MIN = 8;

const popCache = new Map<string, { at: number; value: Awaited<ReturnType<typeof computeCouldPop>> }>();

export async function couldPop(opts: CouldPopOptions = {}) {
  const sl = await slate(opts.date);
  const key = sl.date ?? "none";
  let data = popCache.get(key);
  if (!data || Date.now() - data.at > 10 * 60_000) {
    data = { at: Date.now(), value: await computeCouldPop(sl) };
    popCache.set(key, data);
  }
  const { candidates, ...rest } = data.value;
  const pos = opts.position?.toUpperCase();
  const filtered = candidates.filter((c) => {
    const owned = c.percent_owned ?? 0;
    if (opts.minOwned != null && owned < opts.minOwned) return false;
    if (opts.maxOwned != null && owned > opts.maxOwned) return false;
    if (pos && !(c.eligible_positions.includes(pos) || c.position === pos)) return false;
    if (opts.team && c.team !== opts.team.toUpperCase()) return false;
    if (opts.minProjected != null && c.projected_fpts < opts.minProjected) return false;
    return true;
  });
  return { ...rest, total_candidates: candidates.length, candidates: filtered.slice(0, opts.limit ?? 25) };
}

async function computeCouldPop(sl: { date: string | null; games: SlateGame[] }) {
  const games = sl.games.filter((g) => g.status_state !== "final");
  if (!games.length) return { date: sl.date, games: [], absences: [], candidates: [] as PopCandidate[], scoring: SCORING_NOTE };

  const teamGame = new Map<string, { opponent: string; home: boolean; time: string | null; game_id: number }>();
  for (const g of games) {
    teamGame.set(g.home_team, { opponent: g.visitor_team, home: true, time: g.datetime, game_id: g.game_id });
    teamGame.set(g.visitor_team, { opponent: g.home_team, home: false, time: g.datetime, game_id: g.game_id });
  }
  const teams = [...teamGame.keys()];

  const [baselines, injuries, lineups, opp] = await Promise.all([
    teamBaselines(teams),
    injuriesFor(teams),
    lineupsFor(games.map((g) => g.game_id)),
    fptsAllowed(),
  ]);
  const allIds = [...baselines.values()].flat().map((p) => p.player_id);
  const own = await ownershipFor(allIds);

  // ---- who is missing
  const absences = new Map<number, Absence>();
  const addAbsence = (a: Absence) => {
    const prev = absences.get(a.player_id);
    if (!prev || a.weight > prev.weight) absences.set(a.player_id, a);
  };
  for (const inj of injuries) {
    const level = BDL_LEVEL[inj.status];
    if (!level) continue;
    addAbsence({
      player_id: inj.player_id,
      player_name: inj.player_name,
      team: inj.team_abbreviation,
      level,
      status: inj.status,
      source: "injury report",
      description: inj.description,
      weight: WEIGHT[level],
    });
  }
  for (const [team, roster] of baselines) {
    for (const p of roster) {
      const o = own.get(p.player_id);
      const level = o?.espn_injury_status ? ESPN_LEVEL[o.espn_injury_status] : undefined;
      if (level) {
        addAbsence({
          player_id: p.player_id,
          player_name: p.player_name,
          team,
          level,
          status: o!.espn_injury_status!.replace(/_/g, "-").toLowerCase(),
          source: "ESPN",
          weight: WEIGHT[level],
        });
      }
      // Regular starters missing from a published projected lineup
      const lu = lineups.get(team);
      if (lu && lu.players.size >= 5 && p.min >= 28 && !lu.players.has(p.player_id)) {
        addAbsence({
          player_id: p.player_id,
          player_name: p.player_name,
          team,
          level: "out",
          status: lu.status === "confirmed" ? "not in confirmed lineup" : "not in projected lineup",
          source: "projected lineup",
          weight: lu.status === "confirmed" ? 1 : 0.6,
        });
      }
    }
  }

  // Only absences of rotation players on slate teams matter
  const keyAbsences = [...absences.values()].filter((a) => {
    const line = baselines.get(a.team)?.find((p) => p.player_id === a.player_id);
    return line && line.min >= KEY_MIN && line.games >= 3;
  });

  // ---- with/without splits for each key absence
  const splitResults = await Promise.all(
    keyAbsences.map(async (a) => ({ absence: a, ...(await withWithout(a.team, a.player_id)) })),
  );

  type Acc = { gains: { gain: number; method: PopCandidate["method"]; sample: PopCandidate["sample"]; trigger: PopTrigger }[] };
  const acc = new Map<number, Acc>();
  const push = (id: number, g: Acc["gains"][number]) => {
    const a = acc.get(id) ?? { gains: [] };
    a.gains.push(g);
    acc.set(id, a);
  };
  const isAbsent = (id: number) => (absences.get(id)?.weight ?? 0) >= 0.6;

  for (const r of splitResults) {
    const a = r.absence;
    const roster = baselines.get(a.team) ?? [];
    const absentLine = roster.find((p) => p.player_id === a.player_id)!;
    const absentPos = new Set(own.get(a.player_id)?.eligible_positions ?? []);
    const trigger: PopTrigger = {
      player_name: a.player_name,
      status: a.status,
      source: a.source,
      games_missed_in_a_row: r.gamesMissedInARow,
      description: a.description,
    };
    let usedSplit = false;
    for (const mate of roster) {
      if (mate.player_id === a.player_id || isAbsent(mate.player_id) || mate.games < 3) continue;
      const s = r.splits.get(mate.player_id);
      if (s && s.without_n >= 2 && s.without_fpts != null) {
        // Gain vs the teammate's season average (not vs "with" games): if the absence is
        // long-running, the season average already reflects it and the gain is small.
        const shrink = s.without_n / (s.without_n + 3);
        const gain = (s.without_fpts - mate.fpts) * shrink * a.weight;
        if (gain >= 1.5) {
          usedSplit = true;
          push(mate.player_id, {
            gain,
            method: "with/without split",
            sample: { with_games: s.with_n, without_games: s.without_n },
            trigger,
          });
        }
      }
    }
    if (usedSplit) continue;
    // No usable history without this player: hand out his minutes to same-position rotation players.
    const backups = roster
      .filter(
        (m) =>
          m.player_id !== a.player_id &&
          !isAbsent(m.player_id) &&
          m.min >= ROTATION_MIN &&
          m.min < absentLine.min &&
          (own.get(m.player_id)?.eligible_positions ?? []).some((p) => absentPos.has(p)),
      )
      .sort((x, y) => {
        const lu = lineups.get(a.team);
        const xs = lu?.players.has(x.player_id) ? 1 : 0;
        const ys = lu?.players.has(y.player_id) ? 1 : 0;
        return ys - xs || y.min - x.min;
      })
      .slice(0, 2);
    backups.forEach((m, i) => {
      const extraMin = Math.min(absentLine.min * (i === 0 ? 0.5 : 0.25), Math.max(0, 36 - m.min));
      const gain = extraMin * m.fpts_per_min * 0.85 * a.weight;
      if (gain >= 1.5) push(m.player_id, { gain, method: "minutes share", sample: null, trigger });
    });
  }

  // Bench players promoted into a projected lineup (even if no injury explains it)
  for (const [team, lu] of lineups) {
    if (!teamGame.has(team)) continue;
    for (const pid of lu.players.keys()) {
      const line = baselines.get(team)?.find((p) => p.player_id === pid);
      if (!line || line.games < 3 || line.min >= 22 || acc.has(pid)) continue;
      const gain = Math.min(30 - line.min, 12) * line.fpts_per_min * 0.6;
      if (gain >= 1.5) {
        push(pid, {
          gain,
          method: "projected starter",
          sample: null,
          trigger: {
            player_name: line.player_name,
            status: `${lu.status} starter (usually ${round(line.min, 0)} min)`,
            source: "projected lineup",
            games_missed_in_a_row: null,
          },
        });
      }
    }
  }

  // ---- matchup adjustment and assembly
  const pairs = [...acc.keys()].map((id) => {
    const team = [...baselines].find(([, r]) => r.some((p) => p.player_id === id))![0];
    return { player_id: id, opponent: teamGame.get(team)!.opponent };
  });
  const vs = await vsOpponent(pairs);

  const candidates: PopCandidate[] = [];
  for (const [id, a] of acc) {
    const team = [...baselines].find(([, r]) => r.some((p) => p.player_id === id))![0];
    const line = baselines.get(team)!.find((p) => p.player_id === id)!;
    const tg = teamGame.get(team)!;
    const o = own.get(id);
    const gains = a.gains.sort((x, y) => y.gain - x.gain);
    // Overlapping absences don't stack linearly: full credit for the biggest, half for the rest.
    const gain = gains.reduce((s, g, i) => s + g.gain * (i === 0 ? 1 : 0.5), 0);
    let projected = line.fpts + gain;
    const of = opp.get(tg.opponent);
    if (of) projected *= 1 + (of.factor - 1) * 0.5;
    const v = vs.get(id);
    if (v && v.games >= 2 && v.baseline > 0) {
      const w = 0.2 * (v.games / (v.games + 4));
      projected *= 1 - w + w * (v.avg / v.baseline);
    }
    const lu = lineups.get(team);
    const top = gains[0];
    const reason = buildReason({ ...line, player_name: o?.player_name ?? line.player_name }, gains, of, tg.opponent, v);
    candidates.push({
      player_id: id,
      player_name: o?.player_name ?? line.player_name,
      team,
      opponent: tg.opponent,
      home: tg.home,
      game_time: tg.time,
      position: o?.position ?? null,
      eligible_positions: o?.eligible_positions ?? [],
      percent_owned: o ? round(o.percent_owned, 1) : null,
      percent_started: o ? round(o.percent_started, 1) : null,
      percent_change: o ? round(o.percent_change, 2) : null,
      own_status: absences.get(id)?.status ?? null,
      season_fpts: round(line.fpts, 1)!,
      season_min: round(line.min, 1)!,
      projected_fpts: round(projected, 1)!,
      gain: round(projected - line.fpts, 1)!,
      method: top.method,
      sample: top.sample,
      projected_starter: !!lu?.players.has(id),
      opponent_fpts_rank: of?.rank ?? null,
      opponent_factor: of ? round(of.factor, 3) : null,
      vs_opponent: v && v.games ? { games: v.games, avg_fpts: round(v.avg, 1)! } : null,
      triggers: gains.map((g) => g.trigger),
      reason,
    });
  }
  candidates.sort((x, y) => y.gain - x.gain);

  return {
    date: sl.date,
    games: games.map((g) => ({
      game_id: g.game_id,
      matchup: `${g.visitor_team} @ ${g.home_team}`,
      datetime: g.datetime,
      lineup_status: {
        [g.visitor_team]: lineups.get(g.visitor_team)?.status ?? "not yet published",
        [g.home_team]: lineups.get(g.home_team)?.status ?? "not yet published",
      },
    })),
    absences: keyAbsences.map((a) => ({
      player_name: a.player_name,
      team: a.team,
      status: a.status,
      source: a.source,
    })),
    candidates,
    scoring: SCORING_NOTE,
  };
}

function buildReason(
  line: PlayerLine,
  gains: { gain: number; method: PopCandidate["method"]; sample: PopCandidate["sample"]; trigger: PopTrigger }[],
  of: { factor: number; rank: number } | undefined,
  opponent: string,
  v: { games: number; avg: number } | undefined,
) {
  const parts: string[] = [];
  const g = gains[0];
  const t = g.trigger;
  if (g.method === "with/without split") {
    parts.push(
      `${t.player_name} is ${t.status.toLowerCase()} (${t.source}${streak(t)}); in ${g.sample!.without_games} games without him this season ${line.player_name} has averaged about +${round(g.gain, 1)} fantasy points over his season average.`,
    );
  } else if (g.method === "minutes share") {
    parts.push(
      `${t.player_name} is ${t.status.toLowerCase()} (${t.source}${streak(t)}); ${line.player_name} is the next man up at his position and should absorb extra minutes (~+${round(g.gain, 1)} FP).`,
    );
  } else {
    parts.push(`Listed as a ${t.status}, so a bigger role than usual (~+${round(g.gain, 1)} FP).`);
  }
  if (gains.length > 1) parts.push(`Also helped by: ${gains.slice(1, 3).map((x) => `${x.trigger.player_name} (${x.trigger.status})`).join(", ")}.`);
  if (of) {
    if (of.rank <= 8) parts.push(`${opponent} allows the ${ordinal(of.rank)}-most fantasy points per game.`);
    else if (of.rank >= 23) parts.push(`Tough matchup: ${opponent} allows the ${ordinal(31 - of.rank)}-fewest fantasy points.`);
  }
  if (v && v.games >= 2) parts.push(`Averages ${round(v.avg, 1)} FP in ${v.games} recent games vs ${opponent}.`);
  return parts.join(" ");
}

const streak = (t: PopTrigger) =>
  t.games_missed_in_a_row && t.games_missed_in_a_row >= 2 ? `, missed the last ${t.games_missed_in_a_row} games` : "";

function ordinal(n: number) {
  const s = ["th", "st", "nd", "rd"];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

// --------------------------------------------------------------- trending

export interface TrendingOptions {
  direction?: "adds" | "drops";
  minOwned?: number;
  maxOwned?: number;
  position?: string;
  limit?: number;
}

/** ESPN ownership movers (7-day % rostered change), joined with season fantasy averages. */
export async function trending(opts: TrendingOptions = {}) {
  const filter: Any[] = [{ exists: { field: "player_id" } }];
  if (opts.minOwned != null || opts.maxOwned != null)
    filter.push({ range: { percent_owned: { gte: opts.minOwned ?? 0, lte: opts.maxOwned ?? 100 } } });
  if (opts.position) filter.push({ term: { eligible_positions: opts.position.toUpperCase() } });
  const drops = opts.direction === "drops";
  const res = await es().search({
    index: INDEX.ownership,
    size: opts.limit ?? 15,
    sort: [{ percent_change: drops ? "asc" : "desc" }],
    query: { bool: { filter, must_not: [{ term: { percent_change: 0 } }] } },
  });
  const rows = res.hits.hits.map((h) => h._source as Ownership);
  const ids = rows.map((r) => r.player_id);
  const stats = await es().search({
    index: INDEX.games,
    size: 0,
    runtime_mappings: FPTS_RUNTIME,
    query: { bool: { filter: [...seasonFilter(), { terms: { player_id: ids } }] } },
    aggs: {
      p: {
        terms: { field: "player_id", size: ids.length || 1 },
        aggs: {
          fpts: { avg: { field: "fpts" } },
          min: { avg: { field: "min" } },
          last5: {
            top_hits: {
              size: 5,
              sort: [{ game_date: "desc" }],
              _source: false,
              script_fields: { fpts: { script: { source: FPTS_RUNTIME.fpts.script.source.replace("emit(", "return (") } } },
            },
          },
        },
      },
    } as Any,
  });
  const byId = new Map<number, Any>();
  for (const b of (stats.aggregations as Any).p.buckets) {
    const l5 = b.last5.hits.hits.map((h: Any) => h.fields?.fpts?.[0]).filter((x: Any) => typeof x === "number");
    byId.set(b.key, {
      games: b.doc_count,
      fpts: round(b.fpts.value, 1),
      min: round(b.min.value, 1),
      last5_fpts: l5.length ? round(l5.reduce((a: number, x: number) => a + x, 0) / l5.length, 1) : null,
    });
  }
  return {
    direction: drops ? "drops" : "adds",
    players: rows.map((r) => ({
      player_id: r.player_id,
      player_name: r.player_name,
      team: r.team_abbreviation,
      position: r.position,
      eligible_positions: r.eligible_positions,
      percent_owned: round(r.percent_owned, 1),
      percent_started: round(r.percent_started, 1),
      percent_change: round(r.percent_change, 2),
      espn_injury_status: r.espn_injury_status,
      season: byId.get(r.player_id) ?? null,
    })),
    scoring: SCORING_NOTE,
  };
}

/** Upcoming slate dates (US Eastern) with game counts. */
export async function upcomingSlates(days = 7) {
  const res = await es().search({
    index: INDEX.schedule,
    size: 0,
    query: {
      bool: {
        filter: [{ range: { date: { gte: todayET(), lte: `${todayET()}||+${days}d` } } }],
        must_not: [{ term: { postponed: true } }],
      },
    },
    aggs: { d: { terms: { field: "date", size: days + 2, order: { _key: "asc" } } } } as Any,
  });
  return (res.aggregations as Any).d.buckets.map((b: Any) => ({
    date: (b.key_as_string ?? String(b.key)).slice(0, 10),
    games: b.doc_count,
  }));
}
