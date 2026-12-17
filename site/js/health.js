// Google Health (Fitbit) helpers: workout names, heart rate zones, sleep
// stages. No DOM access, so Node can test this file.

import { actIcon, actLabel, addDays, fmtDistance, fmtDuration, iso, mean, nf1, parse } from './format.js';
import { t } from './i18n.js';

// Zones from easiest to hardest, as the Fitbit app names them.
export const ZONES = [
  { key: 'light', label: t('Light'), cls: 'z1' },
  { key: 'moderate', label: t('Moderate'), cls: 'z2' },
  { key: 'vigorous', label: t('Vigorous'), cls: 'z3' },
  { key: 'peak', label: t('Peak'), cls: 'z4' },
];

// The zone (0–3) of a heart rate, given the lower bounds of moderate,
// vigorous and peak.
export function zoneOf(bpm, limits) {
  if (!limits) return -1;
  let z = 0;
  limits.forEach((lo, i) => { if (bpm >= lo) z = i + 1; });
  return z;
}

// Minutes and share per zone; shares round to whole percents that add up
// to 100 (largest remainder), so the list never reads 99 % or 101 %.
export function zoneShares(secs) {
  const total = secs.reduce((a, b) => a + b, 0);
  if (!total) return secs.map(() => ({ min: 0, pct: 0 }));
  const raw = secs.map((s) => (s / total) * 100);
  const pct = raw.map(Math.floor);
  let left = 100 - pct.reduce((a, b) => a + b, 0);
  raw.map((r, i) => [r - Math.floor(r), i]).sort((a, b) => b[0] - a[0]).forEach(([, i]) => { if (left-- > 0) pct[i]++; });
  return secs.map((s, i) => ({ min: Math.round(s / 60), pct: pct[i] }));
}

// Google Health exercise types ("BIKING") in plain English; unknown ones are
// title-cased ("FRISBEE_PLAYING_GENERAL" → "Frisbee playing general"). The
// name is the key; actLabel translates it for display.
const TYPE_NAMES = {
  BIKING: 'Cycling', BIKING_STATIONARY: 'Indoor cycling', MOUNTAIN_BIKING: 'Mountain biking', RUNNING: 'Running',
  RUNNING_TREADMILL: 'Treadmill', WALKING: 'Walking', HIKING: 'Hiking', SWIMMING: 'Swimming',
  SWIMMING_POOL: 'Pool swimming', SWIMMING_OPEN_WATER: 'Open water swimming', STRENGTH_TRAINING: 'Strength training',
  WEIGHTLIFTING: 'Weightlifting', CROSSFIT: 'CrossFit', HIIT: 'HIIT', YOGA: 'Yoga', PILATES: 'Pilates',
  JUMPING_ROPE: 'Jump rope', FRISBEE_PLAYING_GENERAL: 'Frisbee', ROWING_MACHINE: 'Rowing machine', ROWING: 'Rowing',
  ELLIPTICAL: 'Elliptical', DANCING: 'Dancing', TENNIS: 'Tennis', SOCCER: 'Football', CLIMBING: 'Climbing',
  ROCK_CLIMBING: 'Climbing', STAIR_CLIMBING: 'Stair climbing', MARTIAL_ARTS: 'Martial arts', BOXING: 'Boxing',
  STRETCHING: 'Stretching', GOLF: 'Golf', SKIING: 'Skiing', SNOWBOARDING: 'Snowboarding', OTHER: 'Workout',
};

// Every workout key, for the translation test.
export const WORKOUT_KEYS = Object.values(TYPE_NAMES);

export function workoutName(type) {
  if (TYPE_NAMES[type]) return TYPE_NAMES[type];
  const words = String(type || 'Workout').toLowerCase().replace(/_+/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export const workoutIcon = (type) => actIcon(workoutName(type));

// Pace for walking and running ("6:12/km"), speed for everything else.
export function speedLabel(w) {
  if (!w.dist || !w.dur) return '';
  if (/RUN|WALK|HIK/.test(w.type)) {
    const s = Math.round(w.dur / (w.dist / 1000));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}/km`;
  }
  return `${nf1.format((w.dist / 1000) / (w.dur / 3600))} km/h`;
}

// Splits the route into runs of the same heart rate zone, for drawing it in
// zone colors. Neighbouring runs share their end point so the line has no
// gaps. Points are [lat, lon, distance, altitude, bpm]; without heart rate
// or zone limits the whole route is one run with zone -1.
export function zoneRuns(route, limits) {
  const runs = [];
  for (const p of route) {
    const z = limits && p[4] > 0 ? zoneOf(p[4], limits) : -1;
    const last = runs.at(-1);
    if (last && last.zone === z) last.pts.push([p[0], p[1]]);
    else {
      if (last) last.pts.push([p[0], p[1]]);
      runs.push({ zone: z, pts: [[p[0], p[1]]] });
    }
  }
  return runs;
}

export function workoutDetail(w, sep = ' · ') {
  return [w.dur ? fmtDuration(w.dur / 60) : '', w.dist ? fmtDistance(w.dist) : ''].filter(Boolean).join(sep);
}

// The day's activity rows: Yazio activities, linked to their Fitbit workout
// when Yazio imported them, plus Fitbit workouts Yazio does not know about.
export function dayActivities(day) {
  const byId = new Map((day.workouts || []).map((w) => [w.id, w]));
  const used = new Set();
  const rows = (day.activities || []).map((a) => {
    const w = a.w ? byId.get(a.w) : null;
    if (w) used.add(w.id);
    return { a, w };
  });
  for (const w of day.workouts || []) if (!used.has(w.id)) rows.push({ a: null, w });
  return rows;
}

// Sleep stages: codes as in stats.json, listed top to bottom as a
// hypnogram draws them (awake on top, deep at the bottom).
export const STAGES = [
  { code: 0, key: 'awake', label: t('Awake'), cls: 'st-awake' },
  { code: 3, key: 'rem', label: 'REM', cls: 'st-rem' },
  { code: 1, key: 'light', label: t('Light'), cls: 'st-light' },
  { code: 2, key: 'deep', label: t('Deep'), cls: 'st-deep' },
];
// Restless moments are short stirrings that overlap the stages; nights
// without stage tracking have them as a stage of their own (code 5).
export const RESTLESS = { code: 5, key: 'restless', label: t('Restless'), cls: 'st-restless' };
// Nights without stage tracking only know asleep and restless.
export const stageRow = (code) => ({ 0: 0, 3: 1, 1: 2, 2: 3, 4: 2, 5: 0 })[code] ?? 2;

export const fmtSleep = (min) => (min > 0 ? fmtDuration(min) : '–');

// From a night's stages ([start min, duration min, code]): the awake time
// between falling asleep and the final wake-up (awake stages before the first
// and after the last sleep stage are left out), and the minutes from going to
// bed to the first deep sleep. Only measured stages are used.
export function nightBreaks(stages) {
  if (!stages?.length) return null;
  const sleepIdx = stages.map((s, i) => (s[2] === 0 ? -1 : i)).filter((i) => i >= 0);
  if (!sleepIdx.length) return null;
  const first = sleepIdx[0], last = sleepIdx[sleepIdx.length - 1];
  let awakeMin = 0, awakeCount = 0;
  for (let i = first + 1; i < last; i++) {
    if (stages[i][2] === 0) { awakeMin += stages[i][1]; awakeCount++; }
  }
  const deep = stages.find((s) => s[2] === 2);
  return { awakeMin, awakeCount, toDeep: deep ? deep[0] : null };
}

// Training volume of the last 7 days (today included) next to the weekly
// average of the 4 weeks before. Zone minutes are the day totals (fat burn +
// cardio + peak). prev is null until the data reaches back far enough.
export function trainingWeek(days, today) {
  const at = (n) => iso(addDays(parse(today), n));
  const sum = (from, to) => {
    const out = { sessions: 0, dur: 0, dist: 0, azm: 0 };
    for (const d of days) {
      if (d.date < from || d.date > to) continue;
      for (const w of d.workouts || []) { out.sessions++; out.dur += w.dur || 0; out.dist += w.dist || 0; }
      if (d.azm) out.azm += d.azm[0] + d.azm[1] + d.azm[2];
    }
    return out;
  };
  const cur = sum(at(-6), today);
  const first = days.find((d) => d.workouts?.length || d.azm)?.date;
  let prev = null;
  if (first && first <= at(-34)) {
    const p = sum(at(-34), at(-7));
    prev = Object.fromEntries(Object.entries(p).map(([k, v]) => [k, v / 4]));
  }
  return { cur, prev };
}

// "Longest run", "Longest ride"; other types name the distance.
const LONGEST = {
  Running: t('Longest run'), Cycling: t('Longest ride'), Walking: t('Longest walk'), Hiking: t('Longest hike'),
  Swimming: t('Longest swim'), 'Mountain biking': t('Longest mountain bike ride'),
};
const longestLabel = (name) => LONGEST[name] || t('Longest distance: {name}', { name: actLabel(name) });

// The best single workouts: longest, most calories, most zone minutes, most
// climbing, and the longest distance per workout type.
export function personalBests(days) {
  const best = new Map();
  const consider = (key, label, value, d, w) => {
    if (!(value > 0)) return;
    const b = best.get(key);
    if (!b || value > b.value) best.set(key, { key, label, value, date: d.date, w });
  };
  for (const d of days) for (const w of d.workouts || []) {
    consider('dur', t('Longest workout'), w.dur, d, w);
    consider('energy', t('Most calories'), w.energy, d, w);
    consider('azm', t('Most zone minutes'), w.azm, d, w);
    consider('elev', t('Most climbing'), w.elev, d, w);
    consider('dist:' + workoutName(w.type), longestLabel(workoutName(w.type)), w.dist, d, w);
  }
  return [...best.values()];
}

// The usual training load (package scores): the ratio of the last 7 days'
// zone minutes to the last 28 days'.
export const LOAD_ZONE = [0.8, 1.3];

// The words for a load ratio.
export function loadLabel(ratio) {
  if (ratio < 0.5) return t('much lighter than usual');
  if (ratio < LOAD_ZONE[0]) return t('lighter than usual');
  if (ratio <= LOAD_ZONE[1]) return t('balanced');
  if (ratio <= 1.5) return t('ramping up');
  return t('sharp increase');
}

/* ---------- lifts ---------- */

// Lifts the form suggests; any other name can be typed. CrossFit boxes use
// the English names in German too.
export const COMMON_LIFTS = [
  'Back Squat', 'Front Squat', 'Overhead Squat', 'Deadlift', 'Sumo Deadlift', 'Bench Press',
  'Strict Press', 'Push Press', 'Push Jerk', 'Split Jerk', 'Clean', 'Power Clean', 'Squat Clean',
  'Hang Power Clean', 'Clean & Jerk', 'Snatch', 'Power Snatch', 'Squat Snatch', 'Hang Power Snatch',
  'Thruster', 'Weighted Pull-up',
];

// Epley's estimate of the one-rep max from a set of reps.
export const oneRepMax = (kg, reps) => (reps > 1 ? kg * (1 + reps / 30) : kg);

// Round to what a barbell can be loaded to, in half kilos.
export const loadable = (kg) => Math.round(kg * 2) / 2;

// A lift's one-rep max from its results: the highest estimate of any of
// them (a tested single counts as it is), and the result it comes from.
// { kg, from, tested }, or null without results.
export function liftEstimate(entries) {
  let best = null;
  for (const e of entries) {
    const kg = oneRepMax(e.kg, e.reps);
    if (!best || kg > best.kg + 1e-9 || (Math.abs(kg - best.kg) < 1e-9 && e.reps < best.from.reps)) best = { kg, from: e };
  }
  return best && { ...best, tested: best.from.reps === 1 };
}

// A lift's strength over time, all rep counts together: each day's best
// estimated 1 RM, and as a multiple of the bodyweight then (bwAt(date), null
// without weigh-ins). pb marks a day that raised the estimate.
export function strengthTrend(entries, lift, bwAt) {
  const name = lift.toLowerCase();
  const byDay = new Map();
  for (const e of entries) {
    if (e.lift.toLowerCase() !== name) continue;
    const est = oneRepMax(e.kg, e.reps);
    if (!byDay.has(e.date) || est > byDay.get(e.date)) byDay.set(e.date, est);
  }
  let top = 0;
  return [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, est], i) => {
    const pb = i > 0 && est > top;
    top = Math.max(top, est);
    const bw = bwAt(date);
    return { date, est, ratio: bw ? est / bw : null, pb };
  });
}

// Whether lift result a beats b: heavier, or as heavy for more reps. A
// lift has one best whatever the reps (lifts.Better on the server).
export const liftBetter = (a, b) => a.kg > b.kg || (a.kg === b.kg && a.reps > b.reps);

// The key of a lift: its name, case aside.
export const liftKey = (e) => e.lift.toLowerCase();

// "50 kg", or "50 kg × 2" for more reps than one (fmtKg writes the weight).
export const liftSet = (e, fmtKg) => (e.reps > 1 ? `${fmtKg(e.kg)} × ${e.reps}` : fmtKg(e.kg));

// A lift's results, the oldest first, each with whether it was a new best
// (pb) and the best before it (before; null for the first result).
export function liftMarks(list) {
  let top = null;
  return [...list].sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id).map((e) => {
    const before = top;
    const pb = !!before && liftBetter(e, before);
    if (!top || liftBetter(e, top)) top = e;
    return { e, pb, before };
  });
}

// The personal bests: one row per lift, every rep count in it. Its best is
// the heaviest result (as heavy for more reps beats it), the first one
// reached; prev is the best before it, for the gain (kg, or reps at the same
// weight: gainReps); reps is the best's. repMaxes is the heaviest result per
// rep count, the fewest reps first. recent marks a best from the last `days`
// days. Rows come in the order of the most recent best first.
export function liftBoard(entries, today, days = 30) {
  const groups = new Map();
  for (const e of entries) {
    const key = liftKey(e);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(e);
  }
  const since = today ? iso(addDays(parse(today), -days)) : '';
  const rows = [...groups.entries()].map(([key, list]) => {
    list = [...list].sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
    const marks = liftMarks(list);
    let best = list[0], prev = null;
    for (const m of marks) if (liftBetter(m.e, best)) [best, prev] = [m.e, m.before];
    const reps = new Map();
    for (const e of list) if (!reps.has(e.reps) || e.kg > reps.get(e.reps).kg) reps.set(e.reps, e);
    const repMaxes = [...reps.values()].sort((a, b) => a.reps - b.reps);
    return {
      key, lift: list.at(-1).lift, reps: best.reps, best, prev, entries: list, repMaxes,
      gain: prev && best.kg > prev.kg ? best.kg - prev.kg : null,
      gainReps: prev && best.kg === prev.kg ? best.reps - prev.reps : null,
      recent: !!since && best.date > since,
    };
  });
  return rows.sort((a, b) => b.best.date.localeCompare(a.best.date) || a.lift.localeCompare(b.lift));
}

// The results that raised a lift's best: better than every earlier result
// of the same lift, any reps. A lift's first result is no comparison.
export function bestEntries(entries) {
  const groups = new Map();
  for (const e of entries) {
    const key = liftKey(e);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(e);
  }
  return [...groups.values()].flatMap((list) => liftMarks(list).filter((m) => m.pb).map((m) => m.e))
    .sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);
}

// The days of those results.
export const bestDays = (entries) => bestEntries(entries).map((e) => e.date);

// The morning Readiness on the days with a new best (dates) against every
// morning from the first of them to the last: whether bests come on ready
// days. Null with fewer than three such mornings, which says nothing yet.
export function bestsReadiness(dates, byDate) {
  const ready = (date) => byDate.get(date)?.scores?.readiness?.value ?? null;
  dates = [...new Set(dates)].filter((d) => ready(d) != null).sort();
  if (dates.length < 3) return null;
  const span = [...byDate.keys()].filter((d) => d >= dates[0] && d <= dates.at(-1)).map(ready).filter((v) => v != null);
  return { n: dates.length, avg: Math.round(mean(dates.map(ready))), usual: Math.round(mean(span)) };
}

/* ---------- benchmark workouts ---------- */

// Famous benchmark workouts to start from: picking one by name fills in how
// it is scored and the workout (weights for men / women).
export const WOD_PRESETS = [
  { name: 'Fran', scoring: 'time', description: '21-15-9\nThrusters 43/29 kg\nPull-ups' },
  { name: 'Grace', scoring: 'time', description: '30 Clean & Jerks for time\n61/43 kg' },
  { name: 'Isabel', scoring: 'time', description: '30 Snatches for time\n61/43 kg' },
  { name: 'Diane', scoring: 'time', description: '21-15-9\nDeadlifts 102/70 kg\nHandstand Push-ups' },
  { name: 'Elizabeth', scoring: 'time', description: '21-15-9\nCleans 61/43 kg\nRing Dips' },
  { name: 'Helen', scoring: 'time', description: '3 rounds for time\n400 m Run\n21 Kettlebell Swings 24/16 kg\n12 Pull-ups' },
  { name: 'Karen', scoring: 'time', description: '150 Wall Balls for time\n9/6 kg' },
  { name: 'Annie', scoring: 'time', description: '50-40-30-20-10\nDouble-Unders\nSit-ups' },
  { name: 'Jackie', scoring: 'time', description: '1000 m Row\n50 Thrusters 20/15 kg\n30 Pull-ups' },
  { name: 'Murph', scoring: 'time', description: '1 Mile Run\n100 Pull-ups\n200 Push-ups\n300 Air Squats\n1 Mile Run\nWith a 9/6 kg vest' },
  { name: 'Cindy', scoring: 'rounds', description: '20 min AMRAP\n5 Pull-ups\n10 Push-ups\n15 Air Squats' },
  { name: 'Mary', scoring: 'rounds', description: '20 min AMRAP\n5 Handstand Push-ups\n10 Pistols\n15 Pull-ups' },
  { name: 'Fight Gone Bad', scoring: 'reps', description: '3 rounds, 1 min per station, 1 min rest\nWall Balls 9/6 kg\nSumo Deadlift High Pulls 34/25 kg\nBox Jumps 50 cm\nPush Presses 34/25 kg\nRow (calories)' },
];

// The weighted vest a result was done in, kg to 10 g (20 lb is 9,07 kg),
// 0 for none; as on the server (wods.go, VestKg).
export const vestKg = (r) => (r.vest > 0 ? Math.round((r.vest_unit === 'lb' ? r.vest * 0.45359237 : r.vest) * 100) / 100 : 0);

// Whether duration a beats b at the same score: a timed result beats an
// untimed one, and less time wins.
const fasterDuration = (a, b) => a > 0 && (!(b > 0) || a < b);

// Reps per minute of a timed Max reps result, or null.
export const wodPace = (scoring, r) => (scoring === 'reps' && r?.duration > 0 ? r.value / (r.duration / 60) : null);

// Fastest pace (reps/min) across timed Max reps results, breaking ties by
// heavier vest, then more reps; null without any timed result.
export function wodPaceBest(scoring, entries) {
  let best = null;
  for (const r of entries) {
    const pace = wodPace(scoring, r);
    if (pace == null) continue;
    if (!best || pace > best.pace || (pace === best.pace && (vestKg(r) > vestKg(best.from) || (vestKg(r) === vestKg(best.from) && r.value >= best.from.value)))) {
      best = { pace, from: r };
    }
  }
  return best;
}

// Whether result a beats b. Results with and without a vest have bests of
// their own (wodBoard), so this compares within one of them: a heavier
// vest wins first, whatever the score, as a heavier lift does. At the same
// vest: less time, more rounds (then reps), more reps or more weight; a
// finished time beats every capped result (not done in the time cap),
// capped ones count their reps, and for rounds and reps a shorter duration
// breaks ties at the same score.
export function betterResult(scoring, a, b) {
  if (vestKg(a) !== vestKg(b)) return vestKg(a) > vestKg(b);
  if (scoring === 'time') {
    if (!!a.capped !== !!b.capped) return !a.capped;
    return a.capped ? a.value > b.value : a.value < b.value;
  }
  if (scoring === 'rounds') {
    if (a.value !== b.value) return a.value > b.value;
    if ((a.reps || 0) !== (b.reps || 0)) return (a.reps || 0) > (b.reps || 0);
    return fasterDuration(a.duration, b.duration);
  }
  if (scoring === 'reps') {
    if (a.value !== b.value) return a.value > b.value;
    return fasterDuration(a.duration, b.duration);
  }
  return a.value > b.value;
}

const byDateId = (a, b) => a.date.localeCompare(b.date) || a.id - b.id;

// The group a result's best is kept in: Rx or scaled, with a vest or
// without ("rx", "rx|vest", "scaled", "scaled|vest").
export const wodGroup = (r) => (r.scaled ? 'scaled' : 'rx') + (r.vest > 0 ? '|vest' : '');

// One row per workout, and one more for its scaled results. Each row has a
// kind without a vest and one with (kinds, those with results), each with
// its own best, the one it beat (prev), its results and whether the best is
// from the last days (recent). The row's best and prev are the vest kind's
// when there is one (the harder go), else the other's. A workout without
// results gets an empty row. Rows with a best come first, the newest best
// first.
export function wodBoard(workouts, results, today, days = 30) {
  const since = today ? iso(addDays(parse(today), -days)) : '';
  const rows = [];
  for (const w of workouts) {
    const mine = results.filter((r) => r.workout === w.id).sort(byDateId);
    const groups = [false, true].map((scaled) => [scaled, mine.filter((r) => !!r.scaled === scaled)]).filter(([, list]) => list.length);
    if (!groups.length) rows.push({ key: `${w.id}|rx`, workout: w, scaled: false, best: null, prev: null, entries: [], kinds: [], recent: false });
    for (const [scaled, list] of groups) {
      const kinds = [false, true].map((vest) => {
        const entries = list.filter((r) => r.vest > 0 === vest);
        let best = null, prev = null;
        for (const r of entries) if (!best || betterResult(w.scoring, r, best)) { prev = best; best = r; }
        return { vest, key: `${w.id}|${wodGroup({ scaled, vest: vest ? 1 : 0 })}`, best, prev, entries, recent: !!best && !!since && best.date > since };
      }).filter((k) => k.entries.length);
      const head = kinds.at(-1);
      rows.push({ key: `${w.id}|${scaled ? 'scaled' : 'rx'}`, workout: w, scaled, best: head.best, prev: head.prev, entries: list, kinds, recent: kinds.some((k) => k.recent && k.prev) });
    }
  }
  return rows.sort((a, b) => (!a.best - !b.best) || (b.best && b.best.date.localeCompare(a.best.date)) || a.workout.name.localeCompare(b.workout.name) || a.scaled - b.scaled);
}

// The results that made a best better (Rx and scaled, with and without a
// vest, apart); a first result is no comparison.
export function wodBestResults(workouts, results) {
  const out = [];
  for (const row of wodBoard(workouts, results)) {
    for (const kind of row.kinds) {
      let best = null;
      for (const r of kind.entries) {
        if (best && betterResult(row.workout.scoring, r, best)) out.push(r);
        if (!best || betterResult(row.workout.scoring, r, best)) best = r;
      }
    }
  }
  return out.sort(byDateId);
}

// The days of those results.
export const wodBestDays = (workouts, results) => wodBestResults(workouts, results).map((r) => r.date);

/* ---------- the training calendar ---------- */

// Workouts that are everyday movement rather than training.
export const EVERYDAY = new Set(['Walking']);

// Each day trained: the minutes of its Fitbit workouts of the person's
// training types (Profile → Training, see prompts: all but walks unless
// set), how many, whether a result was noted (a lift, benchmark workout or
// training counts without a recording) and whether a best got better
// (bestDates).
export function trainingDays(days, notedDates = [], bestDates = [], types = null) {
  const counts = prompts(types);
  const out = new Map();
  const at = (date) => {
    if (!out.has(date)) out.set(date, { min: 0, sessions: 0, noted: false, pb: false });
    return out.get(date);
  };
  for (const d of days) {
    for (const w of d.workouts || []) {
      if (!counts(w)) continue;
      const x = at(d.date);
      x.sessions++;
      x.min += (w.dur || 0) / 60;
    }
  }
  for (const date of notedDates) at(date).noted = true;
  for (const date of bestDates) at(date).pb = true;
  return out;
}

// The Fitbit workouts of a day a lift or benchmark result may have been
// done in: every one but walks.
export const linkableWorkouts = (day) => (day?.workouts || []).filter((w) => !EVERYDAY.has(workoutName(w.type)));

// The Fitbit workout ids some training wraps already.
export const claimedWorkouts = (trainings) => new Set(trainings.flatMap((x) => x.workouts.filter((r) => r.source === 'fitbit').map((r) => r.id)));

// The workouts of a day no training wraps yet, walks aside (unless walks),
// the newest first.
export function unclaimedWorkouts(day, trainings, walks = false) {
  const taken = claimedWorkouts(trainings);
  return (walks ? day?.workouts || [] : linkableWorkouts(day)).filter((w) => !taken.has(w.id)).sort((a, b) => (b.start || '').localeCompare(a.start || ''));
}

// How many days back a workout without a training counts as not logged.
export const REVIEW_DAYS = 7;

// prompts is whether a workout's type asks to be logged: one of types (the
// person's list, as synced), or with none set all but walks.
export const prompts = (types) => (w) => (types ? types.includes(w.type) : !EVERYDAY.has(workoutName(w.type)));

// The workouts of the last REVIEW_DAYS days (today included) whose type
// prompts and that no training wraps: { date, w }, the newest first (PLAN
// 14c). An empty training counts as logged: "nothing to add".
export function unreviewedWorkouts(byDate, trainings, today, types = null) {
  if (!byDate || !today) return [];
  const taken = claimedWorkouts(trainings);
  const ask = prompts(types);
  const out = [];
  for (let i = 0; i < REVIEW_DAYS; i++) {
    const date = iso(addDays(parse(today), -i));
    const day = byDate.get(date);
    const ws = (day?.workouts || []).filter((w) => ask(w) && !taken.has(w.id)).sort((a, b) => (b.start || '').localeCompare(a.start || ''));
    for (const w of ws) out.push({ date, w });
  }
  return out;
}

// What was noted on a day with Fitbit workouts but belongs to none of them:
// { kind: 'lift'|'wod'|'training', item, candidates, pick }, the newest
// first. A training without workouts is offered the day's workouts no
// training wraps (PLAN 14b); a lift or benchmark result outside any
// training the day's workouts (it then goes to that workout's training),
// and one in a training without workouts goes with that training. pick is
// the workout's id when there is just one candidate, else null (the person
// picks).
export function linkSuggestions(lifts, results, byDate, trainings = []) {
  const out = [];
  const bare = new Set(trainings.filter((x) => !x.workouts.length).map((x) => x.id));
  const add = (kind, item, candidates) => {
    if (candidates.length) out.push({ kind, item, candidates, pick: candidates.length === 1 ? candidates[0].id : null });
  };
  const item = (kind, x) => {
    if (x.fitbit_workout || (x.session_id != null && bare.has(x.session_id))) return;
    add(kind, x, linkableWorkouts(byDate.get(x.date)));
  };
  for (const e of lifts) item('lift', e);
  for (const r of results) item('wod', r);
  for (const x of trainings) if (!x.workouts.length) add('training', x, unclaimedWorkouts(byDate.get(x.date), trainings));
  const order = { training: 0, lift: 1, wod: 2 };
  return out.sort((a, b) => b.item.date.localeCompare(a.item.date) || order[a.kind] - order[b.kind] || a.item.id - b.item.id);
}

// The days trained from..to (inclusive), per week on average, and the
// longest run of weeks (Monday to Sunday) with at least one.
export function trainingSummary(trained, from, to) {
  const dates = [...trained.keys()].filter((d) => d >= from && d <= to);
  const weeks = (parse(to) - parse(from)) / 864e5 / 7 + 1 / 7;
  const monday = (d) => iso(addDays(parse(d), -((parse(d).getUTCDay() + 6) % 7)));
  const active = new Set(dates.map(monday));
  let run = 0, longest = 0;
  for (let m = parse(monday(from)); m <= parse(to); m = addDays(m, 7)) {
    run = active.has(iso(m)) ? run + 1 : 0;
    longest = Math.max(longest, run);
  }
  return { days: dates.length, perWeek: weeks > 0 ? dates.length / weeks : 0, pbs: dates.filter((d) => trained.get(d).pb).length, longestWeeks: longest };
}

// "4:12" or "1:02:05" from seconds.
export function fmtClock(sec) {
  const s = Math.round(sec), two = (n) => String(n).padStart(2, '0');
  return s >= 3600 ? `${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}` : `${Math.floor(s / 60)}:${two(s % 60)}`;
}

// Seconds from "4:12", "1:02:05" or whole minutes ("12"); null for
// anything else.
export function parseClock(text) {
  const parts = String(text).trim().split(':');
  if (parts.length > 3 || parts.some((p) => !/^\d{1,3}$/.test(p))) return null;
  const n = parts.map(Number);
  if (n.length === 1) return n[0] * 60; // "12" is minutes
  if (n.at(-1) > 59 || parts.at(-1).length !== 2 || (n.length === 3 && (n[1] > 59 || parts[1].length !== 2))) return null;
  return n.length === 2 ? n[0] * 60 + n[1] : (n[0] * 60 + n[1]) * 60 + n[2];
}

// The plates of a usual box: bumpers and change plates, in kg.
export const PLATES = [25, 20, 15, 10, 5, 2.5, 2, 1.5, 1.25, 1, 0.5];

// The plates for one side of the bar to load total kg, the heaviest first,
// with what that loads (the rest can't be made with these plates).
export function platesFor(total, bar = 20, plates = PLATES) {
  let side = Math.max(0, (total - bar) / 2);
  const out = [];
  for (const p of plates) {
    while (side >= p - 1e-9) {
      out.push(p);
      side -= p;
    }
  }
  return { side: out, loaded: Math.max(bar, bar + 2 * out.reduce((a, b) => a + b, 0)) };
}

// The weights at 50 to 95 % of a one-rep max, for the day's sets.
export const percentages = (max) => [50, 60, 65, 70, 75, 80, 85, 90, 95].map((pct) => ({ pct, kg: loadable((max * pct) / 100) }));

/* ---------- retest hints ---------- */

// DEFAULT_RETEST is after how many months without a result a lift or a
// benchmark workout is offered for a retest (Profile → Customize Dashboard
// changes it, 0 turns it off).
export const DEFAULT_RETEST = 6;

// retestDue are the lifts and benchmark workouts whose last result, any
// reps and Rx or scaled alike, lies more than months before today, the
// longest ago first: [{ kind: 'lift' | 'wod', key, name, last }]. A
// workout without results was never tested, so there is nothing to retest.
export function retestDue(entries, workouts, results, today, months = DEFAULT_RETEST) {
  if (!today || !months) return [];
  const t0 = parse(today);
  const before = iso(new Date(Date.UTC(t0.getUTCFullYear(), t0.getUTCMonth() - months, t0.getUTCDate())));
  const out = [];
  for (const r of liftBoard(entries, today)) {
    const last = r.entries.reduce((a, e) => (e.date > a ? e.date : a), '');
    if (last && last < before) out.push({ kind: 'lift', key: r.key, name: r.lift, last });
  }
  for (const w of workouts) {
    const last = results.filter((x) => x.workout === w.id).reduce((a, x) => (x.date > a ? x.date : a), '');
    if (last && last < before) out.push({ kind: 'wod', key: w.id, name: w.name, last });
  }
  return out.sort((a, b) => a.last.localeCompare(b.last) || a.name.localeCompare(b.name));
}

/* ---------- training sessions (sets × reps) ---------- */

// A work set that can be a personal best: with a weight, and at most 20
// reps (the server's limit for a lift entry).
const bestable = (s) => s.type !== 'warmup' && s.kg > 0 && s.reps >= 1 && s.reps <= 20;

// sessionVolumes are a session's work sets per lift, warm-ups left out:
// Map(lift → { sets, reps, kg }) where kg is the volume, kg × reps.
export function sessionVolumes(session) {
  const out = new Map();
  for (const s of session.sets) {
    if (s.type === 'warmup') continue;
    const v = out.get(s.lift) || { sets: 0, reps: 0, kg: 0 };
    v.sets++;
    v.reps += s.reps;
    v.kg += s.kg * s.reps;
    out.set(s.lift, v);
  }
  return out;
}

// sessionWeeks groups sessions by Monday-first week, the latest first:
// [{ monday, sessions, sets, volumes: Map(lift → { sets, reps, kg }) }].
export function sessionWeeks(sessions) {
  const weeks = new Map();
  for (const x of sessions) {
    const d = parse(x.date);
    const monday = iso(addDays(d, -((d.getUTCDay() + 6) % 7)));
    if (!weeks.has(monday)) weeks.set(monday, { monday, sessions: [], sets: 0, volumes: new Map() });
    const w = weeks.get(monday);
    w.sessions.push(x);
    for (const [lift, v] of sessionVolumes(x)) {
      const all = w.volumes.get(lift) || { sets: 0, reps: 0, kg: 0 };
      all.sets += v.sets;
      all.reps += v.reps;
      all.kg += v.kg;
      w.volumes.set(lift, all);
      w.sets += v.sets;
    }
  }
  return [...weeks.values()].sort((a, b) => b.monday.localeCompare(a.monday));
}

// sessionEntries are the sessions' work sets as lift results ({ lift, kg,
// reps, date }), for the strength over time next to the bests.
export const sessionEntries = (sessions) => sessions.flatMap((x) => x.sets.filter(bestable).map((s) => ({ lift: s.lift, kg: s.kg, reps: s.reps, date: x.date })));

// bestCandidates are the sets of a session that would be a lift's new best
// (heavier than its best, or as heavy for more reps): for each lift its
// best work set, if it beats the best noted before, or the lift has none.
// [{ index, set, prev }] with prev the best it beats (null for a first).
export function bestCandidates(sets, entries) {
  const board = new Map(liftBoard(entries, null).map((r) => [r.key, r.best]));
  const top = new Map();
  sets.forEach((s, index) => {
    if (!bestable(s) || !s.lift?.trim()) return;
    const key = liftKey(s);
    const cur = top.get(key);
    if (!cur || liftBetter(s, cur.set)) top.set(key, { index, set: s });
  });
  return [...top.entries()].flatMap(([key, c]) => {
    const prev = board.get(key) || null;
    return !prev || liftBetter(c.set, prev) ? [{ ...c, prev }] : [];
  });
}
