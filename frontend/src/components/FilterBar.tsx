import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { Clock3 } from 'lucide-react';
import { api, params } from '../lib/api';
import type { Assistant, Me, Observatory, Source } from '../lib/types';
import { Segmented, Select } from './ui';

export const ranges = [
  { value: '15m', label: 'Last 15 minutes', minutes: 15 }, { value: '1h', label: 'Last hour', minutes: 60 },
  { value: '4h', label: 'Last 4 hours', minutes: 240 }, { value: '12h', label: 'Last 12 hours', minutes: 720 },
  { value: '1d', label: 'Last day', minutes: 1440 }, { value: '2d', label: 'Last 2 days', minutes: 2880 },
  { value: '8d', label: 'Last 8 days', days: 8 }, { value: '30d', label: 'Last 30 days', days: 30 }, { value: '90d', label: 'Last 90 days', days: 90 },
] as const;

/** Observatory filters live in the URL so every view can be shared and bookmarked. */
export function useObservatory(identity: Me, extra: Record<string, string | undefined> = {}) {
  const [search, setSearch] = useSearchParams();
  const range = ranges.find(item => item.value === search.get('range')) ?? ranges[6];
  const source = (['LIVE', 'PLAYGROUND', 'ALL'].includes(search.get('source') ?? '') ? search.get('source') : 'LIVE') as Source;
  const assistantId = search.get('assistant') ?? undefined;
  const agentId = search.get('agent') ?? undefined;
  const today = new Date();
  const start = 'days' in range ? new Date(today.getTime() - (range.days - 1) * 86400000).toISOString().slice(0, 10)
    : new Date(today.getTime() - range.minutes * 60000).toISOString().slice(0, 10);
  const query = { source, start, end: today.toISOString().slice(0, 10), minutes: 'minutes' in range ? range.minutes : undefined,
    assistantId, agentId, ...extra };
  const data = useQuery({ queryKey: ['observatory', identity.tenantId, query], refetchInterval: 'minutes' in range && range.minutes <= 240 ? 20_000 : 60_000,
    queryFn: () => api<Observatory>('/analytics/observatory?' + params(query)) });
  const set = (key: string, value?: string) => setSearch(current => { const next = new URLSearchParams(current);
    if (value) next.set(key, value); else next.delete(key); return next; }, { replace: true });
  return { data, range, source, assistantId, agentId, set, chip: range.value };
}

export function FilterBar({ identity, state, showSource = true }: { identity: Me; state: ReturnType<typeof useObservatory>; showSource?: boolean }) {
  const tenantAdmin = identity.role === 'TENANT_ADMIN';
  const assistants = useQuery({ queryKey: ['assistants', identity.tenantId], enabled: tenantAdmin, queryFn: () => api<Assistant[]>('/assistants?' + params({ limit: 100 })) });
  return <div className="mb-5 flex flex-wrap items-center gap-2">
    <label className="relative flex items-center"><Clock3 size={15} className="pointer-events-none absolute left-3 text-[var(--gold)]" />
      <span className="sr-only">Time range</span>
      <Select value={state.range.value} onChange={event => state.set('range', event.target.value)} className="w-auto pl-9 font-semibold">
        {ranges.map(range => <option key={range.value} value={range.value}>{range.label}</option>)}</Select></label>
    {tenantAdmin && <Select aria-label="Assistant" value={state.assistantId ?? ''} onChange={event => state.set('assistant', event.target.value || undefined)} className="w-auto">
      <option value="">All assistants</option>{assistants.data?.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</Select>}
    {state.data.data?.agents && state.data.data.agents.length > 1 && <Select aria-label="Agent" value={state.agentId ?? ''}
      onChange={event => state.set('agent', event.target.value || undefined)} className="w-auto">
      <option value="">All agents</option>{state.data.data.agents.filter(item => item.agent !== 'unattributed').map(item =>
        <option key={item.agent} value={item.agent}>{item.agent}</option>)}</Select>}
    {showSource && tenantAdmin && <Segmented label="Traffic source" value={state.source} onChange={value => state.set('source', value === 'LIVE' ? undefined : value)}
      options={[{ value: 'LIVE', label: 'Live' }, { value: 'PLAYGROUND', label: 'Playground' }, { value: 'ALL', label: 'All' }]} />}
    {state.data.isFetching && <span className="text-xs text-[var(--ink-mute)]">Refreshing…</span>}
  </div>;
}
