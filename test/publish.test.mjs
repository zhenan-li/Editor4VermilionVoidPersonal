import test from "node:test"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { isPublishing, publishPlan, startPublish } from "../server/commands.mjs"

const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim()

async function waitFor(check) {
  const deadline = Date.now() + 20000
  while (Date.now() < deadline) {
    if (await check()) return
    await delay(40)
  }
  assert.fail("Timed out waiting for the background publication")
}

test("background publication builds the confirmed files and leaves later saves for the next push", async t => {
  const root = await mkdtemp(path.join(tmpdir(), "vv-publish-test-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  const site = { root: path.join(root, "site") }
  const remote = path.join(root, "remote.git")
  const gate = path.join(root, "gate")
  const note = "src/content/thoughts-local/test.md"
  await mkdir(path.dirname(path.join(site.root, note)), { recursive: true })
  await mkdir(remote)
  await writeFile(path.join(site.root, "package.json"), JSON.stringify({ scripts: { build: "node build.mjs" } }))
  await writeFile(path.join(site.root, "build.mjs"), `
import assert from "node:assert/strict"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { setTimeout as delay } from "node:timers/promises"
const gate = ${JSON.stringify(gate)}
const deadline = Date.now() + 15000
writeFileSync(gate + ".ready", "")
while (!existsSync(gate) && Date.now() < deadline) await delay(40)
assert.ok(existsSync(gate))
assert.equal(readFileSync(${JSON.stringify(note)}, "utf8").trim(), "reviewed")
`)
  await writeFile(path.join(site.root, note), "before")
  git(remote, "init", "--bare", "--initial-branch=main")
  git(site.root, "init", "--initial-branch=main")
  git(site.root, "config", "user.name", "Editor Test")
  git(site.root, "config", "user.email", "editor@example.test")
  git(site.root, "add", "--", ".")
  git(site.root, "commit", "-m", "Initial site")
  git(site.root, "remote", "add", "origin", remote)
  git(site.root, "push", "origin", "main")
  const hook = path.join(remote, "hooks", "pre-receive")
  await writeFile(hook, "#!/bin/sh\nexit 1\n")
  await chmod(hook, 0o755)

  await writeFile(path.join(site.root, note), "reviewed")
  const plan = await publishPlan(site)
  const job = await startPublish(site, { fingerprint: plan.fingerprint, message: "Publish reviewed note" })
  assert.equal(isPublishing(site), true)
  await waitFor(async () => {
    if (job.error) assert.fail(job.error)
    return readFile(gate + ".ready").then(() => true, () => false)
  })
  await assert.rejects(startPublish(site, { fingerprint: plan.fingerprint }), /正在进行|在进行/)
  await writeFile(path.join(site.root, note), "saved while building")
  await writeFile(gate, "")
  await waitFor(() => job.status !== "running")
  assert.equal(job.status, "failed")
  assert.match(job.error, /推送未确认/)
  assert.equal(git(site.root, "show", "HEAD:" + note), "reviewed")
  assert.equal(git(remote, "show", "main:" + note), "before")
  assert.equal(await readFile(path.join(site.root, note), "utf8"), "saved while building")

  await rm(hook)
  const retry = await publishPlan(site)
  assert.equal(retry.retry, true)
  assert.deepEqual(retry.files.map(file => file.file), [note])
  const retryJob = await startPublish(site, { fingerprint: retry.fingerprint })
  await waitFor(() => retryJob.status !== "running")
  assert.equal(retryJob.status, "done", retryJob.error)
  assert.equal(git(remote, "show", "main:" + note), "reviewed")
  assert.equal(await readFile(path.join(site.root, note), "utf8"), "saved while building")
})
