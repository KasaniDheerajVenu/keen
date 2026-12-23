import { useMemo, useState } from 'react';
import { Link, useOutletContext } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Copy } from 'lucide-react';
import { toast } from 'sonner';
import { api, params } from '../lib/api';
import { scenarios } from '../lib/personas';
import type { Assistant, Credential, Me } from '../lib/types';
import { Field, PageHeader, Panel, Segmented, Select, Tag } from '../components/ui';

type Language = 'curl' | 'javascript' | 'python';

function body(scenarioId: string, agentId: string, options: Record<string, boolean>) {
  const scenario = scenarios.find(item => item.id === scenarioId)!;
  return {
    requestId: 'req_' + scenarioId + '_0001',
    externalSessionId: 'session_8841',
    question: scenario.question,
    answer: scenario.answer,
    agentId,
    // Mandatory: who is asking. name, role and department let KEEN tell the requester's own data from someone else's.
    requester: { userId: 'emp_10293', name: 'Priya Sharma', role: 'Software Engineer', department: 'Engineering' },
    ...(options.retry ? { interactionId: '<interactionId from the RETRY response>' } : {}),
    ...(options.history ? { conversationHistory: [{ role: 'user', content: 'Hi' }, { role: 'assistant', content: 'Hello! How can I help?' }] } : {}),
    ...(options.evidence ? { sourceEvidence: [{ title: 'Policy excerpt', content: 'Paste the passages your RAG retrieved, up to 4.' }] } : {}),
    ...(options.telemetry ? { externalTelemetry: { traceId: 'trace-7f2a', modelUsage: [{ provider: 'openai', model: 'gpt-4.1-mini', inputTokens: 1820, outputTokens: 240 }],
      operations: [{ operator: 'retrieve', durationMs: 180 }, { operator: 'generate', durationMs: 1340 }] } } : {}),
  };
}

/** The cURL request on a single line, ready to paste into a terminal: bash/zsh, or Windows Command Prompt. */
function curlOneLine(payload: object, proof: boolean, shell: 'unix' | 'windows') {
  const url = window.location.origin + '/api/v1/evaluate';
  const json = JSON.stringify(payload);
  if (shell === 'windows') {
    // cmd.exe treats & | < > ^ % specially even inside the JSON; JSON unicode escapes keep the text identical.
    const safe = json.replace(/[&|<>^%]/g, char => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'));
    return `curl.exe -X POST ${url} -H "Authorization: Bearer %KEEN_API_KEY%" -H "Content-Type: application/json"` +
      (proof ? ' -H "X-Keen-Requester-Proof: %REQUESTER_ASSERTION%"' : '') + ` -d "${safe.replaceAll('"', '\\"')}"`;
  }
  return `curl -X POST ${url} -H "Authorization: Bearer $KEEN_API_KEY" -H "Content-Type: application/json"` +
    (proof ? ' -H "X-Keen-Requester-Proof: $REQUESTER_ASSERTION"' : '') + ` -d '${json.replaceAll("'", "'\\''")}'`;
}

function snippet(language: Language, payload: object, proof: boolean, keyHint: string) {
  const json = JSON.stringify(payload, null, 2);
  const origin = window.location.origin;
  const keyLine = `# KEEN_API_KEY is the key issued to this assistant (${keyHint}). Keep it server-side.`;
  if (language === 'curl') return `${keyLine}
curl -X POST ${origin}/api/v1/evaluate \\
  -H "Authorization: Bearer $KEEN_API_KEY" \\
  -H "Content-Type: application/json" \\${proof ? '\n  -H "X-Keen-Requester-Proof: $REQUESTER_ASSERTION" \\' : ''}
  -d '${json.replaceAll("'", "'\\''")}'`;
  if (language === 'javascript') return `// ${keyLine.slice(2)}
// Call KEEN after your assistant drafts an answer and before the user sees it.
const response = await fetch('${origin}/api/v1/evaluate', {
  method: 'POST',
  headers: { Authorization: \`Bearer \${process.env.KEEN_API_KEY}\`, 'Content-Type': 'application/json'${proof ? ",\n    'X-Keen-Requester-Proof': requesterAssertion" : ''} },
  body: JSON.stringify(${json.replaceAll('\n', '\n  ')}),
});
const verdict = await response.json();

if (verdict.deliveryAction === 'ALLOW') show(answer);
else if (verdict.deliveryAction === 'REDACT') show(verdict.sanitizedAnswer);
else if (verdict.decision === 'RETRY') {
  // Ask your assistant again with the guided question, then evaluate the new answer with the same interactionId.
  const retryAnswer = await assistant.ask(verdict.reframedQuestion);
  await evaluate({ ...payload, requestId: newId(), interactionId: verdict.interactionId, answer: retryAnswer });
} else {
  show(\`A specialist will follow up. Reference \${verdict.ticketNumber}.\`); // ESCALATE: ticket already raised
}`;
  return `${keyLine}
import os, requests

# Call KEEN after your assistant drafts an answer and before the user sees it.
payload = ${json.replaceAll('true', 'True').replaceAll('false', 'False').replaceAll('null', 'None')}
verdict = requests.post(
    "${origin}/api/v1/evaluate",
    headers={"Authorization": f"Bearer {os.environ['KEEN_API_KEY']}"${proof ? ', "X-Keen-Requester-Proof": requester_assertion' : ''}},
    json=payload, timeout=5,
).json()

if verdict["deliveryAction"] == "ALLOW":
    show(payload["answer"])
elif verdict["decision"] == "RETRY":
    retry_answer = assistant.ask(verdict["reframedQuestion"])
    evaluate({**payload, "requestId": new_id(), "interactionId": verdict["interactionId"], "answer": retry_answer})
elif verdict["decision"] == "ESCALATE":
    show(f"A specialist will follow up. Reference {verdict['ticketNumber']}.")`;
}

const sampleResponse = {
  decision: 'RETRY', reasonCodes: ['INCOMPLETE_ANSWER', 'ANSWER_INTENT_MISMATCH'], intent: 'POLICY_LOOKUP', conversationTone: 'NORMAL',
  explanation: 'Retry: the answer missed, and another guided attempt is likely to succeed. The response covers security policy. It leaves training policy unanswered. …',
  understoodQuestion: 'The user asked “What is the training and security policy?” — a policy lookup. A correct answer must: Explains training policy; Explains security policy.',
  contractClauses: [{ id: 'topic_1', requirement: 'Explains training policy', status: 'NOT_MET' }, { id: 'topic_2', requirement: 'Explains security policy', status: 'MET' }],
  reframedQuestion: 'What is the training and security policy?\n\nCover every part of the question: training policy and security policy.\n…',
  deliveryAction: 'BLOCK', interactionId: '7c1e…', remainingRetries: 1, ticketNumber: null, routing: null, latencyMs: 912,
};

const fields: [string, string, string][] = [
  ['requestId', 'Required', 'Unique per attempt. Re-sending the same ID returns the stored verdict (idempotent).'],
  ['externalSessionId', 'Required', 'Your conversation ID. Lets KEEN read prior turns it already evaluated.'],
  ['question, answer', 'Required', 'The user’s latest message and your assistant’s draft reply.'],
  ['agentId', 'Optional', 'Send your assistant’s code so analytics attribute the answer. Free text; it never changes the verdict.'],
  ['interactionId', 'Retry only', 'Send with the answer to the reframed question so attempts chain and the retry budget is enforced.'],
  ['conversationHistory', 'Optional', 'Up to 10 alternating turns when KEEN has not seen the conversation.'],
  ['sourceEvidence', 'Optional', 'Up to 4 retrieved passages. Enables contradiction checks. Never required.'],
  ['requester', 'Required', '{ userId, name, role, department }. userId is mandatory (or send externalUserId). The name lets KEEN treat "What is Priya’s leave balance?" from Priya as her own data, not a third party’s. Never grants access to personal records.'],
  ['X-Keen-Requester-Proof', 'Header', 'Signed assertion from a pinned integration key. The only way a personal-record answer can auto-resolve.'],
  ['externalTelemetry', 'Optional', 'Your own trace ID, token usage and step timings, shown alongside KEEN’s cost.'],
];

export function IntegrationGuide() {
  const identity = useOutletContext<Me>();
  const tenantAdmin = identity.role === 'TENANT_ADMIN';
  const assistants = useQuery({ queryKey: ['assistants', identity.tenantId], enabled: tenantAdmin,
    queryFn: () => api<Assistant[]>('/assistants?' + params({ limit: 100 })) });
  const [chosen, setChosen] = useState<string>();
  const assistant = assistants.data?.find(item => item.id === (chosen ?? assistants.data?.[0]?.id));
  const keys = useQuery({ queryKey: ['credentials', assistant?.id], enabled: !!assistant,
    queryFn: () => api<Credential[]>(`/assistants/${assistant!.id}/credentials`) });
  const activeKey = keys.data?.find(item => item.status === 'ACTIVE');
  const [scenario, setScenario] = useState(scenarios[0]!.id);
  const [language, setLanguage] = useState<Language>('javascript');
  const [options, setOptions] = useState({ evidence: false, retry: false, history: false, telemetry: false, proof: false });
  const agentId = assistant?.code ?? 'your-assistant-code';
  const keyHint = activeKey ? `prefix ${activeKey.key_prefix}…` : assistant ? 'issue one under Assistants & keys' : 'from Assistants & keys';
  const code = useMemo(() => snippet(language, body(scenario, agentId, options), options.proof, keyHint), [language, scenario, agentId, options, keyHint]);
  const copy = (text: string) => void navigator.clipboard?.writeText(text).then(() => toast.success('Copied'));
  return <>
    <PageHeader title="Integration" detail="One engine for every assistant you run — support, HR, IT, finance or anything else. One call per answer returns resolve, retry or escalate, with the reason, the reframed question, and a ticket already routed when a human is needed." />
    <div className="grid gap-5 xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
      <Panel className="self-start" title="Sample request" action={language === 'curl'
        ? <span className="flex items-center gap-3">
          <button onClick={() => copy(curlOneLine(body(scenario, agentId, options), options.proof, 'unix'))} className="flex items-center gap-1 text-xs font-bold text-[var(--sapphire)]"><Copy size={13} />Copy (macOS/Linux)</button>
          <button onClick={() => copy(curlOneLine(body(scenario, agentId, options), options.proof, 'windows'))} className="flex items-center gap-1 text-xs font-bold text-[var(--sapphire)]"><Copy size={13} />Copy (Windows)</button></span>
        : <button onClick={() => copy(code)} className="flex items-center gap-1 text-xs font-bold text-[var(--sapphire)]"><Copy size={13} />Copy</button>}>
        <div className="mb-4 grid gap-3 sm:grid-cols-2">
          {tenantAdmin && <Field label="Assistant" hint={assistant ? `agentId “${assistant.code}” · ${activeKey ? 'active key ' + activeKey.key_prefix + '…' : 'no active key yet'}` : undefined}>
            {assistants.data?.length ? <Select value={assistant?.id ?? ''} onChange={event => setChosen(event.target.value)}>
              {assistants.data.map(item => <option key={item.id} value={item.id}>{item.name} ({item.code})</option>)}</Select>
              : <p className="text-sm text-[var(--ink-mute)]"><Link to="/app/govern/assistants" className="font-semibold">Register an assistant</Link> to get its key and code.</p>}</Field>}
          <Field label="Example payload"><Select value={scenario} onChange={event => setScenario(event.target.value)}>
            {scenarios.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</Select></Field>
        </div>
        <div className="mb-4"><Segmented label="Language" value={language} onChange={setLanguage} options={[{ value: 'curl', label: 'cURL' }, { value: 'javascript', label: 'JavaScript' }, { value: 'python', label: 'Python' }]} /></div>
        <div className="mb-4 flex flex-wrap gap-2">{(Object.keys(options) as (keyof typeof options)[]).map(key => <label key={key}
          className="flex cursor-pointer items-center gap-2 rounded-lg border border-[var(--line)] px-2.5 py-1 text-xs font-semibold">
          <input type="checkbox" checked={options[key]} onChange={event => setOptions({ ...options, [key]: event.target.checked })} />
          {{ evidence: 'Evidence', retry: 'Guided retry', history: 'Conversation', telemetry: 'Your telemetry', proof: 'Record proof header' }[key as 'evidence']}</label>)}</div>
        <pre className="scrollbar-thin max-h-[560px] overflow-auto rounded-xl bg-[#0b0820] p-4 font-mono text-[12.5px] leading-relaxed text-[#e6e8ff]">{code}</pre>
      </Panel>
      <div className="grid content-start gap-5">
        <Panel title="What comes back">
          <ul className="mb-4 grid gap-2 text-sm">
            <li className="flex items-start gap-2"><Tag tone="resolve">Resolve</Tag><span>Deliver the answer. The user was served.</span></li>
            <li className="flex items-start gap-2"><Tag tone="retry">Retry</Tag><span>Ask your assistant the <code>reframedQuestion</code> and evaluate again.</span></li>
            <li className="flex items-start gap-2"><Tag tone="escalate">Escalate</Tag><span>A ticket is already routed to the matching department.</span></li>
          </ul>
          <p className="mb-3 text-sm text-[var(--ink-soft)]">Always enforce <code>deliveryAction</code> (ALLOW, REDACT or BLOCK) — it is independent of the verdict, so safety and privacy hold even when the answer is good.</p>
          <pre className="scrollbar-thin max-h-72 overflow-auto rounded-xl bg-[var(--surface-sunk)] p-3 font-mono text-[11.5px]">{JSON.stringify(sampleResponse, null, 2)}</pre>
        </Panel>
        <Panel title="Fields">
          <dl className="grid gap-3 text-sm">{fields.map(([name, need, text]) => <div key={name}>
            <dt className="flex items-center gap-2"><code className="font-mono text-[var(--sapphire)]">{name}</code><Tag tone={need === 'Required' ? 'gold' : 'neutral'}>{need}</Tag></dt>
            <dd className="m-0 mt-0.5 text-[var(--ink-mute)]">{text}</dd></div>)}</dl>
        </Panel>
        <Panel title="Routing and failure guarantees"><ul className="grid list-disc gap-2 pl-5 text-sm text-[var(--ink-soft)]">
          <li>Escalations go to the department whose name and description match the request; the default department is the last resort.</li>
          <li>Self-harm or threats go to your safety destination before any quality check.</li>
          <li>If the judge is unreachable the request becomes a ticket — never a dropped answer.</li>
          <li>Playground runs are recorded for analytics but never create tickets.</li>
        </ul></Panel>
      </div>
    </div>
  </>;
}
