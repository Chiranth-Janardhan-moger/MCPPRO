import { mcpClientManager } from '@/app/chat/lib/ai/mcp-servers/mcp-client-manager';
import { requireAdmin } from '@/lib/auth/admin';
import { inputErrorResponse, readJsonBody } from '@/lib/api/input';
import { mcpServerTestSchema } from '@/lib/api/schemas';

export const revalidate = 0;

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
    input = mcpServerTestSchema.parse(await readJsonBody(request, 4 * 1024));
  } catch (error) {
    return inputErrorResponse(error);
  }

  const config = mcpClientManager.getServerConfig(input.serverName);
  if (!config) return Response.json({ error: 'Unknown MCP server' }, { status: 404 });

  const started = performance.now();
  try {
    const tools = await mcpClientManager.getTools(input.serverName);
    return Response.json({
      success: true,
      serverName: input.serverName,
      latencyMs: Math.round(performance.now() - started),
      toolCount: Object.keys(tools).length,
      tools: Object.keys(tools),
    });
  } catch {
    return Response.json({ success: false, error: 'MCP server is unavailable' }, { status: 502 });
  }
}
