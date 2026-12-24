// Status text and IDE rows. These stay independent of the composer.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { pickerRows } from "../web/picker-options.ts";
import { statusAttachLabel, statusButtonText, statusDetail } from "../web/status-label.ts";

const english: Record<string, string> = {
	statusDisconnected: "No IDE is connected",
	statusConnected: "IDE connected",
	statusSelected: "Selected",
	statusLines: "Selected {count} lines",
	statusPending: "Pending",
	statusSent: "Sent",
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

void describe("IDE status label", () => {
	void it("lists all selected ranges beside the file", () => {
		assert.equal(
			statusDetail({ connected: true, lines: 6, path: "package.json", rangeLabel: "L31,L35-L38,L42" }, text),
			"package.json#L31,L35-L38,L42",
		);
	});
	void it("keeps a dimmed icon when nothing is connected", () => {
		assert.equal(statusButtonText({ connected: false, lines: 4 }), "");
		assert.equal(statusDetail({ connected: false, lines: 4, path: "src/app.ts" }, text), "No IDE is connected");
	});

	void it("shows the line count and hides the selection body", () => {
		assert.equal(statusButtonText({ connected: true, lines: 0 }), "");
		assert.equal(statusButtonText({ connected: true, lines: 1 }), "\u21e1");
		assert.equal(statusButtonText({ connected: true, lines: 3 }), "3\u21e1");
		assert.equal(
			statusDetail({ connected: true, lines: 3, path: "src/app.ts", rangeLabel: "L10-L12" }, text),
			"src/app.ts#L10-L12",
		);
		assert.equal(
			statusDetail({ connected: true, lines: 3, path: "src/app.ts", rangeLabel: "L10-L12" }, text).includes("const"),
			false,
		);
	});

	void it("tells a pending selection from a sent one", () => {
		assert.equal(statusAttachLabel("idle", text), undefined);
		assert.equal(statusAttachLabel("pending", text), "Pending");
		assert.equal(statusAttachLabel("sent", text), "Sent");
	});

	void it("marks an unsent file with an arrow and a sent selection with a check", () => {
		assert.equal(statusButtonText({ connected: true, attach: "idle", lines: 0, path: "src/app.ts" }), "\u21e1");
		assert.equal(statusButtonText({ connected: true, attach: "pending", lines: 1, path: "src/app.ts" }), "\u21e1");
		assert.equal(statusButtonText({ connected: true, attach: "pending", lines: 3, path: "src/app.ts" }), "3\u21e1");
		assert.equal(statusButtonText({ connected: true, attach: "sent", lines: 0, path: "src/app.ts" }), "\u2713");
		assert.equal(statusButtonText({ connected: true, attach: "sent", lines: 1, path: "src/app.ts" }), "\u2713");
		assert.equal(statusButtonText({ connected: true, attach: "sent", lines: 3, path: "src/app.ts" }), "3\u2713");
	});

	void it("shows only the open file when no line is selected", () => {
		assert.equal(statusButtonText({ connected: true, lines: 0, path: "AGENTS.md" }), "\u21e1");
		assert.equal(statusDetail({ connected: true, lines: 0, path: "AGENTS.md", rangeLabel: "" }, text), "AGENTS.md");
	});
});

void describe("IDE picker rows", () => {
	void it("shows the last two workspace segments and marks only the live connection", () => {
		const rows = pickerRows(
			[
				{
					id: "vscode:aaaa1111",
					name: "VS Code",
					workspaces: ["F:\\workspace\\my\\labs\\langnext"],
					pid: 100,
					connected: false,
				},
				{
					id: "vscode:bbbb2222",
					name: "VS Code",
					workspaces: ["F:\\workspace\\my\\labs\\langnext"],
					pid: null,
					connected: true,
				},
			],
			"Unknown workspace",
		);
		assert.equal(rows[0]?.detail, "…\\labs\\langnext · pid 100");
		assert.equal(rows[1]?.detail, "…\\labs\\langnext · #2222");
		assert.equal(rows[1]?.active, true);
		assert.equal(rows[0]?.active, false);
		assert.equal(rows[1]?.disconnect, true);
		assert.equal(rows[1]?.title.includes("127.0.0.1"), false);
	});
});
