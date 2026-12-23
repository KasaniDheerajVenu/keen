import { useState } from 'react';
import { Link, useNavigate, useOutletContext, useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Eye, Search, UserPlus } from 'lucide-react';
import { toast } from 'sonner';
import { api, params } from '../lib/api';
import type { Me, Ticket, TicketDetail as Detail, TicketEvent } from '../lib/types';
import { fillBuckets } from '../lib/utils';
import { compact, date, decisionMeta, ms, number, title } from '../lib/utils';
import { Button, Empty, Field, Input, KeyValue, PageHeader, Panel, Problem, Segmented, Select, Skeleton, Tag, Textarea, Verdict } from '../components/ui';
import { ClauseList, HandoffBrief } from '../components/VerdictCard';
import { BarList, ChartCard, TrendLines, Waterfall } from '../components/charts';

const statusTone = { OPEN: 'escalate', IN_PROGRESS: 'retry', RESOLVED: 'resolve', CLOSED: 'neutral' } as const;
const priorityTone = { CRITICAL: 'escalate', HIGH: 'retry', NORMAL: 'neutral' } as const;
/** Ticket numbers embed a UUID; the first block is enough to recognise one. */
export const shortTicket = (value: string) => value.split('-').slice(0, 2).join('-');
export const StatusTag = ({ value }: { value: string }) => <Tag tone={statusTone[value as keyof typeof statusTone] ?? 'neutral'}>{title(value)}</Tag>;
export const PriorityTag = ({ value }: { value: string }) => <Tag tone={priorityTone[value as keyof typeof priorityTone] ?? 'neutral'}>{title(value)}</Tag>;

/** Ticket queue: organization-wide escalations, one department, or a staff member's assigned work. */
export function TicketQueue({ scope }: { scope: 'organization' | 'department' | 'mine' }) {
  const identity = useOutletContext<Me>();
  const { departmentId } = useParams();
  const navigate = useNavigate();
  const [search, setSearch] = useSearchParams();
  const [text, setText] = useState(search.get('search') ?? '');
  const status = search.get('status') ?? '';
  const filters = { departmentId: scope === 'department' ? departmentId : undefined, status: status || undefined, priority: search.get('priority') ?? undefined,
    search: search.get('search') ?? undefined, limit: 50 };
  const tickets = useQuery({ queryKey: ['tickets', identity.tenantId, scope, filters], refetchInterval: 20_000,
    queryFn: () => api<Ticket[]>('/tickets?' + params(filters)) });
  const department = identity.departments.find(item => item.id === departmentId);
  const set = (key: string, value?: string) => setSearch(current => { const next = new URLSearchParams(current); if (value) next.set(key, value); else next.delete(key); return next; });
  const heading = scope === 'organization' ? 'All escalations' : scope === 'mine' ? (status ? title(status) + ' work' : 'My work') : (department?.name ?? 'Department') + ' tickets';
  return <>
    <PageHeader title={heading} detail={scope === 'organization' ? 'Every escalation across departments, with the full interaction behind it. You can read everything; department managers and assigned staff act on tickets.'
      : scope === 'mine' ? 'Tickets assigned to you. Each arrives with the question, the attempted answers and why KEEN escalated.'
        : 'Escalations routed to this department.'} />
    <div className="mb-5 flex flex-wrap items-center gap-2">
      <form className="relative min-w-[14rem] flex-1" onSubmit={event => { event.preventDefault(); set('search', text.trim() || undefined); }}>
        <Search size={16} className="absolute left-3 top-3 text-[var(--gold)]" /><Input value={text} onChange={event => setText(event.target.value)}
          placeholder="Ticket number or question" className="pl-9" aria-label="Search tickets" /></form>
      {scope !== 'mine' && <Segmented label="Status" value={(status || 'ALL') as 'ALL'} onChange={value => set('status', value === 'ALL' ? undefined : value)}
        options={[{ value: 'ALL', label: 'All' }, { value: 'OPEN' as 'ALL', label: 'Open' }, { value: 'IN_PROGRESS' as 'ALL', label: 'In progress' },
          { value: 'RESOLVED' as 'ALL', label: 'Resolved' }, { value: 'CLOSED' as 'ALL', label: 'Closed' }]} />}
      <Select aria-label="Priority" value={search.get('priority') ?? ''} onChange={event => set('priority', event.target.value || undefined)} className="w-auto">
        <option value="">Any priority</option><option value="CRITICAL">Critical</option><option value="HIGH">High</option><option value="NORMAL">Normal</option></Select>
    </div>
    <Problem error={tickets.error} />
    {tickets.isPending ? <Skeleton className="h-72" /> : !tickets.data?.length ? <Empty title="No tickets here">
      {scope === 'mine' ? 'Nothing is assigned to you right now.' : 'Escalations will appear here as KEEN raises them.'}</Empty>
      : <div className="grid gap-3">{tickets.data.map(ticket => <button key={ticket.id} onClick={() => navigate('/app/tickets/' + ticket.id)}
        className="panel grid gap-3 p-4 text-left transition-transform hover:-translate-y-0.5 md:grid-cols-[auto_1fr_auto]">
        <span className="display text-sm font-semibold text-[var(--gold)]" title={ticket.ticket_number}>{shortTicket(ticket.ticket_number)}</span>
        <span className="min-w-0"><b className="block truncate">{ticket.question ?? ticket.title}</b>
          <span className="text-xs text-[var(--ink-mute)]">{ticket.department ?? ''} · opened {date(ticket.created_at)}{ticket.assignee_name ? ' · ' + ticket.assignee_name : ' · unassigned'}</span></span>
        <span className="flex items-center gap-2"><PriorityTag value={ticket.priority} /><StatusTag value={ticket.status} /></span>
      </button>)}</div>}
  </>;
}

export function TicketDetail() {
  const identity = useOutletContext<Me>();
  const { ticketId } = useParams();
  const client = useQueryClient();
  const detail = useQuery({ queryKey: ['ticket', identity.tenantId, ticketId], queryFn: () => api<Detail>('/tickets/' + ticketId), refetchInterval: 20_000 });
  const events = useQuery({ queryKey: ['ticket-events', identity.tenantId, ticketId], enabled: !!detail.data && !detail.data.content_restricted,
    queryFn: () => api<TicketEvent[]>(`/tickets/${ticketId}/events?limit=100`) });
  const ticket = detail.data;
  const assignees = useQuery({ queryKey: ['assignees', ticket?.department_id], enabled: identity.role === 'DEPARTMENT_ADMIN' && ticket?.access_level === 'MANAGE',
    queryFn: () => api<{ id: string; full_name: string; role: string }[]>(`/departments/${ticket!.department_id}/assignees`) });
  const [note, setNote] = useState('');
  const act = useMutation({
    mutationFn: ({ path, method, body }: { path: string; method: string; body?: object }) =>
      api<Ticket>(`/tickets/${ticketId}/${path}`, { method, body: { version: ticket?.version, ...body } }),
    onSuccess: () => { setNote(''); toast.success('Ticket updated'); void client.invalidateQueries({ queryKey: ['ticket'] });
      void client.invalidateQueries({ queryKey: ['ticket-events'] }); void client.invalidateQueries({ queryKey: ['tickets'] }); },
  });
  const canAct = ticket?.access_level === 'MANAGE' || ticket?.access_level === 'ASSIGNED';
  const back = identity.role === 'STAFF' ? '/app/my-work' : identity.role === 'TENANT_ADMIN' ? '/app/escalations' : `/app/departments/${ticket?.department_id}/tickets`;
  return <>
    <Link to={back} className="mb-4 inline-flex items-center gap-1 text-sm font-semibold"><ArrowLeft size={15} />Back to tickets</Link>
    <Problem error={detail.error ?? act.error} />
    {!ticket ? <Skeleton className="h-96" /> : <>
      <PageHeader title={ticket.title} detail={<span className="flex flex-wrap gap-2"><Tag tone="gold">{shortTicket(ticket.ticket_number)}</Tag><StatusTag value={ticket.status} />
        <PriorityTag value={ticket.priority} /><Tag>{ticket.department}</Tag>{ticket.access_level === 'VIEW' && <Tag tone="sapphire"><Eye size={12} />Read-only for organization administrators</Tag>}</span>}
        action={identity.role !== 'STAFF' && ticket.interaction_id && <Button asChild variant="outline"><Link to={'/app/interactions/' + ticket.interaction_id}>Complete interaction</Link></Button>} />
      <div className="grid gap-5 xl:grid-cols-[1.5fr_1fr]">
        <div className="grid content-start gap-5">
          {ticket.handoff && <div className="@container"><HandoffBrief handoff={ticket.handoff} /></div>}
          <Panel title="What the user asked">
            <p className="whitespace-pre-wrap text-[1.02rem]">{ticket.question}</p>
            <h3 className="mt-5 mb-2 text-sm text-[var(--ink-mute)]">Answer that was escalated</h3>
            <p className="whitespace-pre-wrap rounded-xl bg-[var(--surface-sunk)] p-4 text-sm">{ticket.answer}</p>
          </Panel>
          <Panel title="Why KEEN escalated"><p className="mb-4">{ticket.reason_message}</p>
            <div className="mb-4 flex flex-wrap gap-1">{ticket.reason_codes?.map(code => <Tag key={code}>{title(code)}</Tag>)}</div>
            <ClauseList clauses={ticket.contract_clauses ?? []} /></Panel>
          {ticket.evaluation_history?.length ? <Panel title="Every attempt" detail="The full chain of answers and verdicts before the hand-off.">
            <ol className="grid gap-4">{ticket.evaluation_history.map(item => <li key={item.attempt_number} className="rounded-xl border border-[var(--line)] p-4"
              style={{ borderLeft: `4px solid ${decisionMeta[item.decision].color}` }}>
              <div className="mb-2 flex flex-wrap items-center gap-2"><b>Attempt {item.attempt_number + 1}</b><Verdict value={item.decision} />
                <span className="text-xs text-[var(--ink-mute)]">{ms(item.latency_ms)} · {date(item.created_at)}</span></div>
              <p className="text-sm text-[var(--ink-soft)]">{item.reason_message}</p>
              <details className="mt-2 text-sm"><summary className="cursor-pointer font-semibold">Answer and trace</summary>
                <p className="my-2 whitespace-pre-wrap rounded-lg bg-[var(--surface-sunk)] p-3">{item.answer}</p>
                <Waterfall spans={item.node_trace ?? []} total={item.latency_ms ?? undefined} /></details>
            </li>)}</ol></Panel> : null}
        </div>
        <div className="grid content-start gap-5">
          <Panel title="Details"><KeyValue items={[['Assistant', ticket.assistant], ['Requester', ticket.external_requester_id ?? 'Not supplied'],
            ['Assigned to', ticket.assignee_name ?? (ticket.assigned_to_membership_id ? 'Assigned' : 'Unassigned')], ['Opened', date(ticket.created_at)],
            ['Updated', date(ticket.updated_at)], ['Evidence check', title(ticket.factual_verification)]]} />
            {ticket.resolution_summary && <><h3 className="mt-5 mb-2 text-sm">Resolution</h3><p className="rounded-xl bg-[var(--resolve-soft)] p-3 text-sm">{ticket.resolution_summary}</p></>}
          </Panel>
          {canAct && <Panel title="Act on this ticket">
            <div className="grid gap-3">
              {ticket.access_level === 'MANAGE' && assignees.data && <Field label="Assign to"><Select value={ticket.assigned_to_membership_id ?? ''}
                onChange={event => act.mutate({ path: 'assignment', method: 'PATCH', body: { membershipId: event.target.value || null } })}>
                <option value="">Unassigned</option>{assignees.data.map(person => <option key={person.id} value={person.id}>{person.full_name} ({title(person.role)})</option>)}</Select></Field>}
              <Field label="Note" hint="Required to resolve or reopen. Do not paste confidential values."><Textarea value={note} onChange={event => setNote(event.target.value)} rows={3} /></Field>
              <div className="flex flex-wrap gap-2">
                {ticket.status === 'OPEN' && <Button variant="ink" disabled={act.isPending} onClick={() => act.mutate({ path: 'status', method: 'PATCH' })}>Start work</Button>}
                {ticket.status === 'IN_PROGRESS' && <Button variant="gold" disabled={act.isPending || !note.trim()} onClick={() => act.mutate({ path: 'resolve', method: 'POST', body: { note } })}>Resolve</Button>}
                {ticket.status === 'RESOLVED' && <Button variant="ink" disabled={act.isPending} onClick={() => act.mutate({ path: 'close', method: 'POST' })}>Close</Button>}
                {(ticket.status === 'RESOLVED' || ticket.status === 'CLOSED') && <Button disabled={act.isPending || !note.trim()} onClick={() => act.mutate({ path: 'reopen', method: 'POST', body: { note } })}>Reopen</Button>}
                <Button variant="ghost" disabled={act.isPending || !note.trim()} onClick={() => act.mutate({ path: 'notes', method: 'POST', body: { note } })}>Add note</Button>
              </div>
            </div>
          </Panel>}
          <Panel title="History">{events.data?.length ? <ol className="relative grid gap-4 border-l border-[var(--line-strong)] pl-5">
            {events.data.map(event => <li key={event.id} className="relative text-sm">
              <span className="absolute -left-[25px] top-1 h-2.5 w-2.5 rounded-full [background:var(--gilt)]" />
              <b>{title(event.event_type)}</b> <span className="text-[var(--ink-mute)]">by {event.actor_name ?? title(event.actor_type)} · {date(event.created_at)}</span>
              {event.note && <p className="mt-1 text-[var(--ink-soft)]">{event.note}</p>}</li>)}</ol>
            : <p className="text-sm text-[var(--ink-mute)]">No activity yet.</p>}</Panel>
        </div>
      </div>
    </>}
  </>;
}

type DepartmentAnalytics = { department: { id: string; name: string }; total: number; open: number; in_progress: number; resolved: number; closed: number; closed_in_period?: number;
  critical: number; unassigned: number; created_in_period: number; average_resolution_hours: number | null;
  creation_trend: { day: string; count: number }[]; resolution_trend: { day: string; count: number }[];
  aging: { under_one_day: number; one_to_three_days: number; three_to_seven_days: number; over_seven_days: number };
  reasons: { reason: string; count: number }[]; unresolved_intents: { intent: string | null; count: number }[];
  workload: { membership_id: string; administrator: string; count: number }[] | null; recent: { id: string; title: string; ticket_number: string; status: string }[] };

export function DepartmentOverview() {
  const identity = useOutletContext<Me>();
  const { departmentId } = useParams();
  const analytics = useQuery({ queryKey: ['department-analytics', identity.tenantId, departmentId],
    queryFn: () => api<DepartmentAnalytics>(`/departments/${departmentId}/ticket-analytics`) });
  const data = analytics.data;
  const trend = (() => {
    const days = new Map<string, { at: string; created: number; resolved: number }>();
    for (const row of data?.creation_trend ?? []) days.set(row.day, { at: row.day, created: row.count, resolved: 0 });
    for (const row of data?.resolution_trend ?? []) days.set(row.day, { ...(days.get(row.day) ?? { at: row.day, created: 0, resolved: 0 }), resolved: row.count });
    return [...days.values()].sort((a, b) => a.at.localeCompare(b.at));
  })();
  return <>
    <PageHeader title={data?.department.name ?? 'Department'} detail="Escalations routed here, how fast they close, and what keeps arriving."
      action={<div className="flex gap-2"><Button variant="outline" asChild><Link to={`/app/departments/${departmentId}/board`}>Open board</Link></Button>
        <Button variant="ink" asChild><Link to={`/app/departments/${departmentId}/tickets`}>Open queue</Link></Button></div>} />
    <Problem error={analytics.error} />
    {!data ? <Skeleton className="h-96" /> : <div className="grid gap-5">
      <div className="grid gap-4 sm:grid-cols-4 xl:grid-cols-7">
        {([['Open', data.open, 'var(--escalate)', ''], ['In progress', data.in_progress, 'var(--retry)', ''], ['Resolved', data.resolved, 'var(--resolve)', 'awaiting closure'],
          ['Closed', data.closed, 'var(--ink-soft)', `${number(data.closed_in_period ?? 0)} in the last 30 days`],
          ['Critical open', data.critical, 'var(--escalate)', ''], ['Unassigned', data.unassigned, 'var(--gold)', ''], ['Avg hours to resolve', data.average_resolution_hours, 'var(--sapphire)', '']] as const)
          .map(([label, value, color, note]) => <div key={label} className="panel p-4"><p className="text-xs text-[var(--ink-mute)]">{label}</p>
            <p className="display text-3xl font-semibold" style={{ color }}>{typeof value === 'number' ? number(value) : '—'}</p>
            {note && <p className="mt-0.5 text-[11px] text-[var(--ink-mute)]">{note}</p>}</div>)}
      </div>
      <div className="grid gap-5 lg:grid-cols-[1.6fr_1fr]">
        <ChartCard title="Created and resolved" chip="30d" height={250}><TrendLines data={trend} xKey="at" bucket="day"
          series={[{ key: 'created', name: 'Created', color: 'var(--escalate)' }, { key: 'resolved', name: 'Resolved', color: 'var(--resolve)' }]} /></ChartCard>
        <Panel title="Ageing of open tickets"><BarList items={[['Under a day', data.aging.under_one_day], ['1–3 days', data.aging.one_to_three_days],
          ['3–7 days', data.aging.three_to_seven_days], ['Over a week', data.aging.over_seven_days]].map(([label, value], index) =>
          ({ key: String(label), label, value: Number(value), color: ['var(--resolve)', 'var(--gold-bright)', 'var(--retry)', 'var(--escalate)'][index] }))} /></Panel>
      </div>
      <div className="grid gap-5 lg:grid-cols-3">
        <Panel title="Why tickets arrive"><BarList items={data.reasons.map(item => ({ key: item.reason, label: title(item.reason), value: item.count }))} /></Panel>
        <Panel title="Unresolved topics"><BarList items={data.unresolved_intents.map(item => ({ key: item.intent ?? 'none', label: title(item.intent ?? 'OTHER'), value: item.count,
          color: 'var(--sapphire)' }))} /></Panel>
        <Panel title={data.workload ? 'Workload' : 'Latest tickets'}>{data.workload
          ? <BarList items={data.workload.map(item => ({ key: item.membership_id, label: item.administrator, value: item.count, color: 'var(--tyrian)' }))} empty="Nobody has open assignments." />
          : <ul className="grid gap-2 text-sm">{data.recent.map(item => <li key={item.id}><Link to={'/app/tickets/' + item.id}>{shortTicket(item.ticket_number)}</Link> {item.title}</li>)}</ul>}</Panel>
      </div>
      <p className="text-xs text-[var(--ink-mute)]">{compact(data.created_in_period)} tickets created in the last 30 days.</p>
    </div>}
  </>;
}

type TicketSummary = { total: number; open: number; in_progress: number; resolved: number; closed: number; closed_last_30_days: number;
  resolved_last_30_days: number; critical_active: number; high_active: number; average_resolution_hours: number | null;
  oldest_active_hours: number | null; closed_trend: { day: string; count: number }[] };

/** Staff home: the state of my assigned tickets, including how many I have closed. */
export function StaffOverview() {
  const identity = useOutletContext<Me>();
  const summary = useQuery({ queryKey: ['ticket-summary', identity.tenantId, 'mine'], refetchInterval: 30_000,
    queryFn: () => api<TicketSummary>('/tickets/summary') });
  const next = useQuery({ queryKey: ['tickets', identity.tenantId, 'mine', 'next'], refetchInterval: 30_000,
    queryFn: () => api<Ticket[]>('/tickets?' + params({ active: 'true', limit: 8, sort: 'oldest' })) });
  const data = summary.data;
  const end = new Date().toISOString().slice(0, 10);
  const start = new Date(Date.now() - 29 * 86_400_000).toISOString().slice(0, 10);
  const trend = data ? fillBuckets(data.closed_trend.map(row => ({ at: row.day + 'T00:00:00.000Z', closed: row.count })), 'day', start, end, { closed: 0 }) : [];
  const rank = { CRITICAL: 0, HIGH: 1, NORMAL: 2 } as Record<string, number>;
  return <>
    <PageHeader title={`Hello, ${identity.name?.split(' ')[0] || 'there'}`} detail="Your assigned escalations at a glance."
      action={<div className="flex gap-2"><Button variant="outline" asChild><Link to="/app/my-board">Open board</Link></Button>
        <Button variant="ink" asChild><Link to="/app/my-work">All my tickets</Link></Button></div>} />
    <Problem error={summary.error ?? next.error} />
    {!data ? <Skeleton className="h-80" /> : <div className="grid gap-5">
      <div className="grid gap-4 sm:grid-cols-3 xl:grid-cols-6">
        {([['Open', data.open, 'var(--escalate)', 'not started yet'], ['In progress', data.in_progress, 'var(--retry)', ''],
          ['Resolved', data.resolved, 'var(--resolve)', 'awaiting closure'], ['Closed', data.closed, 'var(--ink-soft)', `${number(data.closed_last_30_days)} in the last 30 days`],
          ['Critical or high', data.critical_active + data.high_active, 'var(--escalate)', 'still open'],
          ['Avg hours to resolve', data.average_resolution_hours, 'var(--sapphire)', data.oldest_active_hours != null ? `oldest open: ${number(data.oldest_active_hours)} h` : '']] as const)
          .map(([label, value, color, note]) => <div key={label} className="panel p-4"><p className="text-xs text-[var(--ink-mute)]">{label}</p>
            <p className="display text-3xl font-semibold" style={{ color }}>{typeof value === 'number' ? number(value) : '—'}</p>
            {note && <p className="mt-0.5 text-[11px] text-[var(--ink-mute)]">{note}</p>}</div>)}
      </div>
      <div className="grid gap-5 lg:grid-cols-[1.4fr_1fr]">
        <ChartCard title="Tickets I closed" chip="30d" height={240}><TrendLines data={trend} xKey="at" bucket="day" area
          series={[{ key: 'closed', name: 'Closed', color: 'var(--resolve)' }]} /></ChartCard>
        <Panel title="Up next" detail="Your open tickets, most urgent first.">
          {!next.data?.length ? <p className="text-sm text-[var(--ink-mute)]">Nothing waiting. Nice work.</p>
            : <ul className="grid gap-2">{[...next.data].sort((a, b) => (rank[a.priority] ?? 3) - (rank[b.priority] ?? 3)).map(ticket =>
              <li key={ticket.id}><Link to={'/app/tickets/' + ticket.id} className="flex items-center gap-3 rounded-xl border border-[var(--line)] p-3 text-sm no-underline hover:bg-[var(--surface-sunk)]">
                <PriorityTag value={ticket.priority} /><span className="min-w-0 flex-1 truncate">{ticket.question ?? ticket.title}</span><StatusTag value={ticket.status} /></Link></li>)}</ul>}
        </Panel>
      </div>
    </div>}
  </>;
}

export function StaffInvite() {
  const identity = useOutletContext<Me>();
  const { departmentId } = useParams();
  const department = identity.departments.find(item => item.id === departmentId);
  const [email, setEmail] = useState('');
  const [fullName, setFullName] = useState('');
  const invite = useMutation({ mutationFn: () => api<{ membershipId: string; activationToken: string }>(`/departments/${departmentId}/staff`,
    { method: 'POST', body: { email, fullName } }), onSuccess: () => { setEmail(''); setFullName(''); } });
  return <>
    <PageHeader title={`Invite staff to ${department?.name ?? 'department'}`} detail="Staff see only tickets assigned to them. Share the one-time activation token through a secure channel." />
    <div className="grid max-w-3xl gap-5">
      <Panel><form className="grid gap-4 sm:grid-cols-2" onSubmit={event => { event.preventDefault(); invite.mutate(); }}>
        <Field label="Full name"><Input value={fullName} onChange={event => setFullName(event.target.value)} required /></Field>
        <Field label="Email"><Input type="email" value={email} onChange={event => setEmail(event.target.value)} required /></Field>
        <Button variant="gold" type="submit" disabled={invite.isPending} className="sm:col-span-2 justify-self-start"><UserPlus size={16} />Send invitation</Button>
      </form></Panel>
      <Problem error={invite.error} />
      {invite.data && <Panel title="Invitation created" detail="This token is shown once. The person uses it on the activation page to set a password.">
        <code className="block break-all rounded-xl bg-[var(--surface-sunk)] p-4 font-mono text-sm">{invite.data.activationToken}</code></Panel>}
    </div>
  </>;
}
