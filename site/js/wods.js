// Benchmark workouts (Fran, Cindy, a WOD the box repeats, …) in the Training
// card's "Personal bests" tab, below the lifts. People create a workout once,
// with how it is scored, and note a result each time they do it; the best
// result is the personal best, Rx and scaled apart. The server keeps them
// (wods.go) under the lifts' scopes: view.health reads, edit.lifts writes.
// A result can be linked to the Fitbit workout it was done in: the workout's
// window lists it (wodSection); the Training form adds new ones.

import { actLabel, dfLong, dfShort, dfMonthYear, fmt, parse } from './format.js';
import { WOD_PRESETS, betterResult, vestKg, wodGroup, wodPace, wodPaceBest, fmtClock, liftBoard, liftKey, liftMarks, linkableWorkouts, parseClock, wodBestResults, wodBoard, workoutIcon, workoutName } from './health.js';
import { openWorkout } from './workout.js';
import { $, emoji, h, nameCell } from './dom.js';
import { drawProgress, progressChart } from './charts.js';
import { chart, list, shareTools, textLines, tiles } from './share.js';
import { openDialog } from './dialog.js';
import { api, reason } from './account.js';
import { cappedList, dueKeys, fmtKg, renderBestsSwitch, fmtSet, liftGain, liftSeries, mayEditLifts, notifyBests, openLift, retestBadge, sessionSummary } from './lifts.js';
import { state, store } from './state.js';
import { inWorkout, knowTraining } from './sessions.js';
import { t } from './i18n.js';

// How a workout is scored (the stored keys stay: time, rounds, reps, load),
// with what each is for: the form shows it under the choice.
const SCORING = {
  time: () => t('For time'),
  rounds: () => t('AMRAP'),
  reps: () => t('Max reps'),
  load: () => t('Max weight'),
};
const SCORING_HINT = {
  time: () => t('Done as fast as you can, like Fran or Murph: less time is better.'),
  rounds: () => t('As many rounds as possible in a set time, like Cindy: the full rounds, plus the reps of the round you were in.'),
  reps: () => t('All the reps in a set or changing time: Fight Gone Bad, a Tabata, an EMOM, or Murph prep.'),
  load: () => t('The heaviest weight you got, like a 1RM clean in 15 minutes.'),
};

// A vest's weight as written: "9 kg", "20 lb".
export const fmtVest = (r) => (r.vest_unit === 'lb' ? fmtKg(r.vest).replace(/ kg$/, ' lb') : fmtKg(r.vest));

// A result as people say it: "4:12", "12 rounds + 5 reps", "150 reps", "80 kg",
// and in a vest "1:02:30 in a 9 kg vest"; short, rounds and reps are
// "12 + 5", as on the whiteboard, and the vest is left to a tag (vestTag).
export function fmtResult(scoring, r, short = false) {
  const s = scoreText(scoring, r, short);
  return !short && r.vest > 0 ? t('{result} in a {vest} vest', { result: s, vest: fmtVest(r) }) : s;
}

// Pace of a timed Max reps result ("17,0/min").
export const fmtPace = (v) => t('{n}/min', { n: fmt(v, 1) });

function scoreText(scoring, r, short) {
  if (r.capped) return short ? t('{n} reps (cap)', { n: fmt(r.value) }) : t('capped, {n} reps', { n: fmt(r.value) });
  if (scoring === 'time') return fmtClock(r.value);
  if (scoring === 'rounds') {
    const base = short
      ? `${fmt(r.value)} + ${fmt(r.reps || 0)}`
      : (r.reps ? t('{rounds} rounds + {reps} reps', { rounds: fmt(r.value), reps: fmt(r.reps) }) : t('{rounds} rounds', { rounds: fmt(r.value) }));
    return r.duration > 0 ? (short ? `${base} · ${fmtClock(r.duration)}` : t('{score} in {time}', { score: base, time: fmtClock(r.duration) })) : base;
  }
  if (scoring === 'reps') {
    const base = t('{n} reps', { n: fmt(r.value) });
    return r.duration > 0 ? (short ? `${base} · ${fmtClock(r.duration)}` : t('{score} in {time}', { score: base, time: fmtClock(r.duration) })) : base;
  }
  return fmtKg(r.value);
}

// The tag of a result done in a vest ("🦺 9 kg"), or null.
export const vestTag = (r) => (r?.vest > 0 ? h('span', { class: 'lift-rm', title: t('Weighted vest') }, `🦺 ${fmtVest(r)}`) : null);

// The result a best beat, short, with its vest when that differs from the
// new one's ("was 52:40 without a vest").
function fmtWas(scoring, was, r) {
  const s = fmtResult(scoring, was, true);
  if (vestKg(was) === vestKg(r)) return t('was {result}', { result: s });
  return was.vest > 0 ? t('was {result} in a {vest} vest', { result: s, vest: fmtVest(was) }) : t('was {result} without a vest', { result: s });
}

const shortDate = (d) => (d.slice(0, 4) === (state.today || '').slice(0, 4) ? dfShort.format(parse(d)) : dfMonthYear.format(parse(d)));

// The workouts and results that go with data. Plain files (no server) read
// wods.json, which -demo writes. Offline the ones already here stay.
export async function loadWods(data) {
  if (data.scopes && !data.scopes.includes('view.health')) {
    state.wods = { workouts: [], results: [] };
    return;
  }
  let res = await api('wods').catch(() => null);
  if (res?.status === 404) res = await fetch('wods.json', { cache: 'no-cache' }).catch(() => null);
  if (res?.status === 404) {
    state.wods = { workouts: [], results: [] };
    state.wodsLoaded = true;
    return;
  }
  if (!res?.ok) {
    console.error('loading the benchmark workouts failed', res?.status);
    return;
  }
  state.wods = await res.json();
  state.wodsLoaded = true;
}

export const hasWods = () => state.wods.workouts.length > 0 || (mayEditLifts() && state.wodsLoaded);

// After a change here: the list, and what shows bests elsewhere.
function changed() {
  renderWods();
  notifyBests();
}

/* ---------- the list in the card ---------- */

export function renderWods() {
  const host = $('#wods');
  if (!host) return;
  const rows = wodBoard(state.wods.workouts, state.wods.results, state.today);
  const edit = mayEditLifts();
  // Viewers see the part only when there is something in it.
  $('#wods-part').dataset.none = String(!rows.length && !edit);
  renderBestsSwitch();
  const add = $('#wod-add');
  add.hidden = !edit;
  add.onclick = () => openWorkoutForm({ returnFocus: add });
  $('#wods-sub').textContent = rows.length ? t('best result per workout') : '';
  if (!rows.length) {
    host.replaceChildren(h('p', { class: 'empty-tab' }, !state.wodsLoaded ? t('The benchmark workouts could not be loaded.')
      : t('No benchmark workouts yet. Add Fran, Cindy or one your box repeats.')));
    return;
  }
  const due = dueKeys();
  cappedList(host, rows.map((r) => ({ name: r.workout.name, el: wodRow(r, due) })), 'wods', {
    filter: t('Filter benchmark workouts'), none: t('No benchmark workout by that name.'), all: (n) => t('Show all {n} benchmark workouts', { n }),
  });
}

// A benchmark workout's row in the list (Rx and scaled each have one; with
// and without a vest share it, showing the vest's best when there is one).
function wodRow(r, due) {
  const name = r.workout.name + (r.scaled ? ` · ${t('Scaled')}` : '');
  const detail = (short) => (r.best ? [shortDate(r.best.date), r.prev ? (short ? fmtWas(r.workout.scoring, r.prev, r.best) : t('was {result}', { result: fmtResult(r.workout.scoring, r.prev) })) : ''].filter(Boolean).join(' · ') : t('No result yet'));
  const value = (short) => (r.best ? fmtResult(r.workout.scoring, r.best, short) : '–');
  const row = h('button', { class: 'day-item workout-row lift-row', type: 'button', 'aria-label': t('{label}: {value}, {detail}. Show history', { label: name, value: value(false), detail: detail(false) }) });
  const cell = nameCell(r.workout.name, false, '⏱️');
  if (r.scaled) cell.append(h('span', { class: 'lift-rm' }, t('Scaled')));
  if (r.best?.vest > 0) cell.append(vestTag(r.best));
  if (r.recent) cell.append(h('span', { class: 'lift-new', title: t('Set in the last 30 days') }, t('New')));
  // Rx and scaled share one hint: the workout's last result, any.
  else if (due.has('wod:' + r.workout.id) && r.best) {
    const last = state.wods.results.filter((x) => x.workout === r.workout.id).reduce((a, x) => (x.date > a ? x.date : a), '');
    if (r.entries.some((x) => x.date === last)) cell.append(retestBadge(last));
  }
  const head = r.kinds.at(-1);
  const pace = head ? wodPaceBest(r.workout.scoring, head.entries) : null;
  const amt = h('span', { class: 'amt' });
  if (pace) {
    const tip = pace.from.id === r.best?.id
      ? t('{n} reps/min', { n: fmt(pace.pace, 1) })
      : t('Fastest pace, from {result}', { result: fmtResult(r.workout.scoring, pace.from) });
    amt.append(h('span', { class: 'lift-e1rm', title: tip }, fmtPace(pace.pace)), ' ');
  }
  amt.append(detail(true));
  row.append(cell, amt, h('span', { class: 'val' }, value(true)), h('span', { class: 'chev', 'aria-hidden': 'true' }, '›'));
  row.addEventListener('click', () => openWod(r.workout.id, row));
  return row;
}

/* ---------- in the day window ---------- */

// The results noted on a day, lifts first, each with whether it was a new
// best and what it beat: { kind, id, key, icon, name, tag, value, pb, gain,
// note, session } (gain: "+2,5 kg" or "was 5:40"; session: the id of the
// Fitbit workout it is linked to, or ''). The day window lists them, and
// they are the day's share card (cards.js).
export function notedOn(date) {
  const out = [];
  const byKey = new Map();
  for (const e of state.lifts) {
    if (!byKey.has(liftKey(e))) byKey.set(liftKey(e), []);
    byKey.get(liftKey(e)).push(e);
  }
  const lifted = [...byKey.entries()].flatMap(([key, list]) => liftMarks(list).filter((m) => m.e.date === date).map((m) => ({ key, ...m })))
    .sort((a, b) => a.e.id - b.e.id);
  for (const { key, e, pb, before } of lifted) {
    out.push({ kind: 'lift', id: e.id, key, icon: '🏋️', name: e.lift, tag: '', value: fmtSet(e), pb, gain: pb ? liftGain(e, before) : '', note: e.note || '', session: e.fitbit_workout || '', progress: () => liftProgress(key) });
  }
  const byId = new Map(state.wods.workouts.map((w) => [w.id, w]));
  const best = new Map();
  for (const r of [...state.wods.results].sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id)) {
    const w = byId.get(r.workout);
    if (!w) continue;
    const key = `${w.id}|${wodGroup(r)}`;
    const before = best.get(key);
    const better = !before || betterResult(w.scoring, r, before);
    if (r.date === date) {
      const pb = !!before && better;
      out.push({ kind: 'wod', id: w.id, key, icon: '⏱️', name: w.name, tag: [r.scaled ? t('Scaled') : '', r.vest > 0 ? `🦺 ${fmtVest(r)}` : ''].filter(Boolean).join(' · '), value: fmtResult(w.scoring, r, true), pb, gain: pb ? fmtWas(w.scoring, before, r) : '', note: r.note || '', session: r.fitbit_workout || '', progress: () => {
        const p = wodProgress(w);
        return { ...p, series: p.series.filter((x) => x.group === wodGroup(r)) };
      } });
    }
    if (better) best.set(key, r);
  }
  return out;
}

// A lift's results over time for drawProgress (charts.js): { series, opts }.
function liftProgress(key) {
  const r = liftBoard(state.lifts.filter((e) => liftKey(e) === key), state.today)[0];
  return { series: liftSeries(r.entries, r.reps), opts: { yFmt: (v) => fmtKg(v).replace(' kg', '') } };
}

// A workout's finished results over time for drawProgress (charts.js), a
// line per group with a best of its own: Rx and scaled, with and without a
// vest ({ series: [{ points, cls, group, label }], opts }). Capped results
// count reps, not seconds, and stay out.
function wodProgress(w) {
  const mine = state.wods.results.filter((r) => r.workout === w.id && !r.capped).sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
  const series = ['rx', 'rx|vest', 'scaled', 'scaled|vest'].map((group) => {
    let best = null;
    const points = mine.filter((r) => wodGroup(r) === group).map((r) => {
      const pb = !!best && betterResult(w.scoring, r, best);
      if (!best || pb) best = r;
      // Rounds plus their reps: the reps only order equal rounds.
      return { date: r.date, value: w.scoring === 'rounds' ? r.value + (r.reps || 0) / 1000 : r.value, pb };
    });
    const [kind, vest] = group.split('|');
    return { points, group, cls: [kind === 'scaled' ? 'scaled' : '', vest ? 'vest' : ''].filter(Boolean).join(' '),
      label: [kind === 'scaled' ? t('Scaled') : 'Rx', vest ? t('in a vest') : ''].filter(Boolean).join(' · ') };
  }).filter((x) => x.points.length);
  const yFmt = w.scoring === 'time' ? fmtClock : w.scoring === 'load' ? (v) => fmtKg(v) : (v) => fmt(v);
  return { series, opts: { invert: w.scoring === 'time', yFmt } };
}

// Pace (reps/min) over time for a Max reps workout with timed results, a line
// per group; big dots mark each new pace best in that group.
function wodPaceProgress(w) {
  const mine = state.wods.results.filter((r) => r.workout === w.id && r.duration > 0).sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
  const series = ['rx', 'rx|vest', 'scaled', 'scaled|vest'].map((group) => {
    let best = null;
    const points = mine.filter((r) => wodGroup(r) === group).map((r) => {
      const value = wodPace(w.scoring, r);
      const pb = best != null && value > best;
      if (best == null || pb) best = value;
      return { date: r.date, value, pb };
    });
    const [kind, vest] = group.split('|');
    return { points, group, cls: [kind === 'scaled' ? 'scaled' : '', vest ? 'vest' : ''].filter(Boolean).join(' '),
      label: [kind === 'scaled' ? t('Scaled') : 'Rx', vest ? t('in a vest') : ''].filter(Boolean).join(' · ') };
  }).filter((x) => x.points.length);
  return { series, opts: { yFmt: (v) => fmtPace(v) } };
}

// Those results as rows that open their lift's or workout's window.
export function notedRows(date) {
  return notedOn(date).map((x) => {
    const detail = [x.gain, x.note].filter(Boolean).join(' · ');
    const b = h('button', { class: 'day-item workout-row lift-row', type: 'button', 'aria-label': t('{label}: {value}, {detail}. Show history', { label: x.name, value: x.value, detail }) });
    const cell = nameCell(x.name, false, x.icon);
    if (x.tag) cell.append(h('span', { class: 'lift-rm' }, x.tag));
    if (x.pb) cell.append(h('span', { class: 'lift-new pb' }, 'PB'));
    b.append(cell, h('span', { class: 'amt' }, detail), h('span', { class: 'val' }, x.value), h('span', { class: 'chev', 'aria-hidden': 'true' }, '›'));
    b.onclick = () => (x.kind === 'lift' ? openLift(x.key, b) : openWod(x.id, b));
    return b;
  });
}

/* ---------- in a Fitbit workout's window ---------- */

// The Fitbit workout a result is linked to, if the page has it.
function fitbitWorkout(r) {
  if (!r.fitbit_workout) return null;
  const day = state.byDate?.get(r.date);
  const w = day?.workouts?.find((x) => x.id === r.fitbit_workout);
  return w ? { day, w, label: actLabel(workoutName(w.type)) } : null;
}

// The benchmark workouts done in a Fitbit workout, by name (the day window's
// activity rows show them).
export const linkedNames = (workoutId) => {
  const byId = new Map(state.wods.workouts.map((w) => [w.id, w]));
  return [...new Set(state.wods.results.filter((r) => inWorkout(r, workoutId) && byId.has(r.workout)).map((r) => byId.get(r.workout).name))];
};

// The workout window's part about the benchmark results noted in it (its
// training's), for edit.lifts each with a button to change it. New ones
// come from the Training form. Null without any.
export function wodSection(day, fw) {
  const mine = () => state.wods.results.filter((r) => inWorkout(r, fw.id));
  if (!mine().length) return null;
  const sec = h('section', { class: 'wo-sec wo-wods' });
  const draw = () => {
    const byId = new Map(state.wods.workouts.map((w) => [w.id, w]));
    const pbs = new Set(wodBestResults(state.wods.workouts, state.wods.results).map((r) => r.id));
    const hd = h('div', { class: 'wo-sec-head' });
    hd.append(h('h3', {}, t('Benchmark workout')), h('span', { class: 'muted' }, t('what you did in this session')));
    sec.replaceChildren(hd);
    for (const r of mine()) {
      const w = byId.get(r.workout);
      if (!w) continue;
      const row = h('div', { class: 'day-item lift-entry' });
      const name = h('span', { class: 'name' });
      const open = h('button', { class: 'link-btn', type: 'button' }, w.name);
      open.onclick = () => openWod(w.id, open);
      name.append(emoji('⏱️', 'lift-emoji'), open);
      if (r.scaled) name.append(h('span', { class: 'lift-rm' }, t('Scaled')));
      if (r.vest > 0) name.append(vestTag(r));
      if (pbs.has(r.id)) name.append(h('span', { class: 'lift-new pb' }, 'PB'));
      row.append(name, h('span', { class: 'amt' }, r.note || ''), h('span', { class: 'val' }, fmtResult(w.scoring, r, true)));
      if (mayEditLifts()) {
        const edit = h('button', { class: 'icon-btn lift-edit', type: 'button', 'aria-label': t('Change the {name} result', { name: w.name }), title: t('Edit') }, '✎');
        edit.onclick = () => openResultForm({ workout: w, result: r, returnFocus: edit, after: draw });
        row.append(edit);
      }
      sec.append(row);
    }
  };
  draw();
  return sec;
}

/* ---------- one workout's window ---------- */

let win = null;

// A workout's window: the workout as written, its bests (Rx and scaled)
// and every result.
export function openWod(id, returnFocus) {
  win?.close(true);
  const close = h('button', { class: 'sheet-close', type: 'button', 'aria-label': t('Close') }, '×');
  const head = h('div', { class: 'sheet-head wo-head' });
  const titles = h('div', { class: 'wo-titles' });
  const title = h('h2', { id: 'wod-title' });
  const sub = h('p', { class: 'muted' });
  titles.append(title, sub);
  head.append(titles, ...shareTools(() => [{ key: 'wod', label: '', name: `wod-${id}`, build: () => wodCard(state.wods.workouts.find((x) => x.id === id)) }]), close);
  const body = h('div', { class: 'wo-body' });
  const panel = h('div', { class: 'wo-panel lift-panel' });
  panel.append(head, body);
  win = openDialog({ cls: 'wo-overlay', labelledBy: 'wod-title', content: [panel], returnFocus });
  close.onclick = () => win.close();
  close.focus(); // not the first button, which saves the picture

  const draw = () => {
    const w = state.wods.workouts.find((x) => x.id === id);
    if (!w) return win.close(); // deleted
    const rows = wodBoard([w], state.wods.results, state.today).filter((r) => r.best);
    title.replaceChildren(emoji('⏱️', 'lift-emoji'), w.name);
    // Every best: Rx and scaled, each with and without a vest.
    sub.textContent = [SCORING[w.scoring]() + (w.time_cap ? ` · ${t('time cap {time}', { time: fmtClock(w.time_cap) })}` : ''), ...rows.flatMap((r) => r.kinds.map((k) => (r.scaled
      ? t('Scaled best {value}', { value: fmtResult(w.scoring, k.best) })
      : t('Best {value} on {date}', { value: fmtResult(w.scoring, k.best), date: dfLong.format(parse(k.best.date)) }))))].join(' · ');
    body.replaceChildren(...[wodStats(w, rows), workoutSection(w, draw), progressSection(w), resultsSection(w, draw)].filter(Boolean));
  };
  draw();
}

// The share picture of a workout: its bests (Rx and scaled), the workout
// as written, the progress and the latest results; the box in the footer.
function wodCard(w) {
  const rows = wodBoard([w], state.wods.results, state.today).filter((r) => r.best);
  const mine = state.wods.results.filter((r) => r.workout === w.id).sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id);
  const prog = wodProgress(w);
  const pace = wodPaceBest(w.scoring, mine);
  const bestTiles = rows.flatMap((r) => r.kinds.map((k) => [r.scaled ? t('Scaled') : t('Best'), fmtResult(w.scoring, k.best, true), k.vest ? `🦺 ${fmtVest(k.best)}` : ''])).slice(0, pace ? 2 : 3);
  return {
    icon: '⏱️', title: w.name, accent: 's3',
    // The footer names the box where it was done (Profile → About you).
    source: state.wods.box ? `📍 ${state.wods.box}` : '',
    sub: SCORING[w.scoring]() + (w.time_cap ? ` · ${t('time cap {time}', { time: fmtClock(w.time_cap) })}` : ''),
    blocks: [
      // A tile per best (at most three), best pace when timed, and the number of results.
      tiles([
        ...bestTiles,
        pace && [t('Best pace'), fmt(pace.pace, 1), t('reps/min')],
        [t('Results'), fmt(mine.length), ''],
      ]),
      w.description && textLines(w.description.split('\n').map((text) => ({ text })), t('The workout')),
      prog.series.some((x) => x.points.length > 1) && chart((g, box) => drawProgress(g, prog.series, box.w, box.h, prog.opts), { h: 170, min: 110, max: 240, title: t('Progress') }),
      mine.length && list(mine.map((r) => ({
        name: dfLong.format(parse(r.date)), note: [r.scaled ? t('Scaled') : '', r.vest > 0 ? `🦺 ${fmtVest(r)}` : '', r.note].filter(Boolean).join(' · '), value: fmtResult(w.scoring, r, true),
      })), t('History'), { rowH: 28, minRows: 2 }),
    ].filter(Boolean),
  };
}

// Summary tiles for a Max reps workout with timed results: each kind's best
// volume alongside its fastest pace (reps/min), and the number of results.
function wodStats(w, rows) {
  if (w.scoring !== 'reps') return null;
  const mine = state.wods.results.filter((r) => r.workout === w.id).sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
  if (!mine.some((r) => r.duration > 0)) return null;
  const grid = h('div', { class: 'wo-stats lift-stats' });
  const tile = (label, value, unit, note, cls = '') => {
    const d = h('div', { class: cls });
    const b = h('b', {}, value);
    if (unit) b.append(h('small', {}, unit));
    d.append(h('span', {}, label), b);
    if (note) d.append(h('small', { class: 'muted tile-note' }, note));
    grid.append(d);
  };
  for (const r of rows) {
    for (const k of r.kinds) {
      const vestLabel = k.vest ? `🦺 ${fmtVest(k.best)}` : '';
      tile([r.scaled ? t('Scaled') : t('Best'), vestLabel].filter(Boolean).join(' · '),
        fmt(k.best.value), t('reps'),
        [k.best.duration > 0 ? fmtClock(k.best.duration) : '', shortDate(k.best.date)].filter(Boolean).join(' · '));
      const pace = wodPaceBest(w.scoring, k.entries);
      if (pace) {
        const paceVest = k.vest ? `🦺 ${fmtVest(pace.from)}` : '';
        tile([r.scaled ? t('Scaled') : '', t('Best pace'), paceVest].filter(Boolean).join(' · '),
          fmt(pace.pace, 1), t('reps/min'),
          pace.from.id === k.best.id ? shortDate(pace.from.date) : t('from {result}', { result: fmtResult(w.scoring, pace.from, true) }),
          'lift-1rm');
      }
    }
  }
  tile(t('Results'), String(mine.length), '', t('since {date}', { date: dfMonthYear.format(parse(mine[0].date)) }));
  return grid;
}

function workoutSection(w, redraw) {
  const sec = h('section', { class: 'wo-sec' });
  const hd = h('div', { class: 'wo-sec-head' });
  hd.append(h('h3', {}, t('The workout')));
  if (mayEditLifts()) {
    const edit = h('button', { class: 'pill-btn', type: 'button' }, t('Edit'));
    edit.onclick = () => openWorkoutForm({ workout: w, returnFocus: edit, after: redraw });
    hd.append(edit);
  }
  sec.append(hd, w.description ? h('p', { class: 'wod-desc' }, w.description) : h('p', { class: 'muted' }, t('No description.')));
  return sec;
}

// The results over time, a line for each best kept apart (Rx and scaled,
// with and without a vest); better is up, also for times. Capped results
// count reps, not seconds, and stay out. Timed Max reps workouts can also
// switch to pace (reps/min). From two results of one kind on.
function progressSection(w) {
  const main = wodProgress(w);
  const pace = w.scoring === 'reps' ? wodPaceProgress(w) : null;
  const hasMain = main.series.some((x) => x.points.length > 1);
  const hasPace = !!pace?.series.some((x) => x.points.length > 1);
  if (!hasMain && !hasPace) return null;
  const views = [
    hasMain && ['main', t('Reps'), main],
    hasPace && ['pace', t('Pace'), pace],
  ].filter(Boolean);
  let view = views.some(([k]) => k === store.get('wodView')) ? store.get('wodView') : views[0][0];
  const sec = h('section', { class: 'wo-sec' });
  const hd = h('div', { class: 'wo-sec-head' });
  const hint = h('span', { class: 'muted' });
  hd.append(h('h3', {}, t('Progress')), hint);
  const pills = h('div', { class: 'strength-view', role: 'group', 'aria-label': t('Show as') });
  const host = h('div', { class: 'prog-chart' });
  const legend = h('ul', { class: 'prog-legend' });
  const draw = () => {
    const [, , cur] = views.find(([k]) => k === view);
    const n = cur.series.reduce((a, x) => a + x.points.length, 0);
    hint.textContent = view === 'pace' ? t('reps per minute · big dots: fastest pace') : (w.scoring === 'time' ? t('faster is up') : t('big dots: new bests'));
    for (const b of pills.children) b.setAttribute('aria-pressed', String(b.dataset.view === view));
    legend.replaceChildren();
    legend.hidden = cur.series.length <= 1;
    if (cur.series.length > 1) {
      for (const x of cur.series) {
        const li = h('li');
        li.append(h('span', { class: 'key ' + x.cls }), x.label);
        legend.append(li);
      }
    }
    progressChart(host, cur.series, { ...cur.opts, aria: t('{name}: {n} results over time', { name: w.name, n }) });
  };
  if (views.length > 1) {
    for (const [k, label] of views) {
      const b = h('button', { class: 'pill-btn', type: 'button', 'data-view': k }, label);
      b.onclick = () => { view = k; store.set('wodView', k); draw(); };
      pills.append(b);
    }
    hd.append(pills);
  }
  sec.append(hd, host, legend);
  requestAnimationFrame(draw);
  return sec;
}

// Every result, the newest first; a PB beat every earlier one of its kind
// (Rx or scaled, with or without a vest).
function resultsSection(w, redraw) {
  const sec = h('section', { class: 'wo-sec' });
  const hd = h('div', { class: 'wo-sec-head' });
  hd.append(h('h3', {}, t('History')));
  if (mayEditLifts()) {
    const add = h('button', { class: 'pill-btn', type: 'button' }, t('Add result'));
    add.onclick = () => openResultForm({ workout: w, returnFocus: add, after: redraw });
    hd.append(add);
  }
  sec.append(hd);
  const mine = state.wods.results.filter((r) => r.workout === w.id).sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
  if (!mine.length) {
    sec.append(h('p', { class: 'muted' }, t('No result yet')));
    return sec;
  }
  const best = {};
  const marks = mine.map((r) => {
    const k = wodGroup(r);
    const pb = !!best[k] && betterResult(w.scoring, r, best[k]);
    const was = pb ? best[k] : null;
    if (!best[k] || pb) best[k] = r;
    return { r, pb, was };
  });
  for (const { r, pb, was } of marks.reverse()) {
    const row = h('div', { class: 'day-item lift-entry' });
    const name = h('span', { class: 'name' });
    name.append(h('span', { class: 'txt' }, dfLong.format(parse(r.date))));
    if (r.scaled) name.append(h('span', { class: 'lift-rm' }, t('Scaled')));
    if (r.vest > 0) name.append(vestTag(r));
    if (pb) name.append(h('span', { class: 'lift-new pb' }, 'PB'));
    const linked = fitbitWorkout(r);
    if (linked) {
      const go = h('button', { class: 'wod-link', type: 'button', 'aria-label': t('Open the {name} of {date}', { name: linked.label, date: dfLong.format(parse(r.date)) }), title: t('Open the {name} of {date}', { name: linked.label, date: dfLong.format(parse(r.date)) }) });
      go.append(emoji(workoutIcon(linked.w.type)));
      go.onclick = () => openWorkout(linked.day, linked.w.id, go);
      name.append(go);
    }
    const ready = state.byDate?.get(r.date)?.scores?.readiness?.value;
    const pace = wodPace(w.scoring, r);
    const note = [pace != null ? fmtPace(pace) : '', was ? fmtWas(w.scoring, was, r) : '', linked ? sessionSummary(linked.w) : '', ready != null ? t('Readiness {value}', { value: ready }) : '', r.note].filter(Boolean).join(' · ');
    row.append(name, h('span', { class: 'amt' }, note), h('span', { class: 'val', title: fmtResult(w.scoring, r) }, fmtResult(w.scoring, r, true)));
    if (mayEditLifts()) {
      const edit = h('button', { class: 'icon-btn lift-edit', type: 'button', 'aria-label': t('Change the result of {date}', { date: dfLong.format(parse(r.date)) }), title: t('Edit') }, '✎');
      edit.onclick = () => openResultForm({ workout: w, result: r, returnFocus: edit, after: redraw });
      row.append(edit);
    }
    sec.append(row);
  }
  return sec;
}

/* ---------- the forms ---------- */

const ERRORS = {
  bad_wod: () => t('Check the workout: a name of up to 48 characters and how it is scored.'),
  bad_result: () => t('Check the result and the date: it must have passed.'),
  bad_workout: () => t('That workout is no longer there. Untick it and save again.'),
  name_taken: () => t('There is already a workout of that name.'),
  has_results: () => t('The workout has results: how it is scored can no longer change.'),
  not_found: () => t('This workout or result is no longer there.'),
};

async function refused(res) {
  if (!res) return t('Server not reachable.');
  if (res.status === 401) return t('You are signed out. Reload the page.');
  return ERRORS[await reason(res)]?.() || t('That didn’t work. Try again.');
}

// A dialog with a form: its fields come from build(form, field); save
// runs on submit and returns the response, remove (if given) on Delete.
function formDialog({ id, title, build, save, remove, removeAsk, returnFocus, done }) {
  const close = h('button', { class: 'sheet-close', type: 'button', 'aria-label': t('Close') }, '×');
  const head = h('div', { class: 'sheet-head wo-head' });
  const titles = h('div', { class: 'wo-titles' });
  titles.append(h('h2', { id }, title));
  head.append(titles, close);
  const form = h('form', { class: 'wo-body lift-form' });
  const field = (label, input, hint) => {
    const wrap = h('label', { class: 'lift-field' });
    wrap.append(h('span', { class: 'lbl' }, label), input);
    if (hint) wrap.append(h('span', { class: 'muted hint' }, hint));
    form.append(wrap);
    return input;
  };
  const first = build(form, field);
  const error = h('p', { class: 'lock-error', role: 'alert', hidden: '' });
  const ok = h('button', { class: 'pill-btn', type: 'submit' }, t('Save'));
  const cancel = h('button', { class: 'pill-btn', type: 'button' }, t('Cancel'));
  const row = h('div', { class: 'sec-row lift-actions' });
  row.append(ok, cancel);
  const del = remove ? h('button', { class: 'pill-btn danger', type: 'button' }, t('Delete')) : null;
  if (del) row.append(del);
  form.append(error, row);
  const panel = h('div', { class: 'wo-panel lift-form-panel' });
  panel.append(head, form);
  const dlg = openDialog({ cls: 'wo-overlay', labelledBy: id, content: [panel], returnFocus });
  close.onclick = cancel.onclick = () => dlg.close();
  first.focus();

  const send = async (button, run, gone) => {
    for (const b of [ok, cancel, del]) if (b) b.disabled = true;
    error.hidden = true;
    let res;
    try {
      res = await run();
    } catch (err) {
      res = err instanceof Error && err.message.startsWith('check:') ? { local: err.message.slice(6) } : null;
    }
    if (res?.ok || (res?.status === 404 && gone)) {
      await done(res, gone);
      dlg.close();
      return;
    }
    error.textContent = res?.local || await refused(res);
    error.hidden = false;
    for (const b of [ok, cancel, del]) if (b) b.disabled = false;
    button.focus();
  };
  form.onsubmit = (e) => {
    e.preventDefault();
    send(ok, save, false);
  };
  if (del) del.onclick = () => confirm(removeAsk) && send(del, remove, true);
}

// A new workout or a change to one. Typing a famous one's name fills in the
// rest while it is empty.
// onCreated(saved) runs for a new workout instead of opening its window.
export function openWorkoutForm({ workout, returnFocus, after, onCreated }) {
  const results = workout ? state.wods.results.filter((r) => r.workout === workout.id).length : 0;
  let name, scoring, desc, cap;
  formDialog({
    id: 'wod-form-title',
    title: workout ? t('Change workout') : t('New workout'),
    returnFocus,
    build: (form, field) => {
      const listId = 'wod-names';
      const datalist = h('datalist', { id: listId });
      datalist.append(...WOD_PRESETS.filter((p) => !state.wods.workouts.some((w) => w.name.toLowerCase() === p.name.toLowerCase())).map((p) => h('option', { value: p.name })));
      name = field(t('Name'), h('input', { class: 'field', type: 'text', list: listId, required: '', maxlength: '48', autocomplete: 'off', value: workout?.name || '', placeholder: 'Fran' }));
      const select = h('select', { class: 'field' });
      select.append(...Object.entries(SCORING).map(([k, label]) => h('option', { value: k }, label())));
      scoring = field(t('Scored by'), select, ' ');
      scoring.value = workout?.scoring || 'time';
      scoring.disabled = results > 0;
      const scoringHint = scoring.closest('label').querySelector('.hint');
      const syncHint = () => { scoringHint.textContent = SCORING_HINT[scoring.value]() + (results ? ' ' + t('Fixed once the workout has results.') : ''); };
      scoring.addEventListener('change', syncHint);
      syncHint();
      cap = field(t('Time cap (min)'), h('input', { class: 'field', type: 'number', min: '0', max: '1440', step: '1', inputmode: 'numeric', value: workout?.time_cap ? workout.time_cap / 60 : '', placeholder: t('none') }), t('only for workouts for time'));
      const capField = cap.closest('label');
      const syncCap = () => { capField.hidden = scoring.value !== 'time'; };
      scoring.addEventListener('change', syncCap);
      syncCap();
      desc = field(t('The workout'), h('textarea', { class: 'field', rows: '5', maxlength: '1000', placeholder: '21-15-9\nThrusters 43 kg\nPull-ups' }), t('optional'));
      desc.value = workout?.description || '';
      form.append(datalist);
      name.addEventListener('input', () => {
        const p = WOD_PRESETS.find((x) => x.name.toLowerCase() === name.value.trim().toLowerCase());
        if (!p || desc.value.trim() || results) return;
        scoring.value = p.scoring;
        desc.value = p.description;
      });
      return name;
    },
    save: () => {
      const body = { name: name.value, scoring: scoring.value, time_cap: scoring.value === 'time' ? Math.round((Number(cap.value) || 0) * 60) : 0, description: desc.value };
      return workout ? api('wods/' + workout.id, 'PUT', body) : api('wods', 'POST', body);
    },
    remove: workout && (() => api('wods/' + workout.id, 'DELETE')),
    removeAsk: results ? t('Delete this workout and its {n} results?', { n: results }) : t('Delete this workout?'),
    done: async (res, gone) => {
      if (gone) {
        state.wods = { ...state.wods, workouts: state.wods.workouts.filter((w) => w.id !== workout.id), results: state.wods.results.filter((r) => r.workout !== workout.id) };
      } else {
        const saved = await res.json();
        const others = state.wods.workouts.filter((w) => w.id !== saved.id);
        state.wods = { ...state.wods, workouts: [...others, saved].sort((a, b) => a.name.localeCompare(b.name)) };
        // A new one opens, ready for its first result.
        if (!workout) setTimeout(() => (onCreated ? onCreated(saved) : openWod(saved.id, returnFocus)));
      }
      changed();
      after?.();
    },
  });
}

// Reads an optional clock duration input ("15:00", "1:02:05") as seconds,
// returning 0 when left blank.
function readDuration(input) {
  const raw = input.value.trim();
  if (!raw) return 0;
  const s = parseClock(raw);
  if (!s) throw new Error('check:' + t('Write the time like 4:12 or 1:02:05.'));
  return s;
}

// The fields of a result of workout (v: the result, or its blanks) by how
// it is scored, and Scaled, appended to form through field (as formDialog's):
// the first input, and read() for what to send. read throws "check:…" for a
// time it can't read. The Training form uses them too.
export function resultInputs(form, field, workout, v) {
  let first, read;
  if (workout.scoring === 'time') {
    const time = first = field(t('Time'), h('input', { class: 'field', type: 'text', inputmode: 'text', autocomplete: 'off', placeholder: '4:12', value: v.value && !v.capped ? fmtClock(v.value) : '' }), t('minutes:seconds, or h:mm:ss'));
    // Not finished in the time cap: the reps done instead of a time.
    const capWrap = h('label', { class: 'lift-check' });
    const capped = h('input', { type: 'checkbox' });
    capped.checked = !!v.capped;
    capWrap.append(capped, h('span', {}, workout.time_cap ? t('Not finished in the {time} cap', { time: fmtClock(workout.time_cap) }) : t('Not finished in the time cap')));
    form.append(capWrap);
    const reps = field(t('Reps done'), h('input', { class: 'field', type: 'number', min: '0', max: '99999', step: '1', inputmode: 'numeric', value: v.capped ? v.value : '' }));
    const timeField = time.closest('label'), repsField = reps.closest('label');
    const sync = () => {
      timeField.hidden = capped.checked;
      repsField.hidden = !capped.checked;
      time.required = !capped.checked;
      reps.required = capped.checked;
    };
    capped.onchange = sync;
    sync();
    read = () => {
      if (capped.checked) return { value: Number(reps.value), capped: true };
      const s = parseClock(time.value);
      if (!s) throw new Error('check:' + t('Write the time like 4:12 or 1:02:05.'));
      return { value: s };
    };
  } else if (workout.scoring === 'rounds') {
    const rounds = first = field(t('Rounds'), h('input', { class: 'field', type: 'number', required: '', min: '0', max: '999', step: '1', inputmode: 'numeric', value: v.value ?? '' }));
    const reps = field(t('Reps after them'), h('input', { class: 'field', type: 'number', min: '0', max: '999', step: '1', inputmode: 'numeric', value: v.reps || 0 }));
    const dur = field(t('Time'), h('input', { class: 'field', type: 'text', inputmode: 'text', autocomplete: 'off', placeholder: t('optional'), value: v.duration > 0 ? fmtClock(v.duration) : '' }), t('optional · minutes:seconds, or h:mm:ss; at the same score, less time wins'));
    read = () => ({ value: Number(rounds.value), reps: Number(reps.value) || 0, duration: readDuration(dur) });
  } else {
    const load = workout.scoring === 'load';
    const n = first = field(load ? t('Weight (kg)') : t('Reps'), h('input', { class: 'field', type: 'number', required: '', min: load ? '0.5' : '1', max: load ? '500' : '99999', step: load ? '0.25' : '1', inputmode: load ? 'decimal' : 'numeric', value: v.value }));
    const dur = load ? null : field(t('Time'), h('input', { class: 'field', type: 'text', inputmode: 'text', autocomplete: 'off', placeholder: t('optional'), value: v.duration > 0 ? fmtClock(v.duration) : '' }), t('optional · minutes:seconds, or h:mm:ss; at the same score, less time wins'));
    read = () => (load ? { value: Number(n.value) } : { value: Number(n.value), duration: readDuration(dur) });
  }
  const wrap = h('label', { class: 'lift-check' });
  const scaled = h('input', { type: 'checkbox' });
  scaled.checked = !!v.scaled;
  wrap.append(scaled, h('span', {}, t('Scaled')), h('span', { class: 'muted hint' }, t('lighter or easier than written; it has its own best')));
  form.append(wrap);
  // A weighted vest: off unless the result had one; ticked, its weight in
  // kg or lb, filled in with the last vest noted.
  const vestWrap = h('label', { class: 'lift-check' });
  const vestOn = h('input', { type: 'checkbox' });
  vestOn.checked = v.vest > 0;
  vestWrap.append(vestOn, h('span', {}, t('Weighted vest')), h('span', { class: 'muted hint' }, t('a heavier vest beats a lighter one or none, whatever the score')));
  form.append(vestWrap);
  const last = [...state.wods.results].filter((x) => x.vest > 0).sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id)[0];
  const from = v.vest > 0 ? v : last;
  const vestIn = h('input', { class: 'field', type: 'number', min: '0.5', step: '0.25', inputmode: 'decimal', 'aria-label': t('Vest weight'), value: from?.vest ?? '' });
  const unit = h('select', { class: 'field vest-unit', 'aria-label': t('Unit') });
  unit.append(h('option', { value: 'kg' }, 'kg'), h('option', { value: 'lb' }, 'lb'));
  unit.value = from?.vest_unit || 'kg';
  const load = h('span', { class: 'vest-load' });
  load.append(vestIn, unit);
  field(t('Vest weight'), load, t('all you wear: the vest and its plates'));
  const vestField = load.closest('label');
  const syncVest = () => {
    vestField.hidden = !vestOn.checked;
    vestIn.required = vestOn.checked;
    vestIn.max = unit.value === 'lb' ? '220' : '100';
  };
  vestOn.onchange = () => {
    syncVest();
    if (vestOn.checked) vestIn.focus();
  };
  unit.onchange = syncVest;
  syncVest();
  return { first, read: () => ({ ...read(), scaled: scaled.checked, vest: vestOn.checked ? Number(vestIn.value) || 0 : 0, vest_unit: unit.value }) };
}

// A new result of workout, or a change to one (result).
// link: { id, date, label } of a Fitbit workout a new result is done in; a
// result linked already keeps its link unless it is unticked. Otherwise the
// form offers a Fitbit workout of the date picked, as the lift form does.
export function openResultForm({ workout, result, link, returnFocus, after }) {
  const v = result || { value: '', reps: 0, duration: 0, scaled: false, date: link?.date || state.today || '', note: '' };
  const fixed = link || (result && fitbitWorkout(result) && { id: result.fitbit_workout, date: result.date, label: fitbitWorkout(result).label }) || null;
  let linkTo = fixed;
  let linked = null;
  let read, date, note;
  formDialog({
    id: 'wod-result-title',
    title: `${result ? t('Change result') : t('New result')} · ${workout.name}`,
    returnFocus,
    build: (form, field) => {
      let first;
      ({ first, read } = resultInputs(form, field, workout, v));
      // The link: ticked for the fixed one (the date is then the
      // workout's), else for the workout of the date picked, ticked when
      // that day has just one (walks aside), unticked for the longest of
      // several.
      const linkWrap = h('label', { class: 'lift-check' });
      linked = h('input', { type: 'checkbox' });
      const linkText = h('span', {});
      linkWrap.append(linked, linkText, h('span', { class: 'muted hint' }, fixed ? t('the date is the workout’s') : t('a Fitbit workout of that day')));
      form.append(linkWrap);
      date = field(t('Date'), h('input', { class: 'field', type: 'date', required: '', value: v.date, max: state.today || '' }));
      const showLink = () => {
        linkWrap.hidden = !linkTo;
        if (linkTo) linkText.textContent = t('Done in the {name} of {date}', { name: linkTo.label, date: dfLong.format(parse(linkTo.date)) });
      };
      if (fixed) {
        linked.checked = true;
        linked.onchange = () => { date.disabled = linked.checked; if (linked.checked) date.value = fixed.date; };
        linked.onchange();
      } else {
        const offer = () => {
          const all = date.value ? linkableWorkouts(state.byDate?.get(date.value)) : [];
          const w = all.reduce((a, x) => (!a || (x.dur || 0) > (a.dur || 0) ? x : a), null);
          linkTo = w && { id: w.id, date: date.value, label: actLabel(workoutName(w.type)) };
          linked.checked = all.length === 1;
          showLink();
        };
        date.addEventListener('change', offer);
        offer();
      }
      showLink();
      note = field(t('Note'), h('input', { class: 'field', type: 'text', maxlength: '200', value: v.note || '', placeholder: t('optional') }));
      return first;
    },
    save: () => {
      // As in the lift form: linked into the workout's training, else a
      // training without a workout keeps it.
      const into = linked?.checked && linkTo;
      const body = { ...read(), date: date.value, note: note.value, fitbit_workout: into ? linkTo.id : '',
        session_id: into || !result?.fitbit_workout ? result?.session_id ?? null : null };
      return result ? api('wod-results/' + result.id, 'PUT', body) : api(`wods/${workout.id}/results`, 'POST', body);
    },
    remove: result && (() => api('wod-results/' + result.id, 'DELETE')),
    removeAsk: t('Delete this result?'),
    done: async (res, gone) => {
      if (gone) {
        state.wods = { ...state.wods, results: state.wods.results.filter((r) => r.id !== result.id) };
      } else {
        const saved = await res.json();
        state.wods = { ...state.wods, results: [...state.wods.results.filter((r) => r.id !== saved.id), saved] };
        await knowTraining(saved.session_id);
      }
      changed();
      after?.();
    },
  });
}
