// Connections belong to the server, not to a mounted composer or to a worker.
import { forbidden, type PersonId, type PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { normalizePathForComparison } from "../generated/client.mjs";
import { ideTargetId, RoamIdeClient } from "./ide-client.ts";

type Place = { readonly folder: string; readonly machine: string };

function key(person: PersonId, place: Place): string {
	return JSON.stringify([person, place.machine, normalizePathForComparison(place.folder)]);
}

function personOf(principal: PiRoamPrincipal | undefined): PersonId {
	if (principal?.kind !== "person") throw forbidden("pi-x-ide: only a person can choose an IDE");
	return principal.person;
}

export class DirectoryConnections {
	private readonly channels = new Map<string, Directory>();
	private generation = 0;

	find(person: PersonId, place: Place) {
		return this.channels.get(key(person, place));
	}

	// Each control has a view. Navigating away releases only its subscription.
	view(notify: () => void) {
		let current: Directory | undefined;
		const detach = (invalidated: boolean) => {
			current?.release(notify, invalidated);
			current = undefined;
		};
		return {
			get client() {
				return current?.client;
			},
			follow: (principal: PiRoamPrincipal | undefined, place: Place) => {
				const person = personOf(principal);
				if (current && current !== this.find(person, place)) detach(true);
				current ??= this.watch(person, place, notify);
				return current;
			},
			invalidate: () => detach(true),
			release: () => detach(false),
		};
	}

	private watch(person: PersonId, place: Place, notify: () => void) {
		const id = key(person, place);
		let channel = this.channels.get(id);
		if (!channel) {
			channel = new Directory(
				place.folder,
				() => ++this.generation,
				() => this.channels.delete(id),
			);
			this.channels.set(id, channel);
		}
		channel.listeners.add(notify);
		return channel;
	}

	close() {
		for (const channel of this.channels.values()) channel.disconnect();
		this.channels.clear();
	}
}

class Directory {
	readonly listeners = new Set<() => void>();
	readonly client: RoamIdeClient;
	generation = 0;
	private pending?: Promise<void>;
	private target?: string;
	private intent = 0;
	private readonly next: () => number;
	private readonly remove: () => void;

	constructor(folder: string, next: () => number, remove: () => void) {
		this.next = next;
		this.remove = remove;
		this.client = new RoamIdeClient({ cwd: folder, lockDir: process.env.PI_X_IDE_LOCK_DIR });
		this.client.onSelection(() => this.publish());
	}

	// Navigation only drops a view. An invalidated place must not keep an orphan socket.
	release(notify: () => void, invalidated = false) {
		this.listeners.delete(notify);
		if (this.listeners.size) return;
		if (invalidated || this.pending) this.disconnect();
		else if (this.client.status !== "connected") this.remove();
	}

	private publish() {
		for (const notify of this.listeners) notify();
		if (!this.listeners.size && !this.pending && this.client.status !== "connected") this.remove();
	}

	async connect(id?: string) {
		const intent = ++this.intent;
		if (this.pending && (id === undefined || id === this.target)) return this.pending;
		if (this.client.status === "connected" && (!id || id === this.client.connectedId)) return;
		if (id !== undefined && !(await this.client.matches()).some((row) => ideTargetId(row) === id)) {
			throw forbidden("pi-x-ide: the IDE is not available for this directory");
		}
		if (!this.listeners.size || intent !== this.intent) return;
		this.disconnect();
		const mine = this.generation;
		this.target = id;
		this.pending = this.client
			.connect(id)
			.then(() => undefined)
			.finally(() => {
				if (this.generation !== mine) return;
				this.pending = undefined;
				this.publish();
			});
		return this.pending;
	}

	disconnect() {
		this.intent++;
		this.generation = this.next();
		this.pending = undefined;
		this.client.disconnect();
	}
}
