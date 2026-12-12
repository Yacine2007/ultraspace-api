import { Server } from 'socket.io';
import { ObjectId } from 'mongodb';
import { col } from './db.js';
import { verifySession } from './auth.js';
import { memberConversation } from './chats.js';

export function attachSocket(http, origin) {
  const io = new Server(http, { cors: { origin }, maxHttpBufferSize: 1e5 });
  io.use((s, next) => {
    try { s.userId = verifySession(s.handshake.auth?.session); next(); }
    catch { next(new Error('unauthorized')); }
  });

  io.on('connection', s => {
    s.join(`user:${s.userId}`);
    let count = 0, since = Date.now();

    const on = (event, fn) => s.on(event, async (data, ack) => {
      const reply = typeof ack === 'function' ? ack : () => {};
      if (Date.now() - since > 10000) { count = 0; since = Date.now(); }
      if (++count > 60) return reply({ error: 'Slow down' });
      try {
        const c = await memberConversation(data?.conversationId, s.userId);
        if (!c) return reply({ error: 'Not found' });
        await fn(data, c, reply, io.to(c.members.map(m => `user:${m}`)));
      } catch (e) { console.error(e); reply({ error: 'Server error' }); }
    });

    on('message:send', async ({ text }, c, reply, room) => {
      const body = typeof text === 'string' ? text.trim().slice(0, 4000) : '';
      if (!body) return reply({ error: 'Empty message' });
      const m = { _id: new ObjectId(), conversationId: c._id, senderId: s.userId, type: 'text', text: body, reactions: {}, seenBy: [], createdAt: new Date() };
      await col('messages').insertOne(m);
      await col('conversations').updateOne({ _id: c._id }, { $set: { updatedAt: m.createdAt, last: { text: body.slice(0, 120), senderId: s.userId } } });
      room.emit('message:new', m);
      reply({ message: m });
    });

    on('typing', (d, c, reply, room) => room.except(`user:${s.userId}`).emit('typing', { conversationId: c._id, userId: s.userId }));

    on('seen', async (d, c, reply, room) => {
      await col('messages').updateMany({ conversationId: c._id, senderId: { $ne: s.userId } }, { $addToSet: { seenBy: s.userId } });
      room.emit('seen', { conversationId: c._id, userId: s.userId });
    });

    on('react', async ({ messageId }, c, reply, room) => {
      if (typeof messageId !== 'string' || !ObjectId.isValid(messageId)) return reply({ error: 'Not found' });
      const q = { _id: new ObjectId(messageId), conversationId: c._id }, field = `reactions.${s.userId}`;
      const m = await col('messages').findOne(q);
      if (!m) return reply({ error: 'Not found' });
      const liked = !m.reactions?.[s.userId];
      await col('messages').updateOne(q, liked ? { $set: { [field]: 'heart' } } : { $unset: { [field]: '' } });
      room.emit('react', { conversationId: c._id, messageId, userId: s.userId, liked });
    });
  });
  return io;
}
