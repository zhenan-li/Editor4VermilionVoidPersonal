import { createServer } from "node:http"
import { randomBytes, randomUUID } from "node:crypto"
import { readFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { buildSite, isPublishing, publishPlan, startPublish, startPreview, stopPreview } from "./commands.mjs"
import { mediaDir, openSite, Problem, writeEntries } from "./files.mjs"
import { createPost, deletePost, getPost, listPosts, savePost } from "./posts.mjs"
import { getJourney, getSettings, saveJourney, saveSettings } from "./settings.mjs"
import { deleteThought, deleteThoughtGroup, getThought, listThoughts, saveThought } from "./thoughts.mjs"

const dist = fileURLToPath(new URL("../dist/", import.meta.url))
const assetTypes = { ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2" }
const sessionKey = randomBytes(32).toString("hex")
const port = Number(process.env.EDITOR_PORT || 4310)
const editorRevision = process.env.EDITOR_REVISION
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid EDITOR_PORT")
let activeSite = null
let busy = false

function json(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" })
  res.end(JSON.stringify(body))
}

async function payload(req) {
  if (req.method === "GET") return {}
  if (!req.headers["content-type"]?.startsWith("application/json")) throw new Problem("需要 JSON 请求", 415)
  const chunks = []
  let bytes = 0
  for await (const chunk of req) {
    bytes += chunk.length
    if (bytes > 12 * 1024 * 1024) throw new Problem("文件太大", 413)
    chunks.push(chunk)
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")) }
  catch { throw new Problem("无效的 JSON") }
}

function imageType(bytes) {
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "png"
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return "jpg"
  if (/^GIF8[79]a$/.test(bytes.toString("ascii", 0, 6))) return "gif"
  if (bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP") return "webp"
  if (bytes.toString("ascii", 4, 12) === "ftypavif") return "avif"
  throw new Problem("请选择 PNG、JPEG、GIF、WebP 或 AVIF 图片")
}

async function upload(site, value) {
  if (typeof value.data !== "string" || !/^[A-Za-z0-9+/]+=*$/.test(value.data)) throw new Problem("图片数据无效")
  const bytes = Buffer.from(value.data, "base64")
  if (bytes.length > 8 * 1024 * 1024) throw new Problem("图片不能超过 8 MB")
  const filename = "image-" + randomUUID() + "." + imageType(bytes)
  await writeEntries(site, [{ name: mediaDir + "/" + filename, version: null, data: bytes }])
  return { href: "/editor-media/" + filename }
}

const endpoints = {
  "GET /api/posts": site => listPosts(site),
  "GET /api/post": (site, query) => getPost(site, query.get("id")),
  "POST /api/posts": (site, _, body) => createPost(site, body),
  "PUT /api/post": (site, _, body) => savePost(site, body),
  "DELETE /api/post": (site, _, body) => deletePost(site, body),
  "GET /api/thoughts": site => listThoughts(site),
  "DELETE /api/thoughts": (site, _, body) => deleteThoughtGroup(site, body),
  "GET /api/thought": (site, query) => getThought(site, query.get("id")),
  "PUT /api/thought": (site, _, body) => saveThought(site, body),
  "DELETE /api/thought": (site, _, body) => deleteThought(site, body),
  "GET /api/journey": site => getJourney(site),
  "PUT /api/journey": (site, _, body) => saveJourney(site, body),
  "GET /api/settings": site => getSettings(site),
  "PUT /api/settings": (site, _, body) => saveSettings(site, body),
  "POST /api/media": (site, _, body) => upload(site, body),
  "POST /api/preview": site => startPreview(site),
  "POST /api/build": site => buildSite(site),
  "GET /api/publish": site => publishPlan(site),
  "POST /api/publish": (site, _, body) => startPublish(site, body),
}

async function handle(req, res) {
  res.setHeader("Cache-Control", "no-store")
  res.setHeader("X-Content-Type-Options", "nosniff")
  res.setHeader("X-Frame-Options", "DENY")
  res.setHeader("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'")
  const host = "127.0.0.1:" + port
  const origin = "http://" + host
  if (req.headers.host !== host || req.headers.origin && req.headers.origin !== origin) throw new Problem("只能从本机编辑器访问", 403)
  const url = new URL(req.url, origin)
  if (url.pathname.startsWith("/api/")) {
    if (req.headers.authorization !== "Bearer " + sessionKey) throw new Problem("请刷新编辑器以恢复会话", 401)
    const key = req.method + " " + url.pathname
    if (key === "GET /api/publish/job") return json(res, 200, { job: activeSite?.publishJob ?? null })
    if (isPublishing(activeSite) && ["/api/site", "/api/build", "/api/publish"].includes(url.pathname) && key !== "GET /api/site") {
      throw new Problem("后台发布正在进行，请等本次发布完成", 409)
    }
    if (busy) throw new Problem("另一项操作正在进行，请稍后再试", 409)
    busy = true
    try {
      if (key === "GET /api/site") return json(res, 200, { root: activeSite?.root ?? "" })
      if (key === "DELETE /api/site") {
        stopPreview(activeSite)
        activeSite = null
        return json(res, 200, { root: "" })
      }
      if (key === "POST /api/site") {
        const value = await payload(req)
        const site = await openSite(value.folder)
        if (activeSite?.root !== site.root) {
          stopPreview(activeSite)
          activeSite = site
        }
        return json(res, 200, { root: activeSite.root })
      }
      if (!Object.hasOwn(endpoints, key)) throw new Problem("没有这个操作", 404)
      if (!activeSite) throw new Problem("请先打开本地网站文件夹", 409)
      const result = await endpoints[key](activeSite, url.searchParams, await payload(req))
      return json(res, key === "POST /api/publish" ? 202 : 200, result)
    } finally { busy = false }
  }
  if (req.method !== "GET") throw new Problem("没有这个操作", 404)
  if (url.pathname === "/") {
    const body = await readFile(path.join(dist, "index.html"), "utf8").catch(() => {
      throw new Problem("请先在编辑器仓库运行 pnpm build", 503)
    })
    if (editorRevision) res.setHeader("X-Editor-Revision", editorRevision)
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
    return res.end(body.replace("</head>", '<meta name="editor-token" content="' + sessionKey + '"></head>'))
  }
  if (!/^\/assets\/[a-zA-Z0-9_.-]+$/.test(url.pathname)) throw new Problem("资源不存在", 404)
  const asset = path.join(dist, url.pathname.slice(1))
  const data = await readFile(asset).catch(() => { throw new Problem("资源不存在", 404) })
  res.writeHead(200, { "Content-Type": assetTypes[path.extname(asset)] || "application/octet-stream" })
  res.end(data)
}

const server = createServer((req, res) => handle(req, res).catch(error => {
  if (res.headersSent) return res.destroy()
  const status = error.status || (error.code === "ENOENT" ? 404 : 500)
  if (status === 500) console.error(error)
  json(res, status, { error: error.message })
}))
server.listen(port, "127.0.0.1", () => console.log("VermilionVoid Editor · http://127.0.0.1:" + port))
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => {
  stopPreview(activeSite)
  server.close(() => process.exit(0))
})
