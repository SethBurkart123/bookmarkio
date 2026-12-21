// The standalone Bookmarkio sync server. The desktop app can host the same server itself (Settings, Devices).
// Environment: SYNC_DATABASE, SYNC_BLOBS, HOST, PORT, SYNC_REGISTRATION (open | invite | closed), SYNC_NAME,
// plus the hosted-service settings documented in docs/sync-server.md.
import { createSyncServer } from "./server";

const registration = process.env.SYNC_REGISTRATION;
const sync = await createSyncServer({
  database: process.env.SYNC_DATABASE || "bookmarkio.sqlite",
  blobs: process.env.SYNC_BLOBS || undefined,
  hostname: process.env.HOST || "127.0.0.1",
  port: Number(process.env.PORT || 4786),
  registration: registration === "open" || registration === "invite" || registration === "closed" ? registration : undefined,
  name: process.env.SYNC_NAME || undefined,
});
const stop = () => void sync.stop().finally(() => process.exit(0));
process.on("SIGTERM", stop).on("SIGINT", stop);
