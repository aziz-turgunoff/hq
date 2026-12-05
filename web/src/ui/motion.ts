// Spring physics for gesture-driven UI (Sheet drag, later Board drag). Apple's two designer
// parameters: damping ratio (1 = no overshoot) and response (seconds to reach the target).
// Springs start from the current on-screen value and inherit the gesture's velocity, so a moving
// element can be grabbed and redirected at any instant.

export interface SpringConfig {
  /** 1 = critically damped (default UI); ~0.8 only after a flick or drag release. */
  damping?: number;
  /** seconds; lower is snappier. */
  response?: number;
}

/**
 * Animates a number from `from` to `to`, starting at `velocity` (units/s). Calls `onUpdate`
 * every frame and `onDone` when settled. Returns a cancel function that stops at the current value.
 */
export function springTo(
  from: number,
  to: number,
  velocity: number,
  { damping = 1, response = 0.35 }: SpringConfig,
  onUpdate: (value: number, velocity: number) => void,
  onDone?: () => void,
): () => void {
  const stiffness = (2 * Math.PI / response) ** 2;
  const friction = (4 * Math.PI * damping) / response;
  let x = from;
  let v = velocity;
  let last = performance.now();
  let raf = 0;
  const step = (now: number) => {
    let dt = Math.min((now - last) / 1000, 1 / 30);
    last = now;
    // fixed sub-steps keep the integration stable on slow frames
    while (dt > 0) {
      const h = Math.min(dt, 1 / 240);
      const a = stiffness * (to - x) - friction * v;
      v += a * h;
      x += v * h;
      dt -= h;
    }
    const settled = Math.abs(to - x) < 0.5 && Math.abs(v) < 5;
    if (settled) {
      onUpdate(to, 0);
      onDone?.();
      return;
    }
    onUpdate(x, v);
    raf = requestAnimationFrame(step);
  };
  raf = requestAnimationFrame(step);
  return () => cancelAnimationFrame(raf);
}

/** Where a flick comes to rest (Apple's projection, scroll-like deceleration). */
export function project(velocity: number, decelerationRate = 0.998): number {
  return ((velocity / 1000) * decelerationRate) / (1 - decelerationRate);
}

/** Progressive resistance past a boundary: the further past it, the less the element follows. */
export function rubberband(overshoot: number, dimension: number, constant = 0.55): number {
  return (overshoot * dimension * constant) / (dimension + constant * Math.abs(overshoot));
}

/** Velocity (units/s) from the last ~100 ms of samples. Add a sample at release too, so a
 * finger that paused before lifting reports ~0 instead of the earlier flick. */
export class VelocityTracker {
  private samples: { t: number; y: number }[] = [];
  add(y: number, t = performance.now()): void {
    this.samples.push({ t, y });
    while (this.samples.length > 2 && t - this.samples[0].t > 100) this.samples.shift();
  }
  velocity(): number {
    const s = this.samples;
    if (s.length < 2) return 0;
    const a = s[0];
    const b = s[s.length - 1];
    const dt = (b.t - a.t) / 1000;
    return dt > 0 ? (b.y - a.y) / dt : 0;
  }
  reset(): void {
    this.samples = [];
  }
}
