/* Read-only weekly results; never updates the editable Picks card. */
(() => {
  'use strict';

  const text = value => String(value == null ? '' : value).trim();
  const team = value => text(value).toUpperCase();
  const score = value => value !== null && value !== undefined && text(value) !== '' &&
    Number.isInteger(Number(value)) && Number(value) >= 0 ? Number(value) : null;

  function calculate(savedCard, scoreboard) {
    if (!savedCard || savedCard.ok !== true || !scoreboard || scoreboard.ok !== true ||
        Number(savedCard.season) !== Number(scoreboard.season) ||
        Number(savedCard.week) !== Number(scoreboard.week) ||
        !Array.isArray(savedCard.games) || !savedCard.games.length ||
        !Array.isArray(scoreboard.games) || savedCard.games.length !== scoreboard.games.length) {
      throw new Error('Results context is incomplete.');
    }

    const games = new Map();
    for (const game of scoreboard.games) {
      const id = text(game && game.game_id);
      if (!id || games.has(id)) throw new Error('Invalid score game.');
      games.set(id, game);
    }

    const seen = new Set();
    const result = { wins: 0, losses: 0, ties: 0, remaining: 0, finalCount: 0 };
    for (const pick of savedCard.games) {
      const id = text(pick && pick.game_id);
      const game = games.get(id);
      if (!game || seen.has(id)) throw new Error('Missing or duplicate game.');
      seen.add(id);
      const away = team(game.away_abbr);
      const home = team(game.home_abbr);
      const selected = team(pick.pick_team);
      if (!away || !home || away === home || away !== team(pick.away_abbr) ||
          home !== team(pick.home_abbr) || (selected && selected !== away && selected !== home)) {
        throw new Error('Team mismatch.');
      }

      const phase = text(game.phase).toLowerCase();
      if (phase === 'live' || phase === 'upcoming') {
        result.remaining += 1;
        continue;
      }
      if (phase !== 'final') throw new Error('Unknown game state.');
      const awayScore = score(game.away_score);
      const homeScore = score(game.home_score);
      if (awayScore === null || homeScore === null) throw new Error('Final score unavailable.');
      const winner = awayScore === homeScore ? '' : awayScore > homeScore ? away : home;
      const publishedWinner = team(game.winner);
      if (publishedWinner && publishedWinner !== winner &&
          !(awayScore === homeScore && ['TIE', 'T'].includes(publishedWinner))) {
        throw new Error('Conflicting final result.');
      }

      result.finalCount += 1;
      if (!selected) result.losses += 1;
      else if (awayScore === homeScore) result.ties += 1;
      else if (selected === winner) result.wins += 1;
      else result.losses += 1;
    }
    return result;
  }

  function format(result) {
    const parts = [
      `${result.wins} ${result.wins === 1 ? 'win' : 'wins'}`,
      `${result.losses} ${result.losses === 1 ? 'loss' : 'losses'}`
    ];
    if (result.ties) parts.push(`${result.ties} ${result.ties === 1 ? 'tie' : 'ties'}`);
    parts.push(`${result.remaining} remaining`);
    return `This week: ${parts.join(' · ')}`;
  }

  // Match the Player Scoreboard: correct-pick competition ranks while live,
  // then published ranks once the whole week has been graded.
  function weeklyRank(saved, scores, reveal, official, result) {
    const id = text(saved.player && saved.player.player_id);
    const sameWeek = payload => payload && payload.ok === true &&
      Number(payload.season) === Number(scores.season) && Number(payload.week) === Number(scores.week);
    if (!id) throw new Error('Player missing.');
    if (!result.remaining && sameWeek(official) && Array.isArray(official.players) &&
        official.players.length > 0 && Number(official.player_count) === official.players.length) {
      const ids = new Set();
      for (const row of official.players) {
        if (!text(row.player_id) || ids.has(text(row.player_id)) ||
            !Number.isInteger(row.rank) || row.rank < 1 ||
            ![row.correct, row.incorrect, row.ties, row.pending].every(n => Number.isInteger(n) && n >= 0) ||
            row.pending !== 0 || row.correct + row.incorrect + row.ties !== scores.games.length ||
            typeof row.week_win !== 'boolean') throw new Error('Invalid official ranks.');
        ids.add(text(row.player_id));
      }
      const winners = official.players.filter(row => row.week_win);
      const own = official.players.find(row => text(row.player_id) === id);
      if (!winners.length || winners.some(row => row.rank !== 1) || !own ||
          own.correct !== result.wins || own.incorrect !== result.losses || own.ties !== result.ties) {
        throw new Error('Official results do not match current scores.');
      }
      return {label: `${official.players.filter(row => row.rank === own.rank).length > 1 ? 'T' : ''}${own.rank}`, official: true};
    }
    if (!sameWeek(reveal) || !Array.isArray(reveal.games)) throw new Error('Rank data unavailable.');
    const games = new Map();
    const players = new Map();
    for (const game of reveal.games) {
      const gameId = text(game.game_id);
      if (!gameId || games.has(gameId)) throw new Error('Duplicate rank game.');
      games.set(gameId, game);
      if (game.revealed !== true || !Array.isArray(game.picks)) continue;
      for (const pick of game.picks) {
        const name = text(pick.player_name);
        const playerId = text(pick.player_id);
        if (!name) continue;
        const key = playerId ? `id:${playerId}` : `name:${name.toLowerCase()}`;
        if (!players.has(key)) players.set(key, {id: playerId, name, correct: 0});
      }
    }
    if (!players.has(`id:${id}`)) throw new Error('Player absent from rank data.');
    for (const game of scores.games) {
      if (text(game.phase).toLowerCase() !== 'final') continue;
      const revealed = games.get(text(game.game_id));
      if (!revealed || revealed.revealed !== true || !Array.isArray(revealed.picks)) {
        throw new Error('Completed game picks unavailable.');
      }
      const away = score(game.away_score), home = score(game.home_score);
      const winner = away === home ? '' : away > home ? team(game.away_abbr) : team(game.home_abbr);
      for (const player of players.values()) {
        const matches = revealed.picks.filter(pick => player.id && text(pick.player_id)
          ? text(pick.player_id) === player.id
          : text(pick.player_name).toLowerCase() === player.name.toLowerCase());
        if (matches.length > 1) throw new Error('Duplicate player pick.');
        const chosen = team(matches[0] && matches[0].pick_team);
        if (chosen && ![team(game.away_abbr), team(game.home_abbr)].includes(chosen)) {
          throw new Error('Invalid rank pick.');
        }
        if (winner && chosen === winner) player.correct += 1;
      }
      const ownPick = revealed.picks.find(pick => text(pick.player_id) === id);
      const savedPick = saved.games.find(pick => text(pick.game_id) === text(game.game_id));
      if (team(ownPick && ownPick.pick_team) !== team(savedPick && savedPick.pick_team)) {
        throw new Error('Rank snapshot differs from saved picks.');
      }
    }
    const own = players.get(`id:${id}`);
    if (own.correct !== result.wins) throw new Error('Rank total mismatch.');
    const rows = [...players.values()];
    const rank = 1 + rows.filter(row => row.correct > own.correct).length;
    return {label: `${rows.filter(row => row.correct === own.correct).length > 1 ? 'T' : ''}${rank}`, official: false};
  }

  function create(options) {
    const initial = options.card;
    let timer = null;
    let running = false;
    let queued = false;
    let revision = 0;
    let visibleBefore = false;
    let stopped = false;
    let completed = false;

    const element = () => document.querySelector('[data-weekly-results]');
    function hide() {
      const box = element();
      if (box) box.hidden = true;
    }
    function render(result, rank) {
      const box = element();
      if (!box) return;
      if (!result.finalCount) { hide(); return; }
      const total = box.querySelector('[data-weekly-results-total]');
      total.textContent = format(result);
      const rankText = document.createElement('span');
      rankText.className = 'picks-weekly-rank';
      rankText.textContent = `Weekly rank: ${rank ? rank.label : 'unavailable'}`;
      total.appendChild(rankText);
      box.classList.remove('is-unavailable');
      box.hidden = false;
      visibleBefore = true;
    }

    async function read(action) {
      const url = new URL(options.apiUrl);
      url.searchParams.set('action', action);
      url.searchParams.set('api_version', options.apiVersion);
      url.searchParams.set('competition_id', options.competitionId);
      url.searchParams.set('season', String(initial.season));
      url.searchParams.set('week', String(initial.week));
      if (action === 'getWeeklyCard') url.searchParams.set('player_token', options.playerToken);
      const controller = new AbortController();
      const timeout = window.setTimeout(() => controller.abort(), 20000);
      try {
        const response = await fetch(url.toString(), {
          method: 'GET', cache: 'no-store', redirect: 'follow', signal: controller.signal
        });
        if (!response.ok) throw new Error('Results request failed.');
        return await response.json();
      } finally { window.clearTimeout(timeout); }
    }

    function schedule() {
      if (timer) window.clearTimeout(timer);
      timer = null;
      if (!stopped && !completed && !document.hidden) timer = window.setTimeout(refresh, 120000);
    }

    async function refresh() {
      if (stopped || document.hidden) return;
      if (running) { queued = true; return; }
      if (timer) window.clearTimeout(timer);
      running = true;
      queued = false;
      const requestRevision = revision;
      try {
        const [saved, scores, reveal] = await Promise.all([
          read('getWeeklyCard'), read('getScoreboard'), read('getWhoPickedWho').catch(() => null)
        ]);
        if (stopped || requestRevision !== revision) return;
        if (!saved || Number(saved.season) !== Number(initial.season) ||
            Number(saved.week) !== Number(initial.week)) {
          hide();
          stopped = true;
          return;
        }
        if (!saved.player || text(saved.player.player_id) !== text(initial.player.player_id)) {
          throw new Error('Player context changed.');
        }
        const result = calculate(saved, scores);
        let official = null;
        if (result.finalCount && !result.remaining) official = await read('getWeeklyResults').catch(() => null);
        if (stopped || requestRevision !== revision) return;
        let rank = null;
        if (result.finalCount) {
          try { rank = weeklyRank(saved, scores, reveal, official, result); }
          catch (error) { /* Keep valid personal results when rank data cannot be verified. */ }
        }
        render(result, rank);
        completed = result.remaining === 0 && !!rank && rank.official;
        // Keep polling after the last final until official ranks are available.
        if (!result.remaining) return;
      } catch (error) {
        if (!stopped && requestRevision === revision) {
          const box = element();
          if (box && visibleBefore) {
            box.querySelector('[data-weekly-results-total]').textContent = 'Results temporarily unavailable.';
            box.classList.add('is-unavailable');
            box.hidden = false;
          } else hide();
        }
      } finally {
        running = false;
        if (queued && !stopped) { queued = false; refresh(); }
        else schedule();
      }
    }

    function onVisibility() {
      if (document.hidden) { if (timer) window.clearTimeout(timer); timer = null; }
      else refresh();
    }
    document.addEventListener('visibilitychange', onVisibility);
    return {
      refreshAfterSave() { revision += 1; refresh(); },
      start: refresh,
      stop() {
        stopped = true;
        revision += 1;
        if (timer) window.clearTimeout(timer);
        document.removeEventListener('visibilitychange', onVisibility);
      }
    };
  }

  window.SonoranPicksWeeklyResults = { calculate, format, weeklyRank, create };
})();

