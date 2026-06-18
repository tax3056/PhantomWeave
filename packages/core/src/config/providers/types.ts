import type { ProviderConfig } from "@mariozechner/pi-coding-agent"
import type { Model, Api } from "@mariozechner/pi-ai"

/** 自定义 provider 注册项 */
export interface CustomProvider {
    name: string
    config: ProviderConfig
}

/** models.json 中单个模型定义——从 SDK Model<Api> 派生，id 必填其余可选 */
export type ModelDefinition = Pick<Model<Api>, "id"> & Partial<Omit<Model<Api>, "id" | "provider" | "api" | "baseUrl">>

export type ModelConfigEntry = {
    id: string
    hash?: string
    provider: string
    providerId?: string
    modelId: string
    thinkingLevel?: string
} & Partial<Omit<Model<Api>, "id" | "provider" | "api" | "baseUrl">>

export interface ProviderPrefEntry {
    id: string
    hash?: string
    name: string
    api?: string
    baseUrl?: string
    apiKey?: string
    /** 自定义 HTTP 请求头，随每次 API 调用发送（如 X-Org-Id、自定义鉴权等） */
    headers?: Record<string, string>
    /** 自定义请求兼容配置（如 extra_body、自定义字段等），透传给 SDK */
    compat?: Record<string, unknown>
}

export interface BuiltInProvider {
    provider: string
    apis: string[]
    baseUrls: string[]
    modelCount: number
}

export interface ConfiguredModel {
    provider: string
    providerId?: string
    runtimeProvider?: string
    id: string
    name?: string
    api?: string
    baseUrl?: string
    [key: string]: unknown
}
