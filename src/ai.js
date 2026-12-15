import { ObjectId } from 'mongodb';
import { col } from './db.js';
import { config } from './config.js';

const MODEL = 'openrouter/free';
const PROMPT = 'You are UltraSpace AI, the chat assistant inside UltraSpace, the social platform by B.Y PRO. Reply in the language of the user, clearly and briefly. Never claim to be a human.';
const busy = new Set();

export async function aiReply(c, userId, room, caller) {
  if (busy.has(userId)) return;
  busy.add(userId);
  const typing = setInterval(() => room.emit('typing', { conversationId: c._id, userId: 'ai' }), 2000);
  room.emit('typing', { conversationId: c._id, userId: 'ai' });
  let text;
  try {
    const history = (await col('messages').find({ conversationId: c._id }).sort({ _id: -1 }).limit(12).toArray()).reverse();
    const extra = (await col('settings').findOne({ _id: 'ai' }))?.instructions || '';
    const r = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.OPENROUTER_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: MODEL, max_tokens: 700, messages: [
        { role: 'system', content: `${PROMPT}\n${extra}` },
        ...history.filter(m => m.text).map(m => ({ role: m.senderId === 'ai' ? 'assistant' : 'user', content: m.text })),
      ] }),
      signal: AbortSignal.timeout(60000),
    });
    if (!r.ok) console.error('openrouter', r.status);
    text = r.ok ? (await r.json()).choices?.[0]?.message?.content?.trim() : null;
  } catch (e) { console.error('openrouter', e.message); }
  finally { clearInterval(typing); busy.delete(userId); }
  const m = { _id: new ObjectId(), conversationId: c._id, senderId: 'ai', type: 'text', text: ((caller ? `@${caller} ` : '') + (text || 'UltraSpace AI is busy right now. Please try again later.')).slice(0, 4000), reactions: {}, seenBy: [], createdAt: new Date() };
  await col('messages').insertOne(m);
  await col('conversations').updateOne({ _id: c._id }, { $set: { updatedAt: m.createdAt, last: { text: m.text.slice(0, 120), senderId: 'ai' } } });
  room.emit('message:new', m);
}
