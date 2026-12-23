import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { Link, useNavigate, useOutletContext, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AnimatePresence, LayoutGroup, motion, useMotionValue, useSpring, useTransform, useVelocity } from 'motion/react';
import { toast } from 'sonner';
import { Hand, Inbox, Users, Workflow } from 'lucide-react';
import { api, params } from '../lib/api';
import type { Me, Ticket } from '../lib/types';
import { useReducedMotion } from '../lib/utils';
import { Button, Empty, PageHeader, Problem, Segmented, Skeleton, Textarea } from '../components/ui';
import { PriorityTag, shortTicket } from './Operations';

/**
 * Escalation board. Tickets sit on a tilted 3D table; drag a card to another lane to assign it to a person
 * (managers) or to move it through the workflow (managers and assigned staff). The card lifts off the table,
 * leans with the drag, and the lane it would land in rises to meet it. Illegal moves dim their lanes.
 */
type Mode = 'people' | 'status';
type Lane = { id: string; label: string; color: string; hint?: string };
type Member = { id: string; full_name: string; role: string };
type Move = { ticket: Ticket; from: string; to: string };
type Drag = { ticket: Ticket; from: string; width: number; offsetX: number; offsetY: number };

const statusLanes: Lane[] = [
  { id: 'OPEN', label: 'Open', color: 'var(--escalate)', hint: 'Waiting for someone to pick it up' },
  { id: 'IN_PROGRESS', label: 'In progress', color: 'var(--retry)', hint: 'Being worked on' },
  { id: 'RESOLVED', label: 'Resolved', color: 'var(--resolve)', hint: 'Answered, waiting for a manager to close' },
  { id: 'CLOSED', label: 'Closed', color: 'var(--ink-mute)', hint: 'Done' },
];
const memberColors = ['var(--sapphire)', 'var(--tyrian)', 'var(--gold-bright)', 'var(--resolve)', 'var(--retry)'];
const active = (ticket: Ticket) => ticket.status === 'OPEN' || ticket.status === 'IN_PROGRESS';
const initials = (name: string) => name.split(/\s+/).map(part => part[0]).slice(0, 2).join('').toUpperCase();
function age(created: string) {
  const hours = (Date.now() - Date.parse(created)) / 3_600_000;
  return hours < 1 ? Math.max(1, Math.round(hours * 60)) + 'm' : hours < 48 ? Math.round(hours) + 'h' : Math.round(hours / 24) + 'd';
}

export function TicketBoard({ scope }: { scope: 'department' | 'mine' }) {
  const identity = useOutletContext<Me>();
  const { departmentId } = useParams();
  const client = useQueryClient();
  const navigate = useNavigate();
  const reduced = useReducedMotion();
  const department = identity.departments.find(item => item.id === departmentId);
  const canManage = identity.role === 'DEPARTMENT_ADMIN' && department?.access === 'MANAGE';
  const isStaff = identity.role === 'STAFF';
  const readOnly = !canManage && !isStaff;
  const [mode, setMode] = useState<Mode>(canManage ? 'people' : 'status');
  useEffect(() => { setMode(canManage ? 'people' : 'status'); }, [canManage, departmentId]);

  const key = ['board', identity.tenantId, scope, departmentId];
  const tickets = useQuery({ queryKey: key, refetchInterval: 15_000, queryFn: async () => {
    const base = { departmentId: scope === 'department' ? departmentId : undefined };
    const [open, resolved, closed] = await Promise.all([
      api<Ticket[]>('/tickets?' + params({ ...base, active: 'true', limit: 100, sort: 'oldest' })),
      api<Ticket[]>('/tickets?' + params({ ...base, status: 'RESOLVED', limit: 40 })),
      api<Ticket[]>('/tickets?' + params({ ...base, status: 'CLOSED', limit: 30 })),
    ]);
    return [...open, ...resolved, ...closed];
  } });
  const members = useQuery({ queryKey: ['assignees', departmentId], enabled: canManage,
    queryFn: () => api<Member[]>(`/departments/${departmentId}/assignees`) });

  // Local copy so a move shows instantly; the server answer replaces it.
  const [local, setLocal] = useState<Ticket[]>([]);
  const pending = useRef(0);
  useEffect(() => { if (tickets.data && !pending.current) setLocal(tickets.data); }, [tickets.data]);

  const lanes: Lane[] = useMemo(() => {
    if (mode === 'status') return statusLanes;
    const people = (members.data ?? []).map((member, index) => ({ id: member.id, label: member.full_name,
      color: memberColors[index % memberColors.length]!, hint: member.role === 'DEPARTMENT_ADMIN' ? 'Manager' : 'Staff' }));
    const known = new Set(people.map(person => person.id));
    const others = local.some(ticket => active(ticket) && ticket.assigned_to_membership_id && !known.has(ticket.assigned_to_membership_id));
    return [{ id: 'UNASSIGNED', label: 'Unassigned', color: 'var(--escalate)', hint: 'Drag a card onto a person to assign it' }, ...people,
      ...(others ? [{ id: 'OTHER', label: 'Someone else', color: 'var(--ink-mute)', hint: 'Assigned outside this team' }] : [])];
  }, [mode, members.data, local]);
  const laneOf = (ticket: Ticket) => mode === 'status' ? ticket.status
    : !ticket.assigned_to_membership_id ? 'UNASSIGNED'
      : lanes.some(lane => lane.id === ticket.assigned_to_membership_id) ? ticket.assigned_to_membership_id : 'OTHER';
  const visible = mode === 'people' ? local.filter(active) : local;

  function allowed(ticket: Ticket, to: string) {
    if (readOnly || ticket.content_restricted) return false;
    const from = laneOf(ticket);
    if (from === to || to === 'OTHER') return false;
    if (mode === 'people') return canManage && active(ticket);
    if (from === 'OPEN' && to === 'IN_PROGRESS') return true;
    if ((from === 'OPEN' || from === 'IN_PROGRESS') && to === 'RESOLVED') return true;
    if (!canManage) return false;
    return (from === 'RESOLVED' && (to === 'CLOSED' || to === 'IN_PROGRESS')) || (from === 'CLOSED' && to === 'OPEN');
  }

  // ---- moving a ticket ------------------------------------------------------------------------------------------
  const [noteFor, setNoteFor] = useState<Move | null>(null);
  const [note, setNote] = useState('');
  const [burst, setBurst] = useState<{ lane: string; key: number } | null>(null);
  const [shake, setShake] = useState<string | null>(null);
  function needsNote(move: Move) { return mode === 'status' && (move.to === 'RESOLVED' || (move.from === 'RESOLVED' && move.to === 'IN_PROGRESS') || move.from === 'CLOSED'); }
  function request(move: Move, text?: string) {
    const { ticket, from, to } = move;
    const body = (extra: object = {}) => ({ version: ticket.version, ...extra });
    if (mode === 'people') return [api<Ticket>(`/tickets/${ticket.id}/assignment`, { method: 'PATCH', body: body({ membershipId: to === 'UNASSIGNED' ? null : to }) })];
    if (to === 'IN_PROGRESS' && from === 'OPEN') return [api<Ticket>(`/tickets/${ticket.id}/status`, { method: 'PATCH', body: body() })];
    if (to === 'RESOLVED') {
      // A manager resolves from Open by starting it first; staff may resolve straight from Open.
      if (from === 'OPEN' && !isStaff) return [api<Ticket>(`/tickets/${ticket.id}/status`, { method: 'PATCH', body: body() }),
        () => api<Ticket>(`/tickets/${ticket.id}/resolve`, { method: 'POST', body: { version: ticket.version + 1, note: text } })];
      return [api<Ticket>(`/tickets/${ticket.id}/resolve`, { method: 'POST', body: body({ note: text }) })];
    }
    if (to === 'CLOSED') return [api<Ticket>(`/tickets/${ticket.id}/close`, { method: 'POST', body: body() })];
    return [api<Ticket>(`/tickets/${ticket.id}/reopen`, { method: 'POST', body: body({ note: text }) })];
  }
  async function commit(move: Move, text?: string) {
    const before = local;
    const member = members.data?.find(item => item.id === move.to);
    setLocal(list => list.map(item => item.id !== move.ticket.id ? item : mode === 'people'
      ? { ...item, assigned_to_membership_id: move.to === 'UNASSIGNED' ? null : move.to, assignee_name: member?.full_name ?? null }
      : { ...item, status: move.to }));
    setBurst({ lane: move.to, key: Date.now() });
    pending.current += 1;
    try {
      for (const step of request(move, text)) await (typeof step === 'function' ? step() : step);
      const lane = lanes.find(item => item.id === move.to)?.label ?? move.to;
      toast.success(mode === 'people' ? (move.to === 'UNASSIGNED' ? 'Unassigned ' : 'Assigned to ' + lane + ': ') + shortTicket(move.ticket.ticket_number)
        : shortTicket(move.ticket.ticket_number) + ' moved to ' + lane);
    } catch (error) {
      setLocal(before);
      setShake(move.ticket.id);
      setTimeout(() => setShake(null), 600);
      toast.error(error instanceof Error ? error.message : 'The ticket could not be moved');
    } finally {
      pending.current -= 1;
      void client.invalidateQueries({ queryKey: key });
      void client.invalidateQueries({ queryKey: ['tickets'] });
      void client.invalidateQueries({ queryKey: ['ticket-summary'] });
    }
  }
  function drop(move: Move) {
    if (!allowed(move.ticket, move.to)) return;
    if (needsNote(move)) { setNote(''); setNoteFor(move); return; }
    void commit(move);
  }

  // ---- 3D table tilt -------------------------------------------------------------------------------------------
  const tiltX = useSpring(10, { stiffness: 120, damping: 20 });
  const tiltY = useSpring(0, { stiffness: 120, damping: 20 });
  const table = useRef<HTMLDivElement>(null);
  function lean(event: ReactPointerEvent) {
    if (reduced || drag || !table.current) return;
    const box = table.current.getBoundingClientRect();
    tiltX.set(10 - ((event.clientY - box.top) / box.height - 0.5) * 6);
    tiltY.set(((event.clientX - box.left) / box.width - 0.5) * 7);
  }

  // ---- dragging -----------------------------------------------------------------------------------------------
  const [drag, setDrag] = useState<Drag | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const x = useMotionValue(0);
  const y = useMotionValue(0);
  const lag = useSpring(useVelocity(x), { stiffness: 260, damping: 28 });
  const lean3d = useTransform(lag, [-1600, 1600], [-16, 16], { clamp: true });
  function grab(event: ReactPointerEvent<HTMLDivElement>, ticket: Ticket) {
    if (event.button !== 0 || (event.target as HTMLElement).closest('select,a,button')) return;
    const card = event.currentTarget.getBoundingClientRect();
    const start = { x: event.clientX, y: event.clientY };
    const from = laneOf(ticket);
    const draggable = !readOnly && lanes.some(lane => allowed(ticket, lane.id));
    let dragging = false;
    let target: string | null = null;
    const move = (pointer: PointerEvent) => {
      if (!dragging) {
        if (!draggable || Math.hypot(pointer.clientX - start.x, pointer.clientY - start.y) < 6) return;
        dragging = true;
        setDrag({ ticket, from, width: card.width, offsetX: start.x - card.left, offsetY: start.y - card.top });
        tiltX.set(10); tiltY.set(0);
      }
      x.set(pointer.clientX - (start.x - card.left));
      y.set(pointer.clientY - (start.y - card.top));
      const lane = document.elementsFromPoint(pointer.clientX, pointer.clientY)
        .map(element => (element as HTMLElement).closest<HTMLElement>('[data-lane]')).find(Boolean)?.dataset.lane ?? null;
      if (lane !== target) { target = lane; setHover(lane); }
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      if (dragging) {
        setDrag(null);
        setHover(null);
        if (target) drop({ ticket, from, to: target });
      } else if (!ticket.content_restricted) navigate('/app/tickets/' + ticket.id);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  }

  const heading = scope === 'mine' ? 'My board' : (department?.name ?? 'Department') + ' board';
  return <>
    <PageHeader title={heading} detail={readOnly ? 'A live view of where every escalation stands. Department managers and assigned staff move the cards.'
      : mode === 'people' ? 'Drag a ticket onto a person to assign it. Drop it on Unassigned to take it back.'
        : 'Drag a ticket to move it along: start it, resolve it with a note' + (canManage ? ', close it or reopen it.' : '.')}
      action={<div className="flex items-center gap-2">
        {canManage && <Segmented label="Board view" value={mode} onChange={setMode}
          options={[{ value: 'people', label: 'By person' }, { value: 'status', label: 'By status' }]} />}
        <Button variant="outline" asChild><Link to={scope === 'mine' ? '/app/my-work' : `/app/departments/${departmentId}/tickets`}><Inbox size={15} />List</Link></Button>
      </div>} />
    <Problem error={tickets.error ?? members.error} />
    {tickets.isPending ? <Skeleton className="h-[28rem]" /> : !local.length ? <Empty title="No tickets on the board">
      {scope === 'mine' ? 'Nothing is assigned to you right now.' : 'Escalations will slide in here as KEEN raises them.'}</Empty> :
      <div ref={table} onPointerMove={lean} onPointerLeave={() => { tiltX.set(10); tiltY.set(0); }}
        className="relative select-none pb-10" style={{ perspective: reduced ? undefined : 1500 }}>
        {/* The table: lanes stand on a tilted floor that leans towards the pointer. */}
        <motion.div style={reduced ? undefined : { rotateX: tiltX, rotateY: tiltY, transformStyle: 'preserve-3d', transformOrigin: '50% 0%' }}
          className="relative">
          <div aria-hidden className="pointer-events-none absolute -inset-x-6 -bottom-8 top-6 rounded-[32px] opacity-70"
            style={{ transform: 'translateZ(-40px)', background: 'radial-gradient(60% 70% at 50% 40%, color-mix(in oklab, var(--gold) 16%, transparent), transparent 70%), repeating-linear-gradient(90deg, var(--line) 0 1px, transparent 1px 64px), repeating-linear-gradient(0deg, var(--line) 0 1px, transparent 1px 64px)' }} />
          <LayoutGroup>
            <div className="relative grid auto-cols-[minmax(240px,1fr)] grid-flow-col gap-4 overflow-x-auto px-1 pt-2" style={{ transformStyle: 'preserve-3d' }}>
              {lanes.map(lane => {
                const cards = visible.filter(ticket => laneOf(ticket) === lane.id);
                const target = !!drag && hover === lane.id;
                const legal = !drag || drag.from === lane.id || allowed(drag.ticket, lane.id);
                return <motion.section key={lane.id} data-lane={lane.id} aria-label={lane.label + ' lane'}
                  animate={{ z: target && legal ? 34 : 0, opacity: legal ? 1 : 0.42, scale: target && legal ? 1.015 : 1 }}
                  transition={{ type: 'spring', stiffness: 260, damping: 24 }}
                  className="relative flex min-h-[26rem] flex-col rounded-[22px] border p-3 backdrop-blur-xl"
                  style={{ transformStyle: 'preserve-3d', background: 'var(--surface)', borderColor: target && legal ? lane.color : 'var(--line)',
                    boxShadow: target && legal ? `0 0 0 2px ${lane.color}, 0 30px 60px -30px ${lane.color}` : 'var(--shadow)' }}>
                  <header className="mb-3 flex items-center gap-2 px-1">
                    {mode === 'people' && lane.id !== 'UNASSIGNED' && lane.id !== 'OTHER'
                      ? <span className="grid h-8 w-8 place-items-center rounded-full text-xs font-bold text-white" style={{ background: lane.color }}>{initials(lane.label)}</span>
                      : <span className="h-2.5 w-2.5 rounded-full" style={{ background: lane.color }} />}
                    <span className="min-w-0 flex-1"><b className="block truncate text-sm">{lane.label}</b>
                      {lane.hint && <span className="block truncate text-[11px] text-[var(--ink-mute)]">{lane.hint}</span>}</span>
                    <motion.span key={cards.length} initial={{ scale: 1.6, opacity: 0.4 }} animate={{ scale: 1, opacity: 1 }}
                      className="rounded-full bg-[var(--surface-sunk)] px-2 py-0.5 text-xs font-bold">{cards.length}</motion.span>
                  </header>
                  <AnimatePresence>{burst?.lane === lane.id && <motion.span key={burst.key} aria-hidden
                    initial={{ opacity: 0.7, scale: 0.6 }} animate={{ opacity: 0, scale: 1.25 }} exit={{ opacity: 0 }} transition={{ duration: 0.7 }}
                    onAnimationComplete={() => setBurst(null)}
                    className="pointer-events-none absolute inset-0 rounded-[22px]" style={{ boxShadow: `0 0 0 3px ${lane.color}, 0 0 60px ${lane.color}` }} />}</AnimatePresence>
                  <div className="grid content-start gap-2.5" style={{ transformStyle: 'preserve-3d' }}>
                    <AnimatePresence initial={false}>
                      {cards.map(ticket => <TicketCard key={ticket.id} ticket={ticket} mode={mode} lifted={drag?.ticket.id === ticket.id}
                        shaking={shake === ticket.id} reduced={reduced} onGrab={event => grab(event, ticket)}
                        moves={lanes.filter(other => allowed(ticket, other.id))}
                        onMove={to => drop({ ticket, from: laneOf(ticket), to })} />)}
                    </AnimatePresence>
                    {!cards.length && <p className="rounded-xl border border-dashed border-[var(--line-strong)] p-4 text-center text-xs text-[var(--ink-mute)]">
                      {drag && legal && drag.from !== lane.id ? 'Drop here' : 'Nothing here'}</p>}
                  </div>
                </motion.section>;
              })}
            </div>
          </LayoutGroup>
        </motion.div>
        <p className="mt-4 flex items-center gap-2 text-xs text-[var(--ink-mute)]"><Hand size={13} />
          {readOnly ? 'Read-only for your role. Click a card to open the full ticket.' : 'Drag to move, click to open. Each card also has a Move menu for keyboard use.'}
          {mode === 'people' ? <><Users size={13} className="ml-2" />Showing open and in-progress tickets.</> : <><Workflow size={13} className="ml-2" />Showing the latest resolved and closed tickets too.</>}</p>
      </div>}

    {/* The lifted card follows the pointer outside the 3D table, leaning with the drag. */}
    {drag && createPortal(<motion.div aria-hidden className="pointer-events-none fixed left-0 top-0 z-[80]"
      style={{ x, y, width: drag.width, rotate: lean3d, rotateX: 14, scale: 1.06, perspective: 800 }}>
      <CardFace ticket={drag.ticket} mode={mode} className="shadow-[0_40px_60px_-20px_rgba(20,10,60,.55),0_0_0_2px_var(--gold)]" />
    </motion.div>, document.body)}

    <AnimatePresence>{noteFor && <motion.div className="fixed inset-0 z-[90] grid place-items-center bg-black/40 p-4 backdrop-blur-sm"
      initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={() => setNoteFor(null)}>
      <motion.form role="dialog" aria-modal="true" aria-labelledby="note-title" className="panel w-full max-w-md p-6"
        initial={{ y: 30, rotateX: -18, opacity: 0 }} animate={{ y: 0, rotateX: 0, opacity: 1 }} exit={{ y: 20, opacity: 0 }}
        onClick={event => event.stopPropagation()}
        onSubmit={event => { event.preventDefault(); if (!note.trim()) return; const move = noteFor; setNoteFor(null); void commit(move, note.trim()); }}>
        <h2 id="note-title" className="text-lg font-semibold">{noteFor.to === 'RESOLVED' ? 'How was it resolved?' : 'Why is it being reopened?'}</h2>
        <p className="mb-3 text-sm text-[var(--ink-mute)]">{shortTicket(noteFor.ticket.ticket_number)}: {noteFor.ticket.question ?? noteFor.ticket.title}</p>
        <Textarea autoFocus value={note} onChange={event => setNote(event.target.value)} rows={4}
          placeholder={noteFor.to === 'RESOLVED' ? 'What you did, and what the user was told' : 'What still needs doing'} />
        <div className="mt-4 flex justify-end gap-2"><Button type="button" variant="ghost" onClick={() => setNoteFor(null)}>Cancel</Button>
          <Button type="submit" variant="gold" disabled={!note.trim()}>{noteFor.to === 'RESOLVED' ? 'Resolve ticket' : 'Reopen ticket'}</Button></div>
      </motion.form>
    </motion.div>}</AnimatePresence>
  </>;
}

function CardFace({ ticket, mode, className = '' }: { ticket: Ticket; mode: Mode; className?: string }) {
  const stripe = ticket.priority === 'CRITICAL' ? 'var(--escalate)' : ticket.priority === 'HIGH' ? 'var(--retry)' : 'var(--sapphire)';
  return <div className={'relative overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--surface-raised)] p-3 pl-4 backdrop-blur-xl ' + className}>
    <span aria-hidden className="absolute inset-y-0 left-0 w-1.5" style={{ background: stripe }} />
    {ticket.priority === 'CRITICAL' && <span aria-hidden className="absolute right-3 top-3 h-2 w-2 animate-ping rounded-full bg-[var(--escalate)]" />}
    <div className="mb-1 flex items-center gap-2 text-[11px] text-[var(--ink-mute)]">
      <b className="display text-[var(--gold)]">{shortTicket(ticket.ticket_number)}</b><span>· {age(ticket.created_at)} old</span></div>
    <p className="line-clamp-2 text-sm font-semibold leading-snug">{ticket.question ?? ticket.title}</p>
    <div className="mt-2 flex flex-wrap items-center gap-1.5"><PriorityTag value={ticket.priority} />
      {mode === 'status'
        ? <span className="text-[11px] text-[var(--ink-mute)]">{ticket.assignee_name ?? (ticket.assigned_to_membership_id ? 'Assigned' : 'Unassigned')}</span>
        : <span className="text-[11px] text-[var(--ink-mute)]">{ticket.status === 'IN_PROGRESS' ? 'In progress' : 'Open'}</span>}
    </div>
  </div>;
}

function TicketCard({ ticket, mode, lifted, shaking, reduced, moves, onGrab, onMove }: { ticket: Ticket; mode: Mode; lifted: boolean;
  shaking: boolean; reduced: boolean; moves: Lane[]; onGrab: (event: ReactPointerEvent<HTMLDivElement>) => void; onMove: (to: string) => void }) {
  return <motion.div layout={!reduced} layoutId={reduced ? undefined : ticket.id}
    initial={reduced ? false : { opacity: 0, y: -36, rotateX: -55 }}
    animate={{ opacity: lifted ? 0.25 : 1, y: 0, rotateX: 0, x: shaking ? [0, -8, 8, -5, 5, 0] : 0 }}
    exit={{ opacity: 0, scale: 0.9 }} whileHover={reduced || lifted ? undefined : { z: 26, y: -3 }}
    transition={{ type: 'spring', stiffness: 380, damping: 30 }}
    onPointerDown={onGrab} className="group relative cursor-grab touch-none active:cursor-grabbing" style={{ transformStyle: 'preserve-3d' }}>
    <CardFace ticket={ticket} mode={mode} className={lifted ? 'border-dashed' : 'transition-shadow group-hover:shadow-[0_24px_40px_-22px_rgba(60,30,140,.55)]'} />
    {!!moves.length && <label className="absolute bottom-2 right-2 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
      <span className="sr-only">Move {ticket.ticket_number}</span>
      <select value="" onChange={event => event.target.value && onMove(event.target.value)}
        className="h-7 rounded-lg border border-[var(--line)] bg-[var(--surface-raised)] px-1.5 text-[11px]">
        <option value="">Move to…</option>{moves.map(lane => <option key={lane.id} value={lane.id}>{lane.label}</option>)}
      </select></label>}
  </motion.div>;
}
