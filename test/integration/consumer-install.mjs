// Fresh-consumer install test for the dependency contract (Pi SDK 1.6.0
// alignment).
//
// The 1.0.x-era override is gone: pi-coding-agent 1.6.0 and pi-durable 1.6.0
// pin their @earendil-works dependencies exactly, so an unguided consumer
// install cannot drift onto an incompatible codemode or chord copy. What this
// fixture exercises is that verified configuration, from fresh temporary
// consumer directories with no override of any kind:
//
// 1. bun install, unguided — asserted: the install succeeds, the import
//    chain works (the extension root, the durable backend pivot, and
//    pi-coding-agent itself), every shipped asset is present, and every
//    pi-codemode copy in the tree is the exact 1.6.0 pin carrying the
//    released symbol.
// 2. npm install, unguided — asserted with the same rule.
//
// The fusion package is installed from a packed tarball, not from `file:<dir>`:
// npm symlinks directory dependencies, so a file: directory install would make
// every import resolve through this repository's own node_modules and the
// consumer tree would never be tested at all. A tarball install gives both
// managers a real copy inside the consumer.
//
// All import probes run bun: the package publishes TypeScript sources for
// Bun-native hosts (the Pi harness and the OpenCode plugin runtime), so a
// plain-node consumer needing its own transpile pipeline is a recorded
// boundary, not a defect this fixture polices.
//
// Model-free; touches the network only to install from the registry.
import { mkdtemp, readdir, readFile, rm, writeFile, copyFile, stat } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { writeArtifact } from "./artifact.mjs";

const repo = resolve(import.meta.dirname, "../..");

/** The 1.6.0 stack, installed with no override: the verified configuration. */
const manifest = (tarball) => ({
	name: "fusion-consumer-probe",
	private: true,
	type: "module",
	dependencies: {
		"@earendil-works/pi-coding-agent": "1.6.0",
		"@earendil-works/pi-durable": "1.6.0",
		"fusion-harness-extension": `file:${tarball}`,
	},
});

async function codemodeCopies(consumerDir) {
	const copies = [];
	const pending = [join(consumerDir, "node_modules")];
	while (pending.length > 0) {
		const dir = pending.pop();
		let entries;
		try {
			entries = await readdir(dir, { withFileTypes: true });
		} catch {
			continue;
		}
		for (const entry of entries) {
			if (!entry.isDirectory()) continue;
			const path = join(dir, entry.name);
			if (entry.name === "pi-codemode") {
				copies.push(await describeCopy(consumerDir, path));
				continue;
			}
			pending.push(path);
		}
	}
	return copies;
}

// The published surface the install guide depends on: the OpenCode agent
// definitions ship with the package, the consolidated install guide ships,
// and the Pi project-local discovery shim ships. Missing files break the
// documented install steps, so these are asserted like the codemode rows.
async function shippedAssets(consumerDir) {
	const pkgRoot = join(consumerDir, "node_modules/fusion-harness-extension");
	const wanted = {
		"agent fusion.md": join(pkgRoot, "examples/opencode/agents/fusion.md"),
		"agent fusion-executor.md": join(pkgRoot, "examples/opencode/agents/fusion-executor.md"),
		"agent fusion-scout.md": join(pkgRoot, "examples/opencode/agents/fusion-scout.md"),
		"install guide": join(pkgRoot, "docs/install.md"),
		"Pi discovery shim": join(pkgRoot, ".pi/extensions/fusion.ts"),
		"operator CLI": join(pkgRoot, "src/workspace/resolve.ts"),
	};
	const assets = {};
	for (const [label, path] of Object.entries(wanted)) {
		try {
			await stat(path);
			assets[label] = true;
		} catch {
			assets[label] = false;
		}
	}
	return assets;
}

async function describeCopy(consumerDir, packageDir) {
	const base = { inTree: relative(consumerDir, packageDir), version: "unreadable", carriesSymbol: false };
	try {
		const pkg = JSON.parse(await readFile(join(packageDir, "package.json"), "utf8"));
		base.version = pkg.version;
		const declarations = await readFile(join(packageDir, "dist/declarations.js"), "utf8");
		base.carriesSymbol = declarations.includes("toCodemodeIdentifier");
	} catch {}
	return base;
}

async function importProbe(consumerDir) {
	// Two pivots, deliberately: the root entry (the extension default export)
	// alone passes everywhere — a broken transitive chain only surfaces when
	// that chain itself evaluates, so the probe also imports the
	// durable/executor backend pivot and finally pi-coding-agent itself.
	const script = [
		"const suffix = 'IMPORT-PASS';",
		"const m = await import('fusion-harness-extension');",
		"if (typeof m.default !== 'function') throw new Error('unexpected default export shape');",
		`await import('${pathToFileURL(join(consumerDir, "node_modules/fusion-harness-extension/src/pi/durable/backend.ts")).href}');`,
		`await import('${pathToFileURL(join(consumerDir, "node_modules/@earendil-works/pi-coding-agent/dist/index.js")).href}');`,
		"console.log('IMPORT-OK');",
	].join("\n");
	const result = spawnSync("bun", ["-e", script], { cwd: consumerDir, encoding: "utf8" });
	const output = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim();
	return { importOk: result.status === 0 && output.includes("IMPORT-OK"), output: output.split("\n").slice(-4).join("\n") };
}

function npmAvailable() {
	return spawnSync("npm", ["--version"], { encoding: "utf8" }).status === 0;
}

const packTarball = async () => {
	const dest = await mkdtemp(join(tmpdir(), "fusion-pack-"));
	const pack = spawnSync("npm", ["pack", repo, "--json", "--pack-destination", dest], { encoding: "utf8" });
	if (pack.status !== 0) throw new Error(`npm pack failed: ${pack.stdout} ${pack.stderr}`);
	const packed = JSON.parse(pack.stdout)[0];
	return join(dest, packed.filename);
};

async function scenario(name, { manager, tarball }) {
	const consumerDir = await mkdtemp(join(tmpdir(), "fusion-consumer-"));
	try {
		const tarballPath = await (async () => {
			await copyFile(tarball, join(consumerDir, "fusion.tgz"));
			return join(consumerDir, "fusion.tgz");
		})();
		await writeFile(join(consumerDir, "package.json"), `${JSON.stringify(manifest(tarballPath), null, 2)}\n`);
		const installer = manager === "bun" ? ["bun", ["install"]] : ["npm", ["install", "--no-audit", "--no-fund", "--loglevel=error"]];
		const install = spawnSync(installer[0], installer[1], { cwd: consumerDir, encoding: "utf8" });
		const copies = await codemodeCopies(consumerDir);
		const shipped = await shippedAssets(consumerDir);
		const probe = await importProbe(consumerDir);
		return {
			name,
			manager,
			guided: false,
			installExit: install.status,
			installNote: install.status === 0 ? "" : `${install.stdout ?? ""}${install.stderr ?? ""}`.split("\n").filter(Boolean).slice(-3).join(" | "),
			copies,
			shipped,
			importOk: probe.importOk,
			probeNote: probe.output,
		};
	} finally {
		await rm(consumerDir, { recursive: true, force: true });
	}
}

const run = async () => {
	const tarball = await packTarball();
	const result = { checkedAt: new Date().toISOString(), tarball, scenarios: [] };
	// The exact-pin window: pi-coding-agent 1.6.0 depends on pi-codemode 1.6.0
	// exactly, so a healthy unguided tree carries only that version, with the
	// released symbol.
	const assertHealthy = (scenario) => {
		const shippedAll = Object.values(scenario.shipped ?? {}).every(Boolean) && Object.keys(scenario.shipped ?? {}).length > 0;
		const healthy = scenario.installExit === 0 && scenario.importOk && shippedAll
			&& scenario.copies.length > 0
			&& scenario.copies.every((copy) => copy.version === "1.6.0" && copy.carriesSymbol);
		const shippedGaps = Object.entries(scenario.shipped ?? {}).filter(([, present]) => !present).map(([label]) => label);
		return {
			healthy,
			failure: healthy ? "" : `install=${scenario.installExit}, importOk=${scenario.importOk}, shippedGaps=${JSON.stringify(shippedGaps)}, copies=${JSON.stringify(scenario.copies)}`,
		};
	};

	const bunUnguided = await scenario("bun default (unguided, the verified configuration)", { manager: "bun", tarball });
	bunUnguided.assert = assertHealthy(bunUnguided);
	result.scenarios.push(bunUnguided);

	if (npmAvailable()) {
		const npmUnguided = await scenario("npm default (unguided, the verified configuration)", { manager: "npm", tarball });
		npmUnguided.assert = assertHealthy(npmUnguided);
		result.scenarios.push(npmUnguided);
	}

	result.ok = result.scenarios.every((scenario) => scenario.assert.healthy !== false);
	return result;
};

let result;
try {
	result = await run();
} catch (error) {
	// Failures preserve evidence too: even an unexpected throw from run()
	// writes its artifact instead of exiting bare.
	result = { ok: false, error: String(error?.stack ?? error), scenarios: [] };
}
result.tools = { bun: Bun.version, npm: spawnSync("npm", ["--version"], { encoding: "utf8" }).stdout?.trim() ?? "unavailable" };
try { result.artifact = await writeArtifact("consumer-install", result); } catch {}
const outPath = process.argv[2];
if (outPath) await writeFile(outPath, `${JSON.stringify(result, null, 2)}\n`);
console.log(JSON.stringify(result, null, 2));
process.exit(result.ok ? 0 : 1);
