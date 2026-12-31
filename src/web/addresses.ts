/** Addresses were in French until version 0.3, and accounts were a team until 0.5. Links already sent keep working. */
const PATHS: ReadonlyArray<readonly [RegExp, string]> = [
  [/^\/partages$/, "/shared"],
  [/^\/recherche$/, "/search"],
  [/^\/formes$/, "/shapes"],
  [/^\/(equipe|team)$/, "/accounts"],
  [/^\/corbeille$/, "/trash"],
  [/^\/reglages\/ia$/, "/settings/ai"],
  [/^\/reglages(\/api)?$/, "/settings$1"],
  [/^\/connexion$/, "/sign-in"],
  [/^\/mot-de-passe\/(.+)$/, "/password/$1"],
  [/^\/d\/([^/]+)\/presenter$/, "/d/$1/present"],
  [/^\/d\/([^/]+)\/direct$/, "/d/$1/live"],
  [/^\/(d|l)\/([^/]+)\/suivre$/, "/$1/$2/follow"]
]
const PARAMS: Readonly<Record<string, string>> = { panneau: "panel", fil: "thread", ou: "where", personne: "person", jours: "days", refus: "refused" }
const WORDS: Readonly<Record<string, string>> = {
  formes: "shapes", commentaires: "comments", historique: "history", titres: "title", textes: "text"
}

/** The current address of an old one, or null when it has not changed. */
export const renamed = (pathname: string, search: string): string | null => {
  const old = PATHS.find(([pattern]) => pattern.test(pathname))
  const path = old === undefined ? pathname : pathname.replace(old[0], old[1])
  const params = Array.from(new URLSearchParams(search))
  if (old === undefined && !params.some(([key]) => key in PARAMS)) return null
  const next = new URLSearchParams(params.map(([key, value]) => {
    const name = PARAMS[key] ?? key
    // The search kept its kind of result in the plural.
    return [name, name === "where" && value === "commentaires" ? "comment" : name === "panel" || name === "where" ? WORDS[value] ?? value : value]
  })).toString()
  return next === "" ? path : `${path}?${next}`
}
