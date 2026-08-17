import { Command } from "commander"
import { basename, resolve } from "node:path"

const GENERATED_PACKAGE_JSON = {
    name: "tch-agent-runtime",
    version: "0.0.1",
    private: true,
    type: "module",
}

const DEFAULT_WEB_LISTEN = "127.0.0.1:3000"

function collectEnvOption(value: string, previous: string[]) {
    return [...previous, value]
}

function readEnvArgsFromArgv(argv: string[]): string[] {
    const values: string[] = []
    for (let i = 0; i < argv.length; i += 1) {
        const current = argv[i]
        if (current !== "--env" && current !== "-e") continue
        const next = argv[i + 1]
        if (typeof next === "string" && next.trim()) {
            values.push(next)
            i += 1
        }
    }
    return values
}

function applyEnvPairs(pairs: string[]) {
    for (const pair of pairs) {
        const raw = pair.trim()
        if (!raw) continue
        const eqIndex = raw.indexOf("=")
        if (eqIndex <= 0) {
            throw new Error(`invalid --env pair: ${raw}`)
        }
        const key = raw.slice(0, eqIndex).trim()
        const value = raw.slice(eqIndex + 1)
        if (!key) {
            throw new Error(`invalid --env key: ${raw}`)
        }
        process.env[key] = value
    }
}

function parseListenAddress(value: string): { hostname: string; port: number } {
    const text = value.trim()
    if (!text) {
        throw new Error("listen address is required")
    }

    const index = text.lastIndexOf(":")
    if (index <= 0 || index === text.length - 1) {
        throw new Error(`invalid listen address: ${text}`)
    }

    const hostname = text.slice(0, index).trim()
    const portText = text.slice(index + 1).trim()
    const port = Number.parseInt(portText, 10)

    if (!hostname) {
        throw new Error(`invalid listen hostname: ${text}`)
    }
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error(`invalid listen port: ${text}`)
    }

    return { hostname, port }
}

function formatError(error: unknown): string {
    return error instanceof Error ? error.stack || error.message : String(error)
}

/** 把字符串补足到指定宽度（中文字符按 2 宽近似处理，用于横幅对齐）。 */
function padEnd(text: string, width: number): string {
    let display = 0
    for (const ch of text) display += ch.charCodeAt(0) > 0x7f ? 2 : 1
    if (display >= width) return text
    return text + " ".repeat(width - display)
}

function installGlobalErrorHandlers() {
    process.on("unhandledRejection", (reason) => {
        console.error("[host] unhandledRejection", formatError(reason))
    })

    process.on("uncaughtException", (error) => {
        console.error("[host] uncaughtException", formatError(error))
    })
}

async function ensureRuntimePackageJson(): Promise<void> {
    if (basename(process.execPath).startsWith("bun")) return
    const packageJsonPath = resolve(process.cwd(), "package.json")
    const file = Bun.file(packageJsonPath)
    if (await file.exists()) return
    await Bun.write(packageJsonPath, JSON.stringify(GENERATED_PACKAGE_JSON, null, 2))
}

async function ensureBuiltinAssetsGenerated(): Promise<void> {
    if (!basename(process.execPath).startsWith("bun")) return
    const modulePath = resolve(import.meta.dir, "../../../scripts/generate-builtin-assets.ts")
    const module = await import(modulePath)
    await module.generateBuiltinAssets()
}

async function ensureHostStaticConfig(configDir: string): Promise<void> {
    const { initBuiltinSkills } = await import("../../../packages/core/src/config/skills/index")
    const { initBuiltinPrompts } = await import("../../../packages/core/src/config/prompts/index")
    await initBuiltinSkills(configDir)
    await initBuiltinPrompts(configDir)
}

function shouldPrepareHostStaticConfig(argv: string[]): boolean {
    const command = argv[2]
    if (!command) return false
    if (command === "web") return true
    if (command === "solver" && argv[3] === "list") return true
    if (command === "subagent" && argv[3] === "list") return true
    return false
}

async function main() {
    installGlobalErrorHandlers()
    await ensureBuiltinAssetsGenerated()
    await ensureRuntimePackageJson()

    const { ConfigManager, runSolverCli, runSubagentCli, runSolverRpc, runControlCli } = await import("@tch/core")
    if (shouldPrepareHostStaticConfig(process.argv)) {
        const config = await ConfigManager.getInstance()
        await ensureHostStaticConfig(config.dir)
    }
    const program = new Command().name("tch-agent").description("tch-agent by ez team").version("0.0.1")

    program
        .command("web")
        .description("Start web UI")
        .option("-l, --listen <addr>", "listen address in host:port format", DEFAULT_WEB_LISTEN)
        .option("--tunnel", "expose the web UI to the public internet via localtunnel (with auth gate)")
        .option("--tunnel-subdomain <name>", "requested localtunnel subdomain (e.g. myteam → https://myteam.loca.lt)")
        .option("--tunnel-token <user:pass>", "tunnel credential; omit to auto-generate a random one")
        .option("--tunnel-port <port>", "local auth-proxy listen port (default: random)")
        .action(async (opts) => {
            const { startWeb } = await import("@tch/ui-pentest")
            const listen = parseListenAddress(String(opts.listen ?? DEFAULT_WEB_LISTEN))
            const server = await startWeb(listen)

            if (opts.tunnel) {
                const { startTunnel } = await import("@tch/core")
                const portNum = opts.tunnelPort ? Number.parseInt(String(opts.tunnelPort), 10) : undefined
                if (opts.tunnelPort != null && (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535)) {
                    throw new Error(`invalid --tunnel-port: ${opts.tunnelPort}`)
                }
                const handle = await startTunnel({
                    targetHost: listen.hostname,
                    targetPort: listen.port,
                    subdomain: opts.tunnelSubdomain ? String(opts.tunnelSubdomain) : undefined,
                    credentialRaw: opts.tunnelToken ? String(opts.tunnelToken) : undefined,
                    proxyPort: portNum,
                })

                // 横幅：展示公网 URL + 登录凭证
                console.log()
                console.log("╔══════════════════════════════════════════════════╗")
                console.log("║  🌐 一键内网穿透已开启                              ║")
                console.log("╠══════════════════════════════════════════════════╣")
                console.log(`║  公网 URL : ${padEnd(handle.url, 42)} ║`)
                console.log(`║  登录用户 : ${padEnd(handle.user, 42)} ║`)
                console.log(`║  登录口令 : ${padEnd(handle.password, 42)} ║`)
                console.log("║                                                    ║")
                console.log("║  浏览器打开公网 URL → 弹出登录框 → 输入用户名口令   ║")
                console.log("║  关闭本进程即自动停止隧道。                          ║")
                console.log("╚══════════════════════════════════════════════════╝")
                console.log()

                // 进程退出时收尾
                const cleanup = async () => {
                    try { await handle.close() } catch { /* noop */ }
                    process.exit(0)
                }
                process.on("SIGINT", cleanup)
                process.on("SIGTERM", cleanup)
            }

            // startWeb 已在内部 return server；这里保持进程常驻
            void server
        })

    // program
    //     .command("tui", { isDefault: true })
    //     .description("Start terminal UI (default)")
    //     .action(async () => {
    //         const config = await ConfigManager.getInstance()
    //         console.log("TUI mode not yet implemented. Config dir:", config.dir)
    //     })

    // ── control: 保底操控入口 ──
    // Web 前端崩溃 / 不可达、但 Docker 容器仍在运行时，用 CLI 直接操纵平台。
    // list / status / report / progress / logs  → 纯磁盘+reconnect，只读为主
    // stop / stop-all / abort / send / compact   → 直接作用于运行中容器
    program
        .command("control [args...]")
        .description("保底操控平台（前端崩溃/Docker 仍活时仍可控）：list | status | stop | stop-all | send | abort | compact | report | progress | logs")
        .allowUnknownOption(true)
        .action(async (args: string[]) => {
            // commander 把 control 之后的 token 收集到 args；含 --json 等子命令选项
            await runControlCli(["control", ...(args ?? [])])
        })

    const solver = program
        .command("solver")
        .description("Run as headless solver agent (yolo mode)")
        .option("-p, --prompt <name>", "Prompt name to use")
        .option("-e, --env <key=value>", "Inject environment variable", collectEnvOption, [] as string[])
        .argument("<task>", "Task to execute")
        .action(async (task, opts) => {
            if (!opts.prompt || !task) {
                console.error("solver requires --prompt <name> <task>")
                process.exit(1)
            }
            if (Array.isArray(opts.env) && opts.env.length > 0) {
                applyEnvPairs(opts.env)
            }
            const { startSolverTui } = await import("@tch/ui-tui")
            const onEvent = await startSolverTui(task, opts.prompt)
            await runSolverCli({ promptName: opts.prompt, task, onEvent })
        })

    solver
        .command("rpc")
        .description("Start RPC server (container-internal, reads JSONL from stdin)")
        .option("-e, --env <key=value>", "Inject environment variable", collectEnvOption, [] as string[])
        .action(async (opts) => {
            const env = Array.isArray(opts.env) && opts.env.length > 0 ? opts.env : readEnvArgsFromArgv(process.argv)
            await runSolverRpc({ env })
        })

    solver
        .command("list")
        .description("List available prompts")
        .action(async () => {
            const config = await ConfigManager.getInstance()
            const list = await config.listAgentPrompts()
            if (list.length === 0) {
                console.log("No prompts available.")
            } else {
                console.log("Available prompts:")
                for (const p of list) {
                    const desc = p.meta.description ? ` - ${p.meta.description}` : ""
                    console.log(`  ${p.name}${desc}`)
                }
            }
        })

    const subagent = program
        .command("subagent")
        .description("Internal subagent entrypoint")
        .option("-p, --prompt <name>", "Subagent prompt name")
        .argument("<task>", "Task to execute")
        .action(async (task, opts) => {
            if (!opts.prompt || !task) {
                console.error("subagent requires --prompt <name> <task>")
                process.exit(1)
            }
            try {
                await runSubagentCli({
                    promptName: opts.prompt,
                    task,
                })
                process.exit(0)
            } catch (error) {
                console.error(error instanceof Error ? error.message : String(error))
                process.exit(1)
            }
        })

    subagent
        .command("list")
        .description("List available subagent prompts")
        .action(async () => {
            const config = await ConfigManager.getInstance()
            const list = await config.listSubagentPrompts()
            if (list.length === 0) {
                console.log("No subagent prompts available.")
            } else {
                console.log("Available subagent prompts:")
                for (const prompt of list) {
                    const desc = prompt.meta.description ? ` - ${prompt.meta.description}` : ""
                    console.log(`  ${prompt.name}${desc}`)
                }
            }
        })

    program.parse()
}

await main().catch((error) => {
    console.error("[host] fatal startup error", formatError(error))
    process.exit(1)
})
