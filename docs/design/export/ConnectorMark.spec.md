<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · ConnectorMark services a Bot can use (ConnectorMark)

- Source: [ConnectorMark.dc.html](../ConnectorMark.dc.html)
- Source hash: `sha256:8822e39c9e7cf7ea`
- Page title: Component · Connector mark
- Group: Shared components
- Preview size: 48 × 48
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | desk / ios / android | "desk" |
| `of` | enum | github / linear / sentry / notion / vercel / cloudflare / url | "github" |
| `quiet` | boolean | true / false | false |
| `size` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desk, of=github / linear / sentry / notion / vercel / cloudflare / url, quiet=true / false | desktop | not-started | 0 |
| platform=ios, of=github / linear / sentry / notion / vercel / cloudflare / url, quiet=true / false | ios | not-started | 0 |
| platform=android, of=github / linear / sentry / notion / vercel / cloudflare / url, quiet=true / false | android | not-started | 0 |

State screenshots (run `pnpm design:render ConnectorMark` into `docs/design/export/ConnectorMark/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desk, of=github, quiet=true | dark | `ConnectorMark/platform-desk__of-github__quiet-true.dark.png` |
| platform=desk, of=github, quiet=true | light | `ConnectorMark/platform-desk__of-github__quiet-true.light.png` |
| platform=desk, of=github, quiet=false | dark | `ConnectorMark/platform-desk__of-github__quiet-false.dark.png` |
| platform=desk, of=github, quiet=false | light | `ConnectorMark/platform-desk__of-github__quiet-false.light.png` |
| platform=desk, of=linear, quiet=true | dark | `ConnectorMark/platform-desk__of-linear__quiet-true.dark.png` |
| platform=desk, of=linear, quiet=true | light | `ConnectorMark/platform-desk__of-linear__quiet-true.light.png` |
| platform=desk, of=linear, quiet=false | dark | `ConnectorMark/platform-desk__of-linear__quiet-false.dark.png` |
| platform=desk, of=linear, quiet=false | light | `ConnectorMark/platform-desk__of-linear__quiet-false.light.png` |
| platform=desk, of=sentry, quiet=true | dark | `ConnectorMark/platform-desk__of-sentry__quiet-true.dark.png` |
| platform=desk, of=sentry, quiet=true | light | `ConnectorMark/platform-desk__of-sentry__quiet-true.light.png` |
| platform=desk, of=sentry, quiet=false | dark | `ConnectorMark/platform-desk__of-sentry__quiet-false.dark.png` |
| platform=desk, of=sentry, quiet=false | light | `ConnectorMark/platform-desk__of-sentry__quiet-false.light.png` |
| platform=desk, of=notion, quiet=true | dark | `ConnectorMark/platform-desk__of-notion__quiet-true.dark.png` |
| platform=desk, of=notion, quiet=true | light | `ConnectorMark/platform-desk__of-notion__quiet-true.light.png` |
| platform=desk, of=notion, quiet=false | dark | `ConnectorMark/platform-desk__of-notion__quiet-false.dark.png` |
| platform=desk, of=notion, quiet=false | light | `ConnectorMark/platform-desk__of-notion__quiet-false.light.png` |
| platform=desk, of=vercel, quiet=true | dark | `ConnectorMark/platform-desk__of-vercel__quiet-true.dark.png` |
| platform=desk, of=vercel, quiet=true | light | `ConnectorMark/platform-desk__of-vercel__quiet-true.light.png` |
| platform=desk, of=vercel, quiet=false | dark | `ConnectorMark/platform-desk__of-vercel__quiet-false.dark.png` |
| platform=desk, of=vercel, quiet=false | light | `ConnectorMark/platform-desk__of-vercel__quiet-false.light.png` |
| platform=desk, of=cloudflare, quiet=true | dark | `ConnectorMark/platform-desk__of-cloudflare__quiet-true.dark.png` |
| platform=desk, of=cloudflare, quiet=true | light | `ConnectorMark/platform-desk__of-cloudflare__quiet-true.light.png` |
| platform=desk, of=cloudflare, quiet=false | dark | `ConnectorMark/platform-desk__of-cloudflare__quiet-false.dark.png` |
| platform=desk, of=cloudflare, quiet=false | light | `ConnectorMark/platform-desk__of-cloudflare__quiet-false.light.png` |
| platform=desk, of=url, quiet=true | dark | `ConnectorMark/platform-desk__of-url__quiet-true.dark.png` |
| platform=desk, of=url, quiet=true | light | `ConnectorMark/platform-desk__of-url__quiet-true.light.png` |
| platform=desk, of=url, quiet=false | dark | `ConnectorMark/platform-desk__of-url__quiet-false.dark.png` |
| platform=desk, of=url, quiet=false | light | `ConnectorMark/platform-desk__of-url__quiet-false.light.png` |
| platform=ios, of=github, quiet=true | dark | `ConnectorMark/platform-ios__of-github__quiet-true.dark.png` |
| platform=ios, of=github, quiet=true | light | `ConnectorMark/platform-ios__of-github__quiet-true.light.png` |
| platform=ios, of=github, quiet=false | dark | `ConnectorMark/platform-ios__of-github__quiet-false.dark.png` |
| platform=ios, of=github, quiet=false | light | `ConnectorMark/platform-ios__of-github__quiet-false.light.png` |
| platform=ios, of=linear, quiet=true | dark | `ConnectorMark/platform-ios__of-linear__quiet-true.dark.png` |
| platform=ios, of=linear, quiet=true | light | `ConnectorMark/platform-ios__of-linear__quiet-true.light.png` |
| platform=ios, of=linear, quiet=false | dark | `ConnectorMark/platform-ios__of-linear__quiet-false.dark.png` |
| platform=ios, of=linear, quiet=false | light | `ConnectorMark/platform-ios__of-linear__quiet-false.light.png` |
| platform=ios, of=sentry, quiet=true | dark | `ConnectorMark/platform-ios__of-sentry__quiet-true.dark.png` |
| platform=ios, of=sentry, quiet=true | light | `ConnectorMark/platform-ios__of-sentry__quiet-true.light.png` |
| platform=ios, of=sentry, quiet=false | dark | `ConnectorMark/platform-ios__of-sentry__quiet-false.dark.png` |
| platform=ios, of=sentry, quiet=false | light | `ConnectorMark/platform-ios__of-sentry__quiet-false.light.png` |
| platform=ios, of=notion, quiet=true | dark | `ConnectorMark/platform-ios__of-notion__quiet-true.dark.png` |
| platform=ios, of=notion, quiet=true | light | `ConnectorMark/platform-ios__of-notion__quiet-true.light.png` |
| platform=ios, of=notion, quiet=false | dark | `ConnectorMark/platform-ios__of-notion__quiet-false.dark.png` |
| platform=ios, of=notion, quiet=false | light | `ConnectorMark/platform-ios__of-notion__quiet-false.light.png` |
| platform=ios, of=vercel, quiet=true | dark | `ConnectorMark/platform-ios__of-vercel__quiet-true.dark.png` |
| platform=ios, of=vercel, quiet=true | light | `ConnectorMark/platform-ios__of-vercel__quiet-true.light.png` |
| platform=ios, of=vercel, quiet=false | dark | `ConnectorMark/platform-ios__of-vercel__quiet-false.dark.png` |
| platform=ios, of=vercel, quiet=false | light | `ConnectorMark/platform-ios__of-vercel__quiet-false.light.png` |
| platform=ios, of=cloudflare, quiet=true | dark | `ConnectorMark/platform-ios__of-cloudflare__quiet-true.dark.png` |
| platform=ios, of=cloudflare, quiet=true | light | `ConnectorMark/platform-ios__of-cloudflare__quiet-true.light.png` |
| platform=ios, of=cloudflare, quiet=false | dark | `ConnectorMark/platform-ios__of-cloudflare__quiet-false.dark.png` |
| platform=ios, of=cloudflare, quiet=false | light | `ConnectorMark/platform-ios__of-cloudflare__quiet-false.light.png` |
| platform=ios, of=url, quiet=true | dark | `ConnectorMark/platform-ios__of-url__quiet-true.dark.png` |
| platform=ios, of=url, quiet=true | light | `ConnectorMark/platform-ios__of-url__quiet-true.light.png` |
| platform=ios, of=url, quiet=false | dark | `ConnectorMark/platform-ios__of-url__quiet-false.dark.png` |
| platform=ios, of=url, quiet=false | light | `ConnectorMark/platform-ios__of-url__quiet-false.light.png` |
| platform=android, of=github, quiet=true | dark | `ConnectorMark/platform-android__of-github__quiet-true.dark.png` |
| platform=android, of=github, quiet=true | light | `ConnectorMark/platform-android__of-github__quiet-true.light.png` |
| platform=android, of=github, quiet=false | dark | `ConnectorMark/platform-android__of-github__quiet-false.dark.png` |
| platform=android, of=github, quiet=false | light | `ConnectorMark/platform-android__of-github__quiet-false.light.png` |
| platform=android, of=linear, quiet=true | dark | `ConnectorMark/platform-android__of-linear__quiet-true.dark.png` |
| platform=android, of=linear, quiet=true | light | `ConnectorMark/platform-android__of-linear__quiet-true.light.png` |
| platform=android, of=linear, quiet=false | dark | `ConnectorMark/platform-android__of-linear__quiet-false.dark.png` |
| platform=android, of=linear, quiet=false | light | `ConnectorMark/platform-android__of-linear__quiet-false.light.png` |
| platform=android, of=sentry, quiet=true | dark | `ConnectorMark/platform-android__of-sentry__quiet-true.dark.png` |
| platform=android, of=sentry, quiet=true | light | `ConnectorMark/platform-android__of-sentry__quiet-true.light.png` |
| platform=android, of=sentry, quiet=false | dark | `ConnectorMark/platform-android__of-sentry__quiet-false.dark.png` |
| platform=android, of=sentry, quiet=false | light | `ConnectorMark/platform-android__of-sentry__quiet-false.light.png` |
| platform=android, of=notion, quiet=true | dark | `ConnectorMark/platform-android__of-notion__quiet-true.dark.png` |
| platform=android, of=notion, quiet=true | light | `ConnectorMark/platform-android__of-notion__quiet-true.light.png` |
| platform=android, of=notion, quiet=false | dark | `ConnectorMark/platform-android__of-notion__quiet-false.dark.png` |
| platform=android, of=notion, quiet=false | light | `ConnectorMark/platform-android__of-notion__quiet-false.light.png` |
| platform=android, of=vercel, quiet=true | dark | `ConnectorMark/platform-android__of-vercel__quiet-true.dark.png` |
| platform=android, of=vercel, quiet=true | light | `ConnectorMark/platform-android__of-vercel__quiet-true.light.png` |
| platform=android, of=vercel, quiet=false | dark | `ConnectorMark/platform-android__of-vercel__quiet-false.dark.png` |
| platform=android, of=vercel, quiet=false | light | `ConnectorMark/platform-android__of-vercel__quiet-false.light.png` |
| platform=android, of=cloudflare, quiet=true | dark | `ConnectorMark/platform-android__of-cloudflare__quiet-true.dark.png` |
| platform=android, of=cloudflare, quiet=true | light | `ConnectorMark/platform-android__of-cloudflare__quiet-true.light.png` |
| platform=android, of=cloudflare, quiet=false | dark | `ConnectorMark/platform-android__of-cloudflare__quiet-false.dark.png` |
| platform=android, of=cloudflare, quiet=false | light | `ConnectorMark/platform-android__of-cloudflare__quiet-false.light.png` |
| platform=android, of=url, quiet=true | dark | `ConnectorMark/platform-android__of-url__quiet-true.dark.png` |
| platform=android, of=url, quiet=true | light | `ConnectorMark/platform-android__of-url__quiet-true.light.png` |
| platform=android, of=url, quiet=false | dark | `ConnectorMark/platform-android__of-url__quiet-false.dark.png` |
| platform=android, of=url, quiet=false | light | `ConnectorMark/platform-android__of-url__quiet-false.light.png` |

## Shared components

Does not reference shared components.

## Token

`--fg`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- if `{{glyph}}`
  - svg
- if `{{plug}}`
  - svg

## Copy

### Template

The template has no copy.

### Script (default data and state-switched copy)

- “M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12”
- “M2.886 4.18A11.982 11.982 0 0 1 11.99 0C18.624 0 24 5.376 24 12.009c0 3.64-1.62 6.903-4.18 9.105L2.887 4.18ZM1.817 5.626l16.556 16.556c-.524.33-1.075.62-1.65.866L.951 7.277c.247-.575.537-1.126.866-1.65ZM.322 9.163l14.515 14.515c-.71.172-1.443.282-2.195.322L0 11.358a12 12 0 0 1 .322-2.195Zm-.17 4.862 9.823 9.824a12.02 12.02 0 0 1-9.824-9.824Z”
- “M13.91 2.505c-.873-1.448-2.972-1.448-3.844 0L6.904 7.92a15.478 15.478 0 0 1 8.53 12.811h-2.221A13.301 13.301 0 0 0 5.784 9.814l-2.926 5.06a7.65 7.65 0 0 1 4.435 5.848H2.194a.365.365 0 0 1-.298-.534l1.413-2.402a5.16 5.16 0 0 0-1.614-.913L.296 19.275a2.182 2.182 0 0 0 .812 2.999 2.24 2.24 0 0 0 1.086.288h6.983a9.322 9.322 0 0 0-3.845-8.318l1.11-1.922a11.47 11.47 0 0 1 4.95 10.24h5.915a17.242 17.242 0 0 0-7.885-15.28l2.244-3.845a.37.37 0 0 1 .504-.13c.255.14 9.75 16.708 9.928 16.9a.365.365 0 0 1-.327.543h-2.287c.029.612.029 1.223 0 1.831h2.297a2.206 2.206 0 0 0 1.922-3.31Z”
- “M248.527 56.401l-49.672-34.84c-8.057-5.154-13.368-6.29-23.53-5.638L32.848 24.465c-11.928.798-17.093 10.071-17.093 19.344v155.587c0 10.724 1.294 15.394 6.774 22.652l30.147 37.609c9.352 12.412 13.864 14.19 26.76 13.38l164.894-9.993c9.351-.642 16.126-7.574 16.126-17.083V74.451c0-8.867-2.746-12.086-11.929-18.05M41.547 41.547c-1.294-1.125-.81-2.577 1.125-2.735l134.071-8.226c3.387-.157 4.996.158 7.416 1.61l33.095 23.721c1.283.8.968 1.925-.652 2.093l-140.553 8.7c-3.06.169-4.681-.315-7.09-2.25zM241.11 236.284c0 4.512-3.387 8.057-8.068 8.383l-154.417 9.352c-4.67.315-8.057-2.904-8.057-7.574V94.279c0-4.681 3.387-8.226 8.057-8.54l154.417-9.521c4.681-.315 8.068 2.903 8.068 7.585zM214.666 105.724l-34.975 2.093c-1.451.158-2.419 1.125-2.419 2.577v8.541c0 1.452 1.136 2.42 2.419 2.42h2.093c4.198 0 5.807.967 5.807 5.48v50.133l-46.588-64.638c-1.126-1.61-2.093-2.094-3.86-1.936l-38.047 2.419c-1.452.158-2.42.968-2.42 2.42v9.025c0 1.452.968 2.419 2.42 2.419h3.544c3.388 0 5.166 2.093 5.166 5.481v72.212c0 4.512-1.294 5.964-5.649 6.29l-2.251.158c-1.452.157-2.42 1.294-2.42 2.745v8.542c0 1.451.81 2.419 2.251 2.25l35.47-2.093c1.452-.157 2.251-1.125 2.251-2.577v-8.541c0-1.452-.968-2.419-2.42-2.419h-1.924c-4.197 0-5.807-.968-5.807-5.481v-60.126l52.868 74.474c.968 1.283 1.936 1.924 3.714 1.767l20.784-1.283c1.452-.169 2.42-1.137 2.42-2.588V125.71c0-4.513 1.294-5.965 5.649-6.291l1.924-.157c1.452-.158 2.42-1.295 2.42-2.746v-8.541c0-1.452-.968-2.42-2.42-2.251”
- “M57.5 0 115 100H0z”
- “M275.125 68.25C311.507 68.25 341 97.9335 341 134.55C341 141.077 340.063 147.385 338.317 153.343C337.848 154.943 336.363 156 334.706 156H243.056C241.697 156 240.76 154.628 241.247 153.351L242.999 148.76C248.595 134.03 264.56 121.963 279.331 121.256L307.33 119.813C308.826 119.736 310 118.492 310 116.985C310 115.485 308.838 114.245 307.351 114.157L281.059 112.601C266.924 111.877 260.018 99.2932 263.82 86.179L268.195 71.0866C268.64 69.5514 269.971 68.4343 271.557 68.3476C272.738 68.2831 273.928 68.25 275.125 68.25ZM184.062 0C222 0 253.868 26.1297 262.882 61.4824C263.26 62.967 263.142 64.5333 262.601 65.9662L255.383 85.0897C249.787 99.8196 235.406 112.593 219.134 112.593L93.7928 114.043C92.2801 114.061 91.063 115.3 91.0625 116.823C91.0625 118.344 92.2776 119.585 93.789 119.605L217.365 121.248C231.531 121.248 238.406 134.556 234.606 147.671L233.011 153.189C232.53 154.855 231.014 156 229.291 156H3.90889C1.98075 156 0.330745 154.574 0.17634 152.64C0.0594555 151.175 0 149.695 0 148.2C0 119.723 21.6617 96.3403 49.306 93.8266C48.7387 91.2419 48.4375 88.5564 48.4375 85.8C48.4375 65.3379 64.919 48.75 85.25 48.75C93.3413 48.75 100.822 51.3789 106.897 55.8321C117.716 23.3806 148.176 0 184.062 0Z”
