// Each conversation observes its authorized directory. One matching IDE connects on its own.
// An explicit disconnect stays down until the person chooses a row.
// The visible state is a non-persisted document; the worker's attachment document keeps sent blocks with the session.

import {
	allow,
	BACKGROUND_CONTEXT,
	bool,
	type Ctx,
	constant,
	contribute,
	defineFacet,
	deny,
	int,
	nul,
	obj,
	type PiRoamPrincipal,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { IdeAttachState, IdeConnectionStatus, IdeControl } from "./contract.ts";
import { piXIdePlugin } from "./plugin.ts";
import { DirectoryConnections } from "./server/directories.ts";
import { listedIde, type RoamIdeClient } from "./server/ide-client.ts";
import { requireConversationPlace } from "./server/place.ts";
import { serveProjectControl } from "./server/project-control.ts";
import { serveSnapshot } from "./server/snapshot.ts";

/** Version 3 adds `attach`, whether the conversation still has a selection to send. */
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
				hasSelection: bool(),
			}),
			nul(),
		]),
		attach: IdeAttachState,
	}),
	version: 3,
	persist: false,
	initial: () => ({
		status: "disconnected" as const,
		enabled: false,
		autoAttach: false,
		conversation: null,
		selection: null,
		attach: "idle" as const,
	}),
});

type Draft = {
	status: "disconnected" | "connected" | "unbound";
	enabled: boolean;
	autoAttach: boolean;
	conversation: string | null;
	selection: {
		path: string;
		text: string;
		startLine: number;
		endLine: number;
		hasSelection: boolean;
	} | null;
	attach: "idle" | "pending" | "sent";
};

export default defineFacet((host) => {
	const directories = new DirectoryConnections();
	contribute(host, piXIdePlugin.id("directories"), (self) => {
		self.open(
			() => Promise.resolve(directories),
			(pool) => pool.close(),
		);
	});
	serveProjectControl(host, directories);
	serveSnapshot(host, directories);
	host.serve(
		IdeControl,
		({ session, conversation }, _principal, _admitted, self) => {
			const stored = self.document(ControlState);
			const update = (draft: Draft) => {
				draft.conversation = view.client ? conversation : null;
				publish(view.client, draft, session, conversation);
			};
			const notify = () => {
				void stored.change(update, BACKGROUND_CONTEXT).catch(() => undefined);
			};
			const view = directories.view(notify);
			self.open(
				() => Promise.resolve(view),
				(value) => value.release(),
			);
			const authorize = async (ctx: Ctx<PiRoamPrincipal>) => {
				try {
					return view.follow(ctx.principal, await requireConversationPlace(session, conversation, ctx));
				} catch (error) {
					if (!ctx.abortSignal?.aborted) {
						view.invalidate();
						await stored.change(update, ctx);
					}
					throw error;
				}
			};
			self.onLive(async (ctx) => {
				try {
					while (!ctx.abortSignal?.aborted) {
						await requireConversationPlace(session, conversation, ctx, (place) => {
							view.follow(ctx.principal, place);
							void view.ensure();
							notify();
						});
					}
				} catch {
					if (ctx.abortSignal?.aborted) return;
					view.invalidate();
					notify();
				}
			});
			return {
				status: self.derive([stored], ([doc]) => doc.status),
				enabled: self.derive([stored], ([doc]) => doc.enabled),
				autoAttach: self.derive([stored], ([doc]) => doc.autoAttach),
				conversation: self.derive([stored], ([doc]) => doc.conversation),
				selection: self.derive([stored], ([doc]) => doc.selection),
				attach: self.derive([stored], ([doc]) => doc.attach),
				bind: async (_input, ctx) => {
					await (await authorize(ctx)).connect();
					return null;
				},
				connect: async ({ ide }, ctx) => {
					await (await authorize(ctx)).connect(ide);
					return null;
				},
				list: async (_input, ctx) => {
					const { client } = await authorize(ctx);
					return (await client.matches()).map((candidate) => {
						const row = listedIde(candidate);
						return { ...row, connected: row.id === client.connectedId };
					});
				},
				unbind: async (_input, ctx) => {
					(await authorize(ctx)).refuse();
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

function publish(ide: RoamIdeClient | undefined, draft: Draft, session: string, conversation: string): void {
	if (ide?.status === "choose") {
		draft.status = "unbound";
		draft.enabled = false;
		draft.selection = null;
		draft.attach = "idle";
		return;
	}
	if (ide?.status !== "connected") {
		draft.status = "disconnected";
		draft.enabled = false;
		draft.selection = null;
		draft.attach = "idle";
		return;
	}
	draft.status = "connected";
	draft.selection = ide.captured ?? null;
	draft.enabled = ide.captured !== undefined;
	draft.attach = ide.attachState(session, conversation);
}
