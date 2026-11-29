#!/usr/bin/env bun
import { parseArgs } from "node:util";
import { runDoctor } from "./doctor";
import { renderFormatDoc, RELATIONS } from "./format";
import { runInit } from "./init";
import { burilHome } from "./paths";
import { runSave } from "./save";

const USAGE = `usage:
  buril init --root <path>
  buril doctor
  buril format
  buril save --project <p> --type <type> --topic <t> --title <title> --agent <agent>
             [--model <m>] [--session-id <s>] [--keywords-es a,b,c] [--see <path>]
             [--supersedes|--retracts|--extends|--corrects <id,id>] [--body <text> | body on stdin]
  buril save --summary --project <p> --title <title> --agent <agent> [...]   (a session summary)`;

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
      const { faults, checked } = runDoctor(home);
      for (const fault of faults) process.stdout.write(`FAULT ${fault.where}: ${fault.problem}\n`);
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
    default:
      return fail(USAGE);
  }
}

process.exitCode = await main(process.argv.slice(2));
