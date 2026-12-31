import { useQuery } from "@tanstack/react-query"
import { useState } from "react"
import type { AiSettings } from "../../shared/Domain.ts"
import { api, run } from "../api.ts"
import { t } from "../i18n.ts"
import { client, useMe } from "../queries.ts"
import { Bones, Button, Field, Tag, useSay } from "../ui.tsx"
import { useChange } from "./actions.tsx"
import { PageHead, Problem, SelectField } from "./parts.tsx"
import { SettingsFrame } from "./SettingsFrame.tsx"

type Scope = "instance" | "mine"
type Provider = AiSettings["provider"]
const PROVIDERS: ReadonlyArray<readonly [Provider, string]> = [["anthropic", "Anthropic"], ["openai", t("OpenAI compatible")]]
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
    say(t("Assistant settings saved"))
  })
  const remove = useChange(() => put({ key: null }), keys, () =>
    // An admin may also have set the key when starting the server: that one stays.
    say(client.getQueryData(["ai", scope]) == null ? t("Settings removed") : t("The key given to the server by the variable AI_API_KEY remains")))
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
        label={t("Provider")}
        value={provider}
        options={PROVIDERS}
        onPick={(v) => {
          const next = v === "openai" ? "openai" : "anthropic"
          if (model.trim() === "" || model === MODELS[provider]) setModel(MODELS[next])
          setProvider(next)
        }}
      />
      <Field label={t("Model")} required value={model} onChange={(e) => setModel(e.target.value)} />
      <Field
        label={t("Service address")}
        type="url"
        placeholder={t("Usual address of the provider")}
        hint={provider === "openai"
          ? t("Fill it in for another service with the same format, for example https://api.mistral.ai/v1")
          : t("Fill it in only if you go through a relay.")}
        value={baseUrl}
        onChange={(e) => setBaseUrl(e.target.value)}
      />
      <Field
        label={t("Key")}
        type="password"
        autoComplete="off"
        placeholder={saved?.hasKey === true ? t("A key is saved") : ""}
        hint={saved?.hasKey === true
          ? t("Leave it empty to keep the saved key. It is never shown.")
          : t("Kept on the server, never shown afterwards.")}
        value={key}
        onChange={(e) => setKey(e.target.value)}
      />
      <div className="row wrap">
        <Button type="submit" kind="primary" busy={save.isPending} disabled={busy}>{t("Save")}</Button>
        {saved !== null && <Button kind="danger" busy={remove.isPending} disabled={busy} onClick={() => remove.mutate()}>{t("Remove these settings")}</Button>}
      </div>
    </form>
  )
}

const TEXTS: Record<Scope, readonly [title: string, text: string]> = {
  instance: [t("For the whole instance"), t("Used by people who have not added a key of their own.")],
  mine: [t("Only for you"), t("Your key comes before the one of the instance.")]
}

const Scoped = ({ scope }: { readonly scope: Scope }) => {
  const settings = useQuery({ queryKey: ["ai", scope], queryFn: () => run(api.ai.settings({ params: { scope } })) })
  const [title, text] = TEXTS[scope]
  return (
    <section className="ai-scope" aria-label={title}>
      <div className="row wrap">
        <h2>{title}</h2>
        {settings.data?.hasKey === true && <Tag>{t("Key saved")}</Tag>}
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
        {instance.ai
          ? t("It turns a text into a diagram and a wireframe into code. It is ready.")
          : t("It turns a text into a diagram and a wireframe into code. It needs a key to work.")}
      </PageHead>
      <p className="box">
        {t("With each request, your text or, for a wireframe, the image and texts of your selection go from the server to the chosen provider. Nothing else leaves.")}
      </p>
      <div className="columns ai">
        {user.role === "admin" && <Scoped scope="instance" />}
        <Scoped scope="mine" />
      </div>
    </SettingsFrame>
  )
}
