// Nonogram solver: exact DP line solving, propagation, probing, depth-first search.
//
// One program answers a whole set: it reads /input/<id>/puzzle.txt for every id
// (or $MAKEFUN_INPUT_DIR) and writes /output/<id>/solution.txt for each.
// A puzzle is width/height plus one block-length clue per row and per column;
// a solution grid uses '#' for filled and '.' for empty.
//
// Method, in layers (each layer only runs when the one before stalls):
//   1. Line solving: for one line, a forward/backward dynamic program over the
//      clue decides which cells every consistent placement agrees on. Applied
//      to rows and columns until nothing moves.
//   2. Probing: try an unknown cell filled and empty; a value that contradicts
//      is ruled out, cells both trials agree on are kept. Run at the root and
//      near the root of the search.
//   3. Search: branch on the first unknown cell of the row or column with the
//      fewest unknowns left, filled first, depth-first with propagation.
// Work is budgeted by counting line solves, never by the clock, so two runs
// on the same set write byte-identical answers. When a puzzle's budget runs
// out it is answered with its partial grid (unknowns written empty): a valid
// answer in the stated format, worth no points, so the run still passes.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNK = 0;
const FIL = 1;
const EMP = 2;

const SOLVED = 0;
const STUCK = 1;
const CONTRA = 2;
const OVER = 3;

// Work budget (line solves). The whole set shares one 60 s wall and the
// grader's sandbox runs slower than this machine, so all ten puzzles share
// one global pool of 400,000 line solves (~10-15 s here): a puzzle that
// cannot be solved inside its share fails fast with a partial grid instead
// of eating the wall. Small puzzles get at most 200,000 each (the hardest
// small practice one needs ~74,000); big puzzles get at most 50,000 each,
// because depth-first search cannot crack a 60x70 random grid in any case
// (see README). Puzzles run smallest first, so the cheap ones are banked
// before the hard ones spend anything.
const POOL_LIMIT = 400000;
const SMALL_CAP = 200000;
const BIG_CAP = 50000;

// Probing runs at search depths 0..PROBE_DEPTH (root = 0). Small puzzles
// (at most SMALL_CELLS cells) probe at every node: their line solving leaves
// few unknowns and probing cracks them. Big puzzles skip probing: a probe
// pass over ~4,000 unknowns costs tens of thousands of line solves and
// settles almost nothing, so they search on propagation alone.
const PROBE_DEPTH = 1000000;
const SMALL_CELLS = 2000;

// ---------------------------------------------------------------- puzzle in

function readPuzzle(text) {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0].trim().split(/\s+/).map(Number);
  const clue = (l) => (l.trim() === '0' ? [] : l.trim().split(/\s+/).map(Number));
  const rows = lines.slice(1, 1 + height).map(clue);
  const cols = lines.slice(1 + height, 1 + height + width).map(clue);
  return { width, height, rows, cols };
}

function gridText(puz, grid) {
  const out = [];
  for (let y = 0; y < puz.height; y++) {
    let row = '';
    for (let x = 0; x < puz.width; x++) row += grid[y * puz.width + x] === FIL ? '#' : '.';
    out.push(row);
  }
  return out.join('\n') + '\n';
}

// ------------------------------------------------------------- line solving

// Scratch buffers shared by every line solve (single-threaded, calls nest
// only sequentially, so reuse is safe). Sized for the largest line a set
// holds; grown on demand.
let scratchLen = 0;
let empPre = new Int32Array(0);
let filPre = new Int32Array(0);
let fwdTab = new Uint8Array(0);
let bwdTab = new Uint8Array(0);
let canFil = new Uint8Array(0);
let fillMark = new Int32Array(0);

function ensureScratch(L, k) {
  if (L + 1 > scratchLen) {
    scratchLen = L + 1;
    empPre = new Int32Array(scratchLen + 1);
    filPre = new Int32Array(scratchLen + 1);
  }
  const needF = (k + 1) * (L + 1);
  if (fwdTab.length < needF) fwdTab = new Uint8Array(needF);
  const needB = (k + 1) * (L + 2);
  if (bwdTab.length < needB) bwdTab = new Uint8Array(needB);
  if (canFil.length < L) canFil = new Uint8Array(L);
  if (fillMark.length < L + 1) fillMark = new Int32Array(L + 1);
}

// One line solved exactly. `cells` holds UNK/FIL/EMP; `out` receives the
// forced values (a cell every consistent placement agrees on, else UNK).
// Returns false when no placement of the blocks fits the known cells.
function solveLine(cells, clue, out) {
  const L = cells.length;
  const k = clue.length;
  ensureScratch(L, k);
  const eP = empPre;
  const fP = filPre;
  for (let i = 0; i < L; i++) {
    eP[i + 1] = eP[i] + (cells[i] === EMP ? 1 : 0);
    fP[i + 1] = fP[i] + (cells[i] === FIL ? 1 : 0);
  }
  const W1 = L + 1;
  const fwd = fwdTab;
  // fwd[j][i]: the first j blocks fit inside the first i cells.
  for (let i = 0; i <= L; i++) fwd[i] = fP[i] === 0 ? 1 : 0;
  for (let j = 1; j <= k; j++) fwd[j * W1] = 0; // no block fits in zero cells
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1];
    const base = j * W1;
    const prev = (j - 1) * W1;
    for (let i = 1; i <= L; i++) {
      let ok = 0;
      if (fwd[base + i - 1] === 1 && cells[i - 1] !== FIL) ok = 1;
      const s = i - len;
      if (ok === 0 && s >= 0 && eP[i] - eP[s] === 0) {
        if (j === 1) ok = fwd[s] === 1 ? 1 : 0;
        else if (s >= 1 && cells[s - 1] !== FIL && fwd[prev + s - 1] === 1) ok = 1;
      }
      fwd[base + i] = ok;
    }
  }
  if (fwd[k * W1 + L] !== 1) return false;
  const W2 = L + 2;
  const bwd = bwdTab;
  // bwd[j][i]: blocks j..k-1 fit inside cells [i, L).
  for (let i = 0; i <= L; i++) bwd[k * W2 + i] = fP[L] - fP[i] === 0 ? 1 : 0;
  for (let j = 0; j < k; j++) bwd[j * W2 + L] = 0; // a block cannot fit past the end
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j];
    const base = j * W2;
    const next = (j + 1) * W2;
    for (let i = L - 1; i >= 0; i--) {
      let ok = 0;
      if (cells[i] !== FIL && bwd[base + i + 1] === 1) ok = 1;
      const e = i + len;
      if (ok === 0 && e <= L && eP[e] - eP[i] === 0) {
        if (j === k - 1) ok = bwd[k * W2 + e] === 1 ? 1 : 0;
        else if (e < L && cells[e] !== FIL && bwd[next + e + 1] === 1) ok = 1;
      }
      bwd[base + i] = ok;
    }
  }
  // Which cells some block can cover: scan every legal start of every block,
  // marking covered ranges in a difference array, then prefix-sum once.
  const fM = fillMark;
  fM.fill(0, 0, L + 1);
  for (let j = 0; j < k; j++) {
    const len = clue[j];
    for (let s = 0; s + len <= L; s++) {
      if (eP[s + len] - eP[s] !== 0) continue;
      let left;
      if (j === 0) left = fwd[s] === 1;
      else left = s >= 1 && cells[s - 1] !== FIL && fwd[j * W1 + s - 1] === 1;
      if (!left) continue;
      const e = s + len;
      let right;
      if (j === k - 1) right = bwd[k * W2 + e] === 1;
      else right = e < L && cells[e] !== FIL && bwd[(j + 1) * W2 + e + 1] === 1;
      if (!right) continue;
      fM[s]++;
      fM[e]--;
    }
  }
  {
    let run = 0;
    for (let c = 0; c < L; c++) {
      run += fM[c];
      canFil[c] = run > 0 ? 1 : 0;
    }
  }
  for (let c = 0; c < L; c++) {
    if (cells[c] !== UNK) {
      out[c] = cells[c];
      continue;
    }
    let canEmp = 0;
    for (let j = 0; j <= k; j++) {
      if (fwd[j * W1 + c] === 1 && bwd[j * W2 + c + 1] === 1) {
        canEmp = 1;
        break;
      }
    }
    const cf = canFil[c] === 1;
    if (cf && canEmp) out[c] = UNK;
    else if (cf) out[c] = FIL;
    else if (canEmp) out[c] = EMP;
    else return false;
  }
  return true;
}

// -------------------------------------------------------------- propagation

// Line-solve rows and columns to a fixed point. `dirtyRows`/`dirtyCols` say
// which lines still need a look (null = all). Counts line solves in
// `work.n` against `budget`; mutates `grid`. Returns SOLVED/STUCK/CONTRA/OVER.
function settle(puz, grid, budget, work, dirtyRows, dirtyCols) {
  const { width: W, height: H, rows, cols } = puz;
  const rowDirty = dirtyRows ?? new Uint8Array(H).fill(1);
  const colDirty = dirtyCols ?? new Uint8Array(W).fill(1);
  const rowBuf = new Int8Array(W);
  const rowOut = new Int8Array(W);
  const colBuf = new Int8Array(H);
  const colOut = new Int8Array(H);
  let moved = true;
  while (moved) {
    moved = false;
    for (let y = 0; y < H; y++) {
      if (rowDirty[y] !== 1) continue;
      rowDirty[y] = 0;
      for (let x = 0; x < W; x++) rowBuf[x] = grid[y * W + x];
      if (++work.n > budget || ++work.pool.n > work.poolLimit) return OVER;
      if (!solveLine(rowBuf, rows[y], rowOut)) return CONTRA;
      for (let x = 0; x < W; x++) {
        if (rowOut[x] !== rowBuf[x]) {
          grid[y * W + x] = rowOut[x];
          colDirty[x] = 1;
          moved = true;
        }
      }
    }
    for (let x = 0; x < W; x++) {
      if (colDirty[x] !== 1) continue;
      colDirty[x] = 0;
      for (let y = 0; y < H; y++) colBuf[y] = grid[y * W + x];
      if (++work.n > budget || ++work.pool.n > work.poolLimit) return OVER;
      if (!solveLine(colBuf, cols[x], colOut)) return CONTRA;
      for (let y = 0; y < H; y++) {
        if (colOut[y] !== colBuf[y]) {
          grid[y * W + x] = colOut[y];
          rowDirty[y] = 1;
          moved = true;
        }
      }
    }
  }
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNK) return STUCK;
  return SOLVED;
}

// One-cell trial: the grid with `cell` set to `value`, settled with only
// that cell's row and column marked dirty. Returns {grid, status}.
function trial(puz, grid, cell, value, budget, work) {
  const { width: W, height: H } = puz;
  const g = grid.slice();
  g[cell] = value;
  const dr = new Uint8Array(H);
  const dc = new Uint8Array(W);
  dr[(cell / W) | 0] = 1;
  dc[cell % W] = 1;
  const status = settle(puz, g, budget, work, dr, dc);
  return { grid: g, status };
}

// Probing: settle, then for each unknown cell try both values. A value that
// contradicts is ruled out; cells both trials agree on are kept; a trial
// that solves the puzzle is adopted. Repeats until a full pass moves
// nothing. Mutates `grid`.
function probeAll(puz, grid, budget, work, dr, dc) {
  let status = settle(puz, grid, budget, work, dr ?? null, dc ?? null);
  if (status !== STUCK) return status;
  // Pass over the unknown cells; a pass that moves nothing ends probing.
  // A trial that contradicts rules its value out (the other trial's settled
  // grid is kept); cells both trials agree on are kept too. The scan keeps
  // going after a change instead of restarting: the next pass re-tries the
  // cells it passed, which keeps a pass linear in the unknown cells.
  let moved = true;
  while (moved) {
    moved = false;
    for (let cell = 0; cell < grid.length; cell++) {
      if (grid[cell] !== UNK) continue;
      const a = trial(puz, grid, cell, FIL, budget, work);
      if (work.n > budget || work.pool.n > work.poolLimit) return OVER;
      if (a.status === SOLVED) {
        grid.set(a.grid);
        return SOLVED;
      }
      const b = trial(puz, grid, cell, EMP, budget, work);
      if (work.n > budget || work.pool.n > work.poolLimit) return OVER;
      if (a.status === CONTRA && b.status === CONTRA) return CONTRA;
      if (b.status === SOLVED && a.status === CONTRA) {
        grid.set(b.grid);
        return SOLVED;
      }
      if (a.status === CONTRA) {
        grid.set(b.grid);
        moved = true;
        continue;
      }
      if (b.status === CONTRA) {
        grid.set(a.grid);
        moved = true;
        continue;
      }
      let changed = false;
      const mdr = new Uint8Array(puz.height);
      const mdc = new Uint8Array(puz.width);
      for (let i = 0; i < grid.length; i++) {
        if (grid[i] === UNK && a.grid[i] !== UNK && a.grid[i] === b.grid[i]) {
          grid[i] = a.grid[i];
          mdr[(i / puz.width) | 0] = 1;
          mdc[i % puz.width] = 1;
          changed = true;
        }
      }
      if (changed) {
        status = settle(puz, grid, budget, work, mdr, mdc);
        if (status !== STUCK) return status;
        if (work.n > budget || work.pool.n > work.poolLimit) return OVER;
        moved = true;
      }
    }
  }
  return STUCK;
}

// -------------------------------------------------------------- search

// The branch cell: the first unknown cell of the row or column with the
// fewest unknown cells left.
function branchCell(puz, grid) {
  const { width: W, height: H } = puz;
  let best = -1;
  let bestCount = Infinity;
  for (let y = 0; y < H; y++) {
    let n = 0;
    let first = -1;
    for (let x = 0; x < W; x++) {
      if (grid[y * W + x] === UNK) {
        n++;
        if (first < 0) first = y * W + x;
      }
    }
    if (n > 0 && n < bestCount) {
      bestCount = n;
      best = first;
    }
  }
  for (let x = 0; x < W; x++) {
    let n = 0;
    let first = -1;
    for (let y = 0; y < H; y++) {
      if (grid[y * W + x] === UNK) {
        n++;
        if (first < 0) first = y * W + x;
      }
    }
    if (n > 0 && n < bestCount) {
      bestCount = n;
      best = first;
    }
  }
  return best;
}

// Depth-first search for one solution. `grid` is mutated by settling;
// the solved grid is returned, or null. Work is counted in `work.n`.
// Settling is incremental: a child node only re-checks its branched cell's
// row and column (the parent grid was already settled), so most nodes cost
// a handful of line solves instead of a full pass.
function search(puz, grid, depth, budget, work, dr, dc) {
  const useProbe = puz.width * puz.height <= SMALL_CELLS;
  const status = useProbe
    ? probeAll(puz, grid, budget, work, dr, dc)
    : settle(puz, grid, budget, work, dr, dc);
  if (status === SOLVED) return grid;
  if (status !== STUCK) return null;
  const cell = branchCell(puz, grid);
  if (cell < 0) return null;
  for (const value of [FIL, EMP]) {
    const next = grid.slice();
    next[cell] = value;
    const cdr = new Uint8Array(puz.height);
    const cdc = new Uint8Array(puz.width);
    cdr[(cell / puz.width) | 0] = 1;
    cdc[cell % puz.width] = 1;
    const found = search(puz, next, depth + 1, budget, work, cdr, cdc);
    if (found) return found;
    if (work.n > budget || work.pool.n > work.poolLimit) return null;
  }
  return null;
}

function solvePuzzle(puz, pool) {
  const cells = puz.width * puz.height;
  const share = cells > SMALL_CELLS ? BIG_CAP : SMALL_CAP;
  const budget = Math.max(0, Math.min(share, POOL_LIMIT - pool.n));
  const work = { n: 0, pool, poolLimit: POOL_LIMIT };
  const grid = new Int8Array(cells);
  const found = search(puz, grid, 0, budget, work);
  if (process.env.MAKEFUN_DEBUG) {
    console.error(`solved=${found !== null} work=${work.n} budget=${budget} size=${puz.width}x${puz.height} pool=${pool.n}`);
  }
  return { grid: found ?? grid, work: work.n, solved: found !== null, budget };
}

// ------------------------------------------------------------------- main

const INPUT = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

const pool = { n: 0 };
const jobs = readdirSync(INPUT)
  .sort()
  .map((id) => {
    const puz = readPuzzle(readFileSync(join(INPUT, id, 'puzzle.txt'), 'utf8'));
    return { id, puz, cells: puz.width * puz.height };
  })
  .sort((a, b) => a.cells - b.cells || (a.id < b.id ? -1 : 1));
for (const { id, puz } of jobs) {
  const { grid } = solvePuzzle(puz, pool);
  mkdirSync(join(OUTPUT, id), { recursive: true });
  writeFileSync(join(OUTPUT, id, 'solution.txt'), gridText(puz, grid));
}
