import { Link } from "@tanstack/react-router"
import type { ReactNode } from "react"
import { t } from "../i18n.ts"
import { useMe } from "../queries.ts"

const Section = ({ to, children }: { readonly to: "/settings" | "/settings/api" | "/settings/ai" | "/accounts"; readonly children: string }) => (
  <Link to={to} activeOptions={{ exact: true }}>{children}</Link>
)

export const SettingsFrame = ({ children }: { readonly children: ReactNode }) => {
  const admin = useMe().user.role === "admin"
  return (
    <main className="main narrow settings">
      <nav aria-label={t("Settings")}>
        {admin && <Section to="/settings">Instance</Section>}
        <Section to="/settings/api">{t("API and MCP")}</Section>
        <Section to="/settings/ai">Assistant</Section>
        {admin ? <Section to="/accounts">{t("Accounts")}</Section> : <Section to="/settings">{t("My data")}</Section>}
      </nav>
      <div className="grow">{children}</div>
    </main>
  )
}
