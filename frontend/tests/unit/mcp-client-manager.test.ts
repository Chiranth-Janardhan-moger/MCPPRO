import { afterEach, describe, expect, it, vi } from 'vitest';

const createClient = vi.hoisted(() => vi.fn());
const transportCtor = vi.hoisted(() => vi.fn());
vi.mock('ai', () => ({ experimental_createMCPClient: createClient }));
vi.mock('@modelcontextprotocol/sdk/client/streamableHttp.js', () => ({
  StreamableHTTPClientTransport: class {
    constructor(url: URL, opts?: unknown) {
      transportCtor(url, opts);
    }
  },
}));

import { createMCPClientManager } from '@/app/chat/lib/ai/mcp-servers/mcp-client-manager';

afterEach(() => {
  vi.unstubAllEnvs();
  createClient.mockReset();
  transportCtor.mockReset();
});

describe('MCP tool discovery', () => {
  it('attaches bearer auth to the built-in rag endpoint with or without trailing slash', async () => {
    vi.stubEnv('BACKEND_URL', 'http://127.0.0.1:8000');
    vi.stubEnv('MCP_RAG_URL', 'http://127.0.0.1:8000/mcp');
    vi.stubEnv('BACKEND_BEARER_TOKEN', 'secret-token');
    vi.stubEnv('MCP_SERVERS_CONFIG', JSON.stringify([
      { name: 'rag', enabled: true, transport: 'http', url: 'http://127.0.0.1:8000/mcp/' },
    ]));
    createClient.mockResolvedValue({
      tools: vi.fn().mockResolvedValue({ retrieve_context: {} }),
      close: vi.fn().mockResolvedValue(undefined),
    });

    const manager = createMCPClientManager();
    await expect(manager.getTools('rag')).resolves.toEqual({ retrieve_context: {} });
    expect(transportCtor).toHaveBeenCalledWith(
      new URL('http://127.0.0.1:8000/mcp/'),
      { requestInit: { headers: { Authorization: 'Bearer secret-token' } } },
    );
    await manager.shutdown();
  });

  it('shares discovery and discards old tools when an endpoint is disabled', async () => {
    vi.stubEnv('MCP_SERVERS_CONFIG', JSON.stringify([
      { name: 'rag', enabled: false, transport: 'http' },
    ]));
    const manager = createMCPClientManager();
    for (const server of manager.getAvailableServers()) manager.removeServerConfig(server);

    const config = { name: 'fixture', transport: 'http' as const, url: 'https://example.com/mcp', enabled: true };
    const tools = vi.fn().mockResolvedValue({ lookup: {} });
    const close = vi.fn().mockResolvedValue(undefined);
    createClient.mockResolvedValue({ tools, close });
    manager.addServerConfig(config);

    const results = await Promise.all([manager.getAllTools(), manager.getAllTools()]);
    expect(results).toEqual([{ fixture_lookup: {} }, { fixture_lookup: {} }]);
    expect(createClient).toHaveBeenCalledTimes(1);
    expect(tools).toHaveBeenCalledTimes(1);

    manager.addServerConfig({ ...config, enabled: false });
    await expect(manager.getAllTools()).resolves.toEqual({});
    expect(close).toHaveBeenCalledTimes(1);
    await manager.shutdown();
  });
});
