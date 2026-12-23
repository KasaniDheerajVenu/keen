import { useMemo, useRef } from 'react';
import { Canvas, useFrame } from '@react-three/fiber';
import * as THREE from 'three';

/**
 * A gilded armillary sphere: three rings for resolve, retry and escalate whose thickness follows
 * the decision mix, orbited by verdict orbs. Used on sign-in and as the decision-mix centrepiece.
 */
function Rings({ mix, reduced }: { mix: { resolve: number; retry: number; escalate: number }; reduced: boolean }) {
  const group = useRef<THREE.Group>(null);
  const orbs = useRef<THREE.Group>(null);
  const total = Math.max(1, mix.resolve + mix.retry + mix.escalate);
  const rings = [
    { color: '#34d39b', share: mix.resolve / total, tilt: [0.3, 0, 0.2] as const, radius: 2.1 },
    { color: '#ffb547', share: mix.retry / total, tilt: [1.2, 0.4, 0] as const, radius: 1.75 },
    { color: '#ff5c8a', share: mix.escalate / total, tilt: [-0.6, 1.1, 0.3] as const, radius: 1.4 },
  ];
  const seeds = useMemo(() => Array.from({ length: 30 }, (_, index) => ({ ring: index % 3, phase: Math.random() * Math.PI * 2, speed: 0.3 + Math.random() * 0.5 })), []);
  useFrame(({ clock }, delta) => {
    if (reduced) return;
    if (group.current) { group.current.rotation.y += delta * 0.18; group.current.rotation.x = Math.sin(clock.elapsedTime * 0.2) * 0.15; }
    orbs.current?.children.forEach((child, index) => {
      const seed = seeds[index]!;
      const ring = rings[seed.ring]!;
      const angle = seed.phase + clock.elapsedTime * seed.speed;
      const point = new THREE.Vector3(Math.cos(angle) * ring.radius, Math.sin(angle) * ring.radius, 0)
        .applyEuler(new THREE.Euler(...ring.tilt));
      child.position.copy(point);
    });
  });
  return <group ref={group}>
    <mesh><sphereGeometry args={[0.62, 48, 48]} />
      <meshPhysicalMaterial color="#1f3ab8" emissive="#12236e" emissiveIntensity={0.6} metalness={0.4} roughness={0.15} clearcoat={1} /></mesh>
    <mesh><torusGeometry args={[2.5, 0.04, 16, 160]} /><meshStandardMaterial color="#a78bfa" metalness={1} roughness={0.25} /></mesh>
    <mesh rotation={[Math.PI / 2, 0, 0]}><torusGeometry args={[2.5, 0.03, 16, 160]} /><meshStandardMaterial color="#a78bfa" metalness={1} roughness={0.25} /></mesh>
    {rings.map(ring => <mesh key={ring.color} rotation={ring.tilt as unknown as THREE.Euler}>
      <torusGeometry args={[ring.radius, 0.025 + ring.share * 0.14, 20, 160]} />
      <meshPhysicalMaterial color={ring.color} emissive={ring.color} emissiveIntensity={0.55} metalness={0.5} roughness={0.2} clearcoat={1} />
    </mesh>)}
    <group ref={orbs}>{seeds.map((seed, index) => <mesh key={index}><sphereGeometry args={[0.06, 10, 10]} />
      <meshBasicMaterial color={rings[seed.ring]!.color} toneMapped={false} /></mesh>)}</group>
  </group>;
}

export default function Armillary({ mix = { resolve: 6, retry: 3, escalate: 1 }, height = 320 }: { mix?: { resolve: number; retry: number; escalate: number }; height?: number }) {
  const reduced = typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  return <div style={{ height }} aria-hidden="true">
    <Canvas camera={{ position: [0, 0, 7], fov: 40 }} dpr={[1, 1.8]} gl={{ alpha: true, antialias: true }}>
      <ambientLight intensity={0.4} />
      <pointLight position={[3, 4, 5]} intensity={70} color="#c4b5fd" />
      <pointLight position={[-4, -3, 2]} intensity={35} color="#7f9bff" />
      <Rings mix={mix} reduced={reduced} />
    </Canvas>
  </div>;
}
