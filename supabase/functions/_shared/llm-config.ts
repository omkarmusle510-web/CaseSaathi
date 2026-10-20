export const DEFAULT_NVIDIA_CHAT_MODEL = "deepseek-ai/deepseek-v4-flash";
export const DEFAULT_GROQ_CHAT_MODEL = "openai/gpt-oss-120b";
export const DEFAULT_NVIDIA_BASE_URL = "https://integrate.api.nvidia.com/v1";
export const DEFAULT_GROQ_BASE_URL = "https://api.groq.com/openai/v1";

export type LlmConfig = {
  provider: "nvidia" | "groq";
  model: string;
  key: string;
  baseUrl: string;
  reasoningEffort?: "low" | "medium" | "high";
};

type Environment = (name: string) => string | undefined;

function requiredSecret(getEnv: Environment, name: string, description: string): string {
  const value = getEnv(name)?.trim();
  if (!value) throw new Error(`${description} is not configured.`);
  return value;
}

export function resolveLlmConfig(getEnv: Environment): LlmConfig {
  const provider = (getEnv("ZENOM_LLM_PROVIDER") || "groq").trim().toLowerCase();
  if (provider === "nvidia") {
    return {
      provider,
      model: getEnv("ZENOM_NVIDIA_CHAT_MODEL")?.trim() || DEFAULT_NVIDIA_CHAT_MODEL,
      key: requiredSecret(getEnv, "NVIDIA_API_KEY", "NVIDIA answer-generation provider"),
      baseUrl: (getEnv("ZENOM_NVIDIA_CHAT_BASE_URL") || DEFAULT_NVIDIA_BASE_URL).replace(/\/$/, ""),
    };
  }
  if (provider === "groq") {
    const reasoning = (getEnv("ZENOM_GROQ_REASONING_EFFORT") || "medium").trim().toLowerCase();
    if (!(["low", "medium", "high"] as string[]).includes(reasoning)) {
      throw new Error("ZENOM_GROQ_REASONING_EFFORT must be low, medium, or high.");
    }
    return {
      provider,
      model: getEnv("ZENOM_GROQ_CHAT_MODEL")?.trim() || DEFAULT_GROQ_CHAT_MODEL,
      key: requiredSecret(getEnv, "GROQ_API_KEY", "Groq answer-generation provider"),
      baseUrl: (getEnv("ZENOM_GROQ_BASE_URL") || DEFAULT_GROQ_BASE_URL).replace(/\/$/, ""),
      reasoningEffort: reasoning as "low" | "medium" | "high",
    };
  }
  throw new Error(`Unsupported answer-generation provider '${provider}'.`);
}
