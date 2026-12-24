// IDE status beside the native composer figures.
import { Button, Separator, Tooltip } from "@earendil-works/elanor-react";
import { Popover, usePopup } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useRef, useState } from "react";
import type { IdeAttachState } from "../contract.ts";
import type { PickerIde } from "./picker-options.ts";
import { pickerRows } from "./picker-options.ts";
import styles from "./status.module.css";
import { type StatusText, statusAttachLabel, statusButtonText, statusDetail } from "./status-label.ts";

const HINT_DELAY_MS = 300;

/** Which composer this button is acting for. The key changes when the scope changes. */
export type IdeScope =
	| { readonly kind: "session"; readonly key: string; readonly conversation: string }
	| { readonly kind: "pending"; readonly key: string }
	| { readonly kind: "project"; readonly key: string; readonly folder: string }
	| { readonly kind: "unavailable"; readonly key: string; readonly reason: string };

export type IdeStatusProps = {
	readonly connected: boolean;
	readonly attach: IdeAttachState;
	readonly lines: number;
	readonly path?: string;
	readonly startLine?: number;
	readonly endLine?: number;
	readonly scope: IdeScope;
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
	const scopeKeyRef = useRef(props.scope.key);
	loadRef.current = props.load;
	textRef.current = props.text;
	scopeKeyRef.current = props.scope.key;
	const label = statusButtonText(props);
	const attachLabel = statusAttachLabel(props.attach, props.text);
	const detail = statusDetail(props, props.text);
	const described = attachLabel === undefined ? detail : `${attachLabel} — ${detail}`;
	const hint =
		props.scope.kind === "project" ? props.text("projectDefault", { folder: props.scope.folder }) : undefined;
	const hover = hint === undefined ? described : `${hint} — ${described}`;
	const listed = props.scope.kind === "session" || props.scope.kind === "project";
	const scopeKey = props.scope.key;

	const selected = props.connected && props.lines > 0;
	const selectionLabel =
		props.lines === 1 ? props.text("statusSelected") : props.text("statusLines", { count: props.lines });
	const description = selected ? `${selectionLabel} — ${hover}` : hover;

	useEffect(() => {
		const generation = scopeKey;
		setRows(undefined);
		setError(undefined);
		setPending(undefined);
		return () => {
			if (scopeKeyRef.current !== generation) setRows(undefined);
		};
	}, [scopeKey]);

	useEffect(() => {
		if (!open || !listed || retry < 0) return undefined;
		const generation = scopeKey;
		const controller = new AbortController();
		setRows(undefined);
		setError(undefined);
		setPending(undefined);
		void loadRef.current().then(
			(value) => {
				if (!controller.signal.aborted && scopeKeyRef.current === generation) setRows(value);
			},
			(cause: unknown) => {
				if (!controller.signal.aborted && scopeKeyRef.current === generation) {
					setError(cause instanceof Error ? cause.message : textRef.current("errorList"));
				}
			},
		);
		return () => controller.abort();
	}, [open, listed, scopeKey, retry]);

	const options = rows === undefined ? [] : pickerRows(rows, props.text("workspaceUnknown"));
	const choose = (ide: string, disconnect: boolean) => {
		if (pending !== undefined) return;
		const generation = scopeKey;
		setPending(ide);
		setError(undefined);
		void props.choose(ide, disconnect).then(
			() => {
				if (scopeKeyRef.current !== generation) return;
				setPending(undefined);
				popup.onOpenChange(false);
				triggerRef.current?.focus();
			},
			(cause: unknown) => {
				if (scopeKeyRef.current !== generation) return;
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
							data-attach={props.attach}
							aria-label={`${description} — ${props.text("pickerTitle")}`}
						/>
					}
				>
					<span className={styles.icon} aria-hidden="true">
						{props.attach === "sent" ? "⧉ ✓" : "⧉"}
					</span>
					{label && <span>{label}</span>}
				</Tooltip.Trigger>
				<Tooltip.Portal>
					<Tooltip.Positioner side="top">
						<Tooltip.Popup>{hover}</Tooltip.Popup>
					</Tooltip.Positioner>
				</Tooltip.Portal>
			</Tooltip.Root>
			<Popover.Portal>
				<Popover.Positioner align="end" side="top" sideOffset={4}>
					<Popover.Popup className={styles.popup}>
						<Popover.Title className={styles.title}>{props.text("pickerTitle")}</Popover.Title>
						<Separator />
						{props.scope.kind === "unavailable" ? <p>{props.scope.reason}</p> : null}
						{props.scope.kind === "pending" ? <p aria-live="polite">{props.text("pickerLoading")}</p> : null}
						{listed && rows === undefined && error === undefined ? (
							<p aria-live="polite">{props.text("pickerLoading")}</p>
						) : null}
						{error !== undefined ? <p role="alert">{error}</p> : null}
						{listed && error !== undefined && rows === undefined ? (
							<Button
								density="compact"
								hierarchy="tertiary"
								semantic="neutral"
								onClick={() => setRetry((value) => value + 1)}
							>
								{props.text("pickerRetry")}
							</Button>
						) : null}
						{listed && rows !== undefined && rows.length === 0 ? <p>{props.text("pickerEmpty")}</p> : null}
						{listed
							? options.map((option) => (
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
								))
							: null}
					</Popover.Popup>
				</Popover.Positioner>
			</Popover.Portal>
		</Popover.Root>
	);
}
