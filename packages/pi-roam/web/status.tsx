// IDE status beside the native composer figures.
import { Button, Separator, Tooltip } from "@earendil-works/elanor-react";
import { Popover, usePopup } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useRef, useState } from "react";
import type { PickerIde } from "./picker-options.ts";
import { pickerRows } from "./picker-options.ts";
import styles from "./status.module.css";
import { type StatusText, statusButtonText, statusDetail } from "./status-label.ts";

const HINT_DELAY_MS = 300;

export type IdeStatusProps = {
	readonly connected: boolean;
	readonly lines: number;
	readonly path?: string;
	readonly startLine?: number;
	readonly endLine?: number;
	readonly conversation: string | undefined;
	readonly text: StatusText;
	readonly load: () => Promise<readonly PickerIde[]>;
	readonly choose: (ide: string, disconnect: boolean) => Promise<void>;
};

/** The status button and its list. A successful choice closes the list and restores focus. */
export function IdeStatusControl(props: IdeStatusProps) {
	const popup = usePopup();
	const open = popup.open;
	const triggerRef = useRef<HTMLButtonElement>(null);
	const [rows, setRows] = useState<readonly PickerIde[] | undefined>(undefined);
	const [error, setError] = useState<string | undefined>(undefined);
	const [pending, setPending] = useState<string | undefined>(undefined);
	const [retry, setRetry] = useState(0);
	const loadRef = useRef(props.load);
	const textRef = useRef(props.text);
	loadRef.current = props.load;
	textRef.current = props.text;
	const label = statusButtonText(props);
	const detail = statusDetail(props, props.text);

	const selected = props.connected && props.lines > 0;
	const selectionLabel =
		props.lines === 1 ? props.text("statusSelected") : props.text("statusLines", { count: props.lines });
	const description = selected ? `${selectionLabel} — ${detail}` : detail;

	useEffect(() => {
		if (!open || props.conversation === undefined || retry < 0) return undefined;
		const controller = new AbortController();
		setRows(undefined);
		setError(undefined);
		setPending(undefined);
		void loadRef.current().then(
			(value) => {
				if (!controller.signal.aborted) setRows(value);
			},
			(cause: unknown) => {
				if (!controller.signal.aborted) {
					setError(cause instanceof Error ? cause.message : textRef.current("errorList"));
				}
			},
		);
		return () => controller.abort();
	}, [open, props.conversation, retry]);

	const options = rows === undefined ? [] : pickerRows(rows, props.text("workspaceUnknown"));
	const choose = (ide: string, disconnect: boolean) => {
		if (pending !== undefined) return;
		setPending(ide);
		setError(undefined);
		void props.choose(ide, disconnect).then(
			() => {
				setPending(undefined);
				popup.onOpenChange(false);
				triggerRef.current?.focus();
			},
			(cause: unknown) => {
				setPending(undefined);
				setError(cause instanceof Error ? cause.message : props.text("errorChoice"));
			},
		);
	};

	return (
		<Popover.Root popup={popup}>
			<Tooltip.Root disabled={open}>
				<Tooltip.Trigger
					delay={HINT_DELAY_MS}
					render={
						<Popover.Trigger
							ref={triggerRef}
							className={styles.trigger}
							data-connected={props.connected}
							data-selected={selected}
							aria-label={`${description} — ${props.text("pickerTitle")}`}
						/>
					}
				>
					<span className={styles.icon} aria-hidden="true">
						⧉
					</span>
					{label && <span>{label}</span>}
				</Tooltip.Trigger>
				<Tooltip.Portal>
					<Tooltip.Positioner side="top">
						<Tooltip.Popup>{detail}</Tooltip.Popup>
					</Tooltip.Positioner>
				</Tooltip.Portal>
			</Tooltip.Root>
			<Popover.Portal>
				<Popover.Positioner align="end" side="top" sideOffset={4}>
					<Popover.Popup className={styles.popup}>
						<Popover.Title className={styles.title}>{props.text("pickerTitle")}</Popover.Title>
						<Separator />
						{props.conversation === undefined ? <p>{props.text("pickerSession")}</p> : null}
						{props.conversation !== undefined && rows === undefined && error === undefined ? (
							<p aria-live="polite">{props.text("pickerLoading")}</p>
						) : null}
						{error !== undefined ? <p role="alert">{error}</p> : null}
						{error !== undefined && rows === undefined ? (
							<Button
								density="compact"
								hierarchy="tertiary"
								semantic="neutral"
								onClick={() => setRetry((value) => value + 1)}
							>
								{props.text("pickerRetry")}
							</Button>
						) : null}
						{rows !== undefined && rows.length === 0 ? <p>{props.text("pickerEmpty")}</p> : null}
						{options.map((option) => (
							<Button
								key={option.id}
								type="button"
								hierarchy="tertiary"
								semantic="neutral"
								className={styles.row}
								aria-pressed={option.active}
								aria-description={option.title}
								disabled={pending !== undefined}
								onClick={() => choose(option.id, option.disconnect)}
							>
								<span className={styles.line}>
									<span className={styles.copy}>
										<span>{option.label}</span>
										<span className={styles.detail}>{option.detail}</span>
									</span>
									{option.active && <span className={styles.connected}>{props.text("pickerConnected")}</span>}
								</span>
							</Button>
						))}
					</Popover.Popup>
				</Popover.Positioner>
			</Popover.Portal>
		</Popover.Root>
	);
}
