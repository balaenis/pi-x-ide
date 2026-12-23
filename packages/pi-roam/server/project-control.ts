// The IDE control of one project start composer. It never attaches text and never becomes a session.
// The mount id only separates drafts. The folder comes from the project's own defaults.

import {
	allow,
	BACKGROUND_CONTEXT,
	type Ctx,
	constant,
	deny,
	type FacetHost,
	forbidden,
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
import { listedProjectIde, RoamIdeClient } from "./ide-client.ts";
import { type ProjectPlace, readProjectPlace, requireProjectFolder } from "./place.ts";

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
			}),
			nul(),
		]),
	}),
	version: 1,
	persist: false,
	initial: () => ({
		status: "disconnected" as const,
		folder: null,
		unavailable: null,
		preview: null,
	}),
});

type Preview = { path: string; startLine: number; endLine: number };

type Draft = {
	status: "disconnected" | "connected" | "unbound";
	folder: string | null;
	unavailable: string | null;
	preview: Preview | null;
};

type Link = {
	client: RoamIdeClient | undefined;
	generation: number;
	folder: string | undefined;
};

type Write = (
	ctx: Ctx<PiRoamPrincipal> | typeof BACKGROUND_CONTEXT,
	update: (draft: Draft) => void,
) => Promise<unknown>;

/** Serves the project IDE control. One object per caller, project, and mounted composer. */
export function serveProjectControl(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(
		ProjectIdeControl,
		({ workspace, mount }, _principal, _admitted, self) => {
			if (mount.length === 0) throw forbidden("pi-x-ide: the project composer is not mounted");
			const stored = self.document(ProjectState);
			const link: Link = { client: undefined, generation: 0, folder: undefined };
			self.open(
				async () => link,
				async (value) => {
					value.generation += 1;
					value.client?.disconnect();
					value.client = undefined;
					value.folder = undefined;
				},
			);

			const write: Write = (ctx, update) => stored.change((draft) => update(draft as Draft), ctx);

			const clearLink = (ctx: Ctx<PiRoamPrincipal> | typeof BACKGROUND_CONTEXT) => {
				link.generation += 1;
				link.client?.disconnect();
				link.client = undefined;
				link.folder = undefined;
				return write(ctx, (draft) => {
					draft.status = "disconnected";
					draft.preview = null;
				});
			};

			self.onLive(async (ctx) => {
				try {
					await followProject(workspace, ctx, link, write, clearLink);
				} catch (error) {
					// A failed watch must not keep the socket. Cancellation ends the loop; anything else is retried.
					await clearLink(BACKGROUND_CONTEXT).catch(() => undefined);
					if (ctx.abortSignal?.aborted === true) return;
					throw error;
				}
			});

			const authorize = async (ctx: Ctx<PiRoamPrincipal>) => {
				try {
					const place = await requireProjectFolder(workspace, ctx);
					if (link.folder !== undefined && link.folder !== place.folder) await clearLink(ctx);
					return place;
				} catch (error) {
					await clearLink(ctx);
					throw error;
				}
			};

			return {
				status: self.derive([stored], ([doc]) => doc.status),
				folder: self.derive([stored], ([doc]) => doc.folder),
				unavailable: self.derive([stored], ([doc]) => doc.unavailable),
				preview: self.derive([stored], ([doc]) => doc.preview),
				list: async (_input, ctx) => {
					const bound = ctx as Ctx<PiRoamPrincipal>;
					const place = await authorize(bound);
					const probe = new RoamIdeClient({ cwd: place.folder, lockDir: process.env.PI_X_IDE_LOCK_DIR });
					const rows = await probe.matches();
					const current = link.folder === place.folder ? link.client?.connectedId : undefined;
					return rows.map((candidate) => {
						const row = listedProjectIde(candidate);
						return { ...row, connected: row.id === current };
					});
				},
				connect: async ({ ide }, ctx) => {
					const bound = ctx as Ctx<PiRoamPrincipal>;
					const place = await authorize(bound);
					const probe = new RoamIdeClient({ cwd: place.folder, lockDir: process.env.PI_X_IDE_LOCK_DIR });
					const available = (await probe.matches()).some((candidate) => listedProjectIde(candidate).id === ide);
					if (!available) throw forbidden("pi-x-ide: the IDE is not available for this project");
					await clearLink(bound);
					const mine = link.generation;
					const client = new RoamIdeClient({ cwd: place.folder, lockDir: process.env.PI_X_IDE_LOCK_DIR });
					link.client = client;
					link.folder = place.folder;
					client.onSelection(() => {
						void write(BACKGROUND_CONTEXT, (draft) => {
							if (link.generation !== mine) return;
							publish(client, draft);
						}).catch(() => undefined);
					});
					try {
						await client.connect(ide);
					} catch (error) {
						if (link.generation === mine) await clearLink(bound);
						throw error;
					}
					if (link.generation !== mine) {
						client.disconnect();
						return null;
					}
					await write(bound, (draft) => {
						if (link.generation !== mine) return;
						publish(client, draft);
					});
					return null;
				},
				unbind: async (_input, ctx) => {
					await clearLink(ctx as Ctx<PiRoamPrincipal>);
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

async function followProject(
	workspace: WorkspaceId,
	ctx: Ctx<PiRoamPrincipal>,
	link: Link,
	write: Write,
	clearLink: (ctx: Ctx<PiRoamPrincipal>) => Promise<unknown>,
): Promise<void> {
	while (ctx.abortSignal?.aborted !== true) {
		const result = await readProjectPlace(workspace, ctx);
		if (ctx.abortSignal?.aborted) return;
		const folder = result.ok ? result.folder : null;
		if (!result.ok || (link.folder !== undefined && link.folder !== folder)) await clearLink(ctx);
		await write(ctx, (draft) => {
			draft.folder = folder;
			draft.unavailable = result.ok ? null : `pi-x-ide: ${result.message}`;
		});
		if (!result.ok && (result.reason === "not-project" || result.reason === "person")) return;
		await waitForNext(ctx, workspace, result);
	}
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

function publish(ide: RoamIdeClient, draft: Draft): void {
	if (ide.status !== "connected") {
		draft.status = "disconnected";
		draft.preview = null;
		return;
	}
	draft.status = "connected";
	const captured = ide.captured;
	draft.preview =
		captured === undefined ? null : { path: captured.path, startLine: captured.startLine, endLine: captured.endLine };
}
