import { test, expect, describe } from "bun:test"
import { parseEnvConfig } from "./quick-import"

describe("parseEnvConfig", () => {
    test("Anthropic env-style {env:{...}} → anthropic-messages + primary model first", () => {
        const raw = JSON.stringify({
            env: {
                ANTHROPIC_BASE_URL: "https://proxy.example.com",
                ANTHROPIC_AUTH_TOKEN: "sk-secret",
                ANTHROPIC_MODEL: "glm-5.2",
                ANTHROPIC_DEFAULT_HAIKU_MODEL: "glm-4-flash",
                ANTHROPIC_DEFAULT_SONNET_MODEL: "glm-5-long",
            },
        })
        const parsed = parseEnvConfig(raw)
        expect(parsed.protocol).toBe("anthropic-messages")
        expect(parsed.baseUrl).toBe("https://proxy.example.com")
        expect(parsed.apiKey).toBe("sk-secret")
        expect(parsed.name).toBe("proxy.example.com")
        expect(parsed.models).toEqual(["glm-5.2", "glm-4-flash", "glm-5-long"])
    })

    test("flat ANTHROPIC_* keys are accepted", () => {
        const parsed = parseEnvConfig(
            JSON.stringify({
                ANTHROPIC_BASE_URL: "https://api.anthropic.com",
                ANTHROPIC_API_KEY: "sk-ant",
                ANTHROPIC_MODEL: "claude-sonnet-4",
            }),
        )
        expect(parsed.protocol).toBe("anthropic-messages")
        expect(parsed.models).toEqual(["claude-sonnet-4"])
        expect(parsed.name).toBe("api.anthropic.com")
    })

    test("no ANTHROPIC_* key → openai-completions", () => {
        const parsed = parseEnvConfig(
            JSON.stringify({
                OPENAI_BASE_URL: "https://api.deepseek.com",
                OPENAI_API_KEY: "sk-ds",
                model: "deepseek-chat",
            }),
        )
        expect(parsed.protocol).toBe("openai-completions")
        expect(parsed.models).toEqual(["deepseek-chat"])
        expect(parsed.name).toBe("api.deepseek.com")
    })

    test("dedups repeated model ids preserving first-seen order", () => {
        const parsed = parseEnvConfig(
            JSON.stringify({
                ANTHROPIC_BASE_URL: "https://x.example.com",
                ANTHROPIC_AUTH_TOKEN: "sk",
                ANTHROPIC_MODEL: "glm-5.2",
                model: "glm-5.2",
                ANTHROPIC_DEFAULT_HAIKU_MODEL: "glm-4-flash",
            }),
        )
        expect(parsed.models).toEqual(["glm-5.2", "glm-4-flash"])
    })

    test("throws on empty input", () => {
        expect(() => parseEnvConfig("   ")).toThrow(/配置为空/)
    })

    test("throws on invalid JSON", () => {
        expect(() => parseEnvConfig("{not json")).toThrow(/JSON 解析失败/)
    })

    test("throws when baseUrl missing", () => {
        expect(() => parseEnvConfig(JSON.stringify({ ANTHROPIC_AUTH_TOKEN: "sk" }))).toThrow(/baseUrl/)
    })

    test("throws when apiKey missing", () => {
        expect(() => parseEnvConfig(JSON.stringify({ ANTHROPIC_BASE_URL: "https://x.example.com" }))).toThrow(/apiKey/)
    })
})
