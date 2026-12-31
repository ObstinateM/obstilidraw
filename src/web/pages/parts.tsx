import { type ComponentProps, type ReactNode, useEffect, useId, useState, useSyncExternalStore } from "react"
import type { Access, Collection, Role, WorkspaceRef } from "../../shared/Domain.ts"
import { raw } from "../api.ts"
import { LANGUAGES, named, otherLang, setLang, t } from "../i18n.ts"
import { Icon, type IconName } from "../icons.tsx"
import { type LocalDrawing, localDrawings, onLocalChange } from "../offline.ts"
import { Button, copyText, Empty, Field, type MenuItem, Select, useContextMenu, useSay } from "../ui.tsx"

export const ROLES: Record<Role, string> = { admin: t("Admin"), member: t("Member") }
export const RIGHTS: Record<Access, string> = { read: t("Can view"), comment: t("Can comment"), edit: t("Can edit"), manage: t("Can manage") }

/** Everybody has drafts: outside one's own workspace, a collection is named with the one it is in. */
export const placeOf = (c: Pick<Collection, "name" | "workspace">, me: string): string =>
  c.workspace.id === me ? named(c.name) : `${named(c.name)} (${c.workspace.name})`
export const workspaceName = (w: WorkspaceRef, me: string): string => (w.id === me ? t("My workspace") : w.name)

const narrow = window.matchMedia("(max-width: 800px)")
const watchNarrow = (f: () => void) => {
  narrow.addEventListener("change", f)
  return () => narrow.removeEventListener("change", f)
}
export const useSmall = () => useSyncExternalStore(watchNarrow, () => narrow.matches)

export const useTitle = (title: string) =>
  useEffect(() => {
    document.title = `${title} - Obstilidraw`
    return () => {
      document.title = "Obstilidraw"
    }
  }, [title])

/** Drawings kept on this device, up to date with every local change. */
export const useLocalDrawings = (): ReadonlyArray<LocalDrawing> => {
  const [all, setAll] = useState<ReadonlyArray<LocalDrawing>>([])
  useEffect(() => {
    let mounted = true
    const load = () => void localDrawings().then((found) => mounted && setAll(found))
    load()
    const stop = onLocalChange(load)
    return () => {
      mounted = false
      stop()
    }
  }, [])
  return all
}
export const isWaiting = (local: LocalDrawing) => local.isNew || local.pending.length > 0

/** A list to choose from, laid out like `Field`. */
export const SelectField = ({ hint, ...select }: ComponentProps<typeof Select> & { readonly hint?: string }) => {
  const id = useId()
  return (
    <div className="field">
      <label htmlFor={id}>{select.label}</label>
      <Select id={id} {...select} className="select full tall" />
      {hint !== undefined && <small>{hint}</small>}
    </div>
  )
}

/** `echo`: the mobile bar already shows this title, so the page does not repeat it there. */
export const PageHead = ({ title, children, actions, echo = false }: {
  readonly title: string
  readonly children?: ReactNode
  readonly actions?: ReactNode
  readonly echo?: boolean
}) => {
  useTitle(title)
  return (
    <header className="page-head">
      <div>
        <h1 className={echo ? "echo" : ""}>{title}</h1>
        {children !== undefined && <p>{children}</p>}
      </div>
      {actions}
    </header>
  )
}

export const Problem = ({ error, retry }: { readonly error: Error; readonly retry: () => unknown }) => (
  <Empty title={error.message}>
    <Button icon="redo" onClick={() => void retry()}>{t("Try again")}</Button>
  </Empty>
)

interface Row {
  readonly key: string
  readonly faded?: boolean
  readonly cells: ReadonlyArray<ReactNode>
  /** Also on a click with the right button. */
  readonly menu?: { readonly label: string; readonly items: ReadonlyArray<MenuItem> } | undefined
}
const Line = ({ children, row }: { readonly row: Row; readonly children: ReactNode }) => {
  const context = useContextMenu(row.menu?.label ?? "", row.menu?.items ?? [])
  return <tr role="row" className={row.faded === true ? "faded" : ""} {...context.on}>{children}{context.menu}</tr>
}
/** The roles are written out because small screens lay the rows out as blocks, which drops the native ones. */
export const Table = ({ label, columns, rows }: {
  readonly label: string
  readonly columns: ReadonlyArray<readonly [title: string, width: number]>
  readonly rows: ReadonlyArray<Row>
}) => (
  <div className="table-box">
    <table role="table" aria-label={label} className="stacked">
      <thead role="rowgroup">
        <tr role="row">
          {columns.map(([title, width]) => (
            <th key={title} role="columnheader" scope="col" style={{ width: `${width}%` }}>
              {title === "" ? <span className="sr">Actions</span> : title}
            </th>
          ))}
        </tr>
      </thead>
      <tbody role="rowgroup">
        {rows.map((row) => (
          <Line key={row.key} row={row}>
            {row.cells.map((cell, i) =>
              i === 0
                ? <th key="first" role="rowheader" scope="row">{cell}</th>
                : <td key={columns[i]?.[0]} role="cell" data-label={columns[i]?.[0]}>{cell}</td>
            )}
          </Line>
        ))}
      </tbody>
    </table>
  </div>
)

/** Under a button that sends: `children` as long as nothing went wrong, then what went wrong, in the same place. */
export const Said = ({ children, problem }: { readonly problem: string | null; readonly children?: ReactNode }) => (
  <p className={`said ${problem === null ? "muted" : "bad"}`} role={problem === null ? undefined : "alert"}>{problem ?? children}</p>
)

/** For pages without a menu. */
export const OtherLanguage = () => (
  <Button kind="ghost" className="language" lang={otherLang} onClick={() => setLang(otherLang)}>{LANGUAGES[otherLang]}</Button>
)

/** For addresses outside the router: files to download, sign-in, documentation. */
export const FileLink = ({ href, icon, children, download = true }: {
  readonly href: string
  readonly icon?: IconName
  readonly children: ReactNode
  readonly download?: boolean
}) => (
  <a className="btn soft" href={href} download={download ? "" : undefined}>
    {icon !== undefined && <Icon name={icon} />}
    <span>{children}</span>
  </a>
)

export const CopyButton = ({ text, done, label = t("Copy"), kind = "soft" }: {
  readonly text: string
  readonly done: string
  readonly label?: string
  readonly kind?: "soft" | "primary"
}) => {
  const say = useSay()
  const [copied, setCopied] = useState(0)
  useEffect(() => {
    if (copied === 0) return
    const timer = setTimeout(() => setCopied(0), 2000)
    return () => clearTimeout(timer)
  }, [copied])
  return (
    <Button
      kind={kind}
      onClick={() =>
        copyText(text).then(
          () => {
            setCopied((n) => n + 1)
            say(done)
          },
          () => say.error(new Error(t("The browser refused to copy. Select the text and copy it by hand.")))
        )}
    >
      <span className="swap">
        <span aria-hidden={copied > 0}><Icon name="copy" />{label}</span>
        <span aria-hidden={copied === 0} className={copied > 0 ? "drawn" : ""}><Icon name="check" />{t("Copied")}</span>
      </span>
    </Button>
  )
}
export const CopyField = ({ label, value, done }: { readonly label: string; readonly value: string; readonly done: string }) => (
  <div className="copy-line">
    <Field label={label} value={value} readOnly onFocus={(e) => e.target.select()} />
    <CopyButton text={value} done={done} kind="primary" />
  </div>
)

export const saveBlob = (blob: Blob, name: string) => {
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = url
  a.download = name.replace(/[/\\:]/g, "-")
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}
/** Goes through fetch, so that a refusal becomes a message instead of a broken file. */
export const downloadAs = async (url: string, name: string) => saveBlob(await (await raw(url)).blob(), name)
