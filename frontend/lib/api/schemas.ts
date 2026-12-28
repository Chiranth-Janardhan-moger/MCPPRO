import { z } from 'zod4';

export const serverNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9][a-z0-9_-]*$/i, 'Use letters, numbers, hyphens, or underscores');

export const signupSchema = z.object({
  email: z.string().trim().email().max(254),
  password: z.string().min(8).max(128),
  next: z.string().max(1024).optional(),
}).strict();

const chatMessageSchema = z.object({
  role: z.enum(['system', 'user', 'assistant', 'tool']),
  content: z.union([z.string().max(32_000), z.array(z.unknown()).max(64)]),
}).passthrough();

export const chatRequestSchema = z.object({
  messages: z.array(chatMessageSchema).min(1).max(100),
  selectedModel: z.string().trim().min(1).max(200).optional(),
  customApiKeys: z.record(z.string().min(1).max(64), z.string().max(512))
    .refine((keys) => Object.keys(keys).length <= 16, 'Too many API keys')
    .optional()
    .default({}),
}).passthrough();

export const agentRunSchema = z.object({
  url: z.union([z.string().trim().url().max(2_048), z.literal('')]).optional().default(''),
  query: z.string().trim().max(8_000).optional().default(''),
  questions: z.array(z.string().trim().min(1).max(8_000)).min(1).max(25),
  selectedModel: z.string().trim().min(1).max(200).optional(),
}).strict();

export const mcpServerMutationSchema = z.union([
  z.object({ name: serverNameSchema, enabled: z.boolean() }).strict(),
  z.object({
    name: serverNameSchema,
    enabled: z.boolean().optional().default(true),
    transport: z.literal('http'),
    url: z.string().trim().url().max(2_048),
  }).strict(),
]);

export const mcpServerTestSchema = z.object({ serverName: serverNameSchema }).strict();

const adminKeySchema = z.string().trim().max(512);
export const adminSettingsUpdateSchema = z.strictObject({
  api_keys: z.record(z.string().regex(/^[a-z0-9_]{1,64}$/), adminKeySchema)
    .refine((keys) => Object.keys(keys).length <= 32).optional(),
  default_model: z.string().trim().min(1).max(200).optional(),
  routing: z.strictObject({
    enabled: z.boolean(),
    provider: z.enum(['google', 'groq', 'openai', 'openrouter']),
    model: z.string().trim().min(1).max(200),
    api_key: adminKeySchema,
    system_knowledge_description: z.string().max(8_000),
  }).partial().optional(),
  features: z.strictObject({ allow_user_uploads: z.boolean().optional() }).optional(),
  admin_emails: z.array(z.string().trim().max(254).email()).max(100).optional(),
});

