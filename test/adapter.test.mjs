import test from "node:test"
import assert from "node:assert/strict"
import { mkdir, mkdtemp, readFile, writeFile, rm, symlink } from "node:fs/promises"
import path from "node:path"
import { tmpdir } from "node:os"
import { isManaged, openSite, writeEntries, mediaDir } from "../server/files.mjs"
import { createPost, deletePost, getPost, listPosts, savePost } from "../server/posts.mjs"
import { getJourney, getSettings, saveJourney, saveSettings } from "../server/settings.mjs"
import { deleteThought, deleteThoughtGroup, getThought, listThoughts, saveThought } from "../server/thoughts.mjs"

const sample = {
  "package.json": '{"dependencies":{"astro":"7.3.1"}}',
  "src/content.config.ts": '"./src/content/posts"; translationKey;',
  "src/data/languages.ts": 'export const defaultLocale: string = "en"\nexport const siteName = { en:"Site", zh:"网站" }\nexport const siteDescription = { en:"Words", zh:"文字" }\n',
  "src/data/profile.ts": 'export const profile = { name:"", bio:"", avatar:"", email:"", links:[] }\n',
  "src/data/site-settings.ts": 'export const homeHeadingSize = 100\nexport const homeIntroSize = 100\nexport const articleTitleSize = 100\nexport const articleBodySize = 100\nexport const rssSources = { en:"", zh:"" }\nexport const themeUrl = "https://example.org/theme"\nexport const commentsEnabled = true\nexport const commentsApiUrl = ""\nexport const commentsCssUrl = ""\n',
  "src/data/navigation.ts": 'const pages = [{ path:"/cv/", en:"CV", zh:"简历" }]\n',
  "src/data/projects.ts": 'export const projects = []\n',
  "src/data/journey.json": "[]\n",
  "src/lib/ui.ts": 'const english = { "浏览文章":"Browse posts", "查看项目":"Explore projects" } as const\n',
  "src/components/hero.tsx": 'const headings = {en:["Writing"], zh:["文章"]}\nexport const Hero = ({ lang }) => <><a href="#home-main">{msg(lang, "浏览文章")}</a><a href={"/" + lang + "/projects/"}>{msg(lang, "查看项目")}</a></>\n',
  "vercel.json": '{"redirects":[{"source":"/","has":[{"type":"cookie","key":"site_lang","value":"en"}],"destination":"/en/","permanent":false},{"source":"/","has":[{"type":"header","key":"x-vercel-ip-country","value":"(CN|HK)"}],"destination":"/zh/","permanent":false}]}\n',
  "src/content/posts/One Article.md": '---\r\n# keep this comment\r\ntitle: Original\r\npublished: 2026-11-25T03:05:00Z\r\nlegacy: preserve-me\r\n---\r\n\r\n# Source\r\n',
}

async function fixture(t, files = sample) {
  const root = await mkdtemp(path.join(tmpdir(), "vv-editor-test-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  for (const [file, source] of Object.entries(files)) {
    const target = path.join(root, file)
    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(target, source)
  }
  return openSite(root)
}
const original = "src/content/posts/One Article.md"

test("the editor saves, edits and archives local thoughts independently of synced notes", async t => {
  const synced = "src/content/thoughts/synced.md"
  const legacy = "---\npublished: 2026-11-25T03:05:00+08:00\n---\nSynced note\n"
  const site = await fixture(t, { ...sample, ["src/pages/[lang]/thoughts.astro"]: "", [synced]: legacy })
  const editor = await mkdtemp(path.join(tmpdir(), "vv-editor-thought-archive-"))
  t.after(() => rm(editor, { recursive: true, force: true }))
  assert.deepEqual(await listThoughts(site), { supported: true, lang: "en", entries: [] })

  const thought = await saveThought(site, {
    id: null, version: null, title: "", body: "**Short note**\n", lang: "en",
    published: "2026-11-25", draft: true, tags: ["idea", "idea"],
  })
  assert.match(thought.id, /^src\/content\/thoughts-local\/local-.*\.md$/)
  assert.equal(isManaged(thought.id), true)
  assert.equal(isManaged(synced), false)
  assert.deepEqual(thought.tags, ["idea"])
  assert.equal(thought.draft, true)
  const published = await saveThought(site, { ...thought, draft: false })
  assert.equal(published.id, thought.id)
  assert.equal((await getThought(site, thought.id)).body, "**Short note**\n")
  assert.equal((await listThoughts(site)).entries[0].draft, false)
  await assert.rejects(saveThought(site, thought), error => error.status === 409)
  await assert.rejects(saveThought(site, { ...published, id: synced }), /无效的偶得路径/)
  await assert.rejects(deleteThought(site, thought, editor), error => error.status === 409)

  const { archivedPath } = await deleteThought(site, published, editor)
  assert.match(await readFile(archivedPath, "utf8"), /\*\*Short note\*\*/)
  assert.deepEqual((await listThoughts(site)).entries, [])
  assert.equal(await readFile(path.join(site.root, synced), "utf8"), legacy)
  assert.equal((await listThoughts(await fixture(t))).supported, false)
})

test("body-only changes preserve original frontmatter and CRLF, and stale saves fail", async t => {
  const site = await fixture(t)
  const post = await getPost(site, original)
  assert.equal(post.key, "one-article")
  assert.equal(post.lang, "en")
  const result = await savePost(site, { ...post, meta: {}, body: "\n# New body\n" })
  const raw = await readFile(path.join(site.root, original), "utf8")
  assert.equal(raw, sample[original].replace("# Source", "# New body"))
  assert.equal(result.published, "2026-11-25T03:05:00Z")
  await assert.rejects(savePost(site, { ...post, meta: {} }), error => error.status === 409)
})

test("thought translations share the legacy note key and can be published and archived independently", async t => {
  const originalId = "src/content/thoughts-local/local-original.md"
  const originalSource = "---\r\npublished: 2026-12-01\r\nlang: zh\r\n---\r\n中文原文\r\n"
  const site = await fixture(t, { ...sample, ["src/pages/[lang]/thoughts.astro"]: "", [originalId]: originalSource })
  const archive = await mkdtemp(path.join(tmpdir(), "vv-editor-thought-editions-"))
  t.after(() => rm(archive, { recursive: true, force: true }))
  const source = await getThought(site, originalId)
  const newEdition = {
    id: null, version: null, from: source.id, fromVersion: source.version,
    title: "Translation", body: "English edition", lang: "en",
    published: source.published, draft: true, tags: [],
  }

  await assert.rejects(saveThought(site, { ...newEdition, fromVersion: "stale" }), error => error.status === 409)
  await assert.rejects(saveThought(site, { ...newEdition, lang: "zh" }), /另一种语言/)
  const translated = await saveThought(site, newEdition)
  assert.equal(translated.key, "local-original")
  assert.notEqual(translated.id, source.id)
  assert.equal(translated.draft, true)
  assert.equal(await readFile(path.join(site.root, originalId), "utf8"), originalSource)
  assert.match(await readFile(path.join(site.root, translated.id), "utf8"), /translationKey: local-original/)
  await assert.rejects(saveThought(site, newEdition), error => error.status === 409)
  await assert.rejects(saveThought(site, { ...source, lang: "en" }), error => error.status === 409)

  const published = await saveThought(site, { ...translated, draft: false })
  const { entries } = await listThoughts(site)
  assert.deepEqual(entries.map(({ key, lang }) => [key, lang]).sort(), [["local-original", "en"], ["local-original", "zh"]])
  assert.equal(published.draft, false)
  await deleteThought(site, published, archive)
  assert.equal((await listThoughts(site)).entries[0].id, source.id)
  assert.equal(await readFile(path.join(site.root, originalId), "utf8"), originalSource)
})

test("create bilingual edition without changing the existing article URL or custom metadata", async t => {
  const site = await fixture(t)
  const post = await getPost(site, original)
  const newPost = await createPost(site, { from: original, version: post.version, lang: "zh", title: "现有文章中文版", published: "2026-11-25" })
  assert.equal(newPost.key, post.key)
  assert.equal(newPost.draft, true)
  assert.match(await readFile(path.join(site.root, original), "utf8"), /legacy: preserve-me/)
  await assert.rejects(createPost(site, { from: original, version: (await getPost(site, original)).version, lang: "zh", title: "重复", published: "2026-11-25" }), /相同语言/)
  assert.deepEqual((await listPosts(site)).map(item => item.lang).sort(), ["en", "zh"])
})

test("deleting a whole thought checks both versions and archives them together", async t => {
  const originalId = "src/content/thoughts-local/original.md"
  const otherId = "src/content/thoughts-local/unrelated.md"
  const originalSource = "---\npublished: 2026-12-01\nlang: zh\n---\n原文\n"
  const site = await fixture(t, {
    ...sample, ["src/pages/[lang]/thoughts.astro"]: "",
    [originalId]: originalSource, [otherId]: originalSource,
  })
  const archive = await mkdtemp(path.join(tmpdir(), "vv-editor-thought-group-"))
  t.after(() => rm(archive, { recursive: true, force: true }))
  const original = await getThought(site, originalId)
  const other = await getThought(site, otherId)
  const translated = await saveThought(site, {
    id: null, version: null, from: original.id, fromVersion: original.version,
    published: original.published, lang: "en", title: "", tags: [], draft: true, body: "Translation\n",
  })
  const translatedSource = await readFile(path.join(site.root, translated.id), "utf8")
  await assert.rejects(deleteThoughtGroup(site, { editions: [original, { ...translated, version: "stale" }] }, archive),
    error => error.status === 409)
  await assert.rejects(deleteThoughtGroup(site, { editions: [original, other] }, archive), error => error.status === 409)
  assert.equal((await listThoughts(site)).entries.length, 3)

  const { archiveFolder } = await deleteThoughtGroup(site, { editions: [original, translated] }, archive)
  assert.equal(await readFile(path.join(archiveFolder, originalId), "utf8"), originalSource)
  assert.equal(await readFile(path.join(archiveFolder, translated.id), "utf8"), translatedSource)
  assert.deepEqual((await listThoughts(site)).entries.map(note => note.id), [otherId])
})

test("deleting a post moves original bytes to the editor archive and keeps the other edition", async t => {
  const site = await fixture(t)
  const editor = await mkdtemp(path.join(tmpdir(), "vv-editor-archive-"))
  t.after(() => rm(editor, { recursive: true, force: true }))
  const initial = await getPost(site, original)
  const translation = await createPost(site, { from: original, version: initial.version, lang: "zh", title: "中文版", published: "2026-11-25" })
  const raw = await readFile(path.join(site.root, original))

  await assert.rejects(deletePost(site, initial, editor), error => error.status === 409)
  await assert.rejects(deletePost(site, { id: "src/content/posts/../test.md", version: initial.version }, editor), /路径/)
  assert.deepEqual(await readFile(path.join(site.root, original)), raw)

  const post = await getPost(site, original)
  const { archivedPath } = await deletePost(site, post, editor)
  const relative = path.relative(editor, archivedPath).split(path.sep)
  assert.equal(relative[0], "删除的文章")
  assert.equal(relative.slice(2).join("/"), original)
  assert.deepEqual(await readFile(archivedPath), raw)
  await assert.rejects(getPost(site, original), { code: "ENOENT" })
  assert.deepEqual((await listPosts(site)).map(item => item.id), [translation.id])
})

test("homepage text, profile, nav, projects and region rules round-trip through existing files", async t => {
  const site = await fixture(t)
  const settings = await getSettings(site)
  assert.deepEqual(settings.unsupported, [])
  const values = {
    name: { en: "New Site", zh: "新版网站" },
    headlines: { en: ["New heading"], zh: ["新标题"] },
    browseText: { en: "Read", zh: "开始阅读" },
    projectsText: { en: "Projects", zh: "做过的项目" },
    bio: { zh: "站主简介" },
    email: "writer+blog@example.org",
    homeHeadingSize: 80,
    homeIntroSize: 110,
    articleTitleSize: 90,
    articleBodySize: 120,
    rssSources: { en: "https://example.org/english.xml", zh: "/feeds/cn.xml" },
    themeUrl: "https://example.org/fork",
    commentsEnabled: false,
    commentsApiUrl: "https://comments.example.org",
    commentsCssUrl: "/cwd-custom.css",
    social: [{ type: "github", name: "GitHub", url: "https://github.com/example" }],
    nav: [{ en: "Repo", zh: "源码", path: "https://github.com/example" }],
    projects: [{ id: "one", title: "One", description: "Example project", url: "https://example.org" }],
    geo: { enabled: true, regions: ["US", "SG"] },
  }
  const saved = await saveSettings(site, { values, versions: settings.versions })
  for (const key of Object.keys(values)) assert.deepEqual(saved.values[key], values[key])
  await assert.rejects(saveSettings(site, { values: { articleBodySize: 250 }, versions: saved.versions }), /字号/)
  await assert.rejects(saveSettings(site, { values: { email: "missing-domain" }, versions: saved.versions }), /邮箱/)
  await assert.rejects(saveSettings(site, { values: { commentsApiUrl: "https://comments.example.org/api" }, versions: saved.versions }), /\/api/)
  await assert.rejects(saveSettings(site, { values: { rssSources: { en: "mailto:test@example.org", zh: "" } }, versions: saved.versions }), /RSS/)
  const hero = await readFile(path.join(site.root, "src/components/hero.tsx"), "utf8")
  assert.ok(hero.includes('href="#home-main"') && hero.includes('开始阅读'))
  const vercel = JSON.parse(await readFile(path.join(site.root, "vercel.json"), "utf8"))
  assert.equal(vercel.redirects[0].has[0].type, "cookie")
  assert.equal(vercel.redirects[1].has[0].value, "(US|SG)")
  await assert.rejects(saveSettings(site, { values: { name: settings.values.name }, versions: settings.versions }), error => error.status === 409)
})

test("earlier templates still open and can save supported fields", async t => {
  const { ["src/data/site-settings.ts"]: _settings, ...files } = sample
  files["src/data/profile.ts"] = files["src/data/profile.ts"].replace(' email:"",', "")
  const site = await fixture(t, files)
  const settings = await getSettings(site)
  assert.equal(settings.versions.siteSettings, null)
  assert.ok(settings.unsupported.includes("email") && settings.unsupported.includes("articleBodySize"))
  const saved = await saveSettings(site, { values: { bio: "New bio" }, versions: settings.versions })
  assert.equal(saved.values.bio, "New bio")
})

test("dynamic settings stay read-only", async t => {
  const site = await fixture(t)
  const file = path.join(site.root, "src/data/profile.ts")
  const text = sample["src/data/profile.ts"].replace('bio:""', 'bio:config.loadBio()')
  await writeFile(file, text)
  const settings = await getSettings(site)
  assert.ok(settings.unsupported.includes("bio"))
  await assert.rejects(saveSettings(site, { values: { bio: "Test" }, versions: settings.versions }), /安全编辑/)
  assert.equal(await readFile(file, "utf8"), text)
})

test("timeline validation and scoped media writes refuse invalid dates and links", async t => {
  const site = await fixture(t)
  const old = await getJourney(site)
  const entry = { id: "entry", date: "2024-02-29", end: "ongoing", title: { en: "Example", zh: "示例" },
    links: [{ label: "Article", href: "/posts/one-article/" }] }
  await assert.rejects(saveJourney(site, { entries: [{ ...entry, date: "2024-02-30" }], version: old.version }), /日期/)
  await assert.rejects(saveJourney(site, { entries: [{ ...entry, links: [{ label: "Bad", href: "javascript:alert(1)" }] }], version: old.version }), /HTTP/)
  assert.deepEqual((await saveJourney(site, { entries: [entry], version: old.version })).entries, [entry])
  await assert.rejects(writeEntries(site, [{ name: "src/content/posts/../../../over.md", data: "bad", version: null }]), /路径/)
  await assert.rejects(writeEntries(site, [{ name: "astro.config.mjs", data: "bad", version: null }]), /编辑范围/)
  const outside = await mkdtemp(path.join(tmpdir(), "vv-editor-outside-"))
  t.after(() => rm(outside, { recursive: true, force: true }))
  await mkdir(path.join(site.root, "public"))
  await symlink(outside, path.join(site.root, mediaDir), process.platform === "win32" ? "junction" : "dir")
  await assert.rejects(writeEntries(site, [{ name: mediaDir + "/bad.png", data: "bad", version: null }]), /符号链接/)
})
