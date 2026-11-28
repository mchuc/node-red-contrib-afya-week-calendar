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

function setup(config) {
  const RED = createRED();
  calendar(RED);
  const node = RED.create('afya-week-calendar', {
    schedule: SCHEDULE, timezone: 'Europe/Warsaw', randomize: 0, outputType: 'bool', sendOnStart: false, ...config,
  });
  return { RED, node };
}

test('settings validation', () => {
  assert.match(calendar.settings({ schedule: SCHEDULE, timezone: 'Mars/Base' }).error, /unknown time zone/);
  assert.match(calendar.settings({ schedule: [[]] }).error, /7 days/);
  assert.match(calendar.settings({ schedule: SCHEDULE, periodMode: 'periods', periods: [{ from: 'x' }] }).error, /2026-12-01/);
  const ok = calendar.settings({ schedule: SCHEDULE, randomize: '9999', outputType: 'num' });
  assert.equal(ok.randomize, 720);
  assert.deepEqual(ok.values, [1, 0]);
  assert.deepEqual(calendar.scheduleFrom('fri 08:00-16:00')[4], [[480, 960]]);
  assert.deepEqual(calendar.scheduleFrom({ schedule: { fri: ['8-16'] } })[4], [[480, 960]]);
});

test('answers with the current state, status and context variable', async () => {
  at('2026-11-27T11:00:00Z');
  const { RED, node } = setup({ variableName: 'heating', scope: 'flow', topic: 'boiler' });
  assert.deepEqual(node.lastStatus(), { fill: 'green', shape: 'dot', text: 'ON · until 16:00' });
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
  assert.equal(node.lastStatus().text, 'OFF · ON at Sat 10:00');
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
  assert.equal(node.lastStatus().text, 'inactive · from 2026-12-01');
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
