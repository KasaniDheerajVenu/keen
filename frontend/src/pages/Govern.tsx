import { useEffect, useState } from 'react';
import { useOutletContext } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, KeyRound, Plus, RotateCw, ShieldAlert, Star } from 'lucide-react';
import { toast } from 'sonner';
import { api, params } from '../lib/api';
import type { Access, Admin, Assistant, Credential, Department, Me, Settings, Tenant } from '../lib/types';
import { date, title } from '../lib/utils';
import { Button, Drawer, Empty, Field, Input, PageHeader, Panel, Problem, Select, Skeleton, Tag, Textarea } from '../components/ui';

const copy = (text: string) => void navigator.clipboard?.writeText(text).then(() => toast.success('Copied'));
function useInvalidate() { const client = useQueryClient(); return (...keys: string[]) => keys.forEach(key => void client.invalidateQueries({ queryKey: [key] })); }

export function Assistants() {
  const identity = useOutletContext<Me>();
  const invalidate = useInvalidate();
  const assistants = useQuery({ queryKey: ['assistants', identity.tenantId], queryFn: () => api<Assistant[]>('/assistants?' + params({ limit: 100 })) });
  const [selected, setSelected] = useState<Assistant | null>(null);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState({ code: '', name: '', description: '' });
  const create = useMutation({ mutationFn: () => api('/assistants', { method: 'POST', body: { ...form, description: form.description || undefined } }),
    onSuccess: () => { setCreating(false); setForm({ code: '', name: '', description: '' }); invalidate('assistants'); toast.success('Assistant registered'); } });
  const toggle = useMutation({ mutationFn: (assistant: Assistant) => api(`/assistants/${assistant.id}`, { method: 'PATCH',
    body: { status: assistant.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE' } }), onSuccess: () => invalidate('assistants') });
  return <>
    <PageHeader title="Assistants & keys" detail="Register each chatbot that calls KEEN — customer support, HR, IT, finance — and issue it a scoped key."
      action={<Button variant="gold" onClick={() => setCreating(true)}><Plus size={16} />Register assistant</Button>} />
    <Problem error={assistants.error ?? toggle.error} />
    {assistants.isPending ? <Skeleton className="h-60" /> : !assistants.data?.length ? <Empty title="No assistants yet" action={<Button variant="gold" onClick={() => setCreating(true)}>Register your first assistant</Button>}>
      Each assistant gets its own keys, so you can rotate or revoke one chatbot without touching the others.</Empty>
      : <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">{assistants.data.map(assistant => <article key={assistant.id} className="panel p-5">
        <div className="flex items-start justify-between gap-3"><div><h3 className="text-lg">{assistant.name}</h3><p className="text-xs text-[var(--ink-mute)]">{assistant.code}</p></div>
          <Tag tone={assistant.status === 'ACTIVE' ? 'resolve' : 'neutral'}>{title(assistant.status)}</Tag></div>
        <p className="mt-3 min-h-10 text-sm text-[var(--ink-soft)]">{assistant.description || 'No description.'}</p>
        <div className="mt-4 flex gap-2"><Button size="sm" variant="ink" onClick={() => setSelected(assistant)}><KeyRound size={14} />Keys</Button>
          <Button size="sm" variant="ghost" onClick={() => toggle.mutate(assistant)}>{assistant.status === 'ACTIVE' ? 'Disable' : 'Enable'}</Button></div>
      </article>)}</div>}
    <Drawer open={creating} onClose={() => setCreating(false)} title="Register assistant">
      <form className="grid gap-4" onSubmit={event => { event.preventDefault(); create.mutate(); }}>
        <Problem error={create.error} />
        <Field label="Name"><Input value={form.name} onChange={event => setForm({ ...form, name: event.target.value })} required placeholder="Customer support bot" /></Field>
        <Field label="Code" hint="Letters, numbers, - and _. Starts with a letter."><Input value={form.code} onChange={event => setForm({ ...form, code: event.target.value })} required placeholder="support-bot" /></Field>
        <Field label="Description"><Textarea value={form.description} onChange={event => setForm({ ...form, description: event.target.value })} /></Field>
        <Button variant="gold" type="submit" disabled={create.isPending}>Register assistant</Button>
      </form>
    </Drawer>
    {selected && <KeysDrawer assistant={selected} onClose={() => setSelected(null)} />}
  </>;
}

function KeysDrawer({ assistant, onClose }: { assistant: Assistant; onClose: () => void }) {
  const invalidate = useInvalidate();
  const keys = useQuery({ queryKey: ['credentials', assistant.id], queryFn: () => api<Credential[]>(`/assistants/${assistant.id}/credentials`) });
  const [issued, setIssued] = useState<string>();
  const [days, setDays] = useState(90);
  const issue = useMutation({ mutationFn: (rotate?: string) => api<{ apiKey: string }>(`/assistants/${assistant.id}/credentials`, { method: 'POST',
    body: { scopes: ['evaluation:create'], expiresInDays: days, ...(rotate ? { rotateCredentialId: rotate } : {}) } }),
    onSuccess: result => { setIssued(result.apiKey); invalidate('credentials'); } });
  const revoke = useMutation({ mutationFn: (id: string) => api(`/credentials/${id}/revoke`, { method: 'POST' }), onSuccess: () => invalidate('credentials') });
  return <Drawer open onClose={onClose} title={`${assistant.name} keys`}>
    <Problem error={keys.error ?? issue.error ?? revoke.error} />
    <div className="mb-5 flex items-end gap-2"><Field label="Expires in (days)" className="w-40"><Input type="number" min={1} max={365} value={days} onChange={event => setDays(Number(event.target.value))} /></Field>
      <Button variant="gold" onClick={() => issue.mutate(undefined)} disabled={issue.isPending}><Plus size={15} />Issue key</Button></div>
    {issued && <div className="mb-5 rounded-xl border border-[var(--gold)] bg-[color-mix(in_oklab,var(--gold)_12%,var(--surface))] p-4">
      <p className="mb-2 flex items-center gap-2 text-sm font-semibold"><ShieldAlert size={16} />Copy this key now. It will not be shown again.</p>
      <div className="flex gap-2"><code className="flex-1 break-all rounded-lg bg-[var(--surface-sunk)] p-2 font-mono text-xs">{issued}</code>
        <Button size="sm" onClick={() => copy(issued)}><Copy size={14} /></Button></div></div>}
    <ul className="grid gap-2">{keys.data?.map(key => <li key={key.id} className="rounded-xl border border-[var(--line)] p-3 text-sm">
      <div className="flex items-center justify-between gap-2"><code className="font-mono">{key.key_prefix}…</code><Tag tone={key.status === 'ACTIVE' ? 'resolve' : 'neutral'}>{title(key.status)}</Tag></div>
      <p className="mt-1 text-xs text-[var(--ink-mute)]">Created {date(key.created_at)} · expires {date(key.expires_at)} · last used {date(key.last_used_at)}</p>
      {key.status === 'ACTIVE' && <div className="mt-2 flex gap-2"><Button size="sm" onClick={() => issue.mutate(key.id)}><RotateCw size={13} />Rotate</Button>
        <Button size="sm" variant="ghost" onClick={() => revoke.mutate(key.id)}>Revoke</Button></div>}</li>)}</ul>
  </Drawer>;
}

export function Administrators() {
  const identity = useOutletContext<Me>();
  const invalidate = useInvalidate();
  const admins = useQuery({ queryKey: ['admins', identity.tenantId], queryFn: () => api<Admin[]>('/admins?' + params({ limit: 100 })) });
  const departments = useQuery({ queryKey: ['departments', identity.tenantId], queryFn: () => api<Department[]>('/departments') });
  const [inviting, setInviting] = useState(false);
  const [form, setForm] = useState({ fullName: '', email: '', role: 'DEPARTMENT_ADMIN', departmentId: '' });
  const [token, setToken] = useState<string | null>();
  const [editing, setEditing] = useState<Admin | null>(null);
  const invite = useMutation({ mutationFn: () => api<{ activationToken: string | null }>('/admins', { method: 'POST',
    body: { fullName: form.fullName, email: form.email, role: form.role, ...(form.role === 'DEPARTMENT_ADMIN' && form.departmentId ? { departmentId: form.departmentId } : {}) } }),
    onSuccess: result => { setToken(result.activationToken); invalidate('admins'); } });
  const update = useMutation({ mutationFn: ({ admin, body }: { admin: Admin; body: object }) => api(`/admins/${admin.id}`, { method: 'PATCH', body: { version: admin.version, ...body } }),
    onSuccess: () => invalidate('admins') });
  const deptName = (id: string) => departments.data?.find(item => item.id === id)?.name ?? 'Department';
  return <>
    <PageHeader title="Administrators" detail="Organization admins see everything. Department admins manage their departments’ tickets and invite staff."
      action={<Button variant="gold" onClick={() => { setInviting(true); setToken(undefined); }}><Plus size={16} />Invite administrator</Button>} />
    <Problem error={admins.error ?? update.error} />
    <Panel bodyClassName="p-0">{admins.isPending ? <div className="p-5"><Skeleton /></div> : <div className="overflow-x-auto"><table className="w-full min-w-[720px] text-sm">
      <thead><tr className="text-left text-xs text-[var(--ink-mute)]"><th className="px-5 py-3">Person</th><th className="px-3 py-3">Role</th><th className="px-3 py-3">Departments</th><th className="px-3 py-3">Status</th><th className="px-5 py-3" /></tr></thead>
      <tbody>{admins.data?.map(admin => <tr key={admin.id} className="border-t border-[var(--line)]">
        <td className="px-5 py-3"><b className="block">{admin.full_name}</b><span className="text-xs text-[var(--ink-mute)]">{admin.email}</span></td>
        <td className="px-3 py-3">{title(admin.role)}</td>
        <td className="px-3 py-3"><span className="flex flex-wrap gap-1">{admin.grants.map(grant => <Tag key={grant.departmentId} tone={grant.access === 'MANAGE' ? 'gold' : 'neutral'}>
          {deptName(grant.departmentId)} · {title(grant.access)}</Tag>)}{!admin.grants.length && <span className="text-[var(--ink-mute)]">{admin.role === 'TENANT_ADMIN' ? 'All' : 'None'}</span>}</span></td>
        <td className="px-3 py-3"><Tag tone={admin.status === 'ACTIVE' ? 'resolve' : 'neutral'}>{title(admin.account_status === 'INVITED' ? 'INVITED' : admin.status)}</Tag></td>
        <td className="px-5 py-3 text-right">{admin.role !== 'STAFF' && <Button size="sm" variant="ghost" onClick={() => setEditing(admin)}>Departments</Button>}
          {admin.status === 'ACTIVE' && <Button size="sm" variant="ghost" onClick={() => update.mutate({ admin, body: { status: 'REVOKED' } })}>Revoke</Button>}</td>
      </tr>)}</tbody></table></div>}</Panel>
    <Drawer open={inviting} onClose={() => setInviting(false)} title="Invite administrator">
      <form className="grid gap-4" onSubmit={event => { event.preventDefault(); invite.mutate(); }}>
        <Problem error={invite.error} />
        <Field label="Full name"><Input value={form.fullName} onChange={event => setForm({ ...form, fullName: event.target.value })} required /></Field>
        <Field label="Email"><Input type="email" value={form.email} onChange={event => setForm({ ...form, email: event.target.value })} required /></Field>
        <Field label="Role"><Select value={form.role} onChange={event => setForm({ ...form, role: event.target.value })}>
          <option value="DEPARTMENT_ADMIN">Department administrator</option><option value="TENANT_ADMIN">Organization administrator</option></Select></Field>
        {form.role === 'DEPARTMENT_ADMIN' && <Field label="Manages department"><Select value={form.departmentId} onChange={event => setForm({ ...form, departmentId: event.target.value })}>
          <option value="">Choose later</option>{departments.data?.filter(item => item.is_active).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</Select></Field>}
        <Button variant="gold" type="submit" disabled={invite.isPending}>Send invitation</Button>
        {token !== undefined && <div className="rounded-xl border border-[var(--gold)] p-4 text-sm">{token ? <>
          <p className="mb-2 font-semibold">Share this one-time activation token securely.</p>
          <div className="flex gap-2"><code className="flex-1 break-all rounded-lg bg-[var(--surface-sunk)] p-2 font-mono text-xs">{token}</code><Button size="sm" type="button" onClick={() => copy(token)}><Copy size={14} /></Button></div></>
          : 'This person already has a KEEN account; they can switch to this organization after signing in.'}</div>}
      </form>
    </Drawer>
    {editing && <GrantsDrawer admin={editing} departments={departments.data ?? []} onClose={() => setEditing(null)} />}
  </>;
}

function GrantsDrawer({ admin, departments, onClose }: { admin: Admin; departments: Department[]; onClose: () => void }) {
  const invalidate = useInvalidate();
  const [grants, setGrants] = useState<Record<string, Access | ''>>(() => Object.fromEntries(admin.grants.map(grant => [grant.departmentId, grant.access])));
  const save = useMutation({ mutationFn: () => api(`/admins/${admin.id}/department-grants`, { method: 'PUT', body: { version: admin.version,
    grants: Object.entries(grants).filter(([, access]) => access).map(([departmentId, access]) => ({ departmentId, access })) } }),
    onSuccess: () => { invalidate('admins'); toast.success('Access saved'); onClose(); } });
  return <Drawer open onClose={onClose} title={`${admin.full_name} — departments`}>
    <Problem error={save.error} />
    <ul className="grid gap-2">{departments.filter(item => item.is_active).map(item => <li key={item.id} className="flex items-center justify-between gap-3 rounded-xl border border-[var(--line)] p-3">
      <span><b>{item.name}</b>{item.is_sensitive && <Tag className="ml-2" tone="tyrian">Sensitive</Tag>}</span>
      <Select value={grants[item.id] ?? ''} className="w-36" onChange={event => setGrants({ ...grants, [item.id]: event.target.value as Access | '' })}>
        <option value="">No access</option><option value="VIEW">View</option><option value="MANAGE">Manage</option></Select></li>)}</ul>
    <Button variant="gold" className="mt-5" onClick={() => save.mutate()} disabled={save.isPending}>Save access</Button>
  </Drawer>;
}

function useTenant(identity: Me) {
  return useQuery({ queryKey: ['tenant', identity.tenantId], queryFn: async () => (await api<Tenant[]>('/tenants')).find(item => item.id === identity.tenantId)! });
}

export function Departments() {
  const identity = useOutletContext<Me>();
  const invalidate = useInvalidate();
  const departments = useQuery({ queryKey: ['departments', identity.tenantId], queryFn: () => api<Department[]>('/departments') });
  const tenant = useTenant(identity);
  const [editing, setEditing] = useState<Partial<Department> | null>(null);
  const save = useMutation({ mutationFn: (department: Partial<Department>) => department.id
    ? api(`/departments/${department.id}`, { method: 'PATCH', body: { name: department.name, code: department.code, description: department.description ?? '',
      isSensitive: department.is_sensitive, isActive: department.is_active } })
    : api('/departments', { method: 'POST', body: { name: department.name, code: department.code, description: department.description || undefined, isSensitive: department.is_sensitive ?? false } }),
    onSuccess: () => { setEditing(null); invalidate('departments'); toast.success('Department saved'); } });
  const designate = useMutation({ mutationFn: (body: object) => api(`/tenants/${identity.tenantId}`, { method: 'PATCH', body: { version: tenant.data!.config_version, ...body } }),
    onSuccess: () => { invalidate('departments', 'tenant'); toast.success('Routing updated'); } });
  return <>
    <PageHeader title="Departments" detail="Escalations are matched to these departments by their name, code and description — so describe what each team handles. The default only receives escalations nothing else matches."
      action={<Button variant="gold" onClick={() => setEditing({ is_sensitive: false, is_active: true })}><Plus size={16} />Add department</Button>} />
    <Problem error={departments.error ?? designate.error} />
    {departments.isPending ? <Skeleton className="h-60" /> : <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">{departments.data?.map(department => <article key={department.id}
      className="panel p-5" style={{ opacity: department.is_active ? 1 : .6 }}>
      <div className="flex items-start justify-between gap-2"><div><h3 className="text-lg">{department.name}</h3><p className="text-xs text-[var(--ink-mute)]">{department.code}</p></div>
        <span className="flex flex-wrap justify-end gap-1">{department.is_default && <Tag tone="gold"><Star size={11} />Default</Tag>}
          {department.is_safety_destination && <Tag tone="escalate">Safety</Tag>}{department.is_sensitive && <Tag tone="tyrian">Sensitive</Tag>}
          {!department.is_active && <Tag>Inactive</Tag>}</span></div>
      <p className="mt-3 min-h-10 text-sm text-[var(--ink-soft)]">{department.description || <i className="text-[var(--retry)]">Add a description so finance, IT and other questions reach this team.</i>}</p>
      <div className="mt-4 flex flex-wrap gap-2"><Button size="sm" onClick={() => setEditing(department)}>Edit</Button>
        {!department.is_default && department.is_active && <Button size="sm" variant="ghost" disabled={!tenant.data} onClick={() => designate.mutate({ defaultDepartmentId: department.id })}>Make default</Button>}
        {!department.is_safety_destination && department.is_active && <Button size="sm" variant="ghost" disabled={!tenant.data} onClick={() => designate.mutate({ safetyDepartmentId: department.id })}>Make safety destination</Button>}</div>
    </article>)}</div>}
    <Drawer open={!!editing} onClose={() => setEditing(null)} title={editing?.id ? 'Edit department' : 'Add department'}>
      {editing && <form className="grid gap-4" onSubmit={event => { event.preventDefault(); save.mutate(editing); }}>
        <Problem error={save.error} />
        <Field label="Name"><Input value={editing.name ?? ''} onChange={event => setEditing({ ...editing, name: event.target.value })} required placeholder="Finance" /></Field>
        <Field label="Code"><Input value={editing.code ?? ''} onChange={event => setEditing({ ...editing, code: event.target.value })} required placeholder="FIN" /></Field>
        <Field label="What this team handles" hint="Used for routing. Example: invoices, vendor payments, reimbursements, budgets, purchase orders.">
          <Textarea value={editing.description ?? ''} onChange={event => setEditing({ ...editing, description: event.target.value })} rows={4} /></Field>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!editing.is_sensitive} onChange={event => setEditing({ ...editing, is_sensitive: event.target.checked })} />
          Sensitive — may receive personal-record and security cases</label>
        {editing.id && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={editing.is_active !== false} onChange={event => setEditing({ ...editing, is_active: event.target.checked })} />Active</label>}
        <Button variant="gold" type="submit" disabled={save.isPending}>Save department</Button>
      </form>}
    </Drawer>
  </>;
}

export function Policy() {
  const identity = useOutletContext<Me>();
  const invalidate = useInvalidate();
  const tenant = useTenant(identity);
  const departments = useQuery({ queryKey: ['departments', identity.tenantId], queryFn: () => api<Department[]>('/departments') });
  const [settings, setSettings] = useState<Settings>();
  useEffect(() => { if (tenant.data) setSettings(tenant.data.settings); }, [tenant.data]);
  const save = useMutation({ mutationFn: () => api(`/tenants/${identity.tenantId}`, { method: 'PATCH', body: { version: tenant.data!.config_version,
    settings: { maxRetries: settings!.maxRetries, evaluationTimeoutMs: settings!.evaluationTimeoutMs, requestsPerMinute: settings!.requestsPerMinute,
      maxConcurrentEvaluations: settings!.maxConcurrentEvaluations, dataRetentionDays: settings!.dataRetentionDays,
      allowIntentOnlyResolution: settings!.allowIntentOnlyResolution, requireExternalUserId: !!settings!.requireExternalUserId,
      requireConfirmedDelivery: !!settings!.requireConfirmedDelivery, allowEmailRedaction: !!settings!.allowEmailRedaction,
      escalateNegativeSentiment: settings!.escalateNegativeSentiment !== false, answerRefinement: settings!.answerRefinement ?? 'SUGGEST',
      clarifyingQuestions: settings!.clarifyingQuestions ?? 'SUGGEST', citationEnforcement: settings!.citationEnforcement ?? 'FLAG',
      judgeFallback: settings!.judgeFallback ?? 'LOCAL',
      ...(settings!.securityDepartmentId ? { securityDepartmentId: settings!.securityDepartmentId } : {}) } } }),
    onSuccess: () => { invalidate('tenant'); toast.success('Policy saved'); } });
  if (!settings) return <><PageHeader title="Policy" /><Problem error={tenant.error} /><Skeleton className="h-80" /></>;
  const set = <K extends keyof Settings>(key: K, value: Settings[K]) => setSettings({ ...settings, [key]: value });
  const toggle = (key: 'allowIntentOnlyResolution' | 'requireExternalUserId' | 'requireConfirmedDelivery' | 'allowEmailRedaction' | 'escalateNegativeSentiment', label: string, hint: string) =>
    <label className="flex items-start gap-3 rounded-xl border border-[var(--line)] p-3 text-sm"><input type="checkbox" className="mt-1"
      checked={key === 'escalateNegativeSentiment' ? settings[key] !== false : !!settings[key]} onChange={event => set(key, event.target.checked)} />
      <span><b className="block">{label}</b><span className="text-[var(--ink-mute)]">{hint}</span></span></label>;
  return <>
    <PageHeader title="Policy" detail="How strict KEEN is for this organization. Changes apply to the next evaluation." />
    <Problem error={save.error} />
    <form className="grid max-w-4xl gap-5" onSubmit={event => { event.preventDefault(); save.mutate(); }}>
      <Panel title="Retries and speed"><div className="grid gap-4 sm:grid-cols-2">
        <Field label="Guided retries before a human takes over" hint="0–5. The problem data shows 44% of re-asks succeed."><Input type="number" min={0} max={5} value={settings.maxRetries} onChange={event => set('maxRetries', Number(event.target.value))} /></Field>
        <Field label="Evaluation deadline (ms)" hint="KEEN caps every evaluation at 1,400 ms so p95 stays under 1.5 s; a lower value here tightens it further."><Input type="number" min={300} max={7500} value={settings.evaluationTimeoutMs} onChange={event => set('evaluationTimeoutMs', Number(event.target.value))} /></Field>
        <Field label="Requests per minute"><Input type="number" min={1} value={settings.requestsPerMinute} onChange={event => set('requestsPerMinute', Number(event.target.value))} /></Field>
        <Field label="Concurrent evaluations"><Input type="number" min={1} max={128} value={settings.maxConcurrentEvaluations} onChange={event => set('maxConcurrentEvaluations', Number(event.target.value))} /></Field>
        <Field label="Keep interaction content (days)"><Input type="number" min={7} max={3650} value={settings.dataRetentionDays} onChange={event => set('dataRetentionDays', Number(event.target.value))} /></Field>
        <Field label="Security cases go to"><Select value={settings.securityDepartmentId ?? ''} onChange={event => set('securityDepartmentId', event.target.value || null)}>
          <option value="">Default sensitive department</option>{departments.data?.filter(item => item.is_active && item.is_sensitive && !item.is_safety_destination)
            .map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</Select></Field>
      </div></Panel>
      <Panel title="Rules"><div className="grid gap-3">
        {toggle('allowIntentOnlyResolution', 'Resolve without evidence', 'Judge answer-to-question fit only. Turn off to require supporting evidence before resolving.')}
        {toggle('requireExternalUserId', 'Require a user identifier', 'Reject evaluations that do not say which end user asked.')}
        {toggle('requireConfirmedDelivery', 'Require delivery confirmation', 'Only treat an answer as part of the conversation after your assistant confirms it was shown.')}
        <Field label="Answer refinement" hint="Trims filler and off-topic sentences, applies the requested list or length, removes flippant asides on serious questions and labels supplied sources. Never adds facts.">
          <Select value={settings.answerRefinement ?? 'SUGGEST'} onChange={event => set('answerRefinement', event.target.value as Settings['answerRefinement'])}>
            <option value="OFF">Off</option><option value="SUGGEST">Suggest: return refinedAnswer alongside the verdict</option>
            <option value="APPLY">Apply: deliver the refined answer (deliveryAction REFINE) and fix format-only misses without a retry</option></Select></Field>
        <Field label="Clarifying questions" hint="When a request is ambiguous or refers to something KEEN can't see, KEEN writes one short question for the user, built from a template so no model text reaches them.">
          <Select value={settings.clarifyingQuestions ?? 'SUGGEST'} onChange={event => set('clarifyingQuestions', event.target.value as Settings['clarifyingQuestions'])}>
            <option value="OFF">Off</option><option value="SUGGEST">Suggest: return clarifyingQuestion with the retry</option>
            <option value="ASK_USER">Ask the user: deliveryAction CLARIFY, so your chatbot shows the question instead of retrying</option></Select></Field>
        <Field label="Citation enforcement" hint="Applies when your assistant sends source evidence. Every statement in the answer is checked against the sources.">
          <Select value={settings.citationEnforcement ?? 'FLAG'} onChange={event => set('citationEnforcement', event.target.value as Settings['citationEnforcement'])}>
            <option value="OFF">Off: report citations only</option><option value="FLAG">Flag: retry answers that contain statements no source backs</option>
            <option value="STRIP">Strip: remove unbacked statements and deliver the cited remainder with [n] markers</option></Select></Field>
        {toggle('escalateNegativeSentiment', 'Hand persistently unhappy users to a person', 'Escalate when the user is still unhappy after earlier answers in the same conversation. One frustrated message with a good answer is resolved; feeling unwell or stressed gets a caring answer, not a hand-off.')}
        <Field label="When the decision model is late or down" hint="Every evaluation must finish in under 1.5 seconds. If the model cannot answer in time, KEEN's on-box language judge decides, or the turn goes to a person.">
          <Select value={settings.judgeFallback ?? 'LOCAL'} onChange={event => set('judgeFallback', event.target.value as Settings['judgeFallback'])}>
            <option value="LOCAL">Decide with KEEN's on-box judge (keeps escalations for real problems)</option>
            <option value="ESCALATE">Hand the turn to a person</option></Select></Field>
        {toggle('allowEmailRedaction', 'Allow email redaction', 'Deliver an otherwise good answer with email addresses masked instead of blocking it.')}
      </div></Panel>
      <Button variant="gold" type="submit" disabled={save.isPending} className="justify-self-start">Save policy</Button>
    </form>
  </>;
}

type AuditRow = { id: string; action: string; resource_type: string; resource_id: string | null; outcome: string; created_at: string };
export function AuditLog() {
  const identity = useOutletContext<Me>();
  const [search, setSearch] = useState('');
  const [offset, setOffset] = useState(0);
  const audit = useQuery({ queryKey: ['audit', identity.tenantId, search, offset], queryFn: () => api<{ events: AuditRow[]; total: number; outcomes: Record<string, number> }>(
    '/security/audit?' + params({ summary: '1', search: search || undefined, limit: 50, offset })) });
  return <>
    <PageHeader title={identity.role === 'PLATFORM_ADMIN' ? 'Security audit' : 'Audit'} detail="Every administrative action, sign-in and playground run, newest first." />
    <div className="mb-4 flex flex-wrap items-center gap-3"><Input value={search} onChange={event => { setSearch(event.target.value); setOffset(0); }} placeholder="Filter by action or resource" className="max-w-sm" />
      {audit.data && Object.entries(audit.data.outcomes).map(([key, value]) => <Tag key={key} tone={key === 'SUCCESS' ? 'resolve' : key === 'DENIED' ? 'retry' : 'escalate'}>{title(key)} {value}</Tag>)}</div>
    <Problem error={audit.error} />
    <Panel bodyClassName="p-0">{audit.isPending ? <div className="p-5"><Skeleton /></div> : <table className="w-full text-sm">
      <thead><tr className="text-left text-xs text-[var(--ink-mute)]"><th className="px-5 py-3">When</th><th className="px-3 py-3">Action</th><th className="px-3 py-3">Resource</th><th className="px-5 py-3">Outcome</th></tr></thead>
      <tbody>{audit.data?.events.map(row => <tr key={row.id} className="border-t border-[var(--line)]"><td className="px-5 py-2.5 text-xs text-[var(--ink-mute)]">{date(row.created_at)}</td>
        <td className="px-3 py-2.5 font-medium">{title(row.action)}</td><td className="px-3 py-2.5">{title(row.resource_type)}</td>
        <td className="px-5 py-2.5"><Tag tone={row.outcome === 'SUCCESS' ? 'resolve' : 'escalate'}>{title(row.outcome)}</Tag></td></tr>)}</tbody></table>}</Panel>
    <div className="mt-4 flex justify-end gap-2"><Button size="sm" disabled={!offset} onClick={() => setOffset(offset - 50)}>Previous</Button>
      <Button size="sm" disabled={!audit.data || offset + 50 >= audit.data.total} onClick={() => setOffset(offset + 50)}>Next</Button></div>
  </>;
}
