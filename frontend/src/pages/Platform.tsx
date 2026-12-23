import { useRef, useState } from 'react';
import { useOutletContext } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, Plus } from 'lucide-react';
import { toast } from 'sonner';
import { api, params } from '../lib/api';
import type { Me, Tenant } from '../lib/types';
import { date, title } from '../lib/utils';
import { Button, Drawer, Field, Input, PageHeader, Panel, Problem, Skeleton, Tag } from '../components/ui';
import { ForgeView } from '../components/three';
import type { ForgeField } from '../components/three/OrgForge';

type Metrics = { metrics: { tenants: number; activeTenants: number; suspendedTenants: number; assistants: number } | null };

export function Command() {
  const identity = useOutletContext<Me>();
  const client = useQueryClient();
  const metrics = useQuery({ queryKey: ['platform-metrics'], queryFn: () => api<Metrics>('/analytics/overview') });
  const tenants = useQuery({ queryKey: ['tenants'], queryFn: () => api<Tenant[]>('/tenants?' + params({ limit: 100 })) });
  const m = metrics.data?.metrics;
  const [form, setForm] = useState({ name: '', slug: '', fullName: '', email: '' });
  const [launches, setLaunches] = useState(0);
  const [created, setCreated] = useState<{ name: string; token: string | null } | null>(null);
  const inputs = useRef<Partial<Record<ForgeField, HTMLInputElement | null>>>({});
  const create = useMutation({ mutationFn: () => api<{ activationToken: string | null }>('/tenants', { method: 'POST',
    body: { name: form.name.trim(), slug: form.slug, administrator: { fullName: form.fullName.trim(), email: form.email.trim() } } }),
    onSuccess: result => {
      setLaunches(count => count + 1);
      setCreated({ name: form.name.trim(), token: result.activationToken });
      setForm({ name: '', slug: '', fullName: '', email: '' });
      void client.invalidateQueries({ queryKey: ['tenants'] });
      void client.invalidateQueries({ queryKey: ['platform-metrics'] });
    } });
  const filled = { name: form.name.trim().length >= 2, slug: form.slug.length >= 2 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(form.slug),
    fullName: form.fullName.trim().length >= 2, email: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim()) };
  const steps = Object.values(filled).filter(Boolean).length;
  return <>
    <PageHeader title="Platform command" detail={`Signed in as ${identity.name}. Organization data stays inside each tenant; this view shows only platform-wide counts.`} />
    <Problem error={metrics.error} />
    <div className="mb-5 grid grid-cols-2 gap-4 md:grid-cols-4">
      {([['Organizations', m?.tenants], ['Active', m?.activeTenants], ['Suspended', m?.suspendedTenants], ['Assistants connected', m?.assistants]] as const).map(([label, value]) =>
        <div key={label} className="panel px-5 py-4"><p className="text-sm text-[var(--ink-mute)]">{label}</p><p className="display mt-1 text-4xl font-semibold">{value ?? '—'}</p></div>)}
    </div>
    <div className="grid gap-5 lg:grid-cols-[1.35fr_1fr]">
      <Panel title="Create an organization" detail="Each detail you add raises the next level. Drag to look around; click a level to edit it. Existing organizations stand on the outer ring.">
        <ForgeView filled={filled} tenants={tenants.data ?? []} launches={launches} onPick={field => inputs.current[field]?.focus()} />
      </Panel>
      <Panel className="self-start" title="Details" detail={`${steps} of 4 added`}>
        <form className="grid gap-4" onSubmit={event => { event.preventDefault(); create.mutate(); }}>
          <Problem error={create.error} />
          <Field label="Organization name"><Input ref={node => { inputs.current.name = node; }} value={form.name} required maxLength={120}
            onChange={event => setForm({ ...form, name: event.target.value })} /></Field>
          <Field label="Address" hint="Lowercase letters, numbers and hyphens, for example northwind-health.">
            <Input ref={node => { inputs.current.slug = node; }} value={form.slug} required pattern="[a-z0-9]+(-[a-z0-9]+)*"
              onChange={event => setForm({ ...form, slug: event.target.value.toLowerCase() })} /></Field>
          <Field label="First administrator name"><Input ref={node => { inputs.current.fullName = node; }} value={form.fullName} required
            onChange={event => setForm({ ...form, fullName: event.target.value })} /></Field>
          <Field label="First administrator email"><Input ref={node => { inputs.current.email = node; }} type="email" value={form.email} required
            onChange={event => setForm({ ...form, email: event.target.value })} /></Field>
          <Button variant="gold" type="submit" disabled={create.isPending || steps < 4}>{create.isPending ? 'Creating…' : 'Create organization'}</Button>
          {created && <div className="rounded-xl border border-[var(--gold)] p-4 text-sm">
            <p className="mb-2 font-semibold">{created.name} is ready, with HR and Safety departments.</p>
            {created.token ? <>
              <p className="mb-2 text-[var(--ink-soft)]">Share this one-time activation token with the administrator.</p>
              <div className="flex gap-2"><code className="flex-1 break-all rounded-lg bg-[var(--surface-sunk)] p-2 font-mono text-xs">{created.token}</code>
                <Button size="sm" type="button" aria-label="Copy activation token" onClick={() => void navigator.clipboard?.writeText(created.token!).then(() => toast.success('Copied'))}><Copy size={14} /></Button></div></>
              : <p className="text-[var(--ink-soft)]">The administrator already has an account and can switch to this organization.</p>}
          </div>}
        </form>
      </Panel>
    </div>
  </>;
}

export function Infrastructure() {
  const live = useQuery({ queryKey: ['health-live'], refetchInterval: 15_000, queryFn: async () => { const started = performance.now();
    const response = await fetch('/health/live'); return { ok: response.ok, ms: performance.now() - started, body: await response.json().catch(() => ({})) as { apiRevision?: string } }; } });
  const ready = useQuery({ queryKey: ['health-ready'], refetchInterval: 15_000, queryFn: async () => { const started = performance.now();
    const response = await fetch('/health/ready'); return { ok: response.ok, ms: performance.now() - started }; } });
  const rows = [['API process', live.data?.ok, live.data?.ms], ['PostgreSQL', ready.data?.ok, ready.data?.ms]] as const;
  return <>
    <PageHeader title="Infrastructure" detail="Liveness and readiness of the KEEN API and its database, refreshed every 15 seconds." />
    <div className="grid gap-4 md:grid-cols-2">{rows.map(([label, ok, latency]) => <Panel key={label} title={label}>
      <p className="display text-3xl font-semibold" style={{ color: ok === undefined ? 'var(--ink-mute)' : ok ? 'var(--resolve)' : 'var(--escalate)' }}>
        {ok === undefined ? 'Checking…' : ok ? 'Healthy' : 'Unavailable'}</p>
      <p className="text-sm text-[var(--ink-mute)]">Round trip {latency ? Math.round(latency) + ' ms' : '—'}</p></Panel>)}</div>
    {live.data?.body.apiRevision && <p className="mt-4 text-sm text-[var(--ink-mute)]">API revision {live.data.body.apiRevision}</p>}
  </>;
}

export function Organizations() {
  const client = useQueryClient();
  const tenants = useQuery({ queryKey: ['tenants'], queryFn: () => api<Tenant[]>('/tenants?' + params({ limit: 100 })) });
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState({ name: '', slug: '', fullName: '', email: '' });
  const create = useMutation({ mutationFn: () => api<{ activationToken: string | null }>('/tenants', { method: 'POST',
    body: { name: form.name, slug: form.slug, administrator: { fullName: form.fullName, email: form.email } } }),
    onSuccess: () => void client.invalidateQueries({ queryKey: ['tenants'] }) });
  const status = useMutation({ mutationFn: (tenant: Tenant) => api(`/tenants/${tenant.id}`, { method: 'PATCH',
    body: { version: tenant.config_version, status: tenant.status === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE' } }),
    onSuccess: () => void client.invalidateQueries({ queryKey: ['tenants'] }) });
  return <>
    <PageHeader title="Organizations" detail="Each organization gets isolated data, its own departments (HR default and a safety destination are created automatically) and its first administrator."
      action={<Button variant="gold" onClick={() => { setCreating(true); create.reset(); }}><Plus size={16} />New organization</Button>} />
    <Problem error={tenants.error ?? status.error} />
    {tenants.isPending ? <Skeleton className="h-60" /> : <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">{tenants.data?.map(tenant => <article key={tenant.id} className="panel p-5">
      <div className="flex items-start justify-between gap-2"><div><h3 className="text-lg">{tenant.name}</h3><p className="text-xs text-[var(--ink-mute)]">{tenant.slug}</p></div>
        <Tag tone={tenant.status === 'ACTIVE' ? 'resolve' : 'escalate'}>{title(tenant.status)}</Tag></div>
      <p className="mt-3 text-xs text-[var(--ink-mute)]">Created {date(tenant.created_at)} · configuration v{tenant.config_version}</p>
      <Button size="sm" className="mt-4" variant={tenant.status === 'ACTIVE' ? 'ghost' : 'ink'} onClick={() => status.mutate(tenant)}>
        {tenant.status === 'ACTIVE' ? 'Suspend' : 'Reactivate'}</Button></article>)}</div>}
    <Drawer open={creating} onClose={() => setCreating(false)} title="New organization">
      <form className="grid gap-4" onSubmit={event => { event.preventDefault(); create.mutate(); }}>
        <Problem error={create.error} />
        <Field label="Organization name"><Input value={form.name} onChange={event => setForm({ ...form, name: event.target.value })} required /></Field>
        <Field label="Slug" hint="Lowercase letters, numbers and hyphens."><Input value={form.slug} onChange={event => setForm({ ...form, slug: event.target.value })} required /></Field>
        <Field label="First administrator name"><Input value={form.fullName} onChange={event => setForm({ ...form, fullName: event.target.value })} required /></Field>
        <Field label="First administrator email"><Input type="email" value={form.email} onChange={event => setForm({ ...form, email: event.target.value })} required /></Field>
        <Button variant="gold" type="submit" disabled={create.isPending}>Create organization</Button>
        {create.data && <div className="rounded-xl border border-[var(--gold)] p-4 text-sm">{create.data.activationToken ? <>
          <p className="mb-2 font-semibold">Share this one-time activation token with the administrator.</p>
          <div className="flex gap-2"><code className="flex-1 break-all rounded-lg bg-[var(--surface-sunk)] p-2 font-mono text-xs">{create.data.activationToken}</code>
            <Button size="sm" type="button" onClick={() => void navigator.clipboard?.writeText(create.data!.activationToken!).then(() => toast.success('Copied'))}><Copy size={14} /></Button></div></>
          : 'The administrator already has an account and can switch to this organization.'}</div>}
      </form>
    </Drawer>
  </>;
}
