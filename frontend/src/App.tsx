import { lazy, Suspense, type ReactElement } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Toaster } from 'sonner';
import { api, hasSession, RequestError } from './lib/api';
import type { Me, Role } from './lib/types';
import { useTheme } from './lib/utils';
import { AppShell, Crest } from './components/shell/AppShell';
import { homePath } from './components/shell/navigation';
import { Button, Problem } from './components/ui';
import { Login } from './pages/Login';

const page = <T extends string>(loader: () => Promise<Record<T, () => ReactElement>>, name: T) =>
  lazy(() => loader().then(module => ({ default: module[name] })));
const Overview = page(() => import('./pages/Observatory'), 'Overview');
const Performance = page(() => import('./pages/Observatory'), 'Performance');
const Quality = page(() => import('./pages/Observatory'), 'Quality');
const Cost = page(() => import('./pages/Observatory'), 'Cost');
const Interactions = page(() => import('./pages/Investigate'), 'Interactions');
const InteractionDetail = page(() => import('./pages/Investigate'), 'InteractionDetail');
const Playground = page(() => import('./pages/Laboratory'), 'Playground');
const TicketDetail = page(() => import('./pages/Operations'), 'TicketDetail');
const DepartmentOverview = page(() => import('./pages/Operations'), 'DepartmentOverview');
const StaffOverview = page(() => import('./pages/Operations'), 'StaffOverview');
const TicketBoard = lazy(() => import('./pages/Board').then(module => ({ default: module.TicketBoard })));
const StaffInvite = page(() => import('./pages/Operations'), 'StaffInvite');
const Assistants = page(() => import('./pages/Govern'), 'Assistants');
const Administrators = page(() => import('./pages/Govern'), 'Administrators');
const Departments = page(() => import('./pages/Govern'), 'Departments');
const Policy = page(() => import('./pages/Govern'), 'Policy');
const AuditLog = page(() => import('./pages/Govern'), 'AuditLog');
const IntegrationGuide = page(() => import('./pages/Integration'), 'IntegrationGuide');
const Command = page(() => import('./pages/Platform'), 'Command');
const Infrastructure = page(() => import('./pages/Platform'), 'Infrastructure');
const Organizations = page(() => import('./pages/Platform'), 'Organizations');
const TicketQueue = lazy(() => import('./pages/Operations').then(module => ({ default: module.TicketQueue })));

function Splash({ children }: { children?: React.ReactNode }) {
  return <main className="grid min-h-screen place-items-center p-6"><div className="grid justify-items-center gap-4 text-center"><Crest />{children}</div></main>;
}

export function App() {
  const [theme, setTheme] = useTheme();
  const session = hasSession();
  const identity = useQuery<Me>({ queryKey: ['identity'], queryFn: () => api<Me>('/auth/me'), enabled: session, retry: false });
  const me = identity.data;
  const home = homePath(me);
  const expired = identity.error instanceof RequestError && identity.error.status === 401;
  const allow = (roles: Role[], element: ReactElement) => me && roles.includes(me.role) ? element : <Navigate to={home} replace />;
  const shell = !session || expired ? <Navigate to="/login" replace />
    : me ? <AppShell identity={me} theme={theme} setTheme={setTheme} />
      : identity.isPending ? <Splash><p className="text-sm text-[var(--ink-mute)]">Opening your workspace…</p></Splash>
        : <Splash><Problem error={identity.error} /><Button variant="gold" onClick={() => identity.refetch()}>Try again</Button></Splash>;
  const admins: Role[] = ['TENANT_ADMIN', 'DEPARTMENT_ADMIN'];
  return <>
    <Toaster position="top-right" richColors closeButton theme={theme} />
    <Suspense fallback={<div className="p-10 text-sm text-[var(--ink-mute)]" role="status">Loading…</div>}>
      <Routes>
        <Route path="/login" element={session && me && !expired ? <Navigate to={home} replace /> : <Login key="login" />} />
        <Route path="/activate" element={<Login key="activate" activation />} />
        <Route element={shell}>
          <Route index element={<Navigate to={home} replace />} />
          <Route path="/platform/command" element={allow(['PLATFORM_ADMIN'], <Command />)} />
          <Route path="/platform/infrastructure" element={allow(['PLATFORM_ADMIN'], <Infrastructure />)} />
          <Route path="/platform/organizations" element={allow(['PLATFORM_ADMIN'], <Organizations />)} />
          <Route path="/platform/audit" element={allow(['PLATFORM_ADMIN'], <AuditLog />)} />
          <Route path="/platform/integration" element={allow(['PLATFORM_ADMIN'], <IntegrationGuide />)} />
          <Route path="/app/overview" element={allow(admins, <Overview />)} />
          <Route path="/app/performance" element={allow(admins, <Performance />)} />
          <Route path="/app/quality" element={allow(admins, <Quality />)} />
          <Route path="/app/cost" element={allow(['TENANT_ADMIN'], <Cost />)} />
          <Route path="/app/interactions" element={allow(admins, <Interactions />)} />
          <Route path="/app/interactions/:interactionId" element={allow(admins, <InteractionDetail />)} />
          <Route path="/app/escalations" element={allow(['TENANT_ADMIN'], <TicketQueue scope="organization" />)} />
          <Route path="/app/playground" element={allow(['TENANT_ADMIN'], <Playground />)} />
          <Route path="/app/departments/:departmentId" element={allow(admins, <DepartmentOverview />)} />
          <Route path="/app/departments/:departmentId/tickets" element={allow(admins, <TicketQueue key="department" scope="department" />)} />
          <Route path="/app/departments/:departmentId/staff" element={allow(['DEPARTMENT_ADMIN'], <StaffInvite />)} />
          <Route path="/app/my-work" element={allow(['STAFF'], <TicketQueue key="mine" scope="mine" />)} />
          <Route path="/app/my-overview" element={allow(['STAFF'], <StaffOverview />)} />
          <Route path="/app/my-board" element={allow(['STAFF'], <TicketBoard key="mine-board" scope="mine" />)} />
          <Route path="/app/departments/:departmentId/board" element={allow(admins, <TicketBoard key="department-board" scope="department" />)} />
          <Route path="/app/tickets/:ticketId" element={allow(['TENANT_ADMIN', 'DEPARTMENT_ADMIN', 'STAFF'], <TicketDetail />)} />
          <Route path="/app/govern/assistants" element={allow(['TENANT_ADMIN'], <Assistants />)} />
          <Route path="/app/govern/administrators" element={allow(['TENANT_ADMIN'], <Administrators />)} />
          <Route path="/app/govern/departments" element={allow(['TENANT_ADMIN'], <Departments />)} />
          <Route path="/app/govern/policy" element={allow(['TENANT_ADMIN'], <Policy />)} />
          <Route path="/app/govern/audit" element={allow(['TENANT_ADMIN'], <AuditLog />)} />
          <Route path="/app/integration" element={allow(['TENANT_ADMIN'], <IntegrationGuide />)} />
          <Route path="*" element={<Navigate to={home} replace />} />
        </Route>
      </Routes>
    </Suspense>
  </>;
}
