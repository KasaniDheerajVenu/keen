import { useMemo, useRef } from 'react';
import { Canvas, useFrame } from '@react-three/fiber';
import * as THREE from 'three';

/**
 * Answers stream in from the left as pale orbs, pass through a faceted gilded prism (the judge),
 * and leave as three fanned beams: resolve, retry and escalate, in proportion to the mix.
 */
const verdicts = [
  { color: '#34d39b', lane: 0.9 },
  { color: '#ffb547', lane: 0 },
  { color: '#ff5c8a', lane: -0.9 },
];

function Stream({ mix, reduced }: { mix: [number, number, number]; reduced: boolean }) {
  const group = useRef<THREE.Group>(null);
  const prism = useRef<THREE.Mesh>(null);
  const halo = useRef<THREE.Mesh>(null);
  const total = mix[0] + mix[1] + mix[2] || 1;
  const orbs = useMemo(() => Array.from({ length: 54 }, (_, index) => {
    const share = (index * 0.618) % 1;
    const verdict = share < mix[0] / total ? 0 : share < (mix[0] + mix[1]) / total ? 1 : 2;
    return { offset: index / 54, verdict, wobble: Math.sin(index * 12.9898) * 0.35, speed: 0.07 + (index % 7) * 0.004 };
  }), [mix, total]);
  const pale = useMemo(() => new THREE.Color('#fff3cf'), []);
  const colors = useMemo(() => verdicts.map(item => new THREE.Color(item.color)), []);
  useFrame(({ clock }, delta) => {
    if (prism.current && !reduced) { prism.current.rotation.y += delta * 0.4; prism.current.rotation.x += delta * 0.15; }
    if (halo.current && !reduced) halo.current.rotation.z -= delta * 0.2;
    group.current?.children.forEach((child, index) => {
      const orb = orbs[index]!;
      const t = reduced ? orb.offset : (orb.offset + clock.elapsedTime * orb.speed) % 1;
      const mesh = child as THREE.Mesh;
      const material = mesh.material as THREE.MeshBasicMaterial;
      if (t < 0.5) {
        // Incoming: converge from a wide band on the left into the prism.
        const progress = t / 0.5;
        mesh.position.set(-6 + progress * 6, orb.wobble * (1 - progress) * 2.2, Math.sin(index) * (1 - progress));
        material.color.copy(pale);
        mesh.scale.setScalar(0.8 + progress * 0.4);
      } else {
        // Outgoing: fan into the verdict lane.
        const progress = (t - 0.5) / 0.5;
        const lane = verdicts[orb.verdict]!.lane;
        mesh.position.set(progress * 6, lane * progress * 2.4 + orb.wobble * 0.15, 0);
        material.color.copy(colors[orb.verdict]!);
        mesh.scale.setScalar(1.2 - progress * 0.4);
      }
    });
  });
  return <>
    <mesh ref={prism}>
      <icosahedronGeometry args={[1.05, 0]} />
      <meshPhysicalMaterial color="#ffd76a" metalness={0.55} roughness={0.2} clearcoat={1} emissive="#b8860b" emissiveIntensity={0.55} flatShading />
    </mesh>
    <mesh ref={halo} rotation={[Math.PI / 2.2, 0, 0]}>
      <torusGeometry args={[1.7, 0.02, 12, 120]} />
      <meshStandardMaterial color="#ffd76a" metalness={1} roughness={0.3} emissive="#6b4a00" emissiveIntensity={0.4} />
    </mesh>
    {verdicts.map(item => <mesh key={item.color} position={[3.3, item.lane * 1.3, 0]} rotation={[0, 0, Math.atan2(item.lane * 2.4, 6)]}>
      <boxGeometry args={[6.4, 0.012, 0.012]} /><meshBasicMaterial color={item.color} transparent opacity={0.35} /></mesh>)}
    <group ref={group}>{orbs.map((_, index) => <mesh key={index}><sphereGeometry args={[0.075, 12, 12]} />
      <meshBasicMaterial toneMapped={false} /></mesh>)}</group>
  </>;
}

export default function VerdictPrism({ mix = [62, 26, 12], height = 420 }: { mix?: [number, number, number]; height?: number }) {
  const reduced = typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  return <div style={{ height }} aria-hidden="true">
    <Canvas camera={{ position: [0, 0.6, 8.5], fov: 45 }} dpr={[1, 1.8]} gl={{ alpha: true, antialias: true }}>
      <ambientLight intensity={0.45} />
      <pointLight position={[2, 4, 5]} intensity={80} color="#ffe39a" />
      <pointLight position={[-4, -2, 3]} intensity={40} color="#7f9bff" />
      <Stream mix={mix} reduced={reduced} />
    </Canvas>
  </div>;
}
