import tailwind from "bun-plugin-tailwind"
import { mkdir, rm } from "node:fs/promises"
import { dirname, resolve } from "node:path"
import { generateBuiltinAssets } from "./generate-builtin-assets"

type BuildTarget =
    | "bun-linux-x64"
    | "bun-linux-x64-baseline"
    | "bun-linux-arm64"
    | "bun-darwin-x64"
    | "bun-darwin-arm64"
    | "bun-windows-x64"
    | "bun-windows-x64-baseline"

const projectRoot = resolve(import.meta.dir, "..")
const entrypoint = resolve(projectRoot, "apps/cli/src/main.ts")
const runtimeAssetsDir = resolve(projectRoot, "packages/core/src/runtime/assets")
const embeddedLinuxSolverPath = resolve(runtimeAssetsDir, "tch-agent-linux-x64")
const target = process.argv[2] as BuildTarget | undefined
const outfile = process.argv[3]

if (!target || !outfile) {
    console.error("usage: bun run scripts/build.ts <target> <outfile>")
    process.exit(1)
}

const buildTarget: BuildTarget = target

await generateBuiltinAssets()

function shouldEmbedLinuxSolverBinary(buildTarget: BuildTarget): boolean {
    return buildTarget !== "bun-linux-x64" && buildTarget !== "bun-linux-x64-baseline"
}

async function ensureEmbeddedLinuxSolverBinary(): Promise<boolean> {
    if (!shouldEmbedLinuxSolverBinary(buildTarget)) return false
    if (process.env.TCH_SKIP_EMBEDDED_LINUX_SOLVER === "1") return false

    const proc = Bun.spawn(["bun", resolve(projectRoot, "scripts/build.ts"), "bun-linux-x64-baseline", embeddedLinuxSolverPath], {
        cwd: projectRoot,
        stdout: "inherit",
        stderr: "inherit",
        env: { ...process.env, TCH_SKIP_EMBEDDED_LINUX_SOLVER: "1" },
    })
    const exitCode = await proc.exited
    if (exitCode !== 0) {
        throw new Error(`failed to build embedded linux solver binary (exit ${exitCode})`)
    }
    return true
}

async function ensureEmbeddedLinuxSolverPlaceholder(): Promise<boolean> {
    if (shouldEmbedLinuxSolverBinary(buildTarget) && process.env.TCH_SKIP_EMBEDDED_LINUX_SOLVER !== "1") return false
    await mkdir(runtimeAssetsDir, { recursive: true })
    await Bun.write(embeddedLinuxSolverPath, "")
    return true
}

const generatedEmbeddedLinuxSolver = await ensureEmbeddedLinuxSolverBinary()
const generatedEmbeddedLinuxSolverPlaceholder = generatedEmbeddedLinuxSolver ? false : await ensureEmbeddedLinuxSolverPlaceholder()
await mkdir(dirname(outfile), { recursive: true })

// dockerode → docker-modem → ssh2 → cpu-features 引入未编译的 .node 原生模块。
// 本项目通过 unix socket / 本地 docker CLI 连接 Docker daemon，从不使用 SSH 通道，
// 因此把 ssh2 / cpu-features 桩成空模块，既避免编译期解析 .node 失败，
// 也避免运行期 "Cannot find package 'ssh2'"（external 在编译二进制的 $bunfs 里找不到模块）。
//
// playwright-core@1.61 的 coreBundle.js 用 require("chromium-bidi/...") 引用其内置
// BiDi 桥，但 chromium-bidi 既不在 package.json deps 里也不在 node_modules 里
// （playwright 自己用别的方式分发）。Bun 编译期解析不到 → "Could not resolve" +
// 级联的 "await can only be used inside async" 解析错。本项目浏览器自动化走 CDP
// （browser MCP / playwright-engine），从不使用 WebDriver BiDi，故把 chromium-bidi/*
// 桩成空模块，让 bundler 过解析；运行期 BiDi 路径不会被触达。
const stubNativeDeps = {
    name: "stub-native-deps",
    setup(build: any) {
        const STUB = "module.exports = {};"
        const stub = (path: string) => ({ path, namespace: "stub-dep" })
        build.onResolve({ filter: /^ssh2$/ }, (args: any) => stub("ssh2"))
        build.onResolve({ filter: /^cpu-features$/ }, (args: any) => stub("cpu-features"))
        build.onResolve({ filter: /^chromium-bidi/ }, (args: any) => stub("chromium-bidi"))
        build.onLoad({ filter: /.*/, namespace: "stub-dep" }, (args: any) => ({
            contents: STUB,
            loader: "js",
            resolveDir: args.resolveDir,
        }))
    },
}

const result = await Bun.build({
    entrypoints: [entrypoint],
    outdir: dirname(outfile),
    naming: {
        entry: dirname(outfile) === "." ? "[dir]/[name]" : "[name]",
    },
    compile: {
        outfile,
        target: buildTarget,
    },
    plugins: [tailwind, stubNativeDeps],
})

if (!result.success) {
    for (const log of result.logs) {
        console.error(log.message)
    }
    process.exit(1)
}

if (generatedEmbeddedLinuxSolver || (generatedEmbeddedLinuxSolverPlaceholder && outfile !== embeddedLinuxSolverPath)) {
    await rm(embeddedLinuxSolverPath, { force: true })
}
