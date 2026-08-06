import { useEffect, useState } from "react"
import { runtime } from "../lib/api"
import type { SolverInstance } from "../lib/api"

export interface RuntimeStatusState {
    docker: boolean
    solvers: number
    initializing?: boolean
    initError?: string | null
    solverList: SolverInstance[]
}

const POLL_INTERVAL_MS = 5000
const SSE_STALE_MS = POLL_INTERVAL_MS * 2

// 模块级单例：所有页面共享一条 SSE 连接，避免顶栏 + 每个页面各开一条。
let statusState: RuntimeStatusState = { docker: false, solvers: 0, solverList: [] }
let eventSource: EventSource | null = null
let lastEventTime = 0
let pollTimer: ReturnType<typeof setInterval> | null = null
const listeners = new Set<() => void>()

function notify() {
    for (const listener of listeners) listener()
}

async function refreshSolverList() {
    try {
        const list = await runtime.list()
        statusState = { ...statusState, solverList: list }
        notify()
    } catch {
        // 忽略瞬时错误，下个轮询会重试
    }
}

async function refreshStatus() {
    try {
        const next = await runtime.status()
        statusState = {
            ...statusState,
            docker: next.docker,
            solvers: next.solvers,
            initializing: next.initializing,
            initError: next.initError,
        }
        notify()
    } catch {
        // 忽略
    }
}

function ensureConnected() {
    if (eventSource) return

    void refreshStatus()
    void refreshSolverList()
    lastEventTime = Date.now()

    const source = new EventSource("/api/runtime/stream")
    eventSource = source

    source.addEventListener("status", (event) => {
        lastEventTime = Date.now()
        const payload = JSON.parse((event as MessageEvent).data) as { docker: boolean; solvers: number }
        statusState = {
            ...statusState,
            docker: payload.docker,
            solvers: payload.solvers,
            initializing: false,
            initError: null,
        }
        notify()
    })
    source.addEventListener("solvers", (event) => {
        lastEventTime = Date.now()
        const payload = JSON.parse((event as MessageEvent).data) as SolverInstance[]
        statusState = { ...statusState, solverList: payload }
        notify()
    })

    // polling 兜底：SSE 断开或延迟时，每 5s 主动拉取
    pollTimer = setInterval(() => {
        if (Date.now() - lastEventTime < SSE_STALE_MS) return
        void refreshStatus()
        void refreshSolverList()
    }, POLL_INTERVAL_MS)
}

/**
 * 订阅全局 runtime 状态（Docker 连接、活跃 Solver 列表）。
 * 基于 SSE 实时推送 + 5s polling 兜底，模块级单例连接，多个组件共用。
 */
export function useRuntimeStatus(): RuntimeStatusState {
    const [snapshot, setSnapshot] = useState<RuntimeStatusState>(statusState)

    useEffect(() => {
        ensureConnected()
        const listener = () => setSnapshot(statusState)
        listeners.add(listener)
        // 订阅时立即同步一次，避免首次渲染用旧快照
        setSnapshot(statusState)
        return () => {
            listeners.delete(listener)
        }
    }, [])

    return snapshot
}
