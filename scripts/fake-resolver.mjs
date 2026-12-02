#!/usr/bin/env node
// A fake link resolver for development, serving the contract fixtures on
// http://localhost:8787. It is the first consumer of the fixtures and a
// reference, for anyone building a resolver, for what the client expects.
//
//   node scripts/fake-resolver.mjs [--delay <ms>] [--fail <rate>] [--token <value>] [--history]
//
// --delay adds latency to every resolve answer, --fail answers 502 at that
// rate, and --token sets the expected token, "dev" by default. The manifest
// answers at once so the settings check stays quick. A request whose url
// matches a fixture gets that fixture's recorded response; any other url gets
// an unlisted-host answer with a made-up title, so every link gains a title.
//
// --history adds the history feature to the manifest and keeps a saved list
// in memory, merged with the app's own mergeEntries(), so the sync between
// two browser windows can be worked on without the Worker. Without the flag
// a history request answers 403 no-history, as a shared address does.

import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";

import { mergeEntries } from "../src/sync.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const contractDir = path.resolve(__dirname, "..", "contract");

const port = 8787;
const maxUrlBytes = 8 * 1024;
const maxBodyBytes = 1024 * 1024;
const allowedOrigins = [
  "http://localhost:5173",
  "http://127.0.0.1:5173",
  "http://localhost:4173",
  "http://127.0.0.1:4173"
];

const { values: flags } = parseArgs({
  options: {
    delay: { type: "string", default: "0" },
    fail: { type: "string", default: "0" },
    token: { type: "string", default: "dev" },
    history: { type: "boolean", default: false }
  }
});

const delayMs = Math.max(0, Number(flags.delay) || 0);
const failRate = Math.min(1, Math.max(0, Number(flags.fail) || 0));
const token = flags.token;
const keepsHistory = flags.history;

const fixtures = fs
  .readdirSync(contractDir)
  .filter((file) => file.endsWith(".json"))
  .sort()
  .map((file) => JSON.parse(fs.readFileSync(path.join(contractDir, file), "utf8")));

function fixtureByName(name) {
  const fixture = fixtures.find((candidate) => candidate.name === name);
  if (!fixture) {
    throw new Error(`Missing contract fixture ${name}.`);
  }

  return fixture;
}

const plainManifest = fixtureByName("manifest");
const manifest = keepsHistory
  ? {
      ...plainManifest,
      response: {
        ...plainManifest.response,
        body: {
          ...plainManifest.response.body,
          features: [...plainManifest.response.body.features, "history"]
        }
      }
    }
  : plainManifest;

// The saved history, newest first. It lives as long as the process.
let savedEntries = [];
const errors = {
  badUrl: fixtureByName("error-bad-url"),
  badToken: fixtureByName("error-bad-token"),
  method: fixtureByName("error-method"),
  tooLarge: fixtureByName("error-too-large"),
  upstream: fixtureByName("error-upstream")
};

// Fixtures that carry a token or a method describe the fake upstream's own
// checks, which run before the url lookup; they are not matched by url.
const resolveFixtures = fixtures.filter(
  (fixture) => fixture.request.url !== null && !("token" in fixture.request) && !("method" in fixture.request)
);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseHttpUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}

function madeUpAnswer(url) {
  const page = url.pathname === "/" ? "" : url.pathname;
  return {
    version: 1,
    url: url.href,
    expanded: false,
    hops: [url.href],
    meta: {
      title: `Made-up title for ${url.hostname}${page}`,
      description: "Served by scripts/fake-resolver.mjs for a url with no contract fixture.",
      siteName: url.hostname
    }
  };
}

function errorAnswer(status, error, message) {
  return { status, body: { error, message } };
}

// Reads the request body as text, up to the cap; null when it is larger.
async function readBody(request) {
  const chunks = [];
  let size = 0;

  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBodyBytes) {
      return null;
    }

    chunks.push(chunk);
  }

  return Buffer.concat(chunks).toString("utf8");
}

// POST <endpoint>&history=1: merges the body's entries into the saved list
// and answers the whole list, as the contract's history route does.
async function answerHistory({ request, method, hasToken }) {
  if (method !== "POST") {
    return errorAnswer(405, "method", "history takes POST");
  }

  if (!hasToken) {
    return errors.badToken.response;
  }

  if (!keepsHistory) {
    return errorAnswer(403, "no-history", "this resolver keeps no history");
  }

  const text = await readBody(request);
  if (text === null) {
    return errorAnswer(413, "too-large", `body exceeds ${maxBodyBytes} bytes`);
  }

  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return errorAnswer(400, "bad-body", "body is not JSON");
  }

  if (!body || typeof body !== "object" || !Array.isArray(body.entries)) {
    return errorAnswer(400, "bad-body", "body has no entries array");
  }

  savedEntries = mergeEntries(savedEntries, body.entries, Date.now());
  return { status: 200, body: { version: 1, entries: savedEntries } };
}

// Decides the answer for a request: { status, body } with body null for a
// response without one. Errors use the recorded bodies of the fixtures.
async function answer({ request, method, url, hasToken }) {
  if (url.searchParams.has("history")) {
    return answerHistory({ request, method, hasToken });
  }

  if (method !== "GET" && method !== "HEAD") {
    return errors.method.response;
  }

  if (!hasToken) {
    return errors.badToken.response;
  }

  const target = url.searchParams.get("url");
  if (target === null) {
    return manifest.response;
  }

  if (delayMs > 0) {
    await sleep(delayMs);
  }

  if (failRate > 0 && Math.random() < failRate) {
    return errors.upstream.response;
  }

  if (Buffer.byteLength(target) > maxUrlBytes) {
    return errors.tooLarge.response;
  }

  const parsed = parseHttpUrl(target);
  if (!parsed) {
    return errors.badUrl.response;
  }

  const fixture = resolveFixtures.find((candidate) => candidate.request.url === target);
  if (fixture) {
    return fixture.response;
  }

  return { status: 200, body: madeUpAnswer(parsed) };
}

function corsHeaders(origin) {
  const headers = {
    "Cache-Control": "no-store",
    "Content-Type": "application/json; charset=utf-8",
    "X-Content-Type-Options": "nosniff"
  };

  if (allowedOrigins.includes(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
    headers["Vary"] = "Origin";
  }

  return headers;
}

function describe(url) {
  if (url.searchParams.has("history")) {
    return "history";
  }

  const target = url.searchParams.get("url");
  const parsed = target === null ? null : parseHttpUrl(target);
  return target === null ? "manifest" : parsed ? parsed.hostname : "bad-url";
}

async function handle(request, response) {
  const started = Date.now();
  const url = new URL(request.url, `http://localhost:${port}`);
  const headers = corsHeaders(request.headers.origin);

  if (request.method === "OPTIONS") {
    response.writeHead(204, { ...headers, "Access-Control-Allow-Methods": "GET, POST" });
    response.end();
    return;
  }

  const result = await answer({
    request,
    method: request.method,
    url,
    hasToken: url.searchParams.get("token") === token
  });
  const body = JSON.stringify(result.body);

  response.writeHead(result.status, headers);
  response.end(request.method === "HEAD" ? undefined : body);

  // The log never carries the query string: it would hold the token and
  // every link the app cleans.
  console.log(`${request.method} ${result.status} ${describe(url)} ${Date.now() - started}ms`);
}

const server = http.createServer((request, response) => {
  handle(request, response).catch((error) => {
    console.error(error);
    response.writeHead(500, corsHeaders(request.headers.origin));
    response.end(JSON.stringify({ error: "internal", message: String(error) }));
  });
});

server.listen(port, "127.0.0.1", () => {
  const settings = [
    `token ${token}`,
    delayMs ? `delay ${delayMs} ms` : "no delay",
    failRate ? `fail rate ${failRate}` : "no failures",
    keepsHistory ? "history kept in memory" : "no history"
  ].join(", ");
  console.log(`Fake resolver on http://localhost:${port}/?token=${token} (${settings})`);
  console.log(`Serving ${resolveFixtures.length} resolve fixtures and the manifest; CORS for ${allowedOrigins.join(", ")}`);
});
