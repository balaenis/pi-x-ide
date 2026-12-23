// Routes one IDE selection to one explicitly bound conversation.
// A match that is not explicit stays unbound. The newest message is never a target.

export type BindingIdentity = {
	readonly person: string;
	readonly machine: string;
	readonly folder: string;
};

export type ConversationTarget = BindingIdentity & {
	readonly session: string;
	readonly conversation: string;
};

export type CapturedSelection = {
	readonly path: string;
	readonly text: string;
	readonly startLine: number;
	readonly endLine: number;
	/** False when the snapshot only names the open file: no range is selected and `text` is empty. */
	readonly hasSelection: boolean;
};

export type SelectionEvent = BindingIdentity & {
	readonly generation: number;
	readonly selection: CapturedSelection;
};

export type DeliverResult = "delivered" | "rejected" | "choose";

type ActiveBinding = {
	readonly target: ConversationTarget;
	readonly generation: number;
};

/** The bindings of one IDE connection. One snapshot, and only for the active generation. */
export class ConversationBindings {
	private active: ActiveBinding | undefined;
	private generation = 0;
	private pending: { readonly generation: number; readonly selection: CapturedSelection } | undefined;
	private readonly listeners = new Set<() => void>();

	/** The generation a later event must carry. It changes on every explicit bind. */
	currentGeneration(): number {
		return this.active?.generation ?? 0;
	}

	bind(target: ConversationTarget): number {
		this.generation += 1;
		this.pending = undefined;
		this.active = { target, generation: this.generation };
		this.emit();
		return this.generation;
	}

	/**
	 * Two open conversations and no explicit target. The caller must choose.
	 * Does not guess from the most recent message.
	 */
	requireChoice(): void {
		this.reset();
	}

	deliver(event: SelectionEvent): DeliverResult {
		const active = this.active;
		if (active === undefined) return "choose";
		if (event.generation !== active.generation) return "rejected";
		if (!samePlace(active.target, event)) return "rejected";
		this.pending = { generation: active.generation, selection: event.selection };
		this.emit();
		return "delivered";
	}

	pendingFor(
		caller: BindingIdentity,
		target: Pick<ConversationTarget, "session" | "conversation">,
	): CapturedSelection | undefined {
		const active = this.active;
		const pending = this.pending;
		if (active === undefined || pending === undefined) return undefined;
		if (pending.generation !== active.generation) return undefined;
		if (!samePlace(active.target, caller)) return undefined;
		if (active.target.session !== target.session || active.target.conversation !== target.conversation)
			return undefined;
		return pending.selection;
	}

	/** The IDE workspace folder changed. Drop the target and the pending snapshot. */
	changeFolder(folder: string): void {
		if (this.active === undefined || this.active.target.folder === folder) return;
		this.reset();
	}

	disconnect(): void {
		this.reset();
	}

	close(target: Pick<ConversationTarget, "session" | "conversation">): void {
		if (this.active === undefined) return;
		if (this.active.target.session !== target.session || this.active.target.conversation !== target.conversation)
			return;
		this.pending = undefined;
		this.active = undefined;
		this.emit();
		this.listeners.clear();
	}

	listen(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
			if (this.listeners.size === 0 && this.active === undefined) this.pending = undefined;
		};
	}

	listenerCount(): number {
		return this.listeners.size;
	}

	/** Drops the target and the snapshot, then tells listeners. Listeners never see the old snapshot. */
	private reset(): void {
		this.pending = undefined;
		this.active = undefined;
		this.emit();
	}

	private emit(): void {
		for (const listener of this.listeners) listener();
	}
}

function samePlace(target: BindingIdentity, event: BindingIdentity): boolean {
	return target.person === event.person && target.machine === event.machine && target.folder === event.folder;
}
