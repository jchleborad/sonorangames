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
    function render(result) {
      const box = element();
      if (!box) return;
      if (!result.finalCount) { hide(); return; }
      box.querySelector('[data-weekly-results-total]').textContent = format(result);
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
        const [saved, scores] = await Promise.all([read('getWeeklyCard'), read('getScoreboard')]);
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
        render(result);
        completed = result.remaining === 0;
        // Completed weeks need no background polling; returning to the tab still refreshes.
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

  window.SonoranPicksWeeklyResults = { calculate, format, create };
})();
