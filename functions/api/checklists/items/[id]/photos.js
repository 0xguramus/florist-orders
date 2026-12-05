import { handler, json, parseId, HttpError, forbidden } from '../../../../_lib/db.js';
import { bucket, storeUploadedPhoto, discardPhoto } from '../../../../_lib/media.js';
import { getItemRow, canSee, canActOn, MAX_ITEM_PHOTOS } from '../../../../_lib/checklists.js';

// POST /api/checklists/items/:id/photos?name=&type=&w=&h= — ფოტო პუნქტზე (ბოდი = ბაიტები). იგივე ატვირთვის კოდია, რაც დავალებებში.
export const onRequestPost = handler(async ({ params, request, env, data }) => {
  const id = parseId(params.id), db = env.DB, user = data.user;
  bucket(env);
  const row = await getItemRow(db, id);
  if (!canSee(user, row)) throw new HttpError(404, 'პუნქტი ვერ მოიძებნა.');
  if (!canActOn(user, row)) throw forbidden('ძველი თარიღის ჩეკლისტს მხოლოდ მენეჯერი ან მფლობელი ასწორებს.');
  const n = await db.prepare('SELECT COUNT(*) AS n FROM checklist_media WHERE item_id = ?').bind(id).first('n');
  if (n >= MAX_ITEM_PHOTOS) throw new HttpError(400, `ერთ პუნქტზე მაქსიმუმ ${MAX_ITEM_PHOTOS} ფოტოა.`);
  const { item, key } = await storeUploadedPhoto(request, env, user);
  try {
    const r = await db.prepare('INSERT INTO checklist_media (item_id, media_id) SELECT ?, ? WHERE EXISTS (SELECT 1 FROM checklist_run_items WHERE id = ?)').bind(id, item.id, id).run();
    if (!r.meta.changes) throw new HttpError(404, 'პუნქტი ვერ მოიძებნა.');
  } catch (e) { await discardPhoto(env, item, key); throw e; }
  return json({ photo: { id: item.id, byId: user.id, by: user.name, at: item.at } }, 201);
});
