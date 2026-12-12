import { handler, json } from '../../_lib/db.js';
import { listBackups, runBackup } from '../../_lib/backup.js';
import { bucket } from '../../_lib/media.js';

// GET /api/backups — ასლების სია და ბოლო ასლის სტატუსი (მხოლოდ მფლობელი; perm.js)
export const onRequestGet = handler(async ({ env }) => json(await listBackups(env)));

// POST /api/backups — ასლის ახლავე შექმნა (მფლობელი)
export const onRequestPost = handler(async ({ env }) => {
  bucket(env);
  const status = await runBackup(env, 'manual');
  if (!status.ok) return json({ error: `ასლი ვერ შეიქმნა: ${status.error}` }, 500);
  return json(await listBackups(env), 201);
});
