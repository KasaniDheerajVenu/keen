import { useMemo, useState } from 'react';
import { Link, useOutletContext } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Play, Plus, RotateCcw, Trash2, Upload } from 'lucide-react';
import { api, params } from '../lib/api';
import { scenarios } from '../lib/personas';
import type { Assistant, Decision, Evaluation, Me } from '../lib/types';
import { compact, decisionMeta, ms, percent, ratio, title } from '../lib/utils';
import { Button, Empty, Field, Input, PageHeader, Panel, Problem, Select, Tag, Textarea, Verdict } from '../components/ui';
import { VerdictCard } from '../components/VerdictCard';
import { BarList } from '../components/charts';

type Turn = { role: 'user' | 'assistant'; content: string };

export function Playground() {
  const identity = useOutletContext<Me>();
  const client = useQueryClient();
  const assistants = useQuery({ queryKey: ['assistants', identity.tenantId], queryFn: () => api<Assistant[]>('/assistants?' + params({ limit: 100 })) });
  const [scenario, setScenario] = useState(scenarios[0]!.id);
  const preset = scenarios.find(item => item.id === scenario)!;
  const [question, setQuestion] = useState(preset.question);
  const [answer, setAnswer] = useState(preset.answer);
  const [chosenAssistant, setAssistantId] = useState<string>();
  const active = assistants.data?.filter(item => item.status === 'ACTIVE') ?? [];
  // Default to the first registered assistant; its code is sent as agentId so analytics attribute the run.
  const assistantId = chosenAssistant ?? active[0]?.id ?? '';
  const assistant = active.find(item => item.id === assistantId);
  const agentId = assistant?.code ?? '';
  const [attempt, setAttempt] = useState(0);
  const [history, setHistory] = useState<Turn[]>([]);
  const [evidence, setEvidence] = useState<{ title: string; content: string }[]>([]);
  const [requester, setRequester] = useState('');
  const [requesterName, setRequesterName] = useState('');
  const [advanced, setAdvanced] = useState(false);
  const choose = (id: string) => {
    const next = scenarios.find(item => item.id === id)!;
    setScenario(id); setQuestion(next.question); setAnswer(next.answer);
    setEvidence(next.evidence ?? []); setHistory(next.history ?? []); setAttempt(0);
  };
  const run = useMutation({
    mutationFn: (override?: { question?: string; answer?: string; attempt?: number }) => api<Evaluation>('/playground/evaluate', { method: 'POST', body: {
      externalSessionId: 'playground-' + identity.adminId.slice(0, 8), question: override?.question ?? question, answer: override?.answer ?? answer,
      ...(assistantId ? { assistantId } : {}), ...(agentId.trim() ? { agentId: agentId.trim() } : {}),
      ...((override?.attempt ?? attempt) ? { attempt: override?.attempt ?? attempt } : {}),
      ...(history.filter(turn => turn.content.trim()).length ? { conversationHistory: history.filter(turn => turn.content.trim()) } : {}),
      ...(evidence.filter(item => item.content.trim()).length ? { sourceEvidence: evidence.filter(item => item.content.trim())
        .map(item => ({ content: item.content, ...(item.title ? { title: item.title } : {}) })) } : {}),
      ...(requester.trim() || requesterName.trim() ? { requester: { userId: requester.trim() || 'playground-user',
        ...(requesterName.trim() ? { name: requesterName.trim() } : {}) } } : {}),
    } }),
    onSuccess: () => void client.invalidateQueries({ queryKey: ['observatory'] }),
  });
  const result = run.data;
  return <>
    <PageHeader title="Playground" detail="Judge any question and answer exactly as one of your assistants would send them. Runs appear in analytics under the Playground source and never create tickets." />
    <p className="mb-2 text-sm font-semibold text-[var(--ink-mute)]">Example scenarios</p>
    <div className="mb-5 flex flex-wrap gap-2" role="tablist" aria-label="Example scenarios">
      {scenarios.map(item => <button key={item.id} role="tab" aria-selected={scenario === item.id} onClick={() => choose(item.id)}
        className="rounded-xl border px-3 py-1.5 text-sm font-semibold transition-colors"
        style={{ borderColor: scenario === item.id ? 'var(--select-edge)' : 'var(--line)', background: scenario === item.id ? 'var(--select)' : 'var(--surface-raised)' }}>
        {item.label}</button>)}
    </div>
    <div className="grid gap-5 xl:grid-cols-[minmax(0,0.85fr)_minmax(0,1.5fr)]">
      <Panel title="Exchange" detail={preset.note} className="self-start">
        <form className="grid gap-4" onSubmit={event => { event.preventDefault(); run.mutate(undefined); }}>
          <Field label="User question"><Textarea value={question} onChange={event => setQuestion(event.target.value)} rows={3} /></Field>
          <Field label="Assistant answer"><Textarea value={answer} onChange={event => setAnswer(event.target.value)} rows={5} /></Field>
          <Field label="Assistant" hint={assistant ? `Sent as agentId “${assistant.code}”, so this run is attributed to ${assistant.name}.` : undefined}>
            {active.length ? <Select value={assistantId} onChange={event => setAssistantId(event.target.value)}>
              {active.map(item => <option key={item.id} value={item.id}>{item.name} ({item.code})</option>)}</Select>
              : <p className="rounded-xl border border-dashed border-[var(--line-strong)] p-3 text-sm text-[var(--ink-mute)]">
                No assistants yet. <Link to="/app/govern/assistants" className="font-semibold">Register one</Link> to attribute runs; you can still judge without it.</p>}
          </Field>
          <button type="button" className="justify-self-start text-sm font-semibold text-[var(--sapphire)]" onClick={() => setAdvanced(value => !value)} aria-expanded={advanced}>
            {advanced ? 'Hide' : 'Show'} conversation, evidence and attribution</button>
          {advanced && <div className="grid gap-4 rounded-xl bg-[var(--surface-sunk)] p-4">
            <div><p className="mb-2 text-sm font-semibold">Earlier turns</p>
              {history.map((turn, index) => <div key={index} className="mb-2 flex gap-2">
                <Select aria-label="Role" value={turn.role} className="w-32" onChange={event => setHistory(list => list.map((item, position) => position === index ? { ...item, role: event.target.value as Turn['role'] } : item))}>
                  <option value="user">User</option><option value="assistant">Assistant</option></Select>
                <Input value={turn.content} aria-label="Message" onChange={event => setHistory(list => list.map((item, position) => position === index ? { ...item, content: event.target.value } : item))} />
                <Button type="button" variant="ghost" size="icon" aria-label="Remove turn" onClick={() => setHistory(list => list.filter((_, position) => position !== index))}><Trash2 size={16} /></Button></div>)}
              <Button type="button" size="sm" onClick={() => setHistory(list => [...list, { role: list.at(-1)?.role === 'user' ? 'assistant' : 'user', content: '' }])}><Plus size={14} />Add turn</Button></div>
            <div><p className="mb-2 text-sm font-semibold">Source evidence (optional)</p>
              {evidence.map((item, index) => <div key={index} className="mb-2 grid gap-2">
                <Input placeholder="Title" value={item.title} onChange={event => setEvidence(list => list.map((entry, position) => position === index ? { ...entry, title: event.target.value } : entry))} />
                <Textarea rows={2} placeholder="Excerpt" value={item.content} onChange={event => setEvidence(list => list.map((entry, position) => position === index ? { ...entry, content: event.target.value } : entry))} /></div>)}
              {evidence.length < 4 && <Button type="button" size="sm" onClick={() => setEvidence(list => [...list, { title: '', content: '' }])}><Plus size={14} />Add excerpt</Button>}</div>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Requester user ID" hint="Attribution only; never proves record access."><Input value={requester} onChange={event => setRequester(event.target.value)} /></Field>
              <Field label="Requester name" hint="Lets KEEN recognise questions about the asker's own data."><Input value={requesterName} onChange={event => setRequesterName(event.target.value)} /></Field>
              <Field label="Attempt" hint="0 is the first answer."><Input type="number" min={0} max={5} value={attempt} onChange={event => setAttempt(Number(event.target.value))} /></Field>
            </div>
          </div>}
          <Button variant="gold" type="submit" disabled={run.isPending || !question.trim()} className="h-11"><Play size={16} />{run.isPending ? 'Judging…' : 'Judge this answer'}</Button>
        </form>
      </Panel>
      <div className="min-w-0">
        <Problem error={run.error} />
        {result ? <>
          <VerdictCard result={result} answer={answer} />
          {result.decision === 'RETRY' && result.reframedQuestion && <Panel className="mt-5" title="Try the retry"
            detail="Paste a better assistant answer to the reframed question and judge attempt two.">
            <RetryRunner onRun={nextAnswer => run.mutate({ answer: nextAnswer, attempt: Math.min(5, result.retryCount + 1) })} pending={run.isPending} />
          </Panel>}
        </> : <Empty title="Pick a scenario and judge it">You will see the verdict, the answer contract, a reframed retry question and the full path through all eight layers.</Empty>}
      </div>
    </div>
  </>;
}

function RetryRunner({ onRun, pending }: { onRun: (answer: string) => void; pending: boolean }) {
  const [value, setValue] = useState('');
  return <div className="grid gap-3"><Textarea rows={4} value={value} onChange={event => setValue(event.target.value)} placeholder="Second assistant answer" />
    <Button disabled={!value.trim() || pending} onClick={() => onRun(value)} className="justify-self-start"><RotateCcw size={15} />Judge the retry</Button></div>;
}
