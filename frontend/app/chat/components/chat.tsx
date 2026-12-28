"use client";

import { useChat } from '@ai-sdk/react';
import { useQuery } from '@tanstack/react-query';
import type { Message } from 'ai';
import { useRef, useState } from 'react';
import { getUserApiKeys } from '@/components/global/api-keys-dialog';
import { Button } from '@/components/ui/button';
import { MODEL_CATALOG } from '@/lib/ai/models';
import { saveChatMessage } from '../actions';
import { ChatHeader } from './chat-header';
import { Messages } from './messages';
import { MultimodalInput } from './multimodal-input';

interface ApiModelsResponse {
  defaultModel: string | null;
  models: { id: string; label: string; provider?: string; freeTier?: boolean;
    inputPricePerMTok?: number; outputPricePerMTok?: number }[];
}

const fallbackModels = MODEL_CATALOG.map((model) => ({ ...model, value: model.id }));
const localDemo = process.env.NEXT_PUBLIC_MCPPRO_LOCAL_DEMO === '1';
const demoModel = { value: 'gpt-4o-mini', label: 'Local demo (scripted)' };

export function Chat({ id, initialMessages = [] }: { id: string; initialMessages?: Message[] }) {
  const { data: modelsData } = useQuery<ApiModelsResponse>({
    queryKey: ['models'],
    queryFn: async () => {
      const res = await fetch('/api/models');
      if (!res.ok) throw new Error('Failed to load models');
      return res.json();
    },
    staleTime: 5 * 60 * 1000,
    retry: 1,
    enabled: !localDemo,
  });
  const uiModels = localDemo ? [demoModel] : modelsData?.models.length
    ? modelsData.models.map((model) => ({ ...model, value: model.id }))
    : fallbackModels;
  const [selectedModel, setSelectedModel] = useState('');
  const activeModel = localDemo ? demoModel.value : selectedModel || modelsData?.defaultModel || uiModels[0]?.value || 'gemini-2.5-flash';

  const [working, setWorking] = useState(false);
  const [failed, setFailed] = useState<'send' | 'reply' | 'save' | null>(null);
  const unsavedReply = useRef<Message | null>(null);
  const pendingDraft = useRef<Message | null>(null);
  const savingReply = useRef<Promise<void> | null>(null);
  const lock = useRef(false);

  async function persist(message: Message) {
    try {
      return await saveChatMessage(message, id);
    } catch {
      return false;
    }
  }

  async function persistReply(message: Message) {
    if (await persist(message)) {
      unsavedReply.current = null;
    } else {
      unsavedReply.current = message;
      setFailed('save');
    }
  }

  const { messages, input, setInput, handleInputChange, status, append, reload, addToolResult } = useChat({
    id,
    initialMessages,
    api: '/api/chat',
    maxSteps: 5,
    onFinish: (message, { finishReason }) => {
      const awaitingClientTool = message.toolInvocations?.some(
        (t) => t.toolName === 'requestLocalWeather' && t.state !== 'result'
      );
      if (awaitingClientTool) return;
      if (message.role !== 'assistant' || finishReason === 'error' ||
          (!message.content.trim() && !message.toolInvocations?.length)) {
        setFailed('reply');
        return;
      }
      savingReply.current = persistReply({ ...message, id: crypto.randomUUID() });
    },
    onError: () => setFailed('reply'),
    experimental_prepareRequestBody: ({ messages }) => ({
      messages: messages.slice(-100),
      selectedModel: activeModel,
      customApiKeys: localDemo ? {} : getUserApiKeys(),
    }),
  });

  async function run(task: () => Promise<unknown>) {
    if (lock.current) return;
    lock.current = true;
    savingReply.current = null;
    setFailed(null);
    setWorking(true);
    try {
      await task();
      await savingReply.current;
    } finally {
      lock.current = false;
      setWorking(false);
    }
  }

  function sendPrompt(prompt: string) {
    const content = prompt.trim();
    if (!content || unsavedReply.current) return;
    void run(async () => {
      const draft = pendingDraft.current;
      const message = draft?.content === content ? draft : {
        id: crypto.randomUUID(), role: 'user' as const, content,
      };
      pendingDraft.current = message;
      if (!await persist(message)) {
        setInput(content);
        setFailed('send');
        return;
      }
      pendingDraft.current = null;
      setInput('');
      await append(message);
    });
  }

  const streaming = status === 'submitted' || status === 'streaming';
  return (
    <div className="relative flex-1 flex flex-col h-full bg-gradient-to-br from-blue-50/60 via-white to-sky-50/50 dark:from-zinc-950 dark:via-zinc-900 dark:to-blue-950/20">
      <ChatHeader chatId={id} messages={messages} />
      <div className="flex-1 overflow-auto">
        <Messages isLoading={streaming} messages={messages} addToolResult={addToolResult} />
      </div>
      <div className="sticky bottom-0 bg-gradient-to-t from-white via-white/90 to-transparent dark:from-zinc-950 dark:via-zinc-950/90 pt-4">
        <div className="mx-auto max-w-3xl px-4 pb-4">
          {localDemo && <p className="mb-2 text-xs text-muted-foreground">Local demo: replies are scripted. Live models and API keys are only available in the normal app.</p>}
          {failed && (
            <div role="alert" className="mb-2 flex flex-wrap items-center gap-2 text-sm text-destructive">
              {failed === 'send' ? 'Your message could not be saved. Your draft is still here.' :
                failed === 'reply' ? 'The reply did not finish. Your message was saved.' :
                  'The reply is visible but could not be saved. Retry before leaving this chat.'}
              {failed === 'reply' && <Button type="button" size="sm" variant="outline" onClick={() => void run(reload)}>Retry reply</Button>}
              {failed === 'save' && <Button type="button" size="sm" variant="outline" onClick={() => {
                const reply = unsavedReply.current;
                if (reply) void run(() => persistReply(reply));
              }}>Retry save</Button>}
            </div>
          )}
          <MultimodalInput
            value={input}
            onChange={handleInputChange}
            handleSubmit={(event) => { event.preventDefault(); sendPrompt(input); }}
            isLoading={working || streaming}
            blocked={failed === 'save'}
            showSuggestions={!messages.length && failed !== 'send'}
            sendPrompt={sendPrompt}
            models={uiModels}
            modelState={{ selectedModel: activeModel, setSelectedModel }}
          />
        </div>
      </div>
    </div>
  );
}
