import { createHash, randomUUID } from "node:crypto"
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, unlink, writeFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"

export const postsDir = "src/content/posts"
export const thoughtsDir = "src/content/thoughts-local"
export const mediaDir = "public/editor-media"
const editorRoot = fileURLToPath(new URL("../", import.meta.url))
export const configFiles = {
  languages: "src/data/languages.ts",
  profile: "src/data/profile.ts",
  navigation: "src/data/navigation.ts",
  projects: "src/data/projects.ts",
  hero: "src/components/hero.tsx",
  ui: "src/lib/ui.ts",
  vercel: "vercel.json",
  journey: "src/data/journey.json",
  siteSettings: "src/data/site-settings.ts",
}
export const optionalConfigFiles = new Set(["siteSettings"])

export class Problem extends Error {
  constructor(message, status = 400) {
    super(message)
    this.status = status
  }
}

export const revision = buffer => createHash("sha256").update(buffer).digest("hex")
export const isPost = name => typeof name === "string" && name.startsWith(postsDir + "/") && /\.(?:md|mdx)$/i.test(name)
export const isThought = name => typeof name === "string" && name.startsWith(thoughtsDir + "/") && /\.md$/i.test(name)
export const isEditorImage = name => name.startsWith(mediaDir + "/") &&
  /^[a-z0-9-]+[.](png|jpe?g|gif|webp|avif)$/.test(name.slice(mediaDir.length + 1))
export const isManaged = name => isPost(name) || isThought(name) || Object.values(configFiles).includes(name) || isEditorImage(name)

function validatePath(relative) {
  if (typeof relative !== "string" || relative.includes("\\") || relative.includes(":") ||
    relative.split("/").some(part => !part || part === "." || part === ".." ||
      /[<>:"|?*\u0000-\u001f]|[. ]$/.test(part) ||
      /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) {
    throw new Problem("无效的站点文件路径")
  }
}

export async function scopedPath(root, relative, allowMissing = false) {
  validatePath(relative)
  let current = root
  for (const part of relative.split("/")) {
    current = path.join(current, part)
    try {
      const info = await lstat(current)
      if (info.isSymbolicLink()) throw new Problem("跳过符号链接或目录联接：" + relative, 403)
    } catch (error) {
      if (error.code !== "ENOENT" || !allowMissing) throw error
    }
  }
  return current
}

export async function openSite(folder) {
  if (typeof folder !== "string" || !path.isAbsolute(folder.trim())) throw new Problem("请输入站点文件夹的绝对路径")
  const root = await realpath(folder.trim()).catch(() => { throw new Problem("找不到这个文件夹", 404) })
  try {
    const pkg = JSON.parse(await readFile(await scopedPath(root, "package.json"), "utf8"))
    if (!pkg.devDependencies?.astro && !pkg.dependencies?.astro) throw new Error("missing Astro")
    await Promise.all(Object.entries(configFiles).filter(([key]) => !optionalConfigFiles.has(key))
      .map(([, name]) => scopedPath(root, name)))
    if (!(await lstat(await scopedPath(root, postsDir))).isDirectory()) throw new Error("missing posts directory")
    const content = await readFile(await scopedPath(root, "src/content.config.ts"), "utf8")
    if (!content.includes("translationKey") || !content.includes("./src/content/posts")) throw new Error("missing bilingual collection")
  } catch {
    throw new Problem("这个目录不是受支持的 VermilionVoid 双语站点")
  }
  return { root, pending: null }
}

export async function readEntry(site, name, allowMissing = false) {
  const full = await scopedPath(site.root, name, allowMissing)
  const buffer = await readFile(full).catch(error => {
    if (allowMissing && error.code === "ENOENT") return null
    throw error
  })
  return { name, full, buffer, text: buffer?.toString("utf8") ?? "", version: buffer ? revision(buffer) : null }
}

export async function scanEntries(site, relative, matches) {
  const directory = await scopedPath(site.root, relative)
  const names = []
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue
    const name = relative + "/" + entry.name
    if (entry.isDirectory()) names.push(...await scanEntries(site, name, matches))
    if (entry.isFile() && matches(name)) names.push(name)
  }
  return names.sort()
}

export const scanPosts = site => scanEntries(site, postsDir, isPost)

async function checkedArchiveSource(site, { id, version }, label) {
  const entry = await readEntry(site, id)
  if (entry.version !== version) throw new Problem(label + "已在外部修改，请重新加载", 409)
  return entry
}

async function createArchiveFolder(destinationRoot) {
  const archive = await scopedPath(destinationRoot, "删除的文章", true)
  await mkdir(archive, { recursive: true })
  const date = new Date().toISOString().replace(/[:.]/g, "-")
  return mkdtemp(path.join(archive, date + "-"))
}

export async function archiveEntry(site, record, label, destinationRoot = editorRoot) {
  const { id } = record
  await checkedArchiveSource(site, record, label)
  const copy = await createArchiveFolder(destinationRoot)
  const destination = path.join(copy, ...id.split("/"))
  await mkdir(path.dirname(destination), { recursive: true })
  const current = await checkedArchiveSource(site, record, label)
  try {
    await rename(current.full, destination)
  } catch (error) {
    if (error.code !== "EXDEV") throw error
    // Another drive needs a copy before the source can be removed.
    await writeFile(destination, current.buffer, { flag: "wx", flush: true })
    await checkedArchiveSource(site, record, label)
    await unlink(current.full)
  }
  return { archivedPath: destination }
}

export async function archiveEntries(site, records, label, destinationRoot = editorRoot) {
  const sources = await Promise.all(records.map(record => checkedArchiveSource(site, record, label)))
  const archiveFolder = await createArchiveFolder(destinationRoot)
  // Copy every edition before removing any source file.
  for (const entry of sources) {
    const destination = path.join(archiveFolder, ...entry.name.split("/"))
    await mkdir(path.dirname(destination), { recursive: true })
    await writeFile(destination, entry.buffer, { flag: "wx", flush: true })
  }
  const removed = []
  try {
    for (const record of records) {
      const entry = await checkedArchiveSource(site, record, label)
      await unlink(entry.full)
      removed.push(entry)
    }
  } catch (error) {
    const rollback = await Promise.allSettled(removed.map(entry => replaceFile(entry.full, entry.buffer, true)))
    if (rollback.some(result => result.status === "rejected")) {
      throw new Problem("未能完整恢复原位置，所有版本可在此目录找回：" + archiveFolder, 409)
    }
    throw error
  }
  return { archiveFolder }
}

async function replaceFile(target, data, isNew = false) {
  const temporary = path.join(path.dirname(target), "." + randomUUID() + ".editor-tmp")
  await writeFile(temporary, data, { flag: "wx" })
  try {
    if (isNew) {
      const { link } = await import("node:fs/promises")
      await link(temporary, target)
    } else {
      await rename(temporary, target)
    }
  } finally {
    await unlink(temporary).catch(error => {
      if (error.code !== "ENOENT") throw error
    })
  }
}

export async function writeEntries(site, edits) {
  const prepared = []
  const seen = new Set()
  for (const edit of edits) {
    if (!isManaged(edit.name) || seen.has(edit.name)) throw new Problem("文件不在可编辑范围内")
    seen.add(edit.name)
    const old = await readEntry(site, edit.name, true)
    if (old.version !== edit.version) throw new Problem("文件已在外部修改，请重新加载：" + edit.name, 409)
    const data = Buffer.isBuffer(edit.data) ? edit.data : Buffer.from(edit.data)
    if (!old.buffer?.equals(data)) prepared.push({ ...old, data })
  }
  const completed = []
  try {
    for (const edit of prepared) {
      await mkdir(path.dirname(edit.full), { recursive: true })
      const current = await readEntry(site, edit.name, true)
      if (current.version !== edit.version) throw new Problem("文件已在外部修改：" + edit.name, 409)
      await replaceFile(edit.full, edit.data, edit.version === null)
      completed.push(edit)
    }
  } catch (error) {
    for (const edit of completed.reverse()) {
      const current = await readEntry(site, edit.name, true).catch(() => null)
      if (current?.version !== revision(edit.data)) continue
      if (edit.buffer) await replaceFile(edit.full, edit.buffer)
      else await unlink(edit.full)
    }
    throw error
  }
  return Object.fromEntries(edits.map(edit => [edit.name, revision(edit.data)]))
}

export function dateIsValid(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const parsed = new Date(value + "T00:00:00Z")
  return Number.isFinite(parsed.valueOf()) && parsed.toISOString().startsWith(value + "T")
}

export function safeLink(value, label = "链接") {
  if (typeof value !== "string" || !value.trim() || /[\u0000-\u001f\\]/.test(value)) throw new Problem(label + "不能为空")
  if (value.startsWith("/") && !value.startsWith("//") || value.startsWith("#")) return
  try {
    const url = new URL(value)
    if (["https:", "http:", "mailto:"].includes(url.protocol)) return
  } catch {}
  throw new Problem(label + "请使用站内路径、锚点或 HTTP(S) 地址")
}

export function withSourceStyle(original, updated) {
  const normalized = updated.replace(/\r\n/g, "\n")
  return original.includes("\r\n") ? normalized.replace(/\n/g, "\r\n") : normalized
}
