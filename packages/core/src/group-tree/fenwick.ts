export class Fenwick {
  readonly n: number;
  readonly #tree: Float64Array;
  readonly #high: number;

  constructor(values: readonly number[]) {
    this.n = values.length;
    this.#tree = new Float64Array(this.n + 1);
    for (let i = 0; i < this.n; i += 1) this.#tree[i + 1] = values[i] ?? 0;
    for (let i = 1; i <= this.n; i += 1) {
      const j = i + (i & -i);
      if (j <= this.n) this.#tree[j] = (this.#tree[j] ?? 0) + (this.#tree[i] ?? 0);
    }
    let high = 1;
    while (high * 2 <= this.n) high *= 2;
    this.#high = high;
  }

  add(i: number, delta: number): void {
    for (let j = i + 1; j <= this.n; j += j & -j) this.#tree[j] = (this.#tree[j] ?? 0) + delta;
  }

  /** Sum of slots `[0, i)`. */
  prefix(i: number): number {
    let sum = 0;
    for (let j = Math.min(i, this.n); j > 0; j -= j & -j) sum += this.#tree[j] ?? 0;
    return sum;
  }

  /** The slot containing `target` (largest `i` with `prefix(i) <= target`); zero-size slots are skipped. */
  find(target: number): number {
    let pos = 0;
    let rem = target;
    for (let step = this.#high; step > 0; step >>= 1) {
      const next = pos + step;
      if (next <= this.n && (this.#tree[next] ?? 0) <= rem) {
        pos = next;
        rem -= this.#tree[next] ?? 0;
      }
    }
    return pos;
  }
}
