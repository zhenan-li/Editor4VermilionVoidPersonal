import { spawn, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { closeSync, existsSync, openSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { setTimeout as delay } from "node:timers/promises"

const root = fileURLToPath(new URL("../", import.meta.url))
const file = relative => fileURLToPath(new URL("../" + relative, import.meta.url))
const command = process.env.ComSpec || "cmd.exe"
const logPath = file("editor-startup.log")
const buildStamp = file("dist/.editor-revision")

function sourceRevision() {
  const hash = createHash("sha256")
  const inputs = ["index.html", "vite.config.mjs", "package.json", "pnpm-lock.yaml",
    "pnpm-workspace.yaml", "scripts/start-editor.mjs"]
  for (const directory of ["client", "server"]) {
    for (const entry of readdirSync(file(directory), { recursive: true, withFileTypes: true })) {
      if (entry.isFile()) {
        const parent = entry.parentPath.slice(root.length).replaceAll("\\", "/")
        inputs.push(parent + "/" + entry.name)
      }
    }
  }
  for (const input of inputs.sort()) hash.update(input + "\0").update(readFileSync(file(input))).update("\0")
  return hash.digest("hex")
}

async function probe(url, revision) {
  let response
  try {
    response = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(800) })
    const html = response.ok ? await response.text() : ""
    if (html.includes("<title>VermilionVoid Editor</title>") && /<meta name="editor-token" content="[a-f0-9]+">/.test(html)) {
      return response.headers.get("x-editor-revision") === revision ? "current" : "old"
    }
    await response.body?.cancel().catch(() => {})
    return "other"
  } catch {
    return response ? "other" : "unreachable"
  }
}

function runPnpm(args) {
  const result = spawnSync(command, ["/d", "/c", "pnpm " + args], { cwd: root, stdio: "inherit" })
  if (result.error || result.status !== 0) {
    throw new Error("pnpm " + args + " failed. Check that pnpm is installed and review the output above.")
  }
}

function startServer(revision) {
  const log = openSync(logPath, "a")
  let child
  try {
    child = spawn(process.execPath, [file("server/index.mjs")], {
      cwd: root, detached: true, windowsHide: true, stdio: ["ignore", log, log],
      env: { ...process.env, EDITOR_REVISION: revision },
    })
  } finally {
    closeSync(log)
  }
  return child
}

async function ensureServer(url) {
  const revision = sourceRevision()
  const state = await probe(url, revision)
  if (state === "current") return "already running"
  if (state === "old") {
    throw new Error("An older editor is running at " + url + ". Save any open edits, then stop that editor and rerun this launcher.")
  }
  if (state === "other") throw new Error("Another service is using " + url + ". Set EDITOR_PORT to a free port and try again.")

  const dependencies = ["vite", "yaml", "typescript", "github-slugger", "@uiw/react-md-editor"]
  const needsInstall = dependencies.some(name => !existsSync(file("node_modules/" + name + "/package.json")))
  if (needsInstall) runPnpm("install --frozen-lockfile")
  if (needsInstall || !existsSync(file("dist/index.html")) || !existsSync(buildStamp) ||
    readFileSync(buildStamp, "utf8") !== revision) {
    const build = spawnSync(process.execPath, [file("node_modules/vite/bin/vite.js"), "build", "--configLoader", "native"], {
      cwd: root, stdio: "inherit", windowsHide: true,
    })
    if (build.error || build.status !== 0) throw new Error("Editor build failed. Review the output above.")
    writeFileSync(buildStamp, revision)
  }

  const child = startServer(revision)
  let startupError
  child.on("error", error => { startupError = error })
  try {
    const deadline = Date.now() + 15000
    while (Date.now() < deadline) {
      if (await probe(url, revision) === "current") {
        child.unref()
        return "started"
      }
      if (startupError || child.exitCode !== null || child.signalCode !== null) break
      await delay(200)
    }
    throw new Error("The editor did not start. See " + logPath + (startupError ? " (" + startupError.message + ")" : ""))
  } catch (error) {
    if (child.pid && child.exitCode === null && child.signalCode === null) child.kill()
    child.unref()
    throw error
  }
}

async function main() {
  const [major, minor] = process.versions.node.split(".").map(Number)
  if (major < 22 || major === 22 && minor < 12) throw new Error("Node.js 22.12 or later is required.")
  const portText = process.env.EDITOR_PORT || "4310"
  const port = Number(portText)
  if (!/^\d+$/.test(portText) || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("EDITOR_PORT must be a port number from 1 to 65535.")
  }
  const url = "http://127.0.0.1:" + port + "/"
  const state = await ensureServer(url)
  console.log("VermilionVoid Editor " + state + ": " + url)

}

main().catch(error => {
  console.error(error.message)
  process.exitCode = 1
})
