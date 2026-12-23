import { useMemo, useRef, useState } from 'react';
import { Canvas, useFrame } from '@react-three/fiber';
import { Html, Line, OrbitControls } from '@react-three/drei';
import * as THREE from 'three';
import { layerNames, ms } from '../../lib/utils';

export interface CitadelLayer { layer: string; latencyMs: number | null; count?: number; status?: 'ok' | 'slow' | 'failed' | 'skipped' | 'decided'; detail?: string }
export interface CitadelProps {
  layers: CitadelLayer[];
  mix?: { resolve: number; retry: number; escalate: number };
  selected?: string | null;
  onSelect?: (layer: string) => void;
  height?: number;
  /** Highlights where a single evaluation stopped (its decision layer). */
  decidedAt?: string;
}

const statusColor = { ok: '#7dd3fc', slow: '#ffb547', failed: '#ff5c8a', skipped: '#59608f', decided: '#34d39b' } as const;
// Synchronous L0–L6 climb a ceremonial arc; L7 sits apart because it runs after the response.
function position(index: number): [number, number, number] {
  if (index === 7) return [4.6, -1.7, -1.4];
  return [-4.5 + index * 1.5, -1.5 + index * 0.5, Math.sin(index / 6 * Math.PI) * 1.6 - 0.4];
}

function Gate({ layer, index, data, active, onSelect, reduced }: { layer: string; index: number; data?: CitadelLayer; active: boolean;
  onSelect?: (layer: string) => void; reduced: boolean }) {
  const crystal = useRef<THREE.Mesh>(null);
  const ring = useRef<THREE.Mesh>(null);
  const [hover, setHover] = useState(false);
  const color = statusColor[data?.status ?? (data ? 'ok' : 'skipped')];
  const size = 0.32 + Math.min(0.28, (data?.latencyMs ?? 0) / 4000);
  useFrame((_, delta) => {
    if (reduced) return;
    if (crystal.current) crystal.current.rotation.y += delta * (active || hover ? 1.6 : 0.5);
    if (ring.current) ring.current.rotation.z += delta * 0.25;
  });
  const [x, y, z] = position(index);
  return <group position={[x, y, z]}>
    <mesh ref={ring} rotation={[Math.PI / 2.4, 0, 0]}>
      <torusGeometry args={[size + 0.32, 0.045, 16, 64]} />
      <meshStandardMaterial color="#a78bfa" metalness={0.9} roughness={0.25} emissive="#4c1d95" emissiveIntensity={active ? 0.9 : 0.3} />
    </mesh>
    <mesh ref={crystal} onClick={event => { event.stopPropagation(); onSelect?.(layer); }}
      onPointerOver={event => { event.stopPropagation(); setHover(true); document.body.style.cursor = 'pointer'; }}
      onPointerOut={() => { setHover(false); document.body.style.cursor = ''; }}>
      <octahedronGeometry args={[size, 0]} />
      <meshPhysicalMaterial color={color} emissive={color} emissiveIntensity={active || hover ? 1.1 : 0.45} metalness={0.3} roughness={0.12}
        clearcoat={1} transparent opacity={0.92} />
    </mesh>
    <Html center distanceFactor={9} position={[0, size + 0.62, 0]} style={{ pointerEvents: 'none' }}>
      <div style={{ whiteSpace: 'nowrap', textAlign: 'center', fontFamily: 'Manrope Variable, sans-serif', fontSize: 12,
        color: '#eef0ff', textShadow: '0 1px 6px rgba(0,0,0,.85)', fontWeight: active ? 800 : 600 }}>
        L{layer} {layerNames[layer]?.name}<br /><span style={{ opacity: .8, fontWeight: 500 }}>{data?.latencyMs == null ? '—' : ms(data.latencyMs)}</span>
      </div>
    </Html>
  </group>;
}

function Procession({ mix, reduced }: { mix: { resolve: number; retry: number; escalate: number }; reduced: boolean }) {
  const group = useRef<THREE.Group>(null);
  const path = useMemo(() => new THREE.CatmullRomCurve3(Array.from({ length: 7 }, (_, index) => new THREE.Vector3(...position(index)))), []);
  const orbs = useMemo(() => {
    const total = Math.max(1, mix.resolve + mix.retry + mix.escalate);
    const count = 24;
    return Array.from({ length: count }, (_, index) => {
      const share = index / count;
      const color = share < mix.resolve / total ? '#34d39b' : share < (mix.resolve + mix.retry) / total ? '#ffb547' : '#ff5c8a';
      return { offset: index / count, color, speed: 0.06 + (index % 5) * 0.006 };
    });
  }, [mix.resolve, mix.retry, mix.escalate]);
  useFrame(({ clock }) => {
    if (!group.current) return;
    group.current.children.forEach((child, index) => {
      const orb = orbs[index]!;
      const t = reduced ? orb.offset : (orb.offset + clock.elapsedTime * orb.speed) % 1;
      child.position.copy(path.getPointAt(t));
    });
  });
  return <group ref={group}>{orbs.map((orb, index) => <mesh key={index}>
    <sphereGeometry args={[0.07, 12, 12]} /><meshBasicMaterial color={orb.color} toneMapped={false} /></mesh>)}</group>;
}

export default function DecisionCitadel({ layers, mix, selected, onSelect, height = 380, decidedAt }: CitadelProps) {
  const reduced = typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const byLayer = new Map(layers.map(item => [item.layer, item]));
  const ids = ['0', '1', '2', '3', '4', '5', '6', '7'];
  const route = ids.slice(0, 7).map(id => position(Number(id)));
  return <div style={{ height }} className="relative overflow-hidden rounded-xl bg-[radial-gradient(circle_at_50%_30%,#1e1856,#06041a_70%)]">
    <Canvas camera={{ position: [0, 1, 10.5], fov: 46 }} dpr={[1, 1.8]} gl={{ antialias: true, alpha: true }}>
      <ambientLight intensity={0.35} />
      <pointLight position={[0, 4, 4]} intensity={60} color="#c4b5fd" />
      <pointLight position={[-5, -2, 3]} intensity={30} color="#7f9bff" />
      <pointLight position={[5, 1, -3]} intensity={25} color="#d27be6" />
      <Line points={route} color="#a78bfa" lineWidth={1.4} transparent opacity={0.5} />
      <Line points={[position(6), position(7)]} color="#d27be6" lineWidth={1} dashed dashSize={0.18} gapSize={0.14} />
      {ids.map((id, index) => <Gate key={id} layer={id} index={index} reduced={reduced}
        data={byLayer.get(id) ? { ...byLayer.get(id)!, status: decidedAt === id ? 'decided' : byLayer.get(id)!.status } : undefined}
        active={selected === id || decidedAt === id} onSelect={onSelect} />)}
      {mix && <Procession mix={mix} reduced={reduced} />}
      <OrbitControls enableZoom={false} enablePan={false} autoRotate={!reduced} autoRotateSpeed={0.35}
        minPolarAngle={Math.PI / 3} maxPolarAngle={Math.PI / 1.9} />
    </Canvas>
    <p className="pointer-events-none absolute bottom-2 left-3 text-[11px] text-[#d8cfae]">Drag to turn · click a crystal for that layer</p>
  </div>;
}
