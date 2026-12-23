// The bound composer shows the captured path and line range, and attaches that text once.

import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { BACKGROUND_CONTEXT as context, defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns } from "@earendil-works/pi-roam/v1/testing/page";
import { useMessages } from "@earendil-works/pi-roam/v1/web";
import { Composer, type ComposerButtonProps, composerPart } from "@earendil-works/pi-roam/v1/web/transcript";
import { useState } from "react";
import { messages } from "../messages.ts";
import type { CapturedSelection } from "../server/binding.ts";
import { SelectionChip } from "../web/selection.tsx";

const pi = ids.workspace("pi");
const selection: CapturedSelection = {
	path: "src/app.ts",
	text: "const value = 1;",
	startLine: 10,
	endLine: 12,
	hasSelection: true,
};

const model: {
	selection: CapturedSelection | undefined;
	autoAttach: boolean;
	fail: boolean;
	submitted: string[];
	tick: () => void;
} = { selection, autoAttach: false, fail: false, submitted: [], tick: () => undefined };

const chipFacet = defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	composerPart(self, { slot: "below", part: "pi-x-ide.selection", component: ChipPart });
});

function ChipPart({ insert }: ComposerButtonProps) {
	useMessages(messages);
	const [, setTick] = useState(0);
	model.tick = () => setTick((value) => value + 1);
	return (
		<SelectionChip
			selection={model.selection}
			autoAttach={model.autoAttach}
			insert={insert}
			onDismiss={() => model.tick()}
		/>
	);
}

let page: PageStandIns | undefined;

afterEach(() => page?.close(context));

void it("shows the relative path and line range and lets the person dismiss it", async () => {
	page = await open();
	reset({ selection, autoAttach: false });
	page.render(<Field />);
	assert.ok(await page.screen.findByText("src/app.ts#L10-L12"));
	await page.user.click(page.screen.getByRole("button", { name: "Dismiss selection" }));
	assert.equal(page.screen.queryByText("src/app.ts#L10-L12"), null);
});

void it("shows no chip when only a file is open and no line is selected", async () => {
	page = await open();
	reset({
		selection: { path: "AGENTS.md", text: "", startLine: 1, endLine: 1, hasSelection: false },
		autoAttach: true,
	});
	page.render(<Field />);
	await page.screen.findByRole("textbox");
	assert.equal(page.screen.queryByText(/AGENTS\.md/), null);
	assert.equal(page.screen.queryByRole("button", { name: "Dismiss selection" }), null);
});

void it("attaches the captured text once when the person asks", async () => {
	page = await open();
	reset({ selection, autoAttach: false });
	page.render(<Field />);
	await page.user.click(await page.screen.findByRole("button", { name: "IDE" }));
	await page.user.click(page.screen.getByRole("button", { name: "IDE" }));
	assert.equal(count(page.screen.getByRole("textbox").textContent ?? "", selection.text), 1);
	await page.user.click(page.screen.getByRole("button", { name: "Send" }));
	assert.deepEqual(model.submitted, [selection.text]);
});

void it("auto-attaches only when that option is on", async () => {
	page = await open();
	reset({ selection, autoAttach: true });
	page.render(<Field />);
	await page.screen.findByText("src/app.ts#L10-L12");
	assert.match(page.screen.getByRole("textbox").textContent ?? "", /const value = 1;/);
});

void it("keeps a failed draft and does not resurrect a dismissed chip", async () => {
	page = await open();
	reset({ selection, autoAttach: false, fail: true });
	page.render(<Field />);
	await page.user.click(await page.screen.findByRole("button", { name: "IDE" }));
	await page.user.click(page.screen.getByRole("button", { name: "Send" }));
	assert.match(page.screen.getByRole("textbox").textContent ?? "", /const value = 1;/);
	await page.user.click(page.screen.getByRole("button", { name: "Dismiss selection" }));
	assert.equal(page.screen.queryByText("src/app.ts#L10-L12"), null);
	model.selection = undefined;
	model.tick();
	model.selection = selection;
	model.tick();
	await page.screen.findByRole("textbox");
	assert.equal(page.screen.queryByText("src/app.ts#L10-L12"), null);
});

function Field() {
	return (
		<Composer
			draft="selection"
			where={{ workspace: pi }}
			send={(parts) => {
				if (model.fail) return Promise.reject(new Error("send failed"));
				model.submitted.push(parts.filter((part): part is string => typeof part === "string").join(""));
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
			facets: [{ name: "pi-x-ide", facet: chipFacet }],
			address: `/w/${pi}`,
			allowWarnings: "the selection chip is drawn under a stand-in composer",
		},
		context,
	);
}

function reset(next: { selection: CapturedSelection | undefined; autoAttach: boolean; fail?: boolean }): void {
	model.selection = next.selection;
	model.autoAttach = next.autoAttach;
	model.fail = next.fail ?? false;
	model.submitted = [];
}

function count(text: string, piece: string): number {
	return text.split(piece).length - 1;
}
