import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { motion } from 'motion/react';
import { CheckCircle2, CircleDashed, CircleSlash, Copy, MinusCircle, XCircle } from 'lucide-react';
import { toast } from 'sonner';
import type { Clause, Evaluation, Handoff } from '../lib/types';
import { decisionMeta, layerNames, ms, title, usd } from '../lib/utils';
import { Waterfall } from './charts';
import { DecisionExplorer } from './three';
import { KeyValue, Panel, Tag } from './ui';

const clauseIcon: Record<string, typeof CheckCircle2> = { MET: CheckCircle2, NOT_MET: XCircle, PARTIALLY_MET: MinusCircle, NOT_APPLICABLE: CircleSlash, UNCERTAIN: CircleDashed };
const clauseColor: Record<string, string> = { MET: 'var(--resolve)', NOT_MET: 'var(--escalate)', PARTIALLY_MET: 'var(--retry)', NOT_APPLICABLE: 'var(--ink-mute)', UNCERTAIN: 'var(--retry)' };
const toneLabel = { FUN: 'Playful', SERIOUS: 'Serious', NORMAL: 'Everyday' } as const;

export function ClauseList({ clauses }: { clauses: Clause[] }) {
  if (!clauses.length) return <p className="text-sm text-[var(--ink-mute)]">No contract clauses — this decision did not need a knowledge check.</p>;
  return <ul className="grid gap-2">{clauses.map(clause => {
    const Icon = clauseIcon[clause.status] ?? CircleDashed;
    return <li key={clause.id} className="flex items-start gap-3 rounded-xl border border-[var(--line)] bg-[var(--surface-raised)] px-3 py-2.5 text-sm">
      <Icon size={18} className="mt-0.5 shrink-0" style={{ color: clauseColor[clause.status] }} />
      <span className="flex-1">{clause.requirement}{clause.importance === 'OPTIONAL' && <span className="text-[var(--ink-mute)]"> (optional)</span>}</span>
      <span className="text-xs font-bold" style={{ color: clauseColor[clause.status] }}>{title(clause.status)}</span>
    </li>;
  })}</ul>;
}

export function VerdictCard({ result, answer }: { result: Evaluation; answer?: string }) {
  const [layer, setLayer] = useState<string | null>(String(result.decisionLayer));
  const meta = decisionMeta[result.decision];
  const layers = useMemo(() => {
    const totals = new Map<string, number>();
    for (const span of result.nodeTrace ?? []) {
      if (span.status === 'SKIPPED') continue;
      const key = String(span.layer ?? span.nodeId[5]);
      // L6 sub-spans run inside finalize_evaluation, so its largest span is the layer total.
      totals.set(key, key === '6' ? Math.max(totals.get(key) ?? 0, span.latencyMs) : (totals.get(key) ?? 0) + span.latencyMs);
    }
    return [...totals].map(([id, latency]) => ({ layer: id, latencyMs: latency, status: (result.nodeTrace.some(span => String(span.layer ?? span.nodeId[5]) === id && span.status === 'FAILED') ? 'failed' : 'ok') as 'ok' | 'failed' }));
  }, [result]);
  const spans = result.nodeTrace.filter(span => String(span.layer ?? span.nodeId[5]) === layer);
  const copy = (text: string) => { void navigator.clipboard?.writeText(text).then(() => toast.success('Copied')); };
  const transport = Boolean(result.transportFailure);
  return <div className="@container grid gap-5">
    <motion.section initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="panel overflow-hidden">
      <div className="grid gap-6 p-6 @xl:grid-cols-[auto_1fr]">
        <div className="grid place-items-center">
          <div className="grid h-32 w-32 place-items-center rounded-full border-4 text-center"
            style={{ borderColor: meta.color, background: `radial-gradient(circle, ${meta.soft}, transparent 70%)` }}>
            <div><p className="display text-2xl font-semibold" style={{ color: meta.color }}>{transport ? 'Held' : meta.label}</p>
              <p className="text-xs text-[var(--ink-mute)]">decided at L{result.decisionLayer}</p></div>
          </div>
        </div>
        <div className="min-w-0">
          {result.confidence !== undefined && !transport && <ConfidenceMeter value={result.confidence} source={result.decisionSource} fallback={result.judgeFallback} />}
          <p className="text-[1.02rem] leading-relaxed">{result.explanation}</p>
          {result.sessionSummary && <p className="mt-3 text-sm text-[var(--ink-soft)]"><b>Earlier in this conversation:</b> {result.sessionSummary}</p>}
          {result.understoodQuestion && <p className="mt-3 rounded-xl border-l-4 border-[var(--gold)] bg-[var(--surface-sunk)] px-4 py-3 text-sm text-[var(--ink-soft)]">
            {result.understoodQuestion}</p>}
        </div>
      </div>
      {result.refinement && result.decision === 'RESOLVE' && <div className="border-t border-[var(--line)] bg-[color-mix(in_oklab,var(--resolve)_6%,transparent)] p-6">
        <div className="mb-2 flex items-center justify-between gap-3"><h3>{result.deliveryAction === 'REFINE' ? 'Refined answer delivered' : 'Suggested refinement'}</h3>
          <button onClick={() => copy(result.refinement!.refinedAnswer)} className="flex items-center gap-1 text-xs font-bold text-[var(--sapphire)]"><Copy size={13} />Copy</button></div>
        <div className="mb-3 flex flex-wrap gap-1.5">{result.refinement.operations.map(item => <Tag key={item.type} tone="resolve">{item.detail}</Tag>)}</div>
        <pre className="whitespace-pre-wrap rounded-xl bg-[var(--surface-sunk)] p-3 font-sans text-sm leading-relaxed">{result.refinement.refinedAnswer}</pre>
        <p className="mt-2 text-xs text-[var(--ink-mute)]">Only removes, reorders or reformats what the assistant wrote. It never adds new facts.</p>
      </div>}
      {!!result.suggestions?.length && result.decision === 'RESOLVE' && <div className="border-t border-[var(--line)] p-6">
        <h3 className="mb-2">Suggested improvement{result.suggestions.length > 1 ? 's' : ''}</h3>
        <ul className="grid gap-1.5 text-sm text-[var(--ink-soft)]">{result.suggestions.map(item => <li key={item} className="flex gap-2"><span className="text-[var(--resolve)]">→</span>{item}</li>)}</ul>
        <p className="mt-2 text-xs text-[var(--ink-mute)]">The answer was accepted. These are optional polish, never a reason to retry.</p>
      </div>}
      {result.clarifyingQuestion && <div className="border-t border-[var(--line)] bg-[color-mix(in_oklab,var(--sapphire)_7%,var(--surface))] p-6">
        <div className="mb-2 flex items-center justify-between gap-3"><h3>{result.deliveryAction === 'CLARIFY' ? 'Question shown to the user' : 'Question to ask the user'}</h3>
          <button onClick={() => copy(result.clarifyingQuestion!.text)} className="flex items-center gap-1 text-xs font-bold text-[var(--sapphire)]"><Copy size={13} />Copy</button></div>
        <p className="text-[1.02rem] leading-relaxed">{result.clarifyingQuestion.text}</p>
        {result.clarifyingQuestion.options && <div className="mt-3 flex flex-wrap gap-1.5">{result.clarifyingQuestion.options.map(option =>
          <span key={option} className="rounded-full border border-[var(--line)] bg-[var(--surface-raised)] px-3 py-1 text-xs font-semibold">{option}</span>)}</div>}
        <p className="mt-2 text-xs text-[var(--ink-mute)]">KEEN couldn't judge the answer without knowing {title(result.clarifyingQuestion.need).toLowerCase()}. The options can be shown as quick replies.</p>
      </div>}
      {result.reframedQuestion && <div className="border-t border-[var(--line)] bg-[color-mix(in_oklab,var(--retry)_7%,var(--surface))] p-6">
        <div className="mb-2 flex items-center justify-between gap-3"><h3>Reframed question for the retry</h3>
          <button onClick={() => copy(result.reframedQuestion!)} className="flex items-center gap-1 text-xs font-bold text-[var(--sapphire)]"><Copy size={13} />Copy</button></div>
        <pre className="whitespace-pre-wrap font-sans text-sm leading-relaxed">{result.reframedQuestion}</pre>
        <p className="mt-2 text-xs text-[var(--ink-mute)]">{result.remainingRetries} guided {result.remainingRetries === 1 ? 'retry remains' : 'retries remain'}. Built from the unmet clauses without another model call.</p>
      </div>}
    </motion.section>

    <div className="grid gap-5 @3xl:grid-cols-2">
      <Panel title="Answer contract" detail="What a correct answer had to contain, checked clause by clause.">
        <ClauseList clauses={result.contractClauses} />
      </Panel>
      <Panel title="Outcome">
        <KeyValue items={[
          ['Reason codes', <span className="flex flex-wrap gap-1">{result.reasonCodes.map(code => <Tag key={code}>{title(code)}</Tag>)}</span>],
          ['Question type', title(result.intent) + (result.answerIntent && result.answerIntent !== result.intent ? ' (answer reads as ' + title(result.answerIntent).toLowerCase() + ')' : '')],
          ...(result.userMood ? [['User mood', result.userMood + (result.conversationTone ? ', ' + toneLabel[result.conversationTone].toLowerCase() + ' tone' : '')] as [string, string]] : []),
          ...(result.deliveryAction ? [['Delivery', result.deliveryAction === 'ALLOW' ? 'Deliver answer' : result.deliveryAction === 'REDACT' ? 'Deliver redacted'
            : result.deliveryAction === 'REFINE' ? 'Deliver refined answer' : result.deliveryAction === 'CLARIFY' ? 'Ask the user' : 'Do not deliver'] as [string, string]] : []),
          ['Department', result.routing ? <span>{result.routing.departmentName} <span className="text-[var(--ink-mute)]">({title(result.routing.source.replace('ROUTE_', ''))}{result.routing.matchedTerms?.length ? ': ' + result.routing.matchedTerms.join(', ') : ''})</span></span> : result.department ?? '—'],
          ['Ticket', result.ticketNumber ? (result.ticketId ? <Link to={'/app/tickets/' + result.ticketId}>{result.ticketNumber}</Link> : result.ticketNumber) : 'None'],
          ['Correctness check', result.correctness ? <span><Tag tone={['SUPPORTED', 'CONSISTENT'].includes(result.correctness.status) ? 'resolve'
            : ['CONFLICT', 'SUSPECT'].includes(result.correctness.status) ? 'escalate' : 'neutral'}>{title(result.correctness.status)}</Tag>
            <span className="mt-1 block text-xs text-[var(--ink-mute)]">{({ EVIDENCE: 'Against supplied evidence', PRIOR_CONSENSUS: 'Against previously accepted answers',
              SELF_CONSISTENCY: 'Self-consistency and plausibility' } as const)[result.correctness.method]}. {result.correctness.detail}</span></span> : title(result.factualVerification)],
          ['Attempt', `${result.retryCount + 1} of ${result.maxRetries + 1}`],
          ['Latency', ms(result.latencyMs)],
          ['Model calls', String(result.modelUsage?.length ?? 0)],
          ['Cost', usd(result.cost?.totalUsd)],
        ]} />
        {answer && <details className="mt-4 text-sm"><summary className="cursor-pointer font-semibold">Assistant answer that was judged</summary>
          <p className="mt-2 whitespace-pre-wrap rounded-xl bg-[var(--surface-sunk)] p-3 text-[var(--ink-soft)]">{answer}</p></details>}
      </Panel>
    </div>

    {result.handoff && <HandoffBrief handoff={result.handoff} />}
    {!!result.citations?.length && <Panel title="Citations" detail="Each statement in the answer, checked against the sources your assistant supplied.">
      <ul className="grid gap-2">{result.citations.map(item => <li key={item.claimId} className="flex items-start gap-3 rounded-xl border border-[var(--line)] bg-[var(--surface-raised)] px-3 py-2.5 text-sm">
        <Tag tone={item.status === 'CITED' ? 'resolve' : item.status === 'PARTIAL' ? 'retry' : 'escalate'}>{({ CITED: 'Backed', PARTIAL: 'Partly backed', UNCITED: 'No source', CONTRADICTED: 'Contradicted' } as const)[item.status]}</Tag>
        <span className="flex-1">{item.text}</span>
        <span className="shrink-0 text-xs text-[var(--ink-mute)]">{item.sources.map(source => `[${source.index}] ${source.title ?? source.sourceId ?? ''}`.trim()).join(', ')}</span>
      </li>)}</ul>
    </Panel>}

    <div className="grid gap-5 @4xl:grid-cols-[1.3fr_1fr]">
      <Panel title="Path through the engine" detail="The green crystal is where this decision was made. Click any layer for its spans." bodyClassName="pt-3">
        <DecisionExplorer layers={layers} decidedAt={String(result.decisionLayer)} selected={layer} onSelect={setLayer} height={340} />
      </Panel>
      <Panel title={layer ? `L${layer} · ${layerNames[layer]?.name}` : 'Trace'} detail={layer ? layerNames[layer]?.job : undefined}>
        {spans.length ? <Waterfall spans={spans} /> : <p className="text-sm text-[var(--ink-mute)]">This layer did not run for this decision.</p>}
      </Panel>
    </div>
    <Panel title="Trace waterfall" detail="Every span in order, end to end."><Waterfall spans={result.nodeTrace} total={result.latencyMs} /></Panel>
  </div>;
}

export function HandoffBrief({ handoff }: { handoff: Handoff }) {
  return <Panel title="Hand-off brief" detail="What the person taking over needs to know, written by KEEN from the verdict and earlier attempts.">
    <p className="display text-lg font-semibold">{handoff.headline}</p>
    <p className="mt-2 leading-relaxed text-[var(--ink-soft)]">{handoff.summary}</p>
    <div className="mt-4 grid gap-4 @2xl:grid-cols-2">
      <div><h4 className="mb-1 text-sm font-bold">What the assistant tried</h4>
        <ol className="grid gap-1 text-sm text-[var(--ink-soft)]">{handoff.attempted.map(item => <li key={item}>{item}</li>)}</ol></div>
      <div><h4 className="mb-1 text-sm font-bold">Why it needs a person</h4>
        <ul className="grid gap-1 text-sm text-[var(--ink-soft)]">{handoff.whyEscalated.map(item => <li key={item}>{item}</li>)}</ul></div>
    </div>
    <div className="mt-4 rounded-xl border-l-4 border-[var(--gold)] bg-[var(--surface-sunk)] px-4 py-3 text-sm"><b>Next step: </b>{handoff.suggestedNextStep}</div>
    <div className="mt-3 flex flex-wrap gap-1.5"><Tag tone={/Frustrated|negative|risk/i.test(handoff.userMood) ? 'escalate' : /Unwell|Distressed|Worried|Serious/.test(handoff.userMood) ? 'retry' : 'neutral'}>Mood: {handoff.userMood}</Tag>
      {handoff.facts.map(fact => <Tag key={fact.label}>{fact.label}: {fact.value}</Tag>)}</div>
  </Panel>;
}

const sourceLabel: Record<string, string> = { SEMANTIC: 'judged by the model', LOCAL: 'judged on-box (model unavailable or slow)',
  DETERMINISTIC: 'decided by a rule', POLICY: 'decided by your policy', FAILSAFE: 'fail-safe decision' };

const fallbackLabel: Record<string, string> = { JUDGE_THROTTLED: 'the per-minute model limit was reached (raise MODEL_INPUT_TOKENS_PER_MINUTE)',
  JUDGE_TIMEOUT: 'the model did not reply inside the latency budget', JUDGE_UNAVAILABLE: 'the model could not be reached',
  JUDGE_INVALID_OUTPUT: 'the model reply could not be read', JUDGE_INPUT_LIMIT: 'the conversation was too long for the model' };

function ConfidenceMeter({ value, source, fallback }: { value: number; source?: string; fallback?: string }) {
  const percent = Math.round(value * 100);
  const level = value >= 0.85 ? { label: 'High confidence', color: 'var(--resolve)' }
    : value >= 0.65 ? { label: 'Moderate confidence', color: 'var(--retry)' } : { label: 'Low confidence', color: 'var(--escalate)' };
  return <div className="mb-4 max-w-md">
    <div className="mb-1.5 flex items-baseline justify-between gap-3 text-sm">
      <span className="font-semibold" style={{ color: level.color }}>{level.label}</span>
      <span className="tabular-nums font-semibold">{percent}%</span>
    </div>
    <div className="h-2 overflow-hidden rounded-full bg-[var(--surface-sunk)]" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-label="Decision confidence">
      <motion.div className="h-full rounded-full" style={{ background: level.color }} initial={{ width: 0 }} animate={{ width: percent + '%' }} transition={{ duration: 0.6, ease: 'easeOut' }} />
    </div>
    {source && sourceLabel[source] && <p className="mt-1 text-xs text-[var(--ink-mute)]">How sure KEEN is of this decision, {source === 'LOCAL'
      ? 'judged on-box because ' + (fallback && fallbackLabel[fallback] ? fallbackLabel[fallback] : 'the model was unavailable') : sourceLabel[source]}.</p>}
  </div>;
}
