import { spawn } from "node:child_process"
import { createServer } from "node:net"
import { once } from "node:events"
import { copyFile, mkdir, mkdtemp, rm, stat, symlink } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { randomUUID } from "node:crypto"
import { fileURLToPath } from "node:url"
import { setTimeout as delay } from "node:timers/promises"
import { Problem, revision, isEditorImage, isManaged, readEntry } from "./files.mjs"

const outputLimit = 512 * 1024
const win = process.platform === "win32"

function pnpm() {
  const invoked = process.env.npm_execpath
  if (invoked && /(?:^|[\\/])pnpm\.(?:m?js|cjs)$/i.test(invoked)) return { command: process.execPath, prefix: [invoked] }
  return { command: win ? "pnpm.cmd" : "pnpm", prefix: [], shell: win }
}

function launch(site, command, args, options = {}) {
  return spawn(command, args, {
    cwd: site.root, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], ...options,
  })
}

async function collect(site, command, args, options = {}) {
  const child = launch(site, command, args, options)
  let stdout = "", stderr = ""
  function append(text, chunk) {
    return (text + chunk).slice(-outputLimit)
  }
  child.stdout.setEncoding("utf8").on("data", chunk => { stdout = append(stdout, chunk) })
  child.stderr.setEncoding("utf8").on("data", chunk => { stderr = append(stderr, chunk) })
  const [code] = await once(child, "close").catch(error => {
    throw new Problem("无法启动 " + command + "：" + error.message)
  })
  if (code !== 0) {
    throw new Problem([command + " 失败", stdout.trim(), stderr.trim()].filter(Boolean).join("\n"), 422)
  }
  return { stdout, stderr }
}

function git(site, args, env) {
  return collect(site, "git", args, {
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never", ...env },
  })
}

function astroEnv() {
  return { ...process.env, ASTRO_TELEMETRY_DISABLED: "1" }
}

async function runPnpm(site, args, overrides) {
  const { command, prefix, shell } = pnpm()
  const env = { ...astroEnv(), ...overrides }
  if (win) {
    const temp = fileURLToPath(new URL("../node_modules/.cache/editor-tmp", import.meta.url))
    await mkdir(temp, { recursive: true })
    env.TEMP = env.TMP = temp
  }
  return collect(site, command, [...prefix, ...args], { shell, env })
}

export async function buildSite(site, env) {
  const result = await runPnpm(site, ["run", "build"], env)
  return { log: (result.stdout + result.stderr).trim() }
}

async function reservePort() {
  const listener = createServer().listen(0, "127.0.0.1")
  await once(listener, "listening")
  const port = listener.address().port
  await new Promise((resolve, reject) => listener.close(error => error ? reject(error) : resolve()))
  return port
}

export function stopPreview(site) {
  const child = site?.preview?.child
  if (child && child.exitCode === null) {
    if (win) {
      const terminate = spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" })
      terminate.on("error", () => child.kill())
      terminate.on("close", code => { if (code !== 0 && child.exitCode === null) child.kill() })
    } else {
      child.kill()
    }
  }
  if (site) site.preview = null
}

export async function startPreview(site) {
  if (site.preview?.child.exitCode === null) return { url: site.preview.url }
  const port = await reservePort()
  const url = "http://127.0.0.1:" + port
  // Use Astro's public API so the child stays attached even when its CLI detects an agent.
  const source = "import { dev } from 'astro'; await dev({ root: process.cwd(), server: { host: '127.0.0.1', port: Number(process.argv[1]) } });"
  const child = launch(site, process.execPath, ["--input-type=module", "-e", source, String(port)], { env: astroEnv() })
  const preview = { url, child, log: "" }
  site.preview = preview
  child.stdout.setEncoding("utf8").on("data", chunk => { preview.log = (preview.log + chunk).slice(-6000) })
  child.stderr.setEncoding("utf8").on("data", chunk => { preview.log = (preview.log + chunk).slice(-6000) })
  let failure
  child.on("error", error => { failure = error.message })
  for (let attempt = 0; attempt < 140; attempt++) {
    if (failure || child.exitCode !== null) break
    const response = await fetch(url, { signal: AbortSignal.timeout(600) }).catch(() => null)
    if (response) {
      await response.body?.cancel().catch(() => {})
      return { url }
    }
    await delay(250)
  }
  stopPreview(site)
  const diagnostic = (failure ?? preview.log).trim()
  const hint = /Cannot find package 'astro'/.test(diagnostic) ? "\n请先在站点目录运行 pnpm install。" : ""
  throw new Problem("Astro 预览启动失败。\n" + diagnostic + hint, 422)
}

async function value(site, args) {
  return (await git(site, args)).stdout.trim()
}

function parseStatus(raw) {
  return raw.split("\0").filter(Boolean).map(entry => ({ status: entry.slice(0, 2), file: entry.slice(3) }))
}

export async function publishPlan(site) {
  const actualRoot = await value(site, ["rev-parse", "--show-toplevel"])
  const normalize = path => win ? path.replaceAll("\\", "/").toLowerCase() : path
  if (normalize(actualRoot) !== normalize(site.root)) throw new Problem("请打开站点自己的 Git 仓库根目录")
  const branch = await value(site, ["branch", "--show-current"])
  if (!branch) throw new Problem("请切换到一个要发布的 Git 分支")
  const remote = await value(site, ["remote", "get-url", "--push", "origin"])
  const head = await value(site, ["rev-parse", "HEAD"])
  const files = parseStatus((await git(site, ["status", "--porcelain=v1", "--untracked-files=all", "--no-renames", "-z"])).stdout)
  const retry = site.pending?.head === head && site.pending?.branch === branch && site.pending?.remote === remote
  const unrelated = files.filter(entry => !isManaged(entry.file))
  const conflicts = files.filter(entry => /^(DD|AU|UD|UA|DU|AA|UU)$/.test(entry.status))
  const stages = await Promise.all(files.filter(entry => isManaged(entry.file)).map(async entry => {
    const current = await readEntry(site, entry.file, true)
    return [entry.file, entry.status, current.version]
  }))
  const fingerprint = revision(JSON.stringify({ branch, remote, head, files, stages, retry }))
  const tracked = files.filter(entry => isManaged(entry.file) && entry.status !== "??").map(entry => entry.file)
  const diff = tracked.length ? (await git(site, ["--literal-pathspecs", "diff", "--no-ext-diff", "--no-textconv", "HEAD", "--", ...tracked])).stdout : ""
  const untracked = await Promise.all(files.filter(entry => isManaged(entry.file) && entry.status === "??").map(async entry => {
    const current = await readEntry(site, entry.file)
    return "新文件：" + entry.file + "\n" + (isEditorImage(entry.file) ? "图片文件\n" : current.text.slice(0, 20000))
  }))
  const pendingDiff = retry ? (await git(site, ["show", "--stat", "--oneline", head])).stdout : ""
  return {
    branch, head, remote, fingerprint, files, unrelated, conflicts, retry,
    diff: [diff, ...untracked, pendingDiff].filter(Boolean).join("\n"),
  }
}

async function remoteHead(site, branch, remote) {
  const target = "refs/heads/" + branch
  let stdout
  try {
    ({ stdout } = await git(site, ["ls-remote", "--heads", "--", remote, target]))
  } catch (error) {
    const connectionFailed = /could not (?:connect|resolve host)|failed to connect|connection (?:timed out|was reset)|operation timed out/i.test(error.message)
    const hint = connectionFailed ? "请从能访问 Git 远端的环境启动编辑器后重试。\n" : ""
    throw new Problem("读取 Git 远端失败。本次尚未新建提交或推送。\n" + hint + error.message, 422)
  }
  const lines = stdout.trim().split(/\r?\n/)
  return lines.map(line => line.split("\t")).find(([, name]) => name === target)?.[0] ?? null
}

async function preparePublish(site, { fingerprint, message, name, email }) {
  const plan = await publishPlan(site)
  if (plan.fingerprint !== fingerprint) throw new Problem("改动列表已变化，请重新检查后确认", 409)
  if (!plan.retry && (plan.unrelated.length || plan.conflicts.length)) throw new Problem("请先处理未纳入发布的文件或合并冲突", 409)
  if (!plan.files.length && !plan.retry) throw new Problem("没有需要发布的改动")
  if (!plan.retry && (typeof message !== "string" || !message.trim() || message.length > 300)) throw new Problem("请输入提交说明")
  if (name !== undefined && (typeof name !== "string" || /[\r\n\u0000]/.test(name))) throw new Problem("提交人姓名无效")
  if (email !== undefined && (typeof email !== "string" || email && !/^[^\s<>@]+@[^\s<>@]+$/.test(email))) throw new Problem("提交人邮箱无效")
  if (plan.retry) return { plan }
  const identity = [
    ...(name?.trim() ? ["-c", "user.name=" + name.trim()] : []),
    ...(email?.trim() ? ["-c", "user.email=" + email.trim()] : []),
  ]
  const beforeIndex = await value(site, ["write-tree"])
  const directory = await mkdtemp(path.join(tmpdir(), "vv-publish-"))
  const root = path.join(directory, "site")
  const indexEnv = { GIT_INDEX_FILE: path.join(directory, "index") }
  try {
    await git(site, ["read-tree", plan.head], indexEnv)
    await git(site, ["--literal-pathspecs", "add", "-A", "--", ...plan.files.map(entry => entry.file)], indexEnv)
    const tree = (await git(site, ["write-tree"], indexEnv)).stdout.trim()
    if ((await publishPlan(site)).fingerprint !== plan.fingerprint ||
        (await value(site, ["write-tree"])) !== beforeIndex) {
      throw new Problem("准备发布快照时文件已变化，请重新检查", 409)
    }
    return { plan, directory, root, indexEnv, tree, beforeIndex, identity, message: message.trim() }
  } catch (error) {
    await rm(directory, { recursive: true, force: true }).catch(() => {})
    throw error
  }
}

async function buildSnapshot(site, snapshot) {
  await mkdir(snapshot.root)
  const prefix = snapshot.root.replaceAll("\\", "/") + "/"
  await git(site, ["checkout-index", "--all", "--prefix=" + prefix], snapshot.indexEnv)
  const modules = path.join(site.root, "node_modules")
  const dependencyDir = await stat(modules).catch(error => {
    if (error.code !== "ENOENT") throw error
  })
  if (dependencyDir?.isDirectory()) {
    await symlink(modules, path.join(snapshot.root, "node_modules"), win ? "junction" : "dir")
  }
  for (const name of [".env", ".env.local", ".env.production", ".env.production.local"]) {
    const source = await readEntry(site, name, true)
    if (source.buffer) await copyFile(source.full, path.join(snapshot.root, name))
  }
  return buildSite({ root: snapshot.root }, {
    npm_config_verify_deps_before_run: "ignore",
    pnpm_config_verify_deps_before_run: "ignore",
  })
}

async function publishPrepared(site, snapshot, job) {
  const { plan } = snapshot
  const remoteBefore = await remoteHead(site, plan.branch, plan.remote)
  if (plan.retry && remoteBefore === plan.head) {
    site.pending = null
    return { commit: plan.head, branch: plan.branch, log: "远端已经收到这次提交。" }
  }
  if (remoteBefore && remoteBefore !== (plan.retry ? site.pending.parent : plan.head)) {
    throw new Problem("远端分支与本地版本不同。请先通过 Git 同步，再重新预览发布。", 409)
  }
  let log = ""
  let commit = plan.head
  const branch = "refs/heads/" + plan.branch
  if (!plan.retry) {
    job.phase = "building"
    log = (await buildSnapshot(site, snapshot)).log
    job.phase = "committing"
    if ((await value(site, ["symbolic-ref", "HEAD"])) !== branch ||
        (await value(site, ["rev-parse", "HEAD"])) !== plan.head ||
        (await value(site, ["write-tree"])) !== snapshot.beforeIndex ||
        (await value(site, ["remote", "get-url", "--push", "origin"])) !== plan.remote) {
      throw new Problem("构建期间 Git 分支、暂存区或远端配置发生变化，请重新检查", 409)
    }
    await git(site, [...snapshot.identity, "commit", "-m", snapshot.message], {
      ...snapshot.indexEnv,
      GIT_WORK_TREE: snapshot.root,
    })
    commit = await value(site, ["rev-parse", "HEAD"])
    if ((await value(site, ["rev-parse", commit + "^{tree}"])) !== snapshot.tree) {
      throw new Problem("Git 提交与已构建的快照不一致，提交 " + commit.slice(0, 8) + " 仍在本地，请检查后再推送。", 409)
    }
    site.pending = { head: commit, parent: plan.head, branch: plan.branch, remote: plan.remote }
    if ((await value(site, ["write-tree"])) !== snapshot.beforeIndex) {
      throw new Problem("提交时暂存区发生变化，已保留本地提交 " + commit.slice(0, 8) + "，请检查后再推送。", 409)
    }
    await git(site, ["read-tree", snapshot.tree])
  }
  job.phase = "pushing"
  try {
    await git(site, ["push", "origin", commit + ":" + branch])
  } catch (error) {
    throw new Problem("已保存在本地提交 " + commit.slice(0, 8) +
      "，推送未确认。可以重新打开发布面板重试。\n" + error.message, 422)
  }
  site.pending = null
  return { commit, branch: plan.branch, log }
}

export function isPublishing(site) {
  return site?.publishJob?.status === "running"
}

export async function startPublish(site, options) {
  if (isPublishing(site)) throw new Problem("已经有一项发布在进行", 409)
  const snapshot = await preparePublish(site, options)
  const job = { id: randomUUID(), branch: snapshot.plan.branch, status: "running", phase: "checking" }
  site.publishJob = job
  void (async () => {
    try {
      job.result = await publishPrepared(site, snapshot, job)
      job.status = "done"
    } catch (error) {
      job.error = error.message
      job.status = "failed"
    } finally {
      if (snapshot.directory) await rm(snapshot.directory, { recursive: true, force: true }).catch(() => {})
    }
  })()
  return job
}
