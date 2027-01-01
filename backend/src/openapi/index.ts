// Importing an area file registers its routes, so every area must be imported here. The
// order is the order the document lists them in.
import "./paths/health";
import "./paths/account";
import "./paths/files";
import "./paths/jobs";
import "./paths/webhooks";

export { buildOpenApiDocument } from "./document";
export { describedRoutes } from "./registry";
