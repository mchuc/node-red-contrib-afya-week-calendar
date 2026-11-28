/**
 * AFYA week calendar – shared core, used by the runtime (Node.js) and by the editor (browser).
 * (C) 2026 Marcin Chuć · MIT
 *
 * A schedule is an array of 7 days (0 = Monday … 6 = Sunday). Every day is a sorted list of
 * non-overlapping [startMinute, endMinute] pairs, 0–1440 (1440 = 24:00 = end of the day).
 * Inside these ranges the node is ON, outside OFF.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.AfyaWeekCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const DAY = 1440;
  const WEEK = 7 * DAY;
  const DAY_KEYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
  const DAY_SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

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

  /** 0–1440 → "HH:MM" (1440 → "24:00"). */
  function hhmm(min) {
    const m = Math.max(0, Math.min(DAY, Math.round(min)));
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

  /** [s, e] | "07:00-09:00" | { from, to } | { start, end } → [s, e] (e may be ≤ s = overnight). */
  function parseRange(range) {
    let a;
    let b;
    if (Array.isArray(range)) [a, b] = range;
    else if (range && typeof range === 'object') {
      a = range.from !== undefined ? range.from : range.start;
      b = range.to !== undefined ? range.to : range.end;
    } else {
      const m = /^\s*([\d.:h]+)\s*(?:-|–|—|to|do)\s*([\d.:h]+)\s*$/i.exec(String(range));
      if (!m) throw new Error('cannot read the time range "' + String(range) + '" (use e.g. 07:00-09:30)');
      a = m[1];
      b = m[2];
    }
    const s = toMinutes(a);
    const e = toMinutes(b);
    if (!Number.isFinite(s) || !Number.isFinite(e) || s < 0 || e < 0 || s > DAY || e > DAY) {
      throw new Error('invalid time range "' + JSON.stringify(range) + '"');
    }
    return [s, e];
  }

  /** Sorts, clamps and merges overlapping / touching ranges of one day. */
  function mergeDay(list) {
    const sorted = list
      .map(([s, e]) => [Math.max(0, Math.min(DAY, Math.round(s))), Math.max(0, Math.min(DAY, Math.round(e)))])
      .filter(([s, e]) => e > s)
      .sort((x, y) => x[0] - y[0] || x[1] - y[1]);
    const out = [];
    for (const r of sorted) {
      const last = out[out.length - 1];
      if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
      else out.push([r[0], r[1]]);
    }
    return out;
  }

  const emptyWeek = () => [[], [], [], [], [], [], []];
  const clone = (days) => days.map((d) => d.map((r) => [r[0], r[1]]));

  /** Day name / alias → index 0–6, or -1. */
  function dayIndex(name) {
    if (typeof name === 'number') return name >= 0 && name <= 6 ? name : -1;
    const key = String(name).trim().toLowerCase().replace(/\.$/, '');
    return Object.prototype.hasOwnProperty.call(DAY_ALIASES, key) ? DAY_ALIASES[key] : -1;
  }

  /**
   * Anything schedule-like → a clean week. Accepts the stored form (array of 7 days), an object
   * { mon: [...], tue: [...] } and ranges as pairs, "HH:MM-HH:MM" strings or { from, to }.
   * A range ending before it starts (22:00-06:00) continues on the next day (Sunday → Monday).
   * Throws an Error with a readable message on rubbish.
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
        const [s, e] = parseRange(r);
        if (e > s) raw[i].push([s, e]);
        else if (e < s) {
          // overnight: until midnight, then the rest on the next day
          raw[i].push([s, DAY]);
          raw[(i + 1) % 7].push([0, e]);
        }
      }
    });
    return raw.map(mergeDay);
  }

  /**
   * Plain text, one line per day or group of days:
   *   mon-fri 06:30-08:00, 16:00-22:30
   *   sat, sun: 08:00-23:00
   *   weekend 22:00-02:00      (overnight → continues on the next day)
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

  function addRange(days, day, s, e) {
    const out = clone(days);
    out[day] = mergeDay(out[day].concat([[s, e]]));
    return out;
  }

  function removeRange(days, day, s, e) {
    const out = clone(days);
    const next = [];
    for (const [a, b] of out[day]) {
      if (b <= s || a >= e) { next.push([a, b]); continue; }
      if (a < s) next.push([a, s]);
      if (b > e) next.push([e, b]);
    }
    out[day] = next;
    return out;
  }

  function invert(days) {
    return days.map((list) => {
      const out = [];
      let t = 0;
      for (const [s, e] of list) {
        if (s > t) out.push([t, s]);
        t = e;
      }
      if (t < DAY) out.push([t, DAY]);
      return out;
    });
  }

  const dayMinutes = (list) => list.reduce((sum, [s, e]) => sum + e - s, 0);
  const totalMinutes = (days) => days.reduce((sum, d) => sum + dayMinutes(d), 0);

  /** 90 → "1 h 30 min", 1440 → "24 h". */
  function duration(min) {
    const h = Math.floor(min / 60);
    const m = Math.round(min % 60);
    if (!h) return m + ' min';
    return m ? h + ' h ' + m + ' min' : h + ' h';
  }

  // ---------------------------------------------------------------- weekly edges + randomization

  /**
   * Switching points of the week, Monday 00:00 = 0. Ranges touching across midnight are one
   * ON period (Sun 22:00 → Mon 06:00 switches twice, not four times).
   * Every edge gets `max` – how far it may move with randomization: at most `randomize` minutes
   * and always less than half of the gap to its neighbours, so the order of switching never
   * changes and no ON/OFF period disappears.
   */
  function edges(days, randomize) {
    const flat = [];
    days.forEach((list, d) => list.forEach(([s, e]) => flat.push([d * DAY + s, d * DAY + e])));
    const merged = [];
    for (const r of flat.sort((x, y) => x[0] - y[0])) {
      const last = merged[merged.length - 1];
      if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
      else merged.push([r[0], r[1]]);
    }
    if (merged.length === 1 && merged[0][0] === 0 && merged[0][1] === WEEK) return { always: true, list: [] };
    if (merged.length > 1 && merged[0][0] === 0 && merged[merged.length - 1][1] === WEEK) {
      // Sunday evening continues into Monday morning
      merged[merged.length - 1][1] = WEEK + merged[0][1];
      merged.shift();
    }
    const list = [];
    for (const [s, e] of merged) {
      list.push({ at: s % WEEK, on: true });
      list.push({ at: e % WEEK, on: false });
    }
    list.sort((x, y) => x.at - y.at);
    const R = Math.max(0, Math.floor(Number(randomize) || 0));
    const n = list.length;
    list.forEach((edge, i) => {
      if (!R || n < 2) { edge.max = 0; return; }
      const gapPrev = (edge.at - list[(i - 1 + n) % n].at + WEEK) % WEEK || WEEK;
      const gapNext = (list[(i + 1) % n].at - edge.at + WEEK) % WEEK || WEEK;
      edge.max = Math.max(0, Math.min(R, Math.floor((gapPrev - 1) / 2), Math.floor((gapNext - 1) / 2)));
    });
    return { always: false, list };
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
    if (!plan.always) {
      for (let k = -1; k <= 1; k++) {
        const weekStart = addDays(monday, 7 * k);
        for (const e of plan.list) {
          const dateKey = addDays(weekStart, Math.floor(e.at / DAY));
          const shift = e.max
            ? Math.round((2 * random((o.seed || '') + '|' + dateKey + '|' + (e.at % DAY) + '|' + (e.on ? 1 : 0)) - 1) * e.max)
            : 0;
          occ.push({ t: k * WEEK + e.at + shift, on: e.on, shift });
        }
      }
      occ.sort((a, b) => a.t - b.t);
    }
    return { wc, w, monday, always: plan.always, occ };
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
   * Scheduled state now: { on, next: { on, inMinutes, label, dateKey, minute } | null, wc }.
   * opts: { tz, randomize (minutes, ±), seed }.
   */
  function evaluate(days, opts, now) {
    const { wc, w, monday, always, occ } = occurrences(days, opts, now);
    if (always) return { on: true, next: null, wc };
    if (!occ.length) return { on: false, next: null, wc };
    let last = null;
    let next = null;
    for (const o of occ) {
      if (o.t <= w) last = o;
      else { next = o; break; }
    }
    const on = last ? last.on : !occ[0].on;
    return {
      on,
      wc,
      next: next ? Object.assign({ on: next.on, inMinutes: next.t - w }, pointInfo(monday, next.t, wc.dateKey)) : null,
    };
  }

  /**
   * Real ON times of one day of the current week (0 = Monday), with this week's random offsets –
   * for the preview in the editor. → [[startMin, endMin], …] (0–1440).
   */
  function dayPreview(days, opts, now, weekday) {
    const { always, occ } = occurrences(days, opts, now);
    if (always) return [[0, DAY]];
    if (!occ.length) return [];
    const from = weekday * DAY;
    const to = from + DAY;
    let on = !occ[0].on;
    let since = -Infinity;
    const out = [];
    for (const o of occ) {
      if (o.t >= to) break;
      if (o.on === on) continue;
      if (on && o.t > from) out.push([Math.max(since, from) - from, o.t - from]);
      on = o.on;
      since = o.t;
    }
    if (on) out.push([Math.max(since, from) - from, DAY]);
    return mergeDay(out);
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

  // ---------------------------------------------------------------- export / import

  /** Week → { mon: ["07:00-09:00"], … } */
  function toObject(days) {
    const out = {};
    days.forEach((list, i) => { out[DAY_KEYS[i]] = list.map(([s, e]) => hhmm(s) + '-' + hhmm(e)); });
    return out;
  }

  /** Readable JSON for copying between nodes: schedule + (optional) settings. */
  function exportJSON(days, settings) {
    const lines = DAY_KEYS.map((k, i) => '    "' + k + '": ' + JSON.stringify(toObject(days)[k]).replace(/","/g, '", "'));
    let out = '{\n  "type": "afya-week-calendar",\n  "version": 1,\n  "schedule": {\n' + lines.join(',\n') + '\n  }';
    if (settings) out += ',\n  "settings": ' + JSON.stringify(settings);
    return out + '\n}';
  }

  /** Week → text, one line per day ("Mon 07:00-09:00, 16:00-22:00"). */
  function exportText(days) {
    return days
      .map((list, i) => DAY_SHORT[i] + ' ' + (list.length ? list.map(([s, e]) => hhmm(s) + '-' + hhmm(e)).join(', ') : 'off'))
      .join('\n');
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
    DAY, WEEK, DAY_KEYS, DAY_SHORT, DAY_NAMES,
    hhmm, toMinutes, parseRange, mergeDay, normalize, parseText, dayIndex, emptyWeek, clone,
    addRange, removeRange, invert, dayMinutes, totalMinutes, duration,
    edges, random, validTimeZone, systemTimeZone, wallClock, addDays,
    occurrences, evaluate, dayPreview,
    inPeriod, inPeriods, nextPeriodChange, normalizePeriods,
    toObject, exportJSON, exportText, importText,
  };
});
