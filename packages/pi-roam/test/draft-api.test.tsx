// Proves a plugin can insert text into the current draft and see that text on a successful send.
// composerPart alone does not observe the send: the composer's send callback does.

import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { BACKGROUND_CONTEXT as context, defineFacet } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns } from "@earendil-works/pi-roam/v1/testing/page";
import { Composer, type ComposerButtonProps, composerPart } from "@earendil-works/pi-roam/v1/web/transcript";

const pi = ids.workspace("pi");

const probe = defineFacet((_host, self) => {
	composerPart(self, { slot: "footer", part: "pi-x-ide.draft-probe", component: ProbeButton });
});

function ProbeButton({ insert }: ComposerButtonProps) {
	return (
		<button type="button" onClick={() => insert("SNAPSHOT")}>
			Attach snapshot
		</button>
	);
}

let page: PageStandIns | undefined;

afterEach(() => page?.close(context));

void it("inserts text into the current draft and includes it in a successful send", async () => {
	const submitted: string[] = [];
	page = await pageStandIns(
		{
			tree: { workspace: pi, kind: ids.kind("pi.things.pi"), name: "Root" },
			builtIns: ["transcript", "mentions", "preferences", "things"],
			facets: [{ name: "pi-x-ide-probe", facet: probe }],
			address: `/w/${pi}`,
			allowWarnings: "the probe only inserts into the draft",
		},
		context,
	);
	page.render(
		<Composer
			draft="probe"
			where={{ workspace: pi }}
			send={(parts) => {
				submitted.push(parts.filter((part): part is string => typeof part === "string").join(""));
				return Promise.resolve();
			}}
		/>,
	);

	await page.user.click(await page.screen.findByRole("button", { name: "Attach snapshot" }));
	assert.match(page.screen.getByRole("textbox").textContent ?? "", /SNAPSHOT/);
	await page.user.click(page.screen.getByRole("button", { name: "Send" }));
	assert.deepEqual(submitted, ["SNAPSHOT"]);
});
