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
	/** An explicit disconnect. Remounts of this directory must not open a socket. */
	private readonly blocked = new Set<string>();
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
			ensure: () => current?.ensure() ?? Promise.resolve(),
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
				{
					block: () => this.blocked.add(id),
					allow: () => this.blocked.delete(id),
				},
			);
			channel.suppressed = this.blocked.has(id);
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
	/** Set when this person disconnected this directory. A later page must not open it again. */
	suppressed = false;
	private pending?: Promise<void>;
	private target?: string;
	private intent = 0;
	private choosing = false;
	private readonly next: () => number;
	private readonly remove: () => void;
	private readonly block: () => void;
	private readonly allow: () => void;

	constructor(folder: string, next: () => number, remove: () => void, memory: { block(): void; allow(): void }) {
		this.next = next;
		this.remove = remove;
		this.block = () => memory.block();
		this.allow = () => memory.allow();
		this.client = new RoamIdeClient({ cwd: folder, lockDir: process.env.PI_X_IDE_LOCK_DIR });
		this.client.onSelection(() => this.publish());
	}

	// Navigation only drops a view. An invalidated place must not keep an orphan socket.
	release(notify: () => void, invalidated = false) {
		this.listeners.delete(notify);
		if (this.listeners.size) return;
		const connected = this.client.status === "connected";
		if (invalidated || this.pending) this.disconnect();
		else if (!connected) this.remove();
	}

	/** Opens the only matching IDE. A chosen connection and an explicit disconnect both win. */
	async ensure() {
		if (this.suppressed || this.choosing || this.pending || this.client.status === "connected") return;
		try {
			// The client resolves a single match in one scan and reports ambiguity as "choose".
			await this.connect();
		} catch {
			// Discovery can fail while the IDE is closing. Keep the manual picker available.
		}
	}

	/** The person's disconnect. Another mount of this directory does not connect by itself. */
	refuse() {
		this.suppressed = true;
		this.block();
		this.disconnect();
	}

	private publish() {
		for (const notify of this.listeners) notify();
		if (!this.listeners.size && !this.pending && this.client.status !== "connected") this.remove();
	}

	async connect(id?: string) {
		const intent = ++this.intent;
		this.choosing = false;
		if (this.pending && (id === undefined || id === this.target)) return this.pending;
		if (this.client.status === "connected" && (!id || id === this.client.connectedId)) return;
		if (id !== undefined) {
			this.choosing = true;
			try {
				if (!(await this.client.matches()).some((row) => ideTargetId(row) === id)) {
					throw forbidden("pi-x-ide: the IDE is not available for this directory");
				}
			} finally {
				if (intent === this.intent) this.choosing = false;
			}
		}
		if (!this.listeners.size || intent !== this.intent) return;
		this.disconnect();
		this.suppressed = false;
		this.allow();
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
		this.choosing = false;
		this.generation = this.next();
		this.pending = undefined;
		this.client.disconnect();
	}
}
