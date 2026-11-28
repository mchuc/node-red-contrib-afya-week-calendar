'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../resources/week-core.js');

const H = 60;
const week = (o) => core.normalize(o);
// Friday 2026-11-27 12:00 in Warsaw (UTC+1) = 11:00 UTC
const FRI_NOON = new Date('2026-11-27T11:00:00Z');

test('normalize: formats, merging, overnight', () => {
  assert.deepEqual(week({ mon: ['07:00-09:00', '08:30-10:00', '10:00-11:00'] })[0], [[7 * H, 11 * H, 1]]);
  assert.deepEqual(week([[[0, 60]], [], [], [], [], [], ['22:00-24:00']])[6], [[22 * H, 24 * H, 1]]);
  // overnight Sunday → Monday
  const w = week({ sun: ['22:00-06:00'] });
  assert.deepEqual(w[6], [[22 * H, 1440, 1]]);
  assert.deepEqual(w[0], [[0, 6 * H, 1]]);
  // groups and Polish names
  const g = week({ weekdays: ['8-16'], niedziela: [{ from: '10:00', to: '12:30' }] });
  assert.deepEqual(g[4], [[8 * H, 16 * H, 1]]);
  assert.deepEqual(g[5], []);
  assert.deepEqual(g[6], [[10 * H, 12 * H + 30, 1]]);
  assert.throws(() => week({ funday: ['1-2'] }), /unknown day/);
  assert.throws(() => week({ mon: ['25:00-26:00'] }), /invalid time range/);
  assert.throws(() => week([[], []]), /7 days/);
});

test('text import / export round trip', () => {
  const w = core.parseText('mon-fri 06:30-08:00, 16:00 - 22:30\nsat, sun: 08:00-23:00\n# comment\nsb 23:00-01:00');
  assert.deepEqual(w[0], [[6 * H + 30, 8 * H, 1], [16 * H, 22 * H + 30, 1]]);
  assert.deepEqual(w[5], [[8 * H, 1440, 1]]);
  assert.deepEqual(w[6], [[0, 1 * H, 1], [8 * H, 23 * H, 1]]);
  assert.deepEqual(core.importText(core.exportText(w)).schedule, w);
  const json = core.exportJSON(w, { randomize: 30 });
  const back = core.importText(json);
  assert.deepEqual(back.schedule, w);
  assert.equal(back.settings.randomize, 30);
  assert.deepEqual(core.importText('{"mon":["1-2"]}').schedule[0], [[60, 120, 1]]);
  assert.throws(() => core.importText('{oops'), /invalid JSON/);
  assert.throws(() => core.importText('xyz 1-2'), /unknown day/);
  assert.equal(core.parseText('fri-mon 1-2')[6].length, 1); // range across the week end
});

test('add / remove / invert', () => {
  let w = core.emptyWeek();
  w = core.addRange(w, 2, 60, 120);
  w = core.addRange(w, 2, 120, 180);
  assert.deepEqual(w[2], [[60, 180, 1]]);
  w = core.removeRange(w, 2, 90, 100);
  assert.deepEqual(w[2], [[60, 90, 1], [100, 180, 1]]);
  assert.deepEqual(core.invert(w)[2], [[0, 60, 1], [90, 100, 1], [180, 1440, 1]]);
  assert.equal(core.totalMinutes(w), 110);
  assert.equal(core.duration(90), '1 h 30 min');
});

test('wall clock in a time zone, DST aware', () => {
  const wc = core.wallClock(FRI_NOON, 'Europe/Warsaw');
  assert.equal(wc.dateKey, '2026-11-27');
  assert.equal(wc.weekday, 4);
  assert.equal(wc.minute, 12 * H);
  assert.equal(core.wallClock(FRI_NOON, 'UTC').minute, 11 * H);
  assert.equal(core.wallClock(FRI_NOON, 'Asia/Tokyo').minute, 20 * H);
  // summer time: 2026-07-01 10:00 UTC = 12:00 in Warsaw
  assert.equal(core.wallClock(new Date('2026-07-01T10:00:00Z'), 'Europe/Warsaw').minute, 12 * H);
  assert.equal(core.validTimeZone('Europe/Warsaw'), true);
  assert.equal(core.validTimeZone('Mars/Base'), false);
  assert.equal(core.addDays('2026-12-30', 3), '2027-01-02');
});

test('evaluate: on / off / next change', () => {
  const w = week({ fri: ['08:00-16:00'], sat: ['10:00-11:00'] });
  const r = core.evaluate(w, { tz: 'Europe/Warsaw' }, FRI_NOON);
  assert.equal(r.on, true);
  assert.equal(r.next.on, false);
  assert.equal(r.next.label, '16:00');
  assert.equal(r.next.inMinutes, 4 * H);
  const tokyo = core.evaluate(w, { tz: 'Asia/Tokyo' }, FRI_NOON); // 20:00 there
  assert.equal(tokyo.on, false);
  assert.equal(tokyo.next.label, 'Sat 10:00');
  assert.equal(tokyo.next.dateKey, '2026-11-28');
  // overnight Sun → Mon is one period, Monday 03:00 is ON
  const night = week({ sun: ['22:00-24:00'], mon: ['00:00-06:00'] });
  const mon3 = core.evaluate(night, { tz: 'UTC' }, new Date('2026-11-30T03:00:00Z'));
  assert.equal(mon3.on, true);
  assert.equal(mon3.next.label, '06:00');
  assert.equal(core.edges(night, 0).list.length, 2);
  // empty / full week
  assert.deepEqual(core.evaluate(core.emptyWeek(), {}, FRI_NOON), { level: 0, on: false, next: null, wc: core.wallClock(FRI_NOON) });
  const full = core.invert(core.emptyWeek());
  assert.equal(core.evaluate(full, {}, FRI_NOON).on, true);
  assert.equal(core.evaluate(full, {}, FRI_NOON).next, null);
});

test('randomization: bounded, keeps order, deterministic, differs per day', () => {
  const w = week({ daily: ['07:00-07:20', '18:00-23:00'] });
  const plan = core.edges(w, 60);
  // 07:00-07:20 is short → its edges may move < 10 min; evening edges the full hour
  const byAt = Object.fromEntries(plan.list.map((e) => [e.at % 1440, e.max]));
  assert.equal(byAt[7 * H], 9);
  assert.equal(byAt[7 * H + 20], 9);
  assert.equal(byAt[18 * H], 60);
  assert.equal(byAt[23 * H], 60);

  const shifts = new Set();
  for (let day = 0; day < 60; day++) {
    const now = new Date(Date.UTC(2026, 10, 2 + day, 12));
    const { occ } = core.occurrences(w, { tz: 'UTC', randomize: 60, seed: 'node-1' }, now);
    for (let i = 1; i < occ.length; i++) {
      assert.ok(occ[i].t > occ[i - 1].t, 'order kept');
      assert.equal(occ[i].from, occ[i - 1].to, 'continuous');
    }
    for (const o of occ) {
      assert.ok(Math.abs(o.shift) <= 60);
      shifts.add(o.shift);
    }
  }
  assert.ok(shifts.size > 30, 'offsets vary');
  const a = core.evaluate(w, { tz: 'UTC', randomize: 60, seed: 'x' }, FRI_NOON);
  const b = core.evaluate(w, { tz: 'UTC', randomize: 60, seed: 'x' }, FRI_NOON);
  assert.deepEqual(a, b);
  const c = core.evaluate(w, { tz: 'UTC', randomize: 60, seed: 'y' }, FRI_NOON);
  assert.notEqual(a.next.minute, c.next.minute);
});

test('dayPreview shows the real (randomized) times', () => {
  const w = week({ daily: ['18:00-23:00'] });
  assert.deepEqual(core.dayPreview(w, { tz: 'UTC' }, FRI_NOON, 4), [[18 * H, 23 * H, 1]]);
  const p = core.dayPreview(w, { tz: 'UTC', randomize: 30, seed: 's' }, FRI_NOON, 4);
  assert.equal(p.length, 1);
  assert.ok(Math.abs(p[0][0] - 18 * H) <= 30 && Math.abs(p[0][1] - 23 * H) <= 30);
  const night = week({ daily: ['22:00-06:00'] });
  assert.deepEqual(core.dayPreview(night, { tz: 'UTC' }, FRI_NOON, 4), [[0, 6 * H, 1], [22 * H, 1440, 1]]);
  assert.deepEqual(core.dayPreview(core.invert(core.emptyWeek()), {}, FRI_NOON, 0), [[0, 1440, 1]]);
});

test('active periods (incl. yearly across new year)', () => {
  const season = [{ from: '2026-12-01', to: '2027-03-31', yearly: true }];
  assert.equal(core.inPeriods(season, '2026-11-27'), false);
  assert.equal(core.inPeriods(season, '2027-01-15'), true);
  assert.equal(core.inPeriods(season, '2031-12-01'), true);
  assert.equal(core.nextPeriodChange(season, '2026-11-27'), '2026-12-01');
  assert.equal(core.nextPeriodChange(season, '2027-02-01'), '2027-04-01');
  const once = [{ from: '2026-12-24', to: '', yearly: false }];
  assert.equal(core.inPeriods(once, '2030-01-01'), true);
  assert.equal(core.inPeriods(once, '2026-12-23'), false);
  assert.equal(core.inPeriods([], '2026-01-01'), true);
  assert.deepEqual(core.normalizePeriods([{ from: '', to: '' }, { from: '2026-01-01' }]), [
    { from: '2026-01-01', to: '', yearly: false },
  ]);
  assert.throws(() => core.normalizePeriods([{ from: '1.12.2026' }]), /2026-12-01/);
});

test('states: paint over / fit, conflicts, later wins on import', () => {
  let w = core.emptyWeek();
  w = core.paint(w, 0, 6 * H, 10 * H, 1);
  w = core.paint(w, 0, 7 * H, 8 * H, 2); // over (default)
  assert.deepEqual(w[0], [[6 * H, 7 * H, 1], [7 * H, 8 * H, 2], [8 * H, 10 * H, 1]]);
  assert.deepEqual(core.conflicts(w, 0, 5 * H, 9 * H, 3), [[6 * H, 7 * H, 1], [7 * H, 8 * H, 2], [8 * H, 9 * H, 1]]);
  assert.deepEqual(core.conflicts(w, 0, 5 * H, 9 * H, 1), [[7 * H, 8 * H, 2]]);
  const fit = core.paint(w, 0, 5 * H, 12 * H, 3, 'fit'); // only free time
  assert.deepEqual(fit[0], [[5 * H, 6 * H, 3], [6 * H, 7 * H, 1], [7 * H, 8 * H, 2], [8 * H, 10 * H, 1], [10 * H, 12 * H, 3]]);
  const same = core.paint(w, 0, 5 * H, 12 * H, 1, 'fit'); // same state merges around the other one
  assert.deepEqual(same[0], [[5 * H, 7 * H, 1], [7 * H, 8 * H, 2], [8 * H, 12 * H, 1]]);
  const over = core.paint(w, 0, 5 * H, 12 * H, 3, 'over');
  assert.deepEqual(over[0], [[5 * H, 12 * H, 3]]);
  assert.deepEqual(core.paint(w, 0, 0, 1440, 0)[0], []); // state 0 erases
  assert.equal(core.stateAt(w, 0, 7.5 * H), 2);
  assert.equal(core.stateAt(w, 0, 11 * H), 0);
  assert.equal(core.maxState(w), 2);
  assert.deepEqual(core.stateMinutes(w), { 0: core.WEEK - 4 * H, 1: 3 * H, 2: 1 * H });
  // text: =N, later ranges win
  const t = core.parseText('mon-fri 05:30-07:30=2, 07:30-12:00, 12:00-19:00=2\nmon 06:00-06:30=0');
  assert.deepEqual(t[0], [[5 * H + 30, 6 * H, 2], [6 * H + 30, 7 * H + 30, 2], [7 * H + 30, 12 * H, 1], [12 * H, 19 * H, 2]]);
  assert.equal(core.exportText(t).split('\n')[1], 'Tue 05:30-07:30=2, 07:30-12:00, 12:00-19:00=2');
  assert.deepEqual(core.importText(core.exportJSON(t)).schedule, t);
  assert.deepEqual(core.normalize([[[0, 60, 3], { from: '2:00', to: '3:00', state: 4 }], [], [], [], [], [], []])[0], [[0, 60, 3], [120, 180, 4]]);
  assert.throws(() => core.parseRange('1-2=16'), /state must be 0–15/);
});

test('states: evaluation, edges between states, randomization keeps order', () => {
  // Fri: 05:30-07:30 = 2, 07:30-12:00 = 1, 12:00-19:00 = 2
  const w = core.parseText('daily 05:30-07:30=2, 07:30-12:00=1, 12:00-19:00=2');
  const r = core.evaluate(w, { tz: 'Europe/Warsaw' }, FRI_NOON); // 12:00 exactly
  assert.equal(r.level, 2);
  assert.equal(r.on, true);
  assert.equal(r.next.level, 0);
  assert.equal(r.next.label, '19:00');
  const r2 = core.evaluate(w, { tz: 'Europe/Warsaw' }, new Date('2026-11-27T07:00:00Z')); // 08:00
  assert.equal(r2.level, 1);
  assert.equal(r2.next.level, 2);
  assert.equal(r2.next.label, '12:00');
  const plan = core.edges(w, 0);
  assert.equal(plan.list.length, 4 * 7);
  assert.deepEqual(plan.list.slice(0, 4).map((e) => [e.at, e.from, e.to]), [[330, 0, 2], [450, 2, 1], [720, 1, 2], [1140, 2, 0]]);
  for (let day = 0; day < 30; day++) {
    const { occ } = core.occurrences(w, { tz: 'UTC', randomize: 45, seed: 'n' }, new Date(Date.UTC(2026, 10, 1 + day, 12)));
    for (let i = 1; i < occ.length; i++) {
      assert.ok(occ[i].t > occ[i - 1].t);
      assert.equal(occ[i].from, occ[i - 1].to);
    }
  }
  const p = core.dayPreview(w, { tz: 'UTC' }, FRI_NOON, 4);
  assert.deepEqual(p, [[330, 450, 2], [450, 720, 1], [720, 1140, 2]]);
  // one state all week
  const all = core.paint(core.invert(core.emptyWeek()).map((d) => d.map((x) => [x[0], x[1], 3])), 0, 0, 0, 3);
  assert.deepEqual(core.evaluate(all, {}, FRI_NOON), { level: 3, on: true, next: null, wc: core.wallClock(FRI_NOON) });
});

test('states config and values', () => {
  const st = core.normalizeStates([{ name: '22 °C', value: '22', vt: 'num' }, { name: '', value: '22.5' }, { name: 'x', value: '{"a":1}', vt: 'json' }]);
  assert.deepEqual(st.map((x) => x.name), ['22 °C', 'ON', 'x']);
  assert.equal(core.stateValue(st[0], 0), 22);
  assert.equal(core.stateValue(st[1], 1), 22.5);
  assert.deepEqual(core.stateValue(st[2], 2), { a: 1 });
  assert.equal(core.stateValue({ value: '', vt: 'num' }, 4), 4);
  assert.equal(core.stateValue({ value: 'true', vt: 'bool' }, 1), true);
  assert.equal(core.stateValue({ value: 'hot', vt: 'str' }, 1), 'hot');
  assert.throws(() => core.stateValue({ value: 'abc', vt: 'num' }, 3), /not a number/);
  assert.deepEqual(core.normalizeStates(undefined).map((x) => x.name), ['OFF', 'ON']);
});
