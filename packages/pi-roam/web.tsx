// The composer's IDE status. It lists authorized IDEs and never sends a chat message.
// A session uses the conversation control. A project start screen uses the project control.
// Both controls observe the same authorized directory channel.

import { defineFacet, Translations, uuidv7 } from "@earendil-works/pi-roam/v1";
import { useAction, useHeld, useMessages } from "@earendil-works/pi-roam/v1/web";
import { type ComposerButtonProps, composerPart } from "@earendil-works/pi-roam/v1/web/transcript";
import { useState } from "react";
import { IdeControl, type IdeAttachState, ProjectIdeControl } from "./contract.ts";
import { messages } from "./messages.ts";
import { piXIdePlugin } from "./plugin.ts";
import { type IdeScope, IdeStatusControl } from "./web/status.tsx";

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	composerPart(self, { slot: "footer", part: piXIdePlugin.id("status"), component: IdeStatusPart });
});

/** One status button beside the context stats. Selection text stays on the server. */
function IdeStatusPart({ where }: ComposerButtonProps) {
	// One id per mounted composer, including two browser roots. `useId` repeats across roots.
	const [mount] = useState(uuidv7);
	const inSession = where.session !== undefined;
	const sessionHold = useHeld(
		IdeControl,
		inSession && where.conversation !== undefined
			? { session: where.session, conversation: where.conversation }
			: undefined,
		["status", "conversation", "selection", "attach"],
	);
	const projectHold = useHeld(ProjectIdeControl, inSession ? undefined : { workspace: where.workspace, mount }, [
		"status",
		"folder",
		"unavailable",
		"preview",
	]);
	const scope = inSession
		? sessionScope(where.session, where.conversation, sessionHold.kind)
		: projectScope(where.workspace, mount, projectHold);
	const sessionData = sessionHold.kind === "ready" ? sessionHold.held.data : undefined;
	const projectData = projectHold.kind === "ready" ? projectHold.held.data : undefined;
	const sameConversation = sessionData !== undefined && where.conversation === sessionData.conversation;
	const sessionSelection = sameConversation && sessionData.status === "connected" ? sessionData.selection : null;
	const preview = projectData?.preview ?? null;
	const projectPreview = !inSession && projectData?.status === "connected" ? preview : null;
	const shown = inSession ? sessionSelection : projectPreview;
	const lines = shown === null || shown === undefined || !shown.hasSelection ? 0 : shown.endLine - shown.startLine + 1;
	const attach: IdeAttachState = inSession
		? sameConversation && sessionData?.status === "connected"
			? sessionData.attach
			: "idle"
		: projectPreview !== null
			? "pending"
			: "idle";
	const { t } = useMessages(messages);
	const active = inSession
		? sessionHold.kind === "ready"
			? sessionHold.held
			: undefined
		: projectHold.kind === "ready"
			? projectHold.held
			: undefined;
	const action = useAction(active);
	return (
		<IdeStatusControl
			connected={
				(inSession ? sameConversation && sessionData?.status === "connected" : projectData?.status === "connected") ===
				true
			}
			attach={attach}
			lines={lines}
			path={shown === null || shown === undefined ? undefined : shown.path}
			startLine={shown === null || shown === undefined ? undefined : shown.startLine}
			endLine={shown === null || shown === undefined ? undefined : shown.endLine}
			scope={scope}
			text={(key, params) => fill(t(key as "errorList"), params)}
			load={async () => {
				if (scope.kind === "session") {
					if (sessionHold.kind !== "ready") return [];
					const result = await action.overlap((ctx) => sessionHold.held.plain.list({}, ctx));
					if (result.kind === "done") return result.value;
					throw new Error(result.kind === "failed" ? result.error : t("errorList"));
				}
				if (scope.kind === "project") {
					if (projectHold.kind !== "ready") return [];
					const result = await action.overlap((ctx) => projectHold.held.plain.list({}, ctx));
					if (result.kind === "done") return result.value;
					throw new Error(result.kind === "failed" ? result.error : t("errorList"));
				}
				return [];
			}}
			choose={async (ide, disconnect) => {
				if (scope.kind === "session") {
					if (sessionHold.kind !== "ready") throw new Error(t("errorChoice"));
					const held = sessionHold.held.plain;
					const result = await action.overlap((ctx) =>
						disconnect ? held.unbind({}, ctx) : held.connect({ ide }, ctx),
					);
					if (result.kind === "failed") throw new Error(result.error);
					if (result.kind !== "done") throw new Error(t("errorChoice"));
					return;
				}
				if (scope.kind !== "project" || projectHold.kind !== "ready") throw new Error(t("errorChoice"));
				const held = projectHold.held.plain;
				const result = await action.overlap((ctx) => (disconnect ? held.unbind({}, ctx) : held.connect({ ide }, ctx)));
				if (result.kind === "failed") throw new Error(result.error);
				if (result.kind !== "done") throw new Error(t("errorChoice"));
			}}
		/>
	);
}

function sessionScope(session: string, conversation: string | undefined, kind: string): IdeScope {
	const key = `session:${session}:${conversation ?? ""}`;
	if (kind !== "ready" || conversation === undefined) return { kind: "pending", key };
	return { kind: "session", key, conversation };
}

function projectScope(
	workspace: string,
	mount: string,
	hold: {
		kind: string;
		error?: string;
		why?: string;
		held?: { data: { folder: string | null; unavailable: string | null } };
	},
): IdeScope {
	const key = `project:${workspace}:${mount}`;
	if (hold.kind === "failed") return { kind: "unavailable", key, reason: hold.error ?? "" };
	if (hold.kind === "unavailable") return { kind: "unavailable", key, reason: hold.why ?? "" };
	if (hold.kind !== "ready" || hold.held === undefined) return { kind: "pending", key };
	const { folder, unavailable } = hold.held.data;
	if (unavailable !== null) return { kind: "unavailable", key, reason: unavailable };
	if (folder === null || folder === "") return { kind: "pending", key };
	return { kind: "project", key, folder };
}

function fill(template: string, params: Record<string, unknown> | undefined): string {
	if (params === undefined) return template;
	return template.replace(/\{(\w+)\}/g, (token, name: string) => {
		const value = params[name];
		if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return String(value);
		return token;
	});
}
