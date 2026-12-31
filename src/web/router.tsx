import { createRootRoute, createRoute, createRouter, lazyRouteComponent, Outlet, redirect, useRouterState } from "@tanstack/react-router"
import { renamed } from "./addresses.ts"
import { ApiError, setLink } from "./api.ts"
import { t } from "./i18n.ts"
import { belongsTo } from "./offline.ts"
import { client, me } from "./queries.ts"
import { Shell } from "./Shell.tsx"
import { Empty, LinkButton } from "./ui.tsx"

const Lost = ({ error }: { readonly error?: unknown }) => (
  <Empty title={error instanceof ApiError ? error.message : t("This page does not exist")}>
    <LinkButton to="/" kind="primary">{t("See my drawings")}</LinkButton>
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
    if (now.user === null) throw redirect({ to: "/sign-in", search: { to: location.href, refused: undefined } })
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
      createRoute({ getParentRoute: () => shell, path: "/shared", component: lazyRouteComponent(() => import("./pages/Collection.tsx"), "SharedPage") }),
      createRoute({
        getParentRoute: () => shell,
        path: "/search",
        validateSearch: (s: Record<string, unknown>) => ({
          q: text(s["q"]), where: text(s["where"]), collection: text(s["collection"]), person: text(s["person"]), days: text(s["days"])
        }),
        component: lazyRouteComponent(() => import("./pages/Search.tsx"), "SearchPage")
      }),
      createRoute({ getParentRoute: () => shell, path: "/shapes", component: lazyRouteComponent(() => import("./pages/Shapes.tsx"), "ShapesPage") }),
      createRoute({ getParentRoute: () => shell, path: "/accounts", component: lazyRouteComponent(() => import("./pages/Accounts.tsx"), "AccountsPage") }),
      createRoute({ getParentRoute: () => shell, path: "/trash", component: lazyRouteComponent(() => import("./pages/Trash.tsx"), "TrashPage") }),
      createRoute({ getParentRoute: () => shell, path: "/settings", component: lazyRouteComponent(() => import("./pages/Settings.tsx"), "SettingsPage") }),
      createRoute({ getParentRoute: () => shell, path: "/settings/api", component: lazyRouteComponent(() => import("./pages/ApiKeys.tsx"), "ApiKeysPage") }),
      createRoute({ getParentRoute: () => shell, path: "/settings/ai", component: lazyRouteComponent(() => import("./pages/AiSettings.tsx"), "AiSettingsPage") })
    ]),
    createRoute({
      getParentRoute: () => signedIn,
      path: "/d/$id",
      validateSearch: (s: Record<string, unknown>) => ({ panel: text(s["panel"]), thread: text(s["thread"]), element: text(s["element"]) }),
      component: lazyRouteComponent(() => import("./editor/EditorPage.tsx"), "EditorPage")
    }),
    createRoute({ getParentRoute: () => signedIn, path: "/d/$id/present", component: lazyRouteComponent(() => import("./present/PreparePage.tsx"), "PreparePage") }),
    createRoute({ getParentRoute: () => signedIn, path: "/d/$id/live", component: lazyRouteComponent(() => import("./present/SpeakerPage.tsx"), "SpeakerPage") }),
    createRoute({ getParentRoute: () => signedIn, path: "/d/$id/follow", component: lazyRouteComponent(() => import("./present/FollowPage.tsx"), "FollowPage") }),
    createRoute({ getParentRoute: () => signedIn, path: "/d/$id/screen", component: lazyRouteComponent(() => import("./present/ScreenPage.tsx"), "ScreenPage") })
  ]),
  createRoute({
    getParentRoute: () => root,
    path: "/sign-in",
    validateSearch: (s: Record<string, unknown>) => ({ to: text(s["to"]), refused: text(s["refused"]) }),
    component: lazyRouteComponent(() => import("./pages/SignIn.tsx"), "SignInPage")
  }),
  createRoute({ getParentRoute: () => root, path: "/password/$token", component: lazyRouteComponent(() => import("./pages/SignIn.tsx"), "ResetPage") }),
  createRoute({ getParentRoute: () => root, path: "/invitation/$token", component: lazyRouteComponent(() => import("./pages/SignIn.tsx"), "InvitationPage") }),
  createRoute({
    getParentRoute: () => root,
    path: "/l/$token",
    validateSearch: (s: Record<string, unknown>) => ({ panel: text(s["panel"]), thread: text(s["thread"]) }),
    component: lazyRouteComponent(() => import("./editor/LinkPage.tsx"), "LinkPage")
  }),
  createRoute({ getParentRoute: () => root, path: "/l/$token/follow", component: lazyRouteComponent(() => import("./editor/LinkPage.tsx"), "LinkFollowPage") }),
  createRoute({ getParentRoute: () => root, path: "/e/$token", component: lazyRouteComponent(() => import("./editor/LinkPage.tsx"), "EmbedPage") })
])

const current = renamed(window.location.pathname, window.location.search)
if (current !== null) window.history.replaceState(window.history.state, "", current + window.location.hash)

export const router = createRouter({ routeTree: routes, defaultPreload: "intent", scrollRestoration: true })
declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router
  }
}
