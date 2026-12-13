import { Server } from 'socket.io';
import { ObjectId } from 'mongodb';
import { col } from './db.js';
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

    on('message:send', async ({ text, image, re, asSupport }, c, reply, room) => {
      if (await col('users').findOne({ _id: s.userId, banned: true })) return reply({ error: 'Your account is suspended' });
      const body = typeof text === 'string' ? text.trim().slice(0, 4000) : '';
      const img = typeof image === 'string' && image.startsWith('https://i.ibb.co/') ? image : null;
      if (!body && !img) return reply({ error: 'Empty message' });
      const m = { _id: new ObjectId(), conversationId: c._id, senderId: c.type === 'support' && asSupport && isAdmin(s.userId) ? 'support' : s.userId, type: img ? 'img' : 'text', text: body, ...(img && { image: img }), ...(typeof re === 'string' && { re: re.slice(0, 30) }), reactions: {}, seenBy: [], createdAt: new Date() };
      await col('messages').insertOne(m);
      await col('conversations').updateOne({ _id: c._id }, { $set: { updatedAt: m.createdAt, last: { text: body.slice(0, 120) || 'Photo', senderId: m.senderId } } });
      room.emit('message:new', m);
      reply({ message: m });
      if (c.type === 'ai') aiReply(c, s.userId, io.to(`user:${s.userId}`)).catch(e => console.error(e.message));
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
