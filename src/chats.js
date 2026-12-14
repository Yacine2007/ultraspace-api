import { Router } from 'express';
import { ObjectId } from 'mongodb';
import { col } from './db.js';
import { vapid } from './push.js';
import { ensureHandle, validHandle, taken } from './handles.js';
import { publicUser, isAdmin } from './auth.js';

export const router = Router();

// المحادثة تُعاد فقط إذا كان المستخدم عضواً فيها
export const memberConversation = async (id, userId) =>
  typeof id === 'string' && ObjectId.isValid(id)
    ? col('conversations').findOne({ _id: new ObjectId(id), ...(isAdmin(userId) ? { $or: [{ members: userId }, { type: 'support' }] } : { members: userId }) })
    : null;

router.get('/me', async (req, res) => {
  const u = await ensureHandle(await col('users').findOne({ _id: req.userId }));
  res.json({ ...publicUser(u), handleChangedAt: u?.handleChangedAt?.getTime() || 0, verifiedUntil: u?.verifiedUntil, isAdmin: isAdmin(req.userId) });
});

router.get('/push/key', async (req, res) => res.json({ key: (await vapid()).publicKey }));
router.post('/push/subscribe', async (req, res) => {
  const sub = req.body?.sub;
  if (!String(sub?.endpoint || '').startsWith('https://') || !sub.keys) return res.status(400).json({ error: 'Bad subscription' });
  await col('subs').updateOne({ _id: sub.endpoint }, { $set: { userId: req.userId, sub } }, { upsert: true });
  res.json({ ok: true });
});
router.post('/push/unsubscribe', async (req, res) => {
  await col('subs').deleteOne({ _id: String(req.body?.endpoint), userId: req.userId });
  res.json({ ok: true });
});

router.post('/me/handle', async (req, res) => {
  const h = String(req.body?.handle || '').trim().replace(/^@/, '').toLowerCase();
  if (!validHandle(h)) return res.status(400).json({ error: 'Username: 4–20 letters, numbers or underscores.' });
  const u = await col('users').findOne({ _id: req.userId });
  const left = (u?.handleChangedAt?.getTime() || 0) + 60 * 864e5 - Date.now();
  if (left > 0) return res.status(429).json({ error: `You can change it in ${Math.ceil(left / 864e5)} days. Urgent? Contact Support.` });
  if (await taken(h, req.userId)) return res.status(409).json({ error: 'That username is taken.' });
  await col('users').updateOne({ _id: req.userId }, { $set: { handle: h, handleChangedAt: new Date() } });
  res.json({ handle: h });
});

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
  if (req.body?.handle === 'ultraspace_ai') {
    const a = await col('conversations').findOneAndUpdate(
      { key: `ai:${req.userId}` },
      { $setOnInsert: { type: 'ai', members: [req.userId], updatedAt: new Date() } },
      { upsert: true, returnDocument: 'after' });
    return res.json({ id: a._id, type: 'ai' });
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
