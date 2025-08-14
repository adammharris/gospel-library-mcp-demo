import { tool } from 'ai';
import { z } from 'zod';

/**
 * Minimal MCP client tool for the Gospel Library MCP Server.
 * It sends a JSON RPC style request over POST (fallback) if SSE streaming is not required.
 * If SSE streaming support is later added to AI SDK tools, this can be adapted to stream.
 */
export const queryGospelLibrary = tool({
  description: 'Query the Gospel Library MCP server for scripture or related content.',
  inputSchema: z.object({
    query: z.string().min(1).describe('User natural language query, e.g. "John 3:16 meaning"'),
  }),
  execute: async ({ query }) => {
    const endpoint = process.env.MCP_SERVER_URL;
    if (!endpoint) {
      return { error: 'MCP_SERVER_URL not configured' };
    }

    // The given endpoint is an SSE endpoint. For a simple tool call we perform a fetch with a query parameter.
    // If the remote server strictly requires SSE subscription, you may need to build a custom model/provider integration instead.
    const url = `${endpoint}?q=${encodeURIComponent(query)}`;
    const response = await fetch(url, {
      method: 'GET',
      headers: {
        Accept: 'text/event-stream',
      },
    });

    if (!response.ok) {
      return { error: `MCP request failed with status ${response.status}` };
    }

    // Collect a limited amount of SSE data (first few events) to return as a string.
    const reader = response.body?.getReader();
    if (!reader) {
      return { error: 'No response body from MCP server' };
    }

    const decoder = new TextDecoder();
    let accumulated = '';
    let events = 0;
    const maxEvents = 5;

    while (events < maxEvents) {
      const { value, done } = await reader.read();
      if (done) break;
      accumulated += decoder.decode(value, { stream: true });
      // crude event counting
      events = (accumulated.match(/\n\n/g) || []).length;
    }

    return { raw: accumulated.trim() };
  },
});
