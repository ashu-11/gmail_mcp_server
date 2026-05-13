import fs from 'fs/promises';
import path from 'path';
import os from 'os';
import { OAuth2Client } from 'google-auth-library';

/** Required to label threads, archive, trash; create filters in Gmail settings */
export const SCOPES = [
  'https://www.googleapis.com/auth/gmail.modify',
  'https://www.googleapis.com/auth/gmail.settings.basic',
];

export function getTokenPath() {
  return (
    process.env.GMAIL_MCP_TOKEN_PATH ||
    path.join(os.homedir(), '.gmail-mcp', 'tokens.json')
  );
}

export function getRedirectUri() {
  return (
    process.env.GMAIL_MCP_REDIRECT_URI ||
    'http://127.0.0.1:4100/oauth2callback'
  );
}

export async function loadOAuthClient() {
  const clientId = process.env.GOOGLE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new Error(
      'Missing GOOGLE_CLIENT_ID or GOOGLE_CLIENT_SECRET. Copy .env.example to .env and fill in Google OAuth credentials.',
    );
  }
  const oAuth2Client = new OAuth2Client(
    clientId,
    clientSecret,
    getRedirectUri(),
  );
  const tokenPath = getTokenPath();
  try {
    const raw = await fs.readFile(tokenPath, 'utf8');
    const tokens = JSON.parse(raw);
    oAuth2Client.setCredentials(tokens);
  } catch {
    // first run: no tokens yet
  }
  return oAuth2Client;
}

export async function saveTokens(oAuth2Client) {
  const tokenPath = getTokenPath();
  await fs.mkdir(path.dirname(tokenPath), { recursive: true });
  await fs.writeFile(
    tokenPath,
    JSON.stringify(oAuth2Client.credentials, null, 2),
    'utf8',
  );
}

export function isAuthenticated(oAuth2Client) {
  const c = oAuth2Client.credentials;
  return !!(c && (c.refresh_token || c.access_token));
}
