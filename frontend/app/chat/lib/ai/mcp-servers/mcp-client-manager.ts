import { experimental_createMCPClient } from 'ai';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

export interface MCPServerConfig {
  name: string;
  command?: string;
  args?: string[];
  url?: string;
  transport: 'stdio' | 'http';
  enabled: boolean;
  env?: Record<string, string>;
  /** Milliseconds to wait for connect + tool listing before giving up. */
  timeoutMs?: number;
  /** Allow re-initialization after a failure instead of caching the error. */
  reconnect?: boolean;
}

export interface MCPClientManager {
  init(): Promise<void>;
  getClient(serverName?: string): Promise<any>;
  getTools(serverName?: string): Promise<Record<string, any>>;
  getAllTools(): Promise<Record<string, any>>;
  isInitialized(serverName?: string): boolean;
  getAvailableServers(): string[];
  addServerConfig(config: MCPServerConfig): void;
  removeServerConfig(serverName: string): void;
  getServerConfig(serverName: string): MCPServerConfig | undefined;
  getAllConfigs(): Record<string, MCPServerConfig>;
  /** Close every client connection and reset state. */
  shutdown(): Promise<void>;
}

interface ClientState {
  client: any;
  tools: Record<string, any>;
  initialized: boolean;
  initPromise: Promise<void> | null;
  retryAfter: number;
}

const DEFAULT_TIMEOUT_MS = 15_000;

const isBuildPhase =
  process.env.CI === 'true' ||
  process.env.NEXT_PHASE === 'phase-production-build';

/**
 * Default servers. Secrets are read from the environment only — servers whose
 * credentials are missing are disabled rather than misconfigured.
 * Override/extend the whole set with MCP_SERVERS_CONFIG (JSON array).
 */
function defaultServerConfigs(): Record<string, MCPServerConfig> {
  const isWindows = process.platform === 'win32';
  const backendBase = (process.env.BACKEND_URL || 'http://127.0.0.1:8000').replace(/\/$/, '');

  const configs: Record<string, MCPServerConfig> = {
    github: {
      name: 'github',
      command: isWindows ? 'cmd' : 'npx',
      args: isWindows
        ? ['/c', 'npx', '-y', '@modelcontextprotocol/server-github']
        : ['-y', '@modelcontextprotocol/server-github'],
      transport: 'stdio',
      enabled: Boolean(process.env.GITHUB_PERSONAL_ACCESS_TOKEN || process.env.GITHUB_TOKEN),
      env: {
        GITHUB_PERSONAL_ACCESS_TOKEN: process.env.GITHUB_PERSONAL_ACCESS_TOKEN || process.env.GITHUB_TOKEN || '',
      },
      timeoutMs: 5_000,
      reconnect: true,
    },
    research: {
      name: 'research',
      url: process.env.MCP_RESEARCH_URL || `${backendBase}/mcp/`,
      transport: 'http',
      enabled: Boolean(process.env.MCP_RESEARCH_URL),
      timeoutMs: 3_000,
      reconnect: true,
    },
    database: {
      name: 'database',
      command: isWindows ? 'cmd' : 'npx',
      args: isWindows
        ? ['/c', 'npx', '-y', '@modelcontextprotocol/server-postgres', process.env.DATABASE_URL || 'postgresql://postgres:postgres@127.0.0.1:54322/postgres']
        : ['-y', '@modelcontextprotocol/server-postgres', process.env.DATABASE_URL || 'postgresql://postgres:postgres@127.0.0.1:54322/postgres'],
      transport: 'stdio',
      enabled: Boolean(process.env.DATABASE_URL || process.env.POSTGRES_URL),
      timeoutMs: 5_000,
      reconnect: true,
    },
    browser: {
      name: 'browser',
      url: process.env.MCP_BROWSER_URL || 'http://127.0.0.1:8002/mcp',
      transport: 'http',
      enabled: Boolean(process.env.MCP_BROWSER_URL),
      timeoutMs: 5_000,
      reconnect: true,
    },
    computer: {
      name: 'computer',
      url: process.env.MCP_COMPUTER_URL || 'http://127.0.0.1:8002/mcp',
      transport: 'http',
      enabled: Boolean(!isBuildPhase && process.env.MCP_COMPUTER_URL && process.env.MCP_ENABLE_COMPUTER === 'true'),
      timeoutMs: 5_000,
      reconnect: true,
    },
    rag: {
      name: 'rag',
      url: process.env.MCP_RAG_URL || `${backendBase}/mcp/`,
      transport: 'http',
      enabled: true,
      timeoutMs: 3_000,
      reconnect: true,
    },
  };

  if (process.env.SMITHERY_API_KEY) {
    configs.playwright = {
      name: 'playwright',
      command: isWindows ? 'cmd' : 'npx',
      args: isWindows
        ? [
            '/c',
            'npx',
            '-y',
            '@smithery/cli@latest',
            'run',
            '@microsoft/playwright-mcp',
            '--key',
            process.env.SMITHERY_API_KEY,
          ]
        : [
            '-y',
            '@smithery/cli@latest',
            'run',
            '@microsoft/playwright-mcp',
            '--key',
            process.env.SMITHERY_API_KEY,
          ],
      transport: 'stdio',
      enabled: !isBuildPhase && process.env.MCP_ENABLE_PLAYWRIGHT !== 'false',
      timeoutMs: 5_000,
      reconnect: true,
    };
  }

  if (process.env.V0_BEARER_TOKEN) {
    configs.v0 = {
      name: 'v0',
      command: isWindows ? 'cmd' : 'npx',
      args: isWindows
        ? [
            '/c',
            'npx',
            '-y',
            'mcp-remote',
            'https://mcp.v0.dev',
            '--header',
            `Authorization: Bearer ${process.env.V0_BEARER_TOKEN}`,
          ]
        : [
            '-y',
            'mcp-remote',
            'https://mcp.v0.dev',
            '--header',
            `Authorization: Bearer ${process.env.V0_BEARER_TOKEN}`,
          ],
      transport: 'stdio',
      enabled: !isBuildPhase && process.env.MCP_ENABLE_V0 !== 'false',
      timeoutMs: 5_000,
      reconnect: true,
    };
  }

  return configs;
}

/** Optional full override via env: JSON array of MCPServerConfig. */
function loadEnvOverride(
  configs: Record<string, MCPServerConfig>
): Record<string, MCPServerConfig> {
  const raw = process.env.MCP_SERVERS_CONFIG;
  if (!raw) return configs;
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) throw new Error('expected a JSON array');
    for (const entry of parsed) {
      if (entry && typeof entry.name === 'string') {
        configs[entry.name] = { ...entry, timeoutMs: entry.timeoutMs ?? DEFAULT_TIMEOUT_MS };
      }
    }
  } catch (err) {
    console.warn('Ignoring invalid MCP_SERVERS_CONFIG:', err);
  }
  return configs;
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`${label} timed out after ${ms}ms`)),
      ms
    );
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

export function createMCPClientManager(): MCPClientManager {
  const clients: Map<string, ClientState> = new Map();
  let globalInitPromise: Promise<void> | null = null;
  const serverConfigs = loadEnvOverride(Object.assign(Object.create(null), defaultServerConfigs()));

  function getClientState(serverName: string): ClientState {
    if (!clients.has(serverName)) {
      clients.set(serverName, {
        client: null,
        tools: {},
        initialized: false,
        initPromise: null,
        retryAfter: 0,
      });
    }
    return clients.get(serverName)!;
  }

  async function initializeClient(serverName: string): Promise<void> {
    const config = serverConfigs[serverName];
    if (!config || !config.enabled) {
      throw new Error(`MCP server '${serverName}' is not configured or disabled`);
    }

    const state = getClientState(serverName);
    let closeConnection: (() => Promise<void>) | undefined;

    try {
      console.log(
        `[MCP] Initializing ${serverName} via ${config.transport} transport...`
      );

      let transport;

      if (config.transport === 'http') {
        if (!config.url) {
          throw new Error(`HTTP MCP server '${serverName}' requires a URL`);
        }
        const headers: Record<string, string> = {};
        const authToken = process.env.MCP_SERVER_AUTH_TOKEN || process.env.BACKEND_BEARER_TOKEN || process.env.BEARER_TOKEN;
        const backend = (process.env.BACKEND_URL || 'http://127.0.0.1:8000').replace(/\/$/, '');
        const normalizeEndpoint = (raw: string) => {
          const u = new URL(raw);
          return `${u.origin}${u.pathname.replace(/\/+$/, '')}${u.search}`;
        };
        const ragEndpoint = normalizeEndpoint(process.env.MCP_RAG_URL || `${backend}/mcp`);
        if (authToken && serverName === 'rag' && normalizeEndpoint(config.url) === ragEndpoint) {
          headers['Authorization'] = `Bearer ${authToken.trim()}`;
        }
        transport = new StreamableHTTPClientTransport(new URL(config.url), { requestInit: { headers } });
      } else {
        if (!config.command || !config.args) {
          throw new Error(`Stdio MCP server '${serverName}' requires command and args`);
        }
        const transportOptions: any = {
          command: config.command,
          args: config.args,
        };
        if (config.env) {
          transportOptions.env = config.env;
        }
        transport = new StdioClientTransport(transportOptions);
      }
      closeConnection = () => transport.close();

      const client = await withTimeout(
        experimental_createMCPClient({ transport }),
        config.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        `MCP connect (${serverName})`
      );
      closeConnection = () => client.close();

      const tools = await withTimeout(
        client.tools(),
        config.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        `MCP tool listing (${serverName})`
      );

      if (clients.get(serverName) !== state) {
        await closeConnection();
        return;
      }
      state.client = client;
      state.tools = tools;
      state.initialized = true;
      console.log(`[MCP] ${serverName} ready (${Object.keys(tools).length} tools)`);
    } catch (error) {
      await closeConnection?.().catch(() => undefined);
      console.error(`[MCP] Failed to initialize ${serverName}:`, error);
      state.client = null;
      state.tools = {};
      state.initialized = false;
      state.retryAfter = Date.now() + 10_000;
      // Never crash callers in build/CI; at runtime failures surface as
      // "server unavailable" through getAllTools() unless reconnect retries.
      if (isBuildPhase) {
        console.warn(`[MCP] Ignoring ${serverName} failure during build/CI`);
      } else if (!config.reconnect) {
        throw error;
      }
    }
  }

  async function ensureClient(serverName: string): Promise<any> {
    const config = serverConfigs[serverName];
    if (!config || !config.enabled) {
      throw new Error(`MCP server '${serverName}' is not configured or disabled`);
    }
    const state = getClientState(serverName);

    if (state.initialized && state.client) return state.client;
    if (state.retryAfter > Date.now()) throw new Error('MCP server is temporarily unavailable');

    if (state.initPromise) {
      await state.initPromise;
    } else {
      state.initPromise = initializeClient(serverName);
      try {
        await state.initPromise;
      } finally {
        state.initPromise = null;
      }
    }

    if (clients.get(serverName) !== state || !state.initialized || !state.client) {
      throw new Error(`MCP server '${serverName}' is unavailable`);
    }
    return state.client;
  }

  function invalidateServer(serverName: string): Promise<void> {
    const state = clients.get(serverName);
    clients.delete(serverName);
    return Promise.resolve().then(() => state?.client?.close()).catch(() => undefined);
  }

  return {
    async init(): Promise<void> {
      if (globalInitPromise) return globalInitPromise;

      const enabledServers = Object.keys(serverConfigs).filter(
        (name) => serverConfigs[name].enabled
      );
      if (enabledServers.length === 0) return;

      const allInitialized = enabledServers.every((name) => {
        const state = clients.get(name);
        return state && state.initialized && state.client;
      });
      if (allInitialized) return;

      globalInitPromise = Promise.allSettled(
        enabledServers.map((name) => ensureClient(name))
      ).then(() => {
        globalInitPromise = null;
      });

      await globalInitPromise;
    },

    async getClient(serverName: string = 'rag'): Promise<any> {
      return ensureClient(serverName);
    },

    async getTools(serverName: string = 'rag'): Promise<Record<string, any>> {
      await this.getClient(serverName);
      return getClientState(serverName).tools;
    },

    async getAllTools(): Promise<Record<string, any>> {
      const allTools: Record<string, any> = {};
      const enabledServers = Object.keys(serverConfigs).filter(
        (name) => serverConfigs[name].enabled
      );

      const toolResults = await Promise.allSettled(
        enabledServers.map(async (serverName) => {
          const config = serverConfigs[serverName];
          const tools = await this.getTools(serverName);
          return { serverName, tools, config };
        })
      );

      for (const res of toolResults) {
        if (res.status === 'fulfilled') {
          if (serverConfigs[res.value.serverName] !== res.value.config) continue;
          for (const [toolName, toolDef] of Object.entries(res.value.tools)) {
            allTools[`${res.value.serverName}_${toolName}`] = toolDef;
          }
        }
      }
      return allTools;
    },

    isInitialized(serverName: string = 'rag'): boolean {
      const state = clients.get(serverName);
      return state ? state.initialized && state.client !== null : false;
    },

    getAvailableServers(): string[] {
      return Object.keys(serverConfigs).filter((name) => serverConfigs[name].enabled);
    },

    addServerConfig(config: MCPServerConfig): void {
      serverConfigs[config.name] = config;
      void invalidateServer(config.name);
    },

    removeServerConfig(serverName: string): void {
      delete serverConfigs[serverName];
      void invalidateServer(serverName);
    },

    getServerConfig(serverName: string): MCPServerConfig | undefined {
      return serverConfigs[serverName];
    },

    getAllConfigs(): Record<string, MCPServerConfig> {
      return { ...serverConfigs };
    },

    async shutdown(): Promise<void> {
      await Promise.all([...clients.keys()].map(invalidateServer));
      globalInitPromise = null;
    },
  };
}

declare global {
  // eslint-disable-next-line no-var
  var _mcpClientManager_: MCPClientManager;
}

if (!globalThis._mcpClientManager_) {
  globalThis._mcpClientManager_ = createMCPClientManager();
}

export const initMCPClient = async (serverName?: string) => {
  if (serverName) {
    await globalThis._mcpClientManager_.getClient(serverName);
  } else {
    await globalThis._mcpClientManager_.init();
  }
};

export const mcpClientManager = globalThis._mcpClientManager_;
