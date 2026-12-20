import { useId } from "react"

export const locales = [["en", "English"], ["zh", "中文"]]
export const blankPair = { en: "", zh: "" }

export function Field({ label, help, children }) {
  const id = useId()
  return <div className="field"><label htmlFor={id}>{label}</label>{children(id)}{help && <small>{help}</small>}</div>
}

export function Text({ label, value, onChange, placeholder, type = "text", area = false }) {
  const Tag = area ? "textarea" : "input"
  return <Field label={label}>{id => <Tag id={id} type={area ? undefined : type} value={value ?? ""} placeholder={placeholder}
    onChange={event => onChange(event.target.value)} />}</Field>
}

export function Select({ label, value, onChange, options }) {
  return <Field label={label}>{id => <select id={id} value={value ?? ""} onChange={event => onChange(event.target.value)}>
    {options.map(([option, description]) => <option key={option} value={option}>{description}</option>)}
  </select>}</Field>
}

export function Toggle({ label, value, onChange }) {
  return <label className="check"><input type="checkbox" checked={Boolean(value)} onChange={event => onChange(event.target.checked)} />{label}</label>
}

export function LocalText({ label, value, onChange, area = false }) {
  const pair = typeof value === "string" ? { en: value, zh: value } : { ...blankPair, ...value }
  return <div className="grid2">{locales.map(([lang, name]) => <Text key={lang} label={label + " · " + name}
    value={pair[lang]} area={area} onChange={text => onChange({ ...pair, [lang]: text })} />)}</div>
}

export function Rows({ items, onChange, blank, addLabel, render, renderName }) {
  return <div className="rows">
    {items.map((item, index) => <div className="row-card" key={index}>
      <div className="row-title">
        <span>{renderName ? renderName(item, index) : index + 1}</span>
        <button type="button" className="small ghost" onClick={() => onChange(items.filter((_, i) => i !== index))}>移除</button>
      </div>
      {render(item, (patch) => onChange(items.map((old, i) => i === index ? { ...old, ...patch } : old)), index)}
    </div>)}
    <button type="button" className="add" onClick={() => onChange([...items, blank()])}>＋ {addLabel}</button>
  </div>
}

export function LinkRows({ items = [], onChange }) {
  return <Rows items={items} onChange={onChange} blank={() => ({ label: blankPair, href: "" })} addLabel="添加链接"
    render={(item, patch) => <>
      <LocalText label="链接名称" value={item.label} onChange={label => patch({ label })} />
      <Text label="链接地址" value={item.href} onChange={href => patch({ href })} />
    </>} />
}

export function Actions({ children, title, subtitle }) {
  return <header className="section-head"><div><h1>{title}</h1>{subtitle && <p>{subtitle}</p>}</div>
    <div className="actions">{children}</div></header>
}

export const today = () => {
  const date = new Date()
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 10)
}
