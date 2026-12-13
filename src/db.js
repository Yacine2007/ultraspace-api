import { MongoClient } from 'mongodb';
import { config } from './config.js';

let client, db, uri;
export const col = name => db.collection(name);

export async function connect() {
  if (config.MONGODB_URI === uri) return;
  const next = new MongoClient(config.MONGODB_URI);
  await next.connect();
  const nextDb = next.db(process.env.DB_NAME || 'UltraSpace');
  await Promise.all([
    nextDb.collection('users').createIndex({ handle: 1 }),
    nextDb.collection('stories').createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    nextDb.collection('conversations').createIndex({ key: 1 }, { unique: true, sparse: true }),
    nextDb.collection('conversations').createIndex({ members: 1, updatedAt: -1 }),
    nextDb.collection('messages').createIndex({ conversationId: 1, _id: -1 }),
    nextDb.collection('stories').createIndex({ createdAt: 1 }, { expireAfterSeconds: 86400 }),
  ]);
  const old = client;
  client = next; db = nextDb; uri = config.MONGODB_URI;
  old?.close().catch(() => {});
}
