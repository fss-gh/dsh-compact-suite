/**
 * 保留量语义回归：DSH 0.4.0-alpha.1 的 compaction-basic 只有在 `retainTail: true`
 * 时才读取 retainRatio / retainTokens（默认 false，改为在检查点里引用近期对话）。
 *
 * 从 `lib/index.js` 抽出真正的 `applyRatio` / `restoreEngines` / `resolvePolicy` 等函数，
 * 装进一个 `new Function` 作用域，对一份 0.4.0-alpha.1 `resolveConfig` 形状的引擎配置
 * 跑一遍，再用引擎真实的 `resolveCompactSpec` 规则核对：显式保留量一定小于阈值，且
 * 启用了原文尾部；「默认」恢复引擎原来的引用模式；暂停/卸载恢复原配置。
 *
 * 用法：
 *   node test/retain-tail.mjs [要检查的 lib/index.js 路径]
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const target = process.argv[2] ?? join(here, "..", "lib", "index.js");
const source = readFileSync(target, "utf8");

function sliceFunction(text, name) {
	const at = text.indexOf(`function ${name}(`);
	if (at < 0) throw new Error(`夹具找不到 function ${name}`);
	const open = text.indexOf("{", at);
	if (open < 0) throw new Error(`夹具找不到 function ${name} 的函数体`);
	let depth = 0;
	for (let i = open; i < text.length; i++) {
		if (text[i] === "{") depth++;
		else if (text[i] === "}") {
			depth--;
			if (depth === 0) return text.slice(at, i + 1);
		}
	}
	throw new Error(`function ${name} 的大括号不平衡`);
}

function sliceDeclaration(text, name) {
	const re = new RegExp(`^(?:const|let|var)\\s+${name}\\s*=`, "m");
	const match = re.exec(text);
	if (match === null) throw new Error(`夹具找不到声明 ${name}`);
	const semi = text.indexOf(";", match.index);
	if (semi < 0) throw new Error(`声明 ${name} 没有结尾分号`);
	return text.slice(match.index, semi + 1);
}

const CONSTANTS = [
	"MIN_RATIO",
	"MIN_SLIDER_RATIO",
	"MAX_RATIO",
	"FALLBACK_RATIO",
	"RETENTION_MARGIN_TOKENS",
	"DEFAULT_RETAIN_RATIO",
	"AUTO_RETAIN_FRACTION",
	"AUTO_RETAIN_MIN",
	"AUTO_RETAIN_MAX",
	"AUTO_GROWTH_FRACTION",
	"AUTO_GROWTH_MIN",
	"AUTO_GROWTH_MAX",
	"HEADROOM_TOKENS",
	"OWNED_BY_SUITE"
];

const STATE = [
	"currentRatio",
	"currentAuto",
	"currentEnabled",
	"currentRetainRatio",
	"currentRetainTokens",
	"currentGrowthTokens",
	"resolvedThresholdRatio",
	"resolvedRetainRatio",
	"resolvedRetainTokens",
	"resolvedGrowthTokens",
	"activeSessionId",
	"contextWindowById",
	"engineOriginals",
	"engineBaseline",
	"warnedUnadoptable",
	"outputFloorTokens",
	"outputFloorReported"
];

const FUNCTIONS = [
	"autoPolicy",
	"resolvePolicy",
	"baselineOf",
	"isForeignTakeover",
	"reportOutputFloor",
	"applyRatio",
	"restoreEngines"
];

const pieces = [];
for (const name of CONSTANTS) pieces.push(sliceDeclaration(source, name));
for (const name of STATE) pieces.push(sliceDeclaration(source, name));
for (const name of FUNCTIONS) pieces.push(sliceFunction(source, name));

const body = `
let __engines = [];
function compactionEngines() { return __engines; }
${pieces.join("\n")}
return {
	applyRatio,
	restoreEngines,
	resolvePolicy,
	load: (patch) => {
		if (patch.engines !== undefined) __engines = patch.engines;
		if (patch.currentRatio !== undefined) currentRatio = patch.currentRatio;
		if (patch.currentAuto !== undefined) currentAuto = patch.currentAuto;
		if (patch.currentEnabled !== undefined) currentEnabled = patch.currentEnabled;
		if (patch.currentRetainRatio !== undefined) currentRetainRatio = patch.currentRetainRatio;
		if (patch.currentRetainTokens !== undefined) currentRetainTokens = patch.currentRetainTokens;
		if (patch.activeSessionId !== undefined) activeSessionId = patch.activeSessionId;
		if (patch.windows !== undefined) {
			contextWindowById.clear();
			for (const [key, value] of Object.entries(patch.windows)) contextWindowById.set(key, value);
		}
	},
	read: () => ({
		resolvedThresholdRatio,
		resolvedRetainRatio,
		resolvedRetainTokens,
		resolvedGrowthTokens
	}),
	originals: engineOriginals,
	constants: { OWNED_BY_SUITE, HEADROOM_TOKENS }
};
`;

const scope = new Function(body)();

let failures = 0;
function check(ok, label, detail) {
	if (ok) {
		process.stdout.write(`  ✅ ${label}${detail === undefined ? "" : `　${detail}`}\n`);
	} else {
		failures++;
		process.stdout.write(`  ❌ ${label}${detail === undefined ? "" : `　${detail}`}\n`);
	}
}

/** 0.4.0-alpha.1 resolveConfig 返回的默认形状（dsh-base 未配置 compaction-basic 时）。 */
function freshEngine() {
	const original = {
		thresholdRatio: 0.8,
		headroomTokens: 65536,
		retainTail: false,
		retainRatio: 0.16,
		quoteRatio: 0.16,
		quoteTokens: 32768,
		quoteBeforeSummary: false,
		includeFailedToolCalls: false,
		summarizationProvider: "",
		summarizationModel: "",
		maxTokens: 65536,
		minSummaryTokens: 16384,
		maxPressureFailures: 3,
		maxOverflowRetries: 1,
		modelPolicies: [],
		auto: true
	};
	return { config: original, original };
}

function mount(engine) {
	const ctx = {
		registry: new Map([["runtime", { fibers: [{ provisions: [{ name: "compaction", value: engine }] }] }]]),
		logger: { warn() {}, info() {} }
	};
	scope.load({ engines: [engine], activeSessionId: "s1", windows: { s1: 200000 } });
	return ctx;
}

/**
 * compaction-basic 0.4.0-alpha.1 `resolveCompactSpec` 的真实规则：
 * 只有 retainTail 为 true 才读保留量；阈值取 ratio 项与容量项较小者。
 */
function compactSpec(config, contextWindow, reservedCompletionTokens = 0) {
	const messageBudgetTokens = contextWindow - reservedCompletionTokens;
	const pressureBudgetTokens = messageBudgetTokens - config.headroomTokens;
	const thresholdTokens = Math.floor(Math.min(contextWindow * config.thresholdRatio, pressureBudgetTokens));
	let retainTokens = 0;
	if (config.retainTail === true) {
		retainTokens = config.retainTokens === undefined
			? Math.floor(messageBudgetTokens * config.retainRatio)
			: config.retainTokens;
	}
	return { thresholdTokens, retainTokens, retainTail: config.retainTail === true };
}

const WINDOW = 200000;

process.stdout.write("\n自动模式（窗口 200K，比例 0.8）\n");
{
	const engine = freshEngine();
	const ctx = mount(engine);
	scope.load({ currentRatio: 0.8, currentAuto: true, currentEnabled: true, currentRetainRatio: null, currentRetainTokens: null });
	scope.resolvePolicy();
	check(scope.read().resolvedRetainTokens === 3200, "auto 先算出保留 3200 tokens", `实际 ${scope.read().resolvedRetainTokens}`);
	const applied = scope.applyRatio(ctx, 0.8);
	check(applied === 1, "接管了 1 个引擎");
	const c = engine.config;
	check(c.retainTail === true, "显式保留量写入 retainTail: true（0.4 的引擎才会读它）");
	check(c.retainTokens === 3200, "写入保留 tokens 3200", `实际 ${c.retainTokens}`);
	check(c.retainRatio === undefined, "互斥的 retainRatio 被删掉，避免旧值残留");
	check(c.thresholdRatio === 0.8, "阈值比例写入 0.8");
	check(c.headroomTokens === -1e6 && scope.constants.HEADROOM_TOKENS === -1e6, "强制 headroom 哨兵 -1e6");
	check(c.maxTokens === 65536 && c.minSummaryTokens === 16384, "maxTokens / minSummaryTokens 原样保留");
	check(c.quoteRatio === 0.16 && c.quoteTokens === 32768, "引用模式字段（quoteRatio / quoteTokens）原样保留，暂停时可还原");
	check(c[scope.constants.OWNED_BY_SUITE] === true, "写入了所有权标记");
	const spec = compactSpec(c, WINDOW);
	check(spec.retainTail === true && spec.retainTokens === 3200, "引擎 0.4 规则下真的保留 3200 tokens（不是被忽略的 0）", `retain=${spec.retainTokens}`);
	check(spec.retainTokens < spec.thresholdTokens, "保留量严格小于阈值，引擎不会抛配置错", `${spec.retainTokens} < ${spec.thresholdTokens}`);
	check(scope.originals.get(engine) === engine.original, "原始配置被保存，供暂停/卸载还原");
}

process.stdout.write("\n手动比例（retainRatio 0.3）\n");
{
	const engine = freshEngine();
	const ctx = mount(engine);
	scope.load({ currentRatio: 0.8, currentAuto: false, currentEnabled: true, currentRetainRatio: 0.3, currentRetainTokens: null });
	scope.resolvePolicy();
	scope.applyRatio(ctx, 0.8);
	const c = engine.config;
	check(c.retainTail === true, "手动比例同样需要 retainTail: true");
	check(c.retainRatio === 0.3 && c.retainTokens === undefined, "写入比例并清掉互斥的 tokens");
	const spec = compactSpec(c, WINDOW);
	check(spec.retainTokens === Math.floor(WINDOW * 0.3), "引擎按比例算出保留 60000 tokens", `实际 ${spec.retainTokens}`);
	check(spec.retainTokens < spec.thresholdTokens, "保留量严格小于阈值", `${spec.retainTokens} < ${spec.thresholdTokens}`);
}

process.stdout.write("\n手动绝对值（retainTokens 5000）\n");
{
	const engine = freshEngine();
	const ctx = mount(engine);
	scope.load({ currentRatio: 0.8, currentAuto: false, currentEnabled: true, currentRetainRatio: null, currentRetainTokens: 5000 });
	scope.resolvePolicy();
	scope.applyRatio(ctx, 0.8);
	const c = engine.config;
	check(c.retainTail === true, "手动绝对值同样需要 retainTail: true");
	check(c.retainTokens === 5000 && c.retainRatio === undefined, "写入 tokens 5000 并清掉互斥的占比");
	const spec = compactSpec(c, WINDOW);
	check(spec.retainTokens === 5000 && spec.retainTokens < spec.thresholdTokens, "引擎 0.4 规则下保留 5000 tokens 且小于阈值", `${spec.retainTokens} < ${spec.thresholdTokens}`);
}

process.stdout.write("\n手动「默认」：跟随 DSH 0.4 引擎自己的引用模式\n");
{
	const engine = freshEngine();
	const ctx = mount(engine);
	scope.load({ currentRatio: 0.8, currentAuto: true, currentEnabled: true, currentRetainRatio: null, currentRetainTokens: null });
	scope.resolvePolicy();
	scope.applyRatio(ctx, 0.8);
	check(engine.config.retainTail === true, "先处于显式保留量的接管状态");
	scope.load({ currentAuto: false, currentRetainRatio: null, currentRetainTokens: null });
	scope.resolvePolicy();
	scope.applyRatio(ctx, 0.8);
	const c = engine.config;
	check(c.retainTail === false, "默认模式恢复引擎原来的 retainTail（0.4 默认 false = 引用模式）");
	check(c.retainRatio === 0.16 && c.retainTokens === undefined, "保留字段恢复成引擎原值（retainRatio 0.16）");
	const spec = compactSpec(c, WINDOW);
	check(spec.retainTail === false && spec.retainTokens === 0, "0.4 引擎在默认模式下不保留原文尾部", `retain=${spec.retainTokens}`);
}

process.stdout.write("\n暂停 / 卸载：原样还原\n");
{
	const engine = freshEngine();
	const ctx = mount(engine);
	scope.load({ currentRatio: 0.8, currentAuto: true, currentEnabled: true, currentRetainRatio: null, currentRetainTokens: null });
	scope.resolvePolicy();
	scope.applyRatio(ctx, 0.8);
	check(engine.config !== engine.original && engine.config.retainTail === true, "接管后配置被替换");
	const restored = scope.restoreEngines(ctx);
	check(restored === 1, "还原了 1 个引擎");
	check(engine.config === engine.original, "配置引用回到原始对象（含 0.4 默认 retainTail: false）");
	check(engine.config.retainTail === false && engine.config.retainRatio === 0.16, "暂停后回到引擎自己的引用默认");
	check(scope.originals.get(engine) === undefined, "还原后清掉原始配置记录，可再次接管");
	scope.applyRatio(ctx, 0.8);
	check(engine.config.retainTail === true && engine.config.retainTokens === 3200, "再次接管仍能正确写入保留量与尾部形式");
}

process.stdout.write(`\n${failures === 0 ? "全部通过 ✅" : `失败 ${failures} 项 ❌`}\n`);
process.exit(failures === 0 ? 0 : 1);