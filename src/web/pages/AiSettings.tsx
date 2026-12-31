import { useQuery } from "@tanstack/react-query"
import { useState } from "react"
import type { AiSettings } from "../../shared/Domain.ts"
import { api, run } from "../api.ts"
import { client, useMe } from "../queries.ts"
import { Bones, Button, Field, Tag, useSay } from "../ui.tsx"
import { useChange } from "./actions.tsx"
import { PageHead, Problem, SelectField } from "./parts.tsx"
import { SettingsFrame } from "./SettingsFrame.tsx"

type Scope = "instance" | "mine"
type Provider = AiSettings["provider"]
const PROVIDERS: ReadonlyArray<readonly [Provider, string]> = [["anthropic", "Anthropic"], ["openai", "Compatible OpenAI"]]
const MODELS: Record<Provider, string> = { anthropic: "claude-sonnet-5-6", openai: "gpt-5" }

const Form = ({ scope, saved }: { readonly scope: Scope; readonly saved: AiSettings | null }) => {
  const say = useSay()
  const [provider, setProvider] = useState<Provider>(saved?.provider ?? "anthropic")
  const [model, setModel] = useState(saved?.model ?? MODELS.anthropic)
  const [baseUrl, setBaseUrl] = useState(saved?.baseUrl ?? "")
  const [key, setKey] = useState("")
  const keys = ["ai", "me"]
  const put = (change: { readonly key?: string | null }) =>
    run(api.ai.setSettings({ params: { scope }, payload: { provider, model: model.trim(), baseUrl: baseUrl.trim(), ...change } }))
  // An undefined key would travel as null, which removes the saved one: leave it out.
  const save = useChange(() => put(key.trim() === "" ? {} : { key: key.trim() }), keys, () => {
    setKey("")
    say("Réglages de l'assistant enregistrés")
  })
  const remove = useChange(() => put({ key: null }), keys, () =>
    // An admin may also have set the key when starting the server: that one stays.
    say(client.getQueryData(["ai", scope]) == null ? "Réglages retirés" : "Il reste la clé donnée au serveur par la variable AI_API_KEY"))
  const busy = save.isPending || remove.isPending

  return (
    <form
      className="ai-form"
      onSubmit={(e) => {
        e.preventDefault()
        save.mutate()
      }}
    >
      <SelectField
        label="Fournisseur"
        value={provider}
        options={PROVIDERS}
        onPick={(v) => {
          const next = v === "openai" ? "openai" : "anthropic"
          if (model.trim() === "" || model === MODELS[provider]) setModel(MODELS[next])
          setProvider(next)
        }}
      />
      <Field label="Modèle" required value={model} onChange={(e) => setModel(e.target.value)} />
      <Field
        label="Adresse du service"
        type="url"
        placeholder="Adresse habituelle du fournisseur"
        hint={provider === "openai"
          ? "À remplir pour un autre service au même format, par exemple https://api.mistral.ai/v1"
          : "À remplir seulement si vous passez par un relais."}
        value={baseUrl}
        onChange={(e) => setBaseUrl(e.target.value)}
      />
      <Field
        label="Clé"
        type="password"
        autoComplete="off"
        placeholder={saved?.hasKey === true ? "Une clé est enregistrée" : ""}
        hint={saved?.hasKey === true
          ? "Laissez vide pour garder la clé enregistrée. Elle n'est jamais affichée."
          : "Gardée sur le serveur, jamais affichée ensuite."}
        value={key}
        onChange={(e) => setKey(e.target.value)}
      />
      <div className="row wrap">
        <Button type="submit" kind="primary" busy={save.isPending} disabled={busy}>Enregistrer</Button>
        {saved !== null && <Button kind="danger" busy={remove.isPending} disabled={busy} onClick={() => remove.mutate()}>Retirer ces réglages</Button>}
      </div>
    </form>
  )
}

const TEXTS: Record<Scope, readonly [title: string, text: string]> = {
  instance: ["Pour toute l'équipe", "Utilisé par les personnes qui n'ont pas mis leur propre clé."],
  mine: ["Pour vous seulement", "Votre clé passe avant celle de l'équipe."]
}

const Scoped = ({ scope }: { readonly scope: Scope }) => {
  const settings = useQuery({ queryKey: ["ai", scope], queryFn: () => run(api.ai.settings({ params: { scope } })) })
  const [title, text] = TEXTS[scope]
  return (
    <section className="ai-scope" aria-label={title}>
      <div className="row wrap">
        <h2>{title}</h2>
        {settings.data?.hasKey === true && <Tag>Clé enregistrée</Tag>}
      </div>
      <p className="muted">{text}</p>
      {settings.data === undefined
        ? settings.isError ? <Problem error={settings.error} retry={settings.refetch} /> : <Bones rows={5} />
        : <Form key={settings.data === null ? "none" : "saved"} scope={scope} saved={settings.data} />}
    </section>
  )
}

export const AiSettingsPage = () => {
  const { user, instance } = useMe()
  return (
    <SettingsFrame>
      <PageHead title="Assistant">
        Il transforme un texte en diagramme et une maquette en code. {instance.ai ? "Il est prêt à servir." : "Il lui faut une clé pour fonctionner."}
      </PageHead>
      <p className="box">
        À chaque demande, votre texte ou, pour une maquette, l'image et les textes de votre sélection partent du serveur vers le fournisseur choisi. Rien d'autre ne sort.
      </p>
      <div className="columns ai">
        {user.role === "admin" && <Scoped scope="instance" />}
        <Scoped scope="mine" />
      </div>
    </SettingsFrame>
  )
}
