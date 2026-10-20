import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_GROQ_BASE_URL,
  DEFAULT_GROQ_CHAT_MODEL,
  resolveLlmConfig,
} from "../supabase/functions/_shared/llm-config.ts";

const env = (values: Record<string, string>) => (name: string) => values[name];

test("Groq is the default answer-generation provider with the requested model and base URL", () => {
  const config = resolveLlmConfig(env({ GROQ_API_KEY: "synthetic-groq-key" }));
  assert.equal(config.provider, "groq");
  assert.equal(config.model, DEFAULT_GROQ_CHAT_MODEL);
  assert.equal(config.baseUrl, DEFAULT_GROQ_BASE_URL);
  assert.equal(config.reasoningEffort, "medium");
});

test("Groq answer generation remains configurable without changing the embedding contract", () => {
  const config = resolveLlmConfig(env({
    ZENOM_LLM_PROVIDER: "groq",
    ZENOM_GROQ_CHAT_MODEL: "custom-model",
    ZENOM_GROQ_BASE_URL: "https://groq.example/v1/",
    ZENOM_GROQ_REASONING_EFFORT: "high",
    GROQ_API_KEY: "synthetic-groq-key",
  }));
  assert.equal(config.model, "custom-model");
  assert.equal(config.baseUrl, "https://groq.example/v1");
  assert.equal(config.reasoningEffort, "high");
});

test("NVIDIA remains available only as an explicit answer-generation override", () => {
  const config = resolveLlmConfig(env({ ZENOM_LLM_PROVIDER: "nvidia", NVIDIA_API_KEY: "synthetic-nvidia-key" }));
  assert.equal(config.provider, "nvidia");
  assert.equal(config.model, "deepseek-ai/deepseek-v4-flash");
  assert.equal(config.reasoningEffort, undefined);
});

test("provider configuration fails clearly when the selected key is missing or reasoning is invalid", () => {
  assert.throws(() => resolveLlmConfig(env({})), /Groq answer-generation provider/);
  assert.throws(() => resolveLlmConfig(env({ GROQ_API_KEY: "synthetic", ZENOM_GROQ_REASONING_EFFORT: "extreme" })), /low, medium, or high/);
});
