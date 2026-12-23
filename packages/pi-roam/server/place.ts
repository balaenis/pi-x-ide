// Whether this caller may see the local IDE for one conversation.
// The session's folder, machine, and membership come from the host. A page cannot supply them.

import {
	type Ctx,
	forbidden,
	type PiRoamPrincipal,
	type SessionId,
	until,
	Workspace,
} from "@earendil-works/pi-roam/v1";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { callerKey, OneThing, SessionAccess, Things } from "@earendil-works/pi-roam/v1/server";
import { machineAccess, machineAnswer } from "@earendil-works/pi-roam/v1/server/environments";
import { AgentKind } from "@earendil-works/pi-roam/v1/sessions";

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

function refuse(reason: string): never {
	throw forbidden(`pi-x-ide: ${reason}`);
}
