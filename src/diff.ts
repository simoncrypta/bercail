// `diff -u -L LABEL -L LABEL` of two texts, without its last newline as $( )
// leaves it: Windows has no diff, and a guard card hashes these lines. A shortest
// edit (Myers) between the identical ends, then GNU's shift_boundaries
// (analyze.c), 3 lines of context, and changes 6 or fewer lines apart in one hunk.
// It matches GNU diff on the edits config set makes to a file that ends in a
// newline, not in general. When the file does not, the edit and the newline make
// two changes, and on lines repeated near both GNU can pick another diff of the
// same length.

const CONTEXT = 3;

// Each line with its newline: a last line without one differs from it with one.
const linesOf = (text: string) => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];

// Marks the lines a shortest edit deletes from A (in ca) and inserts from B (in
// cb). changed[] is offset by one: index -1 and n are GNU's zero sentinels.
const myers = (a: ReadonlyArray<number>, b: ReadonlyArray<number>, ca: Uint8Array, cb: Uint8Array) => {
  let lo = 0;
  while (lo < a.length && lo < b.length && a[lo] === b[lo]) {
    lo++;
  }
  let [n, m] = [a.length - lo, b.length - lo];
  while (n > 0 && m > 0 && a[lo + n - 1] === b[lo + m - 1]) {
    n--;
    m--;
  }
  const off = n + m + 1;
  const v = new Int32Array(2 * off + 1);
  const trace: Array<Int32Array> = [];
  const down = (w: Int32Array, d: number, k: number) => k === -d || (k !== d && w[off + k - 1] < w[off + k + 1]);
  search: for (let d = 0; d <= n + m; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x = down(v, d, k) ? v[off + k + 1] : v[off + k - 1] + 1;
      while (x < n && x - k < m && a[lo + x] === b[lo + x - k]) {
        x++;
      }
      v[off + k] = x;
      if (x >= n && x - k >= m) {
        break search;
      }
    }
  }
  let [x, y] = [n, m];
  for (let d = trace.length - 1; d > 0; d--) {
    const k = x - y;
    const from = down(trace[d], d, k) ? k + 1 : k - 1;
    x = trace[d][off + from];
    y = x - from;
    if (from === k + 1) {
      cb[lo + y + 1] = 1;
    } else {
      ca[lo + x + 1] = 1;
    }
  }
};

// analyze.c's shift_boundaries for one file's changed[] against the other's: a
// run of changes slides as far down as it goes, unless it meets a change in the
// other file.
const shift = (changedF: Uint8Array, otherF: Uint8Array, equivs: ReadonlyArray<number>) => {
  const changed = (i: number) => changedF[i + 1];
  const other = (j: number) => otherF[j + 1];
  const set = (i: number, to: number) => {
    changedF[i + 1] = to;
  };
  // The first index from K, up (fwd) or down (back), that IS does not mark.
  const fwd = (is: (k: number) => number, k: number): number => (is(k) ? fwd(is, k + 1) : k);
  const back = (is: (k: number) => number, k: number): number => (is(k) ? back(is, k - 1) : k);
  const end = equivs.length;
  let [i, j] = [0, 0];
  for (;;) {
    for (; i < end && !changed(i); i++) {
      j = fwd(other, j) + 1;
    }
    if (i === end) {
      return;
    }
    let start = i;
    i = fwd(changed, i + 1);
    j = fwd(other, j);
    let runlength: number;
    let corresponding: number;
    do {
      runlength = i - start;
      while (start && equivs[start - 1] === equivs[i - 1]) {
        set(--start, 1);
        set(--i, 0);
        start = back(changed, start - 1) + 1;
        j = back(other, j - 1);
      }
      corresponding = other(j - 1) ? i : end;
      while (i !== end && equivs[start] === equivs[i]) {
        set(start++, 0);
        set(i++, 1);
        i = fwd(changed, i);
        corresponding = other(j + 1) ? i : corresponding;
        j = fwd(other, j + 1);
      }
    } while (runlength !== i - start);
    while (corresponding < i) {
      set(--start, 1);
      set(--i, 0);
      j = back(other, j - 1);
    }
  }
};

const range = (a: number, b: number) => (b < a ? `${b + 1},0` : b === a ? `${a + 1}` : `${a + 1},${b - a + 1}`);

const show = (mark: string, line: string) =>
  line.endsWith("\n") ? `${mark}${line}` : `${mark}${line}\n\\ No newline at end of file\n`;

export const unifiedDiff = (label: string, was: string, now: string) => {
  if (was === now) {
    return "";
  }
  const [a, b] = [linesOf(was), linesOf(now)];
  const ids = new Map<string, number>();
  const id = (line: string) => ids.get(line) ?? ids.set(line, ids.size).size - 1;
  const [ea, eb] = [a.map(id), b.map(id)];
  const [ca, cb] = [new Uint8Array(a.length + 2), new Uint8Array(b.length + 2)];
  myers(ea, eb, ca, cb);
  shift(ca, cb, ea);
  shift(cb, ca, eb);
  // build_script: each change's first line in each file, and its counts.
  const changes: Array<{ line0: number; line1: number; deleted: number; inserted: number }> = [];
  for (let i0 = 0, i1 = 0; i0 < a.length || i1 < b.length; i0++, i1++) {
    if (ca[i0 + 1] || cb[i1 + 1]) {
      const [line0, line1] = [i0, i1];
      while (ca[i0 + 1]) {
        i0++;
      }
      while (cb[i1 + 1]) {
        i1++;
      }
      changes.push({ line0, line1, deleted: i0 - line0, inserted: i1 - line1 });
    }
  }
  let out = `--- ${label}\n+++ ${label}\n`;
  for (let h = 0; h < changes.length;) {
    let e = h;
    while (e + 1 < changes.length && changes[e + 1].line0 - (changes[e].line0 + changes[e].deleted) <= 2 * CONTEXT) {
      e++;
    }
    const [first, last] = [changes[h], changes[e]];
    const end0 = last.line0 + last.deleted - 1;
    const end1 = last.line1 + last.inserted - 1;
    const [first0, first1] = [Math.max(first.line0 - CONTEXT, 0), Math.max(first.line1 - CONTEXT, 0)];
    const last0 = Math.min(end0 + CONTEXT, a.length - 1);
    const last1 = Math.min(end1 + CONTEXT, b.length - 1);
    out += `@@ -${range(first0, last0)} +${range(first1, last1)} @@\n`;
    let [i, j, next] = [first0, first1, h];
    while (i <= last0 || j <= last1) {
      const change = next <= e ? changes[next] : undefined;
      if (!change || i < change.line0) {
        out += show(" ", a[i++]);
        j++;
      } else {
        for (let k = 0; k < change.deleted; k++) {
          out += show("-", a[i++]);
        }
        for (let k = 0; k < change.inserted; k++) {
          out += show("+", b[j++]);
        }
        next++;
      }
    }
    h = e + 1;
  }
  return out.replace(/\n+$/, "");
};
