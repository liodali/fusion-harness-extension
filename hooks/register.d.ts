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
	config: (model: string) => string;
	doctor: string;
	resume: string;
	stop: (reason: string) => string;
	clean: string;
};

export interface ModHookContext {
	command: { register: (definition: { name: string; description: string; argumentHint?: string; immediate?: boolean }) => Promise<void> };
	fs: { read: (path: string) => Promise<string> };
	prompt: { submit: (submission: { text: string; asUser?: boolean }) => Promise<unknown> };
	ui: {
		invalidate: (component: string) => void;
		toast: (text: string) => void;
		ask: (question: string, labels: string[]) => Promise<string>;
		resolve: (event: unknown) => { Box: (props: Record<string, unknown>) => unknown; Text: (props: Record<string, unknown>) => unknown; Button: (props: Record<string, unknown>) => unknown; Input: (props: Record<string, unknown>) => unknown };
	};
}

/** The manual-approve surface: commands that destroy state while a Fusion
 * run owns the workspace. */
export function isRiskyCommand(command: unknown): boolean;

/** Test seam: reset the module-level snapshot cache. */
export function resetStatusCache(): void;

export function register(on: (event: string, matcherOrHandler: Record<string, unknown> | ((dollar: ModHookContext, event: unknown, next: (value: unknown) => unknown) => Promise<unknown>), maybeHandler?: (dollar: ModHookContext, event: unknown, next: (value: unknown) => unknown) => Promise<unknown>) => void): void;
