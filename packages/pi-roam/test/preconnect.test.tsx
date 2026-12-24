// The production footer lists IDEs for a project workspace before a session exists.
// It does not write the draft, and it does not keep another scope's rows.

import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import {
	allow,
	constant,
	BACKGROUND_CONTEXT as context,
	type FacetHost,
	type PiRoamPrincipal,
	type SessionId,
} from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns } from "@earendil-works/pi-roam/v1/testing/page";
import { Composer } from "@earendil-works/pi-roam/v1/web/transcript";
import { useState } from "react";
import { IdeControl, ProjectIdeControl } from "../contract.ts";
import { type IdeScope, IdeStatusControl } from "../web/status.tsx";
import web from "../web.tsx";

const alpha = ids.workspace("alpha");
const beta = ids.workspace("beta");
const session = alpha as unknown as SessionId;
const conversation = "main" as ConversationKey;
const secret = "secret-selection-text";

Object.assign(globalThis, { BASE_UI_ANIMATIONS_DISABLED: true });

const calls: string[] = [];
const mounts: string[] = [];
const showPreview = new Map<string, () => void>();

type Listed = { id: string; name: string; workspaces: string[]; pid: number | null; connected: boolean };

const served = {
	serve(host: FacetHost<PiRoamPrincipal>) {
		host.serve(
			ProjectIdeControl,
			({ workspace, mount }, _principal, _admitted, self) => {
				mounts.push(mount);
				const folder = self.writable(workspace === beta ? "F:\\other" : "F:\\lab");
				const unavailable = self.writable<string | null>(null);
				const status = self.writable<"disconnected" | "connected" | "unbound">("disconnected");
				const preview = self.writable<{
					path: string;
					startLine: number;
					endLine: number;
					hasSelection: boolean;
				} | null>(null);
				showPreview.set(mount, () => {
					status.set("connected");
					preview.set({ path: "src/app.ts", startLine: 4, endLine: 4, hasSelection: true });
				});
				return {
					status: self.derive([status], ([value]) => value),
					folder: self.derive([folder], ([value]) => value),
					unavailable: self.derive([unavailable], ([value]) => value),
					preview: self.derive([preview], ([value]) => value),
					list: () => {
						calls.push(`project:${workspace}`);
						return Promise.resolve([row(workspace === beta ? "Project B" : "Project A", "F:\\lab")]);
					},
					connect: () => {
						calls.push(`connect:${workspace}`);
						return Promise.resolve(null);
					},
					unbind: () => Promise.resolve(null),
				};
			},
			admit,
		);
	},
};

const sessionServed = {
	session,
	serve(host: FacetHost<PiRoamPrincipal>) {
		host.serve(
			IdeControl,
			(_params, _principal, _admitted, self) => {
				const status = self.writable<"disconnected" | "connected" | "unbound">("disconnected");
				const enabled = self.writable(false);
				const autoAttach = self.writable(false);
				const bound = self.writable<string | null>(null);
				const selection = self.writable<{
					path: string;
					text: string;
					startLine: number;
					endLine: number;
					hasSelection: boolean;
				} | null>(null);
				const attach = self.writable<"idle" | "pending" | "sent">("idle");
				return {
					status: self.derive([status], ([value]) => value),
					enabled: self.derive([enabled], ([value]) => value),
					autoAttach: self.derive([autoAttach], ([value]) => value),
					conversation: self.derive([bound], ([value]) => value),
					selection: self.derive([selection], ([value]) => value),
					attach: self.derive([attach], ([value]) => value),
					bind: () => Promise.resolve(null),
					connect: () => {
						calls.push("session-connect");
						return Promise.resolve(null);
					},
					list: () => {
						calls.push("session-list");
						return Promise.resolve([row("Session IDE", "F:\\session")]);
					},
					unbind: () => Promise.resolve(null),
				};
			},
			admit,
		);
	},
};

const admit = {
	admit: () => constant(allow({})),
};

let page: PageStandIns | undefined;
let submitted = 0;

afterEach(async () => {
	await page?.close(context);
	page = undefined;
	calls.length = 0;
	mounts.length = 0;
	showPreview.clear();
	submitted = 0;
});

void it("lists IDEs for the project workspace and leaves the draft untouched", async () => {
	page = await open();
	page.render(<Start workspace={alpha} />);
	const before = (await page.screen.findByRole("textbox")).textContent;
	await page.user.click(await page.screen.findByRole("button", { name: /Project default folder/ }));
	assert.ok(await page.screen.findByRole("button", { name: /Project A/ }));
	assert.equal(page.screen.queryByText(/Project default folder: F:\\lab/), null);
	assert.equal(page.screen.queryByText("Open a session to choose an IDE"), null);
	assert.equal(page.screen.getByRole("textbox").textContent, before);
	assert.equal(submitted, 0);
	assert.equal(document.body.textContent?.includes(secret), false);
	assert.deepEqual(calls, [`project:${alpha}`]);
});

void it("drops a pending project list when the scope changes and does not keep it for a session", async () => {
	page = await open();
	late.key = "project:a";
	late.folder = "F:\\lab";
	page.render(<LateList />);
	await page.user.click(await page.screen.findByRole("button", { name: /F:\\lab/ }));
	assert.ok(await page.screen.findByText("Loading IDEs…"));
	late.key = "project:b";
	late.folder = "F:\\other";
	late.tick();
	late.release([row("Project A", "F:\\lab")]);
	assert.ok(await page.screen.findByRole("button", { name: /Project B/ }));
	await delay(30);
	assert.equal(page.screen.queryByRole("button", { name: /Project A/ }), null);

	page.render(<Start workspace={alpha} session={session} conversation={conversation} />);
	const trigger = await page.screen.findByRole("button", {
		name: (name) => name.includes("No IDE is connected") && !name.includes("Project default folder"),
	});
	assert.equal(trigger.getAttribute("aria-label")?.includes("Project default folder"), false);
	assert.equal(document.body.textContent?.includes("Project A"), false);
	assert.equal(calls.includes("session-connect"), false);
	assert.equal(submitted, 0);
});

void it("keeps the project control when the first send fails", async () => {
	page = await open();
	page.render(<Start workspace={alpha} failSend />);
	const box = await page.screen.findByRole("textbox");
	await page.user.type(box, "hello");
	await page.user.click(page.screen.getByRole("button", { name: "Send" }));
	assert.equal(submitted, 0);
	await page.user.click(await page.screen.findByRole("button", { name: /Project default folder/ }));
	assert.ok(await page.screen.findByRole("button", { name: /Project A/ }));
	assert.equal(calls.includes("session-list"), false);
	assert.equal(page.screen.getByRole("textbox").textContent?.includes("hello"), true);
});

void it("gives two pages of one project different mounts, and a redraw keeps its mount", async () => {
	const first = await open();
	const second = await open();
	try {
		first.render(<Keep workspace={alpha} />);
		await untilMounts(1);
		const mount = mounts[0] ?? "";
		assert.match(mount, /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
		first.screen.getByRole("button", { name: /redraw/ }).click();
		await delay(30);
		assert.deepEqual(mounts, [mount]);

		second.render(<Keep workspace={alpha} />);
		await untilMounts(2);
		const otherMount = mounts[1] ?? "";
		assert.notEqual(otherMount, mount);
		showPreview.get(mount)?.();
		assert.match(
			(await first.screen.findByRole("button", { name: /src\/app.ts#L4/ })).getAttribute("aria-label") ?? "",
			/src\/app.ts#L4/,
		);
		const other = second.screen.getAllByRole("button").map((button) => button.getAttribute("aria-label") ?? "");
		assert.equal(
			other.some((label) => label.includes("src/app.ts")),
			false,
		);
	} finally {
		await first.close(context);
		await second.close(context);
	}
});

const late: {
	key: string;
	folder: string;
	release: (rows: Listed[]) => void;
	tick: () => void;
} = {
	key: "project:a",
	folder: "F:\\lab",
	release: () => undefined,
	tick: () => undefined,
};

function LateList() {
	const [, redraw] = useState(0);
	late.tick = () => redraw((value) => value + 1);
	const scope: IdeScope = { kind: "project", key: late.key, folder: late.folder };
	return (
		<IdeStatusControl
			connected={false}
			attach="idle"
			lines={0}
			scope={scope}
			text={text}
			load={async () => {
				if (late.key === "project:a") {
					return await new Promise<Listed[]>((resolve) => {
						late.release = resolve;
					});
				}
				return [row("Project B", "F:\\other")];
			}}
			choose={() => Promise.resolve(undefined)}
		/>
	);
}

function text(key: string, params?: Record<string, unknown>): string {
	const templates: Record<string, string> = {
		statusDisconnected: "No IDE is connected",
		statusConnected: "IDE connected",
		statusSelected: "Selected",
		statusLines: "Selected {count} lines",
		statusPending: "Pending",
		statusSent: "Sent",
		pickerTitle: "Available IDEs",
		pickerConnected: "Connected",
		pickerLoading: "Loading IDEs…",
		pickerEmpty: "No IDE is available",
		pickerSession: "Open a session to choose an IDE",
		projectDefault: "Project default folder: {folder}",
		pickerRetry: "Retry",
		errorList: "The IDE list could not be loaded",
		errorChoice: "The IDE could not be changed",
		workspaceUnknown: "Unknown workspace",
	};
	const template = templates[key] ?? key;
	if (params === undefined) return template;
	return template.replace(/\{(\w+)\}/g, (token, name: string) => {
		const value = params[name];
		if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return String(value);
		return token;
	});
}

function Keep(props: { workspace: typeof alpha }) {
	const [n, setN] = useState(0);
	return (
		<>
			<button type="button" onClick={() => setN((value) => value + 1)}>
				redraw {n}
			</button>
			<Start workspace={props.workspace} />
		</>
	);
}

function Start(props: {
	workspace: typeof alpha;
	session?: SessionId;
	conversation?: ConversationKey;
	failSend?: boolean;
}) {
	return (
		<Composer
			draft={`start/${props.workspace}`}
			where={{
				workspace: props.workspace,
				...(props.session === undefined ? {} : { session: props.session, conversation: props.conversation }),
			}}
			send={() => {
				if (props.failSend) return Promise.reject(new Error("the session was not created"));
				submitted += 1;
				return Promise.resolve();
			}}
		>
			{null}
		</Composer>
	);
}

function row(name: string, workspace: string): Listed {
	return { id: name, name, workspaces: [workspace], pid: null, connected: false };
}

function open(): Promise<PageStandIns> {
	return pageStandIns(
		{
			tree: {
				workspace: alpha,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				children: [{ workspace: beta, kind: ids.kind("pi.coding.project"), name: "Other" }],
			},
			builtIns: ["transcript", "mentions", "preferences", "things"],
			facets: [{ name: "pi-x-ide", facet: web }],
			serve: [served, sessionServed],
			address: `/w/${alpha}`,
			allowWarnings: "the project footer is drawn under a stand-in composer",
		},
		context,
	);
}

function delay(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

async function untilMounts(count: number): Promise<void> {
	for (let attempt = 0; attempt < 50 && mounts.length < count; attempt += 1) await delay(20);
	assert.equal(mounts.length, count);
}
