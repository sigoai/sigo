#!/usr/bin/env bash
#
# scan-staged.sh — Scans staged changes for sensitive filenames and common credential patterns.
#
# Usage: bash .agents/skills/commit/scan-staged.sh
# Exit codes: 0 clean; 1 sensitive finding detected (stop committing); 2 environment/usage error.
#
# Inspects staged changes only and does not replace reviewing `git diff --cached`.
# Patterns are heuristic; never echo matched plaintext values in output.
#
set -euo pipefail

die() { printf 'Error: %s\n' "$*" >&2; exit 2; }
emit() { printf '%s\n' "$*"; }

git rev-parse --git-dir >/dev/null 2>&1 || die "Not inside a git repository"

STAGED="$(git diff --cached --name-only --diff-filter=ACMR -z | tr '\0' '\n')"
if [ -z "$STAGED" ]; then
  emit "Staging area is empty; nothing to scan"
  exit 0
fi

FINDINGS=0

while IFS= read -r file; do
  [ -n "$file" ] || continue
  base="${file##*/}"
  case "$base" in
    .env | .dev.vars | .npmrc | id_rsa | id_rsa.* | id_dsa | id_dsa.* | id_ecdsa | id_ecdsa.* | id_ed25519 | id_ed25519.* | *.pem | *.key | *.p8 | *.p12 | *.pfx | *.jks | *.keystore | *.mobileprovision | *.provisionprofile | *.sqlite | *.sqlite3 | *secrets.env | *secret.env | credentials.json | credentials.yaml | credentials.yml | google-services.json)
      emit "Sensitive filename: $file"
      FINDINGS=$((FINDINGS + 1))
      ;;
    .env.*)
      if [ "$base" != ".env.example" ]; then
        emit "Sensitive filename: $file"
        FINDINGS=$((FINDINGS + 1))
      fi
      ;;
  esac
done <<< "$STAGED"

ADDED="$(git diff --cached --unified=0 --no-color --no-ext-diff | grep -E '^\+' | grep -vE '^\+\+\+' || true)"

check_content() {
  local label="$1" pattern="$2"
  if printf '%s\n' "$ADDED" | grep -Eq -- "$pattern"; then
    emit "Sensitive content pattern: $label"
    FINDINGS=$((FINDINGS + 1))
  fi
}

check_content "AWS access key" 'AKIA[0-9A-Z]{16}'
check_content "AWS temporary access key" 'ASIA[0-9A-Z]{16}'
check_content "Sigo personal access token" 'sigo_pat_[A-Za-z0-9]{36}'
check_content "GitHub token" 'gh[pousr]_[A-Za-z0-9]{36,}'
check_content "Slack token" 'xox[baprs]-[A-Za-z0-9-]{10,}'
check_content "Stripe live secret" 'sk_live_[A-Za-z0-9]{16,}'
check_content "sk- style secret key" 'sk-[A-Za-z0-9]{32,}'
check_content "Sigo secret assignment" '(SIGO_EXPO_ACCESS_TOKEN|BETTER_AUTH_SECRET|GITHUB_CLIENT_SECRET|GOOGLE_CLIENT_SECRET)[[:space:]]*[=:][[:space:]]*["'"'"']?[A-Za-z0-9_+/=-]{16,}'
check_content "Private key header" 'BEGIN[[:space:]]+([A-Z]+[[:space:]]+)?PRIVATE[[:space:]]+KEY'
check_content "Long Bearer token" 'Bearer[[:space:]]+[A-Za-z0-9._~+/-]{24,}'

if [ "$FINDINGS" -gt 0 ]; then
  emit ""
  emit "Sensitive content scan failed: $FINDINGS finding(s). Do not commit; inspect git diff --cached manually."
  exit 1
fi

emit "Sensitive content scan passed (staged diff only, heuristic)"
