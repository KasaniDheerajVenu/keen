import { Activity, BadgeDollarSign, Bell, BookOpen, Building2, CircleGauge, Crown, FileClock, FlaskConical, Gauge, Inbox, KanbanSquare, KeyRound,
  Landmark, Layers, ListChecks, Microscope, Network, ScrollText, ShieldCheck, SlidersHorizontal, Sparkles, UserPlus, Users,
  type LucideIcon } from 'lucide-react';
import type { Me } from '../../lib/types';

export interface NavLinkItem { path: string; label: string; icon: LucideIcon; hint?: string }
export interface NavGroup { title: string; links: NavLinkItem[] }

/** Role information architecture. Theme and sign-out live in the top bar, never here. */
export function navigationFor(identity: Me, organizationDepartments: { id: string; name: string }[] = []): NavGroup[] {
  if (identity.role === 'PLATFORM_ADMIN') return [
    { title: 'Command', links: [
      { path: '/platform/command', label: 'Overview', icon: Crown, hint: 'Platform-wide counts' },
      { path: '/platform/infrastructure', label: 'Infrastructure', icon: Activity, hint: 'API and database health' }] },
    { title: 'Organizations', links: [{ path: '/platform/organizations', label: 'Organizations', icon: Landmark, hint: 'Create and suspend tenants' }] },
    { title: 'Trust', links: [
      { path: '/platform/audit', label: 'Security audit', icon: ShieldCheck },
      { path: '/platform/integration', label: 'Integration guide', icon: BookOpen }] },
  ];
  if (identity.role === 'STAFF') return [
    { title: 'My work', links: [
      { path: '/app/my-overview', label: 'Overview', icon: CircleGauge },
      { path: '/app/my-board', label: 'Board', icon: KanbanSquare },
      { path: '/app/my-work', label: 'All assigned', icon: Inbox },
      { path: '/app/my-work?status=OPEN', label: 'Open', icon: Bell },
      { path: '/app/my-work?status=IN_PROGRESS', label: 'In progress', icon: ListChecks }] },
  ];
  const departmentLinks = (manage: boolean) => identity.departments.map(department => ({ title: department.name, links: [
    { path: `/app/departments/${department.id}`, label: 'Overview', icon: CircleGauge },
    { path: `/app/departments/${department.id}/board`, label: 'Board', icon: KanbanSquare },
    { path: `/app/departments/${department.id}/tickets`, label: 'Tickets', icon: Inbox },
    ...(manage && department.access === 'MANAGE' ? [{ path: `/app/departments/${department.id}/staff`, label: 'Invite staff', icon: UserPlus }] : []),
  ] }));
  if (identity.role === 'DEPARTMENT_ADMIN') return [
    ...departmentLinks(true),
    { title: 'Signal', links: [
      { path: '/app/overview', label: 'Overview', icon: Gauge },
      { path: '/app/quality', label: 'Quality', icon: Sparkles },
      { path: '/app/performance', label: 'Performance', icon: Activity }] },
    { title: 'Investigate', links: [{ path: '/app/interactions', label: 'Interactions', icon: Microscope }] },
  ];
  return [
    { title: 'Intelligence', links: [
      { path: '/app/overview', label: 'Overview', icon: Gauge },
      { path: '/app/performance', label: 'Performance', icon: Activity },
      { path: '/app/quality', label: 'Quality', icon: Sparkles },
      { path: '/app/cost', label: 'Cost', icon: BadgeDollarSign }] },
    { title: 'Investigate', links: [
      { path: '/app/interactions', label: 'Interactions', icon: Microscope },
      { path: '/app/escalations', label: 'All escalations', icon: Inbox }] },
    { title: 'Laboratory', links: [
      { path: '/app/playground', label: 'Playground', icon: FlaskConical }] },
    ...(organizationDepartments.length ? [{ title: 'Operations', links: organizationDepartments.map(department =>
      ({ path: `/app/departments/${department.id}`, label: department.name, icon: Building2 })) }] : []),
    { title: 'Govern', links: [
      { path: '/app/govern/assistants', label: 'Assistants & keys', icon: KeyRound },
      { path: '/app/govern/administrators', label: 'Administrators', icon: Users },
      { path: '/app/govern/departments', label: 'Departments', icon: Network },
      { path: '/app/govern/policy', label: 'Policy', icon: SlidersHorizontal },
      { path: '/app/govern/audit', label: 'Audit', icon: FileClock },
      { path: '/app/integration', label: 'Integration', icon: ScrollText }] },
  ];
}

export function homePath(identity?: Me | null) {
  if (!identity) return '/login';
  if (identity.role === 'PLATFORM_ADMIN') return '/platform/command';
  if (identity.role === 'STAFF') return '/app/my-overview';
  if (identity.role === 'DEPARTMENT_ADMIN' && identity.departments[0]) return `/app/departments/${identity.departments[0].id}`;
  return '/app/overview';
}
