// SPDX-License-Identifier: MIT
import { pathToFileURL } from "node:url";
import { buildCorsOptions, createApp } from "./app.js";

export { buildCorsOptions, createApp } from "./app.js";

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const PORT = process.env.PORT || 3000;
  createApp().listen(PORT, () => console.log(`Pulsar API running on port ${PORT}`));
}
