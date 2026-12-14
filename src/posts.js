import { push } from './push.js';
import { publicUser } from './auth.js';
import express, { Router } from 'express';
import { ObjectId } from 'mongodb';
import { col } from './db.js';
import { config } from './config.js';

export const posts = Router();
export const view = (p, me) => ({ id: p._id, by: p.by, text: p.text, img: p.img, ts: p.createdAt.getTime(), likes: p.likes?.length || 0, liked: !!p.likes?.includes(me) });

posts.get('/posts', async (req, res) => {
  const list = await col('posts').find().sort({ _id: -1 }).limit(50).toArray();
  res.json(list.map(p => view(p, req.userId)));
});
posts.post('/posts/:id/like', async (req, res) => {
  if (!ObjectId.isValid(req.params.id)) return res.status(404).json({ error: 'Not found' });
  const q = { _id: new ObjectId(req.params.id) };
  const p = await col('posts').findOne(q);
  if (!p) return res.status(404).json({ error: 'Not found' });
  await col('posts').updateOne(q, p.likes?.includes(req.userId) ? { $pull: { likes: req.userId } } : { $addToSet: { likes: req.userId } });
  res.json(view(await col('posts').findOne(q), req.userId));
});
export async function uploadImage(buf) {
  if (!Buffer.isBuffer(buf) || !buf.length) return null;
  const r = await fetch(`https://api.imgbb.com/1/upload?key=${encodeURIComponent(config.IMGBB_API_KEY)}`, {
    method: 'POST', body: new URLSearchParams({ image: buf.toString('base64') }), signal: AbortSignal.timeout(30000),
  });
  return (await r.json().catch(() => ({}))).data?.url || null;
}
// رفع صورة إلى ImgBB عبر الخادم فقط
posts.post('/upload', express.raw({ type: 'image/*', limit: '8mb' }), async (req, res) => {
  const url = await uploadImage(req.body);
  url ? res.json({ url }) : res.status(502).json({ error: 'Upload failed' });
});

const story = s => ({ id: String(s._id), by: s.by, ts: s.createdAt.getTime(), type: s.img ? 'img' : 'text', t: s.text, src: s.img });
posts.get('/stories', async (req, res) => {
  const list = await col('stories').find({ createdAt: { $gt: new Date(Date.now() - 864e5) } }).sort({ _id: -1 }).limit(100).toArray();
  const users = await col('users').find({ _id: { $in: list.map(s => s.by) } }).toArray();
  res.json({ stories: list.map(story), users: users.map(publicUser) });
});
posts.post('/stories', async (req, res) => {
  const text = String(req.body?.t || '').trim().slice(0, 500), img = String(req.body?.src || '');
  const ok = img.startsWith('https://i.ibb.co/');
  if (!text && !ok) return res.status(400).json({ error: 'Empty story' });
  await col('stories').insertOne({ by: req.userId, text, createdAt: new Date(), ...(ok && { img }) });
  req.app.get('io').emit('stories:changed');
  push(null, 'UltraSpace', 'New story');
  res.json({ ok: true });
});
