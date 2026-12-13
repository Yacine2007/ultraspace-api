import { col } from './db.js';

const RESERVED = ['support', 'ultraspace', 'bypro', 'ultraspace_ai', 'admin'];
export const validHandle = h => /^[a-z0-9_]{4,20}$/.test(h) && !RESERVED.includes(h);
export const taken = async (h, id) => !!(await col('users').findOne({ handle: h, _id: { $ne: id } }));

// يولّد معرّفاً فريداً لمن ليس له معرّف
export async function ensureHandle(u) {
  if (!u || u.handle) return u;
  const base = String(u.name || '').normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 14);
  let h = base.length >= 4 ? base : 'user';
  while (!validHandle(h) || await taken(h, u._id)) h = `${(base || 'user').slice(0, 14)}_${Math.floor(1000 + Math.random() * 9000)}`;
  await col('users').updateOne({ _id: u._id }, { $set: { handle: h } });
  return { ...u, handle: h };
}
