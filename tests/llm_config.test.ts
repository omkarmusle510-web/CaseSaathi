import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_GROQ_BASE_URL,
  DEFAULT_GROQ_CHAT_MODEL,
  DEFAULT_NVIDIA_BASE_URL,
  DEFAULT_NVIDIA_CHAT_MODEL,
  resolveLlmConfig,
} from "../supabase/functions/_shared/llm-config.ts";

const env = (values: Record<string, string>) => (name: string) => values[name];

test("NVIDIA is the default answer-generation provider with nvidia/nemotron-3.5-bolt-e4b and NVIDIA_GLM_API_KEY", () => {
  const config = resolveLlmConfig(env({ NVIDIA_GLM_API_KEY: "synthetic-glm-key" }));
  assert.equal(config.provider, "nvidia");
  assert.equal(config.model, DEFAULT_NVIDIA_CHAT_MODEL);
  assert.equal(config.model, "nvidia/nemotron-3.5-bolt-e4b");
  assert.equal(config.baseUrl, DEFAULT_NVIDIA_BASE_URL);
  assert.equal(config.baseUrl, "https://integrate.api.nvidia.com/v1");
  assert.equal(config.key, "synthetic-glm-key");
  assert.equal(config.reasoningEffort, undefined);
});

test("NVIDIA key resolution prefers NVIDIA_GLM_API_KEY, supports NVIDIA_DEEPSEEK_API_KEY fallback, and rejects NVIDIA_API_KEY alone", () => {
  const preferred = resolveLlmConfig(env({
    NVIDIA_GLM_API_KEY: "synthetic-glm-key",
    NVIDIA_DEEPSEEK_API_KEY: "synthetic-deepseek-key",
  }));
  assert.equal(preferred.key, "synthetic-glm-key");

  const fallback = resolveLlmConfig(env({ NVIDIA_DEEPSEEK_API_KEY: "synthetic-deepseek-key" }));
  assert.equal(fallback.key, "synthetic-deepseek-key");

  assert.throws(() => resolveLlmConfig(env({})), /NVIDIA answer-generation provider/);
  assert.throws(
    () => resolveLlmConfig(env({ NVIDIA_API_KEY: "synthetic-embed-key" })),
    /NVIDIA answer-generation provider/,
  );
});

test("ZENOM_NVIDIA_CHAT_MODEL overrides the default NVIDIA chat model", () => {
  const config = resolveLlmConfig(env({
    NVIDIA_GLM_API_KEY: "synthetic-glm-key",
    ZENOM_NVIDIA_CHAT_MODEL: "z-ai/glm-5.3-flash",
  }));
  assert.equal(config.provider, "nvidia");
  assert.equal(config.model, "z-ai/glm-5.3-flash");
});

test("Groq remains available as an explicitly configured answer-generation provider", () => {
  const defaultGroq = resolveLlmConfig(env({
    ZENOM_LLM_PROVIDER: "groq",
    GROQ_API_KEY: "synthetic-groq-key",
  }));
  assert.equal(defaultGroq.provider, "groq");
  assert.equal(defaultGroq.model, DEFAULT_GROQ_CHAT_MODEL);
  assert.equal(defaultGroq.baseUrl, DEFAULT_GROQ_BASE_URL);
  assert.equal(defaultGroq.reasoningEffort, "medium");

  const customGroq = resolveLlmConfig(env({
    ZENOM_LLM_PROVIDER: "groq",
    ZENOM_GROQ_CHAT_MODEL: "custom-model",
    ZENOM_GROQ_BASE_URL: "https://groq.example/v1/",
    ZENOM_GROQ_REASONING_EFFORT: "high",
    GROQ_API_KEY: "synthetic-groq-key",
  }));
  assert.equal(customGroq.model, "custom-model");
  assert.equal(customGroq.baseUrl, "https://groq.example/v1");
  assert.equal(customGroq.reasoningEffort, "high");
});

test("provider configuration fails clearly when Groq key is missing or reasoning is invalid", () => {
  assert.throws(() => resolveLlmConfig(env({ ZENOM_LLM_PROVIDER: "groq" })), /Groq answer-generation provider/);
  assert.throws(
    () => resolveLlmConfig(env({ ZENOM_LLM_PROVIDER: "groq", GROQ_API_KEY: "synthetic", ZENOM_GROQ_REASONING_EFFORT: "extreme" })),
    /low, medium, or high/,
  );
});
