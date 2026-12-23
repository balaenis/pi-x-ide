// Compact rows for IDEs the server already authorized. The page does not add or filter by a path.

const WORKSPACE_TAIL_SEGMENTS = 2;

export type PickerIde = {
	readonly id: string;
	readonly name: string;
	readonly workspaces: readonly string[];
	readonly pid: number | null;
	readonly connected: boolean;
};

export type PickerRow = {
	readonly id: string;
	readonly label: string;
	readonly detail: string;
	readonly title: string;
	readonly active: boolean;
	readonly disconnect: boolean;
};

/** One row per listed IDE. The same name and compact path also show a pid or a short id. */
export function pickerRows(ides: readonly PickerIde[], unknownWorkspace: string): PickerRow[] {
	const compact = new Map(ides.map((ide) => [ide.id, workspaceLabel(ide.workspaces, unknownWorkspace)]));
	return ides.map((ide) => {
		const workspace = compact.get(ide.id) ?? unknownWorkspace;
		const ambiguous = ides.some(
			(other) => other.id !== ide.id && other.name === ide.name && compact.get(other.id) === workspace,
		);
		const mark = ide.pid === null ? `#${ide.id.slice(-4)}` : `pid ${ide.pid}`;

		const full = ide.workspaces.join(", ") || unknownWorkspace;
		return {
			id: ide.id,
			label: ide.name,
			detail: [workspace, ...(ambiguous ? [mark] : [])].join(" · "),
			title: ambiguous ? `${full} · ${mark}` : full,
			active: ide.connected,
			disconnect: ide.connected,
		};
	});
}

function workspaceLabel(workspaces: readonly string[], unknownWorkspace: string): string {
	if (workspaces.length === 0) return unknownWorkspace;
	return workspaces.map(compactWorkspace).join(", ");
}

function compactWorkspace(workspace: string): string {
	const parts = workspace.split(/[\\/]+/).filter(Boolean);
	if (parts.length <= WORKSPACE_TAIL_SEGMENTS) return workspace;
	const separator = workspace.includes("\\") ? "\\" : "/";
	return ["…", ...parts.slice(-WORKSPACE_TAIL_SEGMENTS)].join(separator);
}
