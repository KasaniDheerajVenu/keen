/**
 * Splits one request that joins two things with "and" into the parts a complete answer must cover:
 *   "How do I create and delete a workspace booking?"  -> create a workspace booking | delete a workspace booking
 *   "How do I request a laptop and track its delivery?" -> request a laptop | track its delivery
 *   "How do I complete HR and IT onboarding?"           -> complete HR onboarding | complete IT onboarding
 *   "Explain salary deductions and tax exemptions."     -> salary deductions | tax exemptions
 *   "What is the difference between sick and casual leave?" -> sick leave | casual leave
 * Fixed names ("terms and conditions", "health and safety") stay whole. Returns the text unchanged as a single part
 * when it does not join two things.
 */
const actionVerbs = new Set(`access accept activate add apply appeal approve archive arrange assign attach attend back block book calculate cancel change
check claim close collect compare complete configure confirm connect contact convert copy correct create deactivate decline delete disable disconnect
dispute download edit enable encash enroll enrol escalate estimate export extend file fill find finish fix get handle import install invite join link log
manage merge migrate monitor move nominate open order pay pause plan prepare print publish raise reactivate receive recover redeem register reinstall reject
remove rename renew reopen replace report request reschedule reset restore return review revoke schedule secure send set setup share sign start stop submit
switch track transfer troubleshoot unblock uninstall unenroll unlink unlock unregister unsubscribe update upgrade upload use verify view withdraw`.split(/\s+/));
const fixedNames = /\b(?:terms and conditions|health and safety|research and development|learning and development|diversity and inclusion|pay and benefits|compensation and benefits|pros and cons|rules and regulations|dos and don'?ts|time and attendance|profit and loss|mergers and acquisitions|sales and marketing|travel and expenses?|questions and answers|q and a|black and white|safety and security|roles and responsibilities|policies and procedures|benefits and perks)\b/i;
const procedural = /^((?:please\s+)?(?:how\s+(?:do|can|should|would|could|will)\s+(?:i|we|you|employees|staff|one)|how\s+to|steps\s+to|(?:can|could)\s+you\s+(?:tell\s+me\s+|explain\s+|show\s+me\s+)?how\s+to|i\s+(?:want|need|would\s+like)\s+to|help\s+me)\s+)(.+)$/i;
const descriptive = /^((?:please\s+)?(?:(?:can|could|would)\s+you\s+(?:please\s+)?(?:explain|describe|outline|summari[sz]e|list|tell\s+me(?:\s+about)?)|what\s+(?:is|are|were|was)(?:\s+(?:the|our|my|your|company))?|what|which|explain|describe|outline|summari[sz]e|list|tell\s+me\s+about|give\s+me|show\s+me)(?:\s+(?:the|our|my|company))?\s+)(.+)$/i;
// Words that end a noun phrase on the right ("documents and approvals | do I need for travel").
const npEnd = new Set(['do', 'does', 'did', 'is', 'are', 'was', 'were', 'for', 'in', 'at', 'on', 'to', 'from', 'with', 'that', 'which', 'when', 'where',
  'if', 'so', 'by', 'of', 'should', 'can', 'will', 'would', 'must', 'need', 'apply', 'applies', 'work', 'works', 'under', 'during', 'after', 'before']);
const determiners = /^(?:the|a|an|my|our|your|their|its|his|her|company)\s+/i;

const clean = (text: string) => text.replace(/\s+/g, ' ').replace(/\s+([?.!,])/g, '$1').trim();
const words = (text: string) => text.trim().split(/\s+/).filter(Boolean);

/** "create and delete a booking": the verbs share what follows; "request a laptop and track its delivery": each verb has its own object. */
function splitActions(prefix: string, action: string): string[] | undefined {
  const [left, right] = action.split(/\s+and\s+(?:then\s+|also\s+)?/i, 2) as [string, string | undefined];
  if (!right || /\s+and\s+/i.test(right)) return undefined;
  const leftWords = words(left);
  const rightWords = words(right);
  const rightVerb = rightWords[0]?.toLowerCase() ?? '';
  const leftVerb = leftWords[0]?.toLowerCase() ?? '';
  if (actionVerbs.has(rightVerb) && actionVerbs.has(leftVerb)) {
    if (leftWords.length === 1) return [prefix + leftWords[0] + ' ' + rightWords.slice(1).join(' '), prefix + right];
    return [prefix + left, prefix + right];
  }
  // Not two actions: the "and" joins two things the one action applies to ("complete HR and IT onboarding", "enable MFA for email and VPN").
  return splitNouns(prefix + leftWords.slice(0, -1).join(' ') + (leftWords.length > 1 ? ' ' : ''), leftWords.at(-1)!, right, false);
}

/**
 * left is the single word (or phrase) before "and"; rest is everything after it. The right conjunct runs until a word
 * that ends a noun phrase; what follows is shared by both parts. A one-word left conjunct borrows the right one's head
 * noun ("sick and casual leave" -> "sick leave").
 */
function splitNouns(prefix: string, left: string, rest: string, between: boolean): string[] | undefined {
  const restWords = words(rest);
  let end = 0;
  const lead = determiners.test(rest) ? 1 : 0;
  for (end = lead; end < restWords.length; end++) if (npEnd.has(restWords[end]!.toLowerCase().replace(/[?.!,]$/, ''))) break;
  const rightNp = restWords.slice(0, end).join(' ').replace(/[?.!,]+$/, '');
  const suffix = restWords.slice(end).join(' ');
  const leftWords = words(left);
  const rightNpWords = words(rightNp.replace(determiners, ''));
  if (!rightNpWords.length || !leftWords.length || leftWords.length > 4 || rightNpWords.length > 4) return undefined;
  const head = rightNpWords.at(-1)!.replace(/[?.!,]+$/, '');
  const leftNp = leftWords.length === 1 && rightNpWords.length >= 2 ? left + ' ' + head : left;
  if (between) return [leftNp, rightNp];
  // "What are the office hours and the canteen timings": the right side's own article would double the prefix's.
  const right = /\b(?:the|our|my|a|an)\s*$/i.test(prefix) ? rightNp.replace(determiners, '') : rightNp;
  return [clean(prefix + leftNp + (suffix ? ' ' + suffix : '')), clean(prefix + right + (suffix ? ' ' + suffix : ''))];
}

export function splitCoordinated(text: string): string[] {
  const sentence = clean(text.replace(/[?.!]+$/, ''));
  if (!/\s+and\s+/i.test(sentence) || fixedNames.test(sentence) || (sentence.match(/\s+and\s+/gi) ?? []).length > 1) return [text];
  const between = /^(.*?\bbetween\s+)(?:the\s+)?(.+?)\s+and\s+(.+)$/i.exec(sentence);
  if (between) return splitNouns('', words(between[2]!).slice(-4).join(' '), between[3]!, true) ?? [text];
  const how = procedural.exec(sentence);
  if (how) return splitActions(how[1]!, how[2]!)?.map(clean) ?? [text];
  const what = descriptive.exec(sentence);
  if (what) {
    const [left, right] = what[2]!.split(/\s+and\s+/i, 2) as [string, string];
    const leftWords = words(left);
    // A description of two things: keep up to four words of the left noun phrase, the rest is shared lead-in.
    const keep = Math.min(4, leftWords.length);
    const lead = leftWords.slice(0, leftWords.length - keep).join(' ');
    return splitNouns(what[1]! + (lead ? lead + ' ' : ''), leftWords.slice(-keep).join(' '), right, false)?.map(clean) ?? [text];
  }
  return [text];
}
