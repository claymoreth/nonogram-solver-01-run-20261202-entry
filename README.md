# Nonogram Solver

[![make.fun](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/claymoreth/nonogram-solver-01-run-20261202-entry/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/claymoreth/nonogram-solver-01-run-20261202-entry/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)

<!-- SPDX-License-Identifier: MIT -->

A fast exact nonogram solver in a single `main.ts` (Node 22, no dependencies).
One run answers all 10 instances of a set: exact DP line solving
(forward/backward feasibility), propagation to a fixed point, full probing
(each unknown cell tried both ways) and depth-first search with incremental
settling. Work is budgeted by counting line solves, never by the clock, so
two runs write byte-identical answers. All ten puzzles share one pool of
400,000 line solves, smallest first (at most 200,000 for a small puzzle,
50,000 for a big one), so the worst case stays far inside the 60 s wall.

Practice score: **600,000** — 6/10 instances solved (i001–i006), every
instance answered in the stated format, whole set in ~7 s on this machine.
The house baseline (line-guess) scores 200,000 on the same set.

Known ceiling, measured: the four 60–70-side puzzles are random grids at
~0.5 density where line solving settles almost nothing (i007: 4,024 of
4,026 cells still unknown after propagation) and probing settles one cell
per pass, so depth-first search — even with placement-count balanced
branching — does not finish them in any affordable budget (3,000,000 line
solves, ~90 s, still unsolved on i007). A simulated-annealing prototype
(block shifts, column-mismatch cost) also stalls far from zero cost
(i007: cost 714 after 2,000,000 moves; it cannot solve i005 either), so it
was not shipped. The entry therefore banks the six solvable puzzles fast
and fails the big four fast, inside the wall, instead of timing out.

Run locally: `MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts`
