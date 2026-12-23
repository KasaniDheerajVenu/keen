import { useMemo, useState } from 'react';
import { Link, useNavigate, useOutletContext } from 'react-router-dom';
import { AlertTriangle, Flame, Timer } from 'lucide-react';
import type { Me, Observatory } from '../lib/types';
import { alertLabel, clock, compact, decisionMeta, fillBuckets, layerNames, ms, number, percent, ratio, title, usd } from '../lib/utils';
import { FilterBar, useObservatory } from '../components/FilterBar';
import { BarList, ChartCard, DecisionBars, DecisionRing, GroupedBars, Heatmap, KpiRibbon, NoData, SloGauge, TrendLines, seriesColors } from '../components/charts';
import { DecisionExplorer } from '../components/three';
import { PageHeader, Panel, Problem, Segmented, Skeleton, Tag, Verdict } from '../components/ui';

type Percentile = 'p50' | 'p90' | 'p99';
const percentileOptions = [{ value: 'p50', label: 'p50' }, { value: 'p90', label: 'p90' }, { value: 'p99', label: 'p99' }] as const;

function kpiGroups(data: Observatory) {
  const k = data.kpis;
  return [
    { title: 'Requests', accent: 'var(--gold-bright)', metrics: [{ label: 'evaluations', value: compact(k.requests), emphasis: true },
      { label: 'interactions', value: compact(k.interactions) }, { label: 'settled in code', value: percent(ratio(k.fastPath, k.requests)) }] },
    { title: 'Errors', accent: 'var(--escalate)', metrics: [{ label: 'failed safe to a ticket', value: compact(k.errors) }, { label: 'rate', value: percent(k.errorRate) }] },
    { title: 'Tokens', accent: 'var(--sapphire)', metrics: [{ label: 'total', value: compact(data.tokens.inputTokens + data.tokens.outputTokens) },
      { label: 'input', value: compact(data.tokens.inputTokens) }, { label: 'output', value: compact(data.tokens.outputTokens) }] },
    { title: 'Cost', accent: 'var(--tyrian)', metrics: [{ label: 'total', value: usd(k.totalUsd) }, { label: 'input', value: usd(k.inputUsd) },
      { label: 'output', value: usd(k.outputUsd) }] },
    { title: 'Latency', accent: 'var(--resolve)', metrics: [{ label: 'median', value: ms(k.p50) }, { label: 'p90', value: ms(k.p90) },
      { label: 'over 1.5 s', value: compact(k.sloBreaches) }] },
  ];
}

const zeroSeries = { requests: 0, errors: 0, resolve: 0, retry: 0, escalate: 0, live: 0, playground: 0, p50: null, p90: null, p99: null, cost: 0 };
function useData(identity: Me) {
  const state = useObservatory(identity);
  const raw = state.data.data;
  const data = useMemo(() => raw && { ...raw,
    series: fillBuckets(raw.series, raw.bucket, raw.start, raw.end, zeroSeries),
    token_series: fillBuckets(raw.token_series, raw.bucket, raw.start, raw.end, { inputTokens: 0, outputTokens: 0, calls: 0 }) }, [raw]);
  return { state, data, query: state.data };
}

function Loading() {
  return <div className="grid gap-4"><Skeleton className="h-28" /><div className="grid gap-4 lg:grid-cols-3"><Skeleton className="h-80 lg:col-span-2" /><Skeleton className="h-80" /></div></div>;
}

export function Overview() {
  const identity = useOutletContext<Me>();
  const { state, data, query } = useData(identity);
  const [layer, setLayer] = useState<string>('4');
  const navigate = useNavigate();
  const layers = useMemo(() => (data?.layers ?? []).map(item => ({ layer: item.layer, latencyMs: item.p50, count: item.count,
    status: (item.failures ? 'failed' : item.p90 > 1200 ? 'slow' : 'ok') as 'failed' | 'slow' | 'ok' })), [data]);
  const selected = data?.layers.find(item => item.layer === layer);
  return <>
    <PageHeader title="Overview" detail={identity.role === 'TENANT_ADMIN'
      ? 'Every answer your assistants gave, judged: who was served, who needed another attempt, and who now needs a person.'
      : 'Decisions routed to your departments.'} />
    <FilterBar identity={identity} state={state} />
    <Problem error={query.error} />
    {!data ? <Loading /> : <div className="grid gap-5">
      <KpiRibbon groups={kpiGroups(data)} />
      <div className="grid gap-5 xl:grid-cols-[1.7fr_1fr]">
        <Panel title="Inside the decision" detail="Each crystal is a layer of the engine, sized by median time. Orbs are this window’s verdicts flowing through it."
          bodyClassName="pt-3">
          <DecisionExplorer layers={layers} mix={data.kpis} selected={layer} onSelect={setLayer} height={400} />
        </Panel>
        <Panel title={`L${layer} · ${layerNames[layer]?.name ?? ''}`} detail={layerNames[layer]?.job}>
          {selected ? <div className="grid grid-cols-2 gap-4">
            {([['Runs', compact(selected.count)], ['Median', ms(selected.p50)], ['p90', ms(selected.p90)], ['p99', ms(selected.p99)],
              ['Average', ms(selected.avg)], ['Failures', compact(selected.failures)]] as const).map(([label, value]) =>
              <div key={label}><p className="text-xs text-[var(--ink-mute)]">{label}</p><p className="display text-2xl font-semibold">{value}</p></div>)}
          </div> : <p className="text-sm text-[var(--ink-mute)]">{layer === '7' ? 'Analytics runs after the response and is not part of decision latency.' : 'No spans recorded for this layer in the window.'}</p>}
          <hr className="gilt-rule my-5" />
          <h3 className="mb-3 text-sm">Slowest operations</h3>
          <BarList format={value => ms(value)} items={data.operations.filter(item => !layer || item.layer === layer).slice(0, 5)
            .map(item => ({ key: item.operator, label: title(item.operator), value: item.p90, detail: `${compact(item.count)} runs · p90` }))} empty="No operations in this layer." />
        </Panel>
      </div>
      <div className="grid gap-5 lg:grid-cols-[1fr_1.8fr]">
        <Panel title="Verdicts" detail="Resolve means the user was served. Retry means another guided attempt is likely to work.">
          <div className="flex flex-wrap items-center gap-6">
            <DecisionRing resolve={data.kpis.resolve} retry={data.kpis.retry} escalate={data.kpis.escalate} />
            <ul className="grid flex-1 gap-3 text-sm">
              {(['RESOLVE', 'RETRY', 'ESCALATE'] as const).map(decision => <li key={decision} className="flex items-center justify-between gap-3">
                <Verdict value={decision} /><b className="display text-xl">{compact(data.kpis[decision.toLowerCase() as 'resolve'])}</b></li>)}
              <li className="flex items-center justify-between border-t border-[var(--line)] pt-3"><span>First-attempt resolve</span><b>{percent(data.kpis.firstPassResolve)}</b></li>
              <li className="flex items-center justify-between"><span>Recovered by retry</span><b>{data.kpis.retryRecovered} of {data.kpis.retried}</b></li>
              <li className="flex items-center justify-between"><span>True-but-wrong caught</span><b className="text-[var(--retry)]">{compact(data.kpis.trueButWrong)}</b></li>
            </ul>
          </div>
        </Panel>
        <ChartCard title="Decisions over time" chip={state.chip} height={260}><DecisionBars data={data.series} bucket={data.bucket} /></ChartCard>
      </div>
      <div className="grid gap-5 lg:grid-cols-3">
        <Panel title="Live feed" detail="Latency breaches, safety hand-offs, evaluator failures and retry storms.">
          {data.feed.length ? <ul className="grid gap-2">{data.feed.slice(0, 7).map((item, index) => {
            const Icon = item.kind === 'LATENCY_SLO' ? Timer : item.kind === 'RETRY_STORM' ? Flame : AlertTriangle;
            return <li key={index} className="flex items-start gap-3 rounded-xl border border-[var(--line)] p-3 text-sm">
              <Icon size={17} style={{ color: item.severity === 'critical' ? 'var(--escalate)' : 'var(--retry)' }} className="mt-0.5 shrink-0" />
              <span className="min-w-0 flex-1"><b className="block">{alertLabel(item.kind)}</b><span className="text-[var(--ink-mute)]">{item.detail}</span></span>
              {item.ref && item.source === 'LIVE' ? <Link to={'/app/interactions/' + item.ref} className="shrink-0 text-xs font-bold">Open</Link>
                : <time className="shrink-0 text-xs text-[var(--ink-mute)]">{clock(item.at)}</time>}
            </li>;
          })}</ul> : <p className="text-sm text-[var(--ink-mute)]">Quiet. Nothing breached the 1.5 s target or needed a safety hand-off.</p>}
        </Panel>
        <Panel title="Latest decisions">
          {data.recent.length ? <ul className="grid gap-1">{data.recent.slice(0, 8).map(item => <li key={item.ref + item.at}>
            <button disabled={item.source !== 'LIVE'} onClick={() => navigate('/app/interactions/' + item.ref)}
              className="grid w-full grid-cols-[auto_1fr_auto] items-center gap-3 rounded-lg p-2 text-left text-sm enabled:hover:bg-[color-mix(in_oklab,var(--gold)_8%,transparent)]">
              <span className="h-2.5 w-2.5 rounded-full" style={{ background: decisionMeta[item.decision].color }} />
              <span className="truncate">{item.question ?? title(item.intent)}</span>
              <span className="text-xs text-[var(--ink-mute)]">{item.source === 'PLAYGROUND' ? 'Playground' : ms(item.latencyMs)}</span>
            </button></li>)}</ul> : <p className="text-sm text-[var(--ink-mute)]">No decisions yet in this window.</p>}
        </Panel>
        <Panel title="Why answers failed">
          <BarList items={data.reasons.filter(item => item.reason !== 'PRIMARY_INTENT_SATISFIED' && item.reason !== 'GREETING_FASTPATH').slice(0, 7)
            .map(item => ({ key: item.reason, label: title(item.reason), value: item.count, color: decisionMeta[item.decision]?.color }))} />
        </Panel>
      </div>
    </div>}
  </>;
}

export function Performance() {
  const identity = useOutletContext<Me>();
  const { state, data, query } = useData(identity);
  const [group, setGroup] = useState<'model' | 'provider'>('model');
  const [percentile, setPercentile] = useState<Percentile>('p90');
  const models = useMemo(() => {
    const series = data?.model_series ?? [];
    const keys = [...new Set(series.map(item => group === 'model' ? item.model : item.provider))].slice(0, 6);
    const buckets = [...new Set(series.map(item => item.at))].sort();
    const rows = buckets.map(at => Object.fromEntries([['at', at], ...keys.flatMap(key => {
      const hits = series.filter(item => item.at === at && (group === 'model' ? item.model : item.provider) === key);
      return [[key + ':calls', hits.reduce((sum, item) => sum + item.calls, 0)], [key + ':failures', hits.reduce((sum, item) => sum + item.failures, 0)],
        [key + ':latency', hits.length ? Math.max(...hits.map(item => item[percentile] ?? 0)) : null]];
    })]));
    return { keys, rows };
  }, [data, group, percentile]);
  const latencyBy = (dimension: 'model' | 'provider' | 'operator') => (data?.usage_groups ?? []).filter(item => item.dimension === dimension)
    .map(item => ({ label: item.key, value: Math.round(item[percentile] ?? 0) }));
  return <>
    <PageHeader title="Performance" detail="Requests, failures and latency — sliced by model, provider and engine operation so you can tell your code from your provider." />
    <FilterBar identity={identity} state={state} />
    <Problem error={query.error} />
    {!data ? <Loading /> : <div className="grid gap-5">
      <KpiRibbon groups={kpiGroups(data).filter(group => ['Requests', 'Errors', 'Latency'].includes(group.title))} />
      <div className="flex flex-wrap items-center justify-between gap-3"><h2>Requests and errors</h2>
        <Segmented label="Group by" value={group} onChange={setGroup} options={[{ value: 'model', label: 'Group by model' }, { value: 'provider', label: 'Group by provider' }]} /></div>
      <div className="grid gap-5 lg:grid-cols-3">
        <ChartCard title="Requests" chip={state.chip}><TrendLines data={data.series} xKey="at" bucket={data.bucket}
          series={[{ key: 'requests', name: 'Evaluations', color: 'var(--gold-bright)' }, ...(state.source === 'ALL' ? [{ key: 'playground', name: 'Playground', color: 'var(--tyrian)' }] : [])]} area /></ChartCard>
        <ChartCard title="Model calls" chip={state.chip}><TrendLines data={models.rows} xKey="at" bucket={data.bucket}
          series={models.keys.map((key, index) => ({ key: key + ':calls', name: key, color: seriesColors[index]! }))} /></ChartCard>
        <ChartCard title="Error rate" chip={state.chip}><TrendLines data={data.series.map(item => ({ ...item, rate: item.requests ? item.errors / item.requests : 0 }))}
          xKey="at" bucket={data.bucket} format={value => percent(value)} minimumMax={0.05} series={[{ key: 'rate', name: 'Failed safe', color: 'var(--escalate)' }]} /></ChartCard>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3"><h2>Latency</h2>
        <Segmented label="Percentile" value={percentile} onChange={setPercentile} options={percentileOptions} /></div>
      <div className="grid gap-5 lg:grid-cols-3">
        <ChartCard title={`Latency per ${group}`} chip={state.chip}><TrendLines data={models.rows} xKey="at" bucket={data.bucket} format={value => ms(value)}
          series={models.keys.map((key, index) => ({ key: key + ':latency', name: key, color: seriesColors[index]! }))} /></ChartCard>
        <ChartCard title="Decision latency" chip={state.chip}><TrendLines data={data.series} xKey="at" bucket={data.bucket} format={value => ms(value)}
          series={[{ key: 'p50', name: 'p50', color: 'var(--resolve)' }, { key: 'p90', name: 'p90', color: 'var(--gold-bright)' }, { key: 'p99', name: 'p99', color: 'var(--escalate)' }]} /></ChartCard>
        <Panel title="Against the target"><SloGauge value={data.kpis.p50} /></Panel>
      </div>
      <div className="grid gap-5 lg:grid-cols-3">
        <ChartCard title={`Latency per operation · ${percentile}`} height={280}><GroupedBars format={value => ms(value)}
          data={(data.operations ?? []).slice(0, 8).map(item => ({ label: title(item.operator), value: Math.round(item[percentile] ?? 0) }))}
          keys={[{ key: 'value', name: percentile, color: 'var(--sapphire)' }]} /></ChartCard>
        <ChartCard title={`Latency per provider · ${percentile}`} height={280}><GroupedBars format={value => ms(value)} data={latencyBy('provider')}
          keys={[{ key: 'value', name: percentile, color: 'var(--tyrian)' }]} /></ChartCard>
        <ChartCard title="Layer cascade" height={280} caption="Median time each layer adds. L4 is the single model call.">
          {data.layers.length ? <GroupedBars format={value => ms(value)} data={data.layers.map(item => ({ label: `L${item.layer} ${layerNames[item.layer]?.name ?? ''}`, value: Math.round(item.p50) }))}
            keys={[{ key: 'value', name: 'median', color: 'var(--gold-bright)' }]} /> : <NoData />}</ChartCard>
      </div>
      <Panel title="When questions arrive" detail="Evaluations by weekday and hour, in UTC."><Heatmap cells={data.heatmap} /></Panel>
    </div>}
  </>;
}

export function Quality() {
  const identity = useOutletContext<Me>();
  const { state, data, query } = useData(identity);
  return <>
    <PageHeader title="Quality" detail="What people asked, whether the answer delivered what the question required, and what they needed but did not get." />
    <FilterBar identity={identity} state={state} />
    <Problem error={query.error} />
    {!data ? <Loading /> : <div className="grid gap-5">
      <div className="grid gap-5 lg:grid-cols-[1.4fr_1fr]">
        <ChartCard title="Verdicts by question intent" height={Math.max(220, data.intents.length * 34)}>
          <GroupedBars data={data.intents.map(item => ({ label: title(item.intent), resolve: item.resolve, retry: item.retry, escalate: item.escalate }))}
            keys={[{ key: 'resolve', name: 'Resolve', color: 'var(--resolve)' }, { key: 'retry', name: 'Retry', color: 'var(--retry)' }, { key: 'escalate', name: 'Escalate', color: 'var(--escalate)' }]} />
        </ChartCard>
        <Panel title="Tone of the conversation" detail="Serious questions are held to a stricter bar; playful ones can settle without a knowledge check.">
          <div className="grid gap-4">{(['SERIOUS', 'NORMAL', 'FUN'] as const).map(tone => {
            const row = data.tones.find(item => item.tone === tone);
            const total = row?.count ?? 0;
            return <div key={tone}>
              <p className="mb-1 flex justify-between text-sm"><b>{tone === 'FUN' ? 'Playful' : tone === 'SERIOUS' ? 'Serious' : 'Everyday'}</b><span>{compact(total)}</span></p>
              <div className="flex h-3 overflow-hidden rounded-full bg-[var(--surface-sunk)]">
                {total > 0 && (['resolve', 'retry', 'escalate'] as const).map(key => <span key={key} style={{ width: `${row![key] / total * 100}%`,
                  background: decisionMeta[key.toUpperCase() as 'RESOLVE'].color }} title={`${title(key)}: ${row![key]}`} />)}
              </div></div>;
          })}</div>
        </Panel>
      </div>
      <Panel title="What people needed and did not get" detail="Repeated questions that ended unresolved. A question that sometimes resolves with varying answers points to unstable retrieval; one that never resolves points to missing content. They go to different teams.">
        {data.gaps.length ? <div className="overflow-x-auto"><table className="w-full min-w-[640px] text-sm">
          <thead><tr className="text-left text-xs text-[var(--ink-mute)]"><th className="pb-2 font-semibold">Question</th><th className="pb-2 font-semibold">Diagnosis</th>
            <th className="pb-2 text-right font-semibold">Asked</th><th className="pb-2 text-right font-semibold">Unresolved</th><th className="pb-2 text-right font-semibold">Answer variants</th></tr></thead>
          <tbody>{data.gaps.map(gap => <tr key={gap.question} className="border-t border-[var(--line)]">
            <td className="py-2.5 pr-4">{gap.question}</td>
            <td className="py-2.5"><Tag tone={gap.kind === 'KNOWLEDGE_GAP' ? 'escalate' : 'sapphire'}>{gap.kind === 'KNOWLEDGE_GAP' ? 'Never written down' : 'Retrieval unstable'}</Tag></td>
            <td className="py-2.5 text-right tabular-nums">{gap.asked}</td><td className="py-2.5 text-right tabular-nums">{gap.unresolved}</td>
            <td className="py-2.5 text-right tabular-nums">{gap.answerVariants}</td></tr>)}</tbody></table></div>
          : <p className="text-sm text-[var(--ink-mute)]">No question has been asked repeatedly and left unresolved in this window.</p>}
      </Panel>
      <div className="grid gap-5 lg:grid-cols-2">
        <Panel title="Failure reasons" detail="Readable reason codes attached to every decision.">
          <BarList items={data.reasons.slice(0, 12).map(item => ({ key: item.reason, label: title(item.reason), value: item.count,
            color: decisionMeta[item.decision]?.color }))} />
        </Panel>
        <Panel title="Where escalations went" detail="Department and the reason KEEN chose it.">
          <BarList items={data.routing.map(item => ({ key: item.department + item.source, label: <>{item.department} <Tag className="ml-1">{title(item.source.replace('ROUTE_', ''))}</Tag></>,
            value: item.count, color: item.source === 'ROUTE_DEFAULT_FALLBACK' ? 'var(--retry)' : 'var(--sapphire)' }))} empty="No escalations in this window." />
        </Panel>
      </div>
    </div>}
  </>;
}

export function Cost() {
  const identity = useOutletContext<Me>();
  const { state, data, query } = useData(identity);
  const [dimension, setDimension] = useState<'model' | 'agent' | 'operator' | 'provider'>('model');
  return <>
    <PageHeader title="Cost" detail="Tokens and spend per request, model, agent and operation. Playground traffic is shown only when you include it." />
    <FilterBar identity={identity} state={state} />
    <Problem error={query.error} />
    {!data ? <Loading /> : <div className="grid gap-5">
      <KpiRibbon groups={[...kpiGroups(data).filter(group => ['Tokens', 'Cost'].includes(group.title)),
        { title: 'Unit cost', accent: 'var(--gold-bright)', metrics: [
          { label: 'per evaluation', value: usd(data.kpis.totalUsd && data.kpis.requests ? Number(data.kpis.totalUsd) / data.kpis.requests : null) },
          { label: 'model calls', value: compact(data.tokens.calls) }, { label: 'priced calls', value: compact(data.tokens.priced) }] }]} />
      <div className="grid gap-5 lg:grid-cols-2">
        <ChartCard title="Token usage" chip={state.chip} height={260}><TrendLines area data={data.token_series} xKey="at" bucket={data.bucket} format={compact}
          series={[{ key: 'inputTokens', name: 'Input', color: 'var(--sapphire)' }, { key: 'outputTokens', name: 'Output', color: 'var(--gold-bright)' }]} /></ChartCard>
        <ChartCard title="Estimated spend" chip={state.chip} height={260}><TrendLines data={data.series} xKey="at" bucket={data.bucket} format={value => usd(value)}
          series={[{ key: 'cost', name: 'USD', color: 'var(--tyrian)' }]} area /></ChartCard>
      </div>
      <Panel title="Broken down" action={<Segmented label="Dimension" value={dimension} onChange={setDimension}
        options={[{ value: 'model', label: 'Model' }, { value: 'provider', label: 'Provider' }, { value: 'agent', label: 'Agent' }, { value: 'operator', label: 'Operation' }]} />}>
        <BarList format={value => usd(value)} items={data.usage_groups.filter(item => item.dimension === dimension).sort((a, b) => b.cost - a.cost)
          .map(item => ({ key: item.key, label: item.key, value: item.cost, detail: `${compact(item.calls)} calls · ${compact(item.inputTokens)} in / ${compact(item.outputTokens)} out` }))} />
      </Panel>
      <Panel title="Agents" detail="Pass agentId with each evaluation to compare chatbots side by side.">
        {data.agents.length ? <div className="overflow-x-auto"><table className="w-full min-w-[560px] text-sm"><thead><tr className="text-left text-xs text-[var(--ink-mute)]">
          <th className="pb-2">Agent</th><th className="pb-2 text-right">Requests</th><th className="pb-2 text-right">Resolved</th><th className="pb-2 text-right">Escalated</th>
          <th className="pb-2 text-right">p90</th><th className="pb-2 text-right">Cost</th></tr></thead>
          <tbody>{data.agents.map(agent => <tr key={agent.agent} className="border-t border-[var(--line)]"><td className="py-2">{agent.agent}</td>
            <td className="text-right tabular-nums">{compact(agent.requests)}</td><td className="text-right tabular-nums">{percent(ratio(agent.resolve, agent.requests))}</td>
            <td className="text-right tabular-nums">{compact(agent.escalate)}</td><td className="text-right tabular-nums">{ms(agent.p90)}</td>
            <td className="text-right tabular-nums">{usd(agent.cost)}</td></tr>)}</tbody></table></div> : <NoData />}
      </Panel>
      <p className="text-xs text-[var(--ink-mute)]">Costs use the provider’s reported token counts and the pricing version recorded on each call. {number(data.tokens.calls - data.tokens.priced, 0)} calls had no price and are excluded.</p>
    </div>}
  </>;
}
