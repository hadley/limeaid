// Regenerate db/schema.sql as a plain schema-only dump of the database
// (migration bookkeeping excluded). The snapshot is a read-only convenience
// for humans; db/migrations/ is the source of truth. Run after every
// migration: npm run db:snapshot (uses DATABASE_URL from web/.env.local,
// or an existing DATABASE_URL env var).
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const webDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.resolve(webDir, "..");

// Minimal .env loader (DATABASE_URL only) so the script works without next.
if (!process.env.DATABASE_URL) {
  for (const name of [".env.local", ".env"]) {
    const file = path.join(webDir, name);
    if (!fs.existsSync(file)) continue;
    for (const line of fs.readFileSync(file, "utf8").split("\n")) {
      const m = line.match(/^DATABASE_URL=(.*)$/);
      if (m) process.env.DATABASE_URL = m[1].trim().replace(/^['"]|['"]$/g, "");
    }
  }
}
if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL not set (env or web/.env.local)");
  process.exit(1);
}

const result = spawnSync(
  "pg_dump",
  [
    "--schema-only",
    "--no-owner",
    "--no-privileges",
    "--exclude-table=pgmigrations",
    "--exclude-table=pgmigrations_id_seq",
    process.env.DATABASE_URL,
  ],
  { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
);
if (result.error) {
  console.error(result.error.message);
  process.exit(1);
}
if (result.status !== 0) {
  process.stderr.write(result.stderr);
  process.exit(result.status ?? 1);
}

const header = `-- GENERATED FILE — do not edit.
-- Schema snapshot of the database after all migrations in db/migrations/.
-- Regenerate with \`npm run db:snapshot\` from web/ after adding a migration.

`;
const out = path.join(repoRoot, "db/schema.sql");
// pg_dump 14.20+ emits \restrict/\unrestrict lines with a random key, which
// would make every snapshot differ. They guard against malicious dumps; a
// snapshot of our own database doesn't need them.
const dump = result.stdout
  .split("\n")
  .filter((line) => !/^\\(un)?restrict /.test(line))
  .join("\n");
fs.writeFileSync(out, header + dump);
console.log(`Wrote ${path.relative(repoRoot, out)}`);
