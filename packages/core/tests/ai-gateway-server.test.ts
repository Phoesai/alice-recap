import { createServer } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createPinnedProviderLookup,
  fetchWithPublicDnsPinning,
  resolvePublicProviderAddresses,
} from "../src/ai-gateway-server.js";

describe("DNS-pinned provider egress policy", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("accepts public A and AAAA answers and pins only the resolved addresses", async () => {
    const answers = [
      { address: "93.184.216.34", family: 4 },
      { address: "2606:4700:4700::1111", family: 6 },
    ];
    const resolved = await resolvePublicProviderAddresses("provider.example", {
      lookupImpl: async (hostname) => {
        expect(hostname).toBe("provider.example");
        return answers;
      },
    });
    expect(resolved).toEqual(answers);

    const lookup = createPinnedProviderLookup("provider.example", resolved);
    const pinned = await new Promise<Array<{ address: string; family: number }>>((resolve, reject) => {
      lookup("provider.example", { all: true, verbatim: true }, (error, address) => {
        if (error) return reject(error);
        if (!Array.isArray(address)) return reject(new Error("Expected all pinned DNS records."));
        resolve(address);
      });
    });
    expect(pinned).toEqual(answers);
  });

  it("rejects a hostname if any A or AAAA answer points to a private or reserved range", async () => {
    await expect(
      resolvePublicProviderAddresses("rebind.example", {
        lookupImpl: async () => [
          { address: "93.184.216.34", family: 4 },
          { address: "169.254.169.254", family: 4 },
        ],
      }),
    ).rejects.toMatchObject({ code: "VALIDATION_FAILED" });

    await expect(
      resolvePublicProviderAddresses("private-v6.example", {
        lookupImpl: async () => [{ address: "fd00::1", family: 6 }],
      }),
    ).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
  });

  it("fails closed for empty or failed DNS resolution and known metadata names", async () => {
    await expect(
      resolvePublicProviderAddresses("empty.example", { lookupImpl: async () => [] }),
    ).rejects.toThrow(/did not resolve/);
    await expect(
      resolvePublicProviderAddresses("failed.example", {
        lookupImpl: async () => {
          throw new Error("DNS unavailable");
        },
      }),
    ).rejects.toThrow(/could not be safely resolved/);

    let lookups = 0;
    await expect(
      resolvePublicProviderAddresses("metadata.google.internal", {
        lookupImpl: async () => {
          lookups += 1;
          return [{ address: "8.8.8.8", family: 4 }];
        },
      }),
    ).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
    expect(lookups).toBe(0);
  });

  it("rejects an unsafe DNS answer before opening a provider connection", async () => {
    await expect(
      fetchWithPublicDnsPinning(
        "https://attacker-controlled.example/v1/chat/completions",
        { method: "POST", body: "{}" },
        { lookupImpl: async () => [{ address: "10.0.0.8", family: 4 }] },
      ),
    ).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
  });

  it("pins DNS for built-in provider hosts instead of bypassing address validation", async () => {
    const lookupImpl = vi.fn(async () => [{ address: "10.0.0.8", family: 4 }]);

    await expect(
      fetchWithPublicDnsPinning("https://api.openai.com/v1/chat/completions", {}, { lookupImpl }),
    ).rejects.toMatchObject({ code: "VALIDATION_FAILED" });

    expect(lookupImpl).toHaveBeenCalledWith("api.openai.com");
  });

  it("serializes request bodies and never follows provider redirects", async () => {
    const server = createServer((request, response) => {
      if (request.url === "/redirect") {
        response.writeHead(302, { Location: "/final" });
        response.end("redirect body");
        return;
      }
      if (request.url === "/too-large") {
        response.writeHead(200);
        response.end(Buffer.alloc(2048, 0x61));
        return;
      }
      if (request.url === "/stream") {
        response.writeHead(200);
        response.end(Buffer.alloc(4096, 0x62));
        return;
      }
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer | string) => {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      });
      request.on("end", () => {
        const body = Buffer.concat(chunks).toString("utf8");
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end(JSON.stringify({
          method: request.method,
          contentType: request.headers["content-type"],
          contentLength: request.headers["content-length"],
          body,
        }));
      });
    });

    try {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
      });
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Expected a TCP listener.");
      const lookupImpl = async () => [{ address: "127.0.0.1", family: 4 }];
      const baseUrl = `http://localhost:${address.port}`;
      const body = new URLSearchParams({ text: "hello world" });
      const response = await fetchWithPublicDnsPinning(
        `${baseUrl}/post`,
        { method: "POST", body },
        { lookupImpl },
      );
      const received = await response.json() as {
        method: string;
        contentType: string;
        contentLength: string;
        body: string;
      };
      expect(received).toMatchObject({
        method: "POST",
        contentType: expect.stringContaining("application/x-www-form-urlencoded"),
        body: "text=hello+world",
      });
      expect(received.contentLength).toBe(String(Buffer.byteLength(received.body)));

      await expect(
        fetchWithPublicDnsPinning(`${baseUrl}/redirect`, {}, { lookupImpl }),
      ).rejects.toThrow(/redirects are disabled/i);

      const manualRedirect = await fetchWithPublicDnsPinning(
        `${baseUrl}/redirect`,
        { redirect: "manual" },
        { lookupImpl, streamResponse: true },
      );
      expect(manualRedirect.status).toBe(302);
      expect(manualRedirect.headers.get("location")).toBe("/final");
      expect(await manualRedirect.text()).toBe("redirect body");

      await expect(
        fetchWithPublicDnsPinning(`${baseUrl}/too-large`, {}, {
          lookupImpl,
          maxResponseBytes: 1024,
        }),
      ).rejects.toThrow(/size limit/i);

      const streamed = await fetchWithPublicDnsPinning(`${baseUrl}/stream`, {}, {
        lookupImpl,
        maxResponseBytes: 1024,
        streamResponse: true,
      });
      expect((await streamed.arrayBuffer()).byteLength).toBe(4096);
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve());
      });
    }
  });

  it("allows only fixed provider origins through non-redirecting fetch on Cloudflare Workers", async () => {
    const fetchMock = vi.fn(async () => new Response("ok", { status: 200 }));
    const lookupImpl = vi.fn(async () => [{ address: "10.0.0.8", family: 4 }]);
    vi.stubGlobal("WebSocketPair", class WebSocketPair {});
    vi.stubGlobal("fetch", fetchMock);

    const response = await fetchWithPublicDnsPinning("https://api.openai.com/v1/models", {
      method: "GET",
    }, { lookupImpl });
    const googleTokenResponse = await fetchWithPublicDnsPinning("https://oauth2.googleapis.com/token", {
      method: "POST",
      redirect: "error",
      body: "grant_type=authorization_code",
    }, { lookupImpl });
    const googleUserResponse = await fetchWithPublicDnsPinning("https://openidconnect.googleapis.com/v1/userinfo", {
      headers: { Authorization: "Bearer oauth-token" },
      redirect: "error",
    }, { lookupImpl });
    expect(response.status).toBe(200);
    expect(googleTokenResponse.status).toBe(200);
    expect(googleUserResponse.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.openai.com/v1/models",
      expect.objectContaining({ redirect: "error" }),
    );
    expect(fetchMock).toHaveBeenCalledWith(
      "https://oauth2.googleapis.com/token",
      expect.objectContaining({ redirect: "error" }),
    );
    expect(fetchMock).toHaveBeenCalledWith(
      "https://openidconnect.googleapis.com/v1/userinfo",
      expect.objectContaining({ redirect: "error" }),
    );
    expect(lookupImpl).not.toHaveBeenCalled();

    await expect(
      fetchWithPublicDnsPinning("https://custom-provider.example/v1", {}, { lookupImpl }),
    ).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
    expect(lookupImpl).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("refuses to let a socket lookup escape its pinned hostname", async () => {
    const lookup = createPinnedProviderLookup("provider.example", [
      { address: "93.184.216.34", family: 4 },
    ]);
    await expect(
      new Promise<string>((resolve, reject) => {
        lookup("attacker.example", { family: 4, all: false }, (error, address) => {
          if (error) return reject(error);
          resolve(String(address));
        });
      }),
    ).rejects.toMatchObject({ code: "EHOSTUNREACH" });
  });
});
