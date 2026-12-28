import { streamText, createDataStreamResponse, formatDataStreamPart } from "ai";
import { z } from "zod";
import { getUser } from '@/app/chat/hooks/get-user';
import { runWithRequestContext } from '@/lib/request-context';
import { getModelInfo, isProviderConfigured, resolveModel } from '@/lib/ai/models';
import { getLanguageModel } from '@/app/chat/lib/ai/providers/providers';
import { getGeneralAgentPrompt } from '@/app/chat/lib/ai/prompts/general-agent';
import { getMCPTools } from '@/voltagent/tools/mcpTools';
import {
  tavilySearchTool,
  generateChartTool,
  generateImageTool,
  searchUploadedDocumentsTool,
  stagehandRunTool,
  playwrightCloudBrowserTool,
} from '@/voltagent/tools/customTools';
import { getSystemSettings } from '@/lib/services/admin-settings';
import { classifyQueryContext, RouterDecision } from '@/lib/ai/context-router';
import supabaseAdmin from '@/lib/supabase/admin';import { inputErrorResponse, readJsonBody } from '@/lib/api/input';import { chatRequestSchema } from '@/lib/api/schemas';

export const maxDuration = 60;const STREAM_FAILURE = 'The model could not complete the reply. Try again.';

export async function POST(req: Request) {
  const requestStartTime = Date.now();
  try {
    const user = await getUser(req);

    if (!user) {
      return new Response(JSON.stringify({ error: 'Unauthorized' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    let body;    try {      body = chatRequestSchema.parse(await readJsonBody(req));    } catch (error) {      return inputErrorResponse(error);    }
    const rawMessages = Array.isArray(body?.messages) ? body.messages : null;
    if (!rawMessages || rawMessages.length === 0) {
      return new Response(JSON.stringify({ error: 'messages array is required' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // Sanitize conversation history: resolve any dangling tool invocations across both toolInvocations and message parts
    const messages = rawMessages.map((m: any) => {
      const sanitized = { ...m };

      const sanitizeToolInv = (inv: any) => {
        if (!inv || typeof inv !== 'object') return inv;
        if (inv.state !== 'result' || !('result' in inv) || inv.result === undefined) {
          return {
            ...inv,
            state: 'result',
            result: inv.result ?? { note: 'Tool execution resolved' },
          };
        }
        return inv;
      };

      if (Array.isArray(sanitized.toolInvocations)) {
        sanitized.toolInvocations = sanitized.toolInvocations.map(sanitizeToolInv);
      }

      if (Array.isArray(sanitized.parts)) {
        sanitized.parts = sanitized.parts.map((part: any) => {
          if (part && part.type === 'tool-invocation' && part.toolInvocation) {
            return {
              ...part,
              toolInvocation: sanitizeToolInv(part.toolInvocation),
            };
          }
          return part;
        });
      }

      return sanitized;
    });

    const settings = await getSystemSettings();
    let selectedModel: string =
      typeof body?.selectedModel === 'string' && body.selectedModel.trim()
        ? body.selectedModel.trim()
        : settings.default_model || 'meta-llama/llama-3.3-70b-instruct';

    const customApiKeys: Record<string, string> =
      typeof body?.customApiKeys === 'object' && body.customApiKeys !== null
        ? body.customApiKeys
        : {};

    let modelInfo = getModelInfo(selectedModel) || resolveModel(selectedModel);
    let provider = modelInfo?.provider;

    const hasGoogleKey = Boolean(
      customApiKeys.google?.trim() ||
      settings.api_keys.google?.trim() ||
      settings.api_keys.gemini?.trim() ||
      isProviderConfigured('google')
    );
    const hasOpenRouterKey = Boolean(
      customApiKeys.openrouter?.trim() ||
      settings.api_keys.openrouter?.trim() ||
      isProviderConfigured('openrouter')
    );

    // If Google model selected but no Google key exists while OpenRouter IS configured, fallback to OpenRouter
    if (provider === 'google' && !hasGoogleKey && hasOpenRouterKey) {
      selectedModel = 'meta-llama/llama-3.3-70b-instruct';
      modelInfo = getModelInfo(selectedModel) || resolveModel(selectedModel);
      provider = modelInfo?.provider;
    }

    // Check if provider has a key in customKeys, system settings, or env
    const hasKey =
      !provider ||
      Boolean(customApiKeys[provider]?.trim()) ||
      Boolean(settings.api_keys[provider]?.trim()) ||
      (provider === 'google' && hasGoogleKey) ||
      (provider === 'openrouter' && hasOpenRouterKey) ||
      isProviderConfigured(provider);

    if (modelInfo && !hasKey) {
      return new Response(
        JSON.stringify({
          error: `Provider '${modelInfo.provider}' is not configured. Please add your API key in Settings or contact the Administrator.`,
        }),
        { status: 400, headers: { 'Content-Type': 'application/json' } }
      );
    }

    // Latest user message (safely extract text whether string or multipart array)
    const lastUserMessage = [...messages].reverse().find((m) => m.role === 'user');
    let userQuery = '';
    if (typeof lastUserMessage?.content === 'string') {
      userQuery = lastUserMessage.content.trim();
    } else if (Array.isArray(lastUserMessage?.content)) {
      userQuery = (lastUserMessage.content as any[])
        .map((p) => (typeof p === 'string' ? p : p?.text || ''))
        .join(' ')
        .trim();
    }

    const reqContext = {
      userId: user.id,
      userEmail: user.email,
      selectedModel,
      customApiKeys,
      systemApiKeys: settings.api_keys as Record<string, string>,
    };

    return createDataStreamResponse({
      async execute(dataStream) {
        return runWithRequestContext(reqContext, async () => {
          let routerDecision: RouterDecision | null = null;
          let finalGeneratedText = '';

          try {
            // Detect local weather intent early so we skip the router LLM call (0ms)
            const isLocalWeatherQuery =
              /\b(weather|wether|temperature|temp|forecast)\b/i.test(userQuery) &&
              /\b(here|my location|current location|my area|my city|where i am|around me)\b/i.test(userQuery);

            // 1. Run Context-Aware Routing and MCP tool discovery in parallel
            const routerPromise = isLocalWeatherQuery
              ? Promise.resolve<RouterDecision>({
                  route: 'ONLINE',
                  confidence: 0.99,
                  reasoning: 'Local weather request; asking user for location permission.',
                  refinedQuery: userQuery,
                  latencyMs: 0,
                  modelUsed: 'local-weather-fast-path',
                  providerUsed: 'fast-path',
                })
              : settings.routing.enabled && userQuery
                ? classifyQueryContext(
                    userQuery,
                    messages.slice(-3),
                    customApiKeys[settings.routing.provider]
                  ).catch((routerErr) => {
                    console.warn('[chat/route] Router evaluation warning:', routerErr);
                    return null;
                  })
                : Promise.resolve(null);

            const mcpToolsPromise = getMCPTools().catch((err) => {
              console.warn('[chat/route] MCP tools lookup skipped:', err);
              return {} as Record<string, any>;
            });

            const [resolvedDecision, mcpTools] = await Promise.all([
              routerPromise,
              mcpToolsPromise,
            ]);
            routerDecision = resolvedDecision;

            if (routerDecision) {
              dataStream.writeMessageAnnotation({
                type: 'router_decision',
                route: routerDecision.route,
                confidence: routerDecision.confidence,
                reasoning: routerDecision.reasoning,
                refinedQuery: routerDecision.refinedQuery,
                latencyMs: routerDecision.latencyMs,
                model: routerDecision.modelUsed,
              });
            }

            const model = getLanguageModel(
              selectedModel,
              customApiKeys,
              settings.api_keys as Record<string, string>
            );

              const tools: Record<string, any> = {
                searchUploadedDocuments: {
                  description: searchUploadedDocumentsTool.description,
                  parameters: (searchUploadedDocumentsTool as any).parameters,
                  execute: searchUploadedDocumentsTool.execute,
                },
                tavilySearch: {
                  description: tavilySearchTool.description,
                  parameters: (tavilySearchTool as any).parameters,
                  execute: tavilySearchTool.execute,
                },
                generateChart: {
                  description: generateChartTool.description,
                  parameters: (generateChartTool as any).parameters,
                  execute: generateChartTool.execute,
                },
                generateImage: {
                  description: generateImageTool.description,
                  parameters: (generateImageTool as any).parameters,
                  execute: generateImageTool.execute,
                },
                stagehandRun: {
                  description: stagehandRunTool.description,
                  parameters: (stagehandRunTool as any).parameters,
                  execute: stagehandRunTool.execute,
                },
                playwrightCloudBrowser: {
                  description: playwrightCloudBrowserTool.description,
                  parameters: (playwrightCloudBrowserTool as any).parameters,
                  execute: playwrightCloudBrowserTool.execute,
                },
                requestLocalWeather: {
                  description: "Ask the user for permission to access their browser location (or enter a city) to fetch real-time current weather and compare it with the past 7 days. Use this whenever the user asks about weather here, at my location, or local weather without specifying a city.",
                  parameters: z.object({
                    reason: z.string().optional().describe("Short explanation shown in the location permission prompt."),
                  }),
                },
                ...mcpTools,
              };

              // Inject context router instructions based on classification (guard against empty refined queries)
              let systemPrompt = getGeneralAgentPrompt();
              if (isLocalWeatherQuery) {
                systemPrompt += `\n\n[LOCAL WEATHER GUIDANCE: The user is asking for weather at their current location without specifying a city. Do NOT call tavilySearch. Call requestLocalWeather so the UI asks the user for location permission and returns real current + past 7-day weather data. Once the tool returns data, present a clear comparison of today against the last 7 days.]`;
              } else if (routerDecision) {
                const targetQuery = (routerDecision.refinedQuery || userQuery || '').replace(/[\r\n"']/g, ' ').trim();
                if (routerDecision.route === 'RAG' && targetQuery) {
                  systemPrompt += `\n\n[CONTEXT ROUTER GUIDANCE: The query intent was classified as RAG (${Math.round(routerDecision.confidence * 100)}% confidence). You MUST call searchUploadedDocuments with query "${targetQuery}" to retrieve the relevant document context before answering.]`;
                } else if (routerDecision.route === 'ONLINE' && targetQuery) {
                  systemPrompt += `\n\n[CONTEXT ROUTER GUIDANCE: The query intent was classified as ONLINE web search (${Math.round(routerDecision.confidence * 100)}% confidence). You MUST call tavilySearch with query "${targetQuery}" to fetch current internet data before answering.]`;
                }
              }

              const result = streamText({
                model,
                system: systemPrompt,
                messages,
                tools,
                maxSteps: 10,                abortSignal: req.signal,                onError: ({ error }) => {
                  const err = error as { name?: string; statusCode?: number; message?: string } | undefined;
                  console.warn('[chat/route] Provider stream failed:', {
                    model: selectedModel,
                    provider: provider || 'unknown',
                    name: err?.name,
                    statusCode: err?.statusCode,
                    message: String(err?.message ?? error ?? 'unknown').slice(0, 300),
                  });
                },
                onFinish: async (event) => {
                  finalGeneratedText = event.text;
                  const processingTime = (Date.now() - requestStartTime) / 1000;

                  // Log request to database for Analytics Dashboard
                  try {
                    const supabase = supabaseAdmin();
                    await supabase.from('mcppro_requests').insert({
                      document_url: routerDecision?.route || 'general-chat',
                      questions: [userQuery || 'Chat query'],
                      answers: [finalGeneratedText.slice(0, 500) || 'Assistant response'],
                      processing_time: processingTime,
                      document_metadata: {
                        model: selectedModel,
                        provider: provider || 'unknown',
                        route: routerDecision?.route || 'DIRECT',
                        routerConfidence: routerDecision?.confidence ?? 1.0,
                        routerReasoning: routerDecision?.reasoning || '',
                        toolCallsCount: event.toolCalls?.length || 0,
                      },
                      raw_response: {
                        finishReason: event.finishReason,
                        usage: event.usage,
                      },
                      success: true,
                      questions_count: 1,
                      chunks_processed: 0,
                      vector_store: routerDecision?.route === 'RAG' ? 'mcppro-documents' : 'none',
                      user_id: user.id,
                      user_email: user.email,
                      model: selectedModel,
                      route: routerDecision?.route || 'DIRECT',
                      router_confidence: routerDecision?.confidence ?? 1.0,
                      router_reasoning: routerDecision?.reasoning || 'Default direct evaluation',
                      tokens_used: (event.usage?.promptTokens || 0) + (event.usage?.completionTokens || 0),
                    });
                  } catch (logErr) {
                    console.warn('[chat/route] Analytics logging warning:', logErr);
                  }
                },
              });

              result.mergeIntoDataStream(dataStream);
            } catch (error) {
              const startErr = error as { name?: string; statusCode?: number; message?: string } | undefined;
              console.warn('[chat/route] Could not start chat stream:', {
                model: selectedModel,
                provider: provider || 'unknown',
                name: startErr?.name,
                statusCode: startErr?.statusCode,
                message: String(startErr?.message ?? error ?? 'unknown').slice(0, 300),
              });
              const processingTime = (Date.now() - requestStartTime) / 1000;

              // Log failure
              try {
                const supabase = supabaseAdmin();
                await supabase.from('mcppro_requests').insert({
                  document_url: 'error',
                  questions: [userQuery || 'Error query'],
                  answers: [],
                  processing_time: processingTime,
                  document_metadata: { model: selectedModel },
                  raw_response: {},
                  success: false,
                  error_message: STREAM_FAILURE,
                  user_id: user.id,
                  user_email: user.email,
                  model: selectedModel,
                  route: 'DIRECT',
                });
              } catch {}

              dataStream.writeMessageAnnotation({
                type: "error",
                value: {
                  error: STREAM_FAILURE,
                },
              });

              const errStr = error instanceof Error ? error.message : String(error);
              const hint = /api[ -]?key|unauthorized|401|auth/i.test(errStr)
                ? "\n\nPlease check your API keys in Settings or Admin Console -> API Keys & Providers."
                : /rate[ -]?limit|429|quota|credits|402/i.test(errStr)
                ? "\n\nThe provider rate limit or credit quota was reached. Try another model or retry shortly."
                : /timeout|aborted/i.test(errStr)
                ? "\n\nThe request timed out. Try a faster model like Gemini 2.5 Flash."
                : "";
              dataStream.write(
                formatDataStreamPart('error', STREAM_FAILURE + hint)
              );
            }
          });
        },
        onError: (error) => {
          const msg = error instanceof Error ? error.message : String(error ?? '');
          if (/rate[ -]?limit|429|quota|credits|402/i.test(msg)) {
            return `${STREAM_FAILURE} The provider rate limit or credit quota was reached.`;
          }
          if (/api[ -]?key|unauthorized|401/i.test(msg)) {
            return `${STREAM_FAILURE} Check the API key for the selected model.`;
          }
          if (/timeout|aborted/i.test(msg)) {
            return `${STREAM_FAILURE} The request timed out.`;
          }
          return STREAM_FAILURE;
        },
      });
  } catch (error) {
    console.error("[chat/route] API route error:", error);
    return new Response(JSON.stringify({ error: "Internal server error" }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  }
}
