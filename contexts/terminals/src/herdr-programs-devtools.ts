import type { ProgramTable } from "./programs.ts";

export type HerdrProgramEntries = NonNullable<ProgramTable["programs"]>;

export const HERDR_PROGRAM_DEVTOOLS: HerdrProgramEntries = {
  tsc: {
    name: "TypeScript",
    match: ["tsx", "ts-node"],
  },
  npm: {
    name: "npm",
    match: ["npx"],
  },
  pnpm: {
    name: "pnpm",
  },
  yarn: {
    name: "Yarn",
  },
  vite: {
    name: "Vite",
  },
  next: {
    name: "Next.js",
  },
  astro: {
    name: "Astro",
  },
  nuxt: {
    name: "Nuxt",
    match: ["nuxi"],
  },
  turbo: {
    name: "Turborepo",
  },
  webpack: {
    name: "webpack",
  },
  esbuild: {
    name: "esbuild",
  },
  vitest: {
    name: "Vitest",
  },
  jest: {
    name: "Jest",
  },
  pytest: {
    name: "pytest",
  },
  eslint: {
    name: "ESLint",
  },
  prettier: {
    name: "Prettier",
  },
  biome: {
    name: "Biome",
  },
  ruff: {
    name: "Ruff",
  },
  expo: {
    name: "Expo",
  },
  tauri: {
    name: "Tauri",
  },
  electron: {
    name: "Electron",
  },
  prisma: {
    name: "Prisma",
  },
  supabase: {
    name: "Supabase",
  },
  "django-admin": {
    name: "Django",
  },
  flask: {
    name: "Flask",
  },
  fastapi: {
    name: "FastAPI",
  },
  psql: {
    name: "PostgreSQL",
    match: ["postgres"],
  },
  mysql: {
    name: "MySQL",
    match: ["mariadb"],
  },
  sqlite3: {
    name: "SQLite",
    match: ["sqlite"],
  },
  "redis-cli": {
    name: "Redis",
    match: ["redis-server"],
  },
  mongosh: {
    name: "MongoDB",
    match: ["mongo"],
  },
  docker: {
    name: "Docker",
    match: ["docker-compose", "lazydocker"],
  },
  podman: {
    name: "Podman",
  },
  kubectl: {
    name: "Kubernetes",
    match: ["k9s", "minikube", "kind"],
  },
  helm: {
    name: "Helm",
  },
  terraform: {
    name: "Terraform",
    match: ["tofu"],
  },
  ansible: {
    name: "Ansible",
    match: ["ansible-playbook"],
  },
  gcloud: {
    name: "Google Cloud",
  },
  vercel: {
    name: "Vercel",
  },
  netlify: {
    name: "Netlify",
  },
  wrangler: {
    name: "Cloudflare",
  },
  fly: {
    name: "Fly.io",
    match: ["flyctl"],
  },
  caddy: {
    name: "Caddy",
  },
  nginx: {
    name: "nginx",
  },
  nix: {
    name: "Nix",
    match: ["nix-shell", "nixos-rebuild"],
  },
  brew: {
    name: "Homebrew",
  },
  apt: {
    name: "apt",
    match: ["apt-get", "dpkg"],
  },
  dnf: {
    name: "dnf",
    match: ["rpm-ostree"],
  },
  pacman: {
    name: "pacman",
    match: ["yay", "paru"],
  },
};
