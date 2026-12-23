// The maker of the plugin's names. A module of its own that imports nothing of the plugin's.

import { plugin } from "@earendil-works/pi-roam/v1";

/** The maker of every name this plugin declares. */
export const piXIdePlugin = plugin("pi-x-ide");
