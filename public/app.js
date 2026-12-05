const $ = (id) => document.getElementById(id);
// Krillion's own share emojis, one per tier; ⬛ is a miss (timed out or never reached).
const labels = { '🌟': 'one in a krillion', '🏮': 'deep cut', '🦑': 'rare', '🐟': 'schooler', '🤡': 'too clever', '🫧': 'plankton', '⬛': 'miss' };
let results = [];
// Ranked days from /api/scores, and today's day from /api/live while it is played.
let scored = [];
let live = null;
let pollTimer = 0;
let showAll = false;
const LIVE_POLL_MS = 30_000;
// Rows shown before the Show All button.
const LIMIT = 15;

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const running = status => status === 'queued' || status === 'running';
// A run of a live day that hasn't finished yet.
const inProgress = r => r.live === true && running(r.status);
// An accepted answer's comparison key (case-insensitive); null for misses.
const answerKey = a => (a.outcome === 'accepted' && a.answer && a.answer.trim() ? a.answer.trim().toLowerCase() : null);
const isPendingAnswer = a => a?.outcome === 'pending';

function slot(emoji, pending) {
  const miss = emoji === '⬛';
  const node = el('span', 'slot' + (pending ? ' pending' : miss ? ' empty' : ''), pending || miss ? '' : emoji);
  node.setAttribute('aria-hidden', 'true');
  return node;
}

const missText = { timed_out: 'timed out', not_reached: 'not reached' };

// Collapse duplicate rejected answers (case-insensitive) while preserving first-seen order.
function collapseWrongAnswers(list) {
  const seen = new Map();
  for (const raw of list || []) {
    const text = String(raw).trim();
    if (!text) continue;
    const key = text.toLowerCase();
    const entry = seen.get(key);
    if (entry) entry.n++;
    else seen.set(key, { text, n: 1 });
  }
  return [...seen.values()];
}

// Nested dropdown listing a prompt's rejected guesses, keeping the expanded row compact by default.
function rejectedDropdown(wrongAnswers, index) {
  const items = collapseWrongAnswers(wrongAnswers);
  const total = items.reduce((sum, x) => sum + x.n, 0);
  if (!total) return null;
  const details = el('details', 'rejected');
  details.dataset.promptIndex = String(index);
  details.append(el('summary', 'rejected-toggle', `${total} rejected`));
  const list = el('div', 'rejected-list');
  for (const item of items) {
    const pill = el('span', 'rejected-pill');
    pill.append(el('del', 'rejected-guess', item.text));
    if (item.n > 1) pill.append(el('span', 'rejected-count', `×${item.n}`));
    list.append(pill);
  }
  details.append(list);
  return details;
}

// The model's answer to each prompt, shown when the row is expanded.
function answers(result) {
  const list = el('ol', 'answers');
  (result.answers || []).forEach((a, i) => {
    const pending = isPendingAnswer(a);
    const item = el('li', 'answer' + (pending ? ' is-pending' : ''));
    const emoji = result.emojis[i] || '⬛';
    const text = el('div', 'answer-text');
    text.append(el('span', 'prompt', a.prompt));
    const given = pending ? (result.status === 'queued' ? 'waiting to start' : 'still diving…') : a.answer ?? missText[a.outcome] ?? a.outcome;
    text.append(el('span', 'given' + (a.outcome === 'accepted' ? '' : ' missed'), given));
    const tries = a.attempts > 1 ? ` · ${a.attempts} tries` : '';
    const soFar = a.attempts ? ` · ${a.attempts} ${a.attempts === 1 ? 'try' : 'tries'} so far` : '';
    text.append(el('span', 'tier', pending ? `pending${soFar}` : `${labels[emoji] || 'unknown'}${tries}`));
    const rejected = rejectedDropdown(a.wrongAnswers, i);
    if (rejected) text.append(rejected);
    item.append(slot(emoji, pending), text, el('span', 'points', pending ? '…' : `+${a.score}`));
    list.append(item);
  });
  if (!list.children.length) list.append(el('li', 'answer none', 'No answers recorded.'));
  return list;
}

const roundResults = () => results.filter(r => String(r.round) === $('round').value);

// Histogram of the round's scores in 50-point bins (700 is the max).
function renderChart(day) {
  $('chart').hidden = day.length === 0;
  if (!day.length) return;
  const width = 50;
  const bins = Array.from({ length: 14 }, () => []);
  for (const r of day) bins[Math.min(13, Math.floor(r.score / width))].push(r);
  const peak = Math.max(...bins.map(b => b.length));
  const scores = day.map(r => r.score).sort((a, b) => a - b);
  const mid = scores.length >> 1;
  const median = scores.length % 2 ? scores[mid] : Math.round((scores[mid - 1] + scores[mid]) / 2);
  $('chart-stat').textContent = `median ${median} · best ${scores[scores.length - 1]}`;

  const tip = $('chart-tip');
  const reset = () => { tip.innerHTML = '&nbsp;'; };
  $('bars').replaceChildren(...bins.map((bin, i) => {
    const lo = i * width, hi = i === 13 ? 700 : lo + width - 1;
    const text = `${lo}–${hi}: ${bin.length} model${bin.length === 1 ? '' : 's'}`;
    const col = el('div', 'bar' + (bin.length ? '' : ' zero'));
    col.setAttribute('role', 'img');
    col.setAttribute('aria-label', text);
    col.tabIndex = bin.length ? 0 : -1;
    const fill = el('span', 'fill');
    fill.style.height = bin.length ? `${Math.max(4, (bin.length / peak) * 100)}%` : '0';
    col.append(fill);
    const show = () => {
      const names = bin.slice(0, 3).map(r => r.model).join(', ') + (bin.length > 3 ? ` +${bin.length - 3}` : '');
      tip.textContent = bin.length ? `${text} · ${names}` : text;
    };
    col.addEventListener('mouseenter', show);
    col.addEventListener('focus', show);
    col.addEventListener('mouseleave', reset);
    col.addEventListener('blur', reset);
    return col;
  }));
  reset();
}

function showQuestion(item) {
  if (item.classList.contains('shown')) return;
  item.classList.add('shown');
  const prompt = item.querySelector('.pick-prompt');
  prompt.classList.remove('redacted');
  prompt.removeAttribute('aria-label');
  prompt.style.width = '';
  prompt.textContent = item.dataset.prompt;
}

// Back to the redacted bar; an open answer closes with it.
function hideQuestion(item) {
  item.classList.remove('shown');
  item.querySelector('details').open = false;
  const prompt = item.querySelector('.pick-prompt');
  prompt.textContent = '';
  prompt.classList.add('redacted');
  prompt.setAttribute('aria-label', 'Hidden question');
  prompt.style.width = `${Math.min(100, 20 + item.dataset.prompt.length * 0.6)}%`;
}

function setQuestionsButton(showing) {
  const button = $('show-questions');
  button.textContent = showing ? 'Hide questions' : 'Show questions';
  button.setAttribute('aria-pressed', String(showing));
}

// Per prompt, the accepted answer the most models gave (case-insensitive). Misses are skipped.
function renderCommon(day) {
  const prompts = [];
  for (const r of day) {
    (r.answers || []).forEach((a, i) => {
      const p = prompts[i] ??= { prompt: a.prompt, counts: new Map() };
      const key = answerKey(a);
      if (!key) return;
      const entry = p.counts.get(key) ?? { answer: a.answer.trim(), n: 0, emoji: r.emojis[i] };
      entry.n++;
      p.counts.set(key, entry);
    });
  }
  $('common').hidden = prompts.length === 0;
  $('common-note').textContent = `Spoilers for Krillion #${$('round').value}. Click a row to see the question and the answer the most models gave.`;
  setQuestionsButton(false);
  $('picks').replaceChildren(...prompts.map((p, i) => {
    const item = el('li', 'pick');
    const details = el('details');
    const summary = el('summary', 'pick-line');
    // The question stays redacted until the row is opened.
    item.dataset.prompt = p.prompt;
    summary.append(el('span', 'pick-num', `Q${i + 1}`), el('span', 'pick-prompt'), el('span', 'pick-toggle', ''));
    details.addEventListener('toggle', () => { if (details.open) showQuestion(item); });
    details.append(summary);
    const entries = [...p.counts.values()];
    const top = Math.max(0, ...entries.map(e => e.n));
    const body = el('div', 'pick-body');
    if (!top) body.append(el('span', 'given missed', 'No accepted answers.'));
    else {
      const winners = entries.filter(e => e.n === top);
      const total = entries.reduce((sum, e) => sum + e.n, 0);
      for (const w of winners) {
        const row = el('div', 'pick-answer');
        row.append(slot(w.emoji || '⬛'), el('span', 'given', w.answer));
        body.append(row);
      }
      body.append(el('span', 'tier', `${top} of ${total} accepted answers${winners.length > 1 ? ' · tied' : ''}`));
    }
    details.append(body);
    item.append(details);
    hideQuestion(item);
    return item;
  }));
}

const SVG = 'http://www.w3.org/2000/svg';
function svg(tag, attrs, text) {
  const node = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  if (text !== undefined) node.textContent = text;
  return node;
}

// X: score. Y: uniqueness, per accepted answer the share of the other models that didn't give it, averaged.
function renderMap(day) {
  const players = day.filter(r => (r.answers || []).some(answerKey));
  $('map').hidden = players.length < 3;
  if (players.length < 3) return;
  const counts = [];
  for (const r of players) r.answers.forEach((a, i) => {
    const key = answerKey(a);
    if (!key) return;
    counts[i] ??= new Map();
    counts[i].set(key, (counts[i].get(key) ?? 0) + 1);
  });
  const others = players.length - 1;
  const points = players.map(r => {
    const shares = r.answers.flatMap((a, i) => { const key = answerKey(a); return key ? [(counts[i].get(key) - 1) / others] : []; });
    return { r, x: r.score, y: 1 - shares.reduce((s, v) => s + v, 0) / shares.length };
  });
  const skipped = day.length - players.length;
  $('map-note').hidden = skipped === 0;
  $('map-note').textContent = `${skipped} model${skipped === 1 ? '' : 's'} with no accepted answers not shown.`;

  const box = $('plot');
  const width = Math.max(280, box.clientWidth || 900);
  const narrow = width < 600;
  const height = narrow ? 260 : 340;
  const m = { top: 28, right: narrow ? 24 : 40, bottom: 64, left: narrow ? 68 : 80 };
  const xMax = Math.max(100, Math.ceil(Math.max(...points.map(p => p.x)) / 100) * 100);
  const yMax = Math.min(1, Math.ceil(Math.max(...points.map(p => p.y)) * 10 + 1e-9) / 10);
  // Uniqueness bunches near the top, so the axis starts just below the lowest model.
  const yMin = Math.max(0, Math.min(yMax - 0.1, Math.floor(Math.min(...points.map(p => p.y)) * 10 - 1e-9) / 10));
  const sx = v => m.left + (v / xMax) * (width - m.left - m.right);
  const sy = v => height - m.bottom - ((v - yMin) / (yMax - yMin)) * (height - m.top - m.bottom);

  const root = svg('svg', { width, height, viewBox: `0 0 ${width} ${height}`, role: 'img',
    'aria-label': `Scatter plot of ${points.length} models: score against uniqueness of its answers.` });
  const xStep = xMax <= 300 ? 50 : 100;
  for (let v = 0; v <= xMax; v += xStep) {
    root.append(svg('line', { class: 'grid', x1: sx(v), x2: sx(v), y1: m.top, y2: height - m.bottom }));
    if (!narrow || v % (xStep * 2) === 0) root.append(svg('text', { class: 'tick', x: sx(v), y: height - m.bottom + 18, 'text-anchor': 'middle' }, v));
  }
  const yStep = yMax - yMin <= 0.2 ? 0.05 : 0.1;
  for (let v = yMin; v <= yMax + 1e-9; v += yStep) {
    root.append(svg('line', { class: 'grid', x1: m.left, x2: width - m.right, y1: sy(v), y2: sy(v) }));
    root.append(svg('text', { class: 'tick', x: m.left - 8, y: sy(v) + 5, 'text-anchor': 'end' }, `${Math.round(v * 100)}%`));
  }
  root.append(svg('line', { class: 'baseline', x1: m.left, x2: width - m.right, y1: height - m.bottom, y2: height - m.bottom }));
  root.append(svg('text', { class: 'axis-title', x: width - m.right, y: height - 16, 'text-anchor': 'end' }, 'Score →'));
  root.append(svg('text', { class: 'axis-title', x: 0, y: 0, transform: `translate(${narrow ? 18 : 26} ${m.top}) rotate(-90)`, 'text-anchor': 'end' }, 'Uniqueness →'));

  // Models with the same score and agreement share one dot.
  const groups = new Map();
  for (const p of points) {
    const px = Math.round(sx(p.x)), py = Math.round(sy(p.y));
    const g = groups.get(`${px},${py}`) ?? { px, py, list: [] };
    g.list.push(p);
    groups.set(`${px},${py}`, g);
  }
  const dots = [...groups.values()];
  for (const g of dots) {
    g.list.sort((a, b) => b.x - a.x || a.r.model.localeCompare(b.r.model));
    g.node = svg('circle', { class: 'dot', cx: g.px, cy: g.py, r: g.list.length > 1 ? 6 : 4.5 });
    root.append(g.node);
  }
  // Name up to three of the top scorers, skipping any label that would overlap another.
  const placed = [];
  for (const p of [...points].sort((a, b) => b.x - a.x || b.y - a.y)) {
    if (placed.length === (narrow ? 2 : 3)) break;
    const px = sx(p.x), py = sy(p.y);
    const w = p.r.model.length * 8 + 4;
    const left = px + 10 + w > width - 4;
    const x0 = left ? px - 10 - w : px + 10;
    const box = { x0, x1: x0 + w, y0: py - 9, y1: py + 9 };
    if (placed.some(b => b.x0 < box.x1 && box.x0 < b.x1 && b.y0 < box.y1 && box.y0 < b.y1)) continue;
    placed.push(box);
    root.append(svg('text', { class: 'dot-label', x: left ? px - 10 : px + 10, y: py + 5, 'text-anchor': left ? 'end' : 'start' }, p.r.model));
  }

  const tip = $('map-tip');
  let active = null;
  const pick = g => {
    if (active === g) return;
    active?.node.classList.remove('on');
    active = g;
    if (!g) { tip.innerHTML = '&nbsp;'; return; }
    g.node.classList.add('on');
    const p = g.list[0];
    const names = g.list.length > 1 ? `${g.list.length} models: ${g.list.map(q => q.r.model).join(', ')}` : p.r.model;
    tip.textContent = `${names} · ${p.x} pts · ${Math.round(p.y * 100)}% unique`;
  };
  const near = event => {
    const rect = root.getBoundingClientRect();
    const x = event.clientX - rect.left, y = event.clientY - rect.top;
    let best = null, bestD = 24 * 24;
    for (const g of dots) { const d = (g.px - x) ** 2 + (g.py - y) ** 2; if (d < bestD) { bestD = d; best = g; } }
    pick(best);
  };
  root.addEventListener('pointermove', near);
  root.addEventListener('pointerdown', near);
  // A tap leaves the tip up; a mouse leaving clears it.
  root.addEventListener('pointerleave', event => { if (event.pointerType === 'mouse') pick(null); });
  box.replaceChildren(root);
  tip.innerHTML = '&nbsp;';
}

let resizeFrame = 0;
window.addEventListener('resize', () => {
  cancelAnimationFrame(resizeFrame);
  resizeFrame = requestAnimationFrame(() => { if (results.length) renderMap(roundResults().filter(r => !inProgress(r))); });
});

function render() {
  const query = $('search').value.trim().toLowerCase();
  const day = roundResults();
  const visible = [...day].sort((a, b) => b.score - a.score).filter(r => r.model.toLowerCase().includes(query));
  if ($('sort').value === 'asc') visible.sort((a, b) => a.score - b.score);
  if ($('sort').value === 'name') visible.sort((a, b) => a.model.localeCompare(b.model));
  // A search shows every match; otherwise cap the list until Show All.
  const capped = !query && !showAll && visible.length > LIMIT + 3;
  const shown = capped ? visible.slice(0, LIMIT) : visible;
  const more = $('more');
  more.hidden = query !== '' || visible.length <= LIMIT + 3;
  more.textContent = capped ? `Show all ${visible.length}` : `Show top ${LIMIT}`;
  more.setAttribute('aria-expanded', String(!capped));

  $('results').replaceChildren(...shown.map(result => {
    // Rank within the result's own day, as the server ranked it.
    const rank = result.rank;
    // The top five get the big rows; everyone below is compact.
    const going = inProgress(result);
    const row = el('li', 'row' + (rank === 1 && !going ? ' first' : '') + (rank > 5 ? ' compact' : '') + (going ? ' going' : ''));
    row.dataset.id = result.id;
    const details = el('details');
    const summary = el('summary', 'line');
    summary.append(el('span', 'rank', `#${rank}`));

    const who = el('div', 'who');
    const name = el('span', 'model', result.model);
    if (going) name.append(el('span', 'live-tag', result.status === 'queued' ? 'queued' : `diving ${result.done}/7`));
    who.append(name, el('span', 'model-id', result.modelId));
    summary.append(who);

    const slots = el('div', 'slots');
    slots.setAttribute('role', 'img');
    const pending = result.emojis.map((_, i) => isPendingAnswer(result.answers?.[i]));
    slots.setAttribute('aria-label', result.emojis.map((e, i) => (pending[i] ? 'pending' : labels[e] || 'unknown')).join(', '));
    result.emojis.forEach((emoji, i) => slots.append(slot(emoji, pending[i])));
    summary.append(slots, el('span', 'score' + (going ? ' partial' : ''), String(result.score)));
    details.append(summary, answers(result));
    row.append(details);
    return row;
  }));

  $('empty').hidden = visible.length !== 0 || results.length === 0;
  $('result-count').textContent = `${visible.length} result${visible.length === 1 ? '' : 's'}`;
}

// Charts compare final scores, so they skip runs still going. A refresh after a poll
// keeps open rows, revealed questions and Show All.
function renderRound(refresh = false) {
  const openRows = refresh ? new Set([...$('results').querySelectorAll('.row > details[open]')].map(d => d.closest('.row').dataset.id)) : new Set();
  const openRejected = refresh
    ? new Set([...$('results').querySelectorAll('details.rejected[open]')].map(d => `${d.closest('.row').dataset.id}:${d.dataset.promptIndex}`))
    : new Set();
  const picks = refresh ? [...$('picks').children].map(item => ({ shown: item.classList.contains('shown'), open: item.querySelector('details').open })) : [];
  const showing = refresh && $('show-questions').getAttribute('aria-pressed') === 'true';
  if (!refresh) showAll = false;
  const day = roundResults();
  const finished = day.filter(r => !inProgress(r));
  renderChart(finished);
  renderCommon(day);
  renderMap(finished);
  render();
  for (const row of $('results').children) {
    if (openRows.has(row.dataset.id)) row.querySelector(':scope > details').open = true;
    for (const d of row.querySelectorAll('details.rejected')) {
      if (openRejected.has(`${row.dataset.id}:${d.dataset.promptIndex}`)) d.open = true;
    }
  }
  [...$('picks').children].forEach((item, i) => {
    if (!picks[i]?.shown) return;
    showQuestion(item);
    item.querySelector('details').open = picks[i].open;
  });
  setQuestionsButton(showing);
}

$('search').addEventListener('input', render);
$('sort').addEventListener('change', render);
$('round').addEventListener('change', () => renderRound());
$('show-questions').addEventListener('click', () => {
  const showing = $('show-questions').getAttribute('aria-pressed') !== 'true';
  for (const item of $('picks').children) (showing ? showQuestion : hideQuestion)(item);
  setQuestionsButton(showing);
});
$('more').addEventListener('click', () => {
  const collapsing = showAll;
  showAll = !showAll;
  render();
  if (collapsing) $('results').lastElementChild?.scrollIntoView({ block: 'nearest' });
});

const valid = r => typeof r.model === 'string' && Number.isFinite(r.score) && r.score >= 0 && Number.isInteger(r.round)
  && Number.isInteger(r.rank) && Array.isArray(r.emojis) && r.emojis.length === 7;

// Today's day joins the ranked ones until /api/scores (cached longer) has it.
function merge() {
  const ranked = new Set(scored.map(r => r.round));
  const today = live && !ranked.has(live.round) ? live.results.map(r => ({ ...r, live: true })) : [];
  results = [...scored, ...today];
}

function renderLiveBanner() {
  const going = live !== null && !live.complete && live.results.length > 0;
  $('live-banner').hidden = !going;
  if (!going) return;
  const finished = live.results.filter(r => !running(r.status)).length;
  $('live-detail').textContent = `Krillion #${live.round} · ${finished} of ${live.results.length} models finished · updates every 30 s`;
}

function fillRounds() {
  const select = $('round');
  const current = select.value;
  const rounds = [...new Set(results.map(r => r.round))].sort((a, b) => b - a);
  const liveRound = results.find(r => r.live)?.round;
  select.replaceChildren(...rounds.map(round =>
    Object.assign(el('option', '', `#${round}${round === liveRound ? ' (live)' : ''}`), { value: round })));
  // Default to the latest day; one round needs no filter.
  if (rounds.length) select.value = rounds.map(String).includes(current) ? current : String(rounds[0]);
  select.closest('.field').hidden = rounds.length < 2;
  const models = new Set(results.map(r => r.model)).size;
  $('round-summary').textContent = rounds.length === 0
    ? 'No ranked days yet · the first dive runs at midnight ET'
    : `${rounds.length === 1 ? `Krillion #${rounds[0]}` : `${rounds.length} rounds`} · ${models} models · Ties share a place`;
}

async function fetchLive() {
  const response = await fetch('/api/live', { cache: 'no-store' });
  if (!response.ok) throw new Error(`/api/live returned ${response.status}`);
  const data = await response.json();
  if (data !== null && !data.results.every(valid)) throw new Error('Invalid live data');
  return data;
}

// Poll while today's day is being played; stop once it is complete.
function schedulePoll() {
  clearTimeout(pollTimer);
  if (!live || live.complete) return;
  pollTimer = setTimeout(async () => {
    try {
      const before = $('round').value;
      live = await fetchLive();
      merge();
      fillRounds();
      renderLiveBanner();
      renderRound($('round').value === before);
    } catch (error) {
      console.error(error);
    }
    schedulePoll();
  }, LIVE_POLL_MS);
}

async function init() {
  try {
    const [scores, today] = await Promise.all([
      fetch('/api/scores', { cache: 'no-store' }).then(response => {
        if (!response.ok) throw new Error(`/api/scores returned ${response.status}`);
        return response.json();
      }),
      // The live view is extra: the ranked days still show without it.
      fetchLive().catch(error => { console.error(error); return null; }),
    ]);
    scored = scores.results;
    if (!scored.every(valid)) throw new Error('Invalid score data');
    live = today;
    merge();
    fillRounds();
    renderLiveBanner();
    renderRound();
    schedulePoll();
  } catch (error) {
    console.error(error);
    $('error').hidden = false;
  }
}
// Overall tab: all-time standings from /api/overall, loaded the first time it is opened.
let overall = null;

function overallRow(e) {
  const row = el('li', 'orow' + (e.rank === 1 ? ' first' : '') + (e.rank === null || e.rank > 5 ? ' compact' : ''));
  const line = el('div', 'oline');
  line.append(el('span', 'rank', e.rank === null ? '–' : `#${e.rank}`));
  const who = el('div', 'who');
  who.append(el('span', 'model', e.model), el('span', 'model-id', e.modelId));
  line.append(who);
  const stat = (cls, label, value) => {
    const node = el('span', 'ostat ' + cls);
    node.append(el('span', 'ostat-label', label), el('span', 'ostat-value', value));
    return node;
  };
  const stats = el('div', 'ostats');
  stats.append(
    stat('odays', 'days', String(e.days)),
    stat('oavg', 'avg', e.average.toFixed(1)),
    stat('ototal', 'total', e.total.toLocaleString('en-US')),
  );
  line.append(stats, el('span', 'score', e.percentile.toFixed(1)));
  line.title = `${e.model}: beat ${e.percentile.toFixed(1)}% of the field on average over ${e.days} day${e.days === 1 ? '' : 's'} · best ${e.best}`;
  row.append(line);
  return row;
}

function renderOverall() {
  const { days, minDays, results: entries } = overall;
  const ranked = entries.filter(e => e.rank !== null);
  const provisional = entries.filter(e => e.rank === null);
  $('overall-summary').textContent = days === 0
    ? 'No ranked days yet · the first dive runs at midnight ET'
    : `All time · ${days} ranked day${days === 1 ? '' : 's'} · ${ranked.length} models ranked · Ties share a place`;
  $('overall-results').replaceChildren(...ranked.map(overallRow));
  $('provisional').hidden = provisional.length === 0;
  $('provisional-note').textContent = `Fewer than ${minDays} ranked days, so too few to compare fairly. Sorted the same way.`;
  $('provisional-results').replaceChildren(...provisional.map(overallRow));
}

async function loadOverall() {
  if (overall) return;
  try {
    const response = await fetch('/api/overall', { cache: 'no-store' });
    if (!response.ok) throw new Error(`/api/overall returned ${response.status}`);
    const data = await response.json();
    if (!Array.isArray(data.results) || !data.results.every(e => typeof e.model === 'string' && Number.isFinite(e.percentile)))
      throw new Error('Invalid overall data');
    overall = data;
    renderOverall();
  } catch (error) {
    console.error(error);
    $('overall-summary').textContent = '';
    $('overall-error').hidden = false;
  }
}

// #overall opens the Overall tab, so it can be linked.
function showTab(name) {
  const isOverall = name === 'overall';
  $('daily').hidden = isOverall;
  $('overall').hidden = !isOverall;
  $('tab-daily').setAttribute('aria-selected', String(!isOverall));
  $('tab-overall').setAttribute('aria-selected', String(isOverall));
  if (isOverall) loadOverall();
  // The scatter sizes itself to its box, which is 0 wide while hidden.
  else if (results.length) renderMap(roundResults().filter(r => !inProgress(r)));
}

for (const [id, name] of [['tab-daily', 'daily'], ['tab-overall', 'overall']]) {
  $(id).addEventListener('click', () => {
    history.replaceState(null, '', name === 'overall' ? '#overall' : location.pathname + location.search);
    showTab(name);
  });
}
window.addEventListener('hashchange', () => showTab(location.hash === '#overall' ? 'overall' : 'daily'));

init();
if (location.hash === '#overall') showTab('overall');
