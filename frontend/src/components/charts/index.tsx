import { useMemo, useState, type ReactNode } from 'react';
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Legend, Line, LineChart, Pie, PieChart, ResponsiveContainer,
  Tooltip, XAxis, YAxis, type TooltipProps } from 'recharts';
import { motion } from 'motion/react';
import { cn, clock, compact, decisionMeta, ms, number, title } from '../../lib/utils';
import type { Span } from '../../lib/types';

/** Categorical palette for model/agent series. Ordered for contrast in both themes. */
export const seriesColors = ['var(--sapphire)', 'var(--gold-bright)', 'var(--tyrian)', 'var(--resolve)', 'var(--escalate)', 'var(--retry)', 'var(--ink-mute)'];

export function axisTime(bucket: string) {
  return (value: string) => {
    const at = new Date(value);
    return bucket === 'day' ? at.toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : clock(value);
  };
}

function GildedTooltip({ active, payload, label, format = number, labelFormat }: TooltipProps<number, string> & {
  format?: (value: number) => string; labelFormat?: (value: string) => string; payload?: { name?: string; value?: number; color?: string }[]; label?: string }) {
  if (!active || !payload?.length) return null;
  return <div className="rounded-xl border border-[var(--line-strong)] bg-[var(--surface-raised)] px-3 py-2 text-xs shadow-xl">
    {label != null && <p className="mb-1 font-bold text-[var(--ink)]">{labelFormat ? labelFormat(String(label)) : String(label)}</p>}
    {payload.map(item => <p key={item.name} className="flex items-center gap-2 text-[var(--ink-soft)]">
      <i className="h-2 w-2 rounded-full" style={{ background: item.color }} />{item.name}<b className="ml-auto pl-3 text-[var(--ink)]">{format(Number(item.value ?? 0))}</b></p>)}
  </div>;
}

export function ChartCard({ title: heading, chip, actions, children, className, height = 220, caption }: { title: string; chip?: string; actions?: ReactNode;
  children: ReactNode; className?: string; height?: number; caption?: ReactNode }) {
  return <figure className={cn('panel m-0 flex min-w-0 flex-col p-4', className)}>
    <figcaption className="mb-3 flex flex-wrap items-center gap-2">
      <h3 className="text-[.95rem]">{heading}</h3>
      {chip && <span className="rounded-md bg-[var(--surface-sunk)] px-1.5 py-0.5 text-[11px] font-bold text-[var(--ink-mute)]">{chip}</span>}
      <span className="ml-auto flex items-center gap-2">{actions}</span>
    </figcaption>
    <div style={{ height }} className="min-w-0">{children}</div>
    {caption && <p className="mt-2 text-xs text-[var(--ink-mute)]">{caption}</p>}
  </figure>;
}

export function TrendLines({ data, xKey, series, bucket, format = number, area, minimumMax = 1 }: {
  data: object[]; xKey: string; series: { key: string; name: string; color: string }[]; bucket: string;
  format?: (value: number) => string; area?: boolean; minimumMax?: number }) {
  if (!data.length) return <NoData />;
  const Chart = area ? AreaChart : LineChart;
  return <ResponsiveContainer width="100%" height="100%">
    <Chart data={data as Record<string, unknown>[]} margin={{ top: 6, right: 10, left: -8, bottom: 0 }}>
      <defs>{series.map(item => <linearGradient key={item.key} id={'fill-' + item.key} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor={item.color} stopOpacity={.35} /><stop offset="100%" stopColor={item.color} stopOpacity={0} /></linearGradient>)}</defs>
      <CartesianGrid vertical={false} strokeDasharray="3 4" />
      <XAxis dataKey={xKey} tickFormatter={axisTime(bucket)} tickLine={false} axisLine={false} minTickGap={24} />
      <YAxis tickFormatter={value => format(Number(value))} tickLine={false} axisLine={false} width={56}
        domain={[0, (max: number) => Math.max(max, minimumMax)]} />
      <Tooltip content={<GildedTooltip format={format} labelFormat={value => new Date(value).toLocaleString()} />} />
      {series.length > 1 && <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: 11 }} />}
      {series.map(item => area
        ? <Area key={item.key} type="monotone" dataKey={item.key} name={item.name} stroke={item.color} strokeWidth={2} fill={`url(#fill-${item.key})`} />
        : <Line key={item.key} type="monotone" dataKey={item.key} name={item.name} stroke={item.color} strokeWidth={2} dot={false} activeDot={{ r: 4 }} connectNulls />)}
    </Chart>
  </ResponsiveContainer>;
}

export function DecisionBars({ data, bucket }: { data: { at: string; resolve: number; retry: number; escalate: number; errors?: number }[]; bucket: string }) {
  if (!data.length) return <NoData />;
  return <ResponsiveContainer width="100%" height="100%">
    <BarChart data={data} margin={{ top: 6, right: 6, left: -16, bottom: 0 }} barCategoryGap="18%" maxBarSize={56}>
      <CartesianGrid vertical={false} strokeDasharray="3 4" />
      <XAxis dataKey="at" tickFormatter={axisTime(bucket)} tickLine={false} axisLine={false} minTickGap={20} />
      <YAxis allowDecimals={false} tickLine={false} axisLine={false} width={40} />
      <Tooltip cursor={{ fill: 'color-mix(in oklab, var(--gold) 10%, transparent)' }} content={<GildedTooltip labelFormat={value => new Date(value).toLocaleString()} />} />
      <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: 11 }} />
      <Bar dataKey="resolve" name="Resolve" stackId="d" fill={decisionMeta.RESOLVE.color} />
      <Bar dataKey="retry" name="Retry" stackId="d" fill={decisionMeta.RETRY.color} />
      <Bar dataKey="escalate" name="Escalate" stackId="d" fill={decisionMeta.ESCALATE.color} radius={[4, 4, 0, 0]} />
    </BarChart>
  </ResponsiveContainer>;
}

export function DecisionRing({ resolve, retry, escalate, size = 168 }: { resolve: number; retry: number; escalate: number; size?: number }) {
  const total = resolve + retry + escalate;
  const data = [{ name: 'Resolve', value: resolve, color: decisionMeta.RESOLVE.color }, { name: 'Retry', value: retry, color: decisionMeta.RETRY.color },
    { name: 'Escalate', value: escalate, color: decisionMeta.ESCALATE.color }];
  return <div className="relative" style={{ width: size, height: size }}>
    <ResponsiveContainer width="100%" height="100%"><PieChart>
      <Pie data={total ? data : [{ name: 'None', value: 1, color: 'var(--line)' }]} dataKey="value" innerRadius="68%" outerRadius="100%" paddingAngle={total ? 2 : 0}
        stroke="var(--surface)" strokeWidth={2} startAngle={90} endAngle={-270} isAnimationActive>
        {(total ? data : [{ color: 'var(--line)' }]).map((item, index) => <Cell key={index} fill={item.color} />)}
      </Pie>
      {total > 0 && <Tooltip content={<GildedTooltip />} />}
    </PieChart></ResponsiveContainer>
    <div className="pointer-events-none absolute inset-0 grid place-items-center text-center">
      <div><p className="display text-3xl font-semibold">{total ? Math.round(resolve / total * 100) + '%' : '—'}</p>
        <p className="text-[11px] text-[var(--ink-mute)]">resolved</p></div>
    </div>
  </div>;
}

export function BarList({ items, format = compact, onSelect, empty = 'Nothing recorded in this window.' }: {
  items: { key: string; label: ReactNode; value: number; color?: string; detail?: ReactNode }[]; format?: (value: number) => string;
  onSelect?: (key: string) => void; empty?: string }) {
  const max = Math.max(1, ...items.map(item => item.value));
  if (!items.length) return <p className="text-sm text-[var(--ink-mute)]">{empty}</p>;
  return <ul className="grid gap-2.5">{items.map((item, index) => {
    const content = <>
      <span className="flex items-baseline justify-between gap-3 text-sm"><span className="min-w-0 truncate font-medium">{item.label}</span>
        <b className="tabular-nums">{format(item.value)}</b></span>
      <span className="mt-1 block h-2 overflow-hidden rounded-full bg-[var(--surface-sunk)]">
        <motion.span className="block h-full rounded-full" initial={{ width: 0 }} animate={{ width: `${item.value / max * 100}%` }}
          transition={{ delay: index * .03, duration: .5 }} style={{ background: item.color ?? 'var(--gilt)' }} /></span>
      {item.detail && <span className="mt-1 block text-xs text-[var(--ink-mute)]">{item.detail}</span>}</>;
    return <li key={item.key}>{onSelect
      ? <button className="w-full rounded-lg p-1 text-left hover:bg-[color-mix(in_oklab,var(--gold)_8%,transparent)]" onClick={() => onSelect(item.key)}>{content}</button>
      : content}</li>;
  })}</ul>;
}

const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
export function Heatmap({ cells }: { cells: { dow: number; hour: number; count: number; escalate: number }[] }) {
  const [hover, setHover] = useState<{ dow: number; hour: number; count: number; escalate: number } | null>(null);
  const lookup = useMemo(() => new Map(cells.map(cell => [cell.dow + ':' + cell.hour, cell])), [cells]);
  const max = Math.max(1, ...cells.map(cell => cell.count));
  return <div>
    <div className="grid gap-[3px]" style={{ gridTemplateColumns: '2.2rem repeat(24, minmax(0, 1fr))' }} role="grid" aria-label="Evaluations by weekday and hour (UTC)">
      {days.map((day, index) => <div key={day} className="contents" role="row">
        <span className="text-[11px] text-[var(--ink-mute)]">{day}</span>
        {Array.from({ length: 24 }, (_, hour) => {
          const cell = lookup.get(index + 1 + ':' + hour);
          const intensity = cell ? .15 + .85 * cell.count / max : 0;
          return <button key={hour} role="gridcell" aria-label={`${day} ${hour}:00 — ${cell?.count ?? 0} evaluations`}
            onMouseEnter={() => setHover(cell ?? { dow: index + 1, hour, count: 0, escalate: 0 })} onFocus={() => setHover(cell ?? { dow: index + 1, hour, count: 0, escalate: 0 })}
            className="h-5 rounded-[3px] border border-[var(--line)]"
            style={{ background: cell ? `color-mix(in oklab, ${cell.escalate / cell.count > .3 ? 'var(--escalate)' : 'var(--gold-bright)'} ${Math.round(intensity * 100)}%, var(--surface-sunk))` : 'var(--surface-sunk)' }} />;
        })}
      </div>)}
    </div>
    <p className="mt-2 h-4 text-xs text-[var(--ink-mute)]">{hover ? `${days[hover.dow - 1]} ${hover.hour}:00 UTC · ${hover.count} evaluations, ${hover.escalate} escalated`
      : 'Hover a cell to see the hour. Crimson cells escalate more than 30% of the time.'}</p>
  </div>;
}

/** Per-evaluation trace waterfall, one row per span. */
export function Waterfall({ spans, total }: { spans: Span[]; total?: number }) {
  const rows = spans.filter(span => span.status !== 'SKIPPED');
  const starts = rows.map(span => span.startTime ? Date.parse(span.startTime) : NaN);
  const origin = Math.min(...starts.filter(Number.isFinite));
  let cursor = 0;
  const placed = rows.map((span, index) => {
    const start = Number.isFinite(starts[index]!) && Number.isFinite(origin) ? starts[index]! - origin : cursor;
    cursor = Math.max(cursor, start + span.latencyMs);
    return { span, start };
  });
  const width = Math.max(total ?? 0, cursor, 1);
  if (!rows.length) return <p className="text-sm text-[var(--ink-mute)]">No trace recorded.</p>;
  return <div className="grid gap-1.5">
    {placed.map(({ span, start }, index) => {
      const layer = span.layer ?? Number(span.nodeId[5]);
      return <div key={index} className="grid grid-cols-[minmax(8rem,12rem)_1fr_4.5rem] items-center gap-3 text-xs">
        <span className="truncate" title={span.operator ?? span.nodeId}><b className="text-[var(--gold)]">L{layer}</b> {title(span.operator ?? span.nodeId)}</span>
        <span className="relative h-3 rounded-full bg-[var(--surface-sunk)]">
          <span className="absolute inset-y-0 rounded-full" style={{ left: `${start / width * 100}%`, width: `max(3px, ${span.latencyMs / width * 100}%)`,
            background: span.status === 'FAILED' ? 'var(--escalate)' : layer === 4 ? 'var(--tyrian)' : 'var(--gilt)' }} /></span>
        <span className="text-right tabular-nums text-[var(--ink-soft)]">{ms(span.latencyMs)}</span>
      </div>;
    })}
  </div>;
}

export function SloGauge({ value, target = 1500 }: { value: number | null; target?: number }) {
  const ratio = value == null ? 0 : Math.min(1, value / (target * 1.5));
  const angle = -120 + ratio * 240;
  const ok = value != null && value < target;
  return <div className="grid place-items-center">
    <svg viewBox="0 0 200 130" className="w-full max-w-[240px]" role="img" aria-label={`Median ${ms(value)} against a ${target} ms target`}>
      <path d="M20 115 A80 80 0 1 1 180 115" fill="none" stroke="var(--surface-sunk)" strokeWidth="14" strokeLinecap="round" />
      <path d="M20 115 A80 80 0 1 1 180 115" fill="none" stroke={ok ? 'var(--resolve)' : 'var(--escalate)'} strokeWidth="14" strokeLinecap="round"
        strokeDasharray={`${ratio * 377} 377`} />
      <line x1="100" y1="100" x2="100" y2="38" stroke="var(--gold)" strokeWidth="3" strokeLinecap="round" transform={`rotate(${angle} 100 100)`} />
      <circle cx="100" cy="100" r="7" fill="var(--gold)" />
    </svg>
    <p className="display -mt-4 text-2xl font-semibold">{ms(value)}</p>
    <p className="text-xs text-[var(--ink-mute)]">median decision · target under {target} ms</p>
  </div>;
}

export function GroupedBars({ data, keys, format = compact }: { data: Record<string, string | number>[]; keys: { key: string; name: string; color: string }[];
  format?: (value: number) => string }) {
  if (!data.length) return <NoData />;
  return <ResponsiveContainer width="100%" height="100%">
    <BarChart data={data} layout="vertical" margin={{ top: 0, right: 12, left: 4, bottom: 0 }}>
      <CartesianGrid horizontal={false} strokeDasharray="3 4" />
      <XAxis type="number" tickFormatter={value => format(Number(value))} tickLine={false} axisLine={false} />
      <YAxis type="category" dataKey="label" width={150} tickLine={false} axisLine={false} interval={0} tick={{ fontSize: 11 }} />
      <Tooltip cursor={{ fill: 'color-mix(in oklab, var(--gold) 10%, transparent)' }} content={<GildedTooltip format={format} />} />
      {keys.length > 1 && <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: 11 }} />}
      {keys.map(item => <Bar key={item.key} dataKey={item.key} name={item.name} stackId="s" fill={item.color} radius={item === keys.at(-1) ? [0, 4, 4, 0] : 0} />)}
    </BarChart>
  </ResponsiveContainer>;
}

export const NoData = ({ text = 'No evaluations in this window yet.' }: { text?: string }) =>
  <div className="grid h-full place-items-center rounded-xl border border-dashed border-[var(--line)] text-sm text-[var(--ink-mute)]">{text}</div>;

/** KPI ribbon in the spirit of an observability header: grouped figures, scrollable on narrow screens. */
export function KpiRibbon({ groups }: { groups: { title: string; accent: string; metrics: { label: string; value: string; emphasis?: boolean }[] }[] }) {
  return <div className="scrollbar-thin -mx-1 flex snap-x gap-3 overflow-x-auto px-1 pb-2">
    {groups.map(group => <section key={group.title} className="panel min-w-fit snap-start px-5 py-4">
      <h3 className="flex items-center gap-2 text-sm"><i className="h-4 w-1 rounded-full" style={{ background: group.accent }} />{group.title}</h3>
      <div className="mt-2 flex gap-7">{group.metrics.map(metric => <div key={metric.label}>
        <p className="whitespace-nowrap text-xs text-[var(--ink-mute)]">{metric.label}</p>
        <p className={cn('display mt-0.5 whitespace-nowrap text-[1.9rem] font-semibold leading-none tabular-nums', metric.emphasis && 'gilt-text')}>{metric.value}</p>
      </div>)}</div>
    </section>)}
  </div>;
}
