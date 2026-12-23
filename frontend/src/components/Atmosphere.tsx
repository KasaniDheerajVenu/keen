import { useEffect, useRef } from 'react';

/**
 * Ambient background: slow drifting specks and soft bokeh, tinted by the current theme.
 * Pauses when the tab is hidden and stays still for reduced-motion users.
 */
export function Atmosphere({ density = 1 }: { density?: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const element = canvas.current;
    const context = element?.getContext('2d');
    if (!element || !context) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let frame = 0;
    let width = 0, height = 0;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const resize = () => {
      width = element.clientWidth; height = element.clientHeight;
      element.width = width * ratio; element.height = height * ratio;
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
    };
    resize();
    const palette = () => document.documentElement.dataset.theme === 'light'
      ? { dots: ['124,58,237', '219,39,119', '99,102,241'], bokeh: ['168,85,247', '236,72,153', '129,140,248'], dotAlpha: .35, bokehAlpha: .1 }
      : { dots: ['255,255,255', '244,114,182', '125,211,252'], bokeh: ['96,165,250', '167,139,250', '244,114,182'], dotAlpha: .75, bokehAlpha: .09 };
    const count = Math.round((width * height) / 14000 * density);
    const specks = Array.from({ length: count }, (_, index) => ({ x: Math.random() * width, y: Math.random() * height,
      r: Math.random() * 1.6 + .4, vx: (Math.random() - .5) * .08, vy: -Math.random() * .12 - .02, tint: index % 3, phase: Math.random() * 6.28 }));
    const bokeh = Array.from({ length: Math.round(count / 6) }, (_, index) => ({ x: Math.random() * width, y: Math.random() * height,
      r: Math.random() * 34 + 10, vx: (Math.random() - .5) * .05, vy: (Math.random() - .5) * .05, tint: index % 3 }));
    const draw = (time: number) => {
      const colors = palette();
      context.clearRect(0, 0, width, height);
      for (const blob of bokeh) {
        if (!reduced) { blob.x = (blob.x + blob.vx + width) % width; blob.y = (blob.y + blob.vy + height) % height; }
        context.beginPath(); context.arc(blob.x, blob.y, blob.r, 0, Math.PI * 2);
        context.fillStyle = `rgba(${colors.bokeh[blob.tint]},${colors.bokehAlpha})`; context.fill();
      }
      for (const speck of specks) {
        if (!reduced) { speck.x = (speck.x + speck.vx + width) % width; speck.y = speck.y + speck.vy < 0 ? height : speck.y + speck.vy; }
        const twinkle = .55 + .45 * Math.sin(time / 900 + speck.phase);
        context.beginPath(); context.arc(speck.x, speck.y, speck.r, 0, Math.PI * 2);
        context.fillStyle = `rgba(${colors.dots[speck.tint]},${colors.dotAlpha * twinkle})`; context.fill();
      }
      if (!reduced && !document.hidden) frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    const resume = () => { if (!document.hidden && !reduced) { cancelAnimationFrame(frame); frame = requestAnimationFrame(draw); } };
    window.addEventListener('resize', resize);
    document.addEventListener('visibilitychange', resume);
    return () => { cancelAnimationFrame(frame); window.removeEventListener('resize', resize); document.removeEventListener('visibilitychange', resume); };
  }, [density]);
  return <canvas ref={canvas} aria-hidden="true" className="pointer-events-none fixed inset-0 -z-10 h-full w-full" />;
}
