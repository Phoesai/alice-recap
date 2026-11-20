/**
 * ALICE Recap — k6 Load & Smoke Script (M7 T7.3 / §16)
 * Target: 50 concurrent VUs sustained, 0% 5xx, p95 < 500ms on read/API endpoints.
 * Usage: k6 run -e BASE_URL=http://127.0.0.1:3000 load/smoke.js
 */
import http from "k6/http";
import { check, sleep } from "k6";

export const options = {
  stages: [
    { duration: "15s", target: 20 },
    { duration: "45s", target: 50 },
    { duration: "15s", target: 0 },
  ],
  thresholds: {
    http_req_failed: ["rate<0.01"],
    http_req_duration: ["p(95)<500"],
  },
};

const BASE = __ENV.BASE_URL || "http://127.0.0.1:3000";

export default function () {
  const health = http.get(`${BASE}/api/health`);
  check(health, {
    "health 200": (r) => r.status === 200,
    "has CSP": (r) => Boolean(r.headers["Content-Security-Policy"]),
  });

  const me = http.get(`${BASE}/api/auth/me`);
  check(me, {
    "auth/me 200": (r) => r.status === 200,
  });

  const voices = http.get(`${BASE}/api/voices`);
  check(voices, {
    "voices 200": (r) => r.status === 200,
  });

  const fonts = http.get(`${BASE}/api/fonts`);
  check(fonts, {
    "fonts 200": (r) => r.status === 200,
  });

  const plans = http.get(`${BASE}/api/plans`);
  check(plans, {
    "plans 200": (r) => r.status === 200,
  });

  // Verify admin gate never leaks without auth (401 expected, never 500)
  const adminBlocked = http.get(`${BASE}/api/admin/dashboard`, {
    responseCallback: http.expectedStatuses(401),
  });
  check(adminBlocked, {
    "admin blocked 401": (r) => r.status === 401,
  });

  sleep(0.5);
}
