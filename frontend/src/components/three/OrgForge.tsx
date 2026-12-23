import { useEffect, useMemo, useRef, useState } from 'react';
import { Canvas, useFrame, type ThreeEvent } from '@react-three/fiber';
import { Html, OrbitControls, RoundedBox } from '@react-three/drei';
import * as THREE from 'three';

export type ForgeField = 'name' | 'slug' | 'fullName' | 'email';
export interface ForgeProps {
  /** Which parts of the new organization have been filled in. */
  filled: Record<ForgeField, boolean>;
  /** Existing organizations, shown as a ring of towers around the new one. */
  tenants: { id: string; name: string; status: string }[];
  /** Increments each time an organization is created, which plays the launch. */
  launches: number;
  onPick?: (field: ForgeField) => void;
  height?: number;
}

const tiers: { field: ForgeField; label: string; size: [number, number, number]; y: number; color: string }[] = [
  { field: 'name', label: 'Organization name', size: [2.6, 0.32, 2.6], y: 0.16, color: '#7f9bff' },
  { field: 'slug', label: 'Address (slug)', size: [1.9, 0.5, 1.9], y: 0.57, color: '#a78bfa' },
  { field: 'fullName', label: 'First administrator', size: [1.1, 1.2, 1.1], y: 1.42, color: '#c084fc' },
];
const damp = THREE.MathUtils.damp;

function Tier({ tier, on, launching, onPick }: { tier: typeof tiers[number]; on: boolean; launching: boolean; onPick?: ForgeProps['onPick'] }) {
  const ref = useRef<THREE.Group>(null);
  const material = useRef<THREE.MeshPhysicalMaterial>(null);
  const [hover, setHover] = useState(false);
  useFrame((_, delta) => {
    const group = ref.current;
    if (!group) return;
    const target = launching ? 0.02 : on ? 1 : 0.02;
    group.scale.y = damp(group.scale.y, target, 6, delta);
    group.position.y = tier.y * group.scale.y;
    if (material.current) {
      material.current.opacity = damp(material.current.opacity, on ? 0.95 : 0.22, 6, delta);
      material.current.emissiveIntensity = damp(material.current.emissiveIntensity, hover ? 1.1 : on ? 0.45 : 0.15, 8, delta);
    }
  });
  const pick = (event: ThreeEvent<MouseEvent>) => { event.stopPropagation(); onPick?.(tier.field); };
  return <group ref={ref} scale={[1, 0.02, 1]}>
    <RoundedBox args={tier.size} radius={0.08} smoothness={4}
      onClick={pick} onPointerOver={event => { event.stopPropagation(); setHover(true); document.body.style.cursor = 'pointer'; }}
      onPointerOut={() => { setHover(false); document.body.style.cursor = ''; }}>
      <meshPhysicalMaterial ref={material} color={tier.color} emissive={tier.color} emissiveIntensity={0.15} transparent opacity={0.22}
        metalness={0.3} roughness={0.18} clearcoat={1} />
    </RoundedBox>
    {hover && <Html center position={[0, tier.size[1] / 2 + 0.35, 0]} style={{ pointerEvents: 'none' }}>
      <span className="whitespace-nowrap rounded-lg bg-[var(--surface-raised)] px-2 py-1 text-xs font-semibold shadow">{on ? tier.label : 'Add ' + tier.label.toLowerCase()}</span>
    </Html>}
  </group>;
}

/** The admin's beacon on top, lit once the email is in, plus the two departments every organization starts with. */
function Beacon({ on, ready, onPick }: { on: boolean; ready: boolean; onPick?: ForgeProps['onPick'] }) {
  const beacon = useRef<THREE.Mesh>(null);
  const pods = useRef<THREE.Group>(null);
  useFrame(({ clock }, delta) => {
    if (beacon.current) {
      const scale = damp(beacon.current.scale.x, on ? 1 : 0.001, 7, delta);
      beacon.current.scale.setScalar(scale);
      beacon.current.position.y = 2.35 + Math.sin(clock.elapsedTime * 2) * 0.06;
    }
    if (pods.current) {
      const scale = damp(pods.current.scale.x, ready ? 1 : 0.001, 5, delta);
      pods.current.scale.setScalar(scale);
      pods.current.rotation.y += delta * 0.6;
    }
  });
  return <>
    <mesh ref={beacon} scale={0.001} onClick={event => { event.stopPropagation(); onPick?.('email'); }}>
      <icosahedronGeometry args={[0.28, 2]} />
      <meshStandardMaterial color="#ffb547" emissive="#ffb547" emissiveIntensity={1.6} toneMapped={false} />
    </mesh>
    <group ref={pods} position={[0, 0.9, 0]} scale={0.001}>
      {[['#34d39b', 0], ['#ff5c8a', Math.PI]].map(([color, angle]) => <mesh key={color as string}
        position={[Math.cos(angle as number) * 2, 0, Math.sin(angle as number) * 2]}>
        <sphereGeometry args={[0.2, 24, 24]} /><meshStandardMaterial color={color as string} emissive={color as string} emissiveIntensity={0.9} />
      </mesh>)}
    </group>
  </>;
}

/** A shockwave ring and a column of light when an organization is created. */
function Launch({ launches }: { launches: number }) {
  const ring = useRef<THREE.Mesh>(null);
  const column = useRef<THREE.Mesh>(null);
  const started = useRef<number | null>(null);
  const seen = useRef(launches);
  useFrame(({ clock }) => {
    if (launches !== seen.current) { seen.current = launches; started.current = clock.elapsedTime; }
    const t = started.current === null ? 1 : Math.min(1, (clock.elapsedTime - started.current) / 1.6);
    if (ring.current) {
      ring.current.scale.setScalar(0.2 + t * 5);
      (ring.current.material as THREE.MeshBasicMaterial).opacity = t < 1 ? 1 - t : 0;
    }
    if (column.current) {
      column.current.scale.y = t < 1 ? Math.sin(t * Math.PI) * 6 : 0.001;
      (column.current.material as THREE.MeshBasicMaterial).opacity = t < 1 ? 0.5 * (1 - t) : 0;
    }
  });
  return <>
    <mesh ref={ring} rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.05, 0]}>
      <torusGeometry args={[1, 0.03, 12, 96]} /><meshBasicMaterial color="#a78bfa" transparent opacity={0} toneMapped={false} />
    </mesh>
    <mesh ref={column} position={[0, 3, 0]} scale={[1, 0.001, 1]}>
      <cylinderGeometry args={[0.35, 0.35, 1, 32, 1, true]} /><meshBasicMaterial color="#c4b5fd" transparent opacity={0} side={THREE.DoubleSide} toneMapped={false} />
    </mesh>
  </>;
}

/** Existing organizations as towers on an outer ring; new ones rise into place. */
function Neighbourhood({ tenants }: { tenants: ForgeProps['tenants'] }) {
  const group = useRef<THREE.Group>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  const towers = useMemo(() => tenants.slice(0, 24).map((tenant, index, list) => {
    const angle = (index / Math.max(list.length, 1)) * Math.PI * 2;
    const height = 0.5 + ((tenant.id.charCodeAt(0) + tenant.id.charCodeAt(1)) % 7) * 0.12;
    return { ...tenant, x: Math.cos(angle) * 4.4, z: Math.sin(angle) * 4.4, height };
  }), [tenants]);
  useFrame((_, delta) => {
    group.current?.children.forEach(child => child.scale.setScalar(damp(child.scale.x, 1, 4, delta)));
  });
  return <group ref={group}>{towers.map(tower => <group key={tower.id} position={[tower.x, 0, tower.z]} scale={0.001}
    onPointerOver={event => { event.stopPropagation(); setHovered(tower.id); }} onPointerOut={() => setHovered(null)}>
    <mesh position={[0, tower.height / 2, 0]}>
      <boxGeometry args={[0.45, tower.height, 0.45]} />
      <meshStandardMaterial color={tower.status === 'ACTIVE' ? '#6d7cf5' : '#ff5c8a'} emissive={tower.status === 'ACTIVE' ? '#3b49c9' : '#a3214a'}
        emissiveIntensity={hovered === tower.id ? 1 : 0.35} metalness={0.4} roughness={0.3} />
    </mesh>
    {hovered === tower.id && <Html center position={[0, tower.height + 0.35, 0]} style={{ pointerEvents: 'none' }}>
      <span className="whitespace-nowrap rounded-lg bg-[var(--surface-raised)] px-2 py-1 text-xs font-semibold shadow">{tower.name}</span></Html>}
  </group>)}</group>;
}

function Ground() {
  return <>
    <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.01, 0]}>
      <circleGeometry args={[5.4, 96]} /><meshStandardMaterial color="#8b7cf6" transparent opacity={0.08} />
    </mesh>
    {[1.9, 4.4].map(radius => <mesh key={radius} rotation={[-Math.PI / 2, 0, 0]}>
      <ringGeometry args={[radius - 0.015, radius + 0.015, 128]} /><meshBasicMaterial color="#a78bfa" transparent opacity={0.35} />
    </mesh>)}
  </>;
}

export default function OrgForge({ filled, tenants, launches, onPick, height = 420 }: ForgeProps) {
  const reduced = typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const [launching, setLaunching] = useState(false);
  useEffect(() => {
    if (!launches) return;
    setLaunching(true);
    const timer = window.setTimeout(() => setLaunching(false), 900);
    return () => window.clearTimeout(timer);
  }, [launches]);
  const ready = filled.name && filled.slug && filled.fullName && filled.email;
  return <div style={{ height }} className="relative">
    <Canvas camera={{ position: [8.6, 7.4, 8.6], fov: 36 }} dpr={[1, 1.8]} gl={{ alpha: true, antialias: true }}
      onPointerMissed={() => { document.body.style.cursor = ''; }}>
      <ambientLight intensity={0.55} />
      <pointLight position={[4, 7, 4]} intensity={90} color="#e9d5ff" />
      <pointLight position={[-5, 3, -3]} intensity={40} color="#7f9bff" />
      <Ground />
      <Neighbourhood tenants={tenants} />
      {tiers.map(tier => <Tier key={tier.field} tier={tier} on={filled[tier.field]} launching={launching} onPick={onPick} />)}
      <Beacon on={filled.email && !launching} ready={Boolean(ready) && !launching} onPick={onPick} />
      <Launch launches={launches} />
      <OrbitControls enableZoom={false} enablePan={false} autoRotate={!reduced} autoRotateSpeed={0.5}
        minPolarAngle={0.5} maxPolarAngle={1.35} target={[0, 0.3, 0]} />
    </Canvas>
  </div>;
}
