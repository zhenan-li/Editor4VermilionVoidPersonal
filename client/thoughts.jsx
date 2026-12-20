import { useEffect, useState } from "react"
import { Actions, locales, Select, Text, Toggle, today } from "./forms.jsx"

const languageName = { zh: "中文", en: "英文" }
const blank = (lang, published = today()) => ({ id: null, version: null, title: "", body: "", lang, published, draft: true, tags: [] })

export function Thoughts({ api, perform, setDirty, preview, startPreview, busy }) {
  const [index, setIndex] = useState(null)
  const [saved, setSaved] = useState(null)
  const [entry, setEntry] = useState(null)
  const [tags, setTags] = useState("")
  const [archiveLocation, setArchiveLocation] = useState("")
  const dirty = entry !== saved || tags !== (saved?.tags.join(", ") ?? "")
  const groups = new Map()
  for (const item of index?.entries ?? []) {
    const editions = groups.get(item.key) ?? []
    editions.push(item)
    groups.set(item.key, editions)
  }
  const otherLang = entry?.lang === "zh" ? "en" : "zh"
  const otherEdition = saved && groups.get(saved.key)?.find(item => item.id !== saved.id)

  useEffect(() => { perform(async () => setIndex(await api("/thoughts"))) }, [])
  useEffect(() => setDirty(dirty), [dirty, setDirty])

  function setCurrent(next) {
    setSaved(next)
    setEntry(next)
    setTags(next?.tags.join(", ") ?? "")
  }

  function update(field, value) {
    setEntry({ ...entry, [field]: value })
  }

  const get = id => api("/thought?id=" + encodeURIComponent(id))

  async function persist() {
    const next = await api("/thought", { ...entry, tags: tags.split(/[,，]/) }, "PUT")
    setCurrent(next)
    setIndex(await api("/thoughts"))
    return next
  }

  function open(item) {
    if (item && item.id === saved?.id) return
    if (item && saved?.key === item.key) {
      perform(async () => {
        if (dirty) await persist()
        setCurrent(await get(item.id))
      })
      return
    }
    if (dirty && !confirm("有未保存修改。放弃并继续？")) return
    if (item) {
      perform(async () => setCurrent(await get(item.id)))
      return
    }
    setCurrent(null)
    setEntry(blank(index.lang))
  }

  function addEdition() {
    perform(async () => {
      const source = dirty ? await persist() : saved
      const lang = source.lang === "zh" ? "en" : "zh"
      setCurrent(null)
      setEntry({
        ...blank(lang, String(source.published).slice(0, 10)),
        key: source.key, from: source.id, fromVersion: source.version,
      })
      setTags(source.tags.join(", "))
    })
  }

  function save(event) {
    event.preventDefault()
    perform(persist, "偶得已保存到本地")
  }

  function remove(wholeThought = false) {
    const label = wholeThought ? "整条偶得（中英文两版）" : otherEdition ? "当前" + languageName[saved.lang] + "版" : "这条偶得"
    const pending = dirty ? "\n尚未保存的改动将被放弃。" : ""
    if (!confirm("将" + label + "移到编辑器的「删除的文章」归档？" + pending)) return
    perform(async () => {
      const result = wholeThought
        ? await api("/thoughts", { editions: [saved, otherEdition].map(({ id, version }) => ({ id, version })) }, "DELETE")
        : await api("/thought", { id: saved.id, version: saved.version }, "DELETE")
      setArchiveLocation(result.archiveFolder ?? result.archivedPath)
      setCurrent(null)
      setIndex(await api("/thoughts"))
      if (!wholeThought && otherEdition) setCurrent(await get(otherEdition.id))
    }, "已归档偶得。重新发布站点后线上会移除。")
  }

  const previewPath = "/" + (entry?.lang ?? index?.lang ?? "en") + "/thoughts/"
  return <>
    <Actions title="偶得" subtitle="用 Markdown 写短笔记。保存到本地后，可通过「检查并发布」发布。">
      {index?.supported && <>
        {preview ? <a className="button" target="_blank" rel="noreferrer" href={preview + previewPath}>预览偶得 ↗</a> :
          <button type="button" onClick={startPreview}>启动网站预览</button>}
        <button type="button" className="primary" onClick={() => open(null)}>新建偶得</button>
      </>}
    </Actions>
    {archiveLocation && <div className="banner" role="status">
      <div>归档位置 <code className="path">{archiveLocation}</code></div>
      <button type="button" onClick={() => setArchiveLocation("")} aria-label="关闭归档位置">×</button>
    </div>}
    {index?.supported === false && <p className="panel blank-panel">请先更新站点至支持偶得的版本。</p>}
    {index?.supported && <div className="post-layout">
      <aside className="panel post-list" aria-label="偶得列表">
        {index.entries.length === 0 && <p className="muted">还没有手写偶得。</p>}
        {[...groups].map(([key, editions]) => {
          const representative = editions.find(item => item.lang === (entry?.lang ?? index.lang)) ?? editions[0]
          return <article key={key} className={"post-group" + (entry?.key === key ? " selected" : "")}>
            <strong>{representative.title || representative.excerpt || "无标题"}</strong>
            <small>{representative.published}</small>
            <div className="edition-buttons">{editions.map(item => <button key={item.id} type="button"
              className={saved?.id === item.id ? "current" : ""}
              onClick={() => open(item)}>{languageName[item.lang]}{item.draft && " · 草稿"}</button>)}</div>
          </article>
        })}
      </aside>
      {entry && <form className="panel article-editor" onSubmit={save}>
        <div className="editor-header">
          <h2>{languageName[entry.lang]}版</h2>
          {saved && <div className="actions">
            {otherEdition ? <button type="button" onClick={() => open(otherEdition)}>
              {dirty ? "保存并切换到" : "切换到"}{languageName[otherEdition.lang]}版
            </button> : <button type="button" onClick={addEdition}>
              {dirty ? "保存并添加" : "添加"}{languageName[otherLang]}版
            </button>}
            <button type="button" className="ghost" disabled={busy} onClick={() => remove()}>
              {otherEdition ? "删除当前版本" : "删除偶得"}
            </button>
            {otherEdition && <button type="button" className="ghost" disabled={busy} onClick={() => remove(true)}>
              删除整条偶得
            </button>}
          </div>}
        </div>
        <Text label="标题（可选）" value={entry.title} onChange={value => update("title", value)} />
        <div className="grid2">
          {!entry.from && !otherEdition &&
            <Select label="语言" value={entry.lang} options={locales} onChange={value => update("lang", value)} />}
          <Text label="日期" type="date" value={entry.published} onChange={value => update("published", value)} />
        </div>
        <Text label="标签（逗号分隔）" value={tags} onChange={setTags} />
        <Text label="正文（Markdown）" area value={entry.body} onChange={value => update("body", value)} />
        <Toggle label="草稿，仅开发预览可见" value={entry.draft} onChange={value => update("draft", value)} />
        <div className="actions">
          <button className="primary" type="submit" disabled={busy || !dirty}>保存偶得</button>
        </div>
      </form>}
    </div>}
  </>
}
