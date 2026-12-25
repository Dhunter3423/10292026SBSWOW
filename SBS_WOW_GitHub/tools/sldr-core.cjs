/* Therapy WOW: Service Line Detail Report aggregator.
 *
 * One parser, used in two places so they can never disagree:
 *   1. the dashboard page, inside a Web Worker, when someone drops a report on it
 *   2. tools/condense_sldr.mjs, which builds data/baseline.json from a report
 *
 * Streaming: push() text chunks of any size, end() returns the dataset.
 * Client identifiers are read only to count distinct clients per week (census)
 * and to drop test clients. They are never written to the output.
 *
 * Revenue convention (do not "fix"): revenue is Expected Amount, not Total
 * Billed. Therapy is mostly Medicaid, so gross charges run far above what is
 * actually collectable. Total Billed is kept as "charges" for Realisation.
 */
(function (root) {
  'use strict';

  var STATE_NAMES = { TXTH: 'Texas', COTH: 'Colorado', AZTH: 'Arizona', NVTH: 'Nevada', IDTH: 'Idaho' };
  /* Line of business. 'therapy' (default) keeps clinic and home therapy and counts
     visits (lines). 'sbs' keeps School Based Services only and counts hours, since
     schools buy and are billed by the hour. */
  // Retired SBS service codes folded into their replacements (all retired 5/1/26).
  var SBS_CODE_MERGE = { CMA: 'BI', LBA: 'RBTL', PSY: 'BIL' };
  var SBS_GROUP = { QP: 'Para', BI: 'Behavior', BIL: 'Behavior', RBT: 'Behavior', RBTL: 'Behavior', BCBA: 'Behavior',
    SLP: 'Speech', SLPA: 'Speech', OT: 'OTPT', PT: 'OTPT', RN: 'Nursing', CNA: 'Nursing', SpET: 'EdPsych', SPSY: 'EdPsych', SC: 'EdPsych' };
  function sbsCode(raw) {
    var c = String(raw || '').trim();
    if (!c || c.charAt(0) === '(') return 'No code';
    c = c.split('-')[0].trim();
    return SBS_CODE_MERGE[c] || c;
  }
  function isSchool(team, service) { return team.slice(0, 4) === 'SCSC' || /^[A-Z]{2}SC\b/.test(team) || service === 'School - Staffing' || /^School/i.test(team); }
  // 0-3 come from Billable Status. 4 is assigned here: a line that pays a
  // clinician but is not a visit (meeting, PTO, stipend, supervision, a slot
  // still only scheduled). It carries pay and overtime, never visits or revenue.
  var STATUS = { 'Billed': 0, 'Held': 1, 'Unbilled Segment': 2, 'Missed': 3 };
  var NONVISIT = 4;
  var NEED = ['Client', 'Client MRN', 'Payer', 'Insurance Type', 'Schedule Date', 'Week Ending', 'Clinical Status',
    'Billable Status', 'Missed Reason', 'Employee', 'Client Team', 'Service', 'License', 'Hours',
    'Expected Amount', 'Total Billed', 'Total Paid', 'Overtime Hours', 'Overtime Pay', 'Employee Status', 'Pay Rate Type', 'Service Code'];
  var REQUIRED = ['Week Ending', 'Billable Status', 'Clinical Status', 'Client Team', 'Expected Amount', 'Total Billed', 'Total Paid', 'Service'];

  function money(s) {
    if (!s || s === '--' || s === 'N/A') return 0;
    var neg = s.charCodeAt(0) === 40 || s.charCodeAt(0) === 45; // ( or -
    var v = parseFloat(s.replace(/[$,()\-\s]/g, ''));
    if (!isFinite(v)) return 0;
    return neg ? -v : v;
  }
  function mdyToIso(s) {
    // MM/DD/YYYY -> YYYY-MM-DD
    if (!s || s.length < 8) return '';
    var p = s.split('/');
    if (p.length !== 3) return '';
    var m = p[0].length === 1 ? '0' + p[0] : p[0], d = p[1].length === 1 ? '0' + p[1] : p[1];
    if (p[2] === '0001') return '';
    return p[2] + '-' + m + '-' + d;
  }
  function addDays(iso, n) {
    var t = Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) + n * 864e5;
    return new Date(t).toISOString().slice(0, 10);
  }
  function normDisc(lic) {
    if (!lic || lic === 'N/A') return 'Unassigned';
    if (lic.indexOf(',') >= 0) return 'Multi-license';
    return lic;
  }
  function normSvc(s) {
    if (s === 'ST' || s === 'OT' || s === 'PT') return s;
    return 'Other';
  }

  function Dict() { this.list = []; this.map = new Map(); }
  Dict.prototype.id = function (k) {
    var v = this.map.get(k);
    if (v === undefined) { v = this.list.length; this.list.push(k); this.map.set(k, v); }
    return v;
  };

  function createAggregator(opts) {
    opts = opts || {};
    var LOB = opts.lob === 'sbs' ? 'sbs' : 'therapy', SBS = LOB === 'sbs';
    var header = null, idx = {};
    var rows = 0, kept = 0;
    var dropped = { schools: 0, otherLob: 0, test: 0, scheduled: 0, nonClinical: 0, noWeek: 0, other: 0 };
    var weeks = new Dict(), branches = new Dict(), clins = new Dict(), discs = new Dict(), svcs = new Dict(),
      payers = new Dict(), ins = new Dict(), reasons = new Dict();
    (SBS ? ['Para', 'Behavior', 'Speech', 'OTPT', 'Nursing', 'EdPsych', 'Other'] : ['ST', 'OT', 'PT', 'Other']).forEach(function (s) { svcs.id(s); });
    var facts = new Map();   // key -> [n, hours, expected, billed, paid]
    // Daily grain (dataset v4): by Schedule Date, without clinician, so it stays small.
    var days = new Dict(), emps = new Dict(), dfacts = new Map(), dCensus = new Map(), dClin = new Map();
    var missed = new Map();  // key -> [n, expected]
    var census = new Map();  // 'w|b' -> Set(client)
    var asOf = '', maxSched = '';
    var clinStat = new Map(); // clinician -> { we, status } from the latest week seen

    // CSV state machine across chunks
    var field = '', fields = [], inQ = false, afterQ = false, col = 0, keepCol = null;

    function onHeader(h) {
      header = h.map(function (x) { return x.replace(/^﻿/, '').trim(); });
      header.forEach(function (name, i) { if (idx[name] === undefined) idx[name] = i; });
      var missing = REQUIRED.filter(function (n) { return idx[n] === undefined; });
      if (missing.length) {
        var err = new Error('This does not look like a Service Line Detail Report. Missing columns: ' + missing.join(', '));
        err.code = 'NOT_SLDR';
        throw err;
      }
      keepCol = new Uint8Array(header.length);
      NEED.forEach(function (n) { if (idx[n] !== undefined) keepCol[idx[n]] = 1; });
    }
    function g(f, name) { var i = idx[name]; return i === undefined ? '' : (f[i] || ''); }

    function onRecord(f) {
      if (!header) { onHeader(f); return; }
      if (f.length < 5) return;
      rows++;
      var team = g(f, 'Client Team'), service = g(f, 'Service');
      if (SBS ? !isSchool(team, service) : isSchool(team, service)) { if (SBS) dropped.otherLob++; else dropped.schools++; return; }
      var client = g(f, 'Client');
      if (/\btest\b/i.test(client) || (SBS && /fake school/i.test(client + ' ' + g(f, 'Pay Rate Type')))) { dropped.test++; return; }
      var we = mdyToIso(g(f, 'Week Ending'));
      if (!we) { dropped.noWeek++; return; }
      var st = STATUS[g(f, 'Billable Status')];
      if (st === undefined) { dropped.other++; return; }
      var clinical = g(f, 'Clinical Status');
      // Not visits: a slot still only scheduled (often with no clinician) or a
      // non-clinical line. Counting them overstated recent weeks, where they pile up.
      // Visits with notes in progress (Working, Pending QA, ...) are kept.
      // Kept as status 4 so their pay still counts toward direct labor.
      // SBS bills schools for scheduled and non-clinical time (paraprofessional
      // classroom hours), so there the Billable Status alone decides.
      if (!SBS && st !== 3 && clinical === 'Scheduled Visit') { dropped.scheduled++; st = NONVISIT; }
      else if (!SBS && st !== 3 && clinical === 'Non-Clinical') { dropped.nonClinical++; st = NONVISIT; }
      else if (SBS && st !== 3 && /^training|orientation/i.test(g(f, 'Pay Rate Type'))) { dropped.nonClinical++; st = NONVISIT; }
      kept++;
      var sd = mdyToIso(g(f, 'Schedule Date'));
      if (sd > maxSched) maxSched = sd;
      if ((clinical === 'Completed' || (SBS && st <= 1)) && sd > asOf) asOf = sd;

      var w = weeks.id(we), b = branches.id(team || 'Unknown'),
        c = clins.id(g(f, 'Employee') || 'Unassigned'),
        code = SBS ? sbsCode(g(f, 'Service Code')) : '',
        d = discs.id(SBS ? code : normDisc(g(f, 'License'))), s = svcs.id(SBS ? (SBS_GROUP[code] || 'Other') : normSvc(service)),
        p = payers.id(g(f, 'Payer') || 'N/A'), i = ins.id(g(f, 'Insurance Type') || 'N/A');
      var hrs = parseFloat(g(f, 'Hours')) || 0, ex = money(g(f, 'Expected Amount')),
        bi = money(g(f, 'Total Billed')), pd = money(g(f, 'Total Paid')),
        oh = parseFloat(g(f, 'Overtime Hours')) || 0, op = money(g(f, 'Overtime Pay'));
      // Paid time off already in the report. The dashboard replaces it with the
      // PTO burden rate, so it is tracked separately to avoid counting it twice.
      var pto = /paid time off|sick time off/i.test(g(f, 'Pay Rate Type')) ? pd : 0;
      if (st === NONVISIT) { ex = 0; bi = 0; }
      var es = g(f, 'Employee Status');
      if (es && es !== '--') { var cs = clinStat.get(c); if (!cs || we >= cs.we) clinStat.set(c, { we: we, status: es }); }

      var key = w + ',' + b + ',' + c + ',' + d + ',' + s + ',' + p + ',' + i + ',' + st;
      var a = facts.get(key);
      if (!a) { a = [0, 0, 0, 0, 0, 0, 0, 0]; facts.set(key, a); }
      var unit = SBS ? hrs : 1; // the volume measure: visits (lines) or hours
      a[0] += unit; a[1] += hrs; a[2] += ex; a[3] += bi; a[4] += pd; a[5] += oh; a[6] += op; a[7] += pto;

      var dd = days.id(sd || we), em = emps.id(es && es !== '--' ? es : '');
      var dk = dd + ',' + b + ',' + s + ',' + d + ',' + em + ',' + i + ',' + p + ',' + st;
      var da = dfacts.get(dk);
      if (!da) { da = [0, 0, 0, 0, 0, 0, 0, 0]; dfacts.set(dk, da); }
      da[0] += unit; da[1] += hrs; da[2] += ex; da[3] += bi; da[4] += pd; da[5] += oh; da[6] += op; da[7] += pto;
      if (st !== 3 && st !== NONVISIT) {
        var dck = dd + '|' + b;
        if (clinical === 'Completed' || SBS) { var dcs = dCensus.get(dck); if (!dcs) { dcs = new Set(); dCensus.set(dck, dcs); } dcs.add(client + '\u0001' + g(f, 'Client MRN')); }
        if (g(f, 'Employee') && g(f, 'Employee') !== 'Unassigned') { var dcl = dClin.get(dck); if (!dcl) { dcl = new Set(); dClin.set(dck, dcl); } dcl.add(c); }
      }

      if (st === 3) {
        var r = reasons.id(g(f, 'Missed Reason') || 'Not given');
        var mk = w + ',' + b + ',' + d + ',' + s + ',' + i + ',' + r;
        var m = missed.get(mk);
        if (!m) { m = [0, 0]; missed.set(mk, m); }
        m[0] += unit; m[1] += ex;
      } else if ((clinical === 'Completed' || SBS) && st !== NONVISIT) {
        var ck = w + '|' + b, set = census.get(ck);
        if (!set) { set = new Set(); census.set(ck, set); }
        set.add(client + '\u0001' + g(f, 'Client MRN'));
      }
    }

    function push(text) {
      var n = text.length, i = 0, start = 0;
      // fast loop: fields are sliced only for columns we keep
      while (i < n) {
        var ch = text.charCodeAt(i);
        if (inQ) {
          if (ch === 34) {
            if (i + 1 < n) {
              if (text.charCodeAt(i + 1) === 34) { if (!keepCol || keepCol[col]) field += text.slice(start, i + 1); i += 2; start = i; continue; }
              if (!keepCol || keepCol[col]) field += text.slice(start, i);
              inQ = false; afterQ = true; i++; start = i; continue;
            } else {
              // quote at chunk end: could be an escaped quote, defer
              if (!keepCol || keepCol[col]) field += text.slice(start, i);
              pendingQuote = true; i++; start = i; continue;
            }
          }
          i++; continue;
        }
        if (ch === 44) { // ,
          if (!keepCol || keepCol[col]) field += text.slice(start, i);
          fields.push(field); field = ''; col++; afterQ = false; i++; start = i; continue;
        }
        if (ch === 10 || ch === 13) {
          if (!keepCol || keepCol[col]) field += text.slice(start, i);
          fields.push(field); field = ''; col = 0; afterQ = false;
          if (fields.length > 1 || fields[0] !== '') onRecord(fields);
          fields = [];
          if (ch === 13 && i + 1 < n && text.charCodeAt(i + 1) === 10) i++;
          i++; start = i; continue;
        }
        if (ch === 34 && i === start && field === '' && !afterQ) { inQ = true; i++; start = i; continue; }
        i++;
      }
      if (start < n && (inQ || !keepCol || keepCol[col])) field += text.slice(start, n);
    }
    var pendingQuote = false;
    var rawPush = push;
    push = function (text) {
      if (pendingQuote) {
        pendingQuote = false;
        if (text.charCodeAt(0) === 34) { if (!keepCol || keepCol[col]) field += '"'; text = text.slice(1); }
        else { inQ = false; afterQ = true; }
      }
      rawPush(text);
    };

    function end() {
      if (pendingQuote) { pendingQuote = false; inQ = false; }
      if (field !== '' || fields.length) { fields.push(field); onRecord(fields); fields = []; field = ''; }
      if (!header) { var e = new Error('The file is empty.'); e.code = 'EMPTY'; throw e; }
      // facts to columns
      var F = { w: [], b: [], c: [], d: [], s: [], p: [], i: [], st: [], n: [], h: [], e: [], x: [], l: [], oh: [], op: [], pto: [] };
      facts.forEach(function (a, k) {
        var q = k.split(',');
        F.w.push(+q[0]); F.b.push(+q[1]); F.c.push(+q[2]); F.d.push(+q[3]); F.s.push(+q[4]);
        F.p.push(+q[5]); F.i.push(+q[6]); F.st.push(+q[7]);
        F.n.push(SBS ? r2(a[0]) : a[0]); F.h.push(r2(a[1])); F.e.push(r2(a[2])); F.x.push(r2(a[3])); F.l.push(r2(a[4])); F.oh.push(r2(a[5])); F.op.push(r2(a[6])); F.pto.push(r2(a[7]));
      });
      var M = { w: [], b: [], d: [], s: [], i: [], r: [], n: [], e: [] };
      missed.forEach(function (a, k) {
        var q = k.split(',');
        M.w.push(+q[0]); M.b.push(+q[1]); M.d.push(+q[2]); M.s.push(+q[3]); M.i.push(+q[4]); M.r.push(+q[5]);
        M.n.push(SBS ? r2(a[0]) : a[0]); M.e.push(r2(a[1]));
      });
      // census: counts only. by branch, by state, total (distinct across branches)
      var wb = [], byState = new Map(), byWeek = new Map();
      census.forEach(function (set, k) {
        var q = k.split('|'), w = +q[0], b = +q[1];
        wb.push([w, b, set.size]);
        var stt = stateOf(branches.list[b]);
        var sk = w + '|' + stt, ss = byState.get(sk); if (!ss) { ss = new Set(); byState.set(sk, ss); }
        var ws = byWeek.get(w); if (!ws) { ws = new Set(); byWeek.set(w, ws); }
        set.forEach(function (cl) { ss.add(cl); ws.add(cl); });
      });
      var wsArr = [], wtArr = [];
      byState.forEach(function (set, k) { var q = k.split('|'); wsArr.push([+q[0], q[1], set.size]); });
      byWeek.forEach(function (set, w) { wtArr.push([w, set.size]); });
      census.clear(); byState.clear(); byWeek.clear();
      var D = { d: [], b: [], s: [], k: [], m: [], i: [], p: [], st: [], n: [], h: [], e: [], x: [], l: [], oh: [], op: [], pto: [] };
      dfacts.forEach(function (a, k) {
        var q = k.split(',');
        D.d.push(+q[0]); D.b.push(+q[1]); D.s.push(+q[2]); D.k.push(+q[3]); D.m.push(+q[4]); D.i.push(+q[5]); D.p.push(+q[6]); D.st.push(+q[7]);
        D.n.push(SBS ? r2(a[0]) : a[0]); D.h.push(r2(a[1])); D.e.push(r2(a[2])); D.x.push(r2(a[3])); D.l.push(r2(a[4])); D.oh.push(r2(a[5])); D.op.push(r2(a[6])); D.pto.push(r2(a[7]));
      });
      dfacts.clear();
      // distinct clients and clinicians per day: by branch, by state, total (counts only)
      function dayCounts(map) {
        var out = { wb: [], ws: [], wt: [] }, bySt = new Map(), byDay = new Map();
        map.forEach(function (set, k) {
          var q = k.split('|'), dd = +q[0], b = +q[1];
          out.wb.push([dd, b, set.size]);
          var sk = dd + '|' + stateOf(branches.list[b]), ss = bySt.get(sk); if (!ss) { ss = new Set(); bySt.set(sk, ss); }
          var ws = byDay.get(dd); if (!ws) { ws = new Set(); byDay.set(dd, ws); }
          set.forEach(function (x) { ss.add(x); ws.add(x); });
        });
        bySt.forEach(function (set, k) { var q = k.split('|'); out.ws.push([+q[0], q[1], set.size]); });
        byDay.forEach(function (set, dd) { out.wt.push([dd, set.size]); });
        map.clear(); return out;
      }
      var dcz = dayCounts(dCensus), dcl = dayCounts(dClin);

      return {
        v: 4, kind: LOB === 'sbs' ? 'sbs-sldr' : 'therapy-sldr', lob: LOB,
        source: { file: opts.fileName || '', rows: rows, kept: kept, asOf: asOf, lastScheduled: maxSched, built: new Date().toISOString() },
        dropped: dropped,
        dims: { weeks: weeks.list, branches: branches.list, clins: clins.list, discs: discs.list, svcs: svcs.list,
          payers: payers.list, ins: ins.list, reasons: reasons.list,
          clinStat: clins.list.map(function (_, i) { var cs = clinStat.get(i); return cs ? cs.status : ''; }),
          days: days.list, emps: emps.list },
        f: F, m: M, cz: { wb: wb, ws: wsArr, wt: wtArr },
        dy: D, dcz: dcz, dcl: dcl
      };
    }
    return { push: function (t) { push(t); }, end: end, progress: function () { return rows; } };
  }
  function r2(v) { return Math.round(v * 100) / 100; }
  function stateOf(team) {
    var parts = String(team || '').split(' - '), pre = parts[0].trim();
    if (STATE_NAMES[pre]) return STATE_NAMES[pre];
    if (/^[A-Z]{2}SC$/.test(pre) && parts[1]) return parts.slice(1).join(' - ').trim(); // SBS teams: 'IDSC - Idaho'
    return pre || 'Unknown';
  }

  var api = { createAggregator: createAggregator, stateOf: stateOf, STATE_NAMES: STATE_NAMES, addDays: addDays };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SLDR = api;
})(typeof self !== 'undefined' ? self : this);
