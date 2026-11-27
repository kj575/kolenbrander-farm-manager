// Charts follow one-axis-per-chart: irrigation and rainfall are separate
// charts sharing the same date axis, never a dual-axis chart.
import { Bar, CartesianGrid, ComposedChart, ReferenceLine, ResponsiveContainer, Scatter, Tooltip, XAxis, YAxis } from 'recharts';
import type { SeriesPoint, PeriodSummary } from '../lib/calc';
import { fmtDate, fmtNum } from '../lib/format';

export const C = { water: '#1677c9', green: '#2e7d32', ink: '#17231b', muted: '#5d6b61', grid: '#e6ebe7', missing: '#9e9e9e' };
const axis = { stroke: C.muted, fontSize: 12, tickLine: false, axisLine: false } as const;

function Tip({ active, payload, render }: any) {
  if (!active || !payload?.length) return null;
  return <div style={{ background: '#fff', border: '1px solid #dfe5e0', borderRadius: 10, padding: '8px 10px', fontSize: 13, boxShadow: '0 2px 8px rgba(0,0,0,.08)' }}>{render(payload[0].payload)}</div>;
}

const stateText: Record<string, string> = { missing: 'Missing report', no_irrigation: 'No irrigation (reported)', suspended: 'Suspended by management', in_progress: 'In progress', irrigated: '' };

/** Daily litres per tree with the target as a reference line. Missing days are grey markers at zero — not zero bars. */
export function LitresPerTreeChart({ points, target }: { points: SeriesPoint[]; target: number | null }) {
  const data = points.map((p) => ({
    date: p.date, lpt: p.figures?.litresPerTree ?? null, litres: p.figures?.litres ?? null, pct: p.figures?.pctOfTarget ?? null,
    target: p.figures?.targetLitresPerTree ?? null, state: p.state, missing: p.state === 'missing' ? 0 : null,
    unconfirmed: p.figures?.hasUnconfirmed,
  }));
  return (
    <div>
      <div className="chart-box">
      <ResponsiveContainer>
        <ComposedChart data={data} margin={{ top: 16, right: 12, bottom: 0, left: -8 }} barCategoryGap={2}>
          <CartesianGrid vertical={false} stroke={C.grid} />
          <XAxis dataKey="date" {...axis} tickFormatter={(d) => fmtDate(d).replace(/ \d{4}$/, '')} minTickGap={24} />
          <YAxis {...axis} width={44} unit=" L" domain={[0, (max: number) => Math.ceil(Math.max(max, (target ?? 0) * 1.15) / 5) * 5]} />
          <Tooltip cursor={{ fill: 'rgba(22,119,201,.08)' }} content={<Tip render={(d: any) => (
            <><b>{fmtDate(d.date)}</b><br />
              {d.lpt !== null ? <>{fmtNum(d.lpt, 2)} L/tree · {fmtNum(d.litres)} L<br />{fmtNum(d.pct, 1)}% of {fmtNum(d.target)} L/tree target{d.unconfirmed && <><br /><i>includes unverified/imported data</i></>}</> : stateText[d.state]}</>
          )} />} />
          {target !== null && <ReferenceLine y={target} stroke={C.ink} strokeDasharray="4 4" strokeWidth={1.5} label={{ value: `Target ${target} L`, position: 'insideTopRight', fill: C.ink, fontSize: 12 }} />}
          <Bar dataKey="lpt" name="Litres per tree" fill={C.water} radius={[4, 4, 0, 0]} maxBarSize={28} isAnimationActive={false} />
          <Scatter dataKey="missing" name="Missing" fill={C.missing} shape={(p: any) => p.cy == null ? <g /> : <circle cx={p.cx} cy={p.cy} r={4} fill="#fff" stroke={C.missing} strokeWidth={2} />} isAnimationActive={false} />
        </ComposedChart>
      </ResponsiveContainer>
      </div>
      <div className="small muted">Bars: litres per irrigated tree. Dashed line: target. Hollow grey markers: days with no report (missing, not zero).</div>
    </div>
  );
}

export function RainChart({ points, height = 160 }: { points: { date: string; rainMm: number | null }[]; height?: number }) {
  return (
    <div style={{ width: '100%', height }}>
      <ResponsiveContainer>
        <ComposedChart data={points} margin={{ top: 8, right: 12, bottom: 0, left: -8 }} barCategoryGap={2}>
          <CartesianGrid vertical={false} stroke={C.grid} />
          <XAxis dataKey="date" {...axis} tickFormatter={(d) => fmtDate(d).replace(/ \d{4}$/, '')} minTickGap={24} />
          <YAxis {...axis} width={44} unit=" mm" />
          <Tooltip cursor={{ fill: 'rgba(46,125,50,.08)' }} content={<Tip render={(d: any) => <><b>{fmtDate(d.date)}</b><br />{d.rainMm === null ? 'No rain recorded' : `${d.rainMm} mm rain`}</>} />} />
          <Bar dataKey="rainMm" name="Rainfall" fill={C.green} radius={[4, 4, 0, 0]} maxBarSize={28} isAnimationActive={false} />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}

export function PeriodChart({ rows, metric }: { rows: PeriodSummary[]; metric: 'm3' | 'avgLitresPerTreePerIrrigatedDay' | 'rainMm' | 'pctOfTarget' }) {
  const unit = { m3: ' m³', avgLitresPerTreePerIrrigatedDay: ' L', rainMm: ' mm', pctOfTarget: '%' }[metric];
  return (
    <div className="chart-box">
      <ResponsiveContainer>
        <ComposedChart data={rows} margin={{ top: 16, right: 12, bottom: 0, left: -4 }} barCategoryGap={2}>
          <CartesianGrid vertical={false} stroke={C.grid} />
          <XAxis dataKey="key" {...axis} minTickGap={12} />
          <YAxis {...axis} width={56} unit={unit} />
          {metric === 'pctOfTarget' && <ReferenceLine y={100} stroke={C.ink} strokeDasharray="4 4" />}
          <Tooltip cursor={{ fill: 'rgba(22,119,201,.08)' }} content={<Tip render={(r: PeriodSummary) => (
            <><b>{r.key}</b><br />{fmtNum(r.m3, 1)} m³ · {fmtNum(r.avgLitresPerTreePerIrrigatedDay, 1)} L/tree/day<br />
              {r.daysIrrigated} irrigated · {r.daysNoIrrigation} no-irrigation · <b>{r.daysMissing} missing</b><br />Rain {fmtNum(r.rainMm, 1)} mm · {fmtNum(r.pctOfTarget, 1)}% of target</>
          )} />} />
          <Bar dataKey={metric} fill={metric === 'rainMm' ? C.green : C.water} radius={[4, 4, 0, 0]} maxBarSize={48} isAnimationActive={false} />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}
