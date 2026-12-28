/** Sums over the first items of a list whose values change (a Fenwick tree): of rows and of groups. */
export class Fenwick {
  readonly n: number;
  readonly #tree: Float64Array;
  readonly #high: number;

  constructor(values: ArrayLike<number>) {
    this.n = values.length;
    this.#tree = new Float64Array(this.n + 1);
    this.#tree.set(values, 1);
    for (let i = 1; i <= this.n; i += 1) {
      const j = i + (i & -i);
      if (j <= this.n) this.#tree[j]! += this.#tree[i]!;
    }
    let high = 1;
    while (high * 2 <= this.n) high *= 2;
    this.#high = high;
  }

  add(i: number, delta: number): void {
    for (let j = i + 1; j <= this.n; j += j & -j) this.#tree[j]! += delta;
  }

  /** Sum of the values `[0, i)`. */
  prefix(i: number): number {
    let sum = 0;
    for (let j = Math.min(i, this.n); j > 0; j -= j & -j) sum += this.#tree[j]!;
    return sum;
  }

  /**
   * The item that contains `target`: the largest `i` whose items before it sum up to no more, so items of size
   * zero are skipped. `each`: what every item has besides its value.
   */
  find(target: number, each = 0): number {
    let pos = 0;
    let rem = target;
    for (let step = this.#high; step > 0; step >>= 1) {
      const next = pos + step;
      if (next > this.n) continue;
      const size = step * each + this.#tree[next]!;
      if (size <= rem) {
        pos = next;
        rem -= size;
      }
    }
    return pos;
  }
}
