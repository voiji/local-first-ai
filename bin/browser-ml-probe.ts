#!/usr/bin/env bun
/**
 * browser-ml-probe — diagnostic CLI for the browser-ML capability probes
 * extracted from smart-llm's src/probes/. Pure Node/Bun mode:
 *
 *   classify   pure-function classification against a UA string. Useful
 *              for testing the rules without spinning up a browser.
 *
 * The browser-side counterpart (live snapshot via probeBrowser()) ships
 * as part of the smart-llm library itself; this bin is the cli-only
 * facade for the classification rules — the bit that's reusable outside
 * a browser context.
 *
 * Candidate 1 of EXTRACTION_PLAN. Lives in this package's bin/ until
 * extraction friction is justified.
 */
import { classifyMemoryByUA, classifyTabBudgetMB } from '../src/probes/device';

type Command = 'classify' | 'help';

interface ParsedArgs {
  readonly command: Command;
  readonly ua?: string;
  readonly touch?: number;
  readonly memoryGB?: number;
  readonly json?: boolean;
}

function isCommand(s: string | undefined): s is Command {
  return s === 'classify' || s === 'help';
}

function parseArgs(argv: readonly string[]): ParsedArgs {
  const first = argv[0];
  const command: Command = isCommand(first) ? first : 'help';
  const out: { -readonly [K in keyof ParsedArgs]: ParsedArgs[K] } = { command };
  for (let i = 1; i < argv.length; i++) {
    const k = argv[i];
    const v = argv[i + 1];
    switch (k) {
      case '--ua':
        if (v !== undefined) out.ua = v;
        i++;
        break;
      case '--touch':
        if (v !== undefined) out.touch = Number(v);
        i++;
        break;
      case '--memory':
        if (v !== undefined) out.memoryGB = Number(v);
        i++;
        break;
      case '--json':
        out.json = true;
        break;
      default:
        break;
    }
  }
  return out;
}

const SAMPLE_UAS: ReadonlyArray<{ name: string; ua: string; touch: number }> = [
  {
    name: 'Safari macOS',
    ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15',
    touch: 0,
  },
  {
    name: 'Safari iPad',
    ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15',
    touch: 5,
  },
  {
    name: 'Safari iPhone',
    ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
    touch: 5,
  },
  {
    name: 'Chrome macOS',
    ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    touch: 0,
  },
  {
    name: 'Chrome Android',
    ua: 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36',
    touch: 5,
  },
  {
    name: 'Firefox Linux',
    ua: 'Mozilla/5.0 (X11; Linux x86_64; rv:120.0) Gecko/20100101 Firefox/120.0',
    touch: 0,
  },
];

interface ClassifyOutput {
  readonly userAgent: string;
  readonly maxTouchPoints: number;
  readonly memoryGB: number;
  readonly tabBudgetMB: number;
  readonly memorySource: 'explicit' | 'classified';
}

function classifyOne(ua: string, touch: number, memoryGB?: number): ClassifyOutput {
  const mem = memoryGB ?? classifyMemoryByUA(ua, touch);
  const budget = classifyTabBudgetMB(ua, touch, mem);
  return {
    userAgent: ua,
    maxTouchPoints: touch,
    memoryGB: mem,
    tabBudgetMB: budget,
    memorySource: memoryGB !== undefined ? 'explicit' : 'classified',
  };
}

function runClassify(args: ParsedArgs): void {
  if (args.ua === undefined) {
    const rows = SAMPLE_UAS.map((s) => ({ name: s.name, ...classifyOne(s.ua, s.touch) }));
    if (args.json === true) {
      process.stdout.write(`${JSON.stringify(rows, null, 2)}\n`);
      return;
    }
    process.stdout.write('Classification matrix (sample UAs):\n\n');
    for (const r of rows) {
      process.stdout.write(`  ${r.name.padEnd(18)} memoryGB=${r.memoryGB}  tabBudgetMB=${r.tabBudgetMB}\n`);
    }
    return;
  }
  const touch = args.touch ?? 0;
  const out = classifyOne(args.ua, touch, args.memoryGB);
  if (args.json === true) {
    process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
    return;
  }
  process.stdout.write(`memoryGB=${out.memoryGB} (${out.memorySource})\n`);
  process.stdout.write(`tabBudgetMB=${out.tabBudgetMB}\n`);
}

function printHelp(): void {
  process.stdout.write(`browser-ml-probe — browser ML capability classification

Usage:
  bun bin/browser-ml-probe.ts classify [--ua "<UA>"] [--touch <n>] [--memory <GB>] [--json]
  bun bin/browser-ml-probe.ts help

classify
  No --ua: print the classification matrix for built-in sample UAs.
  With --ua: classify that UA. --touch defaults to 0; --memory overrides
  the heuristic and uses the explicit value for tabBudgetMB.

Output fields
  memoryGB    Inferred system RAM (4 mobile/iPad, 8 desktop) when the
              browser doesn't expose navigator.deviceMemory.
  tabBudgetMB Per-tab budget. Safari caps reap tabs at ~1500 mac /
              ~1000 iPad / ~500 iPhone regardless of system RAM.
`);
}

const args = parseArgs(process.argv.slice(2));
switch (args.command) {
  case 'classify':
    runClassify(args);
    break;
  default:
    printHelp();
}
