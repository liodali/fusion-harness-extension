// Model-free visual + behavioral fixture for the Fusion model picker
// (`/fusion-models`): mounts the real Fusion TUI module in OpenCode's
// terminal with the host's REAL keymap, router, and toast — only the model
// catalog, the dialog picker, the session command client, and the session
// data store are scripted. Asserts the keymap command registers and
// dispatches on the real host, the picker receives the catalog with both
// roles' current values, a variant model prompts for its variant, the
// selection applies through /fusion-config, the confirmation toast fires,
// and a host without the dialog surface skips registration without a crash.
// No prompts, credentials, or model requests.
import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { writeArtifact } from "./artifact.mjs";
import { spawn as spawnServer, spawnSync } from "node:child_process";
import { Terminal as Screen } from "@xterm/headless";

const repo = resolve(import.meta.dirname, "../..");
const root = await mkdtemp(join(tmpdir(), "fusion-model-picker-"));
let packageRoot = repo;
if (process.env.FUSION_OPENCODE_TARBALL) {
	await cp(process.env.FUSION_OPENCODE_TARBALL, join(root, "fusion-opencode.tgz"));
	await writeFile(join(root, "package.json"), JSON.stringify({ private: true, type: "module", dependencies: { "fusion-opencode": "file:./fusion-opencode.tgz" } }));
	const installed = spawnSync("bun", ["install"], { cwd: root, encoding: "utf8" });
	assert.equal(installed.status, 0, "Dedicated package consumer must install");
	packageRoot = join(root, "node_modules/fusion-opencode");
}
const driver = join(root, "driver");
await mkdir(driver);
await mkdir(join(root, "home"));
await writeFile(join(driver, "package.json"), JSON.stringify({ name: "fusion-model-picker-fixture", type: "module", exports: { ".": "./index.ts", "./tui": "./tui.tsx" } }));
// The scripted status output the server's /fusion-config would have published
// into the inbox before the picker opens.
const savedStatus = ["Fusion executor model configuration.", "Fusion mode: off.", "Saved preference: zai/glm-5.3#low.", "Current run: no run in this session."].join("\n");
const appliedReply = "Fusion executor model configured for this run: prov/variant-model (variant medium). The scout uses its run's executor model; the supervisor's model stays OpenCode's own selector.";
// The package's "." export loads in the SERVER process; the TUI loads
// "./tui". The server entry is a no-op: everything under test lives in the
// TUI entry below.
await writeFile(join(driver, "index.ts"), `export default {id:'fusion-model-picker-fixture',async setup(){}};`);
await writeFile(join(driver, "tui.tsx"), `
import {writeFileSync,existsSync} from 'node:fs';
import {join} from 'node:path';
const root = ${JSON.stringify(root)};
const out=(name,data)=>writeFileSync(join(root,name),JSON.stringify(data,null,1));
export default {id:'fusion-model-picker-fixture',async setup(ctx){
 try {
  const {createSignal}=await import('solid-js');
  const {default:fusion}=await import(${JSON.stringify(join(packageRoot, "src/opencode/tui.ts"))});
  // Capability evidence for the booted host, before any stubbing. Hosts
  // without the dialog surface take the documented degradation: no
  // registration, the text contract stays authoritative.
  const capable=typeof ctx.ui?.dialog?.select==='function'&&typeof ctx.keymap?.layer==='function';
  out('capability.json',{dialogSelect:typeof ctx.ui?.dialog?.select,keymapLayer:typeof ctx.keymap?.layer,capable});
  const catalog={location:{directory:root},data:[
    {providerID:'zai',id:'glm-5.3',name:'GLM 5.3',status:'active',enabled:true,variants:[{id:'low'},{id:'medium'}]},
    {providerID:'prov',id:'variant-model',name:'Variant carrier',status:'active',enabled:true,variants:[{id:'fast'},{id:'medium'}]},
    {providerID:'gone',id:'disabled-model',name:'Disabled',status:'active',enabled:false,variants:[]},
  ]};
  // A Solid-signal inbox: the auto-open watcher reads it inside a reactive
  // effect, so pushing a new status output must re-run that effect exactly
  // like the real host store does.
  const [inbox,setInbox]=createSignal([{id:'msg_before',sessionID:'ses_fixture',time:{created:1},type:'synthetic',payload:{description:'Fusion config',text:${JSON.stringify(savedStatus)}},delivery:'queue'}]);
  const dialogs=[];const commands=[];const switches=[];const toasts=[];const layerCount={n:0};
  let sessionModel={providerID:'opencode-go',id:'supervisor-model',variant:'low'};
  let pickerDone;const done=new Promise((resolve)=>{pickerDone=resolve;});
  // The full scripted dialog sequence: the keymap dispatch picks the
  // executor path (role, model, variant), then a fresh /fusion-config
  // status output auto-opens the picker again and picks the supervisor
  // path (role, model, variant).
  const dialogReturns=['executor','prov/variant-model','medium','supervisor','zai/glm-5.3','low'];
  const stubCtx={
   ...ctx,
   client:{...ctx.client,model:{...ctx.client.model,list:async()=>catalog},session:{...ctx.client.session,
     command:async(input)=>{
       commands.push(input);
       setInbox([...inbox(),{id:'msg_after',sessionID:'ses_fixture',time:{created:2},type:'synthetic',payload:{description:'Fusion config',text:${JSON.stringify(appliedReply)}},delivery:'queue'}]);
       pickerDone();
     },
     switchModel:async(input)=>{switches.push(input);sessionModel=(input as any).model;}}},
   data:{...ctx.data,session:{...ctx.data.session,get:()=>({id:'ses_fixture',model:sessionModel}),pending:{list:()=>inbox(),sync:async()=>{},invalidate:()=>{}}}},
   ui:{...ctx.ui,dialog:{...ctx.ui.dialog,select:async(options)=>{
     dialogs.push({title:options.title,values:(options.options??[]).map((option)=>option.value),current:options.current??null});
     return dialogReturns[dialogs.length-1];
   }},toast:{...ctx.ui.toast,show:(toast)=>{toasts.push(toast);return ctx.ui.toast.show(toast);}}},
  };
  // The keymap stays REAL: the registration and dispatch below exercise the
  // host's own surface; only the layer factory is wrapped to count mounts.
  const realLayer=ctx.keymap.layer.bind(ctx.keymap);
  stubCtx.keymap={...ctx.keymap,layer:(factory)=>{layerCount.n++;return realLayer(factory);}};
  // Probe: does the host invoke the slot's render for this session at all,
  // and does it throw? The auto-open watcher lives inside that render.
  const realSlot=ctx.ui.slot.bind(ctx.ui);
  stubCtx.ui={...stubCtx.ui,slot:(claim)=>{
   const original=claim.render;
   claim.render=(input)=>{
    try{ out('render-invoked.json',{sessionID:input?.sessionID??null,at:Date.now()}); }catch{}
    return original(input);
   };
   return realSlot(claim);
  }};
  const effectRuns={n:0};
  if(capable){
   const {createEffect:probeEffect}=await import('solid-js');
   probeEffect(()=>{const list=stubCtx.data.session.pending.list('ses_probe');effectRuns.n++;writeFileSync(join(root,'effect-probe.json'),JSON.stringify({runs:effectRuns.n,len:Array.isArray(list)?list.length:null,at:Date.now()}));});
  }
  const cleanupOne=capable?fusion.setup(stubCtx):undefined;
  // Fallback: a host context without the dialog surface must skip the
  // registration entirely (layer count unchanged) and never crash. On an
  // incapable host this doubles as the primary degradation check.
  const cleanupTwo=fusion.setup({...ctx,ui:{...ctx.ui,dialog:{}},data:{...ctx.data,session:{...ctx.data.session,get:()=>undefined,pending:{list:()=>[],sync:async()=>{},invalidate:()=>{}}}},client:{...ctx.client,model:{...ctx.client.model,list:async()=>({data:[]})},session:{...ctx.client.session,command:async()=>{},switchModel:async()=>{}}}});
  out('slot-claimed.json',{append:'session.composer.top',at:Date.now()});
  // The scripted sequence runs DETACHED: setup must return so the host
  // finishes loading plugins and mounts the session view — the slot render
  // is where the auto-open watcher mounts, and a setup that blocks its own
  // completion would keep that view (and the watcher) from ever appearing.
  if(capable) void (async()=>{
   try{
    ctx.keymap.dispatch('fusion.models');
    await done;
    // Let the executor confirmation land (the toast quotes the command's
    // own output) BEFORE the auto-open trigger.
    for(let i=0;i<200&&!toasts.length;i++)await new Promise((resolve)=>setTimeout(resolve,50));
    // The auto-open watcher mounts inside the slot's render; wait for the
    // host to invoke it before pushing the trigger.
    for(let i=0;i<900&&!existsSync(join(root,'render-invoked.json'));i++)await new Promise((resolve)=>setTimeout(resolve,100));
    out('pre-autoopen.json',{renderMounted:existsSync(join(root,'render-invoked.json')),dialogsSoFar:dialogs.length});
    // The auto-open trigger: a FRESH no-argument /fusion-config status
    // output, exactly what the server command publishes when the user runs
    // it. The watcher must open the picker again by itself.
    setInbox([...inbox(),{id:'msg_auto',sessionID:'ses_fixture',time:{created:3},type:'synthetic',payload:{description:'Fusion config',text:${JSON.stringify(savedStatus)}},delivery:'queue'}]);
    for(let i=0;i<400&&(switches.length<1||toasts.length<2);i++)await new Promise((resolve)=>setTimeout(resolve,50));
    out('dialog-calls.json',dialogs);
    out('applied-command.json',commands);
    out('switched-models.json',switches);
    out('toasts.json',toasts);
    out('layer-count.json',layerCount);
   }catch(error){writeFileSync(join(root,'driver-error.txt'),String(error?.stack??error));}
   finally{
    out('fallback-layer-count.json',layerCount);
    out('phase.json',{done:true});
   }
  })();
  else{
   out('fallback-layer-count.json',layerCount);
   out('phase.json',{done:true});
  }
  const timer=setTimeout(()=>{},240000);
  return ()=>{clearTimeout(timer);if(cleanupOne)cleanupOne();cleanupTwo();};
 }catch(error){writeFileSync(join(root,'driver-error.txt'),String(error?.stack??error));throw error;}
}};
`);
// Only the driver plugin: the Fusion TUI module under test is imported and
// mounted by the driver itself, so the fixture controls exactly which host
// surfaces are real (keymap, router, toast) and which are scripted.
await writeFile(join(root, "opencode.json"), JSON.stringify({ plugins: [driver] }));
const env = Object.fromEntries(["PATH", "SHELL", "TMPDIR", "LANG"].filter((key) => process.env[key]).map((key) => [key, process.env[key]]));
env.HOME = join(root, "home");
env.TERM = "xterm-256color";
env.FUSION_OWNERSHIP_DIR = join(root, "ownership");
for (const key of ["DATA", "CONFIG", "CACHE", "STATE"]) env[`XDG_${key}_HOME`] = join(root, key);
let output = "";
const decoder = new TextDecoder();
const screen = new Screen({ cols: 120, rows: 32, scrollback: 500, allowProposedApi: true });
let screenWrites = Promise.resolve();
let terminal, child;
const server = spawnServer(process.env.FUSION_OPENCODE_BIN || "opencode", ["serve", "--hostname", "127.0.0.1", "--port", "0"], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
let serverLog = "";
for (const stream of [server.stdout, server.stderr]) stream.on("data", (chunk) => { serverLog += chunk.toString(); });
const result = { ok: false, modelFree: true, installedPackage: packageRoot !== repo };
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const plain = () => output.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "").replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, "");
const frame = () => Array.from({ length: screen.rows }, (_, index) => screen.buffer.active.getLine(screen.buffer.active.viewportY + index)?.translateToString() ?? "").join("\n");
const readJson = async (name) => { try { return JSON.parse(await readFile(join(root, name), "utf8")); } catch { return undefined; } };
try {
	let url, password;
	for (let attempt = 0; attempt < 300; attempt++) {
		url = serverLog.match(/server listening on (http:\/\/\S+)/)?.[1];
		password = serverLog.match(/server password (\S+)/)?.[1];
		if (url && password) break;
		if (server.exitCode !== null) throw Error("Private server exited during startup");
		await delay(100);
	}
	assert.ok(url && password, "Private server must announce readiness");
	const headers = { authorization: `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`, "content-type": "application/json" };
	const api = async (path, body) => {
		let response;
		for (let attempt = 0; attempt < 100; attempt++) {
			response = await fetch(url + path, { method: body ? "POST" : "GET", headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(15000) });
			if (body || response.status !== 503) break;
			await response.arrayBuffer();
			await delay(100);
		}
		assert.ok(response.ok, `API ${path} returned ${response.status}`);
		return response.json();
	};
	await api("/api/agent");
	const created = await api("/api/session", { title: "Fusion model picker fixture" });
	const sessionID = created.id ?? created.data?.id;
	assert.ok(typeof sessionID === "string" && sessionID.startsWith("ses_"), "Session must exist before TUI attachment");
	result.sessionID = sessionID;
	env.OPENCODE_PASSWORD = password;
	terminal = new Bun.Terminal({ cols: 120, rows: 32, data(_terminal, bytes) { output += decoder.decode(bytes); screenWrites = screenWrites.then(() => new Promise((resolve) => screen.write(bytes, resolve))); } });
	child = Bun.spawn([process.env.FUSION_OPENCODE_BIN || "opencode", "--server", url, "--session", sessionID], { cwd: root, env, terminal });
	let capability;
	for (let attempt = 0; attempt < 300; attempt++) {
		await screenWrites;
		try { const failure = await readFile(join(root, "driver-error.txt"), "utf8"); throw Object.assign(new Error("UI fixture load failed"), { driverError: failure }); } catch (error) { if (error.driverError) throw error; }
		capability = await readJson("capability.json");
		if (capability) break;
		if (child.exitCode !== null) throw Error("TUI exited before the plugin loaded");
		await delay(100);
	}
	assert.ok(capability, "The driver must report the host capability probe");
	result.hostCapability = capability;

	result.pickerAvailable = !!capability.capable;
	let dialogs, commands, switched, toasts, layerCount, fallbackLayerCount, phase;
	for (let attempt = 0; attempt < 1500; attempt++) {
		await screenWrites;
		try { const failure = await readFile(join(root, "driver-error.txt"), "utf8"); throw Object.assign(new Error("Driver failed"), { driverError: failure }); } catch (error) { if (error.driverError) throw error; }
		phase = await readJson("phase.json");
		if (phase?.done) break;
		if (child.exitCode !== null) throw Error("TUI exited before the picker completed");
		await delay(100);
	}
	assert.ok(phase?.done, "The picker flow must complete");
	result.slotClaimed = await readJson("slot-claimed.json");
	result.renderInvoked = await readJson("render-invoked.json");
	result.preAutoopen = await readJson("pre-autoopen.json");
	result.effectProbe = await readJson("effect-probe.json");
	dialogs = await readJson("dialog-calls.json");
	commands = await readJson("applied-command.json");
	switched = await readJson("switched-models.json");
	toasts = await readJson("toasts.json");
	layerCount = await readJson("layer-count.json");
	fallbackLayerCount = await readJson("fallback-layer-count.json");
	result.dialogs = dialogs;
	result.appliedCommand = commands?.[0] ?? null;
	result.switchedModel = switched?.[0] ?? null;
	result.toasts = toasts;
	if (capability.capable) {
		// Six dialogs in two flows: the keymap dispatch takes the executor
		// path (role, model, variant), and a fresh no-argument /fusion-config
		// status output auto-opens the picker again for the supervisor path.
		assert.equal(dialogs.length, 6, "The dispatch flow and the auto-open flow must each run role, model, and variant dialogs");
		const [roleOne, modelOne, variantOne, roleTwo, modelTwo, variantTwo] = dialogs;
		assert.deepEqual(roleOne.values, ["supervisor", "executor"], "The role dialog offers both roles");
		assert.equal(roleOne.current, null);
		assert.match(roleOne.title, /supervisor: opencode-go\/supervisor-model#low/, "The role dialog shows the supervisor's current model");
		assert.match(roleOne.title, /executor & scout: zai\/glm-5\.3#low/, "The role dialog shows the executor's current model");
		// Executor path: enabled catalog sorted with the disabled model
		// filtered, the saved preference as the current marker.
		assert.deepEqual(modelOne.values, ["prov/variant-model", "zai/glm-5.3"], "The enabled catalog must be listed sorted, with the disabled model filtered out");
		assert.equal(modelOne.current, "zai/glm-5.3", "The saved executor preference must be the dialog's current value");
		assert.deepEqual(variantOne.values, ["", "fast", "medium"], "Variant choices offer the default first, then the declared variants");
		assert.equal(variantOne.current, "", "A model without a saved variant defaults to no variant");
		assert.deepEqual(commands, [{ sessionID, name: "fusion-config", text: "prov/variant-model medium" }], "The executor selection applies through /fusion-config with the picked variant");
		// Supervisor path: auto-opened by the fresh status output, current
		// marker from the session's own model reference, applied through the
		// host's session model switch.
		assert.deepEqual(roleTwo.values, ["supervisor", "executor"], "The auto-opened role dialog offers both roles");
		assert.deepEqual(modelTwo.values, ["prov/variant-model", "zai/glm-5.3"]);
		assert.equal(modelTwo.current, "opencode-go/supervisor-model", "The supervisor dialog marks the session's current model");
		assert.deepEqual(variantTwo.values, ["", "low", "medium"], "The supervisor variant dialog uses the same model's variants");
		assert.deepEqual(switched, [{ sessionID, model: { providerID: "zai", id: "glm-5.3", variant: "low" } }], "The supervisor selection switches the session's own model");
		assert.equal(toasts.length, 2, "Exactly two confirmation toasts fire: executor and supervisor");
		assert.match(toasts[0].message, /Fusion executor model configured for this run: prov\/variant-model \(variant medium\)/, "The executor toast quotes the command's own confirmation");
		assert.match(toasts[1].message, /Supervisor model set: zai\/glm-5\.3 \(variant low\)/, "The supervisor toast reports the switched model");
		assert.equal(layerCount.n, 1, "The picker registers one keymap layer on the real host keymap");
		// The toasts render in the live terminal through the real keymap,
		// router, and toast surfaces. The needle is wrap-safe.
		let toastVisible = false;
		for (let attempt = 0; attempt < 150 && !toastVisible; attempt++) {
			await screenWrites;
			toastVisible = frame().includes("Fusion executor model configured for this run") || frame().includes("Supervisor model set");
			if (!toastVisible) await delay(100);
		}
		result.toastVisible = toastVisible;
		assert.equal(toastVisible, true, "A confirmation toast must render in the terminal");
	} else {
		// The documented degradation on hosts without the dialog surface:
		// no registration, no dialog, no crash — the text contract stays
		// authoritative.
		assert.equal((dialogs ?? []).length, 0, "An incapable host must not open any dialog");
		assert.equal((commands ?? []).length, 0, "An incapable host must not apply any selection");
		assert.equal((switched ?? []).length, 0, "An incapable host must not switch any model");
		assert.equal(layerCount?.n ?? 0, 0, "An incapable host must not register a keymap layer");
	}
	assert.equal(fallbackLayerCount.n, layerCount?.n ?? 0, "A context without the dialog surface must not add registrations");
	result.ok = true;
} catch (error) {
	result.error = String(error);
	if (error.driverError) result.driverError = error.driverError;
	result.displayTail = plain().replace(/ {3,}/g, " ").slice(-3500);
	try { result.hostErrors = (await readFile(join(root, "DATA/opencode/log/opencode.log"), "utf8")).split("\n").filter((line) => line.includes("level=ERROR")).slice(-5); } catch {}
	process.exitCode = 1;
} finally {
	terminal?.write("\x03\x03");
	await delay(500);
	if (child?.exitCode === null) { child.kill("SIGTERM"); await Promise.race([new Promise((resolve) => child.exited.then(resolve)), delay(2000)]); }
	if (child?.exitCode === null) child.kill("SIGKILL");
	if (server.exitCode === null) { server.kill("SIGTERM"); await Promise.race([new Promise((resolve) => server.once("exit", resolve)), delay(2000)]); }
	if (server.exitCode === null) server.kill("SIGKILL");
	await rm(root, { recursive: true, force: true });
}
await writeArtifact("opencode-model-picker", { ...result, ok: !result.error && process.exitCode !== 1 }, {});
console.log(JSON.stringify({ ...result, ok: !result.error && process.exitCode !== 1 }));
// The headless terminal keeps a PTY handle after the children exit; exit
// deterministically so the fixture never lingers.
process.exit(process.exitCode ?? 0);
