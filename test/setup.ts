import { tmpdir } from "node:os";
import { join } from "node:path";

// Tests should not write to logs/requests.jsonl of the running backend.
process.env.TTTRACKER_LOG_FILE = join(tmpdir(), "tttracker-test-requests.jsonl");

// The store runs in memory so tests write nothing to disk.
process.env.STORE_FILE = ":memory:";
