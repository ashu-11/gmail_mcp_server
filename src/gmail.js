import { google } from 'googleapis';
import { loadOAuthClient, isAuthenticated } from './oauth.js';

export async function getGmailOrThrow() {
  const auth = await loadOAuthClient();
  if (!isAuthenticated(auth)) {
    throw new Error(
      'Gmail not authorized. In gmail-mcp-server run: npm run auth (with .env configured).',
    );
  }
  return google.gmail({ version: 'v1', auth });
}

export async function labelNamesToIds(gmail, names) {
  if (!names?.length) return [];
  const res = await gmail.users.labels.list({ userId: 'me' });
  const labels = res.data.labels || [];
  const map = new Map(labels.map((l) => [l.name, l.id]));
  const ids = [];
  for (const name of names) {
    const id = map.get(name);
    if (!id) {
      throw new Error(
        `Unknown label "${name}". Create it with gmail_create_label first.`,
      );
    }
    ids.push(id);
  }
  return ids;
}
