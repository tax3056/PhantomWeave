import { afterAll, beforeAll, expect, test } from "bun:test"
import { tmpdir } from "os"
import { join } from "path"
import { mkdtempSync, rmSync } from "fs"
import * as payloads from "./index"

let dir: string

beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "tch-payloads-"))
})

afterAll(() => {
    rmSync(dir, { recursive: true, force: true })
})

test("listPayloads returns empty when no payloads dir exists", async () => {
    const result = await payloads.listPayloads(dir)
    expect(result).toEqual([])
})

test("addPayload then listPayloads round-trip", async () => {
    const payloadBytes = new TextEncoder().encode("<?php @eval($_POST['cmd']); ?>")
    const { name } = await payloads.addPayload(dir, "shell.php", payloadBytes.buffer)
    expect(name).toBe("shell.php")

    const list = await payloads.listPayloads(dir)
    expect(list).toHaveLength(1)
    expect(list[0].name).toBe("shell.php")
    expect(list[0].size).toBe(payloadBytes.byteLength)
    expect(typeof list[0].modifiedAt).toBe("string")
})

test("addPayload rejects multi-segment path-laden filename", async () => {
    // assertSafeName compares trimmed input against basename(input); a path with
    // separators never equals its basename, so it is rejected outright (not sanitized).
    await expect(payloads.addPayload(dir, "../../etc/passwd", new Uint8Array([1, 2, 3]).buffer)).rejects.toThrow(/bare filename/)
})

test("addPayload rejects path traversal that survives basename", async () => {
    // basename("evil/../../shell.php") = "shell.php" — this passes assertion because the
    // assertion compares the trimmed input against basename(input). A raw "../shell.php"
    // has basename "shell.php" !== "../shell.php", so it's rejected outright.
    await expect(payloads.addPayload(dir, "../shell.php", new Uint8Array([1]).buffer)).rejects.toThrow(/bare filename/)
})

test("addPayload rejects empty name", async () => {
    await expect(payloads.addPayload(dir, "   ", new Uint8Array([1]).buffer)).rejects.toThrow(/non-empty/)
})

test("addPayload rejects names with backslash separators", async () => {
    await expect(payloads.addPayload(dir, "sub\\dir.php", new Uint8Array([1]).buffer)).rejects.toThrow(/separators|bare filename/)
})

test("addPayload overwrites on collision", async () => {
    await payloads.addPayload(dir, "overwrite.bin", new Uint8Array([1, 2, 3]).buffer)
    await payloads.addPayload(dir, "overwrite.bin", new Uint8Array([9]).buffer)
    const list = await payloads.listPayloads(dir)
    const entry = list.find((p) => p.name === "overwrite.bin")
    expect(entry?.size).toBe(1)
})

test("listPayloads skips subdirectories and hidden files", async () => {
    await payloads.addPayload(dir, ".hidden.php", new Uint8Array([1]).buffer)
    const list = await payloads.listPayloads(dir)
    expect(list.find((p) => p.name === ".hidden.php")).toBeUndefined()
})

test("getPayloadPath returns absolute path under payloads dir", () => {
    const p = payloads.getPayloadPath(dir, "shell.php")
    expect(p).toContain("payloads")
    expect(p.endsWith("shell.php")).toBe(true)
})

test("getPayloadPath rejects traversal", () => {
    expect(() => payloads.getPayloadPath(dir, "../evil.php")).toThrow(/bare filename/)
})

test("removePayload deletes file", async () => {
    await payloads.addPayload(dir, "to-remove.bin", new Uint8Array([1]).buffer)
    await payloads.removePayload(dir, "to-remove.bin")
    const list = await payloads.listPayloads(dir)
    expect(list.find((p) => p.name === "to-remove.bin")).toBeUndefined()
})

test("removePayload is idempotent (force)", async () => {
    await expect(payloads.removePayload(dir, "never-existed.bin")).resolves.toBeUndefined()
})

test("removePayload rejects traversal", async () => {
    await expect(payloads.removePayload(dir, "../evil.php")).rejects.toThrow(/bare filename/)
})
