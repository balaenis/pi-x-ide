// The IDE control a session's composer reads. Data only: both facets may import it.

import {
	arr,
	bool,
	int,
	lit,
	method,
	nul,
	obj,
	oneOf,
	PersonId,
	Server,
	SessionId,
	type Static,
	str,
	union,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { piXIdePlugin } from "./plugin.ts";

/** Whether the IDE link can attach a selection to this session. */
export const IdeConnectionStatus = oneOf("disconnected", "connected", "unbound");

/** Whether the IDE link can attach a selection (see `IdeConnectionStatus`). */
export type IdeConnectionStatus = Static<typeof IdeConnectionStatus>;

/**
 * Whether the conversation has a selection to attach: `idle` without one, `pending` before its first model request,
 * `sent` after that request included it. A changed selection is pending again.
 */
export const IdeAttachState = oneOf("idle", "pending", "sent");

/** Whether the conversation has a selection to attach (see `IdeAttachState`). */
export type IdeAttachState = Static<typeof IdeAttachState>;

/**
 * The IDE control of one session, on the server. `enabled` is false until a selection can be attached.
 * `status` starts disconnected. Version 4 adds `attach`.
 */
export const IdeControl = piXIdePlugin.remote("control", {
	version: 4,
	params: { session: SessionId, conversation: str() },
	hostAddress: () => Server(),
	admission: obj({}),
	state: {
		status: IdeConnectionStatus,
		enabled: bool(),
		autoAttach: bool(),
		/** The conversation whose directory this control observes. */
		conversation: union([str(), nul()]),
		selection: union([
			obj({
				path: str(),
				text: str(),
				startLine: int(),
				endLine: int(),
				hasSelection: bool(),
			}),
			nul(),
		]),
		attach: IdeAttachState,
	},
	methods: {
		/** Binds one conversation after the server checks the caller, the place, and this device. */
		bind: method(obj({}), nul()),
		/** Connects one listed IDE. The page sends an id, never a path, host, or token. */
		connect: method(obj({ ide: str() }), nul()),
		/** Lists IDEs the server authorizes for this conversation. No token is included. */
		list: method(
			obj({}),
			arr(
				obj({
					id: str(),
					name: str(),
					workspaces: arr(str()),
					pid: union([int(), nul()]),
					connected: bool(),
				}),
			),
		),
		/** Disconnects the IDE for this person and directory. */
		unbind: method(obj({}), nul()),
	},
});

/** File and line metadata for one project preview. The selection body is not part of it. */
const ProjectPreview = obj({
	path: str(),
	startLine: int({ min: 1 }),
	endLine: int({ min: 1 }),
	/** False when the snapshot only names the open file (no line is selected). */
	hasSelection: bool(),
});

/**
 * The IDE control of one project start composer, on the server.
 * `mount` keeps two drafts apart. It is not a session and it is not authority.
 * The preview is metadata only. Nothing here is written to disk.
 */
export const ProjectIdeControl = piXIdePlugin.remote(
	"project-control",
	{
		version: 2,
		params: { workspace: WorkspaceId, mount: str({ min: 1, max: 200 }) },
		hostAddress: () => Server(),
		admission: obj({}),
		state: {
			status: IdeConnectionStatus,
			folder: union([str(), nul()]),
			unavailable: union([str(), nul()]),
			preview: union([ProjectPreview, nul()]),
		},
		methods: {
			/** Lists IDEs for the project's own default folder. No token is included. */
			list: method(
				obj({}),
				arr(
					obj({
						id: str(),
						name: str(),
						workspaces: arr(str()),
						pid: union([int(), nul()]),
						connected: bool(),
					}),
				),
			),
			/** Connects one listed IDE. The page sends an id, never a path, host, or token. */
			connect: method(obj({ ide: str() }), nul()),
			/** Disconnects the IDE for this person and directory. */
			unbind: method(obj({}), nul()),
		},
	},
	{ linger: false },
);

/** The model-visible selection block, formatted like the CLI extension's; the formatter bounds the selection text. */
const SelectionBlock = str({ min: 1, max: 1_000_000 });

/**
 * What the session's worker may learn about the bound IDE.
 * A later check (`held`) returns no selection text.
 */
export const SelectionSnapshot = piXIdePlugin.remote("snapshot", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({ session: SessionId }),
	methods: {
		/**
		 * The selection to attach to this conversation's first request now: pending, or empty when none exists or this
		 * conversation already sent it. The session comes from the worker, not from the arguments.
		 */
		capture: method(
			obj({ conversation: str({ min: 1, max: 200 }), person: PersonId }),
			union([
				obj({ kind: lit("selection"), generation: int({ min: 1 }), block: SelectionBlock }),
				obj({ kind: lit("empty"), generation: int({ min: 1 }) }),
				obj({ kind: lit("absent") }),
			]),
		),
		/** Whether generation `generation` is still the authorized binding. No selection text. */
		held: method(
			obj({
				conversation: str({ min: 1, max: 200 }),
				person: PersonId,
				generation: int({ min: 1 }),
			}),
			union([obj({ kind: lit("held") }), obj({ kind: lit("revoked") })]),
		),
	},
});
