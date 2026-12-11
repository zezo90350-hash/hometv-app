/* HomeTV update 4.0.2 */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var video = $('video'), hls = null;
  var KEY = 'hometv.v1';
  var SECS = { home: 'الرئيسية', tv: 'القنوات', movie: 'الأفلام', series: 'المسلسلات', radio: 'الراديو', search: 'بحث', settings: 'الإعدادات' };
  var COLORS = ['#e5484d', '#3fd0c9', '#f5b942', '#7c8cff', '#ff6fa5', '#6ee7a0', '#2b9ad9', '#d98a2b'];
  var CHUNK = 220;
  var state = load();
  var sec = 'home', lvl = 0, grp = null, query = '', current = null, panelCh = null, viewChans = [], secItems = [], shown = 0, heroC = null, lastFocusEl = null;
  var lastRow = null, zapBuf = '', zapT = null, osdT = null, toastT = null, searchT = null;

  function load() {
    var s = null;
    try { s = JSON.parse(localStorage.getItem(KEY)); } catch (e) {}
    if (!s || !s.lists) s = { lists: [], favs: {}, last: null, recent: [] };
    if (s.pal !== 'A' && s.pal !== 'B') s.pal = 'A';
    s.added = s.added || [];
    // v2: no built-in lists, content comes only from the user's own M3U
    s.lists = s.lists.filter(function (L) { return !(L.builtin || L.id === 'default' || L.type === 'default'); });
    s.recent = s.recent || []; s.favs = s.favs || {};
    return s;
  }
  function save() { try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) { toast('تعذر الحفظ'); } }
  function toast(t) { var el = $('toast'); el.textContent = t; el.classList.remove('hide'); clearTimeout(toastT); toastT = setTimeout(function () { el.classList.add('hide'); }, 3000); }

  // ---------- M3U ----------
  var RE_SERIES = /مسلسل|مسلسلات|حلقة|حلقات|series|season|episode|\bS\d{1,2}\s?E\d{1,3}\b/i;
  var RE_MOVIE = /فيلم|أفلام|افلام|سينما|movie|movies|film|films|cinema|\bvod\b/i;
  var RE_RADIO = /radio|راديو|إذاعة|اذاعة|\bfm\b|quran radio/i;
  function guessKind(attrs, group, url, name) {
    var t = (attrs['tvg-type'] || attrs['radio'] || '').toLowerCase();
    if (t === 'radio' || t === 'true') return 'radio';
    if (t === 'series') return 'series';
    if (t === 'movie' || t === 'movies' || t === 'vod') return 'movie';
    if (RE_SERIES.test(group)) return 'series';
    if (RE_MOVIE.test(group)) return 'movie';
    if (/\.(mp3|aac|ogg|pls|opus)(\?|$)/i.test(url)) return 'radio';
    if (RE_RADIO.test(group + ' ' + name) && !/\btv\b/i.test(group + ' ' + name)) return 'radio';
    if (/\.(mp4|mkv|avi)(\?|$)/i.test(url)) return RE_SERIES.test(name) ? 'series' : 'movie';
    return 'tv';
  }
  function parseM3U(text) {
    var out = [], lines = String(text).replace(/\r/g, '').split('\n'), meta = null;
    for (var i = 0; i < lines.length; i++) {
      var l = lines[i].trim();
      if (!l) continue;
      if (l.indexOf('#EXTINF') === 0) {
        var attrs = {}, re = /([\w-]+)="([^"]*)"/g, m;
        while ((m = re.exec(l))) attrs[m[1].toLowerCase()] = m[2];
        var comma = l.lastIndexOf(',');
        meta = { attrs: attrs, name: (comma >= 0 ? l.slice(comma + 1).trim() : '') || attrs['tvg-name'] || '' };
      } else if (l.charAt(0) === '#') {
        if (l.indexOf('#EXTGRP:') === 0 && meta) meta.group = l.slice(8).trim();
      } else if (/^(https?|rtmp|rtsp):/i.test(l)) {
        var a = meta ? meta.attrs : {}, g = (meta && meta.group) || a['group-title'] || 'عام', n = (meta && meta.name) || l;
        var lgo = a['tvg-logo'] || ''; if (!/^https?:/i.test(lgo)) lgo = '';
        out.push({ name: n, url: l, group: g, kind: guessKind(a, g, l, n), logo: lgo, tid: a['tvg-id'] || '' });
        meta = null;
      }
    }
    return out;
  }

  // ---------- playlists ----------
  // ---------- de-duplication: one entry per channel, best version wins ----------
  function normName(n) {
    return String(n).toLowerCase()
      .replace(/\[[^\]]*\]|\(\s*\d{3,4}p\s*\)/g, ' ')    // [Geo-blocked], [Not 24/7], (1080p); keeps (Germany)
      .replace(/\b(4k|uhd|fhd|hd|sd|hq|lq|1080p?|720p?|576p?|480p?|360p?|240p?|backup|alt)\b/g, ' ')
      .replace(/[^a-z0-9\u0600-\u06ff]+/g, '');
  }
  function dupKey(c) {
    if (c.tid) {
      var p = String(c.tid).toLowerCase().split('@'), feed = p[1] || '';
      // quality/backup feeds are the same channel; regional, language or +1 feeds stay separate
      if (/^(sd|hd|fhd|uhd|4k|internet|backup|alt)$/.test(feed)) feed = '';
      return 'i:' + p[0] + (feed ? '@' + feed : '');
    }
    var k = normName(c.name);
    return k ? 'n:' + k : 'u:' + c.url;
  }
  function quality(c) {
    var t = c.name + ' ' + (c.tid || ''), sc = 0, m;
    if (/\b(4k|uhd|2160p?)\b/i.test(t)) sc = 2160;
    else if ((m = /\b(1080|720|576|480|360|240)p?\b/i.exec(t))) sc = +m[1];
    else if (/\bfhd\b/i.test(t)) sc = 1080;
    else if (/\bhd\b|@hd\b/i.test(t)) sc = 720;
    else if (/\bsd\b|@sd\b/i.test(t)) sc = 480;
    else sc = 500;
    if (/geo-?blocked/i.test(t)) sc -= 5000;
    if (/not 24\/7/i.test(t)) sc -= 1500;
    if (/^https:/i.test(c.url)) sc += 5;
    if (state.favs[c.url]) sc += 100000;
    return sc;
  }
  var dedupeCache = null;
  function allChannels() {
    var sig = state.lists.map(function (L) { return L.channels; }), fsig = Object.keys(state.favs).join('|');
    if (dedupeCache && dedupeCache.fsig === fsig && dedupeCache.sig.length === sig.length && sig.every(function (x, i) { return x === dedupeCache.sig[i]; })) return dedupeCache.out;
    var order = [], best = {}, raw = 0;
    state.lists.forEach(function (L) { (L.channels || []).forEach(function (c) {
      raw++;
      var k = dupKey(c), q = quality(c);
      if (!best[k]) { best[k] = { c: c, q: q, list: L.name }; order.push(k); }
      else if (q > best[k].q) { best[k] = { c: c, q: q, list: L.name }; }
    }); });
    var r = order.map(function (k, i) { var b = best[k]; return { n: i + 1, name: b.c.name, url: b.c.url, group: b.c.group, kind: b.c.kind, logo: b.c.logo || '', list: b.list }; });
    var have = {}; r.forEach(function (x) { have[x.url] = 1; });
    (window.HOMETV_TV || []).forEach(function (x) {
      if (have[x.u]) return; have[x.u] = 1;
      r.push({ n: r.length + 1, name: x.n, url: x.u, group: x.g, kind: 'tv', logo: x.l || '', list: 'القائمة الافتراضية' });
    });
    var RG = { quran: 'القرآن الكريم', news: 'أخبار', fm: 'إذاعات FM' };
    (window.HOMETV_RADIO || []).forEach(function (x) {
      if (have[x.u]) return; have[x.u] = 1;
      r.push({ n: r.length + 1, name: x.n, url: x.u, urls: x.us, group: RG[x.g] || x.g, kind: 'radio', logo: x.l || '', list: 'قائمة الراديو' });
    });
    dedupeCache = { sig: sig, fsig: fsig, out: r, raw: raw };
    return r;
  }
  function dedupeStats() { allChannels(); return { raw: dedupeCache.raw, shown: dedupeCache.out.length }; }
  function hasLists() { return (window.HOMETV_TV || []).length > 0 ||  state.lists.some(function (L) { return (L.channels || []).length; }); }
  function fetchList(L, quiet) {
    if (!L.url) return Promise.resolve();
    return fetch(L.url, { cache: 'no-store' }).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.text(); })
      .then(function (t) {
        var ch = parseM3U(t);
        if (!ch.length) throw new Error('لا توجد قنوات في الرابط');
        var prevCh = L.channels || [], changed = ch.length !== prevCh.length;
        if (prevCh.length) { var seen = {}; prevCh.forEach(function (x) { seen[x.url] = 1; }); var fresh = ch.filter(function (x) { return !seen[x.url]; }).map(function (x) { return x.url; }); if (fresh.length) state.added = fresh.concat(state.added.filter(function (u) { return fresh.indexOf(u) < 0; })).slice(0, 40); }
        L.channels = ch; L.lastUpdate = Date.now(); L.error = ''; save(); render();
        if (!quiet || changed) toast('تم تحديث ' + L.name + ': ' + ch.length);
      }).catch(function (e) { L.error = String(e.message || e); save(); if (!quiet) toast('فشل التحديث: ' + L.error); });
  }
  function refreshDue(force) {
    var now = Date.now(), jobs = [];
    state.lists.forEach(function (L) { if (L.type === 'url' && (force || now - (L.lastUpdate || 0) >= L.interval * 60000)) jobs.push(fetchList(L, !force)); });
    return Promise.all(jobs);
  }
  function addList(L) { L.id = 'l' + Date.now() + Math.floor(Math.random() * 1000); state.lists.push(L); save(); render(); renderLists(); }

  // ---------- views ----------
  var CHP = 48;
  var PREVIEW_DELAY_MS = 225; // Ignore quick remote scrolling but start a settled row sooner.
  var ICONS = {
    movie: '<svg viewBox="0 0 24 24"><rect x="3.5" y="10" width="17" height="10.5" rx="1.4"/><path d="M3.3 10L2.6 6.3l15-3.3 .8 3.7M7.2 5.6l2.2 3.4M12 4.5l2.2 3.4M3.5 12.5h17"/></svg>',
    series: '<svg viewBox="0 0 24 24"><rect x="4" y="3" width="16" height="18" rx="2"/><path d="M4 9h16M4 15h16"/><path d="M7.5 6h.01M7.5 12h.01M7.5 18h.01" stroke-width="2.4"/></svg>',
    tv: '<svg viewBox="0 0 24 24"><path d="M3 4.5v15M21 9.5v5M3 4.5L21 9.5M3 8.2l18 2.6M3 12h18M3 15.8l18-2.6M3 19.5l18-5"/></svg>',
    radio: '<svg viewBox="0 0 24 24"><rect x="3" y="9" width="18" height="11.5" rx="2"/><path d="M7 9l11-5.5"/><circle cx="9" cy="14.8" r="2.4"/><path d="M14.5 13.3h4M14.5 16.3h4"/></svg>',
    search: '<svg viewBox="0 0 24 24"><circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5l5.5 5.5"/></svg>'
  };
  function kindLabel(k) { return { tv: 'تلفاز', movie: 'فيلم', series: 'مسلسل', radio: 'راديو' }[k] || k; }
  function colorOf(c) { var h = 0, x = c.group + c.name; for (var i = 0; i < x.length; i++) h = (h * 31 + x.charCodeAt(i)) >>> 0; return COLORS[h % COLORS.length]; }
  function el(tag, cls, txt) { var e = document.createElement(tag); if (cls) e.className = cls; if (txt !== undefined) e.textContent = txt; return e; }
  function qualityOf(c) { var m = /(\d{3,4})p/i.exec(c.name); return m ? m[1] + 'p' : ''; }
  function initialOf(c) { return (c.name.replace(/^[^\w\u0600-\u06FF]+/, '').charAt(0) || '?').toUpperCase(); }
  function logoInto(box, c) {
    box.textContent = initialOf(c);
    if (c.logo) { var im = new Image(); im.onload = function () { box.textContent = ''; box.appendChild(im); }; im.src = c.logo; }
  }
  function card(c, tag) {
    var b = el('button', 'wc f'); b.type = 'button'; b._c = c;
    var th = el('div', 'th'), lg = el('div', 'ini'); logoInto(lg, c); th.appendChild(lg);
    if (tag) th.appendChild(el('span', 'tg' + (tag === 'جديد' ? ' n' : ''), tag)); else if (c.kind === 'tv') th.appendChild(el('span', 'tg', 'مباشر'));
    if (state.favs[c.url]) th.appendChild(el('span', 'fv', '\u2605'));
    b.appendChild(th); b.appendChild(el('b', '', c.name));
    var q = qualityOf(c); b.appendChild(el('small', '', c.group + (q ? ' \u00b7 ' + q : '')));
    b.onclick = function () { onChannelClick(c); };
    return b;
  }
  function emptyBox(title, text, btn, icon) {
    var d = el('div', 'empty'), ic = el('div', 'ic'); ic.innerHTML = ICONS[icon] || ICONS.tv; d.appendChild(ic);
    d.appendChild(el('h3', '', title)); d.appendChild(el('p', '', text));
    if (btn) { var b = el('button', 'f', btn); b.id = 'empty-add'; b.type = 'button'; b.onclick = openModal; d.appendChild(b); }
    return d;
  }
  function gparts(g) { var a = String(g || '').split(';').map(function (x) { return x.trim(); }).filter(Boolean); return a.length ? a : ['عام']; }
  function crow(c) {
    var b = el('button', 'cr f' + (current && current.url === c.url ? ' playing' : '')); b.type = 'button'; b._c = c;
    b.appendChild(el('span', 'cn', String(c.n)));
    var lg = el('span', 'ct'); logoInto(lg, c); b.appendChild(lg);
    var nm = el('span', 'cm'); nm.appendChild(el('b', '', c.name)); nm.appendChild(el('small', '', gparts(c.group).join(' \u00b7 ') + (qualityOf(c) ? ' \u00b7 ' + qualityOf(c) : '')));
    b.appendChild(nm); b.appendChild(el('span', 'cs', state.favs[c.url] ? '\u2605' : ''));
    b.onclick = function () { onChannelClick(c); };
    b.addEventListener('focus', function () {
      if (c.kind === 'radio' || isFull() || !$('app').classList.contains('list')) return;
      clearTimeout(hoverT);
      hoverT = setTimeout(function () { if (document.activeElement === b && !(current && current.url === c.url)) { c._ui = 0; play(c); } }, PREVIEW_DELAY_MS);
    });
    return b;
  }
  function chsOfKind(k) { return allChannels().filter(function (c) { return c.kind === k; }); }
  function groupsOf(list) {
    var order = [], map = {};
    list.forEach(function (c) { if (!map[c.group]) { map[c.group] = []; order.push(c.group); } map[c.group].push(c); });
    return order.map(function (g) { return { g: g, list: map[g] }; });
  }

  function setHero(c) {
    if (!c) return; heroC = c;
    var h = $('h-logo'); if (!h) return;
    logoInto(h, c);
    $('h-name').textContent = c.name; $('h-group').textContent = c.group;
    var q = qualityOf(c); $('h-q').textContent = q; $('h-q').classList.toggle('hide', !q);
    $('h-live').classList.toggle('hide', c.kind !== 'tv');
    $('h-list').textContent = 'قائمة: ' + c.list;
    $('h-fav').textContent = state.favs[c.url] ? '\u2605 في المفضلة' : 'المفضلة';
  }
  function renderHome() {
    var box = $('v-home'); box.innerHTML = '';
    var chs = allChannels();
    if (!hasLists()) { box.appendChild(emptyBox('لا توجد قنوات بعد', 'التطبيق لا يحمل أي قنوات داخله. أضف قائمة M3U الخاصة بك (برابط يتحدث تلقائياً أو من ملف) وستظهر هنا.', 'إضافة قائمتي (رابط أو ملف M3U)', 'tv')); viewChans = []; return; }
    var by = {}; chs.forEach(function (c) { by[c.url] = c; });
    var rec = state.recent.map(function (u) { return by[u]; }).filter(Boolean).slice(0, 10);
    var fav = chs.filter(function (c) { return state.favs[c.url]; }).slice(0, 10);
    var add = (state.added || []).map(function (u) { return by[u]; }).filter(Boolean).slice(0, 10);
    var first = chs.filter(function (c) { return c.kind === 'tv'; }).slice(0, 10); if (!first.length) first = chs.slice(0, 10);
    var hc = rec[0] || fav[0] || first[0];
    var why = rec[0] ? 'آخر قناة شاهدتها. اضغط OK للمتابعة مباشرة.' : fav[0] ? 'من مفضلتك.' : 'من أول قنوات قوائمك.';
    var hero = el('div', 'hero');
    hero.innerHTML = '<div class="art"><div class="hl" id="h-logo"></div></div><div class="txt"><div class="chips"><span class="l" id="h-live">مباشر</span><span id="h-group"></span><span id="h-q"></span><span id="h-list"></span></div><h1 id="h-name" dir="ltr"></h1><p></p><div class="btns"><button class="btn p f" id="h-play" type="button">تشغيل</button><button class="btn f" id="h-fav" type="button">المفضلة</button><button class="btn f" id="h-det" type="button">تفاصيل</button></div></div>';
    hero.querySelector('p').textContent = why;
    box.appendChild(hero);
    var rows = [];
    if (rec.length) rows.push(['تابع المشاهدة', rec]);
    if (fav.length) rows.push(['المفضلة', fav]);
    if (!rec.length && !fav.length) rows.push(['القنوات', first]);
    if (add.length) rows.push(['أُضيفت حديثاً', add, 'جديد']);
    rows.forEach(function (r) {
      box.appendChild(el('h2', 'rt', r[0]));
      var row = el('div', 'hrow'); r[1].forEach(function (c) { row.appendChild(card(c, r[2])); }); box.appendChild(row);
    });
    viewChans = rec.concat(fav).length ? rec.concat(fav) : first;
    setHero(hc);
    $('h-play').onclick = function () { if (heroC) onChannelClick(heroC); };
    $('h-fav').onclick = function () { if (heroC) toggleFavFor(heroC, 'h-fav'); };
    $('h-det').onclick = function () { if (heroC) toast('الباقة: ' + heroC.group + ' \u2022 رقم ' + heroC.n + ' \u2022 ' + kindLabel(heroC.kind) + ' \u2022 ' + heroC.list); };
  }
  function bcHtml() {
    var h = '<span dir="ltr">Tv. AL Omda</span>';
    if (sec === 'search') h += '<i>\u2039</i><b>بحث</b>';
    else { h += '<i>\u2039</i><b>' + SECS[sec] + '</b>'; if (lvl === 1 && grp) h += '<i>\u2039</i><b></b>'; }
    return h;
  }
  function renderSec() {
    var body = $('sbody'); body.innerHTML = ''; body.scrollTop = 0; shown = 0; secItems = [];
    $('bc').innerHTML = bcHtml();
    if (lvl === 1 && grp) { var bs = $('bc').querySelectorAll('b'); bs[bs.length - 1].textContent = grp; }
    $('sbar').classList.toggle('hide', sec !== 'search');
    viewChans = [];
    if (!hasLists() && sec !== 'radio') { body.appendChild(emptyBox('لا توجد قنوات بعد', 'التطبيق لا يحمل أي قنوات داخله. أضف قائمة M3U الخاصة بك (برابط يتحدث تلقائياً أو من ملف) وستظهر الباقات هنا حسب group-title.', 'إضافة قائمتي (رابط أو ملف M3U)', 'tv')); return; }
    if (sec === 'search') {
      var q = query.trim().toLowerCase();
      var pick = q ? allChannels().filter(function (c) { return c.name.toLowerCase().indexOf(q) >= 0 || c.group.toLowerCase().indexOf(q) >= 0; }) : [];
      if (!pick.length) { body.appendChild(emptyBox(q ? 'لا توجد نتائج' : 'ابحث', q ? 'جرب كلمة أخرى.' : 'اكتب جزءاً من اسم القناة أو الباقة.', '', 'search')); return; }
      secItems = pick.map(function (c) { return { c: c }; });
    } else {
      var list = chsOfKind(sec);
      if (sec === 'radio') list = list.filter(function (c) { return c.list === 'قائمة الراديو'; }).concat(list.filter(function (c) { return c.list !== 'قائمة الراديو'; }));
      if (!list.length) {
        var T = { tv: ['لا توجد قنوات تلفاز في قوائمك', 'أضف قائمة M3U فيها قنوات تلفاز من الإعدادات وستظهر هنا مرتبة حسب الباقة.'], movie: ['لا توجد أفلام في قوائمك', 'هذا القسم يمتلئ من قوائم M3U التي تحتوي أفلاماً. أضف قائمة أفلام من الإعدادات وستظهر هنا بأسمائها.'], series: ['لا توجد مسلسلات في قوائمك', 'هذا القسم يمتلئ من قوائم M3U التي تحتوي مسلسلات. أضف قائمة من الإعدادات وستظهر هنا مرتبة حسب الباقة.'], radio: ['لا توجد محطات راديو في قوائمك', 'أضف قائمة M3U فيها محطات راديو (روابط mp3 أو aac أو باقة اسمها راديو) وستظهر هنا.'] }[sec];
        body.appendChild(emptyBox(T[0], T[1], 'فتح الإعدادات', sec)); return;
      }
      {
        var gl = list;
        if (grp === '\u2605') gl = list.filter(function (c) { return state.favs[c.url]; });
        else if (grp) gl = list.filter(function (c) { return gparts(c.group).indexOf(grp) >= 0; });
        secItems = gl.map(function (c) { return { c: c, row: 1 }; });
        var cnt = {}, ord = [];
        list.forEach(function (c) { gparts(c.group).forEach(function (g) { if (!cnt[g]) { cnt[g] = 0; ord.push(g); } cnt[g]++; }); });
        var PRI = ['قرآن كريم', 'أفلام', 'أطفال', 'مسلسلات', 'مجموعة MBC', 'أخبار', 'رياضة', 'أغاني وموسيقى', 'قنوات دينية', 'منوعات وعامة'];
        ord.sort(function (a, b) { var x = PRI.indexOf(a), y = PRI.indexOf(b); if (x < 0) x = 99; if (y < 0) y = 99; return x - y; });
        var chips = el('div', 'chipbar'); chips.id = 'chipbar';
        [['\u2605', 'المفضلة'], [null, 'الكل']].concat(ord.map(function (g) { return [g, g]; })).forEach(function (x) {
          var ch = el('button', 'gch f' + ((grp || null) === x[0] ? ' on' : ''), x[1]); ch.type = 'button';
          ch.onclick = function () { grp = x[0]; renderSec(); var t = document.querySelector('#chipbar .gch.on'); if (t) t.focus(); };
          chips.appendChild(ch);
        });
        body.appendChild(chips);
      }
    }
    if (sec === 'search') secItems = secItems.map(function (x) { return { c: x.c, row: 1 }; });
    viewChans = secItems.filter(function (x) { return x.c; }).map(function (x) { return x.c; });
    if (!secItems.length) { body.appendChild(el('div', 'tt', grp === '\u2605' ? 'لا توجد قنوات في المفضلة بعد' : 'لا توجد قنوات')); return; }
    var host = el('div', 'grid'); host.id = 'sgrid'; body.appendChild(host);
    host.className = 'lst';
    appendMore(CHP);
  }
  function appendMore(upto) {
    var host = $('sgrid'); if (!host) return;
    var old = host.querySelector('.more'); if (old) old.remove();
    for (; shown < secItems.length && shown < upto; shown++) {
      var it = secItems[shown];
      if (it.g !== undefined) {
        var g = el('button', 'gc f'); g.type = 'button'; g.style.setProperty('--c', colorOf({ group: it.g, name: '' }));
        g.appendChild(el('b', '', it.g)); g.appendChild(el('small', '', it.n + ' قناة'));
        (function (name) { g.onclick = function () { grp = name; lvl = 1; renderSec(); focusContent(); }; })(it.g);
        host.appendChild(g);
      } else if (it.row) { host.appendChild(crow(it.c));
      } else if (it.r) {
        var r = el('button', 'rr f' + (current && current.url === it.c.url ? ' playing' : '')); r.type = 'button';
        r.innerHTML = '<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>';
        r.appendChild(el('span', '', it.c.name)); r.appendChild(el('small', '', it.c.group));
        (function (cc) { r.onclick = function () { onChannelClick(cc); }; })(it.c);
        r._c = it.c; host.appendChild(r);
      } else host.appendChild(card(it.c));
    }
    if (shown < secItems.length) host.appendChild(el('div', 'more', 'تابع التنقل لعرض المزيد (' + (secItems.length - shown) + ')'));
  }
  function render() {
    var home = sec === 'home';
    $('app').classList.toggle('list', !home);
    $('v-home').classList.toggle('hide', !home); $('v-sec').classList.toggle('hide', home);
    Array.prototype.forEach.call(document.querySelectorAll('.m'), function (m) { m.classList.toggle('on', m.dataset.sec === sec); });
    if (home) renderHome(); else renderSec();
  }
  function renderLists() {
    var box = $('lists'); box.innerHTML = '';
    try { var ds = dedupeStats(); $('dedupe').textContent = ds.raw ? 'بعد حذف التكرار يظهر ' + ds.shown + ' قناة من ' + ds.raw + ' (تُعرض أفضل نسخة من كل قناة)' : ''; } catch (e) {}
    Array.prototype.forEach.call(document.querySelectorAll('.pal'), function (p) { p.classList.toggle('sel', p.dataset.p === state.pal); });
    if (!state.lists.length) { var e = document.createElement('div'); e.className = 'li'; e.textContent = 'لا توجد قوائم بعد.'; box.appendChild(e); return; }
    state.lists.forEach(function (L) {
      var d = document.createElement('div'); d.className = 'li';
      var info = document.createElement('span');
      info.textContent = L.name + ' (' + (L.channels || []).length + ')';
      var sm = document.createElement('small');
      sm.textContent = L.type === 'url' ? (L.url + (L.error ? '  ' + L.error : '') + '  | كل ' + L.interval + ' د') : 'من ملف أو نص';
      info.appendChild(sm); d.appendChild(info);
      var x = document.createElement('button'); x.className = 'f'; x.textContent = 'حذف';
      x.onclick = function () { state.lists = state.lists.filter(function (z) { return z !== L; }); save(); render(); renderLists(); focusFirstIn($('modal')); };
      d.appendChild(x); box.appendChild(d);
    });
  }
  function applyPal() { document.documentElement.setAttribute('data-pal', state.pal || 'A'); }

  // ---------- panel ----------
  function setPanel(c) {
    panelCh = c;
    $('i-name').textContent = c ? c.name : '-';
    $('i-group').textContent = c ? 'الباقة: ' + c.group : '';
    $('i-meta').textContent = c ? 'رقم ' + c.n + ' • ' + kindLabel(c.kind) : '';
    $('b-fav').textContent = c && state.favs[c.url] ? '★ في المفضلة' : 'المفضلة';
  }

  // ---------- player ----------
  function showMsg(t) { var m = $('msg'); if (t) { m.textContent = t; m.classList.remove('hide'); } else m.classList.add('hide'); }
  var hoverT;
  function stopAll() {
    if (hls) { hls.destroy(); hls = null; }
    video.pause(); video.removeAttribute('src'); video.load();
  }
  function play(c) {
    current = c; state.last = c.url;
    state.recent = [c.url].concat(state.recent.filter(function (u) { return u !== c.url; })).slice(0, 10); save();
    stopAll(); showMsg('جاري الاتصال بالبث...'); $('idle').classList.add('hide');
    $('radio').classList.toggle('hide', c.kind !== 'radio');
    $('radio-name').textContent = c.name;
    setPanel(c);
    var cu = (c.urls && c.urls[c._ui || 0]) || c.url;
    var isHls = /\.m3u8(\?|$)/i.test(cu);
    if (isHls && window.Hls && Hls.isSupported()) {
      hls = new Hls({ lowLatencyMode: false, maxBufferLength: 15, maxMaxBufferLength: 20, maxBufferSize: 20 * 1000 * 1000, backBufferLength: 5, capLevelToPlayerSize: true, startLevel: -1 });
      var tries = 0;
      hls.on(Hls.Events.ERROR, function (e, d) {
        if (!d.fatal) return;
        if (d.type === Hls.ErrorTypes.NETWORK_ERROR && tries++ < 2) { hls.startLoad(); }
        else if (d.type === Hls.ErrorTypes.MEDIA_ERROR && tries++ < 2) { hls.recoverMediaError(); }
        else if (!nextUrl(c)) showMsg('تعذر تشغيل البث (الرابط متوقف أو غير مدعوم)');
      });
      hls.loadSource(cu); hls.attachMedia(video);
    } else { video.src = cu; }
    var p = video.play(); if (p && p.catch) p.catch(function () {});
    Array.prototype.forEach.call(document.querySelectorAll('.rr'), function (r) { r.classList.toggle('playing', !!(r._c && r._c.url === c.url)); });
    showOSD(c);
  }
  video.addEventListener('playing', function () { showMsg(''); });
  function nextUrl(c) { if (c && c.urls && (c._ui || 0) + 1 < c.urls.length) { c._ui = (c._ui || 0) + 1; play(c); return true; } if (c) c._ui = 0; return false; }
  video.addEventListener('error', function () { if (!hls && current && !nextUrl(current)) showMsg('تعذر تشغيل البث'); });
  video.addEventListener('waiting', function () { if (current) showMsg('جاري التحميل...'); });
  video.addEventListener('canplay', function () { showMsg(''); });
  function showOSD(c) {
    if (!isFull()) return;
    $('osd-num').textContent = '#' + c.n; $('osd-name').textContent = c.name;
    $('osd').classList.remove('hide'); clearTimeout(osdT); osdT = setTimeout(function () { $('osd').classList.add('hide'); }, 3500);
  }
  function isFull() { return $('app').classList.contains('full'); }
  function setFull(on) {
    if (on && !isFull()) lastFocusEl = document.activeElement;
    $('app').classList.toggle('full', on);
    if (on) { $('stage').focus(); return; }
    clearTimeout(osdT); $('osd').classList.add('hide');
    if (sec === 'home') {
      var u = current && current.url; render();
      var cs = document.querySelectorAll('#v-home .wc'), t = null; Array.prototype.forEach.call(cs, function (c) { if (!t && c._c && c._c.url === u) t = c; });
      (t || cs[0] || document.querySelector('.m.on')).focus();
    } else { if (lastFocusEl && document.body.contains(lastFocusEl)) lastFocusEl.focus(); else focusMenuOn(); }
  }
  function onChannelClick(c) {
    if (current && current.url === c.url && isFull()) return;
    clearTimeout(hoverT);
    if (sec === 'radio' && $('app').classList.contains('list')) { c._ui = 0; play(c); return; }
    setFull(true);
    if (current && current.url === c.url && (hls || video.getAttribute('src'))) { showOSD(c); return; }
    c._ui = 0;
    play(c);
  }
  function step(d) {
    var list = viewChans.length > 1 ? viewChans : allChannels().filter(function (c) { return !current || c.kind === current.kind; });
    if (!list.length) return;
    var i = -1; list.forEach(function (c, k) { if (current && c.url === current.url) i = k; });
    i = i < 0 ? 0 : (i + d + list.length) % list.length; play(list[i]);
  }
  function toggleFavFor(c, refocus) {
    if (state.favs[c.url]) delete state.favs[c.url]; else state.favs[c.url] = 1;
    save(); setPanel(c);
    if (isFull()) { toast(state.favs[c.url] ? '\u2605 أُضيفت للمفضلة' : 'أُزيلت من المفضلة'); return; }
    var id = refocus || (document.activeElement && document.activeElement.id);
    if (sec === 'home') { render(); if (id && $(id)) $(id).focus(); }
    else Array.prototype.forEach.call(document.querySelectorAll('#sgrid .cr'), function (r) { var q = r.querySelector('.cs'); if (q && r._c) q.textContent = state.favs[r._c.url] ? '\u2605' : ''; });
  }
  // ---------- sections / focus / remote ----------
  function focusContent() {
    var f = null;
    if (sec === 'search') f = $('search');
    else {
      var sels = sec === 'home' ? ['#v-home .wc', '#empty-add', '#v-home .btn'] : ['#v-sec .cr', '#v-sec .wc', '#v-sec .gc', '#v-sec .rr', '#empty-add', '#bk'];
      for (var i = 0; i < sels.length && !f; i++) f = document.querySelector(sels[i]);
    }
    if (f) f.focus();
  }
  function setSec(s) {
    if (s === 'settings') { openModal(); return; }
    if (s !== sec && !isFull() && current && (s === 'home' || (s === 'radio') !== (sec === 'radio'))) { stopAll(); showMsg(''); $('idle').classList.remove('hide'); $('radio').classList.add('hide'); }
    $('ptitle').textContent = SECS[s] || '';
    sec = s; lvl = 0; grp = null;
    if (s !== 'search') { query = ''; $('search').value = ''; }
    render(); focusContent();
  }
  function focusables() {
    var root = !$('modal').classList.contains('hide') ? $('modal') : !$('dlg').classList.contains('hide') ? $('dlg') : document;
    return Array.prototype.filter.call(root.querySelectorAll('.f'), function (e) { var r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && !e.disabled; });
  }
  function focusFirstIn(root) { var e = root.querySelector('.f'); if (e) e.focus(); }
  function move(dir) {
    var cur = document.activeElement, list = focusables();
    if (cur && cur.classList && cur.classList.contains('cr')) { lastRow = cur; if (dir === 'right' && $('app').classList.contains('list')) { $('b-full').focus(); return; } }
    if (cur && (cur.id === 'b-full' || cur.id === 'b-fav' || cur.id === 'stage') && dir === 'left' && lastRow && document.body.contains(lastRow)) { lastRow.focus(); return; }
    if (cur && cur.id === 'b-full' && dir === 'right') return;
    if (!cur || list.indexOf(cur) < 0) { if (list[0]) list[0].focus(); return; }
    if (dir === 'down' && cur.parentNode && cur.parentNode.id === 'sgrid' && shown < secItems.length) {
      var sib = cur.parentNode.children, idx = Array.prototype.indexOf.call(sib, cur);
      if (idx >= sib.length - 8) { appendMore(shown + CHP); list = focusables(); }
    }
    var a = cur.getBoundingClientRect(), ax = a.left + a.width / 2, ay = a.top + a.height / 2, best = null, bs = 1e9;
    list.forEach(function (e) {
      if (e === cur) return;
      var r = e.getBoundingClientRect(), dx = r.left + r.width / 2 - ax, dy = r.top + r.height / 2 - ay, ok, s;
      if (dir === 'up') { ok = dy < -2; s = Math.abs(dy) + Math.abs(dx) * 2.5; }
      if (dir === 'down') { ok = dy > 2; s = Math.abs(dy) + Math.abs(dx) * 2.5; }
      if (dir === 'left') { ok = dx < -2; s = Math.abs(dx) + Math.abs(dy) * 2.5; }
      if (dir === 'right') { ok = dx > 2; s = Math.abs(dx) + Math.abs(dy) * 2.5; }
      if (ok && s < bs) { bs = s; best = e; }
    });
    if (best) { best.focus(); if (best.scrollIntoView) best.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }
  }
  function zap(d) {
    zapBuf += d; var z = $('zap'); z.textContent = zapBuf; z.classList.remove('hide');
    clearTimeout(zapT); zapT = setTimeout(function () {
      var n = parseInt(zapBuf, 10); zapBuf = ''; z.classList.add('hide');
      var c = allChannels().filter(function (x) { return x.n === n; })[0];
      if (c) play(c); else toast('لا توجد قناة برقم ' + n);
    }, 1500);
  }
  function inMenu() { var a = document.activeElement; return !!(a && a.classList && a.classList.contains('m')); }
  function focusMenuOn() { var m = document.querySelector('.m.on') || document.querySelector('.m'); if (m) m.focus(); }
  function askExit() { $('dlg').classList.remove('hide'); $('d-stay').focus(); }
  function exitApp() {
    try { if (window.tizen && tizen.application) { tizen.application.getCurrentApplication().exit(); return; } } catch (x) {}
    try { if (window.HomeTVNative && HomeTVNative.exit) { HomeTVNative.exit(); return; } } catch (x) {}
    try { window.close(); } catch (x) {}
  }
  // one step back: group list <- group, side bar <- section, exit question <- side bar
  function stepUp() {
    if (sec !== 'home' && lvl === 1) { var g = grp; lvl = 0; grp = null; render(); var cards = document.querySelectorAll('#v-sec .gc'), t = null; Array.prototype.forEach.call(cards, function (c) { if (c.firstChild && c.firstChild.textContent === g) t = c; }); (t || cards[0] || $('bk')).focus(); return; }
    if (sec !== 'home' && !inMenu()) { focusMenuOn(); return; }
    askExit();
  }
  function goBack() {
    if (!$('modal').classList.contains('hide')) { closeModal(); return true; }
    if (!$('dlg').classList.contains('hide')) { $('dlg').classList.add('hide'); focusMenuOn(); return true; }
    if (isFull()) { setFull(false); return true; }
    if (sec === 'search' && query) { query = ''; $('search').value = ''; renderSec(); $('search').focus(); return true; }
    stepUp(); return true;
  }
  window.__back = goBack;
  function closeModal() { $('modal').classList.add('hide'); $('lists').innerHTML = ''; render(); (lastFocusEl && document.body.contains(lastFocusEl) ? lastFocusEl : document.querySelector('.m.on')).focus(); }
  function openModal() { lastFocusEl = document.activeElement; renderLists(); try { $('devinfo').innerHTML = window.HOMETV_DEVICE.describe().map(function (x) { return '<div>' + x.replace(/&/g, '&amp;').replace(/</g, '&lt;') + '</div>'; }).join(''); } catch (e) {} $('modal').classList.remove('hide'); focusFirstIn($('modal')); }

  document.addEventListener('focusin', function (e) {
    var t = e.target;
    if (t.classList && t.classList.contains('wc') && t._c) { if (sec === 'home') setHero(t._c); setPanel(t._c); }
    else if (t._c) setPanel(t._c);
  });
  document.addEventListener('keydown', function (e) {
    var k = e.keyCode, t = e.target, enter = k === 13 || e.key === 'Enter', typing = (t.tagName === 'INPUT' && t.type === 'text') || t.tagName === 'TEXTAREA';
    if (!$('splash').classList.contains('gone')) { e.preventDefault(); return; }
    if (k >= 48 && k <= 57 && !typing) { zap(String(k - 48)); e.preventDefault(); return; }
    if (k === 10009 || k === 27 || (k === 8 && !typing)) { e.preventDefault(); goBack(); return; }
    if (k === 427) { step(1); return; } if (k === 428) { step(-1); return; }
    if (k === 415) { video.play(); return; } if (k === 19) { video.pause(); return; }
    if (k === 413) { stopAll(); return; }
    if (isFull() && $('modal').classList.contains('hide')) {
      if (k === 38) { step(-1); e.preventDefault(); }
      else if (k === 40) { step(1); e.preventDefault(); }
      else if (k === 37 || k === 39) { if (current) toggleFavFor(current); e.preventDefault(); }
      else if (enter) { if (current && !e.repeat) showOSD(current); e.preventDefault(); }
      return;
    }
    // Samsung Smart Remote OK is Enter; do not depend on a synthesized button click.
    var f = document.activeElement;
    if (enter && !typing && $('modal').classList.contains('hide') && $('dlg').classList.contains('hide') &&
        f && (f.id === 'h-play' || f.id === 'b-full' || f.classList.contains('cr') || f.classList.contains('wc'))) {
      e.preventDefault();
      if (!e.repeat) f.click();
      return;
    }
    var dir = { 37: 'left', 38: 'up', 39: 'right', 40: 'down' }[k];
    if (dir) { if (typing && (dir === 'left' || dir === 'right')) return; e.preventDefault(); move(dir); }
  });

  // ---------- wiring ----------
  Array.prototype.forEach.call(document.querySelectorAll('.m'), function (b) { b.onclick = function () { setSec(b.dataset.sec); }; });
  $('search').oninput = function () { query = this.value; clearTimeout(searchT); searchT = setTimeout(function () { renderSec(); }, 250); };
  $('b-refresh').onclick = function () { refreshDue(true).then(function () { renderLists(); toast('تم التحديث'); }); };
  $('close').onclick = closeModal;
  $('stage').onclick = function () { if (isFull()) setFull(false); };
  $('bk').onclick = function () { stepUp(); };
  $('b-full').onclick = function () { if (current) setFull(true); else toast('اختر قناة أولاً'); };
  $('b-fav').onclick = function () { var c = panelCh || current; if (c) toggleFavFor(c); else toast('اختر قناة أولاً'); };
  $('d-stay').onclick = function () { $('dlg').classList.add('hide'); focusMenuOn(); };
  $('d-exit').onclick = exitApp;
  Array.prototype.forEach.call(document.querySelectorAll('.pal'), function (p) { p.onclick = function () { state.pal = p.dataset.p; save(); applyPal(); renderLists(); }; });
  $('add-url').onclick = function () {
    var u = $('in-url').value.trim(), n = $('in-name').value.trim() || 'قائمتي';
    if (!/^https?:\/\//i.test(u)) { toast('اكتب رابطاً صحيحاً يبدأ بـ http'); return; }
    var L = { name: n, type: 'url', url: u, interval: parseInt($('in-int').value, 10) || 60, lastUpdate: 0, channels: [] };
    L.id = 'l' + Date.now(); state.lists.push(L); save(); renderLists();
    fetchList(L, false).then(function () { renderLists(); $('in-url').value = ''; $('in-name').value = ''; });
  };
  $('in-file').onchange = function () {
    var f = this.files[0]; if (!f) return;
    var r = new FileReader();
    r.onload = function () {
      var ch = parseM3U(r.result);
      if (!ch.length) { toast('الملف لا يحتوي قنوات'); return; }
      addList({ name: f.name.replace(/\.[^.]+$/, ''), type: 'file', channels: ch, interval: 0, lastUpdate: Date.now() });
      toast('تمت إضافة ' + ch.length);
    };
    r.readAsText(f);
  };
  $('add-text').onclick = function () {
    var ta = $('in-text');
    if (ta.classList.contains('hide')) { ta.classList.remove('hide'); ta.focus(); return; }
    var ch = parseM3U(ta.value);
    if (!ch.length) { toast('النص لا يحتوي قنوات'); return; }
    addList({ name: 'قائمة ملصوقة', type: 'file', channels: ch, interval: 0, lastUpdate: Date.now() });
    ta.value = ''; ta.classList.add('hide'); toast('تمت الإضافة');
  };
  setInterval(function () { refreshDue(false); }, 60000);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) refreshDue(false); });
  try { if (window.tizen && tizen.tvinputdevice) ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', 'ChannelUp', 'ChannelDown', 'MediaPlay', 'MediaPause', 'MediaStop'].forEach(function (k) { try { tizen.tvinputdevice.registerKey(k); } catch (e) {} }); } catch (e) {}

  applyPal(); render(); refreshDue(false);
  window.__tv = { dedupe: dedupeStats, state: function () { return state; }, play: play, all: allChannels, view: function () { return secItems; }, sec: function () { return sec; }, setSec: setSec, parseM3U: parseM3U, lvl: function () { return lvl; } };
  var splashMs = window.__splashMs || 3000;
  var sv = $('sv'); try { var pp = sv.play(); if (pp && pp.catch) pp.catch(function () {}); } catch (e) {}
  setTimeout(function () { $('splash').classList.add('gone'); try { sv.pause(); } catch (e) {} var f = document.querySelector('#v-home .wc') || document.getElementById('empty-add') || document.querySelector('.m.on'); if (f) f.focus(); }, splashMs);
  window.__toast = toast; window.__booted = 1;
})();
