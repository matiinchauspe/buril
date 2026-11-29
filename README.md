<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/buril-dark.svg">
  <img src="assets/buril-light.svg" alt="Buril" width="200">
</picture>

# Buril

**Working memory for coding agents, as plain Markdown files.**

![Status](https://img.shields.io/badge/status-not%20built%20yet-f59e0b?style=flat-square)
![Runtime](https://img.shields.io/badge/runtime-Bun-20252B?style=flat-square)
![Agents](https://img.shields.io/badge/agents-Claude%20Code%20%C2%B7%20Cursor-20252B?style=flat-square)

</div>

A *buril* is a burin, the engraver's tool. What it cuts into the metal does not get erased.
Buril does the same for what your agents learn while they work. It is a CLI that indexes a
folder of Markdown files and consolidates them, and it sits beside **Yunque**, **Crisol** and
**Tenaza** in La Fragua.

## The idea

- **Files are the contract.** Each saved note is one immutable **entry** file. Each topic gets
  a compiled **page** that says what holds today, and the folder has an `index.md`. The format
  is simple enough that an agent can write it by hand, so the memory works with or without
  Buril installed.
- **Buril accelerates, never owns.** `buril save` writes an entry and returns right away. A
  background consolidator then rewrites that topic's page, so no session spends its context or
  its model on it. `buril search` queries a derived index that can always be rebuilt from the files.
- **Parallel windows are safe.** Claude Code and Cursor can save to the same project at once:
  no entry is lost, and each page has a single writer.
- **Working memory only.** Rules and decisions about a project live in that project's repo.
  Buril holds what has no repo home yet: work in flight, preferences, cross-project lessons and
  tool gotchas. When a note graduates to the repo, Buril keeps a pointer to it, never a copy.

Delete `~/.buril` and you lose nothing. Buril's own state is regenerable, and the memory itself
is pure `.md`.

## Status

The spec is written and the first slices are charted. `init`, `save`, `doctor`, `format` and `search` exist; background consolidation runs one child per topic at a time.
