# better-auth 部署在 Cloudflare Workers：调研

调研日期：2026-11-24。只用一手来源：better-auth 官方文档与 GitHub 源码（`main` 分支）、Cloudflare 官方文档、Apple 官方文档、RFC 8628 / RFC 9449。凡引用 GitHub 源码，均指调研当日的 `main`。

## 结论摘要

- **better-auth 能跑在 Workers 上，官方有 Cloudflare 指南。** 依赖 `node:crypto` 与 `AsyncLocalStorage`，需要 Node.js 兼容（compatibility date ≥ 2026-08-04 默认开启，之前需 `nodejs_compat`）。当前最新版本 v1.7.27（2026-11-20）。置信度：高。
- **D1 是原生支持的数据库**：直接 `database: env.DB`，内置 D1 方言（Kysely 体系）。D1 不支持交互式事务，better-auth 改用 `batch()`。CLI 连不上 D1，迁移要走 `getMigrations` 端点，或 `generate` 出 SQL 后自行套用。置信度：高（最后一种做法为推断）。
- **Durable Object SQLite 没有官方或文档化的 adapter。** 文档与源码都没有。置信度：高（指“没有”）。
- **Workers KV 不能作为 `secondaryStorage`**，官方指南明确禁止。会话与限流应放 D1（`storage: "database"`）或自实现原子的 `customStorage`。置信度：高。
- **跨源 SPA**：cookie 默认 `SameSite=Lax`、`HttpOnly`。官方对跨域只给两条路：反向代理同域，或共享父域加 `crossSubDomainCookies`。另一条路是 Bearer 插件（`set-auth-token` 头）。置信度：高。
- **JWT 插件提供 `/token` 与 `/jwks`**，默认 EdDSA/Ed25519，有效期 15 分钟。别的服务可用 JWKS 本地验签，不必查库。Workers Web Crypto 支持 Ed25519 验签。置信度：高。
- **Expo 有官方插件 `@better-auth/expo`，Electron 有官方插件 `@better-auth/electron`**（1.5 起）。Electron 流程：系统浏览器、自定义协议深链、PKCE 授权码交换，另有手动粘贴授权码兜底。置信度：高。
- **原生 idToken 登录**支持 Google、Apple（Expo 文档另列 Facebook）。GitHub provider 没有 idToken 校验，原生端只能走浏览器重定向。置信度：高。
- **Apple 4.8 适用于 Sigo 的情形**：用 Google/GitHub 建立主账号，就必须同时提供一个满足三项条件的等价登录服务。5.1.1(v) 要求 App 内可删除账号，支持 Sign in with Apple 的应调用 REST API 撤销 token。better-auth 源码中未见 Apple token 撤销实现。置信度：高（指南原文）/ 中（better-auth 未实现撤销）。
- **better-auth 有 RFC 8628 设备授权插件 `deviceAuthorization`**，适合 `sigo login`。独立模式下 `/device/token` 返回 better-auth 会话 token。置信度：高。
- **Workers 风险**：Free 计划 CPU 每请求 10 ms，Paid 默认 30 s。scrypt 哈希密码在 Free 计划下有风险，不用密码则不触发。限流必须配置 `cf-connecting-ip`，否则所有客户端共享一个桶。置信度：高。

---

## 1. better-auth 能否运行在 Cloudflare Workers

- **官方指南**：[better-auth Cloudflare Guide](https://better-auth.com/docs/guides/cloudflare)（[markdown 版](https://better-auth.com/docs/guides/cloudflare.md)）。安装文档的框架 tab 里也有 `cloudflare-workers`，并链接到该指南（[installation.mdx 源码](https://github.com/better-auth/better-auth/blob/main/docs/content/docs/installation.mdx)）。
- **Node.js 兼容**：指南说明 better-auth 依赖 `node:crypto` 与 `AsyncLocalStorage`。compatibility date ≥ `2026-08-04` 时 Workers 默认开启 Node.js 兼容，更早的日期要加 `"compatibility_flags": ["nodejs_compat"]`（[guide](https://better-auth.com/docs/guides/cloudflare)）。Cloudflare 侧原文：“For compatibility dates of `2026-08-04` or later, Workers enables both `nodejs_compat` and `nodejs_compat_v2` by default.”（[Workers Node.js 兼容](https://developers.cloudflare.com/workers/runtime-apis/nodejs/)）。同页列出 crypto 与 AsyncLocalStorage 为 supported，并提供只开 ALS 的 `nodejs_als` 标志。
- **环境变量**：better-auth 读 `process.env`。`nodejs_compat_populate_process_env` 在 compatibility date ≥ 2025-04-01 时默认开启（[Cloudflare process](https://developers.cloudflare.com/workers/runtime-apis/nodejs/process/)）。日期更早的项目改用 `import { env } from "cloudflare:workers"` 读取（[guide](https://better-auth.com/docs/guides/cloudflare.md)）。
- **数据库连接**：Workers 不允许跨请求复用 I/O。模块作用域的 auth 实例不能持有 `pg` / `mysql2` 连接池，经 Hyperdrive 也不行，应使用 HTTP 驱动（[guide](https://better-auth.com/docs/guides/cloudflare.md)）。D1 是 binding，不受这条限制。
- **后台任务**：可把 `cloudflare:workers` 的 `waitUntil` 传给 `advanced.backgroundTasks.handler`（[guide](https://better-auth.com/docs/guides/cloudflare.md)）。
- **密码哈希**：默认 `scrypt`，可用 `password.hash/verify` 自定义（[Security](https://www.better-auth.com/docs/reference/security)）。Sigo 不用密码，不展开。
- **版本**：GitHub 最新 release `v1.7.27`，发布于 2026-11-20；`packages/better-auth/package.json` 中的 `version` 也是 `1.7.27`（[releases](https://github.com/better-auth/better-auth/releases)）。

## 2. 数据库适配

### D1

- **原生支持**：1.5 发布说明原文 “Better Auth now natively supports Cloudflare D1 … Pass your D1 binding directly”，示例为 `database: env.DB, // D1 binding, auto-detected`。同文写道 “D1 does not support interactive transactions — Better Auth uses D1's `batch()` API for atomicity instead.”（[Better Auth 1.5 博客源码](https://github.com/better-auth/better-auth/blob/main/docs/content/blogs/1-5.mdx)）。
- **实现位置**：`packages/kysely-adapter/src/d1-sqlite-dialect.ts`，是一个基于 Kysely `SqliteAdapter` / `SqliteQueryCompiler` 的自定义 D1 Dialect，用 D1 的 `batch` 和 `PRAGMA` 做 introspection（[源码](https://github.com/better-auth/better-auth/blob/main/packages/kysely-adapter/src/d1-sqlite-dialect.ts)）。也就是说，D1 走内置 Kysely 路径，不需要第三方 `kysely-d1`。
- **Drizzle / Prisma + D1**：也可以用。数据库文档指向 Drizzle 和 Prisma 各自的 D1 指南（[Database 概念](https://www.better-auth.com/docs/concepts/database)）。
- **binding 作用域**：文档示例有两种写法：在模块作用域用 `import { env } from "cloudflare:workers"` 构造 auth（[database.mdx](https://github.com/better-auth/better-auth/blob/main/docs/content/docs/concepts/database.mdx)），或在 `fetch(request, env)` 里按请求构造（[1.5 博客](https://github.com/better-auth/better-auth/blob/main/docs/content/blogs/1-5.mdx)）。

### 迁移

- CLI 的 `migrate` 只支持内置 Kysely adapter。`generate` 对 Kysely 产出 SQL 文件，对 Drizzle / Prisma 产出 ORM schema（[Database 概念](https://www.better-auth.com/docs/concepts/database)）。当前文档里的命令写作 `npx auth@latest migrate` / `npx auth@latest generate`（[SQLite adapter](https://www.better-auth.com/docs/adapters/sqlite)），1.5 起 CLI 叫 “Auth CLI”（[1.5 博客](https://github.com/better-auth/better-auth/blob/main/docs/content/blogs/1-5.mdx)）。
- D1 只能经 Worker 访问，CLI 无法直连。官方给的做法是在 Worker 里暴露一个端点，调用 `getMigrations(auth.options)` 后再 `runMigrations()`。`getMigrations` 仅限 Kysely adapter（[database.mdx “Example: Cloudflare D1”](https://github.com/better-auth/better-auth/blob/main/docs/content/docs/concepts/database.mdx)）。
- 运行时 schema 校验：auth 实例首次使用时会检查表和列，可用 `advanced.database.validateSchema: false` 关闭（同上）。
- 核心表：`user`、`session`、`account`、`verification`（[Database 概念](https://www.better-auth.com/docs/concepts/database)）。

### Durable Object SQLite

- better-auth 文档与源码中**没有** DO SQLite adapter。在仓库里搜 `DurableObject`，只命中 CLI 的 `cloudflare-virtual-modules.ts`，那是 CLI 加载配置时为 `cloudflare:workers` 模块做的桩（[源码](https://github.com/better-auth/better-auth/blob/main/packages/cli/src/utils/cloudflare-virtual-modules.ts)）。
- Cloudflare 侧，`ctx.storage.sql.exec()` 是同步 API，存储私有于单个 DO 实例，原文 “A Durable Object's attached storage is private to its unique instance and cannot be accessed by other objects.”。该页未提及任何 ORM 或 adapter（[DO SQLite Storage API](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/)）。要用 DO 存账号数据，需自写 adapter 并把所有账号请求路由到同一个 DO（未核实可行性）。

### Secondary storage（KV）

- 接口：`get`、`getAndDelete`、`increment(key, ttl)`、`set(key, value, ttl?)`、`delete`。用途包括会话、verification、限流计数（[Database 概念](https://www.better-auth.com/docs/concepts/database)）。
- **KV 不可用**：官方 Cloudflare 指南写明 KV 不能用于 `secondaryStorage`，理由是最终一致、过期时间不能短于 60 秒、没有原子操作，并建议用 Redis 一类的存储（[guide](https://better-auth.com/docs/guides/cloudflare.md)）。Cloudflare 侧也写明 “Changes may take up to 60 seconds or more to be visible in other global network locations”（[How KV works](https://developers.cloudflare.com/kv/concepts/how-kv-works/)）。
- 不配 secondary storage 时，会话存在主数据库（即 D1）里。

## 3. 会话

### 生命周期

- 默认 7 天过期。会话被使用且距上次刷新超过 `updateAge`（默认 1 天）时，过期时间顺延 `expiresIn`。可设 `disableSessionRefresh`；面向读副本场景有 `deferSessionRefresh`。`freshAge` 默认 1 天（[Session Management](https://www.better-auth.com/docs/concepts/session-management)）。
- `cookieCache` 会额外写一个 `session_data` cookie，可以免去查库。代价是被撤销的会话在缓存 `maxAge` 内仍然有效。编码可选 `jwt`，默认 HS256，用 better-auth secret 签名；JWT 插件开 `sessionCookieCache: true` 后改用 JWKS 的非对称密钥（同上）。

### Cookie 与跨源 SPA

- 默认属性：`sameSite: "lax"`、`httpOnly: true`、`path: "/"`，`secure` 取决于是否带安全前缀，可被 `advanced.defaultCookieAttributes` 和单个 cookie 的 attributes 覆盖（[cookies/index.ts](https://github.com/better-auth/better-auth/blob/main/packages/better-auth/src/cookies/index.ts)，[Options](https://www.better-auth.com/docs/reference/options)）。
- 名称形如 `${prefix}.session_token`，默认前缀 `better-auth`。`advanced.crossSubDomainCookies: { enabled, domain }` 用于子域共享。文档提醒 Safari ITP 在 API 与前端不同域时会挡 cookie，给出的方案只有两种：反向代理同域，或共享父域加跨子域 cookie（[Cookies](https://www.better-auth.com/docs/concepts/cookies)）。该页**未讨论** `SameSite=None` 或 `Partitioned`。
- `trustedOrigins`：默认只信任 `baseURL`，其余来源要显式添加，支持静态数组和函数（[Options](https://www.better-auth.com/docs/reference/options)）。Hono 集成示例里，CORS 设置 `credentials: true` 加显式 origin，同一 origin 同时写进 `trustedOrigins`。同页原文 “The Better Auth client sends credentials by default”（[Hono 集成](https://www.better-auth.com/docs/integrations/hono)）。

### Bearer 插件

- `bearer()` 让 `Authorization: Bearer <session token>` 等同于 cookie 会话。登录响应头 `set-auth-token` 会返回 token，服务端 `auth.api.getSession({ headers })` 可以直接识别。选项 `requireSignature` 默认 `false`。文档警告这个插件只适合“不支持 cookie 的 API”，用不好容易出安全问题（[Bearer](https://www.better-auth.com/docs/plugins/bearer)）。

### JWT 插件 / JWKS（供 relay 免查库验签）

- `/token` 端点（或 `authClient.token()`）签发 JWT；`getSession` 响应带 `set-auth-jwt` 头。`/jwks` 发布公钥，可缓存，遇到未知 `kid` 时重新拉取。验证示例用 `jose` 的 `createRemoteJWKSet` + `jwtVerify`，`issuer` / `audience` 默认取 baseURL（[JWT](https://www.better-auth.com/docs/plugins/jwt)）。
- 默认 EdDSA / Ed25519，也支持 ES256、RS256、PS256 等。默认有效期 15 分钟（`expirationTime`）。`rotationInterval` 可自动轮换，`gracePeriod` 默认 30 天。`definePayload` 自定义 claims，默认放整个 user 对象。私钥默认用 AES-256-GCM 加密存库。`jwks.remoteUrl` 和 `jwksPath` 可改发布位置（同上）。
- 文档原话称它 “not meant as a replacement for the session”（同上）。
- Workers Web Crypto 的 sign/verify 支持 Ed25519 和 ECDSA P-256（[Web Crypto](https://developers.cloudflare.com/workers/runtime-apis/web-crypto/)），relay DO 内可以本地验 EdDSA/ES256 JWT。

## 4. OAuth 回调与各端

- **回调形状**：默认 `redirectURI` 为 `/api/auth/callback/${providerName}`，可单独覆盖（[OAuth 概念](https://www.better-auth.com/docs/concepts/oauth)）；`basePath` 默认 `/api/auth`（[Options](https://www.better-auth.com/docs/reference/options)）。回调端点 `/callback/:id` 同时接受 GET 和 POST。POST（例如 Apple 的 form_post）会被 302 成 GET，源码注释说这样做是为了让 cookie 能随请求发出（[callback.ts](https://github.com/better-auth/better-auth/blob/main/packages/better-auth/src/api/routes/callback.ts)）。
- **baseURL**：未设置时读 `BETTER_AUTH_URL`，再没有就从请求推断。官方警告不要依赖推断。对象形式 `{ allowedHosts, protocol, fallback }` 支持多域名；forwarded 头默认忽略，需 `advanced.trustedProxyHeaders: true` 才生效（[Options](https://www.better-auth.com/docs/reference/options)，[Dynamic Base URL](https://www.better-auth.com/docs/guides/dynamic-base-url)）。

### Expo / React Native

- 包：`better-auth` + `@better-auth/expo`，客户端还需 `expo-secure-store`、`expo-network`，社交登录另需 `expo-linking`、`expo-web-browser`、`expo-constants`。服务端加 `expo()`，客户端加 `expoClient({ scheme, storage, ... })`（[Expo 集成](https://www.better-auth.com/docs/integrations/expo)）。
- `app.json` 的 scheme（如 `myapp://`）要写进 `trustedOrigins`，支持通配。开发期的 `exp://` 通配只应在 development 使用（同上）。
- `signIn.social` 的相对 `callbackURL` 会经 `Linking.createURL` 转成深链；原生端不会自动跳转，需要自行导航（同上）。
- cookie 存在 SecureStore，自动附加到 auth 请求。调用自家 API 时用 `authClient.getCookie()` 拼 `Cookie` 头，并设 `credentials: "omit"`（同上）。
- 服务端插件读取 `expo-origin` 头来覆盖 origin，以通过来源校验；可用 `disableOriginOverride` 关闭（[expo 源码](https://github.com/better-auth/better-auth/blob/main/packages/expo/src/index.ts)）。

### Electron

- 官方 `@better-auth/electron`（1.5 新增）（[Electron 集成](https://www.better-auth.com/docs/integrations/electron)，[1.5 博客](https://github.com/better-auth/better-auth/blob/main/docs/content/blogs/1-5.mdx)）。流程：`requestAuth()` 打开系统浏览器访问 Web 登录页（`signInURL`）；Web 端用 `electronProxyClient` 加 `ensureElectronRedirect()`，并保留 PKCE 和 state；之后经自定义协议深链回到 App，由主进程用 code verifier 交换会话。
- 服务端 `electron()`，选项含 `codeExpiresIn`（默认 300 s）、`redirectCookieExpiresIn`、`clientID`。协议 scheme 写进 `trustedOrigins`，形如 `"com.example.app:/"`（同上）。
- **手动兜底**：深链不可靠时（文档列举了某些 Linux 桌面环境、沙箱浏览器、未注册为默认处理器等情况），Web 端显示 32 字符的一次性授权码，用户粘贴进 App，由 `window.authenticate()` 交换（同上）。
- 安全要求：authClient 不得暴露给 renderer，应走 IPC bridge；`contextIsolation: true`、`nodeIntegration: false`（同上）。
- 注意：Electron 方案依赖一个**跑 better-auth 客户端的 Web 前端**作为登录页。

### idToken 原生登录

- `signIn.social({ provider, idToken: { token, nonce?, accessToken? } })` 不经过重定向，服务端验签后直接登录。Expo 文档列出 Google、Apple、Facebook（[Expo 集成](https://www.better-auth.com/docs/integrations/expo)，[Apple](https://www.better-auth.com/docs/authentication/apple)）。
- provider 级 `verifyIdToken` 可替换内置校验，`disableIdTokenSignIn` 可关闭（[OAuth 概念](https://www.better-auth.com/docs/concepts/oauth)）。
- GitHub provider 源码中没有 idToken 相关实现（[github.ts](https://github.com/better-auth/better-auth/blob/main/packages/core/src/social-providers/github.ts)），GitHub 只能走浏览器重定向。

## 5. Sign in with Apple

### App Store Review Guideline 4.8（原文，摘自 [App Review Guidelines](https://developer.apple.com/app-store/review/guidelines/)）

> Apps that use a third-party or social login service (such as Facebook Login, Google Sign-In, Log in with X, Sign In with LinkedIn, Login with Amazon, or WeChat Login) to set up or authenticate the user's primary account with the app must also offer as an equivalent option another login service with the following features:
>
> - the login service limits data collection to the user's name and email address;
> - the login service allows users to keep their email address private as part of setting up their account; and
> - the login service does not collect interactions with your app for advertising purposes without consent.

“primary account”指用户在 App 中用于识别身份、登录和访问功能的账号。豁免条件有五条：仅用自家账号体系；替代应用市场；要求现有教育或企业账号；政府或行业电子身份；特定第三方服务的客户端（同上）。

- 指南原文**没有点名**必须使用 Sign in with Apple，只要求提供满足三项特征的“another login service”。Sign in with Apple 满足这三项，属于推断。
- Sigo 若在 iOS 上用 Google/GitHub 建立主账号，不落入上述五条豁免（推断）。

### 5.1.1(v) 账号删除

- 原文：“If your app supports account creation, you must also offer account deletion within the app.”（[Guidelines](https://developer.apple.com/app-store/review/guidelines/)）
- 细则：必须能删除整个账号记录及相关个人数据，只停用不够；可以跳转网页完成，但要直链到删除页；不得要求打电话或发邮件；允许非即时完成，但要告知时长。原文 “Apps that support Sign in with Apple should use the Sign in with Apple REST API to revoke user tokens.”（[Offering account deletion](https://developer.apple.com/support/offering-account-deletion-in-your-app/)）
- 撤销端点：`POST https://appleid.apple.com/auth/revoke`，参数 `client_id`、`client_secret`、`token`（refresh 或 access token）、`token_type_hint`。成功或 token 已失效时返回 200、无 body。前提是持有用户的 refresh token 或 access token（[Revoke tokens](https://developer.apple.com/documentation/signinwithapplerestapi/revoke-tokens)）。

### Apple 侧配置

- Services ID：注册的所有顶级域和子域都要验证；return URL 必须是绝对 URL，带 scheme、host、path。组织上限 100 个 URL。每个 primary app 最多 2 把私钥。使用匿名邮箱中转（Private Email Relay）要先注册发信域，并通过 SPF/DKIM 认证。服务器到服务器通知端点需要 TLS 1.2+，事件包括邮件转发偏好变更、用户删除 App 账号、永久删除 Apple 账号（[Configuring your environment](https://developer.apple.com/documentation/signinwithapple/configuring-your-environment-for-sign-in-with-apple)）。
- 同页原文 “For users to authenticate with your web service, you must have an existing app in the App Store that uses Sign in with Apple.”，即 Web 端 Sign in with Apple 以已有启用该能力的 App ID 为前提。“existing app in the App Store”是否要求已上架，见未核实清单。
- client secret JWT：header `alg: ES256`、`kid`；claims `iss` 为 Team ID，`iat`，`exp` 最多 `15777000` 秒（约 6 个月）之后，`aud` 为 `https://appleid.apple.com`，`sub` 为用作 `client_id` 的 App ID 或 Services ID。用 P-256 + SHA-256 的 ECDSA 签名（[Creating a client secret](https://developer.apple.com/documentation/accountorganizationaldatasharing/creating-a-client-secret)）。

### better-auth Apple provider

- 配置 `clientId`（Services ID）、`clientSecret`、可选 `appBundleIdentifier`。文档示例用 `jose` 在异步函数里生成 clientSecret，有效期 180 天，并提醒要在过期前重新生成。`https://appleid.apple.com` 要写进 `trustedOrigins`。return URL 形如 `https://yourdomain.com/api/auth/callback/apple`，不接受 `localhost` 或非 HTTPS（[Apple](https://www.better-auth.com/docs/authentication/apple)）。
- 原生 iOS 的 idToken audience 是 bundle ID 而不是 Services ID，必须配 `appBundleIdentifier`，否则会报 `JWTClaimValidationFailed`。多个 audience 可传数组（同上）。源码中 audience 的取值顺序是 `audience` → `appBundleIdentifier` → `clientId`（[apple.ts](https://github.com/better-auth/better-auth/blob/main/packages/core/src/social-providers/apple.ts)）。
- 重定向授权固定为 `responseMode: "form_post"`、`responseType: "code id_token"`（同上源码）。回调 POST 的处理见第 4 节。
- Apple 只在首次授权时返回 email，之后无法再取，需要首登时保存（[Apple](https://www.better-auth.com/docs/authentication/apple)）。
- **token 撤销**：核心类型里有可选的 `revokeToken` 接口（[oauth-provider.ts](https://github.com/better-auth/better-auth/blob/main/packages/core/src/oauth2/oauth-provider.ts)），但 `apple.ts` 没有实现它，在仓库里搜 `auth/revoke` 也没有调用 Apple 端点的代码。删除用户时是否自动撤销 Apple token，见未核实清单，倾向于需要自行实现。

## 6. 设备码登录（RFC 8628）

- 插件：服务端 `deviceAuthorization`（`better-auth/plugins`），客户端 `deviceAuthorizationClient`（`better-auth/client/plugins`）。文档注明实现 RFC 8628，适用于 CLI 等设备（[Device Authorization](https://www.better-auth.com/docs/plugins/device-authorization)）。
- 端点：`POST /device/code` 签发 device_code 和 user_code；`GET /device` 校验 user code 并绑定当前会话，调用时必须已登录；`POST /device/token` 供设备轮询；`POST /device/approve` 和 `/device/deny` 由已登录用户决定。只有绑定的那个会话能批准或拒绝（同上）。
- 选项：`verificationUri`（默认 `/device`）、`expiresIn`（默认 30 分钟）、`interval`（默认 5 秒）、`userCodeLength`（默认 8）、`deviceCodeLength`（默认 40）、`generateUserCode` / `generateDeviceCode`、`validateClient`（对 `/device/code` 和 `/device/token` 都生效，拒绝时返回 `invalid_client`）、`onDeviceAuthRequest`（同上）。
- user code：默认字母表为大写字母加数字 2–9，去掉 0、O、1、I；不区分大小写，输入时容忍连字符和空格。连续三次生成冲突时返回 `server_error`。`/device` 的限流为每个 code 生命周期窗口内 5 次（同上）。RFC 8628 §6.1 建议的是 base-20 无元音字符集 `BCDFGHJKLMNPQRSTVWXZ`、8 位，熵 20^8（[RFC 8628](https://www.rfc-editor.org/rfc/rfc8628)）。better-auth 默认字母表与 RFC 建议不同，可用 `generateUserCode` 改成 RFC 的形式。
- 轮询错误码：`authorization_pending`、`slow_down`、`access_denied`、`expired_token`、`invalid_client`、`invalid_grant`（[Device Authorization](https://www.better-auth.com/docs/plugins/device-authorization)），对应 RFC 8628 §3.5。RFC 规定收到 `slow_down` 后，本次及之后的轮询间隔都必须增加 5 秒；响应缺少 `interval` 时默认按 5 秒（[RFC 8628 §3.2/§3.5](https://www.rfc-editor.org/rfc/rfc8628)）。
- 返回内容：独立模式下，`/device/token` 在 `access_token` 字段返回 **better-auth 会话 token**。与 `@better-auth/oauth-provider` 的 `oauthDeviceAuthorization()` 组合时，改由 `/oauth2/token` 签发带 audience 的 JWT，申请 `offline_access` 时附带 refresh token（[Device Authorization](https://www.better-auth.com/docs/plugins/device-authorization)）。grant type 为 `urn:ietf:params:oauth:grant-type:device_code`（同上源码文档，对应 RFC §3.4）。
- 与 RFC 章节的对应：§3.1 请求 ↔ `/device/code`；§3.2 响应字段（`device_code`、`user_code`、`verification_uri`、`verification_uri_complete`、`expires_in`、`interval`）；§3.3 用户交互 ↔ `/device` 验证页；§3.4/§3.5 ↔ `/device/token`；§5.4 远程钓鱼 ↔ 文档要求审批页显示客户端信息并要求显式批准（[RFC 8628](https://www.rfc-editor.org/rfc/rfc8628)，[device-authorization.mdx](https://github.com/better-auth/better-auth/blob/main/docs/content/docs/plugins/device-authorization.mdx)）。

## 7. 其他相关能力

- **multi-session**：同一浏览器内保持多个账号的会话并可切换，`maximumSessions` 默认每设备 5 个（[Multi Session](https://www.better-auth.com/docs/plugins/multi-session)）。
- **passkey**：独立包 `@better-auth/passkey`，底层是 SimpleWebAuthn（[Passkey](https://www.better-auth.com/docs/plugins/passkey)）。Expo 和 Electron 下能否使用未核实。
- **one-time token**：`/one-time-token/generate` 要求已登录，为当前会话生成单次 token，默认 3 分钟过期；`/one-time-token/verify` 返回绑定的会话。文档定位是跨域认证（[One-Time Token](https://www.better-auth.com/docs/plugins/one-time-token)）。
- **API key**：独立包 `@better-auth/api-key`。功能包括创建、验证（`/api-key/verify` 仅服务端可调）、过期、剩余次数与补充（refill）、单 key 限流、权限、由 API key 派生会话、secondary storage 模式；key 可归属用户或组织（[API Key](https://www.better-auth.com/docs/plugins/api-key)，[api-key/index.mdx](https://github.com/better-auth/better-auth/blob/main/docs/content/docs/plugins/api-key/index.mdx)）。
- **限流**：生产环境默认开启，10 秒内 100 次；`/sign-in/email` 为 10 秒 3 次。默认存在内存里，文档明说不适合 serverless。可选 `storage: "database"`（需迁移 rate limit 表）、`"secondary-storage"` 或 `customStorage.consume`，后者必须在一次操作内完成检查和递增（[Rate Limit](https://www.better-auth.com/docs/concepts/rate-limit)）。在 Workers 上需配置 `advanced.ipAddress.ipAddressHeaders: ["cf-connecting-ip"]`，否则同一路径的所有客户端共享一个桶（[guide](https://better-auth.com/docs/guides/cloudflare.md)）。
- **DPoP（RFC 9449）**：只出现在 `@better-auth/oauth-provider` 和 MCP 相关包中。支持签发 DPoP 绑定 token，`verifyAccessTokenRequest` 会校验 proof（[oauth-provider tokens#dpop](https://www.better-auth.com/docs/plugins/oauth-provider/tokens)，[resource-server](https://www.better-auth.com/docs/plugins/oauth-provider/resource-server)，[RFC 9449](https://datatracker.ietf.org/doc/html/rfc9449)）。普通会话、Bearer 插件和 JWT 插件都不涉及 DPoP。

## 8. Workers 上的风险

- **CPU**：Free 计划每个 HTTP 请求 10 ms；Paid 默认 30 s，最高可设 5 分钟。内存每 isolate 128 MB。全局作用域代码的启动时间上限 1 s（[Workers limits](https://developers.cloudflare.com/workers/platform/limits/)）。scrypt 在 10 ms 预算下有超时风险（推断），无密码方案不涉及。JWT 签名和 JWKS 私钥解密的开销未实测。
- **冷启动**：受上面 1 s 启动上限约束。better-auth 加各插件的包体积和初始化耗时未实测。
- **D1 一致性**：不使用 Sessions API 时，所有查询都走主库。开启读副本后必须用 `withSession()`，并通过 bookmark 获得“读到自己的写”等顺序一致性保证（[D1 read replication](https://developers.cloudflare.com/d1/best-practices/read-replication/)）。better-auth 的 D1 方言是否使用 Sessions API 未核实。1.5 新增的 `deferSessionRefresh` 面向读副本场景（[1.5 博客](https://github.com/better-auth/better-auth/blob/main/docs/content/blogs/1-5.mdx)）。D1 不支持交互式事务，better-auth 用 `batch()` 保证原子性（同上）。
- **baseURL / 自定义域**：显式设置 `baseURL` 或 `BETTER_AUTH_URL`，不要依赖请求推断。多域名时用 `allowedHosts`；forwarded 头默认不被信任。cookie 的 `Secure` 标志受 `protocol` 和 `NODE_ENV` 影响，可用 `advanced.useSecureCookies` 强制（[Options](https://www.better-auth.com/docs/reference/options)）。Workers 上 `NODE_ENV` 的取值是否为 `production` 未核实，建议显式设 `useSecureCookies`。
- **cookieCache 与撤销**：开启后，被撤销的会话在 `maxAge` 内仍然有效（[Session Management](https://www.better-auth.com/docs/concepts/session-management)）。JWT 插件同理，在 15 分钟有效期内无法撤销（推断）。

## 未核实 / 待验证

1. better-auth 的 D1 方言是否使用、能否配合 D1 Sessions API（读副本）。
2. `deleteUser` 时是否自动调用 Apple `/auth/revoke`。源码中未见实现，倾向于需要自行实现。
3. Apple 文档里 “must have an existing app in the App Store” 对 Web 端 Services ID 的实际含义：是要求 App 已上架，还是已注册的 App ID 即可。
4. passkey 插件在 Expo（React Native）和 Electron 中是否可用。
5. Workers Free 计划下，better-auth 冷启动与 JWT 签名的 CPU 实测耗时。
6. Workers 运行时里 `process.env.NODE_ENV` 的取值，及其对 cookie `Secure` 的影响。
7. 跨源 SPA 使用 `SameSite=None` 跨站 cookie 的可行性（尤其 Safari ITP、第三方 cookie 限制）。官方文档未覆盖。
8. 在 DO SQLite 上自写 better-auth adapter 的可行性与一致性（同步 `sql.exec`、单 DO 串行化）。
9. 设备授权独立模式返回的会话 token 能否经 Bearer 插件换取 JWT 插件的 `/token`（推断可以，未实测）。
10. Electron 插件要求 Web 登录页与 auth 服务的部署关系（同源，或跨源时 cookie 如何工作）。

## 对 Sigo 的含义

- better-auth 可以作为 Worker 部署，与现有 relay Worker 同属一个 Cloudflare 账号；账号数据存 D1 有官方支持，存 DO SQLite 没有。
- KV 不能承担会话或限流存储。不引入外部 Redis 时，这两类数据落在 D1。
- relay DO 可以用 JWT 插件的 JWKS 本地验签（Ed25519/ES256 均受 Web Crypto 支持），不必每次查询账号库；代价是 token 有效期内无法撤销。
- Web SPA 与 Worker 不同源：官方推荐的 cookie 方案是同域代理或共享父域；也可用 Bearer 插件改用头部 token。
- 四类客户端都有官方路径：Expo 用 `@better-auth/expo`，Electron 用 `@better-auth/electron`（依赖一个 Web 登录页），CLI 用 `deviceAuthorization`，Web 用标准 client。GitHub 在原生端只能走浏览器重定向；Google 和 Apple 可以走 idToken。
- iOS 提供 Google/GitHub 主账号登录时，4.8 要求同时提供等价登录服务；5.1.1(v) 要求 App 内删除账号，并对 Sign in with Apple 撤销 token。撤销大概率需要自行实现。Apple client secret 最长 6 个月有效，需要定期重新生成。
- Companion 的机器凭据可以评估 `@better-auth/api-key`（过期、限流、权限、派生会话）。
