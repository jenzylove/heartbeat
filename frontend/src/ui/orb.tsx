// The heart of the page: a sphere of light that beats. Each beat sends a ring out,
// like a run leaving the network. Plain canvas, no library.

import { useEffect, useRef } from "react";

type P = { x: number; y: number; z: number; halo: boolean; seed: number };

const PERIOD = 2200; // one beat, in ms: the same rhythm as the hero caption

function points(n: number, haloShare: number): P[] {
  const out: P[] = [];
  const core = Math.round(n * (1 - haloShare));
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < core; i++) {
    const y = 1 - (i / (core - 1)) * 2;
    const r = Math.sqrt(1 - y * y);
    const t = golden * i;
    out.push({ x: Math.cos(t) * r, y, z: Math.sin(t) * r, halo: false, seed: Math.random() });
  }
  for (let i = 0; i < n - core; i++) {
    const u = Math.random() * 2 - 1;
    const t = Math.random() * Math.PI * 2;
    const r = Math.sqrt(1 - u * u);
    const d = 1.08 + Math.pow(Math.random(), 2.2) * 0.55;
    out.push({ x: Math.cos(t) * r * d, y: u * d, z: Math.sin(t) * r * d, halo: true, seed: Math.random() });
  }
  return out;
}

function sprite(color: string, size: number) {
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const g = c.getContext("2d")!;
  const grd = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  grd.addColorStop(0, "rgba(255,255,255,1)");
  grd.addColorStop(0.18, color);
  grd.addColorStop(1, "rgba(0,0,0,0)");
  g.fillStyle = grd;
  g.fillRect(0, 0, size, size);
  return c;
}

/** Envelope of one heartbeat: a strong lub, a softer dub, then rest. */
function beat(t: number) {
  const a = Math.exp(-Math.pow((t - 0.04) / 0.05, 2));
  const b = 0.55 * Math.exp(-Math.pow((t - 0.2) / 0.06, 2));
  return a + b;
}

export function Orb({ className = "", density = 1, onBeat }: { className?: string; density?: number; onBeat?: () => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const beatCb = useRef(onBeat);
  beatCb.current = onBeat;

  useEffect(() => {
    const cv = ref.current!;
    const ctx = cv.getContext("2d")!;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const pts = points(Math.round(2200 * density), 0.26);
    const violet = sprite("rgba(167,139,250,0.9)", 32);
    const pink = sprite("rgba(232,121,249,0.85)", 32);
    const white = sprite("rgba(237,233,254,0.95)", 32);
    let w = 0;
    let h = 0;
    let dpr = 1;
    const resize = () => {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      const r = cv.getBoundingClientRect();
      w = r.width;
      h = r.height;
      cv.width = Math.round(w * dpr);
      cv.height = Math.round(h * dpr);
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(cv);

    let mx = 0;
    let my = 0;
    const onMove = (e: PointerEvent) => {
      mx = (e.clientX / window.innerWidth - 0.5) * 2;
      my = (e.clientY / window.innerHeight - 0.5) * 2;
    };
    window.addEventListener("pointermove", onMove);

    let visible = true;
    const io = new IntersectionObserver(([en]) => (visible = en.isIntersecting));
    io.observe(cv);

    const rings: number[] = []; // start times of rings in flight
    let lastBeat = -1;
    let raf = 0;
    let rx = 0;
    let ry = 0;
    const t0 = performance.now();

    const draw = (now: number) => {
      raf = requestAnimationFrame(draw);
      if (!visible || w === 0) return;
      const el = now - t0;
      const n = Math.floor(el / PERIOD);
      const phase = (el % PERIOD) / PERIOD;
      if (n !== lastBeat && !reduce) {
        lastBeat = n;
        rings.push(now);
        beatCb.current?.();
      }
      const pulse = reduce ? 0 : beat(phase);

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      const R = Math.min(w, h) * 0.33 * (1 + pulse * 0.06);
      const cx = w / 2;
      const cy = h / 2;

      // the glow behind
      const glow = ctx.createRadialGradient(cx, cy, R * 0.2, cx, cy, R * 1.6);
      glow.addColorStop(0, `rgba(139,92,246,${0.22 + pulse * 0.18})`);
      glow.addColorStop(1, "rgba(139,92,246,0)");
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, w, h);

      // rings that leave on each beat
      for (let i = rings.length - 1; i >= 0; i--) {
        const age = (now - rings[i]) / 1600;
        if (age > 1) {
          rings.splice(i, 1);
          continue;
        }
        ctx.beginPath();
        ctx.arc(cx, cy, R * (1.02 + age * 0.9), 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(216,180,254,${Math.pow(1 - age, 2) * 0.28})`;
        ctx.lineWidth = 1;
        ctx.stroke();
      }

      const spin = reduce ? 0.6 : el * 0.00012;
      ry += ((spin + mx * 0.35) - ry) * 0.06;
      rx += ((0.32 + my * 0.2) - rx) * 0.06;
      const sy = Math.sin(ry);
      const cyr = Math.cos(ry);
      const sx = Math.sin(rx);
      const cxr = Math.cos(rx);

      ctx.globalCompositeOperation = "lighter";
      for (const p of pts) {
        // halo particles breathe out with the beat
        const k = p.halo ? 1 + pulse * 0.22 * (0.5 + p.seed) : 1;
        let x = p.x * k;
        let y = p.y * k;
        let z = p.z * k;
        const x1 = x * cyr - z * sy;
        const z1 = x * sy + z * cyr;
        const y1 = y * cxr - z1 * sx;
        const z2 = y * sx + z1 * cxr;
        x = x1;
        y = y1;
        z = z2;
        const depth = (z + 1.6) / 3.2; // 0 back, 1 front
        const twinkle = 0.75 + 0.25 * Math.sin(el * 0.002 + p.seed * 40);
        // the rim of the sphere glows brightest, like light through glass
        const rim = p.halo ? 0 : Math.pow(1 - Math.abs(z), 3);
        const a = (p.halo ? 0.55 : 0.35 + depth * 0.5 + rim * 0.9) * twinkle * (0.9 + pulse * 0.6);
        const s = (p.halo ? 5 + p.seed * 7 : 4.5 + depth * 5 + rim * 5) * (1 + pulse * 0.3) * (R / 200);
        const img = p.halo ? (p.seed > 0.6 ? pink : violet) : depth > 0.72 ? white : p.seed > 0.82 ? pink : violet;
        ctx.globalAlpha = Math.min(1, a);
        ctx.drawImage(img, cx + x * R - s / 2, cy + y * R - s / 2, s, s);
      }
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = "source-over";
    };
    raf = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      io.disconnect();
      window.removeEventListener("pointermove", onMove);
    };
  }, [density]);

  return <canvas ref={ref} className={`orb ${className}`} aria-hidden="true" />;
}

export const BEAT_MS = PERIOD;
