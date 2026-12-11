export const EMBEDDING_DIMENSIONS = 2048;
export const DEFAULT_EMBEDDING_PROVIDER = "nvidia";
export const DEFAULT_EMBEDDING_MODEL = "nvidia/nemotron-3.5-embed-1b";
export const DEFAULT_NVIDIA_EMBEDDING_BASE_URL = "https://integrate.api.nvidia.com/v1";
export const DEFAULT_GEMINI_EMBEDDING_BASE_URL = "https://generativelanguage.googleapis.com/v1beta";

export type EmbeddingConfig = {
  provider: "nvidia" | "gemini";
  model: string;
  dimensions: number;
  key: string;
  baseUrl: string;
};

type Environment = (name: string) => string | undefined;

function requiredSecret(getEnv: Environment, name: string, description: string): string {
  const value = getEnv(name)?.trim();
  if (!value) throw new Error(`${description} is not configured.`);
  return value;
}

export function resolveEmbeddingConfig(getEnv: Environment): EmbeddingConfig {
  const provider = (getEnv("ZENOM_EMBEDDING_PROVIDER") || DEFAULT_EMBEDDING_PROVIDER).trim().toLowerCase();
  const model = (getEnv("ZENOM_EMBEDDING_MODEL") || DEFAULT_EMBEDDING_MODEL).trim();
  const dimensions = Number(getEnv("ZENOM_EMBEDDING_DIMENSIONS") || EMBEDDING_DIMENSIONS);
  if (!model) throw new Error("Embedding model is not configured.");
  if (!Number.isInteger(dimensions) || dimensions !== EMBEDDING_DIMENSIONS) {
    throw new Error(`The active embedding dimension must be ${EMBEDDING_DIMENSIONS}.`);
  }
  if (provider === "nvidia") {
    return {
      provider,
      model,
      dimensions,
      key: requiredSecret(getEnv, "NVIDIA_API_KEY", "NVIDIA embedding provider"),
      baseUrl: (getEnv("ZENOM_NVIDIA_EMBEDDING_BASE_URL") || DEFAULT_NVIDIA_EMBEDDING_BASE_URL).replace(/\/$/, ""),
    };
  }
  if (provider === "gemini") {
    return {
      provider,
      model,
      dimensions,
      key: requiredSecret(getEnv, "GEMINI_API_KEY", "Gemini embedding provider"),
      baseUrl: (getEnv("ZENOM_GEMINI_EMBEDDING_BASE_URL") || DEFAULT_GEMINI_EMBEDDING_BASE_URL).replace(/\/$/, ""),
    };
  }
  throw new Error(`Unsupported embedding provider '${provider}'.`);
}

export function validateEmbeddingVector(value: unknown, dimensions = EMBEDDING_DIMENSIONS): number[] {
  if (!Array.isArray(value) || value.length !== dimensions || value.some((item) => typeof item !== "number" || !Number.isFinite(item))) {
    throw new Error(`Embedding provider returned a vector that is not finite vector(${dimensions}).`);
  }
  return value as number[];
}

export function buildNvidiaQueryEmbeddingRequest(input: string, model: string): Record<string, unknown> {
  return {
    input: [input],
    model,
    input_type: "query",
    encoding_format: "float",
    truncate: "NONE",
  };
}

export function parseNvidiaEmbeddingResponse(
  payload: Record<string, unknown>,
  config: Pick<EmbeddingConfig, "provider" | "model" | "dimensions">,
): { vector: number[]; model: string; provider: string; dimensions: number } {
  const data = payload.data;
  if (!Array.isArray(data) || data.length !== 1 || !data[0] || typeof data[0] !== "object") {
    throw new Error("NVIDIA embedding response did not contain one result.");
  }
  const item = data[0] as { index?: unknown; embedding?: unknown };
  if (item.index !== undefined && item.index !== 0) {
    throw new Error("NVIDIA embedding response index did not match the query.");
  }
  return {
    vector: validateEmbeddingVector(item.embedding, config.dimensions),
    model: config.model,
    provider: config.provider,
    dimensions: config.dimensions,
  };
}
