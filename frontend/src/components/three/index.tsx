import { Component, lazy, Suspense, type ReactNode } from 'react';
import { layerNames, ms } from '../../lib/utils';
import type { CitadelProps } from './DecisionCitadel';
import type { ForgeProps } from './OrgForge';

const Citadel3D = lazy(() => import('./DecisionCitadel'));
const Armillary3D = lazy(() => import('./Armillary'));
const Prism3D = lazy(() => import('./VerdictPrism'));
const Agent3D = lazy(() => import('./AgentScene'));
const Forge3D = lazy(() => import('./OrgForge'));

const webgl = (() => {
  try { const canvas = document.createElement('canvas'); return Boolean(canvas.getContext('webgl2') ?? canvas.getContext('webgl')); }
  catch { return false; }
})();

class Fallback extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? this.props.fallback : this.props.children; }
}

/** Flat, fully interactive twin of the 3D explorer for devices without WebGL. */
function FlatCitadel({ layers, selected, onSelect, decidedAt }: CitadelProps) {
  const byLayer = new Map(layers.map(item => [item.layer, item]));
  return <div className="grid grid-cols-4 gap-2 rounded-xl bg-[var(--surface-sunk)] p-3 sm:grid-cols-8">
    {Object.keys(layerNames).map(id => {
      const data = byLayer.get(id);
      return <button key={id} onClick={() => onSelect?.(id)} aria-pressed={selected === id}
        className="rounded-xl border p-2 text-left text-xs"
        style={{ borderColor: selected === id || decidedAt === id ? 'var(--gold)' : 'var(--line)',
          background: decidedAt === id ? 'var(--resolve-soft)' : 'var(--surface-raised)' }}>
        <b className="text-[var(--gold)]">L{id}</b> {layerNames[id]!.name}<br /><span className="text-[var(--ink-mute)]">{data ? ms(data.latencyMs) : '—'}</span>
      </button>;
    })}
  </div>;
}

export function DecisionExplorer(props: CitadelProps) {
  const flat = <FlatCitadel {...props} />;
  if (!webgl) return flat;
  return <Fallback fallback={flat}>
    <Suspense fallback={<div className="skeleton" style={{ height: props.height ?? 380 }} />}><Citadel3D {...props} /></Suspense>
  </Fallback>;
}

export function ArmillaryView(props: { mix?: { resolve: number; retry: number; escalate: number }; height?: number }) {
  if (!webgl) return <div style={{ height: props.height ?? 320 }} className="grid place-items-center"><div className="seal h-28 w-28 text-4xl display">K</div></div>;
  return <Fallback fallback={null}><Suspense fallback={<div style={{ height: props.height ?? 320 }} />}><Armillary3D {...props} /></Suspense></Fallback>;
}

export function PrismView(props: { mix?: [number, number, number]; height?: number }) {
  if (!webgl) return <div style={{ height: props.height ?? 420 }} className="grid place-items-center"><div className="seal display h-28 w-28 text-4xl">K</div></div>;
  return <Fallback fallback={null}><Suspense fallback={<div style={{ height: props.height ?? 420 }} />}><Prism3D {...props} /></Suspense></Fallback>;
}

export function AgentView() {
  if (!webgl) return null;
  return <Fallback fallback={null}><Suspense fallback={null}><Agent3D /></Suspense></Fallback>;
}

/** The new organization, built tier by tier as its details are filled in; flat progress on devices without WebGL. */
export function ForgeView(props: ForgeProps) {
  const flat = <div style={{ height: props.height ?? 420 }} className="grid place-items-center">
    <ol className="grid gap-2 text-sm">{(['name', 'slug', 'fullName', 'email'] as const).map(field =>
      <li key={field} className="flex items-center gap-2"><span className="h-3 w-3 rounded-full" style={{ background: props.filled[field] ? 'var(--resolve)' : 'var(--line-strong)' }} />
        {({ name: 'Organization name', slug: 'Address', fullName: 'First administrator', email: 'Administrator email' } as const)[field]}</li>)}</ol></div>;
  if (!webgl) return flat;
  return <Fallback fallback={flat}><Suspense fallback={<div className="skeleton" style={{ height: props.height ?? 420 }} />}><Forge3D {...props} /></Suspense></Fallback>;
}
