import jwt from 'jsonwebtoken';
import { col } from './db.js';
import { ensureHandle } from './handles.js';

const { ACCOUNTS_API, SESSION_SECRET, ALLOWED_ORIGIN } = process.env;

export const isAdmin = id => (process.env.ADMIN_IDS || '').split(',').map(x => x.trim()).includes(id);
export const publicUser = u => u && ({ id: u._id, handle: u.handle, name: u.name, avatar: u.avatar, verified: u.verifiedUntil > new Date() });
export const verifySession = token => jwt.verify(token, SESSION_SECRET, { algorithms: ['HS256'] }).sub;

// يتحقق من رمز B.Y PRO لدى خادم الحسابات ثم يصدر جلسة UltraSpace
export async function createSession(req, res) {
  const token = req.body?.token;
  if (typeof token !== 'string' || !token) return res.status(400).json({ error: 'token required' });

  const r = await fetch(`${ACCOUNTS_API}/api/v1/sso/me`, {
    headers: { Authorization: `Bearer ${token}`, Origin: ALLOWED_ORIGIN },
    signal: AbortSignal.timeout(70000),
  });
  if (!r.ok) {
    console.error('sso/me', r.status);
    return res.status(r.status < 500 ? 401 : 502).json({ error: 'B.Y PRO verification failed' });
  }
  const { user } = await r.json();
  if (!user?.userId) return res.status(502).json({ error: 'Unexpected accounts response' });

  const id = String(user.userId);
  const old = await col('users').findOne({ _id: id });
  const set = { lastSeen: new Date(), ...(!old?.customName && { name: String(user.name || 'User').slice(0, 80) }) };
  if (!old?.customAvatar && String(user.avatarUrl || '').startsWith('https://i.ibb.co/')) set.avatar = user.avatarUrl;
  await col('users').updateOne({ _id: id }, { $set: set, $setOnInsert: { createdAt: new Date() } }, { upsert: true });

  res.json({
    session: jwt.sign({}, SESSION_SECRET, { subject: id, expiresIn: '180d' }),
    user: publicUser(await ensureHandle(await col('users').findOne({ _id: id }))),
  });
}

export function requireAuth(req, res, next) {
  try { req.userId = verifySession(req.headers.authorization?.replace(/^Bearer /, '')); next(); }
  catch { res.status(401).json({ error: 'Login required' }); }
}
