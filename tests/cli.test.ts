import { describe, it, expect } from "vitest";
import { spawn, execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const bin = path.join(root, "dist", "index.js");
const env = { ...process.env, HICV_ENV_FILE: path.join(root, "no-such.env"), HICV_EMAIL: "", HICV_PASSWORD: "" };

describe("CLI", () => {
  it("prints version and help", () => {
    expect(execFileSync(process.execPath, [bin, "--version"], { env }).toString().trim()).toMatch(/^\d+\.\d+\.\d+$/);
    expect(execFileSync(process.execPath, [bin, "--help"], { env }).toString()).toBe("");
  });

  it("serves tools over stdio and reports missing credentials", async () => {
    const t = new StdioClientTransport({ command: process.execPath, args: [bin], env: env as Record<string, string>, stderr: "pipe" });
    const c = new Client({ name: "cli-test", version: "0" });
    await c.connect(t);
    const { tools } = await c.listTools();
    expect(tools.length).toBe(13);
    const r: any = await c.callTool({ name: "hicv_healthcheck", arguments: {} });
    expect(r.isError).toBe(true);
    expect(JSON.parse(r.content[0].text).cause).toBe("credential_missing");
    await c.close();
  });

  it("serves Streamable HTTP on /mcp", async () => {
    const port = 34000 + Math.floor(Math.random() * 1000);
    const p = spawn(process.execPath, [bin, "--http", "--port", String(port)], { env });
    try {
      let up = false;
      for (let i = 0; i < 50 && !up; i++) {
        await new Promise((r) => setTimeout(r, 100));
        up = await fetch("http://127.0.0.1:" + port + "/mcp", { method: "GET" }).then((r) => r.status === 405).catch(() => false);
      }
      expect(up).toBe(true);
      const res = await fetch("http://127.0.0.1:" + port + "/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } } }),
      });
      expect(res.status).toBe(200);
      expect(await res.text()).toContain("hicv-mcp");
      expect((await fetch("http://127.0.0.1:" + port + "/other")).status).toBe(404);
      const bad = await fetch("http://127.0.0.1:" + port + "/mcp", { method: "POST", headers: { "content-type": "application/json" }, body: "{bad" });
      expect(bad.status).toBe(400);
    } finally {
      p.kill();
    }
  });
});
