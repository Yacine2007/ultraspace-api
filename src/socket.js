import { Server } from 'socket.io';
import { ObjectId } from 'mongodb';
import { col } from './db.js';
import { push } from './push.js';
import { aiReply } from './ai.js';
import { verifySession, isAdmin } from './auth.js';
import { memberConversation } from './chats.js';

export function attachSocket(http, origin) {
  const io = new Server(http, { cors: { origin }, maxHttpBufferSize: 1e5 });
  io.use((s, next) => {
    try { s.userId = verifySession(s.handshake.auth?.session); next(); }
    catch { next(new Error('unauthorized')); }
  });

  setImmediate(() => {}); 
  io.on('connection', s => {
    s.join(`user:${s.userId}`);
    if (isAdmin(s.userId)) s.join('admins');
    let count = 0, since = Date.now();

    const on = (event, fn) => s.on(event, async (data, ack) => {
      const reply = typeof ack === 'function' ? ack : () => {};
      if (Date.now() - since > 10000) { count = 0; since = Date.now(); }
      if (++count > 60) return reply({ error: 'Slow down' });
      try {
        const c = await memberConversation(data?.conversationId, s.userId);
        if (!c) return reply({ error: 'Not found' });
        await fn(data, c, reply, io.to([...c.members.map(m => `user:${m}`), ...(c.type === 'support' ? ['admins'] : [])]));
      } catch (e) { console.error(e); reply({ error: 'Server error' }); }
    });

    on('message:send', async ({ text, image, re, asSupport, fwd }, c, reply, room) => {
      if (await col('users').findOne({ _id: s.userId, banned: true })) return reply({ error: 'Your account is suspended' });
      const body = typeof text === 'string' ? text.trim().slice(0, 4000) : '';
      const img = typeof image === 'string' && image.startsWith('https://i.ibb.co/') ? image : null;
      if (!body && !img) return reply({ error: 'Empty message' });
      const m = { _id: new ObjectId(), conversationId: c._id, senderId: c.type === 'support' && asSupport && isAdmin(s.userId) ? 'support' : s.userId, type: img ? 'img' : 'text', text: body, ...(img && { image: img }), ...(fwd === true && { fwd }), ...(typeof re === 'string' && { re: re.slice(0, 30) }), reactions: {}, seenBy: [], createdAt: new Date() };
      await col('messages').insertOne(m);
      await col('conversations').updateOne({ _id: c._id }, { $set: { updatedAt: m.createdAt, last: { text: body.slice(0, 120) || 'Photo', senderId: m.senderId } } });
      room.emit('message:new', m);
      reply({ message: m });
      const from = m.senderId === 'support' ? { name: 'Support' } : await col('users').findOne({ _id: s.userId });
      push(c.members.filter(x => x !== m.senderId), c.type === 'group' ? c.name : from?.name || 'UltraSpace', (c.type === 'group' ? `${from?.name}: ` : '') + (body || '📷 Photo'));
      if (c.type === 'ai') aiReply(c, s.userId, io.to(`user:${s.userId}`)).catch(e => console.error(e.message));
      if (c.type === 'group' && /(^|\s)@(ai|ultraspace_ai)(?![a-z0-9_])/i.test(body)) aiReply(c, s.userId, room, from?.name).catch(e => console.error(e.message));
    });

    on('typing', (d, c, reply, room) => room.except(`user:${s.userId}`).emit('typing', { conversationId: c._id, userId: s.userId }));

    on('seen', async (d, c, reply, room) => {
      await col('messages').updateMany({ conversationId: c._id, senderId: { $ne: s.userId } }, { $addToSet: { seenBy: s.userId } });
      room.emit('seen', { conversationId: c._id, userId: s.userId });
    });

    on('delete', async ({ messageId }, c, reply, room) => {
      if (!ObjectId.isValid(messageId)) return;
      const r = await col('messages').deleteOne({ _id: new ObjectId(messageId), conversationId: c._id, senderId: s.userId });
      if (r.deletedCount) room.emit('deleted', { conversationId: c._id, messageId });
    });

    on('react', async ({ messageId, r }, c, reply, room) => {
      if (typeof messageId !== 'string' || !ObjectId.isValid(messageId) || typeof r !== 'string' || !r || r.length > 24) return reply({ error: 'Not found' });
      const q = { _id: new ObjectId(messageId), conversationId: c._id }, field = `reactions.${s.userId}`;
      const m = await col('messages').findOne(q);
      if (!m) return reply({ error: 'Not found' });
      const off = m.reactions?.[s.userId] === r;
      await col('messages').updateOne(q, off ? { $unset: { [field]: '' } } : { $set: { [field]: r } });
      const reactions = { ...m.reactions, [s.userId]: r };
      if (off) delete reactions[s.userId];
      room.emit('react', { conversationId: c._id, messageId, reactions });
      if (!off && m.senderId !== s.userId) {
        const u = await col('users').findOne({ _id: s.userId });
        push([m.senderId], u?.name || 'UltraSpace', `Reacted to your message`);
      }
    });
  });
  return io;
}
