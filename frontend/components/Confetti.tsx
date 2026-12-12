"use client";

/**
 * burstConfetti(): a one-shot canvas confetti burst in the stage colours. No dependency.
 * Creates its own full-screen canvas, removes it when done (~2.5 s). Respects reduced motion.
 */
// Test-pressing palette: promo red, fans blue, ink, kraft.
const COLORS = ["oklch(0.60 0.205 33)", "oklch(0.42 0.10 252)", "oklch(0.22 0.025 45)", "oklch(0.79 0.058 72)", "oklch(0.72 0.065 66)"];

export function burstConfetti(opts: { x?: number; y?: number; count?: number; spread?: number } = {}): void {
  if (typeof window === "undefined") return;
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const canvas = document.createElement("canvas");
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = window.innerWidth * dpr;
  canvas.height = window.innerHeight * dpr;
  Object.assign(canvas.style, { position: "fixed", inset: "0", width: "100vw", height: "100vh", pointerEvents: "none", zIndex: "9999" });
  document.body.appendChild(canvas);
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas.remove();
  ctx.scale(dpr, dpr);

  const ox = (opts.x ?? 0.5) * window.innerWidth;
  const oy = (opts.y ?? 0.55) * window.innerHeight;
  const spread = opts.spread ?? 1;
  const parts = Array.from({ length: opts.count ?? 160 }, () => {
    const a = -Math.PI / 2 + (Math.random() - 0.5) * Math.PI * 1.1 * spread;
    const sp = 9 + Math.random() * 13;
    return {
      x: ox,
      y: oy,
      vx: Math.cos(a) * sp,
      vy: Math.sin(a) * sp,
      w: 8 + Math.random() * 10,
      h: 5 + Math.random() * 7,
      r: Math.random() * Math.PI,
      vr: (Math.random() - 0.5) * 0.4,
      c: COLORS[Math.floor(Math.random() * COLORS.length)]!,
    };
  });

  const t0 = performance.now();
  const frame = (now: number) => {
    const t = now - t0;
    ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
    for (const p of parts) {
      p.vy += 0.42;
      p.vx *= 0.985;
      p.vy *= 0.985;
      p.x += p.vx;
      p.y += p.vy;
      p.r += p.vr;
      ctx.save();
      ctx.globalAlpha = Math.max(0, 1 - t / 2400);
      ctx.translate(p.x, p.y);
      ctx.rotate(p.r);
      ctx.fillStyle = p.c;
      ctx.fillRect(-p.w / 2, -p.h / 2, p.w, Math.abs(Math.cos(p.r * 2)) * p.h + 1);
      ctx.restore();
    }
    if (t < 2500) requestAnimationFrame(frame);
    else canvas.remove();
  };
  requestAnimationFrame(frame);
}
