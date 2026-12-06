export type CompatibleProvider = {
  endpoint: string;
  model: string;
  key_env: string | null;
};

function endpointUrl(input?: string) {
  let url: URL;
  try {
    if (!input || input.length > 512 || /[\s\\?#]/.test(input)) throw new Error();
    url = new URL(input);
  } catch {
    throw new Error("exact_chat_completions_url_required");
  }
  const loopback = /^http:\/\/(?:127\.0\.0\.1|\[::1\])(?::\d+)?\//.test(input);
  if ((!loopback && url.protocol !== "https:") || url.username || url.password ||
      !url.pathname.endsWith("/chat/completions") || url.origin === "null")
    throw new Error("https_chat_completions_or_literal_loopback_required");
  return { url, loopback };
}

export function compatibleProvider(endpoint?: string, model?: string, name?: string): CompatibleProvider {
  const { url, loopback } = endpointUrl(endpoint);
  if (!model || !/^[A-Za-z0-9][A-Za-z0-9._/+:@-]{0,127}$/.test(model))
    throw new Error("valid_provider_model_required");
  if (name === undefined ? !loopback : !/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(name))
    throw new Error("provider_key_environment_variable_name_required");
  return { endpoint: url.href, model, key_env: name ?? null };
}

async function readCompletion(response: Response) {
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error();
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > 32_768) throw new Error();
      chunks.push(part.value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  const data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
  const choice = data?.choices?.[0];
  if (!Array.isArray(data?.choices) || data.choices.length !== 1 || choice?.finish_reason !== "stop" ||
      choice.message?.role !== "assistant" || choice.message.tool_calls || choice.message.function_call ||
      choice.message.refusal || typeof choice.message.content !== "string") throw new Error();
  return choice.message.content as string;
}

export async function compatibleTurn(provider: CompatibleProvider, system: string, input: string, reserve: () => Promise<void>) {
  const key = provider.key_env ? process.env[provider.key_env] : undefined;
  if (provider.key_env && (!key || !/^[!-~]{1,2048}$/.test(key)))
    throw new Error("provider_key_unavailable");
  if (key && input.includes(key)) throw new Error("credential_present_in_selected_context");
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (key) headers.Authorization = "Bearer " + key;
  await reserve();
  try {
    const response = await fetch(provider.endpoint, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(45_000), headers,
      body: JSON.stringify({ model: provider.model, max_tokens: 1000, stream: false, messages: [
        { role: "system", content: system }, { role: "user", content: input },
      ] }),
    });
    const answer = await readCompletion(response);
    if (key && answer.includes(key)) throw new Error();
    return answer;
  } catch {
    // A dispatched request may already have consumed provider usage.
    throw new Error("provider_review_unavailable_attempt_consumed");
  }
}
