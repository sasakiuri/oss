#!/usr/bin/env bash
# setup-branch-protection.sh
# Configure GitHub Branch Rulesets for sasakiuri/oss via gh CLI.
# Idempotent: updates existing rulesets or creates new ones.
#
# Usage:
#   ./scripts/setup-branch-protection.sh [--dry-run]

set -euo pipefail

OWNER_REPO="sasakiuri/oss"
DRY_RUN=false

for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=true ;;
    *) echo "Unknown option: $arg"; exit 1 ;;
  esac
done

# ---------------------------------------------------------------------------
# Pre-flight: verify gh authentication
# ---------------------------------------------------------------------------
if ! gh auth status >/dev/null 2>&1; then
  echo "ERROR: gh CLI is not authenticated. Run 'gh auth login' first."
  exit 1
fi
echo "gh authentication OK"

# ---------------------------------------------------------------------------
# Pre-flight: verify default branch is the expected one.
# The "1.x" ruleset targets ~DEFAULT_BRANCH, and legacy "protect-1.x" cleanup
# runs afterwards. Abort if default branch has already moved to a newer
# release so we do not silently relocate protection to an unintended branch.
# ---------------------------------------------------------------------------
EXPECTED_DEFAULT_BRANCH="1.x"
ACTUAL_DEFAULT_BRANCH=$(gh api -H "Accept: application/vnd.github+json" "/repos/${OWNER_REPO}" --jq '.default_branch')
if [[ "$ACTUAL_DEFAULT_BRANCH" != "$EXPECTED_DEFAULT_BRANCH" ]]; then
  echo "ERROR: default branch is '${ACTUAL_DEFAULT_BRANCH}', expected '${EXPECTED_DEFAULT_BRANCH}'." >&2
  echo "Update EXPECTED_DEFAULT_BRANCH and review the 1.x ruleset before rerunning." >&2
  exit 1
fi
echo "default branch check OK (${ACTUAL_DEFAULT_BRANCH})"

# ---------------------------------------------------------------------------
# Helper: delete a ruleset by name if it exists (used for renames)
# ---------------------------------------------------------------------------
delete_ruleset_if_exists() {
  local name="$1"

  local list_json
  if ! list_json=$(gh api -H "Accept: application/vnd.github+json" "/repos/${OWNER_REPO}/rulesets?includes_parents=false"); then
    echo "ERROR: failed to list rulesets while searching for '${name}'" >&2
    exit 1
  fi

  local existing_id
  existing_id=$(echo "$list_json" | jq -r --arg name "$name" '.[] | select(.name == $name) | .id // empty')

  if [[ -z "$existing_id" ]]; then
    return 0
  fi

  if [[ "$DRY_RUN" == "true" ]]; then
    echo "[DRY-RUN] Would delete legacy ruleset '${name}' (id=${existing_id})"
    return 0
  fi

  echo "Deleting legacy ruleset '${name}' (id=${existing_id})..."
  gh api --method DELETE \
    -H "Accept: application/vnd.github+json" \
    "/repos/${OWNER_REPO}/rulesets/${existing_id}"
  echo "Legacy ruleset '${name}' deleted."
}

# ---------------------------------------------------------------------------
# Helper: create or update a ruleset
# ---------------------------------------------------------------------------
upsert_ruleset() {
  local name="$1"
  local payload="$2"

  # Check if ruleset already exists. Abort on API failure so a transient
  # listing error never results in an accidental duplicate ruleset.
  local list_json
  if ! list_json=$(gh api -H "Accept: application/vnd.github+json" "/repos/${OWNER_REPO}/rulesets?includes_parents=false"); then
    echo "ERROR: failed to list rulesets while upserting '${name}'" >&2
    exit 1
  fi

  local existing_id
  existing_id=$(echo "$list_json" | jq -r --arg name "$name" '.[] | select(.name == $name) | .id // empty')

  if [[ "$DRY_RUN" == "true" ]]; then
    if [[ -n "$existing_id" ]]; then
      echo "[DRY-RUN] Would update ruleset '${name}' (id=${existing_id}) with payload:"
    else
      echo "[DRY-RUN] Would create ruleset '${name}' with payload:"
    fi
    echo "$payload" | jq .
    return 0
  fi

  if [[ -n "$existing_id" ]]; then
    echo "Updating ruleset '${name}' (id=${existing_id})..."
    echo "$payload" | gh api --method PUT \
      -H "Accept: application/vnd.github+json" \
      "/repos/${OWNER_REPO}/rulesets/${existing_id}" \
      --input -
    echo "Ruleset '${name}' updated."
  else
    echo "Creating ruleset '${name}'..."
    echo "$payload" | gh api --method POST \
      -H "Accept: application/vnd.github+json" \
      "/repos/${OWNER_REPO}/rulesets" \
      --input -
    echo "Ruleset '${name}' created."
  fi
}

# Protect history before granting any exceptions to the PR rules.
# Never add a bypass actor here, including the repository owner.
upsert_ruleset "1.x-history" '{
  "name": "1.x-history",
  "target": "branch",
  "enforcement": "active",
  "conditions": {
    "ref_name": {
      "include": ["~DEFAULT_BRANCH"],
      "exclude": []
    }
  },
  "rules": [
    { "type": "deletion" },
    { "type": "non_fast_forward" }
  ],
  "bypass_actors": []
}'

# Only @sasakiuri may push directly or skip the PR checks.
# GitHub Actions (15368) must report every required check.
# Dependabot approvals use github-actions[bot], which is not a code owner.
upsert_ruleset "1.x" '{
  "name": "1.x",
  "target": "branch",
  "enforcement": "active",
  "conditions": {
    "ref_name": {
      "include": ["~DEFAULT_BRANCH"],
      "exclude": []
    }
  },
  "rules": [
    { "type": "required_linear_history" },
    {
      "type": "pull_request",
      "parameters": {
        "required_approving_review_count": 0,
        "dismiss_stale_reviews_on_push": true,
        "require_code_owner_review": false,
        "require_last_push_approval": false,
        "required_review_thread_resolution": true,
        "require_extra_approval_for_unattributed_changes": false,
        "allowed_merge_methods": ["rebase"]
      }
    },
    {
      "type": "required_status_checks",
      "parameters": {
        "strict_required_status_checks_policy": true,
        "required_status_checks": [
          { "context": "CI Required", "integration_id": 15368 },
          { "context": "validate", "integration_id": 15368 },
          { "context": "dependency-review", "integration_id": 15368 },
          { "context": "Analyze (javascript-typescript)", "integration_id": 15368 },
          { "context": "gitleaks", "integration_id": 15368 }
        ]
      }
    }
  ],
  "bypass_actors": [
    { "actor_type": "User", "actor_id": 34340317, "bypass_mode": "always" }
  ]
}'
# Remove the old ruleset only after its replacement has been applied.
delete_ruleset_if_exists "protect-1.x"

# ===========================================================================
# Integration branches are temporary. Permit normal cleanup after promotion.
# Each task contributes one commit and only the final PR to 1.x needs CI.
# ===========================================================================
upsert_ruleset "integration-squash" '{
  "name": "integration-squash",
  "target": "branch",
  "enforcement": "active",
  "conditions": {
    "ref_name": {
      "include": ["refs/heads/integration/**/*"],
      "exclude": []
    }
  },
  "rules": [
    { "type": "non_fast_forward" },
    { "type": "required_linear_history" },
    {
      "type": "pull_request",
      "parameters": {
        "required_approving_review_count": 0,
        "dismiss_stale_reviews_on_push": false,
        "require_code_owner_review": false,
        "require_last_push_approval": false,
        "required_review_thread_resolution": false,
        "require_extra_approval_for_unattributed_changes": true,
        "allowed_merge_methods": ["squash"]
      }
    }
  ],
  "bypass_actors": []
}'

# ===========================================================================
# protect-canary (reserved for canary releases)
# ===========================================================================
upsert_ruleset "protect-canary" '{
  "name": "protect-canary",
  "target": "branch",
  "enforcement": "active",
  "conditions": {
    "ref_name": {
      "include": ["refs/heads/canary"],
      "exclude": []
    }
  },
  "rules": [
    { "type": "deletion" },
    { "type": "non_fast_forward" },
    {
      "type": "pull_request",
      "parameters": {
        "required_approving_review_count": 1,
        "dismiss_stale_reviews_on_push": true,
        "require_code_owner_review": true,
        "require_last_push_approval": false,
        "required_review_thread_resolution": true
      }
    },
    {
      "type": "required_status_checks",
      "parameters": {
        "strict_required_status_checks_policy": true,
        "required_status_checks": [
          { "context": "CI Required" }
        ]
      }
    }
  ],
  "bypass_actors": []
}'

# ===========================================================================
# lock-main  (read-only archive branch)
# ===========================================================================
upsert_ruleset "lock-main" '{
  "name": "lock-main",
  "target": "branch",
  "enforcement": "active",
  "conditions": {
    "ref_name": {
      "include": ["refs/heads/main"],
      "exclude": []
    }
  },
  "rules": [
    { "type": "deletion" },
    { "type": "non_fast_forward" },
    {
      "type": "update"
    }
  ],
  "bypass_actors": []
}'

echo ""
echo "All rulesets processed."
