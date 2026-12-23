// The plugin loads into a private session and shows the IDE control there.

import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, sessionOf, until } from "@earendil-works/pi-roam/v1";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { owner, type TestServer, testServer, within } from "@earendil-works/pi-roam/v1/testing";
import { IdeControl } from "../contract.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

let server: TestServer;

beforeEach(async () => {
	server = await testServer({ plugins: [ROOT] }, context);
});

afterEach(() => server?.close(context));

void it("shows a disabled, disconnected IDE control in a private session", async () => {
	const maker = await owner(server, context);
	const session = await server.host.root(
		async (ctx) => {
			const things = await ctx.get(Things, {});
			const pi = await things.pi({}, ctx);
			const made = await makeWorkspace(
				things,
				SessionWorkspace,
				{
					workspace: pi,
					name: "Private",
					input: { shared: false },
					by: { kind: "person", person: maker.person },
				},
				ctx,
			);
			return sessionOf(made.workspace);
		},
		context,
		{ principal: maker },
	);

	const control = await server.host.root(
		async (ctx) => {
			const held = await ctx.get(IdeControl, { session, conversation: "missing" });
			return {
				status: await until(held.status, (status) => status === "disconnected", within("IDE control", ctx)),
				enabled: await until(held.enabled, (enabled) => enabled === false, within("IDE control enabled", ctx)),
			};
		},
		context,
		{ principal: maker },
	);

	assert.equal(control.status, "disconnected");
	assert.equal(control.enabled, false);
});
