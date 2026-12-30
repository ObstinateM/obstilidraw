import { Link } from "@tanstack/react-router"
import type { ReactNode } from "react"
import { useMe } from "../queries.ts"

const Section = ({ to, children }: { readonly to: "/reglages" | "/reglages/api" | "/reglages/ia" | "/equipe"; readonly children: string }) => (
  <Link to={to} activeOptions={{ exact: true }}>{children}</Link>
)

export const SettingsFrame = ({ children }: { readonly children: ReactNode }) => {
  const admin = useMe().user.role === "admin"
  return (
    <main className="main narrow settings">
      <nav aria-label="Réglages">
        {admin && <Section to="/reglages">Instance</Section>}
        <Section to="/reglages/api">API et MCP</Section>
        <Section to="/reglages/ia">Assistant</Section>
        {admin ? <Section to="/equipe">Personnes</Section> : <Section to="/reglages">Mes données</Section>}
      </nav>
      <div className="grow">{children}</div>
    </main>
  )
}
