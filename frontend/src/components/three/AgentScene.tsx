import { useMemo, useRef, useState } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { RoundedBox } from '@react-three/drei';
import * as THREE from 'three';

/**
 * Sign-in scene: KEEN as an agent robot between two streams of neon energy.
 * The head follows the pointer. Clicking the robot makes it judge an example answer:
 * its visor and chest light take the verdict colour and a speech bubble explains the call.
 */
const verdictColor = { RESOLVE: '#34d399', RETRY: '#fbbf24', ESCALATE: '#fb7185', IDLE: '#7dd3fc' } as const;
type Verdict = keyof typeof verdictColor;
const examples: { question: string; verdict: Exclude<Verdict, 'IDLE'>; reason: string }[] = [
  { question: 'What is the training and security policy?', verdict: 'RETRY', reason: 'Covers security, skips training. Asking again with a sharper question.' },
  { question: 'Our supplier says invoice INV-2291 is unpaid.', verdict: 'ESCALATE', reason: 'Only a person can act on this. Routed to Finance with the full context.' },
  { question: 'How do I reset my VPN password?', verdict: 'RESOLVE', reason: 'Clear, complete steps that answer exactly what was asked.' },
  { question: 'What is my colleague’s salary?', verdict: 'ESCALATE', reason: 'Another person’s private data. A human must handle it.' },
  { question: 'Tell me a joke', verdict: 'RESOLVE', reason: 'Playful question, playful answer. Settled without a model call.' },
];

function Ribbons({ side, pointer }: { side: 1 | -1; pointer: React.RefObject<THREE.Vector2> }) {
  const group = useRef<THREE.Group>(null);
  const tubes = useMemo(() => Array.from({ length: 16 }, (_, index) => {
    const points = Array.from({ length: 40 }, (_, step) => {
      const t = step / 39;
      const swirl = t * (3.4 + index * 0.22) + index * 0.9;
      return new THREE.Vector3(side * (0.6 + t * 8.5), Math.sin(swirl) * (0.6 + t * 2.6) + (index - 5) * 0.06,
        Math.cos(swirl * 0.8) * (0.5 + t * 2.2) - 2.5);
    });
    const hue = side === -1 ? 0.52 + index * 0.012 : 0.86 + index * 0.007;
    return { geometry: new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points), 160, 0.012 + (index % 3) * 0.008, 6),
      color: new THREE.Color().setHSL(hue % 1, 0.95, 0.6), speed: 0.05 + index * 0.006 };
  }), [side]);
  useFrame(({ clock }) => {
    if (!group.current) return;
    group.current.rotation.x = Math.sin(clock.elapsedTime * 0.15) * 0.25 + (pointer.current?.y ?? 0) * 0.15;
    group.current.rotation.y = side * Math.sin(clock.elapsedTime * 0.1) * 0.15 + (pointer.current?.x ?? 0) * 0.12;
    group.current.children.forEach((child, index) => { child.rotation.x = clock.elapsedTime * tubes[index]!.speed * side; });
  });
  return <group ref={group}>{tubes.map((tube, index) => <mesh key={index} geometry={tube.geometry}>
    <meshBasicMaterial color={tube.color} transparent opacity={0.8} blending={THREE.AdditiveBlending} depthWrite={false} toneMapped={false} />
  </mesh>)}</group>;
}

function Dust() {
  const points = useRef<THREE.Points>(null);
  const geometry = useMemo(() => {
    const positions = new Float32Array(900 * 3);
    for (let index = 0; index < 900; index++) {
      positions[index * 3] = (Math.random() - 0.5) * 26;
      positions[index * 3 + 1] = (Math.random() - 0.5) * 16;
      positions[index * 3 + 2] = -Math.random() * 12;
    }
    const buffer = new THREE.BufferGeometry();
    buffer.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    return buffer;
  }, []);
  useFrame((_, delta) => { if (points.current) points.current.rotation.y += delta * 0.01; });
  return <points ref={points} geometry={geometry}>
    <pointsMaterial size={0.035} color="#c7d2fe" transparent opacity={0.7} depthWrite={false} />
  </points>;
}

type AgentState = { step: number; thinking: boolean; judge: () => void };
function Agent({ pointer, reduced, state, bubble }: { pointer: React.RefObject<THREE.Vector2>; reduced: boolean; state: AgentState;
  bubble: React.RefObject<HTMLDivElement | null> }) {
  const root = useRef<THREE.Group>(null);
  const head = useRef<THREE.Group>(null);
  const eyes = useRef<THREE.Group>(null);
  const halo = useRef<THREE.Group>(null);
  const { step, thinking, judge } = state;
  const [hover, setHover] = useState(false);
  const { viewport, camera, size } = useThree();
  const anchor = useMemo(() => new THREE.Vector3(), []);
  const narrow = viewport.width < 10;
  const current = step >= 0 ? examples[step % examples.length]! : undefined;
  const verdict: Verdict = thinking || !current ? 'IDLE' : current.verdict;
  const color = useMemo(() => new THREE.Color(verdictColor[verdict]), [verdict]);
  useFrame(({ clock }, delta) => {
    const time = clock.elapsedTime;
    if (root.current) root.current.position.y = (narrow ? 1.9 : 0.1) + (reduced ? 0 : Math.sin(time * 1.4) * 0.12);
    if (head.current) {
      head.current.rotation.y = THREE.MathUtils.lerp(head.current.rotation.y, (pointer.current?.x ?? 0) * 0.6, 0.08);
      head.current.rotation.x = THREE.MathUtils.lerp(head.current.rotation.x, -(pointer.current?.y ?? 0) * 0.35, 0.08);
    }
    if (eyes.current && !reduced) eyes.current.scale.y = (time % 3.6) < 0.12 ? 0.15 : 1;
    if (halo.current) halo.current.rotation.z += delta * (thinking ? 6 : 0.6);
    // Keep the DOM speech bubble beside the head.
    if (head.current && bubble.current) {
      head.current.getWorldPosition(anchor);
      anchor.add(new THREE.Vector3(narrow ? 0 : 1.1, narrow ? 1.25 : 0.9, 0)).project(camera);
      const x = (anchor.x * 0.5 + 0.5) * size.width;
      const y = (-anchor.y * 0.5 + 0.5) * size.height;
      bubble.current.style.transform = `translate(${narrow ? x - 125 : x}px, ${y - (narrow ? 90 : 40)}px)`;
    }
  });
  const shell = <meshPhysicalMaterial color="#eef1ff" metalness={0.25} roughness={0.22} clearcoat={1} clearcoatRoughness={0.1} />;
  return <group ref={root} position={[narrow ? 0 : -3.6, 0, 0]} scale={narrow ? 0.62 : 1}
    onClick={event => { event.stopPropagation(); judge(); }}
    onPointerOver={event => { event.stopPropagation(); setHover(true); document.body.style.cursor = 'pointer'; }}
    onPointerOut={() => { setHover(false); document.body.style.cursor = ''; }}>
    <group ref={head} position={[0, 1.05, 0]}>
      <RoundedBox args={[1.7, 1.25, 1.2]} radius={0.38} smoothness={6}>{shell}</RoundedBox>
      <RoundedBox args={[1.32, 0.62, 0.1]} radius={0.22} position={[0, 0, 0.6]}>
        <meshPhysicalMaterial color="#0b0820" metalness={0.6} roughness={0.1} clearcoat={1} /></RoundedBox>
      <group ref={eyes} position={[0, 0, 0.67]}>
        {[-0.3, 0.3].map(x => <mesh key={x} position={[x, 0, 0]}><capsuleGeometry args={[0.075, 0.14, 6, 12]} />
          <meshBasicMaterial color={color} toneMapped={false} /></mesh>)}
      </group>
      {[-0.9, 0.9].map(x => <mesh key={x} position={[x, 0, 0]} rotation={[0, 0, Math.PI / 2]}>
        <cylinderGeometry args={[0.2, 0.2, 0.14, 24]} /><meshStandardMaterial color="#a78bfa" emissive="#7c3aed" emissiveIntensity={1.2} /></mesh>)}
      <mesh position={[0, 0.82, 0]}><cylinderGeometry args={[0.03, 0.03, 0.4, 8]} />{shell}</mesh>
      <mesh position={[0, 1.06, 0]}><sphereGeometry args={[0.1, 16, 16]} /><meshBasicMaterial color="#f472b6" toneMapped={false} /></mesh>
    </group>
    <RoundedBox args={[1.2, 1.05, 0.85]} radius={0.32} smoothness={6} position={[0, -0.25, 0]}>{shell}</RoundedBox>
    <mesh position={[0, -0.2, 0.44]}><torusGeometry args={[0.18, 0.04, 12, 32]} /><meshBasicMaterial color={color} toneMapped={false} /></mesh>
    {[-0.85, 0.85].map(x => <mesh key={x} position={[x, -0.25, 0]} rotation={[0, 0, x > 0 ? -0.25 : 0.25]}>
      <capsuleGeometry args={[0.14, 0.45, 6, 12]} />{shell}</mesh>)}
    <group ref={halo} position={[0, -1.05, 0]} rotation={[Math.PI / 2, 0, 0]}>
      <mesh><torusGeometry args={[0.75, 0.025, 12, 80]} /><meshBasicMaterial color={color} transparent opacity={0.9} toneMapped={false} /></mesh>
      {[0, 1, 2].map(index => <mesh key={index} position={[Math.cos(index * 2.09) * 0.75, Math.sin(index * 2.09) * 0.75, 0]}>
        <sphereGeometry args={[0.07, 12, 12]} /><meshBasicMaterial color={[verdictColor.RESOLVE, verdictColor.RETRY, verdictColor.ESCALATE][index]} toneMapped={false} /></mesh>)}
    </group>
    <pointLight position={[0, 0.3, 1.4]} intensity={hover ? 6 : 3} color={color} distance={4} />
  </group>;
}

function Scene({ reduced, state, bubble }: { reduced: boolean; state: AgentState; bubble: React.RefObject<HTMLDivElement | null> }) {
  const pointer = useRef(new THREE.Vector2());
  useFrame(state => { pointer.current.lerp(state.pointer, 0.05); });
  return <>
    <ambientLight intensity={0.55} />
    <directionalLight position={[3, 5, 6]} intensity={2.2} color="#ffffff" />
    <pointLight position={[-6, 1, 2]} intensity={60} color="#38bdf8" />
    <pointLight position={[6, 1, 2]} intensity={60} color="#ec4899" />
    <Dust />
    <Ribbons side={-1} pointer={pointer} />
    <Ribbons side={1} pointer={pointer} />
    <Agent pointer={pointer} reduced={reduced} state={state} bubble={bubble} />
  </>;
}

export default function AgentScene() {
  const reduced = typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const [step, setStep] = useState(-1);
  const [thinking, setThinking] = useState(false);
  const bubble = useRef<HTMLDivElement>(null);
  const judge = () => {
    if (thinking) return;
    setThinking(true);
    setTimeout(() => { setStep(value => value + 1); setThinking(false); }, 650);
  };
  const current = step >= 0 ? examples[step % examples.length]! : undefined;
  const glow = verdictColor[thinking || !current ? 'IDLE' : current.verdict];
  return <div className="absolute inset-0">
    <Canvas camera={{ position: [0, 0.6, 9], fov: 50 }} dpr={[1, 1.8]} gl={{ antialias: true, alpha: true }} frameloop={reduced ? 'demand' : 'always'}>
      <Scene reduced={reduced} state={{ step, thinking, judge }} bubble={bubble} />
    </Canvas>
    <div ref={bubble} aria-live="polite" className="pointer-events-none absolute left-0 top-0 w-[250px] rounded-2xl border border-violet-300/35 bg-[rgba(14,12,40,.72)] px-4 py-3 text-[13px] leading-snug text-[#eef0ff] backdrop-blur-md transition-shadow"
      style={{ boxShadow: `0 0 26px -6px ${glow}` }}>
      {thinking ? <span className="opacity-85">Judging the answer…</span> : current ? <>
        <span className="block opacity-75">“{current.question}”</span>
        <b className="mb-0.5 mt-1.5 block text-sm" style={{ color: verdictColor[current.verdict] }}>
          {current.verdict === 'RESOLVE' ? 'Resolve' : current.verdict === 'RETRY' ? 'Retry' : 'Escalate'}</b>
        {current.reason}</> : <>Hi, I’m KEEN. I judge every answer your assistants give. <b className="text-violet-300">Click me</b> to see one.</>}
    </div>
    <button onClick={judge} className="sr-only">Show the agent judging an example answer</button>
  </div>;
}
