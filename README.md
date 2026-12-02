<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/buril-dark.svg">
  <img src="assets/buril-light.svg" alt="Buril" width="200">
</picture>

# Buril

**Working memory for coding agents, as plain Markdown files.**

![Status](https://img.shields.io/badge/status-in%20use-22c55e?style=flat-square)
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

## Where your memory lives

Buril uses two folders. Only one of them holds your memory.

| Folder | What it holds | If you delete it |
|---|---|---|
| the **root**, e.g. `~/memory` (you choose it in `buril init`) | **the memory**: every entry, every page, every `index.md`, all plain `.md` | **you lose your memory.** Back it up |
| the **home**, `~/.buril` (or `$BURIL_HOME`) | the config, the search index, locks and the failure log | you lose nothing: `buril init` writes the config again, and the next search rebuilds the index from the files |

Back up the root. It is plain Markdown, so a private git repo or a synced folder both work well.
Without a backup, decisions that live nowhere else depend on one disk.

## Buril is not a handoff

A session handoff is a shift-change note for one piece of work in flight: where it stands and
what comes next. It is read once, rewritten each session and thrown away when the work ends.
Buril is the site log: small, durable facts from every project, searched when one is needed and
never edited, only corrected by a newer entry. A good handoff points at Buril entries rather
than copying them.

## Install

Buril runs on [Bun](https://bun.sh) and compiles to a single binary:

```sh
bun install
bun run build                                  # writes dist/buril
ln -s "$PWD/dist/buril" ~/.local/bin/buril     # or anywhere on your PATH
```

The background consolidator calls Claude Code (`claude -p`) by default, so `claude` must be on
your PATH and logged in.

## Set up

Point Buril at the folder that will hold the memory. Keep it outside `~/.buril`:

```sh
buril init --root ~/memory
# written: /Users/you/.buril/config.toml
```

`init` writes `~/.buril/config.toml` from [`config.example.toml`](config.example.toml). That file
documents every setting: the two consolidator commands (a small model for notes that only add,
a larger one for notes that change a claim), the timeout and the retry backoff. Set
`BURIL_HOME` to keep the config somewhere other than `~/.buril`.

Then check it:

```sh
buril doctor
# ok: config valid, 0 file(s) checked
```

`doctor` validates the config and every file under the root. It prints one `FAULT` line per
problem, with the file and what is wrong, and exits 1 when there is any.

## Use

### Save a note

An agent saves what it learned in one command. The body comes from `--body` or from stdin, and
Buril prints the file it wrote:

```sh
echo 'The `reservation` movement (-N) lowers available stock. The `sale` movement has delta 0.' |
  buril save --project pehuapack --type decision --topic stock \
    --title "Reservation lowers stock; sale is delta zero" \
    --agent claude-code --keywords-es stock,reserva,venta
# ~/memory/pehuapack/entries/2026/12/01M8VPKX6TP2XQZKKZEFWYVWFT-reservation-lowers-stock-sale-is-delta-zero.md
```

`--type` is one of `decision`, `bugfix`, `discovery`, `pattern`, `config`, `preference` or
`architecture`. `--topic` names the page the note belongs to. `save` returns at once, and a
background process rewrites that topic's page.

### Correct an older note

Entries are never edited. A new entry names the older one under a relation, by the id prefix
`search` prints:

```sh
buril save --project pehuapack --type decision --topic stock \
  --title "Sale also lowers stock when there was no reservation" \
  --agent claude-code --corrects 01M8VPKX \
  --body "A walk-in sale with no prior reservation writes its own -N movement."
```

| Flag | When |
|---|---|
| `--extends` | the older note still holds, and this one adds to it (the safe default) |
| `--corrects` | the older note holds except for one claim |
| `--supersedes` | this note replaces the older one |
| `--retracts` | the older note was wrong, and nothing replaces it |

The last three change a claim already on the page, so they send the rewrite to the larger model.

### Save a session summary

```sh
buril save --summary --project pehuapack --title "Session summary: stock rework" \
  --agent claude-code < summary.md
```

A summary goes to `sessions/` and is never consolidated into a page.

### Search

```sh
buril search stock
# entry	pehuapack	01M8VPKX	Reservation lowers stock; sale is delta zero
#   ~/memory/pehuapack/entries/2026/12/01M8VPKX6TP2XQZKKZEFWYVWFT-reservation-lowers-stock-sale-is-delta-zero.md
#   corrected by 01M8VPM3
# entry	pehuapack	01M8VPM3	Sale also lowers stock when there was no reservation
#   ~/memory/pehuapack/entries/2026/12/01M8VPM3ZQ81JSXN5J6751006W-sale-also-lowers-stock-when-there-was-no-reservation.md

buril search reserva --project pehuapack --limit 5
```

Each hit prints its kind, project, short id and title, then its path. When a newer entry names
it, the hit also says how: `superseded by`, `retracted by`, `extended by` or `corrected by`.

### Consolidate by hand

`save` already consolidates in the background. Run it yourself to catch up after a failure, or
to rebuild one page:

```sh
buril consolidate --pending                       # every topic with entries not yet on its page
buril consolidate --project pehuapack --topic stock
```

A topic is consolidated in batches of 20 entries, oldest first. A sweep stops after three
failures in a row (an expired login fails every topic), and failures are logged to
`~/.buril/consolidate.log`.

## What lands on disk

```
~/memory/
└── pehuapack/
    ├── index.md                      # one line per page, with its entry count
    ├── stock.md                      # the page for topic "stock": what holds today
    ├── entries/2026/12/<ULID>-<slug>.md   # one immutable file per saved note
    └── sessions/2026/12/<ULID>.md         # session summaries
```

The entry format is in [`docs/entry-format.md`](docs/entry-format.md), and `buril format` prints
it. An agent can write an entry by hand from it, without Buril installed.

## Migrate from engram or a wiki

Both migrations are one-offs, and both end with a reconciliation: every source record is either
written, already present or dropped with a reason. Anything else is a fault, and the command
exits 1.

**From engram, all projects at once.** One command migrates the whole database: each note lands
in `<root>/<project>/`, whatever project it came from. Engram itself is never written to, because
Buril reads a copy of it. The whole move:

```sh
buril init --root ~/memory                                   # a new, empty root
buril migrate engram --db ~/.engram/engram.db --dry-run      # read the report
buril migrate engram --db ~/.engram/engram.db                # the real run
buril doctor
```

Migrate into a new root. Consolidation rewrites a topic's page from its entries. A hand-written
page at the same path, one that lists no `sources:`, would be rewritten by the model, and its
text kept only as far as the model keeps it.

Migration writes entries, not pages. Each topic's page is built the next time someone saves to
that topic. To build every page now, run `buril consolidate --pending`. It makes at least one model
call per topic, and one per batch of 20 entries, so a large engram takes a while and uses your Claude quota.

The dry run prints the full report and writes nothing:

```sh
buril migrate engram --db ~/.engram/engram.db --known crisol --dry-run
# dry run: nothing written
# ~/.engram/engram.db: 7 in
#   entries written   5
#   sessions written  1
#   already present   0
#   dropped           1
#     engram #7 (manual): empty title
#   refiled           2
#     crisol/grill: 1  yunque -> crisol
#     crisol/run: 1  yunque -> crisol
#   faults            0
# reconciled: 7 in = 7 out
```

Read the report, then run the same command without `--dry-run`. Running it again is safe:
notes already written count as `already present`.

A note is filed under the project its key names. When an engram key starts with another
project's name (`crisol/grill`, saved from a `yunque` session), the note moves to that project,
and the report lists each move under `refiled`.

| Flag | What it does |
|---|---|
| `--known a,b` | adds project names engram never saw, so their keys refile too |
| `--keep a/b,c` | leaves notes under that key prefix in the project they were saved from |
| `--dry-run` | prints the report and writes nothing |

A flag that can never match stops the command before the database is read, and says why:

```sh
buril migrate engram --db ~/.engram/engram.db --keep 'a//b'
# --keep "a//b" has an empty segment, which can never match
```

A flag that matches nothing prints `warning: --keep nada matched no observation` in the report.

**From a wiki.** Each `## ` section of the folder's `raw.md` becomes an entry. A section takes
its date from its heading, or from the last date above it; one with no date at all is dropped
and named in the report.

```sh
buril migrate wiki --dir .yun/memory/pehuapack --project pehuapack
```

## Development

```sh
bun install
bun test             # the whole suite
bun run typecheck    # tsc --noEmit
```

The code lives in `src/`, one file per command (`save.ts`, `search.ts`, `consolidate.ts`,
`migrate.ts`, `doctor.ts`…), with `cli.ts` parsing the arguments. Tests are in `test/`. They run
the CLI against a temporary `BURIL_HOME` and a stub consolidator, so they never call a real model.
