import { describe, expect, it } from 'vitest';
import { agentRunSchema, chatRequestSchema, mcpServerMutationSchema, signupSchema } from '@/lib/api/schemas';

describe('API input schemas', () => {
  it('enforces safe signup bounds', () => {
    expect(signupSchema.safeParse({ email: 'user@example.com', password: 'long-enough' }).success).toBe(true);
    expect(signupSchema.safeParse({ email: 'bad', password: '12345678' }).success).toBe(false);
    expect(signupSchema.safeParse({ email: 'user@example.com', password: 'short' }).success).toBe(false);
  });

  it('allows only HTTP custom MCP configuration', () => {
    expect(mcpServerMutationSchema.safeParse({ name: 'rag', enabled: false }).success).toBe(true);
    expect(mcpServerMutationSchema.safeParse({ name: 'research', transport: 'http', url: 'https://mcp.example.com/mcp' }).success).toBe(true);
    expect(mcpServerMutationSchema.safeParse({ name: 'shell', enabled: true, transport: 'stdio', command: 'cmd', args: ['/c', 'whoami'] }).success).toBe(false);
  });

  it('bounds chat and agent resource use', () => {
    expect(chatRequestSchema.safeParse({ messages: [] }).success).toBe(false);
    expect(chatRequestSchema.safeParse({ messages: [{ role: 'user', content: 'x'.repeat(32_001) }] }).success).toBe(false);
    expect(agentRunSchema.safeParse({ questions: Array.from({ length: 26 }, () => 'q') }).success).toBe(false);
  });
});

