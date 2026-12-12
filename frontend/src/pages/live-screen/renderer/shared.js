// Original GCC canvas easing primitives; no timeline, simulation, or network engine.
export
const G = {};
const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
G.E = {
  clamp01,
  lerp: (a, b, k) => a + (b - a) * k,
  outExpo: (x) => (x <= 0 ? 0 : x >= 1 ? 1 : 1 - Math.pow(2, -10 * x)),
  inExpo: (x) => (x <= 0 ? 0 : x >= 1 ? 1 : Math.pow(2, 10 * x - 10)),
  outCubic: (x) => 1 - Math.pow(1 - clamp01(x), 3),
  inOutCubic: (x) => {
    x = clamp01(x);
    return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
  },
  inOutQuart: (x) => {
    x = clamp01(x);
    return x < 0.5 ? 8 * x ** 4 : 1 - Math.pow(-2 * x + 2, 4) / 2;
  },
  outBack: (x, s = 1.70158) => {
    x = clamp01(x);
    return 1 + (s + 1) * Math.pow(x - 1, 3) + s * Math.pow(x - 1, 2);
  },
  // damped spring offset: 0 at dt=0, kicks up then settles to 0
  kick: (dt, amp = 1, freq = 16, damp = 6) => (G.motion === false || dt < 0 ? 0 : amp * Math.exp(-damp * dt) * Math.sin(freq * dt)),
  env: (k, a, b) => clamp01(k / a) * (1 - clamp01((k - b) / Math.max(1e-6, 1 - b))), // k in 0..1
};
