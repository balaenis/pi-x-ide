// The Roam server's IDE client. It discovers one loopback workspace and keeps the latest captured selection.
// This module keeps selection text and tokens in memory and does not log them.

import { createHash } from "node:crypto";
import { isAbsolute, relative, sep } from "node:path";
import {
	discoverIdeCandidates,
	type EditorSelectionSnapshot,
	formatEditorContext,
	formatLineRange,
	IdeConnection,
	type LockFileCandidate,
	snapshotKey,
} from "../dist/client.mjs";
import type { IdeAttachState } from "../contract.ts";
import type { CapturedSelection } from "./binding.ts";

export type { EditorSelectionSnapshot, LockFileCandidate };

export type RoamIdeStatus = "disconnected" | "connected" | "choose";
export type RoamIdeIntent = "selection_changed" | "at_mentioned" | "selection_cleared";

export type RoamIdeClientOptions = {
	readonly cwd: string;
	readonly lockDir?: string;
};

/** One IDE connection for a workspace. Selection is absent until the socket is open. */
export class RoamIdeClient {
	selection: EditorSelectionSnapshot | undefined;
	captured: CapturedSelection | undefined;
	/** The model-visible reminder, the same text the CLI extension attaches (its trailing newline included). */
	block: string | undefined;
	intent: RoamIdeIntent | undefined;
	status: RoamIdeStatus = "disconnected";
	connectedId: string | undefined;
	private connection: IdeConnection | undefined;
	private epoch = 0;
	/** The conversations that already sent the current selection to a model request. */
	private readonly sentSelections = new Set<string>();
	private selectionKey: string | undefined;
	private readonly listeners = new Set<(selection: EditorSelectionSnapshot | undefined) => void>();
	private readonly options: RoamIdeClientOptions;

	constructor(options: RoamIdeClientOptions) {
		this.options = options;
	}

	onSelection(listener: (selection: EditorSelectionSnapshot | undefined) => void): () => void {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	}

	/** The current selection for one conversation: none, still to send, or sent and unchanged since. */
	attachState(session: string, conversation: string): IdeAttachState {
		if (this.selection === undefined) return "idle";
		return this.sentSelections.has(attachmentKey(session, conversation)) ? "sent" : "pending";
	}

	/**
	 * Takes the current selection for one conversation once. A later request for the same unchanged selection gets
	 * nothing; a new, cleared, or reconnected selection is pending again.
	 */
	takeSelection(session: string, conversation: string): boolean {
		if (this.selection === undefined) return false;
		const key = attachmentKey(session, conversation);
		if (this.sentSelections.has(key)) return false;
		this.sentSelections.add(key);
		for (const listener of this.listeners) listener(this.selection);
		return true;
	}

	async matches(): Promise<LockFileCandidate[]> {
		const candidates = await discoverIdeCandidates({
			cwd: this.options.cwd,
			lockDir: this.options.lockDir,
			checkPid: false,
		});
		return candidates.filter((candidate) => candidate.matchLength > 0 && isLoopback(candidate.lock.host));
	}

	async connect(targetId?: string): Promise<LockFileCandidate | undefined> {
		const epoch = ++this.epoch;
		this.connection?.disconnect();
		this.connection = undefined;
		this.connectedId = undefined;
		const matched = await this.matches();
		if (epoch !== this.epoch) return undefined;
		const chosen =
			targetId === undefined ? onlyMatch(matched) : matched.find((candidate) => ideTargetId(candidate) === targetId);
		if (chosen === undefined) {
			if (targetId === undefined && matched.length > 1) {
				this.status = "choose";
				this.apply(epoch, undefined, undefined);
				return undefined;
			}
			this.fail(epoch);
			if (targetId !== undefined) throw new Error("pi-x-ide: the IDE is not available for this conversation");
			return undefined;
		}
		const connection = new IdeConnection(chosen, this.options.cwd, {
			onSelectionChanged: (snapshot) => this.apply(epoch, snapshot, "selection_changed"),
			onSelectionCleared: () => this.apply(epoch, undefined, "selection_cleared"),
			onAtMentioned: (params) => this.apply(epoch, params, "at_mentioned"),
			onDisconnected: () => this.fail(epoch),
			onError: () => {
				// Status reports the failure. The token and the selection are not logged.
			},
		});
		this.connection = connection;
		try {
			await connection.connect();
		} catch {
			if (epoch === this.epoch) {
				this.connection = undefined;
				this.fail(epoch);
			}
			return undefined;
		}
		if (epoch !== this.epoch) return undefined;
		this.status = "connected";
		this.connectedId = ideTargetId(chosen);
		return chosen;
	}

	disconnect(): void {
		this.epoch += 1;
		this.connection?.disconnect();
		this.connection = undefined;
		this.fail(this.epoch);
	}

	private fail(epoch: number): void {
		if (epoch !== this.epoch) return;
		this.status = "disconnected";
		this.connectedId = undefined;
		this.apply(epoch, undefined, undefined);
	}

	private apply(
		epoch: number,
		selection: EditorSelectionSnapshot | undefined,
		intent: RoamIdeIntent | undefined,
	): void {
		if (epoch !== this.epoch) return;
		const nextKey = selection === undefined ? undefined : snapshotKey(selection);
		if (nextKey !== this.selectionKey) {
			this.selectionKey = nextKey;
			this.sentSelections.clear();
		}
		this.selection = selection;
		this.intent = intent;
		this.captured = selection === undefined ? undefined : capture(selection, this.options.cwd);
		this.block = selection === undefined ? undefined : `${formatEditorContext(selection)}\n`;
		for (const listener of this.listeners) listener(selection);
	}
}

function attachmentKey(session: string, conversation: string): string {
	return JSON.stringify([session, conversation]);
}

function capture(snapshot: EditorSelectionSnapshot, cwd: string): CapturedSelection {
	// Count a line only once even when several cursors select parts of it.
	let lines = 0;
	let last = -1;
	for (const { selection } of snapshot.ranges.toSorted((a, b) => a.selection.start.line - b.selection.start.line)) {
		lines += Math.max(0, selection.end.line - Math.max(last + 1, selection.start.line) + 1);
		last = Math.max(last, selection.end.line);
	}
	return {
		path: displayPath(snapshot.filePath, snapshot.workspaceFolder || cwd),
		text: snapshot.ranges.map((item) => item.text).join("\n"),
		lines,
		rangeLabel: snapshot.ranges.map(formatLineRange).join(","),
	};
}

function displayPath(filePath: string, base: string): string {
	const rel = relative(base, filePath);
	if (!rel || rel.startsWith("..") || isAbsolute(rel)) return filePath.split(sep).join("/");
	return rel.split(sep).join("/");
}

function isLoopback(host: string): boolean {
	return host === "127.0.0.1" || host === "localhost" || host === "::1";
}

function onlyMatch(matched: readonly LockFileCandidate[]): LockFileCandidate | undefined {
	return matched.length === 1 ? matched[0] : undefined;
}

/** A stable id for one lock file. It does not contain the token, host, or port. */
export function ideTargetId(candidate: LockFileCandidate): string {
	const digest = createHash("sha256").update(`${candidate.lock.ide}\n${candidate.path}`).digest("hex").slice(0, 16);
	return `${candidate.lock.ide}:${digest}`;
}

/** The fields a page may see. The token, host, and port stay on the server. */
export function listedIde(candidate: LockFileCandidate): {
	id: string;
	name: string;
	workspaces: string[];
	pid: number | null;
} {
	return {
		id: ideTargetId(candidate),
		name: candidate.lock.name,
		workspaces: candidate.lock.workspaceFolders,
		pid: candidate.lock.pid ?? null,
	};
}

/**
 * A project row. Only the folder that matched this project is returned.
 * Other roots in the same lock stay on the server.
 */
export function listedProjectIde(candidate: LockFileCandidate): {
	id: string;
	name: string;
	workspaces: string[];
	pid: number | null;
} {
	const row = listedIde(candidate);
	return { ...row, workspaces: candidate.workspaceFolder === "" ? [] : [candidate.workspaceFolder] };
}
