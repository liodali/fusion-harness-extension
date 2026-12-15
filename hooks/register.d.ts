/** Type declarations for the Fusion mod (hooks/register.js). The mod itself
 * is plain JavaScript that runs inside Claude Code's process; this file
 * exists so the TypeScript test suite can import it. The unit tests pin the
 * behavior; these declarations only describe the exported shapes. */

export interface StatusSnapshot {
	runId: string;
	phase?: string;
	executed?: boolean;
	revisions?: number;
	finalFixUsed?: boolean;
	scoutCalls?: number;
	model?: { provider: string; modelId: string };
	pending?: { action: string; requestId: string };
	awaiting?: { kind: "delegation" | "scout"; requestId: string };
	updatedAt?: string;
}

export function parseStatusSnapshot(value: unknown): StatusSnapshot | undefined;

export function bandSummary(status: StatusSnapshot | undefined): string;

export const INSTRUCTIONS: {
	run: (task: string) => string;
	status: string;
	doctor: string;
	resume: string;
	stop: (reason: string) => string;
	clean: string;
};

export interface ModHookContext {
	command: { register: (definition: { name: string; description: string; argumentHint?: string; immediate?: boolean }) => Promise<void> };
	fs: { read: (path: string) => Promise<string>; write: (path: string, data: string) => Promise<void>; exists: (path: string) => Promise<boolean> };
	session: { root: () => Promise<string>; model: () => Promise<string> };
	config: { list: () => Promise<{ key: string; value: unknown }[]> };
	store: { get: (key: string) => Promise<unknown>; set: (key: string, value: unknown) => Promise<void> };
	env: { get: (name: string) => Promise<string | undefined> };
	prompt: { submit: (submission: { text: string; asUser?: boolean }) => Promise<unknown> };
	ui: {
		invalidate: (component: string) => void;
		toast: (text: string) => void;
		ask: (question: string, labels: string[]) => Promise<string>;
		resolve: (event: unknown) => { Box: (props: Record<string, unknown>) => unknown; Text: (props: Record<string, unknown>) => unknown; Button: (props: Record<string, unknown>) => unknown; Input: (props: Record<string, unknown>) => unknown };
	};
}

export type Role = "supervisor" | "executor" | "scout";
export interface RoleConfig {
	models: Partial<Record<Role, string>>;
	efforts: Partial<Record<Role, string>>;
}
export const ROLES: Role[];
export const MODELS: string[];
export const EFFORTS: string[];
export const DEFAULT_MODELS: Record<Role, string>;
export const DEFAULT_EFFORTS: { supervisor: string; executor: string };
export const MODE_CONTEXT: string;
export const AMENDMENT_CONTEXT: string;
export function runInProgress(status: StatusSnapshot | undefined): boolean;
export function redTheme(source: { overrides?: Record<string, string> } & Record<string, unknown>): { overrides: Record<string, string> } & Record<string, unknown>;
export function unpaintedTheme(current: string, painted: { original: string; written: string }): string;
export function parseRoleConfig(value: unknown): RoleConfig;
export function roleChoice(config: RoleConfig, role: Role): { model: string; effort?: string; follows?: "executor" | "supervisor" };
export function tierOf(modelId: unknown): string | undefined;
export function parseConfigArgs(args: string): { role: Role; model?: string; effort?: string; reset?: boolean } | undefined;
export function roleLine(config: RoleConfig): string;
export function isInside(root: string, path: string): boolean;

/** The manual-approve surface: commands that destroy state while a Fusion
 * run owns the workspace. */
export function isRiskyCommand(command: unknown): boolean;

/** Test seam: reset the module-level snapshot cache. */
export function resetStatusCache(): void;

export function register(on: (event: string, matcherOrHandler: Record<string, unknown> | ((dollar: ModHookContext, event: unknown, next: (value: unknown) => unknown) => Promise<unknown>), maybeHandler?: (dollar: ModHookContext, event: unknown, next: (value: unknown) => unknown) => Promise<unknown>) => void): void;
