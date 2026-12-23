// Real project defaults shared by start-page and first-request tests.
import { BACKGROUND_CONTEXT as context, idOf, ThingsList, until, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionDefaultsKind } from "@earendil-works/pi-roam/v1/sessions";
import type { PagePerson, TestServer } from "@earendil-works/pi-roam/v1/testing";

export function makeProject(maker: PagePerson, server: TestServer, folder: string): Promise<WorkspaceId> {
	return server.host.root(
		async (ctx) => {
			const things = await ctx.get(Things, {});
			try {
				const pi = await things.pi({}, ctx);
				const made = await makeWorkspace(
					things,
					Project,
					{
						workspace: pi,
						name: "Lab",
						input: { folder },
						by: { kind: "person", person: maker.person },
					},
					ctx,
				);
				return made.workspace;
			} finally {
				things.release();
			}
		},
		context,
		{ principal: maker },
	);
}

export function projectFolder(maker: PagePerson, server: TestServer, workspace: WorkspaceId): Promise<string> {
	return server.host.root(
		async (ctx) => {
			const list = await ctx.get(ThingsList, { workspace, kind: SessionDefaultsKind.name, from: "here" });
			const watched = await list.list.watch(ctx);
			try {
				const row = watched.value.rows.find((item) => item.fixed && !item.hidden);
				if (row === undefined) throw new Error("the project has no defaults row");
				const thing = idOf(SessionDefaultsKind, row);
				if (thing === undefined) throw new Error("the defaults row is not a defaults thing");
				const held = await ctx.get(SessionDefaultsKind.contract, { workspace, thing });
				try {
					const source = held.defaults;
					if (source === undefined) throw new Error("the project defaults are not readable");
					const defaults = await until(source, (value) => value !== undefined, ctx);
					if (defaults.location?.kind !== "folder") throw new Error("the project default is not a folder");
					return defaults.location.location.folder;
				} finally {
					held.release();
				}
			} finally {
				await watched.stop();
				list.release();
			}
		},
		context,
		{ principal: maker },
	);
}
