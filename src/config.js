import dotenv from 'dotenv';

const { GITHUB_TOKEN, GITHUB_REPO, GITHUB_BRANCH = 'main', CONFIG_FILES = '' } = process.env;
export const config = {};

// عنصر CONFIG_FILES: إما "path" (ملف KEY=value) أو "NAME:path" (ملف فيه القيمة فقط)
async function readEntry(entry) {
  const [name, path] = entry.includes(':') ? entry.split(':') : [null, entry];
  const url = `https://api.github.com/repos/${GITHUB_REPO}/contents/${path.trim()}?ref=${GITHUB_BRANCH}`;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${GITHUB_TOKEN}`, Accept: 'application/vnd.github.raw+json', 'User-Agent': 'ultraspace-api' },
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error(`config ${path}: HTTP ${res.status}`);
  const text = (await res.text()).trim();
  const values = name ? { [name.trim()]: text } : dotenv.parse(text);
  if (!Object.values(values).some(Boolean)) throw new Error(`config ${path}: empty`);
  return values;
}

export async function loadConfig() {
  const parts = await Promise.all(CONFIG_FILES.split(',').filter(Boolean).map(readEntry));
  Object.assign(config, ...parts);
}

export const watchConfig = onChange => setInterval(async () => {
  try { await loadConfig(); await onChange(); }
  catch (e) { console.error(e.message); } // تبقى آخر قيم صحيحة
}, 5 * 60 * 1000);
