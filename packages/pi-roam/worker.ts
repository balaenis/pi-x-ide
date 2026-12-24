// The session worker's selection block. It reads the server binding only on the first request of each human input,
// keeps the block in the conversation's Durable document, and replays it on later requests.

import {
	type Context,
	contribute,
	defineFacet,
	type Host,
	type PersonId,
	type PiRoamPrincipal,
} from "@earendil-works/pi-roam/v1";
import { type SubmissionId, WorkerRuntime } from "@earendil-works/pi-roam/v1/worker";
import { HarnessPlugins, type OpenHarness, SessionHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { SelectionSnapshot } from "./contract.ts";
import { piXIdePlugin } from "./plugin.ts";
import { durableAttachments } from "./worker/attachments.ts";
import { type FrozenSelection, selectionContextExtension } from "./worker/context.ts";

export default defineFacet((host) => {
	contribute(host, piXIdePlugin.id("selection"), (part) => {
		const runtime = part.registry(WorkerRuntime);
		const harness = part.registry(SessionHarness);
		part.contribute(HarnessPlugins, [
			selectionContextExtension(
				{
					capture: (conversation, person, ctx) => readCapture(runtime.value.host, conversation, person, ctx),
					held: (conversation, person, generation, ctx) =>
						readHeld(runtime.value.host, conversation, person, generation, ctx),
				},
				{
					submission: (id, ctx) => readSubmission(harness.value, id, ctx),
				},
				durableAttachments(() => harness.value?.durable),
			),
		]);
	});
});

function readSubmission(open: OpenHarness | undefined, id: SubmissionId, ctx: Context) {
	if (open === undefined) return Promise.resolve(undefined);
	return open.durable.submission(id, ctx);
}

async function readCapture(
	host: Host<PiRoamPrincipal>,
	conversation: string,
	person: PersonId,
	ctx: Context,
): Promise<FrozenSelection> {
	try {
		const held = host.hold(SelectionSnapshot, {}, ctx);
		try {
			const answer = await held.capture({ conversation, person }, ctx);
			if (answer.kind === "selection") return { generation: answer.generation, block: answer.block };
			if (answer.kind === "empty") return { generation: answer.generation, block: null };
			return { generation: 0, block: null };
		} finally {
			held.release();
		}
	} catch {
		return { generation: 0, block: null };
	}
}

async function readHeld(
	host: Host<PiRoamPrincipal>,
	conversation: string,
	person: PersonId,
	generation: number,
	ctx: Context,
): Promise<boolean> {
	if (generation < 1) return false;
	try {
		const held = host.hold(SelectionSnapshot, {}, ctx);
		try {
			const answer = await held.held({ conversation, person, generation }, ctx);
			return answer.kind === "held";
		} finally {
			held.release();
		}
	} catch {
		return false;
	}
}
