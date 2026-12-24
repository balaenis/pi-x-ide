import {
	allow,
	type Ctx,
	constant,
	deny,
	type FacetHost,
	type PersonId,
	type PiRoamPrincipal,
	type SessionId,
} from "@earendil-works/pi-roam/v1";
import { SelectionSnapshot } from "../contract.ts";
import type { DirectoryConnections } from "./directories.ts";
import { requirePersonPlace } from "./place.ts";

/** Serves the worker-only snapshot. The session is the worker's, never an argument. */
export function serveSnapshot(host: FacetHost<PiRoamPrincipal>, directories: DirectoryConnections): void {
	host.serve(
		SelectionSnapshot,
		() => ({
			capture: async ({ conversation, person }, ctx) => {
				const session = workerSession(ctx);
				if (session === undefined) return { kind: "absent" as const };
				const live = await readable(directories, session, conversation, person, ctx);
				if (live === undefined) return { kind: "absent" as const };
				const block = live.client.block;
				if (block === undefined || !live.client.takeSelection(session, conversation)) {
					return { kind: "empty" as const, generation: live.generation };
				}
				return { kind: "selection" as const, generation: live.generation, block };
			},
			held: async ({ conversation, person, generation }, ctx) => {
				const session = workerSession(ctx);
				if (session === undefined) return { kind: "revoked" as const };
				const live = await readable(directories, session, conversation, person, ctx);
				if (live === undefined || live.generation !== generation) return { kind: "revoked" as const };
				return { kind: "held" as const };
			},
		}),
		{
			admit: (_params, principal) =>
				constant(
					principal.kind === "worker"
						? allow({ session: principal.session })
						: deny("pi-x-ide: a session's worker only"),
				),
		},
	);
}

function workerSession(ctx: Ctx<PiRoamPrincipal>): SessionId | undefined {
	const principal = ctx.principal as PiRoamPrincipal;
	return principal.kind === "worker" ? principal.session : undefined;
}

async function readable(
	directories: DirectoryConnections,
	session: SessionId,
	conversation: string,
	person: PersonId,
	ctx: Ctx<PiRoamPrincipal>,
) {
	try {
		const place = await requirePersonPlace(session, conversation, person, ctx);
		const channel = directories.find(person, place);
		return channel?.client.status === "connected" ? channel : undefined;
	} catch {
		return undefined;
	}
}
