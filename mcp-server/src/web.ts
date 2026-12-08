/**
 * Public fantasy website + small JSON API served from the same mcp-use deployment.
 * Read-only: every handler queries Elasticsearch with the server's read-only API key.
 */
import type { MCPServer } from "mcp-use";

import { findPlayers, resolvePlayer } from "./es.js";
import { couldPop, trending, upcomingSlates } from "./fantasy.js";
import { probabilityAOverB, projectNextGame, type ProjStat } from "./predict.js";
import { SITE_HTML } from "./site.js";

type Any = any;

// ------------------------------------------------------------ rate limiting

const WINDOW_MS = 60_000;
const MAX_PER_WINDOW = 60;
const hits = new Map<string, { n: number; reset: number }>();

function clientIp(req: Request): string {
  const fwd = req.headers.get("x-forwarded-for");
  return (fwd?.split(",")[0] ?? req.headers.get("x-real-ip") ?? "local").trim();
}

function limited(req: Request): boolean {
  const ip = clientIp(req);
  const now = Date.now();
  const h = hits.get(ip);
  if (!h || h.reset < now) {
    hits.set(ip, { n: 1, reset: now + WINDOW_MS });
    if (hits.size > 10_000) for (const [k, v] of hits) if (v.reset < now) hits.delete(k);
    return false;
  }
  h.n += 1;
  return h.n > MAX_PER_WINDOW;
}

// ------------------------------------------------------------------ caching

const cache = new Map<string, { at: number; value: unknown }>();
async function cached<T>(key: string, ttlMs: number, fn: () => Promise<T>): Promise<T> {
  const c = cache.get(key);
  if (c && Date.now() - c.at < ttlMs) return c.value as T;
  const value = await fn();
  cache.set(key, { at: Date.now(), value });
  if (cache.size > 500) cache.delete(cache.keys().next().value!);
  return value;
}

// ------------------------------------------------------------------ helpers

const num = (v: string | undefined) => {
  if (v == null || v === "") return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
};
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const POSITIONS = new Set(["PG", "SG", "SF", "PF", "C"]);
const STATS = new Set<ProjStat>(["pts", "reb", "ast", "fg3m", "stl", "blk", "pra"]);

const jsonResponse = (data: unknown, status = 200, maxAge = 60) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": status === 200 ? `public, max-age=${maxAge}` : "no-store",
      "x-content-type-options": "nosniff",
    },
  });

const errorMessage = (err: unknown) => {
  const msg = err instanceof Error ? err.message : String(err);
  // Only surface friendly "not found" style messages; hide internals.
  if (/no nba player found|could not|not found/i.test(msg)) return msg.replace(/ Try find_player first\./, "");
  return "Something went wrong. Try again in a moment.";
};

export function mountWebsite(server: MCPServer<Any>) {
  server.get("/", () =>
    new Response(SITE_HTML, {
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "public, max-age=300",
        "x-content-type-options": "nosniff",
        "referrer-policy": "strict-origin-when-cross-origin",
        "content-security-policy":
          "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      },
    }),
  );

  server.use("/api/*", async (c, next) => {
    if (limited(c.req.raw)) return jsonResponse({ error: "Too many requests, slow down a little." }, 429);
    await next();
  });

  server.get("/api/slates", async () => {
    try {
      return jsonResponse(await cached("slates", 10 * 60_000, () => upcomingSlates(7)), 200, 300);
    } catch (err) {
      return jsonResponse({ error: errorMessage(err) }, 500);
    }
  });

  server.get("/api/could-pop", async (c) => {
    const q = c.req.query();
    const date = q.date && DATE.test(q.date) ? q.date : undefined;
    const position = q.position && POSITIONS.has(q.position.toUpperCase()) ? q.position.toUpperCase() : undefined;
    try {
      // The browser filters by % rostered, so return the whole candidate list for the slate.
      const data = await couldPop({ date, position, limit: 100 });
      return jsonResponse(data, 200, 120);
    } catch (err) {
      return jsonResponse({ error: errorMessage(err) }, 500);
    }
  });

  server.get("/api/trending", async (c) => {
    const q = c.req.query();
    const direction = q.direction === "drops" ? "drops" : "adds";
    const position = q.position && POSITIONS.has(q.position.toUpperCase()) ? q.position.toUpperCase() : undefined;
    const minOwned = num(q.min_owned);
    const maxOwned = num(q.max_owned);
    const key = `trending:${direction}:${position}:${minOwned}:${maxOwned}`;
    try {
      const data = await cached(key, 10 * 60_000, () => trending({ direction, position, minOwned, maxOwned, limit: 20 }));
      return jsonResponse(data, 200, 300);
    } catch (err) {
      return jsonResponse({ error: errorMessage(err) }, 500);
    }
  });

  server.get("/api/players", async (c) => {
    const term = (c.req.query("q") ?? "").trim().slice(0, 60);
    if (term.length < 2) return jsonResponse([]);
    try {
      const players = await cached(`players:${term.toLowerCase()}`, 60 * 60_000, () => findPlayers(term, 8));
      return jsonResponse(
        players
          .filter((p) => p.is_active !== false)
          .map((p) => ({ id: p.player_id, name: p.full_name, team: p.team_abbreviation ?? null, position: p.position ?? null })),
        200,
        3600,
      );
    } catch (err) {
      return jsonResponse({ error: errorMessage(err) }, 500);
    }
  });

  server.get("/api/predict", async (c) => {
    const q = c.req.query();
    const a = (q.a ?? "").trim().slice(0, 60);
    const b = (q.b ?? "").trim().slice(0, 60);
    const stat = (STATS.has(q.stat as ProjStat) ? q.stat : "pts") as ProjStat;
    if (a.length < 2) return jsonResponse({ error: "Pick at least one player." }, 400);
    try {
      const data = await cached(`predict:${a.toLowerCase()}:${b.toLowerCase()}:${stat}`, 10 * 60_000, async () => {
        const players = await Promise.all([a, b].filter((x) => x.length >= 2).map((x) => resolvePlayer(x)));
        const [pa, pb] = await Promise.all(players.map((p) => projectNextGame(p, stat)));
        const prob = pb && !pa.likely_out && !pb.likely_out ? probabilityAOverB(pa, pb) : null;
        return { stat, a: pa, b: pb ?? null, probability_a_higher: prob };
      });
      return jsonResponse(data, 200, 300);
    } catch (err) {
      return jsonResponse({ error: errorMessage(err) }, 400);
    }
  });
}
