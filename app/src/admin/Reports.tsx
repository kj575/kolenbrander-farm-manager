import { useMemo, useState } from 'react';
import { useApp } from '../App';
import { blocksOn, dailySeries, dayFigures, rainStats, summarise, targetOn, trafficLight } from '../lib/calc';
import { addDays, fmtDate, fmtDateLong, fmtNum, minutesToHM, PROBLEM_LABELS, saDate } from '../lib/format';
import { download, exportCsv, exportExcel, exportPdf, reportImage, shareText, type Table } from '../reports/export';
import { useAsync } from '../components/common';
import { useFarmData } from './AdminApp';

type Kind = 'daily' | 'weekly' | 'monthly' | 'annual' | 'rainfall' | 'efficiency' | 'abstraction' | 'maintenance';
const KINDS: [Kind, string][] = [['daily', 'Daily irrigation'], ['weekly', 'Weekly irrigation'], ['monthly', 'Monthly irrigation'], ['annual', 'Annual water consumption'],
  ['rainfall', 'Rainfall'], ['efficiency', 'Irrigation efficiency'], ['abstraction', 'Water abstraction (supply meters)'], ['maintenance', 'Irrigation maintenance']];

export function ReportsPage() {
  const { api, config } = useApp();
  const today = saDate();
  const [kind, setKind] = useState<Kind>('daily');
  const [from, setFrom] = useState(addDays(today, -30));
  const [to, setTo] = useState(today);
  const [day, setDay] = useState(today);
  const [msg, setMsg] = useState<string | null>(null);
  const { data } = useFarmData(kind === 'annual' ? `${Number(to.slice(0, 4)) - 4}-01-01` : from, to);
  const supply = useAsync(() => (kind === 'abstraction' ? api.listMeterReadings() : Promise.resolve([])), [api, kind]);
  const ctx = { blocks: config.blocks, targets: config.targets, instructions: data?.instructions };
  const ha = blocksOn(config.blocks, to).reduce((t, b) => t + Number(b.hectares), 0);

  const table: Table | null = useMemo(() => {
    if (!data) return null;
    const range = `${fmtDate(from)} – ${fmtDate(to)}`;
    const series = dailySeries(kind === 'annual' ? `${Number(to.slice(0, 4)) - 4}-01-01` : from, to, data.sessions, data.reports, data.rain, ctx);
    switch (kind) {
      case 'daily': return { title: 'Daily irrigation report', subtitle: range, columns: ['Date', 'Status', 'Opening m³', 'Closing m³', 'm³', 'Litres', 'Trees', 'L/tree', 'Target L/tree', '% target', 'Min/block', 'Blocks', 'Pump time', 'L/ha', 'mm depth', 'Rain mm', 'Data'],
        rows: series.map((p) => { const f = p.figures; return [p.date, p.state.replace('_', ' '), f?.openingReading ?? null, f?.closingReading ?? null, f?.m3 ?? null, f?.litres ?? null, f?.trees ?? null, f?.litresPerTree ?? null, f?.targetLitresPerTree ?? null, f?.pctOfTarget ?? null, f?.minutesPerBlock ?? null, f?.blocksIrrigated ?? null, f ? minutesToHM(f.operatingMinutes) : null, f?.litresPerHectare ?? null, f?.depthMm ?? null, p.rainMm, f?.hasUnconfirmed ? 'includes unverified' : f ? 'confirmed' : '']; }) };
      case 'weekly': case 'monthly': case 'annual': {
        const rows = summarise(series, kind === 'weekly' ? 'week' : kind === 'monthly' ? 'month' : 'year', ha);
        return { title: `${kind[0].toUpperCase() + kind.slice(1)} irrigation report`, subtitle: kind === 'annual' ? `Calendar years to ${fmtDate(to)}` : range,
          columns: ['Period', 'From', 'To', 'Water m³', 'Litres', 'Avg L/tree/irrigated day', 'L/ha (orchard)', 'Target litres', '% of target', 'Days irrigated', 'Days no irrigation', 'Days missing', 'Pump hours', 'Rain mm'],
          rows: rows.map((r) => [r.key, r.from, r.to, r.m3, r.litres, r.avgLitresPerTreePerIrrigatedDay, r.litresPerHectare, r.targetLitres, r.pctOfTarget, r.daysIrrigated, r.daysNoIrrigation, r.daysMissing, Math.round(r.operatingMinutes / 6) / 10, r.rainMm]) };
      }
      case 'rainfall': return { title: 'Rainfall report', subtitle: range, columns: ['Date', 'mm', 'Gauge', 'Source', 'Gross volume on orchard m³', 'Comment'],
        rows: data.rain.filter((r) => !r.void).map((r) => [r.farm_date, Number(r.mm), config.gauges.find((g) => g.id === r.gauge_id)?.name ?? '', r.source, Math.round(Number(r.mm) * ha * 10), r.comments]) };
      case 'efficiency': return { title: 'Irrigation efficiency report', subtitle: range + ' — flow and application rates per irrigated day',
        columns: ['Date', 'Litres', 'Pump time', 'Flow L/h', 'L/tree', 'Target L/tree', '% of target', 'Depth mm', 'L/ha', 'Rain mm (same day)'],
        rows: series.filter((p) => p.figures?.sessions).map((p) => { const f = p.figures!; return [p.date, f.litres, minutesToHM(f.operatingMinutes), f.flowLitresPerHour, f.litresPerTree, f.targetLitresPerTree, f.pctOfTarget, f.depthMm, f.litresPerHectare, p.rainMm]; }) };
      case 'abstraction': {
        const meters = config.meters.filter((m) => m.kind !== 'orchard_irrigation');
        return { title: 'Water abstraction report', subtitle: 'Supply meters (river, borehole, dam transfers) — kept separate from water applied to trees',
          columns: ['Meter', 'Type', 'Read at', 'Reading m³', 'Since previous m³', 'Pump hours'],
          rows: meters.flatMap((m) => { const rs = (supply.data ?? []).filter((r) => r.meter_id === m.id && r.read_at.slice(0, 10) >= from && r.read_at.slice(0, 10) <= to).sort((a, b) => a.read_at.localeCompare(b.read_at));
            return rs.map((r, i) => [m.name, m.kind.replace('_', ' '), r.read_at.slice(0, 16).replace('T', ' '), r.reading, i ? Math.round((r.reading - rs[i - 1].reading) * 10) / 10 : null, r.pump_hours]); }) };
      }
      case 'maintenance': return { title: 'Irrigation maintenance report', subtitle: range, columns: ['Reported', 'Category', 'Block', 'Serious', 'Status', 'Description', 'Resolved', 'Action'],
        rows: data.problems.filter((p) => p.farm_date >= from && p.farm_date <= to).map((p) => [p.reported_at.slice(0, 16).replace('T', ' '), PROBLEM_LABELS[p.category], p.block_code, p.severity >= 3 ? 'yes' : '', p.status, p.description, p.resolved_at?.slice(0, 10) ?? '', p.resolution_note]) };
    }
  }, [data, kind, from, to, config, supply.data]);

  // Single-day WhatsApp summary
  const dayView = useMemo(() => {
    if (!data) return null;
    const f = dayFigures(day, data.sessions, ctx);
    const rep = data.reports.find((r) => r.farm_date === day);
    const instr = ctx.instructions?.find((i) => !i.cancelled && i.valid_from <= day && i.valid_to >= day);
    const light = trafficLight({ figures: f, target: targetOn(config.targets, day), report: rep, instruction: instr, majorProblemOpen: false, reportDue: false });
    const rain = rainStats(data.rain, day);
    const problems = data.problems.filter((p) => p.farm_date === day);
    const text = [`*FM360 · ${config.farm.name}*`, `Irrigation – ${fmtDateLong(day)}`, '',
      f.sessions ? `💧 Water: *${fmtNum(f.litres)} L* (${fmtNum(f.m3, 1)} m³)` : rep?.no_irrigation ? `No irrigation – ${rep.no_irrigation_reason?.replace('_', ' ')}` : 'No irrigation recorded',
      f.sessions ? `🌳 Per tree: *${fmtNum(f.litresPerTree, 2)} L* (target ${fmtNum(f.targetLitresPerTree)} L)` : '',
      f.sessions ? `🎯 Target achieved: *${fmtNum(f.pctOfTarget, 1)}%* of ${fmtNum(f.targetLitres)} L` : '',
      f.sessions ? `⏱ ${f.minutesPerBlock} min per block · ${f.blocksIrrigated} blocks · ${fmtNum(f.trees)} trees` : '',
      f.sessions ? `📟 Meter ${fmtNum(f.openingReading)} → ${fmtNum(f.closingReading)} m³` : '',
      `🌧 Rain: ${rain.today ?? 0} mm (7 days ${rain.last7} mm)`,
      problems.length ? `⚠ Problems: ${problems.map((p) => PROBLEM_LABELS[p.category] + (p.block_code ? ' ' + p.block_code : '')).join(', ')}` : '',
    ].filter(Boolean).join('\n');
    return { f, light, text, rain };
  }, [data, day, config]);

  const fname = (ext: string) => `fm360-${kind}-${from}-to-${to}.${ext}`;

  return (
    <>
      <h1>Reports & export</h1>
      <div className="card">
        <h3>WhatsApp daily summary</h3>
        <div className="row"><input type="date" value={day} max={today} onChange={(e) => setDay(e.target.value)} style={{ width: 160 }} />
          <button className="btn" onClick={async () => dayView && setMsg((await shareText(dayView.text)) === 'copied' ? 'Copied — paste into WhatsApp' : null)}>Share text</button>
          <button className="btn blue" onClick={() => dayView && reportImage(`${config.farm.name} · Irrigation`, fmtDateLong(day), { text: dayView.light.reason, color: { green: '#2e7d32', orange: '#e67e00', red: '#c62828', grey: '#757575' }[dayView.light.light] },
            [['Total water', `${fmtNum(dayView.f.litres)} L`, `Target ${fmtNum(dayView.f.targetLitres)} L`], ['Water per tree', `${fmtNum(dayView.f.litresPerTree, 2)} L`, `Target ${fmtNum(dayView.f.targetLitresPerTree)} L/tree`],
              ['Target achieved', `${fmtNum(dayView.f.pctOfTarget, 1)}%`], ['Duration', `${dayView.f.minutesPerBlock ?? '—'} min`, 'per block'],
              ['Blocks completed', `${dayView.f.blocksIrrigated} / ${blocksOn(config.blocks, day).length}`, `${fmtNum(dayView.f.trees)} trees`], ['Rainfall', `${dayView.rain.today ?? 0} mm`, `7 days ${dayView.rain.last7} mm`],
              ['Opening meter', `${fmtNum(dayView.f.openingReading)} m³`], ['Closing meter', `${fmtNum(dayView.f.closingReading)} m³`]], `fm360-irrigation-${day}.png`)}>Report image</button></div>
        {dayView && <pre className="msg mt">{dayView.text}</pre>}
        {msg && <div className="ok">{msg}</div>}
      </div>

      <div className="card">
        <h3>Period reports</h3>
        <div className="row mb">
          <select value={kind} onChange={(e) => setKind(e.target.value as Kind)} style={{ width: 260 }}>{KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
          {kind !== 'annual' && <><input type="date" value={from} onChange={(e) => setFrom(e.target.value)} style={{ width: 160 }} /><input type="date" value={to} max={today} onChange={(e) => setTo(e.target.value)} style={{ width: 160 }} /></>}
        </div>
        {table && (
          <>
            <div className="row mb">
              <button className="btn" onClick={() => exportPdf(table, fname('pdf'))}>PDF</button>
              <button className="btn" onClick={() => exportExcel([table], fname('xlsx'))}>Excel</button>
              <button className="btn" onClick={() => exportCsv(table, fname('csv'))}>CSV</button>
              <button className="btn secondary" onClick={() => window.print()}>Print</button>
            </div>
            <div className="table-wrap"><table className="data"><thead><tr>{table.columns.map((c) => <th key={c}>{c}</th>)}</tr></thead>
              <tbody>{table.rows.slice(0, 400).map((r, i) => <tr key={i} className={r[1] === 'missing' ? 'missing' : ''}>{r.map((v, j) => <td key={j} className={typeof v === 'number' ? 'num' : ''}>{typeof v === 'number' ? fmtNum(v, Number.isInteger(v) ? 0 : 2) : v}</td>)}</tr>)}</tbody></table></div>
            {table.rows.length === 0 && <div className="muted">No data for this period.</div>}
          </>
        )}
      </div>

      <div className="card">
        <h3>Complete database export</h3>
        <p className="small muted">Everything: configuration, every irrigation session and block line, reports, rainfall, problems, instructions, imports and the full audit trail. Keep a copy offline as an extra backup (the database itself is also backed up automatically).</p>
        <div className="row">
          <button className="btn" onClick={async () => { const all = await api.exportAll(); await exportExcel(Object.entries(all).map(([t, rows]) => { const cols = [...new Set(rows.flatMap((r: any) => Object.keys(r)))]; return { title: t, columns: cols, rows: rows.map((r: any) => cols.map((c) => r[c] ?? null)) }; }), `fm360-full-export-${today}.xlsx`); }}>Full export (Excel)</button>
          <button className="btn secondary" onClick={async () => { const all = await api.exportAll(); download(new Blob([JSON.stringify({ exported_at: new Date().toISOString(), ...all }, null, 1)], { type: 'application/json' }), `fm360-full-export-${today}.json`); }}>Full export (JSON)</button>
        </div>
      </div>
    </>
  );
}
