// One IDE event reaches only the conversation that was explicitly bound.

import assert from "node:assert/strict";
import { it } from "node:test";
import {
	type CapturedSelection,
	ConversationBindings,
	type ConversationTarget,
	type SelectionEvent,
} from "../server/binding.ts";

const place = { person: "ann", machine: "this-device", folder: "F:/repo" };
const selection: CapturedSelection = {
	path: "src/app.ts",
	text: "const value = 1;",
	startLine: 10,
	endLine: 12,
	hasSelection: true,
};
const other: CapturedSelection = { path: "src/next.ts", text: "next", startLine: 1, endLine: 1, hasSelection: true };

function target(conversation: string, folder = place.folder, person = place.person): ConversationTarget {
	return { ...place, person, folder, session: "session", conversation };
}

function event(generation: number, folder = place.folder, person = place.person, captured = selection): SelectionEvent {
	return { ...place, person, folder, generation, selection: captured };
}

void it("delivers at_mentioned only to the bound conversation", () => {
	const bindings = new ConversationBindings();
	const generation = bindings.bind(target("A"));
	assert.equal(bindings.deliver(event(generation)), "delivered");

	assert.deepEqual(bindings.pendingFor(place, { session: "session", conversation: "A" }), selection);
	assert.equal(bindings.pendingFor(place, { session: "session", conversation: "B" }), undefined);
});

void it("clears the pending snapshot when the folder changes", () => {
	const bindings = new ConversationBindings();
	const generation = bindings.bind(target("A"));
	assert.equal(bindings.deliver(event(generation)), "delivered");
	bindings.changeFolder("F:/other");
	assert.equal(bindings.pendingFor(place, { session: "session", conversation: "A" }), undefined);
	assert.equal(bindings.deliver(event(generation)), "choose");
});

void it("hides the pending snapshot from a second person", () => {
	const bindings = new ConversationBindings();
	const generation = bindings.bind(target("A"));
	assert.equal(bindings.deliver(event(generation)), "delivered");
	const ben = { ...place, person: "ben" };
	assert.equal(bindings.pendingFor(ben, { session: "session", conversation: "A" }), undefined);
	assert.equal(bindings.deliver(event(bindings.currentGeneration(), place.folder, "ben")), "rejected");
	assert.deepEqual(bindings.pendingFor(place, { session: "session", conversation: "A" }), selection);
});

void it("clears state on disconnect and releases listeners when the last binding closes", () => {
	const bindings = new ConversationBindings();
	const generation = bindings.bind(target("A"));
	let calls = 0;
	bindings.listen(() => {
		calls += 1;
	});
	assert.equal(bindings.deliver(event(generation)), "delivered");
	bindings.disconnect();
	assert.equal(bindings.pendingFor(place, { session: "session", conversation: "A" }), undefined);
	assert.ok(calls > 0);

	const again = new ConversationBindings();
	again.bind(target("A"));
	again.listen(() => undefined);
	again.close({ session: "session", conversation: "A" });
	assert.equal(again.listenerCount(), 0);
	assert.equal(again.pendingFor(place, { session: "session", conversation: "A" }), undefined);
});

void it("rejects a stale event after rebinding", () => {
	const bindings = new ConversationBindings();
	const first = bindings.bind(target("A"));
	const second = bindings.bind(target("B"));
	assert.equal(bindings.deliver(event(first)), "rejected");
	assert.equal(bindings.pendingFor(place, { session: "session", conversation: "A" }), undefined);
	assert.equal(bindings.pendingFor(place, { session: "session", conversation: "B" }), undefined);
	assert.equal(bindings.deliver(event(second, place.folder, place.person, other)), "delivered");
	assert.deepEqual(bindings.pendingFor(place, { session: "session", conversation: "B" }), other);
});

void it("drops a snapshot when the same conversation is bound for someone else", () => {
	const bindings = new ConversationBindings();
	const first = bindings.bind(target("A"));
	assert.equal(bindings.deliver(event(first)), "delivered");

	const ben = { person: "ben", machine: "other-machine", folder: "F:/other" };
	const next = bindings.bind({ ...ben, session: "session", conversation: "A" });
	assert.equal(bindings.pendingFor(ben, { session: "session", conversation: "A" }), undefined);
	assert.equal(bindings.pendingFor(place, { session: "session", conversation: "A" }), undefined);
	assert.equal(bindings.deliver(event(first)), "rejected");
	assert.equal(bindings.pendingFor(ben, { session: "session", conversation: "A" }), undefined);
	assert.equal(bindings.deliver({ ...ben, generation: next, selection: other }), "delivered");
	assert.deepEqual(bindings.pendingFor(ben, { session: "session", conversation: "A" }), other);
	assert.equal(bindings.pendingFor(place, { session: "session", conversation: "A" }), undefined);
});

void it("drops a snapshot when only the machine or the folder changes", () => {
	for (const changed of [
		{ machine: "other-machine", folder: place.folder },
		{ machine: place.machine, folder: "F:/other" },
	] as const) {
		const bindings = new ConversationBindings();
		const first = bindings.bind(target("A"));
		assert.equal(bindings.deliver(event(first)), "delivered");
		const caller = { ...place, ...changed };
		bindings.bind({ ...caller, session: "session", conversation: "A" });
		assert.equal(bindings.pendingFor(caller, { session: "session", conversation: "A" }), undefined);
		assert.equal(bindings.pendingFor(place, { session: "session", conversation: "A" }), undefined);
		assert.equal(bindings.deliver(event(first)), "rejected");
	}
});

void it("clears the pending snapshot before listeners see a rebind", () => {
	const bindings = new ConversationBindings();
	const first = bindings.bind(target("A"));
	assert.equal(bindings.deliver(event(first)), "delivered");
	let seen: CapturedSelection | undefined = selection;
	bindings.listen(() => {
		seen = bindings.pendingFor(place, { session: "session", conversation: "A" });
	});
	bindings.bind(target("A"));
	assert.equal(seen, undefined);
});

void it("asks for a new choice instead of using the most recent conversation", () => {
	const bindings = new ConversationBindings();
	bindings.requireChoice();
	assert.equal(bindings.deliver(event(1)), "choose");
	assert.equal(bindings.pendingFor(place, { session: "session", conversation: "A" }), undefined);
	assert.equal(bindings.pendingFor(place, { session: "session", conversation: "B" }), undefined);
});
