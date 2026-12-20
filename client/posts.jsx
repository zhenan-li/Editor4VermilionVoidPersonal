import { useEffect, useRef, useState } from "react"
import MDEditor from "@uiw/react-md-editor/nohighlight"
import "@uiw/react-md-editor/markdown-editor.css"
import { Actions, Field, Select, Text, Toggle, locales, today } from "./forms.jsx"

const blank = () => ({ key: "", lang: "en", title: "", published: today() })
const label = { en: "EN", zh: "中" }
const languageName = { en: "英文", zh: "中文" }
const compareLayouts = [["off", "关闭"], ["side", "左右并排"], ["stack", "上下排列"]]

function translationOf(post, items) {
  return post && items.find(item => item.key === post.key && item.lang !== post.lang)
}

function articleURL(origin, current) {
  return origin + "/" + current.lang + "/posts/" + current.key.split("/").map(encodeURIComponent).join("/") + "/"
}

export function Posts({ api, perform, busy, publishing, notice, setDirty, preview, startPreview, requestPublish, upload }) {
  const [list, setList] = useState([])
  const [active, setActive] = useState(null)
  const [meta, setMeta] = useState({})
  const [body, setBody] = useState("")
  const [draft, setDraft] = useState(null)
  const [search, setSearch] = useState("")
  const [bodyLoaded, setBodyLoaded] = useState(false)
  const [layout, setLayout] = useState("off")
  const [reference, setReference] = useState(null)
  const [referenceFirst, setReferenceFirst] = useState(true)
  const [editingWidth, setEditingWidth] = useState(50)
  const [archivedPath, setArchivedPath] = useState("")
  const [writingFullscreen, setWritingFullscreen] = useState(false)
  const articleRef = useRef(null)
  const inputRef = useRef(null)
  const uploadRef = useRef(null)
  const dirty = active && (JSON.stringify(meta) !== JSON.stringify(active.meta) || body !== active.body)
  useEffect(() => setDirty(Boolean(dirty)), [dirty, setDirty])

  useEffect(() => {
    if (!writingFullscreen) return
    function onFullscreenChange() {
      if (document.fullscreenElement !== articleRef.current) setWritingFullscreen(false)
    }
    function onEscape(event) {
      if (event.key === "Escape" && !document.fullscreenElement) setWritingFullscreen(false)
    }
    document.addEventListener("fullscreenchange", onFullscreenChange)
    document.addEventListener("keydown", onEscape, true)
    return () => {
      document.removeEventListener("fullscreenchange", onFullscreenChange)
      document.removeEventListener("keydown", onEscape, true)
    }
  }, [writingFullscreen])

  async function exitWritingFullscreen() {
    setWritingFullscreen(false)
    if (document.fullscreenElement === articleRef.current) await document.exitFullscreen().catch(() => {})
  }
  function toggleWritingFullscreen() {
    if (writingFullscreen) return void exitWritingFullscreen()
    setWritingFullscreen(true)
    // The same panel also fills the viewport when the browser denies native fullscreen.
    articleRef.current.requestFullscreen?.().catch(() => {})
    inputRef.current?.querySelector("textarea")?.focus({ preventScroll: true })
  }

  const get = id => api("/post?id=" + encodeURIComponent(id))
  async function loadReference(post, items) {
    const peer = translationOf(post, items)
    if (!peer) {
      setReference(null)
      return
    }
    if (reference?.id === peer.id && reference.version === peer.version && !reference.error) return
    setReference(null)
    try {
      setReference(await get(peer.id))
    } catch (error) {
      setReference({ id: peer.id, error: error.message })
    }
  }
  async function select(post, items = list) {
    setActive(post); setMeta(post?.meta ?? {}); setBody(post?.body ?? "")
    if (layout !== "off") await loadReference(post, items)
  }
  useEffect(() => {
    perform(async () => {
      const items = await api("/posts")
      setList(items)
      setBodyLoaded(true)
      if (items.length) await select(await get(items[0].id), items)
    })
  }, [])

  function metaValue(field, value) {
    setMeta(before => ({ ...before, [field]: value }))
  }
  async function save(markPublish = false) {
    const values = markPublish ? { ...meta, draft: false } : meta
    const payload = Object.fromEntries(Object.entries(values).filter(([key, val]) => JSON.stringify(val) !== JSON.stringify(active.meta[key])))
    for (const name of ["updated", "translationKey", "lang"]) if (payload[name] === "") payload[name] = null
    if (typeof payload.tags === "string") payload.tags = payload.tags.split(/[,，]/).map(tag => tag.trim()).filter(Boolean)
    const changed = await api("/post", { id: active.id, version: active.version, meta: payload, body }, "PUT")
    const items = await api("/posts")
    setList(items)
    await select(changed, items)
    return items
  }
  async function create(event) {
    event.preventDefault()
    await perform(async () => {
      const created = await api("/posts", draft)
      const items = await api("/posts")
      setDraft(null); setList(items); setArchivedPath("")
      await select(created, items)
    }, "草稿已创建")
  }
  function switchPost(id) {
    if (active?.id === id || dirty && !confirm("当前文章有未保存修改。放弃并切换？")) return
    perform(async () => {
      setArchivedPath("")
      await select(await get(id))
    })
  }
  function switchEdition(id) {
    perform(async () => {
      const items = dirty ? await save() : list
      await select(await get(id), items)
    })
  }
  function addEdition() {
    if (dirty) return void alert("请先保存当前文章，再添加新版本。")
    void exitWritingFullscreen()
    setDraft({ ...blank(), from: active.id, version: active.version, key: active.key, lang: other, published: String(active.published).slice(0, 10) })
  }
  function changeLayout(next) {
    setLayout(next)
    if (layout === "off" && next !== "off") perform(() => loadReference(active, list))
  }
  function remove() {
    if (dirty) return void alert("请先保存文章，删除时会归档已保存的原文件。")
    if (!confirm("把《" + (active.title || "无标题") + "》的" + languageName[active.lang] + "版移到「删除的文章」？")) return
    perform(async () => {
      const result = await api("/post", { id: active.id, version: active.version }, "DELETE")
      setArchivedPath(result.archivedPath)
      setList(list.filter(item => item.id !== active.id))
      await select(null)
      const items = await api("/posts")
      setList(items)
      const next = items.find(item => item.id === otherPost?.id) ?? items[0]
      if (next) await select(await get(next.id), items)
    })
  }
  function newPost() {
    if (!dirty || confirm("当前文章有未保存修改。继续创建草稿？")) setDraft(blank())
  }
  function insertImage(event) {
    const file = event.target.files[0]
    event.target.value = ""
    if (!file) return
    const textarea = inputRef.current?.querySelector("textarea")
    const position = textarea?.selectionEnd ?? body.length
    perform(async () => {
      const path = await upload(file)
      const image = "\n![](" + path + ")\n"
      setBody(value => value.slice(0, position) + image + value.slice(position))
    }, "已插入图片引用")
  }

  const groups = Array.from(Map.groupBy(list, item => item.key), ([key, items]) => ({ key, items }))
  const query = search.toLowerCase().trim()
  const filtered = groups.filter(group => group.key.toLowerCase().includes(query) ||
    group.items.some(item => item.title.toLowerCase().includes(query)))
  const other = active?.lang === "en" ? "zh" : "en"
  const otherPost = translationOf(active, list)
  const comparing = layout !== "off"
  const referenceBody = reference?.id === otherPost?.id ? reference : null

  return <>
    <Actions title="文章" subtitle="管理中英文版本、正文和草稿。">
      <button className="primary" disabled={busy} onClick={newPost}>＋ 写文章</button>
    </Actions>
    {archivedPath && <div className="banner" role="status"><div>
      <p>文章已移动。恢复时把文件放回原来的站点路径。</p>
      <code className="archive-path">{archivedPath}</code>
    </div><button onClick={() => setArchivedPath("")} aria-label="关闭归档提示">×</button></div>}
    <div className="post-layout">
      <aside className="post-list panel">
        <input className="search" aria-label="搜索文章" placeholder="搜索文章" value={search} onChange={event => setSearch(event.target.value)} />
        {filtered.map(group => <article key={group.key} className={"post-group" + (active?.key === group.key ? " selected" : "")}>
          <strong>{group.items.find(item => item.lang === active?.lang)?.title || group.items[0].title || group.key}</strong>
          <div className="edition-buttons">{group.items.map(item => <button className={active?.id === item.id ? "current" : ""}
            key={item.id} disabled={busy} onClick={() => switchPost(item.id)} aria-label={item.title + " · " + label[item.lang]}>
            {label[item.lang]} {item.draft ? "草稿" : "可发布"}
          </button>)}</div>
        </article>)}
        {bodyLoaded && !filtered.length && <p className="muted">没有匹配的文章。</p>}
      </aside>
      {active ? <section ref={articleRef} className="panel article-editor" data-writing-fullscreen={writingFullscreen}>
        <div className="editor-header"><div><span className="path">{active.id}</span>
          <h2>{meta.title || "无标题"}</h2></div>
          <div className="actions">
            {otherPost ? <button disabled={busy} onClick={() => switchEdition(otherPost.id)}>
              {dirty ? "保存并切换到" : "切换到"}{languageName[other]}
            </button> : <button disabled={busy} onClick={addEdition}>添加{languageName[other]}版</button>}
            {!writingFullscreen && <>
              <button className="ghost" disabled={busy} onClick={remove}>删除当前版本</button>
              {preview ? <a className="button" href={articleURL(preview, active)} target="_blank" rel="noreferrer">预览本文 ↗</a> :
                <button onClick={startPreview}>启动网站预览</button>}
            </>}
            <button type="button" title={writingFullscreen ? "也可以按 Esc 退出" : undefined} onClick={toggleWritingFullscreen}>
              {writingFullscreen ? "退出全屏" : "全屏写作"}
            </button>
          </div>
        </div>
        {writingFullscreen && notice && <div className={"banner" + (notice.error ? " danger" : "")} role={notice.error ? "alert" : "status"}>
          <pre>{notice.text}</pre>
        </div>}
        <fieldset className="article-fields" disabled={busy}>
        <div className="article-meta">
        <Text label="文章标题" value={meta.title} onChange={value => metaValue("title", value)} />
        <div className="grid3">
          <Text label="发布日期" value={meta.published} onChange={value => metaValue("published", value)} placeholder="YYYY-MM-DD" />
          <Text label="更新日期" value={meta.updated} onChange={value => metaValue("updated", value)} placeholder="可选" />
          <Select label="文章语言" value={meta.lang ?? ""} onChange={value => metaValue("lang", value)}
            options={[["", "跟随站点默认"], ...(meta.lang && !["en","zh"].includes(meta.lang) ? [[meta.lang, meta.lang]] : []), ...locales]} />
        </div>
        <div className="grid3">
          <Text label="文章标识 / translationKey" value={meta.translationKey} placeholder={active.key} onChange={value => metaValue("translationKey", value)} />
          <Text label="分类" value={meta.category} onChange={value => metaValue("category", value)} />
          <Text label="标签（逗号分隔）" value={Array.isArray(meta.tags) ? meta.tags.join(", ") : meta.tags}
            onChange={value => metaValue("tags", value)} />
        </div>
        <Text label="摘要" area value={meta.description} onChange={value => metaValue("description", value)} />
        <Text label="封面地址" value={meta.image} onChange={value => metaValue("image", value)} />
        <div className="options"><Toggle label="草稿" value={meta.draft} onChange={value => metaValue("draft", value)} />
          <Toggle label="置顶" value={meta.pinned} onChange={value => metaValue("pinned", value)} />
          {active.encrypted && <span className="muted">沿用原文章加密设置</span>}
        </div>
        </div>
        <div className="editor-tools"><h3>正文</h3><button className="small" title="图片会作为静态资源随网站部署" onClick={() => uploadRef.current.click()}>插入公开图片</button>
          <input ref={uploadRef} hidden type="file" accept="image/png,image/jpeg,image/gif,image/webp,image/avif" onChange={insertImage} /></div>
        {!writingFullscreen && <p className="muted">上传的图片会随网站部署。文章为草稿时，图片地址仍可访问。</p>}
        <div className="comparison-toolbar">
          <Select label="中英文对照" value={layout} options={compareLayouts} onChange={changeLayout} />
          {comparing && <button type="button" onClick={() => setReferenceFirst(value => !value)}>交换两栏位置</button>}
          {layout === "side" && <Field label="编辑栏宽度">{id => <input id={id} className="comparison-width"
            type="range" min={30} max={70} value={editingWidth} onChange={event => setEditingWidth(Number(event.target.value))} />}</Field>}
        </div>
        <div className={"body-panes " + (layout === "side" ? "side-by-side" : "")} data-layout={layout}
          data-reference-first={comparing && referenceFirst} style={{ "--editor-share": editingWidth + "fr", "--reference-share": (100 - editingWidth) + "fr" }}>
          <div className="writing-pane">
            {comparing && <h3>正在编辑 · {languageName[active.lang]}</h3>}
            <div ref={inputRef} data-color-mode="light"><MDEditor value={body} onChange={value => setBody(value ?? "")} preview="edit"
              height={360} extraCommands={[]} textareaProps={{ "aria-label": "正文 Markdown" }} /></div>
          </div>
          {comparing && <section className="reference-pane">
            <h3>{languageName[other]}参考 · 只读</h3>
            {otherPost ? referenceBody?.error ? <p className="muted">无法读取对照版。{referenceBody.error}</p> :
              referenceBody ? <textarea className="reference-text" readOnly aria-label={languageName[other] + "对照正文"}
                value={referenceBody.body} lang={other} /> : <p className="muted">正在读取对照版…</p> :
              <button type="button" onClick={addEdition}>添加{languageName[other]}版</button>}
          </section>}
        </div>
        <footer className="save-bar"><span className="muted">{dirty ? "有未保存修改" : "本地文件已保存"}</span>
          <div className="actions">
            <button onClick={() => perform(() => save(), "文章已保存到本地")}>保存文章</button>
            <button className="primary" disabled={publishing} onClick={() => perform(async () => {
              await save(true)
              await exitWritingFullscreen()
              await requestPublish()
            })}>准备发布本文</button>
          </div>
        </footer>
        </fieldset>
      </section> : <section className="panel blank-panel"><h2>选一篇文章开始</h2><p>也可以新建文章草稿。</p></section>}
    </div>
    {draft && <div className="modal-overlay"><form className="modal" onSubmit={create}>
      <h2>{draft.from ? "添加文章语言版本" : "新建文章"}</h2>
      <Text label="新文章标题" value={draft.title} onChange={title => setDraft({ ...draft, title })} />
      {!draft.from && <Text label="网址标识" value={draft.key} placeholder="first-post" onChange={key => setDraft({ ...draft, key })} />}
      <div className="grid2"><Select label="新文章语言" value={draft.lang} options={draft.from ? locales.filter(([code]) => code === draft.lang) : locales}
        onChange={lang => setDraft({ ...draft, lang })} />
        <Text label="新文章发布日期" type="date" value={draft.published} onChange={published => setDraft({ ...draft, published })} /></div>
      <div className="actions"><button type="button" onClick={() => setDraft(null)}>取消</button><button className="primary" type="submit">创建草稿</button></div>
    </form></div>}
  </>
}
