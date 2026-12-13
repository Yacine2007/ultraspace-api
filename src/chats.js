import { Router } from 'express';
import { ObjectId } from 'mongodb';
import { col } from './db.js';
import { publicUser, isAdmin } from './auth.js';

export const router = Router();

// المحادثة تُعاد فقط إذا كان المستخدم عضواً فيها
export const memberConversation = async (id, userId) =>
  typeof id === 'string' && ObjectId.isValid(id)
    ? col('conversations').findOne({ _id: new ObjectId(id), ...(isAdmin(userId) ? { $or: [{ members: userId }, { type: 'support' }] } : { members: userId }) })
    : null;

router.get('/me', async (req, res) => res.json({ ...publicUser(await col('users').findOne({ _id: req.userId })), isAdmin: isAdmin(req.userId) }));

router.get('/users/:handle', async (req, res) => {
  const u = await col('users').findOne({ handle: req.params.handle.toLowerCase() });
  u ? res.json(publicUser(u)) : res.status(404).json({ error: 'User not found' });
});

router.get('/conversations', async (req, res) => {
  const list = await col('conversations').find({ members: req.userId }).sort({ updatedAt: -1 }).limit(100).toArray();
  const users = await col('users').find({ _id: { $in: list.flatMap(c => c.members) } }).toArray();
  const byId = new Map(users.map(u => [u._id, publicUser(u)]));
  res.json(list.map(c => ({ id: c._id, type: c.type, members: c.members.map(m => byId.get(m)), last: c.last, updatedAt: c.updatedAt })));
});

router.post('/conversations', async (req, res) => {
  if (req.body?.handle === 'support') {
    const s = await col('conversations').findOneAndUpdate(
      { key: `support:${req.userId}` },
      { $setOnInsert: { type: 'support', members: [req.userId], updatedAt: new Date() } },
      { upsert: true, returnDocument: 'after' });
    return res.json({ id: s._id, type: 'support' });
  }
  const handle = String(req.body?.handle || '').replace(/^@/, '').toLowerCase();
  const other = await col('users').findOne({ handle });
  if (!other || other._id === req.userId) return res.status(404).json({ error: 'User not found' });
  const members = [req.userId, other._id].sort();
  const c = await col('conversations').findOneAndUpdate(
    { key: members.join(':') },
    { $setOnInsert: { type: 'direct', members, updatedAt: new Date() } },
    { upsert: true, returnDocument: 'after' },
  );
  res.json({ id: c._id, type: c.type, peer: publicUser(other) });
});

router.get('/conversations/:id/messages', async (req, res) => {
  const c = await memberConversation(req.params.id, req.userId);
  if (!c) return res.status(404).json({ error: 'Not found' });
  const q = { conversationId: c._id };
  const before = req.query.before;
  if (typeof before === 'string' && ObjectId.isValid(before)) q._id = { $lt: new ObjectId(before) };
  const list = await col('messages').find(q).sort({ _id: -1 }).limit(50).toArray();
  res.json(list.reverse());
});
