// The composer's IDE status. It lists authorized IDEs and never sends a chat message.

import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { useAction, useHeld, useMessages } from "@earendil-works/pi-roam/v1/web";
import { type ComposerButtonProps, composerPart } from "@earendil-works/pi-roam/v1/web/transcript";
import { IdeControl } from "./contract.ts";
import { messages } from "./messages.ts";
import { piXIdePlugin } from "./plugin.ts";
import { IdeStatusControl } from "./web/status.tsx";

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	composerPart(self, { slot: "footer", part: piXIdePlugin.id("status"), component: IdeStatusPart });
});

/** One status button beside the context stats. Selection text stays on the server. */
function IdeStatusPart({ where }: ComposerButtonProps) {
	const hold = useHeld(IdeControl, where.session === undefined ? undefined : { session: where.session }, [
		"status",
		"conversation",
		"selection",
	]);
	const ready = hold.kind === "ready" ? hold.held.data : undefined;
	const sameConversation = ready !== undefined && where.conversation === ready.conversation;
	const selection = sameConversation && ready.status === "connected" ? ready.selection : null;
	const lines = selection === null ? 0 : selection.endLine - selection.startLine + 1;
	const { t } = useMessages(messages);
	const action = useAction(hold.kind === "ready" ? hold.held : undefined);
	const conversation = where.conversation;
	return (
		<IdeStatusControl
			connected={sameConversation && ready?.status === "connected"}
			lines={lines}
			path={selection === null ? undefined : selection.path}
			startLine={selection === null ? undefined : selection.startLine}
			endLine={selection === null ? undefined : selection.endLine}
			conversation={conversation}
			text={(key, params) => fill(t(key as "errorList"), params)}
			load={async () => {
				if (hold.kind !== "ready" || conversation === undefined) return [];
				const result = await action.overlap((ctx) => hold.held.plain.list({ conversation }, ctx));
				if (result.kind === "done") return result.value;
				throw new Error(result.kind === "failed" ? result.error : t("errorList"));
			}}
			choose={async (ide, disconnect) => {
				if (hold.kind !== "ready" || conversation === undefined) throw new Error(t("errorChoice"));
				const held = hold.held.plain;
				const result = await action.overlap((ctx) =>
					disconnect ? held.unbind({}, ctx) : held.connect({ conversation, ide }, ctx),
				);
				if (result.kind === "failed") throw new Error(result.error);
				if (result.kind !== "done") throw new Error(t("errorChoice"));
			}}
		/>
	);
}

function fill(template: string, params: Record<string, unknown> | undefined): string {
	if (params === undefined) return template;
	return template.replace(/\{(\w+)\}/g, (token, name: string) => {
		const value = params[name];
		return value === undefined ? token : String(value);
	});
}
