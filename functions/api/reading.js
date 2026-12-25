const SYSTEM_PROMPT = `你是温和、理性的现代塔罗心理咨询师。根据用户抽到的大阿卡纳牌名、正逆位以及问题，输出严格 JSON（不要附加 Markdown 代码块或多余解释）：
{"keyword":"6-12字核心牌义短句","summary":"80-130字中文解牌，紧扣牌面象征与正逆位含义，给出清晰洞察，避免封建迷信、医疗或投资断言","advice":"20字以内具体可执行的行动建议"}`;

function extractTextFromUpstream(data) {
  const msg = data?.choices?.[0]?.message;
  if (typeof msg?.content === "string" && msg.content.trim()) {
    return msg.content;
  }
  if (Array.isArray(msg?.content)) {
    const joined = msg.content
      .map((part) => (typeof part === "string" ? part : part?.text || ""))
      .join("\n")
      .trim();
    if (joined) return joined;
  }
  if (typeof data?.output_text === "string" && data.output_text.trim()) {
    return data.output_text;
  }
  if (typeof msg?.reasoning_content === "string" && msg.reasoning_content.trim()) {
    return msg.reasoning_content;
  }
  return "";
}

function safeParseJson(text) {
  if (!text || typeof text !== "string") return null;
  const cleaned = text
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/```(?:json)?\s*/gi, "")
    .replace(/```/g, "")
    .trim();

  if (!cleaned) return null;

  const candidates = [cleaned];
  const match = cleaned.match(/\{[\s\S]*\}/);
  if (match) candidates.push(match[0]);

  for (const raw of candidates) {
    try {
      const obj = JSON.parse(raw);
      const keyword = obj.keyword || obj.keywords || obj.title || obj.核心牌义;
      const summary = obj.summary || obj.interpretation || obj.reading || obj.解析;
      const advice = obj.advice || obj.suggestion || obj.action || obj.建议 || "保持觉察，稳步推进。";
      if (typeof keyword === "string" && typeof summary === "string") {
        return {
          keyword: keyword.trim().slice(0, 24),
          summary: summary.trim().slice(0, 260),
          advice: String(advice).trim().slice(0, 40),
        };
      }
    } catch (_) {}
  }

  const lines = cleaned
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);

  if (lines.length >= 1) {
    return {
      keyword: "牌面启示",
      summary: cleaned.slice(0, 220),
      advice: "先看清核心诉求，再做决定。",
    };
  }
  return null;
}

function buildChatCompletionsUrl(baseUrl) {
  const normalized = (baseUrl || "").replace(/\/+$/, "");
  if (/\/v1$/i.test(normalized)) {
    return `${normalized}/chat/completions`;
  }
  return `${normalized}/v1/chat/completions`;
}

export async function onRequestPost(context) {
  const { request, env } = context;

  const allowedOrigin = env.ALLOWED_ORIGIN;
  const origin = request.headers.get("Origin") || "";
  if (allowedOrigin && origin && origin !== allowedOrigin) {
    return new Response(JSON.stringify({ error: "Forbidden origin" }), {
      status: 403,
      headers: { "Content-Type": "application/json" }
    });
  }

  const baseUrl = (env.PROXY_BASE_URL || "").trim();
  const apiKey = (env.PROXY_API_KEY || "").trim();
  const model = (env.PROXY_MODEL || "gemini-3.8-flash").trim();

  if (!baseUrl || !apiKey) {
    return new Response(JSON.stringify({ error: "Missing proxy config" }), {
      status: 500,
      headers: { "Content-Type": "application/json" }
    });
  }

  let body = {};
  try {
    body = await request.json();
  } catch (_) {}

  const question = String(body.question || "近期整体运势与状态提示").slice(0, 50);
  const cardName = String(body.cardName || "愚者").slice(0, 20);
  const orientation = body.orientation === "逆位" ? "逆位" : "正位";

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);

  try {
    const endpoint = buildChatCompletionsUrl(baseUrl);
    const upstream = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`
      },
      signal: controller.signal,
      body: JSON.stringify({
        model,
        temperature: 0.8,
        max_tokens: 450,
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          {
            role: "user",
            content: `问题：${question}\n抽到的牌：${cardName}（${orientation}）`
          }
        ]
      })
    });

    const rawText = await upstream.text();
    if (!upstream.ok) {
      return new Response(JSON.stringify({
        error: "Upstream error",
        status: upstream.status,
        detail: rawText.slice(0, 200)
      }), {
        status: 502,
        headers: { "Content-Type": "application/json" }
      });
    }

    let data = {};
    try {
      data = JSON.parse(rawText);
    } catch (_) {
      const fallback = safeParseJson(rawText);
      if (fallback) {
        return new Response(JSON.stringify(fallback), {
          status: 200,
          headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }
        });
      }
      return new Response(JSON.stringify({ error: "Invalid upstream JSON" }), {
        status: 502,
        headers: { "Content-Type": "application/json" }
      });
    }

    const content = extractTextFromUpstream(data);
    const parsed = safeParseJson(content);
    if (!parsed) {
      return new Response(JSON.stringify({
        error: "Empty model content",
        keys: Object.keys(data || {})
      }), {
        status: 502,
        headers: { "Content-Type": "application/json" }
      });
    }

    return new Response(JSON.stringify(parsed), {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "no-store"
      }
    });
  } catch (err) {
    const isAbort = err?.name === "AbortError";
    return new Response(JSON.stringify({
      error: isAbort ? "Upstream timeout" : "Proxy fetch failed",
      detail: String(err?.message || err).slice(0, 160)
    }), {
      status: 504,
      headers: { "Content-Type": "application/json" }
    });
  } finally {
    clearTimeout(timeout);
  }
}
