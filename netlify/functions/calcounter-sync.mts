// Personal cloud sync on Netlify: a plain Netlify Function, where Netlify Blobs is set up
// for it automatically. Served at /.netlify/functions/calcounter-sync.
import { handleSync } from "../../lib/personal-sync-handler";

export default (req: Request) => handleSync(req);
