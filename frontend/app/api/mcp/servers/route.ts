import { mcpClientManager, type MCPServerConfig } from '@/app/chat/lib/ai/mcp-servers/mcp-client-manager';
import { getUser } from '@/app/chat/hooks/get-user';
import { isUserAdmin, requireAdmin } from '@/lib/auth/admin';
import { inputErrorResponse, readJsonBody } from '@/lib/api/input';
import { mcpServerMutationSchema, serverNameSchema } from '@/lib/api/schemas';

export const revalidate = 0;

interface ServerMeta {
  name: string;
  label: string;
  category: 'research' | 'code' | 'database' | 'automation' | 'custom';
  description: string;
  transport: 'http' | 'stdio';
  enabled: boolean;
  connected: boolean;
  toolCount: number;
  url?: string;
  featured: boolean;
}

const SERVER_DIRECTORY: Record<string, Omit<ServerMeta, 'name' | 'transport' | 'enabled' | 'connected' | 'toolCount' | 'url'>> = {
  github: { label: 'GitHub Code & Repo Explorer', category: 'code', description: 'Repository and issue tools configured by an administrator.', featured: true },
  research: { label: 'Academic & Deep Research Search', category: 'research', description: 'Scholarly and web research tools configured by an administrator.', featured: true },
  database: { label: 'PostgreSQL & Database Introspector', category: 'database', description: 'Database analysis tools configured by an administrator.', featured: true },
  browser: { label: 'Headless Browser & Cloud Web Automation', category: 'automation', description: 'Browser automation tools configured by an administrator.', featured: true },
  computer: { label: 'Computer Use & Desktop OS Agent', category: 'automation', description: 'Desktop automation tools configured by an administrator.', featured: false },
  rag: { label: 'Knowledge Base Vector RAG', category: 'research', description: 'Search over indexed project documents.', featured: false },
  playwright: { label: 'Playwright Browser Automation', category: 'automation', description: 'Browser testing and page inspection tools.', featured: false },
  v0: { label: 'v0 Component Generator', category: 'code', description: 'UI generation tools configured by an administrator.', featured: false },
};

function adminErrorResponse(error: unknown): Response {
  const message = error instanceof Error ? error.message : '';
  const status = message === 'UNAUTHORIZED' ? 401 : message === 'FORBIDDEN' ? 403 : 500;
  return Response.json(
    { error: status === 401 ? 'Unauthorized' : status === 403 ? 'Forbidden' : 'Internal server error' },
    { status },
  );
}

export async function GET() {
  try {
    const user = await getUser();
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });

    const admin = await isUserAdmin(user);
    await mcpClientManager.init().catch(() => undefined);
    const configs = mcpClientManager.getAllConfigs();
    const servers: ServerMeta[] = [];

    for (const [name, config] of Object.entries(configs)) {
      const meta = SERVER_DIRECTORY[name] ?? {
        label: `${name.charAt(0).toUpperCase()}${name.slice(1)} MCP Server`,
        category: 'custom' as const,
        description: 'Custom Model Context Protocol endpoint configured by an administrator.',
        featured: false,
      };
      let tools: Record<string, unknown> = {};
      if (config.enabled) {
        tools = await mcpClientManager.getTools(name).catch(() => ({}));
      }
      servers.push({
        name,
        ...meta,
        transport: config.transport,
        enabled: config.enabled,
        connected: mcpClientManager.isInitialized(name) || Object.keys(tools).length > 0,
        toolCount: Object.keys(tools).length,
        url: admin && config.transport === 'http' ? config.url : undefined,
      });
    }

    return Response.json({
      success: true,
      editable: admin,
      servers,
      totalCount: servers.length,
      activeCount: servers.filter((server) => server.enabled).length,
    });
  } catch {
    return Response.json({ error: 'Failed to list MCP servers' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    await requireAdmin();
  } catch (error) {
    return adminErrorResponse(error);
  }

  let input;
  try {
    input = mcpServerMutationSchema.parse(await readJsonBody(request, 16 * 1024));
  } catch (error) {
    return inputErrorResponse(error);
  }

  const existing = mcpClientManager.getServerConfig(input.name);
  let config: MCPServerConfig;
  if ('transport' in input) {
    const endpoint = new URL(input.url);
    if (input.name === 'rag') {
      return Response.json({ error: 'Configure the built-in RAG endpoint on the server' }, { status: 400 });
    }
    if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password) {
      return Response.json({ error: 'Use an HTTP(S) endpoint without URL credentials' }, { status: 400 });
    }
    const isLoopback = ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(endpoint.hostname);
    if (process.env.NODE_ENV === 'production' && endpoint.protocol !== 'https:' && !isLoopback) {
      return Response.json({ error: 'Production MCP endpoints must use HTTPS (except localhost)' }, { status: 400 });
    }
    config = {
      name: input.name,
      enabled: input.enabled,
      transport: 'http',
      url: endpoint.toString(),
      timeoutMs: existing?.timeoutMs ?? 15_000,
      reconnect: true,
    };
  } else {
    if (!existing) return Response.json({ error: 'Unknown MCP server' }, { status: 404 });
    config = { ...existing, enabled: input.enabled };
  }

  mcpClientManager.addServerConfig(config);
  return Response.json({
    success: true,
    config: {
      name: config.name,
      enabled: config.enabled,
      transport: config.transport,
      url: config.transport === 'http' ? config.url : undefined,
    },
  });
}

export async function DELETE(request: Request) {
  try {
    await requireAdmin();
  } catch (error) {
    return adminErrorResponse(error);
  }

  const parsed = serverNameSchema.safeParse(new URL(request.url).searchParams.get('name'));
  if (!parsed.success) return Response.json({ error: 'Valid server name is required' }, { status: 400 });
  if (!mcpClientManager.getServerConfig(parsed.data)) {
    return Response.json({ error: 'Unknown MCP server' }, { status: 404 });
  }
  mcpClientManager.removeServerConfig(parsed.data);
  return Response.json({ success: true });
}
