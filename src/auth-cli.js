/**
 * One-time OAuth: opens browser, saves refresh token for MCP server use.
 * Run from project directory: npm run auth
 * Logs go to stderr only (stdout reserved for MCP).
 */
import './load-env.js';
import http from 'node:http';
import { URL } from 'node:url';
import open from 'open';
import {
  loadOAuthClient,
  saveTokens,
  SCOPES,
  getTokenPath,
  getRedirectUri,
} from './oauth.js';

const PORT = (() => {
  try {
    const u = new URL(getRedirectUri());
    return Number(u.port) || 80;
  } catch {
    return 4100;
  }
})();

async function main() {
  const oauth2Client = await loadOAuthClient();
  const authUrl = oauth2Client.generateAuthUrl({
    access_type: 'offline',
    scope: SCOPES,
    prompt: 'consent',
  });

  const server = http.createServer(async (req, res) => {
    if (!req.url || !req.url.includes('/oauth2callback')) {
      res.writeHead(404);
      res.end();
      return;
    }
    const qs = new URL(req.url, `http://127.0.0.1:${PORT}`).searchParams;
    const code = qs.get('code');
    const err = qs.get('error');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    if (err) {
      res.end(`<p>Authorization failed: ${err}</p>`);
      server.close();
      process.exit(1);
      return;
    }
    if (!code) {
      res.end('<p>No authorization code returned.</p>');
      server.close();
      process.exit(1);
      return;
    }
    res.end('<p>Authorization successful. You can close this tab and return to the terminal.</p>');
    try {
      const { tokens } = await oauth2Client.getToken(code);
      oauth2Client.setCredentials(tokens);
      await saveTokens(oauth2Client);
      console.error('Saved tokens to', getTokenPath());
    } catch (e) {
      console.error('Token exchange failed:', e.message);
      process.exitCode = 1;
    } finally {
      server.close();
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(PORT, '127.0.0.1', () => {
      console.error(
        `Listening on ${getRedirectUri()} — if the browser fails, open this URL manually:\n${authUrl}\n`,
      );
      open(authUrl).catch(() => {});
      resolve();
    });
  });

  await new Promise((r) => server.once('close', r));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
