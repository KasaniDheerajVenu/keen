import type { IntentId, RoutingSource } from '../types/common.js';
import type { Department } from '../types/enterprise.js';

/**
 * Deterministic department matcher. It is consulted before the tenant default so that a
 * Finance question reaches Finance when that department exists, even if the model returned
 * no confident department. It only ever chooses among the tenant's live departments.
 */
const families: Readonly<Record<string, { identity: RegExp; lexicon: readonly string[]; intents: readonly IntentId[] }>> = {
  FINANCE: {
    identity: /\b(?:finance|financial|accounts?|accounting|treasury|payables?|receivables?|ap|ar|billing|controller(?:ship)?|procurement|purchasing)\b/i,
    lexicon: ['finance', 'financial', 'invoice', 'invoices', 'invoicing', 'payment', 'payments', 'pay', 'paid', 'reimbursement', 'reimburse',
      'reimbursed', 'expense', 'expenses', 'budget', 'budgets', 'payable', 'receivable', 'vendor', 'vendors', 'supplier', 'suppliers',
      'purchase', 'po', 'refund', 'refunds', 'credit', 'debit', 'bank', 'wire', 'transfer', 'tax', 'gst', 'vat', 'tds', 'audit', 'ledger',
      'accounting', 'accounts', 'billing', 'bill', 'bills', 'cost', 'costs', 'claim', 'claims', 'advance', 'per-diem', 'perdiem', 'money',
      'fund', 'funds', 'capex', 'opex', 'quote', 'quotation', 'overcharged', 'charged', 'charge', 'charges'],
    intents: ['FINANCE_ACCOUNTING', 'TRAVEL_EXPENSE'],
  },
  IT: {
    identity: /\b(?:it|information technology|tech(?:nology|nical)?|helpdesk|help desk|service desk|infrastructure|engineering|devops|systems?)\b/i,
    lexicon: ['laptop', 'computer', 'pc', 'mac', 'vpn', 'wifi', 'wi-fi', 'network', 'internet', 'password', 'reset', 'login', 'log', 'mfa', '2fa',
      'email', 'outlook', 'teams', 'slack', 'zoom', 'printer', 'software', 'install', 'license', 'licence', 'access', 'account', 'locked',
      'error', 'crash', 'bug', 'server', 'monitor', 'keyboard', 'mouse', 'device', 'phone', 'sso', 'okta', 'jira', 'github', 'repository',
      'permission', 'permissions', 'admin', 'update', 'upgrade', 'browser', 'drive', 'sharepoint', 'backup', 'virus', 'malware', 'phishing'],
    intents: ['IT_TROUBLESHOOT', 'ACCESS_REQUEST'],
  },
  HR: {
    identity: /\b(?:hr|human resources?|people(?: ops| operations| team)?|talent|personnel|employee (?:relations|experience))\b/i,
    lexicon: ['leave', 'leaves', 'vacation', 'holiday', 'holidays', 'pto', 'sick', 'maternity', 'paternity', 'parental', 'benefits', 'benefit',
      'insurance', 'medical', 'health', 'payroll', 'salary', 'payslip', 'appraisal', 'performance', 'review', 'promotion', 'onboarding',
      'offboarding', 'resignation', 'notice', 'hiring', 'recruitment', 'interview', 'policy', 'handbook', 'harassment', 'grievance',
      'training', 'attendance', 'wfh', 'remote', 'hybrid', 'relocation', 'bonus', 'probation', 'employee', 'manager', 'workplace'],
    intents: ['BENEFITS_PAYROLL', 'PERSONAL_STATUS_ELIGIBILITY', 'POLICY_LOOKUP', 'WELLBEING_SUPPORT'],
  },
  CUSTOMER: {
    identity: /\b(?:customer|client|support|success|care|service|cx|contact cent(?:er|re))\b/i,
    lexicon: ['order', 'orders', 'delivery', 'shipping', 'shipment', 'tracking', 'return', 'returns', 'exchange', 'warranty', 'subscription',
      'plan', 'cancel', 'cancellation', 'product', 'item', 'damaged', 'replacement', 'coupon', 'discount', 'customer', 'account'],
    intents: ['CUSTOMER_SERVICE'],
  },
  LEGAL: {
    identity: /\b(?:legal|compliance|privacy|risk|governance|counsel)\b/i,
    lexicon: ['contract', 'contracts', 'nda', 'agreement', 'legal', 'lawsuit', 'compliance', 'gdpr', 'privacy', 'regulation', 'regulatory',
      'consent', 'trademark', 'copyright', 'liability', 'clause', 'terms', 'litigation', 'subpoena', 'dpa'],
    intents: [],
  },
  FACILITIES: {
    identity: /\b(?:facilities|facility|admin(?:istration)?|workplace services|office|operations|ops)\b/i,
    lexicon: ['office', 'desk', 'parking', 'badge', 'canteen', 'cafeteria', 'building', 'room', 'booking', 'meeting', 'chair', 'ac',
      'air', 'conditioning', 'cleaning', 'maintenance', 'transport', 'cab', 'shuttle', 'locker', 'visitor', 'courier', 'stationery'],
    intents: [],
  },
  SECURITY: {
    identity: /\b(?:security|infosec|cyber|soc|trust)\b/i,
    lexicon: ['phishing', 'breach', 'hacked', 'compromised', 'malware', 'virus', 'suspicious', 'incident', 'leak', 'stolen', 'lost',
      'security', 'threat', 'vulnerability', 'ransomware'],
    intents: [],
  },
};
const stopwords = new Set(['the', 'a', 'an', 'and', 'or', 'of', 'to', 'for', 'in', 'on', 'with', 'at', 'by', 'is', 'are', 'be', 'all',
  'any', 'our', 'your', 'team', 'department', 'dept', 'group', 'unit', 'handles', 'handle', 'questions', 'question', 'requests',
  'request', 'issues', 'issue', 'related', 'about', 'other', 'general', 'default', 'from', 'that', 'this', 'it', 'its', 'as', 'we',
  'i', 'my', 'me', 'do', 'does', 'how', 'what', 'when', 'where', 'who', 'why', 'can', 'please', 'help', 'need', 'want', 'will']);
const tokens = (text: string) => text.toLowerCase().normalize('NFKC').split(/[^\p{L}\p{N}-]+/u)
  .map(token => token.replace(/^-+|-+$/g, '')).filter(token => token.length > 1 && !stopwords.has(token));
const stem = (token: string) => token.replace(/(?:ies)$/, 'y').replace(/(?:es|s)$/, '').replace(/(?:ing|ed)$/, '');

export interface DepartmentMatch { department: Department; score: number; terms: string[]; family?: string }

export function departmentFamilies(department: Pick<Department, 'code' | 'name' | 'description'>) {
  const label = department.code + ' ' + department.name;
  const primary = Object.entries(families).filter(([, family]) => family.identity.test(label)).map(([name]) => name);
  return primary.length ? primary
    : Object.entries(families).filter(([, family]) => family.identity.test(department.description)).map(([name]) => name);
}

export function matchDepartment(departments: readonly Department[], signal: { question: string; answer?: string;
  intent?: IntentId; requirements?: readonly string[] }): DepartmentMatch | undefined {
  const candidates = departments.filter(department => department.is_active && !department.is_safety_destination);
  if (!candidates.length) return undefined;
  const questionTerms = new Set(tokens([signal.question, ...(signal.requirements ?? [])].join(' ')).map(stem));
  const scored = candidates.map(department => {
    const own = new Set(tokens(department.code + ' ' + department.name + ' ' + department.description).map(stem));
    const familyNames = departmentFamilies(department);
    const lexicon = new Set(familyNames.flatMap(name => families[name]!.lexicon).map(stem));
    const terms = new Set<string>();
    let score = 0;
    for (const term of questionTerms) {
      if (own.has(term)) { score += 2; terms.add(term); }
      else if (lexicon.has(term)) { score += 1; terms.add(term); }
    }
    if (signal.intent && familyNames.some(name => families[name]!.intents.includes(signal.intent!))) score += 1.5;
    return { department, score, terms: [...terms], family: familyNames[0] };
  }).sort((left, right) => right.score - left.score);
  const [best, runnerUp] = scored;
  // Require real evidence and a clear margin, otherwise leave the decision to model or default routing.
  if (!best || best.score < 2 || (runnerUp && best.score - runnerUp.score < 1)) return undefined;
  return best;
}

export interface RoutingDecision { department?: Department; source?: RoutingSource; terms?: string[] }

/** Chooses a non-sensitive department for an ordinary escalation. */
export function chooseDepartment(departments: readonly Department[], modelDepartmentId: string | undefined, signal: {
  question: string; answer?: string; intent?: IntentId; requirements?: readonly string[]; explicitHandoff?: boolean;
}): RoutingDecision {
  const active = departments.filter(department => department.is_active && !department.is_safety_destination);
  const model = active.find(department => department.id === modelDepartmentId);
  if (model && signal.explicitHandoff) return { department: model, source: 'EXPLICIT_HANDOFF' };
  const keyword = matchDepartment(active, signal);
  // A confident model route wins unless it fell back to the default while a specific department clearly matches.
  if (model && !(model.is_default && keyword && keyword.department.id !== model.id && keyword.score >= 3)) {
    return { department: model, source: 'ROUTE_MODEL' };
  }
  if (keyword) return { department: keyword.department, source: 'ROUTE_KEYWORD_MATCH', terms: keyword.terms };
  const fallback = active.find(department => department.is_default);
  return fallback ? { department: fallback, source: 'ROUTE_DEFAULT_FALLBACK' } : {};
}
