'use server';

import { z } from 'zod4';
import { createSupabaseServer } from '@/lib/supabase/server';

const messageSchema = z.object({
  id: z.uuid(),
  role: z.enum(['user', 'assistant']),
  content: z.string().max(64_000),
  toolInvocations: z.array(z.unknown()).max(100).optional(),
}).refine(({ role, content, toolInvocations }) =>
  role === 'user' ? content.trim().length > 0 && content.length <= 32_000 :
    content.length > 0 || !!toolInvocations?.length,
);

export async function saveChatMessage(message: unknown, conversationId: string): Promise<boolean> {
  const parsed = messageSchema.safeParse(message);
  if (!parsed.success || !z.uuid().safeParse(conversationId).success) return false;

  const { id, content, role, toolInvocations } = parsed.data;
  try {
    const supabase = await createSupabaseServer();
    // RLS verifies the conversation owner. The client keeps a stable ID so an
    // ambiguous response can be retried without inserting a second copy.
    const { error } = await supabase.from('messages').upsert({
      id,
      conversation_id: conversationId,
      content,
      role,
      tool_invocations: role === 'assistant' ? toolInvocations : undefined,
    }, { onConflict: 'id', ignoreDuplicates: true });
    return !error;
  } catch {
    return false;
  }
}
