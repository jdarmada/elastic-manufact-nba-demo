"""ESPN fantasy basketball ownership (% rostered / started / 7-day change) -> Elasticsearch.

Uses ESPN's public (undocumented) fantasy API: load it on a schedule rather than calling ESPN
per user request, and expect the endpoint to change without notice.
"""
import json
import re
import unicodedata
from collections import defaultdict
from datetime import datetime, timezone
from typing import Iterator

import httpx
from elasticsearch import Elasticsearch, helpers

from . import config
from .es import bulk

ESPN_URL = "https://lm-api-reads.fantasy.espn.com/apis/v3/games/fba/seasons/{season}/segments/0/leaguedefaults/1"

ESPN_TEAMS = {
    1: "ATL", 2: "BOS", 3: "NOP", 4: "CHI", 5: "CLE", 6: "DAL", 7: "DEN", 8: "DET", 9: "GSW", 10: "HOU",
    11: "IND", 12: "LAC", 13: "LAL", 14: "MIA", 15: "MIL", 16: "MIN", 17: "BKN", 18: "NYK", 19: "ORL",
    20: "PHI", 21: "PHX", 22: "POR", 23: "SAC", 24: "SAS", 25: "OKC", 26: "UTA", 27: "WAS", 28: "TOR",
    29: "MEM", 30: "CHA",
}
ESPN_POSITIONS = {1: "PG", 2: "SG", 3: "SF", 4: "PF", 5: "C"}
ESPN_SLOTS = {0: "PG", 1: "SG", 2: "SF", 3: "PF", 4: "C"}

# ESPN spellings that normalize differently from balldontlie's, when last name + team can't settle it.
NAME_ALIASES = {
    "nicolas claxton": "nic claxton",
    "cameron thomas": "cam thomas",
    "alexandre sarr": "alex sarr",
    "ace bailey": "airious bailey",
    "bub carrington": "carlton carrington",
    "bones hyland": "nahshon hyland",
}


def normalize_name(name: str) -> str:
    name = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode().lower()
    name = re.sub(r"['’]", "", name)
    name = re.sub(r"[.\-]", " ", name)
    name = re.sub(r"\b(jr|sr|ii|iii|iv|v)\b", " ", name)
    name = re.sub(r"\s+", " ", name).strip()
    return NAME_ALIASES.get(name, name)


def _fetch_espn(season: int) -> list[dict]:
    flt = {"players": {
        "limit": 2000,
        "sortPercOwned": {"sortPriority": 1, "sortAsc": False},
        # Without this ESPN embeds ~100 stat splits per player (~60 KB each).
        "filterStatsForTopScoringPeriodIds": {"value": 1, "additionalValue": [f"00{season}"]},
    }}
    resp = httpx.get(
        ESPN_URL.format(season=season),
        params={"view": "kona_player_info"},
        headers={"X-Fantasy-Filter": json.dumps(flt), "User-Agent": "elastic-nba-demo/1.0"},
        timeout=120,
    )
    resp.raise_for_status()
    return [p["player"] for p in resp.json().get("players", []) if p.get("player")]


def _bdl_index(es: Elasticsearch) -> tuple[dict[str, list[dict]], dict[tuple[str, str], list[dict]]]:
    """balldontlie players by normalized full name, and by (normalized last name, team)."""
    by_name: dict[str, list[dict]] = defaultdict(list)
    by_last_team: dict[tuple[str, str], list[dict]] = defaultdict(list)
    for hit in helpers.scan(es, index=config.PLAYERS_INDEX, query={"query": {"exists": {"field": "full_name"}}},
                            _source=["player_id", "full_name", "last_name", "team_abbreviation", "is_active", "last_season"]):
        src = hit["_source"]
        if not src.get("full_name"):
            continue
        by_name[normalize_name(src["full_name"])].append(src)
        if src.get("last_name") and src.get("team_abbreviation"):
            by_last_team[(normalize_name(src["last_name"]), src["team_abbreviation"])].append(src)
    return by_name, by_last_team


def _recency(c: dict) -> tuple:
    return (bool(c.get("is_active")), c.get("last_season") or 0)


def ingest_ownership(es: Elasticsearch) -> None:
    espn_season = config.current_season() + 1  # ESPN labels 2026-27 as 2027
    print(f"Fetching ESPN fantasy ownership ({espn_season})...")
    players = _fetch_espn(espn_season)
    by_name, by_last_team = _bdl_index(es)
    now = datetime.now(timezone.utc).isoformat()
    unmatched: list[tuple[str, float]] = []

    def match(p: dict, team: str | None) -> int | None:
        candidates = by_name.get(normalize_name(p.get("fullName", "")), [])
        if len(candidates) > 1:
            same_team = [c for c in candidates if c.get("team_abbreviation") == team]
            candidates = same_team or candidates
        if not candidates and team and p.get("lastName"):
            # Nickname vs legal first name ("Bub" vs "Carlton"): same last name on the same team.
            same = by_last_team.get((normalize_name(p["lastName"]), team), [])
            candidates = same if len(same) == 1 else []
        if not candidates:
            return None
        # Retired namesakes lose to active / recent players.
        return max(candidates, key=_recency)["player_id"]

    def actions() -> Iterator[dict]:
        for p in players:
            own = p.get("ownership") or {}
            team = ESPN_TEAMS.get(p.get("proTeamId"))
            player_id = match(p, team)
            if player_id is None:
                unmatched.append((p.get("fullName", "?"), own.get("percentOwned", 0)))
            yield {
                "_index": config.OWNERSHIP_INDEX,
                "_id": p["id"],
                "_source": {
                    "espn_id": p["id"],
                    "player_id": player_id,
                    "player_name": p.get("fullName"),
                    "team_abbreviation": team,
                    "position": ESPN_POSITIONS.get(p.get("defaultPositionId")),
                    "eligible_positions": sorted({ESPN_SLOTS[s] for s in p.get("eligibleSlots", []) if s in ESPN_SLOTS}),
                    "percent_owned": round(own.get("percentOwned", 0.0), 2),
                    "percent_started": round(own.get("percentStarted", 0.0), 2),
                    "percent_change": round(own.get("percentChange", 0.0), 2),
                    "espn_injury_status": p.get("injuryStatus"),
                    "updated_at": now,
                },
            }

    bulk(es, actions(), "fantasy ownership")
    relevant = sorted((u for u in unmatched if u[1] >= 1), key=lambda u: -u[1])
    print(f"  {len(players) - len(unmatched)}/{len(players)} matched to balldontlie ids"
          + (f"; unmatched with >=1% rostered: {relevant[:15]}" if relevant else ""))
