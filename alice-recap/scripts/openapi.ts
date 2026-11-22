/**
 * Generates OpenAPI 3.1 specification from apps/web/app/api routes → artifacts/openapi.json.
 * Usage: pnpm openapi
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const API_DIR = path.join(ROOT, "apps/web/app/api");
const OUT_FILE = path.join(ROOT, "artifacts/openapi.json");

const HTTP_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;

function walkRoutes(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkRoutes(full));
    } else if (entry.isFile() && entry.name === "route.ts") {
      out.push(full);
    }
  }
  return out.sort();
}

function toOpenApiPath(routeFile: string): { apiPath: string; params: string[]; tag: string } {
  const rel = path.relative(API_DIR, path.dirname(routeFile)).replaceAll("\\", "/");
  const segments = rel ? rel.split("/") : [];
  const params: string[] = [];
  const formatted = segments.map((seg) => {
    const catchAll = seg.match(/^\[\.\.\.(.+)\]$/);
    if (catchAll) {
      params.push(catchAll[1]!);
      return `{${catchAll[1]}}`;
    }
    const single = seg.match(/^\[(.+)\]$/);
    if (single) {
      params.push(single[1]!);
      return `{${single[1]}}`;
    }
    return seg;
  });
  return {
    apiPath: `/api/${formatted.join("/")}`,
    params,
    tag: segments[0] ?? "core",
  };
}

function detectMethods(source: string): string[] {
  const found: string[] = [];
  for (const m of HTTP_METHODS) {
    const re = new RegExp(`export\\s+(?:async\\s+function|const)\\s+${m}\\b`);
    if (re.test(source)) found.push(m);
  }
  return found;
}

function main() {
  const files = walkRoutes(API_DIR);
  const paths: Record<string, Record<string, unknown>> = {};
  let endpointCount = 0;

  for (const file of files) {
    const source = fs.readFileSync(file, "utf8");
    const methods = detectMethods(source);
    if (methods.length === 0) continue;

    const { apiPath, params, tag } = toOpenApiPath(file);
    paths[apiPath] = {};

    for (const method of methods) {
      endpointCount += 1;
      const isPublic =
        apiPath === "/api/health" ||
        apiPath === "/api/auth/me" ||
        apiPath === "/api/plans" ||
        apiPath === "/api/voices" ||
        apiPath === "/api/fonts" ||
        apiPath === "/api/funnel" ||
        apiPath === "/api/payment-config" ||
        apiPath === "/api/demo/voice" ||
        apiPath === "/api/telegram/webhook";

      paths[apiPath][method.toLowerCase()] = {
        tags: [tag],
        summary: `${method} ${apiPath}`,
        security: isPublic ? [] : [{ cookieAuth: [], csrfHeader: [] }],
        ...(params.length > 0
          ? {
              parameters: params.map((name) => ({
                name,
                in: "path",
                required: true,
                schema: { type: "string" },
              })),
            }
          : {}),
        responses: {
          "200": { description: "Success" },
          "400": { $ref: "#/components/responses/ErrorResponse" },
          "401": { $ref: "#/components/responses/ErrorResponse" },
          "403": { $ref: "#/components/responses/ErrorResponse" },
        },
      };
    }
  }

  const spec = {
    openapi: "3.1.0",
    info: {
      title: "ALICE Recap API",
      version: "1.0.0",
      description: "ALICE Recap v1 REST API specification across Auth, Studio, Render, Payments, Manual BYOK, and Admin/Ops.",
    },
    servers: [{ url: "/" }],
    paths,
    components: {
      securitySchemes: {
        cookieAuth: { type: "apiKey", in: "cookie", name: "alice_session" },
        csrfHeader: { type: "apiKey", in: "header", name: "x-csrf-token" },
      },
      responses: {
        ErrorResponse: {
          description: "Structured API error",
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["error", "code"],
                properties: {
                  error: { type: "string" },
                  code: { type: "string" },
                  details: { type: "object" },
                },
              },
            },
          },
        },
      },
    },
  };

  fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
  fs.writeFileSync(OUT_FILE, `${JSON.stringify(spec, null, 2)}\n`, "utf8");
  console.log(`✅ Generated ${OUT_FILE} (${Object.keys(paths).length} paths, ${endpointCount} operations)`);
}

main();
