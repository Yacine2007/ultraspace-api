import express, { Router } from 'express';
import { ObjectId } from 'mongodb';
import { col } from './db.js';
import { vapid } from './push.js';
import { uploadImage } from './posts.js';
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

router.post('/me/name', async (req, res) => {
  const name = String(req.body?.name || '').trim().slice(0, 40);
  if (name.length < 2) return res.status(400).json({ error: 'Name is too short.' });
  if (await col('users').findOne({ _id: { $ne: req.userId }, name: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') })) return res.status(409).json({ error: 'This name is already taken.' });
  await col('users').updateOne({ _id: req.userId }, { $set: { name, customName: true } });
  res.json({ name });
});
router.post('/me/avatar', express.raw({ type: 'image/*', limit: '4mb' }), async (req, res) => {
  const url = await uploadImage(req.body);
  if (!url) return res.status(502).json({ error: 'Upload failed' });
  await col('users').updateOne({ _id: req.userId }, { $set: { avatar: url, customAvatar: true } });
  res.json({ url });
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
  res.json(list.map(c => ({ id: c._id, type: c.type, name: c.name, owner: c.owner, admins: c.admins, members: c.members.map(m => byId.get(m)), last: c.last, updatedAt: c.updatedAt })));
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

const sysMsg = async (c, text) => {
  const m = { _id: new ObjectId(), conversationId: c._id, type: 'sys', text, createdAt: new Date() };
  await col('messages').insertOne(m);
  return m;
};
const notifyGroup = (req, ids) => req.app.get('io').to(ids.map(x => `user:${x}`)).emit('group:changed');

router.post('/groups', async (req, res) => {
  const name = String(req.body?.name || '').trim().slice(0, 40);
  const handles = [...new Set((Array.isArray(req.body?.handles) ? req.body.handles : []).map(h => String(h).replace(/^@/, '').toLowerCase()).slice(0, 49))];
  const found = await col('users').find({ handle: { $in: handles } }).toArray();
  if (!name || !found.length) return res.status(400).json({ error: 'Name and at least one member are required.' });
  const members = [req.userId, ...found.map(u => u._id).filter(i => i !== req.userId)];
  const c = { type: 'group', name, members, owner: req.userId, admins: [req.userId], updatedAt: new Date() };
  await col('conversations').insertOne(c);
  await sysMsg(c, `Group "${name}" was created`);
  notifyGroup(req, members);
  res.json({ id: c._id });
});

// تعديل المجموعة مع التحقق من الصلاحيات في الخادم
router.patch('/groups/:id', async (req, res) => {
  const c = await memberConversation(req.params.id, req.userId);
  if (!c || c.type !== 'group') return res.status(404).json({ error: 'Not found' });
  const me = req.userId, isAdm = c.admins.includes(me), isOwner = c.owner === me;
  const b = req.body || {}, set = {}, notes = [];
  const nm = async id => (await col('users').findOne({ _id: id }))?.name || 'User';
  if (typeof b.name === 'string' && b.name.trim() && b.name.trim() !== c.name) {
    if (!isAdm) return res.status(403).json({ error: 'Admins only' });
    set.name = b.name.trim().slice(0, 40); notes.push(`Group name changed to "${set.name}"`);
  }
  let members = c.members, admins = c.admins;
  if (Array.isArray(b.members)) {
    const next = [...new Set(b.members.filter(i => typeof i === 'string'))];
    const added = next.filter(i => !c.members.includes(i)), removed = c.members.filter(i => !next.includes(i));
    if (removed.length === 1 && removed[0] === me && !added.length && !isOwner) { notes.push(`${await nm(me)} left`); members = next; }
    else if (added.length || removed.length) {
      if (!isAdm) return res.status(403).json({ error: 'Admins only' });
      if (removed.includes(c.owner) || removed.some(i => c.admins.includes(i) && !isOwner)) return res.status(403).json({ error: 'Not allowed' });
      const real = await col('users').find({ _id: { $in: added } }).toArray();
      if (real.length !== added.length || next.length > 50) return res.status(400).json({ error: 'Invalid members' });
      for (const i of added) notes.push(`${await nm(i)} was added`);
      for (const i of removed) notes.push(`${await nm(i)} was removed`);
      members = next;
    }
  }
  if (Array.isArray(b.admins)) {
    const next = [...new Set([c.owner, ...b.admins.filter(i => members.includes(i))])];
    if (next.length !== admins.length || next.some(i => !admins.includes(i))) {
      if (!isOwner) return res.status(403).json({ error: 'Only the owner can manage admins' });
      admins = next;
    }
  }
  admins = admins.filter(i => members.includes(i));
  await col('conversations').updateOne({ _id: c._id }, { $set: { ...set, members, admins, updatedAt: new Date() } });
  for (const t of notes) await sysMsg(c, t);
  notifyGroup(req, [...new Set([...c.members, ...members])]);
  res.json({ ok: true });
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
