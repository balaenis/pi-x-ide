// The compact IDE status. The icon stays visible so the person can open the list.
import type { IdeAttachState } from "../contract.ts";

export type StatusLabel = {
	readonly connected: boolean;
	readonly lines: number;
};

export type StatusText = (key: string, params?: Record<string, unknown>) => string;

/** The highlighted icon alone indicates a single selected line. */
export function statusButtonText(status: StatusLabel): string {
	return status.connected && status.lines > 1 ? String(status.lines) : "";
}

/** What the selection awaits: sent to a model request, or still pending for the next one. */
export function statusAttachLabel(attach: IdeAttachState, text: StatusText): string | undefined {
	if (attach === "sent") return text("statusSent");
	if (attach === "pending") return text("statusPending");
	return undefined;
}

/** Hover text: connection state, or the file and line range. Never the selection body. */
export function statusDetail(
	status: StatusLabel & { readonly path?: string; readonly startLine?: number; readonly endLine?: number },
	text: StatusText,
): string {
	if (!status.connected) return text("statusDisconnected");
	if (status.path === undefined || status.startLine === undefined || status.endLine === undefined) {
		return text("statusConnected");
	}
	// An open file without a selected range names the file alone, never a line it did not select.
	if (status.lines <= 0) return status.path;
	const range =
		status.startLine === status.endLine ? `L${status.startLine}` : `L${status.startLine}-L${status.endLine}`;
	return `${status.path}#${range}`;
}
