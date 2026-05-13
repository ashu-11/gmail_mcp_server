/**
 * Gmail MCP server (stdio). Do not write to stdout except MCP protocol.
 */
import './load-env.js';
import * as z from 'zod/v4';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { loadOAuthClient, isAuthenticated } from './oauth.js';
import { getGmailOrThrow, labelNamesToIds } from './gmail.js';

function jsonText(obj) {
  return {
    content: [{ type: 'text', text: JSON.stringify(obj, null, 2) }],
  };
}

function errText(message) {
  return {
    content: [{ type: 'text', text: message }],
    isError: true,
  };
}

const mcpServer = new McpServer(
  {
    name: 'gmail-mcp-server',
    version: '1.0.0',
  },
  {
    instructions:
      'Gmail tools require one-time OAuth: in gmail-mcp-server directory run `npm run auth` with GOOGLE_CLIENT_ID/SECRET in .env. Use gmail_search_threads + gmail_modify_thread to label and archive. Use gmail_create_filter for automatic routing of new mail.',
  },
);

mcpServer.registerTool(
  'gmail_auth_status',
  {
    description:
      'Check whether Gmail OAuth tokens are loaded (run `npm run auth` in gmail-mcp-server if not).',
    inputSchema: z.object({}),
  },
  async () => {
    try {
      const auth = await loadOAuthClient();
      const ok = isAuthenticated(auth);
      return jsonText({
        authenticated: ok,
        hasRefreshToken: !!auth.credentials?.refresh_token,
      });
    } catch (e) {
      return errText(e.message);
    }
  },
);

mcpServer.registerTool(
  'gmail_search_threads',
  {
    description:
      'List threads matching a Gmail search query (same syntax as the Gmail search box).',
    inputSchema: {
      query: z
        .string()
        .describe(
          'Gmail search query, e.g. "label:inbox newer_than:7d", "from:marketing@", "category:promotions"',
        ),
      maxResults: z
        .number()
        .optional()
        .describe('Max threads to return (default 20, max 50 per request)'),
      pageToken: z
        .string()
        .optional()
        .describe(
          'Pagination token from a prior gmail_search_threads response (nextPageToken)',
        ),
    },
  },
  async ({ query, maxResults, pageToken }) => {
    try {
      const gmail = await getGmailOrThrow();
      const max = Math.min(Math.max(maxResults ?? 20, 1), 50);
      const res = await gmail.users.threads.list({
        userId: 'me',
        q: query,
        maxResults: max,
        ...(pageToken ? { pageToken } : {}),
      });
      const threads = res.data.threads || [];
      return jsonText({
        resultSizeEstimate: res.data.resultSizeEstimate,
        nextPageToken: res.data.nextPageToken,
        threads: threads.map((t) => ({ id: t.id, snippet: t.snippet })),
      });
    } catch (e) {
      return errText(e.message);
    }
  },
);

mcpServer.registerTool(
  'gmail_get_thread',
  {
    description:
      'Get one thread by id (headers/snippets/messages). Use after gmail_search_threads.',
    inputSchema: {
      threadId: z.string().describe('Thread id from gmail_search_threads'),
      format: z
        .enum(['minimal', 'metadata', 'full'])
        .optional()
        .describe('Default metadata (headers). Use full only when necessary.'),
    },
  },
  async ({ threadId, format }) => {
    try {
      const gmail = await getGmailOrThrow();
      const fmt = format ?? 'metadata';
      const params = {
        userId: 'me',
        id: threadId,
        format: fmt === 'minimal' ? 'minimal' : fmt === 'full' ? 'full' : 'metadata',
      };
      if (fmt === 'metadata') {
        params.metadataHeaders = [
          'From',
          'To',
          'Subject',
          'Date',
          'List-Unsubscribe',
        ];
      }
      const res = await gmail.users.threads.get(params);
      return jsonText(res.data);
    } catch (e) {
      return errText(e.message);
    }
  },
);

mcpServer.registerTool(
  'gmail_list_labels',
  {
    description: 'List all labels (name and id) for this mailbox.',
    inputSchema: z.object({}),
  },
  async () => {
    try {
      const gmail = await getGmailOrThrow();
      const res = await gmail.users.labels.list({ userId: 'me' });
      const labels = (res.data.labels || []).map((l) => ({
        id: l.id,
        name: l.name,
        type: l.type,
      }));
      return jsonText({ labels });
    } catch (e) {
      return errText(e.message);
    }
  },
);

mcpServer.registerTool(
  'gmail_create_label',
  {
    description:
      'Create a user label. Nested names use slash, e.g. Auto/Marketing.',
    inputSchema: {
      name: z.string().describe('Label display name'),
    },
  },
  async ({ name }) => {
    try {
      const gmail = await getGmailOrThrow();
      const res = await gmail.users.labels.create({
        userId: 'me',
        requestBody: {
          name,
          labelListVisibility: 'labelShow',
          messageListVisibility: 'show',
        },
      });
      return jsonText({
        id: res.data.id,
        name: res.data.name,
      });
    } catch (e) {
      return errText(e.message);
    }
  },
);

mcpServer.registerTool(
  'gmail_modify_thread',
  {
    description:
      'Add/remove labels on a thread. Set archive true to remove INBOX (archive). Use system label names: INBOX, UNREAD, STARRED, TRASH, etc.',
    inputSchema: {
      threadId: z.string(),
      addLabelNames: z
        .array(z.string())
        .optional()
        .describe('User labels by name, e.g. Auto/Marketing'),
      removeLabelNames: z.array(z.string()).optional(),
      archive: z
        .boolean()
        .optional()
        .describe('If true, removes INBOX (archives the thread)'),
    },
  },
  async ({ threadId, addLabelNames, removeLabelNames, archive }) => {
    try {
      const gmail = await getGmailOrThrow();
      const addLabelIds = [
        ...(await labelNamesToIds(gmail, addLabelNames ?? [])),
      ];
      const removeLabelIds = [
        ...(await labelNamesToIds(gmail, removeLabelNames ?? [])),
      ];
      if (archive) {
        removeLabelIds.push('INBOX');
      }
      if (
        !addLabelIds.length &&
        !removeLabelIds.length
      ) {
        return errText(
          'Nothing to do: pass addLabelNames, removeLabelNames, or archive=true.',
        );
      }
      const requestBody = {};
      if (addLabelIds.length) requestBody.addLabelIds = addLabelIds;
      if (removeLabelIds.length) requestBody.removeLabelIds = removeLabelIds;
      const res = await gmail.users.threads.modify({
        userId: 'me',
        id: threadId,
        requestBody,
      });
      return jsonText({
        id: res.data.id,
        snippet: res.data.snippet,
        labelIds: res.data.messages?.[0]?.labelIds,
      });
    } catch (e) {
      return errText(e.message);
    }
  },
);

mcpServer.registerTool(
  'gmail_trash_thread',
  {
    description: 'Move a thread to Trash.',
    inputSchema: {
      threadId: z.string(),
    },
  },
  async ({ threadId }) => {
    try {
      const gmail = await getGmailOrThrow();
      await gmail.users.threads.trash({ userId: 'me', id: threadId });
      return jsonText({ trashed: true, threadId });
    } catch (e) {
      return errText(e.message);
    }
  },
);

mcpServer.registerTool(
  'gmail_create_filter',
  {
    description:
      'Create a Gmail filter (applies to future messages). Requires gmail.settings.basic scope. Provide Gmail criteria (from and/or query).',
    inputSchema: {
      from: z.string().optional().describe('Sender contains / equals per Gmail filter rules'),
      query: z
        .string()
        .optional()
        .describe('Full Gmail search query for matching messages'),
      addLabelNames: z
        .array(z.string())
        .optional()
        .describe('Labels to apply (must exist or create first)'),
      removeFromInbox: z
        .boolean()
        .optional()
        .describe('If true, archive matching mail (skip inbox)'),
      markImportant: z.boolean().optional(),
    },
  },
  async ({
    from,
    query,
    addLabelNames,
    removeFromInbox,
    markImportant,
  }) => {
    try {
      const gmail = await getGmailOrThrow();
      if (!from && !query) {
        return errText('Provide at least one of: from, query');
      }
      const criteria = {};
      if (from) criteria.from = from;
      if (query) criteria.query = query;

      const addLabelIds = await labelNamesToIds(gmail, addLabelNames ?? []);
      const action = {};
      if (addLabelIds.length) action.addLabelIds = addLabelIds;
      if (removeFromInbox) action.removeLabelIds = ['INBOX'];
      if (markImportant !== undefined) action.markImportant = markImportant;

      const res = await gmail.users.settings.filters.create({
        userId: 'me',
        requestBody: {
          criteria,
          action,
        },
      });
      return jsonText(res.data);
    } catch (e) {
      return errText(e.message);
    }
  },
);

async function main() {
  const transport = new StdioServerTransport();
  await mcpServer.connect(transport);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
