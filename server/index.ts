import { GoogleGenAI } from '@google/genai';
import knowledge from './agent.md';

interface Env {
  ASSETS: Fetcher;
  /** Secret: local em .dev.vars; em produção `wrangler secret put GEMINI_API_KEY` (ou no painel). */
  GEMINI_API_KEY?: string;
}

const MODEL = 'gemini-3.5-flash-lite';
const MAX_PROMPT = 4000; // o front manda pergunta (≤500) + histórico curto

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { 'cache-control': 'no-store' } });

async function agent(req: Request, env: Env): Promise<Response> {
  if (!env.GEMINI_API_KEY) {
    console.error('agent: GEMINI_API_KEY não configurada neste ambiente');
    return json({ error: 'missing_api_key' }, 500);
  }

  let prompt: unknown;
  try {
    ({ prompt } = await req.json<{ prompt?: unknown }>());
  } catch {
    return json({ error: 'bad_json' }, 400);
  }
  if (typeof prompt !== 'string' || !prompt.trim()) return json({ error: 'empty_prompt' }, 400);

  try {
    const ai = new GoogleGenAI({ apiKey: env.GEMINI_API_KEY });
    const r = await ai.models.generateContent({
      model: MODEL,
      contents: prompt.slice(0, MAX_PROMPT),
      config: { systemInstruction: knowledge },
    });
    const text = r.text?.trim();
    if (!text) {
      console.error('agent: resposta vazia', JSON.stringify(r.promptFeedback ?? r.candidates?.[0]?.finishReason));
      return json({ error: 'empty_response' }, 502);
    }
    return json({ text });
  } catch (err) {
    // aparece em `wrangler tail` / Workers Logs
    console.error('agent: falha ao chamar o Gemini', err instanceof Error ? err.message : err);
    return json({ error: 'llm_failed' }, 502);
  }
}

export default {
  async fetch(req: Request, env: Env) {
    const url = new URL(req.url);
    if (url.pathname === '/api/agent') {
      if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
      return agent(req, env);
    }
    return env.ASSETS.fetch(req); // site estático
  },
};
