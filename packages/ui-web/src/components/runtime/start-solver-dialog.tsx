import { useEffect, useState } from "react"
import { PlayIcon } from "lucide-react"
import { challenges, prompts, runtime } from "../../lib/api"
import type { AgentPromptView } from "./types"
import { useFetch } from "../../hooks/use-fetch"
import { useMemo } from "react"
import { Button } from "../ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog"
import { Label } from "../ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select"
import { Textarea } from "../ui/textarea"

export interface StartSolverDialogProps {
    open: boolean
    onOpenChange: (open: boolean) => void
    /** challenge 模式绑定题目启动 solver；runtime 模式附带 task 启动独立 solver */
    mode: "challenge" | "runtime"
    challengeId?: string
    /** 启动成功后回调，通常用于跳转到 solver 详情 */
    onStarted?: (solverId: string) => void
}

export function StartSolverDialog(props: StartSolverDialogProps) {
    const { open, onOpenChange, mode, challengeId, onStarted } = props
    const { data: promptList, loading: promptsLoading } = useFetch(prompts.listAgents)
    const agentPrompts = useMemo(() => (promptList ?? []) as unknown as AgentPromptView[], [promptList])

    const [selectedPrompt, setSelectedPrompt] = useState("")
    const [task, setTask] = useState("")
    const [starting, setStarting] = useState(false)
    const [error, setError] = useState("")

    // 打开时重置表单
    useEffect(() => {
        if (!open) return
        setSelectedPrompt("")
        setTask("")
        setError("")
    }, [open])

    const isChallenge = mode === "challenge"
    const canStart = isChallenge
        ? Boolean(selectedPrompt && challengeId)
        : Boolean(selectedPrompt && task.trim())

    async function handleStart() {
        if (!canStart) return
        setStarting(true)
        setError("")
        try {
            const solver = isChallenge
                ? await challenges.startSolver(challengeId!, selectedPrompt)
                : await runtime.start(selectedPrompt, task.trim())
            onOpenChange(false)
            onStarted?.(solver.id)
        } catch (e) {
            setError(e instanceof Error ? e.message : String(e))
        } finally {
            setStarting(false)
        }
    }

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="max-w-2xl">
                <DialogHeader>
                    <DialogTitle>启动 Solver</DialogTitle>
                    <DialogDescription>
                        {isChallenge
                            ? "选择一个 agent prompt 启动该题目的 solver，启动后自动进入详情。"
                            : "创建新实例后会自动进入该 Solver 详情。"}
                    </DialogDescription>
                </DialogHeader>
                <div className="space-y-4">
                    <div className="space-y-2">
                        <Label htmlFor="start-solver-prompt">Prompt</Label>
                        <Select value={selectedPrompt} onValueChange={(value) => setSelectedPrompt(value ?? "")}>
                            <SelectTrigger id="start-solver-prompt">
                                <SelectValue placeholder="选择 Prompt">{selectedPrompt || "选择 Prompt"}</SelectValue>
                            </SelectTrigger>
                            <SelectContent>
                                {agentPrompts.map((prompt) => (
                                    <SelectItem key={prompt.name} value={prompt.name}>
                                        {prompt.name}
                                    </SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                        {promptsLoading && <div className="text-xs text-muted-foreground">Loading prompts...</div>}
                    </div>

                    {!isChallenge && (
                        <div className="space-y-2">
                            <Label htmlFor="start-solver-task">Task</Label>
                            <Textarea
                                id="start-solver-task"
                                rows={6}
                                placeholder="输入 Solver 启动后立即执行的任务"
                                value={task}
                                onChange={(event) => setTask(event.target.value)}
                            />
                        </div>
                    )}

                    {error ? <div className="rounded-xl border border-red-500/30 bg-red-500/5 px-3 py-2 text-sm text-red-500">{error}</div> : null}
                </div>
                <DialogFooter>
                    <Button variant="outline" onClick={() => onOpenChange(false)}>
                        取消
                    </Button>
                    <Button onClick={() => void handleStart()} disabled={!canStart || starting}>
                        <PlayIcon className="size-4" />
                        {starting ? "启动中..." : "启动"}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    )
}
