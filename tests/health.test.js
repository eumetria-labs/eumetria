import { test } from 'node:test';
import assert from 'node:assert/strict';
import { trainingDays, trainingSummary, wodBestResults, bestEntries, platesFor, bestDays, bestsReadiness, betterResult, fmtClock, parseClock, wodBestDays, wodBoard, dayActivities, liftBoard, liftBetter, linkSuggestions, liftEstimate, unclaimedWorkouts, unreviewedWorkouts, loadLabel, oneRepMax, percentages, nightBreaks, personalBests, speedLabel, trainingWeek, stageRow, workoutName, zoneOf, zoneRuns, zoneShares, strengthTrend, retestDue, sessionVolumes, sessionWeeks, sessionEntries, bestCandidates, vestKg, wodGroup, wodPace, wodPaceBest } from '../site/js/health.js';

test('zoneOf uses the lower bounds of moderate, vigorous and peak', () => {
  const limits = [109, 133, 163];
  assert.equal(zoneOf(80, limits), 0);
  assert.equal(zoneOf(109, limits), 1);
  assert.equal(zoneOf(150, limits), 2);
  assert.equal(zoneOf(170, limits), 3);
  assert.equal(zoneOf(170, null), -1);
});

test('zoneShares add up to 100 percent', () => {
  const s = zoneShares([1000, 1000, 1000, 0]);
  assert.deepEqual(s.map((z) => z.pct), [34, 33, 33, 0]);
  assert.deepEqual(zoneShares([3300, 300, 0, 0]).map((z) => [z.min, z.pct]), [[55, 92], [5, 8], [0, 0], [0, 0]]);
  assert.deepEqual(zoneShares([0, 0, 0, 0]).map((z) => z.pct), [0, 0, 0, 0]);
});

test('workout names are English', () => {
  assert.equal(workoutName('BIKING'), 'Cycling');
  assert.equal(workoutName('FRISBEE_PLAYING_GENERAL'), 'Frisbee');
  assert.equal(workoutName('SOME_NEW_THING'), 'Some new thing');
});

test('pace for walking and running, speed otherwise', () => {
  assert.equal(speedLabel({ type: 'WALKING', dist: 1049, dur: 827 }), '13:08/km');
  assert.equal(speedLabel({ type: 'BIKING', dist: 5691, dur: 1745 }), '11,7 km/h');
  assert.equal(speedLabel({ type: 'CROSSFIT', dur: 3600 }), '');
});

test('dayActivities links Yazio activities to Fitbit workouts', () => {
  const day = {
    activities: [{ name: 'cycling', w: '1' }, { name: 'Yoga' }],
    workouts: [{ id: '1', type: 'BIKING' }, { id: '2', type: 'CROSSFIT' }],
  };
  const rows = dayActivities(day);
  assert.equal(rows.length, 3);
  assert.equal(rows[0].w.id, '1');
  assert.equal(rows[1].w, null);
  assert.equal(rows[2].a, null);
  assert.equal(rows[2].w.id, '2');
});

test('hypnogram rows: awake on top, deep at the bottom', () => {
  assert.deepEqual([0, 3, 1, 2].map(stageRow), [0, 1, 2, 3]);
});

test('zoneRuns splits a route by heart rate zone without gaps', () => {
  const route = [[1, 1, 0, 500, 100], [2, 2, 10, 500, 105], [3, 3, 20, 500, 140], [4, 4, 30, 500, 0]];
  const runs = zoneRuns(route, [109, 133, 163]);
  assert.deepEqual(runs.map((r) => r.zone), [0, 2, -1]);
  assert.deepEqual(runs[0].pts, [[1, 1], [2, 2], [3, 3]]);
  assert.deepEqual(runs[1].pts, [[3, 3], [4, 4]]);
  assert.equal(zoneRuns(route, null).length, 1);
});

test('nightBreaks leaves out awake time before falling asleep and after the final wake-up', () => {
  // Stages of 2026-10-11 (awake, light, deep, …): awake only at the start.
  const oct11 = [[0, 8, 0], [8, 12, 1], [20, 65, 2], [85, 6, 1], [91, 32, 3], [123, 20, 1]];
  assert.deepEqual(nightBreaks(oct11), { awakeMin: 0, awakeCount: 0, toDeep: 20 });
  const night = [[0, 3, 0], [3, 10, 1], [13, 20, 2], [33, 7, 0], [40, 30, 3], [70, 2, 0]];
  assert.deepEqual(nightBreaks(night), { awakeMin: 7, awakeCount: 1, toDeep: 13 });
  assert.equal(nightBreaks([]), null);
  assert.equal(nightBreaks([[0, 400, 4]]).toDeep, null); // no stage tracking
});

test('trainingWeek compares the last 7 days with the 4 weeks before', () => {
  const days = [
    { date: '2026-09-10', workouts: [{ dur: 600 }] },
    { date: '2026-09-20', workouts: [{ dur: 3600, dist: 10000 }], azm: [10, 20, 10] },
    { date: '2026-10-12', workouts: [{ dur: 1800, dist: 5000 }] }, // 8 days back: previous weeks
    { date: '2026-10-14', workouts: [{ dur: 1200 }, { dur: 600 }], azm: [5, 5, 0] },
    { date: '2026-10-19', workouts: [{ dur: 900, dist: 2000 }] },
  ];
  const { cur, prev } = trainingWeek(days, '2026-10-19');
  assert.deepEqual(cur, { sessions: 3, dur: 2700, dist: 2000, azm: 10 });
  assert.deepEqual(prev, { sessions: 0.5, dur: 1350, dist: 3750, azm: 10 });
  assert.equal(trainingWeek(days.slice(2), '2026-10-19').prev, null);
});

test('personalBests keeps the best workout per record and type', () => {
  const days = [
    { date: '2026-10-01', workouts: [{ id: 'a', type: 'WALKING', dur: 1400, dist: 1800, energy: 120 }] },
    { date: '2026-10-02', workouts: [{ id: 'b', type: 'WALKING', dur: 900, dist: 2500, energy: 90, elev: 40 }, { id: 'c', type: 'CROSSFIT', dur: 3600, energy: 456, azm: 68 }] },
  ];
  const got = Object.fromEntries(personalBests(days).map((b) => [b.key, b.w.id]));
  assert.deepEqual(got, { dur: 'c', energy: 'c', 'dist:Walking': 'b', elev: 'b', azm: 'c' });
});

test('loadLabel names the training load', () => {
  assert.equal(loadLabel(1), 'balanced');
  assert.equal(loadLabel(1.6), 'sharp increase');
  assert.equal(loadLabel(0.6), 'lighter than usual');
});

test('liftBoard keeps one best per lift, any reps, with its gain', () => {
  const e = (id, lift, kg, reps, date) => ({ id, lift, kg, reps, date });
  const rows = liftBoard([
    e(1, 'Power Clean', 70, 1, '2026-05-01'),
    e(2, 'power clean', 75, 1, '2026-08-01'),
    e(3, 'Power Clean', 72.5, 1, '2026-10-01'), // not a best: after it, and lighter
    e(4, 'Power Clean', 75, 1, '2026-11-01'), // equals the best: the first one counts
    e(5, 'Back Squat', 100, 5, '2026-11-05'), // lighter than the single: no best
    e(6, 'Back Squat', 130, 1, '2026-02-01'),
    e(7, 'Strict Press', 50, 1, '2026-10-01'),
    e(8, 'Strict Press', 50, 2, '2026-11-09'), // as heavy for more reps: the best
  ], '2026-11-10');
  assert.deepEqual(rows.map((r) => [r.lift, r.reps, r.best.kg, r.best.date, r.gain, r.gainReps, r.recent]), [
    ['Strict Press', 2, 50, '2026-11-09', null, 1, true],
    ['Power Clean', 1, 75, '2026-08-01', 5, null, false],
    ['Back Squat', 1, 130, '2026-02-01', null, null, false],
  ]);
  // The latest spelling names the lift; every rep count is in its history.
  assert.equal(rows[1].lift, 'Power Clean');
  assert.equal(rows[1].entries.length, 4);
  assert.equal(rows[2].entries.length, 2);
  assert.deepEqual(rows[2].repMaxes.map((x) => [x.reps, x.kg]), [[1, 130], [5, 100]]);
  assert.deepEqual(liftBoard([], '2026-11-10'), []);
  assert.ok(liftBetter({ kg: 50, reps: 2 }, { kg: 50, reps: 1 }) && !liftBetter({ kg: 48, reps: 5 }, { kg: 50, reps: 1 }));
});

test('one-rep max estimate and percentages', () => {
  assert.equal(oneRepMax(100, 1), 100);
  assert.equal(Math.round(oneRepMax(100, 3) * 1e6) / 1e6, 110);
  const p = percentages(83);
  assert.deepEqual(p[0], { pct: 50, kg: 41.5 });
  assert.deepEqual(p.at(-1), { pct: 95, kg: 79 });
});

test('bests count only when they beat an earlier result, and meet that morning’s Readiness', () => {
  const e = (id, lift, kg, date, reps = 1) => ({ id, lift, kg, reps, date });
  const entries = [
    e(1, 'Snatch', 60, '2026-10-01'), e(2, 'snatch', 62, '2026-10-05'), e(3, 'Snatch', 61, '2026-10-06'),
    e(4, 'Snatch', 65, '2026-10-09'), e(5, 'Back Squat', 100, '2026-10-02', 5), e(6, 'Back Squat', 105, '2026-10-07', 5),
    e(7, 'Back Squat', 90, '2026-10-03'), // a single, but lighter than the 5 × 100 before: no best
  ];
  assert.deepEqual(bestDays(entries), ['2026-10-05', '2026-10-07', '2026-10-09']);
  const byDate = new Map();
  for (let d = 1; d <= 10; d++) {
    const date = `2026-10-${String(d).padStart(2, '0')}`;
    byDate.set(date, { date, scores: { readiness: { value: { 5: 90, 7: 86, 9: 88 }[d] || 70 } } });
  }
  // Mornings 5 to 9: 90, 70, 86, 70, 88.
  assert.deepEqual(bestsReadiness(bestDays(entries), byDate), { n: 3, avg: 88, usual: 81 });
  assert.equal(bestsReadiness(bestDays(entries.slice(0, 4)), byDate), null);
});

test('benchmark workouts: a best per workout, Rx and scaled apart', () => {
  const fran = { id: 1, name: 'Fran', scoring: 'time' }, cindy = { id: 2, name: 'Cindy', scoring: 'rounds' }, grace = { id: 3, name: 'Grace', scoring: 'time' };
  const r = (id, workout, value, date, more = {}) => ({ id, workout, value, date, ...more });
  const results = [
    r(1, 1, 300, '2026-09-01'), r(2, 1, 280, '2026-10-01'), r(3, 1, 290, '2026-11-05'),
    r(4, 1, 200, '2026-11-01', { scaled: true }),
    r(5, 2, 12, '2026-08-01', { reps: 9 }), r(6, 2, 13, '2026-09-01', { reps: 0 }), r(7, 2, 13, '2026-11-08', { reps: 4 }),
  ];
  const rows = wodBoard([fran, cindy, grace], results, '2026-11-10');
  assert.deepEqual(rows.map((x) => [x.key, x.best?.id ?? null, x.prev?.id ?? null, x.recent]), [
    ['2|rx', 7, 6, true], ['1|scaled', 4, null, false], ['1|rx', 2, 1, false], ['3|rx', null, null, false],
  ]);
  assert.deepEqual(wodBestDays([fran, cindy, grace], results), ['2026-09-01', '2026-10-01', '2026-11-08']);
  assert.ok(betterResult('time', { value: 1 }, { value: 2 }) && betterResult('load', { value: 2 }, { value: 1 }));
  assert.ok(!betterResult('rounds', { value: 3, reps: 1 }, { value: 3, reps: 1 }));
});

test('clock times read and written', () => {
  assert.deepEqual(['4:12', '1:02:05', '12', ' 0:45 '].map(parseClock), [252, 3725, 720, 45]);
  assert.deepEqual(['4:72', '4:2', '1:72:00', 'x', '', '1:2:3:4'].map(parseClock), [null, null, null, null, null, null]);
  assert.deepEqual([252, 3725, 59].map(fmtClock), ['4:12', '1:02:05', '0:59']);
});

test('plates per side, the heaviest first', () => {
  assert.deepEqual(platesFor(100), { side: [25, 15], loaded: 100 });
  assert.deepEqual(platesFor(82.5), { side: [25, 5, 1.25], loaded: 82.5 });
  assert.deepEqual(platesFor(61, 15), { side: [20, 2.5, 0.5], loaded: 61 });
  assert.deepEqual(platesFor(20), { side: [], loaded: 20 });
  assert.deepEqual(platesFor(15), { side: [], loaded: 20 }); // less than the bar
  assert.deepEqual(platesFor(100.5), { side: [25, 15], loaded: 100 }); // 0,25 a side can't be loaded
});

test('capped results rank below finished times and count reps', () => {
  const fin = { value: 1500 }, c180 = { value: 180, capped: true }, c200 = { value: 200, capped: true };
  assert.ok(betterResult('time', fin, c200) && !betterResult('time', c200, fin));
  assert.ok(betterResult('time', c200, c180) && !betterResult('time', c180, c200));
  const chipper = { id: 1, name: 'Chipper', scoring: 'time' };
  const rs = [{ id: 1, workout: 1, value: 150, capped: true, date: '2026-09-01' }, { id: 2, workout: 1, value: 1190, date: '2026-10-01' }, { id: 3, workout: 1, value: 190, capped: true, date: '2026-11-01' }];
  assert.deepEqual(wodBestResults([chipper], rs).map((r) => r.id), [2]);
  assert.deepEqual(bestEntries([{ id: 1, lift: 'Snatch', kg: 60, reps: 1, date: '2026-01-01' }, { id: 2, lift: 'Snatch', kg: 65, reps: 1, date: '2026-02-01' }]).map((e) => e.id), [2]);
});

test('benchmark workouts: with and without a vest apart; in a vest, a heavier one wins first', () => {
  const none = { value: 3600 }, kg9 = { value: 5400, vest: 9, vest_unit: 'kg' }, lb20 = { value: 5600, vest: 20, vest_unit: 'lb' };
  assert.equal(vestKg(lb20), 9.07);
  assert.equal(vestKg(none), 0);
  assert.ok(betterResult('time', kg9, none) && !betterResult('time', none, kg9));
  assert.ok(betterResult('time', lb20, kg9));
  assert.ok(betterResult('time', { value: 5000, vest: 9, vest_unit: 'kg' }, kg9));
  assert.ok(betterResult('time', { value: 200, capped: true, vest: 10 }, lb20));
  assert.ok(betterResult('rounds', { value: 10, vest: 5 }, { value: 20 }));
  const murph = { id: 1, name: 'Murph', scoring: 'time' };
  const rs = [{ id: 1, workout: 1, ...none, date: '2026-09-01' }, { id: 2, workout: 1, ...kg9, date: '2026-10-01' }, { id: 3, workout: 1, value: 3500, date: '2026-11-01' }];
  // 3 beats 1 without a vest; 2 is the first in one, no comparison.
  assert.deepEqual(wodBestResults([murph], rs).map((r) => r.id), [3]);
  const [row] = wodBoard([murph], rs, '2026-11-10');
  assert.equal(row.kinds.length, 2);
  assert.deepEqual(row.kinds.map((k) => [k.vest, k.best.id, k.prev?.id ?? null]), [[false, 3, 1], [true, 2, null]]);
  // One row for the workout, showing the vest's best; new because of the other kind.
  assert.equal(row.best.id, 2);
  assert.equal(row.recent, true);
  assert.equal(wodGroup({ scaled: true, vest: 9 }), 'scaled|vest');
});

test('benchmark workouts: optional duration breaks ties and computes pace for Max reps', () => {
  const prep = { id: 1, name: 'Murph Prep', scoring: 'reps' };
  const rs = [
    { id: 1, workout: 1, value: 255, duration: 15 * 60, date: '2026-09-01' }, // 17/min
    { id: 2, workout: 1, value: 315, duration: 15 * 60, date: '2026-10-01' }, // 21/min, PB
    { id: 3, workout: 1, value: 340, duration: 20 * 60, date: '2026-10-20' }, // 17/min, PB by reps
    { id: 4, workout: 1, value: 340, duration: 18 * 60 + 30, date: '2026-11-01' }, // 18.38/min, PB by faster time
  ];
  assert.deepEqual(wodBestResults([prep], rs).map((r) => r.id), [2, 3, 4]);
  assert.ok(betterResult('reps', { value: 340, duration: 1200 }, { value: 340 }));
  assert.ok(!betterResult('reps', { value: 340 }, { value: 340, duration: 1200 }));
  assert.ok(betterResult('rounds', { value: 20, reps: 5, duration: 1100 }, { value: 20, reps: 5, duration: 1200 }));
  assert.equal(wodPace('reps', rs[2]), 17);
  assert.equal(wodPace('reps', { value: 340 }), null);
  assert.equal(wodPace('rounds', { value: 20, duration: 1200 }), null);
  const fastest = wodPaceBest('reps', rs);
  assert.equal(fastest.from.id, 2);
  assert.equal(fastest.pace, 21);
});

test('training days: workouts without walks, noted results and bests', () => {
  const days = [
    { date: '2026-11-02', workouts: [{ type: 'WEIGHTS', dur: 3600 }, { type: 'WALKING', dur: 1800 }] },
    { date: '2026-11-03', workouts: [{ type: 'WALKING', dur: 3600 }] },
    { date: '2026-11-04', workouts: [{ type: 'RUNNING', dur: 1800 }, { type: 'HIIT', dur: 1200 }] },
  ];
  const trained = trainingDays(days, ['2026-11-04', '2026-11-12'], ['2026-11-12']);
  assert.deepEqual(Object.fromEntries(trained), {
    '2026-11-02': { min: 60, sessions: 1, noted: false, pb: false },
    '2026-11-04': { min: 50, sessions: 2, noted: true, pb: false },
    '2026-11-12': { min: 0, sessions: 0, noted: true, pb: true },
  });
  // Two weeks from Monday Nov 2 to Sunday Nov 15: 3 days, both weeks active.
  assert.deepEqual(trainingSummary(trained, '2026-11-02', '2026-11-15'), { days: 3, perWeek: 1.5, pbs: 1, longestWeeks: 2 });
  assert.equal(trainingSummary(trained, '2026-10-01', '2026-10-31').days, 0);
});

test('strength over time takes the best estimate of each day across rep counts', () => {
  const entries = [
    { lift: 'Back Squat', kg: 100, reps: 1, date: '2026-01-01' },
    { lift: 'back squat', kg: 90, reps: 5, date: '2026-01-01' }, // 105 estimated: the day's best
    { lift: 'Back Squat', kg: 100, reps: 3, date: '2026-02-01' }, // 110
    { lift: 'Back Squat', kg: 100, reps: 1, date: '2026-03-01' },
    { lift: 'Deadlift', kg: 200, reps: 1, date: '2026-03-01' },
  ];
  const bw = (d) => (d === '2026-03-01' ? null : 80);
  const p = strengthTrend(entries, 'Back Squat', bw);
  assert.deepEqual(p.map((x) => [x.date, Math.round(x.est * 100) / 100, x.pb]), [['2026-01-01', 105, false], ['2026-02-01', 110, true], ['2026-03-01', 100, false]]);
  assert.equal(p[0].ratio, 105 / 80);
  assert.equal(p[2].ratio, null);
});

test('link suggestions: unlinked results on days with workouts, walks aside', () => {
  const byDate = new Map([
    ['2026-11-16', { workouts: [{ id: 'cf', type: 'CROSSFIT' }, { id: 'walk', type: 'WALKING' }] }],
    ['2026-11-14', { workouts: [{ id: 'a', type: 'WEIGHTS' }, { id: 'b', type: 'RUNNING' }] }],
    ['2026-11-12', { workouts: [{ id: 'w2', type: 'WALKING' }] }],
  ]);
  const lifts = [
    { id: 1, lift: 'Strict Press', kg: 50, reps: 2, date: '2026-11-16' }, // one workout besides the walk
    { id: 2, lift: 'Snatch', kg: 60, reps: 1, date: '2026-11-14' }, // two: the person picks
    { id: 3, lift: 'Snatch', kg: 55, reps: 1, date: '2026-11-12' }, // only a walk
    { id: 4, lift: 'Snatch', kg: 50, reps: 1, date: '2026-11-10' }, // no workouts
    { id: 5, lift: 'Snatch', kg: 62, reps: 1, date: '2026-11-16', fitbit_workout: 'cf' }, // linked already
  ];
  const results = [{ id: 9, workout: 1, value: 300, date: '2026-11-16' }];
  assert.deepEqual(linkSuggestions(lifts, results, byDate).map((s) => [s.kind, s.item.id, s.candidates.map((w) => w.id), s.pick]), [
    ['lift', 1, ['cf'], 'cf'],
    ['wod', 9, ['cf'], 'cf'],
    ['lift', 2, ['a', 'b'], null],
  ]);
});

test('link suggestions: a training without workouts gets the day\'s unclaimed ones, and keeps its lifts', () => {
  const byDate = new Map([
    ['2026-11-20', { workouts: [{ id: 'run', type: 'RUNNING', start: '17:45' }, { id: 'wt', type: 'WEIGHTS', start: '18:10' }, { id: 'walk', type: 'WALKING', start: '12:00' }] }],
    ['2026-11-18', { workouts: [{ id: 'cf', type: 'CROSSFIT', start: '07:00' }] }],
  ]);
  const trainings = [
    { id: 1, date: '2026-11-20', workouts: [{ source: 'fitbit', id: 'run' }], sets: [] }, // has its workout
    { id: 2, date: '2026-11-20', workouts: [], sets: [] }, // gets "wt" (run is taken, walks aside)
    { id: 3, date: '2026-11-18', workouts: [], sets: [] },
    { id: 4, date: '2026-11-17', workouts: [], sets: [] }, // no workouts that day
  ];
  const lifts = [
    { id: 7, lift: 'Snatch', kg: 60, reps: 1, date: '2026-11-18', session_id: 3 }, // goes with training 3
    { id: 8, lift: 'Clean', kg: 80, reps: 1, date: '2026-11-18' }, // in no training
  ];
  assert.deepEqual(linkSuggestions(lifts, [], byDate, trainings).map((s) => [s.kind, s.item.id, s.candidates.map((w) => w.id), s.pick]), [
    ['training', 2, ['wt'], 'wt'],
    ['training', 3, ['cf'], 'cf'],
    ['lift', 8, ['cf'], 'cf'],
  ]);
  assert.deepEqual(unclaimedWorkouts(byDate.get('2026-11-20'), trainings).map((w) => w.id), ['wt']);
  assert.deepEqual(unclaimedWorkouts(byDate.get('2026-11-20'), trainings, true).map((w) => w.id), ['wt', 'walk']);
});

test('retest hints: lifts and benchmark workouts not done for months, the longest ago first', () => {
  const lifts = [
    { id: 1, lift: 'Back Squat', kg: 140, reps: 1, date: '2026-01-10' },
    { id: 2, lift: 'Back Squat', kg: 120, reps: 5, date: '2026-04-30' }, // the last one counts, any reps
    { id: 3, lift: 'Deadlift', kg: 180, reps: 1, date: '2026-10-01' },
    { id: 4, lift: 'Snatch', kg: 70, reps: 1, date: '2025-11-01' },
  ];
  const workouts = [{ id: 1, name: 'Fran' }, { id: 2, name: 'Grace' }, { id: 3, name: 'Never done' }];
  const results = [
    { id: 1, workout: 1, date: '2026-03-01', scaled: false },
    { id: 2, workout: 1, date: '2026-05-10', scaled: true }, // scaled counts too
    { id: 3, workout: 2, date: '2026-09-01', scaled: false },
  ];
  const due = retestDue(lifts, workouts, results, '2026-11-19', 6);
  assert.deepEqual(due.map((d) => [d.name, d.last]), [['Snatch', '2025-11-01'], ['Back Squat', '2026-04-30'], ['Fran', '2026-05-10']]);
  assert.equal(due[1].key, 'back squat');
  // Exactly six months ago isn't more than six months.
  assert.equal(retestDue([{ id: 1, lift: 'X', kg: 1, reps: 1, date: '2026-05-19' }], [], [], '2026-11-19', 6).length, 0);
  assert.equal(retestDue([{ id: 1, lift: 'X', kg: 1, reps: 1, date: '2026-05-18' }], [], [], '2026-11-19', 6).length, 1);
  assert.deepEqual(retestDue(lifts, workouts, results, '2026-11-19', 0), []);
  assert.deepEqual(retestDue(lifts, workouts, results, '2026-11-19', 12).map((d) => d.name), ['Snatch']);
});

test('sessions: volume per lift, weeks, and which sets beat the best', () => {
  const s1 = { date: '2026-11-16', sets: [
    { lift: 'Back Squat', type: 'warmup', reps: 5, kg: 60 },
    { lift: 'Back Squat', type: 'work', reps: 5, kg: 100 },
    { lift: 'Back Squat', type: 'work', reps: 5, kg: 100 },
    { lift: 'Pull-up', type: 'work', reps: 8, kg: 0 },
  ] };
  const s2 = { date: '2026-11-19', sets: [{ lift: 'Deadlift', type: 'work', reps: 5, kg: 140 }] };
  const s0 = { date: '2026-11-12', sets: [{ lift: 'Back Squat', type: 'work', reps: 3, kg: 105 }] };
  assert.deepEqual(Object.fromEntries(sessionVolumes(s1)), { 'Back Squat': { sets: 2, reps: 10, kg: 1000 }, 'Pull-up': { sets: 1, reps: 8, kg: 0 } });
  const weeks = sessionWeeks([s0, s1, s2]);
  assert.deepEqual(weeks.map((w) => [w.monday, w.sessions.length, w.sets]), [['2026-11-16', 2, 4], ['2026-11-09', 1, 1]]);
  assert.deepEqual(sessionEntries([s1]), [{ lift: 'Back Squat', kg: 100, reps: 5, date: '2026-11-16' }, { lift: 'Back Squat', kg: 100, reps: 5, date: '2026-11-16' }]);

  // The rule: heavier, or as heavy for more reps.
  const bests = [{ id: 1, lift: 'Back Squat', kg: 100, reps: 3, date: '2026-10-01' }, { id: 2, lift: 'Deadlift', kg: 150, reps: 1, date: '2026-10-01' }];
  const c = bestCandidates(s1.sets, bests);
  assert.deepEqual(c.map((x) => [x.index, x.set.kg, x.set.reps, x.prev?.reps]), [[1, 100, 5, 3]]); // equal weight, more reps; the first of equal sets
  assert.deepEqual(bestCandidates([{ lift: 'Back Squat', type: 'work', reps: 3, kg: 100 }], bests), []); // only as good
  assert.deepEqual(bestCandidates([{ lift: 'Back Squat', type: 'warmup', reps: 1, kg: 120 }], bests), []); // a warm-up
  assert.deepEqual(bestCandidates(s2.sets, bests), []); // lighter
  // A lift without a best yet: its best work set is the first.
  assert.deepEqual(bestCandidates([{ lift: 'Front Squat', type: 'work', reps: 3, kg: 80 }, { lift: 'front squat', type: 'work', reps: 1, kg: 90 }], bests).map((x) => [x.index, x.prev]), [[1, null]]);
});

test('not logged: workouts of the last 7 days without a training, by type, the newest first', () => {
  const byDate = new Map([
    ['2026-11-24', { workouts: [{ id: 'a', type: 'CROSSFIT', start: '07:00' }, { id: 'b', type: 'RUNNING', start: '18:00' }, { id: 'w', type: 'WALKING', start: '12:00' }] }],
    ['2026-11-20', { workouts: [{ id: 'c', type: 'HIIT', start: '18:21' }, { id: 'd', type: 'CROSSFIT', start: '19:00' }] }],
    ['2026-11-18', { workouts: [{ id: 'e', type: 'CROSSFIT', start: '19:00' }] }], // day 7: in
    ['2026-11-17', { workouts: [{ id: 'f', type: 'CROSSFIT', start: '19:00' }] }], // day 8: out
  ]);
  const trainings = [
    { id: 1, date: '2026-11-20', workouts: [{ source: 'fitbit', id: 'd' }], sets: [] }, // logged, empty: nothing to add
    { id: 2, date: '2026-11-20', workouts: [], sets: [] },
  ];
  const ids = (list) => list.map((x) => `${x.date}:${x.w.id}`);
  assert.deepEqual(ids(unreviewedWorkouts(byDate, trainings, '2026-11-24')), ['2026-11-24:b', '2026-11-24:a', '2026-11-20:c', '2026-11-18:e']);
  // The person's types: walks count when picked, the rest doesn't.
  assert.deepEqual(ids(unreviewedWorkouts(byDate, trainings, '2026-11-24', ['CROSSFIT', 'WALKING'])), ['2026-11-24:w', '2026-11-24:a', '2026-11-18:e']);
  assert.deepEqual(unreviewedWorkouts(byDate, trainings, '2026-11-24', []), []);
  assert.deepEqual(unreviewedWorkouts(null, trainings, '2026-11-24'), []);
});

test('one-rep max of a lift: the highest estimate of its results, a tested single as it is', () => {
  const e = (id, kg, reps) => ({ id, kg, reps, date: '2026-11-0' + id });
  // 3 × 90 → 99 beats a single at 97,5.
  const x = liftEstimate([e(1, 97.5, 1), e(2, 90, 3)]);
  assert.deepEqual([Math.round(x.kg * 100) / 100, x.from.id, x.tested], [99, 2, false]);
  // A single above every estimate.
  assert.equal(liftEstimate([e(1, 100, 1), e(2, 90, 3)]).tested, true);
  // Equal: the fewer reps (the tested one) wins.
  assert.equal(liftEstimate([e(2, 90, 3), e(1, 99, 1)]).from.id, 1);
  assert.equal(liftEstimate([]), null);
});
