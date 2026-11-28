/**
 * AFYA week calendar – weekly time switch: true/false (1/0) by the current time in a time zone,
 * optional ± random offset of every switching time and active date periods.
 * (C) 2026 Marcin Chuć · MIT
 */
'use strict';

const core = require('../resources/week-core.js');

/** Output values: [ON, OFF]. */
const OUTPUTS = { bool: [true, false], num: [1, 0], str: ['on', 'off'] };
const MAX_RANDOM = 720;

/** Validated settings of a node → { days, tz, randomize, periods, values } or { error }. */
function settings(config) {
  try {
    const days = core.normalize(config.schedule);
    const tz = String(config.timezone || '').trim();
    if (!core.validTimeZone(tz)) return { error: `unknown time zone "${tz}"` };
    const randomize = Math.max(0, Math.min(MAX_RANDOM, Math.round(Number(config.randomize) || 0)));
    const periods = config.periodMode === 'periods' ? core.normalizePeriods(config.periods) : [];
    const values = OUTPUTS[config.outputType] || OUTPUTS.bool;
    return { days, tz, randomize, periods, values };
  } catch (e) {
    return { error: e.message };
  }
}

/** Schedule from a message: export JSON / text, { schedule }, { mon: [...] } or the 7-day array. */
function scheduleFrom(value) {
  if (typeof value === 'string') return core.importText(value).schedule;
  if (value && typeof value === 'object' && !Array.isArray(value) && value.schedule !== undefined) {
    return core.normalize(value.schedule);
  }
  return core.normalize(value);
}

module.exports = function (RED) {
  // the editor shows the clock of the Node-RED host (Docker often runs in UTC)
  if (RED.httpAdmin && RED.auth) {
    RED.httpAdmin.get('/afya-week-calendar/server-time', RED.auth.needsPermission('flows.read'), (req, res) => {
      const wc = core.wallClock(new Date(), '');
      res.json({ timezone: core.systemTimeZone(), envTZ: process.env.TZ || '', dateKey: wc.dateKey, hhmm: wc.hhmm, weekday: wc.weekday });
    });
  }

  function AFYAWeekCalendar(config) {
    RED.nodes.createNode(this, config);
    const node = this;

    const scope = config.scope === 'flow' ? 'flow' : 'global';
    const { key, store } = RED.util.parseContextStore(String(config.variableName || '').trim());
    const topic = String(config.topic || '');
    const seed = node.id; // random offsets differ between nodes, but survive a restart

    let s = settings(config);
    let enabled = true;
    let override = null; // { on, scheduled } – manual ON/OFF until the schedule itself changes
    let last = null;
    let timer = null;
    let startTimer = null;
    let shownStatus = '';
    let published = '';

    function compute() {
      const sch = core.evaluate(s.days, { tz: s.tz, randomize: s.randomize, seed }, module.exports.now());
      const active = core.inPeriods(s.periods, sch.wc.dateKey);
      if (override && override.scheduled !== sch.on) override = null; // the schedule moved on
      let on = sch.on;
      let reason = 'schedule';
      if (!enabled) { on = false; reason = 'disabled'; }
      else if (!active) { on = false; reason = 'inactive'; }
      else if (override) { on = override.on; reason = 'override'; }
      return {
        on,
        reason,
        scheduled: sch.on,
        active,
        next: sch.next,
        wc: sch.wc,
        periodChange: s.periods.length ? core.nextPeriodChange(s.periods, sch.wc.dateKey) : null,
      };
    }

    function info(st) {
      return {
        state: st.on,
        reason: st.reason,
        scheduled: st.scheduled,
        enabled,
        active: st.active,
        next: st.next
          ? {
            state: st.next.on,
            date: st.next.dateKey,
            time: core.hhmm(st.next.minute),
            label: st.next.label,
            inMinutes: Math.max(0, Math.round(st.next.inMinutes)),
          }
          : null,
        periodChange: st.periodChange,
        timezone: s.tz || core.systemTimeZone(),
        localTime: `${st.wc.dateKey} ${st.wc.hhmm}`,
        randomize: s.randomize,
      };
    }

    const value = (st) => (st.on ? s.values[0] : s.values[1]);

    function showStatus(st) {
      const next = st.next ? st.next.label : null;
      let fill;
      let shape;
      let text;
      if (st.reason === 'disabled') [fill, shape, text] = ['yellow', 'ring', 'disabled · OFF'];
      else if (st.reason === 'inactive') {
        [fill, shape, text] = ['grey', 'ring', 'inactive' + (st.periodChange ? ` · from ${st.periodChange}` : '')];
      } else {
        const label = (st.on ? 'ON' : 'OFF') + (st.reason === 'override' ? ' (manual)' : '');
        if (next) text = st.on ? `${label} · until ${next}` : `${label} · ON at ${next}`;
        else text = st.on ? `${label} · always` : `${label} · no ON times`;
        fill = st.reason === 'override' ? 'blue' : st.on ? 'green' : 'grey';
        shape = st.on ? 'dot' : 'ring';
      }
      const sig = fill + shape + text;
      if (sig !== shownStatus) {
        shownStatus = sig;
        node.status({ fill, shape, text });
      }
    }

    function publish(st) {
      if (!key) return;
      const data = { value: value(st), ...info(st) };
      const sig = JSON.stringify(data);
      if (sig === published) return;
      published = sig;
      node.context()[scope].set(key, { ...data, timestamp: Date.now() }, store);
    }

    function refresh(st) {
      showStatus(st);
      publish(st);
      last = st;
    }

    function message(msg, st) {
      msg.payload = value(st);
      if (topic) msg.topic = topic;
      msg.calendar = info(st);
      return msg;
    }

    /** Every minute (at hh:mm:00): sends a message when the output changed. */
    function tick() {
      const st = compute();
      const changed = !last || last.on !== st.on;
      refresh(st);
      if (changed) node.send(message({}, st));
    }

    node._tick = tick; // for tests

    function plan() {
      const ms = 60000 - (Date.now() % 60000) + 20;
      timer = setTimeout(() => {
        tick();
        plan();
      }, ms);
    }

    if (s.error) {
      node.status({ fill: 'red', shape: 'ring', text: `config error: ${s.error}` });
    } else {
      refresh(compute());
      plan();
      if (config.sendOnStart !== false) {
        startTimer = setTimeout(() => {
          startTimer = null;
          const st = compute();
          refresh(st);
          node.send(message({}, st));
        }, 100);
      }
    }

    node.on('input', (msg, send, done) => {
      if (msg.schedule !== undefined) {
        try {
          const days = scheduleFrom(msg.schedule);
          s = { ...(s.error ? settings({ ...config, schedule: [] }) : s), days };
          if (s.error) return done(new Error(`AFYA week calendar: ${s.error}`));
          if (!timer) plan();
        } catch (e) {
          return done(new Error(`AFYA week calendar: msg.schedule – ${e.message}`));
        }
      }
      if (s.error) return done(new Error(`AFYA week calendar: ${s.error}`));

      if (typeof msg.enable === 'boolean') enabled = msg.enable;
      const cmd = typeof msg.payload === 'string' ? msg.payload.trim().toLowerCase() : '';
      if (cmd === 'enable') enabled = true;
      else if (cmd === 'disable') enabled = false;
      else if (cmd === 'auto' || cmd === 'reset') override = null;
      else if (cmd === 'on' || cmd === 'off' || cmd === 'toggle') {
        const now = compute();
        const on = cmd === 'toggle' ? !now.on : cmd === 'on';
        override = { on, scheduled: now.scheduled };
      }

      const st = compute();
      refresh(st);
      send(message(msg, st));
      done();
    });

    node.on('close', (removed, done) => {
      if (timer) clearTimeout(timer);
      if (startTimer) clearTimeout(startTimer);
      timer = null;
      startTimer = null;
      done();
    });
  }

  RED.nodes.registerType('afya-week-calendar', AFYAWeekCalendar);
};

module.exports.settings = settings;
module.exports.scheduleFrom = scheduleFrom;
/** Clock of the node (replaced in tests). */
module.exports.now = () => new Date();
