#!/usr/bin/env bash
# M0 DoD: prove the security headers are actually served (plan §17 M0).
set -u
URL="${1:-http://localhost:3000}"
fail=0

check() {
  local header="$1"
  local expect="$2"
  if curl -sSI "$URL" | tr -d '\r' | grep -qi "^${header}: .*${expect}"; then
    echo "  ✅ ${header}"
  else
    echo "  ❌ ${header} (expected to contain '${expect}')"
    fail=1
  fi
}

echo "Checking security headers at ${URL}"
check "content-security-policy" "default-src 'self'"
check "content-security-policy" "frame-ancestors 'none'"
check "strict-transport-security" "max-age=31536000"
check "x-content-type-options" "nosniff"
check "referrer-policy" "strict-origin-when-cross-origin"

echo "Checking /api/health"
if curl -sS "${URL}/api/health" | grep -q '"ok":true'; then
  echo "  ✅ /api/health ok"
else
  echo "  ❌ /api/health not ok"
  fail=1
fi

exit "$fail"
