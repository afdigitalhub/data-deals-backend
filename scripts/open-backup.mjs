// Opens a daily backup email attachment:  APP_SECRET=... node scripts/open-backup.mjs aig-backup-2026-12-28.txt > records.jsonl
// The same APP_SECRET the website had on that day is needed. Keep a copy of it somewhere safe outside the web host.
import { readFileSync } from 'node:fs';
const { openBackup } = await import('../dist/server/services/autobackup.js');
for (const r of openBackup(readFileSync(process.argv[2], 'utf8'), process.env.APP_SECRET)) process.stdout.write(JSON.stringify(r) + '\n');
