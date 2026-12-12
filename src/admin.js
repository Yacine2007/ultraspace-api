import express, { Router } from 'express';
import { timingSafeEqual } from 'node:crypto';
import { ObjectId } from 'mongodb';
import { col } from './db.js';
import { config } from './config.js';

export function adminRouter(getIo) {
  const r = Router();
  r.use((req, res, next) => {
    const a = Buffer.from(String(req.headers['x-admin-key'] || '')), b = Buffer.from(process.env.ADMIN_KEY || '');
    b.length >= 32 && a.length === b.length && timingSafeEqual(a, b) ? next() : res.status(401).json({ error: 'Wrong admin key' });
  });
  r.use(express.json({ limit: '8mb' }));

  r.get('/posts', async (req, res) => res.json(await col('posts').find().sort({ _id: -1 }).limit(100).toArray()));

  r.post('/posts', async (req, res) => {
    const { text = '', author, image } = req.body || {};
    if (!['bypro', 'ultraspace'].includes(author) || typeof text !== 'string' || (!text.trim() && !image)) return res.status(400).json({ error: 'Invalid post' });
    let url;
    if (typeof image === 'string' && image) {
      const up = await fetch(`https://api.imgbb.com/1/upload?key=${config.IMGBB_API_KEY}`, { method: 'POST', body: new URLSearchParams({ image }) });
      url = (await up.json()).data?.url;
      if (!url) return res.status(502).json({ error: 'Image upload failed' });
    }
    await col('posts').insertOne({ authorId: author, text: text.trim().slice(0, 4000), image: url, likes: [], createdAt: new Date() });
    res.json({ ok: true });
  });

  r.delete('/posts/:id', async (req, res) => {
    if (ObjectId.isValid(req.params.id)) await col('posts').deleteOne({ _id: new ObjectId(req.params.id) });
    res.json({ ok: true });
  });

  const thread = async id => ObjectId.isValid(id) && col('conversations').findOne({ _id: new ObjectId(id), members: 'support' });

  r.get('/support', async (req, res) => {
    const list = await col('conversations').find({ members: 'support', last: { $exists: true } }).sort({ updatedAt: -1 }).limit(100).toArray();
    const users = await col('users').find({ _id: { $in: list.flatMap(c => c.members) } }).toArray();
    res.json(list.map(c => ({ id: c._id, last: c.last, user: users.find(u => c.members.includes(u._id)) })));
  });

  r.get('/support/:id', async (req, res) => {
    const c = await thread(req.params.id);
    if (!c) return res.status(404).json({ error: 'Not found' });
    await col('messages').updateMany({ conversationId: c._id, senderId: { $ne: 'support' } }, { $addToSet: { seenBy: 'support' } });
    getIo().to(c.members.map(m => `user:${m}`)).emit('seen', { conversationId: c._id });
    res.json((await col('messages').find({ conversationId: c._id }).sort({ _id: -1 }).limit(100).toArray()).reverse());
  });

  r.post('/support/:id', async (req, res) => {
    const c = await thread(req.params.id), text = String(req.body?.text || '').trim().slice(0, 4000);
    if (!c || !text) return res.status(400).json({ error: 'Invalid reply' });
    const m = { _id: new ObjectId(), conversationId: c._id, senderId: 'support', type: 'text', text, reactions: {}, seenBy: [], createdAt: new Date() };
    await col('messages').insertOne(m);
    await col('conversations').updateOne({ _id: c._id }, { $set: { updatedAt: m.createdAt, last: { text: text.slice(0, 120), senderId: 'support' } } });
    getIo().to(c.members.map(x => `user:${x}`)).emit('message:new', m);
    res.json({ ok: true });
  });
  return r;
}
