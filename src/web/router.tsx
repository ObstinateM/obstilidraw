import { createRootRoute, createRoute, createRouter, lazyRouteComponent, Outlet, redirect, useRouterState } from "@tanstack/react-router"
import { ApiError, setLink } from "./api.ts"
import { belongsTo } from "./offline.ts"
import { client, me } from "./queries.ts"
import { Shell } from "./Shell.tsx"
import { Empty, LinkButton } from "./ui.tsx"

const Lost = ({ error }: { readonly error?: unknown }) => (
  <Empty title={error instanceof ApiError ? error.message : "Cette page n'existe pas"}>
    <LinkButton to="/" kind="primary">Voir mes dessins</LinkButton>
  </Empty>
)

/** The thin line at the top while the next page is on its way. */
const Root = () => {
  const moving = useRouterState({ select: (s) => s.isLoading })
  return (
    <>
      {moving && <div className="progress" />}
      <Outlet />
    </>
  )
}
const root = createRootRoute({ component: Root, notFoundComponent: () => <Lost />, errorComponent: Lost })

/** Everything behind the sign-in. Offline, the last known identity is enough to open the application. */
const signedIn = createRoute({
  getParentRoute: () => root,
  id: "signed-in",
  beforeLoad: async ({ location }) => {
    setLink(null)
    const known = client.getQueryData(me.queryKey)
    const now = await client.fetchQuery(me).catch((error) => {
      if (known?.user != null) return known
      throw error
    })
    if (now.user === null) throw redirect({ to: "/connexion", search: { to: location.href } })
    void belongsTo(now.user.id)
  },
  component: Outlet
})
const shell = createRoute({ getParentRoute: () => signedIn, id: "shell", component: Shell })

const text = (value: unknown) => (typeof value === "string" && value !== "" ? value : undefined)

const routes = root.addChildren([
  signedIn.addChildren([
    shell.addChildren([
      createRoute({ getParentRoute: () => shell, path: "/", component: lazyRouteComponent(() => import("./pages/Collection.tsx"), "Home") }),
      createRoute({ getParentRoute: () => shell, path: "/c/$id", component: lazyRouteComponent(() => import("./pages/Collection.tsx"), "CollectionPage") }),
      createRoute({ getParentRoute: () => shell, path: "/partages", component: lazyRouteComponent(() => import("./pages/Collection.tsx"), "SharedPage") }),
      createRoute({
        getParentRoute: () => shell,
        path: "/recherche",
        validateSearch: (s: Record<string, unknown>) => ({
          q: text(s["q"]), ou: text(s["ou"]), collection: text(s["collection"]), personne: text(s["personne"]), jours: text(s["jours"])
        }),
        component: lazyRouteComponent(() => import("./pages/Search.tsx"), "SearchPage")
      }),
      createRoute({ getParentRoute: () => shell, path: "/formes", component: lazyRouteComponent(() => import("./pages/Shapes.tsx"), "ShapesPage") }),
      createRoute({ getParentRoute: () => shell, path: "/equipe", component: lazyRouteComponent(() => import("./pages/Team.tsx"), "TeamPage") }),
      createRoute({ getParentRoute: () => shell, path: "/corbeille", component: lazyRouteComponent(() => import("./pages/Trash.tsx"), "TrashPage") }),
      createRoute({ getParentRoute: () => shell, path: "/reglages", component: lazyRouteComponent(() => import("./pages/Settings.tsx"), "SettingsPage") }),
      createRoute({ getParentRoute: () => shell, path: "/reglages/api", component: lazyRouteComponent(() => import("./pages/ApiKeys.tsx"), "ApiKeysPage") }),
      createRoute({ getParentRoute: () => shell, path: "/reglages/ia", component: lazyRouteComponent(() => import("./pages/AiSettings.tsx"), "AiSettingsPage") })
    ]),
    createRoute({
      getParentRoute: () => signedIn,
      path: "/d/$id",
      validateSearch: (s: Record<string, unknown>) => ({ panneau: text(s["panneau"]), fil: text(s["fil"]), element: text(s["element"]) }),
      component: lazyRouteComponent(() => import("./editor/EditorPage.tsx"), "EditorPage")
    }),
    createRoute({ getParentRoute: () => signedIn, path: "/d/$id/presenter", component: lazyRouteComponent(() => import("./present/PreparePage.tsx"), "PreparePage") }),
    createRoute({ getParentRoute: () => signedIn, path: "/d/$id/direct", component: lazyRouteComponent(() => import("./present/SpeakerPage.tsx"), "SpeakerPage") }),
    createRoute({ getParentRoute: () => signedIn, path: "/d/$id/suivre", component: lazyRouteComponent(() => import("./present/FollowPage.tsx"), "FollowPage") })
  ]),
  createRoute({
    getParentRoute: () => root,
    path: "/connexion",
    validateSearch: (s: Record<string, unknown>) => ({ to: text(s["to"]), refus: text(s["refus"]) }),
    component: lazyRouteComponent(() => import("./pages/SignIn.tsx"), "SignInPage")
  }),
  createRoute({ getParentRoute: () => root, path: "/mot-de-passe/$token", component: lazyRouteComponent(() => import("./pages/SignIn.tsx"), "ResetPage") }),
  createRoute({ getParentRoute: () => root, path: "/invitation/$token", component: lazyRouteComponent(() => import("./pages/SignIn.tsx"), "InvitationPage") }),
  createRoute({
    getParentRoute: () => root,
    path: "/l/$token",
    validateSearch: (s: Record<string, unknown>) => ({ panneau: text(s["panneau"]), fil: text(s["fil"]) }),
    component: lazyRouteComponent(() => import("./editor/LinkPage.tsx"), "LinkPage")
  }),
  createRoute({ getParentRoute: () => root, path: "/l/$token/suivre", component: lazyRouteComponent(() => import("./editor/LinkPage.tsx"), "LinkFollowPage") }),
  createRoute({ getParentRoute: () => root, path: "/e/$token", component: lazyRouteComponent(() => import("./editor/LinkPage.tsx"), "EmbedPage") })
])

export const router = createRouter({ routeTree: routes, defaultPreload: "intent", scrollRestoration: true })
declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router
  }
}
