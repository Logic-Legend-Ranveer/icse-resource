import { useEffect, useRef } from 'react';

// --- engine start ---
/* Tuning — everything you'd want to change lives here. */
const AREA_PER_STAR = 12000; // px² of screen per star: lower = denser
const MIN_STARS = 26;
const MAX_STARS = 110;
const LINE_MAX_ALPHA = 0.3; // brightest a connecting line gets (0–1)
const CURSOR_RADIUS = 170; // how far from the pointer stars link to it
const CURSOR_RADIUS_SQ = CURSOR_RADIUS * CURSOR_RADIUS;
const REPEL_RADIUS = 140; // how far from the pointer stars get nudged away
const REPEL_RADIUS_SQ = REPEL_RADIUS * REPEL_RADIUS;

// Frame-rate caps (trimmed ~2ms below exact period so 60Hz jitter never drops to 30fps)
const IDLE_FRAME_MS = 31; // ~30 fps while drifting
const ACTIVE_FRAME_MS = 14; // ~60 fps during pointer interaction
const INTERACT_BOOST_MS = 900; // stay at 60fps briefly after pointer moves

// RGB triplets from the app palette (indigo-300 / violet-300 stars, indigo-400 lines)
const STAR_COLORS = ['165, 180, 252', '196, 181, 253'] as const;
const LINE_RGB = '129, 140, 248';
const CURSOR_RGB = '167, 139, 250';

const TAU = Math.PI * 2;
const LINE_BUCKETS = 5;
const CURSOR_BUCKETS = 4;

// Precomputed stroke colors — zero string allocations inside draw()
const LINE_STYLES = Array.from(
  { length: LINE_BUCKETS },
  (_, level) => `rgba(${LINE_RGB}, ${((level + 1) / LINE_BUCKETS) * LINE_MAX_ALPHA})`,
);
const CURSOR_STYLES = Array.from(
  { length: CURSOR_BUCKETS },
  (_, level) => `rgba(${CURSOR_RGB}, ${((level + 1) / CURSOR_BUCKETS) * 0.55})`,
);

interface StarSprite {
  canvas: HTMLCanvasElement;
  logicalSize: number;
}

interface Star {
  x: number;
  y: number;
  vx: number;
  vy: number;
  baseVx: number;
  baseVy: number;
  radius: number;
  phase: number;
  twinkleSpeed: number;
  colorIndex: 0 | 1;
  bright: boolean;
}

interface ConstellationController {
  setPaused: (paused: boolean) => void;
  destroy: () => void;
}

function createStarSprite(rgb: string, bright: boolean): StarSprite {
  const logicalSize = bright ? 18 : 8;
  const scale = 2; // tiny 2x texture stays crisp without scaling the whole viewport canvas
  const size = logicalSize * scale;
  const off = document.createElement('canvas');
  off.width = size;
  off.height = size;
  const octx = off.getContext('2d');
  if (octx) {
    const c = size / 2;
    if (bright) {
      const grad = octx.createRadialGradient(c, c, 0, c, c, c);
      grad.addColorStop(0, `rgba(${rgb}, 1)`);
      grad.addColorStop(0.15, `rgba(${rgb}, 0.95)`);
      grad.addColorStop(0.22, `rgba(${rgb}, 0.22)`);
      grad.addColorStop(0.55, `rgba(${rgb}, 0.08)`);
      grad.addColorStop(1, `rgba(${rgb}, 0)`);
      octx.fillStyle = grad;
      octx.fillRect(0, 0, size, size);
    } else {
      octx.fillStyle = `rgb(${rgb})`;
      octx.beginPath();
      octx.arc(c, c, 1.5 * scale, 0, TAU);
      octx.fill();
    }
  }
  return { canvas: off, logicalSize };
}

function startConstellation(canvas: HTMLCanvasElement, reducedMotion: boolean): ConstellationController {
  const ctx = canvas.getContext('2d', { alpha: true });
  if (!ctx) return { setPaused: () => {}, destroy: () => {} };

  const dotSprites: [StarSprite, StarSprite] = [
    createStarSprite(STAR_COLORS[0], false),
    createStarSprite(STAR_COLORS[1], false),
  ];
  const brightSprites: [StarSprite, StarSprite] = [
    createStarSprite(STAR_COLORS[0], true),
    createStarSprite(STAR_COLORS[1], true),
  ];

  const lowPower = (navigator.hardwareConcurrency || 4) <= 4;

  let width = 0;
  let height = 0;
  let linkDist = 120;
  let linkDistSq = linkDist * linkDist;
  let stars: Star[] = [];
  let raf = 0;
  let lastStepTime = 0;
  let lastInteractTime = -Infinity;
  let paused = false;
  let resizeTimer = 0;
  const pointer = { x: -9999, y: -9999, active: false };

  const lineBuckets: number[][] = Array.from({ length: LINE_BUCKETS }, () => []);
  const cursorBuckets: number[][] = Array.from({ length: CURSOR_BUCKETS }, () => []);
  let bucketD2Cutoffs: number[] = [];

  const rand = (min: number, max: number) => min + Math.random() * (max - min);

  function rebuildCutoffs() {
    linkDistSq = linkDist * linkDist;
    bucketD2Cutoffs = Array.from({ length: LINE_BUCKETS - 1 }, (_, idx) => {
      const frac = 1 - (idx + 1) / LINE_BUCKETS;
      return linkDistSq * frac * frac;
    });
  }

  function makeStar(): Star {
    const speed = rand(0.12, 0.3); // px per 1/60s
    const angle = rand(0, TAU);
    const vx = Math.cos(angle) * speed;
    const vy = Math.sin(angle) * speed;
    return {
      x: rand(0, width),
      y: rand(0, height),
      vx,
      vy,
      baseVx: vx,
      baseVy: vy,
      radius: rand(1.0, 2.0),
      phase: rand(0, TAU),
      twinkleSpeed: rand(0.5, 1.4),
      colorIndex: Math.random() < 0.5 ? 0 : 1,
      bright: Math.random() < 0.1,
    };
  }

  function resize() {
    width = window.innerWidth;
    height = window.innerHeight;
    if (width <= 0 || height <= 0) return;

    // 1x backing store cuts HiDPI fillrate by up to 4x with soft background stars staying smooth
    canvas.width = Math.round(width);
    canvas.height = Math.round(height);
    ctx!.setTransform(1, 0, 0, 1, 0, 0);

    linkDist = Math.min(170, Math.max(100, width / 9));
    rebuildCutoffs();

    const maxCap = lowPower ? Math.min(MAX_STARS, 75) : MAX_STARS;
    const areaPerStar = lowPower ? AREA_PER_STAR * 1.25 : AREA_PER_STAR;
    const want = Math.max(MIN_STARS, Math.min(maxCap, Math.round((width * height) / areaPerStar)));

    while (stars.length < want) stars.push(makeStar());
    if (stars.length > want) stars.length = want;
    for (const s of stars) {
      if (s.x > width) s.x = rand(0, width);
      if (s.y > height) s.y = rand(0, height);
    }

    // Keep sorted by x so draw(0) sweep-and-prune never misses links on reduced-motion frames
    stars.sort((a, b) => a.x - b.x);
    if (reducedMotion) draw(0);
  }

  function step(dt: number) {
    const k = dt * 60;
    const margin = 20;
    const active = pointer.active;
    const px = pointer.x;
    const py = pointer.y;

    for (let i = 0; i < stars.length; i++) {
      const s = stars[i];
      if (active) {
        const dx = s.x - px;
        const dy = s.y - py;
        const d2 = dx * dx + dy * dy;
        if (d2 < REPEL_RADIUS_SQ && d2 > 1) {
          const d = Math.sqrt(d2);
          const push = (1 - d / REPEL_RADIUS) * 0.05 * k;
          s.vx += (dx / d) * push;
          s.vy += (dy / d) * push;
        }
      }
      const ease = Math.min(1, 0.03 * k);
      s.vx += (s.baseVx - s.vx) * ease;
      s.vy += (s.baseVy - s.vy) * ease;
      s.x += s.vx * k;
      s.y += s.vy * k;

      if (s.x < -margin) s.x = width + margin;
      else if (s.x > width + margin) s.x = -margin;
      if (s.y < -margin) s.y = height + margin;
      else if (s.y > height + margin) s.y = -margin;
    }

    // Insertion sort by x: nearly O(n) since positions shift by < 1px per frame
    for (let i = 1; i < stars.length; i++) {
      const cur = stars[i];
      let j = i - 1;
      while (j >= 0 && stars[j].x > cur.x) {
        stars[j + 1] = stars[j];
        j--;
      }
      stars[j + 1] = cur;
    }
  }

  function draw(seconds: number) {
    const c = ctx!;
    c.globalAlpha = 1;
    c.clearRect(0, 0, width, height);

    // 1) star-to-star lines (sweep-and-prune on x, zero Math.sqrt, batched by alpha bucket)
    for (let level = 0; level < LINE_BUCKETS; level++) lineBuckets[level].length = 0;

    for (let i = 0; i < stars.length; i++) {
      const a = stars[i];
      for (let j = i + 1; j < stars.length; j++) {
        const b = stars[j];
        const dx = b.x - a.x;
        if (dx > linkDist) break;
        const dy = a.y - b.y;
        if (dy > linkDist || dy < -linkDist) continue;
        const d2 = dx * dx + dy * dy;
        if (d2 >= linkDistSq) continue;

        let bucket = 0;
        for (let t = 0; t < bucketD2Cutoffs.length; t++) {
          if (d2 <= bucketD2Cutoffs[t]) bucket = t + 1;
          else break;
        }
        lineBuckets[bucket].push(a.x, a.y, b.x, b.y);
      }
    }

    c.lineWidth = 1;
    for (let level = 0; level < LINE_BUCKETS; level++) {
      const seg = lineBuckets[level];
      if (seg.length === 0) continue;
      c.strokeStyle = LINE_STYLES[level];
      c.beginPath();
      for (let k = 0; k < seg.length; k += 4) {
        c.moveTo(seg[k], seg[k + 1]);
        c.lineTo(seg[k + 2], seg[k + 3]);
      }
      c.stroke();
    }

    // 2) pointer-to-star lines (bbox rejection + batched strokes)
    if (pointer.active) {
      for (let level = 0; level < CURSOR_BUCKETS; level++) cursorBuckets[level].length = 0;
      const px = pointer.x;
      const py = pointer.y;

      for (let i = 0; i < stars.length; i++) {
        const s = stars[i];
        const dx = s.x - px;
        if (dx > CURSOR_RADIUS || dx < -CURSOR_RADIUS) continue;
        const dy = s.y - py;
        if (dy > CURSOR_RADIUS || dy < -CURSOR_RADIUS) continue;
        const d2 = dx * dx + dy * dy;
        if (d2 >= CURSOR_RADIUS_SQ) continue;

        const strength = 1 - Math.sqrt(d2) / CURSOR_RADIUS;
        const bucket = Math.min(CURSOR_BUCKETS - 1, Math.floor(strength * CURSOR_BUCKETS));
        cursorBuckets[bucket].push(px, py, s.x, s.y);
      }

      for (let level = 0; level < CURSOR_BUCKETS; level++) {
        const seg = cursorBuckets[level];
        if (seg.length === 0) continue;
        c.strokeStyle = CURSOR_STYLES[level];
        c.beginPath();
        for (let k = 0; k < seg.length; k += 4) {
          c.moveTo(seg[k], seg[k + 1]);
          c.lineTo(seg[k + 2], seg[k + 3]);
        }
        c.stroke();
      }
    }

    // 3) stars (pre-rendered offscreen sprite stamps)
    for (let i = 0; i < stars.length; i++) {
      const s = stars[i];
      const twinkle = 0.65 + 0.35 * Math.sin(seconds * s.twinkleSpeed + s.phase);
      c.globalAlpha = (s.bright ? 0.95 : 0.7) * twinkle;

      const sp = s.bright ? brightSprites[s.colorIndex] : dotSprites[s.colorIndex];
      const size = sp.logicalSize * (s.radius / 1.5);
      const half = size * 0.5;
      c.drawImage(sp.canvas, s.x - half, s.y - half, size, size);
    }
    c.globalAlpha = 1;
  }

  function frame(now: number) {
    raf = requestAnimationFrame(frame);

    const isInteracting = pointer.active && now - lastInteractTime < INTERACT_BOOST_MS;
    const minInterval = isInteracting && !lowPower ? ACTIVE_FRAME_MS : IDLE_FRAME_MS;
    const elapsed = now - lastStepTime;
    if (elapsed < minInterval) return;

    const dt = Math.min(0.1, Math.max(0, elapsed / 1000));
    lastStepTime = now;
    step(dt);
    draw(now / 1000);
  }

  function sync() {
    const shouldRun = !paused && !document.hidden && !reducedMotion;
    if (shouldRun && !raf) {
      lastStepTime = performance.now();
      raf = requestAnimationFrame(frame);
    } else if (!shouldRun && raf) {
      cancelAnimationFrame(raf);
      raf = 0;
    }
  }

  const onPointerMove = (e: PointerEvent) => {
    pointer.x = e.clientX;
    pointer.y = e.clientY;
    pointer.active = true;
    lastInteractTime = performance.now();
  };
  const onPointerUp = (e: PointerEvent) => {
    if (e.pointerType !== 'mouse') pointer.active = false;
  };
  const onPointerLeave = () => {
    pointer.active = false;
  };
  const onResize = () => {
    window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(resize, 120);
  };

  resize();
  window.addEventListener('resize', onResize);
  document.addEventListener('visibilitychange', sync);
  if (!reducedMotion) {
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('pointerup', onPointerUp, { passive: true });
    document.documentElement.addEventListener('pointerleave', onPointerLeave);
    window.addEventListener('blur', onPointerLeave);
  }
  sync();

  return {
    setPaused(next: boolean) {
      paused = next;
      sync();
    },
    destroy() {
      paused = true;
      sync();
      window.clearTimeout(resizeTimer);
      window.removeEventListener('resize', onResize);
      document.removeEventListener('visibilitychange', sync);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      document.documentElement.removeEventListener('pointerleave', onPointerLeave);
      window.removeEventListener('blur', onPointerLeave);
    },
  };
}
// --- engine end ---

interface ConstellationBackgroundProps {
  /** Freeze the animation (e.g. while a modal is open, so its backdrop blur isn't recomputed every frame). */
  paused?: boolean;
}

/**
 * Drifting, softly twinkling stars joined by faint lines when they pass near each
 * other, plus a few lines that reach for the cursor. Sits behind everything.
 *
 * Needs the parent to be `relative isolate` so the -z-10 canvas paints above the
 * parent's own background but below its content. Honors prefers-reduced-motion
 * (draws one still frame) and stops entirely while the tab is hidden.
 */
export default function ConstellationBackground({ paused = false }: ConstellationBackgroundProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const controllerRef = useRef<ConstellationController | null>(null);
  const pausedRef = useRef(paused);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');

    const launch = () => {
      controllerRef.current?.destroy();
      controllerRef.current = startConstellation(canvas, motion.matches);
      controllerRef.current.setPaused(pausedRef.current);
    };
    launch();
    motion.addEventListener('change', launch);

    return () => {
      motion.removeEventListener('change', launch);
      controllerRef.current?.destroy();
      controllerRef.current = null;
    };
  }, []);

  useEffect(() => {
    pausedRef.current = paused;
    controllerRef.current?.setPaused(paused);
  }, [paused]);

  return (
    <div
      aria-hidden="true"
      style={{ contain: 'strict' }}
      className="pointer-events-none fixed inset-0 -z-10 overflow-hidden"
    >
      <canvas ref={canvasRef} className="h-full w-full" />
    </div>
  );
}