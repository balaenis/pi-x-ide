// The IDE control a private session's composer reads. Data only: both facets may import it.

import {
	arr,
	bool,
	int,
	method,
	nul,
	obj,
	oneOf,
	Server,
	SessionId,
	type Static,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { piXIdePlugin } from "./plugin.ts";

/** Whether the IDE link can attach a selection to this session. */
export const IdeConnectionStatus = oneOf("disconnected", "connected", "unbound");

/** Whether the IDE link can attach a selection (see `IdeConnectionStatus`). */
export type IdeConnectionStatus = Static<typeof IdeConnectionStatus>;

/**
 * The IDE control of one session, on the server. `enabled` is false until a selection can be attached.
 * `status` starts disconnected.
 */
export const IdeControl = piXIdePlugin.remote("control", {
	version: 1,
	params: { session: SessionId },
	hostAddress: () => Server(),
	admission: obj({}),
	state: {
		status: IdeConnectionStatus,
		enabled: bool(),
		autoAttach: bool(),
		/** The bound conversation. `null` until an explicit bind. */
		conversation: union([str(), nul()]),
		selection: union([
			obj({
				path: str(),
				text: str(),
				startLine: int(),
				endLine: int(),
			}),
			nul(),
		]),
	},
	methods: {
		/** Binds one conversation after the server checks the caller, the place, and this device. */
		bind: method(obj({ conversation: str() }), nul()),
		/** Connects one listed IDE. The page sends an id, never a path, host, or token. */
		connect: method(obj({ conversation: str(), ide: str() }), nul()),
		/** Lists IDEs the server authorizes for this conversation. No token is included. */
		list: method(
			obj({ conversation: str() }),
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
		/** Drops the binding and the IDE socket. */
		unbind: method(obj({}), nul()),
	},
});
