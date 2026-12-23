import { useEffect, useRef, useState, type RefObject } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AnimatePresence, motion } from 'motion/react';
import { Command } from 'cmdk';
import { Bell, ChevronsLeft, ChevronDown, LogOut, Menu, Moon, Search, Sun, Ticket, Microscope } from 'lucide-react';
import { api, params, setSession, type AuthResult } from '../../lib/api';
import type { Department, Me, Observatory } from '../../lib/types';
import { alertLabel, cn, clock, title, type Theme } from '../../lib/utils';
import { Problem } from '../ui';
import { homePath, navigationFor } from './navigation';
import { Atmosphere } from '../Atmosphere';

/** Closes a popover on an outside click or Escape. */
function useDismiss(open: boolean, close: () => void): RefObject<HTMLDivElement | null> {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => { if (ref.current && !ref.current.contains(event.target as Node)) close(); };
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') close(); };
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('pointerdown', onPointer); document.removeEventListener('keydown', onKey); };
  }, [open, close]);
  return ref;
}

/** KEEN mark: a small agent head with a judging visor. */
export function Crest({ compact, onDark }: { compact?: boolean; onDark?: boolean }) {
  return <span className="flex items-center gap-2.5">
    <span className="seal h-9 w-9 shrink-0"><svg viewBox="0 0 32 32" className="h-5 w-5" aria-hidden="true">
      <path d="M16 3v4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /><circle cx="16" cy="3" r="1.8" fill="currentColor" />
      <rect x="6" y="8" width="20" height="16" rx="6" fill="none" stroke="currentColor" strokeWidth="2.2" />
      <rect x="9.5" y="12.5" width="13" height="6.5" rx="3.2" fill="currentColor" opacity=".9" />
      <circle cx="13" cy="15.8" r="1.4" fill="#0b0820" /><circle cx="19" cy="15.8" r="1.4" fill="#0b0820" />
      <path d="M11 28h10" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" /></svg></span>
    {!compact && <span className="leading-none"><span className="display block text-lg font-bold tracking-tight">KEEN</span>
      <span className={onDark ? 'text-[11px] text-white/60' : 'text-[11px] text-[var(--ink-mute)]'}>Answer-quality decisions</span></span>}
  </span>;
}

function Sidebar({ identity, collapsed, onNavigate }: { identity: Me; collapsed: boolean; onNavigate?: () => void }) {
  const location = useLocation();
  const departments = useQuery({ queryKey: ['departments', identity.tenantId], enabled: identity.role === 'TENANT_ADMIN',
    queryFn: () => api<Department[]>('/departments') });
  const groups = navigationFor(identity, (departments.data ?? []).filter(item => item.is_active));
  const [closed, setClosed] = useState<string[]>([]);
  const matches = (path: string) => {
    const [pathname, query] = path.split('?');
    const current = new URLSearchParams(location.search);
    if (query) return location.pathname === pathname && [...new URLSearchParams(query)].every(([key, value]) => current.get(key) === value);
    if (pathname === '/app/my-work') return location.pathname === pathname && !current.has('status');
    return location.pathname === pathname || (location.pathname.startsWith(pathname + '/') && !/\/departments\/[^/]+$/.test(pathname!));
  };
  return <nav aria-label="Primary" className="scrollbar-thin flex-1 overflow-y-auto px-3 pb-6">
    {groups.map(group => {
      const open = collapsed || !closed.includes(group.title);
      return <section key={group.title} className="mt-4">
        {!collapsed && <button className="flex w-full items-center justify-between px-2 py-1 text-[12px] font-bold text-[var(--ink-mute)] hover:text-[var(--ink)]"
          aria-expanded={open} onClick={() => setClosed(list => list.includes(group.title) ? list.filter(item => item !== group.title) : [...list, group.title])}>
          {group.title}<ChevronDown size={13} className={cn('transition-transform', !open && '-rotate-90')} /></button>}
        {open && <ul className="mt-1 grid gap-0.5">{group.links.map(link => {
          const active = matches(link.path);
          return <li key={link.path}><NavLink to={link.path} onClick={onNavigate} title={collapsed ? `${group.title} · ${link.label}` : link.hint}
            aria-current={active ? 'page' : undefined}
            className={cn('group relative flex items-center gap-3 rounded-xl px-2.5 py-2 text-sm font-semibold transition-colors',
              collapsed && 'justify-center', active ? 'text-[var(--ink)]' : 'text-[var(--ink-soft)] hover:bg-[color-mix(in_oklab,var(--gold)_10%,transparent)]')}>
            {active && <motion.span layoutId="nav-active" className="absolute inset-0 rounded-xl border border-[var(--select-edge)] bg-[var(--select)]"
              transition={{ type: 'spring', stiffness: 420, damping: 36 }} />}
            {active && <span className="absolute left-0 top-2 bottom-2 w-[3px] rounded-full [background:var(--gilt)]" />}
            <link.icon size={18} strokeWidth={1.9} className={cn('relative shrink-0', active && 'text-[var(--gold)]')} />
            {!collapsed && <span className="relative truncate">{link.label}</span>}
          </NavLink></li>;
        })}</ul>}
      </section>;
    })}
  </nav>;
}

function SearchPalette({ open, onOpenChange, identity }: { open: boolean; onOpenChange: (open: boolean) => void; identity: Me }) {
  const [search, setSearch] = useState('');
  const navigate = useNavigate();
  const term = search.trim();
  const canSearchInteractions = identity.role === 'TENANT_ADMIN' || identity.role === 'DEPARTMENT_ADMIN';
  const interactions = useQuery({ queryKey: ['search-interactions', identity.tenantId, term], enabled: open && term.length > 1 && canSearchInteractions,
    queryFn: () => api<{ id: string | null; question: string | null; decision: string }[]>('/interactions?' + params({ search: term, limit: 6 })) });
  const tickets = useQuery({ queryKey: ['search-tickets', identity.tenantId, term], enabled: open && term.length > 1 && identity.role !== 'PLATFORM_ADMIN',
    queryFn: () => api<{ id: string; ticket_number: string; title: string }[]>('/tickets?' + params({ search: term, limit: 6 })) });
  useEffect(() => { if (!open) setSearch(''); }, [open]);
  const go = (path: string) => { navigate(path); onOpenChange(false); };
  const pages = navigationFor(identity).flatMap(group => group.links.map(link => ({ ...link, group: group.title })));
  return <Command.Dialog open={open} onOpenChange={onOpenChange} label="Search KEEN">
    <div className="panel overflow-hidden">
      <div className="flex items-center gap-3 border-b border-[var(--line)] px-4 py-3"><Search size={18} className="text-[var(--gold)]" />
        <Command.Input value={search} onValueChange={setSearch} placeholder="Search pages, questions and ticket numbers" /></div>
      <Command.List className="scrollbar-thin max-h-[60vh] overflow-y-auto p-2">
        <Command.Empty className="p-4 text-sm text-[var(--ink-mute)]">{term.length < 2 ? 'Type two or more characters.' : 'Nothing matches that search.'}</Command.Empty>
        <Command.Group heading="Go to">{pages.map(page => <Command.Item key={page.path} value={page.group + ' ' + page.label} onSelect={() => go(page.path)}>
          <page.icon size={16} /><span>{page.label}</span><span className="ml-auto text-xs text-[var(--ink-mute)]">{page.group}</span></Command.Item>)}</Command.Group>
        {term.length > 1 && interactions.data?.some(item => item.id) && <Command.Group heading="Interactions">
          {interactions.data.filter(item => item.id).map(item => <Command.Item key={item.id} value={'interaction ' + item.question} onSelect={() => go('/app/interactions/' + item.id)}>
            <Microscope size={16} /><span className="truncate">{item.question}</span><span className="ml-auto text-xs">{title(item.decision)}</span></Command.Item>)}
        </Command.Group>}
        {term.length > 1 && !!tickets.data?.length && <Command.Group heading="Tickets">
          {tickets.data.map(item => <Command.Item key={item.id} value={'ticket ' + item.ticket_number + ' ' + item.title} onSelect={() => go('/app/tickets/' + item.id)}>
            <Ticket size={16} /><span className="truncate">{item.title}</span><span className="ml-auto text-xs">{item.ticket_number}</span></Command.Item>)}
        </Command.Group>}
      </Command.List>
    </div>
  </Command.Dialog>;
}

function Alerts({ identity }: { identity: Me }) {
  const [open, setOpen] = useState(false);
  const ref = useDismiss(open, () => setOpen(false));
  const enabled = identity.role === 'TENANT_ADMIN' || identity.role === 'DEPARTMENT_ADMIN';
  const feed = useQuery({ queryKey: ['alerts', identity.tenantId], enabled, refetchInterval: 60_000,
    queryFn: () => api<Observatory>('/analytics/observatory?' + params({ source: 'LIVE', minutes: 1440 })) });
  if (!enabled) return null;
  const items = feed.data?.feed ?? [];
  return <div className="relative" ref={ref}>
    <button className="relative grid h-10 w-10 place-items-center rounded-xl text-[var(--ink-soft)] hover:bg-[color-mix(in_oklab,var(--gold)_12%,transparent)]"
      aria-label={`Alerts, ${items.length} in the last day`} aria-expanded={open} onClick={() => setOpen(value => !value)}>
      <Bell size={18} />
    </button>
    <AnimatePresence>{open && <motion.div initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }}
      className="panel scrollbar-thin absolute right-0 top-full z-40 mt-2 max-h-[70vh] w-[min(380px,90vw)] overflow-y-auto p-3">
      <p className="px-2 pb-2 text-sm font-bold">Last 24 hours</p>
      {items.length ? <ul className="grid gap-1">{items.slice(0, 8).map((item, index) => <li key={index}>
        <Link onClick={() => setOpen(false)} to={item.ref && item.source === 'LIVE' ? '/app/interactions/' + item.ref : '/app/overview'}
          className="flex gap-3 rounded-lg p-2 text-sm hover:bg-[color-mix(in_oklab,var(--gold)_10%,transparent)]">
          <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full" style={{ background: item.severity === 'critical' ? 'var(--escalate)' : 'var(--retry)' }} />
          <span className="min-w-0"><b className="block">{alertLabel(item.kind)}</b><span className="text-[var(--ink-mute)]">{item.detail}</span></span>
          <time className="ml-auto shrink-0 text-xs text-[var(--ink-mute)]">{clock(item.at)}</time></Link></li>)}</ul>
        : <p className="px-2 pb-2 text-sm text-[var(--ink-mute)]">No latency breaches, safety cases or retry storms.</p>}
    </motion.div>}</AnimatePresence>
  </div>;
}

export function AppShell({ identity, theme, setTheme }: { identity: Me; theme: Theme; setTheme: (theme: Theme) => void }) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('keen-rail') === '1');
  const [mobileOpen, setMobileOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useDismiss(menuOpen, () => setMenuOpen(false));
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); setSearchOpen(true); }
      if (event.key === '/' && !(event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement)) { event.preventDefault(); setSearchOpen(true); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  useEffect(() => { setMobileOpen(false); setMenuOpen(false); }, [location.pathname]);
  const switcher = useMutation({ mutationFn: (tenantId: string | null) => api<AuthResult>('/auth/switch-tenant', { method: 'POST', body: { tenantId } }),
    onSuccess: result => { setSession(result); client.clear(); navigate('/', { replace: true }); } });
  const logout = useMutation({ mutationFn: () => api('/auth/logout', { method: 'POST' }),
    onSettled: () => { setSession(null); client.clear(); window.location.replace('/login'); } });
  const workspace = identity.role === 'PLATFORM_ADMIN' ? 'Platform operations'
    : identity.memberships.find(item => item.tenant_id === identity.tenantId)?.name ?? 'Organization';
  const initials = identity.name.split(/\s+/).slice(0, 2).map(part => part[0]).join('').toUpperCase();
  const switchable = identity.memberships.length + Number(identity.platform) > 1;
  const toggleRail = () => setCollapsed(value => { localStorage.setItem('keen-rail', value ? '0' : '1'); return !value; });

  const side = (rail: boolean) => <div className="flex h-full flex-col">
    <div className={cn('flex items-center px-4 pt-5 pb-2', rail ? 'justify-center' : 'justify-between')}>
      <Link to={homePath(identity)} aria-label="KEEN home"><Crest compact={rail} /></Link>
    </div>
    <Sidebar identity={identity} collapsed={rail} onNavigate={() => setMobileOpen(false)} />
    <div className="border-t border-[var(--line)] p-3">
      <button onClick={toggleRail} className="hidden w-full items-center justify-center gap-2 rounded-xl py-2 text-xs font-semibold text-[var(--ink-mute)] hover:text-[var(--ink)] lg:flex"
        aria-label={rail ? 'Expand navigation' : 'Collapse navigation'}><ChevronsLeft size={16} className={cn(rail && 'rotate-180')} />{!rail && 'Collapse'}</button>
    </div>
  </div>;

  return <div className="flex min-h-screen">
    <Atmosphere />
    <aside className={cn('sticky top-0 hidden h-screen shrink-0 border-r border-[var(--line)] bg-[color-mix(in_oklab,var(--surface)_88%,transparent)] backdrop-blur lg:block',
      collapsed ? 'w-[76px]' : 'w-[264px]')}>{side(collapsed)}</aside>
    <AnimatePresence>{mobileOpen && <>
      <motion.div className="fixed inset-0 z-40 bg-black/40 lg:hidden" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={() => setMobileOpen(false)} />
      <motion.aside className="fixed inset-y-0 left-0 z-50 w-[280px] border-r border-[var(--line-strong)] bg-[var(--canvas)] lg:hidden"
        initial={{ x: -280 }} animate={{ x: 0 }} exit={{ x: -280 }}>{side(false)}</motion.aside></>}</AnimatePresence>

    <div className="flex min-w-0 flex-1 flex-col">
      <header className="sticky top-0 z-30 border-b border-[var(--line)] bg-[color-mix(in_oklab,var(--canvas)_82%,transparent)] backdrop-blur-md">
        <div className="flex h-16 items-center gap-3 px-4 lg:px-6">
          <button className="grid h-10 w-10 place-items-center rounded-xl lg:hidden" aria-label="Open navigation" onClick={() => setMobileOpen(true)}><Menu size={20} /></button>
          <div className="relative hidden md:block">
            <button className={cn('flex h-10 items-center gap-2 rounded-xl border border-[var(--line)] bg-[var(--surface-raised)] px-3 text-sm font-semibold', switchable && 'pr-8')}>
              <span className="h-2 w-2 rounded-full bg-[var(--resolve)]" />{workspace}</button>
            {switchable && <><ChevronDown size={14} className="pointer-events-none absolute right-3 top-3" />
              <select aria-label="Switch workspace" className="absolute inset-0 cursor-pointer opacity-0" value={identity.tenantId ?? ''}
                onChange={event => switcher.mutate(event.target.value || null)} disabled={switcher.isPending}>
                {identity.platform && <option value="">Platform operations</option>}
                {identity.memberships.map(item => <option key={item.tenant_id} value={item.tenant_id}>{item.name}</option>)}
              </select></>}
          </div>
          <button onClick={() => setSearchOpen(true)} aria-label="Search"
            className="group flex h-11 min-w-0 flex-1 items-center gap-3 rounded-2xl border border-[var(--line)] bg-[var(--surface-raised)] px-4 text-left text-sm text-[var(--ink-mute)] shadow-inner hover:border-[var(--line-strong)] md:mx-4 lg:max-w-3xl">
            <Search size={18} className="shrink-0 text-[var(--gold)]" />
            <span className="truncate">Search questions, tickets and pages…</span>
            <kbd className="ml-auto hidden rounded-md border border-[var(--line)] px-1.5 py-0.5 text-[11px] font-bold sm:inline">Ctrl K</kbd>
          </button>
          <div className="ml-auto flex items-center gap-1">
            <Alerts identity={identity} />
            <button onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')} aria-label={theme === 'dark' ? 'Use light theme' : 'Use dark theme'}
              className="grid h-10 w-10 place-items-center rounded-xl text-[var(--ink-soft)] hover:bg-[color-mix(in_oklab,var(--gold)_12%,transparent)]">
              <AnimatePresence mode="wait" initial={false}><motion.span key={theme} initial={{ rotate: -90, opacity: 0 }} animate={{ rotate: 0, opacity: 1 }} exit={{ rotate: 90, opacity: 0 }}>
                {theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}</motion.span></AnimatePresence>
            </button>
            <div className="relative" ref={menuRef}>
              <button onClick={() => setMenuOpen(value => !value)} aria-expanded={menuOpen} aria-label="Account"
                className="ml-1 flex items-center gap-2 rounded-xl p-1 pr-2 hover:bg-[color-mix(in_oklab,var(--gold)_12%,transparent)]">
                <span className="seal h-8 w-8 text-xs font-extrabold">{initials}</span>
                <span className="hidden text-left text-xs leading-tight xl:block"><b className="block text-sm">{identity.name}</b>{title(identity.role)}</span>
              </button>
              <AnimatePresence>{menuOpen && <motion.div initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }}
                className="panel absolute right-0 top-full z-40 mt-2 w-64 p-2">
                <p className="px-3 py-2 text-sm"><b className="block">{identity.name}</b><span className="text-[var(--ink-mute)]">{identity.email}</span></p>
                <button onClick={() => logout.mutate()} disabled={logout.isPending}
                  className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm font-semibold text-[var(--escalate)] hover:bg-[var(--escalate-soft)]">
                  <LogOut size={16} />Sign out</button>
              </motion.div>}</AnimatePresence>
            </div>
          </div>
        </div>
      </header>
      <main className="mx-auto w-full max-w-[1500px] flex-1 px-4 py-6 lg:px-8">
        <Problem error={switcher.error} />
        <Outlet context={identity} />
      </main>
    </div>
    <SearchPalette open={searchOpen} onOpenChange={setSearchOpen} identity={identity} />
  </div>;
}

