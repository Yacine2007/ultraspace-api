import http from 'node:http';
import express from 'express';
import cors from 'cors';
import { rateLimit } from 'express-rate-limit';
import { loadConfig, watchConfig } from './config.js';
import { connect } from './db.js';
import { createSession, requireAuth } from './auth.js';
import { router } from './chats.js';
import { posts } from './posts.js';
import { admin } from './admin.js';
import { attachSocket } from './socket.js';

for (const k of ['GITHUB_TOKEN', 'GITHUB_REPO', 'CONFIG_FILES', 'ACCOUNTS_API', 'ALLOWED_ORIGIN', 'SESSION_SECRET']) {
  if (!process.env[k]) throw new Error(`Missing env: ${k}`);
}
if (process.env.SESSION_SECRET.length < 32) throw new Error('SESSION_SECRET is too short');

await loadConfig();
await connect();
watchConfig(connect);

const app = express();
const origin = process.env.ALLOWED_ORIGIN;
app.set('trust proxy', 1);
app.use(cors({ origin }));
app.use(express.json({ limit: '32kb' }));
app.get('/health', (req, res) => res.json({ ok: true }));
app.post('/auth/session', rateLimit({ windowMs: 60000, limit: 20 }), createSession);
app.use('/admin', (req, res, next) => { if (req.method !== 'GET') res.on('finish', () => app.get('io').emit('posts:changed')); next(); });
app.use('/admin', rateLimit({ windowMs: 60000, limit: 300 }), admin);
app.use(requireAuth, rateLimit({ windowMs: 60000, limit: 200 }), router, posts);
app.use((err, req, res, next) => { console.error(err.message); res.status(500).json({ error: 'Server error' }); });

const server = http.createServer(app);
app.set('io', attachSocket(server, origin));
server.listen(process.env.PORT || 3000, () => console.log('UltraSpace API ready'));
