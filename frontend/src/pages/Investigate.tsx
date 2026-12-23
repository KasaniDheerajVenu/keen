import { useState } from 'react';
import { Link, useNavigate, useOutletContext, useParams, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Search } from 'lucide-react';
import { api, params } from '../lib/api';
import type { InteractionDetail as Detail, InteractionRow, Me } from '../lib/types';
import { date, decisionMeta, ms, title, usd } from '../lib/utils';
import { Button, Empty, Input, PageHeader, Panel, Problem, Segmented, Skeleton, Tag, Verdict } from '../components/ui';
import { VerdictCard } from '../components/VerdictCard';

export function Interactions() {
  const identity = useOutletContext<Me>();
  const navigate = useNavigate();
  const [search, setSearch] = useSearchParams();
  const [text, setText] = useState(search.get('search') ?? '');
  const decision = search.get('decision') ?? '';
  const page = Number(search.get('page') ?? 0);
  const filters = { decision: decision || undefined, search: search.get('search') ?? undefined, agentId: search.get('agent') ?? undefined,
    start: search.get('start') ?? undefined, end: search.get('end') ?? undefined, limit: 25, offset: page * 25,
    includeTicketSummaries: identity.role === 'TENANT_ADMIN' ? 'true' : undefined };
  const list = useQuery({ queryKey: ['interactions', identity.tenantId, filters], queryFn: () => api<InteractionRow[]>('/interactions?' + params(filters)) });
  const set = (key: string, value?: string) => setSearch(current => { const next = new URLSearchParams(current);
    if (value) next.set(key, value); else next.delete(key); if (key !== 'page') next.delete('page'); return next; });
  return <>
    <PageHeader title="Interactions" detail="Every question your assistants answered, with KEEN’s verdict. Open one to see its clauses, reframed retry and the full trace." />
    <div className="mb-5 flex flex-wrap items-center gap-2">
      <form className="relative min-w-[16rem] flex-1" onSubmit={event => { event.preventDefault(); set('search', text.trim() || undefined); }}>
        <Search size={16} className="absolute left-3 top-3 text-[var(--gold)]" />
        <Input value={text} onChange={event => setText(event.target.value)} placeholder="Search question text" className="pl-9" aria-label="Search questions" /></form>
      <Segmented label="Decision" value={(decision || 'ALL') as 'ALL'} onChange={value => set('decision', value === 'ALL' ? undefined : value)}
        options={[{ value: 'ALL', label: 'All' }, { value: 'RESOLVE' as 'ALL', label: 'Resolve' }, { value: 'RETRY' as 'ALL', label: 'Retry' }, { value: 'ESCALATE' as 'ALL', label: 'Escalate' }]} />
      <Input type="date" aria-label="From" value={search.get('start') ?? ''} onChange={event => set('start', event.target.value || undefined)} className="w-auto" />
      <Input type="date" aria-label="To" value={search.get('end') ?? ''} onChange={event => set('end', event.target.value || undefined)} className="w-auto" />
    </div>
    <Problem error={list.error} />
    <Panel bodyClassName="p-0">
      {list.isPending ? <div className="p-5"><Skeleton className="h-64" /></div> : !list.data?.length ? <div className="p-5"><Empty title="No interactions match">
        Send an evaluation from your assistant or try the playground.</Empty></div>
        : <div className="overflow-x-auto"><table className="w-full min-w-[760px] text-sm">
          <thead><tr className="text-left text-xs text-[var(--ink-mute)]">
            <th className="px-5 py-3 font-semibold">Question</th><th className="px-3 py-3 font-semibold">Verdict</th><th className="px-3 py-3 font-semibold">Confidence</th><th className="px-3 py-3 font-semibold">Intent</th>
            <th className="px-3 py-3 font-semibold">Assistant</th><th className="px-3 py-3 text-right font-semibold">Latency</th><th className="px-5 py-3 text-right font-semibold">When</th></tr></thead>
          <tbody>{list.data.map((row, index) => {
            const target = row.id ? '/app/interactions/' + row.id : row.ticket_id ? '/app/tickets/' + row.ticket_id : undefined;
            return <tr key={row.id ?? row.ticket_id ?? index} tabIndex={target ? 0 : undefined} onClick={() => target && navigate(target)}
              onKeyDown={event => event.key === 'Enter' && target && navigate(target)}
              className="cursor-pointer border-t border-[var(--line)] hover:bg-[color-mix(in_oklab,var(--gold)_7%,transparent)]">
              <td className="max-w-[36rem] px-5 py-3"><span className="flex items-center gap-2">
                <i className="h-8 w-1 shrink-0 rounded-full" style={{ background: decisionMeta[row.decision]?.color }} />
                <span className="line-clamp-2">{row.question ?? <i className="text-[var(--ink-mute)]">Escalation summary {row.ticket_number}</i>}</span></span></td>
              <td className="px-3 py-3"><Verdict value={row.decision} /></td>
              <td className="px-3 py-3 tabular-nums">{row.confidence == null ? '—' : Math.round(row.confidence * 100) + '%'}</td>
              <td className="px-3 py-3">{title(row.intent)}</td>
              <td className="px-3 py-3">{row.assistant ?? '—'}{row.agent_id && <span className="block text-xs text-[var(--ink-mute)]">{row.agent_id}</span>}</td>
              <td className="px-3 py-3 text-right tabular-nums">{ms(row.latency_ms)}</td>
              <td className="px-5 py-3 text-right text-xs text-[var(--ink-mute)]">{date(row.created_at)}</td></tr>;
          })}</tbody></table></div>}
    </Panel>
    <div className="mt-4 flex justify-end gap-2">
      <Button size="sm" disabled={page === 0} onClick={() => set('page', String(page - 1))}>Previous</Button>
      <Button size="sm" disabled={(list.data?.length ?? 0) < 25} onClick={() => set('page', String(page + 1))}>Next</Button>
    </div>
  </>;
}

export function InteractionDetail() {
  const identity = useOutletContext<Me>();
  const { interactionId } = useParams();
  const detail = useQuery({ queryKey: ['interaction', identity.tenantId, interactionId], queryFn: () => api<Detail>('/interactions/' + interactionId) });
  const [attempt, setAttempt] = useState<number | null>(null);
  const data = detail.data;
  const current = data?.attempts.find(item => item.attempt === (attempt ?? data.attempts.at(-1)?.attempt));
  return <>
    <Link to="/app/interactions" className="mb-4 inline-flex items-center gap-1 text-sm font-semibold"><ArrowLeft size={15} />Interactions</Link>
    <Problem error={detail.error} />
    {!data ? <Skeleton className="h-96" /> : <>
      <PageHeader title={data.question.length > 140 ? data.question.slice(0, 140) + '…' : data.question}
        detail={<span className="flex flex-wrap gap-2">
          <Tag>{data.assistant}</Tag>{data.agent_id && <Tag tone="sapphire">Agent {data.agent_id}</Tag>}
          {data.external_requester_id && <Tag>Requester {data.external_requester_id}</Tag>}
          <Tag tone="gold">Total cost {usd(data.cumulative_cost?.totalUsd)}</Tag><Tag>{date(data.created_at)}</Tag></span>}
        action={data.ticket_id && <Button variant="ink" asChild><Link to={'/app/tickets/' + data.ticket_id}>Open ticket</Link></Button>} />
      {data.question.length > 140 && <Panel className="mb-5"><p className="whitespace-pre-wrap text-sm">{data.question}</p></Panel>}
      <div className="mb-5 flex flex-wrap items-center gap-3">
        <span className="text-sm font-semibold text-[var(--ink-mute)]">Attempts</span>
        <ol className="flex flex-wrap items-center gap-2">{data.attempts.map((item, index) => <li key={item.attempt} className="flex items-center gap-2">
          {index > 0 && <span className="h-px w-6 bg-[var(--line-strong)]" />}
          <button onClick={() => setAttempt(item.attempt)} aria-pressed={current?.attempt === item.attempt}
            className="flex items-center gap-2 rounded-xl border px-3 py-1.5 text-sm font-semibold"
            style={{ borderColor: current?.attempt === item.attempt ? 'var(--gold)' : 'var(--line)', background: current?.attempt === item.attempt ? 'var(--surface-raised)' : undefined }}>
            <span className="h-2.5 w-2.5 rounded-full" style={{ background: decisionMeta[item.result.decision]?.color }} />
            Attempt {item.attempt + 1}</button></li>)}</ol>
      </div>
      {current && <VerdictCard key={current.attempt} result={current.result} answer={current.answer} />}
      {current?.evidence?.length ? <Panel className="mt-5" title="Evidence supplied with this attempt">
        <ul className="grid gap-2">{current.evidence.map((item, index) => <li key={index} className="rounded-xl bg-[var(--surface-sunk)] p-3 text-sm">
          {item.title && <b className="block">{item.title}</b>}{item.text}</li>)}</ul></Panel> : null}
    </>}
  </>;
}

