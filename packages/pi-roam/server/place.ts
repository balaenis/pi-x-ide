// Whether this caller may see the local IDE for one conversation.
// The session's folder, machine, and membership come from the host. A page cannot supply them.

import {
	type Ctx,
	forbidden,
	type IdOf,
	idOf,
	type PiRoamPrincipal,
	type SessionId,
	ThingsList,
	until,
	Workspace,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { callerKey, OneThing, SessionAccess, Things } from "@earendil-works/pi-roam/v1/server";
import { machineAccess, machineAnswer } from "@earendil-works/pi-roam/v1/server/environments";
import { AgentKind, type SessionDefaults, SessionDefaultsKind } from "@earendil-works/pi-roam/v1/sessions";

export type ConversationPlace = {
	readonly folder: string;
	readonly machine: string;
	/** `Workspace.info.private`. This is not "only one person". */
	readonly privateWorkspace: boolean;
};

/** Reads the conversation's place, or throws a refusal. Releases every reference it takes. */
export async function requireConversationPlace(
	session: SessionId,
	conversation: string,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<ConversationPlace> {
	const principal = ctx.principal as PiRoamPrincipal;
	if (principal.kind !== "person") refuse("only a person binds the local IDE");
	const access = await ctx.get(SessionAccess, { session, callerKey: callerKey(principal) });
	try {
		const answer = await until(access.answer, (value) => value !== undefined, ctx);
		if (answer === null) refuse("the caller is not let in on this session");
		const workspace = await ctx.get(Workspace, { workspace: session });
		const agent = await ctx.get(AgentKind.contract, { workspace: session, thing: answer.agentThing });
		const things = await ctx.get(Things, {});
		const device = await ctx.get(OneThing, { kind: ThisDevice.name });
		try {
			const info = await until(workspace.info, (value) => value !== undefined, ctx);
			if (!info.present) refuse("the caller is not present in this session");
			const { rows } = await until(agent.conversations, (value) => value !== undefined, ctx);
			const own = await until(agent.location, (value) => value !== undefined, ctx);
			const main = await until(agent.main, (value) => value !== undefined, ctx);
			const row = rows.find((item) => item.conversation === conversation);
			if (row === undefined && conversation !== main) refuse("the conversation is not in this session");
			const place = row?.location === undefined ? own : (row.location ?? own);
			if (place === null) refuse("the conversation is not on this device");
			const machine = device.thing.value;
			if (place.machine !== machine) refuse("the conversation is not on this device");
			const caller = { kind: "person" as const, person: principal.person };
			const machineGrant = await machineAnswer(things, session, machine, caller, ctx);
			const access = machineAccess(caller, machineGrant);
			if (access !== "use") refuse("the caller may not use this device");
			return { folder: place.folder, machine: place.machine, privateWorkspace: info.private };
		} finally {
			agent.release();
			things.release();
			device.release();
			workspace.release();
		}
	} finally {
		access.release();
	}
}

/** Why a project start screen cannot see a local IDE. `folder` is the watched snapshot, not a page path. */
export type ProjectPlace =
	| { readonly ok: true; readonly folder: string; readonly machine: string; readonly thing: DefaultsThing }
	| {
			readonly ok: false;
			readonly reason: "person" | "absent" | "not-project" | "no-folder" | "remote" | "denied";
			readonly message: string;
			readonly thing?: DefaultsThing;
			readonly folder?: string;
	  };

type DefaultsThing = IdOf<typeof SessionDefaultsKind>;

/**
 * The project's own visible folder default for this caller.
 * Inherited defaults, a page path, the project name, and `process.cwd()` are not authority.
 * This does not discover IDEs.
 */
export async function readProjectPlace(workspace: WorkspaceId, ctx: Ctx<PiRoamPrincipal>): Promise<ProjectPlace> {
	const principal = ctx.principal as PiRoamPrincipal;
	if (principal.kind !== "person") return refused("person", "only a person binds the local IDE");
	const heldWorkspace = await ctx.get(Workspace, { workspace });
	try {
		const info = await until(heldWorkspace.info, (value) => value !== undefined, ctx);
		if (!info.present) return refused("absent", "the caller is not present in this project");
		if (info.kind !== Project.name) return refused("not-project", "this place is not a project");
		const list = await ctx.get(ThingsList, { workspace, kind: SessionDefaultsKind.name, from: "here" });
		const watched = await list.list.watch(ctx);
		try {
			const rows = watched.value.rows.filter(
				(row) => row.from === null && !row.hidden && row.letIn && row.blocked === null,
			);
			const fixed = rows.filter((row) => row.fixed);
			const row = fixed.length === 1 ? fixed[0] : rows.length === 1 ? rows[0] : undefined;
			if (row === undefined) return refused("no-folder", "this project has no folder default");
			const thing = idOf(SessionDefaultsKind, row);
			if (thing === undefined) return refused("no-folder", "this project has no folder default");
			const defaultsRef = await ctx.get(SessionDefaultsKind.contract, { workspace, thing });
			try {
				const source = defaultsRef.defaults;
				if (source === undefined) return { ...refused("no-folder", "this project has no folder default"), thing };
				const defaults = await until(source, (value) => value !== undefined, ctx);
				const located = folderOf(defaults);
				if (located === undefined) {
					return { ...refused("no-folder", "the project default is not a local folder"), thing };
				}
				const device = await ctx.get(OneThing, { kind: ThisDevice.name });
				try {
					const machine = device.thing.value;
					if (machine === "" || located.machine !== machine) {
						return {
							...refused("remote", "the project is not on this device"),
							thing,
							folder: located.folder,
						};
					}
					const things = await ctx.get(Things, {});
					try {
						const caller = { kind: "person" as const, person: principal.person };
						const grant = await machineAnswer(things, workspace, machine, caller, ctx);
						if (machineAccess(caller, grant) !== "use") {
							return {
								...refused("denied", "the caller may not use this device"),
								thing,
								folder: located.folder,
							};
						}
						return { ok: true, folder: located.folder, machine, thing };
					} finally {
						things.release();
					}
				} finally {
					device.release();
				}
			} finally {
				defaultsRef.release();
			}
		} finally {
			await watched.stop();
			list.release();
		}
	} finally {
		heldWorkspace.release();
	}
}

/** `readProjectPlace`, or a refusal. Still does not discover IDEs. */
export async function requireProjectFolder(
	workspace: WorkspaceId,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<{ readonly folder: string; readonly machine: string; readonly thing: string }> {
	const result = await readProjectPlace(workspace, ctx);
	if (!result.ok) refuse(result.message);
	return result;
}

function folderOf(defaults: SessionDefaults): { folder: string; machine: string } | undefined {
	const location = defaults.location;
	if (location === null || location.kind !== "folder") return undefined;
	return { folder: location.location.folder, machine: location.location.machine };
}

function refused(
	reason: "person" | "absent" | "not-project" | "no-folder" | "remote" | "denied",
	message: string,
): ProjectPlace {
	return { ok: false, reason, message };
}

function refuse(reason: string): never {
	throw forbidden(`pi-x-ide: ${reason}`);
}
