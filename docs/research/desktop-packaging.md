# Sigo macOS DMG 打包调研

调研日期为 2026-11-30。范围是 Apple Silicon 与 Intel 的独立 DMG、由版本 tag 触发的 GitHub Actions，以及按需签名和公证。上游工作流引用固定提交。

## Orca 与 Freelens 的做法

### Orca 的验收构建

`release-mac-build.yml` 提供 `qualification_only`，为两种架构跑签名和公证测试。该模式给打包命令传 `--publish never`，将 DMG、ZIP 和更新元数据存为 Actions 构件。配置为两个架构分别指定 DMG 和 ZIP，DMG 文件名包含架构。 [手动构建输入](https://github.com/stablyai/orca/blob/cd37e28697192e67aa9037b7ada82265392c303f/.github/workflows/release-mac-build.yml#L5-L25) · [打包和上传](https://github.com/stablyai/orca/blob/cd37e28697192e67aa9037b7ada82265392c303f/.github/workflows/release-mac-build.yml#L295-L354) · [产物配置](https://github.com/stablyai/orca/blob/cd37e28697192e67aa9037b7ada82265392c303f/config/electron-builder.config.cjs#L835-L853)

明确选择 `--publish never`，产物从 Actions 下载。只需安装包时可只生成 DMG。 [electron-builder DMG 文档](https://www.electron.build/v26/docs/dmg/)

### Orca 的临时发布

`adhoc-mac-build.yml` 在签名前把请求的分支或标签解析到固定提交并拒绝 PR ref。两条架构任务各自执行签名和 ticket 检查，随后用单独的发布步骤把构件上传到 `stablyai/orca-adhoc` 的 Release。 [ref 校验](https://github.com/stablyai/orca/blob/cd37e28697192e67aa9037b7ada82265392c303f/.github/workflows/adhoc-mac-build.yml#L28-L96) · [打包与签名检查](https://github.com/stablyai/orca/blob/cd37e28697192e67aa9037b7ada82265392c303f/.github/workflows/adhoc-mac-build.yml#L433-L464) · [发布步骤](https://github.com/stablyai/orca/blob/cd37e28697192e67aa9037b7ada82265392c303f/.github/workflows/adhoc-mac-build.yml#L587-L599)

手动触发也可能写 Release。签名凭据应限定给受信任的 ref，构件工作流只需要读取仓库。

### Freelens 的原生架构矩阵

macOS 矩阵用 `macos-26` 跑 `arm64`，用 `macos-26-intel` 跑 `x64`。每条任务传入目标架构，生成 DMG 和 PKG。构建后核对 `Info.plist` 里的 `LSMinimumSystemVersion` 与包内 Mach-O 的最低系统版本，并在上传前计算 macOS 产物的 SHA-256。 [矩阵](https://github.com/freelensapp/freelens/blob/ef4f1a6945506bc73b8c49a3d079638f5d0c3a39/.github/workflows/release.yaml#L89-L128) · [打包入参](https://github.com/freelensapp/freelens/blob/ef4f1a6945506bc73b8c49a3d079638f5d0c3a39/.github/workflows/release.yaml#L333-L351) · [最低版本检查](https://github.com/freelensapp/freelens/blob/ef4f1a6945506bc73b8c49a3d079638f5d0c3a39/.github/workflows/release.yaml#L377-L440) · [校验和](https://github.com/freelensapp/freelens/blob/ef4f1a6945506bc73b8c49a3d079638f5d0c3a39/.github/workflows/release.yaml#L778-L786)

两个 runner 分别原生构建，能用同一架构的 Electron 实际加载自己的 `.node`。最低系统版本要结合 Electron 和原生模块判断。

## Sigo 首轮建议

1. **两个架构、两个构件。** 构建可固定 `macos-15` 对应 `arm64`、`macos-15-intel` 对应 `x64`，每个架构独立运行并在文件名带上版本和架构。用 `push.tags` 匹配新推送的 `desktop-vX.Y.Z`，从 tag 读出版本号，并校验指向默认分支上的提交。给仓库 `contents: read`，将 DMG 上传为 Actions 构件。 [GitHub runner 规格](https://docs.github.com/en/actions/reference/runners/github-hosted-runners) · [GitHub tag 触发规则](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#onpushbranchestagsbranches-ignoretags-ignore) · [Actions 构件](https://docs.github.com/en/actions/concepts/workflows-and-actions/workflow-artifacts)
2. **检查真正进入 `.app` 的文件。** 桌面 `tsdown` 会生成主进程、两个 utility process 和 CommonJS preload，工作台从 `@sigo/web/assets` 加载静态资源。若沿用现有构建输出，打包需携带内部运行时包及 Web 产物。（SIGO-295 起包里没有原生模块：终端 Host 已删除，终端引擎与渲染器都是 Web 产物里的 wasm。）[桌面编译配置](../../apps/desktop/tsdown.config.ts) · [Web 产物入口](../../apps/web/package.json) · [Electron ASAR 文档](https://www.electronjs.org/docs/latest/tutorial/asar-archives)
3. **给签名公证一个明确的开关。** 默认产物用于安装和启动检查。仓库 Actions 变量 `SIGO_DESKTOP_SIGNED` 开启时，先校验 `Developer ID Application` 证书及私钥密码、Apple 公证凭据齐全，再启用 Hardened Runtime 并运行公证。`CSC_LINK`、`CSC_KEY_PASSWORD` 用于代码签名，一套 `APPLE_API_KEY`、`APPLE_API_KEY_ID`、`APPLE_API_ISSUER` 或 `APPLE_ID`、`APPLE_APP_SPECIFIC_PASSWORD`、`APPLE_TEAM_ID` 用于 Apple 公证。签名 secrets 放进只允许桌面 tag 的 GitHub Environment。electron-builder 的 v26 与 v27 文档使用不同的 macOS 签名字段，应以锁定版本为准。 [electron-builder v26 macOS 配置](https://www.electron.build/v26/docs/mac/) · [v27 配置迁移](https://www.electron.build/docs/migration/v27-build-changes/) · [Apple 公证要求](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution) · [GitHub Environment 配置](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments)
4. **从 DMG 验证桌面入口。** 挂载镜像并把 `.app` 拖出，检查主程序的 Mach-O 架构、包里没有 `app.asar.unpacked`。启动包里的应用，连接隔离 core，确认 Companion、Web 工作台、终端查看与输入都能工作。签名公证产物额外检查 `codesign --verify --deep --strict`、对应公证对象的 `xcrun stapler validate`，以及带下载隔离标记的 Gatekeeper 首次启动。如果要验证可离线安装的签名 DMG，按 Apple 文档公证并贴票到对外分发的 DMG。 [Sigo 桌面验收](../../.agents/skills/verify-desktop/SKILL.md) · [Apple 分发包测试](https://developer.apple.com/documentation/xcode/packaging-mac-software-for-distribution?changes=__3) · [Apple 公证故障排查](https://developer.apple.com/documentation/security/resolving-common-notarization-issues)
