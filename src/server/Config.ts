import { Config, Context, Effect, Layer, Option, Redacted } from "effect"
import { says } from "../shared/messages.ts"

export interface StorageS3 {
  readonly kind: "s3"
  readonly endpoint: string
  readonly bucket: string
  readonly region: string
  readonly accessKeyId: string
  readonly secretAccessKey: Redacted.Redacted
}
export interface StorageDisk {
  readonly kind: "disk"
  readonly path: string
}

export class AppConfig extends Context.Service<AppConfig, {
  readonly port: number
  readonly publicUrl: string
  readonly name: string
  readonly version: string
  readonly databaseUrl: Redacted.Redacted
  readonly storage: StorageS3 | StorageDisk
  readonly backupsKept: number
  /** People may have an account here, with a password. Always true without an identity provider. */
  readonly passwords: boolean
  readonly oidc: {
    readonly issuer: string
    readonly clientId: string
    readonly clientSecret: Redacted.Redacted
    readonly label: string
    readonly scopes: string
    readonly groupsClaim: string
    readonly adminGroup: string
    /** Whoever is in one of them gets an account, without an invitation. */
    readonly memberGroups: ReadonlyArray<string>
    /** Anyone the provider lets in gets an account, without an invitation. */
    readonly open: boolean
    /** The addresses of this provider are right even when it does not say so. */
    readonly trustEmail: boolean
  } | null
  readonly ai: { readonly provider: "anthropic" | "openai"; readonly model: string; readonly baseUrl: string; readonly key: Redacted.Redacted } | null
}>()("obstilidraw/AppConfig") {
  static readonly layer = Layer.effect(
    AppConfig,
    Effect.gen(function*() {
      // An empty variable counts as absent: compose files pass them that way.
      const optional = (name: string) => Config.option(Config.String(name)).pipe(Config.map(Option.filter((v) => v.trim() !== "")))
      const text = (name: string, fallback: string) => optional(name).pipe(Config.map(Option.getOrElse(() => fallback)))
      const publicUrl = (yield* text("PUBLIC_URL", "http://localhost:3000")).replace(/\/+$/, "")
      const bucket = yield* optional("S3_BUCKET")
      const storage: StorageS3 | StorageDisk = Option.isSome(bucket)
        ? {
          kind: "s3",
          bucket: bucket.value,
          endpoint: (yield* Config.String("S3_ENDPOINT")).replace(/\/+$/, ""),
          region: yield* text("S3_REGION", "us-east-1"),
          accessKeyId: yield* Config.String("S3_ACCESS_KEY_ID"),
          secretAccessKey: yield* Config.Redacted("S3_SECRET_ACCESS_KEY")
        }
        : { kind: "disk", path: yield* text("DATA_DIR", "./data") }
      const aiKey = yield* optional("AI_API_KEY").pipe(Config.map(Option.map((key) => Redacted.make(key))))
      const provider = (yield* text("AI_PROVIDER", "anthropic")) === "openai" ? "openai" as const : "anthropic" as const
      const issuer = yield* optional("OIDC_ISSUER")
      return AppConfig.of({
        port: yield* Config.Port("PORT").pipe(Config.withDefault(3000)),
        publicUrl,
        name: yield* text("INSTANCE_NAME", new URL(publicUrl).host),
        version: yield* text("APP_VERSION", "dev"),
        databaseUrl: yield* Config.Redacted("DATABASE_URL"),
        storage,
        backupsKept: yield* Config.Int("BACKUPS_KEPT").pipe(Config.withDefault(30)),
        passwords: Option.isNone(issuer) || (yield* text("PASSWORD_LOGIN", "false")) === "true",
        oidc: Option.isNone(issuer) ? null : {
          issuer: issuer.value,
          clientId: yield* Config.String("OIDC_CLIENT_ID"),
          clientSecret: yield* Config.Redacted("OIDC_CLIENT_SECRET"),
          label: yield* text("OIDC_LABEL", says("Continue with SSO")),
          scopes: yield* text("OIDC_SCOPES", "openid email profile"),
          groupsClaim: yield* text("OIDC_GROUPS_CLAIM", "groups"),
          adminGroup: yield* text("OIDC_ADMIN_GROUP", ""),
          // The last two date from the time when some people could only read.
          memberGroups: (yield* Effect.forEach(["OIDC_MEMBER_GROUP", "OIDC_EDITOR_GROUP", "OIDC_READER_GROUP"], (name) => text(name, "")))
            .filter((name) => name !== ""),
          open: (yield* text("OIDC_OPEN", "false")) === "true",
          trustEmail: (yield* text("OIDC_TRUST_EMAIL", "false")) === "true"
        },
        ai: Option.isSome(aiKey)
          ? {
            provider,
            key: aiKey.value,
            model: yield* text("AI_MODEL", provider === "anthropic" ? "claude-sonnet-5-6" : "gpt-5"),
            baseUrl: yield* text("AI_BASE_URL", "")
          }
          : null
      })
    })
  )
}
