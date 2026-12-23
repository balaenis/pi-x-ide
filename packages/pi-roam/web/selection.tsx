// The selection chip under the composer. It shows the captured snapshot, not a later disk read.

import { Button } from "@earendil-works/elanor-react";
import { useMessages } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useRef, useState } from "react";
import { messages } from "../messages.ts";
import type { CapturedSelection } from "../server/binding.ts";

export type SelectionChipProps = {
	readonly selection: CapturedSelection | undefined;
	readonly autoAttach: boolean;
	readonly insert: (value: string) => void;
	readonly onDismiss: () => void;
	/** Shows the path and range only. It does not insert or attach. */
	readonly readOnly?: boolean;
};

/** Relative path, line range, and one attach of the captured text. Dismissal sticks for that snapshot. */
export function SelectionChip({ selection, autoAttach, insert, onDismiss, readOnly = false }: SelectionChipProps) {
	const attached = useRef<string | undefined>(undefined);
	const dismissed = useRef<string | undefined>(undefined);
	const [, redraw] = useState(0);
	const { t } = useMessages(messages);
	// An open file without a selected range has no text to attach and nothing to announce.
	const key = selection === undefined || !selection.hasSelection ? undefined : snapshotKey(selection);
	const hidden = key !== undefined && dismissed.current === key;

	useEffect(() => {
		if (readOnly || selection === undefined || key === undefined || hidden || !autoAttach) return;
		attach(selection, key, attached, insert);
	}, [autoAttach, hidden, insert, key, readOnly, selection]);

	if (selection === undefined || key === undefined || hidden) return null;
	const range =
		selection.startLine === selection.endLine
			? `L${selection.startLine}`
			: `L${selection.startLine}-L${selection.endLine}`;
	return (
		<span data-pi-x-ide-selection={`${selection.path}#${range}`}>
			<span>
				{selection.path}#{range}
			</span>
			{readOnly ? undefined : (
				<Button type="button" onClick={() => attach(selection, key, attached, insert)} data-pi-x-ide-attach>
					{t("control")}
				</Button>
			)}
			<Button
				type="button"
				onClick={() => {
					dismissed.current = key;
					redraw((value) => value + 1);
					onDismiss();
				}}
				data-pi-x-ide-dismiss
			>
				{t("dismiss")}
			</Button>
		</span>
	);
}

export function snapshotKey(selection: CapturedSelection): string {
	return `${selection.path}#${selection.startLine}-${selection.endLine}:${selection.text}`;
}

function attach(
	selection: CapturedSelection,
	key: string,
	attached: { current: string | undefined },
	insert: (value: string) => void,
): void {
	if (attached.current === key) return;
	attached.current = key;
	insert(selection.text);
}
