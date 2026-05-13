import { experimental_createMCPClient as createMCPClient } from 'ai';
import type { ToolExecutionOptions } from 'ai';
import { Experimental_StdioMCPTransport as StdioClientTransport } from 'ai/mcp-stdio';

let cached: Awaited<ReturnType<typeof createMCPClient>> | undefined;

export async function getMcpClient() {
  if (cached) return cached;
  cached = await createMCPClient({
    transport: new StdioClientTransport({
      command: process.execPath,
      args: ['run', 'lib/mcp-server.ts'],
      env: stringEnv(process.env),
    }),
  });
  return cached;
}

export async function closeMcpClient(): Promise<void> {
  if (!cached) return;
  await cached.close();
  cached = undefined;
}

function stringEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  return Object.fromEntries(
    Object.entries(env).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
  );
}

export async function callMcpTool(toolName: string, args: Record<string, unknown>): Promise<unknown> {
  const client = await getMcpClient();
  const tools = await client.tools();
  const tool = tools[toolName];
  if (!tool?.execute) {
    throw new Error(`MCP tool not found: ${toolName}`);
  }

  const result = await tool.execute(args, {} as ToolExecutionOptions);
  return unwrapMcpToolResult(result);
}

function unwrapMcpToolResult(result: unknown): unknown {
  if (!isObject(result)) return result;
  const content = result.content;
  if (!Array.isArray(content) || content.length === 0) return result;

  const first = content[0];
  if (!isObject(first) || first.type !== 'text' || typeof first.text !== 'string') {
    return result;
  }

  try {
    return JSON.parse(first.text);
  } catch {
    return first.text;
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
