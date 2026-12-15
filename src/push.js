import webpush from 'web-push';
import { col } from './db.js';

let keys;
// مفاتيح VAPID تُولَّد مرة واحدة وتُحفظ في القاعدة
export async function vapid() {
  if (keys) return keys;
  await col('settings').updateOne({ _id: 'vapid' }, { $setOnInsert: webpush.generateVAPIDKeys() }, { upsert: true });
  keys = await col('settings').findOne({ _id: 'vapid' });
  webpush.setVapidDetails('https://ultraspace-sm.vercel.app', keys.publicKey, keys.privateKey);
  return keys;
}
// ids = null تعني كل المشتركين
export async function push(ids, title, body) {
  try {
    await vapid();
    const subs = await col('subs').find(ids ? { userId: { $in: ids } } : {}).limit(2000).toArray();
    const payload = JSON.stringify({ title, body: String(body || '').slice(0, 120), icon: 'https://ultraspace-sm.vercel.app/logo.png' });
    await Promise.allSettled(subs.map(s => webpush.sendNotification(s.sub, payload, { TTL: 86400, urgency: 'high' }).catch(e => {
      if (e.statusCode === 404 || e.statusCode === 410) return col('subs').deleteOne({ _id: s._id });
    })));
  } catch (e) { console.error('push', e.message); }
}
