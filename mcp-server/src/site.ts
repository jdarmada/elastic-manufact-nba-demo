// Single-page public fantasy site. Plain HTML/CSS/JS, no external assets.
// All dynamic values are rendered with textContent (never innerHTML) to stay XSS-safe.
export const SITE_HTML = String.raw`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Hoops Edge · NBA fantasy breakouts, powered by Elasticsearch</title>
<meta name="description" content="Daily NBA fantasy breakout candidates from injury reports and projected lineups, ESPN roster trends, next-game projections, and an MCP server for your AI assistant.">
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 100 100%22%3E%3Ccircle cx=%2250%22 cy=%2250%22 r=%2246%22 fill=%22%23ff7a1a%22/%3E%3C/svg%3E">
<style>
  :root {
    --bg: #0b0f17; --panel: #121826; --panel2: #182033; --line: #243049;
    --text: #e7ecf5; --muted: #8b97ad; --accent: #ff7a1a; --accent2: #36c2b4;
    --good: #3ddc84; --bad: #ff5d6c; --warn: #ffc24b;
    --radius: 14px;
    font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--bg); color: var(--text); line-height: 1.45; }
  a { color: var(--accent2); }
  header.top { position: sticky; top: 0; z-index: 10; background: rgba(11,15,23,.92); backdrop-filter: blur(8px); border-bottom: 1px solid var(--line); }
  .wrap { max-width: 1180px; margin: 0 auto; padding: 0 20px; }
  .bar { display: flex; align-items: center; gap: 24px; height: 60px; }
  .brand { font-weight: 800; letter-spacing: .3px; font-size: 18px; display: flex; align-items: center; gap: 10px; }
  .brand .ball { width: 22px; height: 22px; border-radius: 50%; background: radial-gradient(circle at 35% 35%, #ffa15c, var(--accent) 60%, #c4540a); box-shadow: 0 0 0 2px #0002 inset; }
  nav { display: flex; gap: 18px; font-size: 14px; }
  nav a { color: var(--muted); text-decoration: none; }
  nav a:hover { color: var(--text); }
  .hero { padding: 40px 0 18px; }
  .hero h1 { margin: 0 0 8px; font-size: clamp(26px, 4vw, 40px); line-height: 1.1; }
  .hero p { margin: 0; color: var(--muted); max-width: 760px; }
  section { padding: 26px 0; }
  h2 { margin: 0 0 4px; font-size: 22px; }
  .sub { color: var(--muted); margin: 0 0 16px; font-size: 14px; }
  .panel { background: var(--panel); border: 1px solid var(--line); border-radius: var(--radius); padding: 16px; }
  .controls { display: flex; flex-wrap: wrap; gap: 18px 28px; align-items: center; margin-bottom: 16px; }
  .ctl { display: flex; flex-direction: column; gap: 6px; font-size: 13px; color: var(--muted); }
  select, input[type=text] { background: var(--panel2); color: var(--text); border: 1px solid var(--line); border-radius: 10px; padding: 9px 11px; font-size: 14px; }
  .chips { display: flex; gap: 6px; flex-wrap: wrap; }
  .chip { background: var(--panel2); border: 1px solid var(--line); color: var(--muted); border-radius: 999px; padding: 6px 12px; font-size: 13px; cursor: pointer; }
  .chip[aria-pressed=true] { background: var(--accent); color: #111; border-color: var(--accent); font-weight: 700; }
  button.primary { background: var(--accent); color: #111; border: 0; border-radius: 10px; padding: 10px 16px; font-weight: 700; cursor: pointer; font-size: 14px; }
  button.primary:disabled { opacity: .6; cursor: progress; }
  /* dual range slider */
  .range { position: relative; width: 260px; height: 28px; }
  .range input[type=range] { position: absolute; left: 0; top: 6px; width: 100%; pointer-events: none; -webkit-appearance: none; appearance: none; background: transparent; margin: 0; }
  .range input[type=range]::-webkit-slider-thumb { pointer-events: auto; -webkit-appearance: none; width: 18px; height: 18px; border-radius: 50%; background: var(--accent); border: 2px solid #111; cursor: pointer; position: relative; z-index: 2; }
  .range input[type=range]::-moz-range-thumb { pointer-events: auto; width: 16px; height: 16px; border-radius: 50%; background: var(--accent); border: 2px solid #111; cursor: pointer; }
  .range .track { position: absolute; left: 0; right: 0; top: 13px; height: 4px; border-radius: 4px; background: var(--line); }
  .range .fill { position: absolute; top: 13px; height: 4px; border-radius: 4px; background: var(--accent); }
  .rangeLabel { color: var(--text); font-weight: 700; }
  .layout { display: grid; grid-template-columns: 1fr 300px; gap: 18px; }
  @media (max-width: 900px) { .layout { grid-template-columns: 1fr; } nav { display: none; } }
  .cards { display: grid; gap: 12px; }
  .card { background: var(--panel); border: 1px solid var(--line); border-radius: var(--radius); padding: 14px 16px; display: grid; grid-template-columns: 1fr auto; gap: 6px 16px; }
  .card .name { font-weight: 800; font-size: 17px; }
  .meta { color: var(--muted); font-size: 13px; display: flex; flex-wrap: wrap; gap: 6px 12px; align-items: center; }
  .pos { background: var(--panel2); border: 1px solid var(--line); border-radius: 6px; padding: 1px 6px; font-size: 11px; color: var(--text); }
  .proj { text-align: right; }
  .proj .big { font-size: 26px; font-weight: 800; }
  .proj .gain { color: var(--good); font-weight: 700; font-size: 14px; }
  .proj .base { color: var(--muted); font-size: 12px; }
  .reason { grid-column: 1 / -1; font-size: 14px; color: #c9d2e3; }
  .tags { grid-column: 1 / -1; display: flex; flex-wrap: wrap; gap: 6px; }
  .tag { font-size: 12px; border-radius: 999px; padding: 3px 9px; background: #2a1a10; color: #ffb27a; border: 1px solid #4d2a12; }
  .tag.q { background: #2a2410; color: var(--warn); border-color: #4d4112; }
  .tag.lu { background: #0f2622; color: var(--accent2); border-color: #154a43; }
  .own { display: inline-flex; align-items: center; gap: 6px; }
  .own .meter { width: 60px; height: 6px; background: var(--line); border-radius: 6px; overflow: hidden; }
  .own .meter i { display: block; height: 100%; background: var(--accent2); }
  .delta.up { color: var(--good); } .delta.down { color: var(--bad); }
  .side h3 { margin: 0 0 10px; font-size: 15px; }
  .side ul { list-style: none; padding: 0; margin: 0; display: grid; gap: 8px; font-size: 13px; }
  .side li { display: flex; justify-content: space-between; gap: 8px; border-bottom: 1px dashed var(--line); padding-bottom: 6px; }
  .side li span:last-child { color: var(--muted); text-align: right; }
  table { width: 100%; border-collapse: collapse; font-size: 14px; }
  th, td { text-align: left; padding: 9px 8px; border-bottom: 1px solid var(--line); }
  th { color: var(--muted); font-weight: 600; font-size: 12px; text-transform: uppercase; letter-spacing: .4px; }
  td.n, th.n { text-align: right; font-variant-numeric: tabular-nums; }
  .empty { color: var(--muted); padding: 22px; text-align: center; border: 1px dashed var(--line); border-radius: var(--radius); }
  .h2h { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; margin-top: 14px; }
  @media (max-width: 700px) { .h2h { grid-template-columns: 1fr; } }
  .pcard h4 { margin: 0 0 2px; font-size: 18px; }
  .pcard .big { font-size: 34px; font-weight: 800; }
  .kv { display: grid; grid-template-columns: 1fr auto; gap: 4px 12px; font-size: 13px; color: var(--muted); margin-top: 8px; }
  .kv b { color: var(--text); font-weight: 600; text-align: right; }
  .prob { margin-top: 14px; }
  .prob .barwrap { display: flex; height: 12px; border-radius: 12px; overflow: hidden; background: var(--line); }
  .prob .a { background: var(--accent); } .prob .b { background: var(--accent2); }
  .prob .labels { display: flex; justify-content: space-between; font-size: 13px; margin-top: 6px; }
  code, pre { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
  pre { background: #0a0d14; border: 1px solid var(--line); border-radius: 10px; padding: 12px; overflow-x: auto; font-size: 13px; }
  .grid3 { display: grid; grid-template-columns: repeat(3, 1fr); gap: 14px; }
  @media (max-width: 900px) { .grid3 { grid-template-columns: 1fr; } }
  .copy { display: flex; gap: 8px; align-items: center; }
  .copy code { background: var(--panel2); border: 1px solid var(--line); padding: 9px 11px; border-radius: 10px; flex: 1; overflow-x: auto; white-space: nowrap; }
  button.ghost { background: transparent; border: 1px solid var(--line); color: var(--text); border-radius: 10px; padding: 9px 12px; cursor: pointer; }
  footer { color: var(--muted); font-size: 12px; padding: 30px 0 50px; border-top: 1px solid var(--line); margin-top: 20px; }
  .spinner { color: var(--muted); padding: 20px 0; }
  .err { color: var(--bad); }
</style>
</head>
<body>
<header class="top">
  <div class="wrap bar">
    <div class="brand"><span class="ball" aria-hidden="true"></span>Hoops Edge</div>
    <nav>
      <a href="#pop">Could pop</a>
      <a href="#trending">Trending</a>
      <a href="#h2h">Next game</a>
      <a href="#mcp">Use with AI</a>
    </nav>
  </div>
</header>

<main class="wrap">
  <div class="hero">
    <h1>Find tonight's fantasy breakouts before your league does.</h1>
    <p>Injury reports, projected lineups and every box score of the season, crunched in Elasticsearch. When a starter sits, we look at how each teammate has actually produced without him, adjust for the matchup, and line it up against ESPN roster percentage so you can spot the waiver-wire gems.</p>
  </div>

  <section id="pop">
    <h2>Could pop 🔥</h2>
    <p class="sub">Players whose role grows on this slate because a teammate is out, questionable or missing from the projected lineup. Fantasy points use ESPN default points scoring.</p>
    <div class="panel controls">
      <label class="ctl">Slate
        <select id="date"></select>
      </label>
      <div class="ctl">ESPN % rostered: <span class="rangeLabel" id="ownLabel">0–100%</span>
        <div class="range">
          <div class="track"></div><div class="fill" id="ownFill"></div>
          <input type="range" id="ownMin" min="0" max="100" step="1" value="0" aria-label="Minimum % rostered">
          <input type="range" id="ownMax" min="0" max="100" step="1" value="100" aria-label="Maximum % rostered">
        </div>
      </div>
      <div class="ctl">Position
        <div class="chips" id="posChips"></div>
      </div>
      <label class="ctl">Sort
        <select id="sort">
          <option value="gain">Biggest boost</option>
          <option value="proj">Highest projection</option>
          <option value="own">Least rostered</option>
        </select>
      </label>
    </div>
    <div class="layout">
      <div>
        <div class="cards" id="popCards"><div class="spinner">Loading…</div></div>
      </div>
      <aside class="panel side">
        <h3>Key absences</h3>
        <ul id="absences"></ul>
        <h3 style="margin-top:18px">Games</h3>
        <ul id="games"></ul>
      </aside>
    </div>
  </section>

  <section id="trending">
    <h2>Trending on ESPN</h2>
    <p class="sub">Biggest 7-day moves in % rostered across ESPN leagues, with fantasy points from box scores. Uses the same % rostered filter as above.</p>
    <div class="controls">
      <div class="chips" id="trendChips"></div>
    </div>
    <div class="panel" style="overflow-x:auto"><table>
      <thead><tr><th>Player</th><th>Pos</th><th class="n">% Rost</th><th class="n">7d Δ</th><th class="n">Season FP</th><th class="n">Last 5 FP</th><th class="n">Min</th><th>Status</th></tr></thead>
      <tbody id="trendBody"><tr><td colspan="8" class="spinner">Loading…</td></tr></tbody>
    </table></div>
  </section>

  <section id="h2h">
    <h2>Who has the bigger next game?</h2>
    <p class="sub">Projections for each player's next scheduled game: recent form, season average, history vs that opponent, opponent defense, home/away, rest and the injury report.</p>
    <form class="panel controls" id="h2hForm" autocomplete="off">
      <label class="ctl">Player A <input type="text" id="pa" list="plist" placeholder="e.g. LeBron" required minlength="2" maxlength="60"></label>
      <label class="ctl">Player B <input type="text" id="pb" list="plist" placeholder="e.g. Steph Curry" maxlength="60"></label>
      <label class="ctl">Stat
        <select id="stat">
          <option value="pts">Points</option><option value="reb">Rebounds</option><option value="ast">Assists</option>
          <option value="pra">Pts+Reb+Ast</option><option value="fg3m">Threes</option><option value="stl">Steals</option><option value="blk">Blocks</option>
        </select>
      </label>
      <button class="primary" id="h2hBtn" type="submit">Project</button>
      <datalist id="plist"></datalist>
    </form>
    <div id="h2hOut"></div>
  </section>

  <section id="mcp">
    <h2>Use it from your AI assistant</h2>
    <p class="sub">Everything on this page is also an MCP server (built with mcp-use, hosted on Manufact). Connect it to Claude, ChatGPT, Cursor or VS Code and ask things like “who could pop tonight under 30% rostered?” or “who scores more next game, LeBron or Steph?”.</p>
    <div class="panel">
      <div class="copy"><code id="mcpUrl"></code><button class="ghost" id="copyBtn" type="button">Copy</button></div>
      <div class="grid3" style="margin-top:14px">
        <div><h3 style="margin:0 0 6px;font-size:15px">Claude</h3><p class="sub" style="margin:0">Settings → Connectors → Add custom connector → paste the URL.</p></div>
        <div><h3 style="margin:0 0 6px;font-size:15px">ChatGPT</h3><p class="sub" style="margin:0">Settings → Apps &amp; Connectors → Developer mode → Create → paste the URL.</p></div>
        <div><h3 style="margin:0 0 6px;font-size:15px">Claude Code / Cursor</h3><pre id="cliSnippet"></pre></div>
      </div>
      <p class="sub" style="margin:12px 0 0">Tools include <code>could_pop</code>, <code>fantasy_trending</code>, <code>predict_next_game</code>, <code>compare_players</code>, <code>player_vs_team</code>, <code>upcoming_schedule</code>, <code>head_to_head</code> and hybrid search over recent NBA news.</p>
    </div>
  </section>

  <footer>
    Built with <a href="https://www.elastic.co/elasticsearch" rel="noopener">Elasticsearch</a> and <a href="https://manufact.com" rel="noopener">Manufact / mcp-use</a>.
    Stats and injury data: balldontlie. Roster percentages: ESPN public fantasy data (unofficial, refreshed hourly on game days). Fantasy points use ESPN default points scoring.
    Projections are statistical estimates for fun, not betting advice. Not affiliated with the NBA or ESPN.
  </footer>
</main>

<script>
(function () {
  "use strict";
  var $ = function (id) { return document.getElementById(id); };
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = String(text);
    return n;
  }
  function clear(n) { while (n.firstChild) n.removeChild(n.firstChild); }
  function fmt(v, d) { return v == null ? "–" : Number(v).toFixed(d == null ? 1 : d); }
  function getJSON(url) {
    return fetch(url, { headers: { accept: "application/json" } }).then(function (r) {
      return r.json().then(function (b) { if (!r.ok) throw new Error(b && b.error || "Request failed"); return b; });
    });
  }
  function timeET(iso) {
    if (!iso) return "TBD";
    try { return new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }); } catch (e) { return ""; }
  }
  function dayLabel(d) {
    var dt = new Date(d + "T12:00:00");
    return dt.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });
  }

  // ---------------- state
  var state = { min: 0, max: 100, pos: "ALL", sort: "gain", data: null, trendDir: "adds" };

  // ---------------- rostered slider
  var ownMin = $("ownMin"), ownMax = $("ownMax");
  function syncRange() {
    var a = Number(ownMin.value), b = Number(ownMax.value);
    if (a > b) { if (this === ownMin) { ownMin.value = b; a = b; } else { ownMax.value = a; b = a; } }
    state.min = a; state.max = b;
    $("ownLabel").textContent = a + "–" + b + "%";
    var fill = $("ownFill"); fill.style.left = a + "%"; fill.style.width = (b - a) + "%";
    renderPop();
  }
  ownMin.addEventListener("input", syncRange);
  ownMax.addEventListener("input", syncRange);
  ownMin.addEventListener("change", loadTrending);
  ownMax.addEventListener("change", loadTrending);
  syncRange.call(ownMax);

  // ---------------- position chips
  ["ALL", "PG", "SG", "SF", "PF", "C"].forEach(function (p) {
    var b = el("button", "chip", p === "ALL" ? "All" : p);
    b.type = "button"; b.setAttribute("aria-pressed", p === "ALL" ? "true" : "false");
    b.addEventListener("click", function () {
      state.pos = p;
      Array.prototype.forEach.call($("posChips").children, function (c) { c.setAttribute("aria-pressed", c === b ? "true" : "false"); });
      renderPop(); loadTrending();
    });
    $("posChips").appendChild(b);
  });
  $("sort").addEventListener("change", function () { state.sort = this.value; renderPop(); });

  // ---------------- could pop
  function loadSlates() {
    return getJSON("/api/slates").then(function (slates) {
      var sel = $("date"); clear(sel);
      slates.forEach(function (s) {
        var o = el("option", null, dayLabel(s.date) + " · " + s.games + " game" + (s.games === 1 ? "" : "s"));
        o.value = s.date; sel.appendChild(o);
      });
      if (!slates.length) { var o = el("option", null, "No upcoming games"); o.value = ""; sel.appendChild(o); }
    }).catch(function () {});
  }
  $("date").addEventListener("change", loadPop);

  function loadPop() {
    var cards = $("popCards"); clear(cards); cards.appendChild(el("div", "spinner", "Crunching box scores…"));
    var d = $("date").value;
    getJSON("/api/could-pop" + (d ? "?date=" + encodeURIComponent(d) : "")).then(function (data) {
      state.data = data;
      if (data.date && $("date").value !== data.date) $("date").value = data.date;
      renderPop(); renderSide();
    }).catch(function (e) { clear(cards); cards.appendChild(el("div", "empty err", e.message)); });
  }

  function matchesPos(c) { return state.pos === "ALL" || c.position === state.pos || (c.eligible_positions || []).indexOf(state.pos) >= 0; }

  function renderPop() {
    var cards = $("popCards"); if (!state.data) return; clear(cards);
    var list = state.data.candidates.filter(function (c) {
      var o = c.percent_owned == null ? 0 : c.percent_owned;
      return o >= state.min && o <= state.max && matchesPos(c);
    });
    list.sort(function (a, b) {
      if (state.sort === "proj") return b.projected_fpts - a.projected_fpts;
      if (state.sort === "own") return (a.percent_owned || 0) - (b.percent_owned || 0);
      return b.gain - a.gain;
    });
    if (!list.length) {
      cards.appendChild(el("div", "empty", state.data.candidates.length ? "No candidates match these filters. Try widening the % rostered range." : "No breakout spots found for this slate yet. Injury reports and projected lineups fill in closer to tip-off."));
      return;
    }
    list.slice(0, 40).forEach(function (c) { cards.appendChild(popCard(c)); });
  }

  function popCard(c) {
    var card = el("article", "card");
    var left = el("div");
    left.appendChild(el("div", "name", c.player_name));
    var meta = el("div", "meta");
    meta.appendChild(el("span", null, c.team + (c.home ? " vs " : " @ ") + c.opponent + " · " + timeET(c.game_time)));
    (c.eligible_positions && c.eligible_positions.length ? c.eligible_positions : [c.position]).forEach(function (p) { if (p) meta.appendChild(el("span", "pos", p)); });
    var own = el("span", "own");
    var m = el("span", "meter"); var i = el("i"); i.style.width = Math.min(100, c.percent_owned || 0) + "%"; m.appendChild(i);
    own.appendChild(m); own.appendChild(el("span", null, fmt(c.percent_owned, 1) + "% rostered"));
    meta.appendChild(own);
    if (c.percent_change) {
      var up = c.percent_change > 0;
      meta.appendChild(el("span", "delta " + (up ? "up" : "down"), (up ? "▲ " : "▼ ") + fmt(Math.abs(c.percent_change), 1) + " (7d)"));
    }
    if (c.projected_starter) meta.appendChild(el("span", "tag lu", "projected starter"));
    if (c.own_status) meta.appendChild(el("span", "tag q", c.own_status));
    left.appendChild(meta);
    card.appendChild(left);

    var right = el("div", "proj");
    right.appendChild(el("div", "big", fmt(c.projected_fpts)));
    right.appendChild(el("div", "gain", "+" + fmt(c.gain) + " FP"));
    right.appendChild(el("div", "base", "season " + fmt(c.season_fpts) + " FP · " + fmt(c.season_min, 0) + " min"));
    card.appendChild(right);

    var tags = el("div", "tags");
    (c.triggers || []).slice(0, 4).forEach(function (t) {
      var q = /day|question|probable/i.test(t.status);
      var lu = t.source === "projected lineup";
      tags.appendChild(el("span", "tag" + (q ? " q" : lu ? " lu" : ""), t.player_name + " · " + t.status));
    });
    if (c.opponent_fpts_rank) {
      var r = c.opponent_fpts_rank, kind = r <= 10 ? "soft" : r >= 21 ? "tough" : "neutral";
      var mt = el("span", "tag " + (kind === "tough" ? "q" : "lu"), kind + " matchup (" + c.opponent + " #" + r + " in FP allowed)");
      mt.title = "Rank 1 = allows the most fantasy points per game";
      tags.appendChild(mt);
    }
    card.appendChild(tags);
    card.appendChild(el("p", "reason", c.reason));
    return card;
  }

  function renderSide() {
    var ab = $("absences"), gm = $("games"); clear(ab); clear(gm);
    var d = state.data;
    if (!d.absences.length) ab.appendChild(el("li", null, "None reported yet"));
    d.absences.forEach(function (a) {
      var li = el("li"); li.appendChild(el("span", null, a.player_name + " (" + a.team + ")")); li.appendChild(el("span", null, a.status)); ab.appendChild(li);
    });
    d.games.forEach(function (g) {
      var li = el("li"); li.appendChild(el("span", null, g.matchup));
      var statuses = Object.keys(g.lineup_status).map(function (k) { return g.lineup_status[k]; });
      var lu = statuses.indexOf("confirmed") >= 0 ? "lineups confirmed" : statuses.indexOf("expected") >= 0 ? "lineups projected" : "";
      li.appendChild(el("span", null, timeET(g.datetime) + (lu ? " · " + lu : ""))); gm.appendChild(li);
    });
  }

  // ---------------- trending
  ["adds", "drops"].forEach(function (dname) {
    var b = el("button", "chip", dname === "adds" ? "Most added" : "Most dropped");
    b.type = "button"; b.setAttribute("aria-pressed", dname === "adds" ? "true" : "false");
    b.addEventListener("click", function () {
      state.trendDir = dname;
      Array.prototype.forEach.call($("trendChips").children, function (c) { c.setAttribute("aria-pressed", c === b ? "true" : "false"); });
      loadTrending();
    });
    $("trendChips").appendChild(b);
  });

  function loadTrending() {
    var qs = "direction=" + state.trendDir + "&min_owned=" + state.min + "&max_owned=" + state.max + (state.pos !== "ALL" ? "&position=" + state.pos : "");
    var body = $("trendBody");
    getJSON("/api/trending?" + qs).then(function (d) {
      clear(body);
      if (!d.players.length) { var tr = el("tr"); var td = el("td", "spinner", "No movers in this range."); td.colSpan = 8; tr.appendChild(td); body.appendChild(tr); return; }
      d.players.forEach(function (p) {
        var tr = el("tr");
        var name = el("td"); name.appendChild(el("b", null, p.player_name)); name.appendChild(el("span", "meta", " " + (p.team || ""))); tr.appendChild(name);
        tr.appendChild(el("td", null, (p.eligible_positions || []).join("/") || p.position || ""));
        tr.appendChild(el("td", "n", fmt(p.percent_owned)));
        var up = p.percent_change > 0;
        tr.appendChild(el("td", "n delta " + (up ? "up" : "down"), (up ? "+" : "") + fmt(p.percent_change)));
        tr.appendChild(el("td", "n", p.season ? fmt(p.season.fpts) : "–"));
        tr.appendChild(el("td", "n", p.season ? fmt(p.season.last5_fpts) : "–"));
        tr.appendChild(el("td", "n", p.season ? fmt(p.season.min, 0) : "–"));
        tr.appendChild(el("td", null, p.espn_injury_status && p.espn_injury_status !== "ACTIVE" ? p.espn_injury_status.replace(/_/g, " ").toLowerCase() : ""));
        body.appendChild(tr);
      });
    }).catch(function (e) { clear(body); var tr = el("tr"); var td = el("td", "err", e.message); td.colSpan = 8; tr.appendChild(td); body.appendChild(tr); });
  }

  // ---------------- next game head-to-head
  var acTimer = null;
  function autocomplete() {
    var v = this.value.trim(); clearTimeout(acTimer);
    if (v.length < 2) return;
    acTimer = setTimeout(function () {
      getJSON("/api/players?q=" + encodeURIComponent(v)).then(function (ps) {
        var dl = $("plist"); clear(dl);
        ps.forEach(function (p) { var o = el("option"); o.value = p.name; o.label = [p.team, p.position].filter(Boolean).join(" · "); dl.appendChild(o); });
      }).catch(function () {});
    }, 200);
  }
  $("pa").addEventListener("input", autocomplete);
  $("pb").addEventListener("input", autocomplete);

  var STAT_LABEL = { pts: "points", reb: "rebounds", ast: "assists", pra: "pts+reb+ast", fg3m: "threes", stl: "steals", blk: "blocks" };
  $("h2hForm").addEventListener("submit", function (ev) {
    ev.preventDefault();
    var out = $("h2hOut"), btn = $("h2hBtn"); clear(out); btn.disabled = true;
    out.appendChild(el("div", "spinner", "Projecting…"));
    var qs = "a=" + encodeURIComponent($("pa").value) + "&b=" + encodeURIComponent($("pb").value) + "&stat=" + $("stat").value;
    getJSON("/api/predict?" + qs).then(function (d) {
      clear(out);
      var grid = el("div", "h2h");
      grid.appendChild(projCard(d.a, d.stat));
      if (d.b) grid.appendChild(projCard(d.b, d.stat));
      out.appendChild(grid);
      if (d.b && d.probability_a_higher != null) {
        var pa = Math.round(d.probability_a_higher * 100);
        var box = el("div", "panel prob");
        box.appendChild(el("div", null, "Chance of more " + STAT_LABEL[d.stat]));
        var bw = el("div", "barwrap"); var a = el("div", "a"); a.style.width = pa + "%"; var b = el("div", "b"); b.style.width = (100 - pa) + "%";
        bw.appendChild(a); bw.appendChild(b); box.appendChild(bw);
        var lb = el("div", "labels"); lb.appendChild(el("span", null, d.a.player + " " + pa + "%")); lb.appendChild(el("span", null, (100 - pa) + "% " + d.b.player));
        box.appendChild(lb); out.appendChild(box);
      }
    }).catch(function (e) { clear(out); out.appendChild(el("div", "empty err", e.message)); })
      .then(function () { btn.disabled = false; });
  });

  function projCard(p, stat) {
    var c = el("div", "panel pcard");
    c.appendChild(el("h4", null, p.player));
    var g = p.next_game;
    c.appendChild(el("div", "meta", g ? (p.team + (g.home ? " vs " : " @ ") + g.opponent + " · " + dayLabel(g.date) + " " + timeET(g.datetime)) : (p.note || "No upcoming game")));
    c.appendChild(el("div", "big", p.projection == null ? "–" : fmt(p.projection)));
    c.appendChild(el("div", "meta", STAT_LABEL[stat] + (p.range ? " · range " + fmt(p.range[0]) + "–" + fmt(p.range[1]) : "")));
    if (p.injury) c.appendChild(el("div", "tag" + (p.likely_out ? "" : " q"), "Injury report: " + p.injury.status));
    var kv = el("div", "kv"), comp = p.components || {};
    [["Last 10 avg", fmt(comp.last_10_avg)], ["Season avg", fmt(comp.season_avg) + " (" + comp.season_games + " g)"],
     ["Vs " + (g ? g.opponent : "opponent"), comp.vs_opponent_games ? fmt(comp.vs_opponent_avg) + " (" + comp.vs_opponent_games + " g)" : "–"],
     ["Opp. defense rank", comp.opponent_defense_rank ? "#" + comp.opponent_defense_rank + " of 30" : "–"],
     ["Back-to-back", comp.back_to_back ? "yes" : "no"]].forEach(function (r) { kv.appendChild(el("span", null, r[0])); kv.appendChild(el("b", null, r[1])); });
    c.appendChild(kv);
    return c;
  }

  // ---------------- MCP connect
  var url = location.origin + "/mcp";
  $("mcpUrl").textContent = url;
  $("cliSnippet").textContent = "claude mcp add --transport http hoops-edge " + url;
  $("copyBtn").addEventListener("click", function () {
    var b = this;
    navigator.clipboard.writeText(url).then(function () { b.textContent = "Copied"; setTimeout(function () { b.textContent = "Copy"; }, 1500); });
  });

  loadSlates().then(loadPop);
  loadTrending();
})();
</script>
</body>
</html>`;
