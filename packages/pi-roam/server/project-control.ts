// A project composer observes the authorized directory channel, but exposes only preview metadata.
// The mount id only separates drafts. The folder comes from the project's own defaults.

import {
	allow,
	BACKGROUND_CONTEXT,
	bool,
	type Ctx,
	constant,
	deny,
	type FacetHost,
	int,
	nul,
	obj,
	type PiRoamPrincipal,
	str,
	union,
	until,
	Workspace,
	type WorkspaceId,
	withCancel,
} from "@earendil-works/pi-roam/v1";
import { Machines, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { OneThing } from "@earendil-works/pi-roam/v1/server";
import { SessionDefaultsKind } from "@earendil-works/pi-roam/v1/sessions";
import { IdeConnectionStatus, ProjectIdeControl } from "../contract.ts";
import { piXIdePlugin } from "../plugin.ts";
import type { DirectoryConnections } from "./directories.ts";
import { listedProjectIde, type RoamIdeClient } from "./ide-client.ts";
import { type ProjectPlace, readProjectPlace, requireProjectFolder } from "./place.ts";

/** Version 2 adds `hasSelection` to the preview. */
const ProjectState = piXIdePlugin.document("project-control-state", {
	schema: obj({
		status: IdeConnectionStatus,
		folder: union([str(), nul()]),
		unavailable: union([str(), nul()]),
		preview: union([
			obj({
				path: str(),
				startLine: int({ min: 1 }),
				endLine: int({ min: 1 }),
				hasSelection: bool(),
			}),
			nul(),
		]),
	}),
	version: 2,
	persist: false,
	initial: () => ({
		status: "disconnected" as const,
		folder: null,
		unavailable: null,
		preview: null,
	}),
});

type Preview = { path: string; startLine: number; endLine: number; hasSelection: boolean };

type Draft = {
	status: "disconnected" | "connected" | "unbound";
	folder: string | null;
	unavailable: string | null;
	preview: Preview | null;
};

type Write = (
	ctx: Ctx<PiRoamPrincipal> | typeof BACKGROUND_CONTEXT,
	update: (draft: Draft) => void,
) => Promise<unknown>;

/** Serves the project IDE control. One object per caller, project, and mounted composer. */
export function serveProjectControl(host: FacetHost<PiRoamPrincipal>, directories: DirectoryConnections): void {
	host.serve(
		ProjectIdeControl,
		({ workspace }, _principal, _admitted, self) => {
			const stored = self.document(ProjectState);
			const write: Write = (ctx, update) => stored.change((draft) => update(draft as Draft), ctx);
			const notify = () => {
				void write(BACKGROUND_CONTEXT, (draft) => publish(view.client, draft)).catch(() => undefined);
			};
			const view = directories.view(notify);
			self.open(
				async () => view,
				async (value) => value.release(),
			);
			self.onLive(async (ctx) => {
				while (!ctx.abortSignal?.aborted) {
					const place = await readProjectPlace(workspace, ctx);
					if (ctx.abortSignal?.aborted) return;
					if (place.ok) {
						view.follow(ctx.principal, place);
						void view.ensure();
					} else view.invalidate();
					await write(ctx, (draft) => {
						draft.folder = place.ok ? place.folder : null;
						draft.unavailable = place.ok ? null : `pi-x-ide: ${place.message}`;
						publish(view.client, draft);
					});
					if (!place.ok && (place.reason === "not-project" || place.reason === "person")) return;
					await waitForNext(ctx, workspace, place);
				}
			});
			const authorize = async (ctx: Ctx<PiRoamPrincipal>) => {
				try {
					const place = await requireProjectFolder(workspace, ctx);
					return view.follow(ctx.principal, place);
				} catch (error) {
					if (!ctx.abortSignal?.aborted) {
						view.invalidate();
						notify();
					}
					throw error;
				}
			};
			return {
				status: self.derive([stored], ([doc]) => doc.status),
				folder: self.derive([stored], ([doc]) => doc.folder),
				unavailable: self.derive([stored], ([doc]) => doc.unavailable),
				preview: self.derive([stored], ([doc]) => doc.preview),
				list: async (_input, ctx) => {
					const { client } = await authorize(ctx);
					return (await client.matches()).map((candidate) => {
						const row = listedProjectIde(candidate);
						return { ...row, connected: row.id === client.connectedId };
					});
				},
				connect: async ({ ide }, ctx) => {
					await (await authorize(ctx)).connect(ide);
					return null;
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
}

/** Waits until the place, its defaults, or this device's Use at the project changes. The current value does not wake it. */
async function waitForNext(ctx: Ctx<PiRoamPrincipal>, workspace: WorkspaceId, result: ProjectPlace): Promise<void> {
	const heldWorkspace = await ctx.get(Workspace, { workspace });
	let defaultsRef: { release(): void; readonly defaults?: Parameters<typeof until>[0] } | undefined;
	let deviceRef: { release(): void; readonly thing: { readonly value: unknown } } | undefined;
	let releaseMachines: () => void = () => undefined;
	const child = withCancel(ctx);
	try {
		const thing = result.thing;
		if (thing !== undefined) defaultsRef = await ctx.get(SessionDefaultsKind.contract, { workspace, thing });
		deviceRef = await ctx.get(OneThing, { kind: ThisDevice.name });
		const machine = String(deviceRef.thing.value);
		const heldMachines = await ctx.get(Machines, { workspace });
		releaseMachines = () => heldMachines.release();
		const defaultsSource = defaultsRef?.defaults;
		const machineSource = heldMachines.machines;
		if (machineSource === undefined) throw new Error("pi-x-ide: the machine list is not readable");
		const infoNow = await until(heldWorkspace.info, (value) => value !== undefined, child.context);
		const defaultsNow =
			defaultsSource === undefined
				? undefined
				: await until(defaultsSource, (value) => value !== undefined, child.context);
		const machinesNow = await until(machineSource, (value) => value !== undefined, child.context);
		const accessNow = deviceAccess(machinesNow, machine);
		// The sample can already include a revoke that happened while the watches were opening.
		// Return only when the loop still thinks the place is usable, so a denied place does not spin.
		if (result.ok && accessNow !== "use") {
			const again = await readProjectPlace(workspace, ctx);
			if (!again.ok || again.folder !== result.folder) return;
		}
		const waits = [
			until(heldWorkspace.info, (value) => value !== infoNow, child.context),
			until(
				machineSource,
				(value) => value !== undefined && deviceAccess(value, machine) !== accessNow,
				child.context,
			),
			...(defaultsSource === undefined
				? []
				: [until(defaultsSource, (value) => value !== defaultsNow, child.context)]),
		];
		await Promise.race(waits);
	} finally {
		child.cancel();
		defaultsRef?.release();
		releaseMachines();
		deviceRef?.release();
		heldWorkspace.release();
	}
}

function deviceAccess(value: unknown, machine: string): string | undefined {
	const rows = Array.isArray(value)
		? value
		: typeof value === "object" && value !== null && "rows" in value && Array.isArray(value.rows)
			? value.rows
			: undefined;
	if (rows === undefined) return undefined;
	for (const row of rows) {
		if (typeof row !== "object" || row === null || !("machine" in row) || !("access" in row)) continue;
		const candidate = row as { machine: unknown; access: unknown };
		if (candidate.machine === machine && typeof candidate.access === "string") return candidate.access;
	}
	return undefined;
}

function publish(ide: RoamIdeClient | undefined, draft: Draft): void {
	if (ide?.status !== "connected") {
		draft.status = "disconnected";
		draft.preview = null;
		return;
	}
	draft.status = "connected";
	const captured = ide.captured;
	draft.preview =
		captured === undefined
			? null
			: {
					path: captured.path,
					startLine: captured.startLine,
					endLine: captured.endLine,
					hasSelection: captured.hasSelection,
				};
}
