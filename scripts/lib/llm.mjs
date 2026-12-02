// 统一的大模型调用：纠错、拆解、汇总都走这里。
// 后端优先级：DEEPSEEK_API_KEY → LLM_BASE_URL+LLM_API_KEY → ARK_API_KEY
// 都没配就返回 null，调用方自己降级（不许假装调过模型）。

export function pickProvider({ provider = null, model = null } = {}) {
  const cfg = {
    deepseek: () => process.env.DEEPSEEK_API_KEY && {
      name: 'deepseek', url: 'https://api.deepseek.com/chat/completions',
      key: process.env.DEEPSEEK_API_KEY, model: model || 'deepseek-chat',
    },
    openai: () => process.env.LLM_API_KEY && process.env.LLM_BASE_URL && {
      name: 'openai', url: process.env.LLM_BASE_URL.replace(/\/$/, '') + '/chat/completions',
      key: process.env.LLM_API_KEY, model: model || process.env.LLM_MODEL || 'gpt-4o-mini',
    },
    ark: () => process.env.ARK_API_KEY && {
      name: 'ark', url: 'https://ark.cn-beijing.volces.com/api/v3/chat/completions',
      key: process.env.ARK_API_KEY, model: model || process.env.ARK_MODEL || 'doubao-seed-2-1-lite-260915',
    },
  };
  if (provider) return cfg[provider]?.() || null;
  for (const k of ['deepseek', 'openai', 'ark']) {
    const p = cfg[k]();
    if (p) return p;
  }
  return null;
}

export async function chat(messages, { json = false, maxTokens = 4000, temperature = 0.3, timeoutMs = 180000, provider = null, model = null } = {}) {
  const p = pickProvider({ provider, model });
  if (!p) throw new Error('NO_LLM_BACKEND');
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await fetch(p.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${p.key}` },
      body: JSON.stringify({
        model: p.model,
        messages,
        temperature,
        max_tokens: maxTokens,
        ...(json ? { response_format: { type: 'json_object' } } : {}),
      }),
      signal: ac.signal,
    });
    if (!r.ok) throw new Error(`LLM_HTTP_${r.status}: ${(await r.text()).slice(0, 300)}`);
    const j = await r.json();
    const text = j?.choices?.[0]?.message?.content || '';
    return { text, provider: p.name, model: p.model };
  } finally {
    clearTimeout(timer);
  }
}

export function parseJSONLoose(text) {
  const t = String(text || '').trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  try { return JSON.parse(t); } catch {}
  const a = t.indexOf('{'); const b = t.lastIndexOf('}');
  if (a >= 0 && b > a) { try { return JSON.parse(t.slice(a, b + 1)); } catch {} }
  return null;
}
