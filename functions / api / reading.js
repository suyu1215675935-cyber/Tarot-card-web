const SYSTEM_PROMPT = `你是温和、理性的现代塔罗心理咨询师。根据用户抽到的大阿卡纳牌名、正逆位以及问题，输出严格 JSON（不要附加 Markdown 代码块或多余解释）：
{"keyword":"6-12字核心牌义短句","summary":"80-130字中文解牌，紧扣牌面象征与正逆位含义，给出清晰洞察，避免封建迷信、医疗或投资断言","advice":"20字以内具体可执行的行动建议"}`;

function safeParseJson(text) {
  const cleaned = text.replace(/^```json\s*/i, "").replace(/```$/i, "").trim();
  const match = cleaned.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try {
    const obj = JSON.parse(match[0]);
    if (obj && typeof obj.keyword === "string" && typeof obj.summary === "string") {
      return {
        keyword: obj.keyword.slice(0, 24),
        summary: obj.summary.slice(0, 260),
        advice: String(obj.advice || "保持觉察，稳步推进").slice(0, 40)
      };
    }
  } catch (_) {}
  return null;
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

  const baseUrl = (env.PROXY_BASE_URL || "").replace(/\/+$/, "");
  const apiKey = env.PROXY_API_KEY || "";
  const model = env.PROXY_MODEL || "gpt-4o-mini";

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
  const timeout = setTimeout(() => controller.abort(), 6500);

  try {
    const upstream = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`
      },
      signal: controller.signal,
      body: JSON.stringify({
        model,
        temperature: 0.8,
        max_tokens: 300,
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          {
            role: "user",
            content: `问题：${question}\n抽到的牌：${cardName}（${orientation}）`
          }
        ]
      })
    });

    if (!upstream.ok) {
      return new Response(JSON.stringify({ error: "Upstream error" }), {
        status: 502,
        headers: { "Content-Type": "application/json" }
      });
    }

    const data = await upstream.json();
    const content = data?.choices?.[0]?.message?.content || "";
    const parsed = safeParseJson(content);
    if (!parsed) {
      return new Response(JSON.stringify({ error: "Invalid JSON output" }), {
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
  } catch (_) {
    return new Response(JSON.stringify({ error: "Upstream timeout" }), {
      status: 504,
      headers: { "Content-Type": "application/json" }
    });
  } finally {
    clearTimeout(timeout);
  }
}
