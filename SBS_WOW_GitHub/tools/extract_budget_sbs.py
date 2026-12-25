#!/usr/bin/env python3
"""Builds data/budget.json for the Schools+ (SBS) dashboard.

  python3 tools/extract_budget_sbs.py  2026_Budget_SBS_v4_1.xlsb \
      2027_SBS_Internal_Budget_vFinal_Operator_Copy.xlsx  SBS_PnL_Oct-26.xlsx

The SBS budgets are set for all of SBS, not by state, so the dashboard holds one
budget line ("SBS|All SBS") and compares it only when no location filter is on.

  FY2026  2026_Budget_SBS_v4_1.xlsb, IncomeStatement tab, monthly columns:
          hours, Total Revenue, Gross Profit (Legacy + New business).
  FY2027  final operator budget, "SBS P&L" tab, 2027 Budget columns: hours,
          revenue, cost of sales and gross profit for SBS Therapist and SBS
          Support Staff, plus SG&A (Total - Expense), 4-Wall EBITDA, clinicians.
  Actuals SBS_PnL_Oct-26.xlsx (NetSuite income statement by department):
          monthly revenue and cost of sales by category, gross profit, SG&A,
          net ordinary income (4-Wall EBITDA) and EBITDA, for closed months.

Needs openpyxl and pyxlsb (pip install openpyxl pyxlsb).
"""
import json, sys, os, datetime
import openpyxl
from pyxlsb import open_workbook

OFFICE = 'SBS|All SBS'
# Finance categories. The P&L's SBS Therapist line ties to these codes in the SLDR
# (Jan-Oct 2026: $1,160,240 vs $1,161,556 net revenue); everything else is Support.
THERAPIST_CODES = ['SLP', 'OT', 'PT']


def clean(name):
    # uploads can carry an 8-character id prefix ("01dad677-"); keep the real name
    import re
    return re.sub(r'^[0-9a-f]{8}-', '', os.path.basename(name))


def r2(v):
    return round(float(v or 0), 2)


def ym_of(d):
    return d.strftime('%Y-%m')


def read_2026(path):
    with open_workbook(path) as wb:
        with wb.get_sheet('IncomeStatement') as ws:
            rows = [[c.v for c in r] for r in ws.rows()]
    # the header row of date serials: 52 week-ending columns, then 12 month-end columns
    hdr = next(r for r in rows if sum(1 for v in r[1:] if isinstance(v, float) and v > 40000) > 50)
    month_cols = []
    for j, v in enumerate(hdr):
        if j == 0 or not isinstance(v, float) or v < 40000:
            continue
        d = datetime.date(1899, 12, 30) + datetime.timedelta(days=int(v))
        nxt = d + datetime.timedelta(days=1)
        if nxt.day == 1 and d.year == 2026:
            month_cols.append((j, d.strftime('%Y-%m')))
    # weekly week-ends can also be month ends; the monthly block is the last 12
    month_cols = month_cols[-12:]
    assert [m for _, m in month_cols] == ['2026-%02d' % i for i in range(1, 13)], month_cols

    def first_row(label, start=0):
        for i in range(start, len(rows)):
            if rows[i][0] == label:
                return i
        raise KeyError(label)
    i_rev = first_row('Total Revenue')
    i_gp = first_row('Gross Profit')
    i_lh = first_row('Legacy Business Hours')
    i_nh = first_row('New Business Hours')
    out = {}
    for j, m in month_cols:
        hours = (rows[i_lh][j] or 0) + (rows[i_nh][j] or 0)
        out[m] = [r2(hours), r2(rows[i_rev][j]), r2(rows[i_gp][j])]
    return out


def read_2027(path):
    wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
    ws = wb['SBS P&L']
    rows = [list(r) for r in ws.iter_rows(values_only=True)]
    hdr = rows[8]
    cols = [(j, ym_of(v)) for j, v in enumerate(hdr) if isinstance(v, datetime.datetime) and v.year == 2027]
    assert len(cols) == 12, cols

    def row(label, nth=1):
        hits = [r for r in rows if len(r) > 3 and isinstance(r[3], str) and r[3].strip() == label]
        if len(hits) < nth:
            raise KeyError(label)
        return hits[nth - 1]
    rev_t, rev_s, rev = row('Total - SBS Therapist', 1), row('Total - SBS Support Staff', 1), row('Total - School Based Services', 1)
    cos_t, cos_s = row('Total - SBS Therapist', 2), row('Total - SBS Support Staff', 2)
    gp, gp_t, gp_s = row('Gross Profit'), row('Gross Profit - SBS Therapist'), row('Gross Profit - SBS Support Staff')
    sga, ebitda = row('Total - Expense'), row('4 Wall EBITDA')
    h_t, h_s, h = row('Hours - SBS Therapist'), row('Hours - SBS Support Staff'), row('Hours - Total')
    hpw_t, hpw_s = row('Hours per Week - SBS Therapist'), row('Hours per Week - SBS Support Staff')
    cl_t = next(r for r in rows if isinstance(r[3], str) and r[3].startswith('Clinicians - SBS Therapist'))
    cl_s = next(r for r in rows if isinstance(r[3], str) and r[3].startswith('Clinicians - SBS Support Staff'))
    years = {}
    cats = {'Therapist': {'months': {}}, 'Support': {'months': {}}}
    totals = {'months': {}}
    for j, m in cols:
        years[m] = [r2(h[j]), r2(rev[j]), r2(gp[j])]
        for key, rv, cs, g, hh, hpw, cl in (('Therapist', rev_t, cos_t, gp_t, h_t, hpw_t, cl_t), ('Support', rev_s, cos_s, gp_s, h_s, hpw_s, cl_s)):
            cats[key]['months'][m] = {'rev': r2(rv[j]), 'cos': r2(cs[j]), 'gp': r2(g[j]), 'visits': r2(hh[j]),
                                      'vpw': r2(hpw[j]), 'clinicians': r2(cl[j]), 'sga': 0, 'ebitda': None}
        totals['months'][m] = {'sga': r2(sga[j]), 'ebitda': r2(ebitda[j])}
    # SG&A account lines for the tooltip (FY totals)
    lines = []
    in_exp = False
    for r in rows:
        lab = r[3] if len(r) > 3 else None
        if lab == 'Expense':
            in_exp = True
            continue
        if lab == 'Total - Expense':
            break
        if in_exp and isinstance(lab, str) and not lab.startswith('Total - ') and lab[:5].isdigit():
            fy = sum(float(r[j] or 0) for j, _ in cols)
            if abs(fy) > 0.5:
                lines.append({'label': lab, 'account': lab.split(' - ')[0], 'fy': r2(fy)})
    return years, {'states': cats, 'totals': totals, 'sga_lines': lines,
                   'categories': {'Therapist': THERAPIST_CODES, 'Support': 'all other service codes'}}


def read_pnl(path):
    wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
    ws = wb.worksheets[0]
    rows = [list(r) for r in ws.iter_rows(values_only=True)]
    hdr = next(r for r in rows if r and r[0] == 'Financial Row')
    cols = []
    for j, v in enumerate(hdr):
        if isinstance(v, str) and len(v) == 8 and v[-4:].isdigit():
            d = datetime.datetime.strptime(v, '%b %Y')
            cols.append((j, ym_of(d)))

    def row(label, nth=1):
        hits = [r for r in rows if r and isinstance(r[0], str) and r[0].strip() == label]
        if len(hits) < nth:
            raise KeyError(label)
        return hits[nth - 1]
    rev_t, rev_s = row('Total - SBS Therapist', 1), row('Total - SBS Support Staff', 1)
    rev, cos = row('Total - Income'), row('Total - Cost Of Sales')
    cos_t, cos_s = row('Total - SBS Therapist', 2), row('Total - SBS Support Staff', 2)
    gp, sga, nor, ebitda = row('Gross Profit'), row('Total - Expense'), row('Net Ordinary Income'), row('EBITDA')
    months = {}
    for j, m in cols:
        months[m] = {'rev': r2(rev[j]), 'rev_t': r2(rev_t[j]), 'rev_s': r2(rev_s[j]), 'cos': r2(cos[j]),
                     'cos_t': r2(cos_t[j]), 'cos_s': r2(cos_s[j]), 'gp': r2(gp[j]), 'sga': r2(sga[j]),
                     'ebitda4': r2(nor[j]), 'ebitda': r2(ebitda[j])}
    return months


def main():
    if len(sys.argv) < 4:
        print(__doc__)
        sys.exit(1)
    f26, f27, fpnl = sys.argv[1:4]
    root = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
    y26 = read_2026(f26)
    y27, det27 = read_2027(f27)
    pnl = read_pnl(fpnl)
    out = {
        'v': 1, 'lob': 'sbs', 'scope': 'company',
        'source': {'file': clean(f26), 'file2027': clean(f27), 'pnl': clean(fpnl),
                   'built': datetime.datetime.now().isoformat(timespec='seconds')},
        'years': {'2026': {OFFICE: y26}, '2027': {OFFICE: y27}},
        'map': {},
        'detail': {'2027': det27},
        'actuals': {'source': clean(fpnl), 'months': pnl, 'closedThrough': max(pnl)},
    }
    path = os.path.join(root, 'data', 'budget.json')
    with open(path, 'w') as fh:
        json.dump(out, fh, separators=(',', ':'))
    for y in ('2026', '2027'):
        t = [sum(v[i] for v in out['years'][y][OFFICE].values()) for i in range(3)]
        print('FY%s hours %s revenue %s GP %s (%.1f%%)' % (y, f'{t[0]:,.0f}', f'{t[1]:,.0f}', f'{t[2]:,.0f}', 100 * t[2] / t[1]))
    tt = det27['totals']['months']
    print('FY2027 SG&A %s, 4-Wall EBITDA %s' % (f"{sum(v['sga'] for v in tt.values()):,.0f}", f"{sum(v['ebitda'] for v in tt.values()):,.0f}"))
    for c, d in det27['states'].items():
        mm = d['months']
        print('  %s revenue %s GP %s hours %s clinicians %s to %s' % (c, f"{sum(v['rev'] for v in mm.values()):,.0f}", f"{sum(v['gp'] for v in mm.values()):,.0f}",
              f"{sum(v['visits'] for v in mm.values()):,.0f}", mm['2027-01']['clinicians'], mm['2027-12']['clinicians']))
    p26 = {k: v for k, v in pnl.items() if k.startswith('2026')}
    print('P&L actuals %s to %s; 2026 YTD revenue %s, GP %s, SG&A %s, 4-Wall EBITDA %s' % (min(pnl), max(pnl),
          f"{sum(v['rev'] for v in p26.values()):,.0f}", f"{sum(v['gp'] for v in p26.values()):,.0f}",
          f"{sum(v['sga'] for v in p26.values()):,.0f}", f"{sum(v['ebitda4'] for v in p26.values()):,.0f}"))
    print('wrote', os.path.normpath(path), os.path.getsize(path), 'bytes')


if __name__ == '__main__':
    main()
