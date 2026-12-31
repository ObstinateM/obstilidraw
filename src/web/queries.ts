import { QueryClient, queryOptions, useQuery } from "@tanstack/react-query"
import { useSyncExternalStore } from "react"
import { api, ApiError, run } from "./api.ts"
import { savedQueries, saveQuery } from "./offline.ts"

export const client = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 5_000,
      networkMode: "always",
      retry: (count, error) => count < 2 && error instanceof ApiError && error.kind === "Unknown"
    },
    mutations: { networkMode: "always" }
  }
})

/** Lists kept on the device, so that the application opens without a network. */
const KEPT = ["me", "workspaces", "collections", "drawings", "recent", "libraries"]
client.getQueryCache().subscribe((event) => {
  if (event.type !== "updated" || event.action.type !== "success") return
  if (KEPT.includes(String(event.query.queryKey[0]))) void saveQuery(event.query.queryKey, event.query.state.data)
})
export const restoreQueries = async () => {
  for (const q of await savedQueries()) client.setQueryData(q.hash, q.data, { updatedAt: 1 })
}

export const me = queryOptions({ queryKey: ["me"], queryFn: () => run(api.system.me()), staleTime: 60_000 })
export const collections = queryOptions({ queryKey: ["collections"], queryFn: () => run(api.collections.list()), refetchInterval: 60_000 })
export const workspaces = queryOptions({ queryKey: ["workspaces"], queryFn: () => run(api.workspaces.list()), refetchInterval: 60_000 })
export const drawings = queryOptions({
  queryKey: ["drawings"],
  queryFn: () => run(api.drawings.list({ query: {} })),
  refetchInterval: 15_000
})
/** Who has the application open. Asking also tells the server that this person is still here. */
export const presence = queryOptions({ queryKey: ["presence"], queryFn: () => run(api.people.presence()), refetchInterval: 15_000 })
export const recent = queryOptions({ queryKey: ["recent"], queryFn: () => run(api.drawings.list({ query: { recent: "1" } })) })
export const trash = queryOptions({ queryKey: ["trash"], queryFn: () => run(api.drawings.list({ query: { trash: "1" } })) })
export const people = queryOptions({ queryKey: ["people"], queryFn: () => run(api.people.list()), staleTime: 60_000 })
/** Those this person may cancel or renew. */
export const invites = queryOptions({ queryKey: ["invites"], queryFn: () => run(api.people.invites()) })
export const libraries = queryOptions({ queryKey: ["libraries"], queryFn: () => run(api.libraries.list()) })
/** Everybody who can open a drawing without its link. */
export const audience = (id: string) =>
  queryOptions({ queryKey: ["drawing-members", id], queryFn: () => run(api.sharing.members({ params: { id } })), staleTime: 60_000 })
export const threads = (id: string) =>
  queryOptions({ queryKey: ["threads", id], queryFn: () => run(api.comments.list({ params: { id } })) })
export const versions = (id: string) =>
  queryOptions({ queryKey: ["versions", id], queryFn: () => run(api.drawings.versions({ params: { id } })) })

/** Marks lists as outdated after a change. */
export const refresh = (...keys: ReadonlyArray<string>) =>
  Promise.all(keys.map((key) => client.invalidateQueries({ queryKey: [key] })))

/** The signed-in person. Only for pages behind the sign-in check. */
export const useMe = () => {
  const { data } = useQuery(me)
  const user = data?.user
  if (data === undefined || user == null) throw new Error("Nobody is signed in")
  return { user, instance: data.instance, personalCollectionId: data.personalCollectionId, hasPassword: data.hasPassword }
}

const online = (f: () => void) => {
  window.addEventListener("online", f)
  window.addEventListener("offline", f)
  return () => {
    window.removeEventListener("online", f)
    window.removeEventListener("offline", f)
  }
}
export const useOnline = () => useSyncExternalStore(online, () => navigator.onLine)
