import { useQuery } from "@tanstack/react-query"
import { Fragment, type ReactNode, useState } from "react"
import type { Backup, BackupEvery } from "../../shared/Domain.ts"
import { api, raw, run, urlOf } from "../api.ts"
import { ago, instant, moment, size } from "../format.ts"
import { heard, plural, rich, t } from "../i18n.ts"
import { useMe } from "../queries.ts"
import { Ask, Bones, Button, Dialog, Field, Notice, Select, useSay } from "../ui.tsx"
import { useChange, useImport } from "./actions.tsx"
import { FileLink, PageHead, Problem } from "./parts.tsx"
import { SettingsFrame } from "./SettingsFrame.tsx"

const Line = ({ title, children, action }: { readonly title: string; readonly children: ReactNode; readonly action?: ReactNode }) => (
  <section className="line">
    <div className="about">
      <h3>{title}</h3>
      <p className="muted">{children}</p>
    </div>
    {action !== undefined && <div className="row wrap">{action}</div>}
  </section>
)

const ChangePassword = ({ onClose }: { readonly onClose: () => void }) => {
  const say = useSay()
  const [current, setCurrent] = useState("")
  const [password, setPassword] = useState("")
  const save = useChange(
    () => raw("/auth/change", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ current, password }) }),
    [],
    () => {
      say(t("Password changed"))
      onClose()
    }
  )
  return (
    <Dialog title={t("Change my password")} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          save.mutate()
        }}
      >
        <Field label={t("Current password")} type="password" autoComplete="current-password" required autoFocus value={current} onChange={(e) => setCurrent(e.target.value)} />
        <Field
          label={t("New password")}
          type="password"
          autoComplete="new-password"
          required
          minLength={10}
          maxLength={200}
          hint={t("At least 10 characters. A sentence is easier to remember.")}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <div className="dialog-actions">
          <Button onClick={onClose}>{t("Cancel")}</Button>
          <Button type="submit" kind="primary" busy={save.isPending}>{t("Change")}</Button>
        </div>
      </form>
    </Dialog>
  )
}

const DataLines = () => {
  const { hasPassword, user } = useMe()
  const [changing, setChanging] = useState(false)
  const importing = useImport()
  return (
    <>
      {user.role !== "read" && (
        <Line
          title={t("Import drawings")}
          action={<Button icon="plus" busy={importing.busy} onClick={importing.pick}>{t("Choose files")}</Button>}
        >
          {t(".excalidraw files or a .zip archive. Folders become collections, single files go to your drafts.")}
        </Line>
      )}
      <Line title={t("Export everything")} action={<FileLink href={urlOf("/export.zip")} icon="dl">{t("Download the archive")}</FileLink>}>
        {t("A .zip archive: one .excalidraw file for each drawing you can open, with the images.")}
      </Line>
      {hasPassword && (
        <Line title={t("Password")} action={<Button icon="lock" onClick={() => setChanging(true)}>{t("Change")}</Button>}>
          {t("Your other devices will be signed out.")}
        </Line>
      )}
      {changing && <ChangePassword onClose={() => setChanging(false)} />}
      {importing.ui}
    </>
  )
}

const CONFIRM = t("RESTORE")
const Restore = ({ backups, onClose }: { readonly backups: ReadonlyArray<Backup>; readonly onClose: () => void }) => {
  const [chosen, setChosen] = useState<Backup | null>(null)
  if (chosen !== null) {
    return (
      <Ask
        title={t("Replace everything with this backup?")}
        text={rich(
          "Drawings, comments, accounts and settings go back to how they were: {when}. Everything done since goes away, for the whole team. A backup of the current state is made just before.",
          { when: <strong>{instant(chosen.createdAt)}</strong> }
        )}
        field={t("Type {word} to confirm", { word: CONFIRM })}
        action={t("Replace everything")}
        danger
        onDone={async (typed) => {
          if (typed !== CONFIRM) throw new Error(t("Type {word} in capitals to confirm", { word: CONFIRM }))
          await run(api.instance.restore({ payload: { key: chosen.key } }))
          // Everything shown so far may no longer exist.
          window.location.assign("/")
        }}
        onClose={() => setChosen(null)}
      />
    )
  }
  return (
    <Dialog title={t("Backups")} onClose={onClose} width={560}>
      <div className="dialog-body">
        {backups.length === 0 && <p className="muted">{t("No backups yet.")}</p>}
        <ul className="list">
          {backups.map((b) => (
            <li key={b.key}>
              <div className="grow">
                <strong>{moment(b.createdAt)}</strong>
                <div className="muted small">
                  {/before-restore|avant-restauration/.test(b.key) ? t("{size}, made before a restore", { size: size(b.size) }) : size(b.size)}
                </div>
              </div>
              <FileLink href={urlOf("/instance/backups/file", { key: b.key })} icon="dl">{t("Download")}</FileLink>
              <Button kind="danger" onClick={() => setChosen(b)}>{t("Restore")}</Button>
            </li>
          ))}
        </ul>
      </div>
    </Dialog>
  )
}

type Every = typeof BackupEvery.Type
const EVERY: ReadonlyArray<readonly [Every, string]> = [
  ["daily", t("Every night")], ["6h", t("Every 6 hours")], ["weekly", t("Every week")], ["never", t("Never")]
]
const hostOf = (url: string) => (URL.canParse(url) ? new URL(url).host : url)

const Codes = ({ names }: { readonly names: ReadonlyArray<string> }) =>
  names.map((name, i) => <Fragment key={name}>{i > 0 && ", "}<code>{name}</code></Fragment>)

const Instance = () => {
  const { instance } = useMe()
  const say = useSay()
  const status = useQuery({ queryKey: ["instance"], queryFn: () => run(api.instance.status()) })
  const [restoring, setRestoring] = useState(false)
  const backup = useChange(() => run(api.instance.backup()), ["instance"], (made) => say(t("Backup done, {size}", { size: size(made.size) })),
    { busy: () => t("Making a backup") })
  const schedule = useChange((every: Every) => run(api.instance.schedule({ payload: { every } })), ["instance"], () => say(t("Schedule saved")))
  const test = useChange(() => run(api.instance.testStorage()), [], () => say(t("The storage writes, reads and erases as it should")))

  const s = status.data
  if (s === undefined) return status.isError ? <Problem error={status.error} retry={status.refetch} /> : <Bones rows={6} />
  const last = s.backups[0]
  return (
    <>
      <PageHead title="Instance">{t("{host}, version {version}", { host: hostOf(instance.url), version: instance.version })}</PageHead>
      <section className="box backup" aria-labelledby="backup">
        <div className="about">
          <h2 id="backup">{last === undefined ? t("No backups yet") : t("Last backup {when}", { when: ago(last.createdAt) })}</h2>
          <p className="muted">
            {last === undefined
              ? t("Make the first one now: it holds the database and the images.")
              : plural(
                s.backups.length,
                "Database and images, {size}. {n} copy available.",
                "Database and images, {size}. {n} copies available.",
                { size: size(last.size) }
              )}
          </p>
          {s.lastError !== null && <Notice tone="bad">{t("The last attempt failed.")} {heard(s.lastError)}</Notice>}
        </div>
        <Button kind="primary" busy={backup.isPending} onClick={() => backup.mutate()}>{t("Back up now")}</Button>
        <Button className="on-box" onClick={() => setRestoring(true)}>{t("Restore")}</Button>
      </section>
      <Line
        title={t("Backup schedule")}
        action={
          <Select
            label={t("Backup schedule")}
            value={s.every}
            disabled={schedule.isPending}
            options={EVERY}
            onPick={(v) => schedule.mutate(EVERY.find(([every]) => every === v)?.[0] ?? "daily")}
          />
        }
      >
        {s.every === "never"
          ? plural(s.keep, "No automatic backup, {n} copy kept", "No automatic backup, {n} copies kept")
          : plural(s.keep, "{every}, {n} copy kept", "{every}, {n} copies kept", { every: EVERY.find(([every]) => every === s.every)?.[1] ?? "" })}
      </Line>
      <DataLines />
      <Line title={t("Sign-in")}>
        {s.issuer === null
          ? rich(
            "E-mail address and password, managed here. To go through your own OpenID Connect provider (authentik, Keycloak...), set {names}.",
            { names: <Codes names={["OIDC_ISSUER", "OIDC_CLIENT_ID", "OIDC_CLIENT_SECRET"]} /> }
          )
          : rich("OpenID Connect, provider {host}. Set when the server starts, with {names}.", {
            host: hostOf(s.issuer),
            names: <Codes names={["OIDC_ISSUER", "OIDC_CLIENT_ID", "OIDC_CLIENT_SECRET"]} />
          })}{" "}
        {rich("To give roles from groups: {names}.", { names: <Codes names={["OIDC_ADMIN_GROUP", "OIDC_EDITOR_GROUP", "OIDC_READER_GROUP"]} /> })}
      </Line>
      <Line title={t("Image storage")} action={<Button busy={test.isPending} onClick={() => test.mutate()}>{t("Test")}</Button>}>
        {rich("{storage}. Set when the server starts, with {dir} for a folder, or {bucket} and {endpoint} for S3-compatible storage.", {
          storage: heard(s.storage),
          dir: <code>DATA_DIR</code>,
          bucket: <code>S3_BUCKET</code>,
          endpoint: <code>S3_ENDPOINT</code>
        })}
      </Line>
      {restoring && <Restore backups={s.backups} onClose={() => setRestoring(false)} />}
    </>
  )
}

export const SettingsPage = () => {
  const { user } = useMe()
  return (
    <SettingsFrame>
      {user.role === "admin"
        ? <Instance />
        : (
          <>
            <PageHead title={t("My data")}>{t("Your drawings stay yours: they come in and go out in the format of Excalidraw.")}</PageHead>
            <DataLines />
          </>
        )}
    </SettingsFrame>
  )
}
