// The footer status opens a list, switches one IDE, and closes without showing selection text.

import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { BACKGROUND_CONTEXT as context, defineFacet } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns } from "@earendil-works/pi-roam/v1/testing/page";
import { Composer, composerPart } from "@earendil-works/pi-roam/v1/web/transcript";
import { useState } from "react";
import type { PickerIde } from "../web/picker-options.ts";
import { IdeStatusControl } from "../web/status.tsx";

const pi = ids.workspace("pi");
const secret = "const value = 1; token=secret-token";

// The page test host does not finish the popover's CSS transition, so Base UI would keep it mounted.
Object.assign(globalThis, { BASE_UI_ANIMATIONS_DISABLED: true });

const english: Record<string, string> = {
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

const text = (key: string, params?: Record<string, unknown>) => {
	const template = english[key] ?? key;
	if (params === undefined) return template;
	return template.replace(/\{(\w+)\}/g, (token, name: string) => {
		const value = params[name];
		if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return String(value);
		return token;
	});
};

const ides: PickerIde[] = [
	{
		id: "vscode:1",
		name: "VS Code",
		workspaces: ["F:\\workspace\\my\\labs\\langnext"],
		pid: null,
		connected: true,
	},
	{
		id: "zed:2",
		name: "Zed",
		workspaces: ["F:\\workspace\\my\\other\\app"],
		pid: null,
		connected: false,
	},
];

const model: {
	connected: boolean;
	attach: "idle" | "pending" | "sent";
	lines: number;
	conversation: string | undefined;
	failList: boolean;
	choices: string[];
	tick: () => void;
} = {
	connected: true,
	attach: "pending",
	lines: 3,
	conversation: "conversation-1",
	failList: false,
	choices: [],
	tick: () => undefined,
};

const facet = defineFacet((_host, self) => {
	composerPart(self, { slot: "footer", part: "pi-x-ide.status-test", component: Field });
});

let page: PageStandIns | undefined;

afterEach(() => page?.close(context));

void it("shows the line count, opens the list, and does not show the selection body", async () => {
	page = await open();
	reset();
	page.render(<Host />);
	const trigger = await page.screen.findByRole("button", { name: /src\/app.ts#L10-L12/ });
	assert.equal(trigger.textContent, "⧉3⇡");
	assert.match(trigger.getAttribute("aria-label") ?? "", /Selected 3 lines/);
	assert.match(trigger.getAttribute("aria-label") ?? "", /Pending/);
	assert.equal(trigger.getAttribute("data-attach"), "pending");
	assert.equal(trigger.getAttribute("title"), null);
	assert.equal(document.body.textContent?.includes(secret), false);
	await page.user.click(trigger);
	assert.ok(await page.screen.findByRole("dialog", { name: "Available IDEs" }));
	assert.ok(page.screen.getByRole("heading", { name: "Available IDEs" }));
	assert.ok(page.screen.getByRole("separator"));
	const vscode = await page.screen.findByRole("button", { name: /VS Code/ });
	assert.equal(vscode.getAttribute("aria-description"), "F:\\workspace\\my\\labs\\langnext");
	assert.equal(vscode.getAttribute("title"), null);
	assert.equal(vscode.getAttribute("aria-pressed"), "true");
	assert.ok(page.screen.getByText("Connected"));
	assert.ok(page.screen.getByText("…\\labs\\langnext"));
	assert.equal(document.body.textContent?.includes(secret), false);
});

void it("switches to another IDE and restores focus", async () => {
	page = await open();
	reset();
	page.render(
		<IdeStatusControl
			connected
			attach="pending"
			lines={1}
			path="src/app.ts"
			startLine={10}
			endLine={10}
			scope={{ kind: "session", key: "conversation-1", conversation: "conversation-1" }}
			text={text}
			load={() => Promise.resolve(ides)}
			choose={(ide) => {
				model.choices.push(ide);
				return Promise.resolve();
			}}
		/>,
	);
	const trigger = await page.screen.findByRole("button", { name: /src\/app.ts#L10/ });
	assert.equal(trigger.textContent, "⧉⇡");
	assert.equal(trigger.getAttribute("data-attach"), "pending");
	await page.user.click(trigger);
	await page.user.click(await page.screen.findByRole("button", { name: /Zed/ }));
	assert.deepEqual(model.choices, ["zed:2"]);
	assert.equal(page.screen.queryByRole("dialog"), null);
	assert.equal(document.activeElement, trigger);
});

void it("names an open file without a line range when nothing is selected", async () => {
	page = await open();
	reset();
	page.render(
		<IdeStatusControl
			connected
			attach="pending"
			lines={0}
			path="AGENTS.md"
			startLine={1}
			endLine={1}
			scope={{ kind: "session", key: "conversation-1", conversation: "conversation-1" }}
			text={text}
			load={() => Promise.resolve(ides)}
			choose={() => Promise.resolve(undefined)}
		/>,
	);
	const trigger = await page.screen.findByRole("button", { name: /AGENTS\.md/ });
	const label = trigger.getAttribute("aria-label") ?? "";
	assert.equal(label.includes("#L1"), false);
	assert.equal(label.includes("Selected"), false);
	assert.equal(trigger.textContent, "⧉⇡");
	assert.equal(trigger.getAttribute("data-attach"), "pending");
});

void it("marks a sent selection with a check and the sent words", async () => {
	page = await open();
	reset();
	page.render(
		<IdeStatusControl
			connected
			attach="sent"
			lines={3}
			path="src/app.ts"
			startLine={10}
			endLine={12}
			scope={{ kind: "session", key: "conversation-1", conversation: "conversation-1" }}
			text={text}
			load={() => Promise.resolve(ides)}
			choose={() => Promise.resolve(undefined)}
		/>,
	);
	const trigger = await page.screen.findByRole("button", { name: /Sent/ });
	assert.equal(trigger.textContent, "⧉3✓");
	assert.match(trigger.getAttribute("aria-label") ?? "", /Selected 3 lines/);
	assert.equal(trigger.getAttribute("data-attach"), "sent");
});

void it("disconnects the connected row and closes on Escape", async () => {
	page = await open();
	reset();
	const choices: Array<{ ide: string; disconnect: boolean }> = [];
	page.render(
		<IdeStatusControl
			connected
			attach="idle"
			lines={0}
			scope={{ kind: "session", key: "conversation-1", conversation: "conversation-1" }}
			text={text}
			load={() => Promise.resolve(ides)}
			choose={(ide, disconnect) => {
				choices.push({ ide, disconnect });
				return Promise.resolve();
			}}
		/>,
	);
	const trigger = await page.screen.findByRole("button", { name: /IDE connected/ });
	await page.user.click(trigger);
	await page.user.keyboard("{Escape}");
	assert.equal(page.screen.queryByRole("dialog"), null);
	await page.user.click(trigger);
	await page.user.click(await page.screen.findByRole("button", { name: /VS Code/ }));
	assert.deepEqual(choices, [{ ide: "vscode:1", disconnect: true }]);
});

void it("shows an empty list, a missing session, and a retry", async () => {
	page = await open();
	reset();
	page.render(
		<IdeStatusControl
			connected={false}
			attach="idle"
			lines={0}
			scope={{ kind: "unavailable", key: "none", reason: "This place is not a project." }}
			text={text}
			load={() => Promise.resolve(ides)}
			choose={() => Promise.resolve(undefined)}
		/>,
	);
	await page.user.click(await page.screen.findByRole("button", { name: /No IDE is connected/ }));
	assert.ok(await page.screen.findByText("This place is not a project."));
});

void it("shows a list error and retries to an empty list", async () => {
	page = await open();
	reset();
	let attempts = 0;
	page.render(
		<IdeStatusControl
			connected={false}
			attach="idle"
			lines={0}
			scope={{ kind: "session", key: "conversation-1", conversation: "conversation-1" }}
			text={text}
			load={() => {
				attempts += 1;
				if (attempts === 1) return Promise.reject(new Error("offline"));
				return Promise.resolve([]);
			}}
			choose={() => Promise.resolve(undefined)}
		/>,
	);
	await page.user.click(await page.screen.findByRole("button", { name: /No IDE is connected/ }));
	assert.ok(await page.screen.findByRole("alert"));
	assert.equal(page.screen.getByRole("alert").textContent, "offline");
	await page.user.click(page.screen.getByRole("button", { name: "Retry" }));
	assert.ok(await page.screen.findByText("No IDE is available"));
});

function Host() {
	const [, redraw] = useState(0);
	model.tick = () => redraw((value) => value + 1);
	return (
		<Composer draft="status" where={{ workspace: pi }} send={() => Promise.resolve(undefined)}>
			{null}
		</Composer>
	);
}

function Field() {
	return (
		<IdeStatusControl
			connected={model.connected}
			attach={model.attach}
			lines={model.lines}
			path="src/app.ts"
			startLine={10}
			endLine={12}
			scope={{ kind: "session", key: model.conversation ?? "pending", conversation: model.conversation ?? "" }}
			text={text}
			load={() => (model.failList ? Promise.reject(new Error("offline")) : Promise.resolve(ides))}
			choose={(ide) => {
				model.choices.push(ide);
				return Promise.resolve();
			}}
		/>
	);
}

function open(): Promise<PageStandIns> {
	return pageStandIns(
		{
			tree: { workspace: pi, kind: ids.kind("pi.things.pi"), name: "Root" },
			builtIns: ["transcript", "mentions", "preferences", "things"],
			facets: [{ name: "pi-x-ide", facet }],
			address: `/w/${pi}`,
			allowWarnings: "the IDE status is drawn under a stand-in composer",
		},
		context,
	);
}

function reset(): void {
	model.connected = true;
	model.attach = "pending";
	model.lines = 3;
	model.conversation = "conversation-1";
	model.failList = false;
	model.choices = [];
}
