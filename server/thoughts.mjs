import { randomUUID } from "node:crypto"
import { isMap, parseDocument } from "yaml"
import { archiveEntries, archiveEntry, dateIsValid, isThought, Problem, readEntry, revision, scanEntries, thoughtsDir, withSourceStyle, writeEntries } from "./files.mjs"
import { defaultLanguage } from "./settings.mjs"

const route = "src/pages/[lang]/thoughts.astro"
const frontmatter = /^(?:\uFEFF)?---[ \t]*\r?\n([\s\S]*?)^---[ \t]*(?:\r?\n|$)/m

function parseThought(text) {
  const hasFrontmatter = /^(?:\uFEFF)?---[ \t]*\r?\n/.test(text)
  const front = hasFrontmatter ? frontmatter.exec(text) : null
  if (hasFrontmatter && !front) throw new Problem("偶得的 YAML 文件头格式无效")
  const yaml = parseDocument(front?.[1] || "{}")
  if (yaml.errors.length || !isMap(yaml.contents)) throw new Problem("偶得的 YAML 文件头格式无效")
  return { yaml, data: yaml.toJS({ maxAliasCount: 40 }), body: text.slice(front?.[0].length ?? 0) }
}

function thoughtKey(id, data) {
  return data.translationKey ?? id.slice(thoughtsDir.length + 1).replace(/\.md$/i, "")
}

function describeThought(entry, { data, body }) {
  return {
    id: entry.name, key: thoughtKey(entry.name, data), version: entry.version, body,
    title: data.title ?? "", lang: data.lang ?? "zh",
    published: data.published ?? "", tags: data.tags ?? [], draft: data.draft === true,
  }
}

export async function getThought(site, id) {
  if (!isThought(id)) throw new Problem("无效的偶得路径")
  const entry = await readEntry(site, id)
  return describeThought(entry, parseThought(entry.text))
}

export async function listThoughts(site) {
  const supported = (await readEntry(site, route, true)).version !== null
  const lang = await defaultLanguage(site)
  if (!supported) return { supported, lang, entries: [] }
  const names = await scanEntries(site, thoughtsDir, isThought).catch(error => {
    if (error.code === "ENOENT") return []
    throw error
  })
  const entries = await Promise.all(names.map(async id => {
    const { body, ...summary } = await getThought(site, id)
    return { ...summary, excerpt: body.trim().replace(/\s+/g, " ").slice(0, 80) }
  }))
  entries.sort((a, b) => String(b.published).localeCompare(String(a.published)) || a.id.localeCompare(b.id))
  return { supported, lang, entries }
}

export async function saveThought(site, { id, version, from, fromVersion, title, lang, published, tags, draft, body }) {
  if (id != null && !isThought(id)) throw new Problem("无效的偶得路径")
  if (typeof title !== "string" || typeof body !== "string" ||
      !["en", "zh"].includes(lang) || !dateIsValid(published) ||
      typeof draft !== "boolean" || !Array.isArray(tags) || tags.some(tag => typeof tag !== "string")) {
    throw new Problem("请填写偶得的语言、日期及有效内容")
  }
  if (!draft && !title.trim() && !body.trim()) throw new Problem("公开的偶得至少需要标题或正文")
  const { supported, entries } = await listThoughts(site)
  if (!supported) throw new Problem("请先更新站点，启用偶得页面", 409)
  let translationKey
  if (from != null) {
    if (id != null || !isThought(from)) throw new Problem("无效的偶得原文路径")
    const original = await getThought(site, from)
    if (original.version !== fromVersion) throw new Problem("原文已在外部修改，请重新加载", 409)
    if (original.lang === lang) throw new Problem("请添加另一种语言的版本")
    translationKey = original.key
  }
  const fileId = translationKey === undefined ? "local-" + randomUUID()
    : "edition-" + revision(JSON.stringify([translationKey, lang])).slice(0, 32)
  const target = id ?? thoughtsDir + "/" + fileId + ".md"
  const entry = await readEntry(site, target, id == null)
  const { yaml, data } = parseThought(entry.text)
  const key = translationKey ?? thoughtKey(target, data)
  if (entries.some(item => item.id !== id && item.key === key && item.lang === lang)) {
    throw new Problem("这条偶得已经有相同语言的版本", 409)
  }
  if (entry.version !== version) throw new Problem("偶得已在外部修改，请重新加载", 409)
  if (translationKey !== undefined) yaml.set("translationKey", translationKey)
  if (title.trim()) yaml.set("title", title.trim())
  else yaml.delete("title")
  yaml.set("published", published)
  yaml.set("lang", lang)
  yaml.set("tags", [...new Set(tags.map(tag => tag.trim()).filter(Boolean))])
  yaml.set("draft", draft)
  const prefix = entry.text.startsWith("\uFEFF") ? "\uFEFF" : ""
  const source = prefix + "---\n" + yaml.toString({ lineWidth: 0 }) + "---\n" + body
  await writeEntries(site, [{ name: target, version, data: withSourceStyle(entry.text, source) }])
  return getThought(site, target)
}

export async function deleteThought(site, { id, version }, destinationRoot) {
  if (!isThought(id) || typeof version !== "string") throw new Problem("无效的偶得路径或版本")
  return archiveEntry(site, { id, version }, "偶得", destinationRoot)
}

export async function deleteThoughtGroup(site, { editions }, destinationRoot) {
  if (!Array.isArray(editions) || editions.length !== 2 ||
      editions.some(edition => !isThought(edition?.id) || typeof edition.version !== "string") ||
      editions[0].id === editions[1].id) {
    throw new Problem("请选择一条有两个版本的偶得")
  }
  const { entries } = await listThoughts(site)
  const first = entries.find(entry => entry.id === editions[0].id)
  const group = first ? entries.filter(entry => entry.key === first.key) : []
  if (group.length !== editions.length || editions.some(edition =>
    !group.some(entry => entry.id === edition.id && entry.version === edition.version))) {
    throw new Problem("偶得的版本已变化，请重新加载后再删除", 409)
  }
  return archiveEntries(site, editions, "偶得", destinationRoot)
}
