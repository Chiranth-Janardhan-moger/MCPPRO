import { z } from 'zod4';
import { mcpClientManager } from '@/app/chat/lib/ai/mcp-servers/mcp-client-manager';
import { requireAdmin } from '@/lib/auth/admin';
import { inputErrorResponse, readJsonBody } from '@/lib/api/input';
import { serverNameSchema } from '@/lib/api/schemas';

export const revalidate = 0;

const mcpCallSchema = z.object({
  serverName: serverNameSchema,
  toolName: z.string().trim().min(1).max(128),
  args: z.record(z.string(), z.unknown()).optional().default({}),
}).strict();

export async function POST(request: Request) {
  try {
    await requireAdmin();
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    const status = message === 'UNAUTHORIZED' ? 401 : message === 'FORBIDDEN' ? 403 : 500;
    return Response.json(
      { error: status === 401 ? 'Unauthorized' : status === 403 ? 'Forbidden' : 'Internal server error' },
      { status },
    );
  }

  let input;
  try {
    input = mcpCallSchema.parse(await readJsonBody(request, 32 * 1024));
  } catch (error) {
    return inputErrorResponse(error);
  }

  if (!mcpClientManager.getServerConfig(input.serverName)) {
    return Response.json({ error: 'Unknown MCP server' }, { status: 404 });
  }

  const started = performance.now();
  try {
    const tools = await mcpClientManager.getTools(input.serverName);
    const toolDef = Object.hasOwn(tools, input.toolName) ? tools[input.toolName] : undefined;
    if (!toolDef || typeof toolDef.execute !== 'function') {
      return Response.json({ error: `Tool '${input.toolName}' not found on server '${input.serverName}'` }, { status: 404 });
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    const result = await Promise.race([
      Promise.resolve(toolDef.execute(input.args, { toolCallId: `playground-${Date.now()}`, messages: [] })),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Tool execution timed out')), 20_000);
      }),
    ]).finally(() => {
      if (timer) clearTimeout(timer);
    });

    return Response.json({
      success: true,
      serverName: input.serverName,
      toolName: input.toolName,
      latencyMs: Math.round(performance.now() - started),
      result,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Tool execution failed';
    return Response.json(
      { success: false, error: message === 'Tool execution timed out' ? message : 'Tool execution failed' },
      { status: 502 },
    );
  }
}
