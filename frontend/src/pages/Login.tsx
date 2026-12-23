import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router-dom';
import { Eye, EyeOff, Lock, Mail, ShieldCheck } from 'lucide-react';
import { api, setSession, type AuthResult } from '../lib/api';
import type { Me } from '../lib/types';
import { Problem } from '../components/ui';
import { Crest } from '../components/shell/AppShell';
import { AgentView } from '../components/three';

const fieldClass = 'w-full border-0 border-b border-white/35 bg-transparent px-0 pb-2 pt-1 pr-8 text-[15px] text-white placeholder:text-white/55 focus:border-white focus:outline-none focus:ring-0';

/** Full-screen neon sign-in with KEEN's interactive agent. Always dark: it is the product's front door. */
export function Login({ activation = false }: { activation?: boolean }) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [token, setToken] = useState('');
  const [password, setPassword] = useState('');
  const [reveal, setReveal] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string>();
  const submit = useMutation({
    mutationFn: async () => {
      if (activation) return api<void>('/auth/activate', { method: 'POST', auth: false, body: { token: token.trim(), password } });
      const result = await api<AuthResult>('/auth/login', { method: 'POST', auth: false, body: { email, password } });
      setSession(result);
      return api<Me>('/auth/me');
    },
    onSuccess: identity => {
      if (activation) { setDone(true); return; }
      client.removeQueries({ predicate: query => query.queryKey[0] !== 'identity' });
      if (identity) client.setQueryData(['identity'], identity);
      navigate('/', { replace: true });
    },
  });
  // Switching between /activate and /login must start from a clean form.
  useEffect(() => { setDone(false); setPassword(''); setToken(''); setError(undefined); submit.reset(); }, [activation]); // eslint-disable-line react-hooks/exhaustive-deps
  function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    setError(undefined);
    if (activation && !token.trim()) return setError('Paste the activation or reset token you were given.');
    if (!activation && !/^\S+@\S+\.\S+$/.test(email)) return setError('Enter the email address of your account.');
    if (activation && password.length < 14) return setError('Choose a password of at least 14 characters.');
    if (!password) return setError('Enter your password.');
    submit.mutate();
  }
  return <main className="relative min-h-screen overflow-hidden bg-[radial-gradient(ellipse_at_center,#120c3a_0%,#05030f_70%)] text-white">
    <AgentView />
    <header className="pointer-events-none relative z-10 flex items-center justify-between p-6 lg:p-8"><Crest onDark /></header>
    <div className="pointer-events-none relative z-10 flex min-h-[calc(100vh-96px)] items-end justify-center px-4 pb-10 lg:items-center lg:justify-end lg:pr-[9vw]">
      <section className="pointer-events-auto w-full max-w-[380px] rounded-[22px] border border-white/25 bg-white/[.07] p-8 shadow-[0_0_60px_-15px_rgba(139,92,246,.6)] backdrop-blur-xl">
        <h1 className="text-center text-[1.7rem] font-semibold text-white">{done ? 'Password saved' : activation ? 'Set your password' : 'Sign in'}</h1>
        <p className="mt-1 text-center text-sm text-white/65">{done ? 'Your account is ready.' : activation ? 'Use the one-time token from your administrator.'
          : 'Every answer, judged before anyone acts on it.'}</p>
        <div className="mt-7 [&_[role=alert]]:border-white/20 [&_[role=alert]]:bg-rose-500/15 [&_[role=alert]]:text-white">
          <Problem error={submit.error} />
          {error && <p role="alert" className="mb-4 rounded-lg px-3 py-2 text-sm font-semibold">{error}</p>}
          {done ? <button type="button" onClick={() => { setDone(false); setPassword(''); navigate('/login', { replace: true }); }} className="h-11 w-full rounded-full bg-white font-semibold text-[#120c3a]">Continue to sign in</button>
            : <form onSubmit={onSubmit} className="grid gap-6" noValidate>
              <label className="relative block"><span className="sr-only">{activation ? 'Activation token' : 'Email'}</span>
                {activation ? <input className={fieldClass} placeholder="Activation or reset token" value={token} onChange={event => setToken(event.target.value)} autoComplete="one-time-code" />
                  : <input className={fieldClass} type="email" placeholder="Email" value={email} onChange={event => setEmail(event.target.value)} autoComplete="username" />}
                <Mail size={16} className="absolute right-0 top-2 text-white/70" /></label>
              <label className="relative block"><span className="sr-only">Password</span>
                <input className={fieldClass} type={reveal ? 'text' : 'password'} placeholder={activation ? 'New password (14+ characters)' : 'Password'}
                  value={password} onChange={event => setPassword(event.target.value)} autoComplete={activation ? 'new-password' : 'current-password'} />
                <button type="button" onClick={() => setReveal(value => !value)} aria-label={reveal ? 'Hide password' : 'Show password'}
                  className="absolute right-0 top-1.5 text-white/70 hover:text-white">{reveal ? <EyeOff size={16} /> : password ? <Eye size={16} /> : <Lock size={16} />}</button></label>
              <button type="submit" disabled={submit.isPending}
                className="mt-2 h-11 w-full rounded-full bg-white font-semibold text-[#120c3a] shadow-[0_8px_30px_-8px_rgba(255,255,255,.6)] transition hover:bg-violet-100 disabled:opacity-60">
                {submit.isPending ? 'Checking…' : activation ? 'Save password' : 'Sign in'}</button>
              <p className="text-center text-sm text-white/70">{activation ? 'Already set up? ' : 'Invited or locked out? '}
                <Link to={activation ? '/login' : '/activate'} className="font-semibold text-white hover:underline">{activation ? 'Sign in' : 'Activate or reset'}</Link></p>
            </form>}
        </div>
      </section>
    </div>
    <footer className="pointer-events-none absolute bottom-5 left-6 z-10 hidden items-center gap-2 text-xs text-white/55 lg:flex">
      <ShieldCheck size={14} />Tenant-isolated data · encrypted session · click the agent to watch it judge an answer</footer>
  </main>;
}
