import { useEffect, useRef, useState } from "react"
import { createRoot } from "react-dom/client"
import { Journey, Settings } from "./collections.jsx"
import { Posts } from "./posts.jsx"
import { Thoughts } from "./thoughts.jsx"
import { Text } from "./forms.jsx"
import "./styles.css"

const token = document.querySelector('meta[name="editor-token"]')?.content
const panels = [
  ["posts", "文章", "▤"], ["thoughts", "偶得", "✎"], ["journey", "时间线", "◷"], ["settings", "网站设置", "⚙"],
]

async function api(endpoint, body, method = body === undefined ? "GET" : "POST") {
  const response = await fetch("/api" + endpoint, {
    method,
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const result = await response.json()
  if (!response.ok) throw new Error(result.error || "操作失败")
  return result
}

function dataURL(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(",")[1])
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
}
async function upload(file) {
  if (file.size > 8 * 1024 * 1024) throw new Error("图片不能超过 8 MB")
  return (await api("/media", { data: await dataURL(file) })).href
}

function Publish({ plan, report, busy, close, publish }) {
  const [message, setMessage] = useState("Update website content")
  const [name, setName] = useState("")
  const [email, setEmail] = useState("")
  const blocked = !plan.retry && (plan.unrelated.length > 0 || plan.conflicts.length > 0)
  const unrelatedFiles = new Set(plan.unrelated.map(file => file.file))
  const conflictingFiles = new Set(plan.conflicts.map(file => file.file))
  return <div className="modal-overlay"><section className="modal publish" role="dialog" aria-modal="true" aria-label="确认发布">
    <div className="row-title"><h2>发布前检查</h2><button onClick={close} disabled={busy}>关闭</button></div>
    <p className="muted">目标分支 <code>{plan.branch}</code> · <code>{plan.remote}</code></p>
    {plan.retry && <p>将重试推送上一次的提交。当前文件改动留待下次发布。</p>}
    {!plan.retry && plan.files.length === 0 && <p>没有需要发布的文件。</p>}
    {plan.conflicts.length > 0 && <p className="error-inline">请先解决文件列表中标注的 Git 合并冲突。</p>}
    {plan.unrelated.length > 0 && <p className="error-inline">文件列表中标注「超出编辑范围」的改动需要单独通过 Git 处理。处理后重新打开发布检查。</p>}
    {plan.files.length > 0 && <ul className="files">{plan.files.map(file =>
      <li key={file.file}><code>{file.status.trim()}</code> <span>{file.file}</span>
        {unrelatedFiles.has(file.file) && <small className="error-inline"> 超出编辑范围</small>}
        {conflictingFiles.has(file.file) && <small className="error-inline"> 合并冲突</small>}
      </li>)}</ul>}
    {plan.diff && <details><summary>查看改动内容</summary><pre className="log">{plan.diff}</pre></details>}
    {!plan.retry && <>
      <Text label="提交说明" value={message} onChange={setMessage} />
      <details><summary>提交身份（默认使用当前 Git 配置）</summary>
        <div className="grid2"><Text label="Git 姓名" value={name} onChange={setName} />
          <Text label="Git 邮箱" value={email} onChange={setEmail} /></div>
      </details>
    </>}
    <p className="muted">{plan.retry ? "重试推送已经构建的提交。" : "发布使用当前确认的文件版本。之后保存的修改留待下次发布。"}</p>
    {report && <pre className="log error-inline" role="alert">{report}</pre>}
    <div className="actions"><button className="primary" disabled={busy || blocked || !plan.files.length && !plan.retry}
      onClick={() => publish({ fingerprint: plan.fingerprint, message, name, email })}>
      {busy ? "运行中…" : plan.retry ? "重试推送" : "构建并推送"}
    </button></div>
  </section></div>
}

const publishPhases = { checking: "检查远端分支", building: "构建网站", committing: "创建 Git 提交", pushing: "推送到 GitHub" }

function publishStatus(job) {
  if (job.status === "running") return publishPhases[job.phase] ?? "正在发布"
  return job.status === "done" ? "发布完成" : "发布失败"
}

function PublishProgress({ job, close }) {
  return <div className="modal-overlay"><section className="modal publish" role="dialog" aria-modal="true" aria-label="发布进度">
    <div className="row-title">
      <h2>发布进度</h2><button onClick={close}>{job.status === "running" ? "最小化" : "关闭"}</button>
    </div>
    <p className="muted">目标分支 <code>{job.branch}</code></p>
    <p role="status">{publishStatus(job)}{job.status === "running" && "…"}</p>
    {job.result && <p>已推送 <code>{job.result.commit.slice(0, 8)}</code> 到 <code>{job.result.branch}</code>。</p>}
    {job.result?.log && <details><summary>查看构建日志</summary><pre className="log">{job.result.log}</pre></details>}
    {job.error && <pre className="log error-inline" role="alert">{job.error}</pre>}
  </section></div>
}

function App() {
  const [folder, setFolder] = useState("")
  const [site, setSite] = useState("")
  const [page, setPage] = useState("posts")
  const [preview, setPreview] = useState("")
  const [notice, setNotice] = useState(null)
  const [dirty, setDirty] = useState(false)
  const [busy, setBusy] = useState(false)
  const running = useRef(false)
  const [plan, setPlan] = useState(null)
  const [report, setReport] = useState("")
  const [buildLog, setBuildLog] = useState("")
  const [job, setJob] = useState(null)
  const [showJob, setShowJob] = useState(false)
  const publishing = job?.status === "running"

  async function perform(action, success) {
    if (running.current) return
    running.current = true
    setBusy(true); setNotice(null)
    try {
      await action()
      if (success) setNotice({ text: success })
    } catch (error) {
      setNotice({ error: true, text: error.message })
    } finally {
      running.current = false
      setBusy(false)
    }
  }
  useEffect(() => {
    api("/site").then(state => { setSite(state.root); setFolder(state.root) })
      .catch(error => setNotice({ error: true, text: error.message }))
  }, [])
  useEffect(() => {
    if (!site) return
    let cancelled = false
    api("/publish/job").then(({ job }) => { if (!cancelled) setJob(job) }).catch(() => {})
    return () => { cancelled = true }
  }, [site])
  useEffect(() => {
    if (!publishing) return
    let cancelled = false
    let timer
    async function poll() {
      try {
        const current = await api("/publish/job")
        if (cancelled) return
        setJob(current.job)
        if (current.job?.status !== "running") return
      } catch {
        if (cancelled) return
      }
      timer = setTimeout(poll, 1000)
    }
    timer = setTimeout(poll, 1000)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [publishing, job?.id])
  useEffect(() => {
    function beforeUnload(event) {
      if (dirty) event.preventDefault()
    }
    window.addEventListener("beforeunload", beforeUnload)
    return () => window.removeEventListener("beforeunload", beforeUnload)
  }, [dirty])

  function open(event) {
    event.preventDefault()
    perform(async () => {
      const state = await api("/site", { folder })
      setSite(state.root); setFolder(state.root); setPage("posts"); setDirty(false); setPreview(""); setBuildLog("")
      setJob(null); setShowJob(false)
    }, "已打开网站")
  }
  function navigate(next) {
    if (next === page) return
    if (dirty && !confirm("有未保存修改。放弃并切换？")) return
    setDirty(false); setPage(next); setNotice(null); setBuildLog("")
  }
  function startPreview() {
    perform(async () => setPreview((await api("/preview", {})).url), "Astro 预览已启动")
  }
  async function requestPublish() {
    setReport("")
    setPlan(await api("/publish"))
  }
  function publish(value) {
    perform(async () => {
      setReport("")
      try {
        const started = await api("/publish", value)
        setPlan(null)
        setJob(started)
        setShowJob(true)
      } catch (error) {
        let refreshed = null
        try { refreshed = await api("/publish") } catch {}
        if (refreshed) setPlan(refreshed)
        setReport(error.message)
      }
    })
  }
  const shared = { api, perform, setDirty, preview, startPreview, upload, requestPublish }
  return <div className="app">
    <aside className="sidebar">
      <div className="brand"><span className="mark">V</span><div><strong>VermilionVoid</strong><span>本地网站编辑器</span></div></div>
      {site && <>
        <nav aria-label="编辑区域">{panels.map(([id, name, icon]) =>
          <button aria-current={page === id ? "page" : undefined} disabled={busy} key={id} onClick={() => navigate(id)}>
            <span aria-hidden="true">{icon}</span>{name}
          </button>)}
        </nav>
        <div className="sidebar-bottom"><span title={site} className="folder"><span className="status-dot" />{site.replace(/\\/g, "/").split("/").at(-1)}</span>
          <button disabled={busy || publishing} onClick={() => {
            if (dirty && !confirm("有未保存修改。放弃并返回？")) return
            perform(async () => {
              await api("/site", undefined, "DELETE")
              setDirty(false); setSite(""); setPreview(""); setBuildLog(""); setJob(null); setShowJob(false)
            })
          }}>打开另一文件夹</button></div>
      </>}
    </aside>
    <div className="workspace">
      <header className="topbar"><span>{site ? "本地工作区" : "打开网站"}</span>
        {site && <div className="actions">
          {preview && <a className="button" target="_blank" rel="noreferrer" href={preview}>打开预览 ↗</a>}
          {job && <button onClick={() => setShowJob(true)}>{publishStatus(job)} · 查看进度</button>}
          <button disabled={busy || publishing} onClick={() => {
            if (dirty) return setNotice({ error: true, text: "请先保存界面里的修改，再构建。" })
            perform(async () => setBuildLog((await api("/build", {})).log), "构建通过")
          }}>构建检查</button>
          <button disabled={busy || publishing} className="primary" onClick={() => {
            if (dirty) return setNotice({ error: true, text: "请先保存界面里的修改，再准备发布。" })
            perform(requestPublish)
          }}>检查并发布</button>
        </div>}
      </header>
      <main>
        {busy && <div className="progress" role="status">正在处理…</div>}
        {notice && <div className={"banner" + (notice.error ? " danger" : "")} role={notice.error ? "alert" : "status"}>
          <pre>{notice.text}</pre><button onClick={() => setNotice(null)} aria-label="关闭通知">×</button>
        </div>}
        {!site ? <section className="welcome"><h1>打开本地网站</h1>
          <p>选择含有 VermilionVoid 站点源码的文件夹。保存在此处的修改会写入你的本地文件。</p>
          <form className="panel open-form" onSubmit={open}>
            <Text label="网站文件夹路径" value={folder} onChange={setFolder} placeholder="C:\Projects\personal-site" />
            <button className="primary" type="submit" disabled={busy || !folder.trim()}>打开网站</button>
          </form>
        </section> : <>
          {page === "posts" && <Posts key={site} {...shared} busy={busy} publishing={publishing} notice={notice} />}
          {page === "thoughts" && <Thoughts key={site} {...shared} busy={busy} />}
          {page === "journey" && <Journey key={site} {...shared} />}
          {page === "settings" && <Settings key={site} {...shared} />}
          {buildLog && <details className="panel section-panel"><summary>构建日志</summary><pre className="log">{buildLog}</pre></details>}
        </>}
      </main>
    </div>
    {plan && <Publish plan={plan} busy={busy} report={report} close={() => setPlan(null)} publish={publish} />}
    {showJob && job && <PublishProgress job={job} close={() => setShowJob(false)} />}
  </div>
}

createRoot(document.querySelector("#root")).render(<App />)
