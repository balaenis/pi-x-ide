// The compact IDE status. The icon stays visible so the person can open the list.
import type { IdeAttachState } from "../contract.ts";

export type StatusLabel = {
	readonly connected: boolean;
	readonly lines: number;
	readonly path?: string;
	readonly attach?: IdeAttachState;
};

export type StatusText = (key: string, params?: Record<string, unknown>) => string;

/**
 * The suffix beside the icon. An unsent file or selection uses `\u21e1`; a sent one uses a check after the
 * line count. A connected IDE with no file has neither.
 */
export function statusButtonText(status: StatusLabel): string {
	if (!status.connected) return "";
	if (status.attach === "sent") return status.lines > 1 ? `${status.lines}\u2713` : "\u2713";
	const hasContext = status.path !== undefined || status.lines > 0;
	if (!hasContext) return "";
	return status.lines > 1 ? `${status.lines}\u21e1` : "\u21e1";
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
