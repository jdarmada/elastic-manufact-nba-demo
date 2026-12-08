"""Season schedule (played + upcoming games) and current injury report -> Elasticsearch."""
from datetime import date, datetime, timedelta, timezone
from typing import Iterator

from elasticsearch import Elasticsearch

from . import config
from .bdl import BallDontLie
from .es import bulk


def ingest_schedule(es: Elasticsearch, api: BallDontLie, season: int) -> None:
    seen: set[int] = set()

    def actions() -> Iterator[dict]:
        for g in api.paginate("/games", {"seasons[]": [season]}):
            seen.add(g["id"])
            home, visitor = g.get("home_team") or {}, g.get("visitor_team") or {}
            yield {
                "_index": config.SCHEDULE_INDEX,
                "_id": g["id"],
                "_source": {
                    "game_id": g["id"],
                    "date": g.get("date"),
                    "datetime": g.get("datetime"),
                    "season": g.get("season"),
                    "status_state": g.get("status_state") or ("final" if g.get("status") == "Final" else "scheduled"),
                    "postseason": bool(g.get("postseason")),
                    "postponed": bool(g.get("postponed")),
                    "home_team": home.get("abbreviation"),
                    "home_team_name": home.get("full_name"),
                    "visitor_team": visitor.get("abbreviation"),
                    "visitor_team_name": visitor.get("full_name"),
                    "teams": [home.get("abbreviation"), visitor.get("abbreviation")],
                    "home_team_score": g.get("home_team_score"),
                    "visitor_team_score": g.get("visitor_team_score"),
                },
            }

    print(f"Fetching {season} schedule...")
    bulk(es, actions(), "schedule")
    if seen:
        # Games balldontlie dropped or re-issued under a new id would otherwise linger as phantom
        # "upcoming" games.
        es.indices.refresh(index=config.SCHEDULE_INDEX)
        resp = es.delete_by_query(index=config.SCHEDULE_INDEX, query={"bool": {
            "filter": [{"term": {"season": season}}],
            "must_not": [{"terms": {"game_id": sorted(seen)}}],
        }})
        print(f"  removed {resp.get('deleted', 0)} games no longer on the schedule")


def ingest_injuries(es: Elasticsearch, api: BallDontLie) -> None:
    teams = {t["id"]: t["abbreviation"] for t in api.get("/teams").get("data", [])}
    run_started = datetime.now(timezone.utc).isoformat()

    def actions() -> Iterator[dict]:
        for row in api.paginate("/player_injuries"):
            p = row.get("player") or {}
            if not p.get("id"):
                continue
            yield {
                "_index": config.INJURIES_INDEX,
                "_id": p["id"],
                "_source": {
                    "player_id": p["id"],
                    "player_name": f"{p.get('first_name', '')} {p.get('last_name', '')}".strip(),
                    "team_abbreviation": teams.get(p.get("team_id")),
                    "status": row.get("status"),
                    "return_date": row.get("return_date") or None,
                    "description": row.get("description"),
                    "updated_at": run_started,
                },
            }

    print("Fetching injury report...")
    bulk(es, actions(), "injuries")
    # Players no longer on the report are healthy again: drop their stale entries.
    es.indices.refresh(index=config.INJURIES_INDEX)
    resp = es.delete_by_query(index=config.INJURIES_INDEX, query={"range": {"updated_at": {"lt": run_started}}})
    print(f"  removed {resp.get('deleted', 0)} resolved injuries")


def ingest_projected_lineups(es: Elasticsearch, api: BallDontLie, days_back: int = 1, days_ahead: int = 2) -> None:
    """Projected starting fives (GOAT tier) for recent and upcoming games, joined to the schedule."""
    teams = {t["id"]: t["abbreviation"] for t in api.get("/teams").get("data", [])}
    today = date.today()
    dates = [(today + timedelta(days=d)).isoformat() for d in range(-days_back, days_ahead + 1)]
    run_started = datetime.now(timezone.utc).isoformat()
    games: dict[int, dict] = {}
    for hit in es.search(index=config.SCHEDULE_INDEX, size=500, query={"terms": {"date": dates}},
                         _source=["game_id", "date", "home_team", "visitor_team"])["hits"]["hits"]:
        games[hit["_source"]["game_id"]] = hit["_source"]
    fetched_games: set[int] = set()

    def actions() -> Iterator[dict]:
        for row in api.paginate("/projected_lineups", {"dates[]": dates}):
            team = teams.get(row.get("team_id"))
            game = games.get(row.get("game_id"), {})
            if not team:
                continue
            fetched_games.add(row["game_id"])
            is_home = game.get("home_team") == team if game else None
            for slot in row.get("lineup") or []:
                p = slot.get("player") or {}
                if not p.get("id"):
                    continue
                yield {
                    "_index": config.LINEUPS_INDEX,
                    "_id": f"{row['game_id']}-{team}-{p['id']}",
                    "_source": {
                        "game_id": row["game_id"],
                        "game_date": game.get("date"),
                        "team_abbreviation": team,
                        "opponent_abbreviation": (game.get("visitor_team") if is_home else game.get("home_team")) if game else None,
                        "is_home": is_home,
                        "player_id": p["id"],
                        "player_name": f"{p.get('first_name', '')} {p.get('last_name', '')}".strip(),
                        "slot": slot.get("position"),
                        "lineup_status": row.get("status"),
                        "source_updated_at": row.get("updated_at"),
                        "updated_at": run_started,
                    },
                }

    print(f"Fetching projected lineups {dates[0]}..{dates[-1]}...")
    bulk(es, actions(), "projected lineups")
    if fetched_games:
        # A player dropped from a refreshed projection must not keep showing as a starter.
        es.indices.refresh(index=config.LINEUPS_INDEX)
        resp = es.delete_by_query(index=config.LINEUPS_INDEX, query={"bool": {"filter": [
            {"terms": {"game_id": sorted(fetched_games)}},
            {"range": {"updated_at": {"lt": run_started}}},
        ]}})
        print(f"  removed {resp.get('deleted', 0)} stale lineup slots")
