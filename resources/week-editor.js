/**
 * AFYA week calendar – interactive week editor for the Node-RED edit dialog (browser only).
 * (C) 2026 Marcin Chuć · MIT
 *
 * Works like the lane schedule of the Parkowa bowling app:
 *   - drag on the empty grid → paint an ON time (drag sideways = several days at once),
 *   - click on an empty place → dialog with exact times, more days, overnight,
 *   - drag a block → move it (hold Shift = copy), top/bottom edge → stretch,
 *   - Ctrl/⌘ + click on a block → cut out one grid step, × → delete,
 *   - OFF mode (or hold Alt) → erase by dragging, click on a block deletes it,
 *   - day name → copy / paste / clear the day, Ctrl/⌘+Z / Ctrl/⌘+Shift+Z → undo / redo.
 * Needs AfyaWeekCore (week-core.js).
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

  const TEMPLATE =
    '<div class="awc-bar">' +
    '  <span class="awc-modes">' +
    '    <button type="button" class="red-ui-button red-ui-button-small awc-mode selected" data-mode="on" title="Paint ON times (drag on the grid)"><i class="fa fa-paint-brush"></i> ON</button>' +
    '    <button type="button" class="red-ui-button red-ui-button-small awc-mode" data-mode="off" title="Erase – drag over ON times (or hold Alt)"><i class="fa fa-eraser"></i> OFF</button>' +
    '  </span>' +
    '  <select class="awc-snap" title="Grid – times snap to it"></select>' +
    '  <span class="awc-gap"></span>' +
    '  <button type="button" class="red-ui-button red-ui-button-small awc-undo" title="Undo (Ctrl/⌘+Z)"><i class="fa fa-undo"></i></button>' +
    '  <button type="button" class="red-ui-button red-ui-button-small awc-redo" title="Redo (Ctrl/⌘+Shift+Z)"><i class="fa fa-repeat"></i></button>' +
    '  <span class="awc-gap"></span>' +
    '  <button type="button" class="red-ui-button red-ui-button-small awc-zoom-out" title="Smaller"><i class="fa fa-search-minus"></i></button>' +
    '  <button type="button" class="red-ui-button red-ui-button-small awc-zoom-in" title="Bigger"><i class="fa fa-search-plus"></i></button>' +
    '  <span class="awc-flex"></span>' +
    '  <button type="button" class="red-ui-button red-ui-button-small awc-import" title="Import – paste an export or copy the week of another node"><i class="fa fa-clipboard"></i> Import</button>' +
    '  <button type="button" class="red-ui-button red-ui-button-small awc-export" title="Export – copy the week (and settings) to another node"><i class="fa fa-share-square-o"></i> Export</button>' +
    '  <button type="button" class="red-ui-button red-ui-button-small awc-more" title="More"><i class="fa fa-ellipsis-v"></i></button>' +
    '  <button type="button" class="red-ui-button red-ui-button-small awc-help-btn" title="How to use it"><i class="fa fa-question"></i></button>' +
    '</div>' +
    '<div class="awc-help" hidden>' +
    '  <div><b>Drag</b> on the grid – paint an ON time; drag sideways to paint <b>several days</b> at once.</div>' +
    '  <div><b>Click</b> on an empty place – exact times, more days, overnight (22:00 → 06:00).</div>' +
    '  <div><b>Drag a block</b> – move it · hold <kbd>Shift</kbd> – <b>copy</b> (also to another day).</div>' +
    '  <div><b>Top / bottom edge</b> of a block – stretch · <b>click</b> a block – edit.</div>' +
    '  <div><kbd>Ctrl</kbd>/<kbd>⌘</kbd> + click on a block – cut out one grid step · <b>×</b> – delete.</div>' +
    '  <div><b>OFF</b> mode or hold <kbd>Alt</kbd> – erase by dragging; a click deletes a block.</div>' +
    '  <div><b>Day name</b> – copy / paste / copy to Mon–Fri / clear. <kbd>Ctrl</kbd>/<kbd>⌘</kbd>+<kbd>Z</kbd> – undo.</div>' +
    '  <div class="awc-help-legend"><span class="awc-lg awc-lg-fuzz"></span> random range ·' +
    '    <span class="awc-lg awc-lg-real"></span> real times this week (with randomization) ·' +
    '    <span class="awc-lg awc-lg-now"></span> now</div>' +
    '</div>' +
    '<div class="awc-scroll">' +
    '  <div class="awc-head"><div class="awc-corner"></div></div>' +
    '  <div class="awc-body">' +
    '    <div class="awc-rail"></div>' +
    '    <div class="awc-cols"></div>' +
    '    <div class="awc-empty"><i class="fa fa-hand-pointer-o"></i><span>Drag on the grid to paint ON times<br>or click for exact times</span></div>' +
    '  </div>' +
    '</div>' +
    '<div class="awc-foot"><span class="awc-total"></span><span class="awc-flex"></span><span class="awc-foot-legend"></span></div>';

  function create(host, options) {
    const core = root.AfyaWeekCore;
    const o = options || {};
    let days = core.normalize(o.days || core.emptyWeek());
    let snap = SNAPS.indexOf(Number(o.snap)) >= 0 ? Number(o.snap) : 15;
    let zoom = clamp(o.zoom === undefined ? 2 : Number(o.zoom), 0, ZOOMS.length - 1);
    let mode = 'on';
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
    box.innerHTML = TEMPLATE;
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

    const snapSel = q('.awc-snap');
    SNAPS.forEach((m) => snapSel.appendChild(new Option(m === 60 ? 'grid 1 h' : 'grid ' + m + ' min', m)));
    snapSel.value = snap;

    const heads = [];
    const colEls = [];
    for (let d = 0; d < 7; d++) {
      const h = el('div', 'awc-dh', '<b>' + core.DAY_SHORT[d] + '</b><span class="awc-dh-h"></span><i class="fa fa-caret-down"></i>');
      h.dataset.day = d;
      h.title = core.DAY_NAMES[d] + ' – copy, paste, clear';
      head.appendChild(h);
      heads.push(h);
      const c = el('div', 'awc-col');
      c.dataset.day = d;
      cols.appendChild(c);
      colEls.push(c);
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
    const dayRangeText = (d0, d1) =>
      d0 === d1 ? core.DAY_SHORT[d0] : core.DAY_SHORT[d0] + '–' + core.DAY_SHORT[d1];

    // ------------------------------------------------------------ rendering

    function segEl(d, s, e) {
      const n = el('div', 'awc-seg');
      n.dataset.day = d;
      n.dataset.s = s;
      n.dataset.e = e;
      placeSeg(n, s, e);
      if (s === 0 && days[(d + 6) % 7].some((r) => r[1] === DAY)) n.classList.add('awc-cont-top');
      if (e === DAY && days[(d + 1) % 7].some((r) => r[0] === 0)) n.classList.add('awc-cont-bot');
      n.title = hm(s) + '–' + hm(e) + ' · ' + core.duration(e - s) + '\nDrag: move · Shift: copy · edges: stretch · click: edit';
      return n;
    }

    function placeSeg(n, s, e) {
      const k = ppm();
      const h = (e - s) * k;
      n.style.top = s * k + 'px';
      n.style.height = Math.max(h, 3) + 'px';
      n.innerHTML =
        (h >= 12 ? '<span class="awc-seg-t">' + hm(s) + '–' + hm(e) + '</span>' : '') +
        (h >= 26 ? '<span class="awc-seg-d">' + core.duration(e - s) + '</span>' : '') +
        '<button type="button" class="awc-x" title="Delete" tabindex="-1">×</button>' +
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
      box.style.setProperty('--awc-pxh', pxh + 'px');
      q('.awc-body').style.height = 24 * pxh + 'px';
      box.classList.toggle('awc-mode-off', mode === 'off');
      box.querySelectorAll('.awc-mode').forEach((b) => b.classList.toggle('selected', b.dataset.mode === mode));

      rail.textContent = '';
      const every = pxh < 24 ? 2 : 1;
      for (let h = every; h < 24; h += every) {
        const lab = el('span', 'awc-hour', (h < 10 ? '0' : '') + h + ':00');
        lab.style.top = h * pxh + 'px';
        rail.appendChild(lab);
      }

      const p = preview();
      const now = new Date();
      let wc = null;
      try {
        wc = core.wallClock(now, p.tz);
      } catch (e) {
        wc = null;
      }
      const plan = p.randomize > 0 ? core.edges(days, p.randomize) : null;
      const fuzz = [[], [], [], [], [], [], []];
      if (plan) {
        for (const edge of plan.list) {
          if (!edge.max) continue;
          for (const [d, s, e] of weekPieces(edge.at - edge.max, edge.at + edge.max + 1)) fuzz[d].push([s, e]);
        }
      }

      colEls.forEach((col, d) => {
        col.textContent = '';
        const today = wc && wc.weekday === d;
        col.classList.toggle('awc-today', !!today);
        heads[d].classList.toggle('awc-today', !!today);
        heads[d].querySelector('.awc-dh-h').textContent = hoursText(core.dayMinutes(days[d]));
        for (const [s, e] of days[d]) col.appendChild(segEl(d, s, e));
        for (const [s, e] of fuzz[d]) {
          const f = el('div', 'awc-fuzz');
          f.style.top = s * k + 'px';
          f.style.height = Math.max((e - s) * k, 2) + 'px';
          col.appendChild(f);
        }
        if (plan) {
          for (const [s, e] of core.dayPreview(days, p, now, d)) {
            const r = el('div', 'awc-real');
            r.style.top = s * k + 'px';
            r.style.height = Math.max((e - s) * k, 2) + 'px';
            r.title = 'This week really: ' + hm(s) + '–' + hm(e);
            col.appendChild(r);
          }
        }
        if (today) {
          const n = el('div', 'awc-now', '<span>' + wc.hhmm + '</span>');
          n.style.top = wc.minute * k + 'px';
          col.appendChild(n);
        }
      });

      const total = core.totalMinutes(days);
      empty.hidden = total > 0;
      q('.awc-total').innerHTML =
        '<b>' + hoursText(total) + '</b> a week · ' + Math.round((total / core.WEEK) * 100) + ' % ON';
      q('.awc-foot-legend').innerHTML = plan
        ? '<span class="awc-lg awc-lg-fuzz"></span> ±' + p.randomize + ' min · <span class="awc-lg awc-lg-real"></span> this week'
        : '';
      q('.awc-undo').disabled = !undoStack.length;
      q('.awc-redo').disabled = !redoStack.length;
      q('.awc-zoom-out').disabled = zoom === 0;
      q('.awc-zoom-in').disabled = zoom === ZOOMS.length - 1;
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

    function showTip(html, kind) {
      if (!last) return;
      tip.innerHTML = html;
      tip.className = 'awc-tip awc-tip-' + (kind || 'on');
      tip.hidden = false;
      const x = Math.min(last.x + 16, window.innerWidth - tip.offsetWidth - 6);
      tip.style.left = x + 'px';
      tip.style.top = last.y - 8 + 'px';
    }
    const hideTip = () => { tip.hidden = true; };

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
          const n = el('div', 'awc-draft' + (g.mode === 'off' ? ' awc-draft-off' : ''), d === g.anchorDay ? hm(r.s) + '–' + hm(r.e) : '');
          n.style.top = r.s * k + 'px';
          n.style.height = Math.max((r.e - r.s) * k, 2) + 'px';
          colEls[d].appendChild(n);
        }
        showTip(
          (g.mode === 'off' ? '<i class="fa fa-eraser"></i> erase ' : '<i class="fa fa-paint-brush"></i> ON ') +
            hm(r.s) + ' → ' + hm(r.e) + ' · ' + core.duration(r.e - r.s) + ' · ' + dayRangeText(r.d0, r.d1),
          g.mode,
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
        colEls[day].appendChild(n);
        showTip(
          (g.copy ? '<i class="fa fa-files-o"></i> copy to ' : '<i class="fa fa-arrows"></i> move to ') +
            core.DAY_SHORT[day] + ' ' + hm(ns) + '–' + hm(ns + len),
          g.copy ? 'copy' : 'on',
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
        placeSeg(g.node, g.ns, g.ne);
        showTip('<i class="fa fa-arrows-v"></i> ' + hm(g.ns) + '–' + hm(g.ne) + ' · ' + core.duration(g.ne - g.ns), 'on');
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
          if (st.mode === 'on') {
            openEdit({ day: st.anchorDay, s: st.anchor, e: Math.min(st.anchor + DEFAULT_LENGTH, DAY), isNew: true });
          } else {
            const hit = segAt(st.anchorDay, st.cur);
            if (hit) commit(core.removeRange(days, st.anchorDay, hit[0], hit[1]));
          }
          return;
        }
        const r = paintRange(st);
        let next = days;
        for (let d = r.d0; d <= r.d1; d++) {
          next = st.mode === 'on' ? core.addRange(next, d, r.s, r.e) : core.removeRange(next, d, r.s, r.e);
        }
        commit(next);
      } else if (st.type === 'seg') {
        if (!st.moved) {
          openEdit({ day: st.d, s: st.s, e: st.e });
          return;
        }
        const len = st.e - st.s;
        let next = shift ? days : core.removeRange(days, st.d, st.s, st.e);
        next = core.addRange(next, st.td, st.ts, st.ts + len);
        commit(next);
      } else if (st.type === 'resize') {
        commit(core.addRange(core.removeRange(days, st.d, st.s, st.e), st.d, st.ns, st.ne));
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
      const erase = mods.alt || mode === 'off';
      const segN = target && target.closest ? target.closest('.awc-seg') : null;
      if (erase) {
        const hit = segAt(day, raw);
        if (hit) showTip('<i class="fa fa-trash"></i> click: delete ' + hm(hit[0]) + '–' + hm(hit[1]) + ' · drag: erase', 'off');
        else showTip('<i class="fa fa-eraser"></i> ' + core.DAY_SHORT[day] + ' ' + hm(fl(raw)), 'off');
        return;
      }
      if (segN) {
        const s = Number(segN.dataset.s);
        const e = Number(segN.dataset.e);
        if (target.closest('.awc-x')) return showTip('<i class="fa fa-trash"></i> delete ' + hm(s) + '–' + hm(e), 'off');
        if (target.classList.contains('awc-h')) return hideTip();
        if (mods.ctrl) {
          const c = cutRange(s, e, raw);
          if (c) return showTip('<i class="fa fa-scissors"></i> ' + hm(c[0]) + '–' + hm(c[1]) + ' · click to cut', 'cut');
          return showTip('<i class="fa fa-scissors"></i> too close to the edge', 'cut');
        }
        if (mods.shift) return showTip('<i class="fa fa-files-o"></i> drag to copy', 'copy');
        return hideTip();
      }
      showTip('<i class="fa fa-plus"></i> ' + core.DAY_SHORT[day] + ' ' + hm(fl(raw)), 'on');
    }

    cols.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0 || g || closeModal) return;
      if (closeMenu) closeMenu();
      box.focus({ preventScroll: true });
      last = { x: ev.clientX, y: ev.clientY };
      const t = ev.target;
      const { day, raw } = locate(ev.clientX, ev.clientY);
      const erase = ev.altKey || mode === 'off';
      const segN = t.closest('.awc-seg');
      const base = { pointerId: ev.pointerId, x0: ev.clientX, y0: ev.clientY, moved: false };

      if (segN && !erase) {
        const d = Number(segN.dataset.day);
        const s = Number(segN.dataset.s);
        const e = Number(segN.dataset.e);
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
          g = Object.assign(base, { type: 'resize', d, s, e, ns: s, ne: e, pressRaw: raw, node: segN, moved: true,
            edge: t.classList.contains('awc-h-top') ? 'top' : 'bottom' });
        } else {
          g = Object.assign(base, { type: 'seg', d, s, e, pressRaw: raw, node: segN });
        }
      } else {
        g = Object.assign(base, { type: 'paint', mode: erase ? 'off' : 'on', anchorDay: day, anchor: fl(raw), curDay: day, cur: raw });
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
      else if (key === 'escape' && (g || closeMenu)) {
        cancel();
        if (closeMenu) closeMenu();
      } else handled = false;
      if (handled) {
        ev.preventDefault();
        ev.stopPropagation();
      }
    });

    // ------------------------------------------------------------ toolbar

    box.querySelectorAll('.awc-mode').forEach((b) =>
      b.addEventListener('click', () => {
        mode = b.dataset.mode;
        render();
      }),
    );
    snapSel.addEventListener('change', () => {
      snap = Number(snapSel.value);
      if (o.onSnap) o.onSnap(snap);
    });
    q('.awc-undo').addEventListener('click', undo);
    q('.awc-redo').addEventListener('click', redo);
    function setZoom(z) {
      const centre = (scroll.scrollTop + scroll.clientHeight / 2) / ppm();
      zoom = clamp(z, 0, ZOOMS.length - 1);
      render();
      scroll.scrollTop = centre * ppm() - scroll.clientHeight / 2;
      if (o.onZoom) o.onZoom(zoom);
    }
    q('.awc-zoom-out').addEventListener('click', () => setZoom(zoom - 1));
    q('.awc-zoom-in').addEventListener('click', () => setZoom(zoom + 1));
    q('.awc-help-btn').addEventListener('click', () => {
      const help = q('.awc-help');
      help.hidden = !help.hidden;
      q('.awc-help-btn').classList.toggle('selected', !help.hidden);
    });
    q('.awc-export').addEventListener('click', openExport);
    q('.awc-import').addEventListener('click', openImport);
    q('.awc-more').addEventListener('click', (ev) => {
      openMenu(ev.currentTarget, [
        { icon: 'adjust', text: 'Invert (ON ↔ OFF)', run: () => commit(core.invert(days)) },
        { icon: 'clock-o', text: 'Every day 24 h (always ON)', run: () => commit(core.invert(core.emptyWeek())) },
        { icon: 'trash', text: 'Clear the whole week', run: () => commit(core.emptyWeek()), danger: true },
      ]);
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
          { icon: 'files-o', text: 'Copy ' + core.DAY_NAMES[d], run: () => { clip = core.clone([days[d]])[0]; } },
          {
            icon: 'clipboard',
            text: clip ? 'Paste here (replace)' : 'Paste here – copy a day first',
            disabled: !clip,
            run: () => {
              const next = core.clone(days);
              next[d] = core.clone([clip])[0];
              commit(next);
            },
          },
          { sep: true },
          { icon: 'briefcase', text: 'Copy to Mon–Fri', run: () => copyTo([0, 1, 2, 3, 4]) },
          { icon: 'coffee', text: 'Copy to Sat–Sun', run: () => copyTo([5, 6]) },
          { icon: 'calendar', text: 'Copy to every day', run: () => copyTo([0, 1, 2, 3, 4, 5, 6]) },
          { sep: true },
          {
            icon: 'trash',
            text: 'Clear ' + core.DAY_NAMES[d],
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

    function modal(html, onKey) {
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
      closeModal = () => {
        back.remove();
        closeModal = null;
        box.focus({ preventScroll: true });
      };
      win.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => closeModal()));
      return win;
    }

    function dayChips(selected) {
      return core.DAY_SHORT.map((n, i) =>
        '<button type="button" class="awc-chip' + (selected.has(i) ? ' selected' : '') + '" data-d="' + i + '">' + n + '</button>').join('');
    }

    /** Exact times: new ON time (isNew) or an existing block. */
    function openEdit({ day, s, e, isNew }) {
      const sel = new Set([day]);
      const win = modal(
        '<h4><span class="awc-swatch"></span>' + (isNew ? 'New ON time' : 'ON time · ' + core.DAY_NAMES[day]) + '</h4>' +
          '<div class="awc-mrow"><label>From</label><input type="time" class="awc-from" step="60" required></div>' +
          '<div class="awc-mrow"><label>To</label><input type="time" class="awc-to" step="60" required><span class="awc-mnote"></span></div>' +
          '<div class="awc-mrow"><label>Days</label><div class="awc-chips">' + dayChips(sel) + '</div></div>' +
          '<div class="awc-mrow"><label></label><div class="awc-quick">' +
          '<a href="#" data-q="0,1,2,3,4">Mon–Fri</a><a href="#" data-q="5,6">Sat–Sun</a><a href="#" data-q="0,1,2,3,4,5,6">every day</a><a href="#" data-q="' + day + '">only ' + core.DAY_SHORT[day] + '</a></div></div>' +
          '<div class="awc-merr"></div>' +
          '<div class="awc-mact">' +
          (isNew ? '' : '<button type="button" class="red-ui-button awc-del"><i class="fa fa-trash"></i> Delete</button>') +
          '<span class="awc-flex"></span>' +
          '<button type="button" class="red-ui-button" data-close>Cancel</button>' +
          '<button type="button" class="red-ui-button primary awc-ok">' + (isNew ? 'Add' : 'Save') + '</button></div>',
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
      from.value = hm(s);
      to.value = e >= DAY ? '00:00' : hm(e);
      const chips = () => win.querySelectorAll('.awc-chip').forEach((c) => c.classList.toggle('selected', sel.has(Number(c.dataset.d))));
      win.querySelectorAll('.awc-chip').forEach((c) =>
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
        if (!Number.isFinite(f) || !Number.isFinite(t)) return { error: 'Enter both times.' };
        if (f === t) return { error: 'Start and end are the same.' };
        return { f, t };
      };
      const updateNote = () => {
        const r = read();
        err.textContent = '';
        if (r.error) note.textContent = '';
        else if (r.t === 0) note.textContent = 'midnight – end of the day · ' + core.duration(DAY - r.f);
        else if (r.t < r.f) note.innerHTML = '<i class="fa fa-moon-o"></i> next day · ' + core.duration(DAY - r.f + r.t);
        else note.textContent = core.duration(r.t - r.f);
      };
      from.addEventListener('input', updateNote);
      to.addEventListener('input', updateNote);
      updateNote();
      function save() {
        const r = read();
        if (r.error) return void (err.textContent = r.error);
        if (!sel.size) return void (err.textContent = 'Pick at least one day.');
        let next = isNew ? days : core.removeRange(days, day, s, e);
        for (const d of sel) {
          if (r.t === 0 || r.t > r.f) next = core.addRange(next, d, r.f, r.t || DAY);
          else {
            next = core.addRange(next, d, r.f, DAY);
            next = core.addRange(next, (d + 1) % 7, 0, r.t);
          }
        }
        closeModal();
        commit(next);
      }
      win.querySelector('.awc-ok').addEventListener('click', save);
      const del = win.querySelector('.awc-del');
      if (del) {
        del.addEventListener('click', () => {
          closeModal();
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
        '<h4><i class="fa fa-share-square-o"></i> Export</h4>' +
          '<div class="awc-switch"><button type="button" class="red-ui-button red-ui-button-small selected" data-f="json">JSON · week + settings</button>' +
          '<button type="button" class="red-ui-button red-ui-button-small" data-f="text">Text · week only</button></div>' +
          '<textarea class="awc-ta" readonly spellcheck="false"></textarea>' +
          '<div class="awc-mhint">Open another week calendar node → <b>Import</b> → paste. The same text works in <code>msg.schedule</code>.</div>' +
          '<div class="awc-mact"><span class="awc-copied"></span><span class="awc-flex"></span>' +
          '<button type="button" class="red-ui-button" data-close>Close</button>' +
          '<button type="button" class="red-ui-button primary awc-copy"><i class="fa fa-clipboard"></i> Copy</button></div>',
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
          win.querySelector('.awc-copied').innerHTML = ok
            ? '<i class="fa fa-check"></i> copied to the clipboard'
            : 'select the text and press Ctrl/⌘+C';
        }),
      );
      fill();
      setTimeout(() => ta.select(), 0);
    }

    function openImport() {
      const others = o.otherNodes ? o.otherNodes() : [];
      const win = modal(
        '<h4><i class="fa fa-clipboard"></i> Import</h4>' +
          '<div class="awc-mrow"><label>Copy from</label><select class="awc-src">' +
          '<option value="">' + (others.length ? '– another week calendar node –' : '– no other week calendar nodes –') + '</option>' +
          others.map((n, i) => '<option value="' + i + '">' + esc(n.label) + '</option>').join('') +
          '</select></div>' +
          '<textarea class="awc-ta" spellcheck="false" placeholder="Paste an export here, or type e.g.&#10;mon-fri 06:30-08:00, 16:00-22:30&#10;sat, sun 08:00-23:00&#10;weekend 22:00-02:00"></textarea>' +
          '<label class="awc-check"><input type="checkbox" class="awc-withset"> also the settings (time zone, randomization, active period, output)</label>' +
          '<div class="awc-mhint awc-parse">&nbsp;</div>' +
          '<div class="awc-mact"><span class="awc-flex"></span>' +
          '<button type="button" class="red-ui-button" data-close>Cancel</button>' +
          '<button type="button" class="red-ui-button primary awc-ok" disabled>Replace the week</button></div>',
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
          const total = core.totalMinutes(result.schedule);
          out.innerHTML = '<span class="awc-ok-text"><i class="fa fa-check"></i> ' + hoursText(total) + ' a week · ' +
            result.schedule.map((d, i) => (d.length ? core.DAY_SHORT[i] : null)).filter(Boolean).join(', ') + '</span>';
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
        closeModal();
        commit(result.schedule);
        if (settings && o.applySettings) o.applySettings(settings);
      });
      parse();
      setTimeout(() => (others.length ? src.focus() : ta.focus()), 0);
    }

    // ------------------------------------------------------------ public

    render();
    // start the view an hour before the earliest switching-on of the week (or at 06:00)
    let first = DAY;
    days.forEach((list, d) => {
      for (const [s] of list) {
        const continued = s === 0 && days[(d + 6) % 7].some((r) => r[1] === DAY);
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
      refresh: render,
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
