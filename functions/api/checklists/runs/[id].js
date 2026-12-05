import { handler, json, parseId } from '../../../_lib/db.js';
import { loadRunDetail } from '../../../_lib/checklists.js';

// GET /api/checklists/runs/:id — ეგზემპლარი პუნქტებით, ფოტოებით და ჟურნალით (ხილვადობა — როგორც სიაში)
export const onRequestGet = handler(async ({ params, env, data }) => json(await loadRunDetail(env.DB, data.user, parseId(params.id))));
