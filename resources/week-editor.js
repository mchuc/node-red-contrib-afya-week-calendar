/**
 * AFYA week calendar – interactive week editor for the Node-RED edit dialog (browser only).
 * (C) 2026 Marcin Chuć · MIT
 *
 * Works like the lane schedule of the Parkowa bowling app:
 *   - pick a state on the toolbar – only blocks of that state can be moved / stretched / edited,
 *     the others are dimmed and the mouse goes through them,
 *   - drag on the grid → paint the state (drag sideways = several days at once),
 *   - click on an empty place → dialog with exact times, state, more days, overnight,
 *   - drag a block → move it (hold Shift = copy), top/bottom edge → stretch,
 *   - Ctrl/⌘ + click on a block → cut out one grid step, × → delete,
 *   - state 0 (basal) or hold Alt → erase by dragging, click on a block deletes it,
 *   - painting over another state asks: cut at its edges, or paint over it,
 *   - day name → copy / paste / clear the day, Ctrl/⌘+Z / Ctrl/⌘+Shift+Z → undo / redo.
 * Labels in English or Polish (AfyaWeekI18n). Needs AfyaWeekCore (week-core.js).
 */
(function (root) {
  'use strict';

  const DAY = 1440;
  const ZOOMS = [16, 24, 32, 40, 52, 68]; // px per hour
  const SNAPS = [5, 10, 15, 30, 60];
  const HISTORY = 60;
  const DRAG_PX = 4;
  const DEFAULT_LENGTH = 60;

  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  function el(tag, cls, html) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (html !== undefined) n.innerHTML = html;
    return n;
  }

  function rgba(hex, alpha) {
    const h = hex.replace('#', '');
    const n = parseInt(h.length === 3 ? h.replace(/(.)/g, '$1$1') : h, 16);
    return 'rgba(' + ((n >> 16) & 255) + ', ' + ((n >> 8) & 255) + ', ' + (n & 255) + ', ' + alpha + ')';
  }

  function create(host, options) {
    const core = root.AfyaWeekCore;
    const I = root.AfyaWeekI18n;
    const o = options || {};
    const lang = () => (o.getLang && o.getLang()) || 'en';
    const T = (k, v) => I.t(lang(), k, v);
    const dShort = (d) => T('daysShort')[d];
    const dLong = (d) => T('daysLong')[d];

    let days = core.normalize(o.days || core.emptyWeek());
    let snap = SNAPS.indexOf(Number(o.snap)) >= 0 ? Number(o.snap) : 15;
    let zoom = clamp(o.zoom === undefined ? 2 : Number(o.zoom), 0, ZOOMS.length - 1);
    let paint = 1; // active state, 0 = erase
    let overlapChoice = null; // remembered answer: 'fit' | 'over'
    const undoStack = [];
    const redoStack = [];
    let g = null; // current gesture
    let last = null; // last pointer position
    let hovering = false;
    let clip = null; // copied day
    let raf = 0;
    let closeModal = null;
    let closeMenu = null;
    const mods = { shift: false, ctrl: false, alt: false };

    host.textContent = '';
    const box = el('div', 'awc');
    box.tabIndex = 0;
    box.innerHTML =
      '<div class="awc-bar"></div>' +
      '<div class="awc-help" hidden></div>' +
      '<div class="awc-scroll">' +
      '  <div class="awc-head"><div class="awc-corner"></div></div>' +
      '  <div class="awc-body"><div class="awc-rail"></div><div class="awc-cols"></div><div class="awc-empty"></div></div>' +
      '</div>' +
      '<div class="awc-foot"><span class="awc-nowtxt"></span><span class="awc-flex"></span><span class="awc-total"></span>' +
      '<span class="awc-foot-legend"></span></div>';
    host.appendChild(box);
    const q = (sel) => box.querySelector(sel);
    const scroll = q('.awc-scroll');
    const head = q('.awc-head');
    const rail = q('.awc-rail');
    const cols = q('.awc-cols');
    const empty = q('.awc-empty');
    const tip = el('div', 'awc-tip');
    tip.hidden = true;
    document.body.appendChild(tip);

    const heads = [];
    const colEls = [];
    for (let d = 0; d < 7; d++) {
      const h = el('div', 'awc-dh', '<b></b><span class="awc-dh-h"></span><i class="fa fa-caret-down"></i>');
      h.dataset.day = d;
      head.appendChild(h);
      heads.push(h);
      const c = el('div', 'awc-col');
      c.dataset.day = d;
      cols.appendChild(c);
      colEls.push(c);
    }

    const btn = (act, icon, text, title) =>
      '<button type="button" class="red-ui-button red-ui-button-small awc-b-' + act + '" data-act="' + act + '" title="' + esc(title) + '">' +
      '<i class="fa fa-' + icon + '"></i>' + (text ? ' ' + esc(text) : '') + '</button>';

    /** Toolbar, help and fixed texts in the current language. */
    function texts() {
      q('.awc-bar').innerHTML =
        '<span class="awc-states"></span>' +
        '<select class="awc-snap" title="' + esc(T('gridTitle')) + '">' +
        SNAPS.map((m) => '<option value="' + m + '"' + (m === snap ? ' selected' : '') + '>' +
          esc(m === 60 ? T('grid1h') : T('grid', { n: m })) + '</option>').join('') +
        '</select><span class="awc-gap"></span>' +
        btn('undo', 'undo', '', T('undo')) + btn('redo', 'repeat', '', T('redo')) + '<span class="awc-gap"></span>' +
        btn('zoom-out', 'search-minus', '', T('zoomOut')) + btn('zoom-in', 'search-plus', '', T('zoomIn')) +
        '<span class="awc-flex"></span>' +
        btn('import', 'clipboard', T('import'), T('importTitle')) + btn('export', 'share-square-o', T('export'), T('exportTitle')) +
        btn('more', 'ellipsis-v', '', T('more')) + btn('help', 'question', '', T('helpTitle'));
      const help = q('.awc-help');
      help.innerHTML = T('help').map((line) => '<div>' + line + '</div>').join('') +
        '<div class="awc-help-legend"><span class="awc-lg awc-lg-fuzz"></span> ' + esc(T('legendRandom')) +
        ' · <span class="awc-lg awc-lg-real"></span> ' + esc(T('legendReal')) +
        ' · <span class="awc-lg awc-lg-now"></span> ' + esc(T('legendNow')) + '</div>';
      if (!help.hidden) q('.awc-b-help').classList.add('selected');
      empty.innerHTML = '<i class="fa fa-hand-pointer-o"></i><span>' + T('empty') + '</span>';
      heads.forEach((h, d) => {
        h.querySelector('b').textContent = dShort(d);
        h.title = T('dayTitle', { day: dLong(d) });
      });
    }

    const ppm = () => ZOOMS[zoom] / 60;
    const fl = (m) => clamp(Math.floor(m / snap) * snap, 0, DAY - snap); // slot start
    const rs = (m) => Math.round(m / snap) * snap;
    const hm = core.hhmm;
    const preview = () => {
      const p = (o.getPreview && o.getPreview()) || {};
      return { tz: core.validTimeZone(p.tz) ? p.tz || '' : '', randomize: Math.max(0, Number(p.randomize) || 0), seed: p.seed || '' };
    };
    const hoursText = (min) => {
      if (!min) return '–';
      const h = min / 60;
      return (Number.isInteger(h) ? h : h.toFixed(1)) + ' h';
    };
    const dayRangeText = (d0, d1) => (d0 === d1 ? dShort(d0) : dShort(d0) + '–' + dShort(d1));

    // ------------------------------------------------------------ states + colours

    /** [{ name }] – index = state number (0 = basal). */
    function states() {
      const list = (o.getStates && o.getStates()) || [];
      const out = [];
      const n = Math.max(2, list.length, core.maxState(days) + 1);
      for (let i = 0; i < n; i++) out.push({ name: (list[i] && list[i].name) || core.defaultStateName(i) });
      return out;
    }
    const last15 = (arr, st) => arr[st] || arr[arr.length - 1];
    const color = (st) => last15(core.STATE_COLORS, st); // pastel fill
    const edge = (st) => last15(core.STATE_BORDERS, st); // deeper shade
    const stateName = (st) => (states()[st] || { name: core.defaultStateName(st) }).name;
    const swatch = (st) => '<span class="awc-dot" style="background:' + color(st) + ';border-color:' + edge(st) + '"></span>';
    const stateLabel = (st) => swatch(st) + '<b>' + st + '</b> ' + esc(stateName(st));

    function renderChips() {
      const wrap = q('.awc-states');
      const list = states();
      if (paint >= list.length) paint = list.length - 1;
      wrap.textContent = '';
      list.forEach((st, i) => {
        const b = el('button', 'red-ui-button red-ui-button-small awc-schip' + (i === paint ? ' selected' : ''),
          (i === 0 ? '<i class="fa fa-eraser"></i> ' : swatch(i)) +
            '<span class="awc-schip-n">' + i + '</span> <span class="awc-schip-t">' + esc(st.name) + '</span>');
        b.type = 'button';
        b.dataset.state = i;
        b.title = (i === 0 ? T('state0Title', { name: st.name }) : T('stateTitle', { n: i, name: st.name })) +
          (i < 10 ? T('keyHint', { n: i }) : '');
        if (i === paint) {
          b.style.setProperty('--awc-chip', i === 0 ? '#F3C1C0' : color(i));
          b.style.setProperty('--awc-chip-edge', i === 0 ? '#D86F6F' : edge(i));
        }
        wrap.appendChild(b);
      });
      if (o.onAddState && list.length <= core.MAX_STATE) {
        const add = el('button', 'red-ui-button red-ui-button-small awc-schip awc-schip-add', '<i class="fa fa-plus"></i>');
        add.type = 'button';
        add.dataset.act = 'add-state';
        add.title = T('addState');
        wrap.appendChild(add);
      }
    }

    function selectState(i) {
      paint = clamp(i, 0, states().length - 1);
      render();
    }

    // ------------------------------------------------------------ rendering

    function segEl(d, s, e, st, many) {
      const n = el('div', 'awc-seg');
      n.dataset.day = d;
      n.dataset.s = s;
      n.dataset.e = e;
      n.dataset.state = st;
      n.style.borderLeftColor = edge(st);
      n.style.background = color(st);
      n.style.setProperty('--awc-edge', edge(st));
      if (paint !== 0 && st !== paint) n.classList.add('awc-seg-dim');
      if (paint !== 0 && st === paint) n.classList.add('awc-seg-active');
      placeSeg(n, s, e, st, many);
      const prev = days[(d + 6) % 7];
      const next = days[(d + 1) % 7];
      if (s === 0 && prev.some((r) => r[1] === DAY && r[2] === st)) n.classList.add('awc-cont-top');
      if (e === DAY && next.some((r) => r[0] === 0 && r[2] === st)) n.classList.add('awc-cont-bot');
      n.title = stateName(st) + ' (' + st + ') · ' + hm(s) + '–' + hm(e) + ' · ' + core.duration(e - s) + '\n' +
        (st === paint ? T('segHint') : T('segPick', { n: st }));
      return n;
    }

    function placeSeg(n, s, e, st, many) {
      const k = ppm();
      const h = (e - s) * k;
      n.style.top = s * k + 'px';
      n.style.height = Math.max(h, 3) + 'px';
      const second = many ? esc(stateName(st)) : core.duration(e - s);
      n.innerHTML =
        (h >= 12 ? '<span class="awc-seg-t">' + hm(s) + '–' + hm(e) + '</span>' : '') +
        (h >= 26 ? '<span class="awc-seg-d">' + second + '</span>' : '') +
        '<button type="button" class="awc-x" title="' + esc(T('delete')) + '" tabindex="-1">×</button>' +
        '<span class="awc-h awc-h-top"></span><span class="awc-h awc-h-bot"></span>';
    }

    /** Range of the week axis (may wrap) → pieces per day [[day, s, e]]. */
    function weekPieces(a, b) {
      const out = [];
      let t = a;
      while (t < b) {
        const w = ((t % core.WEEK) + core.WEEK) % core.WEEK;
        const d = Math.floor(w / DAY);
        const m = w - d * DAY;
        const end = Math.min(b, t + (DAY - m));
        out.push([d, m, m + (end - t)]);
        t = end;
      }
      return out;
    }

    function render() {
      const k = ppm();
      const pxh = ZOOMS[zoom];
      const list = states();
      const many = list.length > 2;
      box.style.setProperty('--awc-pxh', pxh + 'px');
      q('.awc-body').style.height = 24 * pxh + 'px';
      box.classList.toggle('awc-mode-off', paint === 0);
      renderChips();

      rail.textContent = '';
      const every = pxh < 24 ? 2 : 1;
      for (let h = every; h < 24; h += every) {
        const lab = el('span', 'awc-hour', (h < 10 ? '0' : '') + h + ':00');
        lab.style.top = h * pxh + 'px';
        rail.appendChild(lab);
      }

      const p = preview();
      const now = o.now ? o.now() : new Date();
      let cur = null; // evaluation now (with randomization)
      try {
        cur = core.evaluate(days, p, now);
      } catch (e) {
        cur = null;
      }
      const wc = cur ? cur.wc : null;
      const plan = p.randomize > 0 ? core.edges(days, p.randomize) : null;
      const fuzz = [[], [], [], [], [], [], []];
      if (plan) {
        for (const ed of plan.list) {
          if (!ed.max) continue;
          for (const [d, s, e] of weekPieces(ed.at - ed.max, ed.at + ed.max + 1)) fuzz[d].push([s, e]);
        }
      }

      colEls.forEach((col, d) => {
        col.textContent = '';
        const today = wc && wc.weekday === d;
        col.classList.toggle('awc-today', !!today);
        heads[d].classList.toggle('awc-today', !!today);
        heads[d].querySelector('.awc-dh-h').textContent = hoursText(core.dayMinutes(days[d]));
        for (const [s, e, st] of days[d]) {
          const n = segEl(d, s, e, st, many);
          if (today && wc.minute >= s && wc.minute < e) n.classList.add('awc-seg-now');
          col.appendChild(n);
        }
        for (const [s, e] of fuzz[d]) {
          const f = el('div', 'awc-fuzz');
          f.style.top = s * k + 'px';
          f.style.height = Math.max((e - s) * k, 2) + 'px';
          col.appendChild(f);
        }
        if (plan) {
          for (const [s, e, st] of core.dayPreview(days, p, now, d)) {
            const r = el('div', 'awc-real');
            r.style.top = s * k + 'px';
            r.style.height = Math.max((e - s) * k, 2) + 'px';
            r.style.background = edge(st);
            r.title = T('realTitle', { name: stateName(st), r: hm(s) + '–' + hm(e) });
            col.appendChild(r);
          }
        }
        if (today) {
          const n = el('div', 'awc-now', '<span>' + swatch(cur.level) + wc.hhmm + '</span>');
          n.style.top = wc.minute * k + 'px';
          col.appendChild(n);
        }
      });

      // now: time · state · how long it still lasts
      const nowTxt = q('.awc-nowtxt');
      if (cur) {
        const rest = cur.next
          ? T('left', { t: I.remaining(lang(), Math.ceil(cur.next.inMinutes - 1e-6)) })
          : cur.level > 0 ? T('always') : T('nothing');
        nowTxt.innerHTML = '<b>' + esc(T('now')) + '</b> ' + wc.hhmm + ' · ' + swatch(cur.level) + '<b>' + esc(stateName(cur.level)) + '</b>' +
          (many ? ' (' + cur.level + ')' : '') + ' · ' + esc(rest);
      } else nowTxt.textContent = '';

      const total = core.totalMinutes(days);
      empty.hidden = total > 0;
      if (many) {
        const per = core.stateMinutes(days);
        q('.awc-total').innerHTML = list
          .map((st, i) => (i === 0 || per[i] ? '<span class="awc-tot">' + swatch(i) + esc(st.name) + ' <b>' + hoursText(per[i] || 0) + '</b></span>' : ''))
          .filter(Boolean)
          .join('');
      } else {
        q('.awc-total').innerHTML = swatch(1) + '<b>' + hoursText(total) + '</b> ' + esc(list[1].name) + ' ' + esc(T('aWeek')) + ' · ' +
          Math.round((total / core.WEEK) * 100) + ' %';
      }
      q('.awc-foot-legend').innerHTML = plan
        ? '<span class="awc-lg awc-lg-fuzz"></span> ±' + p.randomize + ' min · <span class="awc-lg awc-lg-real"></span> ' + esc(T('thisWeek'))
        : '';
      q('.awc-b-undo').disabled = !undoStack.length;
      q('.awc-b-redo').disabled = !redoStack.length;
      q('.awc-b-zoom-out').disabled = zoom === 0;
      q('.awc-b-zoom-in').disabled = zoom === ZOOMS.length - 1;
    }

    // ------------------------------------------------------------ changes + history

    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

    function commit(next) {
      if (same(next, days)) {
        render();
        return;
      }
      undoStack.push(core.clone(days));
      if (undoStack.length > HISTORY) undoStack.shift();
      redoStack.length = 0;
      days = next;
      render();
      if (o.onChange) o.onChange(days);
    }

    function undo() {
      if (!undoStack.length) return;
      redoStack.push(core.clone(days));
      days = undoStack.pop();
      render();
      if (o.onChange) o.onChange(days);
    }

    function redo() {
      if (!redoStack.length) return;
      undoStack.push(core.clone(days));
      days = redoStack.pop();
      render();
      if (o.onChange) o.onChange(days);
    }

    /**
     * Puts a state on pieces [{ d, s, e }] of `base`. When other states are in the way, asks:
     * cut at their edges (fit) or paint over them (over).
     */
    function place(base, pieces, state) {
      const hits = [];
      for (const p of pieces) {
        for (const c of core.conflicts(base, p.d, p.s, p.e, state)) hits.push({ d: p.d, s: c[0], e: c[1], st: c[2] });
      }
      const apply = (mode) => {
        let next = base;
        for (const p of pieces) next = core.paint(next, p.d, p.s, p.e, state, mode);
        commit(next);
      };
      if (!hits.length || state === 0) return apply('over');
      if (overlapChoice) return apply(overlapChoice);
      askOverlap(hits, pieces, state, apply);
    }

    // ------------------------------------------------------------ pointer helpers

    function locate(x, y) {
      const r = cols.getBoundingClientRect();
      const w = r.width / 7;
      return {
        day: clamp(Math.floor((x - r.left) / w), 0, 6),
        raw: clamp((y - r.top) / ppm(), 0, DAY),
      };
    }

    const segAt = (d, raw) => days[d].find(([s, e]) => raw >= s && raw < e) || null;

    function showTip(html, kind, tint) {
      if (!last) return;
      tip.innerHTML = html;
      tip.className = 'awc-tip awc-tip-' + (kind || 'on');
      tip.style.background = tint || '';
      tip.hidden = false;
      const x = Math.min(last.x + 16, window.innerWidth - tip.offsetWidth - 6);
      tip.style.left = x + 'px';
      tip.style.top = last.y - 8 + 'px';
    }
    const hideTip = () => { tip.hidden = true; };
    const tint = (st) => (st ? edge(st) : '');

    function clearDrafts() {
      box.querySelectorAll('.awc-draft, .awc-ghost').forEach((n) => n.remove());
    }

    function paintRange(st) {
      const c = fl(st.cur);
      const s = Math.min(st.anchor, c);
      const e = Math.min(DAY, Math.max(st.anchor, c) + snap);
      const d0 = Math.min(st.anchorDay, st.curDay);
      const d1 = Math.max(st.anchorDay, st.curDay);
      return { s, e, d0, d1 };
    }

    function cutRange(s, e, raw) {
      const c = fl(raw);
      const a = Math.max(s, c);
      const b = Math.min(e, c + snap);
      return a > s && b < e ? [a, b] : null;
    }

    // ------------------------------------------------------------ gestures

    function onDrag() {
      if (!g || !last) return;
      const { day, raw } = locate(last.x, last.y);
      if (!g.moved && Math.hypot(last.x - g.x0, last.y - g.y0) >= DRAG_PX) g.moved = true;
      const k = ppm();

      if (g.type === 'paint') {
        g.curDay = day;
        g.cur = raw;
        if (!g.moved) return;
        const r = paintRange(g);
        clearDrafts();
        for (let d = r.d0; d <= r.d1; d++) {
          const n = el('div', 'awc-draft' + (g.state === 0 ? ' awc-draft-off' : ''), d === g.anchorDay ? hm(r.s) + '–' + hm(r.e) : '');
          n.style.top = r.s * k + 'px';
          n.style.height = Math.max((r.e - r.s) * k, 2) + 'px';
          if (g.state) n.style.background = rgba(edge(g.state), 0.78);
          colEls[d].appendChild(n);
        }
        showTip(
          (g.state === 0 ? '<i class="fa fa-eraser"></i> ' + esc(T('erase')) + ' ' : esc(stateName(g.state)) + ' ') +
            hm(r.s) + ' → ' + hm(r.e) + ' · ' + core.duration(r.e - r.s) + ' · ' + dayRangeText(r.d0, r.d1),
          g.state === 0 ? 'off' : 'on',
          tint(g.state),
        );
      } else if (g.type === 'seg') {
        if (!g.moved) return;
        const len = g.e - g.s;
        const ns = clamp(rs(g.s + raw - g.pressRaw), 0, DAY - len);
        g.td = day;
        g.ts = ns;
        g.copy = mods.shift;
        g.node.classList.toggle('awc-seg-moving', !g.copy);
        clearDrafts();
        const n = el('div', 'awc-ghost' + (g.copy ? ' awc-ghost-copy' : ''),
          (g.copy ? '<i class="fa fa-files-o"></i> ' : '') + hm(ns) + '–' + hm(ns + len));
        n.style.top = ns * k + 'px';
        n.style.height = Math.max(len * k, 12) + 'px';
        if (g.copy) n.style.background = rgba(edge(g.st), 0.65);
        colEls[day].appendChild(n);
        showTip(
          (g.copy ? '<i class="fa fa-files-o"></i> ' + esc(T('copyTo')) + ' ' : '<i class="fa fa-arrows"></i> ' + esc(T('moveTo')) + ' ') +
            dShort(day) + ' ' + hm(ns) + '–' + hm(ns + len),
          g.copy ? 'copy' : 'on',
          tint(g.st),
        );
      } else if (g.type === 'resize') {
        const minLen = Math.min(snap, g.e - g.s);
        if (g.edge === 'bottom') {
          g.ne = clamp(rs(g.e + raw - g.pressRaw), g.s + minLen, DAY);
          g.ns = g.s;
        } else {
          g.ns = clamp(rs(g.s + raw - g.pressRaw), 0, g.e - minLen);
          g.ne = g.e;
        }
        placeSeg(g.node, g.ns, g.ne, g.st, states().length > 2);
        showTip('<i class="fa fa-arrows-v"></i> ' + hm(g.ns) + '–' + hm(g.ne) + ' · ' + core.duration(g.ne - g.ns), 'on', tint(g.st));
      }
    }

    function finish(ev) {
      if (!g) return;
      const st = g;
      g = null;
      stopAutoScroll();
      clearDrafts();
      hideTip();
      try {
        cols.releasePointerCapture(st.pointerId);
      } catch (e) {
        /* already released */
      }
      const shift = ev ? ev.shiftKey : mods.shift;

      if (st.type === 'paint') {
        if (!st.moved) {
          if (st.state > 0) {
            openEdit({ day: st.anchorDay, s: st.anchor, e: Math.min(st.anchor + DEFAULT_LENGTH, DAY), state: st.state, isNew: true });
          } else {
            const hit = segAt(st.anchorDay, st.cur);
            if (hit) commit(core.removeRange(days, st.anchorDay, hit[0], hit[1]));
          }
          return;
        }
        const r = paintRange(st);
        const pieces = [];
        for (let d = r.d0; d <= r.d1; d++) pieces.push({ d, s: r.s, e: r.e });
        place(days, pieces, st.state);
      } else if (st.type === 'seg') {
        if (!st.moved) {
          openEdit({ day: st.d, s: st.s, e: st.e, state: st.st });
          return;
        }
        const len = st.e - st.s;
        const base = shift ? days : core.removeRange(days, st.d, st.s, st.e);
        place(base, [{ d: st.td, s: st.ts, e: st.ts + len }], st.st);
      } else if (st.type === 'resize') {
        if (st.ns === st.s && st.ne === st.e) return render();
        place(core.removeRange(days, st.d, st.s, st.e), [{ d: st.d, s: st.ns, e: st.ne }], st.st);
      }
    }

    function cancel() {
      if (!g) return;
      const st = g;
      g = null;
      stopAutoScroll();
      try {
        cols.releasePointerCapture(st.pointerId);
      } catch (e) {
        /* already released */
      }
      clearDrafts();
      hideTip();
      render();
    }

    function autoScroll() {
      if (raf || !g) return;
      const step = () => {
        raf = 0;
        if (!g || !last) return;
        const r = scroll.getBoundingClientRect();
        const top = r.top + q('.awc-head').offsetHeight;
        let dy = 0;
        if (last.y < top + 24) dy = -Math.min(24, Math.ceil((top + 24 - last.y) / 2));
        else if (last.y > r.bottom - 24) dy = Math.min(24, Math.ceil((last.y - (r.bottom - 24)) / 2));
        if (!dy) return;
        const before = scroll.scrollTop;
        scroll.scrollTop += dy;
        if (scroll.scrollTop !== before) {
          onDrag();
          raf = requestAnimationFrame(step);
        }
      };
      raf = requestAnimationFrame(step);
    }
    function stopAutoScroll() {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
    }

    function hoverTip(target) {
      if (!last || g || closeModal) return hideTip();
      const { day, raw } = locate(last.x, last.y);
      const erase = mods.alt || paint === 0;
      const segN = target && target.closest ? target.closest('.awc-seg') : null;
      if (erase) {
        const hit = segAt(day, raw);
        if (hit) showTip('<i class="fa fa-trash"></i> ' + esc(T('clickDelete', { what: stateName(hit[2]) + ' ' + hm(hit[0]) + '–' + hm(hit[1]) })), 'off');
        else showTip('<i class="fa fa-eraser"></i> ' + dShort(day) + ' ' + hm(fl(raw)), 'off');
        return;
      }
      if (segN) {
        const s = Number(segN.dataset.s);
        const e = Number(segN.dataset.e);
        if (target.closest('.awc-x')) return showTip('<i class="fa fa-trash"></i> ' + esc(T('deleteRange', { r: hm(s) + '–' + hm(e) })), 'off');
        if (target.classList.contains('awc-h')) return hideTip();
        if (mods.ctrl) {
          const c = cutRange(s, e, raw);
          if (c) return showTip('<i class="fa fa-scissors"></i> ' + esc(T('cutClick', { r: hm(c[0]) + '–' + hm(c[1]) })), 'cut');
          return showTip('<i class="fa fa-scissors"></i> ' + esc(T('tooClose')), 'cut');
        }
        if (mods.shift) return showTip('<i class="fa fa-files-o"></i> ' + esc(T('dragCopy')), 'copy', tint(paint));
        return hideTip();
      }
      const under = segAt(day, raw);
      showTip('<i class="fa fa-plus"></i> ' + dShort(day) + ' ' + hm(fl(raw)) + ' · ' + esc(stateName(paint)) +
        (under ? ' <span class="awc-tip-over">' + esc(T('overState', { name: stateName(under[2]) })) + '</span>' : ''), 'on', tint(paint));
    }

    cols.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0 || g || closeModal) return;
      if (closeMenu) closeMenu();
      box.focus({ preventScroll: true });
      last = { x: ev.clientX, y: ev.clientY };
      const t = ev.target;
      const { day, raw } = locate(ev.clientX, ev.clientY);
      const erase = ev.altKey || paint === 0;
      const segN = t.closest('.awc-seg');
      const base = { pointerId: ev.pointerId, x0: ev.clientX, y0: ev.clientY, moved: false };

      if (segN && !erase && Number(segN.dataset.state) === paint) {
        const d = Number(segN.dataset.day);
        const s = Number(segN.dataset.s);
        const e = Number(segN.dataset.e);
        const st = Number(segN.dataset.state);
        if (t.closest('.awc-x')) {
          ev.preventDefault();
          hideTip();
          commit(core.removeRange(days, d, s, e));
          return;
        }
        if (ev.ctrlKey || ev.metaKey) {
          ev.preventDefault();
          const c = cutRange(s, e, raw);
          if (c) commit(core.removeRange(days, d, c[0], c[1]));
          return;
        }
        if (t.classList.contains('awc-h')) {
          g = Object.assign(base, { type: 'resize', d, s, e, st, ns: s, ne: e, pressRaw: raw, node: segN, moved: true,
            edge: t.classList.contains('awc-h-top') ? 'top' : 'bottom' });
        } else {
          g = Object.assign(base, { type: 'seg', d, s, e, st, pressRaw: raw, node: segN });
        }
      } else {
        g = Object.assign(base, { type: 'paint', state: erase ? 0 : paint, anchorDay: day, anchor: fl(raw), curDay: day, cur: raw });
      }
      try {
        cols.setPointerCapture(ev.pointerId);
      } catch (e) {
        /* not supported */
      }
      hideTip();
      ev.preventDefault();
    });

    cols.addEventListener('pointermove', (ev) => {
      last = { x: ev.clientX, y: ev.clientY };
      mods.shift = ev.shiftKey;
      mods.ctrl = ev.ctrlKey || ev.metaKey;
      mods.alt = ev.altKey;
      if (g) {
        onDrag();
        autoScroll();
      } else {
        hovering = true;
        hoverTip(ev.target);
      }
    });
    cols.addEventListener('pointerup', finish);
    cols.addEventListener('pointercancel', cancel);
    cols.addEventListener('pointerleave', () => {
      hovering = false;
      if (!g) hideTip();
    });
    scroll.addEventListener('scroll', () => {
      if (!g) hideTip();
    });

    function onKeyState(ev) {
      const changed = mods.shift !== ev.shiftKey || mods.ctrl !== (ev.ctrlKey || ev.metaKey) || mods.alt !== ev.altKey;
      mods.shift = ev.shiftKey;
      mods.ctrl = ev.ctrlKey || ev.metaKey;
      mods.alt = ev.altKey;
      if (!changed) return;
      box.classList.toggle('awc-alt', mods.alt);
      if (g && g.type === 'seg' && g.moved) onDrag();
      else if (hovering && last) hoverTip(document.elementFromPoint(last.x, last.y));
    }
    document.addEventListener('keydown', onKeyState, true);
    document.addEventListener('keyup', onKeyState, true);

    box.addEventListener('keydown', (ev) => {
      const tag = ev.target && ev.target.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      const key = String(ev.key).toLowerCase();
      const mod = ev.ctrlKey || ev.metaKey;
      let handled = true;
      if (mod && key === 'z') ev.shiftKey ? redo() : undo();
      else if (mod && key === 'y') redo();
      else if (!mod && !ev.altKey && /^[0-9]$/.test(key) && !closeModal && Number(key) < states().length) selectState(Number(key));
      else if (key === 'escape' && (g || closeMenu)) {
        cancel();
        if (closeMenu) closeMenu();
      } else handled = false;
      if (handled) {
        ev.preventDefault();
        ev.stopPropagation();
      }
    });

    // ------------------------------------------------------------ toolbar (delegated – the bar is rebuilt on a language change)

    function setZoom(z) {
      const centre = (scroll.scrollTop + scroll.clientHeight / 2) / ppm();
      zoom = clamp(z, 0, ZOOMS.length - 1);
      render();
      scroll.scrollTop = centre * ppm() - scroll.clientHeight / 2;
      if (o.onZoom) o.onZoom(zoom);
    }

    q('.awc-bar').addEventListener('change', (ev) => {
      if (!ev.target.classList.contains('awc-snap')) return;
      snap = Number(ev.target.value);
      if (o.onSnap) o.onSnap(snap);
    });
    q('.awc-bar').addEventListener('click', (ev) => {
      const chip = ev.target.closest('.awc-schip[data-state]');
      if (chip) return selectState(Number(chip.dataset.state));
      const b = ev.target.closest('[data-act]');
      if (!b || b.disabled) return;
      switch (b.dataset.act) {
        case 'undo': return undo();
        case 'redo': return redo();
        case 'zoom-out': return setZoom(zoom - 1);
        case 'zoom-in': return setZoom(zoom + 1);
        case 'export': return openExport();
        case 'import': return openImport();
        case 'add-state': return openAddState();
        case 'help': {
          const help = q('.awc-help');
          help.hidden = !help.hidden;
          b.classList.toggle('selected', !help.hidden);
          return undefined;
        }
        case 'more': {
          const fill = paint || 1;
          const items = [];
          if (states().length === 2) {
            items.push({ icon: 'adjust', text: T('invert', { a: stateName(1), b: stateName(0) }), run: () => commit(core.invert(days)) });
          }
          items.push({ icon: 'clock-o', text: T('wholeWeek', { name: stateName(fill), n: fill }), run: () => commit(core.emptyWeek().map(() => [[0, DAY, fill]])) });
          if (overlapChoice) items.push({ icon: 'question-circle', text: T('askAgain'), run: () => { overlapChoice = null; } });
          items.push({ icon: 'trash', text: T('clearWeek'), run: () => commit(core.emptyWeek()), danger: true });
          return openMenu(b, items);
        }
        default: return undefined;
      }
    });
    heads.forEach((h) =>
      h.addEventListener('click', () => {
        const d = Number(h.dataset.day);
        const copyTo = (list) => {
          const next = core.clone(days);
          for (const i of list) next[i] = core.clone([days[d]])[0];
          commit(next);
        };
        openMenu(h, [
          { icon: 'files-o', text: T('copyDay', { day: dLong(d) }), run: () => { clip = core.clone([days[d]])[0]; } },
          {
            icon: 'clipboard',
            text: clip ? T('pasteDay') : T('pasteFirst'),
            disabled: !clip,
            run: () => {
              const next = core.clone(days);
              next[d] = core.clone([clip])[0];
              commit(next);
            },
          },
          { sep: true },
          { icon: 'briefcase', text: T('toWeekdays'), run: () => copyTo([0, 1, 2, 3, 4]) },
          { icon: 'coffee', text: T('toWeekend'), run: () => copyTo([5, 6]) },
          { icon: 'calendar', text: T('toAll'), run: () => copyTo([0, 1, 2, 3, 4, 5, 6]) },
          { sep: true },
          {
            icon: 'trash',
            text: T('clearDay', { day: dLong(d) }),
            danger: true,
            run: () => {
              const next = core.clone(days);
              next[d] = [];
              commit(next);
            },
          },
        ]);
      }),
    );

    // ------------------------------------------------------------ menu

    function openMenu(anchor, items) {
      if (closeMenu) closeMenu();
      const menu = el('div', 'awc-menu');
      for (const it of items) {
        if (it.sep) {
          menu.appendChild(el('div', 'awc-menu-sep'));
          continue;
        }
        const b = el('button', 'awc-menu-item' + (it.danger ? ' awc-danger' : ''), '<i class="fa fa-' + it.icon + '"></i> ' + esc(it.text));
        b.type = 'button';
        b.disabled = !!it.disabled;
        b.addEventListener('click', () => {
          closeMenu();
          it.run();
        });
        menu.appendChild(b);
      }
      box.appendChild(menu);
      const br = box.getBoundingClientRect();
      const ar = anchor.getBoundingClientRect();
      const left = clamp(ar.left - br.left, 4, Math.max(4, br.width - menu.offsetWidth - 4));
      menu.style.left = left + 'px';
      menu.style.top = ar.bottom - br.top + 2 + 'px';
      const outside = (ev) => {
        if (!menu.contains(ev.target) && !anchor.contains(ev.target)) closeMenu();
      };
      setTimeout(() => document.addEventListener('pointerdown', outside, true), 0);
      closeMenu = () => {
        document.removeEventListener('pointerdown', outside, true);
        menu.remove();
        closeMenu = null;
      };
    }

    // ------------------------------------------------------------ dialogs

    function modal(html, onKey, onClose) {
      if (closeModal) closeModal();
      hideTip();
      const back = el('div', 'awc-modal-back');
      const win = el('div', 'awc-modal', html);
      back.appendChild(win);
      box.appendChild(back);
      back.addEventListener('pointerdown', (ev) => {
        if (ev.target === back) closeModal();
      });
      win.addEventListener('keydown', (ev) => {
        if (ev.key === 'Escape') {
          ev.preventDefault();
          ev.stopPropagation();
          closeModal();
        } else if (onKey) onKey(ev);
      });
      closeModal = (silent) => {
        back.remove();
        closeModal = null;
        box.focus({ preventScroll: true });
        if (onClose && !silent) onClose();
      };
      win.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => closeModal()));
      return win;
    }

    const cancelBtn = () => '<button type="button" class="red-ui-button" data-close>' + esc(T('cancel')) + '</button>';
    const swatchBig = (st) => '<span class="awc-swatch" style="background:' + color(st) + ';border-color:' + edge(st) + '"></span>';

    /** Overlap with other states → cut at their edges / paint over / cancel. */
    function askOverlap(hits, pieces, state, apply) {
      const byState = {};
      for (const h of hits) (byState[h.st] = byState[h.st] || []).push(h);
      const lines = Object.keys(byState).map((st) => {
        const list = byState[st];
        const shown = list.slice(0, 4).map((h) => dShort(h.d) + ' ' + hm(h.s) + '–' + hm(h.e)).join(', ');
        return '<div class="awc-ov-line">' + stateLabel(Number(st)) + ' <span class="awc-ov-times">' + shown +
          (list.length > 4 ? ' … (+' + (list.length - 4) + ')' : '') + '</span></div>';
      });
      const p0 = pieces[0];
      const dayText = pieces.length > 1 ? dayRangeText(pieces[0].d, pieces[pieces.length - 1].d) : dShort(p0.d);
      const nm = esc(stateName(state));
      const win = modal(
        '<h4><i class="fa fa-clone"></i> ' + esc(T('ovTitle')) + '</h4>' +
          '<div class="awc-ov-line awc-ov-new">' + stateLabel(state) + ' <span class="awc-ov-times">' + dayText + ' ' + hm(p0.s) + '–' + hm(p0.e) + '</span></div>' +
          '<div class="awc-mhint">' + esc(T('ovOver')) + '</div>' + lines.join('') +
          '<div class="awc-choice">' +
          '  <button type="button" class="red-ui-button awc-fit"><i class="fa fa-scissors"></i><b>' + esc(T('ovFit')) + '</b>' +
          '    <span>' + T('ovFitText', { name: nm }) + '</span></button>' +
          '  <button type="button" class="red-ui-button awc-over"><i class="fa fa-paint-brush"></i><b>' + esc(T('ovPaint')) + '</b>' +
          '    <span>' + T('ovPaintText', { name: nm }) + '</span></button>' +
          '</div>' +
          '<label class="awc-check"><input type="checkbox" class="awc-remember"> ' + esc(T('remember')) + '</label>' +
          '<div class="awc-mact"><span class="awc-flex"></span>' + cancelBtn() + '</div>',
        null,
        () => render(),
      );
      const choose = (mode) => {
        if (win.querySelector('.awc-remember').checked) overlapChoice = mode;
        closeModal(true);
        apply(mode);
      };
      win.querySelector('.awc-fit').addEventListener('click', () => choose('fit'));
      win.querySelector('.awc-over').addEventListener('click', () => choose('over'));
      setTimeout(() => win.querySelector('.awc-fit').focus(), 0);
    }

    /** New state: name + value (both can be changed later in Settings → States). */
    function openAddState() {
      const n = states().length;
      const win = modal(
        '<h4>' + swatchBig(n) + esc(T('newState', { n })) + '</h4>' +
          '<div class="awc-mrow"><label>' + esc(T('name')) + '</label><input type="text" class="awc-sname" placeholder="' + esc(T('egName')) + '"></div>' +
          '<div class="awc-mrow"><label>' + esc(T('value')) + '</label><input type="text" class="awc-svalue" placeholder="' + esc(T('egValue', { n })) + '"></div>' +
          '<div class="awc-mhint">' + T('addStateHint') + '</div>' +
          '<div class="awc-mact"><span class="awc-flex"></span>' + cancelBtn() +
          '<button type="button" class="red-ui-button primary awc-ok">' + esc(T('addPaint')) + '</button></div>',
        (ev) => {
          if (ev.key === 'Enter') {
            ev.preventDefault();
            ev.stopPropagation();
            save();
          }
        },
      );
      function save() {
        const idx = o.onAddState(win.querySelector('.awc-sname').value, win.querySelector('.awc-svalue').value);
        closeModal(true);
        if (idx !== undefined) selectState(idx);
      }
      win.querySelector('.awc-ok').addEventListener('click', save);
      setTimeout(() => win.querySelector('.awc-sname').focus(), 0);
    }

    function dayChips(selected) {
      return [0, 1, 2, 3, 4, 5, 6].map((i) =>
        '<button type="button" class="awc-chip' + (selected.has(i) ? ' selected' : '') + '" data-d="' + i + '">' + dShort(i) + '</button>').join('');
    }

    function stateChips(selected) {
      return states()
        .map((st, i) => (i === 0 ? '' : '<button type="button" class="awc-chip awc-schip-m' + (i === selected ? ' selected' : '') +
          '" data-st="' + i + '" style="--awc-chip:' + color(i) + ';--awc-chip-edge:' + edge(i) + '">' + swatch(i) + i + ' ' + esc(st.name) + '</button>'))
        .join('');
    }

    /** Exact times: new block (isNew) or an existing one. */
    function openEdit({ day, s, e, state, isNew }) {
      const sel = new Set([day]);
      let chosen = state || paint || 1;
      const win = modal(
        '<h4><span class="awc-swatch"></span><span class="awc-mtitle"></span></h4>' +
          '<div class="awc-mrow"><label>' + esc(T('from')) + '</label><input type="time" class="awc-from" step="60" required></div>' +
          '<div class="awc-mrow"><label>' + esc(T('to')) + '</label><input type="time" class="awc-to" step="60" required><span class="awc-mnote"></span></div>' +
          '<div class="awc-mrow awc-mrow-top"><label>' + esc(T('state')) + '</label><div class="awc-chips awc-mstates">' + stateChips(chosen) + '</div></div>' +
          '<div class="awc-mrow"><label>' + esc(T('days')) + '</label><div class="awc-chips awc-mdays">' + dayChips(sel) + '</div></div>' +
          '<div class="awc-mrow"><label></label><div class="awc-quick">' +
          '<a href="#" data-q="0,1,2,3,4">' + esc(T('monFri')) + '</a><a href="#" data-q="5,6">' + esc(T('satSun')) + '</a>' +
          '<a href="#" data-q="0,1,2,3,4,5,6">' + esc(T('everyDay')) + '</a><a href="#" data-q="' + day + '">' + esc(T('only', { day: dShort(day) })) + '</a></div></div>' +
          '<div class="awc-merr"></div>' +
          '<div class="awc-mact">' +
          (isNew ? '' : '<button type="button" class="red-ui-button awc-del"><i class="fa fa-trash"></i> ' + esc(T('delete')) + '</button>') +
          '<span class="awc-flex"></span>' + cancelBtn() +
          '<button type="button" class="red-ui-button primary awc-ok">' + esc(isNew ? T('add') : T('save')) + '</button></div>',
        (ev) => {
          if (ev.key === 'Enter') {
            ev.preventDefault();
            ev.stopPropagation();
            save();
          }
        },
      );
      const from = win.querySelector('.awc-from');
      const to = win.querySelector('.awc-to');
      const note = win.querySelector('.awc-mnote');
      const err = win.querySelector('.awc-merr');
      const title = () => {
        const sw = win.querySelector('.awc-swatch');
        sw.style.background = color(chosen);
        sw.style.borderColor = edge(chosen);
        win.querySelector('.awc-mtitle').textContent = (isNew ? T('newPrefix') : '') + stateName(chosen) + (isNew ? '' : ' · ' + dLong(day));
      };
      title();
      from.value = hm(s);
      to.value = e >= DAY ? '00:00' : hm(e);
      win.querySelectorAll('.awc-mstates .awc-chip').forEach((c) =>
        c.addEventListener('click', () => {
          chosen = Number(c.dataset.st);
          win.querySelectorAll('.awc-mstates .awc-chip').forEach((x) => x.classList.toggle('selected', x === c));
          title();
        }),
      );
      const chips = () => win.querySelectorAll('.awc-mdays .awc-chip').forEach((c) => c.classList.toggle('selected', sel.has(Number(c.dataset.d))));
      win.querySelectorAll('.awc-mdays .awc-chip').forEach((c) =>
        c.addEventListener('click', () => {
          const d = Number(c.dataset.d);
          if (sel.has(d)) sel.delete(d);
          else sel.add(d);
          chips();
        }),
      );
      win.querySelectorAll('.awc-quick a').forEach((a) =>
        a.addEventListener('click', (ev) => {
          ev.preventDefault();
          sel.clear();
          a.dataset.q.split(',').forEach((d) => sel.add(Number(d)));
          chips();
        }),
      );
      const read = () => {
        const f = core.toMinutes(from.value);
        const t = core.toMinutes(to.value);
        if (!Number.isFinite(f) || !Number.isFinite(t)) return { error: T('errBoth') };
        if (f === t) return { error: T('errSame') };
        return { f, t };
      };
      const updateNote = () => {
        const r = read();
        err.textContent = '';
        if (r.error) note.textContent = '';
        else if (r.t === 0) note.textContent = T('midnight', { d: core.duration(DAY - r.f) });
        else if (r.t < r.f) note.innerHTML = '<i class="fa fa-moon-o"></i> ' + esc(T('nextDay', { d: core.duration(DAY - r.f + r.t) }));
        else note.textContent = core.duration(r.t - r.f);
      };
      from.addEventListener('input', updateNote);
      to.addEventListener('input', updateNote);
      updateNote();
      function save() {
        const r = read();
        if (r.error) return void (err.textContent = r.error);
        if (!sel.size) return void (err.textContent = T('errDays'));
        const base = isNew ? days : core.removeRange(days, day, s, e);
        const pieces = [];
        for (const d of [...sel].sort()) {
          if (r.t === 0 || r.t > r.f) pieces.push({ d, s: r.f, e: r.t || DAY });
          else {
            pieces.push({ d, s: r.f, e: DAY });
            pieces.push({ d: (d + 1) % 7, s: 0, e: r.t });
          }
        }
        closeModal(true);
        place(base, pieces, chosen);
      }
      win.querySelector('.awc-ok').addEventListener('click', save);
      const del = win.querySelector('.awc-del');
      if (del) {
        del.addEventListener('click', () => {
          closeModal(true);
          commit(core.removeRange(days, day, s, e));
        });
      }
      setTimeout(() => from.focus(), 0);
    }

    function copyText(text, area, done) {
      const fallback = () => {
        area.removeAttribute('readonly');
        area.select();
        let ok = false;
        try {
          ok = document.execCommand('copy');
        } catch (e) {
          ok = false;
        }
        area.setAttribute('readonly', 'readonly');
        done(ok);
      };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(() => done(true), fallback);
      } else fallback();
    }

    function openExport() {
      const settings = o.getSettings ? o.getSettings() : null;
      let format = 'json';
      const win = modal(
        '<h4><i class="fa fa-share-square-o"></i> ' + esc(T('export')) + '</h4>' +
          '<div class="awc-switch"><button type="button" class="red-ui-button red-ui-button-small selected" data-f="json">' + esc(T('exportJson')) + '</button>' +
          '<button type="button" class="red-ui-button red-ui-button-small" data-f="text">' + esc(T('exportText')) + '</button></div>' +
          '<textarea class="awc-ta" readonly spellcheck="false"></textarea>' +
          '<div class="awc-mhint">' + T('exportHint') + '</div>' +
          '<div class="awc-mact"><span class="awc-copied"></span><span class="awc-flex"></span>' +
          '<button type="button" class="red-ui-button" data-close>' + esc(T('close')) + '</button>' +
          '<button type="button" class="red-ui-button primary awc-copy"><i class="fa fa-clipboard"></i> ' + esc(T('copy')) + '</button></div>',
      );
      const ta = win.querySelector('.awc-ta');
      const fill = () => {
        ta.value = format === 'text' ? core.exportText(days) : core.exportJSON(days, settings);
        win.querySelectorAll('[data-f]').forEach((b) => b.classList.toggle('selected', b.dataset.f === format));
      };
      win.querySelectorAll('[data-f]').forEach((b) =>
        b.addEventListener('click', () => {
          format = b.dataset.f;
          fill();
        }),
      );
      win.querySelector('.awc-copy').addEventListener('click', () =>
        copyText(ta.value, ta, (ok) => {
          win.querySelector('.awc-copied').innerHTML = ok ? '<i class="fa fa-check"></i> ' + esc(T('copied')) : esc(T('copyManual'));
        }),
      );
      fill();
      setTimeout(() => ta.select(), 0);
    }

    function openImport() {
      const others = o.otherNodes ? o.otherNodes() : [];
      const win = modal(
        '<h4><i class="fa fa-clipboard"></i> ' + esc(T('import')) + '</h4>' +
          '<div class="awc-mrow"><label>' + esc(T('copyFrom')) + '</label><select class="awc-src">' +
          '<option value="">' + esc(others.length ? T('otherNode') : T('noOther')) + '</option>' +
          others.map((n, i) => '<option value="' + i + '">' + esc(n.label) + '</option>').join('') +
          '</select></div>' +
          '<textarea class="awc-ta" spellcheck="false" placeholder="' + esc(T('importPh')) + '"></textarea>' +
          '<label class="awc-check"><input type="checkbox" class="awc-withset"> ' + esc(T('withSettings')) + '</label>' +
          '<div class="awc-mhint awc-parse">&nbsp;</div>' +
          '<div class="awc-mact"><span class="awc-flex"></span>' + cancelBtn() +
          '<button type="button" class="red-ui-button primary awc-ok" disabled>' + esc(T('replaceWeek')) + '</button></div>',
      );
      const src = win.querySelector('.awc-src');
      const ta = win.querySelector('.awc-ta');
      const withSet = win.querySelector('.awc-withset');
      const out = win.querySelector('.awc-parse');
      const ok = win.querySelector('.awc-ok');
      let result = null;
      src.disabled = !others.length;
      const parse = () => {
        result = null;
        ok.disabled = true;
        if (!ta.value.trim()) {
          out.innerHTML = '&nbsp;';
          return;
        }
        try {
          result = core.importText(ta.value);
          const per = core.stateMinutes(result.schedule);
          const used = Object.keys(per).filter((k) => k !== '0' && per[k]).map(Number);
          out.innerHTML = '<span class="awc-ok-text"><i class="fa fa-check"></i> ' +
            esc(used.length ? used.map((st) => T('stateHours', { n: st, h: hoursText(per[st]) })).join(' · ') : T('emptyWeek')) + '</span>';
          ok.disabled = false;
        } catch (e) {
          out.innerHTML = '<span class="awc-err-text"><i class="fa fa-exclamation-triangle"></i> ' + esc(e.message) + '</span>';
        }
        withSet.disabled = !(result && result.settings);
        if (withSet.disabled) withSet.checked = false;
      };
      src.addEventListener('change', () => {
        const n = others[Number(src.value)];
        if (!n) return;
        ta.value = core.exportJSON(n.days, n.settings || null);
        withSet.checked = false;
        parse();
      });
      ta.addEventListener('input', parse);
      ok.addEventListener('click', () => {
        if (!result) return;
        const settings = withSet.checked ? result.settings : null;
        closeModal(true);
        if (settings && o.applySettings) o.applySettings(settings);
        commit(result.schedule);
      });
      parse();
      setTimeout(() => (others.length ? src.focus() : ta.focus()), 0);
    }

    // ------------------------------------------------------------ public

    texts();
    render();
    // start the view an hour before the earliest painted time of the week (or at 06:00)
    let first = DAY;
    days.forEach((list, d) => {
      for (const [s, , st] of list) {
        const continued = s === 0 && days[(d + 6) % 7].some((r) => r[1] === DAY && r[2] === st);
        if (!continued) first = Math.min(first, s);
      }
    });
    scroll.scrollTop = Math.max(0, (first < DAY ? first - 60 : 6 * 60) * ppm());
    const clock = setInterval(() => {
      if (!g && !closeModal) render();
    }, 30000);

    return {
      getDays: () => core.clone(days),
      setDays(next) {
        commit(core.normalize(next));
      },
      getSnap: () => snap,
      getZoom: () => zoom,
      getState: () => paint,
      selectState,
      refresh: render,
      /** Labels changed language. */
      relabel() {
        if (closeMenu) closeMenu();
        texts();
        render();
      },
      resize(height) {
        box.style.height = Math.max(240, Math.floor(height)) + 'px';
      },
      destroy() {
        clearInterval(clock);
        stopAutoScroll();
        document.removeEventListener('keydown', onKeyState, true);
        document.removeEventListener('keyup', onKeyState, true);
        if (closeMenu) closeMenu();
        tip.remove();
        host.textContent = '';
      },
    };
  }

  root.AfyaWeekEditor = { create };
})(typeof self !== 'undefined' ? self : this);
