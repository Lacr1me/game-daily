import { mergeSourceAudits } from "./daily-operations.mjs";
import { beijingDate } from "./game-lib.mjs";
import { parseCliArgs } from "./lib/fs-atomic.mjs";

const { date = beijingDate(), 'run-id': runId } = parseCliArgs(process.argv.slice(2), { strings: ['date', 'run-id'] });
if (!runId) throw new Error('merge-source-audits requires --run-id');
console.log(JSON.stringify(await mergeSourceAudits(process.cwd(), date, { runId }), null, 2));
