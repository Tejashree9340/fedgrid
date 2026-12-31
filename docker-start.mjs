import { chownSync, existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

// Railway mounts the volume over the image directory, replacing its ownership.
const database = process.env.FEDGRID_DB_PATH || '/storage/fedgrid.sqlite';
if (process.getuid?.() === 0) {
  const directory = dirname(database);
  mkdirSync(directory, { recursive: true });
  for (const path of [directory, database, database + '-wal', database + '-shm']) {
    if (existsSync(path)) chownSync(path, 1000, 1000);
  }
  process.initgroups('node', 1000);
  process.setgid(1000);
  process.setuid(1000);
}
await import('./server.ts');
