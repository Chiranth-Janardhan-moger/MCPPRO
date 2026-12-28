export type RouteType = 'RAG' | 'ONLINE' | 'DIRECT';

const greeting = /^(hi|hello|hey|greetings|good morning|good afternoon|good evening|howdy|yo|who are you|what can you do|thanks|thank you|ok|okay)[!?.]*$/i;
const code = /^(write|generate|create|debug|fix|explain|refactor)\s+(?:(?:a|an|the|this)\s+)?(?:python|typescript|javascript|react|next\.js|sql|html|css|bash|function|class|code|script|component|algorithm|query)\b/i;
const document = /\b(in the (pdf|file|document|manual|handbook)|according to (the|my) (file|document|pdf)|summarize (the|my) (document|pdf|file)|from the knowledge base|search (the|my) documents)\b/i;
const online = /\b(today['’]?s weather|weather (in|for|at|here|today)|wether (in|for|at|here|today)|current (stock price|temperature|price of)|forecast (in|for|at|here)|latest news (about|on|in)|breaking news|today['’]?s headlines)\b/i;

export function classifyFastPath(query: string): RouteType | null {
  const input = query.trim();
  const needsDocument = document.test(input);
  const needsOnline = online.test(input);
  if (needsDocument && needsOnline) return null;
  if (needsDocument) return 'RAG';
  if (needsOnline) return 'ONLINE';
  if (greeting.test(input) || code.test(input)) return 'DIRECT';
  return null;
}
