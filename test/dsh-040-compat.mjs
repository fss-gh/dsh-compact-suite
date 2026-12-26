/**
 * Compatibility checks for the running DSH 0.4.0-alpha.1 surface.
 *
 * The other fixtures extract and exercise pure host/client functions. This one
 * guards the integration points that broke after the 0.3.x baseline: the linked
 * install's module resolution, Cordis listener options, the renamed request
 * finish event, compaction-basic's retainTail-gated retention, the auth default
 * on WebServer routes, projection state reads, and the removed
 * useAnchoredPosition primitive.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import assert from "node:assert/strict";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const host = readFileSync(join(root, "lib", "index.js"), "utf8");
const client = readFileSync(join(root, "lib", "client.js"), "utf8");

// Linked local installs resolve imports from the workspace, not the profile:
// the host entry must import using Node built-ins only.
const mod = await import("file:///" + join(root, "lib", "index.js").replace(/\\/g, "/"));
assert.equal(typeof mod.apply, "function", "host entry exports apply");
assert.equal(mod.Config, undefined, "no schemastery-dependent Config export");
assert.equal(pkg.dependencies?.["@deepseek-ai/schemastery"], undefined);
assert.equal(pkg.engines?.dsh, "^0.4.0-alpha.1", "engines.dsh accepts the running 0.4.0-alpha.1");

assert.match(host, /fiber\.provisions/, "services are read from Cordis fiber provisions");
assert.doesNotMatch(host, /fiber\.store\??\./, "removed Cordis fiber.store is not dereferenced");
assert.match(host, /getProjections\(session, \["contextPressure"\]\)/, "projection read uses the current API");
assert.match(host, /auth: "anonymous"/, "plugin route declares its trust model explicitly");
assert.match(host, /getState\(key\) \{/, "replay view forwards projection state reads");
assert.match(host, /live !== requestHeader\) return measurement;/, "meter aligns durable pressure-header calls too");

// DSH 0.4.0-alpha.1: agent/request-error is gone. The overflow observer listens
// to agent/request-finish, checks the finish reason first, and passes control on.
assert.doesNotMatch(host, /ctx\.on\("agent\/request-error"/, "removed agent/request-error event is not subscribed");
assert.match(
	host,
	/ctx\.on\("agent\/request-finish", \(payload, next\) => \{[\s\S]*?const reason = payload\?\.reason;[\s\S]*?reason\?\.kind !== "error" && reason\?\.kind !== "aborted"[\s\S]*?reason\?\.failure\?\.code !== CONTEXT_WINDOW_EXCEEDED_CODE[\s\S]*?return next\(\);\s*\}, \{ global: true, prepend: true \}\);/,
	"request-finish observer checks reason kind and failure then passes control onward",
);

// DSH 0.4.0-alpha.1: compaction-basic only honours retainRatio / retainTokens
// under retainTail: true. Explicit retention must carry that form; "default"
// restores the engine's original tail form (quoting by default on 0.4).
assert.match(host, /const explicitRetention = resolvedRetainTokens !== null \|\| resolvedRetainRatio !== null;/, "explicit retention is detected");
assert.match(host, /if \(explicitRetention\) next\.retainTail = true;/, "explicit retention enables the verbatim tail");
assert.match(host, /original\.retainTail === undefined\) delete next\.retainTail;/, "default mode restores the engine's tail form");
assert.match(host, /\|\| config\.retainTail !== next\.retainTail/, "retainTail changes trigger the config write");

assert.doesNotMatch(
	client,
	/primitives\.useAnchoredPosition|require\("@deepseek-ai\/dsh-client-ui-primitives"\)/,
	"client does not call the removed anchored-position primitive",
);
assert.ok(!pkg.dsh.client.inject.includes("@deepseek-ai/dsh-client-ui-primitives"));
assert.match(pkg.dsh.client.inject.join(","), /@deepseek-ai\/dsh-client-locale/);

console.log("dsh 0.4.0-alpha.1 compatibility: all assertions passed");