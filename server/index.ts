import { GoogleGenAI } from '@google/genai';
import knowledge from './agent.md';

export default {
  async fetch(req: Request, env: Env) {
    const url = new URL(req.url);
    if (url.pathname === '/api/agent' && req.method === 'POST') {
      const { prompt } = await req.json<{ prompt: string }>();
      const ai = new GoogleGenAI({ apiKey: env.GEMINI_API_KEY });
      const r = await ai.models.generateContent({ model: 'gemini-3.5-flash-lite', contents: prompt , config: {systemInstruction: knowledge}});
      return Response.json({ text: r.text });
    }
    return env.ASSETS.fetch(req); // site estático
  },
};