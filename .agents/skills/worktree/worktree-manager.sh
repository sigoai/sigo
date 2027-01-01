#!/usr/bin/env bash
#
# worktree-manager.sh — Isolated git worktree lifecycle management for Sigo (create / list / processes / remove / prune)
#
# Usage:
#   bash .agents/skills/worktree/worktree-manager.sh create <branch> [base] [--no-fetch] [--no-env]
#   bash .agents/skills/worktree/worktree-manager.sh list
#   bash .agents/skills/worktree/worktree-manager.sh processes
#   bash .agents/skills/worktree/worktree-manager.sh remove <name|path> [--force] [--with-branch]
#   bash .agents/skills/worktree/worktree-manager.sh prune
#
# Design constraints:
#   - Worktrees always live under <primary-root>/.worktrees/<flattened-branch> (gitignored).
#   - `create` fetches origin by default, bases on the primary checkout's current branch, copies
#     gitignored .env* / .dev.vars snapshots without overwriting, and never installs deps or starts processes.
#   - `remove` rejects uncommitted changes by default, restricts deletion to registered worktrees
#     under .worktrees/, and preserves branches unless --with-branch is given. Before deleting, it unlinks the
#     worktree's computer (from `pnpm dev:desktop --agent`) with SIGO_TOKEN; unlink problems only warn.
#   - The final line of stdout on `create` is always the absolute worktree path; all logs go to stderr.
#
set -euo pipefail

WORKTREES_REL=".worktrees"

die() { printf 'Error: %s\n' "$*" >&2; exit 1; }
info() { printf '%s\n' "$*" >&2; }

# Locate the primary checkout root via --git-common-dir (--show-toplevel returns the linked worktree itself).
resolve_main_root() {
  local common
  common="$(git rev-parse --git-common-dir 2>/dev/null)" || die "Not inside a git repository"
  case "$common" in
    /*) ;;
    *) common="$PWD/$common" ;;
  esac
  common="$(cd "$common" && pwd -P)"
  dirname "$common"
}

flatten() { printf '%s' "$1" | tr '/' '-'; }

# Must be called from the original cwd to forbid nested worktree creation.
in_linked_worktree() {
  [ "$(git rev-parse --git-dir)" != "$(git rev-parse --git-common-dir)" ]
}

is_registered_worktree() {
  local abs="$1"
  git worktree list --porcelain | grep -qxF "worktree $abs"
}

branch_worktree_path() {
  local branch="$1"
  git worktree list --porcelain | awk -v ref="refs/heads/$branch" '
    /^worktree / { path = substr($0, 10) }
    /^branch / && $0 == "branch " ref { print path; exit }
  '
}

ensure_worktrees_ignored() {
  git check-ignore -q --no-index "$WORKTREES_REL/" ||
    die "$WORKTREES_REL/ is not gitignored; ensure .gitignore includes $WORKTREES_REL/ before creating a worktree"
}

copy_env_files() {
  local src="$1" dst="$2" rel count=0
  local files
  files="$(cd "$src" && git ls-files --others --ignored --exclude-standard --directory \
    -- ':(glob).env*' ':(glob)**/.env*' ':(glob)**/.dev.vars' 2>/dev/null |
    grep -vE "^(\.worktrees|\.scratch|node_modules)/" |
    grep -vE '(^|/)node_modules/' |
    grep -vE '(^|/)\.env\.example$' || true)"

  while IFS= read -r rel; do
    [ -n "$rel" ] || continue
    [ -f "$src/$rel" ] || continue
    if [ -e "$dst/$rel" ] || [ -L "$dst/$rel" ]; then
      info "   skipped existing: $rel"
      continue
    fi
    mkdir -p "$dst/$(dirname "$rel")"
    cp "$src/$rel" "$dst/$rel"
    info "   copied: $rel"
    count=$((count + 1))
  done <<< "$files"

  info "   env snapshot: $count file(s)"
}

cmd_create() {
  local branch="" base="" copy_env=1 fetch=1
  local positional=() arg
  for arg in "$@"; do
    case "$arg" in
      --no-env) copy_env=0 ;;
      --no-fetch) fetch=0 ;;
      --fetch) fetch=1 ;;
      -h|--help) usage; exit 0 ;;
      -*) die "Unknown flag: $arg" ;;
      *) positional+=("$arg") ;;
    esac
  done
  [ "${#positional[@]}" -ge 1 ] || die "Usage: create <branch> [base] [--no-fetch] [--no-env]"
  branch="${positional[0]}"
  [ "${#positional[@]}" -le 2 ] || die "Too many arguments: create <branch> [base] [--no-fetch] [--no-env]"
  base="${positional[1]:-}"

  git check-ref-format --branch "$branch" >/dev/null 2>&1 ||
    die "Invalid branch name: $branch"

  if in_linked_worktree; then
    die "Currently inside a linked worktree; return to the primary checkout before creating a worktree"
  fi

  local main_root
  main_root="$(resolve_main_root)"
  cd "$main_root"
  ensure_worktrees_ignored

  # Default base is the primary checkout's current branch (or HEAD if detached).
  local explicit_base=1
  if [ -z "$base" ]; then
    explicit_base=0
    base="$(git symbolic-ref --quiet --short HEAD || true)"
    [ -n "$base" ] || base="HEAD"
  fi

  if [ "$fetch" -eq 1 ]; then
    info "→ git fetch origin"
    git fetch origin || die "git fetch origin failed; pass --no-fetch to use local refs only"
  fi

  local start
  start="$(git rev-parse --verify "$base^{commit}" 2>/dev/null)" ||
    die "Base ref does not exist or is not a commit: $base"

  if [ "$fetch" -eq 1 ] && [ "$explicit_base" -eq 0 ] && [ "$base" != "HEAD" ] &&
    git show-ref --verify --quiet "refs/remotes/origin/$base"; then
    local behind
    behind="$(git rev-list --count "$start..refs/remotes/origin/$base" 2>/dev/null || printf '0')"
    if [ "$behind" -gt 0 ]; then
      info "Warning: local $base is behind origin/$base by $behind commit(s); pass origin/$base or fast-forward $base first to avoid stale-base conflicts."
    fi
  fi

  git worktree prune

  local rel_path="$WORKTREES_REL/$(flatten "$branch")"
  local abs_path="$main_root/$rel_path"
  [ ! -e "$abs_path" ] || die "Directory already exists: ${rel_path}; inspect with list/remove first"

  local checked_out
  checked_out="$(branch_worktree_path "$branch")"
  [ -z "$checked_out" ] || die "Branch $branch is already checked out at: $checked_out"

  mkdir -p "$main_root/$WORKTREES_REL"

  if git show-ref --verify --quiet "refs/heads/$branch"; then
    info "→ Attaching existing local branch: $branch"
    git worktree add "$abs_path" "$branch" >&2
  elif git show-ref --verify --quiet "refs/remotes/origin/$branch"; then
    info "→ Creating tracking branch from origin/$branch: $branch"
    git worktree add --track -b "$branch" "$abs_path" "refs/remotes/origin/$branch" >&2
  else
    info "→ Creating branch $branch from $base"
    git worktree add --no-track -b "$branch" "$abs_path" "$start" >&2
  fi

  if [ "$copy_env" -eq 1 ]; then
    info "→ Copying gitignored .env* / .dev.vars snapshots from primary checkout"
    copy_env_files "$main_root" "$abs_path"
  fi

  info ""
  info "Worktree ready: ${abs_path} (branch: ${branch})"
  info "Next: cd $abs_path && pnpm install --frozen-lockfile"
  printf '%s\n' "$abs_path"
}

cmd_list() {
  local main_root
  main_root="$(resolve_main_root)"
  cd "$main_root"
  git worktree list
}

# Lists processes whose directory is in the current linked worktree; exits 1 when there are any. Never stops one.
cmd_processes() {
  [ "$#" -eq 0 ] || die "Usage: processes"
  in_linked_worktree || die "Run this in a linked worktree; the primary checkout also holds the processes of its owner"
  local script_root
  script_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd -P)"
  node "$script_root/tooling/dev/src/worktree-processes.ts" "$(git rev-parse --show-toplevel)"
}

# Unlink the computer linked from this worktree's dev state (.scratch/dev/state) using SIGO_TOKEN from its .env.local
# or the shell. Never blocks removal: the helper prints a notice or warning, and a missing helper is skipped.
unlink_computer() {
  local worktree="$1" script_root candidate runner=""
  script_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd -P)"
  for candidate in "$script_root" "$worktree"; do
    if [ -f "$candidate/tooling/dev/src/worktree-unlink.ts" ] && [ -d "$candidate/node_modules" ]; then
      runner="$candidate"
      break
    fi
  done
  if [ -z "$runner" ] || ! command -v node >/dev/null 2>&1; then
    [ -d "$worktree/.scratch/dev/state" ] &&
      info "Skipped computer unlink: helper unavailable (run pnpm install); remove the computer in Settings -> My computers if needed"
    return 0
  fi
  (cd "$runner" && node --import ./tooling/dev/src/source-hooks.ts tooling/dev/src/worktree-unlink.ts "$worktree") ||
    info "Warning: computer unlink helper failed; remove the computer in Settings -> My computers if needed"
}

cmd_remove() {
  local force=0 with_branch=0 name="" arg
  local positional=()
  for arg in "$@"; do
    case "$arg" in
      --force) force=1 ;;
      --with-branch) with_branch=1 ;;
      -h|--help) usage; exit 0 ;;
      -*) die "Unknown flag: $arg" ;;
      *) positional+=("$arg") ;;
    esac
  done
  [ "${#positional[@]}" -eq 1 ] || die "Usage: remove <name|path> [--force] [--with-branch]"
  name="${positional[0]}"

  local main_root
  main_root="$(resolve_main_root)"
  cd "$main_root"

  # Accepts directory name, branch name (flattened), or an absolute path under .worktrees/.
  local abs_path
  case "$name" in
    "$main_root/$WORKTREES_REL/"*) abs_path="$name" ;;
    /*) die "Only worktrees under $main_root/$WORKTREES_REL/ may be removed: $name" ;;
    *) abs_path="$main_root/$WORKTREES_REL/$(flatten "$name")" ;;
  esac

  [ -d "$abs_path" ] || die "Worktree not found: ${abs_path#"$main_root"/}; run list to inspect"
  local abs_real
  abs_real="$(cd "$abs_path" && pwd -P)"
  local main_real
  main_real="$(cd "$main_root" && pwd -P)"
  [ "$abs_real" = "$main_real" ] && die "Refusing to remove primary checkout: $main_real"
  case "$abs_real" in
    "$main_real/$WORKTREES_REL/"*) ;;
    *) die "Only worktrees under $main_real/$WORKTREES_REL/ may be removed: $abs_real" ;;
  esac
  is_registered_worktree "$abs_real" ||
    die "Not a registered worktree: $abs_real; run prune or verify ownership manually"

  # For --with-branch, look up the actual branch from porcelain output (matching suffix to handle symlinks).
  local branch=""
  if [ "$with_branch" -eq 1 ]; then
    branch="$(git worktree list --porcelain | awk -v suffix="/${abs_real#"$main_real"/}" '
      $1 == "worktree" { cur = $2 }
      $1 == "branch" && cur ~ (suffix "$") {
        sub("refs/heads/", "", $2); print $2; exit
      }')"
  fi

  if [ "$force" -eq 0 ] && [ -n "$(git -C "$abs_real" status --porcelain)" ]; then
    die "Worktree has uncommitted changes; refusing removal (pass --force to discard): $abs_real"
  fi

  unlink_computer "$abs_real"

  # Move into .trash first so removal is instant, then delete in the background.
  local dir_name trash_root trash
  dir_name="${abs_real#"$main_real/$WORKTREES_REL/"}"
  trash_root="$main_real/$WORKTREES_REL/.trash"
  trash="$trash_root/$dir_name-$$"
  mkdir -p "$trash_root"
  mv "$abs_real" "$trash"
  git worktree prune
  if is_registered_worktree "$abs_real"; then
    mv "$trash" "$abs_real"
    die "Worktree is still registered in git (possibly locked); restored to ${abs_real#"$main_real"/}"
  fi
  nohup rm -rf "$trash" >/dev/null 2>&1 &

  info "Removed worktree: ${abs_real#"$main_real"/} (cleaning directory in background; branch preserved)"

  if [ "$with_branch" -eq 1 ]; then
    if [ -z "$branch" ]; then
      info "Warning: worktree had no associated branch (detached HEAD); skipped branch deletion"
    elif git branch -d "$branch" 2>/dev/null; then
      info "Deleted branch: $branch"
    else
      info "Warning: branch $branch is not merged; skipped deletion (run: git branch -D $branch)"
    fi
  fi
}

cmd_prune() {
  local main_root
  main_root="$(resolve_main_root)"
  cd "$main_root"
  git worktree prune -v
  rm -rf "$main_root/$WORKTREES_REL/.trash"
  info "Pruned stale worktree records and emptied .trash (active checkouts untouched)"
}

usage() {
  cat >&2 <<'EOF'
worktree-manager.sh — Sigo isolated git worktree management

  create <branch> [base] [--no-fetch] [--no-env]
      Create a worktree under <primary-root>/.worktrees/<flattened-branch>.
      Attaches existing local branches, tracks origin/<branch> if present, or creates a new branch
      from base (defaults to the primary checkout's current branch). Runs git fetch origin unless
      --no-fetch is passed, and copies gitignored .env* / .dev.vars unless --no-env is passed.

  list
      List all worktrees (primary checkout + linked worktrees).

  processes
      List processes that still run in the current linked worktree; exits 1 when there are any.

  remove <name|path> [--force] [--with-branch]
      Remove a registered worktree under .worktrees/. Refuses dirty trees unless --force is passed.
      Preserves branches unless --with-branch is passed (uses git branch -d). Unlinks the worktree's
      computer first with SIGO_TOKEN (.env.local or shell); skips or warns without blocking removal.

  prune
      Prune stale worktree metadata and clear .worktrees/.trash.
EOF
}

main() {
  local cmd="${1:-}"
  shift || true
  case "$cmd" in
    create) cmd_create "$@" ;;
    list)   cmd_list "$@" ;;
    processes) cmd_processes "$@" ;;
    remove) cmd_remove "$@" ;;
    prune)  cmd_prune "$@" ;;
    ""|-h|--help|help) usage ;;
    *) die "Unknown command: ${cmd} (expected create / list / processes / remove / prune)" ;;
  esac
}

main "$@"
