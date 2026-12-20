import path from "node:path"
import { parseDocument, isMap } from "yaml"
import { slug } from "github-slugger"
import { archiveEntry, dateIsValid, isPost, postsDir, Problem, readEntry, scanPosts, withSourceStyle, writeEntries } from "./files.mjs"
import { defaultLanguage } from "./settings.mjs"

const fields = ["title", "published", "updated", "lang", "translationKey", "description", "image", "category", "tags", "draft", "pinned"]
const keyPattern = /^[\p{L}\p{N}_-]+(?:\/[\p{L}\p{N}_-]+)*$/u
const separator = /^(?:\uFEFF)?---[ \t]*\r?\n([\s\S]*?)^---[ \t]*(?:\r?\n|$)/m

function parsePost(text) {
  const startsWithFrontmatter = /^(?:\uFEFF)?---[ \t]*\r?\n/.test(text)
  const front = startsWithFrontmatter ? separator.exec(text) : null
  if (startsWithFrontmatter && !front) {
    throw new Problem("文章的 YAML 文件头格式无效")
  }
  const yaml = parseDocument(front?.[1] ?? "{}\n")
  if (yaml.errors.length || yaml.contents !== null && !isMap(yaml.contents)) throw new Problem("文章的 YAML 必须是键值对象")
  return {
    yaml,
    data: yaml.toJS({ maxAliasCount: 40 }) ?? {},
    front,
    body: text.slice(front?.[0].length ?? 0),
  }
}

function identifier(name, data) {
  return data.translationKey || data.slug || name.slice(postsDir.length + 1).replace(/\.mdx?$/i, "")
    .split("/").map(part => slug(part)).join("/").replace(/\/index$/, "")
}

function summary(entry, parsed, defaultLang) {
  const data = parsed.data
  const lang = typeof data.lang === "string" && data.lang ? data.lang.toLowerCase().split("-")[0] : defaultLang
  if (!["en", "zh"].includes(lang)) throw new Problem("文章语言必须是英文或中文：" + entry.name)
  return {
    id: entry.name, version: entry.version, key: identifier(entry.name, data), lang,
    title: data.title || "", published: data.published || "", draft: data.draft === true,
    encrypted: data.encrypted === true,
  }
}

function postDateIsValid(value) {
  return dateIsValid(value) || typeof value === "string" && /^\d{4}-\d{2}-\d{2}T/.test(value) &&
    dateIsValid(value.slice(0, 10)) && Number.isFinite(Date.parse(value))
}

function basicValidation(meta) {
  if (typeof meta.title !== "string" || !meta.title.trim()) throw new Problem("文章标题不能为空")
  if (!postDateIsValid(meta.published)) throw new Problem("发布日期必须是有效的 YYYY-MM-DD")
  if (meta.updated && (!postDateIsValid(meta.updated) || Date.parse(meta.updated) < Date.parse(meta.published))) throw new Problem("更新日期不能早于发布日期")
  if (meta.lang && (typeof meta.lang !== "string" || !/^(en|zh)(?:-[a-z0-9]+)*$/i.test(meta.lang))) throw new Problem("文章语言必须是英文或中文")
  if (meta.translationKey && (typeof meta.translationKey !== "string" || !keyPattern.test(meta.translationKey))) throw new Problem("文章标识只能包含字母、数字、短横线、下划线或路径分隔符")
  for (const name of ["draft", "pinned"]) if (meta[name] !== undefined && typeof meta[name] !== "boolean") throw new Problem("文章状态格式无效")
  for (const name of ["description", "image", "category"]) if (meta[name] != null && typeof meta[name] !== "string") throw new Problem("文章字段格式无效：" + name)
  if (meta.tags !== undefined && (!Array.isArray(meta.tags) || meta.tags.some(value => typeof value !== "string"))) throw new Problem("标签必须是文字列表")
}

function encodePost(original, patch, body) {
  const parsed = parsePost(original)
  let changed = false
  for (const name of fields) {
    if (!(name in patch)) continue
    const value = patch[name]
    if (value === null && name !== "category") {
      if (parsed.yaml.delete(name)) changed = true
    } else if (JSON.stringify(value) !== JSON.stringify(parsed.data[name])) {
      parsed.yaml.set(name, value)
      changed = true
    }
  }
  const next = parsed.yaml.toJS({ maxAliasCount: 40 }) ?? {}
  basicValidation(next)
  const prefix = changed || !parsed.front
    ? (original.startsWith("\uFEFF") ? "\uFEFF" : "") + "---\n" + parsed.yaml.toString({ lineWidth: 0 }) + "---\n"
    : parsed.front[0]
  return withSourceStyle(original, prefix + (body ?? parsed.body))
}

export async function listPosts(site) {
  const lang = await defaultLanguage(site)
  const posts = await Promise.all((await scanPosts(site)).map(async name => {
    const entry = await readEntry(site, name)
    return summary(entry, parsePost(entry.text), lang)
  }))
  return posts.sort((a, b) => String(b.published).localeCompare(String(a.published)) || a.id.localeCompare(b.id))
}

export async function getPost(site, name) {
  if (!isPost(name)) throw new Problem("无效的文章路径")
  const entry = await readEntry(site, name)
  const parsed = parsePost(entry.text)
  return {
    ...summary(entry, parsed, await defaultLanguage(site)),
    meta: Object.fromEntries(fields.filter(key => key in parsed.data).map(key => [key, parsed.data[key]])),
    body: parsed.body,
  }
}

function ensureUnique(items, candidate) {
  if (items.some(post => post.id !== candidate.id && post.key === candidate.key && post.lang === candidate.lang)) {
    throw new Problem("这个文章标识已经有相同语言的版本", 409)
  }
}

export async function savePost(site, { id, version, meta, body }) {
  if (!isPost(id) || !meta || typeof meta !== "object" || typeof body !== "string") throw new Problem("无效的文章内容")
  const entry = await readEntry(site, id)
  if (entry.version !== version) throw new Problem("文章已在外部修改，请重新加载", 409)
  const text = encodePost(entry.text, meta, body)
  const candidate = summary(entry, parsePost(text), await defaultLanguage(site))
  ensureUnique(await listPosts(site), candidate)
  await writeEntries(site, [{ name: id, version, data: text }])
  return getPost(site, id)
}

export async function deletePost(site, { id, version }, destinationRoot) {
  if (!isPost(id) || typeof version !== "string") throw new Problem("无效的文章路径或版本")
  return archiveEntry(site, { id, version }, "文章", destinationRoot)
}

export async function createPost(site, { key, lang, title, published, from, version }) {
  if (typeof title !== "string" || !title.trim() || !dateIsValid(published) || !["en", "zh"].includes(lang)) {
    throw new Problem("请输入标题、语言和有效发布日期")
  }
  const edits = []
  let id
  if (from) {
    if (!isPost(from)) throw new Problem("无效的原文路径")
    const original = await readEntry(site, from)
    if (original.version !== version) throw new Problem("原文已修改，请重新加载", 409)
    const parsed = parsePost(original.text)
    const originalSummary = summary(original, parsed, await defaultLanguage(site))
    if (lang === originalSummary.lang) throw new Problem("请添加另一种语言")
    key = originalSummary.key
    const filename = path.posix.basename(from).replace(/(?:\.(?:en|zh))?\.mdx?$/i, "")
    id = path.posix.join(path.posix.dirname(from), filename + "." + lang + ".md")
    if (!parsed.data.translationKey) {
      edits.push({ name: from, version, data: encodePost(original.text, { translationKey: key }) })
    }
  } else {
    if (typeof key !== "string") throw new Problem("请输入文章网址标识")
    key = key.trim()
    id = postsDir + "/" + key + "." + lang + ".md"
  }
  if (typeof key !== "string" || !keyPattern.test(key)) throw new Problem("文章网址标识无效")
  ensureUnique(await listPosts(site), { key, id: "", lang })
  const text = encodePost("", { title: title.trim(), lang, published, translationKey: key, draft: true }, "\n")
  edits.push({ name: id, version: null, data: text })
  await writeEntries(site, edits)
  return getPost(site, id)
}
