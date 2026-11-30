'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createRED, sleep } = require('./helper');
const calendar = require('../afya-week-calendar/afya-week-calendar.js');

// a fixed clock: Friday 2026-11-27, 12:00 in Warsaw
let clock = new Date('2026-11-27T11:00:00Z');
calendar.now = () => clock;
const at = (iso) => { clock = new Date(iso); };

const SCHEDULE = [[], [], [], [], [[480, 960]], [[600, 660]], []]; // Fri 08–16, Sat 10–11

// every node is closed after its test, also when the test fails (ticks would keep running)
const opened = [];
test.afterEach(async () => {
  for (const n of opened.splice(0)) await n.close();
});

function setup(config) {
  const RED = createRED();
  calendar(RED);
  const node = RED.create('afya-week-calendar', {
    schedule: SCHEDULE, timezone: 'Europe/Warsaw', randomize: 0, outputType: 'bool', sendOnStart: false, lang: 'en', ...config,
  });
  opened.push(node);
  return { RED, node };
}

test('settings validation', () => {
  assert.match(calendar.settings({ schedule: SCHEDULE, timezone: 'Mars/Base' }).error, /unknown time zone/);
  assert.match(calendar.settings({ schedule: [[]] }).error, /7 days/);
  assert.match(calendar.settings({ schedule: SCHEDULE, periodMode: 'periods', periods: [{ from: 'x' }] }).error, /2026-12-01/);
  const ok = calendar.settings({ schedule: SCHEDULE, randomize: '9999', outputType: 'num' });
  assert.equal(ok.randomize, 720);
  assert.equal(ok.output, 'num');
  assert.deepEqual(ok.values, [0, 1]);
  assert.deepEqual(calendar.scheduleFrom('fri 08:00-16:00')[4], [[480, 960, 1]]);
  assert.deepEqual(calendar.scheduleFrom({ schedule: { fri: ['8-16=3'] } })[4], [[480, 960, 3]]);
  assert.match(calendar.settings({ schedule: SCHEDULE, states: [{}, { value: 'abc', vt: 'num' }] }).error, /value of state 1/);
});

test('answers with the current state, status and context variable', async () => {
  at('2026-11-27T11:00:00Z');
  const { RED, node } = setup({ variableName: 'heating', scope: 'flow', topic: 'boiler' });
  assert.deepEqual(node.lastStatus(), { fill: 'green', shape: 'dot', text: '12:00 · ON · 4 h left' });
  await node.receive({ payload: 1764241200000, keep: 'me' });
  const msg = node.sent[0];
  assert.equal(msg.payload, true);
  assert.equal(msg.keep, 'me');
  assert.equal(msg.topic, 'boiler');
  assert.equal(msg.calendar.reason, 'schedule');
  assert.equal(msg.calendar.next.time, '16:00');
  assert.equal(msg.calendar.localTime, '2026-11-27 12:00');
  const v = RED.context.flow.get('heating');
  assert.equal(v.value, true);
  assert.equal(v.timezone, 'Europe/Warsaw');
  await node.close();
});

test('sends a message only when the state changes (every minute tick)', async () => {
  at('2026-11-27T14:58:00Z'); // 15:58
  const { node } = setup({ outputType: 'num' });
  node._tick();
  assert.equal(node.sent.length, 0); // no change, nothing sent
  at('2026-11-27T15:00:00Z'); // 16:00
  node._tick();
  assert.equal(node.sent.length, 1);
  assert.equal(node.sent[0].payload, 0);
  assert.equal(node.sent[0].calendar.next.label, 'Sat 10:00');
  assert.equal(node.lastStatus().text, '16:00 · OFF · 18 h left');
  at('2026-11-27T15:01:00Z');
  node._tick();
  assert.equal(node.sent.length, 1);
  await node.receive({}); // a query always answers
  assert.equal(node.sent.length, 2);
  await node.close();
});

test('sends the state after deploy', async () => {
  at('2026-11-27T11:00:00Z');
  const { node } = setup({ sendOnStart: true, outputType: 'str' });
  await sleep(150);
  assert.equal(node.sent.length, 1);
  assert.equal(node.sent[0].payload, 'on');
  await node.close();
});

test('manual on / off until the schedule changes, auto, toggle', async () => {
  at('2026-11-27T11:00:00Z'); // ON by schedule
  const { node } = setup({});
  await node.receive({ payload: 'off' });
  assert.equal(node.sent.at(-1).payload, false);
  assert.equal(node.sent.at(-1).calendar.reason, 'override');
  assert.equal(node.lastStatus().fill, 'blue');
  at('2026-11-27T14:00:00Z'); // still in the same ON period → still manual OFF
  await node.receive({});
  assert.equal(node.sent.at(-1).payload, false);
  at('2026-11-27T15:30:00Z'); // 16:30 – the schedule switched OFF → manual mode ends
  await node.receive({});
  assert.equal(node.sent.at(-1).calendar.reason, 'schedule');
  at('2026-11-28T09:10:00Z'); // Sat 10:10 → ON
  await node.receive({ payload: 'toggle' });
  assert.equal(node.sent.at(-1).payload, false);
  await node.receive({ payload: 'AUTO' });
  assert.equal(node.sent.at(-1).payload, true);
  await node.close();
});

test('enable / disable', async () => {
  at('2026-11-27T11:00:00Z');
  const { node } = setup({});
  await node.receive({ payload: 'disable' });
  assert.equal(node.sent.at(-1).payload, false);
  assert.equal(node.sent.at(-1).calendar.reason, 'disabled');
  assert.equal(node.lastStatus().fill, 'yellow');
  await node.receive({ enable: true });
  assert.equal(node.sent.at(-1).payload, true);
  await node.close();
});

test('active period: outside → OFF with the date it starts', async () => {
  at('2026-11-27T11:00:00Z');
  const { node } = setup({ periodMode: 'periods', periods: [{ from: '2026-12-01', to: '2027-03-31', yearly: true }] });
  await node.receive({});
  assert.equal(node.sent.at(-1).payload, false);
  assert.equal(node.sent.at(-1).calendar.reason, 'inactive');
  assert.equal(node.lastStatus().text, '12:00 · inactive · from 2026-12-01');
  at('2026-12-04T11:00:00Z'); // Friday in the season
  await node.receive({});
  assert.equal(node.sent.at(-1).payload, true);
  await node.close();
});

test('msg.schedule replaces the schedule, bad input → catch', async () => {
  at('2026-11-27T11:00:00Z');
  const { node } = setup({});
  await node.receive({ schedule: 'fri 13:00-14:00' });
  assert.equal(node.sent.at(-1).payload, false);
  assert.equal(node.sent.at(-1).calendar.next.time, '13:00');
  const r = await node.receive({ schedule: 'blah 1-2' });
  assert.match(r.error.message, /unknown day/);
  await node.close();
});

test('config error → done(err), red status', async () => {
  const { node } = setup({ timezone: 'Nowhere/City' });
  assert.equal(node.lastStatus().fill, 'red');
  const r = await node.receive({});
  assert.match(r.error.message, /unknown time zone/);
  await node.close();
});

test('randomized node stays consistent and close stops the timer', async () => {
  at('2026-11-27T11:00:00Z');
  const { node } = setup({ randomize: 30, schedule: [[], [], [], [], [[700, 760]], [], []] }); // Fri 11:40–12:40 ±
  await node.receive({});
  await node.receive({});
  assert.equal(node.sent[0].payload, node.sent[1].payload);
  assert.equal(node.sent[0].calendar.randomize, 30);
  await node.close();
});

// heating: 0 = 22 °C (basal), 1 = 22.5 °C, 2 = 23.5 °C – one calendar instead of two
const HEAT = 'daily 05:30-07:30=2, 07:30-12:00=1, 12:00-19:00=2';
const HEAT_STATES = [
  { name: '22 °C', value: '22', vt: 'num' },
  { name: '22.5 °C', value: '22.5', vt: 'num' },
  { name: '23.5 °C', value: '23.5', vt: 'num' },
];

test('states: value output, names in status and msg.calendar', async () => {
  at('2026-11-27T07:00:00Z'); // 08:00 → state 1
  const { RED, node } = setup({ schedule: calendar.scheduleFrom(HEAT), states: HEAT_STATES, outputType: 'value', variableName: 'heat', scope: 'flow' });
  assert.deepEqual(node.lastStatus(), { fill: 'green', shape: 'dot', text: '08:00 · 22.5 °C · 4 h left' });
  await node.receive({});
  let m = node.sent.at(-1);
  assert.equal(m.payload, 22.5);
  assert.equal(m.calendar.level, 1);
  assert.equal(m.calendar.name, '22.5 °C');
  assert.equal(m.calendar.value, 22.5);
  assert.equal(m.calendar.state, true);
  assert.deepEqual([m.calendar.next.level, m.calendar.next.value, m.calendar.next.time], [2, 23.5, '12:00']);
  assert.equal(RED.context.flow.get('heat').value, 22.5);
  at('2026-11-27T11:00:00Z'); // 12:00 → state 2
  node._tick();
  m = node.sent.at(-1);
  assert.equal(m.payload, 23.5);
  assert.equal(node.lastStatus().text, '12:00 · 23.5 °C · 7 h left');
  at('2026-11-27T19:00:00Z'); // 20:00 → basal
  node._tick();
  m = node.sent.at(-1);
  assert.equal(m.payload, 22);
  assert.equal(m.calendar.level, 0);
  assert.equal(m.calendar.state, false);
  assert.deepEqual(node.lastStatus(), { fill: 'grey', shape: 'ring', text: '20:00 · 22 °C · 9 h 30 min left' });
  await node.close();
});

test('states: number / name output, msg.level override until the next change', async () => {
  at('2026-11-27T07:00:00Z'); // 08:00 → state 1
  const { node } = setup({ schedule: calendar.scheduleFrom(HEAT), states: HEAT_STATES, outputType: 'num' });
  await node.receive({ level: 2 });
  assert.equal(node.sent.at(-1).payload, 2);
  assert.equal(node.sent.at(-1).calendar.reason, 'override');
  assert.equal(node.lastStatus().text, '08:00 · 23.5 °C (manual) · 4 h left');
  at('2026-11-27T11:00:00Z'); // the schedule changes at 12:00 → manual ends
  await node.receive({});
  assert.equal(node.sent.at(-1).calendar.reason, 'schedule');
  const bad = await node.receive({ level: 99 });
  assert.match(bad.error.message, /msg.level must be 0–15/);
  await node.close();
  const { node: n2 } = setup({ schedule: calendar.scheduleFrom(HEAT), states: HEAT_STATES, outputType: 'name' });
  await n2.receive({});
  assert.equal(n2.sent.at(-1).payload, '23.5 °C');
  await n2.close();
  const { node: n3 } = setup({ schedule: calendar.scheduleFrom(HEAT), states: HEAT_STATES, outputType: 'object' });
  await n3.receive({});
  assert.deepEqual(n3.sent.at(-1).payload, { level: 2, value: 23.5, name: '23.5 °C', state: true });
  await n3.close();
});

test('labels in Polish (lang: pl) and system language', async () => {
  at('2026-11-27T11:00:00Z');
  const { node } = setup({ lang: 'pl' });
  assert.deepEqual(node.lastStatus(), { fill: 'green', shape: 'dot', text: '12:00 · ON · zostało 4 h' });
  at('2026-11-27T15:00:00Z');
  node._tick();
  assert.equal(node.sent.at(-1).calendar.next.label, 'Sat 10:00'); // fields never change with the language
  assert.equal(node.sent.at(-1).calendar.name, 'OFF');
  assert.equal(node.lastStatus().text, '16:00 · OFF · zostało 18 h');
  await node.close();
  const i18n = require('../resources/week-i18n.js');
  assert.equal(i18n.resolve('auto', 'pl_PL.UTF-8'), 'pl');
  assert.equal(i18n.resolve('auto', 'pl-PL'), 'pl');
  assert.equal(i18n.resolve('auto', 'de_DE.UTF-8'), 'en');
  assert.equal(i18n.resolve('auto', ''), 'en');
  assert.equal(i18n.resolve('en', 'pl_PL'), 'en');
  assert.equal(i18n.remaining('pl', 3000), '2 dni 2 h');
  assert.equal(i18n.remaining('pl', 1500), '1 dzień 1 h');
  assert.equal(i18n.remaining('en', 3000), '2 d 2 h');
  assert.equal(i18n.remaining('en', 45), '45 min');
});

const ticksOf = (node) => node.sent.filter((m) => Array.isArray(m)).map((m) => m[1]);

test('tick (ON/OFF): every N while ON, payload = timestamp, counted from the start of the period', async () => {
  at('2026-11-27T11:00:00Z'); // Fri 12:00, ON since 08:00 (4 h = 288 000 × 50 ms → a tick right now)
  const { node } = setup({ tick: true, tickEvery: 50, tickUnit: 'ms', topic: 'ksef' });
  const t = node._ticks();
  assert.ok(Math.abs(Date.now() - t.since - 4 * 3600000) < 200);
  assert.equal(t.next, 288000);
  await sleep(180);
  const ticks = ticksOf(node);
  assert.ok(ticks.length >= 3 && ticks.length <= 5, `ticks: ${ticks.length}`);
  assert.equal(typeof ticks[0].payload, 'number');
  assert.ok(Math.abs(ticks[0].payload - Date.now()) < 1000);
  assert.equal(ticks[0].topic, 'ksef');
  assert.equal(ticks[0].calendar.level, 1);
  assert.deepEqual(ticks.map((m) => m.tick.n), ticks.map((m, i) => 288000 + i));
  // 16:00 → OFF: no more ticks, the state message goes to the 1st output
  at('2026-11-27T15:00:00Z');
  node._tick();
  const count = ticksOf(node).length;
  assert.equal(node.sent.at(-1).payload, false);
  await sleep(150);
  assert.equal(ticksOf(node).length, count);
  assert.equal(node._ticks().running, false);
  await node.close();
});

test('tick every 2 h from 08:00: after a restart at 09:30 the next one is at 10:00', async () => {
  at('2026-11-27T08:30:00Z'); // Fri 09:30
  const { node } = setup({ tick: true, tickEvery: 2, tickUnit: 'h' });
  const t = node._ticks();
  assert.equal(t.next, 1); // 08:00 + 1 × 2 h = 10:00
  assert.ok(Math.abs(Date.now() - t.since - 90 * 60000) < 200);
  assert.equal(t.running, true);
  assert.equal(ticksOf(node).length, 0);
  await node.close();
  assert.equal(node._ticks().running, false);
});

test('tick with more states: the value of the current state again every N (also state 0)', async () => {
  at('2026-11-27T05:00:00Z'); // Fri 06:00 → state 0
  const { node } = setup({
    schedule: [[], [], [], [], [[480, 960, 1], [960, 1080, 2]], [], []],
    states: [{ name: 'eco', value: '20', vt: 'num' }, { name: 'comfort', value: '22', vt: 'num' }, { name: 'warm', value: '23', vt: 'num' }],
    outputType: 'value', tick: true, tickEvery: 50, tickUnit: 'ms',
  });
  await sleep(130);
  const ticks = ticksOf(node);
  assert.ok(ticks.length >= 2, `ticks: ${ticks.length}`);
  assert.ok(ticks.every((m) => m.payload === 20 && m.calendar.name === 'eco'));
  at('2026-11-27T07:00:00Z'); // 08:00 → comfort: ticks start again from the change
  node._tick();
  assert.equal(node.sent.filter((m) => !Array.isArray(m)).at(-1).payload, 22);
  await sleep(80);
  assert.equal(ticksOf(node).at(-1).payload, 22);
  assert.equal(ticksOf(node).find((m) => m.payload === 22).tick.n, 0);
  await node.close();
});

test('tick: manual on starts it at once, auto stops it; a too short interval is a config error', async () => {
  at('2026-11-27T19:00:00Z'); // Fri 20:00 → OFF
  const { node } = setup({ tick: true, tickEvery: 1, tickUnit: 'min' });
  assert.equal(node._ticks().running, false);
  await node.receive({ payload: 'on' });
  await sleep(30);
  assert.equal(ticksOf(node).length, 1);
  assert.equal(ticksOf(node)[0].tick.n, 0);
  assert.equal(node._ticks().running, true);
  await node.receive({ payload: 'auto' });
  assert.equal(node._ticks().running, false);
  await node.close();
  assert.match(calendar.settings({ schedule: SCHEDULE, tick: true, tickEvery: 10, tickUnit: 'ms' }).error, /50 ms/);
  assert.equal(calendar.settings({ schedule: SCHEDULE, tick: true, tickEvery: 2, tickUnit: 'h' }).tick, 7200000);
  assert.equal(calendar.settings({ schedule: SCHEDULE }).tick, 0);
});

test('button on the node: the current state, plus a tick (also while OFF) when the tick is on', async () => {
  at('2026-11-27T19:00:00Z'); // Fri 20:00 → OFF
  let { node } = setup({ tick: true, tickEvery: 2, tickUnit: 'h', topic: 'ksef' });
  node._trigger();
  const [state, tick] = node.sent.at(-1);
  assert.equal(state.payload, false);
  assert.equal(state.topic, 'ksef');
  assert.equal(typeof tick.payload, 'number');
  assert.equal(tick.tick.manual, true);
  assert.equal(tick.tick.n, null);
  assert.equal(tick.calendar.level, 0);
  ({ node } = setup({})); // without the tick: only the state
  node._trigger();
  assert.equal(node.sent.at(-1).payload, false);
  assert.ok(!Array.isArray(node.sent.at(-1)));
  ({ node } = setup({ timezone: 'Mars/Base' }));
  assert.throws(() => node._trigger(), /unknown time zone/);
});
