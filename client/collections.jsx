import { useEffect, useState } from "react"
import { Actions, blankPair, LinkRows, LocalText, locales, Rows, Select, Text, Toggle, today } from "./forms.jsx"

export function Journey({ api, perform, setDirty, preview, startPreview }) {
  const [document, setDocument] = useState(null)
  const [entries, setEntries] = useState([])
  const dirty = document && JSON.stringify(document.entries) !== JSON.stringify(entries)
  useEffect(() => { perform(async () => {
    const data = await api("/journey")
    setDocument(data); setEntries(data.entries)
  }) }, [])
  useEffect(() => setDirty(Boolean(dirty)), [dirty, setDirty])
  return <>
    <Actions title="时间线" subtitle="添加经历、日期范围和相关链接。">
      {preview ? <a className="button" target="_blank" rel="noreferrer" href={preview + "/zh/journey/"}>预览时间线 ↗</a> :
        <button onClick={startPreview}>启动网站预览</button>}
      <button className="primary" disabled={!dirty} onClick={() => perform(async () => {
        const saved = await api("/journey", { entries, version: document.version }, "PUT")
        setDocument(saved); setEntries(saved.entries)
      }, "时间线已保存到本地")}>保存时间线</button>
    </Actions>
    {document && <section className="panel section-panel">
      {!entries.length && <p className="muted">时间线还没有任何经历。</p>}
      <Rows items={entries} onChange={setEntries} addLabel="添加一条经历"
        blank={() => ({ id: "", title: blankPair, description: blankPair, date: today(), end: "", links: [] })}
        renderName={(item, index) => (item.title?.zh || item.title?.en || (typeof item.title === "string" && item.title)) || "经历 " + (index + 1)}
        render={(item, patch) => <>
          <LocalText label="经历标题" value={item.title} onChange={title => patch({ title })} />
          <div className="grid3">
            <Text label="开始日期" type="date" value={item.date} onChange={date => patch({ date })} />
            {item.end !== "ongoing" && <Text label="结束日期" type="date" value={item.end} onChange={end => patch({ end })} />}
            <Text label="锚点标识（可选）" value={item.id} onChange={id => patch({ id })} />
          </div>
          <Toggle label="持续至今" value={item.end === "ongoing"} onChange={on => patch({ end: on ? "ongoing" : "" })} />
          <LocalText label="经历说明" area value={item.description} onChange={description => patch({ description })} />
          <LinkRows items={item.links} onChange={links => patch({ links })} />
        </>} />
    </section>}
  </>
}

const tabs = [
  ["homepage", "首页文案"], ["typography", "字号"], ["profile", "个人资料"], ["links", "导航与项目"], ["general", "通用设置"],
]
const fieldLabels = {
  name: "网站名称", description: "站点描述", author: "作者姓名", bio: "作者简介 / 首页段落",
  avatar: "头像地址", email: "联系邮箱", social: "社交链接", nav: "导航链接", projects: "项目链接",
  headlines: "首页轮播文案", browseText: "浏览文章按钮", projectsText: "项目按钮",
  locale: "默认语言", geo: "按地区选择语言", rssSources: "RSS 订阅地址", themeUrl: "主题仓库地址",
  homeHeadingSize: "首页主标题", homeIntroSize: "首页简介", articleTitleSize: "文章标题", articleBodySize: "文章正文",
  commentsEnabled: "显示点赞与评论", commentsApiUrl: "评论 Worker 地址", commentsCssUrl: "评论样式地址",
}

export function Settings({ api, perform, setDirty, preview, startPreview, upload }) {
  const [document, setDocument] = useState(null)
  const [values, setValues] = useState({})
  const [tab, setTab] = useState("homepage")
  const [headlinesText, setHeadlinesText] = useState({})
  const [countryText, setCountryText] = useState("")
  const changes = Object.fromEntries(Object.entries(values).filter(([key, value]) =>
    JSON.stringify(document?.values[key]) !== JSON.stringify(value)))
  const dirty = Object.keys(changes).length > 0

  function apply(data) {
    setDocument(data)
    setValues(data.values)
    setHeadlinesText(Object.fromEntries(locales.map(([lang]) => [lang, data.values.headlines?.[lang]?.join("\n") ?? ""])))
    setCountryText(data.values.geo?.regions.join(", ") ?? "")
  }
  useEffect(() => { perform(async () => apply(await api("/settings"))) }, [])
  useEffect(() => setDirty(dirty), [dirty, setDirty])

  function set(field, value) {
    setValues(previous => ({ ...previous, [field]: value }))
  }
  function field(name, render) {
    if (!Object.hasOwn(values, name)) return <p className="notice">{fieldLabels[name]}使用了自定义代码，只读。</p>
    return render(values[name], value => set(name, value))
  }
  function text(name, area) {
    return field(name, (value, onChange) => <LocalText label={fieldLabels[name]} value={value} onChange={onChange} area={area} />)
  }
  function fontSize(name) {
    return field(name, (value, onChange) => <Text label={fieldLabels[name] + "（%）"} type="number" value={value}
      onChange={number => onChange(number === "" ? "" : Number(number))} />)
  }
  function headingInput(value, onChange) {
    return <div className="grid2">{locales.map(([lang, label]) => <Text key={lang} label={"首页轮播 · " + label + "（一行一条）"} area
      value={headlinesText[lang]} onChange={raw => {
        setHeadlinesText(previous => ({ ...previous, [lang]: raw }))
        onChange({ ...value, [lang]: raw.split(/\r?\n/).map(line => line.trim()).filter(Boolean) })
      }} />)}</div>
  }
  return <>
    <Actions title="网站设置" subtitle="编辑站点配置和首页文案，直接写入网站原有文件。">
      {preview ? <a className="button" href={preview + "/"} target="_blank" rel="noreferrer">预览首页 ↗</a> :
        <button onClick={startPreview}>启动网站预览</button>}
      <button className="primary" disabled={!dirty} onClick={() => perform(async () => {
        apply(await api("/settings", { values: changes, versions: document.versions }, "PUT"))
      }, "站点设置已保存到本地")}>保存设置</button>
    </Actions>
    <nav className="tabs" aria-label="设置分类">{tabs.map(([id, label]) => <button key={id} aria-pressed={tab === id}
      className={tab === id ? "current" : ""} onClick={() => setTab(id)}>{label}</button>)}</nav>
    {document && <section className="panel section-panel settings">
      {tab === "homepage" && <>
        <h2>首页文案</h2>
        {text("name")}
        {text("description", true)}
        {text("bio", true)}
        <p className="muted">有作者简介时，首页会显示它。留空则显示站点描述。</p>
        {field("headlines", headingInput)}
        {text("browseText")}{text("projectsText")}
      </>}
      {tab === "typography" && <>
        <h2>字号</h2>
        <p className="muted">100% 使用主题默认字号。支持 50% 到 200%，手机和桌面都会按比例调整。</p>
        <div className="grid2">
          {fontSize("homeHeadingSize")}{fontSize("homeIntroSize")}
          {fontSize("articleTitleSize")}{fontSize("articleBodySize")}
        </div>
      </>}
      {tab === "profile" && <>
        <h2>个人资料</h2>
        {text("author")}{text("bio", true)}
        {field("email", (value, onChange) => <Text label="联系邮箱（公开显示）" type="email" value={value} onChange={onChange} />)}
        {field("avatar", (value, onChange) => <>
          <Text label="头像地址" value={value} onChange={onChange} />
          {document.versions.siteSettings && <p className="muted">浏览器标签页图标随头像一起更新。</p>}
          <label className="upload-label">上传头像 <input type="file" accept="image/png,image/jpeg,image/gif,image/webp,image/avif" onChange={event => {
            const image = event.target.files[0]
            event.target.value = ""
            if (image) perform(async () => onChange(await upload(image)), "头像图片已添加")
          }} /></label>
        </>)}
        <h3>社交链接</h3>
        {field("social", (value, onChange) => <Rows items={value} onChange={onChange} addLabel="添加社交链接"
          blank={() => ({ type: "github", name: "", url: "" })}
          render={(item, patch) => <>
            <div className="grid2"><Select label="链接类型" value={item.type} options={["github", "qq", "music", "wechat"].map(type => [type, type])}
              onChange={type => patch({ type })} />
            <Text label="社交链接名称" value={item.name} onChange={name => patch({ name })} /></div>
            {item.type === "wechat" ? <>
              <Text label="微信二维码路径" value={item.qrImage} onChange={qrImage => patch({ qrImage })} />
              <Text label="二维码标签" value={item.label} onChange={label => patch({ label })} />
              <Text label="二维码替代文字" value={item.qrAlt} onChange={qrAlt => patch({ qrAlt })} />
            </> : <Text label="社交链接地址" value={item.url} onChange={url => patch({ url })} />}
          </>} />)}
      </>}
      {tab === "links" && <>
        <h2>导航与项目</h2>
        <h3>导航链接</h3>
        {field("nav", (value, onChange) => <Rows items={value} onChange={onChange} addLabel="添加导航链接"
          blank={() => ({ ...blankPair, path: "" })} renderName={(item, index) => item.zh || item.en || index + 1}
          render={(item, patch) => <>
            <LocalText label="导航名称" value={{ en: item.en, zh: item.zh }} onChange={patch} />
            <Text label="导航地址" value={item.path} onChange={path => patch({ path })} />
          </>} />)}
        <h3>项目</h3>
        {field("projects", (value, onChange) => <Rows items={value} onChange={onChange} addLabel="添加项目"
          blank={() => ({ id: "", title: blankPair, description: blankPair, url: "" })}
          render={(item, patch) => <>
            <LocalText label="项目名称" value={item.title} onChange={title => patch({ title })} />
            <LocalText label="项目说明" area value={item.description} onChange={description => patch({ description })} />
            <div className="grid2"><Text label="项目标识" value={item.id} onChange={id => patch({ id })} />
            <Text label="项目链接" value={item.url} onChange={url => patch({ url })} /></div>
          </>} />)}
      </>}
      {tab === "general" && <>
        <h2>通用设置</h2>
        {field("locale", (value, onChange) => <Select label="默认语言" options={locales} value={value} onChange={onChange} />)}
        {field("themeUrl", (value, onChange) => <Text label="主题仓库地址" type="url" value={value} onChange={onChange} />)}
        <h3>点赞与评论</h3>
        {field("commentsEnabled", (value, onChange) => <Toggle label="显示点赞与评论" value={value} onChange={onChange} />)}
        {field("commentsApiUrl", (value, onChange) => <Text label="评论 Worker 地址" type="url" value={value}
          onChange={onChange} placeholder="https://your-worker.workers.dev" />)}
        {field("commentsCssUrl", (value, onChange) => <Text label="评论样式地址（可选）" value={value}
          onChange={onChange} placeholder="/cwd-custom.css" />)}
        <p className="muted">Vercel 环境变量优先于这里的地址。D1 和管理员密码在 Cloudflare 配置。</p>
        {field("rssSources", (value, onChange) => <>
          <h3>RSS 订阅</h3>
          <p className="muted">留空使用本站生成的 RSS。填写地址会替换对应语言的页脚链接和自动发现地址。</p>
          <div className="grid2">{locales.map(([lang, label]) => <Text key={lang} label={"RSS · " + label}
            placeholder={"/" + lang + "/rss.xml"} value={value[lang]} onChange={url => onChange({ ...value, [lang]: url })} />)}</div>
        </>)}
        {field("geo", (value, onChange) => <>
          <Toggle label="启用 Vercel 首页地区切换" value={value.enabled} onChange={enabled => onChange({ ...value, enabled })} />
          <Text label="跳转到中文的地区代码（逗号分隔）" value={countryText} onChange={raw => {
            setCountryText(raw)
            onChange({ ...value, regions: raw.split(/[,，\s]+/).map(item => item.toUpperCase()).filter(Boolean) })
          }} />
          <p className="muted">此规则在 Vercel 部署后生效。生产域名继续通过部署环境的 SITE_URL 配置。</p>
        </>)}
      </>}
    </section>}
  </>
}
