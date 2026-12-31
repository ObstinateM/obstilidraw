import { useQuery } from "@tanstack/react-query"
import { type ReactNode, useState } from "react"
import type { Backup, BackupEvery } from "../../shared/Domain.ts"
import { api, raw, run, urlOf } from "../api.ts"
import { ago, capital, moment, plural, size } from "../format.ts"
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
      say("Mot de passe changé")
      onClose()
    }
  )
  return (
    <Dialog title="Changer mon mot de passe" onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          save.mutate()
        }}
      >
        <Field label="Mot de passe actuel" type="password" autoComplete="current-password" required autoFocus value={current} onChange={(e) => setCurrent(e.target.value)} />
        <Field
          label="Nouveau mot de passe"
          type="password"
          autoComplete="new-password"
          required
          minLength={10}
          maxLength={200}
          hint="10 caractères au moins. Une phrase est plus simple à retenir."
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <div className="dialog-actions">
          <Button onClick={onClose}>Annuler</Button>
          <Button type="submit" kind="primary" busy={save.isPending}>Changer</Button>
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
          title="Importer des dessins"
          action={<Button icon="plus" busy={importing.busy} onClick={importing.pick}>Choisir des fichiers</Button>}
        >
          Fichiers .excalidraw ou archive .zip. Les dossiers deviennent des collections, les fichiers isolés vont dans vos brouillons.
        </Line>
      )}
      <Line title="Tout exporter" action={<FileLink href={urlOf("/export.zip")} icon="dl">Télécharger l'archive</FileLink>}>
        Une archive .zip : un fichier .excalidraw par dessin que vous pouvez ouvrir, avec les images.
      </Line>
      {hasPassword && (
        <Line title="Mot de passe" action={<Button icon="lock" onClick={() => setChanging(true)}>Changer</Button>}>
          Vos autres appareils seront déconnectés.
        </Line>
      )}
      {changing && <ChangePassword onClose={() => setChanging(false)} />}
      {importing.ui}
    </>
  )
}

const CONFIRM = "RESTAURER"
const Restore = ({ backups, onClose }: { readonly backups: ReadonlyArray<Backup>; readonly onClose: () => void }) => {
  const [chosen, setChosen] = useState<Backup | null>(null)
  if (chosen !== null) {
    return (
      <Ask
        title="Tout remplacer par cette sauvegarde ?"
        text={
          <>
            Les dessins, les commentaires, les comptes et les réglages reviennent à leur état du{" "}
            <strong>{moment(chosen.createdAt).toLowerCase()}</strong>. Tout ce qui a été fait depuis disparaît, pour toute l'équipe.
            Une sauvegarde de l'état actuel est faite juste avant.
          </>
        }
        field={`Tapez ${CONFIRM} pour confirmer`}
        action="Tout remplacer"
        danger
        onDone={async (typed) => {
          if (typed !== CONFIRM) throw new Error(`Tapez ${CONFIRM} en majuscules pour confirmer`)
          await run(api.instance.restore({ payload: { key: chosen.key } }))
          // Everything shown so far may no longer exist.
          window.location.assign("/")
        }}
        onClose={() => setChosen(null)}
      />
    )
  }
  return (
    <Dialog title="Sauvegardes" onClose={onClose} width={560}>
      <div className="dialog-body">
        {backups.length === 0 && <p className="muted">Aucune sauvegarde pour l'instant.</p>}
        <ul className="list">
          {backups.map((b) => (
            <li key={b.key}>
              <div className="grow">
                <strong>{moment(b.createdAt)}</strong>
                <div className="muted small">
                  {size(b.size)}{b.key.includes("avant-restauration") && ", faite avant une restauration"}
                </div>
              </div>
              <FileLink href={urlOf("/instance/backups/file", { key: b.key })} icon="dl">Télécharger</FileLink>
              <Button kind="danger" onClick={() => setChosen(b)}>Restaurer</Button>
            </li>
          ))}
        </ul>
      </div>
    </Dialog>
  )
}

type Every = typeof BackupEvery.Type
const EVERY: ReadonlyArray<readonly [Every, string]> = [
  ["daily", "Chaque nuit"], ["6h", "Toutes les 6 heures"], ["weekly", "Chaque semaine"], ["never", "Jamais"]
]
const hostOf = (url: string) => (URL.canParse(url) ? new URL(url).host : url)

const Instance = () => {
  const { instance } = useMe()
  const say = useSay()
  const status = useQuery({ queryKey: ["instance"], queryFn: () => run(api.instance.status()) })
  const [restoring, setRestoring] = useState(false)
  const backup = useChange(() => run(api.instance.backup()), ["instance"], (made) => say(`Sauvegarde faite, ${size(made.size)}`),
    { busy: () => "Sauvegarde en cours" })
  const schedule = useChange((every: Every) => run(api.instance.schedule({ payload: { every } })), ["instance"], () => say("Fréquence enregistrée"))
  const test = useChange(() => run(api.instance.testStorage()), [], () => say("Le stockage écrit, relit et efface correctement"))

  const s = status.data
  if (s === undefined) return status.isError ? <Problem error={status.error} retry={status.refetch} /> : <Bones rows={6} />
  const last = s.backups[0]
  return (
    <>
      <PageHead title="Instance">{hostOf(instance.url)}, version {instance.version}</PageHead>
      <section className="box backup" aria-labelledby="backup">
        <div className="about">
          <h2 id="backup">{last === undefined ? "Aucune sauvegarde pour l'instant" : `Dernière sauvegarde ${ago(last.createdAt)}`}</h2>
          <p className="muted">
            {last === undefined
              ? "Faites la première maintenant : elle contient la base et les images."
              : `Base et images, ${size(last.size)}. ${capital(plural(s.backups.length, "copie disponible", "copies disponibles"))}.`}
          </p>
          {s.lastError !== null && <Notice tone="bad">Le dernier essai a échoué. {s.lastError}</Notice>}
        </div>
        <Button kind="primary" busy={backup.isPending} onClick={() => backup.mutate()}>Sauvegarder maintenant</Button>
        <Button className="on-box" onClick={() => setRestoring(true)}>Restaurer</Button>
      </section>
      <Line
        title="Fréquence des sauvegardes"
        action={
          <Select
            label="Fréquence des sauvegardes"
            value={s.every}
            disabled={schedule.isPending}
            options={EVERY}
            onPick={(v) => schedule.mutate(EVERY.find(([every]) => every === v)?.[0] ?? "daily")}
          />
        }
      >
        {s.every === "never" ? "Aucune sauvegarde automatique" : EVERY.find(([every]) => every === s.every)?.[1]},{" "}
        {plural(s.keep, "copie conservée", "copies conservées")}
      </Line>
      <DataLines />
      <Line title="Connexion">
        {s.issuer === null
          ? <>Adresse e-mail et mot de passe, gérés ici. Pour passer par votre propre fournisseur OpenID Connect (authentik, Keycloak...), renseignez{" "}</>
          : <>OpenID Connect, fournisseur {hostOf(s.issuer)}. Se règle au démarrage du serveur avec{" "}</>}
        <code>OIDC_ISSUER</code>, <code>OIDC_CLIENT_ID</code> et <code>OIDC_CLIENT_SECRET</code>. Pour que les groupes donnent les rôles :{" "}
        <code>OIDC_ADMIN_GROUP</code>, <code>OIDC_EDITOR_GROUP</code>, <code>OIDC_READER_GROUP</code>.
      </Line>
      <Line title="Stockage des images" action={<Button busy={test.isPending} onClick={() => test.mutate()}>Tester</Button>}>
        {s.storage}. Se règle au démarrage du serveur avec <code>DATA_DIR</code> pour un dossier, ou <code>S3_BUCKET</code> et{" "}
        <code>S3_ENDPOINT</code> pour un stockage compatible S3.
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
            <PageHead title="Mes données">Vos dessins restent à vous : ils entrent et sortent dans le format d'Excalidraw.</PageHead>
            <DataLines />
          </>
        )}
    </SettingsFrame>
  )
}
