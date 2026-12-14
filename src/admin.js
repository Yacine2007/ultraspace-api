import express, { Router } from 'express';
import { timingSafeEqual } from 'node:crypto';
import { ObjectId } from 'mongodb';
import { col } from './db.js';
import { push } from './push.js';
import { validHandle, taken } from './handles.js';
import { publicUser } from './auth.js';
import { view, uploadImage } from './posts.js';

export const admin = Router();

// لا دخول دون المفتاح السري ADMIN_KEY
admin.use((req, res, next) => {
  const a = Buffer.from(String(req.headers['x-admin-key'] || '')), b = Buffer.from(process.env.ADMIN_KEY || '');
  if (b.length >= 32 && a.length === b.length && timingSafeEqual(a, b)) return next();
  res.status(401).json({ error: 'Bad admin key' });
});

const oid = v => (ObjectId.isValid(v) ? new ObjectId(v) : null);

admin.get('/stats', async (req, res) => {
  const day = new Date(Date.now() - 864e5);
  const [users, active, verified, posts, messages, support] = await Promise.all([
    col('users').countDocuments(), col('users').countDocuments({ lastSeen: { $gt: day } }),
    col('users').countDocuments({ verifiedUntil: { $gt: new Date() } }), col('posts').countDocuments(),
    col('messages').countDocuments(), col('conversations').countDocuments({ type: 'support', last: { $exists: true } }),
  ]);
  res.json({ users, active, verified, posts, messages, support });
});

admin.get('/users', async (req, res) => {
  const list = await col('users').find().sort({ createdAt: -1 }).limit(500).toArray();
  res.json(list.map(u => ({ ...publicUser(u), verifiedUntil: u.verifiedUntil, banned: !!u.banned, lastSeen: u.lastSeen })));
});
// days: 30 للاشتراك الشهري، و0 لإزالة الشارة
admin.post('/users/:id', async (req, res) => {
  const set = {};
  const days = Number(req.body?.days);
  if (Number.isFinite(days) && days >= 0 && days <= 36500) set.verifiedUntil = days ? new Date(Date.now() + days * 864e5) : null;
  if (typeof req.body?.banned === 'boolean') set.banned = req.body.banned;
  if (req.body?.handle) {
    const h = String(req.body.handle).replace(/^@/, '').toLowerCase();
    if (!validHandle(h) || await taken(h, req.params.id)) return res.status(400).json({ error: 'Invalid or taken username' });
    set.handle = h;
  }
  if (Object.keys(set).length) await col('users').updateOne({ _id: req.params.id }, { $set: set });
  res.json({ ok: true });
});

admin.get('/posts', async (req, res) => res.json((await col('posts').find().sort({ _id: -1 }).limit(100).toArray()).map(p => view(p))));
admin.post('/posts', async (req, res) => {
  const text = String(req.body?.text || '').trim().slice(0, 3000);
  const img = String(req.body?.img || '');
  if (!text && !img) return res.status(400).json({ error: 'Empty post' });
  await col('posts').insertOne({ by: req.body?.by === 'bypro' ? 'bypro' : 'ultraspace', text, likes: [], createdAt: new Date(), ...(img.startsWith('https://i.ibb.co/') && { img }) });
  push(null, req.body?.by === 'bypro' ? 'B.Y PRO' : 'UltraSpace', text || 'New post');
  req.app.get('io').emit('posts:changed');
  res.json({ ok: true });
});
admin.delete('/posts/:id', async (req, res) => {
  if (oid(req.params.id)) await col('posts').deleteOne({ _id: oid(req.params.id) });
  req.app.get('io').emit('posts:changed');
  res.json({ ok: true });
});
admin.post('/upload', express.raw({ type: 'image/*', limit: '8mb' }), async (req, res) => {
  const url = await uploadImage(req.body);
  url ? res.json({ url }) : res.status(502).json({ error: 'Upload failed' });
});

admin.get('/support', async (req, res) => {
  const list = await col('conversations').find({ type: 'support', last: { $exists: true } }).sort({ updatedAt: -1 }).limit(200).toArray();
  const users = await col('users').find({ _id: { $in: list.map(c => c.members[0]) } }).toArray();
  const out = list.map(c => ({ id: c._id, user: publicUser(users.find(u => u._id === c.members[0])), last: c.last }));
  res.json(out.sort((a, b) => !!b.user?.verified - !!a.user?.verified)); // أولوية الموثقين
});
const support = id => oid(id) && col('conversations').findOne({ _id: oid(id), type: 'support' });
admin.get('/support/:id', async (req, res) => {
  const c = await support(req.params.id);
  if (!c) return res.status(404).json({ error: 'Not found' });
  res.json((await col('messages').find({ conversationId: c._id }).sort({ _id: -1 }).limit(100).toArray()).reverse());
});
admin.post('/support/:id', async (req, res) => {
  const c = await support(req.params.id), text = String(req.body?.text || '').trim().slice(0, 4000);
  if (!c || !text) return res.status(400).json({ error: 'Nothing to send' });
  const m = { _id: new ObjectId(), conversationId: c._id, senderId: 'support', type: 'text', text, reactions: {}, seenBy: [], createdAt: new Date() };
  await col('messages').insertOne(m);
  await col('conversations').updateOne({ _id: c._id }, { $set: { updatedAt: m.createdAt, last: { text: text.slice(0, 120), senderId: 'support' } } });
  req.app.get('io').to(c.members.map(x => `user:${x}`)).emit('message:new', m);
  push(c.members, 'Support', text);
  res.json({ ok: true });
});

admin.get('/ai', async (req, res) => res.json((await col('settings').findOne({ _id: 'ai' })) || { instructions: '' }));
admin.post('/ai', async (req, res) => {
  await col('settings').updateOne({ _id: 'ai' }, { $set: { instructions: String(req.body?.instructions || '').slice(0, 8000) } }, { upsert: true });
  res.json({ ok: true });
});
