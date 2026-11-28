/**
 * AFYA week calendar – weekly time switch with states 0–15 painted on a week calendar: sends the
 * state (number, value, name or true/false) by the current time in a time zone, optional
 * ± random offset of every switching time and active date periods.
 * (C) 2026 Marcin Chuć · MIT
 */
'use strict';

const core = require('../resources/week-core.js');
const i18n = require('../resources/week-i18n.js');

const OUTPUT_TYPES = ['bool', 'num', 'str', 'value', 'name', 'object'];
const MAX_RANDOM = 720;

/** Validated settings of a node → { days, tz, randomize, periods, states, values, output } or { error }. */
function settings(config) {
  try {
    const days = core.normalize(config.schedule);
    const tz = String(config.timezone || '').trim();
    if (!core.validTimeZone(tz)) return { error: `unknown time zone "${tz}"` };
    const randomize = Math.max(0, Math.min(MAX_RANDOM, Math.round(Number(config.randomize) || 0)));
    const periods = config.periodMode === 'periods' ? core.normalizePeriods(config.periods) : [];
    const states = core.normalizeStates(config.states);
    const values = states.map((st, i) => {
      try {
        return core.stateValue(st, i);
      } catch (e) {
        throw new Error(`value of state ${i} (${st.name}): ${e.message.replace(/^state \d+: /, '')}`);
      }
    });
    const output = OUTPUT_TYPES.includes(config.outputType) ? config.outputType : 'bool';
    return { days, tz, randomize, periods, states, values, output };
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
      res.json({ now: Date.now(), timezone: core.systemTimeZone(), envTZ: process.env.TZ || '', dateKey: wc.dateKey, hhmm: wc.hhmm, weekday: wc.weekday });
    });
  }

  function AFYAWeekCalendar(config) {
    RED.nodes.createNode(this, config);
    const node = this;

    const scope = config.scope === 'flow' ? 'flow' : 'global';
    const { key, store } = RED.util.parseContextStore(String(config.variableName || '').trim());
    const topic = String(config.topic || '');
    const seed = node.id; // random offsets differ between nodes, but survive a restart
    const lang = i18n.resolve(config.lang, i18n.serverLocale()); // labels: system language / en / pl
    const T = (k, v) => i18n.t(lang, k, v);

    let s = settings(config);
    let enabled = true;
    let override = null; // { level, scheduled } – manual state until the schedule itself changes
    let last = null;
    let timer = null;
    let startTimer = null;
    let shownStatus = '';
    let published = '';

    const nameOf = (level) => (s.states[level] ? s.states[level].name : core.defaultStateName(level));
    const valueOf = (level) => (level < s.values.length ? s.values[level] : level);

    function compute() {
      const sch = core.evaluate(s.days, { tz: s.tz, randomize: s.randomize, seed }, module.exports.now());
      const active = core.inPeriods(s.periods, sch.wc.dateKey);
      if (override && override.scheduled !== sch.level) override = null; // the schedule moved on
      let level = sch.level;
      let reason = 'schedule';
      if (!enabled) { level = 0; reason = 'disabled'; }
      else if (!active) { level = 0; reason = 'inactive'; }
      else if (override) { level = override.level; reason = 'override'; }
      return {
        level,
        reason,
        scheduled: sch.level,
        active,
        next: sch.next,
        wc: sch.wc,
        periodChange: s.periods.length ? core.nextPeriodChange(s.periods, sch.wc.dateKey) : null,
      };
    }

    function payload(level) {
      switch (s.output) {
        case 'num': return level;
        case 'str': return level > 0 ? 'on' : 'off';
        case 'value': return valueOf(level);
        case 'name': return nameOf(level);
        case 'object': return { level, value: valueOf(level), name: nameOf(level), state: level > 0 };
        default: return level > 0;
      }
    }

    function info(st) {
      return {
        state: st.level > 0,
        level: st.level,
        name: nameOf(st.level),
        value: valueOf(st.level),
        reason: st.reason,
        scheduled: st.scheduled > 0,
        scheduledLevel: st.scheduled,
        enabled,
        active: st.active,
        next: st.next
          ? {
            state: st.next.level > 0,
            level: st.next.level,
            name: nameOf(st.next.level),
            value: valueOf(st.next.level),
            date: st.next.dateKey,
            time: core.hhmm(st.next.minute),
            label: st.next.label, // a field – the same in every language (only status texts are translated)
            inMinutes: Math.max(0, Math.ceil(st.next.inMinutes - 1e-6)),
          }
          : null,
        periodChange: st.periodChange,
        timezone: s.tz || core.systemTimeZone(),
        localTime: `${st.wc.dateKey} ${st.wc.hhmm}`,
        randomize: s.randomize,
      };
    }

    /** Status at the dot: current time · state · how long it still lasts. */
    function showStatus(st) {
      const next = st.next;
      const now = st.wc.hhmm;
      let fill;
      let shape;
      let text;
      if (st.reason === 'disabled') [fill, shape, text] = ['yellow', 'ring', `${now} · ${T('disabled')} · ${nameOf(0)}`];
      else if (st.reason === 'inactive') {
        [fill, shape, text] = ['grey', 'ring', `${now} · ${T('inactive')}` + (st.periodChange ? ` · ${T('fromDate', { d: st.periodChange })}` : '')];
      } else {
        const label = nameOf(st.level) + (st.reason === 'override' ? ` (${T('manual')})` : '');
        let rest;
        if (next) rest = T('left', { t: i18n.remaining(lang, Math.ceil(next.inMinutes - 1e-6)) });
        else rest = st.level > 0 ? T('always') : T('nothing');
        text = `${now} · ${label} · ${rest}`;
        fill = st.reason === 'override' ? 'blue' : st.level > 0 ? 'green' : 'grey';
        shape = st.level > 0 ? 'dot' : 'ring';
      }
      const sig = fill + shape + text;
      if (sig !== shownStatus) {
        shownStatus = sig;
        node.status({ fill, shape, text });
      }
    }

    function publish(st) {
      if (!key) return;
      // value = what the node sends (payload); stateValue = the configured value of the state
      const data = { ...info(st), value: payload(st.level), stateValue: valueOf(st.level) };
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
      msg.payload = payload(st.level);
      if (topic) msg.topic = topic;
      msg.calendar = info(st);
      return msg;
    }

    /** Every minute (at hh:mm:00): sends a message when the state changed. */
    function tick() {
      const st = compute();
      const changed = !last || last.level !== st.level;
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
      node.status({ fill: 'red', shape: 'ring', text: T('configError', { e: s.error }) });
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
      else if (cmd === 'on' || cmd === 'off' || cmd === 'toggle' || msg.level !== undefined) {
        const now = compute();
        let level;
        if (msg.level !== undefined) {
          level = Number(msg.level);
          if (!Number.isInteger(level) || level < 0 || level > core.MAX_STATE) {
            return done(new Error(`AFYA week calendar: msg.level must be 0–${core.MAX_STATE}`));
          }
        } else if (cmd === 'toggle') level = now.level > 0 ? 0 : 1;
        else level = cmd === 'on' ? 1 : 0;
        override = { level, scheduled: now.scheduled };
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
