import ts from "typescript"
import { configFiles, dateIsValid, optionalConfigFiles, Problem, readEntry, safeLink, withSourceStyle, writeEntries } from "./files.mjs"

const fontSizeFields = ["homeHeadingSize", "homeIntroSize", "articleTitleSize", "articleBodySize"]

const slots = {
  name: ["languages", "siteName"], description: ["languages", "siteDescription"], locale: ["languages", "defaultLocale"],
  author: ["profile", "profile", "name"], bio: ["profile", "profile", "bio"],
  avatar: ["profile", "profile", "avatar"], email: ["profile", "profile", "email"], social: ["profile", "profile", "links"],
  nav: ["navigation", "pages"], projects: ["projects", "projects"], headlines: ["hero", "headings"],
  ...Object.fromEntries(fontSizeFields.map(name => [name, ["siteSettings", name]])),
  rssSources: ["siteSettings", "rssSources"], themeUrl: ["siteSettings", "themeUrl"],
  commentsEnabled: ["siteSettings", "commentsEnabled"], commentsApiUrl: ["siteSettings", "commentsApiUrl"],
  commentsCssUrl: ["siteSettings", "commentsCssUrl"],
}
const buttons = { browseText: "浏览文章", projectsText: "查看项目" }

function syntax(entry) {
  return ts.createSourceFile(entry.name, entry.text, ts.ScriptTarget.Latest, true)
}

function nameOf(node) {
  return ts.isIdentifier(node) || ts.isStringLiteral(node) ? node.text : undefined
}

function findProperty(object, name) {
  return ts.isObjectLiteralExpression(object) ? object.properties.find(item =>
    ts.isPropertyAssignment(item) && nameOf(item.name) === name) : undefined
}

function variable(source, name, property) {
  const declarations = source.statements.filter(ts.isVariableStatement).flatMap(item => [...item.declarationList.declarations])
  const init = declarations.find(item => nameOf(item.name) === name)?.initializer
  if (!init) return undefined
  const node = ts.isAsExpression(init) || ts.isSatisfiesExpression(init) ? init.expression : init
  return property ? findProperty(node, property)?.initializer : node
}

function asData(node) {
  if (!node) throw new Error("Missing static value")
  if (ts.isStringLiteralLike(node)) return node.text
  if (ts.isNumericLiteral(node)) return Number(node.text)
  if (node.kind === ts.SyntaxKind.TrueKeyword) return true
  if (node.kind === ts.SyntaxKind.FalseKeyword) return false
  if (node.kind === ts.SyntaxKind.NullKeyword) return null
  if (ts.isArrayLiteralExpression(node)) return node.elements.map(asData)
  if (ts.isObjectLiteralExpression(node)) {
    return Object.fromEntries(node.properties.map(item => {
      if (!ts.isPropertyAssignment(item) || nameOf(item.name) === undefined) throw new Error("Non-static property")
      return [nameOf(item.name), asData(item.initializer)]
    }))
  }
  throw new Error("Non-static expression")
}

function buttonSlot(hero, ui, label) {
  let found
  function visit(node) {
    if (ts.isJsxExpression(node) && node.expression) {
      const parent = node.parent
      if (ts.isJsxElement(parent) && parent.openingElement.tagName.getText(hero) === "a") {
        const attrs = parent.openingElement.attributes.properties
        const link = attrs.find(attr => ts.isJsxAttribute(attr) && attr.name.getText(hero) === "href")?.initializer
        const browse = link && ts.isStringLiteral(link) && link.text === "#home-main"
        const projects = link && ts.isJsxExpression(link) && link.getText(hero).includes('"/projects/"')
        if (label === buttons.browseText ? browse : projects) found = node.expression
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(hero)
  if (!found) throw new Error("Missing button")
  if (ts.isConditionalExpression(found) && /^\s*lang\s*===\s*["']zh["']\s*$/.test(found.condition.getText(hero))) {
    return { node: found, value: { zh: asData(found.whenTrue), en: asData(found.whenFalse) } }
  }
  if (ts.isCallExpression(found) && found.expression.getText(hero) === "msg" &&
      found.arguments.length === 2 && asData(found.arguments[1]) === label) {
    return { node: found, value: { zh: label, en: asData(variable(ui, "english", label)) } }
  }
  throw new Error("Non-static button")
}

export async function defaultLanguage(site) {
  const entry = await readEntry(site, configFiles.languages)
  try {
    const value = asData(variable(syntax(entry), "defaultLocale"))
    if (["en", "zh"].includes(value)) return value
  } catch {}
  throw new Problem("无法识别站点的默认语言")
}

function geoConfig(text) {
  const data = JSON.parse(text)
  if (!Array.isArray(data.redirects)) throw new Error("Missing redirects")
  const candidates = data.redirects.filter(rule => rule.source === "/" && rule.has?.some(match =>
    match.type === "header" && match.key.toLowerCase() === "x-vercel-ip-country"))
  if (candidates.length > 1) throw new Error("Multiple geo rules")
  const rule = candidates[0]
  const matcher = rule?.has[0]
  if (rule && (rule.destination !== "/zh/" || rule.permanent !== false || rule.has.length !== 1 ||
    matcher.type !== "header" || !/^(?:[A-Z]{2}|\([A-Z]{2}(?:\|[A-Z]{2})*\))$/.test(matcher.value))) {
    throw new Error("Custom geo rule")
  }
  return {
    data, rule,
    value: { enabled: Boolean(rule), regions: rule ? matcher.value.replace(/[()]/g, "").split("|") : ["CN", "HK", "MO", "TW"] },
  }
}

async function loadSettings(site) {
  const keys = Object.keys(configFiles).filter(key => key !== "journey")
  const entries = Object.fromEntries(await Promise.all(keys.map(async key =>
    [key, await readEntry(site, configFiles[key], optionalConfigFiles.has(key))])))
  const sources = Object.fromEntries(keys.filter(key => key !== "vercel").map(key => [key, syntax(entries[key])]))
  const fields = {}, unsupported = []
  for (const [field, [key, name, property]] of Object.entries(slots)) {
    try {
      const node = variable(sources[key], name, property)
      fields[field] = { key, node, value: asData(node) }
    } catch { unsupported.push(field) }
  }
  for (const [field, label] of Object.entries(buttons)) {
    try { fields[field] = { key: "hero", ...buttonSlot(sources.hero, sources.ui, label) } }
    catch { unsupported.push(field) }
  }
  try { fields.geo = { key: "vercel", ...geoConfig(entries.vercel.text) } }
  catch { unsupported.push("geo") }
  return { entries, sources, fields, unsupported }
}

export async function getSettings(site) {
  const { entries, fields, unsupported } = await loadSettings(site)
  return {
    values: Object.fromEntries(Object.entries(fields).map(([id, field]) => [id, field.value])),
    versions: Object.fromEntries(Object.entries(entries).map(([key, value]) => [key, value.version])),
    unsupported,
  }
}

function localized(value, label, optional = false) {
  if (typeof value === "string" && (optional || value.trim())) return
  if (value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).every(key => ["en", "zh"].includes(key) && typeof value[key] === "string") &&
    (optional || Object.values(value).some(text => text.trim()))) return
  throw new Problem(label + "需要填写文字")
}

function paired(value, label) {
  if (!value || typeof value !== "object" || Object.keys(value).length !== 2 ||
    ["en", "zh"].some(key => typeof value[key] !== "string" || !value[key].trim())) {
    throw new Problem(label + "请填写中英文")
  }
}

function list(value) {
  if (!Array.isArray(value)) throw new Problem("列表格式无效")
}

function webAddress(value, label, allowLocalPath = false) {
  safeLink(value, label)
  if (!/^https?:\/\//i.test(value) && !(allowLocalPath && value.startsWith("/"))) {
    throw new Problem(label + (allowLocalPath ? "请使用站内路径或 HTTP(S) 地址" : "请使用 HTTP(S) 地址"))
  }
}

function checkField(field, value) {
  if (["name", "description", ...Object.keys(buttons)].includes(field)) paired(value, "站点文字")
  if (["author", "bio"].includes(field)) localized(value, "作者资料", true)
  if (field === "avatar" && value !== "") safeLink(value, "头像路径")
  if (field === "email" && value !== "" && (typeof value !== "string" ||
    !/^[^\s<>@?#%]+@[^\s<>@?#%]+\.[^\s<>@?#%]+$/.test(value.trim()))) {
    throw new Problem("请输入有效的联系邮箱")
  }
  if (fontSizeFields.includes(field) && (!Number.isInteger(value) || value < 50 || value > 200)) {
    throw new Problem("字号请填写 50 到 200 之间的整数百分比")
  }
  if (field === "rssSources") {
    if (!value || typeof value !== "object" || Object.keys(value).length !== 2 ||
      ["en", "zh"].some(lang => typeof value[lang] !== "string")) throw new Problem("RSS 配置格式无效")
    for (const lang of ["en", "zh"]) {
      if (value[lang] !== "") webAddress(value[lang], "RSS 地址", true)
    }
  }
  if (field === "themeUrl") webAddress(value, "主题仓库地址")
  if (field === "commentsEnabled" && typeof value !== "boolean") throw new Problem("评论开关格式无效")
  if (field === "commentsApiUrl" && value !== "") {
    webAddress(value, "评论 Worker 地址")
    const url = new URL(value)
    if (url.username || url.password || url.search || url.hash || url.pathname.replace(/\/+$/, "").endsWith("/api")) {
      throw new Problem("请填写 Worker 基础网址，省略凭据、查询参数和末尾的 /api")
    }
  }
  if (field === "commentsCssUrl" && value !== "") webAddress(value, "评论样式地址", true)
  if (field === "locale" && !["en", "zh"].includes(value)) throw new Problem("请选择默认语言")
  if (field === "headlines" && (!value || Object.keys(value).length !== 2 || ["en", "zh"].some(lang =>
    !Array.isArray(value[lang]) || !value[lang].length || value[lang].some(text => typeof text !== "string" || !text.trim())))) {
    throw new Problem("每种语言需要至少一条首页轮播文字")
  }
  if (field === "social") {
    list(value)
    for (const link of value) {
      if (!link || typeof link.name !== "string" || !link.name.trim()) throw new Problem("请输入社交链接名称")
      if (link.type === "wechat") {
        safeLink(link.qrImage, "微信二维码")
        if (![link.label, link.qrAlt].every(text => typeof text === "string" && text.trim())) throw new Problem("请填写微信二维码标签和替代文字")
      } else {
        if (!["github", "qq", "music"].includes(link.type)) throw new Problem("请选择模板支持的社交链接类型")
        safeLink(link.url)
      }
    }
  }
  if (field === "nav") {
    list(value)
    for (const item of value) {
      if (!item) throw new Problem("导航行无效")
      paired({ en: item.en, zh: item.zh }, "导航名称")
      safeLink(item.path, "导航地址")
    }
  }
  if (field === "projects") {
    list(value)
    const ids = new Set()
    for (const item of value) {
      if (!item || typeof item.id !== "string" || !/^[\p{L}\p{N}_-]+$/u.test(item.id) || ids.has(item.id)) throw new Problem("项目标识必须有效且唯一")
      ids.add(item.id)
      localized(item.title, "项目名称")
      localized(item.description, "项目说明", true)
      safeLink(item.url, "项目链接")
    }
  }
  if (field === "geo" && (!value || typeof value.enabled !== "boolean" ||
    !Array.isArray(value.regions) || value.enabled && !value.regions.length || value.regions.some(region =>
      typeof region !== "string" || !/^[A-Z]{2}$/.test(region)) || new Set(value.regions).size !== value.regions.length)) {
    throw new Problem("请输入不同的两位大写地区代码，例如 CN")
  }
}

function textFor(node, value, entry) {
  const col = entry.text.slice(entry.text.lastIndexOf("\n", node.getStart() - 1) + 1, node.getStart())
  const indent = /^\s*/.exec(col)[0]
  return JSON.stringify(value, null, 2).replace(/\n/g, "\n" + indent)
}

export async function saveSettings(site, { values, versions }) {
  if (!values || typeof values !== "object" || Array.isArray(values) || !versions) throw new Problem("无效的站点配置")
  const { entries, sources, fields } = await loadSettings(site)
  const grouped = new Map()
  const edits = []
  for (const [field, value] of Object.entries(values)) {
    if (!Object.hasOwn(fields, field)) throw new Problem("字段无法安全编辑：" + field)
    const current = fields[field]
    const entry = entries[current.key]
    if (versions[current.key] !== entry.version || field in buttons && versions.ui !== entries.ui.version) {
      throw new Problem("设置已在外部发生变化，请重新加载", 409)
    }
    if (JSON.stringify(value) === JSON.stringify(current.value)) continue
    checkField(field, value)
    if (field === "geo") {
      const { data, rule } = current
      if (rule) data.redirects = data.redirects.filter(item => item !== rule)
      if (value.enabled) data.redirects.push({
        source: "/", has: [{ type: "header", key: "x-vercel-ip-country", value: "(" + value.regions.join("|") + ")" }],
        destination: "/zh/", permanent: false,
      })
      edits.push({ name: entry.name, version: entry.version, data: withSourceStyle(entry.text, JSON.stringify(data, null, 2) + "\n") })
      continue
    }
    const patch = field in buttons
      ? 'lang === "zh" ? ' + JSON.stringify(value.zh) + " : " + JSON.stringify(value.en)
      : textFor(current.node, value, entry)
    if (!grouped.has(current.key)) grouped.set(current.key, [])
    grouped.get(current.key).push({ start: current.node.getStart(sources[current.key]), end: current.node.end, patch })
  }
  for (const [key, editsForFile] of grouped) {
    const entry = entries[key]
    let text = entry.text
    for (const edit of editsForFile.sort((a, b) => b.start - a.start)) {
      text = text.slice(0, edit.start) + edit.patch + text.slice(edit.end)
    }
    edits.push({ name: entry.name, version: entry.version, data: withSourceStyle(entry.text, text) })
  }
  await writeEntries(site, edits)
  return getSettings(site)
}

export async function getJourney(site) {
  const entry = await readEntry(site, configFiles.journey)
  return { entries: JSON.parse(entry.text), version: entry.version }
}

export async function saveJourney(site, { entries, version }) {
  list(entries)
  const ids = new Set()
  for (const item of entries) {
    if (!item || !dateIsValid(item.date)) throw new Problem("经历需要有效的开始日期")
    if (item.end && item.end !== "ongoing" && (!dateIsValid(item.end) || item.end < item.date)) throw new Problem("结束日期不能早于开始日期")
    if (item.id) {
      if (typeof item.id !== "string" || !/^[\p{L}\p{N}_-]+$/u.test(item.id) || ids.has(item.id)) throw new Problem("经历锚点必须有效且唯一")
      ids.add(item.id)
    }
    localized(item.title, "经历标题")
    if (item.description !== undefined) localized(item.description, "经历说明", true)
    if (item.links !== undefined) {
      list(item.links)
      for (const link of item.links) {
        if (!link) throw new Problem("经历链接无效")
        localized(link.label, "链接名称")
        safeLink(link.href)
      }
    }
  }
  const original = await readEntry(site, configFiles.journey)
  await writeEntries(site, [{
    name: original.name, version, data: withSourceStyle(original.text, JSON.stringify(entries, null, 2) + "\n"),
  }])
  return getJourney(site)
}
