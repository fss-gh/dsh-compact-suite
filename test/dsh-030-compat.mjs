/**
 * Compatibility checks for the running DSH 0.3.0-rc.4 surface.
 *
 * The other fixtures extract and exercise pure host/client functions. This one
 * guards the integration points that broke after the 0.2.x baseline: the linked
 * install's module resolution, Cordis 4.2's fiber provisions, the auth default
 * on WebServer routes, the waterfall handler shape, projection state reads, and
 * the removed useAnchoredPosition primitive.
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
assert.equal(pkg.engines?.dsh, "^0.3.0-rc.4");

assert.match(host, /fiber\.provisions/, "services are read from Cordis 4.2 provisions");
assert.doesNotMatch(host, /fiber\.store\??\./, "removed Cordis fiber.store is not dereferenced");
assert.match(host, /getProjections\(session, \["contextPressure"\]\)/, "projection read uses the current API");
assert.match(host, /auth: "anonymous"/, "plugin route declares its trust model explicitly");
assert.match(
	host,
	/ctx\.on\("agent\/request-error", \(payload, next\) => \{[\s\S]*?return next\(\);\s*\}, \{ global: true \}\);/,
	"waterfall listener passes control onward",
);
assert.match(host, /getState\(key\) \{/, "replay view forwards projection state reads");
assert.match(host, /live !== requestHeader\) return measurement;/, "meter aligns durable pressure-header calls too");

assert.doesNotMatch(
	client,
	/primitives\.useAnchoredPosition|require\("@deepseek-ai\/dsh-client-ui-primitives"\)/,
	"client does not call the removed anchored-position primitive",
);
assert.ok(!pkg.dsh.client.inject.includes("@deepseek-ai/dsh-client-ui-primitives"));
assert.match(pkg.dsh.client.inject.join(","), /@deepseek-ai\/dsh-client-locale/);

console.log("dsh 0.3.0-rc.4 compatibility: all assertions passed");
