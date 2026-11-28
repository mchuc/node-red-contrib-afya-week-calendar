/**
 * AFYA week calendar – shared core, used by the runtime (Node.js) and by the editor (browser).
 * (C) 2026 Marcin Chuć · MIT
 *
 * A schedule is an array of 7 days (0 = Monday … 6 = Sunday). Every day is a sorted list of
 * non-overlapping [startMinute, endMinute, state] pieces, minutes 0–1440 (1440 = 24:00).
 * State 0 is the basal state – all time that is not painted. States 1–15 are painted; two
 * pieces never overlap. The older form [startMinute, endMinute] means state 1 (ON).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.AfyaWeekCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const DAY = 1440;
  const WEEK = 7 * DAY;
  const MAX_STATE = 15;
  const DAY_KEYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
  const DAY_SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  /** Pastel colour of every state in the editor (0 = basal, not painted) … */
  const STATE_COLORS = [
    '#E3E8EB', '#A8DDCB', '#F9C89B', '#AFC8F0', '#F4AFAF', '#CDB8EC', '#F2DE96', '#9FDCE6',
    '#F5B8D6', '#C5DFA0', '#DCC3A8', '#B8C4D9', '#F7C6B0', '#A9DDB8', '#E2B9E8', '#CFD6DA',
  ];
  /** … and its deeper shade for edges, markers and text on white. */
  const STATE_BORDERS = [
    '#A9B4BB', '#4FA88C', '#E0954E', '#6890D2', '#D86F6F', '#9A7ECF', '#C7A73C', '#46ABBE',
    '#D7799F', '#88B653', '#AC8A63', '#7D8EAD', '#DC8A66', '#58AC74', '#B378BE', '#93A1A9',
  ];

  /** Day names accepted on import (English + Polish, with and without diacritics). */
  const DAY_ALIASES = {
    mo: 0, mon: 0, monday: 0, pn: 0, pon: 0, poniedzialek: 0, 'poniedziałek': 0,
    tu: 1, tue: 1, tues: 1, tuesday: 1, wt: 1, wto: 1, wtorek: 1,
    we: 2, wed: 2, wednesday: 2, sr: 2, 'śr': 2, sro: 2, 'śro': 2, sroda: 2, 'środa': 2,
    th: 3, thu: 3, thur: 3, thurs: 3, thursday: 3, cz: 3, czw: 3, czwartek: 3,
    fr: 4, fri: 4, friday: 4, pt: 4, pia: 4, 'pią': 4, piatek: 4, 'piątek': 4,
    sa: 5, sat: 5, saturday: 5, sb: 5, so: 5, sob: 5, sobota: 5,
    su: 6, sun: 6, sunday: 6, nd: 6, nie: 6, ndz: 6, niedziela: 6,
  };
  const DAY_GROUPS = {
    daily: [0, 1, 2, 3, 4, 5, 6], everyday: [0, 1, 2, 3, 4, 5, 6], all: [0, 1, 2, 3, 4, 5, 6],
    week: [0, 1, 2, 3, 4, 5, 6], codziennie: [0, 1, 2, 3, 4, 5, 6], wszystkie: [0, 1, 2, 3, 4, 5, 6],
    weekdays: [0, 1, 2, 3, 4], workdays: [0, 1, 2, 3, 4], weekday: [0, 1, 2, 3, 4], robocze: [0, 1, 2, 3, 4],
    weekend: [5, 6], weekends: [5, 6],
  };

  // ---------------------------------------------------------------- minutes / ranges

  const pad = (n) => String(n).padStart(2, '0');
  const clampMin = (m) => Math.max(0, Math.min(DAY, Math.round(m)));

  /** 0–1440 → "HH:MM" (1440 → "24:00"). */
  function hhmm(min) {
    const m = clampMin(min);
    return pad(Math.floor(m / 60)) + ':' + pad(m % 60);
  }

  /** "7", "07:30", "7.30", "24:00" or a number of minutes → minutes, or NaN. */
  function toMinutes(value) {
    if (typeof value === 'number') return Number.isFinite(value) ? Math.round(value) : NaN;
    const m = /^\s*(\d{1,2})(?:[:.h](\d{2}))?\s*$/.exec(String(value));
    if (!m) return NaN;
    const h = Number(m[1]);
    const mi = m[2] === undefined ? 0 : Number(m[2]);
    if (h > 24 || mi > 59 || (h === 24 && mi > 0)) return NaN;
    return h * 60 + mi;
  }

  function toState(value) {
    if (value === undefined || value === null || value === '') return 1;
    const n = Number(value);
    if (!Number.isInteger(n) || n < 0 || n > MAX_STATE) throw new Error('state must be 0–' + MAX_STATE + ', got "' + value + '"');
    return n;
  }

  /**
   * [s, e] | [s, e, state] | "07:00-09:00" | "07:00-09:00=2" | { from, to, state } → [s, e, state].
   * e ≤ s means overnight. Without a state it is state 1.
   */
  function parseRange(range) {
    let a;
    let b;
    let st;
    if (Array.isArray(range)) [a, b, st] = range;
    else if (range && typeof range === 'object') {
      a = range.from !== undefined ? range.from : range.start;
      b = range.to !== undefined ? range.to : range.end;
      st = range.state !== undefined ? range.state : range.level;
    } else {
      const m = /^\s*([\d.:h]+)\s*(?:-|–|—|to|do)\s*([\d.:h]+)\s*(?:=\s*(\d+))?\s*$/i.exec(String(range));
      if (!m) throw new Error('cannot read the time range "' + String(range) + '" (use e.g. 07:00-09:30 or 07:00-09:30=2)');
      [, a, b, st] = m;
    }
    const s = toMinutes(a);
    const e = toMinutes(b);
    if (!Number.isFinite(s) || !Number.isFinite(e) || s < 0 || e < 0 || s > DAY || e > DAY) {
      throw new Error('invalid time range "' + JSON.stringify(range) + '"');
    }
    return [s, e, toState(st)];
  }

  // ---------------------------------------------------------------- one day

  /** Sorts and joins touching / overlapping pieces of the same state. */
  function tidy(list) {
    const sorted = list
      .map(([s, e, st]) => [clampMin(s), clampMin(e), st === undefined ? 1 : st])
      .filter(([s, e, st]) => e > s && st > 0)
      .sort((x, y) => x[0] - y[0] || x[1] - y[1]);
    const out = [];
    for (const r of sorted) {
      const last = out[out.length - 1];
      if (last && last[2] === r[2] && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
      else out.push([r[0], r[1], r[2]]);
    }
    return out;
  }

  /** Removes [s, e) from a day (that time becomes basal). */
  function cutDay(list, s, e) {
    const out = [];
    for (const [a, b, st] of list) {
      if (b <= s || a >= e) { out.push([a, b, st]); continue; }
      if (a < s) out.push([a, s, st]);
      if (b > e) out.push([e, b, st]);
    }
    return out;
  }

  /** Parts of [s, e) not covered by pieces of other (non-basal) states. */
  function freeParts(list, s, e, state) {
    let parts = [[s, e]];
    for (const [a, b, st] of list) {
      if (st === state) continue;
      const next = [];
      for (const [x, y] of parts) {
        if (b <= x || a >= y) { next.push([x, y]); continue; }
        if (x < a) next.push([x, a]);
        if (y > b) next.push([b, y]);
      }
      parts = next;
    }
    return parts;
  }

  /**
   * Paints [s, e) of one day with a state.
   * mode 'over' – the new state replaces whatever is there (default),
   * mode 'fit'  – other states stay, the new one only fills the free time (cut at their edges).
   * State 0 erases.
   */
  function paintDay(list, s, e, state, mode) {
    const a = clampMin(s);
    const b = clampMin(e);
    if (b <= a) return list.map((r) => r.slice());
    if (state === 0) return cutDay(list, a, b);
    if (mode === 'fit') return tidy(list.concat(freeParts(list, a, b, state).map(([x, y]) => [x, y, state])));
    return tidy(cutDay(list, a, b).concat([[a, b, state]]));
  }

  /** Paint order → a clean day (later pieces win). */
  function mergeDay(list) {
    let out = [];
    for (const r of list) out = paintDay(out, r[0], r[1], r[2] === undefined ? 1 : r[2], 'over');
    return out;
  }

  const emptyWeek = () => [[], [], [], [], [], [], []];
  const clone = (days) => days.map((d) => d.map((r) => [r[0], r[1], r[2] === undefined ? 1 : r[2]]));

  /** Day name / alias → index 0–6, or -1. */
  function dayIndex(name) {
    if (typeof name === 'number') return name >= 0 && name <= 6 ? name : -1;
    const key = String(name).trim().toLowerCase().replace(/\.$/, '');
    return Object.prototype.hasOwnProperty.call(DAY_ALIASES, key) ? DAY_ALIASES[key] : -1;
  }

  /**
   * Anything schedule-like → a clean week. Accepts the stored form (array of 7 days), an object
   * { mon: [...], weekdays: [...] }, ranges as [s, e(, state)], "HH:MM-HH:MM(=state)" or { from, to, state }.
   * A range ending before it starts (22:00-06:00) continues on the next day (Sunday → Monday).
   * Later ranges win where they overlap. Throws an Error with a readable message on rubbish.
   */
  function normalize(input) {
    const raw = emptyWeek();
    if (input === undefined || input === null || input === '') return raw;
    let src = input;
    if (typeof src === 'string') {
      const t = src.trim();
      if (t.startsWith('[') || t.startsWith('{')) src = JSON.parse(t);
      else return parseText(t);
    }
    const lists = emptyWeek();
    if (Array.isArray(src)) {
      if (src.length !== 7) throw new Error('a schedule needs 7 days (Monday … Sunday), got ' + src.length);
      src.forEach((d, i) => { lists[i] = d; });
    } else if (src && typeof src === 'object') {
      for (const key of Object.keys(src)) {
        const group = DAY_GROUPS[key.toLowerCase()];
        const idx = group ? group : [dayIndex(key)];
        if (idx[0] === -1) throw new Error('unknown day "' + key + '"');
        for (const i of idx) lists[i] = lists[i].concat(src[key] || []);
      }
    } else {
      throw new Error('a schedule must be an array of 7 days or an object { mon: [...], … }');
    }
    lists.forEach((list, i) => {
      if (!Array.isArray(list)) throw new Error(DAY_NAMES[i] + ': a list of ranges expected');
      for (const r of list) {
        const [s, e, st] = parseRange(r);
        if (e > s) raw[i].push([s, e, st]);
        else if (e < s) {
          // overnight: until midnight, then the rest on the next day
          raw[i].push([s, DAY, st]);
          raw[(i + 1) % 7].push([0, e, st]);
        }
      }
    });
    return raw.map(mergeDay);
  }

  /**
   * Plain text, one line per day or group of days:
   *   mon-fri 05:30-07:30=2, 07:30-12:00=1, 12:00-19:00=2
   *   sat, sun: 08:00-23:00          (no "=N" → state 1)
   *   weekend 22:00-02:00            (overnight → continues on the next day)
   * Day names in English or Polish (pn, wt, śr …), groups: daily, weekdays, weekend.
   */
  function parseText(text) {
    const lists = emptyWeek();
    String(text).split(/\r?\n|;(?=\s*[a-ząćęłńóśźż])/i).forEach((line, n) => {
      const clean = line.replace(/#.*$/, '').trim();
      if (!clean) return;
      const at = clean.search(/\d/);
      const spec = (at === -1 ? clean : clean.slice(0, at)).replace(/[:=]\s*$/, '').trim();
      const rest = at === -1 ? '' : clean.slice(at);
      const days = parseDaySpec(spec, n + 1);
      const ranges = rest
        .replace(/\s*(?:-|–|—)\s*/g, '-')
        .replace(/\s*=\s*/g, '=')
        .split(/[,;\s]+/)
        .filter(Boolean);
      for (const d of days) lists[d] = lists[d].concat(ranges);
    });
    return normalize(lists);
  }

  function parseDaySpec(spec, line) {
    if (!spec) throw new Error('line ' + line + ': day name missing (e.g. "mon-fri 07:00-09:00")');
    const out = new Set();
    for (const part of spec.toLowerCase().split(/\s*[,/+&]\s*|\s+/).filter(Boolean)) {
      if (DAY_GROUPS[part]) { DAY_GROUPS[part].forEach((d) => out.add(d)); continue; }
      const m = /^([^-–—]+)[-–—]([^-–—]+)$/.exec(part);
      if (m) {
        const a = dayIndex(m[1]);
        const b = dayIndex(m[2]);
        if (a < 0 || b < 0) throw new Error('line ' + line + ': unknown days "' + part + '"');
        for (let d = a; ; d = (d + 1) % 7) { out.add(d); if (d === b) break; }
        continue;
      }
      const d = dayIndex(part);
      if (d < 0) {
        if (/^(off|none|-|wył|wyl|brak)$/.test(part)) continue;
        throw new Error('line ' + line + ': unknown day "' + part + '"');
      }
      out.add(d);
    }
    return [...out];
  }

  // ---------------------------------------------------------------- editing helpers (immutable)

  function paint(days, day, s, e, state, mode) {
    const out = clone(days);
    out[day] = paintDay(out[day], s, e, state, mode);
    return out;
  }

  /** Old name, still used: paint state 1 (ON). */
  const addRange = (days, day, s, e, state) => paint(days, day, s, e, state === undefined ? 1 : state, 'over');
  const removeRange = (days, day, s, e) => paint(days, day, s, e, 0, 'over');

  /** Pieces of other painted states inside [s, e) of a day: [[s, e, state]]. */
  function conflicts(days, day, s, e, state) {
    const out = [];
    for (const [a, b, st] of days[day]) {
      if (st === state || b <= s || a >= e) continue;
      out.push([Math.max(a, s), Math.min(b, e), st]);
    }
    return out;
  }

  /** State at a minute of a day. */
  function stateAt(days, day, minute) {
    const hit = days[day].find(([s, e]) => minute >= s && minute < e);
    return hit ? hit[2] : 0;
  }

  /** Swaps state 1 and empty time (other states are dropped) – for simple ON/OFF weeks. */
  function invert(days) {
    return days.map((list) => {
      const out = [];
      let t = 0;
      for (const [s, e] of list) {
        if (s > t) out.push([t, s, 1]);
        t = e;
      }
      if (t < DAY) out.push([t, DAY, 1]);
      return out;
    });
  }

  /** Painted (non-basal) minutes of a day / week. */
  const dayMinutes = (list) => list.reduce((sum, [s, e]) => sum + e - s, 0);
  const totalMinutes = (days) => days.reduce((sum, d) => sum + dayMinutes(d), 0);

  /** Minutes of every state in the week: { 0: …, 1: …, … }. */
  function stateMinutes(days) {
    const out = { 0: WEEK };
    for (const list of days) {
      for (const [s, e, st] of list) {
        out[st] = (out[st] || 0) + e - s;
        out[0] -= e - s;
      }
    }
    return out;
  }

  /** Highest state used in the week. */
  const maxState = (days) => days.reduce((m, d) => d.reduce((x, r) => Math.max(x, r[2]), m), 0);

  /** How long, short: 45 → "45 min", 90 → "1 h 30 min", 3000 → "2 d 2 h". */
  function remaining(min) {
    const m = Math.max(0, Math.round(min));
    if (m >= DAY) {
      const d = Math.floor(m / DAY);
      const h = Math.floor((m % DAY) / 60);
      return d + ' d' + (h ? ' ' + h + ' h' : '');
    }
    return duration(m);
  }

  /** 90 → "1 h 30 min", 1440 → "24 h". */
  function duration(min) {
    const h = Math.floor(min / 60);
    const m = Math.round(min % 60);
    if (!h) return m + ' min';
    return m ? h + ' h ' + m + ' min' : h + ' h';
  }

  // ---------------------------------------------------------------- weekly edges + randomization

  /**
   * Switching points of the week, Monday 00:00 = 0: { constant, list: [{ at, from, to, max }] }.
   * The same state across midnight is one period. `constant` is the state when nothing ever
   * changes (null otherwise). Every edge gets `max` – how far it may move with randomization:
   * at most `randomize` minutes and always less than half of the gap to its neighbours, so the
   * order of switching never changes and no period disappears.
   */
  function edges(days, randomize) {
    const flat = [];
    days.forEach((list, d) => list.forEach(([s, e, st]) => flat.push([d * DAY + s, d * DAY + e, st])));
    flat.sort((x, y) => x[0] - y[0]);
    const segs = [];
    let t = 0;
    const push = (a, b, st) => {
      const last = segs[segs.length - 1];
      if (last && last[2] === st && last[1] >= a) last[1] = Math.max(last[1], b);
      else segs.push([a, b, st]);
    };
    for (const [a, b, st] of flat) {
      if (a > t) push(t, a, 0);
      push(a, b, st);
      t = b;
    }
    if (t < WEEK) push(t, WEEK, 0);
    if (segs.length > 1 && segs[0][2] === segs[segs.length - 1][2]) {
      // Sunday evening continues into Monday morning
      segs[segs.length - 1][1] = WEEK + segs[0][1];
      segs.shift();
    }
    if (segs.length === 1) return { constant: segs[0][2], list: [] };
    const list = segs.map((seg, i) => ({ at: seg[0] % WEEK, from: segs[(i - 1 + segs.length) % segs.length][2], to: seg[2] }));
    list.sort((x, y) => x.at - y.at);
    const R = Math.max(0, Math.floor(Number(randomize) || 0));
    const n = list.length;
    list.forEach((edge, i) => {
      if (!R || n < 2) { edge.max = 0; return; }
      const gapPrev = (edge.at - list[(i - 1 + n) % n].at + WEEK) % WEEK || WEEK;
      const gapNext = (list[(i + 1) % n].at - edge.at + WEEK) % WEEK || WEEK;
      edge.max = Math.max(0, Math.min(R, Math.floor((gapPrev - 1) / 2), Math.floor((gapNext - 1) / 2)));
    });
    return { constant: null, list };
  }

  /** Deterministic number 0 ≤ x < 1 for a text key (FNV-1a + mulberry32). */
  function random(key) {
    let h = 0x811c9dc5;
    const s = String(key);
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    let t = (h + 0x6d2b79f5) >>> 0;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  // ---------------------------------------------------------------- time zone / wall clock

  const formatters = new Map();
  function formatter(tz) {
    const key = tz || '';
    if (!formatters.has(key)) {
      formatters.set(key, new Intl.DateTimeFormat('en-US', {
        timeZone: tz || undefined,
        hourCycle: 'h23',
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit',
      }));
    }
    return formatters.get(key);
  }

  function validTimeZone(tz) {
    if (!tz) return true;
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: tz });
      return true;
    } catch (e) {
      return false;
    }
  }

  /** Time zone of this machine (Node-RED host or browser). */
  function systemTimeZone() {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    } catch (e) {
      return '';
    }
  }

  /** Date → wall clock in a time zone ('' = system): { dateKey, weekday (0 = Mon), minute (with seconds) }. */
  function wallClock(date, tz) {
    const p = {};
    for (const part of formatter(tz).formatToParts(date)) p[part.type] = part.value;
    const y = Number(p.year);
    const mo = Number(p.month);
    const d = Number(p.day);
    const h = Number(p.hour) % 24;
    const weekday = (new Date(Date.UTC(y, mo - 1, d)).getUTCDay() + 6) % 7;
    return {
      dateKey: y + '-' + pad(mo) + '-' + pad(d),
      weekday,
      minute: h * 60 + Number(p.minute) + Number(p.second) / 60,
      hhmm: pad(h) + ':' + p.minute,
    };
  }

  /** "2026-11-27" + n days → "YYYY-MM-DD". */
  function addDays(dateKey, n) {
    const [y, m, d] = dateKey.split('-').map(Number);
    const t = new Date(Date.UTC(y, m - 1, d + n));
    return t.getUTCFullYear() + '-' + pad(t.getUTCMonth() + 1) + '-' + pad(t.getUTCDate());
  }

  // ---------------------------------------------------------------- evaluation

  /**
   * Switching points around now (previous, this and next week), with the random offsets of
   * every single occurrence. The offset depends on the seed (node id), the date and the edge –
   * different every day, but the same after a restart.
   */
  function occurrences(days, opts, now) {
    const o = opts || {};
    const wc = wallClock(now || new Date(), o.tz);
    const w = wc.weekday * DAY + wc.minute;
    const monday = addDays(wc.dateKey, -wc.weekday);
    const plan = edges(days, o.randomize);
    const occ = [];
    if (plan.constant === null) {
      for (let k = -1; k <= 1; k++) {
        const weekStart = addDays(monday, 7 * k);
        for (const e of plan.list) {
          const dateKey = addDays(weekStart, Math.floor(e.at / DAY));
          const shift = e.max
            ? Math.round((2 * random((o.seed || '') + '|' + dateKey + '|' + (e.at % DAY) + '|' + e.from + '>' + e.to) - 1) * e.max)
            : 0;
          occ.push({ t: k * WEEK + e.at + shift, from: e.from, to: e.to, shift });
        }
      }
      occ.sort((a, b) => a.t - b.t);
    }
    return { wc, w, monday, constant: plan.constant, occ };
  }

  /** Point of the week-axis (relative to this Monday) → { dateKey, weekday, minute, label }. */
  function pointInfo(monday, t, todayKey) {
    const dayOffset = Math.floor(t / DAY);
    const minute = Math.round(t - dayOffset * DAY);
    const dateKey = addDays(monday, dayOffset);
    const weekday = ((dayOffset % 7) + 7) % 7;
    const label = (dateKey === todayKey ? '' : DAY_SHORT[weekday] + ' ') + hhmm(minute);
    return { dateKey, weekday, minute, label };
  }

  /**
   * Scheduled state now: { level, on, next: { level, on, inMinutes, label, dateKey, minute } | null, wc }.
   * opts: { tz, randomize (minutes, ±), seed }.
   */
  function evaluate(days, opts, now) {
    const { wc, w, monday, constant, occ } = occurrences(days, opts, now);
    if (constant !== null) return { level: constant, on: constant > 0, next: null, wc };
    let last = null;
    let next = null;
    for (const o of occ) {
      if (o.t <= w) last = o;
      else { next = o; break; }
    }
    const level = last ? last.to : occ[0].from;
    return {
      level,
      on: level > 0,
      wc,
      next: next
        ? Object.assign({ level: next.to, on: next.to > 0, inMinutes: next.t - w }, pointInfo(monday, next.t, wc.dateKey))
        : null,
    };
  }

  /**
   * Real painted times of one day of the current week (0 = Monday), with this week's random
   * offsets – for the preview in the editor. → [[startMin, endMin, state], …] (0–1440).
   */
  function dayPreview(days, opts, now, weekday) {
    const { constant, occ } = occurrences(days, opts, now);
    if (constant !== null) return constant ? [[0, DAY, constant]] : [];
    const from = weekday * DAY;
    const to = from + DAY;
    let level = occ[0].from;
    let since = -Infinity;
    const out = [];
    for (const o of occ) {
      if (o.t >= to) break;
      if (level && o.t > from) out.push([Math.max(since, from) - from, o.t - from, level]);
      level = o.to;
      since = o.t;
    }
    if (level) out.push([Math.max(since, from) - from, DAY, level]);
    return tidy(out);
  }

  // ---------------------------------------------------------------- active periods

  /**
   * Is the date inside the period? { from: 'YYYY-MM-DD' | '', to: 'YYYY-MM-DD' | '', yearly }.
   * Both ends inclusive, an empty end = open. Yearly periods only compare month-day and may
   * cross the new year (Dec 1 – Mar 31).
   */
  function inPeriod(p, dateKey) {
    if (!p) return false;
    if (p.yearly) {
      const md = dateKey.slice(5);
      const f = p.from ? String(p.from).slice(5) : '01-01';
      const t = p.to ? String(p.to).slice(5) : '12-31';
      return f <= t ? md >= f && md <= t : md >= f || md <= t;
    }
    return (!p.from || dateKey >= p.from) && (!p.to || dateKey <= p.to);
  }

  const inPeriods = (periods, dateKey) => !periods || !periods.length || periods.some((p) => inPeriod(p, dateKey));

  /** First day (after dateKey, max ~2 years ahead) when being inside/outside the periods changes. */
  function nextPeriodChange(periods, dateKey) {
    if (!periods || !periods.length) return null;
    const now = inPeriods(periods, dateKey);
    let key = dateKey;
    for (let i = 0; i < 800; i++) {
      key = addDays(key, 1);
      if (inPeriods(periods, key) !== now) return key;
    }
    return null;
  }

  /** Clean list of periods (drops empty rows, validates dates). */
  function normalizePeriods(list) {
    if (!Array.isArray(list)) return [];
    const re = /^\d{4}-\d{2}-\d{2}$/;
    return list
      .map((p) => ({ from: String((p && p.from) || '').trim(), to: String((p && p.to) || '').trim(), yearly: !!(p && p.yearly) }))
      .filter((p) => p.from || p.to)
      .map((p) => {
        if ((p.from && !re.test(p.from)) || (p.to && !re.test(p.to))) {
          throw new Error('period dates must look like 2026-12-01');
        }
        return p;
      });
  }

  // ---------------------------------------------------------------- states

  /** Default name of a state: OFF / ON for 0 / 1, "state N" above. */
  const defaultStateName = (i) => (i === 0 ? 'OFF' : i === 1 ? 'ON' : 'state ' + i);

  /**
   * States as configured: [{ name, value, vt }] – index = state number, 0 = basal.
   * Missing → OFF / ON. Always at least 2, at most 16.
   */
  function normalizeStates(list) {
    const src = Array.isArray(list) && list.length ? list : [{}, {}];
    const out = src.slice(0, MAX_STATE + 1).map((s, i) => ({
      name: String((s && s.name) || '').trim() || defaultStateName(i),
      value: s && s.value !== undefined && s.value !== null ? String(s.value) : '',
      vt: (s && s.vt) || 'num',
    }));
    if (out.length < 2) out.push({ name: defaultStateName(1), value: '', vt: 'num' });
    return out;
  }

  /** Configured value of a state → JS value; empty number value = the state number. */
  function stateValue(state, index) {
    const v = state ? state.value : '';
    switch (state ? state.vt : 'num') {
      case 'str': return v;
      case 'bool': return v === 'true';
      case 'json': return v === '' ? null : JSON.parse(v);
      default: {
        if (v === '' || v === undefined) return index;
        const n = Number(v);
        if (!Number.isFinite(n)) throw new Error('state ' + index + ': "' + v + '" is not a number');
        return n;
      }
    }
  }

  // ---------------------------------------------------------------- export / import

  const rangeText = ([s, e, st]) => hhmm(s) + '-' + hhmm(e) + (st === 1 ? '' : '=' + st);

  /** Week → { mon: ["07:00-09:00", "09:00-12:00=2"], … } (no "=N" = state 1). */
  function toObject(days) {
    const out = {};
    days.forEach((list, i) => { out[DAY_KEYS[i]] = list.map(rangeText); });
    return out;
  }

  /** Readable JSON for copying between nodes: schedule + (optional) settings. */
  function exportJSON(days, settings) {
    const obj = toObject(days);
    const lines = DAY_KEYS.map((k) => '    "' + k + '": ' + JSON.stringify(obj[k]).replace(/","/g, '", "'));
    let out = '{\n  "type": "afya-week-calendar",\n  "version": 2,\n  "schedule": {\n' + lines.join(',\n') + '\n  }';
    if (settings) out += ',\n  "settings": ' + JSON.stringify(settings);
    return out + '\n}';
  }

  /** Week → text, one line per day ("Mon 07:00-09:00, 16:00-22:00=2"). */
  function exportText(days) {
    return days.map((list, i) => DAY_SHORT[i] + ' ' + (list.length ? list.map(rangeText).join(', ') : 'off')).join('\n');
  }

  /**
   * Text from the export (JSON or plain text) → { schedule, settings | null }.
   * Throws an Error with a readable message.
   */
  function importText(text) {
    const t = String(text || '').trim();
    if (!t) throw new Error('nothing to import');
    if (t.startsWith('{') || t.startsWith('[')) {
      let obj;
      try {
        obj = JSON.parse(t);
      } catch (e) {
        throw new Error('invalid JSON: ' + e.message);
      }
      if (obj && !Array.isArray(obj) && obj.schedule !== undefined) {
        return { schedule: normalize(obj.schedule), settings: obj.settings || null };
      }
      return { schedule: normalize(obj), settings: null };
    }
    return { schedule: parseText(t), settings: null };
  }

  return {
    DAY, WEEK, MAX_STATE, DAY_KEYS, DAY_SHORT, DAY_NAMES, STATE_COLORS, STATE_BORDERS,
    hhmm, toMinutes, parseRange, tidy, mergeDay, normalize, parseText, dayIndex, emptyWeek, clone,
    paint, addRange, removeRange, conflicts, stateAt, invert,
    dayMinutes, totalMinutes, stateMinutes, maxState, duration, remaining,
    edges, random, validTimeZone, systemTimeZone, wallClock, addDays,
    occurrences, evaluate, dayPreview,
    inPeriod, inPeriods, nextPeriodChange, normalizePeriods,
    defaultStateName, normalizeStates, stateValue,
    toObject, exportJSON, exportText, importText,
  };
});
