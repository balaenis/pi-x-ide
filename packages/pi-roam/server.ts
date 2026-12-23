// The IDE control of one session. It connects only after an explicit bind the server can authorize.
// The visible state is a non-persisted document, so a selection is not written to disk.

import {
	allow,
	BACKGROUND_CONTEXT,
	bool,
	type Ctx,
	constant,
	defineFacet,
	deny,
	forbidden,
	int,
	nul,
	obj,
	type PiRoamPrincipal,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { IdeConnectionStatus, IdeControl } from "./contract.ts";
import { piXIdePlugin } from "./plugin.ts";
import { listedIde, RoamIdeClient } from "./server/ide-client.ts";
import { requireConversationPlace } from "./server/place.ts";
import { serveProjectControl } from "./server/project-control.ts";

const ControlState = piXIdePlugin.document("control-state", {
	schema: obj({
		status: IdeConnectionStatus,
		enabled: bool(),
		autoAttach: bool(),
		conversation: union([str(), nul()]),
		selection: union([
			obj({
				path: str(),
				text: str(),
				startLine: int(),
				endLine: int(),
			}),
			nul(),
		]),
	}),
	version: 1,
	persist: false,
	initial: () => ({
		status: "disconnected" as const,
		enabled: false,
		autoAttach: false,
		conversation: null,
		selection: null,
	}),
});

type Draft = {
	status: "disconnected" | "connected" | "unbound";
	enabled: boolean;
	autoAttach: boolean;
	conversation: string | null;
	selection: { path: string; text: string; startLine: number; endLine: number } | null;
};

export default defineFacet((host) => {
	serveProjectControl(host);
	host.serve(
		IdeControl,
		({ session }, _principal, _admitted, self) => {
			const stored = self.document(ControlState);
			let client: RoamIdeClient | undefined;
			let generation = 0;
			let boundConversation: string | null = null;

			const write = (ctx: Ctx<PiRoamPrincipal> | typeof BACKGROUND_CONTEXT, update: (draft: Draft) => void) =>
				stored.change((draft) => update(draft as Draft), ctx);

			const openIde = async (
				asked: string,
				folder: string,
				targetId: string | undefined,
				bound: Ctx<PiRoamPrincipal>,
				mine: number,
			) => {
				boundConversation = asked;
				await write(bound, (draft) => {
					draft.conversation = asked;
				});
				const ide = new RoamIdeClient({ cwd: folder, lockDir: process.env.PI_X_IDE_LOCK_DIR });
				client = ide;
				ide.onSelection(() => {
					if (generation !== mine) return;
					void write(BACKGROUND_CONTEXT, (draft) => publish(ide, draft)).catch(() => undefined);
				});
				await ide.connect(targetId);
				if (generation !== mine) return;
				await write(bound, (draft) => publish(ide, draft));
			};

			const clear = (ctx: Ctx<PiRoamPrincipal> | typeof BACKGROUND_CONTEXT) => {
				generation += 1;
				client?.disconnect();
				client = undefined;
				boundConversation = null;
				return write(ctx, (draft) => {
					draft.status = "disconnected";
					draft.enabled = false;
					draft.autoAttach = false;
					draft.conversation = null;
					draft.selection = null;
				});
			};

			return {
				status: self.derive([stored], ([doc]) => doc.status),
				enabled: self.derive([stored], ([doc]) => doc.enabled),
				autoAttach: self.derive([stored], ([doc]) => doc.autoAttach),
				conversation: self.derive([stored], ([doc]) => doc.conversation),
				selection: self.derive([stored], ([doc]) => doc.selection),
				bind: async ({ conversation: asked }, ctx) => {
					const bound = ctx as Ctx<PiRoamPrincipal>;
					await clear(bound);
					const mine = generation;
					const place = await requireConversationPlace(session, asked, bound);
					if (generation !== mine) return null;
					await openIde(asked, place.folder, undefined, bound, mine);
					return null;
				},
				connect: async ({ conversation: asked, ide }, ctx) => {
					const bound = ctx as Ctx<PiRoamPrincipal>;
					const place = await requireConversationPlace(session, asked, bound);
					const probe = new RoamIdeClient({ cwd: place.folder, lockDir: process.env.PI_X_IDE_LOCK_DIR });
					const available = (await probe.matches()).some((candidate) => listedIde(candidate).id === ide);
					if (!available) {
						throw forbidden("pi-x-ide: the IDE is not available for this conversation");
					}
					await clear(bound);
					const mine = generation;
					await openIde(asked, place.folder, ide, bound, mine);
					return null;
				},
				list: async ({ conversation: asked }, ctx) => {
					const bound = ctx as Ctx<PiRoamPrincipal>;
					const place = await requireConversationPlace(session, asked, bound);
					const probe = new RoamIdeClient({ cwd: place.folder, lockDir: process.env.PI_X_IDE_LOCK_DIR });
					const rows = await probe.matches();
					const current = boundConversation === asked ? client?.connectedId : undefined;
					return rows.map((candidate) => {
						const row = listedIde(candidate);
						return { ...row, connected: row.id === current };
					});
				},
				unbind: async (_input, ctx) => {
					await clear(ctx as Ctx<PiRoamPrincipal>);
					return null;
				},
			};
		},
		{
			admit: (_params, principal: PiRoamPrincipal) =>
				constant(
					principal.kind === "person" || principal.kind === "server"
						? allow({})
						: deny("pi-x-ide: only a person holds the IDE control"),
				),
		},
	);
});

function publish(ide: RoamIdeClient, draft: Draft): void {
	if (ide.status === "choose") {
		draft.status = "unbound";
		draft.enabled = false;
		draft.selection = null;
		return;
	}
	if (ide.status !== "connected") {
		draft.status = "disconnected";
		draft.enabled = false;
		draft.selection = null;
		return;
	}
	draft.status = "connected";
	draft.selection = ide.captured ?? null;
	draft.enabled = ide.captured !== undefined;
}
