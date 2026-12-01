#!/usr/bin/env bun
import { parseArgs } from "node:util";
import { loadConfig } from "./config";
import { consolidateTopic, pendingTopics } from "./consolidate";
import { runDoctor } from "./doctor";
import { logFailure, logRecovery } from "./failures";
import { projectFault, RELATION_LABELS, renderFormatDoc, RELATIONS, topicFault } from "./format";
import { runInit } from "./init";
import { migrateEngram, migrateWiki, reconcile } from "./migrate";
import { burilHome } from "./paths";
import { runSave } from "./save";
import { runSearch } from "./search";

const USAGE = `usage:
  buril init --root <path>
  buril doctor
  buril format
  buril save --project <p> --type <type> --topic <t> --title <title> --agent <agent>
             [--model <m>] [--session-id <s>] [--keywords-es a,b,c] [--see <path>]
             [--supersedes|--retracts|--extends|--corrects <id or prefix,...>] [--body <text> | body on stdin]
  buril save --summary --project <p> --title <title> --agent <agent> [...]   (a session summary)
  buril search <query> [--project <p>] [--limit <n>]
  buril consolidate --pending | --project <p> --topic <t>
  buril migrate engram --db <engram.db> [--known a,b] [--keep a/b,c] [--dry-run]
                                                   (one-off: every observation becomes an entry or a session file;
                                                    --known adds project names beyond engram's, --keep leaves a key prefix in its project)
  buril migrate wiki --dir <wiki folder> --project <p>   (one-off: its raw.md becomes entries)`;

const SWEEP_FAILURES_IN_A_ROW = 3;

function fail(message: string): number {
  process.stderr.write(`${message}\n`);
  return 1;
}

const list = (value: string | undefined): string[] =>
  (value ?? "").split(",").map((s) => s.trim()).filter(Boolean);

async function readStdin(): Promise<string> {
  return process.stdin.isTTY ? "" : await new Response(Bun.stdin.stream()).text();
}

async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  const home = burilHome();

  switch (command) {
    case "init": {
      const { values } = parseArgs({ args: rest, options: { root: { type: "string" } } });
      if (!values.root) return fail(USAGE);
      const result = runInit(home, values.root);
      if ("fault" in result) return fail(result.fault);
      process.stdout.write(`${result.status}: ${result.config}\n`);
      return 0;
    }
    case "doctor": {
      const { faults, notes, checked } = runDoctor(home);
      for (const fault of faults) process.stdout.write(`FAULT ${fault.where}: ${fault.problem}\n`);
      for (const note of notes) process.stdout.write(`NOTE ${note}\n`);
      if (faults.length) return 1;
      process.stdout.write(`ok: config valid, ${checked} file(s) checked\n`);
      return 0;
    }
    case "format":
      process.stdout.write(renderFormatDoc());
      return 0;
    case "save": {
      const { values } = parseArgs({
        args: rest,
        options: {
          summary: { type: "boolean" },
          project: { type: "string" },
          type: { type: "string" },
          topic: { type: "string" },
          title: { type: "string" },
          agent: { type: "string" },
          model: { type: "string" },
          "session-id": { type: "string" },
          "keywords-es": { type: "string" },
          see: { type: "string" },
          body: { type: "string" },
          supersedes: { type: "string" },
          retracts: { type: "string" },
          extends: { type: "string" },
          corrects: { type: "string" },
        },
      });
      if (!values.project || !values.title || !values.agent) return fail(USAGE);
      if (!values.summary && (!values.type || !values.topic)) return fail(USAGE);
      const body = values.body ?? (await readStdin());
      const relations = Object.fromEntries(RELATIONS.map((r) => [r, list(values[r])]));
      const result = runSave(home, {
        session: values.summary === true,
        type: values.type,
        title: values.title,
        project: values.project,
        topic: values.topic,
        body,
        agent: values.agent,
        model: values.model,
        sessionId: values["session-id"],
        relations,
        keywordsEs: list(values["keywords-es"]),
        see: values.see,
      });
      if ("fault" in result) return fail(result.fault);
      process.stdout.write(`${result.file}\n`);
      return 0;
    }
    case "search": {
      const { values, positionals } = parseArgs({
        args: rest,
        allowPositionals: true,
        options: { project: { type: "string" }, limit: { type: "string" } },
      });
      if (positionals.length === 0) return fail(USAGE);
      const limit = values.limit === undefined ? undefined : Number(values.limit);
      if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) return fail("--limit must be a positive integer");
      const result = runSearch(home, positionals.join(" "), { project: values.project, limit });
      if ("fault" in result) return fail(result.fault);
      for (const hit of result) {
        process.stdout.write(`${hit.kind}\t${hit.project}\t${hit.short}\t${hit.title}\n  ${hit.file}\n`);
        for (const relation of RELATIONS) {
          const ids = hit.namedBy.filter((n) => n.relation === relation).map((n) => n.short);
          if (ids.length) process.stdout.write(`  ${RELATION_LABELS[relation]} ${ids.join(", ")}\n`);
        }
      }
      return 0;
    }
    case "consolidate": {
      const { values } = parseArgs({
        args: rest,
        options: { pending: { type: "boolean" }, project: { type: "string" }, topic: { type: "string" } },
      });
      const config = loadConfig(home);
      if ("fault" in config) return fail(config.fault);
      const targets: [string, string][] = values.pending
        ? pendingTopics(config.root, home)
        : values.project && values.topic
          ? [[values.project, values.topic]]
          : [];
      if (!values.pending && targets.length === 0) return fail(USAGE);
      if (!values.pending) {
        const nameFault = projectFault(values.project!) ?? topicFault(values.topic!);
        if (nameFault) return fail(nameFault);
      }
      let failed = false;
      let inARow = 0;
      let done = 0;
      for (const [project, topic] of targets) {
        try {
          const { consumed, gaveUp } = await consolidateTopic(config, project, topic);
          logRecovery(home, project, topic);
          inARow = 0;
          done++;
          process.stdout.write(`${project}/${topic}: ${consumed} entries consolidated\n`);
          for (const id of gaveUp) process.stdout.write(`${project}/${topic}: no bridge for ${id}, giving up\n`);
        } catch (error) {
          failed = true;
          // A save's background child has no terminal, so the log is where its failure can be read.
          logFailure(home, project, topic, (error as Error).message);
          process.stderr.write(`${project}/${topic}: ${(error as Error).message}\n`);
          // The same expired login or dead network fails every topic, each costing the full timeout.
          if (++inARow === SWEEP_FAILURES_IN_A_ROW) {
            process.stderr.write(`stopped after ${inARow} failures in a row; ${targets.length - done} topics left pending\n`);
            break;
          }
        }
      }
      return failed ? 1 : 0;
    }
    case "migrate": {
      const [source, ...args] = rest;
      const { values } = parseArgs({
        args,
        options: { db: { type: "string" }, dir: { type: "string" }, project: { type: "string" }, known: { type: "string" }, keep: { type: "string" }, "dry-run": { type: "boolean" } },
      });
      let result;
      if (source === "engram" && values.db) result = migrateEngram(home, values.db, { known: list(values.known), keep: list(values.keep), dryRun: values["dry-run"] });
      else if (source === "wiki" && values.dir && values.project) {
        const ignored = (["dry-run", "known", "keep"] as const).find((flag) => values[flag] !== undefined);
        if (ignored) return fail(`--${ignored} does not apply to migrate wiki`);
        result = migrateWiki(home, values.dir, values.project);
      }
      else return fail(USAGE);
      if ("fault" in result) return fail(result.fault);
      if (values["dry-run"]) process.stderr.write("dry run: nothing written\n");
      const { text, balanced } = reconcile(source === "engram" ? values.db! : `${values.project}/raw.md`, result.tally);
      process.stdout.write(text);
      return balanced ? 0 : 1;
    }
    default:
      return fail(USAGE);
  }
}

process.exitCode = await main(process.argv.slice(2));
