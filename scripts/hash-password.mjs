// Prints a password hash in the app's format (PBKDF2-HMAC-SHA256, 100000 iterations, random salt).
// Emergency recovery if the owner is locked out (run from a trusted machine; the password stays out of shell history this way):
//   node scripts/hash-password.mjs            (prompts via argv-less stdin)
//   npx wrangler d1 execute florist-orders --remote --command "UPDATE users SET pw_hash='<hash>', session_ver=session_ver+1, active=1 WHERE login='owner'"
import { hashPassword } from '../functions/_lib/auth.js';
let pw = process.argv[2];
if (!pw) { pw = await new Promise(r => { let d = ''; process.stdin.setEncoding('utf8'); process.stdin.on('data', c => d += c).on('end', () => r(d.replace(/\r?\n$/, ''))); }); }
if (!pw) { console.error('Give the password as the first argument or on stdin.'); process.exit(1); }
console.log(await hashPassword(pw));
